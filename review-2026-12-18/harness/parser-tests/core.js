
// ─── Constants ───────────────────────────────────────────────────────────
const UNF_KEY = new TextEncoder().encode('bcyangkmluohmars');
const UNF_IV  = new TextEncoder().encode('ubntenterpriseap');
const UNIFI_KEY_HEX = 'e383b7c53698b36d4baea4ed22181ef73676bfd5d5b90005d9845ffd5dce985f';
const UNIFI_KEY = Uint8Array.from(UNIFI_KEY_HEX.match(/.{2}/g).map(b => parseInt(b, 16)));
const ARCHIVE_MAGIC = 0x8199e26d;

// ─── Helpers ─────────────────────────────────────────────────────────────
const status = (msg, cls = '') => {
  const el = document.getElementById('status');
  el.textContent = msg;
  el.className = 'header-status ' + cls;
};
const toast = (msg, isError = false) => {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 1800);
};
// One spreadsheet cell: no tabs or line breaks, and no leading = + - @ that
// Excel or Sheets would run as a formula when the TSV is pasted.
const tsvCell = v => {
  const s = String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  return /^[=+\-@]/.test(s) ? "'" + s : s;
};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const bufToHex = b => Array.from(b).map(x => x.toString(16).padStart(2,'0')).join('');
const fmtBytes = n => {
  if (!n) return '—';
  const u = ['B','KB','MB','GB','TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 1 : 0)} ${u[i]}`;
};
const fmtDate = d => {
  if (!d) return '';
  const dt = d instanceof Date ? d : new Date(d);
  if (isNaN(dt)) return String(d);
  return dt.toISOString().replace('T', ' ').slice(0, 19);
};
const fmtUptime = s => {
  if (!s || typeof s !== 'number') return '';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
};

// ─── Minimal BSON Decoder ────────────────────────────────────────────────
function bson(buf, off = 0) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const bad = what => { throw new Error(`malformed BSON (${what}) at ${pos}`); };
  let pos = off;
  if (off + 5 > buf.byteLength) bad('document header');
  const totalLen = view.getInt32(off, true);
  if (totalLen < 5 || off + totalLen > buf.byteLength) bad('document length');
  const end = off + totalLen;
  const need = n => { if (n < 0 || pos + n > end) bad('field length'); };
  const cstring = () => {
    let p = pos;
    while (p < end && buf[p] !== 0) p++;
    if (p >= end) bad('unterminated string');
    const out = td.decode(buf.subarray(pos, p));
    pos = p + 1;
    return out;
  };
  const string = () => {
    need(4);
    const sl = view.getInt32(pos, true); pos += 4;
    if (sl < 1) bad('string length');
    need(sl);
    const out = td.decode(buf.subarray(pos, pos + sl - 1));
    pos += sl;
    return out;
  };
  const doc = {};
  pos = off + 4;
  const td = new TextDecoder('utf-8');
  while (pos < end - 1) {
    const type = buf[pos++];
    if (type === 0) break;
    const name = cstring();
    let v;
    switch (type) {
      case 0x01: need(8); v = view.getFloat64(pos, true); pos += 8; break;
      case 0x02: case 0x0D: case 0x0E: v = string(); break; // string, JavaScript code, symbol
      case 0x03: case 0x04: {
        need(4);
        const dl = view.getInt32(pos, true);
        if (dl < 5) bad('subdocument length');
        need(dl);
        const sub = bson(buf, pos);
        v = type === 0x04 ? Object.values(sub) : sub;
        pos += dl;
        break;
      }
      case 0x05: {
        need(5);
        const bl = view.getInt32(pos, true); pos += 4;
        const st = buf[pos++];
        if (bl < 0) bad('binary length');
        need(bl);
        v = { $binary: bufToHex(buf.subarray(pos, pos + bl)), $subtype: st };
        pos += bl;
        break;
      }
      case 0x07: need(12); v = bufToHex(buf.subarray(pos, pos + 12)); pos += 12; break;
      case 0x08: need(1); v = buf[pos++] === 1; break;
      case 0x09: { need(8); const lo = view.getUint32(pos, true); const hi = view.getInt32(pos + 4, true); v = new Date(hi * 4294967296 + lo); pos += 8; break; }
      case 0x0A: v = null; break;
      case 0x0B: { const re = cstring(); const fl = cstring(); v = { $regex: re, $options: fl }; break; }
      case 0x0C: { const ref = string(); need(12); v = { $dbPointer: ref, $id: bufToHex(buf.subarray(pos, pos + 12)) }; pos += 12; break; }
      case 0x0F: { need(4); const dl = view.getInt32(pos, true); if (dl < 4) bad('code length'); need(dl); v = '<code>'; pos += dl; break; }
      case 0x10: need(4); v = view.getInt32(pos, true); pos += 4; break;
      // Timestamp: the increment is stored in the low 4 bytes, the seconds in the high 4.
      case 0x11: { need(8); const i = view.getUint32(pos, true); const t = view.getUint32(pos + 4, true); v = { $timestamp: { t, i } }; pos += 8; break; }
      case 0x12: { need(8); const lo = view.getUint32(pos, true); const hi = view.getInt32(pos + 4, true); v = hi * 4294967296 + lo; pos += 8; break; }
      case 0x06: v = undefined; break;
      case 0x13: { need(16); v = bufToHex(buf.subarray(pos, pos + 16)); pos += 16; break; }
      case 0xFF: case 0x7F: v = null; break;
      default: throw new Error(`Unknown BSON type 0x${type.toString(16)} at ${pos}`);
    }
    doc[name] = v;
  }
  return doc;
}

