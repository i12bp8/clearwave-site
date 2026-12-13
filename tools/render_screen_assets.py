#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Render the reviewed PBM snapshots as website screen images.

The front-end gallery uses PNG because browsers cannot display PBM. The
converter is dependency-free and deterministic: the same committed snapshot
always produces the same bytes.
"""

import argparse
from pathlib import Path
import struct
import zlib

PAPER = (249, 215, 156)
INK = (39, 31, 22)
ROOT = Path(__file__).resolve().parents[1]
SNAPSHOTS = ROOT / "firmware/ui/tests/snapshots"
# The UV-K5 LCD pixel is 4 wide by 5 tall, so the screen is 1.6 : 1 (512×320 here).
CELL_W, CELL_H = 4, 5
OUTPUT = ROOT / "simulator/web/screens"


def read_pbm(path):
    """Return (width, height, rows) where rows are lists of booleans."""
    data = path.read_bytes()
    magic, rest = data[:2], data[2:]
    if magic != b"P4":
        raise ValueError(f"{path.name}: expected a binary PBM")
    tokens, offset = [], 0
    while len(tokens) < 2:
        while offset < len(rest) and rest[offset : offset + 1].isspace():
            offset += 1
        start = offset
        while offset < len(rest) and not rest[offset : offset + 1].isspace():
            offset += 1
        if start == offset:
            raise ValueError(f"{path.name}: truncated header")
        tokens.append(int(rest[start:offset]))
    offset += 1  # single whitespace byte after the height
    width, height = tokens
    stride = (width + 7) // 8
    body = rest[offset : offset + stride * height]
    if len(body) != stride * height:
        raise ValueError(f"{path.name}: truncated pixel data")
    rows = []
    for y in range(height):
        row = body[y * stride : (y + 1) * stride]
        rows.append([bool(row[x >> 3] & (0x80 >> (x & 7))) for x in range(width)])
    return width, height, rows


def png(width, height, rows, paper=PAPER, ink=INK):
    raw = bytearray()
    for row in rows:
        raw.append(0)  # filter type 0
        for pixel in row:
            raw.extend(ink if pixel else paper)
    def chunk(tag, payload):
        return (
            struct.pack(">I", len(payload))
            + tag
            + payload
            + struct.pack(">I", zlib.crc32(tag + payload) & 0xFFFFFFFF)
        )
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(bytes(raw), 9))
        + chunk(b"IEND", b"")
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check",
        action="store_true",
        help="Fail when a generated image is missing or out of date",
    )
    args = parser.parse_args()

    snapshots = sorted(SNAPSHOTS.glob("*.pbm"))
    if {p.stem for p in snapshots} != {"apps_empty", "banks", "channels", "controls", "dual", "keypad", "launcher", "radio", "settings"}:
        raise SystemExit(f"Expected nine reviewed snapshots, found {len(snapshots)}")
    OUTPUT.mkdir(parents=True, exist_ok=True)
    stale = []
    for path in snapshots:
        width, height, rows = read_pbm(path)
        if (width, height) != (128, 64):
            raise SystemExit(f"{path.name}: unexpected geometry {width}x{height}")
        target = OUTPUT / f"{path.stem}.png"
        cells = [
            [pixel for pixel in row for _ in range(CELL_W)]
            for row in rows
            for _ in range(CELL_H)
        ]
        image = png(width * CELL_W, height * CELL_H, cells)
        if args.check:
            if not target.exists() or target.read_bytes() != image:
                stale.append(target.name)
            continue
        target.write_bytes(image)
        print(f"Wrote {target.relative_to(ROOT)} ({len(image)} B)")
    if stale:
        raise SystemExit("Out-of-date screen images: " + ", ".join(stale))
    if args.check:
        print("Screen images match the reviewed snapshots.")


if __name__ == "__main__":
    main()
