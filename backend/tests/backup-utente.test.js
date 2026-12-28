// Copia dei propri dati: esporta → ripristina, nel browser o nell'app col
// server (server vero, store vero) e nell'app senza server.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-cp-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '100000';
process.env.RAPTOR_VERSIONE = 'v0.9.0';

const { app } = require('../server');
const db = require('../db');
const B = require('../public/js/backup.js');
const Zip = require('../zip.js');
const M = require('../public/js/model.js');
const Templates = require('../public/js/templates.js');
const Plan = require('../public/js/plan.js');
const Activity = require('../public/js/activity.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

// Lo store come gira nell'app Android, collegato al server di prova o no.
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
// mem: la memoria di un altro dispositivo, per riaprire l'app com'era.
function device(userId = null, quota = Infinity, later = () => 0, mem = new Map()) {
  if (userId) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') }));
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorTemplates: Templates, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = {
    getItem: (k) => mem.get(k) ?? null,
    setItem(k, v) {
      const value = String(v);
      if (typeof quota === 'function' ? quota(k, value) : value.length > quota) throw new Error('QuotaExceeded');
      mem.set(k, value);
    },
    removeItem: (k) => mem.delete(k),
  };
  // setTimeout solo per i tempi massimi delle richieste: il sync lo decide il test.
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: later, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  // Senza server è l'avvio a creare In arrivo; col server lo manda il sync.
  if (!userId) window.RaptorStore.start();
  return Object.assign(window.RaptorStore, { mem, localStorage });
}
// Un ciclo senza fine blocca anche i timer di node:test: queste prove girano
// in un processo a parte, che dopo 10 secondi si chiude.
const apart = (name, fn) => test(name, (t) => {
  if (process.env.RAPTOR_APART) return fn(t);
  const { NODE_TEST_CONTEXT, ...env } = process.env;
  const r = spawnSync(process.execPath, [`--test-name-pattern=^${name}$`, __filename], { env: { ...env, RAPTOR_APART: '1' }, timeout: 10000, encoding: 'utf8' });
  assert.equal(r.error?.code, undefined, 'il processo non finisce: la pagina resterebbe ferma');
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
// Rete sotto controllo, per i dispositivi creati dopo: on(url, richiesta, passa)
// decide la risposta di ogni invio; sent raccoglie gli invii. routes: quali.
function network(t, on = (url, body, pass) => pass(), routes = /\/api\/sync$/) {
  const real = globalThis.fetch, sent = [];
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (url, opts = {}) => {
    if (!routes.test(String(url))) return real(url, opts);
    const body = JSON.parse(opts.body || 'null'); // null: una lettura
    sent.push(body);
    return on(String(url), body, () => real(url, opts));
  };
  return sent;
}
const gate = () => { let open; const wait = new Promise((r) => { open = r; }); return { open, wait }; };
const offline = () => Promise.reject(new TypeError('Rete assente'));
const pause = () => new Promise((r) => setTimeout(r, 5)); // due modifiche in millisecondi diversi
const connect = (S, userId) => S.setServer({ url: base, token: db.createDevice(userId, 'telefono') });
const queued = (S) => B.KINDS.flatMap((k) => Object.keys(S.snapshot().dirty[k]));
// Un task senza progetto sta in In arrivo, che ognuno ha: per queste prove vale «nessun progetto».
const isBox = (pid) => !!db.raw.prepare('SELECT 1 FROM projects WHERE id = ? AND inbox_project = 1').get(pid);
const unboxed = (r) => (r?.project_id && isBox(r.project_id) ? { ...r, project_id: null } : r);
const inDb = (k, id) => unboxed(db.raw.prepare(`SELECT * FROM ${k} WHERE id = ?`).get(id));
const user = (name) => { db.createUser({ username: name, password: 'password-lunga' }); return db.getUserByUsername(name).id; };
const live = (S, k) => Object.values(S.snapshot()[k]).filter((r) => !r.deleted && !r.inbox_project); // In arrivo c'è sempre: non si conta
const everyRow = (S, k) => Object.values(S.snapshot()[k]).filter((r) => !r.deleted);
// Le sezioni si contano solo se ci sono.
const count = (S) => Object.fromEntries(B.KINDS.map((k) => [k, live(S, k).length]).filter(([k, n]) => !['sections', 'filters'].includes(k) || n));
// Gli elementi come stanno nel file, con i titoli al posto degli id.
function shape(S) {
  const d = S.snapshot(), name = (k, x) => (x ? d[k][x]?.title ?? d[k][x]?.name ?? `?${x}` : null);
  const out = {};
  for (const k of B.KINDS) out[k] = live(S, k).map((r) => {
    const o = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(B.SCHEMA[k]).map(([f, clean]) => [f, clean(r[f], r)]))));
    if ('project_id' in o) o.project_id = name('projects', o.project_id);
    if ('parent_id' in o) o.parent_id = name(k, o.parent_id);
    if (o.section_id) o.section_id = name('sections', o.section_id);
    if (o.deps) o.deps = o.deps.map((x) => name('tasks', x));
    delete o.assignees; // gli id delle persone cambiano da un account all'altro
    delete o.reminded_at; // un promemoria già passato torna come già inviato
    return o;
  }).sort((a, b) => ((a.title ?? a.name ?? a.label) < (b.title ?? b.name ?? b.label) ? -1 : 1));
  return out;
}
// I progetti di una copia, senza In arrivo.
const projectsIn = (doc) => doc.projects.filter((p) => !p.inbox_project);
// Il progetto di un task sul dispositivo; In arrivo vale «nessuno».
const placeOf = (r) => (r?.project_id && !isBox(r.project_id) ? r.project_id : null);
// Un po' di tutto, scritto dall'interfaccia come farebbe una persona.
function fill(S) {
  const casa = S.saveProject({ name: 'Casa', color: '#112233', description: 'Lavori', status: 'run', target_date: '2027-01-31' });
  S.saveSection({ project_id: casa.id, name: 'Da fare', position: 1 });
  const verifica = S.saveSection({ project_id: casa.id, name: 'Verifica', position: 2, config: { limit: 3, rules: { status: 'doing', priority: 2 } } });
  const chiusa = S.saveSection({ project_id: casa.id, name: 'Chiusa', position: 3 });
  S.archiveSection(chiusa.id, true);
  const bagno = S.saveProject({ name: 'Bagno', parent_id: casa.id });
  const vecchio = S.saveProject({ name: 'Vecchio' });
  S.archiveProject(vecchio.id, true);
  const a = S.saveTask({ title: 'Tinteggiare', notes: 'però «così»\n€', project_id: casa.id, due_date: '2026-12-20', due_time: '09:00', duration: 45, duration_unit: 'minute', remind: 'notify', priority: 1, labels: ['casa', 'urgente'], section_id: verifica.id, status: 'doing',
    place: { name: 'Ferramenta', lat: 45.1, lng: 9.2, radius: 300, on: 'leave' } });
  const vernice = S.saveTask({ title: 'Comprare la vernice', parent_id: a.id, status: 'done' });
  const bianca = S.saveTask({ title: 'Bianca', parent_id: vernice.id });
  S.saveTask({ title: 'Opaca', parent_id: bianca.id });
  const b = S.saveTask({ title: 'Piastrelle', project_id: bagno.id, deps: [a.id], start_date: '2026-12-21', due_date: '2026-12-24', deadline: '2026-12-31', duration: 2, duration_unit: 'day', repeat: 'every:2:week', time_spent: 1500 });
  S.saveTask({ title: 'Senza progetto', status: 'done' });
  S.saveTask({ title: 'Archiviato', project_id: vecchio.id });
  S.saveEvent({ title: 'Idraulico', project_id: casa.id, location: 'Via Roma', start_date: '2026-12-22', start_time: '10:00', end_time: '11:30', repeat: 'weekly', skip: '2026-12-29', color: '#445566' });
  S.saveAlarm({ label: 'Sveglia', time: '06:45', days: '12345' });
  S.setPrefs((p) => { p.fav.push(casa.id); p.views[casa.id] = 'gantt'; p.closed.push(casa.id); });
  return { casa, bagno, vecchio, a, b };
}
const attach = (userId, taskId, name, data, mime = 'application/octet-stream') => db.addAttachment(userId, taskId, { name, mime, data });
// Riscrive raptor.json dentro una copia già fatta.
async function rewrite(blob, fn) {
  const zip = await B.unpack(blob), files = [];
  for (const [name, get] of zip) {
    let data = await get();
    if (name === 'raptor.json') { const doc = JSON.parse(await data.text()); data = JSON.stringify(fn(doc) || doc); }
    files.push({ name, data });
  }
  return B.pack(files);
}

test('il formato comprende ogni colonna del database: una nuova va aggiunta a SCHEMA', () => {
  const system = new Set(['id', 'user_id', 'rev', 'deleted', 'updated_at', 'created_by', 'assigned_by']);
  // Le colonne di prima delle sezioni: restano nel database, nessuno le usa più.
  // calendar: un evento ripristinato rinasce senza, o ripartirebbero gli inviti (ADR 0020).
  const legacy = { projects: ['board'], tasks: ['col'], events: ['calendar'] };
  for (const k of B.KINDS) {
    const cols = db.raw.prepare(`PRAGMA table_info(${k})`).all().map((c) => c.name).filter((c) => !system.has(c));
    assert.deepEqual(cols.filter((c) => !(c in B.SCHEMA[k]) && !legacy[k]?.includes(c)), [], `mancano in SCHEMA.${k}`);
  }
});

test('zip: si legge con unzip dal server, e si rileggono quelli compressi', async () => {
  const z = await B.pack([{ name: 'a.txt', data: 'ciao però' }, { name: 'sub/vuoto', data: '' }]);
  const back = await B.unpack(z);
  assert.equal(await (await back.get('a.txt')()).text(), 'ciao però');
  assert.equal((await back.get('sub/vuoto')()).size, 0);
  const other = await B.unpack(new Blob([await Zip.build([{ name: 'x.json', data: 'z'.repeat(5000) }])]));
  assert.equal((await (await other.get('x.json')()).text()).length, 5000);
});

test('col server: esporta, ripristina su un account vuoto, stessi dati; ripetere non raddoppia', async () => {
  const anna = user('anna'), bea = user('bea');
  const A = device(anna), x = fill(A);
  await A.syncAll();
  const bytes = Buffer.from(Array.from({ length: 70000 }, (_, i) => (i * 7) & 255));
  attach(anna, x.a.id, 'foto: "muro"/1.png', bytes, 'image/png');
  attach(anna, x.b.id, 'vuoto.txt', Buffer.alloc(0), 'text/plain');
  const mine = db.addComment(anna, x.a.id, 'Colore scelto: bianco');
  db.saveTemplate(anna, { name: 'Trasloco', tasks: [{ title: 'Scatole' }] }, false);

  const out = await B.exportAll(A, { local: { searches: ['#casa oggi'], places: [{ name: 'Casa', lat: 45, lng: 9, radius: 200 }] }, now: new Date(2026, 11, 19, 14, 5) });
  assert.equal(out.name, 'raptor-2026-12-19-1405.zip');
  assert.deepEqual(out.counts, { projects: 3, sections: 3, tasks: 7, events: 1, alarms: 1, filters: 0, comments: 1, attachments: 2, templates: 1 });
  const doc = await B.read(out.blob);
  assert.equal('searches' in doc, false);
  assert.equal(doc.places[0].name, 'Casa');

  // Sullo stesso account non cambia niente.
  const same = (await B.check(A, doc)).preview(false);
  assert.deepEqual(B.KINDS.map((k) => [same.stats[k].add, same.stats[k].change]), B.KINDS.map(() => [0, 0]), JSON.stringify(same.stats));
  assert.equal(same.comments.length + same.attachments.length + same.templates.length, 0);

  // Account vuoto sullo stesso server: gli id sono di Anna, se ne fanno altri.
  const Z = device(bea);
  const r = await B.restore(Z, doc);
  assert.deepEqual([r.comments, r.attachments, r.failed], [1, 2, []]);
  assert.deepEqual(shape(Z), shape(A));
  // Dal server, non solo dallo store: un altro dispositivo vede le stesse cose.
  const Z2 = device(bea);
  await Z2.syncAll();
  assert.deepEqual(shape(Z2), shape(A));
  const t = live(Z2, 'tasks').find((y) => y.title === 'Tinteggiare'), casa = live(Z2, 'projects').find((p) => p.name === 'Casa');
  assert.notEqual(t.id, x.a.id);
  assert.deepEqual([...Z2.prefs().fav], [casa.id]);
  assert.equal(Z2.prefs().views[casa.id], 'gantt');
  const [file] = db.listAttachments(t.id), [com] = db.listComments(t.id);
  assert.ok(fs.readFileSync(db.attachPath(file.id)).equals(bytes));
  assert.equal(file.mime, 'image/png');
  assert.deepEqual([com.body, com.author, com.user_id, com.created_at], ['Colore scelto: bianco', 'anna (dal backup)', null, mine.created_at]);
  assert.equal(db.listTemplates(bea).filter((y) => y.mine).length, 1);

  // Di nuovo: niente doppioni, niente da fare. Anna non ha perso nulla.
  const before2 = count(Z);
  const again = await B.restore(Z, doc, { overwrite: true });
  assert.deepEqual(count(Z), before2);
  assert.deepEqual(B.KINDS.map((k) => [again.stats[k].add, again.stats[k].change]), B.KINDS.map(() => [0, 0]), JSON.stringify(again.stats));
  assert.equal(db.listComments(t.id).length, 1);
  assert.equal(db.listAttachments(t.id).length, 1);
  assert.equal(db.listTemplates(bea).filter((y) => y.mine).length, 1);
  assert.equal(db.getTask(anna, x.a.id).title, 'Tinteggiare');
});

test('elementi cambiati o eliminati dopo la copia: si aggiungono, si cambiano solo su richiesta, nulla si elimina', async () => {
  const carla = user('carla'), S = device(carla), x = fill(S);
  await S.syncAll();
  const com = db.addComment(carla, x.b.id, 'Da ripescare');
  const doc = await B.read((await B.exportAll(S)).blob);
  S.saveTask({ id: x.a.id, title: 'Cambiato dopo' });
  S.deleteTask(x.b.id);
  const nuovo = S.saveTask({ title: 'Nato dopo' });
  await S.syncAll();
  db.deleteComment(com.id);

  const { preview } = await B.check(S, doc);
  assert.deepEqual(preview(false).stats.tasks, { add: 1, change: 1, same: 5, locked: 0 });
  assert.equal(preview(false).rows.tasks.length, 1);
  assert.equal(S.task(x.a.id).title, 'Cambiato dopo'); // l'anteprima non scrive

  await B.restore(S, doc);
  assert.equal(S.task(x.a.id).title, 'Cambiato dopo');
  assert.equal(S.task(x.b.id).deleted, 0);
  assert.deepEqual([...S.task(x.b.id).deps], [x.a.id]);
  const back = db.listComments(x.b.id)[0];
  assert.deepEqual([back.id, back.author, back.user_id], [com.id, 'carla (dal backup)', carla]);

  await B.restore(S, doc, { overwrite: true });
  const other = device(carla);
  await other.syncAll();
  assert.equal(other.task(x.a.id).title, 'Tinteggiare');
  assert.equal(other.task(nuovo.id).deleted, 0);
});

test('progetti condivisi: in sola lettura non si toccano; se non ci sono più diventano miei', async () => {
  const dario = user('dario'), elsa = user('elsa');
  const D = device(dario), E = device(elsa);
  const p = D.saveProject({ name: 'Comune' });
  const t = D.saveTask({ title: 'Di Dario', project_id: p.id, assignees: [elsa] });
  await D.syncAll();
  db.shareProject(dario, p.id, elsa, 'write');
  D.saveTask({ id: t.id, assignees: [elsa] });
  await D.syncAll();
  const doc = await B.read((await B.exportAll(E)).blob);
  assert.deepEqual([doc.projects.filter((x) => !x.inbox_project).length, doc.tasks.length], [1, 1]);

  db.shareProject(dario, p.id, elsa, 'read');
  D.saveTask({ id: t.id, title: 'Rinominato' });
  await D.syncAll();
  const ro = (await B.check(E, doc)).preview(true);
  assert.deepEqual([ro.stats.projects.locked, ro.stats.tasks.locked, ro.rows.tasks.length], [0, 1, 0]);
  await B.restore(E, doc, { overwrite: true });
  assert.equal(db.getTask(dario, t.id).title, 'Rinominato');

  db.unshareProject(p.id, elsa);
  await B.restore(E, doc);
  const mine = live(E, 'tasks')[0];
  assert.notEqual(mine.id, t.id);
  assert.equal(mine.title, 'Di Dario');
  assert.deepEqual([...mine.assignees], [elsa]);
  assert.equal(E.project(mine.project_id).role, 'owner');
  assert.equal(db.getTask(dario, t.id).title, 'Rinominato');
  // Dario elimina l'originale: la copia di Elsa resta quella, non se ne crea un'altra.
  db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  db.raw.prepare('DELETE FROM projects WHERE id = ?').run(p.id);
  await B.restore(E, doc);
  assert.equal(live(E, 'tasks').length, 1);
});

test('nel file niente segreti, propri o degli altri', async () => {
  const gino = user('gino'), S = device(gino), x = fill(S);
  await S.syncAll();
  const key = db.createApiKey(gino, { name: 'script' });
  const ics = db.createCalendarToken(gino);
  const link = db.createLink(gino, x.casa.id, { password: 'parola-del-link' });
  const hook = db.createWebhook(gino, x.casa.id, { url: 'https://esempio.it/gancio', events: ['task.done'] });
  db.setSetting('segreto-di-prova', 'valore-segreto');
  const blob = (await B.exportAll(S)).blob, txt = Buffer.from(await blob.arrayBuffer()).toString('utf8');
  const rows = db.raw.prepare("SELECT password_hash AS v FROM users UNION SELECT token_hash FROM devices UNION SELECT token_hash FROM api_keys UNION SELECT secret FROM webhooks UNION SELECT token_hash FROM link_shares UNION SELECT password_hash FROM link_shares").all().map((r) => r.v);
  const secrets = [key, ics, link.token, hook.secret, 'esempio.it/gancio', 'parola-del-link', 'valore-segreto', ...rows].filter((v) => typeof v === 'string');
  assert.ok(secrets.length >= 9);
  for (const s of secrets) assert.ok(!txt.includes(s), `nel file c'è «${s}»`);
  assert.ok(!txt.includes('password'));
  // Altri utenti non collegati a Gino non compaiono.
  assert.ok(!txt.includes('anna'));
});

test('file rovinato, di altro tipo o più nuovo: rifiutato senza toccare nulla', async () => {
  const ivo = user('ivo'), S = device(ivo), x = fill(S);
  await S.syncAll();
  attach(ivo, x.a.id, 'a.bin', Buffer.alloc(5000, 7));
  const { blob } = await B.exportAll(S);
  const buf = Buffer.from(await blob.arrayBuffer());
  const flip = (at) => { const b = Buffer.from(buf); b[at] ^= 1; return new Blob([b]); };
  for (const [what, bad, msg] of [
    ['tronco', new Blob([buf.subarray(0, buf.length - 30)]), /rovinato/],
    ['json cambiato', flip(buf.indexOf('Tinteggiare')), /rovinato/],
    ['allegato cambiato', flip(buf.indexOf(Buffer.alloc(100, 7)) + 2000), /rovinato/],
    ['vuoto', new Blob([]), /non è una copia/],
    ['testo', new Blob(['ciao a tutti, non sono uno zip']), /non è una copia/],
    ['altro zip', await B.pack([{ name: 'a.txt', data: 'x' }]), /non è una copia/],
    ['più nuovo', await rewrite(blob, (d) => { d.format = B.FORMAT + 1; }), /più nuovo/],
    ['senza task', await rewrite(blob, (d) => { delete d.tasks; }), /rovinato/],
    ['id strano', await rewrite(blob, (d) => { d.tasks[0].id = '__proto__'; }), /rovinato/],
    ['registro cambiato', flip(buf.indexOf('"log"') + 1), /rovinato/],
    ['allegato mancante', await rewrite(blob, (d) => { d.attachments[0].id = 'altro-id-0001'; }), /rovinato/],
    ['allegato senza task', await rewrite(blob, (d) => { d.attachments[0].task_id = 'task-assente-0001'; }), /rovinato/],
  ]) await assert.rejects(B.read(bad), msg, what);
  // Valori non validi in un file ritoccato a mano: puliti, non portati nell'app.
  const odd = await B.read(await rewrite(blob, (d) => { d.projects[0].color = 'red;background:url(x)'; d.tasks[0].due_date = '"><script>'; }));
  assert.equal(odd.projects[0].color, '#2f6f9f');
  assert.equal(odd.tasks[0].due_date, null);
});

test('app senza server: esporta, ripristina su un telefono vuoto, poi sul server', async () => {
  const S = device();
  fill(S);
  const doc = await B.read((await B.exportAll(S)).blob);
  const T = device();
  const r = await B.restore(T, doc);
  assert.equal(r.stats.tasks.add, 7);
  assert.deepEqual(shape(T), shape(S));
  assert.deepEqual([...T.prefs().fav], [...S.prefs().fav]);
  const again = await B.restore(T, doc, { overwrite: true });
  assert.deepEqual([again.stats.tasks.add, again.stats.tasks.change], [0, 0]);
  assert.equal(count(T).tasks, 7);
  const U = device(user('lia'));
  await B.restore(U, doc);
  const back = (await B.check(U, doc)).preview(true);
  assert.deepEqual(B.KINDS.map((k) => [back.stats[k].add, back.stats[k].change]), B.KINDS.map(() => [0, 0]), JSON.stringify(back.stats));
  assert.deepEqual(shape(U), shape(S));
});

// I limiti ai testi sono del server: un telefono senza server può averne di più lunghi.
const LONG = { title: 'T'.repeat(700), notes: 'n'.repeat(25000) };
const texts = (r) => [r.title.length, r.notes.length];

test('senza server i testi lunghi restano interi: nel file, su un altro telefono e su quello di partenza', async () => {
  const S = device(), t = S.saveTask(LONG), e = S.saveEvent({ ...LONG, start_date: '2026-12-22', location: 'v'.repeat(400) });
  const p = S.saveProject({ name: 'p'.repeat(200), description: 'd'.repeat(5000) });
  const out = await B.exportAll(S), raw = JSON.parse(await (await (await B.unpack(out.blob)).get('raptor.json')()).text());
  assert.equal(out.complete, true);
  assert.deepEqual([texts(raw.tasks[0]), texts(raw.events[0]), raw.events[0].location.length, projectsIn(raw)[0].name.length, projectsIn(raw)[0].description.length], [[700, 25000], [700, 25000], 400, 200, 5000]);
  const doc = await B.read(out.blob), T = device();
  await B.restore(T, doc);
  for (const X of [T, S]) {
    const { stats } = (await B.check(X, doc)).preview(true);
    assert.deepEqual(['projects', 'tasks', 'events'].map((k) => stats[k]), Array(3).fill({ add: 0, change: 0, same: 1, locked: 0 }));
    await B.restore(X, doc, { overwrite: true });
    assert.deepEqual([texts(X.task(t.id)), texts(X.snapshot().events[e.id]), X.project(p.id).description.length], [[700, 25000], [700, 25000], 5000]);
  }
});

test('una copia con testi lunghi su un server: l\'anteprima mostra quello che il server terrà, e ripetere non trova differenze', async () => {
  const A = device(), t = A.saveTask(LONG), doc = await copied(A), uid = newcomer('testi-lunghi'), S = device(uid);
  const first = (await B.check(S, doc)).preview(false);
  assert.deepEqual([first.stats.tasks.add, texts(first.rows.tasks[0])], [1, [500, 20000]]);
  await B.restore(S, doc);
  const { stats } = (await B.check(S, doc)).preview(true);
  assert.deepEqual(stats.tasks, { add: 0, change: 0, same: 1, locked: 0 });
  for (const X of [S, await fresh(uid)]) assert.deepEqual(texts(X.task(t.id)), [500, 20000]);
});

test('copia fatta col server, ripristinata nell\'app senza: dice cosa resta fuori', async () => {
  const mara = user('mara'), S = device(mara), x = fill(S);
  await S.syncAll();
  db.addComment(mara, x.a.id, 'Nota');
  attach(mara, x.a.id, 'a.txt', Buffer.from('ciao'));
  const doc = await B.read((await B.exportAll(S)).blob);
  const T = device();
  assert.equal((await B.check(T, doc)).preview(false).left, 2);
  await B.restore(T, doc);
  assert.equal(count(T).tasks, 7);
});

test('server senza /api/backup: esporta solo quello che c\'è, se lo si chiede, e il file lo dice', async () => {
  const S = device(user('nino'));
  fill(S);
  await S.syncAll();
  const old = { ...S, api: async (p, o) => { if (p.startsWith('/api/backup')) throw Object.assign(new Error('Non trovato'), { status: 404 }); return S.api(p, o); } };
  await assert.rejects(B.exportAll(old), (e) => e.status === 404);
  const doc = await B.read((await B.exportAll(old, { extras: false })).blob);
  assert.equal(doc.complete, false);
  assert.equal(doc.tasks.length, 7);
  assert.equal((await B.check(device(), doc)).preview(false).stats.tasks.add, 7);
  await assert.rejects(B.restore(old, doc), /versione precedente/);
});

test('una modifica concorrente durante il download non separa il task dai suoi allegati e commenti', async () => {
  const uid = user('export-concorrente'), A = device(uid), Bk = device(uid), dest = device(user('export-copia'));
  const task = A.saveTask({ title: 'Task da esportare' });
  await A.syncAll();
  await Bk.syncAll();
  const bytes = Buffer.from([0, 23, 255]);
  const attachment = attach(uid, task.id, 'documento.txt', bytes);
  db.addComment(uid, task.id, 'Commento della copia');
  let downloaded = false;
  const changing = { ...A, async fetchRaw(route, opts) {
    const res = await A.fetchRaw(route, opts);
    if (!downloaded && route === '/api/attachments/' + attachment.id) {
      downloaded = true;
      Bk.deleteTask(task.id);
      await Bk.syncAll();
      await A.syncAll();
    }
    return res;
  } };
  const doc = await B.read((await B.exportAll(changing)).blob);
  assert.equal(downloaded, true);
  assert.equal(doc.complete, true);
  assert.deepEqual(doc.tasks.map((t) => t.id), [task.id]);
  assert.deepEqual(doc.comments.map((x) => x.task_id), [task.id]);
  assert.deepEqual(doc.attachments.map((x) => x.task_id), [task.id]);
  assert.deepEqual(Buffer.from(await (await doc.attachments[0].file()).arrayBuffer()), bytes);
  const result = await B.restore(dest, doc);
  assert.deepEqual([result.comments, result.attachments, result.failed], [1, 1, []]);
});

test('una modifica tra sync e lettura dei metadati ripete la lettura del backup', async () => {
  const uid = user('export-revisione'), A = device(uid), Bk = device(uid);
  const task = A.saveTask({ title: 'Prima' });
  await A.syncAll();
  await Bk.syncAll();
  let reads = 0;
  const changing = { ...A, async api(route, opts) {
    if (/^\/api\/backup(\?|$)/.test(route) && ++reads === 1) {
      Bk.saveTask({ id: task.id, title: 'Dopo' });
      await Bk.syncAll();
      db.addComment(uid, task.id, 'Commento della seconda revisione');
    }
    return A.api(route, opts);
  } };
  const doc = await B.read((await B.exportAll(changing)).blob);
  assert.equal(reads, 2);
  assert.equal(doc.complete, true);
  assert.equal(doc.tasks[0].title, 'Dopo');
  assert.equal(doc.comments[0].body, 'Commento della seconda revisione');
});

for (const timing of ['dopo l’anteprima', 'durante la scrittura']) {
  test(`permessi revocati ${timing}: il ripristino segnala le righe e i file rimasti fuori`, async () => {
    const owner = user('revoca-origine-' + timing.slice(-9)), collaborator = user('revoca-destino-' + timing.slice(-9));
    const A = device(owner), Bk = device(collaborator);
    const project = A.saveProject({ name: 'Condiviso' });
    const task = A.saveTask({ title: 'Nella copia', project_id: project.id });
    await A.syncAll();
    db.shareProject(owner, project.id, collaborator, 'admin');
    const comment = db.addComment(owner, task.id, 'Commento da ripristinare');
    const file = attach(owner, task.id, 'da-ripristinare.txt', Buffer.from('file di prova'));
    // Il task personale eliminato andrebbe recuperato nello stesso progetto condiviso.
    await Bk.syncAll();
    const deleted = Bk.saveTask({ title: 'Da recuperare', project_id: project.id });
    const event = Bk.saveEvent({ title: 'Evento da recuperare', start_date: '2027-01-03', project_id: project.id });
    await Bk.syncAll();
    const doc = await B.read((await B.exportAll(Bk)).blob);
    A.saveProject({ id: project.id, name: 'Nome successivo' });
    A.saveTask({ id: task.id, title: 'Titolo successivo' });
    Bk.deleteTask(deleted.id);
    Bk.deleteEvent(event.id);
    await Bk.syncAll();
    await A.syncAll();
    db.deleteComment(comment.id);
    db.deleteAttachment(file.id);
    const { here, preview } = await B.check(Bk, doc);
    assert.equal(preview(true).stats.projects.change, 1);
    assert.equal(preview(true).stats.tasks.change, 1);
    assert.equal(preview(true).stats.tasks.add, 1);
    assert.equal(preview(true).stats.events.add, 1);
    assert.equal(preview(true).comments.length, 1);
    assert.equal(preview(true).attachments.length, 1);
    const revoke = () => db.shareProject(owner, project.id, collaborator, 'read');
    if (timing === 'dopo l’anteprima') revoke();
    const result = await B.restore(Bk, doc, { overwrite: true, previewIds: here.ids, onStep: (step) => {
      if (timing === 'durante la scrittura' && step.startsWith('Ripristino progetti')) revoke();
    } });
    assert.equal(result.comments + result.attachments, 0);
    assert.equal(result.stats.tasks.add + result.stats.tasks.change + result.stats.projects.change + result.stats.events.add, 0);
    assert.match(result.failed.join(' / '), /progetti.*task.*eventi/i);
    assert.match(result.failed.join(' / '), /commenti/i);
    assert.match(result.failed.join(' / '), /allegati|da-ripristinare.txt/i);
    assert.equal(db.getTask(owner, task.id).title, 'Titolo successivo');
    assert.equal(db.getTask(collaborator, deleted.id), null);
    assert.equal(db.raw.prepare('SELECT deleted FROM events WHERE id = ?').get(event.id).deleted, 1);
    assert.equal(db.raw.prepare('SELECT name FROM projects WHERE id = ?').get(project.id).name, 'Nome successivo');
    assert.deepEqual(db.listComments(task.id), []);
    assert.deepEqual(db.listAttachments(task.id), []);
  });
}

test('padre spostato dopo la copia: il sottotask che torna resta sotto di lui, nel progetto nuovo', async () => {
  const S = device();
  const nonno = S.saveTask({ title: 'Nonno' }), padre = S.saveTask({ title: 'Padre' }), figlio = S.saveTask({ title: 'Figlio', parent_id: padre.id });
  const doc = await B.read((await B.exportAll(S)).blob);
  const casa = S.saveProject({ name: 'Casa' });
  S.deleteTask(figlio.id);
  S.saveTask({ id: nonno.id, project_id: casa.id });
  S.saveTask({ id: padre.id, parent_id: nonno.id });
  await B.restore(S, doc);
  assert.equal(S.task(figlio.id).parent_id, padre.id);
  assert.equal(S.task(figlio.id).project_id, casa.id);
});

test('cestino: un progetto che torna dal cestino della copia non si svuota subito', async () => {
  const uno = user('olga'), S = device(uno);
  const p = S.saveProject({ name: 'Buttato', trashed_at: Date.now() - 29 * 86400000 });
  S.saveTask({ title: 'Dentro', project_id: p.id });
  const doc = await B.read((await B.exportAll(S)).blob);
  doc.projects.find((x) => x.id === p.id).trashed_at -= 60 * 86400000;
  const due = user('pia'), T = device(due);
  await B.restore(T, doc);
  db.purgeTrash();
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM tasks WHERE user_id = ? AND deleted = 0').get(due).n, 1);
});

test('tanti task: il sync li manda a pezzi e non ne perde', async () => {
  const S = device();
  const p = S.saveProject({ name: 'Grande' });
  await S.putRows({ tasks: Array.from({ length: 21000 }, (_, i) => ({ id: `grande-task-${i}`, title: `Task ${i}`, project_id: p.id, created_at: 1, deleted: 0 })) });
  const doc = await B.read((await B.exportAll(S)).blob);
  const rosa = user('rosa'), T = device(rosa);
  await B.restore(T, doc);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM tasks WHERE user_id = ? AND project_id IS NOT NULL').get(rosa).n, 21000);
});

test('endpoint: permessi su commenti e allegati; niente commenti a nome di altri', async () => {
  const sara = user('sara'), teo = user('teo'), S = device(sara);
  const t = S.saveTask({ title: 'Privato' });
  await S.syncAll();
  const T = device(teo);
  const r = await T.api('/api/backup/comments', { body: { comments: [{ id: 'commento-0001', task_id: t.id, author: 'sara', body: 'intruso', mine: false }] } });
  assert.deepEqual(r, { added: 0, skipped: 1 });
  await assert.rejects(T.fetchRaw(`/api/backup/attachments/allegato-0001?task=${t.id}&name=x`, { method: 'POST', body: 'x' }), (e) => e.status === 404);
  assert.equal((await T.api(`/api/backup?format=${B.FORMAT}`)).comments.length, 0);
  await S.api('/api/backup/comments', { body: { comments: [{ id: 'commento-0002', task_id: t.id, author: 'teo', body: 'finto', mine: false }] } });
  assert.deepEqual(db.listComments(t.id).map((c) => [c.author, c.user_id]), [['teo (dal backup)', null]]);
  await assert.rejects(T.fetchRaw(`/api/backup/attachments/..%2F..%2Fraptor.db?task=${t.id}&name=x`, { method: 'POST', body: 'x' }), (e) => e.status === 404);
});

// Dalla revisione: casi trovati dopo la prima stesura.
for (const [come, sparisce] of [
  ['eliminato', (D, pid) => D.deleteProject(pid)],
  ['svuotato dal cestino', (D, pid) => { D.saveProject({ id: pid, trashed_at: Date.now() - 31 * 86400000 }); }],
]) test(`progetto condiviso ${come} dal proprietario: torna come mio, una volta sola`, async () => {
  const tag = come.slice(0, 5), dario = user('dario-' + tag), elsa = user('elsa-' + tag);
  const D = device(dario), E = device(elsa);
  const p = D.saveProject({ name: 'Comune' }), t = D.saveTask({ title: 'Di Dario', project_id: p.id });
  await D.syncAll();
  db.shareProject(dario, p.id, elsa, 'write');
  await E.syncAll();
  E.saveTask({ title: 'Di Elsa', project_id: p.id });
  E.saveEvent({ title: 'Riunione', project_id: p.id, start_date: '2026-12-20' });
  await E.syncAll();
  db.addComment(dario, t.id, 'Nota');
  const doc = await B.read((await B.exportAll(E)).blob);
  await D.syncAll();
  sparisce(D, p.id);
  await D.syncAll();
  db.purgeTrash();
  for (let giro = 1; giro <= 3; giro++) {
    // Anche il task di Elsa è sparito col progetto: torna dalla copia.
    const r = await B.restore(E, doc, { overwrite: true });
    assert.deepEqual(r.failed, [], `giro ${giro}`);
    const X = device(elsa);
    await X.syncAll();
    const casa = live(X, 'projects');
    assert.deepEqual(casa.map((x) => [x.name, x.role]), [['Comune', 'owner']], `giro ${giro}`);
    assert.deepEqual(live(X, 'tasks').map((x) => [x.title, x.project_id]).sort(), [['Di Dario', casa[0].id], ['Di Elsa', casa[0].id]], `giro ${giro}`);
    assert.equal(live(X, 'events').length, 1);
    assert.equal(db.listComments(live(X, 'tasks').find((x) => x.title === 'Di Dario').id).length, 1);
  }
});

test('app senza server con poco spazio: errore, e resta tutto come prima', async () => {
  const S = device();
  for (let i = 0; i < 300; i++) S.saveTask({ title: `Task ${i}`, notes: 'x'.repeat(200) });
  S.saveProject({ name: 'Casa' });
  const doc = await B.read((await B.exportAll(S)).blob);
  const T = device(null, 50000);
  const mio = T.saveTask({ title: 'Mio' });
  await assert.rejects(B.restore(T, doc), /abbastanza spazio/);
  assert.deepEqual([count(T).tasks, count(T).projects], [1, 0]);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(Object.keys(JSON.parse(T.mem.get('raptor.data.v1')).tasks), [mio.id]);
});

// unchanged: chi mostra l'errore non aggiunge «il ripristino non è completo».
test('spazio finito senza server: l\'errore dice che non è cambiato nulla', async () => {
  const A = device();
  A.saveTask({ title: 'Nella copia' });
  const doc = await B.read((await B.exportAll(A)).blob);
  let restoring = false;
  const S = device(null, (k) => restoring && k === 'raptor.data.v1');
  S.saveTask({ title: 'Mio' });
  await new Promise((r) => setImmediate(r));
  restoring = true;
  await assert.rejects(B.restore(S, doc), (e) => { assert.match(e.message, /non è stato cambiato nulla/); assert.equal(e.unchanged, true); return true; });
});

test('spazio finito col server, a righe già arrivate: l\'errore non dice che non è cambiato nulla', async () => {
  const A = device();
  A.saveTask({ title: 'Nella copia' });
  const doc = await B.read((await B.exportAll(A, { local: { places: [{ name: 'Casa', lat: 45.1, lng: 9.2 }] } })).blob);
  const S = device(user('spazio-finito'), (k) => k === 'raptor.places');
  await assert.rejects(B.restore(S, doc, { storage: S.localStorage }), (e) => { assert.match(e.message, /abbastanza spazio/); assert.doesNotMatch(e.message, /non è stato cambiato nulla/); assert.ok(!e.unchanged); return true; });
  assert.deepEqual([count(S).tasks, queued(S)], [1, []]);
});

for (const [what, call] of [['richiesta', (S) => S.api('/api/me')], ['file', (S) => S.fetchRaw('/api/attachments/12345678')], ['sincronizzazione', (S) => S.syncAll()]]) test(`rete caduta, ${what}: il messaggio è in italiano`, async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = () => Promise.reject(new TypeError('Failed to fetch'));
  const S = device(user(`rete-caduta-${what}`));
  await assert.rejects(call(S), (e) => {
    assert.match(e.message, /server/i);
    assert.doesNotMatch(e.message, /fetch|network/i);
    if (what === 'richiesta') assert.equal(e.network, true); // da qui l'avvio riconosce che manca la rete
    return true;
  });
});

test('allegati con nomi lunghi, emoji spezzate o uguali: la copia si rilegge', async () => {
  const ugo = user('ugo'), S = device(ugo), t = S.saveTask({ title: 'File' });
  await S.syncAll();
  const names = ['a'.repeat(119) + '🦖.png', '🦖'.repeat(100), 'mezza \ud83e.txt', '..', 'x', 'x'];
  for (const n of names) attach(ugo, t.id, n, Buffer.from(n));
  const doc = await B.read((await B.exportAll(S)).blob);
  assert.equal(doc.attachments.length, names.length);
});

