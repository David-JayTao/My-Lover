/**
 * textures.js — every surface in this scene is drawn, not downloaded.
 *
 * All maps are generated once into small canvases (256–768px) and cached.
 * Colour maps are tagged sRGB; normal / roughness / alpha maps are tagged as
 * linear data so three.js never gamma-corrects them.
 */
import {
  CanvasTexture,
  SRGBColorSpace,
  NoColorSpace,
  RepeatWrapping,
  LinearFilter,
  LinearMipmapLinearFilter,
} from 'three';

const cache = new Map();

/* ------------------------------------------------------------------ *
 * Deterministic value noise
 * ------------------------------------------------------------------ */
function hash2(ix, iy, seed) {
  let h = ix * 374761393 + iy * 668265263 + seed * 1442695040888963407;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

const fade = (t) => t * t * (3 - 2 * t);

export function valueNoise(x, y, seed = 1) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = fade(x - ix);
  const fy = fade(y - iy);
  const a = hash2(ix, iy, seed);
  const b = hash2(ix + 1, iy, seed);
  const c = hash2(ix, iy + 1, seed);
  const d = hash2(ix + 1, iy + 1, seed);
  const top = a + (b - a) * fx;
  const bot = c + (d - c) * fx;
  return top + (bot - top) * fy;
}

export function fbm(x, y, octaves = 4, seed = 1, gain = 0.5, lac = 2.03) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += amp * valueNoise(x, y, seed + o * 31);
    norm += amp;
    x *= lac;
    y *= lac;
    amp *= gain;
  }
  return sum / norm;
}

/* ------------------------------------------------------------------ *
 * Canvas helpers
 * ------------------------------------------------------------------ */
function canvas(size, h = size) {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = h;
  return c;
}

