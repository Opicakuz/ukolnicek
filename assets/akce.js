/* Úkolníček – akce: roční přehled (timeline), balíčky úkolů podle data akce a vyhodnocení po akci.
 * Soubor se dotahuje sám, až když je potřeba (patička → Akce, štítek akce v detailu úkolu). Jen pro vedoucí a superadmina. */
'use strict';

const Akce = (() => {
  let year = null;          // zobrazený rok
  let packsCache = null;    // balíčky úkolů (načtou se na požádání)
  const LANE_H = 52;

  const cz = (n, one, few, many) => n + ' ' + (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  const MONTHS = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
  const MON_S  = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
  const dnum = s => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
  const yearDays = y => (Date.UTC(y + 1, 0, 1) - Date.UTC(y, 0, 1)) / 86400000;
  const events = () => (App.s && App.s.events) || [];
  const evColor = e => (/^#[0-9a-f]{6}$/i.test(e.color || '') ? e.color : ((cat(e.category_id) || {}).color)) || '#377D69';
  const evTasks = e => App.s.tasks.filter(t => t.event_id === e.id);
  const thisYear = () => +App.s.today.slice(0, 4);
  const range = e => e.date_to && e.date_to !== e.date_from ? fmtDateTime(e.date_from) + ' – ' + fmtDateTime(e.date_to) : fmtDateTime(e.date_from);
  const shortRange = e => {
    const f = e.date_from.split('-').map(Number), t = e.date_to.split('-').map(Number);
    if (e.date_to === e.date_from) return `${f[2]}. ${f[1]}.`;
    return f[1] === t[1] && f[0] === t[0] ? `${f[2]}.–${t[2]}. ${t[1]}.` : `${f[2]}. ${f[1]}. – ${t[2]}. ${t[1]}.`;
  };
  const whenText = e => {
    const f = daysUntil(e.date_from), t = daysUntil(e.date_to);
    if (f > 0) return 'začíná za ' + cz(f, 'den', 'dny', 'dní');
    if (t >= 0) return 'právě probíhá';
    return 'skončila před ' + cz(-t, 'dnem', 'dny', 'dny').replace(/(\d+) dny$/, (m, n) => n + (+n >= 5 ? ' dny' : ' dny'));
  };
  const ended = e => daysUntil(e.date_to) < 0;
  const needsRetro = e => ended(e) && !e.retro_at;

  async function getPacks(force = false) {
    if (!packsCache || force) packsCache = (await api('event_packs')).packs;
    return packsCache;
  }

  /* ===================== ROČNÍ PŘEHLED (timeline) ===================== */
  /** Rozsah, který akce zabírá: od první smrtolajny jejích úkolů do poslední (nebo aspoň samotná akce). */
  function span(e) {
    let s = e.date_from, en = e.date_to || e.date_from;
    evTasks(e).forEach(t => { if (t.due_date) { if (t.due_date < s) s = t.due_date; if (t.due_date > en) en = t.due_date; } });
    return { s, e: en };
  }

  /** Rozloží akce do řad tak, aby se jejich popisky a pásy nepřekrývaly. Vrací { items, lanes, Y0, N }. */
  function layout(list, y, width = 900) {
    const Y0 = Date.UTC(y, 0, 1) / 86400000, N = yearDays(y);
    const items = list.map(ev => { const sp = span(ev); return { ev, sp, a: dnum(sp.s) - Y0, b: dnum(sp.e) - Y0 + 1 }; })
      .filter(it => it.b > 0 && it.a < N);
    items.forEach(it => { it.a = Math.max(0, it.a); it.b = Math.min(N, it.b); });
    items.sort((p, q) => p.a - q.a || p.b - q.b || p.ev.id - q.ev.id);
    const laneEnd = [];
    items.forEach(it => {
      const days = Math.ceil(((it.ev.name.length + shortRange(it.ev).length) * 7.4 + 36) / width * N);
      it.right = it.a + days > N;                                     // popisek by přetekl za konec roku: zarovná se doprava
      const from = it.right ? Math.min(it.a, it.b - days) : it.a;
      const to   = Math.max(it.b, it.right ? it.b : it.a + days) + 1;
      let l = laneEnd.findIndex(x => x <= from);
      if (l < 0) { l = laneEnd.length; laneEnd.push(0); }
      laneEnd[l] = to;
      it.lane = l;
    });
    return { items, lanes: laneEnd.length, Y0, N };
  }

  function timelineHtml(list, y) {
    const L = layout(list, y);
    const pct = d => (d / L.N * 100).toFixed(3);
    const months = MONTHS.map((nm, m) => {
      const a = Date.UTC(y, m, 1) / 86400000 - L.Y0, len = (Date.UTC(y, m + 1, 1) - Date.UTC(y, m, 1)) / 86400000;
      return { a, len, nm: MON_S[m], full: MONTHS[m] };
    });
    const H = Math.max(1, L.lanes) * LANE_H + 8;
    const td = App.s.today.slice(0, 4) === String(y) ? dnum(App.s.today) - L.Y0 + 0.5 : null;
    const items = L.items.map(it => {
      const e = it.ev, c = evColor(e), tk = evTasks(e);
      const done = tk.filter(t => t.completed_at).length, late = tk.filter(t => !t.completed_at && t.due_date && daysUntil(t.due_date) < 0).length;
      const top = it.lane * LANE_H + 4;
      const ea = Math.max(0, dnum(e.date_from) - L.Y0), eb = Math.min(L.N, dnum(e.date_to || e.date_from) - L.Y0 + 1);
      const tip = `${e.name}\n${range(e)}\nÚkoly: ${done} z ${tk.length} hotovo` + (late ? `, ${late} po smrtolajně` : '') + (needsRetro(e) ? '\nChybí vyhodnocení po akci' : '');
      const nameStyle = it.right ? `top:${top}px;right:${(100 - pct(it.b) * 1).toFixed(3)}%` : `top:${top}px;left:${pct(it.a)}%`;
      return `<button type="button" class="tl-name${it.right ? ' r' : ''}" data-ev="${e.id}" style="${nameStyle}" title="${esc(tip)}">
          <i class="tl-dot" style="background:${esc(c)}" aria-hidden="true"></i><span>${esc(e.name)}</span><small>${esc(shortRange(e))}</small>${late ? `<b class="tl-late" title="Po smrtolajně: ${late}">${late}</b>` : ''}${needsRetro(e) ? '<b class="tl-retro" title="Chybí vyhodnocení po akci">?</b>' : ''}</button>
        <i class="tl-band${dnum(it.sp.s) - L.Y0 < 0 ? ' cl' : ''}${dnum(it.sp.e) - L.Y0 + 1 > L.N ? ' cr' : ''}" data-ev="${e.id}" style="--ev:${esc(c)};top:${top + 22}px;left:${pct(it.a)}%;width:${pct(it.b - it.a)}%"><i class="tl-fill" style="width:${tk.length ? (done / tk.length * 100).toFixed(1) : 0}%"></i></i>
        <button type="button" class="tl-ev" data-ev="${e.id}" style="--ev:${esc(c)};top:${top + 19}px;left:${pct(ea)}%;width:${pct(Math.max(0.5, eb - ea))}%" title="${esc(tip)}" aria-label="${esc(e.name + ', ' + range(e))}"></button>`;
    }).join('');
    return `<div class="tl-scroll"><div class="tl" role="group" aria-label="Roční přehled akcí ${y}">
      <div class="tl-head">${months.map(m => `<span style="left:${pct(m.a)}%;width:${pct(m.len)}%" title="${m.full}">${m.nm}</span>`).join('')}</div>
      <div class="tl-body" style="height:${H}px">
        ${months.map((m, i) => `<i class="tl-m${i % 2 ? ' alt' : ''}" style="left:${pct(m.a)}%;width:${pct(m.len)}%"></i>`).join('')}
        ${td !== null ? `<i class="tl-today" style="left:${pct(td)}%" title="Dnes"><em>dnes</em></i>` : ''}
        ${items}
        ${L.items.length ? '' : `<p class="tl-empty">V roce ${y} zatím žádná akce není.</p>`}
      </div></div></div>`;
  }

  function listHtml(list) {
    if (!list.length) return '';
    const lead = e => { const p = person(e.lead_id); return p ? `${avatar(p, false)} ${esc(p.name)}` : '<span class="muted">bez pachatele</span>'; };
    return `<table class="ev-table"><caption class="sr-only">Seznam akcí</caption><thead><tr><th>Akce</th><th>Kdy</th><th>Úkoly</th><th>Hlavní pachatel</th></tr></thead><tbody>
      ${list.map(e => {
        const n = evTasks(e).length, d = evTasks(e).filter(t => t.completed_at).length, late = evTasks(e).filter(t => !t.completed_at && t.due_date && daysUntil(t.due_date) < 0).length;
        return `<tr data-ev="${e.id}" tabindex="0"><td><i class="tl-dot" style="background:${esc(evColor(e))}" aria-hidden="true"></i><strong>${esc(e.name)}</strong>${needsRetro(e) ? ' <span class="ev-flag">chybí vyhodnocení</span>' : ''}</td>
          <td>${esc(range(e))}<br><span class="muted">${esc(whenText(e))}</span></td>
          <td>${n ? `${d}/${n} hotovo${late ? ` <span class="ev-flag late">${cz(late, 'po smrtolajně', 'po smrtolajně', 'po smrtolajně')}</span>` : ''}` : '<span class="muted">bez úkolů</span>'}</td><td>${lead(e)}</td></tr>`;
      }).join('')}</tbody></table>`;
  }

  /** Akce roku: nedávné a chystané tabulkou, ty, co skončily před víc než EV_FRESH_DAYS dny, schované pod „Proběhlé akce“; od 10 akcí s hledáním. */
  function listsHtml(list) {
    const old = list.filter(evStale), cur = list.filter(e => !evStale(e));
    const openOld = year < thisYear() || !cur.length;   // v minulém roce se proběhlé neschovávají, to je přesně to, co se tam hledá
    return (list.length >= EV_SEARCH_FROM ? '<input type="search" id="ev-q" class="ev-q" placeholder="Hledat akci…" aria-label="Hledat akci" autocomplete="off">' : '')
      + listHtml(cur)
      + (old.length ? `<details class="ev-past"${openOld ? ' open' : ''}><summary>Proběhlé akce (${old.length}) <span class="muted">· skončily před víc než ${EV_FRESH_DAYS} dny</span></summary>${listHtml(old)}</details>` : '');
  }

  async function open() {
    if (isRestricted()) return;
    if (year === null) year = thisYear();
    const yEvents = () => events().filter(e => e.date_from.slice(0, 4) <= String(year) && (span(e).e.slice(0, 4) >= String(year)));
    const draw = () => {
      const list = yEvents();
      openDialog(`<div class="akce">
        <h3>Akce a roční přehled</h3>
        <div class="tl-bar">
          <button type="button" class="btn sm" data-a="prev" aria-label="Předchozí rok">‹</button>
          <strong class="tl-year" aria-live="polite">${year}</strong>
          <button type="button" class="btn sm" data-a="next" aria-label="Další rok">›</button>
          ${year !== thisYear() ? '<button type="button" class="btn sm" data-a="now">Letos</button>' : ''}
          <span class="spacer"></span>
          <button type="button" class="btn sm" data-a="packs" title="Balíčky úkolů pro tábory, víkendovky a další akce">Balíčky úkolů</button>
          <button type="button" class="btn sm primary" data-a="new">＋ Nová akce</button>
        </div>
        ${timelineHtml(list, year)}
        <p class="tl-legend"><span><i class="lg-ev"></i>samotná akce</span><span><i class="lg-band"></i>příprava a doznívání (od první do poslední smrtolajny)</span><span><i class="lg-fill"></i>hotová část úkolů</span><span><i class="lg-today"></i>dnes</span></p>
        ${listsHtml(list)}
        ${events().length ? '' : '<p class="hint">Akce je třeba tábor nebo víkendovka. Při založení vybereš balíček úkolů a smrtolajny se samy spočítají podle data akce („60 dní před začátkem“). Když se akce posune, posunou se i smrtolajny.</p>'}
        <div class="actions"><button class="btn" id="ak-close">Zavřít</button></div></div>`);
      $('#ak-close').onclick = closeDialog;
      const evq = $('#ev-q');
      if (evq) evq.oninput = () => {
        const q = evq.value.trim().toLowerCase();
        $$('.ev-table tbody tr').forEach(tr => { tr.hidden = !!q && !tr.textContent.toLowerCase().includes(q); });
        const pd = $('.ev-past');
        if (pd && q) pd.open = true;
      };
      // Na úzkém displeji se časová osa posune na první akci (nebo na dnešek), ať není vidět jen leden až duben.
      const sc = $('.tl-scroll');
      if (sc && sc.scrollWidth > sc.clientWidth + 2) {
        const marks = $$('.tl-band, .tl-ev', sc);
        const x = marks.length ? Math.min(...marks.map(m => m.offsetLeft)) : ($('.tl-today', sc) ? $('.tl-today', sc).offsetLeft : 0);
        sc.scrollLeft = Math.max(0, x - 24);
      }
      $('.akce').onclick = async e => {
        const ev = e.target.closest('[data-ev]');
        if (ev) return openEvent(+ev.dataset.ev, true);
        const b = e.target.closest('[data-a]');
        if (!b) return;
        const a = b.dataset.a;
        if (a === 'prev') { year--; return draw(); }
        if (a === 'next') { year++; return draw(); }
        if (a === 'now') { year = thisYear(); return draw(); }
        if (a === 'new') return openNew({});
        if (a === 'packs') return openPacks();
      };
      $('.akce').onkeydown = e => {
        const row = e.target.closest && e.target.closest('tr[data-ev]');
        if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openEvent(+row.dataset.ev, true); }
      };
    };
    draw();
  }

  /* ===================== DETAIL AKCE ===================== */
  function openEvent(id, fromList = false) {
    const e = events().find(x => x.id === id);
    if (!e) { toast('Akce už neexistuje.', true); return; }
    const tk = evTasks(e).sort((a, b) => (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.position - b.position || a.id - b.id);
    const done = tk.filter(t => t.completed_at).length, late = tk.filter(t => !t.completed_at && t.due_date && daysUntil(t.due_date) < 0).length;
    const c = cat(e.category_id), lead = person(e.lead_id);
    const row = t => {
      const a = person(t.assignee_id);
      return `<li class="ev-t${t.completed_at ? ' done' : ''}" data-tid="${t.id}" tabindex="0"><span class="ev-ck" aria-hidden="true">${t.completed_at ? '✓' : ''}</span>
        <span class="ev-tt">${t.red_flag ? `<span class="t-flag" aria-label="Red flag">${ICON.flag}</span>` : ''}${esc(t.title)}${(t.waiting_for || '') && !t.completed_at ? ` <span class="t-wait"><span aria-hidden="true">⏳</span><span class="t-wait-t">${esc(t.waiting_for)}</span></span>` : ''}</span>
        <span class="ev-td">${dueChip(t)}</span><span class="ev-ta">${avatar(a)}</span></li>`;
    };
    const dlg = openDialog(`<div class="akce ev-detail">
      <h3>${esc(e.name)}</h3>
      <p class="ev-when"><strong>${esc(range(e))}</strong> · ${esc(whenText(e))}</p>
      <p class="ev-meta">${c ? `<span class="my-cat" style="--cat:${esc(c.color)}"><i aria-hidden="true"></i>${esc(c.name)}</span>` : ''}
        ${lead ? `<span class="ev-lead">${avatar(lead, false)} ${esc(lead.name)}</span>` : ''}${e.pack_name ? `<span class="muted">balíček: ${esc(e.pack_name)}</span>` : ''}</p>
      ${e.note ? `<p class="pre ev-note">${esc(e.note)}</p>` : ''}
      <div class="ev-prog"><div class="sub-prog" role="img" aria-label="Hotovo ${done} z ${tk.length} úkolů"><i style="width:${tk.length ? (done / tk.length * 100).toFixed(1) : 0}%"></i></div>
        <span>${tk.length ? `${done} z ${tk.length} úkolů hotovo${late ? `, <strong class="ev-late">${late} po smrtolajně</strong>` : ''}` : 'Akce zatím nemá žádné úkoly.'}</span></div>
      <div id="ev-prior"></div>
      ${tk.length ? `<section class="ev-sec"><h4>Úkoly akce</h4><ul class="ev-tl">${tk.map(row).join('')}</ul></section>` : ''}
      <section class="ev-sec${needsRetro(e) ? ' ev-need' : ''}" id="ev-retro"><h4>Vyhodnocení po akci</h4>
        <p class="hint">${needsRetro(e) ? 'Akce skončila, vyplň to, dokud to máš v hlavě. ' : ''}Uloží se k akci a příští rok se ukáže, když budeš plánovat stejnou akci.</p>
        <label class="l" for="rt-good">Co se povedlo</label><textarea id="rt-good" rows="3" maxlength="3000" placeholder="Co fungovalo a stojí za zopakování…">${esc(e.retro_good)}</textarea>
        <label class="l" for="rt-next">Co příště udělat jinak</label><textarea id="rt-next" rows="3" maxlength="3000" placeholder="Co nevyšlo, co zařídit dřív, na co si dát pozor…">${esc(e.retro_next)}</textarea>
        <div class="ev-retro-bar"><button type="button" class="btn sm primary" id="rt-save">Uložit vyhodnocení</button><span class="muted" id="rt-at">${e.retro_at ? 'Uloženo ' + esc(fmtDateTime(e.retro_at)) : ''}</span></div></section>
      <div class="actions ev-actions">
        <button type="button" class="btn danger" id="ev-del">Smazat akci</button>
        <span class="spacer"></span>
        ${tk.length ? '<button type="button" class="btn" id="ev-board" title="Zavřít okno a na nástěnce ukázat jen úkoly téhle akce">Úkoly na nástěnce</button>' : ''}
        <button type="button" class="btn" id="ev-edit">Upravit</button>
        <button type="button" class="btn" id="ev-add" title="Přidat do akce víc úkolů najednou, třeba ze zápisu ze schůzky">Přidat úkoly</button>
        <button type="button" class="btn primary" id="ev-back">${fromList ? 'Zpět na přehled' : 'Zavřít'}</button>
      </div></div>`);
    const back = () => (fromList ? open() : closeDialog());
    $('#ev-back').onclick = back;
    $('#ev-edit').onclick = () => openEdit(id, fromList);
    if ($('#ev-board')) $('#ev-board').onclick = () => {   // přehled se zúží na úkoly téhle akce (filtr „Akce“ nahoře)
      closeDialog();
      App.ui.event = String(id);
      saveUi();
      render();
      const m = $('#main'); if (m) m.scrollTop = 0;
    };
    $('#ev-add').onclick = () => { closeDialog(); withFile('agenda.js', () => Agenda.openMinutes({ event_id: id, category_id: e.category_id })); };
    $('#ev-del').onclick = async () => {
      if (!confirm(`Smazat akci „${e.name}“?`)) return;
      let withTasks = false;
      const open_ = tk.filter(t => !t.completed_at).length;
      if (open_) withTasks = confirm(`Smazat i její nehotové úkoly (${open_}, půjdou do koše)?\n\nOK = smazat i úkoly\nZrušit = úkoly nechat, jen se odpojí od akce`);
      const res = await act('event_delete', { id, with_tasks: withTasks });
      if (res) { await loadState(); render(); toast(withTasks && res.trashed ? `Akce je smazaná, ${cz(res.trashed, 'úkol šel', 'úkoly šly', 'úkolů šlo')} do koše.` : 'Akce je smazaná.'); open(); }
    };
    $('#rt-save').onclick = async () => {
      const b = $('#rt-save'); b.disabled = true;
      const res = await act('event_retro', { id, good: $('#rt-good').value, next: $('#rt-next').value });
      b.disabled = false;
      if (res) { await loadState(); render(); const n = events().find(x => x.id === id); $('#rt-at').textContent = n && n.retro_at ? 'Uloženo ' + fmtDateTime(n.retro_at) : ''; toast('Vyhodnocení je uložené.'); }
    };
    const list = $('.ev-tl', dlg);
    if (list) {
      const go = el => { const li = el.closest('[data-tid]'); if (li) { closeDialog(); openPanel(+li.dataset.tid); } };
      list.onclick = ev => go(ev.target);
      list.onkeydown = ev => { if (ev.key === 'Enter') go(ev.target); };
    }
    api('event_prior', { name: e.name, pack_id: e.pack_id, exclude_id: e.id }).then(r => { const h = $('#ev-prior'); if (h) h.innerHTML = similarEventsHtml(r.prior || [], true); }).catch(() => {});
  }

  /* ===================== ÚPRAVA AKCE ===================== */
  function swatches(sel) {
    return `<div class="ev-sw" id="ev-sw" role="radiogroup" aria-label="Barva akce"><button type="button" class="sw-c none${sel ? '' : ' on'}" data-c="" role="radio" aria-checked="${!sel}" title="Podle kategorie">auto</button>
      ${PALETTE.map(c => `<button type="button" class="sw-c${sel.toLowerCase() === c.toLowerCase() ? ' on' : ''}" data-c="${c}" role="radio" aria-checked="${sel.toLowerCase() === c.toLowerCase()}" style="background:${c}" title="${c}"></button>`).join('')}</div>`;
  }

  function openEdit(id, fromList) {
    const e = events().find(x => x.id === id);
    if (!e) return;
    const cats = App.s.categories;
    const hasT = evTasks(e).length > 0;
    openDialog(`<div class="akce">
      <h3>Upravit akci</h3>
      <label class="l" for="ee-name">Název akce</label><input type="text" id="ee-name" maxlength="120" value="${esc(e.name)}">
      <div class="ev-two"><div><label class="l" for="ee-from">Začátek</label><input type="date" id="ee-from" value="${esc(e.date_from)}"></div>
        <div><label class="l" for="ee-to">Konec</label><input type="date" id="ee-to" value="${esc(e.date_to)}"></div></div>
      <label class="dm-switch ee-resched" id="ee-rs-row"${hasT ? '' : ' hidden'}><input type="checkbox" id="ee-rs" checked><span class="sw" aria-hidden="true"></span><span class="sw-t">posunout i smrtolajny úkolů podle nového data</span></label>
      <p class="hint" id="ee-rs-hint" hidden>Posunou se jen nehotové úkoly, které se počítají od data akce a jejichž smrtolajnu nikdo ručně nepřepsal. O novém termínu se napíše do kanálu na Discordu.</p>
      <label class="l" for="ee-cat">Kategorie</label>
      <select id="ee-cat"><option value="">— žádná —</option>${cats.map(c => `<option value="${c.id}"${c.id === e.category_id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <label class="l" for="ee-lead">Hlavní pachatel akce</label>
      <select id="ee-lead"></select>
      <p class="hint">Kategorie a pachatel se týkají nových úkolů akce. Už založené úkoly zůstávají, kde jsou, a mění se zvlášť.</p>
      <label class="l">Barva v přehledu</label>${swatches(e.color || '')}
      <label class="l" for="ee-note">Poznámka</label><textarea id="ee-note" rows="3" maxlength="2000">${esc(e.note)}</textarea>
      <p class="hint dlg-err" id="ee-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="ee-cancel">Zpět</button><button type="button" class="btn primary" id="ee-ok">Uložit</button></div></div>`);
    let color = e.color || '';
    const drawLead = () => {
      const pool = peopleFor(null, +$('#ee-cat').value || 0);
      const keep = e.lead_id && !pool.some(p => p.id === e.lead_id) ? [person(e.lead_id)].filter(Boolean) : [];
      $('#ee-lead').innerHTML = '<option value="">— bez pachatele —</option>' + pool.concat(keep).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      $('#ee-lead').value = e.lead_id ? String(e.lead_id) : '';
    };
    drawLead();
    $('#ee-cat').onchange = drawLead;
    const moved = () => $('#ee-from').value !== e.date_from || $('#ee-to').value !== e.date_to;
    const syncRs = () => { $('#ee-rs-hint').hidden = !(hasT && moved()); };
    $('#ee-from').onchange = () => { if (!$('#ee-to').value || $('#ee-to').value < $('#ee-from').value) $('#ee-to').value = $('#ee-from').value; syncRs(); };
    $('#ee-to').onchange = syncRs;
    $('#ee-rs').onchange = syncRs;
    $('#ev-sw').onclick = ev => {
      const b = ev.target.closest('[data-c]'); if (!b) return;
      color = b.dataset.c;
      $$('#ev-sw .sw-c').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    };
    $('#ee-cancel').onclick = () => openEvent(id, fromList);
    $('#ee-ok').onclick = async () => {
      const err = $('#ee-err');
      const name = $('#ee-name').value.trim();
      if (!name) { err.textContent = 'Akce potřebuje název.'; $('#ee-name').focus(); return; }
      if (!$('#ee-from').value) { err.textContent = 'Akce potřebuje datum začátku.'; return; }
      const b = $('#ee-ok'); b.disabled = true;
      const res = await act('event_update', { id, name, date_from: $('#ee-from').value, date_to: $('#ee-to').value || $('#ee-from').value,
        category_id: +$('#ee-cat').value || 0, lead_id: +$('#ee-lead').value || 0, color, note: $('#ee-note').value.trim(), reschedule: hasT && moved() ? $('#ee-rs').checked : false });
      b.disabled = false;
      if (res) {
        await loadState(); render();
        toast(res.moved ? `Uloženo, posunuto ${cz(res.moved, 'smrtolajna', 'smrtolajny', 'smrtolajn')}.` : 'Uloženo.');
        openEvent(id, fromList);
      }
    };
  }

  /* ===================== NOVÁ AKCE ===================== */
  async function openNew(pre = {}) {
    const cats = App.s.categories.filter(c => !c.solved);
    if (!cats.length) { toast(App.s.categories.length ? 'Všechny kategorie jsou vyřešené. Jednu vrať mezi nevyřešené, nebo založ novou.' : 'Nejdřív založ kategorii.', true); return; }
    let packs;
    try { packs = await getPacks(); } catch (e) { toast(e.message, true); return; }
    openDialog(`<div class="akce">
      <h3>Nová akce</h3>
      <label class="l" for="ev-name">Název akce</label><input type="text" id="ev-name" maxlength="120" placeholder="Třeba: Letní tábor ${thisYear() + 1}" autocomplete="off" value="${esc(pre.name || '')}">
      <div id="ev-prior"></div>
      <label class="l" for="ev-pack">Balíček úkolů</label>
      <select id="ev-pack"><option value="">— bez balíčku (jen akce v přehledu) —</option>${packs.map(p => `<option value="${p.id}">${esc(p.name)} (${cz(p.items.length, 'úkol', 'úkoly', 'úkolů')})</option>`).join('')}</select>
      <div class="ev-two"><div><label class="l" for="ev-from">Začátek akce</label><input type="date" id="ev-from" value="${esc(pre.date_from || '')}"></div>
        <div><label class="l" for="ev-to">Konec akce</label><input type="date" id="ev-to" value="${esc(pre.date_to || '')}"></div></div>
      <label class="l" for="ev-cat">Kategorie, do které se úkoly založí</label>
      <select id="ev-cat">${cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
      <label class="l" for="ev-lead">Hlavní pachatel úkolů</label><select id="ev-lead"></select>
      <p class="hint">Všechny úkoly z balíčku dostane jako hlavní pachatel tenhle člověk. Potom je rozdělíš jednotlivě, nebo přes „Předání“.</p>
      <label class="l" for="ev-note">Poznámka</label><textarea id="ev-note" rows="2" maxlength="2000" placeholder="Kde, s kým, co je důležité…"></textarea>
      <div id="ev-prev"></div>
      <p class="hint dlg-err" id="ev-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="ev-cancel">Zrušit</button><button type="button" class="btn primary" id="ev-ok">Založit akci</button></div></div>`);
    if (pre.category_id && cats.some(c => c.id === pre.category_id)) $('#ev-cat').value = String(pre.category_id);
    const curPack = () => { const sel = $('#ev-pack'); return sel ? (packs.find(p => p.id === +sel.value) || null) : null; };   // okno může být mezitím zavřené (odložené načtení „Z minula“)
    const drawLead = () => {
      const keep = +$('#ev-lead').value || 0;
      const pool = peopleFor(null, +$('#ev-cat').value);
      $('#ev-lead').innerHTML = '<option value="">— bez pachatele —</option>' + pool.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
      $('#ev-lead').value = pool.some(p => p.id === keep) ? String(keep) : '';
    };
    drawLead();
    const skip = new Set();
    const dateOf = (it, from, to) => addDays(it.anchor === 'end' ? to : from, it.days);
    const daysTxt = it => (it.days === 0 ? `v den ${it.anchor === 'end' ? 'konce' : 'začátku'}` : `${cz(Math.abs(it.days), 'den', 'dny', 'dní')} ${it.days < 0 ? 'před' : 'po'} ${it.anchor === 'end' ? 'koncem' : 'začátkem'}`) + (it.time ? `, v ${it.time}` : '');
    const drawPrev = () => {
      const p = curPack(), from = $('#ev-from').value, to = $('#ev-to').value || from;
      const host = $('#ev-prev');
      if (!p) { host.innerHTML = ''; return; }
      if (!from) { host.innerHTML = `<p class="hint">Vyplň začátek akce a ukážou se smrtolajny úkolů z balíčku.</p>`; return; }
      const n = p.items.filter((_, i) => !skip.has(i)).length;
      host.innerHTML = `<h4 class="ev-prev-h">Úkoly z balíčku „${esc(p.name)}“ <span class="muted">založí se ${cz(n, 'úkol', 'úkoly', 'úkolů')}</span></h4>
        <ul class="ev-prev">${p.items.map((it, i) => {
          const d = dateOf(it, from, to), past = daysUntil(d) < 0;
          return `<li class="${past ? 'past' : ''}"><label><input type="checkbox" data-i="${i}"${skip.has(i) ? '' : ' checked'}><span class="pv-t">${it.red_flag ? '🚩 ' : ''}${esc(it.title)}</span>
            <span class="pv-d">${esc(fmtDateTime(d))}</span><span class="pv-r muted">${esc(daysTxt(it))}</span>${past ? '<span class="ev-flag late">už je po termínu</span>' : ''}</label></li>`;
        }).join('')}</ul>`;
    };
    $('#ev-prev').onchange = e => { const i = +(e.target.dataset.i); if (e.target.checked) skip.delete(i); else skip.add(i); drawPrev(); };
    // Upozornění na dřívější stejné nebo podobné akce (balíček, název bez roku, zkratka, překlep), u kterých je vyplněné vyhodnocení
    const loadPrior = similarEventsBind('ev-name', 'ev-prior', () => { const p = curPack(); return p ? p.id : 0; });
    $('#ev-cat').onchange = drawLead;
    $('#ev-pack').onchange = () => {
      skip.clear();
      const p = curPack();
      if (p && !$('#ev-name').value.trim()) $('#ev-name').value = `${p.name} ${$('#ev-from').value ? $('#ev-from').value.slice(0, 4) : thisYear() + 1}`;
      drawPrev(); loadPrior();
    };
    $('#ev-from').onchange = () => {
      if (!$('#ev-to').value || $('#ev-to').value < $('#ev-from').value) $('#ev-to').value = $('#ev-from').value;
      drawPrev();
    };
    $('#ev-to').onchange = drawPrev;
    $('#ev-cancel').onclick = open;
    $('#ev-ok').onclick = async () => {
      const err = $('#ev-err');
      const name = $('#ev-name').value.trim(), from = $('#ev-from').value, p = curPack();
      if (!name) { err.textContent = 'Akce potřebuje název.'; $('#ev-name').focus(); return; }
      if (!from) { err.textContent = 'Akce potřebuje datum začátku.'; $('#ev-from').focus(); return; }
      if (($('#ev-to').value || from) < from) { err.textContent = 'Akce nemůže skončit dřív, než začne.'; return; }
      err.textContent = '';
      const b = $('#ev-ok'); b.disabled = true;
      const res = await act('event_create', { name, pack_id: p ? p.id : 0, date_from: from, date_to: $('#ev-to').value || from, category_id: +$('#ev-cat').value,
        lead_id: +$('#ev-lead').value || 0, note: $('#ev-note').value.trim(), skip: Array.from(skip) });
      b.disabled = false;
      if (res) {
        await loadState(); render();
        year = +from.slice(0, 4);
        toast(res.tasks ? `Akce je založená, ${cz(res.tasks, 'úkol', 'úkoly', 'úkolů')} z balíčku.` : 'Akce je založená.');
        openEvent(res.id, true);
      }
    };
    $('#ev-name').focus();
    if (pre.date_from) drawPrev();
    loadPrior();
  }

  /* ===================== BALÍČKY ÚKOLŮ ===================== */
  async function openPacks() {
    let packs;
    try { packs = await getPacks(true); } catch (e) { toast(e.message, true); return; }
    openDialog(`<div class="akce">
      <h3>Balíčky úkolů</h3>
      <p class="hint">Balíček je seznam úkolů se smrtolajnami „kolik dní před začátkem nebo po konci akce“. Při založení akce se z něj úkoly udělají samy. Vzory si uprav podle sebe, třeba o povinnosti, které platí u Brontosaura.</p>
      <ul class="tpl-list">${packs.length ? packs.map(p => `<li data-pid="${p.id}"><div class="tpl-main"><strong>${esc(p.name)}</strong><span class="tpl-meta">${cz(p.items.length, 'úkol', 'úkoly', 'úkolů')}</span></div>
        <div class="tpl-btns"><button type="button" class="btn sm primary" data-pk="use">Založit akci</button><button type="button" class="btn sm" data-pk="edit">Upravit</button><button type="button" class="btn sm" data-pk="copy">Kopie</button><button type="button" class="btn sm danger" data-pk="del">Smazat</button></div></li>`).join('')
        : '<li class="muted">Zatím tu žádný balíček není.</li>'}</ul>
      <div class="actions"><button type="button" class="btn" id="pk-back">Zpět na přehled</button><button type="button" class="btn primary" id="pk-new">＋ Nový balíček</button></div></div>`);
    $('#pk-back').onclick = open;
    $('#pk-new').onclick = () => editPack(null);
    $('.tpl-list').onclick = async e => {
      const b = e.target.closest('[data-pk]'), li = e.target.closest('li[data-pid]');
      if (!b || !li) return;
      const p = packs.find(x => x.id === +li.dataset.pid);
      if (!p) return;
      if (b.dataset.pk === 'use') { await openNew({}); $('#ev-pack').value = String(p.id); $('#ev-pack').onchange(); return; }
      if (b.dataset.pk === 'edit') return editPack(p);
      if (b.dataset.pk === 'copy') return editPack(Object.assign({}, p, { id: 0, name: p.name + ' (kopie)' }));
      if (!confirm(`Smazat balíček „${p.name}“? Akce, které z něj vznikly, zůstanou.`)) return;
      const res = await act('pack_delete', { id: p.id });
      if (res) { packsCache = res.packs; openPacks(); }
    };
  }

  const REL = [['-start', 'před začátkem'], ['+start', 'po začátku'], ['-end', 'před koncem'], ['+end', 'po konci']];
  function itemRow(it) {
    const rel = (it.days < 0 ? '-' : '+') + (it.anchor === 'end' ? 'end' : 'start');
    return `<li class="pk-it">
      <div class="pk-main"><input type="text" class="pk-title" maxlength="300" placeholder="Název úkolu" value="${esc(it.title)}" aria-label="Název úkolu">
        <span class="pk-ops"><button type="button" class="icon-btn" data-o="up" title="Nahoru" aria-label="Posunout nahoru">↑</button><button type="button" class="icon-btn" data-o="down" title="Dolů" aria-label="Posunout dolů">↓</button><button type="button" class="icon-btn" data-o="del" title="Odebrat" aria-label="Odebrat úkol">✕</button></span></div>
      <div class="pk-when"><input type="number" class="pk-days" min="0" max="800" value="${Math.abs(it.days)}" aria-label="Počet dní"><select class="pk-rel" aria-label="Vzhledem k čemu">${REL.map(r => `<option value="${r[0]}"${r[0] === rel ? ' selected' : ''}>${r[1]}</option>`).join('')}</select>
        <label class="pk-tm" title="Čas smrtolajny (nepovinný): přesně v ten čas přijde hlavnímu pachateli i spolupachatelům zpráva na Discord."><span>v</span><input type="time" class="pk-time due-time" value="${esc(it.time || '')}" aria-label="Čas smrtolajny (nepovinný)"></label>
        <label class="chk"><input type="checkbox" class="pk-red"${it.red_flag ? ' checked' : ''}> red flag</label>
        <label class="chk" title="Do tohoto úkolu patří vyplnit vyhodnocení akce"><input type="checkbox" class="pk-retro"${it.retro ? ' checked' : ''}> vyhodnocení</label></div>
      <details class="pk-more"${(it.description || (it.subs || []).length) ? ' open' : ''}><summary>Popis a podúkoly</summary>
        <textarea class="pk-desc" rows="2" maxlength="5000" placeholder="Popis úkolu…" aria-label="Popis">${esc(it.description || '')}</textarea>
        <textarea class="pk-subs" rows="3" placeholder="Podúkoly, každý na nový řádek" aria-label="Podúkoly">${esc((it.subs || []).join('\n'))}</textarea></details></li>`;
  }

  function editPack(p) {
    const d = p || { id: 0, name: '', items: [] };
    openDialog(`<div class="akce pk-ed">
      <h3>${d.id ? 'Upravit balíček' : 'Nový balíček'}</h3>
      <label class="l" for="pk-name">Název balíčku</label><input type="text" id="pk-name" maxlength="80" placeholder="Třeba: Podzimní výprava" value="${esc(d.name)}">
      <label class="l">Úkoly</label>
      <ul class="pk-list" id="pk-list">${d.items.map(itemRow).join('')}</ul>
      <button type="button" class="btn sm" id="pk-add">＋ Přidat úkol</button>
      <p class="hint dlg-err" id="pk-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="pk-cancel">Zpět</button><button type="button" class="btn primary" id="pk-ok">Uložit balíček</button></div></div>`);
    const read = () => $$('#pk-list .pk-it').map(li => {
      const [sign, anchor] = [$('.pk-rel', li).value[0], $('.pk-rel', li).value.slice(1)];
      const n = Math.max(0, Math.min(800, parseInt($('.pk-days', li).value, 10) || 0));
      return { title: $('.pk-title', li).value.trim(), description: $('.pk-desc', li).value.trim(), days: sign === '-' ? -n : n, anchor,
        red_flag: $('.pk-red', li).checked, retro: $('.pk-retro', li).checked, time: $('.pk-time', li).value || null, subs: $('.pk-subs', li).value.split(/\r?\n/).map(x => x.trim()).filter(Boolean) };
    });
    const redraw = items => { $('#pk-list').innerHTML = items.map(itemRow).join(''); };
    $('#pk-add').onclick = () => { const it = read(); it.push({ title: '', description: '', days: -14, anchor: 'start', red_flag: false, retro: false, time: null, subs: [] }); redraw(it); const t = $$('#pk-list .pk-title'); t[t.length - 1].focus(); };
    $('#pk-list').onclick = e => {
      const b = e.target.closest('[data-o]'); if (!b) return;
      const li = b.closest('.pk-it'), idx = $$('#pk-list .pk-it').indexOf(li), it = read();
      if (b.dataset.o === 'del') it.splice(idx, 1);
      else if (b.dataset.o === 'up' && idx > 0) [it[idx - 1], it[idx]] = [it[idx], it[idx - 1]];
      else if (b.dataset.o === 'down' && idx < it.length - 1) [it[idx + 1], it[idx]] = [it[idx], it[idx + 1]];
      redraw(it);
    };
    $('#pk-cancel').onclick = openPacks;
    $('#pk-ok').onclick = async () => {
      const err = $('#pk-err'), name = $('#pk-name').value.trim(), items = read();
      if (!name) { err.textContent = 'Balíček potřebuje název.'; $('#pk-name').focus(); return; }
      if (items.some(i => !i.title)) { err.textContent = 'Každý úkol v balíčku potřebuje název (prázdné řádky odeber).'; return; }
      const b = $('#pk-ok'); b.disabled = true;
      const res = await act('pack_save', { id: d.id || 0, name, items });
      b.disabled = false;
      if (res) { packsCache = res.packs; toast('Balíček je uložený.'); openPacks(); }
    };
  }

  return { open, openEvent, openNew, openPacks, _layout: layout, _span: span };
})();
