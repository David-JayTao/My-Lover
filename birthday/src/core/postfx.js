/**
 * postfx.js — a deliberately small pipeline.
 *
 *   scene → HDR target → soft-threshold bloom (¼ res, 2 blurs) → composite
 *
 * The composite does the whole photographic finish in one pass: exposure,
 * ACES filmic curve, sRGB transfer, split-tone warmth, vignette, halation on
 * the flames, 35mm grain and dither so the ivory gradients never band.
 *
 * No EffectComposer, no MSAA resolve chain, four draw calls in total.
 */
import {
  WebGLRenderTarget,
  HalfFloatType,
  UnsignedByteType,
  BufferGeometry,
  Float32BufferAttribute,
  ShaderMaterial,
  Mesh,
  OrthographicCamera,
  LinearFilter,
  ClampToEdgeWrapping,
  Vector2,
  Color,
} from 'three';

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 0.5 + 0.5;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const BRIGHT_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  uniform float uThreshold;
  uniform float uKnee;
  varying vec2 vUv;

  void main() {
    vec3 c = texture2D(tScene, vUv).rgb;
    // Threshold in LINEAR light: only genuinely over-bright pixels (flame
    // cores, metal glints) should bloom — never the ivory studio itself.
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float w = smoothstep(uThreshold, uThreshold + uKnee, l);
    gl_FragColor = vec4(c * w, 1.0);
  }
`;

const BLUR_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D tSrc;
  uniform vec2 uDir;
  varying vec2 vUv;

  void main() {
    // 9-tap gaussian, weights sum to 1
    float w0 = 0.2270270270;
    float w1 = 0.1945945946;
    float w2 = 0.1216216216;
    float w3 = 0.0540540541;
    float w4 = 0.0162162162;
    vec3 sum = texture2D(tSrc, vUv).rgb * w0;
    sum += texture2D(tSrc, vUv + uDir * 1.0).rgb * w1;
    sum += texture2D(tSrc, vUv - uDir * 1.0).rgb * w1;
    sum += texture2D(tSrc, vUv + uDir * 2.0).rgb * w2;
    sum += texture2D(tSrc, vUv - uDir * 2.0).rgb * w2;
    sum += texture2D(tSrc, vUv + uDir * 3.0).rgb * w3;
    sum += texture2D(tSrc, vUv - uDir * 3.0).rgb * w3;
    sum += texture2D(tSrc, vUv + uDir * 4.0).rgb * w4;
    sum += texture2D(tSrc, vUv - uDir * 4.0).rgb * w4;
    gl_FragColor = vec4(sum, 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D tScene;
  uniform sampler2D tBloom;
  uniform float uBloom;
  uniform float uExposure;
  uniform float uVignette;
  uniform float uGrain;
  uniform float uTime;
  uniform float uCA;
  uniform float uContrast;
  uniform float uSaturation;
  uniform float uWarmth;
  uniform float uDusk;
  uniform vec2 uResolution;
  varying vec2 vUv;

  const mat3 ACESIn = mat3(
    vec3(0.59719, 0.07600, 0.02840),
    vec3(0.35458, 0.90834, 0.13383),
    vec3(0.04823, 0.01566, 0.83777)
  );
  const mat3 ACESOut = mat3(
    vec3(1.60475, -0.10208, -0.00327),
    vec3(-0.53108, 1.10813, -0.07276),
    vec3(-0.07367, -0.00605, 1.07602)
  );

  vec3 acesFitted(vec3 color) {
    color = ACESIn * color;
    vec3 a = color * (color + 0.0245786) - 0.000090537;
    vec3 b = color * (0.983729 * color + 0.4329510) + 0.238081;
    color = ACESOut * (a / b);
    return clamp(color, 0.0, 1.0);
  }

  vec3 linearToSRGB(vec3 c) {
    c = max(c, 0.0);
    return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
  }

  float hash(vec2 p) {
    p = fract(p * vec2(443.897, 441.423));
    p += dot(p, p.yx + 19.19);
    return fract((p.x + p.y) * p.x);
  }

  void main() {
    vec2 uv = vUv;
    vec2 centered = uv - 0.5;

    // ---- lens: a whisper of chromatic aberration, only toward the corners
    vec2 off = centered * uCA * (0.35 + dot(centered, centered) * 2.4);
    vec3 col;
    col.r = texture2D(tScene, uv + off).r;
    col.g = texture2D(tScene, uv).g;
    col.b = texture2D(tScene, uv - off).b;

    // ---- bloom (already blurred, half-precision friendly)
    vec3 bloom = texture2D(tBloom, uv).rgb;
    col += bloom * uBloom;

    // ---- exposure + filmic curve
    col *= uExposure;
    col = acesFitted(col);
    col = linearToSRGB(col);

    // ---- split tone: warm highlights, cool-neutral shadows
    float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
    col = mix(col, col * vec3(1.028, 0.998, 0.962), uWarmth * 8.0);
    col += vec3(0.012, 0.006, 0.0) * smoothstep(0.55, 1.0, lum) * 0.5;

    // ---- gentle S-curve then saturation
    col = (col - 0.5) * uContrast + 0.5;
    col = mix(vec3(lum), col, uSaturation);

    // candlelight: press the shadows toward warm amber
    col = mix(col, col * vec3(1.045, 0.925, 0.80) + vec3(0.016, 0.007, 0.0), uDusk * 0.3);

    // ---- vignette: a soft falloff, never a dark box
    float r2 = dot(centered, centered);
    float vig = smoothstep(0.16, 0.92, r2 * 1.55);
    col *= mix(vec3(1.0), vec3(0.93, 0.90, 0.87), uVignette * vig);

    // ---- grain: strongest in the midtones, quiet in the highlights
    float g = hash(uv * uResolution * 0.72 + fract(uTime) * 37.7) - 0.5;
    col += g * uGrain * (0.35 + 0.65 * (1.0 - smoothstep(0.35, 1.0, lum)));

    // ---- dither so the ivory gradients stay clean at 8 bits
    col += (hash(uv * uResolution + 11.3) - 0.5) / 255.0;

    gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
  }
`;

