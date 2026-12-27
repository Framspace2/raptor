// API v1 senza il sync completo (#182): legge solo le righe che servono, ma
// vede esattamente quello che vedrebbe il sync.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-letture-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
const { app } = require('../server');
const db = require('../db');

let server, base, anna, bruno, full = 0;
const cookies = {};
before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
async function call(who, p, method = 'GET', body) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookies[who] || '' }, body: body && JSON.stringify(body) });
  if (res.headers.get('set-cookie')) cookies[who] = res.headers.get('set-cookie').split(';')[0];
  return { status: res.status, json: await res.json() };
}
const api = async (who, p, ...a) => (await call(who, `/api/v1${p}`, ...a)).json;
const ids = (rows) => rows.map((x) => x.id).sort();

test('l\'API vede quello che vede il sync: condivisi sì, cestino e altrui no', async () => {
  await call('anna', '/api/setup', 'POST', { username: 'anna', password: 'password-lunga' });
  db.createUser({ username: 'bruno', password: 'password-lunga' });
  await call('bruno', '/api/login', 'POST', { username: 'bruno', password: 'password-lunga' });
  [anna, bruno] = ['anna', 'bruno'].map((u) => db.getUserByUsername(u).id);
  const t = (id, more) => ({ id, title: id, updated_at: Date.now(), ...more });
  await call('anna', '/api/sync', 'POST', { since: 0, order: 1, rrule: 1,
    projects: [{ id: 'letture-casa', name: 'Casa' }, { id: 'letture-figlio', name: 'Figlio', parent_id: 'letture-casa' }, { id: 'letture-privato', name: 'Privato' }, { id: 'letture-cestino', name: 'Cestino', trashed_at: Date.now() }].map((p) => ({ ...p, updated_at: Date.now() })),
    sections: [{ id: 'letture-sez', project_id: 'letture-casa', name: 'Sezione', updated_at: Date.now() }],
    tasks: [t('letture-1', { project_id: 'letture-casa', labels: ['Urgente'] }), t('letture-2', { project_id: 'letture-casa', parent_id: 'letture-1' }), t('letture-3', { project_id: 'letture-casa', parent_id: 'letture-2' }),
      t('letture-4', { project_id: 'letture-figlio', deps: ['letture-2'] }), t('letture-5', { project_id: 'letture-privato', labels: ['segreta'] }), t('letture-6', { project_id: 'letture-cestino' })] });
  await call('anna', '/api/projects/letture-casa/members', 'POST', { username: 'bruno', role: 'write' });
  for (const [who, id] of [['anna', anna], ['bruno', bruno]]) {
    const s = db.changesSince(id, 0), projects = s.projects.filter((p) => !p.deleted && !p.trashed_at), seen = new Set(projects.map((p) => p.id));
    const tasks = s.tasks.filter((x) => !x.deleted && (!x.project_id || seen.has(x.project_id)));
    assert.deepEqual(ids((await api(who, '/tasks')).tasks), ids(tasks), who);
    assert.deepEqual(ids((await api(who, '/projects')).projects), ids(projects), who);
    assert.deepEqual(ids((await api(who, '/sections')).sections), ['letture-sez'], who);
  }
  assert.deepEqual(ids((await api('bruno', '/tasks')).tasks), ['letture-1', 'letture-2', 'letture-3', 'letture-4']);
  assert.deepEqual((await api('bruno', '/labels')).labels, ['Urgente']);
  for (const id of ['letture-5', 'letture-6']) assert.equal((await call('bruno', `/api/v1/tasks/${id}`)).status, 404, id);
  assert.equal((await call('anna', '/api/v1/tasks/letture-6')).status, 404);
  assert.deepEqual(ids((await api('anna', '/tasks?project_id=letture-casa&label=urgente')).tasks), ['letture-1']);
  assert.equal((await api('anna', '/tasks?project_id=letture-casa')).total, 4, 'con i sottoprogetti');
});

test('nessuna chiamata ricalcola il sync, e il ramo si muove intero', async () => {
  const real = db.changesSince;
  db.changesSince = (...a) => { full++; return real(...a); };
  try {
    const giu = (await call('bruno', '/api/v1/tasks', 'POST', { title: 'Penultimo', parent_id: 'letture-3' })).json.task;
    const fondo = (await call('bruno', '/api/v1/tasks', 'POST', { title: 'Ultimo livello', parent_id: giu.id })).json.task;
    assert.equal((await call('bruno', '/api/v1/tasks', 'POST', { title: 'Di troppo', parent_id: fondo.id })).status, 400);
    assert.equal((await call('bruno', '/api/v1/tasks/letture-1', 'PATCH', { parent_id: giu.id })).status, 400, 'niente giri');
    assert.equal((await call('bruno', '/api/v1/tasks', 'POST', { title: 'x', parent_id: 'letture-5' })).status, 404);
    await api('bruno', '/tasks/letture-1/done', 'POST', {});
    assert.equal((await api('bruno', `/tasks/${giu.id}`)).task.status, 'done');
    await api('bruno', `/tasks/${giu.id}`, 'PATCH', { status: 'todo' });
    assert.equal((await api('bruno', '/tasks/letture-1')).task.status, 'todo', 'si riaprono gli antenati');
    await api('bruno', '/tasks', 'POST', { text: 'domani chiama #Casa' });
    await api('bruno', '/tasks/letture-2', 'DELETE');
    assert.equal((await call('bruno', `/api/v1/tasks/${giu.id}`)).status, 404);
    assert.deepEqual(JSON.parse(db.raw.prepare("SELECT deps FROM tasks WHERE id = 'letture-4'").get().deps || '[]'), []);
    await api('bruno', '/tasks'); await api('bruno', '/labels'); await api('bruno', '/projects');
  } finally { db.changesSince = real; }
  assert.equal(full, 0);
});

