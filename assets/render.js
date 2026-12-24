/* Úkolníček – vykreslení seznamu / nástěnky */
'use strict';

function renderFilters() {
  const sel = $('#flt-person');
  const keep = App.ui.person;
  sel.innerHTML =
    '<option value="all">Všichni pachatelé</option>' +
    App.s.people.map(p => {
      const c = p.category_id != null ? cat(p.category_id) : null;   // člověk zadaný jen pro jednu kategorii
      return `<option value="${p.id}">${esc(p.name)}${c && !isRestricted() ? ' (' + esc(c.name) + ')' : ''}</option>`;
    }).join('') +
    '<option value="none">Bez pachatele</option>';
  sel.value = [...sel.options].some(o => o.value === String(keep)) ? String(keep) : 'all';
  App.ui.person = sel.value;
  $('#flt-done').checked = !!App.ui.hideDone;
  const q = $('#flt-q');
  if (q.value.trim() !== (App.ui.q || '')) q.value = App.ui.q || '';
  $$('.seg button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.view === App.ui.view)));
  $('#brand').textContent = App.s.title;
  // „Skryté kategorie“ a „Vyřešené kategorie“: přepínače se vloží samy za „Skrýt hotové“ (index.php se kvůli tomu měnit nemusí)
  const filterToggle = (id, key, label, n, getHost) => {
    let w = $('#' + id + '-wrap');
    if (!w) {
      const host = getHost();
      if (!host) return;
      w = document.createElement('label');
      w.id = id + '-wrap';
      w.className = host.className;
      w.innerHTML = '<input type="checkbox" id="' + id + '"> <span></span>';
      host.after(w);
      $('#' + id).addEventListener('change', e => { App.ui[key] = e.target.checked; saveUi(); render(); });
    }
    w.style.display = (n || App.ui[key]) ? '' : 'none';   // zapnutý filtr se nikdy neschová (jinak by ho nešlo vypnout)
    $('#' + id).checked = !!App.ui[key];
    $('span', w).textContent = label + ' (' + n + ')';
  };
  const doneLabel = () => $('#flt-done') && $('#flt-done').closest('label');
  filterToggle('flt-hidden', 'showHidden', 'Skryté kategorie', App.s.categories.filter(c => c.hidden).length, doneLabel);
  filterToggle('flt-solved', 'showSolved', 'Vyřešené kategorie', App.s.categories.filter(c => c.solved).length, () => $('#flt-hidden-wrap') || doneLabel());
  // Kolo 9: filtry „Páchání dobra probíhá“ a „Red flag“ a tlačítko „Moje úkoly“ (taky se vkládají samy)
  const lastToggle = () => $('#flt-solved-wrap') || $('#flt-hidden-wrap') || doneLabel();
  filterToggle('flt-doing', 'onlyDoing', 'Páchání dobra probíhá', App.s.tasks.filter(t => t.in_progress && !t.completed_at).length, lastToggle);
  filterToggle('flt-red', 'onlyRed', 'Red flag', App.s.tasks.filter(t => t.red_flag && !t.completed_at).length, () => $('#flt-doing-wrap') || lastToggle());
  const myId = !isRestricted() && me().person_id ? String(me().person_id) : '';
  let mb = $('#flt-mine');
  if (myId && !mb) {
    mb = document.createElement('button');
    mb.type = 'button';
    mb.id = 'flt-mine';
    mb.className = 'btn sm flt-mine';
    mb.innerHTML = ICON.me + '<span>Moje úkoly</span>';
    mb.title = 'Ukázat jen úkoly, kde jsem hlavní pachatel nebo spolupachatel';
    sel.after(mb);
    mb.addEventListener('click', () => {
      const id = me().person_id ? String(me().person_id) : '';
      if (!id) return;
      App.ui.person = App.ui.person === id ? 'all' : id;
      saveUi();
      render();
    });
  }
  if (mb) {
    mb.hidden = !myId;
    mb.setAttribute('aria-pressed', String(!!myId && App.ui.person === myId));
  }
  renderEventFilter(sel);
  const d = App.s.discord;
  $('#dc-dot').className = 'dot-status' + (d.dm || d.channel ? ' on' : '');
}

/** Kolo 14: výběr akce mezi filtry (vkládá se sám za „Moje úkoly“, index.php se kvůli tomu měnit nemusí). Akce vidí jen vedoucí a superadmin. */
function renderEventFilter(afterEl) {
  const evs = isRestricted() ? [] : (App.s.events || []);
  let cur = String(App.ui.event || 'all');
  if (/^\d+$/.test(cur) && !evs.some(e => e.id === +cur)) cur = 'all';   // akce mezitím zmizela: filtr se vypne
  if (isRestricted()) cur = 'all';
  App.ui.event = cur;
  let s = $('#flt-event');
  if (!s) {
    s = document.createElement('select');
    s.id = 'flt-event';
    s.className = 'tb-field';
    s.setAttribute('aria-label', 'Filtr podle akce');
    s.title = 'Ukázat jen úkoly jedné akce';
    ($('#flt-mine') || afterEl).after(s);
    s.addEventListener('change', e => { App.ui.event = e.target.value; saveUi(); render(); const m = $('#main'); if (m) m.scrollTop = 0; });
  }
  s.hidden = !evs.length && cur === 'all';   // bez akcí se výběr neukazuje, zapnutý filtr se ale nikdy neschová
  const byEv = {};
  App.s.tasks.forEach(t => { if (t.event_id) (byEv[t.event_id] = byEv[t.event_id] || []).push(t); });
  const label = e => {
    const tk = byEv[e.id] || [];
    return `${esc(e.name)} (${tk.length ? tk.filter(t => t.completed_at).length + '/' + tk.length : 'bez úkolů'})`;
  };
  const opt = e => `<option value="${e.id}">${label(e)}</option>`;
  const grp = (name, list) => list.length ? `<optgroup label="${esc(name)}">${list.map(opt).join('')}</optgroup>` : '';
  const byStart = (a, b) => a.date_from.localeCompare(b.date_from) || a.id - b.id;
  const byEndDesc = (a, b) => evEndDay(b).localeCompare(evEndDay(a)) || b.id - a.id;
  const live = evs.filter(e => !evOver(e)).sort(byStart);
  const fresh = evs.filter(e => evOver(e) && !evStale(e)).sort(byEndDesc);
  const stale = evs.filter(e => evStale(e)).sort(byEndDesc);
  const years = [...new Set(stale.map(e => evEndDay(e).slice(0, 4)))];
  s.innerHTML = '<option value="all">Všechny akce</option><option value="none">Bez akce</option>'
    + grp('Chystané a probíhající', live) + grp('Skončily nedávno', fresh)
    + years.map(y => grp('Starší · ' + y, stale.filter(e => evEndDay(e).startsWith(y)))).join('');
  s.value = cur;
  s.classList.toggle('on', cur !== 'all');
}

/** Pruh nad nástěnkou, když je přehled zúžený na jednu akci: termín, postup a tlačítka (detail akce, nový úkol do ní, zrušení filtru). */
function eventEnvHtml(ev, shownCats) {
  const tk = App.s.tasks.filter(t => t.event_id === ev.id);
  const done = tk.filter(t => t.completed_at).length;
  const late = tk.filter(t => !t.completed_at && t.due_date && daysUntil(t.due_date) < 0).length;
  const lead = person(ev.lead_id);
  const hiddenN = tk.filter(t => !shownCats.some(c => c.id === t.category_id)).length;
  const end = ev.date_to || ev.date_from;
  const range = end !== ev.date_from ? fmtDateTime(ev.date_from) + ' – ' + fmtDateTime(end) : fmtDateTime(ev.date_from);
  const f = daysUntil(ev.date_from), e2 = daysUntil(end);
  const dn = n => n === 1 ? 'den' : n >= 2 && n <= 4 ? 'dny' : 'dní';
  const when = f > 0 ? 'začíná za ' + f + ' ' + dn(f) : e2 >= 0 ? 'právě probíhá' : 'skončila před ' + (-e2) + (-e2 === 1 ? ' dnem' : ' dny');
  const color = /^#[0-9a-f]{6}$/i.test(ev.color || '') ? ev.color : ((cat(ev.category_id) || {}).color || '#377D69');
  const plural = (n, a, b, c) => n + ' ' + (n === 1 ? a : n >= 2 && n <= 4 ? b : c);
  return `<section class="ev-env" id="ev-env" aria-label="Zobrazená akce" style="--ev:${esc(color)}">
    <div class="ev-env-top">
      <span class="ev-env-ico" aria-hidden="true">${ICON.event}</span>
      <div class="ev-env-main"><h2>${esc(ev.name)}</h2>
        <p>${esc(range)} · ${esc(when)}${lead ? ' · hlavní pachatel: <strong>' + esc(lead.name) + '</strong>' : ''}</p></div>
      <div class="ev-env-btns">
        <button type="button" class="btn sm" data-act="evenv-detail" title="Podrobnosti akce: termín, vyhodnocení, úpravy">Detail akce</button>
        <button type="button" class="btn sm primary" data-act="evenv-add" title="Založit nový úkol rovnou v téhle akci">＋ Úkol do akce</button>
        <button type="button" class="btn sm" data-act="evenv-off" title="Vypnout filtr a ukázat úkoly všech akcí">✕ Všechny úkoly</button>
      </div>
    </div>
    <div class="ev-prog"><div class="sub-prog${tk.length && done === tk.length ? ' all' : ''}" role="img" aria-label="Hotovo ${done} z ${tk.length} úkolů"><i style="width:${tk.length ? (done / tk.length * 100).toFixed(1) : 0}%"></i></div>
      <span>${tk.length ? `${done} z ${tk.length} úkolů hotovo${late ? `, <strong class="ev-late">${late} po smrtolajně</strong>` : ''}` : 'Akce zatím nemá žádné úkoly.'}</span></div>
    ${hiddenN ? `<p class="hint">${plural(hiddenN, 'úkol je', 'úkoly jsou', 'úkolů je')} ve skryté nebo vyřešené kategorii. Zobrazíš ${hiddenN === 1 ? 'ho' : 'je'} zaškrtnutím „Skryté kategorie“ nebo „Vyřešené kategorie“ nahoře.</p>` : ''}
  </section>`;
}

/**
 * Kdo úkol dělá: hlavní pachatel (avatar s hvězdičkou a jménem) a spolupachatelé (štítek „spolu“ a jejich avatary, nad třemi „+N“).
 * Jména jsou i v popiscích (najetí myší) a pro čtečky obrazovky; v seznamu je nad tím záhlaví „Hlavní pachatel / Spolupachatelé“.
 */
function whoHtml(a, helpers) {
  const MAXH = 3;
  const main = a
    ? `<span class="who-main" role="group" aria-label="Hlavní pachatel: ${esc(a.name)}" title="Hlavní pachatel: ${esc(a.name)}">${avatar(a, false).replace('class="av"', 'class="av main"')}<span class="nm">${esc(a.name)}</span></span>`
    : `<span class="who-main none" title="Úkol zatím nemá hlavního pachatele">${avatar(null)}<span class="nm muted">Bez pachatele</span></span>`;
  if (!helpers.length) return main;
  const names = helpers.map(h => h.name);
  const more = helpers.length - MAXH;
  const help = `<span class="who-help" role="group" aria-label="Spolupachatelé: ${esc(names.join(', '))}" title="Spolupachatelé: ${esc(names.join(', '))}"><span class="who-k">spolu</span><span class="t-help">${helpers.slice(0, MAXH).map(h => avatar(h)).join('')}${more > 0 ? `<span class="av more" title="${esc(names.slice(MAXH).join(', '))}">+${more}</span>` : ''}</span></span>`;
  return main + help;
}

function taskHtml(t) {
  const board = App.ui.view === 'board';
  const a = person(t.assignee_id);
  const helpers = t.helpers.map(person).filter(Boolean);
  const done = !!t.completed_at;
  const check = `<button class="check" data-act="toggle" title="${done ? 'Označit jako nehotové' : 'Označit jako hotové'}" aria-label="Hotovo">✓</button>`;
  const handle = '<span class="drag-handle" data-drag="task" title="Přesunout">⋮⋮</span>';
  const late = !done && t.due_date && daysUntil(t.due_date) < 0;
  const cls = 'task ' + (board ? 'card' : 'row') + (done ? ' done' : '') + (late ? ' late' : '') + (t.red_flag && !done ? ' red' : '') + (t.in_progress && !done ? ' doing' : '') + (App.openId === t.id ? ' sel' : '');
  const nl = (t.links || []).length;
  const linksChip = nl
    ? `<button type="button" class="t-links" data-act="links" title="${nl === 1 ? '1 odkaz' : nl <= 4 ? nl + ' odkazy' : nl + ' odkazů'}" aria-label="Odkazy úkolu (${nl})">${LINK_SVG}<span>${nl}</span></button>`
    : '';
  const shared = t.shared && !isRestricted() && (cat(t.category_id) || {}).project_mode !== 'all'
    ? `<span class="t-shared" title="Vidí i ti, kdo se přihlásí heslem k projektu" aria-label="Viditelný s heslem k projektu">${ICON.key}</span>` : '';
  // Praktikant vidí úkol, když je označený (kategorie v režimu „jen vybrané úkoly“); celou kategorii značí její nadpis.
  const tcat = cat(t.category_id);
  const prakOn = !isRestricted() && App.s.praktikant_on && t.praktikant_shared && tcat && tcat.praktikant_mode !== 'all';
  const prak = prakOn
    ? `<span class="t-shared t-prak" title="Vidí i praktikanti" aria-label="Viditelný pro praktikanty">${ICON.intern}</span>` : '';
  // Komentáře: počet, a u vedoucího výrazná značka, když je tam zmínka, kterou ještě nečetl.
  const nc = t.comments || 0;
  const nu = t.unread || 0;
  const comChip = nc || nu
    ? `<span class="t-com${nu ? ' has-unread' : ''}" title="${nu ? 'Máš nepřečtenou zmínku v komentáři' : nc + ' ' + (nc === 1 ? 'komentář' : nc <= 4 ? 'komentáře' : 'komentářů')}" aria-label="${nu ? 'Nepřečtená zmínka v komentáři' : 'Komentáře: ' + nc}">${nu ? ICON.at + '<span>' + (nu > 1 ? nu + ' zmínky' : 'zmínka') + '</span>' : ICON.comment + '<span>' + nc + '</span>'}</span>` : '';
  const pinChip = t.pinned
    ? `<span class="t-pin" title="Máš tu připnutou zmínku k vyřešení" aria-label="Připnutá zmínka k vyřešení">${ICON.pin}<span>k vyřešení</span></span>` : '';
  // Kolo 9: red flag před názvem, stav „páchání dobra probíhá“, podúkoly (hotové/všechny) a opakování (to vidí jen vedoucí)
  const flag = t.red_flag ? `<span class="t-flag" title="Red flag: velmi důležitý úkol" aria-label="Red flag, velmi důležitý úkol">${ICON.flag}</span>` : '';
  const doing = t.in_progress && !done ? doingChipHtml() : '';
  const ns = (t.subs || []).length, nsd = (t.subs || []).filter(x => x.done).length;
  const subsChip = ns
    ? `<span class="t-subs${nsd === ns ? ' all' : ''}" title="Podúkoly: ${nsd} z ${ns} hotovo" aria-label="Podúkoly: ${nsd} z ${ns} hotovo">${ICON.subs}<span>${nsd}/${ns}</span></span>` : '';
  const nph = (t.photos || []).length;
  const photoChip = nph
    ? `<span class="t-photo" title="${nph} ${nph === 1 ? 'fotka' : nph <= 4 ? 'fotky' : 'fotek'}" aria-label="${nph} ${nph === 1 ? 'fotka' : nph <= 4 ? 'fotky' : 'fotek'}">${ICON.photo}<span>${nph}</span></span>` : '';
  const rec = t.recur
    ? `<span class="t-rec" title="Opakuje se ${esc(recurText(t.recur.every, t.recur.unit))}" aria-label="Opakovaný úkol">${ICON.repeat}</span>` : '';
  const doBtn = done ? '' : `<button type="button" class="t-dobtn${t.in_progress ? ' on' : ''}" data-act="doing" aria-pressed="${!!t.in_progress}" title="${t.in_progress ? 'Páchání dobra probíhá (klikni pro zrušení)' : 'Označit: páchání dobra probíhá'}" aria-label="Páchání dobra probíhá">${ICON.doing}</button>`;
  // Kolo 10: „čeká na někoho“ a akce, ke které úkol patří (štítek akce vidí jen vedoucí a superadmin)
  const wait = !done ? waitChipHtml(t) : '';
  const ev = t.event_id && !isRestricted() ? (App.s.events || []).find(e => e.id === t.event_id) : null;
  const evChip = ev ? `<button type="button" class="t-event" data-act="ev-filter" data-ev="${ev.id}" title="Akce: ${esc(ev.name)} (klikni a ukážou se jen úkoly téhle akce)" aria-label="Akce: ${esc(ev.name)}. Ukázat jen úkoly téhle akce"><span aria-hidden="true">🏕️</span><span class="t-event-t">${esc(ev.name)}</span></button>` : '';
  const name = `<div class="t-name" data-act="open"><span class="t-title">${flag}${esc(t.title)}</span>${doing}${wait}${evChip}${subsChip}${photoChip}${rec}${shared}${prak}${comChip}${pinChip}${board ? '' : linksChip}</div>`;

  if (board) {
    return `<div class="${cls}" id="task-${t.id}" data-id="${t.id}" data-drag="task">
      ${handle}
      <div class="top">${check}${name}</div>
      <div class="who-line">${whoHtml(a, helpers)}</div>
      <div class="meta">
        ${dueChip(t)}
        ${linksChip}
        <span class="spacer"></span>
        ${doBtn}${gcalBtn(t)}
      </div>
    </div>`;
  }
  return `<div class="${cls}" id="task-${t.id}" data-id="${t.id}">
    ${handle}${check}
    ${name}
    <div class="t-who">${whoHtml(a, helpers)}</div>
    <div class="t-due">${dueChip(t)}</div>
    <div class="t-act">${doBtn}${gcalBtn(t)}</div>
  </div>`;
}

function sectionHtml(c) {
  const all = tasksIn(c.id, false);
  const vis = tasksIn(c.id, true);
  const open = all.filter(t => !t.completed_at).length;
  const board = App.ui.view === 'board';
  const quick = App.qaCat === c.id
    ? `<input class="qa-input" id="qa-input" placeholder="Název úkolu a Enter…" maxlength="300">`
    : `<button class="qa-btn" data-act="qa">＋ Přidat úkol</button>`;
  const proj = isRestricted();   // s heslem k projektu nebo pro praktikanty: jen úkoly, žádná správa kategorií
  const hint = !vis.length && all.length ? '<div class="empty-cat">Žádný úkol neodpovídá filtru.</div>'
    : !all.length ? (proj ? '<div class="empty-cat">Zatím tu není žádný úkol, který by ti vedoucí zpřístupnili.</div>'
      : '<div class="empty-cat">Tady je zatím ticho. Spácháme nějaké dobrodružství?</div>') : '';
  const unreadN = all.filter(t => t.unread).length;
  const pinN = all.filter(t => t.pinned).length;
  const unreadChip = (unreadN ? `<span class="cat-unread" title="Úkolů s nepřečtenou zmínkou: ${unreadN}">${ICON.at}<span>${unreadN}</span></span>` : '')
    + (pinN ? `<span class="cat-unread cat-pin" title="Úkolů s připnutou zmínkou k vyřešení: ${pinN}">${ICON.pin}<span>${pinN}</span></span>` : '');
  const key = c.has_password && !proj
    ? `<span class="cat-key" title="${c.project_mode === 'all' ? 'Heslo k projektu vidí všechny úkoly kategorie' : 'Kategorie má heslo k projektu (vidí jen označené úkoly)'}">${ICON.key}</span>` : '';
  const prakAll = !proj && App.s.praktikant_on && c.praktikant_mode === 'all'
    ? `<span class="cat-key cat-prak" title="Praktikanti vidí celou kategorii" aria-label="Praktikanti vidí celou kategorii">${ICON.intern}</span>` : '';
  const hideBtn = `<button class="icon-btn" data-act="cat-hide" title="${c.hidden ? 'Zase zobrazit kategorii' : 'Skrýt kategorii'}" aria-label="${c.hidden ? 'Zase zobrazit kategorii' : 'Skrýt kategorii'}">${c.hidden ? ICON.eye : ICON.eyeOff}</button>`;
  return `<section class="section${c.collapsed ? ' collapsed' : ''}${c.hidden ? ' is-hidden' : ''}${c.solved ? ' is-solved' : ''}" data-cat="${c.id}" style="--cat:${esc(c.color)};--cat-ink:${inkOn(c.color)}">
    <div class="section-head">
      ${proj ? '' : '<span class="cat-handle" data-drag="cat" title="Přesunout kategorii">⋮⋮</span>'}
      <button class="chev" data-act="collapse" aria-label="Sbalit / rozbalit">▼</button>
      <h2 class="cat-name"${proj ? '' : ' data-act="cat-edit" title="Upravit kategorii"'}>${esc(c.name)}</h2>
      ${c.hidden ? '<span class="cat-badge">skrytá</span>' : ''}${c.solved ? '<span class="cat-badge solved">vyřešená</span>' : ''}${key}${prakAll}${unreadChip}
      <span class="count" title="Nedokončených úkolů">${open}</span>
      <span class="spacer"></span>
      ${hideBtn}
      ${proj ? '' : `<button class="icon-btn" data-act="cat-edit" title="Upravit kategorii" aria-label="Upravit kategorii">⋯</button>`}
    </div>
    ${c.collapsed ? '' : `<div class="tasks" data-tasks="${c.id}">${vis.map(taskHtml).join('')}${hint}</div>
    ${proj || c.solved ? '' : `<div class="quick-add">${quick}</div>`}`}
  </section>`;
}

/** „Moje zmínky“ na úvodní stránce: připnuté k vyřešení nahoře, pod nimi nepřečtené. Má je vedoucí (a superadmin, který si zvolil, kdo je). */
const MEN_HINT_KEY = 'uk-men-hint';
function mentionsHtml() {
  if (isRestricted()) return '';
  const ms = App.s.mentions;
  if (ms === null || ms === undefined) {   // superadmin, který si ještě nezvolil, kdo je: jednou ho na to upozorníme
    let hid = false;
    try { hid = localStorage.getItem(MEN_HINT_KEY) === '1'; } catch (e) { /* ignoruj */ }
    if (!isSuper() || hid || !(App.s.people || []).some(p => p.category_id == null)) return '';
    return `<div class="men-hint" role="note">${ICON.at}<span>Chceš vidět svoje zmínky (@) u úkolů? Vyber v <button type="button" class="linkish" data-act="men-setup">Uživatelé → Superadmin</button>, kdo jsi v seznamu lidí.</span>
      <button type="button" class="men-hint-x" data-act="men-hint-x" aria-label="Nezobrazovat">✕</button></div>`;
  }
  if (!ms.length) return '';
  const pinned = ms.filter(m => m.pinned), fresh = ms.filter(m => !m.pinned);
  const fold = !!App.ui.menFold;
  const item = m => `<li class="men${m.pinned ? ' pinned' : ''}${m.read ? ' read' : ' unread'}" data-cid="${m.comment_id}" data-tid="${m.task_id}">
      <button type="button" class="men-main" data-act="men-open" title="Otevřít úkol a komentáře">
        <span class="men-task">${esc(m.task_title)}${m.task_done ? ' <span class="men-done">(vyřešený)</span>' : ''}</span>
        <span class="men-meta">${esc(m.author)} · ${esc(fmtDateTime(m.created_at))}</span>
        <span class="men-text">${esc(m.text)}</span>
      </button>
      <span class="men-acts">
        <button type="button" class="men-btn" data-act="men-read" aria-pressed="${!m.read}" title="${m.read ? 'Vrátit mezi nepřečtené' : 'Označit jako přečtené (zmizí odsud, pokud není připnutá)'}">${m.read ? '○ Nepřečteno' : '✓ Přečteno'}</button>
        <button type="button" class="men-btn men-pin${m.pinned ? ' on' : ''}" data-act="men-pin" aria-pressed="${m.pinned}" title="${m.pinned ? 'Odepnout' : 'Připnout nahoru jako úkol k vyřešení'}">${ICON.pin}<span>${m.pinned ? 'Odepnout' : 'Připnout'}</span></button>
      </span>
    </li>`;
  const grp = (label, list, cls) => list.length ? `<li class="men-grp ${cls}" role="presentation">${label} <span class="men-n">${list.length}</span></li>${list.map(item).join('')}` : '';
  return `<section class="mentions${fold ? ' folded' : ''}" aria-label="Moje zmínky">
    <div class="men-head"><span class="men-ico" aria-hidden="true">${ICON.at}</span><h2>Moje zmínky</h2><span class="men-n">${ms.length}</span>
      <button type="button" class="men-fold" data-act="men-fold" aria-expanded="${!fold}" aria-label="${fold ? 'Rozbalit' : 'Sbalit'} moje zmínky">${fold ? '▶' : '▼'}</button></div>
    ${fold ? '' : `<ul class="men-list">${grp('K vyřešení', pinned, 'g-pin')}${grp('Nepřečtené', fresh, 'g-new')}</ul>`}
  </section>`;
}

/**
 * „Moje úkoly“: přehled mých nehotových úkolů (hlavní pachatel i spolupachatel) podle naléhavosti.
 * Má ho vedoucí a superadmin, který si zvolil, kdo je. Zobrazí se nejvýš 12 úkolů, zbytek je v „Jen moje“ (filtr nahoře).
 */
const MY_MAX = 15;

/** Štítky stavu úkolu v designu Titia (uhlík, písmo Titio verzálkami): „páchání dobra probíhá“ a „čeká se na …“. Stejné na kartě i v „Moje úkoly“. */
function doingChipHtml() {
  return `<span class="t-doing" title="Páchání dobra probíhá" aria-label="Páchání dobra probíhá"><i class="dot" aria-hidden="true"></i><span>páchání dobra probíhá</span></span>`;
}
function waitChipHtml(t) {
  const txt = (t.waiting_for || '').trim();
  if (!txt) return '';
  const tt = `Čeká se na: ${txt}${t.waiting_until ? ' (připomene se ' + fmtDateTime(t.waiting_until) + ')' : ''}`;
  return `<span class="t-wait" title="${esc(tt)}" aria-label="${esc(tt)}"><span class="t-wait-k" aria-hidden="true">čeká se na</span><span class="t-wait-t">${esc(txt)}</span></span>`;
}

function myTasksHtml() {
  if (isRestricted()) return '';
  const pid = me().person_id ? Number(me().person_id) : 0;
  if (!pid) return '';
  const mine = App.s.tasks.filter(t => !t.completed_at && (t.assignee_id === pid || t.helpers.includes(pid)) && !((cat(t.category_id) || {}).solved));
  if (!mine.length) return '';
  const today = App.s.today;
  mine.sort((a, b) => (a.due_date || '9999-99-99').localeCompare(b.due_date || '9999-99-99') || (b.red_flag - a.red_flag) || a.position - b.position || a.id - b.id);
  const fold = !!App.ui.myFold;
  const groups = [
    ['Po smrtolajně', 'g-late', t => t.due_date && t.due_date < today],
    ['Dnes a do týdne', 'g-soon', t => t.due_date && t.due_date >= today && t.due_date <= addDays(today, 7)],
    ['Později', 'g-later', t => t.due_date && t.due_date > addDays(today, 7)],
    ['Bez smrtolajny', 'g-none', t => !t.due_date],
  ];
  let left = MY_MAX;
  const item = t => {
    const c = cat(t.category_id);
    const ns = (t.subs || []).length, nsd = (t.subs || []).filter(x => x.done).length;
    // Značka „vidí i praktikanti“: úkol je označený, nebo praktikanti vidí celou kategorii (tady nadpis kategorie není, proto značka u úkolu v obou případech)
    const prakAllCat = !!c && c.praktikant_mode === 'all';
    const prakMy = App.s.praktikant_on && (t.praktikant_shared || prakAllCat)
      ? `<span class="t-shared t-prak" title="${prakAllCat ? 'Vidí i praktikanti (celou kategorii)' : 'Vidí i praktikanti'}" aria-label="Viditelný pro praktikanty">${ICON.intern}</span>` : '';
    const state = prakMy + (t.in_progress ? doingChipHtml() : '') + waitChipHtml(t);
    return `<li class="my${t.red_flag ? ' red' : ''}" data-tid="${t.id}">
      <button type="button" class="check" data-act="my-done" title="Označit jako hotové" aria-label="Hotovo: ${esc(t.title)}">✓</button>
      <button type="button" class="my-main" data-act="my-open" title="Otevřít úkol: ${esc(t.title)}">
        <span class="my-title">${t.red_flag ? `<span class="t-flag" aria-label="Red flag">${ICON.flag}</span>` : ''}<span class="my-tt">${esc(t.title)}</span></span>
        <span class="my-cat" style="--cat:${c ? esc(c.color) : 'transparent'}">${c ? `<i aria-hidden="true"></i><span>${esc(c.name)}</span>` : ''}</span>
        <span class="my-due">${dueChip(t)}</span>
        <span class="my-st">${state}</span>
      </button>
    </li>`;
  };
  let body = '';
  for (const [label, cls, test] of groups) {
    const list = mine.filter(test);
    if (!list.length || left <= 0) continue;
    const show = list.slice(0, left);
    left -= show.length;
    body += `<li class="my-grp ${cls}" role="presentation">${label} <span class="men-n">${list.length}</span></li>${show.map(item).join('')}`;
  }
  const more = mine.length - (MY_MAX - left);
  if (more > 0) body += `<li class="my-more"><button type="button" class="linkish" data-act="my-all">Ukázat všech ${mine.length} v seznamu (filtr „Moje úkoly“)</button></li>`;
  const thead = `<li class="my-th" aria-hidden="true"><span class="my-th-t">Úkol</span><span>Kategorie</span><span>Smrtolajna</span><span>Stav</span></li>`;
  return `<section class="mytasks${fold ? ' folded' : ''}" aria-label="Moje úkoly">
    <div class="men-head"><span class="men-ico" aria-hidden="true">${ICON.me}</span><h2>Moje úkoly</h2><span class="men-n">${mine.length}</span>
      <button type="button" class="men-fold" data-act="my-fold" aria-expanded="${!fold}" aria-label="${fold ? 'Rozbalit' : 'Sbalit'} moje úkoly">${fold ? '▶' : '▼'}</button></div>
    ${fold ? '' : `<ul class="men-list my-list">${thead}${body}</ul>`}
  </section>`;
}

function render() {
  if (!App.s || App.dragging) return;
  if (typeof closeLinkPop === 'function') closeLinkPop();
  renderFilters();
  const main = $('#main');
  const board = App.ui.view === 'board';
  const scroll = { x: main.scrollLeft, y: main.scrollTop };

  let html = '';
  if (!board) {
    html += `<div class="list-head"><div></div><div></div><div>Název úkolu</div><div class="lh-who"><span>Hlavní pachatel</span><span>Spolupachatelé</span></div><div>Smrtolajna</div><div></div></div>`;
  }
  const lo = $('#btn-logout');
  if (lo) lo.title = isLeader() ? 'Odhlásit (přihlášen:a jako vedoucí ' + me().name + ')' : isPraktikant() && me().name !== 'Praktikant' ? 'Odhlásit (přihlášen:a jako ' + me().name + ')' : '';
  document.body.classList.toggle('role-project', isProject());
  document.body.classList.toggle('role-praktikant', isPraktikant());
  const shown = App.s.categories.filter(c => (!c.hidden || App.ui.showHidden) && (!c.solved || App.ui.showSolved));
  let banner = '';
  if (isProject() && App.s.categories[0]) {
    banner = `<div class="proj-banner" role="note">${ICON.key}<span>Přihlášen:a heslem k projektu <strong>${esc(App.s.categories[0].name)}</strong>. Vidíš jen úkoly, které ti vedoucí zpřístupnili.</span></div>`;
  } else if (isPraktikant()) {
    banner = `<div class="proj-banner prak" role="note">${ICON.intern}<span>Přihlášen:a jako <strong>praktikant</strong>. Vidíš jen to, co ti vedoucí zpřístupnili. Úkoly můžeš odklikávat a upravovat, řešitele ani kategorie ne.</span></div>`;
  }
  // Zúžení na jednu akci: nahoře pruh akce, zmínky a „Moje úkoly“ se schovají a ukážou se jen kategorie, ve kterých akce nějaké úkoly má
  const ev = evView();
  const shownCats = shown;
  const inEv = ev ? shown.filter(c => App.s.tasks.some(t => t.category_id === c.id && t.event_id === ev.id)) : shown;
  html = ev ? banner + eventEnvHtml(ev, shownCats) + html : banner + mentionsHtml() + myTasksHtml() + html;
  html += `<div class="sections${board ? ' board' : ''}" id="sections">${inEv.map(sectionHtml).join('')}</div>`;
  if (ev && !inEv.length) html += `<div class="empty-note">${App.s.tasks.some(t => t.event_id === ev.id) ? 'Úkoly téhle akce jsou ve skrytých nebo vyřešených kategoriích.' : 'Tahle akce zatím nemá žádné úkoly. Přidej je tlačítkem „＋ Úkol do akce“ nebo v detailu akce (balíček úkolů, „Přidat úkoly“).'}</div>`;
  if (!App.s.categories.length) html = banner + mentionsHtml() + (isPraktikant()
    ? '<div class="empty-note">Zatím ti vedoucí nezpřístupnili žádný úkol.</div>'
    : isProject() && App.s.project_solved ? '<div class="empty-note">Tenhle projekt je označený jako vyřešený, už tu není co dělat.</div>'
    : '<div class="empty-note">Zatím žádné kategorie.</div>');
  else if (!shown.length) html = (ev ? banner + eventEnvHtml(ev, shownCats) : banner + mentionsHtml() + myTasksHtml()) + '<div class="empty-note">Všechny kategorie jsou skryté nebo vyřešené. Zaškrtni nahoře „Skryté kategorie“ nebo „Vyřešené kategorie“, aby se ukázaly.</div>';
  // Patička: celkem splněných úkolů (každý úkol se počítá jednou, smazání hotových úkolů počet nesníží;
  // právě odkliknuté úkoly, které server ještě nezapočítal, se přičtou hned) a odkazy na statistiky a zvuk oslav.
  const nd = (App.s.done_total || 0) + App.s.tasks.filter(t => t.completed_at && !t.counted).length;
  const mute = soundMuted();   // zvuk je vypnutý, dokud ho člověk sám nezapne (ukládá se k účtu)
  const admin = !isRestricted();
  const tr = App.s.trash ? App.s.trash.categories + App.s.trash.tasks : 0;
  const sndTitle = mute ? 'Zvuk oslav: vypnutý (klikni pro zapnutí)' : 'Zvuk oslav: zapnutý (klikni pro vypnutí)';
  html += `<footer class="foot">
    ${nd && admin ? `<div class="napachali">Co jsme všechno napáchali: <strong>${nd}</strong> ${nd === 1 ? 'hotový úkol' : nd <= 4 ? 'hotové úkoly' : 'hotových úkolů'}</div>` : ''}
    <div class="foot-links">
      ${admin ? `<button type="button" class="btn sm foot-btn" data-act="stats" title="Podrobné statistiky: kdo, kdy a kolik úkolů splnil">${ICON.stats}<span>Statistiky</span></button>
      <button type="button" class="btn sm foot-btn" data-act="tpl" title="Šablony úkolů: hotové vzory s podúkoly, odkazy a opakováním">${ICON.tpl}<span>Šablony</span></button>
      <button type="button" class="btn sm foot-btn" data-act="cal" title="Odběr kalendáře: moje smrtolajny a všechny red flag">${ICON.cal}<span>Kalendář</span></button>
      <button type="button" class="btn sm foot-btn" data-act="akce" title="Akce a roční přehled: tábory a víkendovky s balíčky úkolů podle data akce">${ICON.event}<span>Akce</span></button>
      <button type="button" class="btn sm foot-btn" data-act="zapis" title="Zápis ze schůzky: vlož text a udělá se z něj seznam úkolů">${ICON.minutes}<span>Zápis</span></button>
      <button type="button" class="btn sm foot-btn" data-act="predani" title="Předání agendy: vybrané úkoly nebo všechny jednomu člověku">${ICON.handover}<span>Předání</span></button>
      <button type="button" class="btn sm foot-btn" data-act="trash" title="Smazané kategorie a úkoly (jdou obnovit)">${ICON.trash}<span>Smazané</span>${tr ? `<span class="foot-n">${tr}</span>` : ''}</button>` : ''}
      ${isSuper() ? `<button type="button" class="btn sm foot-btn" data-act="discord" title="Discord: tlačítka Hotovo, záloha do kanálu, týdenní přehledy">${ICON.discord}<span>Discord</span></button>
      <button type="button" class="btn sm foot-btn" data-act="users" title="Vedoucí s vlastními hesly, jejich pozdravy a osobní účty praktikantů">${ICON.users}<span>Uživatelé</span></button>
      <button type="button" class="btn sm foot-btn" data-act="access" title="Hesla a role: praktikanti, hesla k projektům">${ICON.key}<span>Přístupy</span></button>
      <button type="button" class="btn sm foot-btn" data-act="wipe" title="Promazat statistiky nebo úkoly (vyžaduje hlavní heslo)">${ICON.reset}<span>Promazat data</span></button>` : ''}
      <button type="button" class="btn sm foot-btn" data-act="app" title="Nainstalovat úkolníček na telefon nebo počítač jako aplikaci">${ICON.phone}<span>Aplikace</span></button>
    </div>
    ${admin ? `<div class="foot-tiny">
      <button type="button" class="snd" data-act="sound" aria-pressed="${!mute}" aria-label="Zvuk oslav" title="${sndTitle}">${mute ? ICON.soundOff : ICON.soundOn}</button>
      <button type="button" class="egg" data-act="nirvana" aria-label="nirvána" title="nirvána">${ICON.moon}</button>
    </div>` : ''}
  </footer>`;
  main.innerHTML = html;
  try {   // počet nepřečtených zmínek v záložce prohlížeče
    if (!App.baseTitle) App.baseTitle = document.title.replace(/^\(\d+\) /, '');
    const nun = (App.s.mentions || []).filter(m => !m.read).length;
    document.title = (nun ? '(' + nun + ') ' : '') + App.baseTitle;
  } catch (e) { /* ignoruj */ }
  main.scrollLeft = scroll.x;
  main.scrollTop = scroll.y;

  if (App.qaCat) {
    const inp = $('#qa-input');
    if (inp) inp.focus();
  }
  if (App.openId) syncPanel();
}
