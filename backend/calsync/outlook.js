// Connettore Outlook / Microsoft 365 (Microsoft Graph).
// Attivo se nel .env ci sono MS_TENANT_ID, MS_CLIENT_ID e MS_CLIENT_SECRET.
//
// Le novità si leggono con la delta query su calendarView: le serie di Outlook
// arrivano già espanse (ogni volta è un evento a sé in Raptor), così eccezioni
// e ricorrenze complesse restano giuste. Le serie nate in Raptor restano serie
// in Outlook e si rileggono intere quando cambiano.
const M = require('../public/js/model.js');
const { TZ, localStamp, span, fieldsFromSpan, HttpError, simpleOf, richOf } = require('./common');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access openid email Calendars.ReadWrite User.Read';
const PAST_DAYS = 30, FUTURE_DAYS = 400, WINDOW_RESET_DAYS = 7;
const PREFER = `outlook.timezone="${TZ}", outlook.body-content-type="text"`;

const cfg = () => ({ tenant: (process.env.MS_TENANT_ID || '').trim(), clientId: (process.env.MS_CLIENT_ID || '').trim(), secret: process.env.MS_CLIENT_SECRET || '' });
const authBase = () => `https://login.microsoftonline.com/${encodeURIComponent(cfg().tenant)}/oauth2/v2.0`;

// Il segno delle copie nate in Raptor: una proprietà estesa col nostro nome.
const MARK = 'String {6f0c1d5e-2b7a-4c39-9e41-8d5a3f7b2c10} Name RaptorEvent';
const marked = (mark) => ({ singleValueExtendedProperties: [{ id: MARK, value: mark }] });

async function graph(ctx, method, path, body, prefer, opts) {
  const res = await ctx.http(path.startsWith('https://') ? path : GRAPH + path, {
    ...opts, method, body: body ? JSON.stringify(body) : undefined,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(prefer ? { Prefer: prefer } : {}) },
  });
  if (!res.ok) {
    let j = null; try { j = res.json(); } catch {}
    throw new HttpError(res.status, `Outlook: ${j?.error?.message || 'HTTP ' + res.status}`, j?.error?.code);
  }
  return res.status === 204 ? null : res.json();
}
const calBase = () => (process.env.MS_CALENDAR_ID ? `/me/calendars/${encodeURIComponent(process.env.MS_CALENDAR_ID)}` : '/me');
const evPath = (id) => `/me/events/${encodeURIComponent(id)}`;

// ── Conversioni ──────────────────────────────────────────────
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
const DOW = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
function recurrenceOf(e) {
  if (!M.isRepeat(e.repeat)) return null;
  const simple = simpleOf(e);
  if (!simple) return null;
  const { n, unit } = simple;
  const d = M.parseYmd(e.start_date);
  const p = { interval: n, firstDayOfWeek: 'monday' };
  if (unit === 'day') p.type = 'daily';
  else if (unit === 'weekdays') Object.assign(p, { type: 'weekly', daysOfWeek: WEEKDAYS });
  else if (unit === 'week') Object.assign(p, { type: 'weekly', daysOfWeek: [DOW[d.getDay()]] });
  else if (unit === 'month') Object.assign(p, { type: 'absoluteMonthly', dayOfMonth: d.getDate() });
  else Object.assign(p, { type: 'absoluteYearly', dayOfMonth: d.getDate(), month: d.getMonth() + 1 });
  return { pattern: p, range: { type: 'noEnd', startDate: e.start_date, recurrenceTimeZone: TZ } };
}
function repeatFrom(rec) {
  const p = rec?.pattern;
  if (!p || (rec.range && rec.range.type !== 'noEnd')) return null;
  const n = Number(p.interval) || 1;
  const every = (unit, simple) => (n === 1 ? simple : `every:${n}:${unit}`);
  const days = (p.daysOfWeek || []).map((x) => String(x).toLowerCase());
  if (p.type === 'daily') return every('day', 'daily');
  if (p.type === 'weekly' && n === 1 && days.length === 5 && WEEKDAYS.every((x) => days.includes(x))) return 'weekdays';
  if (p.type === 'weekly' && days.length === 1) return every('week', 'weekly');
  if (p.type === 'absoluteMonthly') return every('month', 'monthly');
  if (p.type === 'absoluteYearly') return every('year', 'yearly');
  return null;
}

