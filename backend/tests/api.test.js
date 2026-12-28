// Test delle API: avvio su DB temporaneo, setup, login, sync, promemoria.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
process.env.RAPTOR_VERSIONE = 'v0.9.0';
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
  return async (p, { method, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method: method || (body ? 'POST' : 'GET'), redirect: 'manual',
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json, res };
  };
}

const uid = () => M.uuid();

test('primo avvio: setup crea l\'admin, poi non si ripete', async () => {
  const c = client();
  let r = await c('/api/auth/config');
  assert.equal(r.json.needsSetup, true);
  r = await c('/api/me');
  assert.equal(r.status, 401);
  r = await c('/api/setup', { body: { username: 'marco', password: 'corta' } });
  assert.equal(r.status, 400);
  r = await c('/api/setup', { body: { username: 'marco', password: 'password-lunga' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.isAdmin, true);
  r = await c('/api/me');
  assert.equal(r.json.user.username, 'marco');
  assert.equal(r.json.device, null);
  assert.equal(r.json.version, '0.9.0');
  r = await client()('/api/setup', { body: { username: 'altro', password: 'password-lunga' } });
  assert.equal(r.status, 409);
});

test('versione del server anche per un dispositivo collegato', async () => {
  const c = client();
  const login = await c('/api/devices/login', {
    body: { username: 'marco', password: 'password-lunga', name: 'Telefono' },
  });
  assert.equal(login.status, 200);
  const r = await c('/api/me', { headers: { Authorization: 'Bearer ' + login.json.token } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.username, 'marco');
  assert.equal(r.json.device.name, 'Telefono');
  assert.ok(r.json.device.id);
  assert.equal(r.json.version, '0.9.0');
});

test('login errato e corretto', async () => {
  const c = client();
  assert.equal((await c('/api/login', { body: { username: 'marco', password: 'sbagliata' } })).status, 401);
  assert.equal((await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } })).status, 200);
});

test('sync: push, pull incrementale, vince il più recente, isolamento tra utenti', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const p = { id: uid(), name: 'Lavoro', color: '#2f6f9f', updated_at: 1000 };
  const t = { id: uid(), title: 'Backup NAS', project_id: p.id, status: 'todo', due_date: '2026-12-05', due_time: '21:00', remind: 'notify', remind_offset: 0, remind_at: 5000, updated_at: 1000 };
  let r = await c('/api/sync', { body: { since: 0, tasks: [t], projects: [p] } });
  assert.equal(r.json.applied, 2);
  assert.equal(r.json.tasks.length, 1);
  const rev = r.json.rev;

  r = await c('/api/sync?since=' + rev);
  assert.equal(r.json.tasks.length, 0);

  // modifica più vecchia: ignorata
  r = await c('/api/sync', { body: { since: rev, tasks: [{ ...t, title: 'vecchio', updated_at: 500 }] } });
  assert.equal(r.json.applied, 0);
  // modifica fatta offline con orologio "vecchio" ma più recente della riga: arriva comunque agli altri
  r = await c('/api/sync', { body: { since: rev, tasks: [{ ...t, title: 'Verifica backup NAS', updated_at: 2000 }] } });
  assert.equal(r.json.applied, 1);
  assert.equal(r.json.tasks[0].title, 'Verifica backup NAS');

  // un altro utente non vede e non può sovrascrivere
  db.createUser({ username: 'ospite', password: 'password-lunga' });
  const o = client();
  await o('/api/login', { body: { username: 'ospite', password: 'password-lunga' } });
  r = await o('/api/sync?since=0');
  assert.equal(r.json.tasks.length, 0);
  r = await o('/api/sync', { body: { since: 0, tasks: [{ ...t, title: 'rubato', updated_at: 99999 }] } });
  assert.equal(r.json.applied, 0);
  r = await c('/api/sync?since=0');
  assert.equal(r.json.tasks[0].title, 'Verifica backup NAS');
});

test('token del dispositivo: login, sync con Bearer e CORS per l\'app', async () => {
  const c = client();
  let r = await c('/api/devices/login', { body: { username: 'marco', password: 'password-lunga', name: 'Pixel' } });
  assert.equal(r.status, 200);
  const token = r.json.token;
  r = await c('/api/sync?since=0', { headers: { Authorization: 'Bearer ' + token, Origin: 'https://appassets.androidplatform.net' } });
  assert.equal(r.status, 200);
  assert.equal(r.res.headers.get('access-control-allow-origin'), 'https://appassets.androidplatform.net');
  assert.ok(r.json.tasks.length >= 1);
  r = await c('/api/sync', { headers: { Authorization: 'Bearer nonvalido' } });
  assert.equal(r.status, 401);
});

test('CORS per l\'app: ammesse tutte le intestazioni che l\'interfaccia manda, e solo dalla sua origine', async () => {
  // Dal codice dell'interfaccia: una nuova che manca nel server si vede qui, non nella WebView.
  const js = path.join(__dirname, '../public/js'), sent = new Set();
  for (const f of fs.readdirSync(js)) {
    const src = fs.readFileSync(path.join(js, f), 'utf8');
    for (const m of src.matchAll(/'([A-Z][A-Za-z]*(?:-[A-Z][A-Za-z]*)+)'\s*:|headers\.([A-Z]\w*) =/g)) sent.add((m[1] || m[2]).toLowerCase());
  }
  for (const h of ['authorization', 'content-type', 'x-filename']) assert.ok(sent.has(h), `${h} non trovata: la ricerca non legge più il codice`);
  const ask = (origin) => fetch(base + '/api/tasks/un-task-1/attachments', { method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': [...sent].sort().join(',') } });
  let r = await ask('https://appassets.androidplatform.net');
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), 'https://appassets.androidplatform.net');
  const allowed = r.headers.get('access-control-allow-headers').toLowerCase().split(/\s*,\s*/);
  assert.deepEqual([...sent].filter((h) => !allowed.includes(h)), []);
  r = await ask('https://altro.esempio');
  assert.deepEqual([...r.headers.keys()].filter((h) => h.startsWith('access-control-')), []);
});

