// Vista salvata sul progetto (#106): migrazione, sync fra versioni diverse,
// permessi, API v1, app senza server, import, modelli e copia dei propri dati.
// Le app sono il vero store.js: quello di adesso e quelli già installati.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-vista-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '100000';

const { app } = require('../server');
const db = require('../db');
const M = require('../public/js/model.js');
const B = require('../public/js/backup.js');
const I = require('../public/js/importer.js');
const T = require('../public/js/templates.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
const persona = (nome) => { const username = `${nome}-${++n}`; db.createUser({ username, password: 'password-lunga' }); return db.getUserByUsername(username).id; };
const nelDb = (id) => db.raw.prepare('SELECT * FROM projects WHERE id = ?').get(id);
const vista = (id) => nelDb(id).view;

const APP = Object.fromEntries([['nuova', '../public/js/store.js'], ['0.3.0', 'fixtures/store-0.3.0.js'], ['0.2.0', 'fixtures/store-0.2.0.js'], ['0.1.0', 'fixtures/store-0.1.0.js']]
  .map(([k, f]) => [k, fs.readFileSync(path.join(__dirname, f), 'utf8')]));
// rete.vecchio: il server si comporta come prima di #106 (ignora view e non la manda).
function device(userId, { versione = 'nuova', mem = new Map(), rete = {} } = {}) {
  if (userId) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') }));
  const [RaptorModel, RaptorPlan, RaptorActivity] = ['model', 'plan', 'activity'].map((x) => require(`../public/js/${x}.js`));
  const window = { RaptorModel, RaptorPlan, RaptorActivity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const senza = ({ view, ...p }) => (p._base ? { ...p, _base: senza(p._base) } : p);
  const chiama = async (url, opts = {}) => {
    if (!rete.vecchio || !String(url).endsWith('/api/sync')) return fetch(url, opts);
    const body = JSON.parse(opts.body);
    const res = await fetch(url, { ...opts, body: JSON.stringify({ ...body, projects: body.projects.map(senza) }) });
    const { views, ...json } = await res.json();
    return { ok: res.ok, status: res.status, json: async () => ({ ...json, ...(json.projects && { projects: json.projects.map(senza) }) }) };
  };
  vm.runInNewContext(APP[versione], { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: chiama, AbortController, crypto });
  const S = window.RaptorStore;
  if (!userId) S.start();
  S.tutto = async () => { for (let i = 0; i < 6; i++) await S.sync(); assert.equal(S.status().error, null); assert.ok(!S.pending?.(), 'niente resta in coda'); };
  return Object.assign(S, { mem, localStorage, rete });
}
const inCoda = (S) => Object.keys(S.snapshot().dirty.projects);
const pausa = () => new Promise((r) => setTimeout(r, 5));

// ── Migrazione ───────────────────────────────────────────────
test('migrazione: resta Kanban chi aveva colonne sue o l\'aveva scelto, gli altri Elenco', () => {
  const file = path.join(dir, 'vecchio.db'), DB_JS = path.join(__dirname, '..', 'db.js');
  const apri = (js = '') => { const r = spawnSync(process.execPath, ['-e', `const db = require(${JSON.stringify(DB_JS)}); ${js}`], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  apri("db.createUser({ username: 'anna', password: 'password-lunga' }); db.createUser({ username: 'bea', password: 'password-lunga' })");
  const col = (id, name, status, x = {}) => ({ id, name, status, limit: 0, pull: '', rules: {}, ...x });
  const serie = [col('todo', 'Da fare', 'todo'), col('doing', 'In corso', 'doing'), col('done', 'Fatto', 'done')];
  const old = new Database(file);
  // Schema 12: com'era prima della vista.
  old.exec('ALTER TABLE projects DROP COLUMN view; PRAGMA user_version = 12');
  const p = old.prepare('INSERT INTO projects (id, user_id, name, board, updated_at, rev) VALUES (?, 1, ?, ?, 1000, 1)');
  const s = old.prepare("INSERT INTO sections (id, user_id, project_id, name, config, created_at, updated_at, rev) VALUES (?, 1, ?, 'S', ?, 1, 1, 1)");
  const board = (cols) => JSON.stringify({ cols });
  p.run('mig-colonne-1', 'colonne', board([...serie, col('c4', 'Verifica', 'doing')])); s.run('mig-sez-0001', 'mig-colonne-1', '{}');
  p.run('mig-limite-01', 'solo un limite', board([serie[0], { ...serie[1], limit: 3 }, serie[2]])); s.run('mig-sez-0002', 'mig-limite-01', '{}');
  p.run('mig-serie-001', 'colonne di serie e sezioni nate dopo', board(serie)); s.run('mig-sez-0003', 'mig-serie-001', '{"rules":{"status":"done"}}');
  p.run('mig-sezioni-1', 'sezioni nate in Elenco', null); s.run('mig-sez-0004', 'mig-sezioni-1', '{}');
  p.run('mig-app-00001', 'colonne arrivate da un\'app vecchia', null); s.run('mig-app-00001_c4', 'mig-app-00001', '{}');
  // Un id lungo è accorciato in quello delle sezioni.
  const lungo = 'mig-lungo-' + 'a'.repeat(50);
  p.run(lungo, 'id lungo', null); s.run(M.colSectionId(lungo, 'c4'), lungo, '{}');
  p.run('mig-vuoto-001', 'niente', null);
  p.run('mig-scelta-01', 'colonne, ma scelto Gantt', board([col('a', 'A', 'todo')])); s.run('mig-sez-0005', 'mig-scelta-01', '{}');
  p.run('mig-bea-00001', 'scelta di un altro', null);
  p.run('mig-rotto-001', 'board illeggibile', '{');
  old.prepare('UPDATE users SET project_prefs = ? WHERE id = 1').run(JSON.stringify({ views: { 'mig-scelta-01': 'gantt', 'mig-vuoto-001': 'boh' }, updated_at: 5 }));
  old.prepare('UPDATE users SET project_prefs = ? WHERE id = 2').run(JSON.stringify({ views: { 'mig-bea-00001': 'gantt' }, updated_at: 5 }));
  old.close();
  apri();
  apri(); // la seconda apertura non cambia più niente
  const now = new Database(file, { readonly: true });
  const rows = Object.fromEntries(now.prepare("SELECT * FROM projects WHERE id LIKE 'mig-%'").all().map((r) => [r.id, r]));
  assert.deepEqual(Object.fromEntries(Object.entries(rows).map(([id, r]) => [id, r.view])), {
    'mig-colonne-1': 'kanban', 'mig-limite-01': 'kanban', 'mig-serie-001': null, 'mig-sezioni-1': null, 'mig-app-00001': 'kanban', [lungo]: 'kanban',
    'mig-vuoto-001': null, 'mig-scelta-01': 'gantt', 'mig-bea-00001': null, 'mig-rotto-001': null,
  });
  // Chi ha preso una vista ha un rev nuovo e arriva ai dispositivi; non è una modifica di nessuno.
  assert.ok(rows['mig-colonne-1'].rev > 1 && rows['mig-vuoto-001'].rev === 1);
  assert.ok(Object.values(rows).every((r) => r.updated_at === 1000));
  now.close();
});

// ── Creazione, modifica, sync ────────────────────────────────
test('un progetto nuovo parte da Elenco; la vista scelta arriva agli altri dispositivi', async () => {
  const anna = persona('anna'), A = device(anna), A2 = device(anna);
  const p = A.saveProject({ name: 'Casa' }), g = A.saveProject({ name: 'Cantiere', color: '#112233', parent_id: p.id, view: 'gantt' });
  await A.tutto(); await A2.tutto();
  assert.deepEqual([vista(p.id), vista(g.id), A2.projectView(p.id), A2.projectView(g.id)], ['list', 'gantt', 'list', 'gantt']);
  A.setProjectView(p.id, 'kanban');
  await A.tutto(); await A2.tutto();
  assert.deepEqual([vista(p.id), A2.projectView(p.id)], ['kanban', 'kanban']);
  // Rinominare altrove non la tocca, e un valore sconosciuto non passa.
  A2.saveProject({ id: p.id, name: 'Casa nuova' });
  A2.setProjectView(p.id, 'boh');
  await A2.tutto(); await A.tutto();
  assert.deepEqual([nelDb(p.id).name, vista(p.id), A.projectView(p.id)], ['Casa nuova', 'kanban', 'kanban']);
  assert.equal(A.projectView(A.duplicateProject(p.id).id), 'kanban');
});

test('due dispositivi: vista da uno e nome dall\'altro restano tutti e due; stessa vista cambiata due volte, vince l\'ultima senza conflitti', async () => {
  const anna = persona('anna'), A = device(anna), A2 = device(anna), p = A.saveProject({ name: 'P' });
  await A.tutto(); await A2.tutto();
  A.setProjectView(p.id, 'kanban'); A2.saveProject({ id: p.id, name: 'Q' });
  await A.tutto(); await A2.tutto(); await A.tutto();
  assert.deepEqual([nelDb(p.id).name, vista(p.id), A.project(p.id).name, A2.projectView(p.id)], ['Q', 'kanban', 'Q', 'kanban']);
  A.setProjectView(p.id, 'gantt'); await pausa(); A2.setProjectView(p.id, 'calendar');
  await A2.tutto(); await A.tutto(); await A2.tutto();
  assert.deepEqual([vista(p.id), A.projectView(p.id), A2.projectView(p.id)], ['calendar', 'calendar', 'calendar']);
  assert.deepEqual([A.conflicts().length, A2.conflicts().length], [0, 0]);
});

test('sync: valore non valido, assente o vuoto non cancella la vista salvata', () => {
  const anna = persona('anna'), id = 'vp-valori-' + ++n, t = Date.now();
  const manda = (x, at) => db.applyChanges(anna, { projects: [{ id, name: 'P', updated_at: t + at, ...x }] });
  manda({ view: 'boh' }, 0);
  assert.equal(vista(id), null);
  manda({ view: 'gantt' }, 1);
  for (const [i, x] of [{ view: 'boh' }, {}, { view: null }, { view: { a: 1 } }].entries()) { manda({ name: 'P' + i, ...x }, 2 + i); assert.deepEqual([nelDb(id).name, vista(id)], ['P' + i, 'gantt']); }
  // Base di prima della vista: la scelta passa.
  manda({ view: 'kanban', _base: { name: 'P3', updated_at: t + 5 } }, 10);
  assert.equal(vista(id), 'kanban');
  assert.equal(db.changesSince(anna).views, 1);
});

for (const versione of ['0.1.0', '0.2.0', '0.3.0']) test(`app ${versione} con server nuovo: rinomina e crea senza azzerare la vista`, async () => {
  const anna = persona('anna'), N = device(anna), V = device(anna, { versione });
  const p = N.saveProject({ name: 'Casa', view: 'gantt' });
  await N.tutto(); await V.tutto();
  // Intanto la vista cambia: la riga che l'app vecchia ha in mano è superata.
  N.setProjectView(p.id, 'kanban');
  await N.tutto(); await pausa();
  V.saveProject({ id: p.id, name: 'Casa 2' });
  const q = V.saveProject({ name: 'Nato di là' });
  await V.tutto(); await N.tutto();
  assert.deepEqual([nelDb(p.id).name, vista(p.id), N.projectView(p.id), N.projectView(q.id)], ['Casa 2', 'kanban', 'kanban', 'list']);
});

test('colonne che arrivano da un\'app vecchia diventano sezioni e il progetto è Kanban', () => {
  const anna = persona('anna'), id = 'vp-colonne-' + ++n;
  db.applyChanges(anna, { legacy: true, projects: [{ id, name: 'P', updated_at: Date.now(), board: { cols: [{ id: 'a', name: 'Idee', status: 'todo' }, { id: 'b', name: 'Fatte', status: 'done' }] } }] });
  assert.equal(vista(id), 'kanban');
  assert.equal(db.visibleSections(anna).filter((x) => x.project_id === id).length, 2);
});

test('app nuova con server vecchio: la vista resta qui, la coda si svuota, e parte quando il server si aggiorna', async () => {
  const anna = persona('anna'), rete = { vecchio: true }, A = device(anna, { rete });
  const p = A.saveProject({ name: 'Casa', view: 'gantt' }), q = A.saveProject({ name: 'Orto' }), r = A.saveProject({ name: 'Mai toccato' });
  await A.tutto();
  assert.deepEqual(inCoda(A), []);
  A.setProjectView(q.id, 'kanban');
  await A.tutto();
  // Il server vecchio rimanda la riga senza vista (cambiata altrove).
  db.applyChanges(anna, { projects: [{ id: p.id, name: 'Casa 2', updated_at: Date.now() + 10 }] });
  await A.tutto();
  assert.deepEqual([A.project(p.id).name, A.projectView(p.id), A.projectView(q.id), vista(p.id), vista(q.id)], ['Casa 2', 'gantt', 'kanban', null, null]);
  // Il server si aggiorna: la migrazione ne dà una sua a un progetto, gli altri sono vuoti.
  db.raw.prepare("UPDATE projects SET view = 'list', rev = ? WHERE id = ?").run(db.currentRev() + 1, p.id);
  db.applyChanges(anna, { projects: [{ id: r.id, name: 'Mai toccato 2', updated_at: Date.now() + 10 }] });
  rete.vecchio = false;
  const A2 = device(anna, { mem: new Map(A.mem) }); // riaperta: lo ricorda
  await A2.tutto();
  assert.deepEqual([p, q, r].map((x) => [A2.projectView(x.id), vista(x.id)]), [['gantt', 'gantt'], ['kanban', 'kanban'], ['list', 'list']]);
  assert.deepEqual([nelDb(p.id).name, nelDb(r.id).name], ['Casa 2', 'Mai toccato 2']);
  // Da qui in poi il server ha l'ultima parola.
  db.applyChanges(anna, { projects: [{ id: p.id, name: 'Casa 2', view: 'calendar', updated_at: Date.now() + 1000 }] });
  await A2.tutto();
  assert.equal(A2.projectView(p.id), 'calendar');
});

test('server vecchio, poi una modifica senza rete: all\'aggiornamento la vista scelta non si perde', async () => {
  const anna = persona('anna'), rete = { vecchio: true }, A = device(anna, { rete });
  const p = A.saveProject({ name: 'Casa', view: 'gantt' });
  await A.tutto();
  A.saveProject({ id: p.id, name: 'Casa 2' }); // resta in coda
  rete.vecchio = false;
  await A.tutto();
  assert.deepEqual([nelDb(p.id).name, vista(p.id), A.projectView(p.id)], ['Casa 2', 'gantt', 'gantt']);
});

test('ricollegandosi allo stesso server, un nome cambiato da scollegati conserva la vista scelta altrove', async () => {
  const anna = persona('anna'), A = device(anna), B = device(anna);
  const { id } = A.saveProject({ name: 'Prima', view: 'list' });
  await A.tutto(); await B.tutto();
  const cfg = JSON.parse(A.mem.get('raptor.server'));
  A.setServer(null);
  A.saveProject({ id, name: 'Modificato da scollegati' });
  B.setProjectView(id, 'kanban');
  await B.tutto();
  assert.equal(vista(id), 'kanban');

  A.setServer(cfg);
  await A.tutto(); await B.tutto();
  assert.equal(nelDb(id).name, 'Modificato da scollegati');
  assert.deepEqual([vista(id), A.projectView(id), B.projectView(id), A.conflicts().length], ['kanban', 'kanban', 'kanban', 0]);
});

test('ricollegandosi dopo l’aggiornamento del server, arrivano anche le viste dei progetti già allineati', async () => {
  const anna = persona('anna'), rete = { vecchio: true }, A = device(anna, { rete });
  const a = A.saveProject({ name: 'Creato con la vista', view: 'gantt' });
  const b = A.saveProject({ name: 'Da rinominare' });
  await A.tutto();
  A.saveProject({ id: b.id, name: 'Rinominato con la vista', view: 'calendar' });
  await A.tutto();
  for (const [id, view] of [[a.id, 'gantt'], [b.id, 'calendar']]) {
    assert.equal(vista(id), null);
    assert.equal(nelDb(id).updated_at, A.project(id).updated_at);
    assert.equal(A.projectView(id), view);
  }
  const cfg = JSON.parse(A.mem.get('raptor.server'));
  A.setServer(null);
  rete.vecchio = false;

  const B = device(null, { mem: A.mem, rete });
  B.setServer(cfg);
  await B.tutto();
  assert.deepEqual([a.id, b.id].map((id) => [vista(id), B.projectView(id)]), [['gantt', 'gantt'], ['calendar', 'calendar']]);
  assert.equal(nelDb(b.id).name, 'Rinominato con la vista');
  assert.equal(B.conflicts().length, 0);
});

test('server vecchio: anche una riga che parte solo col secondo invio dopo l\'aggiornamento porta la vista', async () => {
  const anna = persona('anna'), rete = { vecchio: true }, A = device(anna, { rete }), testo = 'x'.repeat(4000);
  const tutti = Array.from({ length: 900 }, (_, i) => A.saveProject({ name: 'P' + i, view: 'gantt' }));
  await A.tutto();
  for (const p of tutti) A.saveProject({ id: p.id, description: testo });
  rete.vecchio = false;
  await A.sync();
  assert.ok(inCoda(A).length, 'servono più invii');
  await A.tutto();
  assert.deepEqual([...new Set(tutti.map((p) => vista(p.id)))], ['gantt']);
});

test('server vecchio, poi il permesso scende a lettura: all\'aggiornamento vale la vista comune', async () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), rete = { vecchio: true }, A = device(anna), W = device(bea, { rete });
  const p = A.saveProject({ name: 'Insieme', view: 'list' });
  await A.tutto();
  db.shareProject(anna, p.id, bea, 'write');
  await W.tutto();
  W.setProjectView(p.id, 'gantt');
  await W.tutto();
  db.shareProject(anna, p.id, bea, 'read');
  rete.vecchio = false;
  await W.tutto();
  assert.deepEqual([vista(p.id), W.projectView(p.id), inCoda(W)], ['list', 'list', []]);
});

test('un progetto che cambia id porta con sé la vista in attesa e quella solo mia', async () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), rete = { vecchio: true }, A = device(anna, { rete });
  await A.tutto();
  const { id: prima } = A.saveProject({ name: 'Casa', view: 'gantt' });
  A.snapshot().myViews[prima] = 'calendar';
  db.applyChanges(bea, { projects: [{ id: prima, name: 'Di un altro', updated_at: Date.now() }] }); // l'id è già suo
  let mosse;
  A.onMove(() => { const { viewWait, myViews } = A.snapshot(); mosse = [Object.keys(viewWait), Object.keys(myViews)]; });
  await A.tutto();
  const { id } = A.projects().find((x) => x.name === 'Casa');
  assert.notEqual(id, prima);
  assert.deepEqual(mosse, [[id], [id]]);
  assert.equal(A.projectView(id), 'gantt');
});

