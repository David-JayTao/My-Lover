/**
 * candles.js — thin taper candles, procedural flames, smoke.
 *
 * A flame is two additive/normal lathe shells (warm outer body, hot core) that
 * wobble in a vertex shader, plus a billboarded glow and one shared point light.
 * No textures, no particles systems, no flicker textures — just maths.
 */
import {
  Group,
  Mesh,
  LatheGeometry,
  CylinderGeometry,
  SphereGeometry,
  RingGeometry,
  PlaneGeometry,
  Vector2,
  Color,
  MeshBasicMaterial,
  MeshPhysicalMaterial,
  ShaderMaterial,
  AdditiveBlending,
  DoubleSide,
  PointLight,
} from 'three';
import { glowSprite, smokeSprite } from './textures.js';

const FLAME_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

/**
 * The flame is a camera-facing card with a procedural teardrop SDF. A billboard
 * keeps a perfect silhouette from every angle, and the shape/colour live in one
 * shader, so the flame always reads as fire and never as a glowing stick.
 */
const FLAME_FRAG = /* glsl */ `
  precision highp float;
  uniform float uTime;
  uniform float uSeed;
  uniform float uFlicker;
  varying vec2 vUv;

  void main() {
    float y = vUv.y;
    float t = uTime;
    float s = uSeed;

    // sway increases toward the tip
    float sway =
      sin(t * 6.1 + s * 9.1) * 0.026 +
      sin(t * 11.3 + s * 3.7) * 0.012 +
      sin(t * 17.7 + s * 7.3) * 0.006;
    float cx = 0.5 + sway * (0.35 + y * 1.7);

    // teardrop: round belly low, tapering to a point
    float belly = pow(sin(clamp(y * 1.02, 0.0, 1.0) * 3.14159), 0.55);
    float taper = 1.0 - smoothstep(0.55, 1.0, y) * 0.82;
    float hw = 0.36 * belly * taper * (0.94 + uFlicker * 0.06);
    float d = abs(vUv.x - cx) / max(hw, 0.0006);

    float alpha =
      smoothstep(1.0, 0.32, d) *
      smoothstep(0.0, 0.04, y) *
      (1.0 - smoothstep(0.8, 1.0, y));

    // colour: a hot base, a golden body, an amber-to-orange tip
    vec3 hot = vec3(1.0, 0.66, 0.2);
    vec3 gold = vec3(1.0, 0.5, 0.05);
    vec3 amber = vec3(0.88, 0.27, 0.0);
    vec3 deep = vec3(0.62, 0.12, 0.0);
    vec3 col = mix(hot, gold, smoothstep(0.05, 0.4, y));
    col = mix(col, amber, smoothstep(0.34, 0.72, y));
    col = mix(col, deep, smoothstep(0.7, 0.99, y));
    // white-hot centre just above the wick
    col = mix(col, vec3(1.0, 0.95, 0.72), (1.0 - smoothstep(0.0, 0.22, y)) * (1.0 - smoothstep(0.0, 0.42, d)) * 0.3);
    // faint blue at the very root of the flame
    col = mix(vec3(0.42, 0.44, 0.78), col, smoothstep(0.0, 0.1, y));

    // The scene renders into a linear HDR buffer that is tone-mapped and
    // encoded at the end, so this shader must emit linear light, not sRGB.
    // The 1.5 gain keeps the flame above the bloom threshold.
    vec3 lin = pow(clamp(col, 0.0, 1.0), vec3(2.2)) * 1.75;

    gl_FragColor = vec4(lin, alpha * 0.99);
  }
`;

/**
 * @param {MeshPhysicalMaterial} waxMat
 * @param {object} config
 * @param {{y:number}} anchor world height of the top tier surface
 */
