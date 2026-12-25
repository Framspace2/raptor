// Sezioni quando app e server si aggiornano in momenti diversi, e al primo
// collegamento: store vero contro server vero (ADR 0003).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-sezioni-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'segreto-di-prova-0123456789abcdef';
process.env.NODE_ENV = 'test';
const db = require('../db');
const { app } = require('../server');
const M = require('../public/js/model.js');
const BK = require('../public/js/backup.js');
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');

let server, url;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); url = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
function utente() {
  const name = `persona-${++n}`, id = db.createUser({ username: name, password: 'password-lunga' }).id;
  return { id, name, token: db.createDevice(id, 'prova') };
}
// vecchio.si: il server sembra uno di prima delle sezioni, che le ignora e non le manda, come In arrivo.
// vecchio.board e vecchio.col: le colonne che quel server tiene, per progetto e per task.
function telefono(vecchio = {}, dati = null) {
  const mem = new Map(dati ? [['raptor.data.v1', JSON.stringify(dati)]] : []), box = new Set();
  vecchio.board ||= {}; vecchio.col ||= {};
  const fetch = async (u, o = {}) => {
    if (!vecchio.si) return globalThis.fetch(u, o);
    if (!String(u).includes('/api/sync')) return globalThis.fetch(u, o);
    const body = o.body && JSON.parse(o.body);
    for (const p of body?.projects || []) if (p.board) vecchio.board[p.id] = p.board;
    for (const t of body?.tasks || []) if ('col' in t) vecchio.col[t.id] = t.col;
    if (body) { delete body.sections; for (const t of body.tasks || []) { delete t.section_id; if (t._base) delete t._base.section_id; } }
    const res = await globalThis.fetch(u, { ...o, ...(body && { body: JSON.stringify(body) }) }), j = await res.json();
    delete j.sections;
    for (const p of j.projects || []) if (p.inbox_project) box.add(p.id); // nemmeno In arrivo
    if (j.projects) j.projects = j.projects.filter((p) => !p.inbox_project).map(({ inbox_project, ...p }) => p);
    for (const t of j.tasks || []) { delete t.section_id; if (box.has(t.project_id)) t.project_id = null; }
    for (const p of j.projects || []) p.board = vecchio.board[p.id] ?? null;
    for (const t of j.tasks || []) t.col = vecchio.col[t.id] ?? null;
    return Response.json(j, { status: res.status });
  };
  const window = { RaptorModel: M, RaptorPlan: require('../public/js/plan.js'), RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto, URLSearchParams, Response });
  window.RaptorStore.start();
  return Object.assign(window.RaptorStore, { mem });
}
const manda = async (chi, body) => (await fetch(url + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + chi.token }, body: JSON.stringify({ since: 0, ...body }) })).json();
const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);

test('sezione di In arrivo creata senza server: collegandosi passa nell\'In arrivo del server, con i task e l\'ordinamento', async () => {
  const chi = utente(), S = telefono();
  const s = S.saveSection({ project_id: S.inbox().id, name: 'Da leggere' }), t = S.saveTask({ title: 'Libro', project_id: S.inbox().id, section_id: s.id });
  S.setSort(`project:${S.inbox().id}`, 'manual');
  S.setServer({ url, token: chi.token });
  await S.syncAll();
  const box = S.inbox().id;
  assert.equal(riga('projects', box).user_id, chi.id);
  assert.deepEqual([riga('sections', s.id).project_id, riga('tasks', t.id).section_id, riga('tasks', t.id).project_id], [box, s.id, box]);
  assert.deepEqual(S.sections(box).map((x) => x.name), ['Da leggere']);
  await S.syncAll();
  assert.equal(db.raw.prepare('SELECT mode FROM view_sort WHERE user_id = ? AND view_key = ?').get(chi.id, `project:${box}`)?.mode, 'manual');
});

