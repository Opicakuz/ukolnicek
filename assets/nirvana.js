/* Úkolníček – nirvána (skrytý easter egg)
 *
 * Z patičky (měsíček), nebo když se kdekoli mimo políčka napíše „nirvana“: začne hrát hudba z YouTube a po noční
 * obloze se pomalu a snově vznášejí všechny už vyřešené úkoly od úplného začátku do současnosti.
 * Z YouTube se přehrává jen zvuk – video se nezobrazuje (přehrávač je schovaný mimo obrazovku).
 * Esc nebo „Probudit se“ všechno zastaví (i hudbu).
 */
'use strict';

const Nirvana = (() => {
  const VIDEO = 'N7Gu9BwNGTg';
  const WATCH = 'https://www.youtube.com/watch?v=' + VIDEO;
  const EMBED = 'https://www.youtube-nocookie.com/embed/' + VIDEO;
  const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
  const TARGET_MS = 300000;        // celý průlet dějinami má trvat zhruba pět minut (u hodně úkolů se zrychluje)
  const MIN_GAP = 700, MAX_GAP = 4500;

  const reduced = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const rnd = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const pad = n => String(n).padStart(2, '0');
  const nf = n => Number(n).toLocaleString('cs-CZ');

  /** „2025-03-07 14:05:09“ → „07. 03. 2025, 14:05“ */
  function fmt(s) {
    const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
    if (!m) return '';
    return `${m[3]}. ${m[2]}. ${m[1]}` + (m[4] ? `, ${m[4]}:${m[5]}` : '');
  }
  const monthLabel = s => {
    const m = String(s || '').match(/^(\d{4})-(\d{2})/);
    return m ? `${MONTHS[+m[2] - 1] || ''} ${m[1]}` : '';
  };

  let cur = null;

  function dots(host, n, make) {
    const f = document.createDocumentFragment();
    for (let i = 0; i < n; i++) { const e = document.createElement('i'); make(e, i); f.appendChild(e); }
    host.appendChild(f);
  }

  function close() {
    const c = cur;
    if (!c) return;
    cur = null;
    c.stopped = true;
    c.timers.forEach(clearTimeout);
    c.anims.forEach(a => { try { a.cancel(); } catch (e) { /* ignoruj */ } });
    window.removeEventListener('message', c.onMsg);
    document.removeEventListener('keydown', c.onKey, true);
    try { c.iframe.src = 'about:blank'; } catch (e) { /* ignoruj */ }   // hudba se zastaví hned
    c.iframe.remove();
    document.body.classList.remove('nv-open');
    c.layer.classList.add('leaving');
    setTimeout(() => c.layer.remove(), reduced() ? 10 : 700);
    if (c.prevFocus && c.prevFocus.focus) { try { c.prevFocus.focus({ preventScroll: true }); } catch (e) { /* ignoruj */ } }
  }

  function start() {
    if (cur) return;
    const layer = document.createElement('div');
    layer.id = 'nv';
    layer.setAttribute('role', 'dialog');
    layer.setAttribute('aria-modal', 'true');
    layer.setAttribute('aria-label', 'Nirvána');
    layer.innerHTML = `
      <div class="nv-sky" aria-hidden="true">
        <i class="nv-blob b1"></i><i class="nv-blob b2"></i><i class="nv-blob b3"></i>
        <div class="nv-stars"></div><div class="nv-motes"></div>
      </div>
      <div class="nv-stage"></div>
      <div class="nv-finale" aria-hidden="true"></div>
      <div class="nv-name" aria-hidden="true">nirvána</div>
      <button type="button" class="nv-close">Probudit se <kbd>Esc</kbd></button>
      <div class="nv-player">
        <div class="nv-frame" aria-hidden="true"></div>
        <div class="nv-music">
          <button type="button" class="nv-pause" aria-pressed="false">⏸ Pauza hudby</button>
          <div class="nv-ytline"><a href="${WATCH}" target="_blank" rel="noopener noreferrer">Nehraje hudba? Otevřít na YouTube ↗</a></div>
        </div>
      </div>
      <div class="nv-foot" aria-hidden="true"><div class="nv-date"></div><div class="nv-bar"><i></i></div><div class="nv-count"></div></div>`;
    document.body.appendChild(layer);
    document.body.classList.add('nv-open');

    const c = cur = { layer, timers: [], anims: [], stopped: false, iframe: null, onMsg: null, onKey: null, prevFocus: document.activeElement };
    const $q = s => layer.querySelector(s);
    const stage = $q('.nv-stage');
    const isReduced = reduced();

    // ---- hudba: jen zvuk. Iframe se vytváří hned (ještě v rámci kliknutí), ať prohlížeč automatické přehrávání povolí;
    //      leží mimo obrazovku, takže se video vůbec nezobrazí ----
    const frameBox = $q('.nv-frame');
    const iframe = c.iframe = document.createElement('iframe');
    const origin = /^https?:/.test(location.origin) ? '&origin=' + encodeURIComponent(location.origin) : '';
    iframe.src = EMBED + '?autoplay=1&playsinline=1&loop=1&playlist=' + VIDEO + '&rel=0&modestbranding=1&enablejsapi=1' + origin;
    iframe.title = 'Hudba k nirváně (YouTube)';
    iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
    iframe.referrerPolicy = 'strict-origin-when-cross-origin';
    iframe.setAttribute('allowfullscreen', '');
    frameBox.appendChild(iframe);

    const showPlayerError = () => {
      if (c.stopped || !frameBox.isConnected) return;
      iframe.remove();
      const box = $q('.nv-music');
      if (box) box.innerHTML = `<div class="nv-perr"><p>Hudba se tady nedá přehrát (majitel videa zakázal vkládání, nebo je nedostupné).</p>
        <a class="nv-yt-btn" href="${WATCH}" target="_blank" rel="noopener noreferrer">Otevřít na YouTube ↗</a></div>`;
    };
    // pauza a pokračování hudby (příkazy pro přehrávač YouTube přes postMessage)
    let playing = true;
    const pauseBtn = $q('.nv-pause');
    if (pauseBtn) pauseBtn.addEventListener('click', () => {
      playing = !playing;
      try { iframe.contentWindow.postMessage(JSON.stringify({ event: 'command', func: playing ? 'playVideo' : 'pauseVideo', args: '' }), '*'); } catch (x) { /* ignoruj */ }
      pauseBtn.textContent = playing ? '⏸ Pauza hudby' : '▶ Pustit hudbu';
      pauseBtn.setAttribute('aria-pressed', String(!playing));
    });
    c.onMsg = e => {
      if (e.source !== iframe.contentWindow) return;
      let d = e.data;
      if (typeof d === 'string') { try { d = JSON.parse(d); } catch (x) { return; } }
      if (d && d.event === 'onError') showPlayerError();
    };
    window.addEventListener('message', c.onMsg);
    iframe.addEventListener('load', () => {       // „přihlásí“ se k odběru událostí přehrávače (kvůli hlášení chyb)
      try { iframe.contentWindow.postMessage(JSON.stringify({ event: 'listening', id: 'nv', channel: 'widget' }), '*'); } catch (x) { /* ignoruj */ }
    });

    // ---- zavírání ----
    $q('.nv-close').addEventListener('click', close);
    c.onKey = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
    };
    document.addEventListener('keydown', c.onKey, true);
    $q('.nv-close').focus({ preventScroll: true });

    // ---- obloha: hvězdy a světlušky ----
    dots($q('.nv-stars'), 70, e => {
      e.style.cssText = `left:${rnd(0, 100)}%;top:${rnd(0, 100)}%;width:${rnd(1, 3)}px;height:${rnd(1, 3)}px;animation-delay:${-rnd(0, 8)}s;animation-duration:${rnd(3, 8)}s`;
    });
    dots($q('.nv-motes'), 26, e => {
      const s = rnd(4, 12);
      e.style.cssText = `left:${rnd(0, 100)}%;width:${s}px;height:${s}px;animation-delay:${-rnd(0, 40)}s;animation-duration:${rnd(26, 60)}s;opacity:0`;
    });

    // ---- úkoly ----
    const dateEl = $q('.nv-date'), countEl = $q('.nv-count'), barEl = $q('.nv-bar i'), finale = $q('.nv-finale');
    const later = (fn, ms) => { const t = setTimeout(() => { if (!c.stopped) fn(); }, ms); c.timers.push(t); return t; };
    const animate = (el, frames, opt) => { const a = el.animate(frames, opt); c.anims.push(a); return a; };

    const note = text => { stage.innerHTML = `<div class="nv-note">${esc(text)}</div>`; };
    note('Probouzím vzpomínky…');

    api('stats').then(d => {
      if (c.stopped) return;
      const people = new Map((d.people || []).map(p => [p.id, p]));
      const cats = new Map((d.categories || []).map(k => [k.id, k]));
      const items = d.completions || [];
      stage.innerHTML = '';
      if (!items.length) { note('Zatím tu nic vyřešeno není. Nirvána počká.'); return; }

      const n = items.length;
      const gap = clamp(TARGET_MS / n, MIN_GAP, MAX_GAP);          // odstup mezi úkoly
      const life = clamp(gap * 5, 5600, 9800);                      // jak dlouho jeden úkol pluje
      const alive = new Set();
      let idx = 0;

      const whoOf = it => {
        const nm = id => (people.get(id) || {}).name;
        const main = it.m != null ? nm(it.m) : '';
        const helps = (it.h || []).map(nm).filter(Boolean);
        return [main, ...helps].filter(Boolean).join(', ');
      };

      /** Vybere z několika náhodných míst to, které nejvíc vyhovuje (nejdál od už plujících karet). */
      const place = (el) => {
        const W = stage.clientWidth, H = stage.clientHeight;
        const r = el.getBoundingClientRect();
        const w = r.width, h = r.height;
        let best = null;
        for (let i = 0; i < 9; i++) {
          const x = rnd(12, Math.max(12, W - w - 12)), y = rnd(H * .12, Math.max(H * .12, H * .74 - h));
          let score = 1e9;
          alive.forEach(o => {
            const dx = Math.max(0, Math.max(o.x - (x + w), x - (o.x + o.w))), dy = Math.max(0, Math.max(o.y - (y + h), y - (o.y + o.h)));
            score = Math.min(score, Math.hypot(dx, dy));
          });
          if (!best || score > best.score) best = { x, y, score };
        }
        return { x: best.x, y: best.y, w, h };
      };

      const spawn = it => {
        const cat = it.k != null ? cats.get(it.k) : null;
        const color = (cat && cat.color) || '#A0DFDF';
        const title = String(it.n || '').trim() || 'Bez názvu';
        const who = whoOf(it);
        const el = document.createElement('div');
        el.className = 'nv-card ' + (title.length < 26 ? 'l' : title.length < 60 ? 'm' : 's');
        el.style.setProperty('--c', color);
        el.style.visibility = 'hidden';
        el.innerHTML = `<div class="nv-t">${esc(title)}</div>
          <div class="nv-m"><i class="nv-dot"></i>${who ? '<b>' + esc(who) + '</b><span>·</span>' : ''}${cat ? '<span>' + esc(cat.name) + '</span><span>·</span>' : ''}<span>${esc(fmt(it.t))}</span></div>`;
        stage.appendChild(el);
        const pos = place(el);
        el.style.left = pos.x + 'px';
        el.style.top = pos.y + 'px';
        el.style.visibility = '';
        const rec = { x: pos.x, y: pos.y, w: pos.w, h: pos.h };
        alive.add(rec);
        const rot = rnd(-2.2, 2.2);
        const frames = isReduced
          ? [{ opacity: 0 }, { opacity: 1, offset: .2 }, { opacity: 1, offset: .8 }, { opacity: 0 }]
          : [
            { opacity: 0, transform: `translateY(46px) scale(.94) rotate(${rot}deg)`, filter: 'blur(10px)' },
            { opacity: 1, transform: `translateY(12px) scale(1) rotate(${rot}deg)`, filter: 'blur(0px)', offset: .2 },
            { opacity: 1, transform: `translateY(-44px) scale(1) rotate(${rot}deg)`, filter: 'blur(0px)', offset: .74 },
            { opacity: 0, transform: `translateY(-118px) scale(1.04) rotate(${rot}deg)`, filter: 'blur(9px)' },
          ];
        const a = animate(el, frames, { duration: life, easing: 'ease-in-out', fill: 'forwards' });
        a.onfinish = () => { el.remove(); alive.delete(rec); };
        // popisek dole: kde v čase se právě jsme
        dateEl.textContent = monthLabel(it.t);
        countEl.textContent = nf(idx + 1) + ' / ' + nf(n);
        barEl.style.width = ((idx + 1) / n * 100).toFixed(2) + '%';
      };

      const finish = () => {
        finale.innerHTML = `<div><span>A tohle je všechno, co jsme napáchali:</span><b>${nf(d.done_total || n)}</b><span>${(d.done_total || n) === 1 ? 'hotový úkol' : (d.done_total || n) <= 4 ? 'hotové úkoly' : 'hotových úkolů'}</span></div>`;
        finale.classList.add('on');
        later(() => { finale.classList.remove('on'); }, 8000);
        later(() => { idx = 0; barEl.style.width = '0%'; step(); }, 9500);
      };

      const step = () => {
        if (idx >= n) { later(finish, life * .85); return; }
        spawn(items[idx]);
        idx++;
        later(step, gap * rnd(.8, 1.2));
      };
      step();
    }).catch(e => {
      if (!c.stopped) note('Nirvána se nepodařila: ' + (e && e.message ? e.message : 'neznámá chyba'));
    });
  }

  return { start, close, isOpen: () => !!cur, VIDEO };
})();
