/* Úkolníček – události a spuštění */
'use strict';

/* ---------- Přihlášení: čtyři pole na jedné obrazovce ---------- */
// Osobní heslo vedoucího, heslo pro praktikanty a heslo ke konkrétnímu projektu jsou na přihlašovací obrazovce vidět hned, vyplní se jen
// to, které člověk má, a jedno tlačítko ho přihlásí. Hlavní heslo (superadmin) není na obrazovce vidět: je to jen odkaz, který otevře
// popup (pole z index.php se do něj samo přestěhuje, index.php se kvůli tomu měnit nemusí).
// label = nadpis nad polem (20 px), sub = nepovinný doplněk na novém řádku menším písmem (velikosti jsou na konci assets/extra.css).
const LOGIN_FIELDS = [
  { id: 'login-pw', key: 'password', trim: false },
  { id: 'login-pw-lead', key: 'leader_password', trim: true, label: 'Osobní heslo vedoucího', ph: '…/\*!!! KLESLO' },
  { id: 'login-pw-prak', key: 'praktikant_password', trim: true, label: 'Heslo pro praktikanty', ph: 'HESLO PRO PRAKTIKANTY' },
  { id: 'login-pw-proj', key: 'project_password', trim: true, label: 'Heslo k projektu', sub: 'které ti potutelně prozradil:a vedoucí', ph: 'HESLO PROJEKTUt' },
];
function clearLoginFields() {
  LOGIN_FIELDS.forEach(f => {
    const el = $('#' + f.id);
    if (el) { el.value = ''; el.removeAttribute('aria-invalid'); }
  });
}

// Odkaz na úkol (např. z Discordu) přežije přihlášení: po něm se úkol otevře.
let pendingHash = '';
/* Návrat z Googlu po propojení kalendáře (google.php přesměruje na /?gl=ok nebo ?gl=err): adresa se hned vyčistí, okno Kalendář se otevře po přihlášení. */
let pendingGl = false;
try {
  if (/^(ok|err)$/.test(new URLSearchParams(location.search).get('gl') || '')) {
    pendingGl = true;
    history.replaceState(null, '', location.pathname + location.hash);
  }
} catch (e) { /* bez history API se okno prostě neotevře samo */ }
let pendingGreet = null;   // pozdrav vedoucího, který se ukáže, až si po obnově hesla zvolí nové
const TASK_HASH = /^#task-(\d+)(-komentare)?$/;

/** Která obrazovka na přihlášení je vidět: 'login' (přihlášení), 'forgot' (zapomenuté heslo), 'change' (volba nového hesla po obnově). */
function setLoginScreen(name) {
  document.body.dataset.ls = name;
  const focus = { login: '#login-pw-lead', forgot: '#fg-who', change: '#ch-pw' }[name];
  const el = focus && $(focus);
  if (el) setTimeout(() => {
    if ($('#bye')) return;   // rudá výstraha si drží zaostření
    const a = document.activeElement;
    if (a && a !== el && a.matches && a.matches('#login input')) return;   // kdo už je v jiném poli, tomu se zaostření nebere
    try { el.focus({ preventScroll: true }); } catch (e) { /* ignoruj */ }
  }, 30);
}

/** keepTyped: úplně první zobrazení po otevření stránky. Pomalá odpověď serveru nesmí smazat heslo, které člověk mezitím už začal psát. */
function showLogin(keepTyped) {
  setLoginScreen('login');
  document.body.classList.add('logged-out');
  if (TASK_HASH.test(location.hash)) pendingHash = location.hash;
  closePanel();
  closeDialog();
  if (!keepTyped) clearLoginFields();
  closeSuper();
  if (typeof Specials !== 'undefined') Specials.closeWho();   // rozdělaná otázka „Kdo jsi?“ se při odhlášení zavře
  const first = $('#login-pw-lead') || $('#login-pw');
  const a = document.activeElement;
  const typing = keepTyped && a && a !== first && a.matches && a.matches('#login input');
  if (first && first.offsetParent !== null && !$('#bye') && !typing) first.focus();
}