test('server che non conosce le sezioni: restano sul telefono con i loro task, e arrivano quando si aggiorna', async () => {
  const chi = utente(), vecchio = { si: true }, S = telefono(vecchio);
  S.setServer({ url, token: chi.token });
  await S.syncAll();
  const p = S.saveProject({ name: 'Orto' }), s = S.saveSection({ project_id: p.id, name: 'Semine' }), t = S.saveTask({ title: 'Pomodori', project_id: p.id, section_id: s.id });
  await S.syncAll(); // finisce, anche con la sezione ferma in coda
  assert.deepEqual([S.task(t.id).section_id, S.section(s.id).name, riga('sections', s.id), S.status().error], [s.id, 'Semine', undefined, null]);
  // Un altro dispositivo cambia il titolo: la riga torna senza sezione, e qui la tiene.
  await manda(chi, { tasks: [{ ...riga('tasks', t.id), title: 'Pomodori secchi', updated_at: Date.now() + 1000 }] });
  await S.syncAll();
  assert.deepEqual([S.task(t.id).title, S.task(t.id).section_id], ['Pomodori secchi', s.id]);
  vecchio.si = false;
  await S.syncAll();
  await S.syncAll();
  assert.deepEqual([riga('sections', s.id)?.name, riga('tasks', t.id).section_id, riga('tasks', t.id).title, S.task(t.id).section_id], ['Semine', s.id, 'Pomodori secchi', s.id]);
});

test('app che non conosce le sezioni: duplicando un progetto le copie restano nel progetto nuovo', async () => {
  const chi = utente(), now = Date.now();
  await manda(chi, { order: 1, projects: [{ id: 'officina-1', name: 'Officina', updated_at: now }], sections: [{ id: 'verifica-1', name: 'Verifica', project_id: 'officina-1', updated_at: now }], tasks: [{ id: 'task-orig1', title: 'T1', project_id: 'officina-1', section_id: 'verifica-1', updated_at: now }] });
  await manda(chi, { projects: [{ id: 'officina-2', name: 'Officina (copia)', updated_at: now }], tasks: [{ id: 'task-copia', title: 'T1', project_id: 'officina-2', section_id: 'verifica-1', updated_at: now }] });
  assert.deepEqual([riga('tasks', 'task-copia').project_id, riga('tasks', 'task-copia').section_id], ['officina-2', null]);
});

test('app che non conosce le sezioni, collegata adesso: le sue colonne diventano sezioni, anche con i task in una richiesta dopo; e non tornano se eliminate', async () => {
  const chi = utente(), now = Date.now();
  const p = { id: 'bottega-01', name: 'Bottega', updated_at: now, board: { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'cver', name: 'Verifica', status: 'doing' }, { id: 'done', name: 'Fatto', status: 'done' }] } };
  await manda(chi, { projects: [p] });
  const r = await manda(chi, { tasks: [{ id: 'sedia-0001', title: 'Sedia', project_id: p.id, status: 'doing', col: 'cver', created_at: now - 5, updated_at: now }, { id: 'tavolo-001', title: 'Tavolo', project_id: p.id, status: 'todo', created_at: now - 5, updated_at: now }, { id: 'dopo-00001', title: 'Dopo', project_id: p.id, status: 'todo', created_at: now + 600000, updated_at: now }] });
  const nome = (id) => r.sections.find((s) => s.id === riga('tasks', id).section_id)?.name ?? null;
  assert.deepEqual(r.sections.map((s) => s.name), ['Da fare', 'Verifica', 'Fatto']);
  assert.deepEqual(['sedia-0001', 'tavolo-001', 'dopo-00001'].map(nome), ['Verifica', 'Da fare', null]);
  await manda(chi, { order: 1, sections: r.sections.map((s) => ({ ...s, deleted: 1, updated_at: now + 100000 })) });
  await manda(chi, { projects: [{ ...p, name: 'Bottega 2', updated_at: now + 200000 }] });
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM sections WHERE project_id = ? AND deleted = 0').get(p.id).n, 0);
});

