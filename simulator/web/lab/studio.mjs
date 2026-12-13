// SPDX-License-Identifier: Apache-2.0
// Compile locally. Programs become data for a fixed receiver app, never JS.
export const examples = {
  "Channel Scout": `home A
loop:
tune A
show 50
key UP higher
key DOWN lower
rssi B
clear
tiny 2 2 CHANNEL SCOUT
box 2 10 124 1
mhz 2 15 A
tiny 69 17 MHZ
bar 2 30 B
text 2 48 UP/DOWN   12.5 kHz
show 100
key UP higher
key DOWN lower
jump loop
higher:
add A 1250
jump loop
lower:
add A -1250
jump loop`,
  "FM Sweep": `start:
set A 14500000
next:
tune A
show 100
listen:
rssi B
clear
text 2 2 FM sweep
mhz 2 16 A
tiny 69 18 MHZ
bar 0 32 B
text 2 48 M to skip
show 100
key M skip
if B > 130 listen
skip:
add A 1250
if A < 14600000 next
jump start`,
  "Signal Alert": `home A
tune A
read:
rssi B
clear
text 2 2 Signal watch
number 2 16 B
bar 0 30 B
if B > 150 found
sound 0
text 2 48 Quiet
jump wait
found:
sound 1
text 2 48 Signal detected
wait:
show 100
jump read`,
  "Signal Trail": `home A
tune A
loop:
rssi B
clear
tiny 3 2 SIGNAL TRAIL
mhz 3 13 A
tiny 70 15 MHZ
box 0 25 128 1
plot 30 B
box 0 47 128 1
tiny 3 54 LEVEL
number 32 52 B
show 100
jump loop`,
  "Morse preview": `# Browser only. Press M to test.
loop:
clear
text 4 5 Morse practice
tiny 4 24 M  SEND CQ
tiny 4 40 PREVIEW ONLY
show 100
key M send
jump loop
send:
morse CQ DE CW
show 100
jump loop`,
  "Chat preview": `# Browser only. Two preset messages.
loop:
clear
text 3 4 Trail chat
box 2 16 124 1
text 3 25 Up   At the lake
text 3 39 Down On my way
tiny 3 56 PREVIEW ONLY
show 100
key UP lake
key DOWN reply
jump loop
lake:
message At the lake
show 100
jump loop
reply:
message On my way
show 100
jump loop`,
  "Blank": "loop:\nclear\ntext 6 20 Hello radio\nshow 100\njump loop"
};

export function compile(source) {
  const labels = new Map(), lines = [];
  const fail = (n, why) => { throw Error(`Line ${n} · ${why}`); };
  for (const [i, raw] of source.split("\n").entries()) {
    const s = raw.trim();
    if (!s || s.startsWith("#")) continue;
    if (/^[a-z]\w*:$/i.test(s)) {
      const name = s.slice(0,-1);
      if (labels.has(name)) fail(i+1, "Duplicate label");
      labels.set(name, lines.length);
    } else lines.push([i+1, s.split(/\s+/)]);
  }
  if (!lines.length || lines.length > 125) throw Error("Use 1 to 125 instructions.");
  const out = new Uint8Array(32 * lines.length);
  const ops = ["", "set","add","jump","=","<",">","key","home","tune","rssi","sound","clear","text","number","bar","show","box","tiny","mhz","plot","morse","message"];
  let yields = false;
  for (const [i, [n, parts]] of lines.entries()) {
    const [cmd,a,b,c,d] = parts;
    const op = ops.indexOf(cmd === "if" ? b : cmd);
    const count = [0,3,3,2,5,5,5,3,2,2,2,2,1,4,4,4,2,5,4,4,3,2,2][op];
    if (!count || ((op >= 4 && op <= 6) !== (cmd === "if"))) fail(n, "Unknown command");
    if ([13,18,21,22].includes(op) ? parts.length < count : parts.length !== count) fail(n, "Check the arguments");
    const number = (v,min,max) => {
      if (!/^-?\d+$/.test(v) || +v < min || +v > max) fail(n,`Use a whole number from ${min} to ${max}`);
      return +v;
    };
    const line = out.subarray(i*32,i*32+32);
    line[0] = op;
    if ([1,2,4,5,6,8,9,10,14,15,19,20].includes(op)) {
      const reg = op === 20 ? b : op >= 14 ? c : a;
      if (!/^[A-H]$/.test(reg)) fail(n,"Use a variable A to H");
      line[1] = reg.charCodeAt(0)-65;
    }
    if (op >= 3 && op <= 7) {
      const label = op === 3 ? a : op === 7 ? b : d;
      if (!(labels.get(label) < lines.length)) fail(n,"Unknown label " + label);
      line[2] = labels.get(label);
    }
    if (op === 7) {
      const key = ["M","UP","DOWN","*"].indexOf(a);
      if (key < 0) fail(n,"Use M, UP, DOWN or *");
      line[3] = key + 1;
    }
    if ([13,14,15,17,18,19].includes(op)) {
      line[2] = number(a,0,127);
      line[3] = number(b,0,63);
    }
    if (op === 17) {
      line[4] = number(c,1,128-line[2]);
      line[5] = number(d,1,64-line[3]);
    }
    if (op === 20) line[3] = number(a,0,48);
    if ([13,18,21,22].includes(op)) {
      const text = parts.slice(op >= 21 ? 1 : 3).join(" ");
      if (op === 21 && !/^[a-z0-9 ]+$/i.test(text)) fail(n,"Use letters, digits or spaces for Morse");
      if (!/^[ -~]{1,24}$/.test(text)) fail(n,"Use up to 24 ASCII characters");
      line[4] = text.length;
      line.set(new TextEncoder().encode(text),8);
    }
    const value = v => new DataView(line.buffer,line.byteOffset).setUint32(4,v,true);
    if (op <= 2) value(number(b,op === 2 ? -2147483648 : 0,4294967295));
    if (op >= 4 && op <= 6) value(number(c,0,4294967295));
    if (op === 11) value(number(a,0,1));
    if (op === 16) { yields = true; value(number(a,20,2000)); }
  }
  if (!yields) throw Error("Use show to draw a frame and let the keypad respond.");
  return out;
}

