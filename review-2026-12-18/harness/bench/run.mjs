import fs from 'node:fs';
const src = fs.readFileSync(process.argv[2], 'utf8').replace(/^<script type="module">/, '').replace(/<\/script>\s*$/, '');
const stub = new Proxy(function(){}, { get: (t, k) => k === Symbol.toPrimitive ? () => '' : stub, apply: () => stub, construct: () => stub });
globalThis.document = stub; globalThis.window = stub;
const exportsLine = `\nglobalThis.__app = { TABS, getCollection, renderClients, renderDevices, renderNetworks, renderFirewall, renderWlans };`;
const fn = new Function(src + exportsLine);
fn();
const { TABS } = globalThis.__app;
const N_CLIENTS = +process.argv[3] || 5000, N_DEV = +process.argv[4] || 300, N_NET = 40;
const nets = Array.from({length: N_NET}, (_, i) => ({ _id: 'n'+i, site_id: 's1', name: 'Net '+i, purpose: 'corporate', vlan: i+2, ip_subnet: `10.${i}.0.1/24`, dhcpd_enabled: true, dhcpd_start: `10.${i}.0.10`, dhcpd_stop: `10.${i}.0.250` }));
const clients = Array.from({length: N_CLIENTS}, (_, i) => ({ _id: 'c'+i, site_id: 's1', mac: 'aa:bb:cc:'+i, name: 'client-'+i, hostname: 'host'+i, oui: 'Apple', network_id: 'n'+(i%N_NET), use_fixedip: i%10===0, fixed_ip: '10.0.0.'+(i%250), last_seen: 1700000000, first_seen: 1600000000, tx_bytes: 123456789, rx_bytes: 987654321, is_wired: i%2===0, extra1: 'x'.repeat(40), extra2: {a:1,b:[1,2,3]} }));
const port = i => ({ port_idx: i, name: 'Port '+i, up: true, speed: 1000, poe_mode: 'auto', poe_power: '3.2', portconf_id: null, rx_bytes: 1e9, tx_bytes: 1e9, mac_table: [] });
const devices = Array.from({length: N_DEV}, (_, i) => ({ _id: 'd'+i, site_id: 's1', name: 'sw-'+i, model: 'USW48', type: i%3 ? 'usw':'uap', mac: 'de:ad:'+i, ip: '10.0.0.'+(i%250), serial: 'SER'+i, version: '7.1.1', adopted: true, port_table: Array.from({length: 26}, (_, p) => port(p+1)), system_stats: {cpu: 5, mem: 30}, x_ssh_password: 'secret' }));
const col = (name, docs) => [`ace.${name}`, { db: 'ace', name, docs }];
const data = { meta: {}, fname: 'x.unf', consoleMeta: {}, collections: new Map([col('site', [{_id:'s1', name:'default', desc:'Default'}]), col('networkconf', nets), col('user', clients), col('device', devices)]) };
let totalBytes = 0;
for (const t of TABS) {
  const t0 = performance.now();
  const html = t.render(data);
  const ms = performance.now() - t0;
  totalBytes += html.length;
  console.log(t.id.padEnd(10), String(Math.round(ms)).padStart(6), 'ms', (html.length/1e6).toFixed(2).padStart(7), 'MB');
}
console.log('TOTAL HTML', (totalBytes/1e6).toFixed(1), 'MB; source JSON', (JSON.stringify([...data.collections.values()].map(c=>c.docs)).length/1e6).toFixed(1), 'MB');