test('sync a pezzi: una modifica fatta senza rete si unisce a quella di un altro dispositivo', async () => {
  const vera = user('vera'), S = device(vera), T = device(vera);
  const ids = Array.from({ length: 2500 }, (_, i) => S.saveTask({ title: `T${i}` }).id), ultimo = ids[ids.length - 1];
  await S.syncAll();
  await T.syncAll();
  for (const id of ids) S.saveTask({ id, notes: 'n'.repeat(2500) });
  await new Promise((r) => setTimeout(r, 5));
  T.saveTask({ id: ultimo, title: 'Cambiato altrove' });
  await T.syncAll();
  await S.syncAll();
  const t = db.getTask(vera, ultimo);
  assert.deepEqual([t.title, t.notes.length], ['Cambiato altrove', 2500]);
  assert.equal(S.task(ultimo).title, 'Cambiato altrove');
});

test('progetto nel cestino nella copia e oggi in uso: non ci torna', async () => {
  const S = device(), p = S.saveProject({ name: 'Ripreso', trashed_at: Date.now() });
  const doc = await B.read((await B.exportAll(S)).blob);
  S.trashProject(p.id, false);
  await B.restore(S, doc, { overwrite: true });
  assert.equal(S.project(p.id).trashed_at, null);
});

test('ripristinare la gerarchia lascia i progetti attivi fuori dal cestino', async () => {
  const owner = user('ripristino-gerarchia'), S = device(owner);
  const p = S.saveProject({ name: 'Madre' });
  const c = S.saveProject({ name: 'Figlia', parent_id: p.id });
  S.trashProject(p.id, true);
  const doc = await B.read((await B.exportAll(S)).blob);
  S.trashProject(p.id, false);
  const active = S.saveProject({ name: 'Altra madre' });
  S.saveProject({ id: c.id, parent_id: active.id, description: 'Modifica successiva' });
  S.trashProject(p.id, true);
  const task = S.saveTask({ title: 'Task successivo alla copia', project_id: c.id });
  await S.syncAll();
  assert.deepEqual((await B.restore(S, doc, { overwrite: true })).failed, []);
  assert.equal(S.project(c.id).parent_id, active.id);
  assert.equal(S.project(c.id).trashed_at, null);
  assert.equal(S.project(c.id).description, null);
  db.raw.prepare('UPDATE projects SET trashed_at = ? WHERE id = ?').run(Date.now() - 31 * 86400000, p.id);
  db.purgeTrash();
  assert.ok(db.getTask(owner, task.id));
});

test('il ripristino ripara gli allegati mancanti o troncati e conserva i metadati', async () => {
  const A = device(user('allegati-origine')), uid = user('allegati-copia'), Bk = device(uid);
  const task = A.saveTask({ title: 'File' });
  await A.syncAll();
  const original = attach(A.me(), task.id, 'documento.txt', Buffer.from('Contenuto'), 'text/plain');
  const doc = await B.read((await B.exportAll(A)).blob);
  db.deleteAttachment(original.id);
  // L'ID originale è già occupato su un altro task: la copia usa quello derivato.
  const altro = A.saveTask({ title: 'Altro task' });
  await A.syncAll();
  db.addAttachment(A.me(), altro.id, { id: original.id, name: original.name, data: Buffer.from('Altro') });
  assert.equal((await B.restore(Bk, doc)).attachments, 1);
  const copia = live(Bk, 'tasks').find((t) => t.title === 'File');
  const [meta] = db.listAttachments(copia.id);
  const file = db.attachPath(meta.id);
  assert.notEqual(meta.id, original.id);
  for (const damage of [() => fs.unlinkSync(file), () => fs.writeFileSync(file, 'Poco')]) {
    damage();
    const incomplete = await B.exportAll(Bk);
    assert.deepEqual(incomplete.missing, [original.name]);
    assert.equal((await B.read(incomplete.blob)).complete, false);
    await assert.rejects(Bk.fetchRaw(`/api/backup/attachments/${original.id}?task=${copia.id}`, {
      method: 'POST', body: 'Dimensione sbagliata', headers: { 'Content-Type': 'application/octet-stream' },
    }), (e) => e.status === 409);
    const repaired = await B.restore(Bk, doc);
    assert.deepEqual([repaired.attachments, repaired.failed], [1, []]);
    assert.deepEqual(db.listAttachments(copia.id), [meta]);
    assert.equal(fs.readFileSync(file, 'utf8'), 'Contenuto');
  }
  assert.equal((await B.restore(Bk, doc)).attachments, 0);
  assert.equal(fs.readFileSync(db.attachPath(original.id), 'utf8'), 'Altro');
});

test('allegato che non si legge: il file dice quale manca; se non manca nulla non dice niente', async () => {
  const uid = newcomer('allegato-perso'), S = device(uid), t = S.saveTask({ title: 'Con due file' });
  await S.syncAll();
  attach(uid, t.id, 'buono.txt', Buffer.from('Ciao'));
  const whole = JSON.parse(await (await (await B.unpack((await B.exportAll(S)).blob)).get('raptor.json')()).text());
  assert.deepEqual(['missing' in whole, whole.complete], [false, true]);
  const lost = attach(uid, t.id, 'perso <b>.pdf', Buffer.from('Contenuto'));
  fs.unlinkSync(db.attachPath(lost.id));
  const out = await B.exportAll(S), doc = await B.read(out.blob);
  assert.deepEqual(out.missing, [lost.name]);
  assert.deepEqual([doc.complete, doc.missing, doc.attachments.map((a) => a.name)], [false, [{ id: lost.id, task_id: t.id, name: lost.name }], ['buono.txt']]);
  // Chi la ripristina ha il resto.
  const X = device(newcomer('altra'));
  assert.deepEqual([(await B.restore(X, doc)).attachments, live(X, 'tasks').length], [1, 1]);
});

test('elenco degli allegati mancanti assente o rovinato: la copia si legge lo stesso', async () => {
  const S = device();
  S.saveTask({ title: 'Mio' });
  const { blob } = await B.exportAll(S), good = { id: 'allegato-0001', task_id: 'task-0001', name: 'a.txt' };
  for (const [missing, expected] of [
    [undefined, []], [null, []], ['testo', []], [7, []], [{ length: 3 }, []],
    [[null, 1, 'x', [], {}, { ...good, id: '__proto__' }, { ...good, task_id: 5 }, good], [good]],
    [[{ ...good, name: 'n'.repeat(5000), altro: 1 }], [{ ...good, name: 'n'.repeat(200) }]],
    [[{ ...good, name: null }], [{ ...good, name: '' }]],
    [Array(10001).fill(good), Array(10000).fill(good)],
  ]) {
    const doc = await B.read(await rewrite(blob, (d) => { d.missing = missing; }));
    assert.deepEqual([doc.missing, doc.complete, doc.tasks.length], [expected, true, 1]);
  }
});

test('il file dice quale Raptor l\'ha fatto: quella dell\'app, o dal browser quella del server', async () => {
  const S = device(newcomer('versione')), version = '0.9.0';
  const written = async (store, opts) => JSON.parse(await (await (await B.unpack((await B.exportAll(store, opts)).blob)).get('raptor.json')()).text()).version;
  assert.equal(await written(S), version);
  assert.equal(await written(S, { version: '9.9.9' }), '9.9.9');
  // Un server di prima non la dà: resta vuota.
  const old = { ...S, async api(route, opts) { const r = await S.api(route, opts); delete r.version; return r; } };
  assert.equal(await written(old), '');
});

test('il sync divide anche i progetti, prima di task ed eventi che li usano', async () => {
  const uid = user('molti-progetti'), S = device(uid);
  const projects = Array.from({ length: 5001 }, (_, i) => ({ id: `progetto-grande-${i}`, name: `P${i}` }));
  const child = projects[0], parent = projects.at(-1);
  child.parent_id = parent.id;
  const task = { id: 'task-molti-progetti', title: 'Task', project_id: child.id };
  const event = { id: 'evento-molti-progetti', title: 'Evento', start_date: '2026-12-19', project_id: child.id };
  await S.putRows({ projects, tasks: [task], events: [event] });
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM projects WHERE user_id = ? AND inbox_project = 0').get(uid).n, projects.length);
  assert.equal(db.raw.prepare('SELECT parent_id FROM projects WHERE id = ?').get(child.id).parent_id, parent.id);
  assert.equal(db.getTask(uid, task.id).project_id, child.id);
  assert.equal(db.raw.prepare('SELECT project_id FROM events WHERE id = ?').get(event.id).project_id, child.id);
  assert.equal(Object.keys(S.snapshot().dirty.projects).length, 0);
});

test('progetto eliminato con modifiche in coda: i task già spostati altrove restano', async () => {
  const uid = user('spostati'), S = device(uid);
  const p = S.saveProject({ name: 'Da eliminare' }), q = S.saveProject({ name: 'Destinazione' });
  const via = S.saveTask({ title: 'Spostato', project_id: p.id }), dentro = S.saveTask({ title: 'Rimasto', project_id: p.id });
  await S.syncAll();
  const nuovo = S.saveProject({ name: 'Nuovo' });
  S.saveTask({ id: via.id, project_id: q.id });
  S.deleteProject(p.id);
  await S.syncAll();
  assert.equal(db.getTask(uid, via.id)?.project_id, q.id);
  assert.equal(db.getTask(uid, dentro.id), null);
  assert.ok(live(S, 'projects').some((x) => x.id === nuovo.id) && !live(S, 'projects').some((x) => x.id === p.id));
});

test('spostamento rifiutato perché troppo profondo: il dispositivo riceve la madre giusta', async () => {
  const uid = user('troppo-profondo'), S = device(uid);
  const a = [S.saveProject({ name: 'A' })];
  for (let i = 1; i < 4; i++) a.push(S.saveProject({ name: `A${i}`, parent_id: a[i - 1].id }));
  const m = S.saveProject({ name: 'M' }), m2 = S.saveProject({ name: 'M2', parent_id: m.id });
  await S.syncAll();
  S.saveProject({ id: a[3].id, deleted: 1 });
  S.saveProject({ id: a[0].id, parent_id: m2.id });
  await S.syncAll();
  await S.syncAll();
  assert.equal(S.project(a[0].id).parent_id, db.raw.prepare('SELECT parent_id FROM projects WHERE id = ?').get(a[0].id).parent_id);
});

// Con altro in coda i progetti partono da soli, e i task nella richiesta dopo.
test('task ritoccato qui mentre altrove si elimina il suo progetto, con altro in coda: telefono e server d\'accordo', async () => {
  const uid = user('progetto-eliminato-altrove'), S = device(uid), O = device(uid);
  const p = O.saveProject({ name: 'Eliminato altrove' }), t = O.saveTask({ title: 'Dentro', project_id: p.id });
  await O.syncAll();
  await S.syncAll();
  await pause();
  S.saveTask({ id: t.id, title: 'Cambiato' });
  S.saveTask({ id: t.id, title: 'Dentro' });
  S.saveProject({ name: 'Nuovo' });
  await pause();
  O.deleteProject(p.id);
  await O.syncAll();
  await S.syncAll();
  // Il progetto si porta via i suoi task (ADR 0003), anche quello ritoccato prima.
  assert.deepStrictEqual([S.project(p.id), db.getTask(uid, t.id), live(S, 'tasks'), queued(S)], [null, null, [], []]);
});

test('task spostato in un progetto diventato di sola lettura: sul telefono torna dov\'era, e si rimanda una volta sola', async (t) => {
  const anna = user('sola-lettura-anna'), bea = user('sola-lettura-bea'), A = device(anna);
  const p = A.saveProject({ name: 'Di Anna' });
  await A.syncAll();
  db.shareProject(anna, p.id, bea, 'write');
  const sent = network(t), S = device(bea), from = S.saveProject({ name: 'Di Bea' }), x = S.saveTask({ title: 'Mio', project_id: from.id });
  await S.syncAll();
  await pause();
  S.saveTask({ id: x.id, project_id: p.id });
  db.shareProject(anna, p.id, bea, 'read');
  await S.syncAll();
  assert.deepEqual([db.getTask(bea, x.id).project_id, S.task(x.id).project_id], [from.id, from.id]);
  assert.deepEqual([queued(S), S.conflicts()], [[], []]);
  sent.length = 0;
  await S.syncAll();
  await S.syncAll();
  assert.deepEqual(sent.map((b) => b.tasks.length), [0, 0], 'non riparte');
  const rev = inDb('tasks', x.id).rev;
  await S.syncAll();
  assert.equal(inDb('tasks', x.id).rev, rev, 'e il server non la riscrive a ogni giro');
});

test('offline il rollback comprende preferenze, ricerche, luoghi e registro', async () => {
  const source = device();
  const p = source.saveProject({ name: 'Preferito' });
  source.setPrefs((x) => x.fav.push(p.id));
  const local = { searches: ['Nuova ricerca'], places: [{ name: 'Casa', lat: 45, lng: 9 }] };
  const doc = await B.read((await B.exportAll(source, { local })).blob);
  for (const denied of [
    (k, v) => k === 'raptor.data.v1' && JSON.parse(v).prefs.fav.includes(p.id),
    (k) => k === 'raptor.places',
    (k) => k === 'raptor.activity.v1',
  ]) {
    let restoring = false;
    const S = device(null, (k, v) => restoring && denied(k, v));
    S.saveTask({ title: 'Mio' });
    S.localStorage.setItem('raptor.saved', JSON.stringify(['Già salvata']));
    await new Promise((r) => setImmediate(r));
    const before = [...S.mem].sort();
    restoring = true;
    await assert.rejects(B.restore(S, doc, { storage: S.localStorage }), /abbastanza spazio/);
    assert.equal(S.project(p.id), null);
    assert.deepEqual([...S.prefs().fav], []);
    assert.deepEqual([...S.mem].sort(), before);
  }
});

test('le regole delle sezioni rimappano i destinatari o disattivano le assegnazioni senza corrispondenza', () => {
  const S = device(), D = device();
  const project = S.saveProject({ name: 'Bacheca' });
  const row = (id, rules, project_id = project.id) => ({ id, project_id, name: id, position: 1, archived: 0, config: M.cleanSectionConfig({ rules }) });
  const sections = [row('assegna', { assign: { to: [1, 3] } }), row('sconosciuto', { assign: { to: [3] }, priority: 2 }), row('togli', { assign: { to: [] } })];
  const doc = { projects: [project], sections };
  const planned = B.plan(doc, D.snapshot(), { people: { 1: 2, 3: 4 }, me: 2 }).rows.sections;
  assert.deepEqual(planned.map((c) => c.config.rules), [
    { assign: { to: [2], add: false } }, { priority: 2 }, { assign: { to: [], add: false } },
  ]);
  assert.equal(B.plan(doc, D.snapshot()).rows.sections[0].config.rules.assign, undefined);
  // In arrivo è solo mio: nessuna regola di assegnazione.
  const box = everyRow(S, 'projects').find((p) => p.inbox_project);
  const inbox = B.plan({ projects: [box], sections: [row('mie', { assign: { to: [1] } }, box.id)] }, D.snapshot(), { people: { 1: 2 }, me: 2 }).rows;
  assert.equal(inbox.projects.length, 0);
  assert.equal(inbox.sections[0].project_id, everyRow(D, 'projects')[0].id);
  assert.deepEqual(inbox.sections[0].config.rules, {});
});

test('anteprima e ripristino includono anche le sole ricerche, i luoghi e le preferenze', async () => {
  const uid = user('preferenze-dispositivo'), S = device(uid), T = device(uid);
  const p = S.saveProject({ name: 'Progetto' });
  S.setPrefs((x) => { x.fav.push(p.id); x.views[p.id] = 'gantt'; });
  const local = { searches: ['ricerca salvata', 'ricerca salvata'], places: [{ name: 'Casa', lat: 45, lng: 9 }] };
  const doc = await B.read((await B.exportAll(S, { local })).blob);
  S.setPrefs((x) => { x.fav = []; x.views[p.id] = 'list'; });
  await S.syncAll();
  const options = { storage: T.localStorage };
  const { preview } = await B.check(T, doc, options);
  const plan = preview(false);
  assert.ok(B.KINDS.every((k) => plan.stats[k].add === 0 && plan.stats[k].change === 0));
  assert.deepEqual(plan.localCounts, { places: 1 });
  assert.ok(plan.prefs);
  assert.equal(plan.prefs.views[p.id], 'list');
  assert.equal(preview(true).prefs.views[p.id], 'gantt');
  await B.restore(T, doc, options);
  assert.equal(T.mem.has('raptor.saved'), false);
  assert.equal(JSON.parse(T.mem.get('raptor.places'))[0].name, 'Casa');
  assert.deepEqual(db.projectPrefs(uid).fav, [p.id]);
  const again = (await B.check(T, doc, options)).preview(false);
  assert.equal(again.prefs, undefined);
  assert.equal(again.prefsOverwrite, true);
  assert.deepEqual(again.localCounts, { places: 0 });
  await B.restore(T, doc, { ...options, overwrite: true });
  assert.equal(db.projectPrefs(uid).views[p.id], 'gantt');
});

test('la copia offline conserva filtri e nomi dei luoghi lunghi', async () => {
  const S = device(), T = device();
  const name = 'Luogo 🗺️ ' + 'zona storica '.repeat(8) + 'fine';
  const place = { name, lat: 45, lng: 9, radius: 200, on: 'leave' };
  const query = 'parola lunga 🦕 '.repeat(29) + 'ultima';
  const task = S.saveTask({ title: 'Avviso per luogo', place });
  const filter = S.saveFilter({ name: 'Ricerca lunga', query: 'cerca: ' + query, favorite: 1 });
  const copy = await B.exportAll(S, { local: { places: [place] } });
  const data = (await B.unpack(copy.blob)).get('raptor.json');
  const raw = JSON.parse(await (await data()).text());
  assert.deepEqual(raw.tasks[0].place, place);
  assert.deepEqual(raw.places, [place]);
  assert.equal(raw.filters[0].query, filter.query);
  await B.restore(T, await B.read(copy.blob), { storage: T.localStorage });
  assert.deepEqual(T.task(task.id).place, place);
  assert.equal(T.filter(filter.id).query, filter.query);
  assert.deepEqual(JSON.parse(T.mem.get('raptor.places')), [place]);
});

test('più di 500 sveglie arrivano tutte', async () => {
  const S = device();
  for (let i = 0; i < 600; i++) S.saveAlarm({ label: `S${i}`, days: '1' });
  const doc = await B.read((await B.exportAll(S)).blob), zoe = user('zoe');
  assert.deepEqual((await B.restore(device(zoe), doc)).failed, []);
  assert.equal(db.userAlarms(zoe).length, 600);
});

test('righe rifiutate dal server: il risultato lo dice', async () => {
  const S = device();
  S.saveTask({ title: 'Uno' });
  const doc = await B.read((await B.exportAll(S)).blob), T = device(user('wanda'));
  const sordo = { ...T, putRows: async () => {} };
  assert.deepEqual((await B.restore(sordo, doc)).failed, ['task non accettati dal server: 1']);
});

test('ripristino interrotto: gli avvisi restano spenti finché non è partito tutto', async () => {
  const S = device(user('yuri'));
  await S.syncAll();
  const dati = () => JSON.parse(S.mem.get('raptor.data.v1'));
  S.mem.set('raptor.server', JSON.stringify({ url: 'http://127.0.0.1:1', token: 'x' }));
  await assert.rejects(S.putRows({ tasks: [{ id: 'yuri-task-01', title: 'A', deleted: 0 }] }));
  await new Promise((r) => setImmediate(r));
  assert.equal(dati().dirty.tasks['yuri-task-01'], 2);
  S.mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(db.getUserByUsername('yuri').id, 'p') }));
  await S.syncAll();
  assert.deepEqual(dati().dirty.tasks, {});
});

// ── Sync: la coda, la copia e il collegamento ───────────────
test('syncAll svuota tutto: progetto, cinque task ed evento', async () => {
  const uid = user('coda-intera'), S = device(uid);
  const p = S.saveProject({ name: 'Nuovo' });
  const ids = [1, 2, 3, 4, 5].map((n) => S.saveTask({ title: `Task ${n}`, project_id: p.id }).id);
  const e = S.saveEvent({ title: 'Evento', project_id: p.id });
  await S.syncAll();
  assert.equal(inDb('projects', p.id).name, 'Nuovo');
  for (const id of ids) assert.equal(inDb('tasks', id).project_id, p.id);
  assert.equal(inDb('events', e.id).project_id, p.id);
  assert.deepEqual(queued(S), []);
});

apart('scollegare durante un invio ferma syncAll e non tocca la coda', async (t) => {
  const arrived = gate(), go = gate();
  network(t, async (url, body, pass) => { const res = await pass(); arrived.open(); await go.wait; return res; });
  const S = device(user('scollega-in-volo'));
  const p = S.saveProject({ name: 'P' }), task = S.saveTask({ title: 'T', project_id: p.id });
  const run = S.syncAll();
  await arrived.wait;
  S.setServer(null);
  const from = Date.now();
  go.open();
  await assert.rejects(run, /scollegato/);
  assert.ok(Date.now() - from < 1000);
  assert.deepEqual(queued(S).sort(), [p.id, task.id].sort());
  assert.equal(S.snapshot().since, 0);
});

test('risposta del server di prima: non toglie righe dalla coda del nuovo', async (t) => {
  const arrived = gate(), go = gate();
  // Il primo server accetta tutto, ma la risposta arriva a collegamento cambiato.
  network(t, async (url, body, pass) => {
    if (!url.startsWith('http://primo.')) return pass();
    if (!url.endsWith('/api/sync')) return Response.json({ error: 'Non trovato' }, { status: 404 });
    arrived.open();
    await go.wait;
    return Response.json({ rev: 999999, projects: [], tasks: [], events: [], alarms: [] });
  }, LINKING);
  const S = device(), uid = user('secondo-server');
  S.setServer({ url: 'http://primo.esempio', token: 'x' });
  const p = S.saveProject({ name: 'P' }), task = S.saveTask({ title: 'T', project_id: p.id });
  const run = S.syncAll().catch((e) => e);
  await arrived.wait;
  connect(S, uid);
  go.open();
  await run;
  assert.deepEqual(queued(S).sort(), [p.id, task.id].sort());
  assert.equal(S.snapshot().since, 0);
  await S.syncAll();
  assert.deepEqual([inDb('projects', p.id)?.user_id, inDb('tasks', task.id)?.user_id], [uid, uid]);
});

// Una copia vecchia ripristinata su un telefono senza server, con lavoro più
// recente sul server: titolo, note e assegnati di un task, un altro eliminato.
async function oldCopy(name) {
  const uid = user(name), mate = user(name + '-collega'), A = device(uid);
  const p = A.saveProject({ name: 'Progetto' });
  const task = A.saveTask({ title: 'Titolo vecchio', notes: 'Note vecchie', project_id: p.id }), gone = A.saveTask({ title: 'Da eliminare' });
  await A.syncAll();
  const doc = await B.read((await B.exportAll(A)).blob);
  db.shareProject(uid, p.id, mate, 'write');
  A.saveTask({ id: task.id, title: 'Titolo nuovo', notes: 'Note nuove', assignees: [mate] });
  A.deleteTask(gone.id);
  await A.syncAll();
  await pause();
  const S = device();
  await B.restore(S, doc, { storage: S.localStorage });
  return { uid, mate, S, task, gone };
}
const main = (r) => [r.title, r.notes, r.priority || 0, [...(typeof r.assignees === 'string' ? JSON.parse(r.assignees) : r.assignees || [])]];

test('copia vecchia senza server, poi collegamento: resta il lavoro più recente', async () => {
  const { uid, mate, S, task, gone } = await oldCopy('copia-vecchia');
  connect(S, uid);
  await S.syncAll();
  assert.deepEqual(main(inDb('tasks', task.id)), ['Titolo nuovo', 'Note nuove', 0, [mate]]);
  assert.deepEqual(main(S.task(task.id)), ['Titolo nuovo', 'Note nuove', 0, [mate]]);
  assert.equal(inDb('tasks', gone.id).deleted, 1);
  assert.deepEqual(queued(S), []);
});

test('copia vecchia e una modifica prima di collegare: arriva solo la modifica', async () => {
  const { uid, mate, S, task, gone } = await oldCopy('copia-toccata');
  await pause();
  S.saveTask({ id: task.id, priority: 1 });
  S.saveTask({ id: task.id, priority: 2 });
  connect(S, uid);
  await S.syncAll();
  assert.deepEqual(main(inDb('tasks', task.id)), ['Titolo nuovo', 'Note nuove', 2, [mate]]);
  assert.deepEqual(main(S.task(task.id)), ['Titolo nuovo', 'Note nuove', 2, [mate]]);
  assert.equal(inDb('tasks', gone.id).deleted, 1);
  assert.equal(S.conflicts().length, 0);
});

test('eliminato sul telefono e poi ripristinato: al collegamento torna', async () => {
  const uid = user('eliminato-qui'), S = device(uid);
  const task = S.saveTask({ title: 'Torna' });
  await S.syncAll();
  const doc = await B.read((await B.exportAll(S)).blob);
  S.deleteTask(task.id);
  await S.syncAll();
  S.setServer(null);
  await pause();
  await B.restore(S, doc, { storage: S.localStorage });
  connect(S, uid);
  await S.syncAll();
  assert.equal(inDb('tasks', task.id).deleted, 0);
});

test('eliminato sul server: resta eliminato, e si dice una volta sola', async () => {
  const { uid, S, gone } = await oldCopy('eliminato-altrove');
  connect(S, uid);
  await S.syncAll();
  assert.equal(inDb('tasks', gone.id).deleted, 1);
  assert.equal(S.task(gone.id).deleted, 1);
  assert.equal(S.conflicts().length, 0);
  assert.equal(S.takeLost().deleted, 1);
  assert.equal(S.takeLost(), null);
});

test('eliminato sul server ma toccato prima di collegare: è un conflitto, non si conta due volte', async () => {
  const { uid, S, gone } = await oldCopy('eliminato-toccato');
  await pause();
  S.saveTask({ id: gone.id, priority: 1 });
  connect(S, uid);
  await S.syncAll();
  assert.equal(inDb('tasks', gone.id).deleted, 1);
  assert.deepEqual(S.conflicts().map((c) => [c.id, c.field]), [[gone.id, 'deleted']]);
  assert.equal(S.takeLost(), null);
});

test('preferenze di una copia vecchia: al collegamento restano le più recenti', async () => {
  const uid = user('preferenze-vecchie'), A = device(uid);
  const p = A.saveProject({ name: 'P' }), q = A.saveProject({ name: 'Q' });
  A.setPrefs((x) => { x.fav = [p.id]; x.views[p.id] = 'gantt'; });
  await A.syncAll();
  const doc = await B.read((await B.exportAll(A)).blob);
  await pause();
  A.setPrefs((x) => { x.fav = [q.id]; x.views[p.id] = 'kanban'; });
  await A.syncAll();
  await pause();
  const S = device();
  await B.restore(S, doc, { storage: S.localStorage });
  assert.deepEqual([...S.prefs().fav], [p.id]);
  connect(S, uid);
  await S.syncAll();
  for (const prefs of [db.projectPrefs(uid), S.prefs()]) assert.deepEqual([[...prefs.fav], prefs.views[p.id]], [[q.id], 'kanban']);
});

test('due copie senza server: le preferenze valgono da quando sono state scritte', async () => {
  const uid = user('due-copie'), A = device(uid);
  const [p, q, r] = ['P', 'Q', 'R'].map((name) => A.saveProject({ name }));
  const copy = async (fav) => { await pause(); A.setPrefs((x) => { x.fav = [fav]; }); await A.syncAll(); return B.read((await B.exportAll(A)).blob); };
  const first = await copy(p.id), second = await copy(q.id), third = await copy(r.id);
  await pause();
  const phone = async (docs, edit) => {
    const S = device();
    for (const doc of docs) { await B.restore(S, doc, { storage: S.localStorage }); if (edit) S.setPrefs((x) => { x.fav = [edit]; }); edit = null; }
    connect(S, uid);
    await S.syncAll();
    assert.deepEqual([...S.prefs().fav], db.projectPrefs(uid).fav);
    return db.projectPrefs(uid).fav;
  };
  // Sul server ci sono preferiti più recenti di tutte e due le copie.
  assert.deepEqual(await phone([first, second]), [r.id]);
  // Scelti sul telefono dopo la prima copia: la seconda aggiunge, non li fa perdere.
  assert.deepEqual(await phone([first, second], p.id), [p.id, q.id]);
  // Una copia più recente del server vale più del server.
  db.raw.prepare('UPDATE users SET project_prefs = ? WHERE id = ?').run(JSON.stringify({ ...first.prefs, fav: [p.id] }), uid);
  assert.deepEqual(await phone([third]), [r.id]);
});

test('ripristino senza server: lo spazio non raddoppia', async () => {
  const A = device();
  for (let i = 0; i < 300; i++) A.saveTask({ title: `Task ${i}`, notes: 'Una nota lunga. '.repeat(80) });
  const doc = await B.read((await B.exportAll(A)).blob);
  const S = device(null, Math.round(JSON.stringify(A.snapshot().tasks).length * 1.3));
  await B.restore(S, doc, { storage: S.localStorage });
  assert.equal(live(S, 'tasks').length, 300);
});

test('ripristino interrotto, poi modifiche: ognuna segue le sue regole', async (t) => {
  let down = false;
  const sent = network(t, (url, body, pass) => (down ? offline() : pass()));
  const uid = user('interrotto'), S = device(uid);
  await S.syncAll();
  const row = (id, x) => ({ id, deleted: 0, position: 1, ...x });
  down = true;
  await assert.rejects(S.putRows({
    projects: [row('int-progetto', { name: 'Kanban' }), row('int-altro-progetto', { name: 'Altro' })],
    tasks: [row('int-figlio', { title: 'Figlio', project_id: 'int-progetto', parent_id: 'int-madre' }), row('int-madre', { title: 'Madre', project_id: 'int-progetto' }), row('int-solo', { title: 'Solo', project_id: 'int-altro-progetto' })],
    events: [row('int-evento', { title: 'Evento', start_date: '2026-12-22', project_id: 'int-progetto' })],
  }));
  S.saveProject({ id: 'int-progetto', description: 'Nuova' });
  const column = S.saveSection({ project_id: 'int-progetto', name: 'Nuova' });
  const added = S.saveTask({ title: 'Aggiunto', project_id: 'int-progetto' });
  S.saveTask({ id: 'int-madre', title: 'Madre toccata' });
  down = false;
  sent.length = 0;
  await S.syncAll();
  const mine = new Set(['int-progetto', column.id, added.id, 'int-madre']);
  for (const body of sent) for (const k of B.KINDS) for (const r of body[k]) assert.equal(!!body.restore, !mine.has(r.id), `${r.id} in un invio con restore = ${body.restore}`);
  assert.deepEqual([inDb('projects', 'int-progetto').description, inDb('sections', column.id).name], ['Nuova', 'Nuova']);
  assert.deepEqual(['int-figlio', 'int-madre', 'int-solo', added.id].map((id) => [inDb('tasks', id)?.title, inDb('tasks', id)?.project_id, inDb('tasks', id)?.parent_id]), [
    ['Figlio', 'int-progetto', 'int-madre'], ['Madre toccata', 'int-progetto', null], ['Solo', 'int-altro-progetto', null], ['Aggiunto', 'int-progetto', null]]);
  assert.equal(inDb('events', 'int-evento').project_id, 'int-progetto');
  assert.deepEqual(queued(S), []);
});

test('scollegare azzera l\'elenco della copia', async (t) => {
  let down = true;
  const sent = network(t, (url, body, pass) => (down ? offline() : pass()));
  const S = device(user('copia-lasciata')), uid = user('copia-altrove');
  await assert.rejects(S.putRows({ tasks: [{ id: 'lasciato-01', title: 'Della copia', deleted: 0 }] }));
  S.setServer(null);
  connect(S, uid);
  down = false;
  sent.length = 0;
  await S.syncAll();
  assert.equal(inDb('tasks', 'lasciato-01').user_id, uid);
  assert.ok(sent.length && sent.every((b) => !('restore' in b)));
});

apart('scollegare fra le due fasi del ripristino', async (t) => {
  const A = device();
  const p = A.saveProject({ name: 'Copia' }), task = A.saveTask({ title: 'Della copia', project_id: p.id });
  const doc = await B.read((await B.exportAll(A)).blob);
  let S = null;
  network(t, async (url, body, pass) => { const res = await pass(); if (body.projects.some((x) => x.id === p.id)) S.setServer(null); return res; });
  S = device(user('due-fasi'));
  S.saveTask({ title: 'Già qui' });
  await S.syncAll();
  await assert.rejects(B.restore(S, doc), /scollegato/);
  assert.equal(S.task(task.id), null);
});

test('scollegare durante il controllo: nulla della copia finisce sul telefono', async () => {
  const A = device();
  const p = A.saveProject({ name: 'Copia' }), task = A.saveTask({ title: 'Della copia', project_id: p.id });
  const doc = await B.read((await B.exportAll(A)).blob), S = device(user('durante-il-controllo'));
  const api = async (path, opts) => { const res = await S.api(path, opts); if (path === '/api/backup/check') S.setServer(null); return res; };
  await assert.rejects(B.restore({ ...S, api }, doc), /scollegato/);
  assert.deepEqual([S.project(p.id), S.task(task.id)], [null, null]);
});

test('cambiare account a metà ripristino: il resto non va nell\'altro', async () => {
  const from = user('meta-origine'), A = device(from);
  const task = A.saveTask({ title: 'Con tutto' });
  await A.syncAll();
  db.addComment(from, task.id, 'Commento');
  attach(from, task.id, 'file.txt', Buffer.from('Contenuto'));
  for (const name of ['Primo', 'Secondo']) db.saveTemplate(from, { name, tasks: [{ title: 'x' }] }, false);
  const doc = await B.read((await B.exportAll(A)).blob);
  for (const [i, at] of ['/api/backup/comments', '/api/backup/attachments', '/api/templates'].entries()) {
    const S = device(user(`meta-mio-${i}`)), other = user(`meta-altro-${i}`);
    let moved = false;
    const then = (call) => async (path, opts) => { const res = await call(path, opts); if (!moved && path.startsWith(at)) { moved = true; connect(S, other); } return res; };
    await assert.rejects(B.restore({ ...S, api: then(S.api), fetchRaw: then(S.fetchRaw) }, doc), /scollegato/, at);
    assert.equal(db.listTemplates(other).length, 0, at);
  }
});

test('una riga mai arrivata non si sovrascrive', async (t) => {
  let mode = null;
  const arrived = gate(), go = gate();
  network(t, async (url, body, pass) => {
    if (mode === 'persa') { mode = null; await pass(); return offline(); }
    if (mode === 'lenta') { mode = null; const res = await pass(); arrived.open(); await go.wait; return res; }
    return pass();
  });
  const uid = user('mai-arrivata'), S = device(uid), other = device(uid);
  // La risposta si perde; intanto l'altro dispositivo cambia la riga.
  const a = S.saveTask({ title: 'Uno' });
  mode = 'persa';
  await assert.rejects(S.syncAll());
  await other.syncAll();
  await pause();
  other.saveTask({ id: a.id, title: 'Uno, più recente' });
  await other.syncAll();
  await S.syncAll();
  // Toccata mentre l'invio è in viaggio.
  const b = S.saveTask({ title: 'Due' });
  mode = 'lenta';
  const run = S.syncAll();
  await arrived.wait;
  await pause();
  S.saveTask({ id: b.id, notes: 'Scritta durante l\'invio' });
  go.open();
  await run;
  const fresh = device(uid);
  await fresh.syncAll();
  assert.deepEqual(shape(S), shape(fresh));
  assert.deepEqual(live(S, 'tasks').map((x) => [x.title, x.notes]).sort(), [['Due', 'Scritta durante l\'invio'], ['Uno, più recente', '']]);
  assert.deepEqual(queued(S), []);
});

test('una riga mai arrivata, saltata mentre partono i progetti: alla fine è quella del server', async (t) => {
  let lost = false;
  network(t, async (url, body, pass) => { if (!lost) return pass(); lost = false; await pass(); return offline(); });
  const uid = user('mai-arrivata-dopo'), S = device(uid), other = device(uid);
  const a = S.saveTask({ title: 'Uno' });
  lost = true;
  await assert.rejects(S.syncAll());
  await other.syncAll();
  await pause();
  other.saveTask({ id: a.id, title: 'Uno, più recente' });
  await other.syncAll();
  S.saveProject({ name: 'In coda' });
  await S.syncAll();
  assert.deepEqual([S.task(a.id).title, inDb('tasks', a.id).title], ['Uno, più recente', 'Uno, più recente']);
});

test('padre e figlio scambiati in due invii: il padre resta', async (t) => {
  const sent = network(t), uid = user('scambio'), S = device(uid);
  const a = S.saveTask({ title: 'A' }), b = S.saveTask({ title: 'B', parent_id: a.id });
  await S.syncAll();
  sent.length = 0;
  // Le note spezzano l'invio a 4 MB. Si tocca per prima la riga che diventa figlia.
  const notes = 'x'.repeat(2.5e6);
  S.saveTask({ id: a.id, notes });
  S.saveTask({ id: b.id, parent_id: null, notes });
  S.saveTask({ id: a.id, parent_id: b.id });
  await S.syncAll();
  assert.equal(sent.filter((x) => x.tasks.length).length, 2);
  assert.deepEqual([inDb('tasks', a.id).parent_id, inDb('tasks', b.id).parent_id], [b.id, null]);
  assert.equal(S.task(a.id).parent_id, b.id);
  assert.equal(S.conflicts().filter((c) => c.field === 'parent_id').length, 0);
});

test('accesso revocato con progetto, task ed evento in coda: spariscono dal dispositivo', async () => {
  const owner = user('revoca-proprietario'), uid = user('revoca-ospite'), A = device(owner), S = device(uid);
  const p = A.saveProject({ name: 'Condiviso' }), task = A.saveTask({ title: 'Suo task', project_id: p.id }), event = A.saveEvent({ title: 'Suo evento', project_id: p.id });
  await A.syncAll();
  db.shareProject(owner, p.id, uid, 'write');
  await S.syncAll();
  const mine = S.saveProject({ name: 'Mio' });
  S.saveTask({ id: task.id, notes: 'Mia nota' });
  S.saveEvent({ id: event.id, notes: 'Mia nota' });
  db.unshareProject(p.id, uid);
  await S.syncAll();
  assert.deepEqual([live(S, 'tasks').length, live(S, 'events').length], [0, 0]);
  assert.deepEqual(live(S, 'projects').map((x) => x.id), [mine.id]);
  assert.equal(S.pending(), false);
  assert.deepEqual({ ...S.takeLost() }, { denied: 2 }); // le due note mai salvate, non righe della copia
});

test('rilettura una volta sola', async (t) => {
  const uid = user('venticinquemila');
  for (const from of [0, 12500]) db.applyChanges(uid, { tasks: Array.from({ length: 12500 }, (_, i) => ({ id: `molti-task-${from + i}`, title: `T${from + i}`, updated_at: 1 })) });
  // Tante righe insieme fermano il processo: il server deve poter chiudere le connessioni scadute.
  await pause();
  const sent = network(t), S = device(uid);
  await S.syncAll();
  assert.equal(live(S, 'tasks').length, 25000);
  S.saveProject({ name: 'In coda' });
  S.saveTask({ id: 'molti-task-7', title: 'Toccato' });
  S.snapshot().since = 0;
  sent.length = 0;
  await S.syncAll();
  // Una riga saltata: a quella intera di main se ne aggiunge al massimo un'altra.
  assert.ok(sent.filter((b) => b.since === 0).length <= 2, JSON.stringify(sent.map((b) => b.since)));
  assert.equal(inDb('tasks', 'molti-task-7').title, 'Toccato');
  assert.deepEqual(queued(S), []);
});