test('il task di un altro non si porta via passando da una sezione di un progetto privato', async () => {
  const anna = utente(), bruno = utente(), now = Date.now();
  await manda(anna, { order: 1, projects: [{ id: 'di-anna-01', name: 'Di Anna', updated_at: now }], tasks: [{ id: 'task-anna1', title: 'A', project_id: 'di-anna-01', updated_at: now }] });
  db.shareProject(anna.id, 'di-anna-01', bruno.id, 'write');
  await manda(bruno, { order: 1, projects: [{ id: 'privato-01', name: 'Privato', updated_at: now }], sections: [{ id: 'sez-priv01', name: 'X', project_id: 'privato-01', updated_at: now }] });
  await manda(bruno, { order: 1, tasks: [{ id: 'task-anna1', title: 'A', project_id: 'di-anna-01', section_id: 'sez-priv01', updated_at: now + 50 }] });
  const t = riga('tasks', 'task-anna1');
  assert.deepEqual([t.user_id, t.project_id, t.section_id], [anna.id, 'di-anna-01', null]);
});

test('un task con il padre eliminato è una radice, e può stare in una sezione', async () => {
  const chi = utente(), now = Date.now(), base = { project_id: 'orfani-001', updated_at: now };
  await manda(chi, { order: 1, projects: [{ id: 'orfani-001', name: 'O', updated_at: now }], sections: [{ id: 'sez-orf001', name: 'S', ...base }], tasks: [{ id: 'padre-0001', title: 'P', ...base }, { id: 'figlio-001', title: 'F', parent_id: 'padre-0001', ...base }] });
  await manda(chi, { order: 1, tasks: [{ id: 'figlio-001', title: 'F', parent_id: 'padre-0001', ...base, section_id: 'sez-orf001', updated_at: now + 5 }] });
  assert.equal(riga('tasks', 'figlio-001').section_id, null, 'padre vivo: è un sottotask');
  await manda(chi, { order: 1, tasks: [{ id: 'padre-0001', title: 'P', ...base, deleted: 1, updated_at: now + 10 }] });
  await manda(chi, { order: 1, tasks: [{ id: 'figlio-001', title: 'F', parent_id: 'padre-0001', ...base, section_id: 'sez-orf001', updated_at: now + 20 }] });
  assert.equal(riga('tasks', 'figlio-001').section_id, 'sez-orf001');
});

test('server che non conosce le sezioni: tengono la loro anche i task di In arrivo e quelli modificati, nella copia e dopo l\'aggiornamento', async () => {
  const chi = utente(), vecchio = { si: true }, S = telefono(vecchio);
  const box = S.inbox().id, sa = S.saveSection({ project_id: box, name: 'Arrivo' }), libro = S.saveTask({ title: 'Libro', project_id: box, section_id: sa.id });
  const p = S.saveProject({ name: 'Orto' }), s = S.saveSection({ project_id: p.id, name: 'Semine' }), t = S.saveTask({ title: 'Uno', project_id: p.id, section_id: s.id });
  S.setServer({ url, token: chi.token });
  await S.syncAll();
  await S.syncAll();
  assert.deepEqual([S.task(libro.id).section_id, S.task(t.id).section_id, S.status().error], [sa.id, s.id, null]);
  const { blob } = await BK.exportAll(S, {}), copia = await BK.read(blob);
  assert.deepEqual([libro.id, t.id].map((id) => copia.tasks.find((x) => x.id === id)?.section_id), [sa.id, s.id]);
  S.saveTask({ id: t.id, title: 'Uno bis' }); // in coda quando il server si aggiorna
  // La migrazione crea In arrivo: ha una revisione nuova.
  db.raw.prepare('UPDATE projects SET rev = ? WHERE user_id = ? AND inbox_project = 1').run(Date.now() + 1000, chi.id);
  vecchio.si = false;
  await S.syncAll();
  await S.syncAll();
  assert.deepEqual([riga('tasks', libro.id).section_id, riga('tasks', t.id).section_id, riga('tasks', t.id).title], [sa.id, s.id, 'Uno bis']);
  assert.equal(riga('sections', sa.id).project_id, S.inbox().id);
});

