// SPDX-License-Identifier: Apache-2.0
// A simulated UV-K5 V3 for flasher tests and the flasher's demo mode. It answers
// the Fusion normal-mode protocol and the factory bootloader with real memory,
// and can inject the faults a flasher has to survive.
import { MSG, Decoder, encode } from "./protocol.mjs";

export class SimRadio {
  constructor({
    mode = "normal", firmware = "F4HWN v7.0.0", bootloader = "7.00.07", locked = false,
    echo = false, faults = {}, noticeMs = 20,
  } = {}) {
    Object.assign(this, { mode, firmware, bootloader, locked, echo, faults, noticeMs });
    this.eeprom = new Uint8Array(0x10000).fill(0xff);
    for (let i = 0; i < 0x200; i++) this.eeprom[0xb000 + i] = (i * 37 + 11) & 0xff; // calibration
    for (let i = 0; i < 0xb000; i++) this.eeprom[i] = (i * 7) & 0xff; // settings and channels
    this.calibrationAtStart = this.eeprom.slice(0xb000, 0xb200);
    this.app = new Uint8Array(0x1d800).fill(0xff);
    this.writes = []; // every logical write offset, for boundary checks
    this.pagesWritten = 0;
    this.decoder = new Decoder();
    this.listeners = new Set();
    this.session = null;
    this.reads = 0;
    this.connected = true;
    if (mode === "bootloader") this.#announce();
  }

  // ---- transport interface ----
  subscribe(onBytes, onClose) {
    const entry = { onBytes, onClose };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  async write(bytes) {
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
        if (this.locked) reply[17] = 1;
        return this.#reply(MSG.DEV_INFO_RESP, reply);
      }
      case MSG.READ_EEPROM: {
        const offset = view.getUint16(0, true);
        const size = data[2];
        if (view.getUint32(4, true) !== this.session) return; // Fusion ignores a stale session
        this.reads++;
        const reply = new Uint8Array(4 + size);
        reply.set(data.subarray(0, 4));
        reply.set(this.eeprom.subarray(offset, offset + size), 4);
        if (this.faults.calibrationDrift && offset >= 0xb000 && offset < 0xb200 && this.reads > 40) reply[4] ^= 1;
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
