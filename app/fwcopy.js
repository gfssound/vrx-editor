// Copies one firmware file to one VRX in update mode, in its own process (forked by firmware.js).
// A drive that stops responding can leave a file call stuck in the system for minutes; in the editor's own process
// that tied up its few background file workers, so other copies and the drive scan waited too ("frozen" with
// five or more VRXs). Here only this process waits, and the editor can stop it.
// Parent sends { dest, data } (data a Buffer); this sends { written } as it goes, then { done } or { error, written }.
'use strict';
const fs = require('fs');

process.on('message', async (m) => {
  const data = Buffer.isBuffer(m.data) ? m.data : Buffer.from(m.data);
  const CHUNK = 64 * 1024;
  let written = 0, fh = null;
  try {
    fh = await fs.promises.open(m.dest, 'w');
    while (written < data.length) {
      const n = Math.min(CHUNK, data.length - written);
      const r = await fh.write(data, written, n, written);
      written += r.bytesWritten;
      // Push the data to the drive as it goes, so the progress shown is real.
      if (written % (CHUNK * 4) === 0 || written === data.length) await fh.sync();
      process.send({ written });
    }
    try { await fh.close(); } catch (e) { /* the chip may already have restarted */ }
    fh = null;
    process.send({ done: true, written }, () => process.exit(0));
  } catch (e) {
    if (fh) { try { await fh.close(); } catch (e2) { /* gone */ } }
    process.send({ error: e.message, written }, () => process.exit(0));
  }
});
