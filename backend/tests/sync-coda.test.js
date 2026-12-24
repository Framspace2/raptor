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