test('promemoria: lo scheduler segna inviato e non ripete; spostarlo lo riarma', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const id = uid();
  const now = Date.now();
  await c('/api/sync', { body: { since: 0, tasks: [{ id, title: 'Sveglia test', remind: 'alarm', remind_at: now - 1000, updated_at: now }] } });
  assert.ok(db.dueReminders(Date.now()).some((a) => a.task.id === id));
  await push.tick();
  assert.ok(!db.dueReminders(Date.now()).some((a) => a.task.id === id));
  // snooze dall'azione della notifica
  const r = await c(`/api/tasks/${id}/snooze`, { body: { minutes: 10 } });
  assert.equal(r.status, 200);
  assert.ok(r.json.task.remind_at > Date.now() + 9 * 60000);
  assert.equal(r.json.task.reminded_at, null);
});

test('fatto dalla notifica: un task ricorrente passa alla prossima scadenza', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const id = uid();
  const today = M.today();
  await c('/api/sync', { body: { since: 0, tasks: [{ id, title: 'Ogni giorno', due_date: today, due_time: '08:00', repeat: 'daily', remind: 'notify', remind_at: M.computeRemindAt({ due_date: today, due_time: '08:00', remind: 'notify' }), updated_at: Date.now() }] } });
  const r = await c(`/api/tasks/${id}/done`, { body: {} });
  assert.equal(r.json.task.status, 'todo');
  assert.equal(r.json.task.due_date, M.addDays(today, 1));
  const once = uid();
  await c('/api/sync', { body: { since: 0, tasks: [{ id: once, title: 'Una volta', updated_at: Date.now() }] } });
  const r2 = await c(`/api/tasks/${once}/done`, { body: {} });
  assert.equal(r2.json.task.status, 'done');
});

test('sottotask: parent_id va e torna; fatto dalla notifica chiude anche i sottotask', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const parent = uid(), a = uid(), b = uid(), now = Date.now();
  let r = await c('/api/sync', { body: { since: 0, tasks: [
    { id: parent, title: 'Trasloco ufficio', updated_at: now },
    { id: a, parent_id: parent, title: 'Staccare i PC', updated_at: now },
    { id: b, parent_id: parent, title: 'Etichette cavi', status: 'done', completed_at: now, updated_at: now },
    { id: uid(), parent_id: 'non valido!', title: 'Padre sbagliato', updated_at: now },
  ] } });
  const got = Object.fromEntries(r.json.tasks.map((t) => [t.id, t]));
  assert.equal(got[a].parent_id, parent);
  assert.equal(got[parent].parent_id, null);
  assert.equal(r.json.tasks.find((t) => t.title === 'Padre sbagliato').parent_id, null);
  r = await c(`/api/tasks/${parent}/done`, { body: {} });
  assert.equal(r.json.task.status, 'done');
  r = await c('/api/sync');
  const after = Object.fromEntries(r.json.tasks.map((t) => [t.id, t]));
  assert.equal(after[a].status, 'done');
  assert.equal(after[b].completed_at, now);
});

test('model: sottotask quando il padre è fatto', () => {
  const kids = [{ id: 'k1', status: 'todo' }, { id: 'k2', status: 'done' }];
  assert.deepEqual(M.childrenAfterDone({ repeat: 'none' }, kids, 5), [{ id: 'k1', status: 'done', completed_at: 5 }]);
  assert.deepEqual(M.childrenAfterDone({ repeat: 'weekly' }, kids, 5), [{ id: 'k2', status: 'todo', completed_at: null }]);
});

test('push: iscrizione accettata solo con endpoint https', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  let r = await c('/api/push/key');
  assert.ok(r.json.key.length > 40);
  r = await c('/api/push/subscribe', { body: { subscription: { endpoint: 'http://evil', keys: { p256dh: 'a', auth: 'b' } } } });
  assert.equal(r.status, 400);
});

