#!/usr/bin/env node
'use strict';
// Generate synthetic UniFi backups into ./out (or the directory given as argv[2]).
// Every value is fake; see lib/dataset.js.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { encode, selectStream, mongodumpArchive } = require('./lib/bson');
const { gzip, zip, tar, encryptUnf, encryptUnfTrimmed, encryptUnifi } = require('./lib/containers');
const { buildDataset, mac, T0 } = require('./lib/dataset');
const { toPostgresJsonl } = require('./lib/postgres');

const OUT = path.resolve(process.argv[2] || path.join(__dirname, 'out'));
fs.mkdirSync(OUT, { recursive: true });
const manifest = {};
const write = (name, buf, info = {}) => {
  fs.writeFileSync(path.join(OUT, name), buf);
  manifest[name] = { bytes: buf.length, sha256: crypto.createHash('sha256').update(buf).digest('hex'), ...info };
};
const counts = ds => Object.fromEntries(Object.entries(ds).map(([k, v]) => [k, v.length]));

const unfMembers = (dbName, dbGz, format) => ({
  [dbName]: dbGz,
  'db_stat.gz': gzip(encode({ __cmd: 'select', collection: 'stat_daily' })),
  version: '10.0.162\n',
  format: format + '\n',
  timestamp: String(T0.getTime()) + '\n',
  'system.properties': '# synthetic fixture\nunifi.http.port=8080\nunifi.https.port=8443\ndb.mongo.local=true\n',
});

// (a) Network 10.x select stream
const ds = buildDataset();
const selectZip = zip(unfMembers('db.gz', gzip(selectStream(ds)), 'bson'));
const selectUnf = encryptUnf(selectZip);
write('synthetic-mongo-select.unf', selectUnf, { kind: 'unf/bson_stream', collections: counts(ds) });
// (a') same zip, trimmed to whole AES blocks like UniFi's exporter (exercises repairZip)
write('synthetic-mongo-select-trimmed.unf', encryptUnfTrimmed(selectZip), { kind: 'unf/bson_stream (EOCD trimmed)', collections: counts(ds) });

// (b) mongodump --archive
write('synthetic-mongo-archive.unf', encryptUnf(zip(unfMembers('db.gz', gzip(mongodumpArchive(ds)), 'bson'))),
  { kind: 'unf/mongodump_archive', collections: counts(ds) });

// (c) PostgreSQL JSONL
const pg = toPostgresJsonl(buildDataset());
fs.writeFileSync(path.join(OUT, 'synthetic-postgres.db-config.jsonl'), pg.jsonl); // plain copy for reading
write('synthetic-postgres.unf', encryptUnf(zip(unfMembers('db-config.jsonl.gz', gzip(pg.jsonl), 'postgres_v1'))),
  { kind: 'unf/postgres_v1', legacyRefCount: pg.legacyRefCount,
    tables: pg.jsonl.split('\n').filter(Boolean).map(JSON.parse).reduce((acc, l) => {
      if (l._t === 'table') acc[`${l.schema}.${l.table}`] = 0; else acc[Object.keys(acc).pop()]++; return acc; }, {}) });

// (d) UniFi OS console backup
{
  const dsU = buildDataset();
  const files = {
    'backup/metadata.json': JSON.stringify({ hostname: 'fixture-console', platform: 'UDMPRO', firmware_version: '4.1.13', mac: mac(0x100),
      serial: 'FIXTURECONSOLE1', anonymous_id: '00000000-0000-4000-8000-000000000001', version: 2 }),
    'backup/package-versions.json': JSON.stringify({ 'unifi-network': '10.0.162', 'unifi-protect': '6.0.0', 'unifi-core': '4.1.13' }),
    'backup/users/unifi_devices.json': JSON.stringify([
      { hostname: 'fixture-console', shortname: 'UDMPRO', mac: mac(0x100), serial: 'FIXTURECONSOLE1', ip: '192.0.2.1', firmware_version: '4.1.13',
        id: 'fixture-device-id-1', console_id: 'fixture-console-id', status: 'online', adopted_at: Math.floor(T0 / 1000) - 86400 * 30, last_seen: Math.floor(T0 / 1000) },
      { hostname: 'fixture-nvr', shortname: 'UNVR', mac: mac(0x110), product_line: 'protect', status: 'offline' },
    ]),
    'backup/users/metadata.json': JSON.stringify({ account_id: 'fixture-sso-account-id' }),
    'backup/uos/manifest.json': JSON.stringify({ apps: ['network', 'protect'], created: T0.toISOString() }),
    'backup/ucore/system-data.json': JSON.stringify({ name: 'fixture-console', timezone: 'Australia/Brisbane' }),
    'backup/protect/protect.json': JSON.stringify({ note: 'placeholder, the reader only lists it' }),
    'backup/network/db.gz': gzip(selectStream(dsU)),
    'backup/network/version': '10.0.162\n',
    'backup/network/format': 'bson\n',
    'backup/network/timestamp': String(T0.getTime()) + '\n',
    'backup/network/system.properties': '# synthetic\n',
  };
  write('synthetic.unifi', encryptUnifi(gzip(tar(files))), { kind: 'unifi/tar.gz', collections: counts(dsU), tarFiles: Object.keys(files) });
}

