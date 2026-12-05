/* vrx-sim-link.js: the VRX Editor screen's link, run entirely in the browser for the prototype canvas.
 * Same calls as web/vrx-link.js (state.vrx / state.presets / state.info / state.portErrors, subscribe, connected,
 * vrxWrite, vrxWaitFor, vrxPresets, vrxCaps), but the units are simulated here, with the app's own rules:
 * the checks and messages of app/vrx.js encode(), the read-back compare of differences(), the 1 s write wait,
 * a unit "being read" for a moment after it's plugged in, and the header's port-problem notes.
 * window.GuiBridgeLink.sim drives it (the Simulator panel on the canvas uses it). Not part of the app. */
(function () {
  'use strict';
  var CAPS = {
    delayMs: true, encryption: true, bootAnnounce: true,
    hphMode: ['MONO', 'STEREO', 'BALANCED'], led: ['OFF', 'ON', 'DIM'],
    abButton: ['OFF', 'CHANNEL', 'DELAY', 'ANNOUNCE'], starButton: ['OFF', 'CHANNEL', 'DELAY', 'ANNOUNCE'],
    compander: ['OFF', 'COMPANDER1', 'COMPANDER2'], batteryType: ['NIMH', 'ALKALINE', 'LITHIUM'],
    audioEq: ['NORMAL', 'BOOST_LOW', 'BOOST_HIGH'], gainBoost: true,
    voicePromptsEnable: ['OFF', 'RIGHT', 'LEFT', 'CENTER'], squelch: ['LOW', 'MED', 'HIGH']
  };
  var BOOLS = ['bootAnnounce', 'gainBoost'];
  var LISTS = Object.keys(CAPS).filter(function (k) { return Array.isArray(CAPS[k]); });
  var HINTS = {
    permission: { error: 'could not open /dev/ttyACM0 (Permission denied)', hint: 'No permission for the VRX USB port: run VRX-Editor-x86_64.AppImage --setup-usb once (or add yourself to the dialout group), then unplug and replug the VRX.' },
    busy: { error: 'could not open COM5 (Opening COM5: Access denied)', hint: 'The VRX USB port is in use by another app (quit Zaxcom VRX or another VRX Editor).' },
    other: { error: 'could not open /dev/cu.usbmodem1101 (Input/output error)', hint: 'A VRX USB port could not be used.' }
  };
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  // Same starting values as app/sim.js: odd units 10 channels 215.000–217.000 MHz, even units 8 channels 192–216.975 MHz.
  // Firmware versions of the simulated units (the unit's info line says e.g. "VRX 9.99 sn1001", as in Zaxcom's trace).
  var FW = ['4.12', '4.10A', '4.12', '4.09', '4.12', '4.10A'];
  function makeUnit(serial) {
    var k = serial - 1001, wide = k % 2 === 1;
    var n = wide ? 8 : 10, lo = wide ? 192000 : 215000, hi = wide ? 216975 : 217000, f0 = wide ? 192000 : 215180, step = wide ? 3475 : 180;
    var ch = [];
    for (var i = 0; i < n; i++) ch.push({ channelNumber: i + 1, frequency: f0 + i * step, delayEnable: false, votingEnable: false, channelEnable: i === 0 });
    return {
      uuid: 'SN' + serial, port: 'sim:' + (k + 1), usb: { product: 'simulated VRX' }, info: 'VRX ' + FW[k % FW.length] + ' sn' + serial, error: '',
      unitName: 'SIM-' + serial, unitSerialNum: serial, bootAnnounce: false, hphMode: 'MONO', led: 'ON', abButton: 'CHANNEL',
      starButton: 'ANNOUNCE', compander: 'OFF', batteryType: 'ALKALINE', audioEq: 'NORMAL', gainBoost: false,
      voicePromptsEnable: 'OFF', squelch: 'MED', delayMs: '0', encryption: '000000', channelCount: n, minFreq: lo, maxFreq: hi,
      channels: ch, lastRead: Date.now()
    };
  }

  // app/vrx.js encode(): the same checks, in the same order, with the same messages.
  function apply(u, want) {
    var o = clone(u);
    if (want.unitName !== undefined) {
      var nm = String(want.unitName);
      if (!/^[\x20-\x7e]{1,15}$/.test(nm)) throw new Error('Unit name must be 1-15 plain characters.');
      o.unitName = nm;
    }
    Object.keys(CAPS).forEach(function (k) {
      if (k === 'delayMs' || k === 'encryption') return;
      var v = want[k];
      if (v === undefined || /^VALUE_/.test(String(v))) return;
      if (BOOLS.indexOf(k) >= 0) { if (typeof v !== 'boolean') throw new Error(k + ' must be on or off.'); o[k] = v; }
      else { if (CAPS[k].indexOf(v) < 0) throw new Error(k + ' value ' + v + ' is not supported by this app.'); o[k] = v; }
    });
    if (want.delayMs !== undefined && String(want.delayMs) !== '') {
      var d = Number(want.delayMs);
      if (!(d === Math.floor(d)) || d < 0 || d > 65535) throw new Error('Delay must be a whole number of ms.');
      o.delayMs = String(d);
    }
    if (want.encryption !== undefined) {
      if (!/^[0-9A-Fa-f]{6}$/.test(String(want.encryption))) throw new Error('Encryption must be exactly 6 hex digits.');
      o.encryption = String(want.encryption).toUpperCase();
    }
    var chans = want.channels || [];
    for (var i = 0; i < o.channels.length; i++) {
      var w = chans[i]; if (!w) continue;
      var f = Number(w.frequency);
      if (!(f === Math.floor(f)) || f < o.minFreq || f > o.maxFreq) throw new Error('CH ' + (i + 1) + ' frequency ' + f + ' kHz is outside ' + o.minFreq + '-' + o.maxFreq + ' kHz.');
      o.channels[i] = { channelNumber: i + 1, frequency: f, delayEnable: !!w.delayEnable, votingEnable: !!w.votingEnable, channelEnable: !!w.channelEnable };
    }
    return o;
  }
  // app/vrx.js differences()
  function differences(want, got) {
    var out = [];
    if (want.unitName !== undefined && want.unitName !== got.unitName) out.push('name');
    if (want.delayMs !== undefined && String(want.delayMs) !== '' && String(Number(want.delayMs)) !== got.delayMs) out.push('delayMs');
    if (want.encryption !== undefined && String(want.encryption).toUpperCase() !== got.encryption) out.push('encryption');
    BOOLS.concat(LISTS).forEach(function (k) { if (want[k] !== undefined && !/^VALUE_/.test(String(want[k])) && want[k] !== got[k]) out.push(k); });
    (want.channels || []).forEach(function (w, i) {
      var g = got.channels[i]; if (!g) return;
      ['frequency', 'delayEnable', 'votingEnable', 'channelEnable'].forEach(function (k) { if ((k === 'frequency' ? Number(w[k]) : !!w[k]) !== g[k]) out.push('CH ' + (i + 1) + ' ' + k); });
    });
    return out;
  }
  function changed(before, after) {
    var out = [];
    Object.keys(after).forEach(function (k) {
      if (k === 'channels' || k === 'lastRead') return;
      if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) out.push(k + ' ' + before[k] + ' → ' + after[k]);
    });
    after.channels.forEach(function (c, i) {
      var b = before.channels[i];
      if (c.frequency !== b.frequency) out.push('CH' + (i + 1) + ' ' + (b.frequency / 1000).toFixed(3) + ' → ' + (c.frequency / 1000).toFixed(3) + ' MHz');
      ['channelEnable', 'delayEnable', 'votingEnable'].forEach(function (k) { if (c[k] !== b[k]) out.push('CH' + (i + 1) + ' ' + k.replace('Enable', '') + ' ' + (c[k] ? 'on' : 'off')); });
    });
    return out;
  }

  var units = [];          // {model, reading: until-ms}
  var nextSerial = 1001;
  var ports = [];          // port problems shown in the header
  var opts = { writes: 'confirm', ready: true };
  var events = [];         // what happened, newest first (the Simulator panel shows it)
  var presets = { presets: [] };
  var subs = [];
  function emit() { refresh(); subs.slice().forEach(function (f) { try { f(); } catch (e) { console.error(e); } }); }
  function note(text, kind) { events.unshift({ t: new Date().toTimeString().slice(0, 8), text: text, kind: kind || 'info' }); events.length = Math.min(events.length, 40); }
  function view(x) { return Date.now() < x.reading ? { uuid: x.model.uuid, port: x.model.port, usb: x.model.usb, info: '', error: '', needsRead: true } : clone(x.model); }
  var state = { vrx: { vrxs: [] }, presets: presets, info: { version: '0.1.4 prototype', simulate: true, usb: [] }, portErrors: [], prefs: {} };
  var theme = 'dark', updOpen = false;
  // Updates, simulated: what GitHub would say. The Simulator strip picks the case.
  var updCase = 'none';
  var NOTES = [{ version: '0.1.6', lines: ['Write to All and Write to Selected.', 'Daylight mode (top bar, or View › Daylight Mode).'] }, { version: '0.1.5', lines: ['Firmware tab: install VRX firmware (.uf2) from Zaxcom.', 'New app icon.'] }];
  state.update = { current: '0.1.4', latest: '0.1.4', available: false, notes: [], status: 'idle', progress: 0, error: '', manual: false, canInstall: true, whyNot: '' };
  function setUpdCase(c) {
    updCase = c;
    var u = state.update;
    if (c === 'none') Object.assign(u, { latest: u.current, available: false, notes: [], canInstall: true, whyNot: '', error: '' });
    else Object.assign(u, { latest: '0.1.6', available: true, notes: NOTES, error: '', canInstall: c !== 'cant', whyNot: c === 'cant' ? 'macOS is running VRX Editor from a temporary place (it was opened outside Applications). Move VRX Editor to your Applications folder, open it from there, and update again.' : '' });
    if (c !== 'none') updOpen = true;
  }
  function applyTheme(t) { theme = t === 'light' ? 'light' : 'dark'; try { document.documentElement.setAttribute('data-theme', theme); } catch (e) { /* no page */ } }
  function refresh() {
    state.vrx = { vrxs: units.map(view) };
    state.fw = { drives: fw.drives.map(function (d) { return { id: d.id, seen: d.seen, volume: d.volume, infoText: d.infoText, state: d.state, progress: d.progress, error: d.error, file: d.file, likely: d.likely }; }), results: fw.results.slice(0, 20), waiting: fw.pending.filter(function (p) { return Date.now() - p.at < 15 * 60000; }).length, copying: fw.drives.some(function (d) { return d.state === 'copying'; }) };
    state.portErrors = ports.map(function (k) { return { port: HINTS[k].error.replace(/^could not open (\S+).*/, '$1'), error: HINTS[k].error, hint: HINTS[k].hint }; });
  }
  function find(uuid) { for (var i = 0; i < units.length; i++) if (units[i].model.uuid === uuid) return units[i]; return null; }

  // ---------- Firmware (.uf2) ----------
  // UF2 is Microsoft's open format: 512-byte blocks, each with two start markers, flags, the target address,
  // payload size (≤ 476), block number, total blocks, a family ID (flag 0x2000) or file size, and an end marker.
  var UF2_M0 = 0x0A324655, UF2_M1 = 0x9E5D5157, UF2_END = 0x0AB16F30;
  // Seen Dec 1, 2026 on a real VRX in update mode: drive RPI-RP2, INFO_UF2.TXT "UF2 Bootloader v3.0 / Model: Raspberry Pi RP2 /
  // Board-ID: RPI-RP2". So the VRX runs on an RP2040 and its update mode is the chip's own boot ROM drive.
  var RP2040 = 0xe48bff56;
  var FAMILIES = { 0xe48bff56: 'RP2040', 0xe48bff59: 'RP2350 (Arm)', 0x68ed2b88: 'SAMD21', 0x55114460: 'SAMD51', 0xada52840: 'nRF52840', 0x57755a57: 'STM32F4' };
  function hex8(n) { return '0x' + ('00000000' + (n >>> 0).toString(16)).slice(-8); }
  // Zaxcom names VRX firmware like VRX-414.uf2 (= version 4.14, as the unit says it: "VRX 4.14 sn000002");
  // older ones were v410A (= 4.10A). Names with a dot (VRX-4.14.uf2) work too.
  function versionFromName(name) {
    var b = String(name).replace(/\.uf2$/i, '').replace(/\s*\(\d+\)$/, '');
    var m = b.match(/(\d+)\.(\d+[A-Za-z]?)(?!.*\d)/) || b.match(/(?:^|[^0-9])v?(\d)(\d{2}[A-Za-z]?)(?:[^0-9A-Za-z]|$)(?!.*\d)/i);
    return m ? m[1] + '.' + m[2].toUpperCase() : '';
  }
  // VRX_Release_Notes.txt: the lines under a version's heading ("4.14 Dec 1 2026" or "v410A Jan 14 2026").
  function notesFor(text, version) {
    if (!version) return null;
    var want = version.replace('.', '').toUpperCase(), lines = String(text).split(/\r?\n/), out = null, head = '';
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].match(/^v?(\d+)\.?(\d{2}[A-Za-z]?)\b(.*)$/i);
      if (m && /^\S/.test(lines[i])) {
        if (out) break;
        if ((m[1] + m[2]).toUpperCase() === want) { out = []; head = lines[i].trim(); }
        continue;
      }
      if (out && lines[i].trim()) out.push(lines[i].trim());
      if (out && /^-{5,}/.test(lines[i].trim())) break;
    }
    return out ? { heading: head, lines: out.filter(function (l) { return !/^-{5,}/.test(l); }) } : null;
  }
  function parseUf2(buf, name) {
    var r = { name: name, size: buf.byteLength, ok: false, problem: '', blocks: 0, payload: 0, families: [], version: versionFromName(name) };
    if (!/\.uf2$/i.test(name)) { r.problem = 'This isn’t a .uf2 file. VRX firmware from Zaxcom ends in .uf2.'; return r; }
    if (!buf.byteLength) { r.problem = 'The file is empty.'; return r; }
    var dv = new DataView(buf), n = Math.floor(buf.byteLength / 512), groups = {};
    if (buf.byteLength % 512) { r.problem = 'The file ends part-way through a block: it looks like an incomplete download. Download it again.'; return r; }
    for (var i = 0; i < n; i++) {
      var o = i * 512;
      if (dv.getUint32(o, true) !== UF2_M0 || dv.getUint32(o + 4, true) !== UF2_M1 || dv.getUint32(o + 508, true) !== UF2_END) {
        r.problem = i === 0 ? 'This isn’t UF2 firmware (the file doesn’t start with a UF2 block).' : 'Block ' + (i + 1) + ' of ' + n + ' is damaged. Download the file again.';
        return r;
      }
      var flags = dv.getUint32(o + 8, true), size = dv.getUint32(o + 16, true), no = dv.getUint32(o + 20, true), total = dv.getUint32(o + 24, true);
      if (size > 476 || total === 0 || no >= total) { r.problem = 'Block ' + (i + 1) + ' has impossible values. Download the file again.'; return r; }
      if (flags & 1) continue; // "not main flash": skipped by the bootloader
      var fam = flags & 0x2000 ? dv.getUint32(o + 28, true) : null;
      var key = fam === null ? 'none' : String(fam);
      var g = groups[key] || (groups[key] = { family: fam, total: total, seen: {} , count: 0 });
      if (g.total !== total) { r.problem = 'The block count changes part-way through the file. Download it again.'; return r; }
      if (!g.seen[no]) { g.seen[no] = 1; g.count++; }
      r.payload += size;
    }
    r.blocks = n;
    var keys = Object.keys(groups);
    if (!keys.length) { r.problem = 'The file has no firmware blocks.'; return r; }
    for (var k = 0; k < keys.length; k++) {
      var gg = groups[keys[k]];
      if (gg.count !== gg.total) { r.problem = 'Only ' + gg.count + ' of ' + gg.total + ' blocks are in the file: it looks like an incomplete download. Download it again.'; return r; }
      r.families.push(gg.family === null ? 'none' : hex8(gg.family) + (FAMILIES[gg.family >>> 0] ? ' (' + FAMILIES[gg.family >>> 0] + ')' : ''));
    }
    var fams = keys.map(function (k) { return groups[k].family; });
    if (fams.indexOf(RP2040) < 0 && fams.some(function (x) { return x !== null; })) {
      var other = fams.filter(function (x) { return x !== null; })[0] >>> 0;
      r.problem = 'This firmware is for a different chip (' + (FAMILIES[other] || hex8(other)) + '). The VRX uses an RP2040 and would ignore it.';
      return r;
    }
    r.ok = true;
    return r;
  }
  // Sample files for the prototype (made here; not Zaxcom firmware).
  function makeUf2(blocks, family, damage) {
    var buf = new ArrayBuffer(blocks * 512), dv = new DataView(buf);
    for (var i = 0; i < blocks; i++) {
      var o = i * 512;
      dv.setUint32(o, UF2_M0, true); dv.setUint32(o + 4, UF2_M1, true); dv.setUint32(o + 8, 0x2000, true);
      dv.setUint32(o + 12, 0x10000000 + i * 256, true); dv.setUint32(o + 16, 256, true); dv.setUint32(o + 20, i, true);
      dv.setUint32(o + 24, blocks, true); dv.setUint32(o + 28, family, true); dv.setUint32(o + 508, UF2_END, true);
      for (var b = 32; b < 288; b++) dv.setUint8(o + b, (i * 31 + b * 7) & 255);
    }
    if (damage === 'block') dv.setUint32(311 * 512 + 508, 0, true);
    if (damage === 'short') return buf.slice(0, 400 * 512);
    if (damage === 'cut') return buf.slice(0, 400 * 512 + 200);
    return buf;
  }
  var SAMPLES = {
    good: { name: 'VRX-414.uf2', make: function () { return makeUf2(640, RP2040); } },
    damaged: { name: 'VRX-414 (damaged).uf2', make: function () { return makeUf2(640, RP2040, 'block'); } },
    incomplete: { name: 'VRX-414 (incomplete).uf2', make: function () { return makeUf2(640, RP2040, 'short'); } },
    wrongchip: { name: 'pico2-blink.uf2', make: function () { return makeUf2(120, 0xe48bff59); } },
    notuf2: { name: 'VRX-414.zip', make: function () { return new TextEncoder().encode('PK\u0003\u0004 not firmware').buffer; } }
  };

  // Drives of VRXs started in update mode, units switched off (after a copy, or unplugged), and what came back.
  var fw = { drives: [], off: [], results: [], known: {}, pending: [] };
  var opts2 = { fwResult: 'takes', afterCopy: 'restarts' };
  var lastGone = null; // the VRX that most recently left the list: a drive that appears soon after is probably it
  function gone(model) { lastGone = { name: model.unitName, at: Date.now() }; }
  function newDrive(model) {
    var likely = lastGone && Date.now() - lastGone.at < 60000 ? lastGone.name : '';
    // Like a Mac: the drive mounts at the first free path (RPI-RP2, RPI-RP2 1…), so paths get reused.
    var slot = 0; while (fw.drives.some(function (x) { return x.slot === slot; })) slot++;
    fw.drives.push({ id: '/Volumes/RPI-RP2' + (slot ? ' ' + slot : ''), slot: slot, seen: ++driveNo, model: model, volume: 'RPI-RP2' + (slot ? ' ' + slot : ''), infoText: 'UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2', state: 'ready', progress: 0, error: '', file: '', likely: likely });
  }
  var driveNo = 0;
  function infoVersion(info) { var m = String(info || '').match(/^VRX\s+(\S+)/); return m ? m[1] : ''; }
  function setVersion(model, v) { model.info = 'VRX ' + v + ' sn' + model.unitSerialNum; }
  function remember(model) { fw.known[model.unitSerialNum] = infoVersion(model.info); }
  // A VRX that has just been read: if a copy finished in the last 15 minutes, report what it came back with.
  function afterRead(model) {
    var was = fw.known[model.unitSerialNum], now = infoVersion(model.info);
    fw.pending = fw.pending.filter(function (p) { return Date.now() - p.at < 15 * 60000; });
    if (fw.pending.length) {
      var p = fw.pending.shift();
      // With a version in the file's name, the unit must report it; without one, the version must have changed.
      var ok = p.version ? now === p.version : (was ? now !== was : true);
      var text = ok ? (was && was !== now ? 'Updated: ' + was + ' → ' + now : 'Now running ' + now)
        : 'Still on ' + now + ': the update didn’t take. Start it in update mode and install again.';
      fw.results.unshift({ t: new Date().toTimeString().slice(0, 5), name: model.unitName, serial: model.unitSerialNum, ok: ok, text: text, file: p.file });
      note(model.unitName + ': ' + text, ok ? 'ok' : 'bad');
    }
    remember(model);
  }
  function readSoon(x, ms) { setTimeout(function () { if (units.indexOf(x) >= 0) { afterRead(x.model); emit(); } }, ms + 50); }

  var link = {
    state: state,
    vrxCaps: CAPS,
    waitText: 'Starting VRX Editor…',
    subscribe: function (f) { subs.push(f); return function () { subs = subs.filter(function (g) { return g !== f; }); }; },
    connected: function () { return opts.ready; },
    vrxWrite: function (want) {
      var x = find(want.uuid);
      if (!x) return Promise.reject(new Error('That VRX is no longer connected.'));
      if (Date.now() < x.reading) return Promise.reject(new Error('This VRX has not been read yet.'));
      var before = clone(x.model), after;
      try { after = apply(x.model, want); } catch (e) { note(x.model.unitName + ': refused: ' + e.message, 'bad'); emit(); return Promise.reject(e); }
      var mode = opts.writes;
      return sleep(550).then(function () {
        if (!find(want.uuid)) throw new Error('That VRX is no longer connected.');
        if (mode === 'noanswer') { note(x.model.unitName + ': sent, no answer after writing', 'bad'); emit(); return { ok: true, confirmed: false, diffs: ['no answer after writing'] }; }
        if (mode === 'late') {
          note(x.model.unitName + ': sent; the unit takes 12 s to show it', 'warn');
          setTimeout(function () { if (find(want.uuid)) { x.model = after; x.model.lastRead = Date.now(); note(x.model.unitName + ': now shows the change', 'warn'); emit(); } }, 12000);
          emit(); return { ok: true, confirmed: false, diffs: differences(want, x.model) };
        }
        var list = changed(before, after);
        if (mode === 'ignore') { var d = differences(want, before); note(before.unitName + ': sent, but the unit kept its old settings (' + (d.join(', ') || 'nothing changed') + ')', 'bad'); emit(); return { ok: true, confirmed: !d.length, diffs: d }; }
        x.model = after; x.model.lastRead = Date.now();
        note(before.unitName + ': written and confirmed' + (list.length ? ': ' + list.join(', ') : ' (no changes)'), 'ok');
        emit();
        return { ok: true, confirmed: true, diffs: [] };
      });
    },
    vrxWaitFor: function (uuid, check, timeoutMs) {
      var t0 = Date.now();
      return new Promise(function (resolve) {
        (function look() {
          var x = find(uuid);
          if (x && Date.now() >= x.reading && check(clone(x.model))) return resolve(true);
          if (Date.now() - t0 > (timeoutMs || 15000)) return resolve(false);
          setTimeout(look, 300);
        })();
      });
    },
    vrxPresets: function (list) {
      presets.presets = clone(list);
      note('Presets saved (' + list.length + ')', 'info');
      emit();
      return sleep(150);
    },
    // Firmware: check a .uf2 file; copy it to a VRX in update mode.
    fwCheck: function (buf, name) { return parseUf2(buf, name); },
    fwNotes: function (text, version) { return notesFor(text, version); },
    // Zaxcom's .zip as downloaded: the browser's own unzip (the app does this in its server, app/fwzip.js).
    // The last firmware chosen, kept for this page (the app keeps it on the computer), so a tab switch doesn't lose it.
    fwKept: function () { return Promise.resolve(link._keptFw || null); },
    fwKeep: function (k) { link._keptFw = Object.assign({}, k); return Promise.resolve(); },
    fwUnzip: async function (file) {
      var b = new Uint8Array(await file.arrayBuffer()), dv = new DataView(b.buffer), out = [], e = -1;
      for (var i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
      if (dv.getUint32(0, true) !== 0x04034b50 || e < 0) throw new Error(file.name + ' isn’t a complete .zip file.');
      var n = dv.getUint16(e + 10, true), p = dv.getUint32(e + 16, true);
      for (var k = 0; k < n; k++) {
        var method = dv.getUint16(p + 10, true), csize = dv.getUint32(p + 20, true), nlen = dv.getUint16(p + 28, true);
        var full = new TextDecoder().decode(b.subarray(p + 46, p + 46 + nlen)), local = dv.getUint32(p + 42, true);
        p += 46 + nlen + dv.getUint16(p + 30, true) + dv.getUint16(p + 32, true);
        var name = full.split(/[\\/]/).pop();
        if (!/\.(uf2|txt)$/i.test(name) || /__MACOSX/.test(full)) continue;
        var start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true), raw = b.slice(start, start + csize);
        var bytes = method === 0 ? raw.buffer : await new Response(new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
        out.push({ name: name, bytes: bytes });
      }
      if (!out.some(function (f) { return /\.uf2$/i.test(f.name); })) throw new Error('There’s no .uf2 firmware file in ' + file.name + '.');
      return out;
    },
    note: function () { /* the app logs these */ },
    fwSample: function (kind) { var s = SAMPLES[kind]; return s ? { name: s.name, bytes: s.make() } : null; },
    fwInstall: function (driveId, buf, name) {
      var d = fw.drives.filter(function (y) { return y.id === driveId; })[0];
      if (!d) return Promise.reject(new Error('That VRX is no longer in update mode.'));
      var chk = parseUf2(buf, name);
      if (!chk.ok) return Promise.reject(new Error(chk.problem));
      if (d.state === 'copying' || d.state === 'queued') return Promise.reject(new Error('Already installing on this VRX.'));
      // One copy at a time, like the app: the others wait their turn.
      d.state = 'queued'; d.progress = 0; d.file = name; d.error = ''; emit();
      var run = link._fwTurn.then(function () {
      if (fw.drives.indexOf(d) < 0) return Promise.reject(new Error('That VRX is no longer in update mode.'));
      d.state = 'copying'; d.progress = 0;
      note('Copying ' + name + ' to RPI-RP2 (' + Math.round(buf.byteLength / 1024) + ' KB)…', 'info'); emit();
      var ms = Math.max(2500, buf.byteLength / 120), t0 = Date.now();
      return new Promise(function (resolve, reject) {
        (function step() {
          if (d.interrupted) { d.state = 'failed'; reject(new Error('The copy was cut off, so the VRX’s firmware is incomplete and it may not start. Plug it back in and try update mode (hold A/B and * while turning it on); if it doesn’t show up, it needs Zaxcom service.')); emit(); return; }
          d.progress = Math.min(1, (Date.now() - t0) / ms);
          if (d.progress < 1) { emit(); setTimeout(step, 120); return; }
          // Copy done: the VRX restarts itself and leaves the computer.
          fw.drives = fw.drives.filter(function (y) { return y !== d; });
          var off = { model: d.model, why: 'needs a power cycle after the copy', newVersion: opts2.fwResult === 'takes' ? (chk.version || '10.00') : '' };
          fw.off.push(off);
          fw.pending.push({ at: Date.now(), file: name, version: chk.version });
          note('Copied. The drive disappeared: the chip restarts by itself (normal).', 'ok');
          if (opts2.afterCopy === 'restarts') setTimeout(function () { if (fw.off.indexOf(off) >= 0) link.sim.turnOn(off.model.uuid); }, 3000);
          emit(); resolve({ ok: true });
        })();
      });
      });
      link._fwTurn = run.catch(function () {});
      return run;
    },
    _fwTurn: Promise.resolve(),
    updateOpen: function () { return updOpen; },
    showUpdate: function () { updOpen = true; emit(); },
    hideUpdate: function () { var u = state.update; if (u.status === 'downloading' || u.status === 'restarting') return; updOpen = false; emit(); },
    updateCheck: function () {
      updOpen = true; state.update.status = 'checking'; state.update.manual = true; emit();
      setTimeout(function () { state.update.status = 'idle'; note(state.update.available ? 'Update check: ' + state.update.latest + ' available' : 'Update check: up to date'); emit(); }, 900);
    },
    updateInstall: function () {
      var u = state.update; if (!u.available) return;
      u.status = 'downloading'; u.progress = 0; emit();
      var t = setInterval(function () {
        u.progress = Math.min(1, u.progress + 0.08); emit();
        if (u.progress < 1) return;
        clearInterval(t); u.status = 'restarting'; note('Update downloaded: the app closes, swaps itself and opens again'); emit();
        setTimeout(function () { Object.assign(u, { current: u.latest, available: false, notes: [], status: 'idle', progress: 0 }); updOpen = false; updCase = 'none'; note('Restarted on ' + u.current, 'ok'); emit(); }, 2500);
      }, 200);
    },
    updateOpenPage: function () { note('Opened the release page on GitHub in the web browser'); emit(); },
    theme: function () { return theme; },
    setTheme: function (t) { applyTheme(t); note(theme === 'light' ? 'Daylight mode' : 'Dark mode'); emit(); },
    // Simulator controls (the canvas's Simulator panel)
    sim: {
      events: function () { return events; },
      options: function () { return clone(opts); },
      units: function () { return units.map(function (x) { return { uuid: x.model.uuid, name: x.model.unitName, reading: Date.now() < x.reading }; }); },
      plugIn: function (readMs) {
        var m = makeUnit(nextSerial++);
        units.push({ model: m, reading: Date.now() + (readMs == null ? 1500 : readMs) });
        note('Plugged in ' + m.unitName + (readMs === 0 ? '' : ' (reading…)'));
        if (readMs === 0) remember(m); else readSoon(units[units.length - 1], readMs == null ? 1500 : readMs);
        emit();
      },
      unplug: function (uuid) {
        var x = find(uuid); if (!x) return;
        units = units.filter(function (y) { return y !== x; });
        gone(x.model); note('Unplugged ' + x.model.unitName, 'warn'); emit();
      },
      setUnits: function (n) {
        units = []; nextSerial = 1001; fw.drives = []; fw.off = []; fw.pending = []; fw.results = []; fw.known = {};
        for (var i = 0; i < n; i++) link.sim.plugIn(0);
        events.length = 0; note(n ? 'Started with ' + n + ' simulated unit' + (n === 1 ? '' : 's') : 'Started with no units'); emit();
      },
      setWrites: function (mode) { opts.writes = mode; note('Writes: ' + ({ confirm: 'confirmed', late: 'unit shows the change late', ignore: 'unit keeps its old settings', noanswer: 'no answer' })[mode], 'info'); emit(); },
      setReady: function (on) { opts.ready = !!on; note(on ? 'App ready' : 'App still starting (no answer from its server)', on ? 'info' : 'warn'); emit(); },
      setPortProblem: function (kind) { ports = kind && HINTS[kind] ? [kind] : []; note(kind ? 'Port problem: ' + kind : 'Port problem cleared', kind ? 'warn' : 'info'); emit(); },
      reset: function () { opts = { writes: 'confirm', ready: true }; opts2 = { fwResult: 'takes', afterCopy: 'restarts' }; ports = []; presets.presets = []; link.sim.setUnits(3); },
      // Firmware: what the simulated hardware does
      updCase: function () { return updCase; },
      setUpdCase: function (c) { setUpdCase(c); note(c === 'none' ? 'GitHub: no newer version' : 'GitHub: 0.1.6 is out' + (c === 'cant' ? ' (this copy can’t update itself)' : '')); emit(); },
      fwOptions: function () { return clone(opts2); },
      setAfterCopy: function (v) { opts2.afterCopy = v; note(v === 'restarts' ? 'After a copy: the VRX starts again by itself' : 'After a copy: the VRX needs a power cycle', 'info'); emit(); },
      setFwResult: function (v) { opts2.fwResult = v; note(v === 'takes' ? 'Firmware: the VRX takes the new firmware' : 'Firmware: the VRX keeps its old firmware', 'info'); emit(); },
      offUnits: function () { return fw.off.map(function (o) { return { uuid: o.model.uuid, name: o.model.unitName, why: o.why }; }); },
      drives: function () { return fw.drives.map(function (d) { return { id: d.id, volume: d.volume, state: d.state, name: d.model.unitName }; }); },
      // Power up holding A/B and *: the unit leaves the serial list and shows up as a drive.
      bootUpdateMode: function (uuid) {
        var x = find(uuid), o = null;
        if (!x) { o = fw.off.filter(function (y) { return y.model.uuid === uuid; })[0]; if (!o) return; fw.off = fw.off.filter(function (y) { return y !== o; }); }
        else units = units.filter(function (y) { return y !== x; });
        var model = (x || o).model;
        if (x) { remember(model); gone(model); }
          newDrive(model);
        note(model.unitName + ' started in update mode: drive RPI-RP2 appeared', 'warn');
        emit();
      },
      // Pull the cable (or the drive goes away) while it's a drive.
      unplugDrive: function (id) {
        var d = fw.drives.filter(function (y) { return y.id === id; })[0]; if (!d) return;
        fw.drives = fw.drives.filter(function (y) { return y !== d; });
        if (d.state === 'copying') { d.interrupted = true; fw.off.push({ model: d.model, why: 'copy interrupted', broken: true }); note('Drive RPI-RP2 unplugged during the copy', 'bad'); }
        else fw.off.push({ model: d.model, why: 'unplugged' });
        emit();
      },
      // Turn a switched-off unit on normally. After an interrupted copy it can only come back in update mode.
      turnOn: function (uuid) {
        var o = fw.off.filter(function (y) { return y.model.uuid === uuid; })[0]; if (!o) return;
        fw.off = fw.off.filter(function (y) { return y !== o; });
        if (o.broken) { note(o.model.unitName + ' can’t start normally (its firmware copy was interrupted), so it comes up in update mode', 'bad'); link.sim.bootUpdateModeOff(o); return; }
        if (o.newVersion) setVersion(o.model, o.newVersion);
        var x = { model: o.model, reading: Date.now() + 1500 };
        units.push(x); note('Turned on ' + o.model.unitName + ' (reading…)'); readSoon(x, 1500); emit();
      },
      bootUpdateModeOff: function (o) {
        lastGone = null; newDrive(o.model);
        emit();
      }
    }
  };
  // Loaded once per page: an artboard that imports others shares one simulator with them.
  if (window.GuiBridgeLink && window.GuiBridgeLink.sim) return;
  window.GuiBridgeLink = link;
  window.VRXEditorUI = { toggleTheme: function () { link.setTheme(theme === 'light' ? 'dark' : 'light'); }, checkUpdates: function () { link.updateCheck(); } };
  link.sim.setUnits(3);
})();
