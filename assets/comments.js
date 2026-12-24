/* Úkolníček – komentáře k úkolům se zmínkami (@)
 * Sekce „Komentáře“ v detailu úkolu. Píšou a čtou ji všichni, kdo úkol vidí (superadmin, vedoucí, praktikanti i držitelé
 * hesla k projektu). Zmínka (@Jméno) pošle zmíněnému kopii komentáře na Discord; vedoucí má u úkolu ve výpisu značku,
 * dokud zmínku nepřečte (přečte se tím, že detail úkolu otevře). */
'use strict';

const Comments = (() => {
  const MAX = 2000;
  const KIND = { super: 'superadmin', leader: 'vedoucí', prak: 'praktikant', project: 'projekt' };
  let taskId = null;      // úkol, jehož komentáře jsou právě v panelu
  let list = [];
  let fresh = new Set();  // komentáře se zmínkou přihlášeného vedoucího, které do teď nečetl
  let states = {};        // moje zmínky u tohoto úkolu: id komentáře → { read, pinned }
  let loaded = false;
  let busy = false;
  let seq = 0;            // zahodí odpověď, která dorazila po přepnutí na jiný úkol
  let sug = { open: false, items: [], idx: 0, from: 0 };

  const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const escRe = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const mine = c => c.author_kind === me().kind && Number(c.author_ref) === Number(me().ref || 0);
  const canDelete = c => isSuper() || mine(c);

  /** Text komentáře → HTML: zmínky @[id] se změní na zvýrazněné jméno (podle aktuálního seznamu lidí). */
  function bodyHtml(body) {
    return esc(body).replace(/@\[(\d{1,9})\]/g, (m, id) => {
      const p = person(+id);
      const self = me().person_id && +id === Number(me().person_id);
      return `<span class="mention${self ? ' me' : ''}">@${p ? esc(p.name) : '(odebraný člověk)'}</span>`;
    });
  }

  /** Text z políčka → text pro server: „@Jméno“ (podle seznamu lidí, nejdelší jména první) se změní na @[id]. */
  function tokenize(text) {
    const people = (App.s.people || []).filter(p => p.name).slice().sort((a, b) => b.name.length - a.name.length);
    let out = text;
    for (const p of people) {
      // @ musí stát na začátku slova (ne uprostřed e-mailu typu „a@Pavel“) a jméno nesmí pokračovat dalším písmenem
      out = out.replace(new RegExp('(^|[^\\p{L}\\p{N}_@])@' + escRe(p.name) + '(?![\\p{L}\\p{N}_])', 'giu'), (m, pre) => pre + '@[' + p.id + ']');
    }
    return out;
  }

  function itemHtml(c) {
    const isNew = fresh.has(c.id);
    const kind = KIND[c.author_kind] || '';
    const del = canDelete(c)
      ? `<button type="button" class="cm-del" data-cdel="${c.id}" title="Smazat komentář" aria-label="Smazat komentář">✕</button>` : '';
    const ms = states[c.id];   // komentář se zmínkou přihlášeného: tlačítka „přečteno / nepřečteno“ a „připnout k vyřešení“
    const flags = ms ? `<div class="cm-flags">
        <button type="button" class="cm-flag" data-cread="${c.id}" aria-pressed="${!ms.read}" title="${ms.read ? 'Vrátit mezi nepřečtené zmínky (zůstane vidět na úvodní stránce)' : 'Označit zmínku jako přečtenou'}">${ms.read ? '○ Označit jako nepřečtené' : '✓ Označit jako přečtené'}</button>
        <button type="button" class="cm-flag cm-flag-pin${ms.pinned ? ' on' : ''}" data-cpin="${c.id}" aria-pressed="${ms.pinned}" title="${ms.pinned ? 'Odepnout z úvodní stránky' : 'Připnout si zmínku na úvodní stránku jako úkol k vyřešení'}">${ICON.pin}<span>${ms.pinned ? 'Připnuto k vyřešení' : 'Připnout k vyřešení'}</span></button>
      </div>` : '';
    const isNew2 = isNew || (ms && !ms.read);
    return `<li class="cm${isNew2 ? ' is-new' : ''}${ms && ms.pinned ? ' is-pinned' : ''}${mine(c) ? ' mine' : ''}" data-cid="${c.id}">
      <div class="cm-top"><span class="cm-ava" aria-hidden="true">${esc((c.author_name || '?').replace(/^Projekt „/, '').charAt(0).toUpperCase())}</span>
        <span class="cm-who">${esc(c.author_name)}</span>${kind && norm(kind) !== norm(c.author_name) ? `<span class="cm-kind">${kind}</span>` : ''}
        <span class="cm-time">${esc(fmtDateTime(c.created_at))}</span>${isNew2 ? '<span class="cm-newtag">nepřečtená zmínka</span>' : ''}${ms && ms.pinned ? '<span class="cm-pintag">k vyřešení</span>' : ''}${del}</div>
      <div class="cm-body">${bodyHtml(c.body)}</div>${flags}
    </li>`;
  }

  function draw() {
    const box = $('#cm-list');
    if (!box) return;
    box.innerHTML = list.length ? `<ol class="cm-ol">${list.map(itemHtml).join('')}</ol>` : '<p class="cm-empty muted">Zatím tu nikdo nic nenapsal.</p>';
    const n = $('#cm-n');
    if (n) n.textContent = list.length ? String(list.length) : '';
  }

  async function load(initial) {
    const my = ++seq, id = taskId;
    try {
      const res = await api('comments&task_id=' + id);
      if (my !== seq || id !== taskId) return;
      list = res.comments || [];
      states = res.mine || {};
      if (initial) fresh = new Set(res.new_ids || []);
      else (res.new_ids || []).forEach(x => fresh.add(x));
      loaded = true;
      const t = task(id);
      if (t) t.comments = list.length;
      if (applyStates(id)) render();   // otevřením úkolu se zmínky přečetly (kromě ručně nepřečtených): značky ve výpisu se srovnají
      draw();
      if (initial && App.focusComments) {
        App.focusComments = false;
        const h = $('#p-comments');
        if (h) h.scrollIntoView({ block: 'start', behavior: 'smooth' });
      }
    } catch (e) {
      if (my !== seq) return;
      const box = $('#cm-list');
      if (box) box.innerHTML = `<p class="cm-empty muted">Komentáře se nepodařilo načíst (${esc(e.message)}).</p>`;
    }
  }

  /** Srovná počty u úkolu a přehled „Moje zmínky“ podle stavu mých zmínek z tohoto úkolu. Vrací true, když se něco změnilo. */
  function applyStates(id) {
    const t = task(id);
    const arr = Object.keys(states).map(k => ({ id: +k, ...states[k] }));
    let changed = false;
    if (t && 'unread' in t) {
      const un = arr.filter(x => !x.read).length, pn = arr.filter(x => x.pinned).length;
      if (t.unread !== un || (t.pinned || 0) !== pn) { t.unread = un; t.pinned = pn; changed = true; }
    }
    if (App.s && Array.isArray(App.s.mentions)) {
      const before = JSON.stringify(App.s.mentions);
      App.s.mentions.forEach(m => { if (m.task_id === id && states[m.comment_id]) { m.read = states[m.comment_id].read; m.pinned = states[m.comment_id].pinned; } });
      App.s.mentions = App.s.mentions.filter(m => !m.read || m.pinned);
      if (JSON.stringify(App.s.mentions) !== before) changed = true;
    }
    return changed;
  }

  /** Přečteno / nepřečteno a připnuto u jedné zmínky (z komentáře v detailu). */
  async function flag(cid, body) {
    const id = taskId;
    try {
      await api('mention_set', Object.assign({ comment_id: cid }, body));
      if (id !== taskId) return;
      states[cid] = Object.assign({}, states[cid], 'read' in body ? { read: body.read } : {}, 'pinned' in body ? { pinned: body.pinned } : {});
      if ('read' in body) { if (body.read) fresh.delete(cid); else fresh.add(cid); }
      await loadState().catch(() => {});   // přehled „Moje zmínky“ i značky u úkolů ze serveru
      if (App.s) { applyStates(id); render(); }
      draw();
    } catch (e) { toast(e.message, true); }
  }

  /** Vloží sekci do právě otevřeného detailu úkolu a načte komentáře. */
  function mount(id) {
    taskId = id;
    list = [];
    fresh = new Set();
    states = {};
    loaded = false;
    closeSug();
    const host = $('#p-comments');
    if (!host) return;
    host.innerHTML = `
      <div class="cm-head"><span class="cm-title">${ICON.comment}<span>Komentáře</span></span><span class="cm-n" id="cm-n"></span></div>
      <div class="cm-list" id="cm-list" aria-live="polite"><p class="cm-empty muted">Načítám…</p></div>
      <div class="cm-new">
        <div class="cm-box">
          <textarea id="cm-text" rows="2" maxlength="${MAX}" placeholder="Napiš komentář… Pomocí @ zmíníš člověka (dostane ho na Discord)." aria-label="Nový komentář" aria-autocomplete="list" aria-controls="cm-sug"></textarea>
          <ul class="cm-sug" id="cm-sug" role="listbox" hidden></ul>
        </div>
        <div class="cm-actions"><span class="cm-hint">Ctrl + Enter odešle</span><button type="button" class="btn primary sm" id="cm-send">Odeslat</button></div>
      </div>`;
    load(true);
  }

  /** Volá se při každém překreslení panelu: přibyl-li komentář od někoho jiného, načte se. */
  function sync(t) {
    if (!t || t.id !== taskId || !loaded || busy) return;
    if ((t.comments || 0) !== list.length) load(false);
  }

  /* ----- našeptávač zmínek ----- */
  function closeSug() {
    sug.open = false;
    const ul = $('#cm-sug');
    if (ul) { ul.hidden = true; ul.innerHTML = ''; }
    const ta = $('#cm-text');
    if (ta) ta.removeAttribute('aria-activedescendant');
  }
  function drawSug() {
    const ul = $('#cm-sug');
    if (!ul) return;
    if (!sug.open || !sug.items.length) return closeSug();
    const showDm = !isRestricted();
    ul.innerHTML = sug.items.map((p, i) => {
      const noDm = showDm && (!p.discord_id || !p.dm_enabled);
      return `<li role="option" id="cm-o${i}" class="${i === sug.idx ? 'on' : ''}" data-i="${i}" aria-selected="${i === sug.idx}">${avatar(p, false)}<span class="nm">${esc(p.name)}</span>${noDm ? '<span class="muted sm" title="Na Discord se zpráva nepošle (chybí ID nebo má vypnuté DM), zmínku uvidí jen v úkolníčku">bez DM</span>' : ''}</li>`;
    }).join('');
    ul.hidden = false;
    $('#cm-text').setAttribute('aria-activedescendant', 'cm-o' + sug.idx);
  }
  function updateSug() {
    const ta = $('#cm-text');
    if (!ta) return;
    const before = ta.value.slice(0, ta.selectionStart);
    const m = /(^|[^\p{L}\p{N}_@])@([^@\n]{0,40})$/u.exec(before);
    if (!m) return closeSug();
    const q = norm(m[2]);
    const people = (App.s.people || []).filter(p => p.name);
    const starts = people.filter(p => norm(p.name).startsWith(q));
    const incl = people.filter(p => !norm(p.name).startsWith(q) && norm(p.name).includes(q));
    sug.items = starts.concat(incl).slice(0, 6);
    sug.from = before.length - m[2].length - 1;   // pozice znaku @
    sug.idx = 0;
    sug.open = sug.items.length > 0;
    drawSug();
  }
  function pick(i) {
    const ta = $('#cm-text');
    const p = sug.items[i];
    if (!ta || !p) return;
    const end = ta.selectionStart;
    const ins = '@' + p.name + ' ';
    ta.value = ta.value.slice(0, sug.from) + ins + ta.value.slice(end);
    const pos = sug.from + ins.length;
    ta.setSelectionRange(pos, pos);
    closeSug();
    ta.focus();
  }

  /* ----- odeslání a mazání ----- */
  async function send() {
    const ta = $('#cm-text'), btn = $('#cm-send');
    if (!ta || busy) return;
    const text = ta.value.trim();
    if (!text) { ta.focus(); return; }
    busy = true;
    btn.disabled = true;
    const id = taskId;
    try {
      const res = await api('comment_add', { task_id: id, body: tokenize(text) });
      if (id !== taskId) return;
      list = res.comments || list;
      ta.value = '';
      closeSug();
      const t = task(id);
      if (t) { t.comments = list.length; }
      draw();
      render();
      const skipped = res.no_dm || [];
      toast(skipped.length
        ? 'Komentář je uložený. ' + skipped.join(', ') + ' na Discord nic nedostane (chybí ID nebo má vypnuté DM).'
        : 'Komentář je uložený.');
      const last = $('#cm-list .cm:last-child');
      if (last) last.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    } catch (e) {
      toast(e.message, true);
    } finally {
      busy = false;
      const b = $('#cm-send');
      if (b) b.disabled = false;
      const t2 = $('#cm-text');
      if (t2) t2.focus();
    }
  }

  const delTimers = {};
  async function del(cid, btn) {
    // Mazání jde na dvě kliknutí (bez systémového okna): první tlačítko přepne na „Smazat?“, druhé smaže.
    if (btn.dataset.sure !== '1') {
      btn.dataset.sure = '1';
      btn.textContent = 'Smazat?';
      btn.classList.add('sure');
      clearTimeout(delTimers[cid]);
      delTimers[cid] = setTimeout(() => { btn.dataset.sure = ''; btn.textContent = '✕'; btn.classList.remove('sure'); }, 4000);
      return;
    }
    clearTimeout(delTimers[cid]);
    const id = taskId;
    try {
      const res = await api('comment_delete', { id: cid });
      if (id !== taskId) return;
      list = res.comments || [];
      const t = task(id);
      if (t) t.comments = list.length;
      draw();
      render();
    } catch (e) { toast(e.message, true); }
  }

  /* ----- události (jednou, na celém panelu) ----- */
  function bind() {
    const P = $('#panel');
    if (!P || P.dataset.cmBound) return;
    P.dataset.cmBound = '1';
    P.addEventListener('click', e => {
      if (e.target.closest('#cm-send')) return send();
      const d = e.target.closest('[data-cdel]');
      if (d) return del(+d.dataset.cdel, d);
      const rd = e.target.closest('[data-cread]');
      if (rd) { const cid = +rd.dataset.cread; return flag(cid, { read: !!(states[cid] && !states[cid].read) }); }   // nepřečtená → přečtená a naopak
      const pn = e.target.closest('[data-cpin]');
      if (pn) { const cid = +pn.dataset.cpin; return flag(cid, { pinned: !(states[cid] && states[cid].pinned) }); }
    });
    P.addEventListener('input', e => { if (e.target.id === 'cm-text') updateSug(); });
    P.addEventListener('click', e => { if (e.target.id === 'cm-text') updateSug(); });
    P.addEventListener('keydown', e => {
      if (e.target.id !== 'cm-text') return;
      e.stopPropagation();   // Esc a šipky v komentáři nezavírají a neovlivňují detail úkolu
      if (sug.open) {
        if (e.key === 'ArrowDown') { e.preventDefault(); sug.idx = (sug.idx + 1) % sug.items.length; return drawSug(); }
        if (e.key === 'ArrowUp') { e.preventDefault(); sug.idx = (sug.idx - 1 + sug.items.length) % sug.items.length; return drawSug(); }
        if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pick(sug.idx); }
        if (e.key === 'Escape') { e.preventDefault(); return closeSug(); }
      }
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); }
    });
    P.addEventListener('focusout', e => { if (e.target.id === 'cm-text') setTimeout(closeSug, 120); });
    P.addEventListener('mousedown', e => {
      const li = e.target.closest('#cm-sug li');
      if (li) { e.preventDefault(); pick(+li.dataset.i); }
    });
  }
  bind();

  return { mount, sync, tokenize, bodyHtml };
})();
