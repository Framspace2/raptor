// Chi entra e chi esce da un progetto condiviso (#245, #208): assegnati, regole «assegna a»,
// avvisi, calendari, e i dispositivi di tutti, anche senza rete e con le app già installate.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-condivisione-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '100000';

const { app } = require('../server');
const db = require('../db');

let server, base, n = 0;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const now = Date.now();
const persona = (nome) => { const username = `${nome}-${++n}`; return db.createUser({ username, password: 'password-lunga' }).id; };
const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const manda = (u, x) => db.applyChanges(u, { tasks: [], projects: [], events: [], alarms: [], ...x });
const nuovo = (k, u, x) => { const id = `co-${k}-${++n}`; manda(u, { [k]: [{ id, name: id, title: id, updated_at: now, ...x }] }); return id; };
const progetto = (u, x) => nuovo('projects', u, x);
const task = (u, pid, x) => nuovo('tasks', u, { project_id: pid, ...x });
const assegnati = (id) => JSON.parse(riga('tasks', id).assignees || '[]');
const regola = (id) => JSON.parse(riga('sections', id).config).rules.assign;
const sezione = (u, pid, to, add = true) => nuovo('sections', u, { project_id: pid, position: 1, config: { rules: { assign: { to, add }, priority: 1 } } });
const team = (capo, ...altri) => { const t = db.createTeam(capo, { name: `Team ${++n}` }).id; for (const u of altri) db.addTeamMember(t, u); return t; };
// La richiesta di un dispositivo collegato.
function rete(u) {
  const token = db.createDevice(u, 'prova');
  return async (p, { method, body } = {}) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { Authorization: 'Bearer ' + token, ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
}
// Lo store vero, di adesso o di un'app già installata. giu: senza rete.
function device(u, file = '../public/js/store.js') {
  const mem = new Map([['raptor.server', JSON.stringify({ url: base, token: db.createDevice(u, 'prova') })]]), net = { giu: false };
  const [RaptorModel, RaptorPlan, RaptorActivity] = ['model', 'plan', 'activity'].map((x) => require(`../public/js/${x}.js`));
  const window = { RaptorModel, RaptorPlan, RaptorActivity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, file), 'utf8'), { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, AbortController, crypto, fetch: (...a) => { if (net.giu) throw new TypeError('Rete assente'); return fetch(...a); } });
  const S = window.RaptorStore;
  S.tutto = async () => { for (let i = 0; i < 6; i++) await S.sync(); assert.equal(S.status().error, null); };
  return Object.assign(S, { net });
}

// ── Uscire: assegnati e regole ───────────────────────────────
// [come entra, come esce]: ogni strada senza altri accessi.
const USCITE = {
  'tolta dal progetto': (a, b, p) => { db.shareProject(a, p, b); return () => db.unshareProject(p, b); },
  'uscita dal team': (a, b, p) => { const t = team(a, b); db.shareProjectTeam(a, p, t); return () => db.removeTeamMember(t, b); },
  'team eliminato': (a, b, p) => { const t = team(a, b); db.shareProjectTeam(a, p, t); return () => db.deleteTeam(t); },
  'team tolto dal progetto': (a, b, p) => { const t = team(a, b); db.shareProjectTeam(a, p, t); return () => db.unshareProjectTeam(p, t); },
  'tolta dal progetto padre': (a, b, p) => { const m = progetto(a); manda(a, { projects: [{ ...riga('projects', p), parent_id: m, updated_at: now + 1 }] }); db.shareProject(a, m, b); return () => db.unshareProject(m, b); },
  'il progetto esce dal padre': (a, b, p) => { const m = progetto(a); manda(a, { projects: [{ ...riga('projects', p), parent_id: m, updated_at: now + 1 }] }); db.shareProject(a, m, b);
    return () => manda(a, { projects: [{ ...riga('projects', p), parent_id: null, updated_at: now + 2 }] }); },
  'utente eliminato': (a, b, p) => { db.shareProject(a, p, b); return () => db.deleteUser(b); },
};
for (const [come, entra] of Object.entries(USCITE)) {
  test(`${come}: i suoi task restano senza quell'assegnata, e le regole anche`, () => {
    const [ada, bea, carla] = ['ada', 'bea', 'carla'].map(persona), p = progetto(ada), esci = entra(ada, bea, p);
    db.shareProject(ada, p, carla);
    const solo = task(ada, p, { assignees: [bea] }), insieme = task(ada, p, { assignees: [carla, bea] }), suo = task(bea, p, { assignees: [bea] });
    const s1 = sezione(ada, p, [bea]), s2 = sezione(ada, p, [bea, carla]), s3 = sezione(ada, p, [bea], false);
    assert.deepEqual([assegnati(solo), assegnati(insieme), regola(s2).to], [[bea], [carla, bea], [bea, carla]], 'preparazione');
    const rev = db.changesSince(ada).rev;
    esci();
    assert.deepEqual([solo, insieme, suo].map(assegnati), [[], [carla], []]);
    assert.deepEqual([riga('tasks', solo).assigned_by, riga('tasks', insieme).assigned_by, riga('tasks', suo).user_id], [null, ada, ada]);
    // «Assegna a nessuno» resta una regola; «aggiungi nessuno» non lo è. Il resto della sezione non cambia.
    assert.deepEqual([regola(s1), regola(s2), regola(s3), JSON.parse(riga('sections', s1).config).rules.priority], [undefined, { to: [carla], add: true }, { to: [], add: false }, 1]);
    // Arriva a chi resta.
    const s = db.changesSince(carla, rev);
    assert.deepEqual(s.tasks.find((t) => t.id === insieme).assignees, [carla]);
    assert.ok(s.sections.some((x) => x.id === s1));
  });
}

