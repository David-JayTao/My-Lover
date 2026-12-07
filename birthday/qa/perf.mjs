#!/usr/bin/env node
/**
 * qa/perf.mjs — FPS / DPR / draw-call sanity.
 *
 * Protocol:
 *   1. Desktop 1440×900 @DPR1 — jump to the settled `reveal` state, warm up, then
 *      sample __baby.metrics() every 250ms for 10s.
 *   2. Mobile 390×844 @DPR3 (isMobile + hasTouch) — same, sampled for 6s.
 *
 * Reports avg / min / p1 / p5 fps, dpr, draws, triangles, webgl2, gpuTier.
 * Budgets: desktop avg >= 50 fps and p1 >= 30 fps, mobile avg >= 40 fps.
 * DPR must be clamped by the app: reported dpr <= 2 on both contexts.
 *
 * NOTE: all numbers are machine-dependent. Headless Chromium may render through
 * SwiftShader (software, ~10fps observed here), which makes the fps budgets
 * unrepresentative; the script prints the renderer it found. Use --soft to report
 * fps budget misses as warnings instead of failures (DPR/canvas checks stay hard).
 *
 * Usage:
 *   node qa/perf.mjs [--url=http://127.0.0.1:5175] [--soft] [--headed] [--timeout=<ms>]
 *
 * Requires the dev server (or any server pointing at the app) on --url.
 * It does NOT start a server.
 */

import {
  DEFAULT_DEV_URL,
  DEFAULT_WATCHDOG_MS,
  VIEWPORT_DESKTOP,
  VIEWPORT_MOBILE,
  attachCollectors,
  clr,
  createContext,
  errorMessage,
  gotoApp,
  jump,
  launchBrowser,
  pad,
  padStart,
  parseCliOrExit,
  runSuite,
  setPhase,
  sleep,
  startRun,
  waitForBaby,
  webglInfo,
} from './lib/harness.mjs';

const cli = parseCliOrExit(process.argv.slice(2), {
  name: 'perf',
  description: 'FPS / DPR / draw-call sampling with soft budgets.',
  defaultUrl: DEFAULT_DEV_URL,
  flags: [
    '  --soft             Downgrade fps budget misses to WARN (DPR/canvas checks stay hard)',
    '  --headed           Run Chromium headed for debugging',
  ].join('\n'),
});

const watchdogMs = cli.timeout ?? DEFAULT_WATCHDOG_MS;
startRun('perf');

const DESKTOP_DURATION_MS = 10000;
const MOBILE_DURATION_MS = 6000;

const CONFIGS = [
  {
    id: 'desktop',
    label: 'desktop 1440×900 DPR1',
    viewport: VIEWPORT_DESKTOP,
    context: {},
    durationMs: DESKTOP_DURATION_MS,
    budget: { avgMin: 50, p1Min: 30, dprMax: 2 },
  },
  {
    id: 'mobile',
    label: 'mobile 390×844 DPR3',
    viewport: VIEWPORT_MOBILE,
    context: { deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    durationMs: MOBILE_DURATION_MS,
    budget: { avgMin: 40, p1Min: null, dprMax: 2 },
  },
];

const mean = (values) => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length);
const nearestRank = (sorted, quantile) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(quantile * sorted.length) - 1))];
const round = (value, digits = 1) => Number(Number(value).toFixed(digits));

/**
 * Collect __baby.metrics() on EVERY rendered frame for durationMs, inside the page.
 *
 * Why not a Playwright round-trip every 250ms? On a software-rendered (SwiftShader)
 * page the main thread is saturated; CDP round-trips and even in-page setTimeout
 * chains cannot sustain a 250ms cadence (we measured ~0.7 samples/s). requestAnimationFrame
 * fires exactly once per rendered frame, which is the only cadence the page can
 * guarantee -- on a fast GPU this is ~4x denser than 250ms, on a slow one it is
 * still one sample per frame. The window coverage and sample rate are reported
 * so the numbers are interpretable.
 */
