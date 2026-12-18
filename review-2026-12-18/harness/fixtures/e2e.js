#!/usr/bin/env node
'use strict';
// End-to-end check of index.html against the synthetic fixtures in ./out.
//   node e2e.js [path/to/index.html]
// Writes screenshots/<fixture>/NN-<tab>.png and results/results.json.
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const INDEX = path.resolve(process.argv[2] || '/home/user/unifi-backup-reader/index.html');
const PAGE_URL = 'file://' + INDEX;
const OUT = path.join(__dirname, 'out');
const SHOTS = path.join(__dirname, 'screenshots');
const RESULTS = path.join(__dirname, 'results');
const manifest = JSON.parse(fs.readFileSync(path.join(OUT, 'manifest.json'), 'utf8'));
fs.mkdirSync(SHOTS, { recursive: true });
fs.mkdirSync(RESULTS, { recursive: true });

// Runs before any page script: timestamps the file pick and the final status.
const INIT = () => {
  window.__t = {};
  document.addEventListener('change', e => { if (e.target.id === 'filepicker') window.__t.picked = performance.now(); }, true);
  const watch = () => {
    const st = document.getElementById('status');
    if (!st) return requestAnimationFrame(watch);
    new MutationObserver(() => {
      if (/\b(ok|error)\b/.test(st.className) && !window.__t.done) {
        window.__t.done = performance.now();
        window.__t.state = st.className.includes('ok') ? 'ok' : 'error';
        window.__t.status = st.textContent;
      }
    }).observe(st, { attributes: true, childList: true, characterData: true, subtree: true });
  };
  watch();
};

async function newPage(browser, log) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true });
  try { await context.grantPermissions(['clipboard-read', 'clipboard-write']); } catch (e) { log.notes.push('grantPermissions failed: ' + e.message); }
  const page = await context.newPage();
  page.on('console', m => { if (['error', 'warning'].includes(m.type())) log.console.push({ type: m.type(), text: m.text(), location: m.location() }); });
  page.on('pageerror', e => log.pageErrors.push({ message: e.message, stack: e.stack }));
  page.on('request', r => { if (r.url() !== PAGE_URL) log.requests.push({ url: r.url().slice(0, 200), type: r.resourceType() }); });
  page.on('crash', () => log.notes.push('PAGE CRASHED'));
  await page.addInitScript(INIT);
  await page.goto(PAGE_URL);
  return { context, page };
}

async function loadFixture(page, file) {
  const t0 = Date.now();
  await page.setInputFiles('#filepicker', file);
  await page.waitForFunction(() => window.__t && window.__t.done, null, { timeout: 60000, polling: 50 });
  const wall = Date.now() - t0;
  const t = await page.evaluate(() => window.__t);
  return { wallMs: wall, parseToRenderMs: +(t.done - t.picked).toFixed(1), state: t.state, status: t.status,
    toast: await page.$eval('#toast', el => el.textContent) };
}

const readClipboard = page => page.evaluate(async () => { try { return await navigator.clipboard.readText(); } catch (e) { return 'CLIPBOARD-ERROR: ' + e.message; } });

async function tabSurvey(page, fixtureName) {
  const dir = path.join(SHOTS, fixtureName);
  fs.mkdirSync(dir, { recursive: true });
  const tabs = await page.$$eval('#tabs button[data-tab]', bs => bs.map(b => ({ id: b.dataset.tab, label: b.childNodes[0].textContent, count: b.querySelector('.count')?.textContent ?? null })));
  const out = [];
  for (const [i, t] of tabs.entries()) {
    await page.click(`#tabs button[data-tab="${t.id}"]`);
    await page.waitForTimeout(400); // smooth scroll to top
    const info = await page.$eval(`.tabpanel[data-tab="${t.id}"]`, p => ({
      textLength: p.innerText.length,
      empty: [...p.querySelectorAll(':scope > .empty')].map(e => e.textContent.trim()),
      cards: p.querySelectorAll('.entity-card').length,
      tableRows: p.querySelectorAll('table.cred-table tbody tr').length,
      matrices: [...p.querySelectorAll('.matrix-head')].map(m => m.firstChild.textContent.trim()),
      subheads: [...p.querySelectorAll('.subhead')].map(m => m.textContent.trim().replace(/\s+/g, ' ')),
      tabErrors: [...p.querySelectorAll('.empty')].map(e => e.textContent).filter(s => s.includes('could not be shown')),
      undefinedText: (p.innerText.match(/\bundefined\b|\bNaN\b|\[object Object\]/g) || []).length,
      height: p.scrollHeight,
    }));
    const file = path.join(dir, `${String(i).padStart(2, '0')}-${t.id}.png`);
    await page.screenshot({ path: file, fullPage: true });
    out.push({ ...t, ...info, screenshot: path.relative(__dirname, file) });
  }
  await page.click('#tabs button[data-tab="overview"]');
  return out;
}

