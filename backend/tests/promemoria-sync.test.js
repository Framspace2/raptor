// Promemoria personali nel sync (#263, #256; ADR 0019): chi li riceve, chi li mette,
// chi perde l'accesso. Due persone via HTTP, come i dispositivi.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-prosync-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000', TZ: 'Europe/Rome' });
const { app } = require('../server');
const db = require('../db');
const M = require('../public/js/model.js');

let server, base, n = 0;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const domani = M.addDays(M.today(), 1), now = Date.now();
const id = (k) => `${k}-prova-${++n}`;
const riga = (t, x) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(x);
const vivi = (tid, u) => db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? AND user_id = ? AND deleted = 0').all(tid, u);
// Una persona col suo dispositivo: ricorda fin dove ha letto, e annuncia i promemoria.
function persona(nome) {
  const u = db.createUser({ username: `${nome}-${++n}`, password: 'password-lunga' }), token = db.createDevice(u.id, 'prova');
  const P = { id: u.id, rev: 0, token };
  P.invia = async (body) => {
    const r = await fetch(base + '/api/sync', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 200);
    return r.json();
  };
  P.sync = async (x = {}) => { const s = await P.invia({ since: P.rev, order: 1, rrule: 1, reminders: [], ...x }); P.rev = s.rev; return s; };
  P.progetto = async (x = {}) => { const p = id('proj'); await P.sync({ projects: [{ id: p, name: p, updated_at: now, ...x }] }); return p; };
  P.task = async (pid, x = {}) => { const t = id('task'); await P.sync({ tasks: [{ id: t, title: t, project_id: pid, due_date: domani, due_time: '15:00', updated_at: now, ...x }] }); return t; };
  P.cambia = (tid, x) => P.sync({ tasks: [{ ...db.visibleTask(P.id, tid), ...x, updated_at: Date.now() + 1000 }] });
  P.promemoria = async (tid, x = {}) => { const r = nuovo(tid, x), s = await P.sync({ reminders: [r] }); return { r, s }; };
  return P;
}
const nuovo = (tid, x = {}) => ({ id: id('prom'), task_id: tid, type: 'notify', offset_min: 0, at: null, notified_at: null, snoozed_to: null, updated_at: now, deleted: 0, _base: null, ...x });
async function condiviso(role = 'write') {
  const A = persona('anna'), B = persona('bea'), p = await A.progetto();
  db.shareProject(A.id, p, B.id, role);
  await B.sync();
  return { A, B, p };
}

test('annuncio: il server li manda solo a chi li conosce, e dice che li supporta', async () => {
  const A = persona('anna'), t = await A.task(null);
  const { r } = await A.promemoria(t, { offset_min: 30 });
  assert.equal('reminders' in await A.invia({ since: 0 }), false);
  const [x] = (await A.invia({ since: 0, reminders: [] })).reminders;
  assert.deepEqual(x, { id: r.id, task_id: t, user_id: A.id, created_by: A.id, type: 'notify', offset_min: 30, at: null, notified_at: null, snoozed_to: null, updated_at: now, deleted: 0 });
  const get = async (q) => (await fetch(`${base}/api/sync?since=0${q}`, { headers: { Authorization: 'Bearer ' + A.token } })).json();
  assert.equal('reminders' in await get(''), false);
  assert.equal((await get('&reminders=1')).reminders.length, 1);
});

test('task e promemoria nuovi nella stessa richiesta: i promemoria dopo i task', async () => {
  const A = persona('anna'), t = id('task');
  const s = await A.sync({ reminders: [nuovo(t, { offset_min: null, at: '2027-01-10T09:00' })], tasks: [{ id: t, title: 'x', updated_at: now }] });
  assert.equal(s.denied, undefined);
  assert.equal(s.reminders[0].at, '2027-01-10T09:00');
});

