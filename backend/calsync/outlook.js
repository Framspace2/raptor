// Connettore Outlook / Microsoft 365 (Microsoft Graph).
// Attivo con Tenant ID, Client ID e Client secret (chiavi.js).
//
// Le novità si leggono con la delta query su calendarView: le serie di Outlook
// arrivano già espanse (ogni volta è un evento a sé in Raptor), così eccezioni
// e ricorrenze complesse restano giuste. Le serie nate in Raptor restano serie
// in Outlook e si rileggono intere quando cambiano.
const M = require('../public/js/model.js');
const chiavi = require('./chiavi');
const { PAST_DAYS, FUTURE_DAYS, TZ, localStamp, span, fieldsFromSpan, hexColor, HttpError, ruleFor, repeatFromRRule, invited } = require('./common');

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'offline_access openid email Calendars.ReadWrite User.Read';
const WINDOW_RESET_DAYS = 7;
const PREFER = `outlook.timezone="${TZ}", outlook.body-content-type="text"`;

const cfg = () => chiavi.get('outlook');
const authBase = (tenant = cfg().tenant) => `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;
// Gli errori di Microsoft che dicono quale chiave è sbagliata.
const WRONG = [
  [/AADSTS(90002|900023)\b/, 'Microsoft non trova questo Tenant ID'],
  [/AADSTS700016\b/, 'Microsoft non trova questo Client ID nella tua organizzazione'],
  [/AADSTS7000112\b/, 'Questa applicazione è disattivata nella tua organizzazione'],
  [/AADSTS7000215\b/, 'Client secret sbagliato: serve la colonna «Value», non «Secret ID». Se l’hai appena creato, aspetta un minuto e riprova'],
  [/AADSTS7000222\b/, 'Questo Client secret è scaduto: creane uno nuovo'],
];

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
  return res.status === 204 || !res.text ? null : res.json();
}
// I colori con un nome; quelli scelti a mano arrivano in hexColor.
const COLORS = { lightBlue: '#4a90d9', lightGreen: '#4f9d69', lightOrange: '#d9822b', lightGray: '#7a8288', lightYellow: '#c9a227', lightTeal: '#2a9d8f', lightPink: '#d46a9f', lightBrown: '#8d6e63', lightRed: '#c94f4f' };
const calendarOf = (ctx) => ctx.link?.calendar || process.env.MS_CALENDAR_ID || null;
const calBase = (ctx) => (calendarOf(ctx) ? `/me/calendars/${encodeURIComponent(calendarOf(ctx))}` : '/me');
const evPath = (id) => `/me/events/${encodeURIComponent(id)}`;

// ── Conversioni ──────────────────────────────────────────────
// Il modello di Graph è più povero di una RRULE, ma le forme di Raptor ci stanno
// tutte: un giorno che il mese non ha vale l'ultimo del mese (lo dice la guida
// di Exchange, DayOfMonth), come in Raptor. La fine è compresa in tutti e due.
const DOW = { MO: 'monday', TU: 'tuesday', WE: 'wednesday', TH: 'thursday', FR: 'friday', SA: 'saturday', SU: 'sunday' };
const CODE = Object.fromEntries(Object.entries(DOW).map(([k, v]) => [v, k]));
const INDEX = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', '-1': 'last' };
const monthLength = (month) => (month === 2 ? 29 : [4, 6, 9, 11].includes(month) ? 30 : 31);
function recurrenceOf(e) {
  const rule = ruleFor(e);
  if (!rule) return null;
  const p = { interval: rule.n }, [day] = rule.days, month = rule.months[0];
  if (rule.freq === 'DAILY') p.type = 'daily';
  else if (rule.freq === 'WEEKLY') Object.assign(p, { type: 'weekly', daysOfWeek: rule.days.map((x) => DOW[x.d]), firstDayOfWeek: 'monday' });
  else {
    const yearly = rule.freq === 'YEARLY';
    if (day) Object.assign(p, { type: yearly ? 'relativeYearly' : 'relativeMonthly', daysOfWeek: [DOW[day.d]], index: INDEX[day.n] });
    // «Il 31 o l'ultimo» è salvato con tutti i giorni possibili: conta il più alto.
    else Object.assign(p, { type: yearly ? 'absoluteYearly' : 'absoluteMonthly', dayOfMonth: rule.mdays[0] === -1 ? monthLength(month) : rule.mdays.at(-1) });
    if (yearly) p.month = month;
  }
  return { pattern: p, range: { ...(rule.until ? { type: 'endDate', endDate: rule.until } : { type: 'noEnd' }), startDate: e.start_date, recurrenceTimeZone: TZ } };
}
// Ripetizione di Graph → Raptor, o null se Raptor non la sa calcolare. start: YYYY-MM-DD.
function repeatFrom(rec, start, known) {
  const p = rec?.pattern, type = rec?.range?.type || 'noEnd';
  if (!p || !['noEnd', 'endDate'].includes(type)) return null;
  const days = (p.daysOfWeek || []).map((x) => CODE[String(x).toLowerCase()]), month = Number(p.month);
  const nth = Object.keys(INDEX).find((k) => INDEX[k] === String(p.index || 'first').toLowerCase());
  const monthDay = (max) => { const d = Math.min(Number(p.dayOfMonth), max); return max === 29 && d === 29 ? 'BYMONTHDAY=-1' : `BYMONTHDAY=${d}`; };
  const body = {
    daily: () => 'FREQ=DAILY',
    weekly: () => `FREQ=WEEKLY;BYDAY=${days};WKST=${CODE[String(p.firstDayOfWeek || 'sunday').toLowerCase()]}`,
    absoluteMonthly: () => `FREQ=MONTHLY;${M.monthDay(Number(p.dayOfMonth))}`,
    relativeMonthly: () => days.length === 1 && `FREQ=MONTHLY;BYDAY=${nth}${days[0]}`,
    absoluteYearly: () => `FREQ=YEARLY;BYMONTH=${month};${monthDay(monthLength(month))}`,
    relativeYearly: () => days.length === 1 && `FREQ=YEARLY;BYMONTH=${month};BYDAY=${nth}${days[0]}`,
  }[p.type]?.();
  if (!body) return null;
  const until = type === 'endDate' ? `;UNTIL=${String(rec.range.endDate).slice(0, 10).replace(/-/g, '')}` : '';
  return repeatFromRRule(`${body};INTERVAL=${Number(p.interval) || 1}${until}`, { start_date: start }, known);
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
  out.showAs = e.busy === 0 ? 'free' : 'busy';
  if (recurrence) out.recurrence = recurrenceOf(e);
  return out;
}
const REPLY = { accepted: 'accepted', tentativelyAccepted: 'tentative', declined: 'declined', organizer: 'accepted' };
// Graph non segna quale invitato è chi legge: lo si sa dall'account. Con un altro
// indirizzo (un alias) non si trova, ma la sua risposta è sempre in responseStatus.
function attendeesFrom(o, me) {
  const boss = String(o.organizer?.emailAddress?.address || '').toLowerCase(), mine = String(me || '').toLowerCase();
  const list = (o.attendees || []).map((a) => ({ email: a.emailAddress?.address, name: a.emailAddress?.name, response: REPLY[a.status?.response], optional: a.type === 'optional' }));
  if (!list.length && o.isOrganizer !== false) return [];
  if (!boss) return list;
  const at = (email) => list.find((a) => String(a.email).toLowerCase() === email);
  if (!at(boss)) list.unshift({ email: o.organizer.emailAddress.address, name: o.organizer.emailAddress.name });
  Object.assign(at(boss), { organizer: true, response: 'accepted' });
  if (o.isOrganizer) at(boss).self = true;
  else if (mine) {
    if (!at(mine)) list.push({ email: me });
    Object.assign(at(mine), { self: true, response: REPLY[o.responseStatus?.response] || 'needsAction' });
  }
  return list;
}
// Si toglie solo chi Raptor sapeva invitato (known).
const attendeesTo = (e, there = [], known = new Set()) => {
  const want = new Map(M.guestsOf(e).map((a) => [a.email.toLowerCase(), a])), key = (a) => String(a.emailAddress?.address).toLowerCase();
  const kept = there.filter((a) => want.has(key(a)) || !known.has(key(a)));
  for (const a of kept) want.delete(key(a));
  return [...kept.map(({ emailAddress, type }) => ({ emailAddress, type })), ...[...want.values()].map((a) => ({ emailAddress: { address: a.email, name: a.name || a.email }, type: a.optional ? 'optional' : 'required' }))];
};

// Ora locale da un dateTimeTimeZone (di solito già nel fuso chiesto; se arriva in UTC si converte).
function msOf(dt) {
  const s = String(dt?.dateTime || '').slice(0, 19);
  if (!s) return null;
  if (!dt.timeZone || /^(UTC|Etc\/UTC|Coordinated Universal Time)$/i.test(dt.timeZone)) return Date.parse(s + 'Z');
  const [d, t] = s.split('T');
  const x = M.parseYmd(d); const [h, mi] = t.split(':').map(Number); x.setHours(h, mi, 0, 0);
  return x.getTime();
}
function fromGraph(o, me) {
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
  f.busy = o.showAs === 'free' ? 0 : 1;
  f.attendees = attendeesFrom(o, me);
  f.meeting_url = o.onlineMeeting?.joinUrl || o.onlineMeetingUrl || null;
  return f;
}
function itemOf(o, ctx, known) {
  const fields = fromGraph(o, ctx.account);
  const series = o.type === 'seriesMaster';
  const rep = series ? repeatFrom(o.recurrence, fields.start_date, known) : null;
  if (rep) fields.repeat = rep;
  return { rid: o.id, etag: o.changeKey || null, modifiedAt: Date.parse(o.lastModifiedDateTime) || 0, cancelled: !!o.isCancelled, series, ...(series && !rep ? { unreadable: true } : {}), fields };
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
  enabled: () => chiavi.active('outlook'),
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
    // Le chiavi si provano chiedendo un token dell'applicazione, che poi si butta. Con un
    // tenant generico Microsoft non lo dà: lì non si prova.
    probe: (k, post) => (/^(common|organizations|consumers)$/i.test(k.tenant) ? null : post(authBase(k.tenant) + '/token', { client_id: k.clientId, client_secret: k.secret, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' })),
    wrongKeys: (j) => WRONG.find(([re]) => re.test(j.error_description || ''))?.[1] || (['invalid_client', 'unauthorized_client'].includes(j.error) ? 'Microsoft non accetta queste chiavi: ricontrollale' : null),
  },
  async authHeaders(ctx) { return { Authorization: 'Bearer ' + await ctx.token(), Accept: 'application/json', Prefer: PREFER }; },
  async account(ctx) { const me = await graph(ctx, 'GET', '/me?$select=mail,userPrincipalName'); return me?.mail || me?.userPrincipalName || ''; },

  async pull(ctx) {
    const today = M.today();
    let url = ctx.state.deltaLink;
    let full = null;
    if (!url || !ctx.state.windowStart || ctx.state.windowStart < M.addDays(today, -PAST_DAYS - WINDOW_RESET_DAYS)) {
      full = { start: M.addDays(today, -PAST_DAYS), end: M.addDays(today, FUTURE_DAYS), seen: new Set() };
      url = `${GRAPH}${calBase(ctx)}/calendarView${ctx.state.noDelta ? '' : '/delta'}?startDateTime=${full.start}T00:00:00&endDateTime=${full.end}T00:00:00`;
    }
    const masters = new Set();
    let unknownRemoved = false;
    for (let page = 0; url && page < 1000; page++) {
      let j;
      try { j = await graph(ctx, 'GET', url, null, `odata.maxpagesize=100, ${PREFER}`); } catch (err) {
        // Delta scaduto o non valido: si riparte da capo.
        if (!full && (err.status === 410 || err.status === 400)) { ctx.saveState({ deltaLink: null }); return module.exports.pull(ctx); }
        // Le novità sono documentate solo per il calendario predefinito: se per un
        // altro non ci sono, si rilegge la finestra intera.
        if (full && page === 0 && ctx.link.calendar && !ctx.state.noDelta && [400, 404, 405, 501].includes(err.status)) { ctx.saveState({ noDelta: true }); return module.exports.pull(ctx); }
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
        ctx.upsertItem(itemOf(o, ctx));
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
    try { return itemOf(await graph(ctx, 'GET', evPath(rid), null, PREFER), ctx, ctx.known(rid)); } catch (err) { if (err.status === 404) return null; throw err; }
  },
  calendar: (ctx) => calendarOf(ctx) || 'me',
  async list(ctx) {
    const items = [];
    for (let url = '/me/calendars?$top=100', i = 0; url && i < 20; i++) {
      const j = await graph(ctx, 'GET', url);
      items.push(...(j?.value || []));
      url = j?.['@odata.nextLink'];
    }
    const main = process.env.MS_CALENDAR_ID, mine = (c) => !c.owner?.address || c.owner.address.toLowerCase() === String(ctx.account || '').toLowerCase();
    return items.map((c) => ({ id: c.id, name: c.name || 'Calendario', color: hexColor(c.hexColor) || COLORS[c.color] || null, readonly: c.canEdit === false, invites: c.canEdit !== false && mine(c) ? 2 : 0,
      main: main ? c.id === main : !!c.isDefaultCalendar }));
  },
  async respond(ctx, m, response, all) {
    const o = await graph(ctx, 'GET', `${evPath(m.remote_id)}?$select=id,type,seriesMasterId`);
    const series = !!o?.seriesMasterId, id = all && series ? o.seriesMasterId : m.remote_id;
    await graph(ctx, 'POST', `${evPath(id)}/${{ accepted: 'accept', tentative: 'tentativelyAccept', declined: 'decline' }[response]}`, { sendResponse: true }, null, { once: true });
    return { series };
  },
  async find(ctx, eventId, mark) {
    const filter = `singleValueExtendedProperties/Any(ep: ep/id eq '${MARK}' and ep/value eq '${mark}')`;
    // Il filtro vale per tutta la casella, non per un calendario solo: una copia
    // può essere rimasta in quello che si usava prima.
    const found = (await graph(ctx, 'GET', `/me/events?$filter=${encodeURIComponent(filter)}&$top=10`, null, PREFER))?.value || [];
    const want = calendarOf(ctx);
    for (const o of found) {
      if (o.type === 'occurrence' || o.type === 'exception') continue;
      const c = await graph(ctx, 'GET', `${evPath(o.id)}/calendar?$select=id,isDefaultCalendar`);
      if (want ? c?.id === want : c?.isDefaultCalendar !== false) return itemOf(o, ctx);
    }
    return null;
  },
  async mark(ctx, m, mark) {
    // Gli id valgono in tutta la casella: se non c'è, è eliminato.
    try { return itemOf(await graph(ctx, 'PATCH', evPath(m.remote_id), marked(mark), PREFER), ctx); } catch (err) { throw err.status === 404 ? new HttpError(410, err.message) : err; }
  },
  async create(ctx, e, mark) {
    const body = { ...toGraph(e), ...marked(mark) };
    if (!body.recurrence) delete body.recurrence;
    if (e.busy !== 0) delete body.showAs;
    if (M.guestsOf(e).length) body.attendees = attendeesTo(e);
    const o = await graph(ctx, 'POST', `${calBase(ctx)}/events`, body, PREFER, { once: true });
    if (body.recurrence && e.skip) await applySkips(ctx, o.id, e.skip);
    return { rid: o.id, etag: o.changeKey || null };
  },
  async update(ctx, m, e, changed, before) {
    const series = !!m.series;
    const want = toGraph(e, { recurrence: series });
    const patch = {};
    const has = (...k) => k.some((x) => changed.includes(x));
    if (has('title')) patch.subject = want.subject;
    if (has('notes')) patch.body = want.body;
    if (has('location')) patch.location = want.location;
    if (has('start_date', 'start_time', 'end_date', 'end_time')) Object.assign(patch, { start: want.start, end: want.end, isAllDay: want.isAllDay });
    if (has('remind', 'remind_offset')) { patch.isReminderOn = want.isReminderOn; if (want.isReminderOn) patch.reminderMinutesBeforeStart = want.reminderMinutesBeforeStart; }
    if (has('busy')) patch.showAs = want.showAs;
    // Chi c'era resta com'era: Outlook avvisa da sé chi entra, chi esce e chi resta.
    let others = false; // là c'è qualcuno che Raptor non sa: si rilegge
    if (has('attendees')) {
      const now = await graph(ctx, 'GET', `${evPath(m.remote_id)}?$select=attendees,organizer`), known = invited(before.attendees), want = new Set(M.guestsOf(e).map((a) => a.email.toLowerCase()));
      const mail = (a) => String(a.emailAddress?.address).toLowerCase(), there = (now?.attendees || []).filter((a) => mail(a) !== mail(now.organizer || {}));
      patch.attendees = attendeesTo(e, there, known);
      others = there.some((a) => !known.has(mail(a)) && !want.has(mail(a)));
    }
    // La ripetizione dipende dal giorno d'inizio (giorno della settimana, del mese).
    if (series && (has('repeat') || patch.start) && (want.recurrence || !M.isRepeat(e.repeat))) patch.recurrence = want.recurrence;
    let etag;
    if (Object.keys(patch).length) etag = (await graph(ctx, 'PATCH', evPath(m.remote_id), patch, PREFER))?.changeKey || null;
    // Con una regola nuova le volte cancellate possono tornare: si ricontrollano tutte.
    if (series && M.isRepeat(e.repeat) && (has('skip') || patch.recurrence)) await applySkips(ctx, m.remote_id, e.skip, patch.recurrence ? '' : before.skip);
    return { etag: others ? null : etag };
  },
  async remove(ctx, m) {
    try { await graph(ctx, 'DELETE', evPath(m.remote_id)); } catch (err) { if (err.status !== 404) throw err; }
  },
  _internal: { toGraph, fromGraph, recurrenceOf, repeatFrom },
};
