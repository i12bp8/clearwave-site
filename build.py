#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Assemble the public site from three clean source trees and a release."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import zlib

from latest import ASSETS, TAG

SITE = Path(__file__).resolve().parent


def require(ok, message):
    if not ok:
        raise ValueError(message)


def verify_release(path, pinned):
    raw = (path / "release.json").read_bytes()
    require(raw == pinned.read_bytes(), "Release metadata differs from the reviewed tag")
    info = json.loads(raw)
    for entry, suffix in [(info, ""), (info["transmit"], "-tx")]:
        name = f"clearwave-native{suffix}.bin"
        image = (path / name).read_bytes()
        n = len(image)
        pages = (n + 255) // 256
        require(192 <= n <= 0x1d800 and n == entry["size"] and entry["file"] == name, name)
        require(hashlib.sha256(image).hexdigest() == entry["sha256"], name + " digest mismatch")
        stack, reset = struct.unpack_from("<II", image)
        # API 5 reserves the top of RAM for app images, moving the stack top
        # down from the original 0x20004000; accept both layouts.
        require(stack in (0x20003880, 0x20004000) and reset & 1 and 0x8002800 < reset < 0x8002800+n, name + " vectors")
        require(entry["pages"] == pages and entry["padding"] == 256 * pages - n
                and entry["last_address"] == f"0x{0x80027ff + 256*pages:08X}", name + " geometry")
    return info


def publish_releases(archive, firmware, current):
    """Serve every archived release under firmware/<tag>/ with a releases.json
    index. Each one is checked against the manifest reviewed in its own tag."""
    index = json.loads((archive / "index.json").read_text())
    require(any(item["version"] == current["version"] for item in index), "Current release missing from the archive")
    listing = []
    for item in index:
        tag = item["tag"]
        require(re.fullmatch(TAG, tag) and item["version"] == tag[1:], "Unexpected tag " + tag)
        require(item["url"].startswith("https://github.com/") and isinstance(item["notes"], str), tag + " metadata")
        info = verify_release(archive / tag, archive / tag / "pinned.json")
        require(info["version"] == item["version"], tag + " version")
        if item["version"] == current["version"]:
            require((archive / tag / "release.json").read_bytes() == (firmware / "release.json").read_bytes(),
                    "Archived and current release differ")
        (firmware / tag).mkdir()
        for name in ASSETS:
            shutil.copy2(archive / tag / name, firmware / tag / name)
        listing.append(dict(item, current=item["version"] == current["version"]))
    (firmware / "releases.json").write_text(json.dumps({"releases": listing}, indent=2) + "\n")
    return listing


def verify_apps(folder):
    catalog = json.loads((folder / "catalog.json").read_text())["apps"]
    runtime = [dict(json.loads((folder / "runtime.json").read_text()), file="runtime.dat")]
    names, files = set(), set()
    for app in [*catalog, *runtime]:
        file = app["file"]
        require((file == "runtime.dat" or re.fullmatch(r"[a-z0-9-]+\.cwa", file)) and file not in files, file)
        files.add(file)
        data = (folder / file).read_bytes()
        require(hashlib.sha256(data).hexdigest() == app["sha256"], file + " digest")
        magic, version, level, size, crc, assets, flags, asset_crc, entry, base = struct.unpack_from("<4sHHIIHHIII", data)
        require(level in (1, 2, 3, 4, 5) and (magic, version, base) == (b"CWA1", 1, 0x20000000), file + " ABI")
        require(flags == 0 or (flags == 1 and level >= 4), file + " flags")
        ram = int.from_bytes(data[56:60], "little")
        limit = 8096 - 3 - assets if flags == 1 else 4092
        require(0 <= entry < size <= limit and entry % 2 == 0 and assets <= 4000
                and (size <= ram <= 0x2400 if flags == 1 else ram == 0)
                and len(data) == 64 + size + assets, file + " bounds")
        require(zlib.crc32(data[:60]) == int.from_bytes(data[60:64], "little")
                and zlib.crc32(data[64:64+assets]) == asset_crc and zlib.crc32(data[64+assets:]) == crc,
                file + " CRC")
        name = data[32:48].rstrip(b"\0").decode("ascii")
        require(name and name.casefold() not in names, file + " duplicate title")
        names.add(name.casefold())
        if file != "runtime.dat":
            require(file == app["id"]+".cwa" and name == app["name"] and len(data) == app["size"]
                    and data[48:56].rstrip(b"\0").decode() == app["version"], file + " metadata")
        else:
            require(assets == 0, "Script runtime must have empty assets")
    require(files - {"runtime.dat"} == {f.name for f in folder.glob("*.cwa")}, "Unexpected or stale packages")
    return catalog


# Tested on a physical radio. New builds require a fresh digest review.
TESTED_PACKAGES = {
    ("spectrum", "0.2.1"): "5308b4a6cb3d70b56d01330bf230ee04657f1d44c0aff33e47806003a1f734d0",
}