// ─── Parse mongodump --archive ───────────────────────────────────────────
function parseArchive(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const magic = view.getUint32(0, true);
  if (magic !== ARCHIVE_MAGIC) return parsePlainStream(buf);
  let pos = 4;
  const collections = new Map();
  let inMetadata = true;
  let currentNs = null;
  let aligned = true;
  while (pos < buf.byteLength) {
    const peek = view.getInt32(pos, true);
    if (peek === -1) { pos += 4; inMetadata = false; currentNs = null; continue; }
    if (peek < 5 || peek > buf.byteLength - pos || buf[pos + peek - 1] !== 0) {
      if (aligned && peek > buf.byteLength - pos) break; // truncated final document
      aligned = false; pos += 1; continue;
    }
    let doc;
    try { doc = bson(buf, pos); } catch { pos += peek; aligned = true; continue; }
    pos += peek;
    aligned = true;
    if (inMetadata && 'db' in doc && 'collection' in doc) {
      const ns = `${doc.db}.${doc.collection}`;
      if (!collections.has(ns)) collections.set(ns, { db: doc.db, name: doc.collection, docs: [] });
    } else if ('db' in doc && 'collection' in doc && ('EOF' in doc || 'CRC' in doc)) {
      const ns = `${doc.db}.${doc.collection}`;
      if (!collections.has(ns)) collections.set(ns, { db: doc.db, name: doc.collection, docs: [] });
      currentNs = ns;
      if (doc.EOF === true) { pos += 4; currentNs = null; }
    } else if (currentNs) {
      collections.get(currentNs).docs.push(doc);
    }
  }
  return collections;
}
// Parse the plain BSON stream inside a classic .unf db.gz, where a
// `{__cmd: "select", collection: "<name>"}` document marks the start of each
// collection. mongodump --archive streams are handled by parseArchive.
function parsePlainStream(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const cols = new Map();
  let currentCol = null;
  let pos = 0;
  let aligned = true;
  const ensure = (name, db = 'ace') => {
    const ns = `${db}.${name}`;
    if (!cols.has(ns)) cols.set(ns, { db, name, docs: [] });
    return cols.get(ns);
  };
  while (pos < buf.byteLength - 4) {
    const len = view.getInt32(pos, true);
    if (len < 5 || len > buf.byteLength - pos || buf[pos + len - 1] !== 0) {
      if (aligned && len > buf.byteLength - pos) break; // truncated final document
      aligned = false; pos++; continue;
    }
    let doc;
    try { doc = bson(buf, pos); } catch { pos += len; aligned = true; continue; }
    pos += len;
    aligned = true;

    // Namespace marker: { __cmd: "select", collection: "<name>" }
    if (doc.__cmd === 'select' && typeof doc.collection === 'string') {
      currentCol = ensure(doc.collection);
      continue;
    }
    // Skip any other control/meta documents
    if (doc.__cmd) continue;
    if (Object.keys(doc).length === 0) continue;

    if (currentCol) {
      currentCol.docs.push(doc);
    } else {
      ensure('misc', 'unknown').docs.push(doc);
    }
  }
  return cols;
}

