// SPDX-License-Identifier: Apache-2.0
// One radio session over any byte transport: Web Serial in the browser, a
// simulated radio in tests. Every operation fails closed: unknown firmware,
// unexpected replies, timeouts and out-of-range writes stop the operation and
// nothing is retried automatically.
import {
  MSG, Decoder, bootloaderVersionReply, cString, deviceInfoRequest, encode, programRequest,
  readRequest, writeRequest,
} from "./protocol.mjs";

/**
 * Logical read maps. Both name the same physical sectors for calibration
 * (SPI 0x010000) and the boot logo (SPI 0x011000).
 *  - fusion: Fusion v7.0.0 App/driver/eeprom_compat.c.
 *  - stock: Quansheng's own 7.x firmware keeps the original UV-K5 EEPROM map.
 *    Read from the address table its 0x051B handler uses (17 ranges at
 *    0x08012D08 in K5 V3 7.00.11, 0x08012B2C in K1 7.03.01; both identical):
 *    0x0000-0x1E00 settings and channels in sectors 0x000000-0x00F000,
 *    0x1E00-0x3000 -> 0x010000 (calibration), 0x3000-0x10000 -> 0x011000.
 */
export const LAYOUTS = Object.freeze({
  fusion: Object.freeze({
    id: "fusion-7.0.0",
    configuration: [0x0000, 0xb000],
    calibration: [0xb000, 0xb200],
    bootLogo: [0xc000, 0xd000],
  }),
  stock: Object.freeze({
    id: "quansheng-stock-7",
    configuration: [0x0000, 0x1e00],
    calibration: [0x1e00, 0x2000],
    bootLogo: [0x3000, 0x4000],
  }),
});

/** The Fusion map, which the logo writer and ClearWave use. */
export const REGIONS = LAYOUTS.fusion;

/**
 * Firmware whose normal-mode protocol and logical map are known. Stock
 * versions are listed only after their map was read from that exact image.
 */
export const SUPPORTED_FIRMWARE = Object.freeze({
  "F4HWN v7.0.0": Object.freeze({ name: "Fusion 7.0.0", layout: "fusion" }),
  "CWave v7.0.0": Object.freeze({ name: "ClearWave", layout: "fusion" }),
  "ClearWave n1": Object.freeze({ name: "ClearWave", layout: "fusion" }),
  // ClearWave installed over stock keeps stock's storage and serves its map.
  "ClearWave s1": Object.freeze({ name: "ClearWave (stock storage)", layout: "stock" }),
  "7.00.11": Object.freeze({ name: "Quansheng stock 7.00.11 (UV-K5 V3)", layout: "stock" }),
  "7.03.01": Object.freeze({ name: "Quansheng stock 7.03.01 (UV-K1)", layout: "stock" }),
  "7.02.02": Object.freeze({ name: "Quansheng stock 7.02.02 (UV-K1)", layout: "stock" }),
});

/**
 * Other stock 7.x versions (for example 7.00.16). The three stock images
 * checked so far (7.00.11, 7.02.02, 7.03.01) share one address table, but an
 * unseen version is read with it only provisionally: `checkStockMap` must then
 * find the map consistent on the radio's own data, or the backup is refused.
 */
const STOCK_VERSION = /^7\.\d{2}\.\d{2}$/;

/** Band edges in 10 Hz units, as stock and Fusion number channel bands 0–6. */
const BAND_EDGES = [1_800_000, 10_800_000, 13_700_000, 17_400_000, 35_000_000, 40_000_000, 47_000_000, 130_000_000];
const bandOf = (f) => BAND_EDGES.findIndex((edge, i) => i < 7 && f >= edge && f < BAND_EDGES[i + 1]);
const STOCK_LOGO_MAGIC = [0x5a, 0x5a, 0xbc, 0x9a];

/**
 * Check a stock-map read against itself. Each record type sits in its own
 * range, so a moved range shows up as data in the wrong place: the logo
 * sector carries stock's magic, every VFO record lies in its own band, and
 * every saved channel's frequency lies in the band its attribute byte names.
 * Returns null when consistent, otherwise what failed.
 */
