// Sezioni lato server (B3 #71, correzioni B4 #107; ticket #127; spec #125):
// sync a tre vie con invarianti finali, permessi, link pubblico, deleteUser,
// archivia/ripristina/elimina/sposta, eliminazione del progetto a cascata,
// regole d'ingresso e /api/v1/sections. Le regole pure sono in sezioni-dati.test.js.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-sez-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function withToken(token) {
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
const asUser = (name) => withToken(db.createDevice(db.getUserByUsername(name).id, 'test'));
const asApi = (name) => withToken(db.createApiKey(db.getUserByUsername(name).id, { name: 'k', scope: 'write' }));
const uid = (name) => db.getUserByUsername(name).id;
const now = Date.now();
let A, B, C, KA, KB, KC;
const sec = (id, project_id, name, position, extra = {}) => ({ id, project_id, name, position, updated_at: now, created_at: now, ...extra });
const pull = async (who, since = 0) => (await who('/api/sync', { body: { since } })).json;
const rawTask = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
const rawSec = (id) => db.raw.prepare('SELECT * FROM sections WHERE id = ?').get(id);

test('preparazione: tre utenti e due progetti di Anna', async () => {
  db.createUser({ username: 'anna', password: 'password-lunga', isAdmin: 1 });
  db.createUser({ username: 'bruno', password: 'password-lunga' });
  db.createUser({ username: 'carla', password: 'password-lunga' });
  A = asUser('anna'); B = asUser('bruno'); C = asUser('carla'); KA = asApi('anna'); KB = asApi('bruno'); KC = asApi('carla');
  await A('/api/sync', { body: { order: 1, since: 0, projects: [
    { id: 'proj-lavoro', name: 'Lavoro', updated_at: now }, { id: 'proj-casa01', name: 'Casa', updated_at: now },
    { id: 'proj-libri1', name: 'Libri', updated_at: now }, { id: 'proj-altro001', name: 'Altro', updated_at: now }] } });
  db.shareProject(uid('anna'), 'proj-lavoro', uid('bruno'), 'write');
  db.shareProject(uid('anna'), 'proj-lavoro', uid('carla'), 'read');
});

test('sync: sezioni create, ordinate, rinominate; nome pulito e al massimo 120 caratteri; board e col non servono', async () => {
  const r = await A('/api/sync', { body: { order: 1, since: 0, sections: [
    sec('sez-fatture', 'proj-lavoro', '  Fatture\u0007  ', 2), sec('sez-bozze01', 'proj-lavoro', 'x'.repeat(200), 1), sec('sez-vuota01', 'proj-lavoro', '   ', 3)] } });
  assert.equal(r.status, 200);
  const s = (id) => r.json.sections.find((x) => x.id === id);
  assert.equal(s('sez-fatture').name, 'Fatture');
  assert.equal(s('sez-bozze01').name.length, 120);
  assert.equal(s('sez-vuota01').name, 'Sezione');   // nome vuoto: mai senza nome
  assert.deepEqual(s('sez-fatture').config, { limit: 0, pull: '', rules: {} });
  assert.ok(!('user_id' in s('sez-fatture')) && !('rev' in s('sez-fatture')) && !('collapsed' in s('sez-fatture')));
  // rinomina e riordino: campo per campo, l'altro dispositivo li riceve
  const first = (await pull(A)).rev;
  await A('/api/sync', { body: { order: 1, since: first, sections: [{ ...sec('sez-fatture', 'proj-lavoro', 'Fatture 2026', 0.5), updated_at: now + 10, _base: sec('sez-fatture', 'proj-lavoro', 'Fatture', 2) }] } });
  const again = await pull(A, first);
  assert.deepEqual([again.sections[0].name, again.sections[0].position], ['Fatture 2026', 0.5]);
});

test('sync: non tronca oltre 20 sezioni attive (B3); il limite resta in API v1', async () => {
  const list = Array.from({ length: 21 }, (_, i) => sec(`sez-lim${String(i).padStart(2, '0')}`, 'proj-casa01', 'S' + i, i + 1));
  const r = await A('/api/sync', { body: { order: 1, since: 0, sections: list } });
  const live = r.json.sections.filter((x) => x.project_id === 'proj-casa01' && !x.deleted);
  assert.equal(live.length, 21);
  assert.equal(r.json.sections.find((x) => x.id === 'sez-lim20').deleted, 0);
  // una archiviata e poi ripristinata: il sync non la blocca
  const base0 = sec('sez-lim00', 'proj-casa01', 'S0', 1);
  await A('/api/sync', { body: { order: 1, since: 0, sections: [{ ...base0, archived: 1, updated_at: now + 5, _base: base0 }] } });
  const back = await A('/api/sync', { body: { order: 1, since: 0, sections: [{ ...base0, archived: 0, updated_at: now + 50, _base: { ...base0, archived: 1 } }] } });
  assert.equal(back.json.sections.find((x) => x.id === 'sez-lim00').archived, 0);
  // le API v1 invece rifiutano (create) con 400
  assert.equal((await KA('/api/v1/sections', { body: { project_id: 'proj-casa01', name: 'Oltre' } })).status, 400);
});

