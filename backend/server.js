const express = require('express');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const compression = require('compression');
const session = require('express-session');
const SQLiteStore = require('./session-store')(session);
const path = require('path');
const https = require('https');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const db = require('./db');
const auth = require('./auth');
const push = require('./push');
const calendars = require('./calsync');
const mailer = require('./mailer');
const usage = require('./usage');
// Vuota se chi ha costruito l'immagine non l'ha passata: meglio di un numero sbagliato.
const serverVersion = (process.env.RAPTOR_VERSIONE || '').replace(/^v(?=\d)/, '');

const app = express();
const PORT = process.env.PORT || 3000;
const HTTPS_PORT = process.env.HTTPS_PORT || 3443;
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const ALLOW_HTTP = process.env.ALLOW_HTTP === 'true';
const ORG_NAME = process.env.ORG_NAME || '';
const PUBLIC_DIR = path.join(__dirname, 'public');
const DB_DIR = path.dirname(process.env.DB_PATH || path.join(__dirname, 'data', 'raptor.db'));
const CERT_PATH = process.env.CERT_PATH || '/app/certs/server.crt';
const KEY_PATH = process.env.KEY_PATH || '/app/certs/server.key';
const HAS_CERTS = fs.existsSync(CERT_PATH) && fs.existsSync(KEY_PATH);

const TRUST_PROXY = Number(process.env.TRUST_PROXY ?? 0);
if (TRUST_PROXY > 0) app.set('trust proxy', TRUST_PROXY);

let SESSION_SECRET = process.env.SESSION_SECRET;
if (!SESSION_SECRET || SESSION_SECRET.length < 16) {
  SESSION_SECRET = crypto.randomBytes(48).toString('hex');
  console.warn('[raptor] SESSION_SECRET assente o corto: segreto temporaneo, le sessioni non sopravvivono al riavvio');
}

// Nelle pagine girano solo gli script di Raptor: i file serviti da qui e quelli
// scritti dentro l'HTML, riconosciuti dall'impronta. Se un testo di un altro
// utente finisse nella pagina come HTML, il suo script non partirebbe.
const csp = (hashes = []) => `script-src ${["'self'", ...hashes].join(' ')}; frame-ancestors 'self'; object-src 'none'; base-uri 'self'`;
const pageCsp = new Map(); // file → { at: data del file, value }
function cspFor(file, stat) {
  const cur = pageCsp.get(file);
  if (cur && cur.at === stat.mtimeMs) return cur.value;
  const inline = [...fs.readFileSync(file, 'utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const value = csp(inline.map(([, code]) => `'sha256-${crypto.createHash('sha256').update(code).digest('base64')}'`));
  pageCsp.set(file, { at: stat.mtimeMs, value });
  return value;
}

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': csp(),
  });
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=15552000');
  next();
});

app.get('/healthz', (req, res) => res.json({ ok: true }));

// Statistiche d'uso (richieste, tempi, errori) per l'amministratore: usage.js.
app.use(usage.middleware);

// Risposte compresse (gzip) per chi le accetta: il primo sync di chi vede
// migliaia di task pesa megabyte, compresso un decimo. Lo zlib di Node lavora
// fuori dal thread principale, quindi non rallenta le altre richieste.
app.use(compression({ threshold: 2048 }));

// Porta HTTP: solo redirect verso HTTPS (salvo ALLOW_HTTP=true).
app.use((req, res, next) => {
  if (req.secure || ALLOW_HTTP || !HAS_CERTS) return next();
  const host = (req.headers.host || 'localhost').replace(/:\d+$/, '');
  const base = PUBLIC_URL || `https://${host}:${process.env.PUBLIC_HTTPS_PORT || HTTPS_PORT}`;
  res.redirect(308, base + req.originalUrl);
});

// ── App Android ──────────────────────────────────────────────
// L'interfaccia è dentro l'app (origine appassets) e chiama il server con il
// token del dispositivo: CORS solo per quell'origine, mai cookie.
const CLIENT_ORIGINS = new Set(['https://appassets.androidplatform.net',
  ...(process.env.CLIENT_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean)]);
app.use('/api/', (req, res, next) => {
  const origin = req.headers.origin;
  if (!origin || !CLIENT_ORIGINS.has(origin)) return next();
  delete req.headers.cookie;
  res.set({ 'Access-Control-Allow-Origin': origin, Vary: 'Origin' });
  if (req.method !== 'OPTIONS') return next();
  res.set({ 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Mime, X-Filename', 'Access-Control-Max-Age': '600' });
  res.sendStatus(204);
});
app.use('/api/', (req, res, next) => {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return next();
  const tok = h.slice(7).trim();
  // Chiave API personale: solo /api/v1, e con «lettura» solo GET.
  if (tok.startsWith('rk_')) {
    const k = db.apiKeyByToken(tok);
    const u = k && db.getUser(k.user_id);
    if (!u || !u.is_active) return res.status(401).json({ error: 'Chiave API non valida, scaduta o revocata' });
    if (!req.path.startsWith('/v1/')) return res.status(403).json({ error: 'Con la chiave API si usa solo /api/v1' });
    if (k.scope !== 'write' && !['GET', 'HEAD'].includes(req.method)) return res.status(403).json({ error: 'Chiave in sola lettura' });
    delete req.headers.cookie;
    req.apiKey = k;
    req.session = { userId: u.id, regenerate(cb) { cb(); }, destroy(cb) { if (cb) cb(); }, save(cb) { if (cb) cb(); } };
    return next();
  }
  const d = db.deviceByToken(tok);
  const u = d && db.getUser(d.user_id);
  if (!u || !u.is_active) return res.status(401).json({ error: 'Dispositivo non collegato o collegamento revocato' });
  req.device = d;
  req.session = { userId: u.id, regenerate(cb) { cb(); }, destroy(cb) { if (cb) cb(); }, save(cb) { if (cb) cb(); } };
  next();
});

const sessions = new SQLiteStore({ db: 'sessions.db', dir: DB_DIR });
app.use(session({
  store: sessions,
  secret: SESSION_SECRET,
  name: 'raptor.sid',
  resave: false, saveUninitialized: false, rolling: true,
  cookie: { secure: 'auto', httpOnly: true, sameSite: 'lax', maxAge: 30 * 24 * 60 * 60 * 1000 },
}));

// Browser condiviso: una scheda rimasta aperta manda con la sessione di chi è entrato
// dopo. Dice di chi sono i suoi dati, e se non è la stessa persona non si scrive nulla.
app.use('/api/', (req, res, next) => {
  const of = req.headers['x-raptor-user'];
  if (!of || !req.session?.userId || of === String(req.session.userId)) return next();
  res.status(409).json({ error: 'In questo browser è cambiato l\'account: ricarica la pagina', other_user: true });
});

// Contano solo i tentativi falliti, per indirizzo e nome utente: dietro un
// proxy o un NAT tutto l'ufficio arriva dallo stesso indirizzo, e chi sbaglia
// la password più volte non deve bloccare l'accesso ai colleghi. Un limite
// più largo per indirizzo ferma chi prova tanti nomi diversi.
const LOGIN_WINDOW = 15 * 60 * 1000;
const loginMsg = { error: 'Troppi tentativi, riprova tra 15 minuti' };
const loginUser = (req) => String(req.body?.username || '').trim().toLowerCase().slice(0, 100);
// Chi ha una rete IPv6 cambia indirizzo quando vuole: conta la rete (/56).
const byIp = (req) => ipKeyGenerator(req.ip);
const loginUserLimiter = rateLimit({ windowMs: LOGIN_WINDOW, max: 10, skipSuccessfulRequests: true, message: loginMsg, keyGenerator: (req) => `${byIp(req)}|${loginUser(req)}` });
const loginIpLimiter = rateLimit({ windowMs: LOGIN_WINDOW, max: Number(process.env.LOGIN_FAILS_PER_IP) || 200, skipSuccessfulRequests: true, message: loginMsg });
const loginLimiter = [loginIpLimiter, loginUserLimiter];
const apiLimiter = rateLimit({ windowMs: 60 * 1000, max: Number(process.env.API_RATE_PER_MIN) || 600, keyGenerator: (req) => (req.session?.userId ? `u:${req.session.userId}` : byIp(req)) });
app.use('/api/', apiLimiter);
// Il corpo si legge dopo sessione e limiti: i 20 MB servono al sync e alla
// copia, e chi non è entrato non può far leggere al server richieste enormi.
const jsonUser = express.json({ limit: '20mb' }), jsonGuest = express.json({ limit: '100kb' });
app.use((req, res, next) => (req.session?.userId ? jsonUser : jsonGuest)(req, res, next));
// Senza corpo Express 5 lascia req.body undefined: le rotte contano su un oggetto.
app.use((req, res, next) => { req.body ??= {}; next(); });
// Quello che può chiamare chi non è entrato.
const GUEST = /^\/api\/(login|setup|devices\/login|invite|link)(\/|$)/;
app.use(['/api/login', '/api/setup', '/api/devices/login', '/api/invite'], loginLimiter);

// ── Helpers ──────────────────────────────────────────────────
function currentUser(req) {
  const id = req.session?.userId;
  const u = id && db.getUser(id);
  if (!u || !u.is_active) return null;
  // Si ricontrolla qui, non solo all'arrivo: una richiesta tenuta aperta non
  // deve sopravvivere alla revoca (password cambiata nel frattempo).
  if (req.device) return db.deviceAlive(req.device.id) ? u : null;
  if (req.apiKey) return db.apiKeyAlive(req.apiKey.id) ? u : null;
  return (req.session.accessRev || 0) === db.accessRev(u.id) ? u : null;
}
function requireAuth(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: 'Accesso richiesto' });
  req.user = u;
  next();
}
function requireAdmin(req, res, next) {
  if (!req.user?.is_admin) return res.status(403).json({ error: 'Solo amministratori' });
  next();
}
// Un errore scritto per chi usa Raptor (throw new Error('…')) torna col suo
// testo. Quelli di SQLite o di programmazione no: finiscono nel log e in un 500.
const userError = (e) => {
  if (e.code === 'SQLITE_CONSTRAINT_UNIQUE' && e.message.includes('users.username')) return 'Nome utente già usato';
  if (e.constructor !== Error) throw e;
  return e.message;
};
const or400 = (fn) => (req, res) => {
  try { fn(req, res); } catch (e) { res.status(400).json({ error: userError(e) }); }
};
// Un errore in una funzione async va al gestore degli errori. (Con Express 5
// basterebbe restituire la promessa.)
const later = (fn) => (req, res, next) => { fn(req, res, next).catch(next); };
const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.display_name || u.username, firstName: u.first_name || '', lastName: u.last_name || '', email: u.email || null, source: u.source, isAdmin: !!u.is_admin });
function loginSession(req, user, cb) {
  req.session.regenerate((err) => {
    if (err) return cb(err);
    req.session.userId = user.id;
    req.session.accessRev = db.accessRev(user.id);
    req.session.save(cb);
  });
}
// Apre la sessione e risponde con l'utente (accesso, primo avvio, invito).
const enter = (req, res, u) => loginSession(req, u, (err) => (err ? res.status(500).json({ error: 'Sessione non creata' }) : res.json({ user: publicUser(u) })));
function baseUrl(req) {
  if (PUBLIC_URL) return PUBLIC_URL;
  return `${req.protocol}://${req.headers.host}`;
}

