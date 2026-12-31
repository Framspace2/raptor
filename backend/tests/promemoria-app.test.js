// Promemoria nell'app (#265; ADR 0019): archivio, coda, migrazione dei dati del telefono e
// convivenza con un server 0.6.1. Store vero e server vero via HTTP; l'app 0.6.1 è quella
// vera (fixtures/store-0.6.1.js), il telefono è un sostituto che annota ciò che riceve.
const { test, before, after } = require('node:test');
const strict = require('node:assert/strict');
// Le righe dello store nascono in un altro contesto: conta il contenuto, non il prototipo.
const puro = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
const assert = Object.assign((...a) => strict(...a), strict, { deepEqual: (a, b, m) => strict.deepEqual(puro(a), puro(b), m) });
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-proapp-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000', TZ: 'Europe/Rome' });
const { app } = require('../server');
const db = require('../db');
const M = require('../public/js/model.js');
const [RaptorPlan, RaptorActivity, RaptorCalendario] = ['plan', 'activity', 'calendario'].map((x) => require(`../public/js/${x}.js`));
const leggi = (f) => fs.readFileSync(path.join(__dirname, f), 'utf8');
const NUOVA = leggi('../public/js/store.js'), VECCHIA = leggi('fixtures/store-0.6.1.js');

let server, base, n = 0;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const MIN = 60000, ORA = 3600000;
const domani = M.addDays(M.today(), 1), dopodomani = M.addDays(M.today(), 2);
const ms = (giorno, hm) => new Date(`${giorno}T${hm}`).getTime();
const quando = (x) => { const [due_date, due_time] = M.stamp(x).split('T'); return { due_date, due_time }; };
const pausa = () => new Promise((r) => setTimeout(r, 3));
const persona = (nome = 'anna') => db.createUser({ username: `${nome}-${++n}`, password: 'password-lunga' }).id;
const sulServer = (tid, uid) => db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? AND deleted = 0 ORDER BY offset_min DESC, at').all(tid).filter((r) => uid == null || r.user_id === uid);
const valori = (list) => list.map((r) => [r.type, r.at || r.offset_min]);

// Un telefono. rete.vecchio: il server si comporta da 0.6.1, cioè non riceve né manda i promemoria.
function telefono({ uid, mem = new Map(), codice = NUOVA, rete = {} } = {}) {
  const collega = (id) => ({ url: base, token: db.createDevice(id, 'prova') });
  if (uid) mem.set('raptor.server', JSON.stringify(collega(uid)));
  const T = { mem, rete, passati: [], azioni: [], inviati: [] };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const RaptorNative = { setReminders: (l) => T.passati.push(JSON.parse(l)), takeActions: () => JSON.stringify(T.azioni.splice(0)) };
  const window = { RaptorModel: M, RaptorPlan, RaptorActivity, RaptorCalendario, RaptorNative, dispatchEvent() {}, addEventListener() {} };
  vm.runInNewContext(codice, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, AbortController, crypto,
    fetch: async (url, o) => {
      if (rete.giu) throw new TypeError('Rete assente');
      const sync = url.endsWith('/api/sync') && o.body, body = sync && JSON.parse(o.body);
      if (sync) T.inviati.push(JSON.parse(o.body));
      if (sync && rete.vecchio) { delete body.reminders; o = { ...o, body: JSON.stringify(body) }; }
      const res = await fetch(url, { ...o, signal: undefined });
      // Arrivato, ma la risposta si perde.
      if (sync && rete.persa) { rete.persa--; await res.text(); throw new TypeError('Rete caduta'); }
      return res;
    } });
  const S = Object.assign(T, window.RaptorStore);
  if (!uid && !mem.has('raptor.server')) S.start();
  S.collega = (id) => S.setServer(collega(id));
  S.tutto = async () => { for (let i = 0; i < 6; i++) await S.sync(); assert.equal(S.status().error, null); assert.equal(S.conflicts().length, 0); assert.equal(S.pending(), false); };
  S.suona = () => { S.scheduleNative(); return S.passati.at(-1); };
  S.miei = (tid) => valori(S.myReminders(tid)).sort();
  return S;
}
// Il server 0.6.1 si aggiorna: per ogni persona la migrazione fa una riga sola, con l'id ricavato,
// il valore che il task aveva nei campi vecchi e updated_at 1.
function aggiornaServer(rete, tid) {
  rete.vecchio = false;
  const righe = sulServer(tid);
  db.raw.prepare('DELETE FROM reminders WHERE task_id = ?').run(tid);
  for (const u of new Set(righe.map((r) => r.user_id))) {
    const r = M.legacyFields(db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(tid), righe.filter((x) => x.user_id === u));
    if (r.remind !== 'none') db.raw.prepare('INSERT INTO reminders (id, task_id, user_id, created_by, type, offset_min, updated_at, deleted, rev) VALUES (?, ?, ?, ?, ?, ?, 1, 0, ?)').run(M.reminderId(tid, u), tid, u, u, r.remind, r.remind_offset, righe[0].rev);
  }
}
const riapri = (S, x = {}) => telefono({ mem: S.mem, rete: S.rete, ...x });

// ── Migrazione dei dati del telefono ─────────────────────────
// L'app 0.6.1 senza server, con quello che la migrazione deve portare.
async function vecchiDati() {
  const V = telefono({ codice: VECCHIA });
  const t = {};
  for (const [k, x] of Object.entries({
    semplice: { remind: 'notify' }, anticipo: { remind: 'alarm', remind_offset: 30 }, posticipato: { remind: 'notify' }, fatto: { remind: 'notify' }, eliminato: { remind: 'notify' }, niente: {},
    senzaOra: { remind: 'notify', due_time: null },
  })) t[k] = V.saveTask({ title: k, due_date: domani, due_time: '15:00', ...x }).id;
  V.snooze(t.posticipato, 10);
  V.toggleDone(t.fatto);
  V.deleteTask(t.eliminato);
  await pausa();
  return { V, t };
}

