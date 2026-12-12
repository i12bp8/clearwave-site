// SPDX-License-Identifier: Apache-2.0
// Firmware checks before anything is sent to a radio. Mirrors
// tools/check_fusion_image.py: application bounds, stack and reset vectors, and the
// Fusion FWAT package trailer with its CRC-32.
import { APP_REGION_BYTES } from "./radio.mjs";

const FLASH_START = 0x08002800;
const RAM_START = 0x20000000;
const RAM_END = 0x20004000;
const TRAILER = 16;

export class ImageError extends Error {}

let crcTable;
export function crc32(bytes) {
  crcTable ??= Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let crc = 0xffffffff;
  for (const byte of bytes) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Split a release file into the application image the bootloader writes and the
 * optional asset pack. Plain images have no trailer and are returned as is.
 */
export function splitPackage(bytes) {
  if (bytes.length >= TRAILER) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const at = bytes.length - TRAILER;
    if (view.getUint32(at, true) === 0x54415746) { // "FWAT"
      const imageBytes = view.getUint32(at + 4, true);
      const packBytes = view.getUint32(at + 8, true);
      if (imageBytes + packBytes !== at) throw new ImageError("The firmware package layout is damaged.");
      if (crc32(bytes.subarray(0, at)) !== view.getUint32(at + 12, true)) {
        throw new ImageError("The firmware package failed its checksum.");
      }
      return { image: bytes.slice(0, imageBytes), assets: bytes.slice(imageBytes, at) };
    }
  }
  return { image: bytes, assets: null };
}

/** Structural checks on an application image; throws ImageError. */
export function verifyImage(image) {
  if (image.length < 8 || image.length > APP_REGION_BYTES) {
    throw new ImageError("This file does not fit the radio's application region.");
  }
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  const stack = view.getUint32(0, true);
  const reset = view.getUint32(4, true);
  if (!(stack > RAM_START && stack <= RAM_END) || stack % 8) {
    throw new ImageError("This file is not a UV-K5 V3 firmware image (stack pointer).");
  }
  const entry = reset & ~1;
  if (!(reset & 1) || entry < FLASH_START + 8 || entry >= FLASH_START + image.length) {
    throw new ImageError("This file is not a UV-K5 V3 firmware image (reset vector).");
  }
}

/** Load a catalog entry or local file into a checked, ready-to-write image. */
export async function prepare(bytes, expected = null) {
  const digest = await sha256(bytes);
  if (expected?.sha256 && digest !== expected.sha256) {
    throw new ImageError("The downloaded firmware does not match its published checksum.");
  }
  const { image, assets } = splitPackage(bytes);
  verifyImage(image);
  return { image, assets, sha256: digest, size: bytes.length };
}
