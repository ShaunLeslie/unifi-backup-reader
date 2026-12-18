import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^<script type="module">/, '').replace(/<\/script>\s*$/, '');
const stub = new Proxy(function(){}, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : stub, apply: () => stub, construct: () => stub });
globalThis.document = stub; globalThis.window = stub;
new Function(src + `\nglobalThis.__app = { parseArchive, TABS };`)();
const te = new TextEncoder();
function enc(doc) {
  const parts = [];
  for (const [k, v] of Object.entries(doc)) {
    const key = te.encode(k + '\0');
    if (typeof v === 'string') { const s = te.encode(v + '\0'); const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, s.length, true); parts.push(Uint8Array.of(2), key, b, s); }
    else if (typeof v === 'boolean') parts.push(Uint8Array.of(8), key, Uint8Array.of(v ? 1 : 0));
    else if (typeof v === 'number' && Number.isInteger(v) && Math.abs(v) < 2**31) { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, v, true); parts.push(Uint8Array.of(0x10), key, b); }
    else if (typeof v === 'number') { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v, true); parts.push(Uint8Array.of(1), key, b); }
    else if (Array.isArray(v)) parts.push(Uint8Array.of(4), key, enc(Object.fromEntries(v.map((x, i) => [String(i), x]))));
    else if (v && typeof v === 'object') parts.push(Uint8Array.of(3), key, enc(v));
  }
  const len = 4 + parts.reduce((a, p) => a + p.length, 0) + 1;
  const out = new Uint8Array(len); new DataView(out.buffer).setInt32(0, len, true);
  let o = 4; for (const p of parts) { out.set(p, o); o += p.length; } return out;
}
const N_CLIENTS = 15000, N_DEV = 800, N_NET = 40;
const nets = Array.from({length: N_NET}, (_, i) => ({ _id: 'n'+i, site_id: 's1', name: 'Net '+i, purpose: 'corporate', vlan: i+2, ip_subnet: `10.${i}.0.1/24`, dhcpd_enabled: true }));
const clients = Array.from({length: N_CLIENTS}, (_, i) => ({ _id: 'c'+i, site_id: 's1', mac: 'aa:bb:cc:'+i, name: 'client-'+i, hostname: 'host'+i, oui: 'Apple', network_id: 'n'+(i%N_NET), use_fixedip: i%10===0, fixed_ip: '10.0.0.'+(i%250), last_seen: 1700000000, first_seen: 1600000000, tx_bytes: 123456789, rx_bytes: 987654321, is_wired: i%2===0, extra1: 'x'.repeat(40), extra2: {a:1,b:[1,2,3]} }));
const port = i => ({ port_idx: i, name: 'Port '+i, up: true, speed: 1000, poe_mode: 'auto', poe_power: '3.2', rx_bytes: 1e9, tx_bytes: 1e9 });
const devices = Array.from({length: N_DEV}, (_, i) => ({ _id: 'd'+i, site_id: 's1', name: 'sw-'+i, model: 'USW48', type: 'usw', mac: 'de:ad:'+i, port_table: Array.from({length: 26}, (_, p) => port(p+1)), system_stats: {cpu: 5, mem: 30} }));
const chunks = [];
for (const [name, docs] of [['networkconf', nets], ['user', clients], ['device', devices]]) { chunks.push(enc({ __cmd: 'select', collection: name })); for (const d of docs) chunks.push(enc(d)); }
const total = chunks.reduce((a, c) => a + c.length, 0); const buf = new Uint8Array(total); let o = 0; for (const c of chunks) { buf.set(c, o); o += c.length; }
let t = performance.now(); const cols = globalThis.__app.parseArchive(buf); const parseMs = performance.now() - t;
const data = { meta: {}, fname: 'x', consoleMeta: {}, collections: cols };
t = performance.now(); let html = 0; for (const tab of globalThis.__app.TABS) html += tab.render(data).length; const renderMs = performance.now() - t;
console.log(`BSON ${(total/1e6).toFixed(1)} MB: parse ${Math.round(parseMs)} ms (${[...cols.values()].reduce((a,c)=>a+c.docs.length,0)} docs); render-to-string ${Math.round(renderMs)} ms -> ${(html/1e6).toFixed(0)} MB HTML`);