function toGraph(e, { recurrence = true } = {}) {
  const out = { subject: e.title || 'Evento', body: { contentType: 'text', content: e.notes || '' }, location: { displayName: e.location || '' } };
  if (e.start_time) {
    const sp = span(e);
    Object.assign(out, { isAllDay: false, start: { dateTime: localStamp(sp.start), timeZone: TZ }, end: { dateTime: localStamp(sp.end), timeZone: TZ } });
  } else {
    Object.assign(out, { isAllDay: true, start: { dateTime: `${e.start_date}T00:00:00`, timeZone: TZ }, end: { dateTime: `${M.addDays(M.evEnd(e), 1)}T00:00:00`, timeZone: TZ } });
  }
  const on = !!e.remind && e.remind !== 'none';
  out.isReminderOn = on;
  if (on) out.reminderMinutesBeforeStart = Number(e.remind_offset) || 0;
  if (recurrence) out.recurrence = recurrenceOf(e);
  return out;
}

// Ora locale da un dateTimeTimeZone (di solito già nel fuso chiesto; se arriva in UTC si converte).
function msOf(dt) {
  const s = String(dt?.dateTime || '').slice(0, 19);
  if (!s) return null;
  if (!dt.timeZone || /^(UTC|Etc\/UTC|Coordinated Universal Time)$/i.test(dt.timeZone)) return Date.parse(s + 'Z');
  const [d, t] = s.split('T');
  const x = M.parseYmd(d); const [h, mi] = t.split(':').map(Number); x.setHours(h, mi, 0, 0);
  return x.getTime();
}
function fromGraph(o) {
  const f = { title: String(o.subject || '').trim() || '(senza titolo)', notes: String(o.body?.content || '').replace(/\r\n/g, '\n').trim(), location: o.location?.displayName || '' };
  if (o.isAllDay) {
    const sd = String(o.start?.dateTime || '').slice(0, 10), ed = String(o.end?.dateTime || '').slice(0, 10);
    const last = ed ? M.addDays(ed, -1) : sd;
    Object.assign(f, { start_date: sd, start_time: null, end_date: last > sd ? last : null, end_time: null });
  } else {
    const a = msOf(o.start);
    Object.assign(f, fieldsFromSpan(a, msOf(o.end) ?? a, false));
  }
  f.remind = o.isReminderOn ? 'notify' : 'none';
  f.remind_offset = o.isReminderOn ? Number(o.reminderMinutesBeforeStart) || 0 : 0;
  return f;
}
function itemOf(o) {
  const fields = fromGraph(o);
  const series = o.type === 'seriesMaster';
  if (series) { const rep = repeatFrom(o.recurrence); if (rep) fields.repeat = rep; }
  return { rid: o.id, etag: o.changeKey || null, modifiedAt: Date.parse(o.lastModifiedDateTime) || 0, cancelled: !!o.isCancelled, series, fields };
}

