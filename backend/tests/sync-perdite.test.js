// Nessuna modifica si perde o viene coperta in silenzio durante il sync: store
// vero e server vero, con la rete che cade quando lo decide la prova (#209, #210).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { equal: uguale, deepEqual: uguali } = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-perdite-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '100000';
const { app } = require('../server');
const db = require('../db');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const { FORMAT } = require('../public/js/backup.js');
const Activity = require('../public/js/activity.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
let users = 0;
const newcomer = () => { const name = `persona${++users}`; db.createUser({ username: name, password: 'password-lunga' }); return db.getUserByUsername(name).id; };
const pause = () => new Promise((r) => setTimeout(r, 3)); // modifiche in millisecondi diversi
const row = (k, id) => db.raw.prepare(`SELECT * FROM ${k} WHERE id = ?`).get(id);
const offline = () => { throw new TypeError('Rete assente'); };
// Un'app collegata. net.lost: il server riceve, la risposta no. net.down: non parte.
function device(uid, mem = new Map(), code = src, request = fetch) {
  if (uid) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(uid, 'prova') }));
  const net = { lost: 0, down: false, sent: [], timers: [] };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  vm.runInNewContext(code, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: (fn, ms) => { net.timers.push(ms); return 0; }, clearTimeout() {}, setInterval() {}, AbortController, crypto,
    fetch: async (url, o) => {
      if (net.down) offline();
      if (url.endsWith('/api/sync') && o.body) net.sent.push(JSON.parse(o.body));
      const res = await request(url, { ...o, signal: undefined });
      if (net.lost) { net.lost--; await res.text(); offline(); }
      return res;
    } });
  if (!uid) window.RaptorStore.start();
  return Object.assign(window.RaptorStore, { mem, net });
}
// Due dispositivi della stessa persona con lo stesso task.
async function pair(fields = {}) {
  const uid = newcomer(), A = device(uid), B = device(uid);
  const { id } = B.saveTask({ title: 'Titolo', notes: 'v5', ...fields });
  await B.syncAll(); await A.syncAll(); await pause();
  return { uid, A, B, id };
}

test('risposta persa: la seconda modifica allo stesso campo non cede alla prima (#210)', async () => {
  const { A, B, id } = await pair();
  B.saveTask({ id, notes: 'v6' });
  B.net.lost = 1; await B.sync();
  assert.equal(row('tasks', id).notes, 'v6', 'preparazione: il server l\'ha salvata');
  await pause(); B.saveTask({ id, notes: 'v9' });
  await pause(); await A.syncAll(); A.saveTask({ id, title: 'Di A' }); await A.syncAll();
  await B.syncAll();
  assert.deepEqual([row('tasks', id).notes, row('tasks', id).title, B.conflicts().length], ['v9', 'Di A', 0]);
  await A.syncAll();
  assert.deepEqual([A.task(id).notes, B.task(id).title], ['v9', 'Di A']);
  assert.deepEqual(B.snapshot().tries.tasks, {});
});

test('risposta persa: la durata si unisce con la sua unità, senza conflitto con sé stessa', async () => {
  const { A, B, id } = await pair({ duration: 30, duration_unit: 'minute' });
  B.saveTask({ id, duration: 2, duration_unit: 'day' });
  B.net.lost = 1;
  await B.sync();
  const durata = (t) => [t.duration, t.duration_unit];
  uguali(durata(row('tasks', id)), [2, 'day']);

  B.saveTask({ id, duration: 30, duration_unit: 'minute' });
  await A.syncAll();
  A.saveTask({ id, title: 'Di A' });
  await A.syncAll();
  await B.syncAll();

  uguali(durata(row('tasks', id)), [30, 'minute']);
  uguali(durata(B.task(id)), [30, 'minute']);
  uguale(B.task(id).title, 'Di A');
  uguale(B.conflicts().length, 0);
});

test('risposta persa: il filtro torna al valore di partenza e conserva la modifica altrui', async () => {
  const uid = newcomer(), A = device(uid), B = device(uid);
  const { id } = B.saveFilter({ name: 'Filtro', query: 'oggi', description: 'Prima' });
  await B.syncAll();
  B.saveFilter({ id, description: 'Seconda' });
  B.net.lost = 1;
  await B.sync();
  uguale(row('filters', id).description, 'Seconda');

  B.saveFilter({ id, description: 'Prima' });
  await A.syncAll();
  A.saveFilter({ id, name: 'Di A' });
  await A.syncAll();
  await B.syncAll();

  uguale(row('filters', id).description, 'Prima');
  uguale(B.filter(id).description, 'Prima');
  uguale(B.filter(id).name, 'Di A');
  uguale(B.conflicts().length, 0);
});

test('risposta persa: vale anche per più invii, per chi torna al valore di prima e per la ricorrenza', async () => {
  for (const [first, last] of [[{ notes: 'v6' }, { notes: 'v5' }], [{ repeat: 'daily', due_date: '2027-01-10' }, { repeat: 'FREQ=WEEKLY;BYDAY=MO', due_date: '2027-01-11' }], [{ labels: ['a'] }, { labels: ['a', 'b'] }], [{ deleted: 1 }, { deleted: 0 }]]) {
    const { A, B, id } = await pair();
    B.saveTask({ id, ...first });
    B.net.lost = 1; await B.sync(); await pause();
    // Altri invii che non arrivano, con altri valori.
    B.net.down = true;
    for (let i = 0; i < 8; i++) { B.saveTask({ id, priority: i % 4, notes: 'bozza ' + i }); await B.sync(); await pause(); }
    B.saveTask({ id, notes: 'v5', ...last });
    assert.ok(B.snapshot().tries.tasks[id].length <= 5);
    db.patchTask(row('tasks', id).user_id, id, { priority: 0 });
    B.net.down = false; await pause();
    if (!first.deleted) { await A.syncAll(); A.saveTask({ id, title: 'Di A' }); await A.syncAll(); }
    await B.syncAll();
    const now = db.getTask(row('tasks', id).user_id, id);
    for (const k in last) assert.deepEqual(now[k] ?? 0, last[k], k);
    if (!first.deleted) assert.equal(now.title, 'Di A');
  }
});

