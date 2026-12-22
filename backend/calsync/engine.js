// Calendari esterni ↔ Raptor: il motore comune ai connettori.
//
// Ogni connettore (Outlook, Google, CalDAV) sa solo parlare con il suo
// servizio: leggere le novità, creare, modificare, eliminare. Il motore tiene
// gli abbinamenti evento di Raptor ↔ evento esterno, decide cosa inviare e
// cosa ricevere, ed evita i giri a vuoto.
//
// - I connettori sono facoltativi: l'amministratore attiva sul server quelli
//   che configura (.env), ogni utente collega quelli che vuole.
// - Raptor → esterno: gli eventi nati in Raptor vanno in tutti i calendari
//   collegati. Le copie arrivate da un calendario non vanno negli altri.
// - Esterno → Raptor: ogni evento esterno è un evento di Raptor. Una serie
//   che Raptor sa ripetere resta una serie; le altre arrivano una volta per volta.
// - Conflitti: vince la modifica più recente, come nel resto di Raptor.
// - Le credenziali (refresh token, password) sono cifrate nel database con una
//   chiave in DATA_DIR/calendari.key.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const M = require('../public/js/model.js');
const { HttpError } = require('./common');

const PAST_DAYS = 30;
const providers = new Map();
const register = (p) => providers.set(p.id, p);
const enabledProviders = () => [...providers.values()].filter((p) => p.enabled());

db.raw.exec(`CREATE TABLE IF NOT EXISTS cal_links (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  account     TEXT,
  secret      TEXT,
  state       TEXT,
  raptor_rev  INTEGER NOT NULL DEFAULT 0,
  last_sync   INTEGER,
  last_error  TEXT,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, provider)
);
CREATE TABLE IF NOT EXISTS cal_map (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       TEXT NOT NULL,
  event_id       TEXT NOT NULL,
  remote_id      TEXT NOT NULL,
  origin         TEXT NOT NULL,
  etag           TEXT,
  raptor_updated INTEGER,
  snapshot       TEXT,
  series         INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, provider, event_id)
);
CREATE INDEX IF NOT EXISTS cal_map_remote ON cal_map(user_id, provider, remote_id);
CREATE INDEX IF NOT EXISTS cal_map_event ON cal_map(user_id, event_id);`);

const q = {
  link: db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ? AND provider = ?'),
  linksOf: db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ?'),
  all: db.raw.prepare('SELECT user_id, provider, last_sync FROM cal_links'),
  insLink: db.raw.prepare(`INSERT INTO cal_links (user_id, provider, account, secret, state, created_at) VALUES (@user_id, @provider, @account, @secret, @state, @created_at)
    ON CONFLICT(user_id, provider) DO UPDATE SET account = excluded.account, secret = excluded.secret, state = excluded.state, last_error = NULL`),
  delLink: db.raw.prepare('DELETE FROM cal_links WHERE user_id = ? AND provider = ?'),
  byEvent: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND event_id = ?'),
  byRemote: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND remote_id = ?'),
  remotePrefix: db.raw.prepare("SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND (remote_id = ? OR substr(remote_id, 1, length(?) + 1) = ? || '#')"),
  ofOrigin: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND origin = ?'),
  isCopy: db.raw.prepare("SELECT 1 FROM cal_map WHERE user_id = ? AND event_id = ? AND origin = 'remote'"),
  saveMap: db.raw.prepare(`INSERT INTO cal_map (user_id, provider, event_id, remote_id, origin, etag, raptor_updated, snapshot, series)
    VALUES (@user_id, @provider, @event_id, @remote_id, @origin, @etag, @raptor_updated, @snapshot, @series)
    ON CONFLICT(user_id, provider, event_id) DO UPDATE SET remote_id = excluded.remote_id, origin = excluded.origin, etag = excluded.etag,
    raptor_updated = excluded.raptor_updated, snapshot = excluded.snapshot, series = excluded.series`),
  delMap: db.raw.prepare('DELETE FROM cal_map WHERE user_id = ? AND provider = ? AND event_id = ?'),
  delMaps: db.raw.prepare('DELETE FROM cal_map WHERE user_id = ? AND provider = ?'),
  event: db.raw.prepare('SELECT * FROM events WHERE id = ?'),
};
function setLink(userId, provider, fields) {
  const keys = Object.keys(fields);
  db.raw.prepare(`UPDATE cal_links SET ${keys.map((k) => `${k} = @${k}`).join(', ')} WHERE user_id = @user_id AND provider = @provider`)
    .run({ ...fields, user_id: userId, provider });
}

