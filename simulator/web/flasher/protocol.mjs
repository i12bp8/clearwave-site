// SPDX-License-Identifier: Apache-2.0
// Quansheng UV-K5 V3 serial framing, shared by the Fusion normal-mode protocol and
// the factory bootloader. Independent implementation; the wire facts follow the
// pinned Fusion v7.0.0 source (App/app/uart.c, App/driver/eeprom_compat.c) and
// UV Studio 2.7.0 (Apache-2.0), see THIRD_PARTY_NOTICES.md.

export const MSG = Object.freeze({
  DEV_INFO_REQ: 0x0514,
  DEV_INFO_RESP: 0x0515,
  BOOTLOADER_NOTICE: 0x0518,
  PROG_FW: 0x0519,
  PROG_FW_RESP: 0x051a,
  READ_EEPROM: 0x051b,
  READ_EEPROM_RESP: 0x051c,
  WRITE_EEPROM: 0x051d,
  WRITE_EEPROM_RESP: 0x051e,
  BOOTLOADER_VERSION: 0x0530,
  REBOOT: 0x05dd,
});

const MASK = Uint8Array.of(0x16, 0x6c, 0x14, 0xe6, 0x2e, 0x91, 0x0d, 0x40,
  0x21, 0x35, 0xd5, 0x40, 0x13, 0x03, 0xe9, 0x80);

export function crc16xmodem(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function mask(bytes) {
  for (let i = 0; i < bytes.length; i++) bytes[i] ^= MASK[i % MASK.length];
  return bytes;
}

/** Frame one message: AB CD, length, masked (type, size, payload, CRC), DC BA. */
export function encode(type, payload = new Uint8Array(0)) {
  const body = new Uint8Array(4 + payload.length + (payload.length % 2));
  const view = new DataView(body.buffer);
  view.setUint16(0, type, true);
  view.setUint16(2, payload.length, true);
  body.set(payload, 4);
  const frame = new Uint8Array(body.length + 8);
  const out = new DataView(frame.buffer);
  out.setUint16(0, 0xcdab, true);
  out.setUint16(2, body.length, true);
  frame.set(body, 4);
  out.setUint16(4 + body.length, crc16xmodem(body), true);
  out.setUint16(6 + body.length, 0xbadc, true);
  mask(frame.subarray(4, 6 + body.length));
  return frame;
}

/**
 * Incremental decoder. Feed bytes as they arrive; take() returns complete
 * messages ({type, data, raw}) and drops noise between frames.
 */
export class Decoder {
  #buffer = new Uint8Array(0);

  push(bytes) {
    const next = new Uint8Array(this.#buffer.length + bytes.length);
    next.set(this.#buffer);
    next.set(bytes, this.#buffer.length);
    this.#buffer = next;
  }

  take() {
    const out = [];
    for (;;) {
      const buf = this.#buffer;
      let start = -1;
      for (let i = 0; i + 1 < buf.length; i++) {
        if (buf[i] === 0xab && buf[i + 1] === 0xcd) { start = i; break; }
      }
      if (start < 0) {
        this.#buffer = buf.length && buf[buf.length - 1] === 0xab ? buf.slice(-1) : new Uint8Array(0);
        return out;
      }
      if (buf.length - start < 8) { this.#buffer = buf.slice(start); return out; }
      const length = buf[start + 2] | (buf[start + 3] << 8);
      if (length < 4 || length > 512) { this.#buffer = buf.slice(start + 2); continue; }
      const end = start + 6 + length;
      if (buf.length < end + 2) { this.#buffer = buf.slice(start); return out; }
      if (buf[end] !== 0xdc || buf[end + 1] !== 0xba) { this.#buffer = buf.slice(start + 2); continue; }
      const raw = buf.slice(start, end + 2);
      const body = mask(buf.slice(start + 4, end));
      this.#buffer = buf.slice(end + 2);
      const view = new DataView(body.buffer);
      const type = view.getUint16(0, true);
      const size = view.getUint16(2, true);
      out.push({ type, data: body.slice(4, 4 + Math.min(size, length - 4)), raw });
    }
  }
}

// ---- message payloads ----------------------------------------------------

export function deviceInfoRequest(session) {
  const p = new Uint8Array(4);
  new DataView(p.buffer).setUint32(0, session >>> 0, true);
  return encode(MSG.DEV_INFO_REQ, p);
}

export function readRequest(offset, size, session) {
  const p = new Uint8Array(8);
  const v = new DataView(p.buffer);
  v.setUint16(0, offset, true);
  p[2] = size;
  v.setUint32(4, session >>> 0, true);
  return encode(MSG.READ_EEPROM, p);
}

/** Only the boot-logo record is writable from this flasher; see LOGO in radio.mjs. */
export function writeRequest(offset, data, session) {
  const p = new Uint8Array(8 + data.length);
  const v = new DataView(p.buffer);
  v.setUint16(0, offset, true);
  p[2] = data.length;
  p[3] = 0; // never the lock-screen password override
  v.setUint32(4, session >>> 0, true);
  p.set(data, 8);
  return encode(MSG.WRITE_EEPROM, p);
}

export function bootloaderVersionReply(version) {
  const p = new Uint8Array(4);
  p.set(new TextEncoder().encode(version.slice(0, 4)));
  return encode(MSG.BOOTLOADER_VERSION, p);
}

/** One 256-byte page of the application image for the factory bootloader. */
export function programRequest(stamp, page, pages, bytes) {
  const p = new Uint8Array(268);
  const v = new DataView(p.buffer);
  v.setUint32(0, stamp >>> 0, true);
  v.setUint16(4, page, true);
  v.setUint16(6, pages, true);
  p.set(bytes, 12);
  return encode(MSG.PROG_FW, p);
}

export function cString(bytes) {
  let end = bytes.indexOf(0);
  if (end < 0) end = bytes.length;
  return new TextDecoder("ascii").decode(bytes.subarray(0, end));
}
