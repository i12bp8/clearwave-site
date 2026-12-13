// SPDX-License-Identifier: Apache-2.0
// A simulated UV-K5 V3 for flasher tests and the flasher's demo mode. It answers
// the Fusion normal-mode protocol and the factory bootloader with real memory,
// and can inject the faults a flasher has to survive.
import { MSG, Decoder, encode } from "./protocol.mjs";
import { LAYOUTS, SUPPORTED_FIRMWARE } from "./radio.mjs";

export class SimRadio {
  constructor({
    mode = "normal", firmware = "F4HWN v7.0.0", bootloader = "7.00.07", locked = false,
    echo = false, faults = {}, noticeMs = 20, fastBackup = false,
  } = {}) {
    Object.assign(this, { mode, firmware, bootloader, locked, echo, faults, noticeMs });
    // Logical memory as this firmware maps it: stock keeps the original UV-K5
    // addresses, Fusion and ClearWave the larger map. Unknown names use Fusion's.
    // Any stock 7.x name gets stock's map, as on a real radio.
    const stock = SUPPORTED_FIRMWARE[firmware]?.layout === "stock" || /^7\.\d{2}\.\d{2}$/.test(firmware);
    this.layout = LAYOUTS[stock ? "stock" : SUPPORTED_FIRMWARE[firmware]?.layout ?? "fusion"];
    const [config, configEnd] = this.layout.configuration;
    const [cal, calEnd] = this.layout.calibration;
    this.eeprom = new Uint8Array(0x10000).fill(0xff);
    for (let i = config; i < configEnd; i++) this.eeprom[i] = (i * 7) & 0xff; // settings and channels
    for (let i = cal; i < calEnd; i++) this.eeprom[i] = ((i - cal) * 37 + 11) & 0xff; // calibration
    if (stock) this.#stockContent();
    this.calibrationAtStart = this.eeprom.slice(cal, calEnd);
    this.fastBackup = fastBackup;
    this.hostBaud = this.radioBaud = 38400;
    this.speeds = [];
    this.calibrationReads = 0;
    this.app = new Uint8Array(0x1d800).fill(0xff);
    this.writes = []; // every logical write offset, for boundary checks
    this.readOffsets = []; // every logical read offset
    this.pagesWritten = 0;
    this.decoder = new Decoder();
    this.listeners = new Set();
    this.session = null;
    this.reads = 0;
    this.connected = true;
    if (mode === "bootloader") this.#announce();
  }

