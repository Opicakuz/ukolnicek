/* Úkolníček – osobní milník (50., 100., 150. … splněný úkol člověka): fanfára, potlesk a tleskající ruce.
 * Zvuk se celý syntetizuje přes Web Audio (žádné zvukové soubory), obrázky jsou vlastní SVG. */
'use strict';

/* ======================================================================= */
/*  Zvuk                                                                    */
/* ======================================================================= */
const MilestoneAudio = (() => {
  const KEY = 'uk-sound';
  let ctx = null, master = null, reverb = null, applause = null;

  const muted = () => { try { return localStorage.getItem(KEY) === 'off'; } catch (e) { return false; } };
  const setMuted = m => { try { localStorage.setItem(KEY, m ? 'off' : 'on'); } catch (e) { /* ignoruj */ } };

  const hz = midi => 440 * Math.pow(2, (midi - 69) / 12);
  const rnd = (a, b) => a + Math.random() * (b - a);

  /** Dozvuk: vygenerovaná impulzní odezva (šum s exponenciálním útlumem). */
  function impulse(c, secs, decay) {
    const n = Math.floor(c.sampleRate * secs);
    const buf = c.createBuffer(2, n, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / n, decay);
    }
    return buf;
  }

  /** Společný řetězec: master → kompresor → výstup; dozvuk jde do masteru. */
  function chain(c, destination) {
    const m = c.createGain();
    m.gain.value = 0.66;
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -14; comp.knee.value = 12; comp.ratio.value = 6; comp.attack.value = 0.004; comp.release.value = 0.25;
    m.connect(comp);
    // pojistka proti přebuzení: do 0,8 beze změny, výš měkce stlačí a nad 0,98 nepustí nic
    const lim = c.createWaveShaper();
    const cv = new Float32Array(4096);
    for (let i = 0; i < cv.length; i++) {
      const x = (i / (cv.length - 1)) * 2 - 1, a = Math.abs(x);
      cv[i] = Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.18 * Math.tanh((a - 0.8) / 0.18));
    }
    lim.curve = cv;
    lim.oversample = '2x';
    comp.connect(lim);
    lim.connect(destination);
    const rv = c.createConvolver();
    rv.buffer = impulse(c, 1.9, 2.6);
    const wet = c.createGain();
    wet.gain.value = 0.2;
    rv.connect(wet);
    wet.connect(m);
    return { master: m, reverb: rv };
  }

  /** Jeden tón „žesťů“: dvě rozladěné pily + čtverec o oktávu níž, filtr se při náběhu otevře. */
  function brass(c, out, rv, t0, midi, dur, vel = 1) {
    const f = hz(midi);
    const g = c.createGain();
    const lp = c.createBiquadFilter();
    lp.type = 'lowpass';
    lp.Q.value = 1.1;
    lp.frequency.setValueAtTime(f * 1.4, t0);
    lp.frequency.exponentialRampToValueAtTime(Math.min(f * 7, 9000), t0 + 0.06);
    lp.frequency.exponentialRampToValueAtTime(Math.min(f * 3.4, 6000), t0 + Math.max(0.12, dur));
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.2 * vel, t0 + 0.03);
    g.gain.setTargetAtTime(0.14 * vel, t0 + 0.05, 0.09);
    g.gain.setTargetAtTime(0.0001, t0 + dur, 0.08);
    [[-7, 'sawtooth', 1], [7, 'sawtooth', 1], [0, 'square', 0.35]].forEach(([det, type, amp], i) => {
      const o = c.createOscillator();
      const a = c.createGain();
      o.type = type;
      o.frequency.value = i === 2 ? f / 2 : f;
      o.detune.value = det;
      a.gain.value = amp;
      o.connect(a);
      a.connect(lp);
      o.start(t0);
      o.stop(t0 + dur + 0.6);
    });
    lp.connect(g);
    g.connect(out);
    g.connect(rv);
  }

  function noiseBuffer(c, secs) {
    const n = Math.floor(c.sampleRate * secs);
    const b = c.createBuffer(1, n, c.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  /** Buben (sinus s klesající výškou) a činel (filtrovaný šum). */
  function timpani(c, out, t0) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(150, t0);
    o.frequency.exponentialRampToValueAtTime(55, t0 + 0.28);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.55, t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.9);
    o.connect(g);
    g.connect(out);
    o.start(t0);
    o.stop(t0 + 1);
  }
  function cymbal(c, out, t0, secs = 2.2, level = 0.2) {
    const s = c.createBufferSource();
    s.buffer = noiseBuffer(c, secs);
    const hp = c.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 5200;
    const bp = c.createBiquadFilter();
    bp.type = 'peaking';
    bp.frequency.value = 8500;
    bp.gain.value = 6;
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(level, t0 + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + secs);
    s.connect(hp);
    hp.connect(bp);
    bp.connect(g);
    g.connect(out);
    s.start(t0);
  }

  /**
   * Fanfára (≈ 3 s): tři krátké akordy, zvedací motiv a dlouhý závěrečný akord s bubnem a činelem.
   * Vrací délku v sekundách. Dá se zavolat i do OfflineAudioContextu (test).
   */
  function fanfare(c, out, rv, t0, big = false) {
    const stab = (t, notes, dur, vel) => notes.forEach(n => brass(c, out, rv, t0 + t, n, dur, vel));
    stab(0.00, [60, 64, 67], 0.15, 0.9);
    stab(0.20, [60, 64, 67], 0.15, 0.9);
    stab(0.40, [60, 64, 67], 0.15, 0.9);
    stab(0.62, [65, 69, 72], 0.55, 1.05);
    stab(1.24, [64, 67, 72], 0.2, 0.95);
    stab(1.48, [65, 69, 72], 0.2, 0.95);
    stab(1.72, [67, 71, 74], 0.22, 1);
    const end = 2.0;
    stab(end, [48, 60, 64, 67, 72], big ? 1.9 : 1.4, 1.15);
    if (big) { stab(end + 0.0, [76], 1.9, 0.7); stab(end + 0.9, [79], 1.0, 0.6); }
    timpani(c, out, t0 + end);
    timpani(c, out, t0 + 0.62);
    cymbal(c, out, t0 + end, big ? 3.2 : 2.4, big ? 0.26 : 0.2);
    return end + (big ? 2.4 : 1.8);
  }

  /**
   * Potlesk: stovky jednotlivých „tlesknutí“ (krátký šumový impulz, pásmově filtrovaný, s náhodnou
   * výškou, hlasitostí a pozicí ve stereu), hustota roste, drží a pak slábne; pod tím tichý šum davu.
   */
  function makeApplause(c, secs = 6.2) {
    const sr = c.sampleRate;
    const n = Math.floor(sr * secs);
    const buf = c.createBuffer(2, n, sr);
    const L = buf.getChannelData(0), R = buf.getChannelData(1);
    const sm = x => x * x * (3 - 2 * x);
    const rate = t => {                                       // tlesknutí za sekundu
      const rise = sm(Math.min(1, t / 0.9));
      const fall = 1 - sm(Math.max(0, Math.min(1, (t - secs * 0.66) / (secs * 0.34))));
      return 135 * rise * fall * (0.88 + 0.12 * Math.sin(t * 5.3) * Math.sin(t * 1.7));
    };
    const step = 1 / sr;
    for (let t = 0; t < secs; t += step * 64) {               // po blocích 64 vzorků
      const expect = rate(t) * step * 64;
      let k = Math.floor(expect);
      if (Math.random() < expect - k) k++;
      for (; k > 0; k--) {
        const start = Math.floor((t + Math.random() * step * 64) * sr);
        const len = Math.floor(sr * rnd(0.012, 0.045));
        const decay = rnd(70, 240) / sr;
        const a1 = rnd(0.35, 0.8), a2 = rnd(0.04, 0.22), amp = Math.pow(Math.random(), 1.6) * 0.9 + 0.1;
        const pan = Math.random();
        let y1 = 0, y2 = 0;
        for (let i = 0; i < len && start + i < n; i++) {
          const x = (Math.random() * 2 - 1) * Math.exp(-i * decay);
          y1 += a1 * (x - y1);
          y2 += a2 * (x - y2);
          const v = (y1 - y2) * amp;
          L[start + i] += v * Math.cos(pan * Math.PI / 2);
          R[start + i] += v * Math.sin(pan * Math.PI / 2);
        }
      }
    }
    // šum davu: pomalu se měnící pásmový šum
    let b1 = 0, b2 = 0, b3 = 0, b4 = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = rate(t) / 135;
      const w = Math.random() * 2 - 1;
      b1 += 0.18 * (w - b1);
      b2 += 0.015 * (w - b2);
      b3 += 0.17 * ((Math.random() * 2 - 1) - b3);
      b4 += 0.015 * ((Math.random() * 2 - 1) - b4);
      L[i] += (b1 - b2) * 0.9 * env * 0.55;
      R[i] += (b3 - b4) * 0.9 * env * 0.55;
    }
    let peak = 0;
    for (let i = 0; i < n; i++) { peak = Math.max(peak, Math.abs(L[i]), Math.abs(R[i])); }
    const norm = peak > 0 ? 0.85 / peak : 1;
    const fadeIn = Math.floor(sr * 0.04);
    for (let i = 0; i < n; i++) {
      const f = Math.min(1, i / fadeIn) * Math.min(1, (n - i) / (sr * 0.25));
      L[i] *= norm * f;
      R[i] *= norm * f;
    }
    return buf;
  }

  /** Vytvoří AudioContext (až po prvním kliknutí; Safari to jinak nepustí) a připraví potlesk. */
  function ensure() {
    if (ctx) return ctx;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    try { ctx = new AC(); } catch (e) { ctx = null; return null; }
    const ch = chain(ctx, ctx.destination);
    master = ch.master;
    reverb = ch.reverb;
    return ctx;
  }
  function unlock() {
    const c = ensure();
    if (!c) return;
    if (c.state === 'suspended') c.resume().catch(() => {});
    if (!applause) setTimeout(() => { try { if (!applause) applause = makeApplause(c); } catch (e) { /* bez potlesku */ } }, 400);
  }
  ['pointerdown', 'keydown', 'touchend'].forEach(ev => document.addEventListener(ev, unlock, { capture: true, passive: true }));

  let voice = null;   // právě hrající oslava

  function stop() {
    if (!voice) return;
    const v = voice;
    voice = null;
    try {
      const now = ctx.currentTime;
      v.bus.gain.cancelScheduledValues(now);
      v.bus.gain.setValueAtTime(v.bus.gain.value, now);
      v.bus.gain.setTargetAtTime(0, now, 0.06);
      setTimeout(() => { try { v.bus.disconnect(); } catch (e) { /* už je pryč */ } }, 700);
    } catch (e) { /* ignoruj */ }
  }

  /** Přehraje fanfáru a potlesk. Vrací Promise<{ok, clapAt, length}> – kdy začíná potlesk (s). */
  async function play(big = false) {
    stop();
    if (muted()) return { ok: false, reason: 'muted' };
    const c = ensure();
    if (!c) return { ok: false, reason: 'unsupported' };
    if (c.state !== 'running') {
      try { await Promise.race([c.resume(), new Promise(r => setTimeout(r, 400))]); } catch (e) { /* ignoruj */ }
    }
    if (c.state !== 'running') return { ok: false, reason: 'blocked' };
    if (!applause) applause = makeApplause(c);
    const bus = c.createGain();
    bus.connect(master);
    const rv = c.createGain();
    rv.connect(reverb);
    bus.connect(rv);
    const t0 = c.currentTime + 0.06;
    const flen = fanfare(c, bus, reverb, t0, big);
    const clapAt = 1.75;
    const s = c.createBufferSource();
    s.buffer = applause;
    const ag = c.createGain();
    ag.gain.value = big ? 1.0 : 0.9;
    s.connect(ag);
    ag.connect(bus);
    s.start(t0 + clapAt);
    voice = { bus };
    return { ok: true, clapAt, length: Math.max(flen, clapAt + applause.duration) };
  }

  /** Krátká ukázka při zapnutí zvuku (ať je slyšet hlasitost). */
  async function preview() {
    if (muted()) return;
    const c = ensure();
    if (!c) return;
    if (c.state !== 'running') { try { await c.resume(); } catch (e) { return; } }
    const t0 = c.currentTime + 0.03;
    [60, 64, 67, 72].forEach((n, i) => brass(c, master, reverb, t0 + i * 0.11, n, i === 3 ? 0.5 : 0.1, 0.8));
  }

  /** Uvítací zvuk po přihlášení: tři zvonivé tóny, akord a pár zvonkohrových jisker (kratší a jemnější než fanfára oslav). */
  async function greet() {
    if (muted()) return { ok: false, reason: 'muted' };
    const c = ensure();
    if (!c) return { ok: false, reason: 'unsupported' };
    if (c.state !== 'running') {
      try { await Promise.race([c.resume(), new Promise(r => setTimeout(r, 500))]); } catch (e) { /* ignoruj */ }
    }
    if (c.state !== 'running') return { ok: false, reason: 'blocked' };
    const t0 = c.currentTime + 0.05;
    [[67, 0], [72, 0.15], [76, 0.3]].forEach(([n, dt]) => brass(c, master, reverb, t0 + dt, n, 0.17, 0.85));
    [72, 76, 79, 84].forEach((n, i) => brass(c, master, reverb, t0 + 0.48, n, 1.15, i === 3 ? 0.5 : 0.8));
    const tinkle = (t, midi, vel) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine';
      o.frequency.value = hz(midi);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.11 * vel, t + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
      o.connect(g); g.connect(master); g.connect(reverb);
      o.start(t); o.stop(t + 1.1);
    };
    [[96, 0.62, 1], [91, 0.76, 0.8], [100, 0.9, 0.9], [96, 1.08, 0.6]].forEach(([n, dt, v]) => tinkle(t0 + dt, n, v));
    return { ok: true };
  }

  return { play, stop, preview, greet, muted, setMuted, unlock, _fanfare: fanfare, _makeApplause: makeApplause, _chain: chain };
})();

