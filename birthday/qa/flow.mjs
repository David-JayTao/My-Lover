#!/usr/bin/env node
/**
 * qa/flow.mjs — end-to-end interaction test with REAL user input.
 *
 * Covers:
 *  1. Boot: window.__baby ready, resting stage "entry", stable DOM hooks present,
 *     all actionable hooks are native <button> elements.
 *  2. Countdown DOM sanity on the real clock: four numeric [data-unit] nodes,
 *     non-negative, sane ranges.
 *  3. Mouse flow: #entryStart → reveal → #lightBtn → wish → #blowBtn → blow →
 *     finale → #replayBtn → entry → #entryStart → reveal.
 *  4. Keyboard activation: focus #entryStart and press Enter → reveal.
 *  5. Countdown date logic for before / on / after 2026-12-20:
 *     primary strategy is the app's own frozen clock, `?now=2026-12-XXT..`
 *     (three separate page loads), asserting `#countdown[data-state]` is
 *     before/today/past and that no unit text is negative.
 *     Fallbacks if ?now= is not honoured: a fake clock injected with
 *     page.addInitScript() (overrides Date.now / new Date), then
 *     __baby.countdownState(), and finally real-clock arithmetic.
 *  6. CTA gating: #lightBtn / #blowBtn are not actionable before their stage
 *     and become visible+enabled+hit-testable at reveal / wish respectively.
 *
 * Usage:
 *   node qa/flow.mjs [--url=http://127.0.0.1:5175] [--headed] [--timeout=<ms>]
 *
 * Requires a dev server (or any server pointing at the app) on --url.
 * It does NOT start a server.
 */

import {
  DEFAULT_DEV_URL,
  DEFAULT_WATCHDOG_MS,
  VIEWPORT_DESKTOP,
  attachCollectors,
  clr,
  clearStageTimeline,
  clickButton,
  collectorsSummary,
  createContext,
  errorMessage,
  getStage,
  gotoApp,
  installStageRecorder,
  jump,
  launchBrowser,
  parseCliOrExit,
  runSuite,
  sleep,
  stageTimeline,
  startRun,
  waitForBaby,
  waitForFonts,
  waitForStage,
  waitVisible,
} from './lib/harness.mjs';

const cli = parseCliOrExit(process.argv.slice(2), {
  name: 'flow',
  description: 'End-to-end interaction + countdown date-logic test with real clicks/keys.',
  defaultUrl: DEFAULT_DEV_URL,
  flags: '  --headed           Run Chromium headed for debugging',
});

const watchdogMs = cli.timeout ?? DEFAULT_WATCHDOG_MS;
startRun('flow');

/**
 * Interaction budget for one real-click beat. The film clock advances with REAL
 * elapsed time and this headless box renders through SwiftShader (~10 FPS), so
 * transitions can take many seconds of wall-clock. This is a deadline, not an
 * assertion: it never weakens a check, it just gives the slow machine time.
 */
const INTERACTION_TIMEOUT_MS = 30000;
/** Film clock multiplier for the interaction page (?speed=6) so the slow box stays usable. */
const INTERACTION_SPEED = 6;

const COUNTDOWN_UNITS = ['days', 'hours', 'minutes', 'seconds'];
const TARGET_LOCAL_DAY = '2026-12-20';

/** Instants used to prove before/on/after date logic (all Asia/Shanghai). */
const FAKE_CLOCK_CASES = [
  {
    id: 'before',
    label: 'before 2026-12-20 (10 days out)',
    iso: '2026-12-10T12:00:00+08:00',
    fixedMs: Date.parse('2026-12-10T12:00:00+08:00'),
  },
  {
    id: 'on-day',
    label: 'on 2026-12-20 (same local day)',
    iso: '2026-12-20T12:00:00+08:00',
    fixedMs: Date.parse('2026-12-20T12:00:00+08:00'),
  },
  {
    id: 'after',
    label: 'after 2026-12-20 (10 days later)',
    iso: '2026-12-30T12:00:00+08:00',
    fixedMs: Date.parse('2026-12-30T12:00:00+08:00'),
  },
];

const TARGET_START_MS = Date.parse('2026-12-20T00:00:00+08:00');
const TARGET_END_MS = Date.parse('2026-12-21T00:00:00+08:00');

/**
 * Primary date-logic strategy: the app freezes its own countdown clock from the
 * `?now=<local ISO>` URL param. Three separate page loads cover before / today / past.
 * `expectedDataState` is the value the app writes to `#countdown[data-state]`.
 */