export class PostFX {
  constructor(renderer, scene, camera, config) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.config = config;
    this.q = config.quality;

    const gl = renderer.getContext();
    const hdr = renderer.capabilities.isWebGL2 || gl.getExtension('EXT_color_buffer_half_float');
    this.hdrType = hdr ? HalfFloatType : UnsignedByteType;

    const opts = {
      type: this.hdrType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      wrapS: ClampToEdgeWrapping,
      wrapT: ClampToEdgeWrapping,
      depthBuffer: true,
      stencilBuffer: false,
      samples: 0,
    };

    this.rtScene = new WebGLRenderTarget(1, 1, opts);
    this.rtBright = new WebGLRenderTarget(1, 1, { ...opts, depthBuffer: false, samples: 0 });
    this.rtBlurA = new WebGLRenderTarget(1, 1, { ...opts, depthBuffer: false, samples: 0 });
    this.rtBlurB = new WebGLRenderTarget(1, 1, { ...opts, depthBuffer: false, samples: 0 });

    const geo = new BufferGeometry();
    geo.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.quad = new Mesh(geo, null);
    this.quad.frustumCulled = false;
    this.quadCam = new OrthographicCamera(-1, 1, 1, -1, 0, 1);

    this.brightMat = new ShaderMaterial({
      uniforms: { tScene: { value: null }, uThreshold: { value: 0.9 }, uKnee: { value: 0.28 } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BRIGHT_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.blurMat = new ShaderMaterial({
      uniforms: { tSrc: { value: null }, uDir: { value: new Vector2(0.001, 0) } },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
    });
    this.compositeMat = new ShaderMaterial({
      uniforms: {
        tScene: { value: null },
        tBloom: { value: null },
        uBloom: { value: 0.3 },
        uExposure: { value: 1.0 },
        uVignette: { value: 0.19 },
        uGrain: { value: 0.02 },
        uTime: { value: 0 },
        uCA: { value: 0.0007 },
        uContrast: { value: 1.045 },
        uSaturation: { value: 1.055 },
        uWarmth: { value: 0.014 },
        uDusk: { value: 0 },
        uResolution: { value: new Vector2(1, 1) },
      },
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: COMPOSITE_FRAG,
      depthTest: false,
      depthWrite: false,
    });

    this.initialised = false;
  }

  setSize(w, h, dpr) {
    const W = Math.max(1, Math.round(w * dpr));
    const H = Math.max(1, Math.round(h * dpr));
    this.rtScene.setSize(W, H);

    const scale = this.q.bloom.scale;
    const bw = Math.max(2, Math.round(W * scale));
    const bh = Math.max(2, Math.round(H * scale));
    this.rtBright.setSize(bw, bh);
    this.rtBlurA.setSize(bw, bh);
    this.rtBlurB.setSize(bw, bh);

    this.compositeMat.uniforms.uResolution.value.set(W, H);
    this.bloomW = bw;
    this.bloomH = bh;
    this.width = W;
    this.height = H;
    this.initialised = true;
  }

  update(time, show) {
    const dusk = show.mood.dusk;
    const b = this.q.bloom;
    const g = this.q.grade;
    const u = this.compositeMat.uniforms;
    u.uTime.value = time;
    u.uBloom.value = b.base + (b.lit - b.base) * dusk;
    u.uDusk.value = dusk;
    u.uVignette.value = g.vignette + dusk * 0.05;
    u.uGrain.value = g.grain;
    u.uCA.value = g.chromatic;
    u.uContrast.value = g.contrast;
    u.uSaturation.value = g.saturation - dusk * 0.02;
    u.uWarmth.value = g.warmth;
    u.uExposure.value = this.q.exposure * (1 - dusk * 0.13 + show.mood.finale * 0.02);

    this.brightMat.uniforms.uThreshold.value = b.threshold;
    this.brightMat.uniforms.uKnee.value = b.knee ?? 0.28;
  }

  _pass(material, target) {
    this.quad.material = material;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quad, this.quadCam);
  }

  render() {
    const r = this.renderer;

    r.setRenderTarget(this.rtScene);
    r.clear();
    r.render(this.scene, this.camera);

    // bright pass at quarter resolution
    this.brightMat.uniforms.tScene.value = this.rtScene.texture;
    this._pass(this.brightMat, this.rtBright);

    // two separable blurs, widening each time
    const dir = this.blurMat.uniforms.uDir.value;
    this.blurMat.uniforms.tSrc.value = this.rtBright.texture;
    dir.set(1 / this.bloomW, 0);
    this._pass(this.blurMat, this.rtBlurA);
    this.blurMat.uniforms.tSrc.value = this.rtBlurA.texture;
    dir.set(0, 1 / this.bloomH);
    this._pass(this.blurMat, this.rtBlurB);
    this.blurMat.uniforms.tSrc.value = this.rtBlurB.texture;
    dir.set((1.8 / this.bloomW), 0);
    this._pass(this.blurMat, this.rtBlurA);
    this.blurMat.uniforms.tSrc.value = this.rtBlurA.texture;
    dir.set(0, 1.8 / this.bloomH);
    this._pass(this.blurMat, this.rtBlurB);

    // composite to screen
    this.compositeMat.uniforms.tScene.value = this.rtScene.texture;
    this.compositeMat.uniforms.tBloom.value = this.rtBlurB.texture;
    this.quad.material = this.compositeMat;
    r.setRenderTarget(null);
    r.render(this.quad, this.quadCam);
  }

  dispose() {
    this.rtScene.dispose();
    this.rtBright.dispose();
    this.rtBlurA.dispose();
    this.rtBlurB.dispose();
    this.brightMat.dispose();
    this.blurMat.dispose();
    this.compositeMat.dispose();
    this.quad.geometry.dispose();
  }
}
