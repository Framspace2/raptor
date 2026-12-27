// API REST per script e automazioni (/api/v1), con la chiave personale:
//   Authorization: Bearer rk_…
// Le chiavi «lettura» fanno solo GET. Ogni scrittura passa dagli stessi
// controlli della sincronizzazione: si vede e si cambia solo quello che
// l'utente vede e può cambiare nell'app.
const express = require('express');
const crypto = require('crypto');
const Parse = require('./public/js/parse.js');
const Filtri = require('./public/js/filtri.js');
const Plan = require('./public/js/plan.js');
const { nextAfterDone, childrenAfterDone, computeRemindAt, defaultRemind, today, descendants, canNest, settleProject, reopenAncestors, sortSections, explicitFields, REPEAT_FIELDS, repeatError, DURATION_FIELDS, hasDurationFields, settleDuration, durationError, dropPhrase, isInbox, lostReminders, sectionReminderChanges, isProjectView, projectView, PROJECT_VIEWS } = require('./public/js/model.js');

module.exports = function apiV1({ db, requireAuth, notify, comment, slot = (req, res, next) => next() }) {
  const r = express.Router();
  r.use(requireAuth);

  const project = (p) => ({ id: p.id, name: p.name, color: p.color, parent_id: p.parent_id || null, description: p.description || '', status: p.status || null,
    target_date: p.target_date || null, view: projectView(p), archived: !!p.archived_at, role: p.role, owner: p.owner || null, people: p.people || [], inbox_project: !!p.inbox_project });
  const task = (t) => ({ id: t.id, title: t.title, notes: t.notes, status: t.status, project_id: t.project_id, parent_id: t.parent_id, due_date: t.due_date, due_time: t.due_time,
    start_date: t.start_date, deadline: t.deadline, duration: t.duration, duration_unit: t.duration_unit, priority: t.priority, labels: t.labels || [], assignees: t.assignees || [], assigned_by: t.assigned_by, created_by: t.created_by, repeat: t.repeat, repeat_from: t.repeat_from || null, repeat_step: t.repeat_step || null, repeat_text: t.repeat_text || null, section_id: t.section_id || null,
    remind: t.remind, remind_offset: t.remind_offset, position: t.position, completed_at: t.completed_at, created_at: t.created_at, updated_at: t.updated_at });
  const section = (x, userId) => ({ id: x.id, project_id: x.project_id, name: x.name, position: x.position, archived: !!x.archived, archived_at: x.archived_at || null,
    config: x.config, collapsed: db.isSectionCollapsed(userId, x.id), created_at: x.created_at, updated_at: x.updated_at });
  const find = (req) => db.liveTask(req.user.id, req.params.id);

  const reminderLimit = (denied) => {
    const limit = denied.find((x) => x.limit)?.limit;
    return limit ? `Promemoria non salvato: una persona può averne al massimo ${limit}. Non è cambiato niente.` : null;
  };
  // I campi vecchi cambiano solo il promemoria proiettato al chiamante.
  // reminders: quelli che cambiano con il task, per la regola della Sezione.
  function write(req, row, cur, place = false, reminders = null) {
    const changed = !reminders && (row.remind !== cur.remind || row.remind_offset !== cur.remind_offset);
    if (changed && row.remind !== 'none' && !row.due_date) row.due_date = today();
    if (changed) { row.remind_at = computeRemindAt(row); row.reminded_at = null; }
    const notices = [], denied = [];
    db.applyChanges(req.user.id, { tasks: [{ ...row, _base: cur }], place, current: true, ...(changed ? {} : { reminders: reminders || [] }) }, [], notices, null, null, null, denied);
    req.assigned.push(...notices.slice(0, 20));
    return denied;
  }
  const oldReminder = (body, current) => ({
    remind: ['none', 'notify', 'alarm'].includes(body.remind) ? body.remind : current.remind,
    remind_offset: Math.max(0, Math.min(43200, Math.trunc(Number(body.remind_offset)) || 0)),
  });
  // Da fatto a non fatto (A2 §2): si riaprono anche gli antenati chiusi, come
  // toggleDone nello store; non i fratelli né i discendenti.
  function reopenUp(req, t, was, tasks, at) {
    if (was.status !== 'done' || t.status === 'done') return;
    const byId = new Map(tasks.map((x) => [x.id, x]));
    for (const a of reopenAncestors(t, (x) => byId.get(x) || null)) {
      const cur = byId.get(a.id);
      if (db.canEditTask(req.user.id, cur.id)) write(req, { ...cur, ...a, updated_at: Math.max(at, cur.updated_at + 1) }, cur);
    }
  }
  // Padre richiesto (A2): niente giri e nessuno oltre L4, né il task né i suoi discendenti.
  const NEST_ERROR = 'Un task non può stare dentro un suo sottotask né oltre il quarto livello di sottotask';
  // Padre in un progetto in sola lettura (A2 §6): il task entrerebbe lì.
  const NEST_DENIED = 'Il padre è in un progetto in sola lettura';
  // Padre che l'utente non vede: come inesistente, senza rivelare che c'è.
  const NO_PARENT = 'Padre non trovato';
  const FIELDS = ['title', 'notes', 'status', 'project_id', 'parent_id', 'due_date', 'due_time', 'start_date', 'deadline', ...DURATION_FIELDS, 'priority', 'labels', 'assignees', 'repeat', 'repeat_from', 'repeat_step', 'repeat_text', 'section_id'];
  const pick = (b) => Object.fromEntries(FIELDS.filter((k) => b && k in b).map((k) => [k, b[k]]));
  // Ricorrenza (C2): solo RRULE, mai i valori di prima. Cambiando solo la regola,
  // passo e «dal completamento» restano se vanno ancora d'accordo con lei.
  const badRepeat = (f, cur) => (!REPEAT_FIELDS.some((k) => k in f) ? null : repeatError({ repeat: cur.repeat, ...Object.fromEntries(REPEAT_FIELDS.filter((k) => k in f).map((k) => [k, f[k]])) }));
  // position (ordine nel progetto, comune): un numero; più piccolo viene prima.
  const badPosition = (b) => !!b && 'position' in b && (b.position === null || b.position === '' || typeof b.position === 'boolean' || !Number.isFinite(Number(b.position)));
  const POSITION_ERROR = 'position non valida: serve un numero';
  // section_id richiesto: una sezione viva e non archiviata dello stesso progetto, e solo su una radice (B3 sez. 6).
  const SECTION_ERROR = 'section_id non valido: la sezione deve esistere, non essere archiviata o eliminata, essere del progetto del task, e il task non avere un padre';
  function badSection(f, cur, sections, alive = Boolean) {
    if (f.section_id === undefined || f.section_id === null || f.section_id === '' || (cur && f.section_id === cur.section_id)) return false;
    const x = sections.find((y) => y.id === String(f.section_id));
    const parent = 'parent_id' in f ? f.parent_id : cur?.parent_id;
    const pid = 'project_id' in f ? f.project_id : cur?.project_id;
    return !x || x.archived || alive(parent) || (x.project_id ?? null) !== (pid ?? null);
  }

  r.get('/me', (req, res) => res.json({ id: req.user.id, username: req.user.username, name: req.user.display_name || req.user.username, scope: req.apiKey?.scope || 'session' }));
  r.get('/projects', (req, res) => res.json({ projects: db.liveProjects(req.user.id).map(project) }));
  // Nome, colore, madre e vista (#106). La vista la cambia chi scrive, il resto
  // chi gestisce il progetto; In arrivo non si rinomina e non si sposta.
  const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });
  function writeProject(req, cur) {
    const b = req.body || {}, projects = db.liveProjects(req.user.id), f = {};
    const old = cur && projects.find((p) => p.id === cur);
    if (cur && !old) throw bad('Progetto non trovato', 404);
    if (!old || 'name' in b) {
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.trim().length > 120) throw bad('Serve un nome (name), al massimo 120 caratteri');
      f.name = b.name.trim();
    }
    if ('color' in b) {
      if (!/^#[0-9a-f]{6}$/i.test(b.color)) throw bad('color non valido: serve #rrggbb');
      f.color = b.color;
    }
    if ('view' in b) {
      if (!isProjectView(b.view)) throw bad(`view non valida: ${PROJECT_VIEWS.join(', ')}`);
      f.view = b.view;
    }
    if ('parent_id' in b) {
      f.parent_id = b.parent_id === null || b.parent_id === '' ? null : String(b.parent_id);
      if (f.parent_id && !projects.some((p) => p.id === f.parent_id)) throw bad('Progetto padre non trovato', 404);
      if (f.parent_id && f.parent_id !== old?.parent_id && db.projectRight(req.user.id, f.parent_id) < 2) throw bad('Il progetto padre è in sola lettura', 403);
      if (f.parent_id && f.parent_id !== old?.parent_id && projects.find((p) => p.id === f.parent_id).archived_at) throw bad('Il progetto padre è archiviato');
    }
    if (old) {
      const right = db.projectRight(req.user.id, old.id);
      if (right < 2) throw bad('Sola lettura', 403);
      if (isInbox(old) && ('name' in f || 'parent_id' in f)) throw bad('In arrivo non si rinomina e non si sposta');
      if (right < 3 && ['name', 'color', 'parent_id'].some((k) => k in f)) throw bad('Nome, colore e padre li cambia chi gestisce il progetto', 403);
    }
    const id = old ? old.id : crypto.randomUUID(), now = Date.now();
    const row = { view: 'list', position: Math.max(0, ...projects.map((p) => p.position)) + 1, ...old, ...f, id, updated_at: Math.max(now, (old?.updated_at || 0) + 1) };
    // Un padre che fa un giro, troppo profondo o In arrivo il sync lo ignora: qui è un errore, e non si scrive nulla.
    db.inTx(() => {
      db.applyChanges(req.user.id, { projects: [row] });
      if ('parent_id' in f && (db.raw.prepare('SELECT parent_id FROM projects WHERE id = ?').get(id)?.parent_id ?? null) !== f.parent_id) throw bad('parent_id non valido: niente giri, al massimo 5 livelli, e non In arrivo');
    });
    return { project: project(db.liveProjects(req.user.id).find((p) => p.id === id)) };
  }
  r.get('/sections', (req, res) => {
    const sections = db.liveSections(req.user.id);
    const q = req.query;
    const list = sortSections(sections.filter((x) => (!q.project_id || x.project_id === String(q.project_id)) && (q.include_archived === '1' || !x.archived)));
    res.json({ sections: list.map((x) => section(x, req.user.id)) });
  });
  const act = (fn, code = 200) => (req, res) => {
    try { res.status(code).json(fn(req)); } catch (e) { if (!e.status) throw e; res.status(e.status).json({ error: e.message }); }
  };
  // Una richiesta può scrivere più righe (discendenti, antenati, chi dipendeva
  // da un task): o tutte o nessuna, e gli avvisi partono solo a cose fatte.
  const writing = (fn, code) => act((req) => {
    req.assigned = [];
    const out = db.inTx(() => fn(req));
    const by = req.user.display_name || req.user.username;
    for (const n of req.assigned) notify(n.user, 'assign', { title: `${by} ti ha assegnato un task`, body: n.task.title || 'Task', tag: `assign-${n.task.id}`, taskId: n.task.id });
    return out;
  }, code);
  // Il task della richiesta: visibile e, per chi scrive, modificabile.
  const seen = (req) => {
    const t = find(req);
    if (!t) throw bad('Task non trovato', 404);
    return t;
  };
  const editable = (req) => {
    const t = seen(req);
    if (!db.canEditTask(req.user.id, t.id)) throw bad('Sola lettura', 403);
    return t;
  };
  r.get('/sections/:id', act((req) => {
    const x = db.liveSections(req.user.id).find((y) => y.id === req.params.id);
    if (!x) throw bad('Sezione non trovata', 404);
    return { section: section(x, req.user.id) };
  }));
  r.get('/filters', (req, res) => res.json({ filters: db.filtersFor(req.user.id) }));
  r.get('/filters/:id', act((req) => {
    const filter = db.getFilter(req.user.id, req.params.id);
    if (!filter) throw bad('Filtro non trovato', 404);
    return { filter };
  }));
  r.post('/filters', act((req) => ({ filter: db.writeFilter(req.user.id, null, req.body || {}) }), 201));
  r.patch('/filters/:id', act((req) => ({ filter: db.writeFilter(req.user.id, req.params.id, req.body || {}) })));
  r.delete('/filters/:id', act((req) => { db.writeFilter(req.user.id, req.params.id, {}, true); return { ok: true }; }));
  r.post('/projects', act((req) => writeProject(req, null), 201));
  r.patch('/projects/:id', act((req) => writeProject(req, req.params.id)));
  r.post('/sections', act((req) => ({ section: section(db.createSection(req.user.id, req.body || {}), req.user.id) }), 201));
  r.patch('/sections/:id', act((req) => ({ section: section(db.updateSection(req.user.id, req.params.id, req.body || {}), req.user.id) })));
  r.post('/sections/:id/archive', act((req) => ({ section: section(db.archiveSection(req.user.id, req.params.id), req.user.id) })));
  r.post('/sections/:id/unarchive', act((req) => ({ section: section(db.unarchiveSection(req.user.id, req.params.id), req.user.id) })));
  r.delete('/sections/:id', act((req) => { db.deleteSection(req.user.id, req.params.id); return { ok: true }; }));
  r.get('/labels', slot, (req, res) => {
    const n = new Map();
    for (const l of db.liveLabels(req.user.id)) n.set(l.toLowerCase(), n.get(l.toLowerCase()) || l);
    res.json({ labels: [...n.values()].sort() });
  });
  // Filtri: project_id (con i sottoprogetti), status, label, assignee (id o «me»), due_before, updated_since (ms).
  r.get('/tasks', slot, act((req) => {
    const q = req.query;
    let filter = null;
    if (q.filter) {
      const me = req.user.id;
      try {
        filter = Filtri.compile(q.filter, { me, projects: db.liveProjects(me), sections: db.liveSections(me), reminders: db.personalReminders(me) }, true).predicate;
      } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        throw bad(e.message);
      }
    }
    let fam = null;
    if (q.project_id) {
      const projects = db.liveProjects(req.user.id);
      fam = new Set([String(q.project_id)]);
      let grew = true;
      while (grew) { grew = false; for (const p of projects) if (p.parent_id && fam.has(p.parent_id) && !fam.has(p.id)) { fam.add(p.id); grew = true; } }
    }
    const who = q.assignee === 'me' ? req.user.id : Number(q.assignee) || null;
    const list = (v) => { try { return JSON.parse(v || '[]') || []; } catch { return []; } };
    const { tasks, total } = db.liveTasks(req.user.id, (t) => (!fam || fam.has(t.project_id)) && (!q.status || t.status === q.status)
      && (!q.label || list(t.labels).some((l) => l.toLowerCase() === String(q.label).toLowerCase()))
      && (!who || list(t.assignees).includes(who)) && (!q.due_before || (t.due_date && t.due_date <= String(q.due_before)))
      && (!q.section_id || (q.section_id === 'none' ? !t.section_id : t.section_id === String(q.section_id)))
      && (!q.updated_since || t.updated_at > Number(q.updated_since)), 2000, filter);
    return { tasks: tasks.map(task), total };
  }));
  r.get('/tasks/:id', act((req) => ({ task: task(seen(req)) })));
  // Nuovo task: i campi, oppure «text» scritto come nell'app
  // («domani alle 9 chiama Mario #progetto +luca %urgente»).
  r.post('/tasks', writing((req) => {
    const b = req.body || {};
    let f = pick(b), written = [];
    const explicit = explicitFields(f);
    if (typeof b.text === 'string' && b.text.trim()) {
      const projects = db.liveProjects(req.user.id).filter((p) => !p.archived_at), sections = db.liveSections(req.user.id);
      const context = b.project_id ? String(b.project_id) : projects.find((project) => project.inbox_project && project.role === 'owner')?.id;
      const p = Parse.parse(b.text.slice(0, 500), { projects, sections: f.parent_id ? [] : sections,
        project_id: context, peopleForProject: (pid) => projects.find((project) => project.id === pid)?.people || [], me: req.user.id, labels: [],
        due_date: f.due_date, due_time: f.due_time, repeat: f.repeat,
        // I campi scritti a parte prevalgono: «!30m» si conta su quelli.
        decided: { ...('due_date' in f && { due_date: f.due_date }), ...('due_time' in f && { due_time: f.due_time }) } });
      f = { title: p.title || b.text.trim().slice(0, 500), due_date: p.due_date, due_time: p.due_time, deadline: p.deadline, ...(!hasDurationFields(f) ? settleDuration(p) : {}), project_id: p.project_id, priority: p.priority, ...(!('repeat' in f) && { repeat: p.repeat, repeat_from: p.repeat_from, repeat_step: p.repeat_step, repeat_text: p.repeat_text }),
        assignees: p.assignees, labels: p.labels, section_id: p.section_id || null, ...f };
      // Quello che il testo ha scritto prevale sulle regole della sezione.
      if (p.due_date) explicit.push('due_date', 'due_time');
      if (p.tokens.some((t) => t.kind === 'priority')) explicit.push('priority');
      written = p.reminders;
      if ((p.assignees || []).length) explicit.push('assignees');
      if ((p.labels || []).length) explicit.push('labels');
    }
    if (!f.title || !String(f.title).trim()) throw bad('Serve un titolo (title) o un testo (text)');
    const wrong = repeatError(f) || durationError(f);
    if (wrong) throw bad(wrong);
    if (badPosition(b)) throw bad(POSITION_ERROR);
    const id = crypto.randomUUID();
    const branch = f.parent_id ? db.liveBranch(req.user.id, [f.parent_id]) : [];
    const sections = f.section_id ? db.liveSections(req.user.id) : [];
    // Senza progetto ma con una sezione: il task sta nel progetto della sezione.
    if (f.section_id && !f.project_id) f.project_id = sections.find((x) => x.id === String(f.section_id))?.project_id || f.project_id;
    if (badSection(f, null, sections)) throw bad(SECTION_ERROR);
    if (f.parent_id && !branch.some((t) => t.id === String(f.parent_id))) throw bad(NO_PARENT, 404);
    if (f.parent_id && !canNest(id, String(f.parent_id), branch)) throw bad(NEST_ERROR);
    if (f.parent_id && !db.canNestUnder(req.user.id, String(f.parent_id))) throw bad(NEST_DENIED, 403);
    const now = Date.now();
    // Senza position entra per data, ora e priorità secondo la regola d'inserimento (F1).
    const placed = 'position' in b;
    const row = { status: 'todo', ...f, id, ...(placed ? { position: Number(b.position) } : {}), created_at: now, updated_at: now };
    const legacy = ('remind' in b || 'remind_offset' in b) ? oldReminder(b, { remind: defaultRemind(row, now) }) : null;
    if (legacy) explicit.push('remind', 'remind_offset');
    const notices = [];
    const denied = db.createTaskWithReminders(req.user.id, row, { written, explicit, legacy, place: !placed, now, notices });
    req.assigned.push(...notices.slice(0, 20));
    const limit = reminderLimit(denied);
    if (limit) throw bad(limit);
    const t = db.liveTask(req.user.id, id);
    if (!t) throw bad('Task non creato');
    return { task: task(t) };
  }, 201));
  r.patch('/tasks/:id', writing((req) => {
    const cur = editable(req);
    const pid = req.body?.parent_id;
    const tasks = db.liveBranch(req.user.id, [cur.id, pid]);
    const sections = req.body?.section_id ? db.liveSections(req.user.id) : [];
    if (pid && pid !== cur.parent_id && !tasks.some((t) => t.id === String(pid))) throw bad(NO_PARENT, 404);
    if (pid && pid !== cur.parent_id && !canNest(cur.id, String(pid), tasks)) throw bad(NEST_ERROR);
    if (pid && pid !== cur.parent_id && !db.canNestUnder(req.user.id, String(pid))) throw bad(NEST_DENIED, 403);
    const f = pick(req.body);
    const alive = (id) => !!id && tasks.some((t) => t.id === id && !t.deleted); // col padre eliminato è una radice
    if (badSection(f, cur, sections, alive)) throw bad(SECTION_ERROR);
    const wrong = badRepeat(f, cur) || durationError(f);
    if (wrong) throw bad(wrong);
    if (badPosition(req.body)) throw bad(POSITION_ERROR);
    if (hasDurationFields(f)) Object.assign(f, settleDuration(f));
    const placed = !!req.body && 'position' in req.body;
    if (placed) f.position = Number(req.body.position);
    const next = { ...dropPhrase(cur, { ...cur, ...f }), id: cur.id, updated_at: Math.max(Date.now(), cur.updated_at + 1) };
    // Cambia progetto senza indicare la sezione: «Senza sezione»; un sottotask non ne ha; chi esce a radice nello stesso progetto prende quella dell'ex-radice.
    if (!('section_id' in f) && ('project_id' in f && f.project_id !== cur.project_id)) next.section_id = null;
    if (alive(next.parent_id)) next.section_id = null;
    else if (alive(cur.parent_id) && !('section_id' in f) && next.project_id === cur.project_id) {
      let up = cur;
      for (let n = 0; up.parent_id && n < 10; n++) up = tasks.find((x) => x.id === up.parent_id) || { ...up, parent_id: null };
      next.section_id = up.section_id || null;
    }
    if (next.status !== cur.status) next.completed_at = next.status === 'done' ? Date.now() : null;
    // Il progetto dei discendenti lo riallinea il sync (applyChanges).
    Object.assign(next, settleProject(next, cur, tasks.find((t) => t.id === next.parent_id)));
    const reminder = req.body || {};
    const explicit = ('remind' in reminder || 'remind_offset' in reminder) ? ['remind', 'remind_offset'] : [];
    if (explicit.length) Object.assign(next, oldReminder({ remind_offset: cur.remind_offset, ...reminder }, cur));
    // La regola della Sezione tocca solo l'avviso all'ora, come nell'app: non passa dai campi vecchi.
    if (!explicit.length) delete next.remind;
    const after = db.enterSection(req.user.id, next, cur, explicit);
    const rule = !explicit.length && next.remind;
    if (!explicit.length) Object.assign(next, { remind: cur.remind, remind_offset: cur.remind_offset });
    let reminders = null;
    // Un promemoria richiesto vuole un giorno, anche se è uguale a prima.
    if (explicit.length && next.remind !== 'none' && !next.due_date) next.due_date = today();
    // Quelli che spariscono con l'ora tolta non contano come già presenti.
    const mine = db.personalReminders(req.user.id)(cur.id), lost = lostReminders(cur, next, mine);
    const fresh = (r) => ({ ...r, id: crypto.randomUUID(), task_id: cur.id, updated_at: next.updated_at });
    if (rule) {
      const { remove, add } = sectionReminderChanges(mine.filter((r) => !lost.includes(r)), rule);
      // Un telefono con l'orologio avanti può averli scritti «nel futuro»: si tolgono lo stesso.
      reminders = [...remove.map((r) => ({ ...r, deleted: 1, _base: r, updated_at: Math.max(next.updated_at, r.updated_at + 1) })),
        ...add.map(fresh)];
    } else if (explicit.length && lost.length && next.remind !== 'none' && next.remind === cur.remind && next.remind_offset === cur.remind_offset) {
      // Chiesto uguale a prima mentre si toglie l'ora: resta, anche se per il task non è una modifica.
      reminders = [fresh({ type: next.remind, offset_min: next.remind_offset })];
    }
    const denied = write(req, next, cur, !placed, reminders);
    const limit = reminderLimit(denied);
    if (limit) throw bad(limit);
    after();
    // Segnato fatto: con lui tutti i discendenti, come /done (A2 §2). Un
    // ricorrente segnato fatto qui non riparte: si chiude del tutto, figli compresi.
    if (cur.status !== 'done' && next.status === 'done') {
      const kids = descendants(cur.id, tasks);
      for (const c of childrenAfterDone({ ...next, repeat: null }, kids)) { const k = kids.find((x) => x.id === c.id); write(req, { ...k, ...c, updated_at: Math.max(next.updated_at, k.updated_at + 1) }, k); }
    }
    reopenUp(req, next, cur, tasks, next.updated_at);
    return { task: task(find(req)) };
  }));
  r.post('/tasks/:id/done', writing((req) => {
    const cur = editable(req);
    const at = Math.max(Date.now(), cur.updated_at + 1);
    const next = { ...cur, ...nextAfterDone(cur), id: cur.id, updated_at: at };
    // Ricorrenza spuntata: la data cambia e il task si ripiazza con la regola (F1).
    write(req, next, cur, true);
    const tasks = db.liveBranch(req.user.id, [cur.id]);
    const kids = descendants(cur.id, tasks);
    for (const c of childrenAfterDone(cur, kids)) { const k = kids.find((x) => x.id === c.id); if (k) write(req, { ...k, ...c, updated_at: Math.max(at, k.updated_at + 1) }, k); }
    // Un ricorrente già fatto riparte da fare: come una riapertura.
    reopenUp(req, next, cur, tasks, at);
    return { task: task(find(req)) };
  }));
  r.delete('/tasks/:id', writing((req) => {
    const cur = editable(req);
    // Tutto il ramo (A2 §6); chi dipendeva da uno di questi non lo aspetta più.
    // Un discendente in sola lettura (dati fuori regola) non si scrive.
    const tasks = db.liveBranch(req.user.id, [cur.id]);
    const can = (t) => db.canEditTask(req.user.id, t.id);
    const gone = [cur, ...descendants(cur.id, tasks).filter(can)];
    const ids = new Set(gone.map((t) => t.id));
    const at = Math.max(Date.now(), cur.updated_at + 1);
    for (const t of gone) write(req, { ...t, deleted: 1, updated_at: Math.max(at, t.updated_at + 1) }, t);
    for (const d of db.liveWithDeps(req.user.id).filter((t) => !ids.has(t.id) && can(t) && Plan.deps(t).some((x) => ids.has(x)))) {
      write(req, { ...d, deps: Plan.deps(d).filter((x) => !ids.has(x)), updated_at: Math.max(at, d.updated_at + 1) }, d);
    }
    return { ok: true };
  }));
  r.get('/tasks/:id/comments', act((req) => ({ comments: db.listComments(seen(req).id) })));
  r.post('/tasks/:id/comments', act((req) => {
    const t = editable(req);
    try { return { comment: comment(req, t.id, req.body?.body) }; } catch (e) { throw bad(e.message); }
  }, 201));
  return r;
};
