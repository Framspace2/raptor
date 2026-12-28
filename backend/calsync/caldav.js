// Connettore CalDAV (iCloud, Nextcloud, Fastmail, Synology, Radicale…).
// Attivo se un amministratore lo accende (chiavi.js): ogni utente inserisce indirizzo,
// utente e password (per iCloud una password specifica per app).
//
// Ogni oggetto .ics del calendario è un evento di Raptor. Le serie che Raptor
// sa ripetere restano serie (EXDATE = giorni saltati, le volte modificate sono
// eventi a sé); quelle più complesse arrivano una volta per volta.
const ICAL = require('ical.js');
const M = require('../public/js/model.js');
const chiavi = require('./chiavi');
const { guard, safeFetch } = require('../reti');
const { icalText: esc, icalUtc: utcStamp, icalDay: compact, icalLocal: localCompact, icalFold, PAST_DAYS, FUTURE_DAYS, TZ, localMs, span, fieldsFromSpan, rruleOf, repeatFromRRule, otherClock, invited, hexColor, HttpError, pad } = require('./common');
const vm = require('vm');
const { vtimezone } = require('../vtimezone');

// L'indirizzo lo scrive l'utente, e il server risponde con altri indirizzi: si
// controllano tutti (docs/adr/0013-caldav-in-rete-privata.md). L'errore non ha
// uno `status`: con un 4xx pushChanges salterebbe l'evento invece di riprovare.
const httpOk = () => process.env.CALDAV_ALLOW_HTTP === 'true';
const rete = guard(() => process.env.CALDAV_ALLOW_PRIVATE === 'true', 'Il calendario è nella rete interna: chi gestisce Raptor può permetterlo con CALDAV_ALLOW_PRIVATE=true nel file .env');
const protocol = (u) => { if (u.protocol !== 'https:' && !(u.protocol === 'http:' && httpOk())) throw new Error('Il server CalDAV rimanda a un indirizzo non https://'); };

const FULL_EVERY_DAYS = 7;
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"';

