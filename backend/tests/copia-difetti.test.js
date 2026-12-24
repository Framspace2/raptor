// Copia e ripristino: archivi rifatti o alterati, autore dei commenti, righe che
// sembravano sempre diverse, e quello che l'esito deve dire.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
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
function device(userId = null, native = {}) {
  const mem = new Map();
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