/* ---------- Hlavní administrátorské heslo: jen odkaz a popup ---------- */
function openSuper() {
  const d = $('#super-dlg');
  if (!d || d.open) return;
  const pw = $('#login-pw');
  $('#super-err').textContent = '';
  pw.value = '';
  pw.removeAttribute('aria-invalid');
  d.showModal();
  setTimeout(() => pw.focus(), 30);
}
function closeSuper() {
  const d = $('#super-dlg');
  if (d && d.open) d.close();
}

function setupLogin() {
  const form = $('#login'), pw = $('#login-pw');
  if (!form || !pw || $('#login-pw-prak')) return;
  const p = $('.login-form p', form);
  if (p) p.textContent = 'Vyplň jen to heslo, které máš.';
  pw.setAttribute('aria-label', 'Hlavní administrátorské heslo');
  pw.removeAttribute('autofocus');
  let after = pw;
  LOGIN_FIELDS.slice(1).forEach(f => {
    after.insertAdjacentHTML('afterend', `<label class="login-l" for="${f.id}">${f.label}${f.sub ? ` <span class="login-l-sub">${f.sub}</span>` : ''}</label>` +
      `<input type="password" id="${f.id}" placeholder="${f.ph}" autocomplete="new-password" autocapitalize="off" spellcheck="false">`);
    after = $('#' + f.id);
  });
  form.addEventListener('input', e => { if (e.target.matches && e.target.matches('.login-form input')) e.target.removeAttribute('aria-invalid'); });

  // Hlavní heslo: pole se přestěhuje do popupu a na přihlášení zůstane jen odkaz.
  const dlg = document.createElement('dialog');
  dlg.id = 'super-dlg';
  dlg.setAttribute('aria-labelledby', 'super-h');
  dlg.innerHTML = `<form class="dlg" id="super-form" autocomplete="off" novalidate>
    <h3 id="super-h">Hlavní administrátorské heslo</h3>
    <p class="hint">Jen pro správce úkolníčku. Vedoucí, praktikanti a projekty se přihlašují hesly na úvodní obrazovce.</p>
    <div class="dlg-err" id="super-err" role="alert"></div>
    <div class="actions"><button type="button" class="btn" id="super-cancel">Zrušit</button><button class="btn primary" id="super-go">Vstoupit</button></div>
  </form>`;
  document.body.appendChild(dlg);
  $('#super-err').before(pw);
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'linkish login-alt';
  link.id = 'lg-super';
  link.textContent = 'Hlavní administrátorské heslo';
  const lf = $('.login-form', form);
  if (lf) lf.appendChild(link);
  link.addEventListener('click', openSuper);
  $('#super-cancel').addEventListener('click', closeSuper);
  dlg.addEventListener('click', e => { if (e.target === dlg) closeSuper(); });   // klik vedle okna ho zavře
  dlg.addEventListener('close', () => { pw.value = ''; pw.removeAttribute('aria-invalid'); $('#super-err').textContent = ''; });
  $('#super-form').addEventListener('input', () => pw.removeAttribute('aria-invalid'));
  $('#super-form').addEventListener('submit', e => { e.preventDefault(); doLogin(['password'], $('#super-err')); });
}

