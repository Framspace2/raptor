// Test dei calendari esterni (Outlook, Google, CalDAV) con servizi finti in memoria.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-cal-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.TZ = 'Europe/Rome';
process.env.MS_TENANT_ID = 'tenant';
process.env.MS_CLIENT_ID = 'client';
process.env.MS_CLIENT_SECRET = 'secret';
process.env.GOOGLE_CLIENT_ID = 'gclient';
process.env.GOOGLE_CLIENT_SECRET = 'gsecret';
process.env.CALDAV_ENABLED = 'true';

const db = require('../db');
const cal = require('../calsync');
const common = require('../calsync/common');
const M = require('../public/js/model.js');
const outlookP = require('../calsync/outlook');
const caldavP = require('../calsync/caldav');
const { fakeDav } = require('./finto-caldav');

const ev = (over) => ({ id: M.uuid(), title: 'Audit', start_date: M.addDays(M.today(), 2), start_time: '10:00', end_time: '11:30', updated_at: Date.now(), ...over });
const rows = (uid) => db.raw.prepare('SELECT * FROM events WHERE user_id = ? AND deleted = 0').all(uid);
const row = (id) => db.raw.prepare('SELECT * FROM events WHERE id = ?').get(id);
const edit = (uid, id, patch) => { const cur = row(id); db.applyChanges(uid, { events: [{ ...cur, ...patch, updated_at: cur.updated_at + 10 }] }); };
const statusOf = (uid, p) => cal.status(uid).find((x) => x.id === p);
const res = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  text: async () => (body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body)),
  json: async () => (typeof body === 'string' ? JSON.parse(body) : body),
});

// ── Comuni ───────────────────────────────────────────────────
test('ripetizioni: RRULE ↔ Raptor, solo quelle esprimibili', () => {
  for (const r of ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'every:2:week', 'every:3:month', 'every:5:day']) {
    assert.strictEqual(common.repeatFromRRule(common.rruleOf({ start_date: '2026-07-10', repeat: r }), { start_date: '2026-07-10' }), M.upgradeRepeat(r, '2026-07-10'), r);
  }
  const { seal, unseal } = cal._internal;
  const s = seal({ password: 'segreta' });
  assert.ok(!s.includes('segreta'));
  assert.deepStrictEqual(unseal(s), { password: 'segreta' });
});

test('solo i connettori configurati sono attivi', () => {
  const u = db.createUser({ username: 'conf', password: 'password123' });
  assert.deepStrictEqual(cal.status(u.id).map((p) => p.id), ['outlook', 'google', 'caldav']);
  process.env.CALDAV_ENABLED = 'false';
  assert.deepStrictEqual(cal.status(u.id).map((p) => p.id), ['outlook', 'google']);
  process.env.CALDAV_ENABLED = 'true';
});

// ── Outlook ──────────────────────────────────────────────────
function fakeGraph() {
  const g = { events: new Map(), log: [], tick: 0, removed: [], seq: 0 };
  const key = () => 'ck' + ++g.seq;
  g.add = (e) => { const o = { type: 'singleInstance', changeKey: key(), lastModifiedDateTime: new Date().toISOString(), ...e, _t: ++g.tick }; g.events.set(o.id, o); return o; };
  const view = (o) => { const { _t, ...rest } = o; return o.recurrence ? { ...rest, id: o.id + '-occ1', type: 'occurrence', seriesMasterId: o.id, recurrence: null } : rest; };
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    if (u.hostname === 'login.microsoftonline.com') return res(200, { access_token: 'at', refresh_token: 'rt', expires_in: 3600 });
    const p = u.pathname.replace('/v1.0', '');
    g.log.push(`${method} ${p}`);
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (p === '/me') return res(200, { mail: 'marco@example.com' });
    if (p === '/me/events' && method === 'GET') {
      const v = / and ep\/value eq '([^']+)'/.exec(u.searchParams.get('$filter'))[1];
      return res(200, { value: [...g.events.values()].filter((o) => o.singleValueExtendedProperties?.some((x) => x.value === v)) });
    }
    if (p === '/me/events' && method === 'POST') { const o = g.add({ id: 'new' + g.seq, ...body, type: body.recurrence ? 'seriesMaster' : 'singleInstance' }); return res(201, o); }
    if (/^\/me\/events\/[^/]+\/calendar$/.test(p)) { const o = g.events.get(decodeURIComponent(p.split('/')[3])); return res(200, { id: o.cal || 'principale', isDefaultCalendar: !o.cal }); }
    const m = /^\/me\/events\/([^/]+)(\/instances)?$/.exec(p);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const o = g.events.get(id);
      if (m[2]) (g.windows ||= []).push(u.searchParams.get('startDateTime'));
      if (m[2]) return res(200, { value: o ? [{ id: id + '-' + u.searchParams.get('startDateTime').slice(0, 10), start: { dateTime: u.searchParams.get('startDateTime').slice(0, 19), timeZone: 'Europe/Rome' } }] : [] });
      if (method === 'DELETE' && /-\d{4}-\d{2}-\d{2}$/.test(id)) return res(204, null);
      if (!o) return res(404, { error: { code: 'ErrorItemNotFound', message: 'not found' } });
      if (method === 'GET') return res(200, o);
      if (method === 'DELETE') { g.events.delete(id); g.removed.push({ id, t: ++g.tick }); return res(204, null); }
      if (method === 'PATCH') { g.lastPatch = body; Object.assign(o, body, { changeKey: key(), _t: ++g.tick, lastModifiedDateTime: new Date().toISOString() }); return res(200, o); }
    }
    if (p === '/me/calendarView/delta') {
      const since = Number(u.searchParams.get('$deltatoken') || 0);
      const value = [...g.events.values()].filter((o) => o._t > since).map(view);
      if (since) for (const r of g.removed) if (r.t > since) value.push({ id: r.id, '@removed': { reason: 'deleted' } });
      return res(200, { value, '@odata.deltaLink': `https://graph.microsoft.com/v1.0/me/calendarView/delta?$deltatoken=${g.tick}` });
    }
    return res(400, { error: { message: 'non gestito ' + method + ' ' + p } });
  };
  return g;
}
const connectOAuth = (uid, provider) => cal.finishOAuth(uid, { provider, verifier: 'v', redirectUri: 'https://x/cb' }, 'code');

test('Outlook: conversioni nel fuso, giornata intera, ripetizioni', () => {
  const { toGraph, fromGraph, repeatFrom, recurrenceOf } = outlookP._internal;
  const g = toGraph({ title: 'A', start_date: '2026-07-10', start_time: '10:00', end_time: '11:00', remind: 'notify', remind_offset: 15, repeat: 'weekly' });
  assert.deepStrictEqual(g.start, { dateTime: '2026-07-10T10:00:00', timeZone: 'Europe/Rome' });
  assert.deepStrictEqual(g.recurrence.pattern.daysOfWeek, ['friday']);
  const d = toGraph({ title: 'Ferie', start_date: '2026-08-10', end_date: '2026-08-14' });
  assert.strictEqual(d.end.dateTime, '2026-08-15T00:00:00');
  const back = fromGraph({ subject: 'Ferie', isAllDay: true, start: d.start, end: d.end });
  assert.deepStrictEqual([back.start_date, back.end_date], ['2026-08-10', '2026-08-14']);
  const utc = fromGraph({ subject: 'X', start: { dateTime: '2026-07-10T08:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-07-10T09:00:00.0000000', timeZone: 'UTC' } });
  assert.strictEqual(utc.start_time, '10:00');
  for (const r of ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'every:2:week']) assert.strictEqual(repeatFrom(recurrenceOf({ start_date: '2026-07-10', repeat: r }), '2026-07-10'), M.upgradeRepeat(r, '2026-07-10'));
});

test('Outlook: nei due sensi, senza giri a vuoto', async () => {
  const g = fakeGraph();
  cal._setFetch(g.fetch);
  const u = db.createUser({ username: 'marco', password: 'password123' });
  const mine = ev({ title: 'Riunione fornitori' });
  db.applyChanges(u.id, { events: [mine] });
  const day = M.addDays(M.today(), 3);
  g.add({ id: 'OUT1', subject: 'Call con Milano', body: { content: 'ordine del giorno' }, location: { displayName: 'Teams' },
    start: { dateTime: `${day}T14:00:00.0000000`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day}T15:00:00.0000000`, timeZone: 'Europe/Rome' }, isReminderOn: true, reminderMinutesBeforeStart: 15 });

  assert.strictEqual(await connectOAuth(u.id, 'outlook'), 'marco@example.com');
  await cal.syncUser(u.id);
  assert.strictEqual(statusOf(u.id, 'outlook').error, null);
  const created = [...g.events.values()].find((o) => o.subject === 'Riunione fornitori');
  assert.ok(created, 'evento di Raptor creato in Outlook');
  assert.strictEqual(created.start.dateTime, `${mine.start_date}T10:00:00`);
  const call = rows(u.id).find((e) => e.title === 'Call con Milano');
  assert.deepStrictEqual([call.start_date, call.start_time, call.end_time, call.location, call.remind, call.remind_offset], [day, '14:00', '15:00', 'Teams', 'notify', 15]);
  assert.strictEqual(rows(u.id).length, 2, 'niente doppioni');

  g.log.length = 0;
  const rev = db.currentRev();
  await cal.syncUser(u.id);
  assert.deepStrictEqual(g.log.filter((l) => !l.startsWith('GET')), []);
  assert.strictEqual(db.currentRev(), rev);

  edit(u.id, call.id, { title: 'Call con Milano (spostata)' });
  await cal.syncUser(u.id);
  assert.deepStrictEqual(Object.keys(g.lastPatch), ['subject']);

  Object.assign(g.events.get(created.id), { subject: 'Riunione fornitori (sala B)', changeKey: 'x1', _t: ++g.tick, lastModifiedDateTime: new Date(Date.now() + 60000).toISOString() });
  await cal.syncUser(u.id);
  assert.strictEqual(row(mine.id).title, 'Riunione fornitori (sala B)');

  g.events.delete('OUT1'); g.removed.push({ id: 'OUT1', t: ++g.tick });
  await cal.syncUser(u.id);
  assert.ok(!rows(u.id).some((e) => e.title.startsWith('Call con Milano')));

  edit(u.id, mine.id, { deleted: 1 });
  await cal.syncUser(u.id);
  assert.ok(!g.events.has(created.id));
});

// Un lunedì vicino: le serie feriali di prova non dipendono dal giorno in cui girano i test.
const lunedi = M.firstDue(M.addDays(M.today(), 2), 'FREQ=WEEKLY;BYDAY=MO');
test('Outlook: serie nata in Raptor, saltare una volta la cancella lì', async () => {
  const g = fakeGraph();
  cal._setFetch(g.fetch);
  const u = db.createUser({ username: 'serie', password: 'password123' });
  await connectOAuth(u.id, 'outlook');
  const s = ev({ title: 'Stand-up', repeat: 'weekdays', start_date: lunedi, start_time: '09:00', end_time: '09:15' });
  db.applyChanges(u.id, { events: [s] });
  await cal.syncUser(u.id);
  const master = [...g.events.values()].find((o) => o.subject === 'Stand-up');
  assert.strictEqual(master.type, 'seriesMaster');
  assert.strictEqual(rows(u.id).length, 1);
  const skipDay = M.addDays(s.start_date, 7);
  g.log.length = 0;
  edit(u.id, s.id, { skip: skipDay });
  await cal.syncUser(u.id);
  assert.ok(g.log.includes(`DELETE /me/events/${master.id}-${skipDay}`), g.log.join('\n'));
  // La finestra ha lo scarto del fuso: senza, una volta alle 00:30 ne resterebbe fuori (#203).
  assert.match(g.windows.at(-1), /^\d{4}-\d\d-\d\dT00:00:00\+0[12]:00$/);
  assert.ok(!g.log.some((l) => l.startsWith('PATCH')));
});

// ── Google ───────────────────────────────────────────────────
function fakeGoogle() {
  const g = { events: new Map(), log: [], tick: 0, seq: 0 };
  g.add = (e) => { const o = { status: 'confirmed', etag: '"e' + ++g.seq + '"', updated: new Date().toISOString(), ...e, _t: ++g.tick }; g.events.set(o.id, o); return o; };
  const out = ({ _t, ...o }) => o;
  g.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    if (u.hostname === 'oauth2.googleapis.com') return res(200, { access_token: 'gat', refresh_token: 'grt', expires_in: 3600, id_token: 'x.' + Buffer.from(JSON.stringify({ email: 'marco@gmail.com' })).toString('base64url') + '.y' });
    const p = u.pathname.replace('/calendar/v3', '');
    g.log.push(`${method} ${p}`);
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (p === '/users/me/calendarList/primary') return res(200, { id: 'marco@gmail.com', defaultReminders: [{ method: 'popup', minutes: 10 }] });
    if (p === '/calendars/primary/events' && method === 'GET' && u.searchParams.has('privateExtendedProperty')) {
      const [k, v] = u.searchParams.get('privateExtendedProperty').split('=');
      return res(200, { items: [...g.events.values()].filter((o) => o.status !== 'cancelled' && o.extendedProperties?.private?.[k] === v).map(out) });
    }
    if (p === '/calendars/primary/events' && method === 'GET') {
      const since = Number(u.searchParams.get('syncToken') || 0);
      return res(200, { items: [...g.events.values()].filter((o) => o._t > since).map(out), nextSyncToken: String(g.tick) });
    }
    if (p === '/calendars/primary/events' && method === 'POST') return res(200, out(g.add({ id: 'g' + ++g.seq, ...body })));
    const m = /^\/calendars\/primary\/events\/([^/]+)$/.exec(p);
    if (m) {
      const o = g.events.get(decodeURIComponent(m[1]));
      if (!o || (o.status === 'cancelled' && method !== 'GET')) return res(404, { error: { message: 'Not Found' } });
      if (method === 'GET') return res(200, out(o));
      if (method === 'DELETE') { Object.assign(o, { status: 'cancelled', _t: ++g.tick }); return res(204, null); }
      if (method === 'PATCH') { g.lastPatch = body; Object.assign(o, body, { etag: '"e' + ++g.seq + '"', _t: ++g.tick, updated: new Date().toISOString() }); return res(200, out(o)); }
    }
    return res(400, { error: { message: 'non gestito ' + method + ' ' + p } });
  };
  return g;
}

test('Google: nei due sensi, serie con giorni saltati e volte modificate', async () => {
  const g = fakeGoogle();
  cal._setFetch(g.fetch);
  const u = db.createUser({ username: 'gmarco', password: 'password123' });
  const day = M.addDays(M.today(), 4);
  g.add({ id: 'G1', summary: 'Dentista', start: { dateTime: `${day}T16:30:00+01:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day}T17:30:00+01:00` }, reminders: { useDefault: true } });
  // Serie settimanale con una volta saltata e una spostata.
  const first = M.addDays(M.today(), 1);
  const dow = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][M.parseYmd(first).getDay()];
  const moved = M.addDays(first, 14);
  g.add({ id: 'GS', summary: 'Calcetto', start: { date: first }, end: { date: M.addDays(first, 1) }, recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${dow}`, `EXDATE;VALUE=DATE:${M.addDays(first, 7).replace(/-/g, '')}`] });
  g.add({ id: `GS_${moved.replace(/-/g, '')}`, recurringEventId: 'GS', originalStartTime: { date: moved }, summary: 'Calcetto (al chiuso)', start: { date: M.addDays(moved, 1) }, end: { date: M.addDays(moved, 2) } });
  const mine = ev({ title: 'Revisione furgone', start_time: null, end_time: null });
  db.applyChanges(u.id, { events: [mine] });

  assert.strictEqual(await connectOAuth(u.id, 'google'), 'marco@gmail.com');
  await cal.syncUser(u.id);
  assert.strictEqual(statusOf(u.id, 'google').error, null);
  const dent = rows(u.id).find((e) => e.title === 'Dentista');
  assert.deepStrictEqual([dent.start_time, dent.end_time, dent.remind, dent.remind_offset], ['16:30', '17:30', 'notify', 10]);
  const serie = rows(u.id).find((e) => e.title === 'Calcetto');
  assert.strictEqual(serie.repeat, 'FREQ=WEEKLY;BYDAY=' + M.DAYS[(M.parseYmd(serie.start_date).getDay() + 6) % 7]);
  assert.deepStrictEqual(serie.skip.split(','), [M.addDays(first, 7), moved]);
  assert.ok(rows(u.id).some((e) => e.title === 'Calcetto (al chiuso)' && e.repeat === 'none'));
  const gm = [...g.events.values()].find((o) => o.summary === 'Revisione furgone');
  assert.deepStrictEqual(gm.start, { date: mine.start_date });

  g.log.length = 0;
  await cal.syncUser(u.id);
  assert.deepStrictEqual(g.log.filter((l) => !l.startsWith('GET')), []);

  // Saltata una volta in Raptor: EXDATE in Google, la volta spostata resta.
  const skip3 = M.addDays(first, 21);
  edit(u.id, serie.id, { skip: [serie.skip, skip3].join(',') });
  await cal.syncUser(u.id);
  assert.deepStrictEqual(Object.keys(g.lastPatch), ['recurrence']);
  assert.ok(g.lastPatch.recurrence.includes(`EXDATE;VALUE=DATE:${skip3.replace(/-/g, '')}`));
  assert.ok(!g.lastPatch.recurrence.some((l) => l.includes(moved.replace(/-/g, ''))), 'la volta spostata non si cancella');

  // Cancellato in Google: sparisce da Raptor.
  Object.assign(g.events.get('G1'), { status: 'cancelled', _t: ++g.tick });
  await cal.syncUser(u.id);
  assert.ok(!rows(u.id).some((e) => e.title === 'Dentista'));
});

