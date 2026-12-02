/* VRX Editor desktop window (Windows and the Linux AppImage), modelled on Nova Relay's.
   Starts the editor's server (app/server.js, run as plain Node by Electron's own binary) and shows its page in
   its own window: no browser and no Node.js needed on the computer. Closing the window stops everything.
   Options: --simulate [n] (try it with simulated VRX units), --serial COM5 | /dev/ttyACM0, --any-usb. */
'use strict';
const { app, BrowserWindow, Menu, dialog, shell } = require('electron');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const SERVER = path.join(__dirname, 'server', 'server.js');
const DATA = process.platform === 'win32' ? path.join(app.getPath('appData'), 'VRX Editor')
  : path.join(process.env.XDG_CONFIG_HOME || path.join(app.getPath('home'), '.config'), 'vrx-editor');
const LOG = path.join(DATA, 'app.log');
const PORTFILE = path.join(DATA, 'port');
const WINFILE = path.join(DATA, 'window.json');
let server = null, win = null, quitting = false, url = '';
// Self-test (the release checks): VRX_SELFTEST_WALK=test/ui_walk.js VRX_SELFTEST_PICK=a.uf2 VRX_SELFTEST_OUT=result.txt
const SELFTEST = process.env.VRX_SELFTEST_WALK ? { walk: process.env.VRX_SELFTEST_WALK, pick: process.env.VRX_SELFTEST_PICK || '', out: process.env.VRX_SELFTEST_OUT || '' } : null;

app.setName('VRX Editor');
if (process.platform === 'win32') app.setAppUserModelId('com.gfssound.vrxeditor');
if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

// Only the editor's own options are passed on to the server (Electron and the AppImage add their own).
function serverOptions(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--simulate') { out.push(a); if (/^\d+$/.test(argv[i + 1] || '')) out.push(argv[++i]); }
    else if (a === '--serial' && argv[i + 1]) out.push(a, argv[++i]);
    else if (a === '--any-usb' || a === '--no-trace') out.push(a);
  }
  return out;
}

function tail(file, n) { try { const s = fs.readFileSync(file, 'utf8'); return s.slice(-n); } catch (e) { return ''; } }

function startServer() {
  fs.mkdirSync(DATA, { recursive: true });
  try { fs.unlinkSync(PORTFILE); } catch (e) { /* none */ }
  const args = [SERVER, '--no-open', '--port', '8095', '--data', DATA, '--port-file', PORTFILE, '--log', LOG,
    '--exit-with', String(process.pid), ...serverOptions(process.argv.slice(1))];
  server = spawn(process.execPath, args, {
    env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1' }), cwd: path.dirname(SERVER),
    stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true
  });
  let err = '';
  server.stderr.on('data', (d) => { err += d; });
  server.on('exit', (code) => {
    server = null;
    if (quitting) return;
    dialog.showErrorBox('VRX Editor stopped', 'The editor\'s server stopped (code ' + code + ').\n\n' + (err || tail(LOG, 1500)).slice(-1500) + '\n\nLog: ' + LOG);
    app.quit();
  });
}

function waitForPort(ms) {
  return new Promise((resolve, reject) => {
    const end = Date.now() + ms;
    (function check() {
      let port = '';
      try { port = fs.readFileSync(PORTFILE, 'utf8').trim(); } catch (e) { /* not yet */ }
      if (port) {
        return http.get('http://127.0.0.1:' + port + '/api/ping', (r) => { r.resume(); resolve('http://127.0.0.1:' + port + '/'); })
          .on('error', () => (Date.now() > end ? reject(new Error('no answer')) : setTimeout(check, 150)));
      }
      if (!server || Date.now() > end) return reject(new Error('The editor\'s server did not start. Details are in ' + LOG));
      setTimeout(check, 100);
    })();
  });
}

function loadWindowState() { try { return JSON.parse(fs.readFileSync(WINFILE, 'utf8')); } catch (e) { return {}; } }
function saveWindowState() {
  if (!win) return;
  try { fs.writeFileSync(WINFILE, JSON.stringify(Object.assign(win.getNormalBounds(), { maximized: win.isMaximized() }))); } catch (e) { /* ignore */ }
}

