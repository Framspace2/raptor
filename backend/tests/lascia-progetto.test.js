// Chi è tolto da un progetto non vede né cambia più quello che vi aveva creato
// (#160); «Fatto» e «Tra 10 min» valgono per chi può modificare il task (#161);
// patchTask e linkWrite scrivono tutto o niente (#204).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-lascia-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');

let server, base, A, B, anna, bruno;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function login(username) {
  let cookie = '';
  const c = async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.headers.get('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  assert.equal((await c('/api/login', { body: { username, password: 'password-lunga' } })).status, 200);
  return c;
}
const sync = async (c, since = 0, x = {}) => (await c('/api/sync', { body: { since, ...x } })).json;
const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const vive = (s, k) => s[k].filter((x) => !x.deleted).map((x) => x.id).sort();
const ruolo = (role) => db.shareProject(anna, 'la-proj-1', bruno, role);
let now = Date.now();

test('preparazione', async () => {
  for (const u of ['anna', 'bruno']) db.createUser({ username: u, password: 'password-lunga' });
  [anna, bruno] = ['anna', 'bruno'].map((u) => db.getUserByUsername(u).id);
  A = await login('anna'); B = await login('bruno');
  await sync(A, 0, { projects: [{ id: 'la-proj-1', name: 'Cantiere', updated_at: now }] });
  ruolo('write');
  await sync(B, 0, { tasks: [{ id: 'la-task-1', title: 'Di Bruno', project_id: 'la-proj-1', updated_at: now }, { id: 'la-task-2', title: 'Privato', updated_at: now }],
    events: [{ id: 'la-event-1', title: 'Riunione', project_id: 'la-proj-1', start_date: '2027-01-10', updated_at: now }] });
});

test('sola lettura: anche il creatore riceve 403 da «Fatto» e «Tra 10 min»', async () => {
  ruolo('read');
  for (const a of ['done', 'snooze']) assert.equal((await B(`/api/tasks/la-task-1/${a}`, { body: {} })).status, 403);
  assert.equal(riga('tasks', 'la-task-1').status, 'todo');
  ruolo('write');
});

test('tolto dal progetto: niente lettura, scrittura, sync e calendario', async () => {
  const since = (await sync(B)).rev;
  db.unshareProject('la-proj-1', bruno);
  const s = await sync(B, since);
  for (const [k, id] of [['projects', 'la-proj-1'], ['tasks', 'la-task-1'], ['events', 'la-event-1']]) assert.equal(s[k].find((x) => x.id === id)?.deleted, 1, id);
  const tutto = await sync(B);
  assert.deepEqual([vive(tutto, 'tasks'), vive(tutto, 'events')], [['la-task-2'], []]);
  db.addComment(anna, 'la-task-1', 'solo per chi è rimasto');
  assert.deepEqual((await B('/api/tasks/la-task-1/comments')).json.comments, []);
  assert.equal((await B('/api/tasks/la-task-1/comments', { body: { body: 'ci sono ancora' } })).status, 404);
  assert.equal((await B('/api/tasks/la-task-1/done', { body: {} })).status, 404);
  await sync(B, s.rev, { tasks: [{ id: 'la-task-1', title: 'riscritto', project_id: null, updated_at: now + 1000 }],
    events: [{ id: 'la-event-1', title: 'riscritto', project_id: null, start_date: '2027-01-10', updated_at: now + 1000 }] });
  assert.deepEqual([riga('tasks', 'la-task-1').title, riga('events', 'la-event-1').title], ['Di Bruno', 'Riunione']);
  assert.ok(!db.calendarRows(bruno, true).events.length);
  // ad Anna resta tutto
  const a = await sync(A);
  assert.deepEqual([vive(a, 'tasks'), vive(a, 'events')], [['la-task-1'], ['la-event-1']]);
});

test('rientra e lo rivede; progetto eliminato: il task è del proprietario', async () => {
  ruolo('write');
  assert.ok(vive(await sync(B), 'tasks').includes('la-task-1'));
  db.unshareProject('la-proj-1', bruno);
  await sync(A, 0, { projects: [{ id: 'la-proj-9', name: 'Da eliminare', updated_at: now }] });
  db.shareProject(anna, 'la-proj-9', bruno, 'write');
  await sync(B, 0, { tasks: [{ id: 'la-task-9', title: 'Altro', project_id: 'la-proj-9', updated_at: now }] });
  db.unshareProject('la-proj-9', bruno);
  await sync(A, 0, { projects: [{ id: 'la-proj-9', name: 'Da eliminare', deleted: 1, updated_at: now + 2000 }] });
  assert.equal(riga('tasks', 'la-task-9').user_id, anna);
  assert.ok(!vive(await sync(B), 'tasks').includes('la-task-9'));
});

test('tolto dal team: stessa regola', async () => {
  const team = db.createTeam(anna, { name: 'Officina' });
  db.addTeamMember(team.id, bruno);
  db.shareProjectTeam(anna, 'la-proj-1', team.id, 'write');
  await sync(B, 0, { tasks: [{ id: 'la-task-3', title: 'Dal team', project_id: 'la-proj-1', updated_at: now }] });
  db.removeTeamMember(team.id, bruno);
  assert.equal(riga('tasks', 'la-task-3').user_id, anna);
  assert.deepEqual(vive(await sync(B), 'tasks'), ['la-task-2']);
});

test('chi era già uscito si sistema all’avvio, una volta sola', async () => {
  db.raw.prepare('UPDATE tasks SET user_id = ? WHERE id = ?').run(bruno, 'la-task-1');
  // prima della riparazione i permessi valgono già
  assert.ok(!db.canAccessTask(bruno, 'la-task-1') && !db.canEditTask(bruno, 'la-task-1'));
  const since = (await sync(B)).rev;
  assert.equal(db.repairLeft(), 1);
  assert.equal(db.repairLeft(), 0);
  assert.equal(riga('tasks', 'la-task-1').user_id, anna);
  assert.equal((await sync(B, since)).tasks.find((t) => t.id === 'la-task-1')?.deleted, 1);
  assert.equal(riga('tasks', 'la-task-2').user_id, bruno);
  const elenco = db.raw.prepare("SELECT value FROM settings WHERE key LIKE 'uscite:%'").all().flatMap((x) => JSON.parse(x.value));
  assert.deepEqual(elenco, [{ user: bruno, project: 'la-proj-1', owner: anna, tasks: ['la-task-1'], events: [] }]);
});

test('l’assegnatario completa e posticipa un task creato da altri, sottotask compresi', async () => {
  ruolo('write');
  await sync(A, 0, { tasks: [{ id: 'la-task-4', title: 'Assegnato', project_id: 'la-proj-1', assignees: [bruno], due_date: '2027-01-10', updated_at: now },
    { id: 'la-task-5', title: 'Sotto', parent_id: 'la-task-4', project_id: 'la-proj-1', updated_at: now }] });
  let r = await B('/api/tasks/la-task-4/snooze', { body: { minutes: 10 } });
  assert.equal(r.status, 200);
  assert.ok(r.json.task.remind_at > Date.now());
  r = await B('/api/tasks/la-task-4/done', { body: {} });
  assert.deepEqual([r.status, r.json.task.status], [200, 'done']);
  assert.equal(riga('tasks', 'la-task-4').user_id, anna);
  assert.equal(riga('tasks', 'la-task-5').status, 'done');
});

// Anna: Madre, condivisa con Bruno. Bruno: Figlio, dentro Madre, con task di tutti e due.
async function famiglia(n) {
  const [madre, figlio, ta, tb, sotto] = ['madre', 'figlio', 'annat', 'bruno', 'sotto'].map((x) => `la-${x}-${n}`);
  await sync(A, 0, { projects: [{ id: madre, name: 'Madre', updated_at: now }] });
  db.shareProject(anna, madre, bruno, 'write');
  await sync(B, 0, { projects: [{ id: figlio, name: 'Figlio', parent_id: madre, updated_at: now }], tasks: [{ id: tb, title: 'Di Bruno', project_id: figlio, updated_at: now }] });
  await sync(A, 0, { tasks: [{ id: ta, title: 'Di Anna', project_id: figlio, updated_at: now }] });
  await sync(B, 0, { tasks: [{ id: sotto, title: 'Sotto', project_id: figlio, parent_id: ta, updated_at: now }] });
  return { madre, figlio, ta, tb, sotto };
}
test('la madre viene eliminata: con lei il sottoprogetto e i task di tutti (ADR 0003)', async () => {
  const f = await famiglia('eliminata');
  await sync(A, 0, { projects: [{ id: f.madre, name: 'Madre', deleted: 1, updated_at: now + 5000 }] });
  assert.equal(riga('projects', f.figlio).deleted, 1);
  assert.deepEqual([f.ta, f.tb, f.sotto].map((id) => [riga('tasks', id).deleted]), [[1], [1], [1]]);
});
for (const [nome, fai] of [
  ['il sottoprogetto esce dalla madre', (f) => sync(B, 0, { projects: [{ id: f.figlio, name: 'Figlio', parent_id: null, updated_at: now + 5000 }] })],
]) test(`${nome}: il proprietario della madre si riprende i suoi task`, async () => {
  const f = await famiglia(nome.length);
  const since = [(await sync(A)).rev, (await sync(B)).rev];
  const file = db.addAttachment(bruno, f.ta, { name: 'foto', mime: 'image/png', data: Buffer.from('x') });
  await fai(f);
  assert.equal(riga('attachments', file.id).user_id, anna);
  const mio = riga('tasks', f.ta);
  assert.deepEqual([mio.user_id, mio.project_id], [anna, null]);
  assert.deepEqual([riga('tasks', f.tb).user_id, riga('tasks', f.tb).project_id], [bruno, f.figlio]);
  assert.deepEqual([riga('tasks', f.sotto).project_id, riga('tasks', f.sotto).parent_id], [f.figlio, null]);
  assert.ok(vive(await sync(A), 'tasks').includes(f.ta));
  assert.equal((await sync(B, since[1])).tasks.find((t) => t.id === f.ta)?.deleted, 1);
  assert.equal((await sync(A, since[0])).tasks.find((t) => t.id === f.tb)?.deleted, 1);
});

test('un membro semplice lascia i suoi task anche se il progetto esce dalla madre', async () => {
  const f = await famiglia(99);
  await sync(A, 0, { projects: [{ id: 'la-propr-1', name: 'Di Anna', parent_id: f.madre, updated_at: now }] });
  await sync(B, 0, { tasks: [{ id: 'la-membro-1', title: 'x', project_id: 'la-propr-1', updated_at: now }] });
  await sync(A, 0, { projects: [{ id: 'la-propr-1', name: 'Di Anna', parent_id: null, updated_at: now + 5000 }] });
  assert.deepEqual([riga('tasks', 'la-membro-1').user_id, riga('tasks', 'la-membro-1').project_id], [anna, 'la-propr-1']);
});

test('gli allegati di chi era già uscito restano al progetto', () => {
  const a = db.addAttachment(bruno, 'la-task-1', { name: 'foto', mime: 'image/png', data: Buffer.from('x') });
  db.unshareProject('la-proj-1', bruno);
  db.raw.prepare('UPDATE attachments SET user_id = ? WHERE id = ?').run(bruno, a.id);
  assert.equal(db.repairLeft(), 1);
  assert.equal(riga('attachments', a.id).user_id, anna);
});

test('errore a metà: patchTask e linkWrite non lasciano nulla', async () => {
  ruolo('write'); // lo storico si scrive solo nei progetti condivisi
  const link = db.linkByToken(db.createLink(anna, 'la-proj-1', { role: 'write', name: 'Ospite' }));
  const avvisi = [];
  db.onChange((e) => avvisi.push(e.event));
  const quanti = () => db.raw.prepare('SELECT count(*) n FROM tasks').get().n;
  const prima = quanti();
  db.raw.exec("CREATE TRIGGER rotto BEFORE INSERT ON activity BEGIN SELECT RAISE(ABORT, 'rotto'); END");
  try {
    assert.throws(() => db.patchTask(anna, 'la-task-1', { title: 'a metà' }), /rotto/);
    assert.throws(() => db.linkWrite(link, { title: 'a metà' }), /rotto/);
  } finally { db.raw.exec('DROP TRIGGER rotto'); }
  assert.equal(riga('tasks', 'la-task-1').title, 'Di Bruno');
  assert.equal(quanti(), prima);
  // i webhook partono solo dopo il commit
  assert.throws(() => db.inTx(() => { db.patchTask(anna, 'la-task-1', { title: 'annullato' }); throw new Error('dopo'); }), /dopo/);
  assert.deepEqual(avvisi, []);
  db.patchTask(anna, 'la-task-1', { title: 'riuscito' });
  assert.deepEqual(avvisi, ['task.updated']);
});
