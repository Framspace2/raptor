// Ordine manuale (F1, #83; spec #131): posti automatici che non vincono mai su
// un trascinamento, posto calcolato sulla riga già unita per un APK vecchio,
// gruppi già ordinati a mano che il primo trascinamento di un altro (o un
// import) non riscrive, Annulla di tutte le posizioni, import che tocca solo le
// viste dei progetti in cui crea task.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-ordine-gruppi-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const I = require('../public/js/importer.js');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  db.createUser({ username: 'anna', password: 'password-lunga' });
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const titles = (list) => list.map((t) => t.title);
const oggi = M.today(), domani = M.addDays(oggi, 1);
const uid = (name) => db.getUserByUsername(name).id;
const raw = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
// Senza server (l'app sul telefono) o con un server: fetch risponde con reply(body).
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
const diOggi = (S) => S.sorted('today', S.tasks().filter((t) => t.due_date === oggi && t.status !== 'done'));
async function invia(token, body) {
  const r = await fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
  assert.equal(r.status, 200);
  return r.json();
}
// Un dispositivo di un utente, collegato al server vero.
function dispositivo(nome, utente) {
  const token = db.createDevice(uid(utente), nome);
  return avvia({ dati: [['raptor.server', JSON.stringify({ url: base, token })]], reply: (b) => invia(token, b) });
}

// ── 1. Posti automatici e trascinamenti ─────────────────────
// Due dispositivi con Oggi in Manuale (A, B) e un task C arrivato da fuori, che nessuno dei due ha ancora mostrato.
async function dueDispositivi(nome) {
  db.createUser({ username: nome, password: 'password-lunga' });
  const uno = dispositivo('uno', nome), due = dispositivo('due', nome);
  await uno.sync();
  const a = uno.saveTask({ title: 'A', due_date: oggi, priority: 1 }), b = uno.saveTask({ title: 'B', due_date: oggi, priority: 2 });
  uno.reorder('today', [a.id, b.id], b.id, 1);
  await uno.sync();
  db.applyChanges(uid(nome), { tasks: [{ id: 'fuori-' + nome, title: 'C', due_date: oggi, priority: 3 }], place: true });
  await uno.sync();
  await due.sync();
  assert.equal(due.sortMode('today'), 'manual');
  return { uno, due, c: 'fuori-' + nome };
}

test('un dispositivo non aggiornato che mostra Oggi non sovrascrive il trascinamento fatto sull\'altro', async () => {
  const { uno, due, c } = await dueDispositivi('mostra');
  uno.reorder('today', diOggi(uno).map((t) => t.id), c, 0);
  await uno.sync();
  assert.deepEqual(titles(diOggi(due)), ['A', 'B', 'C']);   // disegna prima della risposta del sync
  await due.sync();
  await uno.sync();
  assert.deepEqual(titles(diOggi(due)), ['C', 'A', 'B']);
  assert.deepEqual(titles(diOggi(uno)), ['C', 'A', 'B']);
});

test('lo stesso se il dispositivo non aggiornato crea un task e piazza anche gli altri', async () => {
  const { uno, due, c } = await dueDispositivi('creatask');
  uno.reorder('today', diOggi(uno).map((t) => t.id), c, 0);
  await uno.sync();
  due.saveTask({ title: 'D', due_date: oggi });
  await due.sync();
  await uno.sync();
  assert.deepEqual(titles(diOggi(due)), ['C', 'A', 'B', 'D']);
  assert.deepEqual(titles(diOggi(uno)), ['C', 'A', 'B', 'D']);
});