async function sampleMetrics(page, { durationMs }) {
  await page.evaluate(({ windowMs }) => {
    const read = (startedAt) => {
      const api = window.__baby;
      if (!api || typeof api.metrics !== 'function') return null;
      const values = api.metrics() || {};
      return {
        at: performance.now() - startedAt,
        fps: values.fps,
        dpr: values.dpr,
        draws: values.draws,
        triangles: values.triangles,
        webgl2: values.webgl2,
        gpuTier: values.gpuTier,
        stage: api.stage,
        time: api.time,
        reportedDpr: api.dpr,
      };
    };
    const state = { samples: [], done: false, startedAt: performance.now() };
    window.__qaPerf = state;
    const tick = () => {
      const sample = read(state.startedAt);
      if (sample) state.samples.push(sample);
      if (performance.now() - state.startedAt >= windowMs) {
        state.done = true;
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, { windowMs: durationMs });

  await page
    .waitForFunction(() => Boolean(window.__qaPerf && window.__qaPerf.done), null, {
      timeout: durationMs + 90000,
      polling: 250,
    })
    .catch(async () => {
      const collected = await page
        .evaluate(() => (window.__qaPerf ? window.__qaPerf.samples.length : 0))
        .catch(() => 0);
      if (collected === 0) {
        throw new Error('in-page per-frame metrics sampler produced no samples before its deadline');
      }
    });

  return page.evaluate(() => {
    const state = window.__qaPerf;
    return state && Array.isArray(state.samples) ? state.samples : [];
  });
}

/** Reduce raw samples into the numbers printed in the table. */
function summarizeSamples(samples, config, gl) {
  const fps = samples.map((sample) => Number(sample.fps)).filter(Number.isFinite);
  if (fps.length === 0) throw new Error('metrics().fps was never a finite number — cannot measure frame rate');
  const sorted = [...fps].sort((a, b) => a - b);
  const dprValues = samples.map((sample) => Number(sample.reportedDpr)).filter(Number.isFinite);
  const metricDprs = samples.map((sample) => Number(sample.dpr)).filter(Number.isFinite);
  const draws = samples.map((sample) => Number(sample.draws)).filter(Number.isFinite);
  const triangles = samples.map((sample) => Number(sample.triangles)).filter(Number.isFinite);
  const stages = [...new Set(samples.map((sample) => sample.stage))];
  const last = samples[samples.length - 1] || {};
  const coverageMs = samples.length > 0 ? Number(samples[samples.length - 1].at) : 0;
  const sampleRate = coverageMs > 0 ? (samples.length / coverageMs) * 1000 : 0;
  return {
    config,
    sampleCount: samples.length,
    coverageMs,
    sampleRate,
    fps,
    avg: round(mean(fps)),
    min: round(sorted[0]),
    p1: round(nearestRank(sorted, 0.01)),
    p5: round(nearestRank(sorted, 0.05)),
    median: round(nearestRank(sorted, 0.5)),
    reportedDpr: dprValues.length ? Math.max(...dprValues) : null,
    metricDpr: metricDprs.length ? Math.max(...metricDprs) : null,
    draws: draws.length ? Math.round(mean(draws)) : null,
    triangles: triangles.length ? Math.round(mean(triangles)) : null,
    webgl2: last.webgl2,
    gpuTier: last.gpuTier,
    stages,
    renderer: gl.renderer || null,
  };
}

/** Soft budget: FAIL by default, WARN with --soft. */
function softBudget(reporter, ok, label, detail) {
  if (ok) return reporter.pass(label, detail);
  if (cli.soft) return reporter.warn(label, `${detail} — SOFT budget miss (--soft: not failing the run)`);
  return reporter.fail(label, `${detail} — budget missed (re-run with --soft to only warn)`);
}

function printMetricsTable(rows) {
  console.log(clr.bold('\nMetrics (machine-dependent — headless may use SwiftShader)'));
  console.log(
    clr.dim(
      `${pad('CONTEXT', 24)}${padStart('N', 4)}${padStart('AVG', 8)}${padStart('MIN', 8)}${padStart('P1', 8)}` +
        `${padStart('P5', 8)}${padStart('DPR', 7)}${padStart('DRAWS', 8)}${padStart('TRIS', 11)}${padStart('WEBGL2', 8)}${padStart('GPU', 7)}`,
    ),
  );
  for (const row of rows) {
    console.log(
      `${pad(row.config.label, 24)}` +
        `${padStart(row.sampleCount, 4)}` +
        `${padStart(row.avg, 8)}` +
        `${padStart(row.min, 8)}` +
        `${padStart(row.p1, 8)}` +
        `${padStart(row.p5, 8)}` +
        `${padStart(row.reportedDpr ?? 'n/a', 7)}` +
        `${padStart(row.draws ?? 'n/a', 8)}` +
        `${padStart(row.triangles ?? 'n/a', 11)}` +
        `${padStart(row.webgl2 === true ? 'yes' : row.webgl2 === false ? 'no' : 'n/a', 8)}` +
        `${padStart(row.gpuTier ?? 'n/a', 7)}`,
    );
  }
  console.log(
    clr.dim(
      '\nP1 = 1st-percentile fps (worst 1% of samples) · budgets: desktop avg>=50 & p1>=30 · mobile avg>=40 · dpr<=2',
    ),
  );
  console.log(
    clr.dim(
      'Numbers depend on GPU/headless mode; fps budgets are informational on software renderers — rerun with --soft.',
    ),
  );
}

function collectorsSummarySafe(collectors) {
  const errors = collectors.consoleErrors.length + collectors.pageErrors.length;
  const network = collectors.requestFailures.length + collectors.badResponses.length;
  if (errors === 0 && network === 0) return '';
  return `${errors} console/page errors, ${network} network problems`;
}

async function runPerfContext(reporter, browser, config) {
  const context = await createContext(browser, { viewport: config.viewport, ...config.context });
  const page = await context.newPage();
  try {
    const collectors = attachCollectors(page);
    await gotoApp(page, cli.url, { qa: 1 });
    await waitForBaby(page);
    const gl = await webglInfo(page);
    const deviceDpr = await page.evaluate(() => window.devicePixelRatio);

    setPhase(`${config.id}: jump to reveal`);
    await jump(page, 'reveal');
    // Warm-up: let the 1s rolling fps window fill before measuring.
    await sleep(750);

    setPhase(`${config.id}: sampling metrics for ${(config.durationMs / 1000).toFixed(0)}s`);
    const samples = await sampleMetrics(page, config);
    const summary = summarizeSamples(samples, config, gl);
    console.log(
      clr.dim(
        `[perf] ${config.label} · WebGL ${gl.webgl2 ? 2 : 1} · ${gl.renderer || 'renderer unknown'} · ` +
          `context DPR ${deviceDpr} · stages during sampling: ${summary.stages.join(', ') || 'unknown'}`,
      ),
    );

    // --- hard data-contract checks ------------------------------------
    await reporter.check(`${config.label}: metrics() reports dpr, draws, triangles`, async () => {
      if (summary.reportedDpr === null) {
        throw new Error('window.__baby.dpr was never a finite number');
      }
      if (summary.draws === null || summary.draws <= 0) {
        throw new Error(`metrics().draws was ${summary.draws} — expected a positive draw-call count`);
      }
      if (summary.triangles === null || summary.triangles < 0) {
        throw new Error(`metrics().triangles was ${summary.triangles}`);
      }
      return `dpr=${summary.reportedDpr} · draws≈${summary.draws} · triangles≈${summary.triangles}`;
    });

    await reporter.check(`${config.label}: internal DPR clamped to <= ${config.budget.dprMax}`, async () => {
      const candidates = [summary.reportedDpr, summary.metricDpr].filter((value) => value !== null);
      if (candidates.length === 0) throw new Error('no dpr value reported by metrics()/__baby.dpr');
      const worst = Math.max(...candidates);
      if (worst > config.budget.dprMax + 0.0001) {
        throw new Error(
          `reported dpr=${worst} exceeds the clamp of ${config.budget.dprMax} ` +
            `(context devicePixelRatio=${deviceDpr}; __baby.dpr=${summary.reportedDpr}, metrics().dpr=${summary.metricDpr})`,
        );
      }
      return `reported dpr ${worst} <= ${config.budget.dprMax} · context devicePixelRatio ${deviceDpr}`;
    });

    await reporter.check(`${config.label}: sampling covered the ${(config.durationMs / 1000).toFixed(0)}s window`, async () => {
      if (summary.sampleCount < 3) {
        throw new Error(`only ${summary.sampleCount} metrics samples collected — too few for statistics`);
      }
      if (summary.coverageMs < config.durationMs * 0.85) {
        throw new Error(
          `sampler only covered ${Math.round(summary.coverageMs)}ms of the ${config.durationMs}ms window`,
        );
      }
      return (
        `${summary.sampleCount} per-frame samples over ${Math.round(summary.coverageMs)}ms ` +
        `(~${summary.sampleRate.toFixed(1)} samples/s; rAF cadence follows actual render speed)`
      );
    });

    if (summary.stages.length > 1 || (summary.stages.length === 1 && summary.stages[0] !== 'reveal')) {
      reporter.warn(
        `${config.label}: show left the reveal stage while sampling`,
        `stages observed: ${summary.stages.join(', ')} (perf numbers may include transitions)`,
      );
    }

    // --- soft fps budgets ---------------------------------------------
    softBudget(
      reporter,
      summary.avg >= config.budget.avgMin,
      `${config.label}: avg fps >= ${config.budget.avgMin}`,
      `avg ${summary.avg} fps (min ${summary.min}, p1 ${summary.p1}, p5 ${summary.p5}, median ${summary.median}) over ${summary.sampleCount} samples`,
    );
    if (config.budget.p1Min !== null) {
      softBudget(
        reporter,
        summary.p1 >= config.budget.p1Min,
        `${config.label}: p1 fps >= ${config.budget.p1Min}`,
        `p1 ${summary.p1} fps (1st percentile = worst 1% of samples)`,
      );
    }

    const diagnostics = collectorsSummarySafe(collectors);
    if (diagnostics) reporter.warn(`${config.label}: page diagnostics`, diagnostics);

    return summary;
  } finally {
    await context.close().catch(() => {});
  }
}

await runSuite(
  `performance @ ${cli.url}`,
  async (reporter) => {
    console.log(
      clr.dim(
        '[perf] numbers are machine-dependent: headless Chromium may render via SwiftShader (software) — see renderer line below.',
      ),
    );
    let browser = null;
    try {
      browser = await launchBrowser({ headed: cli.headed });
      const firstSummary = await runPerfContext(reporter, browser, CONFIGS[0]).catch((error) => {
        reporter.fail('desktop: perf sampling crashed', errorMessage(error));
        return null;
      });
      const renderer = firstSummary ? firstSummary.renderer : null;
      if (renderer && /swiftshader|llvmpipe|software|basic render/i.test(renderer)) {
        reporter.warn(
          'renderer looks software-emulated',
          `${renderer} — headless Chromium may be rendering on the CPU; fps budgets may be unreachable here.`,
        );
      }
      if (firstSummary) printMetricsTable([firstSummary]);
      const mobileSummary = await runPerfContext(reporter, browser, CONFIGS[1]).catch((error) => {
        reporter.fail('mobile: perf sampling crashed', errorMessage(error));
        return null;
      });
      if (mobileSummary) printMetricsTable([mobileSummary]);
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
    console.log(clr.dim(`[perf] target: ${cli.url}${cli.soft ? ' · --soft (fps misses are warnings)' : ''}`));
  },
  { watchdogMs },
);