/* ---------- Zapomenuté heslo a volba nového hesla po obnově ---------- */
// Dvě další obrazovky na přihlášení (vloží se samy, index.php se kvůli tomu měnit nemusí). Zapomenuté heslo pošle vedoucímu (nebo
// superadminovi) na Discord jednorázové heslo; kdo se jím přihlásí, musí si hned zvolit nové.
const IS_SUPER_WHO = /^(superadmin|super admin|admin|hlavn[ií])$/i;
function setupLoginExtras() {
  const login = $('#login');
  if (!login || $('#login-forgot')) return;
  const top = $('.login-top', login);
  const mk = (id, inner) => {
    const f = document.createElement('form');
    f.className = 'login';
    f.id = id;
    f.setAttribute('autocomplete', 'off');
    f.noValidate = true;
    f.innerHTML = (top ? top.outerHTML : '') + `<div class="login-form"><div class="slogan" aria-hidden="true">PÁCHAT DOBRO</div>${inner}</div>`;
    return f;
  };
  const forgot = mk('login-forgot', `
    <h1 class="lg-h">Zapomenuté heslo</h1>
    <p>Pošleme ti jednorázové heslo do soukromé zprávy na Discordu. Platí hodinu a po přihlášení si zvolíš nové. Funguje pro vedoucí a pro superadmina, kteří mají v úkolníčku vyplněné Discord ID.</p>
    <label class="login-l" for="fg-who">Jméno vedoucího (nebo slovo „superadmin“)</label>
    <input type="text" id="fg-who" placeholder="NAPŘ. OPIČÁK" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="80">
    <div class="err" id="fg-err" role="alert"></div>
    <div class="login-ok" id="fg-ok" role="status"></div>
    <button class="btn primary" id="fg-send">Poslat jednorázové heslo</button>
    <button type="button" class="linkish login-alt" id="fg-back">Zpět na přihlášení</button>`);
  const change = mk('login-change', `
    <h1 class="lg-h">Zvol si nové heslo</h1>
    <p>Přihlásil:a ses jednorázovým heslem z Discordu. Teď si zvol nové heslo (aspoň 8 znaků), kterým se budeš přihlašovat. Jednorázové heslo už platit nebude.</p>
    <label class="login-l" for="ch-pw">Nové heslo</label>
    <input type="password" id="ch-pw" autocomplete="new-password" autocapitalize="off" spellcheck="false" maxlength="60">
    <label class="login-l" for="ch-pw2">Nové heslo ještě jednou</label>
    <input type="password" id="ch-pw2" autocomplete="new-password" autocapitalize="off" spellcheck="false" maxlength="60">
    <div class="login-row"><label class="check-inline"><input type="checkbox" id="ch-show"> Ukázat heslo</label>
      <button type="button" class="btn sm" id="ch-gen">Vymyslet za mě</button></div>
    <div class="err" id="ch-err" role="alert"></div>
    <button class="btn primary" id="ch-save">Uložit nové heslo</button>
    <button type="button" class="linkish login-alt" id="ch-out">Odhlásit</button>`);
  login.after(forgot);
  forgot.after(change);
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'linkish login-alt';
  link.id = 'lg-forgot';
  link.textContent = 'Zapomenuté heslo?';
  const lf = $('.login-form', login);
  if (lf) lf.insertBefore(link, $('#lg-super', lf));   // „Zapomenuté heslo?“ je nad odkazem na hlavní heslo
  link.addEventListener('click', () => { $('#fg-err').textContent = ''; $('#fg-ok').textContent = ''; setLoginScreen('forgot'); });
  $('#fg-back').addEventListener('click', () => {
    const sup = IS_SUPER_WHO.test($('#fg-who').value.trim());
    setLoginScreen('login');
    if (sup) setTimeout(openSuper, 40);   // superadmin si jednorázové heslo hned napíše do popupu
  });
  forgot.addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('#fg-err'), okm = $('#fg-ok'), btn = $('#fg-send');
    err.textContent = ''; okm.textContent = '';
    const who = $('#fg-who').value.trim();
    if (!who) { err.textContent = 'Napiš jméno vedoucího, nebo „superadmin“.'; $('#fg-who').focus(); return; }
    btn.disabled = true;
    try {
      const res = await api('password_reset_request', { who });
      okm.textContent = (res.message || 'Hotovo.') + (IS_SUPER_WHO.test(who)
        ? ' Na přihlášení otevři „Hlavní administrátorské heslo“ a napiš ho tam.'
        : ' Napiš ho do pole „Osobní heslo vedoucího“ na přihlášení.');
    } catch (ex) {
      err.textContent = ex.message;
    }
    setTimeout(() => { btn.disabled = false; }, 4000);
  });
  const pw1 = $('#ch-pw'), pw2 = $('#ch-pw2');
  $('#ch-show').addEventListener('change', e => { pw1.type = pw2.type = e.target.checked ? 'text' : 'password'; });
  $('#ch-gen').addEventListener('click', () => {
    pw1.value = pw2.value = (typeof randomPassword === 'function' ? randomPassword() : 'stezka-komar-' + (10 + Math.floor(Math.random() * 90)));
    $('#ch-show').checked = true;
    pw1.type = pw2.type = 'text';
    pw1.focus();
    pw1.select();
  });
  $('#ch-out').addEventListener('click', async () => {
    try { await api('logout', {}); } catch (x) { /* nevadí */ }
    if (typeof Offline !== 'undefined') await Offline.wipe();
    App.s = null; lastJson = '';
    pendingGreet = null;
    showLogin();
  });
  change.addEventListener('submit', async e => {
    e.preventDefault();
    const err = $('#ch-err'), btn = $('#ch-save');
    err.textContent = '';
    const a = pw1.value.trim(), b = pw2.value.trim();
    if (a.length < 8) { err.textContent = 'Heslo má mít aspoň 8 znaků.'; pw1.focus(); return; }
    if (a !== b) { err.textContent = 'Hesla se neshodují.'; pw2.focus(); return; }
    btn.disabled = true;
    let res;
    try {
      res = await api('password_change', { password: a });
    } catch (ex) { err.textContent = ex.message; btn.disabled = false; pw1.focus(); return; }
    btn.disabled = false;
    pw1.value = pw2.value = '';
    pw1.type = pw2.type = 'password';
    $('#ch-show').checked = false;
    const g = pendingGreet || res.leader || null;   // pozdrav i po obnovení stránky uprostřed volby hesla
    pendingGreet = null;
    const ok = await boot();
    if (!ok) return;
    if (g && await ensureFile('leaders.js')) Leaders.greet(g); else toast('Nové heslo je uložené.');
  });
}