function clamp01(x) {
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function tex(c, { srgb = false, wrap = RepeatWrapping, aniso = 4 } = {}) {
  const t = new CanvasTexture(c);
  t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  t.wrapS = wrap;
  t.wrapT = wrap;
  t.anisotropy = aniso;
  t.minFilter = LinearMipmapLinearFilter;
  t.magFilter = LinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

function memo(key, make) {
  if (!cache.has(key)) cache.set(key, make());
  return cache.get(key);
}

/** Height field (0..1) → tangent-space normal map texture. */
export function normalFromHeight(height, size, strength = 2.0) {
  const c = canvas(size);
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(size, size);
  const at = (x, y) => height[((y + size) % size) * size + ((x + size) % size)];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength;
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength;
      // normal = normalize(-dx, -dy, 1)
      let nx = -dx;
      let ny = -dy;
      const nz = 1;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      const i = (y * size + x) * 4;
      img.data[i] = (nx * 0.5 + 0.5) * 255;
      img.data[i + 1] = (ny * 0.5 + 0.5) * 255;
      img.data[i + 2] = (nz / len * 0.5 + 0.5) * 255;
      img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/* ------------------------------------------------------------------ *
 * Buttercream
 * ------------------------------------------------------------------ */
/**
 * Buttercream reads as cream because of three things: an almost-white tint
 * with slow mottling, a soft palette-knife ridge pattern, and a roughness
 * that varies enough to break up specular highlights.
 */
export function creamMaps(size = 512, seed = 1) {
  return memo(`cream-${size}-${seed}`, () => {
    const heights = new Float32Array(size * size);
    const col = canvas(size);
    const cctx = col.getContext('2d');
    const cimg = cctx.createImageData(size, size);
    const rough = canvas(size);
    const rctx = rough.getContext('2d');
    const rimg = rctx.createImageData(size, size);

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        // slow mottling (whipped air) + fine peaks + soft knife swells —
        // all isotropic, so stretching the lathe UVs never creates stripes
        const broad = fbm(u * 2.2, v * 2.2, 3, seed);
        const fine = fbm(u * 15, v * 15, 4, seed + 7);
        const swell = fbm(u * 3.1 + 1.7, v * 2.4, 3, seed + 19);
        const ridge = fbm(u * 5.5, v * 3.6, 2, seed + 29);
        const h = broad * 0.34 + fine * 0.3 + swell * 0.24 + ridge * 0.12;
        heights[y * size + x] = h;

        // tint: ivory, a hair warmer in the dents
        const t = clamp01(0.9 + (broad - 0.5) * 0.16 + (fine - 0.5) * 0.1 + (swell - 0.5) * 0.07);
        const warm = clamp01(0.5 + (ridge - 0.5) * 0.4);
        const i = (y * size + x) * 4;
        cimg.data[i] = 255 * t;
        cimg.data[i + 1] = 255 * (t - 0.012 - warm * 0.014);
        cimg.data[i + 2] = 255 * (t - 0.03 - warm * 0.022);
        cimg.data[i + 3] = 255;

        const r = clamp01(0.42 + (fine - 0.5) * 0.36 + (broad - 0.5) * 0.24);
        rimg.data[i] = 255 * r;
        rimg.data[i + 1] = 255 * r;
        rimg.data[i + 2] = 255 * r;
        rimg.data[i + 3] = 255;
      }
    }
    cctx.putImageData(cimg, 0, 0);
    rctx.putImageData(rimg, 0, 0);

    return {
      map: tex(col, { srgb: true }),
      normalMap: tex(normalFromHeight(heights, size, 4.2)),
      roughnessMap: tex(rough),
    };
  });
}

/* ------------------------------------------------------------------ *
 * Wax, sponge, porcelain, satin
 * ------------------------------------------------------------------ */
export function waxMaps(size = 128, seed = 3) {
  return memo(`wax-${seed}`, () => {
    const col = canvas(size);
    const ctx = col.getContext('2d');
    const img = ctx.createImageData(size, size);
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        // faint vertical pour lines + a few wax drips
        const pour = fbm(u * 7, v * 1.6, 2, seed);
        const drip = Math.max(0, Math.sin(u * Math.PI * 9 + pour * 3.1)) * (0.4 + 0.6 * pour);
        const t = clamp01(0.965 + (pour - 0.5) * 0.06 - drip * 0.015);
        h[y * size + x] = pour * 0.6 + drip * 0.08;
        const i = (y * size + x) * 4;
        img.data[i] = 255 * t;
        img.data[i + 1] = 255 * (t - 0.004);
        img.data[i + 2] = 255 * (t - 0.011);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { map: tex(col, { srgb: true }), normalMap: tex(normalFromHeight(h, size, 0.7)) };
  });
}

export function spongeMaps(size = 256, seed = 5) {
  return memo(`sponge-${seed}`, () => {
    const col = canvas(size);
    const ctx = col.getContext('2d');
    const img = ctx.createImageData(size, size);
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        // sponge crumb: dense small pores
        const pore = fbm(u * 30, v * 30, 3, seed);
        const crumb = fbm(u * 7, v * 7, 2, seed + 11);
        const t = clamp01(0.9 + (crumb - 0.5) * 0.16 + (pore - 0.5) * 0.1);
        h[y * size + x] = crumb * 0.5 + pore * 0.5;
        const i = (y * size + x) * 4;
        img.data[i] = 255 * t;
        img.data[i + 1] = 255 * (t - 0.05);
        img.data[i + 2] = 255 * (t - 0.115);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { map: tex(col, { srgb: true }), normalMap: tex(normalFromHeight(h, size, 2.6)) };
  });
}

export function porcelainMaps(size = 256, seed = 9) {
  return memo(`porcelain-${seed}`, () => {
    const col = canvas(size);
    const ctx = col.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        const m = fbm(u * 3.1, v * 3.1, 3, seed);
        const fine = fbm(u * 22, v * 22, 2, seed + 4);
        const t = clamp01(0.975 + (m - 0.5) * 0.035 + (fine - 0.5) * 0.012);
        const i = (y * size + x) * 4;
        img.data[i] = 255 * t;
        img.data[i + 1] = 255 * (t - 0.002);
        img.data[i + 2] = 255 * (t - 0.008);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { map: tex(col, { srgb: true }) };
  });
}

export function satinMaps(size = 256, seed = 13) {
  return memo(`satin-${seed}`, () => {
    const col = canvas(size);
    const ctx = col.getContext('2d');
    const img = ctx.createImageData(size, size);
    const h = new Float32Array(size * size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        // grosgrain: fine vertical ribs, softly varying sheen
        const rib = Math.sin(u * Math.PI * 128) * 0.5 + 0.5;
        const sheen = fbm(u * 2.4, v * 2.4, 2, seed + 2);
        const t = clamp01(0.965 + (rib - 0.5) * 0.03 + (sheen - 0.5) * 0.05);
        h[y * size + x] = rib * 0.25 + sheen * 0.75;
        const i = (y * size + x) * 4;
        img.data[i] = 255 * t;
        img.data[i + 1] = 255 * (t - 0.006);
        img.data[i + 2] = 255 * (t - 0.016);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { map: tex(col, { srgb: true }), normalMap: tex(normalFromHeight(h, size, 0.5)) };
  });
}

/* ------------------------------------------------------------------ *
 * Fruit
 * ------------------------------------------------------------------ */
/**
 * Strawberry: warm red body, dense pale seeds, a soft sheen band.
 * Used as colour + bump so we get seeds without thousands of meshes.
 */
export function strawberryMaps(size = 256, seed = 17) {
  return memo(`strawberry-${seed}`, () => {
    const col = canvas(size);
    const ctx = col.getContext('2d');
    const img = ctx.createImageData(size, size);
    const hh = new Float32Array(size * size);
    // seeds on a staggered lattice
    const seeds = [];
    const step = size / 26;
    for (let row = -1; row < 28; row++) {
      for (let colI = -1; colI < 28; colI++) {
        const ox = (row % 2 ? step * 0.5 : 0) + colI * step + step * 0.5;
        const oy = row * step + step * 0.5;
        seeds.push([ox + (hash2(row, colI, seed) - 0.5) * step * 0.2, oy]);
      }
    }
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = x / size;
        const v = y / size;
        const m = fbm(u * 4, v * 4, 3, seed);
        const t = clamp01(0.9 + (m - 0.5) * 0.14);
        // seeds: small oval imprints with a pale rim
        let seedMask = 0;
        for (const [sx, sy] of seeds) {
          const dx = (x - sx) / (size * 0.0055);
          const dy = (y - sy) / (size * 0.0092);
          const d = dx * dx + dy * dy;
          if (d < 1) seedMask = Math.max(seedMask, 1 - d);
          else if (d < 2.4) seedMask = Math.max(seedMask, (1 - d / 2.4) * 0.22);
        }
        const i = (y * size + x) * 4;
        const base = t;
        img.data[i] = 255 * clamp01(base * 0.95 + seedMask * 0.06);
        img.data[i + 1] = 255 * clamp01(base * 0.46 + seedMask * 0.13);
        img.data[i + 2] = 255 * clamp01(base * 0.52 + seedMask * 0.11);
        img.data[i + 3] = 255;
        hh[y * size + x] = m * 0.16 + seedMask * 0.8;
      }
    }
    ctx.putImageData(img, 0, 0);
    return { map: tex(col, { srgb: true }), normalMap: tex(normalFromHeight(hh, size, 1.6)) };
  });
}