export function checkStockMap({ configuration, bootLogo }) {
  if (STOCK_LOGO_MAGIC.some((b, i) => bootLogo[i] !== b)) return "the boot-logo sector";
  const view = new DataView(configuration.buffer, configuration.byteOffset, configuration.byteLength);
  const frequency = (at) => view.getUint32(at, true);
  const blank = (f) => f === 0 || f === 0xffffffff;
  let vfos = 0;
  for (let band = 0; band < 7; band++) {
    for (let side = 0; side < 2; side++) {
      const f = frequency(0x0c80 + band * 32 + side * 16);
      if (blank(f)) continue;
      if (bandOf(f) !== band) return `the VFO records (band ${band})`;
      vfos++;
    }
  }
  if (vfos < 7) return "the VFO records";
  for (let channel = 0; channel < 200; channel++) {
    const attribute = configuration[0x0d60 + channel];
    if (attribute === 0xff || (attribute & 7) === 7) continue;
    const f = frequency(channel * 16);
    const band = bandOf(f);
    // Tolerate a channel within 1 MHz of a band edge filed in the next band.
    const nearEdge = band >= 0 && Math.abs(band - (attribute & 7)) === 1 &&
      [BAND_EDGES[band], BAND_EDGES[band + 1]].some((edge) => Math.abs(f - edge) <= 100_000);
    if (band !== (attribute & 7) && !nearEdge) return `channel ${channel + 1}`;
    const name = configuration.subarray(0x0f50 + channel * 16, 0x0f50 + channel * 16 + 10);
    if (name.some((c) => c !== 0 && c !== 0xff && (c < 32 || c > 127))) return `the name of channel ${channel + 1}`;
  }
  return null;
}

/**
 * The boot-logo record: an 8-byte "F4HWNLGO" header and a 1024-byte ST7565 bitmap
 * at logical 0xC000, which maps only to SPI flash sector 0x011000. Calibration is
 * a separate mapping (sector 0x010000). Writes outside LOGO are refused.
 */
export const LOGO = Object.freeze({ start: 0xc000, end: 0xc410, magic: "F4HWNLGO" });

export const MIN_BOOTLOADER = "7.00.07";
export const APP_REGION_BYTES = 0x08020000 - 0x08002800;

export class FlasherError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const randomSession = () => crypto.getRandomValues(new Uint32Array(1))[0];

export class Radio {
  #transport;
  #decoder = new Decoder();
  #queue = [];
  #waiters = [];
  #lastSent = null;
  #closed = false;