test('con un altro accesso resta dentro con quel permesso, e gli assegnati non cambiano', () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), m = progetto(ada), p = progetto(ada, { parent_id: m }), t = team(ada, bea);
  db.shareProject(ada, p, bea, 'admin'); db.shareProjectTeam(ada, p, t, 'write'); db.shareProject(ada, m, bea, 'read');
  const x = task(ada, p, { assignees: [bea] }), s = sezione(ada, p, [bea]);
  for (const [esci, permesso] of [[() => db.unshareProject(p, bea), 2], [() => db.removeTeamMember(t, bea), 1]]) {
    esci();
    assert.deepEqual([db.projectRight(bea, p), assegnati(x), regola(s).to], [permesso, [bea], [bea]]);
  }
  db.unshareProject(m, bea);
  assert.deepEqual([db.projectRight(bea, p), assegnati(x), regola(s)], [0, [], undefined]);
});

test('chi rientra rivede tutto, anche il sottoprogetto, ma non le vecchie assegnazioni', () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), p = progetto(ada), f = progetto(ada, { parent_id: p });
  db.shareProject(ada, p, bea);
  const x = task(ada, p, { assignees: [bea] }), y = task(ada, f, { assignees: [bea] });
  db.unshareProject(p, bea);
  assert.deepEqual([assegnati(x), assegnati(y)], [[], []]);
  const rev = db.changesSince(ada).rev;
  db.shareProject(ada, p, bea);
  const s = db.changesSince(bea, rev);
  assert.deepEqual([x, y].map((id) => s.tasks.find((t) => t.id === id)?.assignees?.length ?? 0), [0, 0]);
  assert.ok([x, y].every((id) => s.tasks.some((t) => t.id === id && !t.deleted)));
});

test('sola lettura: i task assegnati restano suoi, ma non li completa. Disattivata: resta fra gli assegnati', async () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), p = progetto(ada), B = rete(bea);
  db.shareProject(ada, p, bea);
  const x = task(ada, p, { assignees: [bea] });
  db.shareProject(ada, p, bea, 'read');
  assert.deepEqual(assegnati(x), [bea]);
  const r = await B(`/api/tasks/${x}/done`, { body: {} });
  assert.deepEqual([r.status, r.json.error, riga('tasks', x).status], [403, 'Puoi solo leggere questo task', 'todo']);
  db.raw.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(bea);
  const c = persona('carla');
  db.shareProject(ada, p, c); db.unshareProject(p, c);
  assert.deepEqual([assegnati(x), db.repairAssigned()], [[bea], 0]);
});

