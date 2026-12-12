// SPDX-License-Identifier: Apache-2.0
// K5Viewer v2. Each tile contains a horizontal half-line, low bit first.
export class Viewer {
  pending = [];
  tiles = new Set();
  pixels = new Uint8Array(1024);
  get ready() { return this.tiles.size === 128; }

  push(chunk) {
    let changed = false;
    for (const byte of chunk) {
      const buf = this.pending;
      buf.push(byte);
      while (buf.length) {
        const size = buf[4] * 256 + buf[5];
        if ((buf[0] & 240) !== 240 || (buf.length > 1 && buf[1] !== 170)
          || (buf.length > 2 && buf[2] !== 85) || (buf.length > 3 && buf[3] !== 2)
          || (buf.length >= 6 && (size > 1152 || size % 9))) {
          buf.shift();
          continue;
        }
        if (buf.length < 6 || buf.length < 7 + size) break;
        if (buf[6 + size] !== 10) { buf.shift(); continue; }
        for (let i = 6; i < 6 + size; i += 9) {
          const index = buf[i];
          if (index >= 128) continue;
          this.tiles.add(index);
          for (let b = 0; b < 8; b++) this.pixels[index * 8 + b] = buf[i + 1 + b];
          changed = true;
        }
        buf.splice(0, 7 + size);
      }
    }
    return changed && this.ready;
  }
  lit(x, y) { return this.pixels[y * 16 + (x >> 3)] & (1 << (x & 7)); }
}

export function receiveRecord(op, mhz) {
  if (![1,2,3,4].includes(op)) throw new Error("Unknown receiver command");
  const bytes = new Uint8Array(16);
  bytes[0] = op;
  if (op === 4) {
    if (!Number.isFinite(mhz) || mhz < 18 || mhz > 1300) throw new Error("Choose 18–1300 MHz.");
    new DataView(bytes.buffer).setUint32(1, Math.round(mhz * 100000), true);
  }
  return bytes;
}
