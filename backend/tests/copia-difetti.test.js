// Copia e ripristino: archivi rifatti o alterati, autore dei commenti, righe che
// sembravano sempre diverse, e quello che l'esito deve dire.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-difetti-'));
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

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
// Lo store come gira nell'app Android, collegato al server di prova o no.
function device(userId = null, native = {}, mem = new Map()) {
  if (userId) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') }));
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorNative: native, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  return Object.assign(window.RaptorStore, { mem, localStorage });
}
const user = (name) => { db.createUser({ username: name, password: 'password-lunga' }); return db.getUserByUsername(name).id; };
const copy = async (S, opts) => (await B.exportAll(S, opts)).blob;
const reread = async (S, fn) => {
  const files = [];
  for (const [name, get] of await B.unpack(await copy(S))) {
    let data = await get();
    if (name === 'raptor.json') { const doc = JSON.parse(await data.text()); fn(doc); data = JSON.stringify(doc); }
    files.push({ name, data });
  }
  return B.read(await B.pack(files));
};
const repack = async (blob, rename = (n) => n, extra = []) => {
  const files = [...extra];
  for (const [name, get] of await B.unpack(blob)) files.push({ name: rename(name), data: Buffer.from(await (await get()).arrayBuffer()) });
  return Zip.build(files);
};
// Cambia un campo nell'elenco in fondo allo zip, per ogni file.
function patchDir(buf, at, value, size = 4) {
  const b = Buffer.from(buf);
  for (let p = b.readUInt32LE(b.length - 22 + 16); b.readUInt32LE(p) === 0x02014b50; p += 46 + b.readUInt16LE(p + 28) + b.readUInt16LE(p + 30)) b.writeUIntLE(value, p + at, size);
  return new Blob([b]);
}

test('zip ricompresso con le cartelle, o dentro una cartella: si legge', async () => {
  const u = user('cartelle'), S = device(u), t = S.saveTask({ title: 'Uno' });
  await S.syncAll();
  const a = db.addAttachment(u, t.id, { name: 'a.txt', mime: 'text/plain', data: Buffer.from('ciao') });
  const blob = await copy(S);
  const dirs = [{ name: 'allegati/', data: '' }, { name: `allegati/${a.id}/`, data: '' }];
  for (const z of [await repack(blob, undefined, dirs), await repack(blob, (n) => 'raptor-2026/' + n, [{ name: 'raptor-2026/', data: '' }])]) {
    const doc = await B.read(new Blob([z]));
    assert.equal(doc.tasks.length, 1);
    assert.equal(await (await doc.attachments[0].file()).text(), 'ciao');
  }
});

test('zip ricompresso che non si sa leggere: il messaggio dice perché', async (t) => {
  const z = await repack(await copy(device()));
  await assert.rejects(B.read(patchDir(z, 10, 14, 2)), /ricompresso/); // LZMA
  await assert.rejects(B.read(patchDir(z, 8, 0x0801, 2)), /ricompresso/); // con password
  await assert.rejects(B.read(patchDir(z, 24, 0xffffffff)), /file originale/); // zip64
  const real = globalThis.DecompressionStream;
  t.after(() => { globalThis.DecompressionStream = real; });
  globalThis.DecompressionStream = class { constructor() { throw new TypeError('Unsupported compression format'); } };
  await assert.rejects(B.read(new Blob([z])), /ricompresso/);
  delete globalThis.DecompressionStream;
  await assert.rejects(B.read(new Blob([z])), /ricompresso/);
});

