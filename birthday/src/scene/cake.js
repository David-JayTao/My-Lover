/**
 * cake.js — the cake is the protagonist, so it is modelled, not composed.
 *
 * A tier is a single revolved body (top surface + rounded edge + side) whose
 * silhouette is hand-warped so the buttercream looks pressed on rather than
 * machined. On top of that sit: an overflowing cream collar with real drips,
 * a piped shell garland at each base, a satin ribbon, fresh fruit, cream
 * rosettes, sugar pearls and sage leaves.
 *
 * Everything is deterministic: the cake assembles from the same numbers every
 * replay, and any frame can be reproduced with (build progress, time).
 */
import {
  Group,
  Mesh,
  LatheGeometry,
  TorusGeometry,
  TubeGeometry,
  CatmullRomCurve3,
  SphereGeometry,
  CylinderGeometry,
  CircleGeometry,
  BufferGeometry,
  BufferAttribute,
  Float32BufferAttribute,
  Vector2,
  Vector3,
  Color,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  DoubleSide,
  InstancedMesh,
  Matrix4,
  Quaternion,
  Euler,
  Shape,
  ExtrudeGeometry,
  AdditiveBlending,
  MeshBasicMaterial,
  PlaneGeometry,
} from 'three';

import {
  creamMaps,
  waxMaps,
  porcelainMaps,
  satinMaps,
  strawberryMaps,
  cloneRepeat,
  setAnisotropy,
  glowSprite,
} from './textures.js';
import { clamp01, lerp, smoothstep, easeOutCubic, easeOutBack, easeInOutCubic } from '../core/easing.js';

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ *
 * Deterministic RNG so the cake is identical on every replay
 * ------------------------------------------------------------------ */
function mulberry32(a) {
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ------------------------------------------------------------------ *
 * Geometry helpers
 * ------------------------------------------------------------------ */

/**
 * A lathe profile can be authored in either direction; rather than reason
 * about winding, measure it: if the surface normals on the barrel point at the
 * axis, flip the index order so shadows and lighting behave.
 */
function ensureOutward(geo) {
  const pos = geo.attributes.position;
  const nor = geo.attributes.normal;
  if (!nor) return geo;
  let score = 0;
  const step = Math.max(1, Math.floor(pos.count / 512));
  for (let i = 0; i < pos.count; i += step) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-3) continue;
    score += (nor.getX(i) * x + nor.getZ(i) * z) / r;
  }
  if (score >= 0) return geo;
  const idx = geo.index;
  if (idx) {
    const arr = idx.array;
    for (let i = 0; i < arr.length; i += 3) {
      const a = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = a;
    }
    idx.needsUpdate = true;
    geo.computeVertexNormals();
  }
  return geo;
}

/** Revolve a (radius, height) profile around Y, guaranteed facing outward. */
function revolve(points, segments = 96) {
  const g = new LatheGeometry(points.map(([r, y]) => new Vector2(r, y)), segments);
  g.computeVertexNormals();
  return ensureOutward(g);
}

/**
 * Press a little life into a revolved body: the surface breathes with angle and
 * height, so highlights travel in soft uneven bands instead of perfect rings.
 * `amp` is in world units (0.0075 ≈ 0.75 mm on the real cake).
 */
function warpOrganic(geo, { amp = 0.0075, freq = 2.2, seed = 1, yAmp = 0.002 } = {}) {
  const pos = geo.attributes.position;
  const rng = mulberry32(seed);
  const phaseA = rng() * TAU;
  const phaseB = rng() * TAU;
  const phaseC = rng() * TAU;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-5) continue;
    const a = Math.atan2(z, x);
    const wobble =
      Math.sin(a * freq + phaseA + y * 3.1) * 0.55 +
      Math.sin(a * (freq * 2.3) + phaseB - y * 5.4) * 0.3 +
      Math.sin(a * 7.1 + phaseC + y * 1.7) * 0.15;
    const dr = wobble * amp;
    const k = (r + dr) / r;
    pos.setX(i, x * k);
    pos.setZ(i, z * k);
    pos.setY(i, y + Math.sin(a * 2.7 + phaseB) * yAmp);
  }
  pos.needsUpdate = true;
  geo.computeVertexNormals();
  return geo;
}

/** A hanging cream drip: round tip at the bottom, flaring into the collar. */
function dripGeometry(length = 0.16, thick = 0.026) {
  const pts = [
    [0.0, 0.0],
    [thick * 0.52, 0.004],
    [thick * 0.86, 0.016],
    [thick * 1.0, 0.036],
    [thick * 1.04, 0.062],
    [thick * 1.02, 0.09],
    [thick * 0.95, 0.12],
    [thick * 0.86, 0.15],
    [thick * 0.78, 0.18],
  ];
  const g = revolve(pts, 22);
  g.scale(1, length / 0.18, 1);
  g.translate(0, -length, 0);
  return g;
}

/**
 * One piped shell of a garland: a tapered, curved bead. Instanced around the
 * base of each tier with alternating tilt so the row reads as piping.
 */