let bootCount = 0;
async function boot() {
  const initial = bootCount++ === 0;   // první start po otevření stránky
  try {
    if (await ensureFile('offline.js')) await Offline.ready;   // fronta offline změn a kopie dat v zařízení
    await loadState(true, true);
  } catch (e) {
    if (!/vypršelo|přihlášen/i.test(e.message)) {
      const err = $('#login-err');
      if (err) err.textContent = e.message;
    }
    showLogin(initial);
    return false;
  }
  if (App.s && App.s.must_change) {   // přihlášen jednorázovým heslem z obnovy: nejdřív musí zvolit nové
    App.s = null;
    lastJson = '';
    document.body.classList.add('logged-out');
    setLoginScreen('change');
    return false;
  }
  document.body.classList.remove('logged-out');
  render();
  if (typeof Offline !== 'undefined') { Offline.paint(); Offline.warm(); }   // pruh „Jsi offline“; příprava souborů pro start bez internetu
  // Instalace jako aplikace (manifest, service worker) a podúkoly: soubory se dotáhnou na pozadí, ať se nic nezdržuje.
  setTimeout(() => { ensureFile('pwa.js'); ensureFile('plus.js'); }, 400);
  const m = (location.hash || pendingHash).match(TASK_HASH);
  pendingHash = '';
  if (m && task(+m[1])) { App.focusComments = !!m[2]; openPanel(+m[1]); }
  if (pendingGl) {
    pendingGl = false;
    if (!isRestricted()) withFile('plus.js', () => Plus.openCalendar());   // ukáže výsledek propojení (hláška i stav)
  }
  await maybeIntro();   // úplně při prvním přihlášení: „Kdo jsi?“ (před osobním pozdravem vedoucího)
  return !document.body.classList.contains('logged-out');
}