test('modifiche durante la rilettura: non se ne fa un\'altra a ogni tocco', async (t) => {
  let touch = null;
  const sent = network(t, async (url, body, pass) => { const res = await pass(); if (touch && body.since === 0) touch(); return res; });
  const uid = user('tocchi-in-rilettura'), S = device(uid);
  const ids = ['A', 'B', 'C'].map((title) => S.saveTask({ title }).id);
  await S.syncAll();
  // Ricollegandosi si rilegge tutto; a ogni lettura intera l'utente tocca un task.
  connect(S, uid);
  const left = [...ids];
  touch = () => { const id = left.shift(); if (id) S.saveTask({ id, notes: 'Toccato' }); };
  sent.length = 0;
  await S.syncAll();
  assert.ok(sent.filter((b) => b.since === 0).length <= 2, JSON.stringify(sent.map((b) => b.since)));
  for (const id of ids) assert.equal(inDb('tasks', id).notes, S.task(id).notes);
  // Il tocco parte con la base giusta: di letture intere ne basta una.
  assert.equal(inDb('tasks', ids[0]).notes, 'Toccato');
});

// ── Sync: due casi rimasti ──────────────────────────────────
for (const [i, after] of ['le righe', 'i commenti', 'gli allegati'].entries()) test(`cambiare account dopo ${after}: all'altro non parte più nulla`, async () => {
  const from = user(`resto-origine-${i}`), other = user(`resto-altro-${i}`), A = device(from), S = device(user(`resto-mio-${i}`));
  const task = A.saveTask({ title: 'Con tutto' });
  await A.syncAll();
  db.addComment(from, task.id, 'Commento');
  attach(from, task.id, 'file.txt', Buffer.from('Contenuto'));
  db.saveTemplate(from, { name: 'Modello', tasks: [{ title: 'x' }] }, false);
  const doc = await B.read((await B.exportAll(A)).blob);
  const late = [];
  let moved = false;
  const then = (step, call) => async (path, opts) => {
    if (moved && /^\/api\/(backup\/(comments|attachments)|templates)/.test(path)) late.push(path);
    const res = await call(path, opts);
    if (!moved && step(path)) { moved = true; connect(S, other); }
    return res;
  };
  const store = { ...S,
    api: then((path) => i === 1 && path === '/api/backup/comments', S.api),
    fetchRaw: then((path) => i === 2 && path.startsWith('/api/backup/attachments/'), S.fetchRaw),
    putRows: then((rows) => i === 0 && !!rows.tasks?.length, S.putRows) };
  await assert.rejects(B.restore(store, doc), /scollegato/);
  assert.ok(moved, 'preparazione: l\'account è cambiato');
  assert.deepEqual(late, []);
});

test('ruolo cambiato mentre si salva il progetto durante un invio: arriva quello nuovo', async (t) => {
  const arrived = gate(), go = gate();
  let slow = false;
  network(t, async (url, body, pass) => { const res = await pass(); if (slow) { slow = false; arrived.open(); await go.wait; } return res; });
  const owner = user('ruolo-proprietario'), uid = user('ruolo-ospite'), A = device(owner), S = device(uid);
  const p = A.saveProject({ name: 'Condiviso' });
  await A.syncAll();
  db.shareProject(owner, p.id, uid, 'write');
  await S.syncAll();
  assert.equal(S.project(p.id).role, 'write');
  db.shareProject(owner, p.id, uid, 'admin');
  S.saveTask({ title: 'In coda' });
  slow = true;
  const run = S.syncAll();
  await arrived.wait;
  S.saveProject({ id: p.id });
  go.open();
  await run;
  assert.equal(S.project(p.id).role, 'admin');
  assert.equal(S.pending(), false);
});

// ── Copia: di chi è un id ───────────────────────────────────
// Un id della copia che qui è di un'altra persona non riceve dati: chi
// ripristina ritrova tutto sotto un id suo, e l'altro non legge nulla. Le
// parole della copia cominciano per «Riservat»: si cercano fra quelle che
// l'altro riceve sul suo dispositivo.
const { createHash } = require('crypto');
let guests = 0;
const newcomer = (who) => user(`${who}-${++guests}`);
const EXTERNAL = /^[a-z]{2}-[A-Za-z0-9_-]{40}$/;
// L'id sostitutivo, sempre lo stesso per la stessa persona; il successivo si ricava da quello.
function nextId(uid, id) {
  const hash = createHash('sha256').update(`raptor-backup:${uid}:${id}`).digest();
  return EXTERNAL.test(id) ? id.slice(0, 3) + hash.toString('base64url').slice(0, 40) : hash.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, '$1-$2-$3-$4-$5');
}
const nthId = (uid, id, n) => (n ? nthId(uid, nextId(uid, id), n - 1) : id);
const reserved = (S) => Object.fromEntries(Object.entries(shape(S)).map(([k, rows]) => [k, rows.filter((r) => /^Riservat/.test(r.title ?? r.name))]));
const howMany = (S) => Object.entries(reserved(S)).filter(([k]) => k !== 'sections').map(([, rows]) => rows.length);

// Una copia con un po' di tutto. gone: le righe non sono più sul server, come su uno nuovo.
async function copyOf({ gone = false } = {}) {
  const author = newcomer('autrice'), A = device(author);
  const p = A.saveProject({ name: 'Riservato progetto', description: 'Riservata descrizione' }), sub = A.saveProject({ name: 'Riservato sottoprogetto', parent_id: p.id });
  const sec = A.saveSection({ project_id: p.id, name: 'Riservata sezione', config: { rules: { priority: 2 } } });
  const t = A.saveTask({ title: 'Riservato task', notes: 'Riservate note', project_id: p.id, section_id: sec.id });
  A.saveTask({ title: 'Riservato figlio', parent_id: t.id });
  A.setSectionCollapsed(sec.id, true);
  A.saveTask({ title: 'Riservato seguito', project_id: sub.id, deps: [t.id] });
  const e = A.saveEvent({ title: 'Riservato evento', notes: 'Riservate note', project_id: p.id });
  const ext = A.saveEvent({ id: 'go-' + createHash('sha256').update(p.id).digest('base64url').slice(0, 40), title: 'Riservato evento esterno', project_id: p.id });
  A.setPrefs((x) => { x.fav = [p.id]; });
  await A.syncAll();
  const comment = db.addComment(author, t.id, 'Riservato commento'), file = attach(author, t.id, 'Riservato allegato.txt', Buffer.from('Riservato contenuto'));
  const doc = await B.read((await B.exportAll(A)).blob);
  if (gone) {
    db.deleteComment(comment.id);
    db.deleteAttachment(file.id);
    for (const k of B.KINDS) db.raw.prepare(`DELETE FROM ${k} WHERE user_id = ?${k === 'projects' ? ' AND inbox_project = 0' : ''}`).run(author);
    db.raw.prepare('UPDATE users SET project_prefs = NULL WHERE id = ?').run(author);
  }
  return { author, A, doc, want: reserved(A), p, sub, sec, t, e, ext, comment, file };
}
// Righe scritte da una persona, come le manda il suo dispositivo.
const writes = (uid, rows) => db.applyChanges(uid, Object.fromEntries(Object.entries(rows).map(([k, list]) =>
  [k, list.map((r) => ({ name: 'Di Bob', title: 'Di Bob', start_date: '2026-12-22', created_at: Date.now(), updated_at: Date.now(), ...r }))])));
// Bob ha un progetto condiviso in scrittura con bea. take: una sua riga con quell'id.
function neighbour(bea) {
  const bob = newcomer('bob'), hall = crypto.randomUUID(), rows = [];
  const share = (pid) => { writes(bob, { projects: [{ id: pid }] }); db.shareProject(bob, pid, bea, 'write'); };
  const asIs = (kind, id) => ({ ...inDb(kind, id), rev: null });
  share(hall);
  return {
    bob, hall,
    take(kind, id, x = {}) {
      if (kind === 'projects') share(id); else writes(bob, { [kind]: [{ id, project_id: hall, ...x }] });
      assert.equal(inDb(kind, id)?.user_id, bob, 'preparazione: la riga è di Bob');
      rows.push([kind, id, asIs(kind, id)]);
    },
    // Dal dispositivo di Bob: nulla della copia, e le sue righe com'erano.
    async others() {
      const S = device(bob);
      await S.syncAll();
      const { rev, ...extras } = await S.api(`/api/backup?format=${B.FORMAT}`), d = S.snapshot();
      const read = JSON.stringify([B.KINDS.map((k) => Object.values(d[k])), extras]).match(/Riservat[^"\\]*/g) || [];
      assert.deepEqual([...new Set(read)], [], 'l\'altro non legge nulla della copia');
      for (const [kind, id, row] of rows) assert.deepEqual(asIs(kind, id), row, 'la riga dell\'altro resta com\'era');
    },
  };
}
// Da un dispositivo nuovo di chi ha ripristinato: c'è tutto, coi legami giusti, ed è suo.
async function whole(uid, copy) {
  const X = device(uid);
  await X.syncAll();
  assert.deepEqual(reserved(X), copy.want, 'chi ripristina ritrova tutto');
  for (const k of B.KINDS) for (const r of live(X, k)) if (/^Riservat/.test(r.title ?? r.name)) assert.equal(inDb(k, r.id).user_id, uid);
  const t = live(X, 'tasks').find((r) => r.title === 'Riservato task'), p = live(X, 'projects').find((r) => r.name === 'Riservato progetto');
  assert.deepEqual(db.listComments(t.id).map((c) => c.body), ['Riservato commento']);
  assert.deepEqual(db.listAttachments(t.id).map((a) => [a.name, fs.readFileSync(db.attachPath(a.id), 'utf8')]), [['Riservato allegato.txt', 'Riservato contenuto']]);
  assert.deepEqual([...X.prefs().fav], [p.id]);
  assert.ok(X.sectionCollapsed(t.section_id), 'la sezione resta compressa');
  return X;
}

for (const [what, kind, pick] of [['progetto', 'projects', 'p'], ['sezione', 'sections', 'sec'], ['task', 'tasks', 't'], ['evento', 'events', 'e'], ['evento di un calendario esterno', 'events', 'ext']]) {
  for (const where of ['sostitutivo', 'originale', 'originale, messo in un mio progetto condiviso']) for (const overwrite of [false, true]) {
    // Una sezione di un mio progetto è mia, chiunque l'abbia creata (ADR 0005).
    if (['projects', 'sections'].includes(kind) && where.includes('messo')) continue;
    test(`id occupato da un altro, al controllo: ${what}, ${where}${overwrite ? ', con «Riporta»' : ''}`, async () => {
      const copy = await copyOf({ gone: where !== 'sostitutivo' });
      // Col sostitutivo la copia è di un'altra persona, e l'originale c'è ancora.
      const bea = where === 'sostitutivo' ? newcomer('bea') : copy.author, { bob, take, others } = neighbour(bea);
      const id = where === 'sostitutivo' ? nextId(bea, copy[pick].id) : copy[pick].id, place = {};
      if (where.includes('messo')) {
        place.project_id = crypto.randomUUID();
        writes(bea, { projects: [{ id: place.project_id }] });
        db.shareProject(bea, place.project_id, bob, 'write');
      }
      take(kind, id, place);
      const S = device(bea), first = await B.restore(S, copy.doc, { overwrite });
      await others();
      const X = await whole(bea, copy);
      if (pick === 'ext') assert.match(live(X, 'events').find((r) => r.title === 'Riservato evento esterno').id, EXTERNAL);
      assert.deepEqual(first.failed, []);
      assert.deepEqual((await B.restore(S, copy.doc, { overwrite })).failed, []);
      assert.deepEqual(howMany(S), howMany(X));
      await others();
    });
  }
}

test('id occupato da un task senza progetto', async () => {
  for (const [kind, pick] of [['tasks', 't'], ['events', 'e']]) for (const overwrite of [false, true]) {
    const copy = await copyOf({ gone: true }), { take, others } = neighbour(copy.author);
    take(kind, copy[pick].id, { project_id: null });
    assert.deepEqual((await B.restore(device(copy.author), copy.doc, { overwrite })).failed, []);
    await others();
    await whole(copy.author, copy);
  }
});

for (const overwrite of [false, true]) for (const [when, pick] of [['progetto con un sottoprogetto', ['p']], ['task, fra le due fasi', ['t']], ['task, già arrivato qui coi progetti', ['t']], ['progetto e task, fra la vista e il controllo', ['p', 't']]]) {
  test(`id occupato fra controllo e scrittura, ${overwrite ? 'con' : 'senza'} «Riporta»: ${when}`, async () => {
    const copy = await copyOf({ gone: true }), bea = copy.author, { take, others } = neighbour(bea);
    let done = false;
    const now = () => { if (!done) for (const x of pick) take(x === 'p' ? 'projects' : 'tasks', copy[x].id); done = true; };
    const S = device(bea);
    const store = { ...S,
      // Dopo la prima delle due letture, qualunque sia: la seconda deve essere il controllo.
      async api(route, opts) { const res = await S.api(route, opts); if (when.includes('vista') && /^\/api\/(sync\?|backup\/check)/.test(route)) now(); return res; },
      putRows(rows, opts) { if (when.includes('fasi') && rows.tasks?.length && !rows.projects?.length) now(); return S.putRows(rows, opts); } };
    const onStep = (step) => { if (!/fasi|vista/.test(when) && step.startsWith('Ripristino progetti')) now(); };
    const first = await B.restore(store, copy.doc, { overwrite, onStep });
    assert.ok(done, 'preparazione: l\'id è stato occupato');
    await others();
    const X = await whole(bea, copy);
    assert.deepEqual(first.failed, []);
    assert.deepEqual((await B.restore(S, copy.doc, { overwrite })).failed, []);
    assert.deepEqual([howMany(S), howMany(await whole(bea, copy))], [howMany(X), howMany(X)]);
    for (const x of pick) assert.equal(x === 'p' ? S.project(copy.p.id).name : S.task(copy.t.id).title, 'Di Bob');
    await others();
  });
}

for (const overwrite of [false, true]) test(`riga di un altro arrivata e toccata qui mentre risponde il controllo, ${overwrite ? 'con' : 'senza'} «Riporta»: resta sua`, async () => {
  const bea = newcomer('bea'), A = device(bea), { id } = A.saveTask({ title: 'Riservato task', notes: 'Riservate note' });
  await A.syncAll();
  const doc = await B.read((await B.exportAll(A)).blob);
  db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(id);
  const { take, others } = neighbour(bea), S = device(bea);
  let done = false;
  const store = { ...S, async api(route, opts) {
    const res = await S.api(route, opts);
    if (route === '/api/backup/check' && !done) { done = true; take('tasks', id); await S.syncAll(); S.toggleDone(id); }
    return res;
  } };
  const { failed } = await B.restore(store, doc, { overwrite });
  await others();
  assert.deepEqual(failed, []);
  assert.equal(mineBy(bea, 'tasks', 'Riservato task').length, 1);
});

// Il progetto cambia id nell'invio, il task nel controllo che lo segue.
const bothTaken = (copy, take) => (step) => { if (step.startsWith('Ripristino progetti')) { take('projects', copy.p.id); take('tasks', copy.t.id); } };
test('progetto e task occupati fra le due fasi: l\'esito conta tutti e due', async () => {
  const copy = await copyOf({ gone: true }), { take, others } = neighbour(copy.author), S = device(copy.author);
  const r = await B.restore(S, copy.doc, { onStep: bothTaken(copy, take) });
  await others();
  await whole(copy.author, copy);
  assert.deepEqual([r.copied, r.failed], [2, []]);
});
test('progetto e task occupati fra le due fasi, poi task rifiutato: l\'esito lo dice', async () => {
  const copy = await copyOf({ gone: true }), bea = copy.author, { take, others } = neighbour(bea), S = device(bea), id = nextId(bea, copy.t.id);
  const store = { ...S, async putRows(rows, opts) {
    const r = await S.putRows(rows, opts);
    if (!rows.tasks?.length) return r;
    db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(id);
    return { ...r, rejected: [...r.rejected, { kind: 'tasks', id }] };
  } };
  const r = await B.restore(store, copy.doc, { onStep: bothTaken(copy, take) });
  await others();
  assert.deepEqual(r.failed, ['commenti senza un task modificabile: 1', 'allegati senza un task modificabile: 1', 'task non accettati dal server: 1']);
  assert.deepEqual([r.copied, r.stats.tasks.add], [1, copy.doc.tasks.length - 1]);
});

test('id di un task cambiato dal controllo e poi di nuovo in scrittura: vale l\'ultimo', async () => {
  const copy = await copyOf({ gone: true }), bea = copy.author, { take, others } = neighbour(bea), S = device(bea);
  const store = { ...S, putRows(rows, opts) { if (rows.tasks?.length) take('tasks', nthId(bea, copy.t.id, 1)); return S.putRows(rows, opts); } };
  const r = await B.restore(store, copy.doc, { onStep: bothTaken(copy, take) });
  await others();
  await whole(bea, copy);
  assert.equal(inDb('tasks', nthId(bea, copy.t.id, 2))?.user_id, bea);
  assert.deepEqual([r.copied, r.failed], [2, []]);
});
test('figlio che segue la madre e non è nella copia, rifiutato: l\'esito lo dice', async () => {
  const uid = newcomer('madre'), S = device(uid), p = S.saveProject({ name: 'P' }), t = S.saveTask({ title: 'Madre', project_id: p.id });
  await S.syncAll();
  const doc = await B.read((await B.exportAll(S)).blob);
  S.saveTask({ id: t.id, project_id: S.saveProject({ name: 'Q' }).id });
  const kid = S.saveTask({ title: 'Nato dopo', parent_id: t.id });
  await S.syncAll();
  const store = { ...S, async putRows(rows, opts) {
    const r = await S.putRows(rows, opts);
    return rows.tasks?.some((x) => x.id === kid.id) ? { ...r, rejected: [...r.rejected, { kind: 'tasks', id: kid.id }] } : r;
  } };
  const r = await B.restore(store, doc, { overwrite: true });
  assert.deepEqual([r.failed, r.stats.tasks.change, r.copied], [['task non accettati dal server: 1'], 1, 0], 'nei conti resta la madre, che è tornata');
});
test('task rimasto senza un posto fra le due fasi: l\'esito lo dice una volta', async () => {
  const copy = await copyOf({ gone: true }), { take, others } = neighbour(copy.author);
  const r = await B.restore(device(copy.author), copy.doc, { onStep: (step) => {
    bothTaken(copy, take)(step);
    if (step.startsWith('Ripristino progetti')) for (let n = 1; n <= 8; n++) take('tasks', nthId(copy.author, copy.t.id, n));
  } });
  await others();
  assert.deepEqual(r.failed, ['task senza un posto libero: 1', 'commenti senza un task modificabile: 1', 'allegati senza un task modificabile: 1']);
  assert.deepEqual([r.copied, r.stats.tasks.add], [1, copy.doc.tasks.length - 1]);
});

test('commenti e allegati di un task rifiutato non partono, e l\'esito li conta una volta', async () => {
  const anna = newcomer('anna'), bea = newcomer('bea'), A = device(anna), S = device(bea);
  const p = A.saveProject({ name: 'Riservato progetto' });
  const [t, other] = ['Riservato task', 'Riservato altro'].map((title) => A.saveTask({ title, project_id: p.id }));
  await A.syncAll();
  db.shareProject(anna, p.id, bea, 'admin');
  const gone = [t, other].flatMap(({ id }) => [['deleteComment', db.addComment(bea, id, 'Riservato commento').id], ['deleteAttachment', attach(bea, id, 'Riservato.txt', Buffer.from('Riservato')).id]]);
  const doc = await B.read((await B.exportAll(S)).blob);
  for (const [fn, id] of gone) db[fn](id);
  db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  // Fra il controllo e la scrittura il progetto diventa di sola lettura per il
  // tempo dell'invio: il task è rifiutato, l'altro è rimasto com'era.
  const sent = [];
  const store = { ...S,
    async putRows(rows, opts) {
      if (rows.tasks?.length) db.shareProject(anna, p.id, bea, 'read');
      try { return await S.putRows(rows, opts); } finally { db.shareProject(anna, p.id, bea, 'admin'); }
    },
    api(route, opts) { if (route === '/api/backup/comments') sent.push(...opts.body.comments.map((c) => c.task_id)); return S.api(route, opts); },
    fetchRaw(route, opts) { sent.push(new URL(route, base).searchParams.get('task')); return S.fetchRaw(route, opts); } };
  const r = await B.restore(store, doc);
  assert.deepEqual(sent, [other.id, other.id]);
  assert.deepEqual([r.comments, r.attachments], [1, 1]);
  assert.deepEqual(r.failed, ['commenti senza un task modificabile: 1', 'allegati senza un task modificabile: 1', 'task non accettati dal server: 1']);
});

// Un ripristino fermato dalla rete al primo invio con righe di quel tipo.
async function interrupted(t, kind) {
  const copy = await copyOf({ gone: true }), net = { down: true };
  net.sent = network(t, (url, body, pass) => (net.down && body[kind].length ? offline() : pass()));
  const S = device(copy.author);
  await assert.rejects(B.restore(S, copy.doc));
  assert.ok(S.snapshot().dirty[kind][kind === 'projects' ? copy.p.id : copy.t.id], 'preparazione: la riga è ancora in coda');
  return { net, copy, S, bea: copy.author, ...neighbour(copy.author) };
}
const mineBy = (uid, kind, name) => db.raw.prepare(`SELECT * FROM ${kind} WHERE user_id = ? AND deleted = 0 AND ${kind === 'projects' ? 'name' : 'title'} = ?`).all(uid, name);

test('ripristino interrotto, id del progetto occupato, Kanban toccato e task nuovo dentro', async (t) => {
  const { net, copy, S, bea, take, others } = await interrupted(t, 'projects');
  take('projects', copy.p.id);
  await pause();
  const column = S.saveSection({ project_id: copy.p.id, name: 'Riservata colonna' });
  S.saveTask({ title: 'Riservato aggiunto', project_id: copy.p.id, section_id: column.id });
  S.setPrefs((x) => { x.fav = [copy.p.id]; });
  net.down = false;
  await S.syncAll();
  await others();
  const [p, ...more] = mineBy(bea, 'projects', 'Riservato progetto');
  assert.equal(more.length, 0);
  assert.equal(inDb('sections', column.id).project_id, p.id);
  assert.deepEqual(mineBy(bea, 'tasks', 'Riservato aggiunto').map((x) => [x.project_id, x.section_id]), [[p.id, column.id]]);
  assert.deepEqual(mineBy(bea, 'projects', 'Riservato sottoprogetto').map((x) => x.parent_id), [p.id]);
  assert.deepEqual(db.projectPrefs(bea).fav, [p.id]);
  assert.deepEqual(queued(S), []);
  // Ripetuto, finisce quello che mancava senza doppioni.
  assert.deepEqual((await B.restore(S, copy.doc)).failed, []);
  assert.deepEqual(howMany(S), howMany(copy.A).map((n, i) => n + (i === 1)));
  await others();
});

for (const relinked of [false, true]) {
  test(`ripristino interrotto, id del task occupato, riga modificata dall'utente${relinked ? ', scollegando e ricollegando' : ''}`, async (t) => {
    const { net, copy, S, bea, take, others } = await interrupted(t, 'tasks');
    take('tasks', copy.t.id);
    await pause();
    S.saveTask({ id: copy.t.id, notes: 'Riservata nota scritta dopo' });
    if (relinked) { S.setServer(null); connect(S, bea); }
    net.down = false;
    await S.syncAll();
    await others();
    const p = mineBy(bea, 'projects', 'Riservato progetto')[0], [task, ...more] = mineBy(bea, 'tasks', 'Riservato task');
    assert.deepEqual([task?.notes, task?.project_id, more.length], ['Riservata nota scritta dopo', p.id, 0]);
    assert.deepEqual(mineBy(bea, 'tasks', 'Riservato figlio').map((x) => x.parent_id), [task.id]);
    assert.deepEqual(mineBy(bea, 'tasks', 'Riservato seguito').map((x) => JSON.parse(x.deps)), [[task.id]]);
    assert.deepEqual(queued(S), []);
    assert.deepEqual((await B.restore(S, copy.doc)).failed, []);
    assert.deepEqual(howMany(S), howMany(copy.A));
    assert.equal(inDb('tasks', task.id).notes, 'Riservata nota scritta dopo');
    await others();
  });
}

for (const [age, shift] of [['più recente', 60000], ['più vecchia', -60000]]) {
  test(`ripristino interrotto, task toccato e un progetto ancora in coda, id del task occupato, riga dell'altro ${age}`, async (t) => {
    const { net, copy, S, bea, take, others } = await interrupted(t, 'tasks');
    S.saveTask({ id: copy.t.id, notes: 'Riservata nota scritta dopo' });
    S.saveProject({ name: 'Riservato altro progetto' });
    take('tasks', copy.t.id, { updated_at: Date.now() + shift });
    net.down = false;
    net.sent.length = 0;
    await S.syncAll();
    assert.deepEqual([net.sent[0].projects.length, net.sent[0].tasks.length], [1, 0], 'preparazione: prima parte solo il progetto');
    await others();
    assert.deepEqual(mineBy(bea, 'tasks', 'Riservato task').map((x) => x.notes), ['Riservata nota scritta dopo']);
    assert.equal(S.task(copy.t.id).title, 'Di Bob');
    const fresh = device(bea);
    await fresh.syncAll();
    assert.deepEqual(shape(S), shape(fresh));
    assert.deepEqual(queued(S), []);
  });
}

test('dipendenza di un task già accettato', async (t) => {
  const bea = newcomer('bea'), { take, others } = neighbour(bea), id = crypto.randomUUID();
  // Le note spezzano l'invio a 4 MB: chi dipende parte prima.
  network(t, async (url, body, pass) => { const res = await pass(); if (body.tasks.some((x) => x.id === a.id) && !inDb('tasks', id)) take('tasks', id); return res; });
  const S = device(bea), notes = 'Riservate note '.repeat(170000);
  const a = S.saveTask({ title: 'Riservato seguito', notes, deps: [id] });
  S.saveTask({ id, title: 'Riservato primo', notes });
  await S.syncAll();
  await others();
  const [first] = mineBy(bea, 'tasks', 'Riservato primo');
  assert.ok(first, 'il task arriva sul server');
  assert.deepEqual(JSON.parse(inDb('tasks', a.id).deps), [first.id]);
  assert.deepEqual([...S.task(a.id).deps], [first.id]);
  assert.deepEqual(queued(S), []);
});

test('un mio task già nel progetto dell\'altro ci resta', async (t) => {
  const bea = newcomer('bea'), { take } = neighbour(bea), sent = network(t), S = device(bea);
  // Due invii: con la risposta del primo arriva il task scritto dal browser.
  const description = 'x'.repeat(2.5e6);
  S.saveProject({ name: 'Primo', description });
  const p = S.saveProject({ name: 'Secondo', description });
  S.saveProject({ id: p.id, name: 'Secondo, toccato' });
  take('projects', p.id);
  const web = device(bea);
  await web.syncAll();
  const mine = web.saveTask({ title: 'Scritto dal browser', project_id: p.id });
  await web.syncAll();
  sent.length = 0;
  await S.syncAll();
  assert.equal(sent[0].projects.length, 1, 'preparazione: il secondo progetto parte dopo');
  assert.equal(inDb('tasks', mine.id).project_id, p.id);
  assert.equal(S.task(mine.id).project_id, p.id);
  assert.deepEqual(queued(S), []);
});

test('sync semplice con id occupato: si rimanda subito, ma non se nel frattempo si scollega', async (t) => {
  const bea = newcomer('bea'), { take, others } = neighbour(bea);
  let hold = null;
  network(t, async (url, body, pass) => { const res = await pass(); if (hold) { hold.arrived.open(); await hold.go.wait; } return res; });
  const phone = () => {
    const now = [], S = device(bea, Infinity, (fn, ms) => { if (!ms) now.push(fn); return 0; }), x = S.saveTask({ title: 'Riservato task' });
    take('tasks', x.id);
    return { S, now };
  };
  const one = phone();
  await one.S.sync();
  await others();
  assert.equal(one.now.length, 1, 'un rilancio immediato');
  await one.now[0]();
  assert.equal(mineBy(bea, 'tasks', 'Riservato task').length, 1);
  assert.deepEqual(queued(one.S), []);
  hold = { arrived: gate(), go: gate() };
  const two = phone(), run = two.S.sync();
  await hold.arrived.wait;
  two.S.setServer(null);
  hold.go.open();
  await run;
  assert.deepEqual([two.now.length, two.S.task(Object.keys(two.S.snapshot().dirty.tasks)[0])?.title], [0, 'Riservato task']);
  hold = null;
  await others();
});

test('id cambiato due volte nella stessa attesa: syncAll dà l\'ultimo', async (t) => {
  const bea = newcomer('bea'), { take, others } = neighbour(bea);
  let again = true;
  network(t, async (url, body, pass) => {
    const res = await pass(), { taken } = await res.clone().json();
    if (taken && again) { again = false; take('tasks', taken[0].to); }
    return res;
  });
  const S = device(bea), { id } = S.saveTask({ title: 'Riservato task' });
  take('tasks', id);
  const done = await S.syncAll();
  await others();
  assert.deepEqual(mineBy(bea, 'tasks', 'Riservato task').map((r) => r.id), [nthId(bea, id, 2)]);
  assert.equal(done.moved[id], nthId(bea, id, 2));
});

for (const [what, kind, pick, name] of [['progetto', 'projects', 'p', 'progetti'], ['sezione', 'sections', 'sec', 'sezioni'], ['task', 'tasks', 't', 'task'], ['evento', 'events', 'e', 'eventi'], ['evento di un calendario esterno', 'events', 'ext', 'eventi']]) {
  test(`otto sostitutivi occupati, ${what}: non ha un posto, e l'esito lo dice`, async () => {
    const copy = await copyOf(), bea = newcomer('bea'), { take, others } = neighbour(bea);
    for (let n = 1; n <= 8; n++) take(kind, nthId(bea, copy[pick].id, n));
    const S = device(bea), before = { ...inDb(kind, copy[pick].id), rev: null };
    assert.equal((await B.check(S, copy.doc)).here.ids[copy[pick].id], null);
    const { failed } = await B.restore(S, copy.doc, { overwrite: true });
    assert.ok(failed.some((x) => x.includes(name) && /senza un posto libero/.test(x) && x.includes('1')), JSON.stringify(failed));
    assert.deepEqual({ ...inDb(kind, copy[pick].id), rev: null }, before);
    await others();
    // Il resto torna, senza il legame con quello che manca.
    const X = device(bea);
    await X.syncAll();
    assert.deepEqual(howMany(X), howMany(copy.A).map((n, i) => n - (B.KINDS.filter((k) => k !== 'sections')[i] === kind)));
    assert.doesNotMatch(JSON.stringify(reserved(X)), /"\?/, 'nessun riferimento a righe che non ci sono');
  });

  test(`sostitutivo occupato, poi occupato anche il secondo in scrittura, ${what}: vale il terzo`, async () => {
    const copy = await copyOf(), bea = newcomer('bea'), { take, others } = neighbour(bea), id = copy[pick].id;
    take(kind, nthId(bea, id, 1));
    const S = device(bea);
    const first = await B.restore(S, copy.doc, { onStep: (step) => { if (step.startsWith('Ripristino progetti')) take(kind, nthId(bea, id, 2)); } });
    await others();
    await whole(bea, copy);
    assert.equal(inDb(kind, nthId(bea, id, 3))?.user_id, bea);
    assert.deepEqual(first.failed, []);
    assert.deepEqual((await B.restore(S, copy.doc)).failed, []);
    await whole(bea, copy);
  });
}

test('commento e allegato con un id già usato su un altro task', async () => {
  const copy = await copyOf(), bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea), T = device(bob);
  const other = crypto.randomUUID();
  writes(bob, { tasks: [{ id: other, project_id: hall }] });
  await T.api('/api/backup/comments', { body: { comments: [{ id: nextId(bea, copy.comment.id), task_id: other, body: 'Di Bob', mine: true }] } });
  await T.fetchRaw(`/api/backup/attachments/${nextId(bea, copy.file.id)}?task=${other}&name=di-bob.txt`, { method: 'POST', body: 'Di Bob' });
  for (let turn = 1; turn <= 2; turn++) {
    const { failed } = await B.restore(S, copy.doc);
    await whole(bea, copy);
    assert.deepEqual(failed, [], `giro ${turn}`);
    assert.deepEqual([db.listComments(other).map((c) => c.body), db.listAttachments(other).map((a) => a.name)], [['Di Bob'], ['di-bob.txt']]);
  }
});

test('tabella d\'identità: progetto, task ed evento per ogni riga', async () => {
  const anna = newcomer('autrice'), bea = newcomer('bea'), { bob, take } = neighbour(bea), A = device(anna), O = device(bob);
  const set = (S) => { const p = S.saveProject({ name: 'P' }); return [p.id, S.saveTask({ title: 'T', project_id: p.id }).id, S.saveEvent({ title: 'E', project_id: p.id }).id]; };
  const drop = (ids) => ['projects', 'tasks', 'events'].forEach((k, i) => db.raw.prepare(`DELETE FROM ${k} WHERE id = ?`).run(ids[i]));
  const missing = set(A), mine = set(A), author = set(A), taken = set(A), hidden = set(A), shared = set(O), unseen = set(O);
  await A.syncAll();
  await O.syncAll();
  for (const [p] of [shared, unseen]) db.shareProject(bob, p, anna, 'write');
  const doc = await B.read((await B.exportAll(A)).blob);
  assert.equal(projectsIn(doc).length, 7, 'preparazione: tutto nella copia');
  drop(missing);
  drop(mine);
  writes(bea, { projects: [{ id: mine[0] }] });
  writes(bea, { tasks: [{ id: mine[1], project_id: mine[0] }], events: [{ id: mine[2], project_id: mine[0] }] });
  db.shareProject(anna, author[0], bea, 'write');
  drop(taken);
  take('projects', taken[0]);
  take('tasks', taken[1], { project_id: taken[0] });
  take('events', taken[2], { project_id: taken[0] });
  db.shareProject(bob, shared[0], bea, 'write');
  const { ids } = (await B.check(device(bea), doc)).here;
  const got = (list) => list.map((id) => ids[id] ?? id), changed = (list) => list.map((id) => nextId(bea, id));
  assert.deepEqual(got(missing), missing, 'non c\'è');
  assert.deepEqual(got(mine), mine, 'è mio');
  assert.deepEqual(got(author), author, 'dell\'autore: è dello stesso autore e lo vedo');
  assert.deepEqual(got(shared), shared, 'di altri: lo vedo');
  assert.deepEqual(got(hidden), changed(hidden), 'dell\'autore: non lo vedo');
  assert.deepEqual(got(unseen), changed(unseen), 'di altri: non lo vedo');
  assert.deepEqual(got(taken), changed(taken), 'dell\'autore: è di un\'altra persona');
});

for (const [how, vanish] of [
  ['eliminato', (S, pid) => S.deleteProject(pid)],
  ['svuotato dal cestino', (S, pid) => { S.saveProject({ id: pid, trashed_at: Date.now() - 31 * 86400000 }); }],
]) test(`progetto condiviso ${how}, task di un altro dentro, due ripristini`, async () => {
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), O = device(bob);
  const p = A.saveProject({ name: 'Condiviso' });
  A.saveTask({ title: 'Di Anna', project_id: p.id });
  await A.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  O.saveTask({ title: 'Di Bob', project_id: p.id });
  O.saveEvent({ title: 'Evento di Bob', project_id: p.id });
  await O.syncAll();
  const doc = await B.read((await B.exportAll(A)).blob);
  vanish(A, p.id);
  await A.syncAll();
  db.purgeTrash();
  const answers = [];
  for (let turn = 1; turn <= 2; turn++) {
    answers.push((await B.check(A, doc)).here.ids);
    assert.deepEqual((await B.restore(A, doc)).failed, [], `giro ${turn}`);
    answers.push((await B.check(A, doc)).here.ids);
    const X = device(anna);
    await X.syncAll();
    assert.deepEqual(count(X), { projects: 1, tasks: 2, events: 1, alarms: 0 }, `giro ${turn}`);
  }
  for (const x of answers) assert.deepEqual(x, answers[0], 'la risposta del controllo non cambia per effetto del ripristino');
});

// La copia di Bea con un progetto di Anna, condiviso con lei. gone: sul server
// quelle righe non ci sono più.
async function fromAnna(bea, { gone = true, bob = null } = {}) {
  const anna = newcomer('anna'), A = device(anna), S = device(bea);
  const p = A.saveProject({ name: 'Riservato progetto' }), t = A.saveTask({ title: 'Riservato task', notes: 'Riservate note', project_id: p.id });
  const e = A.saveEvent({ title: 'Riservato evento', project_id: p.id }), other = bob && A.saveProject({ name: 'Riservato, anche di Bob' });
  await A.syncAll();
  db.shareProject(anna, p.id, bea, 'admin');
  if (bob) for (const uid of [bea, bob]) db.shareProject(anna, other.id, uid, 'admin');
  const comment = db.addComment(anna, t.id, 'Riservato commento'), file = attach(anna, t.id, 'Riservato.txt', Buffer.from('Riservato'));
  const { blob } = await B.exportAll(S), doc = await B.read(blob);
  if (gone) {
    db.deleteComment(comment.id);
    db.deleteAttachment(file.id);
    for (const x of [p, other]) if (x) db.raw.prepare('DELETE FROM project_members WHERE project_id = ?').run(x.id);
    for (const k of B.KINDS) db.raw.prepare(`DELETE FROM ${k} WHERE user_id = ?`).run(anna);
  }
  return { anna, A, S, p, t, e, blob, doc };
}
// Bea ritrova tutto una volta sola, in righe sue.
async function hers(bea) {
  const X = device(bea);
  await X.syncAll();
  const [p, t, e] = [['projects', 'Riservato progetto'], ['tasks', 'Riservato task'], ['events', 'Riservato evento']].map(([k, name]) => {
    const rows = live(X, k).filter((r) => (r.name ?? r.title) === name);
    assert.deepEqual(rows.map((r) => inDb(k, r.id).user_id), [bea], `${name}: una volta sola, ed è di Bea`);
    return rows[0];
  });
  assert.deepEqual([t.project_id, e.project_id, t.notes], [p.id, p.id, 'Riservate note']);
  assert.deepEqual([db.listComments(t.id).map((c) => c.body), db.listAttachments(t.id).map((a) => a.name)], [['Riservato commento'], ['Riservato.txt']]);
}
for (const overwrite of [false, true]) for (const [what, seize, known] of [
  ['progetto', (x, take) => take('projects', x.p.id)],
  ['task', (x, take) => take('tasks', x.t.id)],
  ['progetto e, dentro, il task e l\'evento', (x, take) => { take('projects', x.p.id); take('tasks', x.t.id, { project_id: x.p.id }); take('events', x.e.id, { project_id: x.p.id }); }],
  ['progetto e task, l\'altro è fra le persone della copia', (x, take) => { take('projects', x.p.id); take('tasks', x.t.id, { project_id: x.p.id }); }, true],
]) test(`era di un altro e qui è di un terzo: ${what}, ${overwrite ? 'con' : 'senza'} «Riporta»`, async () => {
  const bea = newcomer('bea'), before = known && neighbour(bea), x = await fromAnna(bea, { bob: before?.bob }), { bob, take, others } = before || neighbour(bea);
  if (known) db.shareProject(bob, before.hall, bea, 'admin');
  assert.equal(x.doc.people.some((u) => u.id === bob), !!known, 'preparazione: chi c\'è nella copia');
  seize(x, take);
  const S = device(bea);
  for (const copied of [true, false]) {
    const r = await B.restore(S, x.doc, { overwrite });
    await others();
    await hers(bea);
    assert.deepEqual([r.copied > 0, r.failed], [copied, []]);
  }
});

test('era di un altro ed è ancora suo: vale l\'originale, nessun doppione', async () => {
  const bea = newcomer('bea'), bob = newcomer('bob'), x = await fromAnna(bea, { gone: false }), O = device(bob);
  db.shareProject(x.anna, x.p.id, bob, 'write');
  await O.syncAll();
  O.saveTask({ title: 'Di Bob', project_id: x.p.id });
  await O.syncAll();
  const full = await B.exportAll(x.S), docs = [x.doc, await B.read(full.blob), await B.read((await B.exportAll(x.S, { extras: false })).blob)];
  for (const doc of docs) for (const overwrite of [false, true]) {
    const r = await B.restore(x.S, doc, { overwrite });
    assert.deepEqual([r.copied, r.failed, (await B.check(x.S, doc)).here.ids], [0, [], {}]);
    assert.deepEqual(count(x.S), { projects: 1, tasks: 2, events: 1, alarms: 0 });
  }
});

test('la copia dice di chi era un progetto altrui, anche passando da un dispositivo senza server', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), { username } = db.personOf(x.anna);
  assert.equal(projectsIn(x.doc)[0].theirs, username);
  assert.ok(x.doc.people.some((u) => u.username === username));
  const X = device();
  await B.restore(X, x.doc);
  const again = await B.read((await B.exportAll(X)).blob);
  assert.equal(projectsIn(again)[0].theirs, username);
  assert.deepEqual((await B.check(device(bea), again)).here.ids, {});
  // Un nome utente cambiato non rimanda il progetto ai dispositivi: vale quello del server.
  db.updateUser(x.anna, { username: `${username}-nuovo` }, { admin: true });
  assert.equal(projectsIn(await B.read((await B.exportAll(x.S)).blob))[0].theirs, `${username}-nuovo`);
});

