// Promemoria sul server (#264; ADR 0019): le app che non conoscono la tabella, l'invio a
// ogni persona per notifica e per mail, «Fatto» e «Posticipa». L'app 0.6.1 è quella vera
// (fixtures/store-0.6.1.js); browser e SMTP sono finti.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-proinvio-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000', TZ: 'Europe/Rome', SMTP_HOST: 'smtp.invalid', SMTP_FROM: 'raptor@azienda.it' });
const posta = [], arrivate = [];
require('nodemailer').createTransport = () => ({ sendMail: async (m) => { posta.push(m); } });
require('web-push').sendNotification = async (s, corpo) => { arrivate.push({ a: s.endpoint.split('/').pop(), ...JSON.parse(corpo) }); };
const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const M = require('../public/js/model.js');
const [RaptorPlan, RaptorActivity] = ['plan', 'activity'].map((x) => require(`../public/js/${x}.js`));
const APP061 = fs.readFileSync(path.join(__dirname, 'fixtures/store-0.6.1.js'), 'utf8');

let server, base, n = 0;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const domani = M.addDays(M.today(), 1), MIN = 60000;
const id = (k) => `${k}-prova-${++n}`;
const riga = (t, x) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(x);
const vivi = (tid, u) => db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? AND user_id = ? AND deleted = 0').all(tid, u);
// Data e ora locali di un istante: un task che cade allora.
const quando = (ms) => { const [due_date, due_time] = M.stamp(ms).split('T'); return { due_date, due_time }; };

// Una persona con un dispositivo che conosce i promemoria, uno 0.6.1, il browser e la mail.
function persona(nome) {
  const u = db.createUser({ username: `${nome}-${++n}`, password: 'password-lunga' }), token = db.createDevice(u.id, 'prova');
  const P = { id: u.id, rev: 0, nome: u.username, mail: `${u.username}@azienda.it` };
  P.chiama = async (url, body) => {
    const r = await fetch(base + url, { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: r.status, json: await r.json() };
  };
  P.sync = async (x = {}) => { const { json } = await P.chiama('/api/sync', { since: P.rev, order: 1, rrule: 1, reminders: [], ...x }); P.rev = json.rev; return json; };
  P.progetto = async () => { const p = id('proj'); await P.sync({ projects: [{ id: p, name: p, updated_at: Date.now() }] }); return p; };
  // Il task e i suoi promemoria: [anticipo o istante, tipo, persona].
  P.task = async (x = {}, avvisi = []) => {
    const t = id('task');
    const reminders = avvisi.map(([w, type = 'notify', user_id = P.id]) => ({ id: id('prom'), task_id: t, user_id, type, offset_min: typeof w === 'number' ? w : null, at: typeof w === 'string' ? w : null, updated_at: Date.now(), _base: null }));
    const s = await P.sync({ tasks: [{ id: t, title: t, due_date: domani, due_time: '15:00', updated_at: Date.now(), ...x }], reminders });
    assert.equal(s.denied, undefined);
    return [t, ...reminders.map((r) => r.id)];
  };
  P.cambia = (tid, x) => P.sync({ tasks: [{ ...db.visibleTask(P.id, tid), ...x, _base: db.visibleTask(P.id, tid), updated_at: Date.now() + 10 }] });
  // L'app 0.6.1. inviati: i corpi mandati a /api/sync.
  P.vecchia = async () => {
    const mem = new Map([['raptor.server', JSON.stringify({ url: base, token })]]), inviati = [], native = [];
    const window = { RaptorModel: M, RaptorPlan, RaptorActivity, RaptorNative: { setReminders: (l) => native.push(JSON.parse(l)) }, dispatchEvent() {}, addEventListener() {} };
    const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
    let perdi = 0;
    vm.runInNewContext(APP061, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
      setTimeout: () => 0, clearTimeout() {}, setInterval() {}, AbortController, crypto,
      fetch: async (u, o) => { if (o?.body) inviati.push(JSON.parse(o.body)); const r = await fetch(u, o); if (perdi) { perdi--; await r.text(); throw new Error('rete caduta'); } return r; } });
    const S = window.RaptorStore;
    S.tutto = async () => { for (let i = 0; i < 4; i++) await S.sync(); assert.equal(S.status().error, null); assert.equal(S.conflicts().length, 0); };
    // Il server riceve e scrive, ma la risposta non arriva.
    S.senzaRisposta = async () => { perdi = 1; await S.sync(); assert.equal(perdi, 0); };
    S.inviati = inviati; S.native = native;
    await S.tutto();
    return S;
  };
  db.savePushSub(P.id, { endpoint: 'https://fcm.googleapis.com/fcm/send/' + u.username, keys: { p256dh: 'a', auth: 'b' } }, 'x');
  db.raw.prepare('UPDATE users SET email = ?, notify = ? WHERE id = ?').run(P.mail, JSON.stringify({ reminder: true }), P.id);
  return P;
}
async function condiviso(role = 'write') {
  const A = persona('anna'), B = persona('bea'), p = await A.progetto();
  db.shareProject(A.id, p, B.id, role);
  await B.sync();
  return { A, B, p };
}
// Un giro dello scheduler: che cosa è arrivato, a chi.
async function giro() {
  arrivate.length = 0; posta.length = 0;
  await push.tick();
  return arrivate.map((x) => ({ ...x }));
}
const campi = (t) => [t.remind, t.remind_offset, t.remind_at, t.reminded_at];
const ora = (hm) => new Date(`${domani}T${hm}`).getTime();

