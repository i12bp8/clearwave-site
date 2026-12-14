// SPDX-License-Identifier: Apache-2.0
// The ClearWave installer page. One step is visible at a time; every write is an
// explicit button press, and a failure stops and explains instead of retrying.
import { LAYOUTS, Radio } from "./radio.mjs";
import { ImageError, prepare, sha256 } from "./firmware.mjs";
import { openSerial, webSerialAvailable } from "./serial.mjs";
import { SimRadio } from "./sim-radio.mjs";
import { renderNotes } from "./notes.mjs";

const $ = (id) => document.getElementById(id);
const STEPS = ["connect", "backup", "firmware", "install", "done"];

// The approved release: size, pages and SHA-256 come from release.json, written by
// tools/approve_release.py after the full test suite passes on that exact image.
let release = null;
let digest = "";

async function loadRelease() {
  if (release) return release;
  const response = await fetch("firmware/release.json", { cache: "no-store" });
  if (!response.ok) throw new ImageError("No approved release in this build.");
  release = await response.json();
  digest = release.sha256;
  for (const node of document.querySelectorAll("[data-release]")) {
    const value = release[node.dataset.release];
    node.textContent = typeof value === "number" ? value.toLocaleString("en") : value;
  }
  $("version-notes").hidden = !release.notes;
  $("notes-version").textContent = release.version;
  $("notes").replaceChildren(...renderNotes(release.notes));
  $("release-link").href = "https://github.com/i12bp8/clearwave-firmware/releases/tag/v" + encodeURIComponent(release.version);
  return release;
}
let attempted = false;
const state = {
  radio: null, transport: null, demo: false, sim: null,
  backup: null, backupSaved: false, build: "rx",
};

// ---- navigation ----------------------------------------------------------

function show(step) {
  const moved = state.step && state.step !== step;
  state.step = step;
  for (const section of document.querySelectorAll(".step")) section.hidden = section.dataset.step !== step;
  const index = STEPS.indexOf(step);
  for (const item of document.querySelectorAll("#rail li")) {
    const i = STEPS.indexOf(item.dataset.step);
    item.classList.toggle("current", i === index);
    item.classList.toggle("complete", i < index);
    if (i === index) item.setAttribute("aria-current", "step"); else item.removeAttribute("aria-current");
  }
  $("problem").hidden = true;
  if (moved) {
    const title = $(step + "-title");
    title.tabIndex = -1;
    title.focus({preventScroll:true});
    document.querySelector(".stage").scrollIntoView({block:"start",behavior:"instant"});
  }
}

const ADVICE = {
  disconnected: "Check that the cable is fully seated in the radio, then connect again.",
  timeout: "Make sure the radio is on and the cable is pushed fully into the side port. If its firmware cannot answer over the cable, use a backup you saved earlier (below).",
  unsupported: "This firmware version cannot export a compatible backup yet. Use a checked backup from this radio, or stop here.",
  bootloader: "Switch the radio off, then on again without holding any key.",
  "no-bootloader": "Switch off, hold PTT, switch on, release PTT. The screen should stay blank with the flashlight on.",
  "bootloader-version": "This radio does not have the UV-K5 V3 bootloader. Nothing was written.",
};

function fail(error) {
  $("problem-text").textContent = error.message || String(error);
  $("problem-help").textContent = attempted
    ? "Stopped. Do not retry. Record this message and the last page shown before checking recovery."
    : ADVICE[error.code] || "No firmware was written.";
  $("problem").hidden = false;
  $("problem-back").hidden = attempted;
  $("problem-back").onclick = startOver;
}

function bar(id, fraction) {
  $(id).style.width = `${Math.round(fraction * 100)}%`;
  $(id).parentElement.setAttribute("aria-valuenow", String(Math.round(fraction * 100)));
}

// ---- 1. connect and 2. back up ---------------------------------------------

let verified = false, imageCheck = 0;