test('col padre eliminato un task segue la sua sezione; se il padre torna è di nuovo un sottotask', async () => {
  const chi = utente(), now = Date.now(), base = { project_id: 'segue-0001', updated_at: now };
  const padre = { id: 'padre-0002', title: 'P', ...base }, figlio = { id: 'figlio-002', title: 'F', parent_id: 'padre-0002', ...base };
  await manda(chi, { order: 1, projects: [{ id: 'segue-0001', name: 'Uno', updated_at: now }, { id: 'segue-0002', name: 'Due', updated_at: now }], sections: [{ id: 'sez-segue1', name: 'S', ...base }], tasks: [padre, figlio] });
  await manda(chi, { order: 1, tasks: [{ ...padre, deleted: 1, updated_at: now + 10 }] });
  await manda(chi, { order: 1, tasks: [{ ...figlio, deleted: 0, section_id: 'sez-segue1', updated_at: now + 20 }] });
  await manda(chi, { order: 1, sections: [{ id: 'sez-segue1', name: 'S', project_id: 'segue-0002', updated_at: now + 30 }] });
  assert.deepEqual([riga('tasks', 'figlio-002').project_id, riga('tasks', 'figlio-002').section_id], ['segue-0002', 'sez-segue1']);
  await manda(chi, { order: 1, tasks: [{ ...padre, project_id: 'segue-0002', deleted: 0, updated_at: now + 40 }] });
  assert.equal(riga('tasks', 'figlio-002').section_id, null);
});

test('colonne di un telefono con l\'orologio un po\' avanti: il task ci resta', async () => {
  const chi = utente(), now = Date.now();
  await manda(chi, { projects: [{ id: 'avanti-001', name: 'Avanti', updated_at: now, board: { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'cver', name: 'Verifica', status: 'doing' }, { id: 'done', name: 'Fatto', status: 'done' }] } }] });
  await manda(chi, { tasks: [{ id: 'avanti-t01', title: 'T', project_id: 'avanti-001', status: 'doing', col: 'cver', created_at: Date.now() + 60000, updated_at: now }] });
  assert.equal(riga('sections', riga('tasks', 'avanti-t01').section_id)?.name, 'Verifica');
});

// ── Le stesse colonne convertite due volte ───────────────────
// Il telefono senza server converte le sue, il server aggiornandosi le proprie: devono
// essere le stesse sezioni, qualunque dei due si aggiorni prima.
const COLONNE = { cols: [
  { id: 'todo', name: 'Da fare', status: 'todo', limit: 0, pull: '', rules: {} },
  { id: 'c4', name: 'Verifica', status: 'doing', limit: 3, pull: '', rules: {} },
  { id: 'c5', name: 'Spedito', status: 'done', limit: 0, pull: '', rules: {} },
] };
// L'app di prima, senza server: un progetto con le colonne e tre task.
const officina = (pid) => ({ since: 0, mu: 1, events: {}, alarms: {},
  projects: { [pid]: { id: pid, name: 'Officina', color: '#222222', position: 1, board: COLONNE, deleted: 0, updated_at: 5 } },
  tasks: Object.fromEntries([['t1', 'todo', 'todo'], ['t2', 'doing', 'c4'], ['t3', 'done', 'c5']].map(([k, status, col], i) => [`${pid}-${k}`,
    { id: `${pid}-${k}`, title: k, project_id: pid, parent_id: null, status, col, position: i + 1, deleted: 0, created_at: 5, updated_at: 5 }])) });
