'use strict';
// Turn the Mongo-shaped dataset into the PostgreSQL JSONL layout (`postgres_v1`):
//   {"_t":"table","schema":"config","table":"network_conf","columns":[...]}
//   {"_t":"row","v":[...]}            one per row, values in column order
// UUID and JSONB values are typed: {"_vt":"uuid","value":...}, {"_vt":"jsonb","json":"..."}.
// Table and field names are the renamed PostgreSQL ones that index.html maps back
// (POSTGRES_TABLE_ALIASES and fieldAliases in postgresViewCollections).
const crypto = require('crypto');
const { ObjectId, Long } = require('./bson');

const TABLE = {
  networkconf: 'network_conf', wlanconf: 'wlan_conf', user: 'user_client', firewallgroup: 'firewall_group',
  portforward: 'port_forward', portconf: 'port_conf', apgroup: 'ap_group', usergroup: 'user_group',
  radiusprofile: 'radius_profile', account: 'radius_user', scheduletask: 'schedule_task', dynamicdns: 'dynamic_dns',
  dhcpoption: 'dhcp_option', hotspotop: 'hotspot_operation', hotspotpackage: 'hotspot_package',
  // Not in the reader's alias table: kept to see what happens to them.
  firewallrule: 'firewall_rule', wlangroup: 'wlan_group',
};
// Reverse of index.html fieldAliases: Mongo name -> PostgreSQL name.
const FIELD = {
  site: { desc: 'description', attr_hidden_id: 'hidden_id' },
  networkconf: { networkgroup: 'network_group', wan_networkgroup: 'wan_network_group', usergroup_id: 'user_group_id' },
  wlanconf: { x_passphrase: 'passphrase', x_iapp_key: 'iapp_key', networkconf_id: 'network_conf_id', usergroup_id: 'user_group_id', radiusprofile_id: 'radius_profile_id' },
  user: { use_fixedip: 'use_fixed_ip', usergroup_id: 'user_group_id', last_ip: 'last_ip', network_id: 'last_connection_network_id' },
  device: { cfgversion: 'config_version' },
  firewallgroup: { group_type: 'type' },
  portforward: { src: 'source_ip', dst_port: 'destination_port', fwd: 'forward_ip', fwd_port: 'forward_port', proto: 'protocol', pfwd_interface: 'destination_interface' },
  dynamicdns: { x_password: 'password', interface: 'interface_name' },
  scheduletask: { cron: 'cron_expression' },
  admin: { is_super: 'is_super_admin', x_shadow: 'shadow', last_login_from: 'last_login_ip' },
  apgroup: { attr_no_delete: 'non_deletable' },
  wireguard_user: { preshared_key: 'pre_shared_key' },
};
const GROUP_TYPE = { 'port-group': 'PORT', 'address-group': 'IPV4_ADDRESS', 'ipv6-address-group': 'IPV6_ADDRESS' };
// Scalar fields promoted to real columns; everything else lands in dynamic_part.
const EXPLICIT = new Set(['name', 'enabled', 'purpose', 'vlan', 'ip_subnet', 'passphrase', 'security', 'mac', 'type', 'model', 'key',
  'description', 'hidden_id', 'network_conf_id', 'use_fixed_ip', 'fixed_ip', 'last_connection_network_id', 'shadow', 'is_super_admin',
  'source_ip', 'destination_port', 'forward_ip', 'forward_port', 'protocol', 'password', 'interface_name', 'cron_expression', 'pre_shared_key']);
const SKIP = new Set(['firewallzone', 'firewallzonepolicy', 'schedule_task', 'dhcp_option', 'event']);

const uuidFor = hex => {
  const h = crypto.createHash('sha1').update('fixture:' + hex).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

function toPostgresJsonl(dataset, { legacyRefs = true } = {}) {
  const known = new Set();
  for (const docs of Object.values(dataset)) for (const d of docs) if (d._id instanceof ObjectId) known.add(d._id.hex);
  const mapping = [];
  // Plain JSON for dynamic_part; ids become uuids, except a few reference fields that
  // keep the legacy ObjectId so the reader has to resolve them through id_mapping.
  const plain = (v, key, keepLegacy) => {
    if (v instanceof ObjectId) return uuidFor(v.hex);
    if (v instanceof Long) return Number(v.n);
    if (v instanceof Date) return v.toISOString();
    if (Array.isArray(v)) return v.map(x => plain(x, key, keepLegacy));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x, k, keepLegacy)]));
    if (typeof v === 'string' && known.has(v)) {
      if (keepLegacy && key !== 'site_id' && /(?:^_id$|_ids?$)/.test(key)) { mapping.push(v); return v; }
      return uuidFor(v);
    }
    return v;
  };
  const lines = [];
  const LEGACY_TABLES = new Set(['wlanconf', 'user', 'firewall_policy']);
  for (const [coll, docs] of Object.entries(dataset)) {
    if (SKIP.has(coll)) continue;
    const table = TABLE[coll] || coll;
    const rename = FIELD[coll] || {};
    const rows = docs.map(d => {
      const out = {};
      for (const [k, v] of Object.entries(d)) {
        if (k === '_id') continue;
        let nk = rename[k] || k, nv = plain(v, nk, legacyRefs && LEGACY_TABLES.has(coll));
        if (coll === 'firewallgroup' && k === 'group_type') nv = GROUP_TYPE[v] || v;
        if (coll === 'device' && k === 'type') nv = String(v).toUpperCase();
        out[nk] = nv;
      }
      return { id: uuidFor(d._id.hex), out };
    });
    const explicit = [...new Set(rows.flatMap(r => Object.keys(r.out).filter(k => EXPLICIT.has(k) && (r.out[k] === null || typeof r.out[k] !== 'object'))))].sort();
    const columns = ['id', ...(coll === 'site' || coll === 'admin' ? [] : ['site_id']), ...explicit, 'dynamic_part', 'updated_at'];
    lines.push({ _t: 'table', schema: 'config', table, columns });
    for (const { id, out } of rows) {
      const dyn = Object.fromEntries(Object.entries(out).filter(([k]) => !explicit.includes(k) && k !== 'site_id'));
      lines.push({ _t: 'row', v: columns.map(c => {
        if (c === 'id') return { _vt: 'uuid', value: id };
        if (c === 'site_id') return out.site_id ? { _vt: 'uuid', value: out.site_id } : null;
        if (c === 'dynamic_part') return Object.keys(dyn).length ? { _vt: 'jsonb', json: JSON.stringify(dyn) } : null;
        if (c === 'updated_at') return { _vt: 'timestamptz', value: '2026-03-01T09:00:00+00:00' };
        return out[c] === undefined ? null : out[c];
      }) });
    }
  }
  // Legacy ObjectId -> UUID mapping for references that still carry the old id.
  lines.push({ _t: 'table', schema: 'config', table: 'id_mapping', columns: ['source', 'target', 'collection'] });
  for (const hex of [...new Set(mapping)]) lines.push({ _t: 'row', v: [hex, uuidFor(hex), null] });
  // A non-config schema table passes through untouched.
  lines.push({ _t: 'table', schema: 'public', table: 'schema_migrations', columns: ['version', 'applied_at'] });
  lines.push({ _t: 'row', v: ['20260101000000', { _vt: 'timestamptz', value: '2026-01-01T00:00:00+00:00' }] });
  return { jsonl: lines.map(l => JSON.stringify(l)).join('\n') + '\n', legacyRefCount: new Set(mapping).size };
}

module.exports = { toPostgresJsonl, uuidFor };