// What the "All collections" tab reports, compared with what the generator wrote.
async function rawCounts(page) {
  return page.$$eval('.tabpanel[data-tab="raw"] .entity-card .field', fs => Object.fromEntries(fs.map(f => [f.dataset.label, parseInt(f.querySelector('.value').textContent, 10)])));
}
function compareCounts(written, shown, prefix = 'ace.') {
  const diffs = [];
  for (const [name, n] of Object.entries(written)) {
    const got = shown[prefix + name];
    if (got !== n) diffs.push({ collection: name, written: n, shown: got ?? 'missing' });
  }
  for (const ns of Object.keys(shown)) if (!Object.keys(written).some(n => prefix + n === ns)) diffs.push({ collection: ns, written: 'not written', shown: shown[ns] });
  return diffs;
}

async function interactions(page, log) {
  const r = {};
  await page.click('#tabs button[data-tab="wlans"]');
  const wl = '.tabpanel[data-tab="wlans"]';
  r.beforeReveal = await page.$eval(wl, p => ({
    innerTextHasPlain: p.innerText.includes('fixture-pass-1'),
    htmlHasPlain: p.innerHTML.includes('fixture-pass-1'),
    attrsCarryingPlain: [...p.querySelectorAll('*')].flatMap(el => [...el.attributes].filter(a => a.value.includes('fixture-pass-1')).map(a => `${el.tagName.toLowerCase()}.${el.className.split(' ')[0]}[${a.name}]`)).slice(0, 10),
    masked: p.querySelectorAll('.cred-table .pw.masked').length,
    secretFields: p.querySelectorAll('.field .value.secret').length,
    closedDetailsPreWithPlain: [...p.querySelectorAll('details:not([open]) pre')].filter(pre => pre.textContent.includes('fixture-pass-1')).length,
    renderedTextHasPlain: p.innerText.includes('fixture-pass-1'),
  }));
  // in-app search matches text inside masked secrets / closed raw JSON
  await page.fill('#search', 'fixture-pass-2');
  r.searchForSecret = await page.$eval(wl, p => [...p.querySelectorAll('.entity-card')].filter(c => c.style.display !== 'none').map(c => c.querySelector('h3').textContent.trim().split(/\s+/)[0]));
  await page.fill('#search', '');
  // click-to-reveal in the credentials table
  const firstPw = await page.$(`${wl} .cred-table .pw.masked`);
  await firstPw.click();
  r.afterTableReveal = await firstPw.textContent();
  // second click copies
  await firstPw.click();
  r.tableSecondClickClipboard = await readClipboard(page);
  r.toastAfterCopy = await page.$eval('#toast', el => el.textContent);
  // per-field reveal button on the first card
  const revealBtn = await page.$(`${wl} .entity-card [data-action="reveal"]`);
  const val = await revealBtn.evaluateHandle(b => b.parentElement.querySelector('.value'));
  r.fieldBefore = await val.evaluate(v => v.textContent);
  await revealBtn.click();
  r.fieldAfter = await val.evaluate(v => v.textContent);
  await revealBtn.click();
  r.fieldAfterHide = await val.evaluate(v => v.textContent);
  // reveal-all toggle
  await page.click(`${wl} [data-action="reveal-all"]`);
  r.revealAll = await page.$eval(wl, p => ({ stillMasked: p.querySelectorAll('.field .value.secret, .cred-table .pw.masked').length,
    button: p.querySelector('[data-action="reveal-all"]').textContent.trim(), innerTextHasPlain: p.innerText.includes('fixture-pass-2') }));
  r.revealAllToast = await page.$eval('#toast', el => el.textContent);
  r.emptyPasswordCellsAfterRevealAll = await page.$eval(wl, p => [...p.querySelectorAll('.cred-table tbody tr')].filter(tr => !tr.querySelector('.pw').dataset.pw).map(tr => JSON.stringify(tr.querySelector('.pw').textContent)));
  await page.screenshot({ path: path.join(SHOTS, 'interaction-reveal-all-wlans.png'), fullPage: false });
  await page.click(`${wl} [data-action="reveal-all"]`);
  r.hideAll = await page.$eval(wl, p => ({ masked: p.querySelectorAll('.field .value.secret, .cred-table .pw.masked').length,
    button: p.querySelector('[data-action="reveal-all"]').textContent.trim(), innerTextHasPlain: p.innerText.includes('fixture-pass-2') }));
  r.hideAllToast = await page.$eval('#toast', el => el.textContent);
  r.emptyPasswordCellsAfterHideAll = await page.$eval(wl, p => [...p.querySelectorAll('.cred-table tbody tr')].filter(tr => !tr.querySelector('.pw').dataset.pw).map(tr => JSON.stringify(tr.querySelector('.pw').textContent)));
  // copy button on a field
  await page.evaluate(() => navigator.clipboard.writeText('sentinel').catch(() => {}));
  const copyBtn = await page.$(`${wl} .entity-card .field [data-action="copy"]`);
  const copyLabel = await copyBtn.evaluate(b => b.parentElement.dataset.label);
  await copyBtn.click();
  r.copyButton = { field: copyLabel, buttonText: await copyBtn.textContent(), clipboard: await readClipboard(page), toast: await page.$eval('#toast', el => el.className + ' ' + el.textContent) };
  // TSV copies
  for (const [tab, action, expect] of [['wlans', 'copy-all-creds', 'fixture-ppsk-iot'], ['networks', 'copy-network-table', '198.51.100.1/25'],
    ['devices', 'copy-device-table', 'FIXTURE0002'], ['clients', 'copy-client-table', '02:00:5e:00:05:00']]) {
    await page.click(`#tabs button[data-tab="${tab}"]`);
    await page.click(`.tabpanel[data-tab="${tab}"] [data-action="${action}"]`);
    await page.waitForTimeout(100);
    const text = await readClipboard(page);
    r['tsv_' + action] = { lines: text.split('\n').length, header: text.split('\n')[0], containsExpected: text.includes(expect), sample: text.split('\n').slice(0, 3) };
  }
  // search
  await page.click('#tabs button[data-tab="clients"]');
  await page.fill('#search', 'nas01');
  r.search = await page.$eval('.tabpanel[data-tab="clients"]', p => ({ term: 'nas01',
    visibleCards: [...p.querySelectorAll('.entity-card')].filter(c => c.style.display !== 'none').length,
    totalCards: p.querySelectorAll('.entity-card').length,
    visibleTableRows: [...p.querySelectorAll('tbody tr')].filter(c => c.offsetParent !== null).length,
    totalTableRows: p.querySelectorAll('tbody tr').length }));
  await page.click('#tabs button[data-tab="wlans"]');
  r.searchOnOtherTab = await page.$eval('.tabpanel[data-tab="wlans"]', p => ({ visibleCards: [...p.querySelectorAll('.entity-card')].filter(c => c.style.display !== 'none').length,
    visibleTableRows: [...p.querySelectorAll('tbody tr')].filter(c => c.offsetParent !== null).length }));
  await page.screenshot({ path: path.join(SHOTS, 'interaction-search-nas01-wlans.png'), fullPage: false });
  await page.fill('#search', '');
  // JSON export
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#dl-json')]);
  const p = await dl.path();
  const json = fs.readFileSync(p, 'utf8');
  const parsed = JSON.parse(json);
  r.jsonExport = { filename: dl.suggestedFilename(), bytes: json.length, collections: Object.keys(parsed.collections).length,
    hasWifiPassword: json.includes('fixture-pass-1'), hasSiteDesc: json.includes('Fixture HQ'), metaKeys: Object.keys(parsed.meta || {}) };
  // per-collection download from the raw tab
  await page.click('#tabs button[data-tab="raw"]');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.$eval('.tabpanel[data-tab="raw"] [data-action="download-collection"][data-ns="ace.wlanconf"]', b => { b.closest('details').open = true; b.click(); })]);
  const j2 = JSON.parse(fs.readFileSync(await dl2.path(), 'utf8'));
  r.collectionDownload = { filename: dl2.suggestedFilename(), docs: j2.length, firstName: j2[0]?.name };
  // copy tab JSON
  await page.click('.tabpanel[data-tab="raw"] [data-action="copy-tab-json"]');
  await page.waitForTimeout(100);
  const cj = await readClipboard(page);
  r.copyTabJson = { bytes: cj.length, startsWith: cj.slice(0, 40) };
  return r;
}

