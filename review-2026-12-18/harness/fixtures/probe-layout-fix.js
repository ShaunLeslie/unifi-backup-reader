// Confirms the cause of the horizontal overflow: re-measure with grid columns minmax(0,1fr).
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const b = await chromium.launch();
  for (const w of [1440, 390]) {
    const p = await b.newPage({ viewport: { width: w, height: 900 } });
    await p.goto('file:///home/user/unifi-backup-reader/index.html');
    await p.addStyleTag({ content: '.main.with-sidebar{grid-template-columns:minmax(0,1fr) 360px}@media (max-width:900px){.main.with-sidebar{grid-template-columns:minmax(0,1fr)}}' });
    await p.setInputFiles('#filepicker', path.join(__dirname, 'out/synthetic-mongo-select.unf'));
    await p.waitForSelector('#viewer-main:not([hidden])');
    console.log(w, 'scrollWidth with fix', await p.evaluate(() => document.documentElement.scrollWidth));
    await p.close();
  }
  await b.close();
})();
