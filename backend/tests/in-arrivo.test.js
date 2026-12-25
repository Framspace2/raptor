// In arrivo come progetto vero (E1, #81; spec #120; ticket #121): migrazione 5
// dei dati salvati, creazione per i nuovi utenti e regole sul server.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
const file = path.join(dir, 'migra.db');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// Avvia db.js in un processo a parte (le migrazioni partono al require).
const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file, SESSION_SECRET: 'x'.repeat(32) }, encoding: 'utf8' });

test('migrazione 5: tabella prima/dopo di E1 e idempotenza', () => {
  boot();
  const raw = new Database(file);
  const user = (n) => raw.prepare("INSERT INTO users (username, password_hash, created_at) VALUES (?, 'x', 0)").run(n).lastInsertRowid;
  const anna = user('anna'), bruno = user('bruno');
  const task = raw.prepare('INSERT INTO tasks (id, user_id, project_id, title, deleted, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, 1, 1, 1)');
  raw.prepare("INSERT INTO projects (id, user_id, name, updated_at, rev) VALUES ('inbox-vero', ?, 'Inbox', 1, 1)").run(anna);
  task.run('t-anna', anna, null, 'senza progetto', 0);
  task.run('t-del', anna, null, 'eliminato', 1);
  task.run('t-bruno', bruno, null, 'di Bruno', 0);
  task.run('t-proj', anna, 'inbox-vero', 'in Inbox ordinario', 0);
  raw.prepare("INSERT INTO events (id, user_id, title, start_date, created_at, updated_at, rev) VALUES ('ev', ?, 'Evento', '2026-01-01', 1, 1, 1)").run(anna);
  raw.pragma('user_version = 4');
  raw.close();
  boot();
  const read = () => {
    const db = new Database(file, { readonly: true });
    const out = { tasks: db.prepare('SELECT * FROM tasks').all(), inbox: db.prepare('SELECT * FROM projects WHERE inbox_project = 1').all(), event: db.prepare("SELECT * FROM events WHERE id = 'ev'").get(), version: db.pragma('user_version', { simple: true }) };
    db.close();
    return out;
  };
  const a = read();
  const get = (id) => a.tasks.find((t) => t.id === id);
  const inboxOf = (uid) => a.inbox.find((p) => p.user_id === uid);
  assert.ok(a.version >= 5);
  assert.equal(a.inbox.length, 2);                      // uno per utente
  assert.deepEqual([inboxOf(anna).name, inboxOf(anna).color], ['In arrivo', '#808080']);
  assert.notEqual(inboxOf(anna).id, inboxOf(bruno).id);
  assert.equal(get('t-anna').project_id, inboxOf(anna).id);
  assert.equal(get('t-del').project_id, inboxOf(anna).id);   // anche eliminato
  assert.equal(get('t-bruno').project_id, inboxOf(bruno).id);
  assert.ok(get('t-anna').rev > 1 && get('t-anna').updated_at > 1);   // torna ai dispositivi
  assert.equal(get('t-proj').project_id, 'inbox-vero');      // «Inbox» ordinario invariato
  assert.equal(get('t-proj').rev, 1);
  assert.equal(a.event.project_id, null);                   // gli Eventi restano senza progetto
  // Un secondo avvio non cambia niente.
  boot();
  assert.deepEqual(read(), a);
});