test('anche i vicini del task trascinato contano come scelti: un dispositivo con una lista diversa non li sposta', async () => {
  const nome = 'vicini';
  db.createUser({ username: nome, password: 'password-lunga' });
  const uno = dispositivo('uno', nome), due = dispositivo('due', nome);
  await uno.sync();
  uno.setSort('today', 'manual');
  await uno.sync();
  db.applyChanges(uid(nome), { tasks: [1, 2, 3, 4].map((n) => ({ id: 'vicini-x' + n, title: 'X' + n, due_date: oggi, priority: n })), place: true });
  await uno.sync(); await due.sync();
  uno.saveTask({ id: 'vicini-x1', status: 'done' });   // prima di mostrare Oggi: qui i posti automatici partono da X2
  uno.reorder('today', diOggi(uno).map((t) => t.id), 'vicini-x4', 1);
  assert.deepEqual(titles(diOggi(uno)), ['X2', 'X4', 'X3']);
  await uno.sync();
  assert.deepEqual(titles(diOggi(due)), ['X1', 'X2', 'X3', 'X4']);   // disegna prima della risposta del sync
  await due.sync(); await uno.sync();
  assert.deepEqual(titles(diOggi(due)), ['X2', 'X4', 'X3']);
  assert.deepEqual(titles(diOggi(uno)), ['X2', 'X4', 'X3']);
});

test('a pari merito (due posti automatici per lo stesso task) i dispositivi convergono', async () => {
  const { uno, due, c } = await dueDispositivi('parimerito');
  diOggi(uno);
  due.saveTask({ id: c, due_time: '23:59', priority: 1 });   // qui la regola lo mette in cima
  assert.deepEqual(titles(diOggi(due)), ['C', 'A', 'B']);
  await Promise.all([uno.sync(), due.sync()]);
  await uno.sync(); await due.sync(); await uno.sync();
  assert.deepEqual(titles(diOggi(uno)), titles(diOggi(due)));
});

// ── 2. APK vecchio con dati superati ────────────────────────
test('APK vecchio con data o sezione superate: se cambia solo il titolo il posto resta; se cambia la data si ripiazza nella riga unita', async () => {
  const token = db.createDevice(uid('anna'), 'vecchia'), P = 'proj-unione1', S1 = 'sez-unione-1', S2 = 'sez-unione-2', t0 = Date.now() - 60000;
  const riga = (id, title, f = {}) => ({ id, title, project_id: P, status: 'todo', due_date: oggi, priority: 0, created_at: t0, updated_at: t0, ...f });
  await invia(token, { since: 0, order: 1, projects: [{ id: P, name: 'Unione', updated_at: t0 }], sections: [S1, S2].map((id, i) => ({ id, project_id: P, name: id, position: i + 1, updated_at: t0 })),
    tasks: [riga('unione-aa', 'A', { position: 1, priority: 1 }), riga('unione-bb', 'B', { position: 2, priority: 2 }), riga('unione-zz', 'Z', { position: -5 }),
      riga('unione-s1', 'In S2', { section_id: S2, position: 7 }), riga('unione-s2', 'In S2 p1', { section_id: S2, position: 8, priority: 1 })] });
  const manda = (id, vecchi, cambi) => {
    const { rev, user_id, ...ora } = raw(id), b = { ...ora, ...vecchi, updated_at: t0 - 1 };
    return invia(token, { since: 0, tasks: [{ ...b, ...cambi, position: 99, updated_at: Date.now(), _base: b }] });
  };
  // Altrove Z è passato da domani a oggi: l'APK ha ancora domani e cambia solo il titolo.
  await manda('unione-zz', { due_date: domani }, { title: 'Z nuovo' });
  assert.deepEqual([raw('unione-zz').title, raw('unione-zz').due_date, raw('unione-zz').position], ['Z nuovo', oggi, -5]);
  // Altrove era in S1, ora è in S2.
  await manda('unione-s1', { section_id: S1 }, { notes: 'nota' });
  assert.deepEqual([raw('unione-s1').notes, raw('unione-s1').section_id, raw('unione-s1').position], ['nota', S2, 7]);
  // Cambia davvero la data: posto nuovo con la regola, e non quello mandato dall'APK.
  await manda('unione-zz', {}, { due_date: domani });
  assert.deepEqual([raw('unione-zz').due_date, raw('unione-zz').position], [domani, 3]);
  // Cambia la data con la sezione superata: entra fra i task della sezione vera.
  await manda('unione-s1', { section_id: S1 }, { due_date: domani });
  assert.deepEqual([raw('unione-s1').section_id, raw('unione-s1').position], [S2, 9]);
});