test('zip che si gonfia: si rifiuta senza espanderlo, anche se dichiara il falso', async (t) => {
  const real = globalThis.DecompressionStream;
  t.after(() => { globalThis.DecompressionStream = real; });
  let out = 0, opened = 0;
  globalThis.DecompressionStream = class {
    constructor(f) {
      opened++;
      const d = new real(f);
      this.writable = d.writable;
      this.readable = d.readable.pipeThrough(new TransformStream({ transform(c, x) { out += c.length; x.enqueue(c); } }));
    }
  };
  const bomb = await Zip.build([{ name: 'raptor.json', data: Buffer.alloc(64 * 2 ** 20) }]);
  // Dichiara 300 MB: non si comincia nemmeno.
  await assert.rejects(B.read(patchDir(bomb, 24, 300 * 2 ** 20)), /troppo grande/);
  assert.equal(opened, 0);
  // Dichiara 100 byte e ne contiene 64 MB: ci si ferma subito.
  await assert.rejects(B.read(patchDir(bomb, 24, 100)), /rovinato/);
  assert.ok(opened === 1 && out < 2 ** 20, `espansi ${out} byte`);
  // Tanti file che insieme superano il limite.
  const many = await Zip.build(Array.from({ length: 30 }, (_, i) => ({ name: `f${i}`, data: 'x' })));
  await assert.rejects(B.unpack(patchDir(many, 24, 10 * 2 ** 20)), /troppo grande/);
});

test('file diventato illeggibile: il messaggio è in italiano, anche a metà ripristino', async () => {
  const u = user('illeggibile'), S = device(u), t = S.saveTask({ title: 'Uno' });
  await S.syncAll();
  db.addAttachment(u, t.id, { name: 'a.txt', mime: 'text/plain', data: Buffer.from('ciao') });
  const blob = await copy(S);
  let gone = false;
  const file = (b) => ({ size: b.size, slice: (...x) => file(b.slice(...x)), arrayBuffer: () => (gone ? Promise.reject(new DOMException('The requested file could not be read', 'NotReadableError')) : b.arrayBuffer()), text: () => b.text() });
  const doc = await B.read(file(blob));
  gone = true;
  await assert.rejects(doc.attachments[0].file(), /non si legge più/);
  await assert.rejects(B.read(file(blob)), /non si legge più/);
  await assert.rejects(B.restore(device(user('illeggibile2')), doc), /non si legge più/);
});

test('commenti ripristinati: l\'autore lo dice il server, e si vede che vengono da una copia', async () => {
  const u = user('ada'), S = device(u), t = S.saveTask({ title: 'Uno' });
  await S.syncAll();
  const send = (c) => S.api('/api/backup/comments', { body: { comments: [{ task_id: t.id, body: 'x', created_at: 1000, ...c }] } });
  await send({ id: 'commento-a1', mine: true, author: 'Il capo', user_id: 999 });
  await send({ id: 'commento-a2', mine: 'sì', author: 'ada' });
  await send({ id: 'commento-a3', author: '  Bea \u202e\n (dal backup) (dal backup)' });
  assert.deepEqual(db.listComments(t.id).map((c) => [c.id, c.author, c.user_id]).sort(), [
    ['commento-a1', 'ada (dal backup)', u], ['commento-a2', 'ada (dal backup)', null], ['commento-a3', 'Bea (dal backup)', null]]);
  // Copia e ripristino di nuovo: la dicitura non si ripete, e il commento resta suo.
  const doc = await B.read(await copy(S));
  for (const c of db.listComments(t.id)) db.deleteComment(c.id);
  await B.restore(S, doc);
  assert.deepEqual(db.listComments(t.id).map((c) => [c.author, c.user_id]).sort(), [['Bea (dal backup)', null], ['ada (dal backup)', null], ['ada (dal backup)', u]]);
});

