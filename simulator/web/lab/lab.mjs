// SPDX-License-Identifier: Apache-2.0
import { paintLcd, fromPages } from "/lcd-paint.mjs";
import { openSerial, webSerialAvailable, PORT_FILTERS } from "./serial.mjs";
import { encode, Decoder, MSG, deviceInfoRequest, cString } from "./protocol.mjs";
import { compile, examples, previewOnly, morseCode, readMorse, pack, hash, validPackage, installedVersion, newerVersion } from "./studio.mjs";
import { Viewer } from "./viewer.mjs";

const $ = id => document.getElementById(id);
const canvas = $("lcd");
const tell = message => { $("status").textContent = message; };
const panels = [...document.querySelectorAll(".tools section")];
const nav = [...document.querySelectorAll(".tabs a")];
let wasm, cable, viewer, ping, deadline, writing = false;

let localOnly = false;
let running = false, frameTimer, key = 0, inventory, slotMap = null;
const display = $("preview-lcd");
function navigate() {
  stopScript();
  const panel = panels.find(p => "#" + p.id === location.hash) ?? panels[0];
  panels.forEach(p => { p.hidden = p !== panel; });
  nav.forEach(a => {
    if (a.hash === "#" + panel.id) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  if (panel.id === "apps") catalog();
  if (panel.id === "create" && !$("script").hidden && wasm) $("run").click();
  if (panel.id !== "firmware") notice();
  tell("");
  remoteState();
}
for (const link of document.querySelectorAll('a[href^="#"]:not(.skip)')) {
  link.addEventListener("click", event => {
    event.preventDefault();
    if (link.pathname !== location.pathname || !link.hash) return location.assign(link.href);
    history.pushState(null, "", link.hash);
    navigate();
  });
}
window.addEventListener("popstate", navigate);

/** Remote only ever shows a real radio: no simulator stands in for it. */
function remoteState() {
  const remote = !panels.find(p => p.id === "remote").hidden;
  const live = Boolean(cable && viewer?.ready);
  $("welcome").hidden = !remote || Boolean(cable);
  $("start-connect").disabled = $("connect").disabled;
  document.querySelector(".monitor").hidden = !remote || !cable;
  document.querySelector(".workspace").classList.toggle("wide", !remote);
  $("send-app").hidden = !live;
  $("send-app").disabled = localOnly || !live || installing || !canInstall($("project").value.trim());
  $("send-app").textContent = inventory?.names.includes($("project").value.trim()) ? "Replace" : "Install";
  if (remote && cable) draw();
  $("controls").disabled = !live;
}

function draw() {
  if (cable) paintLcd(canvas, (x, y) => viewer.ready && viewer.lit(x, y));
}
// The radio streams changed tiles a few at a time. Painting after every
// packet shows a half-updated screen, so paint once the stream pauses (the
// radio has caught up), or at least every 150 ms while it keeps changing.
let paintFrame = 0, lastTile = 0, lastPaint = 0, screenPackets = 0;
// The radio starts at 38400 baud, which streams about two full screens a
// second. Ask it for a faster line, check the screen still arrives, and fall
// back otherwise. Older firmware does not answer and stays at 38400; the radio
// itself returns to 38400 after three seconds without a valid frame.
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Settles once the line speed is agreed; installs and erases wait for it.
let linkReady = Promise.resolve();
async function fasterLink(session) {
  if (!session?.setBaud) return;
  for (const [code, baud, label] of [[2, 230400, "230k"], [1, 115200, "115k"]]) {
    const agreed = await exchange(encode(0x7c17, Uint8Array.of(code)), 0x7c98, 1200);
    if (cable !== session || agreed?.[0] !== code) return;
    try { await session.setBaud(baud); } catch { return; }
    // Keep the faster line only if requests and replies both get through.
    let replies = 0;
    for (let i = 0; i < 3 && cable === session; i++) {
      if (await exchange(encode(0x7c13, Uint8Array.of(0)), 0x7c94, 1000)) replies++;
    }
    if (cable !== session) return;
    if (replies === 3) {
      $("source").textContent = `Radio · Live · ${label}`;
      return;
    }
    try { await session.setBaud(38400); } catch { return; }
    await sleep(3300);
    if (cable !== session) return;
  }
}

function schedulePaint() {
  lastTile = performance.now();
  if (paintFrame) return;
  const tick = now => {
    if (now - lastTile >= 22 || now - lastPaint >= 150) {
      paintFrame = 0;
      lastPaint = now;
      draw();
    } else paintFrame = requestAnimationFrame(tick);
  };
  paintFrame = requestAnimationFrame(tick);
}
function drawPreview() {
  if (running) paintLcd(display, fromPages(new Uint8Array(wasm.memory.buffer, wasm.script_frame(), 1024)));
}

// A refresh creates a new document and serial stream. Restore viewing only.
const resumeKey = "clearwave.lab.cable";
const cableId = info => info.usbVendorId + ":" + info.usbProductId;
function remember(info) {
  try {
    if (info) sessionStorage.setItem(resumeKey, cableId(info));
    else sessionStorage.removeItem(resumeKey);
  } catch { /* Private browsing can disable storage. */ }
}
async function resume() {
  if (performance.getEntriesByType("navigation")[0]?.type !== "reload") return;
  let id;
  try { id = sessionStorage.getItem(resumeKey); } catch { return; }
  remember(null);
  if (!id || !webSerialAvailable() || !PORT_FILTERS.some(f => cableId(f) === id)) return;
  $("connect").disabled = true;
  remoteState();
  try {
    const ports = (await navigator.serial.getPorts()).filter(p => cableId(p.getInfo()) === id);
    if (ports.length !== 1) return tell("Choose your programming cable again to reconnect.");
    await connect(ports[0]);
  } catch { tell("Select Connect radio to reopen the cable."); }
  finally { $("connect").disabled = false; remoteState(); }
}
async function disconnect(message, refresh = false) {
  if (!refresh || installing) remember(null);
  const port = cable;
  if (!port) return;
  cable = null;
  clearInterval(ping);
  clearTimeout(deadline);
  $("connect").disabled = true;
  document.body.classList.remove("live");
  $("connect").querySelector("span").textContent = "Connect radio";
  $("source").textContent = "No radio";
  await port.close();
  inventory = null;
  slotMap = null;
  leftoverNote = "";
  removal = null;
  $("app-progress").hidden = true;
  $("remove-hint").textContent = "Remove deletes an app and its settings from the radio.";
  catalog();
  remoteState();
  tell(message);
  $("connect").disabled = false;
  remoteState();
}

/**
 * Who is on the cable? Listen first: a radio in update mode announces itself,
 * and nothing is sent to the factory bootloader here. Then ask for its identity.
 */
function identify(port) {
  const decoder = new Decoder();
  return new Promise(resolve => {
    let done = false, timer;
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stop();
      resolve(result);
    };
    const stop = port.subscribe(bytes => {
      decoder.push(bytes);
      for (const m of decoder.take()) {
        if (m.type === MSG.BOOTLOADER_NOTICE) finish({ mode: "bootloader" });
        else if (m.type === MSG.DEV_INFO_RESP && m.data.length >= 16)
          finish({ mode: "normal", firmware: cString(m.data.subarray(0, 16)) });
      }
    }, () => finish({ mode: "gone" }));
    timer = setTimeout(async () => {
      try { await port.write(deviceInfoRequest(crypto.getRandomValues(new Uint32Array(1))[0])); }
      catch { return finish({ mode: "gone" }); }
      timer = setTimeout(() => finish({ mode: "silent" }), 2500);
    }, 400);
  });
}

/** A visible explanation above the tabs; status lines are too easy to miss. */
function notice(title, text, install = false) {
  $("notice").hidden = !title;
  $("notice-title").textContent = title || "";
  $("notice-text").textContent = text || "";
  // Offer the installer only when this build has an approved release.
  const offer = install && Boolean($("release-install").href);
  $("notice-action").hidden = !offer;
  if (offer) $("notice-action").href = "/flasher.html";
  else $("notice-action").removeAttribute("href");
}

const NOTICE_TITLES = {
  bootloader: "Your radio is in update mode",
  silent: "No reply from the radio",
  gone: "The cable disconnected",
};
const NOT_CLEARWAVE = {
  bootloader: "Switch the radio off and restart normally before connecting or backing up.",
  silent: "The radio did not answer. Check power and cable fit. If you have other firmware, install ClearWave before using Remote.",
  gone: "The cable disconnected. Plug it in and try again.",
};
async function send(bytes) {
  if (!cable || writing) return false;
  writing = true;
  try {
    await cable.write(bytes);
    return true;
  } catch {
    await disconnect("Cable unavailable. Check the cable before reconnecting.");
    return false;
  } finally { writing = false; }
}
async function command(data) {
  if (!cable) return tell("Connect a radio to use Remote.");
  if (!viewer.ready) return tell("Waiting for a full radio screen.");
  if (!(await send(encode(0x7c01, data)))) tell("The radio did not take that. Check the cable.");
}
$("start-connect").onclick = () => $("connect").click();
$("connect").onclick = () => connect();
async function connect(port = null) {
  if (cable) return disconnect("Disconnected.");
  if (!webSerialAvailable()) return tell("Use a desktop browser with Web Serial over HTTPS or localhost.");
  $("connect").disabled = true;
  remoteState();
  try {
    cable = await openSerial(port);
    viewer = new Viewer();
    inventory = null;
  slotMap = null;
    $("source").textContent = "Connecting";
    $("connect").querySelector("span").textContent = "Disconnect";
    remoteState();
    notice();
    tell("Asking the radio who it is…");
    const who = await identify(cable);
    if (who.mode !== "normal" || !who.firmware.startsWith("ClearWave")) {
      const other = who.mode === "normal";
      const text = other
        ? `Your radio reports ${who.firmware}. Back it up in the installer, then restart with ClearWave and return to Lab.`
        : NOT_CLEARWAVE[who.mode];
      await disconnect(text);
      notice(other ? "Install ClearWave first" : NOTICE_TITLES[who.mode], text, who.mode !== "gone");
      if (who.mode !== "gone") { history.pushState(null, "", "#firmware"); navigate(); }
      return;
    }
    stockStorage = who.firmware === "ClearWave s1";
    $("source").textContent = (stockStorage ? "ClearWave · stock storage" : who.firmware) + " · connecting display";
    tell("Waiting for the radio display…");
    draw();
    catalog();
    cable.subscribe(bytes => {
      if (!cable) return;
      const first = !viewer.ready;
      if (!viewer.push(bytes)) return;
      screenPackets++;
      if (first) {
        clearTimeout(deadline);
        remember(cable.info);
        document.body.classList.add("live");
        remoteState();
        $("source").textContent = "Radio · Live";
        tell("Live screen. Use the keypad under Remote, or install apps.");
        draw();
        linkReady = fasterLink(cable).finally(() => readInventory());
      } else schedulePaint();
    }, () => disconnect("Radio disconnected. Check the cable before reconnecting."));
    const keepAlive = () => send(Uint8Array.of(0x55,0xaa,5,0));
    ping = setInterval(keepAlive, 900);
    deadline = setTimeout(() => disconnect("The radio answered but sent no display. Check it is on the home screen, then connect again."), 6500);
    await keepAlive();
  } catch (error) {
    if (error.name !== "NotFoundError") tell("Could not open the cable. Close other serial tools (CHIRP, UV Studio, another tab) and try again.");
    if (cable) await disconnect("Could not talk to the radio.");
  } finally { $("connect").disabled = false; remoteState(); }
}
window.addEventListener("pagehide", () => disconnect("Disconnected.", true));
// Remote keys: record 6 carries one key code, handled on the radio exactly
// like its keypad. The radio ignores them where only its own keys may act.
const remoteKey = code => { const d = new Uint8Array(16); d[0] = 6; d[1] = code; return d; };
document.querySelectorAll("[data-key]").forEach(b => b.onclick = () => command(remoteKey(Number(b.dataset.key))));
const KEYBOARD = { ArrowUp: 2, ArrowDown: 3, Enter: 0, Escape: 1, "*": 14, f: 16, F: 16 };
document.addEventListener("keydown", event => {
  if (location.hash !== "#remote" && location.hash !== "") return;
  if ($("controls").disabled || event.target.closest?.("input, textarea, select") || event.ctrlKey || event.metaKey || event.altKey) return;
  const code = /^[0-9]$/.test(event.key) ? 4 + Number(event.key) : KEYBOARD[event.key];
  if (code === undefined) return;
  event.preventDefault();
  const key = document.querySelector(`#keypad [data-key="${code}"]`);
  key?.classList.add("rk-pressed");
  setTimeout(() => key?.classList.remove("rk-pressed"), 140);
  command(remoteKey(code));
});
function download(blob, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
$("capture").onclick = () => canvas.toBlob(blob => { if (blob) download(blob, "clearwave-screen.png"); });

// ---- Radio apps: site-hosted packages installed over the cable ----------
let apps = null;
let localPackage = null;
let selection = 0;
function localState() {
  $("local-clear").hidden = !localPackage;
  $("local-install").disabled = !localPackage || !viewer?.ready || !cable || installing || !canInstall(localPackage.name);
  $("local-install").textContent = localPackage && inventory?.names.includes(localPackage.name)
    ? "Replace for testing" : "Install for testing";
}
$("choose-package").onclick = () => $("local-file").click();
$("local-clear").onclick = () => {
  selection++;
  localPackage = null;
  $("local-info").textContent = "";
  localState();
};
$("local-file").onchange = async () => {
  const file = $("local-file").files[0];
  $("local-file").value = "";
  if (!file) return;
  const id = ++selection;
  localPackage = null;
  localState();
  try {
    if (file.size > 8156) throw Error();
    const data = new Uint8Array(await file.arrayBuffer());
    const name = cString(data.subarray(32,48));
    if (!validPackage(data,name)) throw Error();
    const sha256 = await hash(data);
    if (id !== selection) return;
    localPackage = { name, size: data.length, sha256, data };
    $("local-info").textContent = [name, cString(data.subarray(48,56)), data.length + " bytes", "SHA-256 " + sha256].join(" · ");
    localState();
  } catch {
    if (id === selection) $("local-info").textContent = "Invalid app package. Nothing was sent.";
  }
};
$("local-install").onclick = () => {
  if (localPackage) installApp(localPackage, localPackage.data, true);
};
let installing = false;
const APP_STATUS = {
  1: "The radio is busy or its keys are locked. Finish on the radio and try again.",
  2: "The radio could not read this app. It may need a newer ClearWave.",
  4: "Install cancelled on the radio.",
  5: "No free app slot. Update an existing title or use a radio with space.",
  6: "The radio could not write the app to flash. Installation stopped.",
  8: "The app did not verify on the radio and was not added.",
};
function canInstall(name) {
  return inventory && (inventory.names.length < inventory.limit || inventory.names.includes(name));
}

async function readInventory() {
  const session = cable;
  const names = [];
  let total, limit;
  try {
    do {
      const data = await exchange(encode(0x7c13,Uint8Array.of(names.length)),0x7c94,2200);
      if (cable !== session) return;
      if (!data || data.length < 4) throw Error();
      const [count, max, offset, n] = data;
      if (count > max || max > 64 || offset !== names.length || data.length !== 4 + n * 16 ||
          n !== Math.min(7,count-offset) || (total != null && (total !== count || limit !== max))) throw Error();
      total = count;
      limit = max;
      for (let i=0;i<n;i++) names.push(cString(data.subarray(4+i*16,20+i*16)));
    } while (names.length < total);
    inventory = {names, limit};
    await readSlots(session);
  } catch {
    if (session !== cable) return;
    inventory = null;
  slotMap = null;
    tell("Cannot read app storage. Reconnect or check Firmware before installing.");
  }
  remoteState();
  catalog();
}

// Kind and title of every slot (read-only). Older ClearWave builds do not
// answer, and then nothing can be removed from the Lab.
const KIND = { BLANK: 0, CLEARWAVE: 1, FUSION: 2, OTHER: 3, UNREADABLE: 4 };
async function readSlots(session) {
  const slots = [];
  try {
    while (slots.length < 64) {
      const data = await exchange(encode(0x7c15,Uint8Array.of(slots.length)),0x7c96,2200);
      if (cable !== session) return;
      if (!data || data[0] !== slots.length || data[1] !== Math.min(7,64-slots.length) || data.length !== 2+data[1]*17) throw Error();
      for (let i=0;i<data[1];i++) {
        const at = 2+i*17, raw = data.slice(at+1,at+17);
        if (data[at] > KIND.UNREADABLE) throw Error();
        slots.push({ slot: slots.length, kind: data[at], raw, name: cString(raw) });
      }
    }
    // Older radios may not implement slot reads. Keep their slot map usable
    // and avoid a timeout for every app when the first request goes unanswered.
    for (const entry of slots) {
      if (entry.kind !== KIND.CLEARWAVE) continue;
      const data = await exchange(encode(0x7c19, Uint8Array.of(entry.slot, 0, 0)), 0x7c99, 1500);
      if (session !== cable) return;
      if (!data) break;
      if (data.length === 131 && data[0] === entry.slot && !data[1] && !data[2]) {
        entry.version = installedVersion(data.subarray(3), entry.raw);
      }
    }
    slotMap = slots;
  } catch {
    if (cable === session) slotMap = null;
  }
}

const REMOVE_STATUS = {
  1: "The radio is busy or its keys are locked. Finish on the radio and try again.",
  6: "The radio could not erase that slot. Check the app list on the radio.",
  10: "That app is no longer in this slot. Reconnect to refresh the list.",
};
// The latest removal message, shown on that app's own row: the list can be
// long, and the catalog status line below it may be off screen.
let removal = null;
async function removeApp(entry) {
  if (!cable || !viewer?.ready || installing) return;
  await linkReady;
  if (!cable || !viewer?.ready || installing || !slotMap?.includes(entry)) return;
  if (!confirm(`Delete ${entry.name || "this app"} from the radio? This erases the app and its settings and cannot be undone.`)) return;
  const session = cable;
  const progress = $("app-progress");
  const say = text => {
    removal = { entry, text };
    progress.hidden = false;
    progress.textContent = text;
    localState();
  slotRows();
  };
  say("Asking the radio…");
  installing = true;
  remoteState();
  catalog();
  const link = listen();
  try {
    const offered = await link.ask(encode(0x7c14, Uint8Array.of(entry.slot, ...entry.raw)), 0x7c95, 3000);
    if (!offered) return say("The radio did not answer. Check that ClearWave is running and reconnect.");
    if (offered[0] !== 0) return say(REMOVE_STATUS[offered[0]] ?? "The radio refused the removal.");
    say(`Deleting ${entry.name}…`);
    const answer = await link.next(0x7c97, 20000);
    if (!answer) return say("No answer from the radio. Check the app list on the radio.");
    if (answer[0] !== 9) return say(REMOVE_STATUS[answer[0]] ?? "The radio did not remove the app.");
    if (session === cable) await readInventory();
    say(`${entry.name} removed. Its slot is free for a new app.`);
    $("remove-hint").textContent = progress.textContent;
  } catch {
    say("Removal stopped. Check the radio for the result.");
  } finally {
    link?.stop();
    installing = false;
    remoteState();
    catalog();
  }
}

// Apps left by the previous firmware cannot run on ClearWave, and data the
// radio does not recognize only takes space. Offer to free all of it in one
// step; installed ClearWave apps are kept. The counts must still match on the
// radio, which erases nothing else.
let leftoverNote = "";
// ClearWave on Quansheng stock storage ("ClearWave s1"): its app slots hold
// the stock firmware's voice prompts.
let stockStorage = false;
async function freeSlots(fusion, other) {
  if (!cable || !viewer?.ready || installing) return;
  await linkReady;
  const session = cable;
  const say = text => { leftoverNote = text; $("leftover-status").hidden = false; $("leftover-status").textContent = text; };
  installing = true;
  remoteState();
  catalog();
  const link = listen();
  try {
    say("Asking the radio…");
    const offered = await link.ask(encode(0x7c18, Uint8Array.of(fusion, other)), 0x7c95, 3000);
    if (!offered) return say("The radio did not answer. Check that ClearWave is running and reconnect.");
    if (offered[0] !== 0) return say(REMOVE_STATUS[offered[0]] ?? "The radio refused.");
    say(`Freeing ${fusion + other} slots… Keep the cable connected.`);
    const answer = await link.next(0x7c97, 120000);
    if (!answer) return say("No answer from the radio. Check the app list on the radio.");
    if (session === cable) await readInventory();
    if (answer[0] === 9) return say(`${answer[1]} slot${answer[1] === 1 ? "" : "s"} freed. You can now install apps into them.`);
    say((REMOVE_STATUS[answer[0]] ?? "The radio stopped.") + (answer[1] ? ` ${answer[1]} were freed first.` : ""));
  } catch {
    say("Stopped. Check the radio for the result.");
  } finally {
    link?.stop();
    installing = false;
    remoteState();
    catalog();
  }
}
// A read-only copy of every slot about to be freed, laid out as the 512 KiB
// app area from 0x102000 (slots not read stay 0xFF).
async function saveSlots() {
  const wanted = (slotMap ?? []).filter(s => s.kind === KIND.FUSION || s.kind === KIND.OTHER);
  if (!cable || !viewer?.ready || installing || !wanted.length) return;
  const session = cable;
  const say = text => { leftoverNote = text; $("leftover-status").hidden = false; $("leftover-status").textContent = text; };
  const image = new Uint8Array(64 * 8192).fill(0xff);
  installing = true;
  remoteState();
  catalog();
  try {
    for (const [n, { slot }] of wanted.entries()) {
      for (let offset = 0; offset < 8192; offset += 128) {
        if (cable !== session) return say("Radio disconnected. No copy was saved.");
        const data = await exchange(encode(0x7c19, Uint8Array.of(slot, offset & 255, offset >> 8)), 0x7c99, 2000);
        if (!data) return say("The radio did not answer. Check that ClearWave is running and reconnect. Nothing was changed.");
        if (data.length !== 131 || data[0] !== slot || (data[1] | data[2] << 8) !== offset) return say("The radio could not read a slot. No copy was saved.");
        image.set(data.subarray(3), slot * 8192 + offset);
      }
      say(`Reading slot ${n + 1} of ${wanted.length}…`);
    }
    download(new Blob([image]), `clearwave-app-area-${new Date().toISOString().slice(0, 10)}.bin`);
    say(`Saved a copy of ${wanted.length} slots (the app area from 0x102000). Nothing on the radio was changed.`);
  } catch {
    say("The copy stopped. Nothing on the radio was changed.");
  } finally {
    installing = false;
    remoteState();
    catalog();
  }
}
$("leftover-copy").onclick = saveSlots;
$("leftover-later").onclick = () => { sessionStorage.setItem("clearwave.lab.leftover", "later"); $("leftover").hidden = true; };

const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join(" ");
const ascii = bytes => [...bytes].map(b => b >= 32 && b < 127 ? String.fromCharCode(b) : "·").join("");

function slotRows() {
  const removable = (slotMap ?? []).filter(s => s.kind === KIND.CLEARWAVE || s.kind === KIND.FUSION);
  $("inventory").hidden = !removable.length && !inventory?.names.length;
  const count = kind => (slotMap ?? []).filter(s => s.kind === kind).length;
  const leftovers = count(KIND.FUSION);
  const unknown = count(KIND.OTHER), unreadable = count(KIND.UNREADABLE);
  const taken = leftovers + unknown;
  $("leftover").hidden = !leftoverNote && (!taken || !cable || sessionStorage.getItem("clearwave.lab.leftover") === "later");
  $("leftover-status").hidden = !leftoverNote;
  $("leftover-status").textContent = leftoverNote;
  $("leftover-text").hidden = $("leftover-delete").hidden = $("leftover-later").hidden = $("leftover-copy").hidden = !taken;
  $("leftover-copy").disabled = !cable || !viewer?.ready || installing;
  if (taken) {
    const parts = [leftovers && `${leftovers} app${leftovers === 1 ? "" : "s"} from the firmware this radio ran before`,
      unknown && (stockStorage
        ? `${unknown} slot${unknown === 1 ? "" : "s"} of the stock firmware's voice prompts`
        : `${unknown} slot${unknown === 1 ? "" : "s"} of data ClearWave does not recognize`)].filter(Boolean);
    $("leftover-text").textContent = `${parts.join(" and ")} take up app space. Free ${taken === 1 ? "it" : "them"} so you can install up to 64 ClearWave apps? ClearWave apps already installed are kept. This cannot be undone.` +
      (stockStorage && unknown ? " ClearWave does not use voice prompts. Save a copy first if you may return to stock firmware." : "");
    $("leftover-delete").textContent = `Free ${taken} slot${taken === 1 ? "" : "s"}`;
    $("leftover-delete").disabled = !cable || !viewer?.ready || installing;
    $("leftover-delete").onclick = () => freeSlots(leftovers, unknown);
  }
  $("inventory-summary").textContent = !slotMap ? "Installed on this radio"
    : `On this radio: ${count(KIND.CLEARWAVE)} ClearWave, ${leftovers} from previous firmware, ${unknown} unrecognized, ${unreadable} unreadable, ${count(KIND.BLANK)} free`;
  if (!slotMap) {
    return $("titles").replaceChildren(...(inventory?.names ?? []).map(name => {
      const li = document.createElement("li"); li.textContent = name; return li;
    }));
  }
  $("titles").replaceChildren(...removable.map(entry => {
    const li = document.createElement("li");
    li.className = "entry";
    li.dataset.slot = entry.slot;
    const label = document.createElement("div");
    label.textContent = entry.name || "(no name)";
    const small = document.createElement("small");
    small.textContent = (entry.kind === KIND.FUSION ? "Previous firmware" : "ClearWave app") + " · slot " + (entry.slot + 1);
    label.append(small);
    const b = document.createElement("button");
    b.className = "minor";
    b.textContent = "Remove";
    b.disabled = !cable || !viewer?.ready || installing;
    b.title = "Asks the radio first. Erases the app and its settings.";
    b.onclick = () => removeApp(entry);
    li.append(label, b);
    if (removal?.entry === entry) {
      const status = document.createElement("p");
      status.className = "row-status";
      status.setAttribute("role", "status");
      status.textContent = removal.text;
      li.append(status);
    }
    return li;
  }), ...protectedRows());
}

// Slots ClearWave leaves alone, with their first bytes so the owner can see
// what is there. Nothing here can be removed from the Lab.
function protectedRows() {
  const other = (slotMap ?? []).filter(s => s.kind === KIND.OTHER || s.kind === KIND.UNREADABLE);
  if (!other.length) return [];
  const li = document.createElement("li");
  li.className = "protected";
  const details = document.createElement("details");
  const summary = document.createElement("summary");
  summary.textContent = `${other.length} slot${other.length === 1 ? "" : "s"} ClearWave does not recognize (left untouched)`;
  const pre = document.createElement("pre");
  pre.textContent = other.map(s => `slot ${String(s.slot + 1).padStart(2)}  ` +
    (s.kind === KIND.UNREADABLE ? "could not be read" : `${hex(s.raw)}  ${ascii(s.raw)}`)).join("\n");
  details.append(summary, pre);
  li.append(details);
  return [li];
}

function githubLink(url, label) {
  const link = document.createElement("a");
  link.href = url;
  link.textContent = label;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  return link;
}

function appButton(label, app, run) {
  const button = document.createElement("button");
  button.textContent = label;
  button.setAttribute("aria-label", label + " " + app.name);
  button.disabled = !cable || !viewer?.ready || installing;
  button.onclick = run;
  return button;
}

$("find-app").oninput = $("category").onchange = catalog;
function appScreen(app) {
  if (typeof app.screen !== "string" || !/^[A-Za-z0-9+/]{1366}==$/.test(app.screen)) return null;
  const bytes = atob(app.screen);
  const lcd = document.createElement("canvas");
  lcd.className = "app-screen";
  lcd.setAttribute("role", "img");
  lcd.setAttribute("aria-label", app.name + " on an emulated radio");
  lcd.width = 256;
  lcd.height = 160;
  return {lcd, draw: () => paintLcd(lcd, (x,y) => bytes.charCodeAt(y*16 + (x >> 3)) & (128 >> (x & 7)),
    {paper:"#fbe1b7", ink:"#32281c"})};
}

// Group alternatives on one line. An arrow means press in order.
const expandedGuides = new Map();
function buttonGuide(app, single) {
  const panel = document.createElement("details");
  panel.className = "button-guide";
  panel.open = expandedGuides.get(app.sha256) ?? single;
  panel.addEventListener("toggle", () => expandedGuides.set(app.sha256, panel.open));
  const summary = document.createElement("summary");
  summary.textContent = "Button guide";
  const list = document.createElement("dl");
  for (const {keys, action, sequence} of app.buttons) {
    const row = document.createElement("div");
    const names = document.createElement("dt");
    for (const key of keys) {
      if (names.childElementCount) names.append(sequence ? " → " : " / ");
      const cap = document.createElement("kbd");
      cap.textContent = key;
      cap.dataset.key = key;
      names.append(cap);
    }
    const description = document.createElement("dd");
    description.textContent = action;
    row.append(names, description);
    list.append(row);
  }
  panel.append(summary, list);
  return panel;
}

async function catalog() {
  const protectedSlots = inventory ? 64 - inventory.limit : 0;
  $("slots").textContent = !inventory ? "Up to 64 apps"
    : inventory.limit === 0 ? "No free app space"
    : inventory.names.length + " of " + inventory.limit + " installed";
  $("slots-note").textContent = !inventory ? "Protected slots stay untouched"
    : inventory.limit === 0 && slotMap?.some(s => s.kind === KIND.FUSION) ? "Apps from your previous firmware fill the slots. Remove ones you no longer need below."
    : inventory.limit === 0 ? "All 64 slots hold another firmware's data or unreadable data. ClearWave leaves them untouched."
    : inventory.names.length >= inventory.limit ? "No free slots. Installed apps can still be updated."
    : protectedSlots ? protectedSlots + (protectedSlots === 1 ? " slot holds" : " slots hold") + " other data and stays untouched"
    : "Protected slots stay untouched";
  localState();
  slotRows();
  const root = $("catalog");
  if (!apps) {
    try {
      const response = await fetch("/apps/catalog.json", { cache: "no-store" });
      apps = response.ok ? (await response.json()).apps ?? [] : [];
    } catch { apps = []; }
  }
  root.replaceChildren();
  $("find-app").closest(".browse").hidden = apps.length < 2;
  if (!apps.length) {
    const p = document.createElement("p");
    p.className = "note";
    p.textContent = "No apps are published yet.";
    return root.append(p);
  }
  const query = $("find-app").value.trim().toLowerCase();
  const group = $("category").value;
  const visible = apps.filter(app => {
    const matchesGroup = !group || (group === "Installed" ? inventory?.names.includes(app.name) : app.category === group);
    return matchesGroup && [app.name, app.description, "@"+app.github, app.controls, ...(app.buttons ?? []).map(b => [...b.keys, b.action].join(" "))].join(" ").toLowerCase().includes(query);
  });
  $("matches").textContent = visible.length + (visible.length === 1 ? " RX app" : " RX apps");
  if (!visible.length) {
    root.textContent = group === "Installed" && !inventory ? "Connect your radio to see installed apps." : "No matches. Try another category or search.";
  }
  for (const app of visible) {
    const entry = document.createElement("div");
    entry.className = "entry";
    const title = document.createElement("div");
    title.textContent = app.name;
    if (typeof app.github === "string" && app.github.length <= 39 && /^[a-zA-Z0-9](?:-?[a-zA-Z0-9])*$/.test(app.github)) {
      const author = githubLink("https://github.com/" + app.github, "@" + app.github);
      author.className = "app-author";
      title.append(author);
    }
    // A previous-firmware app with the same title must never be the target.
    const matches = slotMap?.filter(s => s.kind === KIND.CLEARWAVE && s.name === app.name) ?? [];
    const slot = matches.length === 1 ? matches[0] : null;
    const installed = matches.length > 0 || inventory?.names.includes(app.name);
    const update = newerVersion(app.version, slot?.version);
    const version = !installed ? app.version : !slot?.version ? "Installed · version unknown"
      : "Installed " + slot.version + (update ? " → " + app.version : "");
    const caption = document.createElement("small");
    caption.textContent = app.description;
    const details = document.createElement("small");
    details.textContent = `${version} · ${(app.size / 1024).toFixed(1)} KB`;
    if (app.source?.startsWith("https://github.com/")) {
      details.append(githubLink(app.source, "Source ↗"));
    }
    title.append(caption);
    if (!app.buttons?.length && app.controls) {
      const keys = document.createElement("small");
      keys.textContent = app.controls;
      keys.className = "app-keys";
      title.append(keys);
    }
    title.append(details);
    const actions = document.createElement("span");
    actions.className = "app-actions";
    if (slot) {
      const uninstall = appButton("Uninstall", app, () => removeApp(slot));
      uninstall.className = "uninstall";
      actions.append(uninstall);
    }
    if (!installed || update) {
      const noSpace = inventory && !canInstall(app.name);
      const button = appButton(update ? "Update" : noSpace ? "No space" : "Install", app, () => installApp(app));
      if (update) button.className = "action";
      if (noSpace) button.title = "No free app slots on this radio.";
      button.disabled ||= !canInstall(app.name);
      actions.append(button);
    }
    actions.hidden = !cable || !actions.childElementCount;
    const icon = document.createElementNS("http://www.w3.org/2000/svg","svg");
    icon.setAttribute("viewBox","0 0 24 24");
    icon.setAttribute("aria-hidden","true");
    const path = document.createElementNS(icon.namespaceURI,"path");
    const icons = {
      ais: "M3 15l9-4 9 4-3 5H6z M7 13V7h10v6 M12 7V3",
      sstv: "M3 4h18v16H3z M3 16l5-5 4 4 3-3 6 6 M16 8h1",
      "signal-meter": "M3 18v-3 M8 18V9 M13 18V5 M18 18v-7 M22 18v-2"
    };
    path.setAttribute("d",Object.hasOwn(icons,app.id) ? icons[app.id] : "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z");
    icon.append(path);
    const preview = appScreen(app);
    entry.append(preview?.lcd ?? icon, title, actions);
    if (app.buttons?.length) entry.append(buttonGuide(app, visible.length === 1));
    root.append(entry);
    preview?.draw();
  }
}

/** Send one request and wait for its reply type. */
// Collects every reply from the moment it is created. The radio may answer
// twice in a row (accepted, then ready or done); listening once means the
// second reply cannot slip past between two separate waits.
function listen() {
  const decoder = new Decoder();
  const queue = [];
  let wake = null, closed = false;
  const stop = cable.subscribe(chunk => {
    decoder.push(chunk);
    queue.push(...decoder.take());
    wake?.();
  }, () => { closed = true; wake?.(); });
  return {
    async ask(bytes, reply, timeout) {
      try { await cable.write(bytes); } catch { return null; }
      return this.next(reply, timeout);
    },
    async next(reply, timeout) {
      const end = Date.now() + timeout;
      for (;;) {
        const at = queue.findIndex(m => m.type === reply);
        if (at >= 0) return queue.splice(at, 1)[0].data;
        if (closed || Date.now() >= end) return null;
        await new Promise(resolve => { wake = resolve; setTimeout(resolve, Math.min(250, Math.max(0, end - Date.now()))); });
        wake = null;
      }
    },
    stop,
  };
}

function exchange(bytes, reply, timeout) {
  return new Promise(resolve => {
    const decoder = new Decoder();
    let timer;
    const stop = cable.subscribe(chunk => {
      decoder.push(chunk);
      for (const m of decoder.take()) {
        if (m.type === reply) { clearTimeout(timer); stop(); resolve(m.data); }
      }
    }, () => { clearTimeout(timer); resolve(null); });
    timer = setTimeout(() => { stop(); resolve(null); }, timeout);
    if (bytes) cable.write(bytes).catch(() => { clearTimeout(timer); stop(); resolve(null); });
  });
}

// Installs are confirmed here instead of on the radio. The owner can turn the
// question off for this computer.
function confirmInstall(name) {
  if (localStorage.getItem("clearwave.lab.install-confirm") === "off") return Promise.resolve(true);
  const dialog = $("install-confirm");
  $("install-confirm-title").textContent = `Install ${name}?`;
  $("install-dont-ask").checked = false;
  return new Promise(resolve => {
    dialog.onclose = () => {
      const ok = dialog.returnValue === "ok";
      if (ok && $("install-dont-ask").checked) localStorage.setItem("clearwave.lab.install-confirm", "off");
      resolve(ok);
    };
    dialog.returnValue = "";
    dialog.showModal();
  });
}

async function installApp(app, built = null, local = false) {
  if (!cable || !viewer?.ready || installing || !canInstall(app.name)) return;
  const selectedCable = cable;
  if (local) {
    if (!confirm("Install " + app.name + " for testing? This native package has full radio access and can replace a same-name app.")) return;
  } else if (!(await confirmInstall(app.name))) return;
  await linkReady;
  if (!cable || !viewer?.ready || installing) return;
  const session = cable;
  if (selectedCable !== cable || !canInstall(app.name) || (local && app !== localPackage)) return;
  const progress = built && !local ? $("result") : $("app-progress");
  const say = text => { progress.hidden = false; progress.textContent = text; };
  let link = null;
  installing = true;
  remoteState();
  catalog();
  try {
    const response = built ? null : await fetch("/apps/" + app.file, { cache: "no-store" });
    const data = built ?? new Uint8Array(await response.arrayBuffer());
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", data))]
      .map(b => b.toString(16).padStart(2, "0")).join("");
    if ((!built && !response.ok) || data.length !== app.size || digest !== app.sha256) {
      return say("The download did not match the catalog. Nothing was sent.");
    }
    if (session !== cable) return say("Radio disconnected. Nothing was sent.");
    if (!validPackage(data,app.name)) return say("Invalid package or size limit exceeded. Nothing was sent.");
    const header = data.subarray(0, 64), stream = data.subarray(64);
    link = listen();
    const offered = await link.ask(encode(0x7c10, header), 0x7c90, 3000);
    if (!offered) return say("The radio did not answer. Check it is on and running ClearWave.");
    if (offered[0] !== 0) return say(APP_STATUS[offered[0]] ?? "The radio refused the app.");
    say(`Installing ${app.name}…`);
    if (session !== cable) return say("Radio disconnected. Nothing was installed.");
    const approved = await link.next(0x7c91, 10000);
    if (!approved) return say("No answer from the radio. Nothing was installed.");
    if (approved[0] !== 3) {
      if (approved[0] === 6 && session === cable) await readInventory();
      return say(APP_STATUS[approved[0]] ?? "The radio did not install the app.");
    }
    for (let offset = 0; offset < stream.length; offset += 128) {
      if (session !== cable) return say("Radio disconnected. Transfer stopped.");
      const chunk = stream.subarray(offset, offset + 128);
      const payload = new Uint8Array(4 + chunk.length);
      new DataView(payload.buffer).setUint16(0, offset, true);
      payload[2] = chunk.length;
      payload.set(chunk, 4);
      // A lost acknowledgement is answered by sending the same block again:
      // the radio accepts a block it already has without writing it twice.
      let reply = null;
      for (let attempt = 0; attempt < 3 && !reply && session === cable; attempt++) {
        reply = await exchange(encode(0x7c11, payload), 0x7c92, 2500);
      }
      if (!reply) return say("The radio did not acknowledge the block. Transfer stopped.");
      if (reply.length !== 3) return say("Unexpected reply from the radio. Transfer stopped.");
      const next = reply[1] | reply[2] << 8;
      if (reply[0] === 6) {
        // A failed update may already have erased the old copy.
        if (session === cable) await readInventory();
        return say(`The radio reported a flash write failure at offset ${next} of ${stream.length} bytes. Installation stopped.`);
      }
      if (reply[0] !== 3 || next !== offset + chunk.length) {
        return say("Unexpected reply from the radio. Transfer stopped.");
      }
      say(`Installing ${app.name}… ${Math.round((offset + chunk.length) * 100 / stream.length)} %`);
    }
    if (session !== cable) return say("Radio disconnected. Check the app on the radio.");
    const done = await exchange(encode(0x7c12), 0x7c93, 8000);
    if (session === cable) await readInventory();
    // A lost final reply: the radio's own list says whether it arrived.
    if (!done && !inventory?.names.includes(app.name)) return say(APP_STATUS[8]);
    if (done && done[0] !== 7) return say(APP_STATUS[done[0]] ?? APP_STATUS[8]);
    say(`${app.name} installed. Open Apps with M 5.`);
  } catch {
    say("Install stopped. Check the radio for the result.");
  } finally {
    link?.stop();
    installing = false;
    remoteState();
    catalog();
  }
}

$("image").onchange = async () => {
  const file = $("image").files[0];
  if (!file) return;
  const output = $("digest");
  if (!file.size || file.size > 118 * 1024) {
    output.textContent = "Outside the 118 KiB application limit or empty.";
    return;
  }
  try {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    if ($("image").files[0] === file) output.textContent = file.size + " bytes · SHA-256 " +
      [...digest].map(v => v.toString(16).padStart(2, "0")).join("");
  } catch { output.textContent = "Use HTTPS or localhost to check this file."; }
};

$("strength").oninput = () => { $("signal-reading").textContent = $("strength").value + " / 511"; };
$("connect").disabled = false;
navigate();
resume();
// The approved release, when this build stages the installer.
try {
  const response = await fetch("/firmware/release.json", { cache: "no-store" });
  if (response.ok) {
    const release = await response.json();
    $("release-version").textContent = release.version;
    $("release-build").textContent = release.transmit ? "Receive only or Transmit" : release.build;
    $("release-size").textContent = release.size.toLocaleString("en");
    $("release-sha").textContent = release.sha256;
    $("release-install").href = "/flasher.html";
    $("start-install").href = "/flasher.html";
    $("start-install").textContent = "Install ClearWave →";
    $("release").hidden = false;
    $("unavailable")?.remove();

  }
} catch { /* no installer in this build */ }

try {
  const response = await fetch("/clearwave_simulator.wasm");
  wasm = (await WebAssembly.instantiate(await response.arrayBuffer())).instance.exports;
  new ResizeObserver(draw).observe(canvas);
  new ResizeObserver(drawPreview).observe(display);
} catch { tell("Simulator unavailable. Reload the page to try again."); }

// Editable scripts run against a separate Wasm framebuffer. The live
// serial connection is never used as a preview device.
function stopScript() {
  if (!running) return;
  clearTimeout(frameTimer);
  running = false;
  $("run").textContent = "Run preview";
  $("tuned").textContent = "Preview stopped";
  remoteState();
}
$("stop").onclick = stopScript;
for (const b of document.querySelectorAll("[data-editor]")) b.onclick = () => {
  stopScript();
  for (const option of document.querySelectorAll("[data-editor]")) {
    option.setAttribute("aria-pressed", String(b === option));
    $(option.dataset.editor).hidden = b !== option;
  }
  if (!$("script").hidden) $("run").click();
};
for (const b of document.querySelectorAll("[data-script-key]"))
  b.onclick = () => { key = +b.dataset.scriptKey; };
for (const name of Object.keys(examples)) $("example").add(new Option(name,name));
const draftKey = () => "clearwave.script." + $("example").value;
function feedback(message, error = false) {
  $("result").textContent = message;
  $("result").toggleAttribute("data-error",error);
}
function analyze() {
  const meter = $("usage");
  try {
    const program = compile($("code").value);
    localOnly = previewOnly(program);
    meter.textContent = program.length / 32 + " / 125 instructions · " + program.length + " B";
    meter.removeAttribute("data-error");
  } catch (error) {
    localOnly = false;
    meter.textContent = error.message;
    meter.setAttribute("data-error", "");
  }
  $("package").disabled = localOnly;
  $("peer").hidden = !localOnly;
  $("inbox").textContent = "Run the preview and use its keypad.";
}
for (const button of document.querySelectorAll("[data-add]")) {
  button.onclick = () => {
    const editor = $("code");
    // Insert at a line boundary. A fresh starter opens with the cursor at
    // EOF, so put the first insert before its last frame is presented.
    let start = editor.selectionStart, end = editor.selectionEnd;
    if (start === end) {
      const lastFrame = editor.value.lastIndexOf("\nshow ");
      start = end = end === editor.value.length && lastFrame >= 0
        ? lastFrame + 1 : editor.value.lastIndexOf("\n", start - 1) + 1;
    }
    const prefix = start && editor.value[start-1] !== "\n" ? "\n" : "";
    editor.setRangeText(prefix + button.dataset.add + "\n",start,end,"end");
    editor.focus();
    edit();
  };
}
$("code").onkeydown = event => {
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
    event.preventDefault();
    $("run").click();
  }
};
function edit() {
  stopScript();
  analyze();
  remoteState();
  try {
    localStorage.setItem(draftKey(), JSON.stringify({name:$("project").value,code:$("code").value}));
    feedback("");
  } catch { feedback("Browser storage unavailable. Export before leaving.",true); }
}
$("code").oninput = $("project").oninput = edit;
$("example").onchange = () => {
  stopScript();
  let stored;
  try { stored = JSON.parse(localStorage.getItem(draftKey())); } catch {}
  $("project").value = stored?.name ?? $("example").value;
  $("code").value = stored?.code ?? examples[$("example").value];
  $("code").scrollTop = 0;
  analyze();
  feedback("");
  remoteState();
  if (!$("create").hidden && !$("script").hidden) $("run").click();
};
$("save-source").onclick = () => {
  const name = $("project").value.trim().replace(/[^a-z0-9 -]/ig,"") || "Radio";
  download(new Blob([$("code").value], {type:"text/plain"}),name+".cw");
};
$("open-source").onclick = () => $("script-file").click();
$("script-file").onchange = async () => {
  const file = $("script-file").files[0];
  if (!file) return;
  $("script-file").value = "";
  try {
    if (file.size > 32768) throw Error("Source files must be 32 KB or smaller.");
    const source = await file.text();
    compile(source);
    if (!confirm("Replace this starter’s draft with " + file.name + "?")) return;
    $("code").value = source;
    $("project").value = file.name.replace(/\.[^.]+$/, "").slice(0,16);
    edit();
    feedback("Source loaded. Review it before running or installing.");
  } catch (e) { feedback(e.message,true); }
};
$("run").onclick = () => {
  if (!wasm) return feedback("Preview unavailable. Reload the page.",true);
  stopScript();
  try {
    const program = compile($("code").value);
    if (localOnly) $("inbox").textContent = "Listening for a virtual message…";
    const ptr = wasm.script_reset();
    new Uint8Array(wasm.memory.buffer,ptr,program.length).set(program);
    key = 0;
    running = true;
    $("run").textContent = "Restart";
    remoteState();
    feedback("");
    function tick() {
      const ms = wasm.script_run(key,+$("strength").value);
      key = 0;
      if (!ms) {
        stopScript();
        return feedback("Program stopped. Check tuning and reach a show command within 96 instructions per frame.",true);
      }
      if (localOnly) {
        const event = new Uint8Array(wasm.memory.buffer,wasm.script_event(),26);
        if (event[0]) {
          const message = new TextDecoder().decode(event.slice(2,2+event[1]));
          const code = event[0] === 21 ? morseCode(message) : "";
          $("inbox").textContent = code ? code + "\nDecoded · " + readMorse(code) : "Received · " + message;
        }
      }
      const state = wasm.script_radio();
      $("tuned").textContent = ((state & 0x7fffffff)/100000).toFixed(5) + " MHz · Speaker " + (state < 0 ? "on" : "off");
      drawPreview();
      frameTimer = setTimeout(tick,ms);
    }
    tick();

  } catch (e) { stopScript(); feedback(e.message,true); }
};
async function build(install) {
  try {
    const name = $("project").value.trim();
    const program = compile($("code").value);
    const [base,info] = await Promise.all(["runtime.dat","runtime.json"].map(file => fetch("/apps/"+file,{cache:"no-store"})));
    if (!base.ok || !info.ok) throw Error("The runtime is unavailable.");
    const data = await pack(name,program,new Uint8Array(await base.arrayBuffer()),(await info.json()).sha256);
    feedback(name + " · " + data.length + " bytes");
    if (install) return installApp({name,size:data.length,sha256:await hash(data)},data);
    download(new Blob([data]),name+".cwa");
  } catch (e) { feedback(e.message,true); }
}
$("package").onclick = () => build(false);
$("send-app").onclick = () => build(true);

$("example").onchange();