/* ======================================================================= */
/*  Obraz: tleskající ruce (SVG)                                            */
/* ======================================================================= */
const ClapArt = (() => {
  const SKIN = '#FFD84D', LINE = '#27594A', SLEEVE = '#377D69';

  /** Jedna ruka, zápěstí v bodě [0,0], prsty nahoru, palec vpravo. */
  const hand = () => `
    <rect x="18" y="-56" width="14" height="40" rx="7" transform="rotate(34 25 -16)" fill="${SKIN}" stroke="${LINE}" stroke-width="3"/>
    <rect x="-24" y="-102" width="12" height="52" rx="6" fill="${SKIN}" stroke="${LINE}" stroke-width="3"/>
    <rect x="-12" y="-110" width="12" height="60" rx="6" fill="${SKIN}" stroke="${LINE}" stroke-width="3"/>
    <rect x="0" y="-108" width="12" height="58" rx="6" fill="${SKIN}" stroke="${LINE}" stroke-width="3"/>
    <rect x="12" y="-98" width="12" height="48" rx="6" fill="${SKIN}" stroke="${LINE}" stroke-width="3"/>
    <path d="M-24 -64 H24 V-14 Q24 2 8 2 H-8 Q-24 2 -24 -14 Z" fill="${SKIN}" stroke="${LINE}" stroke-width="3" stroke-linejoin="round"/>
    <rect x="-22.4" y="-66" width="44.8" height="6" fill="${SKIN}"/>
    <rect x="-23" y="-1" width="46" height="20" rx="6" fill="${SLEEVE}" stroke="${LINE}" stroke-width="3"/>`;

  const sparks = () => {
    let s = '';
    for (let i = 0; i < 7; i++) {
      const a = (-90 + (i - 3) * 24) * Math.PI / 180;
      const r1 = 16, r2 = 34 + (i % 2) * 10;
      s += `<line x1="${(Math.cos(a) * r1).toFixed(1)}" y1="${(Math.sin(a) * r1).toFixed(1)}" x2="${(Math.cos(a) * r2).toFixed(1)}" y2="${(Math.sin(a) * r2).toFixed(1)}"/>`;
    }
    return s;
  };

  /** Dvojice rukou: levá (zrcadlená) a pravá ruka se otáčejí kolem zápěstí; jiskry na dlaních. */
  function pair() {
    return `<svg class="ms-pair" viewBox="-135 -150 270 176" aria-hidden="true" focusable="false">
      <g class="cl-sparks" transform="translate(0 -112)" stroke="#F07832" stroke-width="5" stroke-linecap="round" opacity="0">${sparks()}</g>
      <g transform="translate(-27 0)"><g class="cl-l"><g transform="scale(-1 1)">${hand()}</g></g></g>
      <g transform="translate(27 0)"><g class="cl-r">${hand()}</g></g>
    </svg>`;
  }

  const pose = (svg, left, right) => {
    [['.cl-l', left], ['.cl-r', right]].forEach(([sel, deg]) => {
      const el = svg.querySelector(sel);
      el.style.transformOrigin = '0 0';
      el.style.transform = `rotate(${deg}deg)`;
    });
  };

  /** Rozpohybuje dvojici: zavřená poloha ±1°, otevřená ±OPEN°; jiskry při každém dopadu. */
  function clap(svg, { start = 0, period = 290, claps = 14, open = 36, reduced = false } = {}) {
    const L = svg.querySelector('.cl-l'), R = svg.querySelector('.cl-r'), S = svg.querySelector('.cl-sparks');
    pose(svg, -open, open);
    if (reduced) { pose(svg, -1, 1); return []; }
    const opt = { duration: period, delay: start, iterations: claps, fill: 'both' };
    const anims = [
      L.animate([{ transform: `rotate(${-open}deg)` }, { transform: 'rotate(-1deg)', offset: .4 }, { transform: `rotate(${-open}deg)` }], Object.assign({ easing: 'ease-in-out' }, opt)),
      R.animate([{ transform: `rotate(${open}deg)` }, { transform: 'rotate(1deg)', offset: .4 }, { transform: `rotate(${open}deg)` }], Object.assign({ easing: 'ease-in-out' }, opt)),
    ];
    if (S) {
      S.style.transformOrigin = '0 0';
      anims.push(S.animate([
        { opacity: 0, transform: 'scale(.4)' }, { opacity: 0, transform: 'scale(.4)', offset: .36 },
        { opacity: 1, transform: 'scale(1)', offset: .44 }, { opacity: 0, transform: 'scale(1.25)', offset: .85 }, { opacity: 0, transform: 'scale(1.25)' },
      ], opt));
    }
    return anims;
  }
  return { pair, clap, pose };
})();

