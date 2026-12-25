// Sottotask a 4 livelli sul server (A2, #68): API v1, merge del sync e
// azione «fatto» delle notifiche. Gli alberi nascono dall'API v1 e dal sync.
const { test, before, after, mock } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');

let server, base, tok;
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
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const row = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
let clock = Date.now();
const at = () => ++clock;
const sync = (body) => call('/api/sync', { body: { since: 0, ...body } });
const project = async (name) => { const id = M.uuid(); await sync({ projects: [{ id, name, updated_at: at() }] }); return id; };
// R → L1 → L2 → L3 → L4 creato dall'API v1, ogni task sotto il precedente.
async function chainV1(names, extra = {}) {
  const out = {};
  let prev = null;
  for (const n of names) {
    const r = await v1('/tasks', { body: { title: n, parent_id: prev, ...extra } });
    assert.equal(r.status, 201, n);
    out[n] = r.json.task.id; prev = out[n];
  }
  return out;
}

test('A2 §1: API v1 rifiuta con 400 il quinto livello e i rami che lo supererebbero', async () => {
  const c = await chainV1(['R', 'L1', 'L2', 'L3', 'L4']);
  assert.equal(row(c.L4).parent_id, c.L3);
  const x = (await v1('/tasks', { body: { title: 'X' } })).json.task.id;
  let r = await v1(`/tasks/${x}`, { method: 'PATCH', body: { parent_id: c.L4 } });
  assert.equal(r.status, 400);
  assert.equal(row(x).parent_id, null);   // X resta dov'era
  r = await v1('/tasks', { body: { title: 'Troppo', parent_id: c.L4 } });
  assert.equal(r.status, 400);
  // Extra → SubFiglio sotto L3: SubFiglio finirebbe a L5.
  const e = await chainV1(['Extra', 'SubFiglio']);
  r = await v1(`/tasks/${e.Extra}`, { method: 'PATCH', body: { parent_id: c.L3 } });
  assert.equal(r.status, 400);
  assert.equal(row(e.Extra).parent_id, null);
  r = await v1(`/tasks/${e.Extra}`, { method: 'PATCH', body: { parent_id: c.L2 } });
  assert.equal(r.status, 200);
});

test('A2 §1: il sync appiattisce a L4 un sottoalbero spostato sotto L3, senza errori', async () => {
  const c = await chainV1(['R', 'L1', 'L2', 'L3']);
  const e = await chainV1(['Extra', 'SubFiglio']);
  const r = await sync({ tasks: [{ ...row(e.Extra), parent_id: c.L3, updated_at: row(e.Extra).updated_at + 1 }] });
  assert.equal(r.status, 200);
  assert.equal(row(e.Extra).parent_id, c.L3);
  assert.equal(row(e.SubFiglio).parent_id, c.L3);
  // Il client riceve la riga corretta.
  assert.equal(r.json.tasks.find((t) => t.id === e.SubFiglio).parent_id, c.L3);
});

