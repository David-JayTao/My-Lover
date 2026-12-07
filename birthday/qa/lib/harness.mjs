/**
 * qa/lib/harness.mjs
 *
 * Shared Playwright harness for the "birthday for baby" cinematic site QA suite.
 *
 * Design rules (see qa/README.md):
 *  - One Chromium instance is reused by every script; viewport/device differences
 *    are expressed as browser contexts.
 *  - Every single wait has a deadline -- a QA script may fail, but it may never hang.
 *  - Prefer the default GPU for Chromium; only fall back to ANGLE/SwiftShader when
 *    the default launch cannot create a WebGL context at all.
 *  - No absolute paths: everything is derived from this file's location.
 *  - The app contract is window.__baby (see qa/README.md); when it is missing we
 *    fail loudly with the exact contract that is expected.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { chromium } from 'playwright';
import { imageStats } from './png.mjs';

export { imageStats };

/* ------------------------------------------------------------------ *
 * Locations & app constants
 * ------------------------------------------------------------------ */

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Absolute path to `qa/`. */
export const QA_DIR = path.resolve(HERE, '..');
/** Absolute path to the project root (repo root that contains `qa/`). */
export const PROJECT_DIR = path.resolve(QA_DIR, '..');
/** Absolute path to `qa/shots/` (one sub-directory per run). */
export const SHOTS_DIR = path.join(QA_DIR, 'shots');

export const DEFAULT_DEV_URL = 'http://127.0.0.1:5175';
export const DEFAULT_PREVIEW_URL = 'http://127.0.0.1:4175';

/** Deadline for the `window.__baby` debug API to appear and report ready. */
export const API_TIMEOUT_MS = 15000;
/** Default deadline for a stage transition to happen after a real user action. */
export const STAGE_TIMEOUT_MS = 20000;
/**
 * Hard per-script watchdog (safety net, not a budget): a hung page/Chromium can
 * never linger. Override per run with `--timeout=<ms>` when a slow (software
 * rendering) machine legitimately needs longer.
 */
export const DEFAULT_WATCHDOG_MS = 90000;

export const VIEWPORT_DESKTOP = Object.freeze({ width: 1440, height: 900 });
export const VIEWPORT_WIDE = Object.freeze({ width: 1920, height: 1080 });
export const VIEWPORT_MOBILE = Object.freeze({ width: 390, height: 844 });

/** The five show stages agreed in the debug API contract. */
export const STAGES = Object.freeze(['entry', 'reveal', 'wish', 'blow', 'finale']);

/* ------------------------------------------------------------------ *
 * Terminal output helpers
 * ------------------------------------------------------------------ */

const COLOR = Boolean(process.stdout.isTTY) && !process.env.NO_COLOR;
const ANSI = {
  reset: '\u001b[0m',
  bold: '\u001b[1m',
  dim: '\u001b[2m',
  red: '\u001b[31m',
  green: '\u001b[32m',
  yellow: '\u001b[33m',
  cyan: '\u001b[36m',
};
const paint = (code, text) => (COLOR ? `${code}${text}${ANSI.reset}` : String(text));

export const clr = {
  bold: (text) => paint(ANSI.bold, text),
  dim: (text) => paint(ANSI.dim, text),
  red: (text) => paint(ANSI.red, text),
  green: (text) => paint(ANSI.green, text),
  yellow: (text) => paint(ANSI.yellow, text),
  cyan: (text) => paint(ANSI.cyan, text),
};

