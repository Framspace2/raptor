// Gestione dei progetti: archivio, cestino (30 giorni), stato e obiettivo,
// preferenze per utente (preferiti, sottoprogetti chiusi, viste) e permessi.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-pj-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function as(userId, bearer = db.createDevice(userId, 'test')) {
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { Authorization: 'Bearer ' + bearer, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
const now = Date.now();
let anna, bruno, carla, A, B, C;

test('preparazione: progetti, sottoprogetti, task', async () => {
  for (const u of ['anna', 'bruno', 'carla']) db.createUser({ username: u, password: 'password-lunga' });
  [anna, bruno, carla] = ['anna', 'bruno', 'carla'].map((u) => db.getUserByUsername(u).id);
  A = as(anna); B = as(bruno); C = as(carla);
  const r = await A('/api/sync', { body: { since: 0,
    projects: [{ id: 'pj-casa-0001', name: 'Casa', updated_at: now }, { id: 'pj-bagno-001', name: 'Bagno', parent_id: 'pj-casa-0001', updated_at: now },
      { id: 'pj-lavoro-01', name: 'Lavoro', updated_at: now }],
    tasks: [{ id: 'pj-t-casa-01', title: 'Tinteggiare', project_id: 'pj-casa-0001', due_date: '2026-12-10', updated_at: now },
      { id: 'pj-t-bagno-1', title: 'Piastrelle', project_id: 'pj-bagno-001', due_date: '2026-12-11', updated_at: now },
      { id: 'pj-t-lav-001', title: 'Backup', project_id: 'pj-lavoro-01', due_date: '2026-12-12', updated_at: now }] } });
  assert.equal(r.status, 200);
});

test('stato, obiettivo e descrizione: puliti e salvati', async () => {
  const r = await A('/api/sync', { body: { since: 0, projects: [{ id: 'pj-lavoro-01', name: 'Lavoro', status: 'run', target_date: '2027-01-31', description: 'Ufficio', updated_at: now + 1 },
    { id: 'pj-casa-0001', name: 'Casa', status: 'boh', target_date: 'domani', updated_at: now + 1 }] } });
  const lav = r.json.projects.find((p) => p.id === 'pj-lavoro-01'), casa = r.json.projects.find((p) => p.id === 'pj-casa-0001');
  assert.equal(lav.status, 'run');
  assert.equal(lav.target_date, '2027-01-31');
  assert.equal(lav.description, 'Ufficio');
  assert.equal(casa.status, null);
  assert.equal(casa.target_date, null);
});

test('archiviato: resta nel sync (per ripristinarlo) ma sparisce da calendario e API', async () => {
  const key = db.createApiKey(anna, { name: 'test' });
  const V = as(anna, key);
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'pj-casa-0001', name: 'Casa', archived_at: now + 2, updated_at: now + 2 },
    { id: 'pj-bagno-001', name: 'Bagno', parent_id: 'pj-casa-0001', archived_at: now + 2, updated_at: now + 2 }] } });
  const s = (await A('/api/sync', { body: { since: 0 } })).json;
  assert.ok(s.projects.find((p) => p.id === 'pj-casa-0001').archived_at);
  assert.ok(s.tasks.some((t) => t.id === 'pj-t-casa-01'));
  const cal = db.calendarRows(anna);
  assert.ok(!cal.tasks.some((t) => t.id === 'pj-t-casa-01' || t.id === 'pj-t-bagno-1'));
  assert.ok(cal.tasks.some((t) => t.id === 'pj-t-lav-001'));
  assert.ok(!cal.projects.some((p) => p.id === 'pj-casa-0001'));
  const v = (await V('/api/v1/projects')).json.projects;
  assert.equal(v.find((p) => p.id === 'pj-casa-0001').archived, true);
  assert.equal(v.find((p) => p.id === 'pj-lavoro-01').status, 'run');
  // Ripristino
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'pj-casa-0001', name: 'Casa', archived_at: null, updated_at: now + 3 },
    { id: 'pj-bagno-001', name: 'Bagno', parent_id: 'pj-casa-0001', archived_at: null, updated_at: now + 3 }] } });
  assert.ok(db.calendarRows(anna).tasks.some((t) => t.id === 'pj-t-bagno-1'));
});