// Bob crea un sottoprogetto nel progetto di Anna: lei ne ha il ruolo di
// proprietaria, ma la riga è di Bob.
async function subOfBob() {
  const anna = newcomer('anna'), bob = newcomer('bob'), A = device(anna), O = device(bob);
  const p = A.saveProject({ name: 'Di Anna' });
  await A.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  const q = O.saveProject({ name: 'Sotto, di Bob', parent_id: p.id });
  O.saveTask({ title: 'Di Bob', project_id: q.id });
  await O.syncAll();
  await A.syncAll();
  const t = A.saveTask({ title: 'Di Anna', project_id: q.id });
  await A.syncAll();
  assert.deepEqual([A.project(q.id).role, inDb('projects', q.id).user_id], ['owner', bob], 'preparazione');
  return { anna, bob, A, p, q, t };
}
for (const overwrite of [false, true]) test(`sottoprogetto creato da un altro nel mio progetto, ${overwrite ? 'con' : 'senza'} «Riporta»: resta uno`, async () => {
  const { anna, A, q, t } = await subOfBob();
  const docs = [await B.read((await B.exportAll(A)).blob), await B.read((await B.exportAll(A, { extras: false })).blob)];
  A.saveProject({ id: q.id, description: 'Scritta dopo' });
  A.saveTask({ id: t.id, notes: 'Scritte dopo' });
  await A.syncAll();
  for (const doc of docs) {
    const r = await B.restore(A, doc, { overwrite }), X = device(anna);
    await X.syncAll();
    assert.deepEqual([r.copied, r.failed, r.stats.projects.locked, r.stats.tasks.locked], [0, [], 0, 0]);
    assert.deepEqual(count(X), { projects: 2, tasks: 2, events: 0, alarms: 0 });
    assert.equal(inDb('tasks', t.id).project_id, q.id);
    assert.equal(inDb('projects', q.id).description, overwrite ? null : 'Scritta dopo');
    assert.deepEqual((await B.check(X, doc)).here.ids, {});
  }
});
test('sottoprogetto creato da un altro nel mio progetto, eliminato con il progetto: con «Riporta» torna una volta sola, con i suoi task', async () => {
  const { anna, A, p } = await subOfBob(), doc = await B.read((await B.exportAll(A)).blob);
  A.deleteProject(p.id);
  await A.syncAll();
  assert.equal(count(A).projects, 0, 'preparazione');
  for (let n = 0; n < 2; n++) {
    const r = await B.restore(A, doc, { overwrite: true }), X = device(anna);
    await X.syncAll();
    assert.deepEqual([r.failed, r.stats.projects.locked, r.stats.tasks.locked], [[], 0, 0]);
    assert.deepEqual(count(X), { projects: 2, tasks: 2, events: 0, alarms: 0 });
    const sub = X.projects().find((x) => x.name === 'Sotto, di Bob');
    assert.equal(sub.parent_id, p.id);
    assert.ok(X.owns(sub)); // quello di Bob non lo vedo più: questa è una copia mia
    assert.deepEqual(live(X, 'tasks').map((x) => x.project_id), [sub.id, sub.id]);
  }
});
test('sottoprogetto creato da un altro nel mio progetto: non lo elimino, e «Riporta» non lo toglie dal cestino di chi è', async () => {
  const { anna, bob, A, q, t } = await subOfBob(), doc = await B.read((await B.exportAll(A)).blob), O = device(bob);
  A.deleteProject(q.id);
  assert.deepEqual([queued(A), A.owns(A.project(q.id))], [[], false]);
  A.saveTask({ id: t.id, title: 'Cambiato' });
  await A.syncAll();
  await O.syncAll();
  O.trashProject(q.id, true);
  await O.syncAll();
  await A.syncAll();
  const { trashed_at } = inDb('projects', q.id);
  assert.ok(trashed_at, 'preparazione');
  const r = await B.restore(A, doc, { overwrite: true }), X = device(anna);
  await X.syncAll();
  assert.deepEqual([r.failed, r.stats.projects.locked, r.stats.tasks.locked], [[], 0, 0]);
  const p = inDb('projects', q.id);
  assert.deepEqual([p.user_id, p.deleted, p.trashed_at, inDb('tasks', t.id).title], [bob, 0, trashed_at, 'Di Anna']);
  for (const S of [A, X]) assert.deepEqual([S.project(q.id).trashed_at, live(S, 'projects').length], [trashed_at, 2]);
});
test('sottoprogetto creato da un altro nel mio progetto, copia su un dispositivo senza server: si modifica e resta di chi era', async () => {
  const { anna, bob, A, q, t } = await subOfBob(), doc = await B.read((await B.exportAll(A)).blob), X = device();
  for (const overwrite of [false, true]) {
    const { stats } = await B.restore(X, doc, { overwrite });
    assert.deepEqual([stats.projects.locked, stats.tasks.locked], [0, 0]);
    assert.deepEqual(count(X), { projects: 2, tasks: 2, events: 0, alarms: 0 });
  }
  assert.ok(X.owns(X.project(q.id)));
  X.saveProject({ id: q.id, name: 'Cambiato' });
  X.saveTask({ id: t.id, title: 'Cambiato' });
  assert.deepEqual([X.project(q.id).name, X.task(t.id).title], ['Cambiato', 'Cambiato']);
  const again = await B.read((await B.exportAll(X)).blob);
  assert.deepEqual(again.projects.map((r) => r.theirs), again.projects.map((r) => (r.id === q.id ? db.personOf(bob).username : undefined)));
  assert.deepEqual((await B.check(device(anna), again)).here.ids, {});
});

test('la copia non dice di chi era: una copia mia, dichiarata', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false });
  const files = await B.unpack(x.blob), json = JSON.parse(await (await files.get('raptor.json')()).text());
  const before = { ...inDb('tasks', x.t.id) };
  for (const owner of [undefined, '', 7]) {
    projectsIn(json)[0].owner = owner;
    const parts = [{ name: 'raptor.json', data: JSON.stringify(json) }];
    for (const [name, get] of files) if (name !== 'raptor.json') parts.push({ name, data: await get() });
    const doc = await B.read(await B.pack(parts)), r = await B.restore(x.S, doc, { overwrite: true });
    assert.deepEqual([r.copied, r.failed], [owner === undefined ? 3 : 0, []], 'al primo giro nasce la copia, poi si ritrova quella');
    assert.deepEqual(count(x.S), { projects: 2, tasks: 2, events: 2, alarms: 0 });
    assert.deepEqual({ ...inDb('tasks', x.t.id) }, before);
  }
});

test('era di un altro ed è passato a un terzo: una copia mia, dichiarata', async () => {
  const bea = newcomer('bea'), bob = newcomer('bob'), x = await fromAnna(bea, { gone: false });
  db.shareProject(x.anna, x.p.id, bob, 'admin');
  db.raw.prepare('UPDATE project_members SET added_at = 1 WHERE project_id = ? AND user_id = ?').run(x.p.id, bob);
  db.deleteUser(x.anna);
  assert.equal(inDb('projects', x.p.id).user_id, bob, 'preparazione: il progetto è passato a Bob');
  const rows = () => JSON.stringify([inDb('projects', x.p.id), inDb('tasks', x.t.id), inDb('events', x.e.id), db.listComments(x.t.id)]), before = rows(), S = device(bea);
  for (const copied of [3, 0]) {
    const r = await B.restore(S, x.doc, { overwrite: true });
    assert.deepEqual([r.copied, r.failed, rows() === before], [copied, [], true]);
    assert.deepEqual(count(S), { projects: 2, tasks: 2, events: 2, alarms: 0 });
  }
});

// Chi esce da un progetto lascia lì quello che ha creato (ADR 0012).
test('mio task in un progetto altrui da cui sono uscita: resta al proprietario, e dalla copia ne torna uno mio', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  await S.syncAll();
  const t = S.saveTask({ title: 'Mio', project_id: hall }), e = S.saveEvent({ title: 'Mio', project_id: hall });
  await S.syncAll();
  const doc = await B.read((await B.exportAll(S)).blob);
  db.unshareProject(hall, bea);
  await S.syncAll();
  const after = await B.read((await B.exportAll(S)).blob), his = () => [inDb('tasks', t.id), inDb('events', e.id)], before = his();
  assert.deepEqual([projectsIn(after).length, after.tasks.length, after.events.length], [0, 0, 0]);
  assert.deepEqual(before.map((x) => x.user_id), [bob, bob]);
  for (let turn = 1; turn <= 2; turn++) {
    assert.deepEqual((await B.restore(S, doc, { overwrite: true })).failed, []);
    const X = await fresh(bea);
    for (const kind of ['tasks', 'events']) assert.deepEqual(live(X, kind).map((x) => [x.title, [t.id, e.id].includes(x.id)]), [['Mio', false]], `giro ${turn}`);
    assert.deepEqual(his(), before, `giro ${turn}: quelli di Bob restano com'erano`);
  }
});

const ROLES = [['admin', ''], ['write', ', condiviso in scrittura']];
for (const [role, label] of ROLES) test(`copia di un'altra persona in un progetto condiviso, coi task di tutti: nessun doppione${label}`, async () => {
  const anna = newcomer('autrice'), bea = newcomer('bea'), bob = newcomer('bob'), A = device(anna), O = device(bob), S = device(bea);
  const p = A.saveProject({ name: 'Comune' });
  A.saveTask({ title: 'Di Anna', project_id: p.id });
  await A.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  db.shareProject(anna, p.id, bea, role);
  await O.syncAll();
  O.saveTask({ title: 'Di Bob', project_id: p.id });
  O.saveEvent({ title: 'Evento di Bob', project_id: p.id });
  await O.syncAll();
  const doc = await B.read((await B.exportAll(A)).blob);
  for (const overwrite of [false, true]) {
    assert.deepEqual((await B.restore(S, doc, { overwrite })).failed, []);
    assert.deepEqual(count(S), { projects: 1, tasks: 2, events: 1, alarms: 0 });
    const box = doc.projects.find((p) => p.inbox_project).id; // il suo In arrivo non è il mio
    assert.deepEqual(Object.keys((await B.check(S, doc)).here.ids), [box]);
  }
});

test('task di un altro spostato fra due miei progetti: una copia mia, dichiarata', async () => {
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), O = device(bob);
  const from = A.saveProject({ name: 'Da qui' }), into = A.saveProject({ name: 'A qui' });
  await A.syncAll();
  for (const p of [from, into]) db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  const t = O.saveTask({ title: 'Di Bob', project_id: from.id });
  await O.syncAll();
  const doc = await B.read((await B.exportAll(A)).blob);
  O.saveTask({ id: t.id, project_id: into.id, notes: 'Scritto dopo' });
  await O.syncAll();
  const before = { ...inDb('tasks', t.id), rev: null };
  for (const [turn, copied] of [[1, 1], [2, 0]]) {
    const r = await B.restore(A, doc, { overwrite: true });
    assert.deepEqual({ ...inDb('tasks', t.id), rev: null }, before, `giro ${turn}: l'originale resta com'era`);
    assert.deepEqual(live(A, 'tasks').map((x) => [x.title, x.project_id]).sort(), [['Di Bob', from.id], ['Di Bob', into.id]].sort());
    assert.deepEqual([r.copied, r.failed], [copied, []], `giro ${turn}`);
  }
});

test('progetto passato a un altro proprietario: una copia mia, dichiarata', async () => {
  const name = `eredita-${++guests}`, old = user(name), bob = newcomer('bob'), A = device(old);
  const p = A.saveProject({ name: 'Passato' });
  A.saveTask({ title: 'Dentro', project_id: p.id });
  await A.syncAll();
  db.shareProject(old, p.id, bob, 'write');
  const doc = await B.read((await B.exportAll(A)).blob);
  db.deleteUser(old);
  const anna = user(name), S = device(anna), rows = () => JSON.stringify([inDb('projects', p.id), db.raw.prepare('SELECT * FROM tasks WHERE project_id = ?').all(p.id)]);
  assert.equal(inDb('projects', p.id).user_id, bob, 'preparazione: il progetto è passato a Bob');
  const before = rows(), copied = [];
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(S, doc);
    copied.push(r.copied);
    assert.deepEqual([r.failed, count(S)], [[], { projects: 1, tasks: 1, events: 0, alarms: 0 }], `giro ${turn}`);
    assert.equal(rows(), before);
  }
  assert.deepEqual(copied, [2, 0]);
});

// Un progetto condiviso tolto, ripristinato come mio e poi condiviso di nuovo:
// sul dispositivo ci sono l'originale e la copia, ognuno con le sue note.
async function twice(role = 'admin') {
  const owner = newcomer('proprietario'), uid = newcomer('ospite'), O = device(owner), S = device(uid);
  const p = O.saveProject({ name: 'Comune' }), t = O.saveTask({ title: 'Task', notes: 'Note del proprietario', project_id: p.id });
  await O.syncAll();
  db.shareProject(owner, p.id, uid, role);
  const first = await B.read((await B.exportAll(S)).blob);
  db.unshareProject(p.id, uid);
  await B.restore(S, first);
  const [copy] = live(S, 'tasks');
  assert.notEqual(copy.id, t.id, 'preparazione: la copia ha un id suo');
  S.saveTask({ id: copy.id, notes: 'Note mie' });
  await S.syncAll();
  db.shareProject(owner, p.id, uid, role);
  await S.syncAll();
  const both = await B.read((await B.exportAll(S)).blob);
  assert.equal(both.tasks.length, 2, 'preparazione: nella copia ci sono tutti e due');
  return { uid, S, p, t, copy, first, both };
}

for (const [role, label] of ROLES) test(`accesso perso, riavuto, nuova copia con «Riporta»: le note di tutti e due restano${label}`, async () => {
  const { S, uid, t, copy, both } = await twice(role);
  const r = await B.restore(S, both, { overwrite: true });
  assert.deepEqual([inDb('tasks', t.id).notes, inDb('tasks', copy.id).notes], ['Note del proprietario', 'Note mie']);
  assert.deepEqual(r.failed, []);
  const X = device(uid);
  await X.syncAll();
  assert.deepEqual(count(X), { projects: 2, tasks: 2, events: 0, alarms: 0 });
});

test('copia con originale e sostitutivo, accesso di nuovo perso: due elementi distinti', async () => {
  const { S, uid, p, copy, both } = await twice();
  db.unshareProject(p.id, uid);
  for (let turn = 1; turn <= 2; turn++) {
    assert.deepEqual((await B.restore(S, both, { overwrite: true })).failed, []);
    const X = device(uid);
    await X.syncAll();
    assert.deepEqual(live(X, 'tasks').map((x) => x.notes).sort(), ['Note del proprietario', 'Note mie'], `giro ${turn}`);
    assert.equal(X.task(copy.id).notes, 'Note mie');
    assert.deepEqual(count(X), { projects: 2, tasks: 2, events: 0, alarms: 0 });
  }
});

for (const [role, label] of ROLES) test(`sostitutivo eliminato, originale visibile: vale l'originale${label}`, async () => {
  const { S, uid, t, copy, first } = await twice(role);
  S.deleteTask(copy.id);
  S.deleteProject(copy.project_id);
  await S.syncAll();
  assert.deepEqual((await B.restore(S, first)).failed, []);
  const X = device(uid);
  await X.syncAll();
  assert.deepEqual([live(X, 'tasks').map((x) => x.id), live(X, 'projects').length], [[t.id], 1]);
});

test('due elementi sullo stesso id: non si scrive nulla', async () => {
  const A = device(), S = device(newcomer('bea'));
  const [a, b] = ['Uno', 'Due'].map((title) => A.saveTask({ title }).id);
  const doc = await B.read((await B.exportAll(A)).blob);
  let written = 0;
  const store = { ...S,
    async api(route, opts) { const res = await S.api(route, opts); if (route === '/api/backup/check') res.ids = { [a]: 'stesso-posto-01', [b]: 'stesso-posto-01' }; return res; },
    putRows(...x) { written++; return S.putRows(...x); } };
  await assert.rejects(B.check(store, doc), /stesso posto/);
  await assert.rejects(B.restore(store, doc), /stesso posto/);
  assert.deepEqual([written, live(S, 'tasks').length], [0, 0]);
});

// Il primo controllo viene prima di ogni scrittura, l'ultimo dopo.
for (const [nth, unchanged] of [[1, true], [2, false]]) test(`due elementi sullo stesso id al controllo ${nth}: l'errore ${unchanged ? 'dice' : 'non dice'} che non è cambiato nulla`, async () => {
  const A = device(), S = device(newcomer('bea'));
  const [a, b] = ['Uno', 'Due'].map((title) => A.saveTask({ title }).id);
  const doc = await B.read((await B.exportAll(A)).blob);
  let calls = 0;
  const store = { ...S, async api(route, opts) { const res = await S.api(route, opts); if (route === '/api/backup/check' && ++calls === nth) res.ids = { [a]: 'stesso-posto-01', [b]: 'stesso-posto-01' }; return res; } };
  await assert.rejects(B.restore(store, doc), (e) => { assert.match(e.message, /stesso posto/); assert.deepEqual([/non è stato cambiato nulla/.test(e.message), !!e.unchanged], [unchanged, unchanged]); return true; });
  assert.equal(live(S, 'tasks').length, unchanged ? 0 : 2);
});

test('esportazione mentre un altro scrive di continuo dove non vedo', async () => {
  const S = device(newcomer('bea')), bob = newcomer('bob');
  S.saveTask({ title: 'Mio' });
  let reads = 0;
  const store = { ...S, api(route, opts) {
    if (/^\/api\/backup(\?|$)/.test(route)) { reads++; writes(bob, { tasks: [{ id: crypto.randomUUID() }] }); }
    return S.api(route, opts);
  } };
  const doc = await B.read((await B.exportAll(store)).blob);
  assert.deepEqual([reads, doc.tasks.length], [1, 1]);
});

test('check: oltre 100.000 elementi 413', async (t) => {
  const token = db.createDevice(newcomer('bea'), 'prova');
  const ask = async (body) => { const res = await fetch(base + '/api/backup/check', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body }); return [res.status, (await res.json()).error]; };
  // Appena sotto i 20 MB che il server accetta.
  const big = JSON.stringify({ format: B.FORMAT, projects: [], tasks: Array.from({ length: 435000 }, () => [crypto.randomUUID(), null]) });
  assert.ok(big.length > 19e6 && big.length < 20 * 2 ** 20, `preparazione: ${big.length} byte`);
  const from = Date.now(), [status, error] = await ask(big), ms = Date.now() - from;
  t.diagnostic(`${(big.length / 1e6).toFixed(1)} MB: ${status} in ${ms} ms`);
  assert.equal(status, 413);
  assert.match(error, /più di 100\.000 elementi/);
  assert.ok(ms < 1000, `${ms} ms`);
  // Il tetto vale per ogni elenco, e 100.000 ci stanno ancora.
  for (const k of [...B.KINDS, 'people', 'comments', 'attachments']) assert.equal((await ask(JSON.stringify({ format: B.FORMAT, [k]: Array(100001).fill(0) })))[0], 413, k);
  assert.equal((await ask(JSON.stringify({ format: B.FORMAT, tasks: Array(100000).fill(0) })))[0], 200);
});

test('check: 25.000 task e 20.000 commenti passano', async (t) => {
  const anna = newcomer('autrice'), S = device(newcomer('bea'));
  const tasks = Array.from({ length: 25000 }, () => ({ id: crypto.randomUUID(), project_id: null }));
  // Tutti già di un'altra persona: per ognuno serve un sostitutivo.
  for (const from of [0, 12500]) writes(anna, { tasks: tasks.slice(from, from + 12500) });
  await pause();
  const doc = { user: null, people: [], projects: [], sections: [], tasks, events: [], alarms: [], filters: [], attachments: [], comments: tasks.slice(0, 20000).map((x) => ({ id: crypto.randomUUID(), task_id: x.id })) };
  const store = { ...S, async api(route, opts) { const from = Date.now(), res = await S.api(route, opts); if (route === '/api/backup/check') t.diagnostic(`${Date.now() - from} ms`); return res; } };
  const { here } = await B.check(store, doc);
  assert.deepEqual([Object.keys(here.ids).length, here.absent.tasks.length, here.comments.length], [25000, 25000, 20000]);
});

// ── Copia: cosa si riscrive e cosa resta ────────────────────
const copied = async (S) => B.read((await B.exportAll(S)).blob);
// La copia notturna del server: la funzione resa rimette le righe di queste persone com'erano.
function night(...uids) {
  const mine = (t) => `IN (SELECT id FROM ${t} WHERE user_id IN (${uids}))`;
  const tables = [...[...B.KINDS, 'gone'].map((t) => [t, `user_id IN (${uids})`]),
    ['comments', `task_id ${mine('tasks')}`], ['attachments', `task_id ${mine('tasks')}`], ['project_members', `project_id ${mine('projects')}`]];
  const saved = tables.map(([t, where]) => db.raw.prepare(`SELECT * FROM ${t} WHERE ${where}`).all());
  return db.raw.transaction(() => {
    for (const [t, where] of [...tables].reverse()) db.raw.prepare(`DELETE FROM ${t} WHERE ${where}`).run();
    tables.forEach(([t], i) => { for (const r of saved[i]) db.raw.prepare(`INSERT INTO ${t} (${Object.keys(r)}) VALUES (${Object.keys(r).map((k) => '@' + k)})`).run(r); });
  });
}
const fresh = async (uid) => { const X = device(uid); await X.syncAll(); return X; };

for (const where of ['assente dal file', 'presente nel file', 'diversa da quella del file']) test(`progetto con la madre che non vedo, ${where}: con «Riporta» resta al suo posto`, async () => {
  const anna = newcomer('proprietaria'), bea = newcomer('admin'), carla = newcomer('collega'), A = device(anna), S = device(bea);
  const home = A.saveProject({ name: 'Madre' }), other = A.saveProject({ name: 'Altra madre' });
  const p = A.saveProject({ name: 'Nome della copia', parent_id: where.startsWith('diversa') ? other.id : home.id });
  await A.syncAll();
  db.shareProject(anna, home.id, carla, 'write');
  db.shareProject(anna, p.id, bea, 'admin');
  if (where.startsWith('presente')) db.shareProject(anna, home.id, bea, 'admin');
  if (where.startsWith('diversa')) db.shareProject(anna, other.id, bea, 'admin');
  const doc = await copied(S);
  assert.equal(doc.projects.some((x) => x.id === home.id), where.startsWith('presente'), 'preparazione: la madre nel file');
  db.unshareProject(home.id, bea);
  A.saveProject({ id: p.id, name: 'Nome di oggi', parent_id: home.id });
  await A.syncAll();
  for (const [turn, change] of [[1, 1], [2, 0]]) {
    const r = await B.restore(S, doc, { overwrite: true });
    assert.deepEqual([inDb('projects', p.id).parent_id, inDb('projects', p.id).name], [home.id, 'Nome della copia'], `giro ${turn}`);
    assert.equal((await fresh(carla)).project(p.id)?.name, 'Nome della copia', 'chi vede la madre vede ancora il progetto');
    assert.deepEqual([r.stats.projects.change, r.failed], [change, []], `giro ${turn}`);
  }
});

test('sottoprogetto condiviso in sola lettura e poi eliminato: torna mio, una volta sola, con i suoi task', async () => {
  const anna = newcomer('proprietaria'), bea = newcomer('lettrice'), A = device(anna), S = device(bea);
  const m = A.saveProject({ name: 'Casa' }), p = A.saveProject({ name: 'Bagno', parent_id: m.id });
  for (const title of ['Piastrelle', 'Rubinetto']) A.saveTask({ title, project_id: p.id });
  await A.syncAll();
  db.shareProject(anna, m.id, bea, 'read');
  await S.syncAll();
  const doc = await copied(S);
  A.destroyProject(p.id);
  await A.syncAll();
  const mother = inDb('projects', m.id);
  for (const add of [[1, 2], [0, 0]]) {
    const { stats } = (await B.check(S, doc)).preview(false), r = await B.restore(S, doc);
    assert.deepEqual([stats.projects.add, stats.tasks.add, r.failed], [...add, []]);
    for (const X of [S, await fresh(bea)]) {
      const back = live(X, 'projects').filter((x) => x.name === 'Bagno');
      assert.deepEqual(back.map((x) => [x.role, x.parent_id]), [['owner', null]]);
      assert.deepEqual(live(X, 'tasks').map((x) => [x.title, x.project_id]).sort(), [['Piastrelle', back[0].id], ['Rubinetto', back[0].id]]);
    }
  }
  assert.deepEqual(inDb('projects', m.id), mother);
});

// Un progetto di Anna dove Bea scrive, con dentro un sottoprogetto di Bea e un task; poi per Bea passa in sola lettura.
async function guest(change = () => {}) {
  const anna = newcomer('proprietaria'), bea = newcomer('ospite'), A = device(anna), S = device(bea);
  const m = A.saveProject({ name: 'Madre' });
  await A.syncAll();
  db.shareProject(anna, m.id, bea, 'write');
  await S.syncAll();
  const back = night(anna, bea), p = S.saveProject({ name: 'Mio', parent_id: m.id }), t = S.saveTask({ title: 'Mio task', project_id: p.id });
  await S.syncAll();
  const doc = await copied(S);
  await pause();
  await change(S, p, t, back);
  await S.syncAll();
  db.shareProject(anna, m.id, bea, 'read');
  await S.syncAll();
  return { bea, S, m, p, t, doc };
}
for (const [what, change, place] of [
  ['eliminato', (S, p) => S.destroyProject(p.id), 'm'],
  ['ancora lì', (S, p) => { S.saveProject({ id: p.id, name: 'Cambiato' }); }, 'm'],
  ['portato fuori', (S, p) => { S.saveProject({ id: p.id, parent_id: null }); }, null],
]) test(`mio sottoprogetto ${what}, e la madre ora è in sola lettura: con «Riporta» torna coi suoi task`, async () => {
  const { bea, S, m, p, t, doc } = await guest(change);
  for (let n = 0; n < 2; n++) assert.deepEqual((await B.restore(S, doc, { overwrite: true })).failed, []);
  for (const X of [S, await fresh(bea)]) {
    assert.deepEqual(live(X, 'projects').filter((x) => x.id !== m.id).map((x) => [x.id, x.name, x.parent_id]), [[p.id, 'Mio', place && m.id]]);
    assert.deepEqual(live(X, 'tasks').map((x) => [x.id, x.project_id]), [[t.id, p.id]]);
  }
});

test('mio sottoprogetto che il server tornato indietro non ha più, e la madre ora è in sola lettura: torna coi suoi task', async () => {
  const { bea, S, m, p, t, doc } = await guest(async (S, p, t, back) => { S.saveProject({ id: p.id, name: 'Cambiato' }); await S.syncAll(); back(); });
  for (let n = 0; n < 2; n++) assert.deepEqual((await B.restore(S, doc, { overwrite: true })).failed, []);
  for (const X of [S, await fresh(bea)]) {
    assert.deepEqual(live(X, 'projects').filter((x) => x.id !== m.id).map((x) => [x.id, x.name, x.parent_id]), [[p.id, 'Mio', null]]);
    assert.deepEqual(live(X, 'tasks').map((x) => [x.id, x.project_id]), [[t.id, p.id]]);
  }
});

test('sottoprogetto che torna sotto un progetto con la madre che non vedo', async () => {
  const anna = newcomer('proprietaria'), bea = newcomer('admin'), A = device(anna), S = device(bea);
  const p = A.saveProject({ name: 'Progetto', parent_id: A.saveProject({ name: 'Madre' }).id });
  await A.syncAll();
  db.shareProject(anna, p.id, bea, 'admin');
  await S.syncAll();
  const sub = S.saveProject({ name: 'Sotto', parent_id: p.id });
  await S.syncAll();
  const doc = await copied(S);
  S.deleteProject(sub.id);
  await S.syncAll();
  const { failed } = await B.restore(S, doc);
  assert.deepEqual([inDb('projects', sub.id).deleted, inDb('projects', sub.id).parent_id, failed], [0, p.id, []]);
});

for (const when of ['prima', 'dopo']) test(`miei elementi in un progetto altrui che non vedo più, copia fatta ${when}: con «Riporta» restano dove sono`, async () => {
  const bea = newcomer('bea'), { hall } = neighbour(bea), S = device(bea), his = crypto.randomUUID();
  writes(db.raw.prepare('SELECT user_id FROM projects WHERE id = ?').get(hall).user_id, { tasks: [{ id: his, project_id: hall }] });
  await S.syncAll();
  const t = S.saveTask({ title: 'Nella copia', project_id: hall }), kid = S.saveTask({ title: 'Nella copia', parent_id: his });
  const e = S.saveEvent({ title: 'Nella copia', project_id: hall }), next = S.saveTask({ title: 'Nella copia', deps: [his, t.id] });
  await S.syncAll();
  let doc = await copied(S);
  db.unshareProject(hall, bea);
  if (when === 'dopo') doc = await copied(S);
  assert.equal(projectsIn(doc).length, when === 'dopo' ? 0 : 1, 'preparazione: il progetto nel file');
  for (const x of [t, kid, next]) S.saveTask({ id: x.id, title: 'Di oggi' });
  S.saveEvent({ id: e.id, title: 'Di oggi' });
  await S.syncAll();
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(S, doc, { overwrite: true });
    assert.deepEqual([t, kid].map((x) => [inDb('tasks', x.id).title, inDb('tasks', x.id).project_id, inDb('tasks', x.id).parent_id]), [['Nella copia', hall, null], ['Nella copia', hall, his]]);
    assert.deepEqual([inDb('events', e.id).title, inDb('events', e.id).project_id], ['Nella copia', hall]);
    const deps = JSON.parse(inDb('tasks', next.id).deps || '[]');
    assert.ok(deps.includes(his) && deps.includes(t.id), 'le dipendenze restano, anche quella che non vedo');
    assert.deepEqual(r.failed, []);
    if (turn === 2) assert.deepEqual([r.stats.tasks.change, r.stats.events.change], [0, 0]);
  }
});

test('dipendenza che non vedo, copia identica: nulla da scrivere', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea), his = crypto.randomUUID();
  writes(bob, { tasks: [{ id: his, project_id: hall }] });
  await S.syncAll();
  const mine = S.saveTask({ title: 'Primo' });
  S.saveTask({ title: 'Seguito', deps: [his, mine.id] });
  await S.syncAll();
  db.unshareProject(hall, bea);
  const doc = await copied(S), p = (await B.check(S, doc)).preview(true);
  assert.deepEqual([p.stats.tasks, p.rows.tasks], [{ add: 0, change: 0, same: 2, locked: 0 }, []]);
});

// Il server è tornato alla copia notturna e il telefono non lo sa: un task
// modificato dopo, uno nato dopo, uno eliminato dopo e con un commento.
async function rolledBack(t) {
  const sent = network(t), uid = newcomer('notturna'), S = device(uid);
  const p = S.saveProject({ name: 'Progetto' });
  const [, old, gone] = ['Fermo', 'Prima', 'Eliminato dopo'].map((title) => S.saveTask({ title, project_id: p.id }));
  await S.syncAll();
  db.addComment(uid, gone.id, 'Commento');
  const doc = await copied(S), back = night(uid);
  await pause();
  S.saveTask({ id: old.id, title: 'Modificato dopo' });
  const born = S.saveTask({ title: 'Nato dopo', project_id: p.id });
  S.deleteTask(gone.id);
  await S.syncAll();
  back();
  assert.deepEqual([inDb('tasks', old.id).title, inDb('tasks', born.id), inDb('tasks', gone.id).deleted], ['Prima', undefined, 0], 'preparazione: il server è tornato indietro');
  sent.length = 0;
  return { uid, S, doc, sent, old, born, gone };
}

test('server tornato alla notturna: l\'esportazione riesce, col lavoro più recente', async (t) => {
  const { S } = await rolledBack(t);
  let reads = 0;
  const doc = await copied({ ...S, api(route, opts) { if (route.startsWith('/api/sync?since=0')) reads++; return S.api(route, opts); } });
  assert.deepEqual(doc.tasks.map((x) => x.title).sort(), ['Fermo', 'Modificato dopo', 'Nato dopo']);
  assert.equal(doc.comments.length, 0);
  assert.equal(reads, 1, 'una lettura intera');
});

test('server tornato alla notturna: il ripristino rimanda il lavoro più recente', async (t) => {
  const { uid, S, doc, sent, old, born, gone } = await rolledBack(t), at = [old, born].map((x) => S.task(x.id).updated_at);
  const seen = (await B.check(S, doc)).preview(false);
  const r = await B.restore(S, doc);
  const X = await fresh(uid);
  assert.deepEqual(live(X, 'tasks').map((x) => x.title).sort(), ['Eliminato dopo', 'Fermo', 'Modificato dopo', 'Nato dopo']);
  assert.deepEqual(shape(S), shape(X));
  assert.deepEqual([seen.resent, r.resent, r.stats.tasks.add, r.stats.tasks.change, r.failed], [2, 2, 1, 0, []]);
  assert.equal(db.listComments(gone.id).length, 1);
  assert.deepEqual(queued(S), []);
  // Come modifiche normali: con la loro data, partendo da com'è il server adesso.
  const out = [old, born].map(({ id }) => sent.flatMap((b) => b.tasks.filter((x) => x.id === id).map((x) => ['restore' in b, x.updated_at, x._base && x._base.title])));
  assert.deepEqual(out, [[[false, at[0], 'Prima']], [[false, at[1], null]]]);
});

test('server tornato alla notturna: si rimandano righe di ogni tipo, coi loro legami', async () => {
  const uid = newcomer('notturna'), S = device(uid);
  const p = S.saveProject({ name: 'Progetto' }), a = S.saveAlarm({ label: 'Sveglia', time: '07:00', days: '1' });
  await S.syncAll();
  const doc = await copied(S), back = night(uid);
  await pause();
  S.saveProject({ id: p.id, name: 'Rinominato dopo' });
  const sub = S.saveProject({ name: 'Nato dopo', parent_id: p.id }), t = S.saveTask({ title: 'Task', project_id: sub.id });
  S.saveTask({ title: 'Figlio', parent_id: t.id });
  S.saveTask({ title: 'Seguito', deps: [t.id] });
  S.saveEvent({ title: 'Evento', project_id: sub.id });
  S.saveAlarm({ id: a.id, time: '08:00' });
  await S.syncAll();
  const want = shape(S);
  back();
  const r = await B.restore(S, doc);
  assert.deepEqual(shape(await fresh(uid)), want);
  assert.deepEqual(shape(S), want);
  assert.deepEqual([r.resent, r.failed], [7, []]);
});

test('server tornato a prima del task: vale quello del telefono, più recente della copia', async () => {
  const uid = newcomer('notturna'), S = device(uid), back = night(uid);
  const t = S.saveTask({ title: 'Nella copia' });
  S.saveTask({ title: 'Fermo' });
  await S.syncAll();
  const doc = await copied(S);
  await pause();
  S.saveTask({ id: t.id, title: 'Modificato dopo' });
  await S.syncAll();
  back();
  const r = await B.restore(S, doc);
  assert.deepEqual(live(await fresh(uid), 'tasks').map((x) => x.title).sort(), ['Fermo', 'Modificato dopo']);
  assert.equal(S.task(t.id).title, 'Modificato dopo');
  assert.deepEqual([r.resent, r.stats.tasks.add, r.failed], [1, 1, []]);
});

test('server tornato alla notturna, con «Riporta»: vale la copia', async () => {
  const uid = newcomer('notturna'), S = device(uid), ids = [1, 2].map(() => S.saveTask({ title: 'Prima' }).id);
  await S.syncAll();
  const back = night(uid);
  for (const id of ids) S.saveTask({ id, title: 'Nella copia' });
  await S.syncAll();
  const doc = await copied(S);
  await pause();
  S.saveTask({ id: ids[1], title: 'Modificato dopo' });
  await S.syncAll();
  back();
  const r = await B.restore(S, doc, { overwrite: true });
  assert.deepEqual(ids.map((id) => [inDb('tasks', id).title, S.task(id).title]), [['Nella copia', 'Nella copia'], ['Nella copia', 'Nella copia']]);
  assert.deepEqual([r.stats.tasks.change, r.resent, r.failed], [2, 0, []]);
});

test('server tornato a quando il progetto era in sola lettura: il mio task resta sul telefono', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  db.shareProject(bob, hall, bea, 'read');
  const doc = await copied(S), back = night(bob, bea);
  db.shareProject(bob, hall, bea, 'write');
  await S.syncAll();
  const t = S.saveTask({ title: 'Nato dopo', project_id: hall });
  await S.syncAll();
  back();
  const r = await B.restore(S, doc);
  assert.deepEqual([S.task(t.id).title, S.task(t.id).deleted, inDb('tasks', t.id)], ['Nato dopo', 0, undefined]);
  assert.deepEqual([r.resent, r.kept, r.failed], [0, 1, []]);
});

test('permesso tolto mentre si rimanda il lavoro più recente: resta sul telefono', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  const doc = await copied(S), back = night(bob, bea), t = S.saveTask({ title: 'Nato dopo', project_id: hall });
  await S.syncAll();
  back();
  await B.restore(S, doc, { onStep: (step) => { if (step.startsWith('Ripristino progetti')) db.shareProject(bob, hall, bea, 'read'); } });
  assert.deepEqual([S.task(t.id)?.title, S.task(t.id)?.deleted], ['Nato dopo', 0]);
});