/** Collapse a multi-line value into a single readable line (ANSI codes stripped). */
export function oneLine(value, max = 240) {
  const text = String(value ?? '')
    .replace(/\u001b\[[0-9;]*m/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Extract a short human message from an unknown thrown value. */
export function errorMessage(error) {
  if (!error) return 'unknown error';
  if (typeof error === 'string') return oneLine(error);
  const message = error.message ? String(error.message) : String(error);
  return oneLine(message, 500);
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));

/** POSIX-style path relative to the project root (stable across OSes). */
export function relPath(absolutePath) {
  return path.relative(PROJECT_DIR, absolutePath).split(path.sep).join('/');
}

/** Fixed-width helpers that understand truncation. */
export function pad(text, width) {
  const value = String(text ?? '');
  return value.length >= width ? value.slice(0, width) : value + ' '.repeat(width - value.length);
}
export function padStart(text, width) {
  const value = String(text ?? '');
  return value.length >= width ? value.slice(0, width) : ' '.repeat(width - value.length) + value;
}

/** Format a byte count for compact tables. */
export function formatBytes(bytes) {
  const value = Number(bytes) || 0;
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

/* ------------------------------------------------------------------ *
 * Deadlines, phases, watchdog
 * ------------------------------------------------------------------ */

let currentPhase = '';

/** Record what the suite is currently doing (surfaced by the watchdog). */
export function setPhase(phase) {
  currentPhase = String(phase || '');
}

/** @returns {string} the last phase recorded with setPhase(). */
export function getPhase() {
  return currentPhase;
}

/**
 * Race a promise against a hard deadline. Every wait in this suite goes through
 * this helper (directly or via Playwright's own timeout options).
 */
export async function withTimeout(promise, ms, label = 'operation') {
  let timer = null;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label} exceeded its ${ms}ms deadline`));
    }, Math.max(1, ms));
  });
  try {
    return await Promise.race([promise, guard]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Last-resort watchdog: abort instead of hanging forever, but first close every
 * Chromium instance this process launched so no headless shell is left eating CPU.
 * Returns a disposer that must be called in a finally block.
 */
export function installWatchdog(label, timeoutMs) {
  const timer = setTimeout(() => {
    console.error(
      `\n[watchdog] "${label}" did not finish within ${Math.round(timeoutMs / 1000)}s ` +
        `(last phase: ${currentPhase || 'unknown'}). Closing Chromium and aborting instead of hanging.`,
    );
    const hardExit = setTimeout(() => process.exit(2), 5000);
    hardExit.unref?.();
    closeAllBrowsers()
      .catch(() => {})
      .finally(() => process.exit(2));
  }, timeoutMs);
  return () => clearTimeout(timer);
}

/* ------------------------------------------------------------------ *
 * CLI parsing
 * ------------------------------------------------------------------ */

/**
 * Parse shared `--url`, `--filter`, `--headed`, `--soft`, `--timeout`, `--help`.
 * Values may be passed as `--flag=value` or `--flag value`; bare flags are boolean.
 */
export function parseCli(argv, { defaultUrl = DEFAULT_DEV_URL } = {}) {
  const options = {
    url: defaultUrl,
    filter: '',
    headed: false,
    soft: false,
    help: false,
    timeout: null,
    unknown: [],
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const takeValue = () => {
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        throw new Error(`${arg} expects a value`);
      }
      index += 1;
      return next;
    };
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg.startsWith('--url=')) {
      options.url = arg.slice('--url='.length);
    } else if (arg === '--url') {
      options.url = takeValue();
    } else if (arg.startsWith('--filter=')) {
      options.filter = arg.slice('--filter='.length);
    } else if (arg === '--filter') {
      options.filter = takeValue();
    } else if (arg === '--headed') {
      options.headed = true;
    } else if (arg === '--soft') {
      options.soft = true;
    } else if (arg.startsWith('--timeout=')) {
      options.timeout = Number(arg.slice('--timeout='.length));
    } else if (arg === '--timeout') {
      options.timeout = Number(takeValue());
    } else {
      options.unknown.push(arg);
    }
  }

  if (!/^https?:\/\//i.test(options.url)) {
    throw new Error(`--url must be an absolute http(s) URL, received "${options.url}"`);
  }
  options.url = options.url.replace(/\/+$/, '');
  if (options.timeout !== null && (!Number.isFinite(options.timeout) || options.timeout <= 0)) {
    throw new Error('--timeout must be a positive number of milliseconds');
  }
  return options;
}

/** Print a script's CLI help text. */
export function printUsage(name, { description = '', defaultUrl = DEFAULT_DEV_URL, flags = '' } = {}) {
  const lines = [
    '',
    `Usage: node qa/${name}.mjs [options]`,
    '',
    description ? `  ${description}` : '',
    '',
    `  --url=<base>    App base URL (default: ${defaultUrl})`,
    `  --timeout=<ms>  Hard watchdog override (default: ${DEFAULT_WATCHDOG_MS}; raise for slow software rendering)`,
    flags || '',
    '  --help, -h      Show this help',
    '',
  ].filter(Boolean);
  console.log(lines.join('\n'));
}

/** parseCli + print help + exit on --help / bad args. Safe to call at module scope. */
export function parseCliOrExit(argv, { name, description = '', defaultUrl = DEFAULT_DEV_URL, flags = '' } = {}) {
  let options;
  try {
    options = parseCli(argv, { defaultUrl });
  } catch (error) {
    console.error(`[${name}] ${errorMessage(error)}\n`);
    printUsage(name, { description, defaultUrl, flags });
    process.exit(2);
  }
  if (options.help) {
    printUsage(name, { description, defaultUrl, flags });
    process.exit(0);
  }
  if (options.unknown.length > 0) {
    console.warn(`[${name}] ignoring unknown argument(s): ${options.unknown.join(' ')}`);
  }
  return options;
}

/* ------------------------------------------------------------------ *
 * Screenshot runs: qa/shots/<runid>/
 * ------------------------------------------------------------------ */

let currentRun = null;

function localStamp() {
  const now = new Date();
  const part = (value, width = 2) => String(value).padStart(width, '0');
  return (
    `${now.getFullYear()}${part(now.getMonth() + 1)}${part(now.getDate())}` +
    `-${part(now.getHours())}${part(now.getMinutes())}${part(now.getSeconds())}`
  );
}

/** Create (once per process) the output directory for this run. */
export function startRun(prefix = 'run') {
  if (currentRun) return currentRun;
  mkdirSync(SHOTS_DIR, { recursive: true });
  const stamp = localStamp();
  let id = `${prefix}-${stamp}`;
  let attempt = 2;
  while (existsSync(path.join(SHOTS_DIR, id))) {
    id = `${prefix}-${stamp}-${attempt}`;
    attempt += 1;
  }
  const dir = path.join(SHOTS_DIR, id);
  mkdirSync(dir, { recursive: true });
  currentRun = { id, dir };
  return currentRun;
}

/** @returns {{ id: string, dir: string } | null} the currently active run, if any. */
export function activeRun() {
  return currentRun;
}

/** Filesystem-safe screenshot name. */
export function sanitizeName(name) {
  const cleaned = String(name)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned || 'shot';
}

/**
 * Wait until all *finite* CSS/Web animations have finished (infinite ambient
 * animations are ignored), capped by a deadline. This keeps screenshots from
 * catching a mid-transition frame without ever hanging on a loop.
 */
export async function settleFiniteAnimations(page, { timeout = 2500 } = {}) {
  try {
    await withTimeout(
      page.evaluate((limit) => {
        return new Promise((resolve) => {
          const started = performance.now();
          const tick = () => {
            let running = 0;
            try {
              const animations = typeof document.getAnimations === 'function' ? document.getAnimations() : [];
              running = animations.filter((animation) => {
                if (animation.playState !== 'running') return false;
                try {
                  const timing = animation.effect && animation.effect.getComputedTiming
                    ? animation.effect.getComputedTiming()
                    : null;
                  return Boolean(timing) && Number.isFinite(timing.endTime);
                } catch {
                  return false;
                }
              }).length;
            } catch {
              running = 0;
            }
            if (running === 0 || performance.now() - started > limit) resolve(running);
            else setTimeout(tick, 50);
          };
          tick();
        });
      }, timeout),
      timeout + 750,
      'settle finite animations',
    );
  } catch {
    // Settling is best-effort; a screenshot is still better than a hung run.
  }
}

/**
 * Capture a screenshot into the active run directory and measure it.
 * @returns {Promise<{id: string, name: string, file: string, rel: string, bytes: number, stats: object|null}>}
 */
export async function shot(page, name, {
  clip,
  fullPage = false,
  timeout = 30000,
  settle = true,
  settleTimeout = 2500,
} = {}) {
  const run = startRun('run');
  const id = sanitizeName(name);
  setPhase(`screenshot ${id}`);
  if (settle) {
    await waitForFrames(page, 2).catch(() => {});
    await settleFiniteAnimations(page, { timeout: settleTimeout });
    await waitForFrames(page, 1).catch(() => {});
  }
  const file = path.join(run.dir, `${id}.png`);
  await page.screenshot({ path: file, clip, fullPage, timeout });
  const bytes = statSync(file).size;
  let stats = null;
  try {
    stats = imageStats(readFileSync(file));
  } catch (error) {
    stats = { error: errorMessage(error) };
  }
  return { id, name, file, rel: relPath(file), bytes, stats };
}

/* ------------------------------------------------------------------ *
 * Browser & contexts
 * ------------------------------------------------------------------ */

/**
 * Fallback flags. Only used when the default Chromium launch cannot create a
 * WebGL context at all -- SwiftShader is a last resort (it is very slow).
 */
const SWIFTSHADER_ARGS = Object.freeze([
  '--use-gl=angle',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
]);

async function probeWebGL(browser) {
  const page = await browser.newPage();
  try {
    return await page.evaluate(() => {
      const make = (type) => {
        const canvas = document.createElement('canvas');
        canvas.width = 8;
        canvas.height = 8;
        return canvas.getContext(type);
      };
      const webgl2 = make('webgl2');
      const gl = webgl2 || make('webgl');
      if (!gl) return { ok: false, reason: 'canvas.getContext("webgl2"|"webgl") returned null' };
      let renderer = null;
      try {
        const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
        renderer = debugInfo
          ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
          : String(gl.getParameter(gl.RENDERER));
      } catch {
        renderer = null;
      }
      return { ok: true, webgl2: Boolean(webgl2), renderer };
    });
  } finally {
    await page.close().catch(() => {});
  }
}

/* ------------------------------------------------------------------ *
 * Browser registry + process cleanup
 * ------------------------------------------------------------------ */

/** Browsers launched by this process, used to guarantee cleanup on abort/signal. */
const openBrowsers = new Set();
let processCleanupInstalled = false;

function installProcessCleanup() {
  if (processCleanupInstalled) return;
  processCleanupInstalled = true;
  const shutdown = (signal) => {
    console.error(`\n[harness] received ${signal} — closing Chromium before exit.`);
    const code = signal === 'SIGINT' ? 130 : 143;
    const hardExit = setTimeout(() => process.exit(code), 4000);
    hardExit.unref?.();
    closeAllBrowsers()
      .catch(() => {})
      .finally(() => process.exit(code));
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

/** Close every browser this process launched. Safe to call more than once. */
export async function closeAllBrowsers() {
  const browsers = [...openBrowsers];
  openBrowsers.clear();
  await Promise.all(
    browsers.map(async (browser) => {
      try {
        await withTimeout(browser.close(), 5000, 'browser.close()');
      } catch {
        // Best effort: the watchdog/exit path must still terminate.
      }
    }),
  );
}

/**
 * Launch headless Chromium. Prefers the machine's default GPU; only if WebGL is
 * completely unavailable does it retry with ANGLE/SwiftShader.
 * @returns {Promise<import('playwright').Browser>}
 */
export async function launchBrowser({ headed = false } = {}) {
  setPhase('launch chromium');
  // Register immediately so the watchdog/signal handlers can close Chromium even
  // if the WebGL probe or a later step hangs.
  let browser = await chromium.launch({ headless: !headed, timeout: 30000 });
  openBrowsers.add(browser);
  installProcessCleanup();
  let probe = await probeWebGL(browser).catch((error) => ({ ok: false, reason: errorMessage(error) }));

  if (!probe.ok) {
    console.warn(
      `[harness] default Chromium launch has no WebGL (${probe.reason || 'unknown reason'}); ` +
        'retrying with ANGLE/SwiftShader fallback flags (slower, software rendering).',
    );
    await browser.close().catch(() => {});
    browser = await chromium.launch({ headless: !headed, timeout: 30000, args: [...SWIFTSHADER_ARGS] });
    openBrowsers.add(browser);
    probe = await probeWebGL(browser).catch((error) => ({ ok: false, reason: errorMessage(error) }));
    if (!probe.ok) {
      await browser.close().catch(() => {});
      throw new Error(
        'Chromium cannot create a WebGL context, even with ANGLE/SwiftShader fallback ' +
          `(${probe.reason || 'unknown reason'}). The QA suite needs WebGL for the 3D path.`,
      );
    }
    console.log(
      `[harness] Chromium ${browser.version()} · WebGL ${probe.webgl2 ? 2 : 1} via ${probe.renderer || 'unknown'} (SwiftShader fallback)`,
    );
    return browser;
  }

  console.log(
    `[harness] Chromium ${browser.version()} · WebGL ${probe.webgl2 ? 2 : 1} via ${probe.renderer || 'unknown'}`,
  );
  return browser;
}

/**
 * Create a browser context with the QA-relevant defaults: fixed locale and the
 * birthday's time zone, so date logic and fonts are deterministic.
 */
export async function createContext(browser, options = {}) {
  const {
    viewport = VIEWPORT_DESKTOP,
    deviceScaleFactor = 1,
    isMobile = false,
    hasTouch = false,
    locale = 'zh-CN',
    timezoneId = 'Asia/Shanghai',
    reducedMotion,
  } = options;
  const contextOptions = {
    viewport: { ...viewport },
    deviceScaleFactor,
    isMobile,
    hasTouch,
    locale,
    timezoneId,
  };
  if (reducedMotion) contextOptions.reducedMotion = reducedMotion;
  return browser.newContext(contextOptions);
}

/* ------------------------------------------------------------------ *
 * Page collectors (console / pageerror / network)
 * ------------------------------------------------------------------ */

/**
 * Attach console/pageerror/requestfailed/response collectors to a page.
 * Call before navigation so nothing is missed.
 */
export function attachCollectors(page) {
  const collected = {
    consoleErrors: [],
    consoleWarnings: [],
    consoleInfo: [],
    pageErrors: [],
    requestFailures: [],
    badResponses: [],
    responseCount: 0,
  };
  page.on('console', (message) => {
    const text = message.text();
    if (message.type() === 'error') collected.consoleErrors.push(text);
    else if (message.type() === 'warning') collected.consoleWarnings.push(text);
    else collected.consoleInfo.push(`${message.type()}: ${text}`);
  });
  page.on('pageerror', (error) => {
    collected.pageErrors.push(error && error.stack ? error.stack : String(error));
  });
  page.on('requestfailed', (request) => {
    const failure = request.failure();
    collected.requestFailures.push(
      `${request.method()} ${request.url()} — ${(failure && failure.errorText) || 'unknown failure'}`,
    );
  });
  page.on('response', (response) => {
    collected.responseCount += 1;
    const status = response.status();
    if (status >= 400) collected.badResponses.push(`${status} ${response.url()}`);
  });
  return collected;
}

const dedupe = (list) => [...new Set(list)];

/** Snapshot + de-duplicate a collectors object. */
export function collectorsSummary(collected) {
  if (!collected) {
    return {
      consoleErrors: [],
      consoleWarnings: [],
      pageErrors: [],
      requestFailures: [],
      badResponses: [],
      responseCount: 0,
    };
  }
  return {
    consoleErrors: dedupe(collected.consoleErrors),
    consoleWarnings: dedupe(collected.consoleWarnings),
    pageErrors: dedupe(collected.pageErrors),
    requestFailures: dedupe(collected.requestFailures),
    badResponses: dedupe(collected.badResponses),
    responseCount: collected.responseCount,
  };
}

/** Compact text for a collectors summary (used in failure messages). */
export function describeCollectors(collected) {
  const summary = collectorsSummary(collected);
  const parts = [];
  if (summary.consoleErrors.length) parts.push(`console.error×${summary.consoleErrors.length}`);
  if (summary.pageErrors.length) parts.push(`pageerror×${summary.pageErrors.length}`);
  if (summary.requestFailures.length) parts.push(`requestfailed×${summary.requestFailures.length}`);
  if (summary.badResponses.length) parts.push(`HTTP>=400×${summary.badResponses.length}`);
  return parts.length ? parts.join(', ') : 'clean';
}

/* ------------------------------------------------------------------ *
 * Navigation & debug API helpers
 * ------------------------------------------------------------------ */

/** Build a URL from a base URL + query params object. */
export function buildUrl(baseUrl, params = {}) {
  const url = new URL(baseUrl);
  for (const [key, value] of Object.entries(params || {})) {
    if (value === undefined || value === null || value === false) continue;
    url.searchParams.set(key, value === true ? '1' : String(value));
  }
  return url.toString();
}

/**
 * Navigate to the app.
 * @param {import('playwright').Page} page
 * @param {string} baseUrl app base URL (e.g. http://127.0.0.1:5175)
 * @param {Record<string, string|number|boolean>} [params] query params, e.g. { qa: 1 }
 */
export async function gotoApp(page, baseUrl, params = { qa: 1 }, { timeout = 45000, waitUntil = 'domcontentloaded' } = {}) {
  const target = buildUrl(baseUrl, params);
  setPhase(`goto ${target}`);
  let response;
  try {
    response = await page.goto(target, { waitUntil, timeout });
  } catch (error) {
    throw new Error(
      `could not load ${target}: ${errorMessage(error)}. ` +
        `Is a server running at ${baseUrl}? dev: npm run dev (${DEFAULT_DEV_URL}) · ` +
        `preview: npm run build && npm run preview (${DEFAULT_PREVIEW_URL})`,
    );
  }
  if (response && response.status() >= 400) {
    throw new Error(
      `GET ${target} returned HTTP ${response.status()} — is the right server running? ` +
        `dev: ${DEFAULT_DEV_URL} (npm run dev) · preview: ${DEFAULT_PREVIEW_URL} (npm run build && npm run preview)`,
    );
  }
  return { url: target, status: response ? response.status() : null };
}

async function describeMissingApi(page, timeoutMs) {
  let diagnostics;
  try {
    diagnostics = await page.evaluate(() => {
      const fallback = document.getElementById('fallback');
      let fallbackVisible = false;
      if (fallback) {
        const styles = getComputedStyle(fallback);
        fallbackVisible =
          !fallback.hidden &&
          styles.display !== 'none' &&
          styles.visibility !== 'hidden' &&
          Number(styles.opacity) > 0.05;
      }
      return {
        url: location.href,
        title: document.title,
        readyState: document.readyState,
        hasAppRoot: Boolean(document.getElementById('app')),
        hasCanvas: Boolean(document.querySelector('canvas#stage')),
        fallbackVisible,
        debugApiType: typeof window.__baby,
        entryVisible: (() => {
          const entry = document.getElementById('entry');
          if (!entry) return null;
          const styles = getComputedStyle(entry);
          return styles.display !== 'none' && styles.visibility !== 'hidden';
        })(),
      };
    });
  } catch (error) {
    diagnostics = { evaluateError: errorMessage(error) };
  }
  return [
    `window.__baby debug API is MISSING after ${timeoutMs}ms — the app does not expose the required QA contract.`,
    `Diagnostics: ${JSON.stringify(diagnostics)}`,
    'Required contract: window.__baby = { ready:true, stage:"entry|reveal|wish|blow|finale", time, dpr,',
    '  metrics(), jump(stage), seek(seconds), start(), light(), blow(), replay(), errors: [] }',
    'Also required: ?qa=1, ?no3d=1, ?rm=1 URL params and the stable DOM hooks listed in qa/README.md.',
  ].join('\n');
}

/**
 * Wait for the debug API to exist AND report ready:true.
 * Presence has its own 15s deadline, then `ready` gets a further deadline.
 * @returns {Promise<{stage: string, time: number, dpr: number}>}
 */
export async function waitForBaby(page, { timeout = API_TIMEOUT_MS } = {}) {
  setPhase(`wait for window.__baby (${timeout}ms)`);
  try {
    await page.waitForFunction(() => Boolean(window.__baby), null, { timeout, polling: 100 });
  } catch {
    throw new Error(await describeMissingApi(page, timeout));
  }
  const remaining = Math.max(2000, timeout - 1000);
  try {
    await page.waitForFunction(() => window.__baby && window.__baby.ready === true, null, {
      timeout: remaining,
      polling: 100,
    });
  } catch {
    const state = await babyState(page).catch(() => null);
    throw new Error(
      `window.__baby exists but never reported ready:true within ${remaining}ms ` +
        `(state: ${JSON.stringify(state)}). The app must set ready=true after the first rendered frame.`,
    );
  }
  return page.evaluate(() => ({
    stage: window.__baby.stage,
    time: window.__baby.time,
    dpr: window.__baby.dpr,
    errors: Array.isArray(window.__baby.errors) ? window.__baby.errors.length : null,
  }));
}

/** Read a small serializable snapshot of the debug API (null if absent). */
export async function babyState(page) {
  return page.evaluate(() => {
    const api = window.__baby;
    if (!api) return null;
    const methods = {};
    for (const name of ['metrics', 'jump', 'seek', 'start', 'light', 'blow', 'replay', 'countdownState']) {
      methods[name] = typeof api[name];
    }
    return {
      ready: api.ready,
      stage: api.stage,
      time: api.time,
      dpr: api.dpr,
      errorCount: Array.isArray(api.errors) ? api.errors.length : null,
      methods,
    };
  });
}

/** Current `window.__baby.stage` (null when the API is absent). */
export async function getStage(page) {
  return page.evaluate(() => (window.__baby ? window.__baby.stage : null));
}

/** Throw a precise error when a debug API method is missing. */
export async function requireBabyMethod(page, method) {
  const state = await page
    .evaluate((name) => {
      const api = window.__baby;
      return { hasApi: Boolean(api), type: api ? typeof api[name] : 'n/a' };
    }, method)
    .catch(() => ({ hasApi: false, type: 'n/a' }));
  if (!state.hasApi) {
    throw new Error(
      `window.__baby is missing — cannot call ${method}(). The Lead must expose the debug API described in qa/README.md.`,
    );
  }
  if (state.type !== 'function') {
    throw new Error(
      `window.__baby.${method}() is missing (typeof = ${state.type}). The debug API must implement ${method}().`,
    );
  }
}

/** Wait for the stage to be one of `expected` (string or array of strings). */
export async function waitForStage(page, expected, { timeout = STAGE_TIMEOUT_MS } = {}) {
  const wanted = Array.isArray(expected) ? expected : [expected];
  setPhase(`wait for stage ${wanted.join('|')}`);
  try {
    await page.waitForFunction(
      (stages) => {
        const api = window.__baby;
        return Boolean(api) && stages.includes(api.stage);
      },
      wanted,
      { timeout, polling: 50 },
    );
    return getStage(page);
  } catch {
    const state = await babyState(page).catch(() => null);
    throw new Error(
      `stage did not become ${wanted.map((stage) => `"${stage}"`).join(' or ')} within ${timeout}ms ` +
        `(state: ${JSON.stringify(state)})`,
    );
  }
}

/**
 * Call `__baby.jump(stage)` and verify the show settled in that stage.
 * @returns {Promise<number>} elapsed milliseconds
 */
export async function jump(page, stage, { timeout = API_TIMEOUT_MS, verify = true } = {}) {
  if (!STAGES.includes(stage)) {
    throw new Error(`jump(): unknown stage "${stage}" (expected one of ${STAGES.join(' | ')})`);
  }
  await requireBabyMethod(page, 'jump');
  setPhase(`__baby.jump("${stage}")`);
  const started = Date.now();
  await withTimeout(page.evaluate((target) => window.__baby.jump(target), stage), timeout, `__baby.jump("${stage}")`);
  if (verify) {
    try {
      await waitForStage(page, stage, { timeout: Math.min(8000, timeout) });
    } catch {
      const actual = await getStage(page).catch(() => null);
      throw new Error(
        `__baby.jump("${stage}") resolved but window.__baby.stage = ${JSON.stringify(actual)}. ` +
          'jump() must settle the whole show into the requested stage.',
      );
    }
  }
  return Date.now() - started;
}

/**
 * Call `__baby.seek(seconds)` and wait for the frame it promises.
 * @returns {Promise<{elapsedMs: number, stage: string|null, time: number|null}>}
 */
export async function seek(page, seconds, { timeout = API_TIMEOUT_MS } = {}) {
  await requireBabyMethod(page, 'seek');
  setPhase(`__baby.seek(${seconds})`);
  const started = Date.now();
  await withTimeout(page.evaluate((value) => window.__baby.seek(value), seconds), timeout, `__baby.seek(${seconds})`);
  await waitForFrames(page, 1).catch(() => {});
  const state = await page.evaluate(() => ({
    stage: window.__baby.stage,
    time: window.__baby.time,
  }));
  return { elapsedMs: Date.now() - started, stage: state.stage, time: state.time };
}

/* ------------------------------------------------------------------ *
 * User interaction helpers (real clicks / keyboard)
 * ------------------------------------------------------------------ */

/** Is the first element matching `selector` visible? */
export async function isVisible(page, selector) {
  const locator = page.locator(selector).first();
  if ((await locator.count().catch(() => 0)) === 0) return false;
  return locator.isVisible().catch(() => false);
}

/** Wait until the first element matching `selector` is visible. */
export async function waitVisible(page, selector, { timeout = 15000 } = {}) {
  setPhase(`wait visible ${selector}`);
  const locator = page.locator(selector).first();
  try {
    await locator.waitFor({ state: 'visible', timeout });
    return locator;
  } catch (error) {
    throw new Error(
      `element ${selector} is not visible within ${timeout}ms ` +
        `(playwright: ${errorMessage(error)}; dom: ${await describeElement(page, selector)})`,
    );
  }
}

async function describeElement(page, selector) {
  try {
    return await page.evaluate((sel) => {
      const element = document.querySelector(sel);
      if (!element) return `${sel} not present in DOM`;
      const rect = element.getBoundingClientRect();
      const styles = getComputedStyle(element);
      const centerX = rect.left + rect.width / 2;
      const centerY = rect.top + rect.height / 2;
      const top = document.elementFromPoint(centerX, centerY);
      return JSON.stringify({
        rect: {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        },
        display: styles.display,
        visibility: styles.visibility,
        opacity: styles.opacity,
        pointerEvents: styles.pointerEvents,
        disabled: Boolean(element.disabled),
        topAtCenter: top ? top.id || top.className || top.tagName : null,
      });
    }, selector);
  } catch (error) {
    return `element diagnostics unavailable: ${errorMessage(error)}`;
  }
}

/**
 * Perform a REAL mouse click on a visible, enabled element (no force click).
 * Playwright auto-waits; the extra deadline and diagnostics keep failures readable.
 */
export async function clickButton(page, selector, { timeout = 15000 } = {}) {
  setPhase(`real click ${selector}`);
  const locator = await waitVisible(page, selector, { timeout });
  const enabled = await locator.isEnabled().catch(() => false);
  if (!enabled) throw new Error(`${selector} is disabled and cannot be clicked`);
  try {
    await locator.click({ timeout });
  } catch (error) {
    throw new Error(
      `real click on ${selector} failed: ${errorMessage(error)} (${await describeElement(page, selector)})`,
    );
  }
  await waitForFrames(page, 1).catch(() => {});
  return locator;
}

/* ------------------------------------------------------------------ *
 * In-page stage recorder (catches short-lived stages like `blow`)
 * ------------------------------------------------------------------ */

/** Record every stage transition in-page, once per frame. */
export async function installStageRecorder(page) {
  await page.evaluate(() => {
    if (window.__qaStageRecorder) return;
    window.__qaStages = [];
    const push = () => {
      const api = window.__baby;
      const stage = api && api.stage;
      if (!stage) return;
      if (window.__qaStages[window.__qaStages.length - 1] !== stage) window.__qaStages.push(stage);
    };
    push();
    const tick = () => {
      push();
      window.__qaStageRecorder = requestAnimationFrame(tick);
    };
    window.__qaStageRecorder = requestAnimationFrame(tick);
  });
}

/** @returns {Promise<string[]>} observed stage sequence (oldest first). */
export async function stageTimeline(page) {
  return page.evaluate(() => (Array.isArray(window.__qaStages) ? window.__qaStages.slice() : []));
}

/** Clear the recorded stage timeline before an action. */
export async function clearStageTimeline(page) {
  await page.evaluate(() => {
    window.__qaStages = [];
  });
}

/* ------------------------------------------------------------------ *
 * Rendering helpers
 * ------------------------------------------------------------------ */

/** Wait for `count` animation frames to have been rendered. */
export async function waitForFrames(page, count = 1) {
  await page.evaluate(
    (frames) =>
      new Promise((resolve) => {
        let seen = 0;
        const tick = () => {
          seen += 1;
          if (seen >= frames) resolve(true);
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
    Math.max(1, count),
  );
}

/** Wait (bounded) for web fonts to finish loading; returns false on timeout. */
export async function waitForFonts(page, { timeout = 10000 } = {}) {
  try {
    return await withTimeout(
      page.evaluate(() => document.fonts.ready.then(() => true)),
      timeout,
      'document.fonts.ready',
    );
  } catch {
    return false;
  }
}

/** Query the live WebGL context and renderer string for canvas#stage. */
export async function webglInfo(page) {
  return page
    .evaluate(() => {
      const canvas = document.querySelector('canvas#stage') || document.querySelector('canvas');
      if (!canvas) return { hasCanvas: false, hasContext: false };
      const webgl2 = canvas.getContext('webgl2');
      const gl = webgl2 || canvas.getContext('webgl');
      let renderer = null;
      let vendor = null;
      if (gl) {
        try {
          const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
          renderer = debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
          vendor = debugInfo ? gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        } catch {
          renderer = null;
        }
      }
      return {
        hasCanvas: true,
        webgl2: Boolean(webgl2),
        hasContext: Boolean(gl),
        renderer: renderer === null ? null : String(renderer),
        vendor: vendor === null ? null : String(vendor),
        drawingBufferWidth: gl ? gl.drawingBufferWidth : null,
        drawingBufferHeight: gl ? gl.drawingBufferHeight : null,
        cssWidth: canvas.clientWidth,
        cssHeight: canvas.clientHeight,
      };
    })
    .catch((error) => ({ hasCanvas: false, hasContext: false, error: errorMessage(error) }));
}

/* ------------------------------------------------------------------ *
 * Reporter / suite runner
 * ------------------------------------------------------------------ */

/** Short label used in console rows. */
function statusLabel(kind) {
  if (kind === 'pass') return clr.green(pad('PASS', 5));
  if (kind === 'fail') return clr.red(pad('FAIL', 5));
  if (kind === 'warn') return clr.yellow(pad('WARN', 5));
  return clr.cyan(pad('NOTE', 5));
}

/**
 * Tiny PASS/FAIL reporter: every check prints immediately and the final summary
 * is a compact table. `ok === false` rows make the process exit non-zero.
 */
export function createReporter(title) {
  const startedAt = Date.now();
  const rows = [];

  const printRow = (kind, label, detail = '') => {
    const suffix = detail ? clr.dim(` — ${oneLine(detail, 220)}`) : '';
    console.log(`  [${statusLabel(kind)}] ${label}${suffix}`);
  };

  const record = (label, ok, detail = '') => {
    rows.push({ label: String(label), ok: Boolean(ok), detail: String(detail ?? '') });
    printRow(ok ? 'pass' : 'fail', label, detail);
    return Boolean(ok);
  };

  const check = async (label, fn) => {
    try {
      const detail = await fn();
      return record(label, true, detail || '');
    } catch (error) {
      return record(label, false, errorMessage(error));
    }
  };

  const pass = (label, detail = '') => record(label, true, detail);
  const fail = (label, detail = '') => record(label, false, detail);
  const warn = (label, detail = '') => {
    rows.push({ label: String(label), ok: null, detail: String(detail ?? '') });
    printRow('warn', label, detail);
  };
  const note = (label, detail = '') => {
    rows.push({ label: String(label), ok: null, detail: String(detail ?? '') });
    printRow('note', label, detail);
  };

  const summary = () => {
    const failed = rows.filter((row) => row.ok === false);
    const warned = rows.filter((row) => row.ok === null);
    const passed = rows.filter((row) => row.ok === true);
    const labelWidth = Math.min(64, Math.max(5, ...rows.map((row) => row.label.length)));
    const detailWidth = Math.min(96, Math.max(20, ...rows.map((row) => oneLine(row.detail, 999).length)));
    const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);

    console.log(`\n${clr.bold(`${title} — PASS/FAIL SUMMARY`)}`);
    console.log(clr.dim(`${pad('RESULT', 7)}${pad('CHECK', labelWidth + 2)}DETAIL`));
    for (const row of rows) {
      const result = row.ok === true ? 'PASS' : row.ok === false ? 'FAIL' : 'WARN';
      const painted =
        row.ok === true ? clr.green(pad(result, 7)) : row.ok === false ? clr.red(pad(result, 7)) : clr.yellow(pad(result, 7));
      console.log(`${painted}${pad(row.label, labelWidth + 2)}${pad(oneLine(row.detail, detailWidth), detailWidth)}`);
    }
    const verdict = failed.length === 0 ? clr.green('PASS') : clr.red('FAIL');
    console.log(
      `\n${passed.length} passed · ${failed.length} failed · ${warned.length} warning(s) · ${rows.length} checks · ${seconds}s → ${verdict}\n`,
    );
    return failed.length === 0;
  };

  return {
    rows,
    record,
    check,
    pass,
    fail,
    warn,
    note,
    summary,
    failedCount: () => rows.filter((row) => row.ok === false).length,
  };
}

/**
 * Run a suite body with a watchdog, a reporter, a fatal-error guard, and a
 * guaranteed PASS/FAIL summary + process exit code.
 *
 * The body owns its normal browser lifecycle; as a safety net this runner also
 * closes any browser the process launched (registered by launchBrowser) so a
 * failed check or a thrown error can never leave a headless Chromium behind.
 */
export async function runSuite(title, body, { watchdogMs = DEFAULT_WATCHDOG_MS } = {}) {
  const reporter = createReporter(title);
  const stopWatchdog = installWatchdog(title, watchdogMs);
  console.log(clr.dim(`[qa] watchdog: ${Math.round(watchdogMs / 1000)}s (override with --timeout=<ms>)`));
  try {
    await body(reporter);
  } catch (error) {
    reporter.record('fatal: suite aborted unexpectedly', false, errorMessage(error));
    const stack = error && error.stack ? String(error.stack) : '';
    if (stack) console.error(clr.dim(stack.split('\n').slice(0, 8).join('\n')));
  } finally {
    stopWatchdog();
    await closeAllBrowsers();
  }
  const ok = reporter.summary();
  process.exitCode = ok ? 0 : 1;
  return ok;
}