test('Google: la serie passata al proprietario del progetto non blocca il calendario di chi esce', async () => {
  const g = fakeGoogle();
  cal._setFetch(g.fetch);
  const [capo, esce] = ['gcapo', 'gesce'].map((username) => db.createUser({ username, password: 'password123' }).id);
  db.applyChanges(capo, { projects: [{ id: 'cal-proj-1', name: 'Turni', updated_at: Date.now() }] });
  db.shareProject(capo, 'cal-proj-1', esce, 'write');
  const first = M.addDays(M.today(), 1), via = M.addDays(first, 7);
  const dow = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][M.parseYmd(first).getDay()];
  g.add({ id: 'GT', summary: 'Turno', start: { date: first }, end: { date: M.addDays(first, 1) }, recurrence: [`RRULE:FREQ=WEEKLY;BYDAY=${dow}`] });
  await connectOAuth(esce, 'google');
  await cal.syncUser(esce);
  const turno = rows(esce).find((e) => e.title === 'Turno');
  edit(esce, turno.id, { project_id: 'cal-proj-1' });
  await cal.syncUser(esce);
  db.unshareProject('cal-proj-1', esce);
  assert.strictEqual(row(turno.id).user_id, capo);
  g.add({ id: `GT_${via.replace(/-/g, '')}`, status: 'cancelled', recurringEventId: 'GT', originalStartTime: { date: via } });
  await cal.syncUser(esce);
  assert.strictEqual(statusOf(esce, 'google').error, null);
  assert.strictEqual(row(turno.id).skip, null, 'l’evento del proprietario non cambia');
});

// ── CalDAV ───────────────────────────────────────────────────
const ics = (...lines) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:test', ...lines, 'END:VCALENDAR'].join('\r\n') + '\r\n';

