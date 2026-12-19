/**
 * birthday-for-baby — the one file you need to edit.
 *
 * Every personal decision lives here: the date, every visible line of copy,
 * the palette, the cake recipe, the pacing, the camera. Scene code never
 * hard-codes a sentence or a colour.
 *
 * After changing copy, run `npm run fonts` once so the subset Chinese
 * typeface contains the new glyphs (system serif is the fallback meanwhile).
 */

export const CONFIG = {
  /* ------------------------------------------------------------------ *
   * 1. The day — counted in the visitor's own local time
   * ------------------------------------------------------------------ */
  birthday: {
    year: 2026,
    month: 12, // 1–12
    day: 20,
  },

  /* ------------------------------------------------------------------ *
   * 2. Copy — warm, restrained, never invented biography
   * ------------------------------------------------------------------ */
  copy: {
    entry: {
      kicker: 'A LITTLE CAKE, MADE WITH LOVE',
      title: 'For My Sweetest Baby',
      subtitle: '给乖宝贝的一份小小惊喜',
      open: '打开',
      openSub: 'OPEN YOUR LITTLE SURPRISE',
      hint: '点击打开 · 建议全屏观看',
      date: 'DECEMBER 20, 2026',
      countdownLabel: '距离 12 月 20 日，还有',
      countdownToday: '今天，就是你的生日',
      countdownPast: '12 月 20 日 · 2026',
      countdownPastSub: '生日快乐，乖宝贝',
    },
    stage: {
      kicker: 'MADE WITH LOVE · 12.20',
      caption: '一点点奶油，一点点草莓，和很多很多喜欢。',
      lightCta: '点亮生日蜡烛',
      lightSub: 'LIGHT THE CANDLES',
    },
    lit: {
      wish: '许个愿望吧。',
      wishSub: 'Make a wish, my love.',
      hint: '烛光会替你，把心愿悄悄藏好。',
      blowCta: '吹灭蜡烛',
      blowSub: 'BLOW OUT THE CANDLES',
    },
    finale: {
      kicker: 'HAPPY BIRTHDAY',
      title: '生日快乐，乖宝贝。',
      wish1: '愿新的一岁，所有美好都如期而至。',
      wish2: '今天所有的甜，都属于你。',
      signature: 'A little cake, made with love.',
      date: '12 · 20 · 2026',
      today: '今天 · 12 月 20 日',
      replay: '再看一次',
      replaySub: 'REPLAY',
      footer: 'FOR YOU, ALWAYS',
      // 终章左侧的手写信：一行一个 <p>，逐字保留原文、标点与换行，不要改动。
      letter: [
        '我最亲爱的宝贝，我的小天使',
        '我的小太阳，我的未来',
        '我感激20年前的这一天，因为从这天起，世界上有了我最爱的人！',
        '我从未想过也从未奢求过会有这样一个人如此深刻地走进我的生命，成为我的生命。',
        '目之所及，皆是你',
        '心之所向，称为你。',
        '我的宝贝，你知道吗？我时常好心疼好心疼你',
        '我要紧紧抱住你，我要一直陪着你，我要你一直依赖我。',
        '亲爱的宝贝，我的宝贝，生日快乐！！',
        '超级开心陪你一起过的第一个生日捏！',
        '宝宝放心，还有十个，一百个！！',
        '宝贝，今天见！！',
      ],
    },
    ui: {
      soundOn: '打开声音',
      soundOff: '关闭声音',
      fullscreen: '全屏观看',
      sceneLabel: '生日蛋糕场景',
      loading: '正在准备一点点甜',
    },
    countdownUnits: [
      { key: 'days', en: 'Days', cn: '天' },
      { key: 'hours', en: 'Hours', cn: '时' },
      { key: 'minutes', en: 'Minutes', cn: '分' },
      { key: 'seconds', en: 'Seconds', cn: '秒' },
    ],
  },

  /* ------------------------------------------------------------------ *
   * 3. Palette — high-key patisserie: ivory, vanilla, peach, a little sage
   *    (Values are CSS strings; the 3D scene tints them slightly warmer.)
   * ------------------------------------------------------------------ */
  palette: {
    // paper + air
    paper: '#fffdf9',
    ivory: '#fdf6ec',
    cream: '#faf1e4',
    vanilla: '#f6e8d4',
    butter: '#f3e1c0',
    // blush
    peach: '#f4cdb6',
    apricot: '#efc0a2',
    strawberry: '#d0566b',
    strawberryDeep: '#b23f55',
    rose: '#e79aa6',
    // quiet green
    sage: '#a9bb9c',
    sageDeep: '#7f9670',
    // metal + ink
    gold: '#c7a469',
    goldSoft: '#e6cda6',
    goldDeep: '#a2824c',
    ink: '#3a302b',
    inkSoft: '#6f6058',
    muted: '#9c8b80',
    // stage
    wallTop: '#fffdf9',
    wallMid: '#fdf3e6',
    horizon: '#f7e4ce',
    floor: '#f8eedf',
    haze: '#ffe9c6',
    flame: '#ffc074',
    flameCore: '#fff6da',
    smoke: '#c9bcb0',
  },

  /* ------------------------------------------------------------------ *
   * 4. Camera — a slow product film, never a game camera
   * ------------------------------------------------------------------ */
  camera: {
    fov: 30,
    portraitFov: 43,
    near: 0.1,
    far: 120,
    // Where the lens rests for each beat (world units, cake ≈ 2.6 tall).
    entry: { pos: [0.0, 2.86, 9.9], look: [0.0, 1.52, 0.0] },
    hero: { pos: [0.06, 2.64, 7.95], look: [0.0, 1.32, 0.0] },
    // During the reveal the lens travels from this close, low pose out to hero.
    revealStart: { pos: [0.0, 2.0, 6.4], look: [0.0, 1.15, 0.0] },
    finale: { pos: [-1.05, 2.68, 8.25], look: [-1.3, 1.32, 0.0] },
    portraitPull: 1.12, // extra distance on tall screens
    portraitLift: 0.2, // and a little more height
    drift: 0.02, // sub-degree breathing, not camera shake
    parallax: 0.085,
    dragLimit: 0.3, // radians the cake may be turned by hand
  },

  /* ------------------------------------------------------------------ *
   * 5. The cake — a two-tier buttercream cake on a porcelain stand
   * ------------------------------------------------------------------ */
  cake: {
    standTop: 0.46, // world height of the plate surface
    tiers: [
      {
        radius: 1.2,
        height: 0.98,
        color: 'ivoryCream',
        side: 96,
        shellCount: 46,
        shellSize: 0.05,
      },
      {
        radius: 0.84,
        height: 0.82,
        color: 'blushCream',
        side: 80,
        shellCount: 36,
        shellSize: 0.042,
      },
    ],
    candles: [
      { x: -0.32, z: 0.16, h: 0.5, r: 0.03, color: '#eed6ab', tilt: -0.03 },
      { x: -0.15, z: -0.17, h: 0.6, r: 0.029, color: '#e5a89c', tilt: 0.026 },
      { x: 0.03, z: 0.1, h: 0.44, r: 0.031, color: '#f0dcc0', tilt: -0.014 },
      { x: 0.2, z: -0.16, h: 0.56, r: 0.029, color: '#b6c7a4', tilt: 0.038 },
      { x: 0.36, z: 0.13, h: 0.48, r: 0.028, color: '#ecbda6', tilt: -0.026 },
    ],
    // Garnish sits on the exposed ledge of the bottom tier + the top surface.
    berries: [
      { tier: 1, angle: 0.62, radius: 0.72, scale: 1.0, kind: 'strawberry' },
      { tier: 1, angle: 1.16, radius: 0.7, scale: 0.82, kind: 'blueberryCluster' },
      { tier: 1, angle: 2.28, radius: 0.74, scale: 0.9, kind: 'raspberry' },
      { tier: 1, angle: 4.14, radius: 0.72, scale: 1.02, kind: 'strawberry' },
      { tier: 0, angle: -0.55, radius: 0.58, scale: 1.04, kind: 'strawberry' },
      { tier: 0, angle: -1.05, radius: 0.5, scale: 0.78, kind: 'raspberry' },
      { tier: 0, angle: 1.75, radius: 0.52, scale: 0.8, kind: 'blueberryCluster' },
      { tier: 0, angle: 2.35, radius: 0.4, scale: 0.72, kind: 'blueberryCluster' },
    ],
    // Cream rosettes on the ledge / top, angles in radians.
    rosettes: [
      { tier: 1, angle: 0.16, radius: 0.66, scale: 0.85 },
      { tier: 1, angle: 0.95, radius: 0.62, scale: 0.7 },
      { tier: 1, angle: 3.2, radius: 0.68, scale: 0.8 },
      { tier: 0, angle: -0.15, radius: 0.5, scale: 0.95 },
      { tier: 0, angle: 2.0, radius: 0.46, scale: 0.7 },
    ],
    ribbon: { tier: 0, y: 0.5, height: 0.075, color: '#efc0ae' },
  },

  /* ------------------------------------------------------------------ *
   * 6. Timing (seconds) — the film's metronome
   * ------------------------------------------------------------------ */
  timing: {
    reveal: 7.4,
    light: 3.2,
    blow: 4.2,
  },

  /* ------------------------------------------------------------------ *
   * 7. Rendering / quality
   * ------------------------------------------------------------------ */
  quality: {
    maxDPR: 1.9,
    pixelBudget: 1920 * 1080 * 2.1,
    shadowMap: 2048,
    exposure: 0.8,
    bloom: {
      base: 0.2,
      lit: 0.42,
      scale: 0.34, // bloom resolution vs. canvas
      radius: 1.15,
      threshold: 1.02,
      knee: 0.55,
    },
    grade: {
      vignette: 0.24,
      grain: 0.02,
      chromatic: 0.0007,
      contrast: 1.08,
      saturation: 1.06,
      warmth: 0.016,
    },
  },
};

/** Extra glyphs used by live countdowns / dates — kept out of the copy object. */
export const FONT_EXTRAS =
  '0123456789:.,·—-—ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz 今天还有距离年月日时分秒已';

export default CONFIG;