test('A2 §2 e §6: POST /api/v1/tasks/:id/done chiude tutti i discendenti, R resta aperto', async () => {
  const c = await chainV1(['R', 'A', 'B']);
  const ci = (await v1('/tasks', { body: { title: 'C', parent_id: c.B, repeat: 'FREQ=DAILY', due_date: '2026-12-15' } })).json.task.id;
  const r = await v1(`/tasks/${c.A}/done`, { body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual([c.A, c.B, ci].map((id) => row(id).status), ['done', 'done', 'done']);
  assert.equal(row(ci).due_date, '2026-12-15');   // chiuso senza avanzare
  assert.equal(row(c.R).status, 'todo');
});

test('A2 §6: DELETE /api/v1/tasks/:id cancella tutto il ramo e le dipendenze verso di esso', async () => {
  const c = await chainV1(['R', 'A', 'B', 'C']);
  const w = (await v1('/tasks', { body: { title: 'Aspetta B' } })).json.task.id;
  db.patchTask(row(w).user_id, w, { deps: [c.B] });
  const r = await v1(`/tasks/${c.A}`, { method: 'DELETE' });
  assert.equal(r.status, 200);
  assert.deepEqual([c.A, c.B, c.C].map((id) => row(id).deleted), [1, 1, 1]);
  assert.equal(row(c.R).deleted, 0);
  assert.deepEqual(JSON.parse(row(w).deps || '[]'), []);
});

test('A2 §5: API v1 sposta il progetto della radice su tutto l\'albero; un sottotask spostato si stacca', async () => {
  const P1 = await project('Uno'), P2 = await project('Due');
  const c = await chainV1(['R', 'A', 'B'], { project_id: P1 });
  assert.equal(row(c.B).project_id, P1);
  let r = await v1(`/tasks/${c.R}`, { method: 'PATCH', body: { project_id: P2 } });
  assert.equal(r.status, 200);
  assert.deepEqual([c.R, c.A, c.B].map((id) => row(id).project_id), [P2, P2, P2]);
  r = await v1(`/tasks/${c.A}`, { method: 'PATCH', body: { project_id: P1 } });
  assert.equal(r.status, 200);
  assert.deepEqual([row(c.A).parent_id, row(c.A).project_id], [null, P1]);
  assert.deepEqual([row(c.B).parent_id, row(c.B).project_id], [c.A, P1]);
  assert.equal(row(c.R).project_id, P2);
});

test('A2 §7: nipote aggiunto offline sotto un figlio il cui padre ha cambiato progetto: finisce nel progetto nuovo', async () => {
  const P1 = await project('Casa'), P2 = await project('Lavoro');
  const R = M.uuid(), A = M.uuid(), B = M.uuid();
  await sync({ tasks: [{ id: R, title: 'R', project_id: P1, updated_at: at() }, { id: A, title: 'A', parent_id: R, project_id: P1, updated_at: at() }] });
  // Dispositivo 1: R e A in P2. Dispositivo 2, ancora offline: B sotto A in P1.
  await sync({ tasks: [{ ...row(R), project_id: P2, updated_at: at() }, { ...row(A), project_id: P2, updated_at: at() }] });
  await sync({ tasks: [{ id: B, title: 'B', parent_id: A, project_id: P1, updated_at: at() }] });
  assert.deepEqual([R, A, B].map((id) => row(id).project_id), [P2, P2, P2]);
  // Anche se il dispositivo 1 sposta solo la radice (APK vecchio o API).
  const S = M.uuid();
  await sync({ tasks: [{ id: S, title: 'S', parent_id: B, project_id: P2, updated_at: at() }, { ...row(R), project_id: P1, updated_at: at() }] });
  assert.deepEqual([R, A, B, S].map((id) => row(id).project_id), [P1, P1, P1, P1]);
});

test('smoke: albero a 4 livelli dal sync, «fatto» dalla notifica chiude tutto il ramo', async () => {
  const ids = Array.from({ length: 5 }, () => M.uuid());
  await sync({ tasks: ids.map((id, i) => ({ id, title: 'n' + i, parent_id: i ? ids[i - 1] : null, updated_at: at() })) });
  assert.deepEqual(ids.map((id) => row(id).parent_id), [null, ...ids.slice(0, 4)]);
  const r = await call(`/api/tasks/${ids[1]}/done`, { body: {} });
  assert.equal(r.status, 200);
  assert.deepEqual(ids.map((id) => row(id).status), ['todo', 'done', 'done', 'done', 'done']);
});

test('padre cancellato a metà catena: il sync tratta i figli come radici, niente appiattimento né progetto del nonno', async () => {
  const P1 = await project('Nonno'), P2 = await project('Figlio');
  const n = Array.from({ length: 8 }, () => M.uuid());
  await sync({ tasks: n.slice(0, 3).map((id, i) => ({ id, title: 'n' + i, parent_id: i ? n[i - 1] : null, project_id: P1, updated_at: at() })) });
  await sync({ tasks: [{ ...row(n[2]), deleted: 1, updated_at: at() }] });
  // n3 sotto n2 cancellato: per l'app è una radice in P2, con 4 livelli sotto.
  const r = await sync({ tasks: n.slice(3).map((id, i) => ({ id, title: 'n' + (i + 3), parent_id: n[i + 2], project_id: P2, updated_at: at() })) });
  assert.equal(r.status, 200);
  assert.deepEqual(n.slice(3).map((id) => row(id).parent_id), n.slice(2, 7));
  assert.deepEqual(n.slice(3).map((id) => row(id).project_id), Array(5).fill(P2));
});

test('A2 §2: PATCH /api/v1 da fatto a da fare su un sottotask riapre gli antenati chiusi, non i fratelli', async () => {
  const c = await chainV1(['R', 'A', 'B']);
  const a2 = (await v1('/tasks', { body: { title: 'A2', parent_id: c.R } })).json.task.id;
  assert.equal((await v1(`/tasks/${c.R}/done`, { body: {} })).status, 200);
  assert.deepEqual([c.R, c.A, c.B, a2].map((id) => row(id).status), ['done', 'done', 'done', 'done']);
  const r = await v1(`/tasks/${c.B}`, { method: 'PATCH', body: { status: 'todo' } });
  assert.equal(r.status, 200);
  assert.deepEqual([c.R, c.A, c.B, a2].map((id) => row(id).status), ['todo', 'todo', 'todo', 'done']);
  assert.deepEqual([c.R, c.A].map((id) => row(id).completed_at), [null, null]);
});

test('A2 §2: /done su un sottotask ricorrente già fatto (API v1 e notifica) lo riapre con gli antenati chiusi', async () => {
  for (const via of ['v1', 'notifica']) {
    const c = await chainV1(['R', 'A']);
    const s = (await v1('/tasks', { body: { title: 'S', parent_id: c.A, repeat: 'FREQ=DAILY', due_date: '2026-12-15' } })).json.task.id;
    for (const id of [c.R, c.A, s]) db.patchTask(row(id).user_id, id, { status: 'done', completed_at: 1 });
    const r = via === 'v1' ? await v1(`/tasks/${s}/done`, { body: {} }) : await call(`/api/tasks/${s}/done`, { body: {} });
    assert.equal(r.status, 200, via);
    assert.deepEqual([c.R, c.A, s].map((id) => row(id).status), ['todo', 'todo', 'todo'], via);
  }
});

test('A2 §3: POST /api/v1/tasks/:id/done su R giornaliero il 2026-12-15: 2026-12-16, L1 e L2 riaperti, L3 da fare', async () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 10).getTime() });
  try {
    const R = (await v1('/tasks', { body: { title: 'R', repeat: 'FREQ=DAILY', due_date: '2026-12-15' } })).json.task.id;
    const c = await chainV1(['L1', 'L2', 'L3']);
    await v1(`/tasks/${c.L1}`, { method: 'PATCH', body: { parent_id: R } });
    for (const id of [c.L1, c.L2]) db.patchTask(row(id).user_id, id, { status: 'done', completed_at: 1 });
    const pos = [c.L1, c.L2, c.L3].map((id) => row(id).position);
    const r = await v1(`/tasks/${R}/done`, { body: {} });
    assert.equal(r.status, 200);
    assert.deepEqual([r.json.task.due_date, r.json.task.status], ['2026-12-16', 'todo']);
    assert.deepEqual([c.L1, c.L2, c.L3].map((id) => [row(id).status, row(id).completed_at]), [['todo', null], ['todo', null], ['todo', null]]);
    assert.deepEqual([c.L1, c.L2, c.L3].map((id) => row(id).position), pos);
  } finally { mock.timers.reset(); }
});

