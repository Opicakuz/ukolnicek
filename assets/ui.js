/* Úkolníček – detail úkolu a dialogy */
'use strict';

/* ---------- Změny úkolů (optimisticky + na server) ---------- */
async function patchTask(id, fields) {
  const t = task(id);
  if (!t) return;
  const rec = ('recur_every' in fields || 'recur_unit' in fields)
    ? { every: 'recur_every' in fields ? +fields.recur_every || 0 : (t.recur ? t.recur.every : 0), unit: 'recur_unit' in fields ? fields.recur_unit : (t.recur ? t.recur.unit : 'week') } : null;
  Object.assign(t, fields);
  if (rec) {   // na serveru jsou to dva sloupce, tady jedna položka „recur“
    t.recur = rec.every > 0 ? rec : null;
    delete t.recur_every; delete t.recur_unit;
  }
  if (fields.in_progress && t.completed_at) t.in_progress = false;
  if ('waiting_for' in fields && !fields.waiting_for) t.waiting_until = null;
  if ('assignee_id' in fields && t.assignee_id) t.helpers = t.helpers.filter(h => h !== t.assignee_id);
  if ('category_id' in fields) {
    t.position = Math.max(0, ...App.s.tasks.filter(x => x.category_id === t.category_id && x.id !== id).map(x => x.position)) + 1;
    if (!('shared' in fields)) t.shared = false;                       // v jiné kategorii se viditelnost pro hesla vypne
    if (!('praktikant_shared' in fields)) t.praktikant_shared = false;
  }
  App.saving[id] = (App.saving[id] || 0) + 1;   // ikonka kalendáře je do uložení neaktivní
  render();
  try {
    const res = await act('task_update', Object.assign({ id }, fields));
    if (res && typeof Specials !== 'undefined') Specials.assigned(res);   // první hlavní pachatel v kategorii → hláška
    if (res && typeof Plus !== 'undefined') Plus.historyChanged(id);       // otevřená historie změn se hned doplní
  } finally {
    App.saving[id] = Math.max(0, (App.saving[id] || 1) - 1);
    refreshGcal(id);
  }
}

/** Má detail rozepsané změny, které ještě nejsou uložené? */
function panelDirty(t) {
  const ti = $('#f-title'), de = $('#f-desc'), du = $('#f-due'), dt = $('#f-due-t');
  if (!ti || !de || !du) return false;
  return ti.value.trim() !== t.title.trim()
    || de.value.trim() !== (t.description || '').trim()
    || du.value !== (t.due_date || '')
    || (!!dt && !!du.value && dt.value !== (t.due_time || ''));
}

/** `typeof Konst` hodí chybu, když soubor s `const Konst` při načtení spadl – proto se zkouší v try. */
const have = fn => { try { return !!fn(); } catch (e) { return false; } };
let celebWarned = false;

/**
 * Oslava po splnění úkolu (běžná hláška, osobní milník, „Je deset hodin?!“, vláček). Nikdy nesmí shodit aplikaci:
 * když selže knihovna s hláškami (chybí / rozbitý soubor), ukáže se aspoň jednoduchá zpráva a v konzoli je příčina.
 */
function celebrateTask(t, res, personal) {
  try {
    if (!personal.length && !have(() => typeof celebrate === 'function')) throw new Error('Chybí assets/celebrate.js.');
    if (have(() => typeof Specials !== 'undefined')) Specials.completed(t, res || {}, personal);   // + „Je deset hodin?!“ a vláček u 1000. úkolu
    else if (personal.length && have(() => typeof Milestone !== 'undefined')) Milestone.run({ task: t, people: personal });
    else if (have(() => typeof celebrate === 'function')) celebrate(t, res && res.ten ? { custom: { t: 'Je deset hodin?!', fx: 'pop', e: ['🕙'] } } : undefined);
    else throw new Error('Chybí assets/celebrate.js.');
    return true;
  } catch (e) {
    console.error('Oslava selhala:', e);
    toast('🎉 Splněno: ' + t.title);
    if (!celebWarned) {
      celebWarned = true;
      setTimeout(() => toast('Oslavné hlášky se nepovedlo zobrazit (' + (e && e.message ? e.message : 'neznámá chyba') + '). Zkontroluj soubory assets/celebrate.js a assets/hlasky.js.', true), 2400);
    }
    return false;
  }
}

/* Splnění a vrácení úkolu.
 * Zatržítko je přepínač, ale server dostává výslovný cíl („hotovo“ / „nehotovo“), a to jen JEDNOU, až když se člověk ustálí:
 * dvojité klepnutí, překlepnutí nebo rychlé „zaškrtnout a hned zase odškrtnout“ jinak pošle na server splnění i vrácení za sebou,
 * a Discord pak hlásí „Tvůj úkol je zase nevyřešený, vrátil:a ho …“, přestože ho nikdo opravdu nevracel. Vrátí-li se úkol do stavu,
 * který má server, neodejde nic. Obrazovka se mění hned, jen odeslání se o chvilku opozdí. */
const TOGGLE_WAIT = 650;
App.toggles = new Map();   // úkol → { base: stav na serveru, want: stav, který chce člověk, timer, chain, waiters }

/** Za kolik minut od splnění už se vrácení úkolu mezi nehotové potvrzuje (hned po splnění jde zatržítko vzít zpátky bez ptaní). */
const REOPEN_ASK_MIN = 3;
function solvedMinutesAgo(t) {
  const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d)(?::(\d\d))?/.exec(String(t.completed_at || ''));
  if (!m) return Infinity;
  const at = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).getTime();
  return Number.isFinite(at) ? (Date.now() - at) / 60000 : Infinity;
}

function toggleDone(id) {
  const t = task(id);
  if (!t) return Promise.resolve();
  // Vrácení dávno splněného úkolu pošle řešitelům zprávu na Discord, takže omyl (klepnutí vedle, posun seznamu pod prstem) se zeptá předem.
  if (t.completed_at && solvedMinutesAgo(t) >= REOPEN_ASK_MIN && !App.toggles.has(id)
      && !confirm('Vrátit úkol „' + t.title + '“ mezi nehotové?\n\nŘešitelům přijde na Discord zpráva, že je zase nevyřešený.')) {
    return Promise.resolve();
  }
  let g = App.toggles.get(id);
  if (!g) {
    g = { base: !!t.completed_at, want: !!t.completed_at, timer: 0, chain: Promise.resolve(), waiters: [], busy: 0 };
    App.toggles.set(id, g);
  }
  const done = !t.completed_at;
  g.want = done;
  if (done) t.in_progress = false;   // splněný úkol už nic „neprobíhá“
  t.completed_at = done ? nowLocalStr() : null;
  // Stejná pravidla jako na serveru: splněný úkol se do celku započítá jednou, vrácený na nehotový se ze statistik odebere.
  if (done && !t.counted) {
    t.counted = true;
    App.s.done_total = (App.s.done_total || 0) + 1;
  } else if (!done && t.counted) {
    t.counted = false;
    App.s.done_total = Math.max(0, (App.s.done_total || 0) - 1);
  }
  render();
  clearTimeout(g.timer);
  const p = new Promise(r => g.waiters.push(r));
  g.timer = setTimeout(() => flushToggle(id), TOGGLE_WAIT);
  return p;
}

/** Odešle ustálený záměr (nebo nic, když se úkol vrátil do stavu, který už server má). */
function flushToggle(id) {
  const g = App.toggles.get(id);
  if (!g || !g.timer) return;
  clearTimeout(g.timer);
  g.timer = 0;
  const waiters = g.waiters.splice(0);
  const finish = () => { waiters.forEach(r => r()); };
  if (g.want === g.base) {   // zaškrtnuto a zase odškrtnuto: server o ničem neví, nic se neposílá
    if (!g.busy) App.toggles.delete(id);
    finish();
    return;
  }
  const done = g.want;
  g.base = done;             // po odeslání bude mít server tenhle stav
  g.busy++;
  g.chain = g.chain.then(() => sendToggle(id, done)).then(sent => { if (sent === false) g.failed = true; })
    .catch(e => { g.failed = true; console.error('Splnění úkolu selhalo:', e); }).then(() => {
      g.busy--;
      if (!g.busy && !g.timer) {
        App.toggles.delete(id);
        if (g.failed) loadState().then(() => render()).catch(() => {});   // odeslání se nepovedlo: obrazovka se srovná podle serveru
      }
      finish();
    });
}

/** Cokoli, co se ještě nestihlo odeslat, odejde hned (zavření stránky, přepnutí do jiné aplikace na telefonu). */
function flushToggles() { App.toggles.forEach((g, id) => { if (g.timer) flushToggle(id); }); }
document.addEventListener('visibilitychange', () => { if (document.hidden) flushToggles(); });
window.addEventListener('pagehide', flushToggles);

async function sendToggle(id, done) {
  const t = task(id);
  if (!t) return true;
  const wasRecur = !!t.recur;
  const req = act('task_complete', { id, done });
  let res, shown = false, celebrated = true;
  if (done) {
    // Oslava nečeká na pomalý server: když odpověď nepřijde do půl vteřiny, ukáže se hned běžná karta
    // a případné zvláštnosti (milník, deset hodin) se doplní, jakmile server odpoví.
    const WAIT = {};
    res = await Promise.race([req, new Promise(r => setTimeout(() => r(WAIT), 500))]);
    if (res === WAIT) {
      shown = true;
      celebrated = celebrateTask(t, null, []);
      res = await req;
    }
  } else {
    res = await req;
  }
  if (!res) return false;
  if (typeof res.done_total === 'number' && res.done_total !== App.s.done_total) {
    App.s.done_total = res.done_total;                         // počítadlo se srovná se serverem
    render();
  }
  // Opakovaný úkol: po splnění vznikl další (nebo se po vrácení smazal nedotčený), stav se stáhne ze serveru.
  if (res.next || (wasRecur && !done)) {
    try { await loadState(); render(); } catch (e) { /* další obnova to srovná */ }
  }
  if (res.next) setTimeout(() => toast('🔁 Opakování: další smrtolajna ' + fmtDateTime(res.next.due_date)), 2800);
  if (!done) return true;
  // Osobní milník (50., 100., 150. … splněný úkol některého z pachatelů): fanfára, potlesk a tleskající ruce.
  const personal = Array.isArray(res.personal) ? res.personal : [];
  if (!shown || personal.length || res.ten) celebrated = celebrateTask(task(id) || t, res, personal);
  if (celebrated && App.s.discord.channel && !res.queued) toast('Zpráva o splnění odešla do kanálu');   // při záložní zprávě „Splněno“ ji nepřebíjíme
  return true;
}

async function deleteTask(id) {
  const t = task(id);
  if (!t || !confirm('Smazat úkol „' + t.title + '“?\n\nNajdeš ho dole v „Smazané“ a půjde obnovit.')) return;
  App.s.tasks = App.s.tasks.filter(x => x.id !== id);
  closePanel();
  render();
  await act('task_delete', { id }, { reload: true });
  render();
}

async function createTask(fields) {
  const res = await act('task_create', fields);
  if (!res) return null;
  await loadState();
  render();
  const id = typeof Offline !== 'undefined' ? Offline.real(res.id) : res.id;   // úkol založený offline už mohl dostat skutečné číslo
  const t = task(id);
  if (t && !matchesFilter(t)) toast('Úkol přidán, ale skrývá ho aktivní filtr.');
  if (typeof Specials !== 'undefined' && !res.queued) Specials.created(res);   // „Je deset hodin?!“ / první hlavní pachatel v kategorii
  return id;
}

/* ---------- Panel detailu ---------- */
/**
 * Otevřený detail úkolu je vlastní záznam v historii prohlížeče: tlačítko Zpět (i gesto Zpět na telefonu) ho zavře a vrátí na seznam.
 * `how`: 'pop' / 'hash' = záznam už vytvořil prohlížeč (vpřed v historii, odkaz #task-…), jinak (klik, otevření odkazem po načtení) se přidá nový.
 * Přepnutí na jiný úkol při otevřeném detailu záznam jen přepíše, ať Zpět nemusí klikat tolikrát, kolik úkolů se prošlo.
 */
function panelHistory(id, how) {
  const want = '#task-' + id;
  // Právě se vrací o záznam zpět (po zavření předchozího detailu) a prohlížeč to ještě nedokončil: nový záznam se přidá až potom,
  // jinak by pozdní „zpět“ zavřel hned znovu otevřený detail.
  if (App.backing && how !== 'pop' && how !== 'hash') { App.afterBack = () => panelHistory(id, how); return; }
  try {
    if (App.panelPushed) { history.replaceState({ zmrtPanel: id }, '', want); return; }
    if (how === 'pop' || how === 'hash') { App.panelPushed = true; return; }
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);   // odkaz z Discordu: pod detailem má být seznam
    history.pushState({ zmrtPanel: id }, '', want);
    App.panelPushed = true;
  } catch (e) { /* bez history API se detail otevře jen bez záznamu v historii */ }
}