// Mail a un utente, se l'ha attivata per quel tipo. Il link è solo PUBLIC_URL:
// l'indirizzo della richiesta lo sceglie chi la manda (header Host).
function mailUser(userId, kind, subject, text) {
  const to = mailer.enabled() && db.mailFor(userId, kind);
  if (to) mailer.sendNotice(to, { subject, text, url: PUBLIC_URL ? PUBLIC_URL + '/' : '', org: ORG_NAME })
    .catch((e) => console.warn(`[mail] avviso «${kind}» non inviato:`, e.message));
}
// Notifica a un utente: push sempre, mail secondo le sue preferenze.
function notify(userId, kind, payload) {
  push.sendToUser(userId, payload).catch(() => {});
  mailUser(userId, kind, payload.title, payload.body);
}
push.setMailer((userId, payload) => mailUser(userId, 'reminder', payload.title, `Promemoria: ${payload.body}`));

// ── Accesso ──────────────────────────────────────────────────
app.get('/api/auth/config', (req, res) => {
  const oc = auth.oidcConfig();
  res.json({ needsSetup: db.countUsers() === 0, oidc: oc.enabled ? { label: oc.label } : null, orgName: ORG_NAME });
});

// Primo avvio: si crea l'amministratore. Poi l'endpoint non serve più.
app.post('/api/setup', or400((req, res) => {
  if (db.countUsers() > 0) return res.status(409).json({ error: 'Già configurato' });
  const u = db.createUser({ username: req.body.username, password: req.body.password, displayName: req.body.displayName, isAdmin: 1 });
  enter(req, res, u);
}));

app.post('/api/login', (req, res) => {
  try {
    const u = auth.localLogin(req.body.username, req.body.password);
    enter(req, res, u);
  } catch (e) { res.status(401).json({ error: userError(e) }); }
});

