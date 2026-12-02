// Firmware updates without a VRX: app/uf2.js checks, and app/firmware.js finding a stand-in RPI-RP2 drive,
// copying a file to it, refusing bad files and other drives, and judging the unit when it comes back.
//   node test/firmware_test.js
'use strict';
const fs = require('fs'), os = require('os'), path = require('path');
const UF2 = require('../app/uf2');

let fails = 0;
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A .uf2 like Zaxcom's: 256-byte payloads for the RP2040's flash at 0x10000000.
function makeUf2(blocks, family, damage) {
  const b = Buffer.alloc(blocks * 512);
  for (let i = 0; i < blocks; i++) {
    const o = i * 512;
    b.writeUInt32LE(0x0A324655, o); b.writeUInt32LE(0x9E5D5157, o + 4); b.writeUInt32LE(0x2000, o + 8);
    b.writeUInt32LE(0x10000000 + i * 256, o + 12); b.writeUInt32LE(256, o + 16); b.writeUInt32LE(i, o + 20);
    b.writeUInt32LE(blocks, o + 24); b.writeUInt32LE(family >>> 0, o + 28); b.writeUInt32LE(0x0AB16F30, o + 508);
    for (let k = 32; k < 288; k++) b[o + k] = (i * 31 + k * 7) & 255;
  }
  if (damage === 'block') b.writeUInt32LE(0, 37 * 512 + 508);
  if (damage === 'short') return b.subarray(0, 60 * 512);
  if (damage === 'cut') return b.subarray(0, 60 * 512 + 100);
  return b;
}