function openPanel(id, how) {
  if (!task(id)) return;
  App.openId = id;
  const p = $('#panel');
  p.innerHTML = `
    <div class="panel-top">
      <button class="btn-complete" id="p-complete"></button>
      <span style="flex:1"></span>
      <button type="button" class="gcal" id="p-gcal" aria-label="Přidat do Google Kalendáře">${GCAL_SVG}</button>
      <button class="icon-btn" id="p-del" title="Smazat úkol" aria-label="Smazat úkol">🗑</button>
      <button class="icon-btn" id="p-close" title="Zavřít" aria-label="Zavřít">✕</button>
    </div>
    <div class="panel-body">
      <textarea id="f-title" rows="1" maxlength="300" aria-label="Název úkolu"></textarea>
      <div class="field"><label for="f-assignee">Hlavní pachatel</label><div><select id="f-assignee"></select></div></div>
      <div class="field"><label>Spolupachatelé</label><div><div class="pills" id="f-helpers"></div></div></div>
      <div class="field col" id="f-lp-row" hidden><label>Nový člověk</label><div id="f-lp"></div></div>
      <div class="field"><label for="f-due">Smrtolajna</label><div>
        <div class="due-row"><input type="date" id="f-due">
          <input type="time" id="f-due-t" class="due-time" aria-label="Čas smrtolajny (nepovinný)" title="Čas smrtolajny (nepovinný): přesně v ten čas přijde hlavnímu pachateli i spolupachatelům zpráva na Discord." disabled>
          <button type="button" class="btn sm" id="f-due-tx" title="Smrtolajna bez času" disabled>Bez času</button></div>
        <div class="quick-dates">
          <button class="btn sm" data-qd="0">Dnes</button><button class="btn sm" data-qd="1">Zítra</button>
          <button class="btn sm" data-qd="7">Za týden</button><button class="btn sm" data-qd="x">Zrušit</button>
        </div></div></div>
      <div class="field" id="f-doing-row"><label>Stav</label><div>
        <label class="dm-switch doing-sw" title="Na úkolu se už pracuje, ale ještě není hotový">
          <input type="checkbox" id="f-doing"><span class="sw" aria-hidden="true"></span><span class="sw-t">páchání dobra probíhá</span>
        </label></div></div>
      <div class="field" id="f-wait-row"><label for="f-wait">Čeká se na</label><div>
        <div class="wait-box"><input type="text" id="f-wait" maxlength="120" placeholder="Na koho nebo na co?" title="Na koho nebo na co se čeká (třeba: odpověď od majitele)" autocomplete="off" aria-label="Na koho nebo na co se u úkolu čeká"></div>
        <div class="wait-until" id="f-wait-until" hidden>
          <label for="f-wait-d">Připomenout</label><input type="date" id="f-wait-d">
          <div class="quick-dates">
            <button type="button" class="btn sm" data-wd="3">Za 3 dny</button><button type="button" class="btn sm" data-wd="7">Za týden</button>
            <button type="button" class="btn sm" data-wd="14">Za 14 dní</button><button type="button" class="btn sm" data-wd="x">Bez připomenutí</button>
          </div></div>
        <p class="hint" id="f-wait-hint"></p></div></div>
      <div class="field" id="f-red-row"><label>Důležitost</label><div>
        <label class="dm-switch" id="f-red-sw" title="Velmi důležitý úkol: je vidět červeně a patří do kalendáře red flag">
          <input type="checkbox" id="f-red"><span class="sw sw-red" aria-hidden="true"></span><span class="sw-t">red flag (velmi důležitý úkol)</span>
        </label></div></div>
      <div class="field" id="f-rec-row"><label for="f-rec">Opakování</label><div>
        <select id="f-rec" aria-label="Opakování úkolu"></select>
        <div class="rec-custom" id="f-rec-custom" hidden>
          <span>každých</span><input type="number" id="f-rec-n" min="1" max="365" value="1" aria-label="Počet"><select id="f-rec-u" aria-label="Jednotka">
            <option value="day">dní</option><option value="week">týdnů</option><option value="month">měsíců</option><option value="year">let</option></select>
        </div>
        <p class="hint" id="f-rec-hint"></p></div></div>
      <div class="field" id="f-cat-row"><label for="f-cat">Kategorie</label><div><select id="f-cat"></select></div></div>
      <div class="field" id="f-event-row" hidden><label for="f-event">Akce</label><div>
        ${eventPickerHtml('f-event', { button: true })}
        <button type="button" class="btn sm" id="f-event-open" hidden>Otevřít akci</button></div></div>
      <div class="field" id="f-shared-row" hidden><label for="f-shared">Heslo k projektu</label><div>
        <label class="dm-switch" id="f-shared-sw" title="Kdo se přihlásí heslem k projektu této kategorie, uvidí jen úkoly s touhle volbou">
          <input type="checkbox" id="f-shared"><span class="sw" aria-hidden="true"></span><span class="sw-t">viditelný s heslem k projektu</span>
        </label>
        <p class="hint" id="f-shared-hint" hidden>Heslo k projektu vidí celou kategorii (nastavuje se v úpravě kategorie), takže u úkolu to nejde zvlášť přepínat.</p></div></div>
      <div class="field" id="f-prak-row" hidden><label for="f-prak">Praktikanti</label><div>
        <label class="dm-switch" id="f-prak-sw" title="Kdo se přihlásí heslem pro praktikanty, uvidí z téhle kategorie jen úkoly s touhle volbou">
          <input type="checkbox" id="f-prak"><span class="sw" aria-hidden="true"></span><span class="sw-t">viditelný pro praktikanty</span>
        </label>
        <p class="hint" id="f-prak-hint" hidden>Celá kategorie je praktikantům viditelná (nastavuje se v úpravě kategorie), takže u úkolu to nejde zvlášť přepínat.</p></div></div>
      <div class="field col"><label>Odkazy</label><div id="f-links">${linksFieldHtml()}</div></div>
      <div class="field col"><label for="f-desc">Popis</label><textarea id="f-desc" maxlength="5000" placeholder="Poznámky a podrobnosti…"></textarea></div>
      <section class="cm-section sub-section" id="p-subs" aria-label="Podúkoly"></section>
      <section class="cm-section photo-section" id="p-photos" aria-label="Fotky"></section>
      <section class="cm-section comments-anchor" id="p-comments" aria-label="Komentáře"></section>
      <section class="cm-section hist-section" id="p-hist" aria-label="Historie změn" hidden></section>
      <div class="panel-meta" id="p-meta"></div>
    </div>`;
  bindLinks($('#f-links'), () => (task(App.openId) || {}).links || [], links => patchTask(App.openId, { links }));
  eventPickerBind('f-event', { onCreate: createEventForTask });
  $('#scrim').hidden = false;
  p.classList.add('open');
  syncPanel(true);
  fitTitle();
  mountComments(id);
  mountPlus(id);
  panelHistory(id, how);
  $$('.task.sel').forEach(el => el.classList.remove('sel'));
  const row = $('#task-' + id);
  if (row) row.classList.add('sel');
}

/** V detailu úkolu: založí novou akci (název a termín) v kategorii úkolu a hned ji k úkolu přiřadí. */
async function createEventForTask() {
  const id = App.openId, t = id && task(id);
  if (!t) return;
  const pick = eventPickerRead('f-event');
  if (!pick.create) {
    if (pick.error) { toast(pick.error, true); const f = $('#' + pick.focus); if (f) f.focus(); }
    return;
  }
  const btn = $('#f-event-create');
  btn.disabled = true;
  const eid = await eventPickerCreate(pick, t.category_id);
  btn.disabled = false;
  if (!eid) return;
  await loadState();
  $('#f-event-new').hidden = true;
  $('#f-event-nn').value = '';
  await patchTask(id, { event_id: eid });
  if (App.openId === id) syncPanel(true);
}

/** Komentáře v detailu úkolu (assets/comments.js se v případě potřeby dotáhne samo). */
function mountComments(id) {
  if (typeof Comments !== 'undefined') return Comments.mount(id);
  ensureFile('comments.js').then(ok => {
    if (ok && App.openId === id) Comments.mount(id);
    else if (!ok && App.openId === id) {
      const h = $('#p-comments');
      if (h) h.innerHTML = '<p class="cm-empty muted">Komentáře se nenačetly: na serveru chybí soubor assets/comments.js.</p>';
    }
  });
}

/** Podúkoly, historie a „uložit jako šablonu“ (assets/plus.js se v případě potřeby dotáhne samo). */
function mountPlus(id) {
  if (typeof Plus !== 'undefined') return Plus.mountPanel(id);
  ensureFile('plus.js').then(ok => {
    if (ok && App.openId === id) Plus.mountPanel(id);
    else if (!ok && App.openId === id) {
      const h = $('#p-subs');
      if (h) h.innerHTML = '<p class="cm-empty muted">Podúkoly se nenačetly: na serveru chybí soubor assets/plus.js.</p>';
    }
  });
}

/** Výběr opakování v panelu: nejčastější možnosti a „vlastní“. */
const REC_PRESETS = [['0', 'Neopakuje se', 0, ''], ['1d', 'Každý den', 1, 'day'], ['1w', 'Každý týden', 1, 'week'], ['2w', 'Každé 2 týdny', 2, 'week'],
  ['1m', 'Každý měsíc', 1, 'month'], ['3m', 'Každé 3 měsíce', 3, 'month'], ['1y', 'Každý rok', 1, 'year']];
function recKey(r) {
  if (!r) return '0';
  const p = REC_PRESETS.find(x => x[2] === r.every && x[3] === r.unit);
  return p ? p[0] : 'custom';
}

/** Zavře detail (křížek, Esc, klik mimo, smazání úkolu…). `opts.fromPop` = zavírá ho tlačítko Zpět, záznam v historii už je pryč. */
/** Prohlížeč dokončil „zpět“, které jsme si sami vyvolali zavřením detailu (nebo to nestihl, ale už se nečeká). Vrací true, když šlo o náš návrat. */
function panelBackDone() {
  if (!App.backing) return false;
  App.backing = false;
  const f = App.afterBack;
  App.afterBack = null;
  if (f) f();
  return true;
}

function closePanel(opts) {
  App.openId = null;
  $('#panel').classList.remove('open');
  $('#scrim').hidden = true;
  $$('.task.sel').forEach(el => el.classList.remove('sel'));
  try {
    if (App.panelPushed) {
      App.panelPushed = false;
      if (!(opts && opts.fromPop)) {   // detail měl vlastní záznam v historii: odebere se, ať Zpět nevede na „prázdný“ detail
        App.backing = true;
        setTimeout(panelBackDone, 400);   // kdyby prohlížeč „zpět“ nikdy neohlásil, nic se nezasekne
        history.back();
      }
    } else if (location.hash) {
      history.replaceState(null, '', location.pathname + location.search);
    }
  } catch (e) { /* ignoruj */ }
}

