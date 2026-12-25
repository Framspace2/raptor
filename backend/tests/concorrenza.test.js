// Più utenti insieme: tante operazioni a caso e in parallelo (task creati,
// modificati, spostati, eliminati; progetti condivisi e tolti, team che
// cambiano, sottoprogetti, cestino), poi le verifiche:
// - quello che ogni utente ha ricevuto coi sync incrementali è uguale a un
//   sync completo (niente righe perse, in più o vecchie);
// - nessuno tiene righe che non può più vedere;
// - lo stesso task è identico per tutti.
// Più il limite agli accessi falliti, che non deve bloccare i colleghi.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-conc-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.FULL_SYNC_MAX = '1';

const { app, fullSyncWaiting } = require('../server');
const db = require('../db');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
// Generatore ripetibile: con lo stesso seme, le stesse operazioni.
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; }; }
const id = () => crypto.randomUUID();
const KINDS = ['tasks', 'projects', 'events'];

// Un client come l'app: tiene le righe, manda le modifiche con la versione di partenza.
function makeUser(name, c) {
  const u = { name, c, since: 0, rows: { tasks: new Map(), projects: new Map(), events: new Map() } };
  u.take = (j) => {
    assert.ok(j && typeof j.rev === 'number', `${name}: risposta di sync senza rev`);
    u.since = Math.max(u.since, j.rev);
    for (const k of KINDS) for (const r of j[k] || []) { if (r.deleted) u.rows[k].delete(r.id); else u.rows[k].set(r.id, r); }
  };
  u.sync = async (changes = {}) => { const r = await c('/api/sync', { body: { since: u.since, ...changes } }); assert.equal(r.status, 200, JSON.stringify(r.json)); u.take(r.json); return r.json; };
  return u;
}

test('accessi falliti: chi sbaglia la password non blocca i colleghi dello stesso ufficio', async () => {
  const admin = client();
  assert.equal((await admin('/api/setup', { body: { username: 'capo', password: 'password-lunga' } })).status, 200);
  for (const n of ['rossi', 'verdi']) assert.equal((await admin('/api/admin/users', { body: { username: n, password: 'password-lunga' } })).status, 200);
  const c = client();
  let last;
  for (let i = 0; i < 12; i++) last = await c('/api/login', { body: { username: 'rossi', password: 'sbagliata!' } });
  assert.equal(last.status, 429, 'dopo 10 errori lo stesso nome è fermato');
  assert.equal((await client()('/api/login', { body: { username: 'rossi', password: 'password-lunga' } })).status, 429, 'anche con la password giusta, per 15 minuti');
  // Stesso indirizzo (127.0.0.1), altro utente: entra.
  assert.equal((await client()('/api/login', { body: { username: 'verdi', password: 'password-lunga' } })).status, 200);
  assert.equal((await client()('/api/login', { body: { username: 'capo', password: 'password-lunga' } })).status, 200);
});

