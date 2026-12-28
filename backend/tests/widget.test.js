// Widget Android (#115, #244, ADR 0022): i dati che la pagina e il server preparano, e una
// spunta che vale una volta sola. Store e server veri; il telefono è un sostituto.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-widget-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000', TZ: 'Europe/Rome' });
const { app } = require('../server');
const db = require('../db');
const M = require('../public/js/model.js');
const F = require('../public/js/filtri.js');
const [RaptorPlan, RaptorActivity, RaptorCalendario] = ['plan', 'activity', 'calendario'].map((x) => require(`../public/js/${x}.js`));
const STORE = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');

let server, base, n = 0;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const now = new Date(2026, 11, 26, 12);
const task = (id, fields) => ({ id, title: id, status: 'todo', ...fields });
const dati = (x) => M.widgetData(x, F.compile, now);
const ids = (rows) => rows.map((r) => r.id || '# ' + r.heading);

test('widget: Oggi, Prossimi, etichette e filtri hanno tutte le righe, e un task sta una volta sola', () => {
  const d = dati({
    tasks: [task('ieri', { due_date: '2026-12-25' }), ...[1, 2, 3, 4, 5, 6].map((i) => task('oggi' + i, { due_date: '2026-12-26' })),
      task('report', { due_date: '2026-12-27', due_time: '10:00', duration: 30, duration_unit: 'minute', project_id: 'p', labels: ['Ufficio'], priority: 1 }),
      task('chiuso', { status: 'done', due_date: '2026-12-26', labels: ['Vecchia'] })],
    projects: [{ id: 'p', name: 'Lavoro', color: '#b15a3c' }], me: 1,
    reminders: [{ task_id: 'report', user_id: 1 }, { task_id: 'report', user_id: 2 }, { task_id: 'report', user_id: 1, deleted: 1 }],
    events: [{ id: 'e', title: 'Riunione', start_date: '2026-12-27', start_time: '09:00', end_time: '09:30' }],
    filters: [{ id: 'f', name: 'Domani', query: 'domani' }],
  });
  assert.equal(d.days[0].items.length, 7);
  assert.equal(d.days[0].items[0].id, 'ieri');
  assert.deepEqual(d.dates['2026-12-25'].slice(0, 2), ['Ieri', '25 dic']);
  assert.deepEqual(d.days[1].upcoming.map((r) => [r.id, !!r.event]), [['e', true], ['report', false]]);
  assert.equal(d.days[1].upcoming[0].end, '2026-12-27T09:30');
  assert.deepEqual(d.days[2].upcoming, []);
  const { occurrence, updated, ...report } = d.tasks.report;
  assert.deepEqual(report, { title: 'report', project: 'Lavoro', color: '#b15a3c', priority: M.PRIORITY_COLOR[1], due: '2026-12-27', time: '10:00–10:30', late: '2026-12-27T10:00', reminders: 1 });
  assert.deepEqual(ids(d.views['label:ufficio'].items), ['report']);
  assert.deepEqual(d.views['label:vecchia'].items, [], 'l’etichetta si può scegliere anche senza task aperti');
  assert.deepEqual(d.views['filter:f'].days.slice(0, 2).map(ids), [['report'], []], 'il filtro segue il giorno');
  assert.equal(d.tasks.chiuso, undefined);
});

test('widget: gli eventi di un calendario nascosto e le riunioni rifiutate non ci sono', () => {
  const event = (id, calendar) => ({ id, title: id, calendar, start_date: '2026-12-26', start_time: '15:00', end_time: '16:00' });
  const d = dati({ tasks: [], events: [event('visto', 'google'), event('nascosto', 'google:2'), event('mio', null), { ...event('rifiutata', 'google'), attendees: [{ email: 'io@example.org', self: true, response: 'declined' }] }], calendars: [{ id: 'google', hidden: 0 }, { id: 'google:2', hidden: 1 }] });
  assert.deepEqual(d.days[0].items.map((r) => r.id).sort(), ['mio', 'visto']);
});

