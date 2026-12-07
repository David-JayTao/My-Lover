export const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, k) => a + (b - a) * k;
export const linear = (k) => k;

export const smoothstep = (x) => {
  const k = clamp01(x);
  return k * k * (3 - 2 * k);
};

export const smootherstep = (x) => {
  const k = clamp01(x);
  return k * k * k * (k * (k * 6 - 15) + 10);
};

export const easeInOutSine = (k) => 0.5 - 0.5 * Math.cos(Math.PI * clamp01(k));
export const easeOutSine = (k) => Math.sin((Math.PI / 2) * clamp01(k));
export const easeOutQuad = (k) => 1 - (1 - k) * (1 - k);
export const easeOutCubic = (k) => 1 - Math.pow(1 - clamp01(k), 3);
export const easeInOutCubic = (k) =>
  k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
export const easeOutQuint = (k) => 1 - Math.pow(1 - clamp01(k), 5);
export const easeInQuad = (k) => k * k;

export const easeOutBack = (k, overshoot = 1.18) => {
  const c = clamp01(k);
  const c3 = c - 1;
  return 1 + (overshoot + 1) * c3 * c3 * c3 + overshoot * c3 * c3;
};

export const easeOutBounce = (k) => {
  const x = clamp01(k);
  const n1 = 7.5625;
  const d1 = 2.75;
  if (x < 1 / d1) return n1 * x * x;
  if (x < 2 / d1) {
    const y = x - 1.5 / d1;
    return n1 * y * y + 0.75;
  }
  if (x < 2.5 / d1) {
    const y = x - 2.25 / d1;
    return n1 * y * y + 0.9375;
  }
  const y = x - 2.625 / d1;
  return n1 * y * y + 0.984375;
};

/** Normalised progress of t through [a,b], clamped. */
export const range = (t, a, b, ease = linear) => ease(clamp01((t - a) / Math.max(b - a, 1e-6)));

/** 0 → 1 over [inA,inB], 1 → 0 over [outA,outB]. */
export const envelope = (t, inA, inB, outA, outB) =>
  Math.min(range(t, inA, inB), 1 - range(t, outA, outB));

/** Attack / decay impulse used for gentle flare-ups. */
export function impulse(k, attack = 0.16) {
  const x = clamp01(k);
  if (x <= 0 || x >= 1) return 0;
  if (x < attack) {
    const a = x / attack;
    return a * a * (3 - 2 * a);
  }
  const d = (x - attack) / (1 - attack);
  return Math.pow(1 - d, 2.1);
}

/** Frame-rate independent exponential smoothing. */
export function damp(current, target, lambda, dt) {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function smoothDamp(current, target, rate, dt) {
  return current + (target - current) * clamp01(1 - Math.exp(-rate * dt));
}
