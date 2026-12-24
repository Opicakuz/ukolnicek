/* Úkolníček – offline režim
 *
 * Co umí: bez internetu (vlak, les, slabý signál) se dá dál pracovat. Úkoly se otevřou z kopie uložené v zařízení a změny úkolů
 * (úprava, splnění, smazání, nový úkol, přesun, podúkoly) se řadí do fronty v zařízení (IndexedDB). Po připojení se fronta sama odešle
 * na server ve stejném pořadí; co už jednou proběhlo, se nikdy nezopakuje (každá změna má své ID operace, které server pamatuje).
 *
 * Pravidla:
 *  - Nový úkol vytvořený offline dostane dočasné záporné číslo; po odeslání se nahradí skutečným (a navazující změny se přepíšou).
 *  - Poslední zápis vyhrává. Když mezitím úkol změnil někdo jiný, offline změna se uplatní a ukáže se zpráva, co se přepsalo.
 *  - Změna, kterou server odmítne (úkol mezitím někdo smazal, nemáš právo…), se zahodí a ukáže se ve zprávě.
 *  - Komentáře, akce, lidé a kategorie vyžadují připojení (neřadí se do fronty).
 *  - Kopie dat v zařízení není šifrovaná; při odhlášení se smaže spolu s frontou.
 */
'use strict';