test('widget: un progetto ha sezioni e sottotask come l’Elenco, nell’ordine scelto; quelli nascosti no', () => {
  const x = {
    tasks: [task('b', { project_id: 'p', position: 1 }), task('a', { project_id: 'p', position: 2, due_date: '2026-12-26' }),
      task('figlio', { project_id: 'p', parent_id: 'b', position: 1 }), task('s', { project_id: 'p', section_id: 's1', position: 1 }),
      task('via', { project_id: 'arch' }), task('sfuso', {}), task('posta', { project_id: 'in' })],
    projects: [{ id: 'p', name: 'Lavoro', position: 2 }, { id: 'arch', name: 'Vecchio', archived_at: 5, position: 1 }, { id: 'in', name: 'In arrivo', inbox_project: 1, position: 0 }],
    sections: [{ id: 's1', project_id: 'p', name: 'Dopo', position: 1 }],
  };
  assert.deepEqual(ids(dati(x).views['project:p'].items), ['a', 'b', 'figlio', '# Dopo', 's']);
  assert.deepEqual(dati(x).views['project:p'].items[2], { id: 'figlio', depth: 1 });
  assert.deepEqual(ids(dati({ ...x, manual: (k) => k === 'project:p' }).views['project:p'].items), ['b', 'figlio', 'a', '# Dopo', 's']);
  assert.deepEqual(dati(x).tasks.figlio.parents, ['b']);
  assert.deepEqual(ids(dati(x).views.inbox.items), ['posta', 'sfuso']);
  assert.equal(dati(x).views['project:arch'], undefined);
  assert.equal(dati(x).tasks.via, undefined);
});

test('widget: sola lettura senza cerchio, e il giorno dopo di un ricorrente per ogni giorno in cui lo si spunta', () => {
  const d = dati({ projects: [{ id: 'p', name: 'Altrui', role: 'read' }],
    tasks: [task('r', { project_id: 'p' }), task('piante', { due_date: '2026-12-26', repeat: 'FREQ=DAILY' })] });
  assert.equal('occurrence' in d.tasks.r, false);
  assert.deepEqual(d.tasks.piante.next.slice(0, 3), ['2026-12-27', '2026-12-28', '2026-12-29']);
  assert.equal(d.dates['2026-12-27'][0], 'Domani');
});