app.post('/api/logout', (req, res) => {
  // Dall'app («Scollega il server»): il suo token non vale più.
  if (req.device) return res.json({ ok: db.deleteDevice(req.device.user_id, req.device.id) });
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/me', requireAuth, (req, res) => res.json({ user: publicUser(req.user), device: req.device ? { id: req.device.id, name: req.device.name } : null, version: serverVersion }));

// Profilo: ognuno cambia il proprio nome visualizzato, nome e cognome.
// Username ed email no: lo username lo cambia l'admin, l'email passa dalla
// conferma via mail (Impostazioni › Notifiche › Notifiche via email e calendari).
app.put('/api/me/profile', requireAuth, or400((req, res) => {
  const b = req.body || {};
  const patch = Object.fromEntries(['displayName', 'firstName', 'lastName'].filter((k) => k in b).map((k) => [k, b[k]]));
  res.json({ user: publicUser(db.updateUser(req.user.id, patch)) });
}));

// Cambia la password e chiude ogni altro accesso. Chi la cambia per sé resta
// dentro, con una sessione nuova.
function changePassword(req, res, user, password) {
  let revoked;
  try { db.setPassword(user.id, password); revoked = db.revokeAccess(user.id, user.id === req.user.id ? req.device?.id : null); } catch (e) { return res.status(400).json({ error: userError(e) }); }
  revoked.sessions = sessions.destroyUser(user.id);
  if (user.id !== req.user.id || req.device) return res.json({ ok: true, revoked });
  loginSession(req, user, (err) => (err ? res.status(500).json({ error: 'Password cambiata: rientra con quella nuova' }) : res.json({ ok: true, revoked })));
}
app.post('/api/me/password', requireAuth, (req, res) => {
  if (req.user.source !== 'local') return res.status(400).json({ error: 'La password si cambia sul provider SSO' });
  if (!db.checkPassword(req.body.current, req.user.password_hash)) return res.status(400).json({ error: 'Password attuale errata' });
  changePassword(req, res, req.user, req.body.password);
});

app.get('/auth/oidc', later(async (req, res) => {
  const cfg = auth.oidcConfig();
  if (!cfg.enabled) return res.redirect('/login.html?error=sso_off');
  try {
    const { url, pending } = await auth.startLogin(cfg, cfg.redirectUri || `${baseUrl(req)}/auth/oidc/callback`);
    req.session.oidc = pending;
    req.session.save(() => res.redirect(url));
  } catch (e) {
    console.error('[oidc] avvio fallito:', e.message);
    res.redirect('/login.html?error=sso');
  }
}));

app.get('/auth/oidc/callback', later(async (req, res) => {
  const cfg = auth.oidcConfig();
  const pending = req.session.oidc;
  delete req.session.oidc;
  if (!cfg.enabled || !pending || !req.query.code || req.query.state !== pending.state) return res.redirect('/login.html?error=sso');
  try {
    const info = await auth.finishLogin(cfg, pending, String(req.query.code));
    const u = auth.syncOidcUser(cfg, info);
    loginSession(req, u, () => res.redirect('/'));
  } catch (e) {
    console.error('[oidc] callback fallito:', e.message);
    res.redirect('/login.html?error=sso');
  }
}));

// ── Dispositivi (app Android) ────────────────────────────────
// Dall'app: nome utente e password → token. Per chi entra con SSO: il token
// si crea dal browser (Impostazioni › Integrazioni › Collega l'app Android) e si incolla nell'app.
app.post('/api/devices/login', (req, res) => {
  try {
    const u = auth.localLogin(req.body.username, req.body.password);
    res.json({ token: db.createDevice(u.id, req.body.name || 'Android'), user: publicUser(u) });
  } catch (e) { res.status(401).json({ error: userError(e) }); }
});
app.post('/api/devices', requireAuth, (req, res) => {
  res.json({ token: db.createDevice(req.user.id, req.body.name || 'Android') });
});
app.get('/api/devices', requireAuth, (req, res) => res.json({ devices: db.listDevices(req.user.id), current: req.device?.id || null }));
app.delete('/api/devices/:id', requireAuth, (req, res) => {
  res.json({ ok: db.deleteDevice(req.user.id, Number(req.params.id)) });
});

// ── Sincronizzazione ─────────────────────────────────────────
// GET: tutto ciò che è cambiato dopo "since". POST: le modifiche del client,
// poi le modifiche del server dopo "since" (una sola andata e ritorno).
// Il primo sync di un dispositivo (since 0) manda tutto quello che l'utente
// vede: con migliaia di task pesa megabyte e tiene occupato il server per
// qualche decimo di secondo. Quando tutto l'ufficio apre Raptor insieme (il
// primo giorno, dopo un ripristino) si mettono in fila, FULL_SYNC_MAX alla
// volta: tra uno e l'altro passano i sync normali degli altri, e in memoria
// restano le risposte di pochi sync invece che di tutti (test di carico con
// 300 utenti che ne vedono 20.000 ciascuno: 3,5 GB senza la fila).
const FULL_SYNC_MAX = Number(process.env.FULL_SYNC_MAX) || 2;
let fullRunning = 0;
const fullQueue = [];
function fullSyncSlot(req, res, next) {
  const since = Number(req.method === 'GET' ? req.query.since : req.body?.since) || 0;
  if (since > 0) return next();
  let state = 'waiting';
  const release = () => {
    if (state === 'running') { fullRunning--; const go = fullQueue.shift(); if (go) go(); }
    state = 'done';
  };
  res.once('finish', release);
  res.once('close', release);
  const go = () => {
    // Chi ha chiuso mentre aspettava non occupa il posto: tocca al prossimo.
    if (state === 'done') { const g = fullQueue.shift(); if (g) g(); return; }
    state = 'running';
    fullRunning++;
    next();
  };
  if (fullRunning < FULL_SYNC_MAX) go(); else fullQueue.push(go);
}
const fullSyncWaiting = () => ({ running: fullRunning, waiting: fullQueue.length });

app.get('/api/sync', requireAuth, fullSyncSlot, (req, res) => {
  res.json(db.changesSince(req.user.id, Number(req.query.since) || 0, req.query.reminders === '1'));
});
app.post('/api/sync', requireAuth, fullSyncSlot, (req, res) => {
  const since = Number(req.body.since) || 0;
  // seen: l'ultima revisione vista prima di scollegarsi, per chi si ricollega qui.
  for (const rev of [since, Number(req.body.seen) || 0]) db.noteSeen(req.user.id, rev);
  const conflicts = [], notices = [], taken = [], denied = [];
  const rejected = req.body.restore ? [] : null;
  // Un'app che non annuncia order: 1 (APK vecchio) non gestisce le posizioni: le sue non cancellano quelle salvate (F1).
  // Senza rrule: 1 le ricorrenze sono per lei valori sconosciuti: la regola salvata non si tocca (C2).
  // reminders, anche vuoto, annuncia che l'app conosce i promemoria personali: averlo nella risposta dice che li conosce il server (ADR 0019).
  const applied = db.applyChanges(req.user.id, { tasks: req.body.tasks || [], projects: req.body.projects || [], sections: req.body.sections || [], events: req.body.events || [], alarms: req.body.alarms || [], collapsed: req.body.collapsed || [], section_collapsed: req.body.section_collapsed || [],
    filters: req.body.filter_owner == null || req.body.filter_owner === req.user.id ? req.body.filters || [] : [], reminders: req.body.reminders, deleting: req.body.deleting, task_order: req.body.task_order || [], view_sort: req.body.view_sort || [], place: req.body.order !== 1, rules: req.body.rrule === 1, legacy: req.body.order !== 1 }, conflicts, notices, req.device ? req.device.name : 'browser', rejected, taken, denied);
  // Righe nuove con un id già di un altro: non è stato scritto nulla. Il
  // dispositivo dà loro un altro id e rimanda tutto.
  if (taken.length) return res.json({ taken: userBackup.substitute(req.user.id, taken) });
  if (Array.isArray(req.body.events) && req.body.events.length) calendars.kick(req.user.id);
  // Task assegnato a qualcuno: gli arriva una notifica (e la mail, se l'ha chiesta).
  const by = req.user.display_name || req.user.username;
  // Non per quelli che tornano da una copia: l'avviso l'avevano già avuto.
  for (const n of req.body.restore ? [] : notices.slice(0, 50)) {
    notify(n.user, 'assign', { title: `${by} ti ha assegnato un task`, body: n.task.title || 'Task', tag: `assign-${n.task.id}`, taskId: n.task.id });
  }
  // Preferenze dei progetti (preferiti, viste, sottoprogetti): arrivano solo se cambiate.
  const prefs = req.body.prefs && typeof req.body.prefs === 'object' ? db.setProjectPrefs(req.user.id, req.body.prefs) : db.projectPrefs(req.user.id);
  const sentTasks = (req.body.tasks || []).map((t) => t?.id).filter((id) => typeof id === 'string');
  res.json({ applied, conflicts: conflicts.slice(0, 200), ...db.changesSince(req.user.id, since, Array.isArray(req.body.reminders), sentTasks), prefs, ...(rejected && { rejected }), ...(denied.length && { denied }) });
});

// Registro delle attività: le voci più recenti prima (before per le precedenti).
app.get('/api/activity', requireAuth, (req, res) => {
  const kind = ['tasks', 'projects', 'events', 'alarms'].includes(req.query.kind) ? req.query.kind : null;
  const item = db.isId(req.query.item) ? req.query.item : null;
  res.json({ entries: db.activityFor(req.user.id, { before: req.query.before, limit: req.query.limit, kind, item, from: req.query.from }) });
});

// Sveglie per l'app Android, che le scarica da sola ad app chiusa.
app.get('/api/alarms', requireAuth, (req, res) => res.json({ alarms: db.userAlarms(req.user.id) }));

// ── Task via email ───────────────────────────────────────────
const mail = require('./mail');
// Le mail di conferma vanno a un indirizzo scelto da chi le chiede: poche all'ora.
const emailLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 5, skip: () => !mailer.enabled() || !PUBLIC_URL, skipFailedRequests: true, keyGenerator: (req) => `u:${req.user.id}`, message: { error: 'Troppe richieste, riprova tra un\'ora' } });
const mailSenders = (req) => ({ senders: mail.senders(req.user.id), pending: mail.pendingSenders(req.user.id) });
app.get('/api/mail', requireAuth, (req, res) => {
  const st = mail.status();
  res.json({ enabled: st.enabled, address: st.address, ...mailSenders(req), error: req.user.is_admin ? st.lastError : null });
});
app.post('/api/mail/senders', requireAuth, emailLimiter, later(async (req, res) => {
  let ask = null;
  try {
    // Senza posta in uscita non c'è modo di chiedere conferma: l'indirizzo vale subito.
    if (mailer.enabled() && PUBLIC_URL) ask = mail.requestSender(req.user.id, req.body?.address);
    else mail.addSender(req.user.id, req.body?.address);
  } catch (e) { return res.status(400).json({ error: userError(e) }); }
  if (ask) try {
    await mailer.sendVerify(ask.addr, { url: `${PUBLIC_URL}/email/conferma/${ask.token}`, org: ORG_NAME, by: req.user.display_name || req.user.username });
  } catch (e) {
    mail.removeSender(req.user.id, ask.addr);
    return res.status(502).json({ error: 'Mail non partita: ' + e.message });
  }
  res.json(mailSenders(req));
}));
app.delete('/api/mail/senders/:addr', requireAuth, (req, res) => {
  mail.removeSender(req.user.id, req.params.addr);
  res.json(mailSenders(req));
});

// ── Progetti condivisi (server e browser) ────────────────────
// Come Vikunja: si condivide con una persona o con un team, con permesso
// read (sola lettura), write (lettura e scrittura) o admin (gestisce anche
// la condivisione). Il proprietario e gli admin aggiungono e tolgono.
const pid = (req) => String(req.params.id);
function shareInfo(req) {
  const o = db.getUser(db.projectOwner(pid(req)));
  const right = db.projectRight(req.user.id, pid(req));
  return { owner: { id: o.id, username: o.username, display_name: o.display_name }, members: db.projectMembers(pid(req)), teams: db.projectTeams(pid(req)),
    people: db.projectPeople(pid(req), req.user.id), mine: o.id === req.user.id, canManage: right >= 3, role: ['', 'read', 'write', 'admin', 'owner'][right] };
}
const notFound = (res) => res.status(404).json({ error: 'Progetto non trovato sul server: sincronizza e riprova' });
// Rotte di chi gestisce il progetto: per gli altri il progetto non esiste.
const manageProject = [requireAuth, (req, res, next) => (db.canManageProject(req.user.id, pid(req)) ? next() : notFound(res))];
app.get('/api/projects/:id/members', requireAuth, (req, res) => {
  if (!db.projectOwner(pid(req)) || !db.canAccessProject(req.user.id, pid(req))) return notFound(res);
  res.json(shareInfo(req));
});
app.post('/api/projects/:id/members', manageProject, or400((req, res) => {
  const u = db.getUserByUsername(String(req.body?.username || '').trim());
  if (!u || !u.is_active) return res.status(404).json({ error: 'Utente non trovato' });
  db.shareProject(req.user.id, pid(req), u.id, req.body?.role);
  res.json(shareInfo(req));
}));
app.patch('/api/projects/:id/members/:uid', manageProject, or400((req, res) => {
  const uid = Number(req.params.uid);
  if (!db.projectMembers(pid(req)).some((m) => m.id === uid)) return notFound(res);
  db.shareProject(req.user.id, pid(req), uid, req.body?.role);
  res.json(shareInfo(req));
}));
app.delete('/api/projects/:id/members/:uid', requireAuth, (req, res) => {
  const uid = Number(req.params.uid);
  if (!db.canManageProject(req.user.id, pid(req)) && uid !== req.user.id) return notFound(res);
  const left = db.unshareProject(pid(req), uid);
  // Chi vede il progetto da un team o da un progetto padre non lo lascia da qui: altrimenti
  // l'app direbbe che è uscito, e lo vedrebbe ancora.
  if (!left && uid === req.user.id && db.canAccessProject(uid, pid(req))) {
    return res.status(409).json({ error: db.projectOwner(pid(req)) === uid ? 'Il proprietario non può lasciare il progetto' : 'Non sei stato aggiunto di persona: vedi il progetto da un team o da un progetto padre' });
  }
  res.json(db.canAccessProject(req.user.id, pid(req)) ? shareInfo(req) : { left: true });
});
app.post('/api/projects/:id/teams', manageProject, or400((req, res) => {
  const teamId = Number(req.body?.teamId);
  // Si condivide con i propri team; l'amministratore del server con tutti.
  if (!req.user.is_admin && !db.isTeamMember(req.user.id, teamId) && !db.projectTeams(pid(req)).some((t) => t.id === teamId)) return res.status(404).json({ error: 'Team non trovato' });
  db.shareProjectTeam(req.user.id, pid(req), teamId, req.body?.role);
  res.json(shareInfo(req));
}));
app.delete('/api/projects/:id/teams/:tid', manageProject, (req, res) => {
  db.unshareProjectTeam(pid(req), Number(req.params.tid));
  res.json(shareInfo(req));
});
// Elenco utenti per scegliere con chi condividere (solo nome utente e nome).
app.get('/api/users', requireAuth, (req, res) => {
  res.json({ users: db.listUsers().filter((u) => u.is_active && u.id !== req.user.id).map((u) => ({ id: u.id, username: u.username, display_name: u.display_name })) });
});