/* ---------- „Kdo jsi?“ při úplně prvním přihlášení ---------- */
// Účty s vlastní identitou (superadmin, vedoucí, osobní účet praktikanta) mají příznak na serveru (me.first_login).
// Společné heslo praktikantů a heslo k projektu nemají jednoho člověka, který by se dal poznat, tak si to pamatuje prohlížeč.
// Pro jistotu se i „už odpověděl:a“ zapisuje do prohlížeče, aby se otázka nikdy neukázala podruhé, i kdyby zápis na server selhal.
// Samotná odpověď se zapisuje do textového souboru na serveru (data/kdo-jsi.txt). Kdyby se to nepovedlo (server nedostupný, soubor
// nejde zapsat), počká odpověď v prohlížeči a odešle se při dalším přihlášení; otázka se kvůli tomu znovu nepokládá.
const INTRO_KEY  = 'zmrt-kdo-jsi2:';   // 2 = po jednorázovém vynulování (starší záznam z první verze se nebere v úvahu, ptá se se znovu)
const INTRO_PEND = 'zmrt-kdo-jsi-odpoved:';
async function maybeIntro() {
  const me = App.s && App.s.me;
  if (!me || me.must_change || me.first_login === false) return;
  const id = me.kind + ':' + me.ref, key = INTRO_KEY + id, pkey = INTRO_PEND + id;
  let seen = false, pend = '';
  try { seen = localStorage.getItem(key) === '1'; pend = localStorage.getItem(pkey) || ''; }
  catch (e) { if (me.first_login === null) return; }   // bez paměti prohlížeče nevíme, jestli už odpověděl:a, tak se neptáme
  if (seen) {   // prohlížeč už odpověď zná: srovná se server (třeba po obnově databáze) a doposílá se odpověď, která minule nešla zapsat
    if (me.first_login === true || pend) {
      api('intro_done', pend ? { answer: pend } : {})
        .then(() => { try { localStorage.removeItem(pkey); } catch (e) { /* ignoruj */ } })
        .catch(() => {});
    }
    return;
  }
  if (!(await ensureFile('specials.js'))) return;
  await Specials.whoAmI(async text => {
    try { localStorage.setItem(key, '1'); } catch (e) { /* ignoruj */ }
    me.first_login = false;
    try { await api('intro_done', { answer: text }); }
    catch (e) { try { localStorage.setItem(pkey, text); } catch (e2) { /* ignoruj */ } }
  }, { logged: me.intro_log !== false });
}

/** Tlačítka v přehledu „Moje úkoly“ na úvodní stránce. */
function myAct(el) {
  const act = el.dataset.act;
  if (act === 'my-fold') { App.ui.myFold = !App.ui.myFold; saveUi(); return render(); }
  if (act === 'my-all') { App.ui.person = String(me().person_id); saveUi(); return render(); }
  const li = el.closest('.my');
  if (!li) return;
  const id = +li.dataset.tid;
  if (!task(id)) { toast('Úkol už není k dispozici.', true); return; }
  if (act === 'my-open') return openPanel(id);
  if (act === 'my-done') return toggleDone(id);
}

/** Tlačítka v přehledu „Moje zmínky“ na úvodní stránce. */
async function mentionAct(el) {
  const act = el.dataset.act;
  if (act === 'men-fold') { App.ui.menFold = !App.ui.menFold; saveUi(); return render(); }
  if (act === 'men-hint-x') { try { localStorage.setItem(MEN_HINT_KEY, '1'); } catch (e) { /* ignoruj */ } return render(); }
  if (act === 'men-setup') return withFile('leaders.js', () => Leaders.openUsers('s'));
  const li = el.closest('.men');
  if (!li) return;
  const cid = +li.dataset.cid, tid = +li.dataset.tid;
  if (act === 'men-open') {
    if (!task(tid)) { toast('Úkol už není k dispozici.', true); return; }
    App.focusComments = true;
    return openPanel(tid);
  }
  const m = (App.s.mentions || []).find(x => x.comment_id === cid);
  if (!m) return;
  const body = act === 'men-read' ? { comment_id: cid, read: !m.read } : { comment_id: cid, pinned: !m.pinned };
  el.disabled = true;
  try {
    await api('mention_set', body);
    await loadState();     // přehled i značky u úkolů ze serveru
    render();
    if (App.openId && typeof Comments !== 'undefined') Comments.sync(task(App.openId));
  } catch (e) { toast(e.message, true); render(); }
}