// ─── PostgreSQL JSONL decoder and view compatibility ─────────────────────
// Source collections retain their table names, columns and typed values.
// Only viewCollections are adapted to the field names used by the UI.
const SOURCE_DOCUMENTS = new WeakMap();
const POSTGRES_TABLE_ALIASES = Object.freeze({
  network_conf: 'networkconf', wlan_conf: 'wlanconf', user_client: 'user',
  firewall_group: 'firewallgroup', port_forward: 'portforward', port_conf: 'portconf',
  ap_group: 'apgroup', user_group: 'usergroup', radius_profile: 'radiusprofile',
  radius_user: 'account', schedule_task: 'scheduletask', dynamic_dns: 'dynamicdns',
  dhcp_option: 'dhcpoption', hotspot_operation: 'hotspotop',
  hotspot_package: 'hotspotpackage', hotspot2_conf: 'hotspot2conf',
});

function decodePostgresValue(value) {
  if (Array.isArray(value)) return value.map(decodePostgresValue);
  if (!value || typeof value !== 'object') return value;
  if (Object.hasOwn(value, '_vt')) {
    if (value._vt === 'uuid' && typeof value.value === 'string') return value.value;
    if (value._vt === 'jsonb' && typeof value.json === 'string') {
      // JSONB is application data, not another layer of export wrappers.
      return JSON.parse(value.json);
    }
    // Another typed value (timestamptz, inet, numeric...): show what it carries
    // rather than rejecting the whole backup over one column.
    if (Object.hasOwn(value, 'value')) return value.value;
    if (typeof value.json === 'string') return value.json;
    return value;
  }
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodePostgresValue(v)]));
}

function parsePostgresJsonl(buf) {
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^\uFEFF/, '').split(/\r?\n/);
  const collections = new Map();
  let table = null;
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    let row;
    try { row = JSON.parse(lines[i]); }
    catch { throw new Error(`invalid PostgreSQL JSONL at line ${i + 1}`); }
    const fail = reason => { throw new Error(`PostgreSQL JSONL line ${i + 1}: ${reason}`); };
    if (!row || typeof row !== 'object' || Array.isArray(row)) fail('expected a table or row record');
    if (row._t === 'table') {
      if (typeof row.schema !== 'string' || !row.schema || typeof row.table !== 'string' || !row.table ||
          !Array.isArray(row.columns) || !row.columns.every(c => typeof c === 'string' && c) ||
          new Set(row.columns).size !== row.columns.length) fail('invalid table definition');
      const ns = `${row.schema}.${row.table}`;
      if (collections.has(ns)) fail('duplicate table definition');
      table = { db: row.schema, name: row.table, columns: row.columns.slice(), docs: [] };
      collections.set(ns, table);
    } else if (row._t === 'row') {
      if (!table) fail('row precedes its table definition');
      if (!Array.isArray(row.v) || row.v.length !== table.columns.length) fail('row width does not match table columns');
      const doc = Object.fromEntries(table.columns.map((column, n) => [column, row.v[n]]));
      try { decodePostgresValue(doc); }
      catch { fail('invalid or unsupported typed value'); }
      table.docs.push(doc);
    } else fail('unsupported record type');
  }
  if (!collections.size) throw new Error('no PostgreSQL tables found');
  return collections;
}

