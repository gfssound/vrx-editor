/* VRX Editor UI walk: runs inside the page of a real built app (Mac window, Windows/Linux Electron window) or a
   browser, with two simulated units. It goes down every pathway and checks the result, then clicks every other
   button, toggle and header on every tab, closing any pop-up it opens, and fails on any page error, failed API
   call or a page that stops answering.
   The app shell puts this in the page, calls window.__vrxWalk() and reports the text it returns.
   The shell (or browser test) must answer the firmware file picker with a good VRX-414.uf2, and a stand-in
   RPI-RP2 drive should be offered through VRX_UF2_DIRS. */
(function () {
  if (window.__vrxWalk) return;
  var errors = [], apiBad = [];
  window.addEventListener('error', function (e) { errors.push('page error: ' + (e.message || e) + (e.filename ? ' @' + e.filename + ':' + e.lineno : '')); });
  window.addEventListener('unhandledrejection', function (e) { var r = e.reason; errors.push('unhandled promise: ' + (r && (r.stack || r.message) || r)); });
  var ce = console.error;
  console.error = function () { errors.push('console.error: ' + [].map.call(arguments, String).join(' ')); return ce.apply(console, arguments); };
  var of = window.fetch;
  window.fetch = function (u, o) {
    var what = ((o && o.method) || 'GET') + ' ' + String(u);
    return of.apply(this, arguments).then(function (r) {
      // GitHub may refuse an update check (rate limit, no internet): the page says so, which is fine.
      if (r.status >= 400 && !/\/api\/update\/check/.test(String(u))) apiBad.push(r.status + ' ' + what);
      return r;
    }, function (e) { apiBad.push('no answer: ' + what + ' (' + e + ')'); throw e; });
  };

  window.__vrxWalk = async function (opts) {
    opts = opts || {};
    var out = [], fails = 0, t0 = Date.now();
    function ok(c, m) { out.push((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; if (opts.progress) try { opts.progress(out[out.length - 1]); } catch (e) { /* ignore */ } return c; }
    function note(m) { out.push('     ' + m); if (opts.progress) try { opts.progress(out[out.length - 1]); } catch (e) { /* ignore */ } }
    var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    async function until(fn, ms) { var end = Date.now() + (ms || 8000); while (Date.now() < end) { try { var v = fn(); if (v) return v; } catch (e) { /* not yet */ } await sleep(100); } return null; }
    var norm = function (s) { return String(s || '').replace(/\s+/g, ' ').trim(); };
    var body = function () { return document.body ? document.body.innerText : ''; };
    var has = function (t) { return body().indexOf(t) >= 0; };
    function visible(el) { if (!el || !el.isConnected) return false; var r = el.getBoundingClientRect(); if (!r.width || !r.height) return false; var s = getComputedStyle(el); return s.visibility !== 'hidden' && s.display !== 'none'; }
    function all(sel, root) { return [].slice.call((root || document).querySelectorAll(sel)).filter(visible); }
    function btn(text, root) { return all('button, [role=button]', root).filter(function (b) { return norm(b.textContent) === text; })[0]; }
    function byLabel(label, root) { return all('[aria-label="' + label + '"]', root)[0]; }
    function dialog(name) { return all('[role=dialog]').filter(function (d) { return !name || d.getAttribute('aria-label') === name; })[0]; }
    async function api(p) { var r = await of(p, { cache: 'no-store' }); return r.json(); }
    function state() { return api('/api/state'); }
    function unit(s, sn) { return ((s.vrx && s.vrx.vrxs) || []).filter(function (v) { return v.uuid === sn; })[0] || {}; }
    function click(el, what) { if (!ok(!!el, 'found ' + what)) return false; el.scrollIntoView({ block: 'center' }); el.click(); return true; }
    function setInput(el, v) {
      el.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      el.blur();
    }
    async function tab(name) {
      var t = all('[role=tab]').filter(function (x) { return norm(x.textContent) === name; })[0];
      if (!t) return false;
      if (t.getAttribute('aria-selected') !== 'true') { t.click(); await until(function () { return t.getAttribute('aria-selected') === 'true'; }, 3000); await sleep(200); }
      return true;
    }
    async function closeDialogs() {
      for (var i = 0; i < 10; i++) {
        var d = dialog(); if (!d) return true;
        var name = d.getAttribute('aria-label') || '';
        // Writing / checking: let it finish first
        await until(function () { return !d.isConnected || !/CHECKING|Writing|WRITING/.test(norm(d.innerText).slice(0, 60)) || all('button', d).some(function (b) { return /^(Close|OK|Done)$/.test(norm(b.textContent)); }); }, 20000);
        if (!d.isConnected) continue;
        var c = all('button', d).filter(function (b) { return !b.disabled && (/^(Close|Cancel|Later|OK|Done)$/.test(norm(b.textContent)) || b.getAttribute('aria-label') === 'Close'); })[0];
        if (c) c.click(); else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        await until(function () { return !d.isConnected || !visible(d); }, 3000);
        if (d.isConnected && visible(d)) { ok(false, 'pop-up "' + name + '" would not close'); return false; }
      }
      return !dialog();
    }
    var lastErr = 0, lastApi = 0;
    function checkErrors(where) {
      var e = errors.slice(lastErr), a = apiBad.slice(lastApi); lastErr = errors.length; lastApi = apiBad.length;
      if (e.length || a.length) ok(false, 'errors after ' + where + ': ' + e.concat(a).slice(0, 4).join(' | '));
    }

    // ---- 1. Start ----
    ok(await until(function () { return /2 VRX CONNECTED/.test(body()); }, 20000), 'two simulated units connected');
    ok(await until(function () { return /Loaded from SIM-1001/.test(body()); }, 10000), 'first unit loaded');
    checkErrors('start');

    // ---- 2. Settings: change things, Write to Selected (unit 1 only) ----
    await tab('SETTINGS');
    var pick = function (group, val) { var g = all('[role=group][aria-label="' + group + '"]')[0]; click(g && btn(val, g), group + ' ' + val); };
    pick('Headphone mode', 'STEREO'); pick('Squelch', 'HIGH'); pick('Gain boost', 'ON'); pick('LED', 'DIM');
    var delay = byLabel('Delay (ms)'); if (ok(!!delay, 'delay box')) setInput(delay, '120');
    var f2 = byLabel('Channel 2 frequency'); if (ok(!!f2, 'channel 2 frequency box')) setInput(f2, '216.500');
    await sleep(300);
    if (click(btn('WRITE TO SELECTED…'), 'WRITE TO SELECTED…')) {
      var sel = await until(function () { return dialog('Write to selected units'); }, 3000);
      if (ok(!!sel, 'Write to Selected pop-up opens')) {
        click(btn('Select all', sel), 'Select all'); await sleep(150);
        ok(/2 of 2 selected/.test(norm(sel.innerText)), 'Select all ticks both');
        click(btn('Clear', sel), 'Clear'); await sleep(150);
        ok(/0 of 2 selected/.test(norm(sel.innerText)), 'Clear unticks both');
        var w0 = btn('WRITE', sel); ok(w0 && w0.disabled, 'WRITE is off with nothing ticked');
        var row = all('label, [role=checkbox], button', sel).filter(function (x) { return /SIM-1001/.test(x.textContent) && !/SIM-1002/.test(x.textContent); })[0];
        click(row, 'SIM-1001 in the pop-up'); await sleep(150);
        ok(/1 of 2 selected/.test(norm(sel.innerText)), 'one unit ticked');
        click(btn('WRITE', sel), 'WRITE');
        ok(await until(function () { return /Last written at/.test(body()) && !dialog('Writing to VRX units'); }, 20000), 'write to the selected unit finished');
        await closeDialogs();
        var s1 = await state();
        ok(unit(s1, 'SN1001').hphMode === 'STEREO' && unit(s1, 'SN1001').squelch === 'HIGH' && unit(s1, 'SN1001').led === 'DIM' && String(unit(s1, 'SN1001').delayMs) === '120', 'unit 1 has the new settings (read back from the unit)');
        ok(unit(s1, 'SN1001').channels && unit(s1, 'SN1001').channels[1].frequency === 216500, 'unit 1 channel 2 frequency 216.500');
        ok(unit(s1, 'SN1002').hphMode === 'MONO', 'unit 2 untouched');
      }
    }
    checkErrors('Write to Selected');

    // ---- 3. Write to All ----
    pick('Squelch', 'LOW'); await sleep(200);
    if (click(btn('WRITE TO ALL'), 'WRITE TO ALL')) {
      await sleep(500);
      ok(await until(function () { return !dialog('Writing to VRX units') && /Last written at/.test(body()); }, 25000), 'write to all finished');
      await closeDialogs();
      var s2 = await state();
      ok(unit(s2, 'SN1001').squelch === 'LOW' && unit(s2, 'SN1002').squelch === 'LOW' && unit(s2, 'SN1002').hphMode === 'STEREO', 'both units have the settings');
    }
    checkErrors('Write to All');

    // ---- 4. Presets ----
    if (click(btn('PRESETS'), 'PRESETS')) {
      var pd = await until(function () { return dialog('Presets'); }, 3000);
      if (ok(!!pd, 'Presets pop-up opens')) {
        var nb = all('button', pd).filter(function (b) { return /New preset/.test(b.textContent); })[0];
        if (nb) { nb.click(); await sleep(200); }
        var nameBox = all('input[maxlength="20"]', pd)[0];
        if (ok(!!nameBox, 'preset name box')) setInput(nameBox, 'Walk Test');
        click(btn('Store current', pd), 'Store current'); await sleep(800);
        var ps = (await state()).presets;
        ok(ps && ps.presets && ps.presets.some(function (p) { return p.name === 'Walk Test'; }), 'preset stored');
        // rename it
        var rn = byLabel('Preset name', pd);
        if (ok(!!rn && rn.value === 'Walk Test', 'rename box shows the picked preset\'s name')) {
          setInput(rn, 'Walk Renamed'); await sleep(150);
          click(btn('Rename', pd), 'Rename'); await sleep(800);
          var ps1 = (await state()).presets;
          ok(ps1 && ps1.presets.some(function (p) { return p.name === 'Walk Renamed'; }) && !ps1.presets.some(function (p) { return p.name === 'Walk Test'; }), 'preset renamed (saved)');
          ok(/Renamed "Walk Test" to "Walk Renamed"/.test(norm(pd.innerText)), 'pop-up confirms the rename');
        }
        var item = all('button', pd).filter(function (b) { return /Walk Renamed/.test(b.textContent); })[0];
        if (click(item, 'the stored preset')) {
          await sleep(200);
          click(btn('Recall', pd), 'Recall'); await sleep(500);
          pd = dialog('Presets') || pd;
          if (!dialog('Presets')) { click(btn('PRESETS'), 'PRESETS again'); pd = await until(function () { return dialog('Presets'); }, 3000); item = pd && all('button', pd).filter(function (b) { return /Walk Renamed/.test(b.textContent); })[0]; if (item) item.click(); await sleep(200); }
          if (pd) { click(btn('Delete', pd), 'Delete'); await sleep(800); }
          var ps2 = (await state()).presets;
          ok(!(ps2 && ps2.presets || []).some(function (p) { return p.name === 'Walk Renamed'; }), 'preset deleted');
        }
      }
      await closeDialogs();
    }
    checkErrors('Presets');

    // ---- 5. Unit names ----
    if (await tab('UNIT NAMES')) {
      var nm = byLabel('Name of VRX serial 1002');
      if (ok(!!nm, 'name box for unit 2')) {
        setInput(nm, 'BOOM_OP'); await sleep(200);
        var saves = all('button').filter(function (b) { return norm(b.textContent) === 'SAVE NAME' && !b.disabled; });
        if (click(saves[0], 'SAVE NAME')) {
          var renamed = false;
          for (var ri = 0; ri < 80 && !renamed; ri++) { renamed = unit(await state(), 'SN1002').unitName === 'BOOM_OP'; if (!renamed) await sleep(150); }
          ok(renamed, 'unit 2 renamed (read back)');
        }
      }
    } else ok(false, 'UNIT NAMES tab');
    checkErrors('Unit names');

    // ---- 6. Compare ----
    ok(await tab('COMPARE'), 'COMPARE tab');
    ok(!!all('[role=table]')[0], 'comparison table shown');
    var flagged = function () { return all('[role=cell]').filter(function (c) { return /^Differs from the editor/.test(c.title || ''); }); };
    ok(/match(es)? the editor/.test(body()), 'units match the editor after Write to All: ' + (norm(body()).match(/[^.]*the editor/) || [''])[0].slice(-60));
    await tab('SETTINGS'); pick('Squelch', 'HIGH'); await sleep(200); await tab('COMPARE');
    ok(/1 of \d+ settings differ from the editor/.test(body()) && flagged().length === 2, 'editor change flagged on both units: ' + flagged().map(function (c) { return c.textContent + ' (' + c.title + ')'; }).join(', '));
    ok(all('[role=columnheader]').filter(function (h) { return /1 DIFFER/.test(h.textContent); }).length === 2, 'each unit header says 1 DIFFER');
    await tab('SETTINGS'); pick('Squelch', 'LOW'); await sleep(200); await tab('COMPARE');
    ok(flagged().length === 0 && /match(es)? the editor/.test(body()), 'and back to matching');
    checkErrors('Compare');

    // ---- 7. Daylight mode, both ways ----
    var root = document.documentElement, was = root.getAttribute('data-theme') || 'dark';
    if (click(byLabel('Daylight mode'), 'daylight button')) {
      ok(await until(function () { return (root.getAttribute('data-theme') || 'dark') !== was; }, 2000), 'daylight button switches colours');
      byLabel('Daylight mode').click();
      ok(await until(function () { return (root.getAttribute('data-theme') || 'dark') === was; }, 2000), 'and back');
    }
    checkErrors('Daylight mode');

    // ---- 8. Update window (File › Check for Updates does the same) ----
    if (ok(!!(window.VRXEditorUI && window.VRXEditorUI.checkUpdates), 'update check hook for the menu')) {
      window.VRXEditorUI.checkUpdates();
      var ud = await until(function () { var d = dialog(); return d && /UPDATE|UP TO DATE|CHECK/i.test(d.getAttribute('aria-label') || '') && !/CHECKING/i.test(d.getAttribute('aria-label') || '') ? d : null; }, 25000);
      ok(!!ud, 'update window opens and finishes checking' + (ud ? ': ' + ud.getAttribute('aria-label') : ''));
      if (ud) note('update window says: ' + norm(ud.innerText).slice(0, 140));
      await closeDialogs();
    }
    checkErrors('Update window');

    // ---- 9. Firmware: choose a file through the app's own picker, install on the stand-in drive ----
    if (ok(await tab('FIRMWARE'), 'FIRMWARE tab')) {
      ok(await until(function () { return /FIRMWARE FILE/i.test(body()); }, 3000), 'firmware page shown');
      // 1) Zaxcom's download as it is (.zip with the .uf2, release notes and a .elf), 2) a bare .uf2.
      // How the click reaches the file window: Mac app = a plain click (the app shows its own Open panel);
      // Electron = a real mouse click sent by the app (a scripted click can't open a file window there);
      // browser test = the test sets the file.
      async function choose(what) {
        var inp = document.querySelector('input[type=file]');
        if (!ok(!!inp, 'Choose firmware… button (' + what + ')')) return false;
        var before = body();
        inp.scrollIntoView({ block: 'center' }); await sleep(200);
        if (opts.pickVia === 'console') { var r = inp.getBoundingClientRect(); console.log('__VRX_PICK__ ' + JSON.stringify({ x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) })); }
        else if (opts.pickVia === 'exposed' && window.__vrxPick) await window.__vrxPick();
        else inp.click();
        return true;
      }
      if (await choose('the .zip')) {
        ok(await until(function () { return /Checked: all/i.test(body()) && /from VRX-414\.zip/.test(body()) && !/kept from last time/.test(body()); }, 30000), 'Zaxcom-style .zip chosen: .uf2 taken out of it and checked');
        ok(/4\.14/.test(body()), 'version 4.14 read from the file name');
        ok(/WHAT.S NEW/i.test(body()) && /Walk test entry for 4\.14/.test(body()), 'release notes from the .zip shown');
        if (!/Checked: all/i.test(body())) note('firmware step 1 says: ' + norm(body()).split('FIRMWARE FILE')[1].slice(0, 300));
      }
      if (await choose('the .uf2')) {
        ok(await until(function () { return /Checked: all/i.test(body()) && !/from VRX-414\.zip/.test(body()); }, 30000), 'bare .uf2 chosen through the app\'s picker and checked');
        // it's kept: switch tabs and back
        await tab('SETTINGS'); await tab('FIRMWARE');
        ok(await until(function () { return /Checked: all/i.test(body()); }, 5000), 'chosen firmware still there after switching tabs');
        ok(/4\.14/.test(body()), 'version 4.14 read from the file name');
      }
      if (opts.drive !== false) {
        var inst = await until(function () { return all('button').filter(function (b) { return /^INSTALL 4\.14$/.test(norm(b.textContent)) && !b.disabled; })[0]; }, 12000);
        ok(/VRX in Update Mode/.test(body()), 'update-mode drive labelled "VRX in Update Mode"');
        var tiles = all('button').filter(function (b) { return /^INSTALL 4\.14$/.test(norm(b.textContent)); });
        if (tiles.length > 1) {
          ok(!!all('button').filter(function (b) { return /^INSTALL ON ALL \d+$/.test(norm(b.textContent)); })[0], 'several VRXs in update mode: INSTALL ON ALL shown');
          ok(tiles.every(function (b) { return b.getBoundingClientRect().height >= 50; }), 'several VRXs in update mode: each gets a big Install button (' + tiles.map(function (b) { return Math.round(b.getBoundingClientRect().height); }).join(', ') + ' px)');
        }
        {
          if (!inst) all('button').filter(function (b) { return /INSTALL/.test(b.textContent); }).forEach(function (b) { note('install button: "' + norm(b.textContent) + '" disabled=' + b.disabled + ' title="' + (b.title || '') + '"'); });
          if (!inst) note('firmware page: ' + norm(body()).split('(RP2040)').slice(1).join(' ').slice(0, 700));
          ok(!/as it appears/i.test(body()), 'no auto-install option');
          var allBtn = tiles.length > 1 ? all('button').filter(function (b) { return /^INSTALL ON ALL \d+$/.test(norm(b.textContent)); })[0] : null;
          if (allBtn) {
            ok(/One VRX at a time/.test(body()), 'says one VRX at a time');
            if (click(allBtn, 'INSTALL ON ALL')) {
              ok(await until(function () { return /Copied\. The VRX is restarting with the new firmware/.test(body()); }, 30000), 'firmware copied to the first drive');
              ok(await until(function () { return !/Queued|Copying/.test(body()) && !all('button').some(function (b) { return /^INSTALL 4\.14$/.test(norm(b.textContent)) && !b.disabled; }); }, 60000), 'the queued VRX installed after it, nothing left waiting');
            }
          } else if (click(inst, 'stand-in VRX in update mode, INSTALL 4.14 ready')) ok(await until(function () { return /Copied\. The VRX is restarting with the new firmware/.test(body()); }, 30000), 'firmware copied to the drive');
        }
      }
    }
    checkErrors('Firmware');

    // ---- 10. Every other control on every tab ----
    var SKIP = /^(UPDATE NOW|DOWNLOAD FROM GITHUB|INSTALL.*)$/;
    function key(el) {
      var g = el.closest('[role=group],[role=dialog],[aria-label]');
      return [el.tagName, el.getAttribute('role') || '', el.getAttribute('aria-label') || '', norm(el.textContent).slice(0, 40), g && g !== el ? g.getAttribute('aria-label') || '' : ''].join('|');
    }
    var tabs = all('[role=tab]').map(function (t) { return norm(t.textContent); });
    var clicked = 0;
    for (var ti = 0; ti < tabs.length; ti++) {
      var tn = tabs[ti], seen = {}, n = 0;
      await closeDialogs(); await tab(tn);
      for (var round = 0; round < 300; round++) {
        var els = all('button, [role=button], [role=columnheader][aria-label], input[type=checkbox], input[type=radio], select')
          .filter(function (el) { return !el.disabled && el.getAttribute('role') !== 'tab' && !el.closest('[role=tablist]') && !SKIP.test(norm(el.textContent)) && !seen[key(el)]; });
        if (!els.length) break;
        var el = els[0], k = key(el); seen[k] = 1;
        try {
          if (el.tagName === 'SELECT') { for (var oi = 0; oi < el.options.length; oi++) { el.selectedIndex = oi; el.dispatchEvent(new Event('change', { bubbles: true })); await sleep(80); } }
          else { el.scrollIntoView({ block: 'center' }); el.click(); }
        } catch (e) { ok(false, 'clicking ' + k + ' threw ' + e); }
        n++; clicked++;
        await sleep(180);
        if (dialog()) { await sleep(300); await closeDialogs(); }
        await tab(tn);
        checkErrors(tn + ' › ' + k.replace(/\|+/g, ' ').trim());
      }
      // every text box: put its own value back (runs its handlers without changing anything)
      all('input[type=text], input:not([type]), input[type=number]').forEach(function (b) { if (!b.disabled && !b.readOnly) setInput(b, b.value); });
      await sleep(300);
      checkErrors(tn + ' text boxes');
      note(tn + ': clicked ' + n + ' controls');
    }
    await closeDialogs();
    ok(clicked > 20, 'clicked ' + clicked + ' controls in all');

    // ---- 11. Still alive ----
    var ping = null; try { ping = await of('/api/ping', { cache: 'no-store' }); } catch (e) { /* down */ }
    ok(ping && ping.ok, 'server still answering');
    ok(await tab('SETTINGS') && /VRX CONNECTED/.test(body()), 'page still working');
    ok(errors.length === 0, 'no page errors' + (errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''));
    ok(apiBad.length === 0, 'no failed API calls' + (apiBad.length ? ': ' + apiBad.slice(0, 5).join(' | ') : ''));
    out.push('WALK DONE: ' + fails + ' failed, ' + Math.round((Date.now() - t0) / 1000) + ' s');
    return out.join('\n');
  };
})();
