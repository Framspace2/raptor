// Il vecchio formato delle colonne del Kanban (progetto.board, task.col),
// sostituito dalle sezioni (model.js; ADR 0003). Resta solo per leggere dati
// salvati prima: la migrazione al server e nell'app, i modelli di progetto
// salvati col vecchio formato e i vecchi client che sincronizzano ancora il board.
// Condiviso da app (browser, Android) e server (Node).
//
// board = { cols: [{ id, name, status, limit, pull, rules }] }.
(function (root, factory) {
  const m = factory(root.RaptorModel || (typeof require === 'function' ? require('./model.js') : null));
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorBoard = m;
})(typeof self !== 'undefined' ? self : this, function (M) {
  const STATUS = ['todo', 'doing', 'done'];
  const PULL = ['late', 'today'];
  const MAX_COLS = 12;

  const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const isColId = (v) => typeof v === 'string' && /^[a-z0-9]{1,16}$/i.test(v);

  // Configurazione valida o null.
  function clean(b) {
    if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return null; } }
    if (!b || typeof b !== 'object' || !Array.isArray(b.cols)) return null;
    const seen = new Set();
    const cols = [];
    for (const c of b.cols.slice(0, MAX_COLS)) {
      if (!c || typeof c !== 'object') continue;
      let id = isColId(c.id) ? c.id : 'c' + cols.length;
      while (seen.has(id)) id = ('c' + Math.random().toString(36).slice(2, 10)).slice(0, 16);
      seen.add(id);
      cols.push({
        id,
        name: str(c.name, 40) || 'Colonna',
        status: STATUS.includes(c.status) ? c.status : 'todo',
        limit: Math.max(0, Math.min(99, Math.round(Number(c.limit)) || 0)),
        pull: PULL.includes(c.pull) ? c.pull : '',
        rules: M.cleanRules(c.rules),
      });
    }
    return cols.length ? { cols } : null;
  }

  return { STATUS, MAX_COLS, clean, colOf: M.legacyColOf };
});
