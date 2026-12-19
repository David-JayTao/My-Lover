/**
 * show.js — the whole film as a pure function of (phase, phase-time, aspect).
 *
 * Nothing here mutates the scene. main.js asks for a snapshot every frame and
 * every system applies it. Replay, seeking and screenshot freezing therefore
 * all produce exactly the same frame.
 *
 * Phases: entry → reveal → ready → lit → blow → finale
 */
import CONFIG from '../config.js';
import {
  clamp01,
  lerp,
  smoothstep,
  smootherstep,
  easeInOutSine,
  easeInOutCubic,
  easeOutCubic,
  easeOutBack,
  range,
  envelope,
} from './easing.js';

export const PHASES = ['entry', 'reveal', 'ready', 'lit', 'blow', 'finale'];
export const T = CONFIG.timing;
const CAM = CONFIG.camera;

/* ------------------------------------------------------------------ *
 * Camera
 * ------------------------------------------------------------------ */
const pose = (p) => ({ pos: [...p.pos], look: [...p.look] });

function fitPose(p, aspect) {
  // Tall screens: pull the lens back and lift it a little so the cake keeps
  // its headroom and the captions keep their floor.
  const portrait = clamp01((1.24 - aspect) / 0.78);
  const pull = lerp(1, CAM.portraitPull, portrait);
  const lift = portrait * CAM.portraitLift;
  const squeeze = 1 - portrait * 0.62; // horizontal offset shrinks on portrait
  return {
    pos: [p.pos[0] * squeeze, p.pos[1] + lift, p.pos[2] * pull],
    look: [p.look[0] * squeeze, p.look[1] + lift * 0.55, p.look[2]],
  };
}

function mixPose(a, b, k) {
  const e = smootherstep(k);
  return {
    pos: [lerp(a.pos[0], b.pos[0], e), lerp(a.pos[1], b.pos[1], e), lerp(a.pos[2], b.pos[2], e)],
    look: [lerp(a.look[0], b.look[0], e), lerp(a.look[1], b.look[1], e), lerp(a.look[2], b.look[2], e)],
  };
}

function cameraFor(phase, t, aspect) {
  const portrait = clamp01((1.24 - aspect) / 0.78);
  const entry = fitPose(pose(CAM.entry), aspect);
  const hero = fitPose(pose(CAM.hero), aspect);
  const finBase = fitPose(pose(CAM.finale), aspect);
  // Portrait: the finale letter sits under the cake, so lift the subject and
  // re-centre it. The blow move lands on this same pose, so the switch from
  // blow → finale is seamless on tall screens.
  const fin =
    portrait > 0.01
      ? {
          pos: [finBase.pos[0] * 0.45, finBase.pos[1], finBase.pos[2] * (1 + portrait * 0.06)],
          look: [finBase.look[0] * 0.45, finBase.look[1] - portrait * 1.45, finBase.look[2]],
        }
      : finBase;

  switch (phase) {
    case 'entry':
      return entry;
    case 'reveal': {
      // one long, unhurried dolly with a whisker of arc
      const k = easeInOutCubic(range(t, 0.0, 6.6));
      const p = mixPose(entry, hero, k);
      // a slow lateral drift so the dolly never feels like a zoom
      p.pos[0] += Math.sin(clamp01(t / 7.4) * Math.PI) * 0.16;
      p.pos[1] += Math.sin(clamp01(t / 7.4) * Math.PI) * 0.05;
      return p;
    }
    case 'ready':
      return hero;
    case 'lit': {
      const k = range(t, 0, T.light, easeInOutSine);
      return mixPose(hero, { pos: [hero.pos[0], hero.pos[1] + 0.05, hero.pos[2] - 0.24], look: [hero.look[0], hero.look[1] + 0.03, hero.look[2]] }, k * 0.8);
    }
    case 'blow': {
      const k = range(t, 0.15, T.blow, easeInOutSine);
      return mixPose(hero, fin, k);
    }
    default: {
      return fin;
    }
  }
}

/* ------------------------------------------------------------------ *
 * Flames
 * ------------------------------------------------------------------ */
function flamesFor(phase, t) {
  const n = CONFIG.cake.candles.length;
  const out = new Array(n).fill(0);
  if (phase === 'lit') {
    for (let i = 0; i < n; i++) {
      const start = 0.2 + i * 0.145;
      out[i] = smoothstep((t - start) / 0.38);
      // a little catch-and-flare as each wick takes
      out[i] *= 1 + Math.sin(clamp01((t - start) / 0.7) * Math.PI) * 0.25;
    }
  } else if (phase === 'blow') {
    for (let i = 0; i < n; i++) {
      const start = 0.04 + i * 0.05;
      out[i] = 1 - smoothstep((t - start) / 0.18);
    }
  } else if (phase === 'finale') {
    for (let i = 0; i < n; i++) out[i] = 0;
  }
  return out;
}