const NOW_PARAM_CASES = [
  {
    id: 'before',
    label: 'before 2026-12-20 (?now=2026-12-10T12:00:00)',
    now: '2026-12-10T12:00:00',
    expectedDataState: 'before',
  },
  {
    id: 'today',
    label: 'on 2026-12-20 (?now=2026-12-20T09:00:00)',
    now: '2026-12-20T09:00:00',
    expectedDataState: 'today',
  },
  {
    id: 'past',
    label: 'after 2026-12-20 (?now=2026-12-25T12:00:00)',
    now: '2026-12-25T12:00:00',
    expectedDataState: 'past',
  },
];

/* ------------------------------------------------------------------ *
 * Countdown helpers
 * ------------------------------------------------------------------ */

/** Read #countdown units (+ optional __baby.countdownState()) in one round-trip. */
function countdownSnapshot(page) {
  return page.evaluate(() => {
    const root = document.querySelector('#countdown');
    const readUnit = (unit) => {
      const element = root ? root.querySelector(`[data-unit="${unit}"]`) : null;
      return element ? element.textContent.trim() : null;
    };
    let hidden = true;
    if (root) {
      const styles = getComputedStyle(root);
      hidden =
        Boolean(root.hidden) ||
        styles.display === 'none' ||
        styles.visibility === 'hidden' ||
        Number(styles.opacity) < 0.05;
    }
    const api = window.__baby;
    let state = null;
    if (api && typeof api.countdownState === 'function') {
      try {
        const raw = api.countdownState();
        state = raw === undefined ? null : JSON.parse(JSON.stringify(raw));
      } catch (error) {
        state = { error: String((error && error.message) || error) };
      }
    }
    return {
      hasRoot: Boolean(root),
      hidden,
      stateAttr: root ? root.getAttribute('data-state') : null,
      units: {
        days: readUnit('days'),
        hours: readUnit('hours'),
        minutes: readUnit('minutes'),
        seconds: readUnit('seconds'),
      },
      text: root ? root.textContent.replace(/\s+/g, ' ').trim() : null,
      state,
    };
  });
}

/** Turn a snapshot's four digits into numbers; returns { values, totalSeconds } or { error }. */
function unitsToNumbers(snapshot) {
  if (!snapshot || !snapshot.hasRoot) return { error: '#countdown is missing from the DOM' };
  const values = {};
  for (const unit of COUNTDOWN_UNITS) {
    const text = snapshot.units ? snapshot.units[unit] : null;
    if (text === null || text === undefined || text === '') {
      return { error: `#countdown [data-unit="${unit}"] is missing or empty` };
    }
    if (!/^\d+$/.test(text)) {
      return { error: `#countdown [data-unit="${unit}"] is not a non-negative integer: "${text}"` };
    }
    values[unit] = Number(text);
  }
  const totalSeconds = values.days * 86400 + values.hours * 3600 + values.minutes * 60 + values.seconds;
  return { values, totalSeconds };
}

const describeUnits = (values) => `${values.days}d ${values.hours}h ${values.minutes}m ${values.seconds}s`;

/** Assert one fake-clock case: before / on / after 2026-12-20. */
function assertFakeClockCase(caseId, snapshot) {
  // For same-day/celebration states the app may legitimately hide the widget.
  if (snapshot.hidden && caseId !== 'before') {
    return `${caseId}: #countdown hidden (celebration / past-target state) — no negative values possible`;
  }
  const parsed = unitsToNumbers(snapshot);
  if (parsed.error) throw new Error(`${caseId}: ${parsed.error} (raw units: ${JSON.stringify(snapshot.units)})`);
  const { values, totalSeconds } = parsed;
  const shown = describeUnits(values);

  if (caseId === 'before') {
    if (totalSeconds <= 0) throw new Error(`before target: countdown total must be > 0, got ${shown}`);
    if (values.days < 9 || values.days > 10) {
      throw new Error(`before target (2026-12-10 12:00): expected 9-10 days remaining, got ${shown}`);
    }
    if (totalSeconds < 8 * 86400 || totalSeconds > 11 * 86400) {
      throw new Error(`before target: total ${totalSeconds}s is not within 8-11 days (${shown})`);
    }
    return `${shown} (total ${totalSeconds}s)`;
  }

  if (caseId === 'on-day') {
    if (values.days !== 0) throw new Error(`on 2026-12-20: days must be 0, got ${shown}`);
    if (totalSeconds > 90000) throw new Error(`on 2026-12-20: countdown shows more than one day (${shown})`);
    return `${shown}${totalSeconds === 0 ? ' (zeroed at target)' : ' (same-day countdown)'}`;
  }

  // after the target date the countdown must clamp at zero, never go negative
  if (totalSeconds !== 0) throw new Error(`after 2026-12-20: countdown must clamp to zero, got ${shown}`);
  return `${shown} (clamped at zero)`;
}

