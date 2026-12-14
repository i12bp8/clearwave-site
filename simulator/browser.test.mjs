// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { crc32 } from "node:zlib";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

// Preview builds must have neither an updater link nor a staged image.
// Keep the full installer suite as the default for reviewed builds.
const preview = process.argv.includes("--preview");
const legacy = !preview && !process.argv.includes("--public");
const navigation = ["Simulator", "Guide", "Lab"];
const files = new Map([
  ["/lab", ["lab/index.html", "text/html"]],
  ["/lab/", ["lab/index.html", "text/html"]],
  ["/lab/lab.css", ["lab/lab.css", "text/css"]],
  ...["studio","lab","art","viewer","protocol","serial","notes"].map(name => [`/lab/${name}.mjs`, [`lab/${name}.mjs`, "text/javascript"]]),
  ["/guide.mjs", ["guide.mjs", "text/javascript"]],
  ["/index.html", ["index.html", "text/html"]],
  ["/", ["index.html", "text/html"]],
  ["/sim.css", ["sim.css", "text/css"]],
  ["/sim.mjs", ["sim.mjs", "text/javascript"]],
  ["/lcd-paint.mjs", ["lcd-paint.mjs", "text/javascript"]],
  ["/favicon.svg", ["favicon.svg", "image/svg+xml"]],
  ["/clearwave_simulator.wasm", ["clearwave_simulator.wasm", "application/wasm"]],
  ["/docs.html", ["docs.html", "text/html"]],
  ["/legacy.html", ["legacy.html", "text/html"]],
  ["/firmware/preflight.txt", ["firmware/preflight.txt", "text/plain"]],
  ["/firmware/clearwave-native.bin", ["firmware/clearwave-native.bin", "application/octet-stream"]],
  ["/firmware/clearwave-native-tx.bin", ["firmware/clearwave-native-tx.bin", "application/octet-stream"]],
  ["/firmware/release.json", ["firmware/release.json", "application/json"]],
  ["/firmware/releases.json", ["firmware/releases.json", "application/json"]],
  ["/apps/catalog.json", ["apps/catalog.json", "application/json"]],
  ...["runtime.dat","runtime.json","clearwave-sdk.zip"].map(name=>["/apps/"+name,["apps/"+name,"application/octet-stream"]]),
  ["/flasher.html", ["flasher.html", "text/html"]],
  ["/firmware/catalog.json", ["firmware/catalog.json", "application/json"]],
  ["/firmware/clearwave-rx-trial-081f5319.bin", ["firmware/clearwave-rx-trial-081f5319.bin", "application/octet-stream"]],
  ["/firmware/f4hwn.fusion.v7.0.0.bin", ["firmware/f4hwn.fusion.v7.0.0.bin", "application/octet-stream"]],
]);
for (const module of ["native", "app", "radio", "protocol", "firmware", "logo", "default-logo", "serial", "sim-radio", "notes"]) {
  files.set(`/flasher/${module}.mjs`, [`flasher/${module}.mjs`, "text/javascript"]);
}
// Exercise the historical installer only in this private test server.
const profile = await mkdtemp(join(tmpdir(), "clearwave-chromium-"));
if (legacy) execFileSync("python3", ["tools/stage_firmware.py", profile]);
// Exercise catalog installs with synthetic fixtures only in this test server.
const {hash, pack, compile} = await import("./web/lab/studio.mjs");
const base = await readFile("target/clearwave-simulator/apps/runtime.dat");
const packages = new Map(), catalog = [];
for (const name of ["Test One","Test Two","Test Three"]) {
  const file = name.replace(" ","-").toLowerCase()+".cwa";
  const data = Buffer.from(await pack(name,compile("show 100"),base,await hash(base)));
  packages.set("/apps/"+file,data);
  catalog.push({name,file,tested: name !== "Test Two",github:"tester",category:"Audio",size:data.length,version:"1.1.0",sha256:await hash(data)});
}
let testCatalog = false;
const server = createServer(async (req, res) => {
  const route = req.url.split("?")[0];
  if (testCatalog && route === "/apps/catalog.json") return res.writeHead(200, {"Content-Type":"application/json"}).end(JSON.stringify({apps:catalog}));
  if (testCatalog && packages.has(route)) return res.writeHead(200).end(packages.get(route));
  // Every archived release: firmware/<tag>/ holds the same three files.
  const archived = route.match(/^\/(firmware\/v\d+\.\d+\.\d+(?:-beta\.\d+)?\/(?:release\.json|clearwave-native(?:-tx)?\.bin))$/);
  const example = route.match(/^\/(apps\/[a-z0-9-]+\.cwa)$/);
  const file = files.get(route) ?? (example && [example[1], "application/octet-stream"]) ?? (archived && [archived[1], "application/octet-stream"]);
  if (!file) return res.writeHead(404).end();
  try {
    const path = file[0];
    const bytes = await readFile(path === "legacy.html" ? "simulator/web/flasher.html"
      : path.endsWith(".bin") && !path.includes("native") ? join(profile, path.slice(9))
      : join(/^(flasher\/(app|logo|default-logo)\.|firmware\/catalog)/.test(path) ? "simulator/web" : "target/clearwave-simulator", path));
    res.writeHead(200, { "Content-Type": file[1] }).end(bytes);
  } catch {
    res.writeHead(500).end();
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
// Start the empty Apps menu test with no preinstalled packages. The catalog tests below use the normal home URL.
const url = `http://127.0.0.1:${server.address().port}/?local=1`;
const browser = spawn(process.env.CHROMIUM || "chromium", [
  "--headless", "--no-first-run", "--disable-background-networking", "--disable-gpu",
  "--remote-debugging-port=0", `--user-data-dir=${profile}`, url,
], { stdio: ["ignore", "ignore", "pipe"] });
let errors = "";
browser.stderr.on("data", (chunk) => { errors = (errors + chunk).slice(-4096); });
let socket;

async function retry(operation) {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (browser.exitCode !== null) throw new Error(errors || "Chromium exited");
    try {
      const result = await operation();
      if (result) return result;
    } catch (error) {
      if (!["ENOENT", "ECONNREFUSED"].includes(error.code ?? error.cause?.code)) throw error;
    }
    await delay(50);
  }
  throw new Error("Timed out waiting for the simulator");
}

try {
  const target = await retry(async () => {
    const [port] = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n");
    const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    return targets.find((entry) => entry.type === "page" && entry.url === url);
  });
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await once(socket, "open");
  let message = 0;
  const pending = new Map();
  socket.addEventListener("message", ({ data }) => {
    const response = JSON.parse(data);
    if (!pending.has(response.id)) return;
    const { resolve, reject, timer } = pending.get(response.id);
    pending.delete(response.id);
    clearTimeout(timer);
    if (response.error) reject(new Error(response.error.message));
    else resolve(response.result);
  });
  function send(method, params = {}, timeoutMs = 4000) {
    const id = ++message;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Timed out on ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression, timeoutMs) {
    const response = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }, timeoutMs);
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.text);
    return response.result.value;
  }
  // Sample the red channel at the centre of each LCD cell: one value per radio pixel.
  // The canvas is drawn at its displayed size, so cells are measured from it.
  const pixels = `(() => {
    const { width, height } = lcd;
    const data = lcd.getContext("2d").getImageData(0, 0, width, height).data;
    const out = [];
    for (let y = 0; y < 64; y++) for (let x = 0; x < 128; x++) {
      const px = Math.floor((x + 0.5) * width / 128), py = Math.floor((y + 0.5) * height / 64);
      out.push(data[(py * width + px) * 4]);
    }
    return out;
  })()`;
  await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true"'));
  const desktop = await evaluate(pixels);
  const pbm = await readFile("firmware/ui/tests/snapshots/radio.pbm");
  const payload = pbm.subarray(10);
  assert.equal(payload.length, 1024);
  for (let i = 0; i < 8192; i++) {
    assert.equal(desktop[i] === 39, !!(payload[i >> 3] & (0x80 >> (i & 7))));
  }

  // Filled areas are solid: in the reviewed radio snapshot the battery level is a
  // solid run, so every sampled row of it must be lit with no gaps between cells.
  const solid = await evaluate(`(() => {
    const { width, height } = lcd;
    const ctx = lcd.getContext("2d");
    const row = Math.floor(4.5 * height / 64);
    const from = Math.round(115 * width / 128), to = Math.round(119 * width / 128);
    const data = ctx.getImageData(from, row, to - from, 1).data;
    for (let i = 0; i < data.length; i += 4) if (data[i] !== 39) return false;
    return true;
  })()`);
  assert.equal(solid, true, "Filled LCD areas must render without gaps");

  // Navigation: one id per page, the same menu everywhere, and the simulator's
  // shortcuts never take arrows from the page or Enter from a link.
  assert.deepEqual(await evaluate('[...document.querySelectorAll("[id]")].map((e) => e.id).filter((id, i, all) => all.indexOf(id) !== i)'), []);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("header nav a")].map((a) => a.textContent)'),
    navigation);
  const keys = await evaluate(`(() => {
    const link = document.querySelector('header nav a[href="docs.html"]');
    const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
    link.dispatchEvent(enter);
    return { enterOnLink: enter.defaultPrevented };
  })()`);
  assert.deepEqual(keys, { enterOnLink: false });
  await evaluate('window.scrollTo({ top: document.body.scrollHeight, behavior: "instant" })');
  await delay(300);
  assert.equal(await evaluate(`(() => {
    const down = new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true });
    document.body.dispatchEvent(down);
    return down.defaultPrevented;
  })()`), false, "Arrow keys must scroll the page when the radio is off screen");
  await evaluate('document.getElementById("simulator").scrollIntoView({ block: "center", behavior: "instant" })');
  await delay(300);
  assert.equal(await evaluate('document.querySelectorAll("[data-demo]").length'), 6);

  await evaluate('document.querySelector("[data-key=\\"10\\"]").click()');
  assert.notDeepEqual(await evaluate(pixels), desktop);
  assert.equal(await evaluate('document.querySelector("[data-demo][aria-pressed=true]")'),null);
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", {key:"Escape"}))');
  assert.deepEqual(await evaluate(pixels), desktop);
  await evaluate('signal.value = 0; signal.dispatchEvent(new Event("input"));');
  assert.equal(await evaluate('document.querySelector("#signal-value").value'), "0 / 8");
  assert.notDeepEqual(await evaluate(pixels), desktop);
  await evaluate('reset.click()');
  assert.deepEqual(await evaluate(pixels), desktop);

  // Launcher -> Controls -> step row must match the reviewed controls snapshot.
  const press = (code) => evaluate(`document.querySelector('[data-key="${code}"]').click()`);
  for (const code of [10, 2, 13]) await press(code);
  const controls = (await readFile("firmware/ui/tests/snapshots/controls.pbm")).subarray(10);
  const shown = await evaluate(pixels);
  for (let i = 0; i < 8192; i++) {
    assert.equal(shown[i] === 39, !!(controls[i >> 3] & (0x80 >> (i & 7))));
  }
  // Preview a lower value, cancel, then increase and confirm.
  await press(10);
  const edit = await evaluate(pixels);
  assert.notDeepEqual(edit, shown);
  await press(13);
  assert.notDeepEqual(await evaluate(pixels), edit);
  await press(11);
  assert.deepEqual(await evaluate(pixels), shown);
  await press(10);
  await press(12);
  await press(10);
  await press(11);
  await press(11);
  await press(12);
  assert.notDeepEqual(await evaluate(pixels), desktop);
  await evaluate('reset.click()');
  assert.deepEqual(await evaluate(pixels), desktop);
  for (const code of [10,14]) await press(code);
  const locked = await evaluate(pixels);
  assert.notDeepEqual(locked,desktop);
  for (const code of [13,15,16,17,14]) await press(code);
  assert.deepEqual(await evaluate(pixels),locked);
  await press(10);
  assert.ok(await evaluate('document.querySelector("#sim-status").textContent.includes("unlock")'));
  await press(14);
  assert.deepEqual(await evaluate(pixels),desktop);
  for (const code of [10,3,14,13,13,10,12,10,15,17]) await press(code);
  const mappedChannels=await evaluate(pixels);
  assert.notDeepEqual(mappedChannels,desktop);
  await press(11);
  await press(14);
  assert.deepEqual(await evaluate(pixels),mappedChannels);
  await evaluate("reset.click()");
  // Backlight presets must match the arrow editor, and EXIT discards changes.
  for (const code of [10,3,13,13,10,5]) await press(code);
  const alwaysLit=await evaluate(pixels);
  await press(12);
  const lightOff=await evaluate(pixels);
  assert.notDeepEqual(alwaysLit,lightOff);
  await press(0);
  assert.deepEqual(await evaluate(pixels),lightOff);
  await press(11);
  await press(10);
  const defaultLight=await evaluate(pixels);
  assert.notDeepEqual(defaultLight,lightOff);
  await press(1);
  assert.deepEqual(await evaluate(pixels),defaultLight);
  await evaluate("reset.click()");
  // Keep the signal indicator quiet across the change from Ridge to River.
  await evaluate('signal.value = 0; signal.dispatchEvent(new Event("input"));');
  for (const code of [10,3,12,12,10,5]) await press(code);
  const emptyBank = await evaluate(pixels);
  await press(10);
  assert.deepEqual(await evaluate(pixels),emptyBank);
  assert.ok(await evaluate('document.querySelector("#sim-status").textContent.includes("bank")'));
  await press(2);
  assert.notDeepEqual(await evaluate(pixels),emptyBank);
  await press(10);
  const secondBank=await evaluate(pixels);
  await press(10);
  const river=await evaluate(pixels);
  assert.notDeepEqual(river,desktop);
  await press(14);
  assert.deepEqual(await evaluate(pixels),secondBank);
  await evaluate("reset.click()");
  for (const code of [10,7]) await press(code);
  const powerPage=await evaluate(pixels);
  await press(14);
  assert.notDeepEqual(await evaluate(pixels), powerPage);
  await press(14);
  assert.deepEqual(await evaluate(pixels), powerPage);
  for (const code of [10,12,10,11]) await press(code);
  const volts=await evaluate(pixels);
  assert.notDeepEqual(volts,desktop);
  await evaluate('battery.value=30; battery.dispatchEvent(new Event("input"));');
  const low=await evaluate(pixels);
  assert.notDeepEqual(low.slice(128*3,128*3+100),volts.slice(128*3,128*3+100));
  assert.deepEqual(low.slice(128*12),desktop.slice(128*12));
  await evaluate("reset.click()");
  // Save two generations and corrupt the newest one to exercise recovery.
  for (const code of [10,7,10,12,10,11]) await press(code);
  const savedVolts=await evaluate(pixels);
  await evaluate('document.querySelector("#save-settings").click(); reset.click()');
  assert.deepEqual(await evaluate(pixels),savedVolts);
  for (const code of [10,7,10,12,10,11]) await press(code);
  const savedPercent=await evaluate(pixels);
  assert.notDeepEqual(savedVolts,savedPercent);
  await evaluate('document.querySelector("#save-settings").click(); reset.click()');
  assert.deepEqual(await evaluate(pixels),savedPercent);
  await evaluate('localStorage.setItem("clearwave.settings.1","broken"); reset.click()');
  assert.deepEqual(await evaluate(pixels),savedVolts);
  await evaluate('document.querySelector("#forget-settings").click()');
  assert.deepEqual(await evaluate(pixels),desktop);
  await evaluate('document.querySelector("#ptt").dispatchEvent(new KeyboardEvent("keydown",{key:" ", bubbles:true}))');
  const virtualTx=await evaluate(pixels);
  assert.notDeepEqual(virtualTx,desktop);
  await press(12);
  await evaluate('window.dispatchEvent(new Event("blur"))');
  assert.deepEqual(await evaluate(pixels),desktop);
  // Auto-stop must leave both the display and the keypad guide on Home.
  // Settings, 5 selects Scan resume, M opens it, 3 is Stop, M applies.
  for (const code of [10,3,5,10,3,10,15,16,16]) await press(code);
  await retry(() => evaluate('document.querySelector("#sim-status").textContent.includes("opens the menu")'));
  assert.deepEqual(await evaluate(pixels), desktop);
  await evaluate('reset.click()');
  // Step away, reopen the list, confirm the active channel and recall Ridge.
  await press(12);
  const lookout = await evaluate(pixels);
  for (const code of [14,10]) await press(code);
  assert.deepEqual(await evaluate(pixels), lookout);
  await press(14);
  await press(14);
  assert.equal(await evaluate('document.querySelector("#sim-status").textContent.includes("all channels")'), true);
  await press(10);
  assert.deepEqual(await evaluate(pixels), desktop);
  await evaluate('reset.click()');
  // Pin Ridge, check it from a UHF sweep and verify that EXIT restores home.
  for (const code of [14,16,11,16,13,13]) await press(code);
  const priorityOff = await evaluate(pixels);
  await press(2);
  assert.notDeepEqual(await evaluate(pixels), priorityOff);
  await press(2);
  assert.deepEqual(await evaluate(pixels), priorityOff);
  for (const code of [2,10]) await press(code);
  await delay(1050);
  const priorityHeld = await evaluate(pixels);
  await delay(350);
  assert.deepEqual(await evaluate(pixels), priorityHeld);
  await press(11);
  assert.deepEqual(await evaluate(pixels), desktop);
  await evaluate("reset.click()");
  // Scanning restores the original channel.
  await press(16);
  assert.equal(await evaluate('document.querySelector(".key-m").classList.contains("suggested")'), true);
  await press(16);
  assert.equal(await evaluate('document.querySelector("#sim-status").textContent.includes("station")'), true);
  await press(16);
  assert.deepEqual(await evaluate(pixels), desktop);
  for (const code of [10, 4, 10, 12, 11]) await press(code);
  assert.deepEqual(await evaluate(pixels), desktop);
  for (const code of [10, 5]) await press(code);
  const emptyApps = await evaluate(pixels);
  assert.notDeepEqual(emptyApps, desktop);
  for (const code of [1, 0, 10, 14, 12]) await press(code);
  assert.deepEqual(await evaluate(pixels), emptyApps);
  await press(11);
  assert.deepEqual(await evaluate(pixels), desktop);
  // The UV-K5 screen is 1.6 : 1 (pixels 4 wide by 5 tall).
  const shape = await evaluate('(() => { const r = lcd.getBoundingClientRect(); return r.width / r.height; })()');
  assert.ok(Math.abs(shape - 1.6) < 0.02, `LCD aspect ${shape}`);

  for (const [i, name] of ["channels", "controls", "settings", "scan", "apps", "banks"].entries()) {
    await evaluate("reset.click()");
    await press(10);
    await press(i + 1);
    const expected = await evaluate(pixels);
    await evaluate(`reset.click(); document.querySelector('[data-demo="${name}"]').click()`);
    assert.deepEqual(await evaluate(pixels), expected, name);
    assert.equal(await evaluate('document.querySelector("[data-demo][aria-pressed=true]").dataset.demo'), name);
  }
  assert.equal(await evaluate('document.querySelectorAll("a[href*=flasher]").length'), 0);
  if (preview) {
    for (const file of ["flasher.html", "firmware/clearwave-native.bin"]) {
      await assert.rejects(readFile(join("target/clearwave-simulator", file)), { code: "ENOENT" });
    }
  }
  const docs = await evaluate(`(async () => {
    const response = await fetch("docs.html");
    const page = new DOMParser().parseFromString(await response.text(), "text/html");
    return {
      status: response.status,
      sections: page.querySelectorAll("article section").length,
      tables: page.querySelectorAll("article table").length,
      toc: page.querySelectorAll(".toc a").length,
    };
  })()`);
  assert.equal(docs.status, 200);
  assert.equal(docs.sections, 9, "Every document must render a section");
  assert.ok(docs.tables >= 3, "Markdown tables must render");
  assert.equal(docs.toc, 9);

  // Fusion is named for migration and the CHIRP driver. Only ClearWave is offered.
  for (const page of (preview ? ["index.html", "docs.html"] : ["index.html", "flasher.html", "docs.html"])) {
    const body = await evaluate(`fetch("${page}").then(r => r.text()).then(html => new DOMParser().parseFromString(html, "text/html").body.textContent)`);
    assert.doesNotMatch(body, /install fusion|\btrial\b|clearwave native|native clearwave/i);
  }
  await evaluate('document.querySelector("header nav a[href=\'/lab\']").click()');
  await retry(() => evaluate('document.querySelector("#connect")?.disabled === false'));
  assert.equal(await evaluate('location.pathname'), "/lab");
  await retry(() => evaluate('document.querySelector(".sdk-steps") !== null'));
  assert.equal(await evaluate('document.querySelectorAll("a[href*=flasher]:not(#history a)").length'), preview ? 0 : 2);
  assert.equal(await evaluate('document.querySelector("#history")'), null);
  assert.equal(await evaluate('document.querySelector("#welcome").hidden'), false);
  const labShot = async name => {
    if (process.env.CW_LAB_SHOTS) {
      const shot = await send("Page.captureScreenshot", {format:"png", captureBeyondViewport:true});
      await writeFile(join(process.env.CW_LAB_SHOTS, name+".png"), Buffer.from(shot.data,"base64"));
    }
  };
  await send("Emulation.setDeviceMetricsOverride", {width:1280, height:880, deviceScaleFactor:1, mobile:false});
  await delay(120);
  await labShot("remote");
  await send("Emulation.setDeviceMetricsOverride", {width:360,height:800,deviceScaleFactor:1,mobile:true});
  assert.ok(await evaluate('[...document.querySelectorAll(".paths svg")].every(icon => icon.getBoundingClientRect().right <= icon.nextElementSibling.getBoundingClientRect().left)'));
  await send("Emulation.setDeviceMetricsOverride", {width:1280,height:880,deviceScaleFactor:1,mobile:false});
  await evaluate(`document.querySelector('.tabs a[href="#firmware"]').click()`);
  if (!preview) {
    await retry(() => evaluate('document.querySelector("#release-install").offsetWidth > 0'));
    assert.equal(await evaluate('document.querySelector("#release-install").pathname'), "/flasher.html");
    for (const width of [1280, 891, 360]) {
      await send("Emulation.setDeviceMetricsOverride", {width, height:800, deviceScaleFactor:1, mobile:width===360});
      await delay(100);
      assert.ok(await evaluate('document.querySelector("#release-install").getBoundingClientRect().bottom < innerHeight'));
      await labShot("firmware-"+width);
    }
    await send("Emulation.setDeviceMetricsOverride", {width:1280, height:880, deviceScaleFactor:1, mobile:false});
  }
  await evaluate(`document.querySelector('.tabs a[href="#remote"]').click()`);
  // Without a radio, Remote says so and its controls stay off: no simulator stands in.
  assert.equal(await evaluate('document.querySelector("#welcome").hidden'), false);
  assert.equal(await evaluate('document.querySelector("#controls").disabled'), true);
  assert.equal(await evaluate('document.querySelectorAll("#keypad .rk-key").length'), 18);
  assert.equal(await evaluate('document.querySelector("#tuner")'), null);
  // A radio that never answers, and one in update mode: clear advice, then Firmware.
  const {encode: frame, MSG: types} = await import("./web/flasher/protocol.mjs");
  const notice = [...frame(types.BOOTLOADER_NOTICE, new Uint8Array(20))];
  for (const [reply, advice] of [[null, /did not answer/], [notice, /restart normally/], [frame(types.DEV_INFO_RESP,new TextEncoder().encode("Other firmware 1.0")), /Other firmware/]]) {
    await evaluate(`(() => {
      const reply = ${JSON.stringify(reply && [...reply])};
      let stream;
      const port = {
        open: async () => {}, close: async () => {}, getInfo: () => ({}),
        readable: new ReadableStream({start(c) { stream = c; if (reply) setTimeout(() => c.enqueue(Uint8Array.from(reply)), 50); }}),
        writable: new WritableStream({write() {}}),
      };
      Object.defineProperty(navigator,"serial",{configurable:true,value:Object.assign(new EventTarget(),{requestPort:async () => port})});
      document.querySelector("#connect").click();
    })()`);
    await retry(() => evaluate('!document.querySelector("#firmware").hidden'));
    assert.match(await evaluate('document.querySelector("#notice-text").textContent'), advice);
    assert.equal(await evaluate('document.querySelector("#source").textContent'), "No radio");
    await evaluate('document.querySelector(".tabs a[href=\'#remote\']").click()');
  }
  // Create is the native SDK only: no script editor or preview runtime.
  await evaluate(`document.querySelector('.tabs a[href="#create"]').click()`);
  assert.equal(await evaluate('document.querySelectorAll("[data-editor], #code, #preview-lcd").length'), 0);
  assert.match(await evaluate('document.querySelector(".sdk-actions a[download]").getAttribute("href")'), /clearwave-sdk\.zip/);
  await send("Emulation.setDeviceMetricsOverride", {width:1150, height:781, deviceScaleFactor:1, mobile:false});
  await delay(180);
  await labShot("studio");
  await evaluate('document.querySelector("a[href=\\"#apps\\"]").click()');
  const publishedApps = JSON.parse(await readFile("target/clearwave-simulator/apps/catalog.json","utf8")).apps;
  if (!publishedApps.length) await retry(() => evaluate('document.querySelector("#catalog").textContent.includes("No apps are published")'));
  if (process.env.CW_TEST_DEMOS) {
    await retry(() => evaluate('document.querySelectorAll("#catalog .try-app").length === '+publishedApps.length));
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#catalog .try-app")].map(a=>new URL(a.href).searchParams.get("demo"))'),
      publishedApps.map(a=>a.id));
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#catalog .review")].map(a=>a.textContent)'),
      publishedApps.map(a=>a.tested ? "Tested" : "Experimental"));
    await labShot("catalog");
  }
  const guides = publishedApps.filter(a => a.buttons?.length);
  if (guides.length) {
    await retry(() => evaluate('document.querySelectorAll(".button-guide").length === '+guides.length));
    assert.deepEqual(await evaluate('[...document.querySelectorAll(".button-guide kbd")].map(k=>k.textContent)'),
      guides.flatMap(a=>a.buttons.flatMap(b=>b.keys)));
    await evaluate('document.querySelector(".button-guide").open=true');
    await labShot("button-guide");
    await send("Emulation.setDeviceMetricsOverride", {width:375,height:812,deviceScaleFactor:1,mobile:true});
    await labShot("button-guide-mobile");
    assert.ok(await evaluate('[...document.querySelectorAll(".button-guide")].every(d=>d.scrollWidth<=d.clientWidth+1)'));
    await send("Emulation.setDeviceMetricsOverride", {width:1280,height:880,deviceScaleFactor:1,mobile:false});
  }
  const loadLocal = bytes => evaluate(`(async () => {
    const input = document.querySelector("#local-file");
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(${JSON.stringify([...bytes])})],"sample.cwa"));
    input.files = dt.files;
    await input.onchange();
  })()`);
  // Optionally exercise a private native package without putting it in the catalog.
  const sample = process.env.CW_TEST_PACKAGE
    ? await readFile(process.env.CW_TEST_PACKAGE)
    : packages.get("/apps/"+catalog[0].file);
  const localDigest = await hash(sample);
  await loadLocal(sample.subarray(0,100));
  assert.equal(await evaluate('document.querySelector("#local-install").disabled'),true);
  await loadLocal(sample);
  assert.ok(await evaluate('document.querySelector("#local-info").textContent.includes("'+localDigest+'")'));
  assert.equal(await evaluate('document.querySelector("#local-install").disabled'),true);
  assert.equal(await evaluate('document.querySelectorAll("#catalog .entry").length'),publishedApps.length);
  testCatalog = true;
  // A virtual ClearWave radio: it answers the identity request, then streams
  // fragmented K5Viewer v2 frames once the viewer asks.
  const identity = new Uint8Array(36);
  identity.set(new TextEncoder().encode("ClearWave n1"));
  const hello = [...frame(types.DEV_INFO_RESP, identity)];
  const fakeRadio = `(() => {
    window.sent = [];
    window.loaded = [];
    window.headers = [];
    window.slots = [];
    delete window.removed;
    let stream;
    const hello = ${JSON.stringify(hello)};
    const port = {
      open: async () => {}, close: async () => {}, getInfo: () => ({usbVendorId:0x1a86,usbProductId:0x7523}),
      readable: new ReadableStream({start(c) {stream = c;}}),
      writable: new WritableStream({async write(bytes) {
        sent.push([...bytes]);
        if (bytes[0] === 0xab && sent.length > 2) {
          // A ClearWave radio answering the app install, already approved on its keypad.
          const {encode} = await import("/lab/protocol.mjs");
          const mask = [0x16,0x6c,0x14,0xe6,0x2e,0x91,0x0d,0x40,0x21,0x35,0xd5,0x40,0x13,0x03,0xe9,0x80];
          const plain = [...bytes.slice(4, -4)].map((b, i) => b ^ mask[i % 16]);
          const type = plain[0] | plain[1] << 8, p = plain.slice(4);

          if (type === 0x7c1f) {
            const log = new Uint8Array(84);
            log.set([1,0,1,2]);
            new DataView(log.buffer).setUint32(4,14552500,true);
            log[23]=1;
            stream.enqueue(encode(0x7c9f,log));
          } else if (type === 0x7c1b) {
            window.artBytes = [];
            stream.enqueue(encode(0x7c9b, Uint8Array.of(0)));
          } else if (type === 0x7c1c) {
            window.artBytes.push(...p.slice(1,129));
            stream.enqueue(encode(0x7c9c, Uint8Array.of(0,p[0])));
          } else if (type === 0x7c1d) {
            stream.enqueue(encode(0x7c9d, Uint8Array.of(0)));
          } else if (type === 0x7c1e) {
            stream.enqueue(encode(0x7c9e, Uint8Array.of(0,p[0],...window.artBytes.slice(p[0]*128,p[0]*128+128))));
          } else if (type === 0x7c13) {
            stream.enqueue(encode(0x7c94,Uint8Array.of(loaded.length,window.appLimit ?? 64,p[0],Math.min(7,loaded.length-p[0]),...loaded.slice(p[0],p[0]+7).flat())));
          } else if (type === 0x7c15) {
            // The slot map: window.slots holds [kind, name] pairs; blank by default.
            const map = window.slots ?? [];
            const n = Math.min(7, 64 - p[0]), out = [p[0], n];
            for (let s = p[0]; s < p[0] + n; s++) {
              const [kind, name] = map[s] ?? [0, ""];
              out.push(kind, ...[...name.padEnd(16, "\0")].map(c => c.charCodeAt(0)));
            }
            stream.enqueue(encode(0x7c96, Uint8Array.from(out)));
          } else if (type === 0x7c19) {
            const header = headers[p[0]];
            if (!header || p[1] || p[2]) throw Error("Unexpected slot read");
            stream.enqueue(encode(0x7c99, Uint8Array.of(p[0], 0, 0, ...header, ...new Uint8Array(64))));
          } else if (type === 0x7c01 && p[0] === 6) {
            window.remote = [...p.slice(0, 2)];
          } else if (type === 0x7c18) {
            // Free every slot that is not a ClearWave app, already confirmed in Lab.
            const map = window.slots ?? [];
            const fusion = map.filter(s => s[0] === 2).length, other = map.filter(s => s[0] === 3).length;
            if (p[0] !== fusion || p[1] !== other) { stream.enqueue(encode(0x7c95, Uint8Array.of(10,0,0))); return; }
            window.slots = map.map(s => s[0] === 2 || s[0] === 3 ? [0, ""] : s);
            window.appLimit = (window.appLimit ?? 64) + fusion + other;
            // Accepted and done in one USB read, as a real adapter delivers them.
            stream.enqueue(Uint8Array.from([...encode(0x7c95, Uint8Array.of(0,0,0)), ...encode(0x7c97, Uint8Array.of(9,fusion + other,0))]));
          } else if (type === 0x7c16) {
            // Remove every previous-firmware app, already approved on the keypad.
            const found = (window.slots ?? []).filter(s => s[0] === 2).length;
            if (p[0] !== found) { stream.enqueue(encode(0x7c95, Uint8Array.of(10,0,0))); return; }
            window.slots = window.slots.map(s => s[0] === 2 ? [0, ""] : s);
            window.appLimit = (window.appLimit ?? 64) + found;
            // Accepted and done in one USB read, as a real adapter delivers them.
            stream.enqueue(Uint8Array.from([...encode(0x7c95, Uint8Array.of(0,0,0)), ...encode(0x7c97, Uint8Array.of(9,found,0))]));
          } else if (type === 0x7c14) {
            // A removal, already approved on the keypad.
            window.removed = [...p];
            if (slots[p[0]][0] === 1) {
              window.loaded = loaded.filter(name => !name.every((b, i) => b === p[1+i]));
              delete headers[p[0]];
            } else window.appLimit = (window.appLimit ?? 64) + 1;
            window.slots[p[0]] = [0, ""];
            // Accepted and done in one USB read, as a real adapter delivers them.
            stream.enqueue(Uint8Array.from([...encode(0x7c95, Uint8Array.of(0,0,0)), ...encode(0x7c97, Uint8Array.of(9,0,0))]));
          } else if (type === 0x7c10) {
            window.installed = [...p];
            // Accepted and ready in one USB read, as a real adapter delivers them.
            stream.enqueue(Uint8Array.from([...encode(0x7c90, Uint8Array.of(0,0,0)), ...encode(0x7c91, Uint8Array.of(3,0,0))]));
          } else if (type === 0x7c11) {
            if (window.failBlock === (p[0] | p[1] << 8)) {
              window.failedWrites++;
              stream.enqueue(encode(0x7c92, Uint8Array.of(6, p[0], p[1])));
              return;
            }
            installed.push(...p.slice(4, 4 + p[2]));
            const next = p[0] + p[1] * 256 + p[2];
            stream.enqueue(encode(0x7c92, Uint8Array.of(3, next & 255, next >> 8)));
          } else if (type === 0x7c12) {
            const raw = installed.slice(32,48);
            const name = String.fromCharCode(...raw).split("\0")[0];
            let slot = slots.findIndex(([kind, title]) => kind === 1 && title === name);
            if (slot < 0) {
              slot = slots.length;
              loaded.push(raw);
            }
            slots[slot] = [1, name];
            headers[slot] = installed.slice(0,64);
            stream.enqueue(encode(0x7c93, Uint8Array.of(7,0,0)));
          }
          return;
        }
        if (sent.length === 1) return stream.enqueue(Uint8Array.from(hello));
        if (sent.length !== 2) return;
        for (let i=0; i<128; i++) {
          stream.enqueue(Uint8Array.of(240,170,85));
          stream.enqueue(Uint8Array.of(2,0,9,i,1,0,0,0,0,0,0,128,10));
        }
      }})
    };
    Object.defineProperty(navigator,"serial",{configurable:true,value:Object.assign(new EventTarget(),{requestPort:async () => {window.picker=true; return port},getPorts:async()=>[port]})});
  })()`;
  await evaluate(fakeRadio);
  await evaluate('document.querySelector("#connect").click()');
  await retry(() => evaluate('document.body.classList.contains("live")'));
  await send("Page.enable");
  const {identifier} = await send("Page.addScriptToEvaluateOnNewDocument",{source:fakeRadio});
  await send("Page.reload");
  await delay(350);
  await retry(() => evaluate('document.body?.classList.contains("live") && !window.picker'));
  await send("Page.removeScriptToEvaluateOnNewDocument",{identifier});
  assert.equal(await evaluate('sent.length >= 2 && !window.installed'), true);
  await labShot("apps");
  await evaluate(`document.querySelector('.tabs a[href="#boot"]').click()`);
  await delay(120);
  await labShot("boot");
  await evaluate(`(async () => {
    const canvas = document.createElement('canvas');
    canvas.width=128; canvas.height=64;
    canvas.getContext("2d").fillRect(0,0,64,64);
    const file = new File([await new Promise(r=>canvas.toBlob(r))],"half.png",{type:"image/png"});
    const transfer = new DataTransfer();
    transfer.items.add(file);
    const input = document.querySelector("#art-file");
    input.files=transfer.files;
    input.dispatchEvent(new Event("change"));
  })()`);
  await retry(() => evaluate('document.querySelector("#art-status").textContent.includes("half.png")'));
  await evaluate('window.confirm=()=>true; document.querySelector("#art-write").click()');
  await retry(() => evaluate('document.querySelector("#art-status").textContent.includes("verified")'));
  assert.ok(await evaluate('artBytes.length===1024 && artBytes.every((b,i)=>b===(i%128<64?255:0))'));
  await evaluate('document.querySelector("#art-reset").click()');
  assert.equal(await evaluate('document.querySelector("#art-ink").textContent'),"4% ink");
  await evaluate('document.querySelector("#art-read").click()');
  await retry(() => evaluate('document.querySelector("#art-status").textContent.includes("loaded")'));
  assert.equal(await evaluate('document.querySelector("#art-ink").textContent'),"50% ink");
  await evaluate("delete window.confirm");
  await evaluate(`document.querySelector('.tabs a[href="#remote"]').click()`);
  const mirror = await evaluate(pixels);
  assert.equal(mirror.filter(x => x === 39).length, 256);
  assert.equal(await evaluate('document.querySelector("#controls").disabled'), false);
  await evaluate('document.querySelector("#log-read").click()');
  await retry(() => evaluate('document.querySelector("#log-table tbody").textContent.includes("145.52500")'));
  assert.equal(await evaluate('document.querySelector("#log-table tbody").rows.length'),2);
  // Remote keypad: every key goes to the radio as record 6, also from the keyboard.
  await evaluate('document.querySelector("#keypad [data-key=\'0\']").click()');
  await retry(() => evaluate('JSON.stringify(window.remote) === "[6,0]"'));
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", {key: "5"}))');
  await retry(() => evaluate('JSON.stringify(window.remote) === "[6,9]"'));
  await evaluate('window.keypadSent = sent.length');
  assert.deepEqual((await evaluate('sent[0]')).slice(0, 2), [0xab, 0xcd]);
  assert.deepEqual(await evaluate('sent[1]'), [85,170,5,0]);
  await retry(() => evaluate('document.querySelector("#slots").textContent === "0 of 64 installed"'));
  await evaluate(`document.querySelector('a[href="#create"]').click()`);
  assert.equal(await evaluate('document.body.classList.contains("live")'),true);
  assert.equal(await evaluate('sent.slice(window.keypadSent).some(b=>b.length===28)'),false);
  await evaluate(`document.querySelector('a[href="#remote"]').click()`);
  assert.deepEqual(await evaluate(pixels),mirror);
  await evaluate(`document.querySelector('a[href="#apps"]').click()`);
  // Install a site-hosted app: checked against the catalog, approved on the radio, streamed.

  assert.deepEqual(await evaluate('[...document.querySelectorAll("#catalog .app-author")].map(a => [a.textContent, a.href])'),
    catalog.map(app => ["@" + app.github, "https://github.com/" + app.github]));
  assert.equal(await evaluate('document.querySelectorAll("#catalog canvas").length'),catalog.filter(app=>app.screen).length);
  await evaluate('document.querySelector("#category").value="Audio"; document.querySelector("#category").onchange()');
  assert.equal(await evaluate('document.querySelectorAll("#catalog .entry").length'),catalog.filter(app=>app.category==="Audio").length);
  await evaluate('document.querySelector("#category").value=""; document.querySelector("#find-app").value="test two"; document.querySelector("#find-app").oninput()');
  assert.equal(await evaluate('document.querySelectorAll("#catalog .entry").length'),1);
  await evaluate('document.querySelector("#find-app").value=""; document.querySelector("#find-app").oninput()');
  for (const [index, app] of catalog.entries()) {
    await evaluate(`document.querySelectorAll("#catalog .entry")[${index}].querySelector("button").click()`);
    if (index === 0) {
      // Lab asks before installing; "Don't ask again" skips the question afterwards.
      await retry(() => evaluate('document.querySelector("#install-confirm").open'));
      await evaluate('window.failBlock = 128; window.failedWrites = 0; document.querySelector("#install-dont-ask").checked = true; document.querySelector("#install-confirm-ok").click()');
      await retry(() => evaluate('document.querySelector("#app-progress").textContent.includes("flash write failure at offset 128 of ")'));
      assert.equal(await evaluate("window.failedWrites"), 1);
      assert.equal(await evaluate("loaded.length"), 0);
      assert.equal(await evaluate("installed.length"), 64 + 128);
      // A new, explicitly requested install can succeed on the same connection.
      await evaluate('delete window.failBlock; document.querySelector("#catalog button").click()');
    } else if (!app.tested) {
      await retry(() => evaluate('document.querySelector("#install-confirm").open'));
      assert.ok(await evaluate('document.querySelector("#install-dont-ask").closest("label").hidden'));
      assert.match(await evaluate('document.querySelector("#install-warning").textContent'), /Experimental/);
      await evaluate('document.querySelector("#install-confirm-ok").click()');
    } else assert.equal(await evaluate('document.querySelector("#install-confirm").open'), false);
    await retry(() => evaluate(`document.querySelector("#app-progress").textContent.startsWith(${JSON.stringify(app.name + " installed")})`));
    const cwa = packages.get("/apps/"+app.file);
    assert.deepEqual(await evaluate("installed"), [...cwa]);
    assert.deepEqual(await evaluate(`[...document.querySelectorAll("#catalog .entry")[${index}].querySelectorAll("button")].map(b => b.textContent)`), ["Uninstall"]);
  }
  await labShot("installed");
  // Exercise an older, newer and invalid header on the same connection.
  for (const [i, version] of ["0.9.0", "9.9.9", null].entries()) {
    const header = Buffer.from(packages.get("/apps/"+catalog[i].file)).subarray(0,64);
    if (version) {
      header.fill(0,48,56);
      header.write(version,48);
      header.writeUInt32LE(crc32(header.subarray(0,60)),60);
    } else header[60] ^= 1;
    await evaluate(`headers[${i}] = ${JSON.stringify([...header])}`);
  }
  // A local package install rereads the inventory and its versions.
  const scout = Buffer.from(await pack("Channel Scout",compile("show 100"),base,await hash(base)));
  await loadLocal(scout);
  await evaluate('window.confirm = () => true; document.querySelector("#local-install").click()');
  await retry(() => evaluate('loaded.length === 4 && !document.querySelector("#local-install").disabled'));
  assert.equal(await evaluate("String.fromCharCode(...installed.slice(32,45))"),"Channel Scout");
  await evaluate('document.querySelector("#local-clear").click()');
  const actions = '[...document.querySelectorAll("#catalog .entry")].map(row => [...row.querySelectorAll("button")].map(b => b.textContent))';
  assert.deepEqual((await evaluate(actions)).slice(0,3), [["Uninstall","Update"],["Uninstall"],["Uninstall"]]);
  assert.match(await evaluate('document.querySelector("#catalog .entry").textContent'), /Installed 0.9.0 → /);
  await labShot("updates");
  await send("Emulation.setDeviceMetricsOverride", {width:360, height:800, deviceScaleFactor:1, mobile:true});
  assert.equal(await evaluate("document.documentElement.scrollWidth <= 360"), true);
  await labShot("updates-mobile");
  await send("Emulation.setDeviceMetricsOverride", {width:1280, height:880, deviceScaleFactor:1, mobile:false});
  await evaluate('document.querySelector("#catalog button.action").click()');
  await retry(() => evaluate('!document.querySelector("#catalog button.action") && !document.querySelector("#catalog .uninstall").disabled'));
  assert.deepEqual((await evaluate(actions))[0], ["Uninstall"]);
  await evaluate('window.confirm = () => false; document.querySelector("#catalog .uninstall").click()');
  assert.equal(await evaluate("window.removed"), undefined);
  await evaluate('window.confirm = () => true; document.querySelector("#catalog .uninstall").click()');
  await retry(() => evaluate('document.querySelector("#catalog button").textContent === "Install"'));
  assert.deepEqual((await evaluate("removed")).slice(0,17), [0, ...Buffer.from(catalog[0].name.padEnd(16,"\0"))]);
  await loadLocal(sample);
  assert.equal(await evaluate('document.querySelector("#local-run").disabled'), false);
  await evaluate('window.confirm = () => false; document.querySelector("#local-install").click()');
  assert.equal(await evaluate('loaded.length'),3);
  await evaluate('window.confirm = () => true; document.querySelector("#local-install").click()');
  await retry(() => evaluate('loaded.length === 4 && !document.querySelector("#local-install").disabled'));
  assert.deepEqual(await evaluate("installed"),[...sample]);
  await evaluate('document.querySelector("#local-clear").click()');
  assert.ok(await evaluate('document.querySelector("#local-install").disabled'));
  await evaluate('document.querySelector("#connect").click()');
  await retry(() => evaluate('!document.body.classList.contains("live") && !document.querySelector("#connect").disabled'));
  assert.equal(await evaluate('sessionStorage.getItem("clearwave.lab.cable")'), null);
  // A radio whose app area holds only another firmware's data reports no usable slots.
  await evaluate(fakeRadio);
  await evaluate(`window.appLimit = 0;
    window.slots = Array.from({length: 64}, (_, i) => i === 0 ? [2, "Fox Hunt"] : i === 1 ? [2, "Snake"] : [3, ""]);
    document.querySelector("#connect").click()`);
  await retry(() => evaluate('document.querySelector("#slots").textContent === "No free app space"'));
  await retry(() => evaluate('document.querySelector("#inventory-summary").textContent === "On this radio: 0 ClearWave, 2 from previous firmware, 62 unrecognized, 0 unreadable, 0 free"'));
  assert.match(await evaluate('document.querySelector("#leftover-text").textContent'), /^2 apps from the firmware this radio ran before and 62 slots of data ClearWave does not recognize take up app space/);
  assert.equal(await evaluate('document.querySelector("#leftover").hidden'), false);
  assert.equal(await evaluate('document.querySelector("#leftover-copy").hidden'), false);
  assert.match(await evaluate('document.querySelector("#titles .protected pre").textContent'), /slot  3  00 00/);
  assert.match(await evaluate('document.querySelector("#slots-note").textContent'), /previous firmware/);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#titles .entry")].map(e => e.textContent)'),
    ["Fox HuntPrevious firmware · slot 1Remove", "SnakePrevious firmware · slot 2Remove"]);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("#catalog button")].map(b => [b.textContent, b.disabled])'),
    catalog.map(() => ["No space", true]));
  // Remove a Fusion app: confirmed in the browser, then slot and name go to the radio.
  await evaluate('window.confirm = () => true; document.querySelector("#titles .entry button").click()');
  await retry(() => evaluate('document.querySelector("#app-progress").textContent === "Fox Hunt removed. Its slot is free for a new app."'));
  // Slot and title: 17 bytes, padded to an even length on the wire.
  assert.deepEqual((await evaluate("removed")).slice(0, 17), [0, ...Buffer.from("Fox Hunt".padEnd(16, "\0"))]);
  await retry(() => evaluate('document.querySelector("#slots").textContent === "0 of 1 installed"'));
  assert.equal(await evaluate('document.querySelectorAll("#titles .entry").length'), 1);
  assert.equal(await evaluate('document.querySelector("#catalog button").textContent'), "Install");
  // Free everything else with the dialog: one app and 62 unrecognized slots.
  assert.equal(await evaluate('document.querySelector("#leftover-delete").textContent'), "Free 63 slots");
  await evaluate('document.querySelector("#leftover-delete").click()');
  await retry(() => evaluate('document.querySelector("#leftover-status").textContent === "63 slots freed. You can now install apps into them."'));
  await retry(() => evaluate('document.querySelector("#slots").textContent === "0 of 64 installed"'));
  assert.equal(await evaluate('document.querySelectorAll("#titles .entry").length'), 0);
  await evaluate('document.querySelector("#connect").click()');
  await retry(() => evaluate('!document.body.classList.contains("live") && !document.querySelector("#connect").disabled'));
  // Lab hands a local package to the simulator once; it launches straight away.
  const handoff = Buffer.from(packages.get("/apps/"+catalog[1].file)).toString("base64");
  await evaluate(`localStorage.setItem("clearwave.sim.run", JSON.stringify({name:"Test Two", data:${JSON.stringify(handoff)}, at:Date.now()})); location.href="/"`);
  await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true"'));
  assert.match(await evaluate('document.querySelector("#sim-status").textContent'), /Test Two from your computer is running/);
  assert.equal(await evaluate('localStorage.getItem("clearwave.sim.run")'), null);
  testCatalog = false;
  if (process.env.CW_TEST_DEMOS && publishedApps.length) {
    await evaluate('location.href="/"');
    await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true" && document.querySelector("#demo-picker")?.value === ""'));
    // Capture the real simulator and LCD for social previews, without test controls.
    if (!preview) {
      await evaluate(`(() => {
        const style = document.createElement("style");
        style.id = "share-layout";
        style.textContent = [
          ".home .hero {position:fixed;inset:0 auto auto 0;width:1200px;height:630px;background:#fafbf8;padding:0 74px;display:grid;grid-template-columns:1fr 460px;gap:40px;align-items:center;z-index:1000}",
          ".hero-copy {display:block}.hero-copy .eyebrow{font-size:18px}.home .hero-copy h1{font-size:88px;margin:26px 0}",
          ".hero-copy .lede {font-size:29px;max-width:530px;line-height:1.4}",
          ".home .hero .hero-copy > :nth-child(n+4),.device-strip{display:none!important}",
          ".home .hero .device {height:710px;min-height:0;transform:scale(.81);margin:-40px 0;transform-origin:center}",
          ".home .hero .hero-copy:after{content:'OPEN SOURCE    /    EXPERIMENTAL BETA';display:block;white-space:pre;font:600 16px monospace;letter-spacing:1px;color:#245d50;margin-top:40px}"
        ].join(" ");
        document.head.append(style);
      })()`);
      const card = await send("Page.captureScreenshot", {format:"png",clip:{x:0,y:0,width:1200,height:630,scale:1}});
      await writeFile("target/clearwave-simulator/share.png", Buffer.from(card.data,"base64"));
      await evaluate('document.querySelector("#share-layout").remove()');
    }
    await labShot("home");
    assert.deepEqual(await evaluate('[...document.querySelector("#demo-picker").options].slice(1).map(o=>o.value).sort()'),
      publishedApps.map(app => app.id).sort());
    await evaluate(`(() => {
      const picker = document.querySelector(".hero #demo-picker");
      window.sameDocument = true;
      picker.value = ${JSON.stringify(publishedApps[0].id)};
      picker.dispatchEvent(new Event("change"));
      picker.form.requestSubmit();
    })()`);
    await retry(() => evaluate('document.querySelector("#profile")?.textContent.includes("slot 1")'));
    assert.equal(await evaluate('window.sameDocument && new URLSearchParams(location.search).get("demo")'), publishedApps[0].id);
  }
  await evaluate('location.href="/"');
  await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true"'));
  if (!preview) {
    if (process.env.CW_LAB_SHOTS) {
      await evaluate('location.href="docs.html"');
      await retry(() => evaluate('document.title.includes("Documentation")'));
      await labShot("guide");
      await evaluate('location.href="flasher.html"');
      await retry(() => evaluate('document.querySelector("#demo") !== null && document.readyState === "complete"'));
      await labShot("installer");
    }
    // A virtual stock radio: its own map, the stock caution, and a named refusal
    // for a stock version whose map has not been checked.
    await evaluate('location.href = "flasher.html?virtual=7.00.11"');
    await retry(() => evaluate('document.querySelector("#demo") !== null && document.readyState === "complete"'));
    await evaluate('document.querySelector("#demo").click()');
    await evaluate('document.querySelector("#read-backup").click()');
    for (let i = 0; i < 120 && await evaluate('document.querySelector("#download-backup").disabled'); i++) await delay(500);
    assert.match(await evaluate('document.querySelector("#backup-state").textContent'), /Found Quansheng stock 7\.00\.11/);
    assert.equal(await evaluate('document.querySelector("#fresh-note").hidden'), false);
    assert.equal(await evaluate('document.querySelector("#download-calibration").disabled'), false);
    // A stock version not seen before: accepted once its memory matches the stock map.
    await evaluate('location.href = "flasher.html?virtual=7.00.16"');
    await retry(() => evaluate('document.querySelector("#demo") !== null && document.readyState === "complete"'));
    await evaluate('document.querySelector("#demo").click()');
    await evaluate('document.querySelector("#read-backup").click()');
    for (let i = 0; i < 120 && await evaluate('document.querySelector("#download-backup").disabled'); i++) await delay(500);
    assert.match(await evaluate('document.querySelector("#backup-state").textContent'), /Found Quansheng stock 7\.00\.16\. Its memory matched/);
    await evaluate('location.href = "flasher.html?virtual=K5%20v2.1.27"');
    await retry(() => evaluate('document.querySelector("#demo") !== null && document.readyState === "complete"'));
    await evaluate('document.querySelector("#demo").click()');
    await evaluate('document.querySelector("#read-backup").click()');
    await retry(() => evaluate('document.querySelector("#backup-state").textContent.includes(\'"K5 v2.1.27"\')'));
    assert.equal(await evaluate('document.querySelector("#older").open && document.querySelector("#fresh-note").hidden'), true);
    assert.equal(await evaluate('document.querySelector("#download-backup").disabled'), true);
    // The updater, end to end against the virtual radio.
    await evaluate('location.href = "flasher.html"');
    await retry(() => evaluate('document.querySelector("#demo") !== null && document.readyState === "complete"'));
    await send("Browser.setDownloadBehavior", {behavior: "deny"});
    await evaluate('document.querySelector("#demo").click()');
    // The backup is required: read it, and Continue stays off until it is downloaded.
    assert.equal(await evaluate('document.querySelector("#backup-next").disabled'), true);
    await evaluate('document.querySelector("#read-backup").click()');
    // A full logical backup at cable speed takes longer than retry()'s 15 s.
    for (let i = 0; i < 120 && await evaluate('document.querySelector("#download-backup").disabled'); i++) await delay(500);
    assert.equal(await evaluate('document.querySelector("#download-backup").disabled'), false, "virtual backup did not finish");
    assert.equal(await evaluate('document.querySelector("#backup-next").disabled'), true);
    await evaluate(`(() => {
      const byId = id => document.getElementById(id);
      const original = URL.createObjectURL.bind(URL);
      window.saved = [];
      URL.createObjectURL = blob => { saved.push(blob); return original(blob); };
      window.selectPair = (bad) => {
        const input = byId("verify-files"), dt = new DataTransfer();
        dt.items.add(new File([saved[0]], "backup.json"));
        dt.items.add(new File([bad ? new Uint8Array(512) : saved[1]], "calibration.dat"));
        input.files = dt.files;
        input.dispatchEvent(new Event("change"));
      };
      byId("download-backup").click();
    })()`);
    await retry(() => evaluate('saved.length === 1'));
    await evaluate('document.querySelector("#download-calibration").click(); selectPair(true)');
    await retry(() => evaluate('document.querySelector("#backup-state").textContent.includes("do not match")'));
    assert.equal(await evaluate('document.querySelector("#backup-next").disabled'), true);
    await evaluate('selectPair(false)');
    await retry(() => evaluate('!document.querySelector("#backup-next").disabled'));
    await evaluate('document.querySelector("#backup-next").click()');
    await retry(() => evaluate('!document.querySelector("#firmware-next").disabled'));
    assert.equal(await evaluate('document.querySelector("#version-pick")'), null);
    assert.equal(await evaluate('document.querySelector("input[value=rx]").checked'), true);
    // Choose the transmit build: it adds its own acknowledgement.
    await evaluate('document.querySelector("input[name=build][value=tx]").click()');
    await retry(() => evaluate('document.querySelector("#firmware-detail").textContent.includes("Transmit") && !document.querySelector("#firmware-next").disabled'));
    await evaluate('document.querySelector("#firmware-next").click()');
    assert.equal(await evaluate('document.querySelector("#tx-warnings").hidden'), false);
    await labShot("review");
    assert.equal(await evaluate('document.querySelector("#check-count").textContent'),"0 of 4");
    // Every warning must be accepted before Install unlocks.
    for (const id of ["ack-radio", "ack-brick", "ack-tx"]) {
      await evaluate(`document.querySelector("#${id}").click()`);
      assert.equal(await evaluate('document.querySelector("#install").disabled'), true);
    }
    await evaluate('document.querySelector("#confirm").click(); document.querySelector("#install").click()');
    const { pages } = JSON.parse(await readFile("simulator/web/firmware/release.json", "utf8")).transmit;
    // A full virtual transfer acknowledges every page: allow up to two minutes.
    const done = `document.querySelector("#done-open").textContent.includes("${pages} pages")`;
    for (let i = 0; i < 240 && !await evaluate(done); i++) await delay(500);
    assert.equal(await evaluate(done), true, "virtual install did not verify every page");
  }
  if (legacy) {
    await evaluate('location.href = "legacy.html"');
    await retry(() => evaluate('window.clearwaveFlasher?.step === "connect"'));
    const install = await evaluate(`(async () => {
      const $ = (id) => document.getElementById(id);
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const until = async (check) => { for (let i = 0; i < 300 && !check(); i++) await wait(100); };
      $("demo").click();
      await until(() => !$("download-backup").disabled);
      window.clearwaveFlasher.backupSaved = true;
      $("backup-next").disabled = false;
      $("backup-next").click();
      await until(() => !$("firmware-next").disabled);
      $("firmware-next").click();
      $("logo-next").click();
      const locked = $("install").disabled;
      $("confirm").click();
      $("install").click();
      await until(() => window.clearwaveFlasher.step === "done" || !$("problem").hidden);
      const { sim, firmware } = window.clearwaveFlasher;
      return {
        locked,
        step: window.clearwaveFlasher.step,
        pages: sim.pagesWritten,
        image: firmware.image.every((b, i) => sim.app[i] === b),
        logo: new TextDecoder().decode(sim.eeprom.subarray(0xc000, 0xc008)),
        logoWritesInRange: sim.writes.every((o) => o >= 0xc000 && o + 16 <= 0xc410),
        calibration: sim.eeprom.subarray(0xb000, 0xb200).every((b, i) => b === sim.calibrationAtStart[i]),
      };
    })()`, 60000);
    assert.deepEqual(install, {
      locked: true, step: "done", pages: 414, image: true, logo: "F4HWNLGO", logoWritesInRange: true, calibration: true,
    });
    await evaluate('location.href = "/"');
    await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true"'));
  }

  if (!preview && !legacy) {
    await evaluate('location.href="/"');
    await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true"'));
  }
  await send("Emulation.setDeviceMetricsOverride", {
    width: 360, height: 800, deviceScaleFactor: 1, mobile: true,
  });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= 360'), true);
  assert.ok(Math.abs(await evaluate('lcd.width / lcd.height') - 1.6) < 0.02);

  await evaluate('document.querySelector("header nav a[href=\'/lab\']").click()');
  await retry(() => evaluate('document.querySelector("#connect")?.disabled === false'));
  for (const id of ["remote","apps","create","boot","firmware"]) {
    await evaluate(`document.querySelector('.tabs a[href="#${id}"]').click()`);
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 360'), true, "Lab overflow on "+id);
    await labShot("mobile-"+id);
  }
  assert.equal(await evaluate('document.querySelector("#library")'),null);
  await evaluate('location.href="/"');
  await retry(() => evaluate('document.querySelector("#sim-status")?.dataset.ready === "true"'));
  await labShot("phone-home");
  await evaluate('location.href = "docs.html"');
  await retry(() => evaluate('document.querySelector(".toc a") !== null'));
  assert.equal(
    await evaluate('document.documentElement.scrollWidth <= 360'),
    true,
    "The documentation page must not overflow a phone viewport",
  );
  assert.equal(await evaluate('document.title.includes("Documentation")'), true);
  assert.deepEqual(await evaluate('[...document.querySelectorAll("header nav a")].map((a) => a.textContent)'),
    navigation);
  await labShot("phone-docs");
  for (const chapter of await evaluate('[...document.querySelectorAll(".toc a")].map(link => link.hash)')) {
    await evaluate(`location.hash = ${JSON.stringify(chapter)}`);
    await retry(() => evaluate(`!document.querySelector("${chapter}").hidden`));
    assert.ok(await evaluate("document.documentElement.scrollWidth <= 360"), "Guide overflow on "+chapter);
    await labShot(chapter.slice(1));
  }
  await evaluate(`(() => {
    const search = document.querySelector("#search");
    search.value = "saved memory number";
    search.dispatchEvent(new Event("input"));
    document.querySelector('.toc a[href="#doc-start"]').click();
  })()`);
  await retry(() => evaluate('document.querySelector("[data-hit]")?.getBoundingClientRect().height > 0'));
  if (preview) {
    console.log("Chromium verified Lab, virtual serial, the simulator, private app testing, phone layout, documentation and absence of an unreviewed installer.");
  } else {
    await evaluate('location.href = "flasher.html"');
    await retry(() => evaluate('document.querySelector("#demo") !== null && document.readyState === "complete"'));
    assert.equal(await evaluate('document.documentElement.scrollWidth <= 360'), true, "The installer must fit a phone");
    assert.deepEqual(await evaluate('[...document.querySelectorAll("header nav a")].map((a) => a.textContent)'),
      navigation);
    console.log("Chromium verified the shared 128×64 radio and controls snapshots at the 1.6 : 1 screen shape, keypad, keyboard, RF sliders, scanning, apps, reset, six shortcuts, generated documentation, the installer against a virtual radio, and mobile layout.");
  }
} finally {
  socket?.close();
  if (browser.exitCode === null) {
    browser.kill();
    await once(browser, "exit");
  }
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
