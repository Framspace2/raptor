// Ordine manuale dei task (F1, #83; spec #131, ticket #132): regole in
// model.js, store.js dell'app senza server e con un server vecchio o nuovo,
// /api/sync con app nuova e vecchia, ordine personale e scelta
// Automatico/Manuale per utente, API v1 e migrazione 8. Esempi di F1.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-ordine-'));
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

// ── model.js ────────────────────────────────────────────────
// Oggi di F1: «Riunione alle 9», «Bolletta p1», «Spesa».
const riunione = { id: 'riunione1', title: 'Riunione', due_date: oggi, due_time: '09:00', priority: 0, position: 1 };
const bolletta = { id: 'bolletta1', title: 'Bolletta', due_date: oggi, due_time: null, priority: 1, position: 2 };
const spesa = { id: 'spesa0001', title: 'Spesa', due_date: oggi, due_time: null, priority: 0, position: 3 };
const luca = { id: 'lucaluca1', title: 'Chiama Luca', due_date: oggi, due_time: null, priority: 1 };

test('Automatico: data, ora, priorità; Manuale: la posizione vince su ora e priorità', () => {
  assert.deepEqual(titles(M.sortTasks([spesa, bolletta, riunione])), ['Riunione', 'Bolletta', 'Spesa']);
  const dopo = [{ ...spesa, position: 0 }, riunione, bolletta];
  assert.deepEqual(titles(M.sortTasks(dopo, 'manual')), ['Spesa', 'Riunione', 'Bolletta']);
  assert.deepEqual(titles(M.sortTasks(dopo, 'auto')), ['Riunione', 'Bolletta', 'Spesa']);
});

