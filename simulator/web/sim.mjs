// SPDX-License-Identifier: Apache-2.0
import { fromPages, paintLcd } from "./lcd-paint.mjs";

const byId = (id) => document.getElementById(id);
const canvas = byId("lcd");
const status = byId("sim-status");

// Offset traces of one waveform, drawn once at the panel's native aspect.
const waves = document.querySelector(".waves");
for (let i = 0; i < 32; i++) {
  const path = document.createElementNS(waves.namespaceURI, "path");
  const t = i / 31;
  path.setAttribute("d", `M-12 ${330 + 170*t} C85 ${325 + 60*t} 95 ${130 + 180*t} 202 ${190 + 140*t} S420 ${620 - 390*t} 510 ${396 - 154*t} S600 ${270 - 124*t} 660 ${270 - 150*t}`);
  waves.append(path);
}

async function start() {
  const response = await fetch(new URL("clearwave_simulator.wasm", import.meta.url));
  if (!response.ok) throw new Error(`Simulator download failed (${response.status})`);
  const { instance, module } = await WebAssembly.instantiate(await response.arrayBuffer());
  let wasm = instance.exports;

  // Install every catalog app into the simulated flash, checked against the
  // catalog's SHA-256. Apps run on an emulated Cortex-M0+, as on the radio.
  // Radio Lab hands over a local package to try here. It is read once and
  // never stored, so a reload shows only the catalog again.
  const handoffKey = "clearwave.sim.run";
  function takeLocalApp() {
    let handoff;
    try {
      handoff = JSON.parse(localStorage.getItem(handoffKey));
      localStorage.removeItem(handoffKey);
    } catch { return null; }
    if (!handoff || Date.now() - handoff.at > 10 * 60_000 || typeof handoff.data !== "string") return null;
    try {
      const bytes = Uint8Array.from(atob(handoff.data), c => c.charCodeAt(0));
      if (bytes.length > 8192) return null;
      new Uint8Array(wasm.memory.buffer, wasm.cw_app_buffer(), bytes.length).set(bytes);
      return wasm.cw_app_add(bytes.length) ? { name: String(handoff.name).slice(0, 16), slot: wasm.cw_app_count() - 1 } : { name: String(handoff.name).slice(0, 16), slot: -1 };
    } catch { return null; }
  }

  async function loadApps(folder = "apps", selected, target = wasm) {
    let apps = selected;
    if (!apps) {
      const response = await fetch(new URL("apps/catalog.json", import.meta.url), { cache: "no-cache" });
      if (!response.ok) return 0;
      apps = (await response.json()).apps;
    }
    let added = 0;
    for (const app of apps) {
      try {
        if (!/^[a-z0-9-]+\.cwa$/.test(app.file)) continue;
        const file = await fetch(new URL(folder + "/" + app.file, import.meta.url));
        if (!file.ok) continue;
        const bytes = new Uint8Array(await file.arrayBuffer());
        const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))]
          .map(b => b.toString(16).padStart(2, "0")).join("");
        if (digest !== app.sha256 || bytes.length > 8192) continue;
        new Uint8Array(target.memory.buffer, target.cw_app_buffer(), bytes.length).set(bytes);
        if (target.cw_app_add(bytes.length)) added++;
      } catch { /* Skip an app that cannot be fetched; the rest still load. */ }
    }
    return added;
  }

  function draw() {
    const pages = new Uint8Array(wasm.memory.buffer, wasm.cw_frame(), 1024).slice();
    paintLcd(canvas, fromPages(pages));
  }
  new ResizeObserver(draw).observe(canvas);

  function tick() {
    const previous = wasm.cw_hint();
    const slot = wasm.cw_app_stat(0);
    if (wasm.cw_tick(performance.now() >>> 0)) {
      draw();
      if (previous !== wasm.cw_hint() || slot !== wasm.cw_app_stat(0)) guide();
    }
  }
  setInterval(tick, 50);

  function key(code) {
    tick();
    if (wasm.cw_key(code)) {
      draw();
      guide();
    }
  }

  let active = "";
  let description = "";
  const hints = [
    "M opens the menu. M then 0 switches between A and B.",
    "M tunes. S pins or unpins. ✱ cycles Recent, Favorites and All.",
    "↑ ↓ select a control. 0–9 sets squelch on the first row. ✱ opens Sound. S edits step.",
    "Choose with ↑ or ↓ or a number. M changes it or opens the page. EXIT goes back.",
    "↑ or ↓ chooses a scan. With favorites, 2 sets priority. M starts.",
    "Catalog apps come preinstalled here. ↑ ↓ choose, M opens. On your radio, add them from Radio Lab.",
    "Use ↑ ↓ and M, or press a shortcut. 5 opens Apps. 6 opens Channel bank. ✱ locks the keypad.",
    "Enter the frequency in kHz. M confirms. ✱ deletes a digit.",
    "M keeps. ✱ skips. 0 undoes a skip. EXIT returns to your station.",
  ];
  const shortcuts = [...document.querySelectorAll("[data-demo]")];
  function guide() {
    const hint = wasm.cw_hint();
    const screen = hint % 10;
    const selected = hint === 6 ? 0
      : hint === 91 ? 6
      : [7, 8].includes(screen) ? 4 : screen;
    shortcuts.forEach((button, i) => button.setAttribute("aria-pressed", String(selected === i + 1)));
    const message = hint === 140 && active === "pulse" && wasm.cw_app_stat(0) === 2 ? "Press M to save, 1 to read, ✱ to erase or 2 to return to the meter."
      : hint === 140 && description ? description
      : hint === 140 ? "An app is running on the emulated radio. Its keys work as on your handset. EXIT leaves most apps."
      : hint === 141 ? "The app stopped. EXIT returns to Apps."
      : hint === 142 ? "The app is transmitting in simulation. Nothing is sent. Your band, power and time limit apply."
      : hint === 120 ? "Simulation only. Release PTT in Hold mode or tap again in OnePush. No microphone or radio is used."
      : hint === 135 ? "Cable import is available on the radio. This preview cannot access a cable."
      : hint === 137 ? "First start on a real radio: M erases the old data and starts on PMR446, keeping calibration. EXIT asks again next time."
      : hint === 103 ? "Choose with ↑ or ↓. M changes the home display or switches Light on RX. EXIT goes back."
      : hint === 106 ? "Save the current frequency as a channel, rename it, choose its scan list or delete it."
      : hint === 108 ? "Firmware, build, channels and battery. EXIT goes back."
      : hint === 105 ? "Choose with ↑ or ↓. M changes the audio level or a sound profile, or switches the noise gate."
      : hint === 104 ? "M changes the band, power or time limit, or switches Legal limits. Transmit stays off until you pick a band."
      : hint === 91 ? "1–5 previews a bank. M opens its channels. Switching clears favorites and history."
      : hint === 70 ? "Keypad locked. Press M then ✱ to unlock."
      : hint === 80 ? "Press ✱ to unlock."
      : hint === 63 ? "Choose with ↑ or ↓. M changes a key or locks the keypad. EXIT goes back to Settings."
      : hint === 31 ? "M tunes to the selected station. ✱ shows all channels."
      : hint === 20 ? "Type the frequency in kHz. M tunes. ✱ erases a digit."
      : hint === 21 ? "Enter the channel number. M tunes. ✱ erases a digit."
      : hint === 27 ? hints[7]
      : hint >= 10 ? "↑ or ↓ changes the value. M applies it. EXIT cancels." : hints[screen];
    const suggested = hint === 70 ? [10] : hint === 80 ? [14] : hint === 5 ? [11] : hint === 9 ? [11] :
      hint >= 20 && hint < 30 ? [14, 10] : screen === 8 ? [10, 11] : screen === 0 ? [] : [10, 12, 13];
    for (const button of document.querySelectorAll(".key[data-key]")) {
      button.classList.toggle("suggested", suggested.includes(Number(button.dataset.key)));
    }
    if (status.textContent !== message) status.textContent = message;
  }

  byId("keys").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-key]");
    if (button) key(Number(button.dataset.key));
  });

  // Keyboard shortcuts drive the radio only while it is on screen, and never take
  // keys from links, form controls or other buttons, so the page still scrolls and
  // links still open with the keyboard.
  let radioVisible = true;
  new IntersectionObserver(([entry]) => { radioVisible = entry.isIntersecting; }, { threshold: 0.35 })
    .observe(byId("simulator"));
  const keyboard = new Map([["Enter", 10], ["Escape", 11], ["ArrowUp", 12], ["ArrowDown", 13], ["*", 14], ["f", 15], ["F", 15], ["s", 16], ["S", 16]]);
  window.addEventListener("keydown", (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.repeat || !radioVisible) return;
    const target = event.target;
    const onPad = target.closest?.("#keys");
    if (!onPad && target.closest?.("a, button, input, select, textarea, summary, [contenteditable]")) return;
    const code = keyboard.get(event.key) ?? (/^[0-9]$/.test(event.key) ? Number(event.key) : undefined);
    if (code === undefined || (onPad && event.key === "Enter")) return;
    event.preventDefault();
    key(code);
  });

  const battery = byId("battery");
  const signal = byId("signal");
  function inputs() {
    wasm.cw_battery(Number(battery.value));
    wasm.cw_signal(Number(signal.value));
    byId("battery-value").value = `${battery.value}%`;
    byId("signal-value").value = `${signal.value} / 8`;
    draw();
  }
  battery.addEventListener("input", inputs);
  signal.addEventListener("input", inputs);

  const ptt = byId("ptt");
  let talking = false;
  function setPtt(held) {
    if (held === talking) return;
    talking = held;
    tick();
    wasm.cw_ptt(held, performance.now() >>> 0);
    ptt.setAttribute("aria-pressed", String(held));
    draw();
    guide();
  }
  ptt.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    ptt.setPointerCapture(event.pointerId);
    setPtt(true);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture", "blur"]) {
    ptt.addEventListener(type, () => setPtt(false));
  }
  ptt.addEventListener("keydown", event => {
    if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) setPtt(true);
    }
  });
  ptt.addEventListener("keyup", event => {
    if (event.key === " " || event.key === "Enter") setPtt(false);
  });
  window.addEventListener("blur", () => setPtt(false));
  document.addEventListener("visibilitychange", () => { if (document.hidden) setPtt(false); });

  const profileKeys = ["clearwave.settings.0", "clearwave.settings.1"];
  const saveStatus = byId("save-status");
  function readPages() {
    const pages = new Uint8Array(wasm.memory.buffer, wasm.cw_pages(), 512);
    pages.fill(255);
    let present = false;
    profileKeys.forEach((name, i) => {
      const encoded = localStorage.getItem(name);
      if (encoded === null) return;
      present = true;
      if (encoded.length !== 344) return;
      try {
        const bytes = atob(encoded);
        if (bytes.length === 256) pages.set(Uint8Array.from(bytes, c => c.charCodeAt(0)), i * 256);
      } catch { /* Rust can recover the other page. */ }
    });
    return present;
  }
  byId("save-settings").addEventListener("click", () => {
    try {
      readPages();
      const slot = wasm.cw_save();
      if (slot < 0) throw new Error("Invalid settings");
      if (slot) {
        const name = profileKeys[slot - 1];
        const page = new Uint8Array(wasm.memory.buffer, wasm.cw_pages() + 256 * (slot - 1), 256);
        const value = btoa(String.fromCharCode(...page));
        localStorage.setItem(name, value);
        if (localStorage.getItem(name) !== value) throw new Error("Verification failed");
      }
      saveStatus.textContent = "Settings saved in this browser.";
    } catch {
      saveStatus.textContent = "Could not verify the save. Check browser storage permissions.";
    }
  });
  byId("forget-settings").addEventListener("click", () => {
    try {
      for (const name of profileKeys) localStorage.removeItem(name);
      reset();
      saveStatus.textContent = "Saved settings removed. Simulator reset.";
    } catch {
      saveStatus.textContent = "Could not remove settings from this browser.";
    }
  });

  function reset() {
    setPtt(false);
    wasm.cw_reset();
    try {
      if (readPages()) saveStatus.textContent = wasm.cw_load()
        ? "Restored settings from this browser."
        : "Saved settings are damaged. Using defaults.";
    } catch {
      saveStatus.textContent = "Browser storage unavailable. Using defaults.";
    }
    battery.value = "74";
    signal.value = "5";
    inputs();
    guide();
    status.textContent = "Press M on the radio or choose a shortcut.";
    for (const button of document.querySelectorAll("[data-demo]")) button.setAttribute("aria-pressed", "false");
  }
  byId("reset").addEventListener("click", reset);

  for (const [index, button] of shortcuts.entries()) {
    button.disabled = false;
    button.addEventListener("click", () => {
      // Return home without resetting tuning, settings or input sliders.
      key(wasm.cw_hint() % 10 === 0 ? 11 : 15);
      if (index < 2) key(14 + index);
      else {
        key(10);
        key(index + 1);
      }
      const device = byId("simulator");
      device.focus({preventScroll: true});
      const rect = device.getBoundingClientRect();
      if (rect.bottom > innerHeight || rect.top < 0) device.scrollIntoView({block: "center"});
    });
  }
  byId("screenshot").addEventListener("click", () => {
    canvas.toBlob((blob) => {
      if (!blob) {
        status.textContent = "The browser could not save the screen image.";
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.download = "clearwave-screen.png";
      link.href = url;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
  });
  // The local package goes first, so it wins over a catalog app of the same name.
  const params = new URLSearchParams(location.search);
  const demo = params.get("demo");
  const select = byId("demo-picker");
  const form = byId("preview");
  const open = form.querySelector("button");
  const local = demo ? null : takeLocalApp();
  const examples = new Map();


  async function launch(id) {
    const packages = examples.get(id);
    if (!packages) {
      status.textContent = "This app is unavailable. Choose another app.";
      return;
    }
    open.disabled = select.disabled = true;
    try {
      if (active !== id) {
        // Stage the whole suite before replacing the running simulator.
        const next = new WebAssembly.Instance(module).exports;
        if (await loadApps("examples", packages, next) !== packages.length) {
          status.textContent = "Could not load the app. Check your connection and try again.";
          return;
        }
        setPtt(false);
        wasm = next;
        active = id;
      }
      wasm.cw_reset();
      inputs();
      key(10);
      key(5);
      if (!wasm.cw_app_launch(0)) {
        status.textContent = "Unable to start this app.";
        return;
      }
      description = id === "pulse"
        ? "Pulse measures a tone. Press 1 for stats or M to save a reading in the log."
        : packages[0].name + " · " + packages[0].description;
      draw();
      guide();
      status.textContent = description;
      const url = new URL(location.href);
      url.searchParams.set("demo", id);
      url.hash = "";
      history.replaceState(null, "", url);
      const radio = byId("simulator");
      radio.focus({preventScroll:true});
      radio.scrollIntoView({block:"nearest"});
    } finally {
      open.disabled = select.disabled = false;
    }
  }

  form.onsubmit = event => {
    event.preventDefault();
    launch(select.value);
  };
  select.onchange = () => { open.disabled = !select.value; };
  try {
    const response = await fetch(new URL("examples/catalog.json", import.meta.url), {cache:"no-cache"});
    if (response.ok) {
      const {apps} = await response.json();
      const log = apps.find(a => a.id === "pulse-log");
      for (const app of apps.sort((a,b) => a.name.localeCompare(b.name))) {
        if (app.id === "pulse-log") continue;
        if (app.id === "pulse-scope" && log) {
          examples.set("pulse", [app, log]);
          select.add(new Option("Pulse · Tone meter and log", "pulse"));
        } else {
          examples.set(app.id, [app]);
          select.add(new Option(app.name, app.id));
        }
      }
      form.hidden = !examples.size;
    }
  } catch { /* The radio works without examples. */ }
  if (!params.has("local")) {
    try { await loadApps(); } catch { /* Keep the radio usable offline. */ }
  }
  draw();
  const picker = byId("modules");
  picker.onchange = async () => {
    const files = [...picker.files];
    picker.disabled = true;
    let loaded = 0;
    try {
      for (const file of files) {
        if (file.size > 8192 || wasm.cw_app_count() >= 8) continue;
        const bytes = new Uint8Array(await file.arrayBuffer());
        new Uint8Array(wasm.memory.buffer, wasm.cw_app_buffer(), bytes.length).set(bytes);
        if (wasm.cw_app_add(bytes.length)) loaded++;
      }
    } finally {
      picker.disabled = false;
      picker.value = "";
      byId("module-result").textContent = `Loaded ${loaded} of ${files.length}. ${8 - wasm.cw_app_count()} slots free.` +
        (loaded < files.length ? " Check package sizes, duplicates and API levels." : " Open Menu → 5 to launch.");
    }
  };
  setInterval(() => {
    const stat = wasm.cw_app_stat;
    const slot = stat(0);
    byId("profile").textContent = slot
      ? `Model · slot ${slot} · ${stat(6)} B code · ${stat(2)} calls · ${stat(3) === 0xffffffff ? "—" : stat(3)} B minimum sampled free stack · ${stat(4)} audio overruns`
      : "Launch an app to see its live profile.";
  }, 250);
  byId("inputs").inert = false;
  byId("keys").inert = false;
  reset();
  if (demo) {
    select.value = demo;
    await launch(demo);
  } else if (local && local.slot >= 0) {
    key(10);
    key(5);
    wasm.cw_app_launch(local.slot);
    draw();
    guide();
    status.textContent = local.name + " from your computer is running. It stays in this tab only. EXIT leaves most apps.";
    byId("simulator").scrollIntoView({ block: "center" });

  } else if (local) {
    status.textContent = "That package could not run here. Check that it was built with the ClearWave SDK.";
  }
  status.dataset.ready = "true";
}


start().catch((error) => {
  status.classList.add("tip");
  status.textContent = error.message;
});
