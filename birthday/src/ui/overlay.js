/**
 * overlay.js — all DOM. No three.js here, and no animation that CSS can do.
 *
 * The stage machine calls sync(show) once a frame with a plain snapshot; this
 * class only flips classes and writes text when it actually changed.
 */
import CONFIG from '../config.js';

const C = CONFIG.copy;

export class Overlay {
  constructor() {
    this.el = {
      app: document.getElementById('app'),
      entry: document.getElementById('entry'),
      entryStart: document.getElementById('entryStart'),
      chrome: document.getElementById('chrome'),
      soundBtn: document.getElementById('soundBtn'),
      fsBtn: document.getElementById('fsBtn'),
      wish: document.getElementById('wish'),
      caption: document.getElementById('caption'),
      wishHint: document.getElementById('wishHint'),
      actions: document.getElementById('actions'),
      lightBtn: document.getElementById('lightBtn'),
      blowBtn: document.getElementById('blowBtn'),
      finale: document.getElementById('finale'),
      replayBtn: document.getElementById('replayBtn'),
      fallback: document.getElementById('fallback'),
      curtain: document.getElementById('curtain'),
      live: document.getElementById('liveRegion'),
      countdown: document.getElementById('countdown'),
      countdownLabel: document.getElementById('countdownLabel'),
      dateLine: document.querySelector('.entry__date'),
      title: document.querySelector('.title'),
      sub: document.querySelector('.entry__sub'),
      hintEl: document.querySelector('.entry__hint'),
    };

    this.callbacks = {};
    this._captionText = null;
    this._hintText = null;
    this._wishOn = null;
    this._finaleOn = null;
    this._phase = null;
    this._patched = false;

    this._bind();
    this._applyCopy();
    this.nowOverride = null;
    this.updateCountdown();
    this._timer = setInterval(() => this.updateCountdown(), 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearInterval(this._timer);
        this._timer = null;
      } else if (!this._timer) {
        this._timer = setInterval(() => this.updateCountdown(), 1000);
        this.updateCountdown();
      }
    });
  }

  /* ---------------------------------------------------------------- */
  _bind() {
    this.el.entryStart?.addEventListener('click', () => this.callbacks.onStart?.());
    this.el.lightBtn?.addEventListener('click', () => this.callbacks.onPrimary?.('light'));
    this.el.blowBtn?.addEventListener('click', () => this.callbacks.onPrimary?.('blow'));
    this.el.replayBtn?.addEventListener('click', () => this.callbacks.onReplay?.());
    this.el.soundBtn?.addEventListener('click', () => this.callbacks.onSoundToggle?.());
    this.el.fsBtn?.addEventListener('click', () => this.callbacks.onFullscreen?.());
  }

  /** Pull every string from config so index.html never duplicates copy. */
  _applyCopy() {
    document.title = `${C.entry.title} · 12.20`;
    const set = (node, text) => {
      if (node && text != null && node.textContent.trim() !== text) node.textContent = text;
    };

    // the title is two lines: everything but the last word, then the last word
    const titleEl = document.querySelector('.title');
    if (titleEl) {
      const words = C.entry.title.split(' ');
      const last = words.pop();
      set(titleEl.querySelector('.title__line'), words.join(' '));
      set(titleEl.querySelector('.title__line--em'), last);
    }
    set(document.querySelector('.entry__sub'), C.entry.subtitle);

    set(this.el.countdownLabel, C.entry.countdownLabel);
    set(this.el.dateLine, C.entry.date);
    const hintParts = C.entry.hint.split('·');
    const hintLines = document.querySelectorAll('.entry__hint-line');
    if (hintLines[0]) set(hintLines[0], hintParts[0].trim());
    if (hintLines[1]) set(hintLines[1], (hintParts[1] || '').trim());
    set(document.querySelector('.entry .kicker span:nth-child(2)'), C.entry.kicker);

    set(document.querySelector('.brand__text'), C.stage.kicker);
    set(document.querySelector('.wish__title'), C.lit.wish);
    set(document.querySelector('.wish__sub'), C.lit.wishSub);

    const lightLabel = this.el.lightBtn?.querySelector('.btn__label');
    const lightSub = this.el.lightBtn?.querySelector('.btn__sub');
    set(lightLabel, C.stage.lightCta);
    set(lightSub, C.stage.lightSub);
    const blowLabel = this.el.blowBtn?.querySelector('.btn__label');
    const blowSub = this.el.blowBtn?.querySelector('.btn__sub');
    set(blowLabel, C.lit.blowCta);
    set(blowSub, C.lit.blowSub);

    set(document.querySelector('.finale .kicker span:nth-child(2)'), C.finale.kicker);
    // keep the two-line finale title from config
    const finTitle = document.querySelector('.finale__title');
    if (finTitle) {
      finTitle.innerHTML = '';
      const parts = C.finale.title.split('，');
      finTitle.append(document.createTextNode(parts[0] + '，'));
      finTitle.append(document.createElement('br'));
      finTitle.append(document.createTextNode(parts[1] ?? ''));
    }
    const wishes = document.querySelectorAll('.finale__wish');
    set(wishes[0], C.finale.wish1);
    set(wishes[1], C.finale.wish2);
    set(document.querySelector('.finale__date'), C.finale.date);
    set(document.querySelector('.finale__sign'), C.finale.signature);
    set(document.querySelector('.finale__foot'), C.finale.footer);
    const repLabel = this.el.replayBtn?.querySelector('.btn__label');
    const repSub = this.el.replayBtn?.querySelector('.btn__sub');
    set(repLabel, C.finale.replay);
    set(repSub, C.finale.replaySub);

    // finale letter — one <p> per configured line, text exactly as written
    const letterEl = document.getElementById('finaleLetter');
    if (letterEl && Array.isArray(C.finale.letter)) {
      // 12 lines: opening ×2 / body / couplet ×2 / body ×2 / birthday / body ×2 / closing
      const LINE_CLASS = [
        'letter__lead',
        'letter__lead',
        'letter__body letter__body--first',
        'letter__body',
        'letter__couplet letter__couplet--first',
        'letter__couplet',
        'letter__body',
        'letter__body',
        'letter__highlight',
        'letter__body',
        'letter__body',
        'letter__closing',
      ];
      letterEl.innerHTML = '';
      C.finale.letter.forEach((line, i) => {
        const p = document.createElement('p');
        p.textContent = line;
        p.className = LINE_CLASS[i] || 'letter__body';
        letterEl.append(p);
      });
    }

    this.el.soundBtn?.setAttribute('aria-label', C.ui.soundOff);
    this.el.fsBtn?.setAttribute('aria-label', C.ui.fullscreen);

    // fallback card copy
    const fb = {
      title: document.querySelector('.fallback__title'),
      sub: document.querySelector('.fallback__sub'),
      wish: document.querySelector('.fallback__wish'),
      lines: document.querySelectorAll('.fallback__line'),
      date: document.querySelector('.fallback__date'),
    };
    set(fb.title, C.entry.title);
    set(fb.sub, C.entry.subtitle);
    set(fb.wish, C.finale.title);
    set(fb.lines[0], C.finale.wish1);
    set(fb.lines[1], C.finale.wish2);
    set(fb.date, C.finale.date);
  }

  /* ---------------------------------------------------------------- */
  setLoading() {
    document.body.dataset.ready = '0';
  }

  setReady() {
    document.body.dataset.ready = '1';
  }

  begin(instant = false) {
    this.el.entry?.classList.add('is-hidden');
    this.el.entry?.setAttribute('aria-hidden', 'true');
    if (instant) this.el.entry.style.transition = 'none';
    document.body.dataset.phase = 'reveal';
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  resetEntry() {
    this.el.entry?.classList.remove('is-hidden');
    this.el.entry?.removeAttribute('aria-hidden');
    this.el.entry.style.transition = '';
    document.body.dataset.phase = 'entry';
    document.body.dataset.chrome = '0';
    this.el.finale?.classList.remove('is-on');
    this.el.wish?.classList.remove('is-on');
    this.el.caption?.classList.remove('is-on');
    this.el.wishHint?.classList.remove('is-on');
    this.el.lightBtn?.setAttribute('data-active', '0');
    this.el.blowBtn?.setAttribute('data-active', '0');
    this._captionText = null;
    this._hintText = null;
    this._wishOn = null;
    this._finaleOn = null;
    this._phase = null;
    if (!this._timer) {
      this._timer = setInterval(() => this.updateCountdown(), 1000);
      this.updateCountdown();
    }
  }

  hidePrimary() {
    this.el.lightBtn?.setAttribute('data-active', '0');
    this.el.blowBtn?.setAttribute('data-active', '0');
  }

  /* ---------------------------------------------------------------- */
  sync(show) {
    const ui = show.ui;

    if (this._phase !== show.phase) {
      this._phase = show.phase;
      document.body.dataset.phase = show.phase;
    }
    document.body.dataset.chrome = ui.chrome ? '1' : '0';

    // caption
    if (this._captionText !== ui.caption) {
      this._captionText = ui.caption;
      if (this.el.caption) {
        this.el.caption.textContent = ui.caption || '';
        this.el.caption.classList.toggle('is-on', Boolean(ui.caption));
      }
    }

    // wish
    if (this._wishOn !== ui.wish) {
      this._wishOn = ui.wish;
      this.el.wish?.classList.toggle('is-on', ui.wish);
      if (ui.wish) this.announce(C.lit.wish);
    }

    // hint
    if (this._hintText !== ui.hint) {
      this._hintText = ui.hint;
      if (this.el.wishHint) {
        this.el.wishHint.textContent = ui.hint || '';
        this.el.wishHint.classList.toggle('is-on', Boolean(ui.hint));
      }
    }

    // actions
    this.el.lightBtn?.setAttribute('data-active', ui.cta === 'light' ? '1' : '0');
    this.el.blowBtn?.setAttribute('data-active', ui.cta === 'blow' ? '1' : '0');

    // finale
    if (this._finaleOn !== ui.finale) {
      this._finaleOn = ui.finale;
      this.el.finale?.classList.toggle('is-on', ui.finale);
      if (ui.finale)
        this.announce(
          Array.isArray(C.finale.letter) ? C.finale.letter.join(' ') : `${C.finale.title}${C.finale.wish1}`
        );
    }
    this.el.replayBtn?.setAttribute('data-active', ui.replay ? '1' : '0');
  }

  /* ---------------------------------------------------------------- */
  setSoundState(on) {
    document.body.dataset.sound = on ? 'on' : 'off';
    this.el.soundBtn?.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.el.soundBtn?.setAttribute('aria-label', on ? C.ui.soundOn : C.ui.soundOff);
  }

  setFullscreenState(on) {
    document.body.dataset.fullscreen = on ? '1' : '0';
    this.el.fsBtn?.setAttribute('aria-label', on ? '退出全屏' : C.ui.fullscreen);
  }

  showFallback() {
    this.setReady();
    this.el.fallback?.removeAttribute('hidden');
    this.el.entry?.classList.add('is-hidden');
    document.body.dataset.phase = 'fallback';
  }

  announce(text) {
    if (!text || !this.el.live) return;
    this.el.live.textContent = '';
    // let assistive tech notice a change
    requestAnimationFrame(() => {
      this.el.live.textContent = text;
    });
  }

  /* ---------------------------------------------------------------- *
   * Countdown — local time, never negative
   * ---------------------------------------------------------------- */
  now() {
    return this.nowOverride ? new Date(this.nowOverride) : new Date();
  }

  setNowOverride(iso) {
    this.nowOverride = iso ? new Date(iso) : null;
    this.updateCountdown();
  }

  countdownState() {
    const b = CONFIG.birthday;
    const now = this.now();
    const target = new Date(b.year, b.month - 1, b.day, 0, 0, 0, 0);
    const todayMid = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const targetMid = new Date(b.year, b.month - 1, b.day);
    const dayDiff = Math.round((targetMid - todayMid) / 86400000);

    let state = 'before';
    let ms = Math.max(0, target - now);
    if (dayDiff === 0) {
      state = 'today';
      ms = 0;
    } else if (dayDiff < 0) {
      state = 'past';
      ms = 0;
    }
    const total = Math.floor(ms / 1000);
    const days = Math.floor(total / 86400);
    const hours = Math.floor((total % 86400) / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    return { state, days, hours, minutes, seconds, dayDiff };
  }

  updateCountdown() {
    const el = this.el.countdown;
    const label = this.el.countdownLabel;
    if (!el) return;
    const s = this.countdownState();
    const pad = (n) => String(Math.max(0, n)).padStart(2, '0');
    const set = (unit, value) => {
      const node = el.querySelector(`[data-unit="${unit}"]`);
      if (node && node.textContent !== value) node.textContent = value;
    };
    if (s.state === 'before') {
      set('days', pad(s.days));
      set('hours', pad(s.hours));
      set('minutes', pad(s.minutes));
      set('seconds', pad(s.seconds));
    } else {
      set('days', '00');
      set('hours', '00');
      set('minutes', '00');
      set('seconds', '00');
    }
    el.dataset.state = s.state;
    if (label) {
      const text =
        s.state === 'before'
          ? C.entry.countdownLabel
          : s.state === 'today'
          ? C.entry.countdownToday
          : C.entry.countdownPast;
      if (label.textContent !== text) label.textContent = text;
    }
    this._lastCountdown = s;
  }
}
