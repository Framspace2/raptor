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
// - Una ripetizione che fuori non si sa scrivere resta in Raptor, con un avviso.
// - Conflitti: vince la modifica più recente, come nel resto di Raptor.
// - Le credenziali (refresh token, password) sono cifrate nel database con una
//   chiave in DATA_DIR/calendari.key.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../db');
const M = require('../public/js/model.js');
const { HttpError, seriesKey, sameSeries, outward, moveTo, rruleOf, PAST_DAYS } = require('./common');

const providers = new Map();
const register = (p) => providers.set(p.id, p);
const enabledProviders = () => [...providers.values()].filter((p) => p.enabled());

// Le tabelle cal_links e cal_map nascono in db.js, con le altre.

const q = {
  link: db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ? AND provider = ?'),
  linksOf: db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ?'),
  all: db.raw.prepare('SELECT user_id, provider, last_sync FROM cal_links'),
  insLink: db.raw.prepare(`INSERT INTO cal_links (user_id, provider, account, secret, state, created_at) VALUES (@user_id, @provider, @account, @secret, @state, @created_at)
    ON CONFLICT(user_id, provider) DO UPDATE SET account = excluded.account, secret = excluded.secret, state = excluded.state, last_error = NULL`),
  delLink: db.raw.prepare('DELETE FROM cal_links WHERE user_id = ? AND provider = ?'),
  byEvent: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND event_id = ?'),
  byRemote: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND remote_id = ?'),
  // Due ricerche unite, e non un OR: così si usa l'indice. «$» viene subito dopo «#».
  remotePrefix: db.raw.prepare(`SELECT * FROM cal_map WHERE user_id = @u AND provider = @p AND remote_id = @r
    UNION ALL SELECT * FROM cal_map WHERE user_id = @u AND provider = @p AND remote_id >= @r || '#' AND remote_id < @r || '$'`),
  ofOrigin: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND origin = ?'),
  isCopy: db.raw.prepare("SELECT 1 FROM cal_map WHERE user_id = ? AND event_id = ? AND origin = 'remote'"),
  saveMap: db.raw.prepare(`INSERT INTO cal_map (user_id, provider, event_id, remote_id, origin, etag, raptor_updated, snapshot, series)
    VALUES (@user_id, @provider, @event_id, @remote_id, @origin, @etag, @raptor_updated, @snapshot, @series)
    ON CONFLICT(user_id, provider, event_id) DO UPDATE SET remote_id = excluded.remote_id, origin = excluded.origin, etag = excluded.etag,
    raptor_updated = excluded.raptor_updated, snapshot = excluded.snapshot, series = excluded.series`),
  delMap: db.raw.prepare('DELETE FROM cal_map WHERE user_id = ? AND provider = ? AND event_id = ?'),
  delMaps: db.raw.prepare('DELETE FROM cal_map WHERE user_id = ? AND provider = ?'),
  event: db.raw.prepare('SELECT * FROM events WHERE id = ?'),
  taken: db.raw.prepare(`SELECT 1 FROM cal_links l JOIN cal_map m ON m.user_id = l.user_id AND m.provider = l.provider AND m.event_id = ?
    WHERE l.provider = ? AND m.remote_id = ? AND l.user_id != ?`),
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

// Il servizio ha rifiutato proprio questa richiesta: riprovare non serve. Non lo
// sono credenziali (401), attese (408) e limiti di frequenza (429).
const rejected = (err) => err.status >= 400 && err.status < 500 && ![401, 408, 429].includes(err.status);

// ── Contesto di un collegamento (utente + connettore) ────────
const tokens = new Map();
// draft: il token di un collegamento non ancora salvato (saveConnection). Con
// quello il contesto non scrive niente nel DB e non tocca il token in uso.
function makeCtx(link, draft = null) {
  const p = providers.get(link.provider);
  const uid = link.user_id;
  const ctx = {
    link, p, uid,
    sealed: link.secret,
    // Durante un giro l'utente può scollegare o ricollegare: da lì in poi questo
    // giro non deve più scrivere niente. Il segreto cifrato è diverso ogni volta.
    live: () => !ctx.round || q.link.get(uid, p.id)?.secret === ctx.sealed,
    check() { if (!ctx.live()) throw new Error('Collegamento cambiato durante la sincronizzazione'); },
    secret: unseal(link.secret),
    state: link.state ? JSON.parse(link.state) : {},
    saveState(patch) { ctx.check(); Object.assign(ctx.state, patch); if (!draft) setLink(uid, p.id, { state: JSON.stringify(ctx.state) }); },
    saveSecret(patch) { ctx.check(); Object.assign(ctx.secret, patch); ctx.sealed = seal(ctx.secret); if (!draft) setLink(uid, p.id, { secret: ctx.sealed }); },
    // Token di accesso OAuth, rinnovato con il refresh token.
    async token() {
      const k = `${uid}:${p.id}`;
      const c = draft ? draft.token : tokens.get(k);
      if (c && c.exp > Date.now() + 60000) return c.access;
      const t = await p.oauth.refresh(ctx.secret.refresh_token, oauthPost);
      ctx.check(); // ricollegato intanto: questo token è dell'account di prima
      if (t.refresh_token && t.refresh_token !== ctx.secret.refresh_token) ctx.saveSecret({ refresh_token: t.refresh_token });
      const fresh = tokenOf(t);
      if (draft) draft.token = fresh; else tokens.set(k, fresh);
      return t.access_token;
    },
    dropToken() { if (draft) draft.token = null; else tokens.delete(`${uid}:${p.id}`); },
    // Richiesta HTTP con l'autenticazione del connettore e i tentativi su 429/503.
    // Con `once` (le creazioni) un 503 o 504 non si ripete: può essere andata a
    // buon fine lo stesso. Ci pensa il giro dopo, che prima di creare cerca.
    async http(url, { method = 'GET', headers = {}, body, timeout = 30000, once = false } = {}) {
      for (let attempt = 0; ; attempt++) {
        ctx.check();
        const res = await (testFetch || p.fetch || fetch)(url, { method, body, signal: AbortSignal.timeout(timeout), headers: { ...(await p.authHeaders(ctx)), ...headers } });
        const text = res.status === 204 ? '' : await res.text();
        ctx.check();
        const status = p.limited?.(res.status, text) ? 429 : res.status;
        if ((status === 429 || (!once && (res.status === 503 || res.status === 504))) && attempt < 3) {
          const wait = Math.min(30, Number(res.headers.get('retry-after')) || 2 ** attempt * 2);
          await new Promise((r) => setTimeout(r, wait * 1000));
          continue;
        }
        if (res.status === 401 && attempt === 0 && p.oauth) { ctx.dropToken(); continue; }
        return { status, ok: res.ok, headers: res.headers, text, json: () => (text ? JSON.parse(text) : null) };
      }
    },
    mapByRemote: (rid) => q.byRemote.get(uid, p.id, rid),
    mapByEvent: (eid) => q.byEvent.get(uid, p.id, eid),
    mapsOf: (origin) => q.ofOrigin.all(uid, p.id, origin),
    mapsUnder: (rid) => q.remotePrefix.all({ u: uid, p: p.id, r: rid }),
    upsertItem: (item) => upsertItem(ctx, item),
    removeRemote: (rid) => { const m = q.byRemote.get(uid, p.id, rid); if (m) removeLocal(ctx, m); },
    removeMap: (m) => removeLocal(ctx, m),
    addSkip: (masterRid, date) => addSkip(ctx, masterRid, date),
    refresh: (m) => refresh(ctx, m),
    known: (rid, mark) => knownRules(ctx, rid, mark),
    keeps: (item) => keeps(ctx, item),
    reconcile: (seen, start, end) => reconcile(ctx, seen, start, end),
  };
  return ctx;
}

const tokenOf = (t) => ({ access: t.access_token, exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 });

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
  return saveConnection(userId, p, { refresh_token: t.refresh_token }, t);
}
// Collegamento con utente e password (CalDAV).
async function connectWithPassword(userId, providerId, input) {
  const p = providers.get(providerId);
  if (!p?.connect || !p.enabled()) throw new Error('Calendario non attivo sul server');
  const { secret, state } = await p.connect(input, (link) => makeCtx(link));
  return saveConnection(userId, p, secret, null, state);
}
async function saveConnection(userId, p, secret, tokenResponse, state = {}) {
  // Prima si chiede di chi è l'account, poi si scrive: se il servizio non
  // risponde il collegamento di prima resta com'era. Se no gli abbinamenti di un
  // account resterebbero con le credenziali di un altro, dove le copie non ci
  // sono, e gli eventi sembrerebbero eliminati.
  const draft = { token: tokenResponse ? tokenOf(tokenResponse) : null };
  const asked = makeCtx({ user_id: userId, provider: p.id, secret: seal(secret), state: JSON.stringify(state) }, draft);
  const account = await p.account(asked, tokenResponse);
  // Da qui non si aspetta più niente: nessun giro può mettersi in mezzo.
  const prev = q.link.get(userId, p.id);
  const prevState = prev?.state ? JSON.parse(prev.state) : {};
  q.insLink.run({ user_id: userId, provider: p.id, account, secret: asked.sealed, state: JSON.stringify(asked.state), created_at: Date.now() });
  if (draft.token) tokens.set(`${userId}:${p.id}`, draft.token); else tokens.delete(`${userId}:${p.id}`);
  const ctx = makeCtx(q.link.get(userId, p.id));
  // Un altro account, o un altro calendario: si riparte da zero con gli abbinamenti.
  const before = prevState.calendar || prevState.collection, now = p.calendar(ctx);
  if (prev && ((prev.account && prev.account !== account) || (before && before !== now))) restart(ctx);
  else if (prevState.marked) ctx.saveState({ calendar: before, marked: true, rules: prevState.rules });
  if (prevState.parts) ctx.saveState({ parts: prevState.parts });
  pauses.delete(`${userId}:${p.id}`);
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

// ── Ripetizioni che di là non ci sono ────────────────────────
// L'evento si ripete in Raptor ma fuori quella ripetizione non si scrive:
// nessun calendario la sa esprimere (outward), l'evento è nato di là e il
// connettore non può farne una serie, o l'abbinamento dice di fermarsi. Quello
// che c'è fuori resta com'è: giorni, ore e ripetizione non si mandano, il resto
// sì. L'avviso lo dà status().
// L'abbinamento dice di fermarsi (snapshot.stop) finché la ripetizione di Raptor
// non cambia: «foreign» se là ne hanno data una che Raptor non sa leggere,
// «refused» se il servizio ha rifiutato questa.
const WHEN = ['start_date', 'start_time', 'end_date', 'end_time'];
const HELD = [...WHEN, 'repeat', 'skip'];
const canRepeat = (p, m) => !m || !!m.series || m.origin === 'raptor' || !!p.canRepeat?.(m.remote_id);
const stopKey = (e, why) => [e.repeat, M.stepOf(e), ...(why === 'refused' ? [e.start_date] : [])].join('|');
const stopOf = (e, m) => { const s = m?.snapshot && JSON.parse(m.snapshot).stop; return s && s.key === stopKey(e, s.why) ? s.why : null; };
const held = (p, e, m) => M.isRepeat(e.repeat) && (!outward(e) || !canRepeat(p, m) || !!stopOf(e, m));
// Com'è fuori un evento appena mandato: una serie può partire più avanti (outward).
const sentAs = (e, series) => snapshotOf((series && outward(e)) || e, series);
// Le regole con cui una serie esterna è già abbinata a un evento di Raptor.
function knownRules(ctx, rid, mark) {
  const m = ctx.mapByRemote(rid);
  const e = m ? m.series && q.event.get(m.event_id) : mark && ownCopy(ctx, { rid, mark });
  return e ? [e.repeat, m?.snapshot && JSON.parse(m.snapshot).repeat].filter(Boolean) : [];
}
// Fuori la serie ha una regola che Raptor non sa ripetere. Di solito diventa le
// sue volte, una per una (in Outlook no: resta, con l'avviso); non se la ripetizione di Raptor è di un altro, è più
// recente, o già prima non era quella di fuori: allora l'evento resta.
function keeps(ctx, item) {
  const m = ctx.mapByRemote(item.rid), cur = m && q.event.get(m.event_id);
  if (!cur || cur.deleted) return false;
  return cur.user_id !== ctx.uid || held(ctx.p, cur, m) || (cur.updated_at !== m.raptor_updated && cur.updated_at > (item.modifiedAt || 0));
}

// item: { rid, etag, modifiedAt, cancelled, series, unreadable, skipReplace, fields }
function applyIncoming(ctx, eventId, item, m) {
  const { uid, p } = ctx;
  if (m && m.etag && item.etag && m.etag === item.etag) return;
  if (item.cancelled) { if (m) removeLocal(ctx, m); return; }
  const cur = q.event.get(eventId);
  if (cur && cur.user_id !== uid) {
    // Copia di un evento di un altro, qui in sola lettura: fuori torna la
    // versione di Raptor. Un evento nato fuori invece resta di chi lo ha là.
    // Senza un etag di prima non si sa se è cambiato davvero: si prende nota e basta.
    const known = m && (m.etag || m.was);
    if (!m || m.origin !== 'raptor' || known === item.etag) return;
    q.saveMap.run({ ...m, etag: item.etag || null, ...(known ? { raptor_updated: 0, snapshot: JSON.stringify(snapshotOf(item.fields, item.series)) } : {}) });
    return;
  }
  // Modificato in Raptor e non ancora inviato, e più recente: vince Raptor.
  if (m && cur && !cur.deleted && cur.updated_at !== m.raptor_updated && cur.updated_at > (item.modifiedAt || 0)) return;
  const origin = m?.origin || 'remote';
  const fields = { ...item.fields };
  const series = item.series ? 1 : 0;
  const before = m?.snapshot ? JSON.parse(m.snapshot) : {};
  // Di nuovo una regola che si legge: non c'è più da stare fermi.
  const apart = !!cur && !!m && (item.unreadable || (held(p, cur, m) && !(series && stopOf(cur, m) === 'foreign')));
  // Una ripetizione di Raptor ancora da mandare (vedi resendRules). Se intanto
  // là ne hanno data un'altra, più recente, vale quella. Se manca solo la fine
  // no: è proprio quella che non era mai stata mandata.
  const unsent = !!m?.series && m.raptor_updated === 0 && before.repeat === undefined && !before.stop
    && !(M.isRepeat(fields.repeat) && ![cur?.repeat, cur?.repeat.replace(/;UNTIL=\d+/, '')].some((r) => sameSeries(r, fields.repeat, fields.start_date)));
  const there = snapshotOf(item.fields, series);
  if (apart) {
    // Giorni e ore di fuori contano solo se lì sono cambiati.
    if (WHEN.every((k) => there[k] === before[k])) for (const k of WHEN) delete fields[k];
  }
  if (series) {
    if (apart || unsent || !M.isRepeat(fields.repeat) || (cur && sameSeries(cur.repeat, fields.repeat, fields.start_date))) delete fields.repeat;
    else Object.assign(fields, { repeat_step: null, repeat_text: null });
    const mine = cur?.skip ? cur.skip.split(',') : [];
    const theirs = fields.skip ? String(fields.skip).split(',') : [];
    // La serie di là partiva già da quel giorno, dopo l'inizio di Raptor (outward):
    // non è uno spostamento.
    const day = fields.start_date;
    if (cur && !apart && cur.start_date < day && outward(cur)?.start_date === day) {
      const back = moveTo({ ...cur, ...fields }, cur.start_date);
      if (outward({ ...back, repeat: fields.repeat || cur.repeat })?.start_date === day) Object.assign(fields, { start_date: back.start_date, end_date: back.end_date });
    }
    fields.skip = [...new Set(item.skipReplace && !apart ? [...mine.filter((d) => d < day), ...theirs] : [...mine, ...theirs])].filter(Boolean).sort().join(',') || null;
  } else if (origin === 'remote' && (!m || m.series)) { fields.repeat = 'none'; fields.skip = null; }
  else { delete fields.repeat; delete fields.skip; }
  if (cur?.remind === 'alarm' && fields.remind === 'notify') fields.remind = 'alarm';
  if (!m) fields.deleted = 0; // esiste dall'altra parte
  const saved = saveRaptor(uid, eventId, fields);
  if (!saved) return;
  if (saved.deleted) return void q.delMap.run(uid, p.id, eventId);
  const isSeries = series || (origin === 'raptor' && !apart && M.isRepeat(saved.repeat)) ? 1 : 0;
  const snapshot = sentAs(saved, isSeries);
  if (series) Object.assign(snapshot, { start_date: there.start_date, end_date: there.end_date });
  // Giorni saltati ancora da mandare fuori (vedi adopt): restano da mandare.
  const pending = unsent || (isSeries && origin === 'raptor' && m?.raptor_updated === 0);
  if (apart) {
    // Si annota com'è fuori: il giorno che la ripetizione si può scrivere, parte tutto.
    for (const k of HELD) snapshot[k] = there[k];
    if (item.unreadable) Object.assign(snapshot, { repeat: undefined, stop: { why: 'foreign', key: stopKey(saved, 'foreign') } });
    else snapshot.stop = before.stop;
  } else if (pending) {
    snapshot.skip = before.skip || '';
    if (unsent) delete snapshot.repeat;
  }
  // Giorni saltati in Raptor e mai mandati (vedi pushOne): fuori non ci sono.
  else if (isSeries && m?.snapshot && snapshot.skip) {
    const out = new Set([before.skip, series && item.fields.skip].filter(Boolean).join(',').split(','));
    snapshot.skip = snapshot.skip.split(',').filter((d) => out.has(d)).join(',');
  }
  q.saveMap.run({ user_id: uid, provider: p.id, event_id: eventId, remote_id: item.rid, origin, etag: item.etag || null,
    raptor_updated: pending ? 0 : saved.updated_at, snapshot: JSON.stringify(snapshot), series: isSeries });
}

// ── Copie marcate (docs/adr/0014-copie-marcate-nei-calendari.md) ─
// Ogni evento creato fuori porta scritto da quale evento di Raptor viene. Così
// dopo un ricollegamento, o una creazione di cui si è persa la risposta, la
// copia si riconosce invece di farne un'altra. Il segno è «utente:evento»; in
// CalDAV è l'UID, senza utente.
const markOf = (uid, eventId) => `${uid}:${eventId}`;
function ownCopy(ctx, item) {
  if (!item.mark) return null;
  const [, u, id] = /^(\d*):(.+)$/.exec(item.mark) || [];
  if (!id || (u && Number(u) !== ctx.uid)) return null;
  const e = q.event.get(id);
  // Già abbinato: chi ha duplicato l'evento nel calendario vuole vederne due.
  // La copia di un altro utente nello stesso calendario resta un evento esterno.
  if (!e || ctx.mapByEvent(id) || q.taken.get(id, ctx.p.id, item.rid, ctx.uid)) return null;
  return e.user_id === ctx.uid || u || db.canSeeEvent(ctx.uid, e) ? e : null;
}
// Riabbina una copia: vale la versione più recente. Se è quella di Raptor
// l'abbinamento ricorda com'è fuori, con raptor_updated a 0: da rimandare. Per
// le serie i giorni saltati si confrontano a parte: fuori possono mancare.
function adopt(ctx, e, item) {
  if (item.series && sameSeries(e.repeat, item.fields.repeat, item.fields.start_date)) item = { ...item, fields: { ...item.fields, repeat: e.repeat } };
  const m = { user_id: ctx.uid, provider: ctx.p.id, event_id: e.id, remote_id: item.rid, origin: 'raptor', etag: null, raptor_updated: 0,
    snapshot: JSON.stringify(snapshotOf(item.fields, item.series)), series: item.series ? 1 : 0 };
  const out = JSON.parse(m.snapshot), here = sentAs(e, item.series);
  if (item.unreadable && e.user_id === ctx.uid) {
    delete out.repeat;
    m.snapshot = JSON.stringify({ ...out, stop: { why: 'foreign', key: stopKey(e, 'foreign') } });
  }
  if (m.snapshot === JSON.stringify(here)) return void q.saveMap.run({ ...m, etag: item.etag || null, raptor_updated: e.updated_at });
  const onlySkip = JSON.stringify({ ...out, skip: '' }) === JSON.stringify({ ...here, skip: '' }) && !item.skipReplace;
  if (onlySkip || e.user_id !== ctx.uid || (item.modifiedAt || 0) <= e.updated_at) return void q.saveMap.run({ ...m, etag: item.etag || null });
  applyIncoming(ctx, e.id, item, { ...m, raptor_updated: e.updated_at });
  const now = ctx.mapByEvent(e.id);
  const snap = now?.series ? JSON.parse(now.snapshot) : null;
  if (snap && snap.skip !== out.skip) q.saveMap.run({ ...now, raptor_updated: 0, snapshot: JSON.stringify({ ...snap, skip: out.skip }) });
}
// La serie era diventata le sue volte, una per una, perché fuori aveva una
// regola che Raptor non sa ripetere: l'evento l'ha eliminato quel passaggio, non
// l'utente. Lo si sa dalle volte ancora abbinate e da quando è stato eliminato:
// se lo elimina l'utente con il calendario collegato se ne va anche la copia, e
// se lo fa da scollegato è successo prima del collegamento.
const split = (ctx, e) => e.user_id === ctx.uid && e.updated_at >= ctx.link.created_at && (!e.project_id || db.projectRight(ctx.uid, e.project_id) >= 2);
// La regola si legge di nuovo: torna l'evento di prima, col suo colore e progetto.
function rejoin(ctx, e, item) {
  const back = saveRaptor(ctx.uid, e.id, { deleted: 0, ...(item.series ? {} : { repeat: 'none', repeat_step: null, repeat_text: null, skip: null }) });
  if (back && !back.deleted) applyIncoming(ctx, e.id, { ...item, skipReplace: true }, { user_id: ctx.uid, provider: ctx.p.id, event_id: e.id, remote_id: item.rid, origin: 'raptor', etag: null, raptor_updated: back.updated_at, snapshot: null, series: 1 });
}
function upsertItem(ctx, item) {
  const m = ctx.mapByRemote(item.rid);
  if (!m && item.cancelled) return;
  const mine = !m && ownCopy(ctx, item), id = m ? m.event_id : eventIdFor(ctx.uid, ctx.p.id, item.rid);
  if (mine) {
    // In Raptor c'erano le sue volte, una per una: chi le sostituisce ci dev'essere.
    const parts = !item.unreadable && ctx.mapsUnder(item.rid).some((x) => x.remote_id.includes('#'));
    if (!db.eventHidden(mine) && db.canSeeEvent(ctx.uid, mine)) {
      if (!mine.deleted) return adopt(ctx, mine, item);
      if (parts && split(ctx, mine)) rejoin(ctx, mine, item);
      if (ctx.mapByRemote(item.rid)) return;
    }
    // Eliminato o nascosto in Raptor mentre il calendario era scollegato: non
    // rientra come nuovo. Se però di qua se ne vedevano le volte, o la serie era
    // già entrata come evento esterno, resta quello: senza il progetto di prima.
    // La riga di un evento esterno già sostituito dall'originale è più vecchia: non conta.
    if (!parts && !(q.event.get(id)?.updated_at > mine.updated_at)) return;
  }
  applyIncoming(ctx, id, item, m);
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
  // Una modifica di Raptor ancora da mandare resta da mandare: fuori è cambiato
  // solo quel giorno.
  const out = m.snapshot ? JSON.parse(m.snapshot) : sentAs(saved, 1);
  out.skip = [...new Set([...String(out.skip || '').split(',').filter(Boolean), date])].sort().join(',');
  const sent = m.raptor_updated === cur.updated_at;
  q.saveMap.run({ ...m, raptor_updated: sent ? saved.updated_at : m.raptor_updated, snapshot: JSON.stringify(out) });
}

async function refresh(ctx, m) {
  const item = await ctx.p.get(ctx, m.remote_id, m);
  if (!item || item.cancelled) return removeLocal(ctx, m);
  applyIncoming(ctx, m.event_id, item, { ...m, etag: null, was: m.etag });
}

// Rilettura completa: quello che non c'è più dall'altra parte sparisce anche qui.
// Una serie finita prima della finestra no: non arriva più solo perché è passata.
async function reconcile(ctx, seen, start, end) {
  for (const m of ctx.mapsOf('remote')) {
    if (seen.has(m.remote_id)) continue;
    const e = q.event.get(m.event_id);
    if (!e || (e.start_date >= start && e.start_date < end) || (M.isRepeat(e.repeat) && goesOn(e, start))) removeLocal(ctx, m);
  }
  for (const m of ctx.mapsOf('raptor')) {
    if (seen.has(m.remote_id)) continue;
    const e = q.event.get(m.event_id);
    if (e && !e.deleted && ((e.start_date >= start && e.start_date < end) || m.series)) await refresh(ctx, m);
  }
}

// ── Raptor → esterno ─────────────────────────────────────────
// L'ultimo giorno in cui l'evento accade; una serie senza fine non ne ha.
const lastDay = (e) => { const rule = M.readRule(e.repeat); return !rule ? M.evEnd(e) : rule.until ? (rule.until > M.evEnd(e) ? rule.until : M.evEnd(e)) : '9999-12-31'; };
// Una serie che dal giorno «day» in poi accade ancora: la fine scritta può essere più in là dell'ultima volta.
const goesOn = (e, day) => { const last = lastDay(e); return last >= day && (last === '9999-12-31' || M.eventDays(e, day, last).length > 0); };
async function pushOne(ctx, e) {
  const { uid, p } = ctx;
  let m = ctx.mapByEvent(e.id);
  // Progetto archiviato o nel cestino: via la copia, ma solo se è nata da qui.
  if (db.eventHidden(e) && m?.origin !== 'remote') e = { ...e, deleted: 1 };
  // Evento di un progetto condiviso che non si vede più (o interruttore spento): via la copia.
  if (e.user_id !== uid && !db.canSeeEvent(uid, e)) e = { ...e, deleted: 1 };
  if (m && m.raptor_updated === e.updated_at && !e.deleted) return; // scritto da noi
  // Serie appena riabbinata: prima si rileggono le sue volte spostate, o le si
  // cancellerebbe come giorni saltati. La manda pushAgain, dopo la lettura.
  if (m && m.raptor_updated === 0 && m.series && !e.deleted && !ctx.pulled) return;
  if (e.deleted) {
    if (m) { await p.remove(ctx, m); q.delMap.run(uid, p.id, e.id); }
    return;
  }
  if (!m) {
    if (q.isCopy.get(uid, e.id)) return; // copia da un altro calendario
    // Nato in un calendario esterno (eventIdFor) e tornato da una copia: là c'è già.
    // Tranne le volte staccate dalla loro serie (keepParts): là non ci sono più.
    if (M.EXTERNAL_ID.test(e.id) && e.user_id === uid && !ctx.state.parts?.includes(e.id)) return;
    // Eventi vecchi già passati non si copiano al primo collegamento.
    if (lastDay(e) < M.addDays(M.today(), -PAST_DAYS)) return;
    // Una ricerca rifiutata (non un servizio fermo) non deve impedire di creare.
    const found = await p.find(ctx, e.id, markOf(uid, e.id)).catch((err) => {
      if (!rejected(err)) throw err;
      console.warn(`[calendari] ${p.id}: ricerca della copia non riuscita`, err.message);
      return null;
    });
    if (found && !q.taken.get(e.id, p.id, found.rid, uid)) {
      // Era entrata come evento esterno mentre questo non si vedeva: torna lui.
      ctx.removeRemote(found.rid);
      adopt(ctx, e, found);
      e = q.event.get(e.id);
      m = ctx.mapByEvent(e.id);
      if (!m || m.raptor_updated === e.updated_at || (m.series && !ctx.pulled)) return;
    }
  }
  // Resta solo in Raptor: una volta sola, là, sarebbe sbagliata (spec #137).
  if (!m && held(p, e)) return;
  if (!m) {
    const series = M.isRepeat(e.repeat) ? 1 : 0;
    const r = await p.create(ctx, norm(outward(e)), markOf(uid, e.id));
    q.saveMap.run({ user_id: uid, provider: p.id, event_id: e.id, remote_id: r.rid, origin: 'raptor', etag: r.etag || null,
      raptor_updated: e.updated_at, snapshot: JSON.stringify(sentAs(e, series)), series });
    if (ctx.state.parts?.includes(e.id)) ctx.saveState({ parts: ctx.state.parts.filter((id) => id !== e.id) });
    return;
  }
  const apart = held(p, e, m), repeats = M.isRepeat(e.repeat) && canRepeat(p, m);
  const series = m.series || repeats ? 1 : 0;
  const before = JSON.parse(m.snapshot || '{}');
  // Una serie nata fuori, con la regola che aveva: resta come è scritta là. «Il
  // 31» che salta i mesi corti in Raptor non si distingue. Se anche l'inizio è
  // quello, resta pure lui, fuori dalla regola o no.
  const born = m.origin === 'remote' && !!m.series && !apart && before.repeat ? seriesKey(before.repeat, before.start_date) : null;
  const asIs = !!born && before.start_date === e.start_date && born === seriesKey(e.repeat, e.start_date);
  const out = (!asIs && !apart && outward(e)) || e;
  const keepRule = born && born === seriesKey(e.repeat, out.start_date)
    ? (line) => line.replace(/UNTIL=[^;]+/i, /UNTIL=[^;]+/.exec(rruleOf(out) || '')?.[0] || '$&') : null;
  const want = snapshotOf(out, series);
  const changed = Object.keys(want).filter((k) => !(apart && HELD.includes(k)) && JSON.stringify(want[k]) !== JSON.stringify(before[k]));
  let etag = m.etag, rid = m.remote_id, unsent = [];
  if (changed.length) {
    try {
      const r = await p.update(ctx, { ...m, series, keepRule }, norm(out), changed, before);
      if (r?.etag !== undefined) etag = r.etag;
      if (r?.rid) rid = r.rid;
      unsent = r?.unsent || [];
    } catch (err) {
      if (err.status === 404 || err.status === 410) return removeLocal(ctx, m); // non c'è più dall'altra parte
      // Modifica rifiutata (es. riunione di un altro): torna la versione esterna.
      if (rejected(err) && changed.includes('repeat') && M.isRepeat(e.repeat)) {
        // Forse è la ripetizione: resta in Raptor con l'avviso, e si prova col resto.
        q.saveMap.run({ ...m, snapshot: JSON.stringify({ ...before, stop: { why: 'refused', key: stopKey(e, 'refused') } }) });
        return pushOne(ctx, e);
      }
      if (rejected(err)) return refresh(ctx, m);
      throw err;
    }
  }
  // Di una serie nata fuori si ricorda che era una serie anche quando non si ripete più.
  const nowSeries = apart ? m.series : repeats || (m.origin === 'remote' && m.series) ? 1 : 0;
  const snap = snapshotOf(out, nowSeries);
  if (apart) for (const k of [...HELD, 'stop']) snap[k] = before[k];
  // Giorni saltati che il connettore non ha mandato: fuori non ci sono.
  if (unsent.length && snap.skip && !apart) snap.skip = snap.skip.split(',').filter((d) => !unsent.includes(d)).join(',');
  q.saveMap.run({ ...m, remote_id: rid, etag, raptor_updated: e.updated_at, snapshot: JSON.stringify(snap), series: nowSeries });
}

// Copie di eventi condivisi che l'utente non deve più vedere (interruttore
// spento, progetto lasciato, archiviato o nel cestino): si tolgono dal
// calendario esterno.
async function dropUnseen(ctx) {
  // Le volte cambiate fuori, che in Raptor sono eventi a sé, se ne vanno con la
  // serie: si staccano, così in Raptor restano e poi tornano fuori da sole.
  // Si annotano in `parts`: fuori non ci sono più, quindi pushOne le può creare.
  const keepParts = (m) => {
    for (const x of ctx.mapsOf('remote')) {
      // «serie#volta» o, in Google, «serie_20270401T080000Z». «serie_R2027…» è un'altra serie.
      if (!x.remote_id.startsWith(m.remote_id) || !/^(#|_\d{8}(T\d{6}Z?)?$)/.test(x.remote_id.slice(m.remote_id.length))) continue;
      ctx.saveState({ parts: [...new Set([...(ctx.state.parts || []), x.event_id])] });
      q.delMap.run(ctx.uid, ctx.p.id, x.event_id);
      const part = q.event.get(x.event_id);
      if (part && !part.deleted) saveRaptor(ctx.uid, part.id, {});
    }
  };
  for (const m of ctx.mapsOf('raptor')) {
    const e = q.event.get(m.event_id);
    if (e && !e.deleted && (db.eventHidden(e) || !db.canSeeEvent(ctx.uid, e))) {
      try { await ctx.p.remove(ctx, m); } catch (err) {
        if (!(err.status === 404 || err.status === 410)) {
          if (!rejected(err)) throw err;
          // Rifiutata: la copia resta abbinata e si riprova, ma il resto del calendario va avanti.
          ctx.pushError = `«${e.title}»: ${err.message}`;
          continue;
        }
      }
      if (db.eventHidden(e) && m.series) keepParts(m);
      q.delMap.run(ctx.uid, ctx.p.id, m.event_id);
    }
  }
}
async function pushChanges(ctx) {
  await dropUnseen(ctx);
  for (let round = 0; round < 50; round++) {
    const rows = db.calEventsAfter(ctx.uid, ctx.link.raptor_rev);
    if (!rows.length) return;
    for (const [i, e] of rows.entries()) {
      try { await pushOne(ctx, e); } catch (err) {
        // Errore del singolo evento (dati rifiutati): si segnala e si va avanti.
        if (!rejected(err)) throw err;
        console.warn(`[calendari] ${ctx.p.id}: evento non inviato`, e.id, err.message);
        ctx.pushError = `«${e.title}»: ${err.message}`;
      }
      // Più eventi con lo stesso rev: si avanza quando sono passati tutti.
      if (rows[i + 1]?.rev === e.rev) continue;
      ctx.check();
      ctx.link.raptor_rev = e.rev;
      setLink(ctx.uid, ctx.p.id, { raptor_rev: e.rev });
    }
  }
}
// Quello che fuori è diverso e deve tornare come in Raptor (raptor_updated 0:
// scritto nel DB, così un giro interrotto non lo dimentica).
async function pushAgain(ctx) {
  for (const { event_id: id, raptor_updated: sent } of [...ctx.mapsOf('raptor'), ...ctx.mapsOf('remote')]) {
    if (sent !== 0) continue;
    const e = q.event.get(id);
    if (!e) continue;
    try { await pushOne(ctx, e); } catch (err) {
      if (!rejected(err)) throw err;
      ctx.pushError = `«${e.title}»: ${err.message}`;
    }
    // Rifiutato: non si riprova a ogni giro, solo quando cambia di nuovo.
    const m = ctx.mapByEvent(id);
    if (m?.raptor_updated === 0) q.saveMap.run({ ...m, raptor_updated: q.event.get(id).updated_at });
  }
}

// Una volta sola, dopo l'aggiornamento: le ripetizioni che le versioni di prima
// non mandavano («lunedì e giovedì», con una fine) o scrivevano senza i mesi
// corti (il 29, 30 o 31), o con un inizio fuori dalla regola. L'abbinamento le
// dava per mandate: si rimandano. Una serie nata fuori solo se la ripetizione è
// stata cambiata in Raptor: è certo quando ha una forma che quelle versioni non
// sapevano leggere. Il 29, 30 o 31 no: là può voler dire un'altra cosa.
function resendRules(ctx) {
  for (const m of [...ctx.mapsOf('raptor'), ...ctx.mapsOf('remote')]) {
    const e = m.series && m.snapshot && q.event.get(m.event_id), rule = e && !e.deleted && M.readRule(e.repeat);
    if (!rule) continue;
    const unit = M.FREQ[rule.freq];
    const plain = !rule.until && M.stepOf(e) === 1 && (rule.plain || M.isWeekdays(rule) || M.everyRule(rule.n, unit, e.start_date) === rule.text);
    const short = /BYSETPOS|BYMONTH=2;BYMONTHDAY=-1/.test(M.pinned(rule, e.start_date).text);
    if (m.origin === 'remote' ? plain || short : plain && !short && (outward(e) || e).start_date === e.start_date) continue;
    const { repeat, ...snap } = JSON.parse(m.snapshot);
    q.saveMap.run({ ...m, raptor_updated: 0, snapshot: JSON.stringify(snap) });
  }
  ctx.saveState({ rules: true });
}
// Abbinamenti da rifare: le copie esterne in Raptor spariscono (tornano dal
// calendario nuovo), gli eventi di Raptor restano e si rimandano.
function restart(ctx) {
  dropCopies(ctx);
  ctx.link.created_at = Date.now(); // un collegamento nuovo: vedi split
  setLink(ctx.uid, ctx.p.id, { created_at: ctx.link.created_at });
  ctx.link.raptor_rev = 0;
  setLink(ctx.uid, ctx.p.id, { raptor_rev: 0 });
}
// Prima di ogni giro. Il calendario può essere cambiato nel .env: gli eventi
// che lì non ci sono non vanno presi per eliminati. E le copie create prima
// che esistesse il segno lo ricevono, una volta sola.
async function prepare(ctx) {
  const { p, uid } = ctx;
  const now = p.calendar(ctx);
  if (ctx.state.calendar && ctx.state.calendar !== now) {
    restart(ctx);
    ctx.state = { parts: ctx.state.parts };
    ctx.saveState({ calendar: now, marked: true });
    await p.account(ctx, null);
  }
  if (!ctx.state.marked && p.mark) {
    const maps = ctx.mapsOf('raptor').sort((a, b) => (a.event_id < b.event_id ? -1 : 1));
    for (const m of maps) {
      if (ctx.state.markAfter && m.event_id <= ctx.state.markAfter) continue;
      let r = null, there = true;
      try { r = await p.mark(ctx, m, markOf(uid, m.event_id)); } catch (err) {
        if (!rejected(err)) throw err;
        there = err.status !== 404; // un evento eliminato è 410: il calendario è quello giusto
      }
      // Se fuori è cambiato e non l'abbiamo ancora letto, l'etag resta quello di
      // prima: altrimenti la lettura crederebbe di averlo già.
      if (r && JSON.stringify(snapshotOf(r.fields, m.series)) === m.snapshot) q.saveMap.run({ ...m, etag: r.etag || null });
      ctx.saveState({ markAfter: m.event_id, markFound: there || !!ctx.state.markFound });
    }
    // Nemmeno una delle copie: il calendario è un altro, da prima che lo si annotasse.
    if (maps.length && !ctx.state.markFound) { restart(ctx); ctx.state = { defaultReminder: ctx.state.defaultReminder, parts: ctx.state.parts }; }
  }
  if (!ctx.state.marked || !ctx.state.calendar) ctx.saveState({ calendar: now, marked: true, markAfter: undefined, markFound: undefined });
  if (!ctx.state.rules) resendRules(ctx);
}

// ── Giro di sincronizzazione ─────────────────────────────────
const running = new Map();
const timers = new Map();
// Dopo un errore i giri automatici si diradano, fino a uno ogni ora. In
// memoria: riavviare il server (es. dopo aver corretto il .env) riprova subito.
const pauses = new Map();
const MAX_PAUSE = 60 * 60 * 1000;
const paused = (userId, providerId) => (pauses.get(`${userId}:${providerId}`)?.until || 0) > Date.now();
// Credenziali rifiutate: riprovare non serve, e molti servizi bloccano l'account.
// Resta scritto finché non si ricollega. In un campo dello stato, senza ctx:
// può mancare, se le credenziali non sono leggibili.
const refused = (err) => err.status === 401 && err.code !== 'invalid_client' && err.code !== 'unauthorized_client' || err.code === 'invalid_grant';
const stopped = (link) => { try { return !!JSON.parse(link.state || '{}').stopped; } catch { return false; } };
function syncLink(userId, providerId) {
  const k = `${userId}:${providerId}`;
  if (running.has(k)) return running.get(k);
  const run = (async () => {
    const link = q.link.get(userId, providerId);
    const p = providers.get(providerId);
    // Chi è disattivato non riceve più niente; se torna attivo il collegamento riprende.
    if (!link || !p || !p.enabled() || stopped(link) || !db.getUser(userId)?.is_active) return;
    let ctx = null;
    try {
      // Dentro il try: credenziali non leggibili (chiave persa) o stato
      // rovinato finiscono in last_error invece di fermare il server.
      ctx = makeCtx(link);
      ctx.round = true;
      await prepare(ctx);
      await pushChanges(ctx);
      await p.pull(ctx);
      ctx.pulled = true;
      await pushChanges(ctx);
      await pushAgain(ctx);
      ctx.check();
      pauses.delete(k);
      setLink(userId, providerId, { last_sync: Date.now(), last_error: ctx.pushError || null });
    } catch (err) {
      console.warn(`[calendari] ${providerId} utente ${userId}:`, err.message);
      // Collegamento nuovo mentre girava quello vecchio: tocca a lui.
      if (ctx && !ctx.live()) return kick(userId, 0);
      const stop = ctx && refused(err);
      if (stop) ctx.saveState({ stopped: true });
      const n = (pauses.get(k)?.n || 0) + 1;
      pauses.set(k, { n, until: Date.now() + Math.min(MAX_PAUSE, p.pollMs() * 2 ** (n - 1)) });
      setLink(userId, providerId, { last_error: stop && !/ricollega/i.test(err.message) ? `${err.message}. Ricollega il calendario` : err.message });
    }
  })().finally(() => running.delete(k));
  running.set(k, run);
  return run;
}
const syncUser = (userId, providerId = null, { auto = false } = {}) => Promise.all(q.linksOf.all(userId).filter((l) => (!providerId || l.provider === providerId) && !(auto && paused(userId, l.provider))).map((l) => syncLink(userId, l.provider)));

// Dopo una modifica in Raptor: si invia dopo qualche secondo.
function kick(userId, delay = 3000) {
  if (!q.linksOf.all(userId).length) return;
  clearTimeout(timers.get(userId));
  const t = setTimeout(() => {
    timers.delete(userId);
    for (const { provider } of q.linksOf.all(userId)) {
      const go = () => syncUser(userId, provider, { auto: true });
      // Un giro già in corso può aver passato questa modifica: quando finisce se ne fa
      // un altro. Gli altri calendari non aspettano.
      const now = running.get(`${userId}:${provider}`);
      if (now) now.then(go); else go();
    }
  }, delay);
  t.unref?.();
  timers.set(userId, t);
}

let interval = null;
function start() {
  if (interval || !enabledProviders().length) return;
  const tick = () => {
    for (const l of q.all.all()) {
      const p = providers.get(l.provider);
      if (p?.enabled() && !paused(l.user_id, l.provider) && Date.now() - (l.last_sync || 0) >= p.pollMs() - 5000) syncLink(l.user_id, l.provider);
    }
  };
  interval = setInterval(tick, 30000);
  interval.unref();
  setTimeout(tick, 10000).unref();
  console.log('[calendari] attivi:', enabledProviders().map((p) => p.label).join(', '));
}

// Eventi ripetuti che nel calendario collegato non ci sono, o sono diversi.
const repeating = db.raw.prepare("SELECT * FROM events WHERE user_id = ? AND deleted = 0 AND repeat <> 'none' ORDER BY start_date, id");
function warningOf(userId, p) {
  const only = [], foreign = [], refused = [], late = [];
  for (const e of repeating.all(userId)) {
    const m = q.byEvent.get(userId, p.id, e.id);
    if (!m && (q.isCopy.get(userId, e.id) || M.EXTERNAL_ID.test(e.id))) continue; // non va in questo calendario
    if (db.eventHidden(e) || lastDay(e) < M.today()) continue;
    const why = stopOf(e, m);
    if (why) (why === 'foreign' ? foreign : refused).push(e);
    else if (held(p, e, m)) only.push(e);
    else if (e.start_date >= M.today() && outward(e).start_date !== e.start_date && !String(e.skip || '').includes(e.start_date)
      && !(m?.origin === 'remote' && JSON.parse(m.snapshot || '{}').start_date === e.start_date)) late.push(e);
  }
  const names = (l) => l.slice(0, 3).map((e) => `«${e.title || 'Evento'}»`).join(', ') + (l.length > 3 ? ` e altri ${l.length - 3}` : '');
  return [
    only.length && `Ripetizioni che restano solo in Raptor, perché qui non si possono scrivere: ${names(only)}. Le copie già nel calendario tengono i giorni che hanno.`,
    foreign.length && `Qui hanno una ripetizione che Raptor non sa leggere, diversa da quella che vedi in Raptor: ${names(foreign)}.`,
    refused.length && `Ripetizioni che il calendario ha rifiutato, e che restano solo in Raptor: ${names(refused)}.`,
    late.length && `Qui manca il primo giorno, che è fuori dalla ripetizione: ${names(late)}.`,
  ].filter(Boolean).join(' ') || null;
}

function status(userId) {
  return [...providers.values()].filter((p) => p.enabled()).map((p) => {
    const l = q.link.get(userId, p.id);
    return { id: p.id, label: p.label, kind: p.oauth ? 'oauth' : 'password', hint: p.hint || '', connected: !!l, account: l?.account || null, lastSync: l?.last_sync || null, error: l?.last_error || null, warning: l ? warningOf(userId, p) : null };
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
  pauses.delete(`${userId}:${providerId}`);
}

// Interruttore «anche condivisi» cambiato: si ripassano tutti gli eventi.
function resetUser(userId) {
  db.raw.prepare('UPDATE cal_links SET raptor_rev = 0 WHERE user_id = ?').run(userId);
  kick(userId, 0);
}
module.exports = { resetUser, register, startOAuth, finishOAuth, connectWithPassword, syncUser, kick, start, status, disconnect, _setFetch, _internal: { seal, unseal } };