// ── Team ─────────────────────────────────────────────────────
const canSeeTeam = (req, t) => t && (req.user.is_admin || db.isTeamMember(req.user.id, t.id));
const canManageTeam = (req, t) => t && (req.user.is_admin || db.isTeamAdmin(req.user.id, t.id));
// Rotte di un team: per chi non può (vederlo, gestirlo) il team non esiste.
const teamRoute = (can) => [requireAuth, (req, res, next) => {
  req.team = db.getTeam(req.params.id);
  if (can(req, req.team)) next(); else res.status(404).json({ error: 'Team non trovato' });
}];
const seeTeam = teamRoute(canSeeTeam), manageTeam = teamRoute(canManageTeam);
const leaveOrManage = teamRoute((req, t) => canManageTeam(req, t) || (t && Number(req.params.uid) === req.user.id && db.isTeamMember(req.user.id, t.id)));
const teamInfo = (req, t) => ({ team: { ...t, admin: canManageTeam(req, t) }, members: db.teamMembers(t.id) });
app.get('/api/teams', requireAuth, (req, res) => res.json({ teams: db.listTeams(req.user.id, !!req.user.is_admin) }));
app.post('/api/teams', requireAuth, or400((req, res) => {
  const t = db.createTeam(req.user.id, req.body || {});
  res.json(teamInfo(req, t));
}));
app.get('/api/teams/:id', seeTeam, (req, res) => res.json(teamInfo(req, req.team)));
app.put('/api/teams/:id', manageTeam, or400((req, res) => {
  db.updateTeam(req.team.id, req.body || {});
  res.json(teamInfo(req, db.getTeam(req.team.id)));
}));
app.delete('/api/teams/:id', manageTeam, (req, res) => {
  db.deleteTeam(req.team.id);
  res.json({ ok: true });
});
app.post('/api/teams/:id/members', manageTeam, (req, res) => {
  const u = db.getUserByUsername(String(req.body?.username || '').trim());
  if (!u || !u.is_active) return res.status(404).json({ error: 'Utente non trovato' });
  db.addTeamMember(req.team.id, u.id, !!req.body?.admin);
  res.json(teamInfo(req, req.team));
});
app.patch('/api/teams/:id/members/:uid', manageTeam, or400((req, res) => {
  db.setTeamAdmin(req.team.id, Number(req.params.uid), !!req.body?.admin);
  res.json(teamInfo(req, req.team));
}));
app.delete('/api/teams/:id/members/:uid', leaveOrManage, or400((req, res) => {
  db.removeTeamMember(req.team.id, Number(req.params.uid));
  res.json(canSeeTeam(req, req.team) ? teamInfo(req, req.team) : { left: true });
}));

// ── Calendario ICS (Outlook, Google) ─────────────────────────
const ics = require('./ics');
const calUrl = (req, token) => `${baseUrl(req)}/cal/${token}.ics`;
app.get('/api/calendar', requireAuth, (req, res) => res.json({ active: db.hasCalendarToken(req.user.id) }));
app.post('/api/calendar', requireAuth, (req, res) => res.json({ url: calUrl(req, db.createCalendarToken(req.user.id)) }));
app.delete('/api/calendar', requireAuth, (req, res) => { db.deleteCalendarToken(req.user.id); res.json({ ok: true }); });

// ── Calendari esterni (Outlook, Google, CalDAV), in tutte e due le direzioni ─
// Facoltativi: compaiono solo quelli attivi sul server, dal .env o dalle Impostazioni
// (ADR 0021). Un servizio può avere più calendari, ognuno con la sua chiave (ADR 0020).
const PROVIDER = /^[a-z]{2,20}$/;
const { importIcs } = require('./calsync/importa');
const { redirectProblem } = require('./calsync/chiavi');
// Dove il servizio rimanda dopo l'accesso: va registrato uguale da Microsoft e Google.
const ownRedirect = (id) => ({ outlook: process.env.MS_REDIRECT_URI, google: process.env.GOOGLE_REDIRECT_URI })[id];
const calRedirect = (req, id) => ownRedirect(id) || `${baseUrl(req)}/auth/cal/${id}/callback`;
// setup: solo per gli amministratori, che cosa si può attivare. Mai i segreti.
const calendarSetup = (req) => (!req.user.is_admin ? null : calendars.setup().map((s) => {
  if (s.kind !== 'oauth') return s;
  const redirect = calRedirect(req, s.id);
  return { ...s, redirect, problem: redirectProblem(s.id, redirect), fixed: !!(PUBLIC_URL || ownRedirect(s.id)) };
}));
const calendarList = (req) => ({ providers: calendars.status(req.user.id), calendars: calendars.calendarsOf(req.user.id), subscribe: calendars.canSubscribe(), setup: calendarSetup(req) });
// Un 401 del servizio non è un 401 di Raptor: l'app crederebbe di doversi ricollegare.
const calendarRoute = (fn) => later(async (req, res) => {
  try { res.json(await fn(req)); } catch (e) { res.status([400, 404, 409, 413].includes(e.status) ? e.status : e.status && e.status < 500 ? 400 : 502).json({ error: e.message }); }
});
app.get('/api/calendars', requireAuth, (req, res) => res.json(calendarList(req)));
app.post('/api/calendars/ics', requireAuth, calendarRoute(async (req) => { await calendars.subscribe(req.user.id, req.body || {}); return calendarList(req); }));
app.post('/api/calendars/import', requireAuth, express.text({ type: () => true, limit: '5mb' }), calendarRoute(async (req) => {
  const key = typeof req.query.calendar === 'string' && req.query.calendar ? req.query.calendar : null;
  if (key && !calendars.calendarsOf(req.user.id).some((c) => c.id === key && !c.readonly)) throw Object.assign(new Error('In questo calendario non si può scrivere'), { status: 400 });
  const done = await importIcs(req.user.id, req.body, key);
  calendars.kick(req.user.id, 0);
  return done;
}));
// I calendari dell'account: quali ci sono, e quali seguire oltre al principale.
app.get('/api/calendars/:provider/available', requireAuth, calendarRoute(async (req) => ({ calendars: await calendars.available(req.user.id, req.params.provider) })));
app.put('/api/calendars/:provider/available', requireAuth, calendarRoute(async (req) => { await calendars.choose(req.user.id, req.params.provider, req.body?.ids); return calendarList(req); }));
app.post('/api/calendars/:provider/sync', requireAuth, later(async (req, res) => {
  await calendars.syncUser(req.user.id, req.params.provider === 'all' ? null : req.params.provider, { whole: true });
  res.json(calendarList(req));
}));
// CalDAV: indirizzo, utente e password.
app.post('/api/calendars/:provider', requireAuth, calendarRoute(async (req) => { await calendars.connectWithPassword(req.user.id, req.params.provider, req.body || {}); return calendarList(req); }));
app.patch('/api/calendars/:provider', requireAuth, calendarRoute(async (req) => { calendars.updateCalendar(req.user.id, req.params.provider, req.body || {}); return calendarList(req); }));
app.delete('/api/calendars/:provider', requireAuth, (req, res) => {
  calendars.disconnect(req.user.id, req.params.provider);
  res.json(calendarList(req));
});
// Le chiavi dei servizi le mette un amministratore.
const setCalendar = (input) => calendarRoute(async (req) => {
  await calendars.configure(req.params.service, input(req));
  console.log(`[calendari] ${req.params.service} ${req.method === 'PUT' ? 'attivato o cambiato' : 'spento'} dalle Impostazioni da ${req.user.username}`);
  return calendarList(req);
});
app.put('/api/admin/calendars/:service', requireAuth, requireAdmin, setCalendar((req) => req.body || {}));
app.delete('/api/admin/calendars/:service', requireAuth, requireAdmin, setCalendar(() => null));
app.post('/api/events/:id/rsvp', requireAuth, calendarRoute((req) => calendars.respond(req.user.id, req.params.id, req.body?.response, !!req.body?.all)));
// Outlook e Google: il collegamento parte dal browser (serve la sessione).
app.get('/auth/cal/:provider', (req, res) => {
  const u = currentUser(req);
  if (!u) return res.redirect('/login.html');
  if (!PROVIDER.test(req.params.provider)) return res.redirect('/?calendar=error');
  try {
    const { url, pending } = calendars.startOAuth(req.params.provider, calRedirect(req, req.params.provider));
    req.session.calOAuth = pending;
    req.session.save(() => res.redirect(url));
  } catch { res.redirect('/?calendar=off'); }
});
app.get('/auth/cal/:provider/callback', later(async (req, res) => {
  const u = currentUser(req);
  const pending = req.session?.calOAuth;
  if (req.session) delete req.session.calOAuth;
  if (!u || !pending || pending.provider !== req.params.provider || !req.query.code || req.query.state !== pending.state) return res.redirect('/?calendar=error');
  try {
    await calendars.finishOAuth(u.id, pending, String(req.query.code));
    res.redirect('/?calendar=ok');
  } catch (e) {
    console.error('[calendari] collegamento fallito:', e.message);
    res.redirect('/?calendar=error');
  }
}));

