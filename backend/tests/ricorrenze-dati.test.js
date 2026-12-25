// Ricorrenze, ticket #139: migrazione 9, sync con app e server vecchi, API v1,
// dati salvati sul telefono, testo in blocco e copia nel formato 3.
process.env.TZ = 'Europe/Rome';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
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
const Bulk = require('../public/js/bulk.js');
const { parse } = require('../public/js/parse.js');
const Backup = require('../public/js/backup.js');
const Import = require('../public/js/importer.js');
const Activity = require('../public/js/activity.js');

let server, base, tok, cookie = '';
async function call(p, { method, body, key = false } = {}) {
  const headers = { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: `Bearer ${tok}` } : cookie ? { Cookie: cookie } : {}) };
  const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers, body: body ? JSON.stringify(body) : undefined });
  const sc = res.headers.get('set-cookie');
  if (sc && !key) cookie = sc.split(';')[0];
  return { status: res.status, json: JSON.parse(await res.text()) };
}
const v1 = (p, o = {}) => call('/api/v1' + p, { ...o, key: true });
const nuova = (body) => call('/api/sync', { body: { since: 0, order: 1, rrule: 1, ...body } });
const vecchia = (body) => call('/api/sync', { body: { since: 0, order: 1, ...body } });
const row = (id, table = 'tasks') => db.raw.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(id);
const oggi = M.today(), domani = M.addDays(oggi, 1);
let clock = Date.now();
const at = () => ++clock;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  await call('/api/setup', { body: { username: 'gino', password: 'password-lunga' } });
  tok = (await call('/api/keys', { body: { name: 'Script', scope: 'write' } })).json.token;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

