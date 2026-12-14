<a href="https://i12bp8.github.io/clearwave-site/lab/"><img width="100%" alt="ClearWave Radio Lab for the Quansheng UV-K5(8) V3" src="cover.svg"></a>

<p align="center">
  <strong>A browser workspace for the Quansheng UV-K5(8) V3</strong>
</p>

<p align="center">
  <a href="https://github.com/i12bp8/clearwave-site/actions/workflows/pages.yml"><img alt="Build status" src="https://github.com/i12bp8/clearwave-site/actions/workflows/pages.yml/badge.svg?branch=main"></a>
  <a href="https://github.com/i12bp8/clearwave-firmware/releases"><img alt="Experimental beta" src="https://img.shields.io/badge/firmware-experimental%20beta-ff893f?labelColor=203434"></a>
  <a href="LICENSE"><img alt="Apache 2.0 license" src="https://img.shields.io/badge/license-Apache%202.0-88c7b5?labelColor=203434"></a>
</p>

<p align="center">
  <strong><a href="https://i12bp8.github.io/clearwave-site/lab/">Launch Radio Lab →</a></strong><br>
  <sub><a href="https://i12bp8.github.io/clearwave-site/">Simulator</a> &nbsp; · &nbsp; <a href="https://i12bp8.github.io/clearwave-site/docs.html">Guide</a> &nbsp; · &nbsp; <a href="https://github.com/i12bp8/clearwave-firmware">Firmware</a> &nbsp; · &nbsp; <a href="https://github.com/i12bp8/clearwave-apps">Apps</a></sub>
</p>

> [!CAUTION]
> **Only transmit where your licence allows it.** You alone are responsible for every
> transmission made with this firmware. Transmit only on the frequencies, power levels
> and modes that your amateur radio licence, or a licence-free service such as PMR446,
> permits in your country. Unlocking bands, raising power or changing band profiles
> does not make a transmission legal. Unlicensed transmission can interfere with
> emergency, aviation and maritime services and can lead to fines or confiscation of
> equipment. When in doubt, stay on the receive-only build. See the
> [transmit guide](https://github.com/i12bp8/clearwave-firmware/blob/main/docs/transmit.md).

## Try it without hardware

[Launch Spectrum](https://i12bp8.github.io/clearwave-site/?demo=spectrum) and press **M** to explore the waterfall, or [tune FM Radio](https://i12bp8.github.io/clearwave-site/?demo=fm-radio). The simulator runs the same native app packages that Lab installs. Signals and timing are modeled. The simulator cannot verify RF performance.

## Choose your starting point

| If you want to… | Open |
| --- | --- |
| Test the keypad with sample signals | [Simulator](https://i12bp8.github.io/clearwave-site/) |
| Program channels and modes | [CHIRP guide](https://i12bp8.github.io/clearwave-site/docs.html#doc-chirp) |
| Make a custom startup screen | [Boot image](https://i12bp8.github.io/clearwave-site/lab/#boot) |
| Check a radio running another firmware | [Compatibility and backups](https://i12bp8.github.io/clearwave-site/docs.html#doc-lab) |
| Try catalog apps without a radio | [Simulator](https://i12bp8.github.io/clearwave-site/) (M then 5) |
| Build your own app with the Rust SDK | [Create](https://i12bp8.github.io/clearwave-site/lab/#create) |
| Inspect the source behind an app | [Catalog](https://i12bp8.github.io/clearwave-site/lab/#apps) |
| Verify the deployed versions | [Source revisions](https://i12bp8.github.io/clearwave-site/sources.json) |

The simulator, guide, app catalog and installer are static files. Web Serial runs in
the browser. Backups stay on your computer. The experimental firmware has limited hardware testing.

## Run locally

Use the pinned firmware revision in .github/workflows/pages.yml and clearwave-apps/main for the simulator and SDK. Check out the current firmware release tag as released-firmware and the reviewed app revision as reviewed-apps. Put the three public assets for that tag in `release/`. Install Rust 1.92.0 with the Wasm and ARM targets, GNU Arm binutils, Python 3.11+, Node 24 and Chromium.

```sh
python3 build.py ../clearwave-firmware ../clearwave-apps release work --released-firmware released-firmware --reviewed-apps reviewed-apps --owner OWNER --test
python3 -m http.server 8000 --bind 127.0.0.1 --directory work/target/clearwave-simulator
```

Open [Radio Lab](http://127.0.0.1:8000/lab/). Use a new work directory for each build. Set `CHROMIUM` to the browser executable if needed.

## How updates land

The Pages workflow checks on pushes to this site, twice an hour and on manual runs. Each run checks out clearwave-apps/main and builds its installable packages. The SDK and script runtime are excluded from listings. The installer and browser simulator share one catalog. Removing a package from main removes its listing on the next successful build. A failed build leaves the last deployment intact.

Only merge apps you intend to list. FM Radio uses the pinned reviewed build. Other tested packages must match their version and SHA-256 in `TESTED_PACKAGES` in `build.py`. A new app or version is marked Experimental until its digest is reviewed. Lab always asks before installing an experimental app. Each listing links to its source commit. The installer uses the firmware release tag and the simulator uses the pinned firmware UI.

Only the current release is offered. Each release includes `release.json`, `clearwave-native.bin` and `clearwave-native-tx.bin`. The manifest must match the reviewed file in its tag byte for byte. The build checks both binaries, validates app headers and checksums, runs Chromium against a simulated radio and records the source revisions in `sources.json`. A failed run leaves the previous deployment in place.

Choose GitHub Actions as the Pages source. Project hosting uses the repository path by default. Set the repository variable `PAGES_BASE` to `/` for a dedicated domain. Restrict the github-pages environment to main. Protect main in all three projects and require review for SDK, workflow and native-code changes. Keep release tags immutable. No cross-repository write token is needed.

## Credits

ClearWave builds on the research of **[F4HWN Fusion](https://github.com/armel/uv-k1-k5v3-firmware-custom)** by Armel F4HWN, muzkr and the Fusion contributors, and on earlier Quansheng work by Dual Tachyon, Egzumer, OneOfEleven and fagci. ClearWave stores its data in Fusion 7.0.0's format and speaks its cable protocol, its own CHIRP driver was written against that research, and Armel's [UV Studio](https://github.com/armel/armel.github.io/tree/main/uvstudio) shaped this site's installer and backups. See the firmware's [credits](https://github.com/i12bp8/clearwave-firmware/blob/main/docs/credits.md).

## Contributing

[Report a problem or improve the site](CONTRIBUTING.md). Include the route,
screen size and browser so others can reproduce your experience.

---

**Development disclosure** · Agentic AI helped develop the firmware, Radio Lab and tests.