// ── Credenziali cifrate ──────────────────────────────────────
let KEY = null;
function key() {
  if (KEY) return KEY;
  const file = path.join(path.dirname(process.env.DB_PATH || path.join(__dirname, '..', 'data', 'raptor.db')), 'calendari.key');
  if (!fs.existsSync(file)) fs.writeFileSync(file, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
  KEY = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
  return KEY;
}
function seal(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return 'v1:' + Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64');
}
function unseal(s) {
  if (!s) return {};
  try {
    const b = Buffer.from(String(s).slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
  } catch {
    // Chiave cambiata o persa (per esempio dopo un ripristino senza calendari.key).
    throw new Error('Credenziali non leggibili: ricollega il calendario');
  }
}

// ── HTTP ─────────────────────────────────────────────────────
// Un connettore può avere la sua (CalDAV); nelle prove si sostituiscono tutte.
let testFetch = null;
const fetchFn = (...a) => (testFetch || fetch)(...a);
const _setFetch = (f) => { testFetch = f; tokens.clear(); };

// ── Contesto di un collegamento (utente + connettore) ────────
const tokens = new Map();
function makeCtx(link) {
  const p = providers.get(link.provider);
  const uid = link.user_id;
  const ctx = {
    link, p, uid,
    secret: unseal(link.secret),
    state: link.state ? JSON.parse(link.state) : {},
    saveState(patch) { Object.assign(ctx.state, patch); setLink(uid, p.id, { state: JSON.stringify(ctx.state) }); },
    saveSecret(patch) { Object.assign(ctx.secret, patch); setLink(uid, p.id, { secret: seal(ctx.secret) }); },
    // Token di accesso OAuth, rinnovato con il refresh token.
    async token() {
      const k = `${uid}:${p.id}`;
      const c = tokens.get(k);
      if (c && c.exp > Date.now() + 60000) return c.access;
      const t = await p.oauth.refresh(ctx.secret.refresh_token, oauthPost);
      if (t.refresh_token && t.refresh_token !== ctx.secret.refresh_token) ctx.saveSecret({ refresh_token: t.refresh_token });
      tokens.set(k, { access: t.access_token, exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 });
      return t.access_token;
    },
    dropToken() { tokens.delete(`${uid}:${p.id}`); },
    // Richiesta HTTP con l'autenticazione del connettore e i tentativi su 429/503.
    async http(url, { method = 'GET', headers = {}, body, timeout = 30000 } = {}) {
      for (let attempt = 0; ; attempt++) {
        const res = await (testFetch || p.fetch || fetch)(url, { method, body, signal: AbortSignal.timeout(timeout), headers: { ...(await p.authHeaders(ctx)), ...headers } });
        if ((res.status === 429 || res.status === 503 || res.status === 504) && attempt < 3) {
          const wait = Math.min(30, Number(res.headers.get('retry-after')) || 2 ** attempt * 2);
          await new Promise((r) => setTimeout(r, wait * 1000));
          continue;
        }
        if (res.status === 401 && attempt === 0 && p.oauth) { ctx.dropToken(); continue; }
        const text = res.status === 204 ? '' : await res.text();
        return { status: res.status, ok: res.ok, headers: res.headers, text, json: () => (text ? JSON.parse(text) : null) };
      }
    },
    mapByRemote: (rid) => q.byRemote.get(uid, p.id, rid),
    mapByEvent: (eid) => q.byEvent.get(uid, p.id, eid),
    mapsOf: (origin) => q.ofOrigin.all(uid, p.id, origin),
    mapsUnder: (rid) => q.remotePrefix.all(uid, p.id, rid, rid, rid),
    event: (eid) => q.event.get(eid),
    upsertItem: (item) => upsertItem(ctx, item),
    removeRemote: (rid) => { const m = q.byRemote.get(uid, p.id, rid); if (m) removeLocal(ctx, m); return !!m; },
    removeMap: (m) => removeLocal(ctx, m),
    addSkip: (masterRid, date) => addSkip(ctx, masterRid, date),
    refresh: (m) => refresh(ctx, m),
    reconcile: (seen, start, end) => reconcile(ctx, seen, start, end),
  };
  return ctx;
}

// ── OAuth (codice + PKCE), uguale per Microsoft e Google ─────
async function oauthPost(url, params) {
  const res = await fetchFn(url, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) {
    throw new HttpError(res.status, j.error === 'invalid_grant' ? 'Accesso scaduto: ricollega il calendario' : `Accesso rifiutato: ${String(j.error_description || j.error || 'HTTP ' + res.status).split('\r\n')[0]}`, j.error);
  }
  return j;
}
const b64url = (buf) => buf.toString('base64url');
function startOAuth(providerId, redirectUri) {
  const p = providers.get(providerId);
  if (!p?.oauth || !p.enabled()) throw new Error('Calendario non attivo sul server');
  const state = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  return { url: p.oauth.authorizeUrl({ redirectUri, state, challenge }), pending: { provider: providerId, state, verifier, redirectUri } };
}
async function finishOAuth(userId, pending, code) {
  const p = providers.get(pending.provider);
  const t = await p.oauth.exchange({ code, redirectUri: pending.redirectUri, verifier: pending.verifier }, oauthPost);
  if (!t.refresh_token) throw new Error('Il servizio non ha dato un refresh token');
  tokens.set(`${userId}:${p.id}`, { access: t.access_token, exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 });
  return saveConnection(userId, p, { refresh_token: t.refresh_token }, t);
}
// Collegamento con utente e password (CalDAV).
async function connectWithPassword(userId, providerId, input) {
  const p = providers.get(providerId);
  if (!p?.connect || !p.enabled()) throw new Error('Calendario non attivo sul server');
  const { secret, state } = await p.connect(input, (link) => makeCtx(link), fetchFn);
  return saveConnection(userId, p, secret, null, state);
}
async function saveConnection(userId, p, secret, tokenResponse, state = {}) {
  const prev = q.link.get(userId, p.id);
  q.insLink.run({ user_id: userId, provider: p.id, account: null, secret: seal(secret), state: JSON.stringify(state), created_at: Date.now() });
  const ctx = makeCtx(q.link.get(userId, p.id));
  const account = await p.account(ctx, tokenResponse);
  // Un altro account: si riparte da zero con gli abbinamenti.
  if (prev && prev.account && prev.account !== account) { dropCopies(ctx); setLink(userId, p.id, { raptor_rev: 0 }); }
  setLink(userId, p.id, { account });
  kick(userId, 0);
  return account;
}

// ── Scritture in Raptor ──────────────────────────────────────
// Si passa da applyChanges: rev nuovo, così telefoni e browser lo ricevono.
function saveRaptor(userId, id, fields) {
  const cur = q.event.get(id);
  if (cur && cur.user_id !== userId) return null;
  const row = { color: null, repeat: 'none', skip: null, ...(cur || {}), ...fields, id, created_at: cur?.created_at || Date.now(), updated_at: Math.max(Date.now(), (cur?.updated_at || 0) + 1) };
  delete row.user_id; delete row.rev;
  db.applyChanges(userId, { events: [row] }, [], [], 'calendario');
  return q.event.get(id);
}
const eventIdFor = (uid, pid, rid) => `${pid.slice(0, 2)}-` + crypto.createHash('sha256').update(`${uid}:${pid}:${rid}`).digest('base64url').slice(0, 40);

// Campi confrontati per capire cosa è cambiato da una parte o dall'altra.
const SNAP = ['title', 'notes', 'location', 'start_date', 'start_time', 'end_date', 'end_time', 'remind', 'remind_offset'];
function norm(e) {
  const c = db.cleanEvent({ ...e, id: e.id || 'x' });
  if (c.remind === 'alarm') c.remind = 'notify';
  return c;
}
function snapshotOf(e, series) {
  const c = norm(e);
  const s = {};
  for (const k of SNAP) s[k] = c[k];
  if (series) { s.repeat = c.repeat; s.skip = c.skip || ''; }
  return s;
}

function removeLocal(ctx, m) {
  const cur = q.event.get(m.event_id);
  if (cur && cur.user_id === ctx.uid && !cur.deleted) saveRaptor(ctx.uid, m.event_id, { deleted: 1 });
  q.delMap.run(ctx.uid, ctx.p.id, m.event_id);
}

// item: { rid, etag, modifiedAt, cancelled, series, skipReplace, fields }
function applyIncoming(ctx, eventId, item, m) {
  const { uid, p } = ctx;
  if (m && m.etag && item.etag && m.etag === item.etag) return;
  if (item.cancelled) { if (m) removeLocal(ctx, m); return; }
  const cur = q.event.get(eventId);
  if (cur && cur.user_id !== uid) return;
  // Modificato in Raptor e non ancora inviato, e più recente: vince Raptor.
  if (m && cur && !cur.deleted && cur.updated_at !== m.raptor_updated && cur.updated_at > (item.modifiedAt || 0)) return;
  const origin = m?.origin || 'remote';
  const fields = { ...item.fields };
  const series = item.series ? 1 : 0;
  if (series) {
    if (!M.isRepeat(fields.repeat)) delete fields.repeat;
    const mine = cur?.skip ? cur.skip.split(',') : [];
    const theirs = fields.skip ? String(fields.skip).split(',') : [];
    fields.skip = [...new Set(item.skipReplace ? theirs : [...mine, ...theirs])].filter(Boolean).sort().join(',') || null;
  } else if (origin === 'remote') { fields.repeat = 'none'; fields.skip = null; }
  else { delete fields.repeat; delete fields.skip; }
  if (cur?.remind === 'alarm' && fields.remind === 'notify') fields.remind = 'alarm';
  if (!m) fields.deleted = 0; // esiste dall'altra parte
  const saved = saveRaptor(uid, eventId, fields);
  if (!saved) return;
  if (saved.deleted) return void q.delMap.run(uid, p.id, eventId);
  const isSeries = series || (origin === 'raptor' && M.isRepeat(saved.repeat)) ? 1 : 0;
  q.saveMap.run({ user_id: uid, provider: p.id, event_id: eventId, remote_id: item.rid, origin, etag: item.etag || null,
    raptor_updated: saved.updated_at, snapshot: JSON.stringify(snapshotOf(saved, isSeries)), series: isSeries });
}

function upsertItem(ctx, item) {
  const m = ctx.mapByRemote(item.rid);
  if (!m && item.cancelled) return;
  applyIncoming(ctx, m ? m.event_id : eventIdFor(ctx.uid, ctx.p.id, item.rid), item, m);
}

// Una volta della serie cancellata o spostata dall'altra parte: in Raptor si salta.
function addSkip(ctx, masterRid, date) {
  const m = ctx.mapByRemote(masterRid);
  if (!m || !m.series) return;
  const cur = q.event.get(m.event_id);
  if (!cur || cur.deleted || cur.user_id !== ctx.uid) return; // passato ad altri: non è più da aggiornare
  const skip = new Set(cur.skip ? cur.skip.split(',') : []);
  if (skip.has(date)) return;
  skip.add(date);
  const saved = saveRaptor(ctx.uid, cur.id, { skip: [...skip].sort().join(',') });
  if (!saved) return;
  q.saveMap.run({ ...m, raptor_updated: saved.updated_at, snapshot: JSON.stringify(snapshotOf(saved, 1)) });
}

async function refresh(ctx, m) {
  const item = await ctx.p.get(ctx, m.remote_id, m);
  if (!item || item.cancelled) return removeLocal(ctx, m);
  applyIncoming(ctx, m.event_id, item, { ...m, etag: null });
}

// Rilettura completa: quello che non c'è più dall'altra parte sparisce anche qui.
async function reconcile(ctx, seen, start, end) {
  for (const m of ctx.mapsOf('remote')) {
    if (seen.has(m.remote_id)) continue;
    const e = q.event.get(m.event_id);
    if (!e || (e.start_date >= start && e.start_date < end) || M.isRepeat(e.repeat)) removeLocal(ctx, m);
  }
  for (const m of ctx.mapsOf('raptor')) {
    if (seen.has(m.remote_id)) continue;
    const e = q.event.get(m.event_id);
    if (e && !e.deleted && ((e.start_date >= start && e.start_date < end) || m.series)) await refresh(ctx, m);
  }
}

// ── Raptor → esterno ─────────────────────────────────────────
async function pushOne(ctx, e) {
  const { uid, p } = ctx;
  const m = ctx.mapByEvent(e.id);
  // Evento di un progetto condiviso che non si vede più (o interruttore spento): via la copia.
  if (e.user_id !== uid && !db.canSeeEvent(uid, e)) e = { ...e, deleted: 1 };
  if (m && m.raptor_updated === e.updated_at && !e.deleted) return; // scritto da noi
  if (e.deleted) {
    if (m) { await p.remove(ctx, m); q.delMap.run(uid, p.id, e.id); }
    return;
  }
  if (!m) {
    if (q.isCopy.get(uid, e.id)) return; // copia da un altro calendario
    // Nato in un calendario esterno (eventIdFor) e tornato da una copia: là c'è già.
    if (M.EXTERNAL_ID.test(e.id) && e.user_id === uid) return;
    // Eventi vecchi già passati non si copiano al primo collegamento.
    if (!M.isRepeat(e.repeat) && M.evEnd(e) < M.addDays(M.today(), -PAST_DAYS)) return;
    const series = M.isRepeat(e.repeat) ? 1 : 0;
    const r = await p.create(ctx, norm(e));
    q.saveMap.run({ user_id: uid, provider: p.id, event_id: e.id, remote_id: r.rid, origin: 'raptor', etag: r.etag || null,
      raptor_updated: e.updated_at, snapshot: JSON.stringify(snapshotOf(e, series)), series });
    return;
  }
  const series = m.origin === 'raptor' ? (M.isRepeat(e.repeat) || m.series ? 1 : 0) : m.series;
  const want = snapshotOf(e, series);
  const before = JSON.parse(m.snapshot || '{}');
  const changed = Object.keys(want).filter((k) => JSON.stringify(want[k]) !== JSON.stringify(before[k]));
  let etag = m.etag, rid = m.remote_id;
  if (changed.length) {
    try {
      const r = await p.update(ctx, m, norm(e), changed, before);
      if (r?.etag !== undefined) etag = r.etag;
      if (r?.rid) rid = r.rid;
    } catch (err) {
      if (err.status === 404 || err.status === 410) return removeLocal(ctx, m); // non c'è più dall'altra parte
      // Modifica rifiutata (es. riunione di un altro): torna la versione esterna.
      if (err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 401) return refresh(ctx, m);
      throw err;
    }
  }
  const nowSeries = m.origin === 'raptor' ? (M.isRepeat(e.repeat) ? 1 : 0) : m.series;
  q.saveMap.run({ ...m, remote_id: rid, etag, raptor_updated: e.updated_at, snapshot: JSON.stringify(snapshotOf(e, nowSeries)), series: nowSeries });
}

// Copie di eventi condivisi che l'utente non deve più vedere (interruttore
// spento, progetto lasciato): si tolgono dal calendario esterno.
async function dropUnseen(ctx) {
  for (const m of ctx.mapsOf('raptor')) {
    const e = q.event.get(m.event_id);
    if (e && e.user_id !== ctx.uid && !db.canSeeEvent(ctx.uid, e)) {
      try { await ctx.p.remove(ctx, m); } catch (err) { if (!(err.status === 404 || err.status === 410)) throw err; }
      q.delMap.run(ctx.uid, ctx.p.id, m.event_id);
    }
  }
}
async function pushChanges(ctx) {
  await dropUnseen(ctx);
  for (let round = 0; round < 50; round++) {
    const rows = db.calEventsAfter(ctx.uid, ctx.link.raptor_rev);
    if (!rows.length) return;
    for (const e of rows) {
      try { await pushOne(ctx, e); } catch (err) {
        // Errore del singolo evento (dati rifiutati): si segnala e si va avanti.
        if (!(err.status >= 400 && err.status < 500) || err.status === 429 || err.status === 401) throw err;
        console.warn(`[calendari] ${ctx.p.id}: evento non inviato`, e.id, err.message);
        ctx.pushError = `«${e.title}»: ${err.message}`;
      }
      ctx.link.raptor_rev = e.rev;
      setLink(ctx.uid, ctx.p.id, { raptor_rev: e.rev });
    }
  }
}

// ── Giro di sincronizzazione ─────────────────────────────────
const running = new Map();
const timers = new Map();
function syncLink(userId, providerId) {
  const k = `${userId}:${providerId}`;
  if (running.has(k)) return running.get(k);
  const run = (async () => {
    const link = q.link.get(userId, providerId);
    const p = providers.get(providerId);
    if (!link || !p || !p.enabled()) return;
    let ctx = null;
    try {
      // Dentro il try: credenziali non leggibili (chiave persa) o stato
      // rovinato finiscono in last_error invece di fermare il server.
      ctx = makeCtx(link);
      await pushChanges(ctx);
      await p.pull(ctx);
      await pushChanges(ctx);
      setLink(userId, providerId, { last_sync: Date.now(), last_error: ctx.pushError || null });
    } catch (err) {
      console.warn(`[calendari] ${providerId} utente ${userId}:`, err.message);
      setLink(userId, providerId, { last_error: err.message });
    }
  })().finally(() => running.delete(k));
  running.set(k, run);
  return run;
}
const syncUser = (userId, providerId = null) => Promise.all(q.linksOf.all(userId).filter((l) => !providerId || l.provider === providerId).map((l) => syncLink(userId, l.provider)));

// Dopo una modifica in Raptor: si invia dopo qualche secondo.
function kick(userId, delay = 3000) {
  if (!q.linksOf.all(userId).length) return;
  clearTimeout(timers.get(userId));
  const t = setTimeout(() => { timers.delete(userId); syncUser(userId); }, delay);
  t.unref?.();
  timers.set(userId, t);
}

let interval = null;
function start() {
  if (interval || !enabledProviders().length) return;
  const tick = () => {
    for (const l of q.all.all()) {
      const p = providers.get(l.provider);
      if (p?.enabled() && Date.now() - (l.last_sync || 0) >= p.pollMs() - 5000) syncLink(l.user_id, l.provider);
    }
  };
  interval = setInterval(tick, 30000);
  interval.unref();
  setTimeout(tick, 10000).unref();
  console.log('[calendari] attivi:', enabledProviders().map((p) => p.label).join(', '));
}

function status(userId) {
  return [...providers.values()].filter((p) => p.enabled()).map((p) => {
    const l = q.link.get(userId, p.id);
    return { id: p.id, label: p.label, kind: p.oauth ? 'oauth' : 'password', hint: p.hint || '', connected: !!l, account: l?.account || null, lastSync: l?.last_sync || null, error: l?.last_error || null };
  });
}

// Copie in Raptor degli eventi esterni: via (il calendario esterno resta com'è).
function dropCopies(ctx) {
  for (const m of ctx.mapsOf('remote')) removeLocal(ctx, m);
  q.delMaps.run(ctx.uid, ctx.p.id);
}
function disconnect(userId, providerId) {
  const link = q.link.get(userId, providerId);
  if (!link) return;
  // Senza makeCtx: scollegare deve riuscire anche con credenziali non più leggibili.
  if (providers.has(providerId)) dropCopies({ uid: userId, p: providers.get(providerId), mapsOf: (origin) => q.ofOrigin.all(userId, providerId, origin) });
  else q.delMaps.run(userId, providerId);
  q.delLink.run(userId, providerId);
  tokens.delete(`${userId}:${providerId}`);
}

// Interruttore «anche condivisi» cambiato: si ripassano tutti gli eventi.
function resetUser(userId) {
  db.raw.prepare('UPDATE cal_links SET raptor_rev = 0 WHERE user_id = ?').run(userId);
  kick(userId, 0);
}
module.exports = { resetUser, register, providers, enabledProviders, startOAuth, finishOAuth, connectWithPassword, syncUser, kick, start, status, disconnect, _setFetch, _internal: { seal, unseal, snapshotOf } };
