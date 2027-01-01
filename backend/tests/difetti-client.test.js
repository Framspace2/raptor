// Difetti dell'interfaccia trovati nella revisione completa del codice: store.js
// come gira nel browser e nell'app, import da Todoist, Scrivi in blocco, registro.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-difetti-client-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000' });

const { app } = require('../server');
const db = require('../db');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const Activity = require('../public/js/activity.js');
const Calendar = require('../public/js/calendario.js');
const Bulk = require('../public/js/bulk.js');
const Importer = require('../public/js/importer.js');
const { parse } = require('../public/js/parse.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
const sereno = { ...console, warn() {} };
// Senza rete, o con «rete» come fetch. spazio: quanti caratteri entrano in localStorage.
function avvia({ mem = new Map(), rete = null, spazio = Infinity } = {}) {
  const eventi = [];
  const pieno = (k, v) => [...mem].reduce((n, [a, b]) => n + (a === k ? 0 : a.length + b.length), k.length + v.length) > spazio;
  const localStorage = { getItem: (k) => mem.get(k) ?? null, removeItem: (k) => mem.delete(k),
    setItem: (k, v) => { v = String(v); if (pieno(k, v)) throw new DOMException('pieno', 'QuotaExceededError'); mem.set(k, v); } };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorCalendario: Calendar, RaptorNative: {}, dispatchEvent: (e) => eventi.push(e.type), addEventListener() {} };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console: sereno, queueMicrotask, Event, URL, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: rete || (async () => { throw new Error('rete'); }), AbortController, crypto });
  return Object.assign(window.RaptorStore, { eventi });
}
let n = 0;
function utente(nome) { const username = `${nome}-${++n}`; return db.createUser({ username, password: 'password-lunga' }).id; }
// Un dispositivo dell'utente u, collegato al server vero.
function dispositivo(u) {
  const token = db.createDevice(u, 'd'), chiamate = [];
  const S = avvia({ mem: new Map([['raptor.server', JSON.stringify({ url: base, token })]]), rete: async (url, o) => { const r = await fetch(url, { ...o, signal: undefined }); chiamate.push(r.status); return r; } });
  return Object.assign(S, { chiamate });
}
const gira = async (...S) => { for (let i = 0; i < 2; i++) for (const s of S) await s.sync(); };

