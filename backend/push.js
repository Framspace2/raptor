// Notifiche push (Web Push con chiavi VAPID generate al primo avvio e salvate
// nel DB): nessun servizio esterno da configurare. I browser consegnano la
// notifica tramite il proprio servizio push (Google, Mozilla, Apple).
//
// Lo scheduler controlla ogni 15 secondi i promemoria scaduti e li invia a
// tutti i browser iscritti dell'utente. L'app Android non ne ha bisogno: i
// suoi promemoria e le sveglie partono dal telefono, anche senza rete.
const webpush = require('web-push');
const db = require('./db');

let keys = null;
const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

function init() {
  const stored = db.getSetting('vapid_keys');
  keys = stored ? JSON.parse(stored) : null;
  if (!keys) {
    keys = webpush.generateVAPIDKeys();
    db.setSetting('vapid_keys', JSON.stringify(keys));
  }
  const pub = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
  const subject = process.env.VAPID_SUBJECT || (pub.startsWith('https://') ? pub : 'mailto:raptor@localhost');
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
}

const publicKey = () => keys?.publicKey;

// Il server manda solo ai servizi push dei browser: un indirizzo qualunque
// sarebbe un modo per fargli chiamare la rete interna. PUSH_EXTRA_HOSTS ne
// aggiunge altri (es. un servizio proprio), separati da virgole.
const PUSH_HOSTS = ['fcm.googleapis.com', 'jmt17.google.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];
function knownEndpoint(endpoint) {
  let u;
  try { u = new URL(endpoint); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const extra = (process.env.PUSH_EXTRA_HOSTS || '').split(',').map((h) => h.trim().toLowerCase().replace(/:443$/, '')).filter(Boolean);
  // host comprende la porta, se non è 443: vale solo se è scritta anche lì.
  return [...PUSH_HOSTS, ...extra].some((h) => u.host === h || u.host.endsWith('.' + h));
}

async function sendOne(s, payload) {
  if (!knownEndpoint(s.endpoint)) {
    console.warn('[push] servizio non ammesso, si può aggiungere a PUSH_EXTRA_HOSTS:', URL.canParse(s.endpoint) ? new URL(s.endpoint).host : 'indirizzo non valido');
    return false;
  }
  try {
    await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
      JSON.stringify(payload), { TTL: 6 * 60 * 60, urgency: payload.alarm ? 'high' : 'normal', timeout: 15000 });
    return true;
  } catch (e) {
    // 404/410: iscrizione scaduta o revocata dal browser
    if (e.statusCode === 404 || e.statusCode === 410) db.deletePushSub(s.endpoint);
    else console.warn('[push] invio fallito:', e.statusCode || '', e.message);
    return false;
  }
}
// Una consegna alla volta per ogni browser, tutti i browser insieme: chi non
// risponde ritarda solo sé stesso.
const queues = new Map(); // endpoint → ultima consegna
function enqueue(s, payload) {
  const run = () => sendOne(s, payload);
  const p = (queues.get(s.endpoint) || Promise.resolve()).then(run, run);
  queues.set(s.endpoint, p);
  const done = () => { if (queues.get(s.endpoint) === p) queues.delete(s.endpoint); };
  p.then(done, done);
  return p;
}
const sendToUser = async (userId, payload) => (await Promise.all(db.pushSubsFor(userId).map((s) => enqueue(s, payload)))).filter(Boolean).length;

function describe(t) {
  const parts = [];
  if (t.due_date) {
    const [, m, d] = t.due_date.split('-').map(Number);
    parts.push(`${d} ${MESI[m - 1]}${t.due_time ? ' alle ' + t.due_time : ''}`);
  }
  if (t.project_id) {
    const p = db.raw.prepare('SELECT name FROM projects WHERE id = ? AND deleted = 0').get(t.project_id);
    if (p?.name) parts.push(p.name);
  }
  return parts.join(' · ') || 'Promemoria';
}

// Le sveglie suonano solo sul telefono: qui solo i promemoria degli eventi.
// Gli eventi non hanno uno stato «inviato» sul server: si guarda cosa
// cade tra il controllo precedente e adesso. Dopo un riavvio si riparte da ora.
const M = require('./public/js/model.js');
let lastTick = Date.now();
function dueOthers(from, now) {
  const out = [];
  for (const e of db.liveEventsWithReminders()) {
    const r = M.eventReminders(e, from, 2, 1)[0];
    if (r && r.at <= now) {
      const [, m, d] = r.start.split('-').map(Number);
      const body = [`${d} ${MESI[m - 1]}${e.start_time ? ' alle ' + e.start_time : ''}`, e.location].filter(Boolean).join(' · ');
      out.push({ user: e.user_id, payload: { title: e.title || 'Evento', body, tag: `event-${e.id}`, eventId: e.id, alarm: e.remind === 'alarm' } });
    }
  }
  return out;
}

let running = false;
async function tick() {
  if (running) return;
  running = true;
  const sending = [];
  try {
    const now = Date.now();
    const from = lastTick;
    lastTick = now;
    for (const x of dueOthers(from, now)) sending.push(sendToUser(x.user, x.payload));
    for (const a of db.dueReminders(now)) {
      db.markReminded(a);
      if (now - a.at > 24 * 60 * 60 * 1000) continue; // troppo vecchio
      const t = a.task, reminders = a.reminders.map((r) => r.id);
      // Il tag è del promemoria: due avvisi dello stesso task restano tutti e due.
      const payload = { title: t.title || 'Task', body: describe(t), tag: `task-${t.id}-${reminders[0]}`, taskId: t.id, reminders, alarm: a.type === 'alarm' };
      // «Fatto» su un altro avviso chiude anche questo, ma non l'istante preciso di un ricorrente.
      if (M.isRepeat(t.repeat) && a.reminders.some((r) => r.at)) payload.keep = true;
      sending.push(sendToUser(a.user_id, payload));
      if (mailHook) try { mailHook(a.user_id, payload); } catch {}
    }
  } catch (e) {
    console.error('[push] scheduler:', e.message);
  } finally {
    running = false;
  }
  // Il prossimo giro non aspetta le consegne.
  await Promise.allSettled(sending);
}

function startScheduler(ms = 15000) {
  const timer = setInterval(tick, ms);
  timer.unref?.();
  tick();
  return timer;
}

// Promemoria anche via mail, per chi l'ha attivato (server.js).
let mailHook = null;
const setMailer = (fn) => { mailHook = fn; };
module.exports = { setMailer, init, publicKey, sendToUser, startScheduler, tick, describe, dueOthers, knownEndpoint };