test('risposta persa per un task nuovo: la modifica di un altro dispositivo non si copre', async () => {
  const uid = newcomer(), A = device(uid), B = device(uid);
  const { id } = B.saveTask({ title: 'Nuovo' });
  B.net.lost = 1; await B.sync();
  await A.syncAll(); await pause(); A.saveTask({ id, title: 'Corretto da A' }); await A.syncAll();
  await pause(); B.saveTask({ id, notes: 'Di B' });
  await B.syncAll();
  assert.deepEqual([row('tasks', id).title, row('tasks', id).notes], ['Corretto da A', 'Di B']);
});

test('risposta persa e app chiusa subito: riaprendola la modifica dopo parte da lì', async () => {
  const { uid, A, B, id } = await pair();
  B.saveTask({ id, notes: 'v6' });
  B.net.lost = 1; const run = B.sync();
  const mem = new Map(B.mem); // la memoria com'è mentre la risposta non è ancora arrivata
  await run;
  const C = device(uid, mem);
  C.saveTask({ id, notes: 'v9' }); await pause();
  await A.syncAll(); A.saveTask({ id, title: 'Di A' }); await A.syncAll();
  await C.syncAll();
  assert.deepEqual([row('tasks', id).notes, row('tasks', id).title], ['v9', 'Di A']);
});

test('due modifiche davvero diverse allo stesso campo restano un conflitto', async () => {
  const { A, B, id } = await pair();
  B.saveTask({ id, notes: 'v6' });
  B.net.lost = 1; await B.sync(); await pause();
  await A.syncAll(); A.saveTask({ id, notes: 'Di A' }); await A.syncAll(); await pause();
  B.saveTask({ id, notes: 'v9' }); await B.syncAll();
  assert.equal(row('tasks', id).notes, 'v9');
  assert.deepEqual(B.conflicts().map((c) => [c.field, c.mine, c.theirs, c.kept]), [['notes', 'v9', 'Di A', 'mine']]);
});

test('risposta persa per una riga nuova: resta anche un campo che alla creazione non c\'era', async () => {
  const uid = newcomer(), B = device(uid); await B.syncAll();
  const persa = async () => { B.net.lost = 1; await B.sync(); assert.equal(B.net.lost, 0); await pause(); };
  const fields = { priority: 2, labels: ['casa'], place: { name: 'Casa', lat: 1, lng: 2, radius: 200, on: 'leave' }, deadline: '2027-01-02', start_date: '2027-01-01', time_spent: 60, due_date: '2027-01-05' };
  for (const [f, v] of [...Object.entries(fields), ['tutti']]) {
    const patch = f === 'tutti' ? fields : { [f]: v };
    const { id } = B.saveTask({ title: 'Nuovo' }); await persa();
    B.saveTask({ id, ...patch }); await B.syncAll();
    const now = db.getTask(uid, id);
    for (const k in patch) for (const got of [now[k], B.task(id)[k]]) assert.deepEqual(got, patch[k], `${f}: ${k}`);
  }
  const p = B.saveProject({ name: 'P' }), e = B.saveEvent({ title: 'E', start_date: '2027-01-01' }), a = B.saveAlarm({ time: '07:00' }); for (let i = 0; i < 3; i++) await persa();
  B.saveProject({ id: p.id, description: 'D', target_date: '2027-02-02', status: 'run' }); B.archiveProject(p.id, true);
  B.saveEvent({ id: e.id, location: 'L', notes: 'N' }); B.saveAlarm({ id: a.id, label: 'L' });
  const q = B.saveProject({ name: 'Q' }); await B.syncAll();
  const now = row('projects', p.id);
  assert.deepEqual([now.description, now.target_date, now.status, now.archived_at > 0], ['D', '2027-02-02', 'run', true]);
  assert.deepEqual([row('events', e.id).location, row('events', e.id).notes, row('alarms', a.id).label], ['L', 'N', 'L']);
  B.saveProject({ id: q.id, name: 'Q2' }); const r = B.saveProject({ name: 'R' }); await persa(); B.trashProject(r.id, true); await B.syncAll();
  assert.ok(row('projects', r.id).trashed_at);
});

test('riga nuova che il server ha già in una versione di prima, di cui questa app non sa: vale la più recente', async () => {
  // L'app di prima non teneva le versioni partite: si aggiorna fra la risposta persa e l'invio dopo.
  const uid = newcomer(), B = device(uid), { id } = B.saveTask({ title: 'Nuovo', notes: 'v1' });
  B.net.lost = 1; await B.sync(); B.snapshot().tries.tasks = {}; await pause();
  B.saveTask({ id, notes: 'v2' }); B.net.down = true; await B.sync(); B.net.down = false; await B.syncAll();
  assert.deepEqual([row('tasks', id).notes, B.task(id).notes], ['v2', 'v2']);
});

