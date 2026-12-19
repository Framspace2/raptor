// Copia dei propri dati, la parte che sta solo sul server: commenti, allegati,
// storico e modelli. Il file .zip lo fa il dispositivo (public/js/backup.js).
const crypto = require('crypto');
const FROM_BACKUP = ' (dal backup)';

module.exports = (db) => {
  const sql = db.raw;
  // Un id della copia che qui è di qualcun altro non si può riusare: se ne fa
  // uno nuovo, sempre lo stesso per la stessa persona, così ripetendo il
  // ripristino si ritrova quello già creato.
  function derived(userId, id) {
    const h = crypto.createHash('sha256').update(`raptor-backup:${userId}:${id}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  }

  // Tutto quello che l'utente vede, anche nei progetti condivisi. Mai chiavi,
  // segreti, link pubblici o credenziali: qui non si leggono proprio.
  function extras(userId) {
    const visible = `(SELECT id FROM tasks WHERE deleted = 0 AND (user_id = @u OR project_id IN ${db.MINE_OR_SHARED}))`;
    const all = (q) => sql.prepare(q).all({ u: userId });
    return {
      comments: all(`SELECT id, task_id, user_id, author, body, created_at, updated_at FROM comments WHERE task_id IN ${visible} ORDER BY created_at`),
      attachments: all(`SELECT id, task_id, name, mime, size, created_at FROM attachments WHERE task_id IN ${visible} ORDER BY created_at`),
      history: all(`SELECT task_id, who, action, detail, at FROM activity WHERE task_id IN ${visible} ORDER BY at`)
        .map((a) => ({ ...a, detail: a.detail ? JSON.parse(a.detail) : null })),
      templates: db.listTemplates(userId).filter((t) => t.mine).map((t) => t.data),
    };
  }

  const list = (v) => (Array.isArray(v) ? v : []);
  // Commento della copia: già qui, sul task di destinazione?
  function commentPresent(userId, id, taskId) {
    const q = sql.prepare('SELECT task_id FROM comments WHERE id = ?');
    const cur = q.get(id);
    if (cur && cur.task_id === taskId) return true;
    return !!q.get(derived(userId, id));
  }

  function attachmentFor(userId, id, taskId) {
    const original = db.getAttachment(id);
    if (original?.task_id === taskId) return original;
    const copy = db.getAttachment(derived(userId, id));
    return copy?.task_id === taskId ? copy : null;
  }

  // Cosa c'è già, prima di ripristinare. Non scrive nulla.
  //   ids: id della copia → id da usare qui, solo quelli diversi
  //   absent: righe che qui non ci sono (o sono eliminate), per tipo
  //   people: id delle persone nella copia → id qui (stesso nome utente)
  //   comments, attachments: id di quelli che mancano
  //   templates: i modelli che ho già
  function check(userId, body) {
    const ids = {}, people = {}, absent = {};
    for (const kind of ['projects', 'tasks', 'events', 'alarms']) {
      const get = sql.prepare(`SELECT * FROM ${kind} WHERE id = ?`);
      const seen = new Map();
      // projectRight e non canAccessProject: un progetto eliminato dal
      // proprietario resta tra le condivisioni, ma non ci si scrive più.
      const sees = (pid) => { if (!seen.has(pid)) seen.set(pid, db.projectRight(userId, pid) > 0); return seen.get(pid); };
      absent[kind] = [];
      for (const id of list(body[kind])) {
        if (!db.isId(id)) continue;
        // Se la copia con l'id nuovo c'è già vale quella, anche se nel
        // frattempo l'originale è tornato visibile o non esiste più.
        const other = derived(userId, id), copy = get.get(other), cur = copy || get.get(id);
        const ok = cur && (cur.user_id === userId || (kind !== 'alarms' && sees(kind === 'projects' ? cur.id : cur.project_id)));
        if (copy || (cur && !ok)) ids[id] = other;
        if (!ok || cur.deleted) absent[kind].push(id);
      }
    }
    for (const p of list(body.people)) {
      const u = p && db.getUserByUsername(p.username);
      if (u && Number.isInteger(p.id)) people[p.id] = u.id;
    }
    const lacking = (pairs, present) => list(pairs).filter((x) => Array.isArray(x) && db.isId(x[0]) && db.isId(x[1]) && !present(userId, x[0], ids[x[1]] || x[1])).map((x) => x[0]);
    const attachments = lacking(body.attachments, (user, id, task) => {
      const a = attachmentFor(user, id, task);
      return !!a && db.attachmentFilePresent(a);
    });
    return { me: userId, ids, people, absent, comments: lacking(body.comments, commentPresent), attachments,
      templates: db.listTemplates(userId).filter((t) => t.mine).map((t) => JSON.stringify(t.data)) };
  }

  const freeId = (table, userId, id) => (sql.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id) ? derived(userId, id) : id);
  const past = (at) => (Number.isFinite(at) && at > 0 ? Math.min(Math.round(at), Date.now()) : Date.now());

  // I commenti tornano con la loro data e senza avvisare nessuno. Quelli
  // scritti da altri portano il nome ma non sono di quella persona: il file
  // può averlo modificato chiunque, e deve vedersi da dove vengono.
  const restoreComments = sql.transaction((userId, rows) => {
    const can = new Map();
    let added = 0, skipped = 0;
    for (const c of list(rows).slice(0, 1000)) {
      const body = String(c?.body ?? '').slice(0, 5000).trim();
      if (!c || !db.isId(c.id) || !db.isId(c.task_id) || !body) { skipped++; continue; }
      if (!can.has(c.task_id)) can.set(c.task_id, db.canEditTask(userId, c.task_id));
      if (!can.get(c.task_id) || commentPresent(userId, c.id, c.task_id)) { skipped++; continue; }
      const author = c.mine ? db.personOf(userId).name : (String(c.author || '?').slice(0, 100).replace(FROM_BACKUP, '') + FROM_BACKUP);
      const at = past(c.created_at);
      sql.prepare('INSERT INTO comments (id, task_id, user_id, author, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(freeId('comments', userId, c.id), c.task_id, c.mine ? userId : null, author, body, at, Math.max(at, past(c.updated_at)));
      added++;
    }
    return { added, skipped };
  });

  // null: il task non c'è o non lo posso modificare.
  function restoreAttachment(userId, id, taskId, { name, mime, at, data }) {
    if (!db.isId(id) || !db.canEditTask(userId, taskId)) return null;
    const existing = attachmentFor(userId, id, taskId);
    if (existing) {
      if (db.attachmentFilePresent(existing)) return { added: 0 };
      if (data.length !== existing.size) return { error: 'Il file della copia ha una dimensione diversa dall’allegato sul server' };
      db.writeAttachmentFile(existing.id, data);
      return { added: 1 };
    }
    const nextId = freeId('attachments', userId, id);
    if (db.getAttachment(nextId)) return { error: 'L’identificativo dell’allegato è già in uso su un altro task' };
    db.addAttachment(userId, taskId, { id: nextId, name, mime, at: past(at), data });
    return { added: 1 };
  }

  return { extras, check, restoreComments, restoreAttachment };
};
