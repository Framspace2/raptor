// Connettore CalDAV (iCloud, Nextcloud, Fastmail, Synology, Radicale…).
// Attivo se nel .env c'è CALDAV_ENABLED=true: ogni utente inserisce indirizzo,
// utente e password (per iCloud una password specifica per app).
//
// Ogni oggetto .ics del calendario è un evento di Raptor. Le serie che Raptor
// sa ripetere restano serie (EXDATE = giorni saltati, le volte modificate sono
// eventi a sé); quelle più complesse arrivano una volta per volta.
const ICAL = require('ical.js');
const M = require('../public/js/model.js');
const { guard, safeFetch } = require('../reti');
const { TZ, localMs, span, fieldsFromSpan, rruleOf, repeatFromRRule, otherClock, HttpError, pad } = require('./common');
const { vtimezone } = require('../vtimezone');

// L'indirizzo lo scrive l'utente, e il server risponde con altri indirizzi: si
// controllano tutti (docs/adr/0013-caldav-in-rete-privata.md). L'errore non ha
// uno `status`: con un 4xx pushChanges salterebbe l'evento invece di riprovare.
const httpOk = () => process.env.CALDAV_ALLOW_HTTP === 'true';
const rete = guard(() => process.env.CALDAV_ALLOW_PRIVATE === 'true', 'Il calendario è nella rete interna: chi gestisce Raptor può permetterlo con CALDAV_ALLOW_PRIVATE=true nel file .env');
const protocol = (u) => { if (u.protocol !== 'https:' && !(u.protocol === 'http:' && httpOk())) throw new Error('Il server CalDAV rimanda a un indirizzo non https://'); };

const PAST_DAYS = 30, FUTURE_DAYS = 400, FULL_EVERY_DAYS = 7;
const NS = 'xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/"';

// ── XML minimo (risposte multistatus di WebDAV) ──────────────
const tagRe = (name) => new RegExp(`<(?:[\\w.-]+:)?${name}(?=[\\s/>])[^>]*?(?:/>|>([\\s\\S]*?)</(?:[\\w.-]+:)?${name}>)`, 'gi');
const xall = (xml, name) => [...String(xml || '').matchAll(tagRe(name))].map((m) => m[1] ?? '');
const xfirst = (xml, name) => xall(xml, name)[0];
const xdecode = (s) => String(s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16))).replace(/&amp;/g, '&').trim();
const responses = (xml) => xall(xml, 'response').map((r) => ({ raw: r, href: xdecode(xfirst(r, 'href')), ok: !/<(?:[\w.-]+:)?status>[^<]*\s(404|403|410)\s/i.test(r) || /\s200\s/.test(r) }));
const xesc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function dav(ctx, method, url, { body, depth, headers = {} } = {}) {
  const res = await ctx.http(url, { method, body, headers: { ...(body ? { 'Content-Type': method === 'PUT' ? 'text/calendar; charset=utf-8' : 'application/xml; charset=utf-8' } : {}), ...(depth != null ? { Depth: String(depth) } : {}), ...headers } });
  if (!res.ok && res.status !== 207) throw new HttpError(res.status, `CalDAV: ${method} ${new URL(url).pathname} → HTTP ${res.status}`);
  return res;
}
const propfind = (ctx, url, props, depth = 0) => dav(ctx, 'PROPFIND', url, { depth, body: `<?xml version="1.0" encoding="utf-8"?><d:propfind ${NS}><d:prop>${props}</d:prop></d:propfind>` });
const abs = (base, href) => new URL(href, base).toString();

// ── Ore ──────────────────────────────────────────────────────
// Ora «da orologio» in un fuso IANA → ms. Fuso sconosciuto: quello del server.
function wallMs(y, mo, d, h, mi, s, tz) {
  if (!tz || tz === TZ) { const x = new Date(y, mo - 1, d, h, mi, s); return x.getTime(); }
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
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
  return wallMs(t.year, t.month, t.day, t.hour, t.minute, t.second, t.timezone || (t.zone && t.zone.tzid !== 'floating' ? t.zone.tzid : null));
}
const tdate = (t) => (t.isDate ? `${t.year}-${pad(t.month)}-${pad(t.day)}` : M.ymd(new Date(tms(t))));

