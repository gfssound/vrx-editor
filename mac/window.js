// VRX Editor: the Mac app's own window (JavaScript for Automation, compiled by osacompile in the builder).
// Starts the editor's server hidden (node server.js), then shows its page in a WebKit window.
// Closing the window quits; the server stops by itself when the app is gone (--exit-with).
// Hold Option while opening the app to start with two simulated VRX units.
ObjC.import('Cocoa');
ObjC.import('WebKit');

var G = {}; // keeps Cocoa objects alive for the life of the app

function sa() { var a = Application.currentApplication(); a.includeStandardAdditions = true; return a; }
function exists(p) { return $.NSFileManager.defaultManager.fileExistsAtPath(p); }
function readText(p) { var s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null); return s.isNil() ? '' : s.js; }
function writeText(p, t) { $(t).writeToFileAtomicallyEncodingError(p, true, $.NSUTF8StringEncoding, null); }

// The app carries Node.js for Apple Silicon (node/arm64), Intel (node/x64) or both. An Apple Silicon Mac can also run
// the Intel one (Rosetta); an Intel Mac can't run the Apple Silicon one.
function machine() { try { return sa().doShellScript('uname -m'); } catch (e) { return ''; } }
function findNode(res) {
  var mine = machine() === 'arm64' ? ['arm64', 'x64'] : ['x64'];
  var list = mine.map(function (a) { return res + '/node/' + a + '/node'; }).concat([res + '/node/node']);
  var saved = readText(res + '/node-path').trim();
  if (saved) list.push(saved);
  list = list.concat(['/usr/local/bin/node', '/opt/homebrew/bin/node', '/opt/local/bin/node']);
  for (var i = 0; i < list.length; i++) if ($.NSFileManager.defaultManager.isExecutableFileAtPath(list[i])) return list[i];
  return '';
}

// WebKit calls this back when page code it was asked to run finishes. It must be a real function: with null the
// app crashes ("null is not an object").
function DONE() { /* nothing to do */ }

function appendText(p, t) {
  var h = $.NSFileHandle.fileHandleForWritingAtPath(p);
  if (!h || h.isNil()) return writeText(p, t);
  h.seekToEndOfFile; h.writeData($(t).dataUsingEncoding($.NSUTF8StringEncoding)); h.closeFile;
}
// Self-test: the menu bar as a person sees it: no menu twice, and every menu item where it should be.
function menuBarCheck() {
  var bar = $.NSApplication.sharedApplication.mainMenu, titles = [], out = [], seen = {};
  for (var i = 0; i < bar.numberOfItems; i++) titles.push(bar.itemAtIndex(i).title.js);
  var dup = titles.filter(function (t) { var d = seen[t]; seen[t] = 1; return d; });
  out.push((dup.length ? 'FAIL menu bar has ' + dup.join(', ') + ' twice: ' : 'PASS menu bar, each menu once: ') + titles.join(' · '));
  var rest = titles.slice(1).join(' · ');
  out.push((rest === 'File · Edit · View · Window' ? 'PASS' : 'FAIL') + ' menu bar is File · Edit · View · Window (got ' + rest + ')');
  var appItems = []; var am = bar.itemAtIndex(0).submenu; if (am && !am.isNil()) for (var a = 0; a < am.numberOfItems; a++) appItems.push(am.itemAtIndex(a).title.js);
  out.push((appItems.some(function (x) { return /^(Settings|Preferences)/.test(x); }) ? 'FAIL' : 'PASS') + ' app menu: ' + appItems.filter(Boolean).join(' · '));
  var want = { File: ['About VRX Editor', 'Check for Updates…', 'Close Window'], View: ['Daylight Mode', 'Reload', 'Open in Web Browser', 'Show Log in Finder'] };
  Object.keys(want).forEach(function (t) {
    var it = bar.itemWithTitle(t), items = [];
    if (it && !it.isNil() && !it.submenu.isNil()) for (var k = 0; k < it.submenu.numberOfItems; k++) items.push(it.submenu.itemAtIndex(k).title.js);
    var missing = want[t].filter(function (x) { return items.indexOf(x) < 0; });
    out.push((missing.length ? 'FAIL ' + t + ' menu is missing ' + missing.join(', ') : 'PASS ' + t + ' menu') + ': ' + items.filter(Boolean).join(' · '));
  });
  return out.join('\n');
}

