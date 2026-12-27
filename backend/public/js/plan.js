// Dipendenze tra task e date per il Gantt. Condiviso da app (browser,
// Android) e server (Node): il server pulisce i dati con clean().
//
//   task.deps        id dei task che devono finire prima («dipende da»)
//   task.start_date  inizio, facoltativo (YYYY-MM-DD)
//
// La barra del Gantt va da start_date a due_date; con una sola delle due è
// lunga un giorno. Un task che dipende da un altro ancora aperto è bloccato.
// Spostando un task più avanti, quelli che ne dipendono lo seguono (stessa
// durata) quanto basta per non cominciare prima che finisca.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel);
  if (node) module.exports = m;
  else root.RaptorPlan = m;
})(typeof self !== 'undefined' ? self : this, function (M) {
  const MAX_DEPS = 20;

  function clean(v, selfId) {
    let a = v;
    if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return []; } }
    if (!Array.isArray(a)) return [];
    return [...new Set(a.filter((x) => M.isId(x) && x !== selfId))].slice(0, MAX_DEPS);
  }

  // Date come numero di giorni (UTC: niente sorprese con l'ora legale).
  const pad = (n) => String(n).padStart(2, '0');
  const toDay = (s) => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000); };
  const fromDay = (n) => { const d = new Date(n * 86400000); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`; };
  const diff = (a, b) => toDay(b) - toDay(a);
  const add = (s, n) => fromDay(toDay(s) + n);

  function span(t) {
    const s = t.start_date || t.due_date, e = t.due_date || t.start_date;
    if (!s) return null;
    return s <= e ? { start: s, end: e } : { start: e, end: e };
  }
  const deps = (t) => clean(t.deps, t.id);
  // I task da cui dipende ancora aperti.
  const blockers = (t, get) => deps(t).map(get).filter((d) => d && !d.deleted && d.status !== 'done');
  const dependents = (id, tasks) => tasks.filter((t) => !t.deleted && deps(t).includes(id));
  // Aggiungere «t dipende da dep» farebbe un giro? (dep aspetta già t)
  function wouldCycle(tId, depId, get) {
    if (tId === depId) return true;
    const seen = new Set();
    const stack = [depId];
    while (stack.length) {
      const id = stack.pop();
      if (id === tId) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      const x = get(id);
      if (x) stack.push(...deps(x));
    }
    return false;
  }
  // Il successivo comincia prima che il precedente finisca.
  function conflict(pred, succ) {
    const a = span(pred), b = span(succ);
    return !!(a && b && pred.status !== 'done' && b.start < a.end);
  }

  // Dopo aver cambiato le date di id: [{ id, start_date, due_date }] dei task
  // da spostare più avanti. I task fatti e quelli senza date restano dove sono.
  function cascade(id, tasks) {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const next = new Map();
    for (const t of tasks) {
      if (t.deleted) continue;
      for (const d of deps(t)) { if (!next.has(d)) next.set(d, []); next.get(d).push(t.id); }
    }
    const moved = new Map(), count = new Map();
    const get = (x) => (moved.has(x) ? { ...byId.get(x), ...moved.get(x) } : byId.get(x));
    const queue = [id];
    while (queue.length) {
      const p = get(queue.shift());
      const ps = p && span(p);
      if (!ps) continue;
      for (const sid of next.get(p.id) || []) {
        const s = get(sid);
        if (!s || sid === id || s.status === 'done') continue;
        const ss = span(s);
        if (!ss || ss.start >= ps.end) continue;
        const n = (count.get(sid) || 0) + 1;
        if (n > 8) continue; // dati con un giro: ci si ferma
        count.set(sid, n);
        const k = diff(ss.start, ps.end);
        moved.set(sid, { start_date: s.start_date ? add(s.start_date, k) : null, due_date: s.due_date ? add(s.due_date, k) : null });
        queue.push(sid);
      }
    }
    return [...moved].map(([k, v]) => ({ id: k, ...v }));
  }

  return { MAX_DEPS, clean, diff, add, span, deps, blockers, dependents, wouldCycle, conflict, cascade };
});
