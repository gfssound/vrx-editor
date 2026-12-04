#!/usr/bin/env node
'use strict';
// More background file workers than Node's default 4 (drive scans, logs, presets); firmware copies run in their own
// processes (fwcopy.js), so a drive that stops responding can't take them all.
if (!process.env.UV_THREADPOOL_SIZE) process.env.UV_THREADPOOL_SIZE = '16';
// VRX Editor: edits Zaxcom VRX receivers over USB from a Mac, Windows or Linux computer without the GuiBridge.
// Not made by Zaxcom; contains no Zaxcom code. The USB protocol was worked out from observed frames.
//
//   node server.js [--port 8095] [--no-open] [--simulate [n]] [--serial /dev/cu.x | COM5]… [--any-usb]
//                  [--data dir] [--log file] [--port-file file] [--exit-with pid] [--exit-when-idle s] [--no-trace]

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const V = require('./vrx');
const { scan, SerialPort, serialLibrary } = require('./ports');
const { SimPort } = require('./sim');
const Firmware = require('./firmware');
const UF2 = require('./uf2');
const FwZip = require('./fwzip');

const Update = require('./update');
// The version a release build was stamped with (build.json), else package.json's (running from the source).
const VERSION = Update.readBuild(__dirname).version || require('./package.json').version;

// ---------- options ----------
const argv = process.argv.slice(2);
const opt = { port: 8095, open: true, simulate: 0, serial: [], anyUsb: false, trace: true };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i], next = () => argv[++i];
  if (a === '--port') opt.port = Number(next());
  else if (a === '--no-open') opt.open = false;
  else if (a === '--simulate') opt.simulate = /^\d+$/.test(argv[i + 1] || '') ? Number(next()) : 2;
  else if (a === '--serial') opt.serial.push(next());
  else if (a === '--any-usb') opt.anyUsb = true;
  else if (a === '--data') opt.data = next();
  else if (a === '--log') opt.log = next();
  else if (a === '--port-file') opt.portFile = next();
  else if (a === '--exit-with') opt.exitWith = Number(next());
  else if (a === '--no-trace') opt.trace = false;
  else if (a === '--exit-when-idle') opt.idle = Number(next());
  else if (a === '--help' || a === '-h') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 8).join('\n')); process.exit(0); }
}
if (process.env.VRX_EDITOR_SIMULATE) opt.simulate = Number(process.env.VRX_EDITOR_SIMULATE) || 2;
const DATA = opt.data || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'VRX Editor')
  : process.platform === 'win32' ? path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'VRX Editor')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'vrx-editor'));
fs.mkdirSync(DATA, { recursive: true });
// Files the Mac app's Open panel hands over (see /api/picked): left over from a previous run, they go.
try { fs.rmSync(path.join(DATA, 'picked'), { recursive: true, force: true }); } catch (e) { /* none */ }

// ---------- log (rotated at 5 MB) ----------
function log(...a) {
  const line = new Date().toISOString() + ' ' + a.join(' ') + '\n';
  if (!opt.log) return process.stdout.write(line);
  try {
    const st = fs.statSync(opt.log);
    if (st.size > 5 * 1024 * 1024) fs.renameSync(opt.log, opt.log + '.1');
  } catch (e) { /* new file */ }
  try { fs.appendFileSync(opt.log, line); } catch (e) { /* ignore */ }
}
const hex = (b) => Buffer.from(b).toString('hex').replace(/(..)(?!$)/g, '$1 ');

// ---------- units ----------
const units = new Map(); // dev path -> unit
let lastUpdateTime = Date.now();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function touch() { lastUpdateTime = Date.now(); }
const FW = Firmware.create((...a) => log(...a), () => touch());
let writing = 0; // writes to VRX units in progress (an update waits for them)