// Il server torna a prima di un progetto di Anna; Bob, che ne ha una copia,
// lo ripristina per primo: ora è suo, condiviso in scrittura con Anna.
async function handedOver(sub, meanwhile = () => {}) {
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), back = night(anna, bob);
  const x = A.saveProject({ name: 'Comune' });
  A.saveTask({ title: 'Di tutti', project_id: x.id });
  await A.syncAll();
  db.shareProject(anna, x.id, bob, 'write');
  const his = await copied(device(bob)), mine = await copied(A);
  db.unshareProject(x.id, bob);
  await A.syncAll();
  const y = sub ? A.saveProject({ name: 'Riservato sottoprogetto', parent_id: x.id }) : x;
  const t = A.saveTask({ title: 'Riservato task', project_id: y.id }), free = A.saveTask({ title: 'Solo mio' });
  await A.syncAll();
  const later = await meanwhile(A, t);
  back();
  await B.restore(device(bob), his);
  assert.equal(inDb('projects', x.id).user_id, bob, 'preparazione: il progetto è di Bob');
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  // La riga arriva due volte: la seconda non deve far dimenticare di chi era.
  writes(bob, { projects: [{ id: x.id, name: 'Rinominato da Bob' }] });
  await A.syncAll();
  assert.deepEqual([A.project(x.id).role, A.project(x.id).name], ['write', 'Rinominato da Bob'], 'preparazione: il telefono lo sa già');
  return { anna, bob, A, x, t, free, mine, later };
}

for (const how of ['', ', task in un sottoprogetto', ', permesso tolto e ridato']) test(`il mio progetto ora è di un altro${how}: il lavoro più recente resta sul telefono`, async () => {
  const sub = how.includes('sottoprogetto'), { anna, bob, A, x, t, free, mine } = await handedOver(sub);
  if (how.includes('ridato')) for (const change of [() => db.unshareProject(x.id, anna), () => db.shareProject(bob, x.id, anna, 'write')]) { change(); await A.syncAll(); }
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(A, mine);
    assert.doesNotMatch(JSON.stringify((await fresh(bob)).snapshot()), /Riservat/, 'l\'altro non legge nulla');
    assert.deepEqual([A.task(t.id).title, A.task(t.id).deleted], ['Riservato task', 0]);
    assert.ok((await copied(A)).tasks.some((x) => x.id === t.id), 'resta anche nel file');
    assert.equal(inDb('tasks', free.id)?.title, 'Solo mio');
    assert.deepEqual([r.resent, r.kept, r.failed], [turn === 1 ? 1 : 0, sub ? 2 : 1, []], `giro ${turn}`);
  }
});

for (const overwrite of [false, true]) test(`il mio progetto ora è di un altro, nella copia una versione più vecchia${overwrite ? ', con «Riporta»' : ''}: torna nel progetto mio`, async () => {
  const { anna, bob, A, t, later } = await handedOver(false, async (S, task) => {
    S.saveTask({ title: 'Riservato figlio', parent_id: task.id });
    await S.syncAll();
    const doc = await copied(S);
    await pause();
    S.saveTask({ id: task.id, title: 'Riservato task, di oggi' });
    await S.syncAll();
    return doc;
  });
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(A, later, { overwrite });
    assert.doesNotMatch(JSON.stringify((await fresh(bob)).snapshot()), /Riservat/, 'l\'altro non legge nulla');
    const row = inDb('tasks', t.id), title = overwrite ? 'Riservato task' : 'Riservato task, di oggi';
    assert.deepEqual([row.title, A.task(t.id).title, inDb('projects', row.project_id).user_id], [title, title, anna], `giro ${turn}`);
    const kid = mineBy(anna, 'tasks', 'Riservato figlio');
    assert.deepEqual(kid.map((k) => [k.parent_id, k.project_id]), [[t.id, row.project_id]]);
    assert.deepEqual([r.kept, r.failed], [0, []], `giro ${turn}`);
  }
});

// Bob crea un sottoprogetto dentro un progetto di Anna: per lei il ruolo è
// owner, che viene dalla madre, ma la riga è di Bob.
async function guestSub() {
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), home = A.saveProject({ name: 'Di Anna' }), sub = crypto.randomUUID();
  await A.syncAll();
  db.shareProject(anna, home.id, bob, 'write');
  const back = night(anna, bob);
  writes(bob, { projects: [{ id: sub, name: 'Di Bob', parent_id: home.id }] });
  await A.syncAll();
  assert.deepEqual([A.project(sub).role, !!A.project(sub).owner], ['owner', true], 'preparazione: ruolo ereditato');
  return { anna, bob, A, home, sub, back };
}

test('sottoprogetto di un altro dentro il mio, portato fuori: il sync non lo segna, il lavoro più recente si rimanda', async () => {
  const { anna, bob, A, sub } = await guestSub();
  db.raw.prepare('UPDATE projects SET parent_id = NULL WHERE id = ?').run(sub);
  db.shareProject(bob, sub, anna, 'write');
  await A.syncAll();
  assert.deepEqual([A.project(sub).role, 'was' in A.project(sub)], ['write', false]);
  const doc = await copied(A), back = night(anna, bob), t = A.saveTask({ title: 'Nato dopo', project_id: sub });
  await A.syncAll();
  back();
  const r = await B.restore(A, doc);
  assert.equal(inDb('tasks', t.id)?.project_id, sub);
  assert.deepEqual([r.resent, r.kept, r.failed], [1, 0, []]);
});

test('sottoprogetto di un altro dentro il mio, che sul server non c\'è più: non lo ricreo come mio', async () => {
  const { bob, A, home, sub, back } = await guestSub(), doc = await copied(A);
  await pause();
  A.saveTask({ title: 'Nato dopo', project_id: sub });
  const mine = A.saveTask({ title: 'Nato dopo, nel mio', project_id: home.id });
  await A.syncAll();
  back();
  const file = await copied(A);
  assert.equal(file.projects.find((p) => p.id === sub).theirs, db.getUser(bob).username, 'nel file resta di Bob');
  // Una copia che non lo conosce ancora.
  const r = await B.restore(A, { ...doc, projects: doc.projects.filter((p) => p.id !== sub) });
  assert.equal(inDb('projects', sub), undefined);
  assert.deepEqual([A.project(sub).name, inDb('tasks', mine.id)?.project_id], ['Di Bob', home.id]);
  assert.deepEqual([r.resent, r.kept, r.failed], [1, 2, []]);
});

test('server tornato a quando un mio progetto era eliminato: nel file è ancora mio', async () => {
  const uid = newcomer('notturna'), S = device(uid), p = S.saveProject({ name: 'Progetto' });
  await S.syncAll();
  const doc = await copied(S);
  S.deleteProject(p.id);
  await S.syncAll();
  const back = night(uid);
  await pause();
  await B.restore(S, doc);
  back();
  const [row] = (await copied(S)).projects;
  assert.deepEqual([row.id, 'theirs' in row], [p.id, false]);
});

test('il progetto torna mio: il lavoro più recente si rimanda', async () => {
  const { anna, bob, A, x, t, mine } = await handedOver(false);
  db.raw.prepare('UPDATE projects SET user_id = ? WHERE id = ?').run(anna, x.id);
  db.unshareProject(x.id, anna);
  db.shareProject(anna, x.id, bob, 'read');
  await A.syncAll();
  assert.equal(A.project(x.id).role, 'owner', 'preparazione: il telefono lo sa');
  const r = await B.restore(A, mine);
  assert.equal(inDb('tasks', t.id)?.project_id, x.id);
  assert.deepEqual([r.resent, r.kept || 0], [2, 0]);
});

test('progetto da sempre di un altro: il sync non lo segna, qualunque sia il permesso', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  for (const role of ['write', 'read', 'admin', 'write']) {
    db.shareProject(bob, hall, bea, role);
    await S.syncAll();
    assert.deepEqual([S.project(hall).role, 'was' in S.project(hall)], [role, false]);
  }
});

test('progetto da sempre di un altro: i miei task nati dopo la notturna si rimandano', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  for (const role of ['read', 'write']) { db.shareProject(bob, hall, bea, role); await S.syncAll(); }
  const doc = await copied(S), back = night(bob, bea), t = S.saveTask({ title: 'Nato dopo', project_id: hall });
  await S.syncAll();
  back();
  const r = await B.restore(S, doc);
  assert.equal(inDb('tasks', t.id)?.project_id, hall);
  assert.deepEqual([r.resent, r.kept || 0, r.failed], [1, 0, []]);
});

test('lavoro più recente con un id già di un altro: si rimanda con un id nuovo', async () => {
  const bea = newcomer('bea'), { bob, take, others } = neighbour(bea), S = device(bea);
  S.saveTask({ title: 'Fermo' });
  await S.syncAll();
  const doc = await copied(S), back = night(bea);
  const p = S.saveProject({ name: 'Riservato progetto' }), t = S.saveTask({ title: 'Riservato task', project_id: p.id });
  S.saveTask({ title: 'Riservato seguito', project_id: p.id, deps: [t.id] });
  await S.syncAll();
  back();
  writes(bob, { projects: [{ id: p.id }] });
  take('tasks', t.id, { project_id: p.id });
  const r = await B.restore(S, doc);
  await others();
  const [home, ...more] = mineBy(bea, 'projects', 'Riservato progetto'), [first] = mineBy(bea, 'tasks', 'Riservato task'), [next] = mineBy(bea, 'tasks', 'Riservato seguito');
  assert.ok(home, 'il progetto arriva sul server');
  assert.deepEqual([more.length, first.project_id, next.project_id, JSON.parse(next.deps)], [0, home.id, home.id, [first.id]]);
  assert.deepEqual([r.resent, r.failed], [3, []]);
  assert.deepEqual(shape(S), shape(await fresh(bea)));
});

test('server sano: date diverse e contenuto uguale, nulla da rimandare', async (t) => {
  const sent = network(t), uid = newcomer('sana'), S = device(uid);
  fill(S);
  await S.syncAll();
  const doc = await copied(S);
  for (const k of B.KINDS) db.raw.prepare(`UPDATE ${k} SET updated_at = updated_at - 60000 WHERE user_id = ?`).run(uid);
  db.raw.prepare('UPDATE tasks SET reminded_at = 1, last_done_at = 1 WHERE user_id = ?').run(uid);
  sent.length = 0;
  const r = await B.restore(S, doc);
  assert.deepEqual([r.resent || 0, r.failed], [0, []]);
  assert.deepEqual(sent.flatMap((b) => B.KINDS.flatMap((k) => b[k])), []);
});

test('controllo ed esportazione non toccano le righe del dispositivo', async (t) => {
  const { S, doc } = await rolledBack(t);
  await S.syncAll();
  const rows = () => { const { lastSync, since, ...d } = JSON.parse(JSON.stringify(S.snapshot())); return d; }, before = rows();
  (await B.check(S, doc)).preview(true);
  assert.deepEqual(rows(), before);
  await B.exportAll(S).catch(() => {});
  assert.deepEqual(rows(), before);
});

test('vista del server: resta l\'eliminazione di un task senza progetto, non l\'avviso di «non più visibile»', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea), his = crypto.randomUUID();
  writes(bob, { tasks: [{ id: his, project_id: hall }] });
  const t = S.saveTask({ title: 'Senza progetto' });
  await S.syncAll();
  const doc = await copied(S);
  S.deleteTask(t.id);
  db.unshareProject(hall, bea);
  const { bases } = await B.check(S, doc);
  assert.deepEqual([bases.tasks[t.id]?.deleted, bases.tasks[t.id]?.project_id, his in bases.tasks, hall in bases.projects], [1, null, false, false]);
});

for (const [how, vanish, overwrite, rename] of [
  ['eliminato per sempre', (A, id) => A.destroyProject(id), false],
  ['eliminato, con «Riporta»', (A, id) => A.deleteProject(id), true],
  ['eliminato per sempre e rinominato mentre torna', (A, id) => A.destroyProject(id), false, 'Nome nuovo'],
]) test(`progetto condiviso ${how}: tornano assegnati e regola «assegna a»`, async (t) => {
  let write = null;
  network(t, async (url, body, pass) => { const res = await pass(); if (write && body.projects.length) { const now = write; write = null; now(); } return res; });
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), p = A.saveProject({ name: 'Condiviso' });
  await A.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  const sec = A.saveSection({ project_id: p.id, name: 'Da fare', config: { rules: { assign: { to: [bob], add: true } } } });
  const task = A.saveTask({ title: 'Di tutti e due', project_id: p.id, assignees: [anna, bob] });
  await A.syncAll();
  const doc = await copied(A);
  assert.deepEqual([doc.tasks[0].assignees, doc.sections[0].config.rules.assign.to], [[anna, bob], [bob]], 'preparazione: nella copia ci sono');
  vanish(A, p.id);
  await A.syncAll();
  if (rename) write = () => A.saveProject({ id: p.id, name: rename });
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(A, doc, { overwrite });
    const home = inDb('projects', p.id), row = inDb('tasks', task.id);
    assert.deepEqual([home.deleted, home.name, JSON.parse(inDb('sections', sec.id).config).rules.assign?.to], [0, rename || 'Condiviso', [bob]], `giro ${turn}`);
    assert.deepEqual([row.deleted, row.project_id, JSON.parse(row.assignees)], [0, p.id, [anna, bob]], `giro ${turn}`);
    assert.deepEqual(r.failed, []);
    if (turn === 2) assert.deepEqual([r.stats.projects.add, r.stats.projects.change, r.stats.tasks.add, r.stats.tasks.change], [0, rename ? 1 : 0, 0, 0]);
  }
  assert.equal(write, null);
  assert.deepEqual(shape(A), shape(await fresh(anna)));
});

for (const [what, kind, pick] of [['progetto', 'projects', 'p'], ['sezione', 'sections', 'sec'], ['task', 'tasks', 't']]) test(`id cambiato due volte durante il ripristino, ${what}: il resto della copia segue l'ultimo`, async (t) => {
  const copy = await copyOf({ gone: true }), bea = copy.author, { bob, take, others } = neighbour(bea), id = copy[pick].id;
  const section = (to) => ({ id: secId, project_id: copy.p.id, name: 'Riservata seconda', position: 2, archived: 0, archived_at: null, config: M.cleanSectionConfig({ rules: { assign: { to, add: true } } }), created_at: 1 }), secId = crypto.randomUUID();
  copy.doc.people.push({ id: bob, username: db.getUser(bob).username, name: 'Bob' });
  copy.doc.sections.push(section([bea, bob]));
  copy.doc.tasks.find((x) => x.id === copy.t.id).assignees = [bea, bob];
  // I due id occupati sono in progetti che vedo con Bob; quello nuovo è solo mio.
  const { id: _, ...mine } = section([bea]);
  copy.want.sections = [...copy.want.sections, JSON.parse(JSON.stringify({ ...mine, project_id: 'Riservato progetto' }))].sort((a, b) => (a.name < b.name ? -1 : 1));
  let again = true;
  network(t, async (url, body, pass) => {
    const res = await pass(), { taken } = await res.clone().json();
    if (taken && again) { again = false; take(kind, taken[0].to); }
    return res;
  });
  const S = device(bea);
  const { failed } = await B.restore(S, copy.doc, { onStep: (step) => { if (step.startsWith('Ripristino progetti')) take(kind, id); } });
  assert.equal(again, false, 'preparazione: due cambi');
  await others();
  const X = await whole(bea, copy);
  assert.equal(inDb(kind, nthId(bea, id, 2))?.user_id, bea);
  assert.deepEqual([...live(X, 'tasks').find((x) => x.title === 'Riservato task').assignees], [bea]);
  assert.deepEqual(failed, []);
  assert.deepEqual((await B.restore(S, copy.doc)).failed, []);
  await whole(bea, copy);
  await others();
});

test('modifica scritta fra la fase dei progetti e quella dei task, con «Riporta»: resta', async (t) => {
  let write = null;
  network(t, async (url, body, pass) => { const res = await pass(); if (write && body.projects.length) { const now = write; write = null; now(); } return res; });
  const S = device(newcomer('scrive')), p = S.saveProject({ name: 'Nella copia' });
  const [task, other] = [1, 2].map(() => S.saveTask({ title: 'Nella copia', project_id: p.id }));
  const e = S.saveEvent({ title: 'Nella copia', project_id: p.id }), a = S.saveAlarm({ label: 'Nella copia', days: '1' });
  await S.syncAll();
  const doc = await copied(S);
  S.saveProject({ id: p.id, name: 'Di oggi' });
  for (const x of [task, other]) S.saveTask({ id: x.id, title: 'Di oggi' });
  S.saveEvent({ id: e.id, title: 'Di oggi' });
  S.saveAlarm({ id: a.id, label: 'Di oggi' });
  await S.syncAll();
  // Un campo che la copia riporterebbe indietro e uno che non tocca.
  const text = { title: 'Scritto adesso', notes: 'Scritte adesso' };
  write = () => { S.saveTask({ id: task.id, ...text }); S.saveEvent({ id: e.id, ...text }); S.saveAlarm({ id: a.id, label: 'Scritta adesso', snooze: 25 }); };
  const { failed, stats } = await B.restore(S, doc, { overwrite: true });
  assert.equal(write, null, 'preparazione: la modifica è arrivata nel mezzo');
  for (const [x, y, z] of [[inDb('tasks', task.id), inDb('events', e.id), inDb('alarms', a.id)], [S.task(task.id), S.event(e.id), S.alarm(a.id)]]) {
    assert.deepEqual([x.title, x.notes, y.title, y.notes, z.label, z.snooze], [text.title, text.notes, text.title, text.notes, 'Scritta adesso', 25]);
  }
  assert.deepEqual([inDb('projects', p.id).name, inDb('tasks', other.id).title, failed, queued(S)], ['Nella copia', 'Nella copia', [], []]);
  // Nei conti stanno solo quelli riportati davvero.
  assert.deepEqual(B.KINDS.map((k) => stats[k].change), [1, 0, 1, 0, 0, 0]);
});

for (const route of ['/api/sync?since=0', '/api/backup/check']) test(`modifica scritta mentre risponde ${route.split('?')[0]}, con «Riporta»: resta`, async () => {
  const uid = newcomer('scrive'), S = device(uid), p = S.saveProject({ name: 'Nella copia' }), [mine, far] = [1, 2].map(() => S.saveTask({ title: 'Nella copia' }));
  await S.syncAll();
  const doc = await copied(S), T = await fresh(uid);
  for (const id of [mine.id, far.id]) S.saveTask({ id, title: 'Di oggi' });
  S.saveProject({ id: p.id, name: 'Di oggi' });
  await S.syncAll();
  await T.syncAll();
  let done = false;
  const store = { ...S, async api(path, opts) {
    if (path === route && !done) {
      done = true;
      T.saveTask({ id: far.id, title: 'Da un altro dispositivo' });
      await T.syncAll();
      if (route.includes('sync')) await S.syncAll();
      S.saveProject({ id: p.id, name: 'Scritto adesso' });
      S.saveTask({ id: mine.id, title: 'Scritto adesso' });
    }
    return S.api(path, opts);
  } };
  const r = await B.restore(store, doc, { overwrite: true });
  assert.ok(done);
  assert.deepEqual([inDb('projects', p.id).name, inDb('tasks', mine.id).title, S.task(mine.id).title], ['Scritto adesso', 'Scritto adesso', 'Scritto adesso']);
  // Quella di un altro dispositivo torna alla copia solo se era già nelle righe lette dal server.
  assert.equal(inDb('tasks', far.id).title, route.includes('sync') ? 'Nella copia' : 'Da un altro dispositivo');
  assert.deepEqual([r.stats.projects.change, r.failed, queued(S)], [0, [], []]);
});

for (const overwrite of [false, true]) test(`sola lettura e copia identica: ripristino finito${overwrite ? ', con «Riporta»' : ''}`, async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  writes(bob, { tasks: [{ id: crypto.randomUUID(), project_id: hall }], events: [{ id: crypto.randomUUID(), project_id: hall }] });
  db.shareProject(bob, hall, bea, 'read');
  const r = await B.restore(S, await copied(S), { overwrite });
  assert.deepEqual(B.KINDS.map((k) => [r.stats[k].same, r.stats[k].locked]), [[1, 0], [0, 0], [1, 0], [1, 0], [0, 0], [0, 0]]);
  assert.deepEqual(r.failed, []);
});

test('sola lettura, elementi diversi o mancanti: l\'esito lo dice', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea), ids = [1, 2, 3].map(() => crypto.randomUUID());
  writes(bob, { tasks: ids.map((id) => ({ id, project_id: hall })) });
  db.shareProject(bob, hall, bea, 'read');
  const doc = await copied(S), now = Date.now() + 1000;
  writes(bob, { tasks: [{ id: ids[0], project_id: hall, title: 'Cambiato', updated_at: now }, { id: ids[1], project_id: hall, deleted: 1, updated_at: now }] });
  const r = await B.restore(S, doc, { overwrite: true });
  assert.ok(r.failed.some((x) => /^task senza permesso di modifica/.test(x)), JSON.stringify(r.failed));
  assert.deepEqual([inDb('tasks', ids[0]).title, inDb('tasks', ids[1]).deleted], ['Cambiato', 1]);
});

for (const [what, route, nth] of [['commenti', '/api/backup/comments', 1], ['modelli', '/api/templates', 1], ['controllo finale', '/api/backup/check', 2]]) test(`troppe richieste, ${what}: si aspetta e si riprova`, async () => {
  const from = newcomer('origine'), to = newcomer('destino'), A = device(from), S = device(to), t = A.saveTask({ title: 'Task' });
  await A.syncAll();
  db.addComment(from, t.id, 'Commento');
  db.saveTemplate(from, { name: 'Modello', tasks: [{ title: 'x' }] }, false);
  const doc = await copied(A);
  let calls = 0;
  const store = { ...S, api(path, opts) { return path === route && ++calls === nth ? Promise.reject(Object.assign(new Error('Troppe richieste'), { status: 429 })) : S.api(path, opts); } };
  const r = await B.restore(store, doc, { wait: 1 });
  assert.deepEqual([r.failed, r.comments, db.listTemplates(to).filter((x) => x.mine).length], [[], 1, 1]);
  assert.equal(calls, nth + 1);
});

test('anteprima ed esito: elementi diversi in progetti con altre persone, modelli tornati', async () => {
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), p = A.saveProject({ name: 'Condiviso' });
  const [shared, mine] = [p.id, null].map((project_id) => A.saveTask({ title: 'Nella copia', project_id }));
  await A.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  const template = db.saveTemplate(anna, { name: 'Modello', tasks: [{ title: 'x' }] }, false), doc = await copied(A);
  db.deleteTemplate(anna, template.id);
  A.saveTask({ id: mine.id, title: 'Di oggi' });
  assert.equal((await B.check(A, doc)).preview(false).others, 0);
  A.saveTask({ id: shared.id, title: 'Di oggi' });
  assert.equal((await B.check(A, doc)).preview(false).others, 1);
  assert.equal((await B.restore(A, doc)).templates, 1);
});

test('una data che non esiste si esporta, si rilegge e si ripristina com\'è', async () => {
  const anna = newcomer('autrice'), bea = newcomer('bea'), day = '2026-02-31';
  writes(anna, { tasks: [{ id: crypto.randomUUID(), due_date: day }], events: [{ id: crypto.randomUUID(), start_date: day, end_date: '2026-04-31' }] });
  const doc = await copied(device(anna));
  assert.deepEqual([doc.tasks[0].due_date, doc.events[0].start_date, doc.events[0].end_date], [day, day, '2026-04-31']);
  const S = device(bea);
  assert.deepEqual((await B.restore(S, doc)).failed, []);
  assert.deepEqual([live(S, 'tasks')[0].due_date, live(S, 'events')[0].start_date], [day, day]);
});

// ── Copia: lavoro più recente e progetti passati ad altri ───
// Quello che una persona legge di riservato dai suoi dispositivi.
const secrets = async (uid) => [...new Set(JSON.stringify((await fresh(uid)).snapshot()).match(/Riservat[^"\\]*/g) || [])];
const tree = (S) => [live(S, 'projects').map((p) => p.name).sort(), live(S, 'tasks').map((t) => [t.title, t.notes, S.project(t.project_id)?.name ?? null]).sort()];

// Un progetto che sul telefono di Anna è suo e sul server è di Bob, che non lo
// condivide. Quello che Anna ha solo sul telefono resta privato.
async function takenAway(change, last = () => {}) {
  const anna = newcomer('autrice'), bob = newcomer('bob'), A = device(anna), back = night(anna, bob);
  const x = A.saveProject({ name: 'Comune' }), one = A.saveTask({ title: 'Uno', notes: 'Della copia', project_id: x.id });
  A.saveTask({ title: 'Due', project_id: x.id });
  A.setPrefs((p) => { p.fav = [x.id]; p.views = { [x.id]: 'kanban' }; });
  await A.syncAll();
  db.shareProject(anna, x.id, bob, 'write');
  const his = await copied(device(bob)), mine = await copied(A);
  db.unshareProject(x.id, bob);
  await pause();
  change(A, x, one);
  await A.syncAll();
  await last(anna, x, one);
  back();
  await B.restore(device(bob), his);
  assert.equal(inDb('tasks', one.id).user_id, bob, 'preparazione: gli id sono di Bob');
  return { anna, bob, A, x, one, mine };
}
const NEWS = {
  'telefono uguale alla copia': () => {},
  'task più recente': (A, x, one) => A.saveTask({ id: one.id, title: 'Riservato oggi', notes: 'Riservate note' }),
  'progetto e task più recenti, uno nato dopo': (A, x, one) => {
    A.saveProject({ id: x.id, name: 'Riservato nome' });
    A.saveTask({ id: one.id, title: 'Riservato oggi', notes: 'Riservate note' });
    A.saveTask({ title: 'Riservato nato dopo', project_id: x.id, deps: [one.id] });
    A.saveTask({ title: 'Riservato figlio', parent_id: one.id });
  },
};
for (const what in NEWS) for (const overwrite of [false, true]) test(`gli id della copia ora sono di un altro che non vedo, ${what}${overwrite ? ', con «Riporta»' : ''}: resta tutto, una volta sola`, async () => {
  const { anna, bob, A, x, one, mine } = await takenAway(NEWS[what]), now = tree(A), at = [x, one].map((r) => r.id);
  // Con «Riporta» gli elementi della copia tornano com'erano; quelli nati dopo restano.
  const old = { 'Riservato oggi': 'Uno', 'Riservate note': 'Della copia', 'Riservato nome': 'Comune' }, asCopy = (v) => JSON.parse(JSON.stringify(v), (k, y) => old[y] || y);
  const want = overwrite ? asCopy(now).map((l) => l.sort()) : now;
  let doc = mine;
  for (let turn = 1; turn <= 4; turn++) {
    const r = await B.restore(A, doc, { overwrite }), X = await fresh(anna);
    assert.deepEqual([tree(X), tree(A)], [want, want], `giro ${turn}`);
    assert.deepEqual(shape(A), shape(X), `giro ${turn}`);
    assert.deepEqual([r.failed, r.kept, queued(A)], [[], 0, []], `giro ${turn}`);
    const [home] = live(X, 'projects');
    for (const S of [A, X]) assert.deepStrictEqual([[...S.prefs().fav], { ...S.prefs().views }], [[home.id], { [home.id]: 'kanban' }], 'preferito e vista seguono il progetto');
    assert.ok(at.every((id) => !A.project(id) && !A.task(id)), 'sul telefono non resta la riga con l\'id di prima');
    assert.deepEqual(await secrets(bob), []);
    if (turn === 2) doc = await copied(A);
  }
});

for (const kind of ['task', 'evento', 'sottotask']) for (const from of ['un mio progetto', 'nessun progetto', 'un progetto di un altro ancora']) {
  if (kind === 'sottotask' && from !== 'un mio progetto') continue;
  test(`${kind} spostato in un progetto altrui che non vedo più, nella copia in ${from}: ne torna uno mio dove dice la copia, e quello resta com'è`, async () => {
    const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea), table = kind === 'evento' ? 'events' : 'tasks', his = crypto.randomUUID();
    writes(bob, { tasks: [{ id: his, project_id: hall }] });
    await S.syncAll();
    const home = from.startsWith('un mio') ? S.saveProject({ name: 'Mio' }).id : from.startsWith('nessun') ? null : neighbour(bea).hall;
    const save = kind === 'evento' ? S.saveEvent : S.saveTask, x = save({ title: 'Riservato titolo', notes: 'Riservate note', project_id: home });
    await S.syncAll();
    const doc = await copied(S);
    await pause();
    save({ id: x.id, title: 'Ripulito', notes: '', project_id: hall, ...(kind === 'sottotask' && { parent_id: his }) });
    await S.syncAll();
    assert.equal(inDb(table, x.id).project_id, hall, 'preparazione');
    db.unshareProject(hall, bea);
    const before = { ...inDb(table, x.id) };
    assert.deepEqual([before.user_id, before.title, before.project_id], [bob, 'Ripulito', hall], 'preparazione: uscendo passa a Bob');
    for (const overwrite of [false, true, true]) {
      const r = await B.restore(S, doc, { overwrite }), X = await fresh(bea);
      assert.deepStrictEqual([r.failed, live(X, table).filter((y) => y.title !== 'Di Bob').map((y) => [y.title, placeOf(y), y.parent_id || null, y.id === x.id])], [[], [['Riservato titolo', home, null, false]]]);
      assert.deepEqual({ ...inDb(table, x.id) }, before);
      assert.deepEqual(await secrets(bob), []);
    }
  });
}

test('sottotask che torna, col padre spostato in un progetto altrui che non vedo più: non lo segue', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea), p = S.saveProject({ name: 'Mio' });
  const up = S.saveTask({ title: 'Padre', project_id: p.id }), kid = S.saveTask({ title: 'Riservato figlio', parent_id: up.id });
  await S.syncAll();
  const doc = await copied(S);
  S.deleteTask(kid.id);
  await S.syncAll();
  S.saveTask({ id: up.id, project_id: hall });
  await S.syncAll();
  db.unshareProject(hall, bea);
  for (let turn = 1; turn <= 2; turn++) {
    assert.deepEqual((await B.restore(S, doc)).failed, []);
    assert.deepEqual([inDb('tasks', kid.id).deleted, inDb('tasks', kid.id).project_id, inDb('tasks', up.id).project_id], [0, p.id, hall], `giro ${turn}`);
    assert.deepEqual(await secrets(bob), []);
  }
});

for (const where of ['', ', da un altro dispositivo']) for (const overwrite of [false, true]) test(`copia fatta quando il progetto è già di un altro${where}${overwrite ? ', con «Riporta»' : ''}: quello che era rimasto qui torna solo mio`, async () => {
  const { anna, bob, A, x, t } = await handedOver(false), his = crypto.randomUUID();
  writes(bob, { tasks: [{ id: his, project_id: x.id, title: 'Di Bob' }] });
  await A.syncAll();
  // Rimasti qui anche un evento, un sottoprogetto e un sottotask di un task di Bob.
  const left = () => JSON.parse(JSON.stringify(A.snapshot()));
  const data = A.snapshot(), row = { created_at: 1, updated_at: Date.now(), deleted: 0 }, ids = [1, 2, 3].map(() => crypto.randomUUID());
  data.events[ids[0]] = { id: ids[0], title: 'Riservato evento', start_date: '2026-05-01', project_id: x.id, ...row };
  data.projects[ids[1]] = { id: ids[1], name: 'Riservato sottoprogetto', parent_id: x.id, role: 'owner', ...row };
  data.tasks[ids[2]] = { id: ids[2], title: 'Riservato figlio', parent_id: his, project_id: x.id, status: 'todo', ...row };
  const before = left(), doc = await copied(A);
  assert.deepEqual(left().tasks, before.tasks, 'il telefono non cambia');
  assert.deepStrictEqual([doc.tasks.find((k) => k.id === t.id).project_id, doc.tasks.find((k) => k.id === ids[2]).parent_id, doc.events[0].project_id, doc.projects.find((k) => k.id === ids[1]).parent_id], [null, null, null, null]);
  assert.equal(doc.tasks.find((k) => k.id === his).project_id, x.id, 'quello che c\'è sul server resta dov\'è');
  const S = where ? await fresh(anna) : A;
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(S, doc, { overwrite }), X = await fresh(anna);
    assert.deepEqual(await secrets(bob), [], `giro ${turn}`);
    assert.deepEqual([r.failed, r.kept], [[], 0]);
    assert.deepEqual([X.task(t.id).title, X.task(ids[2]).title, X.event(ids[0]).title, X.project(ids[1]).name], ['Riservato task', 'Riservato figlio', 'Riservato evento', 'Riservato sottoprogetto']);
  }
});

test('«Riporta» sul progetto che ora è di un altro: quello che è rimasto solo qui non parte nemmeno dopo', async () => {
  const { anna, bob, A, x, t } = await handedOver(false);
  db.shareProject(bob, x.id, anna, 'admin');
  await A.syncAll();
  // Da un altro dispositivo: nel file non c'è il task rimasto su questo.
  const doc = await copied(await fresh(anna));
  await pause();
  for (let turn = 1; turn <= 3; turn++) {
    writes(bob, { projects: [{ id: x.id, name: `Rinominato ${turn}` }] });
    const r = await B.restore(A, doc, { overwrite: true });
    assert.equal(inDb('projects', x.id).name, 'Rinominato da Bob', 'preparazione: il progetto torna alla copia');
    assert.deepEqual([await secrets(bob), A.task(t.id)?.title, r.kept, r.failed], [[], 'Riservato task', 1, []], `giro ${turn}`);
  }
});

test('«Riporta» rifiutato sul progetto che ora è di un altro: quello che è rimasto solo qui non parte nemmeno dopo', async () => {
  const { anna, bob, A, x, t } = await handedOver(false);
  db.shareProject(bob, x.id, anna, 'admin');
  const doc = await copied(await fresh(anna));
  await pause();
  writes(bob, { projects: [{ id: x.id, name: 'Rinominato ancora' }] });
  const r = await B.restore(A, doc, { overwrite: true, onStep: (step) => { if (step.startsWith('Ripristino progetti')) db.shareProject(bob, x.id, anna, 'write'); } });
  assert.deepEqual([inDb('projects', x.id).name, r.failed.length], ['Rinominato ancora', 1], 'preparazione: il server rifiuta');
  assert.equal((await B.restore(A, doc)).kept, 1);
  assert.deepEqual([await secrets(bob), A.task(t.id)?.title], [[], 'Riservato task']);
});

for (const overwrite of [false, true]) test(`progetto di un altro che sul server non c'è più, qui più recente della copia${overwrite ? ', con «Riporta»' : ''}: ${overwrite ? 'vale la copia' : 'torna com\'è qui'}`, async () => {
  const bea = newcomer('bea'), bob = newcomer('bob'), back = night(bob, bea), S = device(bea), O = device(bob), rules = (due) => ({ rules: { due } });
  const h = O.saveProject({ name: 'Nome vecchio' }), sec = O.saveSection({ project_id: h.id, name: 'Colonna', config: rules('today') });
  await O.syncAll();
  db.shareProject(bob, h.id, bea, 'admin');
  const doc = await copied(S);
  await pause();
  S.saveProject({ id: h.id, name: 'Nome nuovo', description: 'Scritta dopo' });
  S.saveSection({ id: sec.id, name: 'Colonna nuova', config: rules('tomorrow') });
  await S.syncAll();
  back();
  const r = await B.restore(S, doc, { overwrite }), row = inDb('projects', h.id);
  assert.deepStrictEqual([S.project(h.id).name, row.name, row.description, row.user_id], overwrite ? ['Nome vecchio', 'Nome vecchio', null, bea] : ['Nome nuovo', 'Nome nuovo', 'Scritta dopo', bea]);
  // Le regole delle sezioni sono quelle della copia, e l'esito lo dice.
  const col = inDb('sections', sec.id);
  assert.deepEqual([col.name, JSON.parse(col.config).rules.due], [overwrite ? 'Colonna' : 'Colonna nuova', 'today']);
  assert.deepEqual([r.failed.length, r.kept, r.stats.projects.add], [overwrite ? 0 : 1, 0, 1]);
  if (!overwrite) assert.match(r.failed[0], /regole/i);
  assert.deepEqual((await B.restore(S, doc)).failed, []);
});

test('server uguale alla copia e telefono più recente, con «Riporta»: vale la copia già la prima volta', async (t) => {
  const { uid, S, doc, old, born } = await rolledBack(t);
  const seen = (await B.check(S, doc)).preview(true);
  for (const change of [1, 0]) {
    const r = await B.restore(S, doc, { overwrite: true });
    assert.deepEqual([S.task(old.id).title, (await fresh(uid)).task(old.id).title, S.task(born.id).title], ['Prima', 'Prima', 'Nato dopo']);
    assert.deepEqual([r.stats.tasks.change, r.resent, r.failed], [change, change, []]);
    if (change) assert.deepEqual([seen.stats.tasks, seen.resent], [r.stats.tasks, 1]);
  }
});

test('task eliminato dall\'utente a metà ripristino: resta eliminato e non è un errore', async (t) => {
  let write = null;
  network(t, async (url, body, pass) => { const res = await pass(); if (write && body.projects.length) { const now = write; write = null; now(); } return res; });
  const S = device(newcomer('scrive')), p = S.saveProject({ name: 'Nella copia' }), k = S.saveTask({ title: 'Nella copia', project_id: p.id });
  await S.syncAll();
  const doc = await copied(S);
  S.saveProject({ id: p.id, name: 'Di oggi' });
  S.saveTask({ id: k.id, title: 'Di oggi' });
  await S.syncAll();
  write = () => S.deleteTask(k.id);
  const r = await B.restore(S, doc, { overwrite: true });
  assert.deepStrictEqual([write, inDb('tasks', k.id).deleted, r.failed, r.stats.tasks.change], [null, 1, [], 0]);
});

test('riga da rimandare che è già in coda: per il server è nuova se lì non c\'è', async (t) => {
  const sent = network(t), S = device(newcomer('coda')), [mine, there] = ['Uno', 'Due'].map((title) => S.saveTask({ title }));
  await S.syncAll();
  const server = JSON.parse(JSON.stringify(S.task(there.id)));
  for (const x of [mine, there]) S.saveTask({ id: x.id, notes: 'Scritte adesso' });
  sent.length = 0;
  S.resend({ tasks: [S.task(mine.id), S.task(there.id)] }, { projects: {}, tasks: { [there.id]: { ...server, title: 'Altro' } }, events: {}, alarms: {} });
  await S.syncAll();
  const out = Object.fromEntries(sent.flatMap((b) => b.tasks).map((x) => [x.id, x._base]));
  assert.deepEqual(Object.keys(out).sort(), [mine.id, there.id].sort(), 'partono tutte e due');
  assert.strictEqual(out[mine.id], null);
  assert.equal(out[there.id].title, 'Due');
});

test('un altro mio dispositivo ha già ripristinato con id nuovi: quello che è nato solo qui li segue', async () => {
  let C, born, sub, kid;
  const { anna, bob, A, mine } = await takenAway(() => {}, async (uid, x, one) => {
    C = await fresh(uid);
    born = C.saveTask({ title: 'Riservato nato qui', project_id: x.id, deps: [one.id] });
    kid = C.saveTask({ title: 'Riservato figlio', parent_id: one.id });
    sub = C.saveProject({ name: 'Riservato sotto', parent_id: x.id });
    await C.syncAll();
  });
  await B.restore(A, mine);
  for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(C, mine), X = await fresh(anna), home = live(X, 'projects').find((p) => p.name === 'Comune'), one = live(X, 'tasks').find((k) => k.title === 'Uno');
    for (const S of [X, C]) assert.deepStrictEqual([S.task(born.id).project_id, [...S.task(born.id).deps], S.task(kid.id).parent_id, S.task(kid.id).project_id, S.project(sub.id).parent_id], [home.id, [one.id], one.id, home.id, home.id], `giro ${turn}`);
    assert.deepEqual([r.resent, r.failed], [turn === 1 ? 3 : 0, []]);
    assert.deepEqual(await secrets(bob), []);
  }
});

