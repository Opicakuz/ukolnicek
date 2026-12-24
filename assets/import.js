/* Import úkolů z CSV do jedné kategorie (jednorázově). Otevírá se malou ikonkou v nastavení kategorie (📥).
 *
 * Soubor se čte tady v prohlížeči: rozpozná se kódování (UTF-8, jinak Windows-1250, UTF-16), oddělovač (; , tabulátor |), uvozovky
 * a víceřádkové buňky. Sloupce se podle záhlaví samy přiřadí (Název úkolu, Řešitel, Spoluřešitelé, Deadline, Popis, Zdroj, Hotovo),
 * jde je ale přehodit. Jména lidí se spárují s lidmi v úkolníčku (co se nespáruje, jde ručně přiřadit nebo vynechat). Před vložením je
 * náhled a hlášení o všem, co se přeskočí nebo změní. Server (api.php, task_import) úkoly založí v jedné transakci. */
const CsvImport = (() => {
  const ROLES = [
    ['', '— nepoužít —'],
    ['title', 'Název úkolu'],
    ['assignee', 'Hlavní pachatel (řešitel)'],
    ['helpers', 'Spolupachatelé (spoluřešitelé)'],
    ['due', 'Smrtolajna (termín)'],
    ['desc', 'Popis'],
    ['source', 'Zdroj (připíše se do popisu)'],
    ['done', 'Hotovo (ano / ne; hotové řádky jdou nahrát jako hotové)'],
  ];
  // Rozpoznávání záhlaví: bez diakritiky, malými písmeny, jen písmena a číslice.
  const ALIASES = {
    title: ['nazevukolu', 'nazev', 'ukol', 'ukoly', 'name', 'task', 'taskname', 'title', 'nazevtasku', 'predmet'],
    assignee: ['resitel', 'hlavniresitel', 'hlavnipachatel', 'pachatel', 'assignee', 'prirazeno', 'prirazenokomu', 'odpovednaosoba', 'zodpovedny', 'zodpovedna'],
    helpers: ['spoluresitele', 'spoluresitel', 'spolupachatele', 'spolupachatel', 'collaborators', 'helpers', 'dalsilide', 'pomocnici'],
    due: ['deadline', 'termin', 'termine', 'datum', 'duedate', 'due', 'smrtolajna', 'terminsplneni', 'dokdy'],
    desc: ['popis', 'poznamka', 'poznamky', 'notes', 'description', 'komentar', 'detail'],
    source: ['zdroj', 'source', 'projekt', 'sekce', 'section', 'akce'],
    done: ['hotovo', 'splneno', 'dokonceno', 'completed', 'completedat', 'done', 'vyrizeno'],
  };
  const MAX_ROWS = 1000;      // jako IMPORT_MAX_ROWS v api.php
  const TITLE_MAX = 300;      // delší názvy server ořízne; tady se místo toho zkrátí a celé znění jde do popisu
  const NOTIFY_MAX = 40;      // jako IMPORT_NOTIFY_MAX v api.php
  const PREVIEW_ROWS = 8;

  const flat = s => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const plain = s => flat(s).replace(/[^a-z0-9]+/g, '');
  const nameKey = s => flat(s).replace(/\s+/g, ' ').trim();
  const roleOfHeader = h => { const k = plain(h); if (!k) return ''; for (const r of Object.keys(ALIASES)) if (ALIASES[r].includes(k)) return r; return ''; };
  const titleKey = s => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();

  /* ---------- Čtení souboru ---------- */
  /** Bajty → text. UTF-8 (i s BOM), UTF-16 s BOM; jinak se předpokládá Windows-1250 (český Excel). Vrací { text, legacy }. */
  function decode(buf) {
    const b = new Uint8Array(buf);
    if (b.length >= 2 && b[0] === 0xFF && b[1] === 0xFE) return { text: new TextDecoder('utf-16le').decode(b), legacy: false };
    if (b.length >= 2 && b[0] === 0xFE && b[1] === 0xFF) return { text: new TextDecoder('utf-16be').decode(b), legacy: false };
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(b), legacy: false };
    } catch (e) {
      return { text: new TextDecoder('windows-1250').decode(b), legacy: true };
    }
  }

  /** Oddělovač podle prvních řádků (mimo uvozovky): ; , tabulátor nebo |. Při shodě vyhrává středník (český Excel). */
  function detectDelim(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim() !== '' && !/^sep=/i.test(l)).slice(0, 6).map(l => l.replace(/"[^"]*"/g, ''));
    let best = ';', bestN = 0;
    for (const d of [';', ',', '\t', '|']) {
      const n = lines.reduce((s, l) => s + l.split(d).length - 1, 0);
      if (n > bestN) { best = d; bestN = n; }
    }
    return best;
  }

  /** CSV podle RFC 4180: uvozovky, zdvojená uvozovka uvnitř, nové řádky v uvozovkách. Prázdné řádky se zahodí. */
  function parse(text) {
    text = String(text ?? '').replace(/^﻿/, '');
    let sep = null;
    const m = text.match(/^sep=(.)\r?\n/i);   // řádek „sep=;“ z Excelu
    if (m) { sep = m[1]; text = text.slice(m[0].length); }
    const d = sep || detectDelim(text);
    const rows = [];
    let row = [], cell = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; }
        else cell += c;
      } else if (c === '"' && cell.trim() === '') { q = true; cell = ''; }
      else if (c === d) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    const clean = rows.map(r => r.map(c => c.trim())).filter(r => r.some(c => c !== ''));
    return { delim: d, rows: clean };
  }

  /** Datum z textu: 2026-12-31, 31. 12. 2026, 31.12.26, 31/12/2026 (i s časem za ním). null = prázdné, { bad: true } = nejde přečíst. */
  function parseDate(s) {
    s = String(s ?? '').trim();
    if (!s) return null;
    let y, mo, d, m;
    if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s,].*)?$/))) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if ((m = s.match(/^(\d{1,2})\s*[.\/-]\s*(\d{1,2})\s*[.\/-]\s*(\d{2}|\d{4})(?:[T\s,].*)?$/))) {
      d = +m[1]; mo = +m[2]; y = +m[3];
      if (m[3].length === 2) y += 2000;
      if (mo > 12 && d <= 12) [d, mo] = [mo, d];   // 12/31/2026 (americký zápis)
    } else return { bad: true };
    const t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return { bad: true };
    return { iso: `${String(y).padStart(4, '0')}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}` };
  }
  const isDoneVal = v => { v = flat(v).trim(); return v !== '' && !/^(0|ne|no|n|false|nepravda|-)$/.test(v); };
  const splitNames = v => String(v ?? '').split(/\s*[;,\/+]\s*|\s+a\s+/i).map(x => x.trim()).filter(Boolean);
  const todayIso = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const czN = (n, a, b, c) => n + ' ' + (n === 1 ? a : n >= 2 && n <= 4 ? b : c);

  /* ---------- Průvodce ---------- */
  function open(catId) {
    const cat0 = cat(catId);
    if (!cat0) return;
    // Lidé k párování. Úkoly nahrané jako nehotové smějí mít jen ty, které se v kategorii nabízejí; u hotových (zpětně vložených) smí být i člověk,
    // který se už „nenabízí“ (třeba odešel z oddílu), ale do historie patří.
    const peopleOpen = peopleFor(null, catId);
    const peopleAll = App.s.people.filter(p => p.category_id == null || p.category_id === catId);
    const keysOf = list => list.map(p => ({ p, key: nameKey(p.name), words: nameKey(p.name).split(/[^a-z0-9]+/).filter(Boolean) }));
    const pKeysOpen = keysOf(peopleOpen), pKeysAll = keysOf(peopleAll);
    // Spárování jména z CSV s člověkem: přesná shoda; jinak jediný člověk, který má to jméno jako slovo (Šárka ↔ Šárka Nováková, Opičák ↔ Ondřej „Opičák“ Turek).
    const matchPerson = name => {
      const k = nameKey(name);
      if (!k) return 0;
      const pKeys = S.mode === 'open' ? pKeysOpen : pKeysAll;
      const exact = pKeys.filter(x => x.key === k);
      if (exact.length === 1) return exact[0].p.id;
      const w = k.split(/[^a-z0-9]+/).filter(Boolean);
      const some = pKeys.filter(x => w.length && w.every(t => x.words.includes(t)));
      return some.length === 1 ? some[0].p.id : 0;
    };
    const existing = new Set(App.s.tasks.filter(t => t.category_id === catId).map(t => titleKey(t.title)));
    const S = { rows: [], hdr: true, roles: [], fileName: '', legacy: false, delim: ';', map: {}, items: [], busy: false, mode: 'open', modeSet: false };

    openDialog(`
      <h3>Import úkolů z CSV do kategorie „${esc(cat0.name)}“</h3>
      <div class="imp">
        <div id="imp-s1">
          <p class="hint">Jednorázově vloží úkoly ze souboru CSV (z Excelu, Google tabulky, Asany…). Oddělovač i kódování se poznají samy. První řádek může být záhlaví, třeba „Název úkolu; Řešitel; Spoluřešitelé; Deadline“.</p>
          <label class="l" for="imp-file">Soubor CSV</label>
          <input type="file" id="imp-file" accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values,application/vnd.ms-excel">
          <label class="l" for="imp-paste">…nebo vlož text</label>
          <textarea id="imp-paste" rows="4" placeholder="Název úkolu;Řešitel;Deadline&#10;Koupit stany;Šárka;2027-05-01" spellcheck="false"></textarea>
          <div><button type="button" class="btn sm" id="imp-load">Načíst vložený text</button></div>
        </div>
        <div id="imp-s2" hidden>
          <p class="imp-file" id="imp-fileinfo"></p>
          <label class="imp-chk"><input type="checkbox" id="imp-hdr" checked> První řádek je záhlaví</label>
          <table class="imp-cols" id="imp-cols"><thead><tr><th>Sloupec v souboru</th><th>Ukázka</th><th>Použít jako</th></tr></thead><tbody></tbody></table>
          <div id="imp-names"></div>
          <div class="imp-opts" id="imp-opts">
            <label class="l" for="imp-mode">Jak úkoly nahrát</label>
            <select id="imp-mode" aria-describedby="imp-modeh">
              <option value="open">Jako nehotové (k vyřízení)</option>
              <option value="done">Jako hotové (splněno v den smrtolajny)</option>
              <option value="col">Podle sloupce „Hotovo“</option>
            </select>
            <p class="hint" id="imp-modeh"></p>
            <label class="imp-chk"><input type="checkbox" id="imp-dup" checked> Přeskočit úkoly, které v kategorii už jsou (stejný název)</label>
            <label class="imp-chk" id="imp-pastl" hidden><input type="checkbox" id="imp-past" checked> <span id="imp-pastt"></span></label>
            <p class="hint" id="imp-pasth" hidden></p>
            <label class="imp-chk"><input type="checkbox" id="imp-notify"> Poslat pachatelům oznámení o přiřazení (Discord)</label>
            <p class="hint" id="imp-notifyh"></p>
            <label class="l" for="imp-ev">Přiřadit všechny importované úkoly k akci <span class="muted">(nepovinné)</span></label>
            ${eventPickerHtml('imp-ev').replace('spolu s úkolem', 'spolu s importem')}
          </div>
          <div id="imp-prev"></div>
        </div>
        <div class="dlg-err" id="imp-err" role="alert"></div>
        <div class="actions"><button type="button" class="btn" id="imp-cancel">Zrušit</button><button type="button" class="btn primary" id="imp-go" disabled>Importovat</button></div>
      </div>`);
    eventPickerFill('imp-ev', '');
    eventPickerBind('imp-ev');
    const err = m => { $('#imp-err').textContent = m || ''; };
    $('#imp-cancel').onclick = closeDialog;

    /* --- sloupce → položky --- */
    const colRole = i => S.roles[i] || '';
    const colOf = role => S.roles.findIndex(r => r === role);
    const body = () => (S.hdr ? S.rows.slice(1) : S.rows);

    function derive() {
      const cT = colOf('title'), cA = colOf('assignee'), cH = colOf('helpers'), cD = colOf('due'), cDe = colOf('desc'), cS = colOf('source'), cDo = colOf('done');
      const cell = (r, i) => (i >= 0 ? (r[i] ?? '').trim() : '');
      const seen = new Set();
      const items = [];
      for (const r of body()) {
        let title = cell(r, cT).replace(/\s+/g, ' ');
        let desc = cell(r, cDe);
        let long = false;
        if (title.length > TITLE_MAX) {   // příliš dlouhý název: začátek zůstane v názvu, celé znění jde do popisu
          long = true;
          desc = [title, desc].filter(Boolean).join('\n\n');
          title = title.slice(0, TITLE_MAX - 1).replace(/\s+\S*$/, '') + '…';
        }
        const it = { title, long, aName: cell(r, cA), hNames: splitNames(cell(r, cH)), dueRaw: cell(r, cD), due: null, dueBad: false, desc, src: cell(r, cS), doneCol: cDo >= 0 && isDoneVal(cell(r, cDo)), isDone: false, dupe: false };
        const pd = parseDate(it.dueRaw);
        if (pd && pd.bad) it.dueBad = true; else if (pd) it.due = pd.iso;
        const k = titleKey(title);
        it.dupe = k !== '' && (existing.has(k) || seen.has(k));
        if (k !== '') seen.add(k);
        items.push(it);
      }
      for (const it of items) it.isDone = S.mode === 'done' || (S.mode === 'col' && it.doneCol);
      S.items = items;
    }
    const aNames = () => {   // jména z CSV → kolikrát se vyskytují (hlavní i spolu)
      const n = new Map();
      for (const it of S.items) {
        if (!it.title || (S.mode === 'open' && it.doneCol)) continue;
        for (const nm of [it.aName, ...it.hNames]) { if (!nm) continue; const k = nameKey(nm); const e = n.get(k) || { name: nm, n: 0 }; e.n++; n.set(k, e); }
      }
      return n;
    };
    const personOf = nm => { const k = nameKey(nm); return k in S.map ? S.map[k] : 0; };

    function renderCols() {
      const maxc = Math.max(...S.rows.map(r => r.length), 1);
      const head = S.hdr ? S.rows[0] : [];
      const samples = body().slice(0, 3);
      const tb = $('#imp-cols tbody');
      tb.innerHTML = Array.from({ length: maxc }, (_, i) => {
        const name = S.hdr && head[i] ? head[i] : 'Sloupec ' + (i + 1);
        const smp = samples.map(r => (r[i] ?? '').trim()).filter(Boolean).slice(0, 2).map(s => s.length > 36 ? s.slice(0, 35) + '…' : s).join(' · ');
        return `<tr><td>${esc(name)}</td><td class="muted">${esc(smp)}</td><td><select data-col="${i}" aria-label="Použít sloupec ${esc(name)} jako">${ROLES.map(([v, l]) => `<option value="${v}"${colRole(i) === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></td></tr>`;
      }).join('');
    }

    function renderNames() {
      const names = aNames();
      // Nová jména se spárují automaticky; co už uživatel vybral, zůstává.
      for (const [k, e] of names) if (!(k in S.map)) S.map[k] = matchPerson(e.name);
      const un = [...names].filter(([k]) => !S.map[k]);
      const ok = [...names].filter(([k]) => S.map[k]);
      const people = S.mode === 'open' ? peopleOpen : peopleAll;
      const opt = sel => `<option value="0">— nepřiřazovat —</option>` + people.map(p => `<option value="${p.id}"${p.id === sel ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
      $('#imp-names').innerHTML = names.size ? `<label class="l">Lidé ze souboru</label>
        ${ok.length ? `<p class="hint">Spárováno: ${ok.map(([k, e]) => `<strong>${esc(e.name)}</strong> → ${esc((App.s.people.find(p => p.id === S.map[k]) || {}).name || '')} (${e.n}×)`).join(', ')}.</p>` : ''}
        ${un.length ? `<p class="hint">Tohle jméno v úkolníčku nikoho nepřipomíná. Vyber, o koho jde, jinak se úkol založí bez něj (člověka tu nezakládám):</p>
        <table class="imp-names">${un.map(([k, e]) => `<tr><td>${esc(e.name)} <span class="muted">(${e.n}×)</span></td><td><select data-nm="${esc(k)}" aria-label="Kdo je ${esc(e.name)}">${opt(0)}</select></td></tr>`).join('')}</table>` : ''}` : '';
    }

    function renderPreview() {
      // Režim nahrávání: „Podle sloupce Hotovo“ jde jen tehdy, když takový sloupec je. Změna okruhu lidí (nabízení / všichni) znovu spáruje jména.
      const hasDoneCol = colOf('done') >= 0;
      if (!hasDoneCol && S.mode === 'col') S.mode = 'open';
      if (!S.modeSet && hasDoneCol && S.mode === 'open') S.mode = 'col';   // sloupec Hotovo je, tak se rozumně použije (dokud uživatel nevybere sám)
      const wantAll = S.mode !== 'open';
      if (S.poolAll !== undefined && S.poolAll !== wantAll) S.map = {};
      S.poolAll = wantAll;
      const md = $('#imp-mode');
      md.value = S.mode;
      md.querySelector('option[value="col"]').disabled = !hasDoneCol;
      $('#imp-modeh').textContent = S.mode === 'done'
        ? 'Úkoly vzniknou rovnou jako splněné: datum splnění je jejich smrtolajna (bez smrtolajny dnešek). Započítají se do statistik, ale bez oslav, milníků a zpráv na Discord, protože jde o historii.'
        : S.mode === 'col'
          ? 'Řádky označené ve sloupci „Hotovo“ vzniknou jako splněné (datum splnění = jejich smrtolajna, bez oslav a zpráv), ostatní jako nehotové.'
          : hasDoneCol ? 'Řádky označené ve sloupci „Hotovo“ se přeskočí; ostatní vzniknou jako nehotové.' : 'Úkoly vzniknou jako nehotové, k vyřízení.';
      derive();
      renderNames();
      const cT = colOf('title');
      const dupOn = $('#imp-dup').checked;
      const skipCol = S.mode === 'open';   // hotové řádky se jen přeskočí
      const usable = S.items.filter(it => it.title && !(skipCol && it.doneCol));
      const noTitle = S.items.filter(it => !it.title && !(skipCol && it.doneCol)).length;
      const done = skipCol ? S.items.filter(it => it.doneCol).length : 0;
      const dupes = usable.filter(it => it.dupe).length;
      const toImport = usable.filter(it => !(dupOn && it.dupe));
      const bad = usable.filter(it => it.dueBad);
      const openRows = toImport.filter(it => !it.isDone);
      const doneRows = toImport.filter(it => it.isDone);
      const past = openRows.filter(it => it.due && daysUntil(it.due) < 0);
      const doneNoDue = doneRows.filter(it => !it.due).length;
      const doneFuture = doneRows.filter(it => it.due && daysUntil(it.due) > 0).length;
      const unmatched = toImport.filter(it => (it.aName && !personOf(it.aName)) || it.hNames.some(n => !personOf(n))).length;
      const withPeople = openRows.filter(it => personOf(it.aName) || it.hNames.some(personOf)).length;
      S.toImport = toImport;
      S.pre = { dupes: dupOn ? dupes : 0, empty: noTitle, done };

      const pl = $('#imp-pastl');
      pl.hidden = !past.length;
      $('#imp-pastt').textContent = `Termíny, které už uplynuly (${past.length}), nepřebírat: úkol vznikne bez termínu a původní termín se připíše do popisu`;
      const ph = $('#imp-pasth');
      ph.hidden = !past.length || $('#imp-past').checked;
      ph.textContent = 'Úkoly s prošlým termínem budou rovnou po smrtolajně (červeně). Připomínky se u nich hned nerozešlou, ale potom se opakují jako u každého úkolu po smrtolajně.';
      const nt = $('#imp-notify');
      const tooMany = withPeople > NOTIFY_MAX;
      nt.disabled = tooMany || !withPeople;
      if (nt.disabled) nt.checked = false;
      $('#imp-notifyh').textContent = !withPeople ? (doneRows.length ? 'Žádný nehotový úkol nemá pachatele (hotové úkoly se neoznamují).' : 'Žádný úkol nemá pachatele.')
        : tooMany ? `Oznámení se při importu posílají nejvýš u ${NOTIFY_MAX} úkolů najednou (tady jich je ${withPeople}).`
        : nt.checked ? `Pachatelé dostanou zprávu o každém přiřazeném úkolu (${withPeople}).`
        : 'Bez oznámení: pachatelé se o úkolech dozvědí až z úkolníčku (a z běžných připomínek před termínem).';

      const warn = [];
      if (S.legacy) warn.push('Soubor nebyl v UTF-8, přečetl jsem ho jako Windows-1250. Zkontroluj, že jsou v náhledu správně háčky a čárky.');
      if (cT < 0) warn.push('<strong>Žádný sloupec není určený jako název úkolu.</strong> Vyber ho nahoře.');
      if (noTitle) warn.push(`${czN(noTitle, 'řádek bez názvu se přeskočí', 'řádky bez názvu se přeskočí', 'řádků bez názvu se přeskočí')}.`);
      if (done) warn.push(`${czN(done, 'hotový řádek se přeskočí', 'hotové řádky se přeskočí', 'hotových řádků se přeskočí')} (sloupec „Hotovo“).`);
      if (doneRows.length) warn.push(`${czN(doneRows.length, 'úkol vznikne jako hotový', 'úkoly vzniknou jako hotové', 'úkolů vznikne jako hotových')}: datum splnění je jejich smrtolajna.`);
      if (doneNoDue) warn.push(`${czN(doneNoDue, 'hotový úkol nemá smrtolajnu', 'hotové úkoly nemají smrtolajnu', 'hotových úkolů nemá smrtolajnu')}: jako datum splnění se použije dnešek (${esc(fmtDateTime(todayIso()))}).`);
      if (doneFuture) warn.push(`${czN(doneFuture, 'hotový úkol má smrtolajnu v budoucnosti', 'hotové úkoly mají smrtolajnu v budoucnosti', 'hotových úkolů má smrtolajnu v budoucnosti')}: splnit jde jen zpětně, takže se použije dnešek.`);
      const longN = toImport.filter(it => it.long).length;
      if (longN) warn.push(`${czN(longN, 'název je', 'názvy jsou', 'názvů je')} delší než ${TITLE_MAX} znaků: v názvu zůstane začátek a celé znění se připíše do popisu úkolu.`);
      if (dupes) warn.push(dupOn ? `${czN(dupes, 'duplicita se přeskočí', 'duplicity se přeskočí', 'duplicit se přeskočí')} (úkol se stejným názvem už v kategorii je, nebo je v souboru víckrát).` : `${czN(dupes, 'úkol má stejný název', 'úkoly mají stejný název', 'úkolů má stejný název')} jako jiný (vloží se i tak).`);
      if (bad.length) warn.push(`${czN(bad.length, 'termín', 'termíny', 'termínů')} se nepodařilo přečíst (třeba „${esc(bad[0].dueRaw)}“), takové úkoly vzniknou bez termínu.`);
      if (unmatched) warn.push(`${czN(unmatched, 'úkol má pachatele', 'úkoly mají pachatele', 'úkolů má pachatele')}, kteří se nespárovali: ${unmatched === 1 ? 'vznikne' : 'vzniknou'} bez nich.`);
      if (S.rows.length > MAX_ROWS + 1) warn.push(`<strong>Souboru je moc: najednou jde nejvýš ${MAX_ROWS} úkolů.</strong> Rozděl ho na více částí.`);

      const fmtD = iso => iso ? fmtDateTime(iso) : '';
      const who = it => [it.aName ? '<strong>' + esc(it.aName) + '</strong>' : '', ...it.hNames.map(esc)].filter(Boolean).join(', ');
      const dueCell = it => it.isDone
        ? `${esc(fmtD(it.due))} <span class="muted">(hotovo${it.due && daysUntil(it.due) <= 0 ? ' k tomuto dni' : ', dnes'})</span>`
        : `${esc(fmtD(it.due))}${it.due && daysUntil(it.due) < 0 ? ' <span class="muted">(prošlý)</span>' : ''}`;
      $('#imp-prev').innerHTML = `
        <label class="l">Náhled</label>
        <p class="imp-sum"><strong>${czN(toImport.length, 'úkol se vloží', 'úkoly se vloží', 'úkolů se vloží')}</strong> do kategorie „${esc(cat0.name)}“${doneRows.length ? ` (z toho ${doneRows.length} jako ${doneRows.length === 1 ? 'hotový' : 'hotové'})` : ''}.</p>
        ${warn.length ? `<ul class="imp-warn">${warn.map(w => `<li>${w}</li>`).join('')}</ul>` : ''}
        ${toImport.length ? `<table class="imp-prev"><thead><tr><th>Název</th><th>Pachatelé</th><th>Termín</th></tr></thead><tbody>
          ${toImport.slice(0, PREVIEW_ROWS).map(it => `<tr><td>${esc(it.title)}</td><td>${who(it)}</td><td>${dueCell(it)}</td></tr>`).join('')}
          </tbody></table>${toImport.length > PREVIEW_ROWS ? `<p class="hint">…a dalších ${toImport.length - PREVIEW_ROWS}.</p>` : ''}` : ''}`;
      const go = $('#imp-go');
      go.disabled = S.busy || !toImport.length || toImport.length > MAX_ROWS || cT < 0;
      go.textContent = toImport.length ? 'Importovat ' + czN(toImport.length, 'úkol', 'úkoly', 'úkolů') : 'Importovat';
    }

    /* --- načtení souboru / textu --- */
    function setRows(text, legacy, fileName) {
      err('');
      const p = parse(text);
      if (!p.rows.length) { err('V souboru jsem nenašel žádné řádky.'); return; }
      S.rows = p.rows; S.delim = p.delim; S.legacy = legacy; S.fileName = fileName; S.map = {};
      const guess = p.rows[0].map(roleOfHeader);
      S.hdr = guess.some(Boolean);
      S.roles = [];
      const used = new Set();
      const maxc = Math.max(...p.rows.map(r => r.length), 1);
      for (let i = 0; i < maxc; i++) {
        const r = S.hdr ? (guess[i] || '') : '';
        if (r && !used.has(r)) { S.roles[i] = r; used.add(r); } else S.roles[i] = '';
      }
      if (!used.has('title')) {   // bez záhlaví (nebo bez poznaného názvu) je název první sloupec
        const first = S.roles.findIndex(r => !r);
        S.roles[first >= 0 ? first : 0] = 'title';
      }
      $('#imp-s1').hidden = true;
      $('#imp-s2').hidden = false;
      const dn = { ';': 'středník', ',': 'čárka', '\t': 'tabulátor', '|': 'svislítko' }[S.delim] || S.delim;
      $('#imp-fileinfo').innerHTML = `<strong>${esc(fileName || 'vložený text')}</strong> · ${czN(S.rows.length, 'řádek', 'řádky', 'řádků')} · oddělovač: ${dn} <button type="button" class="btn sm" id="imp-other">Jiný soubor</button>`;
      $('#imp-other').onclick = () => { $('#imp-s2').hidden = true; $('#imp-s1').hidden = false; $('#imp-go').disabled = true; err(''); };
      $('#imp-hdr').checked = S.hdr;
      renderCols();
      renderPreview();
    }
    $('#imp-file').onchange = async e => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      if (f.size > 8 * 1024 * 1024) { err('Soubor je moc velký (nad 8 MB). Rozděl ho.'); return; }
      try {
        const d = decode(await f.arrayBuffer());
        setRows(d.text, d.legacy, f.name);
      } catch (x) { err('Soubor se nepodařilo přečíst: ' + (x.message || x)); }
    };
    $('#imp-load').onclick = () => {
      const t = $('#imp-paste').value;
      if (!t.trim()) { err('Vlož nějaký text, nebo vyber soubor.'); return; }
      setRows(t, false, '');
    };
    $('#imp-hdr').onchange = e => {
      S.hdr = e.target.checked;
      const guess = S.hdr ? S.rows[0].map(roleOfHeader) : [];
      const used = new Set();
      S.roles = S.roles.map((r, i) => { const g = S.hdr ? (guess[i] || '') : ''; if (g && !used.has(g)) { used.add(g); return g; } return ''; });
      if (!used.has('title')) S.roles[0] = 'title';
      renderCols();
      renderPreview();
    };
    $('#imp-cols').onchange = e => {
      const sel = e.target.closest('select[data-col]');
      if (!sel) return;
      const i = +sel.dataset.col;
      if (sel.value) S.roles = S.roles.map((r, j) => (j !== i && r === sel.value ? '' : r));   // jedna role = jeden sloupec
      S.roles[i] = sel.value;
      renderCols();
      renderPreview();
    };
    $('#imp-names').onchange = e => {
      const sel = e.target.closest('select[data-nm]');
      if (!sel) return;
      S.map[sel.dataset.nm] = +sel.value;
      renderPreview();
    };
    $('#imp-opts').onchange = e => {
      if (e.target.id === 'imp-mode') { S.mode = e.target.value; S.modeSet = true; renderPreview(); }
      else if (e.target.id === 'imp-dup' || e.target.id === 'imp-past' || e.target.id === 'imp-notify') renderPreview();
    };

    /* --- odeslání --- */
    $('#imp-go').onclick = async () => {
      if (S.busy || !S.toImport || !S.toImport.length) return;
      err('');
      const pick = eventPickerRead('imp-ev');
      if (pick.error) { err(pick.error); const f = $('#' + pick.focus); if (f) f.focus(); return; }
      S.busy = true;
      $('#imp-go').disabled = true;
      try {
        let evId = pick.id || 0;
        if (pick.create) {
          evId = await eventPickerCreate(pick, catId);
          if (!evId) { S.busy = false; renderPreview(); return; }
        }
        const rows = S.toImport.map(it => {
          const desc = [it.desc, it.src ? 'Zdroj: ' + it.src : ''].filter(Boolean).join('\n\n');
          const aId = personOf(it.aName);
          return { title: it.title, assignee_id: aId || 0, helpers: it.hNames.map(personOf).filter(id => id && id !== aId), due_date: it.due || '', description: desc, done: it.isDone ? 1 : 0 };
        });
        const r = await api('task_import', {
          category_id: catId, rows, event_id: evId, skip_duplicates: $('#imp-dup').checked ? 1 : 0,
          drop_past: !$('#imp-pastl').hidden && $('#imp-past').checked ? 1 : 0, notify: $('#imp-notify').checked ? 1 : 0, source: S.fileName,
        });
        await loadState().catch(() => {});
        render();
        done(r, S.pre || {});
      } catch (x) {
        S.busy = false;
        err(x.message || 'Import se nepovedl.');
        renderPreview();
      }
    };

    /* --- výsledek --- */
    function done(r, pre) {
      const lines = [];
      const nDup = (r.skipped_duplicates || 0) + (pre.dupes || 0), nEmpty = (r.skipped_empty || 0) + (pre.empty || 0);
      if (nDup) lines.push(`${czN(nDup, 'duplicita přeskočena', 'duplicity přeskočeny', 'duplicit přeskočeno')}`);
      if (nEmpty) lines.push(`${czN(nEmpty, 'řádek bez názvu přeskočen', 'řádky bez názvu přeskočeny', 'řádků bez názvu přeskočeno')}`);
      if (pre.done) lines.push(`${czN(pre.done, 'hotový řádek přeskočen', 'hotové řádky přeskočeny', 'hotových řádků přeskočeno')}`);
      if (r.done) lines.push(`${czN(r.done, 'úkol vložen jako hotový', 'úkoly vloženy jako hotové', 'úkolů vloženo jako hotových')}: datum splnění je jejich smrtolajna, ve statistikách jsou započítané, bez oslav a zpráv`);
      if (r.done_without_due) lines.push(`${czN(r.done_without_due, 'hotový úkol bez smrtolajny', 'hotové úkoly bez smrtolajny', 'hotových úkolů bez smrtolajny')} má jako datum splnění dnešek`);
      if (r.done_clamped) lines.push(`${czN(r.done_clamped, 'hotový úkol s budoucí smrtolajnou', 'hotové úkoly s budoucí smrtolajnou', 'hotových úkolů s budoucí smrtolajnou')} má jako datum splnění dnešek`);
      if (r.past_dropped) lines.push(`${czN(r.past_dropped, 'úkol', 'úkoly', 'úkolů')} bez termínu: původní termín (v minulosti) je v popisu`);
      if (r.people_dropped) lines.push(`${czN(r.people_dropped, 'přiřazení se nepovedlo', 'přiřazení se nepovedla', 'přiřazení se nepovedlo')} (člověk se v téhle kategorii nenabízí)`);
      openDialog(`
        <h3>Import hotový</h3>
        <div class="imp">
          <p class="imp-sum"><strong>Do kategorie „${esc(cat0.name)}“ se vložilo ${czN(r.created, 'úkol', 'úkoly', 'úkolů')}.</strong></p>
          ${lines.length ? `<ul class="imp-warn">${lines.map(l => `<li>${esc(l)}</li>`).join('')}</ul>` : ''}
          <p class="hint">Úkoly jsou na konci kategorie. Když se import nepovedl podle představ, jde ho vrátit: úkoly přejdou do „Smazané“ dole na stránce${r.done ? ' (hotové se přitom ze statistik zase odeberou)' : ''}.</p>
          <div class="dlg-err" id="imp-err" role="alert"></div>
          <div class="actions"><button type="button" class="btn" id="imp-undo"${r.created ? '' : ' disabled'}>Vrátit import</button><button type="button" class="btn primary" id="imp-close">Zavřít</button></div>
        </div>`);
      $('#imp-close').onclick = closeDialog;
      $('#imp-undo').onclick = async () => {
        $('#imp-undo').disabled = true;
        try {
          const u = await api('task_import_undo', { ids: r.ids });
          closeDialog();
          await loadState().catch(() => {});
          render();
          toast('Import je vrácený (' + czN(u.undone, 'úkol', 'úkoly', 'úkolů') + ' v „Smazané“).');
        } catch (x) { $('#imp-err').textContent = x.message || 'Vrácení se nepovedlo.'; $('#imp-undo').disabled = false; }
      };
    }
  }

  return { open, parse, parseDate, decode, detectDelim };
})();
