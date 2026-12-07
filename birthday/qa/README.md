# QA suite — birthday-for-baby

Production-grade Playwright checks for the cinematic Three.js birthday site.
Everything lives in `qa/`, is ESM (`.mjs`), is cross-platform (no absolute paths), and
**never starts a server** — the Lead owns the servers.

```
qa/
  lib/harness.mjs   shared helpers: chromium launch, contexts, collectors, waits, shots, reporter, CLI
  lib/png.mjs       dependency-free PNG decoder + frame stats (blank/black detection)
  visual.mjs        deterministic screenshot matrix (every visual iteration round)
  flow.mjs          real-click end-to-end flow + countdown date logic
  prod-check.mjs    production-build acceptance (console/network/canvas/fonts/layout/fallbacks)
  perf.mjs          FPS / DPR / draw-call sampling with soft budgets
  shots/<runid>/    PNG output, one directory per run
  README.md         this file
```

## Prerequisites

| Requirement | Notes |
| --- | --- |
| Node ≥ 20 (tested on 26) | scripts use top-level `await` in ESM |
| `playwright` ^1.62 devDependency | installed in the project; **Chromium is already downloaded — never run `npx playwright install`** |
| A local server | `npm run dev` → `http://127.0.0.1:5175` (dev), `npm run build && npm run preview` → `http://127.0.0.1:4175` (prod) |

The QA scripts do not launch Vite. Start the server you need first, then run the scripts.

## Commands

```bash
npm run qa:flow      # node qa/flow.mjs      → dev server on 5175
npm run qa:visual    # node qa/visual.mjs    → dev server on 5175
npm run qa:prod      # node qa/prod-check.mjs→ preview server on 4175
npm run qa:perf      # node qa/perf.mjs      → dev server on 5175
npm run qa           # flow + visual (quick story/visual gate)
```

All scripts accept `--url=<base>` to point at any server/build, `--headed` for debugging, and
`--timeout=<ms>` to override the hard watchdog (default 90 s — raise it on slow software
rendering, e.g. `--timeout=180000`). `visual.mjs` also accepts `--filter=<substr>`; `perf.mjs`
accepts `--soft`.

```bash
node qa/visual.mjs --url=http://127.0.0.1:5175
node qa/visual.mjs --filter=mobile          # only mobile shots
node qa/visual.mjs --filter=reveal          # every reveal shot incl. motion samples
node qa/prod-check.mjs --url=http://127.0.0.1:4175
```

Safety: every script installs a 90 s watchdog and the harness closes every Chromium instance it
launched on abort, thrown error, `SIGINT`/`SIGTERM`. A hung page can never leave the browser
process behind. One Chromium instance is reused per script.

Exit codes: `0` = all checks pass, `1` = at least one check failed, `2` = usage error or watchdog abort.

## What each script asserts

### `qa/visual.mjs` — screenshot matrix

Uses `page.evaluate(() => __baby.jump(stage))`, so every frame is the app's own resting
state instead of "wait N seconds and hope". One Chromium instance, one context per viewport.

| Viewport | States |
| --- | --- |
| desktop 1440×900 | entry, reveal, wish, blow, finale |
| wide 1920×1080 | reveal, finale |
| mobile 390×844 @DPR3 (isMobile, hasTouch) | entry, reveal, wish, blow, finale |
| desktop motion set | reveal with `seek()` at +0.6s / +1.6s / +2.6s from the reveal resting time |

Also asserts each PNG is not blank / not black, and fails if the page throws an uncaught error.
Prints a compact table of files + byte sizes and the run directory. Exit non-zero if the app
never boots or any capture fails.

### `qa/flow.mjs` — end-to-end with real input

1. Boot: `window.__baby.ready`, resting stage `entry`.
2. DOM contract: `#app`, `canvas#stage`, `#entry`, `#entryStart`, `#countdown`, `#caption`,
   `#lightBtn`, `#blowBtn`, `#replayBtn`, `#soundBtn`, `#fallback` exist and the five
   interactive hooks are native `<button>` elements.
3. Countdown DOM sanity: `#countdown` has four numeric `[data-unit]` values, none negative,
   hours < 24, minutes/seconds < 60.
4. Real mouse flow: click `#entryStart` → `reveal`; click `#lightBtn` → `wish`;
   click `#blowBtn` → observe `blow` then `finale` (an in-page stage recorder catches the
   short-lived `blow` beat); click `#replayBtn` → `entry`; click `#entryStart` again → `reveal`.
