// Copie fatte dalla versione 1 (colonne del Kanban, task senza progetto) lette
// da questa: file veri in fixtures/backup-v1, scritti dal codice di allora.
// Il metro è la migrazione: importare la copia deve dare quello che darebbe
// aggiornare gli stessi dati. In fondo, il giro completo del formato 2.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const zlib = require('node:zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-f1-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000' });
const { app } = require('../server');
const db = require('../db');
const B = require('../public/js/backup.js');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const Activity = require('../public/js/activity.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures/backup-v1', name));
const copy = (name) => new Blob([fixture(name)]);
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
function device(account = null, data = null) {
  const mem = new Map();
  if (account) mem.set('raptor.server', JSON.stringify(account));
  if (data) mem.set('raptor.data.v1', data);
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorTemplates: require('../public/js/templates.js'), RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  // Senza server l'avvio crea In arrivo e porta i dati vecchi alle sezioni.
  if (!account) window.RaptorStore.start();
  return Object.assign(window.RaptorStore, { mem, localStorage });
}
const account = (username) => ({ url: base, token: db.createDevice(db.createUser({ username, password: 'password-lunga' }).id, 'prova') });
const rows = (S, k) => Object.values(S.snapshot()[k]).filter((r) => !r.deleted);
const sectionNames = (S, p) => M.sortSections(rows(S, 'sections').filter((x) => x.project_id === p)).map((x) => x.name);
const byTitle = (S, title) => rows(S, 'tasks').find((t) => t.title === title);
const plain = (x) => JSON.parse(JSON.stringify(x));
// Gli elementi con i nomi al posto degli id, che cambiano da un posto all'altro.
// keep: campi da lasciare fuori dal confronto, e perché lo dice chi la chiama.
function shape(S, skip = {}) {
  const d = S.snapshot(), name = (k, x) => (x ? d[k][x]?.title ?? d[k][x]?.name ?? `?${x}` : null);
  return Object.fromEntries(B.KINDS.map((k) => [k, rows(S, k).map((r) => {
    const o = plain(Object.fromEntries(Object.entries(B.SCHEMA[k]).map(([f, clean]) => [f, clean(r[f], r)])));
    for (const f of skip[k] || []) delete o[f];
    if ('project_id' in o) o.project_id = name('projects', o.project_id);
    if ('parent_id' in o) o.parent_id = name(k, o.parent_id);
    if (k === 'tasks') { o.section_id = name('sections', o.section_id); o.deps = o.deps.map((x) => name('tasks', x)); }
    return o;
  }).sort((a, b) => (JSON.stringify([a.title, a.project_id, a.name, a.label]) < JSON.stringify([b.title, b.project_id, b.name, b.label]) ? -1 : 1))]));
}
// Una sezione nata da una colonna non ha una data di nascita; gli id delle
// persone (assegnati) li decide chi riceve.
// reminded_at: un promemoria già passato torna dalla copia come già inviato.
const SKIP = { sections: ['created_at'], projects: ['created_at'], tasks: ['assignees', 'reminded_at'] };
// Sullo stesso account non c'è niente da fare: né righe nuove né differenze.
const nothing = (p) => assert.deepEqual(B.KINDS.map((k) => [k, p.stats[k].add, p.stats[k].change]), B.KINDS.map((k) => [k, 0, 0]), JSON.stringify(p.stats));

// Il server di allora, aggiornato a questa versione: le migrazioni girano all'avvio.
async function migrated(t) {
  const home = fs.mkdtempSync(path.join(dir, 'migrato-'));
  fs.writeFileSync(path.join(home, 'raptor.db'), zlib.gunzipSync(fixture('server.db.gz')));
  // Il database non contiene gli allegati: il file è quello della copia.
  for (const [name, get] of await B.unpack(copy('server.zip'))) if (name.startsWith('allegati/')) {
    fs.mkdirSync(path.join(home, 'attachments'), { recursive: true });
    fs.writeFileSync(path.join(home, 'attachments', name.split('/')[1]), Buffer.from(await (await get()).arrayBuffer()));
  }
  const child = fork('-e', [`
    const { app } = require('./server');
    const db = require('./db');
    const id = db.getUserByUsername('anna').id;
    const s = app.listen(0, '127.0.0.1', () => process.send({ url: 'http://127.0.0.1:' + s.address().port, token: db.createDevice(id, 'Test') }));
  `], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: path.join(home, 'raptor.db') }, execArgv: [], silent: true });
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) { const closed = once(child, 'exit'); child.kill(); await closed; } });
  return Promise.race([
    once(child, 'message').then(([m]) => m),
    once(child, 'exit').then(([code]) => { throw new Error(`Server migrato terminato con codice ${code}`); }),
  ]);
}

