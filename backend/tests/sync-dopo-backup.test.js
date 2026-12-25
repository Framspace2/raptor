// Il server torna a un suo Backup e i dispositivi hanno righe più recenti: un
// ritocco non deve riportare indietro gli altri campi (#209). Server vero, che si
// ferma e riparte sul database di prima.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-dopo-'));
Object.assign(process.env, { SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000' });
const M = require('../public/js/model.js');
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
const pause = (ms = 5) => new Promise((r) => setTimeout(r, ms));

let server, base, db;
async function boot(file) {
  if (server) { server.close(); server.closeAllConnections(); db.raw.close(); }
  process.env.DB_PATH = path.join(dir, file);
  const here = path.join(__dirname, '..') + path.sep;
  for (const k of Object.keys(require.cache)) if (k.startsWith(here) && !k.includes('node_modules') && !k.includes('public')) delete require.cache[k];
  const { app } = require('../server');
  db = require('../db');
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
}
before(async () => { fs.mkdirSync(path.join(dir, 'a')); await boot('a/raptor.db'); });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

function device(token) {
  const mem = new Map([['raptor.server', JSON.stringify({ url: 'https://raptor.test', token })]]);
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const window = { RaptorModel: M, RaptorPlan: require('../public/js/plan.js'), RaptorActivity: require('../public/js/activity.js'), RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, AbortController, crypto, fetch: (url, o) => fetch(url.replace('https://raptor.test', base), { ...o, signal: undefined }) });
  return window.RaptorStore;
}
const row = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);

test('dopo il ritorno a un Backup un ritocco non riporta indietro gli altri campi', async () => {
  db.createUser({ username: 'anna', password: 'password-lunga' });
  const uid = db.getUserByUsername('anna').id;
  const [S, O] = ['uno', 'due'].map((n) => device(db.createDevice(uid, n)));
  const [t, u, v] = ['Primo', 'Secondo', 'Terzo'].map((title) => S.saveTask({ title, notes: 'vecchie' }));
  await S.syncAll(); await O.syncAll();
  fs.mkdirSync(path.join(dir, 'b'));
  db.raw.prepare('VACUUM INTO ?').run(path.join(dir, 'b/raptor.db'));
  await pause();
  for (const x of [t, u]) S.saveTask({ id: x.id, notes: 'nuove', priority: 2 });
  await S.syncAll(); await O.syncAll(); await pause(20);

  await boot('b/raptor.db');
  assert.equal(row(t.id).notes, 'vecchie', 'preparazione');
  // Un altro scrive prima che questo dispositivo si faccia vivo: la sua riga arriva.
  const fresh = device(db.createDevice(uid, 'tre')); await fresh.syncAll();
  const added = fresh.saveTask({ title: 'Dopo il ritorno' }); await fresh.syncAll(); await pause();
  fresh.saveTask({ id: u.id, notes: 'scritte dopo il ritorno' }); await fresh.syncAll(); await pause();
  await S.syncAll();
  assert.equal(S.task(added.id)?.title, 'Dopo il ritorno');

  S.saveTask({ id: t.id, title: 'Ritoccato' }); await S.syncAll();
  assert.deepEqual([row(t.id).title, row(t.id).notes, row(t.id).priority, S.task(t.id).notes], ['Ritoccato', 'nuove', 2, 'nuove']);
  // Quello che è stato scritto dopo il ritorno non si copre.
  S.saveTask({ id: u.id, title: 'Anche questo' }); await S.syncAll();
  assert.deepEqual([row(u.id).title, row(u.id).notes], ['Anche questo', 'scritte dopo il ritorno']);
  // E dopo un altro riavvio si ricorda ancora.
  await pause(); await boot('b/raptor.db');
  await O.syncAll(); O.saveTask({ id: v.id, title: 'Terzo, ritoccato' }); await O.syncAll();
  assert.equal(row(v.id).notes, 'vecchie');
});

test('un riavvio normale non è un ritorno al Backup', async () => {
  await pause(20);
  const uid = db.getUserByUsername('anna').id, S = device(db.createDevice(uid, 'quattro'));
  const t = S.saveTask({ title: 'Normale' }); await S.syncAll();
  const marks = () => db.raw.prepare("SELECT key FROM settings WHERE key LIKE 'restored%'").all().length, was = marks();
  await pause(20); await boot('b/raptor.db');
  S.saveTask({ id: t.id, title: 'Normale 2' }); await S.syncAll();
  assert.equal(marks(), was);
});

// Un Backup in un'altra cartella, da cui il server riparte.
let copies = 0;
const backup = () => { const name = `copia${++copies}`; fs.mkdirSync(path.join(dir, name)); db.raw.prepare('VACUUM INTO ?').run(path.join(dir, name, 'raptor.db')); return name + '/raptor.db'; };
let file = 'b/raptor.db';
const restart = async (to = file) => { await pause(20); await boot(file = to); };
const link = (S, uid) => S.setServer({ url: 'https://raptor.test', token: db.createDevice(uid, 'telefono') });
const newcomer = (username) => { db.createUser({ username, password: 'password-lunga' }); return db.getUserByUsername(username).id; };

