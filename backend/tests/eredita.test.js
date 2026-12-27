// Eliminare un utente, un team o un progetto non cancella il lavoro degli altri
// (#208): chi eredita i progetti, righe rimaste senza progetto, eliminazioni
// rifiutate, link di un progetto nel cestino. Le app sono il vero store.js:
// quello di adesso e quelli già installati (fixtures/store-*.js).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-eredita-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '100000';

const { app } = require('../server');
const db = require('../db');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
const now = Date.now();
const persona = (nome) => { const username = `${nome}-${++n}`; db.createUser({ username, password: 'password-lunga' }); return db.getUserByUsername(username).id; };
const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const manda = (u, x) => db.applyChanges(u, { tasks: [], projects: [], events: [], alarms: [], ...x });
function progetto(u, nome, x = {}) {
  const id = `er-${nome}-${++n}`;
  manda(u, { projects: [{ id, name: nome, updated_at: now, ...x }] });
  assert.equal(riga('projects', id).user_id, u);
  return id;
}
function task(u, pid, x = {}) { const id = `er-task-${++n}`; manda(u, { tasks: [{ id, title: id, project_id: pid, updated_at: now, ...x }] }); return id; }
function evento(u, pid) { const id = `er-event-${++n}`; manda(u, { events: [{ id, title: id, project_id: pid, start_date: '2027-01-10', updated_at: now }] }); return id; }
const vivo = (t, id) => { const r = riga(t, id); return !!r && !r.deleted; };