// ── 3. Gruppi ordinati a mano ───────────────────────────────
function progetto(S, nome, sezioni) {
  const p = S.saveProject({ name: nome }).id, key = 'project:' + p;
  const sec = Object.fromEntries(sezioni.map((n) => [n, S.saveSection({ project_id: p, name: n }).id]));
  // Creati senza priorità e cambiati dopo: l'ordine mostrato non è quello delle posizioni.
  const crea = (n, list) => list.map(([title]) => S.saveTask({ title, project_id: p, section_id: sec[n] || null })).forEach((t, i) => S.saveTask({ id: t.id, priority: list[i][1] }));
  const fila = (n) => S.sorted(key, S.tasks().filter((t) => t.project_id === p && !t.parent_id && (t.section_id || null) === (sec[n] || null) && t.status !== 'done'));
  const trascina = (n, title, index) => { const ids = fila(n); const out = {}; assert.ok(S.reorder(key, ids.map((t) => t.id), ids.find((t) => t.title === title).id, index, {}, out)); return out; };
  return { p, key, sec, crea, fila, trascina };
}

test('primo trascinamento da Automatico: la sezione già ordinata a mano resta, quella mai ordinata prende l\'ordine mostrato', () => {
  const S = avvia(), c = progetto(S, 'Casa', ['Uno', 'Due', 'Tre']);
  for (const n of ['Uno', 'Due', 'Tre']) c.crea(n, [[n + ' p3', 3], [n + ' p2', 2], [n + ' p1', 1]]);
  c.trascina('Due', 'Due p3', 1);                            // Anna
  const anna = ['Due p1', 'Due p3', 'Due p2'];
  assert.deepEqual(titles(c.fila('Due')), anna);
  S.setSort(c.key, 'auto');                                  // Bruno guarda in Automatico
  // Intanto in «Tre», che nessuno ha mai ordinato, cambia una priorità ed entra un task con la regola.
  S.saveTask({ id: c.fila('Tre')[2].id, priority: 1, due_date: oggi });
  S.saveTask({ title: 'Tre nuovo', project_id: c.p, section_id: c.sec.Tre, priority: 2 });
  const tre = titles(c.fila('Tre'));
  S.saveTask({ id: c.fila('Tre')[1].id, priority: 3 });
  const treDopo = titles(c.fila('Tre'));
  assert.notDeepEqual(treDopo, tre);
  c.trascina('Uno', 'Uno p3', 0);
  assert.equal(S.sortMode(c.key), 'manual');
  assert.deepEqual(titles(c.fila('Uno')), ['Uno p3', 'Uno p1', 'Uno p2']);
  assert.deepEqual(titles(c.fila('Due')), anna);
  assert.deepEqual(titles(c.fila('Tre')), treDopo);
});

test('Manuale scelto dal menu e poi un trascinamento: anche quel gruppo conta come ordinato a mano', () => {
  const S = avvia(), c = progetto(S, 'Casa', ['Uno', 'Due']);
  for (const n of ['Uno', 'Due']) c.crea(n, [[n + ' p3', 3], [n + ' p2', 2], [n + ' p1', 1]]);
  S.setSort(c.key, 'manual');
  c.trascina('Due', 'Due p1', 1);
  const anna = titles(c.fila('Due'));
  assert.deepEqual(anna, ['Due p3', 'Due p1', 'Due p2']);
  S.setSort(c.key, 'auto');
  c.trascina('Uno', 'Uno p3', 0);
  assert.deepEqual(titles(c.fila('Due')), anna);
});

test('criterio: la sola regola d\'inserimento, anche quando rinumera, non fa contare un gruppo come ordinato a mano', () => {
  let list = [{ id: 'ultimo', priority: 3, position: M.insertSlot([], { id: 'ultimo' }).position }];
  for (let i = 0; i < 60; i++) {
    const t = { id: 'n' + i, priority: i ? 2 : 1 }, slot = M.insertSlot(list, t);
    const nuove = new Map((slot.renumber || []).map((r) => [r.id, r.position]));
    list = M.sortTasks([...list.map((x) => ({ ...x, position: nuove.get(x.id) ?? x.position })), { ...t, position: slot.position }], 'manual');
  }
  assert.deepEqual(list.map((t) => t.id), [...Array(60).keys()].map((i) => 'n' + i).concat('ultimo'));
  assert.ok(list.every((t, i) => !i || t.position > list[i - 1].position));
  assert.equal(M.handOrdered(list), false);
  assert.equal(M.handOrdered([...list, { id: 'x', position: 2.5 }]), true);
});