// Dopo la notturna Anna porta in un progetto nuovo cose che il server ha già
// altrove; quel progetto poi è di Bob. night: dove stavano sul server.
async function movedIn(share, shared) {
  const anna = newcomer('autrice'), bob = newcomer('bob'), carl = newcomer('carlo'), A = device(anna);
  const home = A.saveProject({ name: 'Di prima' }), y = A.saveProject({ name: 'Portato', parent_id: home.id });
  const t = A.saveTask({ title: 'Task', project_id: home.id }), e = A.saveEvent({ title: 'Evento', project_id: home.id }), up = A.saveTask({ title: 'Padre', project_id: home.id });
  A.saveTask({ title: 'Riservato nel portato', project_id: y.id });
  await A.syncAll();
  if (shared) db.shareProject(anna, home.id, carl, 'write');
  await A.syncAll();
  const back = night(anna, bob, carl);
  await pause();
  const x = A.saveProject({ name: 'Comune' });
  await A.syncAll();
  db.shareProject(anna, x.id, bob, 'write');
  const his = await copied(device(bob));
  db.unshareProject(x.id, bob);
  await A.syncAll();
  for (const k of [t, up]) A.saveTask({ id: k.id, title: 'Riservato task', notes: 'Riservate note', project_id: x.id });
  A.saveEvent({ id: e.id, title: 'Riservato evento', project_id: x.id });
  A.saveProject({ id: y.id, name: 'Riservato portato', parent_id: x.id });
  const kid = A.saveTask({ title: 'Riservato figlio', parent_id: up.id });
  await A.syncAll();
  back();
  await B.restore(device(bob), his);
  db.shareProject(bob, x.id, anna, share);
  await A.syncAll();
  assert.deepStrictEqual([inDb('projects', x.id).user_id, A.task(t.id).project_id, inDb('tasks', t.id).project_id, 'was' in A.project(x.id)], [bob, x.id, home.id, true], 'preparazione');
  return { anna, bob, carl, A, x, y, home, t, e, up, kid };
}
for (const share of ['write', 'admin']) for (const shared of [false, true]) for (const overwrite of [false, true]) test(`portati nel progetto che ora è di un altro (${share}), sul server stanno ${shared ? 'in uno condiviso con un terzo' : 'in uno solo mio'}, copia rifatta${overwrite ? ', con «Riporta»' : ''}: nessuno legge altro`, async () => {
  const { anna, bob, carl, A, x, y, home, t, e, up, kid } = await movedIn(share, shared), had = await secrets(carl);
  const doc = await copied(A), at = (kind, id) => doc[kind].find((r) => r.id === id), place = shared ? null : home.id;
  assert.deepStrictEqual([at('tasks', t.id).project_id, at('tasks', up.id).project_id, at('events', e.id).project_id, at('projects', y.id).parent_id], [place, place, place, place]);
  assert.deepStrictEqual([placeOf(at('tasks', kid.id)), at('tasks', kid.id).parent_id], [place, shared ? null : up.id]);
  for (const S of [A, await fresh(anna)]) for (let turn = 1; turn <= 2; turn++) {
    const r = await B.restore(S, doc, { overwrite });
    assert.deepEqual([await secrets(bob), (await secrets(carl)).filter((x) => !had.includes(x)), r.failed], [[], [], []], `giro ${turn}`);
  }
  const X = await fresh(anna);
  assert.deepEqual([X.task(t.id).title, X.project(y.id).name, X.event(e.id).title, X.task(kid.id).title], overwrite ? ['Riservato task', 'Riservato portato', 'Riservato evento', 'Riservato figlio'] : ['Task', 'Portato', 'Evento', 'Riservato figlio']);
  assert.ok(X.project(x.id));
});

// was, «Riporta», id sostitutivo e copia rifatta, uno dopo l'altro.
for (const role of [null, 'write', 'admin']) for (const order of [[false, false], [true, true], [false, true]]) test(`progetto passato a un altro, ${role ? `condiviso (${role})` : 'non condiviso'}, copia rifatta fra i ripristini, «Riporta» ${order.map((x) => (x ? 'sì' : 'no')).join(' e ')}: niente a chi non vedeva, niente sparisce`, async () => {
  const { anna, bob, A, x, one, mine } = await takenAway(NEWS['progetto e task più recenti, uno nato dopo']);
  if (role) { db.shareProject(bob, x.id, anna, role); await A.syncAll(); }
  const all = ['Due', 'Riservato figlio', 'Riservato nato dopo'], docs = [mine];
  for (const overwrite of order) for (let turn = 1; turn <= 2; turn++) {
    for (const doc of [...docs]) {
      const r = await B.restore(A, doc, { overwrite }), titles = live(A, 'tasks').map((k) => k.title);
      assert.deepEqual(await secrets(bob), []);
      for (const title of all) assert.ok(titles.includes(title), `sul telefono c'è «${title}»`);
      assert.deepEqual([r.failed, queued(A)], [[], []]);
      if (!overwrite && !role) assert.ok(titles.includes('Riservato oggi'));
    }
    docs.push(await copied(A));
  }
  // Alla fine anche un dispositivo nuovo ha tutto, dall'ultima copia.
  const F = await fresh(anna);
  assert.deepEqual((await B.restore(F, docs[docs.length - 1])).failed, []);
  for (const title of all) assert.ok(live(F, 'tasks').some((k) => k.title === title), title);
  assert.deepEqual(await secrets(bob), []);
  assert.ok(one);
});

// ── Collegare un server: di chi è quello che c'è sul telefono ──
// Al collegamento il telefono chiede al server quali id può usare, prima di
// mandare qualunque cosa. Finché non è partito tutto resta un segno (linking)
// accanto all'indirizzo del server, così un'interruzione si riprende.
const CHECK = '/api/backup/check', LINKING = /\/api\/(sync|backup\/check)$/;
const isCheck = (url) => url.endsWith(CHECK);
const ofBob = (r) => /^Di Bob/.test(r.title ?? r.name);
const contents = (S) => Object.fromEntries(Object.entries(shape(S)).map(([k, rows]) => [k, rows.filter((r) => !ofBob(r))]));
const idsOf = (S, k) => live(S, k).map((r) => r.id).sort();
// Le righe di una persona sul server, com'erano; rev cambia anche se la riga no.
const rowsOf = (...uids) => B.KINDS.map((k) => db.raw.prepare(`SELECT * FROM ${k} WHERE user_id IN (${uids}) ORDER BY id`).all().filter((r) => !r.inbox_project).map((r) => ({ ...unboxed(r), rev: null })));
// Le righe di una persona non sono più sul server, come su uno nuovo.
function wipe(...uids) {
  db.raw.prepare(`DELETE FROM project_members WHERE project_id IN (SELECT id FROM projects WHERE user_id IN (${uids}))`).run();
  for (const t of ['comments', 'attachments']) db.raw.prepare(`DELETE FROM ${t} WHERE task_id IN (SELECT id FROM tasks WHERE user_id IN (${uids}))`).run();
  for (const k of [...B.KINDS, 'gone']) db.raw.prepare(`DELETE FROM ${k} WHERE user_id IN (${uids})`).run();
}
// Un telefono senza server con la copia ripristinata.
async function offlineCopy(doc, S = device()) {
  await B.restore(S, doc, { storage: S.localStorage });
  await pause();
  return S;
}
// La copia di Anna: quattro task con i loro legami, e un elemento per ogni altro tipo.
const COPIED = 8; // un progetto, quattro task, due eventi, una sveglia
async function fourTasks() {
  const anna = newcomer('anna'), A = device(anna), p = A.saveProject({ name: 'Riservato progetto' });
  const t = A.saveTask({ title: 'Riservato padre', notes: 'Riservate note', project_id: p.id });
  A.saveTask({ title: 'Riservato figlio', parent_id: t.id });
  A.saveTask({ title: 'Riservato seguito', project_id: p.id, deps: [t.id] });
  const alone = A.saveTask({ title: 'Riservato senza progetto' });
  A.saveEvent({ title: 'Riservato evento', project_id: p.id });
  const ext = A.saveEvent({ id: 'go-' + createHash('sha256').update(p.id).digest('base64url').slice(0, 40), title: 'Riservato evento esterno', project_id: p.id });
  A.saveAlarm({ label: 'Riservata sveglia', time: '06:45', days: '12345' });
  A.setPrefs((x) => { x.fav = [p.id]; });
  await A.syncAll();
  return { anna, A, p, t, alone, ext, doc: await copied(A), want: contents(A), before: rowsOf(anna) };
}
// Collegamento finito: server e telefono hanno le stesse cose, con gli stessi id, e sono di chi si è collegato.
async function landed(S, uid, want) {
  const X = await fresh(uid);
  assert.deepEqual(contents(X), want, 'sul server c\'è tutto, coi legami giusti');
  assert.deepEqual(contents(S), want, 'sul telefono c\'è tutto, una volta sola');
  for (const k of B.KINDS) {
    assert.deepEqual(idsOf(S, k), idsOf(X, k));
    for (const r of live(X, k)) if (!ofBob(r)) assert.equal(inDb(k, r.id).user_id, uid);
  }
  assert.deepStrictEqual([queued(S), S.pending(), S.server().linking], [[], false, undefined], 'non resta nulla da fare');
  return X;
}
const lostOf = (S) => { const { deleted = 0, hidden = 0, copies = 0 } = S.takeLost() || {}; return { deleted, hidden, copies }; };
// Quello che l'interfaccia dice a invio finito: il codice è quello di app.js.
const appSrc = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
function notice(S) {
  const said = [], code = [/^ {2}const many = .*$/m, /^ {2}function sayLost\(\) \{[\s\S]*?^ {2}\}$/m].map((re) => appSrc.match(re)[0]);
  vm.runInNewContext([...code, 'sayLost();'].join('\n'), { S, alert: (text) => said.push(text), setTimeout: (fn) => fn() });
  return said;
}

test('copia di Anna senza server, poi account di Bea: arriva tutto, e ripetendo non raddoppia', async () => {
  const x = await fourTasks(), bea = newcomer('bea'), S = await offlineCopy(x.doc);
  connect(S, bea);
  await S.syncAll();
  const X = await landed(S, bea, x.want), [p] = live(X, 'projects');
  assert.equal(live(X, 'tasks').length, 4);
  assert.deepEqual([[...S.prefs().fav], db.projectPrefs(bea).fav], [[p.id], [p.id]]);
  assert.match(live(X, 'events').find((e) => e.title === 'Riservato evento esterno').id, EXTERNAL);
  assert.deepStrictEqual([lostOf(S), S.takeLost()], [{ deleted: 0, hidden: 0, copies: COPIED }, null], 'si dice una volta sola');
  for (const overwrite of [false, true]) {
    const r = await B.restore(S, x.doc, { overwrite });
    assert.deepEqual([r.failed, r.copied], [[], 0]);
    await landed(S, bea, x.want);
  }
  assert.deepEqual(rowsOf(x.anna), x.before, 'le righe di Anna restano com\'erano');
});

for (const lost of ['richiesta', 'risposta']) for (const closed of [false, true]) {
  test(`collegamento interrotto, ${lost} persa${closed ? ', app chiusa e riaperta' : ''}: stesso esito, in qualunque punto`, async (t) => {
    let n = 0, drop = 0;
    network(t, async (url, body, pass) => {
      if (++n !== drop) return pass();
      if (lost === 'risposta') await pass();
      return offline();
    }, LINKING);
    const x = await fourTasks();
    // Le richieste: controllo, progetti, controllo, tutto il resto.
    for (const at of [1, 2, 3, 4]) {
      const bea = newcomer('bea');
      let S = await offlineCopy(x.doc);
      n = 0;
      drop = at;
      connect(S, bea);
      await S.syncAll().catch(() => {});
      const { linking } = S.server();
      drop = 0;
      if (closed) S = device(null, Infinity, undefined, new Map(S.mem));
      await S.syncAll();
      await landed(S, bea, x.want);
      assert.equal(linking, 1, `caduta alla richiesta ${at}: il segno resta fino alla fine`);
      assert.deepEqual(lostOf(S), { deleted: 0, hidden: 0, copies: COPIED });
    }
    assert.deepEqual(rowsOf(x.anna), x.before);
  });
}

test('app chiusa mentre si collega un server: mai collegata al nuovo con la coda a metà', async () => {
  for (const unlinked of [true, false]) {
    const bea = newcomer('bea'), moments = [];
    let S = null;
    // La memoria com'è a ogni scrittura: lì l'app può chiudersi.
    S = device(bea, () => { if (S) moments.push(new Map(S.mem)); return false; });
    const task = S.saveTask({ title: 'Riservato task' }), key = (mem) => JSON.parse(mem.get('raptor.server') || 'null'), old = key(S.mem);
    await S.syncAll();
    const { me, since } = S.snapshot();
    if (unlinked) S.setServer(null);
    moments.length = 0;
    connect(S, bea);
    moments.push(new Map(S.mem));
    // Ancora sul primo, ma da ricontrollare: si sa già chi c'era collegato.
    for (const mem of moments.filter((m) => key(m)?.token === old.token && key(m).linking)) assert.deepStrictEqual(JSON.parse(mem.get('raptor.data.v1')).home, { url: old.url, me, since, shared: {} });
    // Con un server e tutta la coda da rifare c'è sempre il segno, qualunque sia il server.
    for (const mem of moments) if (key(mem) && JSON.parse(mem.get('raptor.data.v1')).dirty.tasks[task.id]) assert.equal(key(mem).linking, 1);
    const after = moments.filter((mem) => key(mem) && key(mem).token !== old.token);
    assert.ok(after.length > 0, 'preparazione');
    for (const mem of after) assert.ok(JSON.parse(mem.get('raptor.data.v1')).dirty.tasks[task.id] && key(mem).linking, unlinked ? 'da scollegata' : 'passando da un server all\'altro');
  }
});

test('il controllo al collegamento dà errore: non parte nulla, e si riprova', async (t) => {
  let answer = null;
  const sent = network(t, (url, body, pass) => (isCheck(url) && answer ? answer() : pass()), LINKING), x = await fourTasks();
  const error = (status) => () => Promise.resolve(Response.json({ error: `Errore ${status}` }, { status }));
  for (const [what, reply] of [['500', error(500)], ['429', error(429)], ['413', error(413)], ['401', error(401)], ['rete assente', offline]]) {
    const bea = newcomer('bea'), S = await offlineCopy(x.doc);
    answer = reply;
    sent.length = 0;
    connect(S, bea);
    await S.syncAll().catch(() => {});
    assert.equal(sent.filter((b) => 'since' in b).length, 0, `${what}: nessun invio`);
    assert.ok(S.status().error, what);
    answer = null;
    await S.syncAll();
    await landed(S, bea, x.want);
  }
});

test('server che non conosce il controllo: si manda con gli id di oggi', async (t) => {
  network(t, (url, body, pass) => (isCheck(url) ? Promise.resolve(Response.json({ error: 'Non trovato' }, { status: 404 })) : pass()), LINKING);
  const S = device(), uid = newcomer('server-vecchio');
  fill(S);
  const ids = B.KINDS.map((k) => idsOf(S, k)), want = contents(S);
  connect(S, uid);
  await S.syncAll();
  await landed(S, uid, want);
  assert.deepEqual(B.KINDS.map((k) => idsOf(S, k)), ids);
  assert.equal(S.takeLost(), null);
});

test('memoria piena al collegamento: a coda vuota il controllo non si ripete, e riaprendo non raddoppia', async (t) => {
  const sent = network(t, undefined, LINKING), asked = () => sent.filter((b) => b.link).length;
  const x = await fourTasks(), bea = newcomer('bea');
  let full = false;
  const S = await offlineCopy(x.doc, device(null, (k) => full && k === 'raptor.data.v1'));
  connect(S, bea);
  full = true;
  await S.syncAll();
  const times = asked();
  assert.ok(times > 0, 'il controllo si fa');
  const closed = new Map(S.mem);
  await S.sync();
  await S.sync();
  assert.equal(asked(), times);
  assert.equal(S.server().linking, 1, 'sul disco c\'è ancora la coda di prima');
  full = false;
  await S.sync();
  assert.equal(asked(), times);
  await landed(S, bea, x.want);
  const R = device(null, Infinity, undefined, closed);
  await R.syncAll();
  await landed(R, bea, x.want);
});

test('scollegare mentre risponde il controllo: sul telefono non cambia nulla', async (t) => {
  let S = null;
  const sent = network(t, async (url, body, pass) => { const res = await pass(); if (S && isCheck(url)) { S.setServer(null); S = null; } return res; }, LINKING);
  const x = await fourTasks(), bea = newcomer('bea'), T = await offlineCopy(x.doc), ids = B.KINDS.map((k) => idsOf(T, k));
  S = T;
  sent.length = 0;
  connect(T, bea);
  await assert.rejects(T.syncAll(), /scollegato/);
  assert.equal(sent.filter((b) => 'since' in b).length, 0);
  assert.deepStrictEqual([B.KINDS.map((k) => idsOf(T, k)), T.takeLost()], [ids, null]);
  connect(T, bea);
  await T.syncAll();
  await landed(T, bea, x.want);
});

test('modifiche scritte mentre risponde il controllo: arrivano', async (t) => {
  let act = null;
  network(t, async (url, body, pass) => { const res = await pass(); if (act) { act(); act = null; } return res; }, LINKING);
  const x = await fourTasks(), bea = newcomer('bea'), S = await offlineCopy(x.doc);
  act = () => { S.saveTask({ id: x.t.id, priority: 3 }); S.saveTask({ title: 'Riservato nato adesso', project_id: x.p.id }); };
  connect(S, bea);
  await S.syncAll();
  const X = await fresh(bea), [p] = live(X, 'projects'), row = (title) => live(X, 'tasks').find((r) => r.title === title);
  assert.deepEqual([row('Riservato padre')?.priority, row('Riservato nato adesso')?.project_id], [3, p?.id]);
  assert.deepEqual([contents(S), queued(S)], [contents(X), []]);
});

test('eliminato sul telefono prima di collegare un altro account: non parte, nemmeno come eliminato', async () => {
  const x = await fourTasks(), bea = newcomer('bea'), S = await offlineCopy(x.doc);
  S.deleteTask(x.alone.id);
  connect(S, bea);
  await S.syncAll();
  await landed(S, bea, { ...x.want, tasks: x.want.tasks.filter((r) => r.title !== 'Riservato senza progetto') });
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND title = ?').get(bea, 'Riservato senza progetto').n, 0);
  assert.equal(lostOf(S).copies, COPIED - 1);
  assert.deepEqual(rowsOf(x.anna), x.before);
});

// Due righe della copia avrebbero un id che sul telefono c'è già.
test('l\'id dato dal controllo è già sul telefono: se ne fa un altro', async (t) => {
  let ids = {};
  network(t, async (url, body, pass) => {
    const res = await pass();
    if (!isCheck(url)) return res;
    const json = await res.json();
    return Response.json({ ...json, ids: { ...json.ids, ...ids } });
  }, LINKING);
  const x = await fourTasks(), bea = newcomer('bea'), S = await offlineCopy(x.doc);
  const mine = S.saveTask({ title: 'Mio' }), ext = S.saveEvent({ id: 'go-' + 'a'.repeat(40), title: 'Mio esterno' });
  ids = { [x.t.id]: mine.id, [x.ext.id]: ext.id };
  connect(S, bea);
  await S.syncAll();
  const X = await fresh(bea);
  assert.deepEqual([live(X, 'tasks').length, live(X, 'events').length], [5, 3]);
  assert.deepEqual([X.task(mine.id).title, X.event(ext.id).title], ['Mio', 'Mio esterno']);
  const copy = live(X, 'events').find((e) => e.title === 'Riservato evento esterno');
  assert.match(copy.id, EXTERNAL);
  assert.ok(![ext.id, x.ext.id].includes(copy.id));
  assert.deepEqual([contents(S), queued(S)], [contents(X), []]);
});

test('nessun sostitutivo libero al collegamento: id nuovo, e il telefono continua a sincronizzare', async () => {
  const x = await fourTasks(), bea = newcomer('bea'), { take, others } = neighbour(bea), S = await offlineCopy(x.doc);
  for (const [kind, id] of [['tasks', x.t.id], ['events', x.ext.id]]) for (let n = 1; n <= 8; n++) take(kind, nthId(bea, id, n));
  connect(S, bea);
  await S.syncAll();
  await others();
  const X = await landed(S, bea, x.want);
  assert.match(live(X, 'events').find((e) => e.title === 'Riservato evento esterno').id, EXTERNAL);
});

for (const [what, kind, pick] of [['progetto', 'projects', 'p'], ['sezione', 'sections', 'sec'], ['task', 'tasks', 't'], ['evento', 'events', 'e'], ['evento di un calendario esterno', 'events', 'ext']]) {
  test(`copia senza server e nota cambiata, id occupato durante il collegamento: ${what}`, async (t) => {
    const copy = await copyOf({ gone: true }), bea = copy.author, { take, others } = neighbour(bea);
    let done = false;
    // Dopo il controllo, appena prima che arrivi l'invio con quella riga.
    network(t, (url, body, pass) => { if (!done && body[kind].some((r) => r.id === copy[pick].id)) { done = true; take(kind, copy[pick].id); } return pass(); });
    const S = await offlineCopy(copy.doc);
    S.saveTask({ id: copy.t.id, notes: 'Riservata nota scritta dopo' });
    connect(S, bea);
    await S.syncAll();
    assert.ok(done, 'preparazione: l\'id è stato occupato');
    await others();
    const X = await fresh(bea);
    assert.deepEqual(reserved(X), { ...copy.want, tasks: copy.want.tasks.map((r) => (r.title === 'Riservato task' ? { ...r, notes: 'Riservata nota scritta dopo' } : r)) });
    for (const k of B.KINDS) for (const r of live(X, k)) if (!ofBob(r)) assert.equal(inDb(k, r.id).user_id, bea);
    assert.deepEqual([contents(S), queued(S)], [contents(X), []]);
    const there = S.snapshot()[kind][copy[pick].id];
    assert.equal(there.name ?? there.title, 'Di Bob');
  });
}

test('una modifica prima di collegarsi come Bea, che ha già la sua copia: arriva solo la modifica', async () => {
  const x = await fourTasks(), bea = newcomer('bea'), W = device(bea);
  assert.deepEqual((await B.restore(W, x.doc)).failed, []);
  const S = await offlineCopy(x.doc), other = W.saveProject({ name: 'Altro' }), t = live(W, 'tasks').find((r) => r.title === 'Riservato padre');
  W.saveTask({ id: t.id, title: 'Riservato, rinominato dal browser', project_id: other.id });
  await W.syncAll();
  await pause();
  S.saveTask({ id: x.t.id, priority: 1 });
  S.saveTask({ id: x.t.id, priority: 2 });
  connect(S, bea);
  await S.syncAll();
  const row = inDb('tasks', t.id);
  assert.deepEqual([row.title, row.project_id, row.priority], ['Riservato, rinominato dal browser', other.id, 2]);
  const X = await fresh(bea);
  assert.equal(live(X, 'tasks').length, 4);
  assert.deepEqual([contents(S), queued(S), S.conflicts().length], [contents(X), [], 0]);
});

test('stesso account, da scollegato la copia di un altro con una riga toccata: arriva come copia mia', async () => {
  const x = await fourTasks(), bea = newcomer('bea'), S = device(bea), mine = S.saveTask({ title: 'Mio' });
  await S.syncAll();
  S.setServer(null);
  await offlineCopy(x.doc, S);
  S.saveTask({ id: x.t.id, notes: 'Riservata nota di Bea' });
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual(mineBy(bea, 'tasks', 'Riservato padre').map((r) => r.notes), ['Riservata nota di Bea']);
  const X = await fresh(bea);
  assert.deepEqual([count(X), X.task(mine.id).title], [{ projects: 1, tasks: 5, events: 2, alarms: 1 }, 'Mio']);
  assert.deepEqual([contents(S), queued(S), lostOf(S).copies], [contents(X), [], COPIED]);
  assert.deepEqual(rowsOf(x.anna), x.before);
});

test('la stessa copia di un altro ripristinata e collegata due volte: nessun errore, e poi non cambia più nulla', async () => {
  const x = await fourTasks(), bea = newcomer('bea'), S = await offlineCopy(x.doc);
  connect(S, bea);
  await S.syncAll();
  S.setServer(null);
  await offlineCopy(x.doc, S);
  connect(S, bea);
  await S.syncAll();
  // Senza server non si sa che è già tornata sotto altri id: limite dichiarato.
  assert.deepEqual(count(await fresh(bea)), { projects: 2, tasks: 8, events: 4, alarms: 2 });
  assert.deepStrictEqual([queued(S), S.server().linking], [[], undefined]);
  const before = rowsOf(bea);
  S.takeLost();
  S.setServer(null);
  connect(S, bea);
  await S.syncAll();
  assert.deepStrictEqual([rowsOf(bea), count(S).tasks, S.takeLost()], [before, 8, null]);
  assert.deepEqual(rowsOf(x.anna), x.before);
});

test('un altro account sullo stesso telefono: le mie righe diventano sue copie, quelle condivise con me si tolgono', async () => {
  const bea = newcomer('bea'), carla = newcomer('carla'), x = await fromAnna(bea, { gone: false }), S = x.S;
  const p = S.saveProject({ name: 'Mio progetto' });
  S.saveTask({ title: 'Mio task', project_id: p.id });
  S.saveAlarm({ label: 'Mia sveglia', time: '07:00', days: '1' });
  await S.syncAll();
  const before = rowsOf(x.anna, bea);
  connect(S, carla);
  await S.syncAll();
  const X = await fresh(carla);
  assert.deepEqual([count(X), count(S)], [{ projects: 1, tasks: 1, events: 0, alarms: 1 }, { projects: 1, tasks: 1, events: 0, alarms: 1 }]);
  assert.equal(live(X, 'tasks')[0].project_id, live(X, 'projects')[0].id);
  assert.deepEqual([idsOf(S, 'tasks'), queued(S), lostOf(S)], [idsOf(X, 'tasks'), [], { deleted: 0, hidden: 3, copies: 3 }]);
  assert.deepEqual(rowsOf(x.anna, bea), before);
});

test('accesso revocato mentre ero scollegato: nessuna copia privata, e si dice quanti elementi si tolgono', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S;
  S.setServer(null);
  await pause();
  S.saveTask({ id: x.t.id, notes: 'Scritte da scollegata' });
  const born = S.saveTask({ title: 'Nato sul telefono', project_id: x.p.id }), before = rowsOf(x.anna);
  db.unshareProject(x.p.id, bea);
  connect(S, bea);
  await S.syncAll();
  const X = await fresh(bea);
  assert.deepEqual([count(X), count(S)], [{ projects: 0, tasks: 1, events: 0, alarms: 0 }, { projects: 0, tasks: 1, events: 0, alarms: 0 }]);
  assert.deepStrictEqual([inDb('tasks', born.id)?.user_id, inDb('tasks', born.id)?.project_id, placeOf(S.task(born.id))], [bea, null, null]);
  assert.deepEqual(rowsOf(x.anna), before);
  assert.deepEqual(queued(S), []);
  assert.deepEqual(notice(S), ['3 elementi di progetti condivisi non sono più accessibili con questo account: li ho tolti dal telefono.']);
  assert.deepEqual(notice(S), [], 'si dice una volta sola');
});

test('accesso revocato, copia ripristinata senza server e poi collegata: diventa mia, e l\'avviso conta tutto', async () => {
  const anna = newcomer('anna'), bea = newcomer('bea'), A = device(anna), p = A.saveProject({ name: 'Di Anna' });
  for (let n = 1; n <= 5; n++) A.saveTask({ title: `Task ${n}`, project_id: p.id });
  A.saveEvent({ title: 'Evento', project_id: p.id });
  await A.syncAll();
  db.shareProject(anna, p.id, bea, 'write');
  const doc = await copied(device(bea)), want = contents(A), before = rowsOf(anna);
  db.unshareProject(p.id, bea);
  const S = await offlineCopy(doc);
  connect(S, bea);
  await S.syncAll();
  await landed(S, bea, want);
  assert.deepEqual(rowsOf(anna), before);
  assert.deepEqual(notice(S), ['7 elementi sono stati salvati come copie nuove: sul server gli originali sono di un\'altra persona o stanno in un altro posto.']);
  assert.deepEqual(notice(S), []);
});

// Quello che non si vede più lascia sul telefono un avviso, che ha solo l'id: non è
// un'eliminazione fatta da chi lo usa, e non parte.
for (const role of ['read', 'write', 'admin']) for (const who of ['Bea', 'Anna']) test(`accesso perso, scollegato, poi si collega ${who} (condiviso: ${role}): sul server non cambia nulla, e sul telefono c'è tutto una volta sola`, async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S, uid = who === 'Bea' ? bea : x.anna;
  db.shareProject(x.anna, x.p.id, bea, role);
  await S.syncAll();
  const before = rowsOf(x.anna);
  await pause();
  db.unshareProject(x.p.id, bea);
  await S.syncAll();
  assert.deepEqual([S.snapshot().projects[x.p.id].deleted, count(S).tasks], [1, 0], 'preparazione: resta l\'avviso');
  await pause();
  S.setServer(null);
  db.shareProject(x.anna, x.p.id, bea, role);
  connect(S, uid);
  await S.syncAll();
  assert.deepEqual(rowsOf(x.anna), before);
  assert.deepEqual(rowsOf(bea).flat(), []);
  assert.deepEqual([idsOf(S, 'projects'), idsOf(S, 'tasks'), idsOf(S, 'events')], [[x.p.id], [x.t.id], [x.e.id]]);
  assert.deepEqual(shape(S), shape(await fresh(uid)));
  assert.deepEqual([queued(S), S.takeLost()], [[], null]);
});

for (const role of ['read', 'write', 'admin']) test(`accesso perso e riavuto da scollegata (${role}), con cose mie in coda e Anna che intanto lavora: nessuna copia, e vale il lavoro di Anna`, async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S;
  const p = S.saveProject({ name: 'Mio' }), t = S.saveTask({ title: 'Mio', project_id: p.id });
  await S.syncAll();
  db.unshareProject(x.p.id, bea);
  await S.syncAll();
  await pause();
  S.setServer(null);
  await x.A.syncAll();
  x.A.saveTask({ id: x.t.id, notes: 'Scritte da Anna' });
  x.A.saveEvent({ id: x.e.id, notes: 'Scritte da Anna' });
  await x.A.syncAll();
  db.shareProject(x.anna, x.p.id, bea, role);
  const before = rowsOf(x.anna, bea);
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual(rowsOf(x.anna, bea), before);
  assert.deepEqual([idsOf(S, 'projects'), idsOf(S, 'tasks'), idsOf(S, 'events')], [[x.p.id, p.id].sort(), [x.t.id, t.id].sort(), [x.e.id]]);
  assert.deepEqual([S.task(x.t.id).notes, S.event(x.e.id).notes, queued(S), S.takeLost()], ['Scritte da Anna', 'Scritte da Anna', [], null]);
});

test('eliminazioni fatte da scollegati: arrivano tutte al server, anche riaprendo l\'app', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false });
  const p = x.S.saveProject({ name: 'Mio' }), t = x.S.saveTask({ title: 'Mio', project_id: p.id }), sub = x.S.saveTask({ title: 'Sotto', parent_id: t.id });
  const loose = x.S.saveTask({ title: 'Senza progetto' }), e = x.S.saveEvent({ title: 'Mio' }), a = x.S.saveAlarm({ label: 'Mia', time: '07:00', days: '1' });
  await x.S.syncAll();
  x.S.setServer(null);
  await pause();
  const S = device(null, Infinity, () => 0, new Map(x.S.mem));
  for (const id of [t.id, loose.id, x.t.id]) S.deleteTask(id);
  for (const id of [e.id, x.e.id]) S.deleteEvent(id);
  S.deleteAlarm(a.id);
  S.deleteProject(p.id);
  await pause();
  const R = device(null, Infinity, () => 0, new Map(S.mem));
  connect(R, bea);
  await R.syncAll();
  const gone = [['tasks', t], ['tasks', sub], ['tasks', loose], ['tasks', x.t], ['events', e], ['events', x.e], ['alarms', a], ['projects', p]];
  assert.deepEqual(gone.map(([k, r]) => [k, r.title ?? r.name ?? r.label, inDb(k, r.id).deleted]), gone.map(([k, r]) => [k, r.title ?? r.name ?? r.label, 1]));
  assert.deepEqual([count(await fresh(bea)), queued(R)], [{ projects: 1, tasks: 0, events: 0, alarms: 0 }, []]);
});

// Bea aveva aperto un elemento di Anna, e intanto le è stato tolto l'accesso.
async function openWhenLost() {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S, told = [];
  await S.syncAll();
  db.unshareProject(x.p.id, bea);
  await S.syncAll();
  await pause();
  S.onDenied((gone) => told.push(gone));
  return { ...x, bea, told, before: rowsOf(x.anna) };
}
// Sullo stesso telefono si collega Anna, o Bea a cui è stato ridato l'accesso: è tutto com'era.
async function unharmed({ anna, bea, S, p, t, e, before }, who) {
  await S.syncAll();
  await pause();
  S.setServer(null);
  if (who === 'Bea') db.shareProject(anna, p.id, bea, 'admin');
  connect(S, who === 'Bea' ? bea : anna);
  await S.syncAll();
  assert.deepEqual(rowsOf(anna), before);
  assert.deepEqual([idsOf(S, 'projects'), idsOf(S, 'tasks'), idsOf(S, 'events'), queued(S)], [[p.id], [t.id], [e.id], []]);
}
const EDITS = {
  task: (S, x) => S.saveTask({ id: x.t.id, notes: 'Scritte da Bea' }),
  evento: (S, x) => S.saveEvent({ id: x.e.id, notes: 'Scritte da Bea' }),
  progetto: (S, x) => S.saveProject({ id: x.p.id, description: 'Scritta da Bea' }),
};
for (const who of ['Anna', 'Bea']) for (const what in EDITS) test(`${what} che non vedo più: la modifica non si salva, si dice, e collegando ${who} resta tutto com'era`, async () => {
  const x = await openWhenLost(), rows = JSON.stringify(B.KINDS.map((k) => x.S.snapshot()[k]));
  const back = EDITS[what](x.S, x), after = JSON.stringify(B.KINDS.map((k) => x.S.snapshot()[k]));
  await unharmed(x, who);
  assert.deepEqual([after, x.told], [rows, [true]]);
  assert.ok(back.id && (back.notes || back.description), 'chi ha chiamato riceve comunque una riga');
});

for (const [what, kind, pick, field, mine, theirs] of [['progetto', 'projects', 'p', 'color', '#111111', '#222222'], ['task', 'tasks', 't', 'project_id', null, 'altro']]) test(`conflitto su un ${what} che non vedo più: non si propone, e sceglierlo da un elenco già aperto non cambia nulla`, async () => {
  const x = await openWhenLost(), { S } = x, c = { kind, id: x[pick].id, field, mine, theirs, kept: 'mine' };
  S.snapshot().conflicts.push(c);
  const offered = S.conflicts().length;
  S.resolveConflict(c, true);
  await unharmed(x, 'Anna');
  assert.deepEqual([offered, x.told, S.snapshot().conflicts.length], [0, [true], 0]);
});

test('Annulla dopo un\'eliminazione già arrivata al server: task, evento e progetto tornano, e non si scambiano per righe che non vedo', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S, told = [];
  S.onDenied((gone) => told.push(gone));
  const p = S.saveProject({ name: 'Mio' }), t = S.saveTask({ title: 'Mio', project_id: p.id });
  await S.syncAll();
  S.deleteTask(x.t.id);
  S.deleteEvent(x.e.id);
  S.deleteProject(p.id);
  await S.syncAll();
  await pause();
  const R = device(null, Infinity, () => 0, new Map(S.mem)); // anche riaprendo l'app
  R.onDenied((gone) => told.push(gone));
  R.saveProject({ id: p.id, deleted: 0 });
  R.saveTask({ id: t.id, project_id: p.id, deleted: 0 });
  R.saveTask({ ...R.task(x.t.id), deleted: 0 });
  R.saveEvent({ id: x.e.id, deleted: 0 });
  await R.syncAll();
  assert.deepEqual(told, []);
  assert.deepEqual([['projects', p], ['tasks', t], ['tasks', x.t], ['events', x.e]].map(([k, r]) => [inDb(k, r.id).deleted, inDb(k, r.id).title ?? inDb(k, r.id).name]), [[0, 'Mio'], [0, 'Mio'], [0, 'Riservato task'], [0, 'Riservato evento']]);
  assert.deepEqual([inDb('tasks', t.id).project_id, inDb('tasks', x.t.id).project_id, inDb('events', x.e.id).project_id], [p.id, x.p.id, x.p.id]);
});

// ── Browser condiviso: più schede, una sola sessione ──────────
// Una scheda del browser: niente app, la memoria (mem) e la sessione (who) in comune con le altre.
function tab(mem, who) {
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const page = { reloads: 0, clock: 0 }, heard = [], window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, dispatchEvent() {}, addEventListener: (type, fn) => { if (type === 'storage') heard.push(fn); } };
  const as = (url, o = {}) => fetch(base + url, { ...o, credentials: undefined, headers: { ...o.headers, Authorization: 'Bearer ' + who.token } });
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: { reload() { page.reloads++; } }, performance: { now: () => page.clock }, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: as, AbortController, crypto });
  const S = window.RaptorStore;
  // Come si apre la pagina: il codice è quello di app.js.
  const enter = () => vm.runInNewContext(`${appSrc.match(/^ {6}const whoami = async[\s\S]*?^ {6}\};$/m)[0]} whoami();`, { S, ui: {}, localStorage });
  return Object.assign(S, { page, enter, hear: (key, oldValue) => { for (const fn of heard) fn({ key, oldValue }); } });
}
const signIn = (who, uid) => { who.token = db.createDevice(uid, 'browser'); };
const onDisk = (mem) => Object.values(JSON.parse(mem.get('raptor.data.v1') || '{"tasks":{}}').tasks).map((r) => r.title);
// Anna ha due schede aperte; nella prima il suo posto lo prende Bea, uscendo Anna o a sessione scaduta.
async function twoTabs({ out = true, meanwhile = () => {} } = {}) {
  const anna = newcomer('anna'), bea = newcomer('bea'), mem = new Map(), who = {};
  signIn(who, anna);
  const one = tab(mem, who);
  await one.enter();
  one.saveTask({ title: 'Di Anna' });
  await one.syncAll();
  const two = tab(mem, who);
  await two.enter();
  await two.syncAll();
  await meanwhile(two);
  if (out) { one.resetLocal(); mem.delete('raptor.owner'); }
  signIn(who, bea);
  const hers = tab(mem, who);
  await hers.enter();
  hers.saveTask({ title: 'Di Bea' });
  await hers.syncAll();
  return { anna, bea, mem, who, two, hers };
}
const titles = (uid) => db.raw.prepare('SELECT title FROM tasks WHERE user_id = ? ORDER BY title').all(uid).map((r) => r.title);
for (const out of [true, false]) test(`due schede, ${out ? 'esce Anna' : 'scade la sessione di Anna'} ed entra Bea: nulla di Anna finisce fra i dati di Bea`, async () => {
  const { anna, bea, mem, who, two } = await twoTabs({ out });
  two.saveTask({ title: 'Scritto nella scheda di prima' });
  await pause();
  assert.deepEqual(onDisk(mem), ['Di Bea'], 'la scheda di prima non riscrive la memoria');
  await two.sync();
  await assert.rejects(two.syncAll(), 'chi aspetta la fine dell\'invio riceve un errore');
  await assert.rejects(two.fetchRaw('/api/backup'));
  assert.deepEqual([onDisk(mem), titles(bea), titles(anna)], [['Di Bea'], ['Di Bea'], ['Di Anna']]);
  assert.ok(two.page.reloads > 0, 'e si ricarica');
  const again = tab(mem, who);
  await again.enter();
  assert.deepEqual((await copied(again)).tasks.map((r) => r.title), ['Di Bea']);
});

