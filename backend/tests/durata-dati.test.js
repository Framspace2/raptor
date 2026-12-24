const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-durata-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const pair = (row) => [row.duration, row.duration_unit];
let server, url, owner, reader, ownerKey, readerKey;
before(async () => {
  owner = db.createUser({ username: 'owner', password: 'password-lunga' }).id;
  reader = db.createUser({ username: 'reader', password: 'password-lunga' }).id;
  ownerKey = db.createApiKey(owner, { scope: 'write' });
  readerKey = db.createApiKey(reader, { scope: 'write' });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  url = 'http://127.0.0.1:' + server.address().port;
});
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

async function api(suffix, { method = 'GET', body, token = ownerKey } = {}) {
  const response = await fetch(url + suffix, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

test('schema 9 → 10: task esistenti senza durata, con gli stessi timestamp e revisione', () => {
  const file = path.join(dir, 'prima.db');
  const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], {
    cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file },
  });
  boot();
  const old = new Database(file);
  old.exec('ALTER TABLE tasks DROP COLUMN duration_unit; ALTER TABLE tasks DROP COLUMN duration; PRAGMA user_version = 9');
  old.exec(`INSERT INTO users (id, username, created_at) VALUES (1, 'person', 1);
    INSERT INTO tasks (id, user_id, title, created_at, updated_at, rev, due_date, due_time, deadline)
    VALUES ('task-schema9', 1, 'Prima', 1, 2, 3, '2026-12-20', '09:00', '2026-12-31');`);
  old.close();
  boot();
  const current = new Database(file);
  try {
    assert.equal(current.pragma('user_version', { simple: true }), 12);
    const task = current.prepare("SELECT * FROM tasks WHERE id = 'task-schema9'").get();
    assert.deepEqual(pair(task), [null, null]);
    assert.deepEqual([task.updated_at, task.rev, task.due_date, task.due_time, task.deadline], [2, 3, '2026-12-20', '09:00', '2026-12-31']);
    assert.throws(() => current.exec("UPDATE tasks SET duration = 10 WHERE id = 'task-schema9'"), /CHECK constraint/);
    assert.throws(() => current.exec("UPDATE tasks SET duration = 1, duration_unit = 'week' WHERE id = 'task-schema9'"), /CHECK constraint/);
  } finally { current.close(); }
});

test('API v1: durata indipendente dalla data, preservata se omessa e cancellabile con null', async () => {
  const r = await api('/api/v1/tasks', { method: 'POST', body: { title: 'Senza data', duration: 2, duration_unit: 'day' } });
  assert.equal(r.status, 201);
  const t = r.json.task, endpoint = '/api/v1/tasks/' + t.id;
  assert.deepEqual(pair(t), [2, 'day']);
  assert.deepEqual([t.due_date, t.due_time, t.deadline], [null, null, null]);
  const patch = (body) => api(endpoint, { method: 'PATCH', body });
  assert.deepEqual(pair((await patch({ due_date: '2026-12-20', due_time: '10:00', deadline: '2026-12-29' })).json.task), [2, 'day']);
  for (const bad of [{ duration: 5 }, { duration_unit: 'minute' }, { duration: '5', duration_unit: 'minute' },
    { duration: 0, duration_unit: 'minute' }, { duration: 1.5, duration_unit: 'day' }, { duration: Number.MAX_SAFE_INTEGER + 1, duration_unit: 'minute' },
    { duration: 2, duration_unit: null }, { duration: 2, duration_unit: 'hour' }]) {
    assert.equal((await patch(bad)).status, 400);
    assert.equal((await api('/api/v1/tasks', { method: 'POST', body: { title: 'Invalido', ...bad } })).status, 400);
  }
  assert.deepEqual(pair((await api(endpoint)).json.task), [2, 'day']);
  assert.deepEqual(pair((await patch({ duration: 45, duration_unit: 'minute' })).json.task), [45, 'minute']);
  assert.deepEqual(pair((await patch({ duration: null })).json.task), [null, null]);
  const final = (await api(endpoint)).json.task;
  assert.deepEqual([final.due_date, final.due_time, final.deadline], ['2026-12-20', '10:00', '2026-12-29']);
});

