#!/usr/bin/env node
/**
 * qa/visual.mjs — deterministic screenshot matrix, run every visual iteration round.
 *
 * What it captures (all through `window.__baby.jump(stage)`, so frames are the
 * app's own resting states instead of "waited N seconds and hoped"):
 *
 *   desktop 1440×900        entry / reveal / wish / blow / finale
 *   wide    1920×1080       reveal / finale
 *   mobile  390×844 @DPR3  entry / reveal / wish / blow / finale
 *   desktop motion set      reveal at timeline t=0.6 / 1.6 / 2.6 (*.6s seek)
 *
 * Output: qa/shots/<runid>/*.png + a compact table of files and byte sizes.
 * One Chromium instance is reused for every viewport; no FPS assertions here
 * (perf.mjs owns performance).
 *
 * Usage:
 *   node qa/visual.mjs [--url=http://127.0.0.1:5175] [--filter=<substr>] [--headed] [--timeout=<ms>]
 *
 * Requires `vite dev` (or any server pointing at the app) on --url. It does NOT
 * start a server.
 */

import path from 'node:path';
import {
  DEFAULT_DEV_URL,
  DEFAULT_WATCHDOG_MS,
  VIEWPORT_DESKTOP,
  VIEWPORT_MOBILE,
  VIEWPORT_WIDE,
  attachCollectors,
  clr,
  collectorsSummary,
  createContext,
  describeCollectors,
  errorMessage,
  formatBytes,
  getStage,
  gotoApp,
  jump,
  launchBrowser,
  pad,
  padStart,
  parseCliOrExit,
  relPath,
  runSuite,
  seek,
  shot,
  sleep,
  startRun,
  waitForBaby,
  waitForFonts,
  webglInfo,
} from './lib/harness.mjs';

const cli = parseCliOrExit(process.argv.slice(2), {
  name: 'visual',
  description: 'Deterministic screenshot matrix for visual QA iterations.',
  defaultUrl: DEFAULT_DEV_URL,
  flags: [
    '  --filter=<substr>  Only capture shots whose id contains this substring',
    '                     (viewport, stage or "motion"), e.g. --filter=mobile',
    '  --headed           Run Chromium headed for debugging',
  ].join('\n'),
});

const watchdogMs = cli.timeout ?? DEFAULT_WATCHDOG_MS;
const run = startRun('visual');
const MOTION_TIMES = [0.6, 1.6, 2.6];

const VIEWPORTS = [
  {
    id: 'desktop',
    viewport: VIEWPORT_DESKTOP,
    context: {},
    states: ['entry', 'reveal', 'wish', 'blow', 'finale'],
    motion: true,
  },
  {
    id: 'wide',
    viewport: VIEWPORT_WIDE,
    context: {},
    states: ['reveal', 'finale'],
    motion: false,
  },
  {
    id: 'mobile',
    viewport: VIEWPORT_MOBILE,
    context: { deviceScaleFactor: 3, isMobile: true, hasTouch: true },
    states: ['entry', 'reveal', 'wish', 'blow', 'finale'],
    motion: false,
  },
];

const shotId = (viewportId, suffix) => `${viewportId}-${suffix}`;
const matchesFilter = (filter, ...ids) => {
  if (!filter) return true;
  const needle = filter.toLowerCase();
  return ids.some((id) => id.toLowerCase().includes(needle));
};

const ALL_IDS = VIEWPORTS.flatMap((entry) => [
  ...entry.states.map((state) => shotId(entry.id, state)),
  ...(entry.motion ? [shotId(entry.id, 'reveal-motion')] : []),
]);

// A filter that matches nothing is a usage error, not a silent no-op.
const anySelected = VIEWPORTS.some((entry) => {
  const statesSelected = entry.states.some((state) => matchesFilter(cli.filter, shotId(entry.id, state)));
  const motionSelected = entry.motion && matchesFilter(cli.filter, shotId(entry.id, 'reveal-motion'));
  return statesSelected || motionSelected;
});
if (!anySelected) {
  console.error(`[visual] --filter=${JSON.stringify(cli.filter)} matches nothing.`);
  console.error(`[visual] available ids:\n  ${ALL_IDS.join('\n  ')}`);
  process.exit(2);
}