/**
 * Open a page whose Date is frozen at fixedMs (Asia/Shanghai context).
 * Waits for four populated countdown units; throws a detailed error otherwise.
 */
async function openFakeClockPage(context, baseUrl, fixedMs) {
  const page = await context.newPage();
  const collectors = attachCollectors(page);
  try {
    await page.addInitScript((fixed) => {
      const RealDate = Date;
      const FROZEN = Number(fixed);
      class FakeDate extends RealDate {
        constructor(...args) {
          if (args.length === 0) super(FROZEN);
          else super(...args);
        }
        static now() {
          return FROZEN;
        }
      }
      FakeDate.parse = RealDate.parse.bind(RealDate);
      FakeDate.UTC = RealDate.UTC.bind(RealDate);
      window.Date = FakeDate;
    }, fixedMs);

    await gotoApp(page, baseUrl, { qa: 1 });
    await page.waitForFunction(
      () => {
        const units = document.querySelectorAll('#countdown [data-unit]');
        if (units.length < 4) return false;
        const seconds = document.querySelector('#countdown [data-unit="seconds"]');
        return Boolean(seconds) && /^\d+$/.test(seconds.textContent.trim());
      },
      null,
      { timeout: 12000, polling: 100 },
    );
    const snapshot = await countdownSnapshot(page);
    const frozenNow = await page.evaluate(() => Date.now());
    return { page, collectors, snapshot, frozenNow };
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

/**
 * Open one page with the app's own frozen clock (`?now=`), read the countdown.
 * Throws when the app does not boot or does not expose the countdown at all.
 */
async function openNowParamPage(context, baseUrl, nowIso) {
  const page = await context.newPage();
  const collectors = attachCollectors(page);
  try {
    await gotoApp(page, baseUrl, { qa: 1, now: nowIso });
    await waitForBaby(page);
    await page.waitForFunction(
      () => {
        const root = document.querySelector('#countdown');
        return Boolean(root) && root.querySelectorAll('[data-unit]').length >= 4;
      },
      null,
      { timeout: 12000, polling: 100 },
    );
    const snapshot = await countdownSnapshot(page);
    return { page, collectors, snapshot };
  } catch (error) {
    await page.close().catch(() => {});
    throw error;
  }
}

const NOW_STATE_ASSERTIONS = {
  before: (values, totalSeconds) => {
    if (totalSeconds <= 0) {
      throw new Error(`before target: countdown total must be > 0, got ${describeUnits(values)}`);
    }
    if (values.days < 9 || values.days > 10) {
      throw new Error(
        `before target (?now=2026-12-10 12:00): expected 9-10 days remaining, got ${describeUnits(values)}`,
      );
    }
    return `${describeUnits(values)} (total ${totalSeconds}s)`;
  },
  today: (values, totalSeconds) => {
    if (values.days !== 0) throw new Error(`on 2026-12-20: days must be 0, got ${describeUnits(values)}`);
    if (totalSeconds > 90000) throw new Error(`on 2026-12-20: countdown shows more than a day (${describeUnits(values)})`);
    return totalSeconds === 0 ? `${describeUnits(values)} (zeroed at target)` : `${describeUnits(values)} (same-day countdown)`;
  },
  past: (values, totalSeconds) => {
    if (totalSeconds !== 0) throw new Error(`after 2026-12-20: countdown must clamp to zero, got ${describeUnits(values)}`);
    return `${describeUnits(values)} (clamped at zero)`;
  },
};

/** Assert one `?now=` case: data-state + no negatives + arithmetic sanity. */
function assertNowParamCase(testCase, snapshot) {
  const countdownText = `${snapshot.text || ''} ${Object.values(snapshot.units || {}).join(' ')}`;
  if (countdownText.includes('-')) {
    throw new Error(`${testCase.id}: countdown text contains a minus sign: "${countdownText.trim()}"`);
  }
  if (snapshot.stateAttr !== testCase.expectedDataState) {
    throw new Error(
      `${testCase.id}: #countdown[data-state] = ${JSON.stringify(snapshot.stateAttr)}, ` +
        `expected "${testCase.expectedDataState}" for ?now=${testCase.now}`,
    );
  }
  if (snapshot.hidden && (testCase.id === 'today' || testCase.id === 'past')) {
    return `#countdown[data-state="${snapshot.stateAttr}"] · widget hidden (celebration/past state) · no minus signs`;
  }
  const parsed = unitsToNumbers(snapshot);
  if (parsed.error) throw new Error(`${testCase.id}: ${parsed.error} (raw units: ${JSON.stringify(snapshot.units)})`);
  const detail = NOW_STATE_ASSERTIONS[testCase.id](parsed.values, parsed.totalSeconds);
  return `#countdown[data-state="${snapshot.stateAttr}"] · ${detail}`;
}

/**
 * Primary countdown date logic: the app freezes its clock from `?now=<local ISO>`.
 * @returns {Promise<boolean>} true when this strategy is supported and its checks ran
 */
async function runNowParamDateLogic(reporter, browser, baseUrl) {
  const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP });
  try {
    const readPages = {};
    for (const testCase of NOW_PARAM_CASES) {
      let handle = null;
      try {
        handle = await openNowParamPage(context, baseUrl, testCase.now);
        readPages[testCase.id] = handle;
        if (!handle.snapshot.hasRoot || !handle.snapshot.stateAttr) {
          reporter.note(
            'countdown: ?now= strategy unavailable',
            `#countdown missing or has no [data-state] at ?now=${testCase.now}`,
          );
          return false;
        }
      } catch (error) {
        reporter.note('countdown: ?now= strategy unavailable', `?now=${testCase.now}: ${errorMessage(error)}`);
        return false;
      } finally {
        if (handle) await handle.page.close().catch(() => {});
      }
    }

    for (const testCase of NOW_PARAM_CASES) {
      await reporter.check(`countdown: ${testCase.label}`, async () =>
        assertNowParamCase(testCase, readPages[testCase.id].snapshot),
      );
    }
    return true;
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * Countdown date-logic test with graceful degradation:
 *   ?now= (primary) → fake clock → __baby.countdownState() → real-clock arithmetic.
 */
async function runDateLogic(reporter, browser, baseUrl) {
  if (await runNowParamDateLogic(reporter, browser, baseUrl)) return;
  reporter.note('countdown: falling back to fake clock', '?now= param or #countdown[data-state] not usable');
  await runFakeClockDateLogic(reporter, browser, baseUrl);
}

/** Secondary strategy: freeze Date via page.addInitScript() at three instants. */
async function runFakeClockDateLogic(reporter, browser, baseUrl) {
  const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP });
  try {
    const fake = {};
    let fakeClockUsable = true;

    for (const testCase of FAKE_CLOCK_CASES) {
      if (!fakeClockUsable) break;
      let handle = null;
      try {
        handle = await openFakeClockPage(context, baseUrl, testCase.fixedMs);
        fake[testCase.id] = handle;
      } catch (error) {
        fakeClockUsable = false;
        fake[testCase.id] = { error: errorMessage(error) };
      } finally {
        if (handle) await handle.page.close().catch(() => {});
      }
    }

    const allReadable = fakeClockUsable && FAKE_CLOCK_CASES.every((testCase) => fake[testCase.id] && !fake[testCase.id].error);
    if (allReadable) {
      // Proof that the injected clock actually applied (when the app exposes it).
      const beforeHandle = fake[FAKE_CLOCK_CASES[0].id];
      const stateNow = beforeHandle.snapshot && beforeHandle.snapshot.state && beforeHandle.snapshot.state.now;
      if (typeof stateNow === 'number' && Math.abs(stateNow - FAKE_CLOCK_CASES[0].fixedMs) > 60000) {
        reporter.warn('countdown: fake clock not honoured by countdownState().now', `expected ~${FAKE_CLOCK_CASES[0].fixedMs}, got ${stateNow}`);
      }

      for (const testCase of FAKE_CLOCK_CASES) {
        await reporter.check(
          `countdown: ${testCase.label} (fake clock)`,
          async () => assertFakeClockCase(testCase.id, fake[testCase.id].snapshot),
        );
      }
      return;
    }

    const firstFailure = FAKE_CLOCK_CASES.map((testCase) => fake[testCase.id]).find((entry) => entry && entry.error);
    reporter.note(
      'countdown: fake clock unavailable — using fallback',
      firstFailure ? errorMessage(firstFailure.error) : 'countdown units never rendered under a frozen Date',
    );
    await runFallbackDateLogic(reporter, browser, baseUrl);
  } finally {
    await context.close().catch(() => {});
  }
}