test('permessi: read vede e non scrive (la riga torna col rev nuovo), write gestisce', async () => {
  await A('/api/sync', { body: { order: 1, since: 0, sections: [sec('sez-perm001', 'proj-lavoro', 'Revisione', 4)], tasks: [{ id: 'task-perm01', title: 'Contratto', project_id: 'proj-lavoro', section_id: 'sez-perm001', updated_at: now }] } });
  const c = await pull(C);   // read: vede sezioni e section_id
  assert.ok(c.sections.some((x) => x.id === 'sez-perm001'));
  assert.equal(c.tasks.find((x) => x.id === 'task-perm01').section_id, 'sez-perm001');
  const since = c.rev;
  const w = await C('/api/sync', { body: { order: 1, since, sections: [{ ...sec('sez-perm001', 'proj-lavoro', 'Hack', 9), updated_at: now + 100, _base: sec('sez-perm001', 'proj-lavoro', 'Revisione', 4) }, sec('sez-hack001', 'proj-lavoro', 'Nuova', 5)],
    tasks: [{ id: 'task-perm01', title: 'Contratto', project_id: 'proj-lavoro', section_id: null, updated_at: now + 100, _base: { id: 'task-perm01', title: 'Contratto', project_id: 'proj-lavoro', section_id: 'sez-perm001' } }] } });
  assert.equal(w.json.sections.find((x) => x.id === 'sez-perm001').name, 'Revisione');   // rimandata com'era
  assert.ok(!rawSec('sez-hack001'));
  assert.equal(rawTask('task-perm01').section_id, 'sez-perm001');
  // write: rinomina, sposta il task fra sezioni, elimina
  const b = await B('/api/sync', { body: { order: 1, since: 0, sections: [{ ...sec('sez-perm001', 'proj-lavoro', 'Verifica', 4), updated_at: now + 200, _base: sec('sez-perm001', 'proj-lavoro', 'Revisione', 4) }, sec('sez-bruno001', 'proj-lavoro', 'Di Bruno', 6)] } });
  assert.equal(b.json.sections.find((x) => x.id === 'sez-perm001').name, 'Verifica');
  assert.ok(rawSec('sez-bruno001'));
  // Bruno non scrive in un progetto che non vede: la sezione non nasce
  const x = await B('/api/sync', { body: { order: 1, since: 0, sections: [sec('sez-altrui01', 'proj-casa01', 'Intrusa', 1)] } });
  assert.ok(!rawSec('sez-altrui01') && x.status === 200);
});

test('app vecchia: senza section_id (col e board inclusi) il task tiene la sua sezione', async () => {
  const old = { id: 'task-perm01', title: 'Contratto firmato', project_id: 'proj-lavoro', col: 'c4', status: 'todo', updated_at: now + 300, _base: { id: 'task-perm01', title: 'Contratto', project_id: 'proj-lavoro' } };
  const r = await A('/api/sync', { body: { since: 0, tasks: [old], projects: [{ id: 'proj-lavoro', name: 'Lavoro', board: { cols: [] }, updated_at: now + 300 }] } });
  const t = r.json.tasks.find((x) => x.id === 'task-perm01');
  assert.equal(t.title, 'Contratto firmato');
  assert.equal(t.section_id, 'sez-perm001');
  assert.ok(!('col' in t));
});

test('invarianti: sottotask senza sezione, sezione eliminata in concorrenza salva il task in «Senza sezione»', async () => {
  await A('/api/sync', { body: { order: 1, since: 0, sections: [sec('sez-conc001', 'proj-libri1', 'Da leggere', 1)], tasks: [
    { id: 'task-conc01', title: 'T1', project_id: 'proj-libri1', section_id: 'sez-conc001', updated_at: now },
    { id: 'task-root01', title: 'R', project_id: 'proj-libri1', section_id: 'sez-conc001', updated_at: now }] } });
  // sottotask con section_id (da un client sbagliato): lo toglie il server
  const sub = await A('/api/sync', { body: { order: 1, since: 0, tasks: [{ id: 'task-sub001', title: 'A', project_id: 'proj-libri1', parent_id: 'task-root01', section_id: 'sez-conc001', updated_at: now }] } });
  assert.equal(sub.json.tasks.find((x) => x.id === 'task-sub001').section_id, null);
  // rendere una radice sottotask azzera la sua sezione
  const nest = await A('/api/sync', { body: { order: 1, since: 0, tasks: [{ id: 'task-conc01', title: 'T1', project_id: 'proj-libri1', parent_id: 'task-root01', section_id: 'sez-conc001', updated_at: now + 5, _base: { id: 'task-conc01', title: 'T1', project_id: 'proj-libri1', section_id: 'sez-conc001' } }] } });
  assert.equal(nest.json.tasks.find((x) => x.id === 'task-conc01').section_id, null);
  // D1 elimina S e il suo task; D2 offline crea T2 nella stessa sezione
  const d1 = await A('/api/sync', { body: { order: 1, since: 0, sections: [{ ...sec('sez-conc001', 'proj-libri1', 'Da leggere', 1), deleted: 1, updated_at: now + 20, _base: sec('sez-conc001', 'proj-libri1', 'Da leggere', 1) }],
    tasks: [{ id: 'task-root01', title: 'R', project_id: 'proj-libri1', section_id: 'sez-conc001', deleted: 1, updated_at: now + 20, _base: { id: 'task-root01', title: 'R', project_id: 'proj-libri1', section_id: 'sez-conc001' } }] } });
  assert.equal(d1.json.sections.find((x) => x.id === 'sez-conc001').deleted, 1);
  const d2 = await A('/api/sync', { body: { order: 1, since: 0, tasks: [{ id: 'task-t2xxx1', title: 'T2', project_id: 'proj-libri1', section_id: 'sez-conc001', updated_at: now + 30 }] } });
  const t2 = d2.json.tasks.find((x) => x.id === 'task-t2xxx1');
  assert.equal(t2.deleted, 0);
  assert.equal(t2.section_id, null);
  assert.equal(t2.project_id, 'proj-libri1');
});

