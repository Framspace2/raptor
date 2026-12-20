// API REST per script e automazioni (/api/v1), con la chiave personale:
//   Authorization: Bearer rk_…
// Le chiavi «lettura» fanno solo GET. Ogni scrittura passa dagli stessi
// controlli della sincronizzazione: si vede e si cambia solo quello che
// l'utente vede e può cambiare nell'app.
const express = require('express');
const crypto = require('crypto');
const Parse = require('./public/js/parse.js');
const { nextAfterDone, childrenAfterDone, computeRemindAt, today } = require('./public/js/model.js');

module.exports = function apiV1({ db, requireAuth, notify, baseUrl, comment }) {
  const r = express.Router();
  r.use(requireAuth);

  // Il cestino non si vede; gli archiviati sì, con archived: true.
  const visible = (userId) => {
    const s = db.changesSince(userId, 0);
    const projects = s.projects.filter((p) => !p.deleted && !p.trashed_at);
    const ids = new Set(projects.map((p) => p.id));
    return { tasks: s.tasks.filter((t) => !t.deleted && (!t.project_id || ids.has(t.project_id))), projects };
  };
  const project = (p) => ({ id: p.id, name: p.name, color: p.color, parent_id: p.parent_id || null, description: p.description || '', status: p.status || null,
    target_date: p.target_date || null, archived: !!p.archived_at, role: p.role, owner: p.owner || null, people: p.people || [] });
  const task = (t) => ({ id: t.id, title: t.title, notes: t.notes, status: t.status, project_id: t.project_id, parent_id: t.parent_id, due_date: t.due_date, due_time: t.due_time,
    start_date: t.start_date, deadline: t.deadline, priority: t.priority, labels: t.labels || [], assignees: t.assignees || [], repeat: t.repeat, col: t.col,
    completed_at: t.completed_at, created_at: t.created_at, updated_at: t.updated_at });
  const raw = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(String(id));
  const find = (req) => (db.canAccessTask(req.user.id, req.params.id) ? visible(req.user.id).tasks.find((t) => t.id === req.params.id) : null);

  // Scrive una riga (nuova o con i campi cambiati) con i controlli di sempre.
  // L'ora del promemoria la calcola chi scrive (come l'app): se cambiano data,
  // ora o promemoria si ricalcola, altrimenti il server non avviserebbe mai.
  const REMIND_KEYS = ['due_date', 'due_time', 'remind', 'remind_offset'];
  function write(req, row, cur = null) {
    if (!cur && row.remind && row.remind !== 'none' && !row.due_date) row.due_date = today();
    if (!cur || REMIND_KEYS.some((k) => (row[k] ?? null) !== (cur[k] ?? null))) { row.remind_at = computeRemindAt(row); row.reminded_at = null; }
    const notices = [];
    const ok = db.applyChanges(req.user.id, { tasks: [row] }, [], notices) > 0;
    const by = req.user.display_name || req.user.username;
    for (const n of notices.slice(0, 20)) notify(n.user, 'assign', { title: `${by} ti ha assegnato un task`, body: n.task.title || 'Task', tag: `assign-${n.task.id}`, taskId: n.task.id }, baseUrl(req));
    return ok;
  }
  const FIELDS = ['title', 'notes', 'status', 'project_id', 'parent_id', 'due_date', 'due_time', 'start_date', 'deadline', 'priority', 'labels', 'assignees', 'repeat', 'col'];
  const pick = (b) => Object.fromEntries(FIELDS.filter((k) => b && k in b).map((k) => [k, b[k]]));

  r.get('/me', (req, res) => res.json({ id: req.user.id, username: req.user.username, name: req.user.display_name || req.user.username, scope: req.apiKey?.scope || 'session' }));
  r.get('/projects', (req, res) => res.json({ projects: visible(req.user.id).projects.map(project) }));
  r.get('/labels', (req, res) => {
    const n = new Map();
    for (const t of visible(req.user.id).tasks) for (const l of t.labels || []) n.set(l.toLowerCase(), n.get(l.toLowerCase()) || l);
    res.json({ labels: [...n.values()].sort() });
  });
  // Filtri: project_id (con i sottoprogetti), status, label, assignee (id o «me»), due_before, updated_since (ms).
  r.get('/tasks', (req, res) => {
    const q = req.query;
    const { tasks, projects } = visible(req.user.id);
    let fam = null;
    if (q.project_id) {
      fam = new Set([String(q.project_id)]);
      let grew = true;
      while (grew) { grew = false; for (const p of projects) if (p.parent_id && fam.has(p.parent_id) && !fam.has(p.id)) { fam.add(p.id); grew = true; } }
    }
    const who = q.assignee === 'me' ? req.user.id : Number(q.assignee) || null;
    const out = tasks.filter((t) => (!fam || fam.has(t.project_id)) && (!q.status || t.status === q.status)
      && (!q.label || (t.labels || []).some((l) => l.toLowerCase() === String(q.label).toLowerCase()))
      && (!who || (t.assignees || []).includes(who)) && (!q.due_before || (t.due_date && t.due_date <= String(q.due_before)))
      && (!q.updated_since || t.updated_at > Number(q.updated_since)));
    res.json({ tasks: out.slice(0, 2000).map(task), total: out.length });
  });
  r.get('/tasks/:id', (req, res) => {
    const t = find(req);
    if (!t) return res.status(404).json({ error: 'Task non trovato' });
    res.json({ task: task(t) });
  });
  // Nuovo task: i campi, oppure «text» scritto come nell'app
  // («domani alle 9 chiama Mario #progetto @luca *urgente»).
  r.post('/tasks', (req, res) => {
    const b = req.body || {};
    let f = pick(b);
    if (typeof b.text === 'string' && b.text.trim()) {
      const projects = visible(req.user.id).projects.filter((p) => !p.archived_at);
      const people = [...new Map(projects.flatMap((p) => p.people || []).map((x) => [x.id, x])).values()];
      const p = Parse.parse(b.text.slice(0, 500), { projects, people, me: req.user.id, labels: [] });
      f = { title: p.title || b.text.trim().slice(0, 500), due_date: p.due_date, due_time: p.due_time, project_id: p.project_id, priority: p.priority, repeat: p.repeat,
        assignees: p.assignees, labels: p.labels, remind: p.remind, remind_offset: p.remind_offset, ...f };
    }
    if (!f.title || !String(f.title).trim()) return res.status(400).json({ error: 'Serve un titolo (title) o un testo (text)' });
    const id = crypto.randomUUID();
    const now = Date.now();
    write(req, { status: 'todo', ...f, id, position: now, created_at: now, updated_at: now });
    const t = raw(id);
    if (!t) return res.status(400).json({ error: 'Task non creato' });
    res.status(201).json({ task: task(visible(req.user.id).tasks.find((x) => x.id === id)) });
  });
  r.patch('/tasks/:id', (req, res) => {
    const cur = find(req);
    if (!cur) return res.status(404).json({ error: 'Task non trovato' });
    if (!db.canEditTask(req.user.id, cur.id)) return res.status(403).json({ error: 'Sola lettura' });
    const pid = req.body?.parent_id;
    if (pid && pid !== cur.parent_id && db.taskCycle(cur.id, String(pid))) return res.status(400).json({ error: 'Un task non può stare dentro un suo sottotask' });
    write(req, { ...cur, ...pick(req.body), id: cur.id, updated_at: Math.max(Date.now(), cur.updated_at + 1) }, cur);
    res.json({ task: task(find(req)) });
  });
  r.post('/tasks/:id/done', (req, res) => {
    const cur = find(req);
    if (!cur) return res.status(404).json({ error: 'Task non trovato' });
    if (!db.canEditTask(req.user.id, cur.id)) return res.status(403).json({ error: 'Sola lettura' });
    const at = Math.max(Date.now(), cur.updated_at + 1);
    write(req, { ...cur, ...nextAfterDone(cur), id: cur.id, updated_at: at }, cur);
    const kids = visible(req.user.id).tasks.filter((t) => t.parent_id === cur.id);
    for (const c of childrenAfterDone(cur, kids)) { const k = kids.find((x) => x.id === c.id); if (k) write(req, { ...k, ...c, updated_at: Math.max(at, k.updated_at + 1) }, k); }
    res.json({ task: task(find(req)) });
  });
  r.delete('/tasks/:id', (req, res) => {
    const cur = find(req);
    if (!cur) return res.status(404).json({ error: 'Task non trovato' });
    if (!db.canEditTask(req.user.id, cur.id)) return res.status(403).json({ error: 'Sola lettura' });
    write(req, { ...cur, deleted: 1, updated_at: Math.max(Date.now(), cur.updated_at + 1) }, cur);
    res.json({ ok: true });
  });
  r.get('/tasks/:id/comments', (req, res) => {
    if (!find(req)) return res.status(404).json({ error: 'Task non trovato' });
    res.json({ comments: db.listComments(req.params.id) });
  });
  r.post('/tasks/:id/comments', (req, res) => {
    if (!find(req)) return res.status(404).json({ error: 'Task non trovato' });
    if (!db.canEditTask(req.user.id, req.params.id)) return res.status(403).json({ error: 'Sola lettura' });
    try { res.status(201).json({ comment: comment(req, req.params.id, req.body?.body) }); } catch (e) { res.status(400).json({ error: e.message }); }
  });
  return r;
};