test('molti utenti in parallelo: sync incrementale uguale al completo, permessi rispettati', async () => {
  const N = 8;
  const admin = client();
  await admin('/api/login', { body: { username: 'capo', password: 'password-lunga' } });
  const users = [];
  for (let i = 0; i < N; i++) {
    const name = `p${i}`;
    assert.equal((await admin('/api/admin/users', { body: { username: name, password: 'password-lunga' } })).status, 200);
    const c = client();
    assert.equal((await c('/api/login', { body: { username: name, password: 'password-lunga' } })).status, 200);
    users.push(makeUser(name, c));
  }
  const ids = Object.fromEntries((await admin('/api/admin/users')).json.users.map((u) => [u.username, u.id]));
  // Un team creato da p0 con metà degli utenti.
  const team = (await users[0].c('/api/teams', { body: { name: 'Officina' } })).json.team;
  for (const u of users.slice(1, N / 2)) await users[0].c(`/api/teams/${team.id}/members`, { body: { username: u.name } });
  // Ognuno ha un progetto con qualche task.
  const now = Date.now();
  await Promise.all(users.map((u) => {
    const pid = id();
    return u.sync({ projects: [{ id: pid, name: `Progetto ${u.name}`, updated_at: now }],
      tasks: Array.from({ length: 5 }, (_, k) => ({ id: id(), project_id: pid, title: `${u.name} ${k}`, created_at: now, updated_at: now })) });
  }));

  const rand = rng(Number(process.env.SEED || 20261211));
  const any = (a) => a[Math.floor(rand() * a.length)];
  const role = () => any(['read', 'write', 'write', 'admin']);
  async function op(u) {
    await u.sync();
    const tasks = [...u.rows.tasks.values()], projects = [...u.rows.projects.values()];
    const mine = projects.filter((p) => !p.owner);
    const writable = projects.filter((p) => p.role !== 'read');
    const r = rand(), t = Date.now();
    if (r < 0.22) {
      const p = writable.length && rand() < 0.8 ? any(writable).id : null;
      return u.sync({ tasks: [{ id: id(), project_id: p, title: `nuovo ${u.name}`, created_at: t, updated_at: t }] });
    }
    if (r < 0.45 && tasks.length) {
      const x = any(tasks);
      const f = any(['title', 'notes', 'status', 'priority', 'due_date']);
      const v = { title: `${x.title.split(' ·')[0]} · ${u.name}`, notes: `nota ${u.name} ${t}`, status: x.status === 'done' ? 'todo' : 'done', priority: Math.floor(rand() * 4), due_date: '2027-0' + (1 + Math.floor(rand() * 9)) + '-15' }[f];
      return u.sync({ tasks: [{ ...x, _base: x, [f]: v, updated_at: t }] });
    }
    if (r < 0.52 && tasks.length) { const x = any(tasks); return u.sync({ tasks: [{ ...x, _base: x, deleted: 1, updated_at: t }] }); }
    if (r < 0.60 && tasks.length && writable.length) { const x = any(tasks); return u.sync({ tasks: [{ ...x, _base: x, project_id: any(writable).id, updated_at: t }] }); }
    if (r < 0.70 && mine.length) {
      const other = any(users.filter((o) => o !== u));
      return u.c(`/api/projects/${any(mine).id}/members`, { body: { username: other.name, role: role() } });
    }
    if (r < 0.77 && mine.length) {
      const p = any(mine);
      const info = (await u.c(`/api/projects/${p.id}/members`)).json;
      if (info?.members?.length) return u.c(`/api/projects/${p.id}/members/${any(info.members).id}`, { method: 'DELETE' });
      return null;
    }
    if (r < 0.81 && mine.length) return u.c(`/api/projects/${any(mine).id}/teams`, { body: { teamId: team.id, role: role() } });
    if (r < 0.85 && u === users[0]) {
      const o = any(users.slice(1));
      if (rand() < 0.5) return u.c(`/api/teams/${team.id}/members`, { body: { username: o.name } });
      return u.c(`/api/teams/${team.id}/members/${ids[o.name]}`, { method: 'DELETE' });
    }
    if (r < 0.90 && writable.length) {
      // Sottoprogetto dentro un progetto dove si scrive.
      return u.sync({ projects: [{ id: id(), parent_id: any(writable).id, name: `sotto ${u.name}`, updated_at: t }] });
    }
    if (r < 0.94 && mine.length) {
      const p = any(mine);
      const k = any(['archived_at', 'trashed_at', 'deleted', 'restore']);
      const next = k === 'restore' ? { archived_at: null, trashed_at: null } : k === 'deleted' ? { deleted: 1 } : { [k]: t };
      return u.sync({ projects: [{ ...p, _base: p, ...next, updated_at: t }] });
    }
    if (r < 0.97) {
      const p = writable.length && rand() < 0.7 ? any(writable).id : null;
      return u.sync({ events: [{ id: id(), project_id: p, title: `evento ${u.name}`, start_date: '2027-01-10', created_at: t, updated_at: t }] });
    }
    // Rimette dentro chi era stato tolto, per avere sempre condivisioni vive.
    if (mine.length) return u.c(`/api/projects/${any(mine).id}/members`, { body: { username: any(users).name, role: 'write' } });
    return null;
  }

  for (let round = 0; round < Number(process.env.ROUNDS || 40); round++) await Promise.all(users.map((u) => op(u)));
  await Promise.all(users.map((u) => u.sync()));
  await Promise.all(users.map((u) => u.sync()));

  let shared = 0;
  const copies = new Map();
  for (const u of users) {
    const full = (await u.c('/api/sync', { body: { since: 0 } })).json;
    for (const k of KINDS) {
      const truth = new Map(full[k].filter((r) => !r.deleted).map((r) => [r.id, r]));
      const missing = [...truth.keys()].filter((x) => !u.rows[k].has(x));
      const extra = [...u.rows[k].keys()].filter((x) => !truth.has(x));
      const stale = [...truth.values()].filter((r) => u.rows[k].has(r.id) && JSON.stringify(u.rows[k].get(r.id)) !== JSON.stringify(r)).map((r) => r.id);
      // In caso di errore: quali campi sono diversi, per capire da dove arriva.
      for (const x of stale.slice(0, 3)) { const a = u.rows[k].get(x), b = truth.get(x); console.error(u.name, k, x, Object.keys({ ...a, ...b }).filter((f) => JSON.stringify(a[f]) !== JSON.stringify(b[f])).map((f) => `${f}: ${JSON.stringify(a[f])} / ${JSON.stringify(b[f])}`).join('; ')); }
      assert.deepEqual({ missing, extra, stale }, { missing: [], extra: [], stale: [] }, `${u.name} ${k}: incrementale diverso dal completo`);
      for (const r of truth.values()) {
        // Ogni riga ricevuta è davvero visibile per i permessi del server.
        const own = db.raw.prepare(`SELECT user_id FROM ${k} WHERE id = ?`).get(r.id).user_id === ids[u.name];
        if (k === 'projects') assert.ok(db.canAccessProject(ids[u.name], r.id), `${u.name} riceve il progetto ${r.id} senza vederlo`);
        else assert.ok(own || db.canAccessProject(ids[u.name], r.project_id), `${u.name} riceve ${k} ${r.id} senza vederlo`);
        if (k === 'tasks') {
          if (!own) shared++;
          const h = JSON.stringify([r.title, r.status, r.notes, r.updated_at, r.project_id, r.assignees]);
          if (copies.has(r.id)) assert.equal(copies.get(r.id), h, `task ${r.id} diverso tra gli utenti`);
          copies.set(r.id, h);
        }
      }
    }
  }
  assert.ok(shared > 0, 'il test deve aver prodotto task condivisi');
});

