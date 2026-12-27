// Task via email: Raptor legge una casella IMAP dedicata (es.
// raptor@azienda.it). Ogni mail non letta da un mittente registrato in
// Impostazioni › Task via email diventa un task: l'oggetto si legge come la
// barra di inserimento («domani alle 9 chiama Mario #lavoro p1»), il testo
// va nelle note, gli allegati diventano allegati del task.
const crypto = require('crypto');
const db = require('./db');
const M = require('./public/js/model.js');
const P = require('./public/js/parse.js');

const cfg = () => ({
  host: process.env.MAIL_IMAP_HOST || '',
  port: Number(process.env.MAIL_IMAP_PORT || 993),
  secure: process.env.MAIL_IMAP_TLS !== 'false',
  user: process.env.MAIL_IMAP_USER || '',
  pass: process.env.MAIL_IMAP_PASS || '',
  folder: process.env.MAIL_IMAP_FOLDER || 'INBOX',
  address: process.env.MAIL_ADDRESS || process.env.MAIL_IMAP_USER || '',
  every: Math.max(30, Number(process.env.MAIL_POLL_SECONDS || 60)) * 1000,
  rejectUnauthorized: process.env.MAIL_TLS_REJECT_UNAUTHORIZED !== 'false',
  requireAuth: process.env.MAIL_REQUIRE_AUTH === 'true',
  authserv: String(process.env.MAIL_AUTHSERV_ID || '').trim().toLowerCase(),
  maxAttach: Number(process.env.MAX_ATTACHMENT_MB || 25) * 1024 * 1024,
});
const enabled = () => { const c = cfg(); return !!(c.host && c.user && c.pass); };

// ── Mittenti autorizzati per utente (tabella settings: mail:<indirizzo>) ─
// Chi registra l'indirizzo di un altro riceverebbe i task scritti da lui: se il server
// può spedire, l'indirizzo vale solo dopo la conferma dal link (24 ore). In attesa sta
// in mail-attesa:<hash del codice>.
const WAIT = 'mail-attesa:', WAIT_FOR = 86400000;
const norm = (a) => String(a || '').trim().toLowerCase();
const hash = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');
const validAddr = (a) => db.EMAIL_RE.test(a) && a.length <= 200;
function senders(userId) {
  return db.raw.prepare("SELECT key FROM settings WHERE key LIKE 'mail:%' AND value = ?").all(String(userId)).map((r) => r.key.slice(5));
}
function freeAddr(userId, addr) {
  addr = norm(addr);
  if (!validAddr(addr)) throw new Error('Indirizzo email non valido');
  const cur = db.getSetting('mail:' + addr);
  if (cur && cur !== String(userId)) throw new Error('Indirizzo già usato da un altro utente');
  return addr;
}
function addSender(userId, addr) {
  db.setSetting('mail:' + freeAddr(userId, addr), String(userId));
}
const waiting = () => db.raw.prepare('SELECT key, value FROM settings WHERE key LIKE ?').all(WAIT + '%').map((r) => ({ key: r.key, ...JSON.parse(r.value) }));
const forget = (key) => db.raw.prepare('DELETE FROM settings WHERE key = ?').run(key);
const pendingSenders = (userId) => waiting().filter((w) => w.user === userId && w.until > Date.now()).map((w) => w.addr);
// Il codice da mandare all'indirizzo, o null se è già registrato.
function requestSender(userId, addr) {
  addr = freeAddr(userId, addr);
  if (senders(userId).includes(addr)) return null;
  for (const w of waiting()) if (w.until <= Date.now() || (w.user === userId && w.addr === addr)) forget(w.key);
  const token = crypto.randomBytes(24).toString('base64url');
  db.setSetting(WAIT + hash(token), JSON.stringify({ user: userId, addr, until: Date.now() + WAIT_FOR }));
  return { token, addr };
}
function confirmSender(token) {
  const w = waiting().find((x) => x.key === WAIT + hash(token));
  if (!w) return false;
  forget(w.key);
  if (w.until <= Date.now() || !db.getUser(w.user)?.is_active) return false;
  try { addSender(w.user, w.addr); return true; } catch { return false; } // preso intanto da un altro
}
function removeSender(userId, addr) {
  addr = norm(addr);
  db.raw.prepare('DELETE FROM settings WHERE key = ? AND value = ?').run('mail:' + addr, String(userId));
  for (const w of waiting()) if (w.user === userId && w.addr === addr) forget(w.key);
}
const userForSender = (addr) => {
  const id = db.getSetting('mail:' + norm(addr));
  const u = id && db.getUser(Number(id));
  return u && u.is_active ? u : null;
};

