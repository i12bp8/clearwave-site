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
text 2 2 Channel Scout
number 2 15 A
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
text 2 2 FM sweep / 10 Hz
number 2 16 A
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
  const ops = ["", "set","add","jump","=","<",">","key","home","tune","rssi","sound","clear","text","number","bar","show"];
  let yields = false;
  for (const [i, [n, parts]] of lines.entries()) {
    const [cmd,a,b,c,d] = parts;
    const op = ops.indexOf(cmd === "if" ? b : cmd);
    const count = [0,3,3,2,5,5,5,3,2,2,2,2,1,4,4,4,2][op];
    if (!count || (op >= 4 && op <= 6 && cmd !== "if")) fail(n, "Unknown command");
    if (op === 13 ? parts.length < 4 : parts.length !== count) fail(n, "Check the arguments");
    const number = (v,min,max) => {
      if (!/^-?\d+$/.test(v) || +v < min || +v > max) fail(n,`Use a whole number from ${min} to ${max}`);
      return +v;
    };
    const line = out.subarray(i*32,i*32+32);
    line[0] = op;
    if ([1,2,4,5,6,8,9,10,14,15].includes(op)) {
      const reg = op >= 14 ? c : a;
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
    if (op >= 13 && op <= 15) {
      line[2] = number(a,0,127);
      line[3] = number(b,0,63);
    }
    if (op === 13) {
      const text = parts.slice(3).join(" ");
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
export async function pack(name,program,base,digest) {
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

export function validPackage(bytes, title) {
  if (bytes.length < 65 || bytes.length > 8156) return false;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32 = offset => view.getUint32(offset,true);
  const code = u32(8), assets = view.getUint16(16,true);
  const name = new TextDecoder().decode(bytes.subarray(32,48)).split("\0")[0];
  return u32(0) === 0x31415743 && u32(4) === 0x00010001 && name === title &&
    code > 0 && code <= 4092 && assets <= 4000 && bytes.length === 64 + code + assets &&
    u32(24) < code && !(u32(24) & 1) && u32(28) === 0x20000000 &&
    crc(bytes.subarray(0,60)) === u32(60) && crc(bytes.subarray(64,64+assets)) === u32(20) &&
    crc(bytes.subarray(64+assets)) === u32(12);
}