// Un telefono con la coda del widget: takeActions non la svuota, lo fa ackWidgetActions (Reminders.kt).
function telefono({ uid, mem = new Map(), rete = {} } = {}) {
  if (uid) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(uid, 'prova') }));
  const T = { mem, coda: [], svuotato: 0 };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const RaptorNative = { setReminders() {}, setSyncServer() {}, clearWidget: () => { T.svuotato++; T.dati = null; },
    setWidget: (json, sync) => { assert.equal(typeof sync, 'string'); T.dati = JSON.parse(json); },
    takeActions: () => JSON.stringify(T.coda), ackWidgetActions: (k) => { const via = JSON.parse(k); T.coda = T.coda.filter((a) => !via.includes(a.key)); } };
  const window = { RaptorModel: M, RaptorFiltri: F, RaptorPlan, RaptorActivity, RaptorCalendario, RaptorNative, dispatchEvent() {}, addEventListener() {} };
  vm.runInNewContext(STORE, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, AbortController, crypto,
    fetch: (url, o) => (rete.giu ? Promise.reject(new TypeError('Rete assente')) : fetch(url, { ...o, signal: undefined }).then(async (r) => { await rete.attesa; return r; })) });
  const S = Object.assign(T, window.RaptorStore);
  if (!uid && !mem.has('raptor.server')) S.start();
  S.tutto = async () => { for (let i = 0; i < 6; i++) await S.sync(); assert.equal(S.status().error, null); assert.equal(S.pending(), false); };
  // Ciò che fa Widget.complete.
  S.tocca = (id) => { const t = S.dati.tasks[id]; const a = { widget: true, type: 'done', key: 'k' + ++n, task: id, occurrence: t.occurrence, updated: t.updated, at: Date.now(), day: M.today() }; S.coda.push(a); return a; };
  return S;
}
const persona = () => db.createUser({ username: `widget-${++n}`, password: 'password-lunga' }).id;
const chiama = (uid) => {
  const token = db.createDevice(uid, 'telefono');
  return async (url, body) => {
    const res = await fetch(base + url, { method: body ? 'POST' : 'GET', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
};
const elenco = `/api/widget?day=${M.today()}&time=12:00`;
const domani = M.addDays(M.today(), 1);
const piante = { title: 'Piante', due_date: M.today(), repeat: 'FREQ=DAILY' };
const dataEStato = (id) => db.raw.prepare('SELECT due_date, status FROM tasks WHERE id = ?').get(id);

test('widget senza server: la spunta dal widget chiude il task o porta avanti il ricorrente', async () => {
  const S = telefono();
  const uno = S.saveTask({ title: 'Uno', due_date: M.today() }), t = S.saveTask(piante);
  await null;
  assert.equal(S.dati.clean, false);
  S.tocca(uno.id); S.tocca(t.id);
  S.takeNativeActions();
  await null;
  assert.equal(S.task(uno.id).status, 'done');
  assert.equal(S.task(t.id).due_date, domani);
  assert.deepEqual(S.coda, []);
  assert.deepEqual(S.dati.days[0].items, []);
  S.resetLocal();
  assert.equal(S.svuotato, 1);
});

test('widget: la pagina e il server preparano gli stessi elenchi', async () => {
  const uid = persona(), S = telefono({ uid });
  await S.tutto();
  const p = S.saveProject({ name: 'Casa', color: '#336699' });
  S.saveTask({ ...piante, project_id: p.id, labels: ['Verde'] });
  S.saveTask({ title: 'Senza data', project_id: p.id });
  S.saveFilter({ name: 'Verdi', query: '%Verde' });
  await S.tutto();
  assert.equal(S.dati.clean, true);
  const { status, body } = await chiama(uid)(elenco);
  assert.equal(status, 200);
  const senza = (d) => { for (const t of Object.values(d.tasks)) { delete t.updated; } return d; };
  assert.deepEqual(senza(body), senza(S.dati));
});

test('widget: la risposta del server si perde, si rimanda e poi si apre l’app: il ricorrente avanza una volta', async () => {
  const uid = persona(), S = telefono({ uid }), api = chiama(uid);
  await S.tutto();
  const t = S.saveTask(piante);
  await S.tutto();
  const a = S.tocca(t.id);
  assert.deepEqual((await api('/api/widget', a)).body, { version: 1 });
  await api('/api/widget', a);
  assert.equal(dataEStato(t.id).due_date, domani);
  // L'app si apre con i dati di prima e l'azione non confermata.
  S.takeNativeActions();
  await S.tutto();
  S.takeNativeActions();
  await S.tutto();
  assert.equal(S.task(t.id).due_date, domani);
  assert.equal(dataEStato(t.id).due_date, domani);
  assert.deepEqual(S.coda, []);
});

test('widget: spunta confermata, l’app aspetta il sync prima di toglierla dalla coda', async () => {
  const uid = persona(), S = telefono({ uid });
  await S.tutto();
  const t = S.saveTask(piante);
  await S.tutto();
  const a = S.tocca(t.id);
  await chiama(uid)('/api/widget', a);
  a.confirmed = true;
  S.takeNativeActions();
  assert.equal(S.coda.length, 1, 'finché la pagina mostra ancora la volta di prima, il widget la nasconde');
  assert.equal(S.task(t.id).due_date, M.today());
  await S.tutto();
  assert.equal(S.task(t.id).due_date, domani);
  assert.deepEqual(S.coda, []);
});

test('widget: spuntata una volta che la pagina non ha ancora: vale dopo il sync', async () => {
  const uid = persona(), S = telefono({ uid }), api = chiama(uid);
  await S.tutto();
  const altro = telefono({ uid });
  await altro.tutto();
  const t = altro.saveTask(piante);
  await altro.tutto();
  // Il widget l'ha scaricata ad app chiusa, poi il telefono resta senza rete.
  S.dati = (await api(elenco)).body;
  S.tocca(t.id);
  S.takeNativeActions();
  assert.equal(S.coda.length, 1);
  await S.tutto();
  assert.equal(dataEStato(t.id).due_date, domani);
  assert.deepEqual(S.coda, []);
});

test('widget: un sync partito prima del tocco porta ancora la volta di prima: la spunta resta in coda', async () => {
  const uid = persona(), rete = {}, S = telefono({ uid, rete }), altro = telefono({ uid });
  await S.tutto();
  const t = S.saveTask(piante);
  await S.tutto();
  await altro.tutto();
  // La risposta è già scritta dal server quando un altro dispositivo completa il task.
  let arriva;
  rete.attesa = new Promise((r) => { arriva = r; });
  const inViaggio = S.sync();
  await new Promise((r) => setTimeout(r, 100));
  altro.saveTask({ id: t.id, ...M.nextAfterDone(altro.task(t.id)) });
  await altro.tutto();
  S.dati = (await chiama(uid)(elenco)).body;
  S.tocca(t.id);
  arriva();
  await inViaggio;
  assert.equal(S.coda.length, 1);
  rete.attesa = null;
  await S.tutto();
  assert.equal(dataEStato(t.id).due_date, M.addDays(domani, 1));
  assert.deepEqual(S.coda, []);
});

test('widget: con modifiche da inviare i dati non sono «clean»; scollegato il server restano quelli del telefono', async () => {
  const uid = persona(), rete = {}, S = telefono({ uid, rete });
  await S.tutto();
  rete.giu = true;
  S.saveTask({ title: 'In coda' });
  await null;
  assert.equal(S.dati.clean, false);
  S.dati = null;
  S.setServer(null);
  assert.equal(Object.values(S.dati.tasks)[0].title, 'In coda');
  assert.equal(S.dati.clean, false);
});

test('widget: il server non completa ciò che si può solo leggere o non si vede, e rifiuta dati malformati', async () => {
  const uid = persona(), S = telefono({ uid }), estraneo = chiama(persona());
  await S.tutto();
  const t = S.saveTask({ title: 'Mio', due_date: M.today() });
  await S.tutto();
  const a = S.tocca(t.id);
  assert.equal((await estraneo('/api/widget', a)).status, 200);
  assert.equal(dataEStato(t.id).status, 'todo');
  // Chi è in Sola lettura il task lo vede, ma non lo completa.
  S.coda = [];
  const lettore = persona(), p = S.saveProject({ name: 'Casa' });
  S.saveTask({ id: t.id, project_id: p.id });
  await S.tutto();
  db.shareProject(uid, p.id, lettore, 'read');
  assert.equal((await chiama(lettore)(elenco)).body.tasks[t.id].occurrence, undefined);
  assert.equal((await chiama(lettore)('/api/widget', a)).status, 200);
  assert.equal(dataEStato(t.id).status, 'todo');
  assert.equal((await estraneo('/api/widget', { ...a, day: '2026-13-45' })).status, 400);
  assert.equal((await estraneo('/api/widget', { ...a, day: '2026-02-31' })).status, 400);
  assert.equal((await estraneo('/api/widget', { ...a, day: '9999-12-20' })).status, 400, 'un giorno lontano chiuderebbe un ricorrente');
  assert.equal((await estraneo('/api/widget?day=9999-12-20&time=12:00')).status, 400, 'e terrebbe occupato il server');
  assert.equal((await estraneo('/api/widget', { ...a, at: 'ora' })).status, 400);
  assert.equal((await estraneo('/api/widget?day=ieri')).status, 400);
  assert.equal((await fetch(base + elenco)).status, 401);
});