  /** transport: { write(Uint8Array): Promise<void>, subscribe(onBytes, onClose): () => void } */
  constructor(transport) {
    this.#transport = transport;
    this.unsubscribe = transport.subscribe(
      (bytes) => this.#receive(bytes),
      () => { this.#closed = true; this.#wake(); },
    );
  }

  #receive(bytes) {
    this.#decoder.push(bytes);
    for (const message of this.#decoder.take()) {
      // Some CH340 cables echo host bytes; an echo is never a reply.
      if (this.#lastSent && sameBytes(message.raw, this.#lastSent)) continue;
      this.#queue.push(message);
    }
    this.#wake();
  }

  #wake() {
    for (const wake of this.#waiters.splice(0)) wake();
  }

  async #send(frame) {
    if (this.#closed) throw new FlasherError("disconnected", "The radio was disconnected.");
    this.#lastSent = frame;
    await this.#transport.write(frame);
  }

  /** Wait for the first queued message accepted by `match`; others are kept or dropped by `keep`. */
  async #next(match, timeoutMs, what) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const index = this.#queue.findIndex(match);
      if (index >= 0) return this.#queue.splice(index, 1)[0];
      if (this.#closed) throw new FlasherError("disconnected", "The radio was disconnected.");
      const left = deadline - Date.now();
      if (left <= 0) throw new FlasherError("timeout", `The radio did not answer (${what}).`);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, left);
        this.#waiters.push(() => { clearTimeout(timer); resolve(); });
      });
    }
  }

  #drain(type) {
    this.#queue = this.#queue.filter((message) => message.type !== type);
  }

  // ---- normal mode (Fusion protocol) -------------------------------------

  /** Identify the running firmware. Refuses bootloader mode, unknown firmware and locked radios. */
  async identify() {
    this.#queue = [];
    // Listen before speaking: a radio in programming mode announces itself, and
    // nothing should be sent to the factory bootloader outside the install step.
    const heard = await this.#next(() => true, 300, "listen").catch((error) => {
      if (error.code === "timeout") return null;
      throw error;
    });
    if (heard?.type === MSG.BOOTLOADER_NOTICE) {
      throw new FlasherError("bootloader", "The radio is in programming mode. Switch it off and on normally first.");
    }
    this.#queue = [];
    const session = randomSession();
    await this.#send(deviceInfoRequest(session));
    const reply = await this.#next(
      (m) => m.type === MSG.DEV_INFO_RESP || m.type === MSG.BOOTLOADER_NOTICE, 3000, "identify");
    if (reply.type === MSG.BOOTLOADER_NOTICE) {
      throw new FlasherError("bootloader", "The radio is in programming mode. Switch it off and on normally first.");
    }
    if (reply.data.length < 36) throw new FlasherError("protocol", "The radio sent an incomplete identity.");
    const firmware = cString(reply.data.subarray(0, 16));
    const known = Object.hasOwn(SUPPORTED_FIRMWARE, firmware) ? SUPPORTED_FIRMWARE[firmware]
      : STOCK_VERSION.test(firmware) ? { name: `Quansheng stock ${firmware}`, layout: "stock", unchecked: true }
      : null;
    if (!known) {
      throw new FlasherError("unsupported",
        `This radio reports firmware "${firmware || "(no name)"}". Backups can be read from Fusion 7.0.0, ClearWave and Quansheng stock 7.x.`);
    }
    // Byte 16 is a custom key (stock) and byte 17 the lock screen: a locked
    // radio answers reads with blank data, so stop before reading anything.
    if (reply.data[16] || reply.data[17]) {
      throw new FlasherError("locked", "The radio is locked or uses a custom key. Unlock it in its menu first.");
    }
    this.session = session;
    // Only newer native builds advertise a protected, faster backup.
    // The marker follows the NUL inside the 16-byte name field.
    const fastBackup = (firmware === "ClearWave n1" || firmware === "ClearWave s1")
      && sameBytes(reply.data.subarray(12, 16), Uint8Array.of(0, 0x42, 0x30, 0x31));
    return { firmware, name: known.name, layout: known.layout, unchecked: Boolean(known.unchecked), fastBackup };
  }

  async #read(offset, size) {
    await this.#send(readRequest(offset, size, this.session));
    const reply = await this.#next((m) => m.type === MSG.READ_EEPROM_RESP, 3000, `read 0x${offset.toString(16)}`);
    const view = new DataView(reply.data.buffer, reply.data.byteOffset, reply.data.byteLength);
    if (reply.data.length !== size + 4 || view.getUint16(0, true) !== offset || reply.data[2] !== size) {
      throw new FlasherError("protocol", `Unexpected data at 0x${offset.toString(16)}.`);
    }
    return reply.data.slice(4);
  }

  async readRange(start, end, block = 128, onProgress = () => {}) {
    const out = new Uint8Array(end - start);
    for (let offset = start; offset < end; offset += block) {
      const size = Math.min(block, end - offset);
      out.set(await this.#read(offset, size), offset - start);
      onProgress((offset + size - start) / (end - start));
    }
    return out;
  }

  /**
   * The documented logical backup: calibration twice in separate sessions (must
   * match and must not be a uniform fill), the active configuration and the logo.
   */
  async backup(onProgress = () => {}) {
    const identity = await this.identify();
    if (!identity.fastBackup || !this.#transport.setBaud) {
      return this.#readBackup(identity, onProgress);
    }

    // Only change speed in normal mode. On any failure stop sending
    // requests. The radio returns to 38400 after three seconds of silence.
    await this.#speed(1);
    await this.#transport.setBaud(115200);
    try {
      const result = await this.#readBackup(identity, onProgress);
      await this.#speed(0);
      return result;
    } finally {
      await this.#transport.setBaud(38400);
      this.#decoder = new Decoder();
    }
  }

  async #speed(code) {
    await this.#send(encode(0x7c17, Uint8Array.of(code)));
    const ack = await this.#next(() => true, 1500, "backup speed");
    if (ack.type !== 0x7c98 || !sameBytes(ack.data, Uint8Array.of(code, 0, 0))) {
      throw new FlasherError("protocol", "Unexpected speed acknowledgement. Backup stopped.");
    }
  }

  async #readBackup(identity, onProgress) {
    const map = LAYOUTS[identity.layout];
    const block = identity.fastBackup ? 128 : 16;
    const calibrationA = await this.readRange(...map.calibration, block);
    const again = await this.identify();
    if (again.firmware !== identity.firmware || again.fastBackup !== identity.fastBackup) {
      throw new FlasherError("protocol", "The radio changed identity during the backup. Nothing was written.");
    }
    const calibrationB = await this.readRange(...map.calibration, block);
    if (!sameBytes(calibrationA, calibrationB) || new Set(calibrationA).size <= 1) {
      throw new FlasherError("calibration", "The two calibration reads differ. Nothing was written. Reconnect and try again.");
    }
    onProgress(0.05);
    const configuration = await this.readRange(...map.configuration, 128, (f) => onProgress(0.05 + f * 0.85));
    const bootLogo = await this.readRange(...map.bootLogo, 128, (f) => onProgress(0.9 + f * 0.1));
    if (identity.unchecked) {
      const wrong = checkStockMap({ configuration, bootLogo });
      if (wrong) {
        throw new FlasherError("unsupported",
          `This radio reports stock firmware "${identity.firmware}", but its memory does not match the stock layout (${wrong}). Nothing was written.`);
      }
    }
    return { identity, layout: map.id, calibration: calibrationA, configuration, bootLogo };
  }

  /** Write the 1032-byte logo record, then read it back. bitmap: 1024 bytes, ST7565 page order. */
  async writeLogo(bitmap, onProgress = () => {}) {
    if (!(bitmap instanceof Uint8Array) || bitmap.length !== 1024) {
      throw new FlasherError("logo", "The logo must be exactly 128×64 pixels.");
    }
    // The record address belongs to the Fusion map. On stock firmware logical
    // 0xC000 is a different sector, so never write there.
    if ((await this.identify()).layout !== "fusion") {
      throw new FlasherError("unsupported", "The boot logo can only be written to Fusion 7.0.0 or ClearWave. Nothing was written.");
    }
    const record = new Uint8Array(LOGO.end - LOGO.start).fill(0xff);
    record.set(new TextEncoder().encode(LOGO.magic), 0);
    record.set(bitmap, 8);
    for (let offset = LOGO.start; offset < LOGO.end; offset += 16) {
      const chunk = record.subarray(offset - LOGO.start, offset - LOGO.start + 16);
      if (offset < LOGO.start || offset + chunk.length > LOGO.end) {
        throw new FlasherError("bounds", "Refused a write outside the boot-logo record.");
      }
      await this.#send(writeRequest(offset, chunk, this.session));
      const reply = await this.#next((m) => m.type === MSG.WRITE_EEPROM_RESP, 3000, `logo write 0x${offset.toString(16)}`);
      const echoed = reply.data[0] | (reply.data[1] << 8);
      if (echoed !== offset) throw new FlasherError("protocol", `The radio confirmed the wrong logo offset (0x${echoed.toString(16)}).`);
      onProgress((offset + 16 - LOGO.start) / (LOGO.end - LOGO.start) * 0.8);
    }
    const back = await this.readRange(LOGO.start, LOGO.start + 1032, 128);
    if (!sameBytes(back, record.subarray(0, 1032))) {
      throw new FlasherError("verify", "The logo read back differently. Restore it from your backup.");
    }
    onProgress(1);
  }

  // ---- programming mode (factory bootloader) -------------------------------

  /**
   * Listen without sending until the bootloader has announced itself five times
   * with a steady identity and cadence. Requires bootloader 7.00.07 or newer
   * (the PY32F071 UV-K5 V3 family).
   */
  async waitForBootloader(timeoutMs = 30000) {
    this.#queue = [];
    const deadline = Date.now() + timeoutMs;
    let last = null, count = 0, lastAt = 0;
    while (count < 5) {
      const left = deadline - Date.now();
      const notice = await this.#next((m) => m.type === MSG.BOOTLOADER_NOTICE, Math.max(1, left), "waiting for programming mode")
        .catch((error) => {
          if (error.code === "timeout") throw new FlasherError("no-bootloader", "No radio in programming mode was found. Hold PTT while switching it on.");
          throw error;
        });
      if (notice.data.length < 32) continue;
      const identity = `${hex(notice.data.subarray(0, 16))}/${cString(notice.data.subarray(16, 32))}`;
      const now = Date.now();
      const steady = identity === last && now - lastAt >= 5 && now - lastAt <= 1000;
      count = steady || count === 0 ? count + 1 : 1;
      last = identity;
      lastAt = now;
    }
    const [, version] = last.split("/");
    if (!/^\d+\.\d+\.\d+$/.test(version) || !atLeast(version, MIN_BOOTLOADER) || !version.startsWith("7.")) {
      throw new FlasherError("bootloader-version", `Bootloader ${version} is not the UV-K5 V3 bootloader (7.00.07 or newer). Nothing was written.`);
    }
    return { version };
  }

  async #handshake(version) {
    for (let replies = 0; replies < 3;) {
      await this.#next((m) => m.type === MSG.BOOTLOADER_NOTICE, 3000, "bootloader handshake");
      await this.#send(bootloaderVersionReply(version));
      replies++;
    }
    await sleep(200);
    this.#drain(MSG.BOOTLOADER_NOTICE);
  }

  /** Program the application image, one attempt per page, stopping at the first failure. */
  async program(image, version, onProgress = () => {}) {
    if (!(image instanceof Uint8Array) || image.length < 8 || image.length > APP_REGION_BYTES) {
      throw new FlasherError("image", "The firmware does not fit the application region.");
    }
    await this.#handshake(version);
    const pages = Math.ceil(image.length / 256);
    const stamp = Date.now() >>> 0;
    for (let page = 0; page < pages; page++) {
      const bytes = image.subarray(page * 256, page * 256 + 256);
      await this.#send(programRequest(stamp, page, pages, bytes));
      const reply = await this.#next((m) => m.type !== MSG.BOOTLOADER_NOTICE, 3000, `page ${page + 1} of ${pages}`)
        .catch((error) => { throw Object.assign(error, { page }); });
      if (reply.type !== MSG.PROG_FW_RESP || reply.data.length < 8) {
        throw Object.assign(new FlasherError("protocol", `Unexpected reply while writing page ${page + 1}.`), { page });
      }
      const view = new DataView(reply.data.buffer, reply.data.byteOffset, reply.data.byteLength);
      const acked = view.getUint16(4, true);
      const status = view.getUint16(6, true);
      if (acked !== page) throw Object.assign(new FlasherError("protocol", `The radio confirmed page ${acked + 1} instead of ${page + 1}.`), { page });
      if (status !== 0) throw Object.assign(new FlasherError("page-error", `The radio reported error ${status} on page ${page + 1}.`), { page });
      onProgress((page + 1) / pages);
    }
    return { pages };
  }

  close() {
    this.unsubscribe?.();
  }
}

export function sameBytes(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function hex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function atLeast(version, minimum) {
  const a = version.split(".").map(Number);
  const b = minimum.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}
