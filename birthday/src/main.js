/**
 * main.js — the projectionist.
 *
 * Owns the renderer, the clock, input and the phase machine. Every visual
 * decision is read from sampleShow(phase, phaseTime, aspect); every system is
 * a pure applier of that snapshot. That is what makes seeking, freezing for a
 * screenshot, and replaying bit-for-bit identical.
 */
import {
  Scene,
  PerspectiveCamera,
  WebGLRenderer,
  SRGBColorSpace,
  PCFSoftShadowMap,
  Clock,
  Vector3,
} from 'three';

import CONFIG from './config.js';
import { sampleShow, T } from './core/show.js';
import { clamp, clamp01, damp } from './core/easing.js';
import { PostFX } from './core/postfx.js';
import { Stage } from './scene/stage.js';
import { Cake } from './scene/cake.js';
import { createCandles } from './scene/candles.js';
import { Petals } from './scene/petals.js';
import { Overlay } from './ui/overlay.js';
import { Sound } from './ui/audio.js';

/* ------------------------------------------------------------------ *
 * URL switches (QA & recording)
 * ------------------------------------------------------------------ */
const params = new URLSearchParams(location.search);
const qaMode = params.has('qa');
const noAdapt = qaMode || params.has('noadapt');
const showFps = params.has('fps') || params.has('debug');
const captureMode = params.has('capture') || qaMode;
const dprOverride = parseFloat(params.get('dpr') || '0') || 0;
const forceNo3d = params.has('no3d');
const forceReduced = params.has('rm');
const nowOverride = params.get('now');
// QA-only: run the film faster so a real-time interaction test stays short.
const timeScale = Math.max(0.25, Math.min(8, parseFloat(params.get('speed') || '1') || 1));

const STAGE_OF = {
  entry: 'entry',
  reveal: 'reveal',
  ready: 'reveal',
  lit: 'wish',
  blow: 'blow',
  finale: 'finale',
};

/* ------------------------------------------------------------------ *
 * State
 * ------------------------------------------------------------------ */
const state = {
  phase: 'entry',
  phaseT: 0,
  playing: false,
  frozen: false,
  worldTime: 0,
  ready: false,
  failed: false,
  booted: false,
  dpr: 1,
  qualityStep: 0,
  qualityScale: 1,
  replaying: false,
  dragYaw: 0,
  dragTarget: 0,
  pointerX: 0,
  pointerY: 0,
  pointerTX: 0,
  pointerTY: 0,
  dragging: false,
  dragLastX: 0,
  fps: 60,
  errors: [],
};

const canvas = document.getElementById('stage');
const overlay = new Overlay();
overlay.setLoading();
const sound = new Sound();
const curtain = document.getElementById('curtain');

if (nowOverride) overlay.setNowOverride(nowOverride);

let renderer = null;
let scene = null;
let camera = null;
let postfx = null;
let stage3d = null;
let cake = null;
let petals = null;

let reduced = forceReduced || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches || false;

const clock = new Clock();
let frameHandle = 0;
let frames = 0;
let fpsAcc = 0;
let slowSeconds = 0;
let fpsEl = null;
let lastMetrics = { calls: 0, triangles: 0 };

/* error capture for QA */
window.addEventListener('error', (e) => {
  state.errors.push(String(e.message || e.error || 'error'));
});
window.addEventListener('unhandledrejection', (e) => {
  state.errors.push(String(e.reason || 'unhandled rejection'));
});

/* ------------------------------------------------------------------ *
 * Boot
 * ------------------------------------------------------------------ */
// init() is invoked at the very bottom of this module: module-level bindings
// used during the first frame must already be initialised.

