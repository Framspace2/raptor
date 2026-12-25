// Ordine manuale (F1, #83; spec #131, ticket #133): riparazioni dalla
// revisione. Passaggio a Manuale con la card «Adesso» e con più sezioni,
// sottotask per posizione anche in Automatico, task arrivati senza posto in
// Oggi e Prossimi, il + in un giorno, sync fra due dispositivi, fratelli con
// la stessa regola su app e server, permessi prima delle posizioni, pulizia.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-ordine-rip-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const titles = (list) => list.map((t) => t.title);
const oggi = M.today(), domani = M.addDays(oggi, 1);

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
// Senza server (l'app sul telefono) o con un server finto: fetch risponde con reply(body).
function avvia({ dati = null, reply = null } = {}) {
  const mem = new Map(dati || []);
  const fetch = async (url, opts) => {
    if (!reply) throw new Error('rete');
    return { status: 200, ok: true, json: async () => reply(JSON.parse(opts.body)) };
  };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  const S = window.RaptorStore;
  S.start();
  return S;
}
const oggiDi = (S) => S.tasks().filter((t) => t.due_date === oggi && t.status !== 'done');

test('Oggi prima delle 9: con la card «Adesso» in testa all\'ordine mostrato, Spesa in cima a «Poi oggi» resta dopo Riunione', () => {
  const S = avvia();
  // Un'ora che non è ancora passata: Riunione non è in ritardo ed è la card «Adesso».
  const ri = S.saveTask({ title: 'Riunione', due_date: oggi, due_time: '23:59' });
  const bo = S.saveTask({ title: 'Bolletta', due_date: oggi, priority: 1 });
  const sp = S.saveTask({ title: 'Spesa', due_date: oggi });
  assert.equal(M.isLate(S.task(ri.id)), false);
  const shown = S.sorted('today', oggiDi(S));
  assert.deepEqual(titles(shown), ['Riunione', 'Bolletta', 'Spesa']);
  // app.js passa l'ordine mostrato con la card in testa (data-lead) e l'indice dopo di lei.
  assert.ok(S.reorder('today', [ri.id, bo.id, sp.id], sp.id, 1));
  assert.equal(S.sortMode('today'), 'manual');
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Riunione', 'Spesa', 'Bolletta']);
});

test('primo trascinamento in un progetto con due sezioni: anche l\'altra sezione tiene l\'ordine automatico che si vedeva', () => {
  const S = avvia();
  const p = S.saveProject({ name: 'Casa' }).id, key = 'project:' + p;
  const s1 = S.saveSection({ project_id: p, name: 'Uno' }), s2 = S.saveSection({ project_id: p, name: 'Due' });
  // Creati senza data né priorità (posizioni in ordine di creazione), poi date e priorità
  // cambiate: non fanno perdere il posto, quindi l'ordine automatico è diverso da quello delle posizioni.
  const crea = (sec, list) => list.map(([title, f]) => [S.saveTask({ title, project_id: p, section_id: sec }), f]).forEach(([t, f]) => S.saveTask({ id: t.id, ...f }));
  crea(s1.id, [['A senza data', {}], ['A tardi', { due_time: '18:00', priority: 2 }], ['A presto', { due_time: '08:00' }]]);
  crea(s2.id, [['B p4', {}], ['B p1', { priority: 1 }], ['B domani', { due_time: '07:00' }]]);
  const fila = (sec) => S.sorted(key, S.tasks().filter((t) => t.section_id === sec && t.status !== 'done'));
  const due = titles(fila(s2.id));
  assert.deepEqual(due, ['B domani', 'B p1', 'B p4']);
  const uno = fila(s1.id);
  assert.deepEqual(titles(uno), ['A presto', 'A tardi', 'A senza data']);
  assert.ok(S.reorder(key, uno.map((t) => t.id), uno[1].id, 0));
  assert.equal(S.sortMode(key), 'manual');
  assert.deepEqual(titles(fila(s1.id)), ['A tardi', 'A presto', 'A senza data']);
  assert.deepEqual(titles(fila(s2.id)), due);
});

