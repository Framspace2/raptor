// Statistiche d'uso e log del server, per analizzare il periodo di prova
// (Impostazioni › Statistiche e log, solo amministratori). Si raccolgono:
// - le richieste all'API per giorno, utente, client (browser, app Android,
//   chiave API, link) e percorso: quante, errori, tempi. Si sommano in
//   memoria e si scrivono nel DB una volta al minuto;
// - i tempi di risposta a fasce, per mediana e 95° percentile;
// - ogni 5 minuti lo stato del server: memoria, CPU, ritardo del ciclo degli
//   eventi, richieste al minuto, utenti attivi, dimensione del DB;
// - le righe di log del server (avvio, avvisi, errori).
// Niente indirizzi IP e niente contenuto delle richieste.
const fs = require('fs');
const util = require('util');
const { monitorEventLoopDelay } = require('perf_hooks');
const db = require('./db');
const zip = require('./zip');

const raw = db.raw;
const DB_PATH = raw.name;
raw.exec(`
CREATE TABLE IF NOT EXISTS usage_daily (
  day     TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  client  TEXT NOT NULL,
  route   TEXT NOT NULL,
  n       INTEGER NOT NULL DEFAULT 0,
  e4      INTEGER NOT NULL DEFAULT 0,
  e5      INTEGER NOT NULL DEFAULT 0,
  ms      REAL NOT NULL DEFAULT 0,
  ms_max  REAL NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, client, route)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS usage_latency (
  day    TEXT NOT NULL,
  route  TEXT NOT NULL,
  bucket INTEGER NOT NULL,
  n      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, route, bucket)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS usage_samples (
  at        INTEGER PRIMARY KEY,
  rss_mb    REAL, heap_mb REAL, cpu_pct REAL,
  loop_p99  REAL, loop_max REAL,
  req_min   REAL, users    INTEGER,
  db_mb     REAL, wal_mb   REAL
);
CREATE TABLE IF NOT EXISTS server_log (
  id      INTEGER PRIMARY KEY,
  at      INTEGER NOT NULL,
  level   TEXT NOT NULL,
  message TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS server_log_at ON server_log(at);`);

// Fasce dei tempi (ms, limite superiore): il percentile si legge come «entro».
const BUCKETS = [2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, Infinity];
const KEEP_DAYS = 400;
const LOG_DAYS = 180;
const LOG_MAX = 100000;

const pad = (n) => String(n).padStart(2, '0');
// Giorno locale (TZ del container, Europe/Rome).
const dayOf = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const isDay = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const dayStart = (d) => { const [y, m, g] = d.split('-').map(Number); return new Date(y, m - 1, g).getTime(); };
const nextDay = (d) => { const [y, m, g] = d.split('-').map(Number); return dayOf(new Date(y, m - 1, g + 1).getTime()); };

