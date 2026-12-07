#!/usr/bin/env node
/**
 * qa/prod-check.mjs — production-build acceptance check.
 *
 * Run against `vite preview` (default http://127.0.0.1:4175) AFTER `npm run build`.
 * It asserts the things that must be green before the site is considered shippable:
 *
 *   · zero console errors / uncaught exceptions / __baby.errors
 *   · zero failed requests and zero 4xx/5xx responses
 *   · canvas#stage exists with drawingBufferWidth > 0 and a live WebGL context
 *   · every font family actually used by visible text passes document.fonts.check()
 *   · #entryStart is visible and hit-testable (elementFromPoint) at 1440×900
 *   · #fallback is hidden in the WebGL path and shown for ?no3d=1
 *   · ?rm=1 (prefers-reduced-motion) still renders a non-blank, non-black frame
 *   · mobile 390×844: no horizontal overflow
 *
 * Prints a PASS/FAIL table and exits non-zero on any failure.
 *
 * Usage:
 *   node qa/prod-check.mjs [--url=http://127.0.0.1:4175] [--headed] [--timeout=<ms>]
 */

import {
  DEFAULT_PREVIEW_URL,
  DEFAULT_WATCHDOG_MS,
  VIEWPORT_DESKTOP,
  VIEWPORT_MOBILE,
  attachCollectors,
  clr,
  collectorsSummary,
  createContext,
  describeCollectors,
  errorMessage,
  formatBytes,
  gotoApp,
  launchBrowser,
  parseCliOrExit,
  runSuite,
  shot,
  sleep,
  startRun,
  waitForBaby,
  waitForFonts,
  webglInfo,
} from './lib/harness.mjs';

const cli = parseCliOrExit(process.argv.slice(2), {
  name: 'prod-check',
  description: 'Production-build acceptance checks (console/network/canvas/fonts/layout/fallbacks).',
  defaultUrl: DEFAULT_PREVIEW_URL,
  flags: [
    '  --headed           Run Chromium headed for debugging',
    '',
    '  Expects `vite preview` (npm run build && npm run preview) on the URL above.',
  ].join('\n'),
});

const watchdogMs = cli.timeout ?? DEFAULT_WATCHDOG_MS;
const run = startRun('prod');
const evidence = [];

/** Boot the main production page once and run the DOM/canvas/font/network checks. */
async function runMainPageChecks(reporter, browser) {
  const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP });
  try {
    const page = await context.newPage();
    const collectors = attachCollectors(page);

    let reachable = false;
    try {
      await gotoApp(page, cli.url, {}, { waitUntil: 'load' });
      reachable = true;
      reporter.pass('server reachable', cli.url);
    } catch (error) {
      reporter.fail(
        'server reachable',
        `${errorMessage(error)} — build + start preview first: \`npm run build && npm run preview\` (expected ${DEFAULT_PREVIEW_URL})`,
      );
    }
    if (!reachable) return;

    try {
      const info = await waitForBaby(page);
      reporter.pass('debug API: window.__baby ready', `stage="${info.stage}" · dpr=${info.dpr} · time=${info.time}`);
    } catch (error) {
      reporter.fail('debug API: window.__baby ready', errorMessage(error));
    }

    await waitForFonts(page, { timeout: 10000 });
    await sleep(600);

    try {
      // Evidence only; slow SwiftShader readback can exceed the default 30s.
      const capture = await shot(page, 'prod-entry', { timeout: 60000 });
      evidence.push(capture);
    } catch (error) {
      reporter.warn('evidence: prod-entry screenshot failed', errorMessage(error));
    }

    await checkCanvas(reporter, page);
    await checkWebGL(reporter, page);
    await checkFonts(reporter, page);
    await checkEntryButton(reporter, page);
    await checkFallbackHidden(reporter, page);
    await checkZeroErrors(reporter, page, collectors);
  } finally {
    await context.close().catch(() => {});
  }
}

