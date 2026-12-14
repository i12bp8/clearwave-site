# Program channels with CHIRP

ClearWave beta 13 supports direct cable programming after first setup. No radio app is required. The driver has been tested against an emulated radio. Keep a backup before writing to hardware.

## Connect once

1. Close Radio Lab and any other serial program. Start the radio normally in receive-only mode with VOX off. If cable use has caused transmission, keep it off.
2. Install [CHIRP next](https://chirpmyradio.com/). Get **f4hwn.chirp.v7.0.0.py** from the [official Fusion 7.0.0 release](https://github.com/armel/uv-k1-k5v3-firmware-custom/releases/tag/v7.0.0). A driver runs code on your computer. Only load a trusted copy.
3. In CHIRP choose **Help → Developer mode**, restart, then **File → Load module**. Select the driver. Load it again each time you restart CHIRP.
4. Choose **Radio → Download from radio**. Select your cable, **Quansheng**, then **UV-K1 & UV-K5 V3 (F4HWN)**. Save this first download unchanged and edit a copy.

## Build a listening list

Use an empty memory row. Give it a short name and enter a known local frequency in MHz. Choose the mode used by that service. Set **Duplex** to **off** for listening-only memories. Leave tone squelch off unless you know the required tone.

| What you want to hear | Starting point |
| --- | --- |
| PMR446 | First setup already supplies 16 narrow FM memories in list 1 |
| Local amateur voice | Use the published FM or narrow FM mode and tuning step for the station |
| Aviation voice | Use AM and the published frequency where monitoring is permitted |

Group memories by scan list. To reuse channels from other software, import a compatible CSV into the fresh download and review every frequency, mode, duplex and tone. Keep the original file. Other direct programming tools have not been verified.

## Send and check

1. Return to the home screen and choose **Radio → Upload to radio**. Press **M on the radio** within five seconds to approve. **EXIT** refuses the upload.
2. Wait for **Import complete** and a restart. Download again to check the edited channels. Close CHIRP before reconnecting Lab.
3. Press **✱** to browse channels or **M 4** to [start scanning](scanning.md). During a channel scan, **2 0 1** selects list 1.

**Import stopped?** Earlier blocks may already have changed. Restart, download again and compare with your saved copy before using the radio. Never write another radio’s image or the installer JSON through CHIRP.

See the [settings compatibility table](https://github.com/i12bp8/clearwave-firmware/blob/main/docs/chirp.md) for what carries over. Transmission permissions stay under local radio control.