async function connect(demo) {
  if (state.transport || attempted) return;
  $("demo").disabled = $("update").disabled = true;
  try {
    if (demo) {
      // ?virtual=<firmware name> plays another firmware, for example stock 7.00.11.
      const firmware = new URLSearchParams(location.search).get("virtual") || undefined;
      state.sim = new SimRadio({ noticeMs: 20, firmware });
      state.transport = state.sim;
    } else {
      state.transport = await openSerial();
    }
    if (!demo && (state.transport.info.usbVendorId !== 0x1a86 || state.transport.info.usbProductId !== 0x7523))
      throw new Error("Select the verified CH340 cable.");
    state.demo = demo;
    if (demo) {
      $("confirm").parentElement.lastChild.textContent = " Simulate one transfer to a virtual radio.";
      $("install").textContent = "Simulate install";
    }
    state.radio = new Radio(state.transport);
    resetFiles();
    $("backup-files").disabled = false;
    Object.assign(state, { backup: null, backupSaved: false });
    $("same-unit").checked = false;
    $("backup-next").disabled = true;
    $("download-backup").disabled = true;
    $("read-backup").disabled = false;
    $("backup-files").value = "";
    $("older").open = !demo;
    $("fresh-note").hidden = true;
    $("download-calibration").disabled = true;
    $("backup-state").textContent = demo
      ? "Virtual radio: the backup holds synthetic data only."
      : "Load a current saved backup below, or read from a radio that is safe to switch on in receive mode.";
    show("backup");
  } catch (error) {
    if (error.name === "NotFoundError") return startOver(); // the port picker was closed
    fail(error);
  }
}

// ---- 2. back up: required, read from the radio or loaded from a saved file ----

const base64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
const unbase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

let exportedJSON, checkNumber = 0;
function resetFiles() {
  checkNumber++;
  exportedJSON = null;
  state.backupSaved = false;
  $("backup-next").disabled = true;
  $("verify-files").value = "";
  $("verify-panel").hidden = true;
  $("same-unit").checked = false;
  $("download-backup").disabled = true;
  $("download-calibration").disabled = true;
}

async function verifySaved() {
  const check = ++checkNumber;
  const source = state.backup;
  state.backupSaved = false;
  $("backup-next").disabled = true;
  const files = [...$("verify-files").files];
  const json = files.find(f => /\.json$/i.test(f.name));
  const dat = files.find(f => /\.dat$/i.test(f.name));
  const status = $("backup-state");
  if (!source || !json || !dat || files.length !== 2)
    return status.textContent = "Select both saved files together, one JSON and one DAT.";
  try {
    if (!exportedJSON || dat.size !== 512 || json.size !== new Blob([exportedJSON]).size ||
        await json.text() !== exportedJSON) throw Error();
    const bytes = new Uint8Array(await dat.arrayBuffer());
    if (!source.calibration.every((byte,i) => bytes[i] === byte)) throw Error();
    if (check !== checkNumber || state.backup !== source) return;
    state.backupSaved = true;
    $("backup-next").disabled = false;
    status.textContent = "Both saved files match this read. Keep them private and save a second copy.";
  } catch {
    if (check === checkNumber) status.textContent = "Files do not match. Choose the latest pair from this read or download both again.";
  }
}
$("verify-files").addEventListener("change", verifySaved);

async function readBackup() {
  resetFiles();
  state.backup = null;
  $("backup-files").disabled = true;
  $("read-backup").disabled = true;
  $("backup-state").textContent = "Reading… keep the radio on.";
  try {
    state.backup = await state.radio.backup((f) => bar("backup-bar", f));
    const checked = state.backup.identity.unchecked ? " Its memory matched the stock layout, checked on this radio's own channels." : "";
    $("backup-state").textContent =
      `Found ${state.backup.identity.name}.${checked} Calibration read twice and matched. Download both files and select them below to check your copies.`;
    $("fresh-note").hidden = false;
    $("download-calibration").disabled = false;
    $("verify-panel").hidden = false;
    $("download-backup").disabled = false;
  } catch (error) {
    $("read-backup").disabled = false;
    $("backup-files").disabled = false;
    if (["timeout", "unsupported"].includes(error.code)) {
      $("older").open = true;
      // Name what the radio reported: it is what an owner needs to ask for help.
      $("backup-state").textContent = (error.code === "unsupported" ? error.message + " " : "") + ADVICE[error.code];
    } else fail(error);
  }
}

