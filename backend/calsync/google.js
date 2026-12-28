// Connettore Google Calendar (Calendar API v3).
// Attivo con un Client ID e un Client secret (chiavi.js).
//
// Le serie che Raptor sa ripetere restano serie (con i giorni saltati); le
// volte modificate in Google arrivano come eventi a sé. Le serie che non sa
// ripetere (dopo N volte, in un fuso con altre ore) arrivano una volta per volta.
const M = require('../public/js/model.js');
const chiavi = require('./chiavi');
const { PAST_DAYS, FUTURE_DAYS, TZ, localStamp, span, fieldsFromSpan, rruleOf, repeatFromRRule, otherClock, invited, hexColor, HttpError } = require('./common');

const API = 'https://www.googleapis.com/calendar/v3';
const SCOPE = 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const FULL_EVERY_DAYS = 7;
const TOKEN = 'https://oauth2.googleapis.com/token';
const cfg = () => chiavi.get('google');
const calendarOf = (ctx) => ctx.link?.calendar || process.env.GOOGLE_CALENDAR_ID || 'primary';
const calId = (ctx) => encodeURIComponent(calendarOf(ctx));
const evUrl = (ctx, gid = '') => `${API}/calendars/${calId(ctx)}/events${gid ? '/' + encodeURIComponent(gid) : ''}`;
// Con invitati Google avvisa anche loro (altrimenti solo chi non usa Google Calendar).
const telling = (url, tell) => (tell ? `${url}?sendUpdates=all` : url);
// Una volta di una serie complessa: rid «master#istanza».
const gidOf = (rid) => (rid.includes('#') ? rid.split('#')[1] : rid);