test('la copia v1 si legge: colonne in sezioni, task sciolti senza progetto, formato dichiarato', async () => {
  const doc = await B.read(copy('server.zip'));
  assert.equal(doc.format, 1);
  const casa = doc.projects.find((p) => p.name === 'Casa');
  assert.ok(!('board' in casa) && !('col' in doc.tasks[0]));
  assert.deepEqual(doc.sections.map((x) => [x.project_id, x.name, x.position, x.archived]), ['Da fare', 'Verifica', 'A Bea', 'Fatto'].map((n, i) => [casa.id, n, i + 1, 0]), 'il progetto di serie non crea sezioni');
  assert.equal(doc.sections[1].config.limit, 3);
  assert.equal(doc.sections[1].config.rules.status, 'doing');
  const where = Object.fromEntries(doc.tasks.map((t) => [t.title, doc.sections.find((x) => x.id === t.section_id)?.name ?? null]));
  assert.deepEqual(where, { 'Tinteggiare': 'Verifica', 'Comprare la vernice': null, 'Senza colonna': 'Da fare', 'Colonna che non c\'è più': 'Verifica', 'Colonna di un altro stato': 'Fatto',
    'Piastrelle': null, 'Senza progetto': null, 'Sotto quello sciolto': null, 'Archiviato': null, 'Nel progetto di serie': null });
  // Stesso file, stesse sezioni: gli id non cambiano da una lettura all'altra.
  assert.deepEqual((await B.read(copy('server.zip'))).sections.map((x) => x.id), doc.sections.map((x) => x.id));
  assert.ok(doc.sections.every((x) => db.isId(x.id)));
});

test('telefono senza server: importare la copia v1 dà gli stessi dati che aggiornare l\'app', async () => {
  const updated = device(null, fixture('telefono.json').toString());
  const T = device();
  const doc = await B.read(copy('telefono.zip'));
  const r = await B.restore(T, doc, { storage: T.localStorage });
  assert.deepEqual([r.failed, r.stats.sections.add, r.stats.tasks.add], [[], 4, 10]);
  assert.deepEqual(shape(T, SKIP), shape(updated, SKIP));
  assert.equal(T.project(byTitle(T, 'Senza progetto').project_id).inbox_project, 1);
  assert.equal(T.project(byTitle(T, 'Sotto quello sciolto').project_id).inbox_project, 1);
  assert.equal(T.mem.has('raptor.saved'), false);
  // Di nuovo, e sull'app aggiornata dagli stessi dati: niente doppioni.
  for (const S of [T, updated]) {
    nothing((await B.check(S, doc)).preview(true));
    await B.restore(S, doc, { overwrite: true });
    assert.equal(rows(S, 'sections').length, 4);
    assert.equal(rows(S, 'projects').filter((p) => p.inbox_project).length, 1);
  }
});

test('col server: importare la copia v1 in un account vuoto dà gli stessi dati che aggiornare il server', async (t) => {
  const old = device(await migrated(t)), doc = await B.read(copy('server.zip'));
  await old.syncAll();
  const N = device(account('anna'));
  const r = await B.restore(N, doc);
  assert.deepEqual([r.failed, r.comments, r.attachments, r.stats.sections.add, r.stats.tasks.add], [[], 2, 1, 4, 10]);
  const fresh = device({ ...JSON.parse(N.mem.get('raptor.server')) });
  await fresh.syncAll();
  // Le regole «assegna a» dipendono da chi c'è nel progetto: si guardano a parte.
  const noAssign = (x) => { for (const s of x.sections) delete s.config.rules.assign; return x; };
  assert.deepEqual(noAssign(shape(fresh, SKIP)), noAssign(shape(old, SKIP)));
  const bea = rows(fresh, 'sections').find((x) => x.name === 'A Bea');
  assert.deepEqual(plain(bea.config.rules.assign.to), [fresh.me()], 'il progetto nuovo è solo mio: resta chi lo vede');
  // Anche commenti, allegati e modelli.
  const extras = await fresh.api('/api/backup?format=' + B.FORMAT);
  assert.deepEqual(extras.comments.map((c) => c.body).sort(), ['Colore scelto: bianco', 'Va bene']);
  assert.equal(extras.attachments[0].size, 3000);
  assert.deepEqual(extras.templates, (await old.api('/api/backup?format=' + B.FORMAT)).templates);
  nothing((await B.check(fresh, doc)).preview(true));
});

