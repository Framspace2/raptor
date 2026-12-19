// Copia dei propri dati: esporta → ripristina, nel browser o nell'app col
// server (server vero, store vero) e nell'app senza server.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-cp-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '100000';

const { app } = require('../server');
const db = require('../db');
const B = require('../public/js/backup.js');
const Zip = require('../zip.js');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const Activity = require('../public/js/activity.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

// Lo store come gira nell'app Android, collegato al server di prova o no.
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
function device(userId = null, quota = Infinity) {
  const mem = new Map();
  if (userId) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') }));
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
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
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  return Object.assign(window.RaptorStore, { mem, localStorage });
}
const user = (name) => { db.createUser({ username: name, password: 'password-lunga' }); return db.getUserByUsername(name).id; };
const live = (S, k) => Object.values(S.snapshot()[k]).filter((r) => !r.deleted);
const count = (S) => Object.fromEntries(B.KINDS.map((k) => [k, live(S, k).length]));
// Gli elementi come stanno nel file, con i titoli al posto degli id.
function shape(S) {
  const d = S.snapshot(), name = (k, x) => (x ? d[k][x]?.title ?? d[k][x]?.name ?? `?${x}` : null);
  const out = {};
  for (const k of B.KINDS) out[k] = live(S, k).map((r) => {
    const o = JSON.parse(JSON.stringify(Object.fromEntries(Object.entries(B.SCHEMA[k]).map(([f, clean]) => [f, clean(r[f], r)]))));
    if ('project_id' in o) o.project_id = name('projects', o.project_id);
    if ('parent_id' in o) o.parent_id = name(k, o.parent_id);
    if (o.deps) o.deps = o.deps.map((x) => name('tasks', x));
    delete o.assignees; // gli id delle persone cambiano da un account all'altro
    return o;
  }).sort((a, b) => ((a.title ?? a.name ?? a.label) < (b.title ?? b.name ?? b.label) ? -1 : 1));
  return out;
}
// Un po' di tutto, scritto dall'interfaccia come farebbe una persona.
function fill(S) {
  const casa = S.saveProject({ name: 'Casa', color: '#112233', description: 'Lavori', status: 'run', target_date: '2027-01-31',
    board: { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'verifica', name: 'Verifica', status: 'doing', limit: 3 }, { id: 'done', name: 'Fatto', status: 'done' }] } });
  const bagno = S.saveProject({ name: 'Bagno', parent_id: casa.id });
  const vecchio = S.saveProject({ name: 'Vecchio' });
  S.archiveProject(vecchio.id, true);
  const a = S.saveTask({ title: 'Tinteggiare', notes: 'però «così»\n€', project_id: casa.id, due_date: '2026-12-20', due_time: '09:00', remind: 'notify', priority: 1, labels: ['casa', 'urgente'], col: 'verifica', status: 'doing',
    place: { name: 'Ferramenta', lat: 45.1, lng: 9.2, radius: 300, on: 'leave' } });
  S.saveTask({ title: 'Comprare la vernice', parent_id: a.id, status: 'done' });
  const b = S.saveTask({ title: 'Piastrelle', project_id: bagno.id, deps: [a.id], start_date: '2026-12-21', due_date: '2026-12-24', deadline: '2026-12-31', repeat: 'every:2:week', time_spent: 1500 });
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
  const system = new Set(['id', 'user_id', 'rev', 'deleted', 'updated_at']);
  for (const k of B.KINDS) {
    const cols = db.raw.prepare(`PRAGMA table_info(${k})`).all().map((c) => c.name).filter((c) => !system.has(c));
    assert.deepEqual(cols.filter((c) => !(c in B.SCHEMA[k])), [], `mancano in SCHEMA.${k}`);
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
  assert.deepEqual(out.counts, { projects: 3, tasks: 5, events: 1, alarms: 1, comments: 1, attachments: 2 });
  const doc = await B.read(out.blob);
  assert.deepEqual(doc.searches, ['#casa oggi']);
  assert.equal(doc.places[0].name, 'Casa');

  // Sullo stesso account non cambia niente.
  const same = (await B.check(A, doc)).preview(false);
  assert.deepEqual(B.KINDS.map((k) => [same.stats[k].add, same.stats[k].change]), [[0, 0], [0, 0], [0, 0], [0, 0]], JSON.stringify(same.stats));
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
  assert.deepEqual(B.KINDS.map((k) => [again.stats[k].add, again.stats[k].change]), [[0, 0], [0, 0], [0, 0], [0, 0]], JSON.stringify(again.stats));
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
  assert.deepEqual(preview(false).stats.tasks, { add: 1, change: 1, same: 3, locked: 0 });
  assert.equal(preview(false).rows.tasks.length, 1);
  assert.equal(S.task(x.a.id).title, 'Cambiato dopo'); // l'anteprima non scrive

  await B.restore(S, doc);
  assert.equal(S.task(x.a.id).title, 'Cambiato dopo');
  assert.equal(S.task(x.b.id).deleted, 0);
  assert.deepEqual([...S.task(x.b.id).deps], [x.a.id]);
  const back = db.listComments(x.b.id)[0];
  assert.deepEqual([back.id, back.author, back.user_id], [com.id, 'carla', carla]);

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
  assert.deepEqual([doc.projects.length, doc.tasks.length], [1, 1]);

  db.shareProject(dario, p.id, elsa, 'read');
  D.saveTask({ id: t.id, title: 'Rinominato' });
  await D.syncAll();
  const ro = (await B.check(E, doc)).preview(true);
  assert.deepEqual([ro.stats.projects.locked, ro.stats.tasks.locked, ro.rows.tasks.length], [1, 1, 0]);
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
  assert.equal(r.stats.tasks.add, 5);
  assert.deepEqual(shape(T), shape(S));
  assert.deepEqual([...T.prefs().fav], [...S.prefs().fav]);
  const again = await B.restore(T, doc, { overwrite: true });
  assert.deepEqual([again.stats.tasks.add, again.stats.tasks.change], [0, 0]);
  assert.equal(count(T).tasks, 5);
  const U = device(user('lia'));
  await B.restore(U, doc);
  const back = (await B.check(U, doc)).preview(true);
  assert.deepEqual(B.KINDS.map((k) => [back.stats[k].add, back.stats[k].change]), [[0, 0], [0, 0], [0, 0], [0, 0]], JSON.stringify(back.stats));
  assert.deepEqual(shape(U), shape(S));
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
  assert.equal(count(T).tasks, 5);
});