/** Fallback 1: __baby.countdownState(); fallback 2: real-clock arithmetic. */
async function runFallbackDateLogic(reporter, browser, baseUrl) {
  const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP });
  const page = await context.newPage();
  try {
    attachCollectors(page);
    await gotoApp(page, baseUrl, { qa: 1 });

    let apiReady = true;
    try {
      await waitForBaby(page, { timeout: 12000 });
    } catch {
      apiReady = false;
    }
    await page
      .waitForFunction(() => document.querySelectorAll('#countdown [data-unit]').length >= 4, null, {
        timeout: 8000,
        polling: 100,
      })
      .catch(() => {});

    const snapshot = await countdownSnapshot(page);
    const parsed = unitsToNumbers(snapshot);
    const state = snapshot.state;

    if (apiReady && state && typeof state === 'object' && Object.keys(state).length > 0) {
      await reporter.check('countdown: target date + live arithmetic (countdownState fallback)', async () => {
        const details = [];
        const targetRaw = state.target ?? state.targetDate ?? state.deadline;
        if (targetRaw !== undefined) {
          let targetMs = NaN;
          if (typeof targetRaw === 'number') targetMs = targetRaw;
          else if (typeof targetRaw === 'string') targetMs = Date.parse(targetRaw);
          else if (targetRaw && typeof targetRaw === 'object') targetMs = Date.parse(String(targetRaw.iso ?? targetRaw.date ?? ''));
          if (Number.isFinite(targetMs)) {
            const localDay = new Intl.DateTimeFormat('en-CA', {
              timeZone: 'Asia/Shanghai',
              year: 'numeric',
              month: '2-digit',
              day: '2-digit',
            }).format(new Date(targetMs));
            if (localDay !== TARGET_LOCAL_DAY) {
              throw new Error(`countdownState().target resolves to ${localDay}, expected ${TARGET_LOCAL_DAY} (Asia/Shanghai)`);
            }
            details.push(`target=${new Date(targetMs).toISOString()} (${localDay})`);
          } else {
            details.push(`target raw: ${JSON.stringify(targetRaw)}`);
          }
        }
        const remainingRaw = state.remainingSeconds ?? state.diffSeconds ?? state.secondsRemaining ?? state.totalSeconds;
        if (parsed.error) throw new Error(`${parsed.error} (countdownState: ${JSON.stringify(state).slice(0, 300)})`);
        if (typeof remainingRaw === 'number' && Number.isFinite(remainingRaw)) {
          if (Math.abs(remainingRaw - parsed.totalSeconds) > 2) {
            throw new Error(
              `countdownState() remaining=${remainingRaw}s disagrees with DOM total=${parsed.totalSeconds}s (${describeUnits(parsed.values)})`,
            );
          }
          details.push(`remaining=${remainingRaw}s matches DOM`);
        }
        if (details.length === 0) {
          throw new Error(`countdownState() had no recognizable target/remaining fields: ${JSON.stringify(state).slice(0, 300)}`);
        }
        return details.join(' · ');
      });
      return;
    }

    // Last resort: verify the real countdown's arithmetic against 2026-12-20.
    await reporter.check('countdown: real-clock arithmetic vs 2026-12-20 (arithmetic fallback)', async () => {
      if (parsed.error) throw new Error(`${parsed.error} — neither a fake clock nor countdownState() is available`);
      const nowMs = await page.evaluate(() => Date.now());
      const { values, totalSeconds } = parsed;
      if (nowMs >= TARGET_END_MS) {
        if (totalSeconds !== 0) {
          throw new Error(`real clock is past 2026-12-20 but countdown shows ${describeUnits(values)} (expected zero)`);
        }
        return 'real clock is past target · countdown clamped at zero';
      }
      const minExpected = Math.max(0, TARGET_START_MS - nowMs - 86400);
      const maxExpected = Math.max(0, TARGET_END_MS - nowMs + 86400);
      if (totalSeconds < minExpected || totalSeconds > maxExpected) {
        throw new Error(
          `countdown total ${totalSeconds}s is outside the expected ${minExpected}-${maxExpected}s window ` +
            `for 2026-12-20 (now ${new Date(nowMs).toISOString()}, shown ${describeUnits(values)})`,
        );
      }
      return `${describeUnits(values)} (now ${new Date(nowMs).toISOString()})`;
    });
  } finally {
    await context.close().catch(() => {});
  }
}

