# Program channels with CHIRP

ClearWave beta 14 programs over the cable after first setup. The radio needs no key press and no app. Calibration, transmit settings and band locks never come from the cable. Anyone with a cable can change a running radio's channels, so only connect it to computers you trust.

There are two ways to do it. The command-line tool is the most reliable. CHIRP's own window works too, with the known issues listed below.

## Before you start

1. Close Radio Lab and any other serial program. Start the radio normally with VOX off. If cable use has caused transmission, keep it off.
2. Push the programming cable fully into the radio. A plug that sits a millimetre short loses data and can register stray PTT presses.
3. Install [CHIRP next](https://chirpmyradio.com/). The command-line tool uses it too.

## Recommended: the command-line tool

Download [clearwave_chirp.py](https://raw.githubusercontent.com/i12bp8/clearwave-firmware/main/tools/clearwave_chirp.py). It finds the cable on its own. On first use it downloads Fusion's CHIRP driver from the official Fusion release and checks it against a pinned SHA-256. You don't need developer mode or **Load module**.

```sh
python3 clearwave_chirp.py export channels.csv     # the radio's channels as a CSV
python3 clearwave_chirp.py import channels.csv --scan-list 2 --list-name AIR
python3 clearwave_chirp.py download radio.img      # a file CHIRP's window opens
python3 clearwave_chirp.py upload radio.img
```

`import` reads the radio, writes only the rows your CSV lists (by its **Location** column) and uploads. Before uploading it saves the radio's previous contents as an `.img` next to the CSV, so `upload` can put them back. Use CHIRP's CSV format: export one from CHIRP or with `export`, edit it, import it.

- **Scan lists:** `--scan-list N` (1–24) puts the imported channels in that list, and `--list-name` gives it up to three letters. Without it, new channels are not in any list and scans skip them.
- **Airband:** channels between 108 and 137 MHz get the channel's TX lock automatically, so they stay receive-only.
- **Lost blocks:** the cable sometimes drops a block. The tool sends it again, up to four times, instead of giving up.
- **Check first:** add `--dry-run` to see the changes without writing.

## In CHIRP's window

1. In CHIRP choose **Help → Developer mode**, restart, then **File → Load module** and select **f4hwn.chirp.v7.0.0.py** from the [official Fusion 7.0.0 release](https://github.com/armel/uv-k1-k5v3-firmware-custom/releases/tag/v7.0.0). Load it again each time you restart CHIRP. A driver runs code on your computer, so only load a trusted copy.
2. Choose **Radio → Download from radio**. Select your cable, **Quansheng**, then **UV-K1 & UV-K5 V3 (F4HWN)**. Save this first download unchanged and edit a copy.
3. Edit, then **Radio → Upload to radio**. The radio shows **Cable import**, then **Import complete**, and restarts.

Known issues in beta 14:

- **Uploads can stop partway** with *Header short read* when the cable drops a block. The radio keeps showing *Ready for CHIRP*. Restart the radio and upload again, or use the command-line tool, which resends lost blocks.
- **New channels in empty rows are skipped by scans**, even with a scan list set in CHIRP: the driver leaves unused bits set that ClearWave reads as "don't scan". You can still browse and tune them with **✱**. The command-line tool's `--scan-list` sets them correctly. A firmware fix is planned.

## Build a listening list

Use an empty memory row. Give it a short name and enter a known local frequency in MHz. Choose the mode used by that service. Leave **Duplex** blank. Leave tone squelch off unless you know the required tone.

| What you want to hear | Starting point |
| --- | --- |
| PMR446 | First setup already supplies 16 narrow FM memories in list 1 |
| Local amateur voice | Use the published FM or narrow FM mode and tuning step for the station |
| Aviation voice | Use AM (or narrow AM) and the published frequency where listening is permitted. Turn on the memory's TX lock (**Properties → TX Lock**), which the command-line tool does for you |

To reuse channels from other software, export a CSV there, check every frequency, mode, duplex and tone, and import it. Keep the original file.

## After uploading

- Press **✱** to browse channels.
- To scan a list, press **Side 1** (Scan), highlight **Channels**, press **✱** until your list shows, then **M** to confirm and **M** to start. During a channel scan, **2 0 1** selects list 1.
- Close CHIRP before reconnecting Lab.

**Import stopped?** Earlier blocks may already have changed. Restart the radio, download again and compare with your saved copy before using it. Never write another radio's image or the installer JSON through CHIRP.

The [settings compatibility table](https://github.com/i12bp8/clearwave-firmware/blob/main/docs/chirp.md) lists what carries over. Transmit permissions stay under local radio control.