// Il server passa alla versione con le sezioni: la migrazione 6 vera, sulle colonne che aveva.
function aggiorna(vecchio) {
  for (const [id, b] of Object.entries(vecchio.board)) db.raw.prepare('UPDATE projects SET board = ? WHERE id = ?').run(JSON.stringify(b), id);
  for (const [id, c] of Object.entries(vecchio.col)) db.raw.prepare('UPDATE tasks SET col = ? WHERE id = ?').run(c, id);
  db.raw.pragma('user_version = 5');
  execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: process.env });
  vecchio.si = false;
}
const sulServer = (pid) => db.raw.prepare('SELECT id, name FROM sections WHERE project_id = ? AND deleted = 0 ORDER BY position, id').all(pid);
const nomi = (list) => list.map((x) => x.name);
const dove = (S, pid) => ['t1', 't2', 't3'].map((k) => S.section(S.task(`${pid}-${k}`).section_id)?.name ?? null);
const doveServer = (pid) => ['t1', 't2', 't3'].map((k) => riga('sections', riga('tasks', `${pid}-${k}`).section_id)?.name ?? null);
const NOMI = ['Da fare', 'Verifica', 'Spedito'];
// Il telefono converte, poi si collega a un server di prima.
async function convertito(pid) {
  const chi = utente(), vecchio = { si: true }, S = telefono(vecchio, officina(pid));
  assert.deepEqual([nomi(S.sections(pid)), dove(S, pid)], [NOMI, NOMI]);
  S.setServer({ url, token: chi.token });
  await S.syncAll();
  assert.equal(S.status().error, null);
  return { chi, vecchio, S };
}
// L'app aggiornata mentre era collegata (data.sec manca: non ha mai convertito), poi scollegata e riaperta.
function scollegato(S, vecchio) {
  S.setServer(null);
  const { sec, ...dati } = JSON.parse(S.mem.get('raptor.data.v1'));
  return telefono(vecchio, dati);
}
const allinea = async (...tel) => { for (let i = 0; i < 3; i++) for (const S of tel) await S.syncAll(); };
const pari = (S, pid, titoli, posti) => {
  assert.deepEqual([nomi(S.sections(pid)), nomi(sulServer(pid))], [titoli, titoli]);
  assert.deepEqual([dove(S, pid), doveServer(pid)], [posti, posti]);
  assert.deepEqual([S.conflicts().length, S.status().error], [0, null]);
};

test('telefono convertito e collegato a un server di prima, che poi si aggiorna: sezioni una volta sola', async () => {
  const { vecchio, S } = await convertito('doppie-001');
  aggiorna(vecchio);
  await allinea(S);
  pari(S, 'doppie-001', NOMI, NOMI);
});

test('telefono scollegato, convertito e ricollegato dopo l\'aggiornamento del server: niente doppioni né conflitti', async () => {
  const pid = 'doppie-002', chi = utente(), vecchio = { si: true };
  const primo = telefono(vecchio, officina(pid));
  primo.setServer({ url, token: chi.token });
  await primo.syncAll();
  let S = telefono(vecchio);
  S.setServer({ url, token: chi.token });
  await S.syncAll();
  assert.deepEqual(S.sections(pid), []); // col server non si converte
  S = scollegato(S, vecchio);
  assert.deepEqual(dove(S, pid), NOMI);
  S.saveTask({ id: `${pid}-t1`, section_id: S.sections(pid)[1].id });
  aggiorna(vecchio);
  S.setServer({ url, token: chi.token });
  await allinea(S);
  pari(S, pid, NOMI, ['Verifica', 'Verifica', 'Spedito']);
});

test('sezione rinominata sul telefono prima che il server si aggiorni: resta il nome nuovo', async () => {
  const pid = 'doppie-003', { vecchio, S } = await convertito(pid);
  S.saveSection({ id: S.sections(pid)[1].id, name: 'Collaudo' });
  aggiorna(vecchio);
  await allinea(S);
  pari(S, pid, ['Da fare', 'Collaudo', 'Spedito'], ['Da fare', 'Collaudo', 'Spedito']);
});

test('sezione rinominata sul server dopo l\'aggiornamento: il telefono, che l\'ha solo convertita, prende quel nome', async () => {
  const pid = 'doppie-004', { chi, vecchio, S } = await convertito(pid);
  aggiorna(vecchio);
  const x = riga('sections', sulServer(pid)[1].id);
  await manda(chi, { order: 1, sections: [{ ...x, config: JSON.parse(x.config), name: 'Dal PC', updated_at: Date.now() }] });
  await allinea(S);
  pari(S, pid, ['Da fare', 'Dal PC', 'Spedito'], ['Da fare', 'Dal PC', 'Spedito']);
});

