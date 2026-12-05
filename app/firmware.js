// Firmware updates: finds VRX units in update mode and copies a checked .uf2 file to them.
// A VRX in update mode is the RP2040 chip's own boot drive, named RPI-RP2 (INFO_UF2.TXT: "Board-ID: RPI-RP2"),
// mounted like a USB stick. Copying a .uf2 file onto it installs the firmware; when the last block is in, the chip
// restarts by itself and the drive disappears. Nothing is written anywhere else, and only to such a drive.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const UF2 = require('./uf2');
const { fork } = require('child_process');

const PENDING_MS = 15 * 60000; // after a copy, the next VRX seen within this time is checked for its new version
// A copy that makes no progress for this long is stopped and reported (the drive has stopped responding).
const STALL_MS = Number(process.env.VRX_COPY_STALL_MS) || 30000;
// One copy at a time; every other VRX waits its turn. Six at once through one hub (Dec 4 2026) ran at a third of
// the speed and three of them hung, and a VRX in update mode runs on USB power, so a stalled one can't be
// unplugged without losing it. (VRX_MAX_COPIES is for tests.)
const MAX_COPIES = Number(process.env.VRX_MAX_COPIES) || 1;
const timeout = (p, ms, fallback) => Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);

function create(log, touch) {
  const drives = new Map(); // path -> { id, path, volume, infoText, state, progress, file, likely, error }
  const results = [];
  const known = {};          // unit serial -> firmware version at its last read
  let pending = [];          // { at, file, version }
  let lastGone = null;       // { name, at }: the VRX that most recently left the list
  let appeared = 0;          // counts drive appearances: the Mac reuses mount paths (RPI-RP2, RPI-RP2 1…), so each
                             // new VRX in update mode gets its own number (`seen`), so a reused path counts as a new VRX
  let scanning = null; // the scan in progress
  const justDone = new Map(); // drive path -> time a copy finished there (the drive takes a moment to go away)
  const stuck = new Map();    // drive path -> time a copy there stalled (not offered again for a minute)
  const children = new Set(); // copy processes running (stopped when the editor quits)
  let active = 0; const waiters = []; // copies running now, and those queued for a free slot
  const slot = () => (active < MAX_COPIES ? (active++, Promise.resolve()) : new Promise((r) => waiters.push(r)));
  const release = () => { const next = waiters.shift(); if (next) next(); else active--; };

  // Folders where a USB drive may be mounted.
  async function candidates() {
    if (process.env.VRX_UF2_DIRS) return process.env.VRX_UF2_DIRS.split(path.delimiter).filter(Boolean);
    if (process.platform === 'darwin') return (await timeout(fsp.readdir('/Volumes').catch(() => []), 3000, [])).map((n) => path.join('/Volumes', n));
    if (process.platform === 'win32') return 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => l + ':\\');
    const out = new Set();
    const mounts = await fsp.readFile('/proc/mounts', 'utf8').catch(() => '');
    mounts.split('\n').forEach((l) => {
      const p = l.split(' ');
      if (p.length > 2 && /^(vfat|msdos|fat|exfat|fuseblk)$/.test(p[2])) out.add(p[1].replace(/\\(\d{3})/g, (m, o) => String.fromCharCode(parseInt(o, 8))));
    });
    const user = os.userInfo().username;
    for (const base of ['/media/' + user, '/run/media/' + user, '/media']) {
      (await fsp.readdir(base).catch(() => [])).forEach((n) => out.add(path.join(base, n)));
    }
    return [...out];
  }
  // INFO_UF2.TXT of a drive, or null. Never waits long on a slow or stale mount.
  function readInfo(dir) {
    const read = fsp.readFile(path.join(dir, 'INFO_UF2.TXT'), 'latin1').then((t) => t.slice(0, 2000), () => null);
    return Promise.race([read, new Promise((r) => setTimeout(() => r(null), 1500))]);
  }
  function scan() {
    // A scan that hangs (a drive that stopped responding) is given up after 10 s, so new drives are still found.
    if (!scanning) scanning = timeout(scanOnce(), 10000).finally(() => { scanning = null; });
    return scanning;
  }
  async function scanOnce() {
    {
      const seen = new Set();
      const dirs = (await candidates()).filter((dir) => !(Date.now() - (stuck.get(dir) || 0) < 60000));
      const infos = await Promise.all(dirs.map((dir) => readInfo(dir)));
      for (let i = 0; i < dirs.length; i++) {
        const dir = dirs[i], info = infos[i];
        if (!info || !/Board-ID:\s*RPI-RP2\b/i.test(info)) continue;
        if (Date.now() - (justDone.get(dir) || 0) < 15000) continue;
        seen.add(dir);
        if (!drives.has(dir)) {
          const likely = lastGone && Date.now() - lastGone.at < 60000 ? lastGone.name : '';
          drives.set(dir, { id: dir, seen: ++appeared, path: dir, volume: path.basename(dir.replace(/[\\/]+$/, '')) || dir, infoText: info.trim(), state: 'ready', progress: 0, file: '', likely, error: '' });
          log('firmware: update drive found at', dir, JSON.stringify(info.trim()), likely ? '(probably ' + likely + ')' : '');
          touch();
        }
      }
      for (const [dir, d] of drives) {
        if (!seen.has(dir) && d.state !== 'copying' && d.state !== 'queued') { drives.delete(dir); log('firmware: update drive gone', dir); touch(); }
      }
    }
  }

  // Runs the copy in its own process (fwcopy.js): a drive that stops responding can't hold up the editor or other
  // copies. Resolves { written, error?, stalled? }. All bytes written counts as done even if the last flush or close
  // never returns: the chip restarts as soon as it has every block, and its drive disappears.
  function copyInWorker(dest, data, onProgress) {
    return new Promise((resolve) => {
      let written = 0, last = Date.now(), settled = false;
      const child = fork(path.join(__dirname, 'fwcopy.js'), [], { serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      children.add(child); child.on('exit', () => children.delete(child));
      const finish = (r) => {
        if (settled) return; settled = true; clearInterval(watch);
        if (r.stalled || r.allIn) { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } }
        resolve(Object.assign({ written }, r));
      };
      const watch = setInterval(() => {
        if (written >= data.length && Date.now() - last > 3000) finish({ allIn: true });
        else if (Date.now() - last > STALL_MS) finish({ stalled: true });
      }, 500);
      child.on('message', (m) => {
        if (typeof m.written === 'number' && m.written > written) { written = m.written; last = Date.now(); onProgress(written); }
        if (m.done) finish({});
        else if (m.error) finish({ error: m.error });
      });
      child.on('exit', () => finish(written >= data.length ? {} : { error: 'the copy stopped' }));
      child.on('error', (e) => finish({ error: e.message }));
      child.send({ dest, data });
    });
  }

  function safeName(name) {
    const b = String(name || '').replace(/^.*[\\/]/, '').replace(/[^\w .()+-]/g, '_').slice(0, 100);
    return /\.uf2$/i.test(b) ? b : 'firmware.uf2';
  }

  // Copies a checked file to a drive in update mode. Resolves when the whole file is on the drive.
  async function install(driveId, data, name) {
    const d = drives.get(driveId);
    if (!d) throw new Error('That VRX is no longer in update mode.');
    if (d.state === 'copying' || d.state === 'queued') throw new Error('Already copying to this VRX.');
    const chk = UF2.parse(data, name);
    if (!chk.ok) throw new Error(chk.problem);
    const info = await readInfo(d.path);
    if (!info || !/Board-ID:\s*RPI-RP2\b/i.test(info)) { drives.delete(driveId); touch(); throw new Error('That VRX is no longer in update mode.'); }
    const dest = path.join(d.path, safeName(name));
    Object.assign(d, { state: 'queued', progress: 0, file: name, error: '' });
    touch();
    await slot();
    let r;
    try {
      if (drives.get(driveId) !== d) throw new Error('That VRX is no longer in update mode.');
      d.state = 'copying'; touch();
      log('firmware: copying', name, '(' + data.length + ' bytes, version ' + (chk.version || '?') + ') to', dest, active > 1 ? '(' + active + ' copies running)' : '');
      r = await copyInWorker(dest, data, (w) => { d.progress = w / data.length; touch(); });
    } finally { release(); }
    const written = r.written || 0;
    if (written < data.length) {
      drives.delete(driveId); touch();
      if (r.stalled) {
        stuck.set(d.path, Date.now());
        log('firmware: copy stopped: no progress for', Math.round(STALL_MS / 1000), 's after', written, 'of', data.length, 'bytes to', d.path);
        throw new Error('This VRX stopped taking data (' + Math.round(written / 1024) + ' of ' + Math.round(data.length / 1024) + ' KB copied), so its firmware is incomplete. Don’t unplug it: it runs on USB power, and a VRX with incomplete firmware may not start again. Leave it plugged in: it shows here again within a minute, then install on it again.');
      }
      log('firmware: copy failed after', written, 'of', data.length, 'bytes:', r.error);
      throw new Error('The copy was cut off (' + r.error + '), so the VRX’s firmware may be incomplete. Put it in update mode again (hold A/B and * while turning it on) and install again. If it won’t go into update mode, use the recovery steps in Zaxcom’s VRX manual.');
    }
    log('firmware: copy done:', name, 'to', d.path);
    d.state = 'done'; d.progress = 1;
    drives.delete(driveId);
    justDone.set(d.path, Date.now());
    pending.push({ at: Date.now(), file: name, version: chk.version });
    touch();
    return { ok: true, version: chk.version };
  }

  // A VRX has just reported its info line for the first time since it (re)appeared.
  function unitSeen(serial, name, info) {
    const now = UF2.versionFromInfo(info), was = known[serial];
    pending = pending.filter((p) => Date.now() - p.at < PENDING_MS);
    if (pending.length) {
      const p = pending.shift();
      // With a version in the file's name, the unit must report it; without one, the version must have changed.
      const ok = p.version ? now === p.version : (was ? now !== was : true);
      const text = ok ? (was && was !== now ? 'Updated: ' + was + ' → ' + now : 'Now running ' + now)
        : 'Still on ' + now + ': the update didn’t take. Start it in update mode and install again.';
      results.unshift({ t: new Date().toTimeString().slice(0, 5), name, serial, ok, text, file: p.file });
      results.length = Math.min(results.length, 20);
      log('firmware:', name, 'sn' + serial, text);
      touch();
    }
    if (now) known[serial] = now;
  }
  function unitGone(name) { if (name) lastGone = { name, at: Date.now() }; }

  function view() {
    pending = pending.filter((p) => Date.now() - p.at < PENDING_MS);
    return {
      drives: [...drives.values()].map((d) => ({ id: d.id, seen: d.seen, volume: d.volume, infoText: d.infoText, state: d.state, progress: d.progress, file: d.file, likely: d.likely })),
      results: results.slice(),
      waiting: pending.length,
      copying: [...drives.values()].some((d) => d.state === 'copying' || d.state === 'queued')
    };
  }

  scan();
  setInterval(scan, 1500);
  function stopAll() { children.forEach((c) => { try { c.kill('SIGKILL'); } catch (e) { /* gone */ } }); }
  return { install, unitSeen, unitGone, view, scan, stopAll };
}

module.exports = { create };
