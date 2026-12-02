// Opens a built VRX Editor (its real window) in self-test mode: the app runs test/ui_walk.js in its window (every
// pathway, every control on every tab), then each of its own menu items, writes what happened and quits.
// Two simulated units; a stand-in RPI-RP2 drive and a good VRX-414.uf2 for the firmware pathway.
//   node test/app_walk.js "build/VRX Editor.app"            (Mac)
//   node test/app_walk.js "path/VRX Editor/VRX Editor.exe"  (Windows)
//   xvfb-run -a node test/app_walk.js path/VRX-Editor-x.y.z-x86_64.AppImage   (Linux)
'use strict';
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const target = path.resolve(process.argv[2] || '');
const LIMIT = 6 * 60 * 1000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrx-walk-'));

function makeUf2(file, blocks) {
  const buf = Buffer.alloc(512 * blocks);
  for (let i = 0; i < blocks; i++) {
    const o = i * 512;
    [0x0A324655, 0x9E5D5157, 0x2000, 0x10000000 + i * 256, 256, i, blocks, 0xe48bff56].forEach((v, k) => buf.writeUInt32LE(v >>> 0, o + k * 4));
    for (let k = 32; k < 288; k++) buf[o + k] = (i * 31 + k * 7) & 255;
    buf.writeUInt32LE(0x0AB16F30, o + 508);
  }
  fs.writeFileSync(file, buf);
}
const fw = path.join(tmp, 'VRX-414.uf2'); makeUf2(fw, +process.env.VRX_WALK_BLOCKS || 7704); // 7704 blocks = 3.9 MB, the size of Zaxcom's VRX-414.uf2
const drive = path.join(tmp, 'RPI-RP2'); fs.mkdirSync(drive);
fs.writeFileSync(path.join(drive, 'INFO_UF2.TXT'), 'UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n');
const out = path.join(tmp, 'result.txt');

let cmd = target, args = ['--simulate', '2'];
if (/\.app$/.test(target)) { cmd = path.join(target, 'Contents', 'MacOS', 'applet'); args = []; }
const env = Object.assign({}, process.env, {
  VRX_SELFTEST_WALK: path.join(__dirname, 'ui_walk.js'), VRX_SELFTEST_PICK: fw, VRX_SELFTEST_OUT: out, VRX_UF2_DIRS: drive,
  APPIMAGE_EXTRACT_AND_RUN: '1'
});
console.log('Opening ' + target);
const p = spawn(cmd, args, { env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
let logs = '';
p.stdout.on('data', (d) => { logs += d; }); p.stderr.on('data', (d) => { logs += d; });
let exited = null;
p.on('exit', (code, sig) => { exited = code == null ? sig : code; });

function kill() {
  if (exited != null) return;
  if (process.platform === 'win32') { try { execFileSync('taskkill', ['/pid', String(p.pid), '/t', '/f'], { stdio: 'ignore' }); } catch (e) { /* gone */ } }
  else { try { process.kill(-p.pid, 'SIGTERM'); } catch (e) { try { p.kill(); } catch (e2) { /* gone */ } } }
}

(async () => {
  const t0 = Date.now();
  while (Date.now() - t0 < LIMIT) {
    if (fs.existsSync(out) && fs.statSync(out).size) break;
    if (exited != null) { await new Promise((r) => setTimeout(r, 1000)); break; }
    await new Promise((r) => setTimeout(r, 500));
  }
  const text = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';
  await new Promise((r) => setTimeout(r, 3000)); // let the app quit by itself
  const stillRunning = exited == null;
  if (!text && process.platform === 'darwin' && stillRunning) { try { execFileSync('screencapture', ['-x', path.resolve('walk-screen.png')]); console.log('screenshot: walk-screen.png'); } catch (e) { /* no screen */ } }
  if (!text && fs.existsSync(out + '.progress')) { const pl = fs.readFileSync(out + '.progress', 'utf8').split('\n'); console.log('--- app events ---\n' + pl.filter((l) => /\(app: /.test(l)).join('\n') + '\n--- got as far as ---\n' + pl.slice(-15).join('\n')); }
  kill();
  console.log(text || '(no result written)');
  const copied = fs.readdirSync(drive).includes('VRX-414.uf2');
  const lines = text.split('\n');
  const fails = lines.filter((l) => /^FAIL /.test(l));
  const done = /WALK DONE: 0 failed/.test(text);
  if (!copied) fails.push('FAIL firmware file not on the stand-in drive');
  if (stillRunning) fails.push('FAIL the app did not quit by itself after the self-test');
  else if (exited !== 0 && exited !== null && text) console.log('     app exit code: ' + exited);
  if (!text) fails.push('FAIL no result: the app ' + (exited != null ? 'exited (' + exited + ')' : 'never finished') + ' before writing one');
  console.log(fails.length || !done ? '\nAPP WALK FAILED (' + fails.length + ')\n' + fails.join('\n') : '\nAPP WALK: ALL PASS (' + lines.filter((l) => /^PASS /.test(l)).length + ' checks)');
  if (fails.length || !done) {
    console.log('--- app output ---\n' + logs.slice(-4000));
    const logFile = process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Application Support/VRX Editor/app.log')
      : process.platform === 'win32' ? path.join(process.env.APPDATA || '', 'VRX Editor', 'app.log') : path.join(os.homedir(), '.config/vrx-editor/app.log');
    try { console.log('--- app.log (end) ---\n' + fs.readFileSync(logFile, 'utf8').split('\n').filter((l) => !/\] (tx|rx|text) /.test(l)).slice(-40).join('\n')); } catch (e) { /* none */ }
    process.exit(1);
  }
  process.exit(0);
})();