/* ======================================================================= */
/*  Oslava osobního milníku                                                 */
/* ======================================================================= */
const Milestone = (() => {
  const NAMES = {
    50: 'Padesátka', 100: 'Stovka', 150: 'Stopadesátka', 200: 'Dvoustovka', 250: 'Dvě stě padesát', 300: 'Třístovka',
    350: 'Tři sta padesát', 400: 'Čtyřstovka', 450: 'Čtyři sta padesát', 500: 'Pětistovka', 550: 'Pět set padesát',
    600: 'Šestistovka', 700: 'Sedmistovka', 750: 'Sedm set padesát', 800: 'Osmistovka', 900: 'Devítistovka',
    1000: 'Tisícovka', 1500: 'Tisícpětistovka', 2000: 'Dvoutisícovka',
  };
  const nameFor = n => NAMES[n] || (n + ' úkolů');
  const nf = n => Number(n).toLocaleString('cs-CZ');
  const BIG = 500;

  let current = null;

  /** Hvězdicový tvar pro medaili jako clip-path. */
  function burst(points = 18, outer = 50, inner = 43) {
    const pts = [];
    for (let i = 0; i < points * 2; i++) {
      const r = i % 2 ? inner : outer, a = (i / (points * 2)) * Math.PI * 2 - Math.PI / 2;
      pts.push(`${(50 + Math.cos(a) * r).toFixed(1)}% ${(50 + Math.sin(a) * r).toFixed(1)}%`);
    }
    return `polygon(${pts.join(',')})`;
  }

  function stop(immediate) {
    if (!current) return;
    const c = current;
    current = null;
    clearTimeout(c.t1);
    c.timers.forEach(clearTimeout);
    c.anims.forEach(a => { try { a.cancel(); } catch (e) { /* ignoruj */ } });
    MilestoneAudio.stop();
    if (immediate) { c.layer.remove(); return; }
    c.layer.classList.add('leaving');
    setTimeout(() => c.layer.remove(), 280);
  }

  /**
   * info = { task, people: [{person_id, name, n, big}] }.
   * Zobrazí kartu s číslem milníku a jmény, tleskající ruce, vypustí konfety a přehraje zvuk.
   */
  function run(info) {
    const people = (info && info.people) || [];
    if (!people.length) return null;
    stop(true);
    if (typeof Celebrate !== 'undefined') Celebrate.stop(true);
    const reduced = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    const nMax = Math.max(...people.map(p => p.n));
    const big = people.some(p => p.big);

    const layer = document.createElement('div');
    layer.id = 'ms';
    layer.className = big ? 'big' : '';
    layer.setAttribute('role', 'status');
    layer.setAttribute('aria-live', 'polite');
    layer.dataset.n = String(nMax);
    layer.dataset.digits = String(nMax).length;

    const who = people.map(p => {
      const pr = typeof person === 'function' ? person(p.person_id) : null;
      const av = pr ? avatar(pr, false) : '';
      return `<div class="ms-p">${av}<b>${esc(p.name)}</b><span>${nf(p.n)}. splněný úkol</span></div>`;
    }).join('');
    const discordNote = big && App.s && App.s.discord && (App.s.discord.channel || App.s.discord.dm)
      ? '<div class="ms-note">📣 Hlásíme to i na Discordu, ať to vědí všichni.</div>' : '';
    const task = info.task ? `<div class="ms-task">✓ ${esc(info.task.title)}</div>` : '';
    const names = people.map(p => p.name).join(' a ');

    layer.innerHTML = `
      <div class="ms-rays" aria-hidden="true"></div>
      <div class="ms-stage">
        <div class="ms-card">
          <div class="ms-tag">${big ? 'VELKÝ MILNÍK' : 'MILNÍK'}</div>
          <div class="ms-medal" aria-hidden="true"><i class="ms-burst" style="clip-path:${burst(big ? 24 : 18)}"></i><span class="ms-disc"><b class="ms-num">${nf(nMax)}</b><small>úkolů</small></span></div>
          <div class="ms-title">${esc(nameFor(nMax))}!</div>
          <div class="ms-who${people.length > 1 ? ' many' : ''}">${who}</div>
          ${task}
          <div class="ms-clap">Tleskáme! 👏</div>
          ${discordNote}
          <span class="sr-only">Milník: ${esc(names)} – ${nf(nMax)}. splněný úkol.</span>
        </div>
        <div class="ms-hands" aria-hidden="true">${ClapArt.pair()}</div>
      </div>
      <div class="ms-side l" aria-hidden="true">${ClapArt.pair()}</div>
      <div class="ms-side r" aria-hidden="true">${ClapArt.pair()}</div>
      <div class="ms-hint">klikni pro zavření</div>`;
    document.body.appendChild(layer);

    const card = $('.ms-card', layer);
    const anims = [];
    const timers = [];
    const total = big ? 11000 : 8200;
    current = { layer, anims, timers, t1: setTimeout(() => stop(false), total) };
    card.addEventListener('click', () => stop(false));
    layer.addEventListener('click', e => { if (e.target === layer || e.target.classList.contains('ms-rays')) stop(false); });

    // vstup karty, pulzování medaile a počítání čísla
    if (!reduced) {
      anims.push(card.animate([
        { transform: 'scale(.2) rotate(-12deg)', opacity: 0 }, { transform: 'scale(1.12) rotate(2deg)', opacity: 1, offset: .6 },
        { transform: 'scale(.97) rotate(-1deg)', offset: .8 }, { transform: 'scale(1) rotate(0)', opacity: 1 },
      ], { duration: 780, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'both' }));
      anims.push($('.ms-medal', layer).animate([{ transform: 'scale(1)' }, { transform: 'scale(1.09)' }, { transform: 'scale(1)' }],
        { duration: 580, delay: 1700, iterations: Infinity, easing: 'ease-in-out' }));
      const numEl = $('.ms-num', layer), t0 = performance.now(), dur = 900;
      const tick = now => {
        if (!current || current.layer !== layer) return;
        const k = Math.min(1, (now - t0 - 250) / dur);
        numEl.textContent = nf(Math.round(nMax * (k <= 0 ? 0 : 1 - Math.pow(1 - k, 3))));
        if (k < 1) requestAnimationFrame(tick);
      };
      numEl.textContent = '0';
      requestAnimationFrame(tick);
    }

    // zvuk; potlesk začíná, až dozní první akordy fanfáry – ruce začnou tleskat spolu s ním
    const clapSvgs = $$('.ms-pair', layer);
    let started = false;
    const startClaps = (at) => {
      if (started) return;
      started = true;
      const len = Math.max(2000, total - at * 1000 - 900);
      clapSvgs.forEach((svg, i) => {
        const period = 250 + i * 22 + Math.random() * 25;
        anims.push(...ClapArt.clap(svg, { start: at * 1000 + i * 90, period, claps: Math.floor(len / period), open: 30 + i * 4, reduced }));
      });
    };
    if (reduced) startClaps(0);
    else clapSvgs.forEach((svg, i) => ClapArt.pose(svg, -(30 + i * 4), 30 + i * 4));   // do začátku s otevřenýma rukama
    MilestoneAudio.play(big).then(r => {
      if (!current || current.layer !== layer) return;
      startClaps(r && r.ok ? Math.max(0, r.clapAt - 0.06) : 1.75);
    }).catch(() => { if (current && current.layer === layer) startClaps(1.75); });

    // konfety, ohňostroj a děla z knihovny celebrate.js
    if (!reduced && typeof CelebFx !== 'undefined') {
      const colors = CelebFx.palette();
      const o = { emoji: ['🎉'], colors, custom: false, slow: false };
      const at = (ms, name, n = 1) => timers.push(setTimeout(() => {
        if (!current || current.layer !== layer) return;
        for (let i = 0; i < n; i++) { try { CelebFx.fx[name](layer, o, {}); } catch (e) { console.error('animace selhala', name, e); } }
      }, ms));
      at(150, 'cannons');
      at(950, 'fireworks');
      at(1800, 'confetti');
      at(3400, 'cannons');
      if (big) { at(2600, 'fireworks'); at(4200, 'fireworks'); at(5200, 'confetti'); at(6400, 'cannons'); at(7200, 'fireworks'); }
    }
    return nMax;
  }

  const isMuted = () => MilestoneAudio.muted();
  function setSound(on) {
    MilestoneAudio.setMuted(!on);
    if (on) { MilestoneAudio.unlock(); MilestoneAudio.preview(); } else MilestoneAudio.stop();
  }

  document.addEventListener('keydown', e => { if (e.key === 'Escape' && current) stop(false); });

  return { run, stop, nameFor, isMuted, setSound, audio: MilestoneAudio };
})();