test('app senza server: la migrazione porta ogni avviso, si ripete senza doppioni e il telefono riceve gli stessi', async () => {
  const { V, t } = await vecchiDati(), prima = V.suona();
  const S = riapri(V);
  const attesi = { semplice: [['notify', 0]], anticipo: [['alarm', 30]], posticipato: [['notify', 0]], fatto: [['notify', 0]], eliminato: [['notify', 0]], niente: [], senzaOra: [['notify', 0]] };
  for (const k in attesi) assert.deepEqual(S.miei(t[k]), attesi[k], k);
  // Per la 0.6.1 l'id è quello del task: ora sta a parte.
  // Il testo no: la 0.6.1 scriveva il giorno visto da quando programmava l'avviso.
  const campi = (l) => l.map(({ id, task, at, alarm, local, title }) => ({ task: task || id, at, alarm, local, title }));
  assert.deepEqual(campi(S.suona()), campi(prima));
  assert.equal(prima.length, 4);
  // Chiuso ed eliminato ritrovano il loro.
  S.toggleDone(t.fatto); S.saveTask({ id: t.eliminato, deleted: 0 });
  assert.equal(S.suona().length, 6);
  // Interrotta prima di segnarla fatta: le stesse righe.
  const righe = (X) => Object.keys(X.snapshot().reminders).sort(), una = righe(riapri(S));
  const d = JSON.parse(S.mem.get('raptor.data.v1'));
  delete d.rem;
  S.mem.set('raptor.data.v1', JSON.stringify(d));
  assert.deepEqual(righe(riapri(S)), una);
});

test('primo collegamento dei dati migrati: una riga per promemoria, con l’id del server', async () => {
  const { V, t } = await vecchiDati(), uid = persona(), S = riapri(V);
  S.saveReminder({ task_id: t.semplice, offset_min: 60 });
  S.collega(uid); await S.tutto();
  assert.deepEqual(valori(sulServer(t.semplice)), [['notify', 60], ['notify', 0]]);
  assert.deepEqual([sulServer(t.anticipo), sulServer(t.fatto)].map((l) => l.map((r) => [r.id, r.user_id])), [[[M.reminderId(t.anticipo, uid), uid]], [[M.reminderId(t.fatto, uid), uid]]]);
  const P = telefono({ uid }); await P.tutto();
  for (const k of ['semplice', 'anticipo', 'fatto', 'niente']) assert.deepEqual(P.miei(t[k]), S.miei(t[k]), k);
  assert.deepEqual(P.suona().map((r) => r.at).sort(), S.suona().map((r) => r.at).sort());
  // Scollegato e ricollegato: niente doppioni.
  S.setServer(null); S.collega(uid); await S.tutto();
  assert.equal(sulServer(t.semplice).length, 2);
});

test('telefono 0.6.1 scollegato, aggiornato e ricollegato: valgono i promemoria che il server ha adesso', async () => {
  const uid = persona(), W = telefono({ uid });
  const [a, b, c] = ['a', 'b', 'c'].map((title) => W.saveTask({ title, due_date: domani, due_time: '15:00', remind: 'notify' }).id);
  await W.tutto();
  const V = telefono({ uid, codice: VECCHIA });
  for (let i = 0; i < 3; i++) await V.sync();
  V.setServer(null);
  await pausa();
  V.saveTask({ id: b, remind: 'alarm', remind_offset: 10 });
  W.deleteReminder(W.myReminders(c)[0].id);
  await W.tutto(); await pausa();
  const S = riapri(V);
  assert.deepEqual([S.miei(a), S.miei(b)], [[['notify', 0]], [['alarm', 10]]]);
  S.collega(uid); await S.tutto(); await W.tutto();
  for (const X of [S, W]) assert.deepEqual([X.miei(a), X.miei(b), X.miei(c)], [[['notify', 0]], [['alarm', 10]], []]);
  assert.equal(sulServer(a)[0].id, W.myReminders(a)[0].id);
});

test('un altro account sullo stesso server: i promemoria seguono le copie dei task', async () => {
  const { V, t } = await vecchiDati(), uno = persona(), due = persona('bea'), S = riapri(V);
  S.collega(uno); await S.tutto();
  S.setServer(null); S.collega(due); await S.tutto();
  const copia = S.tasks().find((x) => x.title === 'anticipo');
  assert.notEqual(copia.id, t.anticipo);
  assert.deepEqual(sulServer(copia.id).map((r) => [r.id, r.user_id, r.created_by, r.offset_min]), [[M.reminderId(copia.id, due), due, due, 30]]);
  assert.deepEqual(sulServer(t.anticipo).map((r) => r.user_id), [uno]);
  assert.deepEqual(S.miei(copia.id), [['alarm', 30]]);
});

// ── App che si aggiorna col server già nuovo ─────────────────
test('app 0.6.1 con modifiche in coda, aggiornata: rilegge da zero e le modifiche arrivano sul promemoria giusto', async () => {
  const uid = persona(), W = telefono({ uid });
  const ids = ['tocca', 'togli', 'fermo'].map((title) => W.saveTask({ title, due_date: domani, due_time: '15:00', remind: 'notify' }).id);
  W.saveReminder({ task_id: ids[2], at: `${domani}T08:00` });
  await W.tutto();
  // Aperta due volte, come un'app in uso: la prima riapertura rilegge comunque tutto.
  const V0 = telefono({ uid, codice: VECCHIA }); await V0.sync();
  const V = riapri(V0, { codice: VECCHIA });
  for (let i = 0; i < 3; i++) await V.sync();
  V.rete.giu = true;
  V.saveTask({ id: ids[0], remind_offset: 45 }); V.saveTask({ id: ids[1], remind: 'none' });
  const nuovo = V.saveTask({ title: 'nuovo', due_date: domani, due_time: '18:00', remind: 'alarm' }).id;
  await pausa();
  V.rete.giu = false;
  const S = riapri(V);
  assert.ok(S.snapshot().since > 0);
  await S.tutto();
  assert.deepEqual(S.inviati.map((b) => Array.isArray(b.reminders)), S.inviati.map(() => true), 'annuncia sempre i promemoria');
  assert.equal(S.inviati[1].since, 0);
  assert.deepEqual([...ids, nuovo].map((x) => valori(sulServer(x))), [[['notify', 45]], [], [['notify', 0], ['notify', `${domani}T08:00`]], [['alarm', 0]]]);
  assert.deepEqual([...ids, nuovo].map((x) => S.miei(x)), [[['notify', 45]], [], [['notify', 0], ['notify', `${domani}T08:00`]].sort(), [['alarm', 0]]]);
});