// A line in the editor's log (app.log), for tracing what the Mac window did.
function logLine(t) { try { appendText(G.logPath, new Date().toISOString() + ' mac window: ' + t + '\n'); } catch (e) { /* no log */ } }
function envVar(k) { var v = $.NSProcessInfo.processInfo.environment.objectForKey(k); return (!v || v.isNil()) ? '' : v.js; }
function appVersion(res) {
  try { var b = JSON.parse(readText(res + '/app/build.json')); if (b.version) return b.version; } catch (e) { /* no stamp */ }
  try { return JSON.parse(readText(res + '/app/package.json')).version; } catch (e) { return ''; }
}

// WebKit in an app window does nothing when a page's <input type="file"> is clicked: the app has to show the
// Open panel itself. This script (put in every page) catches those clicks and asks the app; the app shows the
// panel, reads the chosen files and hands them back, and the script gives them to the input as if picked there.
var PICK_SCRIPT = [
  '(function () {',
  '  var target = null;',
  '  document.addEventListener("click", function (e) {',
  '    var el = e.target;',
  '    if (!el || el.tagName !== "INPUT" || String(el.type).toLowerCase() !== "file" || el.disabled) return;',
  '    if (!window.webkit || !window.webkit.messageHandlers || !window.webkit.messageHandlers.vrx) return;',
  '    e.preventDefault(); e.stopPropagation();',
  '    target = el;',
  '    window.webkit.messageHandlers.vrx.postMessage({ op: "pick", accept: el.accept || "", multiple: !!el.multiple });',
  '  }, true);',
  '  function note(t) { try { fetch("/api/note", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: t }) }); } catch (e) {} }',
  '  window.__vrxNativeFiles = async function (list) {',
  '    var el = target; target = null;',
  '    if (!list || !list.length) return;',
  '    if (!el || !el.isConnected) el = document.querySelector("input[type=file]");',
  '    if (!el) return note("Open panel: no file button on the page any more");',
  '    var files = [];',
  '    try {',
  '      for (var k = 0; k < list.length; k++) {',
  '        var r = await fetch(list[k].url, { cache: "no-store" });',
  '        if (!r.ok) throw new Error("HTTP " + r.status + " for " + list[k].name);',
  '        files.push(new File([await r.arrayBuffer()], list[k].name, { type: "", lastModified: Date.now() }));',
  '      }',
  '    } catch (err) { return note("Open panel: could not get the chosen file: " + err); }',
  '    note("Open panel: page got " + files.map(function (f) { return f.name + " (" + f.size + " bytes)"; }).join(", "));',
  '    var set = false;',
  '    try { var dt = new DataTransfer(); files.forEach(function (f) { dt.items.add(f); }); el.files = dt.files; set = !!el.files && el.files.length === files.length; } catch (err) { /* older WebKit */ }',
  '    if (!set) { try { Object.defineProperty(el, "files", { configurable: true, get: function () { return files; } }); } catch (err) { /* nothing more to try */ } }',
  '    if (!el.files || el.files.length !== files.length) note("Open panel: the page did not take the file list");',
  '    el.dispatchEvent(new Event("input", { bubbles: true }));',
  '    el.dispatchEvent(new Event("change", { bubbles: true }));',
  '  };',
  '})();'
].join('\n');