function crc(bytes) {
  let n = -1;
  for (const b of bytes) {
    n ^= b;
    for (let i=0;i<8;i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  }
  return ~n >>> 0;
}
export async function hash(bytes) {
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256",bytes))].map(v=>v.toString(16).padStart(2,"0")).join("");
}
// Preview events have no radio implementation. Keep the export check here
// as well as in the UI so a saved prototype cannot become a radio app.
export function previewOnly(program) {
  return program.some((v,i) => i % 32 === 0 && (v === 21 || v === 22));
}
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
const symbols = ".- -... -.-. -.. . ..-. --. .... .. .--- -.- .-.. -- -. --- .--. --.- .-. ... - ..- ...- .-- -..- -.-- --.. ----- .---- ..--- ...-- ....- ..... -.... --... ---.. ----.".split(" ");
export function morseCode(text) {
  return text.toUpperCase().split(" ").map(word => [...word].map(c => symbols[alphabet.indexOf(c)]).join(" ")).join(" / ");
}
export function readMorse(code) {
  return code.split(" / ").map(word => word.split(" ").map(s => alphabet[symbols.indexOf(s)] ?? "?").join("")).join(" ");
}
export async function pack(name,program,base,digest) {
  if (previewOnly(program)) throw Error("Morse and chat prototypes run in the browser only. Use Save source to keep this project.");
  if (!/^[A-Za-z][A-Za-z0-9 -]{0,15}$/.test(name)) throw Error("Choose a name of up to 16 letters, numbers, spaces or hyphens.");
  if (await hash(base) !== digest || program.length > 4000 || !program.length || program.length % 32)
    throw Error("Check the app runtime and program size.");
  const data = new Uint8Array(base.length + program.length);
  data.set(base.subarray(0,64));
  data.set(program,64);
  data.set(base.subarray(64),64+program.length);
  data.fill(0,32,48);
  data.set(new TextEncoder().encode(name),32);
  const view = new DataView(data.buffer);
  view.setUint16(16,program.length,true);
  view.setUint32(20,crc(program),true);
  view.setUint32(60,crc(data.subarray(0,60)),true);
  return data;
}

// Classic apps: levels 1-5, at most 4092 bytes of code. Big apps (flag 1,
// level 4+) store code and assets in one slot around the settings store and
// declare a RAM image of at most 9 KiB.
export function validPackage(bytes, title) {
  if (bytes.length < 65 || bytes.length > 64 + 8096) return false;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32 = offset => view.getUint32(offset,true);
  const code = u32(8), assets = view.getUint16(16,true);
  const level = view.getUint16(6,true), flags = view.getUint16(18,true), ram = u32(56);
  const fits = flags === 1
    ? level >= 4 && code + assets + 3 <= 8096 && ram >= code && ram <= 0x2400
    : flags === 0 && ram === 0 && code <= 4092;
  const name = new TextDecoder().decode(bytes.subarray(32,48)).split("\0")[0];
  return u32(0) === 0x31415743 && view.getUint16(4,true) === 1 && level >= 1 && level <= 5 && fits && name === title &&
    /^[ -~]{1,16}$/.test(name) && bytes.subarray(32+name.length,48).every(v=>v===0) &&
    code > 0 && assets <= 4000 && bytes.length === 64 + code + assets &&
    u32(24) < code && !(u32(24) & 1) && u32(28) === 0x20000000 &&
    crc(bytes.subarray(0,60)) === u32(60) && crc(bytes.subarray(64,64+assets)) === u32(20) &&
    crc(bytes.subarray(64+assets)) === u32(12);
}

// A slot read includes the first 128 bytes. Only the 64-byte CWA1 header
// belongs to the version check. Match the exact slot title and header CRC.
export function installedVersion(header, title) {
  if (header.length < 64 || title.length !== 16) return null;
  const view = new DataView(header.buffer, header.byteOffset, 64);
  if (view.getUint32(0, true) !== 0x31415743 || view.getUint16(4, true) !== 1 ||
      !title.every((byte, i) => byte === header[32 + i]) ||
      crc(header.subarray(0, 60)) !== view.getUint32(60, true)) return null;
  const version = String.fromCharCode(...header.subarray(48, 56)).replace(/\0+$/, "");
  return parseVersion(version) ? version : null;
}

// Cargo uses SemVer. Build metadata never changes precedence.
function parseVersion(value) {
  if (typeof value !== "string" || value.length > 8) return null;
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(value);
  if (!match) return null;
  const pre = match[4]?.split(".") ?? [];
  if (pre.some(id => /^0\d+$/.test(id))) return null;
  return { core: match.slice(1, 4).map(Number), pre };
}

export function newerVersion(available, installed) {
  const a = parseVersion(available), b = parseVersion(installed);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a.core[i] !== b.core[i]) return a.core[i] > b.core[i];
  }
  if (!a.pre.length || !b.pre.length) return !a.pre.length && b.pre.length > 0;
  for (let i = 0; i < Math.min(a.pre.length, b.pre.length); i++) {
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx !== ny) return ny;
    return nx ? Number(x) > Number(y) : x > y;
  }
  return a.pre.length > b.pre.length;
}