// ── Permessi ─────────────────────────────────────────────────
test('progetto condiviso: chi scrive cambia la vista per tutti, chi legge solo per sé e senza inviare nulla', async () => {
  const [anna, bea, carla] = ['anna', 'bea', 'carla'].map(persona), A = device(anna), W = device(bea), R = device(carla);
  const p = A.saveProject({ name: 'Insieme' });
  await A.tutto();
  db.shareProject(anna, p.id, bea, 'write'); db.shareProject(anna, p.id, carla, 'read');
  await W.tutto(); await R.tutto();
  W.setProjectView(p.id, 'kanban');
  await W.tutto(); await A.tutto(); await R.tutto();
  assert.deepEqual([vista(p.id), A.projectView(p.id), R.projectView(p.id)], ['kanban', 'kanban', 'kanban']);
  let rifiuti = 0;
  R.onDenied(() => rifiuti++);
  const rev = db.currentRev();
  R.setProjectView(p.id, 'gantt');
  assert.deepEqual([inCoda(R), rifiuti, R.projectView(p.id)], [[], 0, 'gantt']);
  await R.tutto(); await A.tutto();
  assert.deepEqual([db.currentRev(), vista(p.id), A.projectView(p.id), R.projectView(p.id)], [rev, 'kanban', 'kanban', 'gantt']);
  assert.equal(device(null, { mem: new Map([...R.mem].filter(([k]) => k !== 'raptor.server')) }).projectView(p.id), 'gantt'); // riaprendo
  // Chi scrive non cambia il resto; e una richiesta fatta a mano da chi legge non passa.
  db.applyChanges(bea, { projects: [{ ...nelDb(p.id), name: 'Mio', color: '#000000', view: 'list', updated_at: Date.now() + 1000 }] });
  assert.deepEqual([nelDb(p.id).name, nelDb(p.id).color, vista(p.id)], ['Insieme', '#2f6f9f', 'list']);
  db.applyChanges(carla, { projects: [{ ...nelDb(p.id), view: 'gantt', updated_at: Date.now() + 2000 }] });
  assert.equal(vista(p.id), 'list');
});