function init() {
  if (forceNo3d) {
    fallback('no3d requested');
    return;
  }

  try {
    renderer = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      stencil: false,
      depth: true,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: captureMode,
    });
  } catch (err) {
    fallback('WebGL creation failed');
    return;
  }

  if (!renderer.capabilities.isWebGL2) {
    fallback('WebGL2 unavailable');
    return;
  }

  renderer.setClearColor(0xfdf6ec, 1);
  renderer.outputColorSpace = SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = PCFSoftShadowMap;
  renderer.info.autoReset = false;

  scene = new Scene();
  camera = new PerspectiveCamera(CONFIG.camera.fov, window.innerWidth / window.innerHeight, CONFIG.camera.near, CONFIG.camera.far);

  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    cancelAnimationFrame(frameHandle);
    fallback('WebGL context lost');
  });

  try {
    stage3d = new Stage(scene, renderer, CONFIG);
    cake = new Cake(renderer, CONFIG, createCandles);
    scene.add(cake.root);
    petals = new Petals(scene, { reduced });
    postfx = new PostFX(renderer, scene, camera, CONFIG);
  } catch (err) {
    console.error('[birthday] scene build failed', err);
    fallback('scene build failed');
    return;
  }

  applySize();
  applyReducedReducedMotion();
  bindInput();
  exposeDebug();

  // first frame, before fonts, so the room is never blank
  renderFrame(0, 0.016);
  state.booted = true;
  clock.getDelta();
  frameHandle = requestAnimationFrame(frame);

  if (showFps) makeFpsMeter();

  waitForFonts().then(() => {
    state.ready = true;
    overlay.setReady();
    overlay.setSoundState(false);
    overlay.setFullscreenState(Boolean(document.fullscreenElement));
    if (params.has('auto')) setTimeout(() => startShow(), 260);
  });
}

async function waitForFonts() {
  const timeout = new Promise((r) => setTimeout(r, 2600));
  try {
    await Promise.race([document.fonts.ready, timeout]);
  } catch {
    /* fonts are allowed to fail; the fallbacks are decent */
  }
}

function fallback(reason) {
  if (state.failed) return;
  state.failed = true;
  state.ready = false;
  cancelAnimationFrame(frameHandle);
  try {
    overlay.showFallback();
  } catch {
    /* nothing left to do */
  }
  overlay.announce('当前浏览器无法显示 3D 场景，已为你打开一张生日卡片。');
  if (reason) console.warn('[birthday] falling back:', reason);
}

function makeFpsMeter() {
  fpsEl = document.createElement('div');
  fpsEl.style.cssText =
    'position:fixed;left:12px;top:8px;z-index:99;font:11px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#8a6f5c;opacity:.75;pointer-events:none;letter-spacing:.06em';
  document.body.appendChild(fpsEl);
}

/* ------------------------------------------------------------------ *
 * Sizing & quality
 * ------------------------------------------------------------------ */
function computeDpr() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const max = CONFIG.quality.maxDPR * state.qualityScale;
  let d = Math.min(dprOverride || window.devicePixelRatio || 1, max);
  const budget = CONFIG.quality.pixelBudget * state.qualityScale;
  if (w * h * d * d > budget) d = Math.sqrt(budget / Math.max(w * h, 1));
  return Math.max(0.7, d);
}

function applySize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  state.dpr = computeDpr();
  renderer.setPixelRatio(state.dpr);
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  postfx?.setSize(w, h, state.dpr);
  stage3d?.setSize(w, h);
}

window.addEventListener('resize', () => {
  if (state.booted) applySize();
});

function monitor(realDt) {
  frames++;
  fpsAcc += realDt;
  if (fpsAcc < 0.5) return;
  const fps = frames / fpsAcc;
  state.fps = fps;
  frames = 0;
  fpsAcc = 0;

  if (fpsEl) {
    fpsEl.textContent = `${fps.toFixed(0)} FPS · dpr ${state.dpr.toFixed(2)} · q${state.qualityStep} · ${state.phase} ${state.phaseT.toFixed(1)}s`;
  }

  if (noAdapt || state.frozen) return;
  if (fps < 46) slowSeconds++;
  else slowSeconds = 0;
  if (slowSeconds >= 3 && state.qualityStep < 2) {
    slowSeconds = 0;
    state.qualityStep++;
    state.qualityScale = state.qualityStep === 1 ? 0.82 : 0.64;
    applySize();
  }
}

