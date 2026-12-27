// Avviso di serie (#223): un task nuovo con un'ora avvisa a quell'ora.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-avviso-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 't.db'), SESSION_SECRET: 'x'.repeat(40), ALLOW_HTTP: 'true', TZ: 'Europe/Rome' });
const { app } = require('../server');
const db = require('../db');
const mail = require('../mail');
const M = require('../public/js/model.js');
const B = require('../public/js/bulk.js');
const { parse } = require('../public/js/parse.js');

let server, token, user;
const domani = () => M.addDays(M.today(), 1);
before(async () => {
  user = db.createUser({ username: 'anna', password: 'password-lunga' });
  mail.addSender(user.id, 'anna@example.test');
  token = db.createApiKey(user.id, { name: 'prova', scope: 'write' });
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
async function crea(body, url = '/api/v1/tasks') {
  const r = await fetch(`http://127.0.0.1:${server.address().port}${url}`, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json();
  assert.equal(r.status, 201, JSON.stringify(j));
  return url.endsWith('tasks') ? db.visibleTask(user.id, j.task.id) : j;
}

test('vale solo con data e ora, e se l’ora non è passata', () => {
  const now = new Date(2026, 11, 10, 10, 0).getTime();
  const d = (due_date, due_time) => M.defaultRemind({ due_date, due_time }, now);
  assert.equal(d('2026-12-10', '10:01'), 'notify');
  assert.equal(d('2026-12-10', '10:00'), 'none');
  assert.equal(d('2026-12-09', '23:00'), 'none');
  assert.equal(d('2026-12-11', null), 'none');
  assert.equal(d(null, '11:00'), 'none');
  for (const x of ['25:00', 'boh', 900]) assert.equal(d('2026-12-11', x), 'none');
});

test('senza una scelta, il promemoria di un task nuovo è quello della sezione, se ne ha uno (#255)', () => {
  const now = new Date(2026, 11, 10, 8, 0).getTime();
  const t = { due_date: '2026-12-10', due_time: '10:00' };
  const sezione = (rules) => ({ config: { rules } });
  assert.equal(M.newRemind(t, sezione({ remind: 'none' }), now), 'none');
  assert.equal(M.newRemind(t, sezione({ remind: 'alarm' }), now), 'alarm');
  assert.equal(M.newRemind({}, sezione({ remind: 'notify' }), now), 'notify');
  assert.equal(M.newRemind(t, sezione({ priority: 3 }), now), 'notify');
  assert.equal(M.newRemind(t, null, now), 'notify');
  assert.equal(M.newRemind({}, null, now), 'none');
});

test('API: dal testo e dai campi; un avviso scritto vince', async () => {
  let t = await crea({ text: 'domani alle 10 cose' });
  assert.deepEqual([t.title, t.remind, t.remind_offset, t.remind_at], ['Cose', 'notify', 0, M.computeRemindAt({ due_date: domani(), due_time: '10:00', remind: 'notify' })]);
  assert.equal((await crea({ title: 'Campi', due_date: domani(), due_time: '10:00' })).remind, 'notify');
  t = await crea({ text: 'domani alle 10 cose !30m prima!' });
  assert.deepEqual([t.remind, t.remind_offset], ['alarm', 30]);
  t = await crea({ text: 'domani cose' });
  assert.deepEqual([t.remind, t.remind_at], ['none', null]);
  t = await crea({ title: 'Passato', due_date: M.addDays(M.today(), -1), due_time: '10:00' });
  assert.deepEqual([t.remind, t.remind_at], ['none', null]);
});

test('la regola della sezione prevale sull’avviso di serie, non su quello scritto', async () => {
  const p = (await crea({ name: 'Lavoro' }, '/api/v1/projects')).project.id;
  const sezione = async (remind) => (await crea({ project_id: p, name: 'S-' + remind, config: { rules: { remind } } }, '/api/v1/sections')).section.id;
  const [nessuno, sveglia] = [await sezione('none'), await sezione('alarm')];
  const base = { text: 'domani alle 10 cose', project_id: p };
  assert.equal((await crea({ ...base, section_id: nessuno })).remind, 'none');
  assert.equal((await crea({ ...base, section_id: sveglia })).remind, 'alarm');
  assert.equal((await crea({ ...base, text: 'domani cose !10:00', section_id: nessuno })).remind, 'notify');
});

test('API: «remind: none» rifiuta l’avviso, anche contro la sezione', async () => {
  assert.equal((await crea({ text: 'domani alle 10 cose', remind: 'none' })).remind, 'none');
  const p = (await crea({ name: 'Casa' }, '/api/v1/projects')).project.id;
  const s = (await crea({ project_id: p, name: 'S', config: { rules: { remind: 'alarm' } } }, '/api/v1/sections')).section.id;
  assert.equal((await crea({ text: 'domani alle 10 cose', project_id: p, section_id: s, remind: 'none' })).remind, 'none');
  const senza = await crea({ title: 'Senza data', project_id: p, section_id: s, remind: 'none' });
  assert.deepEqual([senza.due_date, senza.remind], [null, 'none']);
});

test('ricorrente con la prima ora già passata: non avvisa subito, dalla volta dopo sì', async () => {
  const ieri = M.addDays(M.today(), -1);
  const t = await crea({ title: 'Pillola', due_date: ieri, due_time: '08:00', repeat: 'FREQ=DAILY' });
  assert.equal(t.remind, 'notify');
  assert.ok(t.reminded_at);
  assert.ok(!db.dueReminders(Date.now()).some((x) => x.task.id === t.id));
  const dopo = M.nextAfterDone(t);
  assert.equal(dopo.reminded_at, null);
  assert.equal(dopo.remind_at, M.computeRemindAt({ ...t, ...dopo }));
});

test('progetto condiviso: avvisa autore e assegnati', () => {
  const p = { role: 'owner', people: [{ id: 1 }, { id: 2 }] }, t = { created_by: 2, assignees: [3] };
  assert.deepEqual([1, 2, 3, null].map((me) => M.remindsMe(t, me, p)), [false, true, true, true]);
  assert.equal(M.remindsMe({ created_by: 9 }, 1, p), true, 'autore uscito: passa al proprietario');
  assert.equal(M.remindsMe({ created_by: 9 }, 2, { ...p, role: 'write' }), false);
  assert.equal(M.remindsMe({}, 1, null), true);
});

test('mail', () => {
  const da = (subject) => mail.taskFromMail({ from: { value: [{ address: 'anna@example.test' }] }, subject, text: '' }).task;
  assert.equal(da('domani alle 10 cose').remind, 'notify');
  assert.equal(da('domani cose').remind, 'none');
});

test('Scrivi in blocco: solo le righe nuove', () => {
  const now = new Date(2026, 11, 10, 8, 0);
  const vecchio = { id: 'aaaaaaaa-1', title: 'Vecchio', status: 'todo', due_date: '2026-12-12', due_time: '09:00', remind: 'none', remind_offset: 0, priority: 0, repeat: 'none', project_id: null, parent_id: null };
  const { items } = B.plan('domani alle 10 cose\ndomani cose\ndomani alle 10 cose !30m prima\n[ ] Vecchio | 2026-12-12 alle 09:00 {aaaaaaaa}', { parse, now, tasks: [vecchio] });
  assert.deepEqual(items.slice(0, 3).map((i) => M.newReminders(i.fields, 7, i.written, +now).map((r) => [r.type, r.offset_min])), [[['notify', 0]], [], [['notify', 30], ['notify', 0]]]);
  assert.equal(items[3].type, 'same');
  const [mod] = B.plan('Vecchio alle 11 {aaaaaaaa}', { parse, now, tasks: [vecchio] }).items;
  assert.ok(mod.type === 'edit' && !mod.changes.some((c) => c.f === 'remind'));
});

test('rifiutare l’avviso della sezione lascia il task senza data implicita', () => {
  const oggi = '2026-12-10', t = { due_date: null };
  const entra = (rules, explicit = []) => M.enterSection(t, { config: { rules } }, oggi, { explicit }).patch;
  assert.deepEqual(entra({ remind: 'alarm' }, ['remind']), {});
  assert.deepEqual(entra({ remind: 'alarm' }), { remind: 'alarm', due_date: oggi });
  assert.deepEqual(entra({ remind: 'alarm', due: 'tomorrow' }, ['remind']), { due_date: '2026-12-11' });
});

test('un avviso scritto all’ora prevale sulla regola della sezione', () => {
  const now = +new Date(2026, 11, 10, 8), t = { due_date: '2026-12-11', due_time: '15:00' };
  const rows = (type, offset_min, rule) => M.newReminders(t, 7, [{ type, offset_min }], now, rule).map((r) => [r.type, r.offset_min]);
  assert.deepEqual(rows('notify', 0, 'alarm'), [['notify', 0]]);
  assert.deepEqual(rows('alarm', 0, 'notify'), [['alarm', 0]]);
  assert.deepEqual(rows('notify', 30, 'alarm'), [['notify', 30], ['alarm', 0]]);
  assert.deepEqual(rows('notify', 30, 'none'), [['notify', 30]]);
  assert.deepEqual(rows('alarm', 0), [['alarm', 0], ['notify', 0]]);
});
