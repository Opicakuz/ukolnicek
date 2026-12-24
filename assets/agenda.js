/* Úkolníček – zápis ze schůzky (hromadné zadání úkolů), předání agendy a stav Discordu.
 * Soubor se dotahuje sám, až když je potřeba (patička). Zápis a předání smí jen vedoucí a superadmin, stav Discordu jen superadmin. */
'use strict';

const Agenda = (() => {
  const cz = (n, one, few, many) => n + ' ' + (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  const BULK_MAX = 60;

  /* ===================== ROZBOR ZÁPISU ===================== */
  /** Bez diakritiky a malými písmeny; délka i pořadí znaků zůstávají, takže se podle ní dá vystřihovat z původního textu. */
  const fold = s => Array.from(String(s)).map(ch => ch.normalize('NFD').replace(/[̀-ͯ]/g, '')).join('').toLowerCase();
  const escRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pad = n => String(n).padStart(2, '0');
  const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
  const validYmd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d; };
  const plusDays = (base, n) => { const [y, m, d] = base.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };

  const MONTH_G = { ledna: 1, unora: 2, brezna: 3, dubna: 4, kvetna: 5, cervna: 6, cervence: 7, srpna: 8, zari: 9, rijna: 10, listopadu: 11, prosince: 12 };
  const WEEKDAY = [[/^(?:nedel[eiy]|nedeli)$/, 0], [/^(?:pondeli|pondelku)$/, 1], [/^(?:utery|uterku)$/, 2], [/^(?:streda|stredu|stredy|stredy)$/, 3],
    [/^(?:ctvrtek|ctvrtku)$/, 4], [/^(?:patek|patku)$/, 5], [/^(?:sobota|sobotu|soboty)$/, 6]];
  const PRE = '(?:(?:nejpozdeji|nejdele|termin|deadline|smrtolajna)\\s*:?\\s*)?(?:(?:do|na|k|v|ve)\\s+)?(?:(?:pristi|pristiho|tento|tohoto)\\s+)?';

  /** Najde v řádku datum (ISO, 15. 3. [2027], 15. března, dnes/zítra/pozítří, za týden, za 3 dny, v pátek…). Vrací { date, from, to } nebo null. */
  function findDate(line, today) {
    const lc = fold(line);
    const ty = +today.slice(0, 4);
    const [cy, cm, cd] = today.split('-').map(Number);
    const future = (m, d) => { let y = ty; if (iso(y, m, d) < today) y++; return validYmd(y, m, d) ? iso(y, m, d) : null; };
    const tries = [
      [new RegExp('(?<![a-z0-9])' + PRE + '(\\d{4})-(\\d{1,2})-(\\d{1,2})(?![0-9])', 'g'), m => validYmd(+m[1], +m[2], +m[3]) ? iso(+m[1], +m[2], +m[3]) : null],
      [new RegExp('(?<![a-z0-9])' + PRE + '(\\d{1,2})\\s*\\.\\s*(' + Object.keys(MONTH_G).join('|') + ')(?:\\s+(\\d{4}))?(?![a-z0-9])', 'g'),
        m => m[3] ? (validYmd(+m[3], MONTH_G[m[2]], +m[1]) ? iso(+m[3], MONTH_G[m[2]], +m[1]) : null) : future(MONTH_G[m[2]], +m[1])],
      [new RegExp('(?<![a-z0-9.])' + PRE + '(\\d{1,2})\\s*\\.\\s*(\\d{1,2})\\s*\\.(?:\\s*(\\d{4}))?(?![0-9])', 'g'),
        m => { const d = +m[1], mo = +m[2]; if (d < 1 || d > 31 || mo < 1 || mo > 12) return null; return m[3] ? (validYmd(+m[3], mo, d) ? iso(+m[3], mo, d) : null) : future(mo, d); }],
      [new RegExp('(?<![a-z0-9])' + PRE + '(dnes|dneska|zitra|pozitri)(?![a-z0-9])', 'g'), m => plusDays(today, m[1].startsWith('dnes') ? 0 : m[1] === 'zitra' ? 1 : 2)],
      [new RegExp('(?<![a-z0-9])za\\s+(\\d{1,3})\\s+(dn[iuy]|den|tydn[ey]?|tydnu|mesic[eu]?|mesicu)(?![a-z0-9])', 'g'),
        m => { const n = +m[1]; return n < 1 ? null : /^dn|^den/.test(m[2]) ? plusDays(today, n) : /^tyd/.test(m[2]) ? plusDays(today, n * 7) : plusDays(today, n * 30); }],
      [new RegExp('(?<![a-z0-9])(?:za|pristi|pristiho|do pristiho)\\s+(tyden|tydne)(?![a-z0-9])', 'g'), () => plusDays(today, 7)],
      [new RegExp('(?<![a-z0-9])' + PRE + '(nedel[eiy]|pondeli|pondelku|utery|uterku|streda|stredu|stredy|ctvrtek|ctvrtku|patek|patku|sobota|sobotu|soboty)(?![a-z0-9])', 'g'),
        m => { const hit = WEEKDAY.find(w => w[0].test(m[1])); if (!hit) return null; const dow = new Date(Date.UTC(cy, cm - 1, cd)).getUTCDay(); let n = (hit[1] - dow + 7) % 7; if (n === 0) n = 7; return plusDays(today, n); }],
    ];
    for (const [re, conv] of tries) {
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(lc))) {
        const date = conv(m);
        if (date) return { date, from: m.index, to: m.index + m[0].length };
        if (m[0].length === 0) re.lastIndex++;
      }
    }
    return null;
  }

  /* ----- jména ----- */
  /** Pasuje slovo z textu (bez diakritiky) na jméno nebo jeho pád? „Honzu“, „Honzovi“, „Opičákovi“… */
  function wordMatches(token, nameWord) {
    if (!token || !nameWord) return false;
    if (token === nameWord) return true;
    const stem = /[aeiouy]$/.test(nameWord) && nameWord.length >= 3 ? nameWord.slice(0, -1) : nameWord;
    return new RegExp('^' + escRe(stem) + '(?:a|u|ovi|em|ou|e|i|o|y|ove|um)$').test(token);
  }
  /** Úsek textu („Honza, Káča“) → ids lidí, nebo null, když se nepodaří poznat všechny. */
  function resolveNames(seg, people) {
    const parts = String(seg).replace(/^@/, '').split(/\s*(?:,|\/|&|\+|;|\sa\s|\si\s)\s*/).map(s => s.replace(/^@/, '').trim()).filter(Boolean);
    if (!parts.length || parts.length > 5) return null;
    const out = [];
    for (const part of parts) {
      const words = fold(part).split(/\s+/);
      if (words.length > 3) return null;
      const hits = people.filter(p => {
        const nw = fold(p.name).split(/\s+/);
        if (words.length === 1) return wordMatches(words[0], nw[0]) || (nw.length > 1 && wordMatches(words[0], nw[nw.length - 1]));
        return words.length === nw.length && words.every((w, i) => wordMatches(w, nw[i]));
      });
      if (hits.length !== 1) return null;
      if (!out.includes(hits[0].id)) out.push(hits[0].id);
    }
    return out;
  }

  /** Najde v řádku (bez odrážky) pachatele: „Honza: …“, „Honza – …“, „… (Honza)“, „… – Honza“, „… @Honza“, „… pro Honzu“. Vrací { ids, text } nebo null. */
  function findPeople(text, people) {
    let m = text.match(/^@?([^:–—]{1,60}?)\s*(?::|\s[–—-]\s)\s*(.+)$/s);
    if (m) { const ids = resolveNames(m[1], people); if (ids) return { ids, text: m[2] }; }
    m = text.match(/^(.*\S)\s*\(([^()]{1,60})\)\s*[.;]?\s*$/s);
    if (m) { const ids = resolveNames(m[2], people); if (ids) return { ids, text: m[1] }; }
    m = text.match(/^(.*\S)\s+[–—-]\s+([^–—]{1,60}?)\s*[.;]?\s*$/s);
    if (m) { const ids = resolveNames(m[2], people); if (ids) return { ids, text: m[1] }; }
    m = text.match(/^(.*\S)\s*@([^\s@][^@]{0,59}?)\s*$/s);
    if (m) { const ids = resolveNames(m[2], people); if (ids) return { ids, text: m[1] }; }
    const re = /@(\S+(?:\s+\S+)?)/g;
    let at;
    while ((at = re.exec(text))) {
      for (const cand of [at[1], at[1].split(/\s+/)[0]]) {
        const ids = resolveNames(cand, people);
        if (ids) return { ids, text: (text.slice(0, at.index) + ' ' + text.slice(at.index + 1 + cand.length)) };
      }
    }
    m = text.match(/^(.*?\S)\s+pro\s+(\S+(?:\s+\S+)?)\b(.*)$/is);
    if (m) {
      for (const cand of [m[2], m[2].split(/\s+/)[0]]) {
        const ids = resolveNames(cand, people);
        if (ids) return { ids, text: m[1] + (m[2].length > cand.length ? ' ' + m[2].slice(cand.length).trim() : '') + m[3] };
      }
    }
    return null;
  }

  const BULLET = /^\s*(?:[-*•–—·▪►>]+|\d{1,3}[.)]|\[[ xX]?\]|☐|☑|✓|✔)\s+/u;
  const tidy = s => String(s).replace(/\(\s*\)/g, ' ').replace(/\s{2,}/g, ' ').replace(/^[\s,;:–—\-.]+|[\s,;:–—\-]+$/g, '').trim();
  const upFirst = s => s ? s.charAt(0).toLocaleUpperCase('cs') + s.slice(1) : s;

  /**
   * Z textu zápisu udělá seznam úkolů: [{ title, assignee_id, helpers, due_date, red_flag, include, raw }].
   * Odrážky se odstraní; poznají se jména lidí, termíny a červený vykřičník / 🚩. Když je v textu aspoň jedna odrážka,
   * berou se výchozí jen řádky s odrážkou (ostatní se ukážou odškrtnuté).
   */
  function parseMinutes(text, people, today) {
    const lines = String(text || '').split(/\r?\n/).map(l => l.replace(/\s+$/, '')).filter(l => l.trim() !== '');
    const bulletMode = lines.some(l => BULLET.test(l));
    const rows = [];
    for (const raw of lines) {
      let s = raw.trim();
      const hadBullet = BULLET.test(raw);
      while (BULLET.test(s)) s = s.replace(BULLET, '');
      if (!s || /:\s*$/.test(s) && !hadBullet) continue;                     // nadpisy typu „Úkoly:“
      let red = false;
      if (/🚩/.test(s)) { red = true; s = s.replace(/🚩/g, ' '); }
      if (/(^|\s)!{1,3}(?=\s|$)/.test(s) || /^!+\s*\S/.test(s) || /\S\s*!+$/.test(s)) { red = true; s = s.replace(/(^|\s)!{1,3}(?=\s|$)/g, ' ').replace(/^!+\s*/, '').replace(/\s*!+$/, ''); }
      if (/\(?\bred ?flag\b\)?/i.test(s)) { red = true; s = s.replace(/\(?\bred ?flag\b\)?/gi, ' '); }
      let ids = [];
      const fp = findPeople(s, people);
      if (fp) { ids = fp.ids; s = fp.text; }
      let due = null;
      const fd = findDate(s, today);
      if (fd) { due = fd.date; s = s.slice(0, fd.from) + ' ' + s.slice(fd.to); }
      if (!ids.length) {                                                       // jméno může stát až za datem: „… do pátku (Honza)“
        const fp2 = findPeople(tidy(s), people);
        if (fp2) { ids = fp2.ids; s = fp2.text; }
      }
      const title = upFirst(tidy(s)).slice(0, 300);
      if (title.length < 2) continue;
      rows.push({ title, assignee_id: ids[0] || null, helpers: ids.slice(1), due_date: due, red_flag: red, include: bulletMode ? hadBullet : true, raw });
    }
    return rows;
  }

  /* ===================== ZÁPIS ZE SCHŮZKY (dialog) ===================== */
  function openMinutes(pre = {}) {
    if (isRestricted()) return;
    const cats = App.s.categories.filter(c => !c.solved);
    if (!cats.length) { toast(App.s.categories.length ? 'Všechny kategorie jsou vyřešené. Jednu vrať mezi nevyřešené, nebo založ novou.' : 'Nejdřív založ kategorii.', true); return; }
    let rows = [];
    openDialog(`<div class="akce agenda mn">
      <h3>Zápis ze schůzky</h3>
      <p class="hint">Vlož text zápisu, třeba seznam s odrážkami. Poznám jména lidí („Honza: objednat autobus“, „… (Káča)“, „@Honza“), termíny („do 15. 3.“, „do pátku“, „za 2 týdny“) a vykřičník nebo 🚩 jako red flag. Před založením si všechno projdeš a upravíš.</p>
      <label class="l" for="mn-text">Text zápisu</label>
      <textarea id="mn-text" rows="8" placeholder="- Honza: objednat autobus na tábor do 15. 3.&#10;- Káča: vyzvednout klíče od klubovny do pátku&#10;- ! Zaplatit zálohu za tábořiště (Opičák)"></textarea>
      <div class="mn-bar"><button type="button" class="btn sm primary" id="mn-parse">Rozebrat text</button><span class="muted" id="mn-count"></span></div>
      <div id="mn-prev" hidden>
        <div class="ev-two"><div><label class="l" for="mn-cat">Kategorie</label><select id="mn-cat">${cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></div>
          <div><label class="l" for="mn-ev">Akce</label>${eventPickerHtml('mn-ev')}</div></div>
        <ul class="mn-list" id="mn-list"></ul>
      </div>
      <p class="hint dlg-err" id="mn-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="mn-cancel">Zrušit</button><button type="button" class="btn primary" id="mn-ok" hidden>Založit úkoly</button></div></div>`);
    if (pre.category_id && cats.some(c => c.id === pre.category_id)) $('#mn-cat').value = String(pre.category_id);
    eventPickerFill('mn-ev', pre.event_id ? String(pre.event_id) : '');
    eventPickerBind('mn-ev');
    const pool = () => peopleFor(null, +$('#mn-cat').value);
    const rowHtml = (r, i) => {
      const pl = pool();
      const miss = r.assignee_id && !pl.some(p => p.id === r.assignee_id);
      const opts = '<option value="">— bez pachatele —</option>' + pl.map(p => `<option value="${p.id}"${p.id === r.assignee_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
      const hn = r.helpers.map(id => (person(id) || {}).name).filter(Boolean);
      return `<li class="mn-r${r.include ? '' : ' off'}" data-i="${i}">
        <label class="mn-in" title="Založit tenhle úkol"><input type="checkbox" class="mn-inc"${r.include ? ' checked' : ''} aria-label="Založit úkol"></label>
        <input type="text" class="mn-title" maxlength="300" value="${esc(r.title)}" aria-label="Název úkolu">
        <select class="mn-who" aria-label="Hlavní pachatel">${opts}</select>
        <input type="date" class="mn-due" value="${esc(r.due_date || '')}" aria-label="Smrtolajna">
        <input type="time" class="mn-tm due-time" value="${esc(r.due_date && r.due_time ? r.due_time : '')}" aria-label="Čas smrtolajny (nepovinný)" title="Čas smrtolajny (nepovinný)"${r.due_date ? '' : ' disabled'}>
        <label class="chk mn-red" title="Red flag: velmi důležitý úkol"><input type="checkbox" class="mn-rf"${r.red_flag ? ' checked' : ''}> 🚩</label>
        ${miss ? `<span class="ev-flag late mn-note">${esc((person(r.assignee_id) || {}).name || '')} se v téhle kategorii nenabízí</span>` : ''}
        ${hn.length ? `<span class="muted mn-note">+ ${esc(hn.join(', '))}</span>` : ''}</li>`;
    };
    const readRows = () => $$('#mn-list .mn-r').map(li => {
      const i = +li.dataset.i, base = rows[i];
      return Object.assign({}, base, { include: $('.mn-inc', li).checked, title: $('.mn-title', li).value.trim(), assignee_id: +$('.mn-who', li).value || null, due_date: $('.mn-due', li).value || null, due_time: $('.mn-due', li).value && $('.mn-tm', li).value ? $('.mn-tm', li).value : null, red_flag: $('.mn-rf', li).checked });
    });
    const count = () => {
      const n = $$('#mn-list .mn-inc').filter(c => c.checked).length;
      $('#mn-count').textContent = rows.length ? `Rozpoznáno ${cz(rows.length, 'řádek', 'řádky', 'řádků')}, založí se ${cz(n, 'úkol', 'úkoly', 'úkolů')}.` : '';
      $('#mn-ok').disabled = n === 0;
      $('#mn-ok').textContent = n ? `Založit ${cz(n, 'úkol', 'úkoly', 'úkolů')}` : 'Založit úkoly';
    };
    const draw = () => { $('#mn-list').innerHTML = rows.map(rowHtml).join(''); count(); };
    $('#mn-parse').onclick = () => {
      const txt = $('#mn-text').value;
      if (!txt.trim()) { $('#mn-err').textContent = 'Vlož nejdřív text zápisu.'; return; }
      $('#mn-err').textContent = '';
      rows = parseMinutes(txt, App.s.people, App.s.today);
      if (!rows.length) { $('#mn-err').textContent = 'V textu jsem nenašel žádný úkol.'; $('#mn-prev').hidden = true; $('#mn-ok').hidden = true; return; }
      $('#mn-prev').hidden = false; $('#mn-ok').hidden = false;
      draw();
    };
    $('#mn-cat').onchange = () => { rows = readRows(); draw(); };
    $('#mn-list').onchange = e => {
      const li = e.target.closest('.mn-r'); if (!li) return;
      li.classList.toggle('off', !$('.mn-inc', li).checked);
      const tm = $('.mn-tm', li); tm.disabled = !$('.mn-due', li).value; if (tm.disabled) tm.value = '';   // čas patří k datu
      count();
    };
    $('#mn-cancel').onclick = closeDialog;
    $('#mn-ok').onclick = async () => {
      const err = $('#mn-err');
      const items = readRows().filter(r => r.include);
      if (!items.length) { err.textContent = 'Zaškrtni aspoň jeden úkol.'; return; }
      if (items.some(r => !r.title)) { err.textContent = 'Každý úkol potřebuje název.'; return; }
      if (items.length > BULK_MAX) { err.textContent = `Najednou jde založit nejvýš ${BULK_MAX} úkolů.`; return; }
      const pick = eventPickerRead('mn-ev');
      if (pick.error) { err.textContent = pick.error; const f = $('#' + pick.focus); if (f) f.focus(); return; }
      err.textContent = '';
      const b = $('#mn-ok'); b.disabled = true;
      let eventId = pick.id || 0;
      if (pick.create) {
        eventId = await eventPickerCreate(pick, +$('#mn-cat').value);   // nová akce se založí těsně před úkoly
        if (!eventId) { b.disabled = false; return; }
      }
      const res = await act('tasks_bulk', { category_id: +$('#mn-cat').value, event_id: eventId,
        items: items.map(r => ({ title: r.title, assignee_id: r.assignee_id, helpers: r.helpers, due_date: r.due_date, due_time: r.due_date ? r.due_time : null, red_flag: r.red_flag })) });
      b.disabled = false;
      if (res) { await loadState(); render(); closeDialog(); toast(`Založeno ${cz(res.ids.length, 'úkol', 'úkoly', 'úkolů')}.`); }
    };
    $('#mn-text').focus();
  }

  /* ===================== PŘEDÁNÍ AGENDY ===================== */
  function openHandover() {
    if (isRestricted()) return;
    const mine = pid => App.s.tasks.filter(t => !t.completed_at && (t.assignee_id === pid || t.helpers.includes(pid)));
    const owners = App.s.people.map(p => ({ p, n: mine(p.id).length })).filter(x => x.n > 0);
    const myPid = Number(me().person_id) || 0;
    if (!owners.length) { toast('Nikdo teď nemá žádné nehotové úkoly, není co předávat.'); return; }
    const start = owners.some(x => x.p.id === myPid) ? myPid : owners[0].p.id;
    openDialog(`<div class="akce agenda ho">
      <h3>Předání agendy</h3>
      <p class="hint">Vyber člověka, kterému se úkoly berou, a komu je předáš: všechny najednou jednomu člověku, nebo každý úkol zvlášť. Kdo byl hlavní pachatel, přestane jím být a převezme to příjemce. Spolupachatel se vymění za příjemce. Příjemce dostane soukromou zprávu a do kanálu se napíše souhrn.</p>
      <label class="l" for="ho-from">Komu se úkoly berou</label>
      <select id="ho-from">${owners.map(x => `<option value="${x.p.id}"${x.p.id === start ? ' selected' : ''}>${esc(x.p.name)} (${cz(x.n, 'úkol', 'úkoly', 'úkolů')})</option>`).join('')}</select>
      <div class="ho-all"><label class="l" for="ho-all">Všechno předat jednomu člověku</label>
        <div class="ho-all-row"><select id="ho-all"></select><button type="button" class="btn sm primary" id="ho-apply">Předat všechno jemu</button><button type="button" class="btn sm" id="ho-clear">Zrušit výběr</button></div>
        <p class="hint" id="ho-all-hint"></p></div>
      <ul class="ho-list" id="ho-list"></ul>
      <p class="hint dlg-err" id="ho-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="ho-cancel">Zrušit</button><button type="button" class="btn primary" id="ho-ok" disabled>Předat</button></div></div>`);
    const from = () => +$('#ho-from').value;
    const targets = t => peopleFor(t).filter(p => p.id !== from());
    const drawAll = () => {
      $('#ho-all').innerHTML = '<option value="">— vyber člověka —</option>' + App.s.people.filter(p => p.id !== from()).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    };
    const drawList = () => {
      const f = from();
      const ts = mine(f).sort((a, b) => (App.s.categories.findIndex(c => c.id === a.category_id) - App.s.categories.findIndex(c => c.id === b.category_id)) || (a.due_date || '9999').localeCompare(b.due_date || '9999') || a.id - b.id);
      $('#ho-list').innerHTML = ts.map(t => {
        const c = cat(t.category_id), main = t.assignee_id === f;
        return `<li class="ho-r" data-tid="${t.id}"><div class="ho-t"><span class="ho-title">${t.red_flag ? '🚩 ' : ''}${esc(t.title)}</span>
          <span class="ho-m">${c ? `<span class="my-cat" style="--cat:${esc(c.color)}"><i aria-hidden="true"></i>${esc(c.name)}</span>` : ''}${dueChip(t)}<span class="muted">${main ? 'hlavní pachatel' : 'spolupachatel'}</span></span></div>
          <select class="ho-to" aria-label="Komu předat: ${esc(t.title)}"><option value="">— nepředávat —</option>${targets(t).map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></li>`;
      }).join('');
      count();
    };
    const count = () => {
      const n = $$('#ho-list .ho-to').filter(s => s.value).length;
      $('#ho-ok').disabled = n === 0;
      $('#ho-ok').textContent = n ? `Předat ${cz(n, 'úkol', 'úkoly', 'úkolů')}` : 'Předat';
    };
    drawAll(); drawList();
    $('#ho-from').onchange = () => { drawAll(); $('#ho-all-hint').textContent = ''; drawList(); };
    $('#ho-list').onchange = count;
    $('#ho-apply').onclick = () => {
      const to = +$('#ho-all').value, hint = $('#ho-all-hint');
      if (!to) { hint.textContent = 'Nejdřív vyber, komu se má všechno předat.'; return; }
      let ok = 0, skipped = [];
      $$('#ho-list .ho-r').forEach(li => {
        const sel = $('.ho-to', li);
        if (Array.from(sel.options).some(o => o.value === String(to))) { sel.value = String(to); ok++; }
        else { sel.value = ''; skipped.push((task(+li.dataset.tid) || {}).title || ''); }
      });
      hint.textContent = skipped.length ? `${cz(ok, 'úkol je vybraný', 'úkoly jsou vybrané', 'úkolů je vybraných')}. ${cz(skipped.length, 'úkol', 'úkoly', 'úkolů')} jde předat jen někomu jinému (${person(to).name} se v jejich kategorii nenabízí): ${skipped.slice(0, 3).join(', ')}${skipped.length > 3 ? '…' : ''}` : `Všech ${cz(ok, 'úkol', 'úkoly', 'úkolů')} je vybraných pro ${person(to).name}.`;
      count();
    };
    $('#ho-clear').onclick = () => { $$('#ho-list .ho-to').forEach(s => { s.value = ''; }); $('#ho-all-hint').textContent = ''; count(); };
    $('#ho-cancel').onclick = closeDialog;
    $('#ho-ok').onclick = async () => {
      const moves = $$('#ho-list .ho-r').map(li => ({ task_id: +li.dataset.tid, to: +$('.ho-to', li).value || 0 })).filter(m => m.to);
      if (!moves.length) return;
      const who = person(from());
      if (!confirm(`Předat ${cz(moves.length, 'úkol', 'úkoly', 'úkolů')} od ${who ? who.name : 'vybraného člověka'}?`)) return;
      $('#ho-ok').disabled = true;
      const res = await act('handover', { from_id: from(), moves });
      if (res) { await loadState(); render(); closeDialog(); toast(`Předáno: ${cz(res.moved, 'úkol', 'úkoly', 'úkolů')}.`); }
      else $('#ho-ok').disabled = false;
    };
  }

  /* ===================== DISCORD (jen superadmin) ===================== */
  async function openDiscord() {
    if (!isSuper()) return;
    let i;
    try { i = await api('discord_info'); } catch (e) { toast(e.message, true); return; }
    const row = (ok, title, body) => `<li class="dc-r ${ok === null ? 'na' : ok ? 'ok' : 'no'}"><span class="dc-i" aria-hidden="true">${ok === null ? '•' : ok ? '✓' : '✗'}</span><div><strong>${title}</strong><p>${body}</p></div></li>`;
    const DAYS = ['', 'v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];
    const btnWhy = !i.buttons_cfg ? 'Vypnutá v config.php (discord_buttons).' : !i.sodium ? 'PHP na serveru nemá rozšíření sodium, bez něj nejde ověřit podpis od Discordu.'
      : !i.public_key_set ? 'V config.php chybí discord_public_key (Discord Developer Portal → General Information → Public Key).'
        : !i.public_key_valid ? 'discord_public_key nemá správný tvar (64 znaků 0–9 a a–f). Zkopíruj ho znovu z Developer Portalu.' : 'Zapnutá. Pod připomínkami a zprávami o úkolech je tlačítko „Hotovo“ a po splnění „Znovu otevřít“.';
    const chan = i.channel_bot ? 'Společný kanál jde přes bota: tlačítka ve zprávách fungují.' : i.channel_webhook ? 'Společný kanál jde jen přes webhook: zprávy chodí, ale tlačítka v nich ne. Do config.php přidej discord_bot_token a discord_channel_id.' : 'Společný kanál není nastavený.';
    const bk = !i.backup_on ? 'Vypnutá v config.php (backup_discord).' : !i.backup_password_set ? 'Chybí heslo: backup_discord_password v config.php (aspoň 8 znaků). Bez něj se záloha na Discord neposílá.'
      : (i.backup_error ? `Poslední pokus selhal (${esc(fmtDateTime(i.backup_error_at))}): ${esc(i.backup_error)}` : i.backup_ok_at ? `Naposledy odeslaná ${esc(fmtDateTime(i.backup_ok_at))}. Posílá se jednou měsíčně.` : 'Zapnutá, zatím se neposlala (první dny příštího měsíce, nebo hned tlačítkem níž).');
    // Deník požadavků od Discordu: bez něj se nepozná, jestli kliknutí na server vůbec dojde (a jak rychle se odpoví).
    const hits = i.hits || [];
    const clicks = hits.filter(h => h.kind !== 'zkouška adresy');
    const lastClick = clicks.find(h => h.kind !== 'podpis');
    const hitLine = h => `${esc(fmtDateTime(h.at))} · ${esc(h.kind)}${h.detail ? ' · ' + esc(h.detail) : ''}${h.kind === 'podpis' ? '' : ' · ' + h.ms + ' ms'}`;
    const hitsTxt = !clicks.length
      ? 'Z Discordu zatím nedošel žádný požadavek. Když tlačítko hlásí „Tato aplikace neodpověděla včas“ a tady je prázdno, požadavek se k discord.php vůbec nedostal (nejčastěji kvůli Cloudflare Access bez výjimky). Zkontroluj to tlačítkem „Zkontrolovat adresu“ níž.'
      : (lastClick ? `Naposledy ${esc(fmtDateTime(lastClick.at))}: ${esc(lastClick.kind)}, server odpověděl za ${lastClick.ms} ms${lastClick.ms >= 2500 ? ' (Discord čeká jen 3000 ms: server je moc pomalý)' : ' (Discord čeká 3000 ms: je to v pořádku)'}.` : 'Přišly jen požadavky s chybným podpisem (někdy je Discord posílá schválně, ale kdyby je posílal u každého kliknutí, nesedí discord_public_key).')
        + `<br><small class="dc-hits">${clicks.slice(0, 5).map(hitLine).join('<br>')}</small>`;
    openDialog(`<div class="akce agenda dc">
      <h3>Discord</h3>
      <ul class="dc-list">
        ${row(i.buttons_on, 'Tlačítka „Hotovo“', esc(btnWhy))}
        ${row(!clicks.length ? null : lastClick ? lastClick.ok && lastClick.ms < 2500 : false, 'Kliknutí z Discordu', hitsTxt)}
        ${row(i.endpoint ? null : false, 'Adresa pro Discord Developer Portal', i.endpoint
          ? `Do pole <em>Interactions Endpoint URL</em> vlož: <span class="dc-url"><input type="text" id="dc-url" readonly value="${esc(i.endpoint)}" aria-label="Adresa discord.php"><button type="button" class="btn sm" id="dc-copy">Kopírovat</button></span><br>Za Cloudflare Access musí mít <code>discord.php</code> výjimku (Bypass), jinak ji Discord nepřijme. Pravost kliknutí ověřuje podpis.`
          : 'Chybí base_url v config.php, bez něj nepoznám adresu.')}
        ${row(i.channel_bot ? true : i.channel_webhook ? null : false, 'Společný kanál', esc(chan))}
        ${row(i.bot, 'Soukromé zprávy', i.bot ? 'Bot je nastavený, soukromé zprávy a tlačítka v nich fungují.' : 'Chybí discord_bot_token v config.php.')}
        ${row(i.backup_on && i.backup_password_set && !i.backup_error ? true : i.backup_on ? false : null, 'Měsíční záloha do kanálu', bk)}
        ${row(i.weekly_on ? true : null, 'Týdenní přehled „co hoří“', i.weekly_on ? `Chodí ${esc(DAYS[i.weekly_day] || '')} od ${i.weekly_hour}:00 těm, kdo si ho zapnuli (teď ${cz(i.weekly_people, 'člověk', 'lidé', 'lidí')}). Zapíná si ho každý sám v seznamu lidí.` : 'Vypnutý v config.php (weekly_digest).')}
      </ul>
      <p class="hint dlg-err" id="dc-err" role="alert"></p>
      <div class="actions dc-actions"><button type="button" class="btn" id="dc-close">Zavřít</button><span class="spacer"></span>
        <button type="button" class="btn" id="dc-check"${i.endpoint ? '' : ' disabled title="Chybí base_url v config.php."'}>Zkontrolovat adresu</button>
        <button type="button" class="btn" id="dc-test"${i.buttons_on && i.channel_bot ? '' : ' disabled title="Potřebuje zapnutá tlačítka a bota ve společném kanálu."'}>Zkouška tlačítek v kanálu</button>
        <button type="button" class="btn primary" id="dc-backup"${i.backup_on && i.backup_password_set ? '' : ' disabled title="Potřebuje zapnutou zálohu a heslo."'}>Poslat zálohu teď</button></div></div>`);
    $('#dc-close').onclick = closeDialog;
    // Výsledek se píše přímo do okna (hláška dole by byla pod ním a hlavně zmizí za pár vteřin); u úspěchu zeleně, u chyby červeně.
    const say = (text, bad) => {
      const el = $('#dc-err');
      el.textContent = text;
      el.classList.toggle('ok', !bad);
      const act_ = $('.dc-actions');   // na telefonu se okno posouvá: ať je vidět zpráva i tlačítka pod ní
      if (act_ && act_.scrollIntoView) act_.scrollIntoView({ block: 'nearest' });
    };
    const copy = $('#dc-copy');
    if (copy) copy.onclick = async () => {
      const inp = $('#dc-url');
      try { await navigator.clipboard.writeText(inp.value); } catch (e) { inp.select(); try { document.execCommand('copy'); } catch (e2) { /* ruční kopie */ } }
      say('Adresa je zkopírovaná.', false);
    };
    // Tlačítko s výsledkem: po dobu čekání je vypnuté a říká, co se děje; chybu serveru (skutečný důvod od Discordu) ukáže celou.
    const run = async (id, action, busy, done) => {
      const b = $(id), label = b.textContent;
      b.disabled = true; b.textContent = busy;
      say('', false);
      let res = null, err = '';
      try { res = await api(action, {}); } catch (e) { err = e.message || 'Něco se nepovedlo.'; }
      if (!document.body.contains(b)) return;   // okno mezitím někdo zavřel
      b.disabled = false; b.textContent = label;
      if (err) { say(err, true); await loadState().catch(() => {}); return; }
      done(res);
    };
    $('#dc-check').onclick = () => run('#dc-check', 'discord_check_endpoint', 'Zkouším…',
      res => say(((res && res.msg) || 'Hotovo.') + (res && res.detail ? '\n\nCo se vrátilo:\n' + res.detail : ''), !(res && res.ok)));
    $('#dc-test').onclick = () => run('#dc-test', 'discord_test_buttons', 'Posílám…',
      res => say((res && res.msg) || 'Zkouška je v kanálu. Klikni na její tlačítko.', false));
    $('#dc-backup').onclick = () => run('#dc-backup', 'discord_backup_now', 'Posílám…',
      res => say((res && res.msg) || (res && res.ok ? 'Záloha je ve frontě.' : 'Záloha se nepovedla.'), !(res && res.ok)));
  }

  return { openMinutes, openHandover, openDiscord, parseMinutes, findDate, resolveNames };
})();