// Due dispositivi, ognuno con i suoi campi: chi scrive un campo è uno solo, quindi alla
// fine deve valere la sua ultima versione. Un invio su quattro perde la risposta. Il task
// c'è già dappertutto, o nasce qui senza i campi che si scrivono dopo.
for (const born of [false, true]) test(`sequenze casuali con risposte perse, ${born ? 'riga nuova' : 'riga già arrivata'}: l'ultima versione di ogni campo resta`, async () => {
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
  const day = () => `2027-0${1 + rnd(9)}-${10 + rnd(18)}`, words = () => ['a', 'b', 'c'].slice(rnd(3));
  const FIELDS = [{ title: (x) => 'title ' + x, deadline: day, time_spent: () => rnd(1000) }, { notes: (x) => 'notes ' + x, priority: () => rnd(4), labels: words, start_date: day }];
  for (let run = 0; run < 40; run++) {
    const uid = newcomer(), A = device(uid), B = device(uid), want = {};
    await A.syncAll();
    const { id } = B.saveTask({ title: 'Titolo' });
    if (!born) { await B.syncAll(); await A.syncAll(); await pause(); }
    const edit = (S, x) => {
      const mine = FIELDS[S === A ? 0 : 1], field = Object.keys(mine)[rnd(Object.keys(mine).length)];
      if (S.task(id)) S.saveTask({ id, [field]: want[field] = mine[field](x) });
    };
    for (let step = 0; step < 12; step++) {
      const S = rnd(2) ? A : B;
      if (rnd(3)) { edit(S, `${run}.${step}`); await pause(); }
      if (rnd(2)) { S.net.lost = rnd(4) ? 0 : 1; const going = S.sync(); if (!rnd(3)) edit(S, `${run}.${step} dopo`); await going; S.net.lost = 0; }
    }
    for (const S of [A, B, A]) await S.syncAll();
    for (const f in want) for (const x of [db.getTask(uid, id), A.task(id), B.task(id)]) assert.deepEqual(x[f], want[f], `sequenza ${run}: ${f}`);
    assert.equal(A.conflicts().length + B.conflicts().length, 0);
  }
});

test('il tempo massimo di un invio cresce con quello che si manda, e comprende la lettura della risposta (#209)', async () => {
  const uid = newcomer(), S = device(uid);
  await S.syncAll();
  const limit = async (fn) => { S.net.timers.length = 0; fn?.(); await S.sync(); return Math.max(...S.net.timers.filter((ms) => ms !== S.READ_TIMEOUT)); };
  assert.equal(await limit(), 20000);
  const big = await limit(() => { for (let i = 0; i < 60; i++) S.saveTask({ title: 'Grande', notes: 'x'.repeat(15000) }); });
  assert.ok(big >= 100000, `${big} ms per 900 KB`);
  assert.ok(S.net.timers.includes(S.READ_TIMEOUT), 'anche la lettura ha un limite');
  // La prima lettura può aspettare il proprio turno sul server (FULL_SYNC_MAX).
  const F = device(uid); await F.sync();
  assert.ok(Math.max(...F.net.timers) >= 120000);
});

const LINK = (uid) => ({ url: base, token: db.createDevice(uid, 'telefono') });
// Un telefono già collegato una volta: setServer ricorda da dove vengono le righe.
async function linked(fields) {
  const x = await pair(fields), S = device(null);
  S.setServer(LINK(x.uid)); await S.syncAll(); await pause();
  return { ...x, S };
}
for (const how of ['scollegando', 'passando a un codice nuovo']) test(`${how}: le modifiche fatte intanto si uniscono campo per campo (#209)`, async () => {
  const { uid, A, S, id } = await linked();
  const other = A.saveTask({ title: 'Solo di A' }).id;
  await A.syncAll(); await S.syncAll();
  if (how === 'scollegando') S.setServer(null); else S.setServer(LINK(uid));
  await pause(); A.saveTask({ id, title: 'Titolo di A' }); A.deleteTask(other); await A.syncAll();
  await pause(); S.saveTask({ id, notes: 'Scritta da scollegato' });
  if (how === 'scollegando') S.setServer(LINK(uid));
  await S.syncAll();
  assert.deepEqual([row('tasks', id).title, row('tasks', id).notes, row('tasks', other).deleted], ['Titolo di A', 'Scritta da scollegato', 1]);
  assert.equal(S.task(id).title, 'Titolo di A');
  // La più recente è quella dell'altro: la nota resta lo stesso.
  S.setServer(null); await pause(); S.saveTask({ id, notes: 'Seconda nota' });
  await pause(); await A.syncAll(); A.saveTask({ id, title: 'Titolo 2' }); await A.syncAll();
  S.setServer(LINK(uid)); await S.syncAll();
  assert.deepEqual([row('tasks', id).title, row('tasks', id).notes, S.conflicts().length], ['Titolo 2', 'Seconda nota', 0]);
});

test('collegando un altro account la base di prima non conta', async () => {
  const { S, id } = await linked();
  S.setServer(null); S.saveTask({ id, notes: 'Mia' });
  assert.equal(S.snapshot().base.tasks[id].notes, 'v5');
  S.setServer(LINK(newcomer())); await S.syncAll();
  const copy = S.tasks().find((t) => t.title === 'Titolo');
  assert.notEqual(copy.id, id);
  assert.equal(row('tasks', copy.id).notes, 'Mia');
  assert.equal(row('tasks', id).notes, 'v5');
});

// ── Più schede dello stesso browser: memoria (mem) e sessione (who) in comune ──
function tab(mem, who) {
  const page = { reloads: 0, down: false, asked: [], answer: true }, fromApp = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, dispatchEvent() {}, addEventListener() {} };
  const location = { reload() { page.reloads++; } };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location, performance: { now: () => 0 }, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, AbortController, crypto,
    fetch: async (url, o = {}) => { if (page.down) offline(); return fetch(base + url, { ...o, signal: undefined, credentials: undefined, headers: { ...o.headers, Cookie: who.cookie } }); } });
  const S = window.RaptorStore;
  // Il pannello con la scelta, ridotto a quello che serve: page.answer dice quale pulsante si preme.
  const body = {}, side = { open: false, addEventListener: (_, fn) => { side.closed = fn; }, close() { side.open = false; side.closed(); }, showModal() {
    side.open = true;
    page.asked.push(body.innerHTML);
    if (page.answer) body.onclick({ target: { closest: (q) => q === '[data-drop]' } }); else side.close();
  } };
  const dropOthers = vm.runInNewContext(`${fromApp.match(/^ {2}const dropOthers = [\s\S]*?^ {2}\}\);$/m)?.[0]} dropOthers;`, { $: () => body, side, head: (t) => t, ic: () => '' });
  // Come si apre la pagina: il codice è quello di app.js.
  const enter = () => vm.runInNewContext(`${fromApp.match(/^ {6}const whoami = async[\s\S]*?^ {6}\};$/m)[0]} whoami();`, { S, ui: {}, localStorage, location, dropOthers });
  return Object.assign(S, { page, enter, location });
}
async function signIn(who, uid) {
  const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: db.getUser(uid).username, password: 'password-lunga' }) });
  who.cookie = res.headers.get('set-cookie').split(';')[0];
}
const flushed = () => new Promise((r) => setTimeout(r, 3)); // la memoria si scrive a fine gesto
const mine = (uid) => db.raw.prepare('SELECT title FROM tasks WHERE user_id = ? AND deleted = 0 ORDER BY title').all(uid).map((r) => r.title);
async function twoTabs() {
  const uid = newcomer(), mem = new Map(), who = {};
  await signIn(who, uid);
  const one = tab(mem, who), two = tab(mem, who);
  await one.enter(); await two.enter(); await one.syncAll(); await two.syncAll();
  return { uid, mem, who, one, two };
}