test('la vista solo mia finisce scegliendo quella comune, o quando posso scrivere', async () => {
  const [anna, carla] = ['anna', 'carla'].map(persona), A = device(anna), R = device(carla);
  const p = A.saveProject({ name: 'Insieme', view: 'kanban' });
  await A.tutto(); db.shareProject(anna, p.id, carla, 'read'); await R.tutto();
  const comune = async (view) => { A.setProjectView(p.id, view); await A.tutto(); await R.tutto(); return R.projectView(p.id); };
  R.setProjectView(p.id, 'gantt');
  assert.equal(await comune('list'), 'gantt');
  R.setProjectView(p.id, 'list'); // quella comune
  assert.equal(await comune('calendar'), 'calendar');
  R.setProjectView(p.id, 'gantt');
  db.shareProject(anna, p.id, carla, 'write'); await R.tutto();
  assert.equal(R.projectView(p.id), 'calendar');
  db.shareProject(anna, p.id, carla, 'read'); await R.tutto(); // di nuovo in sola lettura: niente ritorni
  assert.equal(R.projectView(p.id), 'calendar');
});

test('In arrivo ha la sua vista e resta com\'è per il resto', async () => {
  const anna = persona('anna'), A = device(anna);
  await A.tutto();
  A.saveProject({ id: A.inbox().id, name: 'Altro', parent_id: 'vp-qualcosa' });
  A.setProjectView(A.inbox().id, 'kanban');
  await A.tutto();
  assert.deepEqual([nelDb(A.inbox().id).name, nelDb(A.inbox().id).parent_id, vista(A.inbox().id)], ['In arrivo', null, 'kanban']);
});