test('righe non valide: rifiutate, non salvate', async () => {
  const A = persona('anna'), t = await A.task(null);
  for (const x of [{ at: '2027-01-10T09:00' }, { offset_min: null }, { offset_min: null, at: '2027-01-10T25:00' }, { type: 'boh' }, { task_id: 'non-esiste-1' }, { task_id: null }]) {
    const { r, s } = await A.promemoria(t, x);
    assert.deepEqual(s.denied, [{ kind: 'reminders', id: r.id }], JSON.stringify(x));
    assert.equal(riga('reminders', r.id), undefined);
  }
});

test('progetto condiviso: tutti li vedono con chi li riceve; li cambiano solo chi riceve e chi ha messo', async () => {
  const { A, B, p } = await condiviso(), C = persona('carla');
  db.shareProject(A.id, p, C.id, 'write');
  const t = await A.task(p), mio = (await A.promemoria(t)).r.id, suo = (await A.promemoria(t, { user_id: B.id, offset_min: 60 })).r.id;
  const visti = async (P) => (await P.sync({ since: 0 })).reminders.map((r) => [r.id, r.user_id, r.created_by]).sort();
  assert.deepEqual(await visti(A), [[mio, A.id, A.id], [suo, B.id, A.id]].sort());
  assert.deepEqual(await visti(B), await visti(A));
  assert.deepEqual(await visti(C), await visti(A));
  assert.deepEqual(await visti(persona('estraneo')), []);
  // Un terzo lo vede e non lo tocca: gli torna com'è.
  const di = (x, y) => ({ ...riga('reminders', x), ...y, _base: riga('reminders', x), updated_at: Date.now() + 1000 });
  const no = await C.sync({ reminders: [di(suo, { deleted: 1 })] });
  assert.deepEqual([no.denied, no.reminders.map((r) => [r.id, r.deleted])], [[{ kind: 'reminders', id: suo }], [[suo, 0]]]);
  assert.equal(vivi(t, B.id).length, 1);
  // Né si cambia a chi va, chi l'ha messo o il suo task.
  await B.sync({ reminders: [di(suo, { user_id: A.id, created_by: B.id, task_id: await B.task(null), type: 'alarm' })] });
  assert.deepEqual([riga('reminders', suo)].map((r) => [r.user_id, r.created_by, r.task_id, r.type]), [[B.id, A.id, t, 'alarm']]);
  await B.sync({ reminders: [di(suo, { deleted: 1 })] });
  assert.equal((await A.sync()).reminders.find((r) => r.id === suo).deleted, 1);
  // Chi l'ha messo può toglierlo.
  const altro = (await A.promemoria(t, { user_id: B.id })).r.id;
  await A.sync({ reminders: [di(altro, { deleted: 1 })] });
  assert.equal((await B.sync()).reminders.find((r) => r.id === altro).deleted, 1);
  // Non si avvisa chi non vede il task.
  const D = persona('dino');
  assert.equal((await A.promemoria(t, { user_id: D.id })).s.denied.length, 1);
});

test('sola lettura: i propri si mettono e si posticipano, a un altro no', async () => {
  const { A, B, p } = await condiviso('read'), t = await A.task(p);
  const { r, s } = await B.promemoria(t);
  assert.equal(s.denied, undefined);
  const cur = riga('reminders', r.id), until = Date.now() + 600000;
  await B.sync({ reminders: [{ ...cur, ...M.reminderSnoozed(riga('tasks', t), cur, until), _base: cur, updated_at: now + 1 }] });
  assert.deepEqual([riga('reminders', r.id).snoozed_to, riga('reminders', r.id).notified_at], [until, `${domani}T15:00`]);
  assert.equal((await B.promemoria(t, { user_id: A.id })).s.denied.length, 1);
});

test('unione campo per campo: anticipo e istante preciso si cambiano insieme', async () => {
  const A = persona('anna'), t = await A.task(null), { r } = await A.promemoria(t, { offset_min: 30 }), b = riga('reminders', r.id);
  await A.sync({ reminders: [{ ...b, type: 'alarm', _base: b, updated_at: now + 10 }] });
  const s = await A.sync({ reminders: [{ ...b, offset_min: null, at: '2027-01-10T09:00', _base: b, updated_at: now + 5 }] });
  assert.deepEqual(s.conflicts, []);
  assert.deepEqual([riga('reminders', r.id)].map((x) => [x.type, x.offset_min, x.at]), [['alarm', null, '2027-01-10T09:00']]);
});

