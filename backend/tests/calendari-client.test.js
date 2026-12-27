// I calendari dalla parte del dispositivo (ADR 0020): serie divise, ricerca degli
// eventi, calendari nascosti e copia dei dati. Server vero, store vero.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-calcli-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), TZ: 'Europe/Rome', GOOGLE_CLIENT_ID: 'gc', GOOGLE_CLIENT_SECRET: 'gs' });
const { app } = require('../server');
const db = require('../db');
const cal = require('../calsync');
const M = require('../public/js/model.js');
const B = require('../public/js/backup.js');
const { fakeGoogle } = require('./finti-calendari');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
const net = { down: false };
function device(userId) {
  const mem = new Map([['raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') })]]);
  const window = { RaptorModel: M, RaptorPlan: require('../public/js/plan.js'), RaptorActivity: require('../public/js/activity.js'), RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  vm.runInNewContext(src, { window, localStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) }, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams,
    setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: (...a) => (net.down ? Promise.reject(new TypeError('Rete assente')) : fetch(...a)), AbortController, crypto });
  return window.RaptorStore;
}
let n = 0;
const user = () => db.createUser({ username: 'persona' + ++n, password: 'password-lunga' }).id;
const today = M.today(), day = M.addDays(today, 3);
const starts = (e, days = 40) => M.eventStarts(e, today, M.addDays(today, days));
const at = (h) => ({ dateTime: `${day}T${h}:00`, timeZone: 'Europe/Rome' });