// ── App 0.6.1 ────────────────────────────────────────────────
test('0.6.1: vede il primo in anticipo dei suoi, mai un istante preciso né quelli degli altri', async () => {
  const { A, B, p } = await condiviso(), S = await A.vecchia(), SB = await B.vecchia();
  const [t] = await A.task({ project_id: p }, [[0], [30, 'alarm'], [`${domani}T08:00`], [60, 'notify', B.id]]);
  const [solo] = await A.task({ project_id: p }, [[`${domani}T08:00`]]);
  await S.tutto(); await SB.tutto();
  assert.deepEqual(campi(S.task(t)), ['alarm', 30, ora('14:30'), null]);
  assert.deepEqual(campi(SB.task(t)), ['notify', 60, ora('14:00'), null]);
  assert.deepEqual([campi(S.task(solo)), campi(SB.task(solo))], [['none', 0, null, null], ['none', 0, null, null]]);
  assert.equal(S.inviati.some((b) => 'reminders' in b), false, 'non annuncia i promemoria');
  assert.deepEqual(S.native.at(-1).map((x) => [x.id, x.at, x.alarm]), [[t, ora('14:30'), true]]);
});

test('0.6.1: cambiando altro, i promemoria restano identici e nessuno ha conflitti', async () => {
  const { A, B, p } = await condiviso(), S = await A.vecchia(), SB = await B.vecchia();
  const [t] = await A.task({ project_id: p }, [[0], [30], [`${domani}T08:00`], [10, 'alarm', B.id]]);
  await S.tutto(); await SB.tutto();
  const righe = () => db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? ORDER BY id').all(t), prima = righe();
  // Titolo di qua, data di là: due 0.6.1 insieme, con l'unione a tre.
  S.saveTask({ id: t, title: 'Nuovo titolo' });
  SB.saveTask({ id: t, due_date: M.addDays(domani, 1), due_time: '16:00' });
  await S.tutto(); await SB.tutto(); await S.tutto();
  assert.deepEqual(righe(), prima);
  assert.ok(S.inviati.some((b) => b.tasks.some((x) => x.id === t && x._base)), 'parte con la sua base');
  const x = riga('tasks', t);
  assert.deepEqual([x.title, x.due_time], ['Nuovo titolo', '16:00']);
  assert.deepEqual([campi(S.task(t)).slice(0, 3), campi(SB.task(t)).slice(0, 3)], [['notify', 30, ora('15:30') + 86400000], ['alarm', 10, ora('15:50') + 86400000]]);
});

test('0.6.1: cambia o toglie solo quello che vede; il task non risulta modificato per gli altri', async () => {
  const { A, B, p } = await condiviso(), S = await A.vecchia();
  const [t, zero, trenta, preciso, diBea] = await A.task({ project_id: p }, [[0], [30], [`${domani}T08:00`], [30, 'notify', B.id]]);
  await S.tutto(); await B.sync();
  const { rev, updated_at } = riga('tasks', t);
  S.saveTask({ id: t, remind: 'alarm', remind_offset: 45 });
  await S.tutto();
  assert.deepEqual([riga('tasks', t).rev, riga('tasks', t).updated_at], [rev, updated_at]);
  assert.deepEqual((await B.sync()).tasks, []);
  assert.deepEqual([riga('reminders', trenta), riga('reminders', diBea), riga('reminders', zero)].map((r) => [r.type, r.offset_min]), [['alarm', 45], ['notify', 30], ['notify', 0]]);
  // «Nessuno» toglie quello; subito dopo vede il successivo.
  S.saveTask({ id: t, remind: 'none', remind_offset: 0 });
  await S.tutto();
  assert.deepEqual(vivi(t, A.id).map((r) => r.id).sort(), [zero, preciso].sort());
  assert.deepEqual(campi(S.task(t)).slice(0, 2), ['notify', 0]);
  assert.equal(vivi(t, B.id).length, 1);
});