// ── App senza server, e il vecchio raptor.projView ───────────
const riga = (id, x = {}) => ({ id, name: id, color: '#111111', position: 1, deleted: 0, updated_at: 5, ...x });
const memoria = (projects, { prefs = {}, last = 'gantt' } = {}) => new Map([['raptor.projView', last], ['raptor.data.v1', JSON.stringify({ tasks: {}, projects: Object.fromEntries(projects.map((p) => [p.id, p])), events: {}, alarms: {}, since: 0, mu: 1, prefs: { views: prefs, updated_at: 1 } })]]);

test('dati locali di prima: ogni progetto prende la sua vista e raptor.projView sparisce', () => {
  const board = { cols: [{ id: 'x', name: 'Idee', status: 'todo' }] };
  const S = device(null, { mem: memoria([riga('scelta', { board }), riga('colonne', { board }), riga('altro')], { prefs: { scelta: 'list' } }) });
  assert.deepEqual(['scelta', 'colonne', 'altro'].map((id) => S.project(id).view), ['list', 'kanban', 'gantt']);
  assert.equal(S.project('altro').updated_at, 5);
  assert.equal(S.localStorage.getItem('raptor.projView'), null);
  assert.equal(S.projectView(S.saveProject({ name: 'Nuovo' }).id), 'list');
  // Alla riapertura non riparte da capo.
  S.setProjectView('altro', 'kanban');
  S.localStorage.setItem('raptor.projView', 'calendar');
  S.localStorage.setItem('raptor.data.v1', JSON.stringify(S.snapshot()));
  assert.equal(device(null, { mem: S.mem }).projectView('altro'), 'kanban');
});