for (const known of [true, false]) test(`Backup, «Scollega» e ricollega: resta il lavoro più recente del telefono (${known ? 'ritorno riconosciuto' : 'Backup di una versione che non teneva le revisioni'})`, async () => {
  const uid = newcomer('bea' + known), S = device(db.createDevice(uid, 'telefono')), O = device(db.createDevice(uid, 'altro'));
  const [t, u, v] = ['Toccato', 'Non toccato', 'Riscritto'].map((title) => S.saveTask({ title, notes: 'vecchie' }));
  await S.syncAll(); await O.syncAll();
  const to = backup(); await pause();
  for (const x of [t, u, v]) S.saveTask({ id: x.id, notes: 'nuove' });
  await S.syncAll();
  if (!known) { const old = new (require('better-sqlite3'))(path.join(dir, to)); old.prepare("DELETE FROM settings WHERE key IN ('told_rev', 'boot_gaps')").run(); old.close(); }
  await restart(to); await pause();
  const F = device(db.createDevice(uid, 'nuovo')); await F.syncAll(); F.saveTask({ id: v.id, title: 'Riscritto dopo il ritorno' }); await F.syncAll(); await pause();
  S.setServer(null); await pause(); S.saveTask({ id: t.id, title: 'Toccato 2' });
  link(S, uid); await S.syncAll();
  assert.equal(row(u.id).notes, 'nuove'); assert.equal(S.task(u.id).notes, 'nuove');
  assert.equal(row(v.id).title, 'Riscritto dopo il ritorno'); assert.equal(S.task(v.id).title, 'Riscritto dopo il ritorno');
  if (known) assert.deepEqual([row(t.id).title, row(t.id).notes, S.task(t.id).notes], ['Toccato 2', 'nuove', 'nuove']);
});

test('dopo il ritorno a un Backup anche una sezione ritoccata porta il resto del suo lavoro, e il task resta nella sua sezione', async () => {
  const uid = newcomer('sara'), S = device(db.createDevice(uid, 'uno')), p = S.saveProject({ name: 'P' }), q = S.saveProject({ name: 'Q' });
  const x = S.saveSection({ project_id: p.id, name: 'X' }), t = S.saveTask({ title: 'T', project_id: p.id }); await S.syncAll();
  const to = backup(); await pause();
  S.saveSection({ id: x.id, config: { limit: 6, rules: {} } }); S.saveTask({ id: t.id, section_id: x.id }); S.moveSectionToProject(x.id, q.id); await S.syncAll();
  await restart(to); await pause(); await S.syncAll();
  S.saveSection({ id: x.id, name: 'X 2' }); S.saveTask({ id: t.id, notes: 'Dopo' }); await S.syncAll();
  const s = db.raw.prepare('SELECT * FROM sections WHERE id = ?').get(x.id);
  assert.deepEqual([s.name, s.project_id, JSON.parse(s.config).limit], ['X 2', q.id, 6]);
  for (const r of [row(t.id), S.task(t.id)]) assert.deepEqual([r.notes, r.project_id, r.section_id], ['Dopo', q.id, x.id]);
});

test('un server sano non si crede tornato a un Backup: utente eliminato, since inventato', async () => {
  const uid = newcomer('carla'), gino = newcomer('gino'), S = device(db.createDevice(uid, 'uno')), G = device(db.createDevice(gino, 'g'));
  const marks = () => db.raw.prepare("SELECT key, value FROM settings WHERE key LIKE 'restored%' ORDER BY key").all();
  S.saveTask({ title: 'Di Carla' });
  const p = S.saveProject({ name: 'P' }), q = S.saveProject({ name: 'Q' }), x = S.saveSection({ project_id: p.id, name: 'X' }); await S.syncAll(); await pause();
  const was = marks();
  S.moveSectionToProject(x.id, q.id); await S.syncAll(); await restart(); await S.syncAll();
  G.saveTask({ title: 'Di Gino' }); await G.syncAll(); await S.syncAll(); db.deleteUser(gino); await restart(); await S.syncAll();
  assert.deepEqual(marks(), was);
  // Chi inventa una revisione cambia al più l'unione delle proprie modifiche.
  const [, to] = JSON.parse(db.getSetting('boot_gaps')).at(-1);
  const E = device(db.createDevice(newcomer('eva'), 'e')); await E.api('/api/sync', { body: { since: to - 1 } });
  assert.deepEqual(marks().filter((m) => m.key.endsWith(':' + uid)), was.filter((m) => m.key.endsWith(':' + uid)));
  assert.equal(marks().length, was.length + 1);
});

test('senza niente di nuovo un sync non scrive sul disco', async () => {
  const S = device(db.createDevice(newcomer('dora'), 'uno')); S.saveTask({ title: 'T' }); await S.syncAll(); await S.syncAll();
  const changes = () => db.raw.prepare('SELECT total_changes() n').get().n, n = changes();
  for (let i = 0; i < 3; i++) await S.syncAll();
  assert.equal(changes(), n);
});
