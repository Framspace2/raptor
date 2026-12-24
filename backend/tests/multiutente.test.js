// Più utenti, come Vikunja: permessi per condivisione, team, task assegnati,
// eventi nei progetti, eliminazione utenti, inviti.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-mu-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');

let server, base;
before(async () => {
  push.init();
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client() {
  let cookie = '';
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, {
      method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
function linkClient(token, password) {
  return async (p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { 'X-Link': token, ...(password ? { 'X-Link-Password': password } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
async function login(username) {
  const c = client();
  const r = await c('/api/login', { body: { username, password: 'password-lunga' } });
  assert.equal(r.status, 200, username);
  return c;
}
const pull = async (c, since = 0) => (await c('/api/sync', { body: { since } })).json;
let anna, bruno, carla, dario, A, B, C, D;
const now = Date.now();

test('preparazione: quattro utenti', async () => {
  const s = client();
  await s('/api/setup', { body: { username: 'anna', password: 'password-lunga' } });
  for (const u of ['bruno', 'carla', 'dario']) db.createUser({ username: u, password: 'password-lunga' });
  [anna, bruno, carla, dario] = ['anna', 'bruno', 'carla', 'dario'].map((u) => db.getUserByUsername(u).id);
  A = await login('anna'); B = await login('bruno'); C = await login('carla'); D = await login('dario');
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'mu-proj-1', name: 'Cantiere', updated_at: now }],
    tasks: [{ id: 'mu-task-1', title: 'Ordina pezzi', project_id: 'mu-proj-1', updated_at: now }] } });
});

test('sola lettura: vede ma non cambia, e il server rimanda la versione giusta', async () => {
  let r = await A('/api/projects/mu-proj-1/members', { body: { username: 'bruno', role: 'read' } });
  assert.equal(r.json.members[0].role, 'read');
  let s = await pull(B);
  assert.equal(s.projects.find((p) => p.id === 'mu-proj-1').role, 'read');
  assert.ok(s.tasks.some((t) => t.id === 'mu-task-1'));
  r = await B('/api/sync', { body: { since: s.rev, tasks: [{ id: 'mu-task-1', title: 'hack', project_id: 'mu-proj-1', updated_at: now + 10 },
    { id: 'mu-task-2', title: 'Nuovo', project_id: 'mu-proj-1', updated_at: now + 10 }] } });
  assert.equal(r.json.tasks.find((t) => t.id === 'mu-task-1').title, 'Ordina pezzi');
  // il task nuovo non entra nel progetto: resta di Bruno, nel suo In arrivo
  assert.equal(r.json.tasks.find((t) => t.id === 'mu-task-2').project_id, db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(bruno).id);
  // non può condividere
  assert.equal((await B('/api/projects/mu-proj-1/members', { body: { username: 'carla' } })).status, 404);
});

test('scrittura e admin: chi è admin gestisce la condivisione e rinomina', async () => {
  let r = await A(`/api/projects/mu-proj-1/members/${bruno}`, { method: 'PATCH', body: { role: 'write' } });
  assert.equal(r.json.members[0].role, 'write');
  let s = await pull(B);
  await B('/api/sync', { body: { since: s.rev, tasks: [{ id: 'mu-task-1', title: 'Ordina pezzi!', project_id: 'mu-proj-1', updated_at: now + 20 }],
    projects: [{ id: 'mu-proj-1', name: 'Rinominato', updated_at: now + 20 }] } });
  s = await pull(A);
  assert.equal(s.tasks.find((t) => t.id === 'mu-task-1').title, 'Ordina pezzi!');
  assert.equal(s.projects.find((p) => p.id === 'mu-proj-1').name, 'Cantiere'); // write non rinomina
  await A(`/api/projects/mu-proj-1/members/${bruno}`, { method: 'PATCH', body: { role: 'admin' } });
  s = await pull(B);
  await B('/api/sync', { body: { since: s.rev, projects: [{ id: 'mu-proj-1', name: 'Cantiere Nord', updated_at: now + 30 }] } });
  assert.equal((await pull(A)).projects.find((p) => p.id === 'mu-proj-1').name, 'Cantiere Nord');
  r = await B('/api/projects/mu-proj-1/members', { body: { username: 'carla', role: 'read' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.canManage, true);
  await B(`/api/projects/mu-proj-1/members/${carla}`, { method: 'DELETE' });
  assert.ok(!(await pull(C)).projects.some((p) => p.id === 'mu-proj-1' && !p.deleted));
});

test('team: i membri di oggi e quelli nuovi ricevono il progetto, chi esce lo perde', async () => {
  let r = await C('/api/teams', { body: { name: 'Officina' } });
  const tid = r.json.team.id;
  assert.equal(r.json.members[0].is_admin, 1);
  await C(`/api/teams/${tid}/members`, { body: { username: 'dario' } });
  // Dario non è admin del team: non aggiunge
  assert.equal((await D(`/api/teams/${tid}/members`, { body: { username: 'bruno' } })).status, 404);
  // Anna non è nel team: da proprietaria lo può aggiungere solo se lo vede (è admin del server)
  r = await A('/api/projects/mu-proj-1/teams', { body: { teamId: tid, role: 'write' } });
  assert.equal(r.json.teams[0].name, 'Officina');
  let sd = await pull(D);
  assert.equal(sd.projects.find((p) => p.id === 'mu-proj-1').role, 'write');
  assert.ok(sd.projects.find((p) => p.id === 'mu-proj-1').people.some((p) => p.id === dario));
  // un membro nuovo del team lo riceve subito
  const e = db.createUser({ username: 'elena', password: 'password-lunga' });
  await C(`/api/teams/${tid}/members`, { body: { username: 'elena' } });
  const E = await login('elena');
  assert.ok((await pull(E)).tasks.some((t) => t.id === 'mu-task-1'));
  // Dario esce dal team: perde progetto e task
  const since = sd.rev;
  await D(`/api/teams/${tid}/members/${dario}`, { method: 'DELETE' });
  sd = await pull(D, since);
  assert.equal(sd.projects.find((p) => p.id === 'mu-proj-1').deleted, 1);
  assert.equal(sd.tasks.find((t) => t.id === 'mu-task-1').deleted, 1);
  // l'ultimo admin non può uscire
  assert.equal((await C(`/api/teams/${tid}/members/${carla}`, { method: 'DELETE' })).status, 400);
  db.deleteUser(e.id);
});

test('assegnati: solo a chi vede il progetto, e la persona è avvisata', async () => {
  const sent = [];
  const orig = push.sendToUser;
  push.sendToUser = async (u, p) => { sent.push([u, p.title]); return 0; };
  try {
    const s = await pull(A);
    const r = await A('/api/sync', { body: { since: s.rev, tasks: [{ id: 'mu-task-1', title: 'Ordina pezzi!', project_id: 'mu-proj-1', assignees: [bruno, dario, 999], updated_at: now + 40 }] } });
    assert.deepEqual(r.json.tasks.find((t) => t.id === 'mu-task-1').assignees, [bruno]);
    assert.deepEqual(sent, [[bruno, 'anna ti ha assegnato un task']]);
  } finally { push.sendToUser = orig; }
});

test('eventi in un progetto condiviso: li vede chi vede il progetto', async () => {
  await A('/api/sync', { body: { since: 0, events: [{ id: 'mu-event-1', title: 'Riunione', project_id: 'mu-proj-1', start_date: '2026-12-20', updated_at: now },
    { id: 'mu-event-2', title: 'Dentista', start_date: '2026-12-21', updated_at: now }] } });
  let s = await pull(B);
  assert.ok(s.events.some((e) => e.id === 'mu-event-1'));
  assert.ok(!s.events.some((e) => e.id === 'mu-event-2'));
  await B('/api/sync', { body: { since: s.rev, events: [{ id: 'mu-event-1', title: 'Riunione spostata', project_id: 'mu-proj-1', start_date: '2026-12-22', updated_at: now + 50 }] } });
  assert.equal((await pull(A)).events.find((e) => e.id === 'mu-event-1').start_date, '2026-12-22');
});

test('eliminare un utente: il progetto condiviso passa a un membro', async () => {
  const F = db.createUser({ username: 'franco', password: 'password-lunga' });
  const Fc = await login('franco');
  await Fc('/api/sync', { body: { since: 0, projects: [{ id: 'mu-proj-2', name: 'Di Franco', updated_at: now }, { id: 'mu-proj-3', name: 'Privato', updated_at: now }],
    tasks: [{ id: 'mu-task-5', title: 'Comune', project_id: 'mu-proj-2', updated_at: now }, { id: 'mu-task-6', title: 'Suo', project_id: 'mu-proj-3', updated_at: now }] } });
  await Fc('/api/projects/mu-proj-2/members', { body: { username: 'dario', role: 'write' } });
  await Fc('/api/projects/mu-proj-1/members', { body: { username: 'carla' } }); // non è suo: rifiutato
  assert.equal((await A(`/api/admin/users/${anna}`, { method: 'DELETE' })).status, 400);
  assert.equal((await A(`/api/admin/users/${F.id}`, { method: 'DELETE' })).json.ok, true);
  const s = await pull(D);
  const p = s.projects.find((x) => x.id === 'mu-proj-2');
  assert.equal(p.role, 'owner');
  assert.ok(s.tasks.some((t) => t.id === 'mu-task-5'));
  assert.equal(db.getUser(F.id), undefined);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE id = ?').get('mu-task-6').n, 0);
});

test('commenti: chi scrive commenta, chi legge no; gli altri sono avvisati', async () => {
  const sent = [];
  const orig = push.sendToUser;
  push.sendToUser = async (u, p) => { sent.push([u, p.title]); return 0; };
  try {
    let r = await B('/api/tasks/mu-task-1/comments', { body: { body: 'Pezzi ordinati' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.comments[0].author, 'bruno');
    assert.ok(sent.some(([u]) => u === anna));
    assert.ok(!sent.some(([u]) => u === bruno));
    // Gina non vede il progetto
    db.createUser({ username: 'gina', password: 'password-lunga' });
    const G = await login('gina');
    assert.deepEqual((await G('/api/tasks/mu-task-1/comments')).json.comments, []);
    assert.equal((await G('/api/tasks/mu-task-1/comments', { body: { body: 'x' } })).status, 404);
    // solo l'autore modifica; il proprietario del progetto può cancellare
    const id = r.json.comment.id;
    assert.equal((await A(`/api/comments/${id}`, { method: 'PATCH', body: { body: 'hack' } })).status, 404);
    assert.equal((await B(`/api/comments/${id}`, { method: 'PATCH', body: { body: 'Pezzi ordinati ieri' } })).json.comments[0].body, 'Pezzi ordinati ieri');
    assert.equal((await A(`/api/comments/${id}`, { method: 'DELETE' })).json.comments.length, 0);
  } finally { push.sendToUser = orig; }
});

test('storico: chi ha fatto cosa nei progetti condivisi', async () => {
  const r = await A('/api/tasks/mu-task-1/activity');
  const acts = r.json.activity.map((a) => `${a.who}:${a.action}`);
  // creato prima della condivisione: lo storico parte da quando il progetto è condiviso
  assert.ok(acts.includes('bruno:edited'));
  assert.ok(acts.includes('bruno:commented'));
  const ed = r.json.activity.find((a) => a.action === 'edited' && a.detail.some((d) => d.f === 'assignees'));
  assert.equal(ed.detail.find((d) => d.f === 'assignees').v, 'bruno');
  assert.deepEqual((await (await login('gina'))('/api/tasks/mu-task-1/activity')).json.activity, []);
});

test('link di condivisione: sola lettura, scrittura, password, revoca', async () => {
  assert.equal((await C('/api/projects/mu-proj-1/links', { body: { role: 'read' } })).status, 400);
  let r = await A('/api/projects/mu-proj-1/links', { body: { role: 'read', name: 'Cliente' } });
  const ro = r.json.url.split('#')[1];
  const L = linkClient(ro);
  r = await L('/api/link');
  assert.equal(r.json.project.name, 'Cantiere Nord');
  assert.ok(r.json.tasks.some((t) => t.id === 'mu-task-1'));
  assert.ok(!('user_id' in r.json.tasks[0]));
  assert.equal((await L('/api/link/tasks', { body: { title: 'hack' } })).status, 403);
  assert.equal((await linkClient('x'.repeat(32))('/api/link')).status, 404);
  // con password e scrittura
  r = await A('/api/projects/mu-proj-1/links', { body: { role: 'write', name: 'Fornitore', password: 'segreta-lunga' } });
  const rw = r.json.url.split('#')[1];
  assert.equal((await linkClient(rw)('/api/link')).json.password, true);
  assert.equal((await linkClient(rw, 'sbagliata')('/api/link')).status, 401);
  const W = linkClient(rw, 'segreta-lunga');
  r = await W('/api/link/tasks', { body: { title: 'Consegna materiale' } });
  const nt = r.json.tasks.find((t) => t.title === 'Consegna materiale');
  assert.ok(nt);
  r = await W(`/api/link/tasks/${nt.id}`, { method: 'PATCH', body: { status: 'done' } });
  assert.equal(r.json.tasks.find((t) => t.id === nt.id).status, 'done');
  assert.equal((await W('/api/link/tasks/mu-task-6', { method: 'PATCH', body: { status: 'done' } })).status, 404); // fuori dal progetto
  r = await W(`/api/link/tasks/${nt.id}/comments`, { body: { body: 'Consegnato' } });
  assert.equal(r.json.comments[0].author, 'Fornitore (link)');
  const act = (await A(`/api/tasks/${nt.id}/activity`)).json.activity.map((a) => a.who);
  assert.ok(act.includes('Fornitore (link)'));
  assert.ok((await pull(A)).tasks.some((t) => t.id === nt.id));
  // revoca
  const links = (await A('/api/projects/mu-proj-1/links')).json.links;
  assert.equal(links.length, 2);
  await A(`/api/projects/mu-proj-1/links/${links[1].id}`, { method: 'DELETE' });
  assert.equal((await W('/api/link')).status, 404);
  // Bruno (admin) crea un link; perde il permesso admin: il link smette di andare
  r = await B('/api/projects/mu-proj-1/links', { body: {} });
  const bl = linkClient(r.json.url.split('#')[1]);
  assert.equal((await bl('/api/link')).status, 200);
  await A(`/api/projects/mu-proj-1/members/${bruno}`, { method: 'PATCH', body: { role: 'write' } });
  assert.equal((await bl('/api/link')).status, 404);
  await A(`/api/projects/mu-proj-1/members/${bruno}`, { method: 'PATCH', body: { role: 'admin' } });
});

test('notifiche via mail: indirizzo solo dopo la conferma, preferenze', async () => {
  let r = await B('/api/me/notify');
  assert.equal(r.json.smtp, false);
  assert.equal((await B('/api/me/email', { body: { email: 'bruno@example.com' } })).status, 400); // niente SMTP
  const token = db.requestEmail(bruno, 'bruno@example.com');
  assert.equal(db.mailFor(bruno, 'assign'), null);
  r = await B('/api/me/notify', { method: 'PUT', body: { assign: true, comment: false } });
  assert.equal(r.json.assign, true);
  assert.equal(db.mailFor(bruno, 'assign'), null); // non ancora confermato
  const res = await fetch(`${base}/email/conferma/${token}`, { redirect: 'manual' });
  assert.equal(res.headers.get('location'), '/?email=ok');
  assert.equal(db.mailFor(bruno, 'assign'), 'bruno@example.com');
  assert.equal(db.mailFor(bruno, 'comment'), null);
  assert.equal((await fetch(`${base}/email/conferma/${token}`, { redirect: 'manual' })).headers.get('location'), '/?email=scaduto');
});

test('calendario: con l\'interruttore anche assegnati ed eventi condivisi', async () => {
  const rows = () => db.calendarRows(bruno);
  assert.ok(!rows().tasks.some((t) => t.id === 'mu-task-1'));
  assert.ok(!rows().events.some((e) => e.id === 'mu-event-1'));
  await B('/api/me/notify', { method: 'PUT', body: { calShared: true } });
  assert.ok(rows().tasks.some((t) => t.id === 'mu-task-1')); // assegnato a Bruno
  assert.ok(rows().events.some((e) => e.id === 'mu-event-1'));
  assert.ok(!rows().events.some((e) => e.id === 'mu-event-2')); // privato di Anna
});

test('Kanban: regola «assegna a» e @nome nella barra', () => {
  const M2 = require('../public/js/model.js');
  const rules = M2.cleanRules({ assign: { to: [2, '3', -1], add: false } });
  assert.deepEqual(rules.assign, { to: [2, 3], add: false });
  assert.deepEqual(M2.entryPatch({ assignees: [5] }, rules, '2026-12-10').assignees, [2, 3]);
  const add = { assign: { to: [2], add: true } };
  assert.deepEqual(M2.entryPatch({ assignees: [5] }, add, '2026-12-10').assignees, [5, 2]);
  assert.equal(M2.entryPatch({ assignees: [2] }, add, '2026-12-10').assignees, undefined);
  assert.deepEqual(M2.entryPatch({ assignees: [2] }, M2.cleanRules({ assign: { to: [] } }), '2026-12-10').assignees, []);
  assert.equal(M2.describeRules({ config: { rules } }, { 2: 'Luca', 3: 'Sara' })[0], 'assegna a Luca, Sara');
  const P = require('../public/js/parse.js');
  const people = [{ id: 1, name: 'Marco Ranzato', username: 'marco' }, { id: 2, name: 'Luca Bianchi', username: 'luca' }];
  const r = P.parse('domani chiama mario@ditta.it @luca @io', { people, me: 1, projects: [] });
  assert.deepEqual(r.assignees, [2, 1]);
  assert.equal(r.title, 'Chiama mario@ditta.it');
  assert.deepEqual(P.parse('ciao @nessuno', { people }).assignees, []);
});

test('inviti: link valido una volta sola', async () => {
  let r = await A('/api/admin/invites', { body: { email: 'nuovo@example.com' } });
  assert.equal(r.json.sent, false);
  const token = r.json.url.split('invito=')[1];
  assert.equal(r.json.invites.length, 1);
  assert.equal((await B('/api/admin/invites', { body: {} })).status, 403);
  const n = client();
  assert.equal((await n(`/api/invite/${token}`)).json.email, 'nuovo@example.com');
  r = await n(`/api/invite/${token}`, { body: { username: 'nuovo', password: 'password-lunga' } });
  assert.equal(r.json.user.username, 'nuovo');
  assert.equal((await n('/api/me')).json.user.username, 'nuovo');
  assert.equal((await client()(`/api/invite/${token}`, { body: { username: 'altro', password: 'password-lunga' } })).status, 400);
});

test('sottoprogetti: chi vede il padre vede i figli, regole su genitore e cicli', async () => {
  const t = now + 1000;
  let r = await A('/api/sync', { body: { since: 0, projects: [
    { id: 'sp-madre', name: 'Casa', updated_at: t },
    { id: 'sp-figlio', name: 'Bagno', parent_id: 'sp-madre', updated_at: t },
    { id: 'sp-nipote', name: 'Doccia', parent_id: 'sp-figlio', updated_at: t }],
  tasks: [{ id: 'sp-task-1', title: 'Silicone', project_id: 'sp-nipote', updated_at: t }] } });
  assert.equal(r.json.projects.find((p) => p.id === 'sp-nipote').parent_id, 'sp-figlio');
  // nessun ciclo: la madre non può finire dentro alla nipote
  r = await A('/api/sync', { body: { since: 0, projects: [{ id: 'sp-madre', name: 'Casa', parent_id: 'sp-nipote', updated_at: t + 1 }] } });
  assert.equal(r.json.projects.find((p) => p.id === 'sp-madre').parent_id, null);
  // condivido solo la madre: Dario vede tutta la famiglia, con lo stesso ruolo
  await A('/api/projects/sp-madre/members', { body: { username: 'dario', role: 'write' } });
  let s = await pull(D);
  for (const id of ['sp-madre', 'sp-figlio', 'sp-nipote']) assert.ok(s.projects.some((p) => p.id === id && !p.deleted), id);
  assert.ok(s.tasks.some((x) => x.id === 'sp-task-1'));
  await D('/api/sync', { body: { since: s.rev, tasks: [{ id: 'sp-task-1', title: 'Silicone nuovo', project_id: 'sp-nipote', updated_at: t + 5 }] } });
  assert.equal((await pull(A)).tasks.find((x) => x.id === 'sp-task-1').title, 'Silicone nuovo');
  // chi non vede un progetto non ci appende figli
  r = await C('/api/sync', { body: { since: 0, projects: [{ id: 'sp-intruso', name: 'X', parent_id: 'sp-madre', updated_at: t }] } });
  assert.equal(r.json.projects.find((p) => p.id === 'sp-intruso').parent_id, null);
  // il figlio esce dalla madre: Dario lo perde
  s = await pull(D);
  await A('/api/sync', { body: { since: 0, projects: [{ id: 'sp-figlio', name: 'Bagno', parent_id: null, updated_at: t + 10 }] } });
  const s2 = await pull(D, s.rev);
  assert.ok(s2.projects.some((p) => p.id === 'sp-figlio' && p.deleted));
  assert.ok(s2.projects.some((p) => p.id === 'sp-nipote' && p.deleted));
  assert.ok(!(await pull(D)).tasks.some((x) => x.id === 'sp-task-1' && !x.deleted));
});

test('sottoprogetti: #madre#figlio nella barra', () => {
  const P = require('../public/js/parse.js');
  const projects = [{ id: 'p1', name: 'Casa', parent_id: null }, { id: 'p2', name: 'Bagno', parent_id: 'p1' }, { id: 'p3', name: 'Bagno', parent_id: null }];
  let r = P.parse('pulire #casa#bagno', { projects });
  assert.equal(r.project_id, 'p2');
  assert.equal(r.title, 'Pulire');
  r = P.parse('pulire #casa#cucina#forno', { projects, newProjects: true });
  assert.equal(r.project_id, null);
  assert.equal(r.project_parent_id, 'p1');
  assert.deepEqual(r.project_missing, ['Cucina', 'Forno']);
  r = P.parse('pulire #orto#serra', { projects, newProjects: true });
  assert.equal(r.project_parent_id, null);
  assert.deepEqual(r.project_missing, ['Orto', 'Serra']);
});

test('menzioni: @nome nei commenti avvisa chi vede il task, gli altri no', async () => {
  await A('/api/sync', { body: { since: 0, tasks: [{ id: 'mention-1', title: 'Piastrelle', project_id: 'sp-madre', updated_at: Date.now() }] } });
  const sent = [];
  const orig = push.sendToUser;
  push.sendToUser = async (u, p) => { sent.push([u, p.title]); return 0; };
  try {
    const r = await A('/api/tasks/mention-1/comments', { body: { body: 'Ciao @dario, guarda. @gina no, mail: x@dario.it' } });
    assert.equal(r.status, 200);
    assert.deepEqual(sent, [[dario, 'anna ti ha citato in «Piastrelle»']]);
    assert.deepEqual(db.mentioned('mention-1', '@Dario. @anna @nessuno'), [dario, anna]);
  } finally { push.sendToUser = orig; }
});

test('riepilogo del mattino: una volta al giorno, solo a chi lo vuole e se c\'è qualcosa', async () => {
  const digest = require('../digest');
  const day = '2026-12-10';
  await A('/api/sync', { body: { since: 0, tasks: [
    { id: 'digest-late', title: 'Bollette', due_date: '2026-12-01', updated_at: Date.now() },
    { id: 'digest-today', title: 'Chiamata', due_date: day, due_time: '09:30', project_id: 'sp-madre', assignees: [dario], updated_at: Date.now() },
    { id: 'digest-other', title: 'Non mio', due_date: day, project_id: 'sp-madre', assignees: [anna], updated_at: Date.now() }] } });
  let d = digest.build(db, dario, day);
  assert.deepEqual(d.today, ['Chiamata (09:30) · Casa']);
  assert.ok(!d.late.length);
  d = digest.build(db, anna, day);
  assert.ok(d.late[0].startsWith('Bollette'));
  assert.deepEqual(d.today, ['Non mio · Casa']);
  const mailer = { enabled: () => true, sent: [], async sendNotice(to, m) { this.sent.push([to, m.subject]); } };
  db.raw.prepare("UPDATE users SET email = 'dario@example.com', notify = '{\"digest\":true}' WHERE id = ?").run(dario);
  const at = new Date(2026, 11, 10, 8, 0);
  assert.equal(await digest.run(db, mailer, '', new Date(2026, 11, 10, 5, 0)), 0); // troppo presto
  assert.equal(await digest.run(db, mailer, '', at), 1);
  assert.equal(await digest.run(db, mailer, '', at), 0); // già mandato oggi
  assert.equal(mailer.sent[0][0], 'dario@example.com');
  assert.match(mailer.sent[0][1], /1 per oggi/);
});

test('etichette: si salvano pulite, le vede chi vede il task, regole delle colonne', async () => {
  const r = await A('/api/sync', { body: { since: 0, tasks: [{ id: 'label-task-1', title: 'Fattura', project_id: 'sp-madre',
    labels: ['Urgente', 'urgente', ' cliente ', 'x'.repeat(60), 3, ''], updated_at: Date.now() }] } });
  assert.deepEqual(r.json.tasks.find((t) => t.id === 'label-task-1').labels, ['Urgente', 'cliente', 'x'.repeat(40)]);
  assert.deepEqual((await pull(D)).tasks.find((t) => t.id === 'label-task-1').labels, ['Urgente', 'cliente', 'x'.repeat(40)]);
  const P = require('../public/js/parse.js');
  const p = P.parse('manda preventivo *Cliente *nuova domani', { labels: ['cliente'] });
  assert.deepEqual(p.labels, ['cliente', 'nuova']);
  assert.equal(p.title, 'Manda preventivo');
  assert.deepEqual(P.parse('conto 2*3', {}).labels, []);
  const M3 = require('../public/js/model.js');
  const rules = M3.cleanRules({ labels: { add: ['chiuso'], remove: ['Urgente'] } });
  assert.deepEqual(M3.entryPatch({ labels: ['urgente', 'cliente'] }, rules, '2026-12-10').labels, ['cliente', 'chiuso']);
});

test('modelli di progetto: pronti, salvati per sé o per tutti, date spostate', async () => {
  const T = require('../public/js/templates.js');
  let n = 0;
  const uuid = () => 'tpl-' + String(n++).padStart(6, '0');
  const r = T.instantiate(T.BUILTIN.find((x) => x.id === 'sprint'), { name: 'Sprint 7', start: '2026-12-14', uuid });
  assert.equal(r.project.name, 'Sprint 7');
  assert.equal(r.sections.length, 4);
  assert.ok(r.sections.every((c) => c.project_id === r.project.id));
  const plan = r.tasks.find((t) => t.title === 'Pianificazione dello sprint');
  assert.equal(plan.due_date, '2026-12-14');
  assert.equal(r.tasks.filter((t) => t.parent_id === plan.id).length, 3);
  assert.equal(r.tasks.find((t) => t.title === 'Demo').due_date, '2026-12-27');
  // dal progetto al modello: giorni dalla prima data, assegnazioni tolte dalle regole
  const back = T.fromProject(r.project, r.tasks, '2026-12-10', 'Mio sprint', [{ id: 'x', project_id: r.project.id, name: 'X', position: 1, config: { rules: { assign: { to: [1], add: false } } } }]);
  assert.equal(back.tasks[0].day, 0);
  assert.ok(!back.sections[0].config.rules.assign);
  // sul server
  let s = await A('/api/templates', { body: { data: back, shared: false } });
  assert.equal(s.status, 200);
  const mine = s.json.template.id;
  assert.equal((await B('/api/templates')).json.templates.length, 0);
  s = await A('/api/templates', { body: { data: { ...back, name: 'Per tutti' }, shared: true } });
  const pub = s.json.template.id;
  assert.deepEqual((await B('/api/templates')).json.templates.map((t) => [t.name, t.mine, t.by]), [['Per tutti', false, 'anna']]);
  assert.equal((await B(`/api/templates/${pub}`, { method: 'DELETE' })).status, 404);
  assert.equal((await A('/api/templates', { body: { data: { name: '' } } })).status, 400);
  assert.equal((await A(`/api/templates/${mine}`, { method: 'DELETE' })).json.templates.length, 1);
});

test('chiavi API: solo /api/v1, lettura o scrittura, revoca; stessi permessi dell\'app', async () => {
  let r = await D('/api/keys', { body: { name: 'Script', scope: 'read' } });
  const ro = r.json.token;
  assert.match(ro, /^rk_/);
  r = await D('/api/keys', { body: { name: 'Automazione', scope: 'write', days: 30 } });
  const rw = r.json.token;
  assert.equal(r.json.keys.length, 2);
  assert.ok(!JSON.stringify(r.json.keys).includes('rk_'));
  const call = async (tok, p, { method, body } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
  assert.equal((await call(ro, '/api/v1/me')).json.username, 'dario');
  assert.equal((await call(ro, '/api/sync', { body: { since: 0 } })).status, 403);   // fuori da /api/v1
  assert.equal((await call(ro, '/api/keys')).status, 403);
  assert.equal((await call(ro, '/api/v1/tasks', { body: { title: 'x' } })).status, 403); // sola lettura
  assert.equal((await call('rk_falsa', '/api/v1/me')).status, 401);
  // vede i task dei progetti condivisi (Casa con i figli rimasti)
  const list = (await call(ro, '/api/v1/tasks?project_id=sp-madre')).json.tasks.map((t) => t.id);
  assert.ok(list.includes('label-task-1'));
  assert.ok(!(await call(ro, '/api/v1/tasks')).json.tasks.some((t) => t.id === 'mu-task-1')); // non condiviso con Dario
  // scrive con il testo come nell'app
  r = await call(rw, '/api/v1/tasks', { body: { text: 'domani chiama il fornitore #casa *urgente !1' } });
  assert.equal(r.status, 201);
  assert.equal(r.json.task.title, 'Chiama il fornitore');
  assert.equal(r.json.task.project_id, 'sp-madre');
  assert.deepEqual(r.json.task.labels, ['urgente']);
  const id = r.json.task.id;
  assert.equal((await call(rw, `/api/v1/tasks/${id}`, { method: 'PATCH', body: { priority: 2 } })).json.task.priority, 2);
  assert.equal((await call(rw, `/api/v1/tasks/${id}/done`, { body: {} })).json.task.status, 'done');
  assert.equal((await call(rw, '/api/v1/tasks/mu-task-1', { method: 'PATCH', body: { title: 'hack' } })).status, 404);
  assert.equal((await call(rw, `/api/v1/tasks/${id}/comments`, { body: { body: 'Fatto via API' } })).status, 201);
  // promemoria: l'ora la calcola il server (sennò non avvisa nessuno), e segue la data
  r = await call(rw, '/api/v1/tasks', { body: { text: 'domani alle 9 chiama il geometra avvisami 30 min prima' } });
  const rid = r.json.task.id;
  const remindAt = () => db.raw.prepare('SELECT remind_at FROM tasks WHERE id = ?').get(rid).remind_at;
  const at = (ymd, hm) => { const d = M.parseYmd(ymd); const [h, m] = hm.split(':').map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };
  assert.equal(remindAt(), at(r.json.task.due_date, '09:00') - 30 * 60000);
  await call(rw, `/api/v1/tasks/${rid}`, { method: 'PATCH', body: { due_date: '2031-03-04', due_time: '15:00' } });
  assert.equal(remindAt(), at('2031-03-04', '15:00') - 30 * 60000);
  await call(rw, `/api/v1/tasks/${rid}`, { method: 'PATCH', body: { title: 'Chiama il geometra Rossi' } });
  assert.equal(remindAt(), at('2031-03-04', '15:00') - 30 * 60000);
  // revoca
  const kid = (await D('/api/keys')).json.keys.find((k) => k.scope === 'write').id;
  await D(`/api/keys/${kid}`, { method: 'DELETE' });
  assert.equal((await call(rw, '/api/v1/me')).status, 401);
});

test('webhook: solo chi gestisce il progetto, eventi, firma, indirizzi interni vietati', async () => {
  const W = require('../webhooks');
  assert.equal((await D('/api/projects/sp-madre/webhooks')).status, 404); // Dario scrive ma non gestisce
  assert.equal((await A('/api/projects/sp-madre/webhooks', { body: { url: 'ftp://x', events: ['task.created'] } })).status, 400);
  assert.equal((await A('/api/projects/sp-madre/webhooks', { body: { url: 'https://hooks.example.com/x', events: [] } })).status, 400);
  const r = await A('/api/projects/sp-madre/webhooks', { body: { url: 'https://hooks.example.com/raptor', events: ['task.created', 'comment.created'] } });
  assert.equal(r.status, 200);
  assert.ok(r.json.secret.length > 20);
  assert.ok(!JSON.stringify(r.json.webhooks).includes(r.json.secret));
  // i cambiamenti arrivano a chi ascolta, anche dai sottoprogetti
  const seen = [];
  db.onChange((ev) => seen.push(ev.event));
  assert.equal(db.webhooksFor('sp-madre', 'task.created').length, 1);
  assert.equal(db.webhooksFor('sp-madre', 'task.done').length, 0);
  await A('/api/sync', { body: { since: 0, tasks: [{ id: 'hook-task-1', title: 'Nuovo', project_id: 'sp-madre', updated_at: Date.now() }] } });
  assert.deepEqual(seen, ['task.created']);
  db.onChange(null);
  // indirizzi interni: mai loopback e metadati; reti private solo se permesse
  for (const ip of ['127.0.0.1', '169.254.169.254', '::1', '0.0.0.0', '::ffff:127.0.0.1']) assert.equal(W.ipKind(ip), 'blocked', ip);
  assert.equal(W.ipKind('192.168.1.10'), 'private');
  assert.equal(W.ipKind('93.184.216.34'), 'public');
  assert.equal((await W.post('http://127.0.0.1:9/x', 's', 'ping', {})).status, 'indirizzo non permesso');
  assert.equal((await W.post('http://localhost:9/x', 's', 'ping', {})).status, 'indirizzo non permesso');
  assert.equal(W.sign('k', '{}'), 'sha256=' + require('crypto').createHmac('sha256', 'k').update('{}').digest('hex'));
});

test('dati anagrafici: profilo personale e modifica da admin', async () => {
  // Profilo: nome, cognome, nome visualizzato (vuoto = «Nome Cognome»).
  let r = await B('/api/me/profile', { method: 'PUT', body: { firstName: ' Bruno ', lastName: 'Rossi', displayName: '' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.displayName, 'Bruno Rossi');
  assert.equal(r.json.user.firstName, 'Bruno');
  // dal profilo username ed email non cambiano
  const prima = db.getUser(bruno).email;
  r = await B('/api/me/profile', { method: 'PUT', body: { username: 'hack', email: 'x@y.it', displayName: 'Bru' } });
  assert.equal(r.json.user.username, 'bruno');
  assert.equal(r.json.user.email, prima);
  assert.equal(r.json.user.displayName, 'Bru');
  r = await B('/api/me/profile', { method: 'PUT', body: { lastName: '<script>' } });
  assert.equal(r.status, 400);
  // solo admin sulla modifica altrui
  r = await B(`/api/admin/users/${carla}`, { method: 'PUT', body: { firstName: 'X' } });
  assert.equal(r.status, 403);
  // admin: username sbagliato corretto, email già confermata
  r = await A(`/api/admin/users/${carla}`, { method: 'PUT', body: { username: 'carla.verdi', firstName: 'Carla', lastName: 'Verdi', displayName: '', email: 'Carla@Esempio.it' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.username, 'carla.verdi');
  assert.equal(r.json.user.displayName, 'Carla Verdi');
  assert.equal(r.json.user.email, 'carla@esempio.it');
  const c2 = client();
  assert.equal((await c2('/api/login', { body: { username: 'carla.verdi', password: 'password-lunga' } })).status, 200);
  assert.equal((await C('/api/me')).json.user.username, 'carla.verdi');
  // username già usato o non valido
  assert.equal((await A(`/api/admin/users/${carla}`, { method: 'PUT', body: { username: 'Dario' } })).status, 400);
  assert.equal((await A(`/api/admin/users/${carla}`, { method: 'PUT', body: { username: 'a b' } })).status, 400);
  assert.equal((await A('/api/admin/users/99999', { method: 'PUT', body: { firstName: 'X' } })).status, 404);
  // SSO: lo username non si tocca
  const sso = db.createUser({ username: 'sso.user', source: 'oidc' });
  assert.equal((await A(`/api/admin/users/${sso.id}`, { method: 'PUT', body: { username: 'altro' } })).status, 400);
  assert.equal((await A(`/api/admin/users/${sso.id}`, { method: 'PUT', body: { username: 'sso.user', lastName: 'Bianchi' } })).status, 200);
  // l'elenco admin mostra i nuovi campi
  const list = (await A('/api/admin/users')).json.users;
  assert.equal(list.find((u) => u.id === carla).last_name, 'Verdi');
  // nuovo utente con anagrafica ed email
  r = await A('/api/admin/users', { body: { username: 'elena', password: 'password-lunga', firstName: 'Elena', lastName: 'Neri', email: 'elena@esempio.it' } });
  assert.equal(r.json.user.displayName, 'Elena Neri');
  assert.equal(r.json.user.email, 'elena@esempio.it');
  db.updateUser(carla, { username: 'carla' }, { admin: true });
});
