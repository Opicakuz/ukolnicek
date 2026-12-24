/* Úkolníček – jádro: stav, API, pomocné funkce */
'use strict';

const $  = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => Array.from(el.querySelectorAll(s));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Samo-dotažení souborů ----------
 * index.php si lidé upravují po svém. Když v něm chybí řádky pro novější soubory (extra.css, milestone.js,
 * stats.js, specials.js, nirvana.js, celebrate.js, hlasky.js), stránka by měla „mrtvá“ a nestylovaná tlačítka. Proto si je dotáhneme sami. */
const ASSET_V = (() => {
  const m = String((document.currentScript && document.currentScript.src) || '').match(/[?&]v=([^&]+)/);
  return m ? m[1] : String(Date.now());
})();

if (!document.querySelector('link[rel="stylesheet"][href*="extra.css"]')) {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = 'assets/extra.css?v=' + ASSET_V;
  document.head.appendChild(l);
}

const _scriptLoads = {};
const FILE_READY = {   // jak poznáme, že je soubor načtený (jména z globálního rozsahu)
  'milestone.js': () => typeof Milestone !== 'undefined',
  'stats.js':     () => typeof Stats !== 'undefined',
  'nirvana.js':   () => typeof Nirvana !== 'undefined',
  'specials.js':  () => typeof Specials !== 'undefined',
  'celebrate.js': () => typeof celebrate === 'function',
  'hlasky.js':    () => typeof HLASKY !== 'undefined',
  'comments.js':  () => typeof Comments !== 'undefined',
  'leaders.js':   () => typeof Leaders !== 'undefined',
  'plus.js':      () => typeof Plus !== 'undefined',
  'pwa.js':       () => typeof Pwa !== 'undefined',
  'akce.js':      () => typeof Akce !== 'undefined',
  'agenda.js':    () => typeof Agenda !== 'undefined',
  'katsab.js':    () => typeof Katsab !== 'undefined',
  'import.js':    () => typeof CsvImport !== 'undefined',
  'offline.js':   () => typeof Offline !== 'undefined',
};
const fileReady = name => { try { return !!FILE_READY[name](); } catch (e) { return false; } };   // soubor, který při načtení spadl, se tváří jako nenačtený

/** Zajistí, že je soubor z assets/ načtený (jen jednou). Vrací true/false. */
async function ensureFile(name) {
  if (fileReady(name)) return true;
  if (!_scriptLoads[name]) {
    _scriptLoads[name] = new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = 'assets/' + name + '?v=' + ASSET_V;
      el.onload = resolve;
      el.onerror = () => { delete _scriptLoads[name]; reject(new Error('chybí')); };
      document.head.appendChild(el);
    });
  }
  try { await _scriptLoads[name]; } catch (e) { return false; }
  return fileReady(name);
}

/** Spustí funkci z doplňkového souboru; když soubor na serveru chybí, řekne to srozumitelně. */
async function withFile(name, fn) {
  if (await ensureFile(name)) return fn();
  toast('Na serveru chybí soubor assets/' + name + '. Nahraj celou složku assets z poslední aktualizace.', true);
}

/* Barvy kategorií a lidí – paleta z grafického manuálu Titia (+ pár doplňkových odstínů z jeho ukázek). */
const PALETTE = ['#377D69', '#1E9646', '#AFCD32', '#FFFA00', '#F07832', '#E62355', '#A8353A', '#00A5E5', '#A0DFDF', '#2B2B2B'];

