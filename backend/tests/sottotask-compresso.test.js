// Stato «compresso» dei sottotask in lista (A3, #118; ADR 0001): personale,
// sincronizzato, valido anche in sola lettura. Server (sync e migrazione 4)
// e store.js come gira nell'app senza server.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');

let server, base, cookie = '';
async function call(p, body) {
  const res = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body), redirect: 'manual' });
  const sc = res.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
let A, B, C, T, T2, pid;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await call('/api/setup', { username: 'anna', password: 'password-lunga' })).status, 200);
  A = db.getUserByUsername('anna').id;
  B = db.createUser({ username: 'bruno', password: 'password-lunga' }).id;
  C = db.createUser({ username: 'carla', password: 'password-lunga' }).id;
  pid = M.uuid(); T = M.uuid(); T2 = M.uuid();
  db.applyChanges(A, { projects: [{ id: pid, name: 'Casa', updated_at: 1 }], tasks: [{ id: T, title: 'Trasloco', project_id: pid, updated_at: 1 }, { id: T2, title: 'Scatole', project_id: pid, updated_at: 1 }] });
  db.shareProject(A, pid, B, 'read');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const pick = (rows, id) => rows.filter((r) => r.task_id === id).map(({ task_id, collapsed }) => ({ task_id, collapsed }));

test('server: A comprime T, B (sola lettura) non vede niente; B comprime e A non cambia', async () => {
  const r = await call('/api/sync', { since: 0, collapsed: [{ task_id: T, collapsed: 1, updated_at: 100 }] });
  assert.equal(r.status, 200);
  assert.deepEqual(pick(r.json.collapsed, T), [{ task_id: T, collapsed: 1 }]);
  assert.deepEqual(pick(db.changesSince(A, 0).collapsed, T), [{ task_id: T, collapsed: 1 }]);
  assert.deepEqual(db.changesSince(B, 0).collapsed, []);
  const since = db.currentRev();
  assert.equal(db.applyChanges(B, { collapsed: [{ task_id: T, collapsed: 1, updated_at: 300 }] }), 1);
  assert.deepEqual(pick(db.changesSince(B, 0).collapsed, T), [{ task_id: T, collapsed: 1 }]);
  assert.deepEqual(db.changesSince(A, since).collapsed, []);
  assert.deepEqual(db.changesSince(A, 0).collapsed.find((x) => x.task_id === T), { task_id: T, collapsed: 1, updated_at: 100 });
});

test('ultima scrittura: 100 poi 50 resta il primo; 200 riapre e torna al since precedente', () => {
  db.applyChanges(A, { collapsed: [{ task_id: T2, collapsed: 1, updated_at: 100 }] });
  db.applyChanges(A, { collapsed: [{ task_id: T2, collapsed: 0, updated_at: 50 }] });
  assert.deepEqual(pick(db.changesSince(A, 0).collapsed, T2), [{ task_id: T2, collapsed: 1 }]);
  const since = db.currentRev();
  db.applyChanges(A, { collapsed: [{ task_id: T2, collapsed: 0, updated_at: 200 }] });
  assert.deepEqual(db.changesSince(A, since).collapsed, [{ task_id: T2, collapsed: 0, updated_at: 200 }]);
});

test('visibilità: un task che l\'utente non vede, o che non esiste, si ignora', () => {
  assert.equal(db.applyChanges(C, { collapsed: [{ task_id: T, collapsed: 1, updated_at: 100 }, { task_id: M.uuid(), collapsed: 1, updated_at: 100 }] }), 0);
  assert.deepEqual(db.changesSince(C, 0).collapsed, []);
});

test('migrazione 4: da user_version 3 nasce la tabella con l\'indice; un DB nuovo è aggiornato', () => {
  const file = path.join(dir, 'mig.db');
  const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  boot();
  let raw = new Database(file);
  assert.equal(raw.pragma('user_version', { simple: true }), 13);
  raw.exec('DROP TABLE task_collapsed');
  raw.pragma('user_version = 3');
  raw.close();
  boot();
  raw = new Database(file, { readonly: true });
  assert.equal(raw.pragma('user_version', { simple: true }), 13);
  assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_collapsed'").get());
  assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'task_collapsed_user_rev'").get());
  raw.close();
});

// store.js senza server: localStorage in memoria, condivisibile fra istanze.
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
function store(mem) {
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: {}, console, queueMicrotask, setTimeout, clearTimeout, crypto });
  return window.RaptorStore;
}

test('store: aperto di serie, compresso dopo setCollapsed, sopravvive a un load', async () => {
  const mem = new Map();
  let S = store(mem);
  const id = S.saveTask({ title: 'Trasloco' }).id;
  assert.equal(S.isCollapsed(id), false);
  S.setCollapsed(id, true);
  assert.equal(S.isCollapsed(id), true);
  await new Promise((r) => setImmediate(r));
  S = store(mem);
  assert.equal(S.isCollapsed(id), true);
  S.setCollapsed(id, false);
  assert.equal(S.isCollapsed(id), false);
});

test('store: setCollapsed vale anche in un progetto in sola lettura', () => {
  const mem = new Map([['raptor.data.v1', JSON.stringify({
    tasks: { 'task-letto-1': { id: 'task-letto-1', title: 'Trasloco', project_id: 'prog-letto-1', status: 'todo', updated_at: 1, deleted: 0 } },
    projects: { 'prog-letto-1': { id: 'prog-letto-1', name: 'Casa', role: 'read', position: 1, updated_at: 1, deleted: 0 } },
    mu: 1,
  })]]);
  const S = store(mem);
  assert.equal(S.canEdit('prog-letto-1'), false);
  S.setCollapsed('task-letto-1', true);
  assert.equal(S.isCollapsed('task-letto-1'), true);
});

test('store: sectionCollapsed / setSectionCollapsed, aperto di serie, sopravvive a un load e vale in sola lettura', async () => {
  const mem = new Map([['raptor.data.v1', JSON.stringify({ tasks: {}, projects: { 'prog-letto-2': { id: 'prog-letto-2', name: 'Casa', role: 'read', position: 1, updated_at: 1, deleted: 0 } }, mu: 1 })]]);
  let S = store(mem);
  assert.equal(S.sectionCollapsed('sez-1'), false);
  S.setSectionCollapsed('sez-1', true);
  assert.equal(S.sectionCollapsed('sez-1'), true);
  await new Promise((r) => setImmediate(r));
  S = store(mem);
  assert.equal(S.sectionCollapsed('sez-1'), true);
  S.setSectionCollapsed('sez-1', false);
  assert.equal(S.sectionCollapsed('sez-1'), false);
  assert.equal(S.isCollapsed('sez-1'), false);   // non si confonde con i sottotask
});
