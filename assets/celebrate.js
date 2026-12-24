/* Úkolníček – oslava splnění úkolu: hláška + animace přes celou obrazovku (bez knihoven) */
'use strict';

const CelebFx = (() => {
  const rnd = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const vw = () => window.innerWidth;
  const vh = () => window.innerHeight;
  const sign = () => (Math.random() < .5 ? -1 : 1);

  /** Barvy konfet a jisker: proměnné --fx-1 … --fx-6 ze style.css (barvy z grafického manuálu Titia). */
  function palette(custom) {
    if (custom && custom.length) return custom;
    const cs = getComputedStyle(document.documentElement);
    const out = [1, 2, 3, 4, 5, 6].map(i => cs.getPropertyValue('--fx-' + i).trim()).filter(Boolean);
    return out.length ? out : ['#1E9646', '#AFCD32', '#FFFA00', '#F07832', '#E62355', '#ffffff'];
  }

  function el(layer, css, text) {
    const d = document.createElement('div');
    d.className = 'fx-p';
    Object.assign(d.style, css);
    if (text) d.textContent = text;
    layer.appendChild(d);
    return d;
  }
  const anim = (node, frames, opt) => node.animate(frames, Object.assign({ fill: 'forwards', easing: 'linear' }, opt));

  /** Konfety mají tvar uhlíků – nepravidelných mnohoúhelníků z grafiky Titia. */
  const COALS = [
    'polygon(8% 20%, 40% 0, 92% 14%, 100% 62%, 62% 100%, 6% 82%)',
    'polygon(0 30%, 50% 0, 100% 24%, 82% 100%, 20% 88%)',
    'polygon(14% 0, 100% 18%, 88% 76%, 46% 100%, 0 58%)',
    'polygon(0 10%, 70% 0, 100% 44%, 60% 100%, 12% 74%)',
  ];
  const coal = (w, h, color) => ({ width: w + 'px', height: h + 'px', background: color, clipPath: pick(COALS) });

  /** Padá shora (konfety, listí, déšť emoji, sníh). */
  function falling(L, o, { n, size, dur, rot, sway, shape }) {
    for (let i = 0; i < n; i++) {
      const sw = rnd(-sway, sway), r = rnd(-rot, rot);
      const css = { left: rnd(0, vw()) + 'px', top: '-60px' };
      let p;
      if (shape === 'paper') {
        Object.assign(css, coal(rnd(10, 19), rnd(10, 19), pick(o.colors)));
        p = el(L, css);
      } else {
        css.fontSize = rnd(size[0], size[1]) + 'px';
        p = el(L, css, pick(o.emoji));
      }
      anim(p, [
        { transform: 'translate(0,0) rotate(0deg)', opacity: 1 },
        { transform: `translate(${sw}px,${vh() * .5}px) rotate(${r / 2}deg)`, opacity: 1, offset: .5 },
        { transform: `translate(${-sw / 2}px,${vh() + 80}px) rotate(${r}deg)`, opacity: 1 },
      ], { duration: rnd(dur[0], dur[1]), delay: rnd(0, 1000), easing: 'cubic-bezier(.3,.1,.6,1)' });
    }
  }

  /** Stoupá zdola (balonky, srdíčka). */
  function rising(L, o, { n, size, dur }) {
    for (let i = 0; i < n; i++) {
      const sw = rnd(20, 70) * sign();
      const p = el(L, { left: rnd(0, vw() - 40) + 'px', top: vh() + 'px', fontSize: rnd(size[0], size[1]) + 'px' }, pick(o.emoji));
      anim(p, [
        { transform: 'translate(0,0)', opacity: 1 },
        { transform: `translate(${sw}px,${-vh() * .5}px) rotate(${sw / 5}deg)`, opacity: 1, offset: .5 },
        { transform: `translate(${-sw / 2}px,${-vh() - 140}px) rotate(${-sw / 6}deg)`, opacity: 1 },
      ], { duration: rnd(dur[0], dur[1]), delay: rnd(0, 1200), easing: 'ease-in-out' });
    }
  }

  const fx = {
    confetti(L, o) { falling(L, o, { n: 120, dur: [2300, 3900], rot: 1000, sway: 130, shape: 'paper' }); },

    cannons(L, o) {
      [0, 1].forEach(side => {
        for (let i = 0; i < 60; i++) {
          const dir = side ? -1 : 1;
          const ax = dir * rnd(.12, .6) * vw(), ay = -rnd(.35, .85) * vh();
          const p = el(L, Object.assign({ left: (side ? vw() + 10 : -10) + 'px', top: vh() + 10 + 'px' }, coal(rnd(9, 17), rnd(9, 17), pick(o.colors))));
          const rot = rnd(-900, 900);
          anim(p, [
            { transform: 'translate(0,0) rotate(0deg)', opacity: 1, offset: 0, easing: 'cubic-bezier(.15,.7,.35,1)' },
            { transform: `translate(${ax}px,${ay}px) rotate(${rot / 2}deg)`, opacity: 1, offset: .42, easing: 'cubic-bezier(.5,0,.9,.6)' },
            { transform: `translate(${ax * 1.35}px,${vh() * .25}px) rotate(${rot}deg)`, opacity: 1, offset: 1 },
          ], { duration: rnd(2100, 3300), delay: rnd(0, 350) });
        }
      });
    },

    fireworks(L, o) {
      for (let b = 0; b < 6; b++) {
        const cx = rnd(.12, .88) * vw(), cy = rnd(.12, .5) * vh(), delay = b * rnd(330, 480) + rnd(0, 150), col = pick(o.colors);
        const rk = el(L, { left: cx + 'px', top: vh() + 'px', width: '4px', height: '16px', background: col, borderRadius: '2px', boxShadow: `0 0 8px ${col}` });
        const up = -(vh() - cy);
        anim(rk, [
          { transform: 'translateY(0)', opacity: 1, offset: 0 },
          { transform: `translateY(${up}px)`, opacity: 1, offset: .96 },
          { transform: `translateY(${up}px)`, opacity: 0, offset: 1 },
        ], { duration: 560, delay, easing: 'cubic-bezier(.2,.6,.4,1)' });
        const n = 34;
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + rnd(-.1, .1), r = rnd(70, 190);
          const c2 = Math.random() < .25 ? pick(o.colors) : col;
          const p = el(L, { left: cx + 'px', top: cy + 'px', width: '7px', height: '7px', borderRadius: '50%', background: c2, boxShadow: `0 0 6px ${c2}` });
          anim(p, [
            { transform: 'translate(0,0) scale(1)', opacity: 1 },
            { transform: `translate(${Math.cos(a) * r}px,${Math.sin(a) * r + 50}px) scale(.2)`, opacity: 0 },
          ], { duration: rnd(1000, 1500), delay: delay + 540, easing: 'cubic-bezier(.1,.7,.3,1)' });
        }
      }
    },

    balloons(L, o) { rising(L, o, { n: 20, size: [36, 68], dur: [3000, 4700] }); },
    hearts(L, o) { rising(L, o, { n: 34, size: [22, 52], dur: [2800, 4400] }); },
    leaves(L, o) { falling(L, o, { n: 36, size: [24, 42], dur: [3200, 5200], rot: 500, sway: 160 }); },
    rain(L, o) { falling(L, o, { n: 46, size: [26, 50], dur: [2300, 3900], rot: 60, sway: 60 }); },
    snow(L, o) { falling(L, o, { n: 80, size: [14, 34], dur: [3300, 5300], rot: 180, sway: 90 }); },

    embers(L, o) {
      const flame = el(L, { left: '50%', top: vh() - 150 + 'px', fontSize: '130px', marginLeft: '-65px', transformOrigin: '50% 100%' }, o.emoji[0]);
      anim(flame, [
        { transform: 'scale(0)', opacity: 1, offset: 0 },
        { transform: 'scale(1.15)', opacity: 1, offset: .2 },
        { transform: 'scale(.95)', opacity: 1, offset: .32 },
        { transform: 'scale(1.1)', opacity: 1, offset: .46 },
        { transform: 'scale(1)', opacity: 1, offset: .8 },
        { transform: 'scale(.4)', opacity: 0, offset: 1 },
      ], { duration: 3600, easing: 'ease-out' });
      const cols = o.custom ? o.colors : ['#ff9d2e', '#ffcf4a', '#ff6a3d', '#fff0b3'];
      for (let i = 0; i < 80; i++) {
        const s = rnd(4, 10);
        const p = el(L, { left: vw() / 2 + rnd(-60, 60) + 'px', top: vh() - 40 + 'px', width: s + 'px', height: s + 'px', borderRadius: '50%', background: pick(cols), boxShadow: '0 0 8px #ff9d2e' });
        anim(p, [
          { transform: 'translate(0,0) scale(1)', opacity: 1 },
          { transform: `translate(${rnd(-170, 170)}px,${-rnd(.3, .95) * vh()}px) scale(.2)`, opacity: 0 },
        ], { duration: rnd(1600, 2900), delay: rnd(0, 1500), easing: 'cubic-bezier(.2,.6,.4,1)' });
      }
    },

    stars(L, o) {
      for (let i = 0; i < 38; i++) {
        const p = el(L, { left: rnd(0, vw() - 30) + 'px', top: rnd(0, vh() - 30) + 'px', fontSize: rnd(18, 46) + 'px' }, pick(o.emoji));
        anim(p, [
          { transform: 'scale(0) rotate(0deg)', opacity: 0 },
          { transform: 'scale(1.2) rotate(90deg)', opacity: 1, offset: .5 },
          { transform: 'scale(0) rotate(180deg)', opacity: 0 },
        ], { duration: rnd(1400, 2600), delay: rnd(0, 1800), easing: 'ease-in-out' });
      }
      [250, 1500].forEach(delay => {
        const sx = rnd(.55, .95) * vw(), sy = rnd(.03, .2) * vh();
        const dx = -vw() * .55, dy = vh() * .5;
        const ang = Math.atan2(-dy, -dx) * 180 / Math.PI;      // ocas míří proti směru letu
        const s = el(L, { left: sx + 'px', top: sy + 'px', width: '190px', height: '4px', borderRadius: '4px', background: 'linear-gradient(90deg,#fff,rgba(255,255,255,0))', boxShadow: '0 0 12px 2px #fff', transformOrigin: '0 50%' });
        anim(s, [
          { transform: `translate(0,0) rotate(${ang}deg)`, opacity: 1, offset: 0 },
          { transform: `translate(${dx}px,${dy}px) rotate(${ang}deg)`, opacity: 1, offset: .85 },
          { transform: `translate(${dx}px,${dy}px) rotate(${ang}deg)`, opacity: 0, offset: 1 },
        ], { duration: 1100, delay, easing: 'cubic-bezier(.4,0,.8,.6)' });
      });
    },

    critter(L, o) {
      const em = o.emoji[0];
      const size = Math.max(56, Math.min(110, vw() * .12));
      const dir = ['🏃', '🐌'].includes(em) ? 1 : -1;        // kam zvíře kouká
      const x0 = dir > 0 ? -size * 1.4 : vw() + size * 0.4;
      const x1 = dir > 0 ? vw() + size * 0.4 : -size * 1.4;
      const steps = o.slow ? 10 : 16, hop = o.slow ? 6 : size * .28;
      const p = el(L, { left: '0px', top: vh() - size * 1.35 + 'px', fontSize: size + 'px' }, em);
      const frames = [];
      for (let i = 0; i <= steps; i++) {
        const up = i % 2 === 1;
        frames.push({
          transform: `translate(${x0 + (x1 - x0) * (i / steps)}px,${up ? -hop : 0}px) rotate(${o.slow ? 0 : (up ? -7 : 5)}deg)`,
          opacity: 1, offset: i / steps, easing: 'ease-in-out',
        });
      }
      anim(p, frames, { duration: o.slow ? 6200 : rnd(2900, 3600) });
    },

    pop(L, o, ctx) {
      // velké emoji je v kartě; kolem něj se rozletí kruhy a drobnosti
      const r = ctx.emojiRect || { left: vw() / 2, top: vh() / 2, width: 0, height: 0 };
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const cols = palette(o.custom && o.colors);
      for (let i = 0; i < 3; i++) {
        const ring = el(L, { left: cx - 40 + 'px', top: cy - 40 + 'px', width: '80px', height: '80px', borderRadius: '50%', border: `4px solid ${cols[i % cols.length]}` });
        anim(ring, [
          { transform: 'scale(.3)', opacity: .9 },
          { transform: 'scale(7)', opacity: 0 },
        ], { duration: 1500, delay: 300 + i * 260, easing: 'ease-out' });
      }
      const bits = o.emoji.length > 1 ? o.emoji.slice(1) : ['✨', '⭐'];
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2 + rnd(-.15, .15), d = rnd(150, 300);
        const p = el(L, { left: cx - 14 + 'px', top: cy - 14 + 'px', fontSize: rnd(20, 36) + 'px' }, pick(bits));
        anim(p, [
          { transform: 'translate(0,0) scale(.2) rotate(0deg)', opacity: 1 },
          { transform: `translate(${Math.cos(a) * d}px,${Math.sin(a) * d}px) scale(1) rotate(${rnd(-90, 90)}deg)`, opacity: 1, offset: .6 },
          { transform: `translate(${Math.cos(a) * d * 1.15}px,${Math.sin(a) * d * 1.15 + 40}px) scale(.6) rotate(${rnd(-120, 120)}deg)`, opacity: 0 },
        ], { duration: rnd(1500, 2200), delay: 300, easing: 'cubic-bezier(.2,.7,.4,1)' });
      }
    },
  };

  const defaults = {
    confetti: [], cannons: [], fireworks: [], pop: ['🎉', '✨'],
    balloons: ['🎈'], hearts: ['❤️', '💚', '💛', '🧡'], leaves: ['🍃', '🍂', '🍁'],
    rain: ['⭐'], snow: ['❄️'], embers: ['🔥'], stars: ['⭐', '✨'], critter: ['🐿️'],
  };
  return { fx, defaults, palette };
})();