test('progetto eliminato mentre un altro ci lavora: niente righe appese', async () => {
  const admin = client();
  await admin('/api/login', { body: { username: 'capo', password: 'password-lunga' } });
  const mk = async (name) => {
    await admin('/api/admin/users', { body: { username: name, password: 'password-lunga' } });
    const c = client();
    await c('/api/login', { body: { username: name, password: 'password-lunga' } });
    return makeUser(name, c);
  };
  const [a, b, c] = [await mk('elim-a'), await mk('elim-b'), await mk('elim-c')];
  const t = Date.now();
  const P = id(), C = id(), tA = id();
  await a.sync({ projects: [{ id: P, name: 'Commessa', updated_at: t }, { id: C, parent_id: P, name: 'Fase 1', updated_at: t }],
    tasks: [{ id: tA, project_id: C, title: 'di A', created_at: t, updated_at: t }] });
  await a.c(`/api/projects/${P}/members`, { body: { username: 'elim-b', role: 'write' } });
  await a.c(`/api/projects/${P}/members`, { body: { username: 'elim-c', role: 'write' } });
  await Promise.all([a.sync(), b.sync(), c.sync()]);
  assert.ok(b.rows.projects.has(C) && c.rows.tasks.has(tA));
  // B aggiunge un sottoprogetto e un task; A non li ha ancora ricevuti ed elimina tutto.
  const C2 = id(), tB = id();
  await b.sync({ projects: [{ id: C2, parent_id: P, name: 'Fase 2 di B', updated_at: t + 1 }], tasks: [{ id: tB, project_id: P, title: 'di B', created_at: t, updated_at: t + 1 }] });
  const del = (r) => ({ ...r, _base: r, deleted: 1, updated_at: Date.now() });
  await a.c('/api/sync', { body: { since: a.since, tasks: [del(a.rows.tasks.get(tA))], projects: [del(a.rows.projects.get(C)), del(a.rows.projects.get(P))] } });
  await Promise.all([a.sync(), b.sync(), c.sync()]);
  for (const u of [b, c]) {
    assert.ok(!u.rows.projects.has(P) && !u.rows.projects.has(C), `${u.name}: progetto e sottoprogetto eliminati spariscono`);
    assert.ok(!u.rows.tasks.has(tA), `${u.name}: task eliminato sparisce`);
  }
  // Il task di B stava nel progetto di A e va via con lui (ADR 0003), anche se A non
  // l'aveva ancora ricevuto. Il sottoprogetto di B è di B: sale in cima, solo suo.
  for (const u of [a, b, c]) assert.ok(!u.rows.tasks.has(tB), `${u.name}: il task di B sparisce`);
  assert.deepEqual([a, b, c].map((u) => u.rows.projects.has(C2)), [false, true, false]);
  assert.equal(b.rows.projects.get(C2).parent_id, null);
  for (const u of [a, b, c]) {
    const full = (await u.c('/api/sync', { body: { since: 0 } })).json;
    for (const k of KINDS) assert.deepEqual(full[k].filter((r) => !r.deleted).map((r) => r.id).sort(), [...u.rows[k].keys()].sort(), `${u.name} ${k}`);
  }
});