// Testo della mail senza la parte citata e la firma, al massimo 5000 caratteri.
function cleanBody(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  const out = [];
  for (const l of lines) {
    if (/^(-- ?|_{5,}|-{5,}\s*(messaggio originale|original message))/i.test(l.trim())) break;
    if (/^(il .+ ha scritto:|on .+ wrote:|da: .+|from: .+)$/i.test(l.trim())) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 5000);
}

// Toglie commenti (anche annidati) e testo fra virgolette, rispettando le barre
// inverse: lì dentro può esserci quello che ha scelto chi spedisce. Una passata
// sola: l'intestazione può essere lunga e il controllo gira su mail di chiunque.
// Una virgoletta dentro un commento lascia il dubbio su dove finisce: da lì in
// poi non si crede più a niente, compreso l'esito a metà.
function bareHeader(v) {
  let out = '', depth = 0, quoted = false;
  for (let i = 0; i < v.length; i++) {
    const c = v[i];
    if ((quoted || depth) && c === '\\') i++;
    else if (c === '"') {
      if (depth) return out.includes(';') ? out.slice(0, out.lastIndexOf(';')) : out;
      quoted = !quoted;
      if (quoted) out += '""';
    }
    else if (quoted) continue;
    else if (c === '(') depth++;
    else if (c === ')' && depth) { if (!--depth) out += ' '; }
    else if (!depth) out += c;
  }
  return out;
}
// Il mittente è davvero lui? Serve DMARC superato, o una firma DKIM del suo
// stesso dominio: SPF da solo parla di un altro indirizzo, quello della busta.
// L'esito lo scrive il nostro server di posta in cima alla mail; un
// Authentication-Results più in basso può averlo messo chi spedisce. Con
// MAIL_AUTHSERV_ID si leggono solo quelli firmati col nome del nostro server.
function verified(mail, domain, authserv) {
  const all = (mail.headerLines || []).filter((h) => h.key === 'authentication-results')
    .map((h) => bareHeader(String(h.line).slice(String(h.line).indexOf(':') + 1)).toLowerCase().split(';').map((x) => x.trim()));
  const ours = authserv ? all.filter((r) => r[0].split(/\s/)[0] === authserv) : all;
  const val = (r, k) => new RegExp(`(?:^|\\s)${k}\\s*=\\s*@?([^\\s]+)`).exec(r)?.[1];
  return (ours[0] || []).some((r) => (/^dmarc\s*=\s*pass(\s|$)/.test(r) && [undefined, domain].includes(val(r, 'header\\.from')))
    || (/^dkim\s*=\s*pass(\s|$)/.test(r) && (val(r, 'header\\.d') ?? val(r, 'header\\.i')?.split('@').pop()) === domain)); // Gmail scrive header.i=@dominio
}