/* ------------------------------------------------------------------ *
 * Input
 * ------------------------------------------------------------------ */
function bindInput() {
  overlay.callbacks.onStart = startShow;
  overlay.callbacks.onPrimary = (mode) => (mode === 'light' ? lightCandles() : blowCandles());
  overlay.callbacks.onReplay = replayShow;
  overlay.callbacks.onSoundToggle = toggleSound;
  overlay.callbacks.onFullscreen = toggleFullscreen;

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    state.dragging = true;
    state.dragLastX = e.clientX;
    canvas.classList.add('is-dragging');
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!state.dragging) return;
    const dx = e.clientX - state.dragLastX;
    state.dragLastX = e.clientX;
    state.dragTarget = clamp(state.dragTarget + dx * 0.0035, -CONFIG.camera.dragLimit, CONFIG.camera.dragLimit);
  });
  const stopDrag = () => {
    state.dragging = false;
    canvas.classList.remove('is-dragging');
  };
  window.addEventListener('pointerup', stopDrag);
  window.addEventListener('pointercancel', stopDrag);

  window.addEventListener('pointermove', (e) => {
    state.pointerTX = (e.clientX / window.innerWidth) * 2 - 1;
    state.pointerTY = (e.clientY / window.innerHeight) * 2 - 1;
  });
  window.addEventListener('pointerleave', () => {
    state.pointerTX = 0;
    state.pointerTY = 0;
  });

  window.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName || '';
    const onControl = tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'TEXTAREA';
    if ((e.key === 'Enter' || e.key === ' ') && state.phase === 'entry' && state.ready && !onControl) {
      e.preventDefault();
      startShow();
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 'f') toggleFullscreen();
    else if (k === 's') toggleSound();
    else if (k === 'r' && (state.phase === 'finale' || state.phase === 'blow')) replayShow();
  });

  document.addEventListener('fullscreenchange', () => {
    overlay.setFullscreenState(Boolean(document.fullscreenElement));
  });

  window.matchMedia?.('(prefers-reduced-motion: reduce)')?.addEventListener?.('change', (e) => {
    reduced = forceReduced || e.matches;
    if (petals) petals.reduced = reduced;
    applyReducedReducedMotion();
  });

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) clock.getDelta();
  });
}

function applyReducedReducedMotion() {
  document.documentElement.classList.toggle('is-reduced', reduced);
}

/* ------------------------------------------------------------------ *
 * Phase machine
 * ------------------------------------------------------------------ */
function startShow() {
  if (!state.ready || state.failed || state.phase !== 'entry') return;
  overlay.begin();
  state.phase = 'reveal';
  state.phaseT = 0;
  state.playing = true;
  state.frozen = false;
  state.dragTarget = 0;
  state.dragYaw = 0;
  if (sound.enabled) sound.begin();
  overlay.announce(CONFIG.copy.stage.caption || '');
}

function lightCandles() {
  if (state.failed || state.phase !== 'ready') return;
  state.phase = 'lit';
  state.phaseT = 0;
  state.playing = true;
  state.frozen = false;
  overlay.hidePrimary();
  if (sound.enabled) sound.candlesLit();
}

function blowCandles() {
  if (state.failed || state.phase !== 'lit' || state.phaseT < 1.9) return;
  state.phase = 'blow';
  state.phaseT = 0;
  state.playing = true;
  state.frozen = false;
  overlay.hidePrimary();
  if (sound.enabled) sound.blow();
}

function replayShow() {
  if (state.failed || state.replaying) return;
  state.replaying = true;
  curtain?.classList.add('is-on');
  if (sound.enabled) sound.replay();
  setTimeout(() => {
    state.phase = 'entry';
    state.phaseT = 0;
    state.playing = false;
    state.frozen = false;
    state.dragTarget = 0;
    state.dragYaw = 0;
    overlay.resetEntry();
    curtain?.classList.remove('is-on');
    setTimeout(() => {
      state.replaying = false;
    }, 900);
  }, 760);
}

async function toggleSound() {
  const next = !sound.enabled;
  const ok = await sound.setEnabled(next);
  overlay.setSoundState(ok);
}

