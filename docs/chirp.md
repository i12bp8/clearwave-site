# Program channels with CHIRP

ClearWave beta 14 programs straight from CHIRP after first setup: plug in, download, edit, upload. The radio needs no key press and no app. Uploads have been tested against an emulated radio with Fusion's own CHIRP driver, but not yet on a physical radio. Keep a backup before writing to hardware.

## Connect once

1. Close Radio Lab and any other serial program. Start the radio normally in receive-only mode with VOX off. If cable use has caused transmission, keep it off.
2. Install [CHIRP next](https://chirpmyradio.com/). Get **f4hwn.chirp.v7.0.0.py** from the [official Fusion 7.0.0 release](https://github.com/armel/uv-k1-k5v3-firmware-custom/releases/tag/v7.0.0). A driver runs code on your computer. Only load a trusted copy.
3. In CHIRP choose **Help → Developer mode**, restart, then **File → Load module**. Select the driver. Load it again each time you restart CHIRP.
4. Choose **Radio → Download from radio**. Select your cable, **Quansheng**, then **UV-K1 & UV-K5 V3 (F4HWN)**. Save this first download unchanged and edit a copy.

## Build a listening list

Use an empty memory row. Give it a short name and enter a known local frequency in MHz. Choose the mode used by that service. Leave **Duplex** blank. Leave tone squelch off unless you know the required tone.

| What you want to hear | Starting point |
| --- | --- |
| PMR446 | First setup already supplies 16 narrow FM memories in list 1 |
| Local amateur voice | Use the published FM or narrow FM mode and tuning step for the station |
| Aviation voice | Use AM (or narrow AM) and the published frequency where listening is permitted. Turn on the memory's TX lock (**Properties → TX Lock**) so it stays receive-only |

Group memories by scan list. To reuse channels from other software, import a compatible CSV into the fresh download and review every frequency, mode, duplex and tone. Keep the original file. Other direct programming tools have not been verified.

## Send and check

1. Return to the home screen and choose **Radio → Upload to radio**. The radio shows **Cable import** while the channels arrive. No key press is needed.
2. Wait for **Import complete** and a restart. Download again to check the edited channels. Close CHIRP before reconnecting Lab.
3. Press **✱** to browse channels or **M 4** to [start scanning](scanning.md). During a channel scan, **2 0 1** selects list 1.

Anyone with a cable can now change a running radio's channels this way, so only connect it to computers you trust. Calibration, transmit settings and band locks never come from the cable.

**Import stopped?** Earlier blocks may already have changed. Restart, download again and compare with your saved copy before using the radio. Never write another radio’s image or the installer JSON through CHIRP.

## From the command line

The firmware repository includes `tools/clearwave_chirp.py`, which does the same without the CHIRP window. It needs CHIRP installed. It finds the cable on its own and downloads Fusion's driver from the official release on first use, checking it against a pinned SHA-256. You don't need developer mode or **Load module**.

```sh
python3 tools/clearwave_chirp.py export channels.csv    # radio → CSV you can edit
python3 tools/clearwave_chirp.py import channels.csv    # set those channels, then upload
python3 tools/clearwave_chirp.py download radio.img     # a file CHIRP desktop opens
python3 tools/clearwave_chirp.py upload radio.img
```

`import` changes only the rows the CSV lists, saves the radio's previous contents as an `.img` next to the CSV first, and gives channels between 108 and 137 MHz a TX lock. Add `--dry-run` to see the changes without writing.

See the [settings compatibility table](https://github.com/i12bp8/clearwave-firmware/blob/main/docs/chirp.md) for what carries over. Transmission permissions stay under local radio control.