test('POST /tasks: un repeat esplicito sostituisce tutta la ripetizione scritta in text', async () => {
  const r = await call('anna', '/api/v1/tasks', 'POST', { text: 'ogni! 3 giorni annaffia', repeat: 'FREQ=WEEKLY;BYDAY=MO' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.task.title, r.json.task.repeat, r.json.task.repeat_from, r.json.task.repeat_text], ['Annaffia', 'FREQ=WEEKLY;BYDAY=MO', null, null]);
});

test('POST /tasks: «!30m» avvisa fra 30 minuti, contati sulla data e l’ora definitive', async () => {
  const M = require('../public/js/model.js'), giorno = M.addDays(M.today(), 2);
  const riga = (id) => db.visibleTask(anna, id);
  const fra30 = (t) => Math.abs(M.computeRemindAt(t) - Date.now() - 30 * 60000) < 2 * 60000;
  for (const body of [{ text: 'dopodomani alle 15 riunione !30m' }, { text: 'riunione !30m', due_date: giorno, due_time: '15:00' }, { text: 'domani riunione !30m', due_date: giorno, due_time: '08:00' }]) {
    const t = riga((await call('anna', '/api/v1/tasks', 'POST', body)).json.task.id);
    assert.deepEqual([t.title, t.due_date, t.remind], ['Riunione', giorno, 'notify'], JSON.stringify(body));
    assert.ok(fra30(t), JSON.stringify(t));
  }
  // Il parser riconosce l'istante oltre il limite dell'anticipo. La v1 legge ancora solo l'avviso all'ora.
  const lontano = riga((await call('anna', '/api/v1/tasks', 'POST', { text: 'domani alle 9 riunione !30m', due_date: M.addDays(giorno, 60) })).json.task.id);
  assert.deepEqual([lontano.title, lontano.remind, lontano.remind_offset], ['Riunione', 'notify', 0]);
});

test('POST /tasks: «da» e un nome dopo la ripetizione, nel campo text (#252)', async () => {
  for (const [text, title, repeat] of [['Lezione ogni lunedì da Mario', 'Lezione da Mario', 'FREQ=WEEKLY;BYDAY=MO'],
    ['Affitto il 15 di ogni mese da Mario', 'Affitto da Mario', 'FREQ=MONTHLY;BYMONTHDAY=15'], ['Lezione ogni lunedì da domani', 'Lezione', 'FREQ=WEEKLY;BYDAY=MO']]) {
    const r = await call('anna', '/api/v1/tasks', 'POST', { text });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.task.title, r.json.task.repeat], [title, repeat], text);
  }
});

test('una richiesta che scrive più righe le scrive tutte o nessuna, e gli avvisi partono solo se è andata', async () => {
  const padre = (await api('anna', '/tasks', 'POST', { title: 'Padre' })).task;
  const figlio = (await api('anna', '/tasks', 'POST', { title: 'Figlio', parent_id: padre.id })).task;
  const stati = () => [padre.id, figlio.id].map((id) => { const t = db.raw.prepare('SELECT status, deleted FROM tasks WHERE id = ?').get(id); return `${t.status}/${t.deleted}`; });
  const vera = db.applyChanges, errori = console.error;
  console.error = () => {};
  try {
    for (const [p, method, body] of [['/done', 'POST', {}], ['', 'PATCH', { status: 'done' }], ['', 'DELETE']]) {
      let n = 0;
      db.applyChanges = (...a) => { if (++n === 2) throw new Error('disco pieno'); return vera(...a); };
      assert.equal((await call('anna', `/api/v1/tasks/${padre.id}${p}`, method, body)).status, 500);
      assert.deepEqual([method, n, ...stati()], [method, 2, 'todo/0', 'todo/0']);
    }
  } finally { db.applyChanges = vera; console.error = errori; }
  await api('anna', `/tasks/${padre.id}/done`, 'POST', {});
  assert.deepEqual(stati(), ['done/0', 'done/0']);
});