class Unit {
  constructor(dev, port, usb) {
    this.dev = dev; this.port = port; this.usb = usb || {};
    this.raw = null; this.model = null; this.info = ''; this.error = ''; this.lastRead = 0;
    this.silent = false; this.reopened = 0; // a VRX that stops answering: reopened once, then flagged
    this.queue = Promise.resolve(); this.waiters = [];
    this.deframer = new V.Deframer((f) => this.onFrame(f), (s) => { if (opt.trace && s.length && s.some((x) => x > 0x20 && x < 0x7f)) log(this.tag(), 'text', JSON.stringify(s.toString('latin1'))); });
    port.on('data', (b) => { if (opt.trace) log(this.tag(), 'rx', hex(b)); this.deframer.push(b); });
    port.on('close', (why) => {
      log(this.tag(), 'closed:', why); this.gone = true; units.delete(dev);
      if (this.model) FW.unitGone(this.model.unitName);
      if (why !== 'unplugged') { retryAt.set(dev, Date.now() + 10000); portErrors.set(dev, why); } else portErrors.delete(dev);
      touch();
    });
    port.start();
    log(this.tag(), 'opened', JSON.stringify(this.usb));
    this.loop();
  }
  tag() { return '[' + this.dev + ']'; }
  send(buf) { if (opt.trace) log(this.tag(), 'tx', hex(buf)); this.port.write(buf); }
  onFrame(f) {
    if (f.cmd === 0x80 && f.payload.length >= V.HEADER) {
      const m = V.decode(f.payload);
      if (m.error) { this.error = 'This VRX reports ' + m.error + '; it is shown but not written.'; log(this.tag(), 'settings ignored:', m.error); }
      else {
        if (this.silent || this.reopened) log(this.tag(), 'answering again');
        this.error = ''; this.silent = false; this.reopened = 0; portErrors.delete(this.dev);
        this.raw = f.payload; this.model = m; this.lastRead = Date.now(); touch();
      }
      this.waiters.splice(0).forEach((w) => w(!m.error));
    } else if (f.cmd === 0x20) {
      this.info = f.payload.toString('latin1').replace(/\0.*$/s, '').trim();
      // The first full read since this VRX (re)appeared: tells the firmware check what it's running now.
      if (this.model && !this.infoSeen) { this.infoSeen = true; FW.unitSeen(this.model.unitSerialNum, this.model.unitName, this.info); }
    } else if (opt.trace) log(this.tag(), 'frame cmd', f.cmd.toString(16), 'addr', f.addr.toString(16), 'len', f.payload.length);
  }
  // Runs one job at a time on this port.
  job(fn) { const p = this.queue.then(fn, fn); this.queue = p.catch(() => {}); return p; }
  read(timeout) {
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.waiters = this.waiters.filter((w) => w !== done); resolve(false); }, timeout || 1500);
      const done = (ok) => { clearTimeout(t); resolve(ok); };
      this.waiters.push(done);
      this.send(V.READ_REQUEST);
    });
  }
  async loop() {
    let misses = 0;
    while (!this.gone) {
      const ok = await this.job(() => this.read());
      misses = ok ? 0 : misses + 1;
      if (!ok && !this.raw && misses === 3) { this.error = 'No answer from this port yet.'; touch(); }
      // A VRX that was answering and has stopped (seen on a busy USB hub: it stays silent until it's
      // unplugged): reopen its port once, like plugging it in again; if it's still silent, say so, and
      // writes skip it at once instead of waiting on it.
      if (!ok && this.raw && misses === 3) {
        if (!this.reopened) {
          this.reopened = Date.now(); misses = 0;
          log(this.tag(), 'stopped answering; reopening the port');
          try { this.port.close(); } catch (e) { /* already gone */ }
          await sleep(500);
          if (!this.gone) this.port.start();
        } else if (!this.silent) {
          this.silent = true;
          this.error = 'This VRX stopped answering. Unplug it and plug it back in.';
          log(this.tag(), 'still not answering after reopening the port');
          touch();
        }
      }
      await sleep(ok && this.raw ? 5000 : 1500);
    }
  }
  write(want) {
    return this.job(async () => {
      if (!this.raw) throw new Error('This VRX has not been read yet.');
      if (this.silent) { log(this.tag(), 'write skipped: not answering'); return { confirmed: false, silent: true, diffs: ['not answering'] }; }
      const p = V.encode(this.raw, want);
      const t0 = Date.now();
      this.send(V.frame(0x80, p));
      // Read it back to confirm. Zaxcom's app waits about 1 s; this asks from 0.5 s and keeps asking
      // (up to about 4 s) until the unit answers with the new settings.
      await sleep(500);
      let ok = false, diffs = ['no answer after writing'];
      while (Date.now() - t0 < 4000) {
        if (await this.read(900)) { ok = true; diffs = V.differences(want, this.model); if (!diffs.length) break; }
        await sleep(250);
      }
      log(this.tag(), 'write', !ok ? 'no answer after writing' : diffs.length ? 'NOT confirmed: ' + diffs.join(', ') : 'confirmed', '(' + (Date.now() - t0) + ' ms)');
      return { confirmed: ok && !diffs.length, diffs };
    });
  }
  view(uuid) {
    const base = { uuid, port: this.dev, usb: this.usb, info: this.info, error: this.error };
    if (!this.model) return Object.assign(base, { needsRead: true });
    const m = Object.assign({}, this.model); delete m.headerChecksumOk;
    return Object.assign(base, m, { lastRead: this.lastRead });
  }
}