test('all’avvio si sistema chi era già uscito, una volta sola', () => {
  const [ada, bea, carla] = ['ada', 'bea', 'carla'].map(persona), p = progetto(ada);
  db.shareProject(ada, p, carla);
  const x = task(ada, p, { assignees: [carla] }), y = task(ada, p, { assignees: [carla] }), s = sezione(ada, p, [carla]);
  // Come li lasciava la versione di prima.
  db.raw.prepare('UPDATE tasks SET assignees = ? WHERE id = ?').run(JSON.stringify([bea, carla]), x);
  const config = JSON.stringify({ limit: 0, pull: '', rules: { assign: { to: [bea], add: true } } });
  db.raw.prepare('UPDATE sections SET config = ? WHERE id = ?').run(config, s);
  const rev = db.changesSince(ada).rev, ora = riga('tasks', x).updated_at;
  assert.equal(db.repairAssigned(), 2);
  assert.deepEqual([assegnati(x), assegnati(y), regola(s), riga('tasks', x).updated_at], [[carla], [carla], undefined, ora]);
  assert.deepEqual(db.changesSince(carla, rev).tasks.map((t) => [t.id, t.assignees]), [[x, [carla]]]);
  assert.equal(db.repairAssigned(), 0);
  // I valori di prima restano.
  const [{ value }] = db.raw.prepare("SELECT value FROM settings WHERE key LIKE 'assegnati-usciti:%'").all();
  assert.deepEqual(JSON.parse(value), [{ project: p, tasks: [{ id: x, assignees: JSON.stringify([bea, carla]), assigned_by: ada }], sections: [{ id: s, config }] }]);
});

// ── Dopo l'uscita ────────────────────────────────────────────
test('chi esce non legge più niente: sync, API, commenti, allegati, avvisi e calendari', async () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), p = progetto(ada), B = rete(bea), K = db.createApiKey(bea, { name: 'x', scope: 'write' });
  db.shareProject(ada, p, bea);
  db.raw.prepare('UPDATE users SET cal_shared = 1 WHERE id = ?').run(bea);
  const x = task(ada, p, { assignees: [bea], due_date: '2027-01-10', due_time: '10:00' }), e = nuovo('events', ada, { project_id: p, start_date: '2027-01-10' });
  manda(bea, { reminders: [{ id: `co-rem-${++n}`, task_id: x, user_id: bea, type: 'notify', offset_min: 0, updated_at: now }] });
  const file = db.addAttachment(ada, x, { name: 'a.txt', mime: 'text/plain', data: Buffer.from('x') }).id;
  db.addComment(bea, x, 'Di Bea');
  const v1 = (via) => fetch(base + '/api/v1' + via, { headers: { Authorization: 'Bearer ' + K } }).then((r) => r.status);
  const vede = async () => ({
    allegato: (await B(`/api/attachments/${file}`)).status, allegati: (await B(`/api/tasks/${x}/attachments`)).json.attachments.length,
    commenti: (await B(`/api/tasks/${x}/comments`)).json.comments.length, api: await v1(`/tasks/${x}`), persone: (await B(`/api/projects/${p}/members`)).status,
    evento: db.calendarRows(bea).events.some((r) => r.id === e), assegnato: db.calendarRows(bea).tasks.some((r) => r.id === x), fuori: db.canSeeEvent(bea, riga('events', e)),
    avvisi: db.dueReminders(new Date(2027, 0, 10, 10, 0).getTime()).filter((r) => r.user_id === bea).length, commentati: db.taskFollowers(x).includes(bea), citata: db.mentioned(x, `ciao @bea-${n}`).includes(bea),
  });
  assert.deepEqual(await vede(), { allegato: 200, allegati: 1, commenti: 1, api: 200, persone: 200, evento: true, assegnato: true, fuori: true, avvisi: 1, commentati: true, citata: false });
  const rev = db.changesSince(ada).rev;
  db.unshareProject(p, bea);
  assert.deepEqual(await vede(), { allegato: 404, allegati: 0, commenti: 0, api: 404, persone: 404, evento: false, assegnato: false, fuori: false, avvisi: 0, commentati: false, citata: false });
  const s = (await B('/api/sync', { body: { since: rev, reminders: [] } })).json;
  for (const [k, id] of [['projects', p], ['tasks', x], ['events', e]]) assert.equal(s[k].find((r) => r.id === id)?.deleted, 1, k);
  // Il commento resta, con il suo nome, a chi è rimasto.
  assert.equal(db.listComments(x)[0].author, db.personOf(bea).name);
});

