# Credits and sources

ClearWave is independent Rust firmware by i12bp8. The original interface, pixel fonts, icons, drivers and app tools are part of ClearWave. The project uses the Apache 2.0 license for original work.

## Radio research

We thank Armel F4HWN and muzkr for their work on [Quansheng firmware](https://github.com/armel/uv-k1-k5v3-firmware-custom/tree/v7.0.0), and Dual Tachyon, Egzumer, OneOfEleven and fagci for earlier work on the Quansheng platform. Their published sources made it possible to study the board, radio controls, settings formats and display timing.

ClearWave runs its own startup code and drivers. Register layouts were checked against the Puya PY32F071 device headers, credited to Puya and STMicroelectronics under BSD-3-Clause.

## How we test

The simulator exercises the interface and runs native app packages with modeled inputs. Hardware testing is limited. The [memory benchmarks](https://github.com/i12bp8/clearwave-firmware/blob/main/BENCHMARKS.md) measure individual routines in an emulator. Radio sensitivity, battery life and end-to-end speed still need physical measurements.

AI tools helped with implementation, tests and documentation. You can [inspect the firmware](https://github.com/i12bp8/clearwave-firmware), [read the app source](https://github.com/i12bp8/clearwave-apps) or [report a website issue](https://github.com/i12bp8/clearwave-site/issues).

## Hardware

Quansheng makes the handheld radio. ClearWave is an independent project with no manufacturer affiliation. The current target is the UV-K5(8) V3 with a PY32F071 microcontroller.