// ── Eliminare un utente ──────────────────────────────────────
test('eredità: il sottoprogetto non condiviso da solo segue la madre, con tutto quello che contiene', () => {
  const [anna, bea, carla] = ['anna', 'bea', 'carla'].map(persona);
  const m = progetto(anna, 'madre'), f = progetto(anna, 'figlio', { parent_id: m }), g = progetto(anna, 'nipote', { parent_id: f });
  db.shareProject(anna, m, carla, 'read');
  db.shareProject(anna, m, bea, 'write');
  const righe = [task(anna, m), task(anna, f), task(bea, f), task(anna, g)], ev = evento(anna, g);
  const file = db.addAttachment(anna, righe[2], { name: 'a', mime: 'text/plain', data: Buffer.from('x') });
  const conta = () => { const s = db.changesSince(bea); return ['projects', 'tasks', 'events'].map((k) => s[k].filter((x) => !x.deleted).length); };
  const prima = conta();
  assert.deepEqual(prima, [4, 4, 1]); // con l'In arrivo di Bea
  db.deleteUser(anna);
  assert.deepEqual(conta(), prima);
  assert.deepEqual([m, f, g].map((id) => [riga('projects', id)?.user_id, riga('projects', id)?.parent_id]), [[bea, null], [bea, m], [bea, f]]);
  assert.ok(righe.every((id) => riga('tasks', id).user_id === bea) && riga('events', ev).user_id === bea);
  assert.equal(riga('attachments', file.id).user_id, bea);
});
test('utente eliminato: il suo id non torna a nessuno, e i suoi task restano senza autore', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), p = progetto(anna, 'casa');
  db.shareProject(anna, p, bea, 'write');
  const t = task(bea, p);
  assert.equal(riga('tasks', t).created_by, bea);
  db.deleteUser(bea);
  assert.ok(persona('carla') > bea); // SQLite da solo riuserebbe l'id
  const vista = db.changesSince(anna).tasks.find((x) => x.id === t);
  assert.deepEqual([vista.created_by, vista.creator_name], [null, null]);
  // Chi poi lo modifica non ne diventa l'autore.
  db.patchTask(anna, t, { title: 'nuovo titolo' });
  assert.deepEqual([riga('tasks', t).title, riga('tasks', t).created_by], ['nuovo titolo', null]);
});
test('eredità: un sottoprogetto dentro il progetto di un altro va al proprietario della madre', () => {
  const [anna, bea, carla] = ['anna', 'bea', 'carla'].map(persona);
  const m = progetto(bea, 'madre');
  db.shareProject(bea, m, anna, 'write');
  const f = progetto(anna, 'figlio', { parent_id: m }), t = task(anna, f);
  db.shareProject(anna, f, carla, 'admin');
  db.deleteUser(anna);
  assert.deepEqual([riga('projects', f).user_id, riga('projects', f).parent_id, riga('tasks', t).user_id], [bea, m, bea]);
  assert.equal(db.projectRight(carla, f), 3);
});
test('eredità: fra più madri di persone diverse vince la più vicina', () => {
  const [anna, bea, carla] = ['anna', 'bea', 'carla'].map(persona), g = progetto(carla, 'nonna');
  for (const u of [anna, bea]) db.shareProject(carla, g, u, 'write');
  const m = progetto(bea, 'madre', { parent_id: g }), f = progetto(anna, 'figlio', { parent_id: m });
  db.deleteUser(anna);
  assert.equal(riga('projects', f).user_id, bea);
});
test('eredità: conta il permesso effettivo, anche da un team; a parità il membro diretto, poi chi c’è da più tempo', () => {
  const [anna, letta, dalTeam, tardi, presto] = ['anna', 'letta', 'team', 'tardi', 'presto'].map(persona);
  const p = progetto(anna, 'uno'), q = progetto(anna, 'due');
  db.shareProject(anna, p, letta, 'read');
  const team = db.createTeam(dalTeam, { name: 'Squadra' });
  db.addTeamMember(team.id, anna);
  for (const x of [p, q]) db.shareProjectTeam(anna, x, team.id, 'write');
  for (const u of [tardi, presto]) db.shareProject(anna, q, u, 'write');
  db.raw.prepare('UPDATE project_members SET added_at = 5 WHERE project_id = ? AND user_id = ?').run(q, presto);
  db.raw.prepare('UPDATE project_teams SET added_at = 1 WHERE team_id = ?').run(team.id);
  db.raw.prepare('UPDATE team_members SET added_at = 1 WHERE team_id = ?').run(team.id);
  db.deleteUser(anna);
  assert.deepEqual([riga('projects', p).user_id, riga('projects', q).user_id], [dalTeam, presto]);
});
test('eredità: prima gli attivi; con soli disattivati il progetto resta', () => {
  const [anna, spento, letta] = ['anna', 'spento', 'letta'].map(persona);
  const p = progetto(anna, 'uno'), q = progetto(anna, 'due'), t = task(anna, q);
  for (const x of [p, q]) db.shareProject(anna, x, spento, 'admin');
  db.shareProject(anna, p, letta, 'read');
  db.setUserActive(spento, false);
  db.deleteUser(anna);
  assert.deepEqual([riga('projects', p).user_id, riga('projects', q).user_id, vivo('tasks', t)], [letta, spento, true]);
});
test('eredità: un progetto che nessun altro vede sparisce, e il sottoprogetto che resta sale in cima', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona);
  const m = progetto(anna, 'madre'), mio = progetto(anna, 'mio', { parent_id: m });
  db.shareProject(anna, mio, bea, 'read');
  // Di Bea, dentro la madre che lei non vede più.
  db.shareProject(anna, m, bea, 'write');
  const suo = progetto(bea, 'suo', { parent_id: m }), t = task(bea, suo);
  db.unshareProject(m, bea);
  db.deleteUser(anna);
  assert.equal(riga('projects', m), undefined);
  assert.deepEqual([mio, suo].map((id) => [riga('projects', id).user_id, riga('projects', id).parent_id]), [[bea, null], [bea, null]]);
  assert.ok(vivo('tasks', t));
  assert.equal(db.repairMissing(), 0);
});

// ── Team e link ──────────────────────────────────────────────
test('aggiungere di nuovo al team chi ne è admin non gli toglie il ruolo', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), team = db.createTeam(anna, { name: 'Squadra' });
  db.addTeamMember(team.id, anna);
  assert.ok(db.isTeamAdmin(anna, team.id));
  db.addTeamMember(team.id, bea);
  assert.ok(!db.isTeamAdmin(bea, team.id));
  db.addTeamMember(team.id, bea, true);
  assert.ok(db.isTeamAdmin(bea, team.id));
});
test('link: progetto nel cestino non risponde, ripristinato sì; madre nel cestino e archivio non contano', async () => {
  const anna = persona('anna'), m = progetto(anna, 'madre'), f = progetto(anna, 'figlio', { parent_id: m });
  const [tm, tf] = [m, f].map((x) => db.createLink(anna, x, { role: 'write' }));
  const apri = async (token, title) => (await fetch(`${base}/api/link${title ? '/tasks' : ''}`, { method: title ? 'POST' : 'GET',
    headers: { 'X-Link': token, 'Content-Type': 'application/json' }, body: title && JSON.stringify({ title }) })).status;
  const cambia = (x) => manda(anna, { projects: [{ ...riga('projects', m), board: null, ...x, updated_at: Date.now() + ++n }] });
  assert.deepEqual([await apri(tm), await apri(tf)], [200, 200]);
  cambia({ trashed_at: now });
  assert.deepEqual([await apri(tm), await apri(tm, 'no'), await apri(tf)], [404, 404, 200]);
  cambia({ trashed_at: null, archived_at: now });
  assert.equal(await apri(tm), 200);
});

