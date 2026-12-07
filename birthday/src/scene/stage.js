/**
 * stage.js — the room the cake lives in.
 *
 * A single revolved "cove" (floor curving seamlessly into a wall) removes every
 * hard horizon line, which is the difference between a render and a photograph.
 * Lighting is a classic three-point patisserie setup plus a warm backlight that
 * doubles as the halo behind the cake.
 */
import {
  LatheGeometry,
  Mesh,
  MeshStandardMaterial,
  MeshBasicMaterial,
  HemisphereLight,
  DirectionalLight,
  AmbientLight,
  CanvasTexture,
  PMREMGenerator,
  EquirectangularReflectionMapping,
  SRGBColorSpace,
  Vector2,
  Color,
  DoubleSide,
  AdditiveBlending,
  PlaneGeometry,
  Group,
} from 'three';
import { glowSprite, shadowSprite, setAnisotropy, haloTexture } from './textures.js';
import { clamp01, lerp, damp } from '../core/easing.js';

const COVE_PROFILE = (() => {
  // (radius, height): flat studio floor, then a soft cove, then a tall wall.
  const pts = [
    [0.0, 0.0],
    [2.2, 0.0],
    [4.2, 0.002],
    [6.0, 0.012],
    [7.4, 0.05],
    [8.5, 0.16],
    [9.5, 0.42],
    [10.5, 0.9],
    [11.4, 1.62],
    [12.3, 2.6],
    [13.2, 3.9],
    [14.1, 5.5],
    [14.9, 7.4],
    [15.6, 9.6],
    [16.1, 12.0],
    [16.4, 15.0],
  ];
  return pts.map(([x, y]) => new Vector2(x, y));
})();

function coveGradient() {
  const c = document.createElement('canvas');
  c.width = 8;
  c.height = 512;
  const ctx = c.getContext('2d');
  const g = ctx.createLinearGradient(0, 512, 0, 0); // v: 0 bottom = floor centre
  g.addColorStop(0.0, '#d8c1a6');
  g.addColorStop(0.1, '#dfcab2');
  g.addColorStop(0.2, '#e7d5bf');
  g.addColorStop(0.32, '#f0e3d2');
  g.addColorStop(0.46, '#f8ede1');
  g.addColorStop(0.62, '#fdf6ec');
  g.addColorStop(1.0, '#fffaf3');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 8, 512);
  const t = new CanvasTexture(c);
  t.colorSpace = SRGBColorSpace;
  t.needsUpdate = true;
  return t;
}

export class Stage {
  constructor(scene, renderer, config) {
    this.scene = scene;
    this.renderer = renderer;
    this.config = config;
    this.palette = config.palette;

    this.root = new Group();
    scene.add(this.root);

    this._buildCove();
    this._buildEnvironment();
    this._buildHalo();
    this._buildLights();
    this._buildContactShadow();

    this.dusk = 0;
    this.finale = 0;
    this.flameLevel = 0;

    this.keyBase = new Color('#fff3e4');
    this.keyWarm = new Color('#ffd6a1');
    this.fillBase = new Color('#e9effa');
    this.rimBase = new Color('#ffe9cd');

    this.coveMap = this.cove.material.map;
    setAnisotropy(renderer, this.coveMap);
  }

  /* ---------------------------------------------------------------- */
  _buildCove() {
    const geo = new LatheGeometry(COVE_PROFILE, 96);
    geo.computeVertexNormals();
    const map = coveGradient();
    this.coveMat = new MeshStandardMaterial({
      map,
      color: 0xffffff,
      roughness: 0.94,
      metalness: 0.0,
      side: DoubleSide,
      dithering: true,
    });
    this.cove = new Mesh(geo, this.coveMat);
    this.cove.receiveShadow = true;
    this.cove.castShadow = false;
    this.cove.frustumCulled = false;
    this.root.add(this.cove);
  }

