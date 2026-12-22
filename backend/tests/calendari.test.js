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
    assert.strictEqual(common.repeatFromRRule(common.rruleOf({ start_date: '2026-07-10', repeat: r }), '2026-07-10'), r, r);
  }
  assert.strictEqual(common.repeatFromRRule('FREQ=MONTHLY;BYDAY=2TU', '2026-07-14'), null);
  assert.strictEqual(common.repeatFromRRule('FREQ=WEEKLY;COUNT=5', '2026-07-10'), null);
  assert.strictEqual(common.repeatFromRRule('FREQ=WEEKLY;BYDAY=MO,WE', '2026-07-13'), null);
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
    if (p === '/me/events' && method === 'POST') { const o = g.add({ id: 'new' + g.seq, ...body, type: body.recurrence ? 'seriesMaster' : 'singleInstance' }); return res(201, o); }
    const m = /^\/me\/events\/([^/]+)(\/instances)?$/.exec(p);
    if (m) {
      const id = decodeURIComponent(m[1]);
      const o = g.events.get(id);
      if (m[2]) return res(200, { value: o ? [{ id: id + '-' + u.searchParams.get('startDateTime').slice(0, 10), start: { dateTime: u.searchParams.get('startDateTime'), timeZone: 'Europe/Rome' } }] : [] });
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
  for (const r of ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'every:2:week']) assert.strictEqual(repeatFrom(recurrenceOf({ start_date: '2026-07-10', repeat: r })), r);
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

test('Outlook: serie nata in Raptor, saltare una volta la cancella lì', async () => {
  const g = fakeGraph();
  cal._setFetch(g.fetch);
  const u = db.createUser({ username: 'serie', password: 'password123' });
  await connectOAuth(u.id, 'outlook');
  const s = ev({ title: 'Stand-up', repeat: 'weekdays', start_time: '09:00', end_time: '09:15' });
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
  assert.strictEqual(serie.repeat, 'weekly');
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
function fakeDav() {
  const d = { objs: new Map(), log: [], seq: 0, ctag: 1 };
  const coll = '/cal/marco/lavoro/';
  const put = (href, ics) => { d.objs.set(href, { ics, etag: `"${++d.seq}"` }); d.ctag++; return d.objs.get(href).etag; };
  d.put = put;
  const ms = (body) => `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">${body}</d:multistatus>`;
  const r = (href, props) => `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  d.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    const method = opts.method || 'GET';
    const h = opts.headers || {};
    d.log.push(`${method} ${u.pathname}`);
    if (h.Authorization !== 'Basic ' + Buffer.from('marco:app-pass').toString('base64')) return res(401, '');
    if (method === 'PROPFIND') {
      if (u.pathname === '/' || u.pathname === '/.well-known/caldav') return res(207, ms(r('/', '<d:resourcetype><d:collection/></d:resourcetype><d:current-user-principal><d:href>/principals/marco/</d:href></d:current-user-principal>')));
      if (u.pathname === '/principals/marco/') return res(207, ms(r('/principals/marco/', '<cal:calendar-home-set><d:href>/cal/marco/</d:href></cal:calendar-home-set>')));
      if (u.pathname === '/cal/marco/') return res(207, ms(r('/cal/marco/', '<d:resourcetype><d:collection/></d:resourcetype>') + r('/cal/marco/compleanni/', '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Compleanni</d:displayname><cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>') + r(coll, '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype><d:displayname>Lavoro</d:displayname>')));
      if (u.pathname === coll && h.Depth === '0') return res(207, ms(r(coll, `<cs:getctag>c${d.ctag}</cs:getctag>`)));
      if (u.pathname === coll) return res(207, ms(r(coll, '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>') + [...d.objs].map(([href, o]) => r(href, `<d:getetag>${o.etag}</d:getetag><d:resourcetype/>`)).join('')));
    }
    if (method === 'REPORT') {
      const hrefs = [...opts.body.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1]);
      return res(207, ms(hrefs.filter((x) => d.objs.has(x)).map((x) => r(x, `<d:getetag>${d.objs.get(x).etag}</d:getetag><cal:calendar-data>${esc(d.objs.get(x).ics)}</cal:calendar-data>`)).join('')));
    }
    const o = d.objs.get(u.pathname);
    if (method === 'GET') return o ? res(200, o.ics, { etag: o.etag }) : res(404, '');
    if (method === 'PUT') {
      if (h['If-None-Match'] === '*' && o) return res(412, '');
      if (h['If-Match'] && (!o || h['If-Match'] !== o.etag)) return res(412, '');
      d.lastPut = opts.body;
      return res(o ? 204 : 201, '', { etag: put(u.pathname, opts.body) });
    }
    if (method === 'DELETE') { if (!o) return res(404, ''); d.objs.delete(u.pathname); d.ctag++; return res(204, ''); }
    return res(400, '');
  };
  return d;
}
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
  assert.deepStrictEqual([brief.repeat, brief.skip], ['daily', M.addDays(first, 1)]);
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