test('etichette doppie, luoghi lunghi, fine prima dell\'inizio, sottotask fuori dal progetto del padre: dopo il ripristino sono uguali', async () => {
  const S = device();
  const p = S.saveProject({ name: 'P' }), q = S.saveProject({ name: 'Q' });
  const a = S.saveTask({ title: 'Padre', project_id: p.id }), b = S.saveTask({ title: 'Figlio', parent_id: a.id });
  S.saveEvent({ title: 'Giorni', start_date: '2027-01-10' });
  S.saveEvent({ title: 'Ore', start_date: '2027-01-11' });
  const doc = await reread(S, (d) => {
    Object.assign(d.tasks.find((x) => x.id === a.id), { labels: ['casa', 'Casa', 'casa'], place: { name: 'L'.repeat(200), lat: 1, lng: 2 } });
    d.tasks.find((x) => x.id === b.id).project_id = q.id;
    Object.assign(d.events.find((x) => x.title === 'Giorni'), { end_date: '2027-01-01' });
    Object.assign(d.events.find((x) => x.title === 'Ore'), { start_time: '10:00', end_time: '09:00' });
  });
  for (const D of [device(user('uguali')), device()]) {
    assert.deepEqual((await B.restore(D, doc, { overwrite: true })).failed, []);
    const again = (await B.check(D, doc)).preview(true);
    for (const k of B.KINDS) assert.deepEqual([again.stats[k].add, again.stats[k].change], [0, 0], k);
    assert.equal(D.task(b.id).project_id, p.id);
  }
});

test('commento modificato dopo la copia: resta com\'è, e l\'esito lo dice solo a chi lo vede', async () => {
  const u = user('carla'), S = device(u), t = S.saveTask({ title: 'Uno' });
  await S.syncAll();
  const c = db.addComment(u, t.id, 'Prima'), fermo = db.addComment(u, t.id, 'Fermo');
  const doc = await B.read(await copy(S));
  assert.equal((await B.restore(S, doc)).edited, 0);
  await new Promise((r) => setTimeout(r, 5));
  db.editComment(c.id, 'Dopo');
  const r = await B.restore(S, doc);
  assert.deepEqual([r.edited, r.failed], [1, []]);
  assert.equal(db.getComment(c.id).body, 'Dopo');
  const other = await device(user('curioso')).api('/api/backup/check', { body: { format: B.FORMAT, projects: [], tasks: [], events: [], alarms: [], people: [], attachments: [], comments: [[c.id, t.id, 1], [fermo.id, t.id, 1]] } });
  assert.deepEqual(other.edited, []);
});