/* ------------------------------------------------------------------ *
 * Sprites — glow, halo, smoke, petal, soft shadow
 * ------------------------------------------------------------------ */
export function glowSprite(size = 256) {
  return memo(`glow-${size}`, () => {
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.12, 'rgba(255,250,238,0.86)');
    g.addColorStop(0.32, 'rgba(255,238,214,0.42)');
    g.addColorStop(0.62, 'rgba(255,226,196,0.1)');
    g.addColorStop(1, 'rgba(255,220,190,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    return tex(c, { srgb: true, wrap: undefined });
  });
}

/** Soft elliptical contact shadow, drawn once and stretched in 3D. */
export function shadowSprite(size = 256) {
  return memo(`shadow-${size}`, () => {
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(58,42,32,0.55)');
    g.addColorStop(0.42, 'rgba(58,42,32,0.26)');
    g.addColorStop(0.72, 'rgba(58,42,32,0.075)');
    g.addColorStop(1, 'rgba(58,42,32,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    return tex(c, { srgb: true, wrap: undefined });
  });
}

export function smokeSprite(size = 128, seed = 23) {
  return memo(`smoke-${seed}`, () => {
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const u = (x / size) * 2 - 1;
        const v = (y / size) * 2 - 1;
        const r = Math.hypot(u, v * 0.92);
        const n = fbm(x / size * 5, y / size * 5, 3, seed);
        const a = clamp01(1 - r) ** 1.9 * (0.45 + n * 0.75);
        const i = (y * size + x) * 4;
        img.data[i] = 255;
        img.data[i + 1] = 250;
        img.data[i + 2] = 245;
        img.data[i + 3] = 255 * clamp01(a);
      }
    }
    ctx.putImageData(img, 0, 0);
    return tex(c, { srgb: true, wrap: undefined });
  });
}