// ── Creazione e regole sul server ────────────────────────────
process.env.DB_PATH = path.join(dir, 'regole.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
const db = require('../db');
const M = require('../public/js/model.js');

const ana = db.createUser({ username: 'ana', password: 'password-lunga' });
const ugo = db.createUser({ username: 'ugo', password: 'password-lunga' });
const inboxOf = (u) => db.raw.prepare('SELECT * FROM projects WHERE user_id = ? AND inbox_project = 1').all(u.id);
const row = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
const prj = (id) => db.raw.prepare('SELECT * FROM projects WHERE id = ?').get(id);
let clock = Date.now();
const at = () => ++clock;
const project = (user, name) => { const id = M.uuid(); db.applyChanges(user.id, { projects: [{ id, name, updated_at: at() }] }); return id; };
const task = (user, f) => { const id = M.uuid(); db.applyChanges(user.id, { tasks: [{ id, title: id, updated_at: at(), ...f }] }); return id; };

test('i nuovi utenti ricevono un In arrivo grigio, uno solo', () => {
  for (const u of [ana, ugo]) {
    const p = inboxOf(u);
    assert.equal(p.length, 1);
    assert.deepEqual([p[0].name, p[0].color, p[0].parent_id], ['In arrivo', '#808080', null]);
  }
  assert.throws(() => db.raw.prepare("INSERT INTO projects (id, user_id, name, updated_at, inbox_project) VALUES ('doppio-xx', ?, 'x', 1, 1)").run(ana.id));
});

test('regole del modello: riconoscere In arrivo e cosa non ammette', () => {
  const inbox = inboxOf(ana)[0];
  assert.equal(M.isInbox(inbox), true);
  assert.equal(M.isInbox({ inbox_project: 0, name: 'Inbox' }), false);
  for (const a of ['rename', 'delete', 'archive', 'share', 'parent', 'assign']) assert.equal(M.projectAllows(inbox, a), false);
  assert.deepEqual([M.INBOX_NAME, M.INBOX_COLOR], [inbox.name, inbox.color]);
  assert.equal(M.projectAllows(inbox, 'sections'), true);
  assert.equal(M.projectAllows({ inbox_project: 0 }, 'rename'), true);
});

test('il sync non rinomina, elimina né mette sotto una madre In arrivo', () => {
  const inbox = inboxOf(ana)[0], P = project(ana, 'Altro');
  db.applyChanges(ana.id, { projects: [{ ...inbox, name: 'Altro nome', deleted: 1, parent_id: P, updated_at: at() }] });
  assert.deepEqual([prj(inbox.id).name, prj(inbox.id).deleted, prj(inbox.id).parent_id], ['In arrivo', 0, null]);
  const figlio = project(ana, 'Figlio');
  db.applyChanges(ana.id, { projects: [{ id: figlio, name: 'Figlio', parent_id: inbox.id, updated_at: at() }] });
  assert.equal(prj(figlio).parent_id, null);
});

test('In arrivo non si condivide (persone, team, link)', () => {
  const inbox = inboxOf(ana)[0].id;
  assert.throws(() => db.shareProject(ana.id, inbox, ugo.id, 'read'), /non si condivide/);
  assert.throws(() => db.createLink(ana.id, inbox), /non si condivide/);
  const team = db.createTeam(ana.id, { name: 'T' });
  assert.throws(() => db.shareProjectTeam(ana.id, inbox, team.id, 'read'), /non si condivide/);
});

test('niente assegnati in In arrivo', () => {
  const inbox = inboxOf(ana)[0].id;
  const t = task(ana, { project_id: inbox, assignees: [ana.id] });
  assert.equal(row(t).assignees, null);
});

test('spostare in In arrivo un task di progetto condiviso: nell\'In arrivo di chi sposta, sottotask dietro, assegnati tolti', () => {
  const P = project(ugo, 'Condiviso');
  db.shareProject(ugo.id, P, ana.id, 'write');
  const R = task(ugo, { project_id: P, assignees: [ana.id] }), K = task(ugo, { project_id: P, parent_id: R, assignees: [ugo.id] });
  assert.ok(row(R).assignees);
  const mio = inboxOf(ana)[0].id;
  db.applyChanges(ana.id, { tasks: [{ ...row(R), project_id: mio, updated_at: at() }] });
  for (const id of [R, K]) assert.deepEqual([row(id).project_id, row(id).user_id, row(id).assignees], [mio, ana.id, null]);
  // Ugo non li vede più: gli arrivano solo come eliminati.
  const gone = db.changesSince(ugo.id, 0).tasks.filter((t) => t.id === R || t.id === K);
  assert.ok(gone.length && gone.every((t) => t.deleted));
  // Il proprio task, spostato nel proprio In arrivo, resta suo.
  const S = task(ana, { project_id: project(ana, 'Mio') });
  db.applyChanges(ana.id, { tasks: [{ ...row(S), project_id: mio, updated_at: at() }] });
  assert.deepEqual([row(S).project_id, row(S).user_id], [mio, ana.id]);
});

test('un Evento senza progetto resta senza progetto', () => {
  const id = M.uuid();
  db.applyChanges(ana.id, { events: [{ id, title: 'E', start_date: '2026-01-01', updated_at: at() }] });
  assert.equal(db.raw.prepare('SELECT project_id FROM events WHERE id = ?').get(id).project_id, null);
});

// Gli statement di db.prepare sono condivisi (stesso SQL, stesso oggetto): non si usano
// pluck/raw/expand/safeIntegers/bind, quindi un ALTER TABLE non li rende vecchi.
test('lo stesso SQL preparato prima e dopo un ALTER TABLE funziona e vede la colonna nuova', () => {
  db.raw.exec('CREATE TABLE prova_alter (id INTEGER PRIMARY KEY, a TEXT)');
  db.raw.prepare('INSERT INTO prova_alter (id, a) VALUES (?, ?)').run(1, 'x');
  const sql = 'SELECT * FROM prova_alter WHERE id = ?';
  const prima = db.raw.prepare(sql);
  assert.deepEqual(prima.get(1), { id: 1, a: 'x' });
  db.raw.exec("ALTER TABLE prova_alter ADD COLUMN b TEXT NOT NULL DEFAULT 'nuovo'");
  const dopo = db.raw.prepare(sql);
  assert.equal(dopo, prima);                                   // lo statement è condiviso
  assert.deepEqual(dopo.get(1), { id: 1, a: 'x', b: 'nuovo' });
  db.raw.prepare('INSERT INTO prova_alter (id, a, b) VALUES (?, ?, ?)').run(2, 'y', 'z');
  assert.deepEqual(db.raw.prepare(sql).get(2), { id: 2, a: 'y', b: 'z' });
});
