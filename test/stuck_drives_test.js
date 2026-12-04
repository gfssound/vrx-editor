// Firmware copies to many VRXs at once when some drives stop responding (Dec 4 2026: "Hitting install after 5 units
// has frozen the program"). A drive whose file can't be opened or written blocks one of Node's few background
// file workers; with enough of them stuck, every other copy and the drive scan waited forever.
// Stand-ins: drives whose VRX-414.uf2 is a named pipe nobody reads (opening it for writing blocks), plus normal drives.
// Unix only (named pipes).
'use strict';
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

if (process.platform === 'win32') { console.log('skipped on Windows (no named pipes)'); process.exit(0); }
let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const UF2 = (blocks) => { const b = Buffer.alloc(512 * blocks); for (let i = 0; i < blocks; i++) { [0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + i * 256, 256, i, blocks, 0xe48bff56].forEach((v, k) => b.writeUInt32LE(v >>> 0, i * 512 + k * 4)); b.writeUInt32LE(0x0AB16F30, i * 512 + 508); } return b; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrx-stuck-'));
const dirs = [];
for (let k = 0; k < 8; k++) {
  const d = path.join(tmp, 'RPI-RP2' + (k ? ' ' + k : '')); fs.mkdirSync(d);
  fs.writeFileSync(path.join(d, 'INFO_UF2.TXT'), 'UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n');
  if (k < 5) execFileSync('mkfifo', [path.join(d, 'VRX-414.uf2')]); // five stuck drives: more than Node's 4 workers
  dirs.push(d);
}
const pf = path.join(tmp, 'port'), logf = path.join(tmp, 'app.log');
const srv = spawn(process.execPath, [path.join(__dirname, '..', 'app', 'server.js'), '--no-open', '--port', '0', '--simulate', '1', '--data', tmp, '--port-file', pf, '--log', logf],
  { env: Object.assign({}, process.env, { VRX_UF2_DIRS: dirs.join(path.delimiter), VRX_COPY_STALL_MS: '4000' }), stdio: 'ignore' });

function req(port, p, method, body) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers: body ? { 'Content-Type': 'application/octet-stream', 'Content-Length': body.length } : {} }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({ raw: b }); } });
    });
    r.on('error', (e) => resolve({ error: e.message })); if (body) r.write(body); r.end();
  });
}
const withTimeout = (p, ms) => Promise.race([p, sleep(ms).then(() => ({ timedOut: true }))]);

(async () => {
  try {
    let port = 0; for (let i = 0; i < 100 && !port; i++) { try { port = Number(fs.readFileSync(pf, 'utf8')); } catch (e) { /* not yet */ } await sleep(100); }
    let st; for (let i = 0; i < 40; i++) { st = await req(port, '/api/state'); if (st.fw && st.fw.drives.length === 8) break; await sleep(250); }
    ok(st.fw && st.fw.drives.length === 8, 'eight stand-in VRXs in update mode (five of them stuck)');
    const data = UF2(400), t0 = Date.now();
    const installs = dirs.map((d) => withTimeout(req(port, '/api/firmware/install?drive=' + encodeURIComponent(d) + '&name=VRX-414.uf2', 'POST', data), 30000));
    // the page keeps getting answers while copies run
    const s2 = await withTimeout(req(port, '/api/state'), 3000);
    ok(!s2.timedOut && s2.fw, 'the app keeps answering while the copies run');
    const res = await Promise.all(installs);
    const good = dirs.slice(5).map((d) => fs.existsSync(path.join(d, 'VRX-414.uf2')) && fs.statSync(path.join(d, 'VRX-414.uf2')).size === data.length);
    ok(good.every(Boolean), 'the three working drives got the whole file (' + good.join(', ') + ') in ' + Math.round((Date.now() - t0) / 1000) + ' s');
    const stuck = res.slice(0, 5);
    ok(stuck.every((r) => !r.timedOut && r.error && /stopped taking/.test(r.error)), 'the stuck drives are reported, not waited on forever: ' + JSON.stringify(stuck.map((r) => r.timedOut ? 'still waiting' : r.error || 'ok')).slice(0, 300));
    const runs = (fs.readFileSync(logf, 'utf8').match(/\((\d+) copies running\)/g) || []).map((x) => Number(x.match(/\d+/)[0]));
    ok(Math.max(1, ...runs) <= 3, 'never more than 3 copies at once (most seen: ' + Math.max(1, ...runs) + '); the rest queued');
    const s3 = await withTimeout(req(port, '/api/state'), 3000);
    ok(!s3.timedOut && s3.fw && !s3.fw.copying, 'nothing left showing as copying');
  } finally { srv.kill(); }
  console.log(fails ? fails + ' FAILED' : 'stuck-drives test passed');
  process.exit(fails ? 1 : 0);
})();