// ── Store ────────────────────────────────────────────────────
test('rete locale: gli indirizzi per cui Android 17 vuole il permesso, senza quelli di Tailscale', () => {
  const S = avvia();
  for (const u of ['https://192.168.1.10:8443', 'https://10.0.2.2:3443', 'http://172.16.0.1', 'https://172.31.255.1', 'https://169.254.1.1', 'https://raptor.azienda.local:8443', 'https://NAS.local', 'https://[fe80::1]', 'https://[fd12:3456::1]:8443'])
    assert.equal(S.localAddress(u), true, u);
  for (const u of ['https://raptor.example.it', 'https://8.8.8.8', 'https://172.32.0.1', 'https://100.101.1.2', 'https://nas.tail1234.ts.net', 'https://[fd7a:115c:a1e0::1]', 'https://[2001:db8::1]', 'https://10.example.it', 'https://local.example.it', '', 'nas'])
    assert.equal(S.localAddress(u), false, u);
});
test('sync: si distingue il server non raggiunto da quello che rifiuta', async () => {
  const mem = () => new Map([['raptor.server', JSON.stringify({ url: 'https://nas.local', token: 't' })]]);
  const muto = avvia({ mem: mem() });
  await muto.sync();
  assert.equal(muto.status().network, true);
  const rifiuta = avvia({ mem: mem(), rete: async () => new Response('{"error":"No"}', { status: 403 }) });
  await rifiuta.sync();
  assert.equal(rifiuta.status().error, 'No');
  assert.equal(rifiuta.status().network, false);
});
test('duplicare un task copia anche i sottotask, con i loro campi e nella stessa sezione', () => {
  const S = avvia(), p = S.saveProject({ name: 'P' }), s = S.saveSection({ project_id: p.id, name: 'Sez' });
  const a = S.saveTask({ title: 'A', project_id: p.id, section_id: s.id, notes: 'note', labels: ['x'], priority: 2, due_date: '2027-01-10', duration: 90, duration_unit: 'minute' });
  const b = S.saveTask({ title: 'B', parent_id: a.id }), c = S.saveTask({ title: 'C', parent_id: b.id, priority: 1 });
  const { copia, ids } = S.duplicateTask(a.id);
  assert.equal(ids.length, 3);
  assert.ok(ids.every((id) => ![a.id, b.id, c.id].includes(id)));
  const k = S.task(copia.id);
  assert.deepEqual([k.title, k.notes, [...k.labels], k.priority, k.due_date, k.duration, k.section_id, k.project_id], ['A', 'note', ['x'], 2, '2027-01-10', 90, s.id, p.id]);
  const [b2] = S.children(copia.id), [c2] = S.children(b2.id);
  assert.deepEqual([b2.title, c2.title, c2.priority, c2.project_id], ['B', 'C', 1, p.id]);
});
test('cambiare solo la durata, o solo la sua unità, non cancella l\'altra', () => {
  const S = avvia(), t = S.saveTask({ title: 'A', due_date: '2027-01-10', due_time: '09:00', duration: 60, duration_unit: 'minute' });
  S.saveTask({ id: t.id, duration: 90 });
  assert.deepEqual([S.task(t.id).duration, S.task(t.id).duration_unit], [90, 'minute']);
  S.saveTask({ id: t.id, title: 'B' });
  assert.deepEqual([S.task(t.id).duration, S.task(t.id).duration_unit], [90, 'minute']);
});
test('memoria piena: si accorcia il registro, non si perde il task', async () => {
  const mem = new Map(), S = avvia({ mem }), t = S.saveTask({ title: 'A' });
  for (let i = 0; i < 400; i++) S.saveTask({ id: t.id, title: 'Titolo di prova ' + i });
  await new Promise((r) => setTimeout(r, 20));
  const registro = mem.get('raptor.activity.v1').length, occupati = [...mem].reduce((x, [k, v]) => x + k.length + v.length, 0);
  const T = avvia({ mem, spazio: occupati + 200 });
  T.saveTask({ title: 'non deve perdersi ' + 'y'.repeat(400) });
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(mem.get('raptor.data.v1').includes('non deve perdersi'));
  assert.ok(mem.get('raptor.activity.v1').length < registro);
});
test('una riga con un id impossibile arrivata dal server si salta: il resto si sincronizza', async () => {
  const buona = { id: 'progetto-buono', name: 'Buono', color: '#123456', position: 1, updated_at: 5, deleted: 0 };
  const righe = ['constructor', 'toString', '__proto__'].map((id) => ({ ...buona, id, name: id }));
  let giri = 0;
  const S = avvia({ mem: new Map([['raptor.server', JSON.stringify({ url: 'https://raptor.test', token: 't' })]]),
    rete: async () => { giri++; return new Response(JSON.stringify({ now: Date.now(), rev: 9, projects: [...righe, buona], tasks: [], events: [], alarms: [], sections: [], order: 1, rrule: 1 })); } });
  await S.sync(); await S.sync();
  assert.ok(S.projects().some((p) => p.name === 'Buono'));
  assert.ok(!S.projects().some((p) => ['constructor', 'toString', '__proto__'].includes(p.name)));
  assert.ok(giri <= 3 && !S.status().error, `${giri} giri, ${S.status().error}`);
});
test('conflitto sulla data: scegliendo l\'altra anche il promemoria è quello di quel giorno', async () => {
  const u = utente('anna'), [A, B] = [dispositivo(u), dispositivo(u)];
  const t = A.saveTask({ title: 'Prova', due_date: '2027-03-10', due_time: '09:00', remind: 'notify' });
  await gira(A, B);
  A.saveTask({ id: t.id, due_date: '2027-03-11' });
  await new Promise((r) => setTimeout(r, 5));
  B.saveTask({ id: t.id, due_date: '2027-03-12' });
  await gira(A, B);
  const S = [A, B].find((x) => x.conflicts().length), c = S.conflicts()[0], scelta = c.kept === 'mine' ? c.theirs : c.mine;
  assert.equal(c.field, 'due_date');
  S.resolveConflict(c, true);
  const k = S.task(t.id);
  assert.deepEqual([k.due_date, M.ymd(new Date(k.remind_at)), k.reminded_at ?? null], [scelta, scelta, null]);
  await gira(A, B);
  assert.deepEqual([A, B].map((x) => M.ymd(new Date(x.task(t.id).remind_at))), [scelta, scelta]);
});
test('conflitto sullo stato: il momento in cui è stato fatto segue la scelta, in tutti e due i versi', async () => {
  for (const [primo, secondo] of [['done', 'doing'], ['doing', 'done']]) {
    const u = utente('anna'), [A, B] = [dispositivo(u), dispositivo(u)], t = A.saveTask({ title: 'Stato' });
    const metti = (S, status) => (status === 'done' ? S.toggleDone(t.id) : S.saveTask({ id: t.id, status }));
    await gira(A, B);
    metti(A, primo);
    await new Promise((r) => setTimeout(r, 5));
    metti(B, secondo);
    await gira(A, B);
    const S = [A, B].find((x) => x.conflicts().some((c) => c.field === 'status')), c = S.conflicts().find((x) => x.field === 'status');
    S.resolveConflict(c, true);
    const k = S.task(t.id);
    assert.equal(k.status, primo);
    assert.equal(!!k.completed_at, primo === 'done', `${k.status} ${k.completed_at}`);
  }
});

