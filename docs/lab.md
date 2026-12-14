# Connect a radio

[Radio Lab](https://i12bp8.github.io/clearwave-site/lab/) has five tabs. Boot image previews and transfers startup artwork. Remote mirrors the radio. Apps lists packages and space on the device. Create gets you started with the Rust SDK. Firmware shows the beta version and checksums.

## Before you connect

You need a desktop computer with Chrome or Edge, a CH340 programming cable (USB 1A86:7523), a charged battery and a way to restore your original firmware. If any of these checks are unfamiliar, [try the simulator](https://i12bp8.github.io/clearwave-site/) first.

**First setup clears your channels and settings.** A backup contains radio data, not a copy of the running firmware. Keep the backup private and keep a separate matching recovery image.

## Which firmware are you coming from?

| Starting point | What to do |
| --- | --- |
| Stock 7.x | Start in normal receive mode. Lab recognizes 7.00.11 and checks the memory layout on unfamiliar stock versions. |
| Fusion 7.0.0 | Export your channel lists first. Lab saves the active configuration, calibration and logo. Archive other banks separately. |
| ClearWave | Back up again. A completed setup normally carries forward across updates. Stop if Welcome appears unexpectedly. |
| Other or unknown | If Lab refuses the read, use only a verified current backup from this unit. Without that and a confirmed board match, stop. |

Export any channels you want to reuse with the software for your current firmware before switching. The installer backup is for recovery. CHIRP needs a fresh download after setup.

## Install the base firmware

**Start in Firmware.** Remote needs a radio running ClearWave. You can browse apps and use the simulator while you check compatibility.

1. Verify the board, processor, storage layout and original bootloader (7.00.07) independently. The intended target is the **UV-K5(8) V3 with a PY32F071**. A model name or USB cable alone cannot confirm a match. If in doubt, stay in the simulator.
2. Read the [release notes](https://github.com/i12bp8/clearwave-firmware/releases/tag/v0.1.0-beta.14) and [hardware checklist](https://github.com/i12bp8/clearwave-firmware/blob/main/HARDWARE_SAFETY.md). Hardware testing is limited. A failed install can leave your radio unusable.
3. Use receive-only operation and turn off voice activation (VOX) before connecting. Before any write, verify recovery with the original bootloader and a known-good matching recovery image. Keep two independent backups from this unit and compare calibration. A saved configuration alone cannot restore firmware.
4. Open [Firmware](https://i12bp8.github.io/clearwave-site/lab/#firmware) in a desktop browser with Web Serial. Read and download a backup or supply a verified earlier backup for this exact radio. If you cannot do either, stop.
   For a live read, save **Download backup** and **calibration.dat**. Choose both files together in **Check your saved files**. Lab verifies the files locally. A mismatch keeps Continue locked. The earlier-backup option checks file integrity but cannot identify which radio supplied it.
5. Review the model, build, power and backup checks. Receive only is the default. Keep the cable and power stable. If installation fails, stop and record the error before taking any recovery action.

After a successful install, restart normally. Leave programming mode before using Remote.

## First start

At **Welcome**, pressing **M** will erase the old channels, settings, apps, voice prompts and logs and set up PMR446 channels 1–16 in scan list 1 (narrow FM, on PMR 1, dual watch off). The factory calibration is never erased. Until you press M the radio receives but saves nothing; **EXIT** asks again at the next start. Keep the radio on during setup. If it is interrupted, it asks again at the next start.

## Connect to Radio Lab

1. Close other serial tools and connect the programming cable. Power on normally.
2. Select **Already on ClearWave → Connect radio**. Choose the cable in the browser. The mirror starts once Lab receives a complete screen.
3. Use **Remote** to press any key on the radio from the browser, or tune directly. No setting on the radio is needed. PTT is never available remotely. Lab asks before each local test install. The Transmit page and channel import approval require the radio’s own keys.

Once you see the live display, [add FM Radio](install-apps.md) or open the RF log in Remote to export a CSV. Disconnect Lab before [programming channels](chirp.md). Press **M 4** on the radio to scan your saved channels.

## If you get stuck

- No port appears? Check desktop Web Serial support and the CH340 driver. Close other serial tools and browser tabs.
- Wrong layout or calibration mismatch? Stop. Keep both copies and the exact error message. Never substitute another unit’s calibration.
- Transfer interrupted? Preserve the error and follow your verified recovery plan. Do not retry blindly.
- [Report a problem](https://github.com/i12bp8/clearwave-firmware/issues) with your board, previous firmware, beta version and steps. Keep backup files, calibration and personal channel lists private.

Refreshing the same tab reopens a single matching authorized cable when the browser permits it. Use **Disconnect** to stop reconnecting. Refresh never resumes an installation. Keep the tab open during transfers.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| No cable picker | Use desktop Chrome or Edge over HTTPS and check site permissions. |
| Port busy | Close other Lab tabs and channel editors. Check the plug is fully seated. |
| Update mode detected | Power off and restart normally for Remote. |
| Install button disabled | Check that the display is live, the radio reports app storage and the title fits. At capacity only updates are available. |
| Preview changes while the radio stays still | Create uses a local display and simulated signal. Return to Remote for the physical screen. |

The browser handles the connection and backups locally. Keep backups private. When [reporting an issue](https://github.com/i12bp8/clearwave-site/issues), include the browser, firmware version and exact steps. Leave out personal channels, calibration files and serial numbers.

## Personalize the boot image

1. Open **Radio Lab → Boot image** with a compatible ClearWave build. Connect the radio and choose **Get from radio**. Download the bitmap to keep an exact backup or save a PNG for editing.
2. Enter a callsign or choose a PNG, JPEG, WebP or 1,024-byte radio bitmap. Lab converts it locally to the 128 × 64 monochrome display. Try solid black and white for lettering or dithering for photos. Adjust framing, threshold and inversion while watching the preview.
3. Return the radio to its home screen. Upload the preview, confirm in Lab and press **M on the radio** when prompted. **EXIT** cancels before saving. Keep power connected until Lab reads the image back and confirms the match.
4. Restart to see the image. To restore the original artwork, choose **Factory logo** and upload that preview.

An interrupted save can erase the previous image. ClearWave uses its built-in artwork when a custom image fails validation. Previewing and downloading leave the radio unchanged.