test('0.6.1: task nuovo, promemoria aggiunto dopo, e id che si ritrova aggiornandosi', async () => {
  const A = persona('anna'), S = await A.vecchia();
  const t = S.saveTask({ title: 'Nuovo', due_date: domani, due_time: '09:00', remind: 'notify', remind_offset: 15 }).id;
  const muto = S.saveTask({ title: 'Muto', due_date: domani, due_time: '09:00' }).id;
  await S.tutto();
  assert.deepEqual(vivi(t, A.id).map((r) => [r.id, r.offset_min, r.created_by, r.notified_at]), [[M.reminderId(t, A.id), 15, A.id, null]]);
  assert.equal(vivi(muto, A.id).length, 0);
  S.saveTask({ id: muto, remind: 'alarm' });
  await S.tutto();
  assert.deepEqual(vivi(muto, A.id).map((r) => [r.id, r.type]), [[M.reminderId(muto, A.id), 'alarm']]);
});

test('0.6.1: la risposta si perde e l’invio si ripete: niente doppioni né ritorni indietro', async () => {
  const A = persona('anna'), S = await A.vecchia();
  const t = S.saveTask({ title: 'Nuovo', due_date: domani, due_time: '09:00', remind: 'notify' }).id;
  await S.senzaRisposta();
  S.saveTask({ id: t, remind_offset: 30 });
  await S.senzaRisposta();
  S.saveTask({ id: t, remind_offset: 60 });
  await S.tutto();
  assert.deepEqual(vivi(t, A.id).map((r) => r.offset_min), [60]);
  // Tolto, e la risposta si perde; rimesso prima di riprovare.
  S.saveTask({ id: t, remind: 'none' });
  await S.senzaRisposta();
  assert.equal(vivi(t, A.id).length, 0);
  S.saveTask({ id: t, remind: 'notify', remind_offset: 60 });
  await S.tutto();
  assert.deepEqual(vivi(t, A.id).map((r) => r.offset_min), [60]);
});

test('0.6.1 insieme a un’app nuova: quello cambiato altrove non si perde', async () => {
  const A = persona('anna'), S = await A.vecchia(), [t, r] = await A.task({}, [[30]]);
  await S.tutto();
  const cambia = async (x) => { const b = riga('reminders', r); await A.sync({ reminders: [{ ...b, ...x, _base: b, updated_at: b.updated_at + 10 }] }); };
  // L'app nuova lo cambia; quella vecchia, che non lo sa, cambia il titolo e poi riceve il valore nuovo.
  await cambia({ offset_min: 45 });
  S.saveTask({ id: t, title: 'Altro' });
  await S.tutto();
  assert.deepEqual([vivi(t, A.id).map((x) => x.offset_min), S.task(t).remind_offset], [[45], 45]);
  // Toglie quello che vedeva, ma intanto è diventato un altro: resta.
  await cambia({ offset_min: 50 });
  S.saveTask({ id: t, remind: 'none' });
  await S.tutto();
  assert.deepEqual([vivi(t, A.id).map((x) => x.offset_min), S.task(t).remind_offset], [[50], 50]);
  // Uno tolto altrove non rinasce per un titolo.
  await cambia({ deleted: 1 });
  S.saveTask({ id: t, title: 'Ancora' });
  await S.tutto();
  assert.deepEqual([vivi(t, A.id).length, S.task(t).remind], [0, 'none']);
});

test('0.6.1: tolta l’ora si eliminano gli anticipi, e l’app lo vede', async () => {
  const A = persona('anna'), S = await A.vecchia(), [t, , , preciso] = await A.task({}, [[0], [30], [`${domani}T08:00`]]);
  await S.tutto();
  S.saveTask({ id: t, due_time: null });
  await S.tutto();
  assert.deepEqual([vivi(t, A.id).map((r) => r.id), S.task(t).remind], [[preciso], 'none']);
});

test('0.6.1: «Posticipa» sposta solo quello che vede e suona una volta; salvare il task non lo annulla', async () => {
  const A = persona('anna'), S = await A.vecchia(), adesso = Date.now();
  const [t, trenta] = await A.task(quando(adesso + 30 * MIN), [[30], [0]]);
  await S.tutto();
  assert.equal((await giro()).length, 1);
  S.snooze(t, 10);
  await S.tutto();
  const fino = S.task(t).remind_at;
  assert.deepEqual([riga('reminders', trenta).snoozed_to, S.task(t).reminded_at], [fino, null]);
  S.saveTask({ id: t, title: 'Rititolato' });
  await S.tutto();
  assert.equal(riga('reminders', trenta).snoozed_to, fino);
  assert.equal(S.task(t).remind_at, fino);
  assert.deepEqual(await giro(), []);
  assert.equal(db.dueReminders(adesso + 31 * MIN).filter((a) => a.task.id === t).length, 2);
});