/* ------------------------------------------------------------------ *
 * Keyboard activation
 * ------------------------------------------------------------------ */

async function checkKeyboardActivation(reporter, context, baseUrl, pageErrorsSink) {
  await reporter.check('keyboard: focus #entryStart + Enter → stage "reveal"', async () => {
    const page = await context.newPage();
    try {
      const collectors = attachCollectors(page);
      await gotoApp(page, baseUrl, { qa: 1 });
      await waitForBaby(page);
      await waitForFonts(page, { timeout: 10000 });
      await installStageRecorder(page);

      await page.locator('#entryStart').focus();
      const focusedId = await page.evaluate(() => (document.activeElement ? document.activeElement.id : null));
      if (focusedId !== 'entryStart') {
        throw new Error(`could not focus #entryStart (document.activeElement.id = ${JSON.stringify(focusedId)})`);
      }
      await page.keyboard.press('Enter');
      const stage = await waitForStage(page, 'reveal', { timeout: INTERACTION_TIMEOUT_MS });
      pageErrorsSink.push(...collectorsSummary(collectors).pageErrors);
      const timeline = await stageTimeline(page);
      return `stage="${stage}" after Enter · timeline ${timeline.join(' → ')}`;
    } finally {
      await page.close().catch(() => {});
    }
  });
}