// ── Righe senza progetto ─────────────────────────────────────
test('all’avvio: le righe di un progetto che non esiste più tornano visibili, una volta sola', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona);
  const sparito = progetto(anna, 'sparito'), resta = progetto(anna, 'resta'), eliminato = progetto(anna, 'eliminato');
  db.shareProject(anna, sparito, bea, 'write');
  const f = progetto(bea, 'figlio', { parent_id: sparito });
  const padre = task(anna, sparito, { assignees: [bea] }), figlio = task(bea, sparito, { parent_id: padre }), mio = task(anna, sparito, { parent_id: padre });
  const ev = evento(bea, sparito), ok = task(anna, resta, { assignees: [anna] }), morto = task(anna, eliminato);
  const [sua, ferma] = ['sua', 'ferma'].map((nome) => { const id = `er-sezione-${++n}`; manda(anna, { sections: [{ id, name: nome, project_id: nome === 'sua' ? sparito : resta, created_at: now, updated_at: now }] }); return id; });
  db.raw.prepare('UPDATE tasks SET section_id = ? WHERE id = ?').run(sua, padre);
  assert.equal(riga('tasks', padre).assigned_by, anna);
  const file = db.addAttachment(bea, padre, { name: 'a', mime: 'text/plain', data: Buffer.from('x') });
  db.raw.prepare('UPDATE projects SET deleted = 1 WHERE id = ?').run(eliminato);
  db.raw.prepare('DELETE FROM projects WHERE id = ?').run(sparito);
  const intatte = () => [ok, morto].map((id) => riga('tasks', id)), prima = intatte(), rev = db.changesSince(bea).rev;
  const arrivo = (u) => db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(u).id;
  assert.equal(db.repairMissing(), 6);
  assert.equal(riga('tasks', padre).assigned_by, null);
  assert.deepEqual([padre, figlio, mio].map((id) => { const t = riga('tasks', id); return [t.project_id, t.section_id, t.assignees, t.parent_id]; }),
    [[arrivo(anna), null, null, null], [arrivo(bea), null, null, null], [arrivo(anna), null, null, padre]]);
  assert.deepEqual([vivo('sections', sua), vivo('sections', ferma)], [false, true]);
  assert.deepEqual([riga('projects', f).parent_id, riga('events', ev).project_id], [null, null]);
  assert.equal(riga('attachments', file.id).user_id, anna);
  assert.deepEqual(intatte(), prima);
  const s = db.changesSince(bea, rev);
  assert.deepEqual([s.projects, s.tasks, s.events].map((l) => l.map((x) => x.id)), [[f], [figlio], [ev]]);
  const elenco = db.raw.prepare("SELECT value FROM settings WHERE key LIKE 'senza-progetto:%'").all().map((x) => JSON.parse(x.value));
  assert.equal(elenco.length, 1);
  assert.deepEqual(elenco[0].tasks.find((x) => x.id === padre), { id: padre, project_id: sparito, section_id: sua, parent_id: null, assignees: JSON.stringify([bea]) });
  const fine = db.currentRev();
  assert.equal(db.repairMissing(), 0);
  assert.equal(db.currentRev(), fine);
});

test('il proprietario della madre riprende il suo task in In arrivo senza assegnante', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona);
  const m = progetto(anna, 'madre');
  db.shareProject(anna, m, bea, 'write');
  const f = progetto(bea, 'figlio', { parent_id: m }), t = task(anna, f, { assignees: [bea] });
  assert.equal(riga('tasks', t).assigned_by, anna);

  manda(bea, { projects: [{ ...riga('projects', f), parent_id: null, updated_at: now + 1 }] });

  const row = riga('tasks', t);
  assert.deepEqual([row.project_id, row.assignees, row.assigned_by], [arrivo(anna), null, null]);
});