test('senza server e poi collegata: le viste arrivano al server, anche quella di In arrivo', async () => {
  const anna = persona('anna'), S = device(null), p = S.saveProject({ name: 'Casa', view: 'gantt' });
  S.setProjectView(S.inbox().id, 'kanban');
  S.setServer({ url: base, token: db.createDevice(anna, 'telefono') });
  await S.tutto();
  assert.deepEqual([vista(p.id), vista(S.inbox().id), S.projectView(S.inbox().id)], ['gantt', 'kanban', 'kanban']);
});

test('col server: la vista di prima vale solo per i miei progetti che non ne hanno, una volta', async () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), t = Date.now(), ids = ['mio', 'kanban', 'suo', 'letto'].map((x) => `vp-${x}-${++n}`);
  db.applyChanges(anna, { projects: [riga(ids[0], { updated_at: t }), riga(ids[1], { view: 'kanban', updated_at: t })] });
  db.applyChanges(bea, { projects: [riga(ids[2], { updated_at: t }), riga(ids[3], { updated_at: t })] });
  db.shareProject(bea, ids[2], anna, 'write'); db.shareProject(bea, ids[3], anna, 'read');
  const A = device(anna, { mem: memoria([], { prefs: { [ids[3]]: 'calendar' } }) });
  await A.tutto();
  assert.deepEqual(ids.map(vista), ['gantt', 'kanban', null, null]);
  assert.deepEqual(ids.map(A.projectView), ['gantt', 'kanban', 'list', 'calendar']);
  assert.equal(A.localStorage.getItem('raptor.projView'), null);
});

