/* Úkolníček – podúkoly, historie změn, šablony úkolů a odběry kalendáře
 * Soubor se dotahuje sám, až když je potřeba (detail úkolu, patička). Podúkoly vidí a odškrtávají všichni, kdo úkol vidí;
 * historii změn, šablony a odběry kalendáře mají jen vedoucí a superadmin. */
'use strict';

const Plus = (() => {
  const SUB_MAX = 50;
  const SUB_TEXT_MAX = 1000;                 // stejně jako na serveru (SUBTASK_TEXT_MAX)
  const drafts = new Map();                  // rozepsaný text nového podúkolu podle úkolu (nepřijde se o něj zavřením detailu)
  let editing = false;                       // právě se přepisuje text podúkolu: seznam se nesmí překreslit pod rukama
  let sdrag = null;                          // právě se přetahuje podúkol (řazení)
  let moveChain = Promise.resolve();         // přesuny se na server posílají jeden po druhém, ať dorazí ve stejném pořadí
  const GRIP = '<svg viewBox="0 0 12 18" width="12" height="18" aria-hidden="true" focusable="false"><g fill="currentColor"><circle cx="3" cy="3" r="1.6"/><circle cx="9" cy="3" r="1.6"/><circle cx="3" cy="9" r="1.6"/><circle cx="9" cy="9" r="1.6"/><circle cx="3" cy="15" r="1.6"/><circle cx="9" cy="15" r="1.6"/></g></svg>';
  const hist = { id: null, at: '', items: null, loading: false, again: false };
  let tplCache = null;
  let tplDay = '';                           // den, kdy se šablony načetly (šablona s pevným datem má „nejbližší datum“ spočítané k tomu dni)

  const canAdmin = () => !isRestricted();    // vedoucí a superadmin

  /* ===================== PODÚKOLY ===================== */
  function subsHost() { return $('#p-subs'); }

  function mountPanel(id) {
    const h = subsHost();
    if (!h) return;
    hist.id = id; hist.at = ''; hist.items = null;
    h.innerHTML = `
      <div class="cm-head"><span class="sec-title">${ICON.subs}<span>Podúkoly</span></span><span class="cm-n" id="sub-n"></span></div>
      <div class="sub-prog" id="sub-prog" hidden><i></i></div>
      <ul class="sub-list" id="sub-list"></ul>
      <form class="sub-add" id="sub-add" novalidate>
        <textarea id="sub-new" rows="1" maxlength="${SUB_TEXT_MAX}" enterkeyhint="send" placeholder="Přidat podúkol…" aria-label="Nový podúkol" autocomplete="off"></textarea>
        <button type="submit" class="btn primary sub-send" id="sub-send">Přidat</button>
      </form>
      <p class="hint" id="sub-full" hidden>Víc než ${SUB_MAX} podúkolů u jednoho úkolu není potřeba. Rozděl ho raději na víc úkolů.</p>`;
    h.onclick = subClick;
    h.onchange = subChange;
    h.onkeydown = subKey;
    mountAdd(id);
    mountPhotos(id);
    h.onpaste = subPaste;
    h.onpointerdown = gripDown;
    h.oncontextmenu = e => { if (e.target.closest('.sub-grip')) e.preventDefault(); };   // dlouhý stisk za úchyt na telefonu nemá otvírat nabídku
    const hh = $('#p-hist');
    if (hh) {
      hh.hidden = !canAdmin();
      if (canAdmin()) {
        hh.innerHTML = `
          <details id="hist-d"><summary><span class="sec-title">${ICON.hist}<span>Historie změn</span></span><span class="cm-n" id="hist-n"></span></summary>
            <ol class="hist-list" id="hist-list"><li class="muted">Načítám…</li></ol></details>
          <div class="p-tpl"><button type="button" class="btn sm" id="p-tpl" title="Uloží název, popis, podúkoly, odkazy, red flag a opakování jako šablonu, ze které půjde založit další úkol">${ICON.tpl}<span>Uložit jako šablonu</span></button></div>`;
        $('#hist-d').addEventListener('toggle', () => { if ($('#hist-d').open) loadHistory(true); });
        $('#p-tpl').onclick = () => saveAsTemplate(App.openId);
      }
    }
    const t = task(id);
    if (t) sync(t);
  }

  /** Překreslí seznam podúkolů a (u otevřené historie) historii; políčko pro nový podúkol nechá být. */
  function sync(t) {
    syncPhotos(t);
    const list = $('#sub-list');
    if (!list || !t) return;
    const subs = t.subs || [];
    const nd = subs.filter(s => s.done).length;
    $('#sub-n').textContent = subs.length ? nd + '/' + subs.length : '';
    const prog = $('#sub-prog');
    prog.hidden = !subs.length;
    if (subs.length) $('i', prog).style.width = Math.round(100 * nd / subs.length) + '%';
    prog.classList.toggle('all', !!subs.length && nd === subs.length);
    if (!editing && !sdrag) {
      // Seznam se při každé změně kreslí znovu; fokus na úchytu nebo zaškrtávátku se proto po překreslení vrátí (jinak by přestaly fungovat šipky).
      const ae = document.activeElement, keep = ae && list.contains(ae) && ae.closest('.sub')
        ? { sid: ae.closest('.sub').dataset.sid, grip: ae.classList.contains('sub-grip') } : null;
      list.classList.toggle('sortable', subs.length > 1);
      list.innerHTML = subs.map(s => `<li class="sub${s.done ? ' done' : ''}" data-sid="${s.id}">
        ${subs.length > 1 ? `<span class="sub-grip" role="button" tabindex="0" title="Přetáhni nahoru nebo dolů (nebo šipkami ↑ ↓)" aria-label="Přesunout podúkol: ${esc(s.text)}. Šipkou nahoru nebo dolů ho posuneš.">${GRIP}</span>` : ''}
        <label class="sub-chk" title="${s.done ? 'Vrátit mezi nehotové' : 'Odškrtnout'}"><input type="checkbox"${s.done ? ' checked' : ''} aria-label="${esc(s.text)}"><span class="box" aria-hidden="true">✓</span></label>
        <span class="sub-text" data-sedit tabindex="0" title="Klikni pro přepsání">${esc(s.text)}</span>
        <button type="button" class="sub-del" data-sdel title="Odebrat podúkol" aria-label="Odebrat podúkol: ${esc(s.text)}">✕</button>
      </li>`).join('');
      if (keep) {
        const li = list.querySelector('.sub[data-sid="' + keep.sid + '"]');
        const el = li && (keep.grip ? li.querySelector('.sub-grip') : li.querySelector('.sub-chk input'));
        if (el) el.focus({ preventScroll: true });
      }
    }
    $('#sub-add').hidden = subs.length >= SUB_MAX;
    $('#sub-full').hidden = subs.length < SUB_MAX;
    if (canAdmin() && $('#hist-d') && $('#hist-d').open && hist.at !== (t.updated_at || '')) loadHistory(false);
  }

  /** Odpověď serveru přepíše podúkoly úkolu (a celý stav se překreslí). */
  function applySubs(id, subs) {
    const t = task(id);
    if (!t || !Array.isArray(subs)) return;
    t.subs = subs;
    render();
  }

  async function subCall(id, action, body) {
    const res = await act(action, body);
    if (res) { applySubs(id, res.subs); historyChanged(id); }
    return res;
  }

  function subClick(e) {
    const id = App.openId;
    if (!id) return;
    const li = e.target.closest('.sub');
    if (e.target.closest('[data-sdel]') && li) {
      const t = task(id);
      if (t) { t.subs = t.subs.filter(s => s.id !== +li.dataset.sid); render(); }
      return subCall(id, 'sub_delete', { id: +li.dataset.sid });
    }
    const tx = e.target.closest('[data-sedit]');
    if (tx && li) return startEdit(tx, id, +li.dataset.sid);
  }

  function subChange(e) {
    const id = App.openId;
    const li = e.target.closest('.sub');
    if (!id || !li || e.target.type !== 'checkbox') return;
    const t = task(id), s = t && t.subs.find(x => x.id === +li.dataset.sid);
    if (!s) return;
    s.done = e.target.checked;   // hned, ať se zaškrtnutí nezdá pomalé
    render();
    subCall(id, 'sub_update', { id: s.id, done: s.done });
  }

  function startEdit(span, id, sid) {
    if (editing) return;
    const t = task(id), s = t && t.subs.find(x => x.id === sid);
    if (!s) return;
    editing = true;
    const inp = document.createElement('textarea');
    inp.className = 'sub-edit'; inp.rows = 1; inp.maxLength = SUB_TEXT_MAX; inp.value = s.text; inp.setAttribute('aria-label', 'Text podúkolu');
    inp.setAttribute('enterkeyhint', 'done');
    span.replaceWith(inp);
    autosize(inp);
    inp.focus(); inp.select();
    let finished = false;
    const finish = save => {
      if (finished) return;
      finished = true;
      editing = false;
      const v = inp.value.trim().replace(/\s+/g, ' ');
      if (save && v && v !== s.text) { s.text = v; render(); subCall(id, 'sub_update', { id: sid, text: v }); }
      else render();
    };
    inp.addEventListener('keydown', ev => {
      if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); finish(false); }
    });
    inp.addEventListener('input', () => autosize(inp));
    onEnter(inp, () => finish(true));
    inp.addEventListener('blur', () => finish(true));
  }

  /** Pole se přizpůsobí délce textu (až ~7 řádků, dál se v něm rolují). */
  function autosize(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight + 2, 190) + 'px';
  }

  /**
   * Enter v textovém poli odešle. Na telefonu se na klávesnici Enter často vůbec nehlásí jako klávesa (psaní s našeptávačem je „skládání textu“,
   * prohlížeč pošle kód 229), a v poli víc řádků se pak jen zalomí řádek a nic se neodešle. Proto se hlídá klávesa Enter, událost
   * „vkládá se zalomení řádku“ i znak konce řádku, který se do pole dostal, a nechá se jen první z nich.
   */
  function onEnter(el, fn) {
    let last = 0;
    const go = ev => {
      if (ev) ev.preventDefault();
      const now = Date.now();
      if (now - last < 60) return;   // jeden stisk klávesy může spustit víc událostí za sebou; další podúkol se píše pomaleji
      last = now;
      el.value = el.value.replace(/[\r\n]+/g, ' ');
      fn();
    };
    el.addEventListener('keydown', ev => { if ((ev.key === 'Enter' || ev.keyCode === 13) && !ev.shiftKey && !ev.ctrlKey && !ev.altKey) go(ev); });
    el.addEventListener('beforeinput', ev => { if (ev.inputType === 'insertLineBreak' || ev.inputType === 'insertParagraph') go(ev); });
    el.addEventListener('input', ev => { if (/^insert(LineBreak|Paragraph)$/.test(ev.inputType || '') || ev.data === '\n') go(null); });
  }

  /** Formulář nového podúkolu: tlačítko Přidat, Enter, rozepsaný text se pamatuje. */
  function mountAdd(id) {
    const form = $('#sub-add'), inp = $('#sub-new'), btn = $('#sub-send');
    if (!form || !inp) return;
    if (drafts.has(id)) { inp.value = drafts.get(id); autosize(inp); }
    const send = () => {
      const v = inp.value;
      if (!v.trim()) { inp.focus(); return; }
      inp.value = ''; drafts.delete(id); autosize(inp);
      addSub(id, v).catch(() => null).then(res => {
        const n = $('#sub-new');
        if (!n || App.openId !== id) return;
        if (!res && !n.value) { n.value = v; drafts.set(id, v); autosize(n); }   // neodešlo se (chyba, limit): rozepsaný text zůstane v poli
        n.focus();
      });
    };
    form.addEventListener('submit', ev => { ev.preventDefault(); send(); });
    inp.addEventListener('input', () => { autosize(inp); if (inp.value) drafts.set(id, inp.value); else drafts.delete(id); });
    onEnter(inp, send);
    // Klepnutí na Přidat nesmí z pole sebrat zaměření, jinak se na telefonu po každém podúkolu zavře klávesnice.
    btn.addEventListener('mousedown', ev => ev.preventDefault());
  }

  async function addSub(id, text) {
    const v = String(text).trim().replace(/\s+/g, ' ');
    if (!v) return;
    const t = task(id);
    if (t && (t.subs || []).length >= SUB_MAX) return toast('Nejvýše ' + SUB_MAX + ' podúkolů u jednoho úkolu.', true);
    return subCall(id, 'sub_add', { task_id: id, text: v });
  }

  function subKey(e) {
    const grip = e.target.closest && e.target.closest('.sub-grip');
    if (grip && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
      e.preventDefault();
      const li = grip.closest('.sub'), t = task(App.openId);
      const from = t ? t.subs.findIndex(x => x.id === +li.dataset.sid) : -1;
      if (from >= 0) moveSub(App.openId, +li.dataset.sid, from + (e.key === 'ArrowUp' ? -1 : 1), true);
      return;
    }
  }

  /* ---------- Řazení podúkolů tažením za úchyt (myš, dotyk i klávesnice) ---------- */
  /** Přesune podúkol na nové místo v seznamu (hned v zařízení) a pošle to serveru. */
  function moveSub(id, sid, to, keepFocus) {
    const t = task(id);
    if (!t || !Array.isArray(t.subs)) return;
    const from = t.subs.findIndex(x => x.id === sid);
    if (from < 0 || to < 0 || to >= t.subs.length || to === from) return;
    const [m] = t.subs.splice(from, 1);
    t.subs.splice(to, 0, m);
    const next = t.subs[to + 1];
    render();
    if (keepFocus) { const g = $('#sub-list .sub[data-sid="' + sid + '"] .sub-grip'); if (g) g.focus(); }
    moveChain = moveChain.then(() => subCall(id, 'sub_move', { id: sid, before_id: next ? next.id : null })).catch(() => {});
  }

  function gripDown(e) {
    const grip = e.target.closest && e.target.closest('.sub-grip');
    if (!grip || sdrag || (e.pointerType === 'mouse' && e.button !== 0)) return;
    const li = grip.closest('.sub'), list = $('#sub-list');
    if (!li || !list || editing) return;
    const items = Array.from(list.children);
    if (items.length < 2) return;
    const sc = list.closest('.panel-body') || document.scrollingElement;
    const rects = items.map(x => x.getBoundingClientRect());
    const idx = items.indexOf(li);
    const gap = Math.max(0, rects[1].top - rects[0].bottom);
    sdrag = { id: App.openId, sid: +li.dataset.sid, li, list, items, sc, grip, pid: e.pointerId, idx, target: idx, y0: e.clientY, y: e.clientY, s0: sc.scrollTop,
      mids: rects.map(r => r.top + r.height / 2 + sc.scrollTop), step: rects[idx].height + gap, started: false, raf: 0 };
    try { grip.setPointerCapture(e.pointerId); } catch (err) { /* nevadí */ }
    document.addEventListener('pointermove', gripMove, { passive: false });
    document.addEventListener('pointerup', gripUp);
    document.addEventListener('pointercancel', gripCancel);
    window.addEventListener('keydown', gripEsc, true);
    e.preventDefault();   // žádný výběr textu ani nativní tažení
  }

  function gripMove(e) {
    const d = sdrag;
    if (!d || e.pointerId !== d.pid) return;
    d.y = e.clientY;
    if (!d.started) {
      if (Math.abs(d.y - d.y0) < 4) return;
      d.started = true;
      App.dragging = true;   // po dobu tažení se nic nepřekresluje (ani pravidelným obnovením)
      d.li.classList.add('dragging');
      d.list.classList.add('reordering');
      document.body.classList.add('sub-dragging');
      d.raf = requestAnimationFrame(gripLoop);
    }
    if (e.cancelable) e.preventDefault();
    gripUpdate();
  }

  function gripUpdate() {
    const d = sdrag;
    if (!d || !d.started) return;
    const dy = (d.y - d.y0) + (d.sc.scrollTop - d.s0);
    d.li.style.transform = 'translateY(' + dy + 'px)';
    const center = d.mids[d.idx] + dy;
    let target = 0;
    d.mids.forEach((m, i) => { if (i !== d.idx && m < center) target++; });
    d.target = target;
    d.items.forEach((el, i) => {
      if (i === d.idx) return;
      let shift = 0;
      if (target > d.idx && i > d.idx && i <= target) shift = -d.step;
      else if (target < d.idx && i >= target && i < d.idx) shift = d.step;
      el.style.transform = shift ? 'translateY(' + shift + 'px)' : '';
    });
  }

  /** U okraje detailu se při tažení posouvá obsah, ať jde podúkol dotáhnout i mimo viditelnou část. */
  function gripLoop() {
    const d = sdrag;
    if (!d || !d.started) return;
    const r = d.sc === document.scrollingElement ? { top: 0, bottom: innerHeight } : d.sc.getBoundingClientRect();
    const edge = 56;
    let v = 0;
    if (d.y < r.top + edge) v = -Math.min(18, Math.ceil((r.top + edge - d.y) / 3));
    else if (d.y > r.bottom - edge) v = Math.min(18, Math.ceil((d.y - (r.bottom - edge)) / 3));
    if (v) { d.sc.scrollTop += v; gripUpdate(); }
    d.raf = requestAnimationFrame(gripLoop);
  }

  function gripEnd(commit) {
    const d = sdrag;
    if (!d) return;
    sdrag = null;
    cancelAnimationFrame(d.raf);
    document.removeEventListener('pointermove', gripMove);
    document.removeEventListener('pointerup', gripUp);
    document.removeEventListener('pointercancel', gripCancel);
    window.removeEventListener('keydown', gripEsc, true);
    try { d.grip.releasePointerCapture(d.pid); } catch (err) { /* nevadí */ }
    if (!d.started) return;
    d.items.forEach(el => { el.style.transform = ''; });
    d.li.classList.remove('dragging');
    d.list.classList.remove('reordering');
    document.body.classList.remove('sub-dragging');
    App.dragging = false;
    if (commit && d.target !== d.idx && App.openId === d.id) moveSub(d.id, d.sid, d.target);
    else render();
  }
  function gripUp(e) { if (sdrag && e.pointerId === sdrag.pid) gripEnd(true); }
  function gripCancel(e) { if (sdrag && e.pointerId === sdrag.pid) gripEnd(false); }
  function gripEsc(e) {
    if (e.key !== 'Escape' || !sdrag) return;
    e.stopPropagation(); e.preventDefault();   // Esc zruší jen tažení, detail zůstane otevřený
    gripEnd(false);
  }

  /** Vložený víceřádkový text (třeba seznam z poznámek) se rozdělí na podúkoly po řádcích. */
  async function subPaste(e) {
    if (e.target.id !== 'sub-new') return;
    const txt = (e.clipboardData && e.clipboardData.getData('text')) || '';
    const lines = txt.split(/\r?\n/).map(x => x.replace(/^\s*(?:[-*•▪◦]|\d+[.)]|\[[ xX]?\])\s*/, '').trim()).filter(Boolean);
    if (lines.length < 2) return;
    e.preventDefault();
    const id = App.openId;
    for (const l of lines) { if (App.openId !== id) break; if (!(await addSub(id, l))) break; }
    const n = $('#sub-new'); if (n) n.focus();
  }

  /* ===================== FOTKY ===================== */
  const PH_MAX = 12;                         // stejně jako na serveru (PHOTO_MAX_PER_TASK)
  const PH_SIDE = 1920;                      // delší strana po zmenšení v prohlížeči (telefon pak neposílá 5–10 MB)
  const PH_BUSY = new Set();                 // úkoly, do kterých se právě nahrává
  const phUrl = (id, thumb) => 'api.php?action=photo&id=' + id + (thumb ? '&t=1' : '');
  const phCount = n => n + ' ' + (n === 1 ? 'fotka' : n <= 4 ? 'fotky' : 'fotek');
  let lb = { tid: 0, i: 0 };                 // fotka otevřená ve zvětšení

  function phMsg(text, err = false) {
    const m = $('#ph-msg');
    if (!m) return;
    m.textContent = text || '';
    m.classList.toggle('ph-err', !!err);
  }

  function mountPhotos(id) {
    const h = $('#p-photos');
    if (!h) return;
    h.innerHTML = `
      <div class="cm-head"><span class="sec-title">${ICON.photo}<span>Fotky</span></span><span class="cm-n" id="ph-n"></span></div>
      <div class="ph-grid" id="ph-grid" hidden></div>
      <div class="ph-bar">
        <button type="button" class="btn sm" id="ph-add">＋ Přidat fotku</button>
        <input type="file" id="ph-file" accept="image/*" multiple hidden>
        <span class="hint ph-msg" id="ph-msg" role="status" aria-live="polite"></span>
      </div>`;
    const inp = $('#ph-file');
    $('#ph-add').onclick = () => { inp.value = ''; inp.click(); };
    inp.onchange = () => { const fs = [...inp.files]; inp.value = ''; phUpload(id, fs); };
    $('#ph-grid').onclick = e => {
      const b = e.target.closest('.ph-th');
      if (!b) return;
      const t = task(id);
      const i = ((t && t.photos) || []).findIndex(p => p.id === +b.dataset.pid);
      if (i >= 0) phOpen(id, i);
    };
    // Přetažení souborů z počítače na část s fotkami
    h.ondragover = e => { if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); h.classList.add('ph-drop'); } };
    h.ondragleave = e => { if (!h.contains(e.relatedTarget)) h.classList.remove('ph-drop'); };
    h.ondrop = e => {
      h.classList.remove('ph-drop');
      const fs = e.dataTransfer ? [...e.dataTransfer.files].filter(f => /^image\//.test(f.type)) : [];
      if (!fs.length) return;
      e.preventDefault();
      phUpload(id, fs);
    };
    const t = task(id);
    if (t) syncPhotos(t);
    if (PH_BUSY.has(id)) $('#ph-add').disabled = true;
  }

  /** Vložení obrázku ze schránky (Ctrl+V, třeba snímek obrazovky) do otevřeného detailu úkolu. */
  document.addEventListener('paste', e => {
    const id = App.openId;
    if (!id || !$('#p-photos') || !e.clipboardData) return;
    if ($('#dlg').open || $('#ph-lb') && $('#ph-lb').open) return;
    const fs = [...(e.clipboardData.files || [])].filter(f => /^image\//.test(f.type));
    if (!fs.length || e.clipboardData.getData('text/plain')) return;   // text se vkládá jako vždycky
    e.preventDefault();
    phUpload(id, fs);
  });

  /** Mřížka náhledů a počítadlo; kreslí se znovu jen když se změnil seznam fotek (kvůli blikání při obnově stavu). */
  function syncPhotos(t) {
    const g = $('#ph-grid');
    if (!g || !t) return;
    const ph = t.photos || [];
    const sig = ph.map(p => p.id).join(',');
    $('#ph-n').textContent = ph.length ? String(ph.length) : '';
    g.hidden = !ph.length;
    if (g.dataset.sig !== sig) {
      g.dataset.sig = sig;
      g.innerHTML = ph.map((p, i) => `<button type="button" class="ph-th" data-pid="${p.id}" title="Zvětšit fotku" aria-label="Zvětšit fotku ${i + 1} z ${ph.length}">
        <img src="${phUrl(p.id, true)}" alt="Fotka ${i + 1}" loading="lazy" decoding="async"></button>`).join('');
    }
    const add = $('#ph-add');
    if (add) {
      add.disabled = PH_BUSY.has(t.id) || ph.length >= PH_MAX;
      add.title = ph.length >= PH_MAX ? 'Nejvýše ' + PH_MAX + ' fotek u jednoho úkolu' : '';
    }
  }

  /** Fotku zmenší (delší strana nejvýš PH_SIDE) a uloží jako JPEG. To zároveň vyřeší HEIC z iPhonu a otočení podle EXIFu.
   *  Když to prohlížeč nezvládne, pošle se originál, pokud je to JPEG, PNG nebo WebP. */
  async function phPrepare(file) {
    if (!/^image\//.test(file.type) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(file.name || '')) {
      throw new Error('„' + (file.name || 'soubor') + '“ není obrázek.');
    }
    let src = null, bmp = null, url = '';
    try {
      if (window.createImageBitmap) {
        try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
        catch (e) { bmp = await createImageBitmap(file); }
        src = bmp;
      }
    } catch (e) { bmp = src = null; }
    if (!src) {
      url = URL.createObjectURL(file);
      src = await new Promise(ok => { const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = url; });
    }
    try {
      if (src) {
        const w = src.naturalWidth || src.width, h = src.naturalHeight || src.height;
        if (w > 0 && h > 0) {
          const k = Math.min(1, PH_SIDE / Math.max(w, h));
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.round(w * k));
          c.height = Math.max(1, Math.round(h * k));
          const x = c.getContext('2d');
          x.fillStyle = '#fff';
          x.fillRect(0, 0, c.width, c.height);
          x.drawImage(src, 0, 0, c.width, c.height);
          const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.85));
          if (blob && blob.size > 0) return blob;
        }
      }
    } finally {
      if (bmp && bmp.close) bmp.close();
      if (url) URL.revokeObjectURL(url);
    }
    if (/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
    throw new Error('Tuhle fotku se nepodařilo zpracovat. Zkus ji uložit jako JPEG nebo PNG.');
  }

  async function phUpload(id, files) {
    files = files.filter(Boolean);
    const t = task(id);
    if (!files.length || !t || PH_BUSY.has(id)) return;
    const room = PH_MAX - (t.photos || []).length;
    if (room <= 0) { phMsg('Nejvýše ' + PH_MAX + ' fotek u jednoho úkolu.', true); return; }
    const skipped = Math.max(0, files.length - room);
    files = files.slice(0, room);
    PH_BUSY.add(id);
    const add = $('#ph-add');
    if (add) add.disabled = true;
    let ok = 0, err = '';
    for (let i = 0; i < files.length; i++) {
      if (App.openId === id) phMsg('Nahrávám ' + (files.length > 1 ? (i + 1) + '/' + files.length : 'fotku') + '…');
      try {
        const blob = await phPrepare(files[i]);
        const fd = new FormData();
        fd.append('task_id', String(id));
        fd.append('photo', blob, 'foto.jpg');
        const res = await api('photo_add', fd);
        const tt = task(id);
        if (tt) tt.photos = res.photos || [];
        ok++;
        if (App.openId === id && tt) syncPhotos(tt);
      } catch (e) {
        err = e.message || 'Nahrání se nepovedlo.';
        if (e.offline || e.cf) break;
      }
    }
    PH_BUSY.delete(id);
    const tt = task(id);
    if (App.openId === id) {
      if (tt) syncPhotos(tt);
      phMsg(err ? err + (ok ? ' (nahrálo se ' + ok + ')' : '') : (skipped ? 'Víc než ' + PH_MAX + ' fotek u úkolu není, ' + skipped + ' se nenahrálo.' : ''), !!err);
    }
    if (err) toast(err, true);
    if (ok && typeof render === 'function') render();
  }

  /* --- zvětšení --- */
  function lbBuild() {
    let d = $('#ph-lb');
    if (d) return d;
    d = document.createElement('dialog');
    d.id = 'ph-lb';
    d.className = 'ph-lb';
    d.setAttribute('aria-label', 'Fotka');
    d.innerHTML = `<div class="ph-lb-in">
      <img id="ph-lb-img" alt="">
      <button type="button" class="ph-lb-nav prev" id="ph-lb-prev" aria-label="Předchozí fotka">‹</button>
      <button type="button" class="ph-lb-nav next" id="ph-lb-next" aria-label="Další fotka">›</button>
      <div class="ph-lb-bar">
        <span class="ph-lb-cap" id="ph-lb-cap"></span>
        <a class="btn sm" id="ph-lb-open" target="_blank" rel="noopener">Otevřít zvlášť</a>
        <button type="button" class="btn sm danger" id="ph-lb-del">Smazat</button>
        <button type="button" class="btn sm" id="ph-lb-x">Zavřít</button>
      </div></div>`;
    document.body.appendChild(d);
    $('#ph-lb-x', d).onclick = () => d.close();
    $('#ph-lb-prev', d).onclick = () => lbGo(-1);
    $('#ph-lb-next', d).onclick = () => lbGo(1);
    $('#ph-lb-del', d).onclick = lbDelete;
    d.addEventListener('click', e => { if (e.target === d || e.target.classList.contains('ph-lb-in')) d.close(); });   // klepnutí mimo fotku zavře
    d.addEventListener('keydown', e => {
      if (e.key === 'Escape') { e.stopPropagation(); return; }   // zavře se jen zvětšení, ne detail úkolu pod ním
      if (e.key === 'ArrowLeft') { e.preventDefault(); lbGo(-1); }
      if (e.key === 'ArrowRight') { e.preventDefault(); lbGo(1); }
    });
    let sx = null;   // tažení prstem doleva a doprava listuje
    d.addEventListener('touchstart', e => { sx = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
    d.addEventListener('touchend', e => {
      if (sx === null) return;
      const dx = e.changedTouches[0].clientX - sx;
      sx = null;
      if (Math.abs(dx) > 60) lbGo(dx < 0 ? 1 : -1);
    }, { passive: true });
    return d;
  }

  function lbShow() {
    const d = $('#ph-lb'), t = task(lb.tid), ph = (t && t.photos) || [];
    if (!d || !ph.length) { if (d && d.open) d.close(); return; }
    lb.i = Math.max(0, Math.min(ph.length - 1, lb.i));
    const p = ph[lb.i];
    $('#ph-lb-img', d).src = phUrl(p.id);
    $('#ph-lb-img', d).alt = 'Fotka ' + (lb.i + 1) + ' z ' + ph.length;
    $('#ph-lb-cap', d).textContent = (lb.i + 1) + '/' + ph.length + (p.by ? ' · ' + p.by : '') + (p.at ? ' · ' + fmtDateTime(p.at) : '');
    $('#ph-lb-open', d).href = phUrl(p.id);
    $('#ph-lb-prev', d).hidden = $('#ph-lb-next', d).hidden = ph.length < 2;
  }

  function lbGo(step) {
    const t = task(lb.tid), n = ((t && t.photos) || []).length;
    if (n < 2) return;
    lb.i = (lb.i + step + n) % n;
    lbShow();
  }

  function phOpen(tid, i) {
    lb = { tid, i };
    const d = lbBuild();
    lbShow();
    if (!d.open) d.showModal();
  }

  async function lbDelete() {
    const t = task(lb.tid), p = t && (t.photos || [])[lb.i];
    if (!p || !confirm('Smazat tuhle fotku? Nejde to vrátit.')) return;
    const d = $('#ph-lb');
    try {
      const res = await api('photo_delete', { id: p.id });
      t.photos = res.photos || [];
      if (App.openId === t.id) syncPhotos(t);
      if (typeof render === 'function') render();
      if (!t.photos.length) { if (d.open) d.close(); return; }
      lb.i = Math.min(lb.i, t.photos.length - 1);
      lbShow();
    } catch (e) {
      if (d.open) d.close();
      toast(e.message || 'Fotku se nepodařilo smazat.', true);
    }
  }

  /* ===================== HISTORIE ZMĚN ===================== */
  async function loadHistory(showLoading) {
    const id = App.openId, t = task(id);
    if (!id || !t) return;
    if (hist.loading) { hist.again = true; return; }   // změna přišla za běhu načítání: po něm se načte ještě jednou
    hist.loading = true;
    const list = $('#hist-list');
    if (list && showLoading && !hist.items) list.innerHTML = '<li class="muted">Načítám…</li>';
    try {
      const res = await api('task_history&task_id=' + id);
      if (App.openId !== id) return;
      hist.items = res.history || [];
      hist.at = t.updated_at || '';
      drawHistory();
    } catch (e) {
      const l = $('#hist-list');
      if (l && App.openId === id) l.innerHTML = '<li class="muted">Historii se nepodařilo načíst: ' + esc(e.message) + '</li>';
    } finally {
      hist.loading = false;
      if (hist.again) { hist.again = false; if (App.openId === id) loadHistory(false); }
    }
  }

  /** Úkol se právě změnil (z tohoto okna): je-li historie rozbalená, načte se znovu. */
  function historyChanged(id) {
    if (canAdmin() && App.openId === id && $('#hist-d') && $('#hist-d').open) loadHistory(false);
  }

  function drawHistory() {
    const list = $('#hist-list');
    if (!list) return;
    const items = hist.items || [];
    $('#hist-n').textContent = items.length ? String(items.length) : '';
    list.innerHTML = items.length
      ? items.map(h => `<li class="${h.actor_kind === 'system' ? 'sys' : ''}"><time>${esc(fmtDateTime(h.at))}</time><span class="h-who">${esc(h.actor)}</span><span class="h-what">${esc(h.detail)}</span></li>`).join('')
      : '<li class="muted">Zatím nic zapsaného.</li>';
  }

  /* ===================== ŠABLONY ===================== */
  async function templates(force = false) {
    if (!canAdmin()) return [];
    if (tplCache && !force && tplDay === ((App.s && App.s.today) || '')) return tplCache;
    try { tplCache = (await api('templates')).templates || []; tplDay = (App.s && App.s.today) || ''; }
    catch (e) { tplCache = tplCache || []; }
    return tplCache;
  }

  const tplMeta = t => [
    t.subs.length ? 'podúkolů: ' + t.subs.length : '', t.links.length ? 'odkazů: ' + t.links.length : '', t.red_flag ? '🚩 red flag' : '',
    t.recur_every > 0 ? '🔁 ' + recurText(t.recur_every, t.recur_unit) : '',
    t.due_fixed ? 'smrtolajna ' + fixedLabel(t.due_fixed) + (t.due_next ? ' (nejbližší ' + fmtDateTime(t.due_next) + ')' : '')
      : t.due_days !== null ? 'smrtolajna za ' + t.due_days + ' ' + (t.due_days === 1 ? 'den' : t.due_days >= 2 && t.due_days <= 4 ? 'dny' : 'dní') : '',
    t.due_time && (t.due_fixed || t.due_days !== null) ? 'v ' + t.due_time : '',
  ].filter(Boolean).join(' · ') || 'jen název a popis';

  /** Přepínač „Úkoly | Kategorie“ nahoře v oknech šablon. */
  const tplTabs = on => `<div class="tpl-tabs" role="tablist"><button type="button" role="tab" class="${on === 'task' ? 'on' : ''}" aria-selected="${on === 'task'}" data-tab="task">Úkoly</button><button type="button" role="tab" class="${on === 'cat' ? 'on' : ''}" aria-selected="${on === 'cat'}" data-tab="cat">Celé kategorie</button></div>`;

  async function openTemplates() {
    if (!canAdmin()) return;
    await templates(true);
    drawTemplateList();
  }

  function drawTemplateList() {
    const list = tplCache || [];
    openDialog(`
      <h3>Šablony</h3>
      ${tplTabs('task')}
      <p class="hint">Hotový vzor úkolu s podúkoly, odkazy, red flag a opakováním. Název šablony je zároveň název úkolu. Při zakládání nového úkolu ji vybereš v nabídce „Šablona“. Smrtolajna šablony může být „za X dní od založení“, nebo ke konkrétnímu datu (třeba každý rok 30. 9.). Šablony vidí a mění všichni vedoucí.</p>
      <ul class="tpl-list">${list.length ? list.map(t => `<li data-tid="${t.id}">
          <div class="tpl-main"><strong>${esc(t.name)}</strong>${t.title && t.title !== t.name ? `<span class="tpl-title">${esc(t.title)}</span>` : ''}<span class="tpl-meta">${esc(tplMeta(t))}</span></div>
          <div class="tpl-btns"><button type="button" class="btn sm primary" data-tpl="use">Použít</button><button type="button" class="btn sm" data-tpl="edit">Upravit</button><button type="button" class="btn sm danger" data-tpl="del">Smazat</button></div>
        </li>`).join('') : '<li class="muted">Zatím tu žádná šablona není. Vytvoř ji tlačítkem níž, nebo v detailu úkolu přes „Uložit jako šablonu“.</li>'}</ul>
      <div class="actions"><button class="btn" id="tpl-close">Zavřít</button><button class="btn primary" id="tpl-new">＋ Nová šablona</button></div>`);
    $('#tpl-close').onclick = closeDialog;
    $('#tpl-new').onclick = () => editTemplate(null);
    $('.tpl-tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab === 'cat') withFile('katsab.js', () => Katsab.open()); };
    $('.tpl-list').onclick = async e => {
      const b = e.target.closest('[data-tpl]');
      const li = e.target.closest('li[data-tid]');
      if (!b || !li) return;
      const t = (tplCache || []).find(x => x.id === +li.dataset.tid);
      if (!t) return;
      if (b.dataset.tpl === 'use') { closeDialog(); return openNewTask(null, t.id); }
      if (b.dataset.tpl === 'edit') return editTemplate(t);
      if (!confirm('Smazat šablonu „' + t.name + '“?')) return;
      const res = await act('template_delete', { id: t.id });
      if (res) { tplCache = res.templates; drawTemplateList(); }
    };
  }

  function recOptions(sel) {
    return REC_PRESETS.map(p => `<option value="${p[0]}"${p[0] === sel ? ' selected' : ''}>${p[1]}</option>`).join('') + `<option value="custom"${sel === 'custom' ? ' selected' : ''}>Vlastní…</option>`;
  }

  /** Jednotka opakování zvolená v editoru ('' = neopakuje se) a po kolika. */
  function tplRecNow() {
    const k = $('#tp-rec').value;
    if (k === 'custom') return { every: Math.max(1, Math.min(365, parseInt($('#tp-rec-n').value, 10) || 1)), unit: $('#tp-rec-u').value };
    const p = REC_PRESETS.find(x => x[0] === k);
    return p && p[2] > 0 ? { every: p[2], unit: p[3] } : { every: 0, unit: '' };
  }

  /** Ovládání „konkrétního data“ podle opakování: den + měsíc (ročně / bez opakování), den v měsíci, nebo den v týdnu. */
  function fixedCtl(unit, fx) {
    const days = n => Array.from({ length: n }, (_, i) => `<option value="${i + 1}"${fx.d === i + 1 ? ' selected' : ''}>${i + 1}.</option>`).join('');
    if (unit === 'day') return '';
    if (unit === 'week') return `<select id="tp-fx-w" aria-label="Den v týdnu">${WEEKDAY_NAMES.map((n, i) => `<option value="${i + 1}"${fx.w === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
    if (unit === 'month') return `<select id="tp-fx-d" aria-label="Den v měsíci">${days(31)}</select><span>dne v měsíci</span>`;
    return `<select id="tp-fx-d" aria-label="Den">${days(31)}</select><select id="tp-fx-m" aria-label="Měsíc">${MONTH_NAMES.map((n, i) => `<option value="${i + 1}"${fx.m === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
  }

  /** Vybrané pevné datum jako řetězec pro server (Y:MM-DD | M:DD | W:N). */
  function readFixed(unit, fx) {
    if (unit === 'week') return 'W:' + ($('#tp-fx-w') ? +$('#tp-fx-w').value : fx.w);
    if (unit === 'month') return 'M:' + ($('#tp-fx-d') ? +$('#tp-fx-d').value : fx.d);
    const d = $('#tp-fx-d') ? +$('#tp-fx-d').value : fx.d, m = $('#tp-fx-m') ? +$('#tp-fx-m').value : fx.m;
    return 'Y:' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  /** Úprava / vytvoření šablony. `t` = existující šablona, null = nová, nebo hotová data (z úkolu) bez id. */
  function editTemplate(t, back = true) {
    const d = t || { name: '', title: '', description: '', subs: [], links: [], red_flag: false, recur_every: 0, recur_unit: '', due_days: null, due_fixed: null, due_time: null };
    const isNew = !d.id;
    const names0 = isNew ? (d.name || d.title || '') : '';
    const st = { links: (d.links || []).map(l => ({ url: l.url, title: l.title || '' })) };
    const rk = recKey(d.recur_every > 0 ? { every: d.recur_every, unit: d.recur_unit } : null);
    const td = (App.s.today || '').split('-').map(Number);
    const fx = { d: td[2] || 1, m: td[1] || 1, w: 1 };
    const fm = /^([YMW]):(.+)$/.exec(d.due_fixed || '');
    if (fm && fm[1] === 'Y') { const p = fm[2].split('-').map(Number); fx.m = p[0]; fx.d = p[1]; }
    else if (fm && fm[1] === 'M') fx.d = +fm[2];
    else if (fm && fm[1] === 'W') fx.w = +fm[2];
    const mode0 = d.due_fixed ? 'fixed' : (d.due_days !== null && d.due_days !== undefined ? 'days' : 'none');
    openDialog(`
      <h3>${d.id ? 'Upravit šablonu' : 'Nová šablona'}</h3>
      <label class="l" for="tp-name">${isNew ? 'Název šablony i úkolu' : 'Název šablony (a úkolu)'}</label>
      ${isNew
        ? `<textarea id="tp-name" rows="${Math.max(2, Math.min(6, names0.split('\n').length + 1))}" maxlength="6000" placeholder="Třeba: Úklid tábořiště&#10;Další opakovaný úkol na dalším řádku">${esc(names0)}</textarea>
      <p class="hint" id="tp-name-hint">Název šablony je zároveň název úkolu. Každý řádek založí jednu šablonu, takže jde najednou přidat víc opakovaných úkolů se stejným nastavením.</p>`
        : `<input type="text" id="tp-name" maxlength="300" placeholder="Třeba: Úklid tábořiště" value="${esc(d.name)}">${d.title && d.title !== d.name ? `
      <p class="hint" id="tp-name-hint">Šablona měla dosud jiný název úkolu („${esc(d.title)}“). Po uložení se úkol bude jmenovat stejně jako šablona.</p>` : ''}`}
      <label class="l" for="tp-desc">Popis</label>
      <textarea id="tp-desc" maxlength="5000" rows="3" placeholder="Poznámky a podrobnosti…">${esc(d.description)}</textarea>
      <label class="l" for="tp-subs">Podúkoly (každý na nový řádek)</label>
      <textarea id="tp-subs" rows="4" placeholder="Zamést&#10;Vynést koš">${esc((d.subs || []).join('\n'))}</textarea>
      <label class="l">Odkazy</label>
      <div id="tp-links">${linksFieldHtml()}</div>
      <label class="l" for="tp-rec">Opakování</label>
      <select id="tp-rec">${recOptions(rk)}</select>
      <div class="rec-custom" id="tp-rec-custom"${rk === 'custom' ? '' : ' hidden'}><span>každých</span><input type="number" id="tp-rec-n" min="1" max="365" value="${d.recur_every > 0 ? d.recur_every : 1}"><select id="tp-rec-u">
        ${[['day', 'dní'], ['week', 'týdnů'], ['month', 'měsíců'], ['year', 'let']].map(([v, n]) => `<option value="${v}"${d.recur_unit === v ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
      <label class="l">Smrtolajna</label>
      <div class="tp-due" id="tp-duebox" role="radiogroup" aria-label="Jak se určí smrtolajna">
        <label class="tp-opt"><input type="radio" name="tp-dm" value="none"${mode0 === 'none' ? ' checked' : ''}><span>bez smrtolajny</span></label>
        <label class="tp-opt"><input type="radio" name="tp-dm" value="days"${mode0 === 'days' ? ' checked' : ''}><span>za</span><input type="number" id="tp-due" min="0" max="3650" placeholder="7" value="${d.due_days === null || d.due_days === undefined ? '' : d.due_days}" aria-label="Počet dní od založení"><span>dní od založení úkolu</span></label>
        <label class="tp-opt" id="tp-fx-row"><input type="radio" name="tp-dm" value="fixed"${mode0 === 'fixed' ? ' checked' : ''}><span>ke konkrétnímu datu</span><span class="tp-fx" id="tp-fx"></span></label>
      </div>
      <p class="hint" id="tp-fx-hint"></p>
      <div class="tp-time" id="tp-timebox"><label for="tp-due-t">Čas smrtolajny (nepovinný)</label><input type="time" id="tp-due-t" class="due-time" value="${esc(d.due_time || '')}"></div>
      <p class="hint" id="tp-time-hint">Když čas vyplníš, úkol z šablony ho dostane a přesně v ten čas přijde hlavnímu pachateli i spolupachatelům zpráva na Discord.</p>
      <label class="dm-switch tp-red" title="Úkol ze šablony bude označený jako velmi důležitý"><input type="checkbox" id="tp-red"${d.red_flag ? ' checked' : ''}><span class="sw sw-red" aria-hidden="true"></span><span class="sw-t">red flag (velmi důležitý úkol)</span></label>
      <p class="hint" id="tp-err" role="alert" hidden></p>
      <div class="actions"><button class="btn" id="tp-cancel">${back ? 'Zpět' : 'Zrušit'}</button><button class="btn primary" id="tp-ok">Uložit šablonu</button></div>`);
    bindLinks($('#tp-links'), () => st.links, links => { st.links = links; });
    drawLinks($('#tp-links'), st.links);
    const mode = () => ($('input[name="tp-dm"]:checked') || {}).value || 'none';
    const setMode = v => { const r = $(`input[name="tp-dm"][value="${v}"]`); if (r && !r.disabled) r.checked = true; syncTime(); };
    const syncTime = () => { const on = mode() !== 'none'; $('#tp-due-t').disabled = !on; $('#tp-timebox').classList.toggle('off', !on); };   // čas patří ke smrtolajně
    let lastUnit = null;
    const drawFx = () => {
      const { every, unit } = tplRecNow();
      const u = every > 0 ? unit : '';
      if (lastUnit !== null && $('#tp-fx-d, #tp-fx-m, #tp-fx-w')) {   // zapamatovat si, co už bylo vybrané, ať se při změně opakování nic nevynuluje
        if ($('#tp-fx-d')) fx.d = +$('#tp-fx-d').value;
        if ($('#tp-fx-m')) fx.m = +$('#tp-fx-m').value;
        if ($('#tp-fx-w')) fx.w = +$('#tp-fx-w').value;
      }
      lastUnit = u;
      $('#tp-fx').innerHTML = fixedCtl(u, fx);
      const noFx = u === 'day';
      $('input[name="tp-dm"][value="fixed"]').disabled = noFx;
      $('#tp-fx-row').classList.toggle('off', noFx);
      if (noFx && mode() === 'fixed') setMode('days');
      $('#tp-fx-hint').textContent = noFx ? 'Opakování po dnech nejde vázat na konkrétní datum, zadej počet dní od založení.'
        : u === 'year' ? 'Například 30. září: úkol dostane nejbližší 30. 9. a další roky zase 30. 9., ne „za X dní od otevření“.'
        : u === 'month' ? 'Smrtolajna padne vždy na tenhle den v měsíci (29.–31. se v kratších měsících zkrátí na poslední den).'
        : u === 'week' ? 'Smrtolajna padne vždy na tenhle den v týdnu.'
        : 'Úkol dostane nejbližší takové datum od založení (letos, nebo příští rok).';
    };
    drawFx();
    $('#tp-rec').onchange = () => { $('#tp-rec-custom').hidden = $('#tp-rec').value !== 'custom'; drawFx(); };
    $('#tp-rec-n').oninput = drawFx;
    $('#tp-rec-u').onchange = drawFx;
    $('#tp-duebox').addEventListener('focusin', e => { if (e.target.id === 'tp-due') setMode('days'); });
    $('#tp-duebox').addEventListener('change', e => { if (e.target.closest('.tp-fx')) setMode('fixed'); syncTime(); });
    syncTime();
    $('#tp-cancel').onclick = () => (back ? drawTemplateList() : closeDialog());
    $('#tp-ok').onclick = async () => {
      const err = $('#tp-err');
      const { every, unit } = tplRecNow();
      const u = every > 0 ? unit : '';
      const m = mode();
      const body = {
        id: d.id || 0, name: '', description: $('#tp-desc').value.trim(),
        subs: $('#tp-subs').value.split(/\r?\n/).map(x => x.trim()).filter(Boolean), links: st.links, red_flag: $('#tp-red').checked,
        recur_every: every, recur_unit: every > 0 ? unit : '',
        due_days: m === 'days' && $('#tp-due').value !== '' ? +$('#tp-due').value : null,
        due_fixed: m === 'fixed' ? readFixed(u, fx) : null,
        due_time: m !== 'none' && $('#tp-due-t').value ? $('#tp-due-t').value : null,
      };
      if (isNew) {   // jeden řádek = jedna šablona; název šablony je zároveň název úkolu
        const names = [];
        for (const x of $('#tp-name').value.split(/\r?\n/)) { const n = x.replace(/\s+/g, ' ').trim(); if (n && !names.includes(n)) names.push(n); }
        body.names = names; body.name = names[0] || '';
      } else body.name = $('#tp-name').value.replace(/\s+/g, ' ').trim();
      const bad = (msg, el) => { err.textContent = msg; err.hidden = false; if (el) el.focus(); };
      if (!body.name) return bad('Šablona potřebuje název.', $('#tp-name'));
      if (body.names && body.names.some(n => n.length > 300)) return bad('Název může mít nejvýše 300 znaků.', $('#tp-name'));
      if (m === 'days' && body.due_days === null) return bad('Zadej, za kolik dní od založení má smrtolajna být, nebo zvol jinou možnost.', $('#tp-due'));
      if (every > 0 && body.due_days === null && body.due_fixed === null) return bad('Opakování potřebuje smrtolajnu: zvol konkrétní datum, nebo počet dní od založení.');
      try {
        const res = await api('template_save', body);
        tplCache = res.templates; tplDay = (App.s && App.s.today) || '';
        const n = res.ids && res.ids.length > 1 ? res.ids.length : 0;
        toast(n ? `Šablony jsou uložené (${n}).` : 'Šablona je uložená.');
        drawTemplateList();
      } catch (e) { err.textContent = e.message; err.hidden = false; }
    };
    $('#tp-name').focus();
  }

  /** Z otevřeného úkolu udělá šablonu (název, popis, podúkoly bez odškrtnutí, odkazy, red flag, opakování). */
  async function saveAsTemplate(id) {
    const t = task(id);
    if (!t || !canAdmin()) return;
    await templates();
    let due = null, fixed = null;
    if (t.due_date) {
      due = Math.max(0, daysUntil(t.due_date));
      // Opakovaný úkol si pamatuje konkrétní den (každý rok 30. 9., každého 15. v měsíci, každé úterý), ne „za X dní od založení“.
      const u = t.recur ? t.recur.unit : '';
      if (u === 'year') fixed = 'Y:' + t.due_date.slice(5);
      else if (u === 'month') fixed = 'M:' + +t.due_date.slice(8);
      else if (u === 'week') fixed = 'W:' + (((new Date(t.due_date + 'T00:00:00Z')).getUTCDay() + 6) % 7 + 1);
      if (fixed) due = null;
    } else if (t.recur) due = 7;
    editTemplate({
      name: t.title, title: t.title, description: t.description || '', subs: (t.subs || []).map(s => s.text),
      links: t.links || [], red_flag: !!t.red_flag, recur_every: t.recur ? t.recur.every : 0, recur_unit: t.recur ? t.recur.unit : '', due_days: due, due_fixed: fixed,
      due_time: t.due_date && t.due_time ? t.due_time : null,
    }, false);
  }

  /* ===================== KALENDÁŘ ===================== */
  const KINDS = {
    mine: { t: 'Moje smrtolajny', ico: 'me', d: 'Nehotové úkoly, kde jsi hlavní pachatel nebo spolupachatel (jen ty s termínem).' },
  };

  async function openCalendar() {
    if (!canAdmin()) return;
    let info;
    try { info = await api('cal_info'); } catch (e) { return toast(e.message, true); }
    drawCalendar(info);
    const fl = info.me && info.me.flash;   // výsledek propojení s Google účtem (návrat z Googlu)
    if (fl) toast(fl.r === 'ok' ? 'Google účet je propojený, kalendář se plní.' : (fl.m || 'Propojení s Google účtem se nepovedlo.'), fl.r !== 'ok');
  }

  const webcal = u => u.replace(/^https?:/i, 'webcal:');
  const nUkolu = n => `${n} ${n === 1 ? 'úkol' : n >= 2 && n <= 4 ? 'úkoly' : 'úkolů'}`;
  const nUdalosti = n => `${n} ${n === 1 ? 'událost' : n >= 2 && n <= 4 ? 'události' : 'událostí'}`;
  /** Odkaz, který v prohlížeči otevře Google Kalendář rovnou s dotazem „Přidat kalendář z adresy?“ (bez aplikace, funguje i na počítači). */
  const googleAddUrl = u => 'https://calendar.google.com/calendar/r?cid=' + encodeURIComponent(webcal(u));

  /** Karta „Propojit s Google účtem“: jedno tlačítko, žádná adresa, žádná aplikace. */
  function googleCard(info) {
    const me = info.me || { ready: false, linked: false };
    const head = `<h4>${ICON.me}<span>Moje smrtolajny v Google Kalendáři</span></h4>`;
    if (info.has_person === false && (me.ready || me.linked)) {
      return `<section class="cal-card cal-google">${head}<p class="hint">Aby šlo kalendář propojit, musí úkolník vědět, kdo jsi. ${isSuper() ? 'Zvol se v „Přístupy“ jako člověk, kterým jsi.' : 'Požádej superadmina, ať ti přiřadí člověka.'}</p></section>`;
    }
    let body;
    if (me.linked) {
      const relink = me.needs_relink;
      body = `<p class="hint"><strong>${relink ? '⚠ Propojení vypršelo.' : '✓ Propojeno'}</strong>${me.email ? ' s účtem <code>' + esc(me.email) + '</code>' : ''}.${relink ? ' Google zrušil povolení (třeba po změně hesla nebo ručním odebrání). Propoj účet znovu, ať se úkoly zase zapisují.' : ` V tvém Google Kalendáři je samostatný kalendář <strong>Moje smrtolajny (zmrT)</strong>, v něm je teď ${nUdalosti(me.events)} (nehotových úkolů se smrtolajnou máš ${me.wanted}).${me.last_ok ? ' Naposledy srovnáno ' + esc(fmtDateTime(me.last_ok)) + '.' : ''}`}</p>
        ${me.error && !relink ? `<p class="cal-err" role="alert">⚠ Poslední zápis se nepovedl${me.error_at ? ' (' + esc(fmtDateTime(me.error_at)) + ')' : ''}: ${esc(me.error)} Úkolník to zkusí znovu sám, nebo dej „Srovnat teď“.</p>` : ''}
        <div class="cal-btns">${relink
          ? '<button type="button" class="btn sm primary" data-gm="link">Propojit znovu</button>'
          : '<button type="button" class="btn sm primary" data-gm="sync">Srovnat teď</button><a class="btn sm" href="https://calendar.google.com/calendar/" target="_blank" rel="noopener">Otevřít Google Kalendář</a>'}
          <button type="button" class="btn sm danger" data-gm="off">Odpojit</button></div>`;
    } else if (me.ready) {
      body = `<p class="hint">Jedním kliknutím propojíš úkolník se svým Google účtem. Úkolník ti v něm založí samostatný kalendář <strong>Moje smrtolajny (zmrT)</strong> a bude do něj sám zapisovat tvoje nehotové úkoly se smrtolajnou (jako celodenní události; red flag červeně s 🚩). Změní se úkol, změní se i událost; splněný úkol zmizí. Kalendář se ti objeví i v telefonu, kde máš stejný Google účet.</p>
        <p class="hint">Úkolník dostane jen právo vytvářet a spravovat <em>tenhle jeden</em> kalendář. Tvoje ostatní kalendáře a události nevidí. Propojení kdykoli zrušíš tlačítkem „Odpojit“ nebo na <code>myaccount.google.com/permissions</code>.</p>
        <p class="cal-err" id="gm-err" role="alert" hidden></p>
        <div class="cal-btns"><button type="button" class="btn sm primary" data-gm="link">Propojit s Google účtem</button></div>`;
    } else {
      body = `<p class="hint">Přímé propojení s Google účtem tu zatím není zapnuté. ${isSuper() ? 'Zapneš ho v <code>config.php</code> (klíče <code>google_oauth_client_id</code> a <code>google_oauth_client_secret</code>, postup je v README v části Kalendář). Adresa pro přesměrování v Google Cloud Console: <code>' + esc(me.redirect || '') + '</code>.' : 'Zapíná ho superadmin v nastavení webu.'} Zatím si můžeš kalendář přidat odběrem z adresy:</p>
        ${!info.has_person ? '' : info.feeds && info.feeds.mine ? `<div class="cal-btns"><a class="btn sm primary" href="${esc(googleAddUrl(info.feeds.mine.url))}" target="_blank" rel="noopener">Přidat do Google Kalendáře</a></div>` : '<p class="hint">Odběr nejdřív zapni v části „Jiný způsob: odběr podle adresy“ níž, pak se tu objeví tlačítko „Přidat do Google Kalendáře“.</p>'}`;
    }
    return `<section class="cal-card cal-google">${head}${body}</section>`;
  }

  /** Společný kalendář red flag (Google Kalendář): superadmin ho napojí, ostatním se jen řekne, že funguje. */
  function sharedCard(info, edit) {
    const sh = info.shared || { enabled: false };
    const head = `<h4>${ICON.flag}<span>Společný kalendář red flag</span></h4>`;
    if (!isSuper()) {
      return sh.enabled
        ? `<section class="cal-card cal-shared">${head}<p class="hint">Úkoly označené red flag se samy zapisují do společného kalendáře, který spravuje superadmin. Nic nastavovat nemusíš.</p></section>`
        : '';
    }
    const noDate = info.red_no_date ? ` ${nUkolu(info.red_no_date)} s red flagem nemá smrtolajnu, takže se do kalendáře nedostanou.` : '';
    const how = `<details class="cal-how"><summary>Jak kalendář napojit (jednorázově)</summary>
        <ol>
          <li>Na <strong>console.cloud.google.com</strong> si vytvoř projekt (nebo použij existující) a zapni v něm <strong>Google Calendar API</strong> (Rozhraní API a služby → Knihovna).</li>
          <li><strong>IAM a správa → Účty služeb → Vytvořit účet služby</strong> (název třeba „zmrt“, role ani přístupy zadávat nemusíš).</li>
          <li>U účtu služby: <strong>Klíče → Přidat klíč → Vytvořit nový klíč → JSON</strong>. Stáhne se soubor, jehož celý obsah vlož do pole níže.</li>
          <li>Zkopíruj e-mailovou adresu účtu služby (končí na <code>.iam.gserviceaccount.com</code>).</li>
          <li>V Google Kalendáři otevři nastavení svého red flag kalendáře → <strong>Sdílet s konkrétními lidmi nebo skupinami</strong> → přidej tu adresu s oprávněním <strong>Provádění změn událostí</strong>.</li>
          <li>Tamtéž v části <strong>Integrace kalendáře</strong> zkopíruj <strong>ID kalendáře</strong> (třeba <code>abc123@group.calendar.google.com</code>) a vlož ho do pole „Adresa kalendáře“. Stačí i odkaz na sdílení nebo „Tajná adresa ve formátu iCal“, ID si z něj úkolník vytáhne (a tajnou část nikam neukládá).</li>
        </ol>
        <p class="hint">Do kalendáře se zapisují jen události, které tam úkolník sám vložil; ostatní události v něm nikdy nemění ani nemaže. Kdo má kalendář nasdílený, vidí red flag úkoly; to si řídíš v Googlu.</p>
      </details>`;
    const form = `<div class="cal-form">
        <label for="gc-id">Adresa kalendáře</label>
        <input type="text" id="gc-id" autocomplete="off" spellcheck="false" placeholder="abc123@group.calendar.google.com" value="${edit && sh.calendar_id ? esc(sh.calendar_id) : ''}">
        <label for="gc-key">Klíč účtu služby (obsah staženého souboru .json)</label>
        <textarea id="gc-key" rows="4" spellcheck="false" autocomplete="off" placeholder='${edit ? 'Nech prázdné, když má zůstat stávající klíč.' : '{ "type": "service_account", … }'}'></textarea>
        <p class="cal-err" id="gc-err" role="alert" hidden></p>
        <div class="cal-btns"><button type="button" class="btn sm primary" data-gc="save">${edit ? 'Uložit změny' : 'Napojit kalendář'}</button>
          ${edit ? '<button type="button" class="btn sm" data-gc="cancel">Zpět</button>' : ''}</div>
      </div>`;
    let body;
    if (sh.enabled && !edit) {
      body = `<p class="hint"><strong>✓ Napojeno.</strong> Kalendář <code>${esc(sh.calendar_id)}</code>, účet <code>${esc(sh.account)}</code>.</p>
        <p class="hint">V kalendáři je teď ${nUdalosti(sh.synced)} (červených úkolů se smrtolajnou je ${sh.wanted}).${noDate}
          ${sh.last_ok ? ' Naposledy srovnáno ' + esc(fmtDateTime(sh.last_ok)) + '.' : ''}</p>
        ${sh.error ? `<p class="cal-err" role="alert">⚠ Poslední zápis se nepovedl${sh.error_at ? ' (' + esc(fmtDateTime(sh.error_at)) + ')' : ''}: ${esc(sh.error)} Úkolník to zkusí znovu sám, nebo dej „Srovnat teď“.</p>` : ''}
        <div class="cal-btns"><button type="button" class="btn sm primary" data-gc="sync">Srovnat teď</button>
          <button type="button" class="btn sm" data-gc="edit">Změnit adresu nebo klíč</button>
          <button type="button" class="btn sm danger" data-gc="off">Odpojit</button></div>`;
    } else {
      body = `<p class="hint">Všechny nehotové úkoly s red flagem a smrtolajnou se samy zapisují do tvého kalendáře jako červené celodenní události s 🚩. Změní se úkol, změní se i událost; splněný nebo smazaný úkol z kalendáře zmizí. Vedoucí si nic nevolí: kalendář je jeden pro všechny.${noDate}</p>${form}${how}`;
    }
    return `<section class="cal-card cal-shared">${head}${body}</section>`;
  }

  function drawCalendar(info, edit = false) {
    /* Odběr podle adresy (ICS): záloha, když není zapnuté propojení s Googlem, a cesta pro Apple Kalendář a Outlook. */
    const feedCard = k => {
      const f = info.feeds[k], K = KINDS[k];
      let body;
      if (!info.has_person) {
        body = `<p class="hint">Odběr potřebuje vědět, kdo jsi.</p>`;
      } else if (f) {
        body = `<div class="cal-url"><input type="text" readonly value="${esc(f.url)}" id="cal-u-${k}" aria-label="Adresa odběru ${esc(K.t)}" onfocus="this.select()">
            <button type="button" class="btn sm primary" data-cal="copy" data-k="${k}">Zkopírovat</button></div>
          <p class="hint">V kalendáři je teď ${nUkolu(f.count)}.
            ${f.last_fetch_at ? 'Naposledy staženo ' + esc(fmtDateTime(f.last_fetch_at)) + '.' : 'Zatím ho žádná aplikace nestáhla.'}</p>
          <div class="cal-btns"><a class="btn sm" href="${esc(googleAddUrl(f.url))}" target="_blank" rel="noopener">Přidat do Google Kalendáře</a>
            <a class="btn sm" href="${esc(webcal(f.url))}">Otevřít v aplikaci (Apple, Outlook)</a>
            <button type="button" class="btn sm" data-cal="regen" data-k="${k}" title="Stará adresa přestane fungovat">Nová adresa</button>
            <button type="button" class="btn sm danger" data-cal="off" data-k="${k}">Zrušit odběr</button></div>`;
      } else {
        body = `<div class="cal-btns"><button type="button" class="btn sm primary" data-cal="on" data-k="${k}">Zapnout odběr</button></div>`;
      }
      return `<section class="cal-card"><h4>${ICON[K.ico]}<span>Odběr podle adresy</span></h4><p class="hint">${K.d}</p>${body}</section>`;
    };
    const me = info.me || {};
    const feedOpen = !me.ready && !me.linked;   // bez propojení s Googlem je odběr hlavní cesta, jinak jen záloha
    openDialog(`
      <h3>Kalendář</h3>
      <p class="hint">Tvoje smrtolajny můžeš mít v Google Kalendáři na počítači i v telefonu.</p>
      ${googleCard(info)}
      <details class="cal-how cal-feed"${feedOpen || (info.feeds && info.feeds.mine) ? ' open' : ''}><summary>Jiný způsob: odběr podle adresy (Apple Kalendář, Outlook, starší Google)</summary>
        ${feedCard('mine')}
        <p class="hint">Aplikace si adresu sama pravidelně stahuje (Google obvykle jednou za půl dne až den), takže splněné úkoly zmizí a nové přibydou.</p>
        <p class="hint"><strong>Google Kalendář:</strong> tlačítko „Přidat do Google Kalendáře“ otevře Google v prohlížeči a zeptá se, jestli kalendář přidat. Kalendář z adresy se objeví jen mezi „Dalšími kalendáři“; aplikace Google Kalendář v Androidu odběr z adresy sama přidat neumí, ale kalendář přidaný na počítači se do telefonu přenese (v aplikaci ho zapni v Nastavení → název kalendáře).</p>
        <p class="hint"><strong>Apple Kalendář:</strong> Soubor → Nový odebíraný kalendář (iPhone: „Otevřít v aplikaci“). <strong>Outlook:</strong> Přidat kalendář → Přihlásit se z webu → vlož adresu.</p>
        <p class="hint"><strong>Adresa je tajná:</strong> kdo ji má, vidí tvoje úkoly (jen čte). Když unikne, dej „Nová adresa“.</p>
        ${isSuper() ? '<p class="hint"><strong>Pro správce webu:</strong> kalendářové aplikace se nepřihlašují, proto musí být <code>kalendar.php</code> u Cloudflare Access ve výjimce (Bypass). Propojení s Google účtem (<code>google.php</code>) výjimku nepotřebuje. Podrobnosti v README.</p>' : ''}
      </details>
      ${sharedCard(info, edit)}
      <div class="actions"><button class="btn" id="cal-close">Zavřít</button></div>`);
    $('#cal-close').onclick = closeDialog;
    const showErr = m => { const e = $('#gc-err'); if (e) { e.textContent = m; e.hidden = !m; } };
    $('#dlg .dlg').onclick = async e => {
      const m = e.target.closest('[data-gm]');
      if (m) {
        const a = m.dataset.gm;
        if (a === 'link') {
          const label = m.textContent;
          m.disabled = true; m.textContent = 'Otevírám Google…';
          try {
            const res = await api('gme_start', {});
            location.href = res.url;
          } catch (er) {
            m.disabled = false; m.textContent = label;
            const box = $('#gm-err');
            if (box) { box.textContent = er.message; box.hidden = false; } else toast(er.message, true);
          }
          return;
        }
        if (a === 'sync') {
          m.disabled = true; m.textContent = 'Srovnávám…';
          try {
            const res = await api('gme_sync', {});
            const sy = res.sync || {};
            toast(sy.error ? 'Srovnání se nepovedlo: ' + sy.error : `Kalendář je srovnaný (vloženo ${sy.added || 0}, upraveno ${sy.updated || 0}, smazáno ${sy.deleted || 0}).`, !!sy.error);
            return drawCalendar(Object.assign({}, res, { shared: info.shared }), false);
          } catch (er) { toast(er.message, true); return openCalendar(); }
        }
        if (a === 'off') {
          if (!confirm('Odpojit tvůj Google účet? Úkolník do něj přestane zapisovat a povolení se zruší.')) return;
          const purge = confirm('Smazat z Google i kalendář „Moje smrtolajny (zmrT)“ s událostmi, které tam úkolník vložil?\n\nOK = smazat, Zrušit = nechat ho v Google Kalendáři.');
          const res = await act('gme_off', { purge });
          if (res) {
            toast(res.warn ? res.warn : (purge ? 'Odpojeno, kalendář je z Googlu pryč.' : 'Odpojeno, kalendář v Googlu zůstal.'), !!res.warn);
            drawCalendar(Object.assign({}, res, { shared: info.shared }), false);
          }
        }
        return;
      }
      const g = e.target.closest('[data-gc]');
      if (g) {
        const a = g.dataset.gc;
        if (a === 'edit') return drawCalendar(info, true);
        if (a === 'cancel') return drawCalendar(info, false);
        if (a === 'save') {
          showErr('');
          const addr = $('#gc-id').value.trim(), key = $('#gc-key').value.trim();
          if (!addr) { showErr('Zadej adresu (ID) kalendáře.'); return $('#gc-id').focus(); }
          g.disabled = true; g.textContent = 'Ověřuji a zapisuji…';
          try {
            const res = await api('gcal_save', { calendar: addr, key });
            toast('Kalendář je napojený.');
            return drawCalendar(res, false);
          } catch (er) {
            g.disabled = false; g.textContent = edit ? 'Uložit změny' : 'Napojit kalendář';
            return showErr(er.message);
          }
        }
        if (a === 'sync') {
          g.disabled = true; g.textContent = 'Srovnávám…';
          try {
            const res = await api('gcal_sync', {});
            const sy = res.sync || {};
            toast(sy.error ? 'Srovnání se nepovedlo: ' + sy.error : `Kalendář je srovnaný (vloženo ${sy.added}, upraveno ${sy.updated}, smazáno ${sy.deleted}).`, !!sy.error);
            return drawCalendar(res, false);
          } catch (er) { toast(er.message, true); return openCalendar(); }
        }
        if (a === 'off') {
          if (!confirm('Odpojit společný kalendář? Úkolník do něj přestane zapisovat a uložený klíč se smaže.')) return;
          const purge = confirm('Smazat z kalendáře i události, které tam úkolník vložil?\n\nOK = smazat, Zrušit = nechat je v kalendáři.');
          const res = await act('gcal_off', { purge });
          if (res) {
            if (res.left) toast(`Odpojeno, ale ${res.left} událostí se smazat nepovedlo (smaž je v Google Kalendáři ručně).`, true);
            else toast(purge ? 'Odpojeno, události z kalendáře jsou pryč.' : 'Odpojeno, události v kalendáři zůstaly.');
            drawCalendar(res, false);
          }
        }
        return;
      }
      const b = e.target.closest('[data-cal]');
      if (!b) return;
      const k = b.dataset.k, a = b.dataset.cal;
      if (a === 'copy') {
        const inp = $('#cal-u-' + k);
        try { await navigator.clipboard.writeText(inp.value); } catch (er) { inp.select(); try { document.execCommand('copy'); } catch (e2) { /* ruční kopie */ } }
        return toast('Adresa je zkopírovaná.');
      }
      if (a === 'regen' && !confirm('Vytvořit novou adresu? Stará přestane fungovat a v kalendářích, kde ji máš, ji budeš muset vyměnit.')) return;
      if (a === 'off' && !confirm('Zrušit odběr? Adresa přestane fungovat.')) return;
      const res = await act('cal_feed_set', { kind: k, mode: a });
      if (res) drawCalendar(Object.assign({}, res, { shared: info.shared }));
    };
  }

  return { mountPanel, sync, historyChanged, templates, openTemplates, openCalendar, editTemplate, saveAsTemplate };
})();