function fitTitle() {
  const el = $('#f-title');
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

/** Přepíše hodnoty v panelu podle stavu; pole, do kterého se právě píše, nechá být. */
function syncPanel(force = false) {
  const t = App.openId && task(App.openId);
  if (!App.openId) return;
  if (!t) { closePanel(); return; }
  const active = document.activeElement;
  const setVal = (sel, val) => { const el = $(sel); if (el && (force || el !== active) && el.value !== val) el.value = val; };

  setVal('#f-title', t.title);
  setVal('#f-desc', t.description);
  setVal('#f-due', t.due_date || '');
  setVal('#f-due-t', t.due_date ? (t.due_time || '') : '');
  { const has = !!t.due_date; const tt = $('#f-due-t'), tx = $('#f-due-tx'); if (tt) tt.disabled = !has; if (tx) tx.disabled = !has || !t.due_time; }   // čas patří k datu
  // Vypnutý přepínač „nabízet?“: člověk zůstane u úkolů, kde už je, ale jinde se v nabídce neobjeví.
  const avail = peopleFor(t);
  $('#f-assignee').innerHTML = '<option value="">— Bez pachatele —</option>' +
    avail.map(p => `<option value="${p.id}">${esc(p.name)}${p.offered ? '' : ' (nenabízí se)'}</option>`).join('');
  $('#f-assignee').value = t.assignee_id || '';
  const proj = isProject();
  const mainP = t.assignee_id ? person(t.assignee_id) : null;
  const lockMain = !!(mainP && lockedPerson(mainP));          // hlavního pachatele zadal správce, s heslem k projektu ho měnit nejde
  const prakRole = isPraktikant();
  $('#f-assignee').disabled = lockMain || prakRole;
  $('#f-assignee').title = prakRole ? 'Řešitele mění jen vedoucí.' : lockMain ? 'Tohoto pachatele zadal správce, změnit ho jde jen hlavním heslem.' : '';
  $('#f-cat').innerHTML = App.s.categories.filter(c => !c.solved || c.id === t.category_id).map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  $('#f-cat').value = t.category_id;

  $('#f-helpers').innerHTML = avail.length
    ? avail.map(p => {
        const on = t.helpers.includes(p.id);
        const isMain = t.assignee_id === p.id;
        const locked = lockedPerson(p);
        const title = isMain ? 'Je hlavní pachatel'
          : locked ? (prakRole ? 'Řešitele mění jen vedoucí' : 'Zadal správce, změnit to jde jen hlavním heslem')
          : (p.offered ? '' : 'Nenabízí se – u tohoto úkolu ho jde jen odebrat');
        return `<button type="button" class="pill${p.offered ? '' : ' not-offered'}" data-help="${p.id}" aria-pressed="${on}" ${isMain || locked ? 'disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${avatar(p, false)}${esc(p.name)}</button>`;
      }).join('')
    : `<span class="muted">${prakRole || proj ? 'Žádní spolupachatelé.'
      : App.s.people.length ? 'Nikdo se teď nenabízí (viz „Lidé a Discord“).' : 'Nejdřív přidej lidi (tlačítko „Lidé a Discord“).'}</span>`;

  // Kategorie s heslem k projektu: přepínač viditelnosti (jen správce) a přidávání lidí zadaných jen pro ni
  const tc = cat(t.category_id);
  const pwCat = !!(tc && tc.has_password);
  const restricted = isRestricted();
  $('#p-del').hidden = restricted;
  $('#f-cat-row').hidden = restricted;
  const projAll = !!(tc && tc.project_mode === 'all');
  $('#f-shared-row').hidden = restricted || !pwCat;
  $('#f-shared-sw').hidden = projAll;
  $('#f-shared-hint').hidden = !projAll;
  $('#f-shared').checked = !!t.shared;
  // Viditelnost pro praktikanty: přepínač u úkolu (kategorie v režimu „jen vybrané úkoly“) nebo vysvětlení u „celé kategorie“.
  const prakOn = !restricted && !!App.s.praktikant_on;   // viditelnost pro praktikanty nastavují všichni vedoucí (heslo pro praktikanty zapíná superadmin)
  const prakAll = !!(tc && tc.praktikant_mode === 'all');
  $('#f-prak-row').hidden = !prakOn;
  $('#f-prak-sw').hidden = prakAll;
  $('#f-prak-hint').hidden = !prakAll;
  $('#f-prak').checked = !!t.praktikant_shared;
  // Nové lidi přidává jen správce: s heslem k projektu ani pro praktikanty se formulář vůbec nenabízí.
  $('#f-lp-row').hidden = !pwCat || restricted;
  const lpHost = $('#f-lp');
  if (pwCat && !restricted && lpHost.dataset.cat !== String(t.category_id)) {
    lpHost.dataset.cat = String(t.category_id);
    localPersonBox(lpHost, t.category_id, async (id, role) => {
      const cur = task(App.openId);
      if (!cur) return;
      await patchTask(cur.id, role === 'main' ? { assignee_id: id } : { helpers: [...cur.helpers.filter(h => h !== id), id] });
    });
  }

  drawLinks($('#f-links'), t.links || []);

  // Kolo 9: stav, red flag, opakování
  const doneNow = !!t.completed_at;
  const leadRole = !isRestricted();
  const dg = $('#f-doing');
  if (dg) {
    dg.checked = !!t.in_progress && !doneNow;
    dg.disabled = doneNow;
    dg.closest('.dm-switch').title = doneNow ? 'Splněný úkol nejde označit jako rozdělaný. Nejdřív ho vrať mezi nehotové.' : 'Na úkolu se už pracuje, ale ještě není hotový';
  }
  const rf = $('#f-red');
  if (rf) {
    rf.checked = !!t.red_flag;
    rf.disabled = !leadRole;
    $('#f-red-row').hidden = !leadRole && !t.red_flag;   // omezené role červenou jen vidí, měnit ji nesmí
  }
  // Kolo 10: čekání na někoho (s připomenutím) a akce, ke které úkol patří
  const wt = $('#f-wait');
  if (wt) {
    wt.disabled = doneNow;
    if (force || wt !== active) wt.value = doneNow ? '' : (t.waiting_for || '');
    wt.title = doneNow ? 'Splněný úkol na nic nečeká.' : '';
    $('#f-wait-until').hidden = doneNow || !(t.waiting_for || '').trim();
    setVal('#f-wait-d', t.waiting_until || '');
    $('#f-wait-hint').textContent = doneNow || !t.waiting_for ? ''
      : t.waiting_until ? 'Až ' + fmtDateTime(t.waiting_until) + ' přijde připomínka (soukromě pachatelům a souhrn do kanálu).'
      : 'Bez data se nic nepřipomene. Vyber, za kolik dní se chceš ozvat.';
  }
  const evRow = $('#f-event-row');
  if (evRow) {
    const evs = (App.s.events || []);
    evRow.hidden = isRestricted();
    if (!evRow.hidden) {
      const es = $('#f-event');
      const busy = es === active || (active && active.closest && active.closest('#f-event-box'));   // píše se do hledání / do nové akce
      if (force || !busy) {
        const creating = !$('#f-event-new').hidden;
        if (!creating) eventPickerFill('f-event', t.event_id ? String(t.event_id) : '');
      }
      $('#f-event-open').hidden = !t.event_id;
    }
  }
  $('#f-rec-row').hidden = !leadRole;
  if (leadRole) {
    const rs = $('#f-rec');
    if (!rs.options.length || (active !== rs && rs.dataset.k !== recKey(t.recur) && !(rs.dataset.k === 'custom' && t.recur))) {
      const key = recKey(t.recur);
      rs.innerHTML = REC_PRESETS.map(p => `<option value="${p[0]}">${p[1]}</option>`).join('') + '<option value="custom">Vlastní…</option>';
      rs.value = key;
      rs.dataset.k = key;
    }
    const hasDue = !!t.due_date;
    rs.disabled = !hasDue && !t.recur;
    $('#f-rec-custom').hidden = rs.value !== 'custom';
    if (t.recur && active !== $('#f-rec-n')) $('#f-rec-n').value = t.recur.every;
    if (t.recur && active !== $('#f-rec-u')) $('#f-rec-u').value = t.recur.unit;
    $('#f-rec-hint').textContent = !hasDue && !t.recur ? 'Opakování potřebuje smrtolajnu: nejdřív ji zadej.'
      : t.recur ? 'Po splnění vznikne další úkol se smrtolajnou ' + recurText(t.recur.every, t.recur.unit).replace(/^každ\S+ /, 'o ') + ' později (stejní pachatelé, podúkoly bez odškrtnutí). Smrtolajna se počítá od termínu, ne od dne splnění.'
      : 'Po splnění úkolu vznikne další se smrtolajnou posunutou o zvolenou dobu.';
  }

  const done = !!t.completed_at;
  const b = $('#p-complete');
  b.classList.toggle('done', done);
  b.textContent = done ? '✓ Hotovo' : '✓ Označit jako hotové';

  $('#p-meta').textContent = 'Vytvořeno ' + fmtDateTime(t.created_at) +
    (done ? ' · vyřešeno ' + fmtDateTime(t.completed_at) : '');
  fitTitle();
  refreshGcal(t.id);
  if (typeof Comments !== 'undefined') Comments.sync(t);
  if (typeof Plus !== 'undefined') Plus.sync(t);
}

/** Smrtolajna se mění; opakovaný úkol bez smrtolajny být nemůže, tak se opakování se zrušením smrtolajny vypne. */
function changeDue(id, v) {
  const t = task(id);
  if (t && t.recur && !v) {
    toast('Bez smrtolajny se úkol nemůže opakovat, opakování je vypnuté.');
    return patchTask(id, { due_date: null, due_time: null, recur_every: 0 });
  }
  return patchTask(id, v ? { due_date: v } : { due_date: null, due_time: null });
}

/** Opakování z výběru v panelu (nejčastější možnosti, nebo „každých N dní / týdnů / měsíců / let“). */
function changeRecur(id) {
  const k = $('#f-rec').value;
  $('#f-rec').dataset.k = k;   // zvolená možnost se pamatuje, ať „Vlastní…“ po uložení nepřeskočí na nejbližší hotovou volbu
  $('#f-rec-custom').hidden = k !== 'custom';
  if (k === 'custom') {
    const n = Math.max(1, Math.min(365, parseInt($('#f-rec-n').value, 10) || 1));
    $('#f-rec-n').value = n;
    return patchTask(id, { recur_every: n, recur_unit: $('#f-rec-u').value });
  }
  const p = REC_PRESETS.find(x => x[0] === k);
  if (!p) return;
  return patchTask(id, { recur_every: p[2], recur_unit: p[3] || (task(id).recur ? task(id).recur.unit : 'week') });
}

function panelEvents() {
  const P = $('#panel');
  P.addEventListener('click', e => {
    const id = App.openId;
    if (!id) return;
    if (e.target.closest('#p-close')) return closePanel();
    if (e.target.closest('#p-del')) return deleteTask(id);
    if (e.target.closest('#p-complete')) return toggleDone(id);
    if (e.target.closest('#p-gcal')) return gcalOpen(id);
    const h = e.target.closest('[data-help]');
    if (h) {
      const t = task(id), pid = +h.dataset.help;
      const next = t.helpers.includes(pid) ? t.helpers.filter(x => x !== pid) : [...t.helpers, pid];
      return patchTask(id, { helpers: next });
    }
    const wd = e.target.closest('[data-wd]');
    if (wd) {
      const v = wd.dataset.wd === 'x' ? null : addDays(App.s.today, +wd.dataset.wd);
      $('#f-wait-d').value = v || '';
      return patchTask(id, { waiting_until: v });
    }
    if (e.target.closest('#f-event-open')) {
      const t = task(id);
      return t && t.event_id && withFile('akce.js', () => Akce.openEvent(t.event_id));
    }
    if (e.target.closest('#f-due-tx')) {
      $('#f-due-t').value = '';
      return patchTask(id, { due_time: null });
    }
    const q = e.target.closest('[data-qd]');
    if (q) {
      const v = q.dataset.qd === 'x' ? null : addDays(App.s.today, +q.dataset.qd);
      $('#f-due').value = v || '';
      return changeDue(id, v);
    }
  });
  P.addEventListener('change', e => {
    const id = App.openId;
    if (!id) return;
    const el = e.target;
    if (el.id === 'f-assignee') patchTask(id, { assignee_id: el.value ? +el.value : null });
    else if (el.id === 'f-cat') patchTask(id, { category_id: +el.value });
    else if (el.id === 'f-shared') patchTask(id, { shared: el.checked });
    else if (el.id === 'f-prak') patchTask(id, { praktikant_shared: el.checked });
    else if (el.id === 'f-due') changeDue(id, el.value || null);
    else if (el.id === 'f-due-t') { const t0 = task(id); if (t0 && t0.due_date && (el.value || '') !== (t0.due_time || '')) patchTask(id, { due_time: el.value || null }); }
    else if (el.id === 'f-doing') patchTask(id, { in_progress: el.checked });
    else if (el.id === 'f-wait') {
      const v = el.value.trim();
      const t = task(id);
      if (v === (t.waiting_for || '')) return;
      patchTask(id, v ? { waiting_for: v } : { waiting_for: '', waiting_until: null });
    }
    else if (el.id === 'f-wait-d') patchTask(id, { waiting_until: el.value || null });
    else if (el.id === 'f-event') { if (el.value !== '__new') patchTask(id, { event_id: el.value ? +el.value : 0 }); }
    else if (el.id === 'f-red') patchTask(id, { red_flag: el.checked });
    else if (el.id === 'f-rec' || el.id === 'f-rec-n' || el.id === 'f-rec-u') changeRecur(id);
    else if (el.id === 'f-desc') patchTask(id, { description: el.value });
    else if (el.id === 'f-title') {
      const v = el.value.trim();
      if (!v) { el.value = task(id).title; return; }
      patchTask(id, { title: v });
    }
  });
  P.addEventListener('input', e => {
    if (e.target.id === 'f-title') fitTitle();
    if (['f-title', 'f-desc', 'f-due', 'f-due-t'].includes(e.target.id) && App.openId) refreshGcal(App.openId);
  });
  P.addEventListener('keydown', e => {
    if (e.target.id === 'f-title' && e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  });
  $('#scrim').addEventListener('click', closePanel);
}

/* ---------- Člověk zadaný jen pro jednu kategorii (kategorie s heslem k projektu) ---------- */
let lpSeq = 0;
/**
 * Malý formulář „Nový člověk jen pro tuhle kategorii“ (jméno, Discord ID, jestli hlavní pachatel, nebo spolupachatel).
 * onAdded(id, role) se zavolá, když je člověk uložený a stav načtený. opts.noList = bez odkazu na seznam lidí.
 */
function localPersonBox(host, catId, onAdded, opts = {}) {
  const c = cat(catId);
  const n = ++lpSeq;
  host.innerHTML = `
    <div class="lp-box">
      <div class="lp-btns">
        <button type="button" class="btn sm" data-lp="open">＋ Nový člověk jen pro tuhle kategorii</button>
        ${opts.noList ? '' : '<button type="button" class="btn sm" data-lp="list">Lidé v kategorii…</button>'}
      </div>
      <div class="lp-form" hidden>
        <input type="text" class="lp-name" maxlength="60" placeholder="Jméno" aria-label="Jméno nového člověka" autocomplete="off">
        <input type="text" class="lp-did" inputmode="numeric" maxlength="25" placeholder="Discord ID (nepovinné)" aria-label="Discord ID (nepovinné)" autocomplete="off">
        <div class="lp-role" role="radiogroup" aria-label="Role na úkolu">
          <label><input type="radio" name="lp-r${n}" value="main" checked> hlavní pachatel</label>
          <label><input type="radio" name="lp-r${n}" value="helper"> spolupachatel</label>
        </div>
        <div class="lp-err" role="alert"></div>
        <div class="lp-acts"><button type="button" class="btn sm" data-lp="cancel">Zrušit</button><button type="button" class="btn sm primary" data-lp="save">Přidat</button></div>
        <p class="hint">Nabízí se jen v kategorii „${esc(c ? c.name : '')}“. S Discord ID mu budou chodit soukromé zprávy (zadání, připomínky smrtolajn).</p>
      </div>
    </div>`;
  const form = $('.lp-form', host), err = $('.lp-err', host);
  const save = async () => {
    const nameEl = $('.lp-name', host), didEl = $('.lp-did', host), btn = $('[data-lp="save"]', host);
    const name = nameEl.value.trim();
    err.textContent = '';
    if (!name) { nameEl.focus(); return; }
    btn.disabled = true;
    try {
      const res = await api('person_save', { name, discord_id: didEl.value.trim(), color: PALETTE[App.s.people.length % PALETTE.length], category_id: catId });
      await loadState();
      nameEl.value = ''; didEl.value = '';
      form.hidden = true;
      await onAdded(res.id, $('input[type=radio]:checked', host).value);
      toast('Člověk je přidaný jen do téhle kategorie.');
    } catch (e) {
      err.textContent = e.message;
    } finally {
      btn.disabled = false;
    }
  };
  host.onclick = e => {
    const b = e.target.closest('[data-lp]');
    if (!b) return;
    if (b.dataset.lp === 'open') { form.hidden = false; $('.lp-name', host).focus(); }
    else if (b.dataset.lp === 'cancel') { form.hidden = true; err.textContent = ''; }
    else if (b.dataset.lp === 'list') openPeopleDialog(catId);
    else if (b.dataset.lp === 'save') save();
  };
  host.onkeydown = e => {
    if (e.key === 'Enter' && e.target.matches('.lp-name, .lp-did')) { e.preventDefault(); e.stopPropagation(); save(); }
  };
}

/* ---------- Dialogy ---------- */
function openDialog(html) {
  const dlg = $('#dlg');
  const tst = $('#toast');
  if (tst && dlg.contains(tst)) document.body.appendChild(tst);   // hláška, která se ve starším prohlížeči přesunula do okna, se nesmí smazat s jeho obsahem
  dlg.innerHTML = `<div class="dlg">${html}</div>`;
  if (!dlg.open) dlg.showModal();
  return dlg;
}
const closeDialog = () => { const d = $('#dlg'); if (d.open) d.close(); };

function personPills(selected, mainId, catId) {
  return peopleFor(null, catId).map(p =>
    `<button type="button" class="pill" data-hp="${p.id}" aria-pressed="${selected.includes(p.id)}" ${p.id === mainId ? 'disabled' : ''}>${avatar(p, false)}${esc(p.name)}</button>`
  ).join('') || `<span class="muted">${App.s.people.length ? 'Nikdo se teď nenabízí (viz „Lidé a Discord“).' : 'Zatím žádní lidé.'}</span>`;
}

/* ---------- Výběr akce (nový úkol, detail úkolu, zápis ze schůzky) ---------- */
const EV_FRESH_DAYS = 30;    // akce skončená dřív než tolik dní se z nabídky sama schová (vybraná akce se ukazuje vždycky, ostatní jdou ukázat zaškrtnutím)
const EV_SEARCH_FROM = 10;   // od tolika akcí se nad výběrem objeví hledání
const evEndDay = e => e.date_to || e.date_from;
const evOver = e => daysUntil(evEndDay(e)) < 0;
const evStale = e => daysUntil(evEndDay(e)) < -EV_FRESH_DAYS;

/* ---------- Upozornění na podobné akce ---------- */
const SIM_WHY = { pack: 'stejný balíček úkolů', name: 'stejný název', similar: 'podobný název' };
const evRangeTxt = e => e.date_to && e.date_to !== e.date_from ? fmtDateTime(e.date_from) + ' – ' + fmtDateTime(e.date_to) : fmtDateTime(e.date_from);

/** Upozornění, že u dřívější (stejné nebo podobné) akce je vyplněné vyhodnocení. `list` je odpověď `event_prior`; `detail` = v detailu akce („Z minula“). */
function similarEventsHtml(list, detail = false) {
  if (!list || !list.length) return '';
  const many = list.length > 1;
  return `<section class="ev-sec ev-prior${detail ? '' : ' ev-sim'}" role="status" aria-live="polite">
    <h4>${detail ? 'Z minula' : (many ? '⚠ Pozor, u podobných akcí už je něco zapsáno' : '⚠ Pozor, u podobné akce už je něco zapsáno')}</h4>
    <p class="hint">${detail ? 'Vyhodnocení dřívějších ročníků téhle akce. Ať se stejná chyba neudělá dvakrát.' : 'Dřív tu někdo vyplnil, co se povedlo a co příště udělat jinak. Mrkni na to dřív, než akci založíš.'}</p>
    ${list.map((q, i) => `<details class="ev-prior-i"${i === 0 || detail ? ' open' : ''}>
      <summary><strong>${esc(q.name)}</strong> <span class="muted">${esc(evRangeTxt(q))}</span>${q.why && !detail ? ` <span class="ev-why">${esc(SIM_WHY[q.why] || '')}</span>` : ''}</summary>
      ${q.retro_good ? `<h5>Co se povedlo</h5><p class="pre">${esc(q.retro_good)}</p>` : ''}
      ${q.retro_next ? `<h5>Co příště</h5><p class="pre">${esc(q.retro_next)}</p>` : ''}</details>`).join('')}</section>`;
}

/** Při psaní názvu nové akce ukazuje upozornění na podobné dřívější akce. `getPack` vrací id balíčku (nebo 0). Vrací funkci, která hledání spustí hned. */
function similarEventsBind(inputId, hostId, getPack) {
  const input = $('#' + inputId);
  if (!input) return () => {};
  let timer = null, seq = 0;
  const run = () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const el = $('#' + inputId), host = $('#' + hostId);
      if (!el || !host) return;   // okno se mezitím zavřelo
      const name = el.value.trim(), pack = getPack ? (getPack() || 0) : 0, mine = ++seq;
      if (name.length < 3 && !pack) { host.innerHTML = ''; return; }
      try {
        const r = await api('event_prior', { name, pack_id: pack });
        const h = $('#' + hostId);
        if (mine === seq && h) h.innerHTML = similarEventsHtml(r.prior || []);
      } catch (e) { /* nic se neděje, jen se upozornění neukáže */ }
    }, 350);
  };
  input.addEventListener('input', run);
  return run;
}