test('task spostati e creati sul telefono prima che il server si aggiorni: restano dove li ha messi', async () => {
  const pid = 'doppie-005', { vecchio, S } = await convertito(pid), sez = S.sections(pid);
  S.saveTask({ id: `${pid}-t1`, section_id: sez[1].id });
  S.saveTask({ id: `${pid}-t2`, section_id: null });
  const nuovo = S.saveTask({ title: 'Nuovo', project_id: pid, section_id: sez[2].id }), sciolto = S.saveTask({ title: 'Sciolto', project_id: pid });
  await S.syncAll();
  S.saveTask({ id: `${pid}-t3`, section_id: sez[0].id }); // ancora in coda
  aggiorna(vecchio);
  await allinea(S);
  pari(S, pid, NOMI, ['Verifica', null, 'Da fare']);
  assert.deepEqual([nuovo, sciolto].map((t) => [S.task(t.id).section_id, riga('tasks', t.id).section_id]), [[sez[2].id, sez[2].id], [null, null]]);
});

test('task spostato di colonna da un altro dispositivo sul server di prima: vale quello spostamento, anche col titolo cambiato qui', async () => {
  const pid = 'doppie-006', { chi, vecchio, S } = await convertito(pid), id = `${pid}-t1`;
  await manda(chi, { order: 1, tasks: [{ ...riga('tasks', id), status: 'doing', updated_at: Date.now() + 5 }] });
  vecchio.col[id] = 'c4';
  await S.syncAll();
  S.saveTask({ id, title: 'Titolo nuovo' });
  aggiorna(vecchio);
  await allinea(S);
  pari(S, pid, NOMI, ['Verifica', 'Verifica', 'Spedito']);
  assert.equal(riga('tasks', id).title, 'Titolo nuovo');
});

for (const role of ['write', 'read']) test(`progetto condiviso (${role}): il telefono di chi partecipa ritrova le sezioni del proprietario`, async () => {
  const pid = `doppie-${role}`, anna = utente(), bruno = utente(), vecchio = { si: true };
  const A = telefono(vecchio, officina(pid));
  A.setServer({ url, token: anna.token });
  await A.syncAll();
  db.shareProject(anna.id, pid, bruno.id, role);
  let B = telefono(vecchio);
  B.setServer({ url, token: bruno.token });
  await B.syncAll();
  B = scollegato(B, vecchio);
  assert.deepEqual(dove(B, pid), NOMI);
  // Si ricollega quando il server è ancora quello di prima.
  B.setServer({ url, token: bruno.token });
  await B.syncAll();
  aggiorna(vecchio);
  await allinea(A, B);
  pari(A, pid, NOMI, NOMI);
  pari(B, pid, NOMI, NOMI);
});

// Il telefono con l'app di prima, collegato a un server di prima: non ha mai convertito.
async function collegato(pid) {
  const chi = utente(), vecchio = { si: true }, primo = telefono(vecchio, officina(pid));
  primo.setServer({ url, token: chi.token });
  await primo.syncAll();
  const S = telefono(vecchio);
  S.setServer({ url, token: chi.token });
  await S.syncAll();
  return { chi, vecchio, S };
}
const sposta = (chi, id, campi) => manda(chi, { order: 1, tasks: [{ ...riga('tasks', id), ...campi, updated_at: Date.now() + 5 }] });

for (const quando of ['prima', 'dopo']) for (const titolo of [null, 'Titolo nuovo']) test(`telefono convertito da scollegato${titolo ? ' e titolo cambiato lì' : ''}, task spostato dal PC ${quando === 'prima' ? 'prima dell' : 'dopo l'}'aggiornamento del server: vale lo spostamento`, async () => {
  const pid = `doppie-pc-${quando}-${titolo ? 'titolo' : 'solo'}`, id = `${pid}-t1`, { chi, vecchio, S: primo } = await collegato(pid);
  if (quando === 'prima') { await sposta(chi, id, { status: 'doing' }); vecchio.col[id] = 'c4'; }
  const S = scollegato(primo, vecchio);
  assert.deepEqual(dove(S, pid), NOMI);
  if (titolo) S.saveTask({ id, title: titolo });
  aggiorna(vecchio);
  if (quando === 'dopo') await sposta(chi, id, { section_id: sulServer(pid)[1].id });
  S.setServer({ url, token: chi.token });
  await allinea(S);
  pari(S, pid, NOMI, ['Verifica', 'Verifica', 'Spedito']);
  assert.equal(riga('tasks', id).title, titolo || 't1');
});

