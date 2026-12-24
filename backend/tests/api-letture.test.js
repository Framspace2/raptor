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