function uuidList() {
  const out = [], seen = {};
  [...units.values()].sort((a, b) => (a.dev < b.dev ? -1 : 1)).forEach((u) => {
    let id = u.model ? 'SN' + u.model.unitSerialNum : 'PORT:' + u.dev;
    if (seen[id]) id += '@' + u.dev; seen[id] = 1;
    out.push([id, u]);
  });
  return out;
}

// ---------- finding units ----------
let lastScan = [];
const retryAt = new Map(); // ports that failed to open wait 10 s before the next try
const portErrors = new Map(); // port -> why it could not be used (shown in the header)
function rescan() {
  if (opt.simulate) return;
  scan((err, list) => {
    if (err) log('scan error', err.message);
    const devs = new Map();
    list.forEach((d) => { if (d.vrx || (opt.anyUsb && (/usbmodem|ttyACM/.test(d.path) || d.usb))) devs.set(d.path, d); });
    opt.serial.forEach((p) => {
      const win = process.platform === 'win32' && /^COM\d+$/i.test(p);
      if (win ? list.some((d) => d.path === p.toUpperCase()) : fs.existsSync(p)) devs.set(win ? p.toUpperCase() : p, { path: p, vendor: '', product: 'manual', serial: '' });
    });
    const sig = JSON.stringify(list.map((d) => [d.path, d.vendor, d.product]));
    if (sig !== JSON.stringify(lastScan.map((d) => [d.path, d.vendor, d.product]))) log('USB serial devices:', JSON.stringify(list));
    lastScan = list;
    for (const [p, d] of devs) if (!units.has(p) && !(retryAt.get(p) > Date.now())) { units.set(p, new Unit(p, new SerialPort(p), d)); touch(); }
  });
}
if (opt.simulate) for (let k = 0; k < opt.simulate; k++) { const s = new SimPort(k); units.set(s.dev, new Unit(s.dev, s, { product: 'simulated VRX' })); }
rescan();
setInterval(rescan, 2000);

function openUrl(u) {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [u]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', u]] : ['xdg-open', [u]];
  execFile(cmd, args, { windowsHide: true }, () => {});
}

// ---------- updates from GitHub (app/update.js) ----------
const UPD = Update.create({
  log: (...a) => log(...a), touch: () => touch(), appDir: __dirname, dataDir: DATA, appPid: opt.exitWith, openUrl,
  isBusy: () => (writing ? 'VRX Editor is writing to a VRX. Update when that’s done.' : FW.view().copying ? 'A firmware copy to a VRX is running. Update when that’s done.' : '')
});

// ---------- preferences (daylight mode) ----------
const PREFS = path.join(DATA, 'prefs.json');
function loadPrefs() { try { return JSON.parse(fs.readFileSync(PREFS, 'utf8')); } catch (e) { return {}; } }
function savePrefs(p) { fs.writeFileSync(PREFS + '.tmp', JSON.stringify(p)); fs.renameSync(PREFS + '.tmp', PREFS); }

// ---------- presets ----------
const PRESETS = path.join(DATA, 'presets.json');
function loadPresets() { try { return JSON.parse(fs.readFileSync(PRESETS, 'utf8')); } catch (e) { return { presets: [] }; } }
function savePresets(p) { fs.writeFileSync(PRESETS + '.tmp', JSON.stringify(p, null, 1)); fs.renameSync(PRESETS + '.tmp', PRESETS); }