test('import in un progetto che c\'era già: il gruppo ordinato a mano tiene il suo ordine, i nuovi dopo', () => {
  const S = avvia(), c = progetto(S, 'Lavoro', ['Due']);
  c.crea('', [['p3', 3], ['p2', 2], ['p1', 1]]);
  c.crea('Due', [['Due p3', 3], ['Due p1', 1]]);
  c.trascina('', 'p3', 1);
  S.setSort(c.key, 'auto');
  S.importTodoist(I.fromCsv('TYPE,CONTENT,PRIORITY,INDENT,DATE\ntask,Zeta,1,1,\ntask,Alfa,4,1,\nsection,Nuova,,,\ntask,Ultimo,1,1,\ntask,Primo,4,1,\n', 'Lavoro'));
  assert.deepEqual(titles(c.fila('')), ['p1', 'p3', 'p2', 'Zeta', 'Alfa']);
  assert.deepEqual(titles(c.fila('Due')), ['Due p1', 'Due p3']);
  // L'ordine del file conta come scelto: un altro che trascina altrove da Automatico non lo riscrive.
  S.setSort(c.key, 'auto');
  c.trascina('Due', 'Due p3', 0);
  const nuova = S.sections(c.p).find((x) => x.name === 'Nuova').id;
  assert.deepEqual(titles(S.sorted(c.key, S.tasks().filter((t) => t.section_id === nuova))), ['Ultimo', 'Primo']);
});

test('Prossimi: il primo trascinamento in un giorno non perde l\'ordine personale salvato di un altro giorno', () => {
  const S = avvia(), g = [3, 4, 5].map((n) => M.addDays(oggi, n));
  for (const d of g) for (const p of [1, 2, 3]) S.saveTask({ title: 'p' + p, due_date: d, priority: p });
  const fila = (d) => S.sorted('upcoming', S.tasks().filter((t) => t.due_date === d));
  const trascina = (d, title, i) => S.reorder('upcoming', fila(d).map((t) => t.id), fila(d).find((t) => t.title === title).id, i);
  trascina(g[0], 'p3', 0);
  S.setSort('upcoming', 'auto');
  assert.deepEqual(titles(fila(g[0])), ['p1', 'p2', 'p3']);
  trascina(g[1], 'p2', 0);
  assert.deepEqual(titles(fila(g[0])), ['p3', 'p1', 'p2']);
  assert.deepEqual(titles(fila(g[1])), ['p2', 'p1', 'p3']);
  assert.deepEqual(titles(fila(g[2])), ['p1', 'p2', 'p3']);
});

// ── 4. Annulla ──────────────────────────────────────────────
test('Annulla del primo trascinamento: tornano le posizioni di tutti i gruppi', () => {
  const S = avvia(), c = progetto(S, 'Casa', ['Uno', 'Due']);
  for (const n of ['Uno', 'Due']) c.crea(n, [[n + ' p3', 3], [n + ' p2', 2], [n + ' p1', 1]]);
  const foto = () => Object.fromEntries(S.tasks().map((t) => [t.title, t.position]));
  const prima = foto();
  const out = c.trascina('Uno', 'Uno p3', 0);
  assert.notDeepEqual(foto(), prima);
  out.undo();
  assert.deepEqual(foto(), prima);
});

test('Annulla in Oggi: tornano i posti personali di tutti, anche rinumerati', () => {
  const S = avvia();
  for (const p of [1, 2, 3]) S.saveTask({ title: 'p' + p, due_date: oggi, priority: p });
  const trascina = (title, i) => { const out = {}, l = diOggi(S); S.reorder('today', l.map((t) => t.id), l.find((t) => t.title === title).id, i, {}, out); return out; };
  trascina('p3', 0);
  S.setSort('today', 'auto');
  const out = trascina('p2', 0);                             // da Automatico: riscrive tutto il giorno
  assert.deepEqual(titles(diOggi(S)), ['p2', 'p1', 'p3']);
  out.undo();
  assert.deepEqual(titles(diOggi(S)), ['p3', 'p1', 'p2']);
});