// ── Import, modelli ──────────────────────────────────────────
test('import da Todoist: una bacheca nasce Kanban; un progetto che c\'è già tiene la sua', () => {
  const S = device(null), csv = 'TYPE,CONTENT\nmeta,view_style=board\nsection,Idee\ntask,X\n', view = (nome) => S.projectView(S.projects().find((p) => p.name === nome).id);
  S.importTodoist(I.fromCsv(csv, 'Bacheca'));
  S.importTodoist(I.fromCsv('TYPE,CONTENT\ntask,X\n', 'Lista'));
  S.saveProject({ name: 'Mio', view: 'gantt' });
  S.importTodoist(I.fromCsv(csv, 'Mio'));
  assert.deepEqual(['Bacheca', 'Lista', 'Mio'].map(view), ['kanban', 'list', 'gantt']);
});

test('modelli: la vista si salva col modello; quelli a colonne sono Kanban', () => {
  const crea = (t) => T.instantiate(t, { name: 'P', start: '2027-01-01', uuid: M.uuid }).project.view;
  assert.deepEqual(T.BUILTIN.map((t) => [t.id, crea(t)]), [['evento', 'list'], ['trasloco', 'list'], ['sprint', 'kanban'], ['inserimento', 'list'], ['lancio', 'kanban']]);
  assert.equal(crea(T.fromProject({ id: 'p', name: 'P', color: '#111111', view: 'gantt' }, [], '2027-01-01')), 'gantt');
  assert.equal(crea({ name: 'Vecchio', board: { cols: [{ id: 'a', name: 'Idee', status: 'todo' }] }, tasks: [] }), 'kanban');
  assert.equal(crea({ name: 'P', view: 'boh', tasks: [] }), 'list');
});

