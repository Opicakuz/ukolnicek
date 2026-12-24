/* Úkolníček – šablony celých kategorií (třeba „Tábor {rok}“)
 * Vzor kategorie s úkoly, jejichž smrtolajny jsou ke konkrétním datům (den + měsíc) nebo za X dní od založení kategorie.
 * Kategorii lze založit ručně („Založit teď“), nebo se zakládá sama každý rok (každých pár měsíců) v den, který si zvolíš.
 * Soubor se dotahuje, až když je potřeba. Šablony mají jen vedoucí a superadmin. */
'use strict';

const Katsab = (() => {
  const cz = (n, one, few, many) => n + ' ' + (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  let cache = null;

  /* Opakování zakládání kategorie (po měsících a letech) a opakování úkolu uvnitř kategorie. */
  const REPEATS = [['1y', 'každý rok', 1, 'year'], ['6m', 'každého půl roku', 6, 'month'], ['3m', 'každé 3 měsíce', 3, 'month'], ['1m', 'každý měsíc', 1, 'month']];
  const ITEM_REC = [['0', 'neopakuje se', 0, ''], ['1w', 'každý týden', 1, 'week'], ['1m', 'každý měsíc', 1, 'month'], ['1y', 'každý rok', 1, 'year']];

  const pad = n => String(n).padStart(2, '0');
  const dim = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

  /** Náhled: nejbližší den a měsíc ('MM-DD') od data $from (dnes včetně), jako na serveru. */
  function nextMd(md, from) {
    const [y] = from.split('-').map(Number), [m, d] = md.split('-').map(Number);
    const mk = yy => `${yy}-${pad(m)}-${pad(Math.min(d, dim(yy, m)))}`;
    const c = mk(y);
    return c >= from ? c : mk(y + 1);
  }

  const itemDue = (it, start) => it.md ? nextMd(it.md, start) : (it.days !== null && it.days !== undefined && it.days !== '' ? addDays(start, +it.days) : null);

  async function list(force = false) {
    if (cache && !force) return cache;
    cache = (await api('cat_templates')).cat_templates || [];
    return cache;
  }

  const atLabel = t => t.repeat_unit === 'year' ? fixedLabel('Y:' + t.repeat_at) : fixedLabel('M:' + t.repeat_at);
  const who = id => { const p = id ? person(id) : null; return p ? p.name : ''; };

  const meta = t => [
    cz(t.items.length, 'úkol', 'úkoly', 'úkolů'),
    t.repeat_unit
      ? '🔁 ' + recurText(t.repeat_every, t.repeat_unit) + ', zakládá se ' + atLabel(t) + (t.next_run ? ' (příště ' + fmtDateTime(t.next_run) + ' jako „' + t.next_name + '“)' : '')
      : 'zakládá se jen ručně',
  ].join(' · ');

  const tabs = `<div class="tpl-tabs" role="tablist"><button type="button" role="tab" aria-selected="false" data-tab="task">Úkoly</button><button type="button" role="tab" class="on" aria-selected="true" data-tab="cat">Celé kategorie</button></div>`;

  /* ===================== SEZNAM ===================== */
  async function open() {
    if (isRestricted()) return;
    try { await list(true); } catch (e) { return toast(e.message, true); }
    draw();
  }

  function draw() {
    const l = cache || [];
    openDialog(`<div class="akce">
      <h3>Šablony</h3>
      ${tabs}
      <p class="hint">Vzor celé kategorie s úkoly, třeba „Tábor {rok}“. Smrtolajny jsou ke konkrétním datům (30. 9.), takže každý rok vyjdou znovu na stejný den. Kategorii založíš ručně, nebo se každý rok (nebo po pár měsících) založí sama. Stejnou šablonu můžeš udělat z hotové kategorie: v jejím nastavení dej „Uložit jako šablonu kategorie“.</p>
      <ul class="tpl-list kt-list">${l.length ? l.map(t => `<li data-kid="${t.id}"><div class="tpl-main"><strong>${esc(t.name)}</strong><span class="tpl-title">Kategorie: ${esc(t.today_name)}</span><span class="tpl-meta">${esc(meta(t))}</span></div>
        <div class="tpl-btns"><button type="button" class="btn sm primary" data-kt="run">Založit teď</button><button type="button" class="btn sm" data-kt="edit">Upravit</button><button type="button" class="btn sm danger" data-kt="del">Smazat</button></div></li>`).join('')
        : '<li class="muted">Zatím tu žádná šablona kategorie není. Vytvoř ji tlačítkem níž, nebo z hotové kategorie přes „Uložit jako šablonu kategorie“ v jejím nastavení.</li>'}</ul>
      <div class="actions"><button type="button" class="btn" id="kt-close">Zavřít</button><button type="button" class="btn primary" id="kt-new">＋ Nová šablona kategorie</button></div></div>`);
    $('#kt-close').onclick = closeDialog;
    $('#kt-new').onclick = () => edit(null);
    $('.tpl-tabs').onclick = e => { const b = e.target.closest('[data-tab]'); if (b && b.dataset.tab === 'task') withFile('plus.js', () => Plus.openTemplates()); };
    $('.kt-list').onclick = async e => {
      const b = e.target.closest('[data-kt]'), li = e.target.closest('li[data-kid]');
      if (!b || !li) return;
      const t = (cache || []).find(x => x.id === +li.dataset.kid);
      if (!t) return;
      if (b.dataset.kt === 'run') return runDialog(t);
      if (b.dataset.kt === 'edit') return edit(t);
      if (!confirm('Smazat šablonu „' + t.name + '“? Už založené kategorie zůstanou, jen se podle šablony nezaloží další.')) return;
      const res = await act('cat_template_delete', { id: t.id });
      if (res) { cache = res.cat_templates; draw(); }
    };
  }

  /* ===================== ZALOŽIT TEĎ ===================== */
  function runDialog(t) {
    const today = App.s.today;
    const rows = t.items.map(it => ({ it, due: itemDue(it, today) })).sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
    openDialog(`<div class="akce">
      <h3>Založit kategorii ze šablony</h3>
      <p class="hint">Šablona „${esc(t.name)}“. Smrtolajny se spočítají od dneška (${esc(fmtDateTime(today))}): úkol ke konkrétnímu datu dostane jeho nejbližší výskyt.</p>
      <label class="l" for="kr-name">Název nové kategorie</label>
      <input type="text" id="kr-name" maxlength="80" value="${esc(t.today_name)}">
      <ul class="kt-prev" aria-label="Náhled úkolů">${rows.length ? rows.map(r => `<li><span class="kt-d">${r.due ? esc(fmtDateTime(r.due)) : 'bez smrtolajny'}</span><span class="kt-t">${r.it.red_flag ? '🚩 ' : ''}${esc(r.it.title)}${who(r.it.main_id) ? ' <em>· ' + esc(who(r.it.main_id)) + '</em>' : ''}</span></li>`).join('') : '<li class="muted">Šablona nemá žádné úkoly (založí se jen prázdná kategorie).</li>'}</ul>
      <p class="hint dlg-err" id="kr-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="kr-back">Zpět</button><button type="button" class="btn primary" id="kr-ok">Založit kategorii</button></div></div>`);
    $('#kr-back').onclick = draw;
    $('#kr-ok').onclick = async () => {
      const b = $('#kr-ok'); b.disabled = true;
      try {
        const res = await api('cat_template_run', { id: t.id, name: $('#kr-name').value.trim() });
        cache = res.cat_templates;
        await loadState(); render();
        closeDialog();
        toast(`Kategorie „${res.name}“ je založená (${cz(res.created, 'úkol', 'úkoly', 'úkolů')}).`);
      } catch (e) { b.disabled = false; $('#kr-err').textContent = e.message; }
    };
    $('#kr-name').focus();
  }

  /* ===================== EDITOR ===================== */
  function recOptions(list, sel) {
    return list.map(p => `<option value="${p[0]}"${p[0] === sel ? ' selected' : ''}>${p[1]}</option>`).join('');
  }

  function itemRow(it) {
    const key = it.recur_every > 0 ? it.recur_every + it.recur_unit[0] : '0';
    const known = ITEM_REC.some(p => p[0] === key);
    const opts = ITEM_REC.concat(known || key === '0' ? [] : [[key, recurText(it.recur_every, it.recur_unit), it.recur_every, it.recur_unit]]);
    const dt = it.md ? 'md' : (it.days !== null && it.days !== undefined && it.days !== '' ? 'days' : 'none');
    const [mm, dd] = it.md ? it.md.split('-').map(Number) : [1, 1];
    const people = App.s.people.filter(p => p.offered || p.id === it.main_id);
    return `<li class="pk-it kt-it" data-dt="${dt}">
      <div class="pk-main"><input type="text" class="kt-title" maxlength="300" placeholder="Název úkolu" value="${esc(it.title)}" aria-label="Název úkolu">
        <span class="pk-ops"><button type="button" class="icon-btn" data-o="up" title="Nahoru" aria-label="Posunout nahoru">↑</button><button type="button" class="icon-btn" data-o="down" title="Dolů" aria-label="Posunout dolů">↓</button><button type="button" class="icon-btn" data-o="del" title="Odebrat" aria-label="Odebrat úkol">✕</button></span></div>
      <div class="pk-when kt-when">
        <select class="kt-dt" aria-label="Jak se určí smrtolajna"><option value="none"${dt === 'none' ? ' selected' : ''}>bez smrtolajny</option><option value="md"${dt === 'md' ? ' selected' : ''}>konkrétní datum</option><option value="days"${dt === 'days' ? ' selected' : ''}>za X dní od založení</option></select>
        <span class="kt-md"><select class="kt-dd" aria-label="Den">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${dd === i + 1 ? ' selected' : ''}>${i + 1}.</option>`).join('')}</select><select class="kt-mm" aria-label="Měsíc">${MONTH_NAMES.map((n, i) => `<option value="${i + 1}"${mm === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select></span>
        <span class="kt-dy"><input type="number" class="kt-n" min="0" max="3650" value="${it.days === null || it.days === undefined ? '' : it.days}" aria-label="Počet dní od založení"> dní</span>
        <label class="pk-tm kt-tm" title="Čas smrtolajny (nepovinný): přesně v ten čas přijde hlavnímu pachateli i spolupachatelům zpráva na Discord."><span>v</span><input type="time" class="kt-time due-time" value="${esc(it.time || '')}" aria-label="Čas smrtolajny (nepovinný)"></label>
        <select class="kt-who" aria-label="Hlavní pachatel"><option value="">— bez pachatele —</option>${people.map(p => `<option value="${p.id}"${p.id === it.main_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <select class="kt-rec" aria-label="Opakování úkolu">${recOptions(opts, key)}</select>
        <label class="chk"><input type="checkbox" class="kt-red"${it.red_flag ? ' checked' : ''}> red flag</label></div>
      <details class="pk-more"${(it.description || (it.subs || []).length) ? ' open' : ''}><summary>Popis a podúkoly</summary>
        <textarea class="kt-desc" rows="2" maxlength="5000" placeholder="Popis úkolu…" aria-label="Popis">${esc(it.description || '')}</textarea>
        <textarea class="kt-subs" rows="3" placeholder="Podúkoly, každý na nový řádek" aria-label="Podúkoly">${esc((it.subs || []).join('\n'))}</textarea></details></li>`;
  }

  const blankItem = () => ({ title: '', description: '', subs: [], red_flag: false, main_id: null, md: '', days: null, time: null, recur_every: 0, recur_unit: '' });

  /** Úprava / vytvoření šablony. `t` = existující šablona, null = nová, nebo návrh (z kategorie) bez id. */
  function edit(t, back = true) {
    const d = t || { name: '', cat_name: '', color: '', items: [blankItem()], repeat_every: 0, repeat_unit: '', repeat_at: '' };
    const color = d.color || PALETTE[App.s.categories.length % PALETTE.length];
    const st = { color };
    const rkey = d.repeat_unit ? (REPEATS.find(p => p[2] === d.repeat_every && p[3] === d.repeat_unit) || ['custom'])[0] : '';
    const td = (App.s.today || '').split('-').map(Number);
    let at = { d: td[2] || 1, m: td[1] || 1 };
    if (d.repeat_unit === 'year' && d.repeat_at) { const p = d.repeat_at.split('-').map(Number); at = { m: p[0], d: p[1] }; }
    else if (d.repeat_unit === 'month' && d.repeat_at) at.d = +d.repeat_at;
    openDialog(`<div class="akce kt-ed">
      <h3>${d.id ? 'Upravit šablonu kategorie' : 'Nová šablona kategorie'}</h3>
      <label class="l" for="kt-name">Název šablony</label>
      <input type="text" id="kt-name" maxlength="80" placeholder="Třeba: Letní tábor" value="${esc(d.name)}">
      <label class="l" for="kt-cat">Jak se bude jmenovat kategorie</label>
      <input type="text" id="kt-cat" maxlength="80" placeholder="Třeba: Tábor {rok}" value="${esc(d.cat_name)}">
      <p class="hint">Zápis <code>{rok}</code> se nahradí rokem poslední smrtolajny v kategorii, takže vznikne třeba „Tábor 2027“, o rok později „Tábor 2028“.</p>
      <label class="l">Barva</label>
      <div class="swatches" id="kt-sw">${colorSwatches(color)}</div>
      <label class="l" for="kt-rep">Zakládání kategorie</label>
      <select id="kt-rep"><option value=""${rkey === '' ? ' selected' : ''}>jen ručně (tlačítkem „Založit teď“)</option>${REPEATS.map(p => `<option value="${p[0]}"${rkey === p[0] ? ' selected' : ''}>samo, ${p[1]}</option>`).join('')}<option value="custom"${rkey === 'custom' ? ' selected' : ''}>samo, vlastní interval…</option></select>
      <div class="rec-custom" id="kt-custom"${rkey === 'custom' ? '' : ' hidden'}><span>každých</span><input type="number" id="kt-n" min="1" max="60" value="${d.repeat_every > 0 ? d.repeat_every : 1}"><select id="kt-u"><option value="month"${d.repeat_unit === 'month' ? ' selected' : ''}>měsíců</option><option value="year"${d.repeat_unit === 'year' ? ' selected' : ''}>let</option></select></div>
      <div class="kt-at" id="kt-atrow"${rkey === '' ? ' hidden' : ''}><span>Založit dne</span><span id="kt-at"></span></div>
      <p class="hint" id="kt-rep-hint"></p>
      <label class="l">Úkoly v kategorii <span class="muted" id="kt-count"></span></label>
      <ul class="pk-list kt-itemlist" id="kt-list">${d.items.map(itemRow).join('')}</ul>
      <button type="button" class="btn sm" id="kt-add">＋ Přidat úkol</button>
      <p class="hint dlg-err" id="kt-err" role="alert"></p>
      <div class="actions"><button type="button" class="btn" id="kt-cancel">${back ? 'Zpět' : 'Zrušit'}</button><button type="button" class="btn primary" id="kt-ok">Uložit šablonu</button></div></div>`);

    /* --- zakládání kategorie --- */
    const repNow = () => {
      const k = $('#kt-rep').value;
      if (!k) return { every: 0, unit: '' };
      if (k === 'custom') return { every: Math.max(1, Math.min(60, parseInt($('#kt-n').value, 10) || 1)), unit: $('#kt-u').value };
      const p = REPEATS.find(x => x[0] === k);
      return { every: p[2], unit: p[3] };
    };
    const drawAt = () => {
      const r = repNow();
      if ($('#kt-at').firstChild) { if ($('#kt-atd')) at.d = +$('#kt-atd').value; if ($('#kt-atm')) at.m = +$('#kt-atm').value; }
      const days = `<select id="kt-atd" aria-label="Den">${Array.from({ length: 31 }, (_, i) => `<option value="${i + 1}"${at.d === i + 1 ? ' selected' : ''}>${i + 1}.</option>`).join('')}</select>`;
      $('#kt-at').innerHTML = r.unit === 'year' ? days + `<select id="kt-atm" aria-label="Měsíc">${MONTH_NAMES.map((n, i) => `<option value="${i + 1}"${at.m === i + 1 ? ' selected' : ''}>${n}</option>`).join('')}</select>` : days + '<span>v měsíci</span>';
      $('#kt-atrow').hidden = !r.unit;
      $('#kt-custom').hidden = $('#kt-rep').value !== 'custom';
      $('#kt-rep-hint').textContent = r.unit
        ? `Kategorie se založí ${recurText(r.every, r.unit)} v tenhle den i bez tebe (stačí, aby někdo otevřel úkolník, nebo běžel cron). Smrtolajny úkolů se počítají od něj: úkol ke konkrétnímu datu dostane jeho nejbližší výskyt po založení. Když už kategorie s tím názvem existuje, znovu se nezaloží.`
        : 'Kategorii založíš sám:a tlačítkem „Založit teď“ v seznamu šablon.';
      // Ročně se opakovat nesmí úkol, když se každý rok zakládá celá kategorie znovu.
      $$('#kt-list .kt-rec').forEach(sel => {
        const y = $('option[value="1y"]', sel);
        if (y) { y.disabled = !!r.unit; if (r.unit && sel.value === '1y') sel.value = '0'; }
      });
    };
    drawAt();
    $('#kt-rep').onchange = drawAt;
    $('#kt-n').oninput = drawAt;
    $('#kt-u').onchange = drawAt;
    $('#kt-sw').onclick = e => {
      const b = e.target.closest('.swatch');
      if (!b) return;
      st.color = b.dataset.color;
      $$('#kt-sw .swatch').forEach(x => x.setAttribute('aria-pressed', String(x === b)));
    };

    /* --- úkoly --- */
    const count = () => { const n = $$('#kt-list .kt-it').length; $('#kt-count').textContent = '(' + n + ')'; };
    const readItems = () => $$('#kt-list .kt-it').map(li => {
      const dt = $('.kt-dt', li).value, rk = $('.kt-rec', li).value;
      const rp = ITEM_REC.find(p => p[0] === rk) || (/^(\d+)([dwmy])$/.exec(rk) ? [rk, '', +RegExp.$1, { d: 'day', w: 'week', m: 'month', y: 'year' }[RegExp.$2]] : ITEM_REC[0]);
      return {
        title: $('.kt-title', li).value.trim(), description: $('.kt-desc', li).value.trim(),
        subs: $('.kt-subs', li).value.split(/\r?\n/).map(x => x.trim()).filter(Boolean), red_flag: $('.kt-red', li).checked,
        main_id: +$('.kt-who', li).value || null,
        md: dt === 'md' ? pad($('.kt-mm', li).value) + '-' + pad($('.kt-dd', li).value) : '',
        days: dt === 'days' && $('.kt-n', li).value !== '' ? +$('.kt-n', li).value : null,
        time: dt !== 'none' && $('.kt-time', li).value ? $('.kt-time', li).value : null,
        recur_every: rp[2], recur_unit: rp[3],
      };
    });
    const redraw = items => { $('#kt-list').innerHTML = items.map(itemRow).join(''); count(); drawAt(); };
    count();
    $('#kt-add').onclick = () => {
      const items = readItems(); items.push(blankItem()); redraw(items);
      const ti = $$('#kt-list .kt-title'); ti[ti.length - 1].focus();
    };
    $('#kt-list').onchange = e => {
      const li = e.target.closest('.kt-it');
      if (li && e.target.classList.contains('kt-dt')) li.dataset.dt = e.target.value;
    };
    $('#kt-list').onclick = e => {
      const b = e.target.closest('[data-o]');
      if (!b) return;
      const li = b.closest('.kt-it'), items = readItems(), idx = $$('#kt-list .kt-it').indexOf(li);
      if (b.dataset.o === 'del') items.splice(idx, 1);
      else {
        const to = idx + (b.dataset.o === 'up' ? -1 : 1);
        if (to < 0 || to >= items.length) return;
        [items[idx], items[to]] = [items[to], items[idx]];
      }
      redraw(items);
    };
    $('#kt-cancel').onclick = () => (back ? draw() : closeDialog());
    $('#kt-ok').onclick = async () => {
      const err = $('#kt-err'), r = repNow(), items = readItems();
      const body = {
        id: d.id || 0, name: $('#kt-name').value.trim(), cat_name: $('#kt-cat').value.trim(), color: st.color, items,
        repeat_every: r.every, repeat_unit: r.unit,
        repeat_at: !r.unit ? '' : r.unit === 'year' ? pad($('#kt-atm').value) + '-' + pad($('#kt-atd').value) : String(+$('#kt-atd').value),
      };
      const bad = (m, el) => { err.textContent = m; if (el) el.focus(); };
      if (!body.name) return bad('Šablona potřebuje název.', $('#kt-name'));
      if (!body.cat_name) return bad('Zadej, jak se bude kategorie jmenovat (třeba „Tábor {rok}“).', $('#kt-cat'));
      const empty = items.findIndex(x => !x.title);
      if (empty >= 0) return bad('Úkol č. ' + (empty + 1) + ' nemá název. Vyplň ho, nebo úkol odeber.', $$('#kt-list .kt-title')[empty]);
      const noDue = items.findIndex(x => x.recur_every > 0 && !x.md && x.days === null);
      if (noDue >= 0) return bad('Úkol č. ' + (noDue + 1) + ' se opakuje, ale nemá smrtolajnu. Zvol datum, nebo počet dní od založení.', $$('#kt-list .kt-dt')[noDue]);
      const b = $('#kt-ok'); b.disabled = true; err.textContent = '';
      try {
        const res = await api('cat_template_save', body);
        cache = res.cat_templates;
        toast('Šablona kategorie je uložená.');
        draw();
      } catch (e) { b.disabled = false; err.textContent = e.message; }
    };
    $('#kt-name').focus();
  }

  /** Z existující kategorie udělá návrh šablony (smrtolajny se převedou na den a měsíc); uloží se, až když to člověk potvrdí. */
  async function fromCategory(id) {
    if (isRestricted()) return;
    try {
      const res = await api('cat_template_draft&category_id=' + id);
      try { await list(true); } catch (e) { /* seznam se načte při otevření */ }
      edit(res.draft, false);
    } catch (e) { toast(e.message, true); }
  }

  return { open, edit, fromCategory, _nextMd: nextMd };
})();