// ---------- web ----------
const PUB = path.join(__dirname, 'public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css', '.woff': 'font/woff', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json' };
function body(req) {
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', (c) => { s += c; if (s.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(new Error('bad JSON')); } });
  });
}
function rawBody(req, max) {
  return new Promise((resolve, reject) => {
    const parts = []; let n = 0;
    req.on('data', (c) => { n += c.length; if (n > max) { reject(new Error('That file is too big to be VRX firmware.')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}
function send(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' });
  res.end(JSON.stringify(obj));
}
function hint(e) {
  if (process.platform === 'win32' && /access denied|busy|in use/i.test(e)) return 'The VRX USB port is in use by another app (quit Zaxcom VRX or another VRX Editor).';
  if (/serial library is missing/i.test(e)) return 'This copy of VRX Editor is missing its serial library: download the Windows version again.';
  if (/permission denied/i.test(e)) {
    if (process.platform !== 'linux') return 'No permission for the VRX USB port.';
    const how = process.env.APPIMAGE ? 'run ' + path.basename(process.env.APPIMAGE) + ' --setup-usb' : 'run ./install.sh --usb';
    return 'No permission for the VRX USB port: ' + how + ' once (or add yourself to the dialout group), then unplug and replug the VRX.';
  }
  if (/busy/i.test(e)) return 'The VRX USB port is in use by another app (quit Zaxcom VRX or another VRX Editor).';
  return 'A VRX USB port could not be used.';
}
let lastPoll = 0;
function state() {
  lastPoll = Date.now();
  return {
    version: VERSION, simulate: !!opt.simulate, caps: V.CAPS,
    vrx: { lastUpdateTime, vrxs: uuidList().map(([id, u]) => u.view(id)) },
    presets: loadPresets(),
    fw: FW.view(),
    prefs: loadPrefs(),
    update: UPD.view(),
    usb: lastScan.map((d) => ({ path: d.path, vendor: d.vendor, product: d.product, vrx: d.vrx })),
    portErrors: [...portErrors].map(([p, e]) => ({ port: p, error: e, hint: hint(e) }))
  };
}
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/ping') return send(res, 200, { ok: true, version: VERSION });
    if (url.pathname === '/api/state') return send(res, 200, state());
    if (url.pathname === '/api/write' && req.method === 'POST') {
      const want = await body(req);
      const hit = uuidList().find(([id]) => id === want.uuid);
      if (!hit) return send(res, 404, { error: 'That VRX is no longer connected.' });
      writing++;
      try {
        const r = await hit[1].write(want);
        return send(res, 200, Object.assign({ ok: true }, r));
      } finally { writing--; }
    }
    if (url.pathname === '/api/firmware/install' && req.method === 'POST') {
      const data = await rawBody(req, 64 * 1024 * 1024);
      const r = await FW.install(url.searchParams.get('drive') || '', data, url.searchParams.get('name') || '');
      return send(res, 200, r);
    }
    // A Zaxcom download (.zip): the .uf2 and release notes inside it, for the page to check and show.
    // The last firmware chosen on the Firmware tab, kept in the data folder so it survives switching tabs,
    // restarts and app updates, until another is chosen. (Only a file that passed its check is kept.)
    if (url.pathname === '/api/firmware/kept' && req.method === 'POST') {
      const k = JSON.parse((await rawBody(req, 96 * 1024 * 1024)).toString('utf8'));
      const bytes = Buffer.from(String(k.b64 || ''), 'base64');
      if (!UF2.parse(bytes, k.name).ok) return send(res, 400, { error: 'Only a firmware file that passes its check is kept.' });
      fs.mkdirSync(path.join(DATA, 'firmware'), { recursive: true });
      fs.writeFileSync(path.join(DATA, 'firmware', 'kept.json'), JSON.stringify({ name: String(k.name || 'firmware.uf2').slice(0, 120), fromZip: String(k.fromZip || '').slice(0, 120), notesName: String(k.notesName || '').slice(0, 120), notesText: String(k.notesText || '').slice(0, 200000), keptAt: new Date().toISOString(), b64: bytes.toString('base64') }));
      log('firmware: keeping', k.name, '(' + bytes.length + ' bytes)', k.fromZip ? 'from ' + k.fromZip : '');
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/firmware/kept' && req.method === 'GET') {
      try { return send(res, 200, JSON.parse(fs.readFileSync(path.join(DATA, 'firmware', 'kept.json'), 'utf8'))); } catch (e) { return send(res, 200, {}); }
    }
    if (url.pathname === '/api/firmware/unzip' && req.method === 'POST') {
      const data = await rawBody(req, 128 * 1024 * 1024);
      const name = url.searchParams.get('name') || 'The zip';
      const r = FwZip.read(data, name);
      log('firmware: opened', name, r.error ? '→ ' + r.error : '→ ' + r.files.map((f) => f.name).join(', ') + (r.skipped.length ? ' (not needed: ' + r.skipped.join(', ') + ')' : ''));
      return send(res, 200, { error: r.error, skipped: r.skipped, files: r.files.map((f) => ({ name: f.name, size: f.size, b64: f.bytes.toString('base64') })) });
    }
    // The Mac app's Open panel copies the chosen file to DATA/picked/<id>/ and the page fetches it once from here.
    const picked = url.pathname.match(/^\/api\/picked\/([a-f0-9]{16,64})\/([^/]+)$/);
    if (picked && req.method === 'GET') {
      const dir = path.join(DATA, 'picked', picked[1]), name = decodeURIComponent(picked[2]);
      if (/[\\/]/.test(name) || name === '.' || name === '..') return send(res, 400, { error: 'bad name' });
      const f = path.join(dir, name);
      if (!fs.existsSync(f)) return send(res, 404, { error: 'That file is gone. Choose it again.' });
      const data = fs.readFileSync(f);
      fs.rmSync(f, { force: true }); try { fs.rmdirSync(dir); } catch (e) { /* more to come */ }
      log('firmware: chosen in the Open panel:', name, data.length, 'bytes');
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      return res.end(data);
    }
    // A line from the page for the log (what it did with a chosen file), so problems can be traced.
    if (url.pathname === '/api/note' && req.method === 'POST') { const b = await body(req); log('page:', String(b.text || '').slice(0, 500)); return send(res, 200, { ok: true }); }
    if (url.pathname === '/api/update/check' && req.method === 'POST') return send(res, 200, await UPD.check(true));
    if (url.pathname === '/api/update/open' && req.method === 'POST') { openUrl(UPD.view().releaseUrl); return send(res, 200, { ok: true }); }
    if (url.pathname === '/api/update/install' && req.method === 'POST') {
      const r = await UPD.install();
      send(res, 200, r);
      // The helper waits for the app (and this server) to close, then swaps the files and starts the new copy.
      if (r.status === 'restarting') setTimeout(() => { if (opt.exitWith) { try { process.kill(opt.exitWith); } catch (e) { /* gone */ } } shutdown('updating'); }, 700);
      return;
    }
    if (url.pathname === '/api/prefs' && req.method === 'PUT') {
      const b = await body(req), p = loadPrefs();
      if (b.theme !== undefined) { if (b.theme !== 'light' && b.theme !== 'dark') return send(res, 400, { error: 'theme is light or dark' }); p.theme = b.theme; }
      savePrefs(p);
      return send(res, 200, { ok: true, prefs: p });
    }
    if (url.pathname === '/api/presets' && req.method === 'PUT') {
      const p = await body(req);
      if (!Array.isArray(p.presets)) return send(res, 400, { error: 'presets must be a list' });
      savePresets({ presets: p.presets });
      return send(res, 200, { ok: true });
    }
    if (url.pathname === '/api/log') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(opt.log && fs.existsSync(opt.log) ? fs.readFileSync(opt.log) : 'Logging to the terminal.');
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'unknown' });
    if (url.pathname === '/favicon.ico') { res.writeHead(302, { Location: '/favicon.png' }); return res.end(); }
    let f = path.normalize(path.join(PUB, decodeURIComponent(url.pathname)));
    if (!f.startsWith(PUB)) { res.writeHead(403); return res.end(); }
    if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    fs.createReadStream(f).pipe(res);
  } catch (e) {
    log('request error', req.url, e.message);
    send(res, 400, { error: e.message });
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && opt.port) { log('port', opt.port, 'busy, picking a free one'); opt.port = 0; return server.listen(0, '127.0.0.1'); }
  log('server error', e.message); process.exit(1);
});
server.listen(opt.port, '127.0.0.1', () => {
  const port = server.address().port, url = 'http://127.0.0.1:' + port + '/';
  log('VRX Editor', VERSION, 'at', url, opt.simulate ? '(simulating ' + opt.simulate + ' units)' : '', 'data in', DATA, '|', process.platform, process.arch, 'node', process.versions.node, '| serial:', serialLibrary());
  if (opt.portFile) fs.writeFileSync(opt.portFile, String(port));
  if (opt.open) openUrl(url);
  setTimeout(() => UPD.check(false), 3000); // quiet: the page speaks up only if there's something new
});

// Quit with the app window.
if (opt.idle) setInterval(() => { if (lastPoll && Date.now() - lastPoll > opt.idle * 1000) shutdown('no window open for ' + opt.idle + ' s'); }, 2000);
if (opt.exitWith) setInterval(() => { try { process.kill(opt.exitWith, 0); } catch (e) { shutdown('app closed'); } }, 1000);
function shutdown(why) { log('stopping:', why); try { FW.stopAll(); } catch (e) { /* none */ } units.forEach((u) => { u.gone = true; u.port.close(); }); setTimeout(() => process.exit(0), 100); }
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
