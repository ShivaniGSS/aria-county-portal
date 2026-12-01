import { chromium } from 'playwright-core';
const b = await chromium.launch({ channel: 'chrome' });
const shots = [
  ['roads', '/#/', 1440, 900],
  ['road', '/#/road/beaverton-rd?st=3225', 1440, 900],
  ['asset', '/#/road/beaverton-rd?sel=SEL', 1440, 900],
  ['phone', '/#/road/beaverton-rd?sel=SEL', 390, 844],
];
const errs = [];
for (const [n, path, w, h] of shots) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1 });
  p.on('console', m => { if (m.type() === 'error') errs.push(n + ': ' + m.text()); });
  p.on('pageerror', e => errs.push(n + ' pageerror: ' + e.message));
  await p.goto('http://localhost:5181' + path.replace('SEL', encodeURIComponent(process.env.SEL || '')), { waitUntil: 'load' });
  await p.waitForTimeout(5000);
  await p.screenshot({ path: (process.env.OUT || '.') + `/app_${n}.png` });
  await p.close();
}
console.log(errs.join('\n') || 'no console errors');
await b.close();
