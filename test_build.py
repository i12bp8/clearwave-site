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

    def test_release_accepts_api5_stack(self):
        image = struct.pack("<II", 0x20003880, 0x8002809) + bytes(248)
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

    def test_corrupt_package_even_when_digest_matches(self):
        code = b"abcd"
        data = bytearray(64)
        struct.pack_into("<4sHHIIHHIII", data, 0, b"CWA1", 1, 1, 4, zlib.crc32(code),
                         0, 0, 0, 0, 0x20000000)
        data[32:36] = b"Test"
        struct.pack_into("<I", data, 60, zlib.crc32(data[:60]))
        (self.root / "catalog.json").write_text('{"apps":[]}')
        for content in [code, b"abce"]:
            (self.root / "runtime.dat").write_bytes(data + content)
            (self.root / "runtime.json").write_text(json.dumps({"sha256":hashlib.sha256(data+content).hexdigest()}))
            if content == code:
                build.verify_apps(self.root)
            else:
                with self.assertRaisesRegex(ValueError, "CRC"):
                    build.verify_apps(self.root)

    def test_catalog_tracks_installable_packages_and_preserves_reviewed_bytes(self):
        apps = self.root / "apps"
        candidates = self.root / "candidates"
        apps.mkdir()
        candidates.mkdir()

        def package(folder, name, version, code):
            header = bytearray(64)
            struct.pack_into("<4sHHIIHHIII", header, 0, b"CWA1", 1, 2, 4,
                             zlib.crc32(code), 0, 0, 0, 0, 0x20000000)
            header[32:32+len(name)] = name.encode()
            header[48:48+len(version)] = version.encode()
            struct.pack_into("<I", header, 60, zlib.crc32(header[:60]))
            data = header + code
            file = name.lower() + ".cwa"
            (folder / file).write_bytes(data)
            return dict(id=name.lower(), file=file, name=name, version=version,
                        size=len(data), sha256=hashlib.sha256(data).hexdigest())

        runtime = package(apps, "Script", "1", b"abcd")
        (apps / "script.cwa").rename(apps / "runtime.dat")
        (apps / "runtime.json").write_text(json.dumps(runtime))
        fm = package(apps, "FM", "1", b"1234")
        rebuilt = package(candidates, "FM", "1", b"5678")
        new = package(candidates, "Meter", "1", b"abcd")
        new["tested"] = True  # A submission cannot decide its own review status.
        (apps / "catalog.json").write_text(json.dumps({"apps": [fm]}))

        def stage(entries):
            (candidates / "catalog.json").write_text(json.dumps({"apps": entries}))
            return build.community_catalog(apps, candidates, "owner", "revision")

        self.assertEqual([a["id"] for a in stage([rebuilt])], ["fm"])
        listings = stage([rebuilt, new])
        self.assertEqual([a["tested"] for a in listings], [True, False])
        self.assertEqual(listings[0]["sha256"], fm["sha256"])
        self.assertTrue(listings[1]["source"].endswith("/revision/radio-apps/meter"))
        self.assertEqual(listings[1]["api"], 2)
        update = package(candidates, "FM", "2", b"9999")
        listings = stage([update])
        self.assertFalse((apps / "meter.cwa").exists())
        self.assertFalse(listings[0]["tested"])
        self.assertEqual(listings[0]["sha256"], update["sha256"])
        with self.assertRaisesRegex(ValueError, "digest"):
            stage([dict(new, sha256="incorrect")])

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

    def release(self, folder, version, image):
        folder.mkdir(parents=True)
        item = dict(file="clearwave-native.bin", size=256, pages=1, padding=0,
                    last_address="0x080028FF", sha256=hashlib.sha256(image).hexdigest())
        tx = dict(item, file="clearwave-native-tx.bin")
        for entry in [item, tx]:
            (folder / entry["file"]).write_bytes(image)
        manifest = json.dumps(dict(item, version=version, transmit=tx)).encode()
        (folder / "release.json").write_bytes(manifest)
        return manifest

    def test_archive_serves_every_release_checked_against_its_tag(self):
        image = struct.pack("<II", 0x20004000, 0x8002809) + bytes(248)
        archive, firmware = self.root / "releases", self.root / "firmware"
        firmware.mkdir()
        index = []
        for version in ("0.1.0-beta.3", "0.1.0-beta.2"):
            manifest = self.release(archive / ("v" + version), version, image)
            (archive / ("v" + version) / "pinned.json").write_bytes(manifest)
            index.append(dict(tag="v" + version, version=version, published="2026", prerelease=True,
                              url="https://github.com/example/clearwave-firmware/releases/tag/v" + version,
                              notes="### Changes\n- Remove apps"))
        (archive / "index.json").write_text(json.dumps(index))
        current = self.release(firmware / "current", "0.1.0-beta.3", image)
        (firmware / "release.json").write_bytes(current)
        listing = build.publish_releases(archive, firmware, json.loads(current))
        self.assertEqual([(r["tag"], r["current"]) for r in listing], [("v0.1.0-beta.3", True), ("v0.1.0-beta.2", False)])
        self.assertEqual(json.loads((firmware / "releases.json").read_text())["releases"][1]["notes"], "### Changes\n- Remove apps")
        self.assertEqual((firmware / "v0.1.0-beta.2" / "clearwave-native.bin").read_bytes(), image)
        # An older release whose manifest differs from its tag is refused.
        (archive / "v0.1.0-beta.2" / "pinned.json").write_bytes(b"{}")
        fresh = self.root / "fresh"
        fresh.mkdir()
        (fresh / "release.json").write_bytes(current)
        with self.assertRaisesRegex(ValueError, "tag"):
            build.publish_releases(archive, fresh, json.loads(current))
        # The current release must be in the archive.
        (archive / "index.json").write_text(json.dumps(index[1:]))
        with self.assertRaisesRegex(ValueError, "missing"):
            build.publish_releases(archive, firmware, json.loads(current))

    def test_archive_downloads_published_releases_newest_first(self):
        def meta(tag, published, **extra):
            m = dict(tag_name=tag, draft=False, prerelease=True, published_at=published, body="Notes " + tag,
                     html_url="https://github.com/example/clearwave-firmware/releases/tag/" + tag, assets=[])
            for name in latest.ASSETS:
                m["assets"].append(dict(name=name, browser_download_url=
                                        f"https://github.com/example/clearwave-firmware/releases/download/{tag}/{name}"))
            return dict(m, **extra)
        listing = [meta("v0.1.0-beta.2", "2026-01-02"), meta("v0.1.0-beta.3", "2026-01-03"),
                   meta("v0.1.0-beta.9", "2026-01-09", draft=True), meta("nightly", "2026-01-10")]
        replies = [json.dumps(listing)]
        for tag in ("v0.1.0-beta.3", "v0.1.0-beta.2"):
            replies += [json.dumps({"version": tag[1:]}).encode(), b"rx", b"tx", b"{}"]
        with patch.object(latest, "fetch", side_effect=replies) as fetch:
            self.assertEqual(latest.archive("example", self.root / "a"), ["v0.1.0-beta.3", "v0.1.0-beta.2"])
        self.assertIn("raw.githubusercontent.com/example/clearwave-firmware/v0.1.0-beta.3/", fetch.call_args_list[4][0][0])
        index = json.loads((self.root / "a" / "index.json").read_text())
        self.assertEqual(index[0]["notes"], "Notes v0.1.0-beta.3")
        with patch.object(latest, "fetch", return_value=json.dumps([meta("v0.1.0-beta.3", "1", html_url="https://evil.example/")])):
            with self.assertRaises(ValueError):
                latest.archive("example", self.root / "b")

    def test_pages_prefix(self):
        page = self.root / "index.html"
        page.write_text('<a href="/?demo=spectrum">Spectrum</a><a href="/lab">Lab</a><a href="https://example.org/">External</a>')
        protocol = self.root / "radio.mjs"
        protocol.write_text('const version = last.split("/")[1]; fetch("/apps/catalog.json")')
        build.pages(self.root, "example", "/clearwave-site", {})
        self.assertIn('split("/")', protocol.read_text())
        self.assertIn('fetch("/clearwave-site/apps/catalog.json")', protocol.read_text())
        self.assertIn('href="/clearwave-site/?demo=spectrum"', page.read_text())
        self.assertIn('href="/clearwave-site/lab/"', page.read_text())
        self.assertIn('href="https://example.org/"', page.read_text())