async function axe(page, label) {
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  const res = await page.evaluate(async () => {
    const r = await window.axe.run(document, { resultTypes: ['violations'] });
    return r.violations.map(v => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, sample: v.nodes.slice(0, 2).map(n => n.target.join(' ')) }));
  });
  const byImpact = {};
  for (const v of res) byImpact[v.impact] = (byImpact[v.impact] || 0) + 1;
  return { label, byImpact, violations: res };
}

(async () => {
  const browser = await chromium.launch();
  const results = { index: INDEX, startedAt: new Date().toISOString(), fixtures: {} };
  const order = Object.keys(manifest);
  for (const name of order) {
    const m = manifest[name];
    const log = { console: [], pageErrors: [], requests: [], notes: [] };
    const { context, page } = await newPage(browser, log);
    const res = { kind: m.kind, log };
    results.fixtures[name] = res;
    try {
      Object.assign(res, await loadFixture(page, path.join(OUT, name)));
      process.stdout.write(`${name}: ${res.state} (${res.parseToRenderMs} ms) ${res.status}\n`);
      if (res.state === 'ok') {
        res.summary = await page.$eval('#summary-rows', el => el.innerText.replace(/\n/g, ' | '));
        res.tabs = await tabSurvey(page, name.replace(/\W+/g, '_'));
        // interactions run before any <details> is opened, so 'before reveal' checks see the page as a user does
        if (name === 'synthetic-mongo-select.unf') {
          res.interactions = await interactions(page, log);
          await page.click('#tabs button[data-tab="wlans"]');
          res.axe = [await axe(page, 'Wi-Fi tab (viewer)')];
        }
        const shown = await rawCounts(page);
        res.rawCounts = shown;
        if (m.collections) res.countDiffs = compareCounts(m.collections, shown);
        if (m.tables) res.countDiffs = compareCounts(m.tables, shown, '');
        // open every <details> on every tab (fills lazy raw dumps) and look for executed or injected script
        res.afterOpenAll = await page.evaluate(async () => {
          document.querySelectorAll('details').forEach(d => { d.open = true; });
          await new Promise(r => setTimeout(r, 300));
          return { xss: window.__xss ?? null,
            handlerAttrs: document.querySelectorAll('#content [onerror], #content [onload], #content [onmouseover], #content [onclick]').length,
            scriptsInContent: document.querySelectorAll('#content script, #content img[src="x"], #content svg[onload]').length,
            polluted: ({}).polluted ?? null, objectProtoKeys: Object.keys(Object.prototype) };
        });
        // hover everything on the devices tab once for the onmouseover probe
        await page.click('#tabs button[data-tab="devices"]');
        await page.evaluate(() => document.querySelectorAll('.tabpanel.active *').forEach(el => el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))));
        res.xssFinal = await page.evaluate(() => window.__xss ?? null);
        if (name.startsWith('hostile') && !name.includes('postgres')) {
          res.protoProbe = await page.evaluate(() => {
            const rows = [...document.querySelectorAll('.tabpanel[data-tab="wlans"] .cred-table tbody tr')];
            const row = rows.find(r => r.textContent.includes('Fixture-ProtoTest'));
            return row ? { rowText: row.innerText.replace(/\s+/g, ' '), dataPw: row.querySelector('.pw')?.dataset.pw } : null;
          });
          res.longString = await page.evaluate(() => {
            const vals = [...document.querySelectorAll('.tabpanel[data-tab="clients"] .field')].filter(f => (f.dataset.raw || '').length >= 50000);
            return vals.map(v => ({ label: v.dataset.label, rawLen: v.dataset.raw.length, shownLen: v.querySelector('.value').textContent.length, width: v.getBoundingClientRect().width }));
          });
          res.deepSetting = await page.evaluate(() => [...document.querySelectorAll('.tabpanel[data-tab="settings"] .entity-card h3')].map(h => h.textContent.trim()).filter(t => /deep/.test(t)));
          await page.click('#tabs button[data-tab="clients"]');
          await page.screenshot({ path: path.join(SHOTS, name.replace(/\W+/g, '_'), 'clients-after-open-all.png'), fullPage: false });
        }
        if (name.includes('postgres')) {
          res.pgChecks = await page.evaluate(() => {
            const wl = document.querySelector('.tabpanel[data-tab="wlans"]');
            const net = [...wl.querySelectorAll('.cred-table tbody tr')].map(r => r.innerText.replace(/\s+/g, ' '));
            return { wifiRows: net, deviceGroups: [...document.querySelectorAll('.tabpanel[data-tab="devices"] .subhead')].map(s => s.textContent.trim().replace(/\s+/g, ' ')) };
          });
        }
      } else {
        await page.screenshot({ path: path.join(SHOTS, name.replace(/\W+/g, '_') + '-error.png'), fullPage: false });
        res.visible = await page.evaluate(() => ({ uploadVisible: !document.getElementById('upload-main').hidden, viewerVisible: !document.getElementById('viewer-main').hidden }));
      }
    } catch (e) {
      res.harnessError = e.stack;
      process.stdout.write(`${name}: HARNESS ERROR ${e.message}\n`);
      try { await page.screenshot({ path: path.join(SHOTS, name.replace(/\W+/g, '_') + '-harness-error.png') }); } catch {}
    }
    await context.close();
  }
  // a11y on the landing page
  {
    const log = { console: [], pageErrors: [], requests: [], notes: [] };
    const { context, page } = await newPage(browser, log);
    await page.screenshot({ path: path.join(SHOTS, 'landing.png'), fullPage: true });
    results.landing = { axe: await axe(page, 'landing page'), log };
    await context.close();
  }
  await browser.close();
  fs.writeFileSync(path.join(RESULTS, 'results.json'), JSON.stringify(results, null, 2));
  console.log('results/results.json written');
})();