test('promemoria già passato: ripristinando non parte un\'altra volta', async () => {
  const u = user('dora'), S = device(u), at = Date.now() - 3600000, d = new Date(at);
  const when = { due_date: M.ymd(d), due_time: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`, remind: 'notify' };
  const spostato = S.saveTask({ title: 'Spostato', ...when }), nuovo = S.saveTask({ title: 'Nuovo', ...when }), futuro = S.saveTask({ title: 'Futuro', ...when, due_date: M.addDays(M.today(), 3) });
  await S.syncAll();
  const doc = await B.read(await copy(S));
  S.saveTask({ id: spostato.id, due_date: M.addDays(M.today(), 5) });
  await S.syncAll();
  const due = () => db.dueReminders(Date.now()).map((t) => t.id);
  assert.ok(due().includes(nuovo.id), 'prima del ripristino è da inviare');
  await B.restore(S, doc, { overwrite: true });
  assert.ok(!due().includes(spostato.id), 'tornato a un\'ora passata');
  const altra = user('dora2');
  await B.restore(device(altra), doc);
  assert.deepEqual(db.dueReminders(Date.now()).filter((t) => t.user_id === altra), []);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM tasks WHERE user_id = ? AND remind_at > ? AND reminded_at IS NULL').get(altra, Date.now()).n, 1, futuro.title);
});

test('senza server: un ripristino grande non svuota il registro', async () => {
  const S = device();
  for (let i = 0; i < 3500; i++) S.saveTask({ title: 'T' + i });
  await new Promise((r) => setTimeout(r));
  const doc = await B.read(await copy(S)), D = device();
  D.saveTask({ title: 'Scritto a mano' });
  await B.restore(D, doc);
  const log = await D.activity({ limit: 5000 });
  assert.equal(log.length, 3000);
  assert.equal(log[log.length - 1].title, 'Scritto a mano');
});

test('due task padre l\'uno dell\'altro: il giro si scioglie, nella copia e con quelli di adesso', async () => {
  const S = device(), a = S.saveTask({ title: 'A' }), b = S.saveTask({ title: 'B' }), c = S.saveTask({ title: 'C', parent_id: a.id });
  const giro = await reread(S, (d) => { for (const t of d.tasks) if (t.id !== c.id) t.parent_id = t.id === a.id ? b.id : a.id; });
  const loops = (D) => D.allTasks().filter((t) => { const seen = new Set(); let x = t; while (x && !seen.has(x.id)) { seen.add(x.id); x = D.parent(x); } return !!x; }).length;
  const D = device();
  await B.restore(D, giro);
  assert.equal(D.allTasks().length, 3);
  assert.equal(loops(D), 0);
  // Nella copia A sta sotto B; adesso B sta sotto A, che è stato eliminato.
  const E = device(), x = E.saveTask({ title: 'X' }), y = E.saveTask({ title: 'Y' });
  E.saveTask({ id: x.id, parent_id: y.id });
  const doc = await B.read(await copy(E));
  E.saveTask({ id: x.id, parent_id: null });
  E.saveTask({ id: y.id, parent_id: x.id });
  E.saveTask({ id: x.id, deleted: 1 });
  await B.restore(E, doc);
  assert.equal(E.allTasks().length, 2);
  assert.equal(loops(E), 0);
});

test('l\'esito dice: task nel cestino, ricerche e luoghi saltati; un sottotask di un sottotask resta al suo livello', async () => {
  const S = device(), p = S.saveProject({ name: 'Via' }), a = S.saveTask({ title: 'A', project_id: p.id }), b = S.saveTask({ title: 'B', parent_id: a.id }), c = S.saveTask({ title: 'C', parent_id: a.id });
  S.trashProject(p.id, true);
  const doc = await reread(S, (d) => {
    d.tasks.find((t) => t.id === c.id).parent_id = b.id;
    d.searches = ['nuova', 'già qui', 'altra'];
    d.places = [{ name: 'Casa', lat: 1, lng: 1 }, { name: 'Bar', lat: 2, lng: 2 }, { name: 'Uguale', lat: 3, lng: 3 }];
  });
  const D = device();
  D.localStorage.setItem('raptor.saved', JSON.stringify(['già qui', ...Array.from({ length: 18 }, (_, i) => 'r' + i)]));
  D.localStorage.setItem('raptor.places', JSON.stringify([{ name: 'Casa', lat: 9, lng: 9 }, { name: 'Uguale', lat: 3, lng: 3 }]));
  const r = await B.restore(D, doc, { storage: D.localStorage });
  assert.equal(r.trashed, 3);
  assert.deepEqual(r.localCounts, { searches: 1, places: 1 });
  assert.deepEqual(r.localSkipped, { searches: 1, places: 1 });
  assert.equal(D.task(c.id).parent_id, b.id);
});

test('notifica ancora a schermo di un task che ha cambiato id: Fatto lo trova', async () => {
  let actions = [];
  const u = user('elsa'), altri = user('fabio'), S = device(u, { takeActions: () => { const a = JSON.stringify(actions); actions = []; return a; } });
  const t = S.saveTask({ title: 'Mio' }), old = t.id;
  const F = device(altri);
  F.saveTask({ id: old, title: 'Di un altro' });
  await F.syncAll();
  await S.syncAll();
  const mio = S.allTasks().find((x) => x.title === 'Mio');
  assert.notEqual(mio.id, old);
  actions = [{ type: 'done', id: old }];
  S.takeNativeActions();
  assert.equal(S.task(mio.id).status, 'done');
});

test('notifica di un id che ora è il task visibile di un altro: decide l\'ora, e nel dubbio non si tocca nulla', async () => {
  let actions = [];
  const native = { takeActions: () => { const a = JSON.stringify(actions); actions = []; return a; } };
  const u = user('gina'), S = device(u, native), F = device(user('ugo'));
  const t = S.saveTask({ title: 'Mio' }), old = t.id, p = F.saveProject({ name: 'Comune' });
  F.saveTask({ id: old, title: 'Di un altro', project_id: p.id, due_date: M.addDays(M.today(), 2), due_time: '09:00', remind: 'notify' });
  await F.syncAll();
  await S.syncAll();
  db.shareProject(db.getUserByUsername('ugo').id, p.id, u, 'write');
  await S.syncAll();
  const mio = S.allTasks().find((x) => x.title === 'Mio'), suo = S.task(old);
  assert.equal(suo.title, 'Di un altro');
  const act = (a) => { actions = [{ id: old, ...a }]; S.takeNativeActions(); return [S.task(mio.id).status, S.task(old).status]; };
  assert.deepEqual(act({ type: 'done' }), ['todo', 'todo'], 'senza l\'ora non si sa di chi è');
  assert.deepEqual(act({ type: 'done', rang: Date.now() - 3600000 }), ['done', 'todo']);
  S.saveTask({ id: mio.id, status: 'todo' });
  assert.deepEqual(act({ type: 'done', rang: suo.remind_at }), ['todo', 'done']);
});

test('id cambiati da più di 3 giorni: si tolgono da soli', async () => {
  const u = user('ivo'), mem = new Map(), S = device(u, {}, mem);
  S.saveTask({ title: 'Uno' });
  await S.syncAll();
  const key = 'raptor.data.v1', d = JSON.parse(mem.get(key));
  d.moved = { vecchio: { to: 'x', at: Date.now() - 4 * 86400000 }, recente: { to: 'y', at: Date.now() } };
  mem.set(key, JSON.stringify(d));
  await device(u, {}, mem).syncAll();
  assert.deepEqual(Object.keys(JSON.parse(mem.get(key)).moved), ['recente']);
});

test('orologio del dispositivo indietro: un promemoria rimandato suona di nuovo', async () => {
  const u = user('lia'), S = device(u), t = S.saveTask({ title: 'Rimandato', due_date: M.today(), due_time: '00:00', remind: 'notify' });
  await S.syncAll();
  // Inviato dal server un'ora avanti; il dispositivo lo riceve, poi manda un'ora più indietro.
  const sent = Date.now() + 3600000, at = sent - 1800000;
  db.raw.prepare('UPDATE tasks SET reminded_at = ? WHERE id = ?').run(sent, t.id);
  const row = { ...S.task(t.id), remind_at: at, reminded_at: sent, updated_at: Date.now() + 1000 };
  await S.api('/api/sync', { body: { since: 0, tasks: [row], projects: [] } });
  const now = db.raw.prepare('SELECT remind_at, reminded_at FROM tasks WHERE id = ?').get(t.id);
  assert.deepEqual([now.remind_at, now.reminded_at], [at, null]);
});

test('un task sotto un giro tiene il padre: si scioglie solo il giro', async () => {
  const S = device(), a = S.saveTask({ title: 'A' }), b = S.saveTask({ title: 'B' }), c = S.saveTask({ title: 'C', parent_id: a.id });
  const D = device();
  await B.restore(D, await reread(S, (d) => { for (const t of d.tasks) if (t.id !== c.id) t.parent_id = t.id === a.id ? b.id : a.id; }));
  assert.deepEqual([a, b, c].map((t) => D.task(t.id).parent_id), [b.id, null, a.id]); // si toglie un legame solo
  // Il giro nasce con i dati di adesso: nella copia A sta sotto B, che adesso sta sotto A e nella copia non c'è. Vale la copia.
  for (const first of [true, false]) {
    const E = device(), x = E.saveTask({ title: 'X' }), y = E.saveTask({ title: 'Y' }), z = E.saveTask({ title: 'Z', parent_id: x.id });
    const doc = await reread(E, (d) => {
      d.tasks = d.tasks.filter((t) => t.id !== y.id).sort((m) => ((m.id === z.id) === first ? -1 : 1));
      d.tasks.find((t) => t.id === x.id).parent_id = y.id;
    });
    E.saveTask({ id: y.id, parent_id: x.id });
    E.saveTask({ id: z.id, parent_id: null });
    await B.restore(E, doc, { overwrite: true });
    assert.deepEqual([E.task(x.id).parent_id, E.task(y.id).parent_id], [y.id, null]);
    assert.equal(E.task(z.id).parent_id, x.id);
  }
});