function bindMain() {
  const main = $('#main');

  main.addEventListener('click', async e => {
    const el = e.target.closest('[data-act]');
    const taskEl = e.target.closest('.task');
    const sec = e.target.closest('.section');

    if (el && el.dataset.act === 'links' && taskEl) { e.stopPropagation(); return showLinkPop(+taskEl.dataset.id, el); }
    if (el && el.dataset.act === 'gcal' && taskEl) { e.stopPropagation(); return gcalOpen(+taskEl.dataset.id); }
    if (el && el.dataset.act === 'doing' && taskEl) {   // rychlé přepnutí „páchání dobra probíhá“ přímo na kartě
      e.stopPropagation();
      const t = task(+taskEl.dataset.id);
      return t && patchTask(t.id, { in_progress: !t.in_progress });
    }
    if (el && /^my-/.test(el.dataset.act)) return myAct(el);
    // Zúžení přehledu na jednu akci (filtr „Akce“ + pruh akce nahoře)
    if (el && el.dataset.act === 'evenv-off') { App.ui.event = 'all'; saveUi(); return render(); }
    if (el && el.dataset.act === 'evenv-add') return openNewTask();
    if (el && el.dataset.act === 'evenv-detail') { const v = evView(); return v && withFile('akce.js', () => Akce.openEvent(v.id)); }
    if (el && el.dataset.act === 'ev-filter' && taskEl) {
      e.stopPropagation();
      App.ui.event = String(el.dataset.ev);
      saveUi();
      render();
      main.scrollTop = 0;
      return;
    }
    if (el && el.dataset.act === 'tpl' && !isRestricted()) return withFile('plus.js', () => Plus.openTemplates());
    if (el && el.dataset.act === 'cal' && !isRestricted()) return withFile('plus.js', () => Plus.openCalendar());
    if (el && el.dataset.act === 'akce' && !isRestricted()) return withFile('akce.js', () => Akce.open());
    if (el && el.dataset.act === 'zapis' && !isRestricted()) return withFile('agenda.js', () => Agenda.openMinutes());
    if (el && el.dataset.act === 'predani' && !isRestricted()) return withFile('agenda.js', () => Agenda.openHandover());
    if (el && el.dataset.act === 'discord' && isSuper()) return withFile('agenda.js', () => Agenda.openDiscord());
    if (el && el.dataset.act === 'app') return withFile('pwa.js', () => Pwa.openDialog());
    if (el && el.dataset.act === 'toggle' && taskEl) { e.stopPropagation(); return toggleDone(+taskEl.dataset.id); }
    if (el && el.dataset.act === 'stats') return withFile('stats.js', () => openStats());
    if (el && el.dataset.act === 'trash') return openTrash();
    if (el && el.dataset.act === 'access' && isSuper()) return openAccessDialog();
    if (el && /^men-/.test(el.dataset.act)) return mentionAct(el);
    if (el && el.dataset.act === 'users' && isSuper()) return withFile('leaders.js', () => Leaders.openUsers());
    if (el && el.dataset.act === 'wipe') return openWipeDialog();
    if (el && el.dataset.act === 'nirvana') return startNirvana();
    if (el && el.dataset.act === 'sound' && !isRestricted()) {
      // Přepne: vypnutý → zapnutý (s krátkou ukázkou) a naopak. Volba se uloží k účtu a zůstane, dokud ji člověk sám nezmění.
      return withFile('milestone.js', async () => { await setSoundPref(soundMuted()); render(); });
    }
    if (isRestricted() && /^(cat-edit|qa)$/.test((el && el.dataset.act) || '')) return;   // s heslem k projektu / pro praktikanty jen úkoly
    // Skrytí a sbalení kategorie je zobrazení jen pro přihlášený účet: uloží se k němu a po dalším přihlášení bude stejné.
    if (el && el.dataset.act === 'cat-hide' && sec) {
      const c = cat(+sec.dataset.cat);
      c.hidden = !c.hidden;
      App.ui.hidden[c.id] = c.hidden;
      saveUi();
      render();
      return toast(c.hidden ? 'Kategorie je skrytá. Zobrazíš ji zaškrtnutím „Skryté kategorie“ nahoře.' : 'Kategorie je zase vidět.');
    }
    if (el && el.dataset.act === 'collapse' && sec) {
      const c = cat(+sec.dataset.cat);
      c.collapsed = !c.collapsed;
      App.ui.collapsed[c.id] = c.collapsed;
      saveUi();
      return render();
    }
    if (el && el.dataset.act === 'cat-edit' && sec) return openCategoryDialog(+sec.dataset.cat);
    if (el && el.dataset.act === 'qa' && sec) { App.qaCat = +sec.dataset.cat; return render(); }
    // Kliknutí kamkoli na úkol (mimo úchyt) otevře detail.
    if (taskEl && !e.target.closest('.drag-handle')) return openPanel(+taskEl.dataset.id);
  });

  // Rychlé přidání úkolu přímo v kategorii
  main.addEventListener('keydown', async e => {
    if (e.target.id !== 'qa-input') return;
    if (e.key === 'Escape') { App.qaCat = null; return render(); }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const title = e.target.value.trim();
    if (!title) return;
    const catId = App.qaCat;
    e.target.value = '';
    e.target.disabled = true;
    const evv = evView();   // při zúžení na akci patří rychle přidaný úkol do té akce (jinak by ho filtr hned schoval)
    const id = await createTask(evv ? { title, category_id: catId, event_id: evv.id } : { title, category_id: catId });
    App.qaCat = null;                  // pole pro rychlé přidání se zavře a rovnou se otevře detail nového úkolu k úpravám
    render();
    if (id) openPanel(id);
  });
  main.addEventListener('focusout', e => {
    if (e.target.id === 'qa-input' && !e.target.value.trim()) {
      setTimeout(() => { if (document.activeElement !== $('#qa-input')) { App.qaCat = null; render(); } }, 120);
    }
  });
}

