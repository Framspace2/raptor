// Calendari esterni ↔ Raptor: il motore comune ai connettori.
//
// Ogni connettore (Outlook, Google, CalDAV) sa solo parlare con il suo
// servizio: leggere le novità, creare, modificare, eliminare. Il motore tiene
// gli abbinamenti evento di Raptor ↔ evento esterno, decide cosa inviare e
// cosa ricevere, ed evita i giri a vuoto.
//
// - I connettori sono facoltativi: un amministratore attiva sul server quelli
//   che configura (chiavi.js), ogni utente collega quelli che vuole.
// - Un collegamento è un calendario. Il primo di un servizio («google») ha le
//   credenziali; gli altri («google~impronta») usano le sue (ADR 0020).
// - Raptor → esterno: un evento con un calendario (events.calendar) va solo in
//   quello; gli altri, nati in Raptor, nei calendari principali. Le copie
//   arrivate da un calendario non vanno negli altri.
// - Esterno → Raptor: ogni evento esterno è un evento di Raptor. Una serie
//   che Raptor sa ripetere resta una serie; le altre arrivano una volta per volta.
// - Una ripetizione che fuori non si sa scrivere resta in Raptor, con un avviso.
// - Conflitti: vince la modifica più recente, come nel resto di Raptor.
// - Le credenziali (refresh token, password) sono cifrate nel database (cifra.js).
const crypto = require('crypto');
const db = require('../db');
const M = require('../public/js/model.js');
const { seal, unseal } = require('./cifra');
const chiavi = require('./chiavi');
const { HttpError, seriesKey, sameSeries, outward, moveTo, rruleOf, PAST_DAYS } = require('./common');

const providers = new Map();
const register = (p) => providers.set(p.id, p);
const enabledProviders = () => [...providers.values()].filter((p) => p.enabled());
const serviceOf = M.calendarService, isMain = M.isMainCalendar;
// Il connettore di un collegamento: per un calendario in più è lo stesso del
// servizio, con la chiave di quel calendario al posto dell'id.
function providerOf(key) {
  const p = providers.get(serviceOf(key));
  return !p || p.id === key ? p : Object.assign(Object.create(p), { id: key });
}
const keyFor = (service, calendarId) => `${service}~${crypto.createHash('sha256').update(String(calendarId)).digest('hex').slice(0, 8)}`;
const MAX_CALENDARS = 30; // per servizio e persona

// Le tabelle cal_links e cal_map nascono in db.js, con le altre.