test('la copia v1 sull\'account che nel frattempo è stato aggiornato: niente da fare, niente doppioni', async (t) => {
  const S = device(await migrated(t)), doc = await B.read(copy('server.zip'));
  const p = (await B.check(S, doc)).preview(true);
  nothing(p);
  assert.deepEqual([p.comments, p.attachments, p.templates], [[], [], []]);
  // Una sezione archiviata dopo la copia resta la stessa, e torna attiva solo se lo si chiede.
  const casa = rows(S, 'projects').find((x) => x.name === 'Casa');
  const verifica = rows(S, 'sections').find((x) => x.name === 'Verifica');
  S.archiveSection(verifica.id);
  await S.syncAll();
  await B.restore(S, doc);
  assert.equal(S.section(verifica.id).archived, 1);
  await B.restore(S, doc, { overwrite: true });
  assert.equal(S.section(verifica.id).archived, 0);
  assert.equal(byTitle(S, 'Tinteggiare').status, 'doing');
  assert.deepEqual(sectionNames(S, casa.id), ['Da fare', 'Verifica', 'A Bea', 'Fatto']);
  // Eliminata: torna, con i suoi task.
  S.deleteSection(verifica.id);
  await S.syncAll();
  assert.equal(byTitle(S, 'Tinteggiare'), undefined);
  assert.deepEqual((await B.restore(S, doc)).failed, []);
  assert.deepEqual(sectionNames(S, casa.id), ['Da fare', 'Verifica', 'A Bea', 'Fatto']);
  assert.equal(S.section(byTitle(S, 'Tinteggiare').section_id).name, 'Verifica');
  // Chi dipendeva dal task eliminato ha perso il legame: è una modifica, torna solo se lo si chiede.
  assert.equal(byTitle(S, 'Piastrelle').deps.length, 0);
  await B.restore(S, doc, { overwrite: true });
  assert.deepEqual(plain(byTitle(S, 'Piastrelle').deps), [byTitle(S, 'Tinteggiare').id]);
  nothing((await B.check(S, doc)).preview(true));
});

test('copia v1 rovinata: rifiutata, e non cambia nulla', async () => {
  const S = device();
  S.saveTask({ title: 'Mio' });
  await new Promise((r) => setImmediate(r));
  const was = [...S.mem].sort();
  for (const name of ['server.zip', 'telefono.zip']) {
    const buf = fixture(name), at = buf.indexOf('Verifica');
    const flipped = Buffer.from(buf); flipped[at] ^= 1;
    for (const bad of [flipped, buf.subarray(0, buf.length - 40), buf.subarray(0, 900)]) await assert.rejects(B.read(new Blob([bad])).then((doc) => B.restore(S, doc)), /rovinato|non è una copia/);
  }
  assert.deepEqual([...S.mem].sort(), was);
});

test('dalla copia v1 alla copia nuova: riesportata nel formato 6 e riletta, stessi dati', async () => {
  const T = device();
  await B.restore(T, await B.read(copy('telefono.zip')));
  const out = await B.exportAll(T), doc = await B.read(out.blob);
  assert.equal(doc.format, 6);
  assert.deepEqual([out.counts.projects, out.counts.sections, out.counts.tasks], [4, 4, 10]);
  const raw = JSON.parse(await (await (await B.unpack(out.blob)).get('raptor.json')()).text());
  assert.ok(raw.projects.every((p) => !('board' in p)) && raw.tasks.every((t) => !('col' in t)));
  // Il server dice che l'avviso è già dato, non quando.
  const skip = { projects: ['created_at'], tasks: ['assignees', 'reminded_at'] };
  for (const S of [device(), device(account('carla'))]) {
    assert.deepEqual((await B.restore(S, doc)).failed, []);
    assert.deepEqual(shape(S, skip), shape(T, skip));
    nothing((await B.check(S, doc)).preview(true));
  }
});

