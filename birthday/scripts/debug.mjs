/**
 * scripts/debug.mjs — one page load, full diagnostics. Use it when the app
 * refuses to boot or a screenshot looks wrong: it prints every console message,
 * page error, failed request, and the __baby state if the hook exists.
 */
import { chromium } from 'playwright';

const BASE = process.env.APP_URL || 'http://127.0.0.1:5175/';
const PARAMS = process.env.PARAMS || 'qa=1&fps=1';
const VIEW = process.env.VIEW || 'desktop';
const WAIT = Number(process.env.WAIT || 9000);

const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  wide: { width: 1920, height: 1080 },
  mobile: { width: 390, height: 844 },
};

const browser = await chromium.launch({ headless: true });
const ctx = await browser.newContext({
  viewport: VIEWPORTS[VIEW],
  deviceScaleFactor: VIEW === 'mobile' ? 3 : 1,
  isMobile: VIEW === 'mobile',
  hasTouch: VIEW === 'mobile',
  locale: 'zh-CN',
  timezoneId: 'Asia/Shanghai',
});
const page = await ctx.newPage();

const logs = [];
page.on('console', (m) => logs.push(`${m.type().toUpperCase()} ${m.text()}`));
page.on('pageerror', (e) => logs.push(`PAGEERROR ${e.message}\n${e.stack || ''}`));
page.on('requestfailed', (r) => logs.push(`REQFAIL ${r.url()} :: ${r.failure()?.errorText}`));
page.on('response', (r) => {
  if (r.status() >= 400) logs.push(`HTTP ${r.status()} ${r.url()}`);
});

await page.goto(`${BASE}?${PARAMS}`, { waitUntil: 'load', timeout: 45000 });
await page.waitForTimeout(WAIT);

const info = await page.evaluate(() => {
  const b = window.__baby;
  if (!b) return { missing: true, body: document.body.dataset };
  let state = null;
  try {
    state = b.state();
  } catch (e) {
    state = { error: String(e) };
  }
  return {
    stage: b.stage,
    phase: b.phase,
    ready: b.ready,
    dpr: b.dpr,
    metrics: b.metrics(),
    state,
    countdown: (() => {
      try {
        return b.countdownState();
      } catch {
        return null;
      }
    })(),
    body: { ...document.body.dataset },
    errors: b.errors,
    canvas: (() => {
      const c = document.getElementById('stage');
      return c ? { w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight } : null;
    })(),
    entryVisible: !!document.getElementById('entry') && !document.getElementById('entry').classList.contains('is-hidden'),
  };
});

console.log('=== LOGS ===');
console.log(logs.length ? logs.join('\n') : '(none)');
console.log('\n=== STATE ===');
console.log(JSON.stringify(info, null, 2));

await page.screenshot({ path: `qa/shots/debug-${VIEW}.png` });
console.log(`\nscreenshot: qa/shots/debug-${VIEW}.png`);

await browser.close();
