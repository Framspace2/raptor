// La coda delle modifiche in store.js, con un server finto (#155, #171, #205, #209).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const Activity = require('../public/js/activity.js');
const store = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');

const KEY = 'raptor.data.v1';
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
// fetch: chi risponde. Senza, l'app non ha un server. mem: la memoria del telefono.
function device(fetch, mem = new Map()) {
  if (fetch) mem.set('raptor.server', JSON.stringify({ url: 'https://raptor.test', token: 't' }));
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, v), removeItem: (k) => mem.delete(k) };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const setTimeout_ = (fn, ms) => { const t = setTimeout(fn, Math.min(ms, 20)); t.unref(); return t; };
  vm.runInNewContext(store, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: setTimeout_, clearTimeout, setInterval() {}, fetch, AbortController, crypto });
  return window.RaptorStore;
}
const attesa = async (vero, che) => { for (let i = 0; i < 100; i++) { if (vero()) return; await new Promise((r) => setTimeout(r, 10)); } assert.fail(che); };

test('una risposta che non viene dal server non svuota la coda (#209)', async () => {
  const false_ = {
    'pagina di un proxy': () => new Response('<html>Accedi alla rete</html>', { status: 200 }),
    'risposta troncata': () => new Response('{"tasks":[{"id":', { status: 200 }),
    'risposta vuota': () => new Response('', { status: 200 }),
    'JSON di un altro': () => json({ ok: true }),
    'JSON che non è un oggetto': () => json(null),
  };
  for (const [nome, risposta] of Object.entries(false_)) {
    let buona = false;
    const inviati = [];
    const S = device(async (_, { body }) => { const b = JSON.parse(body); inviati.push(b.tasks.map((t) => t.title)); return buona ? json({ rev: 5, tasks: b.tasks }) : risposta(); });
    S.saveTask({ title: 'Da non perdere' });
    await S.sync();
    assert.ok(S.status().error, nome);
    assert.ok(S.pending(), nome);
    assert.equal(S.status().lastSync, 0, nome);
    buona = true;
    await S.syncAll();
    assert.deepEqual(inviati.at(-1), ['Da non perdere'], nome);
    assert.equal(S.pending(), false, nome);
  }
});

// Un server che tiene un task solo e risponde quando glielo si dice.
function inAttesa() {
  const g = { corpi: [], via: null };
  g.fetch = (_, { body }) => new Promise((ok) => {
    const b = JSON.parse(body);
    // Un giro senza niente da mandare (un timer rimasto indietro) non è un invio.
    if (!b.tasks.length) return void ok(json({ rev: b.since }));
    g.corpi.push(b); g.via = (o) => { g.via = null; ok(json(o)); };
  });
  return g;
}

test('una modifica fatta durante l\'invio resta, anche se l\'altro dispositivo ha l\'orologio avanti (#171)', async () => {
  const g = inAttesa(), S = device(g.fetch);
  const t = S.saveTask({ title: 'Prima' });
  S.sync(); await attesa(() => g.via, 'primo invio');
  g.via({ rev: 1, tasks: [{ ...t }] });
  await attesa(() => !S.pending(), 'inviato');
  S.saveTask({ id: t.id, title: 'Seconda' });
  S.sync(); await attesa(() => g.via, 'secondo invio');
  S.saveTask({ id: t.id, due_date: '2027-01-15' });
  // Il server unisce una modifica alle note, con un'ora di 5 minuti avanti.
  g.via({ rev: 2, tasks: [{ ...t, title: 'Seconda', notes: 'Di un altro', updated_at: Date.now() + 300000 }] });
  await attesa(() => g.corpi.length === 3, 'la modifica nuova riparte da sola');
  assert.equal(S.task(t.id).due_date, '2027-01-15');
  const [out] = g.corpi[2].tasks;
  assert.equal(out.due_date, '2027-01-15');
  // La base è la versione appena mandata: cambiata risulta solo la data.
  assert.equal(out._base.title, 'Seconda');
  assert.equal(out._base.due_date ?? null, null);
  assert.equal('_base' in out._base, false);
});

test('una riga rifiutata e poi toccata tiene la base di prima (#171)', async () => {
  const g = inAttesa(), S = device(g.fetch);
  const t = S.saveTask({ title: 'Prima' });
  S.sync(); await attesa(() => g.via, 'primo invio');
  S.saveTask({ id: t.id, title: 'Toccata' });
  g.via({ rev: 1, rejected: [{ kind: 'tasks', id: t.id }] });
  await attesa(() => g.corpi.length === 2, 'riparte');
  assert.equal(g.corpi[1].tasks[0]._base, null);
});

test('quello che arriva in coda durante un invio parte subito dopo (#205)', async () => {
  const g = inAttesa(), S = device(g.fetch);
  S.saveTask({ title: 'Uno' });
  S.sync(); await attesa(() => g.via, 'primo invio');
  S.saveTask({ title: 'Due' });
  await new Promise((r) => setTimeout(r, 60)); // il timer di «Due» è già scattato a vuoto
  g.via({ rev: 1, tasks: [] });
  await attesa(() => g.corpi.length === 2, 'secondo invio');
  assert.deepEqual(g.corpi[1].tasks.map((x) => x.title), ['Due']);
});

test('senza server gli eliminati da più di 30 giorni spariscono; dopo un server no (#155)', () => {
  const vecchio = Date.now() - 31 * 86400000;
  const prova = (extra, base = null) => {
    const mem = new Map();
    const S = device(null, mem);
    const [a, b, c] = ['Vecchio', 'Recente', 'Vivo'].map((title) => S.saveTask({ title }));
    S.deleteTask(a.id); S.deleteTask(b.id);
    const d = S.snapshot();
    d.tasks[a.id].updated_at = vecchio; d.tasks[c.id].updated_at = vecchio;
    d.base.tasks[a.id] = base;
    mem.set(KEY, JSON.stringify({ ...d, ...extra }));
    const S2 = device(null, mem);
    S2.start();
    const x = JSON.parse(mem.get(KEY));
    return [a, b, c].map(({ id }) => [id in x.tasks, id in x.dirty.tasks, id in x.base.tasks]);
  };
  const c = [true, true, true];
  assert.deepEqual(prova({}), [[false, false, false], c, c]);
  // Il server di prima li ha ancora: al ricollegamento l'eliminazione deve arrivare.
  assert.deepEqual(prova({ me: 1 }), [c, c, c]);
  // Arrivato da una copia: è ancora sul server della copia, a cui ci si può collegare.
  assert.deepEqual(prova({}, 1), [c, c, c]);
  assert.deepEqual(prova({}, { title: 'Vecchio', _copy: 1 }), [c, c, c]);
});
