import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const logs = [];
page.on('console', (m) => logs.push(`${m.type()} ${m.text()}`));
page.on('pageerror', (e) => logs.push(`PAGEERROR ${e.message}`));
await page.goto('http://127.0.0.1:5175/?qa=1', { waitUntil: 'load' });
await page.waitForTimeout(4000);

const out = await page.evaluate(() => {
  const cs = (sel, props) => {
    const el = document.querySelector(sel);
    if (!el) return { sel, missing: true };
    const s = getComputedStyle(el);
    const o = { sel };
    for (const p of props) o[p] = s[p];
    return o;
  };
  return {
    body: { ...document.body.dataset },
    units: [...document.querySelectorAll('#countdown [data-unit]')].map((n) => ({
      unit: n.dataset.unit,
      text: JSON.stringify(n.textContent),
    })),
    countdownState: window.__baby?.countdownState?.(),
    countdownEl: cs('#countdown', ['display', 'opacity', 'visibility']),
    title: cs('.title', ['color', 'fontWeight', 'fontSize', 'fontFamily', 'opacity']),
    seal: cs('.seal', ['opacity', 'pointerEvents']),
    entry: cs('#entry', ['opacity', 'filter', 'transform']),
    scrimTop: cs('.scrim--top', ['height', 'zIndex', 'backgroundColor']),
    grain: cs('.grain', ['opacity', 'mixBlendMode', 'zIndex']),
    dateLine: document.querySelector('.entry__date')?.textContent,
    afterContent: getComputedStyle(document.body, '::after')?.content,
    hintTexts: [...document.querySelectorAll('.entry__hint-line')].map((n) => n.textContent),
    canvas: (() => {
      const c = document.getElementById('stage');
      return { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight };
    })(),
    metrics: window.__baby?.metrics?.(),
    errors: window.__baby?.errors,
  };
});
console.log(JSON.stringify(out, null, 2));
console.log('LOGS:', logs.slice(0, 20).join('\n'));
await browser.close();