async function start() {
  startServer();
  url = await waitForPort(15000);
  const st = loadWindowState();
  win = new BrowserWindow({
    width: st.width || 1300, height: st.height || 900, x: st.x, y: st.y, minWidth: 900, minHeight: 600,
    title: 'VRX Editor', backgroundColor: '#1a1b1d', icon: path.join(__dirname, 'icon.png'), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  if (st.maximized) win.maximize();
  // Links that leave the editor open in the web browser, never inside the app.
  win.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) shell.openExternal(u); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, u) => { if (!u.startsWith(url)) { e.preventDefault(); if (/^https?:/.test(u)) shell.openExternal(u); } });
  win.on('close', saveWindowState);
  win.on('closed', () => { win = null; });
  if (SELFTEST) watchForSelfTest(win.webContents);
  await win.loadURL(url);
  if (SELFTEST) selfTest().catch((e) => finishSelfTest(['FAIL self-test stopped: ' + (e && e.stack || e)]));
}

// ---- Self-test: runs test/ui_walk.js in this window, then every menu item, and writes what happened ----
const st = { problems: [], notes: [], pickN: 0 };
function watchForSelfTest(wc) {
  wc.on('render-process-gone', (e, d) => st.problems.push('page crashed: ' + (d && d.reason)));
  wc.on('unresponsive', () => st.problems.push('page stopped responding'));
  wc.on('did-fail-load', (e, code, desc, u) => st.problems.push('page failed to load: ' + desc + ' ' + u));
  wc.on('console-message', (e, level, message) => {
    if (/^__VRX_PICK__ /.test(message)) return clickAt(wc, JSON.parse(message.slice(13)));
    if (level >= 3) st.problems.push('console error: ' + message);
  });
  process.on('uncaughtException', (e) => st.problems.push('app error: ' + (e && e.stack || e)));
}
// A real mouse click (a scripted click can't open a file window); the file window is answered with the test file.
async function clickAt(wc, p) {
  try {
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
    await wc.debugger.sendCommand('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  } catch (e) { st.problems.push('clicking Choose: ' + e.message); }
}
function menuItem(label) {
  let found = null;
  (function walk(m) { m.items.forEach((i) => { if (i.label === label) found = found || i; if (i.submenu) walk(i.submenu); }); })(Menu.getApplicationMenu());
  return found;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function selfTest() {
  const wc = win.webContents, out = [];
  const js = (code) => wc.executeJavaScript(code);
  const ok = (c, m) => out.push((c ? 'PASS ' : 'FAIL ') + m);
  wc.debugger.attach('1.3');
  await wc.debugger.sendCommand('Page.enable');
  await wc.debugger.sendCommand('DOM.enable');
  await wc.debugger.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
  wc.debugger.on('message', (e, method, params) => {
    if (method !== 'Page.fileChooserOpened') return;
    const picks = SELFTEST.pick.split('|'), file = picks[Math.min(st.pickN++, picks.length - 1)];
    st.notes.push('file window opened by a real click on Choose; answered with ' + path.basename(file));
    wc.debugger.sendCommand('DOM.setFileInputFiles', { files: [file], backendNodeId: params.backendNodeId }).catch((err) => st.problems.push('giving the file: ' + err.message));
  });
  await js(fs.readFileSync(SELFTEST.walk, 'utf8'));
  out.push(await js('window.__vrxWalk({ pickVia: "console" })'));
  st.notes.forEach((n) => out.push('     ' + n));
  const theme = () => js('document.documentElement.getAttribute("data-theme") || "dark"');
  const waitFor = async (code, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (await js(code).catch(() => false)) return true; await sleep(200); } return false; };
  // Menus
  const t0 = await theme();
  menuItem('Daylight Mode').click();
  ok(await waitFor('(document.documentElement.getAttribute("data-theme") || "dark") !== ' + JSON.stringify(t0), 3000), 'menu View › Daylight Mode');
  menuItem('Daylight Mode').click(); await waitFor('(document.documentElement.getAttribute("data-theme") || "dark") === ' + JSON.stringify(t0), 3000);
  menuItem('Check for Updates…').click();
  const DLG = '[...document.querySelectorAll("[role=dialog]")].filter((d) => !/CHECKING/i.test(d.getAttribute("aria-label") || ""))[0]';
  const opened = await waitFor('!!' + DLG, 25000);
  ok(opened, 'menu File › Check for Updates… opens the update window' + (opened ? ': ' + await js(DLG + '.getAttribute("aria-label")') : ''));
  await js('(() => { const d = ' + DLG + '; const b = d && [...d.querySelectorAll("button")].find((x) => /^(Close|Later)$/.test(x.textContent.trim())); if (b) b.click(); })()').catch(() => {});
  ok(await waitFor('!document.querySelector("[role=dialog]")', 3000), 'update window closes');
  menuItem('About VRX Editor').click(); await sleep(2500);
  ok(await js('1 + 1') === 2, 'menu File › About VRX Editor (shown, closed)');
  menuItem('Show Log File').click(); await sleep(1000);
  ok(await js('1 + 1') === 2, 'menu File › Show Log File');
  ok(!!menuItem('Open in Web Browser'), 'menu File › Open in Web Browser present (not opened on the test machine)');
  const tops = Menu.getApplicationMenu().items.map((i) => i.label);
  ok(new Set(tops).size === tops.length, 'menu bar, each menu once: ' + tops.join(' · '));
  wc.reload();
  ok(await waitFor('/VRX CONNECTED/.test(document.body.innerText)', 20000), 'page reloads and connects again');
  const api = await js('fetch("/api/ping").then((r) => r.ok)').catch(() => false);
  ok(api, 'server still answering');
  finishSelfTest(out);
}
function finishSelfTest(out) {
  st.problems.forEach((p) => out.push('FAIL ' + p));
  try { fs.writeFileSync(SELFTEST.out, out.join('\n') + '\n'); } catch (e) { /* nowhere to write */ }
  app.quit();
}

function showAbout() {
  const opts = {
    type: 'info', title: 'About VRX Editor', message: 'VRX Editor ' + app.getVersion(),
    detail: 'For Zaxcom VRX receivers over USB · not made by Zaxcom.\nBy GFS Sound.\n\nSettings, presets and the log are in:\n' + DATA,
    icon: path.join(__dirname, 'icon.png'), buttons: ['OK']
  };
  if (SELFTEST) { const ac = new AbortController(); setTimeout(() => ac.abort(), 1500); opts.signal = ac.signal; } // closes by itself in the self-test
  return dialog.showMessageBox(win || undefined, opts).catch(() => ({}));
}
// The page switches its own colours; the menu just asks it to.
function checkUpdates() { if (win) win.webContents.executeJavaScript('window.VRXEditorUI && window.VRXEditorUI.checkUpdates()').catch(() => {}); }
function toggleTheme() { if (win) win.webContents.executeJavaScript('window.VRXEditorUI && window.VRXEditorUI.toggleTheme()').catch(() => {}); }

Menu.setApplicationMenu(Menu.buildFromTemplate([
  { label: 'File', submenu: [
    { label: 'About VRX Editor', click: showAbout },
    { label: 'Check for Updates…', click: checkUpdates },
    { type: 'separator' },
    { label: 'Open in Web Browser', accelerator: 'CmdOrCtrl+Shift+B', click: () => url && shell.openExternal(url) },
    { label: 'Show Log File', click: () => shell.showItemInFolder(LOG) },
    { type: 'separator' }, { role: 'quit' }] },
  { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  { label: 'View', submenu: [{ label: 'Daylight Mode', accelerator: 'CmdOrCtrl+Shift+L', click: toggleTheme }, { type: 'separator' }, { role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
    { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' }] }
]));

app.whenReady().then(start).catch((e) => { dialog.showErrorBox('VRX Editor could not start', String(e && e.message || e)); app.quit(); });
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => { quitting = true; if (server && server.exitCode == null) server.kill(); });