test('model: ricorrenze e orario del promemoria', () => {
  assert.equal(M.nextDue('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(M.nextDue('2026-12-04', 'weekdays'), '2026-12-07'); // venerdì → lunedì
  assert.equal(M.nextDue('2026-12-05', 'weekly'), '2026-12-12');
  const at = M.computeRemindAt({ due_date: '2026-12-05', due_time: '18:30', remind: 'alarm', remind_offset: 10 });
  const d = new Date(at);
  assert.equal(`${d.getHours()}:${d.getMinutes()}`, '18:20');
  assert.equal(M.computeRemindAt({ due_date: '2026-12-05', remind: 'none' }), null);
  assert.equal(new Date(M.computeRemindAt({ due_date: '2026-12-05', remind: 'notify' })).getHours(), 9);
});

test('pagine: senza sessione la home porta al login', async () => {
  const r = await client()('/');
  assert.equal(r.status, 302);
  assert.match(r.res.headers.get('location'), /login\.html/);
});

test('model: ogni N e priorità salvata', () => {
  assert.equal(M.nextDue('2026-01-01', 'every:2:week'), '2026-01-15');
  assert.equal(M.nextDue('2026-01-31', 'every:3:month'), '2026-04-30');
  assert.equal(M.repeatLabel('every:2:week'), 'Ogni 2 settimane');
  assert.equal(M.nextAfterDone({ repeat: 'every:3:day', due_date: M.today() }).due_date, M.addDays(M.today(), 3));
  const t = db.cleanTask({ id: 'abcdefgh1', repeat: 'every:2:week', priority: 1, time_spent: 1500 });
  assert.equal(t.repeat, 'FREQ=WEEKLY;INTERVAL=2');
  assert.equal(t.priority, 1);
  assert.equal(t.time_spent, 1500);
  assert.equal(db.cleanTask({ id: 'abcdefgh1', repeat: 'every:0:week', priority: 7 }).repeat, 'none');
});

test('calendario ICS: link segreto, solo task aperti con data', async () => {
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  await c('/api/sync', { body: { since: 0, tasks: [
    { id: 'ics-task-1', title: 'Riunione, con virgola', due_date: '2026-12-10', due_time: '09:30', repeat: 'every:2:week', priority: 1, updated_at: Date.now() },
    { id: 'ics-task-2', title: 'Senza data', updated_at: Date.now() },
    { id: 'ics-task-3', title: 'Già fatto', due_date: '2026-12-10', status: 'done', updated_at: Date.now() },
  ] } });
  let r = await c('/api/calendar');
  assert.equal(r.json.active, false);
  r = await c('/api/calendar', { body: {} });
  const url = new URL(r.json.url);
  assert.match(url.pathname, /^\/cal\/[\w-]+\.ics$/);
  const res = await fetch(base + url.pathname);
  assert.equal(res.status, 200);
  const txt = await res.text();
  assert.match(txt, /BEGIN:VCALENDAR/);
  assert.match(txt, /SUMMARY:p1 Riunione\\, con virgola/);
  assert.match(txt, /RRULE:FREQ=WEEKLY;INTERVAL=2/);
  assert.doesNotMatch(txt, /Senza data|Già fatto/);
  await c('/api/calendar', { method: 'DELETE' });
  assert.equal((await fetch(base + url.pathname)).status, 404);
  assert.equal((await fetch(base + '/cal/nonesiste-nonesiste.ics')).status, 404);
});

test('allegati: carica, elenca, scarica, elimina; altri utenti no', async () => {
  const login = async (u, p) => (await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: u, password: p }) })).headers.get('set-cookie').split(';')[0];
  const ck = await login('marco', 'password-lunga');
  const H = (extra = {}) => ({ Cookie: ck, ...extra });
  await fetch(base + '/api/sync', { method: 'POST', headers: H({ 'Content-Type': 'application/json' }), body: JSON.stringify({ since: 0, tasks: [{ id: 'att-task-1', title: 'Con file', updated_at: Date.now() }] }) });
  let r = await fetch(base + '/api/tasks/att-task-1/attachments', { method: 'POST', headers: H({ 'Content-Type': 'application/octet-stream', 'X-Mime': 'text/plain', 'X-Filename': encodeURIComponent('nota è.txt') }), body: 'ciao' });
  assert.equal(r.status, 200);
  const att = (await r.json()).attachment;
  assert.equal(att.name, 'nota è.txt');
  r = await fetch(base + '/api/tasks/att-task-1/attachments', { headers: H() });
  assert.equal((await r.json()).attachments.length, 1);
  r = await fetch(base + '/api/attachments/' + att.id, { headers: H() });
  assert.equal(await r.text(), 'ciao');
  assert.match(r.headers.get('content-security-policy'), /sandbox/);
  // task di un altro utente
  r = await fetch(base + '/api/tasks/non-mio-123/attachments', { method: 'POST', headers: H({ 'Content-Type': 'application/octet-stream' }), body: 'x' });
  assert.equal(r.status, 404);
  r = await fetch(base + '/api/attachments/' + att.id, { method: 'DELETE', headers: H() });
  assert.equal(r.status, 200);
  assert.equal((await fetch(base + '/api/attachments/' + att.id, { headers: H() })).status, 404);
});

test('import Todoist: CSV e ripetizioni', () => {
  const I = require('../public/js/importer.js');
  const csv = 'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,AUTHOR,RESPONSIBLE,DATE,DATE_LANG,TIMEZONE\n'
    + 'task,Chiama fornitore,"desc, con virgola",1,1,,,Dec 15 3pm,en,\ntask,Sotto,,1,2,,,,en,\nnote,una nota,,,,,,,,\ntask,Bolletta,,1,1,,,every 2 months,en,\n';
  const r = I.fromCsv(csv, 'Lavoro', { now: new Date(2026, 11, 6) });
  assert.equal(r.tasks.length, 3);
  assert.deepEqual([r.tasks[0].priority, r.tasks[0].due_date, r.tasks[0].due_time, r.tasks[0].notes], [1, '2026-12-15', '15:00', 'desc, con virgola']);
  assert.equal(r.tasks[1].parent, r.tasks[0].key);
  assert.equal(r.tasks[1].notes, 'una nota');
  assert.equal(r.tasks[2].repeat, 'FREQ=MONTHLY;INTERVAL=2');
  // Nel CSV 1 è la priorità più alta e 4 nessuna; le etichette stanno in fondo al contenuto.
  const e = I.fromCsv('TYPE,CONTENT,PRIORITY,INDENT\ntask,Spesa @casa %urgente,2,1\ntask,Scrivi a mario@posta.it,4,1\n', 'Lavoro');
  assert.deepEqual(e.tasks.map((t) => [t.title, t.labels, t.priority]), [['Spesa', ['casa', 'urgente'], 2], ['Scrivi a mario@posta.it', [], 0]]);
  const a = I.fromApi({ projects: [{ id: 'p1', name: 'Casa', color: 'red' }], tasks: [{ id: 't1', content: 'X', priority: 3, project_id: 'p1', due: { date: '2026-12-20T09:30:00', is_recurring: true, string: 'every week' } }] });
  assert.deepEqual([a.projects[0].color, a.tasks[0].priority, a.tasks[0].due_time, a.tasks[0].repeat], ['#db4035', 2, '09:30', 'FREQ=WEEKLY']);
});

