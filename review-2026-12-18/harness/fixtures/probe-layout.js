// Layout probe: which elements overflow the viewport after a backup loads.
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  for (const w of [1440, 1280, 1024, 768, 390]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 } });
    await p.goto('file:///home/user/unifi-backup-reader/index.html');
    const land = await p.evaluate(() => document.documentElement.scrollWidth);
    await p.setInputFiles('#filepicker', path.join(__dirname, 'out/synthetic-mongo-select.unf'));
    await p.waitForSelector('#viewer-main:not([hidden])');
    const r = await p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const offenders = [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.right > vw + 1 && r.width > 0; })
        .map(e => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}.${[...e.classList].join('.')} right=${Math.round(e.getBoundingClientRect().right)}`);
      const sb = document.querySelector('.summary, aside, #summary-file')?.closest('aside, .sidebar, .summary-card') ;
      return { vw, scrollWidth: document.documentElement.scrollWidth, offenders: offenders.slice(0, 6), bodyOverflowX: getComputedStyle(document.body).overflowX };
    });
    console.log(w, 'landing scrollWidth', land, JSON.stringify(r));
    if (w === 390) await p.screenshot({ path: path.join(__dirname, 'screenshots/mobile-390-overview.png'), fullPage: false });
    if (w === 1440) await p.screenshot({ path: path.join(__dirname, 'screenshots/viewport-1440-overview.png'), fullPage: false });
    await p.close();
  }
  await b.close();
})();