test('due schede: quello che è in coda nell\'altra non si perde, e «Esci» lo vede (#209)', async () => {
  const { uid, one, two } = await twoTabs();
  one.page.down = two.page.down = true;
  two.saveTask({ title: 'Nella seconda' }); await flushed();
  one.saveTask({ title: 'Nella prima' }); await flushed(); // riscrive tutta la memoria
  // La seconda si chiude senza aver mandato nulla. Dalla prima si esce.
  await one.sync();
  assert.ok(one.unsent());
  assert.deepEqual(one.tasks().map((t) => t.title).sort(), ['Nella prima', 'Nella seconda']);
  one.page.down = false; await one.syncAll();
  assert.equal(one.unsent(), false);
  assert.deepEqual(mine(uid), ['Nella prima', 'Nella seconda']);
  two.saveTask({ title: 'Dopo' }); await flushed();
  assert.ok(one.unsent(), 'anche se la prima non ha niente di suo');
});

test('due schede vive: chi ha preso una modifica dall\'altra segue lei, senza conflitti', async () => {
  const { uid, one, two } = await twoTabs();
  const { id } = two.saveTask({ title: 'Uno', notes: 'v1' }); await two.syncAll(); await one.syncAll(); await pause();
  two.saveTask({ id, notes: 'v2' }); await flushed();
  one.saveTask({ title: 'Altro' }); await flushed();
  assert.equal(one.task(id).notes, 'v2');
  await pause(); two.saveTask({ id, notes: 'v3' }); await flushed(); await two.syncAll();
  await one.syncAll(); await two.syncAll();
  assert.deepEqual([row('tasks', id).notes, one.task(id).notes, two.task(id).notes], ['v3', 'v3', 'v3']);
  assert.deepEqual([one.conflicts().length, two.conflicts().length, one.unsent(), two.unsent()], [0, 0, false, false]);
  assert.deepEqual(mine(uid), ['Altro', 'Uno']);
});

test('scheda aperta con una coda già presente: segue la scheda che la sta scrivendo, senza conflitti', async () => {
  const { mem, who, one, two } = await twoTabs();
  const { id } = one.saveTask({ title: 'T', notes: 'v1' }); await one.syncAll(); await two.syncAll(); await pause();
  one.page.down = true; one.saveTask({ id, notes: 'v2' }); await flushed();
  const late = tab(mem, who); late.page.down = true;
  await late.enter().catch(() => {});
  await pause(); one.saveTask({ id, notes: 'v3' }); await flushed();
  late.saveTask({ title: 'Altro' }); await flushed(); // riscrive tutta la memoria, e la prima si chiude
  assert.equal(late.task(id).notes, 'v3');
  late.page.down = false; await late.syncAll();
  assert.deepEqual([row('tasks', id).notes, late.conflicts().length, late.unsent()], ['v3', 0, false]);
});

test('due schede con lo stesso task nuovo: la prima lo manda com\'era, e resta la versione della seconda', async () => {
  const { one, two } = await twoTabs();
  one.page.down = two.page.down = true;
  const { id } = two.saveTask({ title: 'Nuovo', notes: 'v1' }); await flushed();
  one.saveTask({ title: 'Altro' }); await flushed(); // prende la coda della seconda
  one.page.down = false; await one.sync();
  await pause(); two.saveTask({ id, notes: 'v2' }); await flushed(); await two.sync();
  two.page.down = false; await two.syncAll(); await one.syncAll();
  assert.deepEqual([row('tasks', id).notes, one.task(id).notes, two.task(id).notes, two.conflicts().length], ['v2', 'v2', 'v2', 0]);
});