test('progetto condiviso: il membro vede e modifica, poi lo perde', async () => {
  db.createUser({ username: 'collega', password: 'password-lunga' });
  const a = client(), b = client();
  await a('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  await b('/api/login', { body: { username: 'collega', password: 'password-lunga' } });
  const now = Date.now();
  await a('/api/sync', { body: { since: 0, projects: [{ id: 'shared-p1', name: 'Cantiere', updated_at: now }],
    tasks: [{ id: 'shared-t1', title: 'Ordina pezzi', project_id: 'shared-p1', updated_at: now }, { id: 'shared-t2', title: 'Privato', updated_at: now }] } });
  let r = await b('/api/sync', { body: { since: 0 } });
  assert.ok(!r.json.tasks.some((t) => t.id === 'shared-t1'));
  const since0 = r.json.rev;
  r = await b('/api/projects/shared-p1/members', { body: { username: 'marco' } });
  assert.equal(r.status, 404); // non è suo
  r = await a('/api/projects/shared-p1/members', { body: { username: 'collega' } });
  assert.equal(r.json.members[0].username, 'collega');
  r = await b('/api/sync', { body: { since: since0 } });
  assert.ok(r.json.tasks.some((t) => t.id === 'shared-t1'));
  assert.ok(!r.json.tasks.some((t) => t.id === 'shared-t2'));
  assert.equal(r.json.projects.find((p) => p.id === 'shared-p1').owner, 'marco');
  let since = r.json.rev;
  // il membro modifica e aggiunge
  await b('/api/sync', { body: { since, tasks: [{ id: 'shared-t1', title: 'Ordina pezzi (fatto)', project_id: 'shared-p1', status: 'done', updated_at: now + 10 },
    { id: 'shared-t3', title: 'Nuovo dal collega', project_id: 'shared-p1', updated_at: now + 10 }] } });
  r = await a('/api/sync', { body: { since: 0 } });
  assert.equal(r.json.tasks.find((t) => t.id === 'shared-t1').status, 'done');
  assert.ok(r.json.tasks.some((t) => t.id === 'shared-t3'));
  // non può toccare un task privato del proprietario né rinominare il progetto
  await b('/api/sync', { body: { since, tasks: [{ id: 'shared-t2', title: 'hack', updated_at: now + 20 }], projects: [{ id: 'shared-p1', name: 'hack', updated_at: now + 20 }] } });
  assert.equal(db.getTask(1, 'shared-t2').title, 'Privato');
  // il proprietario sposta un task fuori: il membro lo perde
  r = await b('/api/sync', { body: { since: 0 } });
  since = r.json.rev;
  await a('/api/sync', { body: { since: 0, tasks: [{ id: 'shared-t1', title: 'Ordina pezzi (fatto)', project_id: null, status: 'done', updated_at: now + 30 }] } });
  r = await b('/api/sync', { body: { since } });
  assert.equal(r.json.tasks.find((t) => t.id === 'shared-t1').deleted, 1);
  since = r.json.rev;
  // tolta la condivisione: progetto e task del proprietario spariscono
  const collega = db.getUserByUsername('collega');
  r = await a(`/api/projects/shared-p1/members/${collega.id}`, { method: 'DELETE' });
  assert.equal(r.json.members.length, 0);
  r = await b('/api/sync', { body: { since } });
  assert.equal(r.json.projects.find((p) => p.id === 'shared-p1').deleted, 1);
  // anche il task creato dal collega resta al progetto
  assert.equal(r.json.tasks.find((t) => t.id === 'shared-t3').deleted, 1);
});

test('task via email: mittente registrato, oggetto letto come la barra', async () => {
  const mail = require('../mail');
  const u = db.getUserByUsername('marco');
  assert.throws(() => mail.addSender(u.id, 'non-valido'));
  mail.addSender(u.id, 'Marco@Azienda.it');
  assert.deepEqual(mail.senders(u.id), ['marco@azienda.it']);
  const coll = db.getUserByUsername('collega');
  assert.throws(() => mail.addSender(coll.id, 'marco@azienda.it'), /altro utente/);
  const fake = { from: { value: [{ address: 'sconosciuto@x.it' }] }, subject: 'ciao', text: '' };
  assert.ok(mail.taskFromMail(fake).skipped);
  const r = mail.taskFromMail({ from: { value: [{ address: 'marco@azienda.it' }] }, subject: 'I: domani alle 9 chiama fornitore p1 %ufficio',
    text: 'Dettagli qui.\n\n> citato\n-- \nfirma', attachments: [{ filename: 'offerta.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF') }] }, { now: new Date() });
  assert.equal(r.task.title, 'Chiama fornitore');
  assert.equal(r.task.due_time, '09:00');
  assert.equal(r.task.priority, 1);
  assert.deepEqual(r.task.labels, ['ufficio']);
  assert.equal(r.task.notes, 'Dettagli qui.');
  assert.equal(r.files, 1);
  assert.equal(db.listAttachments(r.task.id)[0].name, 'offerta.pdf');
  const only = mail.taskFromMail({ from: { value: [{ address: 'marco@azienda.it' }] }, subject: 'venerdì alle 18', text: '' }, { now: new Date() });
  assert.equal(only.task.title, 'venerdì alle 18');
});