// ── App nuova con un server 0.6.1 ────────────────────────────
test('server 0.6.1: i promemoria restano in coda e suonano, il task porta il primo; aggiornato, partono senza doppioni', async () => {
  const uid = persona(), rete = { vecchio: true }, S = telefono({ uid, rete });
  await S.tutto();
  const t = S.saveTask({ title: 'Due', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await S.tutto();
  const mezzora = S.saveReminder({ task_id: t, type: 'alarm', offset_min: 30 }).id;
  S.saveReminder({ task_id: t, at: `${domani}T08:00` });
  await S.tutto();
  assert.ok(S.inviati.every((b) => b.reminders.length === 0));
  assert.deepEqual(S.suona().map((r) => [r.at, r.alarm]), [[ms(domani, '08:00'), false], [ms(domani, '14:30'), true], [ms(domani, '15:00'), false]]);
  assert.deepEqual(valori(sulServer(t)), [['alarm', 30]], 'nei campi vecchi il primo');
  aggiornaServer(rete, t);
  await S.tutto();
  assert.deepEqual(valori(sulServer(t)), [['alarm', 30], ['notify', 0], ['notify', `${domani}T08:00`]]);
  assert.equal(S.myReminders(t).length, 3);
  // Quello che portava il task ha l'id della migrazione, qui e là; una notifica col vecchio lo trova.
  assert.equal(sulServer(t).find((r) => r.offset_min === 30).id, M.reminderId(t, uid));
  assert.ok(!S.myReminders(t).some((r) => r.id === mezzora));
  const P = telefono({ uid }); await P.tutto();
  assert.deepEqual(P.miei(t), S.miei(t));
});

test('server 0.6.1: tolto quello che portava il task, dopo l’aggiornamento non torna', async () => {
  const uid = persona(), rete = { vecchio: true }, S = telefono({ uid, rete });
  await S.tutto();
  const t = S.saveTask({ title: 'Uno via', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  S.saveReminder({ task_id: t, offset_min: 30 });
  S.deleteReminder(S.myReminders(t).find((r) => r.offset_min === 0).id);
  await S.tutto();
  assert.equal(S.task(t).remind_offset, 30);
  aggiornaServer(rete, t); await S.tutto();
  assert.deepEqual(valori(sulServer(t)), [['notify', 30]]);
});

test('server 0.6.1: quello che cambia un altro dispositivo nel task arriva nel promemoria', async () => {
  const uid = persona(), rete = { vecchio: true }, S = telefono({ uid, rete }), V = telefono({ uid, codice: VECCHIA, rete });
  const t = V.saveTask({ title: 'Di là', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await V.sync(); await S.tutto();
  assert.deepEqual(S.miei(t), [['notify', 0]]);
  assert.equal(S.unsent(), false, 'arrivato dal server: non è una modifica');
  await pausa();
  for (let i = 0; i < 2; i++) await V.sync();
  V.saveTask({ id: t, remind: 'alarm', remind_offset: 15 }); await V.sync(); await S.tutto();
  assert.deepEqual(S.miei(t), [['alarm', 15]]);
  const until = Date.now() + 40 * MIN;
  V.snooze(t, 40); await V.sync(); await S.tutto();
  assert.ok(Math.abs(S.suona()[0].at - until) < 5000);
  await pausa();
  V.saveTask({ id: t, remind: 'none' }); await V.sync(); await S.tutto();
  assert.deepEqual([S.miei(t), S.suona()], [[], []]);
});

// ── Che cosa suona ───────────────────────────────────────────
test('il telefono: ogni avviso col suo id, quelli insieme una volta; già avvisato dal server non fa tacere', async () => {
  const uid = persona(), S = telefono({ uid }); await S.tutto();
  const t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  const insieme = S.saveReminder({ task_id: t, type: 'alarm', at: `${domani}T15:00` }).id, prima = S.saveReminder({ task_id: t, at: `${domani}T09:00` }).id, zero = S.myReminders(t).find((r) => r.offset_min === 0).id;
  const attesi = [[prima, t, [prima], ms(domani, '09:00'), false], [zero, t, [zero, insieme], ms(domani, '15:00'), true]];
  const visti = () => S.suona().map((r) => [r.id, r.task, r.reminders.slice().sort(), r.at, r.alarm]);
  for (const a of attesi) a[2].sort();
  assert.deepEqual(visti(), attesi);
  await S.tutto();
  db.raw.prepare('UPDATE reminders SET notified_at = ?, rev = rev + 100000000 WHERE id = ?').run(`${domani}T09:00`, prima);
  S.saveTask({ id: t, title: 'T2' }); await S.tutto();
  assert.equal(S.myReminders(t).find((r) => r.id === prima).notified_at, `${domani}T09:00`);
  assert.deepEqual(visti(), attesi);
});

test('il testo dell’avviso ha «Domani» e «Oggi» legati al loro giorno, e la data per tutti gli altri', () => {
  const S = telefono();
  const testi = (id) => S.suona().filter((r) => r.task === id || r.id.startsWith(`ev:${id}:`)).map((r) => [r.body, r.dated]);
  const data = (g) => `${Number(g.slice(8))} ${M.MESI_B[Number(g.slice(5, 7)) - 1]}`;
  for (const due_date of [domani, M.addDays(domani, 9)]) {
    const t = S.saveTask({ title: 'Fai cose', due_date, due_time: '17:00', remind: 'notify' }), prima = M.addDays(due_date, -1);
    const atteso = [`${data(due_date)} alle 17:00 · In arrivo`, { [prima]: 'Domani alle 17:00 · In arrivo', [due_date]: 'Oggi alle 17:00 · In arrivo' }];
    S.saveReminder({ task_id: t.id, offset_min: 1440 });
    assert.deepEqual(testi(t.id), [atteso, atteso]);
  }
  const e = S.saveEvent({ title: 'Cena', start_date: domani, end_date: domani, start_time: '20:00', end_time: '21:00', remind: 'notify', remind_offset: 0 });
  assert.deepEqual(testi(e.id), [[`${data(domani)} alle 20:00–21:00`, { [M.addDays(domani, -1)]: 'Domani alle 20:00–21:00', [domani]: 'Oggi alle 20:00–21:00' }]]);
});

test('progetto condiviso: ognuno i suoi, li vede tutti; eliminato l’autore avvisa il proprietario e non gli altri', async () => {
  const [a, b, c] = ['anna', 'bea', 'carla'].map(persona), [A, B, C] = [a, b, c].map((uid) => telefono({ uid }));
  const p = A.saveProject({ name: 'Nostro' }).id;
  await A.tutto();
  db.shareProject(a, p, b, 'write'); db.shareProject(a, p, c, 'read');
  await B.tutto(); await C.tutto();
  const t = B.saveTask({ title: 'Di Bea', project_id: p, due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await B.tutto(); await A.tutto(); await C.tutto();
  assert.deepEqual([A, B, C].map((X) => X.suona().length), [0, 1, 0]);
  assert.deepEqual([A.task(t).remind, B.task(t).remind, A.reminders(t).map((r) => r.user_id)], ['none', 'notify', [b]]);
  // Quello di Bea non è di Anna, che però può metterne uno per Carla.
  assert.equal(A.canEditReminder(A.reminders(t)[0]), false);
  assert.equal(A.deleteReminder(A.reminders(t)[0].id), A.reminders(t)[0]);
  A.saveReminder({ task_id: t, offset_min: 60, user_id: c });
  // In sola lettura si mettono e si posticipano i propri, non quelli di altri.
  C.saveReminder({ task_id: t, offset_min: 5 });
  assert.equal(C.saveReminder({ task_id: t, offset_min: 5, user_id: a }), null);
  await A.tutto(); await C.tutto();
  assert.deepEqual(valori(sulServer(t, c)), [['notify', 60], ['notify', 5]]);
  assert.equal(C.takeLost(), null);
  db.deleteUser(b);
  await A.tutto(); await C.tutto();
  assert.deepEqual([A.miei(t), C.miei(t)], [[['notify', 0]], [['notify', 5], ['notify', 60]].sort()]);
  assert.equal(A.reminders(t).some((r) => r.user_id === b), false);
});

test('eliminato l’autore, con un server 0.6.1: solo proprietario e assegnati (#256)', () => {
  const p = (role, owner) => ({ role, owner, people: [{ id: 1 }, { id: 2 }, { id: 3 }] }), t = { created_by: null, assignees: [3] };
  assert.deepEqual([[1, p('owner')], [2, p('write', 'Anna')], [3, p('read', 'Anna')], [2, p('owner', 'Anna')]].map(([me, x]) => M.remindsMe(t, me, x)), [true, false, true, false]);
  assert.deepEqual([M.remindsMe(t, null, p('write')), M.remindsMe({}, 1, null), M.remindsMe({}, 1, {})], [true, true, true], 'senza server, senza progetto o in uno nato qui');
});

test('«Posticipa» sposta solo quello che ha suonato; se il task si è spostato ne nasce uno', async () => {
  const uid = persona(), S = telefono({ uid }), adesso = quando(Date.now() - 2 * MIN);
  await S.tutto();
  const t = S.saveTask({ title: 'T', ...adesso, remind: 'notify' }).id, dopo = S.saveReminder({ task_id: t, at: M.stamp(Date.now() + ORA) }).id;
  const [suona] = S.alerts(Date.now() - 5 * MIN, Date.now()), rang = suona.reminders.map((r) => r.id);
  S.snooze(t, 10, rang);
  const at = () => S.alerts(Date.now()).map((a) => [Math.round((a.at - Date.now()) / MIN), a.reminders.map((r) => r.id)]);
  assert.deepEqual(at()[0], [10, rang]);
  assert.equal(at()[1][1][0], dopo);
  assert.equal(S.task(t).due_time, adesso.due_time);
  await S.tutto();
  assert.ok(sulServer(t).find((r) => r.id === rang[0]).snoozed_to > Date.now());
  S.saveTask({ id: t, ...quando(Date.now() + 5 * ORA) });
  S.snooze(t, 10, rang);
  assert.equal(S.myReminders(t).length, 3);
  assert.deepEqual(S.myReminders(t).find((r) => ![rang[0], dopo].includes(r.id)).offset_min, null);
  assert.equal(S.alerts(Date.now() + 4 * ORA).length, 1, 'la volta nuova suona lo stesso');
});

test('azioni dal telefono: con l’id del promemoria, o del task se vengono dalla 0.6.1', async () => {
  const S = telefono(), un = S.saveTask({ title: 'T', ...quando(Date.now() - 2 * MIN), remind: 'notify' }).id, altro = S.saveReminder({ task_id: un, type: 'alarm', at: M.stamp(Date.now() - MIN) }).id;
  const [a, b] = S.suona(), fra = Date.now() + 10 * MIN;
  assert.deepEqual([a.id, a.task, b.id, b.task], [S.myReminders(un).find((r) => r.offset_min === 0).id, un, altro, un]);
  S.azioni.push({ type: 'snooze', id: b.id, task: un, reminders: b.reminders, at: fra, rang: b.at });
  S.takeNativeActions();
  assert.deepEqual(S.myReminders(un).map((r) => r.snoozed_to), [null, fra]);
  S.azioni.push({ type: 'snooze', id: un, at: fra + 1, rang: a.at });
  S.takeNativeActions();
  assert.deepEqual(S.myReminders(un).map((r) => r.snoozed_to), [fra + 1, fra]);
  S.azioni.push({ type: 'done', id: b.id, rang: fra });
  S.takeNativeActions();
  assert.equal(S.task(un).status, 'done');
  // Il promemoria intanto non c'è più: vale il task.
  S.toggleDone(un);
  S.azioni.push({ type: 'done', id: 'sparito', task: un, reminders: ['sparito'], rang: a.at });
  S.takeNativeActions();
  assert.equal(S.task(un).status, 'done');
});

test('«Posticipa» dal telefono dopo che un sync ha scambiato gli id: decide l’ora a cui è suonato', () => {
  for (const suonato of [0, 1]) {
    const S = telefono(), t = S.saveTask({ title: 'T', ...quando(Date.now() - 2 * MIN), remind: 'notify' }).id;
    S.saveReminder({ task_id: t, offset_min: 5 });
    const avvisi = S.suona(), a = avvisi[suonato], fra = Date.now() + 10 * MIN;
    // L'id del secondo era del primo: chi è suonato prima dello scambio lo porta ancora.
    S.snapshot().moved = { [avvisi[1].id]: { to: avvisi[0].id, at: Date.now() } };
    S.azioni.push({ type: 'snooze', id: avvisi[1].id, task: t, reminders: [avvisi[1].id], at: fra, rang: a.at });
    S.takeNativeActions();
    assert.deepEqual(S.myReminders(t).filter((r) => r.snoozed_to).map((r) => [r.id, r.snoozed_to]), [[a.id, fra]]);
  }
});

test('il telefono sa quale avviso resta dopo «Fatto»: solo l’istante preciso di un ricorrente', () => {
  const S = telefono();
  for (const repeat of ['none', 'FREQ=DAILY']) {
    const t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify', repeat }).id;
    S.saveReminder({ task_id: t, at: `${domani}T09:00` });
    assert.deepEqual(S.suona().filter((r) => r.task === t).map((r) => r.stays), [repeat !== 'none', false], repeat);
  }
});

test('in sola lettura «Fatto» non chiude il task: sul telefono gli altri avvisi restano', async () => {
  const a = persona(), b = persona('bea'), A = telefono({ uid: a }), p = A.saveProject({ name: 'Casa' }).id;
  const t = A.saveTask({ title: 'T', project_id: p, due_date: domani, due_time: '15:00' }).id;
  await A.tutto();
  db.shareProject(a, p, b, 'read');
  const B = telefono({ uid: b }); await B.tutto();
  for (const at of ['09:00', '10:00']) B.saveReminder({ task_id: t, at: `${domani}T${at}` });
  const [primo] = B.suona();
  assert.deepEqual(B.suona().map((r) => r.stays), [true, true]);
  B.azioni.push({ type: 'done', id: primo.id, task: t, reminders: primo.reminders, rang: primo.at });
  B.takeNativeActions();
  assert.equal(B.task(t).status, 'todo');
  assert.equal(B.suona().length, 2);
});

test('al telefono i 450 avvisi più vicini, anche con più promemoria per task', () => {
  const S = telefono(), attesi = [];
  for (let i = 0; i < 240; i++) {
    const at = Date.now() + (i + 2) * ORA, t = S.saveTask({ title: `T${i}`, ...quando(at), remind: 'notify' }).id;
    S.saveReminder({ task_id: t, offset_min: 30 });
    attesi.push(...S.alerts(0, Infinity, [S.task(t)]).map((a) => a.at));
  }
  assert.deepEqual(S.suona().map((r) => r.at), attesi.sort((x, y) => x - y).slice(0, 450));
});

// ── Modifiche al task ────────────────────────────────────────
for (const conServer of [false, true]) test(`task cambiato, ${conServer ? 'con' : 'senza'} server: gli anticipi lo seguono e l’istante preciso resta`, async () => {
  const S = telefono(conServer ? { uid: persona() } : {}), fine = async () => { if (conServer) { await S.tutto(); } else await pausa(); };
  const nuovo = (x = {}) => { const t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify', ...x }).id; S.saveReminder({ task_id: t, offset_min: 30 }); S.saveReminder({ task_id: t, at: `${domani}T08:00` }); return t; };
  const ore = (t) => S.alerts(0, Infinity, [S.task(t)]).map((a) => M.stamp(a.at));
  // Ricorrente che avanza, anche spuntato prima dell'istante preciso.
  const r = nuovo({ repeat: 'FREQ=DAILY' }); await fine();
  S.toggleDone(r); await fine();
  assert.deepEqual(ore(r), [`${domani}T08:00`, `${dopodomani}T14:30`, `${dopodomani}T15:00`]);
  // Tolta l'ora vanno via gli anticipi, e rimettendola non tornano.
  const o = nuovo(); await fine();
  S.saveTask({ id: o, due_time: null, remind: S.task(o).remind }); await fine();
  assert.deepEqual([ore(o), S.task(o).remind], [[`${domani}T08:00`], 'none']);
  S.saveTask({ id: o, due_time: '16:00' }); await fine();
  assert.deepEqual(ore(o), [`${domani}T08:00`]);
  // Chiuso o eliminato tace; tornando li ritrova.
  const e = nuovo(); await fine();
  S.toggleDone(e); await fine(); assert.deepEqual(ore(e), []);
  S.toggleDone(e); await fine(); assert.equal(ore(e).length, 3);
  S.deleteTask(e); await fine(); assert.deepEqual(ore(e), []);
  S.saveTask({ id: e, deleted: 0 }); await fine(); assert.equal(ore(e).length, 3);
  // Una sola volta della serie: gli anticipi per tutte e due, l'istante preciso alla serie.
  for (const giorno of [domani, dopodomani]) {
    const s = nuovo({ repeat: 'FREQ=DAILY' }); await fine();
    const una = S.moveTaskOccurrence(s, giorno, { due_time: '18:00' }).id; await fine();
    assert.deepEqual([S.miei(una), S.myReminders(s).filter((x) => x.at).length], [[['notify', 0], ['notify', 30]], 1], giorno);
    assert.deepEqual(ore(una), [`${giorno}T17:30`, `${giorno}T18:00`]);
    assert.ok(S.tasks().filter((x) => x.title === 'T' && M.isRepeat(x.repeat)).every((x) => S.myReminders(x.id).filter((y) => !y.at).length === 2));
    for (const x of S.tasks()) S.deleteTask(x.id);
  }
});

test('l’interfaccia di prima scrive remind: cambia quel promemoria e lascia gli altri', async () => {
  const uid = persona(), S = telefono({ uid }), t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  S.saveReminder({ task_id: t, at: `${domani}T08:00` });
  S.saveTask({ id: t, remind: 'alarm', remind_offset: 15 });
  assert.deepEqual([S.miei(t), S.task(t).remind_at], [[['alarm', 15], ['notify', `${domani}T08:00`]], ms(domani, '14:45')]);
  S.saveTask({ id: t, title: 'Solo il titolo', remind: 'alarm', remind_offset: 15 });
  assert.equal(S.myReminders(t).length, 2);
  S.saveTask({ id: t, remind: 'none', remind_offset: 0 });
  await S.tutto();
  assert.deepEqual([valori(sulServer(t)), S.task(t).remind], [[['notify', `${domani}T08:00`]], 'none']);
});

// ── Coda ─────────────────────────────────────────────────────
test('spostato in coda dal progetto che si elimina: il task resta coi suoi promemoria', async () => {
  const uid = persona(), S = telefono({ uid }), [da, a] = ['Da', 'A'].map((name) => S.saveProject({ name }).id);
  const t = S.saveTask({ title: 'T', project_id: da, due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await S.tutto();
  S.rete.giu = true;
  S.saveTask({ id: t, project_id: a }); S.saveReminder({ task_id: t, offset_min: 30 }); S.deleteProject(da);
  await S.sync();
  S.rete.giu = false;
  await S.tutto();
  assert.deepEqual([db.visibleTask(uid, t).project_id, valori(sulServer(t))], [a, [['notify', 30], ['notify', 0]]]);
});

test('tolta l’ora e messo un avviso nuovo, tutto in coda: resta quello nuovo', async () => {
  const uid = persona(), S = telefono({ uid }), t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await S.tutto();
  S.rete.giu = true;
  S.saveTask({ id: t, due_time: null }); S.saveReminder({ task_id: t, type: 'alarm', offset_min: 0 });
  S.rete.giu = false;
  await S.tutto();
  assert.deepEqual([valori(sulServer(t)), S.miei(t)], [[['alarm', 0]], [['alarm', 0]]]);
});

test('anticipo reso istante preciso e poi tolta l’ora, tutto in coda: l’istante resta', async () => {
  const uid = persona(), S = telefono({ uid }), t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'none' }).id;
  const r = S.saveReminder({ task_id: t, type: 'notify', offset_min: 30 }), altro = S.saveReminder({ task_id: t, type: 'notify', offset_min: 60 });
  await S.tutto();
  S.rete.giu = true;
  S.saveReminder({ id: r.id, at: dopodomani + 'T11:00' }); S.saveTask({ id: t, due_time: null });
  S.rete.giu = false;
  await S.tutto();
  const resta = [['notify', dopodomani + 'T11:00']];
  assert.deepEqual([valori(sulServer(t)), S.miei(t)], [resta, resta]);
  assert.equal(db.raw.prepare('SELECT deleted FROM reminders WHERE id = ?').get(altro.id).deleted, 1);
});

test('istante reso anticipo altrove, e qui solo l’ora tolta: l’anticipo cade lo stesso', async () => {
  const uid = persona(), S = telefono({ uid }), W = telefono({ uid }), t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'none' }).id;
  const r = S.saveReminder({ task_id: t, type: 'notify', at: dopodomani + 'T11:00' });
  await S.tutto(); await W.tutto(); await pausa();
  W.saveReminder({ id: r.id, offset_min: 30 }); await W.tutto(); await pausa();
  assert.deepEqual(valori(sulServer(t)), [['notify', 30]]);
  S.saveTask({ id: t, due_time: null }); // non sa ancora dell'anticipo
  await S.sync(); await S.sync(); await W.sync();
  assert.deepEqual([valori(sulServer(t)), S.miei(t), W.miei(t)], [[], [], []]);
});

test('più lotti e risposta persa: ogni promemoria parte dopo il suo task e nessuno si perde', async () => {
  const uid = persona(), S = telefono({ uid, codice: NUOVA.replace('const MAX_SEND = 4e6;', 'const MAX_SEND = 1500;') });
  const ids = Array.from({ length: 12 }, (_, i) => S.saveTask({ title: 'T' + i, due_date: domani, due_time: '15:00', remind: 'notify' }).id);
  await S.syncAll();
  assert.ok(S.inviati.length > 4);
  assert.ok(ids.every((x) => sulServer(x).length === 1));
  assert.equal(S.takeLost(), null);
});

test('oltre 700: il task si salva senza l’avviso e lo si dice, dal server e senza server', async () => {
  const uid = persona(), pieno = 'pieno-prova-1';
  db.applyChanges(uid, { tasks: [{ id: pieno, title: 'Pieno', due_date: domani, updated_at: 1 }], reminders: Array.from({ length: M.MAX_REMINDERS }, (_, i) => ({ id: 'pieno-riga-' + i, task_id: pieno, type: 'notify', offset_min: i, updated_at: 1 })) });
  // Creato prima di sapere quanti ne ha: lo rifiuta il server.
  const S = telefono({ uid });
  await S.tutto();
  for (const r of S.myReminders(pieno).slice(0, 5)) delete S.snapshot().reminders[r.id];
  const t = S.saveTask({ title: 'Di troppo', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await S.tutto();
  assert.deepEqual([db.visibleTask(uid, t).title, sulServer(t), S.miei(t), S.task(t).remind], ['Di troppo', [], [], 'none']);
  assert.deepEqual({ ...S.takeLost() }, { limit: 1 });
  // Senza rete, o senza server, si conta qui.
  const P = telefono({ uid }); await P.tutto();
  P.setServer(null);
  const u = P.saveTask({ title: 'Anche questo', due_date: domani, due_time: '15:00', remind: 'notify' });
  assert.deepEqual([P.miei(u.id), u.remind, { ...P.takeLost() }], [[], 'none', { limit: 1 }]);
});

// ── Registro e ora tolta (#267) ──────────────────────────────
test('Registro: ogni persona legge solo i promemoria che riceve, chiunque li abbia messi', async () => {
  const ada = persona('ada'), lea = persona('lea'), A = telefono({ uid: ada }), L = telefono({ uid: lea });
  await A.tutto();
  const p = A.saveProject({ name: 'Casa' }); await A.tutto();
  db.shareProject(ada, p.id, lea, 'write');
  const t = A.saveTask({ title: 'Annaffiare', project_id: p.id, due_date: domani, due_time: '15:00', remind: 'notify' });
  await A.tutto(); await L.tutto();
  A.saveReminder({ task_id: t.id, type: 'alarm', offset_min: 30 });
  A.saveReminder({ task_id: t.id, type: 'notify', offset_min: 60, user_id: lea });
  await A.tutto(); await L.tutto();
  const voci = async (S) => (await S.activity({ kind: 'tasks' })).filter((e) => e.changes.some((c) => c.f === 'remind')).map((e) => [e.item_id, e.changes[0].from, e.changes[0].to, !!e.who]);
  assert.deepEqual(await voci(A), [[t.id, null, 'sveglia 30 min prima', false]]);
  assert.deepEqual(await voci(L), [[t.id, null, 'notifica 1 h prima', true]]);
});

test('Registro senza server: un cambio di promemoria è una voce sola', async () => {
  const S = telefono(), t = S.saveTask({ title: 'Latte', due_date: domani, due_time: '15:00', remind: 'notify', created_at: Date.now() - 60000 });
  const prima = (await S.activity()).length;
  S.saveReminder({ id: S.myReminders(t.id)[0].id, offset_min: 10 });
  const [e, ...resto] = await S.activity();
  assert.equal(resto.length, prima);
  assert.deepEqual(e.changes.map((c) => [c.f, c.from, c.to]).join(), 'remind,notifica all\'orario,notifica 10 min prima');
});

test('tolta l’ora, cutReminders dà gli anticipi persi di tutti, per «Annulla»', async () => {
  const ada = persona('ada'), lea = persona('lea'), A = telefono({ uid: ada }), L = telefono({ uid: lea });
  await A.tutto();
  const p = A.saveProject({ name: 'Casa' }); await A.tutto();
  db.shareProject(ada, p.id, lea, 'read');
  const t = A.saveTask({ title: 'Annaffiare', project_id: p.id, due_date: domani, due_time: '15:00', remind: 'notify' });
  await A.tutto(); await L.tutto();
  L.saveReminder({ task_id: t.id, offset_min: 60 }); await L.tutto(); await A.tutto();
  A.saveReminder({ task_id: t.id, at: domani + 'T10:00' });
  assert.equal(A.cutReminders().length, 0);
  A.saveTask({ id: t.id, due_time: null });
  assert.deepEqual(valori(A.cutReminders()).sort(), [['notify', 0], ['notify', 60]]);
  assert.deepEqual(A.miei(t.id), [['notify', domani + 'T10:00']]);
});

test('Registro senza server: solo il promemoria aggiunto dopo la creazione compare, anche subito', async () => {
  const S = telefono(), t = S.saveTask({ title: 'Tè', due_date: domani, due_time: '15:00', remind: 'notify' });
  S.saveReminder({ task_id: t.id, offset_min: 30 }, { natoColTask: true });
  assert.equal((await S.activity()).filter((e) => e.changes.some((c) => c.f === 'remind')).length, 0);
  S.saveReminder({ task_id: t.id, offset_min: 5 });
  await pausa();
  const voci = (await riapri(S).activity()).flatMap((e) => e.changes.filter((c) => c.f === 'remind'));
  assert.deepEqual(voci.map((c) => [c.f, c.from, c.to]), [['remind', null, 'notifica 5 min prima']]);
});

// ── Casi della revisione di #265 ─────────────────────────────
test('server 0.6.1 che si aggiorna: l’avviso convertito e mai toccato resta accanto a quelli aggiunti dopo', async () => {
  const uid = persona(), rete = { vecchio: true }, V = telefono({ uid, codice: VECCHIA, rete });
  const [a, b] = ['a', 'b'].map((title) => V.saveTask({ title, due_date: domani, due_time: '15:00', remind: 'alarm' }).id);
  await V.sync(); await V.sync(); await pausa();
  const S = riapri(V); await S.tutto();
  S.saveReminder({ task_id: a, offset_min: 30 });
  S.saveReminder({ task_id: b, offset_min: 10 });
  S.deleteReminder(S.myReminders(b).find((r) => r.offset_min === 0).id);
  await S.tutto();
  // Tolto dopo l'ultimo invio: il task porta ancora il valore di prima.
  const c = S.saveTask({ title: 'c', due_date: domani, due_time: '15:00' }).id;
  const tolto = S.saveReminder({ task_id: c, offset_min: 20 }).id;
  await S.tutto();
  S.deleteReminder(tolto);
  for (const t of [a, b, c]) aggiornaServer(rete, t);
  await S.tutto();
  const P = telefono({ uid }); await P.tutto();
  for (const X of [S, P]) assert.deepEqual([X.miei(a), X.miei(b), X.miei(c)], [[['alarm', 0], ['notify', 30]], [['notify', 10]], []]);
  assert.deepEqual([a, b, c].map((t) => sulServer(t).length), [2, 1, 0]);
});

test('altro account o copia ripristinata, con la prima risposta persa: nessun promemoria sparisce', async () => {
  const uno = persona(), V = telefono({ uid: uno, codice: VECCHIA });
  for (const title of ['a', 'b']) V.saveTask({ title, due_date: domani, due_time: '15:00', remind: 'notify' });
  await V.sync(); await V.sync(); await pausa();
  const C = telefono({ codice: VECCHIA });
  C.putRows({ tasks: puro(Object.values(V.snapshot().tasks)).map((t) => ({ ...t, id: `copia-${n}-${t.id.slice(0, 8)}`, project_id: null })) });
  await pausa();
  for (const X of [V, C]) {
    const uid = persona(), S = riapri(X);
    assert.equal(S.suona().length, 2);
    S.setServer(null); S.collega(uid);
    S.rete.persa = 1; await S.sync(); await S.tutto();
    assert.equal(S.suona().length, 2);
    assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND deleted = 0').get(uid).n, 2);
  }
});

test('coda della 0.6.1 all’aggiornamento dell’app: vale l’ultima modifica', async () => {
  const uid = persona(), V = telefono({ uid, codice: VECCHIA }), x = { due_date: domani, due_time: '15:00', remind: 'notify' };
  const [tolto, cambiato, perso, ora] = ['tolto', 'cambiato', 'perso', 'ora'].map((title) => V.saveTask({ title, ...x, remind_offset: title === 'ora' ? 30 : 0 }).id);
  for (const remind of ['none', 'notify']) {
    await V.sync(); await pausa();
    for (const id of [tolto, cambiato]) V.saveTask({ id, remind, remind_offset: remind === 'none' ? 0 : 20 });
  }
  await V.sync(); await V.sync(); await pausa();
  V.saveTask({ id: perso, remind: 'alarm', remind_offset: 45 });
  V.rete.persa = 1; await V.sync(); V.rete.giu = true; await pausa();
  V.saveTask({ id: perso, remind: 'notify', remind_offset: 0 });
  V.saveTask({ id: tolto, remind: 'none', remind_offset: 0 });
  V.saveTask({ id: cambiato, remind: 'alarm', remind_offset: 45 });
  V.saveTask({ id: ora, due_time: null }); V.saveTask({ id: ora, remind: 'alarm', remind_offset: 0 });
  await pausa();
  V.rete.giu = false;
  const S = riapri(V); await S.tutto();
  for (const [t, attesi] of [[tolto, []], [cambiato, [['alarm', 45]]], [perso, [['notify', 0]]], [ora, [['alarm', 0]]]]) {
    assert.deepEqual(S.miei(t), attesi);
    assert.deepEqual(valori(sulServer(t)), attesi);
  }
});

test('server tornato a un Backup: un promemoria tolto dopo non torna quando il task cambia', async () => {
  const uid = persona(), S = telefono({ uid });
  const t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  const r = S.saveReminder({ task_id: t, offset_min: 30 }).id;
  await S.tutto(); await pausa();
  const prima = db.raw.prepare('SELECT * FROM reminders WHERE id = ?').get(r);
  S.deleteReminder(r); await S.tutto();
  db.raw.prepare('UPDATE reminders SET deleted = 0, updated_at = ? WHERE id = ?').run(prima.updated_at, r);
  S.saveTask({ id: t, title: 'T bis' }); await S.tutto();
  assert.deepEqual([S.miei(t), valori(sulServer(t))], [[['notify', 0]], [['notify', 0]]]);
});

test('due telefoni e server 0.6.1 che si aggiorna: ognuno i suoi, e le modifiche dell’altro sul promemoria giusto', async () => {
  const uid = persona(), rete = { vecchio: true }, V = telefono({ uid, codice: VECCHIA, rete }), A = telefono({ uid, rete });
  const x = { due_date: domani, due_time: '15:00', remind: 'notify' }, [due, cambia, campi] = ['due', 'cambia', 'campi'].map((title) => V.saveTask({ title, ...x }).id);
  await V.sync(); await V.sync(); await A.tutto();
  for (const task_id of [due, cambia]) A.saveReminder({ task_id, offset_min: 30 });
  await A.tutto(); await V.sync(); await pausa();
  const B = riapri(V, { rete: { vecchio: true } }); await B.tutto();
  B.saveReminder({ task_id: due, at: `${domani}T08:00` });
  await B.tutto();
  A.saveReminder({ id: A.myReminders(campi)[0].id, offset_min: 35 });
  for (const t of [due, cambia, campi]) aggiornaServer(rete, t);
  B.rete.vecchio = false;
  await B.tutto();
  B.saveReminder({ id: B.myReminders(cambia)[0].id, offset_min: 20 });
  B.saveReminder({ id: B.myReminders(campi)[0].id, type: 'alarm' });
  await B.tutto(); await A.tutto(); await B.tutto();
  for (const X of [A, B]) {
    assert.deepEqual(X.miei(due), [['notify', 0], ['notify', 30], ['notify', `${domani}T08:00`]].sort());
    assert.deepEqual([X.miei(cambia), X.miei(campi)], [[['notify', 0], ['notify', 20]], [['alarm', 35]]]);
  }
});

test('server che si aggiorna a risposta persa: tolto e rimesso uguale, resta uno', async () => {
  const uid = persona(), rete = { vecchio: true }, S = telefono({ uid, rete });
  const t = S.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify' }).id;
  await S.tutto();
  S.deleteReminder(S.myReminders(t)[0].id); await S.tutto();
  S.saveReminder({ task_id: t, offset_min: 0 });
  rete.persa = 1; await S.sync();
  aggiornaServer(rete, t); await S.tutto();
  assert.deepEqual([S.miei(t), valori(sulServer(t))], [[['notify', 0]], [['notify', 0]]]);
});

test('ora tolta con la 0.6.1 dopo un posticipo, ancora in coda: l’anticipo se ne va', async () => {
  const uid = persona(), V = telefono({ uid, codice: VECCHIA });
  const t = V.saveTask({ title: 'T', due_date: domani, due_time: '15:00', remind: 'notify', remind_offset: 30 }).id;
  await V.sync(); V.snooze(t, 60); await V.sync(); await V.sync(); await pausa();
  V.saveTask({ id: t, due_time: null }); await pausa();
  const S = riapri(V); await S.tutto();
  assert.deepEqual([S.miei(t), sulServer(t)], [[], []]);
});

test('promemoria scritti con server 0.6.1: proiezione, coda e aggiornamento', async () => {
  const uid = persona(), rete = { vecchio: true }, S = telefono({ uid, rete });
  await S.tutto();
  const { parse } = require('../public/js/parse.js');
  const r = parse('Pillola ogni giorno alle 23:40 !30m !15m prima!');
  const t = S.saveTask({ title: r.title, due_date: r.due_date, due_time: r.due_time, repeat: r.repeat }, { written: r.reminders });
  const attesi = [['alarm', 15], ['notify', 0], ['notify', r.reminders[0].at]].sort();
  for (let i = 0; i < 4; i++) await S.sync();
  assert.deepEqual(S.miei(t.id), attesi);
  assert.ok(S.inviati.every((b) => b.reminders.length === 0));
  assert.deepEqual(valori(sulServer(t.id, uid)), [['alarm', 15]]);
  assert.equal(S.task(t.id).remind, 'alarm');
  assert.equal(S.task(t.id).remind_offset, 15);
  aggiornaServer(rete, t.id);
  await S.tutto();
  assert.deepEqual(S.miei(t.id), attesi);
  assert.deepEqual(valori(sulServer(t.id, uid)).sort(), attesi);
});

test('server che si aggiorna a risposta persa: vale quello fatto dopo, sul promemoria che il task portava', async () => {
  const uid = persona(), rete = { vecchio: true }, S = telefono({ uid, rete }), x = { due_date: domani, due_time: '15:00', remind: 'notify' };
  const [tolto, cambiato, tornato] = ['tolto', 'cambiato', 'tornato'].map((title) => S.saveTask({ title, ...x }).id);
  await S.tutto();
  S.saveReminder({ task_id: tornato, offset_min: 30 }); await S.tutto();
  const trenta = [tolto, cambiato].map((task_id) => S.saveReminder({ task_id, offset_min: 30 }).id);
  S.saveReminder({ id: S.myReminders(tornato).find((r) => r.offset_min === 30).id, offset_min: 45 });
  rete.persa = 1; await S.sync(); await pausa();
  S.deleteReminder(trenta[0]); S.saveReminder({ id: trenta[1], offset_min: 50 });
  S.saveReminder({ id: S.myReminders(tornato).find((r) => r.offset_min === 45).id, offset_min: 30 });
  // Mai collegato prima: tolto prima di sapere chi si è.
  const N = telefono({ rete: { vecchio: true } }), nuovo = N.saveTask({ title: 'nuovo', ...x }).id, sveglia = N.saveReminder({ task_id: nuovo, type: 'alarm', offset_min: 15 }).id;
  N.collega(uid); N.rete.persa = 1; await N.sync();
  N.deleteReminder(sveglia);
  for (const t of [tolto, cambiato, tornato]) aggiornaServer(rete, t);
  aggiornaServer(N.rete, nuovo);
  await S.tutto(); await N.tutto();
  for (const [X, t, attesi] of [[S, tolto, [['notify', 0]]], [S, cambiato, [['notify', 0], ['notify', 50]]], [S, tornato, [['notify', 0], ['notify', 30]]], [N, nuovo, [['notify', 0]]]]) {
    assert.deepEqual(X.miei(t), attesi);
    assert.deepEqual(valori(sulServer(t)).sort(), attesi);
  }
});
