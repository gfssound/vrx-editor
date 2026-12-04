/* vrx-link.js: VRX Editor's stand-in for the GuiBridge link, so the same VRX page runs against
 * the local USB server (server.js) instead of the bridge. Same calls the page uses:
 * state.vrx / state.presets, subscribe, connected, vrxWrite, vrxWaitFor, vrxPresets, plus vrxCaps,
 * and for the Firmware tab state.fw, fwCheck, fwNotes, fwInstall. */
(function () {
  'use strict';
  const state = { vrx: null, presets: null, info: null, prefs: {} };
  // Daylight mode: the page's colours switch with data-theme on <html> (tools/theme.py); the choice is kept by the app.
  let theme = 'dark', themeHeldUntil = 0, updOpen = false;
  function applyTheme(t) { theme = t === 'light' ? 'light' : 'dark'; document.documentElement.setAttribute('data-theme', theme); }
  try { applyTheme(window.localStorage.getItem('vrx.theme') || 'dark'); } catch (e) { applyTheme('dark'); }
  const subs = new Set();
  let ok = false, failSince = 0;
  const emit = () => subs.forEach((f) => { try { f(); } catch (e) { console.error(e); } });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function api(path, method, body) {
    const r = await fetch(path, { method: method || 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, cache: 'no-store' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
    return d;
  }
  let presetsHeldUntil = 0;
  async function poll() {
    try {
      const d = await api('/api/state');
      state.vrx = d.vrx; state.portErrors = d.portErrors || []; state.info = { version: d.version, simulate: d.simulate, usb: d.usb };
      if (Date.now() > presetsHeldUntil) state.presets = d.presets;
      state.fw = d.fw || null;
      link.vrxCaps = d.caps;
      state.prefs = d.prefs || {};
      state.update = d.update || null;
      // A newer version: open the update window once per session for that version (it speaks up only then).
      const u = state.update;
      if (u && u.available && u.latest && !u.manual) {
        let seen = ''; try { seen = window.sessionStorage.getItem('vrx.updateShown') || ''; } catch (e) { /* none */ }
        if (seen !== u.latest) { updOpen = true; try { window.sessionStorage.setItem('vrx.updateShown', u.latest); } catch (e) { /* not kept */ } }
      }
      if (d.prefs && d.prefs.theme && Date.now() > themeHeldUntil && d.prefs.theme !== theme) applyTheme(d.prefs.theme);
      ok = true; failSince = 0;
    } catch (e) {
      if (!failSince) failSince = Date.now();
      if (Date.now() - failSince > 3000) ok = false;
    }
    emit();
  }
  const link = {
    state,
    vrxCaps: null,
    waitText: 'Starting VRX Editor…',
    subscribe(f) { subs.add(f); return () => subs.delete(f); },
    connected() { return ok; },
    async vrxWrite(n) {
      const r = await api('/api/write', 'POST', n);
      await poll();
      return r;
    },
    async vrxWaitFor(uuid, check, timeoutMs) {
      const t0 = Date.now();
      while (Date.now() - t0 < (timeoutMs || 15000)) {
        const u = ((state.vrx && state.vrx.vrxs) || []).find((v) => v.uuid === uuid);
        if (u && !u.needsRead && check(u)) return true;
        await sleep(500); await poll();
      }
      return false;
    },
    // Firmware: the check runs here at once (uf2.js); the server checks again and copies the file to the VRX.
    fwCheck(buf, name) { return window.VRXUF2.parse(buf, name); },
    fwNotes(text, version) { return window.VRXUF2.notesFor(text, version); },
    // Zaxcom's download as it is: the server takes the .uf2 and release notes out of the zip.
    async fwUnzip(file) {
      const r = await fetch('/api/firmware/unzip?name=' + encodeURIComponent(file.name), { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: await file.arrayBuffer() });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.error) throw new Error(d.error || 'Couldn’t open ' + file.name + ' (HTTP ' + r.status + ').');
      return d.files.map((f) => {
        const bin = atob(f.b64), u = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
        return { name: f.name, bytes: u.buffer };
      });
    },
    // The last firmware chosen, kept by the app (and in memory for this page), so it's still there after switching
    // tabs, a restart or an app update. Resolves { name, bytes, fromZip, notesName, notesText } or null.
    fwKept() {
      if (!link._kept) {
        link._kept = fetch('/api/firmware/kept', { cache: 'no-store' }).then((r) => r.json()).then((k) => {
          if (!k || !k.b64) return null;
          const bin = atob(k.b64), u = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
          return { name: k.name, bytes: u.buffer, fromZip: k.fromZip || '', notesName: k.notesName || '', notesText: k.notesText || '', keptAt: k.keptAt || '' };
        }).catch(() => null);
      }
      return link._kept;
    },
    fwKeep(k) {
      link._kept = Promise.resolve(Object.assign({}, k));
      const u = new Uint8Array(k.bytes); let bin = '';
      for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
      return fetch('/api/firmware/kept', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: k.name, fromZip: k.fromZip || '', notesName: k.notesName || '', notesText: k.notesText || '', b64: btoa(bin) }) }).catch(() => {});
    },
    // A line for the app's log (what happened to a chosen file), so a problem can be traced afterwards.
    note(text) { fetch('/api/note', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: String(text) }) }).catch(() => {}); },
    async fwInstall(driveId, buf, name) {
      const q = '?drive=' + encodeURIComponent(driveId) + '&name=' + encodeURIComponent(name);
      const r = await fetch('/api/firmware/install' + q, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: buf });
      const d = await r.json().catch(() => ({}));
      await poll();
      if (!r.ok) throw new Error(d.error || 'HTTP ' + r.status);
      return d;
    },
    // Updates (app/update.js): the window in the top bar, File › Check for Updates, Update Now.
    updateOpen() { return updOpen; },
    showUpdate() { updOpen = true; emit(); },
    hideUpdate() { const u = state.update; if (u && (u.status === 'downloading' || u.status === 'installing' || u.status === 'restarting')) return; updOpen = false; emit(); },
    async updateCheck() {
      updOpen = true;
      if (state.update) state.update = Object.assign({}, state.update, { status: 'checking', error: '' });
      emit();
      try { state.update = await api('/api/update/check', 'POST', {}); } catch (e) { state.update = Object.assign({}, state.update || {}, { status: 'idle', error: 'Couldn’t check for updates: ' + e.message }); }
      emit();
    },
    async updateInstall() {
      try { await api('/api/update/install', 'POST', {}); } catch (e) { /* the window shows the server's error */ }
      await poll();
    },
    async updateOpenPage() { await api('/api/update/open', 'POST', {}).catch(() => {}); },
    theme() { return theme; },
    setTheme(t) {
      applyTheme(t); themeHeldUntil = Date.now() + 3000; emit();
      try { window.localStorage.setItem('vrx.theme', theme); } catch (e) { /* not kept */ }
      api('/api/prefs', 'PUT', { theme }).catch(() => {});
    },
    async vrxPresets(presets) {
      await api('/api/presets', 'PUT', { presets });
      state.presets = { presets: JSON.parse(JSON.stringify(presets)) }; presetsHeldUntil = Date.now() + 1500; emit();
    }
  };
  window.GuiBridgeLink = link;
  // For the app's menus (View › Daylight Mode).
  window.VRXEditorUI = { toggleTheme: () => link.setTheme(theme === 'light' ? 'dark' : 'light'), setTheme: (t) => link.setTheme(t), checkUpdates: () => link.updateCheck() };
  poll();
  setInterval(poll, 1000);
})();