test('0.6.1: un posticipo rimasto in coda non cancella quello fatto dopo da un’altra parte', async () => {
  const A = persona('anna'), adesso = Date.now(), [t, r] = await A.task(quando(adesso), [[0]]);
  await giro();
  // Il telefono è senza rete: ha la riga com'è adesso. Poi «fra 20 minuti» dal browser.
  const b = db.visibleTask(A.id, t);
  await A.chiama(`/api/tasks/${t}/snooze`, { minutes: 20, reminders: [r] });
  const venti = riga('reminders', r).snoozed_to;
  const arriva = async (min) => {
    await A.chiama('/api/sync', { since: 0, order: 1, rrule: 1, tasks: [{ ...b, remind_at: adesso + min * MIN, reminded_at: null, updated_at: Date.now() + 10, _base: b }] });
    return riga('reminders', r).snoozed_to;
  };
  assert.deepEqual([await arriva(-4), await arriva(10)], [venti, venti]);
  assert.deepEqual(await giro(), []);
  assert.equal(await arriva(30), adesso + 30 * MIN, 'uno più avanti vale');
  // Chi vedeva il posticipo può accorciarlo, ma non con un'ora già passata.
  const c = db.visibleTask(A.id, t), accorcia = (min) => A.chiama('/api/sync', { since: 0, order: 1, rrule: 1, tasks: [{ ...c, remind_at: adesso + min * MIN, updated_at: Date.now() + 10, _base: c }] });
  await accorcia(-4);
  assert.equal(riga('reminders', r).snoozed_to, adesso + 30 * MIN);
  await accorcia(5);
  assert.equal(riga('reminders', r).snoozed_to, adesso + 5 * MIN);
});

test('0.6.1: un posticipo rimasto in coda da prima di uno spostamento non cancella quello di adesso', async () => {
  const A = persona('anna'), adesso = Date.now(), [t, r] = await A.task(quando(adesso - 5 * MIN), [[0]]);
  await giro();
  const b = db.visibleTask(A.id, t);
  // Altrove il task cambia ora, suona di nuovo e si posticipa di 20 minuti.
  await A.cambia(t, quando(adesso));
  assert.equal((await giro()).length, 1);
  await A.chiama(`/api/tasks/${t}/snooze`, { minutes: 20, reminders: [r] });
  const venti = riga('reminders', r).snoozed_to;
  for (const min of [10, -4]) await A.chiama('/api/sync', { since: 0, order: 1, rrule: 1, tasks: [{ ...b, remind_at: adesso + min * MIN, reminded_at: null, updated_at: Date.now() + 10, _base: b }] });
  assert.equal(riga('reminders', r).snoozed_to, venti);
  assert.deepEqual(await giro(), []);
});

test('0.6.1: cambiandolo nel valore di un altro promemoria non restano due righe uguali', async () => {
  const A = persona('anna'), S = await A.vecchia(), [t, , zero] = await A.task({}, [[30], [0]]);
  await S.tutto();
  S.saveTask({ id: t, remind_offset: 0 });
  await S.tutto();
  assert.deepEqual(vivi(t, A.id).map((r) => r.id), [zero]);
  S.saveTask({ id: t, remind: 'none' });
  await S.tutto();
  assert.deepEqual([vivi(t, A.id).length, S.task(t).remind], [0, 'none']);
});

test('sync senza reminders: arrivano i task con un promemoria cambiato, e solo quelli', async () => {
  const { A, B, p } = await condiviso(), [mio] = await A.task({}, [[0]]), [comune] = await A.task({ project_id: p }, [[0]]);
  await A.task(); await B.task();
  const { json: { rev: since } } = await A.chiama('/api/sync', { since: 0, order: 1, rrule: 1 });
  const nuovi = async (P) => (await P.chiama('/api/sync', { since, order: 1, rrule: 1 })).json.tasks.map((x) => x.id);
  assert.deepEqual([await nuovi(A), await nuovi(B)], [[], []]);
  for (const t of [mio, comune]) await A.sync({ reminders: [{ id: id('prom'), task_id: t, type: 'notify', offset_min: 5, updated_at: Date.now() }] });
  assert.deepEqual([(await nuovi(A)).sort(), await nuovi(B)], [[mio, comune].sort(), []]);
  await A.cambia(comune, { title: 'Altro' });
  assert.deepEqual([(await nuovi(A)).sort(), await nuovi(B)], [[mio, comune].sort(), [comune]]);
});

