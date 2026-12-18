'use strict';
// Minimal BSON encoder for fixtures. Written by hand (no `bson` package) so the
// fixtures can carry things a well-behaved library refuses to write: an own
// "__proto__" key, 200-level nesting, arbitrary collection names.

class ObjectId {
  constructor(hex) {
    if (!/^[0-9a-f]{24}$/.test(hex)) throw new Error('bad ObjectId ' + hex);
    this.hex = hex;
  }
  toString() { return this.hex; }
  toJSON() { return this.hex; }
}
class Long { constructor(n) { this.n = BigInt(n); } }
// A pre-encoded embedded document (lets fixtures nest deeper than the JS stack allows).
class RawDoc { constructor(buf) { this.buf = buf; } }
class Double { constructor(n) { this.n = Number(n); } }

let oidCounter = 0;
// Deterministic ids: a fixed "timestamp" prefix plus a counter, so fixtures are reproducible.
function oid(tag = 0) {
  oidCounter++;
  return new ObjectId('65f0c0de' + tag.toString(16).padStart(4, '0') + oidCounter.toString(16).padStart(12, '0'));
}

function cstr(s) {
  const b = Buffer.from(s, 'utf8');
  if (b.includes(0)) throw new Error('NUL in key');
  return Buffer.concat([b, Buffer.from([0])]);
}
function str(s) {
  const b = Buffer.from(s, 'utf8');
  const len = Buffer.alloc(4); len.writeInt32LE(b.length + 1);
  return Buffer.concat([len, b, Buffer.from([0])]);
}

function element(key, v) {
  const k = cstr(key);
  const t = (type, body) => Buffer.concat([Buffer.from([type]), k, body]);
  if (v === null || v === undefined) return t(0x0a, Buffer.alloc(0));
  if (v instanceof RawDoc) return t(0x03, v.buf);
  if (v instanceof ObjectId) return t(0x07, Buffer.from(v.hex, 'hex'));
  if (v instanceof Long) { const b = Buffer.alloc(8); b.writeBigInt64LE(v.n); return t(0x12, b); }
  if (v instanceof Double) { const b = Buffer.alloc(8); b.writeDoubleLE(v.n); return t(0x01, b); }
  if (v instanceof Date) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v.getTime())); return t(0x09, b); }
  if (Buffer.isBuffer(v)) {
    const len = Buffer.alloc(4); len.writeInt32LE(v.length);
    return t(0x05, Buffer.concat([len, Buffer.from([0]), v]));
  }
  switch (typeof v) {
    case 'string': return t(0x02, str(v));
    case 'boolean': return t(0x08, Buffer.from([v ? 1 : 0]));
    case 'bigint': { const b = Buffer.alloc(8); b.writeBigInt64LE(v); return t(0x12, b); }
    case 'number': {
      if (Number.isInteger(v) && v >= -2147483648 && v <= 2147483647) { const b = Buffer.alloc(4); b.writeInt32LE(v); return t(0x10, b); }
      if (Number.isInteger(v)) { const b = Buffer.alloc(8); b.writeBigInt64LE(BigInt(v)); return t(0x12, b); }
      const b = Buffer.alloc(8); b.writeDoubleLE(v); return t(0x01, b);
    }
    case 'object':
      if (Array.isArray(v)) return t(0x04, encode(Object.fromEntries(v.map((x, i) => [String(i), x]))));
      return t(0x03, encode(v));
  }
  throw new Error('cannot encode ' + typeof v + ' at ' + key);
}

// Encode one document. Object.keys() returns an own "__proto__" key (created via
// JSON.parse or defineProperty), so it is written like any other field.
function encode(doc) {
  const parts = Object.keys(doc).map(k => element(k, doc[k]));
  const body = Buffer.concat(parts);
  const out = Buffer.alloc(4 + body.length + 1);
  out.writeInt32LE(out.length);
  body.copy(out, 4);
  return out;
}

const int32 = n => { const b = Buffer.alloc(4); b.writeInt32LE(n); return b; };

// UniFi Network 10.x plain stream: {__cmd:"select", collection} then the docs.
function selectStream(collections) {
  const parts = [];
  for (const [name, docs] of Object.entries(collections)) {
    parts.push(encode({ __cmd: 'select', collection: name }));
    for (const d of docs) parts.push(encode(d));
  }
  return Buffer.concat(parts);
}

// mongodump --archive (mongo-tools archive/prelude.go + multiplexer):
//   magic 0x8199e26d (LE)
//   prelude header doc {concurrent_collections, version, server_version, tool_version}
//   one metadata doc per collection {db, collection, metadata(JSON string), size, type}
//   terminator int32 -1
//   body: per collection: {db, collection, EOF:false, CRC:int64} docs... -1
//         then {db, collection, EOF:true, CRC:int64} -1
function mongodumpArchive(collections, db = 'ace') {
  const parts = [int32(0x8199e26d | 0)];
  parts.push(encode({ concurrent_collections: 1, version: '0.1', server_version: '7.0.0', tool_version: '100.9.0' }));
  for (const name of Object.keys(collections)) {
    parts.push(encode({ db, collection: name, metadata: JSON.stringify({ indexes: [{ v: 2, key: { _id: 1 }, name: '_id_' }] }), size: 0, type: 'collection' }));
  }
  parts.push(int32(-1));
  for (const [name, docs] of Object.entries(collections)) {
    if (docs.length) {
      parts.push(encode({ db, collection: name, EOF: false, CRC: new Long(0) }));
      for (const d of docs) parts.push(encode(d));
      parts.push(int32(-1));
    }
    parts.push(encode({ db, collection: name, EOF: true, CRC: new Long(0) }));
    parts.push(int32(-1));
  }
  return Buffer.concat(parts);
}

// {key:{key:{...{leaf:1}}}} nested `depth` times, built iteratively.
function deepDoc(depth, key = 'd') {
  let inner = encode({ leaf: 1 });
  for (let i = 0; i < depth; i++) inner = encode({ [key]: new RawDoc(inner) });
  return new RawDoc(inner);
}

module.exports = { RawDoc, deepDoc, ObjectId, Long, Double, oid, encode, selectStream, mongodumpArchive };