// Giorni saltati in Raptor: in Outlook si cancella quella volta della serie.
// Mezzanotte locale con il suo scarto: senza, Graph la legge in UTC.
const midnight = (d) => {
  const min = -M.parseYmd(d).getTimezoneOffset(), p = (n) => String(n).padStart(2, '0'), a = Math.abs(min);
  return encodeURIComponent(`${d}T00:00:00${min < 0 ? '-' : '+'}${p(Math.floor(a / 60))}:${p(a % 60)}`);
};
async function applySkips(ctx, masterId, skip, prevSkip = '') {
  const before = new Set(String(prevSkip || '').split(',').filter(Boolean));
  for (const d of String(skip || '').split(',').filter(Boolean)) {
    if (before.has(d) || d < M.addDays(M.today(), -PAST_DAYS)) continue;
    const r = await graph(ctx, 'GET', `${evPath(masterId)}/instances?startDateTime=${midnight(d)}&endDateTime=${midnight(M.addDays(d, 1))}&$select=id,start,type,originalStart,isAllDay`, null, PREFER);
    for (const o of r?.value || []) {
      if (M.ymd(new Date(msOf(o.start))) !== d) continue;
      // Una volta di un altro giorno, spostata qui a mano: non è quella saltata.
      if (o.type === 'exception' && o.originalStart && (o.isAllDay ? o.originalStart.slice(0, 10) : M.ymd(new Date(Date.parse(o.originalStart)))) !== d) continue;
      try { await graph(ctx, 'DELETE', evPath(o.id)); } catch (err) { if (err.status !== 404) throw err; }
    }
  }
}