/** HTML výběru akce. `p` je id výběru (select), ostatní prvky mají jeho předponu. `opts.button` = v detailu úkolu se nová akce zakládá hned tlačítkem. */
function eventPickerHtml(p, opts = {}) {
  return `<div class="ev-pick" id="${p}-box">
    <input type="search" id="${p}-q" class="ev-q" placeholder="Hledat akci…" aria-label="Hledat akci" autocomplete="off" hidden>
    <select id="${p}" aria-label="Akce, ke které úkol patří"></select>
    <label class="ev-old" id="${p}-oldl" hidden><input type="checkbox" id="${p}-old"> <span id="${p}-oldt"></span></label>
    <div class="ev-new" id="${p}-new" hidden>
      <label class="l" for="${p}-nn">Název nové akce</label>
      <input type="text" id="${p}-nn" maxlength="120" placeholder="třeba Letní tábor 2027" autocomplete="off">
      <div class="ev-sim-host" id="${p}-sim"></div>
      <div class="ev-new-d">
        <div><label class="l" for="${p}-nf">Začíná</label><input type="date" id="${p}-nf"></div>
        <div><label class="l" for="${p}-nt">Končí <span class="muted">(nepovinné)</span></label><input type="date" id="${p}-nt"></div>
      </div>
      ${opts.button
        ? `<div class="ev-new-b"><button type="button" class="btn sm primary" id="${p}-create">Založit akci a přiřadit</button><button type="button" class="btn sm" id="${p}-cancel">Zrušit</button></div>`
        : '<p class="hint">Akce se založí spolu s úkolem. Balíček úkolů a další podrobnosti k ní doplníš v okně Akce.</p>'}
    </div></div>`;
}

/** Naplní výběr akcí: chystané a probíhající, nedávno skončené, starší (po letech) jen na požádání nebo když je vybraná. */
function eventPickerFill(p, selected) {
  const sel = $('#' + p);
  if (!sel) return;
  const evs = App.s.events || [];
  const q = (($('#' + p + '-q') || {}).value || '').trim().toLowerCase();
  const showOld = !!($('#' + p + '-old') || {}).checked;
  const keep = String(selected === undefined ? sel.value : (selected || ''));
  const match = e => !q || e.name.toLowerCase().includes(q);
  const byStart = (a, b) => a.date_from.localeCompare(b.date_from) || a.id - b.id;
  const byEndDesc = (a, b) => evEndDay(b).localeCompare(evEndDay(a)) || b.id - a.id;
  const live = evs.filter(e => !evOver(e) && match(e)).sort(byStart);
  const fresh = evs.filter(e => evOver(e) && !evStale(e) && match(e)).sort(byEndDesc);
  const stale = evs.filter(e => evStale(e)).sort(byEndDesc);
  const staleShown = stale.filter(e => match(e) && (showOld || q || String(e.id) === keep));
  const opt = e => `<option value="${e.id}">${esc(e.name)} (${esc(fmtDateTime(e.date_from))})</option>`;
  const grp = (label, list) => list.length ? `<optgroup label="${esc(label)}">${list.map(opt).join('')}</optgroup>` : '';
  const years = [...new Set(staleShown.map(e => evEndDay(e).slice(0, 4)))];
  sel.innerHTML = '<option value="">— žádná —</option><option value="__new">＋ Nová akce…</option>'
    + grp('Chystané a probíhající', live) + grp('Skončily nedávno', fresh)
    + years.map(y => grp('Starší · ' + y, staleShown.filter(e => evEndDay(e).startsWith(y)))).join('');
  sel.value = [...sel.options].some(o => o.value === keep) ? keep : '';
  const qEl = $('#' + p + '-q');
  if (qEl) qEl.hidden = evs.length < EV_SEARCH_FROM;
  const oldL = $('#' + p + '-oldl');
  if (oldL) {
    oldL.hidden = !stale.length || !!q;
    $('#' + p + '-oldt').textContent = 'ukázat i akce starší než ' + EV_FRESH_DAYS + ' dní (' + stale.length + ')';
  }
}

/** Zapojí hledání, přepínač starších akcí a formulář „Nová akce…“ (ten se ukáže, když se vybere ＋ Nová akce). */
function eventPickerBind(p, { onCreate } = {}) {
  const box = $('#' + p + '-box');
  if (!box) return;
  const showNew = on => { $('#' + p + '-new').hidden = !on; if (on) $('#' + p + '-nn').focus(); };
  similarEventsBind(p + '-nn', p + '-sim');
  $('#' + p + '-q').oninput = () => eventPickerFill(p);
  $('#' + p + '-old').onchange = () => eventPickerFill(p);
  $('#' + p).addEventListener('change', () => showNew($('#' + p).value === '__new'));
  const cancel = $('#' + p + '-cancel');
  if (cancel) cancel.onclick = () => { $('#' + p).value = ''; showNew(false); $('#' + p).dispatchEvent(new Event('change', { bubbles: true })); };
  const create = $('#' + p + '-create');
  if (create && onCreate) create.onclick = () => onCreate();
}

/** Co je ve výběru akce: { id } (0 = žádná), { create: { name, date_from, date_to } } pro novou akci, nebo { error, focus }. */
function eventPickerRead(p) {
  const v = ($('#' + p) || {}).value || '';
  if (v !== '__new') return { id: +v || 0 };
  const name = $('#' + p + '-nn').value.trim();
  const from = $('#' + p + '-nf').value;
  const to = $('#' + p + '-nt').value || from;
  if (!name) return { error: 'Nová akce potřebuje název.', focus: p + '-nn' };
  if (!from) return { error: 'Nová akce potřebuje datum začátku.', focus: p + '-nf' };
  if (to < from) return { error: 'Akce nemůže skončit dřív, než začne.', focus: p + '-nt' };
  return { create: { name, date_from: from, date_to: to } };
}

/** Založí akci z výběru (jen název a termín, bez balíčku) a vrátí její id; při chybě ukáže hlášku a vrátí 0. */
async function eventPickerCreate(pick, categoryId) {
  try {
    const r = await api('event_create', Object.assign({}, pick.create, { category_id: categoryId || 0 }));
    return r.id;
  } catch (e) {
    toast(e.message, true);
    return 0;
  }
}

