/* uf2.js: checks VRX firmware files (.uf2) and reads Zaxcom's version names and release notes.
 * Used by the server (before copying a file to a VRX) and by the page (to show the check at once).
 * UF2 is Microsoft's open format: 512-byte blocks, each with two start markers, flags, the target address, the payload
 * size (≤ 476), the block number, the total number of blocks, a family ID (flag 0x2000) and an end marker.
 * A VRX runs on a Raspberry Pi RP2040 (seen Dec 1, 2026: its update drive is RPI-RP2, "UF2 Bootloader v3.0,
 * Model: Raspberry Pi RP2, Board-ID: RPI-RP2"), whose boot ROM ignores blocks for other chips. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VRXUF2 = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var M0 = 0x0A324655, M1 = 0x9E5D5157, END = 0x0AB16F30;
  var RP2040 = 0xe48bff56;
  var FAMILIES = { 0xe48bff56: 'RP2040', 0xe48bff59: 'RP2350 (Arm)', 0xe48bff5a: 'RP2350 (RISC-V)', 0x68ed2b88: 'SAMD21', 0x55114460: 'SAMD51', 0xada52840: 'nRF52840', 0x57755a57: 'STM32F4' };
  function hex8(n) { return '0x' + ('00000000' + (n >>> 0).toString(16)).slice(-8); }

  // Zaxcom names VRX firmware like VRX-414.uf2 (= version 4.14, as the unit says it: "VRX 4.14 sn000002");
  // older entries were v410A (= 4.10A). Names with a dot (VRX-4.14.uf2) work too. '' when the name has no version.
  function versionFromName(name) {
    var b = String(name).replace(/^.*[\\/]/, '').replace(/\.uf2$/i, '').replace(/\s*\(\d+\)$/, ''); // "VRX-414 (1).uf2": a second download
    var m = b.match(/(\d+)\.(\d+[A-Za-z]?)(?!.*\d)/) || b.match(/(?:^|[^0-9])v?(\d)(\d{2}[A-Za-z]?)(?:[^0-9A-Za-z]|$)(?!.*\d)/i);
    return m ? m[1] + '.' + m[2].toUpperCase() : '';
  }
  // The version in a unit's info line ("VRX 4.14 sn000002" → "4.14").
  function versionFromInfo(info) { var m = String(info || '').match(/^VRX\s+(\S+)/); return m ? m[1] : ''; }

  // Checks a whole .uf2 file (ArrayBuffer, Uint8Array or Node Buffer).
  function parse(data, name) {
    var u8 = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
    var dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    var r = { name: String(name || ''), size: u8.byteLength, ok: false, problem: '', blocks: 0, payload: 0, families: [], version: versionFromName(name), lowAddr: 0, highAddr: 0 };
    if (!/\.uf2$/i.test(r.name)) { r.problem = 'This isn’t a .uf2 file. VRX firmware from Zaxcom ends in .uf2.'; return r; }
    if (!u8.byteLength) { r.problem = 'The file is empty.'; return r; }
    if (u8.byteLength % 512) { r.problem = 'The file ends part-way through a block: it looks like an incomplete download. Download it again.'; return r; }
    var n = u8.byteLength / 512, groups = {}, lo = Infinity, hi = 0;
    for (var i = 0; i < n; i++) {
      var o = i * 512;
      if (dv.getUint32(o, true) !== M0 || dv.getUint32(o + 4, true) !== M1 || dv.getUint32(o + 508, true) !== END) {
        r.problem = i === 0 ? 'This isn’t UF2 firmware (the file doesn’t start with a UF2 block).' : 'Block ' + (i + 1) + ' of ' + n + ' is damaged. Download the file again.';
        return r;
      }
      var flags = dv.getUint32(o + 8, true), addr = dv.getUint32(o + 12, true), size = dv.getUint32(o + 16, true);
      var no = dv.getUint32(o + 20, true), total = dv.getUint32(o + 24, true);
      if (size > 476 || total === 0 || no >= total) { r.problem = 'Block ' + (i + 1) + ' has impossible values. Download the file again.'; return r; }
      if (flags & 1) continue; // "not main flash": the boot ROM skips these
      var fam = flags & 0x2000 ? dv.getUint32(o + 28, true) >>> 0 : null;
      var key = fam === null ? 'none' : String(fam);
      var g = groups[key] || (groups[key] = { family: fam, total: total, seen: {}, count: 0 });
      if (g.total !== total) { r.problem = 'The block count changes part-way through the file. Download it again.'; return r; }
      if (!g.seen[no]) { g.seen[no] = 1; g.count++; }
      r.payload += size;
      if (addr < lo) lo = addr;
      if (addr + size > hi) hi = addr + size;
    }
    r.blocks = n;
    var keys = Object.keys(groups);
    if (!keys.length) { r.problem = 'The file has no firmware blocks.'; return r; }
    for (var k = 0; k < keys.length; k++) {
      var gg = groups[keys[k]];
      if (gg.count !== gg.total) { r.problem = 'Only ' + gg.count + ' of ' + gg.total + ' blocks are in the file: it looks like an incomplete download. Download it again.'; return r; }
      r.families.push(gg.family === null ? 'none' : hex8(gg.family) + (FAMILIES[gg.family] ? ' (' + FAMILIES[gg.family] + ')' : ''));
    }
    var fams = keys.map(function (k2) { return groups[k2].family; });
    if (fams.indexOf(RP2040) < 0 && fams.some(function (x) { return x !== null; })) {
      var other = fams.filter(function (x) { return x !== null; })[0];
      r.problem = 'This firmware is for a different chip (' + (FAMILIES[other] || hex8(other)) + '). The VRX uses an RP2040 and would ignore it.';
      return r;
    }
    r.lowAddr = lo; r.highAddr = hi;
    r.ok = true;
    return r;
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
      if (out && /^-{5,}/.test(lines[i].trim())) break;
      if (out && lines[i].trim()) out.push(lines[i].trim());
    }
    return out ? { heading: head, lines: out } : null;
  }

  return { parse: parse, notesFor: notesFor, versionFromName: versionFromName, versionFromInfo: versionFromInfo, RP2040: RP2040, FAMILIES: FAMILIES };
});