test('un id già di un altro si sostituisce; quello nato dalla migrazione non si duplica', async () => {
  const A = persona('anna'), B = persona('bea'), ta = await A.task(null), tb = await B.task(null);
  const { r } = await A.promemoria(ta);
  const { taken } = await B.invia({ since: 0, reminders: [nuovo(tb, { id: r.id })] });
  assert.deepEqual(taken.map((x) => [x.kind, x.id, x.to !== r.id]), [['reminders', r.id, true]]);
  const mid = M.reminderId(ta, A.id);
  for (let i = 0; i < 2; i++) await A.sync({ reminders: [nuovo(ta, { id: mid, updated_at: 1 })] });
  assert.equal(vivi(ta, A.id).length, 2);
});

test('limite di 700 a persona sui task da fare: il 701º si rifiuta dicendolo, il task si salva', async () => {
  const A = persona('anna'), t = await A.task(null);
  await A.sync({ reminders: Array.from({ length: 700 }, () => nuovo(t)) });
  assert.equal(vivi(t, A.id).length, 700);
  const altro = id('task'), r = nuovo(altro);
  const s = await A.sync({ tasks: [{ id: altro, title: 'y', updated_at: now }], reminders: [r] });
  assert.deepEqual(s.denied, [{ kind: 'reminders', id: r.id, limit: 700 }]);
  assert.ok(riga('tasks', altro));
  // Cambiarne uno che c'è si può; chiuso il task, i suoi non contano.
  const cur = vivi(t, A.id)[0];
  await A.sync({ reminders: [{ ...cur, type: 'alarm', _base: cur, updated_at: now + 1 }] });
  assert.equal(riga('reminders', cur.id).type, 'alarm');
  await A.cambia(t, { status: 'done' });
  assert.equal((await A.promemoria(altro)).s.denied, undefined);
});

test('a quota 700: prima eliminazioni e modifiche, poi le righe nuove', async () => {
  const A = persona('anna'), t = await A.task(null);
  await A.sync({ reminders: Array.from({ length: 700 }, () => nuovo(t)) });
  const [via, cambia] = vivi(t, A.id), dentro = nuovo(t), fuori = nuovo(t);
  const s = await A.sync({ reminders: [dentro, fuori, { ...cambia, type: 'alarm', _base: cambia, updated_at: now + 1 }, { ...via, deleted: 1, _base: via, updated_at: now + 1 }] });
  assert.deepEqual(s.denied, [{ kind: 'reminders', id: fuori.id, limit: 700 }]);
  assert.deepEqual([riga('reminders', dentro.id).deleted, riga('reminders', via.id).deleted, riga('reminders', cambia.id).type], [0, 1, 'alarm']);
});

test('i promemoria nati dalla conversione di un telefono non si rifiutano, una volta per task e solo i propri', async () => {
  const { A, B, p } = await condiviso(), pieno = await A.task(null), t = await A.task(p);
  await A.sync({ reminders: Array.from({ length: 700 }, () => nuovo(pieno)) });
  const mio = nuovo(t, { id: M.reminderId(t, A.id), updated_at: 1 });
  assert.equal((await A.sync({ reminders: [mio] })).denied, undefined);
  const cur = riga('reminders', mio.id);
  // Eliminato, non rientra una seconda volta: dal limite passa solo la conversione.
  await A.sync({ reminders: [{ ...cur, deleted: 1, _base: cur, updated_at: now + 10 }] });
  const s = await A.sync({ reminders: [{ ...cur, deleted: 0, _base: riga('reminders', mio.id), updated_at: now + 20 }] });
  assert.deepEqual([s.denied, riga('reminders', mio.id).deleted], [[{ kind: 'reminders', id: mio.id, limit: 700 }], 1]);
  // Lo stesso id scritto da un altro conta come tutti.
  const t2 = await A.task(p), altrui = nuovo(t2, { id: M.reminderId(t2, A.id), user_id: A.id });
  assert.deepEqual((await B.sync({ reminders: [altrui] })).denied, [{ kind: 'reminders', id: altrui.id, limit: 700 }]);
});