// #284: conta chi vedeva il progetto prima dell'invio e chi lo vede alla fine, non i passaggi in mezzo.
for (const ordine of [['m', 'f'], ['f', 'm']]) {
  test(`due spostamenti nello stesso invio (${ordine.join(', ')}): l'evento resta di chi l'ha creato, col suo calendario`, () => {
    const [ada, bea] = ['ada', 'bea'].map(persona), casa = progetto(ada), m = progetto(ada, { parent_id: casa }), f = progetto(ada, { parent_id: m });
    db.shareProject(ada, casa, bea);
    const e = nuovo('events', bea, { project_id: f, start_date: '2027-01-10' }), x = task(bea, f), rev = db.changesSince(bea).rev;
    db.raw.prepare("UPDATE events SET calendar = 'google' WHERE id = ?").run(e);
    const sposta = { m: { ...riga('projects', m), parent_id: null, updated_at: now + 10 }, f: { ...riga('projects', f), parent_id: casa, updated_at: now + 10 } };
    manda(ada, { projects: ordine.map((k) => sposta[k]) });
    assert.deepEqual([riga('projects', m).parent_id, riga('projects', f).parent_id], [null, casa]);
    assert.deepEqual([riga('events', e).user_id, riga('events', e).calendar, riga('tasks', x).user_id], [bea, 'google', bea]);
    const s = db.changesSince(bea, rev);
    assert.deepEqual([s.projects.find((p) => p.id === f)?.deleted, s.projects.find((p) => p.id === m)?.deleted], [0, 1]);
    assert.ok(![...s.tasks, ...s.events].some((r) => r.deleted));
  });
  test(`due spostamenti nello stesso invio (${ordine.join(', ')}): il proprietario della madre non si riprende i task di un progetto che vede ancora`, () => {
    const [ada, bea] = ['ada', 'bea'].map(persona), casa = progetto(ada);
    db.shareProject(ada, casa, bea, 'admin');
    const m = progetto(bea, { parent_id: casa }), f = progetto(bea, { parent_id: m }), x = task(ada, f), e = nuovo('events', ada, { project_id: f, start_date: '2027-01-10' });
    const sposta = { m: { ...riga('projects', m), parent_id: null, updated_at: now + 10 }, f: { ...riga('projects', f), parent_id: casa, updated_at: now + 10 } };
    manda(bea, { projects: ordine.map((k) => sposta[k]) });
    assert.deepEqual([riga('projects', m).parent_id, riga('projects', f).parent_id], [null, casa]);
    assert.deepEqual([riga('tasks', x).project_id, riga('events', e).project_id], [f, f]);
  });
}

// ── Dispositivi ──────────────────────────────────────────────
for (const [app, file] of [['di adesso', undefined], ...['0.6.1', '0.3.0', '0.1.0'].map((v) => [v, `fixtures/store-${v}.js`])]) {
  test(`app ${app}: chi resta non vede più l'assegnata uscita, e le modifiche fatte senza rete valgono`, async () => {
    const [ada, bea, carla] = ['ada', 'bea', 'carla'].map(persona), p = progetto(ada);
    db.shareProject(ada, p, bea); db.shareProject(ada, p, carla);
    const x = task(ada, p, { assignees: [bea] }), y = task(ada, p, { assignees: [bea] });
    const A = device(ada, file), C = device(carla, file);
    await A.tutto(); await C.tutto();
    assert.deepEqual([...A.task(x).assignees], [bea]);
    C.net.giu = true;
    C.saveTask({ id: x, title: 'Senza rete' });
    C.saveTask({ id: y, assignees: [bea, carla] });
    db.unshareProject(p, bea);
    C.net.giu = false;
    for (const S of [A, C, A, C]) await S.tutto();
    assert.deepEqual([riga('tasks', x).title, assegnati(x), assegnati(y)], ['Senza rete', [], [carla]]);
    for (const S of [A, C]) {
      assert.deepEqual([S.task(x).title, [...S.task(x).assignees || []], [...S.task(y).assignees]], ['Senza rete', [], [carla]]);
      assert.equal(S.conflicts().length, 0);
    }
  });
}