/** Text na barevné ploše: bílý, nebo tmavý – podle toho, který se čte líp. */
const INK = '#1b2a25';
function lum(hex) {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
function inkOn(hex) {
  if (!/^#[0-9a-f]{6}$/i.test(String(hex))) return '#fff';
  const L = lum(hex);
  return 1.05 / (L + 0.05) >= (L + 0.05) / (lum(INK) + 0.05) ? '#fff' : INK;
}

const App = {
  s: null,          // data ze serveru
  csrf: '',
  openId: null,     // otevřený detail úkolu
  panelPushed: false, // detail má vlastní záznam v historii prohlížeče (tlačítko Zpět ho zavře)
  qaCat: null,      // kategorie s otevřeným rychlým přidáním
  dragging: false,
  saving: {},       // id úkolu -> počet rozdělaných ukládání
  ui: UI_DEFAULT_FN(),   // zobrazení; po přihlášení se načte zapamatované zobrazení daného účtu (applyPrefs)
};

/** Výchozí zobrazení. collapsed / hidden: id kategorie → sbalená / skrytá (jen pro tento účet). */
function UI_DEFAULT_FN() {
  return { view: 'list', person: 'all', hideDone: false, showHidden: false, showSolved: false, menFold: false, onlyDoing: false, onlyRed: false, myFold: false, event: 'all', q: '', collapsed: {}, hidden: {} };
}

/* ---------- Zvuk: vypnutí zůstane nastálo ---------- */
// Ztlumení si pamatuje server u účtu (platí na všech zařízeních a přežije vymazání prohlížeče) a prohlížeč jako rychlou kopii.
// Zapnout se zvuk dá jedině znovu tlačítkem (v patičce, nebo v pozdravu po přihlášení).
const SOUND_KEY = 'uk-sound';
function soundMuted() { try { return localStorage.getItem(SOUND_KEY) === 'off'; } catch (e) { return false; } }
function rememberMuted(m) { try { localStorage.setItem(SOUND_KEY, m ? 'off' : 'on'); } catch (e) { /* ignoruj */ } }
/** Zapne / vypne zvuk oslav a pozdravu a uloží to k účtu. */
async function setSoundPref(on) {
  rememberMuted(!on);
  if (await ensureFile('milestone.js')) Milestone.setSound(on);
  App.ui.muted = !on;
  saveUi();
}

/** Nastaví zobrazení podle toho, co si tenhle účet zapamatoval na serveru (nebo podle starší paměti prohlížeče). */
function applyPrefs(prefs) {
  let src = prefs;
  if (!src) {
    try { src = JSON.parse(localStorage.getItem('uk-ui') || 'null'); } catch (e) { src = null; }   // starší verze si zobrazení pamatovala jen v prohlížeči
  }
  const u = Object.assign(UI_DEFAULT_FN(), src && typeof src === 'object' ? src : {});
  if (typeof u.muted === 'boolean') rememberMuted(u.muted);   // co je uložené u účtu, má přednost před tím, co je v prohlížeči
  u.q = '';
  u.collapsed = Object.assign({}, u.collapsed || {});
  u.hidden = Object.assign({}, u.hidden || {});
  App.ui = u;
}

/** Sbalení a skrytí kategorií je zobrazení jen pro tenhle účet: přepíše výchozí hodnoty ze serveru. */
function overlayCats() {
  if (!App.s) return;
  const u = App.ui;
  (App.s.categories || []).forEach(c => {
    if (u.collapsed && String(c.id) in u.collapsed) c.collapsed = !!u.collapsed[c.id];
    if (u.hidden && String(c.id) in u.hidden) c.hidden = !!u.hidden[c.id];
  });
}

let prefsTimer = null;
function prefsPayload() {
  const u = App.ui;
  return { prefs: { view: u.view, person: u.person, hideDone: u.hideDone, showHidden: u.showHidden, showSolved: u.showSolved, menFold: !!u.menFold, onlyDoing: !!u.onlyDoing, onlyRed: !!u.onlyRed, myFold: !!u.myFold, event: String(u.event || 'all'),
    muted: soundMuted(), collapsed: u.collapsed, hidden: u.hidden } };
}
/** Uloží zobrazení na server (s malou prodlevou, ať se neposílá každé kliknutí zvlášť). */
function saveUi() {
  clearTimeout(prefsTimer);
  prefsTimer = setTimeout(flushUi, 700);
}
async function flushUi() {
  if (prefsTimer === null) return;
  clearTimeout(prefsTimer);
  prefsTimer = null;
  if (!App.s) return;
  try { await api('prefs_set', prefsPayload()); } catch (e) { /* zobrazení se příště uloží znovu, nic se neděje */ }
}
// Zavření stránky (nebo přepnutí na jinou kartu či aplikaci) těsně po kliknutí: čekající uložení odešleme ještě teď.
function flushUiNow() {
  if (prefsTimer === null || !App.s) return;
  clearTimeout(prefsTimer);
  prefsTimer = null;
  try {
    fetch('api.php?action=prefs_set', { method: 'POST', keepalive: true, credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-CSRF': App.csrf }, body: JSON.stringify(prefsPayload()) });
  } catch (e) { /* nevadí */ }
}
window.addEventListener('pagehide', flushUiNow);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushUiNow(); });

/* ---------- API ---------- */
/**
 * Změny úkolů (Offline.queueable) mají své ID operace. Když se spojení přeruší (nebo už čekají starší změny), zařadí se do fronty
 * v zařízení a odešlou se po připojení; server díky ID pozná, co už proběhlo, a nic neprovede dvakrát.
 */
async function api(action, body) {
  const O = typeof Offline !== 'undefined' ? Offline : null;
  const q = !!(O && body !== undefined && O.queueable(action));
  const opId = q ? O.newOp() : '';
  if (q && O.holds()) return O.enqueue(action, body, opId);   // starší změny jsou ještě ve frontě, pořadí se musí zachovat
  for (let tries = 0; ; tries++) {
    const opt = { credentials: 'same-origin' };
    if (body !== undefined) {
      opt.method = 'POST';
      const form = typeof FormData !== 'undefined' && body instanceof FormData;   // nahrání souboru (fotka): prohlížeč sám doplní typ a hranici
      opt.headers = form ? { 'X-CSRF': App.csrf } : { 'Content-Type': 'application/json', 'X-CSRF': App.csrf };
      if (opId) opt.headers['X-Op-Id'] = opId;
      opt.body = form ? body : JSON.stringify(body);
    }
    let ctl = null, to = 0;
    if (q && typeof AbortController !== 'undefined') {   // pomalé spojení nesmí aplikaci zablokovat; změna se pak zopakuje se stejným ID
      ctl = new AbortController();
      opt.signal = ctl.signal;
      to = setTimeout(() => ctl.abort(), 15000);
    }
    let r, data = {};
    try {
      r = await fetch('api.php?action=' + action, opt);
      data = await r.json().catch(() => ({}));
    } catch (e) {
      // Přesměrování na přihlášení Cloudflare prohlížeč u fetch() hlásí jako obyčejnou chybu sítě. Než se to bere jako offline, ověří se, jestli to není odhlášení.
      if (navigator.onLine !== false && tries < 3 && await Wall.probe() === 'wall') {
        if (await Wall.blocked(action, body)) continue;
      }
      if (O) O.lost();
      if (q) return O.enqueue(action, body, opId);
      const err = new Error(O ? 'Jsi offline, tohle jde jen s připojením k internetu.' : 'Server není dostupný.');
      err.offline = true;
      throw err;
    } finally { clearTimeout(to); }
    if (Wall.isWall(r, data)) {
      // Požadavek zastavil Cloudflare dřív, než došel k aplikaci, takže ho po novém přihlášení jde bezpečně odeslat znovu.
      if (tries < 2 && await Wall.blocked(action, body)) continue;
      const err = new Error('Cloudflare požadavek zablokoval (403), i když je přihlášení v pořádku. Zkus údaje upravit (třeba bez zvláštních znaků), nebo napiš správci.');
      err.cf = true;
      throw err;
    }
    if (O) O.alive();
    if (r.status === 401 && action !== 'login') {
      const res = q && !/změnilo/i.test(data.error || '') ? await O.enqueue(action, body, opId) : null;   // po novém přihlášení se změna odešle
      showLogin();
      const changed = /změnilo/i.test(data.error || '');   // správce změnil nebo zrušil heslo k projektu / pro praktikanty
      if (changed) { const e = $('#login-err'); if (e) e.textContent = data.error; }
      if (res) return res;
      throw new Error(changed ? data.error : 'Přihlášení vypršelo.');
    }
    if (!r.ok) {
      const err = new Error(data.error || 'Chyba (' + r.status + ')');
      if (Array.isArray(data.fields)) err.fields = data.fields;   // přihlášení: která pole mají špatné heslo
      throw err;
    }
    return data;
  }
}

/* ---------- Odhlášení z Cloudflare Access ----------
 * Když přihlášení do Cloudflare Access vyprší, požadavky na api.php už k aplikaci nedojdou: Cloudflare vrátí 403 (HTML stránku, ne JSON)
 * nebo přesměruje na přihlášení. Chyby samotné aplikace mají vždycky JSON s `error`, takže 403 bez něj je zeď Cloudflare.
 * Člověku se ukáže „Chyba připojení“ s tlačítkem, které zkopíruje, co měl rozepsané. Teprve potom se odemkne „Obnovit stránku“. */
const Wall = (() => {
  let dlg = null, waiters = [], copied = false;
  const reqs = [];   // co se zrovna neodeslalo (kvůli zkopírování)
  const NAMES = { title: 'Název', name: 'Název', description: 'Popis', text: 'Text', body: 'Text', note: 'Poznámka', due_date: 'Smrtolajna', due_time: 'Čas smrtolajny' };

  const isWall = (r, data) => !!r && r.status === 403 && !(data && typeof data.error === 'string' && data.error);

  /** Zkouška spojení bez následování přesměrování: 'wall' = Cloudflare chce přihlášení, 'ok' = server odpovídá, 'net' = nedostupný. */
  async function probe() {
    let ctl = null, to = 0;
    const opt = { cache: 'no-store', credentials: 'same-origin', redirect: 'manual' };
    if (typeof AbortController !== 'undefined') { ctl = new AbortController(); opt.signal = ctl.signal; to = setTimeout(() => ctl.abort(), 6000); }
    try {
      const r = await fetch('api.php?action=ping', opt);
      if (r.type === 'opaqueredirect') return 'wall';
      if (r.status === 403) { const d = await r.json().catch(() => null); return d && d.error ? 'ok' : 'wall'; }
      return 'ok';
    } catch (e) { return 'net'; } finally { clearTimeout(to); }
  }

  const labelOf = el => {
    let l = el.id ? document.querySelector('label[for="' + (window.CSS && CSS.escape ? CSS.escape(el.id) : el.id) + '"]') : null;
    if (!l) l = el.closest('label');
    let s = l ? l.textContent : '';
    s = (s || el.getAttribute('aria-label') || el.placeholder || el.name || '').replace(/\s+/g, ' ').trim();
    return s.length > 60 ? s.slice(0, 57) + '…' : s;
  };

  /** Texty z otevřených oken a detailu úkolu (to, co člověk vyplnil) a z neodeslaných požadavků. */
  function collect() {
    const lines = [], seen = new Set();
    const push = (k, v) => { v = String(v ?? '').trim(); if (!v || seen.has(v)) return; seen.add(v); lines.push((k ? k + ': ' : '') + v); };
    const hosts = $$('dialog[open]:not(#wall), #panel').filter(h => h.tagName === 'DIALOG' || (!h.hidden && App.openId && h.getClientRects().length > 0));
    hosts.forEach(h => $$('input, textarea', h).forEach(el => {
      if (el.disabled || el.readOnly || el.type === 'password' || el.type === 'hidden' || /^(checkbox|radio|button|submit|file|range|color)$/.test(el.type)) return;
      push(labelOf(el), el.value);
    }));
    reqs.forEach(b => {
      Object.keys(NAMES).forEach(k => { if (typeof b[k] === 'string' || typeof b[k] === 'number') push(NAMES[k], b[k]); });
      if (Array.isArray(b.subs)) push('Podúkoly', b.subs.map(s => typeof s === 'string' ? s : (s && s.text) || '').filter(Boolean).join('; '));
      if (Array.isArray(b.links)) push('Odkazy', b.links.map(l => (l && l.url) || '').filter(Boolean).join(' '));
    });
    return lines.join('\n');
  }

  function build() {
    const d = document.createElement('dialog');
    d.id = 'wall';
    d.className = 'wall';
    d.setAttribute('aria-labelledby', 'wall-h');
    d.innerHTML = `<div class="dlg">
      <h3 id="wall-h">Chyba připojení</h3>
      <p>Spojení se serverem se nepovedlo, protože přihlášení do Cloudflare vypršelo. Poslední akce se neuložila.</p>
      <div id="wall-keep">
        <p class="wall-must"><strong>Nejdřív si zkopíruj do schránky, co máš vyplněné, a teprve potom obnov stránku.</strong> Jinak o to přijdeš.</p>
        <textarea id="wall-data" readonly rows="6" aria-label="Údaje z formuláře"></textarea>
      </div>
      <p class="hint" id="wall-q" hidden></p>
      <p class="hint dlg-err" id="wall-msg" role="alert"></p>
      <div class="actions wall-act">
        <button type="button" class="btn primary" id="wall-copy">Zkopírovat moje údaje</button>
        <a class="btn" id="wall-login" target="_blank" rel="noopener">Přihlásit se v nové kartě</a>
        <button type="button" class="btn" id="wall-retry">Přihlášeno, zkusit znovu</button>
        <button type="button" class="btn danger" id="wall-reload" disabled>Obnovit stránku</button>
      </div></div>`;
    document.body.appendChild(d);
    d.addEventListener('cancel', e => e.preventDefault());   // Esc okno nezavře: bez zkopírování a obnovení se z něj nejde
    $('#wall-login', d).href = location.href.split('#')[0];
    $('#wall-reload', d).onclick = () => location.reload();
    $('#wall-copy', d).onclick = async () => {
      const ta = $('#wall-data', d), msg = $('#wall-msg', d);
      let ok = false;
      try { await navigator.clipboard.writeText(ta.value); ok = true; } catch (e) { /* zkusí se starý způsob */ }
      if (!ok) { try { ta.focus(); ta.select(); ok = document.execCommand('copy'); } catch (e) { ok = false; } }
      copied = true;
      msg.className = ok ? 'hint dlg-err ok' : 'hint dlg-err';
      msg.textContent = ok ? 'Zkopírováno do schránky. Teď můžeš obnovit stránku.' : 'Do schránky se to nepovedlo, označ text výš a zkopíruj ho ručně (Ctrl+C). Pak obnov stránku.';
      $('#wall-reload', d).disabled = false;
    };
    $('#wall-retry', d).onclick = async () => {
      const b = $('#wall-retry', d), msg = $('#wall-msg', d);
      b.disabled = true;
      const s = await probe();
      b.disabled = false;
      if (s === 'ok') { close(true); toast('Spojení je zpět.'); return; }
      msg.className = 'hint dlg-err';
      msg.textContent = s === 'wall' ? 'Pořád to nejde: přihlášení do Cloudflare ještě neproběhlo. Přihlas se v nové kartě a zkus to znovu.' : 'Server teď není dostupný.';
    };
    return d;
  }

  function close(ok) {
    if (dlg && dlg.open) dlg.close();
    const w = waiters; waiters = [];
    w.forEach(f => f(!!ok));
    reqs.length = 0;
  }

  /** Ukáže okno (je-li už otevřené, jen doplní údaje). */
  function show() {
    if (!dlg) dlg = build();
    const data = collect();
    const keep = $('#wall-keep', dlg), ta = $('#wall-data', dlg), q = $('#wall-q', dlg);
    const waiting = typeof Offline !== 'undefined' && Offline.pending && Offline.pending() > 0;
    ta.value = data;
    keep.hidden = !data;
    $('#wall-copy', dlg).hidden = !data;
    q.hidden = !(waiting || !data);
    q.textContent = waiting ? 'Změny, které čekají v zařízení, se neztratí a odešlou se po přihlášení.' : 'Nic rozepsaného tu není, stránku můžeš rovnou obnovit.';
    if (!dlg.open) { copied = false; $('#wall-msg', dlg).textContent = ''; $('#wall-reload', dlg).disabled = !!data; dlg.showModal(); }
    else if (data && !copied) $('#wall-reload', dlg).disabled = true;
    return dlg;
  }

  /** Požadavek zastavilo odhlášení. Odesílání (POST) počká v okně na nové přihlášení a pak se zopakuje, čtení jen ukáže chybu. */
  function blocked(action, body) {
    if (body !== undefined) reqs.push(body);
    show();
    if (body === undefined) { const e = new Error('Chyba připojení: přihlášení do Cloudflare vypršelo. Obnov stránku.'); e.cf = true; return Promise.reject(e); }
    return new Promise(res => waiters.push(res));
  }

  /** Vedlejší zjištění (offline fronta, zkouška spojení): jen ukázat okno. */
  const notice = () => { show(); };

  return { isWall, probe, blocked, notice, isOpen: () => !!(dlg && dlg.open) };
})();

let toastTimer;
/**
 * Hláška dole na obrazovce. Otevřené okno (<dialog>) leží ve vrchní vrstvě prohlížeče a obyčejný prvek by byl pod ním, proto je hláška
 * „popover“ (vrchní vrstva taky, a ta později zobrazená je nahoře). Ve starších prohlížečích bez popoveru se hláška přesune do otevřeného okna.
 */
function toastHide(t) {
  t.hidden = true;
  try { if (t.hidePopover && t.matches(':popover-open')) t.hidePopover(); } catch (e) { /* už je schovaná */ }
  if (t.parentNode !== document.body) document.body.appendChild(t);
}

function toast(msg, err = false) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = err ? 'err' : '';
  t.hidden = false;
  if (typeof t.showPopover === 'function') {
    try {
      if (!t.hasAttribute('popover')) t.setAttribute('popover', 'manual');
      if (t.matches(':popover-open')) t.hidePopover();   // znovu zobrazená se zařadí nad okno, které se otevřelo po ní
      t.showPopover();
    } catch (e) { /* bez popoveru platí přesun do okna níž */ }
  } else {
    const dlg = document.querySelector('dialog[open]');
    if (dlg && t.parentNode !== dlg) dlg.appendChild(t);
    else if (!dlg && t.parentNode !== document.body) document.body.appendChild(t);
  }
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastHide(t), err ? 6000 : 2400);
}

