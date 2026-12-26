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
  const [t, u, v] = ['Primo', 'Secondo', 'Terzo'].map((title) => S.saveTask({ title, notes: 'vecchie', due_date: '2099-01-10', due_time: '09:00', remind: 'notify' }));
  await S.syncAll(); await O.syncAll();
  fs.mkdirSync(path.join(dir, 'b'));
  db.raw.prepare('VACUUM INTO ?').run(path.join(dir, 'b/raptor.db'));
  await pause();
  for (const x of [t, u]) S.saveTask({ id: x.id, notes: 'nuove', priority: 2, remind_offset: 30 });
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
  assert.deepEqual(db.raw.prepare('SELECT offset_min FROM reminders WHERE task_id = ?').all(t.id), [{ offset_min: 30 }], 'torna anche il promemoria di un’app che non conosce la tabella');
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

// Dopo il ritorno a un Backup altri scrivono sul server prima che il telefono S si faccia
// vivo: le loro righe devono arrivargli tutte, qualunque revisione ricordi. slow: di quanto
// l'orologio del server è indietro dopo il ritorno, così le revisioni nuove restano sotto quella.
const clock = Date.now;
const slowClock = (t, ms) => { Date.now = () => clock() - ms; t.after(() => { Date.now = clock; }); };
async function returned(t, name, slow) {
  const uid = newcomer(name), other = newcomer(name + '-altro');
  const [S, O] = ['telefono', 'computer'].map((n) => device(db.createDevice(uid, n))), G = device(db.createDevice(other, 'g'));
  const p = S.saveProject({ name: 'Condiviso' }); await S.syncAll();
  db.shareProject(uid, p.id, other, 'write');
  const [mine, edited, both, erased, shared, sharedErased] = ['Solo mio', 'Cambiato', 'Cambiato da due', 'Eliminato', 'Di tutti', 'Tolto da un altro']
    .map((title, i) => S.saveTask({ title, notes: 'vecchie', project_id: i > 3 ? p.id : null }));
  await S.syncAll(); await O.syncAll(); await G.syncAll();
  const to = backup(); await pause();
  // Lavoro dopo il Backup: il server lo perde, il telefono ricorda la sua revisione.
  S.saveTask({ title: 'Dopo il Backup' }); S.saveTask({ id: mine.id, notes: 'nuove' }); await S.syncAll();
  const remembered = db.currentRev();
  if (slow) slowClock(t, slow);
  await restart(to);
  assert.ok(db.currentRev() < remembered, 'preparazione');
  return { S, O, G, p, remembered, mine, edited, both, erased, shared, sharedErased };
}
const revs = (...ids) => ids.map((id) => row(id).rev);

for (const [when, slow] of [['revisioni nuove oltre quella ricordata', 0], ['revisioni nuove sotto quella ricordata', 30000]]) {
  const tag = slow ? 'sotto' : 'oltre';
  const check = (x, ...ids) => { for (const r of revs(...ids)) assert.equal(r <= x.remembered, !!slow, 'preparazione'); };

  test(`ritorno a un Backup: righe nuove, modifiche ed eliminazioni di un altro dispositivo (${when})`, async (t) => {
    const x = await returned(t, 'nuove-' + tag, slow), { S, O } = x;
    const added = O.saveTask({ title: 'Nuovo' }); O.saveTask({ id: x.edited.id, title: 'Cambiato 2' }); O.deleteTask(x.erased.id);
    await O.syncAll();
    check(x, added.id, x.edited.id, x.erased.id);
    await S.syncAll();
    assert.equal(S.task(added.id)?.title, 'Nuovo');
    assert.equal(S.task(x.edited.id).title, 'Cambiato 2');
    assert.ok(!S.tasks().some((r) => r.id === x.erased.id), 'eliminato anche qui');
    assert.equal(S.task(x.mine.id).notes, 'nuove', 'il lavoro più recente del telefono resta');
  });

  test(`ritorno a un Backup: righe di un'altra persona in un progetto condiviso (${when})`, async (t) => {
    const x = await returned(t, 'condivise-' + tag, slow), { S, G } = x;
    const added = G.saveTask({ title: 'Di un altro', project_id: x.p.id }); G.saveTask({ id: x.shared.id, title: 'Di tutti 2' }); G.deleteTask(x.sharedErased.id);
    await G.syncAll();
    check(x, added.id, x.shared.id, x.sharedErased.id);
    await S.syncAll();
    assert.equal(S.task(added.id)?.title, 'Di un altro');
    assert.equal(S.task(x.shared.id).title, 'Di tutti 2');
    assert.ok(!S.tasks().some((r) => r.id === x.sharedErased.id), 'eliminato anche qui');
  });

  test(`ritorno a un Backup: il telefono ha modifiche in coda (${when})`, async (t) => {
    const x = await returned(t, 'coda-' + tag, slow), { S, O } = x;
    const added = O.saveTask({ title: 'Nuovo' }); O.saveTask({ id: x.both.id, notes: 'scritte dal computer' }); O.deleteTask(x.erased.id);
    await O.syncAll();
    check(x, added.id, x.both.id, x.erased.id); await pause();
    const queued = S.saveTask({ title: 'In coda' }); S.saveTask({ id: x.both.id, title: 'Titolo dal telefono' }); S.saveTask({ id: x.edited.id, title: 'Cambiato dal telefono' });
    Date.now = clock; // l'orologio torna giusto: è questo invio a superare la revisione ricordata
    await S.syncAll();
    assert.equal(S.task(added.id)?.title, 'Nuovo');
    assert.ok(!S.tasks().some((r) => r.id === x.erased.id), 'eliminato anche qui');
    assert.equal(row(queued.id)?.title, 'In coda');
    for (const r of [row(x.both.id), S.task(x.both.id)]) assert.deepEqual([r.title, r.notes], ['Titolo dal telefono', 'scritte dal computer']);
    for (const r of [row(x.edited.id), S.task(x.edited.id)]) assert.equal(r.title, 'Cambiato dal telefono');
  });
}