5. Keyboard activation: focus `#entryStart`, press `Enter` → `reveal`.
6. Countdown date logic for before / on / after **2026-12-20** (Asia/Shanghai):
   - **Primary:** the app's own frozen clock via three page loads
     `?qa=1&now=2026-12-10T12:00:00` / `2026-12-20T09:00:00` / `2026-12-25T12:00:00`,
     asserting `#countdown[data-state]` is `before` / `today` / `past`, that no unit text
     contains a minus sign, and the arithmetic is sane (before: 9–10 days; today: `days === 0`;
     past: clamped to zero).
   - **Fallback 1:** a frozen clock injected with `page.addInitScript()` overriding
     `Date.now()` / `new Date()` (only used when `?now=` is not honoured).
   - **Fallback 2:** `window.__baby.countdownState()`, then real-clock arithmetic.
   - Fallback usage is reported as a `NOTE`, never silently.
7. CTA gating: `#lightBtn` / `#blowBtn` must not be actionable at `entry`, `#lightBtn` must be
   visible + enabled + hit-testable (`elementFromPoint`) at `reveal`, and `#blowBtn` likewise
   at `wish`.

### `qa/prod-check.mjs` — production acceptance (run against `vite preview`)

- server reachable · `window.__baby` ready
- **zero** `console.error`, **zero** uncaught page errors, **zero** entries in `__baby.errors`
- **zero** `requestfailed`, **zero** 4xx/5xx responses
- `canvas#stage` present, connected, `drawingBufferWidth > 0`, non-zero CSS size
- live WebGL context (2 or 1) and `metrics().draws > 0`
- every font family actually used by visible text passes `document.fonts.check()` and
  `document.fonts.status === 'loaded'` (at least one `@font-face` registered)
- `#entryStart` is visible, enabled and hit-testable via `elementFromPoint` at 1440×900
- `#fallback` hidden on the WebGL path; **visible** with `?no3d=1`
- `?rm=1` still renders a real frame: not blank (σ / distinct colors) and not black (max luma)
- mobile 390×844: `documentElement.scrollWidth <= innerWidth + 1`

### `qa/perf.mjs` — frame rate & DPR

From the settled `reveal` state, samples `__baby.metrics()` every 250 ms for 10 s on
desktop 1440×900 and 6 s on mobile 390×844 @DPR3. Prints avg / min / p1 / p5 fps, dpr,
draws, triangles, webgl2, gpuTier.

| Budget | Value |
| --- | --- |
| desktop avg fps | ≥ 50 |
| desktop p1 fps (worst 1%) | ≥ 30 |
| mobile avg fps | ≥ 40 |
| internal dpr (`__baby.dpr` / `metrics().dpr`) | ≤ 2 on desktop **and** mobile DPR3 |

FPS budgets are asserted by default; `--soft` turns misses into `WARN` rows (useful on
headless/software renderers). **DPR clamping is always a hard check.**

All perf numbers are **machine-dependent**: headless Chromium may render through SwiftShader
(software, roughly 10 fps here), so the fps budgets are informational on such machines. The
script always prints the detected renderer and a caveat line; it never asserts fps in
`visual.mjs`.

## Output locations

- Screenshots: `qa/shots/<runid>/*.png` (e.g. `qa/shots/visual-20261207-174512/`).
  `visual.mjs` prints the run id and a table with file + byte size; `prod-check.mjs` saves
  `prod-entry.png`, `prod-mobile.png`, `prod-no3d.png`, `prod-rm.png` as evidence.
- Nothing else is written outside `qa/shots/`.

## Reading failures

Every failure prints `[FAIL] <check> — <reason>` and is repeated in the final
`PASS/FAIL SUMMARY` table; the process exits non-zero. Typical reasons:

- **`window.__baby debug API is MISSING after 15000ms`** — the app does not expose the QA
  contract yet. The message includes page diagnostics (URL, canvas presence, fallback
  visibility). Fix the app or point `--url` at the right server.
- **`stage did not become "reveal"`** — the action did not advance the show; the message
  includes the current debug-API state.
- **`element #lightBtn is not visible`** — the button is hidden/covered at that stage, or
  the wrong stage is active.
- **`GET ... returned HTTP 4xx/5xx`** — you are pointing at a server that is not serving
  this build (dev server for `qa:prod` is the most common mistake).
- **`real click on ... failed`** — something (curtain/overlay) intercepts pointer events at
  the element's centre; the diagnostic includes `elementFromPoint`.