test('server senza /api/backup: esporta solo quello che c\'è, se lo si chiede, e il file lo dice', async () => {
  const S = device(user('nino'));
  fill(S);
  await S.syncAll();
  const old = { ...S, api: async (p, o) => { if (p.startsWith('/api/backup')) throw Object.assign(new Error('Non trovato'), { status: 404 }); return S.api(p, o); } };
  await assert.rejects(B.exportAll(old), (e) => e.status === 404);
  const doc = await B.read((await B.exportAll(old, { extras: false })).blob);
  assert.equal(doc.complete, false);
  assert.equal(doc.tasks.length, 5);
  assert.equal((await B.check(device(), doc)).preview(false).stats.tasks.add, 5);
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
    if (route === '/api/backup' && ++reads === 1) {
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

test('padre spostato dopo la copia: il sottotask che torna resta a un livello solo', async () => {
  const S = device();
  const nonno = S.saveTask({ title: 'Nonno' }), padre = S.saveTask({ title: 'Padre' }), figlio = S.saveTask({ title: 'Figlio', parent_id: padre.id });
  const doc = await B.read((await B.exportAll(S)).blob);
  const casa = S.saveProject({ name: 'Casa' });
  S.deleteTask(figlio.id);
  S.saveTask({ id: nonno.id, project_id: casa.id });
  S.saveTask({ id: padre.id, parent_id: nonno.id });
  await B.restore(S, doc);
  assert.equal(S.task(figlio.id).parent_id, nonno.id);
  assert.equal(S.task(figlio.id).project_id, casa.id);
});

test('cestino: un progetto che torna dal cestino della copia non si svuota subito', async () => {
  const uno = user('olga'), S = device(uno);
  const p = S.saveProject({ name: 'Buttato', trashed_at: Date.now() - 29 * 86400000 });
  S.saveTask({ title: 'Dentro', project_id: p.id });
  const doc = await B.read((await B.exportAll(S)).blob);
  doc.projects[0].trashed_at -= 60 * 86400000;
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
  assert.equal((await T.api('/api/backup')).comments.length, 0);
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
    // Il task di Elsa c'è ancora, senza progetto: ci torna solo con overwrite.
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

test('il sync divide anche i progetti, prima di task ed eventi che li usano', async () => {
  const uid = user('molti-progetti'), S = device(uid);
  const projects = Array.from({ length: 5001 }, (_, i) => ({ id: `progetto-grande-${i}`, name: `P${i}` }));
  const child = projects[0], parent = projects.at(-1);
  child.parent_id = parent.id;
  const task = { id: 'task-molti-progetti', title: 'Task', project_id: child.id };
  const event = { id: 'evento-molti-progetti', title: 'Evento', start_date: '2026-12-19', project_id: child.id };
  await S.putRows({ projects, tasks: [task], events: [event] });
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM projects WHERE user_id = ?').get(uid).n, projects.length);
  assert.equal(db.raw.prepare('SELECT parent_id FROM projects WHERE id = ?').get(child.id).parent_id, parent.id);
  assert.equal(db.getTask(uid, task.id).project_id, child.id);
  assert.equal(db.raw.prepare('SELECT project_id FROM events WHERE id = ?').get(event.id).project_id, child.id);
  assert.equal(Object.keys(S.snapshot().dirty.projects).length, 0);
});

test('i progetti eliminati partono per ultimi: un server nuovo elimina i task che vi trova ancora', async (t) => {
  const real = globalThis.fetch, sent = [];
  globalThis.fetch = (url, opts) => { if (String(url).endsWith('/api/sync')) sent.push(JSON.parse(opts.body)); return real(url, opts); };
  t.after(() => { globalThis.fetch = real; });
  const uid = user('eliminati-ultimi'), S = device(uid);
  const p = S.saveProject({ name: 'Da eliminare' }), task = S.saveTask({ title: 'Resta', project_id: p.id });
  await S.syncAll();
  sent.length = 0;
  S.saveProject({ name: 'Nuovo' });
  S.deleteProject(p.id);
  await S.syncAll();
  const at = (kind, id) => sent.findIndex((b) => b[kind].some((x) => x.id === id));
  assert.ok(at('tasks', task.id) >= 0 && at('tasks', task.id) < at('projects', p.id), JSON.stringify(sent.map((b) => [b.projects.length, b.tasks.length])));
  assert.equal(db.getTask(uid, task.id).project_id, null);
  // Spostato altrove e progetto eliminato, tutto in coda: il task resta dove è stato messo.
  const da = S.saveProject({ name: 'Da' }), a = S.saveProject({ name: 'A' }), x = S.saveTask({ title: 'Spostato', project_id: da.id });
  await S.syncAll();
  S.saveTask({ id: x.id, project_id: a.id });
  S.deleteProject(da.id);
  await S.syncAll();
  assert.equal(db.getTask(uid, x.id).project_id, a.id);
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

test('le regole Kanban rimappano i destinatari o disattivano le assegnazioni senza corrispondenza', () => {
  const S = device(), D = device();
  const cols = [
    { id: 'assegna', name: 'Assegna', rules: { assign: { to: [1, 3] } } },
    { id: 'sconosciuto', name: 'Sconosciuto', rules: { assign: { to: [3] }, priority: 2 } },
    { id: 'togli', name: 'Togli', rules: { assign: { to: [] } } },
  ];
  const project = S.saveProject({ name: 'Bacheca', board: { cols } });
  const doc = { projects: [project], tasks: [], events: [], alarms: [] };
  const planned = B.plan(doc, D.snapshot(), { people: { 1: 2, 3: 4 }, me: 2 }).rows.projects[0].board.cols;
  assert.deepEqual(planned.map((c) => c.rules), [
    { assign: { to: [2], add: false } }, { priority: 2 }, { assign: { to: [], add: false } },
  ]);
  assert.equal(B.plan(doc, D.snapshot()).rows.projects[0].board.cols[0].rules.assign, undefined);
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
  assert.deepEqual(plan.localCounts, { searches: 1, places: 1 });
  assert.ok(plan.prefs);
  assert.equal(plan.prefs.views[p.id], 'list');
  assert.equal(preview(true).prefs.views[p.id], 'gantt');
  await B.restore(T, doc, options);
  assert.deepEqual(JSON.parse(T.mem.get('raptor.saved')), ['ricerca salvata']);
  assert.equal(JSON.parse(T.mem.get('raptor.places'))[0].name, 'Casa');
  assert.deepEqual(db.projectPrefs(uid).fav, [p.id]);
  const again = (await B.check(T, doc, options)).preview(false);
  assert.equal(again.prefs, undefined);
  assert.equal(again.prefsOverwrite, true);
  assert.deepEqual(again.localCounts, { searches: 0, places: 0 });
  await B.restore(T, doc, { ...options, overwrite: true });
  assert.equal(db.projectPrefs(uid).views[p.id], 'gantt');
});

test('la copia offline conserva per intero le ricerche e i nomi dei luoghi lunghi', async () => {
  const S = device(), T = device();
  const name = 'Luogo 🗺️ ' + 'zona storica '.repeat(8) + 'fine';
  const place = { name, lat: 45, lng: 9, radius: 200, on: 'leave' };
  const query = 'parola lunga 🦕 '.repeat(29) + 'ultima';
  const task = S.saveTask({ title: 'Avviso per luogo', place });
  const copy = await B.exportAll(S, { local: { places: [place], searches: [query] } });
  const data = (await B.unpack(copy.blob)).get('raptor.json');
  const raw = JSON.parse(await (await data()).text());
  assert.deepEqual(raw.tasks[0].place, place);
  assert.deepEqual(raw.places, [place]);
  assert.deepEqual(raw.searches, [query]);
  await B.restore(T, await B.read(copy.blob), { storage: T.localStorage });
  assert.deepEqual(T.task(task.id).place, place);
  assert.deepEqual(JSON.parse(T.mem.get('raptor.saved')), [query]);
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
  assert.equal(dati().restoring, 1);
  S.mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(db.getUserByUsername('yuri').id, 'p') }));
  await S.syncAll();
  assert.equal(dati().restoring, undefined);
});