// Quello che arriva dal server CalDAV può essere scritto apposta (o solo sbagliato) per
// non finire mai, e qui un ciclo lungo ferma Raptor per tutti: al massimo 5 secondi, che
// bastano anche a un server lento per una serie di anni.
const limited = (fn, ms = 5000) => vm.runInNewContext('fn()', { fn }, { timeout: Math.max(1, Math.round(ms)) });
// Un file intero (abbonamenti, importazione) ha un tempo e un numero di eventi suoi,
// per quante serie abbia dentro: finiti quelli si smette, invece di passare alla prossima.
// Le volte di una serie complessa contano una per una, quindi sono più degli eventi del file.
const budget = (ms = 3000, items = 10000) => ({ ms, items });
function spend(left, fn) {
  if (!left) return limited(fn);
  const t = Date.now();
  try { return limited(fn, left.ms); } catch (err) {
    if (err.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') throw new HttpError(413, 'Il calendario ha ripetizioni troppo lunghe da calcolare');
    throw err;
  } finally { left.ms -= Date.now() - t; }
}

// ── XML minimo (risposte multistatus di WebDAV) ──────────────
const tagRe = (name) => new RegExp(`<(?:[\\w.-]+:)?${name}(?=[\\s/>])[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>)`, 'gi');
const xall = (xml, name) => [...String(xml || '').matchAll(tagRe(name))].map((m) => m[1] ?? '');
const xfirst = (xml, name) => xall(xml, name)[0];
const char = (n) => (n <= 0x10ffff ? String.fromCodePoint(n) : '');
const entities = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => char(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => char(parseInt(n, 16))).replace(/&amp;/g, '&');
// Dentro <![CDATA[…]]> il testo è già quello vero: le entità valgono solo fuori.
const xdecode = (s) => {
  s = String(s || '');
  let out = '', i = 0;
  for (let a; (a = s.indexOf('<![CDATA[', i)) >= 0;) {
    const b = s.indexOf(']]>', a);
    if (b < 0) break;
    out += entities(s.slice(i, a)) + s.slice(a + 9, b);
    i = b + 3;
  }
  return (out + entities(s.slice(i))).trim();
};
const responses = (xml) => limited(() => xall(xml, 'response')).map((r) => ({ raw: r, href: xdecode(xfirst(r, 'href')), ok: !/<(?:[\w.-]+:)?status>[^<]*\s(404|403|410)\s/i.test(r) || /\s200\s/.test(r) }));
const xesc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function dav(ctx, method, url, { body, depth, headers = {} } = {}) {
  const res = await ctx.http(url, { method, body, headers: { ...(body ? { 'Content-Type': method === 'PUT' ? 'text/calendar; charset=utf-8' : 'application/xml; charset=utf-8' } : {}), ...(depth != null ? { Depth: String(depth) } : {}), ...headers } });
  if (!res.ok && res.status !== 207) throw new HttpError(res.status, `CalDAV: ${method} ${new URL(url).pathname} → HTTP ${res.status}`);
  return res;
}
const propfind = (ctx, url, props, depth = 0) => dav(ctx, 'PROPFIND', url, { depth, body: `<?xml version="1.0" encoding="utf-8"?><d:propfind ${NS}><d:prop>${props}</d:prop></d:propfind>` });
const abs = (base, href) => new URL(href, base).toString();

// ── Ore ──────────────────────────────────────────────────────
// Crearne uno costa molto più che usarlo, e una serie ne chiede uno per ogni volta.
const formats = new Map();
const formatIn = (tz) => {
  if (!formats.has(tz)) formats.set(tz, new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  return formats.get(tz);
};
const knownZone = (tz) => { try { return !!formatIn(tz); } catch { return false; } };
// Ora «da orologio» in un fuso IANA → ms. Fuso sconosciuto: quello del server.
function wallMs(y, mo, d, h, mi, s, tz) {
  if (!tz || tz === TZ) { const x = new Date(y, mo - 1, d, h, mi, s); return x.getTime(); }
  try {
    const fmt = formatIn(tz);
    const want = Date.UTC(y, mo - 1, d, h, mi, s);
    let ms = want;
    for (let i = 0; i < 3; i++) {
      const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
      const seen = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
      ms += want - seen;
    }
    return ms;
  } catch { return new Date(y, mo - 1, d, h, mi, s).getTime(); }
}
function tms(t) {
  if (t.isDate) return localMs(`${t.year}-${pad(t.month)}-${pad(t.day)}`);
  if (t.zone && t.zone.tzid === 'UTC') return t.toUnixTime() * 1000;
  // Un nome che qui non si conosce («Eastern Standard Time»): il file dice che ore sono.
  if (t.zone?.component && !knownZone(t.zone.tzid)) return t.toUnixTime() * 1000;
  return wallMs(t.year, t.month, t.day, t.hour, t.minute, t.second, t.timezone || (t.zone && t.zone.tzid !== 'floating' ? t.zone.tzid : null));
}
const tdate = (t) => (t.isDate ? `${t.year}-${pad(t.month)}-${pad(t.day)}` : M.ymd(new Date(tms(t))));

// Con il fuso scritto nel file una serie resta alla sua ora locale.
const useTzid = !!vtimezone();
const timeProp = (name, ms, allDay, date) => (allDay ? `${name};VALUE=DATE:${compact(date)}` : useTzid ? `${name};TZID=${TZ}:${localCompact(ms)}` : `${name}:${utcStamp(ms)}`);

const exdateLines = (e, keepDates) => String(e.skip || '').split(',').filter((d) => d && !keepDates.has(d))
  .map((d) => (e.start_time ? timeProp('EXDATE', localMs(d, e.start_time), false) : `EXDATE;VALUE=DATE:${compact(d)}`));
// Proprietà di tempo, testo e promemoria di un VEVENT dai campi di Raptor.
function eventLines(e, { changed = null, series = false, keepDates = new Set() } = {}) {
  const want = (...k) => !changed || k.some((x) => changed.includes(x));
  const out = {};
  if (want('title')) out.summary = [`SUMMARY:${esc(e.title || 'Evento')}`];
  if (want('notes')) out.description = e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : [];
  if (want('location')) out.location = e.location ? [`LOCATION:${esc(e.location)}`] : [];
  if (changed ? changed.includes('busy') : e.busy === 0) out.transp = [e.busy === 0 ? 'TRANSP:TRANSPARENT' : 'TRANSP:OPAQUE'];
  const timeChanged = want('start_date', 'start_time', 'end_date', 'end_time');
  if (timeChanged) {
    const sp = span(e);
    out.dtstart = [timeProp('DTSTART', sp.start, !e.start_time, e.start_date)];
    out.dtend = [timeProp('DTEND', sp.end, !e.start_time, M.addDays(M.evEnd(e), 1))];
    out.duration = [];
  }
  if (series && (want('repeat', 'skip') || timeChanged)) {
    const r = rruleOf(e);
    // Vuota toglierebbe la serie che c'è: solo se in Raptor non si ripete più.
    if (r || !M.isRepeat(e.repeat)) {
      out.rrule = r ? [`RRULE:${r}`] : [];
      out.exdate = r ? exdateLines(e, keepDates) : [];
    }
  }
  if (want('remind', 'remind_offset')) out.valarm = e.remind && e.remind !== 'none' ? [Number(e.remind_offset) || 0] : [];
  return out;
}
// bump: la modifica riguarda anche gli altri. Il proprio promemoria, o la copia di un
// invito, no: con un numero più alto del suo l'organizzatore non verrebbe più ascoltato.
function applyLines(vevent, lines, bump = true) {
  for (const [name, vals] of Object.entries(lines)) {
    if (name === 'valarm') {
      for (const a of vevent.getAllSubcomponents('valarm')) vevent.removeSubcomponent(a);
      for (const min of vals) {
        vevent.addSubcomponent(new ICAL.Component(ICAL.parse(['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Promemoria', `TRIGGER:-PT${min}M`, 'END:VALARM'].join('\r\n'))));
      }
      continue;
    }
    vevent.removeAllProperties(name);
    for (const v of vals) vevent.addProperty(ICAL.Property.fromString(v));
  }
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true));
  if (!bump) return;
  const seq = Number(vevent.getFirstPropertyValue('sequence')) || 0;
  vevent.updatePropertyWithValue('sequence', seq + 1);
}
// ── Invitati (RFC 5545 §3.8.4.1, RFC 6638) ──────────────────
const mailOf = (v) => (/^mailto:(.+)$/i.exec(String(v || '').trim()) || [])[1]?.trim() || null;
// iCloud scrive un suo indirizzo e mette l'email in un parametro.
const emailOf = (p) => { const v = mailOf(p?.getFirstValue()) || String(p?.getParameter('email') || '').trim(); return v || null; };
const RESPONSE = { ACCEPTED: 'accepted', TENTATIVE: 'tentative', DECLINED: 'declined' };
const PARTSTAT = { accepted: 'ACCEPTED', tentative: 'TENTATIVE', declined: 'DECLINED' };
const isMe = (ctx, email) => !!email && (ctx?.state.me || []).includes(email.toLowerCase());
function attendeesFrom(ev, ctx) {
  const boss = ev.getFirstProperty('organizer'), bossMail = emailOf(boss);
  const list = ev.getAllProperties('attendee').map((p) => ({ p, email: emailOf(p) })).filter((a) => a.email)
    .map(({ p, email }) => ({ email, name: p.getParameter('cn'), response: RESPONSE[String(p.getParameter('partstat') || '').toUpperCase()], optional: String(p.getParameter('role') || '').toUpperCase() === 'OPT-PARTICIPANT', self: isMe(ctx, email) }));
  if (!list.length || !bossMail) return list;
  let o = list.find((a) => a.email.toLowerCase() === bossMail.toLowerCase());
  if (!o) list.unshift(o = { email: bossMail, name: boss.getParameter('cn'), self: isMe(ctx, bossMail) });
  Object.assign(o, { organizer: true, response: 'accepted' });
  return list;
}
const person = (name, a, params) => {
  const p = new ICAL.Property(name);
  if (a.name) p.setParameter('cn', a.name.replace(/"/g, "'"));
  for (const [k, v] of Object.entries(params)) p.setParameter(k, v);
  p.setValue('mailto:' + a.email);
  return p;
};
// Chi c'era resta com'era, e si toglie solo chi Raptor sapeva invitato (before). Tolti
// tutti, l'evento non è più una riunione. Vero se là c'è qualcuno che Raptor non sa.
function setAttendees(vevent, e, ctx, before = '') {
  const want = new Map(M.guestsOf(e).map((a) => [a.email.toLowerCase(), a])), me = ctx.state.me?.[0], known = invited(before);
  if (!me) return false;
  let others = false;
  const boss = (emailOf(vevent.getFirstProperty('organizer')) || '').toLowerCase();
  for (const p of vevent.getAllProperties('attendee')) {
    const email = (emailOf(p) || '').toLowerCase();
    if (isMe(ctx, email) || (email && email === boss) || want.delete(email)) continue;
    if (known.has(email)) vevent.removeProperty(p); else others = true;
  }
  if (!M.guestsOf(e).length && !others) { vevent.removeAllProperties('attendee'); vevent.removeAllProperties('organizer'); return false; }
  if (!vevent.hasProperty('organizer')) vevent.addProperty(person('organizer', { email: me }, {}));
  for (const a of want.values()) vevent.addProperty(person('attendee', a, { role: a.optional ? 'OPT-PARTICIPANT' : 'REQ-PARTICIPANT', partstat: 'NEEDS-ACTION', rsvp: 'TRUE' }));
  return others;
}
const meetingOf = (ev) => ['conference', 'x-google-conference', 'x-microsoft-skypeteamsmeetingurl', 'x-microsoft-onlinemeetingexternallink'].map((k) => String(ev.getFirstPropertyValue(k) || '')).find((v) => /^https:/i.test(v)) || null;
function ensureTimezone(cal) {
  if (!useTzid || cal.getAllSubcomponents('vtimezone').some((z) => z.getFirstPropertyValue('tzid') === TZ)) return;
  const vtz = new ICAL.Component(ICAL.parse(vtimezone().join('\r\n')));
  const first = cal.getFirstSubcomponent('vevent');
  cal.addSubcomponent(vtz);
  // VTIMEZONE prima degli eventi, per i server più pignoli.
  if (first) { cal.removeSubcomponent(first); cal.addSubcomponent(first); }
}

// ── Lettura di un oggetto .ics → elementi per il motore ──────
function fieldsOf(ev, startT, endT, ctx) {
  const f = { title: String(ev.getFirstPropertyValue('summary') || '').trim() || '(senza titolo)', notes: String(ev.getFirstPropertyValue('description') || '').trim(), location: String(ev.getFirstPropertyValue('location') || '') };
  const allDay = !!startT.isDate;
  let endMs;
  if (endT) endMs = tms(endT);
  else {
    // I giorni di una durata sono di calendario: in quello dell'ora solare le ore sono 25.
    const dur = ev.getFirstPropertyValue('duration') || (allDay ? ICAL.Duration.fromString('P1D') : null), end = startT.clone(), sign = dur?.isNegative ? -1 : 1;
    end.timezone = startT.timezone;
    if (dur) end.adjust(sign * (dur.weeks * 7 + dur.days), 0, 0, 0);
    endMs = tms(end) + (dur ? sign * (dur.hours * 3600 + dur.minutes * 60 + dur.seconds) * 1000 : 0);
  }
  Object.assign(f, fieldsFromSpan(tms(startT), endMs, allDay));
  let min = null;
  for (const a of ev.getAllSubcomponents('valarm')) {
    const tr = a.getFirstPropertyValue('trigger');
    if (tr && typeof tr.toSeconds === 'function' && tr.toSeconds() <= 0) { const v = Math.round(-tr.toSeconds() / 60); min = min == null ? v : Math.min(min, v); }
  }
  f.remind = min == null ? 'none' : 'notify';
  f.remind_offset = min ?? 0;
  f.busy = String(ev.getFirstPropertyValue('transp') || '').toUpperCase() === 'TRANSPARENT' ? 0 : 1;
  f.attendees = attendeesFrom(ev, ctx);
  f.meeting_url = meetingOf(ev);
  return f;
}
const modOf = (ev) => { const t = ev.getFirstPropertyValue('last-modified') || ev.getFirstPropertyValue('dtstamp'); return t ? tms(t) : 0; };
const cancelledOf = (ev) => String(ev.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED';

// ctx: gli abbinamenti che ci sono già (known, keeps); senza, si legge e basta.
// left: quanto resta al file intero (budget).
function parseObject(href, ics, etag, ctx = null, left = null) {
  const cal = typeof ics === 'string' ? new ICAL.Component(ICAL.parse(ics)) : ics;
  const vevents = cal.getAllSubcomponents('vevent');
  const master = vevents.find((v) => !v.hasProperty('recurrence-id'));
  const overrides = vevents.filter((v) => v.hasProperty('recurrence-id'));
  const items = [];
  const single = (ev, rid) => items.push({ rid, etag, modifiedAt: modOf(ev), cancelled: cancelledOf(ev), series: false, fields: fieldsOf(ev, ev.getFirstPropertyValue('dtstart'), ev.getFirstPropertyValue('dtend'), ctx) });
  if (!master) { for (const o of overrides) single(o, `${href}#${tdate(o.getFirstPropertyValue('recurrence-id'))}`); return items; }
  const rrules = master.getAllProperties('rrule');
  // Le copie nate in Raptor hanno il suo id nell'UID (newObject).
  const own = /^(.+)@raptor$/.exec(String(master.getFirstPropertyValue('uid') || ''));
  const mark = own ? ':' + own[1] : null;
  if (!rrules.length && !master.hasProperty('rdate')) { single(master, href); items[0].mark = mark; return items; }
  const startT = master.getFirstPropertyValue('dtstart');
  const base = fieldsOf(master, startT, master.getFirstPropertyValue('dtend'), ctx);
  const known = ctx?.known(href, mark) || [];
  const zone = startT.timezone || startT.zone?.tzid;
  const rep = rrules.length === 1 && !master.hasProperty('rdate') && !master.hasProperty('exrule') && !(base.start_time && !known.length && otherClock(zone, tms(startT)))
    ? repeatFromRRule(rrules[0].getFirstValue().toString(), base, known) : null;
  const whole = { rid: href, etag, mark, modifiedAt: modOf(master), cancelled: cancelledOf(master), series: true, skipReplace: true, ...(rep ? {} : { unreadable: true }) };
  if (rep || ctx?.keeps(whole)) {
    const skip = [];
    for (const p of master.getAllProperties('exdate')) for (const t of p.getValues()) skip.push(tdate(t));
    for (const o of overrides) {
      const d = tdate(o.getFirstPropertyValue('recurrence-id'));
      skip.push(d);
      if (!cancelledOf(o)) single(o, `${href}#${d}`);
    }
    items.unshift({ ...whole, fields: { ...base, ...(rep ? { repeat: rep } : {}), skip: [...new Set(skip)].sort().join(',') } });
    return items;
  }
  // Serie complessa: le volte nella finestra, ognuna un evento a sé.
  const event = new ICAL.Event(master, { strictExceptions: false });
  for (const o of overrides) event.relateException(o);
  const from = localMs(M.addDays(M.today(), -PAST_DAYS)), to = localMs(M.addDays(M.today(), FUTURE_DAYS));
  const it = event.iterator();
  // Anche una sola next() può non tornare: «ogni giorno, ma solo il 30 febbraio».
  spend(left, () => { for (let n = 0, next; (next = it.next()) && n < 20000; n++) {
    const det = event.getOccurrenceDetails(next);
    // Senza un VTIMEZONE nel file le volte calcolate perdono il fuso dell'inizio.
    if (zone) for (const t of [det.startDate, det.endDate, det.recurrenceId]) if (!t.isDate && !t.timezone && (!t.zone || t.zone.tzid === 'floating')) t.timezone = zone;
    const s = tms(det.startDate);
    if (s > to) break;
    if (tms(det.endDate) < from) continue;
    const ev = det.item.component;
    if (cancelledOf(ev)) continue;
    if (left && items.length >= left.items) throw new HttpError(413, 'Il calendario ha troppi eventi');
    items.push({ rid: `${href}#${tdate(det.recurrenceId)}`, etag, modifiedAt: modOf(ev), cancelled: false, series: false,
      fields: fieldsOf(ev, det.startDate, det.endDate, ctx) });
  } });
  return items;
}

// ── Scrittura ────────────────────────────────────────────────
function newObject(e, ctx = null) {
  const p = eventLines(e, { series: true });
  const text = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ranzaWARE//Raptor//IT', 'CALSCALE:GREGORIAN', ...(useTzid && e.start_time ? vtimezone() : []),
    'BEGIN:VEVENT', `UID:${e.id}@raptor`, `DTSTAMP:${utcStamp(Date.now())}`, ...p.dtstart, ...p.dtend, ...p.summary, ...p.description, ...p.location, ...(p.transp || []), ...(p.rrule || []), ...(p.exdate || []),
    ...p.valarm.flatMap((min) => ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Promemoria', `TRIGGER:-PT${min}M`, 'END:VALARM']),
    'END:VEVENT', 'END:VCALENDAR'].map(icalFold).join('\r\n') + '\r\n';
  if (!ctx || !M.guestsOf(e).length) return text;
  const cal = new ICAL.Component(ICAL.parse(text));
  setAttendees(cal.getFirstSubcomponent('vevent'), e, ctx);
  return cal.toString() + '\r\n';
}
const ownHref = (ctx, eventId) => new URL(encodeURIComponent(eventId) + '.ics', ctx.state.collection).pathname;
const hrefOf = (rid) => rid.split('#')[0];
const etagOf = (res) => res.headers.get('etag') || null;
function rememberEtag(ctx, href, etag) {
  const etags = { ...(ctx.state.etags || {}) };
  if (etag === undefined) delete etags[href]; else etags[href] = etag;
  ctx.saveState({ etags });
}

// Legge, modifica e riscrive l'oggetto; se nel frattempo è cambiato (412) riprova.
async function rewrite(ctx, href, change) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const url = abs(ctx.state.collection, href);
    const got = await dav(ctx, 'GET', url);
    const cal = new ICAL.Component(ICAL.parse(got.text));
    if (change(cal) === false) return { etag: etagOf(got) };
    const etag = etagOf(got);
    const res = await ctx.http(url, { method: 'PUT', body: cal.toString() + '\r\n', headers: { 'Content-Type': 'text/calendar; charset=utf-8', ...(etag ? { 'If-Match': etag } : {}) } });
    if (res.status === 412 && attempt === 0) continue;
    if (!res.ok) throw new HttpError(res.status, `CalDAV: PUT → HTTP ${res.status}`);
    const newTag = etagOf(res);
    rememberEtag(ctx, href, newTag || undefined);
    return { etag: newTag };
  }
  throw new HttpError(412, 'CalDAV: oggetto cambiato mentre lo si salvava');
}
const findOverride = (cal, date) => cal.getAllSubcomponents('vevent').find((v) => v.hasProperty('recurrence-id') && tdate(v.getFirstPropertyValue('recurrence-id')) === date);
const masterOf = (cal) => cal.getAllSubcomponents('vevent').find((v) => !v.hasProperty('recurrence-id'));
// L'eccezione di un giorno (RECURRENCE-ID), nata dalla serie se non c'è.
function overrideOf(cal, date) {
  const there = findOverride(cal, date), master = masterOf(cal);
  if (there || !master) return { target: there || null, isNew: false };
  const target = new ICAL.Component(ICAL.parse(master.toString()));
  for (const k of ['rrule', 'rdate', 'exdate']) target.removeAllProperties(k);
  const st = master.getFirstPropertyValue('dtstart'), end = master.getFirstPropertyValue('dtend'), tzid = master.getFirstProperty('dtstart').getParameter('tzid');
  const at = (name, t) => ICAL.Property.fromString(t.isDate ? `${name};VALUE=DATE:${compact(date)}` : `${name}${tzid ? ';TZID=' + tzid : ''}:${compact(date)}T${pad(t.hour)}${pad(t.minute)}${pad(t.second)}${t.zone?.tzid === 'UTC' ? 'Z' : ''}`);
  target.addProperty(at('RECURRENCE-ID', st));
  // Inizio e fine di quel giorno, non della prima volta.
  const days = M.daysBetween(`${st.year}-${pad(st.month)}-${pad(st.day)}`, date);
  for (const [name, t] of [['dtstart', st], ['dtend', end]]) {
    if (!t) continue;
    const moved = t.clone(); moved.adjust(days, 0, 0, 0);
    target.getFirstProperty(name).setValue(moved);
  }
  cal.addSubcomponent(target);
  return { target, isNew: true };
}
function addExdate(master, date) {
  const st = master.getFirstPropertyValue('dtstart');
  if (st.isDate) { master.addProperty(ICAL.Property.fromString(`EXDATE;VALUE=DATE:${compact(date)}`)); return; }
  const p = master.getFirstProperty('dtstart');
  const tzid = p.getParameter('tzid');
  const v = `${compact(date)}T${pad(st.hour)}${pad(st.minute)}${pad(st.second)}`;
  master.addProperty(ICAL.Property.fromString(tzid ? `EXDATE;TZID=${tzid}:${v}` : st.zone?.tzid === 'UTC' ? `EXDATE:${utcStamp(wallMs(+date.slice(0, 4), +date.slice(5, 7), +date.slice(8, 10), st.hour, st.minute, st.second, 'UTC'))}` : `EXDATE:${v}`));
}

// ── Collegamento ─────────────────────────────────────────────
// L'elenco dei calendari; con `whole` si risale dal calendario alla persona.
async function discover(ctx, url, whole = false) {
  const props = '<d:resourcetype/><d:displayname/><d:current-user-principal/><c:calendar-home-set/><c:supported-calendar-component-set/>';
  const isCal = (raw) => /<(?:[\w.-]+:)?calendar(?=[\s/>])/i.test(xfirst(raw, 'resourcetype') || '');
  const supportsEvents = (raw) => { const s = xfirst(raw, 'supported-calendar-component-set'); return !s || /name="VEVENT"/i.test(s); };
  let res;
  try { res = await propfind(ctx, url, props, 0); } catch (err) {
    if (err.status !== 404 && err.status !== 405) throw err;
    res = await propfind(ctx, abs(url, '/.well-known/caldav'), props, 0);
  }
  const me = responses(res.text)[0];
  if (me && isCal(me.raw) && !whole) return [{ url, name: xdecode(xfirst(me.raw, 'displayname')) || 'Calendario' }];
  let home = me && xdecode(xfirst(xfirst(me.raw, 'calendar-home-set') || '', 'href'));
  if (!home) {
    const principal = me && xdecode(xfirst(xfirst(me.raw, 'current-user-principal') || '', 'href'));
    if (!principal) throw new HttpError(400, 'Indirizzo CalDAV non riconosciuto');
    const pr = responses((await propfind(ctx, abs(url, principal), '<c:calendar-home-set/>', 0)).text)[0];
    home = pr && xdecode(xfirst(xfirst(pr.raw, 'calendar-home-set') || '', 'href'));
  }
  if (!home) throw new HttpError(400, 'Calendari non trovati su questo server');
  const list = responses((await propfind(ctx, abs(url, home), '<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/><d:current-user-privilege-set/><i:calendar-color xmlns:i="http://apple.com/ns/ical/"/>', 1)).text);
  return list.filter((r) => isCal(r.raw) && supportsEvents(r.raw)).map((r) => ({ url: abs(abs(url, home), r.href), name: xdecode(xfirst(r.raw, 'displayname')) || r.href,
    color: hexColor(xdecode(xfirst(r.raw, 'calendar-color'))), readonly: readOnly(r.raw) }));
}
// Senza l'elenco dei permessi si prova a scrivere, come prima.
const readOnly = (raw) => { const set = xfirst(raw, 'current-user-privilege-set'); return !!set && !/<(?:[\w.-]+:)?(?:write|write-content|all|bind)(?=[\s/>])/i.test(set); };
const slash = (u) => (u.endsWith('/') ? u : u + '/');
// Gli indirizzi email della persona, e se il server spedisce gli inviti da sé.
async function identity(ctx) {
  const coll = ctx.state.collection;
  const top = responses((await propfind(ctx, coll, '<d:current-user-principal/>', 0)).text)[0], principal = top && xdecode(xfirst(xfirst(top.raw, 'current-user-principal') || '', 'href'));
  let me = [];
  if (principal) {
    const r = responses((await propfind(ctx, abs(coll, principal), '<c:calendar-user-address-set/>', 0)).text)[0];
    me = r ? xall(xfirst(r.raw, 'calendar-user-address-set') || '', 'href').map((h) => mailOf(xdecode(h))?.toLowerCase()).filter((m) => m && M.ATTENDEE_EMAIL.test(m)) : [];
  }
  if (!me.length && M.ATTENDEE_EMAIL.test(ctx.secret.username)) me = [ctx.secret.username.toLowerCase()];
  const res = await ctx.http(coll, { method: 'OPTIONS' });
  return { me: [...new Set(me)].slice(0, 20), schedule: me.length > 0 && /calendar-auto-schedule/i.test(res.headers.get('dav') || '') };
}

// Un elenco vero, anche vuoto: una pagina qualunque con 200 (un proxy, una
// manutenzione) sembrerebbe un calendario svuotato e cancellerebbe gli eventi.
function listing(text) {
  if (!/<(?:[\w.-]+:)?multistatus[\s/>]/i.test(text)) throw new Error('Risposta del server CalDAV non riconosciuta');
  return responses(text);
}

module.exports = {
  id: 'caldav',
  label: 'CalDAV (iCloud, Nextcloud…)',
  hint: 'Un calendario CalDAV: iCloud, Nextcloud, Fastmail, Synology…',
  enabled: () => chiavi.active('caldav'),
  fetch: safeFetch(rete, protocol),
  pollMs: () => Math.max(60, Number(process.env.CALDAV_POLL_SECONDS) || 180) * 1000,
  async authHeaders(ctx) { return { Authorization: 'Basic ' + Buffer.from(`${ctx.secret.username}:${ctx.secret.password}`).toString('base64') }; },
  async connect(input, makeCtx) {
    let url;
    try { url = new URL(String(input?.url || '').trim()); } catch { throw new HttpError(400, 'Indirizzo del server non valido'); }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && httpOk())) throw new HttpError(400, 'Serve un indirizzo https://');
    // Utente e password scritti nell'indirizzo finirebbero in chiaro nel database.
    url.username = url.password = '';
    const secret = { username: String(input.username || '').trim(), password: String(input.password || '') };
    if (!secret.username || !secret.password) throw new HttpError(400, 'Servono utente e password');
    const ctx = makeCtx({ user_id: 0, provider: 'caldav', secret: null, state: null });
    ctx.secret = secret;
    let cals;
    try { cals = await discover(ctx, url.toString()); } catch (err) {
      throw new HttpError(400, err.status === 401 ? 'Utente o password non validi' : err.message);
    }
    const want = String(input.calendar || '').trim().toLowerCase();
    const cal = (want && cals.find((c) => c.name.toLowerCase() === want)) || cals[0];
    if (!cal) throw new HttpError(400, 'Nessun calendario di eventi su questo account');
    return { secret, state: { collection: slash(cal.url), calName: cal.name } };
  },
  // Rinominato sul server, o un altro calendario dello stesso account.
  sameAccount: (a, b, was, now) => a.split(' · ')[0] === b.split(' · ')[0] && !!was.collection && new URL(was.collection).origin === new URL(now.collection).origin,
  // WebDAV MOVE: il server sposta l'oggetto intero, e non avvisa nessuno (RFC 6638 §3.2.3).
  async move(ctx, m, from) {
    const url = abs(from.state.collection, m.remote_id), to = new URL(m.remote_id.split('/').pop(), ctx.state.collection);
    const res = await ctx.http(url, { method: 'MOVE', headers: { Destination: to.toString(), Overwrite: 'F' } });
    if (res.ok) return { rid: to.pathname };
    const fail = (status) => new HttpError(status, `CalDAV: MOVE → HTTP ${res.status}`), here = await ctx.http(url, { method: 'GET' });
    if (here.status === 404) {
      // Già spostato da un giro interrotto prima di annotarlo?
      const there = await ctx.http(to.toString(), { method: 'GET' });
      if (there.ok) return { rid: to.pathname };
      // Il 404 può essere del calendario di partenza, tolto o non più condiviso.
      const home = await ctx.http(from.state.collection, { method: 'PROPFIND', headers: { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' }, body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>' });
      throw home.ok ? fail(there.status) : new HttpError(home.status >= 500 ? home.status : 409, 'il calendario di prima non si apre più');
    }
    // Il server risponde ma non sa spostare (501, o 502 dietro certi proxy): è un rifiuto,
    // non un guasto da aspettare.
    throw fail(here.ok && res.status >= 500 && res.status !== 503 && res.status !== 504 ? 405 : res.status);
  },
  async account(ctx) { return `${ctx.secret.username} · ${ctx.state.calName}`; },

  async pull(ctx) {
    const coll = ctx.state.collection;
    const today = M.today();
    const full = !ctx.state.fullAt || ctx.state.fullAt < M.addDays(today, -FULL_EVERY_DAYS);
    // Niente di nuovo? (ctag o sync-token invariati)
    const top = listing((await propfind(ctx, coll, '<cs:getctag/><d:sync-token/>', 0)).text)[0];
    const tag = top ? xdecode(xfirst(top.raw, 'getctag') || xfirst(top.raw, 'sync-token') || '') : '';
    if (!full && tag && tag === ctx.state.tag) return;
    const list = listing((await propfind(ctx, coll, '<d:getetag/><d:resourcetype/>', 1)).text)
      .filter((r) => r.ok && !/<(?:[\w.-]+:)?collection(?=[\s/>])/i.test(xfirst(r.raw, 'resourcetype') || '') && /\.ics$/i.test(r.href));
    const old = ctx.state.etags || {};
    const now = {};
    const changed = [];
    for (const r of list) {
      const href = new URL(r.href, coll).pathname;
      now[href] = xdecode(xfirst(r.raw, 'getetag'));
      if (full || old[href] !== now[href]) changed.push(href);
    }
    for (const href of Object.keys(old)) {
      if (href in now) continue;
      // L'elenco può essere incompleto: per un evento nato in Raptor si chiede proprio quello.
      for (const m of ctx.mapsUnder(href)) if (m.origin === 'raptor') await ctx.refresh(m); else ctx.removeMap(m);
    }
    let missing = false;
    for (let i = 0; i < changed.length; i += 50) {
      const batch = changed.slice(i, i + 50), got = new Set();
      const res = await dav(ctx, 'REPORT', coll, { depth: 1, body: `<?xml version="1.0" encoding="utf-8"?><c:calendar-multiget ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop>${batch.map((h) => `<d:href>${xesc(h)}</d:href>`).join('')}</c:calendar-multiget>` });
      for (const r of listing(res.text)) {
        const href = new URL(r.href, coll).pathname;
        const data = xdecode(xfirst(r.raw, 'calendar-data'));
        if (!data) continue;
        got.add(href);
        let items;
        try { items = parseObject(href, data, xdecode(xfirst(r.raw, 'getetag')) || now[href], ctx); } catch (err) { console.warn('[calendari] caldav: oggetto non letto', href, err.message); continue; }
        const keep = new Set(items.map((x) => x.rid));
        for (const it of items) ctx.upsertItem(it);
        // Le volte di una serie si tolgono solo se c'è la serie che le sostituisce.
        const whole = items.find((x) => x.rid === href && !x.cancelled);
        if (whole && !ctx.mapByRemote(href)) continue;
        for (const m of ctx.mapsUnder(href)) if (!keep.has(m.remote_id)) ctx.removeMap(m);
      }
      // Saltato dal server (occupato, errore passeggero): non è letto, si richiede al prossimo giro.
      for (const href of batch) if (!got.has(href)) { now[href] = old[href] ?? ''; missing = true; }
    }
    ctx.saveState({ etags: now, tag: missing ? '' : tag, ...(full ? { fullAt: today } : {}) });
  },

  async get(ctx, rid) {
    const href = hrefOf(rid);
    let res;
    try { res = await dav(ctx, 'GET', abs(ctx.state.collection, href)); } catch (err) { if (err.status === 404 || err.status === 410) return null; throw err; }
    return parseObject(href, res.text, etagOf(res), ctx).find((x) => x.rid === rid) || null;
  },
  calendar: (ctx) => ctx.state.collection,
  async list(ctx) {
    return (await discover(ctx, ctx.state.collection, true)).map((c) => ({ id: slash(c.url), name: c.name, color: c.color, readonly: c.readonly, main: slash(c.url) === ctx.state.collection,
      ...(slash(c.url) === ctx.state.collection && { invites: module.exports.invites(ctx) }) }));
  },
  stateFor: (c) => ({ collection: c.id, calName: c.name }),
  async learn(ctx) { ctx.saveState(await identity(ctx)); },
  invites: (ctx) => (!ctx.state.me?.length ? 0 : ctx.state.schedule ? 2 : 1),
  async respond(ctx, m, response, all) {
    const date = !all && m.remote_id.includes('#') ? m.remote_id.split('#')[1] : null;
    let found = false;
    await rewrite(ctx, hrefOf(m.remote_id), (cal) => {
      for (const ev of date ? [overrideOf(cal, date).target].filter(Boolean) : cal.getAllSubcomponents('vevent')) {
        for (const p of ev.getAllProperties('attendee')) {
          if (!isMe(ctx, emailOf(p))) continue;
          p.setParameter('partstat', PARTSTAT[response]);
          p.removeParameter('rsvp');
          found = true;
        }
      }
      return found;
    });
    if (!found) throw new HttpError(409, 'CalDAV: non risulti fra gli invitati');
    return { series: !!date };
  },
  canRepeat: (rid) => !rid.includes('#'),
  // L'indirizzo della copia viene dall'id: basta guardare se c'è già.
  find: (ctx, eventId) => module.exports.get(ctx, ownHref(ctx, eventId)),
  async create(ctx, e) {
    const href = ownHref(ctx, e.id);
    const res = await ctx.http(abs(ctx.state.collection, href), { once: true, method: 'PUT', body: newObject(e, ctx), headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'If-None-Match': '*' } });
    if (!res.ok) throw new HttpError(res.status, `CalDAV: PUT → HTTP ${res.status}`);
    rememberEtag(ctx, href, etagOf(res) || undefined);
    return { rid: href, etag: etagOf(res) };
  },
  async update(ctx, m, e, changed, before = {}) {
    const href = hrefOf(m.remote_id);
    const bump = !M.isGuest(e) && changed.some((k) => !['remind', 'remind_offset', 'busy'].includes(k));
    let others = false;
    const date = m.remote_id.includes('#') ? m.remote_id.split('#')[1] : null;
    const series = !date && !!m.series;
    const done = await rewrite(ctx, href, (cal) => {
      // Una volta di una serie complessa: diventa un'eccezione, con tutti i campi.
      const { target, isNew } = date ? overrideOf(cal, date) : { target: masterOf(cal) };
      if (!target) return false;
      if (isNew) changed = null;
      // Comincia ora a ripetersi: l'inizio si riscrive col fuso, o in UTC si sposterebbe con l'ora legale.
      if (changed?.includes('repeat') && series && M.isRepeat(e.repeat) && !target.hasProperty('rrule')) changed = [...changed, 'start_date'];
      const keepDates = new Set(cal.getAllSubcomponents('vevent').filter((v) => v.hasProperty('recurrence-id')).map((v) => tdate(v.getFirstPropertyValue('recurrence-id'))));
      const lines = eventLines(e, { changed, series, keepDates });
      const mine = m.keepRule && (!changed || changed.some((k) => /^(repeat|skip|start_|end_)/.test(k))) && target.getFirstProperty('rrule');
      if (mine) {
        lines.rrule = [m.keepRule(mine.toICALString())];
        lines.exdate = exdateLines(e, keepDates);
      }
      applyLines(target, lines, bump);
      if (changed?.includes('attendees')) others = setAttendees(target, e, ctx, before.attendees);
      ensureTimezone(cal);
      return true;
    });
    if (!others) return done;
    rememberEtag(ctx, href, undefined); // al prossimo giro si rilegge
    return { etag: null };
  },
  async remove(ctx, m) {
    const href = hrefOf(m.remote_id);
    if (m.remote_id.includes('#')) {
      // Una volta sola: la serie la salta.
      const date = m.remote_id.split('#')[1];
      try {
        await rewrite(ctx, href, (cal) => {
          const master = masterOf(cal);
          const o = findOverride(cal, date);
          if (o) cal.removeSubcomponent(o);
          if (master) addExdate(master, date);
          return !!(o || master);
        });
      } catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
      return;
    }
    const res = await ctx.http(abs(ctx.state.collection, href), { method: 'DELETE' });
    if (!res.ok && res.status !== 404 && res.status !== 410) throw new HttpError(res.status, `CalDAV: DELETE → HTTP ${res.status}`);
    rememberEtag(ctx, href, undefined);
  },
  rete, protocol, httpOk, budget, spend,
  _internal: { eventLines, parseObject, newObject, responses },
};