test('due schede, entra Bea mentre la scheda di Anna aspetta una risposta: quella risposta non si salva', async () => {
  const real = globalThis.fetch, arrived = gate(), go = gate();
  let hold = false, waiting;
  globalThis.fetch = async (...a) => { const mine = hold; hold = false; const r = await real(...a); if (mine) { arrived.open(); await go.wait; } return r; };
  try {
    const { bea, mem, two } = await twoTabs({ meanwhile: async (S) => { S.saveTask({ title: 'In volo' }); hold = true; waiting = S.sync(); await arrived.wait; } });
    go.open();
    await waiting;
    await pause();
    assert.deepEqual([onDisk(mem), titles(bea)], [['Di Bea'], ['Di Bea']]);
    assert.ok(two.page.reloads > 0);
  } finally { globalThis.fetch = real; }
});

test('due schede, entra Bea: quella di Anna si ricarica una volta sola, e di nuovo solo se dopo mezzo minuto è ancora lì', async () => {
  const { bea, mem, two } = await twoTabs({ out: false }), { page } = two;
  // Quello che succede in una scheda ferma a prima: avvisi dalla memoria in comune, invii, una modifica.
  const busy = async () => {
    for (const key of ['raptor.data.v1', 'raptor.owner', 'raptor.data.v1']) two.hear(key, null);
    for (let i = 0; i < 3; i++) for (const ask of [() => two.syncAll(), () => two.api('/api/me'), () => two.fetchRaw('/api/backup')]) await assert.rejects(ask(), /cambiato l'account/);
    two.saveTask({ title: 'Scritto nella scheda di prima' });
    await pause();
  };
  await busy();
  page.clock = 29000;
  await busy();
  assert.equal(page.reloads, 1);
  // Ricaricamento annullato, o pagina ripresa dalla memoria del browser.
  page.clock = 31000;
  await busy();
  assert.equal(page.reloads, 2);
  assert.deepEqual([onDisk(mem), titles(bea)], [['Di Bea'], ['Di Bea']]);
});

test('due schede: si ricarica appena cambia la persona, non quando rientra la stessa né al primo accesso', async () => {
  const anna = newcomer('anna'), mem = new Map(), who = {};
  signIn(who, anna);
  // Primo accesso, da due schede insieme.
  const one = tab(mem, who), two = tab(mem, who);
  await one.enter();
  two.hear('raptor.owner', null);
  await two.enter();
  // Sessione scaduta con una modifica in coda, e rientra Anna.
  two.saveTask({ title: 'In coda' });
  await pause();
  signIn(who, anna);
  const back = tab(mem, who);
  await back.enter();
  for (const S of [one, two]) S.hear('raptor.data.v1', '{}');
  assert.equal(queued(back).length, 1, 'la coda è rimasta');
  await two.syncAll();
  await back.syncAll();
  assert.deepEqual([titles(anna), one.page.reloads, two.page.reloads, back.page.reloads], [['In coda'], 0, 0, 0]);
  // Anna esce da un'altra scheda.
  mem.delete('raptor.owner');
  two.hear('raptor.owner', String(anna));
  assert.equal(two.page.reloads, 1);
});

test('accesso ridato mentre si tocca quello che non si vedeva più: l\'elemento torna com\'è sul server', async (t) => {
  let hold = false;
  const arrived = gate(), go = gate();
  network(t, async (url, body, pass) => { const mine = hold; hold = false; const r = await pass(); if (mine) { arrived.open(); await go.wait; } return r; });
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S;
  await S.syncAll();
  db.unshareProject(x.p.id, bea);
  await S.syncAll();
  db.shareProject(x.anna, x.p.id, bea, 'write');
  hold = true;
  const run = S.sync();
  await arrived.wait;
  S.deleteTask(x.t.id);
  S.deleteEvent(x.e.id);
  go.open();
  await run;
  assert.deepEqual(queued(S), [], 'il gesto su una riga che non si vedeva non resta in coda');
  // Intanto Anna toglie le note: non devono tornare quelle di prima.
  await x.A.syncAll();
  await pause();
  x.A.saveTask({ id: x.t.id, notes: '' });
  await x.A.syncAll();
  await S.syncAll();
  assert.deepEqual([S.task(x.t.id).title, S.task(x.t.id).deleted, S.event(x.e.id).deleted, S.conflicts().length], ['Riservato task', 0, 0, 0]);
  assert.deepEqual([S.task(x.t.id).notes, inDb('tasks', x.t.id).notes, inDb('tasks', x.t.id).deleted], ['', '', 0]);
});

test('avviso del collegamento: una finestra sola, con quello che c\'è da dire', () => {
  const say = (lost) => { let left = lost; return notice({ pending: () => false, takeLost: () => { const now = left; left = null; return now; } }); };
  const parts = { deleted: /2 elementi della copia erano stati eliminati sul server: restano eliminati/, hidden: /3 elementi di progetti condivisi non sono più accessibili con questo account: li ho tolti dal telefono/,
    copies: /4 elementi sono stati salvati come copie nuove: sul server gli originali sono di un'altra persona o stanno in un altro posto\./ };
  const lost = { deleted: 2, hidden: 3, copies: 4 };
  for (const keys of [['deleted'], ['hidden'], ['copies'], ['hidden', 'copies'], ['deleted', 'hidden', 'copies']]) {
    const said = say(Object.fromEntries(keys.map((k) => [k, lost[k]])));
    assert.equal(said.length, 1, keys.join());
    for (const k in parts) assert.equal(parts[k].test(said[0]), keys.includes(k), `${keys}: ${said[0]}`);
    assert.doesNotMatch(said[0], /undefined|NaN/);
  }
  assert.deepStrictEqual(say(null), []);
});

test('copia con un progetto altrui che vedo ancora: resta quello, con la mia modifica', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = await offlineCopy(x.doc);
  S.saveTask({ id: x.t.id, notes: 'Scritte da scollegata' });
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual([count(S), count(await fresh(bea))], [{ projects: 1, tasks: 1, events: 1, alarms: 0 }, { projects: 1, tasks: 1, events: 1, alarms: 0 }]);
  assert.deepStrictEqual([inDb('tasks', x.t.id).notes, S.project(x.p.id).role, rowsOf(bea).flat().length, S.takeLost()], ['Scritte da scollegata', 'admin', 0, null]);
});

for (const restored of [false, true]) test(`progetto altrui che ora è di un terzo, ${restored ? 'nella copia ripristinata senza server' : 'già sul telefono'}: il terzo non riceve nulla`, async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), mine = x.S.saveTask({ title: 'Riservato mio' });
  await x.S.syncAll();
  x.S.setServer(null);
  const S = restored ? await offlineCopy(x.doc) : x.S;
  await pause();
  S.saveTask({ id: x.t.id, notes: 'Riservata nota scritta dopo' });
  if (!restored) S.saveTask({ id: mine.id, project_id: x.p.id }); // già arrivato, spostato lì da scollegata
  const born = S.saveTask({ title: 'Riservato nato dopo', project_id: x.p.id }), sub = S.saveProject({ name: 'Riservato sotto', parent_id: x.p.id });
  const deep = S.saveTask({ title: 'Riservato nel sotto', project_id: sub.id });
  wipe(x.anna);
  const { take, others } = neighbour(bea);
  take('projects', x.p.id);
  take('tasks', x.t.id, { project_id: x.p.id });
  take('events', x.e.id, { project_id: x.p.id });
  connect(S, bea);
  await S.syncAll();
  await others();
  const [p, ...more] = mineBy(bea, 'projects', 'Riservato progetto'), at = (k, id) => [inDb(k, id)?.user_id, inDb(k, id)?.project_id ?? inDb(k, id)?.parent_id ?? null];
  assert.deepEqual([!!p, more.length], [restored, 0]);
  const home = restored ? p.id : null;
  assert.deepStrictEqual([at('tasks', born.id), at('projects', sub.id), at('tasks', deep.id), at('tasks', mine.id)], [[bea, home], [bea, home], [bea, sub.id], [bea, null]]);
  assert.deepEqual(mineBy(bea, 'tasks', 'Riservato task').map((r) => [r.notes, r.project_id]), restored ? [['Riservata nota scritta dopo', home]] : []);
  assert.deepEqual([S.project(x.p.id).name, S.task(x.t.id).title], ['Di Bob', 'Di Bob']);
  assert.deepEqual([contents(S), queued(S)], [contents(await fresh(bea)), []]);
  assert.deepEqual(lostOf(S), { deleted: 0, hidden: restored ? 0 : 3, copies: restored ? 3 : 0 });
});

test('il proprietario ha cambiato nome utente: il progetto che vedo ancora resta, con le modifiche non inviate', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S;
  S.setServer(null);
  await pause();
  S.saveTask({ id: x.t.id, notes: 'Scritte da scollegata' });
  S.saveProject({ id: x.p.id, description: 'Descrizione scritta da scollegata' });
  const born = S.saveTask({ title: 'Nato sul telefono', project_id: x.p.id });
  db.updateUser(x.anna, { username: `${db.personOf(x.anna).username}-nuovo` }, { admin: true });
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual([inDb('tasks', x.t.id).notes, inDb('projects', x.p.id).description, inDb('tasks', born.id)?.project_id], ['Scritte da scollegata', 'Descrizione scritta da scollegata', x.p.id]);
  assert.deepEqual([count(S), count(await fresh(bea))], [{ projects: 1, tasks: 2, events: 1, alarms: 0 }, { projects: 1, tasks: 2, events: 1, alarms: 0 }]);
  assert.deepStrictEqual([rowsOf(bea)[0].length, queued(S), S.takeLost()], [0, [], null]);
});

test('server nuovo e vuoto: i progetti condivisi arrivano, e sono miei', async () => {
  for (const role of ['admin', 'write', 'read']) for (const restored of [false, true]) {
    const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false });
    db.shareProject(x.anna, x.p.id, bea, role);
    await x.S.syncAll();
    x.S.setServer(null);
    const S = restored ? await offlineCopy(await copied(x.S)) : x.S, want = contents(S), uid = newcomer('server-nuovo');
    wipe(x.anna, bea);
    connect(S, uid);
    await S.syncAll();
    await landed(S, uid, want);
    assert.deepStrictEqual([S.project(x.p.id)?.role, S.task(x.t.id)?.project_id, S.takeLost()], ['owner', x.p.id, null], `${role}, ${restored ? 'dalla copia' : 'dal telefono'}`);
  }
});

test('progetto altrui che sul server non c\'è più, e ne ho già una copia mia: parte con il suo id', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S, W = device(bea);
  S.setServer(null);
  // La copia mia nasce dal browser: sul telefono c'è solo l'originale.
  db.unshareProject(x.p.id, bea);
  assert.deepEqual((await B.restore(W, x.doc)).failed, []);
  assert.deepStrictEqual([count(W).projects, W.project(x.p.id)], [1, null], 'preparazione: una copia, con un altro id');
  wipe(x.anna);
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual([inDb('projects', x.p.id)?.user_id, inDb('tasks', x.t.id)?.user_id], [bea, bea]);
  assert.deepStrictEqual([count(await fresh(bea)), S.takeLost()], [{ projects: 2, tasks: 2, events: 2, alarms: 0 }, null]);
});

test('progetto altrui che non vedevo più, e ora sul server non c\'è: gli avvisi rimasti non tolgono quello che sta partendo', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S, want = contents(S);
  await S.syncAll();
  S.setServer(null);
  db.unshareProject(x.p.id, bea);
  wipe(x.anna);
  connect(S, bea);
  await S.syncAll();
  await landed(S, bea, contents(S));
  assert.deepEqual([contents(S), inDb('tasks', x.t.id)?.user_id, inDb('events', x.e.id)?.user_id], [want, bea, bea]);
});

test('stesso account, scollega e ricollega: non cambia nulla', async () => {
  const { anna, bob, A, q } = await subOfBob(), x = await fromAnna(anna, { gone: false });
  fill(A);
  const gone = A.saveTask({ title: 'Da eliminare' });
  await A.syncAll();
  const before = rowsOf(anna, bob, x.anna), ids = B.KINDS.map((k) => idsOf(A, k));
  for (const via of [() => { A.setServer(null); connect(A, anna); }, () => connect(A, anna)]) {
    via();
    await A.syncAll();
    assert.deepEqual(rowsOf(anna, bob, x.anna), before);
    assert.deepStrictEqual([B.KINDS.map((k) => idsOf(A, k)), queued(A), A.takeLost()], [ids, [], null]);
  }
  // Da scollegato si elimina una riga mia e se ne cambia una in un sottoprogetto creato da Bob.
  A.setServer(null);
  await pause();
  A.deleteTask(gone.id);
  A.saveProject({ id: q.id, name: 'Rinominato' });
  connect(A, anna);
  await A.syncAll();
  assert.deepStrictEqual([inDb('tasks', gone.id).deleted, inDb('projects', q.id).name, A.takeLost()], [1, 'Rinominato', null]);
});

for (const who of ['lui', 'io']) test(`stesso account, task di Bob spostato fra due miei progetti mentre ero scollegata, lo sposto ${who === 'io' ? 'io' : 'non io'}: resta uno`, async () => {
  const anna = newcomer('anna'), bob = newcomer('bob'), S = device(anna), O = device(bob);
  const from = S.saveProject({ name: 'Da qui' }), into = S.saveProject({ name: 'A qui' });
  await S.syncAll();
  for (const p of [from, into]) db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  const t = O.saveTask({ title: 'Di Bob', project_id: from.id });
  await O.syncAll();
  db.addComment(bob, t.id, 'Commento');
  attach(bob, t.id, 'file.txt', Buffer.from('Contenuto'));
  await S.syncAll();
  S.setServer(null);
  await pause();
  (who === 'io' ? S : O).saveTask({ id: t.id, project_id: into.id });
  await O.syncAll();
  connect(S, anna);
  await S.syncAll();
  for (const X of [S, await fresh(anna)]) assert.deepEqual(live(X, 'tasks').map((r) => [r.id, r.project_id]), [[t.id, into.id]]);
  assert.deepStrictEqual([db.listComments(t.id).length, db.listAttachments(t.id).length, rowsOf(anna, bob)[2].length, S.takeLost()], [1, 1, 1, null]);
});

test('stesso account, mio task in un progetto altrui da cui mi tolgono mentre ero scollegata: resta al proprietario, e l\'app lo dice', async () => {
  const bea = newcomer('bea'), { bob, hall } = neighbour(bea), S = device(bea);
  await S.syncAll();
  const t = S.saveTask({ title: 'Mio', project_id: hall });
  await S.syncAll();
  S.setServer(null);
  await pause();
  S.saveTask({ id: t.id, notes: 'Scritte da scollegata' });
  db.unshareProject(hall, bea);
  connect(S, bea);
  await S.syncAll();
  for (const X of [S, await fresh(bea)]) assert.deepEqual(live(X, 'tasks'), []);
  assert.deepEqual([inDb('tasks', t.id).user_id, inDb('tasks', t.id).notes, S.takeLost()], [bob, '', { hidden: 2 }]);
});

// Un progetto che era mio e sul server ora è di un altro (was, o non ancora
// saputo): collegandosi non gli si porta niente che non legga già.
const DOWN = { 'al primo colpo': null, 'con l\'invio che cade': (body) => 'since' in body, 'con la rete che cade dopo i progetti': (body) => 'since' in body && !body.projects.length };
for (const role of [null, 'write', 'admin']) for (const known of [true, false]) for (const how in DOWN) test(`progetto passato a un altro, ${role ? `condiviso (${role})` : 'non condiviso'}, ${known ? 'saputo prima di scollegare' : 'mentre ero scollegato'}, poi ricollego ${how}: niente a chi non vedeva, niente sparisce`, async (t) => {
  let down = null, A = null;
  network(t, (url, body, pass) => (down?.(body) ? offline() : pass()), LINKING);
  const x = await takenAway((S, p, one) => {
    A = S;
    NEWS['progetto e task più recenti, uno nato dopo'](S, p, one);
  }, () => { if (!known) A.setServer(null); }), { anna, bob } = x;
  if (role) db.shareProject(bob, x.x.id, anna, role);
  if (known) {
    await A.syncAll();
    assert.equal(!!A.project(x.x.id)?.was, !!role, 'preparazione');
    A.setServer(null);
  }
  await pause();
  A.saveTask({ title: 'Riservato da scollegata', project_id: x.x.id });
  const edited = !!A.task(x.one.id);
  if (edited) A.saveTask({ id: x.one.id, notes: 'Riservate da scollegata' });
  const all = live(A, 'tasks').map((r) => r.title).filter((v) => /^Riservat/.test(v));
  assert.ok(all.includes('Riservato da scollegata') && all.includes('Riservato nato dopo'), 'preparazione');
  const his = rowsOf(bob);
  down = DOWN[how];
  connect(A, anna);
  await A.syncAll().catch(() => {});
  if (down) assert.ok(queued(A).length, 'preparazione: non è partito tutto');
  down = null;
  assert.deepEqual(await secrets(bob), [], 'dopo il primo tentativo');
  for (let turn = 1; turn <= 2; turn++) {
    await A.syncAll();
    assert.deepEqual(await secrets(bob), [], `giro ${turn}`);
    for (const S of [A, await fresh(anna)]) for (const title of all) assert.equal(live(S, 'tasks').filter((r) => r.title === title).length, 1, `giro ${turn}: «${title}»`);
    if (edited) for (const S of [A, await fresh(anna)]) assert.equal(live(S, 'tasks').filter((r) => r.notes === 'Riservate da scollegata').length, 1, `giro ${turn}: la modifica resta`);
    assert.deepStrictEqual([queued(A), A.server().linking], [[], undefined]);
    assert.deepStrictEqual(rowsOf(bob), his, 'le righe di Bob restano com\'erano, e dove stavano');
  }
});

test('fra un tentativo e l\'altro il server torna indietro, e il progetto già partito ora è di un altro: arriva tutto', async (t) => {
  let down = false, A = null;
  network(t, (url, body, pass) => (down && 'since' in body && !body.projects.length ? offline() : pass()), LINKING);
  const { anna, bob, x } = await takenAway((S, p, one) => {
    A = S;
    NEWS['progetto e task più recenti, uno nato dopo'](S, p, one);
  }, async (uid, p) => {
    A.setServer(null);
    connect(A, uid);
    down = true;
    await A.syncAll().catch(() => {});
    down = false;
    assert.ok(!queued(A).includes(p.id) && queued(A).length, 'preparazione: solo il progetto è partito');
  });
  const want = tree(A);
  for (let turn = 1; turn <= 2; turn++) {
    await A.syncAll();
    for (const S of [A, await fresh(anna)]) assert.deepEqual(tree(S), want, `giro ${turn}`);
    assert.deepStrictEqual([await secrets(bob), queued(A), A.server().linking], [[], [], undefined]);
    assert.equal(inDb('projects', x.id).user_id, bob);
  }
});

for (const share of ['write', 'admin']) for (const shared of [false, true]) test(`portati nel progetto che ora è di un altro (${share}), sul server stanno ${shared ? 'in uno condiviso con un terzo' : 'in uno solo mio'}, scollega e ricollega: nessuno legge altro`, async () => {
  const { anna, bob, carl, A, home, t } = await movedIn(share, shared), had = await secrets(carl);
  const titles = live(A, 'tasks').map((r) => r.title).filter((v) => /^Riservat/.test(v)).sort();
  A.setServer(null);
  connect(A, anna);
  for (let turn = 1; turn <= 2; turn++) {
    await A.syncAll();
    assert.deepEqual([await secrets(bob), (await secrets(carl)).filter((v) => !had.includes(v)), queued(A)], [[], [], []], `giro ${turn}`);
    assert.deepStrictEqual([inDb('tasks', t.id).title, inDb('tasks', t.id).project_id], ['Task', home.id], 'quello che sul server sta altrove resta lì, com\'era');
    for (const S of [A, await fresh(anna)]) assert.deepEqual(live(S, 'tasks').map((r) => r.title).filter((v) => /^Riservat/.test(v)).sort(), titles, `giro ${turn}`);
  }
});

// Un secondo server, vuoto, dove il mio numero di utente è lo stesso del primo:
// tiene quello che riceve, ed è mio. down: gli invii che cadono.
function second(t, uid, { ids = {}, down = () => false } = {}) {
  const has = Object.fromEntries(B.KINDS.map((k) => [k, new Map()]));
  const sent = network(t, async (url, body, pass) => {
    if (!url.startsWith('http://secondo.')) return pass();
    if (isCheck(url)) {
      const vacant = Object.fromEntries(B.KINDS.map((k) => [k, (body[k] || []).map((x) => (Array.isArray(x) ? x[0] : x)).filter((id) => !has[k].has(ids[id] ?? id))]));
      return Response.json({ me: uid, ids, people: {}, absent: vacant, vacant, seen: {}, comments: [], attachments: [], templates: [] });
    }
    if (!body) return Response.json({ rev: 7, me: uid, rrule: 1, ...Object.fromEntries(B.KINDS.map((k) => [k, [...has[k].values()]])) });
    if (down(body)) return offline();
    for (const k of B.KINDS) for (const { _base, theirs, was, owner, people, ...row } of body[k]) has[k].set(row.id, k === 'projects' ? { ...row, role: 'owner', people: [] } : row);
    return Response.json({ rev: 7, me: uid, rrule: 1, ...Object.fromEntries(B.KINDS.map((k) => [k, body[k].map((x) => has[k].get(x.id))])) });
  }, /\/api\/(sync(\?since=0)?|backup\/check)$/);
  return { sent, url: 'http://secondo.esempio', token: 'x' };
}
test('collegamento a un altro server iniziato e non finito, poi ritorno al primo: non cambia nessun id', async (t) => {
  const anna = newcomer('anna'), bob = newcomer('bob'), { sent, url, token } = second(t, anna, { down: (body) => !body.projects.length }), S = device(anna), O = device(bob);
  const from = S.saveProject({ name: 'Da qui' }), into = S.saveProject({ name: 'A qui' });
  await S.syncAll();
  for (const p of [from, into]) db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  const his = O.saveTask({ title: 'Di Bob', project_id: from.id });
  await O.syncAll();
  await S.syncAll();
  sent.length = 0;
  S.setServer({ url, token });
  await S.syncAll().catch(() => {});
  assert.ok(sent.some((b) => b.projects?.length && 'since' in b), 'preparazione: i progetti sono partiti');
  assert.ok(queued(S).includes(his.id), 'preparazione: il resto no');
  O.saveTask({ id: his.id, project_id: into.id });
  await O.syncAll();
  const before = rowsOf(anna, bob);
  connect(S, anna);
  await S.syncAll();
  assert.deepEqual(rowsOf(anna, bob), before);
  assert.deepStrictEqual([live(S, 'tasks').map((r) => [r.id, r.project_id]), S.takeLost()], [[[his.id, into.id]], null]);
});

// Un server nuovo che cade a metà, poi si torna a quello di sempre.
async function halfway(t, down) {
  const anna = newcomer('anna'), bob = newcomer('bob'), two = second(t, anna, { down }), S = device(anna), O = device(bob);
  const p = S.saveProject({ name: 'Mio' }), mine = S.saveTask({ title: 'Mio task', notes: 'n0', project_id: p.id }), k = S.saveTask({ title: 'Titolo della copia' });
  await S.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  const his = O.saveTask({ title: 'Di Bob nel mio', project_id: p.id }), o = O.saveProject({ name: 'Progetto di Bob' }), sub = O.saveProject({ name: 'Di Bob dentro il mio', parent_id: p.id });
  for (const n of ['Uno', 'Due']) O.saveTask({ title: `${n} di Bob`, project_id: o.id });
  await O.syncAll();
  db.shareProject(bob, o.id, anna, 'write');
  await S.syncAll();
  const doc = await copied(S);
  await pause();
  S.saveTask({ id: k.id, title: 'Titolo di oggi' });
  await S.syncAll();
  return { anna, bob, S, O, two, p, mine, k, his, o, sub, doc };
}
const HALF = { 'nessun invio arriva': () => true, 'arrivano solo i progetti': (body) => !body.projects.length };
for (const how in HALF) for (const via of ['scollegando', 'direttamente']) for (const restored of [false, true]) test(`server nuovo, ${how}, poi ritorno al primo ${via}${restored ? ', con una copia vecchia ripristinata in mezzo' : ''}: niente doppio, e resta il lavoro di oggi`, async (t) => {
  const { anna, bob, S, O, two, mine, k, his, o, sub, doc } = await halfway(t, HALF[how]);
  await pause();
  const W = await fresh(anna);
  W.saveTask({ id: mine.id, title: 'Rinominato dal browser' });
  await W.syncAll();
  await pause();
  // In coda quando si scollega: ha la sua riga di partenza, e i due cambiamenti si uniscono.
  S.saveTask({ id: mine.id, notes: 'n1' });
  S.setServer(null);
  if (restored) await B.restore(S, doc, { storage: S.localStorage });
  const before = rowsOf(anna, bob).map((l) => l.map((r) => r.id)), bobSaw = live(await fresh(bob), 'tasks').length;
  S.setServer(two);
  await S.syncAll().catch(() => {});
  assert.ok(S.status().error && queued(S).length, 'preparazione: è caduto');
  if (via === 'scollegando') S.setServer(null);
  connect(S, anna);
  await S.syncAll();
  const X = await fresh(anna);
  assert.deepEqual(rowsOf(anna, bob).map((l) => l.map((r) => r.id)), before);
  assert.deepStrictEqual([inDb('tasks', k.id).title, inDb('tasks', mine.id).title, inDb('tasks', mine.id).notes], ['Titolo di oggi', 'Rinominato dal browser', 'n1']);
  assert.equal(live(await fresh(bob), 'tasks').length, bobSaw);
  assert.deepEqual(contents(S), contents(X));
  assert.deepStrictEqual([S.project(o.id).role, 'was' in S.project(o.id), S.project(sub.id).owner, 'was' in S.project(sub.id), S.task(his.id).title], ['write', false, X.project(sub.id).owner, false, 'Di Bob nel mio']);
  assert.deepStrictEqual([queued(S), S.server().linking, S.takeLost()], [[], undefined, null]);
});

test('server nuovo che prende i progetti e cade, poi ritorno al primo, dove l\'accesso mi è stato tolto: nessuna copia mia', async (t) => {
  const { anna, bob, S, two, o } = await halfway(t, HALF['arrivano solo i progetti']);
  S.setServer(two);
  await S.syncAll().catch(() => {});
  assert.equal(S.project(o.id).role, 'owner', 'preparazione: per il server nuovo è mio');
  db.unshareProject(o.id, anna);
  const before = rowsOf(anna, bob);
  connect(S, anna);
  await S.syncAll();
  assert.deepEqual(rowsOf(anna, bob), before);
  assert.deepEqual([!!S.project(o.id), lostOf(S)], [false, { deleted: 0, hidden: 3, copies: 0 }]);
});

// Un progetto che era mio e ora è di Bob: il server di mezzo lo dà come mio, ma tornando al primo è ancora suo.
for (const extra of ['nato lì', 'tornato dalla copia', 'spostato lì']) test(`progetto passato a un altro, server nuovo che prende i progetti e cade, poi ritorno al primo con un task ${extra}: resta privato, e non sparisce niente`, async (t) => {
  const two = second(t, 0, { down: (body) => !body.projects.length });
  let A = null, doc = null, solo = null;
  const { anna, bob, x } = await takenAway((S, p, one) => {
    A = S;
    NEWS['progetto e task più recenti, uno nato dopo'](S, p, one);
    solo = S.saveTask({ title: 'Riservato solo mio' });
  }, async () => { doc = await copied(A); });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  assert.deepStrictEqual([A.project(x.id).was, await secrets(bob)], [1, []], 'preparazione');
  A.setServer(null);
  A.setServer(two);
  await A.syncAll().catch(() => {});
  assert.deepStrictEqual([A.project(x.id).role, !!A.status().error], ['owner', true], 'preparazione: per il server nuovo è mio');
  A.setServer(null);
  await pause();
  if (extra === 'nato lì') A.saveTask({ title: 'Riservato nato lì', project_id: x.id });
  if (extra === 'spostato lì') A.saveTask({ id: solo.id, project_id: x.id });
  if (extra === 'tornato dalla copia') await B.restore(A, doc, { storage: A.localStorage, overwrite: true });
  // Il progetto rimandato ne aggiorna la data, non il contenuto.
  const same = () => rowsOf(bob).map((rows) => rows.map((r) => ({ ...r, updated_at: null }))), titles = [...new Set(live(A, 'tasks').map((r) => r.title))], his = same();
  connect(A, anna);
  for (let turn = 1; turn <= 2; turn++) {
    await A.syncAll();
    assert.deepEqual(await secrets(bob), [], `giro ${turn}`);
    assert.deepStrictEqual(same(), his, `giro ${turn}`);
    for (const S of [A, await fresh(anna)]) for (const title of titles) assert.ok(live(S, 'tasks').some((r) => r.title === title), `giro ${turn}: «${title}»`);
    assert.deepStrictEqual([queued(A), A.server().linking], [[], undefined]);
  }
});

for (const back of [false, true]) test(`progetto passato a un altro, poi un server nuovo${back ? ' che prende i progetti e cade, e ritorno al primo' : ''}: ogni task resta nel suo progetto, una volta sola`, async (t) => {
  const two = second(t, 0, { down: (body) => back && !body.projects.length });
  let A = null;
  const { anna, bob, x } = await takenAway((S) => { A = S; });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  assert.equal(A.project(x.id).was, 1, 'preparazione');
  const want = tree(A), his = rowsOf(bob);
  A.setServer(null);
  A.setServer(two);
  await A.syncAll().catch(() => {});
  assert.equal(!!A.status().error, back, 'preparazione');
  assert.deepStrictEqual([tree(A), A.project(x.id).role], [want, 'owner'], 'sul server nuovo');
  if (back) {
    connect(A, anna);
    await A.syncAll();
    for (const S of [A, await fresh(anna)]) assert.deepEqual(tree(S), want, 'tornando al primo');
    assert.deepStrictEqual(rowsOf(bob), his);
  }
  assert.deepStrictEqual([queued(A), A.server().linking, A.takeLost()], [[], undefined, null]);
});

// Quello che scrivo lì è privato, chiunque sia il proprietario quando si manda.
test('progetto passato a un altro, che fra un tentativo e il successivo cambia ancora proprietario: il task nato qui resta mio e privato', async (t) => {
  let down = false;
  network(t, (url, body, pass) => (down && 'since' in body && !body.projects.length ? offline() : pass()), LINKING);
  const anna = newcomer('anna'), bob = newcomer('bob'), carl = newcomer('carl'), dora = newcomer('dora'), A = device(anna), E = device(dora);
  const q = E.saveProject({ name: 'Di tutti' }), p = A.saveProject({ name: 'Era mio' });
  await A.syncAll();
  await E.syncAll();
  for (const u of [anna, bob, carl]) db.shareProject(dora, q.id, u, 'write');
  const owner = async (uid) => {
    db.raw.prepare('DELETE FROM projects WHERE id = ?').run(p.id);
    const D = await fresh(uid);
    D.saveProject({ id: p.id, name: 'Era mio', parent_id: q.id });
    await D.syncAll();
  };
  await owner(bob);
  await A.syncAll();
  assert.equal(A.project(p.id).was, 1, 'preparazione');
  A.setServer(null);
  await pause();
  A.saveTask({ title: 'Primo' });
  down = true;
  connect(A, anna);
  await A.syncAll().catch(() => {});
  assert.ok(A.status().error && queued(A).length, 'preparazione: il primo tentativo non finisce');
  const born = A.saveTask({ title: 'Riservato nato qui', project_id: p.id });
  down = false;
  await owner(carl);
  await A.syncAll();
  assert.deepEqual([await secrets(bob), await secrets(carl), await secrets(dora)], [[], [], []]);
  for (const S of [A, await fresh(anna)]) assert.deepStrictEqual([S.task(born.id)?.title, placeOf(S.task(born.id))], ['Riservato nato qui', null]);
  assert.deepStrictEqual([queued(A), A.server().linking], [[], undefined]);
});

test('riga tolta al secondo controllo, mentre sul server la vedo ancora: torna com\'è là', async () => {
  const anna = newcomer('anna'), bea = newcomer('bea'), carl = newcomer('carl'), A = device(anna), C = device(carl);
  const from = C.saveProject({ name: 'Di Carl' }), into = A.saveProject({ name: 'Di Anna' });
  await A.syncAll();
  await C.syncAll();
  db.shareProject(carl, from.id, bea, 'write');
  for (const u of [bea, carl]) db.shareProject(anna, into.id, u, 'write');
  const t1 = C.saveTask({ title: 'Di Carl', project_id: from.id });
  await C.syncAll();
  const S = await fresh(bea);
  await pause();
  S.saveTask({ id: t1.id, notes: 'In coda' });
  S.setServer(null);
  S.saveTask({ id: t1.id, project_id: into.id });
  // Carl non è più nel progetto dove l'ho spostato: il telefono lo sa solo dopo aver mandato i progetti.
  db.unshareProject(into.id, carl);
  const before = rowsOf(carl);
  connect(S, bea);
  await S.syncAll();
  for (const X of [S, await fresh(bea)]) assert.deepEqual(live(X, 'tasks').map((r) => [r.id, r.notes, r.project_id]), [[t1.id, '', from.id]]);
  assert.deepStrictEqual([rowsOf(carl), lostOf(S), queued(S)], [before, { deleted: 0, hidden: 1, copies: 0 }, []]);
});

// Un task di Carl in un progetto di Anna condiviso con me, che cambia progetto mentre sono scollegata.
for (const sub of [false, true]) for (const [what, me, note] of [['lo sposta lui', false, false], ['lo sposta lui, e io scrivo una nota', false, true], ['lo sposto io', true, false], ['lo sposto io, con una nota', true, true]]) test(`stesso account, task di un terzo fra due progetti altrui${sub ? ', uno dentro l\'altro' : ''}, ${what}: resta uno, con tutto`, async () => {
  const anna = newcomer('anna'), bea = newcomer('bea'), carl = newcomer('carl'), A = device(anna);
  const from = A.saveProject({ name: 'Da qui' }), into = A.saveProject({ name: 'A qui', ...(sub && { parent_id: from.id }) });
  await A.syncAll();
  for (const p of sub ? [from] : [from, into]) for (const u of [bea, carl]) db.shareProject(anna, p.id, u, 'write');
  const C = await fresh(carl), t = C.saveTask({ title: 'Di Carl', notes: 'prima', project_id: from.id });
  await C.syncAll();
  const S = await fresh(bea);
  await pause();
  if (note) S.saveTask({ id: t.id, notes: 'Scritte prima di scollegare' });
  S.setServer(null);
  await pause();
  (me ? S : C).saveTask({ id: t.id, project_id: into.id });
  await C.syncAll();
  connect(S, bea);
  await S.syncAll();
  const want = [[t.id, note ? 'Scritte prima di scollegare' : 'prima', into.id]];
  for (const X of [S, await fresh(bea), await fresh(carl)]) assert.deepEqual(live(X, 'tasks').map((r) => [r.id, r.notes, r.project_id]), want);
  assert.deepStrictEqual([inDb('tasks', t.id).user_id, notice(S), queued(S)], [carl, [], []]);
});

test('stesso account, task di un terzo portato dove non lo vedo: si toglie, e si dice', async () => {
  const anna = newcomer('anna'), bea = newcomer('bea'), carl = newcomer('carl'), A = device(anna), p = A.saveProject({ name: 'Da qui' });
  await A.syncAll();
  for (const u of [bea, carl]) db.shareProject(anna, p.id, u, 'write');
  const C = await fresh(carl), own = C.saveProject({ name: 'Solo di Carl' }), t = C.saveTask({ title: 'Di Carl', project_id: p.id });
  await C.syncAll();
  const S = await fresh(bea);
  S.setServer(null);
  await pause();
  C.saveTask({ id: t.id, project_id: own.id });
  await C.syncAll();
  const before = rowsOf(bea, carl);
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual([live(S, 'tasks'), lostOf(S)], [[], { deleted: 0, hidden: 1, copies: 0 }]);
  assert.deepEqual(rowsOf(bea, carl), before);
});

test('stesso account, sottoprogetto altrui che ora è di un terzo che era con me: quello che ho scritto lì non gli arriva', async () => {
  const anna = newcomer('anna'), bea = newcomer('bea'), carl = newcomer('carl'), A = device(anna), p = A.saveProject({ name: 'Di Anna' }), x = A.saveProject({ name: 'Dentro', parent_id: p.id });
  await A.syncAll();
  for (const u of [bea, carl]) db.shareProject(anna, p.id, u, 'write');
  const S = await fresh(bea);
  S.setServer(null);
  await pause();
  const born = S.saveTask({ title: 'Riservato, per Anna', project_id: x.id });
  db.raw.prepare('DELETE FROM projects WHERE id = ?').run(x.id);
  const C = await fresh(carl);
  C.saveProject({ id: x.id, name: 'Di Carl' });
  await C.syncAll();
  db.shareProject(carl, x.id, bea, 'write');
  connect(S, bea);
  await S.syncAll();
  assert.deepEqual(await secrets(carl), []);
  for (const X of [S, await fresh(bea)]) assert.deepStrictEqual([placeOf(X.task(born.id)), X.project(x.id).name], [null, 'Di Carl']);
});

test('progetto passato a un altro, che poi porta via un task: a me ne resta una copia', async () => {
  let A = null;
  const { anna, bob, x, one } = await takenAway((S) => { A = S; });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  A.setServer(null);
  await pause();
  const O = await fresh(bob);
  O.saveTask({ id: one.id, project_id: null });
  await O.syncAll();
  const his = rowsOf(bob);
  connect(A, anna);
  await A.syncAll();
  assert.deepEqual(rowsOf(bob), his);
  for (const S of [A, await fresh(anna)]) assert.deepEqual(live(S, 'tasks').filter((r) => r.title === 'Uno').map((r) => [r.notes, r.id === one.id]), [['Della copia', false]]);
});

// Il mio task non è più sul server, e il suo id ora è di Bob.
for (const [what, visible, together] of [['in un progetto solo mio, che non vedo', false, false], ['in un progetto solo mio, dove lo vedo', true, false], ['in un progetto con un\'altra persona, dove lo vedo', true, true]]) test(`stesso account, id del mio task preso da un altro, ${what}: diventa una copia`, async () => {
  const anna = newcomer('anna'), { take, others } = neighbour(anna), S = device(anna), p = S.saveProject({ name: 'Mio' });
  await S.syncAll();
  if (together) db.shareProject(anna, p.id, newcomer('carl'), 'write');
  const t = S.saveTask({ title: 'Riservato task', notes: 'Riservate note', project_id: p.id });
  await S.syncAll();
  S.setServer(null);
  db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  take('tasks', t.id, visible ? {} : { project_id: null });
  connect(S, anna);
  await S.syncAll();
  await others();
  for (const X of [S, await fresh(anna)]) assert.deepEqual(live(X, 'tasks').filter((r) => r.title === 'Riservato task').map((r) => [r.notes, r.project_id, r.id === t.id]), [['Riservate note', p.id, false]]);
  assert.equal(lostOf(S).copies, 1);
});