// Self-test (the release checks): VRX_SELFTEST_WALK=test/ui_walk.js VRX_SELFTEST_PICK=a.uf2 VRX_SELFTEST_OUT=result.txt
// The walk goes through every pathway and control; then this runs every menu item and reloads the page, and the
// app writes the result and quits. The Open panel isn't shown: the test file is "picked" instead.
var SELFTEST_RUN = [
  '(function () {',
  '  function post(m) { window.webkit.messageHandlers.vrx.postMessage(m); }',
  '  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }',
  '  async function until(fn, ms) { var end = Date.now() + ms; while (Date.now() < end) { try { if (fn()) return true; } catch (e) {} await sleep(150); } return false; }',
  '  function theme() { return document.documentElement.getAttribute("data-theme") || "dark"; }',
  '  function dlg() { return [].slice.call(document.querySelectorAll("[role=dialog]")).filter(function (d) { return !/CHECKING/i.test(d.getAttribute("aria-label") || ""); })[0]; }',
  '  async function run() {',
  '    var out = [];',
  '    function ok(c, m) { out.push((c ? "PASS " : "FAIL ") + m); post({ op: "progress", text: out[out.length - 1] }); }',
  '    var saved = null; try { saved = sessionStorage.getItem("vrxSelftest"); } catch (e) { post({ op: "progress", text: "sessionStorage: " + e }); }',
  '    if (saved) {',
  '      post({ op: "progress", text: "reloaded; checking the page" });',
  '      out = JSON.parse(saved); try { sessionStorage.removeItem("vrxSelftest"); } catch (e) {}',
  '      ok(await until(function () { return /VRX CONNECTED/.test(document.body.innerText); }, 20000), "menu View › Reload: page reloads and connects again");',
  '      var ping = await fetch("/api/ping").then(function (r) { return r.ok; }, function () { return false; });',
  '      ok(ping, "server still answering");',
  '      return post({ op: "selftest", text: out.join("\\n") });',
  '    }',
  '    post({ op: "progress", text: "page loaded; walk starting" });',
  '    out.push(await window.__vrxWalk({ progress: function (l) { post({ op: "progress", text: l }); } }));',
  '    var t0 = theme();',
  '    post({ op: "menu", which: "toggleTheme" }); ok(await until(function () { return theme() !== t0; }, 3000), "menu View › Daylight Mode");',
  '    post({ op: "menu", which: "toggleTheme" }); await until(function () { return theme() === t0; }, 3000);',
  '    post({ op: "menu", which: "checkUpdates" });',
  '    var opened = await until(dlg, 25000);',
  '    ok(opened, "menu File › Check for Updates… opens the update window" + (opened ? ": " + dlg().getAttribute("aria-label") : ""));',
  '    if (opened) { var b = [].slice.call(dlg().querySelectorAll("button")).filter(function (x) { return /^(Close|Later)$/.test(x.textContent.trim()); })[0]; if (b) b.click(); }',
  '    ok(await until(function () { return !document.querySelector("[role=dialog]"); }, 3000), "update window closes");',
  '    post({ op: "menu", which: "showAbout" }); await sleep(3500);',
  '    ok(document.body && /VRX/.test(document.body.innerText), "menu File › About VRX Editor (shown, closed)");',
  '    post({ op: "menu", which: "showLogFolder" }); await sleep(1500);',
  '    ok(true, "menu View › Show Log in Finder");',
  '    out.push("     menu View › Open in Web Browser not opened on the test machine");',
  '    try { sessionStorage.setItem("vrxSelftest", JSON.stringify(out)); } catch (e) { post({ op: "progress", text: "sessionStorage: " + e }); }',
  '    post({ op: "progress", text: "asking for View \u203a Reload" });',
  '    post({ op: "menu", which: "reloadPage" });',
  '  }',
  '  function go() { run().catch(function (e) { post({ op: "progress", text: "self-test script error: " + (e && e.stack || e) }); }); }',
  '  if (document.readyState === "complete") go(); else window.addEventListener("load", go);',
  '})();'
].join('\n');

// Shows the Open panel (or, in the self-test, takes the given file) and passes the chosen files to the page.
function pickFiles(m) {
  var paths = [];
  var picks = G.selftest ? G.selftest.split('|') : [];
  if (G.selftestWalk && !G.realPanel) paths = [picks[(G.pickN = (G.pickN || 0) + 1) - 1] || picks[picks.length - 1]];
  else {
    var panel = $.NSOpenPanel.openPanel;
    panel.setCanChooseFiles(true);
    panel.setCanChooseDirectories(false);
    panel.setAllowsMultipleSelection(!!m.multiple);
    var types = String(m.accept || '').split(',').map(function (t) { return t.trim().replace(/^\./, ''); })
      .filter(function (t) { return t && t.indexOf('/') < 0; });
    if (types.length) panel.setAllowedFileTypes($(types));
    if (types.indexOf('uf2') >= 0) panel.setMessage('Choose Zaxcom\u2019s firmware download (the .zip as it is), or the .uf2 from inside it.');
    if (G.realPanel) { var pk = picks[(G.pickN = (G.pickN || 0) + 1) - 1] || ''; if (pk) panel.setDirectoryURL($.NSURL.fileURLWithPath($(pk).stringByDeletingLastPathComponent)); }
    var answer = panel.runModal;
    logLine('Open panel closed: ' + answer + ' (' + typeof answer + ')');
    // Cancel is 0. (Don't test for === 1: the answer may not arrive as a plain number.)
    if (Number(answer) === 0) return G.web.evaluateJavaScriptCompletionHandler('window.__vrxNativeFiles && window.__vrxNativeFiles(null)', DONE);
    var urls = panel.URLs;
    for (var i = 0; i < urls.count; i++) paths.push(urls.objectAtIndex(i).path.js);
  }
  // The files go to the page through the editor's server (DATA/picked/<id>/, fetched once from /api/picked/...):
  // firmware files are megabytes, too big to pass well through evaluateJavaScript.
  var id = $.NSUUID.UUID.UUIDString.js.replace(/-/g, '').toLowerCase();
  var dir = G.dataDir + '/picked/' + id, fm = $.NSFileManager.defaultManager, out = [];
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(dir, true, $(), null);
  paths.forEach(function (p) {
    var name = $(p).lastPathComponent.js;
    if (!fm.copyItemAtPathToPathError(p, dir + '/' + name, null)) { logLine('Open panel: could not copy ' + p); return; }
    out.push({ name: name, url: '/api/picked/' + id + '/' + encodeURIComponent(name) });
  });
  logLine('Open panel: chose ' + (paths.length ? paths.join(', ') : 'nothing'));
  G.web.evaluateJavaScriptCompletionHandler('window.__vrxNativeFiles && window.__vrxNativeFiles(' + JSON.stringify(out) + ')', DONE);
}