- **`frame looks BLANK` / `(nearly) BLACK`** — the scene did not render, or a fallback/black
  overlay covers the canvas.
- **`reported dpr=3 exceeds the clamp of 2`** — the renderer must clamp devicePixelRatio
  internally (mobile DPR3 context is intentional; reported render dpr must be ≤ 2).
- **`font families not loaded`** — `public/fonts/fonts.css` or a `.woff2` is missing/404.

A `[watchdog]` line means the run exceeded its hard deadline (default 90 s), Chromium was
closed, and the process aborted with exit code 2. This is a harness safety net, not a normal
failure — re-run with a larger `--timeout=<ms>` if the machine was merely slow.

## App contract the Lead must satisfy

URL params: `?qa=1` (audio forced off, no smooth-scroll/watchdogs, deterministic timings),
`?no3d=1` (force WebGL fallback UI), `?rm=1` (emulate reduced motion), `?now=<local ISO>`
(freeze the countdown clock, used for before/on/after date logic), `?dpr=<n>` (override
internal DPR), `?fps=1` (FPS HUD; QA does not rely on it).

`window.__baby` once the app boots:

```js
window.__baby = {
  ready: true,                 // true after the FIRST rendered frame
  stage: 'entry',              // 'entry' | 'reveal' | 'wish' | 'blow' | 'finale'
  phase: 'entry',              // optional internal phase (entry/reveal/ready/lit/blow/finale)
  time: 0,                     // master timeline seconds
  dpr: 1.75,                   // internal render dpr, MUST be <= 2
  metrics(): { fps, dpr, draws, triangles, webgl2, gpuTier }, // fps = rolling ~1s avg
  jump(stage): Promise<void>,  // settle whole show into that stage's resting state, resolve after >= 2 rendered frames
  seek(seconds): Promise<void>,// set master timeline position, resolve after a render
  start(): Promise<void>,      // same as clicking #entryStart; resolves when reveal settled-ish
  light(): Promise<void>,      // same as clicking #lightBtn
  blow(): Promise<void>,       // same as clicking #blowBtn
  replay(): Promise<void>,     // reset to entry and replay
  errors: [],                  // uncaught errors / console.error strings collected by the app
  // optional extras the QA suite can use: countdownState(), state(), freeze(), resume(), capture(), gpu(), rendererInfo()
};
```

Stable DOM hooks: `#app`, `canvas#stage`, `#entry`, `#entryStart`, `#countdown` (with
`[data-unit="days|hours|minutes|seconds"]` number elements and a `data-state` attribute of
`before` / `today` / `past`), `#caption`, `#lightBtn`, `#blowBtn`, `#replayBtn`, `#soundBtn`,
`#fallback` (visible only when WebGL is unavailable).
Buttons must be real `<button>` elements and keyboard-activatable (`Enter` on a focused button).
CTA gating: `#lightBtn` becomes actionable at `reveal`, `#blowBtn` at `wish` (not before).

`jump(stage)` must settle into the resting pose for that stage (e.g. `entry→entry@0`,
`reveal→ready@0`, `wish→lit@2.6`, `blow→blow@settled`, `finale→finale@0`) and should add a
deterministic mode class (e.g. `html.is-qa`) so CSS transitions resolve instantly; the QA
harness still allows ~350 ms for the engine to settle after `jump()`/`seek()`.

Countdown target: **2026-12-20** in `Asia/Shanghai`; the widget must clamp to zero at/after
the target (never negative) and show zeros (or a same-day countdown) on the day.

## Notes / limitations

- Page-level `pageerror` events are treated as failures in `flow.mjs`; `console.error` is
  reported there as a WARN, while `prod-check.mjs` requires zero console errors.
- If Vite HMR reloads the page in the middle of a run (i.e. the app is being edited), locators
  can be detached and checks flake. Run this suite against a frozen app.
- Headless Chromium may fall back to SwiftShader (software rendering); the harness prefers
  the default GPU and only adds `--use-gl=angle --use-angle=swiftshader` if WebGL is missing.
  Software rendering makes the perf budgets unrepresentative — the script warns when it
  detects a software renderer.
- The countdown fake clock only freezes `Date`; if the app derives countdown values from
  `performance.now()` the fake-clock tests may fall back to the `countdownState()` or
  real-clock arithmetic strategies (reported in the output).
- `qa/shots/` grows over runs; old run directories can be deleted freely.