async function checkCanvas(reporter, page) {
  await reporter.check('canvas#stage present with drawingBuffer > 0', async () => {
    const info = await page.evaluate(() => {
      const canvas = document.querySelector('canvas#stage');
      if (!canvas) return { present: false };
      // drawingBufferWidth/Height live on the WebGL context, not on the canvas element.
      const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
      return {
        present: true,
        connected: canvas.isConnected,
        hasContext: Boolean(gl),
        drawingBufferWidth: gl ? gl.drawingBufferWidth : null,
        drawingBufferHeight: gl ? gl.drawingBufferHeight : null,
        width: canvas.width,
        height: canvas.height,
        clientWidth: canvas.clientWidth,
        clientHeight: canvas.clientHeight,
      };
    });
    if (!info.present) throw new Error('canvas#stage is missing from the DOM');
    if (!info.connected) throw new Error('canvas#stage is detached from the DOM');
    if (!info.hasContext) throw new Error('canvas#stage has no WebGL context, cannot report drawingBuffer size');
    if (!(info.drawingBufferWidth > 0) || !(info.drawingBufferHeight > 0)) {
      throw new Error(`drawingBuffer is ${info.drawingBufferWidth}×${info.drawingBufferHeight} (WebGL context lost?)`);
    }
    if (!(info.clientWidth > 0) || !(info.clientHeight > 0)) {
      throw new Error(`canvas CSS size is ${info.clientWidth}×${info.clientHeight}`);
    }
    return `drawingBuffer ${info.drawingBufferWidth}×${info.drawingBufferHeight} · css ${info.clientWidth}×${info.clientHeight}`;
  });
}

async function checkWebGL(reporter, page) {
  await reporter.check('WebGL context reported by the renderer', async () => {
    const gl = await webglInfo(page);
    if (!gl.hasCanvas) throw new Error('no canvas found');
    if (!gl.hasContext) throw new Error('canvas has no webgl2/webgl context');
    const metrics = await page
      .evaluate(() => {
        const api = window.__baby;
        if (!api || typeof api.metrics !== 'function') return null;
        const values = api.metrics();
        return values ? { webgl2: values.webgl2, draws: values.draws, triangles: values.triangles, dpr: values.dpr } : null;
      })
      .catch(() => null);
    if (metrics && typeof metrics.draws === 'number' && !(metrics.draws > 0)) {
      throw new Error(`renderer reports 0 draw calls (${JSON.stringify(metrics)})`);
    }
    return (
      `WebGL${gl.webgl2 ? 2 : 1} · ${gl.renderer || 'renderer unknown'}` +
      (metrics ? ` · draws=${metrics.draws} triangles=${metrics.triangles} dpr=${metrics.dpr}` : '')
    );
  });
}