def community_catalog(folder, candidates, owner, revision):
    """Keep approved packages byte-identical and validate every new listing."""
    reviewed = {app["id"]: app for app in verify_apps(folder)}
    catalog = []
    seen = set()
    for entry in json.loads((candidates / "catalog.json").read_text())["apps"]:
        name = entry["id"]
        require(re.fullmatch(r"[a-z0-9-]+", name) and entry["file"] == name + ".cwa", "Invalid package name")
        require(name not in seen and name != "script", "Duplicate or reserved package")
        seen.add(name)
        previous = reviewed.get(name)
        if previous and previous["version"] == entry["version"] and previous["name"] == entry["name"]:
            # An SDK rebuild may differ. Only the exact reviewed artifact gets this badge.
            previous["tested"] = True
            catalog.append(previous)
            continue
        entry["tested"] = TESTED_PACKAGES.get((name, entry["version"])) == entry["sha256"]
        entry["source"] = f"https://github.com/{owner}/clearwave-apps/tree/{revision}/radio-apps/{name}"
        shutil.copyfile(candidates / entry["file"], folder / entry["file"])
        catalog.append(entry)
    for name in reviewed.keys() - seen:
        # Only remove files from the fresh staging directory, never source files.
        (folder / reviewed[name]["file"]).unlink()
    for app in catalog:
        data = (folder / app["file"]).read_bytes()
        require(len(data) >= 64, "Truncated package")
        app["api"] = int.from_bytes(data[6:8], "little")
        app["big"] = bool(data[18] & 1)
    catalog.sort(key=lambda app: (not app["tested"], app["name"].casefold()))
    (folder / "catalog.json").write_text(json.dumps({"apps": catalog}, indent=2) + "\n")
    return verify_apps(folder)


def revision(root, local):
    args = ["write-tree"] if local else ["rev-parse", "HEAD"]
    return subprocess.check_output(["git", "-C", root, *args], text=True).strip()