test('luogo del task: validato e restituito come oggetto', async () => {
  const t = db.cleanTask({ id: 'place-task-1', place: { name: 'Casa', lat: 45.4, lng: 11.1, radius: 10, on: 'leave' } });
  assert.deepEqual(JSON.parse(t.place), { name: 'Casa', lat: 45.4, lng: 11.1, radius: 50, on: 'leave' });
  assert.equal(db.cleanTask({ id: 'place-task-1', place: { name: 'x', lat: 200, lng: 0 } }).place, null);
  const c = client();
  await c('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const r = await c('/api/sync', { body: { since: 0, tasks: [{ id: 'place-task-1', title: 'Latte', place: { name: 'Casa', lat: 45.4, lng: 11.1 }, updated_at: Date.now() }] } });
  assert.equal(r.json.tasks.find((x) => x.id === 'place-task-1').place.name, 'Casa');
});

test('kanban: colonne pulite, posto del task, regole e raccolta', () => {
  const B = require('../public/js/board.js');
  assert.equal(B.clean(null), null);
  assert.equal(B.clean({ cols: [] }), null);
  const b = B.clean({ cols: [{ id: 'todo', name: ' Da fare ', status: 'todo' }, { id: 'todo', name: 'x'.repeat(80), status: 'boh', limit: 500, pull: 'late',
    rules: { due: 'tomorrow', priority: 1, remind: 'notify', subs: ['Controlla', '', 'Firma'], subsDone: true, hack: 1 } }, { id: 'ok', name: 'Fatto', status: 'done' }] });
  assert.equal(b.cols.length, 3);
  assert.equal(b.cols[0].name, 'Da fare');
  assert.notEqual(b.cols[1].id, 'todo');
  assert.equal(b.cols[1].name.length, 40);
  assert.equal(b.cols[1].status, 'todo');
  assert.equal(b.cols[1].limit, 99);
  assert.deepEqual(b.cols[1].rules, { due: 'tomorrow', priority: 1, remind: 'notify', subsDone: true, subs: ['Controlla', 'Firma'] });
  // Dopo le sezioni: lo stesso vecchio board dà la colonna di un task solo alla migrazione.
  const list = [
    { id: 'todo', status: 'todo' }, { id: 'rev', status: 'doing', pull: 'late', rules: { priority: 1 } },
    { id: 'doing', status: 'doing' }, { id: 'done', status: 'done' },
  ];
  assert.equal(B.colOf({ col: 'rev', status: 'doing' }, list).id, 'rev');
  assert.equal(B.colOf({ col: 'rev', status: 'done' }, list).id, 'done');
  assert.equal(B.colOf({ status: 'doing' }, list).id, 'doing');
  assert.equal(B.colOf({ status: 'doing' }, list.filter((c) => c.id !== 'doing')).id, 'rev');
  assert.equal(B.colOf({ status: 'done' }, [{ id: 'a', status: 'todo' }]), null);
});

test('sezioni: regole d\'ingresso e raccolta', () => {
  const M = require('../public/js/model.js');
  const t0 = '2026-03-10';
  const rev = { id: 'rev', config: { pull: 'late', rules: { priority: 1 } } };
  const sezioni = [{ id: 'a', config: { pull: '', rules: {} } }, rev];
  assert.deepEqual(M.entryPatch({ due_date: null, priority: 0, remind: 'none' }, { due: '+3', priority: 2, remind: 'alarm' }, t0), { due_date: '2026-03-13', priority: 2, remind: 'alarm' });
  assert.deepEqual(M.entryPatch({ due_date: null, remind: 'none' }, { remind: 'notify' }, t0), { remind: 'notify', due_date: t0 });
  assert.deepEqual(M.entryPatch({ due_date: t0, due_time: '09:00', priority: 2 }, { due: 'none', priority: 2 }, t0), { due_date: null, due_time: null });
  // raccolta: i task in ritardo vanno in «rev», una volta lì ci restano
  assert.equal(M.pullTarget({ status: 'todo', due_date: '2026-03-09' }, sezioni, t0).id, 'rev');
  assert.equal(M.pullTarget({ status: 'doing', section_id: 'rev', due_date: '2026-03-09' }, sezioni, t0), null);
  assert.equal(M.pullTarget({ status: 'todo', due_date: t0 }, sezioni, t0), null);
  assert.equal(M.pullTarget({ status: 'done', due_date: '2026-03-01' }, sezioni, t0), null);
});

test('board e col: il server non li scrive né li espone più (taglio netto), un\'app vecchia che li manda non rompe il sync', async () => {
  const a = client();
  await a('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const now = Date.now() + 100000;
  const board = { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'c4', name: 'Verifica', status: 'doing', rules: { priority: 1 } }, { id: 'done', name: 'Fatto', status: 'done' }] };
  const w = await a('/api/sync', { body: { since: 0, projects: [{ id: 'board-p1', name: 'Officina', board, updated_at: now }],
    tasks: [{ id: 'board-t1', title: 'Collaudo', project_id: 'board-p1', status: 'doing', col: 'c4', updated_at: now }, { id: 'board-t2', title: 'x', col: '../hack', updated_at: now }] } });
  assert.equal(w.status, 200);
  const r = await a('/api/sync', { body: { since: 0 } });
  const p = r.json.projects.find((x) => x.id === 'board-p1');
  assert.equal(p.name, 'Officina');
  assert.ok(!('board' in p));
  const t = r.json.tasks.find((x) => x.id === 'board-t1');
  assert.ok(!('col' in t));
  assert.equal(r.json.sections.find((x) => x.id === t.section_id)?.name, 'Verifica'); // la colonna è diventata una sezione
  assert.equal(t.status, 'doing');
});

test('dipendenze: pulizia, blocchi, giri e spostamento a cascata', () => {
  const P = require('../public/js/plan.js');
  assert.deepEqual(P.clean(['aaaaaaaa', 'aaaaaaaa', '../x', 'selfself1', 7], 'selfself1'), ['aaaaaaaa']);
  assert.deepEqual(P.clean('["bbbbbbbb"]'), ['bbbbbbbb']);
  assert.deepEqual(P.clean('rotto'), []);
  assert.deepEqual(P.span({ due_date: '2026-03-10' }), { start: '2026-03-10', end: '2026-03-10' });
  assert.deepEqual(P.span({ start_date: '2026-03-08', due_date: '2026-03-10' }), { start: '2026-03-08', end: '2026-03-10' });
  assert.equal(P.span({}), null);
  const tasks = [
    { id: 'aaaaaaaa', status: 'todo', start_date: '2026-03-02', due_date: '2026-03-04' },
    { id: 'bbbbbbbb', status: 'todo', start_date: '2026-03-05', due_date: '2026-03-06', deps: ['aaaaaaaa'] },
    { id: 'cccccccc', status: 'todo', due_date: '2026-03-06', deps: ['bbbbbbbb'] },
    { id: 'dddddddd', status: 'done', due_date: '2026-03-01', deps: ['aaaaaaaa'] },
  ];
  const get = (id) => tasks.find((t) => t.id === id);
  assert.deepEqual(P.blockers(get('bbbbbbbb'), get).map((t) => t.id), ['aaaaaaaa']);
  assert.equal(P.wouldCycle('aaaaaaaa', 'cccccccc', get), true);
  assert.equal(P.wouldCycle('cccccccc', 'aaaaaaaa', get), false);
  assert.equal(P.cascade('aaaaaaaa', tasks).length, 0);
  // A finisce 3 giorni dopo: B si sposta di 2 (stessa durata), C lo segue, D è fatto
  tasks[0].due_date = '2026-03-07';
  assert.deepEqual(P.cascade('aaaaaaaa', tasks), [
    { id: 'bbbbbbbb', start_date: '2026-03-07', due_date: '2026-03-08' },
    { id: 'cccccccc', start_date: null, due_date: '2026-03-08' },
  ]);
  assert.equal(P.conflict(tasks[0], tasks[1]), true);
});