  /** Factory-like stock data: logo magic, a VFO per band, three channels. */
  #stockContent() {
    const view = new DataView(this.eeprom.buffer);
    this.eeprom.fill(0xff, 0, 0x1e00);
    this.eeprom.set([0x5a, 0x5a, 0xbc, 0x9a, 0x00, 0x04], 0x3000);
    const bands = [5_525_000, 10_825_000, 14_525_000, 24_525_000, 35_025_000, 43_525_000, 49_025_000];
    bands.forEach((f, band) => {
      for (let side = 0; side < 2; side++) view.setUint32(0x0c80 + band * 32 + side * 16, f, true);
    });
    [[14_552_500, 0xc2, "RIDGE"], [43_392_000, 0x45, "LOOKOUT"], [44_600_625, 0x85, "PMR 1"]].forEach(([f, attribute, name], i) => {
      this.eeprom.fill(0, i * 16, i * 16 + 16);
      view.setUint32(i * 16, f, true);
      // A wrong map would put another range's bytes here: misfile channel 2's band.
      this.eeprom[0x0d60 + i] = this.faults.wrongBand && i === 1 ? 0x42 : attribute;
      this.eeprom.fill(0, 0x0f50 + i * 16, 0x0f60 + i * 16);
      this.eeprom.set(new TextEncoder().encode(name), 0x0f50 + i * 16);
    });
  }

  // ---- transport interface ----
  subscribe(onBytes, onClose) {
    const entry = { onBytes, onClose };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  async setBaud(rate) {
    this.hostBaud = rate;
    this.speeds.push(rate);
  }

  async write(bytes) {
    if (this.hostBaud !== this.radioBaud) throw new Error("host/radio baud mismatch");
    if (!this.connected) throw new Error("port closed");
    if (this.echo) this.#emit(bytes);
    this.decoder.push(bytes);
    for (const message of this.decoder.take()) {
      this.received = (this.received || 0) + 1;
      this.#handle(message);
    }
  }

  /** Simulate the user switching to programming mode (PTT held at power-on). */
  enterBootloader() {
    this.mode = "bootloader";
    this.handshakes = 0;
    this.#announce();
  }

  unplug() {
    this.connected = false;
    clearInterval(this.timer);
    for (const { onClose } of this.listeners) onClose?.();
  }

  stop() {
    clearInterval(this.timer);
  }

  #emit(bytes) {
    queueMicrotask(() => {
      if (!this.connected) return;
      for (const { onBytes } of this.listeners) onBytes(bytes);
    });
  }

  #reply(type, payload) {
    setTimeout(() => this.connected && this.#emit(encode(type, payload)), 1);
  }

  #announce() {
    clearInterval(this.timer);
    const uid = Uint8Array.from({ length: 16 }, (_, i) => i * 13);
    const payload = new Uint8Array(32);
    payload.set(uid);
    payload.set(new TextEncoder().encode(this.bootloader), 16);
    this.timer = setInterval(() => {
      if (this.mode === "bootloader" && !this.programming) this.#emit(encode(MSG.BOOTLOADER_NOTICE, payload));
    }, this.noticeMs);
  }

  #handle({ type, data }) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    if (this.mode === "bootloader") return this.#bootloader(type, data, view);
    switch (type) {
      case MSG.DEV_INFO_REQ: {
        this.session = view.getUint32(0, true);
        const reply = new Uint8Array(36);
        reply.set(new TextEncoder().encode(this.firmware));
        if (this.fastBackup) reply.set([0, 0x42, 0x30, 0x31], 12);
        if (this.locked) reply[17] = 1;
        return this.#reply(MSG.DEV_INFO_RESP, reply);
      }
      case 0x7c17: {
        if (!this.fastBackup || data.length !== 1 || data[0] > 1) throw new Error("unexpected speed request");
        this.radioBaud = data[0] ? 115200 : 38400;
        return this.#reply(0x7c98, Uint8Array.of(this.faults.badSpeedAck ? 2 : data[0], 0, 0));
      }
      case MSG.READ_EEPROM: {
        const offset = view.getUint16(0, true);
        const size = data[2];
        if (view.getUint32(4, true) !== this.session) return; // Fusion ignores a stale session
        this.reads++;
        this.readOffsets.push([offset, size]);
        const reply = new Uint8Array(4 + size);
        reply.set(data.subarray(0, 4));
        reply.set(this.eeprom.subarray(offset, offset + size), 4);
        const [cal, calEnd] = this.layout.calibration;
        if (offset >= cal && offset < calEnd) {
          this.calibrationReads += size;
          if (this.faults.calibrationDrift && this.calibrationReads > calEnd - cal) reply[4] ^= 1;
        }
        return this.#reply(MSG.READ_EEPROM_RESP, reply);
      }
      case MSG.WRITE_EEPROM: {
        const offset = view.getUint16(0, true);
        const size = data[2];
        if (view.getUint32(4, true) !== this.session) return;
        if (this.faults.dropLogoWriteAt === offset) return;
        this.writes.push(offset);
        this.eeprom.set(data.subarray(8, 8 + size), offset);
        if (this.faults.corruptLogo && offset === 0xc010) this.eeprom[0xc010] ^= 0xff;
        const reply = new Uint8Array(4);
        reply.set(data.subarray(0, 2));
        return this.#reply(MSG.WRITE_EEPROM_RESP, reply);
      }
    }
  }

  #bootloader(type, data, view) {
    if (type === MSG.BOOTLOADER_VERSION) {
      this.handshakes = (this.handshakes || 0) + 1;
      return;
    }
    if (type !== MSG.PROG_FW || (this.handshakes || 0) < 3) return;
    this.programming = true;
    const page = view.getUint16(4, true);
    if (this.faults.silentPage === page) return;
    if (this.faults.unplugAtPage === page) return this.unplug();
    this.app.set(data.subarray(12, 268), page * 256);
    this.pagesWritten++;
    const reply = new Uint8Array(8);
    const out = new DataView(reply.buffer);
    out.setUint16(4, this.faults.wrongAckAtPage === page ? page + 1 : page, true);
    out.setUint16(6, this.faults.errorAtPage === page ? 3 : 0, true);
    this.#reply(MSG.PROG_FW_RESP, reply);
  }
}