function openNewTask(catId, tplId = 0) {
  const cats = App.s.categories.filter(c => !c.solved);   // do vyřešené kategorie se nové úkoly nepřidávají
  const canNewCat = !isRestricted();   // novou kategorii smí založit hlavní heslo a vedoucí (server ji praktikantovi ani projektu nedovolí)
  if (!cats.length && !canNewCat) {
    toast(App.s.categories.length ? 'Všechny kategorie jsou vyřešené. Jednu vrať mezi nevyřešené, nebo založ novou.' : 'Nejdřív založ kategorii.', true);
    return;
  }
  const st = { helpers: [], links: [], tpl: null, color: PALETTE[App.s.categories.length % PALETTE.length], busy: false };
  const dlg = openDialog(`
    <h3>Nový úkol</h3>
    <div id="n-tpl-row" hidden><label class="l" for="n-tpl">Šablona</label><select id="n-tpl"></select><p class="hint" id="n-tpl-info"></p></div>
    <label class="l" for="n-title">Název</label>
    <input type="text" id="n-title" maxlength="300" placeholder="Co je potřeba udělat?">
    <label class="l" for="n-desc">Popis <span class="muted">(nepovinné)</span></label>
    <textarea id="n-desc" rows="3" maxlength="5000" placeholder="Poznámky a podrobnosti…"></textarea>
    <label class="l" for="n-cat">Kategorie</label>
    <select id="n-cat">${cats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}${canNewCat ? '<option value="__new">＋ Nová kategorie…</option>' : ''}</select>
    ${canNewCat ? `<div class="ev-new" id="n-cat-new" hidden>
      <label class="l" for="n-cat-nn">Název nové kategorie</label>
      <input type="text" id="n-cat-nn" maxlength="80" placeholder="např. Tábor, Schůzky, Nákupy…" autocomplete="off">
      <label class="l">Barva</label>
      <div class="swatches" id="n-cat-sw">${colorSwatches(st.color)}</div>
      <p class="hint dlg-err" id="n-cat-err" role="alert"></p>
      <p class="hint">Kategorie se založí spolu s úkolem. Heslo k projektu a další nastavení doplníš později v okně kategorie.</p>
    </div>` : ''}
    <label class="l" for="n-main">Hlavní pachatel</label>
    <select id="n-main"></select>
    <label class="l">Spolupachatelé</label>
    <div class="pills" id="n-helpers"></div>
    <div id="n-lp-row" hidden><label class="l">Nový člověk</label><div id="n-lp"></div></div>
    <label class="l" for="n-due">Smrtolajna</label>
    <div class="due-row"><input type="date" id="n-due">
      <input type="time" id="n-due-t" class="due-time" aria-label="Čas smrtolajny (nepovinný)" title="Čas smrtolajny (nepovinný): přesně v ten čas přijde hlavnímu pachateli i spolupachatelům zpráva na Discord." disabled>
      <button type="button" class="btn sm" id="n-due-tx" title="Smrtolajna bez času" disabled>Bez času</button></div>
    <p class="hint due-hint">Čas není povinný. Když ho vyplníš, přijde přesně v ten čas hlavnímu pachateli i spolupachatelům zpráva na Discord.</p>
    <div id="n-ev-row"${isRestricted() ? ' hidden' : ''}><label class="l" for="n-ev">Akce</label>${eventPickerHtml('n-ev')}</div>
    <label class="l">Odkazy</label>
    <div id="n-links">${linksFieldHtml()}</div>
    <div class="actions"><button class="btn" id="n-cancel">Zrušit</button><button class="btn primary" id="n-ok">Přidat úkol</button></div>`);
  if (catId && cats.some(c => c.id === catId)) $('#n-cat').value = catId;
  else if (!cats.length) $('#n-cat').value = '__new';   // všechny kategorie jsou vyřešené nebo žádná není: úkol má smysl jen s novou
  bindLinks($('#n-links'), () => st.links, links => { st.links = links; });
  drawLinks($('#n-links'), st.links);
  const curCat = () => +$('#n-cat').value || 0;   // 0 = nová kategorie, která ještě nemá id (nabízejí se jen lidé pro všechny kategorie)
  const redraw = () => { $('#n-helpers').innerHTML = personPills(st.helpers, +$('#n-main').value || 0, curCat()); };
  // Hlavní pachatel a spolupachatelé se nabízejí podle vybrané kategorie (lidé jen pro jinou kategorii se vynechají).
  const drawMain = () => {
    const keep = +$('#n-main').value || 0;
    const pool = peopleFor(null, curCat());
    $('#n-main').innerHTML = '<option value="">— Bez pachatele —</option>' + pool.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('');
    $('#n-main').value = pool.some(p => p.id === keep) ? String(keep) : '';
    st.helpers = st.helpers.filter(h => pool.some(p => p.id === h) && h !== (+$('#n-main').value || 0));
  };
  const drawLp = () => {
    const c = cat(curCat());
    const row = $('#n-lp-row');
    row.hidden = !(c && c.has_password) || isRestricted();
    if (row.hidden || row.dataset.cat === String(c.id)) return;
    row.dataset.cat = String(c.id);
    localPersonBox($('#n-lp'), c.id, (id, role) => {
      drawMain();
      if (role === 'main') { $('#n-main').value = String(id); st.helpers = st.helpers.filter(h => h !== id); }
      else if (!st.helpers.includes(id)) st.helpers.push(id);
      redraw();
    }, { noList: true });
  };
  drawMain(); redraw(); drawLp();
  // Šablony (jen vedoucí a superadmin): vybraná šablona doplní název, smrtolajnu a odkazy; podúkoly, popis, red flag a opakování se přidají při založení.
  const syncDueTime = () => {   // čas patří k datu: bez data je vypnutý
    const has = !!$('#n-due').value;
    $('#n-due-t').disabled = !has;
    $('#n-due-tx').disabled = !has || !$('#n-due-t').value;
    if (!has) $('#n-due-t').value = '';
  };
  $('#n-due').addEventListener('input', syncDueTime);
  $('#n-due').addEventListener('change', syncDueTime);
  $('#n-due-t').addEventListener('input', syncDueTime);
  $('#n-due-tx').onclick = () => { $('#n-due-t').value = ''; syncDueTime(); };
  const applyTpl = id => {
    st.tpl = (window.__tpls || []).find(t => t.id === +id) || null;
    const info = $('#n-tpl-info');
    if (!st.tpl) { info.textContent = ''; return; }
    const t = st.tpl;
    if (!$('#n-title').value.trim() || $('#n-title').dataset.fromTpl) { $('#n-title').value = t.title; $('#n-title').dataset.fromTpl = '1'; }
    // Popis šablony se vyplní do pole Popis (jde ještě upravit); ručně napsaný popis se šablonou nepřepíše.
    if (!$('#n-desc').value.trim() || $('#n-desc').dataset.fromTpl) { $('#n-desc').value = t.description || ''; if (t.description) $('#n-desc').dataset.fromTpl = '1'; else delete $('#n-desc').dataset.fromTpl; }
    // Smrtolajna šablony: konkrétní datum v časovém bloku (třeba 30. 9., spočítané serverem), nebo za X dní od založení
    $('#n-due').value = t.due_next ? t.due_next : (t.due_days !== null ? addDays(App.s.today, t.due_days) : '');
    $('#n-due-t').value = $('#n-due').value && t.due_time ? t.due_time : '';
    syncDueTime();
    st.links = (t.links || []).map(l => ({ url: l.url, title: l.title || '' }));
    drawLinks($('#n-links'), st.links);
    info.textContent = 'Přidá se: ' + ([t.subs.length ? 'podúkolů: ' + t.subs.length : '', t.red_flag ? 'red flag' : '', t.recur_every > 0 ? 'opakování ' + recurText(t.recur_every, t.recur_unit) : '', t.due_fixed ? 'smrtolajna ' + fixedLabel(t.due_fixed) : ''].filter(Boolean).join(', ') || 'jen název, popis a odkazy') + '.';
  };
  if (!isRestricted()) {
    const loadTpl = () => Plus.templates().then(list => {
      window.__tpls = list;
      if (!list.length || !$('#n-tpl')) return;
      $('#n-tpl-row').hidden = false;
      $('#n-tpl').innerHTML = '<option value="">— Bez šablony —</option>' + list.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
      $('#n-tpl').onchange = () => applyTpl($('#n-tpl').value);
      if (tplId && list.some(t => t.id === tplId)) { $('#n-tpl').value = String(tplId); applyTpl(tplId); }
    });
    if (typeof Plus !== 'undefined') loadTpl(); else ensureFile('plus.js').then(ok => { if (ok) loadTpl(); });
  }
  if (!isRestricted()) { const evv = evView(); eventPickerFill('n-ev', evv ? String(evv.id) : ''); eventPickerBind('n-ev'); }   // při zúžení na akci se nový úkol rovnou přiřadí k ní
  $('#n-title').addEventListener('input', () => { delete $('#n-title').dataset.fromTpl; });
  $('#n-desc').addEventListener('input', () => { delete $('#n-desc').dataset.fromTpl; });
  const showNewCat = () => {
    const box = $('#n-cat-new');
    if (!box) return;
    const on = $('#n-cat').value === '__new';
    box.hidden = !on;
    if (on) $('#n-cat-nn').focus();
  };
  $('#n-cat').onchange = () => { showNewCat(); drawMain(); redraw(); drawLp(); };
  if ($('#n-cat-sw')) {
    $('#n-cat-sw').onclick = e => {
      const b = e.target.closest('[data-color]');
      if (!b) return;
      st.color = b.dataset.color;
      $('#n-cat-sw').innerHTML = colorSwatches(st.color);
    };
    $('#n-cat-nn').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); $('#n-title').focus(); } };
  }
  showNewCat();
  $('#n-main').onchange = () => { st.helpers = st.helpers.filter(h => h !== +$('#n-main').value); redraw(); };
  $('#n-helpers').onclick = e => {
    const b = e.target.closest('[data-hp]');
    if (!b) return;
    const id = +b.dataset.hp;
    st.helpers = st.helpers.includes(id) ? st.helpers.filter(x => x !== id) : [...st.helpers, id];
    redraw();
  };
  $('#n-cancel').onclick = closeDialog;
  // Enter v názvu úkol založí a rovnou otevře jeho detail k úpravám; tlačítko „Přidat úkol“ jen založí.
  const submit = async (openAfter = false) => {
    if (st.busy) return;
    const title = $('#n-title').value.trim();
    if (!title) { $('#n-title').focus(); return; }
    let newCat = null;
    if ($('#n-cat').value === '__new') {
      const name = $('#n-cat-nn').value.trim();
      const err = $('#n-cat-err');
      err.textContent = '';
      if (!name) { err.textContent = 'Nová kategorie potřebuje název.'; $('#n-cat-nn').focus(); return; }
      const same = App.s.categories.find(c => c.name.trim().toLowerCase() === name.toLowerCase());
      if (same && same.solved) { err.textContent = 'Kategorie „' + same.name + '“ už existuje, ale je vyřešená. Vrať ji mezi nevyřešené, nebo zvol jiný název.'; $('#n-cat-nn').focus(); return; }
      if (same) {   // stejná kategorie už je: místo duplicity se vybere ta stávající
        $('#n-cat').value = String(same.id);
        showNewCat(); drawMain(); redraw(); drawLp();
        toast('Kategorie „' + same.name + '“ už existuje, vybrala se.');
        return;
      }
      newCat = name;
    }
    const pick = isRestricted() ? { id: 0 } : eventPickerRead('n-ev');
    if (pick.error) { toast(pick.error, true); const f = $('#' + pick.focus); if (f) f.focus(); return; }
    let newCatId = 0;
    if (newCat) {   // kategorie se založí jako první: při chybě (offline, chybějící oprávnění) okno zůstane otevřené a chybu ukáže přímo v něm
      st.busy = true;
      $('#n-ok').disabled = true;
      try {
        const r = await api('cat_create', { name: newCat, color: st.color });
        newCatId = r.id;
      } catch (e) {
        st.busy = false;
        $('#n-ok').disabled = false;
        $('#n-cat-err').textContent = e.message || 'Kategorii se nepodařilo založit.';
        return;
      }
      await loadState().catch(() => {});
      render();
    }
    closeDialog();
    const fields = {
      title, category_id: newCatId || +$('#n-cat').value, assignee_id: +$('#n-main').value || null,
      helpers: st.helpers, due_date: $('#n-due').value || null, links: st.links,
    };
    const desc = $('#n-desc').value.trim();
    if (desc) fields.description = desc;
    if (fields.due_date && $('#n-due-t').value) fields.due_time = $('#n-due-t').value;
    if (pick.create) {
      const eid = await eventPickerCreate(pick, fields.category_id);   // nová akce se založí těsně před úkolem; když se nepovede, úkol se nezaloží zbytečně bez ní
      if (!eid) return;
      fields.event_id = eid;
    } else if (pick.id) fields.event_id = pick.id;
    if (st.tpl) {
      const t = st.tpl;
      Object.assign(fields, { subs: t.subs, red_flag: !!t.red_flag, from_template: t.name });
      if (t.recur_every > 0) {
        if (fields.due_date) {
          Object.assign(fields, { recur_every: t.recur_every, recur_unit: t.recur_unit });
          // „29.–31. v měsíci“: řada se počítá od data, které ten den opravdu má (jinak by po krátkém měsíci zůstala na 28.)
          const dm = t.due_fixed && fields.due_date === t.due_next ? /^(?:Y:\d\d-|M:)(\d+)$/.exec(t.due_fixed) : null;
          if (dm && +dm[1] >= 29) fields.recur_day = +dm[1];
        }
        else toast('Šablona se opakuje, ale úkol nemá smrtolajnu, opakování se nezapnulo.', true);
      }
    }
    const id = await createTask(fields);
    if (id && openAfter) openPanel(id);
  };
  $('#n-ok').onclick = () => submit(false);
  $('#n-title').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(true); } };
  $('#n-title').focus();
}

function colorSwatches(current) {
  return PALETTE.map(c => `<button type="button" class="swatch" data-color="${c}" style="background:${c}" aria-pressed="${c.toLowerCase() === String(current).toLowerCase()}" aria-label="Barva ${c}"></button>`).join('');
}

