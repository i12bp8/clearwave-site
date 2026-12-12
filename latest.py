#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Resolve a published release once, and archive every published release.
Download only fixed asset names."""
import json
import os
from pathlib import Path
import re
import sys
import urllib.request
from urllib.error import HTTPError

TAG = r"v[0-9]+(?:\.[0-9]+){2}(?:-beta\.[0-9]+)?"
ASSETS = ("release.json", "clearwave-native.bin", "clearwave-native-tx.bin")
# Releases kept on the site, newest first, and the changelog text kept per release.
KEEP = 12
NOTES_MAX = 20_000


def fetch(url, limit):
    req = urllib.request.Request(url, headers={"User-Agent": "clearwave-pages"})
    if url.startswith("https://api.github.com/") and os.getenv("GH_TOKEN"):
        req.add_unredirected_header("Authorization", "Bearer " + os.environ["GH_TOKEN"])
    with urllib.request.urlopen(req, timeout=30) as res:
        data = res.read(limit+1)
        if len(data) > limit:
            raise ValueError("Oversized response")
        return data


def latest(owner, output):
    if not re.fullmatch(r"[a-zA-Z0-9-]+", owner):
        raise ValueError("Invalid owner")
    repo = owner + "/clearwave-firmware"
    endpoint = f"https://api.github.com/repos/{repo}/releases"
    try:
        release = json.loads(fetch(endpoint + "/latest", 2_000_000))
        if release["draft"] or release["prerelease"] or not re.fullmatch(r"v[0-9]+(?:\.[0-9]+){2}", release["tag_name"]):
            raise ValueError("Expected a published vN.N.N release")
    except HTTPError as error:
        if error.code != 404:
            raise
        candidates = json.loads(fetch(endpoint + "?per_page=50", 2_000_000))
        release = max((item for item in candidates if not item["draft"] and item["prerelease"]
                       and re.fullmatch(r"v[0-9]+(?:\.[0-9]+){2}-beta\.[0-9]+", item["tag_name"])),
                      key=lambda item: item["published_at"])
    download(repo, release, output)
    return release["tag_name"]


def download(repo, release, output):
    tag = release["tag_name"]
    if not re.fullmatch(TAG, tag):
        raise ValueError("Unexpected tag " + tag)
    output.mkdir()
    for name in ASSETS:
        url = f"https://github.com/{repo}/releases/download/{tag}/{name}"
        if [a["browser_download_url"] for a in release["assets"] if a["name"] == name] != [url]:
            raise ValueError("Missing or unexpected asset " + name)
        (output / name).write_bytes(fetch(url, 120832))
    if json.loads((output / "release.json").read_bytes())["version"] != tag[1:]:
        raise ValueError("Tag and manifest disagree")


def archive(owner, output):
    """Every published release, newest first, with the manifest reviewed in its
    tag saved as pinned.json and its release notes for the changelog."""
    if not re.fullmatch(r"[a-zA-Z0-9-]+", owner):
        raise ValueError("Invalid owner")
    repo = owner + "/clearwave-firmware"
    items = json.loads(fetch(f"https://api.github.com/repos/{repo}/releases?per_page=50", 2_000_000))
    published = sorted((item for item in items if not item["draft"] and re.fullmatch(TAG, item["tag_name"])),
                       key=lambda item: item["published_at"], reverse=True)[:KEEP]
    if not published:
        raise ValueError("No published releases")
    output.mkdir()
    index = []
    for release in published:
        tag = release["tag_name"]
        page = f"https://github.com/{repo}/releases/tag/{tag}"
        if release["html_url"] != page:
            raise ValueError("Unexpected release page for " + tag)
        download(repo, release, output / tag)
        pinned = f"https://raw.githubusercontent.com/{repo}/{tag}/simulator/web/firmware/release.json"
        (output / tag / "pinned.json").write_bytes(fetch(pinned, 4096))
        index.append({"tag": tag, "version": tag[1:], "published": release["published_at"],
                      "prerelease": bool(release["prerelease"]), "url": page,
                      "notes": (release.get("body") or "")[:NOTES_MAX]})
    (output / "index.json").write_text(json.dumps(index, indent=2) + "\n")
    return [item["tag"] for item in index]


if __name__ == "__main__":
    print("tag=" + latest(sys.argv[1], Path(sys.argv[2])))
    if len(sys.argv) > 3:
        archive(sys.argv[1], Path(sys.argv[3]))
