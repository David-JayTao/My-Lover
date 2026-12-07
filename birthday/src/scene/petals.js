/**
 * petals.js — the air in the room.
 *
 * Three thin layers give the shot depth without stealing attention:
 *   1. a few soft rose petals, slightly out of focus, drifting slowly
 *   2. gold sugar dust, glinting in the key light
 *   3. large foreground bokeh discs that sit between lens and cake
 *
 * All of it is additive/transparent, depth-write-free and billboarded, so it
 * costs almost nothing and never fights the cake for the eye.
 */
import {
  Group,
  Mesh,
  InstancedMesh,
  PlaneGeometry,
  MeshBasicMaterial,
  AdditiveBlending,
  Color,
  Matrix4,
  Quaternion,
  Vector3,
  Euler,
} from 'three';
import { petalSprite, glowSprite } from './textures.js';
import { clamp01, lerp } from '../core/easing.js';

function mulberry32(a) {
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PETAL_COUNT = 15;
const DUST_COUNT = 40;
const BOKEH_COUNT = 0;

export class Petals {
  constructor(scene, { reduced = false } = {}) {
    this.reduced = reduced;
    this.root = new Group();
    this.root.frustumCulled = false;
    scene.add(this.root);

    this.rng = mulberry32(20261220);
    const rng = this.rng;

    // ---- petals
    const petalGeo = new PlaneGeometry(1, 1);
    this.petals = [];
    const petalColors = ['#f8d9d2', '#f6cfc8', '#fbe6dd', '#f3c6c4'];
    for (let i = 0; i < PETAL_COUNT; i++) {
      const mat = new MeshBasicMaterial({
        map: petalSprite(128, i % 3),
        transparent: true,
        depthWrite: false,
        opacity: 0,
        color: new Color(petalColors[i % petalColors.length]),
        side: 2,
      });
      const mesh = new Mesh(petalGeo, mat);
      const scale = 0.062 + rng() * 0.075;
      mesh.scale.setScalar(scale);
      mesh.renderOrder = 3;
      const p = {
        mesh,
        scale,
        home: new Vector3(
          (rng() - 0.5) * 7.4,
          0.5 + rng() * 3.6,
          -2.6 + rng() * 4.2
        ),
        phase: rng() * Math.PI * 2,
        speed: 0.035 + rng() * 0.07,
        sway: 0.14 + rng() * 0.24,
        spin: (rng() - 0.5) * 0.5,
        blur: i % 3 === 0,
      };
      if (p.blur) {
        p.mesh.material.opacity = 0.34;
        p.mesh.scale.multiplyScalar(1.5);
      }
      this.petals.push(p);
      this.root.add(mesh);
    }

    // ---- gold dust
    this.dustMat = new MeshBasicMaterial({
      map: glowSprite(256),
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      color: new Color('#ffdca8'),
      opacity: 0,
    });
    this.dust = new InstancedMesh(new PlaneGeometry(1, 1), this.dustMat, DUST_COUNT);
    this.dust.frustumCulled = false;
    this.dust.renderOrder = 2;
    this.dustData = [];
    for (let i = 0; i < DUST_COUNT; i++) {
      this.dustData.push({
        x: (rng() - 0.5) * 8.2,
        y: rng() * 4.2,
        z: -3.4 + rng() * 5.4,
        size: 0.03 + rng() * 0.085,
        speed: 0.02 + rng() * 0.09,
        phase: rng() * Math.PI * 2,
      });
    }
    this.root.add(this.dust);

    // ---- foreground bokeh
    this.bokeh = [];
    const bokehColors = ['#ffe6c8', '#ffe9d8', '#fbd9cf', '#fff2df'];
    for (let i = 0; i < BOKEH_COUNT; i++) {
      const mat = new MeshBasicMaterial({
        map: glowSprite(256),
        transparent: true,
        depthWrite: false,
        opacity: 0,
        blending: AdditiveBlending,
        color: new Color(bokehColors[i % bokehColors.length]),
      });
      const mesh = new Mesh(new PlaneGeometry(1, 1), mat);
      const x = (rng() - 0.5) * 9.5;
      const y = 0.4 + rng() * 3.4;
      mesh.position.set(x, y, 2.4 + rng() * 2.2);
      mesh.scale.setScalar(0.9 + rng() * 1.5);
      mesh.renderOrder = 8;
      this.bokeh.push({ mesh, phase: rng() * 6.28, baseX: x, baseY: y, amp: 0.06 + rng() * 0.1 });
      this.root.add(mesh);
    }

    this._m = new Matrix4();
    this._q = new Quaternion();
    this._p = new Vector3();
    this._s = new Vector3();
    this._e = new Euler();
  }

  update(show, worldTime, camera) {
    const visible = show.phase !== 'entry' ? 1 : 0.55;
    const petalLevel = clamp01(show.petals) * visible;
    const rng = this.rng;
    const t = worldTime;
    const reduced = this.reduced;

    // petals
    this.petals.forEach((p, i) => {
      const m = p.mesh;
      const t2 = t * p.speed + p.phase;
      const drift = reduced ? 0 : 1;
      const sway = Math.sin(t2 * 1.7) * p.sway * drift;
      const rise = ((t2 * 0.4) % 1.6) * 0.12;
      m.position.set(
        p.home.x + Math.sin(t2 * 0.6) * 0.5 * drift + sway * 0.3,
        p.home.y + Math.sin(t2 * 0.9 + 1.2) * 0.22 * drift - rise,
        p.home.z + Math.cos(t2 * 0.7) * 0.35 * drift
      );
      m.rotation.z = (reduced ? 0 : t2 * p.spin * 2.4) + p.phase;
      m.rotation.x = Math.sin(t2 * 0.8) * 0.5;
      if (camera) m.quaternion.copy(camera.quaternion).multiply(new Quaternion().setFromEuler(new Euler(0, 0, m.rotation.z)));
      // fade in on reveal, bloom during the celebration
      const base = p.blur ? 0.26 : 0.46;
      m.material.opacity = (base + petalLevel * 0.3) * visible * (0.8 + Math.sin(t2 * 1.3) * 0.12);
      m.scale.setScalar(p.scale * (1 + petalLevel * 0.18));
    });

    // dust
    this.dustMat.opacity = (0.32 + petalLevel * 0.35) * visible * (show.mood.dusk > 0.2 ? 0.8 : 1);
    if (camera) {
      const camQ = camera.quaternion;
      this.dustData.forEach((d, i) => {
        const tt = t * d.speed + d.phase;
        const y = ((d.y + t * 0.055) % 4.6) + 0.2;
        const x = d.x + Math.sin(tt * 1.3) * 0.24;
        this._p.set(x, y, d.z);
        this._q.copy(camQ);
        const twinkle = 0.6 + Math.sin(t * 2.1 + d.phase * 5.1) * 0.4;
        this._s.setScalar(d.size * (0.7 + twinkle * 0.6));
        this._m.compose(this._p, this._q, this._s);
        this.dust.setMatrixAt(i, this._m);
      });
      this.dust.instanceMatrix.needsUpdate = true;
    }

    // bokeh — always on, they are the lens
    this.bokeh.forEach((b, i) => {
      const m = b.mesh;
      const k = reduced ? 0 : 1;
      m.position.x = b.baseX + Math.sin(t * 0.09 + b.phase) * b.amp * 6 * k;
      m.position.y = b.baseY + Math.cos(t * 0.07 + b.phase) * b.amp * 4 * k;
      m.material.opacity = 0.045 + visible * 0.03 + Math.sin(t * 0.13 + b.phase) * 0.012;
      if (camera) m.quaternion.copy(camera.quaternion);
    });
  }
}