function openCategoryDialog(id) {
  const c = id ? cat(id) : null;
  const st = { color: c ? c.color : PALETTE[App.s.categories.length % PALETTE.length] };
  const others = App.s.categories.filter(x => x.id !== id);
  openDialog(`
    <h3>${c ? 'Upravit kategorii' : 'Nová kategorie'}</h3>
    <label class="l" for="c-name">Název</label>
    <input type="text" id="c-name" maxlength="80" value="${esc(c ? c.name : '')}" placeholder="např. Tábor, Schůzky, Nákupy…">
    <label class="l">Barva</label>
    <div class="swatches" id="c-sw">${colorSwatches(st.color)}</div>
    ${!isRestricted() ? `<label class="l" for="c-pw">Heslo k projektu <span class="muted">(nepovinné)</span></label>
    <div class="pw-row">
      <input type="text" id="c-pw" maxlength="60" value="${esc(c ? c.project_password || '' : '')}" placeholder="bez hesla" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="c-pw-hint">
      <button type="button" class="btn sm" id="c-pw-gen">Vymyslet</button>
    </div>
    <p class="hint" id="c-pw-hint">Kdo se na přihlašovací obrazovce přihlásí tímhle heslem, uvidí jen tuhle kategorii a v ní jen úkoly, které u sebe označíš přepínačem „viditelný s heslem k projektu“. Může je upravovat, odklikávat a komentovat (nové lidi přidávat nemůže, to děláte jen vy vedoucí). Heslo vidí a mění všichni vedoucí, nikdo jiný. Když ho smažeš nebo změníš, ti, kdo ho měli, se hned odhlásí.</p>
    <label class="l" for="c-pm">Heslo k projektu vidí</label>
    <select id="c-pm" aria-describedby="c-pm-hint"><option value="marked">jen úkoly, které označím</option><option value="all">všechny úkoly kategorie (i nové)</option></select>
    <p class="hint" id="c-pm-hint"></p>` : ''}
    ${isRestricted() ? '' : App.s.praktikant_on ? `<label class="l" for="c-prak">Praktikanti vidí</label>
    <select id="c-prak" aria-describedby="c-prak-hint"><option value="tasks">jen úkoly, které označím</option><option value="all">celou kategorii</option></select>
    <p class="hint" id="c-prak-hint">Kdo se přihlásí heslem pro praktikanty, uvidí buď celou tuhle kategorii, nebo jen úkoly, které u sebe označíš přepínačem „viditelný pro praktikanty“. Přepnutí zpět z „celé kategorie“ na „jen úkoly“ začíná od nuly (nic nezůstane označené).</p>`
      : `<p class="hint" id="c-prak-hint">Praktikanty ${isSuper() ? 'zapneš v patičce tlačítkem „Přístupy“' : 'zapíná superadmin v patičce tlačítkem „Přístupy“'}. Potom tu půjde zvolit, co v téhle kategorii uvidí.</p>`}
    <div class="dlg-err" id="c-err" role="alert"></div>
    ${c ? `<div id="c-del-box" style="margin-top:22px;padding-top:14px;border-top:1px solid var(--line)">
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <button class="btn sm" id="c-solve" title="Vyřešená kategorie se skryje, nenabízí se při zakládání nového úkolu, nepřipomínají se v ní smrtolajny a lidé s heslem k projektu nebo pro praktikanty ji neuvidí">${c.solved ? 'Vrátit mezi nevyřešené' : '✓ Označit jako vyřešenou'}</button>
        ${isRestricted() ? '' : '<button class="btn sm" id="c-tpl" title="Z úkolů téhle kategorie se udělá šablona celé kategorie: smrtolajny se zapamatují jako den a měsíc, takže se dají každý rok založit znovu (třeba Tábor 2027 → Tábor 2028)">🗂️ Uložit jako šablonu kategorie</button>'}
        ${isRestricted() ? '' : '<button class="btn sm" id="c-import" title="Jednorázově naimportovat úkoly ze souboru CSV do téhle kategorie" aria-label="Importovat úkoly z CSV">📥</button>'}
        <button class="btn sm" id="c-hide" title="Skrytá kategorie zmizí z přehledu; úkoly se dál počítají i připomínají">${c.hidden ? 'Zase zobrazit kategorii' : 'Skrýt kategorii'}</button>
        <button class="btn danger sm" id="c-del" ${others.length ? '' : 'disabled title="Poslední kategorii nelze smazat"'}>Smazat kategorii…</button></div>
      <p class="hint">Smazanou kategorii (i s úkoly) najdeš dole v „Smazané“ a půjde obnovit.</p></div>` : ''}
    <div class="actions"><button class="btn" id="c-cancel">Zrušit</button><button class="btn primary" id="c-ok">${c ? 'Uložit' : 'Přidat kategorii'}</button></div>`);
  $('#c-sw').onclick = e => {
    const b = e.target.closest('[data-color]');
    if (!b) return;
    st.color = b.dataset.color;
    $('#c-sw').innerHTML = colorSwatches(st.color);
  };
  $('#c-cancel').onclick = closeDialog;
  if ($('#c-prak')) $('#c-prak').value = c && c.praktikant_mode === 'all' ? 'all' : 'tasks';
  if ($('#c-pm')) {
    $('#c-pm').value = c && c.project_mode === 'all' ? 'all' : 'marked';
    // Nápověda říká, kolik úkolů heslo k projektu zrovna uvidí (označené / všechny nehotové i hotové v kategorii).
    const pmHint = () => {
      const all = $('#c-pm').value === 'all';
      const mine = c ? App.s.tasks.filter(t => t.category_id === c.id) : [];
      const marked = mine.filter(t => t.shared).length;
      const hasPw = !!$('#c-pw').value.trim();
      $('#c-pm').disabled = !hasPw;
      $('#c-pm-hint').textContent = !hasPw
        ? 'Nejdřív nastav heslo k projektu, pak tu půjde zvolit, co uvidí.'
        : all
          ? 'Kdo se přihlásí heslem k projektu, uvidí všechny úkoly téhle kategorie, i ty, které teprve vzniknou (třeba z balíčku akce nebo ze šablony)' + (c ? ' – teď ' + mine.length + '.' : '.') + ' Přepínač „viditelný s heslem k projektu“ u úkolů pak nemá význam; po přepnutí zpět na „jen označené“ se začíná od nuly.'
          : 'Kdo se přihlásí heslem k projektu, uvidí jen úkoly označené přepínačem „viditelný s heslem k projektu“' + (c ? ' – teď ' + marked + ' z ' + mine.length + '. Úkoly vzniklé z balíčku akce, šablony nebo hromadně označené nejsou, takže projekt bez označení neuvidí nic.' : '. Úkoly vzniklé z balíčku akce, šablony nebo hromadně označené nejsou.');
    };
    $('#c-pm').onchange = pmHint;
    $('#c-pw').addEventListener('input', pmHint);
    pmHint();
  }
  if ($('#c-pw-gen')) $('#c-pw-gen').onclick = () => {
    $('#c-pw').value = randomPassword();
    $('#c-pw').focus();
  };
  const submit = async () => {
    const name = $('#c-name').value.trim();
    const pw = $('#c-pw') ? $('#c-pw').value.trim() : null;   // hesla k projektům nastavují všichni vedoucí
    const err = $('#c-err');
    err.textContent = '';
    if (!name) { $('#c-name').focus(); return; }
    // Heslo kontroluje server (délka, shoda s hlavním heslem, duplicita): chyba se ukáže tady a okno zůstane otevřené.
    try {
      if (c) {
        const body = { id, name, color: st.color };
        if (pw !== null && pw !== (c.project_password || '')) body.project_password = pw;
        if ($('#c-prak') && $('#c-prak').value !== (c.praktikant_mode || 'tasks')) body.praktikant_mode = $('#c-prak').value;
        if ($('#c-pm') && pw !== '' && $('#c-pm').value !== (c.project_mode || 'marked')) body.project_mode = $('#c-pm').value;
        await api('cat_update', body);
      } else {
        const body = { name, color: st.color };
        if (pw !== null) body.project_password = pw;
        if ($('#c-prak') && $('#c-prak').value === 'all') body.praktikant_mode = 'all';
        if ($('#c-pm') && pw && $('#c-pm').value === 'all') body.project_mode = 'all';
        await api('cat_create', body);
      }
    } catch (e) { err.textContent = e.message; return; }
    closeDialog();
    await loadState().catch(() => {});
    render();
  };
  $('#c-ok').onclick = submit;
  $('#c-name').onkeydown = e => { if (e.key === 'Enter') submit(); };
  if ($('#c-pw')) $('#c-pw').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  $('#c-name').focus();
  $('#c-name').select();

  const solve = $('#c-solve');
  if (solve) solve.onclick = async () => {
    closeDialog();
    c.solved = !c.solved;
    if (c.solved && App.qaCat === c.id) App.qaCat = null;
    render();
    toast(c.solved ? 'Kategorie je vyřešená a skrytá. Zobrazíš ji zaškrtnutím „Vyřešené kategorie“ nahoře.' : 'Kategorie je zase mezi nevyřešenými.');
    await act('cat_update', { id, solved: c.solved });
  };

  const cimp = $('#c-import');
  if (cimp) cimp.onclick = () => { closeDialog(); withFile('import.js', () => CsvImport.open(id)); };

  const ctpl = $('#c-tpl');
  if (ctpl) ctpl.onclick = () => withFile('katsab.js', () => Katsab.fromCategory(id));

  const hide = $('#c-hide');
  if (hide) hide.onclick = async () => {
    closeDialog();
    c.hidden = !c.hidden;
    render();
    toast(c.hidden ? 'Kategorie je skrytá. Zobrazíš ji zaškrtnutím „Skryté kategorie“ nahoře.' : 'Kategorie je zase vidět.');
    await act('cat_update', { id, hidden: c.hidden });
  };

  const del = $('#c-del');
  if (del) del.onclick = () => {
    const n = App.s.tasks.filter(t => t.category_id === id).length;
    const word = DELETE_CONFIRM_WORD;
    const noun = n === 1 ? 'úkol' : (n >= 2 && n <= 4 ? 'úkoly' : 'úkolů');
    $('#c-del-box').innerHTML = `
      <div style="margin-bottom:8px"><strong>${n ? `V kategorii ${n === 1 ? 'je' : (n <= 4 ? 'jsou' : 'je')} ${n} ${noun}.` : 'Kategorie je prázdná.'}</strong></div>
      ${n ? `<select id="c-move" style="margin-bottom:10px" aria-label="Co se má stát s úkoly">
        ${others.map(o => `<option value="${o.id}">Přesunout úkoly do: ${esc(o.name)}</option>`).join('')}
        <option value="0">Smazat i úkoly</option></select>` : ''}
      <div id="c-del-act"></div>`;

    const doDelete = async (to, confirmWord) => {
      closeDialog();
      const body = { id, move_to: to };
      if (confirmWord !== undefined) body.confirm = confirmWord;
      const res = await act('cat_delete', body, { reload: true });
      render();
      if (res) toast('Kategorie je v „Smazané“ dole na stránce, odkud ji můžeš vrátit.');
    };

    // Dole se ukáže buď běžné tlačítko (úkoly se přesunou / kategorie je prázdná),
    // nebo – u volby „Smazat i úkoly“ – pole, do kterého se musí napsat potvrzovací slovo.
    const drawAct = () => {
      const act_ = $('#c-del-act');
      const to = n ? +$('#c-move').value : 0;
      if (n && to === 0) {
        act_.innerHTML = `
          <div id="c-confirm" style="padding:12px 14px;border:2px solid var(--pink-ink);border-radius:12px;background:#fff">
            <p style="margin:0 0 9px"><strong>Úkoly (${n}) se smažou nenávratně.</strong>
              Pro potvrzení napiš slovo <strong>${word}</strong> a klikni na OK.</p>
            <div style="display:flex;gap:10px;align-items:center">
              <input type="text" id="c-word" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"
                placeholder="${word}" aria-label="Potvrzovací slovo" style="flex:1">
              <button class="btn danger" id="c-del-ok" type="button" disabled>OK</button>
            </div>
          </div>`;
        const input = $('#c-word'), ok = $('#c-del-ok');
        const valid = () => input.value.trim().toLowerCase() === word;
        input.oninput = () => { ok.disabled = !valid(); };
        input.onkeydown = e => {
          if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (valid()) ok.click(); }
        };
        ok.onclick = () => { if (valid()) doDelete(0, input.value.trim()); };
        input.focus();
      } else {
        act_.innerHTML = '<button class="btn danger" id="c-del2" type="button">Opravdu smazat kategorii</button>';
        $('#c-del2').onclick = () => doDelete(to);
      }
    };
    if (n) $('#c-move').onchange = drawAct;
    drawAct();
  };
}

/* ---------- Lidé a Discord ---------- */
/** Jeden řádek člověka. o.admin = smí ho odebrat a poslat zkušební zprávu (s heslem k projektu ne). */
function personRow(p, o = {}) {
  // Vedoucí (o.leader) smí jen: u sebe zapnout / vypnout soukromé zprávy, lidem jen pro kategorii změnit jméno a barvu a odebrat je.
  // Discord ID, „nabízet“ a společné lidi mění jen superadmin.
  const lead  = !!o.leader;
  const local = p.category_id != null;
  const self  = lead && Number(me().person_id) === p.id;
  const edit  = !lead || local;
  const dmOk  = !lead || self;
  const lock  = (ok, tip) => (ok ? '' : ` disabled title="${tip}"`);
  const canTest = !!o.admin && !lead;
  const canDel  = !!o.admin && (!lead || local);
  return `
    <div class="person-row${p.offered ? '' : ' not-offered'}${lead ? ' is-lead' : ''}" data-pid="${p.id}">
      <input type="color" value="${esc(p.color)}" data-f="color" title="Barva"${edit ? '' : ' disabled'}>
      <input type="text" value="${esc(p.name)}" data-f="name" placeholder="Jméno" maxlength="60"${edit ? '' : ' readonly'}>
      <input type="text" value="${esc(p.discord_id)}" data-f="discord_id" placeholder="${lead ? 'bez Discord ID' : 'Discord ID (např. 123456789012345678)'}" inputmode="numeric"${lead ? ' readonly title="Discord ID mění jen superadmin"' : ''}>
      <span class="pp-actions">
        <label class="dm-switch" title="${lead ? 'Nabízení lidí nastavuje superadmin.' : 'Nabízet tohoto člověka jako hlavního pachatele a spolupachatele u nových úkolů. Vypnutý zůstane u úkolů, kde už je, jen se nenabízí dál.'}">
          <input type="checkbox" data-f="offered" aria-label="Nabízet ${esc(p.name)} u nových úkolů"${p.offered ? ' checked' : ''}${lock(!lead, 'Nabízení lidí nastavuje superadmin.')}>
          <span class="sw" aria-hidden="true"></span><span class="sw-t">nabízet?</span>
        </label>
        <label class="dm-switch" title="${dmOk ? 'Posílat tomuto člověku soukromé zprávy na Discord (zadání úkolu, připomínky smrtolajn, oslavy)' : 'Soukromé zprávy si nastavuje každý jen u sebe (nebo superadmin).'}">
          <input type="checkbox" data-f="dm_enabled" aria-label="Soukromé zprávy na Discord pro ${esc(p.name)}"${p.dm_enabled ? ' checked' : ''}${lock(dmOk, 'Soukromé zprávy si nastavuje každý jen u sebe (nebo superadmin).')}>
          <span class="sw" aria-hidden="true"></span><span class="sw-t">DM</span>
        </label>
        <label class="dm-switch" title="${dmOk ? 'Každý týden dostaneš soukromě přehled „co hoří“: co je po smrtolajně, co hoří tenhle týden a na co se čeká.' : 'Týdenní přehled si zapíná každý vedoucí sám u sebe (nebo superadmin).'}">
          <input type="checkbox" data-f="weekly" aria-label="Týdenní přehled „co hoří“ pro ${esc(p.name)}"${p.weekly ? ' checked' : ''}${lock(dmOk, 'Týdenní přehled si zapíná každý vedoucí sám u sebe (nebo superadmin).')}>
          <span class="sw" aria-hidden="true"></span><span class="sw-t">týdně</span>
        </label>
        ${self ? '<button class="btn sm" data-p="weekly-now" title="Pošle ti přehled „co hoří“ hned, jako zkoušku">Přehled teď</button>' : ''}
        ${canTest ? '<button class="btn sm" data-p="test" title="Poslat zkušební zprávu na Discord (pošle se i při vypnutých DM)">Test DM</button>' : ''}
        ${canDel ? '<button class="icon-btn" data-p="del" title="Odebrat" aria-label="Odebrat">✕</button>' : ''}
      </span>
    </div>`;
}