test('cestino svuotato dopo 30 giorni: spariscono anche dai dispositivi di chi era nel progetto', async () => {
  const mk = async (name) => { const c = client(); await c('/api/login', { body: { username: name, password: 'password-lunga' } }); return makeUser(name, c); };
  const [a, b] = [await mk('elim-a'), await mk('elim-b')];
  const t = Date.now();
  const P = id(), C = id(), tC = id(), tB = id();
  await a.sync({ projects: [{ id: P, name: 'Vecchia', updated_at: t }, { id: C, parent_id: P, name: 'Vecchia fase', updated_at: t }],
    tasks: [{ id: tC, project_id: C, title: 'nel figlio', created_at: t, updated_at: t }] });
  await a.c(`/api/projects/${P}/members`, { body: { username: 'elim-b', role: 'write' } });
  await b.sync();
  await b.sync({ tasks: [{ id: tB, project_id: C, title: 'di B nel figlio', created_at: t, updated_at: t }] });
  await a.sync();
  const now = Date.now();
  await a.sync({ projects: [P, C].map((x) => ({ ...a.rows.projects.get(x), _base: a.rows.projects.get(x), trashed_at: now, updated_at: now })) });
  await b.sync();
  assert.ok(db.purgeTrash(now + 31 * 86400000) >= 4);
  await Promise.all([a.sync(), b.sync()]);
  for (const u of [a, b]) {
    assert.ok(![P, C].some((x) => u.rows.projects.has(x)), `${u.name}: progetti eliminati`);
    assert.ok(![tC, tB].some((x) => u.rows.tasks.has(x)), `${u.name}: task eliminati`);
  }
});

test('avvio: ripara sottoprogetti e task rimasti in progetti eliminati prima della correzione', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'elim-b', password: 'password-lunga' } });
  const b = makeUser('elim-b', c);
  const t = Date.now();
  const P = id(), C = id(), x = id();
  await b.sync({ projects: [{ id: P, name: 'Rotto', updated_at: t }, { id: C, parent_id: P, name: 'Figlio', updated_at: t }], tasks: [{ id: x, project_id: P, title: 'appeso', created_at: t, updated_at: t }] });
  // Come facevano le versioni precedenti: solo la riga del progetto.
  db.raw.prepare('UPDATE projects SET deleted = 1, rev = ? WHERE id = ?').run(Date.now() + 5, P);
  assert.equal(db.repairOrphans(), 1);
  assert.equal(db.repairOrphans(), 0, 'la seconda volta non c\'è nulla da fare');
  await b.sync();
  assert.equal(b.rows.projects.get(C).parent_id, null);
  assert.equal(b.rows.projects.get(b.rows.tasks.get(x).project_id)?.inbox_project, 1, 'il task va in In arrivo');
});

test('sync completi in fila: tutti rispondono, chi chiude mentre aspetta non blocca la fila', async () => {
  const cs = [];
  for (const n of ['p0', 'p1', 'p2', 'p3', 'p4', 'p5']) { const c = client(); await c('/api/login', { body: { username: n, password: 'password-lunga' } }); cs.push(c); }
  // Alcuni chiudono subito (rete persa mentre aspettano), gli altri aspettano la risposta.
  const lr = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'p6', password: 'password-lunga' }) });
  const cookie = lr.headers.get('set-cookie').split(';')[0];
  const aborted = [];
  for (let i = 0; i < 4; i++) {
    const ctrl = new AbortController();
    aborted.push(fetch(base + '/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie }, body: '{"since":0}', signal: ctrl.signal }).catch(() => null));
    setTimeout(() => ctrl.abort(), 1);
  }
  const rs = await Promise.all([...cs.map((c) => c('/api/sync', { body: { since: 0 } })), ...cs.map((c) => c('/api/sync?since=0'))]);
  await Promise.all(aborted);
  assert.ok(rs.every((r) => r.status === 200 && Array.isArray(r.json.tasks)), 'tutti i sync completi rispondono');
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(fullSyncWaiting(), { running: 0, waiting: 0 }, 'nessun posto occupato alla fine');
  // E i sync normali non aspettano la fila.
  assert.equal((await cs[0]('/api/sync', { body: { since: Date.now() } })).status, 200);
});

