// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { previewOnly, morseCode, readMorse, compile, examples, pack, installedVersion, newerVersion } from "./web/lab/studio.mjs";

for (const source of Object.values(examples)) assert.ok(compile(source).length <= 4000);
for (const invalid of ["jump missing\nshow 1","tune 1\nshow 20","set I 0\nshow 20","text 0 70 Hi\nshow 30",
  "box 127 1 2 8\nshow 50","plot 49 A\nshow 50","morse @\nshow 50","if A clear 0 loop\nshow 50",
  "show 100\n".repeat(126), "loop:\njump loop"]) assert.throws(() => compile(invalid));
const base = await readFile("simulator/web/apps/runtime.dat");
const {sha256} = JSON.parse(await readFile("simulator/web/apps/runtime.json","utf8"));
const name = "Channel Scout", program = compile(examples[name]);
const data = await pack(name,program,base,sha256);
assert.deepEqual(data.slice(64,64+program.length), program);
assert.deepEqual([...data.slice(64+program.length)], [...base.slice(64)]);
await assert.rejects(pack(name,program,base,"bad"));
assert.equal(morseCode("CQ 5"), "-.-. --.- / .....");
assert.equal(readMorse(morseCode("TEST 123 ABC")), "TEST 123 ABC");
assert.equal(previewOnly(compile(examples["Signal Trail"])),false);
for (const key of ["Morse preview","Chat preview"]) {
  const mock = compile(examples[key]);
  assert.ok(previewOnly(mock));
  await assert.rejects(pack("Mock",mock,base,sha256), /browser only/);
}
const title = data.slice(32, 48);
assert.equal(installedVersion(data, title), base.subarray(48, 56).toString().replace(/\0+$/, ""));
assert.equal(installedVersion(data, new Uint8Array(16)), null);
const corrupt = data.slice();
corrupt[48] ^= 1;
assert.equal(installedVersion(corrupt, title), null);
assert.equal(installedVersion(data.subarray(0,63), title), null);
for (const [available, installed, expected] of [
  ["1.0.0", "1.0.0", false], ["1.2.0", "1.10.0", false], ["1.10.0", "1.9.9", true],
  ["1.0.1", "1.0.0", true], ["2.0.0", "1.9.9", true], ["1.0.0", "1.0.0-rc", true],
  ["1.0.0-rc", "1.0.0", false], ["1.0.0+1", "1.0.0+2", false],
  ["1.0.0", "unknown", false], ["1.0.0", null, false], ["bad", "1.0.0", false],
]) assert.equal(newerVersion(available, installed), expected, available + " vs " + installed);
await writeFile("target/scout.cwa",data);
console.log("Studio compiler, package layout and runtime digest passed.");
