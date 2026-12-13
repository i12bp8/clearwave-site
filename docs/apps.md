# Building a ClearWave app

A ClearWave app is a small native Rust program. It gets the keypad, the 128 × 64 display, the receiver, the audio sampler, the broadcast FM chip and a little storage. You build it on your computer, try it in the browser simulator, then install it on your radio from Radio Lab.

## From idea to radio

1. **Get the SDK.** Download it from [Create](https://i12bp8.github.io/clearwave-site/lab/#create). You need the pinned Rust toolchain with the `thumbv6m-none-eabi` target and GNU Arm binutils.
2. **Start a project.** From the SDK root, run `python3 tools/clearapp.py new Laps --github YOUR_LOGIN`. This creates `radio-apps/laps` with a working starter.
3. **Build.** Run `cargo generate-lockfile --offline` inside `radio-apps`, then `bash tools/build_apps.sh` from the root. Packages land in `target/app-candidates/`.
4. **Run it in the browser.** In Radio Lab, open **Apps → Test a local app**, choose your `.cwa` and select **Run in simulator**. The simulator runs the exact package on an emulated Cortex-M0+ with the same API. No cable or radio needed.
5. **Try it on your radio.** Connect a radio running ClearWave and select **Install for testing**. Confirm on the keypad. A matching name replaces the earlier version.
6. **Share it.** Open a pull request on [clearwave-apps](https://github.com/i12bp8/clearwave-apps). Reviewed apps join the catalog and the simulator.

## Your first app

```rust
#![no_std]
#![no_main]
use clearwave_app::{Font, Key, Modulation, Radio};

clearwave_app::entry!(main);

fn main(r: Radio) {
    r.tune(r.frequency(), Modulation::Fm);
    loop {
        let level = r.rssi(); // 0–511, about half a dB per step
        r.clear();
        r.text(2, 2, Font::Normal, b"Signal", true);
        r.fill(2, 24, (level / 4) as u8, 10, true);
        r.present();
        if r.key() == Some(Key::Exit) {
            return; // back to the Apps menu
        }
        r.delay_ms(50);
    }
}
```

`main` runs until it returns. The radio then shows the Apps menu and retunes its own receiver.

## API reference

Every call lives on `Radio`, which `entry!` hands to `main`. The SDK targets API level 2. Newer firmware keeps older calls working, and `r.level()` reports what the radio offers.

### Time and keys

| Call | Notes |
| --- | --- |
| `now_ms() -> u32` | Milliseconds since power-on. Wraps after about 49 days. |
| `delay_ms(ms: u32)` | Waits up to 10 s per call. Keep loops at 10–50 ms so keys feel instant. |
| `key() -> Option<Key>` | The next debounced press. Up and Down repeat while held. `Key` is `Menu`, `Exit`, `Up`, `Down`, `Star`, `F`, `Side1`, `Side2` or `Digit(0..=9)`. |

### Display

| Call | Notes |
| --- | --- |
| `clear()` | Clears the frame to white. |
| `fill(x, y, w, h, ink)` | Filled rectangle. `ink` true draws black. One-pixel lines are rectangles. |
| `text(x, y, font, bytes, ink) -> u8` | ASCII text. Returns the x after the last glyph. `Font::Tiny` (small uppercase), `Font::Normal`, `Font::Big` (digits, point and minus only). |
| `present()` | Sends the changed parts of the frame to the LCD. Draw everything, then present once per loop. |

The screen is 128 × 64 pixels, origin at the top left.

### Receiver

| Call | Notes |
| --- | --- |
| `tune(frequency_10hz, Modulation) -> bool` | 18–1300 MHz in 10 Hz units: 14552500 is 145.525 MHz. `Fm`, `Am`, `Usb`, plus `FmAudio` and `Discriminator`, which route audio to the sampler with the speaker off. Returns false when refused. |
| `rssi() -> u16` | Raw strength 0–511. `panel::dbm(raw)` converts to approximate dBm, `panel::level(raw)` to a 0–120 bar. |
| `speaker(on)` | Plays received audio while tuned. |
| `frequency() -> u32` | Where the radio was tuned when the app started. |
| `activity(index) -> u32` | Recent receive frequencies, newest first. Zero ends the list. |
| `decoder_input(frequency, mode) -> bool` | Prefers a silent audio route. If the radio has none, asks the owner before using the speaker. |

### Audio sampling

| Call | Notes |
| --- | --- |
| `audio_open()`, `audio_close()` | Start and stop capture of received audio. Always close before returning. |
| `audio_sample() -> u16` | One 12-bit sample centred on 2048. |
| `Sampler::<PERIOD>` | Takes samples at a fixed rate from the 48 MHz clock. `Sampler::<6000>` gives 8 kHz. |

The `dsp` module has `power` (a Goertzel detector for one tone) and `pitch` (the frequency of a clean single tone). Together they cover CTCSS-style tones, Morse, DTMF pairs and simple AFSK.

### Broadcast FM

| Call | Notes |
| --- | --- |
| `broadcast(tenths, audible)` | Tunes 87.5–108.0 MHz in 100 kHz steps (875–1080) and optionally plays it. |
| `broadcast_locked() -> bool` | True when the FM chip reports a station. |

### Storage and assets

| Call | Notes |
| --- | --- |
| `load() -> [u8; 32]` | This app's settings. All 0xFF before the first save. |
| `save(&[u8; 32]) -> bool` | A flash write, staged so a power cut cannot damage the app. Save on exit or on request, never in a loop. |
| `asset_read(offset, buffer) -> usize` | Reads data packaged with the app: fonts, tables, maps or images, up to about 4 KB. |
| `review_import()` | Asks the radio to show its channel import prompt after the app returns. Only M on the radio grants access. |

### Layout helpers

`panel` draws a consistent instrument screen: `begin(r, title, status)` for the title bar, `hint(r, keys)` for the key bar (it also presents), `tiny`, `number` and `frequency` for labels and values.

## How the radio works

- **Processor.** A PY32F071 Cortex-M0+ at 48 MHz. No hardware divide and no floating point. Integer maths and shifts keep apps fast and small.
- **Receiver.** A BK4819 covers 18–1300 MHz. Retuning takes a few milliseconds. For a sweep, tune, wait about 10 ms, then read `rssi`.
- **Audio.** The sampler reads the receiver's audio output through a 12-bit ADC. `FmAudio` and `Discriminator` give a silent path for decoders. `Discriminator` is wide enough for 9600 bit/s data.
- **Broadcast FM.** A separate BK1080 chip. It shares the speaker with the main receiver, so the API switches between them for you.
- **Display.** A 128 × 64 ST7565 LCD driven in 8-pixel-high pages. Only changed pages are sent, so small updates are cheap.

## Fitting in 4 KB

An app has 4092 bytes for code and constants and runs from RAM. It cannot have static variables: keep state on the stack or in the 32-byte store. These keep apps small:

- Avoid `core::fmt`, `format!` and panics with messages. Use `panel::number` and byte strings.
- Avoid `/` and `%` on variables in hot paths. Multiply and shift instead. The FM Radio app divides by ten with `(x * 52429) >> 19`.
- Put tables and images in assets and read them with `asset_read`.
- Build in release mode. The workspace profile already uses `opt-level = "z"`, LTO and abort on panic.

A panic shows *App stopped*. On a radio this needs a restart. In the simulator, EXIT returns to Apps.

## Share with the community

Test the exact package in **Apps → Test a local app**, in the simulator and on your radio. Add a short description, a 128 × 64 screenshot and a button guide. See [the FM Radio manifest](https://github.com/i12bp8/clearwave-apps/blob/main/radio-apps/fm-radio/Cargo.toml) for the button metadata. Follow the [submission guide](https://github.com/i12bp8/clearwave-apps/blob/main/CONTRIBUTING.md) to request a review. A local test never publishes your app.

Apps are trusted native code with full access to the radio. API level 2 has no transmit call. Transmit apps are planned for a later API level, with the same band, power and time limits as the radio itself.