/** Captured shots, used for the final compact table. */
const captures = [];

function printCaptureTable() {
  console.log(clr.bold(`\nCaptured files — ${relPath(run.dir)}`));
  console.log(
    clr.dim(
      `${pad('SHOT', 34)}${pad('FILE', 58)}${padStart('BYTES', 10)}${padStart('LUMA', 7)}${padStart('σ', 7)}${padStart('COLORS', 8)}`,
    ),
  );
  let totalBytes = 0;
  for (const capture of captures) {
    const stats = capture.stats || {};
    totalBytes += capture.bytes || 0;
    console.log(
      `${pad(capture.id, 34)}${pad(path.basename(capture.rel), 58)}` +
        `${padStart(formatBytes(capture.bytes), 10)}` +
        `${padStart(stats.meanLuma === undefined ? 'n/a' : stats.meanLuma, 7)}` +
        `${padStart(stats.stdDev === undefined ? 'n/a' : stats.stdDev, 7)}` +
        `${padStart(stats.distinctColors === undefined ? 'n/a' : stats.distinctColors, 8)}`,
    );
  }
  console.log(clr.dim(`\n${captures.length} PNGs · ${formatBytes(totalBytes)} total · ${path.join('qa', 'shots', run.id)}`));
}

async function captureState(reporter, page, viewport, state) {
  const id = shotId(viewport.id, state);
  await reporter.check(id, async () => {
    const jumpMs = await jump(page, state);
    // jump() promises >=2 rendered frames; give the engine a short beat to finish
    // the post-jump pose/quality settle (deterministic because ?qa=1 marks html.is-qa).
    await sleep(350);
    const stageAtShot = await getStage(page);
    const capture = await shot(page, id);
    captures.push(capture);
    const stats = capture.stats || {};
    if (stats.error) {
      throw new Error(`screenshot captured but could not be analysed: ${stats.error} (${capture.rel})`);
    }
    if (stats.isBlank) {
      throw new Error(`frame looks BLANK (σ=${stats.stdDev}, colors=${stats.distinctColors}) — ${capture.rel}`);
    }
    if (stats.isBlack) {
      throw new Error(`frame is (nearly) BLACK (maxLuma=${stats.maxLuma}) — ${capture.rel}`);
    }
    const drift = stageAtShot === state ? '' : ` · WARN stage drifted to "${stageAtShot}" after jump`;
    return (
      `${formatBytes(capture.bytes)} · luma ${stats.meanLuma} σ ${stats.stdDev} · jump ${jumpMs}ms` +
      `${drift ? clr.yellow(drift) : ''}`
    );
  });
}

async function captureMotion(reporter, page, viewport) {
  const id = shotId(viewport.id, 'reveal-motion');
  await reporter.check(id, async () => {
    // jump() settles reveal; then offset the master timeline by 0.6/1.6/2.6s.
    // The base time keeps this working whether seek() is absolute or stage-local.
    await jump(page, 'reveal');
    const base = await page.evaluate(() => ({
      stage: window.__baby ? window.__baby.stage : null,
      time: Number(window.__baby ? window.__baby.time : 0),
    }));
    const baseTime = Number.isFinite(base.time) ? base.time : 0;
    const applied = [];
    let leftReveal = false;

    for (const delta of MOTION_TIMES) {
      const candidates = [baseTime + delta, delta].filter(
        (value, index, list) => Number.isFinite(value) && list.indexOf(value) === index,
      );
      let chosen = candidates[0];
      let stageAfter = base.stage;
      for (const candidate of candidates) {
        await seek(page, candidate);
        stageAfter = await getStage(page);
        chosen = candidate;
        if (stageAfter === 'reveal') break;
      }
      await sleep(200);
      const capture = await shot(page, `${id}-t${delta}`);
      captures.push(capture);
      if (stageAfter !== 'reveal') leftReveal = true;
      applied.push(`t${delta}→seek(${Number(chosen.toFixed(3))}) stage=${stageAfter}`);
    }

    return (
      `base t=${Number(baseTime.toFixed(3))}s · ` +
      applied.join(' · ') +
      (leftReveal ? clr.yellow(' · WARN seek() left the reveal stage') : '')
    );
  });
}