/** Zavolá akci a při chybě ukáže hlášku a stáhne čerstvá data. */
/** Slovo, které se musí napsat před smazáním kategorie spolu s jejími úkoly (server to vynucuje také). */
const DELETE_CONFIRM_WORD = 'kahlua';

async function act(action, body, { reload = false } = {}) {
  try {
    const res = await api(action, body);
    if (reload) await loadState();
    return res;
  } catch (e) {
    toast(e.message, true);
    await loadState().catch(() => {});
    return null;
  }
}

/* ---------- Data ---------- */
const person = id => App.s.people.find(p => p.id === id) || null;
const cat    = id => App.s.categories.find(c => c.id === id) || null;
const task   = id => App.s.tasks.find(t => t.id === id) || null;

function initials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts.length === 1 ? parts[0].slice(0, 2) : parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

function avatar(p, title = true) {
  if (!p) return '<span class="av none" title="Bez pachatele">+</span>';
  return `<span class="av" style="background:${esc(p.color)};color:${inkOn(p.color)}"${title ? ` title="${esc(p.name)}"` : ''}>${esc(initials(p.name))}</span>`;
}

/* ---------- Odkazy ---------- */
/* Drobné ikony (stejný styl jako ostatní: obrys, zaoblené konce) */
const ico = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  intern:  ico('<path d="M2 9l10-5 10 5-10 5L2 9z"/><path d="M6 11.5V16c0 1.4 2.7 3 6 3s6-1.6 6-3v-4.5M22 9v6"/>'),
  stats:   ico('<path d="M5 20v-7M11 20V5M17 20V10M3 20h18"/>'),
  trash:   ico('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>'),
  soundOn: ico('<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/>'),
  soundOff: ico('<path d="M4 9v6h4l5 4V5L8 9H4z"/><path d="M17 9l5 6M22 9l-5 6"/>'),
  eye:     ico('<path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  eyeOff:  ico('<path d="M3 3l18 18M10.6 5.1A9.7 9.7 0 0 1 12 5c6 0 10 7 10 7a17 17 0 0 1-3.2 4M6.5 6.6A17 17 0 0 0 2 12s4 7 10 7a9.5 9.5 0 0 0 4.3-1M9.9 9.9a3 3 0 0 0 4.2 4.2"/>'),
  moon:    ico('<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>'),
  key:     ico('<circle cx="8" cy="15" r="4"/><path d="M11 12l9-9M16 7l3 3M14 9l2 2"/>'),
  done:    ico('<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.7 2.7L16 9.5"/>'),
  reset:   ico('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>'),
  comment: ico('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>'),
  at:      ico('<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/>'),
  users:   ico('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14a6.5 6.5 0 0 1 3.5 6"/>'),
  pin:     ico('<path d="M9 4h6l-1 5 3 3v2H7v-2l3-3-1-5zM12 14v7"/>'),
  flag:    ico('<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>'),
  doing:   ico('<path d="M14 4l6 6-9 9H5v-6l9-9z"/><path d="M12 6l6 6"/>'),
  photo:   ico('<path d="M4 8h3l1.6-2.5h6.8L17 8h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z"/><circle cx="12" cy="13" r="3.6"/>'),
  subs:    ico('<rect x="3.5" y="4" width="5" height="5" rx="1.2"/><path d="M5 6.6l1 1 1.6-2M12 7h8.5M12 17h8.5"/><rect x="3.5" y="14.5" width="5" height="5" rx="1.2"/>'),
  repeat:  ico('<path d="M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3"/>'),
  cal:     ico('<rect x="3.5" y="5" width="17" height="15.5" rx="2.5"/><path d="M8 3v4M16 3v4M3.5 10h17"/>'),
  tpl:     ico('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 13h7M9 17h7"/>'),
  phone:   ico('<rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/>'),
  hist:    ico('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7.5V12l3 2"/>'),
  me:      ico('<circle cx="12" cy="8" r="3.8"/><path d="M4.5 21a7.5 7.5 0 0 1 15 0"/>'),
  event:   ico('<path d="M3 20h18M5 20l7-15 7 15M9.5 20l2.5-5.5 2.5 5.5"/>'),
  minutes: ico('<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5M9 12.5l1.2 1.2 2-2.4M9 17.5l1.2 1.2 2-2.4M14 13h2M14 18h2"/>'),
  handover: ico('<path d="M3 8h13l-3-3M21 16H8l3 3"/>'),
  discord: ico('<path d="M5 6.5C7 5 9 4.5 9 4.5l.6 1.2a11 11 0 0 1 4.8 0L15 4.5s2 .5 4 2c1.7 3 2.2 6.3 1.8 10-1.5 1.1-3 1.8-4.5 2.2l-1-1.7M5 6.5c-1.7 3-2.2 6.3-1.8 10 1.5 1.1 3 1.8 4.5 2.2l1-1.7"/><circle cx="9.3" cy="12" r="1.2"/><circle cx="14.7" cy="12" r="1.2"/>'),
};