test('ora tolta da uno: gli anticipi di tutti si eliminano, gli istanti precisi restano', async () => {
  const { A, B, p } = await condiviso(), t = await A.task(p);
  await A.promemoria(t, { offset_min: 30 });
  const b = (await B.promemoria(t)).r.id, preciso = (await B.promemoria(t, { offset_min: null, at: '2027-01-10T09:00' })).r.id;
  await A.cambia(t, { due_time: null });
  assert.equal((await B.sync()).reminders.find((r) => r.id === b).deleted, 1);
  assert.deepEqual([vivi(t, A.id).length, vivi(t, B.id).map((r) => r.id)], [0, [preciso]]);
  await A.cambia(t, { due_time: '15:00' });
  assert.equal(vivi(t, B.id).length, 1);
  // Tolta e subito uno nuovo alle 9:00, nella stessa richiesta: quello nuovo resta.
  const r = nuovo(t);
  await A.sync({ tasks: [{ ...db.visibleTask(A.id, t), due_time: null, updated_at: Date.now() + 5000 }], reminders: [r] });
  assert.deepEqual(vivi(t, A.id).map((x) => x.id), [r.id]);
});

test('task spostato, chiuso o eliminato: le righe restano; riportato in vita tornano ai dispositivi', async () => {
  const A = persona('anna'), t = await A.task(null), { r } = await A.promemoria(t);
  await A.cambia(t, { due_date: '2027-02-01', status: 'done' });
  await A.cambia(t, { deleted: 1 });
  assert.equal(riga('reminders', r.id).deleted, 0);
  assert.deepEqual((await A.sync({ since: 0 })).reminders, [], 'non si manda quello di un task eliminato');
  const s = await A.sync({ tasks: [{ ...riga('tasks', t), deleted: 0, updated_at: Date.now() + 5000 }] });
  assert.deepEqual(s.reminders.map((x) => [x.id, x.deleted]), [[r.id, 0]]);
  db.raw.prepare('DELETE FROM tasks WHERE id = ?').run(t);
  db.purgeTombstones();
  assert.equal(riga('reminders', r.id), undefined);
});

test('chi ottiene l’accesso dopo li riceve: nuovo membro e task spostato nel progetto', async () => {
  const A = persona('anna'), B = persona('bea'), p = await A.progetto(), q = await A.progetto(), t = await A.task(p), fuori = await A.task(q);
  const x = (await A.promemoria(t)).r.id, y = (await A.promemoria(fuori)).r.id;
  await B.sync();
  db.shareProject(A.id, p, B.id, 'read');
  assert.deepEqual((await B.sync()).reminders.map((r) => [r.id, r.user_id]), [[x, A.id]]);
  await A.cambia(fuori, { project_id: p });
  assert.deepEqual((await B.sync()).reminders.map((r) => [r.id, r.user_id]), [[y, A.id]]);
  // E quando ne esce non lo vede più, senza riceverne i valori.
  await A.cambia(fuori, { project_id: q });
  assert.deepEqual((await B.sync()).reminders.map((r) => [r.id, r.deleted, r.offset_min]), [[y, 1, undefined]]);
  assert.equal(vivi(fuori, A.id).length, 1);
});

test('cambiare assegnatario non tocca i promemoria', async () => {
  const { A, B, p } = await condiviso(), t = await A.task(p);
  await A.promemoria(t);
  const prima = vivi(t, A.id);
  await A.cambia(t, { assignees: [B.id] });
  await A.cambia(t, { assignees: [] });
  assert.deepEqual([vivi(t, A.id), vivi(t, B.id)], [prima, []]);
});