// ── Allegati ─────────────────────────────────────────────────
// Il file arriva com'è nel corpo della richiesta, il nome nell'intestazione
// X-Filename. Solo con il server: i file non stanno nell'app.
const MAX_ATTACH = Number(process.env.MAX_ATTACHMENT_MB || 25) * 1024 * 1024;
const canSeeTask = (user, taskId) => db.canAccessTask(user.id, taskId);
app.get('/api/tasks/:id/attachments', requireAuth, (req, res) => {
  if (!canSeeTask(req.user, req.params.id)) return res.json({ attachments: [] });
  res.json({ attachments: db.listAttachments(req.params.id) });
});
app.post('/api/tasks/:id/attachments', requireAuth, express.raw({ type: () => true, limit: MAX_ATTACH }), (req, res) => {
  if (!db.canEditTask(req.user.id, req.params.id)) return res.status(404).json({ error: 'Task non trovato sul server: sincronizza e riprova' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'File vuoto' });
  let name = 'file';
  try { name = decodeURIComponent(String(req.headers['x-filename'] || 'file')); } catch {}
  name = name.replace(/[\/\\\0\r\n]/g, '_');
  try { res.json({ attachment: db.addAttachment(req.user.id, req.params.id, { name, mime: String(req.headers['x-mime'] || ''), data: req.body }) }); } catch (e) {
    if (e.status !== 413) throw e;
    res.status(413).json({ error: e.message });
  }
});
const INLINE = /^image\/(png|jpe?g|gif|webp)$|^application\/pdf$|^text\/plain$/;
app.get('/api/attachments/:id', requireAuth, (req, res) => {
  const a = db.getAttachment(req.params.id);
  if (!a || !canSeeTask(req.user, a.task_id)) return res.status(404).json({ error: 'Allegato non trovato' });
  const inline = INLINE.test(a.mime) && req.query.download === undefined;
  res.set({
    'Content-Type': INLINE.test(a.mime) ? a.mime : 'application/octet-stream',
    'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name)}`,
    'Content-Security-Policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    'Cache-Control': 'private, max-age=3600',
  });
  // dotfiles: la cartella dei dati può stare sotto una cartella nascosta.
  res.sendFile(db.attachPath(a.id), { dotfiles: 'allow' });
});
app.delete('/api/attachments/:id', requireAuth, (req, res) => {
  const a = db.getAttachment(req.params.id);
  if (!a || !db.canEditTask(req.user.id, a.task_id)) return res.status(404).json({ error: 'Allegato non trovato' });
  db.deleteAttachment(a.id);
  res.json({ ok: true });
});
// ── Copia dei propri dati ────────────────────────────────────
// Il file lo fa e lo legge il dispositivo (public/js/backup.js): qui c'è
// quello che sta solo sul server. Le righe passano dal sync, con i suoi permessi.
const userBackup = require('./user-backup')(db);
// Un'app ferma a un formato precedente farebbe una copia senza i campi nuovi, o
// li perderebbe ripristinando: le si dice di aggiornarsi. Collegarsi invece può
// (link): lì il controllo riguarda solo gli id delle righe che ha.
const backupFormat = (from) => (req, res, next) => (Number(req[from]?.format) === userBackup.FORMAT || (from === 'body' && req.body?.link) ? next()
  : res.status(409).json({ error: 'Questa versione di Raptor è ferma a un formato precedente della copia: aggiorna l\'app (o ricarica la pagina) e riprova' }));
// seen: fin dove è arrivato il dispositivo. changed: per lui c'è dell'altro, e
// quello che ha non corrisponde a commenti e allegati (le scritture che non
// vede non contano).
app.get('/api/backup', requireAuth, backupFormat('query'), fullSyncSlot, (req, res) => {
  const news = db.changesSince(req.user.id, Number(req.query.seen) || 0, true);
  res.json({
    rev: news.rev, changed: ['projects', 'sections', 'tasks', 'events', 'alarms', 'filters', 'reminders'].some((k) => news[k].length > 0),
    user: { id: req.user.id, username: req.user.username, name: req.user.display_name || req.user.username },
    version: serverVersion, // va nel file: il browser da solo non la sa
    ...userBackup.extras(req.user.id),
  });
});
const CHECK_MAX = 100000;
app.post('/api/backup/check', requireAuth, backupFormat('body'), (req, res) => {
  const body = req.body || {};
  if (['projects', 'sections', 'tasks', 'events', 'alarms', 'filters', 'reminders', 'people', 'comments', 'attachments'].some((k) => body[k]?.length > CHECK_MAX)) {
    return res.status(413).json({ error: 'La copia ha più di 100.000 elementi di un tipo: non si può controllare in una volta' });
  }
  res.json(userBackup.check(req.user.id, body));
});
app.post('/api/backup/comments', requireAuth, (req, res) => res.json(userBackup.restoreComments(req.user.id, req.body?.comments)));
app.post('/api/backup/attachments/:id', requireAuth, express.raw({ type: () => true, limit: MAX_ATTACH }), (req, res) => {
  const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  let r;
  try { r = userBackup.restoreAttachment(req.user.id, req.params.id, String(req.query.task || ''), { name: String(req.query.name || 'file').replace(/[\/\\\0\r\n]/g, '_'), mime: String(req.query.mime || ''), at: Number(req.query.at), data }); } catch (e) {
    if (e.status !== 413) throw e;
    return res.status(413).json({ error: e.message });
  }
  if (!r) return res.status(404).json({ error: 'Task non trovato sul server, o in sola lettura' });
  if (r.error) return res.status(409).json(r);
  res.json(r);
});
// ── Chiavi API e webhook ─────────────────────────────────────
// Le chiavi le gestisce solo l'utente dalla sua sessione (non con un'altra chiave).
const noKey = (req, res, next) => (req.apiKey ? res.status(403).json({ error: 'Non con una chiave API' }) : next());
app.get('/api/keys', requireAuth, noKey, (req, res) => res.json({ keys: db.listApiKeys(req.user.id) }));
app.post('/api/keys', requireAuth, noKey, or400((req, res) => {
  const token = db.createApiKey(req.user.id, req.body || {});
  res.json({ token, keys: db.listApiKeys(req.user.id) });
}));
app.delete('/api/keys/:id', requireAuth, noKey, (req, res) => {
  if (!db.deleteApiKey(req.user.id, req.params.id)) return res.status(404).json({ error: 'Chiave non trovata' });
  res.json({ keys: db.listApiKeys(req.user.id) });
});
const webhooks = require('./webhooks');
const noHook = (res) => res.status(404).json({ error: 'Webhook non trovato' });
app.get('/api/projects/:id/webhooks', manageProject, (req, res) => res.json({ webhooks: db.listWebhooks(pid(req)), events: db.WEBHOOK_EVENTS }));
app.post('/api/projects/:id/webhooks', manageProject, or400((req, res) => {
  const h = db.createWebhook(req.user.id, pid(req), req.body || {});
  res.json({ secret: h.secret, id: h.id, webhooks: db.listWebhooks(pid(req)) });
}));
app.patch('/api/projects/:id/webhooks/:hid', manageProject, (req, res) => {
  if (!db.setWebhookActive(pid(req), req.params.hid, req.body?.active === true)) return noHook(res);
  res.json({ webhooks: db.listWebhooks(pid(req)) });
});
app.delete('/api/projects/:id/webhooks/:hid', manageProject, (req, res) => {
  if (!db.deleteWebhook(pid(req), req.params.hid)) return noHook(res);
  res.json({ webhooks: db.listWebhooks(pid(req)) });
});
app.post('/api/projects/:id/webhooks/:hid/ping', manageProject, later(async (req, res) => {
  const h = db.getWebhook(req.params.hid);
  if (!h || h.project_id !== pid(req)) return noHook(res);
  const r = await webhooks.ping(h);
  db.webhookResult(h.id, r.ok, r.status);
  res.json({ ok: r.ok, status: r.status, webhooks: db.listWebhooks(pid(req)) });
}));
app.use('/api/v1', require('./api-v1')({ db, requireAuth, notify, slot: fullSyncSlot, comment: (req, taskId, body) => {
  const c = db.addComment(req.user.id, taskId, body);
  commentNotices(taskId, c, req.user.id);
  return c;
} }));

