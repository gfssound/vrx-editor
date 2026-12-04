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

const PENDING_MS = 15 * 60000; // after a copy, the next VRX seen within this time is checked for its new version

function create(log, touch) {
  const drives = new Map(); // path -> { id, path, volume, infoText, state, progress, file, likely, error }
  const results = [];
  const known = {};          // unit serial -> firmware version at its last read
  let pending = [];          // { at, file, version }
  let lastGone = null;       // { name, at }: the VRX that most recently left the list
  let appeared = 0;          // counts drive appearances: the Mac reuses mount paths (RPI-RP2, RPI-RP2 1…), so each
                             // new VRX in update mode gets its own number (`seen`) for "install on each as it appears"
  let scanning = null; // the scan in progress
  const justDone = new Map(); // drive path -> time a copy finished there (the drive takes a moment to go away)

  // Folders where a USB drive may be mounted.
  async function candidates() {
    if (process.env.VRX_UF2_DIRS) return process.env.VRX_UF2_DIRS.split(path.delimiter).filter(Boolean);
    if (process.platform === 'darwin') return (await fsp.readdir('/Volumes').catch(() => [])).map((n) => path.join('/Volumes', n));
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
    if (!scanning) scanning = scanOnce().finally(() => { scanning = null; });
    return scanning;
  }
  async function scanOnce() {
    {
      const seen = new Set();
      for (const dir of await candidates()) {
        const info = await readInfo(dir);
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
        if (!seen.has(dir) && d.state !== 'copying') { drives.delete(dir); log('firmware: update drive gone', dir); touch(); }
      }
    }
  }

  function safeName(name) {
    const b = String(name || '').replace(/^.*[\\/]/, '').replace(/[^\w .()+-]/g, '_').slice(0, 100);
    return /\.uf2$/i.test(b) ? b : 'firmware.uf2';
  }

  // Copies a checked file to a drive in update mode. Resolves when the whole file is on the drive.
  async function install(driveId, data, name) {
    const d = drives.get(driveId);
    if (!d) throw new Error('That VRX is no longer in update mode.');
    if (d.state === 'copying') throw new Error('Already copying to this VRX.');
    const chk = UF2.parse(data, name);
    if (!chk.ok) throw new Error(chk.problem);
    const info = await readInfo(d.path);
    if (!info || !/Board-ID:\s*RPI-RP2\b/i.test(info)) { drives.delete(driveId); touch(); throw new Error('That VRX is no longer in update mode.'); }
    const dest = path.join(d.path, safeName(name));
    Object.assign(d, { state: 'copying', progress: 0, file: name, error: '' });
    touch();
    log('firmware: copying', name, '(' + data.length + ' bytes, version ' + (chk.version || '?') + ') to', dest);
    let written = 0;
    const CHUNK = 64 * 1024;
    let fh = null;
    try {
      fh = await fsp.open(dest, 'w');
      while (written < data.length) {
        const n = Math.min(CHUNK, data.length - written);
        const r = await fh.write(data, written, n, written);
        written += r.bytesWritten;
        // Push the data to the drive as it goes, so the progress shown is real.
        if (written % (CHUNK * 4) === 0 || written === data.length) await fh.sync();
        d.progress = written / data.length;
        touch();
      }
    } catch (e) {
      // The chip restarts as soon as it has every block, so the very end of a copy can fail after all the data went.
      if (written < data.length) {
        drives.delete(driveId); touch();
        log('firmware: copy failed after', written, 'of', data.length, 'bytes:', e.message);
        throw new Error('The copy was cut off (' + e.message + '), so the VRX’s firmware may be incomplete. Put it in update mode again (hold A/B and * while turning it on) and install again. If it won’t go into update mode, use the recovery steps in Zaxcom’s VRX manual.');
      }
    } finally {
      if (fh) await fh.close().catch(() => {});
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
      copying: [...drives.values()].some((d) => d.state === 'copying')
    };
  }

  scan();
  setInterval(scan, 1500);
  return { install, unitSeen, unitGone, view, scan };
}

module.exports = { create };
