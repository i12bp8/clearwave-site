// SPDX-License-Identifier: Apache-2.0
// ST7565 pages contain one byte per column, top pixel in bit zero.
export function bitmap(gray, threshold, dither, invert) {
  const values = Float32Array.from(gray);
  const bytes = new Uint8Array(1024);
  for (let i=0; i<8192; i++) {
    const x = i % 128;
    const dark = values[i] < threshold;
    if (dark !== invert) bytes[(i >> 10)*128+x] |= 1 << ((i >> 7) & 7);
    if (!dither) continue;
    const e = (values[i] - (dark ? 0 : 255))/16;
    if (x < 127) values[i+1] += 7*e;
    if (i >= 8064) continue;
    if (x) values[i+127] += 3*e;
    values[i+128] += 5*e;
    if (x < 127) values[i+129] += e;
  }
  return bytes;
}

export function checksum(bytes) {
  let crc = -1;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit=0; bit<8; bit++) crc = (crc>>>1) ^ ((crc&1) ? 0xedb88320 : 0);
  }
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, ~crc, true);
  return out;
}

export async function readArt(ask) {
  const bytes = new Uint8Array(1024);
  for (let page=0; page<8; page++) {
    const result = await ask(0x7c1e, Uint8Array.of(page));
    if (result.length !== 130 || result[0] || result[1] !== page)
      throw Error("Cannot read the image. Finish setup and return to the home screen.");
    bytes.set(result.subarray(2), page*128);
  }
  return bytes;
}

export async function writeArt(ask, bytes, say) {
  if (bytes.length !== 1024) throw Error("Invalid bitmap size.");
  const crc = checksum(bytes);
  if ((await ask(0x7c1b, crc))[0]) throw Error("Unlock the radio and return to the home screen.");
  for (let p=0; p<8; p++) {
    const reply = await ask(0x7c1c, Uint8Array.of(p, ...bytes.slice(p*128, p*128+128)));
    if (reply[0] || reply[1] !== p) throw Error("Transfer stopped before saving. Check the radio.");
  }
  say("Press M on the radio within 20 seconds to save. EXIT cancels.");
  const until = Date.now()+21000;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 300));
    const [code] = await ask(0x7c1d, crc);
    if (code === 2) continue;
    if (code === 1) throw Error("Cancelled or timed out. No image was saved.");
    if (code !== 0) throw Error("The radio could not save the image. Read it back before trying again.");
    say("Checking the saved image…");
    const saved = await readArt(ask);
    if (!saved.every((b,i) => b === bytes[i])) throw Error("The saved image differs from the preview.");
    return;
  }
  throw Error("Confirmation timed out. Check the image on the radio.");
}