export function createCandles(waxMat, config, anchor) {
  const root = new Group();
  root.position.y = anchor.y;

  const specs = config.cake.candles;
  const flames = [];
  const glows = [];
  const puffs = [];
  const wicks = [];
  const waxDrips = [];

  const smokeTex = smokeSprite(128, 23);
  const glowTex = glowSprite(256);

  const darkWick = new MeshBasicMaterial({ color: new Color('#40342c') });
  const emberMat = new MeshBasicMaterial({ color: new Color('#ff9a4a') });
  const waxColors = specs.map((s) => new Color(s.color));

  specs.forEach((spec, i) => {
    const g = new Group();
    g.position.set(spec.x, 0, spec.z);
    g.rotation.z = spec.tilt || 0;
    g.rotation.x = (spec.tilt || 0) * 0.5;

    const r = spec.r;
    const h = spec.h;

    // wax body — a hair thicker at the base, like a poured taper
    const body = new Mesh(
      new CylinderGeometry(r * 0.94, r, h, 18, 6, false),
      waxMat.clone()
    );
    body.material.color.copy(waxColors[i]);
    body.position.y = h / 2;
    body.castShadow = true;
    body.receiveShadow = true;
    g.add(body);

    // rounded shoulder + a dimpled top
    const shoulder = new Mesh(new SphereGeometry(r * 0.95, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), body.material);
    shoulder.position.y = h;
    shoulder.scale.y = 0.55;
    shoulder.castShadow = true;
    g.add(shoulder);

    // a little wax pool at the foot
    const foot = new Mesh(new CylinderGeometry(r * 1.5, r * 1.85, 0.012, 18), body.material);
    foot.position.y = 0.004;
    foot.receiveShadow = true;
    g.add(foot);

    // gold holder ring
    const holder = new Mesh(
      new RingGeometry(r * 1.9, r * 2.5, 24),
      new MeshPhysicalMaterial({ color: new Color('#d3b47a'), metalness: 1, roughness: 0.3 })
    );
    holder.rotation.x = -Math.PI / 2;
    holder.position.y = 0.002;
    g.add(holder);

    // wick
    const wick = new Mesh(new CylinderGeometry(0.0042, 0.005, 0.045, 6), darkWick);
    wick.position.y = h + 0.012;
    g.add(wick);
    wicks.push(wick);

    const ember = new Mesh(new SphereGeometry(0.006, 8, 6), emberMat);
    ember.position.y = h + 0.034;
    ember.visible = false;
    g.add(ember);

    // flame — a billboarded teardrop card, plus a warm halo behind it
    const flameMat = new ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uSeed: { value: i * 1.7 + 0.3 },
        uFlicker: { value: 0 },
      },
      vertexShader: FLAME_VERT,
      fragmentShader: FLAME_FRAG,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });

    const flame = new Mesh(new PlaneGeometry(0.19, 0.27), flameMat);
    flame.position.y = h + 0.145;
    flame.scale.set(1, 1, 1);
    flame.renderOrder = 6;
    g.add(flame);

    // billboarded halo
    const glow = new Mesh(
      new PlaneGeometry(0.34, 0.34),
      new MeshBasicMaterial({
        map: glowTex,
        transparent: true,
        opacity: 0,
        blending: AdditiveBlending,
        depthWrite: false,
        color: new Color('#ff9a4a'),
      })
    );
    glow.position.y = h + 0.075;
    glow.renderOrder = 5;
    g.add(glow);
    glows.push(glow);

    // smoke puffs (hidden until the candles are blown out)
    for (let p = 0; p < 5; p++) {
      const puff = new Mesh(
        new PlaneGeometry(1, 1),
        new MeshBasicMaterial({
          map: smokeTex,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          color: new Color('#a89a8d'),
        })
      );
      puff.position.y = h + 0.06;
      puff.scale.setScalar(0.06 + p * 0.02);
      puff.renderOrder = 4;
      puff.visible = false;
      g.add(puff);
      puffs.push({ mesh: puff, candle: i, index: p, life: 0, seed: (i * 5 + p) * 0.37 });
    }

    root.add(g);
    flames.push({
      group: g,
      outer: flame,
      glow,
      wick,
      ember,
      baseY: h,
      seed: i * 1.7,
      phase: i * 0.6,
    });
  });

  // one warm point light for the whole candle cluster: cheap, and it makes the
  // cream glaze glow from the inside once the flames catch
  const light = new PointLight(0xffb877, 0, 4.2, 2.0);
  light.position.set(0, 0.34, 0.16);
  root.add(light);

  const _camQuat = [];
  function update(show, worldTime, reduced, camera) {
    const level = show.cake ? show.cake.candles : 0;
    const flameLevels = show.flames || [];
    let mean = 0;

    flames.forEach((f, i) => {
      const lit = flameLevels[i] ?? 0;
      mean += lit;
      const vis = lit > 0.004;
      f.outer.visible = vis;
      f.ember.visible = vis;
      f.glow.visible = vis;

      const flicker = reduced
        ? 1
        : 1 +
          Math.sin(worldTime * 9.1 + f.seed * 4.3) * 0.05 +
          Math.sin(worldTime * 15.7 + f.seed * 1.9) * 0.03;

      if (vis) {
        const u = f.outer.material.uniforms;
        u.uTime.value = worldTime;
        u.uFlicker.value = (flicker - 1) * 6;
        f.outer.scale.set(0.72 + lit * 0.34, 0.6 + lit * 0.42, 1);
        const gg = glows[i];
        gg.material.opacity = lit * 0.3 * (0.9 + (flicker - 1) * 2.2);
        gg.scale.setScalar(0.5 + lit * 0.42 + (flicker - 1) * 1.5);
        if (camera) {
          gg.quaternion.copy(camera.quaternion);
          f.outer.quaternion.copy(camera.quaternion);
        }
        f.wick.scale.y = 1 - lit * 0.25;
      }
    });

    const flameAvg = flames.length ? mean / flames.length : 0;
    light.intensity = flameAvg * 2.1;
    light.position.y = 0.3 + flameAvg * 0.05;

    // ---- smoke: only after the blow
    const blowT = show.smokeClock ?? 99;
    if (blowT < 3.2) {
      puffs.forEach((p) => {
        const start = 0.02 + p.candle * 0.05 + p.index * 0.075;
        const t = blowT - start;
        if (t < 0 || t > 2.0) {
          p.mesh.visible = false;
          return;
        }
        p.mesh.visible = true;
        const k = t / 2.0;
        const rise = t * (0.14 + p.index * 0.02);
        const drift = Math.sin(t * 1.7 + p.seed * 6.2) * 0.035 * t;
        p.mesh.position.set(drift + (p.index - 2) * 0.012, flames[p.candle].baseY + 0.05 + rise, Math.cos(t * 1.3 + p.seed) * 0.02);
        const s = 0.08 + k * 0.5 + p.index * 0.024;
        p.mesh.scale.setScalar(s);
        p.mesh.material.opacity = (1 - k) * 0.5 * Math.min(1, t * 5) * (p.index === 0 ? 1.15 : 0.85);
        if (camera) p.mesh.quaternion.copy(camera.quaternion);
      });
    } else {
      puffs.forEach((p) => (p.mesh.visible = false));
    }

    // ---- candles rise out of the cream
    root.position.y = anchor.y + (1 - level) * -0.02;
  }

  function dispose() {
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose?.();
      if (Array.isArray(o.material)) o.material.forEach((m) => m.dispose?.());
      else o.material?.dispose?.();
    });
  }

  return { root, update, dispose };
}
