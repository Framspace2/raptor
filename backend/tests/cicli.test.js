// Sottotask senza giri: il server rifiuta un parent_id che renderebbe il task
// antenato di se stesso, dal sync (anche l'import passa di lì), dall'API v1 e
// dalle scritture interne.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');

let server, base, userId;
const api = (() => {
  let cookie = '';
  return async (p, { method, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    const json = text ? JSON.parse(text) : null;
    return { status: res.status, json };
  };
})();
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const r = await api('/api/setup', { body: { username: 'gino', password: 'password-lunga' } });
  assert.equal(r.status, 200);
  userId = (await api('/api/me')).json.user.id;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const uid = () => M.uuid();
const parentOf = (id) => db.raw.prepare('SELECT parent_id FROM tasks WHERE id = ?').get(id).parent_id;
let clock = Date.now();
const at = () => ++clock;
const sync = (tasks) => api('/api/sync', { body: { since: 0, tasks } });
// Catena: ogni task è figlio del precedente.
const chain = (n) => { let prev = null; return Array.from({ length: n }, (_, i) => { const id = uid(); const t = { id, title: 'c' + i, parent_id: prev, updated_at: at() }; prev = id; return t; }); };

test('sync: B sotto A, poi A sotto B è rifiutato e il client riceve la riga giusta', async () => {
  const a = uid(), b = uid();
  await sync([{ id: a, title: 'A', updated_at: at() }, { id: b, title: 'B', parent_id: a, updated_at: at() }]);
  assert.equal(parentOf(b), a);
  const r0 = await api('/api/sync?since=0');
  const r = await api('/api/sync', { body: { since: r0.json.rev, tasks: [{ id: a, title: 'A', parent_id: b, updated_at: at() }] } });
  assert.equal(parentOf(a), null);
  assert.equal(r.json.tasks.find((t) => t.id === a)?.parent_id, null);   // torna indietro col padre vero
});

test('sync: giro su tre livelli (A→B→C→A) e con _base (unione campo per campo)', async () => {
  const a = uid(), b = uid(), x = uid();
  await sync([{ id: a, title: 'A', updated_at: at() }, { id: b, title: 'B', parent_id: a, updated_at: at() }, { id: x, title: 'C', parent_id: b, updated_at: at() }]);
  const r = await sync([{ id: a, title: 'A', parent_id: x, updated_at: at(), _base: { title: 'A', parent_id: null } }]);
  assert.equal(parentOf(a), null);
  assert.equal(r.json.tasks.find((t) => t.id === a)?.parent_id, null);
  await sync([{ id: a, title: 'A', parent_id: x, updated_at: at() }]);
  assert.equal(parentOf(a), null);
  // Uno spostamento lecito passa ancora.
  const d = uid();
  await sync([{ id: d, title: 'D', updated_at: at() }, { id: a, title: 'A', parent_id: d, updated_at: at() }]);
  assert.equal(parentOf(a), d);
});

test('import (task nuovi nello stesso invio) che si puntano a vicenda: perde il padre l\'ultimo che chiude il giro', async () => {
  // L'import da Todoist (API o CSV) converte nella pagina e salva con /api/sync.
  const a = uid(), b = uid(), x = uid();
  const r = await sync([
    { id: a, title: 'Import A', parent_id: b, updated_at: at() },
    { id: b, title: 'Import B', parent_id: x, updated_at: at() },
    { id: x, title: 'Import C', parent_id: a, updated_at: at() },
  ]);
  assert.equal(r.status, 200);
  assert.equal(parentOf(a), b);
  assert.equal(parentOf(b), x);
  assert.equal(parentOf(x), null);
});

test('il controllo guarda anche i task cancellati (potrebbero tornare)', async () => {
  const a = uid(), b = uid();
  await sync([{ id: a, title: 'A', updated_at: at() }, { id: b, title: 'B', parent_id: a, deleted: 1, updated_at: at() }]);
  await sync([{ id: a, title: 'A', parent_id: b, updated_at: at() }]);
  assert.equal(parentOf(a), null);
});

test('API v1: PATCH con un padre che fa un giro risponde 400 e non cambia nulla', async () => {
  const k = await api('/api/keys', { body: { name: 'Script', scope: 'write' } });
  const tok = k.json.token;
  const call = async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text(); const json = text ? JSON.parse(text) : null;
    return { status: res.status, json };
  };
  const a = (await call('/api/v1/tasks', { body: { title: 'Padre' } })).json.task.id;
  const b = (await call('/api/v1/tasks', { body: { title: 'Figlio', parent_id: a } })).json.task.id;
  assert.equal(parentOf(b), a);
  let r = await call(`/api/v1/tasks/${a}`, { method: 'PATCH', body: { parent_id: b } });
  assert.equal(r.status, 400);
  assert.equal(parentOf(a), null);
  r = await call(`/api/v1/tasks/${a}`, { method: 'PATCH', body: { parent_id: a } });
  assert.equal(r.status, 400);
  assert.equal(parentOf(a), null);
  // Altri campi nella stessa PATCH senza padre: passano.
  r = await call(`/api/v1/tasks/${a}`, { method: 'PATCH', body: { title: 'Padre rinominato', parent_id: null } });
  assert.equal(r.status, 200);
  assert.equal(r.json.task.title, 'Padre rinominato');
});