test('da un server non ancora aggiornato si esporta già nel formato 6; ripristinarci sopra no', async () => {
  const v1 = JSON.parse(fixture('telefono.json')), S = device();
  const old = { ...S, snapshot: () => ({ ...S.snapshot(), since: 1, projects: v1.projects, tasks: v1.tasks, sections: {}, events: v1.events, alarms: v1.alarms }), manualSupported: () => false };
  const doc = await B.read((await B.exportAll(old)).blob), direct = await B.read(copy('telefono.zip'));
  assert.equal(doc.format, 6);
  assert.deepEqual(doc.sections, direct.sections);
  assert.deepEqual(doc.tasks, direct.tasks);
  const C = device(account('server-vecchio'));
  const before = { ...C, api: async (p, o) => { const r = await C.api(p, o); if (p === '/api/backup/check') delete r.format; return r; } };
  await assert.rejects(B.restore(before, doc), /versione precedente/);
  assert.equal(rows(C, 'tasks').length, 0);
});

test('copia dal server con le colonne, ripristinata dopo il suo aggiornamento: le sezioni non raddoppiano', async (t) => {
  const S = device(await migrated(t)), v1 = await B.read(copy('server.zip'));
  await S.syncAll();
  // Lo stesso account visto prima dell'aggiornamento: colonne al posto delle sezioni.
  const raw = JSON.parse(await (await (await B.unpack(copy('server.zip'))).get('raptor.json')()).text()), byId = (list) => Object.fromEntries(list.map((x) => [x.id, { ...x, deleted: 0 }]));
  const old = { ...device(), manualSupported: () => false, hasServer: () => false, snapshot: () => ({ ...device().snapshot(), since: 1, projects: byId(raw.projects), tasks: byId(raw.tasks), sections: {}, events: byId(raw.events), alarms: byId(raw.alarms) }) };
  const doc = await B.read((await B.exportAll(old)).blob);
  assert.deepEqual([doc.format, doc.sections.map((x) => x.id)], [6, v1.sections.map((x) => x.id)]);
  for (const overwrite of [false, true]) {
    assert.deepEqual((await B.restore(S, doc, { overwrite })).failed, []);
    assert.equal(rows(S, 'sections').length, 4);
    assert.equal(S.section(byTitle(S, 'Tinteggiare').section_id).name, 'Verifica');
  }
  // Sezioni eliminate sul telefono dopo la conversione: la copia non le fa tornare.
  const T = device(null, fixture('telefono.json').toString());
  for (const x of rows(T, 'sections')) T.deleteSection(x.id);
  assert.equal((await B.read((await B.exportAll({ ...T, manualSupported: () => false })).blob)).sections.length, 0);
});

test('un\'app che non conosce le sezioni non copia e non ripristina a metà: il server lo dice', async () => {
  const C = device(account('app-vecchia'));
  for (const call of [() => C.api('/api/backup'), () => C.api('/api/backup/check', { body: { projects: [], tasks: [] } })]) {
    await assert.rejects(call(), (e) => e.status === 409 && /aggiorna/.test(e.message));
  }
});

