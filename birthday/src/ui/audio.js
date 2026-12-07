/**
 * A tiny, entirely synthesised sound world. No recordings, no autoplay:
 * the AudioContext is created only after the visitor asks for sound.
 */
export class Sound {
  constructor() {
    this.enabled = false;
    this.ctx = null;
    this.master = null;
    this.reverb = null;
    this.timer = null;
    this.noteIndex = 0;
  }

  _ensure() {
    if (this.ctx) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    this.ctx = ctx;

    this.master = ctx.createGain();
    this.master.gain.value = 0.0001;
    this.master.connect(ctx.destination);

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -22;
    compressor.knee.value = 24;
    compressor.ratio.value = 3;
    compressor.attack.value = 0.01;
    compressor.release.value = 0.35;
    compressor.connect(this.master);

    this.bus = ctx.createGain();
    this.bus.gain.value = 0.55;
    this.bus.connect(compressor);

    // a small, warm room
    const len = Math.floor(ctx.sampleRate * 2.1);
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const t = i / len;
        d[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, 3.2) * (0.5 - t * 0.28);
      }
    }
    this.reverb = ctx.createConvolver();
    this.reverb.buffer = ir;
    const rg = ctx.createGain();
    rg.gain.value = 0.35;
    this.reverb.connect(rg);
    rg.connect(this.bus);
  }

  async setEnabled(on) {
    if (on) {
      this._ensure();
      if (!this.ctx) return false;
      await this.ctx.resume();
      this.enabled = true;
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setValueAtTime(Math.max(this.master.gain.value, 0.0001), now);
      this.master.gain.exponentialRampToValueAtTime(0.28, now + 1.6);
      this._startAmbient();
      return true;
    }
    this.enabled = false;
    if (this.ctx && this.master) {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setValueAtTime(this.master.gain.value, now);
      this.master.gain.exponentialRampToValueAtTime(0.0001, now + 0.9);
      clearInterval(this.timer);
      this.timer = null;
    }
    return false;
  }

  _startAmbient() {
    clearInterval(this.timer);
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66];
    this.timer = setInterval(() => {
      if (!this.enabled || this.ctx.state !== 'running') return;
      const n = scale[this.noteIndex % scale.length];
      this.noteIndex += Math.random() > 0.72 ? 2 : 1;
      if (Math.random() < 0.28) return;
      this._bell(n, 0.018, 4.2, 0.15);
      if (Math.random() < 0.25) this._bell(n / 2, 0.01, 5, 0.08);
    }, 2300);
  }

  _bell(freq, gain = 0.03, decay = 3, pan = 0) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const out = ctx.createGain();
    out.gain.value = gain;
    const p = ctx.createStereoPanner?.();
    if (p) {
      p.pan.value = pan;
      out.connect(p);
      p.connect(this.bus);
    } else out.connect(this.bus);
    out.connect(this.reverb);

    for (const [type, mul, amp] of [
      ['sine', 1, 1],
      ['triangle', 2.01, 0.16],
      ['sine', 3.01, 0.08],
    ]) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq * mul;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain * amp, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + decay);
      o.connect(g);
      g.connect(out);
      o.start(t);
      o.stop(t + decay + 0.1);
    }
  }

  _brush(duration = 1.4, gain = 0.06) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const len = Math.floor(ctx.sampleRate * duration);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      const k = i / len;
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - k, 1.7);
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = 0.9;
    bp.frequency.setValueAtTime(1400, t);
    bp.frequency.exponentialRampToValueAtTime(280, t + duration);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + 0.12);
    g.gain.exponentialRampToValueAtTime(0.0001, t + duration);
    src.connect(bp);
    bp.connect(g);
    g.connect(this.bus);
    g.connect(this.reverb);
    src.start(t);
  }

  /* ------------------------ little cues ------------------------ */
  begin() {
    if (!this.enabled) return;
    this._bell(659.25, 0.035, 3.6, -0.2);
    this._bell(783.99, 0.022, 4, 0.25);
    this._brush(1.6, 0.025);
  }

  candlesLit() {
    if (!this.enabled) return;
    const notes = [523.25, 587.33, 659.25, 783.99, 880.0];
    notes.forEach((n, i) => {
      setTimeout(() => this._bell(n, 0.03, 3.2, (i - 2) * 0.22), i * 150);
    });
  }

  blow() {
    if (!this.enabled) return;
    this._brush(1.5, 0.07);
    setTimeout(() => {
      this._bell(392.0, 0.026, 4.2, -0.1);
      this._bell(523.25, 0.022, 4.6, 0.1);
      this._bell(659.25, 0.018, 5, 0.2);
    }, 420);
  }

  finale() {
    if (!this.enabled) return;
    [523.25, 659.25, 783.99, 1046.5].forEach((n, i) => {
      setTimeout(() => this._bell(n, 0.024, 4.6, -0.2 + i * 0.14), i * 260);
    });
  }

  replay() {
    if (!this.enabled) return;
    this._bell(392, 0.02, 2.4, 0);
    this._brush(0.9, 0.022);
  }

  dispose() {
    clearInterval(this.timer);
    this.ctx?.close();
  }
}
