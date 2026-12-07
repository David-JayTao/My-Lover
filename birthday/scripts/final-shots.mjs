/**
 * scripts/final-shots.mjs — the delivery screenshot set.
 *
 *   node scripts/final-shots.mjs qa/shots/final
 *
 * Deterministic states come from __baby.jump(); mid-animation states from
 * __baby.freeze(phase, t) so flames igniting and smoke rising can be reviewed
 * as stills. html.is-qa resolves CSS transitions so the DOM is settled too.
 */
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

const OUT = process.argv[2] || 'qa/shots/final';
const BASE = process.env.APP_URL || 'http://127.0.0.1:5175/';
await mkdir(OUT, { recursive: true });

const VIEWS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
};

// [label, action] — action is evaluated in the page
const SHOTS = {
  desktop: [
    ['01-entry', () => window.__baby.jump('entry')],
    ['02-reveal', () => window.__baby.jump('reveal')],
    ['03-reveal-t2.0', () => window.__baby.freeze('reveal', 2.0)],
    ['04-reveal-t4.4', () => window.__baby.freeze('reveal', 4.4)],
    ['05-wish', () => window.__baby.jump('wish')],
    ['06-lit-t0.8', () => window.__baby.freeze('lit', 0.8)],
    ['07-blow-t0.55', () => window.__baby.freeze('blow', 0.55)],
    ['08-blow-t1.6', () => window.__baby.freeze('blow', 1.6)],
    ['09-finale', () => window.__baby.jump('finale')],
  ],
  wide: [
    ['01-entry', () => window.__baby.jump('entry')],
    ['02-reveal', () => window.__baby.jump('reveal')],
    ['03-wish', () => window.__baby.jump('wish')],
    ['04-finale', () => window.__baby.jump('finale')],
  ],
  mobile: [
    ['01-entry', () => window.__baby.jump('entry')],
    ['02-reveal', () => window.__baby.jump('reveal')],
    ['03-wish', () => window.__baby.jump('wish')],
    ['04-blow-t0.55', () => window.__baby.freeze('blow', 0.55)],
    ['05-finale', () => window.__baby.jump('finale')],
  ],
};

const browser = await chromium.launch({ headless: true });
const errors = [];
const rows = [];

for (const [view, shots] of Object.entries(SHOTS)) {
  const ctx = await browser.newContext({
    ...VIEWS[view],
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`[console] ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) => errors.push(`[requestfailed] ${r.url()}`));

  await page.goto(`${BASE}?qa=1`, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => window.__baby && window.__baby.ready, null, { timeout: 45000 });

  for (const [label, action] of shots) {
    await page.evaluate(action);
    await page.waitForTimeout(label.includes('-t') ? 320 : 520);
    const file = path.join(OUT, `${view}-${label}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    const m = await page.evaluate(() => window.__baby.metrics());
    rows.push(`${view.padEnd(8)} ${label.padEnd(16)} ${m.fps}fps dpr ${m.dpr} draws ${m.draws} tris ${m.triangles}`);
  }
  await ctx.close();
}

await browser.close();
console.log(rows.join('\n'));
console.log(errors.length ? `\nERRORS:\n${[...new Set(errors)].join('\n')}` : '\nno console errors');
console.log(`\nshots → ${OUT}`);