const LINK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.2 1.2"/><path d="M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.2-1.2"/></svg>';

/**
 * Zkontroluje a upraví adresu odkazu (stejná pravidla jako na serveru): jen http/https,
 * „oddiltitio.cz/grafika“ dostane https://. Vrací adresu, nebo null.
 */
function normUrl(raw) {
  let u = String(raw || '').trim();
  if (!u || u.length > 2000 || /[\s<>"`\u0000-\u001f\u007f]/.test(u)) return null;
  const hadScheme = /^https?:\/\//i.test(u);
  if (!hadScheme) {
    if (/^[a-z][a-z0-9+.\-]*:/i.test(u) && !/^[^\/\s:?#]+:\d+(?:[\/?#]|$)/.test(u)) return null;   // javascript:, mailto:, data: …
    u = 'https://' + u.replace(/^\/+/, '');
  }
  let url;
  try { url = new URL(u); } catch (e) { return null; }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || !url.hostname) return null;
  if (!hadScheme && !url.hostname.includes('.') && url.hostname !== 'localhost') return null;   // holé slovo není adresa
  return u;
}

/** Do href smí jen http(s) – cokoli jiného (i kdyby se nějak dostalo do dat) se nepoužije. */
const safeHref = u => (/^https?:\/\//i.test(String(u)) ? String(u) : '#');

/** Popisek odkazu: {t: hlavní řádek, h: drobný řádek pod ním}. */
function linkLabel(l) {
  let host = '', rest = '';
  try {
    const u = new URL(l.url);
    host = u.hostname.replace(/^www\./, '');
    rest = (u.pathname + u.search).replace(/^\/$/, '');
  } catch (e) { host = String(l.url); }
  if (l.title) return { t: l.title, h: host };
  return { t: host, h: rest };
}

function matchesFilter(t) {
  const u = App.ui;
  if (u.hideDone && t.completed_at) return false;
  if (u.onlyDoing && !t.in_progress) return false;   // jen úkoly, u kterých páchání dobra probíhá
  if (u.onlyRed && !t.red_flag) return false;        // jen červeně označené (red flag)
  if (u.event && u.event !== 'all') {                // filtr podle akce: 'none' = úkoly bez akce, číslo = jen úkoly té akce
    if (u.event === 'none') { if (t.event_id) return false; }
    else if (t.event_id !== +u.event) return false;
  }
  if (u.person === 'none') { if (t.assignee_id || t.helpers.length) return false; }
  else if (u.person !== 'all') {
    const id = +u.person;
    if (t.assignee_id !== id && !t.helpers.includes(id)) return false;
  }
  if (u.q) {
    const q = u.q.toLowerCase();
    const inLinks = (t.links || []).some(l => l.title.toLowerCase().includes(q) || l.url.toLowerCase().includes(q));
    if (!(t.title.toLowerCase().includes(q) || t.description.toLowerCase().includes(q) || inLinks)) return false;
  }
  return true;
}

/** Akce, na kterou je přehled zúžený (filtr „Akce“), nebo null. Praktikant a projekt akce nevidí, pro ně filtr neplatí. */
function evView() {
  const id = App.ui && App.ui.event;
  if (!App.s || !/^\d+$/.test(String(id)) || isRestricted()) return null;
  return (App.s.events || []).find(e => e.id === +id) || null;
}

const tasksIn = (catId, onlyVisible = true) =>
  App.s.tasks
    .filter(t => t.category_id === catId && (!onlyVisible || matchesFilter(t)))
    .sort((a, b) => a.position - b.position || a.id - b.id);

/* ---------- Datum a čas: DD. MM. YYYY, HH:MM ---------- */
const pad2 = n => String(n).padStart(2, '0');

/** „2026-11-20 07:02:31“ (i ISO s T) → „20. 11. 2026, 07:02“; samotné datum → „20. 11. 2026“. */
function fmtDateTime(s) {
  const m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?/);
  if (!m) return '';
  return `${m[3]}. ${m[2]}. ${m[1]}` + (m[4] !== undefined ? `, ${m[4]}:${m[5]}` : '');
}

/** Teď jako „2026-11-20 07:02:31“ v místním čase – stejný zápis, jaký ukládá server. */
function nowLocalStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/* ---------- Lidé: kdo se nabízí ---------- */
/** Lidé, které lze při úpravě úkolu vybrat: nabízení + ti, kdo už na úkolu jsou (ti tam smějí zůstat). */
const isProject = () => !!(App.s && App.s.role === 'project');   // přihlášen jen heslem k projektu
const isPraktikant = () => !!(App.s && App.s.role === 'praktikant');   // přihlášen heslem pro praktikanty
const isRestricted = () => isProject() || isPraktikant();        // všechno, co není hlavní heslo ani vedoucí: bez správy, jen vybrané úkoly
const me = () => (App.s && App.s.me) || { kind: 'super', ref: 0, person_id: null, name: '' };
const isSuper = () => !!(App.s && App.s.role === 'admin' && me().kind !== 'leader');   // hlavní heslo: smí úplně všechno
const isLeader = () => !!(App.s && App.s.role === 'admin' && me().kind === 'leader');   // vedoucí s osobním heslem: správce bez hesel, uživatelů a promazání
/** Lidé zadaní jen pro jednu kategorii (viz „heslo k projektu“) se nabízejí jen tam; s heslem k projektu se globální lidé jen zachovají tam, kde už jsou. */
function peopleFor(t, catId) {
  const cid = t ? t.category_id : catId;
  return App.s.people.filter(p => {
    const onTask = !!t && (p.id === t.assignee_id || t.helpers.includes(p.id));
    if (p.category_id != null && p.category_id !== cid && !onTask) return false;
    if (isPraktikant() || (isProject() && p.category_id == null)) return onTask;   // praktikant řešitele nemění, jen vidí
    return p.offered || onTask;
  });
}
/** S heslem k projektu nejde měnit lidi, které zadal správce pro celý systém; praktikant nemění nikoho. */
const lockedPerson = p => isPraktikant() || (isProject() && p.category_id == null);

/* ---------- Smrtolajny ---------- */
function daysUntil(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [ty, tm, td] = App.s.today.split('-').map(Number);
  return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000);
}

const DOW = ['ne', 'po', 'út', 'st', 'čt', 'pá', 'so'];
function dueLabel(dateStr) {
  const n = daysUntil(dateStr);
  if (n === 0) return 'Dnes';
  if (n === 1) return 'Zítra';
  if (n === -1) return 'Včera';
  const [y, m, d] = dateStr.split('-').map(Number);
  const dow = DOW[new Date(y, m - 1, d).getDay()];
  const sameYear = y === +App.s.today.slice(0, 4);
  return `${dow} ${pad2(d)}. ${pad2(m)}.` + (sameYear ? '' : ' ' + y);
}

function dueChip(t) {
  if (!t.due_date) return '';
  const n = daysUntil(t.due_date);
  let cls = '';
  if (!t.completed_at) cls = n < 0 ? 'over' : n === 0 ? 'today' : n <= 3 ? 'soon' : '';
  const tm = t.due_time ? ', ' + t.due_time : '';   // smrtolajna může mít i čas (nepovinný)
  return `<span class="due ${cls}" title="${esc(t.due_time ? fmtDateTime(t.due_date + ' ' + t.due_time) : fmtDateTime(t.due_date))}">${esc(dueLabel(t.due_date) + tm)}</span>`;
}

/** „každý týden“, „každé 2 měsíce“, „každých 5 dní“ (stejně jako na serveru). */
function recurText(every, unit) {
  const one = { day: 'každý den', week: 'každý týden', month: 'každý měsíc', year: 'každý rok' };
  if (!(every >= 1) || !one[unit]) return 'neopakuje se';
  if (every === 1) return one[unit];
  const few = { day: 'dny', week: 'týdny', month: 'měsíce', year: 'roky' };
  const many = { day: 'dní', week: 'týdnů', month: 'měsíců', year: 'let' };
  return (every <= 4 ? 'každé ' : 'každých ') + every + ' ' + (every <= 4 ? few[unit] : many[unit]);
}

/* Měsíce a dny v týdnu pro šablony se smrtolajnou ke konkrétnímu datu (Y:MM-DD | M:DD | W:N, stejně jako na serveru). */
const MONTH_NAMES = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
const WEEKDAY_NAMES = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
const WEEKDAY_ON = ['v pondělí', 'v úterý', 've středu', 've čtvrtek', 'v pátek', 'v sobotu', 'v neděli'];

/** „30. 9.“, „15. dne v měsíci“, „v úterý“. */
function fixedLabel(f) {
  const m = /^([YMW]):(.+)$/.exec(String(f || ''));
  if (!m) return '';
  if (m[1] === 'Y') { const p = m[2].split('-'); return +p[1] + '. ' + +p[0] + '.'; }
  if (m[1] === 'M') return +m[2] + '. dne v měsíci';
  return WEEKDAY_ON[+m[2] - 1] || '';
}

function addDays(base, n) {
  const [y, m, d] = base.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + n));
  return dt.toISOString().slice(0, 10);
}

