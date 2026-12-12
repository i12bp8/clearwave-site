# SPDX-License-Identifier: Apache-2.0
"""Offline release and repository integration tests."""
import hashlib
import json
from pathlib import Path
import struct
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
import zlib

import build
import latest


class SiteTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)

    def test_release(self):
        image = struct.pack("<II", 0x20004000, 0x8002809) + bytes(248)
        item = dict(file="clearwave-native.bin", size=256, pages=1, padding=0,
                    last_address="0x080028FF", sha256=hashlib.sha256(image).hexdigest())
        tx = dict(item, file="clearwave-native-tx.bin")
        for entry in [item, tx]:
            (self.root / entry["file"]).write_bytes(image)
        manifest = self.root / "release.json"
        pin = self.root / "pinned"
        manifest.write_text(json.dumps(dict(item, transmit=tx)))
        pin.write_bytes(manifest.read_bytes())
        build.verify_release(self.root, pin)
        (self.root / tx["file"]).write_bytes(image[:-1] + b"X")
        with self.assertRaisesRegex(ValueError, "digest"):
            build.verify_release(self.root, pin)
        pin.write_bytes(b"{}")
        with self.assertRaisesRegex(ValueError, "tag"):
            build.verify_release(self.root, pin)

    def test_corrupt_package_even_when_digest_matches(self):
        code = b"abcd"
        data = bytearray(64)
        struct.pack_into("<4sHHIIHHIII", data, 0, b"CWA1", 1, 1, 4, zlib.crc32(code),
                         0, 0, 0, 0, 0x20000000)
        data[32:36] = b"Test"
        struct.pack_into("<I", data, 60, zlib.crc32(data[:60]))
        (self.root / "catalog.json").write_text('{"apps":[]}')
        for content in [code, b"abce"]:
            (self.root / "script.cwa").write_bytes(data + content)
            (self.root / "runtime.json").write_text(json.dumps({"sha256":hashlib.sha256(data+content).hexdigest()}))
            if content == code:
                build.verify_apps(self.root)
            else:
                with self.assertRaisesRegex(ValueError, "CRC"):
                    build.verify_apps(self.root)

    def test_stable_release_only(self):
        meta = {"tag_name":"v1.0.0", "draft":False, "prerelease":False, "assets":[]}
        for name in ("release.json", "clearwave-native.bin", "clearwave-native-tx.bin"):
            url = "https://github.com/example/clearwave-firmware/releases/download/v1.0.0/" + name
            meta["assets"].append(dict(name=name, browser_download_url=url))
        with patch.object(latest, "fetch", side_effect=[json.dumps(meta), b'{"version":"1.0.0"}', b"rx", b"tx"]):
            self.assertEqual(latest.latest("example", self.root / "assets"), "v1.0.0")
        beta = json.loads(json.dumps(meta).replace("v1.0.0", "v0.1.0-beta.1"))
        beta.update(prerelease=True, published_at="2026-01-01")
        missing = latest.HTTPError("", 404, "", None, None)
        with patch.object(latest, "fetch", side_effect=[missing, json.dumps([beta]),
                          b'{"version":"0.1.0-beta.1"}', b"rx", b"tx"]):
            self.assertEqual(latest.latest("example", self.root / "beta"), "v0.1.0-beta.1")
        for change in (dict(draft=True), dict(prerelease=True), dict(tag_name="../main"), dict(assets=[])):
            with patch.object(latest, "fetch", return_value=json.dumps(dict(meta, **change))):
                with self.assertRaises(ValueError):
                    latest.latest("example", self.root / "bad")

    def test_pages_prefix(self):
        page = self.root / "index.html"
        page.write_text('<a href="/lab">Lab</a><a href="https://example.org/">External</a>')
        protocol = self.root / "radio.mjs"
        protocol.write_text('const version = last.split("/")[1]; fetch("/apps/catalog.json")')
        build.pages(self.root, "example", "/clearwave-site", {})
        self.assertIn('split("/")', protocol.read_text())
        self.assertIn('fetch("/clearwave-site/apps/catalog.json")', protocol.read_text())
        self.assertIn('href="/clearwave-site/lab/"', page.read_text())
        self.assertIn('href="https://example.org/"', page.read_text())