test('sottotask: in Automatico per posizione (come prima, A3), non per data o priorità; anche con un server vecchio', () => {
  const sottotask = (S) => {
    const pa = S.saveTask({ title: 'Padre' });
    let i = 0;
    for (const f of [{ title: 'K1' }, { title: 'K2 p1', priority: 1 }, { title: 'K3 oggi', due_date: oggi }]) S.saveTask({ ...f, parent_id: pa.id, position: Date.now() + i++ });
    return { pa, figli: () => S.sorted('task:' + pa.id, S.children(pa.id)) };
  };
  const { pa, figli } = sottotask(avvia());
  assert.deepEqual(titles(figli()), ['K1', 'K2 p1', 'K3 oggi']);
  // Già salvati con le posizioni di prima (ora di creazione): l'ordine visibile non cambia.
  assert.ok(pa);
  const server = ['raptor.server', JSON.stringify({ url: 'http://srv', token: 't' })];
  const S = avvia({ dati: [server], reply: () => ({ tasks: [], projects: [], rev: 5 }) });
  assert.equal(S.manualSupported(), false);
  const v = sottotask(S);
  assert.deepEqual(titles(v.figli()), ['K1', 'K2 p1', 'K3 oggi']);
  // Il + «dopo» di A3 (positionAfter) mette il nuovo subito dopo K1, anche col server vecchio.
  const k1 = S.children(v.pa.id)[0];
  S.saveTask({ title: 'Dopo K1', parent_id: v.pa.id, position: M.positionAfter(v.pa.id, k1.id, S.tasks(), {}) });
  assert.deepEqual(titles(v.figli()), ['K1', 'Dopo K1', 'K2 p1', 'K3 oggi']);
});

test('Oggi in Manuale: un task arrivato senza posto (collaboratore, API) prende il suo alla prima visualizzazione e poi non si sposta per ora o priorità', () => {
  const vecchio = { tasks: {
    a0000000aa: { id: 'a0000000aa', title: 'A', due_date: oggi, priority: 1, status: 'todo', position: 1, updated_at: 1 },
    b0000000bb: { id: 'b0000000bb', title: 'B', due_date: oggi, priority: 2, status: 'todo', position: 2, updated_at: 1 },
    c0000000cc: { id: 'c0000000cc', title: 'Da fuori', due_date: oggi, priority: 3, status: 'todo', position: 3, updated_at: 1 } },
  projects: {}, events: {}, alarms: {}, sections: {}, since: 0, mu: 1,
  taskOrder: { 'today:a0000000aa': { position: 1, day: oggi, updated_at: 1 }, 'today:b0000000bb': { position: 2, day: oggi, updated_at: 1 } },
  viewSort: { today: { mode: 'manual', updated_at: 1 } } };
  const S = avvia({ dati: [['raptor.data.v1', JSON.stringify(vecchio)]] });
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['A', 'B', 'Da fuori']);
  // Diventa p1: con la sola regola salirebbe in cima; ha già il suo posto e resta.
  S.saveTask({ id: 'c0000000cc', priority: 1, due_time: '23:58' });
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['A', 'B', 'Da fuori']);
});

test('il + lasciato fra due righe di un giorno (Oggi e Prossimi) nasce lì con quel giorno', () => {
  const S = avvia();
  const a = S.saveTask({ title: 'A', due_date: oggi, priority: 1 });
  const b = S.saveTask({ title: 'B', due_date: oggi, priority: 2 });
  let n = S.placeNew('today', [a.id, b.id], 1, { title: 'Nuovo', due_date: oggi });
  assert.equal(S.task(n.id).due_date, oggi);
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['A', 'Nuovo', 'B']);
  const g = M.addDays(oggi, 4);
  const x = S.saveTask({ title: 'X', due_date: g, priority: 1 });
  const y = S.saveTask({ title: 'Y', due_date: g, priority: 2 });
  n = S.placeNew('upcoming', [x.id, y.id], 1, { title: 'In mezzo', due_date: g, priority: 4 });
  assert.equal(S.task(n.id).due_date, g);
  assert.deepEqual(titles(S.sorted('upcoming', S.tasks().filter((t) => t.due_date === g))), ['X', 'In mezzo', 'Y']);
  assert.equal(S.sortMode('upcoming'), 'manual');
});