// Con il fuso scritto nel file una serie resta alla sua ora locale.
const useTzid = !!vtimezone();
const compact = (d) => d.replace(/-/g, '');
const utcStamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const localCompact = (ms) => { const d = new Date(ms); return `${compact(M.ymd(d))}T${pad(d.getHours())}${pad(d.getMinutes())}00`; };
const timeProp = (name, ms, allDay, date) => (allDay ? `${name};VALUE=DATE:${compact(date)}` : useTzid ? `${name};TZID=${TZ}:${localCompact(ms)}` : `${name}:${utcStamp(ms)}`);
const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

const exdateLines = (e, keepDates) => String(e.skip || '').split(',').filter((d) => d && !keepDates.has(d))
  .map((d) => (e.start_time ? timeProp('EXDATE', localMs(d, e.start_time), false) : `EXDATE;VALUE=DATE:${compact(d)}`));
// Proprietà di tempo, testo e promemoria di un VEVENT dai campi di Raptor.
function eventLines(e, { changed = null, series = false, keepDates = new Set() } = {}) {
  const want = (...k) => !changed || k.some((x) => changed.includes(x));
  const out = {};
  if (want('title')) out.summary = [`SUMMARY:${esc(e.title || 'Evento')}`];
  if (want('notes')) out.description = e.notes ? [`DESCRIPTION:${esc(e.notes)}`] : [];
  if (want('location')) out.location = e.location ? [`LOCATION:${esc(e.location)}`] : [];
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
function applyLines(vevent, lines) {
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
  const seq = Number(vevent.getFirstPropertyValue('sequence')) || 0;
  vevent.updatePropertyWithValue('sequence', seq + 1);
}
function ensureTimezone(cal) {
  if (!useTzid || cal.getAllSubcomponents('vtimezone').some((z) => z.getFirstPropertyValue('tzid') === TZ)) return;
  const vtz = new ICAL.Component(ICAL.parse(vtimezone().join('\r\n')));
  const first = cal.getFirstSubcomponent('vevent');
  cal.addSubcomponent(vtz);
  // VTIMEZONE prima degli eventi, per i server più pignoli.
  if (first) { cal.removeSubcomponent(first); cal.addSubcomponent(first); }
}

// ── Lettura di un oggetto .ics → elementi per il motore ──────
function fieldsOf(ev, startT, endT) {
  const f = { title: String(ev.getFirstPropertyValue('summary') || '').trim() || '(senza titolo)', notes: String(ev.getFirstPropertyValue('description') || '').trim(), location: String(ev.getFirstPropertyValue('location') || '') };
  const allDay = !!startT.isDate;
  let endMs;
  if (endT) endMs = tms(endT);
  else {
    const dur = ev.getFirstPropertyValue('duration');
    endMs = tms(startT) + (dur ? dur.toSeconds() * 1000 : allDay ? 86400000 : 0);
  }
  Object.assign(f, fieldsFromSpan(tms(startT), endMs, allDay));
  let min = null;
  for (const a of ev.getAllSubcomponents('valarm')) {
    const tr = a.getFirstPropertyValue('trigger');
    if (tr && typeof tr.toSeconds === 'function' && tr.toSeconds() <= 0) { const v = Math.round(-tr.toSeconds() / 60); min = min == null ? v : Math.min(min, v); }
  }
  f.remind = min == null ? 'none' : 'notify';
  f.remind_offset = min ?? 0;
  return f;
}
const modOf = (ev) => { const t = ev.getFirstPropertyValue('last-modified') || ev.getFirstPropertyValue('dtstamp'); return t ? tms(t) : 0; };
const cancelledOf = (ev) => String(ev.getFirstPropertyValue('status') || '').toUpperCase() === 'CANCELLED';

// ctx: gli abbinamenti che ci sono già (known, keeps); senza, si legge e basta.
function parseObject(href, ics, etag, ctx = null) {
  const cal = new ICAL.Component(ICAL.parse(ics));
  const vevents = cal.getAllSubcomponents('vevent');
  const master = vevents.find((v) => !v.hasProperty('recurrence-id'));
  const overrides = vevents.filter((v) => v.hasProperty('recurrence-id'));
  const items = [];
  const single = (ev, rid) => items.push({ rid, etag, modifiedAt: modOf(ev), cancelled: cancelledOf(ev), series: false, fields: fieldsOf(ev, ev.getFirstPropertyValue('dtstart'), ev.getFirstPropertyValue('dtend')) });
  if (!master) { for (const o of overrides) single(o, `${href}#${tdate(o.getFirstPropertyValue('recurrence-id'))}`); return items; }
  const rrules = master.getAllProperties('rrule');
  // Le copie nate in Raptor hanno il suo id nell'UID (newObject).
  const own = /^(.+)@raptor$/.exec(String(master.getFirstPropertyValue('uid') || ''));
  const mark = own ? ':' + own[1] : null;
  if (!rrules.length && !master.hasProperty('rdate')) { single(master, href); items[0].mark = mark; return items; }
  const startT = master.getFirstPropertyValue('dtstart');
  const base = fieldsOf(master, startT, master.getFirstPropertyValue('dtend'));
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
  for (let n = 0, next; (next = it.next()) && n < 20000; n++) {
    const det = event.getOccurrenceDetails(next);
    // Senza un VTIMEZONE nel file le volte calcolate perdono il fuso dell'inizio.
    if (zone) for (const t of [det.startDate, det.endDate, det.recurrenceId]) if (!t.isDate && !t.timezone && (!t.zone || t.zone.tzid === 'floating')) t.timezone = zone;
    const s = tms(det.startDate);
    if (s > to) break;
    if (tms(det.endDate) < from) continue;
    const ev = det.item.component;
    if (cancelledOf(ev)) continue;
    items.push({ rid: `${href}#${tdate(det.recurrenceId)}`, etag, modifiedAt: modOf(ev), cancelled: false, series: false,
      fields: { ...fieldsOf(ev, det.startDate, det.endDate) } });
  }
  return items;
}

// ── Scrittura ────────────────────────────────────────────────
function newObject(e) {
  const sp = span(e);
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ranzaWARE//Raptor//IT', 'CALSCALE:GREGORIAN', ...(useTzid && e.start_time ? vtimezone() : []),
    'BEGIN:VEVENT', `UID:${e.id}@raptor`, `DTSTAMP:${utcStamp(Date.now())}`, timeProp('DTSTART', sp.start, !e.start_time, e.start_date), timeProp('DTEND', sp.end, !e.start_time, M.addDays(M.evEnd(e), 1)),
    `SUMMARY:${esc(e.title || 'Evento')}`];
  if (e.notes) lines.push(`DESCRIPTION:${esc(e.notes)}`);
  if (e.location) lines.push(`LOCATION:${esc(e.location)}`);
  const r = rruleOf(e);
  if (r) {
    lines.push(`RRULE:${r}`);
    for (const d of String(e.skip || '').split(',').filter(Boolean)) lines.push(e.start_time ? timeProp('EXDATE', localMs(d, e.start_time), false) : `EXDATE;VALUE=DATE:${compact(d)}`);
  }
  if (e.remind && e.remind !== 'none') lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Promemoria', `TRIGGER:-PT${Number(e.remind_offset) || 0}M`, 'END:VALARM');
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map((l) => (l.length > 74 ? l.match(/.{1,74}/g).join('\r\n ') : l)).join('\r\n') + '\r\n';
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
function addExdate(master, date) {
  const st = master.getFirstPropertyValue('dtstart');
  if (st.isDate) { master.addProperty(ICAL.Property.fromString(`EXDATE;VALUE=DATE:${compact(date)}`)); return; }
  const p = master.getFirstProperty('dtstart');
  const tzid = p.getParameter('tzid');
  const v = `${compact(date)}T${pad(st.hour)}${pad(st.minute)}${pad(st.second)}`;
  master.addProperty(ICAL.Property.fromString(tzid ? `EXDATE;TZID=${tzid}:${v}` : st.zone?.tzid === 'UTC' ? `EXDATE:${utcStamp(wallMs(+date.slice(0, 4), +date.slice(5, 7), +date.slice(8, 10), st.hour, st.minute, st.second, 'UTC'))}` : `EXDATE:${v}`));
}

// ── Collegamento ─────────────────────────────────────────────
async function discover(ctx, url) {
  const props = '<d:resourcetype/><d:displayname/><d:current-user-principal/><c:calendar-home-set/><c:supported-calendar-component-set/>';
  const isCal = (raw) => /<(?:[\w.-]+:)?calendar(?=[\s/>])/i.test(xfirst(raw, 'resourcetype') || '');
  const supportsEvents = (raw) => { const s = xfirst(raw, 'supported-calendar-component-set'); return !s || /name="VEVENT"/i.test(s); };
  let res;
  try { res = await propfind(ctx, url, props, 0); } catch (err) {
    if (err.status !== 404 && err.status !== 405) throw err;
    res = await propfind(ctx, abs(url, '/.well-known/caldav'), props, 0);
  }
  const me = responses(res.text)[0];
  if (me && isCal(me.raw)) return [{ url, name: xdecode(xfirst(me.raw, 'displayname')) || 'Calendario' }];
  let home = me && xdecode(xfirst(xfirst(me.raw, 'calendar-home-set') || '', 'href'));
  if (!home) {
    const principal = me && xdecode(xfirst(xfirst(me.raw, 'current-user-principal') || '', 'href'));
    if (!principal) throw new HttpError(400, 'Indirizzo CalDAV non riconosciuto');
    const pr = responses((await propfind(ctx, abs(url, principal), '<c:calendar-home-set/>', 0)).text)[0];
    home = pr && xdecode(xfirst(xfirst(pr.raw, 'calendar-home-set') || '', 'href'));
  }
  if (!home) throw new HttpError(400, 'Calendari non trovati su questo server');
  const list = responses((await propfind(ctx, abs(url, home), '<d:resourcetype/><d:displayname/><c:supported-calendar-component-set/>', 1)).text);
  return list.filter((r) => isCal(r.raw) && supportsEvents(r.raw)).map((r) => ({ url: abs(abs(url, home), r.href), name: xdecode(xfirst(r.raw, 'displayname')) || r.href }));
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
  enabled: () => process.env.CALDAV_ENABLED === 'true',
  fetch: safeFetch(rete, protocol),
  pollMs: () => Math.max(60, Number(process.env.CALDAV_POLL_SECONDS) || 180) * 1000,
  async authHeaders(ctx) { return { Authorization: 'Basic ' + Buffer.from(`${ctx.secret.username}:${ctx.secret.password}`).toString('base64') }; },
  async connect(input, makeCtx) {
    let url;
    try { url = new URL(String(input?.url || '').trim()); } catch { throw new HttpError(400, 'Indirizzo del server non valido'); }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && httpOk())) throw new HttpError(400, 'Serve un indirizzo https://');
    const secret = { username: String(input.username || '').trim(), password: String(input.password || '') };
    if (!secret.username || !secret.password) throw new HttpError(400, 'Servono utente e password');
    const ctx = makeCtx({ user_id: 0, provider: 'caldav', secret: null, state: null });
    ctx.secret = secret;
    let cals;
    try { cals = await discover(ctx, url.toString()); } catch (err) {
      throw new HttpError(400, err.status === 401 ? 'Utente o password non validi' : err.message === 'fetch failed' ? 'Server CalDAV non raggiungibile' : err.message);
    }
    const want = String(input.calendar || '').trim().toLowerCase();
    const cal = (want && cals.find((c) => c.name.toLowerCase() === want)) || cals[0];
    if (!cal) throw new HttpError(400, 'Nessun calendario di eventi su questo account');
    return { secret, state: { collection: cal.url.endsWith('/') ? cal.url : cal.url + '/', calName: cal.name, calendars: cals.map((c) => c.name) } };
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
    for (let i = 0; i < changed.length; i += 50) {
      const batch = changed.slice(i, i + 50);
      const res = await dav(ctx, 'REPORT', coll, { depth: 1, body: `<?xml version="1.0" encoding="utf-8"?><c:calendar-multiget ${NS}><d:prop><d:getetag/><c:calendar-data/></d:prop>${batch.map((h) => `<d:href>${xesc(h)}</d:href>`).join('')}</c:calendar-multiget>` });
      for (const r of listing(res.text)) {
        const href = new URL(r.href, coll).pathname;
        const data = xdecode(xfirst(r.raw, 'calendar-data'));
        if (!data) continue;
        let items;
        try { items = parseObject(href, data, xdecode(xfirst(r.raw, 'getetag')) || now[href], ctx); } catch (err) { console.warn('[calendari] caldav: oggetto non letto', href, err.message); continue; }
        const keep = new Set(items.map((x) => x.rid));
        for (const it of items) ctx.upsertItem(it);
        // Le volte di una serie si tolgono solo se c'è la serie che le sostituisce.
        const whole = items.find((x) => x.rid === href && !x.cancelled);
        if (whole && !ctx.mapByRemote(href)) continue;
        for (const m of ctx.mapsUnder(href)) if (!keep.has(m.remote_id)) ctx.removeMap(m);
      }
    }
    ctx.saveState({ etags: now, tag, ...(full ? { fullAt: today } : {}) });
  },

  async get(ctx, rid) {
    const href = hrefOf(rid);
    let res;
    try { res = await dav(ctx, 'GET', abs(ctx.state.collection, href)); } catch (err) { if (err.status === 404 || err.status === 410) return null; throw err; }
    return parseObject(href, res.text, etagOf(res), ctx).find((x) => x.rid === rid) || null;
  },
  calendar: (ctx) => ctx.state.collection,
  canRepeat: (rid) => !rid.includes('#'),
  // L'indirizzo della copia viene dall'id: basta guardare se c'è già.
  find: (ctx, eventId) => module.exports.get(ctx, ownHref(ctx, eventId)),
  async create(ctx, e) {
    const href = ownHref(ctx, e.id);
    const res = await ctx.http(abs(ctx.state.collection, href), { once: true, method: 'PUT', body: newObject(e), headers: { 'Content-Type': 'text/calendar; charset=utf-8', 'If-None-Match': '*' } });
    if (!res.ok) throw new HttpError(res.status, `CalDAV: PUT → HTTP ${res.status}`);
    rememberEtag(ctx, href, etagOf(res) || undefined);
    return { rid: href, etag: etagOf(res) };
  },
  async update(ctx, m, e, changed) {
    const href = hrefOf(m.remote_id);
    const date = m.remote_id.includes('#') ? m.remote_id.split('#')[1] : null;
    const series = !date && !!m.series;
    return rewrite(ctx, href, (cal) => {
      const master = masterOf(cal);
      let target = date ? findOverride(cal, date) : master;
      if (date && !target) {
        // Una volta di una serie complessa: diventa un'eccezione (RECURRENCE-ID).
        if (!master) return false;
        target = new ICAL.Component(ICAL.parse(master.toString()));
        for (const k of ['rrule', 'rdate', 'exdate']) target.removeAllProperties(k);
        const st = master.getFirstPropertyValue('dtstart');
        const p = master.getFirstProperty('dtstart');
        const tzid = p.getParameter('tzid');
        target.addProperty(ICAL.Property.fromString(st.isDate ? `RECURRENCE-ID;VALUE=DATE:${compact(date)}` : `RECURRENCE-ID${tzid ? ';TZID=' + tzid : ''}:${compact(date)}T${pad(st.hour)}${pad(st.minute)}${pad(st.second)}${st.zone?.tzid === 'UTC' ? 'Z' : ''}`));
        cal.addSubcomponent(target);
        changed = null; // tutti i campi
      }
      if (!target) return false;
      // Comincia ora a ripetersi: l'inizio si riscrive col fuso, o in UTC si sposterebbe con l'ora legale.
      if (changed?.includes('repeat') && series && M.isRepeat(e.repeat) && !target.hasProperty('rrule')) changed = [...changed, 'start_date'];
      const keepDates = new Set(cal.getAllSubcomponents('vevent').filter((v) => v.hasProperty('recurrence-id')).map((v) => tdate(v.getFirstPropertyValue('recurrence-id'))));
      const lines = eventLines(e, { changed, series, keepDates });
      const mine = m.keepRule && (!changed || changed.some((k) => /^(repeat|skip|start_|end_)/.test(k))) && target.getFirstProperty('rrule');
      if (mine) {
        lines.rrule = [m.keepRule(mine.toICALString())];
        lines.exdate = exdateLines(e, keepDates);
      }
      applyLines(target, lines);
      ensureTimezone(cal);
      return true;
    });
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
  _internal: { eventLines, parseObject, newObject, responses, xfirst, wallMs, discover },
};