test('una riga con _base null non entra in un id di un altro; senza _base come prima', async () => {
  const [anna, bea] = ['id-anna', 'id-bea'].map((n) => db.createUser({ username: n, password: 'password-lunga' }).id);
  const at = Date.now(), row = (x) => ({ id: id(), title: 'Riga', name: 'Riga', start_date: '2026-12-22', created_at: at, updated_at: at, ...x });
  const get = (k, x) => db.raw.prepare(`SELECT * FROM ${k} WHERE id = ?`).get(x);
  const shared = row({}), hers = { tasks: row({ project_id: shared.id }), events: row({ project_id: shared.id }), projects: shared, gone: row({ project_id: shared.id, deleted: 1 }), alarms: row({ time: '07:00' }) };
  db.applyChanges(anna, { projects: [shared] });
  db.applyChanges(anna, { tasks: [hers.tasks, hers.gone], events: [hers.events], alarms: [hers.alarms] });
  db.shareProject(anna, shared.id, bea, 'write');
  // Un'app che non manda _base modifica come prima quello che è condiviso.
  const taken = [];
  assert.equal(db.applyChanges(bea, { tasks: [{ ...hers.tasks, title: 'Modificata da Bea', updated_at: at + 1000 }] }, [], [], null, null, taken), 1);
  assert.deepEqual([get('tasks', hers.tasks.id).title, get('tasks', hers.tasks.id).user_id, taken], ['Modificata da Bea', anna, []]);
  // Un id libero, o già mio, passa anche con _base null.
  const mine = row({ _base: null });
  assert.equal(db.applyChanges(bea, { tasks: [mine] }, [], [], null, null, taken), 1);
  assert.equal(db.applyChanges(bea, { tasks: [{ ...mine, title: 'Ancora mia', updated_at: at + 1 }] }, [], [], null, null, taken), 1);
  assert.deepEqual(taken, []);
  // Nuova per chi la manda, ma l'id è di un altro: non si scrive nulla di tutta la richiesta.
  for (const restore of [false, true]) for (const [name, old] of Object.entries(hers)) {
    const kind = name === 'gone' ? 'tasks' : name, before = get(kind, old.id), found = [];
    const p = row({ _base: null }), inside = row({ project_id: p.id, _base: null }), changes = { projects: [p], tasks: [inside], events: [], alarms: [] };
    changes[kind].push(row({ ...old, deleted: 0, title: 'Nuova', name: 'Nuova', updated_at: at + 5000, _base: null }));
    db.applyChanges(bea, changes, [], [], null, restore ? [] : null, found);
    assert.deepEqual(get(kind, old.id), before, `${name}: la riga dell'altro resta com'era`);
    assert.deepEqual([get('projects', p.id), get('tasks', inside.id)], [undefined, undefined], `${name}: nient'altro è scritto`);
    assert.deepEqual(found, [{ kind, id: old.id }], name);
  }
  // Lo stesso dal sync: solo gli id occupati, con quello da usare.
  const c = client();
  await c('/api/login', { body: { username: 'id-bea', password: 'password-lunga' } });
  const other = row({ _base: null }), { json } = await c('/api/sync', { body: { since: 0, tasks: [other, { ...hers.tasks, title: 'Nuova', updated_at: at + 5000, _base: null }] } });
  assert.deepEqual(Object.keys(json), ['taken']);
  assert.deepEqual(json.taken.map((x) => [x.kind, x.id, typeof x.to]), [['tasks', hers.tasks.id, 'string']]);
  assert.deepEqual([get('tasks', json.taken[0].to), get('tasks', other.id)], [undefined, undefined]);
});