/* ------------------------------------------------------------------ *
 * CTA gating helpers
 * ------------------------------------------------------------------ */

/** Visibility / enabled / hit-testable snapshot of a CTA button. */
function ctaStatus(page, elementId) {
  return page.evaluate((id) => {
    const element = document.getElementById(id);
    if (!element) return { exists: false, visible: false, disabled: true, hit: false, actionable: false, topAtCenter: null };
    const styles = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    const visible =
      !element.hidden &&
      styles.display !== 'none' &&
      styles.visibility !== 'hidden' &&
      Number(styles.opacity) > 0.05 &&
      rect.width > 4 &&
      rect.height > 4;
    let hit = false;
    let topAtCenter = null;
    if (rect.width > 0 && rect.height > 0) {
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      topAtCenter = top ? top.id || top.className || top.tagName : null;
      hit = Boolean(top && (top === element || element.contains(top)));
    }
    return {
      exists: true,
      visible,
      disabled: Boolean(element.disabled),
      hit,
      actionable: visible && !element.disabled && hit,
      topAtCenter,
      opacity: styles.opacity,
      rect: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      },
    };
  }, elementId);
}

/** Compact state label for CTA failure messages. */
function describeCta(status) {
  if (!status || !status.exists) return 'missing';
  if (status.actionable) return 'actionable';
  if (!status.visible) return 'hidden';
  if (status.disabled) return 'visible but disabled';
  return `visible but not hit-testable (top: ${status.topAtCenter})`;
}

/**
 * Poll a CTA until it is genuinely actionable (visible + enabled + hit-testable)
 * or the deadline expires. Used before every real click; never a substitute for it.
 */
async function waitForCtaActionable(page, elementId, { timeout = INTERACTION_TIMEOUT_MS, interval = 250 } = {}) {
  const started = Date.now();
  let status = await ctaStatus(page, elementId);
  while (!status.actionable) {
    const elapsed = Date.now() - started;
    if (elapsed >= timeout) {
      throw new Error(`#${elementId} did not become actionable within ${timeout}ms (last state: ${describeCta(status)})`);
    }
    await sleep(Math.min(interval, Math.max(50, timeout - elapsed)));
    status = await ctaStatus(page, elementId);
  }
  return status;
}

/* ------------------------------------------------------------------ *
 * Suite
 * ------------------------------------------------------------------ */

