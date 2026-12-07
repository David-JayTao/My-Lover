/**
 * scripts/shot.mjs — the fast iteration camera.
 *
 *   node scripts/shot.mjs <outDir> [states] [viewports]
 *   e.g. node scripts/shot.mjs qa/shots/r1 entry,reveal,wish,blow,finale desktop,mobile
 *
 * Deterministic by design: every state is produced by window.__baby.jump(),
 * which freezes the show and (via html.is-qa) resolves CSS transitions.
 */
import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const OUT = process.argv[2] || 'qa/shots/iter';
const STATES = (process.argv[3] || 'entry,reveal,wish,blow,finale').split(',').filter(Boolean);
const VIEWS = (process.argv[4] || 'desktop').split(',').filter(Boolean);
const BASE = process.env.APP_URL || 'http://127.0.0.1:5175/';

const VIEWPORTS = {
  desktop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  wide: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
  mobile: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true },
  tablet: { viewport: { width: 834, height: 1112 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

await mkdir(OUT, { recursive: true });

const browser = await chromium.launch({ headless: true });
const report = [];
let errors = [];

for (const view of VIEWS) {
  const opts = VIEWPORTS[view];
  if (!opts) throw new Error(`unknown viewport ${view}`);
  const ctx = await browser.newContext({
    ...opts,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    reducedMotion: 'no-preference',
  });
  const page = await ctx.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`[console] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  page.on('requestfailed', (r) => errors.push(`[requestfailed] ${r.url()} ${r.failure()?.errorText}`));

  const url = `${BASE}?qa=1${process.env.SHOW_FPS ? '&fps=1' : ''}`;
  await page.goto(url, { waitUntil: 'load', timeout: 45000 });
  await page.waitForFunction(() => window.__baby && window.__baby.ready, null, { timeout: 30000 });

  for (const state of STATES) {
    const t0 = Date.now();
    await page.evaluate((s) => window.__baby.jump(s), state);
    await page.waitForTimeout(state === 'reveal' ? 320 : 520);
    const file = path.join(OUT, `${view}-${state}.png`);
    await page.screenshot({ path: file, animations: 'disabled' });
    const metrics = await page.evaluate(() => window.__baby.metrics());
    report.push({ view, state, file, ms: Date.now() - t0, ...metrics });
  }

  // motion samples for the reveal choreography (caption beats included)
  if (view === 'desktop' && STATES.includes('reveal')) {
    for (const t of [0.6, 1.6, 2.6, 4.0, 5.2]) {
      await page.evaluate((sec) => window.__baby.seek(sec), t);
      await page.waitForTimeout(220);
      await page.screenshot({ path: path.join(OUT, `desktop-reveal-t${t}.png`) });
    }
  }

  await ctx.close();
}

await browser.close();

const table = report.map((r) => `${r.view.padEnd(8)} ${r.state.padEnd(8)} ${String(r.ms).padStart(5)}ms  ${r.fps}fps  dpr ${r.dpr}  draws ${r.draws}  tris ${r.triangles}`);
console.log(table.join('\n'));
if (errors.length) {
  console.log('\nERRORS:\n' + [...new Set(errors)].join('\n'));
  await writeFile(path.join(OUT, 'errors.log'), [...new Set(errors)].join('\n'));
} else {
  console.log('\nno console errors');
}