const mean = (a) => a.reduce((s, v) => s + v, 0) / Math.max(a.length, 1);

/* ------------------------------------------------------------------ *
 * Cake assembly
 * ------------------------------------------------------------------ */
function cakeFor(phase, t) {
  const hidden = {
    stand: 0,
    tier: [0, 0],
    trim: [0, 0],
    garnish: 0,
    ribbon: 0,
    candles: 0,
    yaw: 0,
  };
  if (phase === 'entry') return hidden;

  if (phase === 'reveal') {
    return {
      stand: range(t, 0.35, 1.55, easeOutCubic),
      tier: [
        range(t, 1.05, 2.45, easeOutBack),
        range(t, 2.05, 3.45, easeOutBack),
      ],
      trim: [range(t, 1.95, 2.95, easeOutCubic), range(t, 2.95, 3.85, easeOutCubic)],
      garnish: range(t, 3.35, 5.55, easeOutCubic),
      ribbon: range(t, 3.7, 4.8, easeOutCubic),
      candles: range(t, 4.75, 5.75, easeOutCubic),
      yaw: lerp(-0.1, 0, smootherstep(clamp01(t / 6.5))),
      revealT: t,
    };
  }

  // every later beat is fully built
  return {
    stand: 1,
    tier: [1, 1],
    trim: [1, 1],
    garnish: 1,
    ribbon: 1,
    candles: 1,
    yaw: 0,
    revealT: 99,
  };
}

/* ------------------------------------------------------------------ *
 * The snapshot
 * ------------------------------------------------------------------ */
export function sampleShow(phase, t, aspect = 16 / 9) {
  const time = Math.max(0, t);
  const isEntry = phase === 'entry';

  const flames = flamesFor(phase, time);
  const glow = mean(flames);

  // candlelight mood: warms and dims the room
  let dusk = 0;
  let finaleLight = 0;
  if (phase === 'lit') dusk = range(time, 0.02, 1.7, easeInOutSine);
  else if (phase === 'blow') {
    dusk = 1 - range(time, 0.55, 2.9, easeInOutSine);
    finaleLight = range(time, 1.35, 3.6, easeInOutSine);
  } else if (phase === 'finale') {
    finaleLight = 1;
  } else if (phase === 'ready') {
    dusk = 0;
  }

  const mist = phase === 'reveal' ? envelope(time, 0.2, 1.2, 2.4, 5.0) : 0;

  // celebration petals / sparkle
  const petals =
    phase === 'blow'
      ? range(time, 0.9, 2.6, easeOutCubic)
      : phase === 'finale'
      ? 1
      : 0;
  const fallClock =
    phase === 'blow'
      ? Math.max(0, time - 0.8)
      : phase === 'finale'
      ? Math.max(0, T.blow - 0.8 + time)
      : 0;

  const smokeClock = phase === 'blow' ? time : phase === 'finale' ? 99 : 99;

  const cta =
    phase === 'ready' || (phase === 'reveal' && time >= 6.5)
      ? 'light'
      : phase === 'lit' && time >= 1.95
      ? 'blow'
      : null;

  const finaleVisible = phase === 'finale' || (phase === 'blow' && time > 2.2);

  const ui = {
    entry: isEntry,
    chrome: !isEntry,
    brand: !isEntry && !finaleVisible,
    caption: phase === 'reveal' && time > 2.35 && time < 6.2 ? CONFIG.copy.stage.caption : '',
    wish: phase === 'lit' && time > 0.95,
    hint: phase === 'lit' && time > 1.75 ? CONFIG.copy.lit.hint : '',
    cta,
    finale: finaleVisible,
    replay: finaleVisible,
    canLight: phase === 'ready' || (phase === 'reveal' && time >= 6.5),
    canBlow: phase === 'lit' && time >= 1.9,
    canReplay: finaleVisible,
  };

  return {
    phase,
    t: time,
    camera: cameraFor(phase, time, aspect),
    cake: cakeFor(phase, time),
    flames,
    glow,
    mood: { dusk, finale: finaleLight },
    mist,
    petals,
    fallClock,
    smokeClock,
    ui,
  };
}

export { mixPose };
