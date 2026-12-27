// Più calendari per account, inviti, libero/occupato, abbonamenti e file .ics (ADR 0020).
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-multi-')), 'raptor.db');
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
const nuovo = () => db.createUser({ username: 'utente' + ++n, password: 'password123' }).id;
const day = M.addDays(M.today(), 3), compact = (d) => d.replace(/-/g, '');
const ev = (over) => ({ id: M.uuid(), title: 'Audit', start_date: day, start_time: '10:00', end_time: '11:00', updated_at: Date.now(), ...over });
const row = (id) => db.raw.prepare('SELECT * FROM events WHERE id = ?').get(id);
const rows = (uid) => db.raw.prepare('SELECT * FROM events WHERE user_id = ? AND deleted = 0 ORDER BY title').all(uid);
const named = (uid, title) => rows(uid).find((e) => e.title === title);
const people = (e) => M.attendeesOf(e);
// Come un dispositivo: manda la riga che aveva ricevuto, con le sue modifiche.
const edit = (uid, id, patch) => { const { rev, user_id, ...cur } = row(id); db.applyChanges(uid, { events: [{ ...cur, ...patch, _base: cur, updated_at: cur.updated_at + 10 }] }); };
const link = (uid, key) => cal.calendarsOf(uid).find((c) => c.id === key);
const connect = (uid, provider) => cal.finishOAuth(uid, { provider, verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
const at = (d, h) => ({ dateTime: `${d}T${h}:00`, timeZone: 'Europe/Rome' });
const slot = (h = '14:00', end = '15:00', d = day) => ({ start: at(d, h), end: at(d, end) });
const clean = async (uid) => { await cal.syncUser(uid); for (const c of cal.calendarsOf(uid)) assert.equal(c.error, null, c.id); };

async function google(over = {}) {
  const g = fakeGoogle(), uid = nuovo();
  g.calendars.push({ id: 'lavoro@group', summary: 'Lavoro', accessRole: 'owner', backgroundColor: '#aa3300' }, { id: 'festivi@group', summary: 'Festivi', accessRole: 'reader', backgroundColor: '#00aa33' });
  Object.assign(g, over);
  cal._setFetch(g.fetch);
  await connect(uid, 'google');
  await cal.choose(uid, 'google', ['lavoro@group', 'festivi@group']);
  const key = Object.fromEntries(cal.calendarsOf(uid).map((c) => [c.name, c.id]));
  return { g, uid, lavoro: key.Lavoro, festivi: key.Festivi };
}

test('Google: più calendari, ognuno col suo nome, colore e permesso; gli eventi dicono di quale sono', async () => {
  const { g, uid, lavoro, festivi } = await google();
  assert.match(lavoro, /^google~[0-9a-f]{8}$/);
  g.add('primary', { id: 'P1', summary: 'Dentista', ...slot() });
  g.add('lavoro@group', { id: 'L1', summary: 'Riunione', ...slot() });
  g.add('festivi@group', { id: 'F1', summary: 'Patrono', start: { date: day }, end: { date: M.addDays(day, 1) }, transparency: 'transparent' });
  await clean(uid);
  assert.deepEqual(rows(uid).map((e) => [e.title, e.calendar, e.busy]), [['Dentista', 'google', 1], ['Patrono', festivi, 0], ['Riunione', lavoro, 1]]);
  const main = link(uid, 'google');
  assert.deepEqual([main.name, main.color, main.invites, link(uid, lavoro).color, link(uid, festivi).readonly], ['marco@gmail.com', '#1122aa', 2, '#aa3300', 1]);
  assert.deepEqual((await cal.available(uid, 'google')).map((c) => [c.name, c.main, c.linked, c.readonly]), [['marco@gmail.com', true, true, false], ['Lavoro', false, true, false], ['Festivi', false, true, true]]);
  // Nessun giro a vuoto.
  const rev = db.currentRev(); g.log.length = 0;
  await clean(uid);
  assert.equal(db.currentRev(), rev);
  assert.deepEqual(g.log.filter((l) => !l.startsWith('GET')), []);
  // Un calendario tolto dall'elenco porta via i suoi eventi; quello esterno resta com'è.
  await cal.choose(uid, 'google', ['festivi@group']);
  assert.deepEqual(rows(uid).map((e) => e.title), ['Dentista', 'Patrono']);
  assert.equal(g.in('lavoro@group').length, 1);
});

test('un evento di Raptor va nel calendario scelto, e solo in quello; senza, nei principali come prima', async () => {
  const { g, uid, lavoro } = await google();
  const free = ev({ title: 'Senza' }), chosen = ev({ title: 'Scelto', calendar: lavoro, busy: 0 });
  db.applyChanges(uid, { events: [free, chosen] });
  await clean(uid);
  assert.deepEqual(g.in('primary').map((o) => o.summary), ['Senza']);
  assert.deepEqual(g.in('lavoro@group').map((o) => [o.summary, o.transparency]), [['Scelto', 'transparent']]);
  edit(uid, chosen.id, { title: 'Scelto bene' });
  await clean(uid);
  assert.equal(g.in('lavoro@group')[0].summary, 'Scelto bene');
  assert.equal(g.in('primary').length, 1);
});

test('spostare un evento fra calendari: prima nasce nel nuovo, poi sparisce dal vecchio, e in Raptor è lo stesso', async () => {
  const { g, uid, lavoro } = await google();
  g.add('primary', { id: 'P1', summary: 'Dentista', ...slot() });
  await clean(uid);
  const e = named(uid, 'Dentista');
  edit(uid, e.id, { calendar: lavoro, color: '#123456' });
  await clean(uid); await clean(uid);
  assert.deepEqual([g.in('primary').length, g.in('lavoro@group').map((o) => o.summary)], [0, ['Dentista']]);
  await clean(uid);
  assert.deepEqual(rows(uid).map((x) => [x.id, x.title, x.calendar, x.color]), [[e.id, 'Dentista', lavoro, '#123456']]);
  // E ritorno, da un calendario in più al principale.
  edit(uid, e.id, { calendar: 'google' });
  await clean(uid); await clean(uid); await clean(uid);
  assert.deepEqual([g.in('primary').length, g.in('lavoro@group').length, rows(uid).length], [1, 0, 1]);
});

test('se il calendario nuovo rifiuta, l’evento resta in quello di prima e si aggiorna lì', async () => {
  const { g, uid, lavoro } = await google();
  g.add('primary', { id: 'P1', summary: 'Dentista', ...slot() });
  await clean(uid);
  const e = named(uid, 'Dentista');
  g.refuse = (method) => method === 'POST'; // né spostato né creato
  edit(uid, e.id, { calendar: lavoro });
  await cal.syncUser(uid);
  assert.match(link(uid, lavoro).error || '', /Dentista/);
  assert.deepEqual([g.in('primary').length, row(e.id).calendar], [1, 'google']);
  edit(uid, e.id, { title: 'Dentista (spostato)' });
  await cal.syncUser(uid);
  assert.equal(g.in('primary')[0].summary, 'Dentista (spostato)');
});

test('un evento spostato di calendario dentro Google non si perde', async () => {
  const { g, uid, lavoro } = await google();
  const mine = ev({ title: 'Mio' });
  db.applyChanges(uid, { events: [mine] });
  await clean(uid);
  const o = g.in('primary')[0];
  const { _c, _t, ...copy } = o;
  Object.assign(o, { status: 'cancelled', _t: ++g.tick });
  g.add('lavoro@group', copy);
  await clean(uid); await clean(uid);
  assert.deepEqual(rows(uid).map((e) => [e.title, e.calendar]), [['Mio', lavoro]]);
  assert.equal(g.in('lavoro@group').length, 1);
});

test('un calendario in sola lettura non si scrive: restano propri colore e promemoria', async () => {
  const { g, uid, festivi } = await google();
  g.add('festivi@group', { id: 'F1', summary: 'Patrono', start: { date: day }, end: { date: M.addDays(day, 1) } });
  await clean(uid);
  const e = named(uid, 'Patrono');
  g.log.length = 0;
  edit(uid, e.id, { title: 'Altro', start_date: M.today(), color: '#123456', remind: 'notify', remind_offset: 30 });
  edit(uid, e.id, { deleted: 1 });
  const denied = [];
  const { rev, user_id, ...cur } = row(e.id);
  db.applyChanges(uid, { events: [{ ...cur, title: 'Ancora', _base: cur, updated_at: cur.updated_at + 10 }] }, [], [], null, null, null, denied);
  assert.deepEqual(denied, [{ kind: 'events', id: e.id }]);
  assert.deepEqual([row(e.id).title, row(e.id).start_date, row(e.id).deleted, row(e.id).color, row(e.id).remind], ['Patrono', day, 0, '#123456', 'notify']);
  // Un evento non ci si può mettere, e quando cambia fuori il promemoria resta.
  const other = ev({ title: 'Mio', calendar: festivi });
  db.applyChanges(uid, { events: [other] });
  assert.equal(row(other.id).calendar, null);
  Object.assign(g.get('festivi@group', 'F1'), { summary: 'Santo patrono', etag: '"z"', _t: ++g.tick });
  await clean(uid);
  assert.deepEqual([row(e.id).title, row(e.id).remind_offset], ['Santo patrono', 30]);
  assert.deepEqual(g.log.filter((l) => !l.startsWith('GET') && l.includes('festivi')), []);
});

test('Google: invitare avvisa tutti; le risposte arrivano; togliere uno non tocca gli altri', async () => {
  const { g, uid, lavoro } = await google();
  const e = ev({ title: 'Kick-off', calendar: lavoro, attendees: [{ email: 'anna@x.it', name: 'Anna' }, { email: 'bruno@x.it', optional: true }] });
  db.applyChanges(uid, { events: [e] });
  await clean(uid);
  assert.ok(g.log.includes('POST /calendars/lavoro@group/events sendUpdates=all'), g.log.join('\n'));
  const o = g.in('lavoro@group')[0];
  assert.deepEqual(o.attendees, [{ email: 'anna@x.it', displayName: 'Anna' }, { email: 'bruno@x.it', optional: true }]);
  Object.assign(o, { organizer: { email: 'lavoro@group', self: true }, attendees: [{ email: 'anna@x.it', displayName: 'Anna', responseStatus: 'accepted', comment: 'Porto io la torta' }, { email: 'bruno@x.it', optional: true, responseStatus: 'needsAction' }], etag: '"r"', _t: ++g.tick, updated: new Date().toISOString() });
  await clean(uid);
  assert.equal(people(row(e.id)).find((a) => a.email === 'anna@x.it').response, 'accepted');
  assert.equal(M.isGuest(row(e.id)), false);
  // Un dispositivo non può inventare risposte: può solo togliere e aggiungere.
  edit(uid, e.id, { attendees: [{ email: 'anna@x.it', response: 'declined' }, { email: 'carla@x.it', response: 'accepted' }] });
  assert.deepEqual(M.guestsOf(row(e.id)).map((a) => [a.email, a.response]), [['anna@x.it', 'accepted'], ['carla@x.it', 'needsAction']]);
  await clean(uid);
  assert.deepEqual(g.in('lavoro@group')[0].attendees.map((a) => [a.email, a.comment]), [['anna@x.it', 'Porto io la torta'], ['carla@x.it', undefined]]);
  // Il promemoria è affar proprio: non avvisa nessuno. L'eliminazione sì.
  g.log.length = 0;
  edit(uid, e.id, { remind: 'notify', remind_offset: 5 });
  await clean(uid);
  assert.ok(g.log.some((l) => l.startsWith('PATCH')) && !g.log.some((l) => l.includes('sendUpdates')), g.log.join('\n'));
  edit(uid, e.id, { deleted: 1 });
  await clean(uid);
  assert.ok(g.log.some((l) => /^DELETE .* sendUpdates=all$/.test(l)), g.log.join('\n'));
});

test('gli invitati non finiscono nelle copie degli altri calendari', async () => {
  const { g, uid } = await google();
  db.applyChanges(uid, { events: [ev({ title: 'Solo Raptor', attendees: [{ email: 'anna@x.it' }] })] });
  await clean(uid);
  assert.equal(g.in('primary')[0].attendees, undefined);
  assert.ok(!g.log.some((l) => l.includes('sendUpdates')));
});

test('Google: si risponde a un invito, e l’evento di un altro resta bloccato', async () => {
  const { g, uid } = await google();
  const guests = [{ email: 'capo@x.it', organizer: true, responseStatus: 'accepted' }, { email: 'marco@gmail.com', self: true, responseStatus: 'needsAction' }];
  g.add('primary', { id: 'I1', summary: 'Budget', ...slot(), organizer: { email: 'capo@x.it' }, attendees: guests, hangoutLink: 'https://meet.google.com/abc', reminders: { overrides: [{ method: 'popup', minutes: 10 }] } });
  await clean(uid);
  const e = named(uid, 'Budget');
  assert.deepEqual([M.isGuest(e), M.selfOf(e).response, e.meeting_url], [true, 'needsAction', 'https://meet.google.com/abc']);
  assert.ok(M.eventReminders(e).length);
  edit(uid, e.id, { title: 'Mio', start_time: '08:00', attendees: [] });
  assert.deepEqual([row(e.id).title, row(e.id).start_time, people(row(e.id)).length], ['Budget', '14:00', 2]);
  assert.deepEqual(await cal.respond(uid, e.id, 'declined'), { response: 'declined', series: false });
  assert.deepEqual(g.get('primary', 'I1').attendees.map((a) => a.responseStatus), ['accepted', 'declined']);
  assert.ok(g.log.includes('PATCH /calendars/marco@gmail.com/events/I1 sendUpdates=all') || g.log.includes('PATCH /calendars/primary/events/I1 sendUpdates=all'));
  assert.equal(M.selfOf(row(e.id)).response, 'declined');
  assert.deepEqual(M.eventReminders(row(e.id)), [], 'un invito rifiutato non avvisa');
  await assert.rejects(cal.respond(nuovo(), e.id, 'accepted'), { status: 404 });
  await assert.rejects(cal.respond(uid, e.id, 'forse'), { status: 400 });
});

test('una modifica che il calendario rifiuta non resta solo in Raptor', async () => {
  const { g, uid } = await google();
  g.add('primary', { id: 'P1', summary: 'Assemblea', ...slot() });
  await clean(uid);
  const e = named(uid, 'Assemblea');
  g.refuse = (method) => method === 'PATCH';
  edit(uid, e.id, { title: 'Festa' });
  await clean(uid);
  assert.equal(row(e.id).title, 'Assemblea');
});

test('Outlook: più calendari anche senza le novità, colori, inviti e risposte', async () => {
  const g = fakeGraph(), uid = nuovo();
  g.calendars.push({ id: 'TEAM', name: 'Squadra', canEdit: true, owner: { address: 'marco@example.com' }, color: 'lightTeal' }, { id: 'CAPO', name: 'Capo', canEdit: false, owner: { address: 'capo@example.com' }, hexColor: '#AA00BB' });
  g.noDelta = true;
  cal._setFetch(g.fetch);
  await connect(uid, 'outlook');
  await cal.choose(uid, 'outlook', ['TEAM', 'CAPO']);
  const [, team, capo] = cal.calendarsOf(uid);
  assert.deepEqual([team.color, team.invites, capo.color, capo.readonly], ['#2a9d8f', 2, '#aa00bb', 1]);
  const invite = { isOrganizer: false, organizer: { emailAddress: { address: 'capo@example.com', name: 'Capo' } }, responseStatus: { response: 'notResponded' }, onlineMeeting: { joinUrl: 'https://teams.microsoft.com/l/meetup-join/1' },
    attendees: [{ emailAddress: { address: 'Marco@example.com', name: 'Marco' }, type: 'required', status: { response: 'none' } }] };
  g.add('CAL', { id: 'O1', subject: 'Revisione', ...slot(), ...invite });
  g.add('CAL', { id: 'O2', subject: 'Seriale', ...slot('16:00', '17:00'), ...invite, type: 'occurrence', seriesMasterId: 'SM' });
  g.add('ZZZ', { id: 'SM', subject: 'Seriale', ...slot('16:00', '17:00'), ...invite });
  g.add('TEAM', { id: 'T1', subject: 'Turno', ...slot(), showAs: 'free' });
  await clean(uid);
  const e = named(uid, 'Revisione');
  assert.deepEqual([e.calendar, M.isGuest(e), M.selfOf(e).email, e.meeting_url], ['outlook', true, 'Marco@example.com', 'https://teams.microsoft.com/l/meetup-join/1']);
  assert.deepEqual([named(uid, 'Turno').calendar, named(uid, 'Turno').busy], [team.id, 0]);
  await cal.respond(uid, e.id, 'tentative');
  assert.ok(g.log.includes('POST /me/events/O1/tentativelyAccept'));
  assert.equal(M.selfOf(row(e.id)).response, 'tentative');
  // Una volta di una serie: si risponde a quella, e si sa che ce ne sono altre.
  const s = named(uid, 'Seriale');
  assert.equal((await cal.respond(uid, s.id, 'accepted')).series, true);
  await cal.respond(uid, s.id, 'accepted', true);
  assert.ok(g.log.includes('POST /me/events/SM/accept'));
  // Rifiutato, Outlook toglie l'evento dal calendario.
  await cal.respond(uid, e.id, 'declined');
  assert.equal(row(e.id).deleted, 1);
  // Invitare: chi c'era resta.
  const mine = ev({ title: 'Pranzo', calendar: team.id, attendees: [{ email: 'anna@x.it' }] });
  db.applyChanges(uid, { events: [mine] });
  await clean(uid);
  const o = g.in('TEAM').find((x) => x.subject === 'Pranzo');
  assert.deepEqual(o.attendees, [{ emailAddress: { address: 'anna@x.it', name: 'anna@x.it' }, type: 'required' }]);
  edit(uid, mine.id, { busy: 0, attendees: [...people(row(mine.id)), { email: 'bruno@x.it', optional: true }] });
  await clean(uid);
  assert.deepEqual([o.showAs, o.attendees.map((a) => [a.emailAddress.address, a.type])], ['free', [['anna@x.it', 'required'], ['bruno@x.it', 'optional']]]);
});

test('CalDAV: altri calendari dell’account, inviti se il server li spedisce, risposta nel PARTSTAT', async () => {
  const d = fakeDav(), uid = nuovo();
  d.me = ['marco@example.com']; d.schedule = true;
  d.collections = { casa: '<x:calendar-color xmlns:x="http://apple.com/ns/ical/">#AABBCCFF</x:calendar-color>', scuola: '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>' };
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  await cal.choose(uid, 'caldav', (await cal.available(uid, 'caldav')).filter((c) => !c.main).map((c) => c.id));
  const [main, casa, scuola] = cal.calendarsOf(uid);
  assert.deepEqual([main.name, casa.name, casa.color, casa.readonly, scuola.readonly], ['Lavoro', 'casa', '#aabbcc', 0, 1]);
  const ics = (uidIcs, extra) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//y', 'BEGIN:VEVENT', `UID:${uidIcs}`, 'DTSTAMP:20260101T000000Z', `DTSTART:${compact(day)}T090000`, `DTEND:${compact(day)}T100000`, ...extra, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
  d.put('/cal/marco/casa/i1.ics', ics('i1', ['SUMMARY:Assemblea', 'TRANSP:TRANSPARENT', 'ORGANIZER;CN=Amministratore:mailto:amm@x.it', 'ATTENDEE;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:Marco@example.com', 'ATTENDEE;PARTSTAT=ACCEPTED;CN=Vicina:mailto:vicina@x.it', 'SEQUENCE:3', 'CONFERENCE;VALUE=URI:https://meet.example/1']));
  d.put('/cal/marco/casa/s1.ics', ics('s1', ['SUMMARY:Condominio', 'RRULE:FREQ=DAILY;COUNT=5', 'ORGANIZER:mailto:amm@x.it', 'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:marco@example.com']));
  await clean(uid);
  assert.equal(link(uid, casa.id).invites, 2);
  const e = named(uid, 'Assemblea');
  assert.deepEqual([e.calendar, e.busy, e.meeting_url, M.isGuest(e), people(e).map((a) => [a.email, a.response])], [casa.id, 0, 'https://meet.example/1', true, [['amm@x.it', 'accepted'], ['Marco@example.com', 'needsAction'], ['vicina@x.it', 'accepted']]]);
  await cal.respond(uid, e.id, 'accepted');
  const saved = d.objs.get('/cal/marco/casa/i1.ics').ics.replace(/\r\n /g, '');
  assert.match(saved, /ATTENDEE;PARTSTAT=ACCEPTED:mailto:Marco@example\.com/);
  assert.match(saved, /SEQUENCE:3/, 'chi risponde non cambia la riunione');
  assert.equal(M.selfOf(row(e.id)).response, 'accepted');
  // Una volta sola di una serie complessa: un'eccezione, con il suo giorno.
  const second = rows(uid).filter((x) => x.title === 'Condominio')[1];
  assert.equal((await cal.respond(uid, second.id, 'declined')).series, true);
  const text = d.objs.get('/cal/marco/casa/s1.ics').ics;
  const one = text.split('BEGIN:VEVENT').find((v) => v.includes('RECURRENCE-ID'));
  assert.ok(one.includes(`DTSTART:${compact(second.start_date)}T090000`) && one.includes('PARTSTAT=DECLINED'), one);
  assert.equal(rows(uid).filter((x) => x.title === 'Condominio' && M.declined(x)).length, 1);
  // Un invito nuovo ha organizzatore e invitati; tolti tutti, non è più una riunione.
  const mine = ev({ title: 'Cena', calendar: casa.id, attendees: [{ email: 'anna@x.it', name: 'Anna "Nina"' }] });
  db.applyChanges(uid, { events: [mine] });
  await clean(uid);
  const put = () => d.objs.get(`/cal/marco/casa/${mine.id}.ics`).ics.replace(/\r\n /g, '');
  assert.match(put(), /ORGANIZER:mailto:marco@example\.com/);
  assert.match(put(), /ATTENDEE;CN="?Anna 'Nina'"?;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:anna@x\.it/);
  edit(uid, mine.id, { attendees: [] });
  await clean(uid);
  assert.doesNotMatch(put(), /ATTENDEE|ORGANIZER/);
});

test('CalDAV: un server che non spedisce inviti lo dice', async () => {
  const d = fakeDav(), uid = nuovo();
  d.me = ['marco@example.com'];
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(uid, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  await clean(uid);
  assert.equal(link(uid, 'caldav').invites, 1);
});

const FEED = (body, extra = []) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//x//y', 'X-WR-CALNAME:Turni', 'X-APPLE-CALENDAR-COLOR:#FF8800', ...extra, ...body, 'END:VCALENDAR', ''].join('\r\n');
const VE = (uid, d, lines = []) => ['BEGIN:VEVENT', `UID:${uid}`, 'DTSTAMP:20260101T000000Z', `DTSTART;VALUE=DATE:${compact(d)}`, ...lines, 'END:VEVENT'];

test('abbonamento .ics: si legge soltanto, segue i cambiamenti e non richiede quello che ha già', async () => {
  const uid = nuovo();
  let text = FEED([...VE('a', day, ['SUMMARY:Mattina', 'ATTENDEE:mailto:x@x.it']), ...VE('b', day, ['SUMMARY:Ogni giorno', 'RRULE:FREQ=DAILY']), ...VE('c', '2019-01-01', ['SUMMARY:Vecchio'])]), asked = [];
  cal._setFetch(async (url, o) => { asked.push([url, o.headers['If-None-Match']]); return o.headers['If-None-Match'] === text.length + '' ? res(304, null) : res(200, text, { etag: text.length + '' }); });
  await assert.rejects(cal.subscribe(uid, { url: 'http://x.it/a.ics' }), { status: 400 });
  await assert.rejects(cal.subscribe(uid, { url: 'https://io:segreto@x.it/a.ics' }), { status: 400 });
  const key = await cal.subscribe(uid, { url: 'webcal://x.it/turni.ics?chiave=1' });
  assert.equal(asked[0][0], 'https://x.it/turni.ics?chiave=1');
  assert.equal(await cal.subscribe(uid, { url: 'https://x.it/turni.ics?chiave=1' }), key, 'lo stesso indirizzo è lo stesso calendario');
  await clean(uid);
  assert.deepEqual([link(uid, key).name, link(uid, key).color, link(uid, key).readonly], ['Turni', '#ff8800', 1]);
  assert.deepEqual(rows(uid).map((e) => [e.title, e.calendar, e.repeat !== 'none', e.attendees]), [['Mattina', key, false, null], ['Ogni giorno', key, true, null]]);
  assert.ok(!JSON.stringify(db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ?').all(uid)).includes('chiave=1'), 'l’indirizzo non sta in chiaro');
  const rev = db.currentRev();
  await clean(uid);
  assert.deepEqual([db.currentRev(), asked.at(-1)[1]], [rev, text.length + '']);
  text = FEED(VE('a', M.addDays(day, 1), ['SUMMARY:Sera']));
  await clean(uid);
  assert.deepEqual(rows(uid).map((e) => [e.title, e.start_date]), [['Sera', M.addDays(day, 1)]]);
  // Una pagina qualunque al posto del calendario non lo svuota.
  text = '<html>manutenzione</html>';
  await cal.syncUser(uid);
  assert.match(link(uid, key).error, /\.ics/);
  assert.equal(rows(uid).length, 1);
  cal.disconnect(uid, key);
  assert.equal(rows(uid).length, 0);
});

test('importare un file .ics: eventi di Raptor, senza invitati, e una volta sola', async () => {
  const uid = nuovo(), ny = ['BEGIN:VTIMEZONE', 'TZID:Eastern Standard Time', 'BEGIN:STANDARD', 'DTSTART:20001101T020000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0500', 'END:STANDARD', 'END:VTIMEZONE'];
  const far = ['BEGIN:VEVENT', 'UID:ny', 'DTSTAMP:20260101T000000Z', 'DTSTART;TZID=Eastern Standard Time:20270112T090000', 'DTEND;TZID=Eastern Standard Time:20270112T100000', 'SUMMARY:New York', 'END:VEVENT'];
  const text = FEED([...VE('a', '2019-05-01', ['SUMMARY:Vecchio', 'ATTENDEE:mailto:x@x.it']), ...VE('b', day, ['SUMMARY:Serie', 'RRULE:FREQ=WEEKLY']), ...far], ny);
  assert.deepEqual(await importIcs(uid, text), { name: 'Turni', added: 3, skipped: 0, single: 0, failed: 0 });
  assert.deepEqual(rows(uid).map((e) => [e.title, e.start_date, e.start_time, e.calendar, e.attendees]), [['New York', '2027-01-12', '15:00', null, null], ['Serie', day, null, null, null], ['Vecchio', '2019-05-01', null, null, null]]);
  assert.equal((await importIcs(uid, text)).added, 0);
  db.applyChanges(uid, { events: [{ ...named(uid, 'Serie'), deleted: 1, updated_at: Date.now() + 5 }] });
  assert.equal((await importIcs(uid, text)).added, 1, 'uno eliminato torna');
  await assert.rejects(importIcs(uid, 'ciao'), { status: 400 });
});

test('un’app che non conosce i campi nuovi non li cancella', async () => {
  const { uid, lavoro } = await google();
  const e = ev({ calendar: lavoro, busy: 0, attendees: [{ email: 'anna@x.it' }], meeting_url: 'https://meet.google.com/x' });
  db.applyChanges(uid, { events: [e] });
  const { rev, user_id, calendar, busy, attendees, meeting_url, ...old } = row(e.id);
  db.applyChanges(uid, { events: [{ ...old, title: 'Con la base', _base: old, updated_at: old.updated_at + 1 }] });
  db.applyChanges(uid, { events: [{ ...old, title: 'Senza base', updated_at: old.updated_at + 50 }] });
  const now = row(e.id);
  assert.deepEqual([now.title, now.calendar, now.busy, now.meeting_url, M.guestsOf(now).length], ['Senza base', lavoro, 0, 'https://meet.google.com/x', 1]);
});

test('chi vede l’evento in un progetto condiviso non sa in quale calendario sta, e non lo cambia', async () => {
  const { uid, lavoro } = await google(), other = nuovo();
  db.applyChanges(uid, { projects: [{ id: 'progetto-1', name: 'Comune', updated_at: Date.now() }] });
  db.shareProject(uid, 'progetto-1', other, 'write');
  const e = ev({ project_id: 'progetto-1', calendar: lavoro, attendees: [{ email: 'anna@x.it' }] });
  db.applyChanges(uid, { events: [e] });
  const got = db.changesSince(other, 0).events.find((x) => x.id === e.id);
  // Gli indirizzi degli invitati sono di gente che con il progetto non c'entra.
  assert.deepEqual([got.calendar, got.attendees, got.others, got.locked], [null, [], 1, undefined]);
  db.applyChanges(other, { events: [{ ...got, title: 'Cambiato', attendees: [], _base: got, updated_at: got.updated_at + 10 }] });
  assert.deepEqual([row(e.id).title, row(e.id).calendar, M.guestsOf(row(e.id)).length], ['Cambiato', lavoro, 1]);
  assert.deepEqual(db.changesSince(uid, 0).calendars.map((c) => c.id), ['google', ...cal.calendarsOf(uid).slice(1).map((c) => c.id)]);
  assert.deepEqual(db.changesSince(other, 0).calendars, []);
});

test('un calendario nascosto non avvisa, e scollegare il principale scollega gli altri', async () => {
  const { g, uid, lavoro } = await google();
  g.add('lavoro@group', { id: 'L1', summary: 'Riunione', ...slot(), reminders: { overrides: [{ method: 'popup', minutes: 10 }] } });
  await clean(uid);
  const warned = () => db.liveEventsWithReminders().filter((e) => e.user_id === uid).length;
  assert.equal(warned(), 1);
  cal.updateCalendar(uid, lavoro, { hidden: true, name: 'Ufficio', color: '#010203' });
  assert.equal(warned(), 0);
  // Nome e colore scelti qui restano anche rileggendo l'elenco.
  await cal.available(uid, 'google');
  assert.deepEqual([link(uid, lavoro).name, link(uid, lavoro).color], ['Ufficio', '#010203']);
  cal.disconnect(uid, 'google');
  assert.deepEqual([cal.calendarsOf(uid).length, rows(uid).length], [0, 0]);
});

test('ricollegando un altro account gli altri calendari se ne vanno; con lo stesso restano', async () => {
  const { g, uid } = await google();
  await connect(uid, 'google');
  assert.equal(cal.calendarsOf(uid).length, 3);
  await clean(uid);
  cal._setFetch(fakeGoogle('altra@gmail.com').fetch);
  await connect(uid, 'google');
  assert.deepEqual(cal.calendarsOf(uid).map((c) => c.id), ['google']);
  assert.ok(g);
});

test('dopo l’aggiornamento i campi nuovi si leggono una volta, e quelli di fuori non si toccano', async () => {
  const g = fakeGoogle(), uid = nuovo();
  cal._setFetch(g.fetch);
  await connect(uid, 'google');
  g.add('primary', { id: 'V1', summary: 'Vecchio', ...slot(), transparency: 'transparent', organizer: { email: 'capo@x.it' }, attendees: [{ email: 'marco@gmail.com', self: true, responseStatus: 'accepted' }] });
  const mine = ev({ title: 'Mio' });
  db.applyChanges(uid, { events: [mine] });
  await clean(uid);
  g.in('primary').find((o) => o.summary === 'Mio').transparency = 'transparent';
  // Com'era prima: niente campi nuovi né negli abbinamenti né negli eventi.
  for (const m of db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ?').all(uid)) { const { busy, attendees, ...s } = JSON.parse(m.snapshot); db.raw.prepare('UPDATE cal_map SET snapshot = ? WHERE user_id = ? AND event_id = ?').run(JSON.stringify(s), uid, m.event_id); }
  db.raw.prepare('UPDATE events SET busy = 1, attendees = NULL WHERE user_id = ?').run(uid);
  const l = db.raw.prepare('SELECT state FROM cal_links WHERE user_id = ?').get(uid), { fields, ...state } = JSON.parse(l.state);
  db.raw.prepare('UPDATE cal_links SET state = ? WHERE user_id = ?').run(JSON.stringify(state), uid);
  edit(uid, mine.id, { title: 'Mio, cambiato' });
  g.bodies.length = 0;
  await clean(uid);
  assert.deepEqual(g.bodies, [{ summary: 'Mio, cambiato' }], 'libero/occupato di fuori non si riscrive');
  await clean(uid);
  assert.deepEqual([named(uid, 'Vecchio').busy, M.isGuest(named(uid, 'Vecchio'))], [0, true]);
  const rev = db.currentRev();
  await clean(uid);
  assert.equal(db.currentRev(), rev);
});

test('migrazione 15: gli eventi arrivati da un calendario dicono quale, senza sembrare modificati', () => {
  const { spawnSync } = require('child_process');
  const Database = require('better-sqlite3');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-multi-15-')), 'raptor.db');
  const open = () => { const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'db.js'))})`], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); };
  open();
  const d = new Database(file);
  for (const [t, cols] of [['events', ['calendar', 'busy', 'attendees', 'meeting_url']], ['cal_links', ['calendar', 'name', 'color', 'hidden', 'readonly', 'invites']]]) for (const c of cols) d.exec(`ALTER TABLE ${t} DROP COLUMN ${c}`);
  d.pragma('user_version = 14');
  d.exec("INSERT INTO users (id, username, created_at) VALUES (1, 'anna', 1)");
  const add = d.prepare("INSERT INTO events (id, user_id, title, start_date, created_at, updated_at, rev) VALUES (?, 1, ?, '2026-12-01', 1, 7, 9)"), map = d.prepare('INSERT INTO cal_map (user_id, provider, event_id, remote_id, origin, raptor_updated) VALUES (1, ?, ?, ?, ?, 7)');
  for (const id of ['da-fuori', 'nato-qui', 'senza-niente']) add.run(id, id);
  map.run('google', 'da-fuori', 'R1', 'remote'); map.run('google', 'nato-qui', 'R2', 'raptor'); map.run('outlook', 'da-fuori', 'R3', 'raptor');
  d.close();
  open();
  const now = new Database(file, { readonly: true });
  assert.deepEqual(now.prepare('SELECT id, calendar, busy, updated_at, rev > 9 AS sent FROM events ORDER BY id').all(), [
    { id: 'da-fuori', calendar: 'google', busy: 1, updated_at: 7, sent: 1 }, { id: 'nato-qui', calendar: null, busy: 1, updated_at: 7, sent: 0 }, { id: 'senza-niente', calendar: null, busy: 1, updated_at: 7, sent: 0 }]);
  now.close();
});