// ── server ──────────────────────────────────────────────────
function withToken(token) {
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
const uid = (name) => db.getUserByUsername(name).id;
const raw = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
const now = Date.now();
let A, B, Bold, Cold;
const P = 'proj-riparaz1';
const row = (id, title, f = {}) => ({ id, title, project_id: P, status: 'todo', due_date: null, due_time: null, priority: 0, updated_at: now, created_at: now, ...f });

test('server, preparazione: Anna con un progetto condiviso in sola lettura con Bruno; Carlo non lo vede', async () => {
  for (const u of ['anna', 'bruno', 'carlo']) db.createUser({ username: u, password: 'password-lunga' });
  A = withToken(db.createDevice(uid('anna'), 'nuova'));
  B = withToken(db.createDevice(uid('bruno'), 'nuova'));
  Bold = withToken(db.createDevice(uid('bruno'), 'vecchia'));
  Cold = withToken(db.createDevice(uid('carlo'), 'vecchia'));
  // Due vicine senza spazio in mezzo: un task piazzato fra loro farebbe rinumerare la lista.
  const r = await A('/api/sync', { body: { since: 0, order: 1, projects: [{ id: P, name: 'Casa', updated_at: now }],
    tasks: [row('vicina-001', 'Uno', { priority: 1, position: 1 }), row('vicina-002', 'Due', { priority: 3, position: 1 + 1e-9 })] } });
  assert.equal(r.status, 200);
  db.shareProject(uid('anna'), P, uid('bruno'), 'read');
});

test('APK vecchio senza permesso di scrittura: i task di Anna non si rinumerano (né position, né updated_at, né rev)', async () => {
  const stato = (id) => { const t = raw(id); return [t.position, t.updated_at, t.rev]; };
  const prima = ['vicina-001', 'vicina-002'].map(stato);
  // Un p2 nuovo in quel progetto entrerebbe fra le due vicine e le farebbe rinumerare.
  // Bruno (sola lettura) da un APK vecchio: il task va nel suo In arrivo.
  await Bold('/api/sync', { body: { since: 0, tasks: [row('bruno-0001', 'Di Bruno', { priority: 2, updated_at: Date.now() })] } });
  // Carlo non vede il progetto: anche il suo va nel suo In arrivo.
  await Cold('/api/sync', { body: { since: 0, tasks: [row('carlo-0001', 'Di Carlo', { priority: 2, updated_at: Date.now() })] } });
  assert.deepEqual(['vicina-001', 'vicina-002'].map(stato), prima);
  assert.notEqual(raw('bruno-0001').project_id, P);
  assert.notEqual(raw('carlo-0001').project_id, P);
  // Bruno rimanda «Due» a oggi: rifiutato. La riga riparte verso di lui (rev nuovo), ma posizione e updated_at restano, e «Uno» non si tocca.
  await Bold('/api/sync', { body: { since: 0, tasks: [{ ...row('vicina-002', 'Due', { priority: 3 }), due_date: oggi, updated_at: Date.now() }] } });
  assert.deepEqual(stato('vicina-001'), prima[0]);
  assert.deepEqual(stato('vicina-002').slice(0, 2), prima[1].slice(0, 2));
  assert.equal(raw('vicina-002').due_date, null);
});

test('APK vecchio di Anna: il task fra due vicine senza spazio entra e la lista si rinumera, dopo la scrittura', async () => {
  const V = withToken(db.createDevice(uid('anna'), 'vecchia'));
  await V('/api/sync', { body: { since: 0, tasks: [row('vicina-mid', 'In mezzo', { priority: 2, updated_at: Date.now() })] } });
  const fila = M.sortTasks(db.raw.prepare("SELECT * FROM tasks WHERE project_id = ? AND deleted = 0 AND status != 'done'").all(P), 'manual');
  assert.deepEqual(titles(fila), ['Uno', 'In mezzo', 'Due']);
  assert.deepEqual(fila.map((t) => t.position), [1, 2, 3]);
});

test('stessi fratelli su app e server: un orfano (padre eliminato) vale come radice della sua sezione', () => {
  const parentOf = (ids) => (t) => (t.parent_id && ids[t.parent_id]) || null;
  const vivi = { padre0001: { id: 'padre0001' } };
  const orfano = { id: 'orfano001', project_id: 'p', parent_id: 'mancante1', section_id: null };
  const radice = { id: 'radice001', project_id: 'p', parent_id: null, section_id: undefined };
  const figlio = { id: 'figlio001', project_id: 'p', parent_id: 'padre0001', section_id: null };
  assert.equal(M.sameSiblings(orfano, radice, parentOf(vivi)), true);
  assert.equal(M.sameSiblings(orfano, figlio, parentOf(vivi)), false);
  assert.equal(M.sameSiblings(figlio, { ...figlio, id: 'figlio002' }, parentOf(vivi)), true);
  assert.equal(M.sameSiblings(radice, { ...radice, id: 'altra0001', section_id: 'sez' }, parentOf(vivi)), false);
});

test('server: un orfano mandato da un APK vecchio entra fra le radici (come nell\'app), non fra i figli del padre eliminato', async () => {
  const V = withToken(db.createDevice(uid('anna'), 'vecchia2'));
  await A('/api/sync', { body: { since: 0, order: 1, tasks: [row('padre-mort', 'Padre', { position: 50, deleted: 1, updated_at: Date.now() })] } });
  await V('/api/sync', { body: { since: 0, tasks: [row('orfano-new', 'Orfano', { parent_id: 'padre-mort', priority: 1, updated_at: Date.now() })] } });
  // Fra le radici aperte (Uno p1, In mezzo p2, Due p3) un p1 entra dopo Uno.
  const radici = M.sortTasks(db.raw.prepare("SELECT * FROM tasks WHERE project_id = ? AND deleted = 0 AND status != 'done'").all(P), 'manual');
  assert.deepEqual(titles(radici), ['Uno', 'Orfano', 'In mezzo', 'Due']);
  assert.equal(raw('orfano-new').position, 1.5);
});

test('due dispositivi: il secondo riceve via sync l\'ordine personale e la scelta Manuale del primo', async () => {
  const server = (token) => ['raptor.server', JSON.stringify({ url: base, token })];
  const t1 = db.createDevice(uid('anna'), 'telefono'), t2 = db.createDevice(uid('anna'), 'pc');
  const relay = (token) => async (body) => (await withToken(token)('/api/sync', { body })).json;
  const uno = avvia({ dati: [server(t1)], reply: relay(t1) });
  await uno.sync();
  const a = uno.saveTask({ title: 'Prima', due_date: oggi, priority: 1 });
  const b = uno.saveTask({ title: 'Seconda', due_date: oggi });
  await uno.sync();
  assert.ok(uno.reorder('today', [a.id, b.id], b.id, 0));
  await uno.sync();
  const due = avvia({ dati: [server(t2)], reply: relay(t2) });
  await due.sync();
  assert.equal(due.manualSupported(), true);
  assert.equal(due.sortMode('today'), 'manual');
  assert.deepEqual(titles(due.sorted('today', due.tasks().filter((t) => [a.id, b.id].includes(t.id)))), ['Seconda', 'Prima']);
});

test('pulizia: la scelta Automatico/Manuale di un task o progetto eliminato da tempo sparisce, le altre restano', () => {
  const u = uid('anna');
  db.applyChanges(u, { view_sort: [
    { view_key: 'task:sparito-01', mode: 'manual', updated_at: 10 }, { view_key: 'project:sparito-02', mode: 'manual', updated_at: 10 },
    { view_key: 'project:' + P, mode: 'manual', updated_at: 10 }, { view_key: 'task:vicina-001', mode: 'manual', updated_at: 10 }, { view_key: 'today', mode: 'manual', updated_at: 10 }] });
  db.purgeTombstones();
  const keys = db.raw.prepare('SELECT view_key FROM view_sort WHERE user_id = ?').all(u).map((r) => r.view_key).sort();
  assert.deepEqual(keys, ['project:' + P, 'task:vicina-001', 'today'].sort());
});