  /**
   * A tiny painted equirect that becomes the scene environment. Without it,
   * gold, porcelain and satin have nothing to reflect and read as plastic.
   */
  _buildEnvironment() {
    const w = 512;
    const h = 256;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');

    const sky = ctx.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0.0, '#fffdf8');
    sky.addColorStop(0.34, '#fff8ee');
    sky.addColorStop(0.48, '#f8ecdc');
    sky.addColorStop(0.56, '#f2e0c9');
    sky.addColorStop(0.72, '#dcc4a8');
    sky.addColorStop(1.0, '#b9a189');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, w, h);

    // a warm window, upper-left — this is the highlight that lands on the
    // cream and the porcelain
    const win = ctx.createRadialGradient(w * 0.28, h * 0.3, 4, w * 0.28, h * 0.3, w * 0.3);
    win.addColorStop(0, 'rgba(255,250,236,1)');
    win.addColorStop(0.35, 'rgba(255,244,222,0.55)');
    win.addColorStop(1, 'rgba(255,244,222,0)');
    ctx.fillStyle = win;
    ctx.fillRect(0, 0, w, h);

    // cool bounce from the right so metal is not monochrome
    const bounce = ctx.createRadialGradient(w * 0.82, h * 0.46, 4, w * 0.82, h * 0.46, w * 0.26);
    bounce.addColorStop(0, 'rgba(237,242,252,0.5)');
    bounce.addColorStop(1, 'rgba(237,242,252,0)');
    ctx.fillStyle = bounce;
    ctx.fillRect(0, 0, w, h);

    const tex = new CanvasTexture(c);
    tex.mapping = EquirectangularReflectionMapping;
    tex.colorSpace = SRGBColorSpace;
    tex.needsUpdate = true;

    const pmrem = new PMREMGenerator(this.renderer);
    const rt = pmrem.fromEquirectangular(tex);
    this.scene.environment = rt.texture;
    this.envRT = rt;
    if ('environmentIntensity' in this.scene) this.scene.environmentIntensity = 0.9;
    tex.dispose();
    pmrem.dispose();
  }

  _buildHalo() {
    // A wide warm light painted onto the wall behind the cake.
    this.haloMat = new MeshBasicMaterial({
      map: haloTexture(512, 256),
      transparent: true,
      opacity: 0.62,
      blending: AdditiveBlending,
      depthWrite: false,
      color: new Color('#ffdfae'),
    });
    this.halo = new Mesh(new PlaneGeometry(17, 8.5), this.haloMat);
    this.halo.position.set(0, 1.95, -13.2);
    this.halo.renderOrder = -2;
    this.root.add(this.halo);

    // A smaller, hotter core right behind the cake so its silhouette lifts.
    this.haloCoreMat = new MeshBasicMaterial({
      map: glowSprite(256),
      transparent: true,
      opacity: 0.14,
      blending: AdditiveBlending,
      depthWrite: false,
      color: new Color('#ffe2b4'),
    });
    this.haloCore = new Mesh(new PlaneGeometry(9, 9), this.haloCoreMat);
    this.haloCore.position.set(0.1, 1.85, -9.0);
    this.haloCore.renderOrder = -1;
    this.root.add(this.haloCore);

    // a soft warm pool of light on the floor, so the cake sits in a pool of
    // light instead of floating on a flat plane
    this.poolMat = new MeshBasicMaterial({
      map: glowSprite(256),
      transparent: true,
      opacity: 0.2,
      blending: AdditiveBlending,
      depthWrite: false,
      color: new Color('#fff0d4'),
    });
    this.pool = new Mesh(new PlaneGeometry(9.5, 9.5), this.poolMat);
    this.pool.rotation.x = -Math.PI / 2;
    this.pool.position.set(0.15, 0.02, 0.6);
    this.pool.renderOrder = 0;
    this.root.add(this.pool);
  }

  _buildLights() {
    const { shadowMap } = this.config.quality;

    this.hemi = new HemisphereLight(0xfff7ec, 0xead3b8, 0.22);
    this.root.add(this.hemi);

    this.ambient = new AmbientLight(0xfff3e6, 0.08);
    this.root.add(this.ambient);

    // key — upper front-left, the only shadow caster
    this.key = new DirectionalLight(0xfff3e4, 2.45);
    this.key.position.set(-4.6, 7.4, 6.2);
    this.key.target.position.set(0, 1.2, 0);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(shadowMap, shadowMap);
    this.key.shadow.camera.near = 1;
    this.key.shadow.camera.far = 26;
    this.key.shadow.camera.left = -4.6;
    this.key.shadow.camera.right = 4.6;
    this.key.shadow.camera.top = 5.2;
    this.key.shadow.camera.bottom = -3.2;
    this.key.shadow.bias = -0.00022;
    this.key.shadow.normalBias = 0.018;
    this.key.shadow.blurSamples = 16;
    this.root.add(this.key);
    this.root.add(this.key.target);

    // fill — cool, soft, from the right, no shadow
    this.fill = new DirectionalLight(0xeff3fb, 0.18);
    this.fill.position.set(6.2, 3.4, 4.4);
    this.fill.target.position.set(0, 1.1, 0);
    this.root.add(this.fill);
    this.root.add(this.fill.target);

    // rim — behind right, gives the cream a lit edge
    this.rim = new DirectionalLight(0xffe9cd, 0.82);
    this.rim.position.set(3.4, 4.6, -6.4);
    this.rim.target.position.set(0, 1.4, 0);
    this.root.add(this.rim);
    this.root.add(this.rim.target);

    // a very soft frontal bounce so the front face never goes muddy
    this.bounce = new DirectionalLight(0xfff1e2, 0.16);
    this.bounce.position.set(0.4, 1.0, 8.0);
    this.bounce.target.position.set(0, 1.4, 0);
    this.root.add(this.bounce);
    this.root.add(this.bounce.target);

    // candlelight (intensity animated by the show)
    this.flameLight = new DirectionalLight(0xffb877, 0);
    this.flameLight.position.set(0, 4.4, 2.2);
    this.flameLight.target.position.set(0, 1.6, 0);
    this.root.add(this.flameLight);
    this.root.add(this.flameLight.target);
  }

  _buildContactShadow() {
    const mat = new MeshBasicMaterial({
      map: shadowSprite(256),
      transparent: true,
      opacity: 0.5,
      depthWrite: false,
      color: 0x3a2a20,
    });
    this.contact = new Mesh(new PlaneGeometry(5.6, 2.7), mat);
    this.contact.rotation.x = -Math.PI / 2;
    this.contact.position.set(0, 0.008, 0.16);
    this.contact.renderOrder = 1;
    this.root.add(this.contact);

    // a second, tighter, darker pool directly under the foot
    const mat2 = mat.clone();
    mat2.opacity = 0.4;
    this.contact2 = new Mesh(new PlaneGeometry(2.5, 1.3), mat2);
    this.contact2.rotation.x = -Math.PI / 2;
    this.contact2.position.set(0, 0.012, 0.06);
    this.contact2.renderOrder = 1;
    this.root.add(this.contact2);
  }

  /* ---------------------------------------------------------------- */
  setSize(w, h) {
    // taller screens: nudge the halo and lighting plane up a touch
    const portrait = clamp01((1.15 - w / h) / 0.7);
    this.halo.position.y = 2.0 + portrait * 0.5;
    this.haloCore.position.y = 1.9 + portrait * 0.35;
  }

  /**
   * @param show snapshot from sampleShow()
   * @param worldTime seconds, for sub-degree light breathing
   */
  update(show, worldTime, reduced) {
    const duskTarget = show.mood.dusk;
    const finaleTarget = show.mood.finale;
    this.dusk = damp(this.dusk, duskTarget, 3.2, 1 / 60);
    this.finale = damp(this.finale, finaleTarget, 2.4, 1 / 60);

    const glow = show.glow; // 0..1 mean flame level
    this.flameLevel = glow;

    const breath = reduced ? 0 : 1;
    const flicker =
      (Math.sin(worldTime * 2.7) * 0.5 + Math.sin(worldTime * 4.31 + 1.3) * 0.3 + Math.sin(worldTime * 7.9) * 0.2) *
      breath;

    // key: warms and softens as the room leans into candlelight
    this.key.intensity = lerp(2.45, 1.2, this.dusk) * (1 + this.finale * 0.09) + glow * 0.2;
    this.key.color.copy(this.keyBase).lerp(this.keyWarm, this.dusk * 0.85);
    this.fill.intensity = lerp(0.18, 0.08, this.dusk) * (1 + this.finale * 0.2);
    this.hemi.intensity = lerp(0.22, 0.11, this.dusk) + this.finale * 0.07;
    this.rim.intensity = lerp(0.82, 0.72, this.dusk) + this.finale * 0.32;
    this.bounce.intensity = lerp(0.16, 0.05, this.dusk);

    this.flameLight.intensity = glow * (1.45 + flicker * 0.32);
    this.flameLight.color.setRGB(1.0, 0.66, 0.38);

    // backdrop text: during candlelight the room falls back so flames read
    this.haloMat.opacity = lerp(0.5, 0.33, this.dusk) + this.finale * 0.06;
    this.haloCoreMat.opacity = lerp(0.16, 0.24, this.dusk) + glow * 0.06;
    this.haloCoreMat.color.setRGB(1.0, lerp(0.9, 0.78, this.dusk), lerp(0.72, 0.5, this.dusk));
    this.poolMat.opacity = lerp(0.2, 0.09, this.dusk) + this.finale * 0.05;

    const coveTint = lerp(1.0, 0.89, this.dusk);
    this.coveMat.color.setRGB(coveTint, coveTint * lerp(1, 0.94, this.dusk), coveTint * lerp(1, 0.86, this.dusk));

    this.contact.material.opacity = 0.52 - this.dusk * 0.08;
    this.contact2.material.opacity = 0.36 - this.dusk * 0.06;
  }

  /** Exposure / mood for the composer. */
  get exposure() {
    return this.config.quality.exposure * (1 - this.dusk * 0.14 + this.finale * 0.03);
  }

  dispose() {
    this.root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose?.();
      const m = o.material;
      if (m) {
        m.map?.dispose?.();
        m.dispose?.();
      }
    });
    this.scene.remove(this.root);
  }
}
