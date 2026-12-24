/* Úkolníček – drobné hlášky a vláček
 *
 *  • „Je deset hodin?!“ – kdo mezi 21:50 a 22:10 splní nebo založí úkol (čas hlídá server, v časovém pásmu aplikace)
 *  • „Práce is comin' …“ – když je v kategorii poprvé někomu přiřazen úkol jako hlavnímu pachateli
 *  • vláček s bublinou „Smrdíš, zmrde.“ – kdo splní svůj úkol č. 1000
 *  • rudá výstraha po kliknutí na „Odhlásit“ (Specials.bye) – hejtující hláška o odpustku a otčenáších
 *  • otázka „Kdo jsi?“ při úplně prvním přihlášení (Specials.whoAmI) a po odpovědi hláška „Tak to jsi borec!“
 *
 * Volá se z ui.js po odpovědi serveru: Specials.completed(task, res, personal), Specials.created(res), Specials.assigned(res).
 * Hlášky čekají, až dozní probíhající oslava, a vypisují se postupně (jedna po druhé).
 */
'use strict';

const Specials = (() => {
  const TEN = { t: 'Je deset hodin?!', fx: 'pop', e: ['🕙'] };
  const FIRST_ASSIGN = 'Práce is comin\' end ájem not giving it bikóz áj dont hev tajm on it!';
  const TRAIN_TEXT = 'Smrdíš, zmrde.';
  const TRAIN_AT = 1000;
  const BYE_TEXT = 'Dibře, jak chceš, odhlášení z oddílu Titio proběhlo právě teď. Opětovné nabytí členství je možné po vyplnění formuláře, po uvolnění čekací listiny a po zaplacení odpustku 5.000 grošů a přeříkání patnácti otčenášů v lesní modlitebně u táborové louky.';
  const WHO_REPLY = 'Tak to jsi borec! Hodně vysoko míříš! Hodně budeš někde!';
  const BYE_MS = 24000;   // po této době se výstraha zavře sama (jinak klikem, Esc nebo tlačítkem)

  const reduced = () => !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const byId = id => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rnd = (a, b) => a + Math.random() * (b - a);

  /* ---------- Fronta: hlášky se nepřekrývají ---------- */
  let chain = Promise.resolve();
  function enqueue(fn) {
    chain = chain.then(fn).catch(e => console.error('hláška selhala', e));
    return chain;
  }
  /** Počká, až skončí probíhající oslava (karta s hláškou, milník). */
  async function clear(maxMs = 16000) {
    const t0 = Date.now();
    while ((byId('ms') || byId('fx')) && Date.now() - t0 < maxMs) await sleep(200);
  }

  /* ---------- Bublina s hláškou ---------- */
  let curSay = null;

  function closeSay(immediate) {
    const c = curSay;
    if (!c) return;
    curSay = null;
    clearTimeout(c.timer);
    if (immediate || reduced()) c.layer.remove();
    else {
      c.layer.classList.add('leaving');
      setTimeout(() => c.layer.remove(), 260);
    }
    c.resolve();
  }

  /** Ukáže hlášku v bublině nahoře na obrazovce; vrátí Promise, která se splní po jejím zavření. */
  function say(text, o = {}) {
    closeSay(true);
    return new Promise(resolve => {
      const layer = document.createElement('div');
      layer.id = 'sp';
      layer.setAttribute('role', 'status');
      layer.setAttribute('aria-live', 'polite');
      layer.innerHTML = `<div class="sp-bubble"><span class="sp-e" aria-hidden="true">${esc(o.emoji || '')}</span><span class="sp-t">${esc(text)}</span></div>`;
      document.body.appendChild(layer);
      const bubble = layer.firstElementChild;
      const ms = o.ms || Math.max(3800, 2200 + text.length * 75);
      curSay = { layer, resolve, timer: setTimeout(() => closeSay(false), ms) };
      bubble.addEventListener('click', () => closeSay(false));
      if (!reduced()) {
        bubble.animate([
          { transform: 'translateY(-40px) scale(.5) rotate(-5deg)', opacity: 0 },
          { transform: 'translateY(6px) scale(1.07) rotate(1.5deg)', opacity: 1, offset: .6 },
          { transform: 'translateY(0) scale(1) rotate(-.6deg)', opacity: 1 },
        ], { duration: 520, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'both' });
      }
    });
  }

  /* ---------- Vláček ---------- */
  // Náčrt v jednotkách viewBoxu 640 × 200; kolejnice je na y = 178. Barvy jsou z grafiky Titia.
  const wheel = (cx, cy, r, rim) => `
    <g class="tr-wh" data-r="${r}">
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="#1b2a25"/>
      <circle cx="${cx}" cy="${cy}" r="${r - 4}" fill="${rim}"/>
      <path d="M${cx - r + 5} ${cy}H${cx + r - 5}M${cx} ${cy - r + 5}V${cy + r - 5}M${cx - (r - 6) * .7} ${cy - (r - 6) * .7}L${cx + (r - 6) * .7} ${cy + (r - 6) * .7}M${cx + (r - 6) * .7} ${cy - (r - 6) * .7}L${cx - (r - 6) * .7} ${cy + (r - 6) * .7}" stroke="#1b2a25" stroke-width="3" stroke-linecap="round"/>
      <circle cx="${cx}" cy="${cy}" r="${Math.max(4, r * .22)}" fill="#fffa00" stroke="#1b2a25" stroke-width="2"/>
    </g>`;

  const wagon = (x, body, stripe) => `
    <g class="tr-wagon">
      <rect x="${x}" y="84" width="176" height="68" rx="9" fill="${body}" stroke="#1b2a25" stroke-width="4"/>
      <rect x="${x + 4}" y="124" width="168" height="12" fill="${stripe}"/>
      <path d="M${x + 44} 88V120M${x + 88} 88V120M${x + 132} 88V120" stroke="#1b2a25" stroke-opacity=".35" stroke-width="3"/>
      <rect x="${x - 4}" y="76" width="184" height="12" rx="5" fill="#27594a" stroke="#1b2a25" stroke-width="4"/>
      <rect x="${x + 6}" y="150" width="164" height="8" rx="3" fill="#1b2a25"/>
      ${wheel(x + 38, 160, 18, '#e62355')}${wheel(x + 138, 160, 18, '#e62355')}
    </g>`;

  const TRAIN_SVG = `
    <svg viewBox="0 0 640 200" xmlns="http://www.w3.org/2000/svg" focusable="false">
      ${wagon(8, '#afcd32', '#fffa00')}
      <rect x="184" y="136" width="26" height="8" rx="3" fill="#1b2a25"/>
      ${wagon(208, '#fffa00', '#f07832')}
      <rect x="384" y="136" width="26" height="8" rx="3" fill="#1b2a25"/>
      <g class="tr-loco">
        <rect x="470" y="92" width="152" height="58" rx="28" fill="#377d69" stroke="#1b2a25" stroke-width="4"/>
        <rect x="408" y="62" width="86" height="92" rx="7" fill="#27594a" stroke="#1b2a25" stroke-width="4"/>
        <rect x="398" y="52" width="106" height="14" rx="5" fill="#1b2a25"/>
        <rect x="424" y="76" width="42" height="32" rx="5" fill="#a0dfdf" stroke="#1b2a25" stroke-width="3"/>
        <rect class="tr-chim" x="574" y="56" width="26" height="42" rx="3" fill="#1b2a25"/>
        <path d="M566 44H608L600 60H574Z" fill="#1b2a25"/>
        <circle cx="528" cy="88" r="17" fill="#f07832" stroke="#1b2a25" stroke-width="4"/>
        <circle cx="620" cy="122" r="20" fill="#27594a" stroke="#1b2a25" stroke-width="4"/>
        <circle cx="626" cy="122" r="8" fill="#fffa00" stroke="#1b2a25" stroke-width="3"/>
        <rect x="406" y="148" width="226" height="12" rx="4" fill="#1b2a25"/>
        <path d="M622 150L640 176L606 176Z" fill="#f07832" stroke="#1b2a25" stroke-width="4" stroke-linejoin="round"/>
        ${wheel(452, 152, 26, '#f07832')}${wheel(522, 152, 26, '#f07832')}${wheel(590, 160, 18, '#e62355')}
      </g>
    </svg>`;

  let curTrain = null;

  function endTrain() {
    const c = curTrain;
    if (!c) return;
    curTrain = null;
    c.done = true;
    c.anims.forEach(a => { try { a.cancel(); } catch (e) { /* ignoruj */ } });
    c.timers.forEach(clearTimeout);
    cancelAnimationFrame(c.raf);
    c.layer.remove();
    c.resolve();
  }

  /** Vláček přijede zleva doprostřed, zastaví, v bublině se ozve a odjede doprava. */
  function train(text = TRAIN_TEXT) {
    endTrain();
    closeSay(true);
    return new Promise(resolve => {
      const vw = window.innerWidth, vh = window.innerHeight;
      const W = Math.round(Math.min(640, vw * .94)), H = Math.round(W * .3125);
      const scale = W / 640;
      const top = Math.round(vh * .66 - H * .89);                         // kola stojí na kolejích zhruba ve dvou třetinách výšky
      const reducedMotion = reduced();

      const layer = document.createElement('div');
      layer.id = 'tr';
      layer.innerHTML = `
        <div class="tr-track" aria-hidden="true"></div>
        <div class="tr-train" aria-hidden="true">${TRAIN_SVG}</div>
        <div class="tr-bubble" role="status"><span>${esc(text)}</span></div>`;
      document.body.appendChild(layer);

      const trackEl = layer.querySelector('.tr-track');
      const trainEl = layer.querySelector('.tr-train');
      const bubble = layer.querySelector('.tr-bubble');
      trainEl.style.cssText = `width:${W}px;height:${H}px;top:${top}px`;
      trackEl.style.top = Math.round(top + H * .885) + 'px';

      const c = curTrain = { layer, anims: [], timers: [], raf: 0, done: false, resolve };
      const later = (fn, ms) => c.timers.push(setTimeout(() => { if (!c.done) fn(); }, ms));
      layer.addEventListener('click', e => { if (e.target.closest('.tr-bubble, .tr-train')) endTrain(); });

      const x0 = -W - 24, x1 = Math.round((vw - W) / 2), x2 = vw + 24;
      const place = x => { trainEl.style.transform = `translateX(${x}px)`; };
      c.anims.push(layer.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, fill: 'both' }));

      /** Bublina nad lokomotivou; ocásek míří dolů na lokomotivu. */
      const showBubble = () => {
        const loco = layer.querySelector('.tr-loco').getBoundingClientRect();
        bubble.style.visibility = 'hidden';
        bubble.style.left = '0px';
        bubble.style.top = '0px';
        const b = bubble.getBoundingClientRect();
        const cx = loco.left + loco.width * .55;
        const left = clamp(cx - b.width / 2, 12, Math.max(12, vw - b.width - 12));
        const bt = Math.max(10, loco.top - b.height - 34);
        bubble.style.left = left + 'px';
        bubble.style.top = bt + 'px';
        bubble.style.setProperty('--tail-x', clamp(cx - left, 36, b.width - 36) + 'px');
        bubble.style.visibility = 'visible';
        if (!reducedMotion) {
          bubble.style.transformOrigin = `${clamp(cx - left, 0, b.width)}px 100%`;   // roste z místa, kam míří ocásek
          c.anims.push(bubble.animate([
            { transform: 'scale(.2) rotate(-8deg)', opacity: 0 },
            { transform: 'scale(1.1) rotate(2deg)', opacity: 1, offset: .6 },
            { transform: 'scale(1) rotate(-1deg)', opacity: 1 },
          ], { duration: 460, easing: 'cubic-bezier(.2,.9,.3,1)', fill: 'both' }));
        }
      };
      const hideBubble = () => {
        if (reducedMotion) { bubble.style.visibility = 'hidden'; return; }
        c.anims.push(bubble.animate([{ opacity: 1, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(.6)' }], { duration: 260, fill: 'forwards' }));
      };

      if (reducedMotion) {
        // bez jízdy: vláček jen stojí uprostřed, bublina se ukáže a vše zase zmizí
        place(x1);
        later(showBubble, 400);
        later(hideBubble, 4300);
        later(endTrain, 4800);
        return;
      }

      // Kola se otáčejí podle skutečně ujeté vzdálenosti (při brzdění a rozjíždění zpomalují a zrychlují); z komína jde dým.
      const wheels = [...layer.querySelectorAll('.tr-wh')].map(g => ({ g, r: +g.dataset.r * scale, a: 0 }));
      const chim = layer.querySelector('.tr-chim');
      let lastX = null, lastPuff = 0;
      const frame = now => {
        if (c.done) return;
        const x = trainEl.getBoundingClientRect().left;
        const dx = lastX === null ? 0 : x - lastX;
        lastX = x;
        wheels.forEach(w => {
          w.a += (dx / w.r) * 180 / Math.PI;
          w.g.style.transform = `rotate(${w.a}deg)`;
        });
        const gap = Math.abs(dx) > .4 ? 120 : 380;
        if (now - lastPuff > gap) {
          lastPuff = now;
          puff(chim.getBoundingClientRect(), Math.abs(dx));
        }
        c.raf = requestAnimationFrame(frame);
      };
      const puff = (r, speed) => {
        const size = rnd(16, 28) * (W / 520);
        const p = document.createElement('div');
        p.className = 'tr-puff';
        p.style.cssText = `left:${r.left + r.width / 2 - size / 2}px;top:${r.top - size * .6}px;width:${size}px;height:${size}px`;
        layer.appendChild(p);
        const a = p.animate([
          { transform: 'translate(0,0) scale(.5)', opacity: .9 },
          { transform: `translate(${-Math.min(90, 14 + speed * 9) - rnd(0, 24)}px,${-rnd(80, 130)}px) scale(${rnd(2, 2.8)})`, opacity: 0 },
        ], { duration: rnd(1300, 1900), easing: 'ease-out', fill: 'forwards' });
        a.onfinish = () => p.remove();
      };
      const IN = 2800, STAY = 3300, OUT = 2700;
      place(x0);
      c.raf = requestAnimationFrame(frame);
      c.anims.push(trainEl.animate([{ transform: `translateX(${x0}px)` }, { transform: `translateX(${x1}px)` }],
        { duration: IN, easing: 'cubic-bezier(.12,.62,.3,1)', fill: 'forwards' }));
      later(showBubble, IN + 150);
      later(hideBubble, IN + 150 + STAY);
      later(() => {
        c.anims.push(trainEl.animate([{ transform: `translateX(${x1}px)` }, { transform: `translateX(${x2}px)` }],
          { duration: OUT, easing: 'cubic-bezier(.6,0,.9,.55)', fill: 'forwards' }));
        c.anims.push(trackEl.animate([{ opacity: 1 }, { opacity: 1, offset: .7 }, { opacity: 0 }], { duration: OUT + 500, fill: 'forwards' }));
      }, IN + 150 + STAY + 320);
      later(endTrain, IN + 150 + STAY + 320 + OUT + 500);
    });
  }

  /* ---------- Napojení na akce v aplikaci ---------- */
  const sayTen = () => say(TEN.t, { emoji: '🕙' });
  const sayFirst = () => say(FIRST_ASSIGN, { emoji: '😅' });

  /** Po splnění úkolu: běžná oslava (u 1000. úkolu jednotlivce navíc vláček); u deseti hodin místo náhodné hlášky „Je deset hodin?!“. */
  function completed(t, res, personal) {
    personal = personal || [];
    const ten = !!(res && res.ten);
    if (personal.length && typeof Milestone !== 'undefined') Milestone.run({ task: t, people: personal });
    else if (typeof celebrate === 'function') celebrate(t, ten ? { custom: TEN } : undefined);
    else if (ten) enqueue(sayTen);
    if (personal.length && ten) enqueue(async () => { await clear(); await sayTen(); });   // milník má vlastní kartu, hláška přijde po ní
    if (personal.some(p => p.n === TRAIN_AT)) enqueue(async () => { await clear(); await train(); });
  }

  /** Po založení úkolu a po přiřazení hlavního pachatele (res = odpověď serveru). */
  function created(res) {
    if (res && res.ten) enqueue(async () => { await clear(); await sayTen(); });
    assigned(res);
  }
  function assigned(res) {
    if (res && res.first_assign) enqueue(async () => { await clear(); await sayFirst(); });
  }

  /* ---------- Rudá výstraha po odhlášení ---------- */
  let curBye = null;

  function closeBye(immediate) {
    const c = curBye;
    if (!c) return;
    curBye = null;
    clearTimeout(c.timer);
    document.removeEventListener('keydown', c.onKey, true);
    if (immediate || reduced()) c.layer.remove();
    else {
      c.layer.classList.add('leaving');
      setTimeout(() => c.layer.remove(), 300);
    }
    const first = byId('login-pw-lead');   // po zavření se zaostří první pole přihlášení (pokud je obrazovka vidět)
    if (first && first.offsetParent !== null && document.body.classList.contains('logged-out')) first.focus();
    c.resolve();
  }

  /** Velká rudá hláška po odhlášení: výstraha, razítko, text o odpustku, padající groše. Splní se po zavření. */
  function bye(text = BYE_TEXT) {
    closeBye(true);
    return new Promise(resolve => {
      const layer = document.createElement('div');
      layer.id = 'bye';
      layer.setAttribute('role', 'alertdialog');
      layer.setAttribute('aria-modal', 'true');
      layer.setAttribute('aria-labelledby', 'bye-h');
      layer.setAttribute('aria-describedby', 'bye-t');
      const words = String(text).split(/\s+/).map((w, i) => `<span class="bye-w" style="--i:${i}">${esc(w)}</span>`).join(' ');
      let rain = '';
      for (let i = 0; i < 16; i++) {
        const e = ['💰', '💰', '🙏', '💰', '📝'][i % 5];
        rain += `<i class="bye-rain" aria-hidden="true" style="--x:${Math.round(rnd(2, 96))}%;--d:${rnd(0, 6).toFixed(2)}s;--s:${rnd(5.5, 9.5).toFixed(2)}s;--z:${rnd(.9, 1.7).toFixed(2)};--r:${Math.round(rnd(-160, 160))}deg">${e}</i>`;
      }
      layer.innerHTML = `
        <div class="bye-rainbox" aria-hidden="true">${rain}</div>
        <div class="bye-card">
          <div class="bye-tape" aria-hidden="true"></div>
          <div class="bye-body">
            <div class="bye-warn" aria-hidden="true">⚠</div>
            <div class="bye-kicker" id="bye-h">Výstraha: odhlášení zaznamenáno</div>
            <div class="bye-stamp" aria-hidden="true">Dezerce!</div>
            <div class="bye-sub">Titio ti věřilo. Ty jsi klikl:a na Odhlásit.</div>
            <p class="bye-t" id="bye-t">${words}</p>
            <button type="button" class="bye-btn">Dobře, kaju se</button>
          </div>
          <div class="bye-bar" aria-hidden="true"><i style="animation-duration:${BYE_MS}ms"></i></div>
          <div class="bye-tape" aria-hidden="true"></div>
        </div>`;
      document.body.appendChild(layer);
      const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeBye(false); }
        else if (e.key === 'Tab') { e.preventDefault(); layer.querySelector('.bye-btn').focus(); }   // fokus zůstává v okně
      };
      document.addEventListener('keydown', onKey, true);
      curBye = { layer, resolve, onKey, timer: setTimeout(() => closeBye(false), BYE_MS) };
      layer.querySelector('.bye-btn').addEventListener('click', () => closeBye(false));
      layer.addEventListener('click', e => { if (e.target === layer || e.target.classList.contains('bye-rainbox')) closeBye(false); });
      layer.querySelector('.bye-btn').focus({ preventScroll: true });
      setTimeout(() => { if (curBye && curBye.layer === layer) layer.querySelector('.bye-btn').focus({ preventScroll: true }); }, 80);   // přebije zaostření přihlašovacího pole
    });
  }

  /* ---------- „Kdo jsi?“ při úplně prvním přihlášení ---------- */
  let curWho = null;

  function closeWho() {
    const c = curWho;
    if (!c) return;
    curWho = null;
    try { c.dlg.close(); } catch (e) { /* už zavřeno */ }
    c.dlg.remove();
    c.resolve(false);
  }

  /**
   * Zeptá se „Kdo jsi?“ a nechá člověka odpovědět (bez odpovědi se okno nezavře). Po odeslání zavolá onAnswer(text)
   * (tam se odpověď odešle na server a zapíše, že už se neptáme), ukáže hlášku „Tak to jsi borec!…“ a splní se
   * po jejím zavření (true). Když okno zavře odhlášení, splní se s false.
   * o.logged === false znamená, že server odpověď nikam nezapisuje (poznámka pod polem se tomu přizpůsobí).
   */
  function whoAmI(onAnswer, o = {}) {
    closeWho();
    return new Promise(resolve => {
      const dlg = document.createElement('dialog');
      dlg.id = 'intro';
      dlg.setAttribute('aria-labelledby', 'intro-h');
      dlg.innerHTML = `
        <form class="intro-f" novalidate autocomplete="off">
          <div class="intro-sky" aria-hidden="true"></div>
          <h2 id="intro-h" class="intro-q">Kdo jsi?</h2>
          <textarea id="intro-a" rows="3" maxlength="500" placeholder="Odpověz…" aria-labelledby="intro-h"></textarea>
          <button class="intro-go" disabled>Odpovědět</button>
          <p class="intro-hint">${o.logged === false ? 'Odpověď se nikam neukládá. Jen ty ji budeš vědět.' : 'Odpověď se zapíše do textového souboru na serveru. Přečte si ji správce úkolníčku.'}</p>
        </form>`;
      document.body.appendChild(dlg);
      const form = dlg.firstElementChild, ta = byId('intro-a'), go = form.querySelector('.intro-go');
      curWho = { dlg, resolve };
      ta.addEventListener('input', () => { go.disabled = !ta.value.trim(); });
      ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });
      dlg.addEventListener('cancel', e => e.preventDefault());   // Esc otázku nezavře: nejdřív se odpoví
      form.addEventListener('submit', async e => {
        e.preventDefault();
        if (!ta.value.trim() || curWho === null || curWho.dlg !== dlg) return;
        go.disabled = true;
        ta.readOnly = true;
        curWho = null;   // odpovězeno: od teď už okno nezavře odhlášení, jen se dokončí
        try { await onAnswer(ta.value.trim().slice(0, 500)); } catch (err) { /* zapsat se nepovedlo, hláška se ukáže stejně */ }
        dlg.classList.add('leaving');
        await new Promise(r => setTimeout(r, reduced() ? 0 : 320));
        try { dlg.close(); } catch (err) { /* už zavřeno */ }
        dlg.remove();
        await say(WHO_REPLY, { emoji: '🚀' });
        resolve(true);
      });
      dlg.showModal();
      setTimeout(() => ta.focus(), 30);
    });
  }

  function stop() { closeSay(true); endTrain(); }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && (curSay || curTrain)) stop(); });

  return { completed, created, assigned, say, train, bye, closeBye, whoAmI, closeWho, stop, TEN, FIRST_ASSIGN, TRAIN_TEXT, BYE_TEXT, WHO_REPLY };
})();