// #285: gli assegnati si uniscono persona per persona.
test('chi rientra non ritrova l’assegnazione tolta, anche se un altro cambia gli assegnati senza rete', async () => {
  const [ada, bea, carla] = ['ada', 'bea', 'carla'].map(persona), p = progetto(ada);
  db.shareProject(ada, p, bea); db.shareProject(ada, p, carla);
  const x = task(ada, p, { assignees: [bea] }), A = device(ada);
  await A.tutto();
  A.net.giu = true;
  A.saveTask({ id: x, assignees: [bea, carla] });
  db.unshareProject(p, bea); db.shareProject(ada, p, bea);
  A.net.giu = false;
  await A.tutto();
  assert.deepEqual([assegnati(x), [...A.task(x).assignees], A.conflicts().length], [[carla], [carla], 0]);
});
test('due persone cambiano gli assegnati senza rete: valgono tutte le aggiunte e tutte le rimozioni', async () => {
  const [ada, bea, carla, dino] = ['ada', 'bea', 'carla', 'dino'].map(persona), p = progetto(ada);
  for (const u of [bea, carla, dino]) db.shareProject(ada, p, u);
  for (const [prima, diAda, diBea, dopo] of [[[ada], [ada, carla], [ada, dino], [ada, carla, dino]], [[ada, bea], [ada], [ada, bea, carla], [ada, carla]], [[bea], [], [bea, dino], [dino]], [[ada, bea], [bea], [ada], []]]) {
    const x = task(ada, p, { assignees: prima }), A = device(ada), B = device(bea);
    await A.tutto(); await B.tutto();
    A.net.giu = B.net.giu = true;
    A.saveTask({ id: x, assignees: diAda }); B.saveTask({ id: x, assignees: diBea });
    A.net.giu = B.net.giu = false;
    for (const S of [A, B, A, B]) await S.tutto();
    for (const S of [A, B]) assert.deepEqual([[...S.task(x).assignees || []].sort((a, b) => a - b), S.conflicts().length], [dopo, 0]);
    assert.deepEqual(assegnati(x).sort((a, b) => a - b), dopo);
  }
});

test('risposta persa, poi un altro aggiunge una persona: togliere la propria aggiunta vale, e l’altra resta', () => {
  const [ada, bea, carla, dino] = ['ada', 'bea', 'carla', 'dino'].map(persona), p = progetto(ada), conflitti = [];
  for (const u of [bea, carla, dino]) db.shareProject(ada, p, u);
  const x = task(ada, p), base = riga('tasks', x), partita = { ...base, assignees: [carla], updated_at: now + 10 };
  const invia = (u, r) => db.applyChanges(u, { tasks: [r], rules: true }, conflitti);
  invia(ada, { ...partita, _base: base });
  const vista = riga('tasks', x);
  invia(bea, { ...vista, assignees: [carla, dino], updated_at: now + 20, _base: vista });
  invia(ada, { ...base, updated_at: now + 30, _base: base, _sent: [partita] });
  assert.deepEqual([assegnati(x), conflitti], [[dino], []]);
});
test('oltre 20 assegnati in tutto non si perde nessuno in silenzio: resta il conflitto', () => {
  const ada = persona('ada'), p = progetto(ada), gente = Array.from({ length: 25 }, () => persona('u'));
  for (const u of gente) db.shareProject(ada, p, u);
  const x = task(ada, p, { assignees: gente.slice(0, 15) }), base = { ...riga('tasks', x) }, conflitti = [];
  const cambia = (chi, at) => db.applyChanges(ada, { tasks: [{ ...base, assignees: chi, updated_at: now + at, _base: base }], rules: true }, conflitti);
  cambia(gente.slice(0, 20), 10);
  cambia([...gente.slice(0, 15), ...gente.slice(20)], 20);
  assert.deepEqual([assegnati(x), conflitti.map((c) => [c.field, c.kept])], [[...gente.slice(0, 15), ...gente.slice(20)], [['assignees', 'mine']]]);
});