(async () => {
  // ---- the file check ----
  const good = makeUf2(300, UF2.RP2040);
  let r = UF2.parse(good, 'VRX-414.uf2');
  ok(r.ok && r.blocks === 300 && r.payload === 300 * 256 && r.version === '4.14' && /RP2040/.test(r.families[0]), 'good file: ' + JSON.stringify([r.ok, r.blocks, r.version, r.families]));
  ok(/Block 38 of 300 is damaged/.test(UF2.parse(makeUf2(300, UF2.RP2040, 'block'), 'a.uf2').problem), 'damaged block found');
  ok(/Only 60 of 300 blocks/.test(UF2.parse(makeUf2(300, UF2.RP2040, 'short'), 'a.uf2').problem), 'incomplete download found');
  ok(/part-way through a block/.test(UF2.parse(makeUf2(300, UF2.RP2040, 'cut'), 'a.uf2').problem), 'file cut mid-block found');
  ok(/different chip \(RP2350/.test(UF2.parse(makeUf2(50, 0xe48bff59), 'pico2.uf2').problem), 'firmware for another chip refused');
  ok(/isn’t a \.uf2 file/.test(UF2.parse(good, 'VRX-414.zip').problem), 'not a .uf2 name refused');
  ok(/doesn’t start with a UF2 block/.test(UF2.parse(Buffer.alloc(1024), 'x.uf2').problem), 'not UF2 data refused');
  ok(UF2.parse(new Uint8Array(good).buffer, 'VRX-414.uf2').ok, 'works on an ArrayBuffer too (the page)');
  const names = { 'VRX-414.uf2': '4.14', 'VRX-4.14.uf2': '4.14', 'v410A.uf2': '4.10A', 'VRX-414 (1).uf2': '4.14', 'firmware.uf2': '' };
  ok(Object.keys(names).every((n) => UF2.versionFromName(n) === names[n]), 'versions from Zaxcom-style names: ' + JSON.stringify(Object.keys(names).map((n) => UF2.versionFromName(n))));
  ok(UF2.versionFromInfo('VRX 4.14 sn000002') === '4.14', 'version from the unit info line');
  const notes = '---- VRX Release Notes ----\n\n4.14 Dec 1 2026\n\tFixed audio stopping\n\n4.12 Nov 23 2026\n\tLower power\n\nv410A Jan 14 2026\n\tExperimental 172-179MHz\n---------\nPreset 1:\n';
  ok(JSON.stringify(UF2.notesFor(notes, '4.14')) === JSON.stringify({ heading: '4.14 Dec 1 2026', lines: ['Fixed audio stopping'] }) && UF2.notesFor(notes, '4.10A').lines[0] === 'Experimental 172-179MHz' && UF2.notesFor(notes, '9.99') === null, 'release notes entry found');
  // Zaxcom's download as it comes (.zip made on Windows: .elf, .uf2, release notes)
  const Z = require('../app/fwzip');
  const zip = Z.make([{ name: 'VRX-414\\VRX-414.elf', bytes: Buffer.alloc(5000, 1) }, { name: 'VRX-414\\VRX-414.uf2', bytes: good }, { name: 'VRX-414\\VRX_Release_Notes.txt', bytes: Buffer.from('4.14 Dec 1 2026\n\tFixed a thing\n') }]);
  const zr = Z.read(zip, 'VRX-414.zip');
  ok(!zr.error && zr.files.map((f) => f.name).join() === 'VRX-414.uf2,VRX_Release_Notes.txt' && zr.skipped.join() === 'VRX-414.elf', 'zip: .uf2 and notes taken out, .elf left: ' + JSON.stringify([zr.error, zr.files.map((f) => f.name), zr.skipped]));
  ok(Buffer.compare(zr.files[0].bytes, good) === 0 && UF2.parse(zr.files[0].bytes, 'VRX-414.uf2').ok, 'zip: the .uf2 comes out unchanged and passes its check');
  const bad = Buffer.from(zip); bad[200] ^= 0xff;
  ok(/damaged/.test(Z.read(bad, 'VRX-414.zip').error), 'zip: damaged data found: ' + Z.read(bad, 'VRX-414.zip').error);
  ok(/incomplete/.test(Z.read(zip.slice(0, zip.length - 40), 'VRX-414.zip').error), 'zip: cut-short download found');
  ok(/no \.uf2/.test(Z.read(Z.make([{ name: 'readme.txt', bytes: Buffer.from('x') }]), 'other.zip').error), 'zip without firmware refused');
  ok(/isn’t a \.zip/.test(Z.read(good, 'VRX-414.zip').error), 'not a zip refused');

  // ---- drives and copying ----
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vrx-fw-'));
  const vrxDrive = path.join(tmp, 'RPI-RP2'), stick = path.join(tmp, 'USBSTICK'), pico = path.join(tmp, 'OTHER-UF2');
  [vrxDrive, stick, pico].forEach((d) => fs.mkdirSync(d));
  fs.writeFileSync(path.join(vrxDrive, 'INFO_UF2.TXT'), 'UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n');
  fs.writeFileSync(path.join(pico, 'INFO_UF2.TXT'), 'UF2 Bootloader v0.6\nModel: Some board\nBoard-ID: SAMD21-XYZ\n');
  process.env.VRX_UF2_DIRS = [vrxDrive, stick, pico, path.join(tmp, 'missing')].join(path.delimiter);
  const logs = [];
  const FW = require('../app/firmware').create((...a) => logs.push(a.join(' ')), () => {});
  await sleep(300);
  let v = FW.view();
  ok(v.drives.length === 1 && v.drives[0].volume === 'RPI-RP2' && /Board-ID: RPI-RP2/.test(v.drives[0].infoText), 'only the RPI-RP2 drive is offered: ' + JSON.stringify(v.drives.map((d) => d.volume)));

  // The VRX that just left the list is named as the likely one.
  FW.unitGone('GFS02');
  fs.mkdirSync(path.join(tmp, 'RPI-RP2b'));
  fs.writeFileSync(path.join(tmp, 'RPI-RP2b', 'INFO_UF2.TXT'), 'UF2 Bootloader v3.0\nModel: Raspberry Pi RP2\nBoard-ID: RPI-RP2\n');
  process.env.VRX_UF2_DIRS += path.delimiter + path.join(tmp, 'RPI-RP2b');
  await FW.scan();
  v = FW.view();
  ok(v.drives.find((d) => d.volume === 'RPI-RP2b').likely === 'GFS02', 'a drive appearing after GFS02 left is "probably GFS02"');

  let err = '';
  await FW.install(vrxDrive, makeUf2(300, UF2.RP2040, 'block'), 'VRX-414.uf2').catch((e) => { err = e.message; });
  ok(/damaged/.test(err) && fs.readdirSync(vrxDrive).length === 1, 'a damaged file is refused and nothing is written');
  err = '';
  await FW.install(stick, good, 'VRX-414.uf2').catch((e) => { err = e.message; });
  ok(/no longer in update mode/.test(err) && fs.readdirSync(stick).length === 0, 'an ordinary drive is never written to');

  const seen = [];
  const t = setInterval(() => { const d = FW.view().drives.find((x) => x.id === vrxDrive); if (d) seen.push(d.state + ':' + d.progress.toFixed(2)); }, 1);
  const big = makeUf2(2000, UF2.RP2040); // 1 MB
  r = await FW.install(vrxDrive, big, 'VRX-414.uf2');
  clearInterval(t);
  const copied = fs.readFileSync(path.join(vrxDrive, 'VRX-414.uf2'));
  ok(r.ok && r.version === '4.14' && copied.equals(big), 'file copied to the drive byte for byte');
  ok(seen.some((x) => x.startsWith('copying')), 'progress shown while copying (' + seen.length + ' samples)');
  v = FW.view();
  ok(!v.drives.find((d) => d.id === vrxDrive) && v.waiting === 1, 'drive leaves the list after the copy; waiting for the VRX to come back');
  await FW.scan();
  ok(!FW.view().drives.find((d) => d.id === vrxDrive), 'not offered again while the chip restarts');

  // The VRX comes back: right version → updated; then one that didn't take.
  FW.unitSeen(2, 'GFS02', 'VRX 4.12 sn000002'); // as if read before (known version) — consumes the pending check
  let res = FW.view().results[0];
  ok(res && !res.ok && /Still on 4.12/.test(res.text), 'came back on the old version → "didn’t take": ' + (res && res.text));
  FW.unitSeen(2, 'GFS02', 'VRX 4.12 sn000002');
  ok(FW.view().results.length === 1, 'no result without a copy waiting');
  await FW.scan();
  fs.unlinkSync(path.join(vrxDrive, 'VRX-414.uf2'));
  const FW2 = require('../app/firmware').create(() => {}, () => {});
  await FW2.scan();
  FW2.unitSeen(3, 'GFS03', 'VRX 4.12 sn000003'); // known version before the update
  await FW2.install(path.join(tmp, 'RPI-RP2b'), good, 'VRX-414.uf2');
  FW2.unitSeen(3, 'GFS03', 'VRX 4.14 sn000003');
  res = FW2.view().results[0];
  ok(res && res.ok && res.text === 'Updated: 4.12 → 4.14' && res.name === 'GFS03', 'came back on the new version → ' + (res && res.text));

  // A drive that goes away mid-copy (here: can't be written) is reported as cut off.
  const ro = path.join(tmp, 'RPI-RP2ro'); fs.mkdirSync(ro);
  fs.writeFileSync(path.join(ro, 'INFO_UF2.TXT'), 'Board-ID: RPI-RP2\n');
  process.env.VRX_UF2_DIRS += path.delimiter + ro;
  fs.chmodSync(ro, 0o555);
  await FW2.scan();
  err = '';
  await FW2.install(ro, good, 'VRX-414.uf2').catch((e) => { err = e.message; });
  const root = (process.getuid && process.getuid() === 0) || process.platform === 'win32'; // neither can make a folder read-only here
  ok(root || /The copy was cut off/.test(err), root ? 'cut-off copy (skipped: can\'t make a read-only folder here)' : 'failed copy reported as cut off: ' + err.slice(0, 60));
  fs.chmodSync(ro, 0o755);

  console.log(fails ? fails + ' FAILED' : 'all firmware checks pass');
  process.exit(fails ? 1 : 0);
})();