test('invarianti: un task che cambia progetto senza sezione la perde; se la sezione è stata spostata, lo segue', async () => {
  await A('/api/sync', { body: { order: 1, since: 0, sections: [sec('sez-move001', 'proj-libri1', 'Letti', 2)], tasks: [{ id: 'task-mv0001', title: 'M', project_id: 'proj-libri1', section_id: 'sez-move001', updated_at: now }] } });
  // T cambia progetto lasciando la sezione: «Senza sezione» in P2
  const m = await A('/api/sync', { body: { order: 1, since: 0, tasks: [{ id: 'task-mv0001', title: 'M', project_id: 'proj-altro001', section_id: 'sez-move001', updated_at: now + 5, _base: { id: 'task-mv0001', title: 'M', project_id: 'proj-libri1', section_id: 'sez-move001' } }] } });
  const t = m.json.tasks.find((x) => x.id === 'task-mv0001');
  assert.deepEqual([t.project_id, t.section_id], ['proj-altro001', null]);
  // la sezione si sposta in Altro; un task nuovo creato offline in Libri dentro quella sezione la segue
  await A('/api/sync', { body: { order: 1, since: 0, sections: [{ ...sec('sez-move001', 'proj-altro001', 'Letti', 50), updated_at: now + 40, _base: sec('sez-move001', 'proj-libri1', 'Letti', 2) }] } });
  const off = await A('/api/sync', { body: { order: 1, since: 0, tasks: [{ id: 'task-off001', title: 'Offline', project_id: 'proj-libri1', section_id: 'sez-move001', updated_at: now + 50 }] } });
  const o = off.json.tasks.find((x) => x.id === 'task-off001');
  assert.deepEqual([o.project_id, o.section_id], ['proj-altro001', 'sez-move001']);
});

test('link pubblico: sezioni attive (id, name, position) e section_id, senza config', async () => {
  const token = db.createLink(uid('anna'), 'proj-lavoro', { role: 'read' });
  const res = await fetch(base + '/api/link', { headers: { 'x-link': token } });
  const v = await res.json();
  assert.ok(v.sections.length >= 2);
  assert.deepEqual(Object.keys(v.sections[0]).sort(), ['id', 'name', 'position']);
  assert.ok(v.sections.every((x, i, a) => !i || a[i - 1].position <= x.position));
  assert.equal(v.tasks.find((t) => t.id === 'task-perm01').section_id, 'sez-perm001');
  assert.ok(!v.sections.some((x) => x.id === 'sez-hack001'));
});