test('via interna (patchTask): il giro non passa, il resto sì', async () => {
  const a = uid(), b = uid();
  await sync([{ id: a, title: 'A', updated_at: at() }, { id: b, title: 'B', parent_id: a, updated_at: at() }]);
  const t = db.patchTask(userId, a, { parent_id: b, title: 'A nuovo' });
  assert.equal(t.parent_id, null);
  assert.equal(t.title, 'A nuovo');
  assert.equal(db.taskCycle(a, b), true);
  assert.equal(db.taskCycle(b, a), false);
});

test('stesso invio: un task esistente che cambia padre a metà invio', async () => {
  // Figli prima dei padri (padre ancora assente), poi il giro chiuso dall'ultimo.
  const a = uid(), b = uid(), x = uid(), d = uid(), e = uid();
  await sync([
    { id: a, title: 'A', parent_id: b, updated_at: at() },
    { id: b, title: 'B', parent_id: x, updated_at: at() },
    { id: x, title: 'C', parent_id: a, updated_at: at() },
  ]);
  assert.equal(parentOf(x), null);
  // Un task esistente cambia padre a metà invio: D→E, poi la cima di A (C) sotto E, poi E sotto A è un giro.
  await sync([
    { id: d, title: 'D', updated_at: at() },
    { id: e, title: 'E', parent_id: d, updated_at: at() },
    { id: x, title: 'C', parent_id: e, updated_at: at() },
    { id: d, title: 'D', parent_id: a, updated_at: at() },
  ]);
  assert.equal(parentOf(x), e);
  assert.equal(parentOf(d), null);
});

test('migliaia di task in catena nello stesso sync: tempo lineare, non quadratico', async () => {
  const flat = (n) => Array.from({ length: n }, (_, i) => ({ id: uid(), title: 'f' + i, updated_at: at() }));
  const time = (tasks) => { const t0 = Date.now(); db.applyChanges(userId, { tasks }); return Date.now() - t0; };
  const f = time(flat(4000)), c4 = chain(4000);
  const ch = time(c4);
  // Nessun padre perso: fino a L4 la catena resta, oltre si appiattisce sotto L3 (A2, #68).
  for (let i = 1; i < c4.length; i++) assert.equal(parentOf(c4[i].id), c4[Math.min(i - 1, 3)].id);
  // Con la salita riga per riga: ~20 volte i task piatti. Margine largo per macchine lente.
  assert.ok(ch < 4 * f + 1000, `catena ${ch} ms, piatti ${f} ms`);
});

test('spostamenti in massa dentro un albero lungo: veloce, nessuno fuori dal ramo, nessun giro', async () => {
  const X = chain(2500), Y = chain(2500);
  db.applyChanges(userId, { tasks: [...X, ...Y] });
  const end = X[X.length - 1].id;
  const t0 = Date.now();
  db.applyChanges(userId, { tasks: [...Y.map((t) => ({ ...t, parent_id: end, updated_at: at() })), { ...X[0], parent_id: Y[2499].id, updated_at: at() }] });
  const ms = Date.now() - t0;
  assert.ok(ms < 15000, `${ms} ms`);   // con la salita riga per riga: decine di secondi
  // Tutti spostati nel ramo di end (a L4): appiattiti sotto il suo padre L3.
  assert.equal(parentOf(end), X[3].id);
  for (let i = 0; i < Y.length; i++) assert.equal(parentOf(Y[i].id), X[3].id);
  // La radice di X non finisce sotto un suo discendente.
  assert.equal(parentOf(X[0].id), null);
  // Il lavoro sopra blocca il processo per secondi: prima di richiamare il server
  // si lascia chiudere la connessione rimasta ferma, sennò fetch la riusa (ECONNRESET).
  await new Promise((r) => setTimeout(r, 50));
  const n = uid();
  await sync([{ id: n, title: 'nuovo', parent_id: X[2].id, updated_at: at() }]);
  assert.equal(parentOf(n), X[2].id);
});

