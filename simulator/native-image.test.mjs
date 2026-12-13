// SPDX-License-Identifier: Apache-2.0
// In-memory only. No serial transport or external devices.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { prepare } from "./web/flasher/firmware.mjs";
import { Radio } from "./web/flasher/radio.mjs";
import { SimRadio } from "./web/flasher/sim-radio.mjs";

const release = JSON.parse(await readFile("simulator/web/firmware/release.json","utf8"));
for (const entry of [release, release.transmit]) {
  if (!entry) continue;
  const bytes = await readFile("target/" + entry.file).catch(error => {
    if (error.code === "ENOENT" && entry === release.transmit) return null;
    throw error;
  });
  if (!bytes) continue;
  const raw = new Uint8Array(bytes);
  const { image, assets, sha256 } = await prepare(raw);
  if (entry === release.transmit && sha256 !== entry.sha256) continue;
  assert.equal(sha256,entry.sha256);
  assert.equal(assets, null);
  assert.deepEqual(image, raw);
  const sim = new SimRadio({ mode: "bootloader" });
  const before = sim.eeprom.slice();
  const radio = new Radio(sim);
  try {
    const { version } = await radio.waitForBootloader(2000);
    const { pages } = await radio.program(image, version);
    assert.equal(pages, Math.ceil(image.length / 256));
    assert.equal(sim.pagesWritten, pages);
    assert.deepEqual(sim.app.slice(0, image.length), image);
    assert.ok(sim.app.subarray(pages * 256).every(byte => byte === 255));
    assert.deepEqual(sim.eeprom, before);
    assert.deepEqual(sim.writes, []);
    console.log("Virtual bootloader", version, pages, "pages verified", sha256);
  } finally {
    radio.close();
    sim.stop();
  }
}