// ── Modelli di progetto ──────────────────────────────────────
app.get('/api/templates', requireAuth, (req, res) => res.json({ templates: db.listTemplates(req.user.id) }));
app.post('/api/templates', requireAuth, or400((req, res) => {
  res.json({ template: db.saveTemplate(req.user.id, req.body?.data, req.body?.shared === true), templates: db.listTemplates(req.user.id) });
}));
app.delete('/api/templates/:id', requireAuth, (req, res) => {
  if (!db.deleteTemplate(req.user.id, req.params.id, !!req.user.is_admin)) return res.status(404).json({ error: 'Modello non trovato' });
  res.json({ templates: db.listTemplates(req.user.id) });
});
// ── Commenti e storico dei task ──────────────────────────────
app.get('/api/tasks/:id/comments', requireAuth, (req, res) => {
  if (!canSeeTask(req.user, req.params.id)) return res.json({ comments: [] });
  res.json({ comments: db.listComments(req.params.id) });
});
app.post('/api/tasks/:id/comments', requireAuth, or400((req, res) => {
  if (!db.canEditTask(req.user.id, req.params.id)) return res.status(404).json({ error: 'Task non trovato sul server, o in sola lettura' });
  const c = db.addComment(req.user.id, req.params.id, req.body?.body);
  commentNotices(req.params.id, c, req.user.id);
  res.json({ comment: c, comments: db.listComments(req.params.id) });
}));
// Chi segue il task sa del commento; chi è citato con @nome lo sa anche se
// non lo segue, con un avviso suo (preferenza mail «menzioni»).
function commentNotices(taskId, c, by) {
  const t = db.raw.prepare('SELECT title FROM tasks WHERE id = ?').get(taskId);
  const title = t?.title || 'Task';
  const tagged = new Set(db.mentioned(taskId, c.body));
  for (const u of tagged) if (u !== by) notify(u, 'mention', { title: `${c.author} ti ha citato in «${title}»`, body: c.body.slice(0, 300), tag: `comment-${taskId}`, taskId });
  for (const u of db.taskFollowers(taskId)) if (u !== by && !tagged.has(u)) notify(u, 'comment', { title: `${c.author} ha commentato «${title}»`, body: c.body.slice(0, 300), tag: `comment-${taskId}`, taskId });
}
// Un commento lo modifica chi l'ha scritto; lo cancella anche chi gestisce il progetto.
function commentRight(req) {
  const c = db.getComment(req.params.id);
  if (!c || !canSeeTask(req.user, c.task_id)) return { c: null };
  const t = db.raw.prepare('SELECT project_id, user_id FROM tasks WHERE id = ?').get(c.task_id);
  const mine = c.user_id === req.user.id && db.canEditTask(req.user.id, c.task_id);
  return { c, mine, manage: mine || (t && (t.project_id ? db.canManageProject(req.user.id, t.project_id) : t.user_id === req.user.id)) };
}
app.patch('/api/comments/:id', requireAuth, or400((req, res) => {
  const { c, mine } = commentRight(req);
  if (!c || !mine) return res.status(404).json({ error: 'Commento non trovato' });
  db.editComment(c.id, req.body?.body);
  res.json({ comments: db.listComments(c.task_id) });
}));
app.delete('/api/comments/:id', requireAuth, (req, res) => {
  const { c, manage } = commentRight(req);
  if (!c || !manage) return res.status(404).json({ error: 'Commento non trovato' });
  db.deleteComment(c.id);
  res.json({ comments: db.listComments(c.task_id) });
});
app.get('/api/tasks/:id/activity', requireAuth, (req, res) => {
  if (!canSeeTask(req.user, req.params.id)) return res.json({ activity: [] });
  res.json({ activity: db.taskActivity(req.params.id) });
});

// ── Notifiche via mail e calendario: preferenze dell'utente ──
app.get('/api/me/notify', requireAuth, (req, res) => res.json({ ...db.notifyPrefs(req.user.id), smtp: mailer.enabled() }));
app.put('/api/me/notify', requireAuth, (req, res) => {
  const before = db.calShared(req.user.id);
  const p = db.setNotifyPrefs(req.user.id, req.body || {});
  if (p.calShared !== before) calendars.resetUser(req.user.id);
  res.json({ ...p, smtp: mailer.enabled() });
});
app.post('/api/me/email', requireAuth, emailLimiter, later(async (req, res) => {
  if (!mailer.enabled()) return res.status(400).json({ error: 'Mail non configurata sul server (SMTP_HOST e SMTP_FROM nel file .env)' });
  if (!PUBLIC_URL) return res.status(400).json({ error: NO_PUBLIC_URL });
  let token;
  try { token = db.requestEmail(req.user.id, req.body?.email); } catch (e) { return res.status(400).json({ error: userError(e) }); }
  try {
    await mailer.sendVerify(db.notifyPrefs(req.user.id).pending, { url: `${PUBLIC_URL}/email/conferma/${token}`, org: ORG_NAME });
  } catch (e) { return res.status(502).json({ error: 'Mail non partita: ' + e.message }); }
  res.json({ ...db.notifyPrefs(req.user.id), smtp: true });
}));
app.delete('/api/me/email', requireAuth, (req, res) => { db.clearEmail(req.user.id); res.json({ ...db.notifyPrefs(req.user.id), smtp: mailer.enabled() }); });
// Aprire il link non basta: i filtri antispam aprono da soli quelli delle mail, e
// confermerebbero al posto della persona. Vale il pulsante. Chi conferma può non avere
// un account qui, quindi la pagina dice da sola com'è andata.
const confirmPage = (res, title, body) => res.set('Cache-Control', 'no-store').type('html').send(`<!doctype html>
<html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · Raptor</title>
<link rel="icon" href="/icons/icon.svg" type="image/svg+xml"><link rel="stylesheet" href="/css/tokens.css"><link rel="stylesheet" href="/css/app.css"></head>
<body><div class="loginWrap"><form class="loginBox" method="post"><h1>${title}</h1>${body}</form></div></body></html>`);
app.get('/email/conferma/:token', (req, res) => confirmPage(res, 'Conferma l\'indirizzo',
  '<p>Se non l\'hai chiesto tu, chiudi questa pagina.</p><button class="btn primary" type="submit">Conferma</button>'));
app.post('/email/conferma/:token', loginLimiter, (req, res) => {
  const ok = db.confirmEmail(req.params.token) || mail.confirmSender(req.params.token);
  confirmPage(res.status(ok ? 200 : 410), ok ? 'Indirizzo confermato' : 'Link non valido',
    `<p>${ok ? 'Puoi chiudere questa pagina.' : 'È scaduto o è già stato usato. Chiedine un altro dalle Impostazioni di Raptor.'}</p><a class="btn" href="/">Apri Raptor</a>`);
});

// ── Link di condivisione (senza account) ─────────────────────
app.get('/api/projects/:id/links', manageProject, (req, res) => {
  res.json({ links: db.listLinks(pid(req)) });
});
app.post('/api/projects/:id/links', requireAuth, or400((req, res) => {
  const token = db.createLink(req.user.id, pid(req), req.body || {});
  res.json({ url: `${baseUrl(req)}/condiviso.html#${token}`, links: db.listLinks(pid(req)) });
}));
app.delete('/api/projects/:id/links/:lid', manageProject, (req, res) => {
  db.deleteLink(pid(req), req.params.lid);
  res.json({ links: db.listLinks(pid(req)) });
});
// Chi apre il link: il codice nell'indirizzo, la password (se c'è) nell'intestazione.
const linkLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 300 });
const linkFailLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, skipSuccessfulRequests: true,
  message: { error: 'Troppi tentativi, riprova tra 15 minuti' } });
function withLink(write) {
  return (req, res, next) => {
    const l = db.linkByToken(String(req.headers['x-link'] || ''));
    if (!l) return res.status(404).json({ error: 'Link non valido o scaduto' });
    if (!db.linkPasswordOk(l, req.headers['x-link-password'])) return res.status(401).json({ error: 'Password richiesta', password: true });
    if (write && l.role !== 'write') return res.status(403).json({ error: 'Link in sola lettura' });
    req.link = l;
    next();
  };
}
// Il task dev'essere vivo e nel progetto del link.
const linkTask = (req, res, next) => (db.raw.prepare('SELECT id FROM tasks WHERE id = ? AND project_id = ? AND deleted = 0').get(String(req.params.tid), req.link.project_id)
  ? next() : res.status(404).json({ error: 'Task non trovato' }));
