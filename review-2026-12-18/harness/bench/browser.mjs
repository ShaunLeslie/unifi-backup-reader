import { createRequire } from 'node:module';
const require = createRequire('/opt/node-tools/node_modules/');
const pw = require('playwright');
const browser = await pw.chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--enable-precise-memory-info','--js-flags=--expose-gc'] });
const page = await browser.newPage();
await page.goto('file://' + process.cwd() + '/page.html');
for (const [NC, ND] of [[1000, 50], [5000, 300], [15000, 800]]) {
  const r = await page.evaluate(([N_CLIENTS, N_DEV]) => {
    const N_NET = 40;
    const nets = Array.from({length: N_NET}, (_, i) => ({ _id: 'n'+i, site_id: 's1', name: 'Net '+i, purpose: 'corporate', vlan: i+2, ip_subnet: `10.${i}.0.1/24`, dhcpd_enabled: true, dhcpd_start: `10.${i}.0.10`, dhcpd_stop: `10.${i}.0.250` }));
    const clients = Array.from({length: N_CLIENTS}, (_, i) => ({ _id: 'c'+i, site_id: 's1', mac: 'aa:bb:cc:'+i, name: 'client-'+i, hostname: 'host'+i, oui: 'Apple', network_id: 'n'+(i%N_NET), use_fixedip: i%10===0, fixed_ip: '10.0.0.'+(i%250), last_seen: 1700000000, first_seen: 1600000000, tx_bytes: 123456789, rx_bytes: 987654321, is_wired: i%2===0, extra1: 'x'.repeat(40), extra2: {a:1,b:[1,2,3]} }));
    const port = i => ({ port_idx: i, name: 'Port '+i, up: true, speed: 1000, poe_mode: 'auto', poe_power: '3.2', rx_bytes: 1e9, tx_bytes: 1e9 });
    const devices = Array.from({length: N_DEV}, (_, i) => ({ _id: 'd'+i, site_id: 's1', name: 'sw-'+i, model: 'USW48', type: i%3 ? 'usw':'uap', mac: 'de:ad:'+i, ip: '10.0.0.'+(i%250), serial: 'SER'+i, version: '7.1.1', adopted: true, port_table: Array.from({length: 26}, (_, p) => port(p+1)), system_stats: {cpu: 5, mem: 30}, x_ssh_password: 'secret' }));
    const col = (name, docs) => [`ace.${name}`, { db: 'ace', name, docs }];
    const data = { meta: {}, fname: 'x.unf', consoleMeta: {}, collections: new Map([col('site', [{_id:'s1', name:'default', desc:'Default'}]), col('networkconf', nets), col('user', clients), col('device', devices)]) };
    gc && gc();
    const m0 = performance.memory.usedJSHeapSize;
    const t0 = performance.now();
    window.__render(data);
    const t1 = performance.now();
    const nodes = document.getElementsByTagName('*').length;
    const m1 = performance.memory.usedJSHeapSize;
    window.__switchTab('clients');
    const t2 = performance.now(); window.__setSearch('client-49'); const t3 = performance.now();
    window.__setSearch('client-499'); const t4 = performance.now();
    window.__setSearch(''); 
    return { renderMs: Math.round(t1-t0), domNodes: nodes, heapMB: Math.round((m1-m0)/1e6), keystroke1Ms: Math.round(t3-t2), keystroke2Ms: Math.round(t4-t3) };
  }, [NC, ND]);
  // layout cost of first paint after render
  const lay = await page.evaluate(() => new Promise(res => { const t = performance.now(); requestAnimationFrame(() => setTimeout(() => res(Math.round(performance.now() - t)), 0)); }));
  console.log(NC, 'clients', ND, 'devices', JSON.stringify(r), 'nextFrameMs', lay);
}
await browser.close();
