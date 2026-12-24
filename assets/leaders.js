/* Úkolníček – uživatelé s osobním heslem (jen superadmin) a pozdrav vedoucího po přihlášení
 *  • Vedoucí: každý má svoje heslo a vlastní hlášku, kterou ho úkolníček po přihlášení přivítá.
 *  • Praktikanti: osobní účty s nižšími oprávněními (vidí a smějí jen to, co je nastaveno v „Přístupech“).
 * Hesla nastavuje jen superadmin; jakmile se heslo uloží, ukáže se mu jednou, aby ho mohl předat. */
'use strict';

const Leaders = (() => {
  const GREETING_MAX = 300;
  let st = null;   // { tab, leaders, defaults, accounts, shared, reveal, pwFor, drafts, busy }

  const cz = (n, one, few, many) => n + ' ' + (n === 1 ? one : n >= 2 && n <= 4 ? few : many);
  const since = s => (s ? fmtDateTime(s) : 'zatím nikdy');

  /** Silnější heslo než pro praktikanty: tři slova a číslo (aspoň 8 znaků je vyžadováno serverem). */
  function strongPassword() {
    const words = (typeof PW_WORDS !== 'undefined' && PW_WORDS.length) ? PW_WORDS : ['komar', 'ohnisko', 'borovice', 'stezka'];
    const r = n => { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] % n; };
    return words[r(words.length)] + '-' + words[r(words.length)] + '-' + words[r(words.length)] + '-' + (10 + r(90));
  }

  /* ---------- pozdrav po přihlášení ---------- */
  // Velká karta uprostřed obrazovky nad ztmaveným pozadím, se zvukem. Zavře se tlačítkem, Esc, kliknutím mimo, nebo sama (po 12 s;
  // když na kartu ukážeš myší nebo ji zaostříš, odpočet se zastaví). Zvuk jde v kartě vypnout i zapnout, volba zůstane u účtu.
  const GREET_MS = 12000;
  let greetEl = null, greetTimer = null;
  function closeGreet() {
    clearTimeout(greetTimer);
    const el = greetEl;
    greetEl = null;
    if (!el) return;
    if (typeof Milestone !== 'undefined') Milestone.audio.stop();
    const done = () => { try { if (el.open) el.close(); } catch (e) { /* ignoruj */ } el.remove(); };
    el.classList.add('out');
    setTimeout(done, 260);
  }
  async function greet(info) {
    if (!info || !info.greeting) return;
    closeGreet();
    const el = document.createElement('dialog');
    el.id = 'greet';
    el.className = 'greet';
    el.setAttribute('aria-labelledby', 'greet-t');
    const muted = soundMuted();
    el.innerHTML = `<div class="greet-card">
      <div class="greet-wave" aria-hidden="true">👋</div>
      <p class="greet-t" id="greet-t">${esc(info.greeting)}</p>
      <div class="greet-foot">
        <button type="button" class="btn greet-go" autofocus>Jdeme na to</button>
        <button type="button" class="greet-snd" aria-pressed="${!muted}" title="Zvuk pozdravu a oslav. Když ho vypneš, zůstane vypnutý, dokud ho zase nezapneš.">
          <span class="greet-snd-i">${muted ? ICON.soundOff : ICON.soundOn}</span><span class="greet-snd-t">${muted ? 'Zvuk je vypnutý, zapnout' : 'Zvuk zapnutý, vypnout'}</span></button>
      </div>
      <div class="greet-bar" aria-hidden="true"><i style="animation-duration:${GREET_MS}ms"></i></div>
    </div>`;
    document.body.appendChild(el);
    greetEl = el;
    const arm = () => { clearTimeout(greetTimer); greetTimer = setTimeout(closeGreet, GREET_MS); el.classList.remove('paused'); };
    const pause = () => { clearTimeout(greetTimer); el.classList.add('paused'); };
    el.addEventListener('mouseenter', pause);
    el.addEventListener('mouseleave', arm);
    el.addEventListener('focusin', pause);
    el.addEventListener('focusout', arm);
    el.addEventListener('cancel', e => { e.preventDefault(); closeGreet(); });   // Esc
    el.addEventListener('click', async e => {
      if (e.target.closest('.greet-snd')) {
        const on = soundMuted();                       // je-li vypnuté, zapneme (a naopak)
        await setSoundPref(on);
        const b = $('.greet-snd', el);
        if (b) {
          b.setAttribute('aria-pressed', String(on));
          $('.greet-snd-i', b).innerHTML = on ? ICON.soundOn : ICON.soundOff;
          $('.greet-snd-t', b).textContent = on ? 'Zvuk zapnutý, vypnout' : 'Zvuk je vypnutý, zapnout';
        }
        if (App.s && !$('#dlg').open) render();   // přepínač v patičce ukáže totéž
        return;
      }
      if (e.target.closest('.greet-go') || e.target === el) closeGreet();   // kliknutí na tmavé pozadí kolem karty
    });
    try { el.showModal(); } catch (err) { el.setAttribute('open', ''); }
    arm();
    const go = $('.greet-go', el);
    if (go) go.focus({ preventScroll: true });
    // Zvuk: přehraje se po přihlášení (to je kliknutí, takže ho prohlížeč povolí); při vypnutém zvuku nic.
    if (!muted && await ensureFile('milestone.js') && greetEl === el) Milestone.audio.greet();
  }

  /* ---------- okno „Uživatelé“ ---------- */
  async function load() {
    const [l, p, sp] = await Promise.all([api('leaders'), api('pa_list'), api('super_info')]);
    st.leaders = l.leaders || [];
    st.defaults = l.defaults || [];
    st.accounts = p.accounts || [];
    st.shared = !!p.shared;
    st.sup = sp;
  }

  function keepDrafts() {
    if (!st) return;
    $$('#usr [data-greet]').forEach(t => {
      const id = +t.dataset.greet;
      const l = st.leaders.find(x => x.id === id);
      if (l && t.value !== l.greeting) st.drafts[id] = t.value;
      else delete st.drafts[id];
    });
  }

  function revealHtml() {
    if (!st.reveal) return '';
    return `<div class="usr-reveal" role="status">
      <div><strong>${esc(st.reveal.name)}</strong> má nové heslo. Ukáže se jen teď, předej mu ho (po zavření okna už se nedá zjistit, jen změnit):</div>
      <div class="pw-row"><input type="text" readonly id="u-rev" value="${esc(st.reveal.pw)}" aria-label="Nové heslo pro ${esc(st.reveal.name)}"><button type="button" class="btn sm" data-u="copy">Zkopírovat</button><button type="button" class="btn sm" data-u="hide">Skrýt</button></div>
    </div>`;
  }

  function pwForm(kind, id, min) {
    return `<div class="usr-pwform"><div class="pw-row"><input type="text" id="u-pw-${kind}-${id}" maxlength="60" value="${esc(st.pwVal || '')}" placeholder="nové heslo (aspoň ${min} znaků)" aria-label="Nové heslo" autocomplete="off" autocapitalize="off" spellcheck="false">
      <button type="button" class="btn sm" data-u="gen" data-kind="${kind}" data-id="${id}">Vymyslet</button></div>
      <div class="usr-acts"><button type="button" class="btn sm primary" data-u="pw-ok" data-kind="${kind}" data-id="${id}">Nastavit heslo</button><button type="button" class="btn sm" data-u="pw-cancel">Zrušit</button></div>
      <p class="hint">Uživatele to na všech zařízeních odhlásí, přihlásí se novým heslem.</p></div>`;
  }

  function leaderRow(l) {
    const draft = st.drafts[l.id];
    const val = draft !== undefined ? draft : l.greeting;
    return `<li class="usr-row" data-lid="${l.id}">
      <div class="usr-top">${avatar({ name: l.name, color: l.color }, false)}<strong class="usr-name">${esc(l.name)}</strong>
        <span class="usr-badge ${l.has_password ? 'ok' : 'no'}">${l.has_password ? 'heslo nastaveno' : 'bez hesla (nepřihlásí se)'}</span>
        <span class="muted usr-last">naposledy ${esc(since(l.last_login_at))}</span></div>
      <label class="l" for="g-${l.id}">Osobní hláška po přihlášení</label>
      <textarea id="g-${l.id}" data-greet="${l.id}" rows="2" maxlength="${GREETING_MAX}" placeholder="Prázdné = náhodná z výchozích hlášek">${esc(val)}</textarea>
      <div class="usr-acts">
        <button type="button" class="btn sm" data-u="greet-save" data-id="${l.id}">Uložit hlášku</button>
        <button type="button" class="btn sm" data-u="greet-test" data-id="${l.id}" title="Ukáže hlášku tak, jak ji vedoucí uvidí (jméno se doplní)">Ukázat</button>
        <button type="button" class="btn sm" data-u="pw" data-kind="l" data-id="${l.id}">${l.has_password ? 'Nové heslo' : 'Nastavit heslo'}</button>
        <button type="button" class="btn sm danger-o" data-u="del" data-kind="l" data-id="${l.id}">Odebrat</button>
      </div>
      ${st.pwFor === 'l' + l.id ? pwForm('l', l.id, 8) : ''}
    </li>`;
  }

  function prakRow(a) {
    return `<li class="usr-row" data-aid="${a.id}">
      <div class="usr-top"><span class="av none" aria-hidden="true">${esc((a.name || '?').charAt(0).toUpperCase())}</span>
        <input type="text" class="usr-rename" data-rename="${a.id}" value="${esc(a.name)}" maxlength="60" aria-label="Jméno praktikanta" autocomplete="off">
        <span class="usr-badge ${a.has_password ? 'ok' : 'no'}">${a.has_password ? 'heslo nastaveno' : 'bez hesla (nepřihlásí se)'}</span>
        <span class="muted usr-last">naposledy ${esc(since(a.last_login_at))}</span></div>
      <div class="usr-acts">
        <button type="button" class="btn sm" data-u="pw" data-kind="p" data-id="${a.id}">${a.has_password ? 'Nové heslo' : 'Nastavit heslo'}</button>
        <button type="button" class="btn sm danger-o" data-u="del" data-kind="p" data-id="${a.id}">Odebrat</button>
      </div>
      ${st.pwFor === 'p' + a.id ? pwForm('p', a.id, 6) : ''}
    </li>`;
  }

  function tabLeaders() {
    const taken = new Set(st.leaders.map(l => l.person_id));
    const free = (App.s.people || []).filter(p => p.category_id == null && !taken.has(p.id));
    return `${st.leaders.length
      ? `<ul class="usr-list">${st.leaders.map(leaderRow).join('')}</ul>`
      : '<p class="muted">Zatím nikdo. Vedoucí se přidá výběrem ze seznamu lidí níže.</p>'}
      <h4 class="pp-cat acc-h">Přidat vedoucího</h4>
      ${free.length ? `<div class="usr-add">
        <label class="l" for="u-new-person">Kdo</label>
        <select id="u-new-person">${free.map(p => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select>
        <label class="l" for="u-new-pw">Osobní heslo</label>
        <div class="pw-row"><input type="text" id="u-new-pw" maxlength="60" placeholder="aspoň 8 znaků" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(st.newPw || '')}">
          <button type="button" class="btn sm" data-u="gen-new">Vymyslet</button></div>
        <label class="l" for="u-new-greet">Hláška po přihlášení (nepovinná)</label>
        <textarea id="u-new-greet" rows="2" maxlength="${GREETING_MAX}" placeholder="Prázdné = náhodná z výchozích hlášek"></textarea>
        <div class="usr-acts"><button type="button" class="btn primary sm" data-u="add-leader">Přidat vedoucího</button></div>
      </div>` : '<p class="muted">Všichni lidé ze společného seznamu už jsou vedoucí (nebo žádní nejsou: nové přidáš v „Lidé a Discord“). Lidé zadaní jen pro jednu kategorii vedoucími být nemohou.</p>'}
      <details class="usr-def"><summary>Výchozí hlášky (když vedoucí žádnou vlastní nemá)</summary>
        <ul>${st.defaults.map(g => `<li>${esc(g)}</li>`).join('')}</ul>
        <p class="hint"><code>{jmeno}</code> se v hlášce nahradí jménem vedoucího. Hlášky i hesla mění jen superadmin (tohle okno vedoucí ani nevidí).</p></details>`;
  }

  function tabPrak() {
    return `${st.accounts.length
      ? `<ul class="usr-list">${st.accounts.map(prakRow).join('')}</ul>`
      : '<p class="muted">Zatím žádný osobní účet praktikanta.</p>'}
      <h4 class="pp-cat acc-h">Přidat praktikanta</h4>
      <div class="usr-add">
        <label class="l" for="u-pa-name">Jméno</label>
        <input type="text" id="u-pa-name" maxlength="60" placeholder="Jak se jmenuje" autocomplete="off">
        <label class="l" for="u-pa-pw">Osobní heslo</label>
        <div class="pw-row"><input type="text" id="u-pa-pw" maxlength="60" placeholder="aspoň 6 znaků" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(st.newPw || '')}">
          <button type="button" class="btn sm" data-u="gen-new">Vymyslet</button></div>
        <div class="usr-acts"><button type="button" class="btn primary sm" data-u="add-prak">Přidat praktikanta</button></div>
      </div>
      <p class="hint">Praktikant se přihlásí svým heslem do pole „Heslo pro praktikanty“. Vidí a smí totéž co ostatní praktikanti, tedy jen to, co zpřístupníš v „Přístupech“ (kategorie nebo vybrané úkoly). Komentovat smí, zmiňovat lidi taky, ale sám zmíněný být nemůže.
      ${st.shared ? '' : ' Společné heslo pro praktikanty teď nastavené není, přihlásit se mohou jen ti s osobním heslem.'}</p>`;
  }

  function tabSuper() {
    const sp = st.sup || {};
    const globals = (App.s.people || []).filter(p => p.category_id == null);
    const nl = (st.leaders || []).find(l => l.person_id === sp.person_id);
    return `<div class="usr-add">
      <h4 class="pp-cat acc-h" style="margin-top:2px">Discord ID superadmina</h4>
      <p class="hint" style="margin-top:0">Na tohle ID ti přijde jednorázové heslo, když zapomeneš hlavní heslo (na přihlašovací obrazovce „Zapomenuté heslo“ a jméno <strong>superadmin</strong>). Smí být stejné jako Discord ID vedoucího, třeba tvé vlastní.</p>
      <div class="pw-row"><input type="text" id="s-did" value="${esc(sp.discord_id || '')}" placeholder="Discord ID (např. 123456789012345678)" inputmode="numeric" autocomplete="off" aria-label="Discord ID superadmina">
        <button type="button" class="btn sm primary" data-u="s-did-save">Uložit</button></div>

      <h4 class="pp-cat acc-h">Kdo jsem v seznamu lidí</h4>
      <p class="hint" style="margin-top:0">Vyber sám sebe, ať se ti jako superadminovi ukazují <strong>tvoje zmínky</strong> (@) u úkolů a v přehledu „Moje zmínky“. Komentáře dál podepisuje „Superadmin“.${nl ? ' Jsi zároveň vedoucí, zmínky máš společné s tímto účtem.' : ''}</p>
      <div class="pw-row"><select id="s-person" aria-label="Kdo jsem v seznamu lidí"><option value="0">Nikdo (zmínky nepoužívám)</option>${globals.map(p => `<option value="${p.id}"${p.id === sp.person_id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select>
        <button type="button" class="btn sm primary" data-u="s-person-save">Uložit</button></div>

      <h4 class="pp-cat acc-h">Hlavní heslo</h4>
      <p class="hint" style="margin-top:0">${sp.password_in_app ? 'Teď platí heslo nastavené tady v aplikaci.' : 'Teď platí heslo ze souboru <code>config.php</code>.'} Nové heslo ho nahradí (v <code>config.php</code> můžeš nechat původní, nepoužije se) a všechna ostatní přihlášení superadmina se odhlásí; vedoucí, praktikanti ani hesla k projektům se nemění.</p>
      <label class="l" for="s-cur">Současné hlavní heslo</label>
      <input type="password" id="s-cur" autocomplete="current-password" maxlength="200" autocapitalize="off" spellcheck="false">
      <label class="l" for="s-new">Nové heslo <span class="muted">(aspoň ${sp.password_min || 8} znaků)</span></label>
      <div class="pw-row"><input type="text" id="s-new" maxlength="60" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(st.newPw || '')}">
        <button type="button" class="btn sm" data-u="s-gen">Vymyslet</button></div>
      <div class="usr-acts"><button type="button" class="btn primary sm" data-u="s-pw-save">Změnit hlavní heslo</button></div>
      <p class="hint">Zapomenuté heslo: na přihlašovací obrazovce „Zapomenuté heslo“ (potřebuje Discord ID výše). Když by nešlo vůbec nic, vytvoř na serveru ve složce <code>data/</code> prázdný soubor <code>RESET-SUPERADMIN.txt</code>. Při dalším přihlášení se heslo z aplikace zruší a zase platí heslo z <code>config.php</code>.</p>
    </div>`;
  }

  function draw() {
    const host = $('#usr-body');
    if (!host) return;
    host.innerHTML = revealHtml() + `<div class="dlg-err" id="u-err" role="alert"></div>` + (st.tab === 'p' ? tabPrak() : st.tab === 's' ? tabSuper() : tabLeaders());
    $$('.usr-tabs [data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === st.tab)));
    const n1 = $('#usr-n-l'), n2 = $('#usr-n-p');
    if (n1) n1.textContent = st.leaders.length ? String(st.leaders.length) : '';
    if (n2) n2.textContent = st.accounts.length ? String(st.accounts.length) : '';
  }

  const err = msg => { const e = $('#u-err'); if (e) e.textContent = msg || ''; };

  async function run(fn) {
    if (st.busy) return;
    st.busy = true;
    err('');
    try { await fn(); } catch (e) { err(e.message); } finally { if (st) st.busy = false; }
  }

  const delTimers = {};
  function twoStep(btn, key, label) {
    if (btn.dataset.sure === '1') { clearTimeout(delTimers[key]); return true; }
    btn.dataset.sure = '1';
    btn.dataset.label = btn.textContent;
    btn.textContent = label;
    btn.classList.add('sure');
    clearTimeout(delTimers[key]);
    delTimers[key] = setTimeout(() => { btn.dataset.sure = ''; btn.textContent = btn.dataset.label; btn.classList.remove('sure'); }, 4500);
    return false;
  }

  async function onClick(e) {
    const b = e.target.closest('[data-u]');
    if (!b || !st) return;
    const u = b.dataset.u, id = +(b.dataset.id || 0), kind = b.dataset.kind;
    if (u === 'copy') {
      const el = $('#u-rev');
      try { await navigator.clipboard.writeText(st.reveal.pw); toast('Heslo je zkopírované.'); } catch (x) { if (el) { el.focus(); el.select(); } }
      return;
    }
    if (u === 'hide') { st.reveal = null; return draw(); }
    if (u === 'gen-new') {
      const el = $('#u-new-pw') || $('#u-pa-pw');
      if (el) { el.value = strongPassword(); st.newPw = el.value; el.focus(); }
      return;
    }
    if (u === 'gen') {
      const el = $(`#u-pw-${kind}-${id}`);
      if (el) { el.value = strongPassword(); st.pwVal = el.value; el.focus(); }
      return;
    }
    if (u === 'pw') {
      keepDrafts();
      st.pwFor = st.pwFor === kind + id ? null : kind + id;
      st.pwVal = '';
      draw();
      const el = $(`#u-pw-${kind}-${id}`);
      if (el) el.focus();
      return;
    }
    if (u === 'pw-cancel') { st.pwFor = null; st.pwVal = ''; return draw(); }
    if (u === 'pw-ok') {
      const el = $(`#u-pw-${kind}-${id}`);
      const pw = el ? el.value.trim() : '';
      if (!pw) { err('Napiš heslo, nebo klikni na „Vymyslet“.'); return; }
      return run(async () => {
        keepDrafts();
        const res = await api(kind === 'l' ? 'leader_password' : 'pa_password', { id, password: pw });
        const who = kind === 'l' ? st.leaders.find(x => x.id === id) : st.accounts.find(x => x.id === id);
        st.reveal = { name: who ? who.name : '', pw: res.password || pw };
        st.pwFor = null; st.pwVal = '';
        if (kind === 'l') st.leaders = res.leaders || st.leaders; else st.accounts = res.accounts || st.accounts;
        draw();
        toast('Heslo je nastavené.');
      });
    }
    if (u === 's-gen') {
      const el = $('#s-new');
      if (el) { el.value = strongPassword(); st.newPw = el.value; el.focus(); }
      return;
    }
    if (u === 's-did-save') {
      const did = ($('#s-did') || {}).value.trim();
      return run(async () => {
        const res = await api('super_save', { discord_id: did });
        st.sup = Object.assign(st.sup || {}, res);
        toast(did ? 'Discord ID superadmina je uložené.' : 'Discord ID superadmina je smazané, zapomenuté heslo se nepošle.');
      });
    }
    if (u === 's-person-save') {
      const pid = +($('#s-person') || {}).value || 0;
      return run(async () => {
        const res = await api('super_save', { person_id: pid });
        st.sup = Object.assign(st.sup || {}, res);
        await loadState().catch(() => {});
        render();
        draw();
        toast(pid ? 'Zmínky se teď ukazují jako pro „' + ((person(pid) || {}).name || '') + '“.' : 'Zmínky pro superadmina jsou vypnuté.');
      });
    }
    if (u === 's-pw-save') {
      const cur = ($('#s-cur') || {}).value || '';
      const pw = ($('#s-new') || {}).value.trim();
      if (!cur) { $('#s-cur').focus(); return err('Napiš současné hlavní heslo.'); }
      if (!pw) { $('#s-new').focus(); return err('Napiš nové heslo, nebo klikni na „Vymyslet“.'); }
      return run(async () => {
        const res = await api('super_save', { password: pw, current_password: cur });
        st.sup = Object.assign(st.sup || {}, res);
        st.reveal = { name: 'Superadmin', pw };
        st.newPw = '';
        draw();
        toast('Hlavní heslo je změněné. Ostatní přihlášení superadmina se odhlásila.');
      });
    }
    if (u === 'greet-save') {
      const ta = $(`[data-greet="${id}"]`);
      return run(async () => {
        const res = await api('leader_save', { id, greeting: ta ? ta.value : '' });
        st.leaders = res.leaders || st.leaders;
        delete st.drafts[id];
        keepDrafts();
        draw();
        toast('Hláška je uložená.');
      });
    }
    if (u === 'greet-test') {
      const l = st.leaders.find(x => x.id === id);
      const ta = $(`[data-greet="${id}"]`);
      const txt = (ta && ta.value.trim()) || (st.defaults[0] || '');
      return greet({ greeting: txt.replace(/\{jm[eé]no\}/g, l ? l.name : '') });   // ukázka (se zvukem, pokud není ztlumený)
    }
    if (u === 'del') {
      const who = kind === 'l' ? st.leaders.find(x => x.id === id) : st.accounts.find(x => x.id === id);
      if (!twoStep(b, kind + id, 'Odebrat?')) return;
      return run(async () => {
        keepDrafts();
        const res = await api(kind === 'l' ? 'leader_delete' : 'pa_delete', { id });
        if (kind === 'l') st.leaders = res.leaders || []; else st.accounts = res.accounts || [];
        if (st.pwFor === kind + id) st.pwFor = null;
        draw();
        await loadState().catch(() => {});
        render();
        toast((who ? who.name : 'Uživatel') + (kind === 'l' ? ' už není vedoucí a je odhlášený.' : ' už nemá účet a je odhlášený.'));
      });
    }
    if (u === 'add-leader') {
      const pid = +($('#u-new-person') || {}).value;
      const pw = ($('#u-new-pw') || {}).value.trim();
      const greeting = ($('#u-new-greet') || {}).value || '';
      if (!pid) return err('Vyber člověka.');
      return run(async () => {
        keepDrafts();
        const who = (App.s.people || []).find(p => p.id === pid);
        const res = await api('leader_save', { person_id: pid, password: pw, greeting });
        st.leaders = res.leaders || st.leaders;
        st.newPw = '';
        st.reveal = pw ? { name: who ? who.name : '', pw: res.password || pw } : null;
        draw();
        toast(pw ? 'Vedoucí je přidaný.' : 'Vedoucí je přidaný, ale bez hesla se nepřihlásí.');
      });
    }
    if (u === 'add-prak') {
      const name = ($('#u-pa-name') || {}).value.trim();
      const pw = ($('#u-pa-pw') || {}).value.trim();
      if (!name) { $('#u-pa-name').focus(); return err('Praktikant potřebuje jméno.'); }
      return run(async () => {
        keepDrafts();
        const res = await api('pa_save', { name, password: pw });
        st.accounts = res.accounts || st.accounts;
        st.newPw = '';
        st.reveal = pw ? { name, pw: res.password || pw } : null;
        draw();
        await loadState().catch(() => {});
        render();
        toast(pw ? 'Praktikant je přidaný.' : 'Praktikant je přidaný, ale bez hesla se nepřihlásí.');
      });
    }
  }

  async function onRename(e) {
    const t = e.target.closest('[data-rename]');
    if (!t || !st) return;
    const id = +t.dataset.rename;
    const a = st.accounts.find(x => x.id === id);
    const name = t.value.trim();
    if (!a || name === a.name) return;
    if (!name) { t.value = a.name; return; }
    return run(async () => {
      try {
        const res = await api('pa_save', { id, name });
        st.accounts = res.accounts || st.accounts;
        toast('Jméno je změněné.');
      } catch (x) { t.value = a.name; throw x; }
      draw();
    });
  }

  async function openUsers(tab) {
    if (!isSuper()) return;
    st = { tab: tab === 's' || tab === 'p' ? tab : 'l', sup: null, leaders: [], defaults: [], accounts: [], shared: false, reveal: null, pwFor: null, pwVal: '', newPw: '', drafts: {}, busy: false };
    openDialog(`<div id="usr" class="usr">
      <h3>Uživatelé</h3>
      <p class="hint" style="margin-top:0">Tady jako superadmin zakládáš účty s osobním heslem. Na přihlašovací obrazovce je pro ně vlastní pole: vedoucí zadává „Osobní heslo vedoucího“, praktikant „Heslo pro praktikanty“. Vedoucí, kteří zapomenou heslo, si na přihlašovací obrazovce nechají poslat jednorázové heslo na Discord (potřebují vyplněné Discord ID v „Lidé a Discord“).</p>
      <div class="usr-tabs" role="tablist">
        <button type="button" role="tab" data-tab="l" aria-selected="true">Vedoucí <span class="usr-n" id="usr-n-l"></span></button>
        <button type="button" role="tab" data-tab="p" aria-selected="false">Praktikanti <span class="usr-n" id="usr-n-p"></span></button>
        <button type="button" role="tab" data-tab="s" aria-selected="false">Superadmin</button>
      </div>
      <div id="usr-body"><p class="muted">Načítám…</p></div>
      <div class="actions"><button class="btn" id="usr-close">Zavřít</button></div>
    </div>`);
    const root = $('#usr');
    $('#usr-close').onclick = closeDialog;
    root.addEventListener('click', e => {
      const t = e.target.closest('[data-tab]');
      if (t && st) { keepDrafts(); st.tab = t.dataset.tab; st.pwFor = null; st.pwVal = ''; st.newPw = ''; return draw(); }
      onClick(e);
    });
    root.addEventListener('focusout', onRename);
    root.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target.matches('[data-rename]')) { e.preventDefault(); e.target.blur(); }
      else if (e.key === 'Enter' && e.target.matches('#s-did')) { e.preventDefault(); onClick({ target: $('[data-u="s-did-save"]') }); }
      else if (e.key === 'Enter' && e.target.matches('#s-cur, #s-new')) { e.preventDefault(); onClick({ target: $('[data-u="s-pw-save"]') }); }
      else if (e.key === 'Enter' && e.target.matches('#u-new-pw, #u-new-person')) { e.preventDefault(); onClick({ target: $('[data-u="add-leader"]') }); }
      else if (e.key === 'Enter' && e.target.matches('#u-pa-name, #u-pa-pw')) { e.preventDefault(); onClick({ target: $('[data-u="add-prak"]') }); }
      else if (e.key === 'Enter' && e.target.matches('[id^="u-pw-"]')) { e.preventDefault(); const b = $('[data-u="pw-ok"]', root); if (b) onClick({ target: b }); }
    });
    root.addEventListener('input', e => {
      if (e.target.id === 'u-new-pw' || e.target.id === 'u-pa-pw' || e.target.id === 's-new') st.newPw = e.target.value;
      else if (/^u-pw-/.test(e.target.id)) st.pwVal = e.target.value;
    });
    $('#dlg').addEventListener('close', () => { st = null; }, { once: true });   // heslo, které se ukázalo, v paměti nezůstane
    try {
      await load();
      draw();
    } catch (e) {
      const b = $('#usr-body');
      if (b) b.innerHTML = `<div class="dlg-err" role="alert">${esc(e.message)}</div>`;
    }
  }

  return { greet, openUsers, strongPassword };
})();