// Da una mail già letta (mailparser) al task. Restituisce il task o null.
function taskFromMail(mail, { now = new Date() } = {}) {
  const c = cfg();
  const from = mail.from?.value?.[0]?.address;
  const user = userForSender(from);
  // Senza un indirizzo leggibile si riporta il testo del mittente, su una riga.
  if (!user) return { skipped: 'mittente non registrato: ' + (from || String(mail.from?.text || '?').replace(/[\s\p{Cc}]+/gu, ' ').slice(0, 200)) };
  if (c.requireAuth) {
    if (mail.from.value.length !== 1 || !verified(mail, norm(from).split('@')[1], c.authserv)) return { skipped: 'mittente non verificato (DMARC o DKIM del suo dominio): ' + from };
  }
  const projects = db.raw.prepare(`SELECT id, name, inbox_project FROM projects WHERE deleted = 0 AND archived_at IS NULL
    AND trashed_at IS NULL AND id IN ${db.MINE_OR_SHARED}`).all({ u: user.id }).filter((p) => db.projectRight(user.id, p.id) >= 2);
  const subject = String(mail.subject || '').slice(0, 1000).replace(/^\s*((re|r|fw|fwd|i|inoltra)\s*:\s*)+/i, '').trim().slice(0, 500) || 'Task da email';
  const sections = db.visibleSections(user.id);
  const r = P.parse(subject, { now, projects, sections, newProjects: false, project_id: projects.find((p) => p.inbox_project)?.id,
    me: user.id, peopleForProject: (pid) => db.projectAudience(pid).map(db.personOf).filter(Boolean) });
  const t = {
    id: crypto.randomUUID(), title: r.title || subject, notes: cleanBody(mail.text), status: 'todo', project_id: r.project_id,
    due_date: r.due_date, due_time: r.due_time, deadline: r.deadline, ...M.settleDuration(r), ...M.settleRepeat(r), priority: r.priority, remind: r.remind,
    remind_offset: r.remind_offset, section_id: r.section_id || null, labels: r.labels, assignees: r.assignees, created_at: Date.now(), updated_at: Date.now(),
  };
  // Una «/sezione» riconosciuta fa scattare le regole d'ingresso; quello che l'oggetto ha scritto prevale.
  if (t.section_id && !t.project_id) t.project_id = sections.find((s) => s.id === t.section_id)?.project_id || null;
  const explicit = M.explicitFields(t);
  if (r.tokens.some((token) => token.kind === 'priority')) explicit.push('priority');
  if (t.remind === 'none') Object.assign(t, M.defaultRemindFields(t, now.getTime()));
  const after = db.enterSection(user.id, t, null, explicit);
  if (t.remind !== 'none' && !t.due_date) t.due_date = M.today();
  t.remind_at = M.computeRemindAt(t);
  // Il posto nel progetto lo dà la regola d'inserimento (F1), per data, ora e priorità.
  db.applyChanges(user.id, { tasks: [t], place: true }, [], [], 'email');
  after();
  let files = 0;
  const inTx = db.raw.inTransaction;
  for (const a of mail.attachments || []) {
    if (!a.content || a.related || a.content.length > c.maxAttach) continue;
    try { db.addAttachment(user.id, t.id, { name: a.filename || 'allegato', mime: a.contentType, data: a.content }); files++; } catch (e) {
      // A disco pieno SQLite annulla da solo tutta la transazione: il task non c'è più, si riprova.
      if (inTx && !db.raw.inTransaction) throw e;
      // Il task vale più del suo allegato: si crea comunque.
      console.warn(`[mail] allegato saltato per ${user.username}:`, e.status === 413 ? 'spazio esaurito' : e.message);
    }
  }
  return { task: db.getTask(user.id, t.id), user: user.username, files };
}

let running = false, timer = null, lastError = null;
// Un task non creato (disco pieno, database occupato) si riprova ai giri dopo; una mail
// che fallisce sempre non deve però ripresentarsi per sempre.
const MAX_TRIES = 5, tries = new Map();
async function poll() {
  if (running || !enabled()) return;
  running = true;
  const c = cfg();
  const { ImapFlow } = require('imapflow');
  const { simpleParser } = require('mailparser');
  const client = new ImapFlow({ host: c.host, port: c.port, secure: c.secure, auth: { user: c.user, pass: c.pass }, logger: false, tls: { rejectUnauthorized: c.rejectUnauthorized } });
  client.on('error', (e) => { lastError = e.message; });
  try {
    await client.connect();
    const lock = await client.getMailboxLock(c.folder);
    try {
      const uids = await client.search({ seen: false }, { uid: true });
      for (const uid of (uids || []).slice(0, 50)) {
        const msg = await client.fetchOne(uid, { source: true }, { uid: true });
        let mail = null;
        try { mail = await simpleParser(msg.source); } catch (e) { console.error('[mail] mail non letta:', e.message); }
        if (mail) try {
          const r = db.inTx(() => taskFromMail(mail));
          if (r.task) console.log(`[mail] task «${r.task.title}» per ${r.user}${r.files ? ` con ${r.files} allegati` : ''}`);
          else console.log('[mail] ignorata:', r.skipped);
        } catch (e) {
          const n = (tries.get(uid) || 0) + 1;
          tries.set(uid, n);
          console.error(`[mail] task non creato (tentativo ${n} di ${MAX_TRIES}):`, e.message);
          if (n < MAX_TRIES) continue; // resta non letta
        }
        tries.delete(uid);
        await client.messageFlagsAdd(uid, ['\\Seen'], { uid: true });
      }
    } finally { lock.release(); }
    await client.logout();
    lastError = null;
  } catch (e) {
    lastError = e.message;
    console.error('[mail] IMAP:', e.message);
    try { client.close(); } catch {}
  } finally {
    running = false;
  }
}
function start() {
  if (!enabled() || timer) return;
  console.log(`[mail] task via email da ${cfg().address}, controllo ogni ${cfg().every / 1000} s`);
  setTimeout(poll, 5000).unref();
  timer = setInterval(poll, cfg().every);
  timer.unref();
}
const status = () => ({ enabled: enabled(), address: cfg().address, lastError });

module.exports = { start, poll, status, senders, pendingSenders, addSender, requestSender, confirmSender, removeSender, taskFromMail, cleanBody };