test('dipendenze: deps e inizio viaggiano con il task', async () => {
  const a = client();
  await a('/api/login', { body: { username: 'marco', password: 'password-lunga' } });
  const now = Date.now() + 200000;
  await a('/api/sync', { body: { since: 0, tasks: [
    { id: 'dep-task1', title: 'Ordine', start_date: '2026-03-02', due_date: '2026-03-04', updated_at: now },
    { id: 'dep-task2', title: 'Montaggio', due_date: '2026-03-06', deps: ['dep-task1', 'dep-task2', 'no!'], start_date: 'ieri', updated_at: now },
  ] } });
  const r = await a('/api/sync', { body: { since: 0 } });
  const t1 = r.json.tasks.find((x) => x.id === 'dep-task1'), t2 = r.json.tasks.find((x) => x.id === 'dep-task2');
  assert.equal(t1.start_date, '2026-03-02');
  assert.deepEqual(t1.deps, []);
  assert.deepEqual(t2.deps, ['dep-task1']);
  assert.equal(t2.start_date, null);
});

test('conflitti: unione campo per campo, stesso campo segnalato, orologio avanti limitato', async () => {
  // Token del dispositivo: i login del file hanno già finito il limite di tentativi.
  const tok = db.createDevice(db.getUserByUsername('marco').id, 'test');
  const raw = client();
  const c = (p, o = {}) => raw(p, { ...o, headers: { Authorization: 'Bearer ' + tok } });
  const id = uid();
  const now = Date.now();
  const t0 = { id, title: 'Originale', status: 'todo', due_date: '2026-12-10', updated_at: now };
  await c('/api/sync', { body: { since: 0, tasks: [t0] } });
  // PC cambia il titolo
  await c('/api/sync', { body: { since: 0, tasks: [{ ...t0, title: 'Dal PC', updated_at: now + 10, _base: t0 }] } });
  // telefono, partito dalla stessa versione, cambia la data: si uniscono
  let r = await c('/api/sync', { body: { since: 0, tasks: [{ ...t0, due_date: '2026-12-12', updated_at: now + 5, _base: t0 }] } });
  let s = r.json.tasks.find((x) => x.id === id);
  assert.equal(s.title, 'Dal PC');
  assert.equal(s.due_date, '2026-12-12');
  assert.deepEqual(r.json.conflicts, []);
  // stesso campo da due parti: vince il più recente, il conflitto torna al client
  const b = { ...s };
  await c('/api/sync', { body: { since: 0, tasks: [{ ...b, title: 'A', updated_at: s.updated_at + 20, _base: b }] } });
  r = await c('/api/sync', { body: { since: 0, tasks: [{ ...b, title: 'B', updated_at: s.updated_at + 10, _base: b }] } });
  s = r.json.tasks.find((x) => x.id === id);
  assert.equal(s.title, 'A');
  assert.equal(r.json.conflicts.length, 1);
  assert.equal(r.json.conflicts[0].field, 'title');
  assert.equal(r.json.conflicts[0].kept, 'theirs');
  assert.equal(r.json.conflicts[0].mine, 'B');
  // il client che ha perso riceve la riga rimasta, anche se era già "dopo" il suo since
  r = await c('/api/sync', { body: { since: r.json.rev - 1, tasks: [] } });
  assert.equal(r.json.tasks.find((x) => x.id === id)?.title ?? 'A', 'A');
  // orologio di un giorno avanti: non blocca la riga per gli altri
  const far = { ...s, title: 'Futuro', updated_at: Date.now() + 86400000 };
  delete far._base;
  await c('/api/sync', { body: { since: 0, tasks: [far] } });
  r = await c('/api/sync', { body: { since: 0, tasks: [{ ...s, title: 'Ora', updated_at: Date.now() + 6 * 60 * 1000 }] } });
  s = r.json.tasks.find((x) => x.id === id);
  assert.equal(s.title, 'Ora');
});

// Con il token di un dispositivo: niente login (il limite dei tentativi vale per tutta la suite).
function asUser(name) {
  const token = db.createDevice(db.getUserByUsername(name).id, 'test');
  const c = client();
  return (p, opts = {}) => c(p, { ...opts, headers: { ...(opts.headers || {}), Authorization: 'Bearer ' + token } });
}

test('dispositivo: un token casuale che comincia come una chiave API si rigenera', async (t) => {
  const crypto = require('crypto'), real = crypto.randomBytes;
  const drawn = [Buffer.from('rk_' + 'A'.repeat(40), 'base64url')];
  t.mock.method(crypto, 'randomBytes', (...args) => drawn.pop() || real(...args));
  const c = asUser('marco');
  assert.equal(drawn.length, 0, 'preparazione: il token rk_ è uscito');
  assert.equal((await c('/api/sync', { body: { since: 0 } })).status, 200);
});

test('eventi e sveglie: sync, pulizia, isolamento, unione dei campi', async () => {
  const c = asUser('marco');
  const ev = { id: uid(), title: 'Dentista', start_date: '2026-12-10', start_time: '17:30', end_time: '17:00', end_date: '2026-12-09', location: 'Via Roma 12', repeat: 'weekly', remind: 'alarm', remind_offset: 30, color: 'rosso', updated_at: 1000 };
  const al = { id: uid(), label: 'Lavoro', time: '06:45', days: '5x3129', skip: '2026-12-11', enabled: true, snooze: 500, updated_at: 1000 };
  let r = await c('/api/sync', { body: { since: 0, events: [ev], alarms: [al, { id: uid(), time: 'ore 7', updated_at: 1000 }] } });
  assert.equal(r.json.applied, 3);
  const e = r.json.events.find((x) => x.id === ev.id);
  assert.equal(e.end_date, null);           // fine prima dell'inizio: tolta
  assert.equal(e.end_time, null);           // stesso giorno, ora di fine prima: tolta
  assert.equal(e.color, null);
  assert.equal(e.location, 'Via Roma 12');
  const a = r.json.alarms.find((x) => x.id === al.id);
  assert.equal(a.days, '1235');
  assert.equal(a.snooze, 60);
  assert.equal(a.enabled, 1);
  assert.equal(r.json.alarms.find((x) => x.id !== al.id).time, '07:00');
  const rev = r.json.rev;

  // un altro utente non li vede e non li tocca
  const o = asUser('ospite');
  r = await o('/api/sync?since=0');
  assert.equal(r.json.events.length, 0);
  assert.equal(r.json.alarms.length, 0);
  r = await o('/api/sync', { body: { since: 0, alarms: [{ ...al, label: 'rubata', updated_at: 99999 }] } });
  assert.equal(r.json.applied, 0);

  // due dispositivi cambiano campi diversi della stessa sveglia: restano entrambi
  const base = { ...a };
  await c('/api/sync', { body: { since: rev, alarms: [{ ...a, time: '07:00', updated_at: 2000, _base: base }] } });
  r = await c('/api/sync', { body: { since: rev, alarms: [{ ...a, enabled: 0, updated_at: 2100, _base: base }] } });
  const merged = r.json.alarms.find((x) => x.id === al.id);
  assert.equal(merged.time, '07:00');
  assert.equal(merged.enabled, 0);

  // cancellazione come per i task
  r = await c('/api/sync', { body: { since: r.json.rev, events: [{ ...e, deleted: 1, updated_at: Date.now() }] } });
  assert.equal(r.json.events[0].deleted, 1);
});