/* ---------- Přístupy: heslo pro praktikanty (jen správce) ---------- */
const PW_WORDS = ['komar', 'ohnisko', 'borovice', 'rosnicka', 'kamenak', 'mlzna', 'potucek', 'vysivka', 'hajnik', 'stezka', 'letokruh', 'sysel', 'pramen', 'kapradi', 'ostruzina', 'zaba'];
function randomPassword() {
  const r = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
  return PW_WORDS[r(PW_WORDS.length)] + '-' + PW_WORDS[r(PW_WORDS.length)] + '-' + (10 + r(90));
}

function openAccessDialog() {
  if (isRestricted()) return;
  const cur = App.s.praktikant_password || '';
  const cz = (n, one, few, many) => n + ' ' + (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  const overview = cur ? `<h4 class="pp-cat acc-h">Co praktikanti vidí</h4>
    <ul class="acc-ov">${App.s.categories.map(c => {
      const n = App.s.tasks.filter(t => t.category_id === c.id && t.praktikant_shared).length;
      const what = c.praktikant_mode === 'all' ? 'celou kategorii' : n ? cz(n, 'vybraný úkol', 'vybrané úkoly', 'vybraných úkolů') : 'nic';
      return `<li style="--cat:${esc(c.color)}"><span class="tr-dot"></span><span>${esc(c.name)}</span><span class="muted">${what}</span></li>`;
    }).join('')}</ul>` : '';
  openDialog(`
    <h3>Přístupy</h3>
    <p class="hint" style="margin-top:0">Na přihlašovací obrazovce jsou tři pole, vyplní se jen to heslo, které člověk má:</p>
    <ul class="acc-roles">
      <li><strong>Hlavní heslo</strong> – vidí a smí všechno (včetně statistik a smazaných). Nastavuje se v souboru <code>config.php</code>.</li>
      <li><strong>Heslo pro praktikanty</strong> – nastavíš ho tady. Praktikant uvidí jen to, co mu zpřístupníš: v úpravě kategorie buď celou kategorii, nebo u jednotlivých úkolů přepínačem „viditelný pro praktikanty“. Úkoly smí odklikávat a upravovat (název, popis, termín, odkazy), ale nesmí měnit řešitele, kategorie ani nic mazat.</li>
      <li><strong>Heslo k projektu</strong> – každá kategorie může mít vlastní (v úpravě kategorie). Kdo ho zná, uvidí jen tu jednu kategorii a v ní jen úkoly označené pro projekt. Úkoly smí odklikávat a upravovat, lidi přidávat ne.</li>
    </ul>
    <label class="l" for="a-pw">Heslo pro praktikanty</label>
    <div class="pw-row">
      <input type="text" id="a-pw" maxlength="60" value="${esc(cur)}" placeholder="bez hesla = role Praktikant je vypnutá" autocomplete="off" autocapitalize="off" spellcheck="false" aria-describedby="a-hint">
      <button type="button" class="btn sm" id="a-gen">Vymyslet</button>
    </div>
    <p class="hint" id="a-hint">Heslo vidíš jen ty (po přihlášení hlavním heslem). Když ho změníš, praktikanti se hned odhlásí a přihlásí se novým. Když ho smažeš, role se vypne a všechno, co jsi praktikantům zpřístupnil:a, se vrátí do výchozího stavu (nic nesvítí).</p>
    <div class="dlg-err" id="a-err" role="alert"></div>
    ${overview}
    <div class="actions"><button class="btn" id="a-cancel">Zavřít</button><button class="btn primary" id="a-ok">Uložit</button></div>`);
  $('#a-cancel').onclick = closeDialog;
  $('#a-gen').onclick = () => { $('#a-pw').value = randomPassword(); $('#a-pw').focus(); };
  let confirmOff = false;
  const submit = async () => {
    const pw = $('#a-pw').value.trim(), err = $('#a-err'), ok = $('#a-ok');
    err.textContent = '';
    if (pw === cur) return closeDialog();
    // Vypnutí role maže nastavení viditelnosti, proto až na druhé kliknutí.
    if (pw === '' && cur && !confirmOff) {
      confirmOff = true;
      err.textContent = 'Opravdu vypnout? Praktikanti se odhlásí a nastavení viditelnosti se zruší. Klikni na „Uložit“ ještě jednou.';
      return;
    }
    ok.disabled = true;
    try {
      await api('praktikant_set', { password: pw });
    } catch (e) { err.textContent = e.message; ok.disabled = false; confirmOff = false; return; }
    closeDialog();
    await loadState().catch(() => {});
    render();
    toast(pw ? (cur ? 'Heslo pro praktikanty je změněné.' : 'Praktikanti mají heslo. Teď jim zpřístupni kategorie nebo úkoly.') : 'Role Praktikant je vypnutá.');
  };
  $('#a-ok').onclick = submit;
  $('#a-pw').oninput = () => { confirmOff = false; $('#a-err').textContent = ''; };
  $('#a-pw').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  $('#a-pw').focus();
}

/** Hromadné promazání: statistiky / hotové úkoly / všechny úkoly. Server ho provede jen s hlavním heslem a předtím uloží zálohu databáze. */
function openWipeDialog() {
  if (isRestricted()) return;
  const done = App.s.tasks.filter(t => t.completed_at).length;
  const nd = (App.s.done_total || 0) + App.s.tasks.filter(t => t.completed_at && !t.counted).length;
  const opts = [
    ['stats', 'Jen statistiky a počítadlo', `Vynuluje „Co jsme všechno napáchali“ (teď ${nd}), historii splnění ve statistikách a oslavené milníky. Úkoly zůstanou, jak jsou (i ty hotové, jen se nebudou počítat).`],
    ['done', 'Statistiky a všechny hotové úkoly', `Navíc nenávratně smaže všechny splněné úkoly (teď ${done} viditelných, k tomu ty ve „Smazaných“). Nehotové úkoly zůstanou.`],
    ['all', 'Úplně všechny úkoly a statistiky', 'Smaže všechny úkoly (i nehotové a ze „Smazaných“) a kategorie z koše. Kategorie, lidé, hesla a nastavení zůstanou.'],
  ];
  openDialog(`
    <h3>Promazat data</h3>
    <p class="hint" style="margin-top:0">Vyber, co se má smazat. Před promazáním se na serveru uloží záloha databáze (složka <code>data/</code>), z aplikace se ale smazané vrátit nedá.</p>
    <div class="wipe-opts" role="radiogroup" aria-label="Co promazat">${opts.map(([v, h, d], i) =>
      `<label class="wipe-opt"><input type="radio" name="w-scope" value="${v}"${i === 0 ? ' checked' : ''}><span><strong>${h}</strong><small>${d}</small></span></label>`).join('')}</div>
    <label class="l" for="w-pw">Hlavní heslo (správce)</label>
    <input type="password" id="w-pw" maxlength="200" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="pro potvrzení zadej hlavní heslo">
    <div class="dlg-err" id="w-err" role="alert"></div>
    <div class="actions"><button class="btn" id="w-cancel">Zrušit</button><button class="btn danger" id="w-ok">Promazat</button></div>`);
  $('#w-cancel').onclick = closeDialog;
  const submit = async () => {
    const err = $('#w-err'), ok = $('#w-ok'), pw = $('#w-pw');
    const scope = ($('input[name="w-scope"]:checked') || {}).value;
    err.textContent = '';
    if (!pw.value) { err.textContent = 'Zadej hlavní heslo.'; pw.focus(); return; }
    ok.disabled = true;
    try {
      const res = await api('data_reset', { scope, password: pw.value });
      pw.value = '';
      closeDialog();
      closePanel();
      await loadState().catch(() => {});
      render();
      toast('Hotovo, data jsou promazaná.' + (res.backup ? ' Záloha: data/' + res.backup : ' Zálohu se vytvořit nepodařilo.'));
    } catch (e) {
      err.textContent = e.message;
      ok.disabled = false;
      pw.value = '';
      pw.focus();
    }
  };
  $('#w-ok').onclick = submit;
  $('#w-pw').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } };
  $('#w-pw').focus();
}

/** scope = id kategorie → jen lidé zadaní pro ni; jinak všichni, lidé jen pro kategorii zvlášť pod nadpisem kategorie. (Jen správce.) */
function peopleRows(scope) {
  if (scope) {
    const list = App.s.people.filter(p => p.category_id === scope);
    return list.length ? list.map(p => personRow(p, { admin: true, leader: isLeader() })).join('') : '<p class="muted">V téhle kategorii zatím nikdo zvlášť zadaný není.</p>';
  }
  const globals = App.s.people.filter(p => p.category_id == null);
  let html = globals.length ? globals.map(p => personRow(p, { admin: true, leader: isLeader() })).join('')
    : '<p class="muted">Zatím tu nikdo není. Přidej prvního člověka tlačítkem níže.</p>';
  App.s.categories.forEach(c => {
    const list = App.s.people.filter(p => p.category_id === c.id);
    if (list.length) html += `<h4 class="pp-cat" style="--cat:${esc(c.color)}"><span class="tr-dot"></span>Jen v kategorii „${esc(c.name)}“</h4>` + list.map(p => personRow(p, { admin: true, leader: isLeader() })).join('');
  });
  return html;
}

/** Jméno pro nového člověka, které se v kategorii (nebo mezi globálními) ještě nepoužilo. */
function newPersonName(catId) {
  const used = new Set(App.s.people.filter(p => (p.category_id || null) === (catId || null)).map(p => p.name.trim().toLowerCase()));
  let name = 'Nový člověk', i = 1;
  while (used.has(name.toLowerCase())) name = 'Nový člověk ' + (++i);
  return name;
}