// «primary» come destinazione non vale: serve l'id vero.
const destination = async (ctx) => (calendarOf(ctx) === 'primary' ? (await api(ctx, 'GET', `${API}/users/me/calendarList/primary`)).id : calendarOf(ctx));
async function api(ctx, method, url, body, opts) {
  const res = await ctx.http(url, { ...opts, method, body: body ? JSON.stringify(body) : undefined, headers: body ? { 'Content-Type': 'application/json' } : {} });
  if (!res.ok) {
    let j = null; try { j = res.json(); } catch {}
    const err = new HttpError(res.status, `Google: ${j?.error?.message || 'HTTP ' + res.status}`, j?.error?.status);
    // Il limite di inviti passa da sé: l'evento si rimanda, non si dà per rifiutato.
    err.later = !!opts?.guests && res.status === 403 && !!j?.error?.errors?.some((x) => x.reason === 'quotaExceeded');
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

// ── Conversioni ──────────────────────────────────────────────
const MARK = 'raptor'; // proprietà privata: la vede solo questa applicazione
const compact = (d) => d.replace(/-/g, '');
function exdates(e, keep) {
  const out = [];
  for (const d of String(e.skip || '').split(',').filter(Boolean)) {
    if (keep && keep.has(d)) continue;
    out.push(e.start_time ? `EXDATE;TZID=${TZ}:${compact(d)}T${e.start_time.replace(':', '')}00` : `EXDATE;VALUE=DATE:${compact(d)}`);
  }
  return out;
}
function toGoogle(e, { recurrence = true, keepDates = null } = {}) {
  const out = { summary: e.title || 'Evento', description: e.notes || '', location: e.location || '' };
  if (e.start_time) {
    const sp = span(e);
    out.start = { dateTime: localStamp(sp.start), timeZone: TZ };
    out.end = { dateTime: localStamp(sp.end), timeZone: TZ };
  } else {
    out.start = { date: e.start_date };
    out.end = { date: M.addDays(M.evEnd(e), 1) };
  }
  const on = !!e.remind && e.remind !== 'none';
  out.reminders = { useDefault: false, overrides: on ? [{ method: 'popup', minutes: Number(e.remind_offset) || 0 }] : [] };
  out.transparency = e.busy === 0 ? 'transparent' : 'opaque';
  if (recurrence) { const r = rruleOf(e); out.recurrence = r ? [`RRULE:${r}`, ...exdates(e, keepDates)] : []; }
  return out;
}
const msOf = (t) => (t?.dateTime ? Date.parse(t.dateTime) : null);
const dateOf = (t) => (t?.date ? t.date : t?.dateTime ? M.ymd(new Date(Date.parse(t.dateTime))) : null);
function fieldsOf(o, defaultMin) {
  const f = { title: String(o.summary || '').trim() || '(senza titolo)', notes: String(o.description || '').trim(), location: o.location || '' };
  if (o.start?.date) {
    const last = M.addDays(o.end?.date || M.addDays(o.start.date, 1), -1);
    Object.assign(f, { start_date: o.start.date, start_time: null, end_date: last > o.start.date ? last : null, end_time: null });
  } else {
    const a = msOf(o.start);
    Object.assign(f, fieldsFromSpan(a, msOf(o.end) ?? a, false));
  }
  const r = o.reminders || {};
  const mins = r.useDefault ? defaultMin : (r.overrides || []).map((x) => Number(x.minutes)).filter(Number.isFinite).sort((a, b) => a - b)[0];
  f.remind = mins == null ? 'none' : 'notify';
  f.remind_offset = mins == null ? 0 : mins;
  f.busy = o.transparency === 'transparent' ? 0 : 1;
  f.attendees = attendeesFrom(o);
  f.meeting_url = o.hangoutLink || (o.conferenceData?.entryPoints || []).find((x) => x.entryPointType === 'video')?.uri || null;
  return f;
}
// L'organizzatore può non essere fra gli invitati: si aggiunge.
function attendeesFrom(o) {
  const list = (o.attendees || []).map((a) => ({ email: a.email, name: a.displayName, response: a.responseStatus, optional: a.optional, organizer: a.organizer, self: a.self }));
  if (!list.length) return [];
  if (o.organizer?.email && !list.some((a) => a.organizer)) list.unshift({ email: o.organizer.email, name: o.organizer.displayName, response: 'accepted', organizer: true, self: o.organizer.self });
  return list;
}
// Gli invitati da scrivere: chi c'era resta com'era là (risposta, commento, accompagnatori).
// Si toglie solo chi Raptor sapeva invitato (known).
const mail = (a) => String(a.email).toLowerCase();
function attendeesTo(e, there = [], known = new Set()) {
  const want = new Map(M.guestsOf(e).map((a) => [a.email.toLowerCase(), a]));
  const kept = there.filter((a) => a.self || a.organizer || want.has(mail(a)) || !known.has(mail(a)));
  for (const a of kept) want.delete(String(a.email).toLowerCase());
  return [...kept, ...[...want.values()].map((a) => ({ email: a.email, ...(a.name && { displayName: a.name }), ...(a.optional && { optional: true }) }))];
}
// Date saltate dalle righe EXDATE (giorno locale).
function skipFrom(lines) {
  const out = [];
  for (const l of lines.filter((x) => /^EXDATE/i.test(x))) {
    const vals = l.slice(l.indexOf(':') + 1);
    for (const v of vals.split(',')) {
      const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v.trim());
      if (!m) continue;
      const date = `${m[1]}-${m[2]}-${m[3]}`;
      out.push(m[7] ? M.ymd(new Date(Date.parse(`${date}T${m[4]}:${m[5]}:${m[6]}Z`))) : date);
    }
  }
  return out;
}
// Serie che Raptor sa esprimere? Allora repeat, altrimenti null.
function seriesRepeat(o, f, known) {
  const lines = o.recurrence || [];
  const rr = lines.filter((x) => /^RRULE:/i.test(x));
  if (rr.length !== 1 || lines.some((x) => /^(RDATE|EXRULE)/i.test(x))) return null;
  if (f.start_time && !known.length && otherClock(o.start?.timeZone, msOf(o.start))) return null;
  return repeatFromRRule(rr[0], f, known);
}
// Completa un evento letto se è una serie. unreadable: Raptor non la sa ripetere.
function asSeries(item, o, ctx) {
  const rep = seriesRepeat(o, item.fields, ctx.known(o.id, item.mark));
  item.series = true;
  if (rep) item.fields.repeat = rep; else item.unreadable = true;
  item.fields.skip = skipFrom(o.recurrence).join(',');
  return item;
}
// Il segno di Raptor, ma non ereditato: lo portano anche le volte di una serie e
// la serie nuova che nasce da «questo e i successivi» (id «…_R20270401»).
const markOn = (o) => (!o.recurringEventId && !/_R\d{8}(T\d{6}Z?)?$/.test(o.id) && o.extendedProperties?.private?.[MARK]) || null;
const itemOf = (o, ctx, rid = o.id) => ({ rid, etag: o.etag || null, modifiedAt: Date.parse(o.updated) || 0, cancelled: o.status === 'cancelled', series: false, fields: fieldsOf(o, ctx.state.defaultReminder),
  mark: markOn(o) });

// Serie complessa: le volte nella finestra diventano eventi a sé.
async function expand(ctx, o) {
  const today = M.today();
  const keep = new Set();
  let page = null;
  for (let i = 0; i < 50; i++) {
    const u = new URL(evUrl(ctx, o.id) + '/instances');
    u.search = new URLSearchParams({ timeMin: new Date(Date.parse(M.addDays(today, -PAST_DAYS) + 'T00:00:00')).toISOString(), timeMax: new Date(Date.parse(M.addDays(today, FUTURE_DAYS) + 'T00:00:00')).toISOString(), maxResults: '250', ...(page ? { pageToken: page } : {}) }).toString();
    const j = await api(ctx, 'GET', u.toString());
    for (const x of j.items || []) {
      if (x.status === 'cancelled') continue;
      const rid = `${o.id}#${x.id}`;
      keep.add(rid);
      ctx.upsertItem(itemOf(x, ctx, rid));
    }
    page = j.nextPageToken;
    if (!page) break;
  }
  for (const m of ctx.mapsUnder(o.id)) if (!keep.has(m.remote_id)) ctx.removeMap(m);
  return keep;
}

async function handle(ctx, o, seen) {
  if (o.status === 'cancelled') {
    if (o.recurringEventId) ctx.addSkip(o.recurringEventId, dateOf(o.originalStartTime));
    for (const m of ctx.mapsUnder(o.id)) ctx.removeMap(m);
    return;
  }
  if (o.recurringEventId) {
    // Una volta modificata: in Raptor è un evento a sé, e la serie la salta.
    const master = ctx.mapByRemote(o.recurringEventId);
    if (master?.series || !ctx.mapsUnder(o.recurringEventId).some((m) => m.remote_id.includes('#'))) {
      seen?.add(o.id);
      ctx.addSkip(o.recurringEventId, dateOf(o.originalStartTime));
      ctx.upsertItem(itemOf(o, ctx));
    } else {
      // Serie complessa: si rilegge intera.
      const m = await api(ctx, 'GET', evUrl(ctx, o.recurringEventId)).catch((err) => { if (err.status === 404 || err.status === 410) return null; throw err; });
      if (m) for (const r of await expand(ctx, m)) seen?.add(r);
    }
    return;
  }
  const item = itemOf(o, ctx);
  if (o.recurrence?.length) {
    asSeries(item, o, ctx);
    if (item.unreadable && !ctx.keeps(item)) { seen?.add(o.id); for (const r of await expand(ctx, o)) seen?.add(r); return; }
  }
  seen?.add(o.id);
  const single = ctx.mapsUnder(o.id).filter((m) => m.remote_id.includes('#'));
  ctx.upsertItem(item);
  // Prima era complessa: via le volte singole. Quelle modificate fuori non sono
  // fra le novità: si rilegge tutto al giro dopo.
  if (!ctx.mapByRemote(o.id)) return; // niente che le sostituisca
  for (const m of single) ctx.removeMap(m);
  if (single.length && !seen) ctx.saveState({ fullAt: null });
}

// Un evento letto da solo. null se è una serie che Raptor non sa ripetere, e
// l'evento di Raptor non deve restare com'è.
function readItem(o, ctx, rid = o.id) {
  const item = itemOf(o, ctx, rid);
  if (!rid.includes('#') && o.recurrence?.length) {
    asSeries(item, o, ctx);
    if (item.unreadable && !ctx.keeps(item)) return null;
  }
  return item;
}

module.exports = {
  id: 'google',
  label: 'Google Calendar',
  hint: 'Gli eventi di Google Calendar in Raptor, e quelli di Raptor in Google.',
  enabled: () => chiavi.active('google'),
  pollMs: () => Math.max(60, Number(process.env.GOOGLE_POLL_SECONDS) || 180) * 1000,
  oauth: {
    authorizeUrl({ redirectUri, state, challenge }) {
      const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
      u.search = new URLSearchParams({ client_id: cfg().clientId, response_type: 'code', redirect_uri: redirectUri, scope: SCOPE, state,
        access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', code_challenge: challenge, code_challenge_method: 'S256' }).toString();
      return u.toString();
    },
    exchange: ({ code, redirectUri, verifier }, post) => post(TOKEN, { client_id: cfg().clientId, client_secret: cfg().secret,
      grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: verifier }),
    refresh: (rt, post) => post(TOKEN, { client_id: cfg().clientId, client_secret: cfg().secret, grant_type: 'refresh_token', refresh_token: rt }),
    // Le chiavi si provano con un codice finto: Google guarda prima il client, poi il codice.
    probe: (k, post) => post(TOKEN, { client_id: k.clientId, client_secret: k.secret, grant_type: 'authorization_code', code: 'prova', redirect_uri: 'https://localhost' }),
    wrongKeys: (j) => (j.error === 'deleted_client' ? 'Questo Client ID è stato eliminato da Google Cloud'
      : j.error === 'disabled_client' || j.error === 'unauthorized_client' ? 'Google non accetta questo Client ID: controlla che sia attivo e di tipo «Web application»'
      : j.error !== 'invalid_client' ? null : /not found/i.test(j.error_description) ? 'Google non conosce questo Client ID: ricopialo dalla pagina delle credenziali' : 'Google non accetta questo Client secret per questo Client ID'),
    // Così Google rifiuta un accesso dato con un altro Client ID: serve ricollegarsi.
    otherClient: (err) => err.code === 'unauthorized_client',
  },
  async authHeaders(ctx) { return { Authorization: 'Bearer ' + await ctx.token(), Accept: 'application/json' }; },
  async account(ctx, tok) {
    let email = '';
    try { email = JSON.parse(Buffer.from(String(tok?.id_token || '').split('.')[1] || '', 'base64url').toString('utf8')).email || ''; } catch {}
    // Promemoria predefinito del calendario (per gli eventi che usano quello).
    const cal = await api(ctx, 'GET', `${API}/users/me/calendarList/${calId(ctx)}`).catch(() => null);
    const def = (cal?.defaultReminders || []).map((x) => Number(x.minutes)).filter(Number.isFinite).sort((a, b) => a - b)[0];
    ctx.saveState({ defaultReminder: def ?? null });
    return email || cal?.id || '';
  },

  async pull(ctx) {
    const today = M.today();
    let full = null;
    if (!ctx.state.syncToken || !ctx.state.fullAt || ctx.state.fullAt < M.addDays(today, -FULL_EVERY_DAYS)) full = { start: M.addDays(today, -PAST_DAYS), seen: new Set() };
    const items = [];
    let page = null, token = null;
    for (let i = 0; i < 1000; i++) {
      const params = { singleEvents: 'false', showDeleted: 'true', maxResults: '250' };
      if (full) params.timeMin = new Date(Date.parse(full.start + 'T00:00:00')).toISOString();
      else params.syncToken = ctx.state.syncToken;
      if (page) params.pageToken = page;
      let j;
      try { j = await api(ctx, 'GET', `${evUrl(ctx)}?${new URLSearchParams(params)}`); } catch (err) {
        if (!full && err.status === 410) { ctx.saveState({ syncToken: null }); return module.exports.pull(ctx); }
        throw err;
      }
      items.push(...(j.items || []));
      page = j.nextPageToken;
      token = j.nextSyncToken || token;
      if (!page) break;
    }
    // Prima le serie e gli eventi singoli, poi le volte modificate o cancellate.
    items.sort((a, b) => (a.recurringEventId ? 1 : 0) - (b.recurringEventId ? 1 : 0));
    for (const o of items) await handle(ctx, o, full?.seen);
    if (token) ctx.saveState({ syncToken: token, ...(full ? { fullAt: today } : {}) });
    if (full) await ctx.reconcile(full.seen, full.start, '9999-12-31');
  },

  async get(ctx, rid) {
    let o;
    try { o = await api(ctx, 'GET', evUrl(ctx, gidOf(rid))); } catch (err) { if (err.status === 404 || err.status === 410) return null; throw err; }
    return o.status === 'cancelled' ? null : readItem(o, ctx, rid);
  },
  calendar: calendarOf,
  async list(ctx) {
    const items = [];
    for (let page = null, i = 0; i < 20; i++) {
      const j = await api(ctx, 'GET', `${API}/users/me/calendarList?${new URLSearchParams({ maxResults: '250', minAccessRole: 'reader', ...(page ? { pageToken: page } : {}) })}`);
      items.push(...(j?.items || []));
      page = j?.nextPageToken;
      if (!page) break;
    }
    const main = process.env.GOOGLE_CALENDAR_ID;
    return items.filter((c) => !c.deleted).map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, color: hexColor(c.backgroundColor), readonly: c.accessRole === 'reader',
      invites: c.accessRole === 'owner' ? 2 : 0, main: main && main !== 'primary' ? c.id === main : !!c.primary }));
  },
  async respond(ctx, m, response, all) {
    let o = await api(ctx, 'GET', evUrl(ctx, gidOf(m.remote_id)));
    const series = !!o.recurringEventId;
    if (all && series) o = await api(ctx, 'GET', evUrl(ctx, o.recurringEventId));
    const me = (o.attendees || []).find((a) => a.self);
    if (!me) throw new HttpError(409, 'Google: non risulti fra gli invitati');
    // L'elenco si manda intero: quello che manca verrebbe tolto. Se è nascosto, solo sé stessi.
    const attendees = o.attendeesOmitted ? [{ ...me, responseStatus: response }] : o.attendees.map((a) => (a.self ? { ...a, responseStatus: response } : a));
    await api(ctx, 'PATCH', telling(evUrl(ctx, o.id), true), { attendees, ...(o.attendeesOmitted && { attendeesOmitted: true }) });
    return { series };
  },
  // Una volta di una serie non può a sua volta ripetersi.
  canRepeat: (rid) => !/#|_\d{8}(T\d{6}Z?)?$/.test(rid),
  // Google segnala i limiti di frequenza anche con 403.
  // quotaExceeded con invitati è il limite di inviti: vale per quell'evento, non per il giro.
  limited: (status, text, guests) => status === 403 && /"(rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded)"/.test(text) && !(guests && /"quotaExceeded"/.test(text)),
  async find(ctx, eventId, mark) {
    const j = await api(ctx, 'GET', `${evUrl(ctx)}?${new URLSearchParams({ privateExtendedProperty: `${MARK}=${mark}`, singleEvents: 'false', maxResults: '50' })}`);
    const o = (j.items || []).find((x) => x.status !== 'cancelled' && markOn(x));
    return o ? readItem(o, ctx) || itemOf(o, ctx) : null;
  },
  async mark(ctx, m, mark) {
    const url = evUrl(ctx, gidOf(m.remote_id));
    let o;
    try { o = await api(ctx, 'PATCH', url, { extendedProperties: { private: { [MARK]: mark } } }); } catch (err) {
      // Eliminato qui, o mai stato in questo calendario? Se Google lo conosce, è eliminato.
      if (err.status === 404 && await api(ctx, 'GET', url).catch(() => null)) throw new HttpError(410, err.message);
      throw err;
    }
    return readItem(o, ctx) || itemOf(o, ctx);
  },
  async create(ctx, e, mark) {
    const body = { ...toGoogle(e), extendedProperties: { private: { [MARK]: mark } } };
    if (!body.recurrence.length) delete body.recurrence;
    if (e.busy !== 0) delete body.transparency;
    const guests = attendeesTo(e);
    if (guests.length) body.attendees = guests;
    const o = await api(ctx, 'POST', telling(evUrl(ctx), guests.length), body, { once: true, guests: guests.length > 0 });
    return { rid: o.id, etag: o.etag || null };
  },
  // Lo stesso evento in un altro calendario dell'account. Agli invitati non cambia niente: nessun avviso.
  async move(ctx, m, from) {
    const u = new URL(evUrl(from, m.remote_id) + '/move');
    u.search = new URLSearchParams({ destination: await destination(ctx), sendUpdates: 'none' }).toString();
    try { await api(ctx, 'POST', u.toString(), null, { once: true }); } catch (err) {
      if (err.status !== 404 && err.status !== 410) throw err;
      const isIn = (c) => api(ctx, 'GET', evUrl(c, m.remote_id)).then((o) => o.status !== 'cancelled', (x) => { if (x.status === 404 || x.status === 410) return false; throw x; });
      // Già spostato da un giro interrotto prima di annotarlo? Se è ancora di là, è un rifiuto.
      if (!await isIn(ctx)) {
        if (await isIn(from)) throw new HttpError(409, err.message);
        // Il 404 può essere del calendario di partenza, non più condiviso: l'evento c'è ancora.
        await api(ctx, 'GET', evUrl(from) + '?maxResults=1').catch((x) => { throw x.status === 404 || x.status === 403 ? new HttpError(409, 'il calendario di prima non si apre più') : x; });
        throw err;
      }
    }
    return { rid: m.remote_id };
  },
  async update(ctx, m, e, changed, before = {}) {
    const series = !m.remote_id.includes('#') && !!m.series;
    // Le volte modificate a parte non vanno tolte con un EXDATE.
    const keep = new Set();
    for (const x of ctx.mapsOf('remote')) {
      const mm = /^(.+)_(\d{8})(?:T\d{6}Z?)?$/.exec(x.remote_id);
      if (mm && mm[1] === m.remote_id) keep.add(`${mm[2].slice(0, 4)}-${mm[2].slice(4, 6)}-${mm[2].slice(6, 8)}`);
    }
    // Più vecchie di quanto si rilegge (pull): se fuori quel giorno non è saltato
    // può esserci una volta spostata che qui non si conosce. Si lascia stare.
    const out = new Set(String(before.skip || '').split(','));
    const unsent = String(e.skip || '').split(',').filter((d) => d && !out.has(d) && d < M.addDays(M.today(), -PAST_DAYS));
    for (const d of unsent) keep.add(d);
    const want = toGoogle(e, { recurrence: series, keepDates: keep });
    const patch = {};
    const has = (...k) => k.some((x) => changed.includes(x));
    if (has('title')) patch.summary = want.summary;
    if (has('notes')) patch.description = want.description;
    if (has('location')) patch.location = want.location;
    if (has('start_date', 'start_time', 'end_date', 'end_time')) Object.assign(patch, { start: want.start, end: want.end });
    if (has('remind', 'remind_offset')) patch.reminders = want.reminders;
    if (has('busy')) patch.transparency = want.transparency;
    let others = false; // là c'è qualcuno che Raptor non sa: si rilegge
    if (has('attendees')) {
      const there = (await api(ctx, 'GET', evUrl(ctx, gidOf(m.remote_id)))).attendees || [], known = invited(before.attendees), want = new Set(M.guestsOf(e).map((a) => a.email.toLowerCase()));
      patch.attendees = attendeesTo(e, there, known);
      others = there.some((a) => !a.self && !a.organizer && !known.has(mail(a)) && !want.has(mail(a)));
    }
    if (series && (has('repeat', 'skip') || patch.start)) {
      patch.recurrence = want.recurrence;
      if (m.keepRule) {
        const mine = (await api(ctx, 'GET', evUrl(ctx, m.remote_id))).recurrence?.find((l) => /^RRULE:/i.test(l));
        if (mine) patch.recurrence = [m.keepRule(mine), ...exdates(e, keep)];
      }
      // Vuota toglierebbe la serie che c'è: solo se in Raptor non si ripete più.
      if (!patch.recurrence.length && M.isRepeat(e.repeat)) delete patch.recurrence;
    }
    // Un evento che comincia ora a ripetersi: Google vuole anche il fuso dell'inizio.
    if (patch.recurrence?.length && (before.repeat || 'none') === 'none') Object.assign(patch, { start: want.start, end: want.end });
    if (!Object.keys(patch).length) return { unsent };
    // Agli invitati non interessano il proprio promemoria e libero/occupato.
    const tell = !M.isGuest(e) && (M.guestsOf(e).length > 0 || has('attendees')) && Object.keys(patch).some((k) => k !== 'reminders' && k !== 'transparency');
    const o = await api(ctx, 'PATCH', telling(evUrl(ctx, gidOf(m.remote_id)), tell), patch, { guests: tell });
    return { etag: others ? null : o?.etag || null, unsent };
  },
  async remove(ctx, m) {
    const guests = !!JSON.parse(m.snapshot || '{}').attendees;
    try { await api(ctx, 'DELETE', telling(evUrl(ctx, gidOf(m.remote_id)), guests), null, { guests }); } catch (err) { if (err.status !== 404 && err.status !== 410) throw err; }
  },
};