/* ---------- Google Kalendář ---------- */
const GCAL_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M16 2v4M8 2v4M3 10h18M12 13v5M9.5 15.5h5"/></svg>';

/** Ikonka je aktivní jen u uloženého úkolu se smrtolajnou (bez rozepsaných změn). */
function gcalStatus(t) {
  if (!t.due_date) return { ok: false, reason: 'Nejdřív nastav smrtolajnu – událost se vytvoří na její datum.' };
  if ((App.saving[t.id] || 0) > 0) return { ok: false, reason: 'Úkol se ještě ukládá – ikona se aktivuje po uložení.' };
  if (App.openId === t.id && typeof panelDirty === 'function' && panelDirty(t)) {
    return { ok: false, reason: 'Úkol má neuložené změny – ikona se aktivuje po uložení.' };
  }
  return { ok: true, reason: 'Přidat do Google Kalendáře' };
}

/** Smrtolajna s časem je v kalendáři půlhodinová událost od onoho času: „20261207T180000/20261207T183000“ (čas bez pásma = pásmo kalendáře). */
function gcalTimed(date, time) {
  const [h, m] = time.split(':').map(Number);
  const end = h * 60 + m + 30;
  const day2 = end >= 1440 ? addDays(date, 1) : date;
  const e = end % 1440;
  const f = (d, hh, mm) => d.replace(/-/g, '') + 'T' + pad2(hh) + pad2(mm) + '00';
  return f(date, h, m) + '/' + f(day2, Math.floor(e / 60), e % 60);
}