module.exports = {
  id: 'outlook',
  label: 'Outlook (Microsoft 365)',
  hint: 'Riunioni e appuntamenti di Outlook in Raptor, e gli eventi di Raptor in Outlook.',
  enabled: () => { const c = cfg(); return !!(c.tenant && c.clientId && c.secret); },
  pollMs: () => Math.max(60, Number(process.env.OUTLOOK_POLL_SECONDS) || 180) * 1000,
  oauth: {
    authorizeUrl({ redirectUri, state, challenge }) {
      const u = new URL(authBase() + '/authorize');
      u.search = new URLSearchParams({ client_id: cfg().clientId, response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: SCOPE, state,
        code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' }).toString();
      return u.toString();
    },
    exchange: ({ code, redirectUri, verifier }, post) => post(authBase() + '/token', { client_id: cfg().clientId, client_secret: cfg().secret, scope: SCOPE,
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
    refresh: (rt, post) => post(authBase() + '/token', { client_id: cfg().clientId, client_secret: cfg().secret, scope: SCOPE, grant_type: 'refresh_token', refresh_token: rt }),
  },
  async authHeaders(ctx) { return { Authorization: 'Bearer ' + await ctx.token(), Accept: 'application/json', Prefer: PREFER }; },
  async account(ctx) { const me = await graph(ctx, 'GET', '/me?$select=mail,userPrincipalName'); return me?.mail || me?.userPrincipalName || ''; },

  async pull(ctx) {
    const today = M.today();
    let url = ctx.state.deltaLink;
    let full = null;
    if (!url || !ctx.state.windowStart || ctx.state.windowStart < M.addDays(today, -PAST_DAYS - WINDOW_RESET_DAYS)) {
      full = { start: M.addDays(today, -PAST_DAYS), end: M.addDays(today, FUTURE_DAYS), seen: new Set() };
      url = `${GRAPH}${calBase()}/calendarView/delta?startDateTime=${full.start}T00:00:00&endDateTime=${full.end}T00:00:00`;
    }
    const masters = new Set();
    let unknownRemoved = false;
    for (let page = 0; url && page < 1000; page++) {
      let j;
      try { j = await graph(ctx, 'GET', url, null, `odata.maxpagesize=100, ${PREFER}`); } catch (err) {
        // Delta scaduto o non valido: si riparte da capo.
        if (!full && (err.status === 410 || err.status === 400)) { ctx.saveState({ deltaLink: null }); return module.exports.pull(ctx); }
        throw err;
      }
      for (const o of j.value || []) {
        if (o['@removed']) {
          const m = ctx.mapByRemote(o.id);
          if (!m) unknownRemoved = true;
          else if (!m.series) await ctx.refresh(m); // cancellato, o solo spostato lontano?
          continue;
        }
        if (full) full.seen.add(o.id);
        if (o.seriesMasterId && (o.type === 'occurrence' || o.type === 'exception')) {
          const mm = ctx.mapByRemote(o.seriesMasterId);
          if (mm && mm.origin === 'raptor') { masters.add(o.seriesMasterId); continue; }
        }
        ctx.upsertItem(itemOf(o));
      }
      if (j['@odata.deltaLink']) { ctx.saveState({ deltaLink: j['@odata.deltaLink'], ...(full ? { windowStart: full.start } : {}) }); break; }
      url = j['@odata.nextLink'];
    }
    if (full) await ctx.reconcile(full.seen, full.start, full.end);
    else if (masters.size || unknownRemoved) {
      for (const m of ctx.mapsOf('raptor')) if (m.series && (unknownRemoved || masters.has(m.remote_id))) await ctx.refresh(m);
    }
  },

  async get(ctx, rid) {
    try { return itemOf(await graph(ctx, 'GET', evPath(rid), null, PREFER)); } catch (err) { if (err.status === 404) return null; throw err; }
  },
  calendar: () => process.env.MS_CALENDAR_ID || 'me',
  async find(ctx, eventId, mark) {
    const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${MARK}' and ep/value eq '${mark}')`;
    // Il filtro vale per tutta la casella, non per un calendario solo: una copia
    // può essere rimasta in quello che si usava prima.
    const found = (await graph(ctx, 'GET', `/me/events?$filter=${encodeURIComponent(filter)}&$top=10`, null, PREFER))?.value || [];
    const want = process.env.MS_CALENDAR_ID;
    for (const o of found) {
      if (o.type === 'occurrence' || o.type === 'exception') continue;
      const c = await graph(ctx, 'GET', `${evPath(o.id)}/calendar?$select=id,isDefaultCalendar`);
      if (want ? c?.id === want : c?.isDefaultCalendar !== false) return itemOf(o);
    }
    return null;
  },
  async mark(ctx, m, mark) {
    // Gli id valgono in tutta la casella: se non c'è, è eliminato.
    try { return itemOf(await graph(ctx, 'PATCH', evPath(m.remote_id), marked(mark), PREFER)); } catch (err) { throw err.status === 404 ? new HttpError(410, err.message) : err; }
  },
  async create(ctx, e, mark) {
    const body = { ...toGraph(e), ...marked(mark) };
    if (!body.recurrence) delete body.recurrence;
    const o = await graph(ctx, 'POST', `${calBase()}/events`, body, PREFER, { once: true });
    if (body.recurrence && e.skip) await applySkips(ctx, o.id, e.skip);
    return { rid: o.id, etag: o.changeKey || null };
  },
  async update(ctx, m, e, changed, before) {
    const series = m.origin === 'raptor' && (M.isRepeat(e.repeat) || m.series);
    const want = toGraph(e, { recurrence: series });
    const patch = {};
    const has = (...k) => k.some((x) => changed.includes(x));
    if (has('title')) patch.subject = want.subject;
    if (has('notes')) patch.body = want.body;
    if (has('location')) patch.location = want.location;
    if (has('start_date', 'start_time', 'end_date', 'end_time')) Object.assign(patch, { start: want.start, end: want.end, isAllDay: want.isAllDay });
    if (has('remind', 'remind_offset')) { patch.isReminderOn = want.isReminderOn; if (want.isReminderOn) patch.reminderMinutesBeforeStart = want.reminderMinutesBeforeStart; }
    // La ripetizione dipende dal giorno d'inizio (giorno della settimana, del mese).
    if (series && !richOf(e) && (has('repeat') || patch.start)) patch.recurrence = want.recurrence;
    let etag;
    if (Object.keys(patch).length) etag = (await graph(ctx, 'PATCH', evPath(m.remote_id), patch, PREFER))?.changeKey || null;
    if (series && M.isRepeat(e.repeat) && has('skip')) await applySkips(ctx, m.remote_id, e.skip, before.skip);
    return { etag };
  },
  async remove(ctx, m) {
    try { await graph(ctx, 'DELETE', evPath(m.remote_id)); } catch (err) { if (err.status !== 404) throw err; }
  },
  _internal: { toGraph, fromGraph, recurrenceOf, repeatFrom },
};