// ── API v1 ───────────────────────────────────────────────────
test('API v1: progetti creati e modificati con la vista, valori e permessi controllati', async () => {
  const [anna, bea, carla] = ['anna', 'bea', 'carla'].map(persona);
  const chiave = (u, scope = 'write') => { const k = db.createApiKey(u, { name: 'k', scope }); return async (p, method = 'GET', body = undefined) => { const r = await fetch(`${base}/api/v1/projects${p}`, { method, headers: { Authorization: 'Bearer ' + k, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }); return [r.status, await r.json()]; }; };
  const A = chiave(anna), W = chiave(bea), R = chiave(carla);
  const [st, { project: p }] = await A('', 'POST', { name: ' Casa ' });
  assert.deepEqual([st, p.name, p.view, p.parent_id, vista(p.id)], [201, 'Casa', 'list', null, 'list']);
  const [, { project: f }] = await A('', 'POST', { name: 'Bagno', color: '#112233', parent_id: p.id, view: 'gantt' });
  assert.deepEqual([f.color, f.parent_id, f.view], ['#112233', p.id, 'gantt']);
  assert.ok(f.position === undefined && nelDb(f.id).position > nelDb(p.id).position);
  assert.deepEqual((await A(`/${p.id}`, 'PATCH', { view: 'kanban' }))[1].project, { ...p, view: 'kanban' });
  assert.equal((await A(''))[1].projects.find((x) => x.id === p.id).view, 'kanban');
  // Rifiutati, senza scrivere nulla.
  const tutti = () => db.raw.prepare('SELECT COUNT(*) n FROM projects').get().n, quanti = tutti(), box = db.liveProjects(anna).find((x) => x.inbox_project).id;
  for (const [url, method, body, atteso] of [
    ['', 'POST', { name: 'X', view: 'board' }, 400], ['', 'POST', { name: 'X', view: null }, 400], ['', 'POST', {}, 400], ['', 'POST', { name: 'X', color: 'rosso' }, 400],
    ['', 'POST', { name: 'X', parent_id: 'vp-non-esiste' }, 404], ['', 'POST', { name: 'X', parent_id: box }, 400],
    [`/${p.id}`, 'PATCH', { view: 'boh' }, 400], [`/${p.id}`, 'PATCH', { name: ' ' }, 400], [`/${p.id}`, 'PATCH', { parent_id: f.id, name: 'Giro' }, 400],
    ['/vp-non-esiste', 'PATCH', { view: 'list' }, 404], [`/${box}`, 'PATCH', { name: 'Altro' }, 400], [`/${box}`, 'PATCH', { parent_id: p.id }, 400],
  ]) assert.equal((await A(url, method, body))[0], atteso, `${method} ${url} ${JSON.stringify(body)}`);
  assert.deepEqual([tutti(), nelDb(p.id).name, vista(p.id)], [quanti, 'Casa', 'kanban']);
  assert.equal((await A(`/${box}`, 'PATCH', { view: 'kanban' }))[1].project.view, 'kanban');
  // Un padre archiviato non prende progetti nuovi; chi c'è già si modifica ancora.
  const [, { project: arch }] = await A('', 'POST', { name: 'Archiviato' }), [, { project: dentro }] = await A('', 'POST', { name: 'Dentro', parent_id: arch.id });
  db.raw.prepare('UPDATE projects SET archived_at = 1 WHERE id = ?').run(arch.id);
  assert.equal((await A('', 'POST', { name: 'X', parent_id: arch.id }))[0], 400);
  assert.equal((await A(`/${f.id}`, 'PATCH', { parent_id: arch.id }))[0], 400);
  assert.deepEqual([(await A(`/${dentro.id}`, 'PATCH', { name: 'Dentro 2', view: 'gantt', parent_id: arch.id }))[0], nelDb(dentro.id).name, vista(dentro.id), nelDb(f.id).parent_id], [200, 'Dentro 2', 'gantt', p.id]);
  // Permessi.
  db.shareProject(anna, p.id, bea, 'write'); db.shareProject(anna, p.id, carla, 'read');
  assert.equal((await W(`/${p.id}`, 'PATCH', { view: 'calendar' }))[1].project.view, 'calendar');
  assert.equal((await W(`/${p.id}`, 'PATCH', { name: 'Mio' }))[0], 403);
  assert.equal((await R(`/${p.id}`, 'PATCH', { view: 'list' }))[0], 403);
  assert.equal((await chiave(anna, 'read')(`/${p.id}`, 'PATCH', { view: 'list' }))[0], 403);
  assert.deepEqual([nelDb(p.id).name, vista(p.id)], ['Casa', 'calendar']);
});

// ── Copia dei propri dati ────────────────────────────────────
// Riscrive raptor.json dentro la copia, come l'avrebbe fatta una versione di prima.
async function riscrivi(blob, fn) {
  const zip = await B.unpack(blob), files = [];
  for (const [name, get] of zip) {
    let data = await get();
    if (name === 'raptor.json') { const doc = JSON.parse(await data.text()); fn(doc); data = JSON.stringify(doc); }
    files.push({ name, data });
  }
  return B.pack(files);
}

test('copia: la vista si salva e torna, su un telefono e su un altro account', async () => {
  const S = device(null), p = S.saveProject({ name: 'Casa', view: 'gantt' });
  S.setProjectView(S.inbox().id, 'kanban');
  const { blob } = await B.exportAll(S, { storage: S.localStorage }), doc = await B.read(blob);
  assert.equal(doc.projects.find((x) => x.id === p.id).view, 'gantt');
  const Z = device(null);
  await B.restore(Z, doc, { storage: Z.localStorage });
  assert.deepEqual([Z.projectView(p.id), Z.projectView(Z.inbox().id)], ['gantt', 'list']); // In arrivo c'era già: si cambia solo se lo si chiede
  await B.restore(Z, doc, { storage: Z.localStorage, overwrite: true });
  assert.equal(Z.projectView(Z.inbox().id), 'kanban');
  const C = device(persona('copia'));
  await C.tutto();
  await B.restore(C, doc, { storage: C.localStorage });
  assert.equal(vista(p.id), 'gantt');
  // Cambiata dopo la copia: resta quella di adesso, salvo «riporta alla copia».
  C.setProjectView(p.id, 'list');
  await C.tutto();
  await B.restore(C, doc, { storage: C.localStorage });
  assert.equal(vista(p.id), 'list');
  await B.restore(C, doc, { storage: C.localStorage, overwrite: true });
  assert.equal(vista(p.id), 'gantt');
});

test('copia fatta prima della vista: vale quella scelta allora, e dove manca non è una differenza', async () => {
  const S = device(null), [scelta, vuota] = ['Scelta', 'Vuota'].map((name) => S.saveProject({ name, view: 'kanban' }));
  const blob = await riscrivi((await B.exportAll(S, { storage: S.localStorage })).blob, (doc) => { for (const p of doc.projects) delete p.view; doc.prefs.views = { [scelta.id]: 'calendar' }; });
  const doc = await B.read(blob), Z = device(null);
  await B.restore(Z, doc, { storage: Z.localStorage });
  assert.deepEqual([scelta, vuota].map((p) => Z.projectView(p.id)), ['calendar', 'list']);
  const { stats } = (await B.check(S, doc, { storage: S.localStorage })).preview(true);
  assert.deepEqual([stats.projects.change, stats.projects.same], [1, 1]);
  await B.restore(S, doc, { storage: S.localStorage, overwrite: true });
  assert.deepEqual([scelta, vuota].map((p) => S.projectView(p.id)), ['calendar', 'kanban']);
});

test('copia appena fatta di un progetto senza vista: uguale ai dati, anche con sezioni nate da colonne', async () => {
  const id = 'vp-copia-' + ++n, S = device(null);
  Object.assign(S.snapshot().projects, { [id]: riga(id, { view: null }) });
  S.saveSection({ id: M.colSectionId(id, 'c4'), project_id: id, name: 'Idee' });
  const doc = await B.read((await B.exportAll(S, { storage: S.localStorage })).blob);
  assert.equal(doc.projects.find((x) => x.id === id).view, null);
  const { stats } = (await B.check(S, doc, { storage: S.localStorage })).preview(true);
  assert.deepEqual([stats.projects.change, stats.projects.same], [0, 1]);
});
