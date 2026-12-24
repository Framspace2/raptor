// In arrivo lato client (E1, #81; spec #120, ticket 3/4): store dell'app senza
// server, collegamento a un server, spostamenti, importer e inserimento rapido.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const I = require('../public/js/importer.js');
const { parse } = require('../public/js/parse.js');

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
let S, mem;
// Avvia lo store come l'app: «app» = dentro la WebView (RaptorNative), con i dati già in localStorage.
function avvia(dati = null, fetch = async () => { throw new Error('rete'); }) {
  mem = dati ? new Map(dati) : new Map();
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto, URLSearchParams });
  S = window.RaptorStore;
  S.start();
}
beforeEach(() => avvia());

test('store nuovo: parte con un In arrivo grigio, uno solo', () => {
  const box = S.inbox();
  assert.ok(box && M.isInbox(box));
  assert.equal(box.name, 'In arrivo');
  assert.equal(S.projects().filter(M.isInbox).length, 1);
  S.start();
  assert.equal(S.projects().filter(M.isInbox).length, 1);
});

test('migrazione: i task locali senza progetto (anche eliminati) vanno nell\'In arrivo, quelli con progetto no', () => {
  const vecchio = { tasks: { a: { id: 'a', title: 'A', project_id: null, updated_at: 1 }, b: { id: 'b', title: 'B', project_id: 'p', updated_at: 1 }, c: { id: 'c', title: 'C', project_id: null, deleted: 1, updated_at: Date.now() } },
    projects: { p: { id: 'p', name: 'Casa', color: '#111111', position: 1, updated_at: 1 } }, events: {}, alarms: {}, since: 0, mu: 1 };
  avvia([['raptor.data.v1', JSON.stringify(vecchio)]]);
  const id = S.inbox().id;
  assert.equal(S.task('a').project_id, id);
  assert.equal(S.task('b').project_id, 'p');
  assert.equal(S.task('c').project_id, id);
  assert.equal(S.projects().filter(M.isInbox).length, 1);
});

test('un task senza progetto va nell\'In arrivo; un progetto in sola lettura non lo cambia', () => {
  const t = S.saveTask({ title: 'Latte' });
  assert.equal(t.project_id, S.inbox().id);
  assert.equal(S.saveTask({ id: t.id, project_id: null }).project_id, S.inbox().id);
});

test('In arrivo non si rinomina, archivia né elimina; il colore sì', () => {
  const id = S.inbox().id;
  S.saveProject({ id, name: 'Altro', parent_id: 'x', archived: 1, deleted: 1, color: '#123456' });
  const p = S.project(id);
  assert.deepEqual([p.name, p.parent_id ?? null, p.archived ?? null, p.deleted, p.color], ['In arrivo', null, null, 0, '#123456']);
  S.deleteProject(id);
  assert.ok(S.project(id));
});

test('eliminare un progetto elimina i suoi task (B3), non li manda più in In arrivo', () => {
  const p = S.saveProject({ name: 'Casa' });
  const t = S.saveTask({ title: 'Pulire', project_id: p.id });
  S.deleteProject(p.id);
  assert.equal(S.task(t.id).deleted, 1);
  assert.equal(S.tasks().filter((x) => x.project_id === S.inbox().id).length, 0);
});

test('spostare in In arrivo: i sottotask seguono e gli assegnati si tolgono', () => {
  const p = S.saveProject({ name: 'Cantiere' });
  const r = S.saveTask({ title: 'R', project_id: p.id, assignees: ['u1'] });
  const f = S.saveTask({ title: 'F', parent_id: r.id, assignees: ['u1', 'u2'] });
  S.saveTask({ id: r.id, project_id: S.inbox().id });
  assert.deepEqual([S.task(r.id).project_id, S.task(f.id).project_id], [S.inbox().id, S.inbox().id]);
  assert.deepEqual([S.task(r.id).assignees, S.task(f.id).assignees], [[], []]);
});

// Un server che del telefono conosce solo le righe in ha; box: il suo In arrivo (null: server vecchio).
const finto = (ha, box, inviati = []) => async (url, opts) => {
  const body = JSON.parse(opts.body || 'null'), ok = (j) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(j)) });
  if (String(url).endsWith('/api/backup/check')) return ok({ me: 1, ids: {}, vacant: { projects: body.projects.map(([id]) => id).filter((id) => !ha.includes(id)) } });
  inviati.push(body);
  return ok({ rev: 9, me: 1, projects: box ? [box] : [], tasks: [], events: [], alarms: [], sections: [] });
};
const daServer = (id) => ({ id, name: 'In arrivo', color: '#808080', position: 0, deleted: 0, inbox_project: 1, updated_at: 5, role: 'owner' });

test('collegare un server: i task dell\'In arrivo vanno con project_id vuoto e l\'In arrivo locale lascia il posto a quello del server', async () => {
  const inviati = [];
  avvia(null, finto([], daServer('srv'), inviati));
  const t = S.saveTask({ title: 'Latte' }), locale = S.inbox().id;
  S.setServer({ url: 'http://server', token: 'x' });
  await S.syncAll();
  assert.equal(inviati.some((b) => b.projects.some((p) => p.id === locale)), false, 'il locale non parte');
  assert.deepEqual(inviati.flatMap((b) => b.tasks).map((x) => [x.id, x.project_id]), [[t.id, null]]);
  assert.deepEqual([S.project(locale), S.inbox().id, S.task(t.id).project_id], [null, 'srv', 'srv']);
});