test('task spostato di colonna da scollegato con l\'app di prima: resta lì, senza conflitti', async () => {
  const pid = 'doppie-007', id = `${pid}-t1`, { chi, vecchio, S: primo } = await collegato(pid);
  primo.setServer(null);
  const { sec, ...dati } = JSON.parse(primo.mem.get('raptor.data.v1'));
  dati.base.tasks[id] = { ...dati.tasks[id], _off: 1 };
  dati.tasks[id] = { ...dati.tasks[id], col: 'c4', status: 'doing', updated_at: Date.now() };
  dati.dirty.tasks[id] = 1;
  const S = telefono(vecchio, dati);
  aggiorna(vecchio);
  S.setServer({ url, token: chi.token });
  await allinea(S);
  pari(S, pid, NOMI, ['Verifica', 'Verifica', 'Spedito']);
});

test('colonna aggiunta da scollegato con l\'app di prima, col server già aggiornato: il task ci resta', async () => {
  const pid = 'doppie-011', id = `${pid}-t1`, { chi, vecchio, S: primo } = await collegato(pid);
  primo.setServer(null);
  const { sec, ...dati } = JSON.parse(primo.mem.get('raptor.data.v1'));
  dati.base.projects[pid] = { ...dati.projects[pid], _off: 1 };
  dati.projects[pid] = { ...dati.projects[pid], board: { cols: [{ id: 'c9', name: 'Urgenti', status: 'todo', limit: 0, pull: '', rules: {} }, ...COLONNE.cols] }, updated_at: Date.now() };
  dati.dirty.projects[pid] = 1;
  dati.base.tasks[id] = { ...dati.tasks[id], _off: 1 };
  dati.tasks[id] = { ...dati.tasks[id], col: 'c9', updated_at: Date.now() };
  dati.dirty.tasks[id] = 1;
  const S = telefono(vecchio, dati);
  aggiorna(vecchio);
  S.setServer({ url, token: chi.token });
  await allinea(S);
  assert.deepEqual([dove(S, pid), doveServer(pid)], [['Urgenti', 'Verifica', 'Spedito'], ['Urgenti', 'Verifica', 'Spedito']]);
});

test('modifica in coda mentre il server si aggiorna: il task resta nella sezione della sua colonna', async () => {
  const pid = 'doppie-008', id = `${pid}-t1`, { vecchio, S } = await collegato(pid);
  S.saveTask({ id, title: 'Titolo nuovo' });
  aggiorna(vecchio);
  await allinea(S);
  pari(S, pid, NOMI, NOMI);
  assert.equal(riga('tasks', id).title, 'Titolo nuovo');
});

test('task tolto a mano dalla sua sezione, poi telefono scollegato e ricollegato al server aggiornato: resta senza sezione', async () => {
  const pid = 'doppie-009', { chi, vecchio, S } = await convertito(pid);
  S.saveTask({ id: `${pid}-t2`, section_id: null });
  await S.syncAll();
  S.setServer(null);
  aggiorna(vecchio);
  S.setServer({ url, token: chi.token });
  await allinea(S);
  pari(S, pid, NOMI, ['Da fare', null, 'Spedito']);
});

test('colonne portate da un\'app di prima dopo il nome cambiato sul telefono: resta il nome nuovo', async () => {
  const pid = 'doppie-010', chi = utente(), S = telefono({}, officina(pid)), o = officina(pid);
  S.saveSection({ id: S.sections(pid)[1].id, name: 'Collaudo' });
  await new Promise((r) => setTimeout(r, 20));
  await manda(chi, { projects: Object.values(o.projects) });
  await manda(chi, { tasks: Object.values(o.tasks) });
  S.setServer({ url, token: chi.token });
  await allinea(S);
  pari(S, pid, ['Da fare', 'Collaudo', 'Spedito'], ['Da fare', 'Collaudo', 'Spedito']);
});