/** Odkaz, který v Google Kalendáři otevře předvyplněnou událost (celodenní, nebo s časem smrtolajny); uživatel ji potvrdí. */
function gcalUrl(t) {
  const ymd = s => s.replace(/-/g, '');
  const link = location.href.split('#')[0] + '#task-' + t.id;
  const links = t.links || [];
  const build = (desc, nLinks) => {
    const lk = links.slice(0, nLinks).map(l => '• ' + (l.title ? l.title + ': ' : '') + l.url).join('\n');
    const details = [desc, lk ? 'Odkazy:\n' + lk : '', 'Úkol v úkolníčku: ' + link].filter(Boolean).join('\n\n');
    return 'https://calendar.google.com/calendar/render?' + new URLSearchParams({
      action: 'TEMPLATE',
      text: t.title,
      details,
      dates: t.due_time ? gcalTimed(t.due_date, t.due_time) : ymd(t.due_date) + '/' + ymd(addDays(t.due_date, 1)),
    }).toString();
  };
  let desc = (t.description || '').trim();
  let n = links.length;
  let url = build(desc, n);
  while (url.length > 7000 && (desc.length > 50 || n > 0)) {   // příliš dlouhý popis by Google nepřijal
    if (desc.length > 50) desc = desc.slice(0, Math.floor(desc.length * 0.8)).trimEnd() + '…';
    else n--;                                                  // a když ani to nestačí, ubereme odkazy od konce
    url = build(desc, n);
  }
  return url;
}