// Un estraneo scrive quando l'orologio del server ha superato la revisione ricordata dal telefono.
test('ritorno a un Backup: un estraneo scrive oltre la revisione ricordata prima che il telefono si faccia vivo', async (t) => {
  const { S, O, remembered } = await returned(t, 'estraneo', 30000), E = device(db.createDevice(newcomer('estranea'), 'e'));
  const added = O.saveTask({ title: 'Nuovo' }); await O.syncAll();
  Date.now = clock; await pause();
  E.saveTask({ title: 'Di una estranea' }); await E.syncAll();
  assert.ok(row(added.id).rev < remembered && db.currentRev() > remembered, 'preparazione');
  await S.syncAll();
  assert.equal(S.task(added.id)?.title, 'Nuovo');
});

test('ritorno a un Backup: la risposta al primo invio del telefono si perde', async (t) => {
  const { S, O, mine, remembered } = await returned(t, 'persa', 30000);
  const added = O.saveTask({ title: 'Nuovo' }); await O.syncAll();
  Date.now = clock; await pause();
  const queued = S.saveTask({ title: 'In coda' }), real = globalThis.fetch;
  globalThis.fetch = async (...a) => { await (await real(...a)).text(); throw new TypeError('risposta persa'); };
  try { await assert.rejects(S.syncAll()); } finally { globalThis.fetch = real; }
  assert.ok(row(added.id).rev < remembered && row(queued.id).rev > remembered && S.snapshot().since === remembered, 'preparazione');
  await S.syncAll();
  assert.equal(S.task(added.id)?.title, 'Nuovo');
  assert.equal(S.task(queued.id)?.title, 'In coda');
  assert.equal(S.task(mine.id).notes, 'nuove');
});

test('senza un ritorno a un Backup un dispositivo in regola non riceve righe di troppo', async () => {
  const uid = newcomer('regolare'), S = device(db.createDevice(uid, 'uno')), O = device(db.createDevice(uid, 'due'));
  const { FORMAT } = require('../public/js/backup.js');
  const ids = async (since) => (await S.api('/api/sync?since=' + since)).tasks.map((r) => r.id);
  // La revisione può venire da ognuna delle risposte che la portano.
  const told = { POST: async () => { await S.syncAll(); return S.snapshot().since; }, GET: async () => (await S.api('/api/sync?since=0')).rev, copia: async () => (await S.api('/api/backup?format=' + FORMAT)).rev };
  for (const [from, rev] of Object.entries(told)) {
    S.saveTask({ title: 'Di prima' }); await S.syncAll(); await pause();
    O.saveTask({ title: 'Altro di prima' }); await O.syncAll();
    const known = await rev(); await pause();
    assert.deepEqual(await ids(known), [], from);
    const added = O.saveTask({ title: 'Dopo' }); await O.syncAll();
    assert.deepEqual(await ids(known), [added.id], from);
    await restart();
    assert.deepEqual(await ids(known), [added.id], from + ', dopo un riavvio');
  }
});