test('CalDAV: scoperta, nei due sensi, serie e serie complesse', async () => {
  const d = fakeDav();
  cal._setFetch(d.fetch);
  const u = db.createUser({ username: 'dmarco', password: 'password123' });
  const day = M.addDays(M.today(), 5).replace(/-/g, '');
  d.put('/cal/marco/lavoro/a.ics', ics('BEGIN:VEVENT', 'UID:a', 'DTSTAMP:20261201T000000Z', `DTSTART;TZID=Europe/Rome:${day}T083000`, `DTEND;TZID=Europe/Rome:${day}T093000`, 'SUMMARY:Collaudo linea 2', 'LOCATION:Reparto B',
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT30M', 'END:VALARM', 'END:VEVENT'));
  // In un altro fuso: New York 9:00 = 15:00 da noi.
  d.put('/cal/marco/lavoro/ny.ics', ics('BEGIN:VEVENT', 'UID:ny', 'DTSTAMP:20261201T000000Z', `DTSTART;TZID=America/New_York:${day}T090000`, 'DURATION:PT1H', 'SUMMARY:Call USA', 'END:VEVENT'));
  const first = M.addDays(M.today(), 2);
  d.put('/cal/marco/lavoro/b.ics', ics('BEGIN:VEVENT', 'UID:b', 'DTSTAMP:20261201T000000Z', `DTSTART;TZID=Europe/Rome:${first.replace(/-/g, '')}T090000`, `DTEND;TZID=Europe/Rome:${first.replace(/-/g, '')}T091500`,
    'RRULE:FREQ=DAILY', `EXDATE;TZID=Europe/Rome:${M.addDays(first, 1).replace(/-/g, '')}T090000`, 'SUMMARY:Briefing', 'END:VEVENT'));
  d.put('/cal/marco/lavoro/c.ics', ics('BEGIN:VEVENT', 'UID:c', 'DTSTAMP:20261201T000000Z', `DTSTART;VALUE=DATE:${first.replace(/-/g, '')}`,
    'RRULE:FREQ=MONTHLY;BYDAY=1MO;COUNT=3', 'SUMMARY:Riunione mensile', 'END:VEVENT'));

  await assert.rejects(cal.connectWithPassword(u.id, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'sbagliata' }), /Utente o password/);
  const account = await cal.connectWithPassword(u.id, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' });
  assert.strictEqual(account, 'marco · Lavoro', 'sceglie il calendario di eventi, non quello di attività');
  await cal.syncUser(u.id);
  assert.strictEqual(statusOf(u.id, 'caldav').error, null);
  const coll = rows(u.id).find((e) => e.title === 'Collaudo linea 2');
  assert.deepStrictEqual([coll.start_time, coll.end_time, coll.location, coll.remind_offset], ['08:30', '09:30', 'Reparto B', 30]);
  assert.strictEqual(rows(u.id).find((e) => e.title === 'Call USA').start_time, '15:00');
  const brief = rows(u.id).find((e) => e.title === 'Briefing');
  assert.deepStrictEqual([brief.repeat, brief.skip], ['FREQ=DAILY', M.addDays(first, 1)]);
  assert.strictEqual(rows(u.id).filter((e) => e.title === 'Riunione mensile').length, 3, 'serie complessa: tre volte singole');

  // Niente cambiato: solo il controllo del ctag.
  d.log.length = 0;
  await cal.syncUser(u.id);
  assert.deepStrictEqual(d.log, ['PROPFIND /cal/marco/lavoro/']);

  // Raptor → CalDAV
  const mine = ev({ title: 'Ordine acciaio', remind: 'notify', remind_offset: 60 });
  db.applyChanges(u.id, { events: [mine] });
  await cal.syncUser(u.id);
  const href = `/cal/marco/lavoro/${mine.id}.ics`;
  assert.ok(d.objs.has(href));
  assert.match(d.objs.get(href).ics, /DTSTART;TZID=Europe\/Rome:\d{8}T100000/);
  assert.match(d.objs.get(href).ics, /BEGIN:VTIMEZONE/);
  assert.match(d.objs.get(href).ics, /TRIGGER:-PT60M/);

  // Modifica in Raptor di un evento CalDAV: si riscrive tenendo il resto.
  edit(u.id, coll.id, { title: 'Collaudo linea 2 (rinviato)', start_time: '11:00', end_time: '12:00' });
  await cal.syncUser(u.id);
  const a = d.objs.get('/cal/marco/lavoro/a.ics').ics;
  assert.match(a, /SUMMARY:Collaudo linea 2 \(rinviato\)/);
  assert.match(a, /DTSTART;TZID=Europe\/Rome:\d{8}T110000/);
  assert.match(a, /LOCATION:Reparto B/);
  assert.match(a, /TRIGGER:-PT30M/);

  // Saltata una volta della serie in Raptor → EXDATE nell'oggetto.
  edit(u.id, brief.id, { skip: [brief.skip, M.addDays(first, 3)].join(',') });
  await cal.syncUser(u.id);
  assert.ok(d.objs.get('/cal/marco/lavoro/b.ics').ics.includes(`${M.addDays(first, 3).replace(/-/g, '')}T090000`));

  // Eliminata in Raptor una volta della serie complessa → EXDATE.
  const una = rows(u.id).find((e) => e.title === 'Riunione mensile');
  edit(u.id, una.id, { deleted: 1 });
  await cal.syncUser(u.id);
  assert.match(d.objs.get('/cal/marco/lavoro/c.ics').ics, /EXDATE/);
  assert.strictEqual(rows(u.id).filter((e) => e.title === 'Riunione mensile').length, 2);

  // Eliminato sul server: sparisce da Raptor.
  d.objs.delete('/cal/marco/lavoro/ny.ics'); d.ctag++;
  await cal.syncUser(u.id);
  assert.ok(!rows(u.id).some((e) => e.title === 'Call USA'));

  // Nessun giro a vuoto dopo tutte queste modifiche.
  await cal.syncUser(u.id);
  d.log.length = 0;
  const rev = db.currentRev();
  await cal.syncUser(u.id);
  assert.deepStrictEqual(d.log.filter((l) => !l.startsWith('PROPFIND') && !l.startsWith('REPORT')), []);
  assert.strictEqual(db.currentRev(), rev);
});

test('più calendari: le copie da uno non finiscono negli altri; scollegare toglie le copie', async () => {
  const g = fakeGraph(), gg = fakeGoogle();
  cal._setFetch((url, o) => (/microsoft/.test(url) ? g.fetch(url, o) : gg.fetch(url, o)));
  const u = db.createUser({ username: 'tutti', password: 'password123' });
  const day = M.addDays(M.today(), 2);
  g.add({ id: 'W1', subject: 'Riunione di lavoro', start: { dateTime: `${day}T10:00:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day}T11:00:00`, timeZone: 'Europe/Rome' } });
  await connectOAuth(u.id, 'outlook');
  await connectOAuth(u.id, 'google');
  const mine = ev({ title: 'Mio evento' });
  db.applyChanges(u.id, { events: [mine] });
  await cal.syncUser(u.id);
  await cal.syncUser(u.id);
  assert.ok(rows(u.id).some((e) => e.title === 'Riunione di lavoro'));
  assert.ok(![...gg.events.values()].some((o) => o.summary === 'Riunione di lavoro'), 'la riunione di Outlook non va in Google');
  assert.ok([...gg.events.values()].some((o) => o.summary === 'Mio evento'));
  assert.ok([...g.events.values()].some((o) => o.subject === 'Mio evento'));
  cal.disconnect(u.id, 'outlook');
  assert.ok(!rows(u.id).some((e) => e.title === 'Riunione di lavoro'));
  assert.ok(rows(u.id).some((e) => e.title === 'Mio evento'));
  assert.strictEqual(statusOf(u.id, 'outlook').connected, false);
  assert.strictEqual(statusOf(u.id, 'google').connected, true);
});

test('CalDAV: oggetti di altri programmi letti senza errori', () => {
  const { parseObject } = caldavP._internal;
  const items = parseObject('/x.ics', ics('BEGIN:VTIMEZONE', 'TZID:W. Europe Standard Time', 'BEGIN:STANDARD', 'DTSTART:16010101T030000', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'END:STANDARD', 'END:VTIMEZONE',
    'BEGIN:VEVENT', 'UID:x', 'DTSTAMP:20261201T000000Z', 'DTSTART;TZID=W. Europe Standard Time:20261210T100000', 'DTEND;TZID=W. Europe Standard Time:20261210T110000', 'SUMMARY:Da Outlook desktop', 'END:VEVENT'), '"1"');
  assert.deepStrictEqual([items[0].fields.start_time, items[0].fields.end_time], ['10:00', '11:00']);
  const allDay = parseObject('/y.ics', ics('BEGIN:VEVENT', 'UID:y', 'DTSTAMP:20261201T000000Z', 'DTSTART;VALUE=DATE:20261224', 'DTEND;VALUE=DATE:20261227', 'SUMMARY:Chiusura', 'END:VEVENT'), '"1"');
  assert.deepStrictEqual([allDay[0].fields.start_date, allDay[0].fields.end_date, allDay[0].fields.start_time], ['2026-12-24', '2026-12-26', null]);
});

// ── Eventi nati in un calendario esterno e tornati da una copia ──
// Il loro id dice da dove vengono (eventIdFor): senza abbinamento non si creano
// di nuovo nel calendario di chi lo collega, perché lì ci sono già.
const day3 = M.addDays(M.today(), 3);
const SERVICES = [
  ['outlook', fakeGraph, 'POST /me/events', (g) => g.add({ id: 'NATO', subject: 'Nato fuori', start: { dateTime: `${day3}T14:00:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day3}T15:00:00`, timeZone: 'Europe/Rome' } })],
  ['google', fakeGoogle, 'POST /calendars/primary/events', (g) => g.add({ id: 'NATO', summary: 'Nato fuori', start: { dateTime: `${day3}T14:00:00+01:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day3}T15:00:00+01:00` } })],
];
// Un evento nato fuori e arrivato in Raptor; copy è la riga come sta nella copia.
async function bornOutside(name, [provider, make, post, born]) {
  const g = make(), uid = db.createUser({ username: `${name}-${provider}`, password: 'password123' }).id;
  cal._setFetch(g.fetch);
  born(g);
  await connectOAuth(uid, provider);
  await cal.syncUser(uid);
  const [copy, ...more] = rows(uid);
  assert.deepStrictEqual([copy?.title, more.length, g.events.size], ['Nato fuori', 0, 1], 'preparazione');
  assert.match(copy.id, M.EXTERNAL_ID);
  g.log.length = 0;
  // Collega il calendario e fa due giri: fuori resta un evento solo.
  const once = async (who) => {
    await connectOAuth(who, provider);
    await cal.syncUser(who);
    await cal.syncUser(who);
    assert.strictEqual(statusOf(who, provider).error, null);
    assert.deepStrictEqual([g.log.filter((l) => l === post), g.events.size], [[], 1], 'nel calendario resta un evento solo');
  };
  return { g, uid, copy, once };
}
const restored = (uid, copy, id = copy.id) => { db.applyChanges(uid, { events: [{ ...copy, id, deleted: 0, updated_at: Date.now() + 10 }] }); assert.strictEqual(row(id)?.user_id, uid, 'preparazione: ripristinato'); };

for (const service of SERVICES) {
  const [provider] = service;
  test(`${provider}: scollega, ripristina, ricollega: un solo evento, di qua e di là`, async () => {
    const { g, uid, copy, once } = await bornOutside('ricollega', service);
    cal.disconnect(uid, provider);
    assert.strictEqual(rows(uid).length, 0, 'preparazione: scollegando la copia sparisce');
    restored(uid, copy);
    await once(uid);
    assert.deepStrictEqual(rows(uid).map((e) => e.id), [copy.id]);
    // È di nuovo abbinato: una modifica fatta qui arriva sullo stesso evento.
    edit(uid, copy.id, { title: 'Cambiato in Raptor' });
    await cal.syncUser(uid);
    assert.deepStrictEqual([...g.events.values()].map((o) => o.subject ?? o.summary), ['Cambiato in Raptor']);
  });

  test(`${provider}: cambio di server, poi si collega lo stesso calendario: un solo evento di là`, async () => {
    const { uid, copy, once } = await bornOutside('server-prima', service), later = db.createUser({ username: `server-dopo-${provider}`, password: 'password123' }).id;
    // Sul server nuovo non c'è niente di quello di prima, nemmeno l'abbinamento.
    cal.disconnect(uid, provider);
    db.raw.prepare('DELETE FROM events WHERE user_id = ?').run(uid);
    restored(later, copy);
    await once(later);
  });

  test(`${provider}: copia di un'altra persona collegata con il mio account, poi lo stesso calendario: un solo evento di là`, async () => {
    const { uid, copy, once } = await bornOutside('copia-di', service), bea = db.createUser({ username: `copia-a-${provider}`, password: 'password123' }).id, before = row(copy.id);
    const { ids } = require('../user-backup')(db).check(bea, { link: 1, user: null, people: [], projects: [], tasks: [], events: [[copy.id, null]], alarms: [], comments: [], attachments: [] });
    assert.match(ids[copy.id], M.EXTERNAL_ID);
    restored(bea, copy, ids[copy.id]);
    await once(bea);
    assert.deepStrictEqual(row(copy.id), before, 'quello dell\'altra persona resta com\'era');
    assert.strictEqual(rows(uid).length, 1);
  });
}

test('evento di un\'altra persona nato in Google, in un progetto condiviso: arriva nel mio calendario', async () => {
  const { g: google, uid: anna, copy } = await bornOutside('condiviso', SERVICES[1]), graph = fakeGraph();
  cal._setFetch((url, o) => (/microsoft/.test(url) ? graph : google).fetch(url, o));
  const bea = db.createUser({ username: 'condiviso-con', password: 'password123' }).id, project_id = M.uuid();
  db.applyChanges(anna, { projects: [{ id: project_id, name: 'Comune', updated_at: Date.now() }] });
  edit(anna, copy.id, { project_id });
  db.shareProject(anna, project_id, bea, 'write');
  db.setNotifyPrefs(bea, { calShared: true });
  await connectOAuth(bea, 'outlook');
  await cal.syncUser(bea);
  await cal.syncUser(bea);
  assert.deepStrictEqual([...graph.events.values()].map((o) => o.subject), ['Nato fuori']);
  assert.strictEqual(google.events.size, 1);
});

// ── Doppioni, eliminazioni ed errori (#154, #175–#179, #200, #201) ──
const nuovo = (username) => db.createUser({ username, password: 'password123' }).id;
const vivi = (g) => [...g.events.values()].filter((o) => o.status !== 'cancelled');
const link = (uid, p) => db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ? AND provider = ?').get(uid, p);
const stato = (uid, p) => JSON.parse(link(uid, p).state);
const inAttesa = (uid, p, patch) => db.raw.prepare('UPDATE cal_links SET state = ? WHERE user_id = ? AND provider = ?').run(JSON.stringify({ ...stato(uid, p), ...patch }), uid, p);
const servizi = {
  google: { finto: fakeGoogle, titolo: 'summary', collega: (u) => connectOAuth(u, 'google'), copie: vivi },
  outlook: { finto: fakeGraph, titolo: 'subject', collega: (u) => connectOAuth(u, 'outlook'), copie: vivi },
  caldav: { finto: fakeDav, collega: (u) => cal.connectWithPassword(u, 'caldav', { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' }), copie: (d) => [...d.objs.values()] },
};
for (const [p, s] of Object.entries(servizi)) {
  test(`${p}: scollegare e ricollegare non fa doppioni, e le modifiche fatte intanto arrivano`, async () => {
    const f = s.finto(); cal._setFetch(f.fetch);
    const u = nuovo('scollegato-' + p);
    const [a, b, c] = [ev({ title: 'Uguale' }), ev({ title: 'Cambiato' }), ev({ title: 'Eliminato' })];
    const serie = ev({ title: 'Serie', repeat: 'weekly', skip: M.addDays(M.today(), 9) });
    db.applyChanges(u, { events: [a, b, c, serie] });
    await s.collega(u); await cal.syncUser(u);
    assert.strictEqual(statusOf(u, p).error, null);
    assert.strictEqual(s.copie(f).length, 4);
    cal.disconnect(u, p);
    edit(u, b.id, { title: 'Cambiato dopo' }); edit(u, c.id, { deleted: 1 });
    db.raw.prepare('UPDATE events SET updated_at = ? WHERE id = ?').run(Date.now() + 1000, b.id);
    const prima = row(a.id).rev;
    await s.collega(u); await cal.syncUser(u); await cal.syncUser(u);
    assert.strictEqual(statusOf(u, p).error, null);
    assert.strictEqual(s.copie(f).length, 4, 'nessuna copia nuova fuori');
    const miei = rows(u).map((e) => e.title).sort();
    if (p === 'outlook') assert.deepStrictEqual(miei.filter((t) => t !== 'Eliminato'), ['Cambiato dopo', 'Serie', 'Uguale']);
    else assert.deepStrictEqual(miei, ['Cambiato dopo', 'Serie', 'Uguale']);
    assert.ok(JSON.stringify(s.copie(f)).includes('Cambiato dopo'));
    assert.strictEqual(row(a.id).rev, prima, 'quello uguale non si riscrive');
  });
  test(`${p}: creazione riuscita ma risposta persa, un solo evento`, async () => {
    const f = s.finto(); const u = nuovo('persa-' + p);
    cal._setFetch(f.fetch); await s.collega(u); await cal.syncUser(u);
    let perse = 0;
    for (const guasto of [() => { throw new Error('timeout'); }, () => ({ ok: false, status: 503, headers: { get: () => null }, text: async () => '' })]) {
      let rotto = true;
      cal._setFetch(async (url, o) => {
        const r = await f.fetch(url, o);
        const crea = o?.method === 'POST' && /\/events$/.test(new URL(url).pathname) || o?.method === 'PUT';
        if (crea && rotto) { rotto = false; perse++; return guasto(); }
        return r;
      });
      db.applyChanges(u, { events: [ev({ title: 'Una volta sola ' + perse })] });
      await cal.syncUser(u);
      assert.ok(statusOf(u, p).error);
      await cal.syncUser(u);
      assert.strictEqual(statusOf(u, p).error, null);
    }
    assert.strictEqual(perse, 2);
    assert.deepStrictEqual([s.copie(f).length, rows(u).length], [2, 2]);
  });
}

test('ricerca della copia rifiutata dal servizio: si crea lo stesso', async () => {
  const g = fakeGraph(); const u = nuovo('ricerca-no');
  cal._setFetch((url, o) => (new URL(url).searchParams.has('$filter') ? res(400, { error: { message: 'filtro' } }) : g.fetch(url, o)));
  db.applyChanges(u, { events: [ev({ title: 'Va fuori' })] });
  await connectOAuth(u, 'outlook'); await cal.syncUser(u);
  assert.deepStrictEqual([vivi(g).length, statusOf(u, 'outlook').error], [1, null]);
});

test('copie create prima del segno: lo ricevono al primo giro, poi reggono un ricollegamento', async () => {
  const g = fakeGoogle(); cal._setFetch(g.fetch);
  const u = nuovo('senza-segno');
  db.applyChanges(u, { events: [ev({ title: 'Vecchio 1' }), ev({ title: 'Vecchio 2' })] });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  for (const o of g.events.values()) delete o.extendedProperties;
  inAttesa(u, 'google', { marked: undefined, calendar: undefined });
  const rev = db.currentRev();
  await cal.syncUser(u);
  assert.ok(vivi(g).every((o) => o.extendedProperties?.private?.raptor));
  assert.strictEqual(db.currentRev(), rev, 'in Raptor non cambia niente');
  g.log.length = 0; await cal.syncUser(u);
  assert.deepStrictEqual(g.log.filter((l) => !l.startsWith('GET')), [], 'una volta sola');
  cal.disconnect(u, 'google'); await connectOAuth(u, 'google'); await cal.syncUser(u);
  assert.deepStrictEqual([vivi(g).length, rows(u).length], [2, 2]);
});

test('Google: cambiare calendario nel .env non elimina niente, nemmeno ricollegando o da una versione di prima', async () => {
  for (const come of ['aperto', 'ricollegato', 'versione di prima']) {
    const vecchio = fakeGoogle(), altro = fakeGoogle();
    cal._setFetch((url, o) => (/\/nuovo(\/|$)/.test(new URL(url).pathname) ? altro.fetch(url.replace('/nuovo', '/primary'), o) : vecchio.fetch(url, o)));
    const u = nuovo('env-' + come.replace(/ /g, '-'));
    db.applyChanges(u, { events: [ev({ title: 'Mio' })] });
    vecchio.add({ id: 'V1', summary: 'Del vecchio', start: { date: M.addDays(M.today(), 3) }, end: { date: M.addDays(M.today(), 4) } });
    altro.add({ id: 'N1', summary: 'Del nuovo', start: { date: M.addDays(M.today(), 3) }, end: { date: M.addDays(M.today(), 4) } });
    await connectOAuth(u, 'google'); await cal.syncUser(u);
    if (come === 'versione di prima') inAttesa(u, 'google', { marked: undefined, calendar: undefined });
    process.env.GOOGLE_CALENDAR_ID = 'nuovo';
    try {
      if (come === 'ricollegato') await connectOAuth(u, 'google');
      await cal.syncUser(u); await cal.syncUser(u);
      assert.strictEqual(statusOf(u, 'google').error, null, come);
      assert.deepStrictEqual(rows(u).map((e) => e.title).sort(), ['Del nuovo', 'Mio'], come);
      assert.deepStrictEqual([vivi(vecchio).length, vivi(altro).length], [2, 2], come);
    } finally { delete process.env.GOOGLE_CALENDAR_ID; }
  }
});

test('CalDAV: un elenco incompleto non elimina un evento nato in Raptor; cancellato davvero, sì', async () => {
  const d = fakeDav(); const u = nuovo('parziale');
  const mio = ev({ title: 'Ordine' });
  db.applyChanges(u, { events: [mio] });
  let nascondi = false;
  cal._setFetch(async (url, o) => {
    const r = await d.fetch(url, o);
    if (!nascondi || o.method !== 'PROPFIND' || o.headers.Depth !== '1') return r;
    const t = (await r.text()).replace(/<d:response>(?:(?!<\/d:response>)[\s\S])*\.ics[\s\S]*?<\/d:response>/g, '');
    return { ...r, text: async () => t };
  });
  await servizi.caldav.collega(u); await cal.syncUser(u);
  nascondi = true; d.ctag++;
  await cal.syncUser(u);
  assert.deepStrictEqual([statusOf(u, 'caldav').error, row(mio.id).deleted], [null, 0]);
  nascondi = false; d.ctag++; await cal.syncUser(u);
  d.objs.clear(); d.ctag++; await cal.syncUser(u);
  assert.strictEqual(row(mio.id).deleted, 1);
});

test('credenziali rifiutate: nessuna chiamata finché non si ricollega; altri errori, sempre più di rado', async () => {
  const d = fakeDav(); const u = nuovo('rifiutato');
  cal._setFetch(d.fetch); await servizi.caldav.collega(u); await cal.syncUser(u);
  let chiamate = 0;
  cal._setFetch(async () => { chiamate++; return res(401, ''); });
  await cal.syncUser(u);
  assert.strictEqual(chiamate, 1);
  assert.match(statusOf(u, 'caldav').error, /Ricollega/);
  await cal.syncUser(u); await cal.syncUser(u, 'caldav');
  assert.strictEqual(chiamate, 1);
  cal._setFetch(d.fetch); await servizi.caldav.collega(u); await cal.syncUser(u);
  assert.strictEqual(statusOf(u, 'caldav').error, null);
  cal._setFetch(async () => { chiamate++; return res(500, ''); });
  await cal.syncUser(u); const n = chiamate;
  await cal.syncUser(u, null, { auto: true });
  assert.strictEqual(chiamate, n, 'il giro automatico aspetta');
  await cal.syncUser(u, 'caldav');
  assert.ok(chiamate > n, 'chi preme «Sincronizza» prova subito');
});

test('oltre 500 eventi con lo stesso rev arrivano tutti, anche se il giro si interrompe a metà', async () => {
  const g = fakeGoogle(); const u = nuovo('tanti');
  db.applyChanges(u, { events: Array.from({ length: 620 }, (_, i) => ev({ title: 'E' + i })) });
  db.raw.prepare('UPDATE events SET rev = ? WHERE user_id = ?').run(db.currentRev(), u);
  let n = 0;
  cal._setFetch((url, o) => { if (o?.method === 'POST' && ++n === 300) throw new Error('rete'); return g.fetch(url, o); });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  assert.ok(statusOf(u, 'google').error);
  await cal.syncUser(u);
  assert.deepStrictEqual([statusOf(u, 'google').error, vivi(g).length, rows(u).length], [null, 620, 620]);
});

test('progetto archiviato o nel cestino: via le copie nate in Raptor, tornano al ripristino', async () => {
  const g = fakeGoogle(); cal._setFetch(g.fetch);
  const u = nuovo('archivio');
  g.add({ id: 'EST', summary: 'Nato in Google', start: { date: M.addDays(M.today(), 3) }, end: { date: M.addDays(M.today(), 4) } });
  const pr = { id: 'arch-proj-1', name: 'Cantiere', updated_at: Date.now() };
  db.applyChanges(u, { projects: [pr] });
  db.applyChanges(u, { events: [ev({ title: 'Del cantiere', project_id: pr.id })] });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  edit(u, rows(u).find((e) => e.title === 'Nato in Google').id, { project_id: pr.id });
  await cal.syncUser(u);
  let t = pr.updated_at;
  const cambia = async (x) => { db.applyChanges(u, { projects: [{ ...pr, ...x, updated_at: t += 1000 }] }); await cal.syncUser(u); return vivi(g).map((o) => o.summary).sort(); };
  for (const campo of ['archived_at', 'trashed_at']) {
    assert.deepStrictEqual(await cambia({ [campo]: Date.now() }), ['Nato in Google'], campo);
    assert.strictEqual(rows(u).length, 2, 'in Raptor restano');
    assert.deepStrictEqual(await cambia({}), ['Del cantiere', 'Nato in Google'], campo);
  }
  assert.strictEqual(statusOf(u, 'google').error, null);
});

test('evento condiviso cambiato fuori: il calendario torna alla versione di Raptor, senza giri a vuoto', async () => {
  const g = fakeGoogle(); cal._setFetch(g.fetch);
  const capo = nuovo('cond-capo'), u = nuovo('cond-altro');
  const e = ev({ title: 'Riunione', project_id: 'cond-proj-1' });
  db.applyChanges(capo, { projects: [{ id: 'cond-proj-1', name: 'Comune', updated_at: Date.now() }] });
  db.applyChanges(capo, { events: [e] });
  db.shareProject(capo, 'cond-proj-1', u, 'write');
  db.setNotifyPrefs(u, { calShared: true });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  const o = vivi(g)[0];
  Object.assign(o, { summary: 'Cambiata in Google', etag: '"fuori"', updated: new Date(Date.now() + 60000).toISOString(), _t: ++g.tick });
  await cal.syncUser(u);
  assert.deepStrictEqual([o.summary, row(e.id).title, statusOf(u, 'google').error], ['Riunione', 'Riunione', null]);
  g.log.length = 0; await cal.syncUser(u); await cal.syncUser(u);
  assert.deepStrictEqual(g.log.filter((l) => !l.startsWith('GET')), []);
});

// ── Ricollegamenti e giri interrotti ─────────────────────────
const compatta = (d) => d.replace(/-/g, '');
const fuori = (g, o, p) => Object.assign(o, p, { etag: `"x${++g.seq}"`, changeKey: 'x' + g.seq, updated: new Date(Date.now() + 5000).toISOString(), lastModifiedDateTime: new Date(Date.now() + 5000).toISOString(), _t: ++g.tick });
const titoli = (u) => rows(u).map((e) => e.title).sort();
// Una volta della serie `s` spostata al giorno dopo, nel calendario esterno.
function sposta(p, f, s, d) {
  if (p === 'google') {
    const m = vivi(f).find((o) => o.summary === s.title);
    return f.add({ id: `${m.id}_${compatta(d)}`, recurringEventId: m.id, originalStartTime: { date: d }, summary: 'Spostata', start: { date: M.addDays(d, 1) }, end: { date: M.addDays(d, 2) }, extendedProperties: m.extendedProperties });
  }
  const [h, o] = [...f.objs][0];
  return f.put(h, o.ics.replace('END:VCALENDAR', ['BEGIN:VEVENT', `UID:${s.id}@raptor`, 'DTSTAMP:20261201T000000Z', `RECURRENCE-ID;VALUE=DATE:${compatta(d)}`, `DTSTART;VALUE=DATE:${compatta(M.addDays(d, 1))}`, `DTEND;VALUE=DATE:${compatta(M.addDays(d, 2))}`, 'SUMMARY:Spostata', 'END:VEVENT', 'END:VCALENDAR'].join('\r\n')));
}

test('modifica esterna non ancora letta: il segno e il ricollegamento non la coprono', async () => {
  for (const [p, campo] of [['google', 'summary'], ['outlook', 'subject']]) for (const come of ['ricollega', 'versione di prima']) {
    const g = servizi[p].finto(); cal._setFetch(g.fetch);
    const u = nuovo(`coperta-${p}-${come.replace(/ /g, '-')}`), a = ev({ title: 'A' });
    db.applyChanges(u, { events: [a] });
    await servizi[p].collega(u); await cal.syncUser(u);
    if (come === 'versione di prima') inAttesa(u, p, { marked: undefined, calendar: undefined });
    fuori(g, vivi(g)[0], { [campo]: 'A2' });
    if (come === 'ricollega') await servizi[p].collega(u);
    await cal.syncUser(u); await cal.syncUser(u);
    assert.deepStrictEqual([vivi(g)[0][campo], row(a.id).title], ['A2', 'A2'], `${p}, ${come}`);
  }
});

test('Google: copia eliminata mentre il collegamento era fermo, non torna', async () => {
  for (const come of ['ricollega', 'versione di prima']) {
    const g = fakeGoogle(); cal._setFetch(g.fetch);
    const u = nuovo('eliminata-' + come.replace(/ /g, '-')), a = ev({ title: 'A' });
    db.applyChanges(u, { events: [a] });
    await connectOAuth(u, 'google'); await cal.syncUser(u);
    Object.assign(vivi(g)[0], { status: 'cancelled', _t: ++g.tick });
    if (come === 'ricollega') await connectOAuth(u, 'google'); else inAttesa(u, 'google', { marked: undefined, calendar: undefined });
    await cal.syncUser(u);
    assert.deepStrictEqual([vivi(g).length, row(a.id).deleted], [0, 1], come);
  }
});

test('Google: un limite di frequenza dato con 403 non fa creare doppioni', async () => {
  // Qui si aspetta davvero: prima si lasciano finire i giri rimasti in coda dai
  // test precedenti, che scriverebbero nello stesso finto Google.
  cal._setFetch(async () => res(400, '{}'));
  await new Promise((r) => setTimeout(r, 200));
  const g = fakeGoogle(); cal._setFetch(g.fetch); const u = nuovo('limite');
  db.applyChanges(u, { events: Array.from({ length: 8 }, (_, i) => ev({ title: 'E' + i })) });
  await connectOAuth(u, 'google'); await cal.syncUser(u); cal.disconnect(u, 'google');
  let n = 0;
  cal._setFetch((url, o) => (new URL(url).searchParams.get('privateExtendedProperty')?.startsWith(`raptor=${u}:`) && ++n > 4 && n < 9
    ? res(403, { error: { message: 'Rate Limit Exceeded', errors: [{ reason: 'rateLimitExceeded' }] } }, { 'retry-after': '0.01' }) : g.fetch(url, o)));
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  assert.match(statusOf(u, 'google').error, /Rate Limit/);
  await cal.syncUser(u);
  assert.deepStrictEqual([vivi(g).length, rows(u).length, statusOf(u, 'google').error], [8, 8, null]);
});

test('serie con una volta spostata fuori: resta dopo un ricollegamento, e dopo archivio e ripristino', async () => {
  for (const p of ['google', 'caldav']) {
    const f = servizi[p].finto(); cal._setFetch(f.fetch); const u = nuovo('spostata-' + p);
    const pr = { id: 'spostata-' + p, name: 'P', updated_at: Date.now() };
    db.applyChanges(u, { projects: [pr] });
    const s = ev({ title: 'S', repeat: 'weekly', start_time: null, end_time: null, project_id: pr.id }), d = M.addDays(s.start_date, 7);
    db.applyChanges(u, { events: [s] });
    await servizi[p].collega(u); await cal.syncUser(u);
    sposta(p, f, s, d); await cal.syncUser(u);
    const prima = () => { assert.deepStrictEqual(titoli(u), ['S', 'Spostata'], p); assert.strictEqual(row(s.id).skip, d, p); assert.strictEqual(statusOf(u, p).error, null); };
    prima();
    cal.disconnect(u, p); f.lastPatch = null;
    await servizi[p].collega(u); await cal.syncUser(u); prima();
    assert.doesNotMatch(JSON.stringify(f.lastPatch), /EXDATE/, 'la volta spostata non si cancella');
    db.applyChanges(u, { projects: [{ ...pr, archived_at: Date.now(), updated_at: pr.updated_at + 1000 }] });
    await cal.syncUser(u);
    // Eliminando la serie, Google elimina anche le sue volte spostate.
    if (p === 'google') for (const o of f.events.values()) if (o.recurringEventId) Object.assign(o, { status: 'cancelled', _t: ++f.tick });
    await cal.syncUser(u); prima();
    db.applyChanges(u, { projects: [{ ...pr, updated_at: pr.updated_at + 2000 }] });
    await cal.syncUser(u);
    inAttesa(u, p, { fullAt: '2020-01-01' }); await cal.syncUser(u); prima();
    assert.strictEqual(servizi[p].copie(f).length, 2, 'fuori: la serie e la volta spostata');
  }
});

test('un giro con le credenziali vecchie non blocca chi ha appena ricollegato, né scrive dopo lo scollegamento', async () => {
  const d = fakeDav(); const u = nuovo('incrocio');
  cal._setFetch(d.fetch); await servizi.caldav.collega(u); await cal.syncUser(u);
  for (const fine of ['ricollega', 'scollega']) {
    let vai, primo = true; const porta = new Promise((r) => { vai = r; });
    cal._setFetch(async (url, o) => { if (primo) { primo = false; await porta; return fine === 'ricollega' ? res(401, '') : d.fetch(url, o); } return d.fetch(url, o); });
    if (fine === 'scollega') d.put('/cal/marco/lavoro/z.ics', ics('BEGIN:VEVENT', 'UID:z', 'DTSTAMP:20261201T000000Z', `DTSTART;VALUE=DATE:${compatta(M.addDays(M.today(), 2))}`, 'SUMMARY:Esterno', 'END:VEVENT'));
    const giro = cal.syncUser(u);
    await new Promise((r) => setTimeout(r, 10));
    if (fine === 'ricollega') await servizi.caldav.collega(u); else cal.disconnect(u, 'caldav');
    vai(); await giro;
    if (fine === 'ricollega') { await cal.syncUser(u); assert.deepStrictEqual([statusOf(u, 'caldav').error, stato(u, 'caldav').stopped], [null, undefined]); }
    else assert.deepStrictEqual([rows(u).length, db.raw.prepare('SELECT count(*) n FROM cal_map WHERE user_id = ?').get(u).n], [0, 0]);
  }
});

test('evento condiviso cambiato fuori: torna come in Raptor anche se il giro si interrompe', async () => {
  const g = fakeGoogle(); cal._setFetch(g.fetch);
  const capo = nuovo('interr-capo'), u = nuovo('interr-altro'), e = ev({ title: 'Riunione', project_id: 'interr-proj' });
  db.applyChanges(capo, { projects: [{ id: 'interr-proj', name: 'C', updated_at: Date.now() }] }); db.applyChanges(capo, { events: [e] });
  db.shareProject(capo, 'interr-proj', u, 'write'); db.setNotifyPrefs(u, { calShared: true });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  fuori(g, vivi(g)[0], { summary: 'Cambiata' });
  let n = 0;
  cal._setFetch((url, o) => { if (o?.method === 'PATCH' && !n++) throw new Error('rete'); return g.fetch(url, o); });
  await cal.syncUser(u); await cal.syncUser(u);
  assert.deepStrictEqual([n, vivi(g)[0].summary, row(e.id).title], [2, 'Riunione', 'Riunione']);
});

test('Outlook: serie con un giorno saltato e risposta persa, il giorno si cancella anche lì', async () => {
  const g = fakeGraph(); cal._setFetch(g.fetch); const u = nuovo('salto-perso');
  await connectOAuth(u, 'outlook'); await cal.syncUser(u);
  const s = ev({ title: 'S', repeat: 'weekly' }); s.skip = M.addDays(s.start_date, 7);
  db.applyChanges(u, { events: [s] });
  let n = 0;
  cal._setFetch(async (url, o) => { const r = await g.fetch(url, o); if (o?.method === 'POST' && /\/events$/.test(new URL(url).pathname) && !n++) throw new Error('timeout'); return r; });
  await cal.syncUser(u); await cal.syncUser(u); await cal.syncUser(u);
  assert.strictEqual(g.log.filter((l) => l.startsWith('DELETE') && l.endsWith(s.skip)).length, 1);
  assert.deepStrictEqual([row(s.id).skip, vivi(g).length], [s.skip, 1]);
});

test('Outlook: cambiando MS_CALENDAR_ID la copia rimasta nel calendario vecchio non si riabbina', async () => {
  const g = fakeGraph(); const u = nuovo('ms-cal'), a = ev({ title: 'A' });
  // «nuovo» è un secondo calendario della stessa casella.
  cal._setFetch(async (url, o) => {
    const altro = /\/me\/calendars\/nuovo\//.test(url);
    const r = await g.fetch(url.replace('/me/calendars/nuovo/', '/me/'), o);
    if (altro && o?.method === 'POST') g.events.get((await r.json()).id).cal = 'nuovo';
    return r;
  });
  db.applyChanges(u, { events: [a] });
  await connectOAuth(u, 'outlook'); await cal.syncUser(u);
  process.env.MS_CALENDAR_ID = 'nuovo';
  try {
    await cal.syncUser(u);
    assert.deepStrictEqual(vivi(g).map((o) => o.cal || 'principale'), ['principale', 'nuovo']);
    assert.strictEqual(row(a.id).deleted, 0);
  } finally { delete process.env.MS_CALENDAR_ID; }
});

test('Outlook: ricollegare con un altro account, con /me che non risponde, non elimina niente', async () => {
  const A = fakeGraph(), B = fakeGraph(), u = nuovo('altro-account');
  cal._setFetch(A.fetch);
  db.applyChanges(u, { events: [ev({ title: 'X' }), ev({ title: 'Y' })] });
  await connectOAuth(u, 'outlook'); await cal.syncUser(u);
  const prima = link(u, 'outlook').secret;
  let ko = true;
  const f = (url, o) => (new URL(url).pathname === '/v1.0/me' ? (ko ? res(500, '{}') : res(200, { mail: 'altro@example.com' })) : B.fetch(url, o));
  cal._setFetch(f);
  await assert.rejects(connectOAuth(u, 'outlook'));
  assert.strictEqual(link(u, 'outlook').secret, prima, 'resta il collegamento di prima');
  ko = false;
  assert.strictEqual(await connectOAuth(u, 'outlook'), 'altro@example.com');
  await cal.syncUser(u); await cal.syncUser(u);
  assert.deepStrictEqual(titoli(u), ['X', 'Y']);
  assert.strictEqual(vivi(B).length, 2);
});

test('Google: titolo cambiato in Raptor e volta spostata fuori, da scollegato: escono tutti e due', async () => {
  const g = fakeGoogle(), u = nuovo('due-modifiche');
  cal._setFetch(g.fetch);
  const s = ev({ title: 'S', repeat: 'weekly', start_time: null, end_time: null });
  db.applyChanges(u, { events: [s] });
  await connectOAuth(u, 'google'); await cal.syncUser(u); cal.disconnect(u, 'google');
  const giorno = M.addDays(s.start_date, 7);
  sposta('google', g, s, giorno);
  db.applyChanges(u, { events: [{ ...row(s.id), title: 'S nuovo', updated_at: Date.now() + 50 }] });
  await new Promise((r) => setTimeout(r, 80));
  await connectOAuth(u, 'google'); await cal.syncUser(u); await cal.syncUser(u);
  assert.strictEqual(vivi(g).find((o) => o.recurrence?.length).summary, 'S nuovo');
  assert.deepStrictEqual([row(s.id).title, row(s.id).skip], ['S nuovo', giorno]);
});

test('Google: una volta spostata più vecchia di quanto si rilegge non viene mai cancellata', async () => {
  const g = fakeGoogle(), u = nuovo('volta-vecchia');
  // Come Google: con timeMin le volte finite prima non arrivano.
  cal._setFetch(async (url, o) => {
    const r = await g.fetch(url, o), min = new URL(url).searchParams.get('timeMin');
    if (!min) return r;
    const j = await r.json();
    return res(200, { ...j, items: j.items.filter((x) => x.recurrence?.length || x.status === 'cancelled' || (x.end.date || x.end.dateTime) > min.slice(0, 10)) });
  });
  const s = ev({ title: 'S', repeat: 'weekly', start_date: M.addDays(M.today(), -70), start_time: null, end_time: null });
  const giorno = M.addDays(s.start_date, 7);
  db.applyChanges(u, { events: [s] });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  sposta('google', g, s, giorno); await cal.syncUser(u);
  cal.disconnect(u, 'google'); await connectOAuth(u, 'google'); await cal.syncUser(u);
  // Neanche dopo, quando si salta un altro giorno.
  const altro = M.addDays(M.today(), 7 - (70 % 7 || 7) + 7);
  edit(u, s.id, { skip: [row(s.id).skip, altro].filter(Boolean).sort().join(',') });
  await cal.syncUser(u);
  const serie = vivi(g).find((o) => o.recurrence?.length);
  assert.ok(serie.recurrence.some((l) => l.includes(compatta(altro))), 'il giorno nuovo esce');
  assert.ok(!serie.recurrence.some((l) => l.includes(compatta(giorno))), 'quello vecchio no');
});

test('Google: il rinnovo del token dell\'account di prima non vale per quello nuovo', async () => {
  const A = fakeGoogle(), B = fakeGoogle(), u = nuovo('token-in-volo');
  let via, ferma = false; const cancello = new Promise((r) => { via = r; });
  const f = async (url, o) => {
    if (new URL(url).hostname !== 'oauth2.googleapis.com') return (o.headers.Authorization === 'Bearer A' ? A : B).fetch(url, o);
    const b = new URLSearchParams(o.body);
    if (b.get('grant_type') === 'refresh_token') { const w = b.get('refresh_token').slice(1); if (w === 'A' && ferma) await cancello; return res(200, { access_token: w, expires_in: 3600 }); }
    const w = b.get('code');
    return res(200, { access_token: w, refresh_token: 'r' + w, expires_in: 3600, id_token: 'x.' + Buffer.from(JSON.stringify({ email: w + '@x' })).toString('base64url') + '.y' });
  };
  const collega = (code) => cal.finishOAuth(u, { provider: 'google', verifier: 'v', redirectUri: 'https://x/cb' }, code);
  db.applyChanges(u, { events: [ev({ title: 'X' })] });
  cal._setFetch(f); await collega('A'); await cal.syncUser(u);
  cal._setFetch(f); ferma = true; // il token è scaduto
  const giro = cal.syncUser(u);
  await new Promise((r) => setTimeout(r, 10));
  await collega('B'); via(); await giro;
  await cal.syncUser(u); await cal.syncUser(u);
  cal._setFetch(f); await cal.syncUser(u);
  assert.deepStrictEqual([vivi(B).length, rows(u).length], [1, 1]);
});

test('Outlook: una volta spostata su un giorno saltato non si elimina', async () => {
  const g = fakeGraph(), u = nuovo('spostata-li');
  const s = ev({ title: 'S', repeat: 'weekly' }), d = s.skip = M.addDays(s.start_date, 7);
  cal._setFetch(async (url, o) => (/\/instances$/.test(new URL(url).pathname)
    ? res(200, { value: [{ id: 'spostata', type: 'exception', originalStart: `${M.addDays(d, 7)}T09:00:00Z`, start: { dateTime: `${d}T10:00:00`, timeZone: 'Europe/Rome' } }] }) : g.fetch(url, o)));
  db.applyChanges(u, { events: [s] });
  await connectOAuth(u, 'outlook'); await cal.syncUser(u);
  assert.strictEqual(statusOf(u, 'outlook').error, null);
  assert.deepStrictEqual(g.log.filter((l) => l.startsWith('DELETE')), []);
});

test('Google: la serie nata da «questo e i successivi» non prende il posto di quella di Raptor', async () => {
  const g = fakeGoogle(), u = nuovo('divisa'), pr = { id: 'divisa-progetto', name: 'P', updated_at: Date.now() };
  cal._setFetch(g.fetch);
  const s = ev({ title: 'S', repeat: 'weekly', start_time: null, end_time: null, project_id: pr.id });
  db.applyChanges(u, { projects: [pr], events: [s] });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  const m = vivi(g)[0], poi = M.addDays(s.start_date, 70);
  g.add({ ...m, id: m.id + '_R20270401', summary: 'Seconda parte', start: { date: poi }, end: { date: M.addDays(poi, 1) } });
  await cal.syncUser(u);
  db.applyChanges(u, { projects: [{ ...pr, archived_at: Date.now(), updated_at: pr.updated_at + 1000 }] }); await cal.syncUser(u);
  assert.deepStrictEqual(vivi(g).map((o) => o.summary), ['Seconda parte']);
  db.applyChanges(u, { projects: [{ ...pr, updated_at: pr.updated_at + 2000 }] }); await cal.syncUser(u); await cal.syncUser(u);
  assert.deepStrictEqual([vivi(g).map((o) => o.summary).sort(), titoli(u)], [['S', 'Seconda parte'], ['S', 'Seconda parte']]);
});

for (const caso of ['titolo-fuori', 'altra-volta-spostata']) test(`Google: la volta spostata da più di 30 giorni resta anche dopo una modifica fuori (${caso})`, async () => {
  const g = fakeGoogle(), u = nuovo('rev-' + caso);
  cal._setFetch(async (url, o) => {
    const r = await g.fetch(url, o), min = new URL(url).searchParams.get('timeMin');
    if (!min) return r;
    const j = await r.json();
    return res(200, { ...j, items: j.items.filter((x) => x.recurrence?.length || x.status === 'cancelled' || (x.end.date || x.end.dateTime) > min.slice(0, 10)) });
  });
  const s = ev({ title: 'S', repeat: 'weekly', start_date: M.addDays(M.today(), -70), start_time: null, end_time: null });
  const giorno = M.addDays(s.start_date, 7);
  db.applyChanges(u, { events: [s] });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  sposta('google', g, s, giorno); await cal.syncUser(u);
  cal.disconnect(u, 'google'); await connectOAuth(u, 'google'); await cal.syncUser(u);
  const serie = () => vivi(g).find((o) => o.recurrence?.length);
  if (caso === 'titolo-fuori') { const o = serie(); g.add({ ...o, summary: 'Nuovo', etag: 'zz', updated: new Date(Date.now() + 1000).toISOString() }); }
  else sposta('google', g, s, M.addDays(s.start_date, 77));
  await new Promise((r) => setTimeout(r, 20));
  await cal.syncUser(u);
  edit(u, s.id, { skip: [row(s.id).skip, M.addDays(s.start_date, 84)].filter(Boolean).sort().join(','), updated_at: Date.now() + 5000 });
  await cal.syncUser(u);
  assert.ok(!serie().recurrence.some((l) => l.includes(compatta(giorno))), 'EXDATE sulla volta vecchia');
});

test('una modifica fatta in Raptor durante la lettura parte, anche se fuori è cambiato un giorno della serie', async () => {
  const g = fakeGoogle(), u = nuovo('rev-lettura');
  cal._setFetch(g.fetch);
  const s = ev({ title: 'S', repeat: 'weekly', start_time: null, end_time: null });
  db.applyChanges(u, { events: [s] });
  await connectOAuth(u, 'google'); await cal.syncUser(u);
  sposta('google', g, s, M.addDays(s.start_date, 7));
  let fatto = false;
  cal._setFetch(async (url, o) => {
    const r = await g.fetch(url, o);
    if (!fatto && /\/events\?/.test(url) && /syncToken|timeMin/.test(url)) { fatto = true; edit(u, s.id, { title: 'S nuovo', updated_at: Date.now() + 50 }); }
    return r;
  });
  await cal.syncUser(u); await cal.syncUser(u); await cal.syncUser(u);
  assert.ok(fatto);
  assert.strictEqual(vivi(g).find((o) => o.recurrence?.length).summary, row(s.id).title);
});

test('CalDAV: una fine aggiunta in Raptor a una serie nata fuori non la riduce a un evento solo, né si perde', async () => {
  const u = db.createUser({ username: 'serie-ricca', password: 'password-lunga' }), d = fakeDav();
  cal._setFetch(d.fetch);
  const day = M.addDays(M.today(), 4), c = day.replace(/-/g, ''), href = '/cal/marco/lavoro/ricca.ics', dow = M.DAYS[M.isoDow(M.parseYmd(day)) - 1];
  d.put(href, `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:x\r\nBEGIN:VEVENT\r\nUID:ricca\r\nDTSTAMP:20261201T000000Z\r\nDTSTART;VALUE=DATE:${c}\r\nDTEND;VALUE=DATE:${M.addDays(day, 1).replace(/-/g, '')}\r\nSUMMARY:Riunione\r\nRRULE:FREQ=WEEKLY;BYDAY=${dow}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`);
  await cal.connectWithPassword(u.id, 'caldav', { url: 'https://dav.example.org/', username: 'marco', password: 'app-pass' });
  await cal.syncUser(u.id, 'caldav');
  const mio = () => db.changesSince(u.id, 0).events.find((e) => !e.deleted && /^Riunione/.test(e.title));
  const cambia = (f) => db.applyChanges(u.id, { events: [{ ...mio(), ...f, updated_at: Date.now() + 5 }], rules: true });
  const regola = `FREQ=WEEKLY;BYDAY=${dow};UNTIL=${M.addDays(day, 60).replace(/-/g, '')}`, salta = M.addDays(day, 7);
  cambia({ repeat: regola });
  await cal.syncUser(u.id, 'caldav');
  assert.match(d.objs.get(href).ics, new RegExp(`RRULE:FREQ=WEEKLY;BYDAY=${dow}`));
  cambia({ skip: salta });
  await cal.syncUser(u.id, 'caldav');
  assert.match(d.objs.get(href).ics, new RegExp(`EXDATE;VALUE=DATE:${salta.replace(/-/g, '')}`));
  d.put(href, d.objs.get(href).ics.replace('Riunione', 'Riunione nuova').replace(/DTSTAMP:\w+/, 'DTSTAMP:20991201T000000Z'));
  await cal.syncUser(u.id, 'caldav');
  assert.deepEqual([mio().title, mio().repeat, mio().skip], ['Riunione nuova', regola, salta]);
  cambia({ repeat: 'none' });
  await cal.syncUser(u.id, 'caldav');
  assert.doesNotMatch(d.objs.get(href).ics.replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE/g, ''), /RRULE|EXDATE/);
});

// ── Ripetizioni estese (#140) ────────────────────────────────
// Inizio, regola di Raptor, RRULE per Google e CalDAV, modello di Outlook.
const FORME = [
  ['2026-12-17', 'FREQ=WEEKLY;BYDAY=MO,TH', null, { type: 'weekly', interval: 1, daysOfWeek: ['monday', 'thursday'], firstDayOfWeek: 'monday' }],
  ['2026-12-17', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', null, { type: 'weekly', interval: 2, daysOfWeek: ['monday', 'thursday'], firstDayOfWeek: 'monday' }],
  ['2026-12-18', 'FREQ=WEEKLY;INTERVAL=2', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', { type: 'weekly', interval: 2, daysOfWeek: ['friday'], firstDayOfWeek: 'monday' }],
  ['2026-12-19', 'FREQ=DAILY;BYDAY=SA,SU', 'FREQ=WEEKLY;BYDAY=SA,SU', { type: 'weekly', interval: 1, daysOfWeek: ['saturday', 'sunday'], firstDayOfWeek: 'monday' }],
  ['2027-01-15', 'FREQ=MONTHLY;BYMONTHDAY=15', null, { type: 'absoluteMonthly', interval: 1, dayOfMonth: 15 }],
  ['2026-12-31', 'FREQ=MONTHLY;BYMONTHDAY=-1', null, { type: 'absoluteMonthly', interval: 1, dayOfMonth: 31 }],
  ['2026-12-31', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', null, { type: 'absoluteMonthly', interval: 1, dayOfMonth: 31 }],
  ['2026-12-30', 'FREQ=MONTHLY;INTERVAL=2', 'FREQ=MONTHLY;INTERVAL=2;BYMONTHDAY=28,29,30;BYSETPOS=-1', { type: 'absoluteMonthly', interval: 2, dayOfMonth: 30 }],
  ['2027-01-04', 'FREQ=MONTHLY;BYDAY=1MO', null, { type: 'relativeMonthly', interval: 1, daysOfWeek: ['monday'], index: 'first' }],
  ['2026-12-25', 'FREQ=MONTHLY;INTERVAL=3;BYDAY=-1FR', null, { type: 'relativeMonthly', interval: 3, daysOfWeek: ['friday'], index: 'last' }],
  ['2027-01-15', 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=15', null, { type: 'absoluteYearly', interval: 1, dayOfMonth: 15, month: 1 }],
  ['2027-02-28', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', null, { type: 'absoluteYearly', interval: 1, dayOfMonth: 29, month: 2 }],
  ['2027-03-26', 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1FR', null, { type: 'relativeYearly', interval: 1, daysOfWeek: ['friday'], index: 'last', month: 3 }],
];
test('ripetizioni estese: ogni forma va e torna uguale, per ogni servizio', () => {
  const { recurrenceOf, repeatFrom } = outlookP._internal;
  for (const [start_date, repeat, rrule, pattern] of FORME) {
    for (const fine of ['', ';UNTIL=20280630']) {
      const e = { start_date, repeat: repeat + fine }, f = { start_date, start_time: null };
      assert.strictEqual(common.rruleOf(e), (rrule || repeat) + fine);
      const rec = recurrenceOf(e);
      assert.deepStrictEqual(rec.pattern, pattern, repeat);
      assert.deepStrictEqual(rec.range, { ...(fine ? { type: 'endDate', endDate: '2028-06-30' } : { type: 'noEnd' }), startDate: start_date, recurrenceTimeZone: 'Europe/Rome' });
      for (const back of [common.repeatFromRRule(common.rruleOf(e), f), repeatFrom(rec, start_date)]) {
        assert.ok(common.sameSeries(back, e.repeat, start_date), `${repeat} → ${back}`);
        // Le stesse date, calcolate da Raptor.
        assert.deepStrictEqual(M.eventStarts({ start_date, repeat: back }, start_date, '2029-12-31', 30), M.eventStarts(e, start_date, '2029-12-31', 30));
      }
    }
  }
});

test('ripetizioni estese: la fine è compresa, all\'ora giusta anche con l\'ora legale', () => {
  const con = (start_time, until) => ({ start_date: '2027-01-04', start_time, repeat: `FREQ=WEEKLY;BYDAY=MO;UNTIL=${until}` });
  assert.match(common.rruleOf(con('23:30', '20270329')), /UNTIL=20270329T215959Z$/); // ora legale: +2
  assert.match(common.rruleOf(con('00:15', '20270125')), /UNTIL=20270125T225959Z$/); // ora solare: +1
  const leggi = (until, start_time) => common.repeatFromRRule(`FREQ=WEEKLY;BYDAY=MO;UNTIL=${until}`, { start_date: '2027-01-04', start_time });
  assert.match(leggi('20270329T215959Z', '23:30'), /UNTIL=20270329$/);
  assert.match(leggi('20270329T070000Z', '09:00'), /UNTIL=20270329$/, 'proprio all\'ora dell\'ultima volta');
  assert.match(leggi('20270329T065900Z', '09:00'), /UNTIL=20270328$/, 'un minuto prima: quella volta non c\'è');
  // Un tipo diverso da quello dell'inizio non è nella norma: decide il servizio.
  assert.strictEqual(leggi('20270329', '09:00'), null);
  assert.strictEqual(leggi('20270329T215959Z', null), null);
});

test('ripetizioni estese: quello che Raptor non sa ripetere non si semplifica', () => {
  const leggi = (r, start_date, known) => common.repeatFromRRule(r, { start_date, start_time: null }, known);
  for (const [r, d] of [['FREQ=WEEKLY;COUNT=5', '2026-07-10'], ['FREQ=MONTHLY;BYMONTHDAY=31', '2026-12-31'], ['FREQ=MONTHLY', '2026-12-31'], ['FREQ=YEARLY', '2028-02-29'],
    ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29', '2028-02-29'], ['FREQ=MONTHLY;BYDAY=MO,TU;BYSETPOS=1', '2026-12-01'], ['FREQ=MONTHLY;BYDAY=TU', '2026-12-01'], ['FREQ=DAILY;BYHOUR=9,15', '2026-12-01'],
    ['FREQ=MONTHLY;BYMONTHDAY=1,15', '2026-12-01'], ['FREQ=WEEKLY;BYDAY=MO', '2026-12-01'], ['FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=SU,MO', '2026-12-06']]) assert.strictEqual(leggi(r, d), null, r);
  assert.strictEqual(leggi('FREQ=WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO,TU', '2026-12-01'), 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TU');
  assert.strictEqual(leggi('FREQ=MONTHLY;BYDAY=TU;BYSETPOS=-1', '2026-12-29'), 'FREQ=MONTHLY;BYDAY=-1TU');
  // Una serie già abbinata, scritta «31» da una versione di prima, resta quella.
  const vecchia = M.upgradeRepeat('monthly', '2026-12-31');
  assert.strictEqual(leggi('FREQ=MONTHLY;BYMONTHDAY=31', '2026-12-31', [vecchia]), vecchia);
  const { repeatFrom } = outlookP._internal;
  const p = (pattern, range = { type: 'noEnd' }) => repeatFrom({ pattern: { interval: 1, ...pattern }, range }, '2026-12-01');
  assert.strictEqual(p({ type: 'daily' }, { type: 'numbered', numberOfOccurrences: 5 }), null);
  assert.strictEqual(p({ type: 'relativeMonthly', daysOfWeek: ['monday', 'tuesday'], index: 'first' }), null);
  assert.strictEqual(p({ type: 'weekly', interval: 2, daysOfWeek: ['sunday', 'tuesday'], firstDayOfWeek: 'sunday' }), null);
  // Un passo dei feriali e un inizio fuori regola non si scrivono.
  assert.strictEqual(common.ruleFor({ start_date: '2026-12-16', repeat: M.WEEKDAYS, repeat_step: 3 }), null);
  assert.strictEqual(common.ruleFor({ start_date: '2026-12-16', repeat: 'FREQ=WEEKLY;BYDAY=MO,TH' }), null);
});

// Com'è la serie nel servizio, e come si cambia da là.
const giovedi = M.firstDue(M.addDays(M.today(), 3), 'FREQ=WEEKLY;BYDAY=TH');
const FINE = M.addDays(giovedi, 70);
const LUNGIO = 'FREQ=WEEKLY;BYDAY=MO,TH', CONFINE = `${LUNGIO};UNTIL=${compatta(FINE)}`;
const dopo = () => new Date(Date.now() + 60000);
const estese = {
  google: {
    regola: (f, t) => { const o = vivi(f).find((x) => x.summary === t); return o && (o.recurrence || []).join('\n'); },
    cambia: (f, t, rrule) => fuori(f, vivi(f).find((x) => x.summary === t), { recurrence: [`RRULE:${rrule}`] }),
    nuovo: (f) => f.add({ id: 'NATO', summary: 'Nato', start: { date: giovedi }, end: { date: M.addDays(giovedi, 1) } }),
    scritte: (f) => f.log.filter((l) => !l.startsWith('GET')),
    // Le volte, come le dà Google.
    volte: (f) => async (url, o) => {
      const id = /events\/([^/]+)\/instances/.exec(new URL(url).pathname)?.[1];
      return id ? res(200, { items: [0, 7].map((n) => ({ id: `${id}_${compatta(M.addDays(giovedi, n))}`, status: 'confirmed', recurringEventId: id, summary: 'S', etag: 'v' + n, updated: dopo().toISOString(), start: { date: M.addDays(giovedi, n) }, end: { date: M.addDays(giovedi, n + 1) } })) }) : f.fetch(url, o);
    },
  },
  caldav: {
    regola: (f, t) => { const o = [...f.objs.values()].find((x) => x.ics.includes(`SUMMARY:${t}\r\n`)); return o && o.ics.replace(/BEGIN:VTIMEZONE[\s\S]*?END:VTIMEZONE\r\n/, '').split('\r\n').filter((l) => /^(RRULE|EXDATE)/.test(l)).join('\n'); },
    cambia: (f, t, rrule) => { const [h, o] = [...f.objs].find(([, x]) => x.ics.includes(`SUMMARY:${t}\r\n`)); f.put(h, o.ics.replace(/(BEGIN:VEVENT[\s\S]*?)RRULE:[^\r]*/, `$1RRULE:${rrule}`).replace(/DTSTAMP:\w+/, 'DTSTAMP:20991201T000000Z')); },
    nuovo: (f) => f.put('/cal/marco/lavoro/nato.ics', ics('BEGIN:VEVENT', 'UID:nato', 'DTSTAMP:20261201T000000Z', `DTSTART;VALUE=DATE:${compatta(giovedi)}`, 'SUMMARY:Nato', 'END:VEVENT')),
    scritte: (f) => f.log.filter((l) => /^(PUT|DELETE)/.test(l)),
    volte: (f) => f.fetch,
  },
  outlook: {
    regola: (f, t) => { const o = vivi(f).find((x) => x.subject === t); return o && (o.recurrence ? `${o.recurrence.pattern.daysOfWeek || o.recurrence.pattern.type} ${o.recurrence.range.endDate || ''}`.trim() : ''); },
    cambia: (f, t, rrule) => {
      const o = vivi(f).find((x) => x.subject === t);
      fuori(f, o, { recurrence: /COUNT/.test(rrule) ? { ...o.recurrence, range: { type: 'numbered', numberOfOccurrences: 2, startDate: giovedi } } : outlookP._internal.recurrenceOf({ start_date: giovedi, repeat: rrule }) });
    },
    nuovo: (f) => f.add({ id: 'NATO', subject: 'Nato', isAllDay: true, start: { dateTime: `${giovedi}T00:00:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${M.addDays(giovedi, 1)}T00:00:00`, timeZone: 'Europe/Rome' } }),
    scritte: (f) => f.log.filter((l) => !l.startsWith('GET')),
    volte: (f) => f.fetch,
  },
};
const tuttoIlGiorno = (over) => ev({ title: 'S', start_date: giovedi, start_time: null, end_time: null, ...over });
for (const [p, x] of Object.entries(estese)) {
  const prepara = async (nome, ...events) => {
    const f = servizi[p].finto(), u = nuovo(`${nome}-${p}`);
    cal._setFetch(x.volte(f));
    if (events.length) db.applyChanges(u, { events });
    await servizi[p].collega(u); await cal.syncUser(u);
    assert.strictEqual(statusOf(u, p).error, null);
    return { f, u, giro: async () => { await cal.syncUser(u); assert.strictEqual(statusOf(u, p).error, null); } };
  };

  test(`${p}: una serie «lunedì e giovedì» con una fine va e torna, senza giri a vuoto`, async () => {
    const s = tuttoIlGiorno({ repeat: CONFINE, repeat_text: 'ogni lun e gio' });
    const { f, u, giro } = await prepara('estesa', s);
    assert.match(x.regola(f, 'S'), p === 'outlook' ? new RegExp(`^monday,thursday ${FINE}$`) : new RegExp(`RRULE:${CONFINE}`));
    await giro(); f.log.length = 0; await giro(); await giro();
    assert.deepStrictEqual(x.scritte(f), []);
    assert.deepStrictEqual([row(s.id).repeat, row(s.id).repeat_text, statusOf(u, p).warning], [CONFINE, 'ogni lun e gio', null]);
    // Cambiata là: arriva la regola nuova, e la frase vecchia non vale più.
    x.cambia(f, 'S', 'FREQ=WEEKLY;BYDAY=TU,TH'); await giro();
    assert.deepStrictEqual([rows(u).length, row(s.id).repeat, row(s.id).repeat_text], [1, 'FREQ=WEEKLY;BYDAY=TU,TH', null]);
    // Cambiata qui: parte.
    db.applyChanges(u, { events: [{ ...row(s.id), repeat: 'FREQ=WEEKLY;BYDAY=TH,FR', updated_at: Date.now() + 120000 }] }); await giro();
    assert.match(x.regola(f, 'S'), p === 'outlook' ? /^thursday,friday$/ : /BYDAY=TH,FR/);
  });

  test(`${p}: una ripetizione che non si sa scrivere resta in Raptor con un avviso, e non tocca la serie che c'è`, async () => {
    const mercoledi = M.addDays(giovedi, -1);
    const sola = tuttoIlGiorno({ title: 'Sola', repeat: M.WEEKDAYS, repeat_step: 3 }), s = tuttoIlGiorno({ repeat: LUNGIO });
    const { f, u, giro } = await prepara('avviso', sola, s);
    assert.strictEqual(x.regola(f, 'Sola'), undefined, 'niente evento con una volta sola');
    assert.match(statusOf(u, p).warning, /«Sola»/);
    const prima = x.regola(f, 'S');
    const salta = M.addDays(giovedi, 7);
    edit(u, s.id, { repeat: M.WEEKDAYS, repeat_step: 3, start_date: mercoledi, skip: salta, title: 'S nuovo' }); await giro(); await giro();
    assert.strictEqual(x.regola(f, 'S nuovo'), prima, 'il titolo parte, la ripetizione di là resta');
    assert.deepStrictEqual([row(s.id).start_date, row(s.id).repeat_step, row(s.id).skip], [mercoledi, 3, salta]);
    assert.match(statusOf(u, p).warning, /«S nuovo»/);
    // Torna scrivibile: partono insieme regola e giorni.
    edit(u, sola.id, { deleted: 1 });
    edit(u, s.id, { repeat: LUNGIO, repeat_step: null, start_date: giovedi, skip: null }); await giro();
    edit(u, s.id, { repeat: 'FREQ=WEEKLY;BYDAY=TH,FR' }); await giro();
    assert.match(x.regola(f, 'S nuovo'), p === 'outlook' ? /^thursday,friday$/ : /BYDAY=TH,FR/);
    assert.strictEqual(statusOf(u, p).warning, null);
  });

  // In Outlook la serie resta, con l'avviso: vedi «con COUNT dato fuori».
  if (p !== 'outlook') test(`${p}: una regola data fuori che Raptor non sa ripetere arriva una volta per volta, e là non si riscrive`, async () => {
    const s = tuttoIlGiorno({ repeat: 'FREQ=WEEKLY;BYDAY=TH' });
    const { f, u, giro } = await prepara('conteggio', s);
    await giro();
    x.cambia(f, 'S', 'FREQ=WEEKLY;BYDAY=TH;COUNT=2'); f.log.length = 0;
    await giro(); await giro();
    assert.deepStrictEqual(rows(u).map((e) => [e.start_date, e.repeat]).sort(), [[giovedi, 'none'], [M.addDays(giovedi, 7), 'none']]);
    assert.deepStrictEqual(x.scritte(f), []);
  });

  test(`${p}: un evento nato fuori a cui in Raptor si dà una ripetizione`, async () => {
    const { f, u, giro } = await prepara('nato');
    x.nuovo(f); await giro();
    const [e] = rows(u);
    edit(u, e.id, { repeat: LUNGIO }); await giro(); await giro();
    assert.strictEqual(row(e.id).repeat, LUNGIO);
    if (p === 'outlook') { assert.strictEqual(x.regola(f, 'Nato'), ''); assert.match(statusOf(u, p).warning, /«Nato»/); }
    else { assert.match(x.regola(f, 'Nato'), /BYDAY=MO,TH/); assert.strictEqual(statusOf(u, p).warning, null); }
    // Un cambio di là non toglie la ripetizione di qua.
    if (p === 'caldav') f.put('/cal/marco/lavoro/nato.ics', f.objs.get('/cal/marco/lavoro/nato.ics').ics.replace('SUMMARY:Nato', 'SUMMARY:Altro').replace(/DTSTAMP:\w+/, 'DTSTAMP:20991201T000000Z'));
    else fuori(f, vivi(f)[0], { [servizi[p].titolo]: 'Altro' });
    await giro();
    assert.deepStrictEqual([row(e.id).title, row(e.id).repeat, rows(u).length], ['Altro', LUNGIO, 1]);
  });

  test(`${p}: le copie che una versione di prima aveva mandato una volta sola diventano serie`, async () => {
    const s = tuttoIlGiorno({ repeat: LUNGIO }), { f, u, giro } = await prepara('di-prima', s);
    // Com'era: fuori un evento solo, e l'abbinamento dà la regola per mandata.
    if (p === 'caldav') { const [h, o] = [...f.objs][0]; f.objs.set(h, { ...o, ics: o.ics.replace(/RRULE:FREQ=WEEKLY[^\r]*\r\n/, '') }); }
    else delete Object.assign(vivi(f)[0], { type: 'singleInstance' }).recurrence;
    inAttesa(u, p, { rules: undefined }); assert.strictEqual(x.regola(f, 'S'), '');
    await giro();
    assert.match(x.regola(f, 'S'), p === 'outlook' ? /^monday,thursday$/ : /BYDAY=MO,TH/);
    await giro(); f.log.length = 0; await giro();
    assert.deepStrictEqual([x.scritte(f), row(s.id).repeat], [[], LUNGIO]);
  });
}

test('CalDAV: una serie a ore in un fuso con un\'altra ora legale arriva una volta per volta', () => {
  const { parseObject } = caldavP._internal, c = compatta(giovedi);
  const leggi = (tz, righe = []) => parseObject('/z.ics', ics(...righe, 'BEGIN:VEVENT', 'UID:z', 'DTSTAMP:20261201T000000Z', `DTSTART;TZID=${tz}:${c}T090000`, 'DURATION:PT1H', 'RRULE:FREQ=WEEKLY;BYDAY=TH', 'SUMMARY:Z', 'END:VEVENT'), '"1"');
  assert.deepStrictEqual([leggi('Europe/Berlin').length, leggi('Europe/Berlin')[0].series], [1, true]);
  const fuso = ['BEGIN:VTIMEZONE', 'TZID:America/New_York', 'BEGIN:DAYLIGHT', 'DTSTART:20070311T020000', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
    'BEGIN:STANDARD', 'DTSTART:20071104T020000', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD', 'END:VTIMEZONE'];
  for (const righe of [[], fuso]) {
    const ny = leggi('America/New_York', righe);
    assert.ok(ny.length > 40 && ny.every((i) => !i.series));
    assert.deepStrictEqual([...new Set(ny.map((i) => i.fields.start_time))].sort(), ['14:00', '15:00'], 'nelle settimane in cui l\'ora legale è diversa l\'ora cambia');
  }
});

// ── Dopo la revisione di #140 ────────────────────────────────
const sabato = M.firstDue(M.addDays(M.today(), 3), 'FREQ=WEEKLY;BYDAY=SA');
// Inizio e ora della serie, com'è nel servizio.
const inizio = {
  google: (f, t) => { const o = vivi(f).find((e) => e.summary === t); return o && (o.start.date || o.start.dateTime.slice(0, 16)); },
  outlook: (f, t) => { const o = vivi(f).find((e) => e.subject === t); return o && (o.isAllDay ? o.start.dateTime.slice(0, 10) : o.start.dateTime.slice(0, 16)); },
  caldav: (f, t) => { const o = [...f.objs.values()].find((x) => x.ics.includes(`SUMMARY:${t}\r\n`)); const m = o && /BEGIN:VEVENT[\s\S]*?DTSTART[^:]*:(\d{4})(\d\d)(\d\d)(?:T(\d\d)(\d\d))?/.exec(o.ics); return m && `${m[1]}-${m[2]}-${m[3]}${m[4] ? `T${m[4]}:${m[5]}` : ''}`; },
};
for (const [p, x] of Object.entries(estese)) {
  const prepara = async (nome, ...events) => {
    const f = servizi[p].finto(), u = nuovo(`rev-${nome}-${p}`), pr = `rev-${nome}-${p}`;
    cal._setFetch(x.volte(f));
    db.applyChanges(u, { projects: [{ id: pr, name: 'P', updated_at: Date.now() }], events: events.map((e) => ({ ...e, project_id: pr })) });
    await servizi[p].collega(u); await cal.syncUser(u);
    return { f, u, pr, giro: async (n = 1) => { while (n--) { await cal.syncUser(u); assert.strictEqual(statusOf(u, p).error, null); } } };
  };
  const GIO = 'FREQ=WEEKLY;BYDAY=TH', colorata = () => tuttoIlGiorno({ repeat: GIO, color: '#ff0000', remind: 'alarm', remind_offset: 5 });
  const mia = (id, pr) => { const e = row(id); return [e.deleted, e.color, e.project_id === pr, e.remind]; };

  test(`${p}: una serie di Raptor con COUNT dato fuori, e poi di nuovo una regola leggibile, non si perde`, async () => {
    const s = colorata(), { f, u, pr, giro } = await prepara('ritorno', s);
    x.cambia(f, 'S', `${GIO};COUNT=2`); f.log.length = 0; await giro(2);
    if (p === 'outlook') {
      assert.deepStrictEqual([rows(u).length, row(s.id).repeat, ...mia(s.id, pr)], [1, GIO, 0, '#ff0000', true, 'alarm']);
      assert.match(statusOf(u, p).warning, /Raptor non sa leggere.*«S»/);
      // Titolo e ora cambiati qui: la regola di là non si riscrive.
      edit(u, s.id, { title: 'S2', start_time: '10:00', end_time: '11:00' }); await giro(2);
      const o = vivi(f)[0];
      assert.deepStrictEqual([o.subject, o.recurrence.range.type, row(s.id).start_time], ['S2', 'numbered', '10:00']);
      edit(u, s.id, { title: 'S', start_time: null, end_time: null }); await giro();
    } else assert.strictEqual(row(s.id).deleted, 1);
    x.cambia(f, 'S', `${GIO};UNTIL=${compatta(FINE)}`); await giro(3);
    assert.deepStrictEqual([rows(u).length, row(s.id).repeat, ...mia(s.id, pr)], [1, `${GIO};UNTIL=${compatta(FINE)}`, 0, '#ff0000', true, 'alarm']);
    assert.strictEqual(statusOf(u, p).warning, null);
    f.log.length = 0; await giro(2); assert.deepStrictEqual(x.scritte(f), []);
  });

  test(`${p}: una serie eliminata dall'utente da scollegato non torna quando la regola cambia fuori`, async () => {
    const s = colorata(), { f, u, giro } = await prepara('eliminata', s);
    cal.disconnect(u, p); edit(u, s.id, { deleted: 1 });
    await new Promise((r) => setTimeout(r, 20));
    x.cambia(f, 'S', `${GIO};COUNT=2`);
    await servizi[p].collega(u); await giro(2);
    x.cambia(f, 'S', `${GIO};UNTIL=${compatta(FINE)}`); await giro(3);
    assert.strictEqual(row(s.id).deleted, 1);
  });

  test(`${p}: una serie che comincia fuori dalla sua regola esce dalla prima data valida, e in Raptor l'inizio resta`, async () => {
    const feriali = ev({ title: 'Feriali', start_date: sabato, repeat: M.WEEKDAYS }), lun = M.addDays(sabato, 2);
    // «Lun e gio, ogni 2 settimane» da martedì: la prima volta è giovedì, non il lunedì dopo.
    const alterne = tuttoIlGiorno({ title: 'Alterne', start_date: M.addDays(giovedi, -2), repeat: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH' });
    const buona = ev({ title: 'Buona', start_date: lun, repeat: M.WEEKDAYS });
    const { f, u, giro } = await prepara('inizio', feriali, alterne, buona);
    assert.deepStrictEqual([inizio[p](f, 'Feriali'), inizio[p](f, 'Alterne')], [`${lun}T10:00`, giovedi]);
    assert.match(statusOf(u, p).warning, /^Qui manca il primo giorno[^.]*«Alterne», «Feriali»\.$|^Qui manca il primo giorno[^.]*«Feriali», «Alterne»\.$/);
    f.log.length = 0; await giro(3); assert.deepStrictEqual(x.scritte(f), []);
    // Spostata dal dettaglio dell'evento: giorno e ora arrivano.
    edit(u, buona.id, { start_date: sabato, start_time: '15:00', end_time: '16:00' }); await giro(2);
    assert.deepStrictEqual([inizio[p](f, 'Buona'), row(buona.id).start_date], [`${lun}T15:00`, sabato]);
    // Cambiata fuori (titolo e ora): il sabato di Raptor non si muove.
    if (p === 'caldav') { const [h, o] = [...f.objs].find(([, v]) => v.ics.includes('SUMMARY:Feriali\r\n')); f.put(h, o.ics.replace('SUMMARY:Feriali', 'SUMMARY:Cambiata').replace(/(DTSTART[^:]*:\d{8})T100000/, '$1T103000').replace(/DTSTAMP:\w+/, 'DTSTAMP:20991201T000000Z')); }
    else {
      const o = vivi(f).find((e) => e[servizi[p].titolo] === 'Feriali');
      fuori(f, o, { [servizi[p].titolo]: 'Cambiata', start: { ...o.start, dateTime: `${lun}T10:30:00` } });
      if (p === 'google') o.start.dateTime += M.parseYmd(lun).getTimezoneOffset() === -60 ? '+01:00' : '+02:00';
    }
    if (p === 'google') for (const o of vivi(f)) if (o.end.dateTime?.length === 19) o.end = { ...o.end, dateTime: o.end.dateTime + (M.parseYmd(lun).getTimezoneOffset() === -60 ? '+01:00' : '+02:00') };
    await giro(2);
    const e = row(feriali.id);
    assert.deepStrictEqual([e.title, e.start_date, e.start_time, e.end_date, e.repeat], ['Cambiata', sabato, '10:30', null, M.WEEKDAYS]);
    // Spostata davvero di giorno, fuori: vale quello.
    const mar = M.addDays(lun, 1);
    if (p === 'caldav') { const [h, o] = [...f.objs].find(([, v]) => v.ics.includes('SUMMARY:Cambiata\r\n')); f.put(h, o.ics.replace(new RegExp(`(DT(?:START|END)[^:]*:)${compatta(lun)}`, 'g'), `$1${compatta(mar)}`)); }
    else { const o = vivi(f).find((v) => v[servizi[p].titolo] === 'Cambiata'); fuori(f, o, { start: { ...o.start, dateTime: o.start.dateTime.replace(lun, mar) }, end: { ...o.end, dateTime: o.end.dateTime.replace(lun, mar) } }); }
    await giro(2);
    assert.strictEqual(row(feriali.id).start_date, mar);
  });

  test(`${p}: una regola cambiata fuori prima del rinvio resta quella`, async () => {
    const s = tuttoIlGiorno({ repeat: LUNGIO }), { f, u, giro } = await prepara('rinvio', s);
    inAttesa(u, p, { rules: undefined });
    x.cambia(f, 'S', 'FREQ=WEEKLY;BYDAY=TU,TH'); await giro(2);
    assert.strictEqual(row(s.id).repeat, 'FREQ=WEEKLY;BYDAY=TU,TH');
    assert.match(x.regola(f, 'S'), p === 'outlook' ? /^tuesday,thursday$/ : /BYDAY=TU,TH/);
  });

  test(`${p}: una ripetizione rifiutata lascia un avviso, senza riprovare a ogni giro`, async () => {
    const s = tuttoIlGiorno({ repeat: LUNGIO }), { f, u, giro } = await prepara('rifiuto', s);
    if (p === 'caldav') { const [h, o] = [...f.objs][0]; f.objs.set(h, { ...o, ics: o.ics.replace(/RRULE:FREQ=WEEKLY[^\r]*\r\n/, '') }); }
    else delete Object.assign(vivi(f)[0], { type: 'singleInstance' }).recurrence;
    inAttesa(u, p, { rules: undefined });
    let prove = 0; const vero = x.volte(f);
    cal._setFetch(async (url, o) => { if (/^(PATCH|PUT)$/.test(o?.method) && /recurrence|RRULE:FREQ=WEEKLY/.test(o.body)) { prove++; return res(403, { error: { message: 'no' } }); } return vero(url, o); });
    await giro(4);
    assert.deepStrictEqual([prove, row(s.id).repeat], [1, LUNGIO]);
    assert.match(statusOf(u, p).warning, /ha rifiutato.*«S»/);
    // Il resto continua a partire.
    edit(u, s.id, { title: 'Titolo' }); await giro();
    assert.deepStrictEqual([prove, x.regola(f, 'Titolo')], [1, '']);
    // Cambiata la ripetizione, si riprova.
    cal._setFetch(vero); edit(u, s.id, { repeat: 'FREQ=WEEKLY;BYDAY=TH,FR' }); await giro();
    assert.match(x.regola(f, 'Titolo'), p === 'outlook' ? /^thursday,friday$/ : /BYDAY=TH,FR/);
    assert.strictEqual(statusOf(u, p).warning, null);
  });
}

test('«il 31» nato in Google o CalDAV non si riscrive, né col rinvio né saltando un giorno; una fine aggiunta in Raptor parte', async () => {
  const anno = Number(M.today().slice(0, 4)) + 1, g31 = `${anno}-01-31`, marzo = `${anno}-03-31`, r = 'FREQ=MONTHLY;BYMONTHDAY=31';
  for (const p of ['google', 'caldav']) {
    const x = estese[p], f = servizi[p].finto(), u = nuovo('nato31-' + p), href = '/cal/marco/lavoro/m31.ics', dow = M.DAYS[M.isoDow(M.parseYmd(g31)) - 1];
    cal._setFetch(x.volte(f));
    for (const [id, i] of [['M31', 0], ['SETT', 1]]) {
      if (p === 'google') f.add({ id, summary: id, start: { date: g31 }, end: { date: M.addDays(g31, 1) } });
      else f.put(i ? '/cal/marco/lavoro/sett.ics' : href, ics('BEGIN:VEVENT', 'UID:' + id, 'DTSTAMP:20261201T000000Z', `DTSTART;VALUE=DATE:${compatta(g31)}`, 'SUMMARY:' + id, 'END:VEVENT'));
    }
    await servizi[p].collega(u); await cal.syncUser(u);
    // Com'era con le versioni di prima: serie abbinate; alla settimanale in Raptor si è data una fine, mai mandata.
    const fine = `FREQ=WEEKLY;BYDAY=${dow};UNTIL=${anno}0630`;
    for (const [t, rep, regola] of [['M31', M.upgradeRepeat('monthly', g31), r], ['SETT', fine, `FREQ=WEEKLY;BYDAY=${dow}`]]) {
      const e = rows(u).find((o) => o.title === t), m = db.raw.prepare('SELECT * FROM cal_map WHERE event_id = ?').get(e.id);
      db.raw.prepare('UPDATE events SET repeat = ? WHERE id = ?').run(rep, e.id);
      db.raw.prepare('UPDATE cal_map SET series = 1, snapshot = ? WHERE event_id = ?').run(JSON.stringify({ ...JSON.parse(m.snapshot), repeat: rep, skip: '' }), e.id);
      if (p === 'google') f.events.get(t).recurrence = ['RRULE:' + regola];
      else { const o = [...f.objs.values()].find((v) => v.ics.includes('SUMMARY:' + t)); o.ics = o.ics.replace('SUMMARY:', `RRULE:${regola}\r\nSUMMARY:`); }
    }
    inAttesa(u, p, { rules: undefined }); f.log.length = 0;
    await cal.syncUser(u); await cal.syncUser(u);
    assert.strictEqual(x.regola(f, 'M31'), 'RRULE:' + r, p);
    assert.match(x.regola(f, 'SETT'), new RegExp(`UNTIL=${anno}0630`));
    assert.strictEqual(x.scritte(f).length, 1, 'parte solo la fine');
    const e = rows(u).find((o) => o.title === 'M31');
    edit(u, e.id, { skip: marzo }); await cal.syncUser(u);
    assert.strictEqual(x.regola(f, 'M31'), `RRULE:${r}\nEXDATE;VALUE=DATE:${compatta(marzo)}`, p);
    assert.strictEqual(statusOf(u, p).error, null);
  }
});

test('fusi: chi cambia ora insieme a noi resta una serie, se a quell\'ora là è lo stesso giorno', () => {
  const alle = (h, m = 0) => { const d = M.parseYmd('2027-01-14'); d.setHours(h, m); return d.getTime(); };
  for (const z of ['Europe/London', 'Europe/Lisbon', 'Europe/Athens', 'Europe/Berlin', 'W. Europe Standard Time']) assert.strictEqual(common.otherClock(z, alle(10)), false, z);
  for (const z of ['America/New_York', 'UTC', 'Asia/Tokyo']) assert.strictEqual(common.otherClock(z, alle(10)), true, z);
  assert.deepStrictEqual([common.otherClock('Europe/London', alle(0, 30)), common.otherClock('Europe/London', alle(1)), common.otherClock('Europe/Athens', alle(23, 30))], [true, false, true]);
});

// ── Seconda revisione di #140 ────────────────────────────────
// Cambia una serie nel servizio: titolo, inizio (tutto il giorno) e regola.
function cambiaSerie(p, f, titolo, { t = titolo, da, a, regola }) {
  if (p === 'caldav') {
    const [h, o] = [...f.objs].find(([, v]) => v.ics.includes(`SUMMARY:${titolo}\r\n`));
    let s = o.ics.replace(`SUMMARY:${titolo}`, `SUMMARY:${t}`).replace(/DTSTAMP:\w+/, 'DTSTAMP:20991201T000000Z');
    if (a) s = s.replace(/DTSTART;VALUE=DATE:\d+/, `DTSTART;VALUE=DATE:${compatta(a)}`).replace(/DTEND;VALUE=DATE:\d+/, `DTEND;VALUE=DATE:${compatta(M.addDays(a, 1))}`);
    if (regola) s = s.replace(/(BEGIN:VEVENT[\s\S]*?)RRULE:[^\r]*/, `$1RRULE:${regola}`);
    return f.put(h, s);
  }
  const o = vivi(f).find((v) => v[servizi[p].titolo] === titolo), g = p === 'google';
  return fuori(f, o, { [servizi[p].titolo]: t,
    ...(a ? g ? { start: { date: a }, end: { date: M.addDays(a, 1) } } : { start: { ...o.start, dateTime: `${a}T00:00:00` }, end: { ...o.end, dateTime: `${M.addDays(a, 1)}T00:00:00` } } : {}),
    ...(regola ? { recurrence: g ? [`RRULE:${regola}`] : outlookP._internal.recurrenceOf({ start_date: a, repeat: regola }) } : {}) });
}
const nasceSerie = (p, f, regola, d) => (p === 'google' ? f.add({ id: 'NATO', summary: 'Nato', start: { date: d }, end: { date: M.addDays(d, 1) }, recurrence: [`RRULE:${regola}`] })
  : f.put('/cal/marco/lavoro/nato.ics', ics('BEGIN:VEVENT', 'UID:nato', 'DTSTAMP:20261201T000000Z', `DTSTART;VALUE=DATE:${compatta(d)}`, `DTEND;VALUE=DATE:${compatta(M.addDays(d, 1))}`, `RRULE:${regola}`, 'SUMMARY:Nato', 'END:VEVENT')));
const lunSerie = M.firstDue(M.addDays(M.today(), 3), 'FREQ=WEEKLY;BYDAY=MO'), merSerie = M.addDays(lunSerie, 2);
const GIOV = 'FREQ=WEEKLY;BYDAY=TH', GIOVF = `${GIOV};UNTIL=${compatta(FINE)}`;

for (const [p, x] of Object.entries(estese)) {
  const prepara = async (nome, ...events) => {
    const f = servizi[p].finto(), u = nuovo(`due-${nome}-${p}`);
    cal._setFetch(x.volte(f));
    if (events.length) db.applyChanges(u, { events });
    await servizi[p].collega(u); await cal.syncUser(u);
    return { f, u, giro: async (n = 1) => { while (n--) { await cal.syncUser(u); assert.strictEqual(statusOf(u, p).error, null); } } };
  };
  test(`${p}: una serie spostata tutta fuori, dal lunedì al mercoledì, si sposta anche in Raptor`, async () => {
    const s = tuttoIlGiorno({ start_date: lunSerie, repeat: 'FREQ=WEEKLY;BYDAY=MO' }), { f, u, giro } = await prepara('sposta', s);
    const casi = [[s.id, 'S']];
    if (p !== 'outlook') { nasceSerie(p, f, 'FREQ=WEEKLY;BYDAY=MO', lunSerie); await giro(); casi.push([rows(u).find((e) => e.title === 'Nato').id, 'Nato']); }
    for (const [id, t] of casi) {
      cambiaSerie(p, f, t, { a: merSerie, regola: 'FREQ=WEEKLY;BYDAY=WE' }); await giro(2);
      assert.deepStrictEqual([row(id).start_date, row(id).repeat, statusOf(u, p).warning], [merSerie, 'FREQ=WEEKLY;BYDAY=WE', null], t);
      f.log.length = 0; await giro(); assert.deepStrictEqual(x.scritte(f), []);
    }
  });
  if (p === 'outlook') continue; // là le serie nate fuori, e quelle con COUNT, non cambiano forma

  test(`${p}: a una serie nata fuori si dà in Raptor una regola che non comprende il suo inizio`, async () => {
    const { f, u, giro } = await prepara('regola');
    nasceSerie(p, f, 'FREQ=WEEKLY;BYDAY=SA', sabato); await giro();
    const [e] = rows(u);
    edit(u, e.id, { repeat: M.WEEKDAYS }); await giro(3);
    assert.deepStrictEqual([x.regola(f, 'Nato'), inizio[p](f, 'Nato')], [`RRULE:${M.WEEKDAYS}`, M.addDays(sabato, 2)]);
    assert.deepStrictEqual([row(e.id).repeat, row(e.id).start_date], [M.WEEKDAYS, sabato]);
    assert.match(statusOf(u, p).warning, /^Qui manca il primo giorno.*«Nato»/);
  });

  test(`${p}: una serie che si ripete non si scrive mai senza regola`, async () => {
    // Una regola che non si sa scrivere, arrivata fino al connettore.
    const e = tuttoIlGiorno({ repeat: M.WEEKDAYS, repeat_step: 3 }), { f, u, giro } = await prepara('vuota', tuttoIlGiorno({ repeat: GIOV }));
    await giro();
    const m = db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ?').get(u);
    if (p === 'caldav') assert.deepStrictEqual(Object.keys(caldavP._internal.eventLines(e, { changed: ['repeat', 'skip'], series: true })), []);
    else {
      let corpo = null; const ctx = { mapsOf: () => [], http: async (url, o) => { corpo = JSON.parse(o.body); return { ok: true, status: 200, json: () => ({}) }; } };
      await require('../calsync/google').update(ctx, { ...m, series: 1 }, e, ['title', 'repeat', 'skip'], { repeat: GIOV });
      assert.deepStrictEqual(Object.keys(corpo), ['summary']);
      await require('../calsync/google').update(ctx, { ...m, series: 1 }, { ...e, repeat: 'none' }, ['repeat'], { repeat: GIOV });
      assert.deepStrictEqual(corpo, { recurrence: [] }, 'tolta in Raptor, si toglie');
    }
  });

  test(`${p}: scollegato e ricollegato mentre è a volte singole, la serie resta in Raptor come evento esterno`, async () => {
    const s = tuttoIlGiorno({ repeat: GIOV }), { f, u, giro } = await prepara('ricollega', s);
    const ricollega = async () => { cal.disconnect(u, p); await new Promise((r) => setTimeout(r, 20)); await servizi[p].collega(u); await giro(2); };
    x.cambia(f, 'S', `${GIOV};COUNT=2`); await giro(); await ricollega();
    assert.strictEqual(rows(u).length, 2);
    const una = () => { assert.deepStrictEqual(rows(u).map((e) => [e.repeat, e.project_id, M.EXTERNAL_ID.test(e.id)]), [[GIOVF, null, true]]); assert.strictEqual(row(s.id).deleted, 1); };
    x.cambia(f, 'S', GIOVF); await giro(3); una();
    await ricollega(); una(); // e regge un altro ricollegamento
  });

  test(`${p}: progetto archiviato o non più accessibile, la serie entra come evento esterno e senza progetto`, async () => {
    for (const caso of ['archiviato', 'altrui']) {
      const s = tuttoIlGiorno({ repeat: GIOV }), { f, u, giro } = await prepara(caso, s), pid = `due-${caso}-${p}-pr`, di = caso === 'altrui' ? nuovo(`capo-${p}`) : u;
      db.applyChanges(di, { projects: [{ id: pid, name: 'P', updated_at: Date.now() }] });
      x.cambia(f, 'S', `${GIOV};COUNT=2`); await giro();
      db.raw.prepare('UPDATE events SET project_id = ? WHERE id = ?').run(pid, s.id);
      if (caso === 'archiviato') db.raw.prepare('UPDATE projects SET archived_at = ? WHERE id = ?').run(Date.now(), pid);
      x.cambia(f, 'S', GIOVF); await giro(3);
      assert.deepStrictEqual(rows(u).map((e) => [e.repeat, e.project_id]), [[GIOVF, null]], caso);
      assert.strictEqual(row(s.id).deleted, 1, caso);
      db.raw.prepare('UPDATE projects SET archived_at = NULL WHERE id = ?').run(pid); await giro(2);
      assert.deepStrictEqual([rows(u).length, x.regola(f, 'S')], [1, `RRULE:${GIOVF}`], caso);
    }
  });

  test(`${p}: l'evento di un progetto ripristinato prende il posto di quello entrato intanto da fuori`, async () => {
    const pid = `due-posto-${p}`, s = tuttoIlGiorno({ repeat: GIOV, project_id: pid }), { f, u, giro } = await prepara('posto');
    const pr = { id: pid, name: 'P', updated_at: Date.now() };
    db.applyChanges(u, { projects: [pr], events: [s] }); await giro();
    cal.disconnect(u, p);
    db.applyChanges(u, { projects: [{ ...pr, archived_at: Date.now(), updated_at: pr.updated_at + 1000 }] });
    x.cambia(f, 'S', `${GIOV};COUNT=2`); await servizi[p].collega(u); await giro();
    x.cambia(f, 'S', GIOVF); await giro(2);
    assert.deepStrictEqual(rows(u).filter((e) => e.id !== s.id).map((e) => e.repeat), [GIOVF]);
    db.applyChanges(u, { projects: [{ ...pr, updated_at: pr.updated_at + 2000 }] }); await giro(3);
    assert.deepStrictEqual([rows(u).map((e) => e.id), servizi[p].copie(f).length], [[s.id], 1]);
    // Eliminato da scollegato: la vecchia riga dell'evento esterno non lo fa rientrare.
    cal.disconnect(u, p); await new Promise((r) => setTimeout(r, 20));
    edit(u, s.id, { deleted: 1, updated_at: Math.max(Date.now(), row(s.id).updated_at + 1) });
    await new Promise((r) => setTimeout(r, 20));
    await servizi[p].collega(u); await giro(3);
    assert.deepStrictEqual(rows(u), []);
  });

  test(`${p}: una fine mai mandata non si perde se intanto fuori cambia solo il titolo`, async () => {
    const { f, u, giro } = await prepara('fine');
    nasceSerie(p, f, GIOV, giovedi); await giro();
    const [e] = rows(u), m = db.raw.prepare('SELECT * FROM cal_map WHERE event_id = ?').get(e.id);
    db.raw.prepare('UPDATE events SET repeat = ? WHERE id = ?').run(GIOVF, e.id);
    db.raw.prepare('UPDATE cal_map SET snapshot = ? WHERE event_id = ?').run(JSON.stringify({ ...JSON.parse(m.snapshot), repeat: GIOVF }), e.id);
    inAttesa(u, p, { rules: undefined });
    cambiaSerie(p, f, 'Nato', { t: 'Nuovo' }); await giro(2);
    assert.deepStrictEqual([row(e.id).title, row(e.id).repeat, x.regola(f, 'Nuovo')], ['Nuovo', GIOVF, `RRULE:${GIOVF}`]);
  });
}

test('collegando un altro account senza scollegare, un evento eliminato dall\'utente non torna', async () => {
  const A = fakeGoogle(), B = fakeGoogle(), u = nuovo('due-altro-account'), x = estese.google;
  const collega = async (g, email) => {
    cal._setFetch(async (url, o) => (new URL(url).hostname === 'oauth2.googleapis.com'
      ? res(200, { access_token: 'a', refresh_token: 'r', expires_in: 3600, id_token: 'x.' + Buffer.from(JSON.stringify({ email })).toString('base64url') + '.y' }) : x.volte(g)(url, o)));
    await connectOAuth(u, 'google'); await cal.syncUser(u); assert.strictEqual(statusOf(u, 'google').error, null);
  };
  const s = tuttoIlGiorno({ repeat: GIOV });
  db.applyChanges(u, { events: [s] });
  await collega(B, 'b@x'); cal.disconnect(u, 'google'); // in B resta la copia
  await collega(A, 'a@x');
  edit(u, s.id, { deleted: 1, updated_at: Date.now() }); await cal.syncUser(u);
  await new Promise((r) => setTimeout(r, 30));
  x.cambia(B, 'S', `${GIOV};COUNT=2`); await collega(B, 'b@x');
  x.cambia(B, 'S', GIOVF); await cal.syncUser(u); await cal.syncUser(u);
  assert.strictEqual(row(s.id).deleted, 1);
});
