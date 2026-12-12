// SPDX-License-Identifier: Apache-2.0
// One radio session over any byte transport: Web Serial in the browser, a
// simulated radio in tests. Every operation fails closed: unknown firmware,
// unexpected replies, timeouts and out-of-range writes stop the operation and
// nothing is retried automatically.
import {
  MSG, Decoder, bootloaderVersionReply, cString, deviceInfoRequest, programRequest,
  readRequest, writeRequest,
} from "./protocol.mjs";

/** Firmware whose normal-mode protocol and logical map match Fusion v7.0.0. */
export const SUPPORTED_FIRMWARE = Object.freeze({
  "F4HWN v7.0.0": "Fusion 7.0.0",
  "CWave v7.0.0": "ClearWave",
  "ClearWave n1": "ClearWave",
});

/** Logical ranges, from Fusion v7.0.0 App/driver/eeprom_compat.c. */
export const REGIONS = Object.freeze({
  configuration: [0x0000, 0xb000],
  calibration: [0xb000, 0xb200],
  bootLogo: [0xc000, 0xd000],
});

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
    if (!(firmware in SUPPORTED_FIRMWARE)) {
      throw new FlasherError("unsupported", `This radio runs "${firmware}". ClearWave supports radios on Fusion 7.0.0 or ClearWave.`);
    }
    if (reply.data[16] || reply.data[17]) {
      throw new FlasherError("locked", "The radio is locked with a password. Unlock it in its menu first.");
    }
    this.session = session;
    return { firmware, name: SUPPORTED_FIRMWARE[firmware] };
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
    const calibrationA = await this.readRange(...REGIONS.calibration, 16);
    await this.identify();
    const calibrationB = await this.readRange(...REGIONS.calibration, 16);
    if (!sameBytes(calibrationA, calibrationB) || new Set(calibrationA).size <= 1) {
      throw new FlasherError("calibration", "The two calibration reads differ. Nothing was written. Reconnect and try again.");
    }
    onProgress(0.05);
    const configuration = await this.readRange(...REGIONS.configuration, 128, (f) => onProgress(0.05 + f * 0.85));
    const bootLogo = await this.readRange(...REGIONS.bootLogo, 128, (f) => onProgress(0.9 + f * 0.1));
    return { identity, calibration: calibrationA, configuration, bootLogo };
  }

  /** Write the 1032-byte logo record, then read it back. bitmap: 1024 bytes, ST7565 page order. */
  async writeLogo(bitmap, onProgress = () => {}) {
    if (!(bitmap instanceof Uint8Array) || bitmap.length !== 1024) {
      throw new FlasherError("logo", "The logo must be exactly 128×64 pixels.");
    }
    await this.identify();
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