test('formato 2: quattro livelli di sottotask, ordine a mano, In arrivo, sezioni archiviate e compresse fanno il giro', async () => {
  const S = device(), box = S.inbox().id;
  const p = S.saveProject({ name: 'Orto' });
  const semina = S.saveSection({ project_id: p.id, name: 'Semina' }), vecchia = S.saveSection({ project_id: p.id, name: 'Vecchia' });
  const mia = S.saveSection({ project_id: box, name: 'Da smistare' });
  S.saveTask({ title: 'Sciolto', section_id: mia.id });
  const chiuso = S.saveTask({ title: 'Nella vecchia', project_id: p.id, section_id: vecchia.id });
  S.archiveSection(vecchia.id);
  let up = S.saveTask({ title: 'L1', project_id: p.id, section_id: semina.id });
  const l1 = up;
  for (const title of ['L2', 'L3', 'L4', 'L5']) up = S.saveTask({ title, parent_id: up.id });
  const day = M.today(), due = ['A', 'B', 'C'].map((title) => S.saveTask({ title, project_id: p.id, due_date: day }));
  for (const key of ['today', 'project:' + p.id]) S.setSort(key, 'manual');
  S.reorder('today', due.map((t) => t.id), due[2].id, 0);
  S.setCollapsed(l1.id, true);
  S.setSectionCollapsed(semina.id, true);
  const order = (X) => Object.entries(X.snapshot().taskOrder).map(([k, v]) => [X.task(k.slice(6)).title, v.position, v.day ?? null]).sort();
  assert.ok(order(S).length, 'l\'ordine di Oggi è stato scritto');

  const doc = await B.read((await B.exportAll(S)).blob);
  assert.deepEqual([doc.collapsed.length, doc.section_collapsed.length, doc.view_sort.length], [1, 1, 2]);
  const uid = account('orto'), opts = { projects: ['created_at'], tasks: ['assignees'] };
  for (const T of [device(), device(uid)]) {
    const r = await B.restore(T, doc);
    assert.deepEqual(r.failed, []);
    assert.ok(r.personal);
    const X = T.hasServer() ? device(uid) : T; // col server si guarda da un altro dispositivo
    if (T.hasServer()) await X.syncAll();
    assert.deepEqual(shape(X, opts), shape(S, opts));
    assert.deepEqual(order(X), order(S));
    const L1 = byTitle(X, 'L1'), P = rows(X, 'projects').find((x) => x.name === 'Orto');
    assert.equal(X.isCollapsed(L1.id), true);
    assert.equal(X.sectionCollapsed(L1.section_id), true);
    assert.deepEqual([X.sortMode('today'), X.sortMode('project:' + P.id)], ['manual', 'manual']);
    assert.equal(X.ancestors(byTitle(X, 'L5').id).length, 4);
    const gone = byTitle(X, 'Nella vecchia');
    assert.deepEqual([gone.status, X.snapshot().sections[gone.section_id].archived], [S.task(chiuso.id).status, 1]);
    assert.equal(X.project(byTitle(X, 'Sciolto').project_id).inbox_project, 1);
    // Di nuovo: niente. Con un ordine mio diverso, la copia vale solo se lo si chiede.
    assert.equal((await B.check(T, doc)).preview(true).personal, null);
    T.setSectionCollapsed(L1.section_id, false);
    const kept = (await B.check(T, doc)).preview(false);
    assert.deepEqual([kept.personal, kept.prefsOverwrite], [null, true]);
    await B.restore(T, doc, { overwrite: true });
    assert.equal(T.sectionCollapsed(L1.section_id), true);
  }
});

test('file ritoccato a mano: giri, livelli in più, sezioni di altri progetti si sistemano in lettura', async () => {
  const S = device(), p = S.saveProject({ name: 'Uno' }), q = S.saveProject({ name: 'Due' });
  const x = S.saveSection({ project_id: q.id, name: 'Di Due' }), t = [1, 2, 3, 4, 5, 6, 7].map((n) => S.saveTask({ title: `T${n}`, project_id: p.id }));
  const zip = await B.unpack((await B.exportAll(S)).blob), files = [];
  for (const [name, get] of zip) {
    let data = await (await get()).text();
    if (name === 'raptor.json') {
      const doc = JSON.parse(data), at = (n) => doc.tasks.find((y) => y.title === 'T' + n);
      for (let n = 2; n <= 6; n++) { at(n).parent_id = t[n - 2].id; at(n).project_id = q.id; } // cinque livelli di sottotask
      at(1).section_id = x.id; // di un altro progetto
      at(7).parent_id = t[6].id; // figlio di sé stesso
      doc.sections.push({ ...doc.sections[0], id: 'orfana-0001', project_id: 'progetto-assente' });
      data = JSON.stringify(doc);
    }
    files.push({ name, data });
  }
  const T = device(), doc = await B.read(await B.pack(files));
  assert.deepEqual((await B.restore(T, doc)).failed, []);
  assert.equal(T.ancestors(byTitle(T, 'T6').id).length, 4);
  assert.ok(rows(T, 'tasks').every((y) => y.project_id === p.id));
  assert.equal(byTitle(T, 'T1').section_id, null);
  assert.equal(byTitle(T, 'T7').parent_id, null);
  assert.deepEqual(rows(T, 'sections').map((y) => y.name), ['Di Due']);
});