test('F1: Spesa trascinata in cima, poi «Chiama Luca p1» con Invio entra in cima prima di Spesa; gli altri fermi', () => {
  const manuale = [{ ...spesa, position: 0 }, riunione, bolletta];
  assert.equal(M.insertIndex(manuale, luca), 0);
  const slot = M.insertSlot(manuale, luca);
  assert.deepEqual(slot, { position: -1, renumber: null });
  assert.deepEqual(titles(M.sortTasks([...manuale, { ...luca, position: slot.position }], 'manual')), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
  // In Automatico entrerebbe dopo Bolletta (stessa ora e priorità: dopo chi c'è già).
  assert.equal(M.insertIndex(M.sortTasks([spesa, bolletta, riunione]), luca), 2);
  // Senza nessuno dopo di lui: in coda.
  assert.equal(M.insertIndex([riunione], luca), 1);
});

test('posizione fra due vicine: media; sotto 1e-6 o senza numeri in mezzo si rinumera da 1', () => {
  const l = [{ id: 'a', position: 1 }, { id: 'b', position: 2 }];
  assert.deepEqual(M.sectionSlot(l, 1, 'x'), { position: 1.5, renumber: null });
  assert.deepEqual(M.sectionSlot([{ id: 'a', position: 1 }, { id: 'b', position: 1 + 5e-7 }], 1, 'x'), { position: 2, renumber: [{ id: 'a', position: 1 }, { id: 'b', position: 3 }] });
  // L'ora di creazione (vecchie posizioni): due vicine senza un numero in mezzo.
  const t = 1.7e12, u = t + 2.44140625e-4;
  assert.equal((t + u) / 2 === t || (t + u) / 2 === u, true);
  assert.deepEqual(M.sectionSlot([{ id: 'a', position: t }, { id: 'b', position: u }], 1, 'x').position, 2);
  assert.deepEqual(M.sectionSlot([{ id: 'a', position: t }, { id: 'b', position: t + 1 }], 1, 'x'), { position: t + 0.5, renumber: null });
});

test('perde il posto: nuovo, rimandato, ricorrenza, progetto, sezione, padre, riaperto; ora e priorità no', () => {
  const t = { id: 'x', due_date: oggi, due_time: null, priority: 0, project_id: 'p', section_id: null, parent_id: null, status: 'todo' };
  assert.equal(M.needsPlace(null, t), true);
  assert.equal(M.needsPlace(t, { ...t, due_time: '10:00', priority: 1, title: 'altro' }), false);
  for (const f of [{ due_date: domani }, { project_id: 'q' }, { section_id: 's' }, { parent_id: 'y' }]) assert.equal(M.needsPlace(t, { ...t, ...f }), true);
  assert.equal(M.needsPlace({ ...t, status: 'done' }, t), true);
  assert.equal(M.needsPlace(t, { ...M.nextAfterDone({ ...t, repeat: 'daily' }) }), true);
});

test('In ritardo di Oggi non si riordina; viste e modi', () => {
  assert.equal(M.reorderable({ due_date: M.addDays(oggi, -1), status: 'todo' }, 'today'), false);
  assert.equal(M.reorderable({ due_date: M.addDays(oggi, -1), status: 'todo' }, 'project:abcdefgh'), true);
  assert.equal(M.reorderable({ due_date: oggi, status: 'todo' }, 'today'), true);
  for (const k of ['today', 'upcoming', 'project:abcdefgh', 'task:abc-def_12']) assert.equal(M.isViewKey(k), true, k);
  for (const k of ['oggi', 'project:', 'project:a b', 'label:abcdefgh', null]) assert.equal(M.isViewKey(k), false, String(k));
  assert.deepEqual(M.SORT_MODES, ['auto', 'manual']);
});

test('ordine personale: i non piazzati entrano con la regola, i piazzati restano', () => {
  const pos = new Map([[spesa.id, 1], [riunione.id, 2], [bolletta.id, 3]]);
  assert.deepEqual(titles(M.manualOrder([bolletta, luca, riunione, spesa], (t) => pos.get(t.id) ?? null)), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
});

// ── store.js ────────────────────────────────────────────────
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
// Senza server (l'app sul telefono) o con un server finto: fetch risponde con reply(body).
function avvia({ dati = null, reply = null } = {}) {
  const mem = new Map(dati || []);
  const sent = [];
  const fetch = async (url, opts) => {
    if (!reply) throw new Error('rete');
    const body = JSON.parse(opts.body);
    sent.push(body);
    return { status: 200, ok: true, json: async () => reply(body) };
  };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  const S = window.RaptorStore;
  S.start();
  return { S, sent, mem };
}
const oggiDi = (S) => S.tasks().filter((t) => t.due_date === oggi && t.status !== 'done');

test('store, Oggi di F1: trascini Spesa in cima → Manuale; «Chiama Luca p1» in cima; Automatico e di nuovo Manuale', () => {
  const { S } = avvia();
  assert.equal(S.manualSupported(), true);              // senza server l'ordine a mano funziona sul telefono
  for (const t of [riunione, bolletta, spesa]) S.saveTask({ title: t.title, due_date: t.due_date, due_time: t.due_time, priority: t.priority });
  const shown = S.sorted('today', oggiDi(S));
  assert.equal(S.sortMode('today'), 'auto');
  assert.deepEqual(titles(shown), ['Riunione', 'Bolletta', 'Spesa']);
  const sp = shown[2];
  assert.ok(S.reorder('today', shown.map((t) => t.id), sp.id, 0));
  assert.equal(S.sortMode('today'), 'manual');
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Spesa', 'Riunione', 'Bolletta']);
  S.saveTask({ title: 'Chiama Luca', due_date: oggi, priority: 1 });
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
  assert.ok(S.setSort('today', 'auto'));
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Riunione', 'Bolletta', 'Chiama Luca', 'Spesa']);
  S.setSort('today', 'manual');
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
  // Cambiare solo ora o priorità non fa perdere il posto.
  S.saveTask({ id: sp.id, priority: 1, due_time: '23:59' });
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
  // Rimandato a domani e riportato a oggi: non piazzato, entra con la regola.
  S.saveTask({ id: sp.id, due_date: domani });
  S.saveTask({ id: sp.id, due_date: oggi, priority: 0, due_time: null });
  assert.deepEqual(titles(S.sorted('today', oggiDi(S))), ['Chiama Luca', 'Riunione', 'Bolletta', 'Spesa']);
});

test('store: In ritardo di Oggi non si riordina', () => {
  const { S } = avvia();
  const late = S.saveTask({ title: 'Vecchio', due_date: M.addDays(oggi, -2) });
  const a = S.saveTask({ title: 'A', due_date: oggi });
  assert.equal(S.reorder('today', [a.id], late.id, 0), null);
  assert.equal(S.sortMode('today'), 'auto');
});

test('store, progetto: Spesa in cima è comune; un task nuovo entra con la regola; ora e priorità non spostano, la data sì', () => {
  const { S } = avvia();
  const p = S.saveProject({ name: 'Casa' }).id;
  const key = 'project:' + p;
  const [ri, bo, sp] = [riunione, bolletta, spesa].map((t) => S.saveTask({ title: t.title, project_id: p, due_date: t.due_date, due_time: t.due_time, priority: t.priority }));
  const radici = () => S.tasks().filter((t) => t.project_id === p && !t.parent_id && t.status !== 'done');
  const shown = S.sorted(key, radici());
  assert.deepEqual(titles(shown), ['Riunione', 'Bolletta', 'Spesa']);
  S.reorder(key, shown.map((t) => t.id), sp.id, 0);
  assert.equal(S.sortMode(key), 'manual');
  assert.deepEqual(titles(M.sortTasks(radici(), 'manual')), ['Spesa', 'Riunione', 'Bolletta']);   // le posizioni sono nei task
  const lu = S.saveTask({ title: 'Chiama Luca', project_id: p, due_date: oggi, priority: 1 });
  assert.deepEqual(titles(S.sorted(key, radici())), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
  const before = S.task(ri.id).position;
  S.saveTask({ id: ri.id, priority: 3, due_time: '18:00' });
  assert.equal(S.task(ri.id).position, before);
  S.saveTask({ id: bo.id, due_date: M.addDays(oggi, 30) });
  assert.deepEqual(titles(S.sorted(key, radici())), ['Chiama Luca', 'Spesa', 'Riunione', 'Bolletta']);
  S.saveTask({ id: lu.id, due_date: M.addDays(oggi, 31) });
  assert.deepEqual(titles(S.sorted(key, radici())), ['Spesa', 'Riunione', 'Bolletta', 'Chiama Luca']);
});

test('store: il + lasciato tra A e B nasce lì con la sezione di quel punto', () => {
  const { S } = avvia();
  const p = S.saveProject({ name: 'Libri' }).id;
  const s = S.saveSection({ project_id: p, name: 'Da leggere' });
  const a = S.saveTask({ title: 'A', project_id: p, section_id: s.id });
  const b = S.saveTask({ title: 'B', project_id: p, section_id: s.id });
  const ids = S.sorted('project:' + p, [a, b].map((t) => S.task(t.id))).map((t) => t.id);
  const n = S.placeNew('project:' + p, ids, 1, { title: 'Nuovo', project_id: p, section_id: s.id });
  const fila = M.sortTasks(S.tasks().filter((t) => t.section_id === s.id), 'manual');
  assert.deepEqual(titles(fila), ['A', 'Nuovo', 'B']);
  assert.equal(S.task(n.id).section_id, s.id);
  assert.equal(S.sortMode('project:' + p), 'manual');
});

test('store, Prossimi: trascinato da martedì a giovedì fra due task cambia data e resta in quel punto', () => {
  const { S } = avvia();
  const mar = M.addDays(oggi, 5), gio = M.addDays(oggi, 7);
  const x = S.saveTask({ title: 'X', due_date: mar });
  const g1 = S.saveTask({ title: 'G1', due_date: gio, priority: 1 });
  const g2 = S.saveTask({ title: 'G2', due_date: gio, priority: 2 });
  const giovedi = () => S.sorted('upcoming', S.tasks().filter((t) => t.due_date === gio));
  assert.ok(S.reorder('upcoming', giovedi().map((t) => t.id), x.id, 1, { due_date: gio }));
  assert.equal(S.task(x.id).due_date, gio);
  assert.deepEqual(titles(giovedi()), ['G1', 'X', 'G2']);
  assert.equal(S.sortMode('upcoming'), 'manual');
  assert.ok(g1 && g2);
});

test('store, sola lettura: non riordina il progetto ma sceglie il suo Manuale', () => {
  const vecchio = { tasks: {
    r1aaaaaaaa: { id: 'r1aaaaaaaa', title: 'Uno', project_id: 'projlett1', status: 'todo', position: 1, updated_at: 1 },
    r2aaaaaaaa: { id: 'r2aaaaaaaa', title: 'Due', project_id: 'projlett1', status: 'todo', position: 2, updated_at: 1 } },
  projects: { projlett1: { id: 'projlett1', name: 'Altrui', role: 'read', position: 1, updated_at: 1 } }, events: {}, alarms: {}, sections: {}, since: 0, mu: 1 };
  const { S } = avvia({ dati: [['raptor.data.v1', JSON.stringify(vecchio)]] });
  let negato = 0;
  S.onDenied(() => { negato++; });
  assert.equal(S.reorder('project:projlett1', ['r1aaaaaaaa', 'r2aaaaaaaa'], 'r2aaaaaaaa', 0), null);
  assert.equal(negato, 1);
  assert.deepEqual([S.task('r1aaaaaaaa').position, S.task('r2aaaaaaaa').position], [1, 2]);
  assert.equal(S.setSort('project:projlett1', 'manual'), true);
  assert.equal(S.sortMode('project:projlett1'), 'manual');
});

test('store con server: un server vecchio non offre Manuale; uno nuovo sì, e riceve posizioni e scelte', async () => {
  const server = ['raptor.server', JSON.stringify({ url: 'http://srv', token: 't' })];
  const vecchio = avvia({ dati: [server], reply: () => ({ tasks: [], projects: [], rev: 5 }) });
  await vecchio.S.sync();
  assert.equal(vecchio.S.manualSupported(), false);
  assert.equal(vecchio.S.setSort('today', 'manual'), false);
  assert.equal(vecchio.S.sortMode('today'), 'auto');
  assert.equal(vecchio.sent[0].order, 1);

  const nuovo = avvia({ dati: [server], reply: (b) => ({ tasks: [], projects: [], rev: 6, order: 1, task_order: [], view_sort: b.view_sort || [] }) });
  assert.equal(nuovo.S.manualSupported(), false);       // finché il server non lo annuncia
  await nuovo.S.sync();
  assert.equal(nuovo.S.manualSupported(), true);
  const t = nuovo.S.saveTask({ title: 'Spesa', due_date: oggi });
  const u = nuovo.S.saveTask({ title: 'Bolletta', due_date: oggi, priority: 1 });
  nuovo.S.reorder('today', [u.id, t.id], t.id, 0);
  await nuovo.S.sync();
  const b = nuovo.sent[nuovo.sent.length - 1];
  assert.deepEqual(b.view_sort.map((x) => [x.view_key, x.mode]), [['today', 'manual']]);
  assert.deepEqual(b.task_order.map((x) => [x.scope, x.task_id, x.day]).sort(), [['today', t.id, oggi], ['today', u.id, oggi]].sort());
  assert.ok(b.task_order.find((x) => x.task_id === t.id).position < b.task_order.find((x) => x.task_id === u.id).position);
  await nuovo.S.sync();
  assert.deepEqual(nuovo.sent[nuovo.sent.length - 1].view_sort, []);   // confermati: non più da inviare
});

test('accodare giorni in Manuale salva e invia le posizioni senza notificare il ridisegno', async () => {
  const server = ['raptor.server', JSON.stringify({ url: 'http://srv', token: 't' })];
  const { S, mem, sent } = avvia({ dati: [server],
    reply: (b) => ({ tasks: [], projects: [], rev: 6, order: 1, task_order: [], view_sort: b.view_sort || [] }),
  });
  await S.sync();
  const data = M.addDays(oggi, 40);
  const t = S.saveTask({ title: 'Task lontano', due_date: data });
  const u = S.saveTask({ title: 'Secondo giorno', due_date: M.addDays(data, 1) });
  S.setSort('upcoming', 'manual');
  await Promise.resolve();
  await S.sync();
  let notifiche = 0;
  S.onChange(() => { notifiche++; });
  S.sorted('upcoming', [t], { notifica: false });
  await Promise.resolve();
  assert.equal(notifiche, 0);
  const chiave = 'upcoming:' + t.id;
  const suDisco = JSON.parse(mem.get('raptor.data.v1'));
  assert.equal(suDisco.taskOrder[chiave].day, data);
  assert.equal(suDisco.dirtyTaskOrder[chiave], 1);
  await S.sync();
  assert.ok(sent.at(-1).task_order.some((r) => r.scope === 'upcoming' && r.task_id === t.id && r.day === data));
  notifiche = 0;
  S.sorted('upcoming', [u], { notifica: false });
  S.saveTask({ id: t.id, title: 'Titolo aggiornato' });
  await Promise.resolve();
  assert.equal(notifiche, 1);
});

// ── server: /api/sync, permessi, API v1 ─────────────────────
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
let A, B, KA, KB, KBread;
const P = 'proj-ordine1';
const row = (id, title, f = {}) => ({ id, title, project_id: P, status: 'todo', due_date: oggi, due_time: null, priority: 0, updated_at: now, created_at: now, ...f });
const ordineDb = () => M.sortTasks(db.raw.prepare("SELECT * FROM tasks WHERE project_id = ? AND parent_id IS NULL AND deleted = 0 AND status != 'done'").all(P), 'manual').map((t) => t.title);

test('server, preparazione: Anna con un progetto condiviso in sola lettura con Bruno', async () => {
  db.createUser({ username: 'anna', password: 'password-lunga' });
  db.createUser({ username: 'bruno', password: 'password-lunga' });
  A = withToken(db.createDevice(uid('anna'), 'nuova'));
  B = withToken(db.createDevice(uid('bruno'), 'nuova'));
  KA = withToken(db.createApiKey(uid('anna'), { name: 'k', scope: 'write' }));
  KB = withToken(db.createApiKey(uid('bruno'), { name: 'k', scope: 'write' }));
  KBread = withToken(db.createApiKey(uid('bruno'), { name: 'k', scope: 'read' }));
  const r = await A('/api/sync', { body: { since: 0, order: 1, projects: [{ id: P, name: 'Casa', updated_at: now }],
    tasks: [row('riunione-1', 'Riunione', { due_time: '09:00', position: 2 }), row('bolletta-1', 'Bolletta', { priority: 1, position: 3 }), row('spesa-0001', 'Spesa', { position: 1 })] } });
  assert.equal(r.status, 200);
  assert.equal(r.json.order, 1);                         // il server annuncia l'ordine manuale
  assert.equal((await A('/api/sync')).json.order, 1);
  db.shareProject(uid('anna'), P, uid('bruno'), 'read');
  assert.deepEqual(ordineDb(), ['Spesa', 'Riunione', 'Bolletta']);
});

test('APK vecchio con server nuovo: le sue modifiche non cancellano le posizioni; il suo task nuovo entra con la regola', async () => {
  const V = withToken(db.createDevice(uid('anna'), 'vecchia'));
  const pos = raw('spesa-0001').position;
  // Rinomina Spesa e manda la posizione che aveva (ora di creazione), poi una riga senza posizione.
  await V('/api/sync', { body: { since: 0, tasks: [{ ...row('spesa-0001', 'Spesa e latte'), position: 1.7e12, updated_at: now + 10 }] } });
  assert.deepEqual([raw('spesa-0001').title, raw('spesa-0001').position], ['Spesa e latte', pos]);
  await V('/api/sync', { body: { since: 0, tasks: [{ ...row('bolletta-1', 'Bolletta', { priority: 1 }), notes: 'luce', updated_at: now + 20 }] } });
  assert.equal(raw('bolletta-1').position, 3);
  // Cambia solo la priorità: resta al suo posto.
  await V('/api/sync', { body: { since: 0, tasks: [{ ...row('riunione-1', 'Riunione', { due_time: '09:00', priority: 3 }), position: 0, updated_at: now + 30 }] } });
  assert.equal(raw('riunione-1').position, 2);
  // «Chiama Luca p1» scritto con Invio sull'APK vecchio: in cima, prima di Spesa.
  await V('/api/sync', { body: { since: 0, tasks: [{ ...row('luca-00001', 'Chiama Luca', { priority: 1 }), position: Date.now(), updated_at: now + 40 }] } });
  assert.deepEqual(ordineDb(), ['Chiama Luca', 'Spesa e latte', 'Riunione', 'Bolletta']);
  // Con _base, come manda l'app: la posizione vecchia del client non vince su quella del server.
  const cur = raw('riunione-1');
  await V('/api/sync', { body: { since: 0, tasks: [{ ...row('riunione-1', 'Riunione delle 9', { due_time: '09:00', priority: 3 }), position: 99, updated_at: now + 50, _base: { ...cur, position: 99 } }] } });
  assert.deepEqual([raw('riunione-1').title, raw('riunione-1').position], ['Riunione delle 9', 2]);
  assert.deepEqual(ordineDb(), ['Chiama Luca', 'Spesa e latte', 'Riunione delle 9', 'Bolletta']);
});

test('app nuova: le posizioni passano; una riga senza position tiene quella salvata', async () => {
  await A('/api/sync', { body: { since: 0, order: 1, tasks: [{ ...raw('bolletta-1'), position: -5, updated_at: now + 100 }] } });
  assert.equal(raw('bolletta-1').position, -5);
  const { position, ...senza } = raw('bolletta-1');
  await A('/api/sync', { body: { since: 0, order: 1, tasks: [{ ...senza, notes: 'gas', updated_at: now + 110 }] } });
  assert.deepEqual([raw('bolletta-1').notes, raw('bolletta-1').position], ['gas', -5]);
  assert.ok(position === -5);
});

test('ordine personale e scelta per vista: per utente, anche in sola lettura; la sola lettura non cambia l\'ordine del progetto', async () => {
  const since = db.currentRev();
  let r = await B('/api/sync', { body: { since: 0, order: 1,
    task_order: [{ scope: 'today', task_id: 'spesa-0001', position: 1, day: oggi, updated_at: 100 }, { scope: 'oggi', task_id: 'spesa-0001', position: 1, updated_at: 100 }, { scope: 'today', task_id: 'nessuno-01', position: 1, updated_at: 100 }],
    view_sort: [{ view_key: 'today', mode: 'manual', updated_at: 100 }, { view_key: 'project:' + P, mode: 'manual', updated_at: 100 }, { view_key: 'filtro', mode: 'manual', updated_at: 100 }, { view_key: 'upcoming', mode: 'boh', updated_at: 100 }] } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.task_order.map(({ scope, task_id, position, day }) => ({ scope, task_id, position, day })), [{ scope: 'today', task_id: 'spesa-0001', position: 1, day: oggi }]);
  assert.deepEqual(r.json.view_sort.map((x) => [x.view_key, x.mode]).sort(), [['project:' + P, 'manual'], ['today', 'manual']]);
  // Anna non vede le scelte di Bruno.
  const a = db.changesSince(uid('anna'), since);
  assert.deepEqual([a.task_order, a.view_sort], [[], []]);
  // Ultima scrittura per updated_at.
  db.applyChanges(uid('bruno'), { view_sort: [{ view_key: 'today', mode: 'auto', updated_at: 50 }] });
  assert.equal(db.changesSince(uid('bruno'), 0).view_sort.find((x) => x.view_key === 'today').mode, 'manual');
  db.applyChanges(uid('bruno'), { view_sort: [{ view_key: 'today', mode: 'auto', updated_at: 200 }] });
  assert.equal(db.changesSince(uid('bruno'), 0).view_sort.find((x) => x.view_key === 'today').mode, 'auto');
  // Bruno (sola lettura) prova a riordinare il progetto: rifiutato, riceve la riga del server.
  const pos = raw('spesa-0001').position;
  r = await B('/api/sync', { body: { since: 0, order: 1, tasks: [{ ...raw('spesa-0001'), position: 1000, updated_at: Date.now() }] } });
  assert.equal(raw('spesa-0001').position, pos);
});

test('API v1: position nei task; PATCH con permesso write; POST senza posizione entra per ora e priorità', async () => {
  let r = await KA('/api/v1/tasks?project_id=' + P);
  assert.equal(r.status, 200);
  assert.ok(r.json.tasks.every((t) => typeof t.position === 'number'));
  r = await KA('/api/v1/tasks/spesa-0001', { method: 'PATCH', body: { position: -100 } });
  assert.equal(r.status, 200);
  assert.equal(r.json.task.position, -100);
  assert.equal(raw('spesa-0001').position, -100);
  for (const bad of [null, 'x', true, '']) assert.equal((await KA('/api/v1/tasks/spesa-0001', { method: 'PATCH', body: { position: bad } })).status, 400);
  assert.equal((await KB('/api/v1/tasks/spesa-0001', { method: 'PATCH', body: { position: 5 } })).status, 403);   // sola lettura sul progetto
  assert.equal((await KBread('/api/v1/tasks/spesa-0001', { method: 'PATCH', body: { position: 5 } })).status, 403); // chiave di lettura
  assert.equal(raw('spesa-0001').position, -100);
  // Cambiare titolo o priorità non sposta.
  r = await KA('/api/v1/tasks/spesa-0001', { method: 'PATCH', body: { priority: 2, title: 'Spesa' } });
  assert.equal(raw('spesa-0001').position, -100);
  // Nuovo senza posizione: «Telefona p1» entra dopo i p1 senza ora e prima dei task senza priorità.
  const order = ordineDb();
  r = await KA('/api/v1/tasks', { body: { title: 'Telefona', project_id: P, due_date: oggi, priority: 1 } });
  assert.equal(r.status, 201);
  const fila = ordineDb();
  assert.deepEqual(fila.filter((x) => x !== 'Telefona'), order);
  assert.equal(fila.indexOf('Telefona'), M.insertIndex(M.sortTasks(db.raw.prepare("SELECT * FROM tasks WHERE project_id = ? AND parent_id IS NULL AND deleted = 0 AND status != 'done' AND title != 'Telefona'").all(P), 'manual'), { due_date: oggi, priority: 1 }));
  // Con posizione: quella.
  r = await KA('/api/v1/tasks', { body: { title: 'Ultimo', project_id: P, position: 1e9 } });
  assert.equal(r.json.task.position, 1e9);
  assert.equal((await KA('/api/v1/tasks', { body: { title: 'No', project_id: P, position: 'su' } })).status, 400);
});

test('migrazione 8: da user_version 7 nascono task_order e view_sort; le posizioni dei task restano', () => {
  const file = path.join(dir, 'mig.db');
  const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  boot();
  let d = new Database(file);
  assert.equal(d.pragma('user_version', { simple: true }), 15);
  d.exec('DROP TABLE task_order; DROP TABLE view_sort');
  d.prepare("INSERT INTO users (id, username, created_at) VALUES (1, 'zeno', 1)").run();
  d.prepare("INSERT INTO tasks (id, user_id, title, position, created_at, updated_at, rev) VALUES ('vecchio-01', 1, 'V', 1765000000000, 1, 1, 7)").run();
  d.pragma('user_version = 7');
  d.close();
  boot();
  d = new Database(file, { readonly: true });
  assert.equal(d.pragma('user_version', { simple: true }), 15);
  for (const n of ['task_order', 'view_sort', 'task_order_user_rev', 'view_sort_user_rev']) assert.ok(d.prepare('SELECT 1 FROM sqlite_master WHERE name = ?').get(n), n);
  assert.deepEqual(d.prepare("SELECT position, rev FROM tasks WHERE id = 'vecchio-01'").get(), { position: 1765000000000, rev: 7 });
  d.close();
});