const Offline = (() => {
  const QUEUEABLE = new Set(['task_update', 'task_complete', 'task_delete', 'task_create', 'task_move', 'sub_add', 'sub_update', 'sub_delete', 'sub_move']);
  const TRIES_MAX = 6;          // kolikrát se změna zkusí při chybě serveru (5xx), než se zahodí
  const SEND_TIMEOUT = 20000;
  const PING_TIMEOUT = 5000;
  const TICK_MS = 15000;
  const DONE_SHOW_MS = 3500;
  const IDMAP_MAX = 400;
  const WARM = ['core.js', 'render.js', 'dnd.js', 'links.js', 'hlasky.js', 'celebrate.js', 'milestone.js', 'stats.js', 'ui.js', 'main.js',
    'extra.css', 'style.css', 'plus.js', 'pwa.js', 'comments.js', 'leaders.js', 'specials.js', 'nirvana.js', 'akce.js', 'agenda.js', 'katsab.js', 'import.js', 'offline.js'];

  /* ---------- Úložiště: IndexedDB, a když není k dispozici, aspoň paměť stránky ---------- */
  let db = null;
  const mem = {};
  function openDb() {
    return new Promise((resolve, reject) => {
      let rq;
      try { rq = indexedDB.open('zmrt-offline', 1); } catch (e) { reject(e); return; }
      rq.onupgradeneeded = () => { rq.result.createObjectStore('kv'); };
      rq.onsuccess = () => resolve(rq.result);
      rq.onerror = () => reject(rq.error);
      rq.onblocked = () => reject(new Error('blocked'));
    });
  }
  const idb = (mode, fn) => new Promise((resolve, reject) => {
    const t = db.transaction('kv', mode);
    const rq = fn(t.objectStore('kv'));
    t.oncomplete = () => resolve(rq ? rq.result : undefined);
    t.onerror = t.onabort = () => reject(t.error);
  });
  async function kvGet(k) {
    if (db) { try { const v = await idb('readonly', s => s.get(k)); if (v !== undefined) return v; } catch (e) { /* zkusí se paměť */ } }
    return mem[k];
  }
  async function kvSet(k, v) {
    if (db) { try { await idb('readwrite', s => s.put(v, k)); delete mem[k]; return; } catch (e) { /* uloží se aspoň do paměti */ } }
    mem[k] = v;
  }
  async function kvDel(k) {
    delete mem[k];
    if (db) { try { await idb('readwrite', s => s.delete(k)); } catch (e) { /* nevadí */ } }
  }

  /* ---------- Stav ---------- */
  let queue = [];                                  // čekající změny, od nejstarší
  let meta = { idmap: {}, tmp: 0, report: [] };    // idmap: dočasné číslo → skutečné; report: co se při odeslání zahodilo / přepsalo
  let offline = false;                             // poslední pokus o spojení se serverem selhal
  let flushing = null, syncing = null;
  let authNeeded = false;                          // server říká, že je potřeba se znovu přihlásit
  let doneUntil = 0;
  let bar = null, doneTimer = null, snapTimer = null;
  let snapPrefs;                                   // zobrazení účtu ze serveru (jen při otevření stránky)

  const ready = (async () => {
    try { db = await openDb(); } catch (e) { db = null; }
    const q = await kvGet('queue');
    if (Array.isArray(q)) queue = q;
    const m = await kvGet('meta');
    if (m && typeof m === 'object') meta = Object.assign(meta, m);
    if (!meta.idmap) meta.idmap = {};
    if (!Array.isArray(meta.report)) meta.report = [];
    const snap = await kvGet('snap');
    if (snap && snap.prefs) snapPrefs = snap.prefs;
  })();

  const saveQueue = () => kvSet('queue', queue);
  const saveMeta = () => {
    const keys = Object.keys(meta.idmap);
    if (keys.length > IDMAP_MAX) keys.slice(0, keys.length - IDMAP_MAX).forEach(k => { delete meta.idmap[k]; });
    return kvSet('meta', meta);
  };

  const pl = n => n + (n === 1 ? ' změna' : n >= 2 && n <= 4 ? ' změny' : ' změn');
  const clone = v => JSON.parse(JSON.stringify(v));
  const newOp = () => {
    let r = '';
    try { const a = new Uint8Array(12); crypto.getRandomValues(a); r = Array.from(a, b => b.toString(16).padStart(2, '0')).join(''); } catch (e) { /* záloha níž */ }
    return 'o' + (r || (Date.now().toString(36) + Math.random().toString(36).slice(2, 12)));
  };
  const userKey = () => { const m = App.s && App.s.me; return m ? m.kind + ':' + m.ref : ''; };
  const tmpId = () => { meta.tmp = (meta.tmp || 0) + 1; return -meta.tmp; };
  const real = id => (typeof id === 'number' && id < 0 && meta.idmap[id]) ? meta.idmap[id] : id;

  /* ---------- Kopie dat v zařízení ---------- */
  /** Uloží kopii toho, co je právě na obrazovce (včetně změn čekajících ve frontě); krátce po sobě jdoucí volání se spojí. */
  function remember(prefs, now) {
    if (prefs !== undefined) snapPrefs = prefs;
    if (now) return writeSnap();
    clearTimeout(snapTimer);
    snapTimer = setTimeout(writeSnap, 400);
  }
  async function writeSnap() {
    clearTimeout(snapTimer);
    snapTimer = null;
    if (!App.s || !App.s.me || App.s.must_change) return;
    await ready;
    await kvSet('snap', { user: userKey(), csrf: App.csrf, prefs: snapPrefs, data: App.s, at: nowLocalStr() });
  }

  /** Při startu bez internetu: poslední známá data (nebo null, když ještě žádná nejsou). */
  async function fallback() {
    await ready;
    setOffline(true);
    const s = await kvGet('snap');
    if (!s || !s.data || !s.data.me) return null;
    const d = clone(s.data);
    d.csrf = s.csrf || '';
    d.prefs = s.prefs;
    return d;
  }

  /* ---------- Fronta ---------- */
  const titleOf = id => { const t = App.s && task(id); return t ? '„' + t.title + '“' : 'úkolu'; };
  function parentOfSub(sid) {
    const t = App.s && App.s.tasks.find(x => (x.subs || []).some(s => s.id === sid));
    return t ? t.id : 0;
  }
  function labelFor(action, b, parent) {
    switch (action) {
      case 'task_create': return 'nový úkol „' + (b.title || '') + '“';
      case 'task_update': return 'úprava úkolu ' + titleOf(b.id);
      case 'task_complete': return (b.done ? 'splnění úkolu ' : 'vrácení úkolu mezi nehotové: ') + titleOf(b.id);
      case 'task_delete': return 'smazání úkolu ' + titleOf(b.id);
      case 'task_move': return 'přesun úkolu ' + titleOf(b.id);
      default: return 'podúkol u úkolu ' + titleOf(parent || b.task_id);
    }
  }

  /** Úkol založený offline: hned se ukáže v seznamu, i když ještě nemá skutečné číslo. */
  function insertTmpTask(id, b) {
    if (!App.s) return;
    const now = nowLocalStr();
    const main = b.assignee_id || null;
    const subs = (Array.isArray(b.subs) ? b.subs : []).map(x => (typeof x === 'string' ? x : (x && x.text) || '')).filter(Boolean)
      .map(text => ({ id: tmpId(), text, done: false }));
    const pos = Math.max(0, ...App.s.tasks.filter(x => x.category_id === +b.category_id).map(x => x.position)) + 1;
    App.s.tasks.push({
      id, category_id: +b.category_id, title: String(b.title || ''), description: String(b.description || ''), assignee_id: main,
      due_date: b.due_date || null, due_time: b.due_date && b.due_time ? String(b.due_time) : null, position: pos, completed_at: null, created_at: now, updated_at: now, counted: false,
      shared: false, praktikant_shared: false, in_progress: !!b.in_progress, red_flag: !!b.red_flag,
      waiting_for: '', waiting_until: null, waiting_notified: false, event_id: b.event_id || null, event_retro: false,
      helpers: (b.helpers || []).map(Number).filter(h => h && h !== main), comments: 0, unread: 0, pinned: 0, subs,
      links: (b.links || []).map(l => (typeof l === 'string' ? { url: l, title: '' } : { url: l.url, title: l.title || '' })),
      recur: +b.recur_every > 0 ? { every: +b.recur_every, unit: b.recur_unit || 'week' } : null,
    });
  }

  /** Smazání úkolu (nebo podúkolu), který se zatím jen čeká na založení: ruší se i všechno, co k němu ve frontě leží. */
  function cancelPending(id) {
    const gone = queue.filter(i => i.tmp === id || i.parent === id || i.body.id === id || i.body.task_id === id || i.body.before_id === id);
    const tmps = new Set(gone.map(i => i.tmp).filter(Boolean));
    queue = queue.filter(i => !gone.includes(i) && !(i.action.startsWith('sub_') && tmps.has(i.body.id)));
  }

  async function enqueue(action, body, opId) {
    await ready;
    const b = clone(body);
    const res = { ok: true, queued: true };
    const item = { op: opId || newOp(), action, body: b, at: nowLocalStr(), tries: 0, user: userKey() };
    if (action === 'task_create') {
      item.tmp = tmpId();
      res.id = item.tmp;
      insertTmpTask(item.tmp, b);
    } else if (action === 'task_update') {
      const t = task(b.id);
      if (b.id > 0 && t && t.updated_at) b._base_at = t.updated_at;   // podle toho server pozná, že úkol mezitím změnil někdo jiný
    } else if (action === 'task_delete' && b.id < 0) {
      cancelPending(b.id);   // úkol ještě nikdy nebyl na serveru, tak není co mazat
      await Promise.all([saveQueue(), saveMeta()]);
      remember(undefined, true);
      paint();
      return res;
    } else if (action === 'sub_add') {
      item.tmp = tmpId();
      item.parent = b.task_id;
      const t = task(b.task_id);
      if (t) {
        t.subs = (t.subs || []).concat([{ id: item.tmp, text: String(b.text || ''), done: false }]);
        res.subs = clone(t.subs);
      }
    } else if (action === 'sub_update' || action === 'sub_delete' || action === 'sub_move') {
      item.parent = parentOfSub(b.id);
      if (b.id < 0 && action === 'sub_delete') {   // podúkol, který zatím jen čeká na založení
        cancelPending(b.id);
        await saveQueue();
        remember(undefined, true);
        paint();
        return res;
      }
    }
    if (action === 'task_complete') {
      // Víc změn „hotovo / nehotovo“ téhož úkolu ve frontě se sloučí do poslední: po obnovení spojení se jinak odešlou všechny za sebou
      // a Discord ohlásí splnění i vrácení, přestože ve výsledku se nic nezměnilo.
      queue = queue.filter((i, idx) => !(i.action === 'task_complete' && i.body.id === b.id && !(flushing && idx === 0)));
    }
    item.label = labelFor(action, b, item.parent);
    queue.push(item);
    await Promise.all([saveQueue(), saveMeta()]);
    remember(undefined, true);   // kopie dat se uloží hned, ať se změna neztratí, ani kdyby se stránka zavřela
    paint();
    setTimeout(tick, 50);        // je-li spojení v pořádku, odešle se to hned
    return res;
  }

  /* ---------- Odesílání ---------- */
  function mapIds(item) {
    const b = item.body;
    ['id', 'task_id', 'before_id'].forEach(k => { if (typeof b[k] === 'number') b[k] = real(b[k]); });
    return !['id', 'task_id'].some(k => typeof b[k] === 'number' && b[k] < 0);   // záporné číslo bez skutečného protějšku = založení úkolu se nepovedlo
  }

  function report(kind, text) {
    meta.report.push({ at: nowLocalStr(), kind, text });
    if (meta.report.length > 60) meta.report.splice(0, meta.report.length - 60);
  }

  async function send(item) {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), SEND_TIMEOUT);
    let r, data = {};
    try {
      r = await fetch('api.php?action=' + item.action, {
        method: 'POST', credentials: 'same-origin', signal: ctl.signal,
        headers: { 'Content-Type': 'application/json', 'X-CSRF': App.csrf, 'X-Op-Id': item.op, 'X-Queued-At': item.at || '' },   // čas zadání: server ho ukáže v historii úkolu
        body: JSON.stringify(item.body),
      });
      data = await r.json().catch(() => ({}));
    } catch (e) {
      return { kind: 'net' };
    } finally { clearTimeout(to); }
    // Odhlášení z Cloudflare Access (403 bez JSON od aplikace): změna se nezahazuje, zůstane ve frontě a odešle se po novém přihlášení.
    if (typeof Wall !== 'undefined' && Wall.isWall(r, data)) { Wall.notice(); return { kind: 'net' }; }
    if (r.status === 401) return { kind: 'auth', error: data.error || '' };
    if (r.ok) return { kind: 'ok', data };
    if (r.status >= 500 || (r.status === 409 && data.retry)) return { kind: 'retry', error: data.error || ('chyba serveru ' + r.status) };
    return { kind: 'drop', error: data.error || ('chyba ' + r.status) };
  }

  /** Odešle frontu po jedné změně, od nejstarší. Vrací { sent, dropped, left }. */
  function flush() {
    if (flushing) return flushing;
    flushing = (async () => {
      await ready;
      const out = { sent: 0, dropped: 0, left: queue.length };
      let stop = false;
      paint();
      while (queue.length && !stop) {
        const item = queue[0];
        if (!mapIds(item)) {
          queue.shift();
          report('drop', 'Změna se neodeslala: ' + item.label + ' (úkol se nepodařilo založit).');
          out.dropped++;
          await saveQueue();
          continue;
        }
        const r = await send(item);
        if (r.kind === 'net') { setOffline(true); stop = true; break; }
        if (r.kind === 'auth') { authNeeded = true; stop = true; break; }
        if (r.kind === 'retry') {
          item.tries = (item.tries || 0) + 1;
          if (item.tries >= TRIES_MAX) {
            queue.shift();
            report('drop', 'Změna se neodeslala: ' + item.label + ' (' + r.error + ').');
            out.dropped++;
          } else stop = true;
          await saveQueue();
          continue;
        }
        setOffline(false);
        queue.shift();
        if (r.kind === 'ok') {
          const d = r.data || {};
          if (item.action === 'task_create' && d.id) meta.idmap[item.tmp] = d.id;
          if (item.action === 'sub_add' && Array.isArray(d.subs) && d.subs.length) meta.idmap[item.tmp] = Math.max(...d.subs.map(s => +s.id || 0));
          if (item.action === 'task_update' && d.conflict) {
            const t = App.s && task(item.body.id);
            report('conflict', 'Úkol ' + (t ? '„' + t.title + '“' : '') + ': ' + d.conflict.by + ' ho mezitím upravil:a (' + fmtDateTime(d.conflict.at) + '). Tvoje offline změna se uplatnila a přepsala to.');
          }
          out.sent++;
        } else {
          report('drop', 'Změna se neodeslala: ' + item.label + ' (' + r.error + ').');
          out.dropped++;
        }
        await Promise.all([saveQueue(), saveMeta()]);
        paint();
      }
      out.left = queue.length;
      if (!queue.length && out.sent) { doneUntil = Date.now() + DONE_SHOW_MS; clearTimeout(doneTimer); doneTimer = setTimeout(paint, DONE_SHOW_MS + 50); }
      await saveMeta();
      return out;
    })().finally(() => { flushing = null; paint(); });
    return flushing;
  }

  /** Úkol, který byl při odeslání offline založen, dostal skutečné číslo: otevřený detail se přepne na něj. */
  function remapOpen() {
    if (!App.openId || App.openId > 0) return;
    const id = real(App.openId);
    if (id === App.openId) return;
    App.openId = id;
    try { if (App.panelPushed) history.replaceState({ zmrtPanel: id }, '', '#task-' + id); } catch (e) { /* bez historie se nic neděje */ }
  }

  /** Zkouška spojení; vrací { auth, csrf } nebo null. */
  async function ping() {
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), PING_TIMEOUT);
    try {
      const r = await fetch('api.php?action=ping', { cache: 'no-store', credentials: 'same-origin', signal: ctl.signal });
      if (r.status === 403 && typeof Wall !== 'undefined') {   // odhlášení z Cloudflare Access: ne offline, ale potřeba nové přihlášení
        const d0 = await r.json().catch(() => null);
        if (Wall.isWall(r, d0 || {})) Wall.notice();
        return null;
      }
      const d = await r.json();
      return r.ok && d && d.ok ? { auth: !!d.auth, csrf: d.csrf || '' } : null;
    } catch (e) { return null; } finally { clearTimeout(to); }
  }

  /** Zjistí, jestli je zase spojení, odešle frontu a stáhne čerstvá data. */
  function sync() {
    if (syncing) return syncing;
    syncing = (async () => {
      await ready;
      const was = offline;
      const p = await ping();
      if (!p) { setOffline(true); return false; }
      setOffline(false);
      if (!App.s) return true;    // nepřihlášeno / ještě se nenačetlo: o data se postará přihlášení
      if (!p.auth) { authNeeded = queue.length > 0; paint(); return true; }
      authNeeded = false;
      if (p.csrf) App.csrf = p.csrf;
      const r = await flush();
      if (r.sent || r.dropped || was) {
        remapOpen();
        try { if (await loadState(true)) render(); } catch (e) { /* další obnova to srovná */ }
      }
      return true;
    })().finally(() => { syncing = null; paint(); });
    return syncing;
  }

  function tick() {
    if (!App.s || document.body.classList.contains('logged-out')) return;
    if (queue.length || offline || authNeeded) sync();
  }

  /** Volá loadState hned po úspěšném stažení stavu: odešle frontu a když se něco poslalo, stáhne stav znovu. */
  async function afterFetch(data, opened) {
    await ready;
    setOffline(false);
    authNeeded = false;
    const u = data.me ? data.me.kind + ':' + data.me.ref : '';
    if (u && queue.some(i => i.user && i.user !== u)) {   // změny jiného účtu se v tomhle nikdy neodešlou
      const n = queue.filter(i => i.user && i.user !== u).length;
      queue = queue.filter(i => !i.user || i.user === u);
      report('drop', n + ' neodeslaných změn jiného účtu se zahodilo.');
      await Promise.all([saveQueue(), saveMeta()]);
    }
    if (!queue.length || data.must_change || flushing) return data;
    App.csrf = data.csrf;
    const r = await flush();
    if (!r.sent && !r.dropped) return data;
    remapOpen();
    try {
      const again = await api('state');
      again.prefs = data.prefs;
      return again;
    } catch (e) { return data; }
  }

  /* ---------- Stav spojení a hlášení ---------- */
  function setOffline(v) {
    v = !!v;
    if (v === offline) return;
    offline = v;
    paint();
  }

  function paint() {
    if (!document.body) return;
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'off-bar';
      bar.setAttribute('role', 'status');
      bar.setAttribute('aria-live', 'polite');
      bar.hidden = true;
      bar.innerHTML = '<span class="off-ico" aria-hidden="true"></span><span class="off-txt"></span><button type="button" class="off-btn" data-off="go" hidden></button><button type="button" class="off-btn" data-off="rep" hidden></button>';
      bar.addEventListener('click', e => {
        const b = e.target.closest('[data-off]');
        if (!b) return;
        if (b.dataset.off === 'rep') openReport();
        else if (b.dataset.off === 'go') { toast('Zkouším se spojit se serverem…'); sync(); }
      });
      document.body.appendChild(bar);
    }
    const n = queue.length;
    const rep = meta.report.length;
    const loggedOut = document.body.classList.contains('logged-out');
    let txt = '', mode = '', go = '';
    if (!loggedOut) {
      if (flushing && n) { txt = 'Odesílám změny (' + n + ')…'; mode = 'sync'; }
      else if (authNeeded && n) { txt = 'Změny (' + n + ') čekají na přihlášení. Přihlas se znovu, odešlou se samy.'; mode = 'wait'; }
      else if (offline) {
        txt = n ? 'Jsi offline. ' + pl(n) + ' čeká v zařízení a odešle se po připojení.' : 'Jsi offline. Můžeš dál pracovat, změny se po připojení odešlou samy.';
        mode = 'off'; go = 'Zkusit teď';
      } else if (n) { txt = pl(n) + ' čeká na odeslání.'; mode = 'wait'; go = 'Odeslat teď'; }
      else if (rep) { txt = 'Při odesílání offline změn se něco přepsalo nebo nepovedlo.'; mode = 'warn'; }
      else if (Date.now() < doneUntil) { txt = 'Všechny změny jsou odeslané.'; mode = 'ok'; }
    }
    document.body.classList.toggle('is-offline', offline && !loggedOut);
    bar.hidden = !txt;
    bar.dataset.mode = mode;
    $('.off-txt', bar).textContent = txt;
    const goBtn = $('[data-off="go"]', bar), repBtn = $('[data-off="rep"]', bar);
    goBtn.hidden = !go;
    goBtn.textContent = go;
    repBtn.hidden = !(rep && txt);
    repBtn.textContent = 'Co se stalo (' + rep + ')';
  }

  function openReport() {
    if (!meta.report.length) return;
    const li = meta.report.map(r => `<li class="${esc(r.kind)}"><span class="off-when">${esc(fmtDateTime(r.at))}</span> ${esc(r.text)}</li>`).join('');
    const d = openDialog(`<h3>Offline změny: co se stalo</h3>
      <p class="hint" style="margin-top:0">Změny z offline režimu se odeslaly. U těchhle se něco stalo:</p>
      <ul class="off-rep">${li}</ul>
      <div class="actions"><button class="btn primary" id="off-rep-ok">Rozumím</button></div>`);
    $('#off-rep-ok', d).onclick = () => { meta.report = []; doneUntil = 0; saveMeta(); paint(); closeDialog(); };
  }

  /* ---------- Odhlášení, vyčištění ---------- */
  /** Před odhlášením: čekající změny se pokusí odeslat; když to nejde, zeptá se, jestli o ně člověk nechce přijít. */
  async function beforeLogout() {
    await ready;
    if (!queue.length) return true;
    await sync();
    if (!queue.length) return true;
    return confirm('Máš ' + pl(queue.length) + ', které se ještě neodeslaly (jsi offline nebo server neodpovídá).\n\nKdyž se odhlásíš, ztratí se. Odhlásit i tak?');
  }

  /** Smaže všechno, co je v zařízení: frontu, kopii dat i zprávy. */
  async function wipe() {
    await ready;
    clearTimeout(snapTimer);
    snapTimer = null;
    queue = [];
    meta = { idmap: {}, tmp: meta.tmp || 0, report: [] };
    snapPrefs = undefined;
    authNeeded = false;
    await Promise.all([kvDel('queue'), kvDel('meta'), kvDel('snap')]);
    await saveMeta();
    paint();
  }

  /* ---------- Příprava na start bez internetu ---------- */
  /** Stáhne všechny soubory aplikace, ať je service worker má v paměti i pro ty části, které se ještě nikdy neotevřely. */
  async function warm() {
    try {
      if (!navigator.serviceWorker || localStorage.getItem('zmrt-warm') === ASSET_V) return;
      await navigator.serviceWorker.ready;                       // service worker se registruje až po přihlášení
      for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) await new Promise(r => setTimeout(r, 100));
      if (!navigator.serviceWorker.controller) return;           // stránka ještě není pod jeho správou, zkusí se při dalším otevření
      await new Promise(r => setTimeout(r, 1500));
      for (const name of WARM) {
        try { await fetch('assets/' + name + '?v=' + ASSET_V, { credentials: 'same-origin' }); } catch (e) { return; }
        await new Promise(r => setTimeout(r, 120));
      }
      localStorage.setItem('zmrt-warm', ASSET_V);
    } catch (e) { /* bez service workeru se nic nepřipravuje */ }
  }

  window.addEventListener('online', () => { setTimeout(sync, 200); });
  window.addEventListener('offline', () => { setOffline(true); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') tick(); });
  setInterval(tick, TICK_MS);
  // Prohlížeč někdy hlásí „offline“ i při funkčním spojení (VPN, některé sítě): proto se to hned ověří opravdovým dotazem na server.
  ready.then(() => {
    if (!navigator.onLine) { offline = true; ping().then(p => { if (p) setOffline(false); }); }
    paint();
  });

  return {
    ready,
    queueable: action => QUEUEABLE.has(action),
    /** Čekají starší změny (nebo se ví, že spojení není)? Pak se nová změna musí zařadit za ně. */
    holds: () => queue.length > 0 || offline,
    newOp, enqueue, flush, sync, tick, afterFetch, fallback, remember, wipe, beforeLogout, warm, real, remapOpen, paint,
    lost: () => setOffline(true),
    alive: () => { if (offline) { setOffline(false); setTimeout(tick, 50); } },
    pending: () => queue.length,
    isOffline: () => offline,
    reportCount: () => meta.report.length,
    openReport,
    // jen pro zkoušení
    _queue: () => queue.map(i => ({ action: i.action, body: i.body, tmp: i.tmp, label: i.label, op: i.op })),
    _meta: () => meta,
  };
})();