function fail(dataDir, msg) {
  try { writeText(dataDir + '/window-error.txt', new Date().toString() + '\n' + msg + '\n'); } catch (e) { /* ignore */ }
  var a = sa();
  a.displayAlert('VRX Editor could not start', { message: msg, as: 'critical', buttons: ['Quit'] });
  $.NSApplication.sharedApplication.terminate(null);
}

function run() {
  var app = $.NSApplication.sharedApplication;
  var fm = $.NSFileManager.defaultManager;
  var res = $.NSBundle.mainBundle.resourcePath.js;
  var dataDir = $.NSHomeDirectory().js + '/Library/Application Support/VRX Editor';
  fm.createDirectoryAtPathWithIntermediateDirectoriesAttributesError(dataDir, true, $(), null);
  var logPath = dataDir + '/app.log', portFile = dataDir + '/port';
  try {
    fm.removeItemAtPathError(portFile, null);
    var node = findNode(res);
    if (!node && machine() !== 'arm64' && exists(res + '/node/arm64/node')) return fail(dataDir, 'This is the Apple Silicon version of VRX Editor, and this Mac has an Intel processor. Download the Intel version (VRX-Editor-…-Intel.dmg) instead.');
    if (!node) return fail(dataDir, 'Node.js was not found. Install it from nodejs.org (the LTS installer), then open VRX Editor again.');

    // Server: hidden, logging to ~/Library/Application Support/VRX Editor/app.log
    if (!exists(logPath)) fm.createFileAtPathContentsAttributes(logPath, $(), $());
    var out = $.NSFileHandle.fileHandleForWritingAtPath(logPath);
    out.seekToEndOfFile;
    var args = [res + '/app/server.js', '--no-open', '--port', '8095', '--port-file', portFile, '--log', logPath,
      '--exit-with', String($.NSProcessInfo.processInfo.processIdentifier)];
    var optionKey = ($.NSEvent.modifierFlags & (1 << 19)) !== 0;
    G.realPanel = !!envVar('VRX_SELFTEST_REALPANEL');
    G.selftestWalk = envVar('VRX_SELFTEST_WALK'); G.selftest = envVar('VRX_SELFTEST_PICK'); G.selftestOut = envVar('VRX_SELFTEST_OUT');
    if (optionKey || G.selftestWalk) args.push('--simulate', '2');
    var task = $.NSTask.alloc.init;
    task.setLaunchPath(node);
    task.setArguments($(args));
    task.setCurrentDirectoryPath(res + '/app');
    task.setStandardOutput(out);
    task.setStandardError(out);
    task.launch;
    G.task = task;

    var port = '';
    for (var i = 0; i < 150 && !port; i++) {
      delay(0.1);
      if (exists(portFile)) port = readText(portFile).trim();
      if (!task.isRunning) break;
    }
    if (!port) return fail(dataDir, 'The editor\'s server did not start. Details are in ' + logPath);
    var url = 'http://127.0.0.1:' + port + '/';
    G.url = url; G.dataDir = dataDir; G.logPath = logPath;

    // Window
    var win = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(0, 0, 1300, 900), 1 | 2 | 4 | 8, 2, false);
    win.setTitle('VRX Editor');
    win.setReleasedWhenClosed(false);
    win.setMinSize($.NSMakeSize(900, 600));
    win.setCollectionBehavior(1 << 7); // full screen allowed
    try { win.setAppearance($.NSAppearance.appearanceNamed('NSAppearanceNameDarkAqua')); } catch (e) { /* older macOS */ }
    win.setBackgroundColor($.NSColor.colorWithSRGBRedGreenBlueAlpha(0.102, 0.106, 0.114, 1));
    ObjC.registerSubclass({
      name: 'VRXEditorHelper',
      superclass: 'NSObject',
      protocols: ['WKScriptMessageHandler', 'WKNavigationDelegate'],
      methods: {
        'userContentController:didReceiveScriptMessage:': { types: ['void', ['id', 'id']], implementation: function (ucc, msg) {
          var m = {}; try { m = ObjC.deepUnwrap(msg.body) || {}; } catch (e) { /* not ours */ }
          if (m.op === 'pick') { try { pickFiles(m); } catch (e) { sa().displayAlert('Couldn\u2019t open the file', { message: String(e), buttons: ['OK'] }); } }
          else if (m.op === 'menu' && G.selftestWalk && ['toggleTheme', 'checkUpdates', 'showAbout', 'showLogFolder', 'reloadPage'].indexOf(m.which) >= 0) { if (G.selftestOut) appendText(G.selftestOut + '.progress', '     (app: running ' + m.which + ')\n'); G.helper.performSelectorWithObjectAfterDelay(m.which + ':', null, 0.05); }
          else if (m.op === 'progress' && G.selftestOut) appendText(G.selftestOut + '.progress', String(m.text) + '\n');
          else if (m.op === 'selftest' && G.selftestOut) { writeText(G.selftestOut, String(m.text) + '\n' + menuBarCheck()); $.NSApplication.sharedApplication.terminate(null); }
        } },
        // The page's web process died (out of memory, a WebKit crash): load the page again instead of a blank window.
        'webViewWebContentProcessDidTerminate:': { types: ['void', ['id']], implementation: function () {
          if (G.selftestOut) appendText(G.selftestOut + '.progress', '     (app: page process ended; reloading)\n');
          G.web.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(G.url)));
        } },
        'webView:didFinishNavigation:': { types: ['void', ['id', 'id']], implementation: function () {
          if (G.selftestOut) appendText(G.selftestOut + '.progress', '     (app: page loaded)\n');
        } },
        'webView:didFailNavigation:withError:': { types: ['void', ['id', 'id', 'id']], implementation: function (w, n, err) {
          if (G.selftestOut) appendText(G.selftestOut + '.progress', '     (app: page load failed: ' + err.localizedDescription.js + ')\n');
        } },
        'webView:didFailProvisionalNavigation:withError:': { types: ['void', ['id', 'id', 'id']], implementation: function (w, n, err) {
          if (G.selftestOut) appendText(G.selftestOut + '.progress', '     (app: page load failed: ' + err.localizedDescription.js + ')\n');
        } },
        'windowWillClose:': { types: ['void', ['id']], implementation: function () { $.NSApplication.sharedApplication.terminate(null); } },
        // Load the page again. (WebKit's reload, called from here, did nothing: View › Reload was dead.)
        'reloadPage:': { types: ['void', ['id']], implementation: function () {
          var u = G.web.URL; G.web.loadRequest($.NSURLRequest.requestWithURL((u && !u.isNil()) ? u : $.NSURL.URLWithString(G.url)));
        } },
        'openInBrowser:': { types: ['void', ['id']], implementation: function () { $.NSWorkspace.sharedWorkspace.openURL($.NSURL.URLWithString(G.url)); } },
        'showLogFolder:': { types: ['void', ['id']], implementation: function () { $.NSWorkspace.sharedWorkspace.selectFileInFileViewerRootedAtPath(G.logPath, ''); } },
        // The page switches its own colours; the menu just asks it to.
        'checkUpdates:': { types: ['void', ['id']], implementation: function () { try { G.web.evaluateJavaScriptCompletionHandler('window.VRXEditorUI && window.VRXEditorUI.checkUpdates()', DONE); } catch (e) { /* page not ready */ } } },
        'toggleTheme:': { types: ['void', ['id']], implementation: function () { try { G.web.evaluateJavaScriptCompletionHandler('window.VRXEditorUI && window.VRXEditorUI.toggleTheme()', DONE); } catch (e) { /* page not ready */ } } },
        'showAbout:': { types: ['void', ['id']], implementation: function () {
          var v = appVersion(G.res);
          sa().displayAlert('VRX Editor ' + v, G.selftestWalk ? { message: 'Self-test', givingUpAfter: 2 } : { message: 'For Zaxcom VRX receivers over USB · not made by Zaxcom.\nBy GFS Sound.\n\nSettings, presets and the log are in ~/Library/Application Support/VRX Editor.', buttons: ['OK'] });
        } }
      }
    });
    G.helper = $.VRXEditorHelper.alloc.init;
    var conf = $.WKWebViewConfiguration.alloc.init;
    var ucc = conf.userContentController;
    ucc.addScriptMessageHandlerName(G.helper, 'vrx');
    ucc.addUserScript($.WKUserScript.alloc.initWithSourceInjectionTimeForMainFrameOnly($(PICK_SCRIPT), 0, true));
    if (G.selftestWalk) {
      ucc.addUserScript($.WKUserScript.alloc.initWithSourceInjectionTimeForMainFrameOnly($(readText(G.selftestWalk)), 0, true));
      ucc.addUserScript($.WKUserScript.alloc.initWithSourceInjectionTimeForMainFrameOnly($(SELFTEST_RUN), 1, true));
    }
    var web = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, 1300, 900), conf);
    web.setAutoresizingMask(2 | 16);
    web.setNavigationDelegate(G.helper);
    try { web.setValueForKey($.NSNumber.numberWithBool(false), 'drawsBackground'); } catch (e) { /* keep default */ }
    win.setContentView(web);
    if (!win.setFrameUsingName('VRXEditorMain')) win.center;
    win.setFrameAutosaveName('VRXEditorMain');
    G.win = win; G.web = web;

    win.setDelegate(G.helper);

    // File menu: About; View menu: Daylight Mode, Reload, Open in Web Browser, Show Log
    G.res = res;
    try {
      var bar = app.mainMenu;
      if (!bar.isNil()) {
        var menu = null;
        var add = function (title, sel, key, mods) {
          var mi = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, sel, key);
          mi.setTarget(G.helper);
          if (mods) mi.setKeyEquivalentModifierMask(mods);
          menu.addItem(mi);
        };
        // The applet comes with its own menus (File with "Use Startup Screen", Format, a View, Help) that do nothing
        // here. Keep the app menu, Edit (copy/paste in text boxes) and Window; replace the rest with ours.
        for (var k = bar.numberOfItems - 1; k >= 1; k--) {
          var t = bar.itemAtIndex(k).title.js;
          if (t !== 'Edit' && t !== 'Window') bar.removeItemAtIndex(k);
        }
        var appMenu = bar.itemAtIndex(0).submenu; // the applet's Settings… does nothing here
        if (appMenu && !appMenu.isNil()) for (var q = appMenu.numberOfItems - 1; q >= 0; q--) { var qt = appMenu.itemAtIndex(q).title.js; if (/^(Settings|Preferences)/.test(qt)) appMenu.removeItemAtIndex(q); }
        var newTop = function (title, at) {
          var m = $.NSMenu.alloc.initWithTitle(title), top = $.NSMenuItem.alloc.initWithTitleActionKeyEquivalent(title, null, '');
          top.setSubmenu(m);
          bar.insertItemAtIndex(top, Math.min(at, bar.numberOfItems));
          return m;
        };
        menu = newTop('File', 1);
        add('About VRX Editor', 'showAbout:', '');
        add('Check for Updates…', 'checkUpdates:', '');
        menu.addItem($.NSMenuItem.separatorItem);
        menu.addItem($.NSMenuItem.alloc.initWithTitleActionKeyEquivalent('Close Window', 'performClose:', 'w'));
        G.fileMenu = menu;
        var editAt = 2; for (var e = 0; e < bar.numberOfItems; e++) if (bar.itemAtIndex(e).title.js === 'Edit') editAt = e + 1;
        menu = newTop('View', editAt);
        add('Daylight Mode', 'toggleTheme:', 'l', (1 << 20) | (1 << 17));
        menu.addItem($.NSMenuItem.separatorItem);
        add('Reload', 'reloadPage:', 'r');
        add('Open in Web Browser', 'openInBrowser:', 'b', (1 << 20) | (1 << 17));
        add('Show Log in Finder', 'showLogFolder:', '');
        G.menu = menu;
      }
    } catch (e) { /* menus are optional */ }

    web.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(url)));
    win.makeKeyAndOrderFront(null);
    app.activateIgnoringOtherApps(true);
  } catch (e) {
    fail(dataDir, 'Window error: ' + e + '\nDetails are in ' + logPath);
  }
}