test('stesso invio: figli prima dei padri, il giro si chiude con l\'ultimo arrivato', async () => {
  const x = uid(), y = uid(), q = uid(), w = uid();
  await sync([{ id: y, title: 'Y', parent_id: x, updated_at: at() }]);   // x non esiste ancora
  await sync([
    { id: q, title: 'Q', parent_id: y, updated_at: at() },   // ricorda: la cima di y è x
    { id: x, title: 'X', parent_id: w, updated_at: at() },   // x arriva e sale sotto w
    { id: w, title: 'W', parent_id: y, updated_at: at() },   // y→x→w→y: giro
  ]);
  assert.equal(parentOf(x), w);
  assert.equal(parentOf(w), null);
});

test('stesso invio: conta lo stato finale, non l\'ordine delle righe', async () => {
  // A è sotto X; il client sposta A alla radice e poi mette X sotto A, ma manda prima X.
  const x = uid(), a = uid();
  await sync([{ id: x, title: 'X', updated_at: at() }, { id: a, title: 'A', parent_id: x, updated_at: at() }]);
  const r = await sync([{ id: x, title: 'X', parent_id: a, updated_at: at() }, { id: a, title: 'A', parent_id: null, updated_at: at() }]);
  assert.equal(parentOf(x), a);
  assert.equal(parentOf(a), null);
  assert.ok(!r.json.conflicts?.some((c) => c.field === 'parent_id'));
});

test('il task che perde il padre arriva al client come conflitto', async () => {
  const a = uid(), b = uid();
  await sync([{ id: a, title: 'A', updated_at: at() }, { id: b, title: 'B', parent_id: a, updated_at: at() }]);
  const r = await sync([{ id: a, title: 'A', parent_id: b, updated_at: at() }]);
  const c = r.json.conflicts.find((x) => x.id === a && x.field === 'parent_id');
  assert.deepEqual([c.mine, c.theirs, c.kept], [b, null, 'theirs']);
});

test('ripristinare il padre di prima ricreerebbe un giro: il task resta senza padre', async () => {
  const p = uid(), x = uid(), y = uid();
  await sync([{ id: p, title: 'P', updated_at: at() }, { id: x, title: 'X', parent_id: p, updated_at: at() }, { id: y, title: 'Y', updated_at: at() }]);
  // P sotto X e Y sotto X restano; X sotto Y chiude il giro, e tornare sotto P ne farebbe un altro.
  await sync([{ id: p, title: 'P', parent_id: x, updated_at: at() }, { id: y, title: 'Y', parent_id: x, updated_at: at() }, { id: x, title: 'X', parent_id: y, updated_at: at() }]);
  assert.equal(parentOf(p), x);
  assert.equal(parentOf(y), x);
  assert.equal(parentOf(x), null);
});

test('stesso id due volte nello stesso invio: si torna al padre di prima dell\'invio', async () => {
  const a = uid(), b = uid(), c = uid(), d = uid();
  await sync([{ id: c, title: 'C', updated_at: at() }, { id: d, title: 'D', updated_at: at() }, { id: a, title: 'A', parent_id: c, updated_at: at() }, { id: b, title: 'B', parent_id: a, updated_at: at() }]);
  await sync([{ id: a, title: 'A', parent_id: d, updated_at: at() }, { id: a, title: 'A', parent_id: b, updated_at: at() }]);
  assert.equal(parentOf(a), c);
  assert.equal(parentOf(b), a);
});

test('giro nato da un\'unione campo per campo: il conflitto dice che resta il valore del server', async () => {
  const a = uid(), b = uid(), x = uid();
  await sync([{ id: a, title: 'A', updated_at: at() }, { id: b, title: 'B', parent_id: a, updated_at: at() }, { id: x, title: 'X', updated_at: at() }]);
  await sync([{ id: a, title: 'A', parent_id: x, updated_at: at(), _base: { title: 'A', parent_id: null } }]);   // un dispositivo: A sotto X
  const later = at() + 1000;
  const r = await sync([{ id: a, title: 'A', parent_id: b, updated_at: later, _base: { title: 'A', parent_id: null } }]);   // l'altro, più recente: A sotto B (suo figlio)
  assert.equal(parentOf(a), x);
  const c = r.json.conflicts.find((k) => k.id === a && k.field === 'parent_id');
  assert.deepEqual([c.mine, c.theirs, c.kept], [b, x, 'theirs']);
});