test('due persone senza rete, poi gli stessi dati per tutte e due', async () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), p = progetto(ada);
  db.shareProject(ada, p, bea);
  const x = task(ada, p), y = task(ada, p), A = device(ada), B = device(bea);
  await A.tutto(); await B.tutto();
  A.net.giu = B.net.giu = true;
  A.saveTask({ id: x, title: 'Titolo di Ada' }); B.saveTask({ id: x, notes: 'Note di Bea', assignees: [ada] });
  A.saveTask({ title: 'Nuovo di Ada', project_id: p }); B.saveTask({ title: 'Nuovo di Bea', project_id: p, parent_id: x });
  B.deleteTask(y); A.saveEvent({ title: 'Riunione', project_id: p, start_date: '2027-01-10' });
  A.net.giu = B.net.giu = false;
  for (const S of [A, B, A, B]) await S.tutto();
  const vista = (S) => JSON.stringify([S.tasks().filter((t) => t.project_id === p).map((t) => [t.id, t.title, t.notes, t.parent_id, t.assignees, t.position]).sort((a, b) => (a[0] < b[0] ? -1 : 1)), S.events().filter((e) => e.project_id === p).map((e) => e.title)]);
  assert.equal(vista(A), vista(B));
  assert.deepEqual([riga('tasks', x).title, riga('tasks', x).notes, assegnati(x), riga('tasks', y).deleted], ['Titolo di Ada', 'Note di Bea', [ada], 1]);
  assert.equal(A.tasks().filter((t) => t.project_id === p).length, 3);
});

// ── Spostamenti, archivio, copia ─────────────────────────────
test('spostato senza rete in un progetto privato mentre un altro ci mette Bea: non resta assegnato a chi non lo vede', async () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), p = progetto(ada), mio = progetto(ada);
  db.shareProject(ada, p, bea);
  const x = task(ada, p), s = nuovo('sections', ada, { project_id: p, position: 1 }), A = device(ada), B = device(bea);
  await A.tutto(); await B.tutto();
  A.net.giu = true;
  A.saveTask({ id: x, project_id: mio }); A.moveSectionToProject(s, mio);
  B.saveTask({ id: x, assignees: [bea] }); B.saveSection({ id: s, config: { rules: { assign: { to: [ada, bea], add: true } } } });
  await B.tutto();
  assert.deepEqual([assegnati(x), regola(s).to], [[bea], [ada, bea]]);
  A.net.giu = false;
  await A.tutto(); await B.tutto();
  assert.deepEqual([riga('tasks', x).project_id, assegnati(x), [...A.task(x).assignees || []]], [mio, [], []]);
  assert.deepEqual([riga('sections', s).project_id, regola(s).to], [mio, [ada]]);
  assert.ok(!db.canAccessTask(bea, x) && !B.tasks().some((t) => t.id === x));
});
test('due spostamenti nello stesso invio: conta chi vede il progetto alla fine, in qualunque ordine', () => {
  for (const giro of [(r) => r, (r) => r.reverse()]) {
    const [ada, bea] = ['ada', 'bea'].map(persona), casa = progetto(ada), m = progetto(ada, { parent_id: casa }), f = progetto(ada, { parent_id: m });
    db.shareProject(ada, casa, bea);
    const x = task(ada, f, { assignees: [bea] }), y = task(ada, m, { assignees: [bea] });
    manda(ada, { projects: giro([{ ...riga('projects', m), parent_id: null, updated_at: now + 5 }, { ...riga('projects', f), parent_id: casa, updated_at: now + 5 }]) });
    assert.deepEqual([db.canAccessProject(bea, f), assegnati(x), db.canAccessProject(bea, m), assegnati(y)], [true, [bea], false, []]);
  }
});
test('un ramo con sottotask di persone diverse passa in un progetto privato: ognuno tiene il suo', () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), p = progetto(ada), mio = progetto(ada);
  db.shareProject(ada, p, bea);
  const x = task(ada, p, { assignees: [ada, bea] }), y = task(bea, p, { parent_id: x, assignees: [bea] }), z = task(ada, p, { parent_id: x });
  manda(ada, { tasks: [{ ...riga('tasks', x), project_id: mio, updated_at: now + 10 }] });
  assert.deepEqual([x, y, z].map((id) => [riga('tasks', id).project_id, riga('tasks', id).user_id, riga('tasks', id).parent_id]), [[mio, ada, null], [p, bea, null], [mio, ada, x]]);
  assert.deepEqual([assegnati(x), assegnati(y)], [[ada], [bea]]);
  assert.ok(!db.canAccessTask(bea, x) && db.canAccessTask(ada, y));
});

