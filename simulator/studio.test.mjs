// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { compile, examples, pack } from "./web/lab/studio.mjs";

for (const source of Object.values(examples)) assert.ok(compile(source).length <= 4000);
for (const invalid of ["jump missing\nshow 1","tune 1\nshow 20","set I 0\nshow 20","text 0 70 Hi\nshow 30",
  "show 100\n".repeat(126), "loop:\njump loop"]) assert.throws(() => compile(invalid));
const base = await readFile("simulator/web/apps/script.cwa");
const {sha256} = JSON.parse(await readFile("simulator/web/apps/runtime.json","utf8"));
const name = "Channel Scout", program = compile(examples[name]);
const data = await pack(name,program,base,sha256);
assert.deepEqual(data.slice(64,64+program.length), program);
assert.deepEqual([...data.slice(64+program.length)], [...base.slice(64)]);
await assert.rejects(pack(name,program,base,"bad"));
await writeFile("target/scout.cwa",data);
console.log("Studio compiler, package layout and runtime digest passed.");