function postgresViewCollections(collections) {
  const views = new Map();
  const idMap = new Map();
  for (const c of collections.values()) {
    if (c.db !== 'config' || c.name !== 'id_mapping') continue;
    for (const raw of c.docs) {
      const row = decodePostgresValue(raw);
      if (typeof row.source === 'string' && typeof row.target === 'string') {
        // Ambiguous historical IDs remain visible instead of resolving incorrectly.
        idMap.set(row.source, idMap.has(row.source) && idMap.get(row.source) !== row.target ? null : row.target);
      }
    }
  }
  const reference = value => typeof value === 'string' ? (idMap.get(value) || value) : value;
  const normaliseReferences = (value, key = '') => {
    if (Array.isArray(value)) return value.map(v => normaliseReferences(v, key));
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, normaliseReferences(v, k)]));
    return /(?:^_id$|_ids?$)/.test(key) ? reference(value) : value;
  };
  const alias = (doc, to, from) => {
    if (doc[to] == null && doc[from] != null) doc[to] = doc[from];
  };
  const fieldAliases = {
    site: { desc: 'description' },
    networkconf: { networkgroup: 'network_group', wan_networkgroup: 'wan_network_group', usergroup_id: 'user_group_id', dpi_group: 'dpi_group_id' },
    wlanconf: { x_passphrase: 'passphrase', x_iapp_key: 'iapp_key', networkconf_id: 'network_conf_id', usergroup_id: 'user_group_id', radiusprofile_id: 'radius_profile_id', hotspot2conf_id: 'hotspot2_conf_id' },
    user: { use_fixedip: 'use_fixed_ip', usergroup_id: 'user_group_id', wlanconf_id: 'wlan_conf_id', ip: 'last_ip', network_id: 'last_connection_network_id' },
    device: { cfgversion: 'config_version' },
    firewallgroup: { group_type: 'type' },
    portforward: { src: 'source_ip', dst_port: 'destination_port', dst_ip: 'destination_ip', fwd: 'forward_ip', fwd_port: 'forward_port', proto: 'protocol', pfwd_interface: 'destination_interface', src_limiting_enabled: 'source_limiting_enabled' },
    dynamicdns: { x_password: 'password', interface: 'interface_name' },
    scheduletask: { cron: 'cron_expression' },
    admin: { is_super: 'is_super_admin', x_shadow: 'shadow', last_login_from: 'last_login_ip' },
    apgroup: { attr_no_delete: 'non_deletable' },
    firewall_zone: { attr_no_edit: 'no_edit' },
    wireguard_user: { preshared_key: 'pre_shared_key' },
  };
  for (const [ns, c] of collections) {
    const name = c.db === 'config' ? (POSTGRES_TABLE_ALIASES[c.name] || c.name) : c.name;
    const docs = c.docs.map(raw => {
      const decoded = decodePostgresValue(raw);
      const { dynamic_part: dynamic, ...columns } = decoded;
      if (dynamic != null && (Array.isArray(dynamic) || typeof dynamic !== 'object')) {
        throw new Error(`invalid dynamic_part in ${ns}`);
      }
      // Explicit relational columns take precedence, including false and null.
      const doc = normaliseReferences({ ...(dynamic || {}), ...columns, _id: columns.id });
      alias(doc, 'attr_hidden_id', 'hidden_id');
      for (const [to, from] of Object.entries(fieldAliases[name] || {})) alias(doc, to, from);
      if (name === 'device') doc.type = String(doc.type || 'other').toLowerCase();
      if (name === 'firewallgroup') {
        doc.group_type = ({ PORT: 'port-group', IPV4_ADDRESS: 'address-group', IPV6_ADDRESS: 'ipv6-address-group' })[doc.group_type] || doc.group_type;
      }
      SOURCE_DOCUMENTS.set(doc, raw);
      return doc;
    });
    views.set(ns, { db: c.db, name, docs });
  }
  return views;
}

