// The updater against a stand-in GitHub: version check, What's new, refusals, then this computer's real helper
// (Mac .app swap, Windows folder swap, or Linux AppImage replace) run on a stand-in app.
//   node test/update_test.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, execFileSync } = require('child_process');
const Update = require('../app/update');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrx-upd-'));

// What this computer's copy is, and the file it updates from.
const KIND = process.platform === 'darwin' ? 'mac-arm64' : process.platform === 'win32' ? 'windows-x64' : 'appimage-x86_64';
const NEW = '0.1.7';
const ASSET = { 'mac-arm64': `VRX-Editor-${NEW}-macOS-AppleSilicon.zip`, 'windows-x64': `VRX-Editor-${NEW}-Windows.zip`, 'appimage-x86_64': `VRX-Editor-${NEW}-x86_64.AppImage` }[KIND];

// ---- a stand-in app, and the new version's file ----
let where, assetFile, check;
if (KIND === 'mac-arm64') {
  const mk = (dir, marker) => {
    fs.mkdirSync(path.join(dir, 'Contents', 'Resources', 'app'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'Contents', 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.gfssound.vrxeditor</string></dict></plist>\n');
    fs.writeFileSync(path.join(dir, 'Contents', 'Resources', 'app', 'marker.txt'), marker);
  };
  const apps = path.join(tmp, 'Applications'); fs.mkdirSync(apps);
  const bundle = path.join(apps, 'VRX Editor.app'); mk(bundle, 'old');
  const src = path.join(tmp, 'src'); fs.mkdirSync(src); mk(path.join(src, 'VRX Editor.app'), 'new');
  assetFile = path.join(tmp, ASSET);
  execFileSync('ditto', ['-c', '-k', '--keepParent', path.join(src, 'VRX Editor.app'), assetFile]);
  where = { kind: KIND, bundle };
  check = () => fs.readFileSync(path.join(bundle, 'Contents', 'Resources', 'app', 'marker.txt'), 'utf8') === 'new' && !fs.readdirSync(apps).some((n) => /old-/.test(n));
} else if (KIND === 'windows-x64') {
  const dir = path.join(tmp, 'VRX Editor'); fs.mkdirSync(path.join(dir, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'VRX Editor.exe'), 'old exe'); fs.writeFileSync(path.join(dir, 'resources', 'app.txt'), 'old');
  fs.writeFileSync(path.join(dir, 'keep-me.txt'), 'not in the update');
  const src = path.join(tmp, 'src', `VRX-Editor-${NEW}-Windows`, 'VRX Editor'); fs.mkdirSync(path.join(src, 'resources'), { recursive: true });
  fs.writeFileSync(path.join(src, 'VRX Editor.exe'), 'new exe'); fs.writeFileSync(path.join(src, 'resources', 'app.txt'), 'new');
  fs.writeFileSync(path.join(src, 'resources', 'added.txt'), 'added');
  assetFile = path.join(tmp, ASSET);
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Compress-Archive -Path '${path.join(tmp, 'src', `VRX-Editor-${NEW}-Windows`)}' -DestinationPath '${assetFile}'`]);
  where = { kind: KIND, dir };
  check = () => fs.readFileSync(path.join(dir, 'VRX Editor.exe'), 'utf8') === 'new exe' && fs.readFileSync(path.join(dir, 'resources', 'app.txt'), 'utf8') === 'new'
    && fs.existsSync(path.join(dir, 'resources', 'added.txt')) && fs.existsSync(path.join(dir, 'keep-me.txt'));
} else {
  const img = path.join(tmp, 'VRX-Editor.AppImage');
  fs.writeFileSync(img, '\x7fELF old', { mode: 0o755 });
  assetFile = path.join(tmp, ASSET); fs.writeFileSync(assetFile, '\x7fELF new appimage');
  where = { kind: KIND, img };
  check = () => fs.readFileSync(img, 'utf8') === '\x7fELF new appimage' && (fs.statSync(img).mode & 0o111) !== 0 && !fs.existsSync(img + '.new');
}

// ---- a stand-in GitHub ----
const releases = [
  { tag_name: 'v' + NEW, draft: false, prerelease: false, html_url: 'https://example.invalid/r/' + NEW, body: '- Faster writes\n- **Daylight mode**\n\n### Downloads\n- Mac: x', assets: [] },
  { tag_name: 'v0.1.6', draft: false, prerelease: false, body: '- Firmware tab', assets: [] },
  { tag_name: 'v0.1.5', draft: false, prerelease: false, body: '- First with updates', assets: [] },
  { tag_name: 'v0.1.4', draft: false, prerelease: false, body: '- Old', assets: [] }
];
let hits = 0, failDownload = false;
const gh = http.createServer((req, res) => {
  hits++;
  const send = (o) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/repos/gfssound/vrx-editor/releases/latest') return send(releases[0]);
  if (req.url.startsWith('/repos/gfssound/vrx-editor/releases?')) return send(releases);
  if (req.url === '/dl/' + encodeURIComponent(ASSET) || req.url === '/dl/' + ASSET) {
    if (failDownload) { res.writeHead(404); return res.end(); }
    const b = fs.readFileSync(assetFile); res.writeHead(200, { 'Content-Length': b.length }); return res.end(b);
  }
  res.writeHead(404); res.end();
});

(async () => {
  await new Promise((r) => gh.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + gh.address().port;
  process.env.VRX_UPDATE_API = base;
  releases[0].assets = [
    { name: ASSET, browser_download_url: base + '/dl/' + encodeURIComponent(ASSET) },
    { name: 'VRX-Editor-' + NEW + '-something-else.zip', browser_download_url: base + '/nope' }
  ];
  ok(Update.cmpVersion('0.1.10', '0.1.9') === 1 && Update.cmpVersion('v0.1.5', '0.1.5') === 0 && Update.cmpVersion('0.2.0', '0.1.99') === 1, 'versions compare as numbers');

  const logs = [];
  const data = path.join(tmp, 'data'); fs.mkdirSync(data);
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  const mk = (build, extra) => Update.create(Object.assign({ log: (...a) => logs.push(a.join(' ')), touch: () => {}, appDir: tmp, dataDir: data,
    build, where, waitPids: [sleeper.pid], openUrl: (u) => logs.push('OPEN ' + u) }, extra || {}));

  // Up to date
  let U = mk({ version: NEW, kind: KIND });
  let v = await U.check(false);
  ok(!v.available && v.latest === NEW && v.current === NEW, 'same version: up to date');

  // Older copy: update available with What's new for every newer version
  U = mk({ version: '0.1.5', kind: KIND });
  v = await U.check(false);
  ok(v.available && v.latest === NEW && v.current === '0.1.5' && v.canInstall, 'older copy: ' + NEW + ' available, can install');
  ok(JSON.stringify(v.notes.map((n) => n.version)) === JSON.stringify([NEW, '0.1.6']) && v.notes[0].lines.join('|') === 'Faster writes|Daylight mode',
    'What’s new lists ' + NEW + ' and 0.1.6, without the Downloads section: ' + JSON.stringify(v.notes));

  // A copy with no version stamp: no quiet check at launch, but a manual one works
  const before = hits;
  v = await mk({}).check(false);
  ok(hits === before && !v.available, 'no stamp: launch check skipped');
  v = await mk({}).check(true);
  ok(v.available, 'no stamp: manual check still offers the newest');

  // Busy refuses
  const busyU = mk({ version: '0.1.5', kind: KIND }, { isBusy: () => 'A firmware copy to a VRX is running.' });
  await busyU.check(false);
  let err = ''; await busyU.install(false).catch((e) => { err = e.message; });
  ok(/firmware copy/.test(err), 'busy: refused (' + err + ')');

  // A copy that can't replace itself opens the release page instead
  const cant = mk({ version: '0.1.5', kind: KIND }, { where: Object.assign({}, where, { why: 'Can’t write here.' }) });
  await cant.check(false);
  const r0 = await cant.install(false);
  ok(r0.opened && logs.includes('OPEN ' + r0.opened), 'can’t update itself: opens the download page');

  // Download fails: nothing changes
  failDownload = true; err = '';
  await U.install(false).catch((e) => { err = e.message; });
  ok(/didn’t install/.test(err) && /hasn’t changed/.test(err), 'failed download: this copy hasn’t changed');
  failDownload = false;

  // The real helper for this computer
  v = await U.check(false);
  const r = await U.install(false);
  ok(r.status === 'restarting', 'downloaded, helper started; app would now close');
  const statusFile = path.join(data, 'update', 'status.txt');
  await sleep(1200);
  ok(!check(), 'helper waits while the app is still running');
  sleeper.kill();
  let st = '';
  for (let i = 0; i < 300; i++) { try { st = fs.readFileSync(statusFile, 'utf8').trim(); } catch (e) { /* not yet */ } if (/^(done|failed)/.test(st)) break; await sleep(100); }
  ok(st === 'done', 'helper says: ' + st);
  if (st !== 'done') { try { console.log('--- helper.log ---\n' + fs.readFileSync(path.join(data, 'update', 'helper.log'), 'utf8')); } catch (e) { console.log('(no helper.log)'); } try { console.log('--- files ---\n' + fs.readdirSync(path.join(data, 'update')).join('\n')); } catch (e) { /* none */ } }
  if (st !== 'done' && KIND === 'windows-x64') {
    // Run the same helper again in the foreground and show everything PowerShell says.
    const d = path.join(data, 'update');
    const r = require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(d, 'update.ps1'),
      '-Status', path.join(d, 'status2.txt'), '-Zip', path.join(d, ASSET), '-AppDir', where.dir, '-Pids', '', '-NoLaunch'], { encoding: 'utf8', timeout: 120000 });
    console.log('--- foreground run: exit', r.status, r.error ? r.error.message : '', '\nstdout:', r.stdout, '\nstderr:', r.stderr);
    try { console.log('status2:', fs.readFileSync(path.join(d, 'status2.txt'), 'utf8')); } catch (e) { console.log('(no status2)'); }
    // Which ways of starting a background PowerShell actually run here?
    const probe = path.join(d, 'probe.ps1');
    fs.writeFileSync(probe, "param([string]$Out) [IO.File]::WriteAllText($Out, 'ran')\r\n");
    const ways = {
      detachedIgnore: (o) => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe, '-Out', o], { detached: true, stdio: 'ignore', windowsHide: true }),
      detachedFiles: (o) => { const f = fs.openSync(o + '.log', 'a'); return spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe, '-Out', o], { detached: true, stdio: ['ignore', f, f], windowsHide: true }); },
      detachedHiddenStyle: (o) => spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', probe, '-Out', o], { detached: true, stdio: 'ignore', windowsHide: true }),
      cmdStart: (o) => spawn('cmd.exe', ['/c', 'start', '""', '/b', 'powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', probe, '-Out', o], { detached: true, stdio: 'ignore', windowsHide: true })
    };
    for (const k of Object.keys(ways)) { const o = path.join(d, 'probe-' + k + '.txt'); try { ways[k](o).unref(); } catch (e) { console.log('probe', k, 'spawn error', e.message); } }
    const t0 = Date.now(); while (Date.now() - t0 < 15000) { await sleep(500); }
    for (const k of Object.keys(ways)) console.log('probe', k, fs.existsSync(path.join(d, 'probe-' + k + '.txt')) ? 'RAN' : 'did not run');
    console.log('--- update.ps1 first lines ---\n' + fs.readFileSync(path.join(d, 'update.ps1'), 'utf8').split('\n').slice(0, 4).join('\n'));
  }
  ok(check(), 'app swapped for the new version (' + KIND + ')');
  ok(U.lastResult() === 'done', 'next start can read the result');

  gh.close();
  console.log(fails ? fails + ' FAILED' : 'all update checks pass');
  process.exit(fails ? 1 : 0);
})().catch((e) => { console.log('FAIL ' + e.stack); process.exit(1); });