test('API v1: CRUD delle sezioni, 400 al ventunesimo, 403 in sola lettura, 404 se invisibile', async () => {
  let r = await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Revisione', config: { rules: { priority: 2 } } } });
  assert.equal(r.status, 201);
  const S1 = r.json.section.id;
  assert.deepEqual(r.json.section.config.rules, { priority: 2 });
  assert.equal(r.json.section.collapsed, false);   // stato dell'utente del token (B4)
  assert.equal((await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: '  ' } })).status, 400);
  assert.equal((await KC('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'X' } })).status, 403);   // read
  assert.equal((await KB('/api/v1/sections', { body: { project_id: 'proj-casa01', name: 'X' } })).status, 404);   // non lo vede
  assert.equal((await KC('/api/v1/sections/' + S1)).status, 200);                                                 // read la vede
  assert.equal((await KC('/api/v1/sections/' + S1, { method: 'PATCH', body: { name: 'Nuovo' } })).status, 403);
  assert.equal((await KC('/api/v1/sections/' + S1, { method: 'DELETE' })).status, 403);
  r = await KB('/api/v1/sections/' + S1, { method: 'PATCH', body: { name: 'Sul comodino', position: -1 } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.section.name, r.json.section.position], ['Sul comodino', -1]);
  assert.equal((await KA('/api/v1/sections/' + S1, { method: 'PATCH', body: { name: '' } })).status, 400);
  // elenco: attive per posizione, ?project_id, ?include_archived
  let l = await KA('/api/v1/sections?project_id=proj-lavoro');
  assert.equal(l.json.sections[0].id, S1);
  assert.ok(l.json.sections.every((x) => x.project_id === 'proj-lavoro'));
  // limite: Libri ha 1 attiva (Letti è andata in Casa) → ne servono 20
  const pid = 'proj-libri1';
  const have = (await KA('/api/v1/sections?project_id=' + pid)).json.sections.length;
  for (let i = have; i < 20; i++) assert.equal((await KA('/api/v1/sections', { body: { project_id: pid, name: 'L' + i } })).status, 201);
  assert.equal((await KA('/api/v1/sections', { body: { project_id: pid, name: 'Una di troppo' } })).status, 400);
  assert.equal((await KA('/api/v1/sections/nonesiste', { method: 'DELETE' })).status, 404);
});

test('API v1: archivia chiude task e sottotask senza far avanzare i ricorrenti; ripristina resta chiuso; 400 col progetto pieno', async () => {
  const S = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Sprint 1' } })).json.section.id;
  await A('/api/sync', { body: { order: 1, since: 0, tasks: [
    { id: 'task-spr001', title: 'T1', project_id: 'proj-lavoro', section_id: S, repeat: 'daily', due_date: '2026-12-15', status: 'todo', updated_at: now },
    { id: 'task-spr01a', title: 'T1a', project_id: 'proj-lavoro', parent_id: 'task-spr001', status: 'todo', updated_at: now },
    { id: 'task-spr002', title: 'T2', project_id: 'proj-lavoro', section_id: S, status: 'done', updated_at: now }] } });
  const ar = await KA(`/api/v1/sections/${S}/archive`, { method: 'POST' });
  assert.equal(ar.status, 200);
  assert.equal(ar.json.section.archived, true);
  assert.deepEqual([rawTask('task-spr001').status, rawTask('task-spr001').due_date, rawTask('task-spr01a').status], ['done', '2026-12-15', 'done']);
  assert.ok(!(await KA('/api/v1/sections?project_id=proj-lavoro')).json.sections.some((x) => x.id === S));
  assert.ok((await KA('/api/v1/sections?include_archived=1&project_id=proj-lavoro')).json.sections.some((x) => x.id === S));
  const un = await KA(`/api/v1/sections/${S}/unarchive`, { method: 'POST' });
  assert.equal(un.json.section.archived, false);
  assert.deepEqual(['task-spr001', 'task-spr01a', 'task-spr002'].map((id) => rawTask(id).status), ['done', 'done', 'done']);
  // progetto pieno: Libri ha 20 attive, una archiviata non si ripristina
  const lib = (await KA('/api/v1/sections?project_id=proj-libri1')).json.sections;
  assert.equal(lib.length, 20);
  await KA(`/api/v1/sections/${lib[0].id}/archive`, { method: 'POST' });
  await KA('/api/v1/sections', { body: { project_id: 'proj-libri1', name: 'Occupa il posto' } });
  assert.equal((await KA(`/api/v1/sections/${lib[0].id}/unarchive`, { method: 'POST' })).status, 400);
});

test('API v1: elimina in cascata sezione, task, sottotask (anche completati) e dipendenze', async () => {
  const S = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Vecchi' } })).json.section.id;
  await A('/api/sync', { body: { order: 1, since: 0, tasks: [
    { id: 'task-old001', title: 'T1', project_id: 'proj-lavoro', section_id: S, updated_at: now },
    { id: 'task-old01a', title: 'T1a', project_id: 'proj-lavoro', parent_id: 'task-old001', updated_at: now },
    { id: 'task-old002', title: 'T2', project_id: 'proj-lavoro', section_id: S, status: 'done', updated_at: now },
    { id: 'task-fuori1', title: 'Fuori', project_id: 'proj-lavoro', deps: ['task-old001', 'task-old002', 'task-perm01'], updated_at: now }] } });
  const r = await KA('/api/v1/sections/' + S, { method: 'DELETE' });
  assert.deepEqual([r.status, r.json], [200, { ok: true }]);
  assert.equal(rawSec(S).deleted, 1);
  assert.deepEqual(['task-old001', 'task-old01a', 'task-old002'].map((id) => rawTask(id).deleted), [1, 1, 1]);
  assert.deepEqual(JSON.parse(rawTask('task-fuori1').deps), ['task-perm01']);
  assert.equal((await KA('/api/v1/sections/' + S)).status, 404);
  // il sync lo manda ai dispositivi come eliminato
  assert.equal((await pull(B)).sections.find((x) => x.id === S).deleted, 1);
});

test('API v1: section_id sui task (col non c\'è più), filtro ?section_id e 400', async () => {
  const S = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Revisione 2', config: { rules: { priority: 2 } } } })).json.section.id;
  const S2 = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Plain' } })).json.section.id;
  const other = (await KA('/api/v1/sections', { body: { project_id: 'proj-altro001', name: 'Altrove' } })).json.section.id;
  let r = await KA('/api/v1/tasks', { body: { project_id: 'proj-lavoro', title: 'Contratto', section_id: S } });
  assert.equal(r.status, 201);
  assert.equal(r.json.task.section_id, S);
  assert.equal(r.json.task.priority, 2);          // regola d'ingresso su creazione
  assert.ok(!('col' in r.json.task));
  const T = r.json.task.id;
  r = await KA('/api/v1/tasks', { body: { project_id: 'proj-lavoro', title: 'Esplicito', section_id: S, priority: 3 } });
  assert.equal(r.json.task.priority, 3);          // l'attributo scritto prevale
  // senza project_id vale quello della sezione
  r = await KA('/api/v1/tasks', { body: { title: 'Solo sezione', section_id: S2 } });
  assert.equal(r.json.task.project_id, 'proj-lavoro');
  // 400: inesistente, di altro progetto, con parent_id, archiviata, eliminata
  const bad = (body) => KA('/api/v1/tasks', { body: { project_id: 'proj-lavoro', title: 'X', ...body } });
  assert.equal((await bad({ section_id: 'nonesiste' })).status, 400);
  assert.equal((await bad({ section_id: other })).status, 400);
  assert.equal((await bad({ section_id: S, parent_id: T })).status, 400);
  const arch = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Archiviata' } })).json.section.id;
  await KA(`/api/v1/sections/${arch}/archive`, { method: 'POST' });
  assert.equal((await bad({ section_id: arch })).status, 400);
  const dead = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Morta' } })).json.section.id;
  await KA('/api/v1/sections/' + dead, { method: 'DELETE' });
  assert.equal((await bad({ section_id: dead })).status, 400);
  assert.equal((await KA('/api/v1/tasks/' + T, { method: 'PATCH', body: { section_id: other } })).status, 400);
  // filtro
  const inS = await KA('/api/v1/tasks?section_id=' + S);
  assert.ok(inS.json.tasks.length >= 2 && inS.json.tasks.every((t) => t.section_id === S));
  const none = await KA('/api/v1/tasks?section_id=none');
  assert.ok(none.json.tasks.length > 0 && none.json.tasks.every((t) => t.section_id === null));
  // PATCH: sposto in «Senza sezione», un sottotask non ha sezione, cambiare progetto la azzera
  r = await KA('/api/v1/tasks/' + T, { method: 'PATCH', body: { section_id: null } });
  assert.equal(r.json.task.section_id, null);
  r = await KA('/api/v1/tasks/' + T, { method: 'PATCH', body: { section_id: S } });
  assert.equal(r.json.task.section_id, S);
  r = await KA('/api/v1/tasks/' + T, { method: 'PATCH', body: { project_id: 'proj-casa01' } });
  assert.deepEqual([r.json.task.project_id, r.json.task.section_id], ['proj-casa01', null]);
});

test('B3 sez. 4: spostare R in S2 (priorità 1, doing, sottotask fatti) aggiorna R e chiude A; i task di A restano senza sezione', async () => {
  const S1 = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Origine' } })).json.section.id;
  const S2 = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Destinazione',
    config: { rules: { priority: 1, status: 'doing', subsDone: true, subs: ['Controlla'] } } } })).json.section.id;
  await A('/api/sync', { body: { order: 1, since: 0, tasks: [
    { id: 'task-rrrr001', title: 'R', project_id: 'proj-lavoro', section_id: S1, updated_at: now },
    { id: 'task-aaaa001', title: 'A', project_id: 'proj-lavoro', parent_id: 'task-rrrr001', updated_at: now }] } });
  const r = await KA('/api/v1/tasks/task-rrrr001', { method: 'PATCH', body: { section_id: S2 } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.json.task.section_id, r.json.task.priority, r.json.task.status], [S2, 1, 'doing']);
  const a = rawTask('task-aaaa001');
  assert.deepEqual([a.status, a.section_id], ['done', null]);
  const kids = db.raw.prepare("SELECT title FROM tasks WHERE parent_id = 'task-rrrr001' AND deleted = 0 ORDER BY title").all().map((x) => x.title);
  assert.deepEqual(kids, ['A', 'Controlla']);
  // lo stesso ingresso due volte non ripete i sottotask
  await KA('/api/v1/tasks/task-rrrr001', { method: 'PATCH', body: { section_id: S1 } });
  await KA('/api/v1/tasks/task-rrrr001', { method: 'PATCH', body: { section_id: S2 } });
  assert.equal(db.raw.prepare("SELECT COUNT(*) AS n FROM tasks WHERE parent_id = 'task-rrrr001' AND deleted = 0").get().n, 2);
});

