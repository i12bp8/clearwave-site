// SPDX-License-Identifier: Apache-2.0
// Web Serial transport for Radio. Only the documented programming cable (CH340)
// and Fusion's own USB serial device are offered in the browser's port picker.

export const PORT_FILTERS = [
  { usbVendorId: 0x1a86, usbProductId: 0x7523 }, // CH340 programming cable
  { usbVendorId: 0x36b7, usbProductId: 0xffff }, // Fusion USB-C serial
];

export const webSerialAvailable = () => typeof navigator !== "undefined" && "serial" in navigator;

export async function openSerial(authorizedPort = null) {
  const port = authorizedPort ?? await navigator.serial.requestPort({ filters: PORT_FILTERS });
  await port.open({ baudRate: 38400, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none" });
  const listeners = new Set();
  let reader = null;
  let open = true;
  let queue = Promise.resolve();
  // True while the port is closed and reopened at another speed: listeners
  // stay subscribed and no disconnect is reported.
  let reopening = false;

  const closeAll = () => {
    if (!open) return;
    open = false;
    for (const { onClose } of listeners) onClose?.();
  };

  const pump = async () => {
    try {
      while (open && !reopening && port.readable) {
        reader = port.readable.getReader();
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            for (const { onBytes } of listeners) onBytes(value);
          }
        } finally {
          reader.releaseLock();
        }
      }
    } catch {
      // A read error means the cable or port went away.
    }
    if (!reopening) closeAll();
  };
  let pumping = pump();

  const onDisconnect = (event) => { if (event.target === port) closeAll(); };
  navigator.serial.addEventListener("disconnect", onDisconnect);

  return {
    info: port.getInfo(),
    subscribe(onBytes, onClose) {
      const entry = { onBytes, onClose };
      listeners.add(entry);
      return () => listeners.delete(entry);
    },
    // Writes are queued: a fast reply can start the next write while the
    // previous one still holds the writer lock.
    write(bytes) {
      const run = queue.then(async () => {
        if (!open) throw new Error("The radio was disconnected.");
        const writer = port.writable.getWriter();
        try { await writer.write(bytes); } finally { writer.releaseLock(); }
      });
      queue = run.catch(() => {});
      return run;
    },
    // Reopen at another line speed after the radio agreed to it.
    async setBaud(baudRate) {
      reopening = true;
      try {
        await queue;
        try { await reader?.cancel(); } catch { /* already stopped */ }
        await pumping;
        await port.close();
        await port.open({ baudRate, dataBits: 8, stopBits: 1, parity: "none", flowControl: "none" });
      } catch (error) {
        reopening = false;
        closeAll();
        throw error;
      }
      reopening = false;
      pumping = pump();
    },
    async close() {
      open = false;
      navigator.serial.removeEventListener("disconnect", onDisconnect);
      try { await reader?.cancel(); } catch { /* already closed */ }
      try { await port.close(); } catch { /* already closed */ }
    },
  };
}