test('model: eventi ripetuti, di più giorni e promemoria', () => {
  const e = { start_date: '2026-12-01', start_time: '10:00', end_time: '11:00', repeat: 'weekly', remind: 'notify', remind_offset: 15 };
  assert.deepEqual(M.eventStarts(e, '2026-12-08', '2026-12-31'), ['2026-12-08', '2026-12-15', '2026-12-22', '2026-12-29']);
  const long = { start_date: '2026-12-07', end_date: '2026-12-09' };
  assert.deepEqual(M.eventDays(long, '2026-12-08', '2026-12-31').map((d) => [d.date, d.first, d.last]), [['2026-12-08', false, false], ['2026-12-09', false, true]]);
  assert.equal(M.occursOn(long, '2026-12-10'), null);
  const sp = M.eventSpan(e, '2026-12-08');
  assert.equal(sp.end - sp.start, 60 * 60000);
  const after = new Date(2026, 11, 8, 12).getTime();
  const r = M.eventReminders(e, after, 10);
  assert.equal(r[0].start, '2026-12-15');
  assert.equal(r[0].at, new Date(2026, 11, 15, 9, 45).getTime());
  assert.deepEqual(M.eventReminders({ ...e, remind: 'none' }, after), []);
});

test('model: prossima sveglia, giorni, salta e una volta sola', () => {
  const fri = new Date(2026, 11, 11, 8).getTime();     // venerdì 11 dicembre, 8:00
  const a = { enabled: 1, time: '07:00', days: '12345' };
  assert.equal(M.nextAlarm(a, fri), new Date(2026, 11, 14, 7).getTime());
  assert.equal(M.nextAlarm({ ...a, skip: '2026-12-14' }, fri), new Date(2026, 11, 15, 7).getTime());
  assert.equal(M.nextAlarm({ ...a, enabled: 0 }, fri), null);
  assert.equal(M.nextAlarm({ enabled: 1, time: '09:00', days: '', date: '2026-12-11' }, fri), new Date(2026, 11, 11, 9).getTime());
  assert.equal(M.nextAlarm({ enabled: 1, time: '07:00', days: '', date: '2026-12-11' }, fri), null);
  assert.equal(M.daysLabel('12345'), 'Giorni feriali');
  assert.equal(M.daysLabel('135'), 'lun mer ven');
  assert.equal(M.daysLabel(''), 'Una volta');
});

