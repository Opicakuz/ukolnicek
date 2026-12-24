/* Úkolníček – statistiky: okno s čísly a grafy (vlastní SVG a HTML, bez knihoven).
 * Data: api.php?action=stats (celá historie splnění) + aktuální úkoly z App.s. */
'use strict';

const Stats = (() => {
  /* ------------------------------------------------------------------ */
  /*  Pomůcky                                                            */
  /* ------------------------------------------------------------------ */
  const MONTHS = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];
  const MONTHS_LONG = ['leden', 'únor', 'březen', 'duben', 'květen', 'červen', 'červenec', 'srpen', 'září', 'říjen', 'listopad', 'prosinec'];
  const DOW = ['po', 'út', 'st', 'čt', 'pá', 'so', 'ne'];
  const DOW_LONG = ['pondělí', 'úterý', 'středa', 'čtvrtek', 'pátek', 'sobota', 'neděle'];
  const nf = n => Number(n).toLocaleString('cs-CZ', { maximumFractionDigits: 1 });
  const cz = (n, one, few, many) => (n === 1 ? one : (n >= 2 && n <= 4 ? few : many));
  const ukol = n => `${nf(n)} ${cz(n, 'úkol', 'úkoly', 'úkolů')}`;
  const pctOf = (a, b) => (b ? Math.round(a * 1000 / b) / 10 : 0);
  const sum = a => a.reduce((s, x) => s + x, 0);

  /* Barvy grafů: pevné pořadí zelená → modrá → oranžová → růžová (ověřeno validátorem: odlišitelné i při barvosleposti). */
  const COL = { s1: '#1E9646', s2: '#00A5E5', s3: '#F07832', s4: '#E62355', none: '#9fb6ad', grid: '#d9e9e2', axis: '#aac5ba', text: '#587068' };

  const DAY = 86400000;
  const dn = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY);
  const dnFromStr = s => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || '')); return m ? dn(+m[1], +m[2], +m[3]) : null; };
  const ymd = n => { const d = new Date(n * DAY); return [d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate()]; };
  const dmy = n => { const [y, m, d] = ymd(n); return `${pad2(d)}. ${pad2(m)}. ${y}`; };
  const dm = n => { const [, m, d] = ymd(n); return `${pad2(d)}. ${pad2(m)}.`; };
  const dowOf = n => (new Date(n * DAY).getUTCDay() + 6) % 7;      // 0 = pondělí
  const monthKey = n => { const [y, m] = ymd(n); return y * 12 + (m - 1); };
  const monthStart = k => dn(Math.floor(k / 12), (k % 12) + 1, 1);
  const weekStart = n => n - dowOf(n);

  function fmtDur(min) {
    if (min === null || min === undefined) return '–';
    if (min < 60) return `${Math.round(min)} min`;
    if (min < 1440) return `${nf(Math.round(min / 6) / 10)} h`;
    const d = Math.round(min / 144) / 10;
    const unit = !Number.isInteger(d) ? 'dne' : (d === 1 ? 'den' : (d <= 4 ? 'dny' : 'dní'));
    return `${nf(d)} ${unit}`;
  }
  const median = a => {
    if (!a.length) return null;
    const s = a.slice().sort((x, y) => x - y), m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };

  function mix(a, b, t) {
    const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const x = p(a), y = p(b);
    return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('');
  }
  /** Barva značky člověka: jeho vlastní barva, jen u světlých odstínů ztmavená, aby byla na bílé vidět. */
  function markColor(hex) {
    if (!/^#[0-9a-f]{6}$/i.test(String(hex))) return '#6d6e8f';
    let c = hex, k = 0;
    while (1.05 / (lum(c) + 0.05) < 2.3 && k++ < 14) c = mix(c, '#1b2a25', 0.1);
    return c;
  }
  /** Sekvenční stupnice jedné barvy (světle → tmavě zelená); 0 je neutrální. */
  function heatColor(v, max) {
    if (!v) return { bg: '#f0f6f3', fg: '#9fb6ad' };
    const t = 0.16 + 0.84 * Math.pow(v / Math.max(1, max), 0.72);
    return { bg: mix('#d8efe2', '#0f5b2b', t), fg: t > 0.5 ? '#fff' : '#1b2a25' };
  }

  /* ------------------------------------------------------------------ */
  /*  Data a filtry                                                      */
  /* ------------------------------------------------------------------ */
  let M = null;                    // model dat
  const V = { tab: 'prehled', period: 'all', from: null, to: null, person: 'all', gran: 'auto', logN: 100, sort: 'total', dir: -1 };
  let charts = {};

  const TS = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/;
  function parseMin(s) {
    const m = TS.exec(String(s || ''));
    return m ? { day: dn(+m[1], +m[2], +m[3]), hour: +m[4], min: dn(+m[1], +m[2], +m[3]) * 1440 + (+m[4]) * 60 + (+m[5]) } : null;
  }

  function buildModel(d) {
    const people = new Map(d.people.map(p => [p.id, p]));
    const cats = new Map(d.categories.map(c => [c.id, c]));
    const rows = [];
    d.completions.forEach(r => {
      const t = parseMin(r.t);
      if (!t) return;
      const c = parseMin(r.c);
      const due = dnFromStr(r.d);
      rows.push({
        id: r.i, title: r.n, ts: r.t, day: t.day, hour: t.hour, dow: dowOf(t.day), min: t.min,
        lead: c ? Math.max(0, t.min - c.min) : null,                // minuty od zadání do splnění
        created: c ? c.min : null,
        due, late: due !== null ? t.day - due : null,               // kladné = dní po smrtolajně
        cat: r.k, main: r.m, ppl: (r.m ? [r.m] : []).concat(r.h || []),
      });
    });
    rows.sort((a, b) => a.min - b.min || a.id - b.id);
    const created = d.created.map(dnFromStr).filter(x => x !== null).sort((a, b) => a - b);
    const today = dnFromStr(d.today);
    const firsts = [rows.length ? rows[0].day : null, created.length ? created[0] : null].filter(x => x !== null);
    return { raw: d, people, cats, rows, created, today, firstDay: firsts.length ? Math.min(...firsts) : today };
  }

  const personName = id => { const p = M.people.get(id); return p ? p.name : '—'; };
  const personFull = id => { const p = M.people.get(id); return p ? p.name + (p.active ? '' : ' (odebrán)') : '—'; };
  const personCol = id => { const p = M.people.get(id); return markColor(p ? p.color : '#6d6e8f'); };
  const catName = id => { const c = M.cats.get(id); return c ? c.name : 'Bez kategorie'; };

  function range() {
    const today = M.today;
    let from = M.firstDay, to = today;
    if (V.period === '7') from = today - 6;
    else if (V.period === '30') from = today - 29;
    else if (V.period === '90') from = today - 89;
    else if (V.period === '365') from = today - 364;
    else if (V.period === 'custom') {
      from = dnFromStr(V.from) ?? from;
      to = dnFromStr(V.to) ?? to;
    }
    return from <= to ? [from, to] : [to, from];
  }
  const gran = (from, to) => (V.gran !== 'auto' ? V.gran : ((to - from + 1) <= 70 ? 'day' : ((to - from + 1) <= 540 ? 'week' : 'month')));

  /** Aktuální výběr: období a (volitelně) člověk. */
  function select(withPerson = true) {
    const [from, to] = range();
    const pid = V.person === 'all' ? null : +V.person;
    const rows = M.rows.filter(r => r.day >= from && r.day <= to && (!withPerson || pid === null || r.ppl.includes(pid)));
    return { from, to, days: to - from + 1, rows, pid: withPerson ? pid : null };
  }

  function makeBuckets(from, to, g) {
    const out = [];
    if (g === 'day') for (let d = from; d <= to; d++) out.push({ s: d, e: d + 1 });
    else if (g === 'week') for (let d = weekStart(from); d <= to; d += 7) out.push({ s: d, e: d + 7 });
    else for (let k = monthKey(from); k <= monthKey(to); k++) out.push({ s: monthStart(k), e: monthStart(k + 1) });
    return out;
  }
  function bucketIdx(from, g) {
    if (g === 'day') return d => d - from;
    if (g === 'week') { const w0 = weekStart(from); return d => Math.floor((weekStart(d) - w0) / 7); }
    const m0 = monthKey(from);
    return d => monthKey(d) - m0;
  }
  function bucketLabel(b, g) {
    if (g === 'month') { const [y, m] = ymd(b.s); return MONTHS[m - 1] + (m === 1 ? ' ' + String(y).slice(2) : ''); }
    return dm(b.s);
  }
  function bucketTitle(b, g) {
    if (g === 'day') return `${DOW[dowOf(b.s)]} ${dmy(b.s)}`;
    if (g === 'week') return `týden ${dmy(b.s)} – ${dmy(b.e - 1)}`;
    const [y, m] = ymd(b.s);
    return `${MONTHS_LONG[m - 1]} ${y}`;
  }
  const countInto = (rows, from, g, n, key = null) => {
    const f = bucketIdx(from, g), out = Array.from({ length: n }, () => 0);
    rows.forEach(r => { const i = f(r.day); if (i >= 0 && i < n) out[i] += key ? key(r) : 1; });
    return out;
  };

  /* ------------------------------------------------------------------ */
  /*  Kreslení: sloupce / čáry (SVG), horizontální pruhy a tabulky (HTML) */
  /* ------------------------------------------------------------------ */
  const attr = s => esc(String(s).replace(/\|/g, '/'));
  /** Text bubliny: řádky oddělené |, první je zvýrazněný (hodnota vede), řádek může začít barvou klíče "#rrggbb␟text". */
  const tip = (...lines) => lines.filter(Boolean).map(attr).join('|');

  function scaleY(max) {
    let step = 1, p = 1, ok = false;
    for (; !ok && p < 1e9; p *= 10) for (const m of [1, 2, 5]) { step = m * p; if (max / step <= 5) { ok = true; break; } }
    const top = Math.max(step, Math.ceil(max / step) * step);
    const ticks = [];
    for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
    return { top, ticks };
  }
  function barPath(x, y, w, h, r) {
    if (r <= 0.1) return `M${x},${y}h${w}v${h}h${-w}Z`;
    return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
  }
  const f1 = n => Math.round(n * 10) / 10;

  /**
   * Sloupce (seskupené nebo skládané) a čáry na jedné ose. o = { w, h, labels, bars, lines, stack, tip(i), xl(i), aria, endLabels }
   * bars:  [{ name, color | colorAt(i), values }]; lines: [{ name, color, values, area }]
   */
  function plot(o) {
    const w = o.w, h = o.h || 230, n = o.labels.length;
    const Lm = 42, Rm = o.endLabels ? 48 : 14, Tm = 14, Bm = 30;
    const iw = w - Lm - Rm, ih = h - Tm - Bm;
    const bars = o.bars || [], lines = o.lines || [];
    let max = 0;
    for (let i = 0; i < n; i++) {
      if (o.stack) max = Math.max(max, sum(bars.map(b => b.values[i] || 0)));
      else bars.forEach(b => { max = Math.max(max, b.values[i] || 0); });
      lines.forEach(l => { max = Math.max(max, l.values[i] || 0); });
    }
    const sc = scaleY(max);
    const band = iw / Math.max(1, n);
    const X = i => Lm + band * (i + 0.5);
    const Y = v => Tm + ih * (1 - v / sc.top);
    let g = '';
    sc.ticks.forEach(v => {
      g += `<line class="st-grid${v === 0 ? ' base' : ''}" x1="${Lm}" x2="${w - Rm}" y1="${f1(Y(v))}" y2="${f1(Y(v))}"/>`
        + `<text class="st-yl" x="${Lm - 7}" y="${f1(Y(v)) + 4}" text-anchor="end">${nf(v)}</text>`;
    });
    const every = Math.max(1, Math.ceil((o.labelPx || 48) / band));
    for (let i = 0; i < n; i++) {
      const t = o.xl ? o.xl(i) : o.labels[i];
      if (t && i % every === 0) g += `<text class="st-xl" x="${f1(X(i))}" y="${h - Bm + 17}" text-anchor="middle">${esc(t)}</text>`;
    }
    const k = o.stack ? 1 : bars.length;
    const bw = Math.max(2, Math.min(24, o.stack ? band - 2 : (band - 3) / Math.max(1, k) - 2));
    const total = k * bw + (k - 1) * 2;
    bars.forEach((b, si) => {
      for (let i = 0; i < n; i++) {
        const v = b.values[i] || 0;
        if (!v) continue;
        let x, y0, y1;
        if (o.stack) {
          const below = sum(bars.slice(0, si).map(bb => bb.values[i] || 0));
          y0 = Y(below); y1 = Y(below + v); x = X(i) - bw / 2;
        } else { y0 = Y(0); y1 = Y(v); x = X(i) - total / 2 + si * (bw + 2); }
        let hh = y0 - y1;
        if (hh < 2) { y1 = y0 - 2; hh = 2; }
        const gap = o.stack && si > 0 ? Math.min(2, hh - 1) : 0;
        const isTop = !o.stack || bars.slice(si + 1).every(bb => !(bb.values[i] || 0));
        const col = b.colorAt ? b.colorAt(i) : b.color;
        g += `<path d="${barPath(f1(x), f1(y1), f1(bw), f1(hh - gap), isTop ? Math.min(4, bw / 2, hh) : 0)}" fill="${col}"/>`;
      }
    });
    const ends = [];
    lines.forEach(l => {
      const pts = l.values.map((v, i) => [f1(X(i)), f1(Y(v || 0))]);
      if (!pts.length) return;
      if (l.area && pts.length > 1) g += `<path d="M${pts[0][0]},${f1(Y(0))}L${pts.map(p => p.join(',')).join('L')}L${pts[pts.length - 1][0]},${f1(Y(0))}Z" fill="${l.color}" opacity=".1"/>`;
      if (pts.length > 1) g += `<polyline points="${pts.map(p => p.join(',')).join(' ')}" fill="none" stroke="${l.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
      const last = pts[pts.length - 1];
      g += `<circle cx="${last[0]}" cy="${last[1]}" r="4" fill="${l.color}" stroke="#fff" stroke-width="2"/>`;
      if (o.endLabels) ends.push({ x: last[0] + 9, y: last[1], v: l.values[l.values.length - 1] || 0 });
    });
    ends.sort((a, b) => a.y - b.y).forEach((e, i, a) => { if (i && e.y - a[i - 1].y < 14) e.y = a[i - 1].y + 14; });   // popisky u konců čar se nepřekrývají
    ends.forEach(e => { g += `<text class="st-end" x="${e.x}" y="${f1(e.y) + 4}">${nf(e.v)}</text>`; });
    for (let i = 0; i < n; i++) {
      g += `<g class="st-col"><line class="st-xh" x1="${f1(X(i))}" x2="${f1(X(i))}" y1="${Tm}" y2="${Tm + ih}"/>`
        + `<rect class="st-hit" x="${f1(Lm + band * i)}" y="${Tm}" width="${f1(band)}" height="${ih}" data-tip="${o.tip(i)}"${n <= 80 ? ' tabindex="0"' : ''}/></g>`;
    }
    return `<svg class="st-svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${attr(o.aria || '')}">${g}</svg>`;
  }

  /** Kalendářní teplotní mapa: sloupec = týden, řádek = den v týdnu. */
  function calendar(w, perDay, from, to) {
    const weeks = Math.floor((weekStart(to) - weekStart(from)) / 7) + 1;
    const LM = 30, TM = 18;
    const cs = Math.max(10, Math.min(18, Math.floor((w - LM) / weeks)));
    const W = LM + weeks * cs, H = TM + 7 * cs + 2;
    const w0 = weekStart(from);
    const max = Math.max(1, ...perDay.values());
    let g = '';
    [0, 2, 4, 6].forEach(r => { g += `<text class="st-xl" x="${LM - 6}" y="${TM + r * cs + cs * 0.72}" text-anchor="end">${DOW[r]}</text>`; });
    let lastMonth = -1;
    for (let wk = 0; wk < weeks; wk++) {
      const mon = w0 + wk * 7, mk = monthKey(mon + 3);
      if (mk !== lastMonth && (wk === 0 || ymd(mon)[2] <= 14 || monthKey(mon) !== lastMonth)) {
        if (mk !== lastMonth) { g += `<text class="st-xl" x="${LM + wk * cs}" y="11">${MONTHS[ymd(mon + 3)[1] - 1]}</text>`; lastMonth = mk; }
      }
      for (let r = 0; r < 7; r++) {
        const d = mon + r;
        if (d < from || d > to) continue;
        const v = perDay.get(d) || 0, c = heatColor(v, max);
        g += `<rect class="st-cell" x="${LM + wk * cs + 1}" y="${TM + r * cs + 1}" width="${cs - 2}" height="${cs - 2}" rx="3" fill="${c.bg}" data-tip="${tip(`${ukol(v)}`, `${DOW[r]} ${dmy(d)}`)}"/>`;
      }
    }
    return `<div class="st-scroll"><svg class="st-svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Kalendář splněných úkolů po dnech">${g}</svg></div>`
      + `<div class="st-scale"><span>méně</span>${[0, 1, 2, 3, 4].map(i => `<i style="background:${heatColor(i ? Math.ceil(max * i / 4) : 0, max).bg}"></i>`).join('')}<span>více (až ${nf(max)} za den)</span></div>`;
  }

  const legend = items => `<div class="st-legend">${items.map(i => `<span><i class="k ${i.line ? 'ln' : ''}" style="background:${i.color}"></i>${esc(i.name)}</span>`).join('')}</div>`;

  /** Pruhy vodorovně (HTML): řádek = štítek, úseky ve stejné ose, hodnota vpravo. */
  function hbars(rows, { max = null, fmt = v => nf(v) } = {}) {
    const mx = max ?? Math.max(1, ...rows.map(r => sum(r.segs.map(s => s.v))));
    return `<div class="hb-list">${rows.map(r => {
      const segs = r.segs.filter(s => s.v > 0);
      const bar = segs.map((s, i) => `<i class="${i === segs.length - 1 ? 'last' : ''}" style="width:${(s.v / mx * 100).toFixed(2)}%;background:${s.color}" data-tip="${tip(`${fmt(s.v)} ${s.name || ''}`.trim(), r.label)}"></i>`).join('');
      return `<div class="hb" ${r.attrs || ''}><span class="hb-l" title="${attr(r.label)}">${r.html || esc(r.label)}</span><span class="hb-t">${bar}</span><span class="hb-v">${fmt(sum(r.segs.map(s => s.v)))}</span></div>`;
    }).join('')}</div>`;
  }

  /** Tabulka (HTML). head: [{t, num, sort}], rows: pole polí s HTML buňkami. */
  function table(head, rows, cls = '') {
    return `<div class="st-scroll"><table class="st-table ${cls}"><thead><tr>${head.map(h => `<th class="${h.num ? 'num' : h.nw ? 'nw' : ''}"${h.sort ? ` data-sort="${h.sort}" role="button" tabindex="0"` : ''}>${h.t}${h.sort && V.sort === h.sort ? (V.dir < 0 ? ' ▼' : ' ▲') : ''}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map((c, i) => `<td class="${head[i] && head[i].num ? 'num' : head[i] && head[i].nw ? 'nw' : ''}">${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  const tableView = (head, rows) => `<details class="st-tv"><summary>Tabulka hodnot</summary>${table(head, rows)}</details>`;

  /** Matice jako HTML tabulka s obarvenými buňkami (čísla se vždy vejdou). */
  function matrix({ rowLabels, colLabels, vals, rowHtml = null, tipFn, corner = '' }) {
    const max = Math.max(1, ...vals.map(r => Math.max(0, ...r)));
    return `<div class="st-scroll"><table class="st-hm${colLabels.length >= 12 ? ' fill' : ''}"><thead><tr><th>${corner}</th>${colLabels.map(c => `<th>${esc(c)}</th>`).join('')}<th class="tot">Σ</th></tr></thead><tbody>${rowLabels.map((rl, r) => `<tr><th class="rl">${rowHtml ? rowHtml(r) : esc(rl)}</th>${vals[r].map((v, c) => { const h = heatColor(v, max); return `<td style="background:${h.bg};color:${h.fg}" data-tip="${tipFn(r, c, v)}">${v || ''}</td>`; }).join('')}<td class="tot">${sum(vals[r])}</td></tr>`).join('')}</tbody></table></div>`;
  }

  const card = (title, sub, body, cls = '') => `<section class="st-card ${cls}"><h4>${title}</h4>${sub ? `<p class="st-sub">${sub}</p>` : ''}${body}</section>`;
  const chartBox = (id, fn, h = 230) => { charts[id] = fn; return `<div class="st-chart" data-chart="${id}" style="min-height:${h}px"></div>`; };
  const empty = txt => `<div class="st-empty">${txt}</div>`;
  const kpi = (key, label, value, sub = '', hero = false) => `<div class="st-kpi${hero ? ' hero' : ''}" data-k="${key}"><span class="l">${label}</span><b>${value}</b>${sub ? `<span class="s">${sub}</span>` : ''}</div>`;

  /* ------------------------------------------------------------------ */
  /*  Výpočty                                                            */
  /* ------------------------------------------------------------------ */
  function streaks(rows) {
    const days = new Set(rows.map(r => r.day));
    const sorted = [...days].sort((a, b) => a - b);
    let best = 0, run = 0, prev = null;
    sorted.forEach(d => { run = prev !== null && d === prev + 1 ? run + 1 : 1; prev = d; best = Math.max(best, run); });
    let cur = 0, d = M.today;
    if (!days.has(d)) d--;
    while (days.has(d)) { cur++; d--; }
    return { cur, best };
  }
  const onTime = rows => { const w = rows.filter(r => r.late !== null); return { n: w.length, ok: w.filter(r => r.late <= 0).length }; };
  const openTasks = () => App.s.tasks.filter(t => !t.completed_at);
  const matchPerson = (t, pid) => pid === null || t.assignee_id === pid || t.helpers.includes(pid);

  function personStats(pid, S) {
    const all = M.rows.filter(r => r.ppl.includes(pid));
    const per = S.rows.filter(r => r.ppl.includes(pid));
    const ot = onTime(all);
    const last30 = all.filter(r => r.day >= M.today - 29).length;
    const total = all.length;
    return {
      id: pid, total, main: all.filter(r => r.main === pid).length, help: all.filter(r => r.main !== pid).length,
      period: per.length, last30, share: pctOf(per.length, S.rows.length),
      weekly: per.length / Math.max(1, S.days / 7),
      ontime: ot.n ? pctOf(ot.ok, ot.n) : null, ontimeN: ot.n,
      first: all.length ? all[0].day : null, last: all.length ? all[all.length - 1].day : null,
      next: (Math.floor(total / M.raw.step) + 1) * M.raw.step,
    };
  }

  /* ------------------------------------------------------------------ */
  /*  Záložky                                                            */
  /* ------------------------------------------------------------------ */
  function tabPrehled() {
    const S = select(), rows = S.rows;
    const st = streaks(M.rows.filter(r => S.pid === null || r.ppl.includes(S.pid)));
    const perDay = new Map();
    rows.forEach(r => perDay.set(r.day, (perDay.get(r.day) || 0) + 1));
    let bestDay = null;
    perDay.forEach((v, d) => { if (!bestDay || v > bestDay.v || (v === bestDay.v && d > bestDay.d)) bestDay = { d, v }; });
    const ot = onTime(rows);
    const lead = median(rows.filter(r => r.lead !== null).map(r => r.lead));
    const leadAvg = rows.filter(r => r.lead !== null).length ? sum(rows.filter(r => r.lead !== null).map(r => r.lead)) / rows.filter(r => r.lead !== null).length : null;
    const open = openTasks().filter(t => matchPerson(t, S.pid));
    const over = open.filter(t => t.due_date && daysUntil(t.due_date) < 0);
    const who = new Set(); rows.forEach(r => r.ppl.forEach(p => who.add(p)));
    const weeks = Math.max(1, S.days / 7);

    const g = gran(S.from, S.to), buckets = makeBuckets(S.from, S.to, g);
    const done = countInto(rows, S.from, g, buckets.length);

    const FP = select(false).rows;
    const rank = [...new Set(FP.flatMap(r => r.ppl))].map(p => ({ p, main: FP.filter(r => r.main === p).length, help: FP.filter(r => r.ppl.includes(p) && r.main !== p).length }))
      .sort((a, b) => (b.main + b.help) - (a.main + a.help) || personName(a.p).localeCompare(personName(b.p), 'cs')).slice(0, 5);
    const recent = rows.slice(-8).reverse();

    return `<div class="st-kpis">
      ${kpi('total', 'Splněno v období', nf(rows.length), `z ${nf(M.raw.done_total)} celkem · ${dmy(S.from)} – ${dmy(S.to)}`, true)}
      ${kpi('weekly', 'Průměrně týdně', nf(Math.round(rows.length / weeks * 10) / 10), `${nf(Math.round(rows.length / S.days * 100) / 100)} denně`)}
      ${kpi('bestday', 'Nejlepší den', bestDay ? ukol(bestDay.v) : '–', bestDay ? dmy(bestDay.d) : '')}
      ${kpi('streak', 'Série dní se splněním', `${st.cur} ${cz(st.cur, 'den', 'dny', 'dní')}`, `aktuální · nejdelší: ${st.best} ${cz(st.best, 'den', 'dny', 'dní')}`)}
      ${kpi('ontime', 'Včas (do smrtolajny)', ot.n ? nf(pctOf(ot.ok, ot.n)) + ' %' : '–', ot.n ? `${nf(ot.ok)} z ${nf(ot.n)} se smrtolajnou` : 'zatím žádný úkol se smrtolajnou')}
      ${kpi('lead', 'Typická doba řešení', fmtDur(lead), leadAvg !== null ? `průměr ${fmtDur(leadAvg)} (od zadání po splnění)` : '')}
      ${kpi('open', 'Právě otevřeno', nf(open.length), `po smrtolajně: ${nf(over.length)}`)}
      ${kpi('people', 'Zapojených lidí', nf(who.size), 'v tomto období')}
      ${S.pid === null
        ? kpi('top', 'Nejaktivnější', rank.length ? esc(personName(rank[0].p)) : '–', rank.length ? `${ukol(rank[0].main + rank[0].help)} z ${nf(rows.length)} v období` : '')
        : kpi('share', 'Podíl na práci týmu', FP.length ? nf(pctOf(rows.length, FP.length)) + ' %' : '–', `${nf(rows.length)} z ${nf(FP.length)} ${cz(FP.length, 'splněného úkolu', 'splněných úkolů', 'splněných úkolů')} týmu`)}
    </div>
    ${card('Splněno v čase', `${g === 'day' ? 'po dnech' : g === 'week' ? 'po týdnech' : 'po měsících'} · každý sloupec jeden ${g === 'day' ? 'den' : g === 'week' ? 'týden' : 'měsíc'}`,
      rows.length ? chartBox('over', w => plot({
        w, labels: buckets, xl: i => bucketLabel(buckets[i], g), aria: `Splněné úkoly ${g === 'day' ? 'po dnech' : g === 'week' ? 'po týdnech' : 'po měsících'}, celkem ${rows.length}`,
        bars: [{ name: 'Splněno', color: COL.s1, values: done }],
        tip: i => tip(`${COL.s1}␟${ukol(done[i])}`, bucketTitle(buckets[i], g)),
      })) : empty('V tomto období nikdo nic nesplnil.'))}
    <div class="st-cols">
      ${card('Kdo táhne', 'hlavní pachatelé a spolupachatelé v období (úkol se počítá každému, kdo na něm byl)',
        rank.length ? legend([{ name: 'Hlavní pachatel', color: COL.s1 }, { name: 'Spolupachatel', color: COL.s2 }]) + hbars(rank.map(r => ({
          label: personFull(r.p), html: `${avatar(M.people.get(r.p) || null, false)}<span>${esc(personName(r.p))}</span>`,
          segs: [{ v: r.main, color: COL.s1, name: 'jako hlavní pachatel' }, { v: r.help, color: COL.s2, name: 'jako spolupachatel' }],
        }))) : empty('Zatím nikdo.'))}
      ${card('Poslední splněné', S.pid === null ? 'nejnovější nahoře' : `jen úkoly: ${esc(personName(S.pid))}`,
        recent.length ? `<ul class="st-recent">${recent.map(r => `<li><span class="t">${esc(r.title || '(bez názvu)')}</span><span class="m">${esc(fmtDateTime(r.ts))} · ${esc(r.ppl.map(personName).join(', ') || 'bez pachatele')}</span></li>`).join('')}</ul>` : empty('Zatím nic.'))}
    </div>`;
  }

  function tabCas() {
    const S = select(), rows = S.rows;
    const g = gran(S.from, S.to), buckets = makeBuckets(S.from, S.to, g), n = buckets.length;
    const done = countInto(rows, S.from, g, n);
    const createdRows = M.created.filter(d => d >= S.from && d <= S.to).map(d => ({ day: d }));
    const made = S.pid === null ? countInto(createdRows, S.from, g, n) : null;
    const gl = g === 'day' ? 'den' : g === 'week' ? 'týden' : 'měsíc';
    const cumDone = [], cumMade = [];
    const before = M.rows.filter(r => r.day < S.from && (S.pid === null || r.ppl.includes(S.pid))).length;
    const beforeMade = M.created.filter(d => d < S.from).length;
    done.reduce((a, v, i) => (cumDone[i] = a + v), before);
    if (made) made.reduce((a, v, i) => (cumMade[i] = a + v), beforeMade);

    const perDay = new Map();
    rows.forEach(r => perDay.set(r.day, (perDay.get(r.day) || 0) + 1));
    const calFrom = Math.max(S.from, S.to - 53 * 7 + 1);

    // měsíční tabulka
    const mb = makeBuckets(S.from, S.to, 'month');
    const mDone = countInto(rows, S.from, 'month', mb.length);
    const mMade = S.pid === null ? countInto(createdRows, S.from, 'month', mb.length) : null;
    const f = bucketIdx(S.from, 'month');
    const mTable = mb.map((b, i) => {
      const rs = rows.filter(r => f(r.day) === i), ot = onTime(rs);
      const by = new Map(); rs.forEach(r => r.ppl.forEach(p => by.set(p, (by.get(p) || 0) + 1)));
      let top = null; by.forEach((v, p) => { if (!top || v > top.v) top = { p, v }; });
      return [esc(bucketTitle(b, 'month')), nf(mDone[i]), mMade ? nf(mMade[i]) : '–', ot.n ? nf(pctOf(ot.ok, ot.n)) + ' %' : '–', top ? `${esc(personName(top.p))} (${top.v})` : '–'];
    }).reverse();
    const mHead = [{ t: 'Měsíc' }, { t: 'Splněno', num: 1 }, { t: 'Zadáno', num: 1 }, { t: 'Včas', num: 1 }, { t: 'Nejvíc splnil/a' }];

    const toggle = `<div class="seg st-seg" role="group" aria-label="Seskupení">${[['auto', 'Auto'], ['day', 'Den'], ['week', 'Týden'], ['month', 'Měsíc']].map(([k, t]) => `<button type="button" data-gran="${k}" aria-pressed="${V.gran === k}">${t}</button>`).join('')}</div>`;
    const tHead = [{ t: gl[0].toUpperCase() + gl.slice(1) }, { t: 'Splněno', num: 1 }, ...(made ? [{ t: 'Zadáno', num: 1 }] : [])];
    const tRows = buckets.map((b, i) => [esc(bucketTitle(b, g)), nf(done[i]), ...(made ? [nf(made[i])] : [])]);

    return `<div class="st-row-tools">${toggle}</div>
    ${card('Zadáno a splněno', made ? 'sloupce = splněno, čára = nově zadané úkoly' : 'sloupce = splněno (zadání nelze přiřadit konkrétnímu člověku, proto je při filtru člověka skryté)',
      (rows.length || (made && sum(made))) ? legend([{ name: 'Splněno', color: COL.s1 }, ...(made ? [{ name: 'Zadáno', color: COL.s2, line: 1 }] : [])]) + chartBox('flow', w => plot({
        w, labels: buckets, xl: i => bucketLabel(buckets[i], g), aria: `Zadané a splněné úkoly po ${gl}ích`,
        bars: [{ name: 'Splněno', color: COL.s1, values: done }],
        lines: made ? [{ name: 'Zadáno', color: COL.s2, values: made }] : [],
        tip: i => tip(`${COL.s1}␟${ukol(done[i])} splněno`, made ? `${COL.s2}␟${ukol(made[i])} zadáno` : '', bucketTitle(buckets[i], g)),
      })) + tableView(tHead, tRows) : empty('V tomto období se nic nezadalo ani nesplnilo.'))}
    ${card('Narůstání celkem', 'kolik úkolů dohromady bylo zadáno a splněno; rozdíl čar je zhruba počet otevřených úkolů (smazané nesplněné úkoly se nepočítají)',
      rows.length || before ? legend([{ name: 'Splněno celkem', color: COL.s1, line: 1 }, ...(made ? [{ name: 'Zadáno celkem', color: COL.s2, line: 1 }] : [])]) + chartBox('cum', w => plot({
        w, labels: buckets, xl: i => bucketLabel(buckets[i], g), endLabels: true, aria: 'Kumulativní počet splněných a zadaných úkolů',
        lines: [...(made ? [{ name: 'Zadáno celkem', color: COL.s2, values: cumMade }] : []), { name: 'Splněno celkem', color: COL.s1, values: cumDone, area: true }],
        tip: i => tip(`${COL.s1}␟${ukol(cumDone[i])} splněno celkem`, made ? `${COL.s2}␟${ukol(cumMade[i])} zadáno celkem` : '', `do konce: ${bucketTitle(buckets[i], g)}`),
      })) : empty('Zatím žádná data.'))}
    ${card('Kalendář splnění', `každý čtvereček je jeden den, tmavší = víc splněných úkolů${calFrom > S.from ? ' (posledních 53 týdnů)' : ''}`,
      rows.length ? chartBox('cal', w => calendar(w, perDay, calFrom, S.to), 160) : empty('Zatím žádná splnění.'))}
    ${card('Měsíc po měsíci', '', mb.length ? table(mHead, mTable) : empty('—'))}`;
  }

  function tabLide() {
    const S = select(false), FP = S.rows;
    const ids = [...new Set(M.rows.flatMap(r => r.ppl))];
    M.people.forEach((p, id) => { if (p.active && !ids.includes(id)) ids.push(id); });
    const ps = ids.map(id => personStats(id, S));
    const key = V.sort;
    const val = p => (key === 'name' ? personFull(p.id) : key === 'ontime' ? (p.ontime ?? -1) : key === 'last' ? (p.last ?? -1) : p[key] ?? 0);
    ps.sort((a, b) => {
      const x = val(a), y = val(b);
      const c = typeof x === 'string' ? x.localeCompare(y, 'cs') : x - y;
      return (c * V.dir) || personFull(a.id).localeCompare(personFull(b.id), 'cs');
    });
    const showPeriod = V.period !== 'all';   // při „Vše“ by sloupec „V období“ jen opakoval „Celkem“
    const head = [{ t: 'Člověk', sort: 'name' }, { t: 'Celkem', num: 1, sort: 'total' }, { t: 'Hlavní pachatel', num: 1, sort: 'main' }, { t: 'Spolu&shy;pachatel', num: 1, sort: 'help' },
      ...(showPeriod ? [{ t: 'V období', num: 1, sort: 'period' }] : []), { t: 'Posledních 30 dní', num: 1, sort: 'last30' }, { t: 'Týdně v období', num: 1, sort: 'weekly' },
      { t: 'Včas', num: 1, sort: 'ontime' }, { t: 'Poslední splnění', sort: 'last' }, { t: 'Další milník' }];
    const rows = ps.map(p => {
      const to = p.next - p.total;
      return [`<span class="who" data-person="${p.id}">${avatar(M.people.get(p.id) || null, false)}${esc(personFull(p.id))}</span>`, nf(p.total), nf(p.main), nf(p.help), ...(showPeriod ? [nf(p.period)] : []), nf(p.last30),
        nf(Math.round(p.weekly * 10) / 10), p.ontime === null ? '–' : nf(p.ontime) + ' %', p.last === null ? '–' : dmy(p.last),
        `<span class="prog" title="${p.next}. úkol: ještě ${to}"><i style="width:${((p.total % M.raw.step) / M.raw.step * 100).toFixed(0)}%"></i></span><small>${p.next}. (za ${to})</small>`];
    });

    // pořadí: hlavní pachatel / spolupachatel
    const sortedRank = ps.filter(p => p.period > 0).sort((a, b) => b.period - a.period);
    const rankRows = sortedRank.map(p => ({
      label: personFull(p.id), html: `${avatar(M.people.get(p.id) || null, false)}<span>${esc(personName(p.id))}</span>`,
      segs: [{ v: FP.filter(r => r.main === p.id).length, color: COL.s1, name: 'jako hlavní pachatel' }, { v: FP.filter(r => r.ppl.includes(p.id) && r.main !== p.id).length, color: COL.s2, name: 'jako spolupachatel' }],
    }));

    // kdo kdy: matice osoba × období
    const mg = S.days <= 31 ? 'day' : S.days <= 200 ? 'week' : 'month';
    const mbk = makeBuckets(S.from, S.to, mg), mi = bucketIdx(S.from, mg);
    const top = sortedRank.slice(0, 15).map(p => p.id);
    const mvals = top.map(id => { const a = Array.from({ length: mbk.length }, () => 0); FP.forEach(r => { if (r.ppl.includes(id)) { const i = mi(r.day); if (i >= 0 && i < a.length) a[i]++; } }); return a; });

    // skládané sloupce v čase (top 6 + ostatní)
    const g = gran(S.from, S.to), buckets = makeBuckets(S.from, S.to, g), idx = bucketIdx(S.from, g);
    const top6 = sortedRank.slice(0, 6).map(p => p.id);
    const series = top6.map(id => ({ name: personName(id), color: personCol(id), id, values: countInto(FP.filter(r => r.ppl.includes(id)), S.from, g, buckets.length) }));
    const others = sortedRank.slice(6);
    if (others.length) {
      const oset = new Set(others.map(p => p.id));
      const v = Array.from({ length: buckets.length }, () => 0);
      FP.forEach(r => { const c = r.ppl.filter(p => oset.has(p)).length; if (c) { const i = idx(r.day); if (i >= 0 && i < v.length) v[i] += c; } });
      series.push({ name: `Ostatní (${others.length})`, color: COL.none, values: v });
    }

    // síň slávy
    const fame = [];
    ids.forEach(id => {
      const mine = M.rows.filter(r => r.ppl.includes(id));
      for (let k = M.raw.step; k <= mine.length; k += M.raw.step) fame.push({ day: mine[k - 1].day, who: personFull(id), n: k, team: false });
    });
    for (let k = 100; k <= M.rows.length; k += 100) fame.push({ day: M.rows[k - 1].day, who: 'Celý tým', n: k, team: true });
    fame.sort((a, b) => b.day - a.day || b.n - a.n);

    const toggle = `<div class="seg st-seg" role="group" aria-label="Seskupení">${[['auto', 'Auto'], ['day', 'Den'], ['week', 'Týden'], ['month', 'Měsíc']].map(([k, t]) => `<button type="button" data-gran="${k}" aria-pressed="${V.gran === k}">${t}</button>`).join('')}</div>`;
    return `<div class="st-row-tools">${toggle}<span class="st-hint">Záložka ukazuje všechny lidi; filtr člověka se tu nepoužívá.</span></div>
    ${card('Přehled lidí', 'klikni na záhlaví sloupce pro řazení · „Celkem“ je za celou historii, „V období“ jen za vybrané období', ps.length ? table(head, rows, 'st-people') : empty('Zatím tu nikdo není.'))}
    <div class="st-cols">
      ${card('Kdo kolik v období', 'jako hlavní pachatel a jako spolupachatel', rankRows.length ? legend([{ name: 'Hlavní pachatel', color: COL.s1 }, { name: 'Spolupachatel', color: COL.s2 }]) + hbars(rankRows) : empty('V tomto období nikdo nic nesplnil.'))}
      ${card('Síň slávy', `osobní milníky (každý ${M.raw.step}. úkol člověka) a stovky celého týmu, nejnovější nahoře`, fame.length
        ? `<ul class="st-fame">${fame.slice(0, 40).map(f => `<li class="${f.team ? 'team' : ''}"><b>${f.n}.</b><span>${esc(f.who)}</span><time>${dmy(f.day)}</time></li>`).join('')}</ul>` : empty(`Zatím nikdo nedosáhl ${M.raw.step} úkolů.`))}
    </div>
    ${card('Kdo kdy', `počet splněných úkolů člověka za ${mg === 'day' ? 'den' : mg === 'week' ? 'týden' : 'měsíc'} (nejvýš 15 nejaktivnějších)`,
      top.length ? matrix({
        rowLabels: top.map(personFull), colLabels: mbk.map(b => bucketLabel(b, mg)), vals: mvals,
        rowHtml: r => `${avatar(M.people.get(top[r]) || null, false)}<span>${esc(personFull(top[r]))}</span>`,
        tipFn: (r, c, v) => tip(ukol(v), `${personFull(top[r])}`, bucketTitle(mbk[c], mg)),
      }) : empty('V tomto období nikdo nic nesplnil.'))}
    ${card('Složení v čase', 'kolik úkolů v jednotlivých obdobích splnili nejaktivnější lidé (úkol se počítá každému, kdo na něm byl)',
      series.length ? legend(series.map(s => ({ name: s.name, color: s.color }))) + chartBox('stack', w => plot({
        w, labels: buckets, xl: i => bucketLabel(buckets[i], g), stack: true, aria: 'Splněné úkoly po lidech v čase',
        bars: series.map(s => ({ name: s.name, color: s.color, values: s.values })),
        tip: i => tip(...series.filter(s => s.values[i]).sort((a, b) => b.values[i] - a.values[i]).map(s => `${s.color}␟${s.values[i]}× ${s.name}`), bucketTitle(buckets[i], g)),
      }), 240) : empty('V tomto období nikdo nic nesplnil.'))}`;
  }

  function tabKategorie() {
    const S = select(), rows = S.rows;
    const catIds = [...M.cats.keys()];
    const openAll = openTasks().filter(t => matchPerson(t, S.pid));
    const stat = id => {
      const rs = rows.filter(r => r.cat === id), ot = onTime(rs);
      const open = openAll.filter(t => t.category_id === id);
      const over = open.filter(t => t.due_date && daysUntil(t.due_date) < 0).length;
      return { id, done: rs.length, open: open.length, over, ontime: ot.n ? pctOf(ot.ok, ot.n) : null, lead: median(rs.filter(r => r.lead !== null).map(r => r.lead)) };
    };
    const cs = catIds.map(stat).filter(c => c.done || c.open || M.cats.get(c.id).active)
      .sort((a, b) => b.done - a.done || b.open - a.open || catName(a.id).localeCompare(catName(b.id), 'cs'));
    const doneRows = cs.filter(c => c.done > 0).map(c => ({ label: catName(c.id), segs: [{ v: c.done, color: COL.s1, name: 'splněno' }] }));
    const openRows = cs.filter(c => c.open > 0).map(c => ({ label: catName(c.id), segs: [{ v: c.open - c.over, color: COL.s2, name: 'otevřeno' }, { v: c.over, color: COL.s3, name: 'po smrtolajně' }] }));
    const head = [{ t: 'Kategorie' }, { t: 'Splněno', num: 1 }, { t: 'Otevřeno teď', num: 1 }, { t: 'Z toho po smrtolajně', num: 1 }, { t: 'Včas', num: 1 }, { t: 'Typická doba řešení', num: 1 }];
    const trs = cs.map(c => [esc(catName(c.id)) + (M.cats.get(c.id).active ? '' : ' <small>(smazaná)</small>'), nf(c.done), nf(c.open), nf(c.over), c.ontime === null ? '–' : nf(c.ontime) + ' %', fmtDur(c.lead)]);

    const pids = [...new Set(rows.flatMap(r => r.ppl))].sort((a, b) => rows.filter(r => r.ppl.includes(b)).length - rows.filter(r => r.ppl.includes(a)).length).slice(0, 15);
    const cols = cs.filter(c => c.done > 0).map(c => c.id);
    const vals = pids.map(p => cols.map(cid => rows.filter(r => r.cat === cid && r.ppl.includes(p)).length));
    return `<div class="st-cols">
      ${card('Splněno podle kategorií', S.pid === null ? 'v tomto období' : `jen úkoly: ${esc(personName(S.pid))}`, doneRows.length ? hbars(doneRows) : empty('V tomto období nic.'))}
      ${card('Otevřeno právě teď', 'oranžově to, co je po smrtolajně', openRows.length ? legend([{ name: 'Otevřeno', color: COL.s2 }, { name: 'Po smrtolajně', color: COL.s3 }]) + hbars(openRows) : empty('Nic otevřeného – všechno hotovo.'))}
    </div>
    ${card('Kategorie v číslech', '', cs.length ? table(head, trs) : empty('Žádné kategorie.'))}
    ${card('Kdo v čem', 'počet splněných úkolů člověka v kategorii (v období)', pids.length && cols.length ? matrix({
      rowLabels: pids.map(personFull), colLabels: cols.map(catName), vals,
      rowHtml: r => `${avatar(M.people.get(pids[r]) || null, false)}<span>${esc(personFull(pids[r]))}</span>`,
      tipFn: (r, c, v) => tip(ukol(v), personFull(pids[r]), catName(cols[c])),
    }) : empty('V tomto období nic.'))}`;
  }

  function tabKdy() {
    const S = select(), rows = S.rows;
    const byDow = Array.from({ length: 7 }, () => 0), byHour = Array.from({ length: 24 }, () => 0);
    const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
    rows.forEach(r => { byDow[r.dow]++; byHour[r.hour]++; grid[r.dow][r.hour]++; });
    const bestD = byDow.indexOf(Math.max(...byDow)), bestH = byHour.indexOf(Math.max(...byHour));
    const weekend = byDow[5] + byDow[6];
    const night = byHour.slice(0, 6).reduce((s, v) => s + v, 0) + byHour[23];
    const total = rows.length;
    return `<div class="st-kpis small">
      ${kpi('bestdow', 'Nejsilnější den', total ? DOW_LONG[bestD] : '–', total ? ukol(byDow[bestD]) : '')}
      ${kpi('besthour', 'Nejsilnější hodina', total ? `${pad2(bestH)}:00–${pad2(bestH)}:59` : '–', total ? ukol(byHour[bestH]) : '')}
      ${kpi('weekend', 'O víkendu', total ? nf(pctOf(weekend, total)) + ' %' : '–', total ? ukol(weekend) : '')}
      ${kpi('night', 'V noci (23–6 h)', total ? nf(pctOf(night, total)) + ' %' : '–', total ? ukol(night) : '')}
    </div>
    <div class="st-cols">
      ${card('Podle dne v týdnu', '', total ? chartBox('dow', w => plot({ w, h: 210, labels: DOW_LONG, xl: i => DOW[i], labelPx: 30, aria: 'Splněné úkoly podle dne v týdnu', bars: [{ name: 'Splněno', color: COL.s1, values: byDow }], tip: i => tip(ukol(byDow[i]), DOW_LONG[i]) }), 210) : empty('V tomto období nic.'))}
      ${card('Podle hodiny dne', '', total ? chartBox('hour', w => plot({ w, h: 210, labels: byHour.map((_, i) => i), xl: i => String(i), labelPx: 26, aria: 'Splněné úkoly podle hodiny dne', bars: [{ name: 'Splněno', color: COL.s1, values: byHour }], tip: i => tip(ukol(byHour[i]), `${pad2(i)}:00–${pad2(i)}:59`) }), 210) : empty('V tomto období nic.'))}
    </div>
    ${card('Den × hodina', 'kdy se úkoly splňují nejčastěji (čas se bere z odškrtnutí úkolu)', total ? matrix({
      rowLabels: DOW_LONG, colLabels: byHour.map((_, i) => String(i)), vals: grid,
      tipFn: (r, c, v) => tip(ukol(v), `${DOW_LONG[r]}, ${pad2(c)}:00–${pad2(c)}:59`),
    }) : empty('V tomto období nic.'))}`;
  }

  function tabTermin() {
    const S = select(), rows = S.rows;
    const withDue = rows.filter(r => r.late !== null);
    const okN = withDue.filter(r => r.late <= 0).length, lateN = withDue.length - okN, noDue = rows.length - withDue.length;
    const seg = [{ v: okN, color: COL.s2, name: 'včas' }, { v: lateN, color: COL.s3, name: 'po smrtolajně' }, { v: noDue, color: COL.none, name: 'bez smrtolajny' }];
    const g = gran(S.from, S.to), buckets = makeBuckets(S.from, S.to, g), n = buckets.length;
    const inOk = countInto(withDue.filter(r => r.late <= 0), S.from, g, n), inLate = countInto(withDue.filter(r => r.late > 0), S.from, g, n), inNone = countInto(rows.filter(r => r.late === null), S.from, g, n);

    // doba řešení (ordinální → jedna barva, tmavnoucí)
    const leads = rows.filter(r => r.lead !== null).map(r => r.lead);
    const LB = [['do 1 h', 60], ['do 1 dne', 1440], ['1–3 dny', 4320], ['3–7 dní', 10080], ['1–2 týdny', 20160], ['2–4 týdny', 40320], ['1–3 měsíce', 129600], ['déle', Infinity]];
    const lh = LB.map(() => 0);
    leads.forEach(m => { const i = LB.findIndex(b => m < b[1]); lh[i]++; });
    // splnění oproti smrtolajně (rozbíhavá škála: dřív / v den / později)
    const DB = [['> 7 dní předem', r => r.late < -7], ['3–7 dní předem', r => r.late >= -7 && r.late <= -3], ['1–2 dny předem', r => r.late >= -2 && r.late <= -1], ['v den smrtolajny', r => r.late === 0],
      ['1–3 dny po', r => r.late >= 1 && r.late <= 3], ['4–7 dní po', r => r.late >= 4 && r.late <= 7], ['8–30 dní po', r => r.late >= 8 && r.late <= 30], ['> 30 dní po', r => r.late > 30]];
    const dh = DB.map(b => withDue.filter(b[1]).length);
    const dcol = i => (i < 3 ? mix(COL.s2, '#bfe9f8', [0, 0.35, 0.6][i] ?? 0) : i === 3 ? COL.none : mix(COL.s3, '#7a2f06', [0, 0.25, 0.5, 0.7][i - 4]));

    const slow = rows.filter(r => r.lead !== null).sort((a, b) => b.lead - a.lead).slice(0, 10);
    const open = openTasks().filter(t => matchPerson(t, S.pid) && t.due_date && daysUntil(t.due_date) < 0)
      .map(t => ({ t, late: -daysUntil(t.due_date) })).sort((a, b) => b.late - a.late);

    const lead = median(leads);
    return `<div class="st-kpis small">
      ${kpi('ontime', 'Včas', withDue.length ? nf(pctOf(okN, withDue.length)) + ' %' : '–', withDue.length ? `${nf(okN)} z ${nf(withDue.length)} se smrtolajnou` : '')}
      ${kpi('late', 'Po smrtolajně', nf(lateN), withDue.length ? nf(pctOf(lateN, withDue.length)) + ' % úkolů se smrtolajnou' : '')}
      ${kpi('nodue', 'Bez smrtolajny', nf(noDue), rows.length ? nf(pctOf(noDue, rows.length)) + ' % splněných' : '')}
      ${kpi('lead', 'Typická doba řešení', fmtDur(lead), 'od zadání po splnění (medián)')}
    </div>
    ${card('Včas, nebo po smrtolajně', 'všechny splněné úkoly v období', rows.length ? legend(seg.map(s => ({ name: s.name, color: s.color }))) + `<div class="st-seg100">${seg.filter(s => s.v).map(s => `<i style="flex:${s.v};background:${s.color}" data-tip="${tip(`${ukol(s.v)} ${s.name}`, `${nf(pctOf(s.v, rows.length))} % splněných`)}"></i>`).join('')}</div>` : empty('V tomto období nic.'))}
    ${card('Včas a po smrtolajně v čase', '', rows.length ? legend(seg.map(s => ({ name: s.name, color: s.color }))) + chartBox('ot', w => plot({
      w, labels: buckets, xl: i => bucketLabel(buckets[i], g), stack: true, aria: 'Splněné úkoly včas a po smrtolajně v čase',
      bars: [{ name: 'včas', color: COL.s2, values: inOk }, { name: 'po smrtolajně', color: COL.s3, values: inLate }, { name: 'bez smrtolajny', color: COL.none, values: inNone }],
      tip: i => tip(`${COL.s2}␟${inOk[i]}× včas`, `${COL.s3}␟${inLate[i]}× po smrtolajně`, `${COL.none}␟${inNone[i]}× bez smrtolajny`, bucketTitle(buckets[i], g)),
    })) : empty('V tomto období nic.'))}
    <div class="st-cols">
      ${card('Jak dlouho trvalo splnění', 'od zadání úkolu po jeho splnění', leads.length ? chartBox('lead', w => plot({
        w, h: 230, labels: LB, xl: i => LB[i][0], labelPx: 70, aria: 'Rozložení doby řešení úkolů',
        bars: [{ name: 'Úkolů', colorAt: i => mix('#bfe5cc', '#0f5b2b', i / (LB.length - 1)), values: lh }],
        tip: i => tip(ukol(lh[i]), LB[i][0]),
      }), 230) : empty('Chybí data o zadání.'))}
      ${card('Splněno oproti smrtolajně', 'jen úkoly se smrtolajnou · modře dřív, oranžově po smrtolajně', withDue.length ? chartBox('due', w => plot({
        w, h: 230, labels: DB, xl: i => DB[i][0], labelPx: 70, aria: 'Splnění oproti smrtolajně',
        bars: [{ name: 'Úkolů', colorAt: dcol, values: dh }],
        tip: i => tip(ukol(dh[i]), DB[i][0]),
      }), 230) : empty('Žádný úkol se smrtolajnou.'))}
    </div>
    <div class="st-cols">
      ${card('Nejdéle řešené', 'deset úkolů s nejdelší dobou od zadání po splnění', slow.length ? table([{ t: 'Úkol' }, { t: 'Doba', num: 1 }, { t: 'Splněno', nw: 1 }, { t: 'Kdo' }],
        slow.map(r => [esc(r.title || '(bez názvu)'), fmtDur(r.lead), dmy(r.day), esc(r.ppl.map(personName).join(', ') || '–')])) : empty('Chybí data.'))}
      ${card('Právě po smrtolajně', 'otevřené úkoly, které už měly být hotové', open.length ? table([{ t: 'Úkol' }, { t: 'Zpoždění', num: 1 }, { t: 'Smrtolajna', nw: 1 }, { t: 'Kdo' }],
        open.slice(0, 15).map(o => [esc(o.t.title), `${o.late} ${cz(o.late, 'den', 'dny', 'dní')}`, dmy(dnFromStr(o.t.due_date)), esc([o.t.assignee_id, ...o.t.helpers].filter(Boolean).map(personName).join(', ') || 'bez pachatele')])) : empty('Nic po smrtolajně. 🎉'))}
    </div>`;
  }

  function tabZaznam() {
    const S = select(), rows = S.rows.slice().reverse();
    const shown = rows.slice(0, V.logN);
    const head = [{ t: 'Kdy', nw: 1 }, { t: 'Úkol' }, { t: 'Hlavní pachatel' }, { t: 'Spolupachatelé' }, { t: 'Kategorie' }, { t: 'Smrtolajna', nw: 1 }];
    const trs = shown.map(r => {
      const late = r.late === null ? '–' : (r.late <= 0 ? `včas (${dmy(r.due)})` : `<span class="late">o ${r.late} ${cz(r.late, 'den', 'dny', 'dní')} později (${dmy(r.due)})</span>`);
      return [esc(fmtDateTime(r.ts)), esc(r.title || '(bez názvu)'), r.main ? esc(personName(r.main)) : '–', esc(r.ppl.filter(p => p !== r.main).map(personName).join(', ') || '–'), esc(catName(r.cat)), late];
    });
    return `<div class="st-row-tools"><span class="st-hint">${nf(rows.length)} ${cz(rows.length, 'záznam', 'záznamy', 'záznamů')} v tomto výběru</span><button class="btn sm" type="button" data-st="csv">⬇ Stáhnout CSV</button></div>
      ${card('Záznam splnění', 'nejnovější nahoře', rows.length ? table(head, trs, 'st-log') + (rows.length > shown.length ? `<div class="st-more"><button class="btn" type="button" data-st="more">Zobrazit dalších 100 (zbývá ${nf(rows.length - shown.length)})</button></div>` : '') : empty('V tomto výběru nic není.'))}`;
  }

  function csv() {
    const S = select();
    const q = v => '"' + String(v ?? '').replace(/"/g, '""') + '"';
    const lines = [['Splněno', 'Úkol', 'Hlavní pachatel', 'Spolupachatelé', 'Kategorie', 'Smrtolajna', 'Zadáno'].map(q).join(';')];
    S.rows.slice().reverse().forEach(r => lines.push([fmtDateTime(r.ts), r.title, r.main ? personName(r.main) : '', r.ppl.filter(p => p !== r.main).map(personName).join(', '),
      catName(r.cat), r.due !== null ? dmy(r.due) : '', r.created !== null ? fmtDateTime(`${ymd(Math.floor(r.created / 1440)).join('-').replace(/-(\d)(?=-|$)/g, '-0$1')} ${pad2(Math.floor(r.created % 1440 / 60))}:${pad2(r.created % 60)}`) : ''].map(q).join(';')));
    const blob = new Blob(['﻿' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'splnene-ukoly.csv';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  const TABS = [['prehled', 'Přehled', tabPrehled], ['cas', 'V čase', tabCas], ['lide', 'Lidé', tabLide], ['kategorie', 'Kategorie', tabKategorie], ['kdy', 'Kdy', tabKdy], ['termin', 'Smrtolajny a rychlost', tabTermin], ['zaznam', 'Záznam', tabZaznam]];

  /* ------------------------------------------------------------------ */
  /*  Okno                                                               */
  /* ------------------------------------------------------------------ */
  let root = null, tipEl = null;

  function filtersHtml() {
    const P = [['all', 'Vše'], ['365', 'Rok'], ['90', '90 dní'], ['30', '30 dní'], ['7', '7 dní'], ['custom', 'Vlastní']];
    const [from, to] = range();
    const toIso = n => ymd(n).map((x, i) => (i ? pad2(x) : x)).join('-');
    const people = [...M.people.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs'));
    const lock = V.tab === 'lide';
    return `<div class="seg st-seg" role="group" aria-label="Období">${P.map(([k, t]) => `<button type="button" data-period="${k}" aria-pressed="${V.period === k}">${t}</button>`).join('')}</div>
      ${V.period === 'custom' ? `<label class="st-date">od <input type="date" id="st-from" value="${toIso(from)}"></label><label class="st-date">do <input type="date" id="st-to" value="${toIso(to)}"></label>` : ''}
      <select class="tb-field" id="st-person" aria-label="Člověk"${lock ? ' disabled title="V záložce Lidé se zobrazují všichni"' : ''}>
        <option value="all">Všichni lidé</option>${people.map(p => `<option value="${p.id}"${String(p.id) === String(V.person) ? ' selected' : ''}>${esc(p.name)}${p.active ? '' : ' (odebrán)'}</option>`).join('')}
      </select>
      <span class="st-range">${esc(dmy(from))} – ${esc(dmy(to))}</span>`;
  }

  function paint() {
    if (!root || !M) return;
    charts = {};
    const body = $('#st-body', root), prev = body.scrollTop;
    $('#st-filters', root).innerHTML = filtersHtml();
    $$('.st-tab', root).forEach(b => { const on = b.dataset.tab === V.tab; b.setAttribute('aria-selected', String(on)); b.tabIndex = on ? 0 : -1; });
    const fn = (TABS.find(t => t[0] === V.tab) || TABS[0])[2];
    let html = '';
    try { html = fn(); } catch (e) { console.error('statistiky selhaly', e); html = empty('Statistiky se nepodařilo zobrazit: ' + esc(e.message)); }
    const missing = M.raw.done_total - M.raw.recorded;
    const note = missing > 0 ? `<p class="st-note">U ${nf(missing)} ${cz(missing, 'staršího splnění', 'starších splnění', 'starších splnění')} (smazané úkoly z doby před statistikami) chybí podrobnosti, proto nejsou v grafech.</p>` : '';
    body.innerHTML = note + html;
    drawCharts();
    body.scrollTop = prev;
  }
  function drawCharts() {
    if (!root) return;
    $$('.st-chart', root).forEach(el => {
      const fn = charts[el.dataset.chart];
      if (!fn) return;
      const w = Math.max(300, Math.floor(el.clientWidth || 640));
      el.innerHTML = fn(w);
      el.style.minHeight = '';
      const sc = el.querySelector('.st-scroll');
      if (sc) sc.scrollLeft = sc.scrollWidth;   // kalendář na úzké obrazovce začíná u nejnovějších týdnů
    });
  }

  /** Bublina u kurzoru. */
  function showTip(target, x, y) {
    const raw = target.getAttribute('data-tip');
    if (!raw) { tipEl.hidden = true; return; }
    tipEl.textContent = '';
    raw.split('|').forEach((line, i) => {
      const d = document.createElement('div');
      d.className = i === 0 ? 'v' : 's';
      const [col, txt] = line.includes('␟') ? line.split('␟') : [null, line];
      if (col) { const k = document.createElement('i'); k.style.background = col; d.appendChild(k); }
      d.appendChild(document.createTextNode(txt));
      tipEl.appendChild(d);
    });
    tipEl.hidden = false;
    const r = tipEl.getBoundingClientRect();
    let left = x + 14, top = y + 16;
    if (left + r.width > window.innerWidth - 8) left = x - r.width - 14;
    if (top + r.height > window.innerHeight - 8) top = y - r.height - 12;
    tipEl.style.left = Math.max(8, left) + 'px';
    tipEl.style.top = Math.max(8, top) + 'px';
  }

  function bind() {
    root.addEventListener('click', e => {
      const t = e.target.closest('button, th[data-sort]');
      if (!t) return;
      if (t.id === 'st-close') return closeDialog();
      if (t.id === 'st-refresh') return load(true);
      if (t.dataset.tab) { V.tab = t.dataset.tab; V.logN = 100; return paint(); }
      if (t.dataset.period) { V.period = t.dataset.period; return paint(); }
      if (t.dataset.gran) { V.gran = t.dataset.gran; return paint(); }
      if (t.dataset.sort) { V.dir = V.sort === t.dataset.sort ? -V.dir : (t.dataset.sort === 'name' ? 1 : -1); V.sort = t.dataset.sort; return paint(); }
      if (t.dataset.st === 'more') { V.logN += 100; return paint(); }
      if (t.dataset.st === 'csv') return csv();
    });
    root.addEventListener('keydown', e => {
      const th = e.target.closest && e.target.closest('th[data-sort]');
      if (th && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); th.click(); }
      const tab = e.target.closest && e.target.closest('.st-tab');
      if (tab && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
        const i = TABS.findIndex(t => t[0] === V.tab) + (e.key === 'ArrowRight' ? 1 : -1);
        V.tab = TABS[(i + TABS.length) % TABS.length][0];
        paint();
        const nb = $(`.st-tab[data-tab="${V.tab}"]`, root);
        if (nb) nb.focus();
      }
    });
    root.addEventListener('change', e => {
      if (e.target.id === 'st-person') { V.person = e.target.value; paint(); }
      else if (e.target.id === 'st-from' || e.target.id === 'st-to') {
        V.from = $('#st-from', root).value || null;
        V.to = $('#st-to', root).value || null;
        paint();
      }
    });
    root.addEventListener('pointermove', e => { const t = e.target.closest('[data-tip]'); if (t) showTip(t, e.clientX, e.clientY); else tipEl.hidden = true; });
    root.addEventListener('pointerleave', () => { tipEl.hidden = true; });
    root.addEventListener('focusin', e => {
      const t = e.target.closest('[data-tip]');
      if (t) { const r = t.getBoundingClientRect(); showTip(t, r.left + r.width / 2, r.top + r.height / 2); }
    });
    root.addEventListener('focusout', () => { tipEl.hidden = true; });
    root.addEventListener('scroll', () => { tipEl.hidden = true; }, true);
  }

  let rt = null;
  const onResize = () => { clearTimeout(rt); rt = setTimeout(drawCharts, 120); };

  async function load(refresh = false) {
    const body = $('#st-body', root);
    if (refresh) body.classList.add('busy');
    try {
      const [d] = await Promise.all([api('stats'), loadState().catch(() => {})]);
      M = buildModel(d);
      if (V.person !== 'all' && !M.people.has(+V.person)) V.person = 'all';
      const meta = $('#st-meta', root);
      if (meta) meta.textContent = `${nf(M.rows.length)} ${cz(M.rows.length, 'záznam', 'záznamy', 'záznamů')}${M.rows.length ? ` · od ${dmy(M.rows[0].day)}` : ''}`;
      if (typeof render === 'function') render();
      paint();
    } catch (e) {
      body.innerHTML = empty('Statistiky se nepodařilo načíst: ' + esc(e.message));
    } finally {
      body.classList.remove('busy');
    }
  }

  async function open() {
    const dlg = openDialog(`<div class="stats" id="stats-root">
      <div class="st-head"><h3>Statistiky</h3><span class="st-meta" id="st-meta"></span><span class="spacer"></span>
        <button class="icon-btn" id="st-refresh" type="button" title="Načíst znovu" aria-label="Načíst znovu">↻</button>
        <button class="icon-btn" id="st-close" type="button" title="Zavřít" aria-label="Zavřít">✕</button></div>
      <div class="st-filters" id="st-filters"></div>
      <div class="st-tabs" role="tablist" aria-label="Statistiky">${TABS.map(t => `<button type="button" role="tab" class="st-tab" data-tab="${t[0]}" aria-selected="false">${t[1]}</button>`).join('')}</div>
      <div class="st-body" id="st-body" tabindex="0"><div class="st-empty">Načítám statistiky…</div></div>
      <div id="st-tip" role="tooltip" hidden></div>
    </div>`);
    root = $('#stats-root', dlg);
    tipEl = $('#st-tip', root);
    bind();
    window.addEventListener('resize', onResize);
    dlg.addEventListener('close', () => { window.removeEventListener('resize', onResize); root = null; M = null; }, { once: true });
    await load();
  }

  return { open, _build: buildModel, _state: () => ({ M, V }), _set: o => { Object.assign(V, o); paint(); } };
})();

function openStats() { return Stats.open(); }