test('server vecchio, che non manda In arrivo: un task nuovo resta senza progetto', async () => {
  avvia(null, finto([], null));
  const t = S.saveTask({ title: 'Latte' });
  S.setServer({ url: 'http://server', token: 'x' });
  await S.syncAll();
  assert.deepEqual([S.inbox(), S.task(t.id).project_id, S.saveTask({ title: 'Pane' }).project_id], [null, null, null]);
});

test('ricollegarsi allo stesso server: il suo In arrivo resta e i task non si riscrivono; su un altro passano nel suo', async () => {
  avvia(null, finto([], daServer('srv')));
  const t = S.saveTask({ title: 'Pane' });
  S.setServer({ url: 'http://a', token: 'x' });
  await S.syncAll();
  const dati = [['raptor.data.v1', mem.get('raptor.data.v1')], ['raptor.server', mem.get('raptor.server')]];
  avvia(dati, finto(['srv'], daServer('srv')));
  await S.syncAll();
  const prima = JSON.stringify(S.task(t.id));
  S.setServer({ url: 'http://a', token: 'y' });
  await S.syncAll();
  assert.deepEqual([S.inbox().id, JSON.stringify(S.task(t.id))], ['srv', prima]);
  avvia(dati, finto([], daServer('altro')));
  S.setServer({ url: 'http://b', token: 'z' });
  await S.syncAll();
  assert.deepEqual([S.inbox().id, S.project('srv'), S.task(t.id).project_id], ['altro', null, 'altro']);
});

test('scollegare il server: l\'app riavrà il suo In arrivo con i task senza progetto', () => {
  S.setServer({ url: 'http://server', token: 'x' });
  const t = S.saveTask({ title: 'Pane' });
  S.setServer(null);
  assert.equal(S.task(t.id).project_id, S.inbox().id);
  assert.equal(S.projects().filter(M.isInbox).length, 1);
});

test('import Todoist: l\'Inbox (API e CSV) non diventa un progetto e i suoi task vanno in In arrivo', () => {
  const a = I.fromApi({ projects: [{ id: 'i1', name: 'Inbox', inbox_project: true }, { id: 'p1', name: 'Casa' }], tasks: [{ id: 't1', content: 'X', project_id: 'i1' }, { id: 't2', content: 'Y', project_id: 'p1' }] });
  assert.deepEqual(a.projects.map((p) => p.name), ['Casa']);
  assert.deepEqual(a.tasks.map((t) => [t.title, t.project]), [['X', null], ['Y', 'p1']]);
  const c = I.fromCsv('TYPE,CONTENT,INDENT\ntask,Uno,1\ntask,Due,2\n', 'Posta in arrivo');
  assert.deepEqual(c.projects, []);
  assert.ok(c.tasks.every((t) => t.project === null));
  assert.equal(c.tasks[1].parent, c.tasks[0].key);
  assert.equal(I.fromCsv('TYPE,CONTENT\ntask,Uno\n', 'Lavoro').projects.length, 1);
});

test('import Todoist: un progetto ordinario «Inbox» col segno falso resta ordinario; senza segno vale il nome', () => {
  const a = I.fromApi({ projects: [{ id: 'p9', name: 'Inbox', inbox_project: false }, { id: 'i1', name: 'In arrivo', inbox_project: true }], tasks: [{ id: 't1', content: 'X', project_id: 'p9' }, { id: 't2', content: 'Y', project_id: 'i1' }] });
  assert.deepEqual(a.projects.map((p) => p.name), ['Inbox']);
  assert.deepEqual(a.tasks.map((t) => [t.title, t.project]), [['X', 'p9'], ['Y', null]]);
  assert.deepEqual(I.fromApi({ projects: [{ id: 'p1', name: 'Inbox' }], tasks: [] }).projects, []);
});

test('inserimento rapido: #In arrivo con lo spazio (e #inarrivo, #In_arrivo) indica In arrivo', () => {
  const projects = S.projects();
  for (const tag of ['#In arrivo', '#in arrivo', '#In_arrivo', '#inarrivo']) {
    const r = parse(`compra il latte ${tag} domani`, { projects, newProjects: true });
    assert.equal(r.project_id, S.inbox().id, tag);
    assert.equal(r.title, 'Compra il latte', tag);
    assert.ok(r.due_date, tag);
  }
  // Gli altri #nome non cambiano: «#In» non inghiotte la parola dopo.
  const p = S.saveProject({ name: 'In' });
  const r = parse('vai #In arrivederci', { projects: S.projects(), newProjects: true });
  assert.equal(r.project_id, p.id);
  assert.equal(r.title, 'Vai arrivederci');
});

test('inserimento rapido: #In_arrivo indica In arrivo, senza # nessun progetto (lo store lo manda lì)', () => {
  const projects = S.projects();
  const r = parse('compra il latte #In_arrivo', { projects, newProjects: true });
  assert.equal(r.project_id, S.inbox().id);
  assert.equal(r.title, 'Compra il latte');
  assert.equal(parse('compra il latte', { projects, newProjects: true }).project_id, null);
});
