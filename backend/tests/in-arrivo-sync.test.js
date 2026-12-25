// In arrivo 2/4 (E1, #81; spec #120; ticket #122): sync fra versioni, API v1,
// mail, webhook e condivisione. Le regole di base sono in in-arrivo.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-ia-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const mail = require('../mail');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// Client con il token di un dispositivo (nessun login) o con una chiave API.
function withToken(token) {
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
const asUser = (name) => withToken(db.createDevice(db.getUserByUsername(name).id, 'test'));
const asApi = (name) => withToken(db.createApiKey(db.getUserByUsername(name).id, { name: 'k', scope: 'write' }));
const inboxId = (name) => db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(db.getUserByUsername(name).id).id;
const now = Date.now();
let anna, bruno, A, B, KA, KB;

test('preparazione: due utenti', async () => {
  db.createUser({ username: 'anna', password: 'password-lunga', isAdmin: 1 });
  db.createUser({ username: 'bruno', password: 'password-lunga' });
  anna = db.getUserByUsername('anna').id; bruno = db.getUserByUsername('bruno').id;
  A = asUser('anna'); B = asUser('bruno'); KA = asApi('anna'); KB = asApi('bruno');
});

test('sync, app vecchia: project_id vuoto vale «In arrivo di chi invia»', async () => {
  // input: task con project_id null (e uno senza il campo) da Anna e da Bruno
  const r = await A('/api/sync', { body: { since: 0, tasks: [{ id: 'ia-task-1', title: 'vuoto', project_id: null, updated_at: now }, { id: 'ia-task-2', title: 'assente', updated_at: now }] } });
  const t = (id) => r.json.tasks.find((x) => x.id === id);
  assert.equal(t('ia-task-1').project_id, inboxId('anna'));
  assert.equal(t('ia-task-2').project_id, inboxId('anna'));
  const b = await B('/api/sync', { body: { since: 0, tasks: [{ id: 'ia-task-3', title: 'di Bruno', project_id: '', updated_at: now }] } });
  assert.equal(b.json.tasks.find((x) => x.id === 'ia-task-3').project_id, inboxId('bruno'));
  assert.ok(!b.json.tasks.some((x) => x.id === 'ia-task-1'));   // l'In arrivo di Anna resta di Anna
});

test('sync: il server rimanda sempre In arrivo come progetto, con inbox_project', async () => {
  const s = (await A('/api/sync', { body: { since: 0 } })).json;
  const p = s.projects.filter((x) => x.inbox_project);
  assert.equal(p.length, 1);
  assert.deepEqual([p[0].id, p[0].name, p[0].color], [inboxId('anna'), 'In arrivo', '#808080']);
});

test('sync, app vecchia: rinomina ed eliminazione di In arrivo non si applicano e torna la versione del server', async () => {
  const id = inboxId('anna');
  let s = (await A('/api/sync', { body: { since: 0 } })).json;
  // input: rinomina con updated_at nuovo, senza _base (app vecchia senza unione)
  let r = await A('/api/sync', { body: { since: s.rev, projects: [{ id, name: 'Altro', color: '#808080', updated_at: Date.now() + 1000 }] } });
  assert.equal(r.json.projects.find((x) => x.id === id).name, 'In arrivo');
  // eliminazione, con _base come l'app nuova a tre vie
  s = (await A('/api/sync', { body: { since: 0 } })).json;
  const cur = s.projects.find((x) => x.id === id);
  r = await A('/api/sync', { body: { since: s.rev, projects: [{ ...cur, deleted: 1, updated_at: Date.now() + 2000, _base: cur }] } });
  const back = r.json.projects.find((x) => x.id === id);
  assert.equal(back.deleted, 0);
  assert.equal(back.name, 'In arrivo');
  // madre: non si mette dentro un altro progetto
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'ia-proj-1', name: 'Altro progetto', updated_at: now }] } });
  r = await A('/api/sync', { body: { since: 0, projects: [{ ...back, parent_id: 'ia-proj-1', updated_at: Date.now() + 3000 }] } });
  assert.equal(r.json.projects.find((x) => x.id === id).parent_id, null);
});