await runSuite(
  `visual matrix @ ${cli.url}`,
  async (reporter) => {
    console.log(`[visual] run id: ${run.id}`);
    console.log(`[visual] output: ${relPath(run.dir)}`);

    let browser = null;
    try {
      browser = await launchBrowser({ headed: cli.headed });

      for (const viewport of VIEWPORTS) {
        const states = viewport.states.filter((state) => matchesFilter(cli.filter, shotId(viewport.id, state)));
        const motion = viewport.motion && matchesFilter(cli.filter, shotId(viewport.id, 'reveal-motion'));
        if (states.length === 0 && !motion) continue;

        console.log(
          clr.bold(
            `\n[visual] ${viewport.id} ${viewport.viewport.width}×${viewport.viewport.height}` +
              `${viewport.context.deviceScaleFactor ? ` @DPR${viewport.context.deviceScaleFactor}` : ''}` +
              `${viewport.context.isMobile ? ' · mobile' : ''}`,
          ),
        );

        const context = await createContext(browser, { viewport: viewport.viewport, ...viewport.context });
        const page = await context.newPage();
        const collectors = attachCollectors(page);
        const expectedIds = [
          ...states.map((state) => shotId(viewport.id, state)),
          ...(motion ? [shotId(viewport.id, 'reveal-motion')] : []),
        ];
        const capturedIds = new Set();

        try {
          await gotoApp(page, cli.url, { qa: 1 });
          await waitForBaby(page);
          if (!(await waitForFonts(page, { timeout: 8000 }))) {
            reporter.warn(`${viewport.id}: webfonts not confirmed loaded`, 'document.fonts.ready timed out (8s)');
          }

          const gl = await webglInfo(page);
          console.log(
            clr.dim(
              `[visual] WebGL ${gl.webgl2 ? 2 : 1} · ${gl.renderer || 'renderer unknown'} · ` +
                `drawingBuffer ${gl.drawingBufferWidth}×${gl.drawingBufferHeight}`,
            ),
          );

          for (const state of states) {
            await captureState(reporter, page, viewport, state);
            capturedIds.add(shotId(viewport.id, state));
          }
          if (motion) {
            await captureMotion(reporter, page, viewport);
            capturedIds.add(shotId(viewport.id, 'reveal-motion'));
          }

          // Page-level diagnostics for this viewport.
          const summary = collectorsSummary(collectors);
          if (summary.pageErrors.length > 0) {
            reporter.fail(
              `${viewport.id}: no uncaught page errors`,
              `${summary.pageErrors.length} error(s): ${summary.pageErrors.slice(0, 2).join(' | ')}`,
            );
          } else {
            reporter.pass(`${viewport.id}: no uncaught page errors`, 'clean');
          }
          if (summary.consoleErrors.length > 0) {
            reporter.warn(
              `${viewport.id}: console.error seen`,
              `${summary.consoleErrors.length}: ${summary.consoleErrors.slice(0, 3).join(' | ')}`,
            );
          }
        } catch (error) {
          reporter.fail(`${viewport.id}: boot/capture aborted`, errorMessage(error));
          for (const id of expectedIds) {
            if (!capturedIds.has(id)) reporter.fail(id, 'not captured — see boot/capture error above');
          }
          console.error(clr.dim(`[visual] collectors: ${describeCollectors(collectors)}`));
        } finally {
          await context.close().catch(() => {});
        }
      }
    } finally {
      if (browser) await browser.close().catch(() => {});
    }

    if (captures.length === 0) {
      throw new Error(
        'no screenshots were captured — every viewport failed to boot. ' +
          'Check that the dev server is running and window.__baby is implemented.',
      );
    }
    printCaptureTable();
  },
  { watchdogMs },
);

// Keep the CLI filter visible in the log for later comparison of rounds.
console.log(clr.dim(`[visual] filter=${JSON.stringify(cli.filter || '(none)')} · run=${run.id}`));