test('sessione passata a un altro: la scheda di prima non scrive con il suo account', async () => {
  const { uid, who, one } = await twoTabs(), bea = newcomer();
  one.page.down = true; one.saveTask({ title: 'Di Anna' }); await flushed(); one.page.down = false;
  await signIn(who, bea); // la pagina di Bea non si è ancora aperta
  await one.sync();
  assert.deepEqual([mine(bea), mine(uid), one.page.reloads], [[], [], 1]);
  await assert.rejects(one.fetchRaw('/api/backup'), /cambiato l'account/);
  await signIn(who, uid); await one.syncAll();
  assert.deepEqual(mine(uid), ['Di Anna']);
});

test('sessione scaduta con modifiche in coda ed entra un altro: si chiede prima di perderle', async () => {
  const { uid, mem, who, one } = await twoTabs(), bea = newcomer();
  one.page.down = true; one.saveTask({ title: 'Di Anna' }); await flushed();
  await signIn(who, bea);
  const hers = tab(mem, who); hers.page.answer = false;
  await assert.rejects(hers.enter(), /account di prima/);
  assert.deepEqual([hers.page.asked.length, hers.location.href], [1, '/login.html']);
  for (const label of ['Rientra con l\'altro account', 'Elimina le modifiche']) assert.ok(hers.page.asked[0].includes(`<b>${label}</b>`), label);
  assert.equal((await fetch(base + '/api/me', { headers: { Cookie: who.cookie } })).status, 401, 'Bea è uscita');
  await signIn(who, uid);
  const back = tab(mem, who); await back.enter(); await back.syncAll();
  assert.deepEqual([mine(uid), back.page.asked.length], [['Di Anna'], 0]);
  // Se dice di sì, entra con i suoi dati e quelli di prima spariscono.
  back.page.down = true; back.saveTask({ title: 'Lasciato' }); await flushed();
  await signIn(who, bea);
  const again = tab(mem, who); await again.enter(); await again.syncAll();
  assert.deepEqual([again.page.asked.length, again.tasks().length, mine(bea)], [1, 0, []]);
});

for (const how of ['il ramo sta solo senza il più profondo', 'il ramo esce da quello eliminato']) test(`senza rete, elimino un sottoprogetto profondo e sposto il ramo: lo spostamento resta (S7: ${how})`, async () => {
  const uid = newcomer(), S = device(uid), p = (name, parent) => S.saveProject({ name, parent_id: parent?.id || null });
  // Destinazione a tre livelli; il ramo ne ha tre, e senza l'ultimo due: 3 + 2 = 5.
  const a = p('A'), b = p('B', a), c = p('C', b), r = p('R'), s = p('S', r), d = p('D', s);
  const task = S.saveTask({ title: 'In D', project_id: d.id }), out = S.saveTask({ title: 'Salvato', project_id: d.id });
  await S.syncAll(); await pause();
  const [gone, moved] = how.startsWith('il ramo sta') ? [d, r] : [r, s];
  if (gone === r) S.saveProject({ id: s.id, parent_id: b.id }); // prima esce, poi si elimina la madre
  else S.saveTask({ id: out.id, project_id: a.id });
  S.destroyProject(gone.id);
  if (gone === d) S.saveProject({ id: r.id, parent_id: c.id });
  await S.syncAll();
  const to = gone === d ? c.id : b.id;
  assert.deepEqual([row('projects', moved.id).parent_id, S.project(moved.id).parent_id, row('projects', gone.id).deleted, row('projects', moved.id).deleted], [to, to, 1, 0]);
  assert.deepEqual([row('tasks', task.id).deleted, row('tasks', out.id).deleted], [gone === d ? 1 : 0, 0]);
});

test('posto di un progetto altrui, spostato da chi non lo gestisce: torna quello del server, senza avviso', async () => {
  const anna = newcomer(), bea = newcomer(), A = device(anna), B = device(bea);
  const p = A.saveProject({ name: 'Comune' }); await A.syncAll();
  db.shareProject(anna, p.id, bea, 'write');
  await B.syncAll(); await pause();
  const at = row('projects', p.id).position;
  B.saveProject({ id: p.id, position: at + 7 });
  await B.syncAll();
  assert.deepEqual([row('projects', p.id).position, B.project(p.id).position, B.takeLost(), B.unsent()], [at, at, null, false]);
});

test('un progetto in eliminazione che non è mio non allarga il limite dei livelli', async () => {
  const anna = newcomer(), bea = newcomer(), A = device(anna), B = device(bea);
  const p = (S, name, parent) => S.saveProject({ name, parent_id: parent?.id || null });
  const r = p(A, 'R'); await A.syncAll(); db.shareProject(anna, r.id, bea, 'write'); await B.syncAll();
  const d = p(B, 'D', B.project(r.id)); await B.syncAll(); await A.syncAll();
  let deep = null; for (let i = 0; i < 4; i++) deep = p(A, 'L' + i, deep);
  await A.syncAll();
  const now = Date.now() + 1000;
  db.applyChanges(anna, { projects: [{ ...A.project(r.id), parent_id: deep.id, updated_at: now }], deleting: [d.id] });
  assert.equal(row('projects', r.id).parent_id, null);
});

// Anna ha un progetto condiviso; Bea vi ha creato un sottoprogetto con un task.
async function shared(role = 'write') {
  const anna = newcomer(), bea = newcomer(), A = device(anna), B = device(bea);
  const p = A.saveProject({ name: 'Di Anna' }); await A.syncAll();
  db.shareProject(anna, p.id, bea, role); await B.syncAll();
  return { anna, bea, A, B, p };
}
test('sottoprogetto di un membro: la proprietaria non lo elimina, e i dispositivi restano uguali (#209)', async () => {
  const { A, B, p } = await shared();
  const sub = B.saveProject({ name: 'Di Bea', parent_id: p.id }), t = B.saveTask({ title: 'In Di Bea', project_id: sub.id });
  await B.syncAll(); await A.syncAll();
  // L'app non lo propone e non tocca i task.
  assert.ok(!A.owns(A.project(sub.id)) && A.owns(A.project(p.id)));
  A.trashProject(sub.id, true); A.destroyProject(sub.id);
  assert.equal(A.unsent(), false);
  // Con la madre nel cestino il suo resta fuori.
  A.trashProject(p.id, true); await A.syncAll(); await B.syncAll();
  assert.deepEqual([A, B].map((S) => [!!S.project(p.id).trashed_at, !!S.project(sub.id).trashed_at]), [[true, false], [true, false]]);
  A.trashProject(p.id, false); await A.syncAll();
  // Un'app vecchia ci prova lo stesso: riceve la riga com'è.
  const since = A.snapshot().since, before = A.snapshot().projects[sub.id];
  const res = await A.api('/api/sync', { body: { since, projects: [{ ...before, deleted: 1, updated_at: Date.now() + 5, _base: before }] } });
  assert.deepEqual(res.projects.map((x) => [x.id, x.deleted]), [[sub.id, 0]]);
  assert.deepEqual(res.denied, [{ kind: 'projects', id: sub.id }]);
  assert.equal(row('tasks', t.id).deleted, 0);
});

test('progetto eliminato senza rete, che intanto è passato a un altro: torna con i suoi task, e si dice', async () => {
  const { anna, bea, A, B, p } = await shared();
  const [one, two] = [A, B].map((S, i) => S.saveTask({ title: 'Task ' + i, project_id: p.id }));
  await A.syncAll(); await B.syncAll(); await A.syncAll(); await pause();
  db.raw.prepare('UPDATE projects SET user_id = ? WHERE id = ?').run(bea, p.id);
  db.shareProject(bea, p.id, anna, 'write');
  A.destroyProject(p.id);
  await A.syncAll();
  assert.deepEqual([p, one, two].map(({ id }, i) => row(i ? 'tasks' : 'projects', id).deleted), [0, 0, 0]);
  assert.deepEqual([A.project(p.id)?.name, A.tasks().length, A.takeLost(), A.unsent()], ['Di Anna', 2, { denied: 1 }, false]);
});

test('modifica senza rete in un progetto diventato in sola lettura: si dice che non è stata salvata (#209)', async () => {
  const { anna, bea, A, B, p } = await shared();
  const t = A.saveTask({ title: 'Di Anna', project_id: p.id }); await A.syncAll(); await B.syncAll(); await pause();
  db.shareProject(anna, p.id, bea, 'read');
  B.saveTask({ id: t.id, title: 'Riscritto da Bea' });
  const e = B.saveEvent({ title: 'Nuovo di Bea' });
  B.saveEvent({ id: e.id, notes: 'Suo' });
  await B.syncAll();
  assert.equal(row('tasks', t.id).title, 'Di Anna');
  assert.deepEqual([B.task(t.id).title, B.event(e.id).notes, B.takeLost()?.denied], ['Di Anna', 'Suo', 1]);
});

test('ripristino da scollegati di un progetto in sola lettura: conta solo quello che si è cambiato davvero', async () => {
  const { bea, A, B, p } = await shared('read');
  const [one, two] = ['Uno', 'Due'].map((title) => A.saveTask({ title, project_id: p.id })); await A.syncAll(); await B.syncAll();
  const copy = JSON.parse(JSON.stringify(B.snapshot())), S = device(null);
  const own = ({ role, owner, people, members, ...x }) => ({ ...x, theirs: people?.[0]?.username || 1 });
  await S.putRows({ projects: [own(copy.projects[p.id])], tasks: [copy.tasks[one.id], copy.tasks[two.id]] });
  await pause(); S.saveTask({ id: one.id, title: 'Cambiato' });
  S.setServer(LINK(bea)); await S.syncAll();
  assert.deepEqual([row('tasks', one.id).title, S.task(one.id).title, S.task(two.id).title, S.takeLost()], ['Uno', 'Uno', 'Due', { denied: 1 }]);
});

test('il controllo di una copia non dice nulla dei commenti e degli allegati che non si vedono (#209)', async () => {
  const { anna, A, B, p } = await shared('read');
  const seen = A.saveTask({ title: 'Condiviso', project_id: p.id }), secret = A.saveTask({ title: 'Privato' }); await A.syncAll(); await B.syncAll();
  const ids = [seen, secret].map((t) => [db.addComment(anna, t.id, 'Testo').id, t.id]);
  const files = [seen, secret].map((t) => [db.addAttachment(anna, t.id, { name: 'a.txt', mime: 'text/plain', data: Buffer.from('x') }).id, t.id]);
  const check = async (S, tasks = []) => { const r = await S.api('/api/backup/check', { body: { format: FORMAT, projects: [[p.id, 0, db.getUser(anna).username]], tasks, comments: ids, attachments: files } }); return [r.comments, r.attachments]; };
  assert.deepEqual(await check(A), [[], []]);
  for (const tasks of [[], [[secret.id, null], [seen.id, p.id]]]) assert.deepEqual(await check(B, tasks), [[ids[1][0]], [files[1][0]]]);
});

test('il limite di richieste conta per persona anche dall\'app, non per indirizzo (#209)', async () => {
  const left = async (token) => Number((await fetch(base + '/api/me', { headers: { Authorization: 'Bearer ' + token } })).headers.get('x-ratelimit-remaining'));
  const [a, b] = [newcomer(), newcomer()].map((u) => db.createDevice(u, 'telefono'));
  const first = await left(a); assert.ok(first > 0);
  assert.deepEqual([await left(a), await left(b), await left(a)], [first - 1, first, first - 2]);
});

// ── Sezioni, In arrivo e spostamenti ──
const config = (limit) => ({ limit, rules: {} });
const limitOf = (id) => JSON.parse(row('sections', id).config).limit;
test('risposta persa per una sezione, nuova o già arrivata: vale l\'ultima modifica, e quella di un altro dispositivo resta', async () => {
  const { A, B } = await pair(), p = B.saveProject({ name: 'P' }), old = B.saveSection({ project_id: p.id, name: 'Una' });
  await B.syncAll(); await A.syncAll(); await pause();
  B.saveSection({ id: old.id, name: 'Due' });
  const born = B.saveSection({ project_id: p.id, name: 'Nuova' });
  B.net.lost = 1; await B.sync(); await A.syncAll(); await pause();
  for (const x of [old, born]) A.saveSection({ id: x.id, config: config(7) });
  await A.syncAll(); await pause();
  B.saveSection({ id: old.id, name: 'Una' }); B.saveSection({ id: born.id, name: 'Nuova 2' }); await B.syncAll(); await A.syncAll();
  for (const [x, name] of [[old, 'Una'], [born, 'Nuova 2']]) {
    assert.deepEqual([row('sections', x.id).name, limitOf(x.id)], [name, 7]);
    for (const S of [A, B]) assert.deepEqual([S.section(x.id).name, S.section(x.id).config.limit], [name, 7]);
  }
  assert.deepEqual([A.conflicts().length, B.conflicts().length, B.unsent()], [0, 0, false]);
});

test('risposta persa mentre un task va da In arrivo a una sezione: tornandoci resta lì, con la nota di un altro', async () => {
  const { A, B, id } = await pair(), p = B.saveProject({ name: 'P' }), x = B.saveSection({ project_id: p.id, name: 'X' });
  await B.syncAll(); await A.syncAll(); await pause();
  const box = B.inbox().id;
  assert.equal(B.task(id).project_id, box);
  B.saveTask({ id, project_id: p.id, section_id: x.id });
  B.net.lost = 1; await B.sync(); await pause();
  assert.deepEqual([row('tasks', id).project_id, row('tasks', id).section_id], [p.id, x.id]);
  await A.syncAll(); A.saveTask({ id, notes: 'Di A' }); await A.syncAll(); await pause();
  B.saveTask({ id, project_id: box, section_id: null }); await B.syncAll(); await A.syncAll();
  for (const t of [row('tasks', id), A.task(id), B.task(id)]) assert.deepEqual([t.project_id, t.section_id, t.notes], [box, null, 'Di A']);
  assert.equal(B.conflicts().length, 0);
});

test('scollegando e tornando: sezioni e task spostati si uniscono campo per campo', async () => {
  const { uid, A, S, id } = await linked(), p = A.saveProject({ name: 'P' }), [x, y] = ['X', 'Y'].map((name) => A.saveSection({ project_id: p.id, name }));
  await A.syncAll(); await S.syncAll(); S.setServer(null); await pause();
  S.saveSection({ id: x.id, name: 'X da scollegato' }); S.saveTask({ id, project_id: p.id, section_id: x.id }); await pause();
  A.saveSection({ id: x.id, config: config(4) }); A.saveSection({ id: y.id, name: 'Y di A' }); A.saveTask({ id, notes: 'Di A' }); await A.syncAll();
  S.setServer(LINK(uid)); await S.syncAll(); await A.syncAll();
  assert.deepEqual([row('sections', x.id).name, limitOf(x.id), row('sections', y.id).name], ['X da scollegato', 4, 'Y di A']);
  for (const t of [row('tasks', id), A.task(id), S.task(id)]) assert.deepEqual([t.project_id, t.section_id, t.notes], [p.id, x.id, 'Di A']);
  assert.deepEqual([S.inbox().id, S.section(y.id).name, S.conflicts().length, S.takeLost()], [A.inbox().id, 'Y di A', 0, null]);
});

test('scollegando da un server senza sezioni e tornando dopo l’aggiornamento, i task restano nelle loro sezioni', async () => {
  const uid = newcomer();
  let vecchio = true, richiesteDopo = 0;
  // Il server del test scrive davvero le righe. Prima dell'aggiornamento si
  // simulano le risposte senza sezioni e i task senza section_id.
  const request = async (url, opts) => {
    if (!url.endsWith('/api/sync')) return fetch(url, opts);
    if (!vecchio) {
      uguale(++richiesteDopo <= 12, true, 'la coda deve finire');
      return fetch(url, opts);
    }
    const body = JSON.parse(opts.body);
    body.tasks = body.tasks.map((t) => ({ ...t, section_id: null }));
    const response = await fetch(url, { ...opts, body: JSON.stringify(body) });
    const data = await response.json();
    delete data.sections;
    return Response.json(data, { status: response.status });
  };
  const S = device(uid, new Map(), src, request);
  await S.syncAll();
  const p = S.saveProject({ name: 'P' });
  const x = S.saveSection({ project_id: p.id, name: 'Sezione' });
  const y = S.saveSection({ project_id: S.inbox().id, name: 'In arrivo da fare' });
  const [fermo, qui, altrove, inbox] = ['Fermo', 'Qui', 'Altrove', 'In arrivo'].map((title, i) => {
    const section = i === 3 ? y : x;
    return S.saveTask({ title, project_id: section.project_id, section_id: section.id });
  });
  await S.syncAll();
  for (const t of [fermo, qui, altrove, inbox]) {
    uguale(row('tasks', t.id).section_id, null);
    uguale(S.task(t.id).section_id, t.section_id);
  }

  S.setServer(null);
  S.saveTask({ id: qui.id, title: 'Cambiato sul telefono' });
  db.patchTask(uid, altrove.id, { notes: 'Cambiato altrove' });
  vecchio = false;

  // Anche riaprendo l'app da scollegata, deve ricordare le capacità di quel server.
  await pause();
  const T = device(null, S.mem, src, request);
  T.setServer(LINK(uid));
  await T.syncAll();
  for (const t of [fermo, qui, altrove, inbox]) {
    uguale(row('tasks', t.id).section_id, t.section_id, t.title + ' sul server');
    uguale(T.task(t.id).section_id, t.section_id, t.title + ' sul telefono');
  }
  for (const t of [T.task(qui.id), row('tasks', qui.id)]) uguale(t.title, 'Cambiato sul telefono');
  for (const t of [T.task(altrove.id), row('tasks', altrove.id)]) uguale(t.notes, 'Cambiato altrove');
  uguali([T.conflicts().length, T.pending(), T.unsent()], [0, false, false]);
});

test('risposta persa, poi un altro account sullo stesso server: sezioni e task passano con id nuovi, interi', async () => {
  const { S, id } = await linked(), p = S.saveProject({ name: 'P' }), x = S.saveSection({ project_id: p.id, name: 'X' });
  await S.syncAll(); await pause();
  S.saveSection({ id: x.id, name: 'X 2' }); S.saveTask({ id, project_id: p.id, section_id: x.id });
  S.net.lost = 1; await S.sync(); await pause();
  S.setServer(null); S.saveTask({ id, notes: 'Dopo' });
  const other = newcomer(); S.setServer(LINK(other)); await S.syncAll();
  const t = S.tasks().find((r) => r.title === 'Titolo'), s = S.section(t.section_id);
  assert.ok(t.id !== id && s.id !== x.id && s.project_id === t.project_id);
  assert.deepEqual([row('tasks', t.id).user_id, row('tasks', t.id).section_id, row('tasks', t.id).notes, row('sections', s.id).name], [other, s.id, 'Dopo', 'X 2']);
  assert.deepEqual([row('tasks', id).notes, row('sections', x.id).name], ['v5', 'X 2']);
});

test('sezione nuova o cambiata in un progetto diventato in sola lettura: torna com\'era, e si dice', async () => {
  const { anna, bea, A, B, p } = await shared(), x = A.saveSection({ project_id: p.id, name: 'Di Anna' });
  await A.syncAll(); await B.syncAll(); await pause();
  db.shareProject(anna, p.id, bea, 'read');
  B.saveSection({ id: x.id, name: 'Di Bea' }); B.saveSection({ project_id: p.id, name: 'Nuova' });
  await B.syncAll();
  assert.equal(row('sections', x.id).name, 'Di Anna');
  assert.deepEqual([B.sections(p.id).map((s) => s.name), B.takeLost()?.denied, B.unsent()], [['Di Anna'], 2, false]);
});

test('due schede: la sezione e gli stati compressi in coda nell\'altra non si perdono', async () => {
  const { uid, one, two } = await twoTabs(), p = one.saveProject({ name: 'P' }), t = one.saveTask({ title: 'T', project_id: p.id });
  await one.syncAll(); await two.syncAll();
  one.page.down = two.page.down = true;
  const x = two.saveSection({ project_id: p.id, name: 'X' }); two.setCollapsed(t.id, true); two.setSectionCollapsed(x.id, true); await flushed();
  one.saveTask({ title: 'Nella prima' }); await flushed(); // riscrive tutta la memoria
  assert.deepEqual([one.section(x.id)?.name, one.isCollapsed(t.id), one.sectionCollapsed(x.id)], ['X', true, true]);
  one.page.down = false; await one.syncAll();
  const count = (k) => db.raw.prepare(`SELECT COUNT(*) n FROM ${k} WHERE user_id = ? AND collapsed = 1`).get(uid).n;
  assert.deepEqual([row('sections', x.id).name, count('task_collapsed'), count('section_collapsed')], ['X', 1, 1]);
});

test('senza rete, un ramo e una sezione escono da un progetto che poi si elimina: restano con i loro task', async () => {
  const { A, B } = await pair(), root = A.saveProject({ name: 'Radice' }), p2 = A.saveProject({ name: '2', parent_id: root.id }), p3 = A.saveProject({ name: '3', parent_id: p2.id }), p4 = A.saveProject({ name: '4', parent_id: p3.id });
  const x = A.saveSection({ project_id: p4.id, name: 'X' }), t = A.saveTask({ title: 'In X', project_id: p4.id, section_id: x.id }), deep = A.saveProject({ name: 'Altra' }), d2 = A.saveProject({ name: 'Altra 2', parent_id: deep.id }), d3 = A.saveProject({ name: 'Altra 3', parent_id: d2.id });
  await A.syncAll(); await pause();
  A.net.down = true; A.moveSectionToProject(x.id, p3.id); A.destroyProject(p4.id); A.saveProject({ id: p2.id, parent_id: d3.id }); await A.sync();
  A.net.down = false; await A.syncAll(); await B.syncAll();
  assert.ok(A.net.sent.some((b) => b.deleting?.includes(p4.id)));
  for (const S of [A, B]) assert.deepEqual([S.project(p2.id).parent_id, S.section(x.id)?.project_id, S.task(t.id).project_id, S.task(t.id).section_id], [d3.id, p3.id, p3.id, x.id]);
  assert.deepEqual([row('projects', p4.id).deleted, row('sections', x.id).deleted, row('tasks', t.id).deleted], [1, 0, 0]);
});

// ── Versioni miste: le app già installate (fixtures) con questo server ──
const OLD = ['0.1.0', '0.2.0', '0.3.0'].map((v) => [v, fs.readFileSync(path.join(__dirname, `fixtures/store-${v}.js`), 'utf8')]);
const flush = async (S) => { for (let i = 0; i < 6; i++) await S.sync(); assert.equal(S.status().error, null); };
for (const [version, code] of OLD) test(`app ${version} e app nuova sullo stesso server: modifiche unite, permessi e aggiornamento dell'app`, async () => {
  const uid = newcomer(), bea = newcomer(), N = device(uid), mem = new Map(), V = device(uid, mem, code);
  const p = V.saveProject({ name: 'Comune' }), t = V.saveTask({ title: 'Titolo', notes: 'v1', project_id: p.id }), del = V.saveTask({ title: 'Da eliminare' });
  await flush(V); await N.syncAll(); await pause();
  // Ognuna cambia un campo senza sapere dell'altra; la risposta della nuova si perde.
  V.saveTask({ id: t.id, title: 'Della vecchia' }); N.saveTask({ id: t.id, notes: 'v2' });
  N.net.lost = 1; await N.sync(); await pause(); N.saveTask({ id: t.id, notes: 'v3' }); N.deleteTask(del.id);
  await flush(V); await N.syncAll(); await flush(V);
  for (const x of [row('tasks', t.id), N.task(t.id), V.task(t.id)]) assert.deepEqual([x.title, x.notes], ['Della vecchia', 'v3']);
  assert.deepEqual([row('tasks', del.id).deleted, V.tasks().length, N.conflicts().length], [1, 1, 0]);
  // Scrive in sola lettura: ignora «denied» e riprende la riga del server.
  db.shareProject(uid, p.id, bea, 'write');
  const G = device(bea, new Map(), code); await flush(G); await pause();
  db.shareProject(uid, p.id, bea, 'read'); G.saveTask({ id: t.id, title: 'Di Bea' }); await flush(G);
  assert.deepEqual([row('tasks', t.id).title, G.task(t.id).title], ['Della vecchia', 'Della vecchia']);
  // Risposta persa, poi l'app si aggiorna con la coda piena: riparte dalla stessa memoria.
  await pause(); V.saveTask({ id: t.id, notes: 'v4' }); const born = V.saveTask({ title: 'Nuovo', notes: 'a' });
  V.net.lost = 1; await V.sync(); await pause(); V.saveTask({ id: born.id, notes: 'b' });
  V.net.down = true; await V.sync(); // la memoria si scrive a fine gesto
  const U = device(uid, mem); await U.syncAll(); await N.syncAll();
  for (const x of [U, N]) assert.deepEqual([x.task(t.id).notes, x.task(born.id).notes, x.unsent()], ['v4', 'b', false]);
  assert.deepEqual([row('tasks', t.id).title, U.conflicts().length], ['Della vecchia', 0]);
});