const linkComments = (req) => db.listComments(req.params.tid).map(({ user_id, ...c }) => c);
app.use('/api/link', linkLimiter, linkFailLimiter, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
app.get('/api/link', withLink(false), (req, res) => res.json(db.linkView(req.link)));
app.post('/api/link/tasks', withLink(true), or400((req, res) => {
  db.linkWrite(req.link, { title: req.body?.title });
  res.json(db.linkView(req.link));
}));
app.patch('/api/link/tasks/:tid', withLink(true), linkTask, or400((req, res) => {
  db.linkWrite(req.link, { id: req.params.tid, status: req.body?.status, title: req.body?.title });
  res.json(db.linkView(req.link));
}));
app.get('/api/link/tasks/:tid/comments', withLink(false), linkTask, (req, res) => res.json({ comments: linkComments(req) }));
app.post('/api/link/tasks/:tid/comments', withLink(true), linkTask, or400((req, res) => {
  const c = db.addComment(null, req.params.tid, req.body?.body, `${req.link.name} (link)`);
  commentNotices(req.params.tid, c, null);
  res.json({ comments: linkComments(req) });
}));

// ── Import da Todoist (API) ──────────────────────────────────
// Il server legge progetti e task con il token personale (Todoist ›
// Impostazioni › Integrazioni › Sviluppatore) e li passa alla pagina, che li
// converte e salva come fa per il file CSV. Il token non viene salvato.
async function todoistAll(token, what) {
  const out = [];
  let cursor = null;
  for (let i = 0; i < 50; i++) {
    const u = new URL(`https://api.todoist.com/api/v1/${what}`);
    u.searchParams.set('limit', '200');
    if (cursor) u.searchParams.set('cursor', cursor);
    const r = await fetch(u, { headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(15000) });
    if (r.status === 401 || r.status === 403) throw Object.assign(new Error('Token Todoist non valido'), { status: 400 });
    if (!r.ok) throw new Error(`Todoist ha risposto ${r.status}`);
    const j = await r.json();
    out.push(...(j.results || []));
    cursor = j.next_cursor;
    if (!cursor) break;
  }
  return out;
}
app.post('/api/import/todoist', requireAuth, later(async (req, res) => {
  const token = String(req.body?.token || '').trim();
  if (!/^[\w-]{20,100}$/.test(token)) return res.status(400).json({ error: 'Incolla il token API di Todoist' });
  try {
    const [projects, tasks, live, archived] = await Promise.all([todoistAll(token, 'projects'), todoistAll(token, 'tasks'), todoistAll(token, 'sections'),
      // Le sezioni archiviate hanno un endpoint a parte: se manca o fallisce si importano solo le attive.
      todoistAll(token, 'sections/archived').catch((e) => { if (e.status === 400) throw e; return []; })]);
    const sections = [...new Map([...archived.map((x) => ({ ...x, is_archived: true })), ...live].map((x) => [x.id, x])).values()];
    res.json({ projects, tasks, sections });
  } catch (e) { res.status(e.status || 502).json({ error: e.message === 'fetch failed' || e.name === 'TimeoutError' ? 'Todoist non raggiungibile dal server' : e.message }); }
}));

// Azioni dalle notifiche (service worker): fatto e posticipa. Le riceve anche
// chi non ha creato il task (assegnati, menzioni): basta poterlo modificare.
function editableTask(req, res) {
  const t = db.visibleTask(req.user.id, req.params.id);
  if (!t) res.status(404).json({ error: 'Task non trovato' });
  else if (!db.canEditTask(req.user.id, t.id)) res.status(403).json({ error: 'Puoi solo leggere questo task' });
  else return t;
}
function completeTask(userId, t, now = Date.now(), day) {
  return db.inTx(() => {
    const patch = nextAfterDone(t, now, day);
    const done = db.patchTask(userId, t.id, patch, 'notifica');
    for (const c of childrenAfterDone(t, db.descendantsOf(userId, t.id), now, patch.status !== 'done')) db.patchTask(userId, c.id, c, 'notifica');
    // Un ricorrente già fatto riparte da fare: si riaprono gli antenati chiusi (A2 §2).
    if (t.status === 'done' && done.status !== 'done') for (const a of reopenAncestors(t, (x) => db.visibleTask(userId, x))) db.patchTask(userId, a.id, a, 'notifica');
    return done;
  });
}
app.post('/api/tasks/:id/done', requireAuth, (req, res) => {
  const t = editableTask(req, res);
  if (t) res.json({ task: completeTask(req.user.id, t) });
});

// Widget dell'app Android ad app chiusa (ADR 0022): gli elenchi già pronti, e una spunta che
// vale una volta sola anche se il telefono la rimanda. day e time sono quelli del telefono.
const widgetFilter = require('./public/js/filtri.js');
// Un giorno che esiste e, al più tardi, due giorni dopo quello del server (i fusi): con un anno
// lontano le ricorrenze scorrerebbero fin lì, fermando il server.
const widgetDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && ymd(new Date(d + 'T12:00')) === d && d <= addDays(ymd(new Date()), 2);
app.get('/api/widget', requireAuth, fullSyncSlot, (req, res) => {
  const { day, time } = req.query;
  const now = widgetDay(day) && day >= addDays(ymd(new Date()), -2) && /^\d{2}:\d{2}$/.test(time) ? new Date(day + 'T' + time) : null;
  if (!now || !Number.isFinite(+now)) return res.status(400).json({ error: 'Giorno del widget non valido' });
  const all = db.changesSince(req.user.id, 0, true);
  const manual = new Set(all.view_sort.filter((v) => v.mode === 'manual').map((v) => v.view_key));
  res.json(widgetData({ ...all, manual: (key) => manual.has(key), clean: true }, widgetFilter.compile, now));
});
app.post('/api/widget', requireAuth, (req, res) => {
  const a = req.body;
  if (!a || !isId(a.task) || typeof a.occurrence !== 'string' || a.occurrence.length > 200 ||
      !Number.isSafeInteger(a.at) || !widgetDay(a.day)) return res.status(400).json({ error: 'Completamento non valido' });
  const user = req.user.id;
  const t = db.visibleTask(user, a.task);
  if (db.canEditTask(user, a.task) && widgetMatches(t, a)) completeTask(user, t, a.at, a.day);
  // Anche una volta già chiusa, spostata o non più scrivibile si può togliere dalla coda.
  res.json({ version: 1 });
});
// Posticipare tocca solo il proprio promemoria: basta vedere il task.
app.post('/api/tasks/:id/snooze', requireAuth, (req, res) => {
  if (!db.visibleTask(req.user.id, req.params.id)) return res.status(404).json({ error: 'Task non trovato' });
  const min = Math.max(1, Math.min(24 * 60, Number(req.body?.minutes) || 10));
  const ids = Array.isArray(req.body?.reminders) ? req.body.reminders : null;
  const denied = db.snoozeReminders(req.user.id, req.params.id, ids, Date.now() + min * 60000);
  if (denied) return res.status(409).json({ error: denied.limit ? `Al massimo ${denied.limit} promemoria a persona` : 'Promemoria non salvato' });
  res.json({ task: db.visibleTask(req.user.id, req.params.id) });
});

// Stessa regola del client (public/js/model.js): un task ricorrente fatto
// passa alla prossima scadenza invece di chiudersi.
const { nextAfterDone, childrenAfterDone, reopenAncestors, widgetData, widgetMatches, isId, ymd, addDays } = require('./public/js/model.js');

// ── Notifiche push ───────────────────────────────────────────
app.get('/api/push/key', requireAuth, (req, res) => res.json({ key: push.publicKey() }));
app.post('/api/push/subscribe', requireAuth, (req, res) => {
  const s = req.body?.subscription;
  if (!s?.endpoint || !push.knownEndpoint(s.endpoint) || !s.keys?.p256dh || !s.keys?.auth) return res.status(400).json({ error: 'Iscrizione non valida' });
  db.savePushSub(req.user.id, s, req.body.label || req.headers['user-agent']);
  res.json({ ok: true });
});
app.post('/api/push/unsubscribe', requireAuth, (req, res) => {
  if (req.body?.endpoint) db.deletePushSub(req.body.endpoint, req.user.id);
  res.json({ ok: true });
});
app.post('/api/push/test', requireAuth, later(async (req, res) => {
  const n = await push.sendToUser(req.user.id, { title: 'Raptor', body: 'Le notifiche funzionano.', tag: 'test', alarm: !!req.body?.alarm });
  res.json({ sent: n });
}));

// ── Amministrazione utenti ───────────────────────────────────
app.get('/api/admin/users', requireAuth, requireAdmin, (req, res) => res.json({ users: db.listUsers() }));
app.post('/api/admin/users', requireAuth, requireAdmin, or400((req, res) => {
  const u = db.createUser({ username: req.body.username, password: req.body.password, displayName: req.body.displayName, firstName: req.body.firstName, lastName: req.body.lastName, email: req.body.email, isAdmin: !!req.body.isAdmin });
  res.json({ user: publicUser(u) });
}));
// Correggere i dati di un utente: username (solo locali), nome visualizzato,
// nome, cognome, email (già confermata).
app.put('/api/admin/users/:id', requireAuth, requireAdmin, (req, res) => {
  const b = req.body || {};
  const patch = Object.fromEntries(['username', 'displayName', 'firstName', 'lastName', 'email'].filter((k) => k in b).map((k) => [k, b[k]]));
  try { res.json({ user: publicUser(db.updateUser(Number(req.params.id), patch, { admin: true })) }); } catch (e) {
    res.status(e.message === 'Utente non trovato' ? 404 : 400).json({ error: userError(e) });
  }
});
app.post('/api/admin/users/:id/active', requireAuth, requireAdmin, (req, res) => {
  const id = Number(req.params.id);
  if (id === req.user.id) return res.status(400).json({ error: 'Non puoi disattivare te stesso' });
  db.setUserActive(id, !!req.body.active);
  // Riattivato, rientra con la password: niente accessi di prima.
  if (!req.body.active) { db.revokeAccess(id); sessions.destroyUser(id); }
  res.json({ ok: true });
});
app.post('/api/admin/users/:id/password', requireAuth, requireAdmin, (req, res) => {
  const u = db.getUser(Number(req.params.id));
  if (!u || u.source !== 'local') return res.status(400).json({ error: 'Solo per account locali' });
  changePassword(req, res, u, req.body.password);
});

// Eliminare un utente: i progetti che vedeva anche qualcun altro passano a lui.
app.delete('/api/admin/users/:id', requireAuth, requireAdmin, (req, res) => {
  const u = db.getUser(Number(req.params.id));
  if (!u) return res.status(404).json({ error: 'Utente non trovato' });
  if (u.id === req.user.id) return res.status(400).json({ error: 'Non puoi eliminare te stesso' });
  if (u.is_admin && db.listUsers().filter((x) => x.is_admin && x.is_active).length <= 1) return res.status(400).json({ error: "È l'unico amministratore" });
  db.deleteUser(u.id);
  sessions.destroyUser(u.id);
  res.json({ ok: true });
});
// Inviti: un link valido 7 giorni. Con SMTP configurato parte anche la mail.
const NO_PUBLIC_URL = 'Mail non inviata: serve PUBLIC_URL nel file .env, per il link';
const inviteUrl = (req, token) => `${baseUrl(req)}/login.html?invito=${token}`;
app.get('/api/admin/invites', requireAuth, requireAdmin, (req, res) => res.json({ invites: db.listInvites(), smtp: mailer.enabled() }));
app.post('/api/admin/invites', requireAuth, requireAdmin, later(async (req, res) => {
  let token;
  try { token = db.createInvite(req.user.id, { email: req.body?.email, isAdmin: !!req.body?.isAdmin }); } catch (e) { return res.status(400).json({ error: userError(e) }); }
  const url = inviteUrl(req, token);
  let sent = false, error = null;
  const email = String(req.body?.email || '').trim();
  if (email && mailer.enabled() && !PUBLIC_URL) error = NO_PUBLIC_URL;
  else if (email && mailer.enabled()) {
    try { await mailer.sendInvite(email, { url, by: req.user.display_name || req.user.username, org: ORG_NAME }); sent = true; } catch (e) { error = e.message; }
  }
  res.json({ url, sent, error, invites: db.listInvites() });
}));
app.delete('/api/admin/invites/:id', requireAuth, requireAdmin, (req, res) => { db.revokeInvite(req.params.id); res.json({ invites: db.listInvites() }); });
app.get('/api/invite/:token', (req, res) => {
  const inv = db.inviteByToken(req.params.token);
  if (!inv) return res.status(404).json({ error: 'Invito scaduto o già usato' });
  res.json({ email: inv.email, orgName: ORG_NAME });
});
app.post('/api/invite/:token', or400((req, res) => {
  const u = db.acceptInvite(req.params.token, { username: req.body?.username, password: req.body?.password, displayName: req.body?.displayName });
  enter(req, res, u);
}));

// ── Statistiche e log (amministratori) ───────────────────────
// Riepilogo del periodo, ultime righe del log del server, e tutto in un .zip
// di CSV da aprire in Excel per l'analisi dopo il periodo di prova.
app.get('/api/admin/usage', requireAuth, requireAdmin, (req, res) => res.json(usage.summary(req.query)));
app.get('/api/admin/log', requireAuth, requireAdmin, (req, res) => {
  const level = ['info', 'warn', 'error'].includes(req.query.level) ? req.query.level : null;
  res.json({ entries: usage.recentLog({ level, limit: req.query.limit }) });
});
app.get('/api/admin/usage/export', requireAuth, requireAdmin, later(async (req, res) => {
  const z = await usage.exportZip(req.query);
  res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${z.name}"`, 'Cache-Control': 'no-store' }).send(z.data);
}));

app.use('/api/', (req, res) => res.status(404).json({ error: 'Non trovato' }));

// Il link del calendario non usa la sessione: il codice nell'indirizzo basta.
const calLimiter = rateLimit({ windowMs: 60 * 1000, max: 30 });
app.get('/cal/:token.ics', calLimiter, (req, res) => {
  const u = db.userByCalendarToken(req.params.token);
  if (!u) return res.status(404).type('text/plain').send('Calendario non trovato');
  const { tasks, projects, events } = db.calendarRows(u.id);
  res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Cache-Control': 'no-cache' })
    .send(ics.build(tasks, projects, { name: 'Raptor · ' + (u.display_name || u.username), events }));
});

// ── Pagine ───────────────────────────────────────────────────
// index.html senza sessione → login. Il resto è statico.
app.get(['/', '/index.html'], (req, res, next) => {
  if (!currentUser(req)) return res.redirect('/login.html');
  next();
});
app.use(express.static(PUBLIC_DIR, {
  setHeaders(res, p, stat) {
    if (p.endsWith('sw.js') || p.endsWith('.html')) res.set('Cache-Control', 'no-cache');
    if (p.endsWith('.html')) res.set('Content-Security-Policy', cspFor(p, stat));
  },
}));

// Errori non previsti (JSON malformato, DB): una risposta JSON, senza stack.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || err.statusCode || 500;
  // Sessione scaduta con tanto da mandare: si dice di rientrare, non che i dati sono troppi.
  if (status === 413 && req.path.startsWith('/api/') && !req.session?.userId && !GUEST.test(req.path)) return res.status(401).json({ error: 'Accesso richiesto' });
  if (status >= 500) console.error('[raptor]', req.method, req.path, err);
  res.status(status).json({ error: status === 400 ? 'Richiesta non valida' : status === 413 ? 'Dati troppo grandi' : 'Errore del server' });
});