async function connected() {
  const g = fakeGoogle(), uid = user();
  g.calendars.push({ id: 'lavoro@group', summary: 'Lavoro', accessRole: 'owner', backgroundColor: '#aa3300' }, { id: 'festivi@group', summary: 'Festivi', accessRole: 'reader', backgroundColor: '#00aa33' });
  cal._setFetch(g.fetch);
  g.add('lavoro@group', { id: 'L1', summary: 'Riunione', start: at('14:00'), end: at('15:00'), organizer: { email: 'capo@example.com' }, attendees: [{ email: 'capo@example.com', organizer: true, responseStatus: 'accepted' }, { email: 'marco@gmail.com', self: true, responseStatus: 'needsAction' }] });
  g.add('festivi@group', { id: 'F1', summary: 'Patrono', start: { date: day }, end: { date: M.addDays(day, 1) } });
  await cal.finishOAuth(uid, { provider: 'google', verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  await cal.choose(uid, 'google', ['lavoro@group', 'festivi@group']);
  await cal.syncUser(uid);
  const S = device(uid);
  await S.sync();
  const key = Object.fromEntries(S.calendars().map((c) => [c.name, c.id])), named = (t) => S.events().find((e) => e.title === t);
  return { g, uid, S, key, named };
}

test('splitSeries: le due parti insieme fanno la serie di prima, giorni saltati compresi', () => {
  const skip = [M.addDays(today, 2), M.addDays(today, 7)].join(',');
  for (const repeat of ['daily', 'weekly', 'FREQ=DAILY;INTERVAL=2', `FREQ=DAILY;UNTIL=${M.addDays(today, 20).replace(/-/g, '')}`]) {
    const e = { start_date: today, repeat, skip: repeat === 'daily' ? skip : null }, all = starts(e), cut = all[Math.min(4, all.length - 1)], { before, after: rest } = M.splitSeries(e, cut);
    const first = starts({ ...e, ...before }), second = starts({ ...e, start_date: cut, ...rest });
    assert.deepEqual([...first, ...second], all, repeat);
    assert.ok(first.every((d) => d < cut) && second[0] === cut, repeat);
  }
});

test('shiftSeries: tutta la serie si sposta insieme, o dice che non si può', () => {
  const lun = '2027-03-01', plus = (d, n) => M.addDays(d, n); // un lunedì
  const list = (e, n = 9) => M.eventStarts(e, e.start_date, '2040-01-01', n);
  const same = (e, from, to) => { const r = M.shiftSeries(e, from, to), by = M.daysBetween(from, to); assert.deepEqual(list({ ...e, ...r }), list(e).map((d) => plus(d, by)), `${e.repeat} da ${from} a ${to}`); return r; };
  // Anche da una volta che non è la prima: l'inizio si sposta degli stessi giorni.
  same({ start_date: lun, repeat: 'daily' }, plus(lun, 4), plus(lun, 6));
  same({ start_date: lun, repeat: 'weekly' }, plus(lun, 14), plus(lun, 13));
  assert.equal(same({ start_date: lun, repeat: 'FREQ=WEEKLY;BYDAY=MO,WE' }, plus(lun, 2), plus(lun, 3)).repeat, 'FREQ=WEEKLY;BYDAY=TU,TH');
  assert.equal(same({ start_date: lun, repeat: 'FREQ=WEEKLY;BYDAY=MO' }, plus(lun, 7), plus(lun, 9)).repeat, 'FREQ=WEEKLY;BYDAY=WE');
  same({ start_date: lun, repeat: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE' }, lun, plus(lun, 1));
  // La fine e i giorni saltati la seguono.
  const cut = same({ start_date: lun, repeat: 'FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20270331', skip: `${plus(lun, 2)},${plus(lun, 7)}` }, lun, plus(lun, 1));
  assert.deepEqual([cut.repeat, cut.skip], ['FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20270401', `${plus(lun, 3)},${plus(lun, 8)}`]);
  assert.equal(M.shiftSeries({ start_date: '2027-03-10', repeat: 'FREQ=MONTHLY;BYMONTHDAY=10' }, '2027-05-10', '2027-05-12').repeat, 'FREQ=MONTHLY;BYMONTHDAY=12');
  // Tutta la settimana lavorativa di un giorno, il 31 che cade il 28, due settimane a cavallo: no.
  const weekdays = { start_date: lun, repeat: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR' };
  assert.equal(M.shiftSeries(weekdays, lun, plus(lun, 1)), null);
  assert.equal(M.shiftSeries(weekdays, lun, plus(lun, 7)).start_date, plus(lun, 7));
  assert.equal(M.shiftSeries({ start_date: '2027-01-31', repeat: 'monthly' }, '2027-02-28', '2027-02-27'), null);
  assert.equal(M.shiftSeries({ start_date: lun, repeat: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU' }, lun, plus(lun, 1)), null);
  assert.deepEqual(M.shiftSeries({ start_date: lun, repeat: 'weekly', skip: null }, lun, lun).start_date, lun);
});

test('meetingUrl: senza la punteggiatura della frase', () => {
  assert.equal(M.meetingUrl({ notes: 'Ci vediamo su https://meet.google.com/abc-defg-hij.' }), 'https://meet.google.com/abc-defg-hij');
  assert.equal(M.meetingUrl({ notes: 'Niente' }), null);
});

test('findEvents: tutte le parole, senza accenti, anche negli invitati; prima i prossimi', () => {
  const ev = (title, d, over) => ({ id: title, title, start_date: M.addDays(today, d), start_time: null, end_date: null, repeat: 'none', ...over });
  const list = [ev('Caffè con Rossi', 9), ev('Caffè', -3), ev('Caffè lungo', -1), ev('Corso', 2, { location: 'Caffè Dante' }), ev('Altro', 1, { attendees: [{ email: 'caffe@example.com' }] }), ev('Caffè di serie', -10, { repeat: 'weekly' })];
  const found = (text) => M.findEvents(list, text).map((x) => x.e.title);
  assert.deepEqual(found('caffe'), ['Altro', 'Corso', 'Caffè di serie', 'Caffè con Rossi', 'Caffè lungo', 'Caffè']);
  assert.deepEqual(found('ROSSI caffè'), ['Caffè con Rossi']);
  assert.deepEqual(found('  '), []);
  assert.equal(M.findEvents(list, 'serie')[0].start, M.addDays(today, 4));
});

test('un calendario nascosto sparisce dagli eventi, e torna; senza rete non cambia', async () => {
  const { uid, S, key, named } = await connected();
  assert.ok(named('Riunione') && named('Patrono'));
  await S.setCalendar(key.Festivi, { hidden: 1 });
  assert.equal(named('Patrono'), undefined);
  assert.ok(named('Riunione'));
  await S.sync();
  assert.equal(named('Patrono'), undefined);
  assert.equal(cal.calendarsOf(uid).find((c) => c.id === key.Festivi).hidden, 1);
  net.down = true;
  try { await assert.rejects(S.setCalendar(key.Festivi, { hidden: 0 })); } finally { net.down = false; }
  assert.equal(named('Patrono'), undefined);
  await S.setCalendar(key.Festivi, { hidden: 0 });
  assert.ok(named('Patrono'));
});

test('un evento di altri dice che è bloccato; un altro server non eredita i calendari', async () => {
  const { S, named } = await connected();
  assert.deepEqual([S.eventLock(named('Riunione')), S.eventLock(named('Patrono')), S.eventLock(S.saveEvent({ title: 'Mio', start_date: day }))], ['guest', 'readonly', null]);
  const other = user();
  await S.setServer({ url: base, token: db.createDevice(other, 'altro') });
  assert.equal(S.calendars().length, 0);
});

const copy = async (S) => B.read(await B.exportAll(S).then((r) => r.blob || r));

test('copia: un evento ripristinato non fa ripartire gli inviti', async () => {
  const { g, uid, S, key, named } = await connected();
  const mine = S.saveEvent({ title: 'Sopralluogo', start_date: day, start_time: '09:00', end_time: '10:00', calendar: key.Lavoro, attendees: [{ email: 'luca@example.com' }], busy: 0 });
  await S.sync(); await cal.syncUser(uid); await S.sync();
  assert.ok(g.in('lavoro@group').some((o) => o.attendees?.some((a) => a.email === 'luca@example.com')));
  const doc = await copy(S);
  assert.deepEqual((await B.restore(S, doc, { overwrite: true })).failed, []);
  assert.equal(named('Sopralluogo').calendar, key.Lavoro, 'quello che c’è resta nel suo calendario');
  S.deleteEvent(mine.id);
  await S.sync(); await cal.syncUser(uid); await S.sync();
  g.log.length = 0; g.bodies.length = 0;
  assert.deepEqual((await B.restore(S, doc)).failed, []);
  await S.sync(); await cal.syncUser(uid); await S.sync();
  const back = named('Sopralluogo');
  assert.deepEqual([back.calendar, back.busy, M.guestsOf(back).map((a) => a.email)], [null, 0, ['luca@example.com']]);
  assert.ok(!g.bodies.some((b) => b?.attendees), JSON.stringify(g.bodies));
  assert.ok(!g.log.some((l) => l.includes('sendUpdates=all')), g.log.join('\n'));
});

test('copia: di una riunione di altri tornano solo i campi propri; una copia vecchia non azzera i nuovi', async () => {
  const { S, named } = await connected();
  const id = named('Riunione').id;
  S.saveEvent({ id, color: '#123456' });
  const libero = S.saveEvent({ title: 'Libero', start_date: day, busy: 0 });
  await S.sync();
  const doc = await copy(S);
  // Dopo la copia: colore cambiato qui, e nel file un titolo che non è più quello.
  S.saveEvent({ id, color: '#654321' });
  await S.sync();
  doc.events.find((e) => e.id === id).title = 'Titolo di prima';
  const old = doc.events.find((e) => e.id === libero.id);
  Object.assign(old, { bare: true, busy: 1, attendees: [], meeting_url: null });
  const seen = (await B.check(S, doc)).preview(false).stats.events;
  assert.deepEqual([seen.change, seen.locked], [1, 0]);
  assert.deepEqual((await B.restore(S, doc, { overwrite: true })).failed, []);
  await S.sync();
  assert.deepEqual([S.event(id).title, S.event(id).color, S.event(libero.id).busy], ['Riunione', '#123456', 0]);
});