test('push e ICS: eventi sì, sveglie no (solo telefono)', async () => {
  const u = db.getUserByUsername('marco');
  const now = Date.now();
  const hm = (ms) => { const d = new Date(ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const soon = now + 60000;
  const ymd = M.ymd(new Date(soon));
  db.applyChanges(u.id, {
    alarms: [{ id: 'push-alarm-1', time: hm(soon), days: '1234567', updated_at: now }],
    events: [{ id: 'push-event-1', title: 'Call', start_date: ymd, start_time: hm(soon), remind: 'notify', remind_offset: 0, location: 'Teams', updated_at: now }],
  });
  const due = push.dueOthers(now, now + 2 * 60000).filter((x) => x.user === u.id);
  assert.ok(!due.some((x) => x.payload.alarmId));            // le sveglie suonano solo sul telefono
  assert.ok(due.some((x) => x.payload.eventId === 'push-event-1' && /Teams/.test(x.payload.body)));
  assert.equal(push.dueOthers(now + 3 * 60000, now + 4 * 60000).filter((x) => x.user === u.id).length, 0);

  const c = asUser('marco');
  await c('/api/sync', { body: { since: 0, events: [{ id: 'ics-event-1', title: 'Ferie', start_date: '2026-12-21', end_date: '2026-12-24', updated_at: Date.now() }] } });
  const r = await c('/api/calendar', { body: {} });
  const txt = await (await fetch(base + new URL(r.json.url).pathname)).text();
  assert.match(txt, /UID:ev-ics-event-1@raptor/);
  assert.match(txt, /DTSTART;VALUE=DATE:20261221\r\nDTEND;VALUE=DATE:20261225/);
  assert.match(txt, /LOCATION:Teams/);
  assert.match(txt, /BEGIN:VALARM/);
});

test('sveglie per l\'app: elenco con il token, solo le proprie', async () => {
  const c = asUser('marco');
  await c('/api/sync', { body: { since: 0, alarms: [{ id: 'app-alarm-1', time: '06:30', days: '12345', updated_at: Date.now() }] } });
  let r = await c('/api/alarms');
  assert.ok(r.json.alarms.some((a) => a.id === 'app-alarm-1' && a.days === '12345'));
  r = await asUser('ospite')('/api/alarms');
  assert.ok(!r.json.alarms.some((a) => a.id === 'app-alarm-1'));
  assert.equal((await client()('/api/alarms')).status, 401);
});

test('revisione: errori in JSON, cancellazioni vecchie ripulite', async () => {
  const res = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{rotto' });
  assert.equal(res.status, 400);
  assert.deepEqual(await res.json(), { error: 'Richiesta non valida' });
  const u = db.getUserByUsername('marco');
  const long = Date.now() - 200 * 86400000;
  db.raw.prepare("INSERT INTO tasks (id, user_id, title, created_at, updated_at, deleted) VALUES ('old-tomb-1', ?, 'x', ?, ?, 1)").run(u.id, long, long);
  db.raw.prepare("INSERT INTO tasks (id, user_id, title, created_at, updated_at, deleted) VALUES ('new-tomb-1', ?, 'x', ?, ?, 1)").run(u.id, Date.now(), Date.now());
  assert.ok(db.purgeTombstones() >= 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM tasks WHERE id = 'old-tomb-1'").get().n, 0);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM tasks WHERE id = 'new-tomb-1'").get().n, 1);
});

test('serie di eventi: saltare una sola volta', async () => {
  const e = { start_date: '2026-12-07', start_time: '09:00', end_time: '18:00', repeat: 'weekdays', skip: '2026-12-09' };
  const s = M.eventStarts(e, '2026-12-07', '2026-12-11');
  assert.ok(!s.includes('2026-12-09') && s.includes('2026-12-10'));
  assert.equal(M.occursOn(e, '2026-12-09'), null);
  // il server pulisce e conserva i giorni saltati
  const ce = db.cleanEvent({ id: 'x', start_date: '2026-12-07', skip: '2026-12-10,boh,2026-12-09,2026-12-10' });
  assert.equal(ce.skip, '2026-12-09,2026-12-10');
  assert.equal(db.cleanEvent({ id: 'x', start_date: '2026-12-07' }).skip, null);
  const c = asUser('marco');
  let r = await c('/api/sync', { body: { since: 0, events: [{ id: 'skip-ev-1', title: 'Lavoro', ...e, updated_at: Date.now() }] } });
  r = await c('/api/sync', { body: { since: 0 } });
  assert.equal(r.json.events.find((x) => x.id === 'skip-ev-1').skip, '2026-12-09');
  r = await c('/api/calendar', { body: {} });
  const txt = await (await fetch(base + new URL(r.json.url).pathname)).text();
  assert.match(txt, /EXDATE(;TZID=[^:]+)?:20261209T\d{6}Z?/);
});

test('sveglie: saltare più giorni della serie', () => {
  const a = { time: '06:45', days: '12345', enabled: 1, skip: '2026-12-09,2026-12-10' };
  const after = new Date(2026, 11, 8, 12).getTime();   // martedì 8 dopo le 6:45
  assert.equal(M.ymd(new Date(M.nextAlarm(a, after))), '2026-12-11');
  assert.equal(db.cleanAlarm({ id: 'x', time: '06:45', days: '12345', skip: '2026-12-10,boh,2026-12-09' }).skip, '2026-12-09,2026-12-10');
  assert.equal(db.cleanAlarm({ id: 'x', time: '06:45', days: '', skip: '2026-12-10' }).skip, null);
});

test('task: scadenza (entro quando) separata dalla data', async () => {
  assert.equal(db.cleanTask({ id: 'x', title: 'a', deadline: '2026-12-20' }).deadline, '2026-12-20');
  assert.equal(db.cleanTask({ id: 'x', title: 'a', deadline: 'boh' }).deadline, null);
  const c = asUser('marco');
  await c('/api/sync', { body: { since: 0, tasks: [{ id: 'dl-task-1', title: 'Dichiarazione', deadline: '2026-12-20', updated_at: Date.now() }] } });
  const r = await c('/api/sync', { body: { since: 0 } });
  const t = r.json.tasks.find((x) => x.id === 'dl-task-1');
  assert.equal(t.deadline, '2026-12-20');
  assert.equal(t.due_date, null);
});

test('registro attività: creazioni, modifiche, fatti, eliminazioni e da dove arrivano', async () => {
  const c = asUser('marco');
  const id = uid(), rid = uid();
  const t0 = Date.now();
  const row = { id, title: 'Registro uno', status: 'todo', due_date: '2026-12-10', updated_at: t0, created_at: t0 };
  const rec = { id: rid, title: 'Ricorrente', status: 'todo', repeat: 'daily', due_date: M.today(), updated_at: t0, created_at: t0 };
  await c('/api/sync', { body: { since: 0, tasks: [row, rec] } });
  await c('/api/sync', { body: { since: 0, tasks: [{ ...row, due_date: '2026-12-11', position: 5, updated_at: t0 + 10 }] } });
  // solo la posizione: niente nel registro
  await c('/api/sync', { body: { since: 0, tasks: [{ ...row, due_date: '2026-12-11', position: 9, updated_at: t0 + 20 }] } });
  await c(`/api/tasks/${rid}/done`, { body: {} });
  await c('/api/sync', { body: { since: 0, tasks: [{ ...row, due_date: '2026-12-11', position: 9, deleted: 1, updated_at: t0 + 30 }] } });
  const r = await c('/api/activity?kind=tasks');
  const mine = r.json.entries.filter((e) => e.item_id === id || e.item_id === rid).reverse();
  assert.deepStrictEqual(mine.map((e) => [e.title, e.action]), [['Registro uno', 'created'], ['Ricorrente', 'created'], ['Registro uno', 'updated'], ['Ricorrente', 'done'], ['Registro uno', 'deleted']]);
  assert.deepStrictEqual(mine[2].changes, [{ f: 'due_date', from: '2026-12-10', to: '2026-12-11' }]);
  assert.equal(mine[0].source, 'test');  // il nome del dispositivo
  assert.equal(mine[3].source, 'notifica');
  // paginazione e isolamento
  const page = await c(`/api/activity?limit=1&before=${mine[2].id}`);
  assert.equal(page.json.entries.length, 1);
  assert.ok(page.json.entries[0].id < mine[2].id);
  assert.equal((await client()('/api/activity')).status, 401);
  const o = asUser('ospite');
  assert.ok(!(await o('/api/activity')).json.entries.some((e) => e.item_id === id));
});

test('posta: anticipi, istante preciso e Avviso di serie seguono la barra', () => {
  const mail = require('../mail');
  const { task } = mail.taskFromMail({ from: { value: [{ address: 'marco@azienda.it' }] },
    subject: 'ogni giorno alle 15 chiama !30m prima !20m', text: '' });
  const rows = db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? AND deleted = 0').all(task.id);
  assert.deepEqual(rows.map((r) => r.at ? 'istante' : r.offset_min).sort(), [0, 30, 'istante']);
});