async function checkFonts(reporter, page) {
  await reporter.check('fonts: every used family is loaded', async () => {
    const discovery = await page.evaluate(() => {
      const generic = new Set([
        'serif',
        'sans-serif',
        'monospace',
        'cursive',
        'fantasy',
        'system-ui',
        'ui-serif',
        'ui-sans-serif',
        'ui-monospace',
        'ui-rounded',
        '-apple-system',
        'blinkmacsystemfont',
        'segoe ui',
        'helvetica',
        'arial',
        'times new roman',
        'noto sans sc',
        'pingfang sc',
        'microsoft yahei',
      ]);
      const found = new Map();
      const nodes = Array.from(document.querySelectorAll('#app *, body *')).slice(0, 1200);
      for (const node of nodes) {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        const styles = getComputedStyle(node);
        if (styles.display === 'none' || styles.visibility === 'hidden' || Number(styles.opacity) === 0) continue;
        const rect = node.getBoundingClientRect();
        if (rect.width < 2 || rect.height < 2) continue;
        const families = styles.fontFamily
          .split(',')
          .map((part) => part.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
        const family = families.find((name) => !generic.has(name.toLowerCase()));
        if (!family) continue;
        if (!found.has(family)) {
          found.set(family, {
            family,
            sample: text.slice(0, 32),
            weight: styles.fontWeight,
            style: styles.fontStyle,
          });
        }
      }
      const faceCount = [...document.fonts].length;
      const families = [...found.values()].map((entry) => {
        const query = `${entry.style} ${entry.weight} 16px "${entry.family}"`;
        let loaded = false;
        try {
          loaded = document.fonts.check(query, entry.sample || 'ABC');
        } catch {
          loaded = false;
        }
        return { ...entry, query, loaded };
      });
      return { status: document.fonts.status, faceCount, families };
    });

    if (discovery.faceCount === 0) {
      throw new Error('no @font-face registered — public/fonts/fonts.css failed to load?');
    }
    if (discovery.families.length === 0) {
      throw new Error('could not discover any non-generic font family in use (is any text rendered?)');
    }

    const notLoaded = discovery.families.filter((entry) => !entry.loaded);
    if (notLoaded.length > 0) {
      // Some unicode-range subsets load lazily; force one load, then re-check.
      await page.evaluate(async (entries) => {
        for (const entry of entries) {
          try {
            await document.fonts.load(entry.query, entry.sample || 'A');
          } catch {
            // ignored — the re-check below reports the real failure
          }
        }
      }, notLoaded.map((entry) => ({ query: entry.query, sample: entry.sample })));
      const recheck = await page.evaluate(
        (entries) =>
          entries.map((entry) => {
            let loaded = false;
            try {
              loaded = document.fonts.check(entry.query, entry.sample || 'ABC');
            } catch {
              loaded = false;
            }
            return { family: entry.family, loaded };
          }),
        notLoaded,
      );
      const stillMissing = recheck.filter((entry) => !entry.loaded);
      if (stillMissing.length > 0) {
        throw new Error(
          `font families not loaded: ${stillMissing.map((entry) => entry.family).join(', ')} ` +
            `(registered faces: ${discovery.faceCount})`,
        );
      }
    }

    if (discovery.status !== 'loaded') {
      throw new Error(`document.fonts.status = "${discovery.status}" (expected "loaded")`);
    }
    return `${discovery.families.map((entry) => entry.family).join(', ')} · ${discovery.faceCount} @font-face`;
  });
}

async function checkEntryButton(reporter, page) {
  await reporter.check('#entryStart visible and hit-testable', async () => {
    const result = await page.evaluate(() => {
      const button = document.getElementById('entryStart');
      if (!button) return { ok: false, reason: '#entryStart is missing' };
      const styles = getComputedStyle(button);
      const rect = button.getBoundingClientRect();
      if (styles.display === 'none' || styles.visibility === 'hidden' || Number(styles.opacity) < 0.05) {
        return {
          ok: false,
          reason: `not visible (display=${styles.display}, visibility=${styles.visibility}, opacity=${styles.opacity})`,
        };
      }
      if (rect.width < 8 || rect.height < 8) {
        return { ok: false, reason: `too small: ${Math.round(rect.width)}×${Math.round(rect.height)}` };
      }
      if (rect.left < 0 || rect.top < 0 || rect.right > innerWidth + 1 || rect.bottom > innerHeight + 1) {
        return {
          ok: false,
          reason: `outside viewport: (${Math.round(rect.x)},${Math.round(rect.y)}) ${Math.round(rect.width)}×${Math.round(rect.height)}`,
        };
      }
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint(x, y);
      const hitTestable = Boolean(hit && (hit === button || button.contains(hit)));
      return {
        ok: hitTestable,
        disabled: Boolean(button.disabled),
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        topAtCenter: hit ? hit.id || hit.className || hit.tagName : null,
      };
    });
    if (!result.ok) throw new Error(result.reason || `elementFromPoint did not hit the button (${JSON.stringify(result)})`);
    if (result.disabled) throw new Error('#entryStart is disabled at the entry stage');
    return `${result.rect.width}×${result.rect.height} at (${result.rect.x},${result.rect.y}) · elementFromPoint hits it · enabled`;
  });
}

async function checkFallbackHidden(reporter, page) {
  await reporter.check('#fallback hidden while WebGL is available', async () => {
    const result = await page.evaluate(() => {
      const fallback = document.getElementById('fallback');
      if (!fallback) return { present: false };
      const styles = getComputedStyle(fallback);
      const rect = fallback.getBoundingClientRect();
      return {
        present: true,
        visible:
          !fallback.hidden &&
          styles.display !== 'none' &&
          styles.visibility !== 'hidden' &&
          Number(styles.opacity) > 0.05 &&
          rect.width > 2 &&
          rect.height > 2,
      };
    });
    if (!result.present) return '#fallback not in DOM — cannot verify hidden state';
    if (result.visible) throw new Error('#fallback is VISIBLE while the WebGL path is active');
    return 'present but hidden';
  });
}

async function checkZeroErrors(reporter, page, collectors) {
  await sleep(300);
  const summary = collectorsSummary(collectors);
  const appErrors = await page
    .evaluate(() =>
      Array.isArray(window.__baby && window.__baby.errors) ? window.__baby.errors.slice(0, 10).map(String) : [],
    )
    .catch(() => []);

  await reporter.check('console: zero errors / uncaught exceptions', async () => {
    const problems = [];
    if (summary.consoleErrors.length > 0) {
      problems.push(`${summary.consoleErrors.length} console.error: ${summary.consoleErrors.slice(0, 4).join(' | ')}`);
    }
    if (summary.pageErrors.length > 0) {
      problems.push(`${summary.pageErrors.length} uncaught: ${summary.pageErrors.slice(0, 3).join(' | ')}`);
    }
    if (problems.length > 0) throw new Error(problems.join(' · '));
    return `0 console.error · 0 uncaught exceptions (${summary.responseCount} responses observed)`;
  });

  await reporter.check('network: zero failed requests', async () => {
    if (summary.requestFailures.length > 0) {
      throw new Error(
        `${summary.requestFailures.length} requestfailed: ${summary.requestFailures.slice(0, 5).join(' | ')}`,
      );
    }
    return '0 requestfailed events';
  });

  await reporter.check('network: zero 4xx/5xx responses', async () => {
    if (summary.badResponses.length > 0) {
      throw new Error(`${summary.badResponses.length} bad response(s): ${summary.badResponses.slice(0, 5).join(' | ')}`);
    }
    return `${summary.responseCount} responses, all < 400`;
  });

  await reporter.check('app: window.__baby.errors is empty', async () => {
    if (appErrors.length > 0) throw new Error(`${appErrors.length}: ${appErrors.slice(0, 5).join(' | ')}`);
    return '[]';
  });
}

/** Mobile viewport: no horizontal overflow at 390×844. */
async function checkMobileOverflow(reporter, browser) {
  await reporter.check('mobile 390×844: no horizontal overflow', async () => {
    const context = await createContext(browser, {
      viewport: VIEWPORT_MOBILE,
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    try {
      const page = await context.newPage();
      const collectors = attachCollectors(page);
      await gotoApp(page, cli.url, {}, { waitUntil: 'load' });
      let apiReady = true;
      try {
        await waitForBaby(page, { timeout: 15000 });
      } catch {
        apiReady = false;
      }
      await waitForFonts(page, { timeout: 8000 });
      await sleep(500);
      try {
        evidence.push(await shot(page, 'prod-mobile'));
      } catch {
        // evidence only
      }
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
        bodyScrollWidth: document.body ? document.body.scrollWidth : null,
      }));
      if (!(metrics.scrollWidth <= metrics.innerWidth + 1)) {
        throw new Error(
          `documentElement.scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth} (+1px tolerance)`,
        );
      }
      const diagnostics = describeCollectors(collectors);
      return (
        `scrollWidth=${metrics.scrollWidth} innerWidth=${metrics.innerWidth}` +
        (apiReady ? '' : ' · WARN debug API not ready on mobile') +
        (diagnostics === 'clean' ? '' : ` · WARN collectors: ${diagnostics}`)
      );
    } finally {
      await context.close().catch(() => {});
    }
  });
}