test('conflitto sulle etichette: i valori sono elenchi, da mostrare e da rimettere', async () => {
  const u = utente('anna'), [A, B] = [dispositivo(u), dispositivo(u)], t = A.saveTask({ title: 'Spesa' });
  await gira(A, B);
  A.saveTask({ id: t.id, labels: ['casa'] });
  await new Promise((r) => setTimeout(r, 5));
  B.saveTask({ id: t.id, labels: ['lavoro'] });
  await gira(A, B);
  const S = [A, B].find((x) => x.conflicts().length), c = S.conflicts()[0];
  assert.deepEqual([c.field, [c.mine, c.theirs].map(String).sort()], ['labels', ['casa', 'lavoro']]);
  assert.ok(Array.isArray(JSON.parse(JSON.stringify(c.mine))));
  // Anche riaprendo l'app con il conflitto salvato, da questa versione o da una di prima.
  const mem = new Map([['raptor.data.v1', JSON.stringify({ ...S.snapshot(), conflicts: [{ ...c, mine: '["casa"]', theirs: '["lavoro"]' }] })]]), R = avvia({ mem });
  assert.equal(R.task(t.id)?.title, 'Spesa');
  assert.deepEqual([[...R.conflicts()[0].mine], [...R.conflicts()[0].theirs]], [['casa'], ['lavoro']]);
  S.resolveConflict(c, true);
  assert.deepEqual([...S.task(t.id).labels], [...(c.kept === 'mine' ? c.theirs : c.mine)]);
});

// ── Import da Todoist ────────────────────────────────────────
const csv = (...righe) => 'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE,DATE_LANG\n' + righe.map((r) => ['task', r[0], '', 4, r[1] || 1, r[2] || '', 'en'].map((c) => `"${c}"`).join(',')).join('\n');
const leggi = (testo, now = new Date(2026, 11, 10)) => Importer.fromCsv(testo, 'Ferie', { now, parse });
test('importare di nuovo lo stesso file aggiunge solo quello che manca, sotto il padre giusto', () => {
  const S = avvia(), titoli = () => [...S.tasks()].map((t) => [t.title, t.parent_id && S.task(t.parent_id).title]);
  S.importTodoist(leggi(csv(['Viaggio'], ['Prenotare', 2])));
  S.importTodoist(leggi(csv(['Viaggio'], ['Prenotare', 2])));
  assert.equal(titoli().length, 2);
  // Un sottotask nuovo di un padre che c'è già, e uno omonimo sotto un altro padre.
  S.importTodoist(leggi(csv(['Viaggio'], ['Prenotare', 2], ['Valigia', 2], ['Lavoro'], ['Prenotare', 2])));
  assert.deepEqual(titoli().map((x) => x.join(' < ')).sort(), ['Lavoro < ', 'Prenotare < Lavoro', 'Prenotare < Viaggio', 'Valigia < Viaggio', 'Viaggio < ']);
});
test('una data che non esiste non diventa un altro giorno: resta scritta nelle note', () => {
  const data = (d) => leggi(csv(['T', 1, d])).tasks[0];
  for (const d of ['31 Feb', '2026-02-31']) { const t = data(d); assert.ok(!t.due_date && t.notes.includes(`Data originale: ${d}`), `${d}: ${JSON.stringify(t)}`); }
  assert.equal(data('Feb 29').due_date, '2028-02-29');
  assert.equal(data('Dec 15').due_date, '2026-12-15');
});

// ── Scrivi in blocco e registro ──────────────────────────────
test('Scrivi in blocco: con due progetti dallo stesso nome il task resta nel suo', () => {
  const projects = [{ id: 'uno', name: 'Casa' }, { id: 'due', name: 'Casa' }];
  const tasks = [{ id: 'aaaaaaaa-1111', title: 'Pulire', status: 'todo', due_date: null, due_time: null, project_id: 'due', parent_id: null, priority: 0, repeat: 'none', remind: 'none', remind_offset: 0 }];
  const p = Bulk.plan(Bulk.format(tasks, { projects }), { tasks, projects, parse, now: new Date(2026, 11, 10) });
  assert.deepEqual(p.counts, { new: 0, edit: 0, same: 1, error: 0 });
});
test('registro in CSV: un titolo che comincia come una formula resta testo', () => {
  const riga = Activity.toCsv([{ at: 0, kind: 'tasks', action: 'updated', title: '=HYPERLINK("http://x")', who: '@SUM(1)', item_id: 'x', changes: [] }], {}).split('\r\n')[1];
  assert.ok(!/(^|;)"?[=@+]/.test(riga) && riga.includes("'=HYPERLINK") && riga.includes("'@SUM"), riga);
});