test('sync: un task in un progetto resta lì, spostato con project_id vuoto va in In arrivo', async () => {
  await A('/api/sync', { body: { since: 0, tasks: [{ id: 'ia-task-4', title: 'in progetto', project_id: 'ia-proj-1', updated_at: now + 10 }] } });
  let s = (await A('/api/sync', { body: { since: 0 } })).json;
  assert.equal(s.tasks.find((x) => x.id === 'ia-task-4').project_id, 'ia-proj-1');
  const cur = s.tasks.find((x) => x.id === 'ia-task-4');
  s = (await A('/api/sync', { body: { since: 0, tasks: [{ ...cur, project_id: null, updated_at: Date.now() + 5000, _base: cur }] } })).json;
  assert.equal(s.tasks.find((x) => x.id === 'ia-task-4').project_id, inboxId('anna'));
});

test('sync: nuovo task in un progetto dove non si scrive finisce in In arrivo, non senza progetto', async () => {
  const r = await B('/api/sync', { body: { since: 0, tasks: [{ id: 'ia-task-5', title: 'altrui', project_id: 'ia-proj-1', updated_at: now + 20 }] } });
  assert.equal(r.json.tasks.find((x) => x.id === 'ia-task-5').project_id, inboxId('bruno'));
});

test('API v1: GET progetti ha inbox_project solo su In arrivo', async () => {
  const r = await KA('/api/v1/projects');
  assert.equal(r.status, 200);
  const inbox = r.json.projects.filter((p) => p.inbox_project);
  assert.deepEqual(inbox.map((p) => [p.id, p.name]), [[inboxId('anna'), 'In arrivo']]);
  assert.equal(r.json.projects.find((p) => p.id === 'ia-proj-1').inbox_project, false);
});

