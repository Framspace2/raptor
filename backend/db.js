// Database di Raptor (better-sqlite3, un solo file).
//
// Task e progetti hanno id generati dal client (UUID): l'app Android li crea
// senza rete e li sincronizza dopo. Ogni riga ha updated_at (ms) e deleted:
// vince la modifica più recente, le cancellazioni restano come "tombstone"
// perché gli altri dispositivi le ricevano.
const Database = require('better-sqlite3');
const crypto = require('crypto');
const zlib = require('zlib');
const path = require('path');
const fs = require('fs');
const Plan = require('./public/js/plan.js');
const Activity = require('./public/js/activity.js');
const Filtri = require('./public/js/filtri.js');
const Parse = require('./public/js/parse.js');
const Templates = require('./public/js/templates.js');
const Model = require('./public/js/model.js');
const Board = require('./public/js/board.js');
const calendarKeys = require('./calsync/chiavi');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'raptor.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
// Le query scritte dentro le funzioni (upsert, fixTask, ...) si preparano una
// volta sola: preparare costa più che eseguire, e un invio ne chiama migliaia.
// Gli statement sono condivisi fra tutte le chiamate con lo stesso SQL: non vanno
// modificati (niente pluck/raw/expand/safeIntegers/bind) e il DB non si chiude e
// riapre. Un ALTER TABLE non li rompe: SQLite li ricompila da solo (test in in-arrivo.test.js).
const prepareOnce = db.prepare.bind(db), stmts = new Map();
db.prepare = (sql) => { let st = stmts.get(sql); if (!st) stmts.set(sql, st = prepareOnce(sql)); return st; };

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT,
  password_hash TEXT,
  source        TEXT NOT NULL DEFAULT 'local',
  is_admin      INTEGER NOT NULL DEFAULT 0,
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  last_login    INTEGER
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS projects (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL DEFAULT '',
  color      TEXT NOT NULL DEFAULT '#2f6f9f',
  position   REAL NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  rev        INTEGER NOT NULL DEFAULT 0,
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS tasks (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id    TEXT,
  title         TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'todo',
  position      REAL NOT NULL DEFAULT 0,
  due_date      TEXT,
  due_time      TEXT,
  repeat        TEXT NOT NULL DEFAULT 'none',
  remind        TEXT NOT NULL DEFAULT 'none',
  remind_offset INTEGER NOT NULL DEFAULT 0,
  remind_at     INTEGER,
  reminded_at   INTEGER,
  completed_at  INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  rev           INTEGER NOT NULL DEFAULT 0,
  deleted       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS tasks_user_rev ON tasks(user_id, rev);
CREATE INDEX IF NOT EXISTS tasks_remind ON tasks(remind_at) WHERE remind_at IS NOT NULL AND reminded_at IS NULL;
CREATE INDEX IF NOT EXISTS projects_user_rev ON projects(user_id, rev);
CREATE TABLE IF NOT EXISTS push_subs (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT NOT NULL UNIQUE,
  p256dh     TEXT NOT NULL,
  auth       TEXT NOT NULL,
  label      TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS devices (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER
);
`);

// Sottotask: un task con parent_id è dentro un altro task (fino a Model.MAX_LEVEL livelli).
// I database creati prima non hanno la colonna: si aggiunge.
if (!db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'parent_id')) {
  db.exec('ALTER TABLE tasks ADD COLUMN parent_id TEXT');
}
// Priorità (0 nessuna, 1 alta, 2 media, 3 bassa) e tempo lavorato col
// Pomodoro (secondi): colonne aggiunte dopo, come parent_id.
// place: luogo del promemoria per luogo (JSON: name, lat, lng, radius, on).
// col: colonna del Kanban dove sta il task; board: le colonne del progetto (JSON).
// start_date: inizio per il Gantt; deps: id dei task da cui dipende (JSON).
// deadline: entro quando va fatto (diverso da due_date, il giorno in cui lo si fa).
// last_done_at: l'ultima volta che è stato segnato fatto (serve per i ricorrenti,
// che restano da fare e passano alla data dopo: il registro li conta come fatti).
for (const [table, col, def] of [['tasks', 'priority', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'time_spent', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'place', 'TEXT'],
  ['tasks', 'col', 'TEXT'], ['projects', 'board', 'TEXT'], ['tasks', 'start_date', 'TEXT'], ['tasks', 'deps', 'TEXT'],
  ['tasks', 'deadline', 'TEXT'], ['tasks', 'last_done_at', 'INTEGER']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
db.exec('CREATE INDEX IF NOT EXISTS tasks_parent ON tasks(user_id, parent_id) WHERE parent_id IS NOT NULL');

// Allegati: il file sta su disco (ATTACH_DIR/<id>), qui i dati.
db.exec(`CREATE TABLE IF NOT EXISTS attachments (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  task_id    TEXT NOT NULL,
  name       TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size       INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attachments_task ON attachments(task_id);`);

// Progetti condivisi: i membri vedono e modificano i task del progetto.
// "gone" dice a un utente che un task o un progetto non è più visibile per
// lui (condivisione tolta, task spostato fuori): il client lo nasconde.
db.exec(`CREATE TABLE IF NOT EXISTS project_members (
  project_id TEXT NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX IF NOT EXISTS members_user ON project_members(user_id);
CREATE TABLE IF NOT EXISTS gone (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind    TEXT NOT NULL,
  id      TEXT NOT NULL,
  rev     INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, id)
);
CREATE INDEX IF NOT EXISTS gone_user_rev ON gone(user_id, rev);`);

// Eventi del calendario e sveglie: dell'utente, non condivisi. Stessa
// sincronizzazione dei task (id dal client, updated_at, rev, tombstone).
db.exec(`CREATE TABLE IF NOT EXISTS events (
  id            TEXT PRIMARY KEY,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title         TEXT NOT NULL DEFAULT '',
  notes         TEXT NOT NULL DEFAULT '',
  location      TEXT NOT NULL DEFAULT '',
  start_date    TEXT NOT NULL,
  start_time    TEXT,
  end_date      TEXT,
  end_time      TEXT,
  repeat        TEXT NOT NULL DEFAULT 'none',
  color         TEXT,
  remind        TEXT NOT NULL DEFAULT 'none',
  remind_offset INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  rev           INTEGER NOT NULL DEFAULT 0,
  deleted       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_user_rev ON events(user_id, rev);
CREATE TABLE IF NOT EXISTS alarms (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT NOT NULL DEFAULT '',
  time       TEXT NOT NULL,
  days       TEXT NOT NULL DEFAULT '',
  date       TEXT,
  skip       TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1,
  snooze     INTEGER NOT NULL DEFAULT 10,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  rev        INTEGER NOT NULL DEFAULT 0,
  deleted    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS alarms_user_rev ON alarms(user_id, rev);`);
// events.skip: giorni saltati di una serie, «2026-12-10,2026-12-17».
if (!db.prepare('PRAGMA table_info(events)').all().some((c) => c.name === 'skip')) db.exec('ALTER TABLE events ADD COLUMN skip TEXT');

// Registro delle attività (tutto, per utente; diverso dallo storico «activity»
// dei task nei progetti condivisi): una riga per ogni creazione, modifica, completamento
// o eliminazione. user_id è chi l'ha fatta, owner_id di chi è la riga (in un
// progetto condiviso il proprietario vede anche le modifiche dei membri).
db.exec(`CREATE TABLE IF NOT EXISTS activity_log (
  id       INTEGER PRIMARY KEY,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  owner_id INTEGER,
  at       INTEGER NOT NULL,
  kind     TEXT NOT NULL,
  item_id  TEXT NOT NULL,
  title    TEXT NOT NULL DEFAULT '',
  action   TEXT NOT NULL,
  changes  TEXT,
  source   TEXT
);
CREATE INDEX IF NOT EXISTS activity_log_user_at ON activity_log(user_id, at);
CREATE INDEX IF NOT EXISTS activity_log_owner_at ON activity_log(owner_id, at);
CREATE INDEX IF NOT EXISTS activity_log_item ON activity_log(item_id);
CREATE INDEX IF NOT EXISTS activity_log_at ON activity_log(at);`);
// ── Più utenti, come Vikunja ─────────────────────────────────
// Ogni condivisione ha un permesso: read (solo lettura), write (lettura e
// scrittura), admin (in più gestisce la condivisione, rinomina il progetto).
// Un progetto si condivide con una persona o con un team: valgono i membri
// di oggi e quelli che entreranno. Vale il permesso più alto.
// tasks.assignees: id degli utenti a cui il task è assegnato (JSON).
// tasks.labels: etichette (JSON, nomi): chi vede il task le vede e le usa.
// events.project_id: un evento in un progetto condiviso lo vedono tutti.
// users.email: indirizzo verificato per le notifiche via mail (email_pending
// finché non si apre il link di conferma); notify: cosa mandare per mail;
// cal_shared: il link .ics e i calendari esterni mostrano anche i task
// assegnati a me e gli eventi dei progetti condivisi.
// projects.parent_id: sottoprogetto (come Vikunja eredita chi vede la madre).
for (const [table, col, def] of [['project_members', 'role', "TEXT NOT NULL DEFAULT 'write'"], ['tasks', 'assignees', 'TEXT'], ['events', 'project_id', 'TEXT'], ['projects', 'parent_id', 'TEXT'],
  ['users', 'email', 'TEXT'], ['users', 'email_pending', 'TEXT'], ['users', 'email_token', 'TEXT'], ['users', 'email_token_exp', 'INTEGER'], ['users', 'digest_day', 'TEXT'],
  ['users', 'notify', 'TEXT'], ['users', 'cal_shared', 'INTEGER NOT NULL DEFAULT 0'], ['tasks', 'labels', 'TEXT']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
db.exec(`CREATE TABLE IF NOT EXISTS teams (
  id          INTEGER PRIMARY KEY,
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS team_members (
  team_id  INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  is_admin INTEGER NOT NULL DEFAULT 0,
  added_at INTEGER NOT NULL,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX IF NOT EXISTS team_members_user ON team_members(user_id);
CREATE TABLE IF NOT EXISTS project_teams (
  project_id TEXT NOT NULL,
  team_id    INTEGER NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  role       TEXT NOT NULL DEFAULT 'read',
  added_at   INTEGER NOT NULL,
  PRIMARY KEY (project_id, team_id)
);
CREATE INDEX IF NOT EXISTS project_teams_team ON project_teams(team_id);
CREATE TABLE IF NOT EXISTS comments (
  id         TEXT PRIMARY KEY,
  task_id    TEXT NOT NULL,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  author     TEXT NOT NULL,
  body       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS comments_task ON comments(task_id, created_at);
CREATE TABLE IF NOT EXISTS activity (
  id         INTEGER PRIMARY KEY,
  task_id    TEXT NOT NULL,
  project_id TEXT,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  who        TEXT NOT NULL,
  action     TEXT NOT NULL,
  detail     TEXT,
  at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_task ON activity(task_id, at);
CREATE TABLE IF NOT EXISTS link_shares (
  id            TEXT PRIMARY KEY,
  token_hash    TEXT NOT NULL UNIQUE,
  project_id    TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'read',
  name          TEXT NOT NULL DEFAULT '',
  password_hash TEXT,
  created_by    INTEGER REFERENCES users(id) ON DELETE CASCADE,
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER
);
CREATE INDEX IF NOT EXISTS link_shares_project ON link_shares(project_id);
CREATE TABLE IF NOT EXISTS invites (
  token_hash TEXT PRIMARY KEY,
  email      TEXT,
  is_admin   INTEGER NOT NULL DEFAULT 0,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_by    INTEGER REFERENCES users(id) ON DELETE SET NULL
);
-- Chiavi API personali: come i dispositivi, ma con permesso (read/write),
-- scadenza e solo per /api/v1. Il token si vede una volta sola.
CREATE TABLE IF NOT EXISTS api_keys (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  scope      TEXT NOT NULL DEFAULT 'read',
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  last_used  INTEGER
);
-- Webhook di un progetto: chi lo gestisce (admin) sceglie l'indirizzo e gli
-- eventi; ogni chiamata è firmata con il segreto (HMAC-SHA256).
CREATE TABLE IF NOT EXISTS webhooks (
  id          INTEGER PRIMARY KEY,
  project_id  TEXT NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url         TEXT NOT NULL,
  secret      TEXT NOT NULL,
  events      TEXT NOT NULL,
  active      INTEGER NOT NULL DEFAULT 1,
  failures    INTEGER NOT NULL DEFAULT 0,
  last_status TEXT,
  last_at     INTEGER,
  created_at  INTEGER NOT NULL
);
-- Modelli di progetto salvati: per sé, o visibili a tutti (shared).
CREATE TABLE IF NOT EXISTS templates (
  id         INTEGER PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL,
  data       TEXT NOT NULL,
  shared     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);`);

// Da qui a MIGRATIONS: elenchi chiusi, di quando lo schema non passava tutto
// dalle migrazioni. Non si aggiunge più niente: colonne e tabelle nuove vanno
// in MIGRATIONS, che gira dopo e trova quindi tutto lo schema (#181).
// Gestione dei progetti: descrizione, stato (plan, run, pause, done) e data
// obiettivo come Linear; archiviato (nascosto, si ripristina) e nel cestino
// (si svuota da solo dopo 30 giorni). users.project_prefs: preferiti, vista
// iniziale, sottoprogetti chiusi o esclusi; sono di ogni persona, anche nei
// progetti condivisi. Colonne aggiunte «se mancano».
for (const [table, col, def] of [['projects', 'description', 'TEXT'], ['projects', 'status', 'TEXT'], ['projects', 'target_date', 'TEXT'],
  ['projects', 'archived_at', 'INTEGER'], ['projects', 'trashed_at', 'INTEGER'], ['users', 'project_prefs', 'TEXT']]) {
  if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
}
// Calendari esterni (calsync/engine.js).
db.exec(`CREATE TABLE IF NOT EXISTS cal_links (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  account     TEXT,
  secret      TEXT,
  state       TEXT,
  raptor_rev  INTEGER NOT NULL DEFAULT 0,
  last_sync   INTEGER,
  last_error  TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);
CREATE TABLE IF NOT EXISTS cal_map (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL,
  event_id       TEXT NOT NULL,
  remote_id      TEXT NOT NULL,
  origin         TEXT NOT NULL,
  etag           TEXT,
  raptor_updated INTEGER,
  snapshot       TEXT,
  series         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, provider, event_id)
);
CREATE INDEX IF NOT EXISTS cal_map_remote ON cal_map(user_id, provider, remote_id);
CREATE INDEX IF NOT EXISTS cal_map_event ON cal_map(user_id, event_id);`);
// Statistiche di utilizzo e messaggi del server (usage.js).
db.exec(`
CREATE TABLE IF NOT EXISTS usage_daily (
  day     TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  client  TEXT NOT NULL,
  route   TEXT NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,
  e4      INTEGER NOT NULL DEFAULT 0,
  e5      INTEGER NOT NULL DEFAULT 0,
  ms      REAL NOT NULL DEFAULT 0,
  ms_max  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, client, route)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS usage_latency (
  day    TEXT NOT NULL,
  route  TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  n      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, route, bucket)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS usage_samples (
  at        INTEGER PRIMARY KEY,
  rss_mb    REAL, heap_mb REAL, cpu_pct REAL,
  loop_p99  REAL, loop_max REAL,
  req_min   REAL, users    INTEGER,
  db_mb     REAL, wal_mb   REAL
);
CREATE TABLE IF NOT EXISTS server_log (
  id      INTEGER PRIMARY KEY,
  at      INTEGER NOT NULL,
  level   TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS server_log_at ON server_log(at);`);

// ── Versione dello schema ────────────────────────────────────
// Le modifiche nuove allo schema vanno qui, una per versione, in fondo alla
// lista: ognuna parte una volta sola (PRAGMA user_version dice a che punto è
// il file). Quelle da fare girano in una transazione sola: un errore annulla
// tutto e il DB resta allo schema di partenza (ADR 0011).
// Le colonne aggiunte sopra con «se manca» restano come sono.
const MIGRATIONS = [
  // 1: indici per il sync e i permessi. Il sync chiede «righe con rev > N,
  // mie o dei progetti che vedo»: con questi SQLite cerca per progetto invece
  // di leggere tutta la tabella (100.000 task: da 4 ms a 0,3 ms a richiesta).
  `CREATE INDEX IF NOT EXISTS tasks_project_rev ON tasks(project_id, rev) WHERE project_id IS NOT NULL;
   CREATE INDEX IF NOT EXISTS events_project_rev ON events(project_id, rev) WHERE project_id IS NOT NULL;
   DROP INDEX IF EXISTS events_project;
   CREATE INDEX IF NOT EXISTS projects_parent ON projects(parent_id) WHERE parent_id IS NOT NULL;`,
  // 2: dati anagrafici. Nome e cognome a parte dal nome visualizzato, che
  // resta quello mostrato nell'app (se vuoto: «Nome Cognome», poi lo username).
  `ALTER TABLE users ADD COLUMN first_name TEXT;
   ALTER TABLE users ADD COLUMN last_name TEXT;`,
  // 3: sottotask fino a 4 livelli (A2, #68; ADR 0001). Prima il server
  // accettava alberi di ogni profondità: i giri si spezzano (perde il padre
  // chi chiude il giro) e le catene oltre L4 si appiattiscono sotto
  // l'antenato L3, senza eliminare task. Come nell'app, un task cancellato
  // non conta e i suoi figli sono radici. Le righe corrette prendono un rev
  // nuovo, così i dispositivi le ricevono. L'indice serve alla visita degli
  // alberi nel sync. La logica è copiata qui e non presa da model.js: una
  // voce già eseguita non deve cambiare se cambiano le regole vive.
  (db) => {
    db.exec('CREATE INDEX IF NOT EXISTS tasks_parent_id ON tasks(parent_id) WHERE parent_id IS NOT NULL');
    const rows = db.prepare('SELECT id, parent_id, deleted FROM tasks').all();
    const byId = new Map(rows.map((r) => [r.id, r]));
    const fixes = new Map();
    const set = (r, p) => { r.parent_id = p; fixes.set(r.id, p); };
    const state = new Map();
    for (const r of rows) {
      const path = [];
      let cur = r;
      while (cur && !state.has(cur.id)) { state.set(cur.id, 1); path.push(cur); cur = byId.get(cur.parent_id); }
      if (cur && state.get(cur.id) === 1) set(path[path.length - 1], null);
      for (const n of path) state.set(n.id, 2);
    }
    const kids = new Map();
    for (const r of rows) if (r.parent_id && !r.deleted) { if (!kids.has(r.parent_id)) kids.set(r.parent_id, []); kids.get(r.parent_id).push(r); }
    for (const root of rows.filter((r) => !r.deleted && !(byId.get(r.parent_id) && !byId.get(r.parent_id).deleted))) {
      const stack = [[root, 0, null]];
      while (stack.length) {
        const [t, d, l3] = stack.pop();
        if (d > 4 && t.parent_id !== l3) set(t, l3);
        for (const c of kids.get(t.id) || []) stack.push([c, d + 1, d === 3 ? t.id : l3]);
      }
    }
    let rev = Math.max(Date.now(), ...['tasks', 'projects', 'events', 'alarms'].map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r));
    const up = db.prepare('UPDATE tasks SET parent_id = ?, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?');
    for (const [id, p] of fixes) up.run(p, Date.now(), ++rev, id);
    if (fixes.size) console.log(`[db] sottotask riparati: ${fixes.size}`);
  },
  // 4: stato «compresso» dei sottotask in lista, per utente (A3, #118; ADR
  // 0001). Una riga con collapsed = 0 resta: serve perché «riapri» arrivi
  // agli altri dispositivi. Vince l'ultima scrittura per updated_at.
  `CREATE TABLE IF NOT EXISTS task_collapsed (
     user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     task_id    TEXT NOT NULL,
     collapsed  INTEGER NOT NULL DEFAULT 1,
     updated_at INTEGER NOT NULL,
     rev        INTEGER NOT NULL,
     PRIMARY KEY (user_id, task_id)
   );
   CREATE INDEX IF NOT EXISTS task_collapsed_user_rev ON task_collapsed(user_id, rev);`,
  // 5: «In arrivo» come progetto vero (E1, #81; spec #120). Uno per utente
  // (projects.inbox_project, garantito dall'indice), grigio, con id casuale:
  // i task senza progetto, anche eliminati, ci passano con rev nuovo perché
  // i dispositivi lo ricevano. Gli eventi restano senza progetto e un
  // progetto ordinario chiamato «Inbox» non si tocca. La logica è copiata qui
  // e non presa da model.js, come per la voce 3.
  (db) => {
    if (!db.prepare('PRAGMA table_info(projects)').all().some((c) => c.name === 'inbox_project')) db.exec('ALTER TABLE projects ADD COLUMN inbox_project INTEGER NOT NULL DEFAULT 0');
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS projects_inbox ON projects(user_id) WHERE inbox_project = 1');
    let rev = Math.max(Date.now(), ...['tasks', 'projects', 'events', 'alarms'].map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r));
    const mk = db.prepare("INSERT INTO projects (id, user_id, name, color, position, updated_at, rev, inbox_project) VALUES (?, ?, 'In arrivo', '#808080', 0, ?, ?, 1)");
    const mv = db.prepare('UPDATE tasks SET project_id = ?, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE user_id = ? AND project_id IS NULL');
    let moved = 0;
    for (const { id } of db.prepare('SELECT id FROM users WHERE id NOT IN (SELECT user_id FROM projects WHERE inbox_project = 1)').all()) {
      const pid = crypto.randomUUID();
      mk.run(pid, id, Date.now(), ++rev);
      moved += mv.run(pid, Date.now(), ++rev, id).changes;
    }
    if (moved) console.log(`[db] task spostati in In arrivo: ${moved}`);
  },
  // 6: sezioni (B2 #70, B3 #71; spec #125; ADR 0003). Le colonne del Kanban
  // (projects.board) e la colonna dei task (tasks.col) diventano sections e
  // tasks.section_id, solo sulle radici; board e col restano nello schema e non
  // si usano più. Un board assente o uguale a quello di serie non crea
  // sezioni (task «Senza sezione»). Un board personalizzato crea una sezione
  // per colonna, nello stesso ordine, con rules.status = stato della colonna;
  // ogni radice va nella sezione di legacyColOf: la sua colonna, o la prima con
  // lo stesso stato se la colonna non c'è più. I task toccati prendono rev
  // nuovo. Idempotente: chi ha già sezioni non si ripete. La logica è copiata
  // qui e non presa da model.js o board.js, come per la voce 3.
  // Un telefono può aver già convertito le stesse colonne: l'id della sezione si
  // ricava da progetto e colonna (colSectionIds in model.js), così è la stessa. La
  // conversione non è una modifica di qualcuno: updated_at 1 per le sezioni e appena
  // un passo avanti per i task, o vincerebbe su quello che il telefono ha cambiato.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS sections (
      id          TEXT PRIMARY KEY,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id  TEXT NOT NULL,
      name        TEXT NOT NULL DEFAULT '',
      position    REAL NOT NULL DEFAULT 0,
      archived    INTEGER NOT NULL DEFAULT 0,
      archived_at INTEGER,
      config      TEXT NOT NULL DEFAULT '{}',
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL,
      deleted     INTEGER NOT NULL DEFAULT 0,
      rev         INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS sections_user_rev ON sections(user_id, rev);
    CREATE INDEX IF NOT EXISTS sections_project ON sections(project_id, position);`);
    if (!db.prepare('PRAGMA table_info(tasks)').all().some((c) => c.name === 'section_id')) db.exec('ALTER TABLE tasks ADD COLUMN section_id TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS tasks_section ON tasks(section_id) WHERE section_id IS NOT NULL');
    const COLS = ['todo', 'doing', 'done'], NAMES = { todo: 'Da fare', doing: 'In corso', done: 'Fatto' };
    const parse = (v) => { try { const b = JSON.parse(v); return b && Array.isArray(b.cols) && b.cols.length ? b.cols.filter((c) => c && typeof c === 'object') : null; } catch { return null; } };
    const isDefault = (cols) => !cols || (cols.length === 3 && cols.every((c, i) => c.id === COLS[i] && c.name === NAMES[COLS[i]] && c.status === COLS[i] && !(c.limit > 0) && !c.pull && !(c.rules && Object.keys(c.rules).length)));
    const colOf = (t, list) => {
      const c = t.col && list.find((x) => x.id === t.col);
      if (c && c.status === t.status) return c;
      return list.find((x) => x.id === t.status && x.status === t.status) || list.find((x) => x.status === t.status) ||
        (t.status !== 'done' ? list.find((x) => x.status !== 'done') : null) || null;
    };
    let rev = Math.max(Date.now(), ...['tasks', 'projects', 'events', 'alarms', 'sections'].map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r));
    const hasSections = db.prepare('SELECT 1 FROM sections WHERE project_id = ? LIMIT 1');
    const mk = db.prepare('INSERT INTO sections (id, user_id, project_id, name, position, config, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
    const roots = db.prepare('SELECT id, status, col FROM tasks t WHERE project_id = ? AND NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = t.parent_id AND p.deleted = 0)');
    const mv = db.prepare('UPDATE tasks SET section_id = ?, updated_at = updated_at + 1, rev = ? WHERE id = ?');
    const taken = db.prepare('SELECT 1 FROM sections WHERE id = ?');
    const pre = (pid) => (pid.length <= 47 ? pid : pid.slice(0, 38) + '-' + zlib.crc32(pid).toString(16).padStart(8, '0')) + '_';
    const num = (v, a, b) => Math.max(a, Math.min(b, Math.round(Number(v)) || 0));
    let nSec = 0, nTask = 0;
    for (const p of db.prepare('SELECT id, user_id, board FROM projects WHERE deleted = 0 AND board IS NOT NULL').all()) {
      const cols = parse(p.board);
      if (isDefault(cols) || hasSections.get(p.id)) continue;
      const now = Date.now(), ids = [];
      cols.slice(0, 20).forEach((c, i) => {
        const own = typeof c.id === 'string' && /^[a-z0-9]{1,16}$/i.test(c.id) ? pre(p.id) + c.id : null;
        const id = own && !taken.get(own) ? own : crypto.randomUUID();
        const status = COLS.includes(c.status) ? c.status : 'todo';
        const rules = c.rules && typeof c.rules === 'object' && !Array.isArray(c.rules) ? { ...c.rules, status } : { status };
        const config = { limit: num(c.limit, 0, 99), pull: c.pull === 'late' || c.pull === 'today' ? c.pull : '', rules };
        mk.run(id, p.user_id, p.id, String(c.name ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || 'Sezione', i + 1, JSON.stringify(config), now, 1, ++rev);
        ids.push(id);
        nSec++;
      });
      const list = cols.slice(0, 20).map((c) => ({ ...c, status: COLS.includes(c.status) ? c.status : 'todo' }));
      for (const t of roots.all(p.id)) {
        const c = colOf(t, list);
        if (c) { mv.run(ids[list.indexOf(c)], ++rev, t.id); nTask++; }
      }
    }
    if (nSec) console.log(`[db] sezioni create dalle colonne: ${nSec}, task spostati: ${nTask}`);
  },
  // 7: stato «compresso» delle sezioni in lista, per utente (B4 #72; spec #125;
  // ADR 0001): stesso meccanismo di task_collapsed. Una riga con collapsed = 0
  // resta, perché «riapri» arrivi agli altri dispositivi.
  `CREATE TABLE IF NOT EXISTS section_collapsed (
     user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     section_id TEXT NOT NULL,
     collapsed  INTEGER NOT NULL DEFAULT 1,
     updated_at INTEGER NOT NULL,
     rev        INTEGER NOT NULL,
     PRIMARY KEY (user_id, section_id)
   );
   CREATE INDEX IF NOT EXISTS section_collapsed_user_rev ON section_collapsed(user_id, rev);`,
  // 8: ordine manuale (F1, #83; spec #131). L'ordine del progetto resta
  // tasks.position, che non si tocca: finora valeva l'ora di creazione e resta
  // l'ordine di partenza (l'ordine visibile, automatico, non cambia). Due
  // tabelle per utente, con lo stesso meccanismo di task_collapsed: task_order
  // è l'ordine personale di Oggi e Prossimi (scope 'today' o 'upcoming'; day è
  // la data del task quando è stato piazzato: se la data cambia la posizione
  // non vale più), view_sort la scelta Automatico/Manuale di ogni vista.
  // Nessun dato esistente cambia.
  `CREATE TABLE IF NOT EXISTS task_order (
     user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     scope      TEXT NOT NULL,
     task_id    TEXT NOT NULL,
     position   REAL NOT NULL,
     day        TEXT,
     updated_at INTEGER NOT NULL,
     rev        INTEGER NOT NULL,
     PRIMARY KEY (user_id, scope, task_id)
   );
   CREATE INDEX IF NOT EXISTS task_order_user_rev ON task_order(user_id, rev);
   CREATE TABLE IF NOT EXISTS view_sort (
     user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     view_key   TEXT NOT NULL,
     mode       TEXT NOT NULL,
     updated_at INTEGER NOT NULL,
     rev        INTEGER NOT NULL,
     PRIMARY KEY (user_id, view_key)
   );
   CREATE INDEX IF NOT EXISTS view_sort_user_rev ON view_sort(user_id, rev);`,
  // 9: ricorrenze come RRULE (C2 #74, C4 #108, C6 #110; spec #137; ADR 0006).
  // Accanto a repeat: repeat_from (dal completamento, solo task), repeat_step
  // (passo dei giorni feriali) e repeat_text (la frase scritta). I valori di
  // prima si convertono tutti, anche nelle righe eliminate, con la regola
  // condivisa (Model.upgradeRepeat). Cambia solo rev, così i dispositivi le
  // ricevono; updated_at resta, perché nessuno le ha modificate.
  (db) => {
    const add = (table, col, type) => { if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${type}`); };
    add('tasks', 'repeat_from', 'TEXT');
    for (const table of ['tasks', 'events']) { add(table, 'repeat_step', 'INTEGER'); add(table, 'repeat_text', 'TEXT'); }
    let rev = Math.max(Date.now(), ...['tasks', 'projects', 'events', 'alarms', 'sections', 'task_collapsed', 'section_collapsed', 'task_order', 'view_sort']
      .map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r));
    let n = 0;
    for (const [table, col] of [['tasks', 'due_date'], ['events', 'start_date']]) {
      const set = db.prepare(`UPDATE ${table} SET repeat = ?, rev = ? WHERE id = ?`);
      for (const r of db.prepare(`SELECT id, repeat, ${col} AS date FROM ${table} WHERE repeat <> 'none'`).all()) {
        // Un task segue la sua data, come prima; la serie di un evento sta sul giorno d'inizio.
        const rule = Model.settleRepeat({ repeat: r.repeat }, table === 'events' ? r.date : null).repeat;
        if (rule !== r.repeat) { set.run(rule, ++rev, r.id); n++; }
      }
    }
    // Calendari collegati: anche l'ultima versione inviata, o ogni serie sembrerebbe modificata.
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'cal_map'").get()) {
      const set = db.prepare('UPDATE cal_map SET snapshot = ? WHERE rowid = ?');
      for (const m of db.prepare('SELECT rowid AS id, snapshot FROM cal_map WHERE snapshot IS NOT NULL').all()) {
        let s; try { s = JSON.parse(m.snapshot); } catch { continue; }
        if (s && Model.isLegacyRepeat(s.repeat)) set.run(JSON.stringify({ ...s, repeat: Model.upgradeRepeat(s.repeat, s.start_date || null) }), m.id);
      }
    }
    if (n) console.log(`[db] ricorrenze convertite: ${n}`);
  },
  // 10: durata stimata del task (D3 #77), indipendente dalla pianificazione.
  (db) => {
    const cols = new Set(db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name));
    if (!cols.has('duration')) db.exec('ALTER TABLE tasks ADD COLUMN duration INTEGER');
    if (!cols.has('duration_unit')) db.exec(`ALTER TABLE tasks ADD COLUMN duration_unit TEXT CHECK (
      (duration IS NULL AND duration_unit IS NULL) OR
      (duration IS NOT NULL AND duration_unit IS NOT NULL AND
       typeof(duration) = 'integer' AND duration BETWEEN 1 AND 9007199254740991 AND duration_unit IN ('minute', 'day'))
    )`);
  },
  // 11: filtri personali e attribuzione dei task (G2).
  (db) => {
    const cols = new Set(db.prepare('PRAGMA table_info(tasks)').all().map((c) => c.name));
    if (!cols.has('created_by')) {
      db.exec('ALTER TABLE tasks ADD COLUMN created_by INTEGER; UPDATE tasks SET created_by = user_id');
    }
    if (!cols.has('assigned_by')) db.exec('ALTER TABLE tasks ADD COLUMN assigned_by INTEGER');
    db.exec(`CREATE TABLE IF NOT EXISTS filters (
      id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, query TEXT NOT NULL, color TEXT NOT NULL, description TEXT NOT NULL,
      favorite INTEGER NOT NULL DEFAULT 0, position REAL NOT NULL, updated_at INTEGER NOT NULL,
      deleted INTEGER NOT NULL DEFAULT 0, rev INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS filters_user_rev ON filters(user_id, rev);`);
  },
  // 12: identità del provider SSO (#163; ADR 0015): emittente e sub, che non
  // cambiano se si cambia nome. Gli account di prima restano vuoti e si
  // collegano al primo accesso.
  (db) => {
    const cols = new Set(db.prepare('PRAGMA table_info(users)').all().map((c) => c.name));
    for (const c of ['oidc_iss', 'oidc_sub']) if (!cols.has(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} TEXT`);
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_oidc ON users(oidc_iss, oidc_sub) WHERE oidc_sub IS NOT NULL');
  },
  // 13: vista del progetto (#106), comune a chi lo vede. Vale quella in cui
  // lo vedeva il proprietario (users.project_prefs.views): il modulo di prima la
  // scriveva a ogni salvataggio, quindi non è sempre una scelta. Se non c'è,
  // Kanban per i progetti le cui sezioni erano colonne: board personalizzato
  // (voce 6) o sezioni con l'id ricavato dalla colonna (columnsOf). Un board di
  // serie o sezioni nate in Elenco non bastano. Gli altri restano vuoti (Elenco).
  // Cambia solo rev, così i dispositivi la ricevono. La logica è copiata qui,
  // come per la voce 3.
  (db) => {
    if (!db.prepare('PRAGMA table_info(projects)').all().some((c) => c.name === 'view')) db.exec('ALTER TABLE projects ADD COLUMN view TEXT');
    const parse = (v) => { try { return JSON.parse(v); } catch { return null; } };
    const VIEWS = ['list', 'kanban', 'gantt', 'calendar'], COLS = [['todo', 'Da fare'], ['doing', 'In corso'], ['done', 'Fatto']];
    const chosen = new Map(db.prepare('SELECT id, project_prefs FROM users WHERE project_prefs IS NOT NULL').all().map((u) => [u.id, parse(u.project_prefs)?.views || {}]));
    const custom = (board) => {
      const cols = parse(board)?.cols;
      return Array.isArray(cols) && cols.length > 0 && !(cols.length === 3 && cols.every((c, i) => c && c.id === COLS[i][0] && c.name === COLS[i][1] && c.status === COLS[i][0]
        && !(c.limit > 0) && !c.pull && !(c.rules && Object.keys(c.rules).length)));
    };
    const sections = db.prepare('SELECT id FROM sections WHERE project_id = ? AND deleted = 0');
    let rev = Math.max(Date.now(), ...['tasks', 'projects', 'events', 'alarms', 'sections', 'filters', 'task_collapsed', 'section_collapsed', 'task_order', 'view_sort']
      .map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r));
    const set = db.prepare('UPDATE projects SET view = ?, rev = ? WHERE id = ?');
    for (const p of db.prepare('SELECT id, user_id, board FROM projects WHERE deleted = 0 AND view IS NULL').all()) {
      const own = chosen.get(p.user_id)?.[p.id], secs = sections.all(p.id);
      const view = VIEWS.includes(own) ? own : secs.length && (custom(p.board) || secs.some((x) => x.id.startsWith(Model.colPrefix(p.id)))) ? 'kanban' : null;
      if (view) set.run(view, ++rev, p.id);
    }
  },
  // 14: promemoria personali (#251, #263; ADR 0019). Il promemoria di ogni task
  // diventa una riga per ogni persona che oggi avvisa e che vede ancora il task:
  // quelle del server (user_id e assegnati) più quelle dell'app (l'autore; se non è
  // più nel progetto, chi ne ha la proprietà). Senza autore, il proprietario del
  // progetto. Vale anche per i task chiusi o eliminati, che possono tornare, per gli
  // avvisi già partiti e per i posticipi. remind e remind_offset restano nei task.
  // L'id si ricava da task e persona (reminderId in model.js) e updated_at è 1: non
  // è una modifica di nessuno. La logica è copiata qui, come per la voce 3.
  (db) => {
    db.exec(`CREATE TABLE IF NOT EXISTS reminders (
      id          TEXT PRIMARY KEY,
      task_id     TEXT NOT NULL,
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_by  INTEGER,
      type        TEXT NOT NULL,
      offset_min  INTEGER,
      at          TEXT,
      notified_at TEXT,
      snoozed_to  INTEGER,
      updated_at  INTEGER NOT NULL,
      deleted     INTEGER NOT NULL DEFAULT 0,
      rev         INTEGER NOT NULL,
      CHECK ((offset_min IS NULL) <> (at IS NULL))
    );
    CREATE INDEX IF NOT EXISTS reminders_rev ON reminders(rev);
    CREATE INDEX IF NOT EXISTS reminders_user ON reminders(user_id);
    CREATE INDEX IF NOT EXISTS reminders_task ON reminders(task_id);`);
    const users = new Set(db.prepare('SELECT id FROM users').all().map((u) => u.id));
    const projects = new Map(db.prepare('SELECT id, user_id, parent_id FROM projects WHERE deleted = 0').all().map((p) => [p.id, p]));
    const members = new Map();
    for (const m of db.prepare(`SELECT project_id, user_id FROM project_members
      UNION SELECT pt.project_id, tm.user_id FROM project_teams pt JOIN team_members tm ON tm.team_id = pt.team_id`).all()) {
      if (!members.has(m.project_id)) members.set(m.project_id, []);
      members.get(m.project_id).push(m.user_id);
    }
    // Chi vede un progetto, anche dalle sue madri: owners parte dal suo proprietario.
    const circles = new Map();
    const circleOf = (pid) => {
      if (!projects.has(pid)) return null;
      if (!circles.has(pid)) {
        const chain = [];
        for (let p = projects.get(pid); p && chain.length <= 5 && !chain.includes(p); p = projects.get(p.parent_id)) chain.push(p);
        const owners = chain.map((p) => p.user_id);
        circles.set(pid, { owners, all: new Set([...owners, ...chain.flatMap((p) => members.get(p.id) || [])]) });
      }
      return circles.get(pid);
    };
    const ids = (v) => { try { const a = JSON.parse(v); return Array.isArray(a) ? a.map(Number) : []; } catch { return []; } };
    const peopleOf = (t) => {
      const c = circleOf(t.project_id);
      if (!c) return [t.user_id];
      const [owner] = c.owners;
      const author = t.created_by == null ? [owner] : c.all.has(t.created_by) ? [t.created_by] : c.owners;
      return [...new Set([c.all.has(t.user_id) ? t.user_id : owner, ...ids(t.assignees), ...author])].filter((u) => c.all.has(u) && users.has(u));
    };
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
    const pre = (id) => (id.length <= 47 ? id : id.slice(0, 38) + '-' + zlib.crc32(id).toString(16).padStart(8, '0')) + '_';
    const now = Date.now();
    let rev = Math.max(now, ...['tasks', 'projects', 'events', 'alarms', 'sections', 'filters', 'task_collapsed', 'section_collapsed', 'task_order', 'view_sort', 'gone']
      .map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r));
    const mk = db.prepare(`INSERT OR IGNORE INTO reminders (id, task_id, user_id, created_by, type, offset_min, notified_at, snoozed_to, updated_at, rev)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`);
    let n = 0;
    for (const t of db.prepare("SELECT * FROM tasks WHERE remind IN ('notify', 'alarm')").all()) {
      const offset = Math.max(0, t.remind_offset || 0), at = t.remind_at;
      let due = null;
      if (t.due_date) {
        const [y, m, d] = t.due_date.split('-').map(Number), [hh, mm] = (t.due_time || '09:00').split(':').map(Number);
        due = new Date(y, m - 1, d, hh, mm).getTime() - offset * 60000;
      }
      const slot = due == null ? null : stamp(due), waiting = at != null && t.reminded_at == null;
      // remind_at diverso dall'ora prevista è un posticipo, o la stessa ora vista da un
      // altro fuso (a quarti d'ora interi, al più 26 ore: remindHere). Un'ora prevista
      // già passata non fa avvisare prima di remind_at.
      const plain = waiting && due != null && Math.abs(due - at) % 900000 === 0 && Math.abs(due - at) <= 26 * 3600000 && !(due <= now && at > now);
      for (const u of peopleOf(t)) n += mk.run(pre(t.id) + 'r' + u, t.id, u, u, t.remind, offset, plain ? null : slot, waiting && !plain ? at : null, ++rev).changes;
    }
    if (n) console.log(`[db] promemoria personali creati: ${n}`);
  },
  // Più calendari per account, invitati e stato degli eventi (ADR 0020). Gli eventi
  // arrivati da un calendario dicono quale; il rev nuovo li rimanda ai dispositivi,
  // updated_at no: per il motore dei calendari non sono cambiati.
  (db) => {
    const add = (table, cols) => {
      const has = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
      for (const [name, def] of cols) if (!has.has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${def}`);
    };
    add('events', [['calendar', 'TEXT'], ['busy', 'INTEGER NOT NULL DEFAULT 1'], ['attendees', 'TEXT'], ['meeting_url', 'TEXT']]);
    add('cal_links', [['calendar', 'TEXT'], ['name', 'TEXT'], ['color', 'TEXT'], ['hidden', 'INTEGER NOT NULL DEFAULT 0'], ['readonly', 'INTEGER NOT NULL DEFAULT 0'], ['invites', 'INTEGER NOT NULL DEFAULT 0']]);
    const rev = Math.max(Date.now(), ...['tasks', 'projects', 'events', 'alarms', 'sections', 'filters', 'reminders', 'task_collapsed', 'section_collapsed', 'task_order', 'view_sort', 'gone']
      .map((t) => db.prepare(`SELECT COALESCE(MAX(rev), 0) AS r FROM ${t}`).get().r)) + 1;
    db.prepare(`UPDATE events SET rev = ?, calendar = (SELECT m.provider FROM cal_map m WHERE m.user_id = events.user_id AND m.event_id = events.id AND m.origin = 'remote')
      WHERE EXISTS (SELECT 1 FROM cal_map m WHERE m.user_id = events.user_id AND m.event_id = events.id AND m.origin = 'remote')`).run(rev);
  },
];
// Le migrazioni non tornano indietro: prima si mette da parte il DB com'è, in
// <file>.schema-<versione di partenza>. Se la copia non riesce non si migra.
// Si rifà a ogni nuovo tentativo, così contiene le ultime scritture.
function copyBeforeMigrate(from) {
  if (!from && !db.prepare('SELECT 1 FROM users LIMIT 1').get()) return; // DB nuovo: niente da salvare
  const out = `${DB_PATH}.schema-${from}`, tmp = `${out}.tmp`;
  try {
    fs.rmSync(tmp, { force: true });
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    const copy = new Database(tmp);
    try {
      const ok = copy.pragma('integrity_check', { simple: true });
      if (ok !== 'ok') throw new Error(`copia non integra: ${ok}`);
    } finally { copy.close(); }
    // Sul disco prima di darle il nome definitivo: se salta la corrente un file
    // con quel nome è comunque intero.
    const fd = fs.openSync(tmp, 'r+');
    try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, out);
  } catch (e) {
    throw new Error(`Aggiornamento dello schema fermato: la copia del database in ${out} non è riuscita (${e.message}). Controlla lo spazio libero e i permessi, poi riavvia.`, { cause: e });
  }
  console.log(`[db] copia prima dell'aggiornamento dello schema: ${out}`);
}
function migrate() {
  const from = db.pragma('user_version', { simple: true });
  if (from > MIGRATIONS.length) throw new Error(`Il database è di una versione di Raptor più nuova (schema ${from}, questa conosce fino a ${MIGRATIONS.length})`);
  if (from < MIGRATIONS.length) copyBeforeMigrate(from);
  if (from === MIGRATIONS.length) return;
  // Tutte le voci in una transazione sola: se una fallisce il DB resta allo
  // schema di partenza e la versione di prima lo apre ancora.
  db.transaction(() => {
    for (let v = from; v < MIGRATIONS.length; v++) {
      const step = MIGRATIONS[v];
      try {
        if (typeof step === 'function') step(db); else db.exec(step);
      } catch (e) {
        throw new Error(`Aggiornamento dello schema fermato alla versione ${v + 1} (${e.message}): il database resta allo schema ${from}.`, { cause: e });
      }
    }
    db.pragma(`user_version = ${MIGRATIONS.length}`);
  })();
  console.log(`[db] schema aggiornato dalla versione ${from} alla ${MIGRATIONS.length}`);
}
migrate();
// Statistiche per il pianificatore delle query: leggero, solo se servono.
db.pragma('optimize=0x10002');

// ── Impostazioni ─────────────────────────────────────────────
const getSetting = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value ?? null;
const setSetting = (k, v) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);

// ── Utenti e password (scrypt, nessuna dipendenza nativa in più) ─
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(pw), salt, 64);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}
function checkPassword(pw, stored) {
  if (typeof pw !== 'string' || !stored || !stored.startsWith('scrypt$')) return false;
  const [, saltHex, hashHex] = stored.split('$');
  const want = Buffer.from(hashHex, 'hex');
  const got = crypto.scryptSync(String(pw), Buffer.from(saltHex, 'hex'), want.length);
  return crypto.timingSafeEqual(want, got);
}

const countUsers = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
const getUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
const getUserByUsername = (u) => db.prepare('SELECT * FROM users WHERE username = ?').get(String(u || ''));
const getUserByOidc = (iss, sub) => db.prepare('SELECT * FROM users WHERE oidc_iss = ? AND oidc_sub = ?').get(iss, sub);
const linkOidc = (id, iss, sub) => db.prepare("UPDATE users SET oidc_iss = ?, oidc_sub = ? WHERE id = ? AND source = 'oidc'").run(iss, sub, id);
const listUsers = () => db.prepare('SELECT id, username, display_name, first_name, last_name, email, email_pending, source, is_admin, is_active, created_at, last_login FROM users ORDER BY username').all();

// Modifica dei dati di un utente. Dal profilo: nome visualizzato, nome,
// cognome. Dall'amministrazione anche username (solo account locali: per SSO
// lo username è la chiave con cui il provider lo ritrova) ed email, che
// l'admin imposta già confermata.
const USERNAME_RE = /^[\w.@-]{2,64}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const cleanUsername = (v) => {
  const s = String(v || '').trim();
  if (!USERNAME_RE.test(s)) throw new Error('Nome utente non valido (2-64 caratteri: lettere, numeri, . _ - @)');
  return s;
};
const cleanEmail = (v) => {
  const s = str(v, 200).trim().toLowerCase();
  if (s && !EMAIL_RE.test(s)) throw new Error('Indirizzo email non valido');
  return s;
};
const cleanPersonName = (v, label) => {
  const s = str(v, 100).replace(/\s+/g, ' ').trim();
  if (/[<>]/.test(s)) throw new Error(`${label}: caratteri non ammessi`);
  return s || null;
};
const checkNewPassword = (v) => { if (typeof v !== 'string' || v.length < 8) throw new Error('La password deve avere almeno 8 caratteri'); };
function updateUser(id, patch, { admin = false } = {}) {
  const u = getUser(id);
  if (!u) throw new Error('Utente non trovato');
  const set = {};
  if ('firstName' in patch) set.first_name = cleanPersonName(patch.firstName, 'Nome');
  if ('lastName' in patch) set.last_name = cleanPersonName(patch.lastName, 'Cognome');
  if ('displayName' in patch) set.display_name = cleanPersonName(patch.displayName, 'Nome visualizzato');
  const first = 'first_name' in set ? set.first_name : u.first_name;
  const last = 'last_name' in set ? set.last_name : u.last_name;
  if ('display_name' in set && !set.display_name) set.display_name = [first, last].filter(Boolean).join(' ') || null;
  if (admin && 'username' in patch) {
    const un = String(patch.username || '').trim();
    if (un !== u.username) {
      if (u.source !== 'local') throw new Error("Lo username di un account SSO lo decide il provider");
      cleanUsername(un);
      const other = getUserByUsername(un);
      if (other && other.id !== u.id) throw new Error('Nome utente già usato');
      set.username = un;
      // Il nome visualizzato era lo username di default: segue quello nuovo.
      if (u.display_name === u.username && (!('display_name' in set) || set.display_name === u.username)) set.display_name = [first, last].filter(Boolean).join(' ') || un;
    }
  }
  if (admin && 'email' in patch) {
    const em = cleanEmail(patch.email);
    if ((em || null) !== u.email) Object.assign(set, { email: em || null, email_pending: null, email_token: null, email_token_exp: null });
  }
  const keys = Object.keys(set);
  if (keys.length) db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE id = @id`).run({ ...set, id });
  return getUser(id);
}

// Un id mai usato prima. SQLite riuserebbe il più alto quando si elimina l'ultimo
// utente, e quel numero resta scritto altrove: sessioni aperte, link del calendario,
// mittenti delle mail, registro e statistiche diventerebbero del nuovo arrivato.
const lastUserId = db.prepare(`SELECT MAX(COALESCE((SELECT MAX(id) FROM users), 0),
  COALESCE((SELECT MAX(CAST(value AS INTEGER)) FROM settings WHERE key = 'last_user_id' OR key LIKE 'ics:%' OR key LIKE 'mail:%'), 0),
  COALESCE((SELECT MAX(user_id) FROM activity_log), 0), COALESCE((SELECT MAX(owner_id) FROM activity_log), 0),
  COALESCE((SELECT MAX(user_id) FROM usage_daily), 0)) AS n`);
// Tutto o niente: con un nome o un'email non validi l'utente non resta creato a metà.
const createUser = db.transaction(({ username, password = null, displayName = null, firstName = null, lastName = null, email = null, source = 'local', isAdmin = 0 }) => {
  username = cleanUsername(username);
  if (source === 'local') checkNewPassword(password);
  const shown = cleanPersonName(displayName, 'Nome visualizzato'), id = lastUserId.get().n + 1;
  db.prepare('INSERT INTO users (id, username, display_name, password_hash, source, is_admin, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, shown || username, password ? hashPassword(password) : null, source, isAdmin ? 1 : 0, Date.now());
  ensureInbox(id);
  if (firstName || lastName) updateUser(id, { firstName, lastName, ...(shown ? {} : { displayName: '' }) });
  if (email) updateUser(id, { email }, { admin: true });
  return getUser(id);
});
// L'In arrivo di un utente (E1, #81): ogni utente ne ha uno, creato con l'account.
const inboxOf = db.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1');
function ensureInbox(userId) {
  const cur = inboxOf.get(userId);
  if (cur) return cur.id;
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO projects (id, user_id, name, color, position, updated_at, rev, inbox_project) VALUES (?, ?, ?, ?, 0, ?, ?, 1)')
    .run(id, userId, Model.INBOX_NAME, Model.INBOX_COLOR, Date.now(), nextRev());
  return id;
}
// Di chi è In arrivo (null se pid non lo è): serve alle regole sui task.
const inboxRow = db.prepare('SELECT user_id FROM projects WHERE id = ? AND inbox_project = 1 AND deleted = 0');
const inboxOwner = (pid) => (pid ? inboxRow.get(String(pid))?.user_id ?? null : null);
// Le regole di In arrivo stanno in model.js: qui si chiede se l'azione è ammessa su pid.
const projectCan = (pid, action) => Model.projectAllows(inboxOwner(pid) ? { inbox_project: 1 } : null, action);
function setPassword(id, password) {
  checkNewPassword(password);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(password), id);
}
// Password cambiata o utente disattivato: chi era entrato prima resta fuori. Via
// i dispositivi collegati (tranne quello da cui si cambia), le chiavi API, il
// link .ics e le notifiche push dei browser. Le sessioni stanno in sessions.db:
// le cancella server.js, e il numero che cambia qui ferma anche quelle che una
// richiesta già in corso riscrive.
const accessRev = (id) => Number(getSetting('access:' + id)) || 0;
const revokeAccess = db.transaction((id, keepDevice = null) => {
  setSetting('access:' + id, String(accessRev(id) + 1));
  deleteCalendarToken(id);
  return {
    devices: db.prepare('DELETE FROM devices WHERE user_id = ? AND id IS NOT ?').run(id, keepDevice).changes,
    keys: db.prepare('DELETE FROM api_keys WHERE user_id = ?').run(id).changes,
    push: db.prepare('DELETE FROM push_subs WHERE user_id = ?').run(id).changes,
  };
});
const deviceAlive = (id) => !!db.prepare('SELECT 1 FROM devices WHERE id = ?').get(id);
const apiKeyAlive = (id) => !!db.prepare('SELECT 1 FROM api_keys WHERE id = ?').get(id);
const setUserActive = (id, on) => db.prepare('UPDATE users SET is_active = ? WHERE id = ?').run(on ? 1 : 0, id);
const touchLogin = (id) => db.prepare('UPDATE users SET last_login = ? WHERE id = ?').run(Date.now(), id);

// ── Dispositivi (app Android collegate con un token) ─────────
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function createDevice(userId, name) {
  // Mai «rk_» all'inizio: il server lo leggerebbe come una chiave API (401 fisso).
  let token;
  do token = crypto.randomBytes(32).toString('base64url'); while (token.startsWith('rk_'));
  db.prepare('INSERT INTO devices (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
    .run(userId, String(name || 'Dispositivo').slice(0, 80), sha256(token), Date.now());
  return token;
}
function deviceByToken(token) {
  if (!token) return null;
  const d = db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(sha256(token));
  // last_seen al minuto, come per le chiavi API: niente scrittura a ogni richiesta.
  if (d && (!d.last_seen || Date.now() - d.last_seen > 60000)) db.prepare('UPDATE devices SET last_seen = ? WHERE id = ?').run(Date.now(), d.id);
  return d || null;
}
// ── Chiavi API personali ─────────────────────────────────────
const MAX_KEYS = 20;
function createApiKey(userId, { name, scope, days } = {}) {
  if (db.prepare('SELECT COUNT(*) AS n FROM api_keys WHERE user_id = ?').get(userId).n >= MAX_KEYS) throw new Error(`Al massimo ${MAX_KEYS} chiavi`);
  const token = 'rk_' + crypto.randomBytes(32).toString('base64url');
  const d = [30, 90, 365].includes(Number(days)) ? Number(days) : null;
  db.prepare('INSERT INTO api_keys (user_id, name, token_hash, scope, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(userId, str(name, 80) || 'Chiave', sha256(token), scope === 'write' ? 'write' : 'read', Date.now(), d ? Date.now() + d * 86400000 : null);
  return token;
}
function apiKeyByToken(token) {
  if (typeof token !== 'string' || !token.startsWith('rk_') || token.length > 100) return null;
  const k = db.prepare('SELECT * FROM api_keys WHERE token_hash = ?').get(sha256(token));
  if (!k || (k.expires_at && k.expires_at < Date.now())) return null;
  // last_used al minuto: niente scrittura a ogni chiamata.
  if (!k.last_used || Date.now() - k.last_used > 60000) db.prepare('UPDATE api_keys SET last_used = ? WHERE id = ?').run(Date.now(), k.id);
  return k;
}
const listApiKeys = (userId) => db.prepare('SELECT id, name, scope, created_at, expires_at, last_used FROM api_keys WHERE user_id = ? ORDER BY created_at DESC').all(userId);
const deleteApiKey = (userId, id) => db.prepare('DELETE FROM api_keys WHERE user_id = ? AND id = ?').run(userId, Number(id)).changes > 0;

// ── Webhook dei progetti ─────────────────────────────────────
const WEBHOOK_EVENTS = ['task.created', 'task.updated', 'task.done', 'task.deleted', 'comment.created'];
const MAX_HOOKS = 10;
const hookOut = (h) => ({ id: h.id, url: h.url, events: JSON.parse(h.events), active: !!h.active, failures: h.failures, last_status: h.last_status, last_at: h.last_at, created_at: h.created_at });
const listWebhooks = (pid) => db.prepare('SELECT * FROM webhooks WHERE project_id = ? ORDER BY id').all(String(pid)).map(hookOut);
function createWebhook(userId, pid, { url, events } = {}) {
  let u;
  try { u = new URL(String(url || '')); } catch { throw new Error('Indirizzo non valido'); }
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || String(url).length > 500) throw new Error('Serve un indirizzo http(s) senza utente e password');
  const ev = (Array.isArray(events) ? events : []).filter((e) => WEBHOOK_EVENTS.includes(e));
  if (!ev.length) throw new Error('Scegli almeno un evento');
  if (db.prepare('SELECT COUNT(*) AS n FROM webhooks WHERE project_id = ?').get(String(pid)).n >= MAX_HOOKS) throw new Error(`Al massimo ${MAX_HOOKS} webhook per progetto`);
  const secret = crypto.randomBytes(24).toString('base64url');
  const id = db.prepare('INSERT INTO webhooks (project_id, user_id, url, secret, events, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(String(pid), userId, u.toString(), secret, JSON.stringify([...new Set(ev)]), Date.now()).lastInsertRowid;
  return { id, secret };
}
const deleteWebhook = (pid, id) => db.prepare('DELETE FROM webhooks WHERE project_id = ? AND id = ?').run(String(pid), Number(id)).changes > 0;
const setWebhookActive = (pid, id, on) => db.prepare('UPDATE webhooks SET active = ?, failures = 0 WHERE project_id = ? AND id = ?').run(on ? 1 : 0, String(pid), Number(id)).changes > 0;
const getWebhook = (id) => db.prepare('SELECT * FROM webhooks WHERE id = ?').get(Number(id)) || null;
// I webhook attivi per un evento in un progetto (o nelle sue madri), solo se
// chi li ha creati gestisce ancora il progetto e non è stato disattivato (come i link).
function webhooksFor(pid, event) {
  if (!pid) return [];
  const chain = ancestors(pid);
  if (!chain.length) return [];
  return db.prepare(`SELECT * FROM webhooks WHERE active = 1 AND project_id IN (${chain.map(() => '?').join(',')})`).all(...chain)
    .filter((h) => JSON.parse(h.events).includes(event) && projectRight(h.user_id, h.project_id) >= 3 && getUser(h.user_id)?.is_active);
}
function webhookResult(id, ok, status) {
  if (ok) db.prepare('UPDATE webhooks SET failures = 0, last_status = ?, last_at = ? WHERE id = ?').run(String(status).slice(0, 120), Date.now(), id);
  // Dopo 10 errori di fila si spegne: lo si riaccende a mano.
  else db.prepare('UPDATE webhooks SET failures = failures + 1, last_status = ?, last_at = ?, active = CASE WHEN failures + 1 >= 10 THEN 0 ELSE active END WHERE id = ?').run(String(status).slice(0, 120), Date.now(), id);
}
// Chi ascolta i cambiamenti (server.js manda i webhook): dopo la scrittura.
let changeHook = null;
const onChange = (fn) => { changeHook = fn; };
// Durante una transazione gli avvisi aspettano: partono dopo il commit, e se
// torna tutto indietro non partono.
let waiting = null;
function afterCommit(fn) {
  if (waiting) return fn();
  const mine = waiting = [];
  let out;
  try { out = fn(); } finally { waiting = null; }
  mine.forEach(emitChange);
  return out;
}
const emitChange = (ev) => { if (waiting) waiting.push(ev); else if (changeHook) { try { changeHook(ev); } catch (e) { console.warn('[webhook]', e.message); } } };

const listDevices = (userId) => db.prepare('SELECT id, name, created_at, last_seen FROM devices WHERE user_id = ? ORDER BY created_at DESC').all(userId);
const deleteDevice = (userId, id) => db.prepare('DELETE FROM devices WHERE user_id = ? AND id = ?').run(userId, id).changes > 0;

// ── Link del calendario (ICS) ────────────────────────────────
// Un codice per utente; si salva solo l'hash, come per i dispositivi.
function createCalendarToken(userId) {
  const token = crypto.randomBytes(24).toString('base64url');
  db.prepare("DELETE FROM settings WHERE key LIKE 'ics:%' AND value = ?").run(String(userId));
  setSetting('ics:' + sha256(token), String(userId));
  return token;
}
const hasCalendarToken = (userId) => !!db.prepare("SELECT 1 FROM settings WHERE key LIKE 'ics:%' AND value = ?").get(String(userId));
const deleteCalendarToken = (userId) => db.prepare("DELETE FROM settings WHERE key LIKE 'ics:%' AND value = ?").run(String(userId));
function userByCalendarToken(token) {
  if (!token || token.length < 16) return null;
  const id = getSetting('ics:' + sha256(token));
  const u = id && getUser(Number(id));
  return u && u.is_active ? u : null;
}
// Progetti archiviati o nel cestino: i loro task ed eventi non vanno nei
// calendari, nel riepilogo e nei promemoria.
const HIDDEN = '(SELECT id FROM projects WHERE archived_at IS NOT NULL OR trashed_at IS NOT NULL)';
const SHOWN = `(project_id IS NULL OR project_id NOT IN ${HIDDEN})`;
const liveRows = (userId) => ({
  tasks: db.prepare(`SELECT * FROM tasks WHERE user_id = ? AND deleted = 0 AND ${SHOWN}`).all(userId).map(stripUser),
  events: db.prepare(`SELECT * FROM events WHERE user_id = ? AND deleted = 0 AND ${SHOWN}`).all(userId).map(stripUser),
  projects: db.prepare('SELECT * FROM projects WHERE user_id = ? AND deleted = 0 AND archived_at IS NULL AND trashed_at IS NULL').all(userId).map(stripUser),
});

// ── Task e progetti ──────────────────────────────────────────
const STATUS = new Set(['todo', 'doing', 'done']);
const REMIND = new Set(['none', 'notify', 'alarm']);
const { isId } = Model;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const PROJECT_COLOR = '#2f6f9f';
const str = (v, max) => (v == null ? '' : String(v)).slice(0, max);
// Un istante in ms che Date sa scrivere; altrimenti null.
const msOrNull = (v) => { const n = intOrNull(v); return n > 0 && n < 8.64e15 ? n : null; };
const intOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
const date = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);

function cleanPlace(v) {
  let p = v;
  if (typeof p === 'string') { try { p = JSON.parse(p); } catch { return null; } }
  if (!p || typeof p !== 'object') return null;
  const lat = Number(p.lat), lng = Number(p.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return JSON.stringify({ name: str(p.name, 80) || 'Luogo', lat, lng, radius: Math.max(50, Math.min(5000, Math.round(Number(p.radius) || 200))), on: p.on === 'leave' ? 'leave' : 'arrive' });
}
const MAX_ASSIGNEES = 20;
function cleanAssignees(v) {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return []; } }
  if (!Array.isArray(a)) return [];
  return [...new Set(a.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, MAX_ASSIGNEES);
}
// Etichette: testo breve, senza doppioni (maiuscole o no), al massimo 20.
function cleanLabels(v) {
  let a = v;
  if (typeof a === 'string') { try { a = JSON.parse(a); } catch { return []; } }
  if (!Array.isArray(a)) return [];
  return Model.uniqueLabels(a, 20);
}
function cleanTask(t) {
  const remind = REMIND.has(t.remind) ? t.remind : 'none';
  return {
    id: t.id,
    project_id: isId(t.project_id) ? t.project_id : null,
    parent_id: isId(t.parent_id) && t.parent_id !== t.id ? t.parent_id : null,
    title: str(t.title, 500),
    notes: str(t.notes, 20000),
    status: STATUS.has(t.status) ? t.status : 'todo',
    position: Number.isFinite(Number(t.position)) ? Number(t.position) : 0,
    due_date: date(t.due_date),
    due_time: time(t.due_time),
    start_date: date(t.start_date),
    deadline: date(t.deadline),
    ...Model.settleDuration(t),
    deps: (() => { const d = Plan.clean(t.deps, t.id); return d.length ? JSON.stringify(d) : null; })(),
    assignees: (() => { const a = cleanAssignees(t.assignees); return a.length ? JSON.stringify(a) : null; })(),
    labels: (() => { const a = cleanLabels(t.labels); return a.length ? JSON.stringify(a) : null; })(),
    ...Model.settleRepeat(t),
    priority: [0, 1, 2, 3].includes(Number(t.priority)) ? Number(t.priority) : 0,
    place: cleanPlace(t.place),
    section_id: isId(t.section_id) ? t.section_id : null,
    time_spent: Math.max(0, Math.min(10 ** 8, intOrNull(t.time_spent) || 0)),
    remind,
    remind_offset: Math.max(0, Math.min(60 * 24 * 30, intOrNull(t.remind_offset) || 0)),
    remind_at: remind === 'none' ? null : intOrNull(t.remind_at),
    reminded_at: intOrNull(t.reminded_at),
    completed_at: intOrNull(t.completed_at),
    last_done_at: intOrNull(t.last_done_at),
    created_at: intOrNull(t.created_at) || Date.now(),
    updated_at: msOrNull(t.updated_at) || Date.now(),
    deleted: t.deleted ? 1 : 0,
  };
}
const PROJECT_STATUS = new Set(['plan', 'run', 'pause', 'done']);
function cleanProject(p) {
  return {
    id: p.id,
    parent_id: isId(p.parent_id) && p.parent_id !== p.id ? p.parent_id : null,
    name: str(p.name, 120),
    color: COLOR.test(p.color || '') ? p.color : PROJECT_COLOR,
    position: Number.isFinite(Number(p.position)) ? Number(p.position) : 0,
    description: str(p.description, 4000) || null,
    status: PROJECT_STATUS.has(p.status) ? p.status : null,
    target_date: date(p.target_date),
    view: Model.isProjectView(p.view) ? p.view : null,
    archived_at: intOrNull(p.archived_at),
    trashed_at: intOrNull(p.trashed_at),
    updated_at: msOrNull(p.updated_at) || Date.now(),
    deleted: p.deleted ? 1 : 0,
  };
}
// Sezioni (B3, #71; ticket #127): le colonne del vecchio board non esistono più,
// board e col restano nello schema ma il server non li scrive né li espone.
const parseJson = (v) => { try { return JSON.parse(v); } catch { return null; } };
const sectionConfig = (v) => JSON.stringify(Model.cleanSectionConfig(typeof v === 'string' ? parseJson(v) : v));
function cleanSection(s) {
  const archived = s.archived ? 1 : 0;
  return {
    id: s.id,
    project_id: isId(s.project_id) ? s.project_id : null,
    name: Model.sectionName(s.name),
    position: Number.isFinite(Number(s.position)) ? Number(s.position) : 0,
    archived,
    archived_at: archived ? intOrNull(s.archived_at) || Date.now() : null,
    config: sectionConfig(s.config),
    created_at: intOrNull(s.created_at) || Date.now(),
    updated_at: msOrNull(s.updated_at) || Date.now(),
    deleted: s.deleted ? 1 : 0,
  };
}

function cleanEvent(e) {
  const start = date(e.start_date) || date(e.end_date) || Model.today();
  let end = date(e.end_date);
  if (!end || end < start) end = null;
  const st = time(e.start_time);
  let et = st ? time(e.end_time) : null;
  // Stesso giorno: la fine non può venire prima dell'inizio.
  if (et && (!end || end === start) && et < st) et = null;
  const remind = REMIND.has(e.remind) ? e.remind : 'none';
  return {
    id: e.id,
    project_id: isId(e.project_id) ? e.project_id : null,
    title: str(e.title, 500),
    notes: str(e.notes, 20000),
    location: str(e.location, 300),
    start_date: start,
    start_time: st,
    end_date: end === start ? null : end,
    end_time: et,
    ...eventRepeat(e, start),
    color: COLOR.test(e.color || '') ? e.color : null,
    remind,
    remind_offset: remind === 'none' ? 0 : Math.max(0, Math.min(60 * 24 * 30, intOrNull(e.remind_offset) || 0)),
    skip: [...new Set(String(e.skip || '').split(',').map(date).filter(Boolean))].sort().slice(-500).join(',') || null,
    // undefined se chi manda la riga non li conosce (ADR 0020): decide keepEventSource.
    calendar: e.calendar === undefined ? undefined : Model.CALENDAR_KEY.test(e.calendar || '') ? e.calendar : null,
    busy: e.busy === undefined ? undefined : e.busy === false || e.busy === 0 ? 0 : 1,
    attendees: e.attendees === undefined ? undefined : packAttendees(Model.cleanAttendees(e.attendees)),
    meeting_url: e.meeting_url === undefined ? undefined : Model.isWebUrl(e.meeting_url) ? e.meeting_url : null,
    created_at: intOrNull(e.created_at) || Date.now(),
    updated_at: msOrNull(e.updated_at) || Date.now(),
    deleted: e.deleted ? 1 : 0,
  };
}
const packAttendees = (list) => (list.length ? JSON.stringify(list) : null);
function eventRepeat(e, start) {
  const { repeat_from, ...r } = Model.settleRepeat({ ...e, repeat_from: null }, start);
  return r;
}
function cleanAlarm(a) {
  const days = [...new Set(String(a.days || '').replace(/[^1-7]/g, ''))].sort().join('');
  return {
    id: a.id,
    label: str(a.label, 200),
    time: time(a.time) || '07:00',
    days,
    date: days ? null : date(a.date),
    skip: days ? [...new Set(String(a.skip || '').split(',').map(date).filter(Boolean))].sort().slice(-100).join(',') || null : null,
    enabled: a.enabled === false || a.enabled === 0 ? 0 : 1,
    snooze: Math.max(1, Math.min(60, intOrNull(a.snooze) || 10)),
    created_at: intOrNull(a.created_at) || Date.now(),
    updated_at: msOrNull(a.updated_at) || Date.now(),
    deleted: a.deleted ? 1 : 0,
  };
}
// Un promemoria: l'anticipo o l'istante preciso, mai tutti e due (ADR 0019). null se non è valido.
function cleanReminder(r) {
  const at = Model.isLocalTime(r.at) ? r.at : null, offset = intOrNull(r.offset_min);
  if (!isId(r.task_id) || r.type === 'none' || !REMIND.has(r.type) || (at === null) === (offset === null)) return null;
  return {
    id: r.id,
    task_id: r.task_id,
    user_id: intOrNull(r.user_id),
    created_by: null, // lo decide upsert
    type: r.type,
    offset_min: offset === null ? null : Math.max(0, Math.min(60 * 24 * 30, offset)),
    at,
    notified_at: Model.isLocalTime(r.notified_at) ? r.notified_at : null,
    snoozed_to: intOrNull(r.snoozed_to),
    updated_at: intOrNull(r.updated_at) || Date.now(),
    deleted: r.deleted ? 1 : 0,
  };
}

// rev: numero crescente assegnato dal server a ogni scrittura. I client
// chiedono "cosa è cambiato dopo rev N": così una modifica fatta offline ore
// prima (updated_at vecchio) arriva comunque agli altri dispositivi.
let lastRev = Math.max(
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM tasks').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM projects').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM events').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM alarms').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM sections').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM task_collapsed').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM section_collapsed').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM task_order').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM view_sort').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM filters').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM reminders').get().r,
  db.prepare('SELECT COALESCE(MAX(rev), 0) AS r FROM gone').get().r,
  Number(getSetting('told_rev')) || 0);
const nextRev = () => (lastRev = Math.max(Date.now(), lastRev + 1));
const currentRev = () => lastRev;
// Una revisione successiva all'avvio e mai detta da questo processo viene da prima di un ritorno a
// un Backup, con l'orologio indietro: le righe scritte da allora possono starle sotto. Si rimandano
// quelle dall'avvio in poi, non quelle del Backup: il dispositivo può averne di più recenti.
const bootRev = lastRev, told = new Set();
const knownSince = (since) => (since > bootRev && !told.has(since) ? bootRev : since);

// L'ultima revisione detta ai dispositivi, scritta prima di dirla e solo se è nuova: una
// riga può sparire (utente eliminato) e il massimo delle tabelle non basta a saperla.
let toldRev = Number(getSetting('told_rev')) || 0;
function tellRev() {
  if (lastRev > toldRev) setSetting('told_rev', String(toldRev = lastRev));
  told.add(lastRev);
  return lastRev;
}
// Database riportato a un Backup (ADR 0018). Le revisioni seguono l'orologio: fra
// l'ultima detta prima dell'avvio e l'avvio stesso questo database non ne ha date. Un
// dispositivo che ne ha vista una lì l'ha avuta da dopo il Backup, prima del ritorno.
// Si tengono gli intervalli degli ultimi avvii: può farsi vivo dopo altri riavvii.
const bootGaps = (() => {
  let gaps = [];
  try { gaps = JSON.parse(getSetting('boot_gaps')) || []; } catch {}
  if (!toldRev) return gaps; // database di prima che si tenesse: non si può dire
  gaps = [...gaps.filter(([from]) => from !== lastRev), [lastRev, Date.now()]].slice(-50);
  setSetting('boot_gaps', JSON.stringify(gaps));
  return gaps;
})();
// Per persona, perché la revisione la dichiara il dispositivo: vale solo per le modifiche di
// chi la manda. Le righe con rev fino a qui vengono dal Backup, e nessuno le ha più scritte.
const restoredRevs = new Map();
function restoredRev(userId) {
  if (!restoredRevs.has(userId)) restoredRevs.set(userId, Number(getSetting('restored:' + userId)) || 0);
  return restoredRevs.get(userId);
}
function noteSeen(userId, rev) {
  const gap = bootGaps.find(([from, to]) => rev > from && rev < to);
  if (!gap || gap[0] <= restoredRev(userId)) return;
  restoredRevs.set(userId, gap[0]);
  setSetting('restored:' + userId, String(gap[0]));
}

// remind e gli altri tre campi del vecchio promemoria non si scrivono più: si leggono da reminders (forPerson, ADR 0019).
const TASK_COLS = ['project_id', 'parent_id', 'title', 'notes', 'status', 'position', 'due_date', 'due_time', 'start_date', 'deadline', ...Model.DURATION_FIELDS, 'deps', 'assignees', 'labels', 'repeat', 'repeat_from', 'repeat_step', 'repeat_text', 'priority', 'time_spent', 'place', 'section_id',
  'completed_at', 'last_done_at', 'created_at', 'created_by', 'assigned_by', 'updated_at', 'deleted'];
const PROJECT_COLS = ['parent_id', 'name', 'color', 'position', 'description', 'status', 'target_date', 'view', 'archived_at', 'trashed_at', 'updated_at', 'deleted'];
const SECTION_COLS = ['project_id', 'name', 'position', 'archived', 'archived_at', 'config', 'created_at', 'updated_at', 'deleted'];
const EVENT_COLS = ['project_id', 'title', 'notes', 'location', 'start_date', 'start_time', 'end_date', 'end_time', 'repeat', 'repeat_step', 'repeat_text', 'color', 'remind', 'remind_offset', 'skip', 'calendar', 'busy', 'attendees', 'meeting_url', 'created_at', 'updated_at', 'deleted'];
const FILTER_COLS = ['name', 'query', 'color', 'description', 'favorite', 'position', 'updated_at', 'deleted'];
const REMINDER_COLS = ['task_id', 'created_by', 'type', ...Model.REMINDER_WHEN, 'notified_at', 'snoozed_to', 'updated_at', 'deleted'];
const ALARM_COLS = ['label', 'time', 'days', 'date', 'skip', 'enabled', 'snooze', 'created_at', 'updated_at', 'deleted'];

// Upsert "vince il più recente": una riga arrivata con updated_at più vecchio
// di quella salvata viene ignorata (e il client riceve quella del server al
// prossimo pull). Un id che appartiene a un altro utente non si tocca.
// ── Condivisione ─────────────────────────────────────────────
// I progetti visibili: propri, condivisi con me o con un mio team, e i loro
// sottoprogetti a qualsiasi profondità.
const MINE_OR_SHARED = `(WITH RECURSIVE vis(id) AS (SELECT id FROM projects WHERE user_id = @u AND deleted = 0
  UNION SELECT project_id FROM project_members WHERE user_id = @u
  UNION SELECT pt.project_id FROM project_teams pt JOIN team_members tm ON tm.team_id = pt.team_id WHERE tm.user_id = @u
  UNION SELECT c.id FROM projects c JOIN vis ON c.parent_id = vis.id WHERE c.deleted = 0) SELECT id FROM vis)`;
const MAX_DEPTH = 5;
// La catena dal progetto alla radice (lui compreso), senza giri.
function ancestors(pid, withDeleted = false) {
  const out = [];
  let cur = pid;
  while (cur && out.length <= MAX_DEPTH && !out.includes(cur)) {
    const p = db.prepare(`SELECT id, parent_id FROM projects WHERE id = ?${withDeleted ? '' : ' AND deleted = 0'}`).get(cur);
    if (!p) break;
    out.push(p.id);
    cur = p.parent_id;
  }
  return out;
}
// Sottotask senza giri: risalendo i padri da parentId non si deve incontrare
// il task stesso. Si guardano anche i task cancellati (possono tornare) e il
// visto ferma la salita se nel DB c'è già un giro.
const parentOfTask = db.prepare('SELECT parent_id FROM tasks WHERE id = ?');
function taskCycle(id, parentId) {
  const seen = new Set();
  for (let cur = parentId; cur && !seen.has(cur); cur = parentOfTask.get(cur)?.parent_id) {
    if (cur === id) return true;
    seen.add(cur);
  }
  return false;
}
// In un invio (applyChanges) conta lo stato finale, non l'ordine delle righe:
// i padri si scrivono come arrivano e alla fine una sola passata cerca i giri
// che passano per un task il cui padre è cambiato in questo invio (candidato).
// Ogni task si visita una volta sola, quindi il costo è lineare anche con
// alberi profondi e migliaia di righe. Un giro si rompe riportando al padre di
// prima il candidato scritto per ultimo; se così nasce un altro giro, quel
// task resta senza padre. I giri già nel DB senza candidati non si toccano.
// Lo imposta applyChanges per la durata dell'invio; upsert, se c'è, non
// controlla i giri ma segna i candidati. cand: id → { was: padre prima
// dell'invio, order: quando è stato scritto l'ultima volta }.
let batch = null;
function batchParentWritten(id, was, now) {
  const known = batch.cand.get(id);
  const before = known ? known.was : was ?? null;
  if ((now ?? null) !== before) batch.cand.set(id, { was: before, order: ++batch.count });
  else batch.cand.delete(id);
}
// Giri raggiungibili dagli id di starts: per ognuno, gli id dei task del giro.
// ON_PATH: sulla salita in corso (ritrovarlo vuol dire giro); DONE: già visto.
const ON_PATH = 1, DONE = 2;
function taskLoops(starts) {
  const state = new Map(), loops = [];
  for (const s of starts) {
    const path = [];
    let cur = s;
    while (cur && !state.has(cur)) { state.set(cur, ON_PATH); path.push(cur); cur = parentOfTask.get(cur)?.parent_id; }
    if (cur && state.get(cur) === ON_PATH) loops.push(path.slice(path.indexOf(cur)));
    for (const n of path) state.set(n, DONE);
  }
  return loops;
}
// Si assegna solo a chi vede il progetto (upsert e fixTask).
function keepAudience(row) {
  // In arrivo non ha persone assegnate (E1, #81).
  const who = new Set(projectCan(row.project_id, 'assign') ? projectAudience(row.project_id) : []);
  const a = cleanAssignees(row.assignees).filter((u) => who.has(u));
  row.assignees = a.length ? JSON.stringify(a) : null;
}
// Spostato fuori da un progetto condiviso: chi non lo vede più lo deve sapere.
function markMoved(table, cur, row) {
  if (!cur || !cur.project_id || cur.project_id === row.project_id) return;
  const still = new Set([cur.user_id, ...projectAudience(row.project_id)]);
  for (const u of projectAudience(cur.project_id, true)) if (!still.has(u)) markGone(u, table, row.id, nextRev());
}
// Correzione del server su un task già scritto (padre, progetto): rev nuovo
// perché torni ai dispositivi, updated_at invariato. Assegnati e chi non lo
// vede più come in upsert.
function fixTask(userId, id, patch) {
  const before = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
  const row = { ...before, ...patch };
  if ('project_id' in patch) keepAudience(row);
  // Nell'In arrivo di chi sposta il task diventa suo (E1, #81).
  const inbox = 'project_id' in patch ? inboxOwner(row.project_id) : null;
  if (inbox) row.user_id = inbox;
  db.prepare('UPDATE tasks SET user_id = ?, parent_id = ?, project_id = ?, section_id = ?, assignees = ?, assigned_by = ?, rev = ? WHERE id = ?').run(row.user_id, row.parent_id, row.project_id, row.section_id ?? null, row.assignees, row.assignees ? row.assigned_by : null, nextRev(), id);
  logAll(userId, before.user_id, 'tasks', before, row);
  markMoved('tasks', before, row);
  if (row.user_id !== before.user_id) markGone(before.user_id, 'tasks', id, nextRev());
  if (row.user_id !== before.user_id || row.project_id !== before.project_id) audienceChanged(id, row.user_id !== before.user_id);
  const pid = row.project_id || before.project_id;
  if (pid) emitChange({ event: 'task.updated', project_id: pid, task_id: id, by: actor || personOf(userId)?.name || null });
  return before;
}
function breakTaskLoops(userId, conflicts) {
  const { cand } = batch;
  const setParent = (id, v) => {
    const before = fixTask(userId, id, { parent_id: v });
    const c = conflicts.find((x) => x.kind === 'tasks' && x.id === id && x.field === 'parent_id');
    // Già in conflitto dall'unione campo per campo: ora resta il valore del server.
    if (c) Object.assign(c, { theirs: v, kept: 'theirs' });
    else conflicts.push({ kind: 'tasks', id, field: 'parent_id', mine: before.parent_id, theirs: v, kept: 'theirs' });
  };
  const reverted = [];
  for (const loop of taskLoops(cand.keys())) {
    const last = loop.filter((id) => cand.has(id)).sort((a, b) => cand.get(b).order - cand.get(a).order)[0];
    if (!last) continue;
    setParent(last, cand.get(last).was);
    reverted.push(last);
  }
  const back = new Set(reverted);
  for (const loop of taskLoops(reverted)) {
    const id = loop.find((x) => back.has(x));
    if (id) setParent(id, null);
  }
}
// Dopo i giri, gli alberi toccati dall'invio tornano nelle regole di model.js
// (A2 §1 e §7): nessuno oltre L4 e tutti nel progetto della radice. Si sale
// alla radice di ogni task scritto ricordando le radici già trovate, e ogni
// albero si visita una volta: lineare anche con catene lunghe. Come
// nell'app, un task cancellato non sta in nessun albero e i suoi figli sono
// radici. Un giro già nel DB senza candidati resta com'è (lo ripara la
// migrazione 3).
const childRows = db.prepare('SELECT * FROM tasks WHERE parent_id = ? AND deleted = 0');
const taskRow = db.prepare('SELECT * FROM tasks WHERE id = ?');
const liveParent = db.prepare('SELECT parent_id, deleted FROM tasks WHERE id = ?');
// Un task cambia progetto con il suo albero solo se chi scrive lo può
// spostare lì e il proprietario lo vede ancora (come in upsert); un padre
// senza progetto è personale. Altrimenti si stacca e resta radice dov'è.
// Un'app vecchia che toglie il progetto non porta via i sottotask degli altri.
function movable(userId, t, pid, root) {
  if (!canEditTask(userId, t.id)) return false;
  if (pid && inboxOwner(pid) === userId) return t.user_id === userId || !(batch.noProject.has(root.id) || batch.noProject.has(t.id));
  return pid ? projectRight(userId, pid) >= 2 && projectAudience(pid).includes(t.user_id) : t.user_id === root.user_id;
}
function fixTrees(userId) {
  const rootOf = new Map(), roots = new Set();
  for (const id of batch.written) {
    const path = new Set();
    let cur = id, root = null;
    while (cur && !path.has(cur)) {
      if (rootOf.has(cur)) { root = rootOf.get(cur); break; }
      path.add(cur);
      const me = liveParent.get(cur);
      if (!me || me.deleted) break;
      const up = me.parent_id && liveParent.get(me.parent_id);
      if (!up || up.deleted) { root = cur; break; }
      cur = me.parent_id;
    }
    for (const n of path) rootOf.set(n, root);
    if (root) roots.add(root);
  }
  // Un task staccato diventa una radice nuova: il suo ramo si visita dopo.
  const queue = [...roots];
  for (let q = 0; q < queue.length; q++) {
    const rows = [taskRow.get(queue[q])];
    for (let i = 0; i < rows.length; i++) rows.push(...childRows.all(rows[i].id));
    const byId = new Map(rows.map((t) => [t.id, t])), cut = new Set();
    const underCut = (t) => { for (let p = t.parent_id; p && byId.has(p); p = byId.get(p).parent_id) if (cut.has(p)) return true; return false; };
    for (const { id, ...patch } of Model.treeFixes(rows[0], rows)) {
      const t = byId.get(id);
      if (underCut(t)) continue;
      if ('project_id' in patch && !movable(userId, t, patch.project_id, rows[0])) {
        fixTask(userId, id, { parent_id: null });
        cut.add(id);
        queue.push(id);
      } else fixTask(userId, id, patch);
    }
  }
}
// ── Sezioni: invarianti, spostamenti e cascate (B3 sez. 2-4 e 6; ticket #127) ──
const sectionRow = db.prepare('SELECT * FROM sections WHERE id = ?');
const activeCountQ = db.prepare('SELECT COUNT(*) AS n FROM sections WHERE project_id = ? AND deleted = 0 AND archived = 0 AND id != ?');
const activeCount = (pid, except = '') => activeCountQ.get(pid, except).n;
// Gli assegnati delle regole di una sezione sono solo persone che vedono il progetto.
function keepSectionAudience(row) {
  row.config = seenInRule(row.config, new Set(projectCan(row.project_id, 'assign') ? projectAudience(row.project_id) : [])) || row.config;
}
// La configurazione senza gli assegnati che non sono in who; null se non cambia.
function seenInRule(config, who) {
  const cfg = parseJson(config), a = cfg && cfg.rules && cfg.rules.assign;
  if (!a || !Array.isArray(a.to) || a.to.every((u) => who.has(u))) return null;
  a.to = a.to.filter((u) => who.has(u));
  if (!a.to.length && a.add) delete cfg.rules.assign;
  return JSON.stringify(cfg);
}
// Il task e i suoi discendenti passano al progetto pid (section_id resta a chi
// è radice). Chi li ha scritti e non vede pid li lascia al proprietario di pid.
function relocate(userId, rootId, pid) {
  const owner = projectOwner(pid), who = new Set(projectAudience(pid));
  const rows = [taskRow.get(rootId)];
  for (let i = 0; i < rows.length; i++) rows.push(...childRows.all(rows[i].id));
  for (const t of rows) {
    if (t.project_id === pid) continue;
    const patch = { project_id: pid };
    if (!who.has(t.user_id) && owner) patch.user_id = owner;
    fixTask(userId, t.id, patch);
  }
}
// Radice è chi non ha un padre vivo (ADR 0001). Vale per una query su tasks con nome t.
const ROOT = 'NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = t.parent_id AND p.deleted = 0)';
// Una sezione cambia progetto (sync o API): resta di chi la vede in P2, i suoi
// task seguono, e chi vedeva solo P1 la riceve come «non più visibile».
function afterSectionMove(userId, cur, row) {
  const to = new Set(projectAudience(row.project_id)), owner = projectOwner(row.project_id);
  if (owner && !to.has(sectionRow.get(row.id).user_id)) db.prepare('UPDATE sections SET user_id = ? WHERE id = ?').run(owner, row.id);
  const r = nextRev();
  for (const u of projectAudience(cur.project_id, true)) if (!to.has(u)) markGone(u, 'sections', row.id, r);
  for (const t of db.prepare(`SELECT id FROM tasks t WHERE section_id = ? AND ${ROOT} AND deleted = 0 AND project_id != ?`).all(row.id, row.project_id)) relocate(userId, t.id, row.project_id);
}
// Passata finale d'invarianti di un invio, dopo la riparazione dell'albero:
// 1. un sottotask non sta in una sezione; 2. una sezione eliminata (o che non
// esiste) libera i suoi task, che restano nel progetto «Senza sezione»;
// 3. una sezione di un altro progetto: se il task non ha cambiato progetto la
// sezione è stata spostata e il task la segue (se chi scrive può), altrimenti
// il task è uscito dal suo progetto e perde la sezione.
const kidsInSection = db.prepare('SELECT id FROM tasks WHERE parent_id = ? AND deleted = 0 AND section_id IS NOT NULL');
const hasParent = (t) => !!t.parent_id && taskRow.get(t.parent_id)?.deleted === 0;
const liveInSection = db.prepare('SELECT id FROM tasks WHERE section_id = ? AND deleted = 0');
function fixSections(userId) {
  const orphan = (id) => fixTask(userId, id, { section_id: null });
  for (const sid of batch.deletedSections) for (const t of liveInSection.all(sid)) orphan(t.id);
  for (const id of batch.written) {
    const t = taskRow.get(id);
    if (!t || t.deleted) continue;
    // Un padre che torna: i figli sono di nuovo sottotask.
    for (const k of kidsInSection.all(id)) orphan(k.id);
    if (!t.section_id) continue;
    if (hasParent(t)) { orphan(id); continue; }
    const s = sectionRow.get(t.section_id);
    if (!s || s.deleted) { orphan(id); continue; }
    if (s.project_id === t.project_id) continue;
    const was = batch.prev.get(id);
    if (was !== undefined && was !== t.project_id) orphan(id);
    // Un task di un altro non si porta via dove chi l'ha scritto non lo vede (come in upsert).
    else if (was !== undefined && t.user_id !== userId && !projectAudience(s.project_id).includes(t.user_id)) orphan(id);
    else if (projectRight(userId, s.project_id) >= 2) relocate(userId, id, s.project_id);
    else orphan(id);
  }
}
// Chi dipendeva da task eliminati non li aspetta più.
const depsRows = db.prepare('SELECT id, deps FROM tasks WHERE deps IS NOT NULL AND deleted = 0');
const setDeps = db.prepare('UPDATE tasks SET deps = ?, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?');
function purgeDeps(gone) {
  if (!gone.size) return;
  for (const t of depsRows.all()) {
    const d = Plan.clean(t.deps, t.id), n = d.filter((x) => !gone.has(x));
    if (n.length !== d.length) setDeps.run(n.length ? JSON.stringify(n) : null, Date.now(), nextRev(), t.id);
  }
}
// Progetto eliminato (B3 sez. 3): vanno con lui i suoi sottoprogetti, sezioni e task;
// gli eventi restano, personali. Chi vedeva quelle righe riceve la cancellazione
// anche se il progetto non lo raggiunge più. Si chiama a fine invio, così un
// app vecchia che ha prima spostato i task altrove non li perde.
const delSub = db.prepare('UPDATE projects SET deleted = 1, updated_at = MAX(updated_at + 1, @at), rev = @rev WHERE id = @id AND deleted = 0');
const delSec = db.prepare('UPDATE sections SET deleted = 1, updated_at = MAX(updated_at + 1, @at), rev = @rev WHERE id = @id');
const delTask = db.prepare('UPDATE tasks SET deleted = 1, updated_at = MAX(updated_at + 1, @at), rev = @rev WHERE id = @id');
const detachEvent = db.prepare('UPDATE events SET project_id = NULL, updated_at = MAX(updated_at + 1, @at), rev = @rev WHERE id = @id');
const sectionsOf = db.prepare('SELECT id FROM sections WHERE project_id = ? AND deleted = 0');
const tasksOf = db.prepare('SELECT id FROM tasks WHERE project_id = ? AND deleted = 0');
const deletedIn = Object.fromEntries(['sections', 'tasks'].map((t) => [t, db.prepare(`SELECT id FROM ${t} WHERE project_id = ? AND deleted = 1`)]));
const eventsOf = db.prepare('SELECT id, user_id FROM events WHERE project_id = ?');
const subsOf = db.prepare('SELECT id, user_id FROM projects WHERE parent_id = ? AND deleted = 0');
// Nel cestino con la madre ne esce; se ce l'aveva messo il suo proprietario ci resta.
const rise = db.prepare('UPDATE projects SET parent_id = NULL, trashed_at = CASE WHEN trashed_at = @trashed THEN NULL ELSE trashed_at END, updated_at = MAX(updated_at + 1, @at), rev = @rev WHERE id = @id');
// Quello che va via con un progetto, lui per primo.
function takeFamily(pid, at, rev) {
  const { user_id: owner, trashed_at: trashed } = db.prepare('SELECT user_id, trashed_at FROM projects WHERE id = ?').get(pid);
  // Il sottoprogetto di un altro non è di chi elimina: sale in cima, con quello che contiene.
  const ids = [pid], others = [];
  for (let i = 0; i < ids.length; i++) for (const p of subsOf.all(ids[i])) {
    if (p.user_id !== owner) others.push(p.id);
    else if (!ids.includes(p.id)) ids.push(p.id);
  }
  if (others.length) reshare(others, () => { for (const id of others) rise.run({ at, rev, id, trashed }); });
  return ids;
}
// Mette in dead i task eliminati: chi dipendeva da loro lo sistema purgeDeps, una volta per tutti.
function cascadeProject(pid, dead) {
  const at = Date.now(), rev = nextRev(), ids = takeFamily(pid, at, rev);
  for (const p of ids) {
    const who = projectAudience(p, true);
    const gone = (kind, id) => { for (const u of who) markGone(u, kind, id, rev); };
    if (p === pid) gone('projects', p);
    else if (delSub.run({ at, rev, id: p }).changes) gone('projects', p);
    // Le righe eliminate nello stesso invio, prima del progetto: chi era dentro
    // non vede più il progetto, e senza questo non saprebbe della cancellazione.
    for (const kind of ['sections', 'tasks']) for (const x of deletedIn[kind].all(p)) gone(kind, x.id);
    for (const x of sectionsOf.all(p)) { delSec.run({ at, rev, id: x.id }); gone('sections', x.id); }
    for (const x of tasksOf.all(p)) { delTask.run({ at, rev, id: x.id }); gone('tasks', x.id); dead.add(x.id); }
    for (const e of eventsOf.all(p)) {
      detachEvent.run({ at, rev, id: e.id });
      for (const u of who) if (u !== e.user_id) markGone(u, 'events', e.id, rev);
    }
  }
}
function descendants(pid) {
  return db.prepare(`WITH RECURSIVE d(id, n) AS (SELECT id, 0 FROM projects WHERE parent_id = ? UNION SELECT c.id, d.n + 1 FROM projects c JOIN d ON c.parent_id = d.id WHERE d.n < 10)
    SELECT DISTINCT id FROM d`).all(pid).map((r) => r.id);
}
const canAccessProject = (userId, pid) => !!pid && !!db.prepare(`SELECT 1 WHERE ? IN ${MINE_OR_SHARED}`).get(pid, { u: userId });
// Permesso su un progetto: 0 nessuno, 1 lettura, 2 scrittura, 3 admin, 4 proprietario.
const ROLES = ['read', 'write', 'admin'];
const RANK = { read: 1, write: 2, admin: 3 };
const roleName = (r) => ['', 'read', 'write', 'admin', 'owner'][r] || '';
const cleanRole = (r, def = 'write') => (ROLES.includes(r) ? r : def);
// Vale il permesso più alto sul progetto o su una delle sue madri.
function projectRight(userId, pid) {
  if (!pid) return 0;
  // In arrivo è solo di chi lo possiede, senza madri né condivisioni (E1, #81).
  const inbox = inboxOwner(pid);
  if (inbox) return inbox === userId ? 4 : 0;
  let r = 0;
  for (const a of ancestors(pid)) r = Math.max(r, directRight(userId, a));
  return r;
}
function directRight(userId, pid) {
  const p = db.prepare('SELECT user_id FROM projects WHERE id = ? AND deleted = 0').get(pid);
  if (!p) return 0;
  if (p.user_id === userId) return 4;
  let r = RANK[db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(pid, userId)?.role] || 0;
  for (const t of db.prepare(`SELECT pt.role FROM project_teams pt JOIN team_members tm ON tm.team_id = pt.team_id
    WHERE pt.project_id = ? AND tm.user_id = ?`).all(pid, userId)) r = Math.max(r, RANK[t.role] || 0);
  return r;
}
// Da dove una persona vede un progetto, dal permesso più alto: direct (di persona), team o
// parent (un progetto padre, che chi legge può non vedere: allora senza nome).
function accessSources(userId, pid, viewer) {
  const out = [];
  for (const a of ancestors(pid)) {
    if (a !== pid) {
      const r = directRight(userId, a);
      if (r) out.push({ role: roleName(r), parent: canAccessProject(viewer, a) ? db.prepare('SELECT name FROM projects WHERE id = ?').get(a).name : null });
      continue;
    }
    if (projectOwner(pid) === userId) out.push({ role: 'owner', direct: 1 });
    const m = db.prepare('SELECT role FROM project_members WHERE project_id = ? AND user_id = ?').get(pid, userId);
    if (m) out.push({ role: m.role, direct: 1 });
    for (const t of db.prepare(`SELECT t.name, pt.role FROM project_teams pt JOIN teams t ON t.id = pt.team_id JOIN team_members tm ON tm.team_id = t.id
      WHERE pt.project_id = ? AND tm.user_id = ? ORDER BY t.name`).all(pid, userId)) out.push({ role: t.role, team: t.name });
  }
  const rank = (x) => RANK[x.role] || 4;
  return out.sort((a, b) => rank(b) - rank(a));
}
const projectPeople = (pid, viewer) => projectAudience(pid).map((u) => ({ ...personOf(u), from: accessSources(u, pid, viewer) }));
// Chi vede i task di un progetto: il proprietario, i membri e i membri dei team.
// Il primo è il proprietario del progetto (lo usa exportSnapshot in backup.js).
function projectAudience(pid, withDeleted = false) {
  if (!pid) return [];
  const chain = ancestors(pid, withDeleted);
  if (!chain.length) return [];
  return [...new Set(chain.flatMap((a) => directAudience(a)))];
}
function directAudience(pid) {
  const p = db.prepare('SELECT user_id FROM projects WHERE id = ?').get(pid);
  if (!p) return [];
  return [...new Set([p.user_id,
    ...db.prepare('SELECT user_id FROM project_members WHERE project_id = ?').all(pid).map((r) => r.user_id),
    ...db.prepare('SELECT tm.user_id FROM project_teams pt JOIN team_members tm ON tm.team_id = pt.team_id WHERE pt.project_id = ?').all(pid).map((r) => r.user_id)])];
}
const markGone = (userId, kind, id, rev) => db.prepare(`INSERT INTO gone (user_id, kind, id, rev) VALUES (?, ?, ?, ?)
  ON CONFLICT(user_id, kind, id) DO UPDATE SET rev = excluded.rev`).run(userId, kind, id, rev);
// La riga torna al client con un rev nuovo: serve quando il server rifiuta
// una modifica (sola lettura), così il dispositivo riprende quella giusta.
const bump = (table, id) => db.prepare(`UPDATE ${table} SET rev = ? WHERE id = ?`).run(nextRev(), id);

// ── Promemoria personali (#251, #256; ADR 0019) ──
const remindersOf = db.prepare('SELECT * FROM reminders WHERE task_id = ? AND deleted = 0');
const myReminders = db.prepare('SELECT * FROM reminders WHERE task_id = ? AND user_id = ?');
const dropReminder = db.prepare('UPDATE reminders SET deleted = 1, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?');
// I task chiusi o eliminati non contano: non avvisano, e i loro promemoria restano. In un
// invio si conta una volta per persona, poi si aggiungono le righe scritte (upsert).
const reminderCount = db.prepare(`SELECT COUNT(*) AS n FROM reminders r JOIN tasks t ON t.id = r.task_id
  WHERE r.user_id = ? AND r.deleted = 0 AND t.deleted = 0 AND t.status != 'done'`);
function remindersFor(userId) {
  if (!batch) return reminderCount.get(userId).n;
  if (!batch.reminders.has(userId)) batch.reminders.set(userId, reminderCount.get(userId).n);
  return batch.reminders.get(userId);
}
// Chi vede un task, anche eliminato: in un progetto chi vede il progetto, fuori chi l'ha creato.
const taskViewers = (t) => new Set(projectOwner(t.project_id) ? projectAudience(t.project_id) : [t.user_id]);
// Una persona non vede più il task: i suoi promemoria si eliminano. heir: chi riceve al
// suo posto, con un promemoria solo e se non ne ha già.
function leaveReminders(taskId, userId, heir) {
  const rows = remindersOf.all(taskId), mine = rows.filter((r) => r.user_id === userId);
  for (const r of mine) dropReminder.run(Date.now(), nextRev(), r.id);
  if (!mine.length || !heir || heir === userId || rows.some((r) => r.user_id === heir)) return;
  const r = { ...Model.heirReminder(taskRow.get(taskId), mine), id: crypto.randomUUID(), user_id: heir, created_by: heir, updated_at: Date.now() };
  const cols = ['id', 'user_id', 'rev', ...REMINDER_COLS];
  db.prepare(`INSERT INTO reminders (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((c) => (c === 'rev' ? nextRev() : r[c])));
}
// È cambiato chi vede il task. inherit: qualcuno è uscito o il task è passato a un
// altro, e chi ora ne risponde eredita l'avviso; con un semplice spostamento no.
function settleReminders(taskId, inherit) {
  const rows = remindersOf.all(taskId);
  if (!rows.length) return;
  const t = taskRow.get(taskId), who = taskViewers(t), heir = inherit ? projectOwner(t.project_id) ?? t.user_id : null;
  for (const u of new Set(rows.map((r) => r.user_id))) if (!who.has(u)) leaveReminders(taskId, u, heir);
}
// In un invio si guarda alla fine: il server può ancora riportare il task dov'era.
function audienceChanged(taskId, inherit) {
  if (batch) batch.moved.set(taskId, inherit || !!batch.moved.get(taskId));
  else settleReminders(taskId, inherit);
}

// Quello che una persona ha creato in un progetto passa al proprietario: chi
// esce dal progetto non se lo porta via (docs/adr/0012-chi-lascia-un-progetto.md).
function handOver(pid, from, owner) {
  // Il calendario collegato di un evento è di chi l'aveva, non di chi lo riceve. Della sua
  // riunione restano gli invitati, senza risposte; di quella di un altro no.
  const release = db.prepare('UPDATE events SET calendar = NULL, attendees = ? WHERE id = ?');
  for (const e of db.prepare('SELECT id, attendees FROM events WHERE project_id = ? AND user_id = ? AND (calendar IS NOT NULL OR attendees IS NOT NULL)').all(pid, from)) {
    release.run(packAttendees(Model.isGuest(e) ? [] : Model.cleanAttendees(Model.guestsOf(e).map(({ response, ...a }) => a))), e.id);
  }
  for (const t of ['tasks', 'events', 'sections']) db.prepare(`UPDATE ${t} SET user_id = ? WHERE project_id = ? AND user_id = ?`).run(owner, pid, from);
  db.prepare('UPDATE attachments SET user_id = ? WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE project_id = ?)').run(owner, from, pid);
}
// Un sottoprogetto di un altro esce dalla madre: il proprietario della madre non
// è stato tolto, quindi si riprende i suoi task, nel suo In arrivo, e i suoi eventi.
function takeBack(pid, userId, audience) {
  const now = Date.now();
  const ids = (t) => db.prepare(`SELECT id FROM ${t} WHERE project_id = ? AND user_id = ? AND deleted = 0`).all(pid, userId).map((x) => x.id);
  const tasks = new Set(ids('tasks')), events = ids('events');
  // Un sottotask non resta appeso a un padre finito dall'altra parte.
  for (const c of db.prepare('SELECT id, parent_id FROM tasks WHERE project_id = ? AND parent_id IS NOT NULL').all(pid)) {
    if (tasks.has(c.id) !== tasks.has(c.parent_id)) db.prepare('UPDATE tasks SET parent_id = NULL, updated_at = ?, rev = ? WHERE id = ?').run(now, nextRev(), c.id);
  }
  for (const id of tasks) {
    db.prepare('UPDATE tasks SET project_id = ?, section_id = NULL, assignees = NULL, assigned_by = NULL, updated_at = ?, rev = ? WHERE id = ?').run(ensureInbox(userId), now, nextRev(), id);
    db.prepare('UPDATE attachments SET user_id = ? WHERE task_id = ?').run(userId, id);
  }
  for (const id of events) db.prepare('UPDATE events SET project_id = NULL, updated_at = ?, rev = ? WHERE id = ?').run(now, nextRev(), id);
  for (const u of audience) {
    if (u === userId || !getUser(u)) continue;
    for (const id of tasks) markGone(u, 'tasks', id, nextRev());
    for (const id of events) markGone(u, 'events', id, nextRev());
  }
  for (const id of tasks) audienceChanged(id, false);
}
// All'avvio, dopo repairOrphans: righe rimaste in un progetto che nel database
// non c'è proprio più. Le lasciava deleteUser, che cancellava anche il progetto
// (docs/adr/0016-eredita-dei-progetti.md). Ripara quello che c'è, poi non fa nulla.
function repairMissing() {
  return db.transaction(() => {
    const now = Date.now();
    const lost = (t, col) => db.prepare(`SELECT * FROM ${t} x WHERE deleted = 0 AND ${col} IS NOT NULL AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.id = x.${col})`).all();
    const projects = lost('projects', 'parent_id'), tasks = lost('tasks', 'project_id'), events = lost('events', 'project_id'), sections = lost('sections', 'project_id');
    if (!projects.length && !tasks.length && !events.length && !sections.length) return 0;
    for (const p of projects) db.prepare('UPDATE projects SET parent_id = NULL, updated_at = ?, rev = ? WHERE id = ?').run(now, nextRev(), p.id);
    for (const t of tasks) db.prepare('UPDATE tasks SET project_id = ?, section_id = NULL, assignees = NULL, assigned_by = NULL, updated_at = ?, rev = ? WHERE id = ?').run(ensureInbox(t.user_id), now, nextRev(), t.id);
    for (const t of tasks) db.prepare('UPDATE attachments SET user_id = ? WHERE task_id = ?').run(t.user_id, t.id);
    for (const e of events) db.prepare('UPDATE events SET project_id = NULL, updated_at = ?, rev = ? WHERE id = ?').run(now, nextRev(), e.id);
    for (const x of sections) delSec.run({ at: now, rev: nextRev(), id: x.id });
    // Fuori dal progetto ognuno vede solo i suoi: un sottotask non resta appeso al padre di un altro.
    const ids = new Set(tasks.map((t) => t.id));
    for (const c of db.prepare('SELECT c.id, c.parent_id FROM tasks c JOIN tasks p ON p.id = c.parent_id WHERE c.deleted = 0 AND c.user_id != p.user_id').all()) {
      if (ids.has(c.id) || ids.has(c.parent_id)) db.prepare('UPDATE tasks SET parent_id = NULL, updated_at = ?, rev = ? WHERE id = ?').run(now, nextRev(), c.id);
    }
    // Resta l'elenco con i valori di prima, per poter rimettere a posto a mano un caso sbagliato.
    setSetting(`senza-progetto:${now}`, JSON.stringify({
      projects: projects.map((p) => ({ id: p.id, parent_id: p.parent_id })),
      tasks: tasks.map((t) => ({ id: t.id, project_id: t.project_id, section_id: t.section_id, parent_id: t.parent_id, assignees: t.assignees })),
      events: events.map((e) => ({ id: e.id, project_id: e.project_id })),
      sections: sections.map((x) => ({ id: x.id, project_id: x.project_id })),
    }));
    console.log(`[raptor] progetti che non ci sono più: ${projects.length} sottoprogetti portati in cima, ${tasks.length} task passati in In arrivo, ${events.length} eventi rimasti senza progetto, ${sections.length} sezioni eliminate`);
    return projects.length + tasks.length + events.length + sections.length;
  })();
}
// Le persone che hanno messo qualcosa in un progetto di un altro.
const AUTHORS = `SELECT user_id, project_id FROM tasks UNION SELECT user_id, project_id FROM events
  UNION SELECT user_id, project_id FROM sections UNION SELECT a.user_id, t.project_id FROM attachments a JOIN tasks t ON t.id = a.task_id`;
// All'avvio: chi era già stato tolto da un progetto prima di questa regola.
function repairLeft() {
  return db.transaction(() => {
    const seen = new Map();
    const sees = (u, pid) => {
      if (!seen.has(u)) seen.set(u, new Set(db.prepare(`SELECT id FROM projects WHERE id IN ${MINE_OR_SHARED}`).all({ u }).map((r) => r.id)));
      return seen.get(u).has(pid);
    };
    const left = db.prepare(`SELECT x.user_id AS u, x.project_id AS pid, p.user_id AS owner FROM (${AUTHORS}) x
      JOIN projects p ON p.id = x.project_id AND p.deleted = 0 WHERE x.user_id != p.user_id`).all().filter((x) => !sees(x.u, x.pid));
    const moved = [];
    for (const { u, pid, owner } of left) {
      const r = nextRev();
      const m = { user: u, project: pid, owner };
      for (const t of ['tasks', 'events']) {
        m[t] = db.prepare(`SELECT id FROM ${t} WHERE project_id = ? AND user_id = ?`).all(pid, u).map((x) => x.id);
        for (const id of m[t]) { markGone(u, t, id, r); bump(t, id); }
      }
      handOver(pid, u, owner);
      moved.push(m);
      console.log(`[raptor] progetto ${pid}: ${m.tasks.length} task e ${m.events.length} eventi dell'utente ${u}, che non lo vede più, passano al proprietario (utente ${owner})`);
    }
    // Resta l'elenco, per poter rimettere a posto a mano un caso sbagliato.
    if (moved.length) setSetting(`uscite:${Date.now()}`, JSON.stringify(moved));
    return new Set(left.map((x) => x.u)).size;
  })();
}

// Chi non vede più un progetto esce dagli assegnati dei suoi task e dalle regole
// «assegna a» delle sue sezioni (ADR 0012). who: chi lo vede. updated_at resta com'è:
// non è una modifica di qualcuno, e quelle in coda senza rete devono ancora valere.
// Torna le righe com'erano.
function dropUnseen(pid, who) {
  const was = { tasks: [], sections: [] };
  for (const t of db.prepare('SELECT id, assignees, assigned_by FROM tasks WHERE project_id = ? AND assignees IS NOT NULL').all(pid)) {
    const prev = cleanAssignees(t.assignees), next = prev.filter((u) => who.has(u));
    if (next.length === prev.length) continue;
    db.prepare('UPDATE tasks SET assignees = ?, assigned_by = ?, rev = ? WHERE id = ?').run(next.length ? JSON.stringify(next) : null, next.length ? t.assigned_by : null, nextRev(), t.id);
    was.tasks.push(t);
  }
  for (const x of db.prepare("SELECT id, config FROM sections WHERE project_id = ? AND config LIKE '%assign%'").all(pid)) {
    const config = seenInRule(x.config, who);
    if (!config) continue;
    db.prepare('UPDATE sections SET config = ?, rev = ? WHERE id = ?').run(config, nextRev(), x.id);
    was.sections.push(x);
  }
  return was;
}
// All'avvio, dopo repairLeft: chi era uscito prima di questa regola. Ripetibile.
function repairAssigned() {
  return db.transaction(() => {
    const fixed = [];
    for (const { pid } of db.prepare(`SELECT id AS pid FROM projects WHERE deleted = 0 AND (id IN (SELECT project_id FROM tasks WHERE assignees IS NOT NULL)
      OR id IN (SELECT project_id FROM sections WHERE config LIKE '%assign%'))`).all()) {
      const was = dropUnseen(pid, new Set(projectAudience(pid)));
      if (was.tasks.length || was.sections.length) fixed.push({ project: pid, ...was });
    }
    // Resta l'elenco con i valori di prima, per poter rimettere a posto a mano un caso sbagliato.
    if (fixed.length) setSetting(`assegnati-usciti:${Date.now()}`, JSON.stringify(fixed));
    return fixed.reduce((n, x) => n + x.tasks.length + x.sections.length, 0);
  })();
}

// Cambia chi vede uno o più progetti (condivisioni, team, utenti eliminati):
// chi perde l'accesso riceve le righe come «non più visibili», chi lo
// acquista le riceve tutte al prossimo sync, gli altri il nuovo permesso.
function reshare(pids, fn) {
  const before = audiencesOf(pids);
  const out = fn();
  applyReshare(before);
  return out;
}
// Chi vede ognuno dei progetti (e dei loro sottoprogetti) adesso; in «owners»
// i proprietari del progetto e delle sue madri.
function audiencesOf(pids) {
  const all = [...new Set(pids.filter(Boolean).flatMap((p) => [p, ...descendants(p)]))];
  const ownerOf = db.prepare('SELECT user_id FROM projects WHERE id = ?');
  return new Map(all.map((p) => [p, Object.assign(new Set(projectAudience(p, true)), { owners: new Set(ancestors(p, true).map((a) => ownerOf.get(a)?.user_id)) })]));
}
function applyReshare(before) {
  const r = nextRev();
  for (const pid of before.keys()) {
    const after = new Set(projectAudience(pid, true));
    const owner = projectOwner(pid);
    // In un invio a fine invio: i task che arrivano dopo possono ancora citare chi è uscito.
    if ([...before.get(pid)].some((u) => !after.has(u))) { if (batch) batch.unseen.add(pid); else dropUnseen(pid, after); }
    for (const u of before.get(pid)) {
      if (after.has(u) || !getUser(u)) continue;
      if (owner && before.get(pid).owners.has(u)) takeBack(pid, u, new Set([...before.get(pid), ...after]));
      if (owner) handOver(pid, u, owner);
      markGone(u, 'projects', pid, r);
      for (const t of db.prepare('SELECT id FROM tasks WHERE project_id = ? AND user_id != ?').all(pid, u)) markGone(u, 'tasks', t.id, r);
      for (const e of db.prepare('SELECT id FROM events WHERE project_id = ? AND user_id != ?').all(pid, u)) markGone(u, 'events', e.id, r);
      for (const x of db.prepare('SELECT id FROM sections WHERE project_id = ?').all(pid)) markGone(u, 'sections', x.id, r);
    }
    for (const u of after) {
      if (before.get(pid).has(u)) continue;
      db.prepare(`DELETE FROM gone WHERE user_id = ? AND (id = ? OR id IN (SELECT id FROM tasks WHERE project_id = ?)
        OR id IN (SELECT id FROM events WHERE project_id = ?)
        OR id IN (SELECT id FROM sections WHERE project_id = ?))`).run(u, pid, pid, pid, pid);
    }
    for (const t of ['projects', 'tasks', 'events', 'sections']) db.prepare(`UPDATE ${t} SET rev = ? WHERE ${t === 'projects' ? 'id' : 'project_id'} = ?`).run(r, pid);
    for (const t of db.prepare('SELECT DISTINCT t.id FROM tasks t JOIN reminders r ON r.task_id = t.id AND r.deleted = 0 WHERE t.project_id = ?').all(pid)) audienceChanged(t.id, true);
  }
}

// ── Conflitti ────────────────────────────────────────────────
// Il client manda, con la riga, la versione da cui era partito (_base). Il
// server unisce campo per campo: quello che ha cambiato solo il client passa,
// quello che ha cambiato solo un altro dispositivo resta. Se entrambi hanno
// cambiato lo stesso campo vince la modifica più recente, e il client riceve
// il conflitto per poter scegliere l'altra.
// Con _base può mandare _sent: le versioni partite senza sapere com'è finita
// (ADR 0018). bases le comprende tutte: un campo che qui vale come in una di
// quelle non l'ha cambiato un altro.
const DERIVED = new Set(['completed_at', 'last_done_at', 'created_at', 'updated_at', 'position', 'view', ...Model.REMINDER_STATE]);
const same = (a, b) => (a ?? null) === (b ?? null) || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
// Un orologio avanti di ore non deve bloccare la riga per tutti gli altri.
const MAX_SKEW = 5 * 60 * 1000;
const taskBranch = (id) => db.prepare(`WITH RECURSIVE b(id) AS (SELECT id FROM tasks WHERE parent_id = ? AND deleted = 0
  UNION SELECT c.id FROM tasks c JOIN b ON c.parent_id = b.id WHERE c.deleted = 0) SELECT id FROM b`).all(id).map((r) => r.id);
// Persona per persona: ognuna c'è o non c'è, quindi due modifiche non si contraddicono mai
// (ADR 0012). null se insieme superano il massimo: allora è un conflitto come gli altri.
function mergeAssignees(mine, theirs, bases) {
  const [m, t, ...from] = [mine, theirs, ...bases].map(cleanAssignees);
  const all = [...new Set([...t, ...m])].filter((u) => (from.every((b) => b.includes(u) === m.includes(u)) ? t : m).includes(u));
  return all.length > MAX_ASSIGNEES ? null : all;
}
function merge3(table, cols, cur, row, bases, out) {
  const [base] = bases;
  const mineNewer = row.updated_at >= cur.updated_at;
  const merged = { id: row.id };
  let mineTouched = false;
  // Ricorrenza, durata, quando e stato di un promemoria si uniscono per gruppi: i campi dipendono tra loro.
  const groups = [Model.REPEAT_FIELDS, Model.DURATION_FIELDS, Model.REMINDER_WHEN, Model.REMINDER_STATE].map((fields) => fields.filter((c) => cols.includes(c))).filter((fields) => fields.length);
  for (const fields of groups) {
    const all = (a, b) => fields.every((c) => same(a[c], b[c]));
    const mineChanged = !bases.every((b) => all(row, b)), theirsChanged = !bases.some((b) => all(cur, b));
    const from = !mineChanged ? cur : !theirsChanged || all(cur, row) || mineNewer ? row : cur;
    for (const c of fields) merged[c] = from[c];
    if (mineChanged) {
      mineTouched = true;
      if (theirsChanged && !all(cur, row) && !DERIVED.has(fields[0])) {
        const values = (r) => Object.fromEntries(fields.map((c) => [c, r[c]]));
        out.push({ kind: table, id: row.id, field: fields[0], mine: values(row), theirs: values(cur), kept: mineNewer ? 'mine' : 'theirs' });
      }
    }
  }
  for (const c of cols) {
    if (groups.some((fields) => fields.includes(c))) continue;
    const mine = row[c], theirs = cur[c];
    if (bases.every((b) => same(mine, b[c]))) merged[c] = theirs;
    else if (bases.some((b) => same(theirs, b[c])) || same(theirs, mine)) { merged[c] = mine; mineTouched = true; }
    else {
      mineTouched = true;
      const all = table === 'tasks' && c === 'assignees' ? mergeAssignees(mine, theirs, bases.map((b) => b[c])) : null;
      if (all) { merged[c] = all.length ? JSON.stringify(all) : null; continue; }
      merged[c] = mineNewer ? mine : theirs;
      if (!DERIVED.has(c)) out.push({ kind: table, id: row.id, field: c, mine, theirs, kept: mineNewer ? 'mine' : 'theirs' });
    }
  }
  // Cancellato altrove mentre qui lo si modificava: resta cancellato, ma lo si dice.
  if (cur.deleted && !row.deleted && same(base.deleted, 0) && mineTouched && !out.some((x) => x.id === row.id && x.field === 'deleted')) {
    out.push({ kind: table, id: row.id, field: 'deleted', mine: 0, theirs: 1, kept: 'theirs' });
  }
  merged.updated_at = Math.max(row.updated_at, cur.updated_at) + 1;
  return merged;
}

const ADMIN_COLS = new Set(['name', 'color', 'parent_id', 'position', 'description', 'status', 'target_date', 'archived_at']);
// Calendario, invitati e campi bloccati di un evento (ADR 0020). La sincronizzazione
// dei calendari (batch.external) scrive tutto; un dispositivo no. Vero se si è tolta
// una modifica che non poteva fare.
const EVENT_NEW = { calendar: null, busy: 1, attendees: null, meeting_url: null };
const calLink = db.prepare('SELECT provider, readonly FROM cal_links WHERE user_id = ? AND provider = ?');
const calRemote = db.prepare("SELECT 1 FROM cal_map WHERE user_id = ? AND event_id = ? AND origin = 'remote'");
const calSent = db.prepare('SELECT 1 FROM cal_map WHERE user_id = ? AND event_id = ? AND provider = ?');
// Il blocco di un evento lo decide il calendario di chi lo possiede; per gli altri vale
// come di sola lettura: nemmeno la risposta e l'eliminazione sono loro.
const lockOf = (e, userId) => { const lock = e && !e.deleted ? Model.eventLock(e, e.calendar && calLink.get(e.user_id, e.calendar)) : null; return lock && e.user_id !== userId ? 'readonly' : lock; };
function keepEventSource(userId, cur, row, bases) {
  const keep = (c, v) => { row[c] = v; for (const b of bases) b[c] = v; };
  for (const [c, empty] of Object.entries(EVENT_NEW)) {
    if (row[c] === undefined) keep(c, cur ? cur[c] : empty);
    for (const b of bases) if (b[c] === undefined) b[c] = cur ? cur[c] : empty;
  }
  if (batch?.external) return false;
  // Il calendario e gli invitati sono di chi possiede l'evento: agli altri non si mandano.
  if (cur && cur.user_id !== userId) { keep('calendar', cur.calendar); keep('attendees', cur.attendees); }
  const link = (key) => (key ? calLink.get(userId, key) : null), lock = lockOf(cur, userId);
  if (lock) {
    const free = [...Model.LOCK_FIELDS[lock], 'created_at', 'updated_at'];
    const stuck = EVENT_COLS.filter((c) => !free.includes(c) && !same(row[c], cur[c]));
    // Quello che il dispositivo non ha toccato non è una modifica rifiutata: era solo indietro.
    const tried = stuck.some((c) => c !== 'attendees' && !bases.some((b) => same(row[c], b[c])));
    for (const c of stuck) keep(c, cur[c]);
    return tried;
  }
  if (cur && cur.user_id !== userId) return false;
  // Persone aggiunte e tolte rispetto a quello che il dispositivo aveva ricevuto: una
  // risposta arrivata intanto non annulla l'invito a qualcun altro, e viceversa.
  const [base] = bases, key = (a) => a.email.toLowerCase();
  let asked = Model.attendeesOf(row);
  if (cur && base) {
    const had = new Set(Model.attendeesOf(base).map(key)), now = new Set(asked.map(key)), there = Model.attendeesOf(cur);
    asked = [...there.filter((a) => now.has(key(a)) || !had.has(key(a))).map((a) => asked.find((x) => key(x) === key(a)) || a), ...asked.filter((a) => !had.has(key(a)) && !there.some((x) => key(x) === key(a)))];
  }
  // Un invito ripristinato resta l'invito che era, anche se dentro c'è solo chi l'ha mandato.
  const want = cur && Model.isGuest(cur) ? cur.attendees : packAttendees(Model.mergeAttendees(asked, cur?.attendees));
  for (const b of bases) b.attendees = cur ? cur.attendees : want;
  row.attendees = want;
  // In un calendario in sola lettura non si mette niente; un evento arrivato da fuori ne ha sempre uno.
  if (row.calendar !== (cur?.calendar ?? null) && (link(row.calendar)?.readonly || (!row.calendar && calRemote.get(userId, row.id))
    || (cur?.calendar && !Model.canMoveTo(cur, row.calendar) && calSent.get(userId, row.id, cur.calendar)))) { keep('calendar', cur?.calendar ?? null); return true; }
  return false;
}
// place (solo tasks): la posizione la decide la regola d'inserimento (keepOrPlace),
// dopo i permessi e sulla riga già unita a quella salvata.
// rejected (solo ripristino di una copia): le righe rifiutate si elencano qui
// invece di finire altrove in silenzio.
function upsert(table, cols, userId, row, base = null, conflicts = [], notices = null, place = false, rejected = null, sent = []) {
  // Riga nuova mai toccata dopo l'invio: le versioni partite sono tutte uguali a questa e non
  // dicono da dove viene quella del server, che può essere più vecchia. Vale la più recente.
  const bases = base ? [base, ...sent] : sent.some((b) => cols.some((c) => c !== 'updated_at' && !same(b[c], row[c]))) ? sent : [];
  const ahead = row.updated_at > Date.now() + MAX_SKEW;
  row.updated_at = Math.min(row.updated_at, Date.now() + MAX_SKEW);
  const cur = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id);
  // Permessi (come Vikunja): sola lettura non cambia nulla, scrittura
  // modifica i task e gli eventi del progetto, admin anche nome, colore,
  // posto, descrizione, stato e archivio. Eliminare un progetto (e metterlo
  // nel cestino) resta del proprietario. Le sveglie sono personali.
  const denied = (refresh = true, why = {}) => {
    if (cur && refresh) bump(table, cur.id);
    // In un sync normale (batch.denied) il dispositivo lo dice a chi aveva scritto.
    (rejected || batch?.denied)?.push({ kind: table, id: row.id, ...why });
    return false;
  };
  let reparent = null, resend = false, added = null;
  if (table === 'alarms' || table === 'filters') {
    if (cur && cur.user_id !== userId) return denied(false);
  } else if (table === 'reminders') {
    // Lo vede chi vede il task; lo scrive chi lo riceve o chi l'ha messo. Basta la
    // lettura per i propri; per avvisare un altro serve poter scrivere nel progetto.
    // Persona, autore e task non cambiano più.
    const t = taskRow.get(cur ? cur.task_id : row.task_id), who = t && taskViewers(t);
    if (!who || !who.has(userId)) return denied(false);
    if (cur && cur.user_id !== userId && (rejected || cur.created_by !== userId)) return denied();
    row.user_id = cur ? cur.user_id : row.user_id ?? userId;
    row.created_by = cur ? cur.created_by : userId;
    if (cur) row.task_id = cur.task_id;
    for (const b of bases) { b.created_by = row.created_by; b.task_id = row.task_id; }
    if (!who.has(row.user_id)) return denied(false);
    if (row.user_id !== userId && !row.deleted && projectRight(userId, t.project_id) < 2) return denied();
    // Quello che un telefono ha convertito dai campi vecchi passa sempre, come nella migrazione:
    // l'id è uno per task e persona, e vale solo la prima volta.
    const converted = !cur && userId === row.user_id && row.id === Model.reminderId(t.id, userId);
    // Uno eliminato altrove resta eliminato (merge3): non è una riga in più.
    if (!row.deleted && (!cur || (cur.deleted && !(bases.length && bases.every((b) => !b.deleted))))) {
      if (!converted && !rejected && remindersFor(row.user_id) >= Model.MAX_REMINDERS) return denied(false, { limit: Model.MAX_REMINDERS });
      added = t;
    }
  } else if (table === 'projects') {
    if (cur && cur.user_id !== userId) {
      const r = projectRight(userId, cur.id);
      // Eliminare il progetto di un altro non si può, qualunque sia il permesso.
      if (row.deleted && !cur.deleted) batch?.revive.push([cur.id, ahead ? 0 : row.updated_at]);
      if (r < (rejected ? 3 : 2)) return denied();
      const locked = cols.filter((c) => c !== 'updated_at' && c !== 'view' && !(r >= 3 && ADMIN_COLS.has(c)) && !same(row[c], cur[c]));
      if (locked.length) {
        resend = true; // riprende la riga com'è qui, o i suoi dati non sarebbero più quelli degli altri
        // Il posto torna senza dirlo: riordinando i propri, l'app rinumera anche i progetti vicini.
        if (!rejected && bases.length && locked.some((c) => c !== 'position' && !bases.some((b) => same(row[c], b[c])))) batch?.denied.push({ kind: table, id: row.id });
      }
      for (const c of locked) row[c] = cur[c];
    }
    // In arrivo non si rinomina, non si elimina né archivia, non ha madre né sottoprogetti (E1, #81).
    // Un'app vecchia che ci prova non viene applicata e riceve la versione del server (rev nuovo).
    if (cur && !Model.projectAllows(cur, 'rename')) {
      resend = row.name !== cur.name || !!row.deleted || !!row.parent_id || !!row.archived_at || !!row.trashed_at;
      row.name = cur.name; row.deleted = 0; row.parent_id = null; row.archived_at = null; row.trashed_at = null;
    }
    if (row.parent_id && !projectCan(row.parent_id, 'parent')) row.parent_id = cur ? cur.parent_id : null;
    // Madre: si mette dentro un progetto dove si scrive, senza giri e al massimo a 5 livelli.
    if (row.parent_id && row.parent_id !== cur?.parent_id) {
      const chain = ancestors(row.parent_id);
      // Quelli che il dispositivo eliminerà subito dopo (batch.deleting) non contano, con ciò che contengono.
      const below = (d) => { const up = ancestors(d), n = up.indexOf(row.id); return up.slice(0, Math.max(n, 0)).some((x) => batch?.deleting.has(x)) ? 0 : n; };
      const depth = chain.length + 1 + Math.max(0, ...descendants(row.id).map(below));
      if (projectRight(userId, row.parent_id) < 2 || chain.includes(row.id) || depth > MAX_DEPTH) {
        if (rejected) return denied();
        row.parent_id = cur?.parent_id || null;
        resend = true; // chi l'ha spostato deve sapere che è rimasto dov'era
      }
    }
    if (cur && !same(cur.parent_id, row.parent_id)) reparent = audiencesOf([row.id]);
  } else if (table === 'sections') {
    // Sola lettura vede e non scrive; write e oltre gestiscono (B3 sez. 6).
    // Nata nell'In arrivo di un telefono, che qui è un altro: come per i task, va in quello di chi scrive.
    if (!row.project_id) row.project_id = cur ? cur.project_id : ensureInbox(userId);
    if (cur) {
      if (projectRight(userId, cur.project_id) < 2) return denied();
      // La migrazione 6 scrive le chiavi in un altro ordine: si confronta il contenuto, non il testo.
      cur.config = sectionConfig(cur.config);
      // Non si sposta in un progetto dove non si scrive.
      if (row.project_id !== cur.project_id && projectRight(userId, row.project_id) < 2) { if (rejected) return denied(); row.project_id = cur.project_id; resend = true; }
    } else if (projectRight(userId, row.project_id) < 2) return denied();
    if (!row.name) row.name = cur?.name || 'Sezione';
    // Il limite di 20 attive non vale nel sync (B3): non tronca dati già oltre; resta in UI e API v1.
    keepSectionAudience(row);
    for (const b of bases) keepSectionAudience(b); // come per gli assegnati dei task
  } else if (cur) {
    const mine = cur.user_id === userId;
    const r = cur.project_id ? projectRight(userId, cur.project_id) : 0;
    // In un progetto contano solo i permessi del progetto, anche per chi ha
    // creato la riga. Se il progetto non c'è più, la riga è di chi l'ha creata.
    if (!r && (!mine || projectOwner(cur.project_id))) return denied(false);
    if (mine ? r === 1 : r < 2) return denied();
    // Non lo si sposta in un progetto dove non si scrive, o che il proprietario non vede.
    if (row.project_id !== cur.project_id && row.project_id
      && (projectRight(userId, row.project_id) < 2 || (!mine && inboxOwner(row.project_id) !== userId && !projectAudience(row.project_id).includes(cur.user_id)))) {
      if (rejected) return denied();
      row.project_id = cur.project_id;
      resend = true;
    }
  } else if (row.project_id && projectRight(userId, row.project_id) < 2) {
    // Durante il ripristino non spostare di nascosto un elemento rimasto senza permessi.
    if (rejected) return denied();
    // In arrivo contiene solo task: un evento resta senza progetto.
    row.project_id = table === 'tasks' ? ensureInbox(userId) : null;
  }
  // Si assegna solo a chi vede il progetto.
  if (table === 'tasks') {
    // Padre che renderebbe il task antenato di se stesso: resta quello di prima.
    // In un invio decide invece la passata finale (breakTaskLoops).
    if (!batch && row.parent_id && row.parent_id !== cur?.parent_id && taskCycle(row.id, row.parent_id)) row.parent_id = cur ? cur.parent_id : null;
    // Padre in un progetto dove non si scrive (A2 §6): resta quello di prima.
    if (row.parent_id && row.parent_id !== cur?.parent_id && !canNestUnder(userId, row.parent_id)) row.parent_id = cur ? cur.parent_id : null;
    keepAudience(row);
    // L'autore e l'assegnante vengono dal server, mai dai dati del client.
    // Un task di un utente eliminato resta senza autore anche se poi qualcuno lo modifica.
    row.created_by = cur ? cur.created_by : userId;
    row.assigned_by = cur?.assigned_by ?? null;
    for (const b of bases) {
      b.created_by = row.created_by; b.assigned_by = row.assigned_by;
      // Chi intanto è uscito dal progetto non c'è più nemmeno nella riga di qui: non è un conflitto.
      if (b.assignees) keepAudience(b);
    }
    // Solo le radici stanno in una sezione; fuori da un invio una sezione assente, eliminata o di un altro progetto vale come nessuna.
    // In un invio decide fixSections: il padre può arrivare, o sparire, più avanti.
    if (!batch && hasParent(row)) row.section_id = null;
    else if (!batch && row.section_id) row.section_id = Model.settleSection(row, false, (sid) => sectionRow.get(sid));
    if (batch && !batch.prev.has(row.id)) batch.prev.set(row.id, cur ? cur.project_id : undefined);
  }
  if (table === 'events' && keepEventSource(userId, cur, row, bases)) {
    resend = true;
    if (!rejected) batch?.denied.push({ kind: table, id: row.id });
  }
  // Un'app che non conosce le RRULE (batch.oldRules) vede i ricorrenti come non
  // ripetuti: le sue modifiche alla ripetizione non contano (C2, #74).
  const oldRules = !!batch?.oldRules && !!cur && (table === 'tasks' || table === 'events');
  if (oldRules) for (const c of Model.REPEAT_FIELDS) if (cols.includes(c)) { row[c] = cur[c]; for (const b of bases) b[c] = cur[c]; }
  // Il clic diretto cambia last_done_at anche se l'app vecchia aveva già
  // avanzato la propria serie. La chiusura a cascata cambia solo completed_at.
  let click = null;
  if (oldRules && table === 'tasks' && !row.deleted) {
    const at = row.last_done_at;
    const last = cur.last_done_at || 0;
    const retry = !base && at && at === last && row.updated_at <= cur.updated_at;
    if (row.status === 'done' && same(at, base ? base.last_done_at : cur.last_done_at)) {
      batch.closures.set(row.id, { status: cur.status, completed_at: cur.completed_at });
    }
    if (Model.isRepeat(cur.repeat) && (retry || at > (base ? base.last_done_at || 0 : last))) {
      if (cur.status !== 'done') {
        // La base dell'app identifica la volta che vedeva. Due clic con
        // timestamp diversi possono riguardare la stessa volta già spuntata.
        if (at > last && (!base || last <= (base.last_done_at || 0))) click = at;
        else batch.replayed.add(row.id);
      }
      // Stato e data calcolati dal vecchio dispositivo non sono una modifica
      // indipendente. Anche un retry si unisce senza sovrascrivere l'avanzamento.
      for (const c of ['status', 'due_date', 'completed_at', 'last_done_at']) {
        row[c] = cur[c];
        for (const b of bases) b[c] = cur[c];
      }
      resend = true;
    }
  }
  // La position di chi non la gestisce non conta, nemmeno nell'unione: decide keepOrPlace qui sotto.
  if (place && cur) { row.position = cur.position; for (const b of bases) b.position = cur.position; }
  if (cur && bases.length) {
    const found = [];
    // La riga qui è quella del Backup e il dispositivo era partito da una più recente:
    // le differenze sono lavoro perso col ritorno, non modifiche di altri. Passa la sua.
    const older = base && cur.rev <= restoredRev(userId) && base.updated_at > cur.updated_at;
    const m = merge3(table, cols, cur, row, older ? [cur] : bases, found);
    conflicts.push(...found);
    // Nulla da cambiare e il client ha già la stessa riga: niente scrittura.
    // Se invece il client ha una versione diversa, si riscrive con un rev
    // nuovo così gli torna indietro quella giusta.
    if (!resend && cols.every((c) => c === 'updated_at' || (same(m[c], cur[c]) && same(row[c], cur[c])))) return false;
    Object.assign(row, m);
    // L'unione può mettere insieme il progetto di uno e gli assegnati di un altro.
    if (table === 'tasks') keepAudience(row);
    if (table === 'sections') keepSectionAudience(row);
  } else if (cur && cur.updated_at >= row.updated_at) {
    if (!click) { if (resend) bump(table, cur.id); return false; }
    for (const c of cols) row[c] = cur[c];
    row.updated_at++;
  }
  if (click && !row.deleted) {
    const at = Math.min(click, Date.now() + MAX_SKEW);
    Object.assign(row, Model.nextAfterDone({ ...row, due_date: cur.due_date }, at), { last_done_at: click });
    batch.completed.set(row.id, { again: row.status !== 'done', at });
  }
  if (table === 'tasks') {
    const before = cleanAssignees(cur?.assignees), after = cleanAssignees(row.assignees);
    if (!after.length) row.assigned_by = null;
    else if (after.some((id) => !before.includes(id))) row.assigned_by = userId;
  }
  // I campi del vecchio promemoria sono di chi li manda: non sono una modifica del task, nemmeno nel Registro.
  if (table === 'tasks' && cur) for (const c of Model.LEGACY_REMIND) row[c] = cur[c];
  // Il posto si decide sulla riga già unita: un APK vecchio con data, sezione,
  // progetto o padre superati che cambia solo il titolo non lo fa perdere. I
  // permessi sono già passati: chi non può scrivere non rinumera i task degli altri.
  const renumber = table === 'tasks' && place ? keepOrPlace(row, cur) : null;
  const all = ['id', 'user_id', 'rev', ...cols];
  db.prepare(`INSERT INTO ${table} (${all.join(',')}) VALUES (${all.map(() => '?').join(',')})
    ON CONFLICT(id) DO UPDATE SET rev = excluded.rev, ${cols.map((c) => `${c} = excluded.${c}`).join(', ')}`)
    .run(row.id, table === 'reminders' ? row.user_id : userId, nextRev(), ...cols.map((c) => row[c]));
  if (added && !row.deleted && !added.deleted && added.status !== 'done' && batch?.reminders.has(row.user_id)) batch.reminders.set(row.user_id, batch.reminders.get(row.user_id) + 1);
  for (const r of renumber || []) setTaskPosition.run(r.position, Date.now(), nextRev(), r.id);
  logAll(userId, table === 'reminders' ? row.user_id : cur ? cur.user_id : userId, table, cur, row);
  if (table === 'tasks' && batch) { batchParentWritten(row.id, cur ? cur.parent_id : null, row.parent_id); batch.written.add(row.id); }
  if (table === 'tasks' || table === 'events') markMoved(table, cur, row);
  if (table === 'projects' && batch && row.deleted && cur && !cur.deleted) batch.deletedProjects.add(row.id);
  if (table === 'sections') {
    if (batch && row.deleted && !cur?.deleted) batch.deletedSections.add(row.id);
    if (cur && cur.project_id !== row.project_id) afterSectionMove(userId, cur, row);
  }
  // Spostato nell'In arrivo di chi scrive: diventa suo, l'altro non lo vede più (E1, #81).
  if (table === 'tasks' && cur && cur.user_id !== userId && inboxOwner(row.project_id) === userId) {
    db.prepare('UPDATE tasks SET user_id = ? WHERE id = ?').run(userId, row.id);
    markGone(cur.user_id, 'tasks', row.id, nextRev());
  }
  if (table === 'tasks' && cur) {
    // Una riga di una copia (rejected) non elimina niente: gli anticipi, di chiunque, restano.
    if (!rejected) for (const r of Model.lostReminders(cur, row, remindersOf.all(row.id))) if (batch?.precise.has(r.id)) batch.spared.push(r.id); else dropReminder.run(Date.now(), nextRev(), r.id);
    if (cur.project_id !== row.project_id) audienceChanged(row.id, cur.user_id !== userId && inboxOwner(row.project_id) === userId);
  }
  // In un invio conta chi vedeva ogni progetto prima del primo spostamento: vedi applyChangesTx.
  if (reparent && batch) { for (const [p, who] of reparent) if (!batch.reshared.has(p)) batch.reshared.set(p, who); }
  else if (reparent) applyReshare(reparent);
  // Ripristinato: i calendari esterni devono riavere i suoi eventi.
  if (table === 'projects' && cur && (cur.archived_at || cur.trashed_at) && !row.archived_at && !row.trashed_at && !row.deleted) {
    db.prepare('UPDATE events SET rev = ? WHERE project_id = ? AND deleted = 0').run(nextRev(), row.id);
  }
  if (table === 'tasks') logActivity(userId, cur, row);
  if (table === 'tasks' && (row.project_id || cur?.project_id)) {
    const kind = !cur ? 'task.created' : row.deleted && !cur.deleted ? 'task.deleted' : row.status === 'done' && cur.status !== 'done' ? 'task.done' : 'task.updated';
    emitChange({ event: kind, project_id: row.project_id || cur.project_id, task_id: row.id, by: actor || personOf(userId)?.name || null });
  }
  // Assegnato a qualcuno di nuovo: lo si avvisa (server.js manda la notifica).
  if (table === 'tasks' && notices && !row.deleted) {
    const had = new Set(cleanAssignees(cur?.assignees));
    for (const u of cleanAssignees(row.assignees)) if (!had.has(u) && u !== userId) notices.push({ user: u, by: userId, task: row });
  }
  return true;
}

// Rifiutata l'eliminazione del progetto di un altro. Le app già installate mandano
// anche i task e gli eventi eliminati, insieme al progetto o in una richiesta
// prima: quelli che la stessa persona ha eliminato con il progetto tornano
// (docs/adr/0017-eliminazioni-rifiutate.md). Uno eliminato prima resta eliminato.
// at: l'ora del progetto eliminato, 0 se l'orologio del dispositivo non è
// attendibile. L'eliminazione deve comunque essere arrivata qui da meno di un giorno.
const REVIVE_MARGIN = 2000, REVIVE_WINDOW = 86400000;
function reviveContents(userId, pid, at) {
  const from = Math.min(at, Date.now()) - REVIVE_MARGIN;
  for (const t of ['tasks', 'events']) {
    const rows = db.prepare(`SELECT * FROM ${t} x WHERE project_id = ? AND deleted = 1 AND updated_at >= ?
      AND (SELECT CASE WHEN at >= ? THEN user_id END FROM activity_log WHERE item_id = x.id AND kind = '${t}' AND action = 'deleted' ORDER BY id DESC LIMIT 1) = ?`)
      .all(pid, from, Date.now() - REVIVE_WINDOW, userId);
    for (const x of rows) {
      const back = { ...x, deleted: 0, updated_at: Math.max(Date.now(), x.updated_at + 1) };
      db.prepare(`UPDATE ${t} SET deleted = 0, updated_at = ?, rev = ? WHERE id = ?`).run(back.updated_at, nextRev(), x.id);
      // La sua sezione può essere stata eliminata in una richiesta precedente.
      if (x.section_id && !Model.settleSection(x, false, (sid) => sectionRow.get(sid))) {
        back.section_id = null;
        db.prepare('UPDATE tasks SET section_id = NULL WHERE id = ?').run(x.id);
      }
      logAll(userId, x.user_id, t, x, back);
      if (t === 'tasks') undoneInHistory.run(back.updated_at, x.id);
    }
  }
}
// Lo storico del task non deve finire con «eliminato». Non è logActivity: il
// progetto può essere rimasto a una persona sola, e lì non scriverebbe niente.
const undoneInHistory = db.prepare(`INSERT INTO activity (task_id, project_id, user_id, who, action, detail, at)
  SELECT task_id, project_id, user_id, who, 'restored', NULL, MAX(at, ?) FROM (
    SELECT * FROM activity WHERE task_id = ? AND action IN ('deleted', 'restored') ORDER BY id DESC LIMIT 1) WHERE action = 'deleted'`);

// Un progetto eliminato da una versione che lasciava vivo quello che c'era
// dentro (dall'ADR 0003 ci pensa cascadeProject): i sottoprogetti salgono al
// posto della madre, i task vanno nell'In arrivo di chi li ha, gli eventi
// restano senza progetto e le sezioni spariscono.
function rescueProject(pid, parentId, before) {
  const now = Date.now();
  const up = parentId && db.prepare('SELECT 1 FROM projects WHERE id = ? AND deleted = 0').get(parentId) ? parentId : null;
  const audience = before.get(pid) || new Set();
  const owner = db.prepare('SELECT user_id FROM projects WHERE id = ?').get(pid)?.user_id;
  for (const u of audience) if (u !== owner) markGone(u, 'projects', pid, nextRev());
  for (const c of db.prepare('SELECT id FROM projects WHERE parent_id = ? AND deleted = 0').all(pid)) {
    db.prepare('UPDATE projects SET parent_id = ?, updated_at = ?, rev = ? WHERE id = ?').run(up, now, nextRev(), c.id);
  }
  for (const x of sectionsOf.all(pid)) {
    delSec.run({ at: now, rev: nextRev(), id: x.id });
    for (const u of audience) markGone(u, 'sections', x.id, nextRev());
  }
  for (const r of db.prepare('SELECT id, user_id FROM tasks WHERE project_id = ? AND deleted = 0').all(pid)) {
    db.prepare('UPDATE tasks SET project_id = ?, section_id = NULL, assignees = NULL, assigned_by = NULL, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?').run(ensureInbox(r.user_id), now, nextRev(), r.id);
    for (const u of audience) if (u !== r.user_id) markGone(u, 'tasks', r.id, nextRev());
  }
  for (const r of db.prepare('SELECT id, user_id FROM events WHERE project_id = ? AND deleted = 0').all(pid)) {
    detachEvent.run({ at: now, rev: nextRev(), id: r.id });
    for (const u of audience) if (u !== r.user_id) markGone(u, 'events', r.id, nextRev());
  }
  applyReshare(before);
}

// All'avvio: righe rimaste appese a progetti eliminati prima di questa
// correzione. Ripara quello che c'è, poi non fa nulla.
function repairOrphans() {
  return db.transaction(() => {
    const dead = db.prepare(`SELECT p.id, p.parent_id FROM projects p WHERE p.deleted = 1 AND (
      EXISTS (SELECT 1 FROM projects c WHERE c.parent_id = p.id AND c.deleted = 0)
      OR EXISTS (SELECT 1 FROM tasks t WHERE t.project_id = p.id AND t.deleted = 0)
      OR EXISTS (SELECT 1 FROM events e WHERE e.project_id = p.id AND e.deleted = 0))`).all();
    for (const p of dead) rescueProject(p.id, p.parent_id, audiencesOf([p.id]));
    return dead.length;
  })();
}

// ── Registro delle attività ──────────────────────────────────
// Da dove arriva la scrittura: «browser», il nome del dispositivo, «email»,
// «notifica», «calendario». Lo imposta chi chiama applyChanges o patchTask.
let source = null;
const insActivity = db.prepare('INSERT INTO activity_log (user_id, owner_id, at, kind, item_id, title, action, changes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
function logAll(userId, ownerId, table, cur, row) {
  // I promemoria nati con il task, nello stesso invio, non sono una modifica.
  const isNew = table === 'reminders' && batch?.prev.has(row.task_id) && batch.prev.get(row.task_id) === undefined;
  const d = table !== 'reminders' ? Activity.diff(table, cur, row) : isNew ? null : Activity.reminderDiff(cur, row, taskRow.get(row.task_id));
  if (!d) return;
  insActivity.run(userId, ownerId, Date.now(), table, d.item_id, d.title, d.action, d.changes.length ? JSON.stringify(d.changes) : null, source ? str(source, 60) : null);
}
// Le voci più recenti prima; before: per caricare le precedenti. Un promemoria è una voce
// del suo task, ma solo per chi lo riceve (owner_id), non per chi l'ha messo.
function activityFor(userId, { before = null, limit = 200, kind = null, item = null, from = null } = {}) {
  const q = { u: userId, b: Number(before) || Number.MAX_SAFE_INTEGER, n: Math.max(1, Math.min(5000, Number(limit) || 200)), k: kind, i: item, f: Number(from) || 0 };
  return db.prepare(`SELECT a.*, u.display_name AS who_name, u.username AS who_user FROM activity_log a JOIN users u ON u.id = a.user_id
    WHERE (a.owner_id = @u OR (a.user_id = @u AND a.kind != 'reminders')) AND a.id < @b AND a.at >= @f AND (@k IS NULL OR a.kind = @k OR (@k = 'tasks' AND a.kind = 'reminders')) AND (@i IS NULL OR a.item_id = @i)
    ORDER BY a.id DESC LIMIT @n`).all(q).map((a) => ({
    id: a.id, at: a.at, kind: a.kind === 'reminders' ? 'tasks' : a.kind, item_id: a.item_id, title: a.title, action: a.action, source: a.source,
    changes: parseJson(a.changes) || [],
    who: a.user_id === userId ? null : a.who_name || a.who_user,
  }));
}
// Si tiene un anno di registro.
const purgeActivity = (now = Date.now()) => db.prepare('DELETE FROM activity_log WHERE at < ?').run(now - 366 * 86400000).changes;

const baseOf = (x, clean) => (x && typeof x._base === 'object' && x._base ? clean({ ...x._base, id: x.id }) : null);
// Ogni versione porta solo i campi diversi dalla base. Di una riga nuova li porta tutti: uno
// che manca allora non c'era. Vuota: la riga com'è adesso.
const sentOf = (x, clean) => (Array.isArray(x?._sent) && x._base !== undefined ? x._sent.slice(0, 5) : [])
  .filter((v) => v && typeof v === 'object').map((v) => clean({ ...(x._base || (Object.keys(v).length ? {} : x)), ...v, id: x.id })).filter(Boolean);
// Le scelte personali su task, sezioni e viste (compresso, ordine, Automatico o
// Manuale): valgono per tutto ciò che l'utente vede, anche in sola lettura, e non
// toccano la vista degli altri. Vince l'updated_at più recente. row(c) dà la riga
// scritta finora e i valori nuovi, o niente se c non vale. Torna quante ne scrive.
function putNewer(list, max, put, row) {
  let n = 0;
  for (const c of (Array.isArray(list) ? list : []).slice(0, max)) {
    const r = c && row(c);
    if (!r) continue;
    const at = Math.min(Math.trunc(Number(c.updated_at)) || 0, Date.now() + 60000);
    if (r.cur && r.cur.updated_at > at) continue;
    put.run({ ...r.values, at, rev: nextRev() });
    n++;
  }
  return n;
}
// Un elenco ripete pochi progetti migliaia di volte: il permesso si chiede una volta per progetto.
function projectSeen(userId) {
  const known = new Map();
  return (pid) => {
    if (!known.has(pid)) known.set(pid, canAccessProject(userId, pid));
    return known.get(pid);
  };
}
const taskCollapsedMine = db.prepare('SELECT updated_at FROM task_collapsed WHERE user_id = ? AND task_id = ?');
const putTaskCollapsed = db.prepare(`INSERT INTO task_collapsed (user_id, task_id, collapsed, updated_at, rev) VALUES (@u, @t, @c, @at, @rev)
  ON CONFLICT(user_id, task_id) DO UPDATE SET collapsed = excluded.collapsed, updated_at = excluded.updated_at, rev = excluded.rev`);
function setCollapsed(userId, list) {
  const sees = projectSeen(userId);
  return putNewer(list, 20000, putTaskCollapsed, (c) => {
    const t = isId(c.task_id) && taskRow.get(c.task_id);
    return t && (t.user_id === userId || sees(t.project_id)) && { cur: taskCollapsedMine.get(userId, t.id), values: { u: userId, t: t.id, c: c.collapsed ? 1 : 0 } };
  });
}
// Solo le sezioni vive (B4).
const sectionSeen = db.prepare('SELECT project_id, deleted FROM sections WHERE id = ?');
const sectionCollapsedMine = db.prepare('SELECT collapsed, updated_at FROM section_collapsed WHERE user_id = ? AND section_id = ?');
const putSectionCollapsed = db.prepare(`INSERT INTO section_collapsed (user_id, section_id, collapsed, updated_at, rev) VALUES (@u, @s, @c, @at, @rev)
  ON CONFLICT(user_id, section_id) DO UPDATE SET collapsed = excluded.collapsed, updated_at = excluded.updated_at, rev = excluded.rev`);
function setSectionCollapsed(userId, list) {
  const sees = projectSeen(userId);
  return putNewer(list, 5000, putSectionCollapsed, (c) => {
    const s = isId(c.section_id) && sectionSeen.get(c.section_id);
    return s && !s.deleted && sees(s.project_id) && { cur: sectionCollapsedMine.get(userId, c.section_id), values: { u: userId, s: c.section_id, c: c.collapsed ? 1 : 0 } };
  });
}
const isSectionCollapsed = (userId, id) => !!sectionCollapsedMine.get(userId, id)?.collapsed;
function writeSectionCollapsed(userId, id, on) {
  if (typeof on !== 'boolean') throw Object.assign(new Error('collapsed non valido: serve true o false'), { status: 400 });
  const cur = sectionCollapsedMine.get(userId, id);
  setSectionCollapsed(userId, [{ section_id: id, collapsed: on ? 1 : 0, updated_at: Math.max(Date.now(), (cur?.updated_at || 0) + 1) }]);
}
// Ordine personale di Oggi e Prossimi (F1, #83).
const taskOrderMine = db.prepare('SELECT updated_at FROM task_order WHERE user_id = ? AND scope = ? AND task_id = ?');
const putTaskOrder = db.prepare(`INSERT INTO task_order (user_id, scope, task_id, position, day, updated_at, rev) VALUES (@u, @s, @t, @p, @d, @at, @rev)
  ON CONFLICT(user_id, scope, task_id) DO UPDATE SET position = excluded.position, day = excluded.day, updated_at = excluded.updated_at, rev = excluded.rev`);
function setTaskOrder(userId, list) {
  const sees = projectSeen(userId);
  return putNewer(list, 20000, putTaskOrder, (c) => {
    if (!isId(c.task_id) || !Model.ORDER_SCOPES.includes(c.scope) || !isNum(c.position)) return null;
    const t = taskRow.get(c.task_id);
    return t && (t.user_id === userId || sees(t.project_id)) && { cur: taskOrderMine.get(userId, c.scope, t.id), values: { u: userId, s: c.scope, t: t.id, p: Number(c.position), d: date(c.day) } };
  });
}
// Scelta Automatico/Manuale di ogni vista.
const viewSortMine = db.prepare('SELECT updated_at FROM view_sort WHERE user_id = ? AND view_key = ?');
const putViewSort = db.prepare(`INSERT INTO view_sort (user_id, view_key, mode, updated_at, rev) VALUES (@u, @k, @m, @at, @rev)
  ON CONFLICT(user_id, view_key) DO UPDATE SET mode = excluded.mode, updated_at = excluded.updated_at, rev = excluded.rev`);
function setViewSort(userId, list) {
  return putNewer(list, 5000, putViewSort, (c) => Model.isViewKey(c.view_key) && Model.SORT_MODES.includes(c.mode)
    && { cur: viewSortMine.get(userId, c.view_key), values: { u: userId, k: c.view_key, m: c.mode } });
}
// Posizione nel progetto di un task non piazzato a mano (F1): la regola
// d'inserimento fra i fratelli aperti (Model.sameSiblings, come l'app: un
// orfano vale come radice). Non scrive niente: torna le posizioni dei fratelli
// da rinumerare se fra le due vicine non c'è spazio, che upsert scrive (con rev
// nuovo perché i dispositivi le ricevano) solo dopo aver scritto il task.
const openChildren = db.prepare("SELECT id, project_id, parent_id, section_id, position, due_date, due_time, priority FROM tasks WHERE parent_id = @par AND deleted = 0 AND status != 'done' AND id != @id ORDER BY position");
const openInProject = db.prepare("SELECT id, project_id, parent_id, section_id, position, due_date, due_time, priority FROM tasks WHERE project_id IS @p AND deleted = 0 AND status != 'done' AND id != @id ORDER BY position");
const setTaskPosition = db.prepare('UPDATE tasks SET position = ?, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?');
function placeTask(row) {
  const live = new Map();
  const parentOf = (t) => {
    if (!t.parent_id) return null;
    if (!live.has(t.parent_id)) { const p = taskRow.get(t.parent_id); live.set(t.parent_id, p && !p.deleted ? p : null); }
    return live.get(t.parent_id);
  };
  const par = parentOf(row);
  // La sezione di un altro progetto cade alla fine dell'invio (fixSections): per il posto vale già come nessuna.
  const at = { ...row, section_id: Model.settleSection(row, !!par, (sid) => sectionRow.get(sid)) };
  const list = (par ? openChildren.all({ par: par.id, id: row.id }) : openInProject.all({ p: row.project_id ?? null, id: row.id })).filter((x) => Model.sameSiblings(x, at, parentOf));
  const slot = Model.insertSlot(list, row);
  row.position = slot.position;
  return slot.renumber || null;
}
// Un'app vecchia (o la mail) non gestisce le posizioni: quella che manda non
// conta. Il task tiene la sua, o la regola lo piazza se è nuovo o ha perso il
// posto. Torna i fratelli da rinumerare (vedi placeTask) o null.
function keepOrPlace(row, cur) {
  if (cur && !Model.needsPlace(cur, row)) { row.position = cur.position; return null; }
  return placeTask(row);
}
// rules: chi scrive conosce le ricorrenze come RRULE; false per un'app che non annuncia rrule.
// place: le posizioni dei task in arrivo non contano e decide la regola (app
// vecchia che non annuncia order, mail, API v1 senza position). Senza place una
// riga che non porta position tiene quella salvata.
// Un progetto nuovo dentro un altro nuovo: la madre va scritta prima, altrimenti
// il figlio la cerca e non la trova.
function mothersFirst(rows) {
  const byId = new Map(rows.map((p) => [p?.id, p]));
  const out = new Set();
  for (const p of rows) {
    const chain = [];
    for (let x = p; x && !out.has(x) && !chain.includes(x) && chain.length <= MAX_DEPTH; x = byId.get(x.parent_id)) chain.unshift(x);
    for (const x of chain) out.add(x);
  }
  return [...out];
}
// Un'app vecchia manda senza progetto un task che sta nel progetto di un altro
// («Elimina solo il progetto», o il progetto tolto): di chi è l'In arrivo a cui
// è diretto. Il task di un altro, o sotto quello di un altro, non segue chi
// scrive: indicando l'In arrivo dell'altro, upsert lo rifiuta, lascia il task
// dov'è e lo rimanda al dispositivo (docs/adr/0017-eliminazioni-rifiutate.md).
function keeper(userId, row) {
  const cur = taskRow.get(row.id), owner = cur && projectOwner(cur.project_id);
  if (!owner || owner === userId) return userId;
  batch.noProject.add(row.id);
  const seen = new Set();
  for (let t = { ...cur, parent_id: row.parent_id, deleted: 0 }; t && !t.deleted && !seen.has(t.id); t = t.parent_id && taskRow.get(t.parent_id)) {
    if (t.user_id !== userId) return t.user_id;
    seen.add(t.id);
  }
  return userId;
}
const applyChangesTx = db.transaction((userId, { tasks = [], projects = [], sections = [], events = [], alarms = [], collapsed = [], section_collapsed = [], task_order = [], view_sort = [], filters = [], reminders, deleting = [], place = false, current = false, rules = true, legacy = false }, conflicts = [], notices = [], rejected = null, taken = null) => {
  let applied = 0;
  // _base null: per chi la manda la riga è nuova. Se quell'id è già di un altro
  // non si scrive nulla di tutto l'invio: le altre righe possono citarla (il
  // progetto, la madre) e finirebbero dalla parte sbagliata.
  if (taken) {
    for (const [kind, rows, max] of [['projects', projects, 5000], ['sections', sections, 5000], ['tasks', tasks, 20000], ['events', events, 20000], ['alarms', alarms, 500], ['filters', filters, 5000], ['reminders', reminders, 20000]]) {
      const existing = db.prepare(`SELECT * FROM ${kind} WHERE id = ?`);
      // La sezione di una colonna ha lo stesso id per tutti quelli che vedono il
      // progetto: se è ancora lì è la stessa, convertita anche da questo telefono.
      const shared = (r, cur) => kind === 'sections' && cur.project_id === r.project_id && r.id.startsWith(Model.colPrefix(cur.project_id)) && projectRight(userId, cur.project_id) > 0;
      for (const r of (Array.isArray(rows) ? rows : []).slice(0, max)) {
        const cur = r?._base === null && isId(r.id) && existing.get(r.id);
        if (!cur) continue;
        if (kind === 'reminders') {
          // Un promemoria messo a un altro ha per proprietario chi lo riceve.
          const recipient = r.user_id ?? userId;
          if (cur.task_id !== r.task_id || cur.user_id !== recipient || (recipient !== userId && cur.created_by !== userId)) taken.push({ kind, id: r.id, task_id: r.task_id });
        } else if (cur.user_id !== userId && !shared(r, cur)) taken.push({ kind, id: r.id });
      }
    }
    if (taken.length) return 0;
  }
  // Solo i propri: gli altri non si possono eliminare.
  for (const id of (Array.isArray(deleting) ? deleting : []).slice(0, 5000)) if (isId(id) && projectOwner(id) === userId) batch.deleting.add(id);
  batch.oldRules = !rules;
  // Resi istanti precisi in questo invio: non cadono con l'ora tolta al task, che si scrive prima.
  for (const r of Array.isArray(reminders) ? reminders : []) if (r?.at && !r.deleted && isId(r.id)) batch.precise.add(r.id);
  for (const f of (Array.isArray(filters) ? filters : []).slice(0, 5000)) {
    if (!isId(f?.id)) continue;
    const row = cleanFilter(f);
    if (!row) { (rejected || batch.denied).push({ kind: 'filters', id: f.id }); continue; }
    if (upsert('filters', FILTER_COLS, userId, row, baseOf(f, cleanFilter), conflicts, null, false, rejected, sentOf(f, cleanFilter))) applied++;
  }
  // Prima i progetti nuovi: gli eventi possono stare in uno appena creato. Quelli
  // che ci sono già vengono dopo gli eventi: spostandone uno si può perdere
  // l'accesso, e un evento tolto nello stesso invio passerebbe al proprietario.
  const sent = mothersFirst(projects.slice(0, 5000)).filter((p) => isId(p?.id));
  // Uno eliminato che torna conta come nuovo: può essere la madre di uno nuovo.
  const known = new Set(sent.filter((p) => { const cur = db.prepare('SELECT deleted FROM projects WHERE id = ?').get(p.id); return cur && (!cur.deleted || p.deleted); }));
  // Una vista che manca o non è valida non cancella quella salvata; un'app vecchia
  // rimanda quella che ha ricevuto senza sapere cosa sia, e non conta (#106).
  const inProject = (x) => {
    const c = cleanProject(x);
    if (legacy || !c.view) c.view = projectViewOf.get(x.id)?.view ?? null;
    return c;
  };
  const putProject = (p) => { if (upsert('projects', PROJECT_COLS, userId, inProject(p), baseOf(p, inProject), conflicts, null, false, rejected, sentOf(p, inProject))) applied++; };
  sent.filter((p) => !known.has(p)).forEach(putProject);
  for (const e of (Array.isArray(events) ? events : []).slice(0, 20000)) if (isId(e?.id) && upsert('events', EVENT_COLS, userId, cleanEvent(e), baseOf(e, cleanEvent), conflicts, null, false, rejected, sentOf(e, cleanEvent))) applied++;
  for (const a of (Array.isArray(alarms) ? alarms : []).slice(0, 500)) if (isId(a?.id) && upsert('alarms', ALARM_COLS, userId, cleanAlarm(a), baseOf(a, cleanAlarm), conflicts, null, false, rejected, sentOf(a, cleanAlarm))) applied++;
  // Le sezioni dopo i progetti nuovi di cui fanno parte e prima di quelli che ci
  // sono già, per lo stesso motivo degli eventi; i task alla fine (B3 sez. 6).
  for (const x of (Array.isArray(sections) ? sections : []).slice(0, 5000)) if (isId(x?.id) && upsert('sections', SECTION_COLS, userId, cleanSection(x), baseOf(x, cleanSection), conflicts, null, false, rejected, sentOf(x, cleanSection))) applied++;
  known.forEach(putProject);
  // Una volta sola, a spostamenti finiti: chi perde un progetto con uno e lo ritrova con un altro
  // non l'ha mai lasciato. Prima dei task: chi scrive può essersi ripreso i suoi, e modificarli qui.
  if (batch.reshared.size) applyReshare(batch.reshared);
  // Un'app che non conosce le sezioni e si collega adesso porta colonne che qui non
  // sono mai arrivate: diventano sezioni come nella migrazione 6. L'id si ricava dalla
  // colonna, così i suoi task le ritrovano anche in una richiesta dopo.
  if (legacy) for (const p of sent) if (p.board && !p.deleted) {
    const cols = columnsOf(p);
    for (const x of cols) upsert('sections', SECTION_COLS, userId, cleanSection(x), null, conflicts, null, false, rejected);
    if (cols.length && anySection.get(p.id)) db.prepare("UPDATE projects SET view = 'kanban', rev = ? WHERE id = ? AND view IS NULL").run(nextRev(), p.id);
  }
  // Un task senza progetto (app vecchia, API, mail) va nell'In arrivo di chi scrive (E1, #81).
  // salvo quelli che un'app vecchia toglie dal progetto di un altro (keeper).
  // Un'app che non conosce le sezioni non manda section_id: il task tiene la sua.
  const inTask = (x) => {
    const c = cleanTask(x);
    if (!c.project_id) c.project_id = ensureInbox(legacy && !rejected ? keeper(userId, c) : userId);
    // …o rimanda quella che ha ricevuto senza sapere cosa sia: duplicando un progetto la copierebbe.
    if (legacy || !('section_id' in x)) { const cur = taskRow.get(x.id); c.section_id = cur ? cur.section_id : legacy ? columnFor(c, x.col) : null; }
    if (!('position' in x)) { const cur = taskRow.get(x.id); if (cur) c.position = cur.position; }
    return c;
  };
  // Chi non manda reminders non li conosce: quello che ha cambiato nei campi vecchi si applica dopo.
  const old = Array.isArray(reminders) ? null : [];
  for (const t of tasks.slice(0, 20000)) {
    if (!isId(t?.id)) continue;
    const row = inTask(t), base = baseOf(t, inTask), sent = sentOf(t, inTask);
    if (old && !row.deleted) old.push([{ ...row }, legacyBases(userId, row, base, sent, current)]);
    // Le app vecchie omettono la coppia. Non è una cancellazione, anche se
    // il server l'ha cambiata dopo la versione di partenza inviata dal client.
    if (!Model.hasDurationFields(t)) {
      const current = Model.settleDuration(taskRow.get(t.id) || {});
      Object.assign(row, current);
      for (const version of [base, ...sent]) if (version) Object.assign(version, current);
    }
    if (upsert('tasks', TASK_COLS, userId, row, base, conflicts, notices, place, rejected, sent)) applied++;
  }
  applied += setCollapsed(userId, collapsed);
  applied += setSectionCollapsed(userId, section_collapsed);
  applied += setTaskOrder(userId, task_order);
  applied += setViewSort(userId, view_sort);
  const dead = new Set();
  for (const pid of batch.deletedProjects) cascadeProject(pid, dead);
  purgeDeps(dead);
  // Per ultimi: la 0.1 manda i task eliminati nella stessa richiesta del progetto.
  for (const [pid, at] of batch.revive) reviveContents(userId, pid, at);
  // Si applica ai discendenti il risultato effettivo della spunta.
  const writeChildStatus = (k, patch) => upsert('tasks', TASK_COLS, userId,
    cleanTask({ ...stripUser(k), ...patch, updated_at: Math.max(Date.now(), k.updated_at + 1) }));
  for (const [id, { again, at }] of batch.completed) {
    const kids = taskBranch(id).map((tid) => taskRow.get(tid));
    for (const c of Model.childrenAfterDone(taskRow.get(id), kids, at, again)) writeChildStatus(taskRow.get(c.id), c);
  }
  // Una seconda spunta della stessa volta può riportare la cascata dell'app
  // vecchia. Ripristiniamo solo stato e timestamp che quella cascata ha toccato.
  for (const id of batch.replayed) for (const tid of taskBranch(id)) {
    const before = batch.closures.get(tid);
    if (!before) continue;
    const k = taskRow.get(tid);
    if (k.status !== before.status || !same(k.completed_at, before.completed_at)) writeChildStatus(k, before);
  }
  breakTaskLoops(userId, conflicts);
  fixTrees(userId);
  fixSections(userId);
  // I promemoria per ultimi: chi vede ogni task è deciso, e quelli nuovi citano task già scritti.
  for (const pid of batch.unseen) dropUnseen(pid, new Set(projectAudience(pid, true)));
  for (const [id, inherit] of batch.moved) settleReminders(id, inherit);
  if (old) reminders = old.map(([row, bases]) => bases && legacyRow(userId, row, bases, !!rejected, current)).filter(Boolean);
  // Le righe nuove dopo le altre: un'eliminazione nello stesso invio fa posto.
  const fresh = (r) => !r.deleted && (reminderRow.get(r.id)?.deleted ?? 1);
  const valid = reminders.slice(0, 20000).filter((r) => isId(r?.id)).map((r) => [r, fresh(r)]);
  for (const [r] of [...valid.filter((x) => !x[1]), ...valid.filter((x) => x[1])]) {
    const row = cleanReminder(r);
    if (!row) { (rejected || batch.denied).push({ kind: 'reminders', id: r.id }); continue; }
    if (upsert('reminders', REMINDER_COLS, userId, row, baseOf(r, cleanReminder), conflicts, null, false, rejected, sentOf(r, cleanReminder)) && !old) applied++;
  }
  // Risparmiati, ma l'istante non è stato accettato: sono rimasti anticipi e cadono con l'ora.
  for (const id of batch.spared) if (db.prepare('SELECT 1 FROM reminders WHERE id = ? AND deleted = 0 AND at IS NULL').get(id)) dropReminder.run(Date.now(), nextRev(), id);
  return applied;
});
const reminderRow = db.prepare('SELECT deleted FROM reminders WHERE id = ?');
// Da che cosa è partita un'app che non conosce i promemoria: le versioni che dichiara o, se
// non ne ha, quella che il server le mostra adesso. Vuoto: il task è nuovo. null: è più
// vecchia di quello che c'è qui. Si chiama prima di scrivere il task. current: chi scrive ha
// appena letto la riga da qui (API v1), quindi le ore delle modifiche non contano.
function legacyBases(userId, row, base, sent, current) {
  const cur = taskRow.get(row.id);
  if (!cur) return [];
  const mine = myReminders.all(row.id, userId);
  const now = Model.legacyFields(cur, mine.filter((r) => !r.deleted));
  if (current) return [now];
  // Il server è tornato a un Backup (come in upsert): vale quella dell'app.
  if (base && base.updated_at > cur.updated_at && [cur, ...mine].every((x) => x.rev <= restoredRev(userId))) return [now];
  if (base || sent.length) return base ? [base, ...sent] : sent;
  return [cur, ...mine].every((x) => row.updated_at > x.updated_at) ? [now] : null;
}
// La modifica di quell'app come riga di reminders. Una riga nuova ha l'id ricavato da task e
// persona: aggiornandosi, l'app converte lo stesso task nella stessa riga.
function legacyRow(userId, row, bases, restored, current) {
  if (!canAccessTask(userId, row.id)) return null;
  const mine = remindersOf.all(row.id).filter((r) => r.user_id === userId), r = Model.legacyChange(row, bases, mine, restored);
  if (!r) return null;
  if (r.id) return { ...r, _base: mine.find((x) => x.id === r.id), updated_at: Math.max(Date.now(), r.updated_at + 1) };
  const id = Model.reminderId(row.id, userId);
  return { ...r, id: current || reminderRow.get(id) ? crypto.randomUUID() : id, task_id: row.id, user_id: userId, updated_at: Date.now() };
}
const projectViewOf = db.prepare('SELECT view FROM projects WHERE id = ?');
const anySection = db.prepare('SELECT 1 FROM sections WHERE project_id = ?');
function columnsOf(p) {
  const row = db.prepare('SELECT deleted, inbox_project FROM projects WHERE id = ?').get(p.id);
  const board = Board.clean(p.board);
  if (!row || row.deleted || row.inbox_project || !board || anySection.get(p.id)) return [];
  const now = Date.now();
  return Model.sectionsFromBoard(board, []).sections.map((x, i) => ({ ...x, id: Model.colSectionId(p.id, board.cols[i].id), project_id: p.id, created_at: now, updated_at: 1 }));
}
// La sezione nata dalla colonna di un task che c'era già quando sono arrivate.
function columnFor(t, col) {
  if (!t.project_id) return null;
  const pre = Model.colPrefix(t.project_id);
  const cols = db.prepare('SELECT id, config, created_at FROM sections WHERE project_id = ? AND deleted = 0 ORDER BY position, id').all(t.project_id)
    .filter((x) => x.id.startsWith(pre) && t.created_at <= x.created_at + MAX_SKEW); // l'orologio del telefono può essere avanti
  const c = Model.legacyColOf({ status: t.status, col }, cols.map((x) => ({ id: x.id.slice(pre.length), status: Model.cleanSectionConfig(parseJson(x.config)).rules.status || 'todo' })));
  return c ? pre + c.id : null;
}
function applyChanges(userId, changes, conflicts = [], notices = [], from = null, rejected = null, taken = null, denied = []) {
  source = from;
  batch = { cand: new Map(), count: 0, written: new Set(), prev: new Map(), deletedProjects: new Set(), deletedSections: new Set(), revive: [], deleting: new Set(), denied, noProject: new Set(), external: !!changes.external, oldRules: false, completed: new Map(), replayed: new Set(), closures: new Map(), moved: new Map(), reshared: new Map(), unseen: new Set(), reminders: new Map(), precise: new Set(), spared: [] };
  try { return afterCommit(() => applyChangesTx(userId, changes, conflicts, notices, rejected, taken)); } finally { source = null; batch = null; }
}

// ── Storico delle modifiche ──────────────────────────────────
// Solo nei progetti condivisi: chi ha fatto cosa su un task. Chi scrive da un
// link di condivisione compare col nome del link.
let actor = null;
const asActor = (label, fn) => { const prev = actor; actor = label; try { return fn(); } finally { actor = prev; } };
const ACT_FIELDS = ['title', 'notes', 'status', 'due_date', 'due_time', 'start_date', 'deadline', 'priority', 'assignees', 'labels', 'project_id', 'parent_id', 'repeat', 'remind', 'section_id', 'deps', 'place'];
const ACT_VALUE = new Set(['title', 'status', 'due_date', 'due_time', 'deadline', 'priority', 'assignees', 'labels', 'project_id', 'section_id']);
function actValue(k, v) {
  if (v == null || v === '') return null;
  if (k === 'assignees') return cleanAssignees(v).map((id) => personOf(id)?.name).filter(Boolean).join(', ') || null;
  if (k === 'labels') return cleanLabels(v).join(', ') || null;
  if (k === 'project_id') return db.prepare('SELECT name FROM projects WHERE id = ?').get(v)?.name || null;
  if (k === 'section_id') return sectionRow.get(v)?.name || null;
  return String(v).slice(0, 200);
}
function logActivity(userId, cur, row) {
  const pid = row.project_id || cur?.project_id;
  if (!pid || !projectCan(pid, 'share') || projectAudience(pid).length < 2) return;
  let action, detail = null;
  if (!cur) action = 'created';
  else if (row.deleted && !cur.deleted) action = 'deleted';
  else if (!row.deleted && cur.deleted) action = 'restored';
  else if (row.status === 'done' && cur.status !== 'done') action = 'completed';
  else if (row.status !== 'done' && cur.status === 'done') action = 'reopened';
  else {
    const ch = ACT_FIELDS.filter((k) => !same(row[k], cur[k]));
    if (!ch.length) return;
    action = 'edited';
    detail = JSON.stringify(ch.map((f) => (ACT_VALUE.has(f) ? { f, v: actValue(f, row[f]) } : { f })));
  }
  const who = actor || personOf(userId)?.name || '?';
  db.prepare('INSERT INTO activity (task_id, project_id, user_id, who, action, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(row.id, pid, actor ? null : userId, who, action, detail, Date.now());
}
const taskActivity = (taskId) => db.prepare('SELECT who, action, detail, at FROM activity WHERE task_id = ? ORDER BY at DESC, id DESC LIMIT 200').all(String(taskId))
  .map((a) => ({ ...a, detail: a.detail ? JSON.parse(a.detail) : null }));

// ── Commenti ─────────────────────────────────────────────────
// Sul server, come gli allegati. Li scrive chi può modificare il task.
const commentOut = (c) => ({ id: c.id, task_id: c.task_id, user_id: c.user_id, author: c.author, body: c.body, created_at: c.created_at, updated_at: c.updated_at });
const listComments = (taskId) => db.prepare('SELECT * FROM comments WHERE task_id = ? ORDER BY created_at').all(String(taskId)).map(commentOut);
const getComment = (id) => db.prepare('SELECT * FROM comments WHERE id = ?').get(String(id)) || null;
const cleanBody = (b) => { const v = str(b, 5000).trim(); if (!v) throw new Error('Il commento è vuoto'); return v; };
function addComment(userId, taskId, body, author = null) {
  const c = { id: crypto.randomUUID(), task_id: String(taskId), user_id: userId, author: author || personOf(userId)?.name || '?', body: cleanBody(body), created_at: Date.now() };
  c.updated_at = c.created_at;
  db.prepare('INSERT INTO comments (id, task_id, user_id, author, body, created_at, updated_at) VALUES (@id, @task_id, @user_id, @author, @body, @created_at, @updated_at)').run(c);
  const t = db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(c.task_id);
  if (t?.project_id && projectAudience(t.project_id).length > 1) {
    db.prepare('INSERT INTO activity (task_id, project_id, user_id, who, action, detail, at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(c.task_id, t.project_id, userId, c.author, 'commented', null, c.created_at);
  }
  if (t?.project_id) emitChange({ event: 'comment.created', project_id: t.project_id, task_id: c.task_id, by: c.author, comment: { id: c.id, body: c.body } });
  return commentOut(c);
}
const editComment = (id, body) => db.prepare('UPDATE comments SET body = ?, updated_at = ? WHERE id = ?').run(cleanBody(body), Date.now(), String(id));
const deleteComment = (id) => db.prepare('DELETE FROM comments WHERE id = ?').run(String(id));
// Chi è avvisato di un commento: chi ha creato il task e chi ci è assegnato.
function taskFollowers(taskId) {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND deleted = 0').get(String(taskId));
  if (!t) return [];
  return [...new Set([t.user_id, ...cleanAssignees(t.assignees)])].filter((u) => u === t.user_id || canAccessProject(u, t.project_id));
}

// Le persone citate con @nome in un commento: solo fra chi vede il task.
function mentioned(taskId, body) {
  const t = db.prepare('SELECT user_id, project_id FROM tasks WHERE id = ? AND deleted = 0').get(String(taskId));
  if (!t) return [];
  const people = [...new Set([t.user_id, ...(t.project_id ? projectAudience(t.project_id) : [])])].map(personOf).filter(Boolean);
  const out = new Set();
  for (const m of String(body || '').matchAll(/(?<![\p{L}\p{N}._%+-])@([\p{L}\p{N}._-]{2,40})/gu)) {
    const p = Parse.findPerson(m[1].replace(/[._-]+$/, ''), people);
    if (p) out.add(p.id);
  }
  return [...out];
}

// ── Modelli di progetto ──────────────────────────────────────
const { MAX_TEMPLATES } = Templates;
const templateOut = (r, userId) => ({ id: r.id, name: r.name, shared: !!r.shared, mine: r.user_id === userId, by: r.user_id === userId ? null : personOf(r.user_id)?.name || null, data: Templates.clean(r.data) });
const listTemplates = (userId) => db.prepare('SELECT * FROM templates WHERE user_id = ? OR shared = 1 ORDER BY name COLLATE NOCASE').all(userId).map((r) => templateOut(r, userId)).filter((t) => t.data);
function saveTemplate(userId, data, shared) {
  const t = Templates.checked(data);
  const json = JSON.stringify(t);
  if (db.prepare('SELECT COUNT(*) AS n FROM templates WHERE user_id = ?').get(userId).n >= MAX_TEMPLATES) throw new Error(`Al massimo ${MAX_TEMPLATES} modelli`);
  const id = db.prepare('INSERT INTO templates (user_id, name, data, shared, created_at) VALUES (?, ?, ?, ?, ?)').run(userId, t.name, json, shared ? 1 : 0, Date.now()).lastInsertRowid;
  return templateOut(db.prepare('SELECT * FROM templates WHERE id = ?').get(id), userId);
}
// Lo cancella chi l'ha fatto, o un amministratore se è per tutti.
function deleteTemplate(userId, id, isAdmin = false) {
  const r = db.prepare('SELECT * FROM templates WHERE id = ?').get(Number(id));
  if (!r || (r.user_id !== userId && !(isAdmin && r.shared))) return false;
  db.prepare('DELETE FROM templates WHERE id = ?').run(r.id);
  return true;
}

// ── Notifiche via mail (preferenze dell'utente) ──────────────
const NOTIFY_KEYS = ['assign', 'comment', 'mention', 'reminder', 'digest'];
function notifyPrefs(userId) {
  const u = getUser(userId);
  let n = {};
  try { n = JSON.parse(u?.notify || '{}') || {}; } catch {}
  return { email: u?.email || null, pending: u?.email_pending || null, ...Object.fromEntries(NOTIFY_KEYS.map((k) => [k, n[k] === true])), calShared: !!u?.cal_shared };
}
function setNotifyPrefs(userId, p = {}) {
  const cur = notifyPrefs(userId);
  const n = Object.fromEntries(NOTIFY_KEYS.map((k) => [k, typeof p[k] === 'boolean' ? p[k] : cur[k]]));
  db.prepare('UPDATE users SET notify = ? WHERE id = ?').run(JSON.stringify(n), userId);
  if (typeof p.calShared === 'boolean') db.prepare('UPDATE users SET cal_shared = ? WHERE id = ?').run(p.calShared ? 1 : 0, userId);
  return notifyPrefs(userId);
}
// L'indirizzo vale solo dopo la conferma dal link (24 ore).
function requestEmail(userId, email) {
  email = cleanEmail(email);
  if (!email) throw new Error('Indirizzo email non valido');
  const token = crypto.randomBytes(24).toString('base64url');
  db.prepare('UPDATE users SET email_pending = ?, email_token = ?, email_token_exp = ? WHERE id = ?').run(email, sha256(token), Date.now() + 86400000, userId);
  return token;
}
function confirmEmail(token) {
  if (!token || token.length < 16) return null;
  const u = db.prepare('SELECT * FROM users WHERE email_token = ? AND email_token_exp > ?').get(sha256(token), Date.now());
  if (!u || !u.email_pending) return null;
  db.prepare('UPDATE users SET email = email_pending, email_pending = NULL, email_token = NULL, email_token_exp = NULL WHERE id = ?').run(u.id);
  return getUser(u.id);
}
const clearEmail = (userId) => db.prepare('UPDATE users SET email = NULL, email_pending = NULL, email_token = NULL, email_token_exp = NULL WHERE id = ?').run(userId);
// Indirizzo a cui mandare una notifica di quel tipo, o null.
function mailFor(userId, kind) {
  const u = getUser(userId);
  if (!u || !u.is_active || !u.email) return null;
  const p = notifyPrefs(userId);
  return p[kind] ? u.email : null;
}

// Riepilogo del mattino: chi l'ha attivato, ha un indirizzo e oggi non l'ha avuto.
const digestUsers = (day) => db.prepare("SELECT id, email, notify FROM users WHERE is_active = 1 AND email IS NOT NULL AND (digest_day IS NULL OR digest_day != ?)").all(day)
  .filter((u) => parseJson(u.notify)?.digest === true);
const markDigest = (userId, day) => db.prepare('UPDATE users SET digest_day = ? WHERE id = ?').run(day, userId);

// ── Calendario: anche assegnati e condivisi (se l'utente lo vuole) ─
const calShared = (userId) => !!getUser(userId)?.cal_shared;
// withAssigned: i task assegnati a me ci sono sempre (riepilogo del mattino).
function calendarRows(userId, withAssigned = false) {
  const own = liveRows(userId);
  const all = calShared(userId);
  if (!all && !withAssigned) return own;
  const q = { u: userId };
  const seen = new Set(own.tasks.map((t) => t.id));
  const assigned = db.prepare(`SELECT * FROM tasks WHERE deleted = 0 AND user_id != @u AND assignees IS NOT NULL AND project_id IN ${MINE_OR_SHARED} AND ${SHOWN}`).all(q)
    .filter((t) => cleanAssignees(t.assignees).includes(userId) && !seen.has(t.id)).map(stripUser);
  const events = all ? db.prepare(`SELECT * FROM events WHERE deleted = 0 AND user_id != @u AND project_id IN ${MINE_OR_SHARED} AND ${SHOWN}`).all(q).map((e) => eventFor(userId, e)) : [];
  const projects = db.prepare(`SELECT * FROM projects WHERE deleted = 0 AND archived_at IS NULL AND trashed_at IS NULL AND user_id != @u AND id IN ${MINE_OR_SHARED}`).all(q).map(stripUser);
  return { tasks: [...own.tasks, ...assigned], events: [...own.events, ...events], projects: [...own.projects, ...projects] };
}
// Per i calendari esterni: eventi da inviare (i propri, e con l'interruttore
// quelli dei progetti condivisi, che dall'esterno restano in sola lettura).
// Circa 500 alla volta, ma mai a metà di un rev: condividere o svuotare un
// progetto dà lo stesso a tutti i suoi eventi, e chi legge riparte dal rev.
function calEventsAfter(userId, rev) {
  const mine = calShared(userId) ? `(user_id = @u OR project_id IN ${MINE_OR_SHARED})` : 'user_id = @u';
  return db.prepare(`SELECT * FROM events WHERE ${mine} AND rev > @r
    AND rev <= (SELECT MAX(rev) FROM (SELECT rev FROM events WHERE ${mine} AND rev > @r ORDER BY rev LIMIT 500)) ORDER BY rev`).all({ u: userId, r: rev });
}
// Di un progetto archiviato o nel cestino: nei calendari esterni non si mostra, come nel link .ics.
const hiddenProject = db.prepare('SELECT 1 FROM projects WHERE id = ? AND (archived_at IS NOT NULL OR trashed_at IS NOT NULL)');
const eventHidden = (e) => !!e?.project_id && !!hiddenProject.get(e.project_id);
const canSeeEvent = (userId, e) => !!e && (e.user_id === userId || (calShared(userId) && canAccessProject(userId, e.project_id)));

// ── Link di condivisione (senza account) ─────────────────────
// Come Vikunja: un link per progetto, con permesso (sola lettura o lettura e
// scrittura), un nome (compare nello storico e nei commenti), password e
// scadenza facoltative. Si salva solo l'hash del codice e della password.
const linkOut = (l) => ({ id: l.id, role: l.role, name: l.name, password: !!l.password_hash, created_at: l.created_at, expires_at: l.expires_at,
  created_by: personOf(l.created_by)?.name || null });
const listLinks = (pid) => db.prepare('SELECT * FROM link_shares WHERE project_id = ? ORDER BY created_at').all(pid).map(linkOut);
function createLink(userId, pid, { role = 'read', name = '', password = '', days = 0 } = {}) {
  if (!projectCan(pid, 'share')) throw new Error('In arrivo non si condivide');
  if (!canManageProject(userId, pid)) throw new Error('Progetto non trovato sul server: sincronizza e riprova');
  role = role === 'write' ? 'write' : 'read';
  if (password) checkNewPassword(password);
  const token = crypto.randomBytes(24).toString('base64url');
  const id = crypto.randomBytes(8).toString('hex');
  const d = Math.max(0, Math.min(365, Math.round(Number(days)) || 0));
  db.prepare('INSERT INTO link_shares (id, token_hash, project_id, role, name, password_hash, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, sha256(token), pid, role, str(name, 60).trim() || 'Link', password ? hashPassword(password) : null, userId, Date.now(), d ? Date.now() + d * 86400000 : null);
  return token;
}
const deleteLink = (pid, id) => db.prepare('DELETE FROM link_shares WHERE project_id = ? AND id = ?').run(pid, String(id)).changes > 0;
// Il link vale finché il progetto esiste, non è scaduto e chi l'ha creato
// può ancora gestirlo (se perde il permesso admin, il link smette di andare).
function linkByToken(token) {
  if (!token || typeof token !== 'string' || token.length < 16 || token.length > 100) return null;
  const l = db.prepare('SELECT * FROM link_shares WHERE token_hash = ?').get(sha256(token));
  if (!l || (l.expires_at && l.expires_at < Date.now())) return null;
  if (!projectOwner(l.project_id) || !canManageProject(l.created_by, l.project_id)) return null;
  // Nel cestino il link non risponde; ripristinando il progetto torna valido.
  if (db.prepare('SELECT trashed_at FROM projects WHERE id = ?').get(l.project_id).trashed_at) return null;
  const u = getUser(l.created_by);
  return u && u.is_active ? l : null;
}
const linkPasswordOk = (l, pw) => !l.password_hash || checkPassword(String(pw || ''), l.password_hash);
// Cosa vede chi apre il link: il progetto, i suoi task ed eventi.
function linkView(l) {
  const p = db.prepare('SELECT id, name, color FROM projects WHERE id = ? AND deleted = 0').get(l.project_id);
  const tasks = db.prepare('SELECT * FROM tasks WHERE project_id = ? AND deleted = 0 ORDER BY status = \'done\', due_date IS NULL, due_date, position').all(l.project_id)
    .map(stripUser).map((t) => ({ id: t.id, parent_id: t.parent_id, title: t.title, notes: t.notes, status: t.status, due_date: t.due_date, due_time: t.due_time,
      deadline: t.deadline, priority: t.priority, section_id: t.section_id || null, assignees: (t.assignees || []).map((id) => personOf(id)?.name).filter(Boolean), updated_at: t.updated_at, completed_at: t.completed_at }));
  const events = db.prepare('SELECT * FROM events WHERE project_id = ? AND deleted = 0 ORDER BY start_date').all(l.project_id)
    .map((e) => ({ id: e.id, title: e.title, start_date: e.start_date, start_time: e.start_time, end_date: e.end_date, end_time: e.end_time, location: e.location, repeat: e.repeat }));
  // Le sezioni vive in sola lettura, senza la loro configurazione.
  const sections = Model.sortSections(db.prepare('SELECT * FROM sections WHERE project_id = ? AND deleted = 0 AND archived = 0').all(l.project_id))
    .map((x) => ({ id: x.id, name: x.name, position: x.position }));
  return { project: { name: p.name, color: p.color }, role: l.role, name: l.name, sections, tasks, events };
}
// Scritture dal link: come il proprietario del progetto, col nome del link nello storico.
function linkWrite(l, { id, title, status }) {
  const owner = projectOwner(l.project_id);
  return asActor(`${l.name} (link)`, () => inTx(() => {
    if (id) {
      const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ? AND deleted = 0').get(String(id), l.project_id);
      if (!t) throw new Error('Task non trovato');
      const put = (row, patch) => upsert('tasks', TASK_COLS, owner, cleanTask({ ...stripUser(row), ...patch, updated_at: Math.max(Date.now(), row.updated_at + 1) }));
      // Le regole della spunta sono quelle di tutti (model.js): un ricorrente passa
      // alla prossima data, i sottotask seguono il padre, riaprire riapre gli antenati.
      const now = Date.now(), changed = STATUS.has(status) && status !== t.status;
      const patch = !changed ? {} : status === 'done' ? Model.nextAfterDone(stripUser(t), now) : { status, completed_at: null };
      put(t, { ...patch, ...(title !== undefined ? { title: str(title, 500).trim() || t.title } : {}) });
      if (changed && status === 'done') for (const c of Model.childrenAfterDone(stripUser(t), taskBranch(t.id).map((x) => stripUser(taskRow.get(x))), now)) put(taskRow.get(c.id), c);
      else if (changed) for (const a of Model.reopenAncestors(t, (x) => taskRow.get(x))) if (taskRow.get(a.id).project_id === t.project_id) put(taskRow.get(a.id), a);
      return t.id;
    }
    const tt = str(title, 500).trim();
    if (!tt) throw new Error('Manca il titolo');
    // Posizione esplicita: il task scritto dal link va in fondo, come in Todoist.
    const row = cleanTask({ id: crypto.randomUUID(), title: tt, project_id: l.project_id, position: Date.now() });
    upsert('tasks', TASK_COLS, owner, row);
    return row.id;
  }));
}

const personOf = (id) => { const u = db.prepare('SELECT username, display_name FROM users WHERE id = ?').get(id); return u ? { id, name: u.display_name || u.username, username: u.username } : null; };
function projectsSince(userId, since) {
  return db.prepare(`SELECT p.*, u.display_name AS owner_name, u.username AS owner_user
    FROM projects p JOIN users u ON u.id = p.user_id
    WHERE p.rev > @s AND (p.id IN ${MINE_OR_SHARED} OR (p.user_id = @u AND p.deleted = 1)) ORDER BY p.rev`).all({ u: userId, s: since })
    .map((p) => {
      const { owner_name, owner_user, ...rest } = p;
      const r = stripUser(rest);
      const who = projectAudience(p.id, true);
      r.members = who.length - 1;
      r.role = p.user_id === userId ? 'owner' : roleName(projectRight(userId, p.id)) || 'read'; // il mio resta mio anche da eliminato
      // Le persone del progetto: per assegnare i task e mostrare chi li ha.
      if (who.length > 1) r.people = who.map(personOf).filter(Boolean);
      if (p.user_id !== userId) r.owner = owner_name || owner_user;
      return r;
    });
}
// reminders: chi legge conosce i promemoria personali (ADR 0019). Agli altri non si mandano:
// ricevono il task quando cambia un loro promemoria, e quelli che hanno appena mandato
// (sent, gli id), perché nei campi vecchi possono avere un valore che qui non c'è.
function changesSince(userId, since = 0, reminders = false, sent = []) {
  since = knownSince(since);
  const q = { u: userId, s: since };
  const names = new Map();
  const name = (id) => {
    if (id == null) return null;
    if (!names.has(id)) names.set(id, personOf(id)?.name || null);
    return names.get(id);
  };
  // I propri progetti eliminati (anche dal cestino dopo 30 giorni) arrivano
  // come cancellati: gli altri dispositivi li tolgono.
  // Ricerche separate, ognuna sul suo indice: con un OR si rileggerebbero tutti i task.
  const changed = reminders ? 'rev > @s' : `id IN (SELECT id FROM tasks WHERE rev > @s AND user_id = @u
    UNION SELECT id FROM tasks WHERE rev > @s AND project_id IN ${MINE_OR_SHARED}
    UNION SELECT task_id FROM reminders WHERE rev > @s AND user_id = @u UNION SELECT value FROM json_each(@sent))`;
  const tasks = forPerson(userId, db.prepare(`SELECT * FROM tasks WHERE ${changed} AND (user_id = @u OR project_id IN ${MINE_OR_SHARED}) ORDER BY rev`)
    .all(reminders ? q : { ...q, sent: JSON.stringify(sent) })).map((t) => ({
    ...t, creator_name: name(t.created_by), assigner_name: name(t.assigned_by),
  }));
  const projects = projectsSince(userId, since);
  // Non più visibili: si mandano come cancellati (solo se davvero non li vede).
  const events = db.prepare(`SELECT * FROM events WHERE rev > @s AND (user_id = @u OR project_id IN ${MINE_OR_SHARED}) ORDER BY rev`).all(q).map((e) => eventFor(userId, e));
  // I progetti visibili si calcolano una volta: chi esce da un progetto grande ha una riga per ogni task.
  const visible = new Set(db.prepare(`SELECT id FROM ${MINE_OR_SHARED}`).all(q).map((p) => p.id));
  const stillSees = (kind, id) => { const x = db.prepare(`SELECT user_id, project_id FROM ${kind} WHERE id = ?`).get(id); return !!x && (x.user_id === userId || visible.has(x.project_id)); };
  for (const g of db.prepare('SELECT * FROM gone WHERE user_id = @u AND rev > @s').all(q)) {
    if ((g.kind === 'tasks' || g.kind === 'events') && !stillSees(g.kind, g.id)) {
      (g.kind === 'tasks' ? tasks : events).push({ id: g.id, deleted: 1, updated_at: g.rev });
    }
    // Il proprio progetto eliminato arriva già intero, qui sopra.
    if (g.kind === 'projects' && !canAccessProject(userId, g.id) && !projects.some((p) => p.id === g.id)) projects.push({ id: g.id, name: '', deleted: 1, updated_at: g.rev });
  }
  const sections = db.prepare(`SELECT * FROM sections WHERE rev > @s AND project_id IN ${MINE_OR_SHARED} ORDER BY rev`).all(q).map(stripUser);
  const sectionSees = db.prepare(`SELECT 1 FROM sections WHERE id = @id AND project_id IN ${MINE_OR_SHARED}`);
  for (const g of db.prepare("SELECT * FROM gone WHERE user_id = @u AND kind = 'sections' AND rev > @s").all(q)) {
    if (!sectionSees.get({ ...q, id: g.id })) sections.push({ id: g.id, deleted: 1, updated_at: g.rev });
  }
  const alarms = db.prepare('SELECT * FROM alarms WHERE user_id = @u AND rev > @s ORDER BY rev').all(q).map(stripUser);
  const collapsed = db.prepare('SELECT task_id, collapsed, updated_at FROM task_collapsed WHERE user_id = @u AND rev > @s ORDER BY rev').all(q);
  const section_collapsed = db.prepare('SELECT section_id, collapsed, updated_at FROM section_collapsed WHERE user_id = @u AND rev > @s ORDER BY rev').all(q);
  const task_order = db.prepare('SELECT scope, task_id, position, day, updated_at FROM task_order WHERE user_id = @u AND rev > @s ORDER BY rev').all(q);
  const view_sort = db.prepare('SELECT view_key, mode, updated_at FROM view_sort WHERE user_id = @u AND rev > @s ORDER BY rev').all(q);
  // rrule: 1 annuncia che il server legge le ricorrenze come RRULE (C2): senza, l'app non le manda.
  // views: 1 annuncia che il server salva la vista dei progetti (#106).
  // order: 1 annuncia che il server conosce l'ordine manuale (F1): finché non
  // lo legge, l'app nuova con un server vecchio non offre Manuale.
  const filters = db.prepare('SELECT * FROM filters WHERE user_id = @u AND rev > @s ORDER BY rev').all(q).map(stripUser);
  return { tasks, projects, sections, events, alarms, filters, ...(reminders && { reminders: remindersSince(q, stillSees) }), collapsed, section_collapsed, task_order, view_sort, calendars: calendarsOf(userId), order: 1, rrule: 1, views: 1, rev: tellRev(), me: userId };
}
// Quelli dei task che vede, di chiunque siano. Un task cambiato rimanda anche i suoi:
// così li riceve chi lo vede da adesso, e chi li aveva tolti con un task che torna.
// Un task eliminato li porta via anche sul dispositivo, senza una riga per ognuno. Di
// quelli dei task che non vede più arriva solo che non ci sono, mai i valori.
function remindersSince(q, stillSees) {
  const sees = `(user_id = @u OR project_id IN ${MINE_OR_SHARED})`;
  const rows = db.prepare(`SELECT * FROM reminders WHERE id IN (SELECT id FROM reminders WHERE rev > @s
      UNION SELECT r.id FROM reminders r JOIN (SELECT id FROM tasks WHERE rev > @s AND ${sees}) t ON t.id = r.task_id WHERE r.deleted = 0)
    AND task_id IN (SELECT id FROM tasks WHERE deleted = 0 AND ${sees}) ORDER BY rev`).all(q).map((r) => ({ ...stripUser(r), user_id: r.user_id }));
  const lost = new Map();
  for (const g of db.prepare(`SELECT r.id, r.task_id, g.rev FROM gone g JOIN reminders r ON r.task_id = g.id
    WHERE g.user_id = @u AND g.kind = 'tasks' AND g.rev > @s`).all(q)) {
    if (!lost.has(g.task_id)) lost.set(g.task_id, !stillSees('tasks', g.task_id));
    if (lost.get(g.task_id)) rows.push({ id: g.id, deleted: 1, updated_at: g.rev });
  }
  // Le righe cancellate dal database insieme a un account.
  return rows.concat(db.prepare(`SELECT id, 1 AS deleted, rev AS updated_at FROM gone g WHERE user_id = @u AND kind = 'reminders' AND rev > @s
    AND NOT EXISTS (SELECT 1 FROM reminders WHERE id = g.id)`).all(q));
}

// Le sezioni vive che l'utente vede (mail, link): senza passare da changesSince.
const visibleSections = (userId) => db.prepare(`SELECT * FROM sections WHERE deleted = 0 AND project_id IN ${MINE_OR_SHARED}`).all({ u: userId }).map(stripUser);
// Letture mirate per l'API (#182): solo le righe che servono, senza ricalcolare
// il primo sync. Il cestino non si vede; gli archiviati sì.
const LIVE_PROJECTS = `(SELECT id FROM projects WHERE deleted = 0 AND trashed_at IS NULL AND id IN ${MINE_OR_SHARED})`;
const LIVE_TASK = `deleted = 0 AND ((user_id = @u AND COALESCE(project_id, '') = '') OR project_id IN ${LIVE_PROJECTS})`;
const liveProjects = (userId) => projectsSince(userId, 0).filter((p) => !p.deleted && !p.trashed_at);
const liveSections = (userId) => db.prepare(`SELECT * FROM sections WHERE deleted = 0 AND project_id IN ${LIVE_PROJECTS} ORDER BY rev`).all({ u: userId }).map(stripUser);
const liveTask = (userId, id) => { const t = db.prepare(`SELECT * FROM tasks WHERE id = @id AND ${LIVE_TASK}`).get({ u: userId, id: String(id) }); return t ? forPerson(userId, [t])[0] : null; };
// I task indicati con tutti i loro antenati e discendenti.
const liveBranch = (userId, ids) => forPerson(userId, db.prepare(`WITH RECURSIVE
  up(id) AS (SELECT value FROM json_each(@ids) UNION SELECT t.parent_id FROM tasks t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL),
  down(id) AS (SELECT value FROM json_each(@ids) UNION SELECT t.id FROM tasks t JOIN down ON t.parent_id = down.id)
  SELECT * FROM tasks WHERE id IN (SELECT id FROM up UNION SELECT id FROM down) AND ${LIVE_TASK}`)
  .all({ u: userId, ids: JSON.stringify(ids.filter(Boolean).map(String)) }));
const liveWithDeps = (userId) => forPerson(userId, db.prepare(`SELECT * FROM tasks WHERE COALESCE(deps, '') NOT IN ('', '[]') AND ${LIVE_TASK}`).all({ u: userId }));
const liveLabels = (userId) => db.prepare(`SELECT labels FROM tasks WHERE COALESCE(labels, '') NOT IN ('', '[]') AND ${LIVE_TASK} ORDER BY rev`).all({ u: userId }).flatMap((t) => stripUser(t).labels || []);
// match vede la riga com'è nel database: si completano solo le prime max.
function liveTasks(userId, match, max, filter = null) {
  const rows = db.prepare(`SELECT * FROM tasks WHERE ${LIVE_TASK} ORDER BY rev`).all({ u: userId }).filter((t) => match(t) && (!filter || filter(stripUser(t))));
  return { tasks: forPerson(userId, rows.slice(0, max)), total: rows.length };
}
// Quanti task vede un utente (suoi e dei progetti che vede): il peso del suo
// primo sync. Per le statistiche dell'amministratore.
const visibleTaskCount = (userId) => db.prepare(`SELECT COUNT(*) n FROM tasks WHERE deleted = 0 AND (user_id = @u OR project_id IN ${MINE_OR_SHARED})`).get({ u: userId }).n;

// Condivide un progetto con una persona: la riceve al prossimo sync.
// Chi ha il permesso admin (o il proprietario) gestisce le condivisioni.
const canManageProject = (userId, pid) => projectRight(userId, pid) >= 3;
function shareProject(actorId, pid, memberId, role = 'write') {
  if (!projectCan(pid, 'share')) throw new Error('In arrivo non si condivide');
  if (!canManageProject(actorId, pid)) throw new Error('Progetto non trovato sul server: sincronizza e riprova');
  if (memberId === projectOwner(pid)) throw new Error('È il proprietario del progetto');
  return db.transaction(() => reshare([pid], () => {
    db.prepare(`INSERT INTO project_members (project_id, user_id, added_at, role) VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id, user_id) DO UPDATE SET role = excluded.role`).run(pid, memberId, Date.now(), cleanRole(role));
  }))();
}
const unshareProject = (pid, memberId) => db.transaction(() => reshare([pid],
  () => db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?').run(pid, memberId).changes > 0))();
function shareProjectTeam(actorId, pid, teamId, role = 'write') {
  if (!projectCan(pid, 'share')) throw new Error('In arrivo non si condivide');
  if (!canManageProject(actorId, pid)) throw new Error('Progetto non trovato sul server: sincronizza e riprova');
  if (!getTeam(teamId)) throw new Error('Team non trovato');
  return db.transaction(() => reshare([pid], () => {
    db.prepare(`INSERT INTO project_teams (project_id, team_id, added_at, role) VALUES (?, ?, ?, ?)
      ON CONFLICT(project_id, team_id) DO UPDATE SET role = excluded.role`).run(pid, teamId, Date.now(), cleanRole(role));
  }))();
}
const unshareProjectTeam = (pid, teamId) => db.transaction(() => reshare([pid],
  () => db.prepare('DELETE FROM project_teams WHERE project_id = ? AND team_id = ?').run(pid, teamId).changes > 0))();
const projectOwner = (pid) => db.prepare('SELECT user_id FROM projects WHERE id = ? AND deleted = 0').get(pid)?.user_id ?? null;
const projectMembers = (pid) => db.prepare(`SELECT u.id, u.username, u.display_name, m.role FROM project_members m JOIN users u ON u.id = m.user_id
  WHERE m.project_id = ? ORDER BY u.username`).all(pid);
const projectTeams = (pid) => db.prepare(`SELECT t.id, t.name, pt.role, (SELECT COUNT(*) FROM team_members tm WHERE tm.team_id = t.id) AS size
  FROM project_teams pt JOIN teams t ON t.id = pt.team_id WHERE pt.project_id = ? ORDER BY t.name`).all(pid);

// ── Team ─────────────────────────────────────────────────────
// Come Vikunja: chiunque crea un team e ne diventa admin; gli admin del team
// aggiungono e tolgono persone. I progetti condivisi col team seguono.
const getTeam = (id) => db.prepare('SELECT * FROM teams WHERE id = ?').get(Number(id)) || null;
const teamProjects = (teamId) => db.prepare('SELECT project_id FROM project_teams WHERE team_id = ?').all(teamId).map((r) => r.project_id);
const isTeamAdmin = (userId, teamId) => !!db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ? AND is_admin = 1').get(teamId, userId);
const isTeamMember = (userId, teamId) => !!db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND user_id = ?').get(teamId, userId);
const cleanTeamName = (n) => { const v = str(n, 80).trim(); if (!v) throw new Error('Il team ha bisogno di un nome'); return v; };
function createTeam(userId, { name, description = '' }) {
  return db.transaction(() => {
    const id = db.prepare('INSERT INTO teams (name, description, created_by, created_at) VALUES (?, ?, ?, ?)')
      .run(cleanTeamName(name), str(description, 500), userId, Date.now()).lastInsertRowid;
    db.prepare('INSERT INTO team_members (team_id, user_id, is_admin, added_at) VALUES (?, ?, 1, ?)').run(id, userId, Date.now());
    return getTeam(id);
  })();
}
const updateTeam = (id, { name, description = '' }) => db.prepare('UPDATE teams SET name = ?, description = ? WHERE id = ?').run(cleanTeamName(name), str(description, 500), id);
const deleteTeam = (id) => db.transaction(() => reshare(teamProjects(id), () => db.prepare('DELETE FROM teams WHERE id = ?').run(id)))();
// I team di un utente; l'amministratore del server li vede tutti.
function listTeams(userId, all = false) {
  return db.prepare(`SELECT t.*, (SELECT COUNT(*) FROM team_members m WHERE m.team_id = t.id) AS size,
      COALESCE((SELECT is_admin FROM team_members m WHERE m.team_id = t.id AND m.user_id = @u), -1) AS me
    FROM teams t ${all ? '' : 'WHERE t.id IN (SELECT team_id FROM team_members WHERE user_id = @u)'} ORDER BY t.name COLLATE NOCASE`).all({ u: userId })
    .map(({ me, ...t }) => ({ ...t, member: me >= 0, admin: me === 1 }));
}
const teamMembers = (id) => db.prepare(`SELECT u.id, u.username, u.display_name, m.is_admin FROM team_members m JOIN users u ON u.id = m.user_id
  WHERE m.team_id = ? ORDER BY u.username`).all(id);
// Aggiungere di nuovo chi c'è già non gli toglie il ruolo di admin: per quello
// c'è setTeamAdmin, che non lascia il team senza admin.
const addTeamMember = (teamId, userId, isAdmin = false) => db.transaction(() => reshare(teamProjects(teamId), () => {
  db.prepare(`INSERT INTO team_members (team_id, user_id, is_admin, added_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(team_id, user_id) DO UPDATE SET is_admin = MAX(is_admin, excluded.is_admin)`).run(teamId, userId, isAdmin ? 1 : 0, Date.now());
}))();
function removeTeamMember(teamId, userId) {
  const admins = db.prepare('SELECT user_id FROM team_members WHERE team_id = ? AND is_admin = 1').all(teamId).map((r) => r.user_id);
  if (admins.length === 1 && admins[0] === userId) throw new Error("È l'unico admin del team: nomina prima un altro admin o elimina il team");
  return db.transaction(() => reshare(teamProjects(teamId), () => db.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').run(teamId, userId).changes > 0))();
}
function setTeamAdmin(teamId, userId, on) {
  if (!on) {
    const admins = db.prepare('SELECT user_id FROM team_members WHERE team_id = ? AND is_admin = 1').all(teamId).map((r) => r.user_id);
    if (admins.length === 1 && admins[0] === userId) throw new Error("Serve almeno un admin nel team");
  }
  db.prepare('UPDATE team_members SET is_admin = ? WHERE team_id = ? AND user_id = ?').run(on ? 1 : 0, teamId, userId);
}

// ── Eliminare un utente ──────────────────────────────────────
// I suoi dati personali spariscono. I progetti che vedeva anche qualcun altro
// passano a una di quelle persone (docs/adr/0016-eredita-dei-progetti.md), così
// il lavoro comune resta; i suoi task ed eventi nei progetti condivisi passano
// al proprietario.
// Chi eredita: prima gli attivi, poi il permesso più alto (anche da un team o da
// una madre), poi il proprietario della madre più vicina, poi chi è membro
// proprio di questo progetto, poi chi c'è da più tempo.
function heirOf(pid, leaving) {
  const chain = ancestors(pid);
  const since = db.prepare(`SELECT MIN(at) AS at FROM (
    SELECT added_at AS at FROM project_members WHERE user_id = @u AND project_id IN (SELECT value FROM json_each(@chain))
    UNION ALL SELECT MAX(tm.added_at, pt.added_at) FROM project_teams pt JOIN team_members tm ON tm.team_id = pt.team_id
      WHERE tm.user_id = @u AND pt.project_id IN (SELECT value FROM json_each(@chain)))`);
  const owners = chain.map(projectOwner);
  const near = (u) => { const i = owners.indexOf(u); return i < 0 ? owners.length : i; };
  const direct = db.prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?');
  return projectAudience(pid).filter((u) => u !== leaving).map((u) => ({
    id: u, active: getUser(u).is_active ? 1 : 0, right: projectRight(u, pid), near: near(u), direct: direct.get(pid, u) ? 1 : 0,
    at: since.get({ u, chain: JSON.stringify(chain) }).at ?? 0,
  })).sort((a, b) => b.active - a.active || b.right - a.right || a.near - b.near || b.direct - a.direct || a.at - b.at || a.id - b.id)[0]?.id ?? null;
}
function deleteUser(id) {
  // I file si tolgono solo a eliminazione riuscita.
  for (const f of dropUser(id)) fs.rmSync(attachPath(f.id), { force: true });
}
const dropUser = db.transaction((id) => {
  const owned = db.prepare('SELECT id FROM projects WHERE user_id = ? AND deleted = 0').all(id).map((r) => r.id);
  const sharedIn = db.prepare(`SELECT project_id AS id FROM (${AUTHORS}) WHERE user_id = ? AND project_id IS NOT NULL`).all(id).map((r) => r.id);
  const pids = [...new Set([...owned, ...sharedIn])];
  const setOwner = db.prepare('UPDATE projects SET user_id = ? WHERE id = ?');
  const dropMember = db.prepare('DELETE FROM project_members WHERE project_id = ? AND user_id = ?');
  const setAssignees = db.prepare('UPDATE tasks SET assignees = ?, assigned_by = ?, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?');
  const setConfig = db.prepare('UPDATE sections SET config = ?, updated_at = MAX(updated_at + 1, ?), rev = ? WHERE id = ?');
  return reshare(pids, () => {
    // Prima le madri: chi ne eredita una vede, e quindi eredita, anche i sottoprogetti.
    const depth = new Map(owned.map((pid) => [pid, ancestors(pid).length]));
    for (const pid of owned.sort((a, b) => depth.get(a) - depth.get(b))) {
      const heir = heirOf(pid, id);
      if (!heir) {
        // Non lo vede nessun altro: sparisce. Un sottoprogetto che resta sale in cima.
        db.prepare('UPDATE projects SET parent_id = NULL, updated_at = ?, rev = ? WHERE parent_id = ? AND deleted = 0').run(Date.now(), nextRev(), pid);
        continue;
      }
      console.log(`[raptor] utente ${id} eliminato: il progetto ${pid} passa all'utente ${heir}`);
      setOwner.run(heir, pid);
      dropMember.run(pid, heir);
    }
    for (const pid of pids) {
      const owner = projectOwner(pid);
      if (!owner || owner === id) continue;
      handOver(pid, id, owner);
    }
    for (const t of db.prepare('SELECT id, assignees, assigned_by FROM tasks WHERE assignees IS NOT NULL OR assigned_by = ?').all(id)) {
      const prev = cleanAssignees(t.assignees), next = prev.filter((x) => x !== id);
      if (prev.length !== next.length || t.assigned_by === id) {
        const assigner = next.length && t.assigned_by !== id ? t.assigned_by : null;
        setAssignees.run(next.length ? JSON.stringify(next) : null, assigner, Date.now(), nextRev(), t.id);
      }
    }
    // I suoi promemoria spariscono con lui: dove il task resta avvisano il proprietario del
    // progetto (#256). Le righe non restano, quindi lo si dice a chi le vedeva.
    for (const r of db.prepare('SELECT r.id, r.task_id, t.project_id FROM reminders r JOIN tasks t ON t.id = r.task_id WHERE r.user_id = ?').all(id)) {
      const owner = projectOwner(r.project_id);
      if (!owner || owner === id) continue;
      leaveReminders(r.task_id, id, owner);
      const rev = nextRev();
      for (const u of projectAudience(r.project_id)) if (u !== id) markGone(u, 'reminders', r.id, rev);
    }
    db.prepare('UPDATE reminders SET created_by = NULL, rev = ? WHERE created_by = ?').run(nextRev(), id);
    // Nessuno risulta più autore di questi task.
    db.prepare('UPDATE tasks SET created_by = NULL, rev = ? WHERE created_by = ?').run(nextRev(), id);
    // L'utente non è più fra gli assegnati delle regole di nessuna sezione.
    // Un config malformato (to non è una lista) si lascia com'è: lo ripara cleanSectionConfig a chi lo legge.
    for (const x of db.prepare("SELECT id, config FROM sections WHERE config LIKE '%assign%'").all()) {
      const config = seenInRule(x.config, { has: (u) => u !== id });
      if (config) setConfig.run(config, Date.now(), nextRev(), x.id);
    }
    db.prepare('DELETE FROM teams WHERE id IN (SELECT team_id FROM team_members WHERE user_id = ?) AND id NOT IN (SELECT team_id FROM team_members WHERE user_id != ?)').run(id, id);
    // Team rimasto senza admin: diventa admin il membro più vecchio.
    for (const tm of db.prepare('SELECT team_id FROM team_members WHERE user_id = ? AND is_admin = 1').all(id)) {
      db.prepare('DELETE FROM team_members WHERE team_id = ? AND user_id = ?').run(tm.team_id, id);
      if (!db.prepare('SELECT 1 FROM team_members WHERE team_id = ? AND is_admin = 1').get(tm.team_id)) {
        db.prepare('UPDATE team_members SET is_admin = 1 WHERE team_id = ? AND user_id = (SELECT user_id FROM team_members WHERE team_id = ? ORDER BY added_at LIMIT 1)').run(tm.team_id, tm.team_id);
      }
    }
    // I file caricati su task di altri restano, a chi ha il task.
    db.prepare(`UPDATE attachments SET user_id = (SELECT t.user_id FROM tasks t WHERE t.id = attachments.task_id)
      WHERE user_id = ? AND task_id IN (SELECT id FROM tasks WHERE user_id != ?)`).run(id, id);
    const files = db.prepare('SELECT id FROM attachments WHERE user_id = ?').all(id);
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    db.prepare("DELETE FROM settings WHERE key IN (?, ?) OR ((key LIKE 'ics:%' OR key LIKE 'mail:%') AND value = ?)").run('restored:' + id, 'access:' + id, String(id));
    setSetting('last_user_id', String(Math.max(id, Number(getSetting('last_user_id')) || 0)));
    return files;
  });
});

// ── Inviti ───────────────────────────────────────────────────
// Un link valido 7 giorni con cui la persona sceglie nome utente e password.
function createInvite(createdBy, { email = '', isAdmin = false } = {}) {
  email = cleanEmail(email);
  const token = crypto.randomBytes(24).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO invites (token_hash, email, is_admin, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(sha256(token), email || null, isAdmin ? 1 : 0, createdBy, now, now + 7 * 86400000);
  return token;
}
const inviteByToken = (token) => (token && token.length >= 16
  ? db.prepare('SELECT * FROM invites WHERE token_hash = ? AND used_by IS NULL AND expires_at > ?').get(sha256(token), Date.now()) || null : null);
const listInvites = () => db.prepare(`SELECT substr(token_hash, 1, 12) AS id, email, is_admin, created_at, expires_at FROM invites
  WHERE used_by IS NULL AND expires_at > ? ORDER BY created_at DESC`).all(Date.now());
const revokeInvite = (id) => db.prepare("DELETE FROM invites WHERE substr(token_hash, 1, 12) = ? AND used_by IS NULL").run(String(id)).changes > 0;
const acceptInvite = db.transaction((token, { username, password, displayName }) => {
  const inv = inviteByToken(token);
  if (!inv) throw new Error('Invito scaduto o già usato');
  const u = createUser({ username, password, displayName, isAdmin: inv.is_admin });
  db.prepare('UPDATE invites SET used_by = ? WHERE token_hash = ?').run(u.id, inv.token_hash);
  return u;
});
function stripUser(r) {
  const { user_id, rev, ...rest } = r;
  if (typeof rest.place === 'string') rest.place = parseJson(rest.place);
  // board e col non si espongono più (le colonne sono sezioni); config è di una sezione.
  delete rest.board; delete rest.col;
  if (typeof rest.config === 'string') rest.config = Model.cleanSectionConfig(parseJson(rest.config));
  if ('deps' in rest) rest.deps = Plan.clean(rest.deps, rest.id);
  if ('assignees' in rest) rest.assignees = cleanAssignees(rest.assignees);
  if ('labels' in rest) rest.labels = cleanLabels(rest.labels);
  if ('attendees' in rest) rest.attendees = Model.cleanAttendees(rest.attendees);
  return rest;
}
// Un evento come lo riceve una persona. Di quello di un altro non sa in quale
// calendario sta né chi è invitato: sono indirizzi di gente che non c'entra. Sa se è bloccato.
function eventFor(userId, r) {
  const e = stripUser(r);
  if (r.user_id !== userId) Object.assign(e, { calendar: null, attendees: [], others: 1, ...(lockOf(r, userId) && { locked: 1 }) });
  return e;
}
// I calendari di una persona, come li riceve un dispositivo. Da un servizio spento sul server non partono inviti.
const calendarsOf = (userId) => db.prepare('SELECT provider AS id, account, name, color, hidden, readonly, invites FROM cal_links WHERE user_id = ? ORDER BY created_at, rowid').all(userId)
  .map((c) => (c.invites && !calendarKeys.active(Model.calendarService(c.id)) ? { ...c, invites: 0 } : c));
// I task come li vede una persona: nei campi del vecchio promemoria c'è il suo (ADR 0019).
function personalReminders(userId, rows = null) {
  const mine = new Map();
  const select = 'SELECT * FROM reminders WHERE user_id = ? AND deleted = 0';
  const list = rows
    ? db.prepare(select + ' AND task_id IN (SELECT value FROM json_each(?))').all(userId, JSON.stringify(rows.map((t) => t.id)))
    : db.prepare(select).all(userId);
  for (const r of list) {
    if (!mine.has(r.task_id)) mine.set(r.task_id, []);
    mine.get(r.task_id).push(r);
  }
  return (id) => mine.get(id) || [];
}
function forPerson(userId, rows) {
  const mine = personalReminders(userId, rows);
  return rows.map((t) => ({ ...stripUser(t), ...Model.legacyFields(t, mine(t.id)) }));
}

// I filtri sono privati: la ricerca per ID include l'account anche nelle scritture API.
const ownedFilter = db.prepare('SELECT * FROM filters WHERE user_id = ? AND id = ? AND deleted = 0');
const filtersFor = (userId) => db.prepare('SELECT * FROM filters WHERE user_id = ? AND deleted = 0 ORDER BY position, id').all(userId).map(stripUser);
const getFilter = (userId, id) => {
  const row = ownedFilter.get(userId, id);
  return row ? stripUser(row) : null;
};
function cleanFilter(f) {
  const name = str(f.name, 120).trim(), query = str(f.query, 1000).trim();
  if (!f.deleted && (!name || !query)) return null;
  let normalized = query;
  if (!f.deleted) {
    try { normalized = Filtri.compile(query, {}, true).query; }
    catch (error) { if (!(error instanceof SyntaxError)) throw error; return null; }
    if (normalized.length > 1000) return null;
  }
  return { id: f.id, name, query: normalized, color: COLOR.test(f.color || '') ? f.color : PROJECT_COLOR, description: str(f.description, 1000),
    favorite: f.favorite ? 1 : 0, position: isNum(f.position) ? Number(f.position) : Date.now(),
    updated_at: Math.trunc(Number(f.updated_at)) || Date.now(), deleted: f.deleted ? 1 : 0 };
}
function writeFilter(userId, id, fields, remove = false) {
  const cur = id ? ownedFilter.get(userId, id) : null;
  if (id && !cur) throw Object.assign(new Error('Filtro non trovato'), { status: 404 });
  const allowed = Object.fromEntries(['name', 'query', 'color', 'description', 'favorite', 'position']
    .filter((key) => Object.hasOwn(fields, key)).map((key) => [key, fields[key]]));
  const row = cleanFilter({ ...cur, ...allowed, id: id || crypto.randomUUID(), deleted: remove,
    updated_at: Math.max(Date.now(), (cur?.updated_at || 0) + 1) });
  if (!row) throw Object.assign(new Error('Nome o sintassi del filtro non validi'), { status: 400 });
  upsert('filters', FILTER_COLS, userId, row);
  return stripUser(row);
}

const getTask = (userId, id) => {
  const t = db.prepare('SELECT * FROM tasks WHERE id = ? AND user_id = ? AND deleted = 0').get(id, userId);
  return t ? forPerson(userId, [t])[0] : null;
};
// Chi può vedere un task (con commenti e allegati) e chi può modificarlo: in un
// progetto contano i permessi del progetto, fuori solo chi l'ha creato.
const canEditTask = (userId, id) => {
  const t = db.prepare('SELECT user_id, project_id FROM tasks WHERE id = ? AND deleted = 0').get(String(id));
  if (!t) return false;
  return projectOwner(t.project_id) ? projectRight(userId, t.project_id) >= 2 : t.user_id === userId;
};
const canAccessTask = (userId, id) => {
  const t = db.prepare('SELECT user_id, project_id FROM tasks WHERE id = ? AND deleted = 0').get(String(id));
  return !!t && (projectOwner(t.project_id) ? canAccessProject(userId, t.project_id) : t.user_id === userId);
};
// Un task che si vede, anche se l'ha creato un altro.
const visibleTask = (userId, id) => (canAccessTask(userId, id) ? forPerson(userId, [taskRow.get(String(id))])[0] : null);
// Sotto parentId si entra nel suo progetto: serve poterci scrivere (A2 §6).
// Un padre senza progetto è un task personale: solo del suo proprietario.
function canNestUnder(userId, parentId) {
  const p = parentId && db.prepare('SELECT user_id, project_id, deleted FROM tasks WHERE id = ?').get(String(parentId));
  if (!p || p.deleted) return true;
  return p.project_id ? projectRight(userId, p.project_id) >= 2 : p.user_id === userId;
}
// Discendenti a ogni livello tra i task che l'utente vede (azioni dalle notifiche).
const descendantsOf = (userId, id) => Model.descendants(id, db.prepare(`SELECT * FROM tasks WHERE deleted = 0 AND (user_id = @u OR project_id IN ${MINE_OR_SHARED})`).all({ u: userId }).map(stripUser));
const inTx = (fn) => afterCommit(() => db.transaction(fn)());
function patchTask(userId, id, fields, from = null) {
  const t = visibleTask(userId, id);
  if (!t) return null;
  const next = cleanTask({ ...t, ...fields, id, updated_at: Math.max(Date.now(), t.updated_at + 1) });
  source = from;
  try { inTx(() => upsert('tasks', TASK_COLS, userId, next)); } finally { source = null; }
  return visibleTask(userId, id);
}

// ── Sezioni: operazioni per API v1 e mail (B3 sez. 1-4; ticket #127) ──
// Gli errori portano lo stato HTTP: 400 dati, 403 sola lettura, 404 non visibile.
const fail = (status, message) => Object.assign(new Error(message), { status });
const sectionFor = (userId, id) => {
  const s = sectionRow.get(String(id));
  if (!s || s.deleted || !canAccessProject(userId, s.project_id)) throw fail(404, 'Sezione non trovata');
  return s;
};
const needWrite = (userId, pid) => { if (projectRight(userId, pid) < 2) throw fail(403, 'Sola lettura'); };
const sectionOut = (id) => stripUser(sectionRow.get(id));
const tailPosition = (pid) => (db.prepare('SELECT MAX(position) AS m FROM sections WHERE project_id = ? AND deleted = 0').get(pid).m ?? 0) + 1;
const isNum = (v) => v !== null && v !== '' && v !== undefined && Number.isFinite(Number(v));
function writeSection(userId, cur, patch) {
  const row = cleanSection({ ...cur, ...patch, updated_at: Math.max(Date.now(), (cur?.updated_at || 0) + 1) });
  upsert('sections', SECTION_COLS, userId, row);
  return sectionOut(row.id);
}
// Le radici di una sezione e tutti i loro discendenti, vivi.
const sectionBranch = (sid) => db.prepare(`WITH RECURSIVE b(id) AS (SELECT id FROM tasks t WHERE section_id = ? AND ${ROOT} AND deleted = 0
  UNION SELECT c.id FROM tasks c JOIN b ON c.parent_id = b.id WHERE c.deleted = 0) SELECT id FROM b`).all(sid).map((r) => r.id);
function createSection(userId, b = {}) {
  const pid = String(b.project_id || '');
  if (!canAccessProject(userId, pid)) throw fail(404, 'Progetto non trovato');
  needWrite(userId, pid);
  const name = Model.sectionName(b.name);
  if (!name) throw fail(400, 'Serve un nome (name)');
  if (activeCount(pid) >= Model.SECTION_MAX) throw fail(400, 'Al massimo 20 sezioni per progetto');
  if (b.position != null && !isNum(b.position)) throw fail(400, 'position non valida');
  if ('collapsed' in b && typeof b.collapsed !== 'boolean') throw fail(400, 'collapsed non valido: serve true o false');
  return inTx(() => {
    const out = writeSection(userId, null, { id: crypto.randomUUID(), project_id: pid, name, position: isNum(b.position) ? Number(b.position) : tailPosition(pid),
      config: b.config && typeof b.config === 'object' ? b.config : {}, created_at: Date.now() });
    if ('collapsed' in b) writeSectionCollapsed(userId, out.id, b.collapsed);
    return out;
  });
}
// Se la regola di stato di una sezione cambia, i task che ci sono si allineano (B3 sez. 1).
function alignStatus(userId, sid, status) {
  const all = db.prepare('SELECT * FROM tasks WHERE project_id = (SELECT project_id FROM sections WHERE id = ?) AND deleted = 0').all(sid).map(stripUser);
  for (const t of all.filter((x) => x.section_id === sid && !hasParent(x))) {
    for (const { id, ...f } of Model.alignStatus(t, status, Model.descendants(t.id, all))) patchTask(userId, id, f);
  }
}
function updateSection(userId, id, b = {}) {
  const s = sectionFor(userId, id);
  // La compressione è dell'utente: vale anche in sola lettura.
  if ('collapsed' in b && typeof b.collapsed !== 'boolean') throw fail(400, 'collapsed non valido: serve true o false');
  const onlyCollapsed = Object.keys(b).every((k) => k === 'collapsed');
  if (onlyCollapsed) { if ('collapsed' in b) writeSectionCollapsed(userId, s.id, b.collapsed); return sectionOut(s.id); }
  needWrite(userId, s.project_id);
  const patch = {};
  if ('name' in b) { patch.name = Model.sectionName(b.name); if (!patch.name) throw fail(400, 'Il nome non può essere vuoto'); }
  if ('position' in b) { if (!isNum(b.position)) throw fail(400, 'position non valida'); patch.position = Number(b.position); }
  const old = Model.cleanSectionConfig(parseJson(s.config));
  if ('config' in b) { if (!b.config || typeof b.config !== 'object') throw fail(400, 'config non valida'); patch.config = Model.cleanSectionConfig({ ...old, ...b.config }); }
  if ('project_id' in b && String(b.project_id) !== s.project_id) {
    const to = String(b.project_id || '');
    if (!canAccessProject(userId, to)) throw fail(404, 'Progetto non trovato');
    needWrite(userId, to);
    if (!s.archived && activeCount(to) >= Model.SECTION_MAX) throw fail(400, 'Al massimo 20 sezioni per progetto');
    patch.project_id = to;
    if (!('position' in b)) patch.position = tailPosition(to);
  }
  const st = patch.config && patch.config.rules.status;
  return inTx(() => {
    if ('collapsed' in b) writeSectionCollapsed(userId, s.id, b.collapsed);
    const out = writeSection(userId, s, patch);
    if (st && st !== old.rules.status) alignStatus(userId, id, st);
    return out;
  });
}
// Archivia: chiude i task e i sottotask senza far avanzare i ricorrenti.
function archiveSection(userId, id) {
  const s = sectionFor(userId, id);
  needWrite(userId, s.project_id);
  if (s.archived) return sectionOut(id);
  const now = Date.now();
  return inTx(() => {
    for (const tid of sectionBranch(id)) if (taskRow.get(tid).status !== 'done') patchTask(userId, tid, { status: 'done', completed_at: now });
    return writeSection(userId, sectionRow.get(id), { archived: 1, archived_at: now });
  });
}
function unarchiveSection(userId, id) {
  const s = sectionFor(userId, id);
  needWrite(userId, s.project_id);
  if (!s.archived) return sectionOut(id);
  if (activeCount(s.project_id) >= Model.SECTION_MAX) throw fail(400, 'Al massimo 20 sezioni per progetto');
  return writeSection(userId, s, { archived: 0, archived_at: null });
}
// Elimina sezione, task e sottotask (anche completati); le dipendenze verso di loro cadono.
function deleteSection(userId, id) {
  const s = sectionFor(userId, id);
  needWrite(userId, s.project_id);
  inTx(() => {
    const ids = sectionBranch(id);
    for (const tid of ids) patchTask(userId, tid, { deleted: 1 });
    writeSection(userId, sectionRow.get(id), { deleted: 1 });
    purgeDeps(new Set(ids));
  });
}
// Un task radice entra in una sezione (API, mail): scattano le regole d'ingresso
// di model.js. row è il task da scrivere (si completa qui), cur com'era,
// explicit i campi scritti da chi l'ha creato, che prevalgono sulla regola.
// Torna cosa fare dopo aver scritto row: chiudere discendenti, creare sottotask.
function enterSection(userId, row, cur, explicit = []) {
  const none = () => {};
  if (row.parent_id || !row.section_id || (cur && cur.section_id === row.section_id)) return none;
  const s = sectionRow.get(row.section_id);
  if (!s || s.deleted || s.archived) return none;
  const section = { ...s, config: Model.cleanSectionConfig(parseJson(s.config)) };
  const all = cur ? db.prepare('SELECT * FROM tasks WHERE project_id = ? AND deleted = 0').all(row.project_id).map(stripUser) : [];
  const desc = Model.descendants(row.id, all), kids = desc.filter((k) => k.parent_id === row.id);
  const out = Model.enterSection(row, section, Model.today(), { descendants: desc, children: kids, explicit });
  Object.assign(row, out.patch);
  if (out.done) Object.assign(row, Model.nextAfterDone(row));
  return () => {
    const at = Math.max(Date.now(), row.updated_at + 1), byId = new Map(desc.map((k) => [k.id, k]));
    const rows = new Map();
    for (const c of [...(out.done ? Model.childrenAfterDone(row, desc, at, row.status !== 'done') : []), ...out.close]) rows.set(c.id, { ...byId.get(c.id), ...c, updated_at: Math.max(at, byId.get(c.id).updated_at + 1) });
    let pos = Math.max(0, ...kids.map((k) => k.position || 0));
    out.subs.forEach((title, i) => {
      const id = crypto.randomUUID();
      rows.set(id, { id, title, project_id: row.project_id, parent_id: row.id, status: 'todo', position: ++pos, created_at: at, updated_at: at });
    });
    if (rows.size) applyChanges(userId, { tasks: [...rows.values()], reminders: [] });
  };
}

// Creazione da una frase (API e mail): prima le regole della sezione, poi gli avvisi.
function createTaskWithReminders(userId, row, { written = [], explicit = [], legacy, place = true, now = Date.now(), source = null, notices = [] } = {}) {
  const after = enterSection(userId, row, null, explicit);
  const rule = row.remind ?? undefined; // senza regola vale l'Avviso di serie
  const standard = legacy ? legacy.remind : Model.standardReminder(row, written, now, rule);
  if (legacy && standard !== 'none') written = [...written, { type: standard, offset_min: legacy.remind_offset }];
  const wantsDate = written.some((r) => !r.at) || standard !== 'none';
  if (!row.due_date && wantsDate) row.due_date = Model.ymd(new Date(now));
  const reminders = Model.newReminders(row, userId, written, now, legacy ? 'none' : rule).map((r) => ({ ...r, updated_at: row.updated_at }));
  const denied = [];
  applyChanges(userId, { tasks: [row], reminders, place, current: true }, [], notices, source, null, null, denied);
  if (taskRow.get(row.id)) after();
  return denied;
}

// Gli avvisi da dare adesso, per persona e task: [{ user_id, task, at, type, reminders }],
// dal più vecchio. La ricerca è larga (l'ora prevista di un anticipo qui non conosce l'ora
// legale: due ore di margine), decide reminderAlerts.
const SLOT = "strftime('%Y-%m-%dT%H:%M', t.due_date || 'T' || COALESCE(t.due_time, '09:00'), '-' || r.offset_min || ' minutes')";
const dueRows = db.prepare(`SELECT r.* FROM reminders r JOIN tasks t ON t.id = r.task_id
  WHERE r.deleted = 0 AND t.deleted = 0 AND t.status != 'done' AND ${SHOWN} AND (r.snoozed_to <= @now
    OR (r.at <= @soon AND r.at IS NOT r.notified_at) OR (r.offset_min IS NOT NULL AND ${SLOT} <= @soon AND ${SLOT} IS NOT r.notified_at))`);
function dueReminders(now) {
  const groups = new Map();
  for (const r of dueRows.all({ now, soon: Model.stamp(now + 2 * 3600000) })) {
    const k = r.user_id + ' ' + r.task_id;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  return [...groups.values()].flatMap((list) => {
    const task = taskRow.get(list[0].task_id), { user_id } = list[0];
    return canAccessTask(user_id, task.id) ? Model.reminderAlerts(task, list, now).map((a) => ({ user_id, task, ...a })) : [];
  }).sort((a, b) => a.at - b.at);
}
// Non cambia updated_at né rev: è uno stato del server, e un telefono rimasto spento deve ancora avvisare.
const setFired = db.prepare('UPDATE reminders SET notified_at = ?, snoozed_to = ? WHERE id = ?');
const markReminded = db.transaction((alert) => { for (const r of alert.reminders) setFired.run(r.notified_at, r.snoozed_to, r.id); });
// «Posticipa» da una notifica: solo i promemoria che hanno suonato (ids; senza, da una
// notifica di prima, gli ultimi). Basta vedere il task. Se nessuno può più aspettare, perché
// il task si è spostato o la notifica era di un commento, ne nasce uno a quell'istante:
// posticipare l'anticipo gli farebbe saltare la volta nuova. È una sveglia se lo era uno di
// quelli, anche eliminati nel frattempo. Torna il motivo se non si salva.
function snoozeReminders(userId, taskId, ids, until) {
  const t = visibleTask(userId, taskId), slot = (r) => Model.reminderSlot(t, r) || '';
  const mine = myReminders.all(t.id, userId), asked = mine.filter((r) => ids?.includes(r.id));
  if (ids?.length && !asked.length) return {};
  const rang = mine.filter((r) => !r.deleted && (r.notified_at || '') === slot(r) && (!ids || ids.includes(r.id)));
  const last = rang.map(slot).sort().pop(), list = ids ? rang : rang.filter((r) => slot(r) === last);
  const rows = list.map((r) => ({ ...r, ...Model.reminderSnoozed(t, r, until), _base: r, updated_at: Math.max(Date.now(), r.updated_at + 1) }));
  if (!rows.length) {
    const { type, at } = Model.snoozedNew(asked, until);
    // La stessa richiesta ripetuta non ne aggiunge un altro.
    if (mine.some((r) => !r.deleted && r.type === type && r.at === at)) return null;
    rows.push({ id: crypto.randomUUID(), task_id: t.id, type, at });
  }
  const denied = [];
  applyChanges(userId, { reminders: rows }, [], [], 'notifica', null, null, denied);
  return denied[0] || null;
}

// Per le notifiche push dei promemoria degli eventi (push.js).
const userAlarms = (userId) => db.prepare('SELECT * FROM alarms WHERE user_id = ? AND deleted = 0').all(userId).map(stripUser);
// Un calendario nascosto non avvisa (ADR 0020).
const liveEventsWithReminders = () => db.prepare(`SELECT * FROM events WHERE deleted = 0 AND remind != 'none' AND ${SHOWN}
  AND NOT EXISTS (SELECT 1 FROM cal_links l WHERE l.user_id = events.user_id AND l.provider = events.calendar AND l.hidden = 1)`).all();

// ── Allegati ─────────────────────────────────────────────────
const ATTACH_DIR = path.join(path.dirname(DB_PATH), 'attachments');
fs.mkdirSync(ATTACH_DIR, { recursive: true });
const attachPath = (id) => path.join(ATTACH_DIR, id);
// Spazio per gli allegati di una persona (chi li carica). 0 = senza limite.
const quota = () => { const n = Number(process.env.ATTACHMENTS_QUOTA_MB || 5000); return (Number.isFinite(n) && n >= 0 ? n : 5000) * 1024 * 1024; };
const attachmentsSize = (userId) => db.prepare('SELECT COALESCE(SUM(size), 0) n FROM attachments WHERE user_id = ?').get(userId).n;
function checkQuota(userId, size) {
  const max = quota();
  if (max && attachmentsSize(userId) + size > max) throw Object.assign(new Error(`Spazio per gli allegati esaurito (${Math.round(max / 1048576)} MB a persona): elimina qualche allegato o chiedi all'amministratore. I file dei task eliminati contano ancora per 30 giorni`), { status: 413 });
}
function attachmentFilePresent(a) {
  const stat = fs.statSync(attachPath(a.id), { throwIfNoEntry: false });
  return !!stat?.isFile() && stat.size === a.size;
}

function writeAttachmentFile(id, data) {
  const file = attachPath(id);
  const tmp = attachPath(`.${id}.${crypto.randomUUID()}.tmp`);
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

// id e at: solo dal ripristino di una copia, che conserva quelli originali.
const addAttachment = db.transaction((userId, taskId, { name, mime, data, id = crypto.randomUUID(), at = Date.now() }) => {
  checkQuota(userId, data.length);
  const row = { id, user_id: userId, task_id: taskId, name: str(name, 200) || 'file', mime: str(mime, 120) || 'application/octet-stream', size: data.length, created_at: at };
  db.prepare('INSERT INTO attachments (id, user_id, task_id, name, mime, size, created_at) VALUES (@id, @user_id, @task_id, @name, @mime, @size, @created_at)').run(row);
  writeAttachmentFile(id, data);
  return stripUser(row);
});
const listAttachments = (taskId) => db.prepare('SELECT * FROM attachments WHERE task_id = ? ORDER BY created_at').all(taskId).map(stripUser);
const getAttachment = (id) => db.prepare('SELECT * FROM attachments WHERE id = ?').get(String(id)) || null;
function deleteAttachment(id) {
  db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
  fs.rmSync(attachPath(id), { force: true });
}
// Task eliminati da più di 30 giorni: via anche i loro allegati.
function purgeAttachments(now = Date.now()) {
  const old = db.prepare(`SELECT a.id FROM attachments a LEFT JOIN tasks t ON t.id = a.task_id
    WHERE t.id IS NULL OR (t.deleted = 1 AND t.updated_at < ?)`).all(now - 30 * 86400000);
  for (const a of old) deleteAttachment(a.id);
  return old.length;
}

// Preferenze dei progetti di una persona (valgono anche nei progetti
// condivisi, dove gli altri non le vedono): preferiti nell'ordine scelto,
// sottoprogetti chiusi nella barra, progetti madre che non mostrano i task dei
// sottoprogetti. Vince la più recente. views resta per le app che non conoscono
// ancora projects.view (#106): quelle nuove non la cambiano.
function cleanPrefs(p) {
  const ids = (a) => [...new Set((Array.isArray(a) ? a : []).filter(isId))].slice(0, 2000);
  const views = {};
  if (p && typeof p.views === 'object' && p.views) for (const [k, v] of Object.entries(p.views).slice(0, 2000)) if (isId(k) && Model.isProjectView(v)) views[k] = v;
  return { fav: ids(p?.fav), closed: ids(p?.closed), nosubs: ids(p?.nosubs), views, updated_at: intOrNull(p?.updated_at) || 0 };
}
function projectPrefs(userId) {
  return cleanPrefs(parseJson(db.prepare('SELECT project_prefs FROM users WHERE id = ?').get(userId)?.project_prefs));
}
function setProjectPrefs(userId, p) {
  const next = cleanPrefs(p), cur = projectPrefs(userId);
  if (next.updated_at < cur.updated_at) return cur;
  db.prepare('UPDATE users SET project_prefs = ? WHERE id = ?').run(JSON.stringify(next), userId);
  return next;
}

// Cestino: dopo 30 giorni il progetto, i sottoprogetti e i loro task ed
// eventi si cancellano davvero; i dispositivi lo ricevono col sync.
const TRASH_DAYS = 30;
function purgeTrash(now = Date.now()) {
  const old = db.prepare('SELECT id FROM projects WHERE deleted = 0 AND trashed_at IS NOT NULL AND trashed_at < ?').all(now - TRASH_DAYS * 86400000);
  const dead = new Set();
  let n = 0;
  db.transaction(() => {
    // Prima le madri: un sottoprogetto può uscire dal cestino, se è di un altro.
    const depth = new Map(old.map(({ id }) => [id, ancestors(id).length]));
    for (const { id } of old.sort((a, b) => depth.get(a.id) - depth.get(b.id))) {
      if (!db.prepare('SELECT 1 FROM projects WHERE id = ? AND deleted = 0 AND trashed_at IS NOT NULL').get(id)) continue;
      const family = takeFamily(id, now, nextRev());
      // Chi vedeva il progetto riceve anche le cancellazioni dei sottoprogetti
      // e dei loro task (non li vedrebbe più passare dal progetto).
      const who = audiencesOf([id]);
      for (const pid of family) {
        const r = nextRev();
        const owner = db.prepare('SELECT user_id FROM projects WHERE id = ?').get(pid)?.user_id;
        for (const u of who.get(pid) || []) {
          if (u !== owner) markGone(u, 'projects', pid, r);
          for (const t of ['tasks', 'events']) for (const x of db.prepare(`SELECT id FROM ${t} WHERE project_id = ? AND deleted = 0 AND user_id != ?`).all(pid, u)) markGone(u, t, x.id, r);
          for (const x of sectionsOf.all(pid)) markGone(u, 'sections', x.id, r);
        }
        for (const x of sectionsOf.all(pid)) n += delSec.run({ at: now, rev: r, id: x.id }).changes;
        for (const x of tasksOf.all(pid)) dead.add(x.id);
        n += db.prepare('UPDATE tasks SET deleted = 1, updated_at = ?, rev = ? WHERE project_id = ? AND deleted = 0').run(now, r, pid).changes;
        // Qui nessuno ha premuto niente: le riunioni e gli eventi nati in un calendario ci restano.
        db.prepare("DELETE FROM cal_map WHERE event_id IN (SELECT id FROM events WHERE project_id = ? AND deleted = 0 AND (attendees IS NOT NULL OR origin = 'remote'))").run(pid);
        n += db.prepare('UPDATE events SET deleted = 1, updated_at = ?, rev = ? WHERE project_id = ? AND deleted = 0').run(now, r, pid).changes;
        n += db.prepare('UPDATE projects SET deleted = 1, updated_at = ?, rev = ? WHERE id = ? AND deleted = 0').run(now, r, pid).changes;
      }
    }
    purgeDeps(dead);
  })();
  return n;
}

// Cancellazioni più vecchie di 180 giorni: i dispositivi le hanno ricevute da
// tempo. Uno rimasto spento più a lungo potrebbe rivedere quelle righe.
function purgeTombstones(now = Date.now()) {
  const old = now - 180 * 86400000;
  let n = 0;
  for (const t of ['tasks', 'projects', 'sections', 'events', 'alarms', 'filters', 'reminders']) n += db.prepare(`DELETE FROM ${t} WHERE deleted = 1 AND updated_at < ?`).run(old).changes;
  // La compressione resta dopo l'eliminazione (Annulla la ritrova): sparisce con la sezione.
  db.prepare('DELETE FROM section_collapsed WHERE section_id NOT IN (SELECT id FROM sections)').run();
  // I promemoria restano finché il task può tornare: spariscono con lui.
  db.prepare('DELETE FROM reminders WHERE task_id NOT IN (SELECT id FROM tasks)').run();
  // Come la compressione: l'ordine personale sparisce con il task.
  db.prepare('DELETE FROM task_order WHERE task_id NOT IN (SELECT id FROM tasks)').run();
  // E la scelta Automatico/Manuale dei sottotask di un task o di un progetto che non c'è più.
  db.prepare(`DELETE FROM view_sort WHERE (view_key LIKE 'task:%' AND substr(view_key, 6) NOT IN (SELECT id FROM tasks))
    OR (view_key LIKE 'project:%' AND substr(view_key, 9) NOT IN (SELECT id FROM projects))`).run();
  // Le condivisioni restano finché il progetto eliminato c'è (ADR 0005): poi, con lo
  // stesso id (una copia ripristinata), non deve tornare aperto a chi lo era.
  for (const t of ['project_members', 'project_teams', 'link_shares', 'webhooks']) n += db.prepare(`DELETE FROM ${t} WHERE project_id NOT IN (SELECT id FROM projects)`).run().changes;
  n += db.prepare('DELETE FROM gone WHERE rev < ?').run(old).changes;
  // Storico e commenti dei task cancellati da tempo, e storico più vecchio di 2 anni.
  n += db.prepare('DELETE FROM activity WHERE at < ? OR task_id NOT IN (SELECT id FROM tasks)').run(now - 730 * 86400000).changes;
  n += db.prepare('DELETE FROM comments WHERE task_id NOT IN (SELECT id FROM tasks)').run().changes;
  n += purgeActivity(now);
  db.pragma('optimize');
  return n;
}

// ── Web push ─────────────────────────────────────────────────
function savePushSub(userId, sub, label) {
  db.prepare(`INSERT INTO push_subs (user_id, endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`)
    .run(userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, str(label, 120) || null, Date.now());
  // Oltre il massimo escono le più vecchie.
  db.prepare('DELETE FROM push_subs WHERE user_id = ? AND endpoint NOT IN (SELECT endpoint FROM push_subs WHERE user_id = ? ORDER BY endpoint = ? DESC, created_at DESC LIMIT ?)').run(userId, userId, sub.endpoint, MAX_PUSH_SUBS);
}
const MAX_PUSH_SUBS = 20;
const pushSubsFor = (userId) => db.prepare('SELECT * FROM push_subs WHERE user_id = ?').all(userId);
const deletePushSub = (endpoint, userId = null) => userId == null
  ? db.prepare('DELETE FROM push_subs WHERE endpoint = ?').run(endpoint)
  : db.prepare('DELETE FROM push_subs WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);

module.exports = {
  raw: db, MINE_OR_SHARED, EMAIL_RE, isId, personOf, getSetting, setSetting, noteSeen,
  hashPassword, checkPassword, countUsers, getUser, getUserByUsername, getUserByOidc, linkOidc, listUsers, createUser, updateUser, setPassword, revokeAccess, accessRev, deviceAlive, apiKeyAlive, setUserActive, touchLogin,
  createDevice, deviceByToken, listDevices, deleteDevice,
  createCalendarToken, hasCalendarToken, deleteCalendarToken, userByCalendarToken,
  filtersFor, getFilter, writeFilter, cleanTask, cleanEvent, cleanAlarm, applyChanges, createSection, updateSection, archiveSection, unarchiveSection, deleteSection, enterSection, createTaskWithReminders, personalReminders, activityFor, liveEventsWithReminders, userAlarms, changesSince, liveProjects, liveSections, liveTask, liveBranch, liveWithDeps, liveLabels, liveTasks, visibleSections, isSectionCollapsed, currentRev, getTask, visibleTask, descendantsOf, inTx, canNestUnder, taskCycle, patchTask, dueReminders, markReminded, snoozeReminders,
  savePushSub, pushSubsFor, deletePushSub,
  canAccessTask, canEditTask, canAccessProject, canManageProject, projectRight, projectAudience, shareProject, unshareProject, shareProjectTeam, unshareProjectTeam,
  projectOwner, projectMembers, projectTeams, projectPeople,
  getTeam, listTeams, teamMembers, createTeam, updateTeam, deleteTeam, addTeamMember, removeTeamMember, setTeamAdmin, isTeamAdmin, isTeamMember,
  taskActivity, listComments, getComment, addComment, mentioned, editComment, deleteComment, taskFollowers,
  projectPrefs, setProjectPrefs, purgeTrash, repairOrphans, repairMissing, repairLeft, repairAssigned, visibleTaskCount, notifyPrefs, setNotifyPrefs, requestEmail, confirmEmail, clearEmail, mailFor, createApiKey, apiKeyByToken, listApiKeys, deleteApiKey, WEBHOOK_EVENTS, listWebhooks, createWebhook, deleteWebhook, setWebhookActive, getWebhook, webhooksFor, webhookResult, onChange,
  cleanAssigneesNames: (v) => cleanAssignees(v).map(personOf).filter(Boolean).map((p) => ({ id: p.id, name: p.name })),
  listTemplates, saveTemplate, deleteTemplate, digestUsers, markDigest, calendarRows, calendarsOf, calEventsAfter, eventHidden, canSeeEvent, calShared,
  listLinks, createLink, deleteLink, linkByToken, linkPasswordOk, linkView, linkWrite,
  deleteUser, createInvite, inviteByToken, listInvites, revokeInvite, acceptInvite, addAttachment, listAttachments, getAttachment, deleteAttachment, purgeAttachments, purgeTombstones, attachPath, attachmentFilePresent, writeAttachmentFile,
};