test('migrazione 9: tutti i valori diventano RRULE, con rev nuovo e updated_at di prima; anche le copie per i calendari collegati', () => {
  const file = path.join(dir, 'mig.db');
  const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  boot();
  let d = new Database(file);
  d.prepare("INSERT INTO users (id, username, created_at) VALUES (1, 'zeno', 1)").run();
  for (const [t, c] of [['tasks', 'repeat_from'], ['tasks', 'repeat_step'], ['tasks', 'repeat_text'], ['events', 'repeat_step'], ['events', 'repeat_text']]) d.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`);
  const casi = [['none', '2026-12-16', 'none'], ['daily', '2026-12-16', 'FREQ=DAILY'], ['weekdays', '2026-12-16', M.WEEKDAYS], ['weekly', '2026-12-16', 'FREQ=WEEKLY'], ['monthly', '2026-01-31', 'FREQ=MONTHLY'],
    ['yearly', '2024-02-29', 'FREQ=YEARLY'], ['every:2:week', '2026-12-16', 'FREQ=WEEKLY;INTERVAL=2'], ['weekly', null, 'FREQ=WEEKLY']];
  casi.forEach(([r, due], i) => d.prepare('INSERT INTO tasks (id, user_id, title, repeat, due_date, deleted, created_at, updated_at, rev) VALUES (?, 1, ?, ?, ?, ?, 1, 5, 7)').run('task-000' + i, r, r, due, i === 1 ? 1 : 0));
  d.prepare("INSERT INTO events (id, user_id, title, repeat, start_date, created_at, updated_at, rev) VALUES ('evento-01', 1, 'E', 'monthly', '2026-12-16', 1, 5, 7)").run();
  d.prepare("INSERT INTO cal_map (user_id, provider, event_id, remote_id, origin, snapshot) VALUES (1, 'google', 'evento-01', 'r1', 'raptor', ?)").run(JSON.stringify({ title: 'E', start_date: '2026-12-16', repeat: 'monthly', skip: '' }));
  d.pragma('user_version = 8');
  d.close();
  assert.match(boot(), /ricorrenze convertite: 8/);
  d = new Database(file);
  casi.forEach(([, , want], i) => {
    const r = d.prepare('SELECT * FROM tasks WHERE id = ?').get('task-000' + i);
    assert.deepEqual([r.repeat, r.repeat_from, r.repeat_step, r.repeat_text, r.updated_at, r.rev > 7], [want, null, null, null, 5, want !== 'none']);
  });
  assert.equal(d.prepare('SELECT repeat FROM events').get().repeat, 'FREQ=MONTHLY;BYMONTHDAY=16');
  assert.equal(JSON.parse(d.prepare('SELECT snapshot FROM cal_map').get().snapshot).repeat, 'FREQ=MONTHLY;BYMONTHDAY=16');
  d.close();
  assert.doesNotMatch(boot(), /convertite/);
});

test('app vecchia, server nuovo: la sua ripetizione non conta, e se spunta un ricorrente lo avanza il server con i sottotask', async () => {
  const [P, K, L, E] = [M.uuid(), M.uuid(), M.uuid(), M.uuid()];
  const regola = { repeat: M.WEEKDAYS, repeat_step: 3, repeat_text: 'ogni 3 giorni feriali' };
  const t = { id: P, title: 'Annaffiare', due_date: oggi, status: 'todo', ...regola, created_at: at(), updated_at: at() };
  const kid = (id, status) => ({ id, parent_id: P, title: id, status, created_at: at(), updated_at: at() });
  const r = await nuova({ tasks: [t, kid(K, 'todo'), kid(L, 'done')], events: [{ id: E, title: 'E', start_date: oggi, repeat: 'FREQ=MONTHLY;BYDAY=1MO', updated_at: at() }] });
  assert.equal(r.json.rrule, 1);
  // Rinomina e, per lei, non si ripete: con e senza la versione di partenza.
  const vista = { id: P, title: 'Annaffiare', due_date: oggi, status: 'todo', repeat: M.WEEKDAYS };
  await vecchia({ tasks: [{ ...vista, title: 'Annaffiare i fiori', repeat: 'none', updated_at: at(), _base: vista }] });
  await vecchia({ tasks: [{ ...vista, title: 'Annaffiare le rose', repeat: 'weekly', updated_at: at() + 5000 }], events: [{ id: E, title: 'E2', start_date: oggi, repeat: 'none', updated_at: at() + 5000 }] });
  assert.deepEqual([row(P).title, row(P).repeat, row(P).repeat_step, row(P).repeat_text], ['Annaffiare le rose', M.WEEKDAYS, 3, 'ogni 3 giorni feriali']);
  assert.deepEqual([row(E, 'events').title, row(E, 'events').repeat], ['E2', 'FREQ=MONTHLY;BYDAY=1MO']);
  // Spuntato: lei chiude tutto, il server porta avanti e riapre i sottotask.
  const now = at() + 9000;
  const done = await vecchia({ tasks: [{ ...vista, title: 'Annaffiare le rose', status: 'done', completed_at: now, last_done_at: now, updated_at: now }, { ...kid(K, 'done'), completed_at: now, updated_at: now }] });
  assert.deepEqual([row(P).status, row(P).due_date, row(P).completed_at, row(P).last_done_at], ['todo', M.nextDue(oggi, M.WEEKDAYS, 3), null, now]);
  assert.deepEqual([row(K).status, row(L).status], ['todo', 'todo']);
  assert.equal(done.json.tasks.find((x) => x.id === P).status, 'todo');
  // Una riga nuova con un valore di prima si converte.
  const N = M.uuid();
  await vecchia({ tasks: [{ id: N, title: 'Nuovo', due_date: '2026-12-16', repeat: 'weekly', updated_at: at() }] });
  assert.equal(row(N).repeat, 'FREQ=WEEKLY');
});

test('app vecchia: l\'ultima volta di una serie chiude il task davvero', async () => {
  const id = M.uuid(), repeat = `FREQ=DAILY;UNTIL=${oggi.replace(/-/g, '')}`;
  await nuova({ tasks: [{ id, title: 'Fine', due_date: oggi, repeat, updated_at: at() }] });
  await vecchia({ tasks: [{ id, title: 'Fine', due_date: oggi, repeat, status: 'done', last_done_at: at(), updated_at: at() + 5000 }] });
  assert.equal(row(id).status, 'done');
});

test('un clic offline di un’app vecchia usa la data del clic e avanza una volta sola', async () => {
  const parent = M.uuid(), child = M.uuid();
  const day = M.addDays(oggi, -20), due = M.addDays(day, -2);
  const click = new Date(day + 'T12:00:00').getTime(), start = click - 1000;
  const p = { id: parent, title: 'Offline', status: 'todo', due_date: due, repeat: 'FREQ=DAILY;INTERVAL=3', updated_at: start };
  const k = { id: child, parent_id: parent, title: 'Figlio', status: 'todo', due_date: due, repeat: 'FREQ=DAILY', updated_at: start };
  await nuova({ tasks: [p, k] });
  const submission = { tasks: [
    { ...p, repeat: 'daily', status: 'todo', due_date: day, last_done_at: click, updated_at: click, _base: p },
    { ...k, status: 'done', completed_at: click, updated_at: click, _base: k },
  ] };
  for (let i = 0; i < 2; i++) {
    await vecchia(submission);
    assert.deepEqual([row(parent).status, row(parent).due_date, row(parent).last_done_at], ['todo', M.addDays(day, 3), click]);
    assert.deepEqual([row(child).status, row(child).due_date, row(child).last_done_at], ['todo', due, null]);
  }
});

test('due app vecchie che spuntano la stessa volta non saltano la volta seguente', async () => {
  const parent = M.uuid(), child = M.uuid(), independent = M.uuid();
  const day = M.addDays(oggi, -4), due = M.addDays(day, -1), next = M.addDays(day, 1);
  const click = new Date(day + 'T12:00:00').getTime(), start = click - 1000;
  const p = { id: parent, title: 'Prima', status: 'todo', due_date: due, repeat: 'FREQ=DAILY', updated_at: start };
  const kid = (id) => ({ id, parent_id: parent, title: 'Figlio', status: 'todo', updated_at: start });
  const k = kid(child), other = kid(independent);
  await nuova({ tasks: [p, k, other] });

  const finish = (base, at, edit = {}) => ({ ...base, status: 'done', completed_at: at, last_done_at: at, updated_at: at, _base: base, ...edit });
  const close = (base, at) => ({ ...base, status: 'done', completed_at: at, updated_at: at, _base: base });
  await vecchia({ tasks: [finish(p, click), close(k, click), close(other, click)] });
  assert.equal(row(parent).due_date, next);
  assert.equal(row(child).status, 'todo');

  const ownClick = click + 1000;
  await nuova({ tasks: [finish(other, ownClick)] });
  const second = click + 2000;
  const updated_at = Math.max(row(child).updated_at, row(parent).updated_at) + 2000;
  await vecchia({ tasks: [
    finish(p, second, { title: 'Rinominato', updated_at }),
    { ...close(k, second), updated_at },
    { ...close(other, second), updated_at },
  ] });
  assert.deepEqual([row(parent).due_date, row(parent).last_done_at, row(parent).title], [next, click, 'Rinominato']);
  assert.deepEqual([row(child).status, row(child).completed_at], ['todo', null]);
  assert.deepEqual([row(independent).status, row(independent).completed_at, row(independent).last_done_at], ['done', ownClick, ownClick]);

  const fresh = { ...row(parent) };
  await vecchia({ tasks: [finish(fresh, click + 3000)] });
  assert.deepEqual([row(parent).due_date, row(parent).last_done_at], [M.addDays(next, 1), click + 3000]);
});

test('la spunta di un padre senza ricorrenza chiude il figlio ricorrente senza avanzarlo', async () => {
  const parent = M.uuid(), child = M.uuid();
  const p = { id: parent, title: 'Padre', status: 'todo', updated_at: at() };
  const k = { id: child, parent_id: parent, title: 'Figlio', status: 'todo', due_date: oggi, repeat: 'FREQ=DAILY', updated_at: at() };
  await nuova({ tasks: [p, k] });
  const click = at();
  await vecchia({ tasks: [
    { ...p, status: 'done', completed_at: click, last_done_at: click, updated_at: click, _base: p },
    { ...k, status: 'done', completed_at: click, updated_at: click, _base: k },
  ] });
  assert.deepEqual([row(child).status, row(child).due_date, row(child).last_done_at], ['done', oggi, null]);
});

test('due app nuove: la ricorrenza si unisce intera e il conflitto è uno solo', async () => {
  const id = M.uuid(), a = { id, title: 'T', due_date: oggi, repeat: 'FREQ=DAILY', updated_at: at() };
  await nuova({ tasks: [a] });
  const b0 = { ...a, repeat_from: null, repeat_step: null, repeat_text: null };
  await nuova({ tasks: [{ ...b0, repeat: M.WEEKDAYS, repeat_step: 3, repeat_text: 'ogni 3 giorni feriali', updated_at: at(), _base: b0 }] });
  const r = await nuova({ tasks: [{ ...b0, title: 'T2', repeat: 'FREQ=WEEKLY;INTERVAL=4', repeat_from: 'completion', repeat_text: 'ogni! 4 settimane', updated_at: at() + 5000, _base: b0 }] });
  assert.deepEqual(r.json.conflicts.map((c) => c.field), ['repeat']);
  assert.deepEqual([row(id).title, row(id).repeat, row(id).repeat_from, row(id).repeat_step, row(id).repeat_text], ['T2', 'FREQ=WEEKLY;INTERVAL=4', 'completion', null, 'ogni! 4 settimane']);
});

test('due app nuove vedono anche i conflitti di solo passo o modalità con RRULE uguale', async () => {
  const id = M.uuid(), base = { id, title: 'T', due_date: oggi, repeat: M.WEEKDAYS, updated_at: at() };
  await nuova({ tasks: [base] });
  const theirs = { repeat: M.WEEKDAYS, repeat_step: 3, repeat_from: null, repeat_text: 'ogni 3 giorni feriali' };
  const mine = { repeat: M.WEEKDAYS, repeat_step: 2, repeat_from: 'completion', repeat_text: 'ogni! 2 giorni feriali' };
  await nuova({ tasks: [{ ...base, ...theirs, updated_at: at(), _base: base }] });
  const res = await nuova({ tasks: [{ ...base, ...mine, updated_at: at(), _base: base }] });
  assert.deepEqual(res.json.conflicts, [{ kind: 'tasks', id, field: 'repeat', mine, theirs, kept: 'mine' }]);
  const { S } = avvia({ dati: dati([{ ...base, ...mine }], { conflicts: res.json.conflicts }) });
  S.resolveConflict(S.conflicts()[0], true);
  assert.deepEqual(Object.fromEntries(M.REPEAT_FIELDS.map((f) => [f, S.task(id)[f]])), theirs);
  S.resolveConflict({ kind: 'tasks', id, field: 'repeat', kept: 'mine', theirs: 'daily' }, true);
  assert.deepEqual(M.REPEAT_FIELDS.map((f) => S.task(id)[f]), ['FREQ=DAILY', null, null, null]);
});

test('API v1: solo RRULE, con passo e dal completamento; il resto 400', async () => {
  const mk = (b) => v1('/tasks', { body: { title: 'A', due_date: oggi, ...b } });
  for (const b of [{ repeat: 'daily' }, { repeat: 'every:2:week' }, { repeat: 'FREQ=DAILY;COUNT=3' }, { repeat: 5 }, { repeat: 'FREQ=DAILY', repeat_step: 3 }, { repeat: 'FREQ=DAILY', repeat_step: 1 }, { repeat: M.WEEKDAYS, repeat_step: 1.5 }, { repeat: 'FREQ=WEEKLY;BYDAY=MO', repeat_from: 'completion' },
    { repeat_from: 'completion' }, { repeat: 'FREQ=DAILY', repeat_from: 'x' }, { repeat: 'FREQ=DAILY', repeat_text: 3 }]) assert.equal((await mk(b)).status, 400, JSON.stringify(b));
  const t = (await mk({ repeat: 'byday=th,mo;freq=weekly', repeat_text: 'ogni lunedì e giovedì' })).json.task;
  assert.deepEqual([t.repeat, t.repeat_from, t.repeat_step, t.repeat_text], ['FREQ=WEEKLY;BYDAY=MO,TH', null, null, 'ogni lunedì e giovedì']);
  const patch = async (b) => v1('/tasks/' + t.id, { method: 'PATCH', body: b });
  // Regola nuova senza frase: la vecchia si butta. Il passo cade quando non vale più.
  let p = (await patch({ repeat: M.WEEKDAYS, repeat_step: 3 })).json.task;
  assert.deepEqual([p.repeat_step, p.repeat_text], [3, null]);
  p = (await patch({ repeat: 'FREQ=WEEKLY;INTERVAL=4', repeat_from: 'completion' })).json.task;
  assert.deepEqual([p.repeat, p.repeat_from, p.repeat_step], ['FREQ=WEEKLY;INTERVAL=4', 'completion', null]);
  assert.equal((await patch({ repeat: 'weekly' })).status, 400);
  assert.equal((await patch({ title: 'B' })).json.task.repeat_from, 'completion');
  assert.equal((await v1(`/tasks/${t.id}/done`, { body: {} })).json.task.due_date, M.addDays(oggi, 28));
  const x = (await v1('/tasks', { body: { text: 'ogni lunedì palestra' } })).json.task;
  assert.deepEqual([x.title, x.repeat], ['Palestra', 'FREQ=WEEKLY;BYDAY=MO']);
  const y = (await v1('/tasks', { body: { text: 'il 15 di ogni mese stipendio' } })).json.task;
  assert.deepEqual([y.title, y.repeat, y.due_date.slice(8)], ['Stipendio', 'FREQ=MONTHLY;BYMONTHDAY=15', '15']);
});

// ── store.js: senza server, o con un server finto ───────────
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
function avvia({ dati = null, reply = null } = {}) {
  const mem = new Map(dati ? [['raptor.data.v1', JSON.stringify(dati)]] : []), sent = [];
  if (reply) mem.set('raptor.server', JSON.stringify({ url: 'https://finto', token: 'x' }));
  const fetch = async (url, o) => {
    const body = JSON.parse(o.body);
    sent.push(body);
    const response = { rev: sent.length, ...reply(body) };
    return { status: 200, ok: true, json: async () => response };
  };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  return { S: window.RaptorStore, sent, mem };
}
const dati = (tasks, x = {}) => ({ tasks: Object.fromEntries(tasks.map((t) => [t.id, { title: t.id, status: 'todo', updated_at: 5, created_at: 5, deleted: 0, ...t }])), projects: {}, events: {}, alarms: {}, since: 3, mu: 1, sec: 1, ...x });

test('dati sul telefono: si convertono all\'avvio come sul server, senza segnarli modificati', () => {
  const t = { id: 'task-0001', due_date: '2026-12-18', repeat: 'weekly' };
  const { S } = avvia({ dati: { ...dati([t]), events: { 'evento-01': { id: 'evento-01', title: 'E', start_date: '2024-02-29', repeat: 'yearly', updated_at: 5 } } } });
  assert.deepEqual([S.task('task-0001').repeat, S.task('task-0001').updated_at], ['FREQ=WEEKLY', 5]);
  assert.equal(S.event('evento-01').repeat, 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1');
  assert.equal(Object.keys(S.snapshot().dirty.tasks).length, 0);
  // Un task segue la sua data: spostato offline prima dell'aggiornamento, la regola è la stessa del server.
  const m = avvia({ dati: dati([t], { dirty: { tasks: { 'task-0001': 1 } }, base: { tasks: { 'task-0001': { ...t, due_date: '2026-12-16' } } } }) }).S;
  assert.equal(m.task('task-0001').repeat, 'FREQ=WEEKLY');
  assert.equal(m.snapshot().base.tasks['task-0001'].repeat, 'FREQ=WEEKLY');
});

test('salvare: la frase di prima cade se cambia la regola; i campi che non vanno insieme anche', () => {
  const { S } = avvia();
  S.start();
  const t = S.saveTask({ title: 'A', due_date: '2026-12-18', repeat: 'FREQ=WEEKLY;INTERVAL=4', repeat_from: 'completion', repeat_text: 'ogni! 4 settimane' });
  assert.equal(S.saveTask({ id: t.id, due_date: '2026-12-20' }).repeat_text, 'ogni! 4 settimane');
  const b = S.saveTask({ id: t.id, repeat: 'FREQ=WEEKLY;BYDAY=MO' });
  assert.deepEqual([b.repeat_from, b.repeat_text], [null, null]);
  assert.equal('repeat_from' in S.saveEvent({ title: 'E', start_date: oggi, repeat: 'FREQ=DAILY' }), false);
});

test('app nuova, server vecchio: i ricorrenti restano in coda con i loro sottotask nuovi; quando si aggiorna partono', async () => {
  let nuovo = false;
  const { S, sent } = avvia({ reply: () => (nuovo ? { order: 1, rrule: 1 } : { order: 1, tasks: sent.length === 1 ? [{ id: 'dal-server', title: 'D', due_date: '2026-12-16', repeat: 'weekly', updated_at: 5 }] : [] }) });
  const P = S.saveProject({ name: 'Via' });
  await S.sync();
  assert.equal(sent[0].rrule, 1);
  assert.equal(S.task('dal-server').repeat, 'FREQ=WEEKLY');
  const r = S.saveTask({ title: 'R', due_date: oggi, repeat: 'FREQ=DAILY' });
  const k = S.saveTask({ title: 'K', parent_id: r.id });
  const n = S.saveTask({ title: 'N' });
  // Anche togliere la ripetizione aspetta: il server vecchio non saprebbe da cosa.
  S.saveTask({ id: 'dal-server', repeat: 'none' });
  await S.sync();
  assert.deepEqual(sent.at(-1).tasks.map((x) => x.id), [n.id]);
  assert.equal(S.heldByServer(), 3);
  await S.syncAll(); // finisce anche con righe in coda
  nuovo = true;
  await S.sync();
  assert.equal(S.heldByServer(), 0);
  await S.sync();
  assert.deepEqual(sent.at(-1).tasks.map((x) => x.id).sort(), ['dal-server', r.id, k.id].sort());
  assert.ok(P);
});

test('app nuova, server vecchio: un task con durata aspetta, e la durata non si perde', async () => {
  let nuovo = false;
  // Il server vecchio rimanda la riga senza i campi che non conosce.
  const vecchio = (body) => body.tasks.map(({ _base, duration, duration_unit, ...t }) => t);
  const { S, sent } = avvia({ reply: (body) => (nuovo ? { order: 1, rrule: 1 } : { order: 1, tasks: vecchio(body) }) });
  const t = S.saveTask({ title: 'Riunione', due_date: oggi, due_time: '09:00' });
  await S.sync();
  S.saveTask({ id: t.id, duration: 45, duration_unit: 'minute' });
  const n = S.saveTask({ title: 'Studio', duration: 2, duration_unit: 'day' });
  await S.sync();
  assert.deepEqual([S.task(t.id).duration, S.task(n.id).duration], [45, 2]);
  assert.equal(S.heldByServer(), 2);
  // Eliminarne uno non perde la durata: parte subito.
  const via = S.saveTask({ title: 'Da togliere' });
  await S.sync();
  S.saveTask({ id: via.id, duration: 30, duration_unit: 'minute' });
  S.deleteTask(via.id);
  await S.sync();
  assert.equal(S.heldByServer(), 2);
  assert.ok(sent.at(-1).tasks.some((x) => x.id === via.id && x.deleted));
  nuovo = true;
  await S.syncAll();
  assert.equal(S.heldByServer(), 0);
  assert.deepEqual(sent.flatMap((b) => b.tasks).filter((x) => x.duration && !x.deleted).map((x) => [x.id, x.duration]).sort(), [[t.id, 45], [n.id, 2]].sort());
});

test('progetto eliminato: aspetta il ricorrente trattenuto che ne sta uscendo', async () => {
  let nuovo = false, failAfter = Infinity, requests = 0;
  const reply = () => {
    assert.ok(++requests <= failAfter, 'richiesta vuota ripetuta');
    return nuovo ? { order: 1, rrule: 1 } : { order: 1 };
  };
  const p = { id: 'proj-0001', name: 'P', color: '#2f6f9f', updated_at: 5, role: 'owner' }, q = { id: 'proj-0002', name: 'Q', color: '#2f6f9f', updated_at: 5, role: 'owner' };
  const { S, sent } = avvia({ reply, dati: { ...dati([{ id: 'task-0001', project_id: p.id, due_date: oggi, repeat: 'FREQ=DAILY' }]), projects: { [p.id]: p, [q.id]: q } } });
  await S.sync();
  S.saveTask({ id: 'task-0001', project_id: q.id });
  S.deleteProject(p.id);
  await S.sync();
  assert.ok(!sent.some((b) => b.projects.some((x) => x.deleted)));
  failAfter = requests + 1;
  await S.syncAll();
  failAfter = Infinity;
  nuovo = true;
  for (let i = 0; i < 4; i++) await S.sync();
  const iTask = sent.findIndex((b) => b.tasks.some((x) => x.id === 'task-0001')), iDel = sent.findIndex((b) => b.projects.some((x) => x.deleted));
  assert.ok(iTask >= 0 && iDel > iTask, `task ${iTask}, progetto ${iDel}`);
});

test('cambio di server, verso uno che non conosce le RRULE: il ricorrente aspetta con i sottotask, non gira a vuoto, e poi parte come nuovo', async () => {
  let nuovo = false;
  const reply = (body) => {
    if (body.link) return { me: 1, ids: {}, people: {}, absent: {}, vacant: { projects: body.projects.map((x) => x[0]), tasks: body.tasks.map((x) => x[0]) }, seen: {} };
    return { me: 1, order: 1, ...(nuovo && { rrule: 1 }) };
  };
  const r = { id: 'task-0001', due_date: oggi, repeat: 'FREQ=DAILY' }, k = { id: 'task-0002', parent_id: 'task-0001' }, n = { id: 'task-0003' };
  // La base viene dal server di prima: qui la riga non c'è.
  const { S, sent } = avvia({ reply, dati: dati([r, k, n], { rrule: 1, base: { tasks: { 'task-0001': { ...r, title: 'Prima', updated_at: 4 } } }, dirty: { tasks: { 'task-0001': 1 } } }) });
  const invii = () => sent.filter((b) => 'since' in b);
  S.setServer({ url: 'http://altro.esempio', token: 'x' });
  await S.syncAll();
  assert.deepEqual(invii().flatMap((b) => b.tasks.map((x) => x.id)), ['task-0003']);
  assert.equal(S.heldByServer() >= 1, true);
  assert.equal(S.server().linking, undefined);
  const prima = sent.length;
  await S.syncAll();
  assert.equal(sent.length, prima + 1, 'un giro solo');
  nuovo = true;
  await S.syncAll();
  const righe = invii().flatMap((b) => b.tasks).slice(1);
  assert.deepEqual(righe.map((x) => x.id), ['task-0001', 'task-0002']);
  assert.equal(righe[0]._base, null);
});

test('compressione e ordine personale aspettano il primo invio della riga trattenuta', async () => {
  let nuovo = false;
  const { S, sent } = avvia({ reply: () => ({ order: 1, rrule: nuovo ? 1 : 0, collapsed: [], task_order: [] }) });
  await S.sync();
  const r = S.saveTask({ title: 'R', due_date: oggi, repeat: 'FREQ=DAILY' });
  const n = S.saveTask({ title: 'N', due_date: oggi });
  for (const t of [r, n]) S.setCollapsed(t.id, true);
  S.reorder('today', [r.id, n.id], r.id, 0);
  await S.syncAll();
  assert.deepEqual(sent.at(-1).collapsed.map((x) => x.task_id), [n.id]);
  assert.deepEqual(sent.at(-1).task_order.map((x) => x.task_id), [n.id]);
  nuovo = true;
  await S.syncAll();
  assert.deepEqual(sent.at(-1).tasks.map((x) => x.id), [r.id]);
  assert.deepEqual(sent.at(-1).collapsed.map((x) => x.task_id), [r.id]);
  assert.deepEqual(sent.at(-1).task_order.map((x) => x.task_id), [r.id]);
});

test('testo in blocco: quello che non si sa riscrivere resta com\'è', () => {
  const t = (x) => ({ id: 'aaaaaaaa-1', title: 'T', status: 'todo', due_date: '2026-12-16', due_time: null, remind: 'none', remind_offset: 0, priority: 0, project_id: null, ...x });
  const same = (x, testo) => {
    const line = Bulk.format([t(x)]);
    assert.ok(testo ? line.includes(testo) : !/ogni|feriali/.test(line), line);
    return Bulk.plan(line, { tasks: [t(x)], projects: [], parse });
  };
  for (const [x, testo] of [[{ repeat: 'FREQ=WEEKLY' }, 'ogni settimana'], [{ repeat: 'FREQ=MONTHLY' }, 'ogni mese'], [{ repeat: 'FREQ=WEEKLY;BYDAY=WE' }, 'ogni mercoledì'], [{ repeat: 'FREQ=WEEKLY;BYDAY=FR' }, 'ogni venerdì'], [{ repeat: M.WEEKDAYS }, 'giorni feriali'], [{ repeat: 'FREQ=MONTHLY;INTERVAL=3' }, 'ogni 3 mesi'],
    [{ repeat: 'FREQ=MONTHLY;BYDAY=1MO' }, null], [{ repeat: 'FREQ=MONTHLY;BYMONTHDAY=20' }, null], [{ repeat: 'FREQ=DAILY', repeat_from: 'completion' }, null], [{ repeat: M.WEEKDAYS, repeat_step: 3 }, null]]) {
    const r = same(x, testo);
    assert.deepEqual(r.items.map((i) => [i.type, i.changes]), [['same', []]], x.repeat);
  }
  for (const [attrs, testo] of [[{ repeat: M.WEEKDAYS, repeat_step: 3 }, 'giorni feriali'], [{ repeat: 'FREQ=DAILY', repeat_from: 'completion' }, 'ogni giorno']]) {
    const task = t(attrs), line = Bulk.format([task]).replace(' |', ' | ' + testo);
    const item = Bulk.plan(line, { tasks: [task], projects: [], parse }).items[0];
    assert.equal(item.type, 'edit');
    assert.equal(item.fields.repeat, task.repeat);
    assert.deepEqual([item.fields.repeat_from, item.fields.repeat_step], [null, null]);
  }
});

test('copia: un file nel formato 2 si legge con le ricorrenze convertite; registro leggibile', async () => {
  assert.equal(Backup.FORMAT, 5);
  const S = avvia().S; S.start();
  S.saveTask({ title: 'R', due_date: '2026-12-16', repeat: 'FREQ=WEEKLY;INTERVAL=4', repeat_from: 'completion', repeat_text: 'ogni! 4 settimane' });
  const out = await Backup.exportAll(S), doc = await Backup.read(out.blob);
  assert.deepEqual([doc.format, doc.tasks[0].repeat_from, doc.tasks[0].repeat_text], [5, 'completion', 'ogni! 4 settimane']);
  const clean = (r) => Object.fromEntries(Object.entries(Backup.SCHEMA.tasks).filter(([k]) => /^repeat/.test(k)).map(([k, f]) => [k, f(r[k], r)]));
  assert.deepEqual(clean({ repeat: 'weekly', due_date: '2026-12-16' }), { repeat: 'FREQ=WEEKLY', repeat_from: null, repeat_step: null, repeat_text: null });
  assert.equal(Activity.value('repeat', 'FREQ=WEEKLY;BYDAY=WE'), 'ogni settimana il mercoledì');
  assert.equal(Activity.value('repeat', 'weekly'), 'ogni settimana');
});

test('Todoist API: conserva data prevista, regola, conteggio feriale e frase nello store', () => {
  const S = avvia().S;
  const cases = [
    ['Dal completamento', 'every! 3 workdays starting 2026-12-19 until December 31', '2026-12-28T09:30:00'],
    ['Intervallo feriale', 'every 2 workdays', '2026-12-18'],
    ['Forma esclusa', 'every day for 3 weeks', '2026-12-17'],
    ['Fine ignota', 'ogni giorno per 3 settimane', '2026-12-17'],
  ];
  const result = Import.fromApi({ tasks: cases.map(([content, string, date], id) => ({
    id, content, description: 'Nota esistente', due: { is_recurring: true, string, date },
  })) });
  S.importTodoist(result);
  const items = Object.fromEntries(S.tasks().map((t) => [t.title, t]));
  const done = items['Dal completamento'];
  assert.deepEqual([done.due_date, done.due_time, done.repeat, done.repeat_from, done.repeat_step, done.repeat_text],
    ['2026-12-28', '09:30', M.WEEKDAYS + ';UNTIL=20261231', 'completion', 3, cases[0][1]]);
  assert.equal(items['Intervallo feriale'].repeat_step, 2);
  assert.equal(items['Intervallo feriale'].repeat_from, null);
  // «per 3 settimane» si conta dall'inizio della serie, che qui non si sa.
  assert.deepEqual([items['Fine ignota'].due_date, items['Fine ignota'].repeat], ['2026-12-17', 'none']);
  const unsupported = items['Forma esclusa'];
  assert.deepEqual([unsupported.due_date, unsupported.repeat, unsupported.notes],
    ['2026-12-17', 'none', 'Nota esistente\n\nRicorrenza originale: every day for 3 weeks']);
});

test('Todoist CSV: riconosce le forme ammesse per intero senza confondere fine e prima volta', () => {
  const phrases = [
    ['every 3 workdays from December 20 until December 31', '2026-12-21', M.WEEKDAYS + ';UNTIL=20261231'],
    ['every 2 weeks on Monday and Thursday', '2026-12-17', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH'],
    ['every last Friday of March', '2027-03-26', 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1FR'],
    ['ogni 15 del mese', '2027-01-15', 'FREQ=MONTHLY;BYMONTHDAY=15'],
    ['every 2 hours', null, 'none'],
  ];
  const csv = 'TYPE,CONTENT,DATE\n' + phrases.map(([phrase], i) => `task,T${i},"${phrase}"`).join('\n');
  const { tasks } = Import.fromCsv(csv, 'Lavoro', { now: new Date(2026, 11, 16) });
  assert.deepEqual(tasks.map(({ due_date, repeat }) => [due_date, repeat]), phrases.map(([, date, rule]) => [date, rule]));
  assert.equal(tasks[0].repeat_step, 3);
  assert.equal(tasks[3].repeat_text, phrases[3][0]);
  assert.equal(tasks[4].notes, 'Ricorrenza originale: every 2 hours');
});
test('Todoist CSV: la fine scritta «finale» e i giorni già passati non si perdono', () => {
  const rows = [
    ['ogni giorno finale 20 gen 2027', 'it', '2026-12-16', null, 'FREQ=DAILY;UNTIL=20270120'],
    ['ogni giorno finale 2027-01-20', 'it', '2026-12-16', null, 'FREQ=DAILY;UNTIL=20270120'],
    ['every day ending 2027-01-20', 'en', '2026-12-16', null, 'FREQ=DAILY;UNTIL=20270120'],
    ['every! 2 weeks ending 2027-03-01', 'en', '2026-12-16', null, 'FREQ=WEEKLY;INTERVAL=2;UNTIL=20270301'],
    ['5 days ago', 'en', '2026-12-11', null, 'none'], ['yesterday at 09:00', 'en', '2026-12-15', '09:00', 'none'],
    ['20 giorni fa', 'it', '2026-11-26', null, 'none'], ['ieri alle 9', 'it', '2026-12-15', '09:00', 'none'],
  ];
  const csv = 'TYPE,CONTENT,DATE,DATE_LANG\n' + rows.map(([d, l], i) => `task,T${i},${d},${l}`).join('\n');
  const { tasks } = Import.fromCsv(csv, 'Lavoro', { now: new Date(2026, 11, 16), parse });
  assert.deepEqual(tasks.map((t) => [t.due_date, t.due_time, t.repeat]), rows.map((r) => r.slice(2)));
  assert.equal(tasks[0].repeat_text, 'ogni giorno fino al 20 gen 2027');
});
