// Scrivi in blocco: i task come testo, una riga per task.
//
//   [ ] Chiama Mario | 2026-12-11 alle 09:00 #Lavoro p1 {3f9a2b1c}
//   [x] Preventivo stampante | 2026-12-09 {77c0d1e2}
//     Sottotask nuovo domani
//   Nuovo task venerdì alle 10 #Casa /Fatture
//
// - Una riga senza {id} è un task nuovo e si legge come la barra in basso.
// - Con «|» il titolo è quello a sinistra, così com'è; a destra data, ora,
//   ripetizione, promemoria, priorità e progetto. Quello che a destra manca
//   si toglie: cancellare «#Lavoro» toglie il progetto.
// - Una riga con {id} senza «|» cambia solo quello che riconosce.
// - [x] fatto, [~] in corso, [ ] da fare; senza parentesi lo stato non cambia.
// - «/Sezione» (una sezione attiva del progetto) vale sulle righe nuove e su
//   quelle con {id} senza «|»; con «|» la sezione dei task già scritti non si
//   tocca, e i sottotask non ne hanno.
// - Ogni rientro (2 spazi o Tab) è un livello di sottotask sotto la riga
//   sopra, fino a 4; un rientro in più si aggancia al livello valido più fondo.
// - Righe vuote e righe che iniziano con // non contano.
// Condiviso da browser, app Android e test (Node).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel);
  if (node) module.exports = m;
  else root.RaptorBulk = m;
})(typeof self !== 'undefined' ? self : this, function (M) {
  const fold = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const loose = (s) => fold(s).replace(/[^\p{L}\p{N}]+/gu, '');
  const UNIT_TEXT = { day: ['giorno', 'giorni'], week: ['settimana', 'settimane'], month: ['mese', 'mesi'], year: ['anno', 'anni'] };
  const STATUS_MARK = { todo: '[ ]', doing: '[~]', done: '[x]' };
  // I campi che la riga descrive; il resto (note, luogo, dipendenze…) non si tocca.
  const FIELDS = ['title', 'status', 'due_date', 'due_time', 'deadline', ...M.DURATION_FIELDS, ...M.REPEAT_FIELDS, 'priority', 'project_id', 'section_id', 'labels', 'assignees'];

  // Solo quello che il parser rilegge uguale, data compresa; il resto non si
  // scrive e la riga lo lascia com'è (keepsRepeat).
  function repeatText(t) {
    const repeat = M.settleRepeat(t).repeat;
    const rule = M.readRule(repeat);
    if (!rule || t.repeat_from || t.repeat_step) return '';
    const unit = M.FREQ[rule.freq];
    for (const [old, text] of [['weekdays', 'giorni feriali'], [`every:${rule.n}:${unit}`, rule.n === 1 ? 'ogni ' + UNIT_TEXT[unit][0] : `ogni ${rule.n} ${UNIT_TEXT[unit][1]}`]]) {
      if (M.upgradeRepeat(old) === repeat) return text;
    }
    return /^FREQ=WEEKLY;BYDAY=[A-Z]{2}$/.test(repeat) ? 'ogni ' + M.DAY_IT[M.DAYS.indexOf(rule.days[0].d)] : '';
  }
  const keepsRepeat = (t) => M.isRepeat(t.repeat) && !repeatText(t);
  const projectTag = (name) => '#' + String(name).trim().replace(/[^\p{L}\p{N}\-.]+/gu, '_').replace(/^_+|[_.-]+$/g, '');

  const reminderText = (r) => r.at ? r.at.replace('T', ' ') : `!${r.offset_min}m prima${r.type === 'alarm' ? '!' : ''}`;
  // Gli istanti precisi si modificano nel pannello del task.
  const offsets = (opts, id) => (opts.reminders?.(id) || []).filter((r) => !r.at);

  // La parte a destra di «|»: si rilegge con il parser e torna uguale.
  function attrs(t, projectName, reminders = []) {
    const out = [];
    if (t.due_date) out.push(t.due_date + (t.due_time ? ' alle ' + t.due_time : ''));
    if (t.deadline) out.push('{' + t.deadline + '}');
    if (t.duration_unit === 'minute' && t.duration <= M.MAX_QUICK_DURATION) out.push('per ' + t.duration + ' min');
    const rep = repeatText(t);
    if (rep) out.push(rep);
    for (const r of reminders) out.push(reminderText(r));
    if (t.priority) out.push('p' + t.priority);
    if (projectName && projectTag(projectName) !== '#') out.push(projectTag(projectName));
    return out.join(' ');
  }

  // Id abbreviati: i primi 8 caratteri, di più se due task li condividono.
  function shortIds(list) {
    const out = new Map();
    for (const t of list) {
      let n = 8;
      while (n < t.id.length && list.some((o) => o !== t && o.id.slice(0, n) === t.id.slice(0, n))) n += 4;
      out.set(t.id, t.id.slice(0, n));
    }
    return out;
  }

  /**
   * tasks: i task da scrivere (i sottotask dopo il loro padre, rientrati).
   * opts.projects: [{id, name}]; opts.children(id): sottotask di un task.
   */
  function format(tasks, opts = {}) {
    const projects = opts.projects || [];
    const pname = (id) => projects.find((p) => p.id === id)?.name || '';
    const seen = new Set();
    const ordered = [];
    const add = (t, lvl) => {
      seen.add(t.id); ordered.push([t, lvl]);
      const kids = opts.children ? opts.children(t.id) : tasks.filter((c) => c.parent_id === t.id);
      for (const c of kids) if (!seen.has(c.id)) add(c, lvl + 1);
    };
    for (const t of tasks) if (!seen.has(t.id) && !(t.parent_id && tasks.some((p) => p.id === t.parent_id))) add(t, 0);
    for (const t of tasks) if (!seen.has(t.id)) { seen.add(t.id); ordered.push([t, 0]); }
    const ids = shortIds(ordered.map(([t]) => t));
    return ordered.map(([t, lvl]) => {
      const a = attrs(t, lvl ? null : pname(t.project_id), offsets(opts, t.id));
      return `${'  '.repeat(lvl)}${STATUS_MARK[t.status] || '[ ]'} ${String(t.title || '').replace(/\s*\n\s*/g, ' ')} |${a ? ' ' + a : ''} {${ids.get(t.id)}}`;
    }).join('\n') + (ordered.length ? '\n' : '');
  }

  // Quello che resta del testo dopo aver tolto i pezzi riconosciuti.
  function leftover(text, tokens) {
    let rest = '', i = 0;
    for (const k of tokens) { rest += text.slice(i, k.start) + ' '; i = k.end; }
    return (rest + text.slice(i)).replace(/[\s,;·]+/g, ' ').trim();
  }

  /**
   * text: il testo scritto. opts.tasks: i task che erano nel testo (per gli id);
   * opts.projects; opts.parse: RaptorParse.parse; opts.now;
   * opts.sections e opts.project_id (quello delle righe nuove): per «/sezione».
   * Torna { items, removed, counts }. Ogni item:
   *   { n, type: 'new'|'edit'|'same'|'error', id, task, fields, changes, parent, error }
   * parent: indice dell'item padre (per i sottotask nuovi).
   */
  function plan(text, opts = {}) {
    const parse = opts.parse;
    const projects = opts.projects || [];
    const editSet = opts.tasks || [];
    const base = { projects, newProjects: true, now: opts.now, labels: opts.labels || [], peopleForProject: opts.peopleForProject, me: opts.me };
    const items = [];
    const used = new Set();
    const stack = [];   // l'ultima riga di ogni livello
    const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
    lines.forEach((raw, idx) => {
      const n = idx + 1;
      if (!raw.trim() || /^\s*\/\//.test(raw)) return;
      const lead = /^[\t ]*/.exec(raw)[0];
      const units = lead.split('\t').length - 1 + Math.floor(lead.replace(/\t/g, '').length / 2);
      let line = raw.trim().replace(/^[-*•]\s+(?=\S)/, '');
      const it = { n, text: raw, type: 'new', fields: {}, changes: [] };
      items.push(it);
      // Anche una riga in errore tiene il suo livello: chi sta sotto non
      // finisce sotto un altro padre.
      const lvl = Math.min(units, stack.length, M.MAX_LEVEL);
      stack.length = lvl;
      stack.push(it);
      // Stato
      const sm = /^\[( |x|X|~|\/)\]\s*/.exec(line);
      if (sm) { it.fields.status = sm[1] === ' ' ? 'todo' : /[xX]/.test(sm[1]) ? 'done' : 'doing'; line = line.slice(sm[0].length); }
      // Id
      const im = /\s*\{([A-Za-z0-9_-]{4,64})\}\s*$/.exec(line);
      const found = im ? editSet.filter((t) => t.id.startsWith(im[1])) : [];
      // La scadenza e il riferimento del task condividono le graffe. Solo
      // un id noto, o un prefisso UUID del formato generato, apre una modifica.
      if (im && (found.length || /^[0-9a-f]{8}(?:-[0-9a-f-]*)?$/i.test(im[1]))) {
        line = line.slice(0, im.index);
        if (found.length !== 1) { it.type = 'error'; it.error = found.length ? `Id {${im[1]}} ambiguo` : `Task {${im[1]}} non trovato`; return; }
        if (used.has(found[0].id)) { it.type = 'error'; it.error = 'Questo task compare due volte'; return; }
        used.add(found[0].id);
        it.type = 'edit'; it.id = found[0].id; it.task = found[0];
        if (opts.original?.has(raw.trim())) { it.type = 'same'; return; }
      }
      const pipe = line.lastIndexOf('|');
      // «/sezione»: righe nuove, o con id senza «|»; mai sui sottotask.
      const secOk = lvl === 0 && !(it.task && it.task.parent_id) && (it.type === 'new' || pipe < 0);
      const parent = lvl ? stack[lvl - 1] : null;
      const currentProject = it.task?.project_id || parent?.fields.project_id || parent?.task?.project_id || opts.project_id || null;
      const popts = { ...base, dayRemind: pipe >= 0, ...(it.task && pipe < 0 ? { due_date: it.task.due_date, due_time: it.task.due_time, chipTime: !!it.task.due_time, repeat: it.task.repeat } : {}), sections: secOk ? opts.sections || [] : [], project_id: currentProject };
      let r;
      if (pipe >= 0) {
        const title = line.slice(0, pipe).trim();
        const right = line.slice(pipe + 1).trim();
        r = right ? parse(right, popts) : { tokens: [], due_date: null, due_time: null, repeat: 'none', priority: 0, project_id: null, project_name: null, place: null };
        const rest = leftover(right, r.tokens);
        if (rest) { it.type = 'error'; it.error = `Non capito dopo «|»: «${rest}»`; return; }
        if (!title) { it.type = 'error'; it.error = 'Manca il titolo'; return; }
        Object.assign(it.fields, { title, due_date: r.due_date, due_time: r.due_date ? r.due_time : null, priority: r.priority || 0 });
        setProject(it, r, projects, right);
        if (r.section_id) it.fields.section_id = r.section_id;
      } else {
        r = parse(line, popts);
        if (!r.title) { it.type = 'error'; it.error = 'Manca il titolo'; return; }
        it.fields.title = r.title;
        const tk = new Set(r.tokens.map((t) => t.kind));
        if (it.type === 'new' || tk.has('date') || tk.has('time') || tk.has('part') || tk.has('repeat') || (tk.has('remind') && r.due_time)) {
          if (r.due_date || it.type === 'new') { it.fields.due_date = r.due_date; it.fields.due_time = r.due_date ? r.due_time : null; }
        }
        if (it.type === 'new' || tk.has('priority')) it.fields.priority = r.priority || 0;
        if (tk.has('project')) setProject(it, r, projects, line);
        if (r.section_id) it.fields.section_id = r.section_id;
      }
      const tk = new Set(r.tokens.map((t) => t.kind));
      if (r.duration) Object.assign(it.fields, M.settleDuration(r));
      else if (pipe >= 0 && it.task?.duration_unit === 'minute' && it.task.duration <= M.MAX_QUICK_DURATION) Object.assign(it.fields, M.settleDuration({}));
      if (r.deadline || pipe >= 0) it.fields.deadline = r.deadline || null;
      const writesRepeat = tk.has('repeat') || (tk.has('remind') && M.isRepeat(r.repeat));
      if (writesRepeat || it.type === 'new' || (pipe >= 0 && !keepsRepeat(it.task))) {
        const rule = M.settleRepeat(r);
        const sameText = it.task && rule.repeat_text && rule.repeat_text === repeatText(it.task);
        if (!sameText) Object.assign(it.fields, rule);
      }
      if (tk.has('label')) it.fields.labels = r.labels;
      if (tk.has('assign')) it.fields.assignees = r.assignees;
      it.explicitPriority = tk.has('priority');
      if (it.type === 'new') {
        if (lvl && stack[lvl - 1].type === 'error') { it.type = 'error'; it.error = 'Il task padre ha un errore'; return; }
        if (lvl) it.parent = stack[lvl - 1];
        it.written = r.reminders || [];
      } else {
        const before = offsets(opts, it.id), wanted = r.reminders || [];
        const remove = pipe >= 0 ? before.filter((x) => !wanted.some((w) => M.sameReminder(x, w))) : [];
        const add = wanted.filter((w) => !before.some((x) => M.sameReminder(x, w)));
        if (remove.length || add.length) it.reminderChanges = { remove, add };
        if (pipe < 0 && !it.task.due_date && add.some((r) => !r.at) && r.due_date) it.fields.due_date = r.due_date;
        // Sottotask: il progetto è quello del padre.
        if (it.task.parent_id) { delete it.fields.project_id; delete it.fields.project_name; }
        for (const f of FIELDS) {
          if (!(f in it.fields) || (f === 'project_id' && it.fields.project_name)) continue;
          const a = it.task[f] ?? null, b = it.fields[f] ?? null;
          if (JSON.stringify(a) !== JSON.stringify(b) && !(f === 'priority' && !a && !b)) it.changes.push({ f, from: a, to: b });
        }
        if (it.fields.project_name && !it.fields.project_id) it.changes.push({ f: 'project_id', from: it.task.project_id, to: it.fields.project_name, isNew: true });
        if (!it.changes.length && !it.reminderChanges) it.type = 'same';
      }
    });
    const removed = editSet.filter((t) => !used.has(t.id) && !items.some((i) => i.type === 'error' && i.task?.id === t.id));
    const counts = { new: 0, edit: 0, same: 0, error: 0 };
    for (const i of items) counts[i.type]++;
    return { items, removed, counts };
  }
  function setProject(it, r, projects, text) {
    // Il progetto che il task ha già resta quello, anche se un altro si scrive uguale
    // («C++» e «C#», due «Varie») o se il suo nome non si può scrivere («🎉»).
    const now = projects.find((p) => p.id === it.task?.project_id), k = r.tokens.find((x) => x.kind === 'project');
    if (now && projectTag(now.name) === (k ? text.slice(k.start, k.end).trim() : '#')) { it.fields.project_id = now.id; return; }
    if (r.project_id) { it.fields.project_id = r.project_id; return; }
    if (!r.project_name) { it.fields.project_id = null; return; }
    // Nome scritto con _ o simboli diversi: si cerca anche ignorando la punteggiatura.
    const key = loose(r.project_name);
    const p = projects.find((x) => loose(x.name) === key);
    if (p) it.fields.project_id = p.id;
    else { it.fields.project_id = null; it.fields.project_name = r.project_name.charAt(0).toUpperCase() + r.project_name.slice(1); }
  }

  return { format, plan, reminderText, };
});
