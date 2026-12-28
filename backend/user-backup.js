// Copia dei propri dati, la parte che sta solo sul server: commenti, allegati,
// storico e modelli. Il file .zip lo fa il dispositivo (public/js/backup.js).
const crypto = require('crypto');
const { EXTERNAL_ID, reminderId } = require('./public/js/model.js');
const Templates = require('./public/js/templates.js');
const { FORMAT } = require('./public/js/backup.js');
const FROM_BACKUP = ' (dal backup)';

module.exports = (db) => {
  const sql = db.raw;
  // Un id della copia che qui è di qualcun altro non si può riusare: se ne fa
  // uno sostitutivo, sempre lo stesso per la stessa persona, così ripetendo il
  // ripristino si ritrova quello già creato. Il successivo si ricava dal
  // precedente. Un evento nato in un calendario esterno tiene il prefisso.
  function next(userId, id) {
    const hash = crypto.createHash('sha256').update(`raptor-backup:${userId}:${id}`).digest();
    if (EXTERNAL_ID.test(id)) return id.slice(0, 3) + hash.toString('base64url').slice(0, 40);
    const h = hash.toString('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
  }
  const TRIES = 8;
  function* substitutes(userId, id) { for (let n = 0; n < TRIES; n++) yield (id = next(userId, id)); }
  const getter = (kind) => { const q = sql.prepare(`SELECT * FROM ${kind} WHERE id = ?`); return (id) => q.get(id); };
  // Il primo sostitutivo mio o libero, saltando quelli in used; null se non ce n'è.
  function firstFree(userId, get, id, used) {
    for (const x of substitutes(userId, id)) {
      if (used.has(x)) continue;
      const cur = get(x);
      if (!cur || cur.user_id === userId) return x;
    }
    return null;
  }
  // Righe del sync con un id già di un altro (vedi applyChanges): quello da
  // usare. Gli id della copia qui non si conoscono: ci pensa il dispositivo, che
  // non ne prende uno che ha già.
  function substitute(userId, taken) {
    const used = new Set(taken.map((x) => x.id));
    return taken.map(({ kind, id, task_id }) => {
      const get = getter(kind);
      const target = kind === 'reminders' ? spot(userId, get, id, task_id, true, used) : null;
      const to = target ? target.row?.id || target.free : firstFree(userId, get, id, used);
      if (to) used.add(to);
      return { kind, id, to };
    });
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
      // Di chi sono i progetti degli altri: serve a riconoscerli al ripristino.
      owners: all(`SELECT p.id AS project_id, u.id, u.username, COALESCE(u.display_name, u.username) AS name
        FROM projects p JOIN users u ON u.id = p.user_id WHERE p.deleted = 0 AND p.user_id != @u AND p.id IN ${db.MINE_OR_SHARED}`),
    };
  }

  const list = (v) => (Array.isArray(v) ? v : []);
  // Commento o allegato della copia: row se è già qui, sul task di
  // destinazione; altrimenti free, l'id con cui scriverlo (null: nessuno libero).
  function spot(userId, get, id, taskId, own = false, used = new Set()) {
    const matches = (r) => r?.task_id === taskId && (!own || r.user_id === userId);
    const cur = get(id);
    if (!used.has(id) && matches(cur)) return { row: cur };
    let free = cur || used.has(id) ? null : id;
    for (const x of substitutes(userId, id)) {
      if (used.has(x)) continue;
      const copy = get(x);
      if (matches(copy)) return { row: copy };
      if (!copy) { free = free || x; break; }
    }
    return { free };
  }

  // Quale id usare per una riga della copia: l'unico posto che lo decide.
  // Nel dubbio un doppione, mai i dati di uno sulla riga di un altro.
  //   was  di chi era nella copia, che è di chi ne ha il progetto: owner è il
  //        suo id qui (undefined: non si sa), theirs se non era dell'autore
  //   pid  per task ed eventi, il progetto dove stava nella copia
  // Una riga di un altro riceve dati solo se la vedo ed è ancora di chi era.
  // Un task o un evento qui è del proprietario del progetto solo se sta ancora
  // nello stesso progetto della copia; altrimenti di chi l'ha creato.
  function placer(userId, projects, link) {
    const rights = new Map(), owners = new Map(), ids = Object.create(null);
    const once = (map, k, fn) => { if (!map.has(k)) map.set(k, fn(k)); return map.get(k); };
    // projectRight e non canAccessProject: un progetto eliminato dal
    // proprietario resta tra le condivisioni, ma non ci si scrive più.
    // Una sezione è del proprietario del progetto, anche se eliminato, non di chi l'ha creata.
    const ownerOf = (kind, cur) => (kind === 'sections' ? projectRow(cur.project_id)?.user_id ?? cur.user_id : cur.user_id);
    const sees = (kind, cur) => ownerOf(kind, cur) === userId || (kind !== 'alarms' && kind !== 'filters' && once(rights, kind === 'projects' ? cur.id : cur.project_id, (p) => db.projectRight(userId, p)) > 0);
    const to = (id) => (id in ids ? ids[id] : id);
    const projectRow = getter('projects');
    function place(kind, get, id, was, pid, used) {
      const cur = get(id);
      // Già ripristinata sotto un altro id, e l'originale non c'è più: resta quella.
      if ((!cur || cur.deleted) && !(link && was.theirs)) {
        const x = firstFree(userId, get, id, used), copy = x && get(x);
        if (copy && !copy.deleted) return x;
      }
      if (!cur) return id;
      const stays = kind !== 'projects' && projects.has(pid) && cur.project_id === to(pid);
      const owner = (stays && once(owners, cur.project_id, db.projectOwner)) || ownerOf(kind, cur);
      if (owner === userId || (owner === was.owner && sees(kind, cur))) return id;
      return firstFree(userId, get, id, used);
    }
    return { ids, to, sees, place };
  }

  // Cosa c'è già, prima di ripristinare. Non scrive nulla, e la risposta non
  // cambia per effetto del ripristino che ha guidato: si può sempre rifare.
  //   format: il formato che questo server sa ricevere
  //   ids: id della copia → id da usare qui, solo quelli diversi; null se non
  //        c'è un posto
  //   absent: righe che qui non ci sono (o sono eliminate), per tipo
  //   people: id delle persone nella copia → id qui (stesso nome utente)
  //   comments, attachments: id di quelli che mancano
  //   edited: id dei commenti che qui sono stati modificati dopo la copia
  //   templates: i modelli che ho già
  // link: un telefono si collega (relink in store.js). In più:
  //   vacant: righe il cui id da usare qui non ha nessuna riga, per tipo
  //   seen: fra gli id cambiati, quelli che qui vedo → il numero di chi li ha
  function check(userId, body) {
    const people = {}, absent = {}, vacant = {}, seen = {};
    // Le persone si riconoscono dal nome utente.
    const names = new Map();
    const personHere = (name) => { if (!names.has(name)) names.set(name, typeof name === 'string' ? db.getUserByUsername(name)?.id : undefined); return names.get(name); };
    const asked = (kind) => list(body[kind]).map((x) => (Array.isArray(x) ? x : [x])).filter(([id]) => db.isId(id));
    const author = { owner: personHere(body.user?.username) };
    // Il numero vale se qui il nome non c'è più. Se dicono due persone diverse, nessuna.
    const ownerHere = (name, uid) => { const u = personHere(name); return !Number.isInteger(uid) || u === uid ? u : u === undefined ? uid : undefined; };
    // Progetti: [id, 1 dell'autore | 0 di altri, nome utente del proprietario, suo numero]. Sezioni, task ed eventi: [id, progetto].
    // Servono a riconoscere la riga, mai a dare un permesso: quello lo dice sees.
    const projects = new Map(asked('projects').map(([id, mine, name, uid]) => [id, mine === 0 ? { theirs: true, owner: ownerHere(name, uid) } : author]));
    const { ids, to, sees, place } = placer(userId, projects, !!body.link);
    for (const kind of ['projects', 'sections', 'tasks', 'events', 'alarms', 'filters']) {
      const rows = kind === 'projects' ? projects : new Map(asked(kind)), used = new Set(rows.keys()), get = getter(kind);
      absent[kind] = []; vacant[kind] = [];
      for (const [id, x] of rows) {
        const was = kind === 'projects' ? x : projects.get(x) || author;
        const at = place(kind, get, id, was, x, used), cur = at && get(at);
        if (at !== id) {
          ids[id] = at;
          used.add(at);
          const there = body.link && get(id);
          if (there && sees(kind, there)) seen[id] = there.user_id;
        }
        if (!cur) vacant[kind].push(id);
        if (!cur || cur.deleted || !sees(kind, cur)) absent[kind].push(id);
      }
    }
    for (const p of list(body.people)) {
      const u = p && db.getUserByUsername(p.username);
      if (u && Number.isInteger(p.id)) people[p.id] = u.id;
    }
    const reminderIds = Object.create(null), getReminder = getter('reminders');
    const usedReminders = new Set();
    for (const [id, tid] of asked('reminders')) {
      if (!db.isId(tid)) continue;
      const task = to(tid);
      if (!task) continue;
      const at = id === reminderId(tid, 0) ? reminderId(task, userId) : id;
      const { row, free } = spot(userId, getReminder, at, task, true, usedReminders);
      reminderIds[id] = row?.id || free || null;
      if (reminderIds[id]) usedReminders.add(reminderIds[id]);
    }
    const taskRow = getter('tasks');
    const lacking = (pairs, get, ok = () => true) => list(pairs).filter((x) => {
      if (!Array.isArray(x) || !db.isId(x[0]) || !db.isId(x[1])) return false;
      const task = to(x[1]), cur = task && taskRow(task);
      // Di un task che non vede non si dice nulla: per chi chiede, manca.
      if (cur && !sees('tasks', cur)) return true;
      const { row } = task ? spot(userId, get, x[0], task) : {};
      return !row || !ok(row);
    }).map((x) => x[0]);
    const comment = getter('comments');
    // Un commento: [id, task, ultima modifica nella copia].
    const edited = list(body.comments).filter((x) => {
      if (!Array.isArray(x) || !db.isId(x[0]) || !db.isId(x[1]) || !(x[2] > 0)) return false;
      const task = to(x[1]), { row } = task ? spot(userId, comment, x[0], task) : {};
      return !!row && row.updated_at > x[2] && db.canAccessTask(userId, task);
    }).map((x) => x[0]);
    return { format: FORMAT, me: userId, ids, reminderIds, people, absent, edited, ...(body.link && { vacant, seen }), comments: lacking(body.comments, getter('comments')), attachments: lacking(body.attachments, db.getAttachment, db.attachmentFilePresent),
      templates: db.listTemplates(userId).filter((t) => t.mine).map((t) => Templates.key(t.data)) };
  }

  const past = (at) => (Number.isFinite(at) && at > 0 ? Math.min(Math.round(at), Date.now()) : Date.now());

  // I commenti tornano con la loro data e senza avvisare nessuno. Il file può
  // averlo modificato chiunque, quindi dice solo il nome da mostrare: tutti
  // portano «(dal backup)», anche i propri. L'autore collegato può essere solo chi
  // ripristina, col nome che ha qui; quelli di altri restano senza.
  const fromBackup = (name) => String(name || '?').replace(/[\p{Cc}\s\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu, ' ').replaceAll(FROM_BACKUP, '').trim().slice(0, 100) + FROM_BACKUP;
  const restoreComments = sql.transaction((userId, rows) => {
    const can = new Map(), get = getter('comments');
    let added = 0, skipped = 0;
    for (const c of list(rows).slice(0, 1000)) {
      const body = String(c?.body ?? '').slice(0, 5000).trim();
      if (!c || !db.isId(c.id) || !db.isId(c.task_id) || !body) { skipped++; continue; }
      if (!can.has(c.task_id)) can.set(c.task_id, db.canEditTask(userId, c.task_id));
      const { free } = can.get(c.task_id) ? spot(userId, get, c.id, c.task_id) : {};
      if (!free) { skipped++; continue; }
      const mine = c.mine === true, author = fromBackup(mine ? db.personOf(userId).name : c.author);
      const at = past(c.created_at);
      sql.prepare('INSERT INTO comments (id, task_id, user_id, author, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(free, c.task_id, mine ? userId : null, author, body, at, Math.max(at, past(c.updated_at)));
      added++;
    }
    return { added, skipped };
  });

  // null: il task non c'è o non lo posso modificare.
  function restoreAttachment(userId, id, taskId, { name, mime, at, data }) {
    if (!db.isId(id) || !db.canEditTask(userId, taskId)) return null;
    const { row: existing, free } = spot(userId, db.getAttachment, id, taskId);
    if (existing) {
      if (db.attachmentFilePresent(existing)) return { added: 0 };
      if (data.length !== existing.size) return { error: 'Il file della copia ha una dimensione diversa dall’allegato sul server' };
      db.writeAttachmentFile(existing.id, data);
      return { added: 1 };
    }
    if (!free) return { error: 'L’identificativo dell’allegato è già in uso su un altro task' };
    db.addAttachment(userId, taskId, { id: free, name, mime, at: past(at), data });
    return { added: 1 };
  }

  return { FORMAT, extras, check, substitute, restoreComments, restoreAttachment };
};