test('eredita quello che deve ancora suonare, non il primo già suonato', async () => {
  const { A, B, p } = await condiviso(), t = await B.task(p);
  await B.promemoria(t, { offset_min: 60, notified_at: `${domani}T14:00` });
  await B.promemoria(t);
  db.unshareProject(p, B.id);
  assert.deepEqual(vivi(t, A.id).map((r) => [r.offset_min, r.notified_at]), [[0, null]]);
});

test('già avvisato e posticipo si uniscono insieme, senza conflitto', async () => {
  const A = persona('anna'), t = await A.task(null), { r } = await A.promemoria(t), b = riga('reminders', r.id), T = (h) => `${domani}T${h}`;
  await A.sync({ reminders: [{ ...b, notified_at: T('15:00'), snoozed_to: 5000, _base: b, updated_at: now + 10 }] });
  // Un altro dispositivo, più tardi, l'ha visto suonare e spento.
  const s = await A.sync({ reminders: [{ ...b, notified_at: T('16:00'), snoozed_to: null, _base: b, updated_at: now + 20 }] });
  assert.deepEqual([riga('reminders', r.id).notified_at, riga('reminders', r.id).snoozed_to, s.conflicts], [T('16:00'), null, []]);
});

// Standard «Dati e sync»: lo spostamento in coda arriva prima dell'eliminazione.
test('progetto eliminato con uno spostamento in coda: il task spostato tiene i suoi promemoria', async () => {
  const A = persona('anna'), mem = new Map([['raptor.server', JSON.stringify({ url: base, token: A.token })]]);
  const p = await A.progetto(), q = await A.progetto(), via = await A.task(p), dentro = await A.task(p);
  const resta = (await A.promemoria(via)).r.id, muto = (await A.promemoria(dentro)).r.id;
  const window = { RaptorModel: M, RaptorPlan: require('../public/js/plan.js'), RaptorActivity: require('../public/js/activity.js'), RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8'), { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
  const S = window.RaptorStore;
  for (let i = 0; i < 3; i++) await S.sync();
  S.saveTask({ id: via, project_id: q });
  S.deleteProject(p);
  for (let i = 0; i < 4; i++) await S.sync();
  assert.deepEqual([riga('tasks', via).project_id, riga('tasks', via).deleted, riga('tasks', dentro).deleted], [q, 0, 1]);
  assert.deepEqual((await A.sync({ since: 0 })).reminders.map((r) => r.id), [resta]);
  assert.equal(riga('reminders', muto).deleted, 0);
});

test('uscito dal progetto: perde i suoi; il proprietario ne riceve uno se non ne ha', async () => {
  const { A, B, p } = await condiviso(), C = persona('carla');
  db.shareProject(A.id, p, C.id, 'write');
  const t1 = await B.task(p), t2 = await A.task(p), t3 = await A.task(p);
  await B.promemoria(t1, { offset_min: 0 });
  await B.promemoria(t1, { offset_min: 45, type: 'alarm' });
  await B.promemoria(t2);
  const mio = (await A.promemoria(t2, { offset_min: 10 })).r.id;
  const perCarla = (await B.promemoria(t3, { user_id: C.id })).r.id, diCarla = (await C.promemoria(t3, { user_id: B.id })).r.id;
  await C.sync();
  db.unshareProject(p, B.id);
  assert.deepEqual([t1, t2, t3].map((t) => vivi(t, B.id).length), [0, 0, 0]);
  assert.deepEqual(vivi(t1, A.id).map((r) => [r.offset_min, r.type, r.created_by]), [[45, 'alarm', A.id]]);
  assert.deepEqual(vivi(t2, A.id).map((r) => r.id), [mio]);
  // Bea non vede più nemmeno quello che aveva messo a Carla; a Carla resta. Dei valori non le arriva niente.
  const s = await B.sync();
  assert.ok(s.reminders.length >= 5);
  for (const r of s.reminders) assert.deepEqual([Object.keys(r).sort(), r.deleted], [['deleted', 'id', 'updated_at'], 1]);
  assert.ok(s.reminders.some((r) => r.id === perCarla));
  assert.deepEqual((await B.sync({ since: 0 })).reminders.filter((r) => !r.deleted), []);
  assert.equal(vivi(t3, C.id).length, 1);
  assert.equal((await C.sync()).reminders.find((r) => r.id === diCarla).deleted, 1);
  // Rientra: rivede quelli degli altri, non i suoi.
  db.shareProject(A.id, p, B.id, 'write');
  const torna = (await B.sync()).reminders.filter((r) => !r.deleted);
  assert.ok(torna.some((r) => r.id === perCarla) && torna.some((r) => r.id === mio) && torna.every((r) => r.user_id !== B.id));
});

test('account eliminato: avvisa solo il proprietario, e l’id riusato non eredita niente', async () => {
  const { A, B, p } = await condiviso(), C = persona('carla');
  db.shareProject(A.id, p, C.id, 'write');
  const t = await B.task(p), perCarla = (await B.promemoria(t, { user_id: C.id })).r.id;
  await B.promemoria(t, { offset_min: 20 });
  const diCarla = (await C.promemoria(t, { user_id: B.id })).r.id;
  await C.sync();
  db.deleteUser(B.id);
  assert.deepEqual(vivi(t, A.id).map((r) => r.offset_min), [20]);
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM reminders WHERE user_id = ?').get(B.id).n, 0);
  assert.equal(riga('reminders', perCarla).created_by, null);
  assert.equal((await C.sync()).reminders.find((r) => r.id === diCarla).deleted, 1);
});

test('task spostato dove uno non lo vede: perde i suoi promemoria, gli altri no', async () => {
  const { A, B, p } = await condiviso(), q = await A.progetto(), t = await A.task(p);
  const a = (await A.promemoria(t)).r.id, b = (await B.promemoria(t)).r.id;
  await A.cambia(t, { project_id: q });
  assert.deepEqual([vivi(t, A.id).map((r) => r.id), vivi(t, B.id)], [[a], []]);
  assert.equal((await B.sync()).reminders.find((r) => r.id === b).deleted, 1);
  // Nell'In arrivo di chi lo sposta diventa suo: riceve l'avviso di chi lo perde.
  const t2 = await A.task(p);
  await A.promemoria(t2, { offset_min: 15 });
  await B.cambia(t2, { project_id: riga('projects', db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(B.id).id).id });
  assert.deepEqual([vivi(t2, A.id).length, vivi(t2, B.id).map((r) => r.offset_min)], [0, [15]]);
});

test('spostamento annullato dal server nello stesso invio: nessuno perde niente', async () => {
  const { A, B, p } = await condiviso(), q = await A.progetto(), padre = await A.task(p), figlio = await A.task(p, { parent_id: padre });
  await B.promemoria(figlio);
  // Il figlio segue la radice: il progetto scritto da solo non conta.
  await A.cambia(figlio, { project_id: q });
  assert.deepEqual([riga('tasks', figlio).project_id, vivi(figlio, B.id).length], [p, 1]);
});

test('sottoprogetto tolto dalla madre: chi si riprende i suoi task tiene i suoi promemoria', async () => {
  const A = persona('anna'), B = persona('bea'), m = await A.progetto();
  db.shareProject(A.id, m, B.id, 'write');
  const f = await B.progetto({ parent_id: m }), t = await A.task(f), t2 = await B.task(f);
  const a = (await A.promemoria(t)).r.id;
  await B.promemoria(t);
  await A.promemoria(t2, { offset_min: 5 });
  await B.sync({ projects: [{ id: f, name: 'f', parent_id: null, updated_at: Date.now() + 1000 }] });
  assert.deepEqual([vivi(t, A.id).map((r) => r.id), vivi(t, B.id).length], [[a], 0]);
  assert.deepEqual([vivi(t2, A.id).length, vivi(t2, B.id).map((r) => r.offset_min)], [0, [5]]);
});