test('cestino: nascosto dall\'API, dopo 30 giorni cancellato con sottoprogetti e task', async () => {
  const V = as(anna, db.createApiKey(anna, { name: 'test2' }));
  const old = now - 31 * 86400000;
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'pj-casa-0001', name: 'Casa', trashed_at: old, updated_at: now + 4 },
    { id: 'pj-bagno-001', name: 'Bagno', parent_id: 'pj-casa-0001', trashed_at: old, updated_at: now + 4 },
    { id: 'pj-lavoro-01', name: 'Lavoro', trashed_at: now, updated_at: now + 4 }] } });
  const v = (await V('/api/v1/projects')).json.projects;
  assert.ok(!v.some((p) => p.id === 'pj-casa-0001' || p.id === 'pj-lavoro-01'));
  const vt = (await V('/api/v1/tasks')).json.tasks;
  assert.ok(!vt.some((t) => t.id === 'pj-t-casa-01'));
  const s0 = (await A('/api/sync', { body: { since: 0 } })).json;
  assert.ok(db.purgeTrash() >= 4);
  const s = (await A('/api/sync', { body: { since: s0.rev } })).json;
  // I dispositivi ricevono la cancellazione col sync successivo.
  const gone = new Set([...(s.projects || []).filter((p) => p.deleted).map((p) => p.id), ...(s.deleted?.projects || [])]);
  assert.ok(gone.has('pj-casa-0001') && gone.has('pj-bagno-001'), JSON.stringify(Object.keys(s)));
  assert.equal(db.raw.prepare('SELECT deleted FROM tasks WHERE id = ?').get('pj-t-bagno-1').deleted, 1);
  // Nel cestino da meno di 30 giorni: resta.
  assert.equal(db.raw.prepare('SELECT deleted FROM projects WHERE id = ?').get('pj-lavoro-01').deleted, 0);
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'pj-lavoro-01', name: 'Lavoro', status: 'run', trashed_at: null, updated_at: now + 5 }] } });
});

test('cestino: dopo 30 giorni il sottoprogetto di un altro sale in cima, con i suoi task', async () => {
  const mia = 'pj-mamma-001', sua = 'pj-altrui-01', put = (c, body) => c('/api/sync', { body: { since: 0, order: 1, ...body } });
  await put(A, { projects: [{ id: mia, name: 'Madre', updated_at: now }] });
  await A(`/api/projects/${mia}/members`, { body: { username: 'bruno', role: 'write' } });
  await put(B, { projects: [{ id: sua, name: 'Di Bruno', updated_at: now }], tasks: [{ id: 'pj-t-bruno1', title: 'B', project_id: sua, updated_at: now }] });
  db.raw.prepare('UPDATE projects SET parent_id = ? WHERE id = ?').run(mia, sua);
  await put(A, { projects: [{ id: mia, name: 'Madre', trashed_at: now - 31 * 86400000, updated_at: now + 5 }] });
  db.purgeTrash();
  const get = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
  assert.deepEqual([get('projects', mia).deleted, get('projects', sua).deleted, get('projects', sua).parent_id, get('tasks', 'pj-t-bruno1').deleted], [1, 0, null, 0]);
  const s = (await put(B, {})).json;
  assert.ok(s.projects.some((p) => p.id === sua && !p.deleted) && s.tasks.some((t) => t.id === 'pj-t-bruno1' && !t.deleted));
});

test('permessi: scrittura non archivia, admin sì ma non cestina, il proprietario sì', async () => {
  await A('/api/projects/pj-lavoro-01/members', { body: { username: 'bruno', role: 'write' } });
  await A('/api/projects/pj-lavoro-01/members', { body: { username: 'carla', role: 'admin' } });
  const row = () => db.raw.prepare('SELECT * FROM projects WHERE id = ?').get('pj-lavoro-01');
  await B('/api/sync', { body: { since: 0, projects: [{ id: 'pj-lavoro-01', name: 'Mio', status: 'pause', archived_at: now + 6, trashed_at: now + 6, updated_at: now + 6 }] } });
  assert.equal(row().name, 'Lavoro');
  assert.equal(row().status, 'run');
  assert.equal(row().archived_at, null);
  assert.equal(row().trashed_at, null);
  await C('/api/sync', { body: { since: 0, projects: [{ id: 'pj-lavoro-01', name: 'Lavoro', status: 'done', archived_at: now + 7, trashed_at: now + 7, updated_at: now + 7 }] } });
  assert.equal(row().status, 'done');
  assert.equal(row().archived_at, now + 7);
  assert.equal(row().trashed_at, null);
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'pj-lavoro-01', name: 'Lavoro', archived_at: null, trashed_at: now + 8, updated_at: now + 8 }] } });
  assert.equal(row().trashed_at, now + 8);
});

test('preferenze per utente: viaggiano col sync, vince la più recente, si puliscono', async () => {
  let r = await A('/api/sync', { body: { since: 0, prefs: { fav: ['pj-lavoro-01', 'no', 'pj-lavoro-01'], closed: ['pj-casa-0001'], nosubs: [], views: { 'pj-lavoro-01': 'gantt', 'pj-casa-0001': 'boh' }, updated_at: 100 } } });
  assert.deepEqual(r.json.prefs.fav, ['pj-lavoro-01']);
  assert.deepEqual(r.json.prefs.views, { 'pj-lavoro-01': 'gantt' });
  r = await A('/api/sync', { body: { since: 0, prefs: { fav: [], updated_at: 50 } } });
  assert.deepEqual(r.json.prefs.fav, ['pj-lavoro-01'], 'una più vecchia non sovrascrive');
  r = await A('/api/sync', { body: { since: 0 } });
  assert.equal(r.json.prefs.updated_at, 100);
  // Ognuno ha le sue.
  r = await B('/api/sync', { body: { since: 0 } });
  assert.deepEqual(r.json.prefs.fav, []);
});
