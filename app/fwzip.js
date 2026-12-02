/* Reads the firmware files out of a Zaxcom download (.zip): the .uf2 and the release notes (.txt).
   Zaxcom's zips are made on Windows (names like "VRX-414\VRX-414.uf2") and also hold a .elf we don't need.
   Checks each file's CRC, so a damaged download is caught here. Node only (zlib). */
'use strict';
const zlib = require('zlib');

const CRC = (() => { const t = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c; } return t; })();
function crc32(buf) { let c = -1; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; }

const WANT = /\.(uf2|txt)$/i;

// -> { files: [{ name, path, size, bytes: Buffer }], skipped: [names], error: '' }
function read(buf, zipName) {
  const fail = (m) => ({ files: [], skipped: [], error: m });
  const label = zipName || 'The file';
  if (!buf || buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) return fail(label + ' isn’t a .zip file.');
  // End of central directory: the last 22 bytes, or further back if the zip has a comment
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return fail(label + ' is incomplete (the end of the zip is missing). Download it again.');
  const count = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdStart = buf.readUInt32LE(eocd + 16);
  if (cdStart === 0xffffffff || count === 0xffff) return fail(label + ' is a kind of zip VRX Editor can’t read (zip64). Unzip it and choose the .uf2 inside.');
  if (cdStart + cdSize > eocd) return fail(label + ' is damaged. Download it again.');
  const files = [], skipped = [];
  let p = cdStart;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) return fail(label + ' is damaged. Download it again.');
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16);
    const csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const full = buf.slice(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1');
    p += 46 + nlen + xlen + clen;
    const name = full.split(/[\\/]/).pop();
    if (!name || /(^|[\\/])__MACOSX[\\/]/.test(full) || name.startsWith('._')) continue;
    if (!WANT.test(name)) { skipped.push(name); continue; }
    if (flags & 1) return fail(name + ' in ' + label + ' is password-protected.');
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) return fail(label + ' is damaged. Download it again.');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    if (start + csize > buf.length) return fail(label + ' is incomplete. Download it again.');
    const raw = buf.slice(start, start + csize);
    let bytes;
    try {
      if (method === 0) bytes = Buffer.from(raw);
      else if (method === 8) bytes = zlib.inflateRawSync(raw);
      else return fail(name + ' in ' + label + ' is packed in a way VRX Editor can’t read. Unzip it and choose the .uf2 inside.');
    } catch (e) { return fail(name + ' in ' + label + ' is damaged. Download it again.'); }
    if (bytes.length !== usize || crc32(bytes) !== crc) return fail(name + ' in ' + label + ' is damaged. Download it again.');
    files.push({ name, path: full, size: bytes.length, bytes });
  }
  if (!files.some((f) => /\.uf2$/i.test(f.name))) return Object.assign(fail('There’s no .uf2 firmware file in ' + label + '.'), { skipped });
  return { files, skipped, error: '' };
}

// For tests: a zip like Zaxcom's ([{ name, bytes }], names may use \).
function make(entries) {
  const parts = [], cd = [];
  let off = 0;
  entries.forEach((e) => {
    const data = Buffer.from(e.bytes), comp = zlib.deflateRawSync(data), name = Buffer.from(e.name, 'latin1'), crc = crc32(data);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(8, 8); h.writeUInt32LE(crc, 14);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26);
    parts.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    cd.push(c, name);
    off += 30 + name.length + comp.length;
  });
  const cdBuf = Buffer.concat(cd), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat(parts.concat([cdBuf, end]));
}

module.exports = { read, make, crc32 };