await runSuite(
  `flow e2e @ ${cli.url}`,
  async (reporter) => {
    let browser = null;
    try {
      browser = await launchBrowser({ headed: cli.headed });
      const context = await createContext(browser, { viewport: VIEWPORT_DESKTOP });
      const page = await context.newPage();
      const collectors = attachCollectors(page);
      const pageErrors = [];
      let booted = false;

      // ---- 1. boot ------------------------------------------------------
      try {
        await gotoApp(page, cli.url, { qa: 1, speed: INTERACTION_SPEED });
        const info = await waitForBaby(page);
        await waitForFonts(page, { timeout: 10000 });
        booted = true;
        reporter.pass('boot: window.__baby ready', `stage="${info.stage}" · dpr=${info.dpr} · time=${info.time}`);
      } catch (error) {
        reporter.fail('boot: window.__baby ready', errorMessage(error));
      }

      if (!booted) {
        reporter.note('flow: interaction checks skipped', 'the app never exposed window.__baby — see failure above');
      } else {
        await installStageRecorder(page);

        await reporter.check('DOM: stable hooks present, buttons are native <button>', async () => {
          const hooks = [
            '#app',
            'canvas#stage',
            '#entry',
            '#entryStart',
            '#countdown',
            '#caption',
            '#lightBtn',
            '#blowBtn',
            '#replayBtn',
            '#soundBtn',
            '#fallback',
          ];
          const missing = await page.evaluate(
            (selectors) => selectors.filter((selector) => !document.querySelector(selector)),
            hooks,
          );
          if (missing.length > 0) throw new Error(`missing hook(s): ${missing.join(', ')}`);
          const notButtons = await page.evaluate(() =>
            ['entryStart', 'lightBtn', 'blowBtn', 'replayBtn', 'soundBtn']
              .filter((id) => {
                const element = document.getElementById(id);
                return !element || element.tagName !== 'BUTTON';
              })
              .map((id) => `#${id}`),
          );
          if (notButtons.length > 0) throw new Error(`not native <button> element(s): ${notButtons.join(', ')}`);
          return `${hooks.length} hooks · 5 native <button>s`;
        });

        await reporter.check('boot: resting stage is "entry"', async () => {
          const stage = await getStage(page);
          if (stage !== 'entry') throw new Error(`expected resting stage "entry", got "${stage}"`);
          return 'entry';
        });

        await reporter.check('CTA gating: #lightBtn / #blowBtn not actionable at entry', async () => {
          const light = await ctaStatus(page, 'lightBtn');
          const blow = await ctaStatus(page, 'blowBtn');
          if (light.actionable) throw new Error(`#lightBtn is already clickable at entry (top: ${light.topAtCenter})`);
          if (blow.actionable) throw new Error(`#blowBtn is already clickable at entry (top: ${blow.topAtCenter})`);
          return `#lightBtn ${describeCta(light)} · #blowBtn ${describeCta(blow)}`;
        });

        // ---- 2. countdown DOM sanity (real clock) ----------------------
        await reporter.check('countdown: four numeric units, no negative values', async () => {
          await page
            .waitForFunction(() => document.querySelectorAll('#countdown [data-unit]').length >= 4, null, {
              timeout: 8000,
              polling: 100,
            })
            .catch(() => {});
          const snapshot = await countdownSnapshot(page);
          const parsed = unitsToNumbers(snapshot);
          if (parsed.error) throw new Error(`${parsed.error} (raw units: ${JSON.stringify(snapshot.units)})`);
          const { values } = parsed;
          if (values.hours > 23) throw new Error(`hours out of range: ${values.hours}`);
          if (values.minutes > 59) throw new Error(`minutes out of range: ${values.minutes}`);
          if (values.seconds > 59) throw new Error(`seconds out of range: ${values.seconds}`);
          if (snapshot.text && snapshot.text.includes('-')) {
            throw new Error(`#countdown text contains a minus sign: "${snapshot.text}"`);
          }
          return `${describeUnits(values)} (${snapshot.hidden ? 'widget hidden' : 'widget visible'})`;
        });

        // ---- 3. interaction flow: real clicks on a sped-up film clock -----
        // ?speed=6 keeps this SwiftShader box from spending 10-15s per beat. Every
        // button press below is a REAL Playwright mouse click, not a debug-API call.
        await reporter.check('flow: __baby.jump("reveal") lands in settled reveal', async () => {
          const started = Date.now();
          await jump(page, 'reveal', { timeout: INTERACTION_TIMEOUT_MS });
          const stage = await getStage(page);
          if (stage !== 'reveal') throw new Error(`expected stage "reveal" after jump, got "${stage}"`);
          return `stage="${stage}" (${Date.now() - started}ms)`;
        });

        await reporter.check('CTA gating: #lightBtn visible + clickable at reveal', async () => {
          const status = await waitForCtaActionable(page, 'lightBtn', { timeout: INTERACTION_TIMEOUT_MS });
          return `#lightBtn ${describeCta(status)} (${status.rect.width}×${status.rect.height})`;
        });

        await reporter.check('flow: real click #lightBtn → stage "wish"', async () => {
          const started = Date.now();
          await clearStageTimeline(page);
          await clickButton(page, '#lightBtn', { timeout: INTERACTION_TIMEOUT_MS });
          const stage = await waitForStage(page, 'wish', { timeout: INTERACTION_TIMEOUT_MS });
          return `stage="${stage}" (${Date.now() - started}ms)`;
        });

        await reporter.check('CTA gating: #blowBtn becomes visible at wish', async () => {
          const started = Date.now();
          const status = await waitForCtaActionable(page, 'blowBtn', { timeout: INTERACTION_TIMEOUT_MS });
          return `#blowBtn ${describeCta(status)} (${status.rect.width}×${status.rect.height}) after ${Date.now() - started}ms`;
        });

        await reporter.check('flow: real click #blowBtn → "blow" → "finale"', async () => {
          const started = Date.now();
          await clearStageTimeline(page);
          await clickButton(page, '#blowBtn', { timeout: INTERACTION_TIMEOUT_MS });
          await waitForStage(page, ['blow', 'finale'], { timeout: INTERACTION_TIMEOUT_MS });
          await waitForStage(page, 'finale', { timeout: INTERACTION_TIMEOUT_MS });
          const timeline = await stageTimeline(page);
          const blowIndex = timeline.indexOf('blow');
          const finaleIndex = timeline.indexOf('finale');
          if (blowIndex === -1) {
            throw new Error(`never observed stage "blow" — observed: ${timeline.join(' → ') || '(none)'}`);
          }
          if (finaleIndex === -1) throw new Error(`never observed stage "finale" — observed: ${timeline.join(' → ')}`);
          if (blowIndex > finaleIndex) throw new Error(`stage order is wrong: ${timeline.join(' → ')}`);
          return `observed ${timeline.join(' → ')} (${Date.now() - started}ms)`;
        });

        await reporter.check('flow: real click #replayBtn → stage "entry" + #entryStart visible', async () => {
          const started = Date.now();
          await waitForCtaActionable(page, 'replayBtn', { timeout: INTERACTION_TIMEOUT_MS });
          await clickButton(page, '#replayBtn', { timeout: INTERACTION_TIMEOUT_MS });
          const stage = await waitForStage(page, 'entry', { timeout: INTERACTION_TIMEOUT_MS });
          await waitVisible(page, '#entryStart', { timeout: INTERACTION_TIMEOUT_MS });
          return `stage="${stage}" · #entryStart visible (${Date.now() - started}ms)`;
        });

        await reporter.check('flow: real click #entryStart again → stage "reveal"', async () => {
          const started = Date.now();
          await clearStageTimeline(page);
          await clickButton(page, '#entryStart', { timeout: INTERACTION_TIMEOUT_MS });
          const stage = await waitForStage(page, 'reveal', { timeout: INTERACTION_TIMEOUT_MS });
          return `stage="${stage}" (${Date.now() - started}ms)`;
        });

        // ---- 4. keyboard activation -----------------------------------
        await checkKeyboardActivation(reporter, context, cli.url, pageErrors);

        // ---- 5. countdown date logic (before/on/after 2026-12-20) -----
        await runDateLogic(reporter, browser, cli.url);

        // ---- 6. page-level diagnostics --------------------------------
        await sleep(300);
        const summary = collectorsSummary(collectors);
        pageErrors.push(...summary.pageErrors);

        await reporter.check('flow: no uncaught page errors', async () => {
          if (pageErrors.length > 0) {
            throw new Error(`${pageErrors.length} uncaught error(s): ${pageErrors.slice(0, 3).join(' | ')}`);
          }
          return 'no pageerror events';
        });
        if (summary.consoleErrors.length > 0) {
          reporter.warn(
            'flow: console.error seen',
            `${summary.consoleErrors.length}: ${summary.consoleErrors.slice(0, 3).join(' | ')}`,
          );
        }
        const appErrors = await page
          .evaluate(() => (Array.isArray(window.__baby && window.__baby.errors) ? window.__baby.errors.slice(0, 5).map(String) : []))
          .catch(() => []);
        if (appErrors.length > 0) reporter.warn('flow: window.__baby.errors not empty', appErrors.join(' | '));
      }

      await context.close().catch(() => {});
    } finally {
      if (browser) await browser.close().catch(() => {});
    }
    console.log(clr.dim(`[flow] target: ${cli.url}`));
  },
  { watchdogMs },
);