// ── Avvio ────────────────────────────────────────────────────
function start() {
  usage.start();
  // Sessioni rimaste da utenti eliminati con una versione precedente.
  try { sessions.destroyMissing(db.listUsers().map((u) => u.id)); } catch (e) { console.error('[raptor] sessioni:', e.message); }
  try { db.purgeTrash(); } catch (e) { console.error('[raptor] cestino:', e.message); }
  try { const n = db.repairOrphans(); if (n) console.log(`[raptor] ${n} progetti eliminati: sottoprogetti e task rimasti dentro sistemati`); } catch (e) { console.error('[raptor] riparazione progetti:', e.message); }
  try { db.repairMissing(); } catch (e) { console.error('[raptor] riparazione righe senza progetto:', e.message); }
  try { const n = db.repairLeft(); if (n) console.log(`[raptor] persone uscite da un progetto: ${n}; quello che vi avevano creato è passato al proprietario`); } catch (e) { console.error('[raptor] riparazione condivisioni:', e.message); }
  try { const n = db.repairAssigned(); if (n) console.log(`[raptor] ${n} task e sezioni avevano fra gli assegnati persone uscite dal progetto: tolte`); } catch (e) { console.error('[raptor] riparazione assegnati:', e.message); }
  push.init();
  push.startScheduler();
  mailer.senderError().then((e) => { if (e) console.error('[mail]', e); });
  require('./digest').start(db, mailer, PUBLIC_URL);
  if (mailer.enabled() && !PUBLIC_URL) console.warn('[raptor] SMTP attivo senza PUBLIC_URL: le mail partono senza link, e inviti e conferme dell\'indirizzo non si spediscono');
  webhooks.start(db, PUBLIC_URL);
  mail.start();
  calendars.start();
  setInterval(() => {
    try { db.purgeTrash(); db.purgeAttachments(); db.purgeTombstones(); } catch (e) { console.error('[raptor] pulizia periodica fallita:', e.message); }
  }, 6 * 3600000).unref();
  // Arresto del container: Node come processo 1 ignora SIGTERM se nessuno lo
  // ascolta, e Docker aspetta 10 s prima di ucciderlo. Si chiude il database
  // (i gestori girano tra una richiesta e l'altra, mai a metà di una scrittura).
  for (const sig of ['SIGTERM', 'SIGINT']) {
    // Dopo il giro in corso: il webhook di una scrittura appena fatta entra in fila lì.
    process.on(sig, () => setImmediate(() => {
      console.log(`[raptor] ${sig}: chiusura`);
      try {
        const n = webhooks.save(db);
        if (n) console.log(`[webhook] ${n} chiamate non finite: ripartono al prossimo avvio`);
      } catch (e) { console.error('[webhook] chiamate in attesa non salvate:', e.message); }
      usage.flush();
      try { db.raw.close(); } catch { /* già chiuso */ }
      process.exit(0);
    }));
  }
  http.createServer(app).listen(PORT, () => console.log(`[raptor] HTTP su :${PORT}`));
  if (HAS_CERTS) {
    https.createServer({ cert: fs.readFileSync(CERT_PATH), key: fs.readFileSync(KEY_PATH) }, app)
      .listen(HTTPS_PORT, () => console.log(`[raptor] HTTPS su :${HTTPS_PORT}`));
  }
}

if (require.main === module) start();
module.exports = { app, start, fullSyncWaiting };