test('API v1: task senza project_id o con null va in In arrivo e la risposta riporta l\'id', async () => {
  let r = await KA('/api/v1/tasks', { body: { title: 'senza campo' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.task.project_id, inboxId('anna'));
  r = await KA('/api/v1/tasks', { body: { title: 'con null', project_id: null } });
  assert.equal(r.json.task.project_id, inboxId('anna'));
  r = await KA('/api/v1/tasks', { body: { title: 'in progetto', project_id: 'ia-proj-1' } });
  assert.equal(r.json.task.project_id, 'ia-proj-1');
  // «text» senza # → In arrivo; con #In arrivo → In arrivo; con #progetto → quel progetto
  r = await KA('/api/v1/tasks', { body: { text: 'chiama Mario' } });
  assert.equal(r.json.task.project_id, inboxId('anna'));
  assert.equal(r.json.task.title, 'chiama Mario');
  r = await KA('/api/v1/tasks', { body: { text: 'chiama Luca #Altro progetto' } });
  assert.equal(r.json.task.project_id, 'ia-proj-1');
  // «#In arrivo» con lo spazio, #In_arrivo e #inarrivo: alias esplicito di In arrivo
  for (const tag of ['#In arrivo', '#in arrivo', '#In_arrivo', '#inarrivo']) {
    r = await KA('/api/v1/tasks', { body: { text: `chiama Anna ${tag}` } });
    assert.equal(r.json.task.project_id, inboxId('anna'), tag);
    assert.equal(r.json.task.title, 'Chiama Anna', tag);
  }
  r = await KA('/api/v1/tasks', { body: { text: 'chiama Anna #Altro progetto #In arrivo' } });
  assert.equal(r.json.task.project_id, 'ia-proj-1');
  // altro utente: il suo In arrivo
  r = await KB('/api/v1/tasks', { body: { title: 'di Bruno' } });
  assert.equal(r.json.task.project_id, inboxId('bruno'));
});

test('API v1: PATCH con project_id null o vuoto sposta in In arrivo', async () => {
  const id = (await KA('/api/v1/tasks', { body: { title: 'da spostare', project_id: 'ia-proj-1' } })).json.task.id;
  let r = await KA(`/api/v1/tasks/${id}`, { method: 'PATCH', body: { project_id: null } });
  assert.equal(r.status, 200);
  assert.equal(r.json.task.project_id, inboxId('anna'));
  await KA(`/api/v1/tasks/${id}`, { method: 'PATCH', body: { project_id: 'ia-proj-1' } });
  r = await KA(`/api/v1/tasks/${id}`, { method: 'PATCH', body: { project_id: '' } });
  assert.equal(r.json.task.project_id, inboxId('anna'));
});

test('condivisione di In arrivo: 400 e non 500 su membri, team e link', async () => {
  const id = inboxId('anna');
  const admin = withToken(db.createDevice(anna, 'web'));
  assert.equal((await admin(`/api/projects/${id}/members`, { body: { username: 'bruno', role: 'read' } })).status, 400);
  const team = (await admin('/api/teams', { body: { name: 'Officina' } })).json;
  const tid = team.id || team.team?.id || team.teams?.[0]?.id;
  assert.ok(tid);
  assert.equal((await admin(`/api/projects/${id}/teams`, { body: { teamId: tid, role: 'read' } })).status, 400);
  assert.equal((await admin(`/api/projects/${id}/links`, { body: { role: 'read' } })).status, 400);
  assert.equal(db.projectMembers(id).length, 0);
});

test('webhook su In arrivo: ammessi', async () => {
  const id = inboxId('anna');
  const r = await A(`/api/projects/${id}/webhooks`, { body: { url: 'https://example.com/hook', events: ['task.created'] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.webhooks.length, 1);
  // un task creato in In arrivo fa partire l'evento per quel progetto
  const seen = [];
  const off = db.onChange((e) => seen.push(e));
  await KA('/api/v1/tasks', { body: { title: 'con webhook' } });
  assert.ok(seen.some((e) => e.event === 'task.created' && e.project_id === id));
  if (typeof off === 'function') off();
});

test('Eventi: restano senza progetto', async () => {
  const r = await A('/api/sync', { body: { since: 0, events: [{ id: 'ia-event-1', title: 'Dentista', start_date: '2026-12-20', updated_at: now }] } });
  assert.equal(r.json.events.find((e) => e.id === 'ia-event-1').project_id ?? null, null);
});

test('mail: oggetto senza # va in In arrivo, con #progetto nel progetto', async () => {
  mail.addSender(anna, 'anna@example.com');
  const m = (subject) => ({ from: { value: [{ address: 'anna@example.com' }] }, subject, text: 'corpo', attachments: [] });
  let r = mail.taskFromMail(m('chiama il fornitore'));
  assert.equal(r.task.project_id, inboxId('anna'));
  r = mail.taskFromMail(m('ordina viti #Altro progetto'));
  assert.equal(r.task.project_id, 'ia-proj-1');
  r = mail.taskFromMail(m('chiama il fornitore #In arrivo'));
  assert.equal(r.task.project_id, inboxId('anna'));
  assert.equal(r.task.title, 'Chiama il fornitore');
});

test('migrazione 5: riportare user_version a 4 e riavviare non duplica e non cambia nulla', () => {
  const file = path.join(dir, 'idem.db');
  const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  boot();
  const raw = new Database(file);
  const u = raw.prepare("INSERT INTO users (username, password_hash, created_at) VALUES ('zoe', 'x', 0)").run().lastInsertRowid;
  raw.prepare("INSERT INTO tasks (id, user_id, title, created_at, updated_at, rev) VALUES ('z1', ?, 'x', 1, 1, 1)").run(u);
  raw.pragma('user_version = 4');
  raw.close();
  const snap = () => { const d = new Database(file, { readonly: true }); const o = { p: d.prepare('SELECT id, user_id, name, rev FROM projects WHERE inbox_project = 1').all(), t: d.prepare('SELECT project_id, rev FROM tasks').all(), v: d.pragma('user_version', { simple: true }) }; d.close(); return o; };
  boot();
  const a = snap();
  assert.equal(a.p.length, 1);
  assert.equal(a.t[0].project_id, a.p[0].id);
  // di nuovo indietro: la voce riparte sullo stesso DB e non cambia niente
  const r2 = new Database(file); r2.pragma('user_version = 4'); r2.close();
  boot();
  assert.deepEqual(snap(), a);
});