function openPeopleDialog(scope) {
  if (isRestricted()) return;          // lidi spravuje jen správce (hlavní heslo)
  scope = Number.isInteger(scope) && scope > 0 ? scope : 0;
  const sc = scope ? cat(scope) : null;
  const d = App.s.discord;
  const pwCats = App.s.categories.filter(c => c.has_password);
  const dlg = openDialog(sc ? `
    <h3>Lidé v kategorii „${esc(sc.name)}“</h3>
    <p class="hint" style="margin-top:0">Tihle lidé se nabízejí jen v téhle kategorii. Ostatní lidé (zadaní pro celý systém) tu nejsou.</p>
    <div id="pp-rows">${peopleRows(scope)}</div>
    <div style="margin-top:12px"><button class="btn" id="pp-add">＋ Přidat člověka</button></div>
    ${isLeader() ? '<p class="hint">Discord ID těmhle lidem doplňuje superadmin.</p>' : ''}
    <p class="hint"${isLeader() ? ' hidden' : ''}>Discord ID zjistíš tak, že v Discordu zapneš <em>Nastavení → Pokročilé → Vývojářský režim</em>, pak klikneš pravým tlačítkem na uživatele a zvolíš <em>Kopírovat ID uživatele</em>. Zprávy přijdou jen tomu, kdo s botem sdílí server.</p>
    <div class="actions"><button class="btn primary" id="pp-close">Hotovo</button></div>` : `
    <h3>Lidé a Discord</h3>
    ${isLeader() ? `<p class="hint" style="margin-top:0">Jako vedoucí si tu můžeš u sebe vypnout nebo zapnout soukromé zprávy z Discordu (přepínač <strong>DM</strong> u svého jména) a přidat člověka jen pro jednu kategorii. Discord ID, nabízení lidí a společné lidi nastavuje superadmin.</p>` : ''}
    <div id="pp-rows">${peopleRows(0)}</div>
    ${isLeader() ? '' : '<div style="margin-top:12px"><button class="btn" id="pp-add">＋ Přidat člověka</button></div>'}
    ${pwCats.length ? `<div class="pp-add-cat"><select id="pp-cat" aria-label="Kategorie">${pwCats.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select>
      <button class="btn" id="pp-add-cat" title="Takový člověk se nabízí jen v jedné kategorii (té s heslem k projektu)">＋ Přidat člověka jen pro kategorii</button></div>` : ''}
    <p class="hint"${isLeader() ? ' hidden' : ''}>Discord ID zjistíš tak, že v Discordu zapneš <em>Nastavení → Pokročilé → Vývojářský režim</em>, pak klikneš pravým tlačítkem na uživatele a zvolíš <em>Kopírovat ID uživatele</em>. Zprávy přijdou jen tomu, kdo s botem sdílí server.</p>
    <p class="hint"><strong>DM</strong> je přepínač soukromých zpráv: když je vypnutý, člověk nedostává žádné soukromé zprávy od úkolníčku (zadání úkolu, připomínky smrtolajn, oslavy). Do společného kanálu se zprávy posílají dál.</p>
    <p class="hint"><strong>nabízet?</strong> určuje, jestli se člověk objevuje ve výběru hlavního pachatele a spolupachatelů. Když je vypnuté, zůstane u úkolů, kde už je, ale u dalších se nenabízí – dokud ho zase nezapneš.</p>
    <p class="hint"><strong>Jen pro kategorii:</strong> lidi, které přidáš (ty nebo kdokoli s heslem k projektu) přímo v kategorii s heslem, se nabízejí jen v ní. Najdeš je tady pod názvem kategorie.</p>
    <h3 style="margin-top:22px;font-size:17px">Stav propojení</h3>
    <div class="status-line"><span class="dot-status ${d.dm ? 'on' : ''}"></span> Soukromé zprávy pachatelům (bot): <strong>${d.dm ? 'nastaveno' : 'nenastaveno'}</strong></div>
    <div class="status-line"><span class="dot-status ${d.channel ? 'on' : ''}"></span> Společný kanál: <strong>${d.channel ? 'nastaven' : 'nenastaven'}</strong>
      ${d.channel ? '<button class="btn sm" id="pp-test-ch" style="margin-left:auto">Test kanálu</button>' : ''}</div>
    ${d.dm && d.channel ? '' : '<p class="hint">Token bota a kanál se nastavují v souboru <code>config.php</code> na serveru.</p>'}
    <div class="actions"><button class="btn primary" id="pp-close">Hotovo</button></div>`);

  const redraw = () => { $('#pp-rows').innerHTML = peopleRows(scope); };
  $('#pp-close').onclick = closeDialog;
  const addPerson = async catId => {
    const colour = PALETTE[App.s.people.length % PALETTE.length];
    const body = { name: newPersonName(catId), discord_id: '', color: colour };
    if (catId) body.category_id = catId;
    const res = await act('person_save', body);
    if (!res) return;
    await loadState();
    redraw();
    render();
    const row = $(`[data-pid="${res.id}"] [data-f="name"]`);
    if (row) { row.focus(); row.select(); }
  };
  if ($('#pp-add')) $('#pp-add').onclick = () => addPerson(scope);
  const addCat = $('#pp-add-cat');
  if (addCat) addCat.onclick = () => addPerson(+$('#pp-cat').value);

  const rows = $('#pp-rows');
  rows.addEventListener('change', async e => {
    const row = e.target.closest('[data-pid]');
    if (!row) return;
    const id = +row.dataset.pid;
    const dmOn = $('[data-f="dm_enabled"]', row).checked;
    const offered = $('[data-f="offered"]', row).checked;
    if (isLeader() && !e.target.matches('[data-f="dm_enabled"], [data-f="weekly"], [data-f="name"], [data-f="color"]')) return;   // víc vedoucí měnit nesmí (server by to odmítl)
    const body = {
      id,
      name: $('[data-f="name"]', row).value,
      discord_id: $('[data-f="discord_id"]', row).value.trim(),
      color: $('[data-f="color"]', row).value,
      dm_enabled: dmOn,
      weekly: $('[data-f="weekly"]', row).checked,
      offered,
    };
    const res = await act('person_save', body);
    await loadState();
    if (res) toast(e.target.dataset.f === 'dm_enabled'
      ? (dmOn ? 'Soukromé zprávy zapnuty.' : 'Soukromé zprávy vypnuty.')
      : e.target.dataset.f === 'weekly'
        ? ($('[data-f="weekly"]', row).checked ? 'Týdenní přehled zapnutý.' + (dmOn ? '' : ' Chodí soukromou zprávou, tak si zapni i DM.') : 'Týdenní přehled vypnutý.')
      : e.target.dataset.f === 'offered'
        ? (offered ? 'Člověk se zase nabízí u nových úkolů.' : 'Člověk se už nenabízí u nových úkolů (u starých zůstává).')
        : 'Uloženo');
    redraw();
    render();
  });
  rows.addEventListener('click', async e => {
    const b = e.target.closest('[data-p]');
    if (!b) return;
    const id = +b.closest('[data-pid]').dataset.pid;
    if (b.dataset.p === 'del') {
      const p = person(id);
      if (!confirm('Odebrat „' + p.name + '“? Z úkolů zmizí jako pachatel i spolupachatel (statistiky mu zůstanou).')) return;
      await act('person_delete', { id });
      await loadState();
      redraw();
      render();
    } else if (b.dataset.p === 'weekly-now') {
      b.disabled = true;
      const res = await act('weekly_now', {});
      b.disabled = false;
      if (res) toast('Přehled „co hoří“ je na cestě do tvých soukromých zpráv.');
    } else if (b.dataset.p === 'test') {
      b.disabled = true;
      const res = await act('discord_test', { kind: 'dm', person_id: id });
      b.disabled = false;
      if (res) toast('Zkušební zpráva odeslána.');
    }
  });
  const tc = $('#pp-test-ch');
  if (tc) tc.onclick = async () => {
    tc.disabled = true;
    const res = await act('discord_test', { kind: 'channel' });
    tc.disabled = false;
    if (res) toast('Zkušební zpráva odeslána do kanálu.');
  };
}

/* ---------- Smazané (koš) ---------- */
async function openTrash() {
  let data;
  try { data = await api('trash'); } catch (e) { toast(e.message, true); return; }
  const V = { onlyDone: false };
  const dlg = openDialog('<div class="trash" id="tr-root"></div>');
  const root = $('#tr-root', dlg);
  const n = (k, one, few, many) => k + ' ' + (k === 1 ? one : k >= 2 && k <= 4 ? few : many);

  const taskLine = (t, inCat) => `
    <li class="tr-task${t.completed_at ? ' done' : ''}" data-tid="${t.id}">
      <span class="tr-mark" title="${t.completed_at ? 'Vyřešený úkol (ve statistikách se počítá dál)' : 'Nehotový úkol'}">${t.completed_at ? '✓' : '○'}</span>
      <span class="tr-t"><span class="tr-title">${esc(t.title)}</span>
        <small>${[inCat ? '' : (t.category_name ? esc(t.category_name) : ''),
          t.completed_at ? 'vyřešeno ' + fmtDateTime(t.completed_at) : 'nehotový',
          t.who.length ? esc(t.who.join(', ')) : '', 'smazáno ' + fmtDateTime(t.deleted_at)].filter(Boolean).join(' · ')}</small></span>
      <span class="tr-acts">
        ${inCat && data.live_categories.length ? `<select data-to aria-label="Obnovit do kategorie">${data.live_categories.map(c => `<option value="${c.id}">do: ${esc(c.name)}</option>`).join('')}</select>` : ''}
        <button type="button" class="btn sm" data-tr="restore-task">Obnovit</button>
        <button type="button" class="btn sm danger" data-tr="purge-task" title="Smazat navždy">Navždy</button>
      </span>
    </li>`;

  const paint = () => {
    const keep = t => !V.onlyDone || t.completed_at;
    const cats = data.categories;
    const loose = data.tasks.filter(keep);
    const catHtml = cats.map(c => {
      const done = c.tasks.filter(t => t.completed_at).length;
      const list = c.tasks.filter(keep);
      return `<section class="tr-cat" data-cid="${c.id}" style="--cat:${esc(c.color)}">
        <div class="tr-cat-head"><span class="tr-dot"></span><strong>${esc(c.name)}</strong>
          <small>smazáno ${fmtDateTime(c.deleted_at)} · ${n(c.tasks.length, 'úkol', 'úkoly', 'úkolů')}${c.tasks.length ? `, z toho ${done} vyřešených` : ''}</small>
          <span class="tr-acts">
            <button type="button" class="btn sm" data-tr="restore-cat" title="Vrátí kategorii i úkoly, které se smazaly spolu s ní">Obnovit kategorii</button>
            <button type="button" class="btn sm danger" data-tr="purge-cat">Navždy…</button></span></div>
        ${c.tasks.length ? `<details${V.onlyDone || done ? ' open' : ''}><summary>Úkoly v kategorii (${list.length}${list.length !== c.tasks.length ? ' z ' + c.tasks.length : ''})</summary>
          <ul class="tr-list">${list.map(t => taskLine(t, true)).join('') || '<li class="muted tr-none">Žádný vyřešený úkol.</li>'}</ul></details>` : ''}
      </section>`;
    }).join('');
    root.innerHTML = `
      <div class="st-head"><h3>Smazané</h3><span class="spacer"></span>
        <label class="check-inline"><input type="checkbox" id="tr-done"${V.onlyDone ? ' checked' : ''}> Jen vyřešené</label></div>
      <p class="hint" style="margin-top:0">Smazané kategorie a úkoly se jen schovají a odsud je můžeš vrátit. Vyřešené úkoly se ve statistikách počítají dál, i když jsou smazané nebo je smazaná jejich kategorie. Nevyřešené smazané se nepočítají.</p>
      ${cats.length ? `<h4 class="tr-h">Smazané kategorie (${cats.length})</h4>${catHtml}` : ''}
      ${data.tasks.length ? `<h4 class="tr-h">Smazané úkoly (${data.tasks.length})</h4><ul class="tr-list">${loose.map(t => taskLine(t, false)).join('') || '<li class="muted tr-none">Žádný vyřešený úkol.</li>'}</ul>` : ''}
      ${!cats.length && !data.tasks.length ? '<div class="st-empty">Koš je prázdný. Co smažeš, najdeš tady.</div>' : ''}
      <div class="actions"><button class="btn primary" id="tr-close" type="button">Hotovo</button></div>`;
  };
  const refresh = async () => {
    data = await api('trash');
    await loadState();
    paint();
    render();
  };

  root.addEventListener('change', e => { if (e.target.id === 'tr-done') { V.onlyDone = e.target.checked; paint(); } });
  root.addEventListener('click', async e => {
    if (e.target.closest('#tr-close')) return closeDialog();
    const b = e.target.closest('[data-tr]');
    if (!b) return;
    const li = b.closest('[data-tid]'), sec = b.closest('[data-cid]');
    const tid = li ? +li.dataset.tid : 0, cid = sec ? +sec.dataset.cid : 0;
    try {
      switch (b.dataset.tr) {
        case 'restore-task': {
          const sel = li.querySelector('[data-to]');
          await api('task_restore', sel ? { id: tid, category_id: +sel.value } : { id: tid });
          toast('Úkol je zpět.');
          break;
        }
        case 'purge-task':
          if (!confirm('Smazat úkol navždy?\nNepůjde vrátit. Pokud je vyřešený, zůstane ve statistikách.')) return;
          await api('task_purge', { id: tid });
          toast('Úkol je smazaný navždy.');
          break;
        case 'restore-cat':
          await api('cat_restore', { id: cid });
          toast('Kategorie je zpět (bez hesla k projektu).');
          break;
        case 'purge-cat': {
          const c = data.categories.find(x => x.id === cid);
          const body = { id: cid };
          if (c.tasks.length) {
            const w = prompt('Kategorie „' + c.name + '“ se smaže i s ' + n(c.tasks.length, 'úkolem', 'úkoly', 'úkoly') + ' navždy.\nPro potvrzení napiš slovo ' + DELETE_CONFIRM_WORD + ':');
            if (w === null) return;
            body.confirm = w.trim();
          } else if (!confirm('Smazat kategorii „' + c.name + '“ navždy?')) return;
          await api('cat_purge', body);
          toast('Kategorie je smazaná navždy.');
          break;
        }
      }
      await refresh();
    } catch (err) {
      toast(err.message, true);
    }
  });
  paint();
}

/* ---------- Horní lišta na telefonu ----------
 * Lišta s tlačítky a filtry zabírala na telefonu třetinu až polovinu obrazovky a nescrolluje se (rolují jen úkoly pod ní).
 * Na telefonu proto zůstane nahoře jen značka, „＋ Úkol“ a tlačítko Víc, pod ní přepínač Seznam/Nástěnka a hledání.
 * Ostatní tlačítka a filtry se schovají za tlačítko Víc. Rozměry řeší extra.css; na počítači tlačítko Víc není vidět a nic se nemění. */
(() => {
  const bar = document.querySelector('.topbar'), row = bar && bar.querySelector('.tb-main');
  if (!bar || !row || document.getElementById('tb-more')) return;
  const btn = document.createElement('button');
  btn.type = 'button'; btn.id = 'tb-more'; btn.className = 'btn tb-more';
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', 'Další tlačítka a filtry');
  btn.innerHTML = '<span aria-hidden="true">☰</span> Víc<i class="tb-dot" id="tb-dot" hidden></i>';
  row.appendChild(btn);
  const set = open => { bar.classList.toggle('tb-open', open); btn.setAttribute('aria-expanded', open ? 'true' : 'false'); };
  btn.addEventListener('click', () => set(!bar.classList.contains('tb-open')));
  // po použití tlačítka z nabídky se nabídka sama zavře (otevřelo se okno)
  row.addEventListener('click', e => { if (e.target.closest('#btn-people, #btn-cat, #btn-logout')) set(false); });
  // tečka u tlačítka ukazuje, že je za ním zapnutý filtr (jiný pachatel, skryté hotové)
  const dot = () => {
    const p = document.getElementById('flt-person');
    const on = !!((p && p.value && p.value !== 'all') || bar.querySelector('.tb-filters input[type="checkbox"]:checked'));
    const el = document.getElementById('tb-dot');
    if (el) el.hidden = !on;
  };
  bar.addEventListener('change', dot);
  bar.addEventListener('input', dot);
  setInterval(dot, 1500);   // filtry se při přihlášení vracejí z uloženého nastavení
  dot();
})();
