// Registro delle attività: cosa è cambiato in un task, progetto, evento o
// sveglia tra la versione di prima e quella salvata. Lo usano il server (ogni
// scrittura nel database) e l'app Android senza server (registro sul telefono).
// Condiviso da browser, app e Node.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel);
  if (node) module.exports = m;
  else root.RaptorActivity = m;
})(typeof self !== 'undefined' ? self : this, function (M) {
  // I campi che contano per chi legge il registro. Ordine, orario del
  // promemoria calcolato e simili cambiano spesso e non dicono niente.
  const FIELDS = {
    tasks: ['title', 'status', 'due_date', 'due_time', 'start_date', 'deadline', 'project_id', 'parent_id', 'priority', 'repeat', 'repeat_from', 'repeat_step', 'notes', 'place', 'section_id', 'deps', 'time_spent'],
    projects: ['name', 'color'],
    events: ['title', 'start_date', 'start_time', 'end_date', 'end_time', 'location', 'repeat', 'repeat_step', 'remind', 'remind_offset', 'color', 'notes', 'skip'],
    alarms: ['label', 'time', 'days', 'date', 'enabled', 'snooze', 'skip'],
  };
  const KINDS = Object.keys(FIELDS);
  const LABEL = {
    title: 'titolo', name: 'nome', label: 'nome', status: 'stato', due_date: 'data', due_time: 'ora', start_date: 'inizio', deadline: 'scadenza',
    project_id: 'progetto', parent_id: 'task padre', priority: 'priorità', repeat: 'ripetizione', repeat_from: 'ripetizione dal completamento', repeat_step: 'passo dei giorni feriali', remind: 'promemoria', remind_offset: 'anticipo',
    notes: 'note', place: 'luogo', section_id: 'sezione', deps: 'dipende da', time_spent: 'tempo lavorato', color: 'colore', board: 'colonne',
    start_time: 'ora di inizio', end_date: 'fine', end_time: 'ora di fine', location: 'luogo', skip: 'giorni saltati', time: 'ora', days: 'giorni',
    date: 'giorno', enabled: 'attiva', snooze: 'posticipa',
  };
  const ACTION_LABEL = { created: 'Creato', updated: 'Modificato', done: 'Completato', reopened: 'Riaperto', deleted: 'Eliminato', restored: 'Ripristinato' };
  const KIND_LABEL = { tasks: 'Task', projects: 'Progetto', events: 'Evento', alarms: 'Sveglia' };

  const norm = (v) => {
    if (v === undefined || v === '') return null;
    if (typeof v === 'string' && /^[[{]/.test(v)) { try { return JSON.parse(v); } catch { return v; } }
    return v;
  };
  const same = (a, b) => { a = norm(a); b = norm(b); return a === b || JSON.stringify(a) === JSON.stringify(b); };
  const short = (v) => {
    v = norm(v);
    if (typeof v === 'string' && v.length > 200) return v.slice(0, 199) + '…';
    return v;
  };
  const titleOf = (kind, r) => String((kind === 'projects' ? r?.name : kind === 'alarms' ? r?.label || r?.time : r?.title) || '').slice(0, 200);

  /**
   * prev: la riga com'era (null se nuova); row: com'è adesso.
   * Torna null se per il registro non è cambiato niente, altrimenti
   * { kind, item_id, title, action, changes: [{ f, from, to }] }.
   */
  function diff(kind, prev, row) {
    if (!FIELDS[kind] || !row) return null;
    const wasLive = !!prev && !prev.deleted;
    const isLive = !row.deleted;
    if (!wasLive && !isLive) return null;
    let action;
    if (!prev) action = 'created';
    else if (!wasLive) action = 'restored';
    else if (!isLive) action = 'deleted';
    else action = 'updated';
    const changes = [];
    if (action === 'updated' || action === 'restored') {
      for (const f of FIELDS[kind]) if (!same(prev[f], row[f])) changes.push({ f, from: short(prev[f]), to: short(row[f]) });
    }
    if (kind === 'tasks' && action === 'updated') {
      const st = changes.find((c) => c.f === 'status');
      // Un ricorrente segnato fatto resta da fare e passa alla prossima data:
      // lo dice last_done_at, che cambia solo quando lo si segna fatto.
      const again = row.last_done_at && !same(prev.last_done_at, row.last_done_at);
      if (st && st.to === 'done') action = 'done';
      else if (st && st.from === 'done') action = 'reopened';
      else if (again) action = 'done';
    }
    if (action === 'updated' && !changes.length) return null;
    return { kind, item_id: row.id, title: titleOf(kind, row) || titleOf(kind, prev), action, changes };
  }

  // Un promemoria di un task, come voce del task: la vede solo chi lo riceve. prev e row come
  // in diff. «Già avvisato» e «Posticipa» non contano. Chi salva esclude gli avvisi nati col task.
  // Il valore è già testo: così lo leggono anche le app di prima.
  function reminderDiff(prev, row, task) {
    if (!task) return null;
    const text = (r) => (!r || r.deleted ? null : value('remind', r.type) + ' ' + (r.at ? `il ${value('due_date', r.at.slice(0, 10))} alle ${r.at.slice(11)}` : value('remind_offset', r.offset_min)));
    const from = text(prev), to = text(row);
    return from === to ? null : { kind: 'tasks', item_id: task.id, title: titleOf('tasks', task), action: 'updated', changes: [{ f: 'remind', from, to }] };
  }

  // ── Testo leggibile (per il pannello e per l'esportazione) ──
  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  const STATUS = { todo: 'da fare', doing: 'in corso', done: 'fatto' };
  const PRIO = ['nessuna', 'alta', 'media', 'bassa'];
  const REMIND = { none: 'nessuno', notify: 'notifica', alarm: 'sveglia' };
  const REPEAT = { none: 'non si ripete', daily: 'ogni giorno', weekdays: 'giorni feriali', weekly: 'ogni settimana', monthly: 'ogni mese', yearly: 'ogni anno' };
  const DOW = ['', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
  function value(f, v, ctx = {}) {
    v = norm(v);
    // Un progetto vuoto si legge come dice ctx.noProject (nell'app «In arrivo»).
    if (v === null || v === undefined) return (f === 'project_id' && ctx.noProject?.()) || '—';
    if (/date$|^deadline$|^date$/.test(f) && /^\d{4}-\d{2}-\d{2}$/.test(v)) { const [y, m, d] = v.split('-').map(Number); return `${d} ${MESI[m - 1]} ${y}`; }
    if (f === 'status') return STATUS[v] || v;
    if (f === 'priority') return PRIO[v] || String(v);
    if (f === 'remind') return REMIND[v] || v;
    if (f === 'remind_offset') return v ? (v % 1440 === 0 ? `${v / 1440} g prima` : v % 60 === 0 ? `${v / 60} h prima` : `${v} min prima`) : "all'orario";
    if (f === 'repeat_from') return v === 'completion' ? 'sì' : String(v);
    if (f === 'repeat' && M.readRule(v)) { const s = M.repeatLabel(v); return s.charAt(0).toLowerCase() + s.slice(1); }
    // Voci scritte prima delle RRULE.
    if (f === 'repeat') return REPEAT[v] || String(v).replace(/^every:(\d+):(\w+)$/, (x, n, u) => `ogni ${n} ${{ day: 'giorni', week: 'settimane', month: 'mesi', year: 'anni' }[u]}`);
    if (f === 'project_id') return ctx.project ? ctx.project(v) : v;
    if (f === 'parent_id') return ctx.task ? ctx.task(v) : v;
    if (f === 'deps') return Array.isArray(v) ? (ctx.task ? v.map(ctx.task).join(', ') : `${v.length} task`) : String(v);
    if (f === 'place') return v.name || 'luogo';
    if (f === 'board') return Array.isArray(v) ? v.map((c) => c.name).join(', ') : 'colonne';
    if (f === 'time_spent') return `${Math.round(v / 60)} min`;
    if (f === 'days') return String(v).split('').map((d) => DOW[d]).join(' ') || 'una volta';
    if (f === 'enabled') return v ? 'sì' : 'no';
    if (f === 'snooze') return `${v} min`;
    if (f === 'notes') return v ? '«' + String(v).replace(/\s+/g, ' ').slice(0, 60) + (String(v).length > 60 ? '…' : '') + '»' : '—';
    return String(v);
  }
  // «data: 3 dic 2026 → 4 dic 2026»
  const changeText = (c, ctx) => (c.f === 'notes' && c.from && c.to ? 'note modificate' : `${LABEL[c.f] || c.f}: ${value(c.f, c.from, ctx)} → ${value(c.f, c.to, ctx)}`);

  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  // Una cella del CSV. Un testo che comincia così per Excel è una formula: con
  // l'apostrofo davanti resta testo (i titoli li scrive anche chi condivide un progetto).
  function csvCell(v) {
    let s = v == null ? '' : String(v);
    if (typeof v !== 'number' && /^\s*[=+\-@]|^[\t\r]/.test(s)) s = "'" + s;
    return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  // CSV con il punto e virgola: si apre direttamente in Excel italiano.
  function toCsv(entries, ctx) {
    const rows = [['Quando', 'Tipo', 'Azione', 'Titolo', 'Cosa è cambiato', 'Da dove', 'Chi', 'Id']];
    for (const e of entries) rows.push([stamp(e.at), KIND_LABEL[e.kind] || e.kind, ACTION_LABEL[e.action] || e.action, e.title || '', (e.changes || []).map((c) => changeText(c, ctx)).join(' · '), e.source || '', e.who || '', e.item_id]);
    return '﻿' + rows.map((r) => r.map(csvCell).join(';')).join('\r\n') + '\r\n';
  }
  function toText(entries, ctx) {
    return entries.map((e) => `${stamp(e.at)}  ${(ACTION_LABEL[e.action] || e.action).padEnd(12)} ${(KIND_LABEL[e.kind] || e.kind).toLowerCase()} «${e.title || ''}»` +
      ((e.changes || []).length ? ' — ' + e.changes.map((c) => changeText(c, ctx)).join(' · ') : '') + (e.source ? ` [${e.source}${e.who ? ', ' + e.who : ''}]` : '')).join('\n') + '\n';
  }

  return { FIELDS, KINDS, LABEL, ACTION_LABEL, KIND_LABEL, diff, reminderDiff, value, changeText, toCsv, toText, csvCell };
});