function gcalBtn(t, extra = '') {
  const st = gcalStatus(t);
  return `<button type="button" class="gcal${st.ok ? '' : ' off'}" data-act="gcal"${extra} aria-disabled="${!st.ok}" title="${esc(st.reason)}" aria-label="Přidat do Google Kalendáře">${GCAL_SVG}</button>`;
}

function gcalOpen(id) {
  const t = task(id);
  if (!t) return;
  const st = gcalStatus(t);
  if (!st.ok) { toast(st.reason); return; }
  window.open(gcalUrl(t), '_blank', 'noopener');
}

/** Přepočítá vzhled ikonek jednoho úkolu (řádek/karta + detail) bez překreslení stránky. */
function refreshGcal(id) {
  const t = task(id);
  if (!t) return;
  const st = gcalStatus(t);
  const sel = '#task-' + id + ' .gcal' + (App.openId === id ? ', #p-gcal' : '');
  $$(sel).forEach(b => {
    b.classList.toggle('off', !st.ok);
    b.setAttribute('aria-disabled', String(!st.ok));
    b.title = st.reason;
  });
}

/* ---------- Načtení ---------- */
let lastJson = '';
async function loadState(force = true, opened = false) {
  // opened = první načtení po otevření stránky / přihlášení: server si při něm zkontroluje smrtolajny
  const O = typeof Offline !== 'undefined' ? Offline : null;
  let data, fromCopy = false;
  try {
    data = await api('state' + (opened ? '&open=1' : ''));
  } catch (e) {
    // Bez internetu: co je na obrazovce, to zůstane; při startu aplikace se otevře poslední kopie dat uložená v zařízení.
    if (!(e.offline && O)) throw e;
    if (App.s) return false;
    const copy = await O.fallback();
    if (!copy) throw e;
    data = copy;
    fromCopy = true;
  }
  App.csrf = data.csrf;
  if (O && !fromCopy) data = await O.afterFetch(data, opened);   // odešle frontu offline změn a případně stáhne stav znovu
  const prefs = data.prefs;
  if (opened) applyPrefs(prefs);   // zobrazení účtu se načítá jen při přihlášení; pak platí to, co je v prohlížeči
  delete data.prefs;
  const j = JSON.stringify(data);
  if (!force && j === lastJson) return false;
  lastJson = j;
  App.s = data;
  // Splnění nebo vrácení, které se ještě odesílá, se nesmí přepsat starším stavem ze serveru (úkol by na chvilku „skočil“ zpátky).
  if (App.toggles) App.toggles.forEach((g, id) => { const t = (data.tasks || []).find(x => x.id === id); if (t && !!t.completed_at !== g.want) t.completed_at = g.want ? (t.completed_at || nowLocalStr()) : null; });
  overlayCats();
  if (O && !fromCopy) O.remember(opened ? prefs : undefined);
  return true;
}

