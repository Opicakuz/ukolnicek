/* Úkolníček – přetahování úkolů a kategorií (myš i dotyk, bez knihoven) */
'use strict';

(function () {
  const THRESHOLD = 6;
  let d = null;            // aktivní tažení
  let suppressClick = false;

  /* ---------- Lokální (optimistické) přeskupení ---------- */
  function moveTaskLocal(id, catId, beforeId) {
    const t = task(id);
    if (!t) return;
    const list = App.s.tasks
      .filter(x => x.category_id === catId && x.id !== id)
      .sort((a, b) => a.position - b.position || a.id - b.id);
    let i = beforeId ? list.findIndex(x => x.id === beforeId) : -1;
    if (i < 0) i = list.length;
    list.splice(i, 0, t);
    t.category_id = catId;
    list.forEach((x, n) => { x.position = n + 1; });
  }

  function moveCatLocal(id, beforeId) {
    const c = cat(id);
    if (!c) return;
    const list = App.s.categories.filter(x => x.id !== id).sort((a, b) => a.position - b.position || a.id - b.id);
    let i = beforeId ? list.findIndex(x => x.id === beforeId) : -1;
    if (i < 0) i = list.length;
    list.splice(i, 0, c);
    list.forEach((x, n) => { x.position = n + 1; });
    // Vykreslování bere kategorie v pořadí pole, takže se musí přeřadit i ono, ne jen čísla pozic.
    App.s.categories.sort((a, b) => a.position - b.position || a.id - b.id);
  }

  /* ---------- Start ---------- */
  document.addEventListener('pointerdown', e => {
    if (d || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if (e.target.closest('button, input, select, textarea, a, [data-act="open"]') && !e.target.closest('.drag-handle, .cat-handle')) return;
    const src = e.target.closest('[data-drag]');
    if (!src) return;
    const kind = src.dataset.drag;
    const item = kind === 'task' ? src.closest('.task') : src.closest('.section');
    if (!item) return;
    // Na dotykovém zařízení se tahá jen za úchyt, ať jde stránku normálně posouvat.
    if (e.pointerType !== 'mouse' && !e.target.closest('.drag-handle, .cat-handle')) return;

    d = { kind, item, id: +(kind === 'task' ? item.dataset.id : item.dataset.cat), x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, started: false, target: null, line: null, hover: null, timer: null };
  });

  function begin() {
    d.started = true;
    App.dragging = true;
    document.body.classList.add('dragging');
    const r = d.item.getBoundingClientRect();
    const g = d.item.cloneNode(true);
    g.removeAttribute('id');
    g.classList.remove('dragging', 'sel');
    g.classList.add('ghost');
    if (d.kind === 'task') g.classList.add('task');
    g.style.width = Math.min(r.width, 520) + 'px';
    if (d.kind === 'cat') { g.style.maxHeight = '260px'; g.style.overflow = 'hidden'; }
    d.ox = Math.min(d.x0 - r.left, 60);
    d.oy = Math.min(d.y0 - r.top, 30);
    document.body.appendChild(g);
    d.ghost = g;
    d.item.classList.add('dragging');
    d.line = document.createElement('div');
    d.line.className = 'drop-line';
    d.timer = setInterval(tick, 30);
  }

  document.addEventListener('pointermove', e => {
    if (!d) return;
    d.x = e.clientX;
    d.y = e.clientY;
    if (!d.started) {
      if (Math.hypot(d.x - d.x0, d.y - d.y0) < THRESHOLD) return;
      begin();
    }
    if (e.cancelable) e.preventDefault();
    update();
  }, { passive: false });

  /* ---------- Průběh ---------- */
  function tick() {
    if (!d || !d.started) return;
    const m = $('#main');
    const r = m.getBoundingClientRect();
    const edge = 60, speed = 16;
    let moved = false;
    if (d.y < r.top + edge) { m.scrollTop -= speed; moved = true; }
    else if (d.y > r.bottom - edge) { m.scrollTop += speed; moved = true; }
    if (d.x < r.left + edge) { m.scrollLeft -= speed; moved = true; }
    else if (d.x > r.right - edge) { m.scrollLeft += speed; moved = true; }
    if (moved) update();
  }

  function clearHover() {
    if (d.hover) { d.hover.classList.remove('drop-hover'); d.hover = null; }
  }

  function update() {
    d.ghost.style.left = (d.x - d.ox) + 'px';
    d.ghost.style.top = (d.y - d.oy) + 'px';
    clearHover();
    d.target = null;

    const under = document.elementFromPoint(d.x, d.y);
    if (!under) { d.line.remove(); return; }

    if (d.kind === 'task') {
      const sec = under.closest('.section');
      if (!sec) { d.line.remove(); return; }
      const catId = +sec.dataset.cat;
      if (isPraktikant() && catId !== (task(d.id) || {}).category_id) { d.line.remove(); return; }   // praktikant řadí jen v rámci kategorie
      const box = sec.querySelector('[data-tasks]');
      if (!box) {                       // sbalená kategorie – úkol půjde na konec
        d.line.remove();
        sec.classList.add('drop-hover');
        d.hover = sec;
        d.target = { catId, beforeId: null };
        return;
      }
      const cards = $$('.task', box).filter(el => el !== d.item);
      let before = null;
      for (const el of cards) {
        const r = el.getBoundingClientRect();
        if (d.y < r.top + r.height / 2) { before = el; break; }
      }
      if (before) box.insertBefore(d.line, before);
      else box.appendChild(d.line);
      d.target = { catId, beforeId: before ? +before.dataset.id : null };
    } else {
      const wrap = $('#sections');
      const board = App.ui.view === 'board';
      const secs = $$('.section', wrap).filter(el => el !== d.item);
      let before = null;
      for (const el of secs) {
        const r = el.getBoundingClientRect();
        const past = board ? d.x < r.left + r.width / 2 : d.y < r.top + r.height / 2;
        if (past) { before = el; break; }
      }
      if (before) wrap.insertBefore(d.line, before);
      else wrap.appendChild(d.line);
      d.target = { beforeId: before ? +before.dataset.cat : null };
    }
  }

  /* ---------- Konec ---------- */
  function cleanup() {
    if (!d) return;
    clearInterval(d.timer);
    if (d.started) {
      d.ghost && d.ghost.remove();
      d.line && d.line.remove();
      clearHover();
      d.item.classList.remove('dragging');
      document.body.classList.remove('dragging');
      App.dragging = false;
    }
    d = null;
  }

  document.addEventListener('pointerup', async () => {
    if (!d) return;
    if (!d.started) { d = null; return; }
    const { kind, id, target } = d;
    cleanup();
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 60);
    if (!target) { render(); return; }

    if (kind === 'task') {
      if (target.beforeId === id) { render(); return; }
      moveTaskLocal(id, target.catId, target.beforeId);
      render();
      await act('task_move', { id, category_id: target.catId, before_id: target.beforeId });
    } else {
      moveCatLocal(id, target.beforeId);
      render();
      await act('cat_move', { id, before_id: target.beforeId });
    }
  });

  function cancel() {
    if (!d) return;
    const was = d.started;
    cleanup();
    if (was) render();
  }
  document.addEventListener('pointercancel', cancel);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') cancel(); });

  // Po tažení nesmí "kliknutí" otevřít detail.
  document.addEventListener('click', e => {
    if (suppressClick) { e.stopPropagation(); e.preventDefault(); suppressClick = false; }
  }, true);

  // Zabrání výběru textu a nativnímu tažení obrázků při přetahování myší.
  document.addEventListener('dragstart', e => { if (e.target.closest && e.target.closest('[data-drag]')) e.preventDefault(); });
})();
