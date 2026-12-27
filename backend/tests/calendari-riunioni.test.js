// Le riunioni con invitati: quando partono gli avvisi, chi le vede e chi le cambia,
// e quanto può costare un file .ics (ADR 0020).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-riunioni-')), 'raptor.db');
process.env.TZ = 'Europe/Rome';
Object.assign(process.env, { MS_TENANT_ID: 't', MS_CLIENT_ID: 'c', MS_CLIENT_SECRET: 's', GOOGLE_CLIENT_ID: 'gc', GOOGLE_CLIENT_SECRET: 'gs', CALDAV_ENABLED: 'true' });

const db = require('../db');
const cal = require('../calsync');
const { importIcs } = require('../calsync/importa');
const M = require('../public/js/model.js');
const { fakeGoogle, fakeGraph, res } = require('./finti-calendari');
const { fakeDav } = require('./finto-caldav');

// I giri rimandati di una prova non devono finire nel servizio finto di quella dopo.
beforeEach(() => db.raw.exec('DELETE FROM cal_links; DELETE FROM cal_map'));
let n = 0;
const nuovo = () => db.createUser({ username: 'persona' + ++n, password: 'password123' }).id;
const day = M.addDays(M.today(), 3), compact = (d) => d.replace(/-/g, '');
const ev = (over) => ({ id: M.uuid(), title: 'Audit', start_date: day, start_time: '10:00', end_time: '11:00', updated_at: Date.now(), ...over });
const row = (id) => db.raw.prepare('SELECT * FROM events WHERE id = ?').get(id);
const rows = (uid) => db.raw.prepare('SELECT * FROM events WHERE user_id = ? AND deleted = 0 ORDER BY title').all(uid);
const named = (uid, title) => rows(uid).find((e) => e.title === title);
const edit = (uid, id, patch) => { const { rev, user_id, ...cur } = row(id); db.applyChanges(uid, { events: [{ ...cur, ...patch, _base: cur, updated_at: cur.updated_at + 10 }] }); };
const editProject = (uid, id, patch) => { const p = db.raw.prepare('SELECT * FROM projects WHERE id = ?').get(id); db.applyChanges(uid, { projects: [{ ...p, ...patch, updated_at: p.updated_at + 10 }] }); };
const project = (uid, id) => { db.applyChanges(uid, { projects: [{ id, name: 'Comune', updated_at: Date.now() }] }); return id; };
// Quello che un'altra persona del progetto riceve, e una sua modifica mandata come la manda un dispositivo.
const seen = (uid, id) => db.changesSince(uid, 0).events.find((e) => e.id === id);
const editAs = (uid, id, patch) => { const got = seen(uid, id), denied = []; db.applyChanges(uid, { events: [{ ...got, ...patch, _base: got, updated_at: got.updated_at + 10 }], current: true }, [], [], null, null, null, denied); return denied; };
const link = (uid, key) => cal.calendarsOf(uid).find((c) => c.id === key);
const connect = (uid, provider) => cal.finishOAuth(uid, { provider, verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
const at = (d, h) => ({ dateTime: `${d}T${h}:00`, timeZone: 'Europe/Rome' });
const slot = (h = '14:00', end = '15:00', d = day) => ({ start: at(d, h), end: at(d, end) });
const sync = async (uid) => { await cal.syncUser(uid); for (const c of cal.calendarsOf(uid)) assert.equal(c.error, null, c.id); };
const writes = (g) => g.log.splice(0).filter((l) => !l.startsWith('GET'));
const mails = (o) => (o.attendees || []).map((a) => a.email);
const touch = (g, o, patch) => Object.assign(o, patch, { etag: `"n${++g.seq}"`, _t: ++g.tick, updated: new Date().toISOString() });
const ANNA = [{ email: 'anna@x.it' }];

async function google(me = 'marco@gmail.com') {
  const g = fakeGoogle(me), uid = nuovo();
  g.calendars.push({ id: 'lavoro@group', summary: 'Lavoro', accessRole: 'owner' });
  cal._setFetch(g.fetch);
  await connect(uid, 'google');
  await cal.choose(uid, 'google', ['lavoro@group']);
  return { g, uid, lavoro: cal.calendarsOf(uid)[1].id };
}

test('la riunione di un collega non arriva nei miei calendari con i suoi invitati', async () => {
  const a = await google('anna@gmail.com'), b = await google('bruno@gmail.com');
  db.setNotifyPrefs(a.uid, { calShared: true });
  const id = project(b.uid, 'progetto-colleghi');
  db.shareProject(b.uid, id, a.uid, 'write');
  const e = ev({ title: 'Cliente', project_id: id, calendar: 'google', attendees: [{ email: 'cliente@x.it' }] });
  db.applyChanges(b.uid, { events: [e] });
  await sync(b.uid);
  cal._setFetch(a.g.fetch); a.g.log.length = 0;
  await sync(a.uid);
  assert.deepEqual(writes(a.g), ['POST /calendars/primary/events'], 'una copia sola, nel principale, senza avvisi');
  assert.deepEqual([a.g.in('primary').map(mails), a.g.in('lavoro@group')], [[[]], []]);
  edit(b.uid, e.id, { attendees: [{ email: 'cliente@x.it' }, { email: 'altro@x.it' }] });
  await sync(a.uid);
  assert.ok(!writes(a.g).some((l) => l.includes('sendUpdates')));
  assert.deepEqual(mails(a.g.in('primary')[0]), []);
});

test('archiviare un progetto o lasciarlo non annulla le riunioni', async () => {
  const { g, uid } = await google(), other = nuovo(), id = project(uid, 'progetto-chiuso');
  const meet = ev({ title: 'Riunione', project_id: id, calendar: 'google', attendees: ANNA }), plain = ev({ title: 'Promemoria', project_id: id, calendar: 'google' });
  db.applyChanges(uid, { events: [meet, plain] });
  await sync(uid); writes(g);
  editProject(uid, id, { archived_at: Date.now() });
  await sync(uid);
  assert.deepEqual([writes(g).length, g.in('primary').map((o) => o.summary)], [1, ['Riunione']], 'solo l’evento senza invitati se ne va');
  editProject(uid, id, { archived_at: null });
  await sync(uid);
  assert.ok(!writes(g).some((l) => l.includes('sendUpdates')), 'riattivato, nessun invito riparte');
  assert.equal(g.in('primary').length, 2);
  // Lasciato un progetto di un altro, i propri eventi passano a chi resta.
  const shared = project(other, 'progetto-altrui');
  db.shareProject(other, shared, uid, 'write');
  const mine = ev({ title: 'Mia', project_id: shared, calendar: 'google', attendees: [{ email: 'anna@x.it', name: 'Anna' }] });
  db.applyChanges(uid, { events: [mine] });
  await sync(uid);
  touch(g, g.in('primary').find((o) => o.summary === 'Mia'), { attendees: [{ email: 'anna@x.it', displayName: 'Anna', responseStatus: 'accepted' }] });
  await sync(uid); writes(g);
  db.unshareProject(shared, uid);
  await sync(uid);
  assert.deepEqual([writes(g), g.in('primary').filter((o) => o.summary === 'Mia').length], [[], 1]);
  assert.deepEqual([row(mine.id).user_id, row(mine.id).calendar, M.attendeesOf(row(mine.id))], [other, null, [{ email: 'anna@x.it', name: 'Anna', response: 'needsAction' }]]);
  // Il nuovo proprietario che la elimina non annulla la riunione di chi è uscito.
  edit(other, mine.id, { deleted: 1 });
  await sync(uid);
  assert.deepEqual(writes(g), []);
});

test('l’invito di chi lascia un progetto resta un evento qualunque, senza le persone', async () => {
  const { g, uid } = await google(), other = nuovo(), id = project(other, 'progetto-inviti');
  db.shareProject(other, id, uid, 'write');
  g.add('primary', { id: 'I1', summary: 'Budget', ...slot(), organizer: { email: 'capo@x.it' }, attendees: [{ email: 'capo@x.it', organizer: true, responseStatus: 'accepted' }, { email: 'marco@gmail.com', self: true, responseStatus: 'declined' }] });
  await sync(uid);
  g.add('primary', { id: 'P1', summary: 'Dentista', ...slot() });
  await sync(uid);
  const e = named(uid, 'Budget');
  for (const x of [e, named(uid, 'Dentista')]) edit(uid, x.id, { project_id: id });
  await sync(uid); writes(g);
  db.unshareProject(id, uid);
  await sync(uid);
  assert.deepEqual([writes(g), g.in('primary').length], [[], 2], 'nel calendario di chi esce non cambia niente');
  assert.deepEqual([row(e.id).user_id, row(e.id).attendees], [other, null]);
  edit(other, e.id, { title: 'Budget 2027' });
  assert.equal(row(e.id).title, 'Budget 2027');
});

test('gli eventi bloccati lo sono anche per gli altri del progetto', async () => {
  const { g, uid, lavoro } = await google(), other = nuovo(), id = project(uid, 'progetto-bloccati');
  db.shareProject(uid, id, other, 'write');
  g.add('primary', { id: 'I1', summary: 'Invito', ...slot(), organizer: { email: 'capo@x.it' }, attendees: [{ email: 'capo@x.it', organizer: true }, { email: 'marco@gmail.com', self: true, responseStatus: 'accepted' }] });
  g.add('lavoro@group', { id: 'L1', summary: 'Letto', ...slot() });
  await sync(uid);
  const invite = named(uid, 'Invito'), read = named(uid, 'Letto');
  for (const e of [invite, read]) edit(uid, e.id, { project_id: id });
  db.raw.prepare('UPDATE cal_links SET readonly = 1 WHERE user_id = ? AND provider = ?').run(uid, lavoro);
  for (const e of [invite, read]) {
    const got = seen(other, e.id);
    assert.deepEqual([got.locked, got.others, got.attendees], [1, 1, []]);
    assert.equal(M.eventLock(got, null), 'readonly');
    assert.deepEqual(editAs(other, e.id, { title: 'Mio', start_time: '08:00', busy: 0 }), [{ kind: 'events', id: e.id }]);
    assert.deepEqual(editAs(other, e.id, { deleted: 1 }), [{ kind: 'events', id: e.id }]);
    assert.deepEqual([row(e.id).title, row(e.id).start_time, row(e.id).busy, row(e.id).deleted], [e.title, '14:00', 1, 0]);
  }
  assert.deepEqual(editAs(other, read.id, { color: '#123456' }), []);
  assert.equal(row(read.id).color, '#123456');
});

test('con un altro account gli inviti di prima non ripartono, con lo stesso nemmeno', async () => {
  const { g, uid } = await google();
  const e = ev({ title: 'Cena', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid); writes(g);
  cal.disconnect(uid, 'google');
  await connect(uid, 'google');
  await sync(uid); await sync(uid);
  assert.deepEqual([writes(g).filter((l) => l.includes('sendUpdates')), g.in('primary').length, row(e.id).calendar], [[], 1, 'google'], 'stesso account: si riabbina');
  const g2 = fakeGoogle('altra@gmail.com');
  cal._setFetch(g2.fetch);
  await connect(uid, 'google');
  await cal.syncUser(uid);
  assert.match(link(uid, 'google').error || '', /Cena.*inviti/);
  await sync(uid);
  assert.ok(!writes(g2).some((l) => l.includes('sendUpdates')));
  assert.equal(row(e.id).calendar, null);
  // Scelto di nuovo il calendario, si invita.
  edit(uid, e.id, { calendar: 'google' });
  await sync(uid);
  assert.ok(writes(g2).some((l) => l.includes('sendUpdates=all')));
  assert.deepEqual(mails(g2.in('primary').find((o) => o.attendees)), ['anna@x.it']);
});

test('Google: chi è stato aggiunto là non viene tolto da qui', async () => {
  const { g, uid } = await google();
  const e = ev({ title: 'Kick-off', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  touch(g, g.in('primary')[0], { attendees: [{ email: 'anna@x.it', responseStatus: 'accepted' }, { email: 'bruno@x.it', responseStatus: 'accepted' }] });
  edit(uid, e.id, { attendees: [{ email: 'anna@x.it' }, { email: 'carla@x.it' }] });
  await sync(uid); await sync(uid);
  assert.deepEqual(mails(g.in('primary')[0]).sort(), ['anna@x.it', 'bruno@x.it', 'carla@x.it']);
  assert.deepEqual(M.guestsOf(row(e.id)).map((a) => a.email).sort(), ['anna@x.it', 'bruno@x.it', 'carla@x.it']);
  // Oltre il massimo di Raptor: toglierne uno toglie quello.
  g.add('primary', { id: 'BIG', summary: 'Assemblea', ...slot(), organizer: { email: 'marco@gmail.com', self: true }, attendees: Array.from({ length: 250 }, (_, i) => ({ email: `p${i}@x.it`, responseStatus: 'accepted' })) });
  await sync(uid);
  const big = named(uid, 'Assemblea');
  edit(uid, big.id, { attendees: M.attendeesOf(big).filter((a) => a.email !== 'p5@x.it') });
  await sync(uid);
  assert.deepEqual([g.get('primary', 'BIG').attendees.length, mails(g.get('primary', 'BIG')).includes('p5@x.it')], [249, false]);
});

test('Outlook: chi è stato aggiunto là non viene tolto da qui', async () => {
  const g = fakeGraph(), uid = nuovo();
  cal._setFetch(g.fetch);
  await connect(uid, 'outlook');
  const e = ev({ title: 'Kick-off', calendar: 'outlook', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  const o = g.in('CAL')[0];
  Object.assign(o, { attendees: [...o.attendees, { emailAddress: { address: 'bruno@x.it' }, type: 'required' }], changeKey: 'nuovo', _t: ++g.tick, lastModifiedDateTime: new Date().toISOString() });
  edit(uid, e.id, { attendees: [{ email: 'carla@x.it' }] });
  await sync(uid); await sync(uid);
  assert.deepEqual(o.attendees.map((a) => a.emailAddress.address).sort(), ['bruno@x.it', 'carla@x.it']);
});

test('Google: una riunione passa a un altro calendario intera, senza annullarla', async () => {
  const { g, uid, lavoro } = await google();
  const e = ev({ title: 'Kick-off', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  const o = touch(g, g.in('primary')[0], { attendees: [{ email: 'anna@x.it', responseStatus: 'accepted', comment: 'Ci sono' }], hangoutLink: 'https://meet.google.com/abc' });
  await sync(uid); writes(g);
  edit(uid, e.id, { calendar: lavoro, title: 'Kick-off 2' });
  await sync(uid); await sync(uid); await sync(uid);
  const log = writes(g);
  assert.ok(log.some((l) => /\/move sendUpdates=none$/.test(l)), log.join('\n'));
  assert.ok(!log.some((l) => l.startsWith('DELETE') || /^POST .*events( |$)/.test(l)), log.join('\n'));
  const there = g.in('lavoro@group')[0];
  assert.deepEqual([there.id, there.summary, there.attendees[0].comment, there.hangoutLink, g.in('primary').length], [o.id, 'Kick-off 2', 'Ci sono', 'https://meet.google.com/abc', 0]);
  assert.deepEqual(rows(uid).map((x) => [x.id, x.calendar]), [[e.id, lavoro]]);
  // E ritorno: «primary» come destinazione Google non lo accetta.
  edit(uid, e.id, { calendar: 'google' });
  await sync(uid); await sync(uid);
  assert.deepEqual([g.in('primary').map((x) => x.id), row(e.id).calendar], [[o.id], 'google']);
});

test('Google: se una riunione non si può spostare resta dov’è', async () => {
  const { g, uid, lavoro } = await google();
  const e = ev({ title: 'Kick-off', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid); writes(g);
  g.refuse = (method) => method === 'POST';
  edit(uid, e.id, { calendar: lavoro });
  await cal.syncUser(uid);
  g.refuse = null;
  await sync(uid);
  assert.deepEqual([writes(g).filter((l) => !l.includes('/move')), g.in('primary').length, row(e.id).calendar], [[], 1, 'google']);
});

test('una riunione già spedita non passa a un altro servizio, né a nessuno', async () => {
  const { uid, lavoro } = await google(), graph = fakeGraph();
  const e = ev({ title: 'Kick-off', calendar: 'google', attendees: ANNA }), alone = ev({ title: 'Mio', calendar: 'google' }), unsent = ev({ title: 'Non ancora', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e, alone] });
  await sync(uid);
  cal._setFetch(graph.fetch);
  await connect(uid, 'outlook');
  db.applyChanges(uid, { events: [unsent] });
  const move = (id, calendar) => { const { rev, user_id, ...cur } = row(id), denied = []; db.applyChanges(uid, { events: [{ ...cur, calendar, _base: cur, updated_at: cur.updated_at + 10 }] }, [], [], null, null, null, denied); return [row(id).calendar, denied.length]; };
  assert.deepEqual(move(e.id, 'outlook'), ['google', 1]);
  assert.deepEqual(move(e.id, null), ['google', 1]);
  assert.deepEqual(move(e.id, lavoro), [lavoro, 0]);
  assert.deepEqual(move(alone.id, 'outlook'), ['outlook', 0]);
  assert.deepEqual(move(unsent.id, 'outlook'), ['outlook', 0], 'non è ancora partito nessun invito');
  assert.deepEqual([M.canMoveTo({ calendar: 'outlook', attendees: ANNA }, 'outlook~12345678'), M.canMoveTo({ calendar: 'caldav', attendees: ANNA }, 'caldav~12345678')], [false, true]);
});

test('CalDAV: una riunione si sposta con MOVE, e resta quella', async () => {
  const d = fakeDav(), uid = nuovo();
  d.me = ['marco@example.com']; d.schedule = true; d.collections = { casa: '' };
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  await cal.choose(uid, 'caldav', (await cal.available(uid, 'caldav')).filter((c) => !c.main).map((c) => c.id));
  const casa = cal.calendarsOf(uid)[1].id, e = ev({ title: 'Cena', calendar: 'caldav', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid); d.log.length = 0;
  edit(uid, e.id, { calendar: casa });
  await sync(uid); await sync(uid);
  assert.deepEqual(d.log.filter((l) => /^(MOVE|DELETE|PUT)/.test(l)), [`MOVE /cal/marco/lavoro/${e.id}.ics`]);
  assert.deepEqual([[...d.objs.keys()], rows(uid).map((x) => [x.id, x.calendar])], [[`/cal/marco/casa/${e.id}.ics`], [[e.id, casa]]]);
});

test('CalDAV: gli indirizzi come li scrive iCloud, e il promemoria di un invitato non cambia la riunione', async () => {
  const d = fakeDav(), uid = nuovo(), href = '/cal/marco/lavoro/i1.ics';
  d.me = ['marco@icloud.com']; d.schedule = true;
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  d.put(href, ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VEVENT', 'UID:i1', 'DTSTAMP:20260101T000000Z', `DTSTART:${compact(day)}T090000`, `DTEND:${compact(day)}T100000`, 'SUMMARY:Invito', 'SEQUENCE:3',
    'ORGANIZER;CN=Capo;EMAIL=capo@icloud.com:/aMTIz/principal/', 'ATTENDEE;CN=Capo;EMAIL=capo@icloud.com;PARTSTAT=ACCEPTED;ROLE=CHAIR:/aMTIz/principal/', 'ATTENDEE;CN=Marco;EMAIL=marco@icloud.com;PARTSTAT=NEEDS-ACTION:/aNDU2/principal/', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  await sync(uid);
  const e = named(uid, 'Invito'), now = () => d.objs.get(href).ics.replace(/\r\n /g, '');
  assert.deepEqual([M.isGuest(e), M.selfOf(e)?.email], [true, 'marco@icloud.com']);
  await cal.respond(uid, e.id, 'accepted');
  assert.match(now(), /ATTENDEE;[^\n]*EMAIL=marco@icloud\.com;PARTSTAT=ACCEPTED/);
  edit(uid, e.id, { remind: 'notify', remind_offset: 15 });
  await sync(uid);
  assert.match(now(), /VALARM/);
  assert.match(now(), /SEQUENCE:3\r?\n/, 'con un numero più alto l’organizzatore non verrebbe più ascoltato');
});

test('un invitato aggiunto da un telefono offline e una risposta arrivata intanto restano tutti e due', async () => {
  const { g, uid } = await google(), e = ev({ title: 'Kick-off', calendar: 'google', attendees: [...ANNA, { email: 'bruno@x.it' }] });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  const phone = seen(uid, e.id), when = Date.now() + 5;
  touch(g, g.in('primary')[0], { attendees: [{ email: 'anna@x.it', responseStatus: 'accepted' }, { email: 'bruno@x.it' }, { email: 'dario@x.it' }] });
  await new Promise((r) => setTimeout(r, 10));
  await sync(uid);
  const conflicts = [];
  db.applyChanges(uid, { events: [{ ...phone, attendees: [phone.attendees[0], { email: 'carla@x.it' }], _base: phone, updated_at: when }], current: true, rules: true }, conflicts);
  assert.deepEqual(M.guestsOf(row(e.id)).map((a) => [a.email, a.response]).sort(), [['anna@x.it', 'accepted'], ['carla@x.it', 'needsAction'], ['dario@x.it', 'needsAction']]);
  assert.deepEqual(conflicts, []);
});

test('Google: il limite di inviti ferma quell’evento, non tutto il calendario', async () => {
  const { g, uid } = await google();
  let full = true;
  cal._setFetch(async (url, o) => (full && /sendUpdates=all/.test(url) ? res(403, { error: { message: 'Calendar usage limits exceeded.', errors: [{ reason: 'quotaExceeded' }] } }) : g.fetch(url, o)));
  const old = ev({ title: 'Vecchia', calendar: 'google', attendees: ANNA });
  full = false;
  db.applyChanges(uid, { events: [old] });
  await sync(uid);
  full = true;
  g.add('primary', { id: 'P9', summary: 'Da fuori', ...slot() });
  db.applyChanges(uid, { events: [ev({ title: 'Con invitati', calendar: 'google', attendees: ANNA })] });
  edit(uid, old.id, { start_time: '16:00', end_time: '17:00' });
  await cal.syncUser(uid, 'google');
  assert.ok(named(uid, 'Da fuori'));
  // Resta scritto finché il limite c'è, e in Raptor non si perde niente.
  for (let i = 0; i < 2; i++) { assert.match(link(uid, 'google').error, /limits/); assert.equal(row(old.id).start_time, '16:00'); await cal.syncUser(uid, 'google'); }
  full = false;
  await sync(uid);
  assert.deepEqual(g.in('primary').map((o) => [o.summary, o.start.dateTime.slice(11, 16)]).sort(), [['Con invitati', '10:00'], ['Da fuori', '14:00'], ['Vecchia', '16:00']]);
  full = true; edit(uid, old.id, { deleted: 1 });
  await cal.syncUser(uid, 'google');
  assert.match(link(uid, 'google').error, /limits/);
  full = false;
  await sync(uid);
  assert.ok(!g.in('primary').some((o) => o.summary === 'Vecchia'));
});

test('col limite di inviti niente si dimentica: né annullamenti, né ricollegando', async () => {
  const { g, uid } = await google();
  let full = false;
  cal._setFetch(async (url, o) => (full && /sendUpdates=all/.test(url) ? res(403, { error: { message: 'Calendar usage limits exceeded.', errors: [{ reason: 'quotaExceeded' }] } }) : g.fetch(url, o)));
  const e = ev({ title: 'Annullata', calendar: 'google', attendees: ANNA }), fresh = ev({ title: 'Nuova', calendar: 'google', attendees: ANNA }), late = ev({ title: 'Prima', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e, late] });
  await sync(uid);
  full = true;
  edit(uid, e.id, { deleted: 1 });
  db.applyChanges(uid, { events: [fresh] });
  await cal.syncUser(uid, 'google');
  // Intanto un invitato risponde, e si ricollega lo stesso account.
  await new Promise((r) => setTimeout(r, 10));
  touch(g, g.in('primary').find((o) => o.summary === 'Annullata'), { attendees: [{ email: 'anna@x.it', responseStatus: 'accepted' }] });
  await cal.syncUser(uid, 'google');
  await connect(uid, 'google');
  await cal.syncUser(uid, 'google');
  assert.match(link(uid, 'google').error, /limits/);
  full = false;
  await sync(uid);
  assert.deepEqual(g.in('primary').map((o) => o.summary).sort(), ['Nuova', 'Prima']);
  // Cambiata da scollegati, ricollegata col limite: parte appena passa.
  cal.disconnect(uid, 'google');
  await new Promise((r) => setTimeout(r, 10));
  edit(uid, late.id, { title: 'Dopo', updated_at: Date.now() });
  full = true;
  await connect(uid, 'google');
  for (let i = 0; i < 2; i++) await cal.syncUser(uid, 'google');
  assert.match(link(uid, 'google').error, /limits/);
  full = false;
  await sync(uid); await sync(uid);
  assert.deepEqual(g.in('primary').map((o) => o.summary).sort(), ['Dopo', 'Nuova']);
});

test('se il calendario di partenza non si apre più, la riunione non si dà per annullata', async () => {
  const { g, uid, lavoro } = await google(), e = ev({ title: 'Riunione', calendar: lavoro, attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  const gone = g.calendars.splice(1);
  edit(uid, e.id, { calendar: 'google' });
  await cal.syncUser(uid); await cal.syncUser(uid);
  g.calendars.push(...gone);
  assert.deepEqual([row(e.id).deleted, row(e.id).calendar, g.in('lavoro@group').length, g.in('primary').length], [0, lavoro, 1, 0]);
  const d = fakeDav(), u = nuovo();
  d.me = ['marco@example.com']; d.schedule = true; d.collections = { casa: '' };
  let shut = false;
  cal._setFetch(async (url, o) => (shut && url.includes('/casa/') ? res(404, '') : d.fetch(url, o)));
  await cal.connectWithPassword(u, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  await cal.choose(u, 'caldav', (await cal.available(u, 'caldav')).filter((c) => !c.main).map((c) => c.id));
  const casa = cal.calendarsOf(u)[1].id, x = ev({ title: 'Cena', calendar: casa, attendees: ANNA });
  db.applyChanges(u, { events: [x] });
  await sync(u);
  shut = true;
  edit(u, x.id, { calendar: 'caldav' });
  await cal.syncUser(u); await cal.syncUser(u);
  assert.deepEqual([row(x.id).deleted, row(x.id).calendar, [...d.objs.keys()]], [0, casa, [`/cal/marco/casa/${x.id}.ics`]]);
});

test('la copia dell’evento di un collega, tolta dal calendario, torna quando il collega lo cambia', async () => {
  const a = await google('anna@gmail.com'), b = await google('bruno@gmail.com'), id = project(a.uid, 'progetto-copie');
  db.setNotifyPrefs(b.uid, { calShared: true });
  db.shareProject(a.uid, id, b.uid, 'write');
  const e = ev({ title: 'Cliente', project_id: id, calendar: a.lavoro });
  db.applyChanges(a.uid, { events: [e] });
  await sync(b.uid);
  touch(b.g, b.g.in('primary')[0], { status: 'cancelled' });
  await sync(b.uid);
  edit(a.uid, e.id, { title: 'Cliente 2' });
  await sync(b.uid);
  assert.deepEqual([b.g.in('primary').map((o) => o.summary), row(e.id).deleted], [['Cliente 2'], 0]);
});

// Il servizio sposta, ma la risposta si perde prima che Raptor lo annoti.
const lost = (fake, is) => { let cut = true; return async (url, o) => { const r = await fake.fetch(url, o); if (cut && is(url, o)) { cut = false; throw new Error('rete caduta'); } return r; }; };
test('uno spostamento interrotto a metà si riprende, e l’evento non sparisce', async () => {
  for (const attendees of [ANNA, []]) {
    const { g, uid, lavoro } = await google();
    const e = ev({ title: 'Kick-off', calendar: 'google', attendees });
    db.applyChanges(uid, { events: [e] });
    await sync(uid);
    cal._setFetch(lost(g, (url) => /\/move/.test(url)));
    writes(g);
    edit(uid, e.id, { calendar: lavoro });
    for (let i = 0; i < 3; i++) await cal.syncUser(uid);
    await sync(uid);
    assert.deepEqual([row(e.id).deleted, row(e.id).calendar, g.in('lavoro@group').length, g.in('primary').length, rows(uid).length], [0, lavoro, 1, 0, 1]);
    assert.ok(!writes(g).some((l) => l.includes('sendUpdates=all')));
    edit(uid, e.id, { title: 'Kick-off 2' });
    await sync(uid);
    assert.equal(g.in('lavoro@group')[0].summary, 'Kick-off 2');
  }
  // Anche se intanto quel calendario viene tolto: l'evento è di Raptor e in Raptor resta.
  {
    const { g, uid, lavoro } = await google(), e = ev({ title: 'Mio', calendar: 'google' });
    db.applyChanges(uid, { events: [e] });
    await sync(uid);
    cal._setFetch(lost(g, (url) => /\/move/.test(url)));
    edit(uid, e.id, { calendar: lavoro });
    await cal.syncUser(uid);
    await cal.choose(uid, 'google', []);
    edit(uid, e.id, { title: 'Mio 2' });
    await sync(uid); await sync(uid);
    assert.deepEqual([row(e.id).deleted, row(e.id).title], [0, 'Mio 2']);
  }
  const d = fakeDav(), uid = nuovo();
  d.me = ['marco@example.com']; d.schedule = true; d.collections = { casa: '' };
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  await cal.choose(uid, 'caldav', (await cal.available(uid, 'caldav')).filter((c) => !c.main).map((c) => c.id));
  const casa = cal.calendarsOf(uid)[1].id, e = ev({ title: 'Cena', calendar: 'caldav', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  cal._setFetch(lost(d, (url, o) => o?.method === 'MOVE'));
  edit(uid, e.id, { calendar: casa });
  for (let i = 0; i < 3; i++) await cal.syncUser(uid);
  await sync(uid);
  assert.deepEqual([row(e.id).deleted, row(e.id).calendar, [...d.objs.keys()]], [0, casa, [`/cal/marco/casa/${e.id}.ics`]]);
});

test('una riunione annullata là mentre qui la si sposta è annullata anche qui', async () => {
  const { g, uid, lavoro } = await google(), e = ev({ title: 'Kick-off', calendar: 'google', attendees: ANNA });
  db.applyChanges(uid, { events: [e] });
  await sync(uid);
  touch(g, g.in('primary')[0], { status: 'cancelled' });
  writes(g);
  edit(uid, e.id, { calendar: lavoro });
  await sync(uid); await sync(uid);
  assert.deepEqual([row(e.id).deleted, g.in('lavoro@group').length], [1, 0]);
  assert.ok(!writes(g).some((l) => l.includes('sendUpdates=all')));
});

test('CalDAV: un server che non sa spostare non ferma il calendario', async () => {
  for (const code of [501, 502]) {
    const d = fakeDav(), uid = nuovo();
    d.me = ['marco@example.com']; d.schedule = true; d.collections = { casa: '' };
    cal._setFetch(async (url, o) => (o?.method === 'MOVE' ? res(code, 'Remote destination not supported.') : d.fetch(url, o)));
    await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
    await cal.choose(uid, 'caldav', (await cal.available(uid, 'caldav')).filter((c) => !c.main).map((c) => c.id));
    const casa = cal.calendarsOf(uid)[1].id, plain = ev({ title: 'Cena', calendar: 'caldav' }), meet = ev({ title: 'Riunione', calendar: 'caldav', attendees: ANNA });
    db.applyChanges(uid, { events: [plain, meet] });
    await sync(uid);
    edit(uid, plain.id, { calendar: casa }); edit(uid, meet.id, { calendar: casa });
    await cal.syncUser(uid); await cal.syncUser(uid); await sync(uid);
    assert.deepEqual([row(plain.id).calendar, row(meet.id).calendar, [...d.objs.keys()].sort()], [casa, 'caldav', [`/cal/marco/casa/${plain.id}.ics`, `/cal/marco/lavoro/${meet.id}.ics`].sort()]);
  }
});

test('una volta sola di una serie con invitati non si annulla per rifarla altrove', async () => {
  const d = fakeDav(), uid = nuovo();
  d.me = ['marco@example.com']; d.schedule = true; d.collections = { casa: '' };
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  await cal.choose(uid, 'caldav', (await cal.available(uid, 'caldav')).filter((c) => !c.main).map((c) => c.id));
  const casa = cal.calendarsOf(uid)[1].id;
  d.put('/cal/marco/lavoro/s.ics', ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VEVENT', 'UID:s', 'DTSTAMP:20260101T000000Z', `DTSTART;TZID=Europe/Rome:${compact(day)}T090000`, `DTEND;TZID=Europe/Rome:${compact(day)}T100000`, 'RRULE:FREQ=WEEKLY;COUNT=3', 'SUMMARY:Serie', 'ORGANIZER:mailto:marco@example.com', 'ATTENDEE;PARTSTAT=ACCEPTED:mailto:anna@x.it', 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n'));
  await sync(uid);
  const one = rows(uid)[1];
  d.log.length = 0;
  edit(uid, one.id, { calendar: casa });
  await cal.syncUser(uid);
  assert.match(link(uid, casa).error, /serie con invitati/);
  await sync(uid);
  assert.deepEqual([d.log.filter((l) => /^(MOVE|PUT|DELETE)/.test(l)), row(one.id).calendar], [[], 'caldav']);
});

test('un invito eliminato e ripristinato resta un invito', async () => {
  const { g, uid } = await google();
  g.add('primary', { id: 'I1', summary: 'Colloquio', ...slot(), organizer: { email: 'capo@x.it' }, attendees: [{ email: 'capo@x.it', organizer: true, responseStatus: 'accepted' }, { email: 'marco@gmail.com', self: true, responseStatus: 'accepted' }] });
  await sync(uid);
  const { id } = named(uid, 'Colloquio');
  edit(uid, id, { deleted: 1 });
  edit(uid, id, { deleted: 0 });
  assert.equal(M.eventLock(row(id), null), 'guest');
  await sync(uid);
  await cal.respond(uid, id, 'declined');
  assert.equal(g.get('primary', 'I1').attendees[1].responseStatus, 'declined');
});

test('il cestino che si svuota da solo non annulla le riunioni', async () => {
  const { g, uid } = await google(), id = project(uid, 'progetto-cestino');
  db.applyChanges(uid, { events: [ev({ title: 'Settimanale', project_id: id, calendar: 'google', repeat: 'FREQ=WEEKLY', attendees: ANNA })] });
  await sync(uid);
  editProject(uid, id, { trashed_at: Date.now() });
  await sync(uid); writes(g);
  assert.ok(db.purgeTrash(Date.now() + 31 * 86400000));
  await sync(uid); await sync(uid);
  assert.deepEqual([writes(g), g.in('primary').length, rows(uid).length], [[], 1, 0]);
});

test('cambiato account, il calendario principale prende nome e colore del nuovo', async () => {
  const { uid } = await google(), g2 = fakeGoogle('altra@gmail.com');
  await sync(uid);
  g2.calendars[0].backgroundColor = '#ff0000';
  cal._setFetch(g2.fetch);
  await connect(uid, 'google');
  await sync(uid);
  assert.deepEqual([link(uid, 'google').name, link(uid, 'google').color], ['altra@gmail.com', '#ff0000']);
});

test('un evento nato fuori si può mettere in un altro calendario, o rimettere, dopo averlo scollegato', async () => {
  const { g, uid, lavoro } = await google();
  g.add('primary', { id: 'P1', summary: 'Dentista', ...slot() });
  await sync(uid);
  const e = named(uid, 'Dentista');
  edit(uid, e.id, { calendar: lavoro });
  await sync(uid); await sync(uid);
  await cal.choose(uid, 'google', []);
  if (!row(e.id).deleted) {
    edit(uid, e.id, { calendar: 'google', title: 'Dentista 2' });
    await sync(uid); await sync(uid);
    assert.deepEqual([g.in('primary').map((o) => o.summary), row(e.id).calendar], [['Dentista 2'], 'google']);
  }
  await assert.rejects(cal.choose(uid, 'google', undefined), { status: 400 });
});

test('«Sincronizza» su un servizio legge anche gli altri suoi calendari', async () => {
  const { g, uid } = await google();
  g.add('lavoro@group', { id: 'L1', summary: 'Nuova', ...slot() });
  await cal.syncUser(uid, 'google', { whole: true });
  assert.ok(named(uid, 'Nuova'));
});

const FEED = (body) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//y', ...body, 'END:VCALENDAR', ''].join('\r\n');
const VE = (uid, lines = [], d = day) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `DTSTART;TZID=America/New_York:${compact(d)}T090000`, `DTEND;TZID=America/New_York:${compact(d)}T100000`, ...lines, 'END:VEVENT'];

test('un .ics che non finisce mai di calcolarsi si ferma presto, e una volta sola', async () => {
  const never = FEED(Array.from({ length: 5 }, (_, i) => VE('x' + i, ['SUMMARY:mai', 'RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30;COUNT=5'])).flat());
  let t = Date.now();
  await assert.rejects(importIcs(nuovo(), never), { status: 413 });
  assert.ok(Date.now() - t < 5000, `importazione in ${Date.now() - t} ms`);
  const uid = nuovo();
  let text = FEED(VE('a', ['SUMMARY:Turno']));
  cal._setFetch(async () => res(200, text));
  const key = await cal.subscribe(uid, { url: 'https://x.it/a.ics' });
  await sync(uid);
  text = never; t = Date.now();
  await cal.syncUser(uid);
  assert.ok(Date.now() - t < 5000, `abbonamento in ${Date.now() - t} ms`);
  assert.match(link(uid, key).error, /ripetizioni/);
  t = Date.now();
  await cal.syncUser(uid);
  assert.ok(Date.now() - t < 1000, 'lo stesso file non si ricalcola a ogni giro');
  assert.match(link(uid, key).error, /ripetizioni/);
  assert.deepEqual(rows(uid).map((e) => e.title), ['Turno'], 'quello che c’era resta');
});

test('un .ics grande non ferma il server, e troppi eventi si rifiutano', async () => {
  const uid = nuovo();
  let gap = 0, last = Date.now();
  const clock = setInterval(() => { gap = Math.max(gap, Date.now() - last); last = Date.now(); }, 5);
  try {
    const text = FEED(Array.from({ length: 1500 }, (_, i) => VE('n' + i, ['SUMMARY:evento ' + i], M.addDays(M.today(), i % 300))).flat());
    cal._setFetch(async () => res(200, text));
    await cal.subscribe(uid, { url: 'https://x.it/b.ics' });
    last = Date.now(); gap = 0;
    const t = Date.now();
    await sync(uid);
    assert.equal(rows(uid).length, 1500);
    assert.ok(gap < Math.max(1500, (Date.now() - t) / 2), `fermo per ${gap} ms`);
  } finally { clearInterval(clock); }
  const many = FEED(Array.from({ length: 40 }, (_, i) => VE('s' + i, ['SUMMARY:serie', 'RRULE:FREQ=DAILY;COUNT=3000'])).flat());
  await assert.rejects(importIcs(nuovo(), many), { status: 413 });
});
