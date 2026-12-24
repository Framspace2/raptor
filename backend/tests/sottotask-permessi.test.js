// Sottotask e permessi dei progetti condivisi (A2 §6 «permessi invariati»,
// #68; A3, #105): un padre in sola lettura non accoglie task, gli alberi non
// spostano task di altri dove il proprietario non vede, le cascate di «fatto»
// arrivano anche ai discendenti di altri utenti che si possono modificare.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');

let server, base, tok, gino, ugo;
let cookie = '';
async function call(p, { method, body, key = false } = {}) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${tok}` } : cookie ? { Cookie: cookie } : {}) };
  const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined, redirect: 'manual' });
  const sc = res.headers.get('set-cookie');
  if (sc && !key) cookie = sc.split(';')[0];
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const v1 = (p, o = {}) => call('/api/v1' + p, { ...o, key: true });
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await call('/api/setup', { body: { username: 'gino', password: 'password-lunga' } })).status, 200);
  tok = (await call('/api/keys', { body: { name: 'Script', scope: 'write' } })).json.token;
  gino = db.getUserByUsername('gino');
  ugo = db.createUser({ username: 'ugo', password: 'password-lunga' });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const row = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
let clock = Date.now();
const at = () => ++clock;
const project = (user, name) => { const id = M.uuid(); db.applyChanges(user.id, { projects: [{ id, name, updated_at: at() }] }); return id; };
const task = (user, f) => { const id = M.uuid(); db.applyChanges(user.id, { tasks: [{ id, title: id, updated_at: at(), ...f }] }); return id; };
// Progetto di ugo condiviso con gino con il diritto dato.
const sharedByUgo = (role) => { const p = project(ugo, 'Di Ugo'); db.shareProject(ugo.id, p, gino.id, role); return p; };

test('A2 §6: il sync non mette un task sotto un padre in sola lettura, né nuovo né spostato', () => {
  const PU = sharedByUgo('read'), PG = project(gino, 'Mio');
  const R = task(ugo, { project_id: PU });
  const X = task(gino, { project_id: PG, parent_id: R });
  assert.deepEqual([row(X).project_id, row(X).parent_id], [PG, null]);
  const A = task(gino, { project_id: PG }), Y = task(gino, { project_id: PG, parent_id: A });
  db.applyChanges(gino.id, { tasks: [{ ...row(Y), parent_id: R, updated_at: at() }] });
  assert.deepEqual([row(Y).project_id, row(Y).parent_id], [PG, A]);
  assert.equal(db.changesSince(ugo.id, 0).tasks.some((t) => t.id === X || t.id === Y), false);
});

test('A2 §6: API v1 risponde 403 a un padre in sola lettura, in POST e in PATCH', async () => {
  const PU = sharedByUgo('read');
  const R = task(ugo, { project_id: PU });
  let r = await v1('/tasks', { body: { title: 'Iniettato', parent_id: R } });
  assert.equal(r.status, 403);
  const x = (await v1('/tasks', { body: { title: 'Mio' } })).json.task.id;
  const progettoIniziale = row(x).project_id;
  r = await v1(`/tasks/${x}`, { method: 'PATCH', body: { parent_id: R } });
  assert.equal(r.status, 403);
  assert.deepEqual([row(x).parent_id, row(x).project_id], [null, progettoIniziale]);
  // Con il diritto di scrittura si può.
  const PW = sharedByUgo('write'), W = task(ugo, { project_id: PW });
  r = await v1(`/tasks/${x}`, { method: 'PATCH', body: { parent_id: W } });
  assert.equal(r.status, 200);
  assert.deepEqual([row(x).parent_id, row(x).project_id], [W, PW]);
});

test('A2 §6: lo store non mette un task sotto un padre di un progetto in sola lettura', () => {
  const mem = new Map([['raptor.data.v1', JSON.stringify({
    tasks: { 'task-letto-1': { id: 'task-letto-1', title: 'R', project_id: 'prog-letto-1', status: 'todo', updated_at: 1, deleted: 0 } },
    projects: { 'prog-letto-1': { id: 'prog-letto-1', name: 'Casa', role: 'read', position: 1, updated_at: 1, deleted: 0 } },
    mu: 1,
  })]]);
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8'),
    { window, localStorage, navigator: { onLine: true }, document: {}, console, queueMicrotask, setTimeout, clearTimeout, crypto });
  const S = window.RaptorStore;
  let negati = 0;
  S.onDenied(() => negati++);
  const nuovo = S.saveTask({ title: 'Nuovo', parent_id: 'task-letto-1' });
  assert.deepEqual([nuovo.parent_id, nuovo.project_id], [null, null]);
  const mio = S.saveTask({ title: 'Mio' });
  const dopo = S.saveTask({ id: mio.id, parent_id: 'task-letto-1' });
  assert.deepEqual([dopo.parent_id, dopo.project_id], [null, null]);
  assert.equal(negati, 2);
});

test('A2 §6: radice spostata in un progetto privato: il sottotask di un altro utente resta radice dov\'era', () => {
  const PS = sharedByUgo('write'), PG = project(gino, 'Privato di gino');
  const R = task(gino, { project_id: PS });
  const A = task(ugo, { project_id: PS, parent_id: R });
  const B = task(gino, { project_id: PS, parent_id: A });
  db.applyChanges(gino.id, { tasks: [{ ...row(R), project_id: PG, updated_at: at() }] });
  assert.equal(row(R).project_id, PG);
  assert.deepEqual([row(A).project_id, row(A).parent_id], [PS, null]);
  // Il ramo sotto A resta con A.
  assert.deepEqual([row(B).project_id, row(B).parent_id], [PS, A]);
  assert.ok(db.changesSince(ugo.id, 0).tasks.some((t) => t.id === A && !t.deleted));
});

test('A2 §2 e §6: «fatto» dalla notifica chiude anche i discendenti di altri utenti in un progetto condiviso', async () => {
  const P = sharedByUgo('write');
  const R = task(gino, { project_id: P });
  const B = task(ugo, { project_id: P, parent_id: R });
  const C = task(gino, { project_id: P, parent_id: B });
  assert.deepEqual(db.descendantsOf(gino.id, R).map((t) => t.id), [B, C]);
  const r = await call(`/api/tasks/${R}/done`, { method: 'POST' });
  assert.equal(r.status, 200);
  assert.deepEqual([R, B, C].map((id) => row(id).status), ['done', 'done', 'done']);
});

test('A2 §2: PATCH /api/v1 con status done chiude tutti i discendenti, anche su un ricorrente', async () => {
  const ids = {};
  let prev = null;
  for (const n of ['R', 'A', 'B']) { ids[n] = (await v1('/tasks', { body: { title: n, parent_id: prev } })).json.task.id; prev = ids[n]; }
  let r = await v1(`/tasks/${ids.A}`, { method: 'PATCH', body: { status: 'done' } });
  assert.equal(r.status, 200);
  assert.deepEqual([ids.R, ids.A, ids.B].map((id) => row(id).status), ['todo', 'done', 'done']);
  assert.ok(row(ids.B).completed_at);
  assert.ok(row(ids.A).completed_at);
  r = await v1(`/tasks/${ids.A}`, { method: 'PATCH', body: { status: 'todo' } });
  assert.equal(row(ids.A).completed_at, null);
  const Q = (await v1('/tasks', { body: { title: 'Q', repeat: 'FREQ=DAILY', due_date: M.today() } })).json.task.id;
  const K = (await v1('/tasks', { body: { title: 'K', parent_id: Q } })).json.task.id;
  r = await v1(`/tasks/${Q}`, { method: 'PATCH', body: { status: 'done' } });
  assert.equal(r.status, 200);
  assert.deepEqual([Q, K].map((id) => row(id).status), ['done', 'done']);
});

test('API v1: padre non visibile (inesistente o privato di un altro) → 404 «Padre non trovato», in POST e in PATCH', async () => {
  const P = project(ugo, 'Privato di ugo'), H = task(ugo, { project_id: P });
  for (const pid of [H, M.uuid()]) {
    const r = await v1('/tasks', { body: { title: 'X', parent_id: pid } });
    assert.deepEqual([r.status, r.json.error], [404, 'Padre non trovato']);
  }
  const x = (await v1('/tasks', { body: { title: 'Mio' } })).json.task.id;
  const r = await v1(`/tasks/${x}`, { method: 'PATCH', body: { parent_id: H } });
  assert.deepEqual([r.status, r.json.error], [404, 'Padre non trovato']);
  assert.equal(row(x).parent_id, null);
});

test('A3: «Fatti» del progetto comprende i sottotask completati, i più recenti prima', () => {
  const l = [
    { id: 'R', status: 'done', completed_at: 10 },
    { id: 'S', parent_id: 'R', status: 'done', completed_at: 30 },
    { id: 'T', parent_id: 'R', status: 'todo' },
    { id: 'U', status: 'done', completed_at: 20 },
  ];
  assert.deepEqual(M.doneList(l).map((t) => t.id), ['S', 'U', 'R']);
  assert.deepEqual(M.doneList(l, 2).map((t) => t.id), ['S', 'U']);
});

test('A3: «Sposta sotto un task…» non offre i task fatti né i loro figli', () => {
  const l = [
    { id: 'F', status: 'done', project_id: 'Casa', position: 10 },
    { id: 'G', parent_id: 'F', status: 'done', project_id: 'Casa', position: 20 },
    { id: 'X', status: 'todo', project_id: 'Casa', position: 30 },
  ];
  assert.deepEqual(M.nestTargets('X', l).map((n) => `${n.lvl}:${n.t.id}`), []);
});