def pages(output, owner, base, sources):
    require(re.fullmatch(r"[a-zA-Z0-9-]+", owner), "Invalid GitHub owner")
    require(re.fullmatch(r"(/[a-zA-Z0-9_.-]+)?", base), "Invalid Pages path")
    repo = f"https://github.com/{owner}/clearwave-"
    origin = f"https://{owner}.github.io{base}/"
    routes = {"index.html": "", "docs.html": "docs.html", "lab/index.html": "lab/"}
    links = "".join(f"<url><loc>{origin}{route}</loc></url>\n" for route in routes.values())
    (output / "sitemap.xml").write_text(
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + links + "</urlset>\n")
    (output / "llms.txt").write_text(f"""# ClearWave

> Independent open-source Rust firmware for the Quansheng UV-K5(8) V3 with PY32F071.
> Experimental beta with limited hardware testing. Start with the receive-only build.

- [Interactive simulator]({origin})
- [Compatibility and backups]({origin}docs.html#doc-lab)
- [Program channels with CHIRP]({origin}docs.html#doc-chirp)
- [Boot image editor]({origin}lab/#boot)
- [App SDK and limits]({origin}docs.html#doc-build)
- [Radio Lab]({origin}lab/)
- [Firmware releases]({repo}firmware/releases)
- [Apps]({repo}apps)
- [Website]({repo}site)
- [Deployed revisions]({origin}sources.json)
""")
    for path in output.rglob("*"):
        if path.suffix not in (".html", ".mjs"):
            continue
        text = path.read_text()
        if path.name == "index.html" and path.parent.name == "lab":
            text = text.replace("<!-- community -->", f'''<div class="community">
              <strong>Contribute to ClearWave</strong>
              <a href="{repo}apps/blob/main/CONTRIBUTING.md">Submit an app ↗</a>
              <a href="{repo}firmware/releases/tag/v{sources["version"]}">Current beta ↗</a>
              <a href="{repo}site">Site source ↗</a></div>''')
        key = path.relative_to(output).as_posix()
        if key in routes and "</head>" in text:
            canonical = origin + routes[key]
            title = re.search(r"<title>(.*?)</title>", text)[1]
            desc = re.search(r'<meta name="description" content="([^"]+)"', text)[1]
            card = "share.png" if (output / "share.png").is_file() else "screens/radio.png"
            meta = f"""<link rel="canonical" href="{canonical}">
  <meta property="og:url" content="{canonical}">
  <meta property="og:type" content="website">
  <meta property="og:title" content="{title}">
  <meta property="og:description" content="{desc}">
  <meta property="og:image" content="{origin}{card}">
  <meta name="twitter:card" content="summary_large_image">"""
            if key == "index.html":
                schema = {"@context": "https://schema.org", "@type": "SoftwareSourceCode",
                          "name": "ClearWave", "url": origin, "codeRepository": repo+"firmware",
                          "license": "https://www.apache.org/licenses/LICENSE-2.0",
                          "programmingLanguage": "Rust", "version": sources["version"], "description": desc}
                meta += '<script type="application/ld+json">' + json.dumps(schema) + "</script>"
            text = text.replace("noindex, nofollow", "index, follow").replace("</head>", meta+"\n</head>")
        # The site is authored at / and Pages may serve it under /repo/.
        # Restrict rewriting to URL sites. In particular, keep the bootloader
        # protocol's slash delimiter intact.
        pattern = r'((?:href=|src=|from |fetch\(|\.href = )")/(?=[a-zA-Z?#]|")'
        text = re.sub(pattern, lambda m: m[1] + base + "/", text)
        text = text.replace(f'href="{base}/lab"', f'href="{base}/lab/"').replace(f'href="{base}/lab#', f'href="{base}/lab/#')
        path.write_text(text)
    (output / "sources.json").write_text(json.dumps(sources, indent=2) + "\n")
    (output / ".nojekyll").touch()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("firmware", "apps", "release", "work"):
        parser.add_argument(arg, type=Path)
    parser.add_argument("--owner", required=True)
    parser.add_argument("--base", default="")
    parser.add_argument("--local", action="store_true", help="Use staged tree IDs for unpublished snapshots")
    parser.add_argument("--test", action="store_true")
    parser.add_argument("--releases", type=Path, help="Archive written by latest.py: every published release")
    parser.add_argument("--released-firmware", type=Path, required=True)
    parser.add_argument("--reviewed-apps", type=Path, required=True)
    args = parser.parse_args()
    fw, apps, release, work = (p.resolve() for p in (args.firmware, args.apps, args.release, args.work))
    manifest = Path("simulator/web/firmware/release.json")
    reviewed = args.reviewed_apps.resolve()
    tagged = args.released_firmware.resolve()
    info = verify_release(release, tagged / manifest)
    api = Path("firmware/core/src/app.rs")
    require((fw / api).read_bytes() == (apps / api).read_bytes(), "SDK and released API differ")
    runtime = Path("firmware/core/src/runtime.rs")
    require((fw / runtime).read_bytes() == (apps / runtime).read_bytes(), "API 5 runtime differs")
    sources = {"reviewedApps": revision(reviewed,args.local), "releaseFirmware": revision(tagged,args.local), "version": info["version"], "firmware": revision(fw,args.local), "apps": revision(apps,args.local), "site": revision(SITE,args.local)}
    work.mkdir(parents=True, exist_ok=False)
    # The browser simulator (simulator/src) and the guide (docs) belong to the
    # site: the simulator builds against the released firmware UI and runs
    # catalog apps on an emulated MCU.
    for root, folders in [(fw, ["firmware", ".cargo"]),
                          (apps, ["radio-apps"]), (SITE, ["simulator/web", "simulator/src", "docs", "tools"])]:
        for folder in folders:
            shutil.copytree(root / folder, work / folder, ignore=shutil.ignore_patterns("target", "__pycache__", ".git"))
    for name in ("Cargo.lock", "Cargo.toml", "rust-toolchain.toml", "simulator/Cargo.toml",
                 "LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"):
        shutil.copy2(fw / name, work / name)
    for name in ("native-image.test.mjs", "browser.test.mjs", "studio.test.mjs"):
        shutil.copy2(SITE / "simulator" / name, work / "simulator" / name)
    for name in ("build_apps.sh", "pack_app.py", "app_catalog.py", "sdk_archive.py", "clearapp.py"):
        shutil.copy2(apps / "tools" / name, work / "tools" / name)
    (work / "target").mkdir()
    (work / manifest).parent.mkdir(exist_ok=True)
    shutil.copy2(release / "release.json", work / manifest)
    for image in (info, info["transmit"]):
        shutil.copy2(release / image["file"], work / "target" / image["file"])
    subprocess.run(["bash", "tools/test_apps.sh"], cwd=apps, check=True)
    subprocess.run(["bash", "tools/build_apps.sh"], cwd=reviewed, check=True)
    subprocess.run(["bash", "tools/build_apps.sh"], cwd=work, check=True)
    folder = work / "simulator/web/apps"
    catalog = json.loads((folder / "catalog.json").read_text())["apps"]
    for app in catalog:
        app["source"] = f'https://github.com/{args.owner}/clearwave-apps/tree/{sources["reviewedApps"]}/radio-apps/{app["id"]}'
    (folder / "catalog.json").write_text(json.dumps({"apps": catalog}, indent=2) + "\n")
    env = dict(os.environ, CW_REVIEWED_APPS=str(reviewed / "target/app-candidates"))
    subprocess.run(["bash", "tools/build_simulator.sh"], cwd=work, check=True, env=env)
    out = work / "target/clearwave-simulator"
    shutil.copytree(work / "simulator/web/screens", out / "screens")
    current = verify_release(out / "firmware", fw / manifest)
    community_catalog(out / "apps", work / "target/app-candidates", args.owner, sources["apps"])
    if args.releases:
        publish_releases(args.releases.resolve(), out / "firmware", current)
    if args.test:
        subprocess.run(["node", "simulator/studio.test.mjs"], cwd=work, check=True)
        subprocess.run(["node", "simulator/browser.test.mjs", "--public"], cwd=work, check=True, env=dict(env, CW_TEST_DEMOS="1"))
    pages(out, args.owner, args.base, sources)
    print(out)


if __name__ == "__main__":
    main()
