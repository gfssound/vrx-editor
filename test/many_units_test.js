// Six simulated VRXs, one of which stops answering (as a real one did on a busy USB hub, Dec 4 2026):
// writes to all six go out at once and finish fast; the silent unit is reopened, then flagged, and writes skip it
// at once instead of holding everything up. Second run: reopening the port wakes it.
'use strict';
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function start(env) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vrx-many-'));
  const pf = path.join(d, 'port'), logf = path.join(d, 'app.log');
  const p = spawn(process.execPath, [path.join(__dirname, '..', 'app', 'server.js'), '--no-open', '--port', '0', '--simulate', '6', '--data', d, '--port-file', pf, '--log', logf],
    { env: Object.assign({}, process.env, env), stdio: 'ignore' });
  return { p, pf, logf, log: () => { try { return fs.readFileSync(logf, 'utf8'); } catch (e) { return ''; } } };
}
function api(port, p, method, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const r = http.request({ host: '127.0.0.1', port, path: p, method: method || 'GET', headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve({}); } });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
async function portOf(s) { for (let i = 0; i < 100; i++) { if (fs.existsSync(s.pf) && fs.readFileSync(s.pf, 'utf8').trim()) return Number(fs.readFileSync(s.pf, 'utf8')); await sleep(100); } throw new Error('server did not start'); }
const units = (st) => (st.vrx && st.vrx.vrxs) || [];
async function writeAll(port, change) {
  const st = await api(port, '/api/state');
  const t0 = Date.now();
  const res = await Promise.all(units(st).filter((u) => !u.needsRead).map((u) => api(port, '/api/write', 'POST', Object.assign({}, u, change)).then((r) => [u.uuid, r, Date.now() - t0])));
  return { ms: Date.now() - t0, res };
}

(async () => {
  // Run 1: unit 5 goes silent after 6 s and stays silent.
  const a = start({ VRX_SIM_SILENT: '5', VRX_SIM_SILENT_AFTER: '6000', VRX_SIM_SILENT_STAYS: '1' });
  try {
    const port = await portOf(a);
    let st; for (let i = 0; i < 50; i++) { st = await api(port, '/api/state'); if (units(st).filter((u) => !u.needsRead).length === 6) break; await sleep(200); }
    ok(units(st).filter((u) => !u.needsRead).length === 6, 'six units read');
    const w1 = await writeAll(port, { led: 'DIM' });
    ok(w1.res.every(([, r]) => r.confirmed), 'write to all six confirmed: ' + w1.res.map(([id, r, ms]) => id + ' ' + (r.confirmed ? 'ok' : JSON.stringify(r.diffs)) + ' ' + ms + 'ms').join(', '));
    ok(w1.ms < 2500, 'all six at once in ' + w1.ms + ' ms (one after another took about 1.1 s each)');
    // unit 5 goes quiet: reopened once, then flagged
    let flagged = null; const t0 = Date.now();
    while (Date.now() - t0 < 45000) { st = await api(port, '/api/state'); flagged = units(st).find((u) => /stopped answering/.test(u.error || '')); if (flagged) break; await sleep(500); }
    ok(flagged && flagged.uuid === 'SN1005', 'silent unit flagged after ' + Math.round((Date.now() - t0) / 1000) + ' s: ' + (flagged ? flagged.uuid + ' "' + flagged.error + '"' : 'none'));
    ok(/stopped answering; reopening the port/.test(a.log()) && /still not answering after reopening/.test(a.log()), 'log: reopened once, then still not answering');
    const w2 = await writeAll(port, { led: 'ON' });
    const r5 = w2.res.find(([id]) => id === 'SN1005');
    ok(r5 && r5[1].silent && r5[2] < 300, 'write skips the silent unit at once (' + (r5 ? r5[2] : '?') + ' ms)');
    ok(w2.res.filter(([id]) => id !== 'SN1005').every(([, r]) => r.confirmed) && w2.ms < 2500, 'the other five confirmed, all in ' + w2.ms + ' ms');
  } finally { a.p.kill(); }

  // Run 2: unit 3 goes silent, and reopening its port wakes it.
  const b = start({ VRX_SIM_SILENT: '3', VRX_SIM_SILENT_AFTER: '3000' });
  try {
    const port = await portOf(b);
    const t0 = Date.now();
    while (Date.now() - t0 < 40000 && !/answering again/.test(b.log())) await sleep(500);
    ok(/sim:3\] stopped answering; reopening the port/.test(b.log()) && /sim:3\] answering again/.test(b.log()), 'reopening the port brings a silent unit back');
    const st = await api(port, '/api/state');
    ok(!units(st).some((u) => u.error), 'no unit flagged after it came back');
    const w = await writeAll(port, { led: 'DIM' });
    ok(w.res.length === 6 && w.res.every(([, r]) => r.confirmed), 'write to all six confirmed again');
  } finally { b.p.kill(); }

  console.log(fails ? fails + ' FAILED' : 'many-units test passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