// ── Eliminazioni rifiutate ───────────────────────────────────
const APP = Object.fromEntries([['nuova', '../public/js/store.js'], ['0.3.0', 'fixtures/store-0.3.0.js'], ['0.2.0', 'fixtures/store-0.2.0.js'], ['0.1.0', 'fixtures/store-0.1.0.js']]
  .map(([k, f]) => [k, fs.readFileSync(path.join(__dirname, f), 'utf8')]));
function device(userId, versione = 'nuova') {
  const mem = new Map([['raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') })]]);
  const [RaptorModel, RaptorPlan, RaptorActivity] = ['model', 'plan', 'activity'].map((x) => require(`../public/js/${x}.js`));
  const window = { RaptorModel, RaptorPlan, RaptorActivity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  // setTimeout non parte da solo: quando sincronizzare lo decide il test.
  vm.runInNewContext(APP[versione], { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  const S = window.RaptorStore;
  S.tutto = async () => { for (let i = 0; i < 6; i++) await S.sync(); assert.equal(S.status().error, null); assert.ok(!S.pending?.()); };
  return S;
}
const pausa = (ms = 5) => new Promise((r) => setTimeout(r, ms));
// Anna: M, condivisa con Bea. Bea: F, dentro M, con task ed eventi di tutte e due.
async function famiglia(versione) {
  const [anna, bea] = ['anna', 'bea'].map(persona), A = device(anna, versione), B = device(bea);
  const m = A.saveProject({ name: 'M' }).id;
  await A.tutto();
  db.shareProject(anna, m, bea, 'write');
  await B.tutto();
  const f = B.saveProject({ name: 'F', parent_id: m }).id, tb = B.saveTask({ title: 'Di Bea', project_id: f }).id;
  const ev = B.saveEvent({ title: 'Riunione', project_id: f }).id, prima = B.saveTask({ title: 'Superato', project_id: f }).id;
  await B.tutto(); await A.tutto();
  const ta = A.saveTask({ title: 'Di Anna', project_id: f }).id, tm = A.saveTask({ title: 'In M', project_id: m }).id;
  await A.tutto(); await B.tutto();
  assert.equal(A.project(f).role, 'owner', 'preparazione');
  return { anna, bea, A, B, m, f, ta, tb, tm, ev, prima };
}
// Le combinazioni aspettano tutte 2 secondi: girano insieme.
test('eliminare un progetto lascia quello di un altro che c’è dentro', { concurrency: true }, async (t) => {
  const casi = Object.keys(APP).flatMap((v) => ['F', 'M'].flatMap((cosa) => [true, false].map((rete) => [v, cosa, rete])));
  await Promise.all(casi.map(([versione, cosa, rete]) => t.test(`app ${versione}, ${rete ? 'in linea' : 'senza rete'}: Anna elimina ${cosa}`, async () => {
    const x = await famiglia(versione), { A, B, m, f, ta, tb, ev, prima } = x, id = cosa === 'F' ? f : m;
    const passo = async () => { if (rete) await A.tutto(); };
    // Eliminato di proposito, prima: resta eliminato.
    A.deleteTask(prima);
    await passo();
    await pausa(2100);
    A.trashProject(id, true);
    await passo();
    // In linea F esce subito dal cestino; chi ha già il pannello aperto può eliminarlo lo stesso.
    if (cosa === 'F' && rete) assert.ok(!A.project(f).trashed_at);
    A.destroyProject(id);
    // Intanto Bea cambia un task che Anna ha appena eliminato.
    await pausa();
    B.saveTask({ id: tb, notes: 'Scritte dopo' });
    await B.tutto(); await A.tutto(); await B.tutto();
    // La 0.1 manda tutto insieme e il server scrive M per prima: Anna non vede più F, e quello
    // che vi elimina è rifiutato. Senza rete vale anche per «Superato».
    const insieme = versione === '0.1.0' && cosa === 'M';
    assert.deepEqual([vivo('projects', f), vivo('tasks', ta), vivo('tasks', tb), vivo('events', ev), vivo('tasks', prima)], [true, true, true, true, insieme && !rete]);
    assert.deepEqual([riga('projects', f).user_id, riga('projects', f).trashed_at, riga('tasks', tb).notes], [x.bea, null, 'Scritte dopo']);
    assert.deepEqual([vivo('projects', m), vivo('tasks', x.tm)], [cosa === 'F', cosa === 'F']);
    assert.equal(riga('projects', f).parent_id, cosa === 'F' ? m : null);
    assert.notEqual(db.taskActivity(tb).find((x) => ['deleted', 'restored'].includes(x.action))?.action, 'deleted');
    // Sui dispositivi: Bea vede tutto, Anna quello che vede ancora.
    assert.ok(B.project(f) && !B.task(tb).deleted && !B.event(ev).deleted);
    if (cosa === 'F') assert.ok(A.project(f) && !A.task(ta).deleted && !A.task(tb).deleted && !A.event(ev).deleted);
    else {
      assert.equal(A.project(f), null);
      assert.equal(riga('tasks', ta).user_id, ['nuova', '0.1.0'].includes(versione) ? x.anna : x.bea);
    }
  })));
});
test('storico di un task tornato: dopo «eliminato» c’è «ripristinato», anche se il progetto resta a una persona sola', () => {
  for (const conMadre of [false, true]) {
    const [anna, bea] = ['anna', 'bea'].map(persona), m = progetto(anna, 'madre');
    db.shareProject(anna, m, bea, 'write');
    const f = progetto(bea, 'figlio', { parent_id: m }), t = task(bea, f), prima = task(bea, f, { updated_at: now - 120000 }), poi = Date.now();
    manda(anna, { tasks: [{ ...riga('tasks', prima), deleted: 1, updated_at: poi - 60000 }, { ...riga('tasks', t), deleted: 1, updated_at: poi }] });
    const via = (id, x = {}) => ({ id, name: id, deleted: 1, updated_at: poi, ...x });
    if (conMadre) manda(anna, { projects: [via(m)] });
    manda(anna, { projects: [via(f, { parent_id: conMadre ? null : m })] });
    const storico = (id) => db.taskActivity(id).map((x) => [x.who, x.action]), chi = db.personOf(anna).name;
    assert.ok(vivo('tasks', t) && !vivo('tasks', prima));
    assert.deepEqual(storico(t).slice(0, 2), [[chi, 'restored'], [chi, 'deleted']]);
    assert.deepEqual(storico(prima)[0], [chi, 'deleted']);
    // Rifiutata di nuovo: niente da riportare, nessuna voce in più.
    manda(anna, { projects: [via(f, { updated_at: poi + 1 })] });
    assert.equal(storico(t).filter(([, a]) => a === 'restored').length, 1);
  }
});
// Un'app vecchia toglie il progetto da task che stanno in quello di un altro.
const dove = (id) => { const t = riga('tasks', id); return [t.deleted, t.user_id, t.project_id, t.parent_id, t.section_id, JSON.parse(t.assignees || '[]')]; };
const arrivo = (u) => db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(u).id;
for (const versione of ['0.1.0', '0.2.0', '0.3.0']) {
  test(`app ${versione}, «Elimina solo il progetto» su F di Bea: ad Anna vanno solo i suoi task`, async () => {
    const { anna, bea, A, B, m, f, ta, tb, tm } = await famiglia(versione);
    const s = B.saveSection({ name: 'Sezione', project_id: f }).id;
    B.saveTask({ id: tb, section_id: s, assignees: [anna, bea] });
    B.saveTask({ id: ta, section_id: s, assignees: [bea] });
    // Sotto il task di Anna: uno suo, e uno di Bea che a sua volta ne ha uno di Anna. Sotto quello di Bea, uno di Anna.
    const sub = (S, title, parent_id, x) => S.saveTask({ title, parent_id, project_id: f, ...x }).id;
    const bSottoA = sub(B, 'Bea sotto Anna', ta, { assignees: [bea] });
    await B.tutto(); await A.tutto();
    const aSottoA = sub(A, 'Anna sotto Anna', ta), aSottoB = sub(A, 'Anna sotto Bea', tb, { assignees: [bea] }), inFondo = sub(A, 'Anna in fondo', bSottoA, { assignees: [bea] });
    await A.tutto(); await B.tutto();
    A.deleteProject(f);
    await A.tutto(); await B.tutto(); await A.tutto();
    assert.deepEqual([vivo('projects', f), riga('projects', f).user_id, riga('projects', f).parent_id], [true, bea, m]);
    const attesi = {
      [tb]: [0, bea, f, null, s, [anna, bea]], [aSottoB]: [0, anna, f, tb, null, [bea]],
      [bSottoA]: [0, bea, f, null, null, [bea]], [inFondo]: [0, anna, f, bSottoA, null, [bea]],
      [ta]: [0, anna, arrivo(anna), null, null, []], [aSottoA]: [0, anna, arrivo(anna), ta, null, []],
      [tm]: [0, anna, m, null, null, []],
    };
    for (const [id, x] of Object.entries(attesi)) assert.deepEqual(dove(id), x, riga('tasks', id).title);
    // I dispositivi dicono lo stesso: Bea non perde i suoi, Anna li ritrova in F.
    for (const id of Object.keys(attesi)) {
      const [, , pid, padre] = attesi[id], a = A.task(id), b = B.task(id);
      assert.deepEqual([!!a.deleted, a.project_id, a.parent_id], [false, pid, padre], `Anna: ${a.title}`);
      if (pid === arrivo(anna)) assert.ok(!b || b.deleted, `Bea vede ancora ${a.title}`);
      else assert.deepEqual([!!b.deleted, b.project_id, b.parent_id], [false, pid, padre], `Bea: ${a.title}`);
    }
  });
  test(`app ${versione}: Carla, che scrive nel progetto di Bea, ne toglie solo i propri task`, async () => {
    const [bea, carla] = ['bea', 'carla'].map(persona), p = progetto(bea, 'uno');
    db.shareProject(bea, p, carla, 'write');
    const tb = task(bea, p, { assignees: [carla] }), figlio = task(bea, p, { parent_id: tb }), tc = task(carla, p);
    const C = device(carla, versione);
    await C.tutto();
    for (const id of [tb, tc]) C.saveTask({ id, project_id: null, notes: 'Cambiate' });
    await C.tutto();
    assert.deepEqual([tb, figlio, tc].map(dove), [[0, bea, p, null, null, [carla]], [0, bea, p, tb, null, []], [0, carla, arrivo(carla), null, null, []]]);
    // Il resto della modifica vale, e sul telefono di Carla il progetto torna.
    assert.deepEqual([tb, tc].map((id) => riga('tasks', id).notes), ['Cambiate', 'Cambiate']);
    assert.deepEqual([tb, figlio, tc].map((id) => C.task(id).project_id), [p, p, arrivo(carla)]);
  });
}
test('app vecchia: il sottotask altrui resta dov’è anche se arriva in una richiesta dopo il padre', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), f = progetto(bea, 'uno');
  db.shareProject(bea, f, anna, 'write');
  const padre = task(anna, f), figlio = task(bea, f, { parent_id: padre });
  // Senza _base, come righe di cui il telefono non ha la versione di partenza.
  const via = [padre, figlio].map((id) => ({ ...riga('tasks', id), project_id: null, updated_at: Date.now() + 1000 }));
  for (const t of via) manda(anna, { tasks: [t], legacy: true, place: true });
  assert.deepEqual([padre, figlio].map((id) => dove(id).slice(1, 4)), [[anna, arrivo(anna), null], [bea, f, null]]);
});
test('app nuova: senza progetto il task altrui va ancora nell’In arrivo di chi lo sposta', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), f = progetto(bea, 'uno');
  db.shareProject(bea, f, anna, 'write');
  const t = task(bea, f), figlio = task(bea, f, { parent_id: t });
  manda(anna, { tasks: [{ ...riga('tasks', t), project_id: null, updated_at: Date.now() + 1000 }] });
  assert.deepEqual([t, figlio].map((id) => dove(id).slice(1, 4)), [[anna, arrivo(anna), null], [anna, arrivo(anna), t]]);
});
test('eliminazione rifiutata: il task torna senza la sezione che intanto è stata eliminata', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), m = progetto(anna, 'madre');
  db.shareProject(anna, m, bea, 'write');
  const f = progetto(bea, 'figlio', { parent_id: m }), [via, resta] = ['via', 'resta'].map((name) => {
    const id = `er-sezione-${++n}`;
    manda(bea, { sections: [{ id, name, project_id: f, created_at: now, updated_at: now }] });
    return id;
  });
  const righe = [via, resta].map((section_id) => task(bea, f, { section_id })), poi = Date.now();
  manda(anna, { tasks: righe.map((id) => ({ ...riga('tasks', id), deleted: 1, updated_at: poi })) });
  manda(bea, { sections: [{ ...riga('sections', via), deleted: 1, updated_at: poi }] });
  assert.deepEqual(righe.map((id) => dove(id)[0]), [1, 1]);
  manda(anna, { projects: [{ id: f, name: 'figlio', parent_id: m, deleted: 1, updated_at: poi }] });
  assert.deepEqual(righe.map((id) => { const t = dove(id); return [t[0], t[4]]; }), [[0, null], [0, resta]]);
});
test('orologio avanti di un’ora: i contenuti del progetto altrui tornano lo stesso', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), m = progetto(anna, 'madre'), avanti = Date.now() + 3600000;
  db.shareProject(anna, m, bea, 'write');
  const f = progetto(bea, 'figlio', { parent_id: m }), t = task(bea, f);
  manda(anna, { tasks: [{ ...riga('tasks', t), deleted: 1, updated_at: avanti }] });
  assert.ok(!vivo('tasks', t));
  // Come se la seconda richiesta arrivasse dieci minuti dopo la prima.
  db.raw.prepare('UPDATE tasks SET updated_at = updated_at - 600000 WHERE id = ?').run(t);
  manda(anna, { projects: [{ id: f, name: 'figlio', parent_id: m, deleted: 1, updated_at: avanti }] });
  assert.ok(vivo('projects', f) && vivo('tasks', t));
});
test('chi è stato tolto dal progetto non riporta quello che vi aveva eliminato tempo prima', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), p = progetto(anna, 'uno'), t = task(anna, p);
  db.shareProject(anna, p, bea, 'write');
  manda(bea, { tasks: [{ ...riga('tasks', t), deleted: 1, updated_at: Date.now() }] });
  db.raw.prepare('UPDATE activity_log SET at = at - 172800000 WHERE item_id = ?').run(t);
  db.unshareProject(p, bea);
  manda(bea, { projects: [{ id: p, name: 'uno', deleted: 1, updated_at: 1 }] });
  assert.ok(vivo('projects', p) && !vivo('tasks', t));
});
test('quello che ha eliminato Bea non torna se Anna prova a eliminare il progetto', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), m = progetto(anna, 'madre');
  db.shareProject(anna, m, bea, 'write');
  const f = progetto(bea, 'figlio', { parent_id: m }), t = task(bea, f), poi = Date.now();
  manda(bea, { tasks: [{ ...riga('tasks', t), deleted: 1, updated_at: poi }] });
  manda(anna, { projects: [{ id: f, name: 'figlio', parent_id: m, deleted: 1, updated_at: poi }] });
  assert.ok(vivo('projects', f) && !vivo('tasks', t));
});
test('app nuova: il progetto di un altro si gestisce ma non è mio', async () => {
  const { A, B, f, m } = await famiglia('nuova'), p = A.project(f);
  assert.deepEqual([A.owns(p), A.manages(p), A.owns(A.project(m)), B.owns(B.project(f))], [false, true, true, true]);
  A.deleteProject(f);
  A.trashProject(f, true);
  A.destroyProject(f);
  assert.equal(A.pending(), false);
});
test('chi scrive cambia il nome di un progetto altrui: gli torna quello giusto', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), p = progetto(anna, 'Vero');
  db.shareProject(anna, p, bea, 'write');
  const s = db.changesSince(bea), mia = s.projects.find((x) => x.id === p);
  manda(bea, { projects: [{ ...mia, name: 'Falso', updated_at: Date.now(), _base: mia }] });
  assert.equal(db.changesSince(bea, s.rev).projects.find((x) => x.id === p)?.name, 'Vero');
  // Senza niente di rifiutato non si rimanda nulla.
  const { rev } = db.changesSince(bea);
  manda(bea, { projects: [{ ...mia, updated_at: riga('projects', p).updated_at + 1, _base: mia }] });
  assert.deepEqual(db.changesSince(bea, rev).projects, []);
});