test('0.6.1: ricorrente spuntato, il promemoria segue la volta dopo e quello preciso resta', async () => {
  const A = persona('anna'), S = await A.vecchia(), adesso = Date.now(), preciso = M.stamp(adesso);
  const [t, , p] = await A.task({ ...quando(adesso + 20 * MIN), repeat: 'FREQ=DAILY' }, [[30], [preciso]]);
  await S.tutto();
  S.toggleDone(t);
  await S.tutto();
  assert.deepEqual((await giro()).map((x) => x.reminders), [[p]]);
  assert.equal(S.task(t).remind_at, M.computeRemindAt({ ...S.task(t), remind: 'notify', remind_offset: 30 }));
});

test('righe senza base, come da un’app scollegata: valgono solo se più recenti', async () => {
  const A = persona('anna'), [t] = await A.task({}, [[30]]), x = db.visibleTask(A.id, t);
  await A.chiama('/api/sync', { since: 0, tasks: [{ ...x, remind: 'none' }] });
  assert.equal(vivi(t, A.id).length, 1);
  await A.chiama('/api/sync', { since: 0, tasks: [{ ...x, remind_offset: 5, updated_at: Date.now() + 1000 }] });
  assert.deepEqual(vivi(t, A.id).map((r) => r.offset_min), [5]);
});

test('0.6.1 con modifiche in coda da prima dell’aggiornamento: chi non era avvisato non lo diventa', async () => {
  const { A, B, p } = await condiviso(), [t] = await A.task({ project_id: p }, [[0]]);
  // Il promemoria comune di prima, che Bea aveva sul telefono.
  const prima = { ...db.visibleTask(A.id, t) };
  const { json } = await B.chiama('/api/sync', { since: B.rev, order: 1, rrule: 1, tasks: [{ ...prima, title: 'Da Bea', updated_at: Date.now() + 10, _base: prima }] });
  assert.deepEqual([vivi(t, B.id).length, vivi(t, A.id).length, json.conflicts], [0, 1, []]);
  assert.deepEqual(json.tasks.map((x) => [x.title, x.remind]), [['Da Bea', 'none']]);
});

test('0.6.1 in un altro fuso: l’ora ricalcolata lì non è un posticipo', async () => {
  const A = persona('anna'), [t, r] = await A.task({}, [[30]]), b = db.visibleTask(A.id, t);
  await A.chiama('/api/sync', { since: 0, order: 1, rrule: 1, tasks: [{ ...b, title: 'x', remind_at: b.remind_at + 6 * 3600000, updated_at: Date.now() + 10, _base: b }] });
  assert.deepEqual([riga('reminders', r).snoozed_to, riga('reminders', r).notified_at, riga('tasks', t).title], [null, null, 'x']);
});

