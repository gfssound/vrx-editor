// Updates from GitHub, after Card Pull's updater: every push to main is built for every platform and released as the
// next version (v0.1.5, v0.1.6, …; .github/workflows/release.yml), and every build knows its version (build.json).
// An update means "GitHub's newest release has a higher version than mine". No server of our own and no sign-in:
// the repository is public.
//
// Check: GET /repos/<repo>/releases/latest; What's new: the notes of every release newer than mine (GET /releases).
// Install: the app downloads its own platform's file, then a small helper that outlives the app waits for it to quit,
// swaps the files (putting the old ones back on failure) and starts the new copy. Settings live outside the app's
// files, so they survive. When the app can't replace itself, it opens the download page instead.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const REPO = process.env.VRX_UPDATE_REPO || 'gfssound/vrx-editor';
// VRX_UPDATE_API points the check at a stand-in GitHub (tests); read at each check.
const api = () => (process.env.VRX_UPDATE_API || 'https://api.github.com').replace(/\/$/, '');
const RELEASES_PAGE = 'https://github.com/' + REPO + '/releases/latest';
// The file each kind of copy updates from, in every release (VRX-Editor-<version>-…).
const ASSETS = {
  'mac-arm64': /^VRX-Editor-[\d.]+-macOS-AppleSilicon\.zip$/,
  'mac-x64': /^VRX-Editor-[\d.]+-macOS-Intel\.zip$/,
  'windows-x64': /^VRX-Editor-[\d.]+-Windows\.zip$/,
  'appimage-x86_64': /^VRX-Editor-[\d.]+-x86_64\.AppImage$/
};
// "0.1.10" > "0.1.9"
function cmpVersion(a, b) {
  const x = String(a).replace(/^v/, '').split('.').map(Number), y = String(b).replace(/^v/, '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d > 0 ? 1 : -1; }
  return 0;
}
const MAC_BUNDLE_ID = 'com.gfssound.vrxeditor';

function readBuild(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, 'build.json'), 'utf8')); } catch (e) { return {}; }
}
function noteLinesFull(body) {
  const out = [];
  for (const l of String(body || '').split(/\r?\n/)) {
    if (/^#{1,6}\s*Downloads/i.test(l)) break;
    if (/^#{1,6}\s/.test(l) || !l.trim()) continue;
    out.push(l.replace(/^\s*[-*]\s+/, '').replace(/\*\*/g, '').replace(/`/g, '').trim());
  }
  return out;
}

// Which kind of copy this is, and whether it can replace itself.
function whereAmI(appDir, build) {
  const kind = build.kind || '';
  if (kind.startsWith('mac')) {
    const bundle = path.resolve(appDir, '..', '..', '..');
    if (!/\.app$/.test(bundle)) return { kind, why: 'This copy isn’t inside VRX Editor.app.' };
    let arch = process.arch;
    if (arch === 'x64') { try { if (require('child_process').execFileSync('sysctl', ['-n', 'sysctl.proc_translated']).toString().trim() === '1') arch = 'arm64'; } catch (e) { /* Intel Mac */ } }
    const k = 'mac-' + arch;
    if (bundle.includes('/AppTranslocation/')) return { kind: k, bundle, why: 'macOS is running VRX Editor from a temporary place (it was opened outside Applications). Move VRX Editor to your Applications folder, open it from there, and update again.' };
    try { fs.accessSync(path.dirname(bundle), fs.constants.W_OK); } catch (e) { return { kind: k, bundle, why: 'VRX Editor can’t write to the folder it’s in (' + path.dirname(bundle) + ').' }; }
    return { kind: k, bundle };
  }
  if (kind === 'windows-x64') {
    const dir = path.dirname(process.execPath);
    if (!/VRX Editor\.exe$/i.test(process.execPath)) return { kind, why: 'This copy isn’t running as VRX Editor.exe.' };
    try { fs.accessSync(dir, fs.constants.W_OK); } catch (e) { return { kind, dir, why: 'VRX Editor can’t write to its folder (' + dir + ').' }; }
    return { kind, dir };
  }
  if (kind === 'appimage-x86_64') {
    const img = process.env.APPIMAGE;
    if (!img) return { kind, why: 'This copy isn’t running as an AppImage.' };
    try { fs.accessSync(path.dirname(img), fs.constants.W_OK); } catch (e) { return { kind, img, why: 'VRX Editor can’t write to the folder its AppImage is in (' + path.dirname(img) + ').' }; }
    return { kind, img };
  }
  return { kind: kind || 'source', why: 'This copy wasn’t built for updating itself.' };
}

// ---------- the helpers (written next to the download, run detached so they outlive the app) ----------
// All three: wait for the app's processes to end (up to 30 s), swap, put the old copy back on failure, start the new copy,
// and write one line of progress to status.txt: "swapping", "done" or "failed <reason>".
const HELPER_SH_MAC = String.raw`#!/bin/bash
# VRX Editor update helper (macOS). Args: status-file zip bundle "pids" [--no-launch]
STATUS="$1"; ZIP="$2"; BUNDLE="$3"; PIDS="$4"; LAUNCH=1; [ "$5" = "--no-launch" ] && LAUNCH=0
say() { echo "$*" > "$STATUS"; }
for i in $(seq 1 300); do alive=0; for p in $PIDS; do kill -0 "$p" 2>/dev/null && alive=1; done; [ $alive = 0 ] && break; sleep 0.1; done
say swapping
TMP="$(mktemp -d)"
if ! ditto -x -k "$ZIP" "$TMP"; then say "failed the download couldn't be unpacked"; rm -rf "$TMP"; [ $LAUNCH = 1 ] && open "$BUNDLE"; exit 1; fi
NEW="$(find "$TMP" -maxdepth 2 -name '*.app' -type d | head -1)"
ID="$(/usr/libexec/PlistBuddy -c 'Print CFBundleIdentifier' "$NEW/Contents/Info.plist" 2>/dev/null)"
if [ -z "$NEW" ] || [ "$ID" != "${MAC_BUNDLE_ID}" ]; then say "failed the download isn't VRX Editor"; rm -rf "$TMP"; [ $LAUNCH = 1 ] && open "$BUNDLE"; exit 1; fi
xattr -dr com.apple.quarantine "$NEW" 2>/dev/null
OLD="$BUNDLE.old-$$"
if mv "$BUNDLE" "$OLD"; then
  if mv "$NEW" "$BUNDLE"; then rm -rf "$OLD"; say done
  else mv "$OLD" "$BUNDLE"; say "failed couldn't put the new copy in place"; fi
else say "failed couldn't move the old copy aside"; fi
rm -rf "$TMP"
[ $LAUNCH = 1 ] && open "$BUNDLE"
exit 0
`;
const HELPER_SH_APPIMAGE = String.raw`#!/bin/sh
# VRX Editor update helper (Linux AppImage). Args: status-file new-appimage target "pids" [--no-launch]
STATUS="$1"; NEW="$2"; TARGET="$3"; PIDS="$4"; LAUNCH=1; [ "$5" = "--no-launch" ] && LAUNCH=0
i=0; while [ $i -lt 300 ]; do alive=0; for p in $PIDS; do kill -0 "$p" 2>/dev/null && alive=1; done; [ $alive = 0 ] && break; sleep 0.1; i=$((i+1)); done
echo swapping > "$STATUS"
chmod 755 "$NEW"
if mv -f "$NEW" "$TARGET"; then echo done > "$STATUS"; else echo "failed couldn't replace $TARGET" > "$STATUS"; rm -f "$NEW"; fi
if [ $LAUNCH = 1 ]; then nohup "$TARGET" >/dev/null 2>&1 & fi
exit 0
`;
const HELPER_PS1 = String.raw`# VRX Editor update helper (Windows). Copies the new files over the app folder, backing up each replaced file first.
param([string]$Status, [string]$Zip, [string]$AppDir, [string]$Pids = '', [switch]$NoLaunch)
$ErrorActionPreference = 'Stop'
function Say($t) { [IO.File]::WriteAllText($Status, $t) }
$ids = @($Pids -split '\s+' | Where-Object { $_ })
for ($i = 0; $i -lt 300; $i++) { if (-not ($ids | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })) { break }; Start-Sleep -Milliseconds 100 }
Say 'swapping'
$exe = Join-Path $AppDir 'VRX Editor.exe'
$tmp = Join-Path ([IO.Path]::GetTempPath()) ('vrx-update-' + [Guid]::NewGuid())
$backup = Join-Path ([IO.Path]::GetTempPath()) ('vrx-backup-' + [Guid]::NewGuid())
try {
  # .NET's own unzip: Expand-Archive can load the wrong module version when started from PowerShell 7.
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($Zip, $tmp)
  $newExe = Get-ChildItem -LiteralPath $tmp -Recurse -Filter 'VRX Editor.exe' | Select-Object -First 1
  if (-not $newExe) { throw "the download isn't VRX Editor" }
  $src = $newExe.Directory.FullName
  $files = Get-ChildItem -LiteralPath $src -Recurse -File
  $done = @()
  try {
    foreach ($f in $files) {
      $rel = $f.FullName.Substring($src.Length).TrimStart('\')
      $dest = Join-Path $AppDir $rel
      $bak = Join-Path $backup $rel
      $ok = $false
      for ($try = 0; $try -lt 20 -and -not $ok; $try++) {
        try {
          if (Test-Path -LiteralPath $dest) { New-Item -ItemType Directory -Force -Path (Split-Path $bak) | Out-Null; Copy-Item -LiteralPath $dest -Destination $bak -Force }
          New-Item -ItemType Directory -Force -Path (Split-Path $dest) | Out-Null
          Copy-Item -LiteralPath $f.FullName -Destination $dest -Force
          $ok = $true
        } catch { Start-Sleep -Milliseconds 500 }
      }
      if (-not $ok) { throw "couldn't replace $rel (is VRX Editor still open?)" }
      $done += $rel
    }
    Say 'done'
  } catch {
    foreach ($rel in $done) { $bak = Join-Path $backup $rel; if (Test-Path -LiteralPath $bak) { Copy-Item -LiteralPath $bak -Destination (Join-Path $AppDir $rel) -Force } }
    throw
  }
} catch {
  Say ('failed ' + $_.Exception.Message)
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $backup -Recurse -Force -ErrorAction SilentlyContinue
}
if (-not $NoLaunch) { Start-Process -FilePath $exe }
`.replace(/\n/g, '\r\n');

function create(opts) {
  const { log, touch, appDir, dataDir, isBusy, appPid, openUrl } = opts;
  const build = opts.build || readBuild(appDir);
  const here = opts.where || whereAmI(appDir, build); // (tests pass where/build/waitPids)
  const st = {
    current: build.version || '', stamped: !!build.version, kind: here.kind,
    canInstall: !here.why && !!ASSETS[here.kind], whyNot: here.why || (ASSETS[here.kind] ? '' : 'There’s no update file for this kind of computer.'),
    status: 'idle', latest: '', available: false, notes: [], error: '', progress: 0, checkedAt: 0, manual: false, releaseUrl: RELEASES_PAGE, assetUrl: '', hasAsset: null
  };
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'VRX-Editor/' + (build.version || '0') };
  async function getJson(url) {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error('GitHub answered ' + r.status + (r.status === 403 ? ' (too many checks this hour; try again later)' : ''));
    return r.json();
  }

  async function check(manual) {
    if (st.status === 'downloading' || st.status === 'installing' || st.status === 'restarting') return view();
    if (!manual && !st.stamped) { log('update: launch check skipped (this copy has no version stamp)'); return view(); }
    Object.assign(st, { status: 'checking', error: '', manual: !!manual }); touch();
    try {
      const rel = await getJson(api() + '/repos/' + REPO + '/releases/latest');
      const latest = String(rel.tag_name || '').replace(/^v/, '');
      if (!/^\d+(\.\d+)*$/.test(latest)) throw new Error('the newest release on GitHub has no version');
      st.latest = latest;
      st.available = !st.stamped || cmpVersion(latest, st.current) > 0;
      const asset = (rel.assets || []).find((a) => ASSETS[here.kind] && ASSETS[here.kind].test(a.name));
      st.hasAsset = !!asset; st.assetUrl = asset ? asset.browser_download_url : ''; st.assetName = asset ? asset.name : '';
      st.releaseUrl = rel.html_url || RELEASES_PAGE;
      st.notes = [];
      if (st.available) {
        // What's new: every release newer than this copy, newest first.
        let list = [rel];
        try { list = await getJson(api() + '/repos/' + REPO + '/releases?per_page=30'); } catch (e) { log('update: release list:', e.message); }
        st.notes = list.filter((r) => !r.draft && !r.prerelease && /^v?\d/.test(r.tag_name || ''))
          .map((r) => ({ version: String(r.tag_name).replace(/^v/, ''), lines: noteLinesFull(r.body).slice(0, 12) }))
          .filter((r) => (!st.stamped || cmpVersion(r.version, st.current) > 0) && cmpVersion(r.version, latest) <= 0)
          .sort((a, b) => cmpVersion(b.version, a.version)).slice(0, 10);
      }
      log('update: this copy', st.current || '(no version)', '· newest', st.latest, st.available ? '· update available' : '· up to date');
      st.status = 'idle';
    } catch (e) {
      Object.assign(st, { status: 'idle', error: manual ? 'Couldn’t check for updates: ' + e.message : '' });
      log('update: check failed:', e.message);
    }
    st.checkedAt = Date.now(); touch();
    return view();
  }

  async function download(url, dest) {
    const r = await fetch(url, { headers: { 'User-Agent': headers['User-Agent'] }, redirect: 'follow', signal: AbortSignal.timeout(10 * 60000) });
    if (!r.ok) throw new Error('download failed (' + r.status + ')');
    const total = Number(r.headers.get('content-length')) || 0;
    const fh = await fsp.open(dest + '.part', 'w');
    let got = 0;
    try {
      for await (const chunk of r.body) {
        await fh.write(chunk); got += chunk.length;
        if (total) { st.progress = got / total; touch(); }
      }
    } finally { await fh.close(); }
    if (total && got !== total) throw new Error('the download was cut short');
    await fsp.rename(dest + '.part', dest);
    return got;
  }

  // Downloads, starts the helper, then closes the app so the helper can swap it. Resolves just before the app quits.
  async function install(launch) {
    if (!st.canInstall) {
      if (openUrl) openUrl(RELEASES_PAGE);
      return Object.assign(view(), { opened: RELEASES_PAGE });
    }
    const busy = isBusy && isBusy();
    if (busy) throw new Error(busy);
    if (st.status === 'downloading' || st.status === 'installing') throw new Error('An update is already being installed.');
    const dir = path.join(dataDir, 'update');
    await fsp.rm(dir, { recursive: true, force: true }); await fsp.mkdir(dir, { recursive: true });
    const statusFile = path.join(dir, 'status.txt');
    if (!st.assetUrl) await check(true);
    if (!st.available) throw new Error('VRX Editor is already up to date.');
    if (!st.assetUrl) { if (openUrl) openUrl(st.releaseUrl); return Object.assign(view(), { opened: st.releaseUrl }); }
    const name = st.assetName;
    Object.assign(st, { status: 'downloading', progress: 0, error: '' }); touch();
    try {
      let file = path.join(dir, name);
      log('update: downloading', st.assetUrl);
      const bytes = await download(st.assetUrl, file);
      log('update: downloaded', bytes, 'bytes');
      const head = Buffer.alloc(4); const fd = fs.openSync(file, 'r'); fs.readSync(fd, head, 0, 4, 0); fs.closeSync(fd);
      const isZip = head[0] === 0x50 && head[1] === 0x4b, isElf = head.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]));
      if (here.kind === 'appimage-x86_64' ? !isElf : !isZip) throw new Error('the download isn’t VRX Editor');
      Object.assign(st, { status: 'installing', progress: 1 }); touch();
      const pids = (opts.waitPids || [appPid, process.pid]).filter(Boolean).join(' ');
      const noLaunch = launch === false ? ['--no-launch'] : [];
      // The helper's own output goes to update/helper.log (kept for a problem report).
      const out = fs.openSync(path.join(dir, 'helper.log'), 'a');
      const io = ['ignore', out, out];
      let child;
      if (here.kind.startsWith('mac')) {
        const h = path.join(dir, 'install.sh');
        fs.writeFileSync(h, HELPER_SH_MAC.replace('${MAC_BUNDLE_ID}', MAC_BUNDLE_ID), { mode: 0o755 });
        child = spawn('/bin/bash', [h, statusFile, file, here.bundle, pids, ...noLaunch], { detached: true, stdio: io });
      } else if (here.kind === 'appimage-x86_64') {
        // The new AppImage waits beside the old one (same disk), so the swap is a rename.
        const next = here.img + '.new';
        await fsp.copyFile(file, next); await fsp.rm(file, { force: true }); file = next;
        const h = path.join(dir, 'update.sh');
        fs.writeFileSync(h, HELPER_SH_APPIMAGE, { mode: 0o755 });
        child = spawn('/bin/sh', [h, statusFile, file, here.img, pids, ...noLaunch], { detached: true, stdio: io });
      } else {
        const h = path.join(dir, 'update.ps1');
        fs.writeFileSync(h, '﻿' + HELPER_PS1);
        // Started through "cmd /c start": a PowerShell started straight from here (detached) doesn't run on Windows
        // (seen on GitHub's Windows machines). Its output goes to helper.log through PowerShell itself.
        const q = (x) => '"' + String(x).replace(/"/g, '') + '"';
        const ps = ['powershell.exe', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', q(h), '-Status', q(statusFile), '-Zip', q(file),
          '-AppDir', q(here.dir), '-Pids', q(pids)].concat(launch === false ? ['-NoLaunch'] : []).join(' ');
        child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', '"start "" /b ' + ps + ' >> ' + q(path.join(dir, 'helper.log')) + ' 2>&1"'],
          { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true });
      }
      child.on('error', (e) => { log('update: helper didn’t start:', e.message); fs.appendFileSync(path.join(dir, 'helper.log'), 'start failed: ' + e.message + '\n'); });
      child.unref();
      fs.closeSync(out);
      if (!fs.existsSync(statusFile)) fs.writeFileSync(statusFile, 'waiting');
      log('update: helper started; closing VRX Editor so it can swap the files');
      st.status = 'restarting'; touch();
      return view();
    } catch (e) {
      Object.assign(st, { status: 'idle', error: 'The update didn’t install: ' + e.message + '. This copy of VRX Editor hasn’t changed.', progress: 0 });
      log('update: failed:', e.message); touch();
      throw new Error(st.error);
    }
  }

  // What the last update's helper wrote (read at the next start).
  function lastResult() {
    try { return fs.readFileSync(path.join(dataDir, 'update', 'status.txt'), 'utf8').replace(/^\ufeff/, '').trim(); } catch (e) { return ''; }
  }
  function view() {
    return { current: st.current, latest: st.latest, available: st.available, notes: st.notes, status: st.status,
      progress: st.progress, error: st.error, manual: st.manual, checkedAt: st.checkedAt, canInstall: st.canInstall && st.hasAsset !== false,
      whyNot: st.whyNot || (st.hasAsset === false ? 'The newest build has no file for this kind of computer yet.' : ''), releaseUrl: RELEASES_PAGE };
  }
  const prev = lastResult();
  if (prev) log('update: last update helper said:', prev);
  return { check, install, view, build, here, lastResult, HELPERS: { HELPER_SH_MAC, HELPER_SH_APPIMAGE, HELPER_PS1 } };
}

module.exports = { create, ASSETS, readBuild, whereAmI, cmpVersion, noteLinesFull, HELPER_SH_MAC, HELPER_SH_APPIMAGE, HELPER_PS1, MAC_BUNDLE_ID };
