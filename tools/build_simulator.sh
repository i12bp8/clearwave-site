#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
set -euo pipefail

root=$(cd -- "$(dirname -- "$0")/.." && pwd -P)
cd "$root"
if [[ -x .reference/cargo-home/bin/cargo ]]; then
    export CARGO_HOME="$root/.reference/cargo-home" RUSTUP_HOME="$root/.reference/rustup-home"
    export PATH="$CARGO_HOME/bin:$PATH"
fi
# Keep build paths out of public images and panic locations.
export RUSTFLAGS="--remap-path-prefix=$root=/clearwave"
cargo build --locked --offline --release -p clearwave-simulator \
    --target wasm32-unknown-unknown --target-dir "$root/target"
output="$root/target/clearwave-simulator"
mkdir -p "$output"
python3 "$root/tools/render_screen_assets.py"
cp simulator/web/{index.html,sim.css,guide.mjs,sim.mjs,lcd-paint.mjs,favicon.svg} "$output"
python3 "$root/tools/render_docs.py" "$output/docs.html"
cp target/wasm32-unknown-unknown/release/clearwave_simulator.wasm "$output"
# Move obsolete generated files out of the web root on upgrades.
archive=""
for item in lab apps flasher.html firmware flasher screens; do
    if [[ -e "$output/$item" ]]; then
        archive=${archive:-$(mktemp -d "$root/target/previous-site.XXXXXX")}
        mv "$output/$item" "$archive/"
    fi
done
mkdir -p "$output/lab"
cp simulator/web/lab/{index.html,lab.css,lab.mjs,viewer.mjs,studio.mjs} "$output/lab/"
cp simulator/web/flasher/{serial,protocol,notes}.mjs "$output/lab/"
# Only the exact packages approved after private testing can reach Lab.
mkdir -p "$output/apps"
python3 tools/app_release.py --stage "$output/apps" --reviewed-dir "${CW_REVIEWED_APPS:-target/app-candidates}"
python3 tools/sdk_archive.py "$output/apps/clearwave-sdk.zip"
# Only stage the exact candidate reviewed for the current installer.
release=simulator/web/firmware/release.json
# CW_PREVIEW=1 builds the public preview without the installer.
if [[ -z "${CW_PREVIEW:-}" && -f target/clearwave-native.bin && -f $release ]] && python3 -c 'import hashlib, json, sys; r = json.load(open(sys.argv[1])); d = open(sys.argv[2], "rb").read(); sys.exit(not (len(d) == r["size"] and hashlib.sha256(d).hexdigest() == r["sha256"]))' "$release" target/clearwave-native.bin; then
    node simulator/native-image.test.mjs
    mkdir -p "$output"/{flasher,firmware}
    cp simulator/web/flasher/{native,radio,protocol,firmware,serial,sim-radio,notes}.mjs "$output/flasher/"
    cp target/clearwave-native.bin "$release" "$output/firmware/"
    # The transmit build is offered only when it also matches the approved release.
    if [[ -f target/clearwave-native-tx.bin ]] && python3 -c 'import hashlib, json, sys; r = json.load(open(sys.argv[1]))["transmit"]; d = open(sys.argv[2], "rb").read(); sys.exit(not (len(d) == r["size"] and hashlib.sha256(d).hexdigest() == r["sha256"]))' "$release" target/clearwave-native-tx.bin; then
        cp target/clearwave-native-tx.bin "$output/firmware/"
    fi
    if [[ -n "${CW_UPDATE_BACKUP:-}" ]]; then
        python3 tools/check_update_backup.py "$CW_UPDATE_BACKUP"
        sha256sum "$output/firmware/clearwave-native.bin" | cut -d' ' -f1 > "$output/firmware/preflight.txt"
    fi
    cp simulator/web/native-install.html "$output/flasher.html"
    sed -i '/id="unavailable"/d' "$output/lab/index.html"
fi
# Fingerprint script and stylesheet links so browsers never run a stale page.
stamp=$(cat simulator/web/*.mjs simulator/web/*.css simulator/web/lab/* simulator/web/flasher/*.mjs \
    simulator/web/*.html target/wasm32-unknown-unknown/release/clearwave_simulator.wasm | sha256sum | cut -c1-12)
find "$output" -type f \( -name '*.html' -o -name '*.mjs' \) -print0 |
    xargs -0 sed -i -E "s/(\.(mjs|css|wasm))([\"'])/\1?v=$stamp\3/g"
printf '%s\n' "$output"