async function toggleFullscreen() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen();
    else await document.documentElement.requestFullscreen?.();
  } catch {
    /* browsers may decline */
  }
}

/* ------------------------------------------------------------------ *
 * Camera
 * ------------------------------------------------------------------ */
const _look = new Vector3();

function applyCamera(show) {
  const cam = show.camera;

  // Portrait screens: widen the lens instead of pulling the camera back —
  // the studio cove is finite and the lens must stay inside it.
  const portrait = clamp01((1.24 - camera.aspect) / 0.78);
  const fov = CONFIG.camera.fov + (CONFIG.camera.portraitFov - CONFIG.camera.fov) * portrait;
  if (Math.abs(camera.fov - fov) > 0.01) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  const drift = reduced ? 0 : CONFIG.camera.drift;
  const par = reduced ? 0 : CONFIG.camera.parallax;

  state.pointerX = damp(state.pointerX, state.pointerTX, 3.4, 1 / 60);
  state.pointerY = damp(state.pointerY, state.pointerTY, 3.4, 1 / 60);
  const t = state.worldTime;

  const x =
    cam.pos[0] +
    Math.sin(t * 0.17) * drift +
    Math.sin(t * 0.067 + 1.7) * drift * 0.6 +
    state.pointerX * par;
  const y =
    cam.pos[1] +
    Math.sin(t * 0.131 + 0.6) * drift * 0.7 +
    Math.sin(t * 0.049) * drift * 0.3 -
    state.pointerY * par * 0.5;
  const z = cam.pos[2] + Math.sin(t * 0.103 + 2.2) * drift * 0.5;

  camera.position.set(x, y, z);
  _look.set(
    cam.look[0] + Math.sin(t * 0.089 + 0.4) * drift * 0.7 + state.pointerX * par * 0.25,
    cam.look[1] + Math.sin(t * 0.117 + 2.9) * drift * 0.5 - state.pointerY * par * 0.12,
    cam.look[2]
  );
  camera.lookAt(_look);
}

/* ------------------------------------------------------------------ *
 * Frame
 * ------------------------------------------------------------------ */
function frame() {
  frameHandle = requestAnimationFrame(frame);
  if (!state.booted || state.failed) return;

  const realDt = Math.min(clock.getDelta(), 0.2);
  const dt = Math.min(realDt, 0.05);

  if (!state.frozen) {
    // worldTime (breathing, shaders) stays smooth; the film's own clock uses the
    // real elapsed time so a slow machine plays at the right tempo.
    state.worldTime += dt;
    if (state.playing) state.phaseT += realDt * timeScale;
  }

  // hand-offs
  if (!state.frozen && state.phase === 'reveal' && state.phaseT >= T.reveal) {
    state.phase = 'ready';
    state.phaseT = 0;
    state.playing = false;
  }
  if (!state.frozen && state.phase === 'blow' && state.phaseT >= T.blow) {
    state.phase = 'finale';
    state.phaseT = 0;
    state.playing = false;
    if (sound.enabled) sound.finale();
  }

  renderFrame(dt, realDt);
  monitor(realDt);
}

function renderFrame(dt) {
  const show = sampleShow(state.phase, state.phaseT, camera.aspect);

  overlay.sync(show);
  applyCamera(show);

  state.dragYaw = damp(state.dragYaw, state.dragTarget, state.dragging ? 12 : 6, Math.max(dt, 1 / 240));
  cake.setUserYaw(state.dragYaw);
  cake.update(show, state.worldTime, reduced, camera);
  stage3d.update(show, state.worldTime, reduced);
  petals.update(show, state.worldTime, camera);
  postfx.update(state.worldTime, show);

  renderer.info.reset();
  postfx.render();
  lastMetrics = { calls: renderer.info.render.calls, triangles: renderer.info.render.triangles };
}

/* ------------------------------------------------------------------ *
 * QA / debugging hooks — the contract the Playwright suite relies on
 * ------------------------------------------------------------------ */