/* ---------- Řízení: náhodný výběr bez opakování, karta s hláškou ---------- */
const Celebrate = (() => {
  let bag = [];
  let last = -1;
  let current = null;

  // Seznam hlášek je v hlasky.js (ten si majitel upravuje). Kdyby chyběl, byl rozbitý nebo prázdný,
  // oslava se pořád ukáže – s touhle záložní hláškou.
  const FALLBACK = [{ t: 'Hurá, splněno!', s: 'Další úkol je v batohu.', fx: 'confetti' }];
  function list() {
    try {
      if (typeof HLASKY !== 'undefined' && Array.isArray(HLASKY)) {
        const ok = HLASKY.filter(h => h && typeof h.t === 'string' && h.t !== '');
        if (ok.length === HLASKY.length && ok.length) return HLASKY;
        if (ok.length) return ok;
      }
    } catch (e) { /* soubor s hláškami spadl při načtení */ }
    return FALLBACK;
  }

  function nextIndex() {
    const L = list();
    if (bag.length > L.length) bag = [];
    if (!bag.length) {
      bag = L.map((_, i) => i);
      for (let i = bag.length - 1; i > 0; i--) {                 // zamíchat
        const j = Math.floor(Math.random() * (i + 1));
        [bag[i], bag[j]] = [bag[j], bag[i]];
      }
      if (bag.length > 1 && bag[bag.length - 1] === last) [bag[0], bag[bag.length - 1]] = [bag[bag.length - 1], bag[0]];
    }
    return bag.pop();
  }

  function stop(immediate) {
    if (!current) return;
    const c = current;
    current = null;
    clearTimeout(c.t1); clearTimeout(c.t2);
    if (immediate) { c.layer.remove(); return; }
    c.layer.classList.add('leaving');
    setTimeout(() => c.layer.remove(), 260);
  }

  function run(task, opts = {}) {
    stop(true);
    // opts.custom = vlastní hláška { t, s, fx, e } místo náhodné (např. „Je deset hodin?!“)
    const idx = opts.custom ? -1 : Number.isInteger(opts.index) ? opts.index : nextIndex();
    if (!opts.custom) last = idx;
    const h = Object.assign({}, opts.custom || list()[idx] || list()[0]);
    if (!CelebFx.fx[h.fx]) h.fx = 'confetti';                    // neznámý druh animace (překlep v hlasky.js)
    if (h.e && !Array.isArray(h.e)) h.e = [String(h.e)];
    const total = opts.duration || 4300;
    const reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);

    const layer = document.createElement('div');
    layer.id = 'fx';
    layer.dataset.idx = String(idx);
    layer.dataset.fx = h.fx;
    document.body.appendChild(layer);

    // karta s hláškou: náhodný tvar (uhlík / bublina), barva z grafiky a mírný náklon; obal nese stín a kliknutí
    const wrap = document.createElement('div');
    wrap.className = 'fx-wrap';
    const card = document.createElement('div');
    const look = pickLook();
    card.className = 'fx-card ' + look.shape + ' ' + look.color;
    card.style.setProperty('--tilt', look.tilt + 'deg');
    card.setAttribute('role', 'status');
    const mk = (cls, text) => { const d = document.createElement('div'); d.className = cls; d.textContent = text; return d; };
    const emoji = h.e && h.e.length ? h.e : CelebFx.defaults[h.fx];
    let emojiEl = null;
    if (h.fx === 'pop') { emojiEl = mk('fx-emoji', emoji[0]); card.appendChild(emojiEl); }
    card.appendChild(mk('fx-t', h.t));
    if (h.s) card.appendChild(mk('fx-s', h.s.replace('{ukol}', task ? task.title : 'úkol')));
    if (task) card.appendChild(mk('fx-task', '✓ ' + task.title));
    wrap.appendChild(card);
    layer.appendChild(wrap);
    wrap.addEventListener('click', () => stop(false));

    // vstup karty – každý z několika způsobů
    const enter = pickEnter();
    wrap.animate(enter.frames, { duration: enter.dur, easing: enter.easing, fill: 'both' });
    if (emojiEl) {
      emojiEl.animate([
        { transform: 'scale(0) rotate(-25deg)' }, { transform: 'scale(1.25) rotate(8deg)', offset: .35 },
        { transform: 'scale(.95) rotate(-4deg)', offset: .6 }, { transform: 'scale(1) rotate(0)' },
      ], { duration: 900, delay: 150, easing: 'ease-out', fill: 'both' });
    }

    // částice
    if (!reduced) {
      const custom = !!(h.c && h.c.length);
      const o = { emoji, colors: CelebFx.palette(h.c), custom, slow: !!h.slow };
      try {
        CelebFx.fx[h.fx](layer, o, { emojiRect: emojiEl ? emojiEl.getBoundingClientRect() : null });
      } catch (e) {
        console.error('animace selhala', h.fx, e);
      }
    }

    current = { layer, t1: setTimeout(() => stop(false), total), t2: null };
    return idx;
  }

  const SHAPES = ['s-bubble-l', 's-bubble-r', 's-coal-1', 's-coal-2'];
  const COLORS = ['k-lime', 'k-yellow', 'k-white', 'k-pink', 'k-orange', 'k-teal'];
  let lastColor = '';
  function pickLook() {
    let color;
    do { color = COLORS[Math.floor(Math.random() * COLORS.length)]; } while (color === lastColor);   // dvakrát po sobě stejná barva ne
    lastColor = color;
    return { shape: SHAPES[Math.floor(Math.random() * SHAPES.length)], color, tilt: +(Math.random() * 4 - 2).toFixed(1) };
  }

  function pickEnter() {
    const v = Math.floor(Math.random() * 4);
    if (v === 0) return { dur: 520, easing: 'cubic-bezier(.3,1.6,.5,1)', frames: [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }] };
    if (v === 1) return { dur: 700, easing: 'cubic-bezier(.3,1.3,.5,1)', frames: [{ transform: 'translateY(-70vh)', opacity: 0 }, { transform: 'translateY(0)', opacity: 1 }] };
    if (v === 2) return { dur: 620, easing: 'cubic-bezier(.3,1.5,.5,1)', frames: [{ transform: 'rotate(-14deg) scale(.4)', opacity: 0 }, { transform: 'rotate(0) scale(1)', opacity: 1 }] };
    return { dur: 640, easing: 'cubic-bezier(.2,1.2,.4,1)', frames: [{ transform: 'translateX(90vw) rotate(8deg)', opacity: 0 }, { transform: 'translateX(0) rotate(0)', opacity: 1 }] };
  }

  document.addEventListener('keydown', e => { if (e.key === 'Escape' && current) stop(false); });
  return { run, stop, count: () => list().length };
})();

/** Zkratka pro volání z aplikace. */
function celebrate(task, opts) { return Celebrate.run(task, opts); }