// ── Raccolta ─────────────────────────────────────────────────
let agg = new Map(), lat = new Map(), reqs = 0, usersNow = new Set();
const clientOf = (req) => (req.apiKey ? 'api' : req.device ? 'android' : req.headers['x-link'] ? 'link' : 'browser');
function routeOf(req) {
  const p = req.route?.path;
  if (typeof p === 'string') return `${req.method} ${req.baseUrl || ''}${p}`;
  return `${req.method} altro`;
}
function record(req, res, ms) {
  reqs++;
  const day = dayOf();
  const uid = req.user?.id || req.session?.userId || 0;
  if (uid) usersNow.add(uid);
  const route = routeOf(req);
  const k = `${day}\t${uid}\t${clientOf(req)}\t${route}`;
  let a = agg.get(k);
  if (!a) agg.set(k, (a = { n: 0, e4: 0, e5: 0, ms: 0, max: 0 }));
  a.n++;
  if (res.statusCode >= 500) a.e5++;
  else if (res.statusCode >= 400) a.e4++;
  a.ms += ms;
  if (ms > a.max) a.max = ms;
  const lk = `${day}\t${route}\t${BUCKETS.findIndex((x) => ms <= x)}`;
  lat.set(lk, (lat.get(lk) || 0) + 1);
  if (agg.size > 20000) flush();
}
// Solo l'API, l'accesso SSO e i calendari: le pagine e i file statici no.
function middleware(req, res, next) {
  if (!/^\/(api|auth|cal)\//.test(req.path)) return next();
  const t0 = process.hrtime.bigint();
  res.on('finish', () => { try { record(req, res, Number(process.hrtime.bigint() - t0) / 1e6); } catch { /* le statistiche non fermano mai una richiesta */ } });
  next();
}

const upDaily = raw.prepare(`INSERT INTO usage_daily (day, user_id, client, route, n, e4, e5, ms, ms_max) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(day, user_id, client, route) DO UPDATE SET n = n + excluded.n, e4 = e4 + excluded.e4, e5 = e5 + excluded.e5,
  ms = ms + excluded.ms, ms_max = max(ms_max, excluded.ms_max)`);
const upLat = raw.prepare(`INSERT INTO usage_latency (day, route, bucket, n) VALUES (?, ?, ?, ?)
  ON CONFLICT(day, route, bucket) DO UPDATE SET n = n + excluded.n`);
const flushTx = raw.transaction((a, l) => {
  for (const [k, v] of a) { const [day, uid, client, route] = k.split('\t'); upDaily.run(day, Number(uid), client, route, v.n, v.e4, v.e5, v.ms, v.max); }
  for (const [k, n] of l) { const [day, route, b] = k.split('\t'); upLat.run(day, route, Number(b), n); }
});
function flush() {
  if (!agg.size && !lat.size) return;
  const a = agg, l = lat;
  agg = new Map(); lat = new Map();
  try { flushTx(a, l); } catch (e) { origConsole.error('[statistiche] scrittura non riuscita:', e.message); }
}

// Stato del server ogni 5 minuti.
const loop = monitorEventLoopDelay({ resolution: 20 });
let last = { at: Date.now(), cpu: process.cpuUsage(), reqs: 0 };
const insSample = raw.prepare('INSERT OR REPLACE INTO usage_samples (at, rss_mb, heap_mb, cpu_pct, loop_p99, loop_max, req_min, users, db_mb, wal_mb) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
const mb = (f) => { try { return +(fs.statSync(f).size / 1048576).toFixed(3); } catch { return 0; } };
function sample(now = Date.now()) {
  const cpu = process.cpuUsage(last.cpu);
  const dt = Math.max(1, now - last.at);
  const m = process.memoryUsage();
  const r = (x) => +x.toFixed(2);
  insSample.run(now, r(m.rss / 1048576), r(m.heapUsed / 1048576), r(((cpu.user + cpu.system) / 1000 / dt) * 100),
    r(loop.percentile(99) / 1e6), r(loop.max / 1e6), r((reqs - last.reqs) / (dt / 60000)), usersNow.size, mb(DB_PATH), mb(DB_PATH + '-wal'));
  loop.reset();
  usersNow = new Set();
  last = { at: now, cpu: process.cpuUsage(), reqs };
}
function prune(now = Date.now()) {
  const old = dayOf(now - KEEP_DAYS * 86400000);
  raw.prepare('DELETE FROM usage_daily WHERE day < ?').run(old);
  raw.prepare('DELETE FROM usage_latency WHERE day < ?').run(old);
  raw.prepare('DELETE FROM usage_samples WHERE at < ?').run(now - KEEP_DAYS * 86400000);
  raw.prepare('DELETE FROM server_log WHERE at < ?').run(now - LOG_DAYS * 86400000);
  raw.prepare('DELETE FROM server_log WHERE id <= (SELECT id FROM server_log ORDER BY id DESC LIMIT 1 OFFSET ?)').run(LOG_MAX);
}

// Log del server: quello che va su console (docker logs) resta anche nel DB.
const origConsole = { log: console.log, warn: console.warn, error: console.error };
const insLog = raw.prepare('INSERT INTO server_log (at, level, message) VALUES (?, ?, ?)');
let writing = false;
function logLine(level, args) {
  if (writing) return;
  writing = true;
  try { insLog.run(Date.now(), level, util.format(...args).slice(0, 4000)); } catch { /* DB chiuso o pieno: resta su console */ } finally { writing = false; }
}
function captureConsole() {
  for (const [k, level] of [['log', 'info'], ['warn', 'warn'], ['error', 'error']]) {
    console[k] = (...args) => { origConsole[k](...args); logLine(level, args); };
  }
}

let timers = [];
function start({ flushMs = 60000, sampleMs = 5 * 60000 } = {}) {
  captureConsole();
  loop.enable();
  last = { at: Date.now(), cpu: process.cpuUsage(), reqs };
  timers = [
    setInterval(flush, flushMs),
    setInterval(() => { try { sample(); } catch (e) { origConsole.error('[statistiche]', e.message); } }, sampleMs),
    setInterval(() => { try { prune(); } catch (e) { origConsole.error('[statistiche]', e.message); } }, 24 * 3600000),
  ];
  for (const t of timers) t.unref();
  try { prune(); } catch { /* al prossimo giro */ }
  // Un errore non gestito ferma il processo (Docker lo riavvia): prima resta nel log.
  process.on('uncaughtException', (e) => { console.error('[raptor] errore non gestito:', e); flush(); process.exit(1); });
  process.on('unhandledRejection', (e) => { console.error('[raptor] promessa rifiutata non gestita:', e); flush(); process.exit(1); });
}

// ── Lettura ──────────────────────────────────────────────────
// Percentile dalle fasce: il limite superiore della fascia che lo contiene.
function pctFrom(counts, p) {
  const tot = counts.reduce((a, b) => a + b, 0);
  if (!tot) return null;
  let acc = 0;
  for (let i = 0; i < counts.length; i++) { acc += counts[i]; if (acc >= tot * p) return Number.isFinite(BUCKETS[i]) ? BUCKETS[i] : 10000; }
  return null;
}
function latencyBy(from, to, keyFn) {
  const out = new Map();
  for (const r of raw.prepare('SELECT day, route, bucket, n FROM usage_latency WHERE day >= ? AND day <= ?').all(from, to)) {
    const k = keyFn(r);
    if (k == null) continue;
    if (!out.has(k)) out.set(k, new Array(BUCKETS.length).fill(0));
    out.get(k)[r.bucket] += r.n;
  }
  return out;
}
const SYNC = 'POST /api/sync';

function period(q = {}) {
  const today = dayOf();
  const first = raw.prepare('SELECT MIN(day) d FROM usage_daily').get().d;
  let from = isDay(q.from) ? q.from : first && first > dayOf(Date.now() - 30 * 86400000) ? first : dayOf(Date.now() - 29 * 86400000);
  let to = isDay(q.to) ? q.to : today;
  if (from > to) [from, to] = [to, from];
  return { from, to, fromTs: dayStart(from), toTs: dayStart(nextDay(to)) };
}

function summary(q = {}) {
  flush();
  const P = period(q);
  const { from, to, fromTs, toTs } = P;
  const users = db.listUsers();
  const name = (id) => { const u = users.find((x) => x.id === id); return u ? u.display_name || u.username : id ? `utente ${id} (eliminato)` : 'senza accesso'; };

  // Per giorno: utenti attivi, richieste, errori, sync, e cosa è stato fatto.
  const days = new Map();
  for (let d = from; d <= to; d = nextDay(d)) days.set(d, { day: d, active: 0, requests: 0, e5: 0, e4: 0, syncs: 0, created: 0, done: 0, comments: 0, sync_p50: null, sync_p95: null, p95: null });
  for (const r of raw.prepare(`SELECT day, COUNT(DISTINCT CASE WHEN user_id > 0 THEN user_id END) active, SUM(n) n, SUM(e4) e4, SUM(e5) e5,
      SUM(CASE WHEN route = ? THEN n ELSE 0 END) syncs FROM usage_daily WHERE day >= ? AND day <= ? GROUP BY day`).all(SYNC, from, to)) {
    Object.assign(days.get(r.day) || {}, { active: r.active, requests: r.n, e4: r.e4, e5: r.e5, syncs: r.syncs });
  }
  for (const r of raw.prepare(`SELECT date(at / 1000, 'unixepoch', 'localtime') day, SUM(kind = 'tasks' AND action = 'created') created, SUM(kind = 'tasks' AND action = 'done') done
      FROM activity_log WHERE at >= ? AND at < ? GROUP BY day`).all(fromTs, toTs)) {
    const d = days.get(r.day);
    if (d) Object.assign(d, { created: r.created, done: r.done });
  }
  for (const r of raw.prepare(`SELECT date(created_at / 1000, 'unixepoch', 'localtime') day, COUNT(*) n FROM comments WHERE created_at >= ? AND created_at < ? GROUP BY day`).all(fromTs, toTs)) {
    const d = days.get(r.day);
    if (d) d.comments = r.n;
  }
  for (const [d, c] of latencyBy(from, to, (r) => r.day)) if (days.has(d)) days.get(d).p95 = pctFrom(c, 0.95);
  for (const [d, c] of latencyBy(from, to, (r) => (r.route === SYNC ? r.day : null))) if (days.has(d)) Object.assign(days.get(d), { sync_p50: pctFrom(c, 0.5), sync_p95: pctFrom(c, 0.95) });

  // Per utente.
  const per = new Map(users.map((u) => [u.id, { id: u.id, username: u.username, name: u.display_name || u.username, admin: !!u.is_admin, active: !!u.is_active, source: u.source,
    created_at: u.created_at, last_login: u.last_login, days: 0, last_day: null, requests: 0, browser: 0, android: 0, api: 0, created: 0, done: 0, changes: 0, comments: 0, devices: 0, tasks_open: 0 }]));
  const pu = (id) => per.get(id) || per.set(id, { id, username: '', name: name(id), days: 0, last_day: null, requests: 0, browser: 0, android: 0, api: 0, created: 0, done: 0, changes: 0, comments: 0, devices: 0, tasks_open: 0 }).get(id);
  for (const r of raw.prepare(`SELECT user_id, COUNT(DISTINCT day) days, MAX(day) last_day, SUM(n) n, SUM(CASE WHEN client = 'browser' THEN n ELSE 0 END) browser,
      SUM(CASE WHEN client = 'android' THEN n ELSE 0 END) android, SUM(CASE WHEN client = 'api' THEN n ELSE 0 END) api
      FROM usage_daily WHERE user_id > 0 AND day >= ? AND day <= ? GROUP BY user_id`).all(from, to)) {
    Object.assign(pu(r.user_id), { days: r.days, last_day: r.last_day, requests: r.n, browser: r.browser, android: r.android, api: r.api });
  }
  for (const r of raw.prepare(`SELECT user_id, SUM(kind = 'tasks' AND action = 'created') created, SUM(kind = 'tasks' AND action = 'done') done, COUNT(*) changes
      FROM activity_log WHERE at >= ? AND at < ? GROUP BY user_id`).all(fromTs, toTs)) Object.assign(pu(r.user_id), { created: r.created, done: r.done, changes: r.changes });
  for (const r of raw.prepare('SELECT user_id, COUNT(*) n FROM comments WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL GROUP BY user_id').all(fromTs, toTs)) pu(r.user_id).comments = r.n;
  for (const r of raw.prepare('SELECT user_id, COUNT(*) n FROM devices GROUP BY user_id').all()) if (per.has(r.user_id)) per.get(r.user_id).devices = r.n;
  for (const r of raw.prepare("SELECT user_id, COUNT(*) n FROM tasks WHERE deleted = 0 AND status != 'done' GROUP BY user_id").all()) if (per.has(r.user_id)) per.get(r.user_id).tasks_open = r.n;

  // Per percorso.
  const lr = latencyBy(from, to, (r) => r.route);
  const routes = raw.prepare(`SELECT route, SUM(n) n, SUM(e4) e4, SUM(e5) e5, SUM(ms) ms, MAX(ms_max) ms_max FROM usage_daily WHERE day >= ? AND day <= ? GROUP BY route ORDER BY n DESC`).all(from, to)
    .map((r) => ({ route: r.route, n: r.n, e4: r.e4, e5: r.e5, avg: r.n ? +(r.ms / r.n).toFixed(1) : 0, max: +r.ms_max.toFixed(1), p50: pctFrom(lr.get(r.route) || [], 0.5), p95: pctFrom(lr.get(r.route) || [], 0.95) }));

  // Stato del server nel periodo.
  const h = raw.prepare(`SELECT COUNT(*) n, MAX(rss_mb) rss_max, AVG(cpu_pct) cpu_avg, MAX(cpu_pct) cpu_max, MAX(loop_p99) loop_p99_max, MAX(loop_max) loop_max,
      MAX(req_min) req_min_max, AVG(req_min) req_min_avg, MAX(users) users_max FROM usage_samples WHERE at >= ? AND at < ?`).get(fromTs, toTs);
  // Le ore di lavoro: il 95° percentile dei campioni (i picchi isolati contano meno).
  const busy = raw.prepare('SELECT cpu_pct, loop_p99 FROM usage_samples WHERE at >= ? AND at < ? ORDER BY cpu_pct').all(fromTs, toTs);
  const p95of = (a) => (a.length ? a[Math.min(a.length - 1, Math.floor(a.length * 0.95))] : null);
  const health = { samples: h.n, rss_max: h.rss_max, cpu_avg: h.cpu_avg == null ? null : +h.cpu_avg.toFixed(1), cpu_p95: p95of(busy.map((x) => x.cpu_pct)), cpu_max: h.cpu_max,
    loop_p99_max: h.loop_p99_max, loop_p99_p95: p95of(busy.map((x) => x.loop_p99).sort((a, b) => a - b)), loop_max: h.loop_max, req_min_max: h.req_min_max,
    req_min_avg: h.req_min_avg == null ? null : +h.req_min_avg.toFixed(1), users_max: h.users_max };

  const totals = raw.prepare(`SELECT (SELECT COUNT(*) FROM users) users, (SELECT COUNT(*) FROM users WHERE is_active = 1) users_active,
      (SELECT COUNT(*) FROM projects WHERE deleted = 0) projects, (SELECT COUNT(*) FROM tasks WHERE deleted = 0) tasks,
      (SELECT COUNT(*) FROM tasks WHERE deleted = 0 AND status != 'done') tasks_open, (SELECT COUNT(*) FROM events WHERE deleted = 0) events,
      (SELECT COUNT(*) FROM comments) comments, (SELECT COUNT(*) FROM attachments) attachments, (SELECT COALESCE(SUM(size), 0) FROM attachments) attach_bytes,
      (SELECT COUNT(DISTINCT project_id) FROM project_members) + (SELECT COUNT(DISTINCT project_id) FROM project_teams) shared_links,
      (SELECT COUNT(*) FROM teams) teams, (SELECT COUNT(*) FROM devices) devices`).get();
  // Chi vede più task: il suo primo sync è il più pesante.
  const maxVisible = users.filter((u) => u.is_active).reduce((m, u) => Math.max(m, db.visibleTaskCount(u.id)), 0);
  const server = { db_mb: mb(DB_PATH), wal_mb: mb(DB_PATH + '-wal'), rss_mb: +(process.memoryUsage().rss / 1048576).toFixed(1), uptime_h: +(process.uptime() / 3600).toFixed(1),
    node: process.version, max_visible_tasks: maxVisible };
  const errors = raw.prepare("SELECT at, level, message FROM server_log WHERE level = 'error' AND at >= ? AND at < ? ORDER BY id DESC LIMIT 20").all(fromTs, toTs);
  const allDays = [...days.values()];
  return {
    generated_at: new Date().toISOString(), from, to,
    overview: { active_users: per.size ? [...per.values()].filter((u) => u.days > 0).length : 0, requests: allDays.reduce((a, d) => a + d.requests, 0),
      e5: allDays.reduce((a, d) => a + d.e5, 0), created: allDays.reduce((a, d) => a + d.created, 0), done: allDays.reduce((a, d) => a + d.done, 0),
      sync_p95: pctFrom([...(latencyBy(from, to, (r) => (r.route === SYNC ? 1 : null)).get(1) || [])], 0.95) },
    capacity: capacity({ health, server, routes }),
    days: allDays, users: [...per.values()].sort((a, b) => b.requests - a.requests || a.name.localeCompare(b.name)), routes, health, totals, server, errors,
  };
}

// Quando serve più di questa configurazione (un processo, SQLite). Soglie dai
// test di carico (scripts/carico): un core regge ~400-550 richieste al
// secondo; il primo sync costa ~20 µs per task visibile e ferma il server per
// quel tempo; un utente attivo fa 1-3 richieste al minuto.
function capacity({ health, server, routes }) {
  const reasons = [];
  let level = 0;
  const flag = (l, text) => { level = Math.max(level, l); reasons.push({ level: l, text }); };
  if (health.cpu_p95 != null) {
    if (health.cpu_p95 > 70) flag(2, `CPU al ${Math.round(health.cpu_p95)}% di un core nei momenti di punta (95° percentile dei campioni di 5 minuti)`);
    else if (health.cpu_p95 > 40) flag(1, `CPU al ${Math.round(health.cpu_p95)}% di un core nei momenti di punta`);
  }
  if (health.loop_p99_p95 != null) {
    if (health.loop_p99_p95 > 250) flag(2, `Il server resta occupato fino a ${Math.round(health.loop_p99_p95)} ms di fila: gli altri aspettano`);
    else if (health.loop_p99_p95 > 100) flag(1, `Il server resta occupato fino a ${Math.round(health.loop_p99_p95)} ms di fila`);
  }
  const sync = routes.find((r) => r.route === SYNC);
  if (sync?.p95 != null) {
    if (sync.p95 >= 500) flag(2, `Il 5% delle sincronizzazioni dura più di ${sync.p95} ms`);
    else if (sync.p95 >= 250) flag(1, `Il 5% delle sincronizzazioni dura più di ${sync.p95} ms`);
  }
  if (server.max_visible_tasks > 50000) flag(2, `Un utente vede ${server.max_visible_tasks} task: il suo primo sync ferma il server per circa un secondo`);
  else if (server.max_visible_tasks > 20000) flag(1, `Un utente vede ${server.max_visible_tasks} task: il primo sync su un dispositivo nuovo è lento`);
  if (server.db_mb > 4096) flag(2, `Database di ${Math.round(server.db_mb)} MB: backup e ripristino diventano lunghi`);
  else if (server.db_mb > 1024) flag(1, `Database di ${Math.round(server.db_mb)} MB`);
  if (health.req_min_max != null && health.req_min_max > 6000) flag(1, `Picco di ${Math.round(health.req_min_max)} richieste al minuto`);
  if (!health.samples) reasons.push({ level: 0, text: 'Ancora nessun campione: lo stato del server si registra ogni 5 minuti.' });
  else if (!level) reasons.push({ level: 0, text: 'Carico basso: la configurazione attuale basta.' });
  return { level, label: !health.samples && !level ? 'Ancora pochi dati' : ['Basta così', 'Da tenere d\'occhio', 'Da potenziare'][level], reasons };
}

function recentLog({ level = null, limit = 200 } = {}) {
  flush();
  const n = Math.max(1, Math.min(2000, Number(limit) || 200));
  return raw.prepare(`SELECT id, at, level, message FROM server_log WHERE (? IS NULL OR level = ?) ORDER BY id DESC LIMIT ?`).all(level, level, n);
}

// ── Esportazione ─────────────────────────────────────────────
const cell = (v) => {
  if (v == null) return '';
  let s = typeof v === 'number' ? String(v).replace('.', ',') : String(v);
  // Un testo che comincia così per Excel è una formula: con l'apostrofo resta testo.
  if (typeof v !== 'number' && /^\s*[=+\-@]|^[\t\r]/.test(s)) s = "'" + s;
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};
// CSV col punto e virgola e la virgola decimale: si apre direttamente in Excel italiano.
const csv = (head, rows) => '﻿' + [head, ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
const iso = (t) => (t ? new Date(t).toLocaleString('sv-SE').replace(' ', ' ') : '');

async function exportZip(q = {}) {
  const s = summary(q);
  const anon = q.anon === '1' || q.anon === true;
  const ids = s.users.map((u) => u.id).sort((a, b) => a - b);
  const alias = new Map(ids.map((id, i) => [id, `utente ${i + 1}`]));
  const who = (id) => (!id ? '' : anon ? alias.get(id) || `utente ${id}` : s.users.find((u) => u.id === id)?.username || `id ${id}`);
  const users = db.listUsers();
  const scrub = (text) => {
    if (!anon) return text;
    let t = String(text).replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]');
    for (const u of users) if (u.username.length > 2) t = t.split(u.username).join(alias.get(u.id) || '[utente]');
    return t;
  };
  const { fromTs, toTs, from, to } = period(q);
  const files = [];
  files.push({ name: 'LEGGIMI.txt', data: [
    `Raptor · statistiche d'uso dal ${from} al ${to} (esportate il ${iso(Date.now())})`,
    anon ? 'Anonimizzate: utenti come «utente N», senza titoli, email e nomi nel log.' : '',
    '',
    'riepilogo.json          tutto il riepilogo, come nella pagina Statistiche e log',
    'giorni.csv              un giorno per riga: utenti attivi, richieste, errori, sync, task creati e fatti, commenti, tempi',
    'utenti.csv              una persona per riga: giorni di utilizzo, richieste per client, task creati e fatti, commenti',
    'richieste.csv           giorno × utente × client × percorso dell\'API: richieste, errori, tempo medio e massimo',
    'tempi.csv               giorno × percorso: mediana, 95° e 99° percentile dei tempi di risposta (a fasce: «entro N ms»)',
    'salute.csv              ogni 5 minuti: memoria, CPU, ritardo del server, richieste al minuto, utenti attivi, dimensione del DB',
    'log-server.csv          i messaggi del server (avvio, avvisi, errori)',
    'registro-attivita.csv   ogni creazione, modifica, completamento ed eliminazione (solo i nomi dei campi cambiati, non i valori)',
    '',
    'CSV con il punto e virgola e la virgola decimale: si aprono direttamente in Excel.',
    'Client: browser, android (app), api (chiavi API), link (link di condivisione senza account).',
  ].filter((l, i) => l || i !== 1).join('\r\n') });
  const sAnon = anon ? { ...s, users: s.users.map((u) => ({ ...u, username: who(u.id), name: who(u.id) })), errors: s.errors.map((e) => ({ ...e, message: scrub(e.message) })) } : s;
  files.push({ name: 'riepilogo.json', data: JSON.stringify(sAnon, null, 2) });
  files.push({ name: 'giorni.csv', data: csv(['giorno', 'utenti attivi', 'richieste', 'errori server (5xx)', 'richieste rifiutate (4xx)', 'sync', 'task creati', 'task fatti', 'commenti', 'sync mediana ms (entro)', 'sync 95% ms (entro)', 'tutte 95% ms (entro)'],
    s.days.map((d) => [d.day, d.active, d.requests, d.e5, d.e4, d.syncs, d.created, d.done, d.comments, d.sync_p50, d.sync_p95, d.p95])) });
  files.push({ name: 'utenti.csv', data: csv(['utente', 'nome', 'admin', 'attivo', 'accesso', 'creato il', 'ultimo accesso', 'giorni di utilizzo', 'ultimo giorno', 'richieste', 'da browser', 'da app Android', 'da chiave API', 'task creati', 'task fatti', 'modifiche totali', 'commenti', 'dispositivi collegati', 'task aperti oggi'],
    s.users.map((u) => [who(u.id), anon ? '' : u.name, u.admin ? 'sì' : 'no', u.active === false ? 'no' : 'sì', u.source === 'oidc' ? 'SSO' : u.source ? 'locale' : '', iso(u.created_at), iso(u.last_login), u.days, u.last_day, u.requests, u.browser, u.android, u.api, u.created, u.done, u.changes, u.comments, u.devices, u.tasks_open])) });
  files.push({ name: 'richieste.csv', data: csv(['giorno', 'utente', 'client', 'percorso', 'richieste', 'errori 4xx', 'errori 5xx', 'tempo medio ms', 'tempo massimo ms'],
    raw.prepare('SELECT * FROM usage_daily WHERE day >= ? AND day <= ? ORDER BY day, user_id, client, route').all(from, to)
      .map((r) => [r.day, r.user_id ? who(r.user_id) : 'senza accesso', r.client, r.route, r.n, r.e4, r.e5, +(r.ms / r.n).toFixed(1), +r.ms_max.toFixed(1)])) });
  const byDayRoute = latencyBy(from, to, (r) => `${r.day}\t${r.route}`);
  files.push({ name: 'tempi.csv', data: csv(['giorno', 'percorso', 'richieste', 'mediana ms (entro)', '95% ms (entro)', '99% ms (entro)'],
    [...byDayRoute].sort((a, b) => a[0].localeCompare(b[0])).map(([k, c]) => { const [d, r] = k.split('\t'); return [d, r, c.reduce((a, b) => a + b, 0), pctFrom(c, 0.5), pctFrom(c, 0.95), pctFrom(c, 0.99)]; })) });
  files.push({ name: 'salute.csv', data: csv(['data e ora', 'memoria MB', 'heap MB', 'CPU % di un core', 'server occupato 99% ms', 'server occupato max ms', 'richieste al minuto', 'utenti attivi (5 min)', 'DB MB', 'WAL MB'],
    raw.prepare('SELECT * FROM usage_samples WHERE at >= ? AND at < ? ORDER BY at').all(fromTs, toTs)
      .map((r) => [iso(r.at), r.rss_mb, r.heap_mb, r.cpu_pct, r.loop_p99, r.loop_max, r.req_min, r.users, r.db_mb, r.wal_mb])) });
  files.push({ name: 'log-server.csv', data: csv(['data e ora', 'livello', 'messaggio'],
    raw.prepare('SELECT at, level, message FROM server_log WHERE at >= ? AND at < ? ORDER BY id').all(fromTs, toTs).map((r) => [iso(r.at), r.level, scrub(r.message)])) });
  const actRows = [];
  for (const r of raw.prepare('SELECT at, user_id, owner_id, kind, action, title, source, changes FROM activity_log WHERE at >= ? AND at < ? ORDER BY id').iterate(fromTs, toTs)) {
    let fields = '';
    if (r.changes) { try { fields = JSON.parse(r.changes).map((c) => c.f).join(', '); } catch { /* vuoto */ } }
    actRows.push([iso(r.at), who(r.user_id), r.owner_id && r.owner_id !== r.user_id ? who(r.owner_id) : '', r.kind, r.action, anon ? '' : r.title, r.source || '', fields]);
  }
  files.push({ name: 'registro-attivita.csv', data: csv(['data e ora', 'utente', 'per conto di', 'tipo', 'azione', 'titolo', 'origine', 'campi cambiati'], actRows) });
  return { name: `raptor-statistiche-${from}_${to}${anon ? '-anonime' : ''}.zip`, data: await zip.build(files) };
}

module.exports = { middleware, start, flush, sample, prune, summary, capacity, recentLog, exportZip, logLine, dayOf, BUCKETS, pctFrom, cell };