function exposeDebug() {
  const waitFrames = (n = 3) =>
    new Promise((resolve) => {
      let left = n;
      const tick = () => {
        if (left-- <= 0) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

  const setPhase = (phase, t = 0, frozen = true) => {
    if (!state.booted) return false;
    if (!(phase in STAGE_OF)) return false;
    state.phase = phase;
    state.phaseT = t;
    state.playing = !frozen;
    state.frozen = frozen;
    state.dragTarget = 0;
    state.dragYaw = 0;
    overlay.hidePrimary();
    if (phase === 'entry') {
      overlay.resetEntry();
    } else {
      overlay.begin(true);
    }
    renderFrame(1 / 60);
    return true;
  };

  window.__baby = {
    get ready() {
      return state.ready;
    },
    get stage() {
      return STAGE_OF[state.phase];
    },
    get phase() {
      return state.phase;
    },
    get time() {
      return state.phaseT;
    },
    get dpr() {
      return state.dpr;
    },
    get frozen() {
      return state.frozen;
    },
    errors: state.errors,
    config: CONFIG,
    countdownState() {
      return overlay.countdownState();
    },
    metrics() {
      return {
        fps: Number(state.fps.toFixed(1)),
        dpr: state.dpr,
        draws: lastMetrics.calls,
        triangles: lastMetrics.triangles,
        webgl2: renderer.capabilities.isWebGL2,
        gpuTier: renderer.capabilities.maxTextureSize,
        errors: state.errors.length,
      };
    },
    async jump(stageName) {
      const map = {
        entry: ['entry', 0],
        reveal: ['ready', 0],
        ready: ['ready', 0],
        wish: ['lit', 2.6],
        lit: ['lit', 2.6],
        blow: ['blow', T.blow],
        finale: ['finale', 0],
      };
      const hit = map[stageName];
      if (!hit) throw new Error(`unknown stage: ${stageName}`);
      document.documentElement.classList.add('is-qa');
      setPhase(hit[0], hit[1], true);
      await waitFrames(4);
      return window.__baby.stage;
    },
    async seek(seconds) {
      document.documentElement.classList.add('is-qa');
      if (state.phase === 'entry') {
        overlay.begin(true);
        state.phase = 'reveal';
      }
      state.phase = 'reveal';
      state.phaseT = Math.max(0, seconds);
      state.frozen = true;
      state.playing = false;
      renderFrame(1 / 60);
      await waitFrames(2);
      return state.phaseT;
    },
    async start() {
      startShow();
      const deadline = performance.now() + 12000;
      while (performance.now() < deadline) {
        if (state.phase === 'ready') break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return state.phase;
    },
    async light() {
      lightCandles();
      await new Promise((r) => setTimeout(r, 320));
      return state.phase;
    },
    async blow() {
      blowCandles();
      const deadline = performance.now() + 9000;
      while (performance.now() < deadline) {
        if (state.phase === 'finale') break;
        await new Promise((r) => requestAnimationFrame(r));
      }
      return state.phase;
    },
    async replay() {
      replayShow();
      await new Promise((r) => setTimeout(r, 2600));
      return state.phase;
    },
    freeze(phase, t) {
      document.documentElement.classList.add('is-qa');
      return setPhase(phase, t, true);
    },
    resume() {
      state.frozen = false;
      state.playing = true;
    },
    state() {
      const show = sampleShow(state.phase, state.phaseT, camera.aspect);
      return {
        phase: state.phase,
        stage: STAGE_OF[state.phase],
        t: state.phaseT,
        ui: show.ui,
        flames: show.flames,
        camera: show.camera,
        size: { w: window.innerWidth, h: window.innerHeight, dpr: state.dpr },
      };
    },
    capture() {
      return canvas.toDataURL('image/png');
    },
    gpu() {
      const gl = renderer.getContext();
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown';
    },
    rendererInfo() {
      return { calls: lastMetrics.calls, triangles: lastMetrics.triangles, dpr: state.dpr };
    },
    toggleSound,
    toggleFullscreen,
    overlay,
  };
}

init();

