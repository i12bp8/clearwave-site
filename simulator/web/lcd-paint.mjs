// SPDX-License-Identifier: Apache-2.0
// Draw a 128×64 monochrome frame the way the UV-K5 LCD shows it: pixels 4 wide by
// 5 tall (a 1.6 : 1 screen), solid, at the canvas's real on-screen resolution.
// Each pixel edge is rounded to a device pixel, so filled areas stay solid and
// no row or column is dropped at any size.

export const PAPER = "rgb(249, 215, 156)";
export const INK = "rgb(39, 31, 22)";

/** Size the canvas backing store to its displayed size (or `fallback` while hidden). */
export function fitCanvas(canvas, fallback = 1024) {
  const ratio = globalThis.devicePixelRatio || 1;
  const shown = canvas.getBoundingClientRect().width;
  const width = Math.max(128, Math.round((shown > 0 ? shown * ratio : fallback)));
  const height = Math.round((width * 5) / 8);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return { width, height };
}

/** lit(x, y) → boolean for x < 128, y < 64. */
export function paintLcd(canvas, lit, { paper = PAPER, ink = INK } = {}) {
  const { width, height } = fitCanvas(canvas);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = paper;
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = ink;
  const xs = Array.from({ length: 129 }, (_, x) => Math.round((x * width) / 128));
  const ys = Array.from({ length: 65 }, (_, y) => Math.round((y * height) / 64));
  for (let y = 0; y < 64; y++) {
    // Merge horizontal runs so a filled pill is one rectangle per row.
    for (let x = 0; x < 128; x++) {
      if (!lit(x, y)) continue;
      let end = x;
      while (end + 1 < 128 && lit(end + 1, y)) end++;
      ctx.fillRect(xs[x], ys[y], xs[end + 1] - xs[x], ys[y + 1] - ys[y]);
      x = end;
    }
  }
}

/** Lit test for an ST7565 page buffer (8 pages × 128 columns, bit 0 on top). */
export const fromPages = (pages) => (x, y) => (pages[(y >> 3) * 128 + x] >> (y & 7)) & 1;

/** Read back the lit pixels at cell centres, for tests. */
export function sample(canvas) {
  const { width, height } = canvas;
  const data = canvas.getContext("2d").getImageData(0, 0, width, height).data;
  const out = [];
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 128; x++) {
      const px = Math.floor(((x + 0.5) * width) / 128);
      const py = Math.floor(((y + 0.5) * height) / 64);
      out.push(data[(py * width + px) * 4] === 39 ? 1 : 0);
    }
  }
  return out;
}