function decodeDatabase(buf, hint = '') {
  let pos = 0;
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) pos = 3;
  while (pos < buf.length && [9, 10, 13, 32].includes(buf[pos])) pos++;
  if (hint === 'postgres_v1' || buf[pos] === 0x7b) {
    const collections = parsePostgresJsonl(buf);
    return { collections, viewCollections: postgresViewCollections(collections), databaseFormat: 'postgres_v1' };
  }
  if (buf.length < 5) throw new Error('database is empty or truncated');
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const head = view.getUint32(0, true);
  if (head !== ARCHIVE_MAGIC && (head < 5 || head > buf.length || buf[head - 1] !== 0)) {
    throw new Error('unsupported database format (expected BSON or PostgreSQL JSONL)');
  }
  const collections = parseArchive(buf);
  if (!collections.size) throw new Error('no BSON collections found');
  return { collections, databaseFormat: head === ARCHIVE_MAGIC ? 'mongodump_archive' : 'bson_stream' };
}

// ─── Decrypt ─────────────────────────────────────────────────────────────
function isZip(buf) {
  return buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 0x03 || buf[2] === 0x05 || buf[2] === 0x07);
}
function isGzip(buf) { return buf[0] === 0x1f && buf[1] === 0x8b; }
function isTar(buf) {
  return buf.byteLength >= 512 && buf[257] === 0x75 && buf[258] === 0x73 && buf[259] === 0x74 && buf[260] === 0x61 && buf[261] === 0x72; // "ustar"
}
// UniFi trims the encrypted .unf to a whole number of AES blocks, which cuts
// off the end of the zip's 22-byte end-of-central-directory record, so a strict
// reader rejects the file. The central directory itself is intact: find it by
// walking back from the last EOCD signature and write a fresh EOCD record.
function repairZip(z) {
  const u16 = p => z[p] | z[p + 1] << 8;
  let end = -1;
  for (let i = z.byteLength - 4; i >= Math.max(0, z.byteLength - 65557); i--) {
    if (z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 0x05 && z[i + 3] === 0x06) { end = i; break; }
  }
  if (end < 0) return null;
  // The central directory is the earliest run of headers that chains exactly to `end`.
  // A header already reached from an earlier candidate cannot start a better chain,
  // so skip it: that keeps the scan linear in the file size.
  const isCentral = p => z[p] === 0x50 && z[p + 1] === 0x4b && z[p + 2] === 0x01 && z[p + 3] === 0x02;
  const visited = new Set();
  for (let c = 0; c < end; c++) {
    if (!isCentral(c) || visited.has(c)) continue;
    let p = c, n = 0;
    while (p + 46 <= end && isCentral(p)) {
      visited.add(p);
      p += 46 + u16(p + 28) + u16(p + 30) + u16(p + 32);
      n++;
    }
    if (p !== end || !n || n > 0xffff) continue;
    const out = new Uint8Array(end + 22);
    out.set(z.subarray(0, end));
    const v = new DataView(out.buffer);
    v.setUint32(end, 0x06054b50, true);
    v.setUint16(end + 8, n, true);
    v.setUint16(end + 10, n, true);
    v.setUint32(end + 12, end - c, true);
    v.setUint32(end + 16, c, true);
    return out;
  }
  return null;
}
// Only inflate the files the reader uses, and only at a size deflate can reach.
const UNF_NEEDED = new Set(['db.gz', 'db', 'db-config.jsonl.gz', 'version', 'format', 'timestamp', 'system.properties']);
const unzipFilter = f => UNF_NEEDED.has(f.name.split('/').pop()) && f.originalSize <= Math.max(f.size, 1) * MAX_INFLATE_RATIO;
function unzipTolerant(buf) {
  try { return fflate.unzipSync(buf, { filter: unzipFilter }); }
  catch (e) {
    const fixed = repairZip(buf);
    if (!fixed) throw e;
    return fflate.unzipSync(fixed, { filter: unzipFilter });
  }
}
function decrypt(buf) {
  if (isZip(buf)) return buf;
  if (buf.byteLength % 16 !== 0) buf = buf.subarray(0, buf.byteLength - (buf.byteLength % 16));
  return new aesjs.ModeOfOperation.cbc(UNF_KEY, UNF_IV).decrypt(buf);
}
function decryptUnifi(buf) {
  const iv = buf.subarray(0, 16);
  let ct = buf.subarray(16);
  if (ct.byteLength % 16 !== 0) ct = ct.subarray(0, ct.byteLength - (ct.byteLength % 16));
  return new aesjs.ModeOfOperation.cbc(UNIFI_KEY, iv).decrypt(ct);
}
// Deflate cannot expand data more than about 1032:1, so a larger size claimed in a
// gzip trailer or zip header is forged. Never preallocate on such a claim.
const MAX_INFLATE_RATIO = 1100;
function gunzipStreaming(buf) {
  const chunks = [];
  let total = 0;
  const g = new fflate.Gunzip(chunk => { chunks.push(chunk); total += chunk.length; });
  g.push(buf, true);
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) { out.set(c, o); o += c.length; }
  return out;
}
function tolerantGunzip(buf) {
  const claimed = buf.byteLength >= 18
    ? (buf[buf.byteLength - 4] | buf[buf.byteLength - 3] << 8 | buf[buf.byteLength - 2] << 16 | buf[buf.byteLength - 1] << 24) >>> 0
    : 0;
  try {
    if (claimed > buf.byteLength * MAX_INFLATE_RATIO) return gunzipStreaming(buf);
    return fflate.gunzipSync(buf);
  } catch {
    // Trailing junk or a bad trailer: decode what the stream itself describes.
    try { return gunzipStreaming(buf); } catch {}
    throw new Error('decompression failed');
  }
}
function tarEntries(buf) {
  const td = new TextDecoder();
  const entries = [];
  let pos = 0;
  let longName = null;
  while (pos + 512 <= buf.byteLength) {
    if (buf[pos] === 0) break;
    const name = td.decode(buf.subarray(pos, pos + 100)).replace(/\0.*$/, '');
    const prefix = td.decode(buf.subarray(pos + 345, pos + 345 + 155)).replace(/\0.*$/, '');
    const sizeStr = td.decode(buf.subarray(pos + 124, pos + 136)).replace(/[\0 ]/g, '');
    if (sizeStr && !/^[0-7]+$/.test(sizeStr)) throw new Error('corrupt TAR header');
    const size = sizeStr ? parseInt(sizeStr, 8) : 0;
    const typeflag = String.fromCharCode(buf[pos + 156] || 0x30);
    pos += 512;
    if (typeflag === 'L') { // GNU long name: the next entry's full path is the payload
      longName = td.decode(buf.subarray(pos, pos + size)).replace(/\0.*$/, '');
      pos += Math.ceil(size / 512) * 512;
      continue;
    }
    const fullName = longName ?? (prefix ? `${prefix}/${name}` : name);
    longName = null;
    if (typeflag === '0' || typeflag === '\0' || typeflag === '\x00') {
      entries.push({ name: fullName, data: buf.subarray(pos, pos + size) });
    }
    pos += Math.ceil(size / 512) * 512;
  }
  return entries;
}

// ─── Top-level load ──────────────────────────────────────────────────────
// Give the browser a moment to paint the status line before a long synchronous step.
const paint = () => new Promise(r => setTimeout(r, 16));
let LOAD_SEQ = 0;