test('Annulla di un task portato in un altro giorno di Prossimi: torna al suo posto, e gli altri anche', () => {
  const S = avvia(), [g1, g2] = [3, 4].map((n) => M.addDays(oggi, n));
  for (const d of [g1, g2]) for (const p of [1, 2, 3]) S.saveTask({ title: 'p' + p, due_date: d, priority: p });
  const fila = (d) => S.sorted('upcoming', S.tasks().filter((t) => t.due_date === d));
  const porta = (da, title, a, i) => { const out = {}, t = fila(da).find((x) => x.title === title); S.reorder('upcoming', fila(a).map((x) => x.id), t.id, i, da === a ? {} : { due_date: a }, out); return { out, id: t.id }; };
  porta(g1, 'p3', g1, 0);
  const prima = [g1, g2].map((d) => titles(fila(d)));
  const { out, id } = porta(g1, 'p1', g2, 2);
  assert.deepEqual(titles(fila(g2)), ['p1', 'p2', 'p1', 'p3']);
  S.saveTask({ id, due_date: g1 });                          // come placeAt: prima i campi, poi i posti
  out.undo();
  assert.deepEqual([g1, g2].map((d) => titles(fila(d))), prima);
});

// ── 5. Import: solo le viste dei progetti in cui crea task ──
test('reimportare lo stesso file non cambia nulla', () => {
  const S = avvia();
  const file = () => I.fromCsv('TYPE,CONTENT,PRIORITY,INDENT,DATE\ntask,Zeta,1,1,\ntask,Alfa,4,1,\ntask,Figlio,1,2,\nsection,Dopo,,,\ntask,Beta,1,1,\nsection,Vuota,,,\n', 'Lavoro');
  S.importTodoist(file());
  const key = 'project:' + S.projects().find((p) => p.name === 'Lavoro').id;
  S.setSort(key, 'auto');
  const foto = () => JSON.stringify([S.tasks(), S.projects(), S.allSections()]);
  const prima = foto();
  const r = S.importTodoist(file());
  assert.deepEqual([r.n, r.skipped], [0, 4]);
  assert.equal(foto(), prima);
  assert.equal(S.sortMode(key), 'auto');
});

test('import con un progetto omonimo in sola lettura: passa a Manuale In arrivo, dove vanno i task, e non il progetto', () => {
  const dati = { tasks: {}, projects: { projlett1: { id: 'projlett1', name: 'Altrui', role: 'read', position: 1, updated_at: 1 } }, events: {}, alarms: {}, sections: {}, since: 0, mu: 1 };
  const S = avvia({ dati: [['raptor.data.v1', JSON.stringify(dati)]] });
  const box = S.inbox().id, file = () => I.fromCsv('TYPE,CONTENT,PRIORITY,INDENT,DATE\ntask,Zeta,1,1,\ntask,Alfa,4,1,\n', 'Altrui');
  S.importTodoist(file());
  assert.equal(S.sortMode('project:projlett1'), 'auto');
  assert.equal(S.sortMode('project:' + box), 'manual');
  assert.deepEqual(titles(S.sorted('project:' + box, S.tasks().filter((t) => t.project_id === box))), ['Zeta', 'Alfa']);
  assert.equal(S.importTodoist(file()).n, 0);
});

test('import con un server che non conosce l\'ordine manuale: i task importati vanno comunque dopo quelli che c\'erano', () => {
  const S = avvia({ dati: [['raptor.server', JSON.stringify({ url: 'http://vecchio', token: 'x' })]] });
  const p = S.saveProject({ name: 'Casa' });
  S.saveTask({ title: 'Esistente', project_id: p.id });
  assert.equal(S.manualSupported(), false);
  S.importTodoist({ projects: [{ key: 'k', name: 'Casa' }], sections: [], tasks: [{ key: 't', project: 'k', title: 'Importato', order: 1 }] });
  assert.deepEqual(titles(S.sorted('project:' + p.id, S.tasks().filter((t) => t.project_id === p.id))), ['Esistente', 'Importato']);
});
