// Abbonamento a un calendario .ics pubblicato (festività, turni, squadra, il
// secondo account Google): si legge soltanto. Un collegamento per indirizzo.
// Attivo di serie; ICS_ENABLED=false lo spegne.
const crypto = require('crypto');
const ICAL = require('ical.js');
const M = require('../public/js/model.js');
const caldav = require('./caldav');
const { safeFetch } = require('../reti');
const { PAST_DAYS, FUTURE_DAYS, hexColor, HttpError } = require('./common');

const MAX_BYTES = 5 * 1024 * 1024, MAX_EVENTS = 5000;
const sha = (s) => crypto.createHash('sha256').update(s).digest('base64url');
const { parseObject } = caldav._internal;

// webcal:// è https:// con un altro nome. Nome e password nell'indirizzo no: finirebbero nei registri.
function addressOf(v) {
  let u;
  try { u = new URL(String(v || '').trim().replace(/^webcals?:\/\//i, 'https://')); } catch { throw new HttpError(400, 'Indirizzo non valido'); }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && caldav.httpOk())) throw new HttpError(400, 'Serve un indirizzo https:// o webcal://');
  if (u.username || u.password) throw new HttpError(400, 'L’indirizzo non deve contenere nome utente e password');
  u.hash = '';
  return u.toString();
}
async function read(ctx, { fresh = false } = {}) {
  const { etag, modified } = fresh ? {} : ctx.state;
  const res = await ctx.http(ctx.secret.url, { headers: { Accept: 'text/calendar, */*;q=0.1', ...(etag ? { 'If-None-Match': etag } : {}), ...(modified ? { 'If-Modified-Since': modified } : {}) } });
  if (res.status === 304) return null;
  // Un 401 qui è dell'indirizzo, non di credenziali da ricollegare.
  if (!res.ok) throw new HttpError(res.status === 401 ? 403 : res.status, `Il calendario non risponde (HTTP ${res.status})`);
  if (res.text.length > MAX_BYTES) throw new Error('Il calendario è troppo grande (più di 5 MB)');
  return { text: res.text, etag: res.headers.get('etag'), modified: res.headers.get('last-modified') };
}
// Il file intero → un oggetto per evento, come li tiene CalDAV: la serie con le sue eccezioni.
function objectsOf(text) {
  let root;
  try { root = caldav.timed(() => ICAL.parse(text)); } catch { throw new HttpError(400, 'Non è un calendario .ics'); }
  const cals = (Array.isArray(root[0]) ? root : [root]).map((r) => new ICAL.Component(r)).filter((c) => c.name === 'vcalendar');
  if (!cals.length) throw new HttpError(400, 'Non è un calendario .ics');
  const out = [];
  for (const cal of cals) {
    const zones = cal.getAllSubcomponents('vtimezone').map((z) => z.toJSON()), byUid = new Map();
    for (const ev of cal.getAllSubcomponents('vevent')) {
      if (!ev.getFirstPropertyValue('dtstart')) continue;
      const uid = String(ev.getFirstPropertyValue('uid') || '') || sha(ev.toString());
      if (!byUid.has(uid)) byUid.set(uid, []);
      byUid.get(uid).push(ev);
    }
    for (const [uid, evs] of byUid) {
      if (out.length >= MAX_EVENTS) throw new HttpError(413, `Il calendario ha più di ${MAX_EVENTS} eventi`);
      out.push({ uid, tag: sha(evs.map((e) => e.toString()).join('\n')), component: () => new ICAL.Component(['vcalendar', [], [...zones, ...evs.map((e) => e.toJSON())]]) });
    }
  }
  const prop = (k) => cals.map((c) => c.getFirstPropertyValue(k)).find(Boolean);
  return { objects: out, name: String(prop('x-wr-calname') || prop('name') || '').trim(), color: hexColor(prop('x-apple-calendar-color') || prop('color')) };
}

module.exports = {
  id: 'ics',
  label: 'Abbonamento .ics',
  subscribe: true,
  enabled: () => process.env.ICS_ENABLED !== 'false',
  fetch: safeFetch(caldav.rete, caldav.protocol),
  pollMs: () => Math.max(300, Number(process.env.ICS_POLL_SECONDS) || 3600) * 1000,
  authHeaders: async () => ({}),
  // Finisce nello stato, che non è cifrato: l'indirizzo può contenere un segreto.
  calendar: (ctx) => sha(ctx.secret.url),
  // Si legge una volta prima di salvarlo: un indirizzo sbagliato si dice subito.
  async connect(input, makeCtx) {
    const url = addressOf(input?.url), ctx = makeCtx({ user_id: 0, provider: 'ics', secret: null, state: null });
    ctx.secret = { url };
    let got;
    try { got = objectsOf((await read(ctx, { fresh: true })).text); } catch (err) { throw err.status === 400 || err.status === 413 ? err : new HttpError(400, err.message); }
    const name = String(input.name || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim() || got.name || new URL(url).hostname;
    return { secret: { url }, state: {}, id: url, name: name.slice(0, 100), color: hexColor(input.color) || got.color };
  },
  async pull(ctx) {
    const today = M.today(), start = M.addDays(today, -PAST_DAYS), end = M.addDays(today, FUTURE_DAYS);
    // Una serie complessa va riletta anche se il file è uguale: la finestra si sposta.
    const got = await read(ctx, { fresh: ctx.state.day !== today });
    if (!got) return;
    const seen = new Set();
    for (const o of objectsOf(got.text).objects) {
      const base = sha(o.uid).slice(0, 27);
      let items;
      try { items = parseObject(base, o.component(), o.tag, ctx); } catch (err) { console.warn('[calendari] abbonamento: evento non letto', err.message); continue; }
      for (const it of items) {
        const f = it.fields;
        if (it.cancelled || (!it.series && (M.evEnd(f) < start || f.start_date > end))) continue;
        // Gli invitati di un calendario pubblicato non sono affar di chi lo guarda.
        ctx.upsertItem({ ...it, mark: null, fields: { ...f, attendees: [] } });
        seen.add(it.rid);
      }
    }
    for (const m of ctx.mapsOf('remote')) if (!seen.has(m.remote_id)) ctx.removeMap(m);
    ctx.saveState({ etag: got.etag, modified: got.modified, day: today });
  },
  async get() { return null; },
  objectsOf,
};