test('API v1: i promemoria del task nuovo avvisano chi lo crea e seguono il cambio di orario', async () => {
  const A = persona('anna'), key = db.createApiKey(A.id, { name: 'prova', scope: 'write' });
  const api = async (url, method, body) => (await fetch(base + '/api/v1' + url, { method, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const t = (await api('/tasks', 'POST', { text: 'domani alle 15 cose !30m prima' })).task.id, prima = vivi(t, A.id);
  assert.deepEqual(prima.map((r) => [r.type, r.offset_min]), [['notify', 30], ['notify', 0]]);
  await A.sync({ reminders: [{ id: id('prom'), task_id: t, type: 'alarm', offset_min: 60, updated_at: Date.now() }] });
  await api('/tasks/' + t, 'PATCH', { title: 'Altro', due_time: '16:00' });
  assert.deepEqual(vivi(t, A.id).map((r) => r.offset_min).sort((a, b) => a - b), [0, 30, 60]);
  assert.deepEqual(vivi(t, A.id).find((r) => r.id === prima[0].id), prima[0]);
});

test('API v1: la regola della sezione cambia il promemoria anche se un telefono ha l’orologio avanti', async () => {
  const A = persona('anna'), p = await A.progetto(), key = db.createApiKey(A.id, { name: 'prova', scope: 'write' });
  const api = async (url, method, body) => (await fetch(base + '/api/v1' + url, { method, headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const s = (await api('/sections', 'POST', { project_id: p, name: 'Sveglie', config: { rules: { remind: 'alarm' } } })).section.id;
  const [t, r] = await A.task({ project_id: p }, [[0]]), b = riga('reminders', r);
  await A.sync({ reminders: [{ ...b, notified_at: '2020-01-01T09:00', updated_at: Date.now() + 4 * MIN, _base: b }] });
  assert.ok(riga('reminders', r).updated_at > Date.now());
  await api('/tasks/' + t, 'PATCH', { section_id: s });
  assert.deepEqual(vivi(t, A.id).map((x) => [x.type, x.offset_min]), [['alarm', 0]]);
});

// ── Invio ────────────────────────────────────────────────────
test('ognuno riceve i suoi, per notifica e per mail; mai due volte', async () => {
  const { A, B, p } = await condiviso(), C = persona('carla'), adesso = Date.now();
  db.shareProject(A.id, p, C.id, 'write');
  const [t] = await A.task({ ...quando(adesso + 10 * MIN), project_id: p, assignees: [C.id] }, [[10], [10, 'alarm', B.id], [0]]);
  const s = await giro();
  assert.deepEqual(s.map((x) => [x.a, x.taskId, x.alarm]).sort(), [[A.nome, t, false], [B.nome, t, true]].sort());
  assert.deepEqual(posta.map((m) => m.to).sort(), [A.mail, B.mail].sort());
  assert.deepEqual(await giro(), []);
  assert.equal(posta.length, 0);
});

test('due promemoria dello stesso task: due avvisi con tag diversi; nello stesso istante uno solo', async () => {
  const A = persona('anna'), adesso = Date.now();
  await A.task(quando(adesso), [[0], [30]]);
  const due = await giro();
  assert.equal(due.length, 2);
  assert.notEqual(due[0].tag, due[1].tag);
  const [t, a, b] = await A.task(quando(adesso), [[0], [M.stamp(adesso), 'alarm']]);
  const uno = await giro();
  assert.deepEqual(uno.map((x) => [x.taskId, x.alarm, [...x.reminders].sort()]), [[t, true, [a, b].sort()]]);
  assert.deepEqual(await giro(), []);
});

test('non avvisano: task chiuso, eliminato, progetto nel cestino, scaduti da più di un giorno, non ancora ora', async () => {
  const A = persona('anna'), p = await A.progetto(), adesso = Date.now(), ora = quando(adesso);
  const [chiuso] = await A.task(ora, [[0]]), [via] = await A.task(ora, [[0]]);
  await A.task({ ...ora, project_id: p }, [[0]]);
  await A.task(quando(adesso + 5 * MIN), [[0]]);
  const [, vecchio] = await A.task(quando(adesso - 25 * 60 * MIN), [[0]]);
  await A.cambia(chiuso, { status: 'done' });
  await A.cambia(via, { deleted: 1 });
  await A.sync({ projects: [{ ...riga('projects', p), trashed_at: adesso, updated_at: adesso + 1000 }] });
  assert.deepEqual(await giro(), []);
  assert.ok(riga('reminders', vecchio).notified_at, 'segnato senza avvisare');
});

test('anticipo a cavallo del cambio dell’ora: avvisa all’istante giusto', () => {
  const A = persona('anna'), t = id('task');
  // Alle 2:00 del 28/3/2027 diventano le 3:00: 60 minuti prima delle 3:30 sono le 1:30.
  db.applyChanges(A.id, { tasks: [{ id: t, title: t, due_date: '2027-03-28', due_time: '03:30', updated_at: 1 }], reminders: [{ id: id('prom'), task_id: t, type: 'notify', offset_min: 60 }] });
  const alle = new Date('2027-03-28T01:30:00+01:00').getTime(), di = (ms) => db.dueReminders(ms).filter((a) => a.task.id === t).length;
  assert.deepEqual([di(alle - 1000), di(alle)], [0, 1]);
  // Il 25/10/2026 le 2:10 ci sono due volte: 60 minuti prima delle 3:10 sono le seconde.
  const o = id('task');
  db.applyChanges(A.id, { tasks: [{ id: o, title: o, due_date: '2026-10-25', due_time: '03:10', updated_at: 1 }], reminders: [{ id: id('prom'), task_id: o, type: 'notify', offset_min: 60 }] });
  const seconde = new Date('2026-10-25T02:10:00+01:00').getTime(), dio = (ms) => db.dueReminders(ms).filter((a) => a.task.id === o).length;
  assert.deepEqual([dio(seconde - 1000), dio(seconde)], [0, 1]);
});

test('invio: chi ha solo spostato il task lo riarma, senza toccare i promemoria degli altri', async () => {
  const { A, B, p } = await condiviso(), adesso = Date.now();
  const [t] = await A.task({ ...quando(adesso), project_id: p }, [[0, 'notify', B.id]]);
  assert.equal((await giro()).length, 1);
  await A.cambia(t, quando(adesso - MIN));
  assert.deepEqual((await giro()).map((x) => x.a), [B.nome]);
});

// ── «Fatto» e «Posticipa» ────────────────────────────────────
test('«Posticipa»: solo quello che ha suonato, anche in sola lettura', async () => {
  const { A, B, p } = await condiviso('read'), adesso = Date.now();
  const [t, diAnna] = await A.task({ ...quando(adesso + 30 * MIN), project_id: p }, [[30]]);
  const suoi = [30, 0].map((offset_min) => ({ id: id('prom'), task_id: t, type: 'notify', offset_min, updated_at: adesso }));
  await B.sync({ reminders: suoi });
  const mia = (await giro()).find((x) => x.a === B.nome);
  assert.deepEqual(mia.reminders, [suoi[0].id]);
  const { rev } = riga('tasks', t), r = await B.chiama(`/api/tasks/${t}/snooze`, { minutes: 10, reminders: mia.reminders });
  assert.equal(r.status, 200);
  const x = riga('reminders', suoi[0].id);
  assert.ok(x.snoozed_to >= adesso + 10 * MIN);
  assert.deepEqual([riga('reminders', suoi[1].id).snoozed_to, riga('reminders', diAnna).snoozed_to, riga('tasks', t).rev], [null, null, rev]);
  // Lo sa anche il suo dispositivo, e suona una volta sola.
  assert.equal((await B.sync()).reminders.find((y) => y.id === x.id).snoozed_to, x.snoozed_to);
  assert.deepEqual(await giro(), []);
  assert.deepEqual(db.dueReminders(x.snoozed_to).filter((a) => a.task.id === t && a.user_id === B.id).map((a) => a.reminders.map((y) => y.id)), [[x.id]]);
  // Quello di un altro no; «Fatto» in sola lettura nemmeno; chi non vede il task non lo trova.
  await B.chiama(`/api/tasks/${t}/snooze`, { minutes: 10, reminders: [diAnna] });
  assert.equal(riga('reminders', diAnna).snoozed_to, null);
  assert.equal((await B.chiama(`/api/tasks/${t}/done`, {})).status, 403);
  assert.equal((await persona('estranea').chiama(`/api/tasks/${t}/snooze`, {})).status, 404);
});

test('«Posticipa» da una notifica di prima, senza id: l’ultimo che ha suonato', async () => {
  const A = persona('anna'), adesso = Date.now(), [t, prima, dopo] = await A.task(quando(adesso), [[30], [0]]);
  await giro();
  await A.chiama(`/api/tasks/${t}/snooze`, { minutes: 10 });
  assert.equal(riga('reminders', prima).snoozed_to, null);
  assert.ok(riga('reminders', dopo).snoozed_to > adesso);
});

test('«Posticipa» quando il task si è spostato: la volta nuova avvisa lo stesso', async () => {
  const A = persona('anna'), adesso = Date.now(), [t, r] = await A.task({ ...quando(adesso), repeat: 'FREQ=DAILY' }, [[0]]);
  const [x] = await giro();
  await A.cambia(t, { due_date: domani });
  assert.equal((await A.chiama(`/api/tasks/${t}/snooze`, { minutes: 10, reminders: x.reminders })).status, 200);
  assert.notEqual(M.reminderAt(riga('tasks', t), riga('reminders', r)), null);
  const [nuovo] = vivi(t, A.id).filter((y) => y.id !== r), alle = new Date(nuovo.at).getTime();
  assert.ok(alle >= adesso + 10 * MIN && alle < Date.now() + 11 * MIN);
});

test('«Posticipa» quando il task si è spostato: la sveglia resta una sveglia, e ripetendo non ne nascono altre', async () => {
  const A = persona('anna'), B = persona('bea'), adesso = Date.now(), [t, r] = await A.task({ ...quando(adesso), repeat: 'FREQ=DAILY' }, [[0, 'alarm']]), [, diBea] = await B.task({}, [[0]]);
  await giro();
  await A.cambia(t, { due_date: domani });
  const nuovi = () => vivi(t, A.id).filter((y) => y.id !== r).map((y) => y.type), posticipa = (reminders) => A.chiama(`/api/tasks/${t}/snooze`, { minutes: 10, reminders });
  // Un minuto può cambiare fra due richieste: si riprova finché cadono nello stesso.
  let due;
  do { db.raw.prepare('DELETE FROM reminders WHERE task_id = ? AND id != ?').run(t, r); due = M.stamp(Date.now()); await posticipa([r]); await posticipa([r]); } while (M.stamp(Date.now()) !== due);
  assert.deepEqual(nuovi(), ['alarm']);
  // Id di un altro, o che non esistono: non nasce niente e lo dice.
  for (const x of [[diBea], ['non-esiste']]) assert.equal((await posticipa(x)).status, 409);
  assert.deepEqual(nuovi(), ['alarm']);
});

test('«Fatto»: spegne gli altri avvisi del task, non l’istante preciso di un ricorrente', async () => {
  const A = persona('anna'), adesso = Date.now(), poi = M.stamp(adesso + 5 * MIN), w = quando(adesso + 10 * MIN);
  const [una] = await A.task(w, [[10], [0], [poi]]), [serie, , , preciso] = await A.task({ ...w, repeat: 'FREQ=DAILY' }, [[10], [0], [poi]]);
  assert.equal((await giro()).length, 2);
  for (const t of [una, serie]) assert.equal((await A.chiama(`/api/tasks/${t}/done`, {})).status, 200);
  const fra = db.dueReminders(adesso + 11 * MIN).filter((a) => a.user_id === A.id);
  assert.deepEqual(fra.map((a) => [a.task.id, a.reminders.map((r) => r.id)]), [[serie, [preciso]]]);
  assert.equal(M.reminderAlerts(riga('tasks', serie), vivi(serie, A.id)).length, 3, 'domani tornano gli anticipi');
});

test('«Posticipa» a quota 700: se ne deve nascere uno nuovo lo dice', async () => {
  const A = persona('anna'), [t] = await A.task({}, Array.from({ length: 700 }, () => [0]));
  const r = await A.chiama(`/api/tasks/${t}/snooze`, { minutes: 10, reminders: [] });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /700/);
});

test('l’istante preciso di un ricorrente porta il segno che lo tiene a schermo dopo «Fatto»', async () => {
  const A = persona('anna'), adesso = Date.now(), w = quando(adesso), preciso = M.stamp(adesso);
  const [una] = await A.task(w, [[preciso]]), [serie] = await A.task({ ...w, repeat: 'FREQ=DAILY' }, [[30], [preciso]]);
  const segni = (await giro()).map((x) => [x.taskId, !!x.keep]);
  assert.deepEqual(segni.sort(), [[una, false], [serie, false], [serie, true]].sort());
});

// ── Service worker ───────────────────────────────────────────
test('browser: i due avvisi restano, le azioni portano i loro promemoria, «Fatto» chiude gli altri', async () => {
  const su = {}, chiuse = [], mostrate = new Map(), chieste = [];
  let esito = 200;
  const self = { addEventListener: (k, f) => { su[k] = f; }, clients: { matchAll: async () => [], openWindow() {} },
    registration: { getNotifications: async () => [...mostrate.values()],
      showNotification: async (title, o) => { mostrate.set(o.tag, { title, ...o, close() { mostrate.delete(o.tag); chiuse.push(o.tag); } }); } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/sw.js'), 'utf8'), { self, location: { origin: 'https://x' }, URL, Response, caches: {},
    fetch: async (url, o) => { chieste.push([url, JSON.parse(o.body)]); return { ok: esito === 200, status: esito }; } });
  const lancia = async (tipo, e) => { let p; su[tipo]({ ...e, waitUntil: (x) => { p = x; } }); await p; };
  const A = persona('anna'), [t] = await A.task(quando(Date.now()), [[0], [30]]);
  const due = await giro(), arriva = (d) => lancia('push', { data: { json: () => d, text: () => '' } });
  for (const d of [...due, { title: 'Altro', tag: 'task-altro', taskId: 'altro' }]) await arriva(d);
  assert.equal(mostrate.size, 3);
  await lancia('notificationclick', { action: 'snooze', notification: mostrate.get(due[0].tag) });
  assert.deepEqual(JSON.parse(JSON.stringify(chieste.pop())), [`/api/tasks/${t}/snooze`, { minutes: 10, reminders: due[0].reminders }]);
  assert.equal(mostrate.size, 2);
  // Non salvato: torna con i suoi dati, e gli altri restano.
  await arriva(due[0]);
  esito = 403;
  await lancia('notificationclick', { action: 'done', notification: mostrate.get(due[0].tag) });
  assert.deepEqual([mostrate.size, mostrate.get(due[0].tag).data.reminders], [3, due[0].reminders]);
  esito = 200;
  await lancia('notificationclick', { action: 'done', notification: mostrate.get(due[0].tag) });
  assert.deepEqual([...mostrate.keys()], ['task-altro']);
  // Un commento non letto e l'istante preciso di un ricorrente restano.
  await arriva(due[0]); await arriva(due[1]);
  await arriva({ title: 'Bea ha commentato', tag: 'comment-' + t, taskId: t });
  await arriva({ title: 'Preciso', tag: 'preciso', taskId: t, reminders: ['x'], keep: true });
  await lancia('notificationclick', { action: 'done', notification: mostrate.get(due[0].tag) });
  assert.deepEqual([...mostrate.keys()], ['task-altro', 'comment-' + t, 'preciso']);
});