function bindTopbar() {
  $$('.seg button').forEach(b => b.addEventListener('click', () => { App.ui.view = b.dataset.view; saveUi(); render(); }));
  $('#flt-person').addEventListener('change', e => { App.ui.person = e.target.value; saveUi(); render(); });
  $('#flt-done').addEventListener('change', e => { App.ui.hideDone = e.target.checked; saveUi(); render(); });
  let t;
  $('#flt-q').addEventListener('input', e => {
    clearTimeout(t);
    t = setTimeout(() => { App.ui.q = e.target.value.trim(); saveUi(); render(); }, 150);
  });
  $('#btn-task').addEventListener('click', () => openNewTask());
  $('#btn-cat').addEventListener('click', () => openCategoryDialog(null));
  $('#btn-people').addEventListener('click', () => openPeopleDialog());
  $('#btn-logout').addEventListener('click', async () => {
    if (typeof Offline !== 'undefined' && !(await Offline.beforeLogout())) return;   // neodeslané offline změny: zkusí se odeslat, jinak se zeptá
    const hlaska = ensureFile('specials.js');   // soubor s rudou výstrahou se načte, zatímco se odhlašuje
    try { await flushUi(); } catch (e) { /* nevadí */ }   // zobrazení se uloží ještě před odhlášením
    try { await api('logout', {}); } catch (e) { /* nevadí */ }
    if (typeof Offline !== 'undefined') await Offline.wipe();   // kopie dat v zařízení se při odhlášení maže
    App.s = null;
    App.ui = UI_DEFAULT_FN();
    showLogin();
    pendingHash = '';
    try { if (await hlaska) Specials.bye(); } catch (e) { /* hláška je navíc, odhlášení už proběhlo */ }   // rudá výstraha po odhlášení
  });

  // Hesla na úvodní obrazovce (bez hlavního hesla, to se píše v popupu).
  $('#login').addEventListener('submit', e => {
    e.preventDefault();
    doLogin(LOGIN_FIELDS.filter(f => f.key !== 'password').map(f => f.key), $('#login-err'));
  });
}