export function petalSprite(size = 128, hue = 0) {
  return memo(`petal-${hue}`, () => {
    const c = canvas(size);
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, size, size);
    const cx = size / 2;
    const cy = size / 2;
    // a soft rose petal: rounded fan with a notch
    ctx.beginPath();
    ctx.moveTo(cx, size * 0.94);
    ctx.bezierCurveTo(size * 0.06, size * 0.72, size * 0.12, size * 0.14, cx, size * 0.06);
    ctx.bezierCurveTo(size * 0.88, size * 0.14, size * 0.94, size * 0.72, cx, size * 0.94);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, size * 0.05, 0, size);
    const warm = ['#fbe3dc', '#f7d2c8', '#f3c4bb'][hue] || '#f9dcd3';
    const edge = ['#f3c9c0', '#eeb4b2', '#e9a9a9'][hue] || '#f0c2ba';
    g.addColorStop(0, warm);
    g.addColorStop(0.62, edge);
    g.addColorStop(1, '#e7a9a6');
    ctx.fillStyle = g;
    ctx.fill();
    // faint veins
    ctx.globalCompositeOperation = 'source-atop';
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = size * 0.008;
    for (let k = -2; k <= 2; k++) {
      ctx.beginPath();
      ctx.moveTo(cx, size * 0.92);
      ctx.quadraticCurveTo(cx + k * size * 0.16, size * 0.5, cx + k * size * 0.1, size * 0.12);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = 'source-over';
    return tex(c, { srgb: true, wrap: undefined });
  });
}

/** Heavy vertical gradient used to fade the floor into the backdrop. */
export function floorFadeSprite(size = 256) {
  return memo(`floorfade-${size}`, () => {
    const c = canvas(size);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.94)');
    g.addColorStop(0.82, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    return tex(c, { srgb: false, wrap: undefined });
  });
}

/** Backdrop halo: a very wide, very soft warm light behind the cake. */
export function haloTexture(w = 512, h = 256) {
  return memo(`halo-${w}x${h}`, () => {
    const c = canvas(w, h);
    const ctx = c.getContext('2d');
    const g = ctx.createRadialGradient(w / 2, h * 0.5, 0, w / 2, h * 0.5, w / 2);
    g.addColorStop(0, 'rgba(255,236,205,0.95)');
    g.addColorStop(0.28, 'rgba(255,228,190,0.55)');
    g.addColorStop(0.58, 'rgba(255,219,178,0.2)');
    g.addColorStop(0.82, 'rgba(255,214,172,0.05)');
    g.addColorStop(1, 'rgba(255,210,168,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    return tex(c, { srgb: true, wrap: undefined });
  });
}

/* ------------------------------------------------------------------ *
 * Utils
 * ------------------------------------------------------------------ */
export function cloneRepeat(texture, x, y) {
  const t = texture.clone();
  t.wrapS = t.wrapT = RepeatWrapping;
  t.repeat.set(x, y);
  t.needsUpdate = true;
  return t;
}

export function setAnisotropy(renderer, ...textures) {
  const max = renderer?.capabilities?.getMaxAnisotropy?.() ?? 1;
  const aniso = Math.min(max, 8);
  for (const t of textures) {
    if (!t) continue;
    if (Array.isArray(t)) {
      t.forEach((x) => x && (x.anisotropy = aniso));
    } else {
      t.anisotropy = aniso;
    }
  }
}

export function disposeTextures() {
  for (const v of cache.values()) {
    if (!v) continue;
    for (const k of Object.keys(v)) v[k]?.dispose?.();
  }
  cache.clear();
}