async function downloadBackup() {
  const source = state.backup;
  const check = ++checkNumber;
  state.backupSaved = false;
  $("backup-next").disabled = true;
  $("verify-files").value = "";
  exportedJSON = null;
  const { identity, layout, calibration, configuration, bootLogo } = state.backup;
  const map = Object.values(LAYOUTS).find((entry) => entry.id === layout);
  const regions = {};
  for (const [name, bytes] of [["calibration", calibration], ["configuration", configuration], ["bootLogo", bootLogo]]) {
    regions[name] = { logicalOffset: map[name][0], bytes: bytes.length, sha256: await sha256(bytes), base64: base64(bytes) };
  }
  const file = {
    format: "clearwave-backup/1",
    created: new Date().toISOString(),
    firmware: identity.firmware,
    layout,
    note: layout === LAYOUTS.stock.id
      ? "Logical regions of Quansheng stock 7.x (original UV-K5 map). Calibration was read twice and matched."
      : "Logical Fusion v7.0.0 regions. Calibration was read twice and matched.",
    regions,
  };
  const link = document.createElement("a");
  if (check !== checkNumber || state.backup !== source) return;
  exportedJSON = JSON.stringify(file, null, 2);
  link.href = URL.createObjectURL(new Blob([exportedJSON], { type: "application/json" }));
  link.download = `clearwave-backup-${file.created.slice(0, 19).replace(/[:T]/g, "-")}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
  $("backup-state").textContent = "Save calibration.dat too. Select both saved files below to verify them.";
}

/** The 512 calibration bytes alone, as UV Studio saves and restores them. */
function downloadCalibration() {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([state.backup.calibration], { type: "application/octet-stream" }));
  link.download = "calibration.dat";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 2000);
}

/** A backup saved earlier: the JSON above, or the backup tool's four .bin files. */
async function loadBackupFiles() {
  resetFiles();
  state.backup = null;
  $("read-backup").disabled = $("backup-files").disabled = true;
  state.backupSaved = false;
  $("backup-next").disabled = true;
  const files = [...$("backup-files").files];
  $("fresh-note").hidden = true;
  $("download-calibration").disabled = true;
  try {
    let calibration, configuration, bootLogo, layout = LAYOUTS.fusion.id, map;
    const json = files.find((f) => f.name.endsWith(".json"));
    if (json) {
      const data = JSON.parse(await json.text());
      if (data.format !== "clearwave-backup/1") throw new Error("Not a ClearWave backup file.");
      // Files from before stock support carry no layout and are Fusion's.
      layout = data.layout ?? LAYOUTS.fusion.id;
      map = Object.values(LAYOUTS).find((entry) => entry.id === layout);
      if (!map) throw new Error("This backup uses an unknown memory layout.");
      const region = async (name, length) => {
        const r = data.regions?.[name];
        const bytes = unbase64(r?.base64 ?? "");
        if (bytes.length !== length || await sha256(bytes) !== r.sha256) throw new Error(`The ${name} in the backup is damaged.`);
        return bytes;
      };
      calibration = await region("calibration", 512);
      for (const name of ["calibration", "configuration", "bootLogo"]) {
        if (data.regions?.[name]?.logicalOffset !== map[name][0]) throw new Error(`The ${name} in the backup is at the wrong address.`);
      }
      configuration = await region("configuration", map.configuration[1] - map.configuration[0]);
      bootLogo = await region("bootLogo", 0x1000);
    } else {
      const bin = async (name, length) => {
        const file = files.find((f) => f.name === name);
        if (!file) throw new Error(`Choose ${name} too.`);
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length !== length) throw new Error(`${name} has the wrong size.`);
        return bytes;
      };
      calibration = await bin("calibration-a.bin", 512);
      const second = await bin("calibration-b.bin", 512);
      if (!calibration.every((b, i) => b === second[i])) throw new Error("The two calibration copies differ.");
      configuration = await bin("active-config.bin", 0xb000);
      bootLogo = await bin("boot-logo-sector.bin", 0x1000);
    }
    if (new Set(calibration).size <= 1) throw new Error("The calibration in this backup is blank.");
    state.backup = {
      identity: { name: "Saved backup", firmware: "file", layout: layout === LAYOUTS.stock.id ? "stock" : "fusion" },
      layout, calibration, configuration, bootLogo,
    };
    $("fresh-note").hidden = false;
    $("download-calibration").disabled = false;
    $("backup-state").textContent = "Backup file checked: configuration, calibration and logo are complete.";
    updateFileBackup();
  } catch (error) {
    state.backup = null;
    $("backup-state").textContent = (error.message || "Cannot read that backup.") + " Nothing was written.";
  } finally {
    $("read-backup").disabled = $("backup-files").disabled = false;
  }
}

function updateFileBackup() {
  if (state.backup?.identity.firmware !== "file") return;
  state.backupSaved = $("same-unit").checked;
  $("backup-next").disabled = !state.backupSaved;
}

/** The chosen build's release entry: the top level is receive only. */
function chosen() {
  return state.build === "tx" ? release.transmit : release;
}

async function checkImage() {
  if (!state.backupSaved) return;
  const check = ++imageCheck;
  show("firmware");
  $("firmware-next").disabled = true;
  $("firmware-detail").textContent = "Checking image…";
  try {
    await loadRelease();
    if (check !== imageCheck) return;
    state.build = document.querySelector('input[name="build"]:checked')?.value === "tx" ? "tx" : "rx";
    const entry = chosen();
    if (!entry) throw new ImageError("The transmit build is not available in this build of the site.");
    const { file, size } = entry;
    const { version } = release;
    digest = entry.sha256;
    for (const node of document.querySelectorAll("[data-release]")) {
      const value = entry[node.dataset.release] ?? release[node.dataset.release];
      node.textContent = typeof value === "number" ? value.toLocaleString("en") : value;
    }
    const response = await fetch("firmware/" + file, { cache: "no-store" });
    if (check !== imageCheck) return;
    if (!response.ok) throw new ImageError("Native build unavailable.");
    const image = await prepare(new Uint8Array(await response.arrayBuffer()), { sha256: digest });
    if (check !== imageCheck) return;
    if (image.assets || image.size !== size) throw new ImageError("Unexpected image layout.");
    state.firmware = image;
    $("firmware-detail").textContent = `ClearWave ${version} · ${entry.build} · ${Math.round(size / 1024)} KB`;
    $("firmware-sha").textContent = digest;
    $("firmware-next").disabled = false;
  } catch (error) { if (check === imageCheck) fail(error); }
}

function prepareSummary() {
  const rows = [
    ["Radio", state.demo ? "UV-K5(8) V3 (virtual)" : "UV-K5(8) V3 or UV-K1 · Verify below"],
    ["Backup", state.backup?.identity.firmware === "file" ? "Saved file, checked" : "Both files verified"],
    ["Firmware", `ClearWave ${release.version} ${chosen().build} · ${state.firmware.sha256.slice(0, 12)}…`],

  ];
  $("summary").replaceChildren(...rows.flatMap(([term, value]) => {
    const dt = document.createElement("dt"); dt.textContent = term;
    const dd = document.createElement("dd"); dd.textContent = value;
    return [dt, dd];
  }));
  for (const box of document.querySelectorAll(".ack")) box.checked = false;
  $("tx-warnings").hidden = state.build !== "tx";
  $("install").disabled = true;
  for (const id of ["phase-mode", "phase-write"]) $(id).hidden = true;
  show("install");
  countChecks();
}

async function install(event) {
  if (attempted || !state.backupSaved || state.step !== "install" || !allAcknowledged() ||
      (!state.demo && (!event.isTrusted || !navigator.userActivation.isActive))) return;
  attempted = true;
  $("review").hidden = true;
  $("install-title").textContent = "Transfer firmware";
  $("install").disabled = true;
  $("confirm").disabled = true;
  try {
    if (await sha256(state.firmware.image) !== digest) throw new ImageError("Image changed.");
    if (state.demo) $("phase-mode").textContent = "Simulating the bootloader…";
    $("phase-mode").hidden = false;
    if (state.demo) setTimeout(() => state.sim.enterBootloader(), 1500);
    const { version } = await state.radio.waitForBootloader(120000);
    $("phase-mode").hidden = true;
    if (version !== "7.00.07") throw new Error("Unexpected factory bootloader. No pages sent.");
    $("phase-write").hidden = false;
    // The backup read the radio earlier; the install itself must read and write nothing else.
    const readsBefore = state.sim?.reads ?? 0;
    const writesBefore = state.sim?.writes.length ?? 0;
    await state.radio.program(state.firmware.image, version, (f) => {
      bar("write-bar", f);
      $("write-pages").textContent = `${Math.round(f * 100)}%`;
    });
    if (state.demo) {
      if (state.sim.reads !== readsBefore || state.sim.writes.length !== writesBefore ||
          state.sim.pagesWritten !== chosen().pages ||
          !state.firmware.image.every((byte, i) => byte === state.sim.app[i])) throw new Error("Simulation failed.");
      $("done-open").textContent = `Virtual radio verified all ${chosen().pages} pages. No physical radio was changed.`;
    }
    show("done");
    $("again").hidden = !state.demo;
  } catch (error) {
    fail(error);
  } finally {
    state.radio.close();
    state.sim?.stop();
    await state.transport.close?.();
  }
}

// Every visible acknowledgement; the transmit one only for the transmit build.
function requiredChecks() {
  return [...document.querySelectorAll(".ack")].filter(box => box.id !== "ack-tx" || state.build === "tx");
}
const allAcknowledged = () => requiredChecks().every(box => box.checked);
function countChecks() {
  const boxes = requiredChecks();
  $("check-count").textContent = boxes.filter(box => box.checked).length + " of " + boxes.length;
  $("install").disabled = attempted || !allAcknowledged();
}
$("change-build").onclick = () => { if (!attempted) show("firmware"); };

async function startOver() {
  if (attempted || state.demo) return location.reload();
  $("demo").disabled = false;
  $("update").disabled = !verified || !webSerialAvailable();
  state.radio?.close();
  state.sim?.stop();
  await state.transport?.close?.();
  Object.assign(state, { radio: null, transport: null, sim: null, backup: null, backupSaved: false });
  show("connect");
}

// ---- wiring -------------------------------------------------------------------

$("no-serial").hidden = webSerialAvailable();
// The virtual radio is a development tool: only shown with #virtual in the address.
$("demo").hidden = location.hash !== "#virtual";
$("demo").addEventListener("click", () => connect(true));
$("update").addEventListener("click", () => connect(false));
$("read-backup").addEventListener("click", readBackup);
$("download-backup").addEventListener("click", downloadBackup);
$("download-calibration").addEventListener("click", downloadCalibration);
$("backup-files").addEventListener("change", loadBackupFiles);
$("same-unit").addEventListener("change", updateFileBackup);
async function checkLocal() {
  try { await loadRelease(); verified = true; } catch { verified = false; }
  $("update").disabled = !verified || !webSerialAvailable() || !!state.transport;
  if (!verified) {
    $("local-check").hidden = false;
    $("local-check").textContent = "No approved release in this build. Nothing can be installed.";
  }
}
checkLocal();
$("backup-next").addEventListener("click", checkImage);
for (const choice of document.querySelectorAll('input[name="build"]')) choice.addEventListener("change", checkImage);

$("firmware-next").addEventListener("click", prepareSummary);
for (const box of document.querySelectorAll(".ack")) {
  box.addEventListener("change", countChecks);
}
$("install").addEventListener("click", install);
$("again").addEventListener("click", startOver);
show("connect");