/** ?no3d=1 must show the WebGL fallback panel. */
async function checkNo3dFallback(reporter, browser) {
  await reporter.check('?no3d=1: #fallback visible', async () => {
    const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP });
    try {
      const page = await context.newPage();
      attachCollectors(page);
      await gotoApp(page, cli.url, { no3d: 1 }, { waitUntil: 'load' });
      await waitForBaby(page, { timeout: 10000 }).catch(() => {});
      await page.waitForFunction(
        () => {
          const fallback = document.querySelector('#fallback');
          if (!fallback) return false;
          const styles = getComputedStyle(fallback);
          const rect = fallback.getBoundingClientRect();
          return (
            !fallback.hidden &&
            styles.display !== 'none' &&
            styles.visibility !== 'hidden' &&
            Number(styles.opacity) > 0.05 &&
            rect.width >= 10 &&
            rect.height >= 10
          );
        },
        null,
        { timeout: 15000, polling: 100 },
      );
      const detail = await page.evaluate(() => {
        const fallback = document.querySelector('#fallback');
        const rect = fallback.getBoundingClientRect();
        return `#fallback ${Math.round(rect.width)}×${Math.round(rect.height)} visible`;
      });
      evidence.push(await shot(page, 'prod-no3d'));
      return detail;
    } finally {
      await context.close().catch(() => {});
    }
  });
}