test('A2 §6: DELETE /api/v1 a cascata: un evento per task eliminato, nessuna notifica, il discendente in sola lettura non si tocca', async () => {
  const ugo = db.createUser({ username: 'ugo', password: 'password-lunga' });
  const gino = db.getUserByUsername('gino');
  const PU = M.uuid(), X = M.uuid();
  db.applyChanges(ugo.id, { projects: [{ id: PU, name: 'Di Ugo', updated_at: at() }] });
  db.shareProject(ugo.id, PU, gino.id, 'read');
  db.applyChanges(ugo.id, { tasks: [{ id: X, title: 'X di Ugo', project_id: PU, updated_at: at() }] });
  const P = await project('Mio');
  const c = await chainV1(['R', 'A'], { project_id: P });
  db.raw.prepare('UPDATE tasks SET parent_id = ? WHERE id = ?').run(c.A, X);   // dato fuori regola: X in un progetto in sola lettura sotto A
  const xBefore = row(X);
  const events = [], pushes = [];
  const origPush = push.sendToUser;
  db.onChange((ev) => events.push([ev.event, ev.project_id, ev.task_id]));   // nei test i webhook non sono avviati
  push.sendToUser = async (u) => { pushes.push(u); };
  try {
    const r = await v1(`/tasks/${c.R}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
  } finally { db.onChange(null); push.sendToUser = origPush; }
  assert.deepEqual([c.R, c.A].map((id) => row(id).deleted), [1, 1]);
  assert.deepEqual(row(X), xBefore);
  assert.deepEqual(events, [['task.deleted', P, c.R], ['task.deleted', P, c.A]]);
  assert.deepEqual(pushes, []);
});