/* ---------- Písmo Titio: všechno verzálkami ---------- */
// Texty vypsané písmem Titio jsou vždy VELKÝMI písmeny; malé zůstává jen „t“, které označuje projekty Titia (ZMRt, HESLO PROJEKTUt).
// Známé prvky (název, heslo, pozdrav…) to řeší extra.css. Tahle část navíc najde jakýkoli prvek, který je písmem Titio opravdu vypsaný
// (i kdyby si ho někdo v style.css přidal sám), a dá mu třídu titio-up. Placeholdery převádí přímo (CSS neumí zachovat malé „t“).
const TITIO_FONT = /^\s*["']?Titio["']?\s*(,|$)/i;

/** Verzálky po slovech; malé „t“ na konci slova za aspoň dvěma verzálkami (ZMRt, PROJEKTUt) zůstane malé. */
function titioCase(s) {
  return String(s == null ? '' : s).replace(/\S+/gu, w => {
    const m = w.match(/^(.*?\p{Lu}{2})t([^\p{L}\p{N}]*)$/u);
    return m ? m[1].toLocaleUpperCase('cs') + 't' + m[2] : w.toLocaleUpperCase('cs');
  });
}

/** Malé „t“ projektu Titia přímo v textu (ZMRt) se obalí, aby ho verzálky nezměnily. */
function wrapTitioMarks(el) {
  const re = /(\p{Lu}{2})t(?![\p{L}\p{N}])/gu;
  Array.from(el.childNodes).forEach(n => {
    if (n.nodeType !== 3 || !re.test(n.nodeValue)) return;
    re.lastIndex = 0;
    const text = n.nodeValue, frag = document.createDocumentFragment();
    let last = 0, m;
    while ((m = re.exec(text))) {
      const at = m.index + m[1].length;
      frag.appendChild(document.createTextNode(text.slice(last, at)));
      const sp = document.createElement('span');
      sp.className = 'titio-t';
      sp.textContent = 't';
      frag.appendChild(sp);
      last = at + 1;
    }
    frag.appendChild(document.createTextNode(text.slice(last)));
    n.replaceWith(frag);
  });
}

/** Projde prvek a všechno pod ním: co je vypsané písmem Titio, dostane třídu titio-up (verzálky). */
function markTitio(root) {
  if (!root || root.nodeType !== 1) return;
  const ownText = el => Array.from(el.childNodes).some(n => n.nodeType === 3 && n.nodeValue.trim() !== '');
  [root].concat(Array.from(root.querySelectorAll('*'))).forEach(el => {
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || /^(SCRIPT|STYLE|LINK|META|BR)$/.test(el.tagName)) return;
    const field = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA';
    if (!field && !ownText(el)) return;   // jen prvky, které samy něco vypisují (styl se počítá zbytečně draze)
    let ff = '';
    try { ff = getComputedStyle(el).fontFamily; } catch (e) { return; }
    if (!TITIO_FONT.test(ff)) return;
    el.classList.add('titio-up');
    if (field && el.placeholder) {
      const up = titioCase(el.placeholder);
      if (up !== el.placeholder) el.placeholder = up;
    }
    if (!field) wrapTitioMarks(el);
  });
}

(function watchTitio() {
  const pending = new Set();
  let timer = 0;
  const run = () => {
    timer = 0;
    const roots = Array.from(pending);
    pending.clear();
    roots.forEach(r => { if (r.isConnected) markTitio(r); });
  };
  const start = () => {
    markTitio(document.body);
    new MutationObserver(recs => {
      recs.forEach(r => r.addedNodes.forEach(n => { if (n.nodeType === 1) pending.add(n); }));
      if (pending.size && !timer) timer = setTimeout(run, 60);
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();

// Offline režim (fronta změn v zařízení) se dotahuje hned, ať je připravený dřív, než se poprvé sáhne na server.
ensureFile('offline.js');