test('archivio, cestino ed eliminazione con un sottoprogetto creato da un membro', () => {
  const [ada, bea] = ['ada', 'bea'].map(persona), m = progetto(ada);
  db.shareProject(ada, m, bea);
  const f = progetto(bea, { parent_id: m }), x = task(bea, f, { assignees: [ada] }), y = task(bea, m);
  const cambia = (u, patch, at) => manda(u, { projects: [{ ...riga('projects', m), ...patch, updated_at: now + at }] });
  cambia(bea, { archived_at: now }, 10);
  assert.equal(riga('projects', m).archived_at, null);
  cambia(ada, { archived_at: now }, 20); cambia(ada, { archived_at: null }, 30); cambia(ada, { trashed_at: now }, 40); cambia(ada, { trashed_at: null }, 50);
  assert.deepEqual([riga('projects', f).user_id, riga('projects', f).parent_id, riga('projects', f).deleted, assegnati(x)], [bea, m, 0, [ada]]);
  cambia(ada, { deleted: 1 }, 60);
  // Il sottoprogetto sale in cima e resta di Bea; Ada, che non lo vede più, esce dagli assegnati.
  assert.deepEqual([riga('projects', f).deleted, riga('projects', f).parent_id, riga('tasks', x).deleted, assegnati(x), riga('tasks', y).deleted], [0, null, 0, [], 1]);
});

test('ripristinare una copia di un progetto condiviso: scrive solo chi può, e non riassegna chi è uscito', async () => {
  for (const [permesso, titolo] of [['read', 'Dopo'], ['write', 'Prima'], ['admin', 'Prima']]) {
    const [ada, bea, carla] = ['ada', 'bea', 'carla'].map(persona), p = progetto(ada), B = rete(bea);
    db.shareProject(ada, p, bea, permesso); db.shareProject(ada, p, carla);
    const x = task(ada, p, { title: 'Prima', assignees: [carla] }), copia = db.changesSince(bea).tasks.find((t) => t.id === x);
    manda(ada, { tasks: [{ ...riga('tasks', x), title: 'Dopo', updated_at: now + 10 }] });
    db.unshareProject(p, carla);
    const r = await B('/api/sync', { body: { since: 0, restore: 1, order: 1, rrule: 1, tasks: [{ ...copia, updated_at: now + 100 }] } });
    assert.deepEqual([riga('tasks', x).title, assegnati(x), r.json.rejected.length], [titolo, [], permesso === 'read' ? 1 : 0], permesso);
  }
});

// ── «Condividi» ──────────────────────────────────────────────
test('Condividi: per ogni persona da dove viene il permesso, il più alto per primo; un padre che non si vede resta senza nome', async () => {
  const [ada, bea, carla] = ['ada', 'bea', 'carla'].map(persona), m = progetto(ada, { name: 'Casa' }), p = progetto(ada, { name: 'Cucina', parent_id: m });
  const t = db.createTeam(ada, { name: 'Ufficio' }).id;
  db.addTeamMember(t, bea);
  db.shareProject(ada, m, bea, 'read'); db.shareProjectTeam(ada, p, t, 'admin'); db.shareProject(ada, p, bea, 'write'); db.shareProject(ada, p, carla, 'read');
  const da = async (chi, di) => (await rete(chi)(`/api/projects/${p}/members`)).json.people.find((x) => x.id === di).from;
  assert.deepEqual(await da(bea, bea), [{ role: 'admin', team: 'Ufficio' }, { role: 'write', direct: 1 }, { role: 'read', parent: 'Casa' }]);
  assert.deepEqual((await da(carla, bea))[2], { role: 'read', parent: null });
  assert.deepEqual(await da(ada, ada), [{ role: 'owner', direct: 1 }, { role: 'owner', parent: 'Casa' }, { role: 'admin', team: 'Ufficio' }]);
});