for (const seen of [true, false]) test(`stesso account, dalla copia torna un task che un altro aveva portato via${seen ? '' : ', su un telefono nuovo'}: è una copia mia`, async () => {
  const anna = newcomer('anna'), bob = newcomer('bob');
  let S = device(anna);
  const O = device(bob), p = S.saveProject({ name: 'Mio' });
  await S.syncAll();
  db.shareProject(anna, p.id, bob, 'write');
  await O.syncAll();
  const t = O.saveTask({ title: 'Era nel mio', project_id: p.id });
  await O.syncAll();
  await S.syncAll();
  const doc = await copied(S);
  await pause();
  O.saveTask({ id: t.id, project_id: null });
  await O.syncAll();
  await S.syncAll();
  if (!seen) S = await fresh(anna);
  assert.equal(live(S, 'tasks').length, 0, 'preparazione: il telefono non ce l\'ha');
  S.setServer(null);
  await offlineCopy(doc, S);
  assert.equal(live(S, 'tasks').length, 1, 'preparazione: dalla copia torna');
  const before = rowsOf(bob);
  connect(S, anna);
  await S.syncAll();
  for (const X of [S, await fresh(anna)]) assert.deepEqual(live(X, 'tasks').map((r) => [r.title, r.project_id]), [['Era nel mio', p.id]]);
  assert.deepEqual([rowsOf(bob), lostOf(S).copies], [before, 1]);
});

test('risposta 200 che non è del server: è un errore, e al giro dopo si collega', async (t) => {
  const page = () => Promise.resolve(new Response('<html>Accedi al Wi-Fi</html>', { status: 200 }));
  let bad = null;
  network(t, (url, body, pass) => (bad?.test(url) ? page() : pass()), LINKING);
  const real = globalThis.fetch;
  // Anche la lettura di prima del controllo, che si fa solo se un progetto non è più mio.
  globalThis.fetch = (url, opts) => (bad?.test(String(url)) ? page() : real(url, opts));
  for (const which of [/check$/, /since=0$/]) {
    let A = null;
    const x = await takenAway((S) => { A = S; });
    db.shareProject(x.bob, x.x.id, x.anna, 'write');
    await A.syncAll();
    A.setServer(null);
    A.saveTask({ title: 'Mio' });
    connect(A, x.anna);
    bad = which;
    await assert.rejects(A.syncAll(), /risposto/);
    assert.ok(queued(A).length);
    bad = null;
    await A.syncAll();
    assert.deepStrictEqual([queued(A), A.server().linking, A.status().error], [[], undefined, null]);
  }
});

test('id preso da un altro fra i progetti e il resto: la sua riga, che vedo, arriva sul telefono', async (t) => {
  const x = await fourTasks(), bea = newcomer('bea'), { take, others } = neighbour(bea);
  let done = false, id = null;
  const S = await offlineCopy(x.doc);
  wipe(x.anna);
  network(t, (url, body, pass) => {
    if (!done && body.projects?.length && 'since' in body) { done = true; take('tasks', id); }
    return pass();
  });
  const N = device();
  await offlineCopy(x.doc, N);
  id = x.t.id;
  connect(N, bea);
  await N.syncAll();
  await others();
  const X = await fresh(bea);
  assert.ok(done && X.task(id), 'preparazione');
  assert.deepEqual([idsOf(N, 'tasks'), N.task(id)?.title, S.isApp], [idsOf(X, 'tasks'), X.task(id).title, true]);
});

for (const queuedFirst of [false, true]) test(`progetto passato a un altro, scrivo in un suo task ${queuedFirst ? 'prima di scollegare' : 'da scollegata'} e poi lo cambia lui: non legge la mia nota${queuedFirst ? ', e a me resta' : ''}`, async (t) => {
  let A = null, down = false;
  network(t, (url, body, pass) => (down ? offline() : pass()));
  const { anna, bob, x, one } = await takenAway((S) => { A = S; });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  if (!queuedFirst) A.setServer(null);
  await pause();
  A.saveTask({ id: one.id, notes: 'Riservate note' });
  if (queuedFirst) A.setServer(null);
  await pause();
  const O = await fresh(bob);
  O.saveTask({ id: one.id, priority: 2 });
  await O.syncAll();
  const his = rowsOf(bob);
  connect(A, anna);
  await A.syncAll();
  assert.deepEqual([await secrets(bob), rowsOf(bob)], [[], his]);
  // Scritta da scollegata non ha una riga di partenza: vale la riga più recente, la sua.
  if (queuedFirst) for (const S of [A, await fresh(anna)]) assert.equal(live(S, 'tasks').filter((r) => r.notes === 'Riservate note').length, 1);
});

test('progetto passato a un altro, copia vecchia ripristinata e non toccata, che lui ha già cambiato: nessun doppione', async () => {
  let A = null;
  const { anna, bob, x, one } = await takenAway((S) => { A = S; });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  const doc = await copied(A);
  await pause();
  const O = await fresh(bob);
  O.saveTask({ id: one.id, notes: 'Di Bob' });
  await O.syncAll();
  await A.syncAll();
  A.setServer(null);
  await offlineCopy(doc, A);
  const his = rowsOf(bob), n = live(A, 'tasks').length;
  connect(A, anna);
  await A.syncAll();
  assert.deepEqual([rowsOf(bob), live(A, 'tasks').length, live(await fresh(anna), 'tasks').length], [his, n, n]);
});

test('progetto passato a un altro e poi non più condiviso, con l\'invio che cade: la copia mia tiene i suoi task', async (t) => {
  let A = null, down = false;
  network(t, (url, body, pass) => (down && 'since' in body ? offline() : pass()), LINKING);
  const { anna, bob, x } = await takenAway((S) => { A = S; });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  assert.equal(A.project(x.id).was, 1, 'preparazione');
  A.setServer(null);
  db.unshareProject(x.id, anna);
  const want = tree(A);
  down = true;
  connect(A, anna);
  await A.syncAll().catch(() => {});
  down = false;
  await A.syncAll();
  for (const S of [A, await fresh(anna)]) assert.deepEqual(tree(S), want);
  assert.ok(want[1].every(([, , name]) => name === 'Comune'), 'preparazione: i task stanno nel progetto');
});

test('progetto passato a un altro, sottotask nato qui: si stacca anche dal padre che resta a lui', async () => {
  let A = null;
  const { anna, bob, x, one } = await takenAway((S) => { A = S; });
  db.shareProject(bob, x.id, anna, 'write');
  await A.syncAll();
  A.setServer(null);
  await pause();
  const kid = A.saveTask({ title: 'Riservato figlio', parent_id: one.id }), deep = A.saveTask({ title: 'Riservato nipote', parent_id: kid.id });
  connect(A, anna);
  await A.syncAll();
  for (const S of [A, await fresh(anna)]) assert.deepStrictEqual([kid, deep].map((r) => [placeOf(S.task(r.id)), S.task(r.id).parent_id]), [[null, null], [null, kid.id]]);
  assert.deepEqual(await secrets(bob), []);
});

test('il nome utente del proprietario ora è di un\'altra persona: nel dubbio una copia, e le righe degli altri restano com\'erano', async () => {
  const bea = newcomer('bea'), x = await fromAnna(bea, { gone: false }), S = x.S, name = db.personOf(x.anna).username;
  S.setServer(null);
  db.updateUser(x.anna, { username: `${name}-nuovo` }, { admin: true });
  user(name);
  const doc = x.doc, before = rowsOf(x.anna), T = await offlineCopy(doc);
  const check = await device(bea).api('/api/backup/check', { body: { link: 1, projects: [[x.p.id, 0, name, x.anna]], tasks: [[x.t.id, x.p.id]], events: [] } });
  assert.notEqual(check.ids[x.p.id] ?? x.p.id, x.p.id, 'nome e numero dicono due persone: nessuna delle due');
  connect(T, bea);
  await T.syncAll();
  assert.deepEqual(rowsOf(x.anna), before);
  assert.equal(live(T, 'projects').filter((p) => p.name === 'Riservato progetto' && p.role === 'owner').length, 1);
});

test('progetto altrui che non vedo più, e il mio task lì dentro non è più sul server: resta mio, staccato', async () => {
  const bea = newcomer('bea'), { hall, others } = neighbour(bea), S = device(bea);
  await S.syncAll();
  // Il progetto mio parte per primo: quando arriva l'avviso che lì non vedo più nulla, il task è ancora in coda.
  S.saveProject({ name: 'Mio' });
  const t = S.saveTask({ title: 'Riservato task', project_id: hall });
  await S.syncAll();
  S.setServer(null);
  db.unshareProject(hall, bea);
  db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(t.id);
  connect(S, bea);
  await S.syncAll();
  await others();
  for (const X of [S, await fresh(bea)]) assert.deepStrictEqual(live(X, 'tasks').map((r) => [r.title, placeOf(r)]), [['Riservato task', null]]);
});

test('un altro server, con lo stesso numero di utente: valgono gli id che dà lui', async (t) => {
  const uid = newcomer('due-server'), ids = {}, { sent, url, token } = second(t, uid, { ids }), S = device(uid);
  const task = S.saveTask({ title: 'Mio' });
  await S.syncAll();
  ids[task.id] = crypto.randomUUID();
  sent.length = 0;
  S.setServer({ url, token });
  await S.syncAll();
  assert.deepEqual(sent.flatMap((b) => ('since' in b ? b.tasks.map((r) => r.id) : [])), [ids[task.id]]);
  assert.deepEqual([idsOf(S, 'tasks'), lostOf(S).copies], [[ids[task.id]], 1]);
});

test('la domanda al collegamento: di chi era ogni progetto, senza gli avvisi di «non più visibile»', async (t) => {
  const sent = network(t, undefined, LINKING), bea = newcomer('bea');
  const x = await fromAnna(bea, { gone: false }), y = await fromAnna(newcomer('altra'), { gone: false }), z = await fromAnna(bea, { gone: false }), S = x.S;
  await S.syncAll();
  db.unshareProject(z.p.id, bea);
  await S.syncAll();
  assert.equal(S.snapshot().projects[z.p.id].deleted, 1, 'preparazione: è rimasto l\'avviso');
  const mine = S.saveProject({ name: 'Mio' });
  await S.syncAll();
  S.setServer(null);
  await offlineCopy(y.doc, S);
  sent.length = 0;
  connect(S, bea);
  await S.syncAll();
  const body = sent.find((b) => b.link), name = (uid) => db.personOf(uid).username;
  assert.ok(body, 'il collegamento chiede prima di mandare');
  assert.equal(body.user ?? null, null);
  assert.deepEqual(Object.fromEntries(body.projects.filter(([id]) => id !== S.inbox().id).map(([id, mine, owner]) => [id, mine ? [1] : [0, owner]])), { [x.p.id]: [0, name(x.anna)], [y.p.id]: [0, name(y.anna)], [mine.id]: [1] });
  assert.deepEqual(Object.fromEntries(body.tasks), { [x.t.id]: x.p.id, [y.t.id]: y.p.id });
  assert.deepEqual(Object.fromEntries(body.events), { [x.e.id]: x.p.id, [y.e.id]: y.p.id });
});

test('copia formato 3 senza durata: si ripristina nel nuovo store con la coppia nulla', async () => {
  const S = device();
  S.saveTask({ title: 'Prima della durata', due_date: '2026-12-20', deadline: '2026-12-31' });
  const { blob } = await B.exportAll(S);
  const old = await rewrite(blob, (raw) => {
    raw.format = 3;
    delete raw.tasks[0].duration;
    delete raw.tasks[0].duration_unit;
  });
  const doc = await B.read(old), other = device();
  await B.restore(other, doc);
  const t = live(other, 'tasks')[0];
  assert.deepEqual([t.title, t.due_date, t.deadline, t.duration, t.duration_unit], ['Prima della durata', '2026-12-20', '2026-12-31', null, null]);
});

test('i filtri sincronizzano modifiche e cancellazioni tra dispositivi dello stesso account', async () => {
  const account = user('filtri-dispositivi'), A = device(account), Bphone = device(account);
  const other = device(user('altri-filtri'));
  const f = A.saveFilter({ name: 'Completi', query: 'fatti', color: '#0099aa', favorite: 1 });
  await A.syncAll();
  await Bphone.syncAll();
  await other.syncAll();
  assert.equal(Bphone.filter(f.id).favorite, 1);
  assert.equal(other.filter(f.id), null);
  Bphone.saveFilter({ id: f.id, query: 'ieri', description: 'Scritto sul telefono' });
  await Bphone.syncAll();
  await A.syncAll();
  assert.equal(A.filter(f.id).query, 'ieri');
  assert.equal(A.filter(f.id).description, 'Scritto sul telefono');
  A.saveFilter({ id: f.id, deleted: 1 });
  await A.syncAll();
  await Bphone.syncAll();
  assert.equal(Bphone.filter(f.id), null);
});

test('cambio account: filtri, basi e modifiche rimangono nel contenitore dell’account verificato', async () => {
  const accountA = user('primo-account-filtri'), accountB = user('secondo-account-filtri');
  const S = device();
  const local = S.saveFilter({ name: 'Locale', query: 'oggi' });
  const a = { url: base, token: db.createDevice(accountA, 'a') };
  const b = { url: base, token: db.createDevice(accountB, 'b') };
  S.setServer(a);
  await S.syncAll();
  assert.equal(db.getFilter(accountA, local.id).name, 'Locale');
  S.saveFilter({ id: local.id, description: 'Modifica ancora in coda' });
  S.setServer(b);
  assert.equal(S.filter(local.id), null);
  await S.syncAll();
  assert.equal(S.filter(local.id), null);
  assert.equal(db.getFilter(accountB, local.id), null);
  const ownB = S.saveFilter({ name: 'Solo B', query: 'domani' });
  await S.syncAll();
  S.setServer(null);
  assert.equal(S.filter(ownB.id), null);
  const anotherLocal = S.saveFilter({ name: 'Offline', query: 'ieri' });
  S.setServer({ url: base, token: db.createDevice(accountA, 'a di nuovo') });
  await S.syncAll();
  assert.equal(S.filter(local.id).description, 'Modifica ancora in coda');
  assert.equal(db.getFilter(accountA, local.id).description, 'Modifica ancora in coda');
  assert.equal(S.filter(ownB.id), null);
  assert.equal(db.getFilter(accountA, ownB.id), null);
  assert.equal(db.getFilter(accountA, anotherLocal.id).name, 'Offline');
  S.setServer(b);
  await S.syncAll();
  assert.equal(S.filter(ownB.id).name, 'Solo B');
  assert.equal(S.filter(anotherLocal.id), null);
});

test('l’assegnante locale riflette le regole della sezione e lo spostamento in In arrivo', async () => {
  const owner = user('filtri-sezione-owner'), recipient = user('filtri-sezione-recipient');
  const S = device(owner);
  const p = S.saveProject({ name: 'Condiviso' });
  await S.syncAll();
  db.shareProject(owner, p.id, recipient, 'write');
  await S.syncAll();
  const section = S.saveSection({ project_id: p.id, name: 'Assegnazione', config: { rules: { assign: { to: [recipient] } } } });
  const root = S.saveTask({ title: 'Capostipite', project_id: p.id, section_id: section.id });
  const child = S.saveTask({ title: 'Sotto', parent_id: root.id, project_id: p.id, assignees: [recipient] });
  assert.equal(root.assigned_by, owner);
  assert.equal(child.assigned_by, owner);
  S.saveTask({ id: root.id, project_id: S.inbox().id });
  assert.equal(S.task(root.id).assigned_by, null);
  assert.equal(S.task(child.id).assigned_by, null);
  assert.equal(S.task(child.id).assignees.length, 0);
});

test('formato 6: tutti i promemoria propri, anche dopo una risposta persa e un altro ripristino', async (t) => {
  const anna = user('copia-sei-anna'), bea = user('copia-sei-bea');
  const A = device(anna);
  await A.syncAll();
  const project = A.saveProject({ name: 'Copia sei' });
  const task = A.saveTask({ title: 'Con promemoria', project_id: project.id, due_date: M.addDays(M.today(), -1), due_time: '15:00' });
  await A.syncAll();
  db.shareProject(anna, project.id, bea, 'write');
  const snoozed = A.saveReminder({ task_id: task.id, type: 'alarm', offset_min: 30 });
  const precise = A.saveReminder({ task_id: task.id, type: 'notify', at: '2099-12-12T10:00' });
  const other = A.saveReminder({ task_id: task.id, type: 'notify', offset_min: 0, user_id: bea });
  A.snooze(task.id, 10, [snoozed.id]);
  await A.syncAll();
  const source = A.myReminders(task.id);
  const doc = await B.read((await B.exportAll(A)).blob);
  assert.equal(doc.format, 6);
  assert.ok(other);
  assert.ok(source.some((r) => r.id === precise.id));
  assert.ok(source.some((r) => r.id === snoozed.id && r.notified_at && r.snoozed_to));
  assert.deepEqual(doc.reminders.map((r) => r.id).sort(), source.map((r) => r.id).sort());
  assert.ok(!doc.reminders.some((r) => r.id === other.id));
  const fields = (rows) => rows.map((r) => [r.type, r.offset_min, r.at, r.notified_at, r.snoozed_to]).sort();
  let lost = false;
  network(t, async (url, body, pass) => {
    const res = await pass();
    if (!lost && body?.reminders?.length && (await res.clone().json()).applied > 0) {
      lost = true;
      return offline();
    }
    return res;
  });
  const C = device();
  await B.restore(C, doc);
  await B.restore(C, doc);
  assert.deepEqual(fields(C.myReminders(task.id)), fields(source));
  const uid = user('copia-sei-dest');
  connect(C, uid);
  await assert.rejects(() => C.syncAll());
  assert.equal(lost, true);
  await C.syncAll();
  const D = device(uid);
  await B.restore(D, doc);
  await B.restore(D, doc);
  const rows = db.raw.prepare('SELECT * FROM reminders WHERE user_id = ? AND deleted = 0').all(uid);
  assert.deepEqual(fields(rows), fields(source));
  assert.ok(rows.every((r) => r.task_id !== task.id && r.created_by === uid));
});

test('formati 1–5: convertono il promemoria legacy in una sola riga personale', async () => {
  const A = device();
  const task = A.saveTask({ title: 'Avviso precedente', due_date: '2099-12-10', due_time: '15:00', remind: 'alarm', remind_offset: 20 });
  const { blob } = await B.exportAll(A);
  for (const format of [1, 2, 3, 4, 5]) {
    const file = await rewrite(blob, (doc) => { doc.format = format; delete doc.reminders; });
    const doc = await B.read(file), S = device();
    await B.restore(S, doc);
    await B.restore(S, doc);
    assert.deepEqual(Array.from(S.myReminders(task.id), (r) => [r.type, r.offset_min, r.user_id]), [['alarm', 20, null]], `formato ${format}`);
  }
});

test('copia 1–5 ripristinata su un account, poi il telefono da cui viene si collega: un promemoria per task', async () => {
  const A = device(), uid = user('copia-cinque-telefono');
  const task = A.saveTask({ title: 'Visita', due_date: '2099-12-10', due_time: '15:00', remind: 'notify' });
  const doc = await B.read(await rewrite((await B.exportAll(A)).blob, (d) => { d.format = 5; delete d.reminders; }));
  // Il telefono si è aggiornato: la sua riga ha l'id della migrazione.
  assert.deepEqual(Array.from(A.myReminders(task.id), (r) => r.id), [M.reminderId(task.id, 0)]);
  const W = device(uid);
  await W.syncAll();
  await B.restore(W, doc);
  await W.syncAll();
  connect(A, uid);
  await A.syncAll(); await A.syncAll(); await W.syncAll();
  const rows = db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? AND deleted = 0').all(task.id);
  assert.equal(rows.length, 1);
  W.deleteReminder(W.myReminders(task.id)[0].id);
  await W.syncAll(); await A.syncAll();
  assert.equal(A.myReminders(task.id).length, 0);
});

test('copia 1–5 con «Riporta»: il promemoria di un altro non diventa di chi ripristina', async () => {
  const anna = user('riporta-anna'), bea = user('riporta-bea'), A = device(anna), C = device(bea);
  await A.syncAll();
  const p = A.saveProject({ name: 'Insieme' });
  await A.syncAll();
  db.shareProject(anna, p.id, bea, 'write');
  await C.syncAll();
  const t = C.saveTask({ title: 'Di Bea', project_id: p.id, due_date: '2099-12-10', due_time: '10:00', remind: 'notify' });
  await C.syncAll(); await A.syncAll();
  // Nella copia di una versione precedente il promemoria era del task.
  const doc = await B.read(await rewrite((await B.exportAll(A)).blob, (d) => {
    d.format = 5; delete d.reminders;
    Object.assign(d.tasks.find((x) => x.id === t.id), { remind: 'notify', remind_offset: 0 });
  }));
  await B.restore(A, doc, { overwrite: true });
  await A.syncAll();
  assert.deepEqual(db.raw.prepare('SELECT user_id FROM reminders WHERE task_id = ? AND deleted = 0').all(t.id).map((r) => r.user_id), [bea]);
});

test('riporta un task senza ora con anticipo dopo che ha acquisito un orario', async () => {
  const S = device(user('backup-nuovo-orario'));
  await S.syncAll();
  const task = S.saveTask({ title: 'Senza ora', due_date: '2099-12-10', remind: 'alarm', remind_offset: 20 });
  await S.syncAll();
  const doc = await B.read((await B.exportAll(S)).blob);
  assert.equal(doc.reminders.length, 1);
  S.saveTask({ id: task.id, due_time: '15:00' });
  await S.syncAll();
  assert.equal(S.myReminders(task.id).length, 1);
  await B.restore(S, doc, { overwrite: true });
  assert.equal(S.task(task.id).due_time, null);
  const ids = S.myReminders(task.id).map(r => r.id);
  assert.deepEqual(Array.from(ids), [doc.reminders[0].id]);
  const until = new Date('2099-12-10T18:00').getTime();
  // Senza ora l'anticipo avvisa alle 9:00, come prima (ADR 0019).
  assert.equal(S.alerts(0, until, [S.task(task.id)]).length, 1);
  S.saveTask({ id: task.id, due_time: '15:00' });
  await S.syncAll();
  assert.ok(db.dueReminders(until).some((r) => r.task.id === task.id));
  S.saveTask({ id: task.id, due_time: null });
  await S.syncAll();
  assert.equal(inDb('reminders', ids[0]).deleted, 1);
});

test('modifica concorrente ricevuta al ripristino non va sovrascritta', async (t) => {
  const uid = user('backup-concorrente');
  const S = device(uid);
  await S.syncAll();
  const task = S.saveTask({ title: 'Prima', due_date: '2099-12-10', remind: 'alarm', remind_offset: 20 });
  await S.syncAll();
  const doc = await B.read((await B.exportAll(S)).blob);
  S.saveTask({ id: task.id, title: 'Dopo' });
  await S.syncAll();
  const r = S.myReminders(task.id)[0];
  S.saveReminder({ id: r.id, offset_min: 25 });
  await S.syncAll();
  let changed = false;
  network(t, async (url, body, pass) => {
    if (!changed && body?.reminders?.length) {
      changed = true;
      db.applyChanges(uid, { reminders: [{ ...inDb('reminders', r.id), offset_min: 35, updated_at: Date.now() + 100 }] });
    }
    return pass();
  });
  await B.restore(device(uid), doc, { overwrite: true });
  assert.equal(changed, true);
  assert.equal(inDb('reminders', r.id).offset_min, 35);
});

test('stesso ripristino senza server conserva l’anticipo della copia', async () => {
  const S=device();
  const task=S.saveTask({title:'Prima',due_date:'2099-12-10',remind:'alarm',remind_offset:20});
  const doc=await B.read((await B.exportAll(S)).blob);
  S.saveTask({id:task.id,due_time:'15:00'});
  await B.restore(S,doc,{overwrite:true});
  assert.equal(S.task(task.id).due_time,null);
  assert.equal(S.myReminders(task.id).length,1);
  const reopened = device(null, Infinity, () => 0, S.mem);
  const until = new Date('2099-12-10T18:00').getTime();
  reopened.saveTask({ id: task.id, due_time: '15:00' });
  assert.equal(reopened.alerts(0, until, [reopened.task(task.id)]).length, 1);
});

test('ripristino su progetto condiviso non deve eliminare il promemoria di un’altra persona', async () => {
  const anna=user('copia-own'), bea=user('copia-other');
  const A=device(anna); await A.syncAll();
  const p=A.saveProject({name:'Condiviso'});
  const t=A.saveTask({title:'Task',project_id:p.id,due_date:'2099-12-10'});
  await A.syncAll();
  db.shareProject(anna,p.id,bea,'write');
  const doc=await B.read((await B.exportAll(A)).blob);
  A.saveTask({id:t.id,due_time:'15:00'});
  await A.syncAll();
  const C=device(bea); await C.syncAll();
  const other=C.saveReminder({task_id:t.id,type:'notify',offset_min:30});
  await C.syncAll();
  assert.equal(inDb('reminders',other.id).deleted,0);
  await B.restore(A,doc,{overwrite:true});
  assert.equal(inDb('reminders',other.id).deleted,0);
});

const modello = (name = 'Casa', title = 'Chiavi') => ({ name, tasks: [{ title }] });
const treModelli = (S) => ['Casa', 'Viaggio', 'Lavoro'].forEach((name) => S.saveLocalTemplate(modello(name)));
const propri = (uid) => db.listTemplates(uid).filter((t) => t.mine);

test('modelli: Casa si salva e si usa senza server, poi si elimina', async () => {
  const S = device();
  const data = Templates.fromProject({ id: 'p', name: 'Casa' }, [
    { id: 'a', title: 'Chiavi', section_id: 's', due_date: '2026-12-27', labels: ['casa'] },
    { id: 'b', title: 'Spesa', due_date: '2026-12-30' },
    { id: 'c', title: 'Copia', parent_id: 'a' },
  ], '2026-12-27', '', [{ id: 's', project_id: 'p', name: 'Ingresso' }]);
  const { id } = S.saveLocalTemplate(data);
  const reopened = device(null, Infinity, undefined, S.mem);
  const r = Templates.instantiate(reopened.localTemplates()[0].data, { start: '2027-01-01', uuid: M.uuid });
  assert.equal(r.sections[0].name, 'Ingresso');
  assert.equal(r.tasks[0].section_id, r.sections[0].id);
  assert.deepEqual(r.tasks[0].labels, ['casa']);
  assert.equal(r.tasks[1].parent_id, r.tasks[0].id);
  assert.equal(r.tasks[2].due_date, '2027-01-04');
  await reopened.deleteLocalTemplate(id);
  assert.equal(reopened.localTemplates().length, 0);
});

test('modelli: il collegamento mette tre modelli privati sul server', async () => {
  const S = device(), uid = user('tpl-tre');
  treModelli(S);
  connect(S, uid);
  await S.syncAll();
  assert.equal(S.localTemplates().length, 0);
  assert.deepEqual(propri(uid).map((t) => [t.name, t.shared]), [['Casa', false], ['Lavoro', false], ['Viaggio', false]]);
});

test('modelli: persa la seconda risposta, il prossimo sync manda solo il terzo', async (t) => {
  let posts = 0;
  network(t, async (url, body, pass) => {
    const res = await pass();
    if (body && ++posts === 2) throw new TypeError('Risposta persa');
    return res;
  }, /\/api\/templates$/);
  const S = device(), uid = user('tpl-risposta');
  treModelli(S);
  connect(S, uid);
  await S.syncAll();
  assert.equal(S.localTemplates().length, 2);
  await S.syncAll();
  assert.equal(S.localTemplates().length, 0);
  assert.equal(posts, 3);
  assert.equal(propri(uid).length, 3);
});

async function quasiPieno(name) {
  const S = device(), uid = user(name);
  for (let i = 0; i < 99; i++) db.saveTemplate(uid, modello('Modello ' + i));
  treModelli(S);
  connect(S, uid);
  await S.syncAll();
  return { S, uid };
}

test('modelli: con 99 sul server ne entra uno e due restano con il motivo', async () => {
  const { S, uid } = await quasiPieno('tpl-pieno');
  assert.equal(propri(uid).length, 100);
  assert.deepEqual(Array.from(S.localTemplates(), (t) => t.error), ['Al massimo 100 modelli', 'Al massimo 100 modelli']);
  assert.equal(S.takeTemplateNotice(), 2);
  assert.equal(S.takeTemplateNotice(), 0);
});

test('modelli: riaprendo l’app un rifiuto già detto non si ripete', async () => {
  const { S, uid } = await quasiPieno('tpl-riavvio');
  assert.equal(S.takeTemplateNotice(), 2);
  const riaperta = device(uid, Infinity, undefined, S.mem);
  await riaperta.syncAll();
  assert.equal(riaperta.takeTemplateNotice(), 0);
  assert.equal(riaperta.localTemplates().length, 2);
});

test('modelli: mentre partono, un task salvato arriva lo stesso sul server', async (t) => {
  const inizio = gate(), via = gate();
  network(t, async (url, body, pass) => { inizio.open(); await via.wait; return pass(); }, /\/api\/templates$/);
  const S = device(), uid = user('tpl-lento');
  treModelli(S);
  connect(S, uid);
  const primo = S.sync();
  await inizio.wait;
  const task = S.saveTask({ title: 'Intanto' });
  const secondo = S.sync();
  for (let i = 0; i < 100 && !inDb('tasks', task.id); i++) await new Promise((r) => setTimeout(r, 20));
  const arrivato = !!inDb('tasks', task.id);
  via.open();
  await Promise.all([primo, secondo]);
  assert.ok(arrivato);
  assert.equal(propri(uid).length, 3);
});

test('modelli: syncAll riporta i rifiuti anche del sync partito mentre si inviano', async (t) => {
  const sent = [];
  network(t, async (url, body, pass) => {
    if (url.endsWith('/templates')) { await new Promise((r) => setTimeout(r, 100)); return pass(); }
    const res = await (await pass()).json(), tasks = body?.tasks || [];
    sent.push(tasks.length);
    return new Response(JSON.stringify({ ...res, rejected: tasks.map((x) => ({ kind: 'tasks', id: x.id })) }), { headers: { 'Content-Type': 'application/json' } });
  }, /\/api\/(sync|templates)$/);
  // Timer veri: il lotto dopo parte da solo, mentre il primo sync aspetta i modelli.
  let fine = false;
  t.after(() => { fine = true; });
  const S = device(null, Infinity, (fn, ms) => (fine ? 0 : setTimeout(() => fine || fn(), ms).unref())), uid = user('tpl-rifiuti');
  treModelli(S);
  const p = S.saveProject({ name: 'Nuovo' });
  const task = S.saveTask({ title: 'Rifiutato', project_id: p.id });
  connect(S, uid);
  const { rejected } = await S.syncAll();
  assert.ok(rejected.some((x) => x.id === task.id), JSON.stringify(sent));
});

test('modelli: dopo aver fatto posto sul server, aprire Modelli ne invia un altro', async () => {
  const { S, uid } = await quasiPieno('tpl-posto');
  db.deleteTemplate(uid, propri(uid).find((t) => t.name === 'Modello 0').id);
  await S.sendTemplates(true);
  assert.equal(propri(uid).length, 100);
  assert.equal(S.localTemplates().length, 1);
});

test('modelli: due Casa con task diversi restano entrambi', async () => {
  const S = device(), uid = user('tpl-omonimi');
  db.saveTemplate(uid, modello());
  S.saveLocalTemplate(modello('Casa', 'Finestre'));
  connect(S, uid);
  await S.syncAll();
  assert.deepEqual(propri(uid).map((t) => t.data.tasks[0].title).sort(), ['Chiavi', 'Finestre']);
});

test('modelli: due locali uguali diventano uno solo sul server', async () => {
  const S = device(), uid = user('tpl-uguali');
  const data = modello('Casa', 'x'.repeat(499) + ' a');
  S.saveLocalTemplate(data);
  S.saveLocalTemplate(data);
  assert.equal(S.localTemplates().length, 2);
  connect(S, uid);
  await S.syncAll();
  assert.equal(propri(uid).length, 1);
  assert.equal(S.localTemplates().length, 0);
});

async function vecchiaCopia() {
  const { blob } = await B.exportAll(device());
  const doc = await B.read(blob);
  doc.format = 5;
  doc.templates = ['Casa', 'Viaggio', 'Lavoro', 'Scuola'].map((name) => modello(name));
  return B.read(await B.pack([{ name: 'raptor.json', data: JSON.stringify({ ...doc, app: 'raptor', kind: 'backup' }) }]));
}

test('modelli: quattro modelli da una copia precedente tornano senza server', async () => {
  const S = device(), doc = await vecchiaCopia();
  const p = (await B.check(S, doc)).preview(false);
  assert.equal(p.templates.length, 4);
  assert.equal(p.left, 0);
  assert.equal((await B.restore(S, doc)).templates, 4);
  assert.equal((await B.exportAll(S)).counts.templates, 4);
});

test('modelli: la seconda copia identica non aggiunge modelli', async () => {
  const S = device(), doc = await vecchiaCopia();
  await B.restore(S, doc);
  assert.equal((await B.restore(S, doc)).templates, 0);
  assert.equal(S.localTemplates().length, 4);
});

for (const status of [401, 429, 503]) test(`modelli: HTTP ${status} interrompe senza rifiuto e il sync riparte`, async (t) => {
  let blocked = true;
  network(t, (url, body, pass) => body && blocked ? Response.json({ error: 'Attendi' }, { status }) : pass(), /\/api\/templates$/);
  const S = device(), uid = user('tpl-http-' + status);
  treModelli(S);
  connect(S, uid);
  await S.syncAll();
  assert.equal(S.localTemplates().length, 3);
  assert.ok(S.localTemplates().every((t) => !t.error));
  assert.equal(S.takeTemplateNotice(), 0);
  blocked = false;
  await S.syncAll();
  assert.equal(propri(uid).length, 3);
  assert.equal(S.localTemplates().length, 0);
});

for (const swap of [false, true]) test(`modelli: ${swap ? 'cambio server' : 'scollego'} durante il secondo invio`, async (t) => {
  const started = gate(), reply = gate();
  let posts = 0;
  network(t, async (url, body, pass) => {
    if (body && ++posts === 2) { started.open(); await reply.wait; }
    return pass();
  }, /\/api\/templates$/);
  const S = device(), a = user('tpl-primo-' + swap), b = user('tpl-secondo-' + swap);
  treModelli(S);
  connect(S, a);
  const first = S.syncAll().catch((e) => assert.match(e.message, /scollegato/));
  await Promise.race([started.wait, first.then(() => assert.fail('Il secondo invio non è partito'))]);
  if (swap) S.setServer({ url: base.replace('127.0.0.1', 'localhost'), token: db.createDevice(b, 'telefono') });
  else S.setServer(null);
  reply.open();
  await first;
  assert.deepEqual(Array.from(S.localTemplates(), (t) => t.data.name), ['Viaggio', 'Lavoro']);
  assert.equal(propri(a).length, 2);
  if (!swap) connect(S, b);
  await S.syncAll();
  assert.deepEqual(propri(b).map((t) => t.name), ['Lavoro', 'Viaggio']);
  assert.equal(S.localTemplates().length, 0);
});

test('modelli: spazio esaurito, il salvataggio e il ripristino lasciano tutto com’era', async () => {
  let full = false;
  const S = device(null, (k) => full && k === 'raptor.data.v1');
  S.saveLocalTemplate(modello('Originale'));
  const doc = await vecchiaCopia();
  doc.projects.push({ id: M.uuid(), name: 'Nuovo', color: '#112233' });
  const before = [...S.mem];
  full = true;
  await assert.rejects(B.restore(S, doc), /non è stato cambiato nulla/);
  assert.deepEqual([...S.mem], before);
  const Q = device(null, (k) => k === 'raptor.templates');
  assert.throws(() => Q.saveLocalTemplate(modello()), /spazio/);
  assert.equal(Q.localTemplates().length, 0);
});

test('modelli: durante l’invio si aspetta e si elimina la riga arrivata sul server', async (t) => {
  const started = gate(), reply = gate();
  network(t, async (url, body, pass) => {
    const res = await pass();
    if (body) { started.open(); await reply.wait; }
    return res;
  }, /\/api\/templates$/);
  const S = device(), uid = user('tpl-elimina');
  const { id } = S.saveLocalTemplate(modello());
  connect(S, uid);
  const running = S.syncAll();
  await Promise.race([started.wait, running.then(() => assert.fail('L’invio non è partito'))]);
  const deleting = S.deleteLocalTemplate(id);
  assert.equal(S.localTemplates().length, 1);
  reply.open();
  await Promise.all([running, deleting]);
  assert.equal(propri(uid).length, 0);
  assert.equal(S.localTemplates().length, 0);
});

test('modelli: un server vecchio che scarta un campo non riceve doppioni a ogni sync', async (t) => {
  let posts = 0;
  // Il server di prima non conosce la vista: la toglie da ciò che salva e risponde.
  network(t, async (url, body, pass) => {
    const res = await pass();
    if (body) posts++;
    const json = await res.json(), old = (x) => { if (x?.data) delete x.data.view; return x; };
    old(json.template); json.templates.forEach(old);
    return new Response(JSON.stringify(json), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  }, /\/api\/templates$/);
  const S = device(), uid = user('tpl-vecchio');
  S.saveLocalTemplate({ ...modello(), view: 'board' });
  S.saveLocalTemplate(modello('Viaggio'));
  connect(S, uid);
  for (let i = 0; i < 3; i++) await S.syncAll();
  assert.equal(posts, 2);
  assert.deepEqual(propri(uid).map((x) => x.name).sort(), ['Casa', 'Viaggio']);
  assert.equal(S.localTemplates().length, 0);
});

test('modelli: eliminando durante l’invio resta quello che c’era già sul server', async (t) => {
  const started = gate(), reply = gate();
  network(t, async (url, body, pass) => {
    const res = await pass();
    started.open(); await reply.wait;
    return res;
  }, /\/api\/templates$/);
  const S = device(), uid = user('tpl-altrove');
  db.saveTemplate(uid, modello(), true);
  const { id } = S.saveLocalTemplate(modello());
  connect(S, uid);
  const running = S.syncAll();
  await started.wait;
  const deleting = S.deleteLocalTemplate(id);
  reply.open();
  await Promise.all([running, deleting]);
  assert.equal(propri(uid).length, 1);
  assert.equal(S.localTemplates().length, 0);
});

test('modelli: la copia con server unisce entrambi gli elenchi e usa lo stesso confronto in anteprima', async (t) => {
  const title = 'x'.repeat(499) + ' a';
  network(t, () => Response.json({}, { status: 429 }), /\/api\/templates$/);
  const S = device(), uid = user('tpl-copia-unita');
  S.saveLocalTemplate(modello('Casa', title));
  S.saveLocalTemplate(modello('Viaggio'));
  db.saveTemplate(uid, modello('Casa', title));
  connect(S, uid);
  const { blob } = await B.exportAll(S);
  const doc = await B.read(blob);
  assert.equal(doc.format, 6);
  assert.equal(S.localTemplates().length, 2);
  assert.deepEqual(doc.templates.map((t) => t.name), ['Casa', 'Viaggio']);
  assert.deepEqual((await B.check(S, doc)).preview(false).templates.map((t) => t.name), ['Viaggio']);
});

test('modelli: il ripristino senza server conta quelli oltre il limite', async () => {
  const S = device(), doc = await vecchiaCopia();
  for (let i = 0; i < 99; i++) S.saveLocalTemplate(modello('Modello ' + i));
  const result = await B.restore(S, doc);
  assert.equal(result.templates, 1);
  assert.match(result.failed.join(), /: 3$/);
  assert.equal(S.localTemplates().length, 100);
  assert.throws(() => S.saveLocalTemplate(modello()), /Al massimo 100/);
  const Q = device();
  assert.throws(() => Q.saveLocalTemplate({ name: 'Grande', tasks: Array.from({ length: 60 }, () => ({ title: 'Task', notes: 'x'.repeat(5000) })) }), /troppo grande/);
  assert.equal(Q.localTemplates().length, 0);
});