test('i permessi di un task valgono anche per la durata', async () => {
  db.applyChanges(owner, { projects: [{ id: 'durata-shared', name: 'Condiviso', updated_at: 10 }] });
  const result = await api('/api/v1/tasks', { method: 'POST', body: { title: 'Condiviso', project_id: 'durata-shared', duration: 5, duration_unit: 'minute' } });
  const id = result.json.task.id, endpoint = '/api/v1/tasks/' + id;
  const change = () => api(endpoint, { method: 'PATCH', token: readerKey, body: { duration: null } });
  assert.equal((await change()).status, 404);
  db.shareProject(owner, 'durata-shared', reader, 'read');
  assert.equal((await change()).status, 403);
  assert.equal(db.applyChanges(reader, { tasks: [{ ...db.getTask(owner, id), duration: null, duration_unit: null, updated_at: Date.now() + 10 }] }), 0);
  assert.deepEqual(pair((await api(endpoint, { token: readerKey })).json.task), [5, 'minute']);
  db.shareProject(owner, 'durata-shared', reader, 'write');
  assert.deepEqual(pair((await change()).json.task), [null, null]);
});

test('sync: omissione di un client vecchio, conflitto e cancellazione esplicita', async () => {
  const sync = (tasks) => api('/api/sync', {
    method: 'POST', token: db.createDevice(owner, 'sync prova'), body: { since: 0, order: 1, rrule: 1, tasks },
  });
  const id = 'durata-sync', initial = { id, title: 'Titolo', duration: 30, duration_unit: 'minute', updated_at: 100 };
  await sync([initial]);
  const { duration, duration_unit, ...legacy } = db.getTask(owner, id);
  await sync([{ ...legacy, title: 'Vecchio senza base', updated_at: 110 }]);
  assert.deepEqual(pair(db.getTask(owner, id)), [30, 'minute']);
  await sync([{ ...legacy, title: 'Vecchio con base', updated_at: 120, _base: legacy }]);
  const base = db.getTask(owner, id);
  assert.equal(base.title, 'Vecchio con base');
  assert.deepEqual(pair(base), [30, 'minute']);
  await sync([{ ...base, duration: 4, duration_unit: 'day', updated_at: 150 }]);
  const lost = await sync([{ ...base, duration: 45, duration_unit: 'minute', updated_at: 140, _base: base }]);
  assert.deepEqual(pair(db.getTask(owner, id)), [4, 'day']);
  assert.deepEqual(lost.json.conflicts.find((c) => c.field === 'duration'), {
    kind: 'tasks', id, field: 'duration', mine: { duration: 45, duration_unit: 'minute' }, theirs: { duration: 4, duration_unit: 'day' }, kept: 'theirs',
  });
  const current = db.getTask(owner, id);
  await sync([{ ...current, duration: null, duration_unit: null, updated_at: 160, _base: current }]);
  assert.deepEqual(pair(db.getTask(owner, id)), [null, null]);
});

test('D3: text API, oggetto mail e completamento conservano durata e deadline', async () => {
  const text = 'Studio ogni lunedì per 1h15m {2027-01-20}';
  const create = (body) => api('/api/v1/tasks', { method: 'POST', body });
  const result = await create({ text });
  assert.equal(result.status, 201);
  const t = result.json.task;
  assert.deepEqual(pair(t), [75, 'minute']);
  assert.equal(t.deadline, '2027-01-20');
  assert.equal(t.repeat, 'FREQ=WEEKLY;BYDAY=MO');
  const done = await api('/api/v1/tasks/' + t.id + '/done', { method: 'POST' });
  assert.equal(done.status, 200);
  assert.ok(done.json.task.due_date > t.due_date);
  assert.deepEqual(pair(done.json.task), [75, 'minute']);
  assert.equal(done.json.task.deadline, t.deadline);

  assert.equal((await create({ text, duration: 30 })).status, 400);
  assert.deepEqual(pair((await create({ text, duration: 3, duration_unit: 'day' })).json.task), [3, 'day']);

  const mail = require('../mail');
  mail.addSender(owner, 'sintassi@example.test');
  const received = mail.taskFromMail({ from: { value: [{ address: 'sintassi@example.test' }] }, subject: text, text: '' });
  const stored = received.task;
  assert.ok(stored);
  assert.deepEqual(pair(stored), [75, 'minute']);
  assert.equal(stored.deadline, t.deadline);
});