/** ?rm=1 must still produce a real, non-blank frame. */
async function checkReducedMotionFrame(reporter, browser) {
  await reporter.check('?rm=1: static frame renders (non-blank, non-black)', async () => {
    const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP, reducedMotion: 'reduce' });
    try {
      const page = await context.newPage();
      attachCollectors(page);
      await gotoApp(page, cli.url, { rm: 1 }, { waitUntil: 'load' });
      await waitForBaby(page, { timeout: 15000 }).catch(() => {});
      await waitForFonts(page, { timeout: 8000 });
      await page.waitForFunction(() => Boolean(document.querySelector('canvas#stage')), null, { timeout: 10000 });
      await sleep(1000);
      const capture = await shot(page, 'prod-rm');
      evidence.push(capture);
      const stats = capture.stats || {};
      if (stats.error) throw new Error(`could not analyse frame: ${stats.error}`);
      if (stats.isBlack) {
        throw new Error(`frame is (nearly) black: maxLuma=${stats.maxLuma}, meanLuma=${stats.meanLuma}`);
      }
      if (stats.isBlank) {
        throw new Error(`frame is blank: σ=${stats.stdDev}, distinctColors=${stats.distinctColors}`);
      }
      return (
        `frame ${stats.width}×${stats.height} · meanLuma ${stats.meanLuma}, maxLuma ${stats.maxLuma}, ` +
        `σ ${stats.stdDev}, ${stats.distinctColors} colors`
      );
    } finally {
      await context.close().catch(() => {});
    }
  });
}

await runSuite(
  `production acceptance @ ${cli.url}`,
  async (reporter) => {
    console.log(`[prod] run id: ${run.id}`);
    let browser = null;
    try {
      browser = await launchBrowser({ headed: cli.headed });
      await runMainPageChecks(reporter, browser);
      await checkMobileOverflow(reporter, browser);
      await checkNo3dFallback(reporter, browser);
      await checkReducedMotionFrame(reporter, browser);
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
    if (evidence.length > 0) {
      console.log(clr.bold('\nEvidence screenshots'));
      for (const capture of evidence) {
        console.log(`  ${capture.rel}  (${formatBytes(capture.bytes)})`);
      }
    }
  },
  { watchdogMs },
);