function shellGeometry() {
  const ALONG = 14;
  const AROUND = 12;
  const positions = [];
  const indices = [];
  const normals = [];
  const center = new Vector3();
  const prev = new Vector3();
  const tangent = new Vector3();
  const normal = new Vector3();
  const binormal = new Vector3();
  const tmp = new Vector3();

  const curveAt = (t) => {
    // comma: rises and curls forward
    const x = Math.sin(t * Math.PI * 0.78) * 0.052;
    const y = Math.pow(t, 0.9) * 0.082;
    const z = (1 - Math.cos(t * Math.PI * 0.78)) * 0.026;
    return new Vector3(x, y, z);
  };

  for (let i = 0; i <= ALONG; i++) {
    const t = i / ALONG;
    center.copy(curveAt(t));
    const t2 = Math.min(1, t + 0.01);
    tangent.copy(curveAt(t2)).sub(center).normalize();
    if (Math.abs(tangent.x) < 0.001 && Math.abs(tangent.z) < 0.001) tangent.set(0.01, 0.9, 0).normalize();
    // stable frame
    normal.set(0, 0, 1).cross(tangent).normalize();
    binormal.copy(tangent).cross(normal).normalize();
    // nozzle star: five soft ridges around the cross-section
    const r = 0.0032 + 0.030 * Math.pow(Math.sin(Math.PI * Math.min(1, t * 0.94 + 0.04)), 0.55);
    for (let j = 0; j <= AROUND; j++) {
      const a = (j / AROUND) * TAU;
      const ridges = 1 + 0.1 * Math.cos(a * 5 + t * 2.2);
      tmp
        .copy(normal)
        .multiplyScalar(Math.cos(a) * r * ridges)
        .addScaledVector(binormal, Math.sin(a) * r * ridges);
      positions.push(center.x + tmp.x * 1.35, center.y + tmp.y, center.z + tmp.z * 0.62);
      normals.push(tmp.x * 1.35, tmp.y, tmp.z * 0.62);
    }
  }
  for (let i = 0; i < ALONG; i++) {
    for (let j = 0; j < AROUND; j++) {
      const a = i * (AROUND + 1) + j;
      const b = a + AROUND + 1;
      indices.push(a, b, a + 1, b, b + 1, a + 1);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

/**
 * Piped cream rosette — one continuous swirl of cream that opens from the
 * centre and settles at the base, like it came out of a star nozzle.
 */
function rosetteGeometry(turns = 1.8, size = 1) {
  const pts = [];
  const N = 90;
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const a = t * turns * TAU;
    const r = (0.008 + 0.052 * Math.pow(t, 0.86)) * size;
    const y = (0.012 + 0.078 * Math.pow(1 - t, 1.7)) * size;
    pts.push(new Vector3(Math.cos(a) * r, y, Math.sin(a) * r));
  }
  const curve = new CatmullRomCurve3(pts);
  const tube = new TubeGeometry(curve, 160, 0.02 * size, 9, false);
  return tube;
}

function strawberryGeometry(scale = 1) {
  // a real strawberry: rounded shoulders at the calyx, tapering to a soft point
  const pts = [
    [0.0, 0.0],
    [0.016, 0.008],
    [0.034, 0.024],
    [0.05, 0.048],
    [0.062, 0.078],
    [0.07, 0.112],
    [0.074, 0.147],
    [0.073, 0.182],
    [0.066, 0.214],
    [0.055, 0.242],
    [0.04, 0.262],
    [0.022, 0.274],
    [0.0, 0.278],
  ];
  const g = revolve(pts, 44);
  // a strawberry is not a perfect body of revolution
  warpOrganic(g, { amp: 0.0035, freq: 3.1, seed: 7, yAmp: 0.0018 });
  g.scale(scale, scale, scale);
  return g;
}

function sageLeafGeometry(len = 0.19, wid = 0.075) {
  const shape = new Shape();
  shape.moveTo(0, 0);
  shape.bezierCurveTo(wid * 0.7, len * 0.18, wid * 0.62, len * 0.6, 0, len);
  shape.bezierCurveTo(-wid * 0.62, len * 0.6, -wid * 0.7, len * 0.18, 0, 0);
  const g = new ExtrudeGeometry(shape, {
    depth: 0.004,
    bevelEnabled: true,
    bevelThickness: 0.003,
    bevelSize: 0.004,
    bevelSegments: 2,
    curveSegments: 10,
  });
  g.rotateX(-Math.PI / 2);
  // lift the leaf along its length so it curls
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getZ(i);
    pos.setY(i, pos.getY(i) + Math.pow(Math.abs(z) / len, 2) * 0.035);
  }
  pos.needsUpdate = true;
  g.computeVertexNormals();
  return g;
}

/* ------------------------------------------------------------------ *
 * The cake
 * ------------------------------------------------------------------ */
export class Cake {
  constructor(renderer, config, candleFactory) {
    this.config = config;
    this.palette = config.palette;
    this.renderer = renderer;
    this.candleFactory = candleFactory;

    this.root = new Group();
    this.root.name = 'cake';

    // per-assembly groups so the reveal can stagger them
    this.standGroup = new Group();
    this.tierGroups = [];
    this.trimGroups = [];
    this.garnishGroups = [];
    this.ribbonGroup = new Group();
    this.candleGroup = new Group();

    this.root.add(this.standGroup, this.ribbonGroup, this.candleGroup);
    this.root.rotation.y = 0.0;

    this._materials();
    this._buildStand();
    this._buildTiers();
    this._buildGarnish();
    this._buildCandles();

    this.userYaw = 0;
    this._sparkle = null;
  }

  /* ---------------------------------------------------------------- */
  _materials() {
    const cream = creamMaps(512, 11);
    const wax = waxMaps(128, 3);
    const porcelain = porcelainMaps(256, 9);
    const satin = satinMaps(256, 13);
    const straw = strawberryMaps(256, 17);
    setAnisotropy(this.renderer, [
      cream.map, cream.normalMap, cream.roughnessMap,
      wax.map, wax.normalMap,
      porcelain.map,
      satin.map, satin.normalMap,
      straw.map, straw.normalMap,
    ]);

    this.tex = { cream, wax, porcelain, satin, straw };

    const creamSide = cloneRepeat(cream.map, 3.2, 1.6);
    const creamNormal = cloneRepeat(cream.normalMap, 3.2, 1.6);
    const creamRough = cloneRepeat(cream.roughnessMap, 3.2, 1.6);

    this.mat = {
      cream: new MeshPhysicalMaterial({
        color: new Color('#f6e5c9'),
        map: creamSide,
        normalMap: creamNormal,
        normalScale: new Vector2(1.6, 1.6),
        roughnessMap: creamRough,
        roughness: 0.68,
        metalness: 0.0,
        clearcoat: 0.16,
        clearcoatRoughness: 0.66,
        sheen: 0.42,
        sheenColor: new Color('#fff0d8'),
        sheenRoughness: 0.74,
        envMapIntensity: 0.7,
        dithering: true,
      }),
      blush: new MeshPhysicalMaterial({
        color: new Color('#e9b99c'),
        map: creamSide,
        normalMap: creamNormal,
        normalScale: new Vector2(1.45, 1.45),
        roughnessMap: creamRough,
        roughness: 0.64,
        metalness: 0.0,
        clearcoat: 0.2,
        clearcoatRoughness: 0.6,
        sheen: 0.5,
        sheenColor: new Color('#ffdccc'),
        sheenRoughness: 0.7,
        envMapIntensity: 0.75,
        dithering: true,
      }),
      creamTrim: new MeshPhysicalMaterial({
        color: new Color('#f8ecd8'),
        map: cloneRepeat(cream.map, 2.5, 2.5),
        normalMap: cloneRepeat(cream.normalMap, 2.5, 2.5),
        normalScale: new Vector2(0.5, 0.5),
        roughness: 0.6,
        metalness: 0.0,
        clearcoat: 0.26,
        clearcoatRoughness: 0.52,
        sheen: 0.55,
        sheenColor: new Color('#fff2de'),
        sheenRoughness: 0.68,
        envMapIntensity: 0.8,
        dithering: true,
      }),
      blushTrim: new MeshPhysicalMaterial({
        color: new Color('#f4ddcc'),
        map: cloneRepeat(cream.map, 2.5, 2.5),
        normalMap: cloneRepeat(cream.normalMap, 2.5, 2.5),
        normalScale: new Vector2(0.55, 0.55),
        roughness: 0.6,
        metalness: 0.0,
        clearcoat: 0.24,
        clearcoatRoughness: 0.54,
        sheen: 0.5,
        sheenColor: new Color('#ffe6d8'),
        sheenRoughness: 0.7,
        envMapIntensity: 0.8,
        dithering: true,
      }),
      porcelain: new MeshPhysicalMaterial({
        color: new Color('#f5ecdf'),
        map: porcelain.map,
        roughness: 0.27,
        metalness: 0.0,
        clearcoat: 0.48,
        clearcoatRoughness: 0.2,
        envMapIntensity: 0.95,
        dithering: true,
      }),
      gold: new MeshStandardMaterial({
        color: new Color('#c9a86a'),
        metalness: 1.0,
        roughness: 0.22,
        envMapIntensity: 1.3,
      }),
      satin: new MeshPhysicalMaterial({
        color: new Color('#eebfae'),
        map: satin.map,
        normalMap: satin.normalMap,
        normalScale: new Vector2(0.35, 0.35),
        roughness: 0.44,
        metalness: 0.0,
        sheen: 1.0,
        sheenColor: new Color('#ffdfd0'),
        sheenRoughness: 0.5,
        clearcoat: 0.14,
        clearcoatRoughness: 0.5,
        envMapIntensity: 0.9,
        side: DoubleSide,
      }),
      strawberry: new MeshPhysicalMaterial({
        color: new Color('#c84456'),
        map: cloneRepeat(straw.map, 1.3, 1.3),
        normalMap: cloneRepeat(straw.normalMap, 1.3, 1.3),
        normalScale: new Vector2(1.5, 1.5),
        roughness: 0.42,
        metalness: 0.0,
        clearcoat: 0.36,
        clearcoatRoughness: 0.4,
        sheen: 0.35,
        sheenColor: new Color('#ffb0a8'),
        envMapIntensity: 0.9,
      }),
      raspberry: new MeshPhysicalMaterial({
        color: new Color('#c4525f'),
        roughness: 0.66,
        metalness: 0.0,
        clearcoat: 0.1,
        clearcoatRoughness: 0.7,
        sheen: 0.8,
        sheenColor: new Color('#ffbcb6'),
        sheenRoughness: 0.55,
        envMapIntensity: 0.85,
      }),
      blueberry: new MeshPhysicalMaterial({
        color: new Color('#5a5c9c'),
        roughness: 0.82,
        metalness: 0.0,
        clearcoat: 0.1,
        clearcoatRoughness: 0.72,
        sheen: 1.0,
        sheenColor: new Color('#cfd2ea'),
        sheenRoughness: 0.68,
        envMapIntensity: 0.8,
      }),
      sage: new MeshPhysicalMaterial({
        color: new Color('#7d9469'),
        roughness: 0.56,
        metalness: 0.0,
        sheen: 0.45,
        sheenColor: new Color('#dfe8d3'),
        clearcoat: 0.1,
        side: DoubleSide,
        envMapIntensity: 0.75,
      }),
      stem: new MeshStandardMaterial({ color: new Color('#6b8459'), roughness: 0.72 }),
      wax: new MeshPhysicalMaterial({
        color: new Color('#f4e3ca'),
        map: wax.map,
        normalMap: wax.normalMap,
        normalScale: new Vector2(0.6, 0.6),
        roughness: 0.5,
        metalness: 0.0,
        clearcoat: 0.35,
        clearcoatRoughness: 0.42,
        sheen: 0.5,
        sheenColor: new Color('#fff4e2'),
        envMapIntensity: 0.9,
        dithering: true,
      }),
    };
  }

  /* ---------------------------------------------------------------- */
  _buildStand() {
    const topY = this.config.cake.standTop;

    // plate: a generous but not oversized plate with a hand-thrown edge
    const platePts = [
      [0.0, topY],
      [0.42, topY],
      [0.85, topY - 0.002],
      [1.18, topY - 0.008],
      [1.3, topY - 0.02],
      [1.38, topY - 0.04],
      [1.402, topY - 0.064],
      [1.386, topY - 0.086],
      [1.33, topY - 0.104],
      [1.22, topY - 0.116],
      [0.82, topY - 0.126],
      [0.46, topY - 0.136],
      [0.31, topY - 0.148],
      [0.285, topY - 0.17],
    ];
    const plate = new Mesh(revolve(platePts, 96), this.mat.porcelain);
    plate.castShadow = true;
    plate.receiveShadow = true;
    this.standGroup.add(plate);

    // gold line just inside the rim
    const rimPts = [
      [1.3, topY - 0.013],
      [1.312, topY - 0.027],
      [1.298, topY - 0.041],
    ];
    const rim = new Mesh(revolve(rimPts, 96), this.mat.gold);
    rim.receiveShadow = true;
    this.standGroup.add(rim);

    // stem + foot, one continuous throwing profile down to the floor
    const stemPts = [
      [0.285, topY - 0.17],
      [0.265, topY - 0.215],
      [0.228, topY - 0.265],
      [0.2, topY - 0.305],
      [0.21, topY - 0.34],
      [0.28, topY - 0.367],
      [0.39, topY - 0.391],
      [0.46, topY - 0.412],
      [0.478, topY - 0.43],
      [0.458, topY - 0.448],
      [0.37, topY - 0.458],
      [0.16, topY - 0.464],
      [0.0, topY - 0.466],
    ];
    const stem = new Mesh(revolve(stemPts, 96), this.mat.porcelain);
    stem.castShadow = true;
    stem.receiveShadow = true;
    this.standGroup.add(stem);
  }

  /* ---------------------------------------------------------------- */
  _buildTiers() {
    const { tiers, standTop } = this.config.cake;
    const matKeys = ['cream', 'blush'];
    this.tierMeshes = [];

    let yCursor = standTop;
    tiers.forEach((tier, index) => {
      const R = tier.radius;
      const H = tier.height;
      const g = new Group();
      g.position.y = yCursor;

      // body: top dome → rounded edge → side → soft base
      const profile = [
        [0.0, H + 0.012],
        [R * 0.3, H + 0.011],
        [R * 0.62, H + 0.008],
        [R * 0.86, H + 0.004],
        [R * 0.965, H + 0.001],
        [R * 0.998, H - 0.014],
        [R, H - 0.045],
        [R, H * 0.55],
        [R * 0.998, 0.055],
        [R * 0.99, 0.022],
        [R * 0.975, 0.006],
        [R * 0.94, 0.0],
      ];
      const geo = revolve(profile, tier.side || 96);
      warpOrganic(geo, { amp: 0.012, freq: 2.1 + index, seed: 3 + index * 7, yAmp: 0.004 });
      const body = new Mesh(geo, this.mat[matKeys[index % matKeys.length]]);
      body.castShadow = true;
      body.receiveShadow = true;
      g.add(body);

      // cream collar: a soft, slightly uneven ring of cream overflowing the edge
      const collarTube = 0.018 + index * 0.002;
      const collarGeo = new TorusGeometry(R + 0.002, collarTube, 14, 144);
      collarGeo.rotateX(Math.PI / 2);
      warpOrganic(collarGeo, { amp: 0.0055, freq: 5.3, seed: 40 + index * 3, yAmp: 0.005 });
      collarGeo.translate(0, H - 0.006, 0);
      const trimMat = index === 0 ? this.mat.creamTrim : this.mat.blushTrim;
      const collar = new Mesh(collarGeo, trimMat);
      collar.castShadow = true;
      collar.receiveShadow = true;
      g.add(collar);

      // drips, deterministic but irregular: a few long ones, many short, with
      // clumping rather than even spacing
      const rng = mulberry32(91 + index * 13);
      const dripCount = index === 0 ? 14 : 10;
      const trim = new Group();
      for (let i = 0; i < dripCount; i++) {
        const clump = i % 3 === 0 ? (rng() - 0.5) * 0.5 : 0;
        const a = (i / dripCount) * TAU + (rng() - 0.5) * 0.4 + clump + index * 0.7;
        const len = 0.09 + Math.pow(rng(), 1.8) * 0.34;
        const thick = 0.026 + rng() * 0.022;
        const drip = new Mesh(dripGeometry(len, thick), trimMat);
        drip.position.set(Math.cos(a) * (R + 0.001), H + 0.002, Math.sin(a) * (R + 0.001));
        drip.rotation.y = -a;
        drip.castShadow = true;
        trim.add(drip);
      }

      // piped bead border at the base: two staggered rows of cream pearls, the
      // way a pastry chef pipes a rope around the foot of a tier
      const beadGeo = new SphereGeometry(1, 14, 10);
      const beadCount = tier.shellCount;
      const beads = new InstancedMesh(beadGeo, this.mat.creamTrim, beadCount * 2);
      beads.castShadow = true;
      beads.receiveShadow = true;
      const bm = new Matrix4();
      const bq = new Quaternion();
      const bs = new Vector3();
      const bp = new Vector3();
      const be = new Euler();
      const bRng = mulberry32(51 + index * 17);
      const baseR = R + 0.014;
      for (let row = 0; row < 2; row++) {
        for (let i = 0; i < beadCount; i++) {
          const a = ((i + row * 0.5) / beadCount) * TAU;
          const jitter = (bRng() - 0.5) * 0.05;
          const sz = (0.85 + bRng() * 0.3) * tier.shellSize;
          bp.set(Math.cos(a) * baseR, 0.022 + row * 0.03 + jitter * 0.2, Math.sin(a) * baseR);
          be.set(0, -a, 0);
          bq.setFromEuler(be);
          bs.set(sz * 1.15, sz * 1.28, sz * 1.05);
          bm.compose(bp, bq, bs);
          beads.setMatrixAt(row * beadCount + i, bm);
        }
      }
      beads.instanceMatrix.needsUpdate = true;
      trim.add(beads);

      g.add(trim);
      this.trimGroups.push(trim);

      // sugar pearls scattered on the top surface near the rim
      const pearlCount = index === 0 ? 16 : 12;
      const pearls = new InstancedMesh(new SphereGeometry(0.017, 10, 8), this.mat.gold, pearlCount);
      const prng = mulberry32(201 + index * 7);
      const pm = new Matrix4();
      const pq = new Quaternion();
      const pp = new Vector3();
      const ps = new Vector3();
      for (let i = 0; i < pearlCount; i++) {
        const a = prng() * TAU;
        const rr = R * (0.66 + prng() * 0.3);
        pp.set(Math.cos(a) * rr, H + 0.005, Math.sin(a) * rr);
        pq.identity();
        const sc = 0.75 + prng() * 0.55;
        ps.setScalar(sc);
        pm.compose(pp, pq, ps);
        pearls.setMatrixAt(i, pm);
      }
      pearls.instanceMatrix.needsUpdate = true;
      pearls.castShadow = true;
      g.add(pearls);

      this.root.add(g);
      this.tierGroups.push(g);
      this.tierMeshes.push({ mesh: body, R, H, baseY: yCursor });
      yCursor += H;
    });

    this.cakeTopY = yCursor + 0.012; // buttercream domes above the nominal top
    this.cakeBottomY = standTop;

    // ribbon around the bottom tier
    const ribbonTier = tiers[0];
    const bandGeo = new CylinderGeometry(ribbonTier.radius + 0.016, ribbonTier.radius + 0.016, 0.104, 112, 8, true);
    {
      const bp = bandGeo.attributes.position;
      for (let i = 0; i < bp.count; i++) {
        const x = bp.getX(i);
        const z = bp.getZ(i);
        const a = Math.atan2(z, x);
        const r0 = Math.hypot(x, z);
        const k = (r0 + 0.005 * Math.sin(a * 4 + 1.2) + 0.003 * Math.sin(a * 9.3)) / r0;
        bp.setX(i, x * k);
        bp.setZ(i, z * k);
      }
      bp.needsUpdate = true;
      bandGeo.computeVertexNormals();
    }
    const band = new Mesh(bandGeo, this.mat.satin);
    band.position.y = 0.26;
    band.castShadow = true;
    band.receiveShadow = true;
    this.ribbonGroup.add(band);
    this._buildBow(ribbonTier.radius + 0.018, 0.26);
    this.ribbonGroup.position.y = standTop;
  }

  _buildBow(radius, y) {
    const bow = new Group();

    // two flattened loops, tilted toward each other like a tied bow
    const loopGeo = new TorusGeometry(0.072, 0.0135, 9, 28);
    const mkLoop = (side) => {
      const m = new Mesh(loopGeo, this.mat.satin);
      m.scale.set(1, 0.56, 0.82);
      m.rotation.set(0.12, side * 0.42, side * 0.62);
      m.position.set(side * 0.062, 0.004, 0.004);
      m.castShadow = true;
      return m;
    };
    bow.add(mkLoop(-1), mkLoop(1));

    // the knot
    const knot = new Mesh(new SphereGeometry(0.032, 16, 12), this.mat.satin);
    knot.scale.set(1.05, 0.86, 0.8);
    knot.castShadow = true;
    bow.add(knot);

    // two flat ribbon tails that hang down the side of the cake
    const tailShape = new Shape();
    tailShape.moveTo(-0.021, 0);
    tailShape.bezierCurveTo(-0.03, -0.06, -0.032, -0.13, -0.024, -0.2);
    tailShape.lineTo(0.018, -0.196);
    tailShape.bezierCurveTo(0.028, -0.13, 0.026, -0.06, 0.019, 0);
    tailShape.closePath();
    const tailGeo = new ExtrudeGeometry(tailShape, {
      depth: 0.006,
      bevelEnabled: true,
      bevelThickness: 0.0022,
      bevelSize: 0.0022,
      bevelSegments: 1,
      curveSegments: 8,
    });
    for (let i = 0; i < 2; i++) {
      const dir = i === 0 ? -1 : 1;
      const tail = new Mesh(tailGeo, this.mat.satin);
      tail.position.set(dir * 0.026, -0.012, 0.008);
      tail.rotation.set(-0.22, 0, dir * 0.16);
      tail.scale.set(1, 1 - i * 0.12, 1);
      tail.castShadow = true;
      bow.add(tail);
    }

    bow.position.set(Math.sin(0.42) * radius, y + 0.002, Math.cos(0.42) * radius);
    bow.rotation.y = 0.42;
    bow.scale.setScalar(1.38);
    this.bow = bow;
    this.ribbonGroup.add(bow);
  }

  /* ---------------------------------------------------------------- */
  _buildGarnish() {
    const tiers = this.config.cake.tiers;
    const bottom = tiers[0];
    const top = tiers[1];
    const DOME = 0.012; // the buttercream domes above the nominal tier height
    const bottomTopY = this.config.cake.standTop + bottom.height + DOME;
    const topY = this.config.cake.standTop + bottom.height + top.height + DOME;

    // ---- top surface of the top tier
    const topGroup = new Group();
    topGroup.position.y = topY;
    this.root.add(topGroup);
    this.garnishGroups.push(topGroup);

    const rng = mulberry32(1234);
    const strawGeo = strawberryGeometry(1);
    const leafGeo = sageLeafGeometry();

    // one strawberry + calyx, grouped so it can be scaled and settled as a unit
    const placeBerry = (parent, angle, radius, scale, sink = 0.012, tilt = 0.06) => {
      const g = new Group();
      const berry = new Mesh(strawGeo, this.mat.strawberry);
      berry.castShadow = true;
      berry.receiveShadow = true;
      g.add(berry);
      this._addCalyx(g, 0.03);
      g.position.set(Math.cos(angle) * radius, -sink, Math.sin(angle) * radius);
      g.rotation.set(tilt, rng() * TAU, tilt * 0.4);
      g.scale.setScalar(scale);
      parent.add(g);
      return g;
    };

    // strawberries on the front arc of the top surface, clear of the candles
    [
      { a: 1.62, r: 0.5, s: 0.94 },
      { a: 0.72, r: 0.55, s: 0.84 },
      { a: 2.42, r: 0.53, s: 0.88 },
    ].forEach((spot) => placeBerry(topGroup, spot.a, spot.r, spot.s, 0.014, 0.5));

    // a small cluster of blueberries at the centre-front
    const blueGeo = new SphereGeometry(0.052, 16, 12);
    [
      { a: 1.15, r: 0.24, s: 1.0 },
      { a: 1.42, r: 0.34, s: 0.86 },
      { a: 1.9, r: 0.28, s: 0.92 },
      { a: 3.6, r: 0.42, s: 0.8 },
    ].forEach(({ a, r, s }) => {
      const b = new Mesh(blueGeo, this.mat.blueberry);
      b.position.set(Math.cos(a) * r, 0.04 * s, Math.sin(a) * r);
      b.scale.setScalar(s);
      b.castShadow = true;
      b.receiveShadow = true;
      topGroup.add(b);
    });

    // raspberry dome, tucked to the back right
    const ras = new Group();
    ras.position.set(0.46, 0.0, -0.2);
    const rrng = mulberry32(77);
    const bead = new SphereGeometry(0.032, 9, 7);
    const beads = new InstancedMesh(bead, this.mat.raspberry, 18);
    const m = new Matrix4();
    for (let i = 0; i < 18; i++) {
      const phi = rrng() * TAU;
      const theta = Math.acos(0.1 + rrng() * 0.85);
      const rad = 0.052;
      m.makeTranslation(
        Math.sin(theta) * Math.cos(phi) * rad,
        Math.cos(theta) * rad * 0.95 + 0.034,
        Math.sin(theta) * Math.sin(phi) * rad
      );
      beads.setMatrixAt(i, m);
    }
    beads.castShadow = true;
    ras.add(beads);
    topGroup.add(ras);

    // sage leaves nodding between the fruit
    [
      { a: 1.95, r: 0.6, rot: -0.4 },
      { a: 0.32, r: 0.58, rot: 2.3 },
      { a: 3.05, r: 0.44, rot: 1.1 },
    ].forEach(({ a, r, rot }) => {
      const leaf = new Mesh(leafGeo, this.mat.sage);
      leaf.position.set(Math.cos(a) * r, 0.012, Math.sin(a) * r);
      leaf.rotation.set(0, a + rot, 0);
      leaf.castShadow = true;
      topGroup.add(leaf);
    });

    // cream rosettes piped on the top, clear of the candles
    [
      { a: 0.12, r: 0.56, s: 1.05 },
      { a: 3.3, r: 0.5, s: 0.8 },
    ].forEach(({ a, r, s }) => {
      const rose = new Mesh(rosetteGeometry(1.8, s), this.mat.creamTrim);
      rose.position.set(Math.cos(a) * r, -0.004, Math.sin(a) * r);
      rose.castShadow = true;
      rose.receiveShadow = true;
      topGroup.add(rose);
    });

    // ---- exposed ledge of the bottom tier
    const ledge = new Group();
    ledge.position.y = bottomTopY;
    this.root.add(ledge);
    this.garnishGroups.push(ledge);

    const ledgeRng = mulberry32(4321);
    // strawberries resting against the foot of the top tier
    [
      { a: 0.5, r: 0.95, s: 1.05 },
      { a: 2.3, r: 0.94, s: 0.98 },
      { a: 4.15, r: 0.95, s: 1.02 },
    ].forEach((spot) => placeBerry(ledge, spot.a, spot.r, spot.s, 0.01, 0.85));

    const ledgeBlue = [
      { a: 0.78, r: 0.93, s: 1.0 },
      { a: 2.62, r: 0.92, s: 0.9 },
      { a: 4.5, r: 0.94, s: 0.95 },
      { a: 5.35, r: 0.9, s: 0.84 },
    ];
    ledgeBlue.forEach(({ a, r, s }) => {
      const b = new Mesh(blueGeo, this.mat.blueberry);
      b.position.set(Math.cos(a) * r, 0.05 * s, Math.sin(a) * r);
      b.scale.setScalar(s * 0.92);
      b.castShadow = true;
      ledge.add(b);
    });

    // cream rosettes on the ledge
    [
      { a: 1.35, r: 0.94, s: 1.1 },
      { a: 3.25, r: 0.95, s: 0.95 },
      { a: 5.2, r: 0.94, s: 1.05 },
      { a: 0.0, r: 0.9, s: 0.8 },
    ].forEach(({ a, r, s }) => {
      const rose = new Mesh(rosetteGeometry(1.7, s * 0.95), this.mat.creamTrim);
      rose.position.set(Math.cos(a) * r, -0.004, Math.sin(a) * r);
      rose.castShadow = true;
      ledge.add(rose);
    });

    // a few gold pearls on the ledge for sparkle
    const ledgePearls = new InstancedMesh(new SphereGeometry(0.019, 10, 8), this.mat.gold, 18);
    const prng = mulberry32(88);
    for (let i = 0; i < 18; i++) {
      const a = prng() * TAU;
      const r = 0.9 + prng() * 0.16;
      m.makeTranslation(Math.cos(a) * r, 0.012, Math.sin(a) * r);
      ledgePearls.setMatrixAt(i, m);
    }
    ledgePearls.castShadow = true;
    ledge.add(ledgePearls);

    // ---- a cut slice on the plate, showing the sponge layers
    this.slice = this._buildSlice();
    this.slice.position.set(-1.02, this.config.cake.standTop + 0.02, 0.62);
    this.slice.rotation.y = 0.55;
    this.root.add(this.slice);
  }

  _addCalyx(parent, stemLen = 0.03) {
    const leafShape = new Shape();
    leafShape.moveTo(0, 0);
    leafShape.bezierCurveTo(0.022, 0.032, 0.03, 0.062, 0.0, 0.088);
    leafShape.bezierCurveTo(-0.03, 0.062, -0.022, 0.032, 0, 0);
    const geo = new ExtrudeGeometry(leafShape, {
      depth: 0.004,
      bevelEnabled: true,
      bevelThickness: 0.0016,
      bevelSize: 0.0026,
      bevelSegments: 1,
      curveSegments: 7,
    });
    geo.rotateX(-Math.PI / 2);
    const TOP = 0.272;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * TAU + 0.3;
      const leaf = new Mesh(geo, this.mat.sage);
      leaf.rotation.set(-0.38, a, 0);
      leaf.position.set(Math.cos(a) * 0.016, TOP - 0.004, Math.sin(a) * 0.016);
      leaf.castShadow = true;
      parent.add(leaf);
    }
    const stem = new Mesh(new CylinderGeometry(0.0055, 0.0075, stemLen, 6), this.mat.stem);
    stem.position.y = TOP + stemLen * 0.42;
    parent.add(stem);
  }

  /**
   * A thin slice of cake on the plate: sponge, cream and a strawberry, with the
   * frosting only on the outer wall — the way a real slice is cut.
   */
  _buildSlice() {
    const g = new Group();
    const R = 0.3;
    const span = Math.PI * 0.44;

    const sector = (inner, outer) => {
      const s = new Shape();
      if (inner <= 0.0001) {
        s.moveTo(0, 0);
        s.absarc(0, 0, outer, -span / 2, span / 2, false);
        s.lineTo(0, 0);
      } else {
        s.absarc(0, 0, outer, -span / 2, span / 2, false);
        s.absarc(0, 0, inner, span / 2, -span / 2, true);
      }
      return s;
    };

    const layer = (inner, outer, h, y, color, rough = 0.72, sheen = 0.35) => {
      const geo = new ExtrudeGeometry(sector(inner, outer), {
        depth: h,
        bevelEnabled: false,
        curveSegments: 22,
      });
      geo.rotateX(-Math.PI / 2);
      const mat = new MeshPhysicalMaterial({
        color: new Color(color),
        roughness: rough,
        sheen,
        sheenColor: new Color('#fff2e0'),
        side: DoubleSide,
        envMapIntensity: 0.7,
      });
      const mesh = new Mesh(geo, mat);
      mesh.position.y = y;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
      return mesh;
    };

    let y = 0;
    layer(0, R, 0.052, y, '#f0d3ac');
    y += 0.052;
    layer(0, R * 0.995, 0.028, y, '#cf5d70', 0.55, 0.2); // jam
    y += 0.028;
    layer(0, R, 0.036, y, '#f8ecdc', 0.66, 0.6); // cream
    y += 0.036;
    layer(0, R, 0.05, y, '#eecfa4');
    y += 0.05;
    layer(0, R * 0.99, 0.022, y, '#faf1e4', 0.62, 0.7); // top cream
    y += 0.022;

    // frosting on the outer curved wall only
    const wallGeo = new ExtrudeGeometry(sector(R * 0.985, R + 0.014), {
      depth: y + 0.004,
      bevelEnabled: false,
      curveSegments: 22,
    });
    wallGeo.rotateX(-Math.PI / 2);
    const wall = new Mesh(wallGeo, this.mat.creamTrim);
    wall.position.y = 0;
    wall.castShadow = true;
    g.add(wall);

    // a strawberry tucked into the cream on top
    const berry = new Mesh(strawberryGeometry(0.56), this.mat.strawberry);
    berry.position.set(0.1, y + 0.005, 0.02);
    berry.castShadow = true;
    const calyx = new Group();
    this._addCalyx(calyx, 0.02);
    calyx.scale.setScalar(0.56);
    berry.add(calyx);
    g.add(berry);

    g.scale.setScalar(0.96);
    return g;
  }

  _buildCandles() {
    if (!this.candleFactory) return;
    this.candles = this.candleFactory(this.mat.wax, this.config, { y: this.cakeTopY });
    this.candleGroup.add(this.candles.root);
    this.candleGroup.position.y = 0;
  }

  /* ---------------------------------------------------------------- */
  /**
   * @param show snapshot from sampleShow()
   * @param worldTime seconds
   */
  update(show, worldTime, reduced, camera) {
    const c = show.cake;
    const entryHidden = c.stand <= 0.001;

    this.standGroup.visible = !entryHidden;
    this.tierGroups.forEach((g, i) => (g.visible = c.tier[i] > 0.001));
    this.garnishGroups.forEach((g, i) => (g.visible = (i === 0 ? c.tier[1] : c.tier[0]) > 0.02 && c.garnish > 0.001));
    this.ribbonGroup.visible = c.ribbon > 0.001;
    this.slice.visible = c.tier[0] > 0.5 && c.garnish > 0.4;

    // ---- stand: rises a touch and settles
    const standK = c.stand;
    this.standGroup.position.y = (1 - easeOutCubic(standK)) * -0.42;
    this.standGroup.scale.setScalar(lerp(0.9, 1, easeOutCubic(standK)));

    // ---- tiers: rise, settle, breathe
    const breathe = reduced ? 0 : Math.sin(worldTime * 0.62) * 0.0035 + Math.sin(worldTime * 0.31 + 2.1) * 0.002;
    this.tierGroups.forEach((g, i) => {
      const k = c.tier[i];
      const e = easeOutBack(k, 1.02);
      const baseY = this.config.cake.standTop + this.config.cake.tiers
        .slice(0, i)
        .reduce((s, t) => s + t.height, 0);
      g.position.y = baseY + (1 - e) * -0.55;
      g.scale.set(lerp(0.86, 1, easeOutCubic(k)), lerp(0.72, 1, easeOutCubic(k)) + breathe * 0.4, lerp(0.86, 1, easeOutCubic(k)));
    });

    // ---- trim (drips, shells, pearls): pop in after their tier
    this.trimGroups.forEach((g, i) => {
      const k = c.trim[i];
      g.visible = k > 0.001;
      const e = easeOutBack(k, 0.9);
      g.scale.setScalar(lerp(0.94, 1, e));
      g.position.y = (1 - e) * -0.02;
    });

    // ---- garnish: berries settle onto the cream
    const gk = c.garnish;
    this.garnishGroups.forEach((group, gi) => {
      const items = group.children;
      items.forEach((item, i) => {
        const stagger = clamp01((gk - i * 0.055 - gi * 0.12) / 0.4);
        const e = easeOutBack(stagger, 1.1);
        item.visible = stagger > 0.01;
        const s = item.userData.baseScale ?? (item.userData.baseScale = item.scale.x || 1);
        item.scale.setScalar(s * lerp(0.001, 1, e));
        const baseY = item.userData.baseY ?? (item.userData.baseY = item.position.y);
        item.position.y = baseY + (1 - e) * 0.35;
      });
    });

    // ---- ribbon wraps on
    const rk = c.ribbon;
    this.ribbonGroup.visible = rk > 0.001;
    const re = easeOutCubic(rk);
    this.ribbonGroup.scale.set(lerp(0.9, 1, re), lerp(0.02, 1, re), lerp(0.9, 1, re));
    this.ribbonGroup.position.y = this.config.cake.standTop + (1 - re) * 0.25;
    if (this.bow) {
      const bowK = clamp01((rk - 0.45) / 0.55);
      this.bow.visible = bowK > 0.01;
      this.bow.scale.setScalar(lerp(0.2, 1, easeOutBack(bowK, 1.1)));
    }

    // ---- slice appears with the garnish
    if (this.slice) {
      const sk = clamp01((c.garnish - 0.35) / 0.5);
      this.slice.visible = sk > 0.02;
      this.slice.scale.setScalar(lerp(0.2, 1, easeOutBack(sk, 1.05)) * 0.92);
    }

    // ---- candles
    if (this.candles) {
      const ck = c.candles;
      this.candleGroup.visible = ck > 0.001;
      this.candleGroup.position.y = -(1 - easeOutCubic(ck)) * 0.5;
      this.candles.update(show, worldTime, reduced, camera);
    }

    // ---- user hand-turning
    this.root.rotation.y = this.userYaw + c.yaw;

    // ---- the whole cake breathes, very slightly
    const breath = reduced ? 1 : 1 + Math.sin(worldTime * 0.75) * 0.0016;
    this.root.scale.setScalar(breath);
  }

  setUserYaw(v) {
    this.userYaw = v;
  }

  dispose() {
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose?.();
      if (Array.isArray(o.material)) o.material.forEach((mm) => mm.dispose?.());
      else o.material?.dispose?.();
    });
  }
}