const lit = (bytes,x,y) => Boolean(bytes[(y>>3)*128+x] & (1<<(y&7)));
function download(blob, extension) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "clearwave-boot."+extension;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export function bootStudio(paint, transfer) {
  const el = key => document.getElementById("art-"+key);
  const say = message => { el("status").textContent = message; };
  const display = el("screen");
  const source = document.createElement("canvas");
  source.width = 128;
  source.height = 64;
  const ctx = source.getContext("2d", {willReadFrequently:true});
  let image, raw, bytes, generation=0, busy=false, live=false;
  function paintPreview() {
    paint(display, (x,y) => lit(bytes,x,y));
  }
  function draw() {
    ctx.fillStyle = "white";
    ctx.fillRect(0,0,128,64);
    if (image) {
      const mode = el("fit").value;
      const scale = (mode === "fill" ? Math.max : Math.min)(128/image.width,64/image.height);
      const w = mode === "exact" ? 128 : image.width*scale;
      const h = mode === "exact" ? 64 : image.height*scale;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image,(128-w)/2,(64-h)/2,w,h);
    } else if (!raw) {
      ctx.fillStyle = "black";
      ctx.textAlign = "center";
      ctx.font = "bold 22px sans-serif";
      ctx.fillText(el("call").value.trim() || "ClearWave",64,40,120);
      for (let x=0; x<13; x++) {
        const height = [1,3,7,4,10,5,14,6,9,3,7,3,1][x];
        ctx.fillRect(45+x*3,12-(height>>1),2,height);
      }
      ctx.fillRect(32,51,64,1);
    }
    const rgba = ctx.getImageData(0,0,128,64).data;
    let middle = 0;
    const gray = Uint8Array.from({length:8192}, (_,i) => {
      if (raw) return lit(raw,i%128,i>>7) ? 0 : 255;
      const j = i*4, l = (54*rgba[j]+183*rgba[j+1]+19*rgba[j+2])>>8;
      if (l > 25 && l < 230) middle++;
      return l;
    });
    const mode = el("mode").value;
    el("value").value = el("threshold").value;
    bytes = bitmap(gray, Number(el("threshold").value), mode === "dots" || (mode === "auto" && middle>1500), el("invert").checked);
    el("ink").textContent = Math.round(bytes.reduce((n,b) => n+b.toString(2).replaceAll("0","").length,0)/81.92)+"% ink";
    el("fit").disabled = !image;
    paintPreview();
  }
  function replace(nextImage, nextRaw) {
    generation++;
    image?.close();
    image = nextImage;
    raw = nextRaw;
    el("threshold").value = 128;
    el("mode").value = "auto";
    el("fit").value = "fit";
    el("invert").checked = false;
    el("file").value = "";
    if (image || raw) el("call").value = "";
    draw();
  }
  el("call").oninput = () => { if (image || raw) replace(); else { generation++; draw(); } };
  for (const key of ["threshold","mode","fit","invert"]) el(key).oninput = draw;
  el("reset").onclick = () => { // Unpacked firmware/native/src/logo.rs in display page order.
    const factory = Uint8Array.from(atob("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgMDA4GDgwIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAgMDAwOBgYGDgwMCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgOB4HgcDAQAAAAABAwcOHHjgwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABgYGBgYHAwMBAQAAAAAAAAAAAQMHDjxw4IAAAAAAAAAAAAAAAIDgeB4HAQAAAAAAAAAAAAAAAAAAAAADBw4cODBwYGBgcDAwOBgcDA4GBgYGAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAwcOHDhwYHAwOBwOBwEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD5BQUEiAD9AADhUVFgAIFRUVHgAfAgEBAA/QDhAPwAgVFRUeAAMMEAwDAA4VFRYAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=="), c => c.charCodeAt(0));
    replace(null, factory);
    say("Factory logo preview. Upload to restore it on the radio."); };
  el("file").onchange = async event => {
    const file = event.target.files[0];
    if (!file) return;
    const ticket = ++generation;
    busy = true;
    update();
    try {
      if (file.size > 12*1024*1024) throw Error("Choose a picture smaller than 12 MB.");
      if (/\.bin$/i.test(file.name)) {
        if (file.size !== 1024) throw Error("Choose a 1,024-byte radio bitmap.");
        const data = new Uint8Array(await file.arrayBuffer());
        if (ticket !== generation) return;
        replace(null, data);
      } else {
        if (!["image/png","image/jpeg","image/webp"].includes(file.type)) throw Error("Use a PNG, JPEG or WebP image.");
        const picture = await createImageBitmap(file);
        if (ticket !== generation) return picture.close();
        replace(picture);
      }
      say(file.name+" · Converted locally. Check the preview before uploading.");
    } catch (error) {
      if (ticket === generation) { el("file").value = ""; say(error.message); }
    } finally { busy = false; update(); }
  };
  el("bin").onclick = () => download(new Blob([bytes]), "bin");
  el("png").onclick = () => {
    const frame = ctx.createImageData(128,64);
    for (let i=0; i<8192; i++) {
      const value = lit(bytes,i%128,i>>7) ? 0 : 255;
      frame.data.set([value,value,value,255], i*4);
    }
    ctx.putImageData(frame,0,0);
    source.toBlob(blob => download(blob,"png"));
  };
  function update() {
    el("read").disabled = el("write").disabled = !live || busy;
    el("settings").disabled = busy;
  }
  async function run(write) {
    if (busy || !live) return;
    if (write && !confirm("Replace the boot image? Save a copy first using Get from radio if you want to keep it.")) return;
    ++generation;
    busy = true;
    update();
    say(write ? "Sending preview…" : "Reading the current boot image…");
    try {
      await transfer(async ask => {
        if (write) {
          await writeArt(ask, bytes, say);
          say("Saved and verified. Your image will appear at the next startup.");
        } else {
          replace(null, await readArt(ask));
          say("Current radio image loaded. Save it as a PNG or bitmap.");
        }
      });
    } catch (error) { say(error.message); }
    finally { busy = false; update(); }
  }
  el("read").onclick = () => run(false);
  el("write").onclick = () => run(true);
  draw();
  new ResizeObserver(paintPreview).observe(display);
  return { connected(value) {
    if (live !== value && !busy) say(value ? "Radio connected. Return to the home screen to upload." : "Connect a ClearWave radio to transfer an image.");
    live = value;
    update();
  } };
}
