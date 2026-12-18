'use strict';
// Container layers: gzip, zip, tar, and the two AES envelopes.
const crypto = require('crypto');
const fflate = require('fflate');

// Static keys documented in the repo README / index.html constants.
const UNF_KEY = Buffer.from('bcyangkmluohmars');
const UNF_IV = Buffer.from('ubntenterpriseap');
const UNIFI_KEY = Buffer.from('e383b7c53698b36d4baea4ed22181ef73676bfd5d5b90005d9845ffd5dce985f', 'hex');

const gzip = buf => Buffer.from(fflate.gzipSync(Buffer.from(buf), { level: 6, mtime: 0 }));

// files: { name: Buffer|string }
const zip = files => Buffer.from(fflate.zipSync(
  Object.fromEntries(Object.entries(files).map(([k, v]) => [k, [Buffer.from(v), { level: k.endsWith('.gz') ? 0 : 6, mtime: new Date('2026-01-01T00:00:00Z') }]]))
));

// ustar writer: 512-byte header, octal size/mode/mtime, checksum over the header
// with the checksum field read as spaces.
function tar(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const h = Buffer.alloc(512);
    let base = name, prefix = '';
    if (Buffer.byteLength(name) > 100) { const i = name.lastIndexOf('/', 154); prefix = name.slice(0, i); base = name.slice(i + 1); }
    h.write(base, 0, 100, 'utf8');
    h.write('0000644\0', 100);
    h.write('0000000\0', 108);
    h.write('0000000\0', 116);
    h.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    h.write(Math.floor(Date.parse('2026-01-01T00:00:00Z') / 1000).toString(8).padStart(11, '0') + '\0', 136);
    h.write('        ', 148);
    h.write('0', 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    h.write('root', 265); h.write('root', 297);
    h.write(prefix, 345, 155, 'utf8');
    let sum = 0; for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(h, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

// .unf: AES-128-CBC, static key/IV, no padding. The plaintext zip is zero-padded
// up to a block boundary (fflate scans back for the EOCD, so trailing zeros are fine).
function encryptUnf(plain) {
  const pad = (16 - (plain.length % 16)) % 16;
  const c = crypto.createCipheriv('aes-128-cbc', UNF_KEY, UNF_IV);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(Buffer.concat([plain, Buffer.alloc(pad)])), c.final()]);
}
// UniFi's own exporter trims the encrypted .unf to whole blocks, cutting the tail of
// the 22-byte EOCD (see repairZip in index.html). Reproduce that: drop the last bytes
// of the zip so its length is a multiple of 16, then encrypt.
function encryptUnfTrimmed(plain) {
  const keep = plain.length - (plain.length % 16 || 16) ;
  const c = crypto.createCipheriv('aes-128-cbc', UNF_KEY, UNF_IV);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(plain.subarray(0, keep)), c.final()]);
}
// .unifi: AES-256-CBC, random 16-byte IV prefix, static key. Padded PKCS#7 the way
// `openssl enc` would; the reader decrypts with no padding and has to cope with it.
function encryptUnifi(plain, iv = crypto.randomBytes(16)) {
  const c = crypto.createCipheriv('aes-256-cbc', UNIFI_KEY, iv);
  return Buffer.concat([iv, c.update(plain), c.final()]);
}

module.exports = { gzip, zip, tar, encryptUnf, encryptUnfTrimmed, encryptUnifi };