test('API v1: testo con /sezione esistente crea il task nella sezione, quella che non esiste resta nel titolo', async () => {
  await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Fatture2', config: { rules: { priority: 1 } } } });
  let r = await KA('/api/v1/tasks', { body: { text: 'Invia ricevuta #Lavoro /Fatture2 p2' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.task.title, 'Invia ricevuta');
  assert.equal(r.json.task.project_id, 'proj-lavoro');
  assert.ok(r.json.task.section_id);
  assert.equal(r.json.task.priority, 2);
  r = await KA('/api/v1/tasks', { body: { text: 'Seconda ricevuta #Lavoro /Fatture2 p4 %casa ogni! 3 giorni feriali' } });
  assert.equal(r.status, 201);
  assert.deepEqual([r.json.task.title, r.json.task.priority, r.json.task.labels, r.json.task.repeat_from, r.json.task.repeat_step],
    ['Seconda ricevuta', 0, ['casa'], 'completion', 3]);
  r = await KA('/api/v1/tasks', { body: { text: 'Test #Lavoro /SezInesistente' } });
  assert.equal(r.json.task.title, 'Test /SezInesistente');
  assert.equal(r.json.task.section_id, null);
  const n = db.raw.prepare("SELECT COUNT(*) AS n FROM sections WHERE name = 'SezInesistente'").get().n;
  assert.equal(n, 0);
});

test('spostare una sezione in un altro progetto: permessi su entrambi, limite, task e sottotask seguono, assegnati filtrati, chi non vede P2 la perde', async () => {
  // Anna: P1 = Lavoro (con Bruno, Carla), P2 = Altro (solo Anna)
  const S = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Da spostare', config: { rules: { assign: { to: [uid('bruno'), uid('anna')], add: true } } } } })).json.section.id;
  await B('/api/sync', { body: { order: 1, since: 0, tasks: [
    { id: 'task-s1rrr01', title: 'R', project_id: 'proj-lavoro', section_id: S, assignees: [uid('bruno'), uid('anna')], updated_at: now },
    { id: 'task-s1aaa01', title: 'A', project_id: 'proj-lavoro', parent_id: 'task-s1rrr01', updated_at: now }] } });
  const before = await pull(B);
  assert.ok(before.sections.some((x) => x.id === S));
  // Bruno non vede Altro: 404; Carla è read: 403
  assert.equal((await KB('/api/v1/sections/' + S, { method: 'PATCH', body: { project_id: 'proj-altro001' } })).status, 404);
  assert.equal((await KC('/api/v1/sections/' + S, { method: 'PATCH', body: { project_id: 'proj-altro001' } })).status, 403);
  const since = before.rev;
  const r = await KA('/api/v1/sections/' + S, { method: 'PATCH', body: { project_id: 'proj-altro001' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.section.project_id, 'proj-altro001');
  const R = rawTask('task-s1rrr01'), A1 = rawTask('task-s1aaa01');
  assert.deepEqual([R.project_id, R.section_id, A1.project_id, A1.parent_id, A1.section_id], ['proj-altro001', S, 'proj-altro001', 'task-s1rrr01', null]);
  assert.equal(R.user_id, uid('anna'));                                  // era di Bruno, che non vede Casa: va al proprietario
  assert.deepEqual(JSON.parse(R.assignees), [uid('anna')]);              // assegnati filtrati
  assert.deepEqual(JSON.parse(rawSec(S).config).rules.assign.to, [uid('anna')]);
  // Bruno riceve cancellati sezione e task; Anna li vede in Altro
  const gone = await pull(B, since);
  assert.equal(gone.sections.find((x) => x.id === S).deleted, 1);
  assert.equal(gone.tasks.find((x) => x.id === 'task-s1rrr01').deleted, 1);
  assert.ok((await pull(A)).sections.find((x) => x.id === S && x.project_id === 'proj-altro001'));
  // verso un progetto pieno: 400
  const fullPid = 'proj-libri1';
  const free = 20 - (await KA('/api/v1/sections?project_id=' + fullPid)).json.sections.length;
  for (let i = 0; i < free; i++) await KA('/api/v1/sections', { body: { project_id: fullPid, name: 'P' + i } });
  assert.equal((await KA('/api/v1/sections/' + S, { method: 'PATCH', body: { project_id: fullPid } })).status, 400);
});

test('eliminare un progetto elimina a cascata sottoprogetti, sezioni e task; gli eventi restano senza progetto; chi li vedeva riceve i cancellati', async () => {
  await A('/api/sync', { body: { order: 1, since: 0, projects: [{ id: 'proj-padre01', name: 'Padre', updated_at: now }, { id: 'proj-figlio01', name: 'Figlio', parent_id: 'proj-padre01', updated_at: now }],
    sections: [sec('sez-pad0001', 'proj-padre01', 'S padre', 1), sec('sez-fig0001', 'proj-figlio01', 'S figlio', 1)],
    tasks: [{ id: 'task-pad001', title: 'P', project_id: 'proj-padre01', section_id: 'sez-pad0001', updated_at: now },
      { id: 'task-fig001', title: 'F', project_id: 'proj-figlio01', section_id: 'sez-fig0001', deps: ['task-pad001'], updated_at: now },
      { id: 'task-out001', title: 'Fuori', project_id: 'proj-casa01', deps: ['task-fig001', 'task-perm01'], updated_at: now }] } });
  await A('/api/sync', { body: { order: 1, since: 0, events: [{ id: 'evnt-pad001', title: 'Riunione', project_id: 'proj-padre01', start_date: '2026-12-20', updated_at: now }] } });
  db.shareProject(uid('anna'), 'proj-padre01', uid('bruno'), 'write');
  const since = (await pull(B)).rev;
  await A('/api/sync', { body: { order: 1, since: 0, projects: [{ id: 'proj-padre01', name: 'Padre', deleted: 1, updated_at: now + 10, _base: { id: 'proj-padre01', name: 'Padre' } }] } });
  assert.deepEqual(['proj-padre01', 'proj-figlio01'].map((id) => db.raw.prepare('SELECT deleted FROM projects WHERE id = ?').get(id).deleted), [1, 1]);
  assert.deepEqual(['sez-pad0001', 'sez-fig0001'].map((id) => rawSec(id).deleted), [1, 1]);
  assert.deepEqual(['task-pad001', 'task-fig001'].map((id) => rawTask(id).deleted), [1, 1]);
  assert.equal(rawTask('task-out001').deleted, 0);
  assert.deepEqual(JSON.parse(rawTask('task-out001').deps), ['task-perm01']);
  const ev = db.raw.prepare('SELECT * FROM events WHERE id = ?').get('evnt-pad001');
  assert.deepEqual([ev.project_id, ev.deleted], [null, 0]);
  // Bruno (membro del padre) riceve i cancellati, anche del sottoprogetto
  const g = await pull(B, since);
  assert.equal(g.tasks.find((x) => x.id === 'task-fig001').deleted, 1);
  assert.equal(g.sections.find((x) => x.id === 'sez-fig0001').deleted, 1);
  assert.ok(g.projects.some((x) => x.id === 'proj-figlio01' && x.deleted));
  assert.ok(g.events.some((x) => x.id === 'evnt-pad001'));
  // un'app vecchia che sposta i task in In arrivo prima di eliminare il progetto non li perde
  await A('/api/sync', { body: { order: 1, since: 0, projects: [{ id: 'proj-vecchio1', name: 'Vecchio', updated_at: now }], tasks: [{ id: 'task-vec001', title: 'V', project_id: 'proj-vecchio1', updated_at: now }, { id: 'task-vec002', title: 'W', project_id: 'proj-vecchio1', updated_at: now }] } });
  await A('/api/sync', { body: { order: 1, since: 0, projects: [{ id: 'proj-vecchio1', name: 'Vecchio', deleted: 1, updated_at: now + 10, _base: { id: 'proj-vecchio1', name: 'Vecchio' } }],
    tasks: [{ id: 'task-vec001', title: 'V', project_id: null, updated_at: now + 10, _base: { id: 'task-vec001', title: 'V', project_id: 'proj-vecchio1' } }] } });
  assert.equal(rawTask('task-vec001').deleted, 0);
  assert.equal(rawTask('task-vec002').deleted, 1);
});

test('eliminare un utente: le sue sezioni nei progetti altrui passano al proprietario e non è più fra gli assegnati delle regole', async () => {
  db.createUser({ username: 'dario', password: 'password-lunga' });
  const D = uid('dario');
  db.shareProject(uid('anna'), 'proj-lavoro', D, 'write');
  const KD = asApi('dario');
  const mine = (await KD('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Di Dario' } })).json.section.id;
  const rule = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Assegna', config: { rules: { assign: { to: [D, uid('bruno')], add: false } } } } })).json.section.id;
  assert.equal(rawSec(mine).user_id, D);
  db.deleteUser(D);
  assert.equal(rawSec(mine).user_id, uid('anna'));
  assert.equal(rawSec(mine).deleted, 0);
  assert.deepEqual(JSON.parse(rawSec(rule).config).rules.assign.to, [uid('bruno')]);
  assert.ok((await pull(B)).sections.some((x) => x.id === rule));
});

test('purgeTombstones tocca anche le sezioni eliminate da tempo', () => {
  db.raw.prepare("UPDATE sections SET updated_at = 1 WHERE id = 'sez-fig0001'").run();
  db.purgeTombstones();
  assert.ok(!rawSec('sez-fig0001'));
});

test('compressione per utente: isolata fra utenti e dispositivi, anche in sola lettura, purge con la sezione', async () => {
  await A('/api/sync', { body: { order: 1, since: 0, sections: [sec('sez-comp001', 'proj-lavoro', 'Compressa', 40)] } });
  const A2 = asUser('anna');   // un altro dispositivo di Anna
  const t = Date.now();
  const w = await A('/api/sync', { body: { order: 1, since: 0, section_collapsed: [{ section_id: 'sez-comp001', collapsed: 1, updated_at: t }] } });
  assert.deepEqual(w.json.section_collapsed.map((x) => [x.section_id, x.collapsed]), [['sez-comp001', 1]]);
  assert.deepEqual((await pull(A2)).section_collapsed.map((x) => [x.section_id, x.collapsed]), [['sez-comp001', 1]]);
  assert.deepEqual((await pull(B)).section_collapsed, []);       // gli altri non la vedono
  // sola lettura (Carla): scrive solo il suo stato
  const c = await C('/api/sync', { body: { order: 1, since: 0, section_collapsed: [{ section_id: 'sez-comp001', collapsed: 1, updated_at: t }] } });
  assert.equal(c.json.section_collapsed.length, 1);
  assert.equal(rawSec('sez-comp001').name, 'Compressa');
  assert.deepEqual((await pull(A)).section_collapsed.length, 1);
  // vince l'ultima scrittura: una più vecchia non cancella
  await A('/api/sync', { body: { order: 1, since: 0, section_collapsed: [{ section_id: 'sez-comp001', collapsed: 0, updated_at: t - 1000 }] } });
  assert.equal((await pull(A)).section_collapsed[0].collapsed, 1);
  await A('/api/sync', { body: { order: 1, since: 0, section_collapsed: [{ section_id: 'sez-comp001', collapsed: 0, updated_at: t + 1000 }] } });
  assert.equal((await pull(A)).section_collapsed[0].collapsed, 0);
  // una sezione che non si vede non si comprime (Dario non è nel progetto)
  db.createUser({ username: 'dario2', password: 'password-lunga' });
  const D2 = asUser('dario2');
  assert.equal((await D2('/api/sync', { body: { order: 1, since: 0, section_collapsed: [{ section_id: 'sez-comp001', collapsed: 1, updated_at: t }] } })).json.section_collapsed.length, 0);
  // delta: solo i cambiati dopo since
  const rev = (await pull(A)).rev;
  assert.equal((await pull(A, rev)).section_collapsed.length, 0);
  // API v1: legge e scrive lo stato dell'utente del token
  const S = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Api', collapsed: true } })).json.section;
  assert.equal(S.collapsed, true);
  assert.equal((await KB('/api/v1/sections/' + S.id)).json.section.collapsed, false);
  assert.equal((await KC('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: true } })).json.section.collapsed, true);   // sola lettura: solo collapsed
  assert.equal((await KC('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: true, name: 'Hack' } })).status, 403);
  assert.equal((await KA('/api/v1/sections/' + S.id)).json.section.collapsed, true);
  assert.equal((await KA('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: false } })).json.section.collapsed, false);
  assert.equal((await KA('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: 'x' } })).status, 400);
  assert.equal((await KA('/api/v1/sections')).json.sections.find((x) => x.id === S.id).collapsed, false);
  // un PATCH rifiutato non salva nemmeno collapsed (403 sola lettura, 400 nome vuoto)
  await KA('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: false } });
  assert.equal((await KC('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: true, name: 'Hack' } })).status, 403);
  assert.equal((await KA('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: true, name: '' } })).status, 400);
  assert.equal(db.isSectionCollapsed(uid('anna'), S.id), false);
  // eliminata la sezione, lo stato resta (Annulla lo ritrova) e sparisce con la sezione al purge
  await KC('/api/v1/sections/' + S.id, { method: 'PATCH', body: { collapsed: true } });
  await KA('/api/v1/sections/' + S.id, { method: 'DELETE' });
  const nCol = () => db.raw.prepare('SELECT COUNT(*) AS n FROM section_collapsed WHERE section_id = ?').get(S.id).n;
  assert.equal(nCol() > 0, true);
  db.raw.prepare('UPDATE sections SET updated_at = 1 WHERE id = ?').run(S.id);
  db.purgeTombstones();
  assert.equal(nCol(), 0);
});

test('sync: spostare una sezione dove non si scrive viene rimandata com\'era (resend); una nuova in un progetto in sola lettura non nasce', async () => {
  const s0 = sec('sez-resend01', 'proj-lavoro', 'Resta', 41);
  await A('/api/sync', { body: { order: 1, since: 0, sections: [s0] } });
  // Bruno (write su Lavoro) non scrive su Altro (di Anna, non condiviso)
  const r = await B('/api/sync', { body: { order: 1, since: 0, sections: [{ ...s0, project_id: 'proj-altro001', updated_at: now + 500, _base: s0 }] } });
  assert.equal(r.json.sections.find((x) => x.id === 'sez-resend01').project_id, 'proj-lavoro');
  assert.equal(rawSec('sez-resend01').project_id, 'proj-lavoro');
  const n = await C('/api/sync', { body: { order: 1, since: 0, sections: [sec('sez-ro-nuova1', 'proj-lavoro', 'No', 42)] } });
  assert.equal(n.status, 200);
  assert.ok(!rawSec('sez-ro-nuova1'));
});

test('import Todoist: restituisce anche le sezioni, attive e archiviate (fetch simulato)', async () => {
  const real = global.fetch;
  global.fetch = async (url, opts) => {
    const u = new URL(String(url));
    if (u.hostname !== 'api.todoist.com') return real(url, opts);
    const what = u.pathname.replace('/api/v1/', '');
    const data = { projects: [{ id: 'p1', name: 'P' }], tasks: [{ id: 't1', content: 'T', section_id: 's1' }],
      sections: [{ id: 's1', name: 'Attiva', project_id: 'p1', is_collapsed: true }], 'sections/archived': [{ id: 's2', name: 'Vecchia', project_id: 'p1', is_archived: true }] }[what];
    return new Response(JSON.stringify({ results: data, next_cursor: null }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const r = await A('/api/import/todoist', { body: { token: 'a'.repeat(40) } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.sections.map((x) => x.id).sort(), ['s1', 's2']);
    assert.equal(r.json.sections.find((x) => x.id === 's2').is_archived, true);
    assert.equal(r.json.tasks.length, 1);
  } finally { global.fetch = real; }
});

test('deleteUser: rules.assign.to malformato non solleva', () => {
  const D = db.createUser({ username: 'dario3', password: 'password-lunga' }).id;
  db.raw.prepare("INSERT INTO sections (id, user_id, project_id, name, position, config, created_at, updated_at, rev) VALUES ('sez-malf001', ?, 'proj-altro001', 'M', 1, ?, 1, 1, 1)").run(uid('anna'), '{"rules":{"assign":{"to":"x"}}}');
  assert.doesNotThrow(() => db.deleteUser(D));
});

test('regola di stato cambiata (API v1): i task della sezione e i loro discendenti si allineano; explicit: status todo non è esplicito', async () => {
  const S = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'Allinea' } })).json.section.id;
  await A('/api/sync', { body: { order: 1, since: 0, tasks: [
    { id: 'task-all0001', title: 'R', project_id: 'proj-lavoro', section_id: S, status: 'todo', updated_at: now },
    { id: 'task-all0002', title: 'K', project_id: 'proj-lavoro', parent_id: 'task-all0001', status: 'todo', updated_at: now }] } });
  assert.equal((await KA('/api/v1/sections/' + S, { method: 'PATCH', body: { config: { rules: { status: 'done' } } } })).status, 200);
  assert.deepEqual([rawTask('task-all0001').status, rawTask('task-all0002').status], ['done', 'done']);
  // status: 'todo' scritto da chi crea non vince sulla regola «doing»
  const D = (await KA('/api/v1/sections', { body: { project_id: 'proj-lavoro', name: 'In corso', config: { rules: { status: 'doing' } } } })).json.section.id;
  const t = await KA('/api/v1/tasks', { body: { title: 'Nuovo', project_id: 'proj-lavoro', section_id: D, status: 'todo' } });
  assert.equal(t.json.task.status, 'doing');
  const M = require('../public/js/model.js');
  assert.deepEqual(M.explicitFields({ status: 'todo', priority: 0, labels: [], due_date: '2026-12-20' }), ['due_date', 'due_time']);
  assert.deepEqual(M.alignStatus({ id: 'a', status: 'doing' }, 'doing', []), []);
});

test('sync: la stessa config scritta con le chiavi in un altro ordine (migrazione 6) non è un conflitto', async () => {
  const migrata = '{"limit":3,"pull":"","rules":{"priority":1,"status":"todo"}}';
  db.raw.prepare("INSERT INTO sections (id, user_id, project_id, name, position, config, created_at, updated_at, rev) VALUES ('sez-ordine01', ?, 'proj-altro001', 'In verifica', 9, ?, 1, 1, 1)").run(uid('anna'), migrata);
  const riga = { id: 'sez-ordine01', project_id: 'proj-altro001', name: 'In verifica', position: 9, created_at: 1 };
  const manda = (priority, updated_at) => A('/api/sync', { body: { order: 1, since: 0, sections: [{ ...riga, config: { limit: 3, pull: '', rules: { status: 'todo', priority } }, updated_at,
    _base: { ...riga, config: {}, updated_at: 1 } }] } });
  assert.deepEqual((await manda(1, now)).json.conflicts, []);
  assert.deepEqual(JSON.parse(rawSec('sez-ordine01').config), JSON.parse(migrata));
  // Una config davvero diversa resta un conflitto.
  assert.deepEqual((await manda(2, now + 1000)).json.conflicts.map((c) => [c.kind, c.field]), [['sections', 'config']]);
});
