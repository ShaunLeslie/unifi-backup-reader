const fflate = require('./bundled_fflate.js');
const zlib = require('zlib');
const payload = Buffer.alloc(300000, 'x');
const gz = zlib.gzipSync(payload);
function tryIt(label, buf) {
  try { const out = fflate.gunzipSync(new Uint8Array(buf)); console.log(label.padEnd(28), '->', out.length, 'bytes, no throw'); }
  catch (e) { console.log(label.padEnd(28), '-> THREW:', e.message); }
}
tryIt('clean gzip', gz);
tryIt('+1 trailing zero', Buffer.concat([gz, Buffer.alloc(1)]));
tryIt('+3 trailing zeros', Buffer.concat([gz, Buffer.alloc(3)]));
tryIt('+16 zeros (AES block pad)', Buffer.concat([gz, Buffer.alloc(16)]));
const bad = Buffer.from(gz); bad[bad.length-4] = 0x00; bad[bad.length-3] = 0x00; bad[bad.length-2]=0x01; bad[bad.length-1]=0x00; // ISIZE=65536
tryIt('ISIZE forged to 65536', bad);
const crcbad = Buffer.from(gz); crcbad[crcbad.length-8] ^= 0xff;
tryIt('CRC corrupted', crcbad);
// what the app's tolerantGunzip does: replicate its ISIZE ratio check then gunzipSync
console.log('\nApp tolerantGunzip path replicates this: it calls gunzipSync when ISIZE <= 1100x input, and only falls back on a throw.');