const q = {
  link: db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ? AND provider = ?'),
  linksOf: db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ? ORDER BY created_at, rowid'),
  all: db.raw.prepare('SELECT user_id, provider, last_sync FROM cal_links'),
  holders: db.raw.prepare('SELECT * FROM cal_links WHERE provider = ?'),
  insLink: db.raw.prepare(`INSERT INTO cal_links (user_id, provider, account, secret, state, created_at) VALUES (@user_id, @provider, @account, @secret, @state, @created_at)
    ON CONFLICT(user_id, provider) DO UPDATE SET account = excluded.account, secret = excluded.secret, state = excluded.state, last_error = NULL`),
  addLink: db.raw.prepare(`INSERT INTO cal_links (user_id, provider, account, secret, state, created_at, calendar, name, color, readonly, invites)
    VALUES (@user_id, @provider, @account, @secret, @state, @created_at, @calendar, @name, @color, @readonly, @invites) ON CONFLICT(user_id, provider) DO NOTHING`),
  delLink: db.raw.prepare('DELETE FROM cal_links WHERE user_id = ? AND provider = ?'),
  byEvent: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND event_id = ?'),
  byRemote: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND remote_id = ?'),
  // Due ricerche unite, e non un OR: così si usa l'indice. «$» viene subito dopo «#».
  remotePrefix: db.raw.prepare(`SELECT * FROM cal_map WHERE user_id = @u AND provider = @p AND remote_id = @r
    UNION ALL SELECT * FROM cal_map WHERE user_id = @u AND provider = @p AND remote_id >= @r || '#' AND remote_id < @r || '$'`),
  ofOrigin: db.raw.prepare('SELECT * FROM cal_map WHERE user_id = ? AND provider = ? AND origin = ?'),
  elsewhere: db.raw.prepare('SELECT provider FROM cal_map WHERE user_id = ? AND event_id = ? AND provider <> ?'),
  // Copie rimaste qui di eventi che ora stanno in un altro calendario, o (in un
  // calendario in più) tornati a essere solo di Raptor.
  moved: db.raw.prepare(`SELECT m.* FROM cal_map m JOIN events e ON e.id = m.event_id AND e.user_id = m.user_id
    WHERE m.user_id = @u AND m.provider = @p AND e.deleted = 0 AND e.calendar IS NOT m.provider
    AND (EXISTS (SELECT 1 FROM cal_map t WHERE t.user_id = m.user_id AND t.event_id = m.event_id AND t.provider = e.calendar)
      OR (e.calendar IS NULL AND m.origin = 'raptor' AND @extra = 1))`),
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
  const p = providerOf(link.provider);
  const uid = link.user_id;
  // Un calendario in più usa le credenziali del principale.
  const holder = link.secret == null && !isMain(link.provider) ? q.link.get(uid, serviceOf(link.provider)) : link;
  if (!holder) throw new Error('Il calendario principale non è più collegato');
  const tokenKey = `${uid}:${holder.provider}`;
  const ctx = {
    link, p, uid,
    late: new Set(), // eventi fermati in questo giro da un limite passeggero
    account: holder.account,
    sealed: holder.secret,
    // Durante un giro l'utente può scollegare o ricollegare: da lì in poi questo
    // giro non deve più scrivere niente. Il segreto cifrato è diverso ogni volta.
    live: () => !ctx.round || (!!q.link.get(uid, p.id) && q.link.get(uid, holder.provider)?.secret === ctx.sealed),
    check() { if (!ctx.live()) throw new Error('Collegamento cambiato durante la sincronizzazione'); },
    secret: unseal(holder.secret),
    state: link.state ? JSON.parse(link.state) : {},
    saveState(patch) { ctx.check(); Object.assign(ctx.state, patch); if (!draft) setLink(uid, p.id, { state: JSON.stringify(ctx.state) }); },
    saveSecret(patch) { ctx.check(); Object.assign(ctx.secret, patch); ctx.sealed = seal(ctx.secret); if (!draft) setLink(uid, holder.provider, { secret: ctx.sealed }); },
    // Token di accesso OAuth, rinnovato con il refresh token.
    async token() {
      const c = draft ? draft.token : tokens.get(tokenKey);
      if (c && c.exp > Date.now() + 60000) return c.access;
      const t = await p.oauth.refresh(ctx.secret.refresh_token, oauthPost);
      ctx.check(); // ricollegato intanto: questo token è dell'account di prima
      if (t.refresh_token && t.refresh_token !== ctx.secret.refresh_token) ctx.saveSecret({ refresh_token: t.refresh_token });
      const fresh = tokenOf(t);
      if (draft) draft.token = fresh; else tokens.set(tokenKey, fresh);
      return t.access_token;
    },
    dropToken() { if (draft) draft.token = null; else tokens.delete(tokenKey); },
    // Richiesta HTTP con l'autenticazione del connettore e i tentativi su 429/503.
    // Con `once` (le creazioni) un 503 o 504 non si ripete: può essere andata a
    // buon fine lo stesso. Ci pensa il giro dopo, che prima di creare cerca.
    // guests: la richiesta spedisce inviti, e può superare un limite che è solo di quelli.
    async http(url, { method = 'GET', headers = {}, body, timeout = 30000, once = false, guests = false } = {}) {
      for (let attempt = 0; ; attempt++) {
        ctx.check();
        const res = await (testFetch || p.fetch || fetch)(url, { method, body, signal: AbortSignal.timeout(timeout), headers: { ...(await p.authHeaders(ctx)), ...headers } });
        const text = res.status === 204 ? '' : await res.text();
        ctx.check();
        const status = p.limited?.(res.status, text, guests) ? 429 : res.status;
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
async function postForm(url, params) {
  const res = await fetchFn(url, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(params),
  });
  return { res, j: (await res.json().catch(() => null)) || {} };
}
async function oauthPost(url, params) {
  const { res, j } = await postForm(url, params);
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
  // Gli altri calendari erano dell'account di prima; con lo stesso ripartono.
  const other = !!prev?.account && prev.account !== account && !p.sameAccount?.(prev.account, account, prevState, asked.state);
  for (const x of extrasOf(userId, p.id)) {
    if (other) disconnect(userId, x.provider);
    else if (x.calendar === now) {
      // Diventa il principale: i suoi eventi lo seguono.
      for (const m of q.ofOrigin.all(userId, x.provider, 'raptor')) if (q.event.get(m.event_id)?.calendar === x.provider) saveRaptor(userId, m.event_id, { calendar: p.id });
      disconnect(userId, x.provider);
    }
    else { pauses.delete(`${userId}:${x.provider}`); setLink(userId, x.provider, { last_error: null }); }
  }
  if (prev && (other || (before && before !== now))) restart(ctx);
  else if (!prev) ctx.saveState({ older: olderIn(userId, p.id) });
  else if (prevState.marked) ctx.saveState({ calendar: before, marked: true, rules: prevState.rules });
  if (prevState.parts) ctx.saveState({ parts: prevState.parts });
  if (prevState.later) ctx.saveState({ later: prevState.later });
  if (prevState.older && !ctx.state.older) ctx.saveState({ older: prevState.older });
  pauses.delete(`${userId}:${p.id}`);
  kick(userId, 0);
  return account;
}

const extrasOf = (userId, service) => q.linksOf.all(userId).filter((l) => !isMain(l.provider) && serviceOf(l.provider) === service && l.secret == null);

// ── Scritture in Raptor ──────────────────────────────────────
// Si passa da applyChanges: rev nuovo, così telefoni e browser lo ricevono.
// external: può scrivere anche risposte, organizzatore e campi bloccati.
function saveRaptor(userId, id, fields) {
  const cur = q.event.get(id);
  if (cur && cur.user_id !== userId) return null;
  const row = { color: null, repeat: 'none', skip: null, ...(cur || {}), ...fields, id, created_at: cur?.created_at || Date.now(), updated_at: Math.max(Date.now(), (cur?.updated_at || 0) + 1) };
  delete row.user_id; delete row.rev;
  db.applyChanges(userId, { events: [row], external: true }, [], [], 'calendario');
  return q.event.get(id);
}
const eventIdFor = (uid, pid, rid) => `${pid.slice(0, 2)}-` + crypto.createHash('sha256').update(`${uid}:${pid}:${rid}`).digest('base64url').slice(0, 40);

// Campi confrontati per capire cosa è cambiato da una parte o dall'altra.
const SNAP = ['title', 'notes', 'location', 'start_date', 'start_time', 'end_date', 'end_time', 'remind', 'remind_offset', 'busy', 'attendees'];
// Arrivati con l'ADR 0020: un abbinamento di prima non li ha, e finché non si
// rilegge l'evento non si sa com'è fuori. Non si mandano.
const LATER = ['busy', 'attendees'];
function norm(e) {
  const c = db.cleanEvent({ busy: 1, attendees: null, ...e, id: e.id || 'x' });
  if (c.remind === 'alarm') c.remind = 'notify';
  c.attendees = M.cleanAttendees(c.attendees);
  return c;
}
// Chi è invitato, senza le risposte: quelle le dà il servizio e non si mandano.
const people = (list) => list.filter((a) => !a.self && !a.organizer).map((a) => a.email.toLowerCase() + (a.optional ? '?' : '')).sort().join(',');
// L'evento da mandare in un calendario. Gli invitati solo in quello scelto per
// l'evento: nelle copie negli altri partirebbero altri inviti.
// In quale calendario va un evento: il suo, o quelli principali se non ne ha uno.
const livesIn = (key, e) => (e.calendar ? e.calendar === key : isMain(key));
// La chiave da sola non basta: «google» è anche il calendario di un collega.
const hosts = (ctx, e) => e.user_id === ctx.uid && e.calendar === ctx.p.id;
const forLink = (ctx, e) => ({ ...norm(e), ...(!hosts(ctx, e) && { attendees: [] }) });
// Una copia con invitati: toglierla vuol dire annullare la riunione, con una mail a tutti.
const isMeeting = (m) => !!JSON.parse(m?.snapshot || '{}').attendees;
function snapshotOf(e, series) {
  const c = norm(e);
  const s = {};
  for (const k of SNAP) s[k] = k === 'attendees' ? people(c.attendees) : c[k];
  if (series) { s.repeat = c.repeat; s.skip = c.skip || ''; }
  return s;
}

function removeLocal(ctx, m) {
  const cur = q.event.get(m.event_id);
  // Passato in un altro calendario: di qui se ne va la copia, non l'evento.
  const other = cur?.calendar && cur.calendar !== ctx.p.id ? cur.calendar : null, away = other && q.byEvent.get(ctx.uid, other, m.event_id);
  // Sta passando in un altro calendario dell'account e là non è ancora abbinato: può
  // essere lo spostamento di un giro interrotto. Decide moveHere, che va a vedere.
  if (other && !away && !cur.deleted && cur.user_id === ctx.uid && ctx.p.move && serviceOf(other) === serviceOf(ctx.p.id) && q.link.get(ctx.uid, other)) return;
  if (cur && cur.user_id === ctx.uid && !cur.deleted && !other) saveRaptor(ctx.uid, m.event_id, { deleted: 1 });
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

// Un evento non cambiato fuori, abbinato prima dell'ADR 0020: si leggono solo i campi nuovi.
function fillLater(ctx, eventId, item, m) {
  const before = m.snapshot ? JSON.parse(m.snapshot) : null, cur = q.event.get(eventId);
  if (!before || LATER.every((k) => k in before) || !cur || cur.deleted || cur.user_id !== ctx.uid || cur.updated_at !== m.raptor_updated) return;
  const there = norm(item.fields), later = { busy: there.busy, ...(m.origin === 'remote' || hosts(ctx, cur) ? { attendees: there.attendees.length ? JSON.stringify(there.attendees) : null, meeting_url: there.meeting_url ?? null } : {}) };
  const saved = Object.keys(later).every((k) => (cur[k] ?? null) === (later[k] ?? null)) ? cur : saveRaptor(ctx.uid, eventId, later);
  if (saved) q.saveMap.run({ ...m, raptor_updated: saved.updated_at, snapshot: JSON.stringify({ ...before, busy: there.busy, attendees: people(there.attendees) }) });
}
// item: { rid, etag, modifiedAt, cancelled, series, unreadable, skipReplace, fields }
function applyIncoming(ctx, eventId, item, m) {
  const { uid, p } = ctx;
  if (m && m.etag && item.etag && m.etag === item.etag) return fillLater(ctx, eventId, item, m);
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
  // Eliminato qui, ma l'annullamento aspetta che passi il limite di inviti: l'abbinamento serve ancora.
  if (cur?.deleted && ctx.state.later?.includes(eventId)) return;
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
  // Di un calendario in sola lettura il promemoria è di chi lo guarda.
  if (cur && ctx.link.readonly) { delete fields.remind; delete fields.remind_offset; }
  // Nato in Raptor e senza un calendario suo: gli invitati di questa copia non sono dell'evento.
  if (origin === 'raptor' && cur?.calendar !== p.id) { delete fields.attendees; delete fields.meeting_url; }
  if (origin === 'remote' && !cur?.calendar) fields.calendar = p.id;
  if (!m) fields.deleted = 0; // esiste dall'altra parte
  const saved = saveRaptor(uid, eventId, fields);
  if (!saved) return;
  if (saved.deleted) return void q.delMap.run(uid, p.id, eventId);
  const isSeries = series || (origin === 'raptor' && !apart && M.isRepeat(saved.repeat)) ? 1 : 0;
  const snapshot = sentAs(saved, isSeries);
  snapshot.attendees = there.attendees;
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
  // Sta in un altro calendario: qui è una copia vecchia, o l'evento spostato di là.
  // Entra come evento di questo calendario; se è spostato, l'altro toglie il suo.
  if (e?.user_id === ctx.uid && !livesIn(ctx.p.id, e)) return null;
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
  const out = JSON.parse(m.snapshot), here = sentAs(forLink(ctx, e), item.series);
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
  const out = m.snapshot ? JSON.parse(m.snapshot) : sentAs(forLink(ctx, saved), 1);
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
  // Evento di un progetto condiviso che non si vede più (o interruttore spento): via la copia.
  if (!e.deleted && ((db.eventHidden(e) && m?.origin !== 'remote') || (e.user_id !== uid && !db.canSeeEvent(uid, e)))) {
    if (m && staysThere(ctx, m, e)) return;
    e = { ...e, deleted: 1 };
  }
  if (m && m.raptor_updated === e.updated_at && !e.deleted) return; // scritto da noi
  // In un calendario in sola lettura non si scrive: quello che è cambiato (colore,
  // progetto, promemoria) è solo di Raptor.
  if (ctx.link.readonly) return void (m && (e.deleted ? q.delMap.run(uid, p.id, e.id) : q.saveMap.run({ ...m, raptor_updated: e.updated_at })));
  if (e.calendar !== p.id) notOlder(ctx, e.id);
  // Di un altro calendario. Finché là non c'è ancora, la copia di qui si tiene aggiornata.
  if (e.user_id === uid && !e.deleted && !livesIn(p.id, e) && !(m && e.calendar && !q.byEvent.get(uid, e.calendar, e.id))) return;
  // Gli eventi degli altri vanno solo nel principale: gli altri calendari può vederli chiunque.
  if (e.user_id !== uid && !m && !isMain(p.id)) return;
  // Serie appena riabbinata: prima si rileggono le sue volte spostate, o le si
  // cancellerebbe come giorni saltati. La manda pushAgain, dopo la lettura.
  if (m && m.raptor_updated === 0 && m.series && !e.deleted && !ctx.pulled) return;
  if (e.deleted) {
    if (m) { await p.remove(ctx, m); q.delMap.run(uid, p.id, e.id); }
    return;
  }
  // Spostato qui da un altro calendario: la copia di là la toglie dropUnseen.
  const moving = !m && e.user_id === uid && e.calendar === p.id && !!q.elsewhere.get(uid, e.id, p.id);
  if (!m) {
    if (q.isCopy.get(uid, e.id) && !moving) return; // copia da un altro calendario
    // Nato in un calendario esterno (eventIdFor) e tornato da una copia: là c'è già.
    // Tranne le volte staccate dalla loro serie (keepParts): là non ci sono più.
    // E tranne quello a cui l'utente ha dato questo calendario dopo averlo collegato, se
    // non è l'invito di un altro.
    const chosen = hosts(ctx, e) && !M.isGuest(e) && !ctx.state.older?.includes(e.id);
    if (M.EXTERNAL_ID.test(e.id) && e.user_id === uid && !moving && !ctx.state.parts?.includes(e.id) && !chosen) return;
    // Eventi vecchi già passati non si copiano al primo collegamento.
    if (lastDay(e) < M.addDays(M.today(), -PAST_DAYS)) return;
    const moved = moving && await moveHere(ctx, e);
    if (moved) return moved === 'gone' ? undefined : pushOne(ctx, e);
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
      notOlder(ctx, e.id);
      e = q.event.get(e.id);
      m = ctx.mapByEvent(e.id);
      if (!m || m.raptor_updated === e.updated_at || (m.series && !ctx.pulled)) return;
    }
  }
  // Era in questo calendario con un collegamento di prima e la sua copia non c'è: è un
  // altro account, o là l'hanno tolta. Rifarla spedirebbe di nuovo gli inviti.
  if (!m && notOlder(ctx, e.id) && M.guestsOf(e).length) {
    saveRaptor(uid, e.id, { calendar: null });
    ctx.pushError = `«${e.title}»: gli inviti di prima non ripartono. Per invitare da qui, scegli il calendario nell’evento`;
    return;
  }
  // Resta solo in Raptor: una volta sola, là, sarebbe sbagliata (spec #137).
  if (!m && held(p, e)) return;
  if (!m) {
    const series = M.isRepeat(e.repeat) ? 1 : 0;
    const r = await p.create(ctx, forLink(ctx, outward(e)), markOf(uid, e.id)).catch((err) => {
      // Spostato in un calendario che non lo vuole: torna in quello dov'è ancora.
      const there = rejected(err) && !err.later && moving ? q.elsewhere.all(uid, e.id, p.id) : [];
      if (there.length) saveRaptor(uid, e.id, { calendar: there.length === 1 ? there[0].provider : null });
      throw err;
    });
    q.saveMap.run({ user_id: uid, provider: p.id, event_id: e.id, remote_id: r.rid, origin: 'raptor', etag: r.etag || null,
      raptor_updated: e.updated_at, snapshot: JSON.stringify(sentAs(forLink(ctx, e), series)), series });
    // Ora che è qui, l'altro calendario può togliere la sua copia.
    if (e.calendar && q.elsewhere.get(uid, e.id, p.id)) kick(uid, 500);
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
  const want = snapshotOf(forLink(ctx, out), series);
  const changed = Object.keys(want).filter((k) => !(apart && HELD.includes(k)) && !(LATER.includes(k) && !(k in before)) && !(k === 'attendees' && !hosts(ctx, e)) && JSON.stringify(want[k]) !== JSON.stringify(before[k]));
  let etag = m.etag, rid = m.remote_id, unsent = [];
  if (changed.length) {
    try {
      const r = await p.update(ctx, { ...m, series, keepRule }, forLink(ctx, out), changed, before);
      if (r?.etag !== undefined) etag = r.etag;
      if (r?.rid) rid = r.rid;
      unsent = r?.unsent || [];
    } catch (err) {
      if (err.status === 404 || err.status === 410) return removeLocal(ctx, m); // non c'è più dall'altra parte
      if (err.later) throw err; // passa da sé: resta com'è in Raptor, e si riprova
      // Modifica rifiutata (es. riunione di un altro): torna la versione esterna.
      if (rejected(err) && changed.includes('repeat') && M.isRepeat(e.repeat)) {
        // Forse è la ripetizione: resta in Raptor con l'avviso, e si prova col resto.
        q.saveMap.run({ ...m, snapshot: JSON.stringify({ ...before, stop: { why: 'refused', key: stopKey(e, 'refused') } }) });
        return pushOne(ctx, e);
      }
      if (rejected(err)) return refresh(ctx, { ...m, raptor_updated: e.updated_at });
      throw err;
    }
  }
  // Di una serie nata fuori si ricorda che era una serie anche quando non si ripete più.
  const nowSeries = apart ? m.series : repeats || (m.origin === 'remote' && m.series) ? 1 : 0;
  const snap = snapshotOf(forLink(ctx, out), nowSeries);
  for (const k of LATER) if (!changed.includes(k)) snap[k] = before[k];
  if (apart) for (const k of [...HELD, 'stop']) snap[k] = before[k];
  // Giorni saltati che il connettore non ha mandato: fuori non ci sono.
  if (unsent.length && snap.skip && !apart) snap.skip = snap.skip.split(',').filter((d) => !unsent.includes(d)).join(',');
  q.saveMap.run({ ...m, remote_id: rid, etag, raptor_updated: e.updated_at, snapshot: JSON.stringify(snap), series: nowSeries });
}

// Le copie da togliere dal calendario esterno: gli eventi passati in un altro
// calendario, e quelli condivisi che l'utente non deve più vedere (interruttore
// spento, progetto lasciato, archiviato o nel cestino).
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
  for (const m of ctx.link.readonly ? [] : q.moved.all({ u: ctx.uid, p: ctx.p.id, extra: isMain(ctx.p.id) ? 0 : 1 })) {
    try { await ctx.p.remove(ctx, m); } catch (err) {
      if (!rejected(err)) throw err;
      ctx.pushError = `«${q.event.get(m.event_id)?.title}» è anche nel calendario di prima: ${err.message}`;
      continue;
    }
    if (m.series) keepParts(m);
    q.delMap.run(ctx.uid, ctx.p.id, m.event_id);
  }
  for (const m of ctx.mapsOf('raptor')) {
    const e = q.event.get(m.event_id);
    if (e && !e.deleted && (db.eventHidden(e) || !db.canSeeEvent(ctx.uid, e))) {
      if (staysThere(ctx, m, e)) continue;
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
// Archiviare un progetto, o lasciarlo, non annulla le riunioni con gli altri e non
// toglie dal calendario quello che ci era nato: vero se resta. Se ora l'evento è di
// un altro non è più abbinato.
function staysThere(ctx, m, e) {
  if (!isMeeting(m) && m.origin !== 'remote') return false;
  if (e.user_id !== ctx.uid) q.delMap.run(ctx.uid, ctx.p.id, m.event_id);
  return true;
}
// Passato qui da un altro calendario dello stesso account: se il servizio lo sa
// spostare, restano risposte, link della riunione e volte modificate. Falso se va rifatto,
// «gone» se la riunione non c'è più.
async function moveHere(ctx, e) {
  const { uid, p } = ctx;
  if (!p.move) return false;
  const copies = q.elsewhere.all(uid, e.id, p.id).filter((x) => serviceOf(x.provider) === serviceOf(p.id)).map((x) => q.byEvent.get(uid, x.provider, e.id)), from = copies.find((m) => !m.remote_id.includes('#'));
  if (!from) {
    const part = copies.find(isMeeting);
    if (!part) return false;
    saveRaptor(uid, e.id, { calendar: part.provider });
    throw new HttpError(409, 'è una volta di una serie con invitati, che si sposta solo dal suo calendario');
  }
  let r;
  try { r = await p.move(ctx, from, makeCtx(q.link.get(uid, from.provider))); } catch (err) {
    if (!rejected(err)) throw err;
    if (!isMeeting(from)) return false;
    // Non c'è più né di qua né di là: l'hanno annullata.
    if (err.status === 404 || err.status === 410) { q.delMap.run(uid, from.provider, e.id); saveRaptor(uid, e.id, { deleted: 1 }); return 'gone'; }
    // Rifarla annullerebbe quella di prima: resta dov'è.
    saveRaptor(uid, e.id, { calendar: from.provider });
    throw err;
  }
  // Le volte cambiate fuori («serie_20270401…», «serie.ics#giorno») vanno con la loro serie.
  const parts = q.ofOrigin.all(uid, from.provider, 'remote').filter((x) => x.event_id !== e.id && x.remote_id.startsWith(from.remote_id) && /^(#|_\d{8}(T\d{6}Z?)?$)/.test(x.remote_id.slice(from.remote_id.length)));
  db.raw.transaction(() => {
    for (const m of [from, ...parts]) {
      q.delMap.run(uid, from.provider, m.event_id);
      q.saveMap.run({ ...m, provider: p.id, remote_id: r.rid + m.remote_id.slice(from.remote_id.length), etag: null });
    }
  })();
  for (const m of parts) {
    const cur = q.event.get(m.event_id), saved = cur && !cur.deleted && saveRaptor(uid, m.event_id, { calendar: p.id });
    if (saved && m.raptor_updated === cur.updated_at) q.saveMap.run({ ...ctx.mapByEvent(m.event_id), raptor_updated: saved.updated_at });
  }
  return true;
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
        // Un limite passeggero (gli inviti di Google): pushAgain ci riprova ai giri dopo.
        if (err.later) { ctx.late.add(e.id); ctx.saveState({ later: [...new Set([...(ctx.state.later || []), e.id])] }); }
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
  for (const id of ctx.state.later || []) {
    if (ctx.late.has(id)) continue; // appena provato
    const e = q.event.get(id);
    try { if (e) await pushOne(ctx, e); } catch (err) {
      if (!rejected(err)) throw err;
      ctx.pushError = `«${e.title}»: ${err.message}`;
      if (err.later) break; // il limite c'è ancora: inutile provare gli altri
    }
    ctx.saveState({ later: ctx.state.later.filter((x) => x !== id) });
  }
  for (const { event_id: id, raptor_updated: sent } of [...ctx.mapsOf('raptor'), ...ctx.mapsOf('remote')]) {
    if (sent !== 0) continue;
    const e = q.event.get(id);
    if (!e) continue;
    try { await pushOne(ctx, e); } catch (err) {
      if (!rejected(err)) throw err;
      ctx.pushError = `«${e.title}»: ${err.message}`;
      if (err.later) continue; // resta da mandare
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
// Quello che stava già in questo calendario quando il collegamento nasce o riparte e
// che non si rifà da soli: le riunioni e gli eventi nati fuori. Vedi pushOne.
const inside = db.raw.prepare('SELECT id, attendees FROM events WHERE user_id = ? AND calendar = ? AND deleted = 0');
const olderIn = (userId, key) => inside.all(userId, key).filter((e) => e.attendees || M.EXTERNAL_ID.test(e.id)).map((e) => e.id);
// Tolta dall'elenco; vero se c'era.
function notOlder(ctx, id) {
  if (!ctx.state.older?.includes(id)) return false;
  ctx.saveState({ older: ctx.state.older.filter((x) => x !== id) });
  return true;
}
// Abbinamenti da rifare: le copie esterne in Raptor spariscono (tornano dal
// calendario nuovo), gli eventi di Raptor restano e si rimandano.
function restart(ctx) {
  dropCopies(ctx);
  ctx.link.created_at = Date.now(); // un collegamento nuovo: vedi split
  setLink(ctx.uid, ctx.p.id, { created_at: ctx.link.created_at });
  ctx.link.raptor_rev = 0;
  setLink(ctx.uid, ctx.p.id, { raptor_rev: 0 });
  ctx.saveState({ older: olderIn(ctx.uid, ctx.p.id) });
  // Nome e colore erano dell'altro calendario: li rilegge learn.
  if (isMain(ctx.p.id)) { Object.assign(ctx.link, { name: null, color: null }); setLink(ctx.uid, ctx.p.id, { name: null, color: null }); }
}
// Prima di ogni giro. Il calendario può essere cambiato nel .env: gli eventi
// che lì non ci sono non vanno presi per eliminati. E le copie create prima
// che esistesse il segno lo ricevono, una volta sola.
async function prepare(ctx) {
  const { p, uid } = ctx;
  const now = p.calendar(ctx);
  if (ctx.state.calendar && ctx.state.calendar !== now) {
    restart(ctx);
    ctx.state = { parts: ctx.state.parts, older: ctx.state.older };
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
    if (maps.length && !ctx.state.markFound) { restart(ctx); ctx.state = { defaultReminder: ctx.state.defaultReminder, parts: ctx.state.parts, older: ctx.state.older }; }
  }
  if (!ctx.state.marked || !ctx.state.calendar) ctx.saveState({ calendar: now, marked: true, markAfter: undefined, markFound: undefined });
  if (!ctx.state.rules) resendRules(ctx);
  // Una volta per collegamento: che cosa sa fare il calendario, e una lettura
  // intera per i campi che prima si perdevano (fillLater).
  if (ctx.state.fields !== 1) {
    try { await learn(ctx); } catch (err) { if (!rejected(err)) throw err; }
    ctx.saveState({ fields: 1, syncToken: null, deltaLink: null, fullAt: null, tag: '' });
  }
}
// Nome, colore e permessi del calendario di questo collegamento.
async function learn(ctx) {
  await ctx.p.learn?.(ctx);
  const own = isMain(ctx.p.id) && ctx.p.list ? (await ctx.p.list(ctx)).find((c) => c.main) : null;
  if (own) saveInfo(ctx.link, own);
  else if (ctx.p.invites) saveInfo(ctx.link, { invites: ctx.p.invites(ctx) });
}
function saveInfo(link, { name, color, readonly, invites }) {
  const next = { ...(name && !link.name && { name: name.slice(0, 100) }), ...(color && !link.color && { color }), ...(readonly !== undefined && { readonly: readonly ? 1 : 0 }), ...(invites !== undefined && { invites }) };
  Object.assign(link, next);
  if (Object.keys(next).length) setLink(link.user_id, link.provider, next);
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
const refused = (err, p) => err.status === 401 && err.code !== 'invalid_client' && err.code !== 'unauthorized_client' || err.code === 'invalid_grant' || !!p.oauth?.otherClient?.(err);
const stopped = (link) => { try { return !!JSON.parse(link.state || '{}').stopped; } catch { return false; } };
const holderOf = (link) => (link.secret == null && !isMain(link.provider) ? q.link.get(link.user_id, serviceOf(link.provider)) : link);
// I calendari di uno stesso account uno alla volta: hanno lo stesso token.
const lanes = new Map();
function inLane(userId, key, fn) {
  const link = q.link.get(userId, key), lane = `${userId}:${(link && holderOf(link)?.provider) || key}`;
  const run = (lanes.get(lane) || Promise.resolve()).catch(() => {}).then(fn);
  lanes.set(lane, run);
  const done = () => { if (lanes.get(lane) === run) lanes.delete(lane); };
  run.then(done, done);
  return run;
}
function syncLink(userId, providerId) {
  const k = `${userId}:${providerId}`;
  if (running.has(k)) return running.get(k);
  const run = inLane(userId, providerId, async () => {
    const link = q.link.get(userId, providerId);
    const p = providerOf(providerId), holder = link && holderOf(link);
    // Chi è disattivato non riceve più niente; se torna attivo il collegamento riprende.
    if (!link || !holder || !p || !p.enabled() || stopped(holder) || !db.getUser(userId)?.is_active) return;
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
      const stop = ctx && refused(err, p);
      if (stop && holder === link) ctx.saveState({ stopped: true });
      else if (stop) setLink(userId, holder.provider, { state: JSON.stringify({ ...JSON.parse(holder.state || '{}'), stopped: true }), last_error: `${err.message}. Ricollega il calendario` });
      const n = (pauses.get(k)?.n || 0) + 1;
      pauses.set(k, { n, until: Date.now() + Math.min(MAX_PAUSE, p.pollMs() * 2 ** (n - 1)) });
      setLink(userId, providerId, { last_error: stop && !/ricollega/i.test(err.message) ? `${err.message}. Ricollega il calendario`
        : ctx && !isMain(providerId) && (err.status === 404 || err.status === 410) ? 'Il calendario non c’è più, o non è più condiviso con te' : err.message });
    }
  }).finally(() => running.delete(k));
  running.set(k, run);
  return run;
}
// whole: con un servizio, anche gli altri calendari dell'account.
const syncUser = (userId, providerId = null, { auto = false, whole = false } = {}) => Promise.all(q.linksOf.all(userId).filter((l) => (!providerId || l.provider === providerId || (whole && serviceOf(l.provider) === providerId)) && !(auto && paused(userId, l.provider))).map((l) => syncLink(userId, l.provider)));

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
// Anche se adesso non c'è niente di attivo: un amministratore può attivarlo dopo.
function start() {
  if (interval) return;
  const tick = () => {
    for (const l of q.all.all()) {
      const p = providerOf(l.provider);
      if (p?.enabled() && !paused(l.user_id, l.provider) && Date.now() - (l.last_sync || 0) >= p.pollMs() - 5000) syncLink(l.user_id, l.provider);
    }
  };
  interval = setInterval(tick, 30000);
  interval.unref();
  setTimeout(tick, 10000).unref();
  if (enabledProviders().length) console.log('[calendari] attivi:', enabledProviders().map((p) => p.label).join(', '));
}

// ── Attivare un servizio dalle Impostazioni (ADR 0021) ───────
const configurable = () => [...providers.values()].filter((p) => chiavi.has(p.id));
const setup = () => configurable().map((p) => ({ id: p.id, label: p.label, kind: p.oauth ? 'oauth' : 'password', ...chiavi.describe(p.id) }));
// input null: si spegne. Collegamenti ed eventi restano, fermi, e ripartono se si riattiva.
async function configure(service, input) {
  const p = configurable().find((x) => x.id === service);
  if (!p) throw new HttpError(404, 'Calendario sconosciuto');
  if (chiavi.get(service).source === 'env') throw new HttpError(409, `${p.label} è impostato nel file .env del server: si cambia lì`);
  if (input) {
    const keys = chiavi.read(service, input);
    if (p.oauth) {
      let r;
      try { r = await p.oauth.probe(keys, postForm); } catch { throw new HttpError(502, `Il server non riesce a contattare ${p.label}: controlla la sua rete e riprova`); }
      const wrong = r && p.oauth.wrongKeys(r.j);
      if (wrong) throw new HttpError(400, wrong);
      // Un guasto, un limite o la pagina di un proxy non dicono niente sulle chiavi: non si
      // salvano, o coprirebbero quelle buone.
      if (r && !r.j.access_token && !(r.res.status >= 400 && r.res.status < 500 && r.res.status !== 429 && typeof r.j.error === 'string')) throw new HttpError(502, `${p.label} non ha detto se le chiavi vanno bene: riprova tra poco`);
    }
    chiavi.save(service, keys);
  } else chiavi.clear(service);
  // I token e le attese erano delle chiavi di prima.
  for (const k of tokens.keys()) if (k.endsWith(':' + service)) tokens.delete(k);
  for (const k of pauses.keys()) if (serviceOf(k.slice(k.indexOf(':') + 1)) === service) pauses.delete(k);
  // Chi era fermo per un accesso rifiutato riprova una volta: con queste chiavi può andare.
  if (p.oauth) for (const l of q.holders.all(service)) if (stopped(l)) setLink(l.user_id, service, { state: JSON.stringify({ ...JSON.parse(l.state), stopped: undefined }) });
}

// Eventi ripetuti che nel calendario collegato non ci sono, o sono diversi.
const repeating = db.raw.prepare("SELECT * FROM events WHERE user_id = ? AND deleted = 0 AND repeat <> 'none' ORDER BY start_date, id");
function warningOf(userId, p) {
  const only = [], foreign = [], refused = [], late = [];
  for (const e of repeating.all(userId)) {
    const m = q.byEvent.get(userId, p.id, e.id);
    if (!m && !livesIn(p.id, e)) continue;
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

// Un servizio spento a cui si era collegati resta nell'elenco, per dirlo e per scollegarsi.
const OFF = 'Spento su questo server: gli eventi restano fermi finché un amministratore non lo riattiva';
function status(userId) {
  return [...providers.values()].filter((p) => !p.subscribe && (p.enabled() || q.link.get(userId, p.id))).map((p) => {
    const l = q.link.get(userId, p.id);
    if (!p.enabled()) return { id: p.id, label: p.label, kind: p.oauth ? 'oauth' : 'password', hint: '', connected: true, off: true, account: l.account, lastSync: l.last_sync, error: OFF, warning: null };
    return { stopped: !!l && stopped(l), id: p.id, label: p.label, kind: p.oauth ? 'oauth' : 'password', hint: p.hint || '', connected: !!l, account: l?.account || null, lastSync: l?.last_sync || null, error: l?.last_error || null, warning: l ? warningOf(userId, p) : null };
  });
}
// Tutti i calendari collegati, uno per uno (Impostazioni › Integrazioni).
const calendarsOf = (userId) => q.linksOf.all(userId).filter((l) => providerOf(l.provider)?.enabled()).map((l) => ({
  id: l.provider, service: serviceOf(l.provider), main: isMain(l.provider), account: l.account, name: l.name, color: l.color, hidden: l.hidden, readonly: l.readonly, invites: l.invites,
  lastSync: l.last_sync, error: l.last_error, warning: isMain(l.provider) ? null : warningOf(userId, providerOf(l.provider)) }));

// ── Più calendari dello stesso account ───────────────────────
function mainCtx(userId, service) {
  const link = q.link.get(userId, service), p = providers.get(service);
  if (!link || !p?.list || !p.enabled()) throw new HttpError(404, 'Calendario non collegato');
  return makeCtx(link);
}
async function available(userId, service) {
  return inLane(userId, service, async () => {
    const ctx = mainCtx(userId, service), list = await ctx.p.list(ctx), linked = new Map(extrasOf(userId, service).map((l) => [l.calendar, l]));
    for (const c of list) {
      const l = c.main ? ctx.link : linked.get(c.id);
      if (l) saveInfo(l, c);
    }
    return list.map((c) => ({ id: c.id, name: c.name, color: c.color || null, readonly: !!c.readonly, main: !!c.main, linked: !!c.main || linked.has(c.id) }));
  });
}
// ids: i calendari che si vogliono oltre al principale. Gli altri si scollegano.
async function choose(userId, service, ids) {
  if (!Array.isArray(ids)) throw new HttpError(400, 'Manca l’elenco dei calendari');
  await inLane(userId, service, async () => {
    const ctx = mainCtx(userId, service), want = new Set(ids.map(String));
    const list = (await ctx.p.list(ctx)).filter((c) => !c.main && want.has(c.id));
    if (list.length > MAX_CALENDARS) throw new HttpError(400, `Al massimo ${MAX_CALENDARS} calendari per account`);
    const keep = new Set(list.map((c) => c.id));
    for (const l of extrasOf(userId, service)) if (!keep.has(l.calendar)) disconnect(userId, l.provider);
    for (const c of list) {
      q.addLink.run({ user_id: userId, provider: keyFor(service, c.id), account: ctx.account, secret: null, state: JSON.stringify({ ...ctx.p.stateFor?.(c), older: olderIn(userId, keyFor(service, c.id)) }), created_at: Date.now(),
        calendar: c.id, name: String(c.name || '').slice(0, 100), color: c.color || null, readonly: c.readonly ? 1 : 0, invites: c.invites || 0 });
    }
  });
  kick(userId, 0);
}
// Un calendario .ics da seguire, in sola lettura.
async function subscribe(userId, input) {
  const p = providers.get('ics');
  if (!p?.enabled()) throw new HttpError(404, 'Gli abbonamenti non sono attivi su questo server');
  if (q.linksOf.all(userId).filter((l) => serviceOf(l.provider) === 'ics').length >= MAX_CALENDARS) throw new HttpError(400, `Al massimo ${MAX_CALENDARS} abbonamenti`);
  const { secret, state, id, name, color } = await p.connect(input, (link) => makeCtx(link));
  const key = keyFor('ics', id);
  q.addLink.run({ user_id: userId, provider: key, account: null, secret: seal(secret), state: JSON.stringify(state), created_at: Date.now(), calendar: null, name, color, readonly: 1, invites: 0 });
  kick(userId, 0);
  return key;
}
function updateCalendar(userId, key, patch = {}) {
  const link = q.link.get(userId, key), set = {};
  if (!link) throw new HttpError(404, 'Calendario non collegato');
  if ('hidden' in patch) set.hidden = patch.hidden ? 1 : 0;
  if ('name' in patch) set.name = String(patch.name || '').replace(/[\u0000-\u001f\u007f<>]/g, ' ').trim().slice(0, 100) || link.name;
  if ('color' in patch && (patch.color === null || /^#[0-9a-f]{6}$/i.test(patch.color))) set.color = patch.color;
  if (Object.keys(set).length) setLink(userId, key, set);
}

// ── Risposta a un invito ─────────────────────────────────────
// Solo con la rete: chi risponde deve sapere se la risposta è partita.
async function respond(userId, eventId, response, all = false) {
  if (!M.RESPONSES.slice(1).includes(response)) throw new HttpError(400, 'Risposta non valida');
  const first = q.event.get(eventId);
  if (!first || first.deleted || first.user_id !== userId) throw new HttpError(404, 'Evento non trovato');
  return inLane(userId, first.calendar, async () => {
    const link = first.calendar && q.link.get(userId, first.calendar), m = link && q.byEvent.get(userId, first.calendar, eventId);
    if (!m || !link.invites || !M.isGuest(first)) throw new HttpError(409, 'A questo evento non si può rispondere da qui');
    if (!providerOf(link.provider)?.enabled()) throw new HttpError(409, 'Questo calendario è spento sul server: la risposta non partirebbe');
    const ctx = makeCtx(link), r = await ctx.p.respond(ctx, m, response, all);
    // Subito in Raptor; il resto (chi altro ha risposto) si rilegge.
    const cur = q.event.get(eventId), sent = m.raptor_updated === cur.updated_at;
    const saved = saveRaptor(userId, eventId, { attendees: M.attendeesOf(cur).map((a) => (a.self ? { ...a, response } : a)) });
    if (sent && saved) q.saveMap.run({ ...m, raptor_updated: saved.updated_at });
    const now = q.byEvent.get(userId, first.calendar, eventId);
    if (now) await refresh(ctx, now).catch((err) => console.warn(`[calendari] ${ctx.p.id}: risposta inviata, rilettura non riuscita`, err.message));
    if (all) kick(userId, 0);
    return { response, series: !!r?.series && !all };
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
  // Gli altri calendari dell'account usano le credenziali di questo.
  if (isMain(providerId)) for (const x of extrasOf(userId, providerId)) disconnect(userId, x.provider);
  // Senza makeCtx: scollegare deve riuscire anche con credenziali non più leggibili.
  const p = providerOf(providerId);
  if (p) dropCopies({ uid: userId, p, mapsOf: (origin) => q.ofOrigin.all(userId, providerId, origin) });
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
module.exports = { setup, configure, available, choose, subscribe, updateCalendar, respond, calendarsOf, canSubscribe: () => !!providers.get('ics')?.enabled(), resetUser, register, startOAuth, finishOAuth, connectWithPassword, syncUser, kick, start, status, disconnect, _setFetch, _internal: { seal, unseal } };