/** Přihlášení hesly z polí s danými klíči; chyby se píšou do errEl (na úvodní obrazovce, nebo v popupu). */
async function doLogin(keys, errEl) {
  errEl.textContent = '';
  const body = {};
  LOGIN_FIELDS.forEach(f => {
    if (!keys.includes(f.key)) return;
    const el = $('#' + f.id);
    if (!el) return;
    el.removeAttribute('aria-invalid');
    const v = f.trim ? el.value.trim() : el.value;
    if (v !== '') body[f.key] = v;
  });
  if (!Object.keys(body).length) {
    errEl.textContent = 'Zadej heslo.';
    const first = $('#' + LOGIN_FIELDS.find(f => keys.includes(f.key)).id);
    if (first) first.focus();
    return;
  }
  try {
    if (typeof MilestoneAudio !== 'undefined') MilestoneAudio.unlock();   // kliknutí na „Vstoupit“ povolí zvuk pro pozdrav
    const res = await api('login', body);
    clearLoginFields();
    closeSuper();
    if (res.must_change) { pendingGreet = res.leader || null; await boot(); return; }   // boot ukáže volbu nového hesla
    const ok = await boot();
    if (ok && res.leader) {   // vedoucí: osobní pozdrav
      if (await ensureFile('leaders.js')) Leaders.greet(res.leader);
      else toast(res.leader.greeting);
    } else if (ok && res.name) {
      toast('Vítej, ' + res.name + '.');
    }
  } catch (ex) {
    errEl.textContent = ex.message;
    // Špatná pole se vyprázdní a označí, ostatní zůstanou, jak byla.
    const bad = (ex.fields || []).map(k => LOGIN_FIELDS.find(f => f.key === k)).filter(f => f && keys.includes(f.key)).map(f => $('#' + f.id));
    bad.forEach(el => { el.value = ''; el.setAttribute('aria-invalid', 'true'); });
    if (bad[0]) bad[0].focus();
  }
}

/** Skrytý easter egg: nirvána (z patičky, nebo když se kdekoli mimo políčka napíše „nirvana“). */
function startNirvana() {
  if (!App.s || isRestricted()) return;
  return withFile('nirvana.js', () => Nirvana.start());
}
let typed = '';
document.addEventListener('keydown', e => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.key.length !== 1) return;
  const t = e.target;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) { typed = ''; return; }
  typed = (typed + e.key.toLowerCase()).slice(-7);
  if (typed === 'nirvana') { typed = ''; startNirvana(); }
});

document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && App.openId && !$('#dlg').open && !App.dragging) closePanel();
});

window.addEventListener('hashchange', () => {
  const m = location.hash.match(TASK_HASH);
  if (m && App.s && task(+m[1]) && App.openId !== +m[1]) { App.focusComments = !!m[2]; openPanel(+m[1], 'hash'); }
});

// Tlačítko Zpět (prohlížeč, gesto na telefonu) zavře otevřený detail a vrátí na hlavní nabídku; Vpřed ho zase otevře.
window.addEventListener('popstate', () => {
  if (panelBackDone()) return;   // návrat, který vyvolalo zavření detailu (ne tlačítko Zpět)
  if (!App.s || document.body.classList.contains('logged-out')) return;
  const m = location.hash.match(TASK_HASH);
  if (m && task(+m[1])) {
    if (App.openId !== +m[1]) { App.focusComments = !!m[2]; openPanel(+m[1], 'pop'); }
  } else if (App.openId) {
    closePanel({ fromPop: true });
  }
});

// Občasné obnovení – změny od ostatních se objeví samy.
setInterval(async () => {
  if (!App.s || document.hidden || App.dragging || App.qaCat || $('#dlg').open) return;
  const a = document.activeElement;
  if (a && a.closest && a.closest('#panel') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
  try { if (await loadState(false)) render(); } catch (e) { /* ignoruj */ }
}, 20000);

setupLogin();
setupLoginExtras();
bindMain();
bindTopbar();
panelEvents();
// Doplňky se dotahují předem, ať je první klik hned funguje (a aby fungovaly i při starším index.php).
ensureFile('milestone.js').then(ok => { if (ok && App.s) render(); });
ensureFile('stats.js');
ensureFile('specials.js');
ensureFile('celebrate.js').then(() => ensureFile('hlasky.js'));   // oslavné hlášky (dotáhnou se, i kdyby je index.php nenačítal)
ensureFile('comments.js');   // komentáře u úkolů (dotáhnou se předem, ať je detail úkolu hned kompletní)
ensureFile('leaders.js');    // uživatelé a pozdrav vedoucího
ensureFile('nirvana.js');   // předem, ať se hudba spustí hned po kliknutí (jinak by prohlížeč mohl přehrávání zablokovat)
boot();