// (e) hostile variants
{
  const h = buildDataset();
  h.wlanconf[0].name = '<img src=x onerror=window.__xss=1>';
  h.networkconf[1].name = '"><script>window.__xss=2</script>';
  h.user[3].hostname = 'javascript:window.__xss=3//laptop';
  h.user[3].name = 'javascript:window.__xss=3';
  h.device[0].model = '</textarea><img src=x onerror=window.__xss=7>';
  h.device[1].name = '" onmouseover="window.__xss=6" x="';
  // own "__proto__" key whose value is an object (JSON.parse makes it an own property)
  h.wlanconf.push(JSON.parse(JSON.stringify({ _id: '65f0c0de00aa0000000000f1', site_id: h.site[0]._id.hex, name: 'Fixture-ProtoTest', security: 'wpapsk', enabled: true })));
  h.wlanconf[h.wlanconf.length - 1]._id = require('./lib/bson').oid(0xaa);
  Object.defineProperty(h.wlanconf[h.wlanconf.length - 1], '__proto__', { value: { x_passphrase: 'proto-injected-pass', is_guest: true, hide_ssid: true }, enumerable: true, writable: true, configurable: true });
  Object.defineProperty(h.user[0], '__proto__', { value: 'proto-as-string', enumerable: true, writable: true, configurable: true });
  h.user[1].note = 'N'.repeat(50000);
  let deep = { leaf: 'bottom-of-200' };
  for (let i = 0; i < 199; i++) deep = { ['level' + (199 - i)]: deep };
  h.setting.push({ _id: require('./lib/bson').oid(0xab), site_id: h.site[0]._id.hex, key: 'deep_nesting', deep });
  h.setting.push({ _id: require('./lib/bson').oid(0xac), site_id: h.site[0]._id.hex, key: '<svg onload=window.__xss=5>', ['<img src=x onerror=window.__xss=8>']: 'field-name-probe' });
  h['<img src=x onerror=window.__xss=4>'] = [{ _id: require('./lib/bson').oid(0xad), probe: 'collection-name' }];
  const hostileZip = zip(unfMembers('db.gz', gzip(selectStream(h)), 'bson'));
  const hostile = encryptUnf(hostileZip);
  const hc = counts(h);
  write('hostile.unf', hostile, { kind: 'hostile', collections: hc });
  write('hostile-truncated-60pct.unf', selectUnf.subarray(0, Math.floor(selectUnf.length * 0.6)), { kind: 'truncated', expect: 'error' });
  write('hostile-wrong-magic.unf', crypto.createHash('sha512').update('not a backup').digest().subarray(0, 48), { kind: 'random bytes', expect: 'error' });
  write('hostile-wrong-magic-db.unf', encryptUnf(zip(unfMembers('db.gz', gzip(Buffer.concat([Buffer.from('DEADBEEF', 'hex'), Buffer.alloc(200, 7)])), 'bson'))),
    { kind: 'valid layers, db is not BSON', expect: 'error' });
  // 10,000 levels: deeper than any real backup, checks the recursive decoder does not take the page down.
  const deeper = require('./lib/bson').deepDoc(10000);
  const dd = buildDataset();
  dd.setting.push({ _id: require('./lib/bson').oid(0xae), site_id: dd.site[0]._id.hex, key: 'deep_10000', deeper });
  write('hostile-deep-10000.unf', encryptUnf(zip(unfMembers('db.gz', gzip(selectStream(dd)), 'bson'))), { kind: 'hostile deep', collections: counts(dd) });
  // PostgreSQL with an XSS probe and a __proto__ key inside JSONB
  const pgH = buildDataset();
  pgH.wlanconf[1].name = '<img src=x onerror=window.__xss=9>';
  const pgJ = toPostgresJsonl(pgH).jsonl.replace('"dynamic_part"', '"dynamic_part"');
  const lines = pgJ.split('\n');
  const i = lines.findIndex(l => l.includes('"table":"wlan_conf"'));
  const row = JSON.parse(lines[i + 1]);
  const cols = JSON.parse(lines[i]).columns;
  const di = cols.indexOf('dynamic_part');
  const dyn = JSON.parse(row.v[di].json);
  row.v[di].json = JSON.stringify(dyn).replace(/^\{/, '{"__proto__":{"polluted":"yes-from-jsonb"},');
  lines[i + 1] = JSON.stringify(row);
  write('hostile-postgres.unf', encryptUnf(zip(unfMembers('db-config.jsonl.gz', gzip(lines.join('\n')), 'postgres_v1'))), { kind: 'hostile postgres' });
}

fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(`wrote ${Object.keys(manifest).length} fixtures to ${OUT}`);
for (const [k, v] of Object.entries(manifest)) console.log(`  ${k.padEnd(40)} ${String(v.bytes).padStart(8)} B  ${v.kind}`);
