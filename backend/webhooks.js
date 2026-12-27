// Invio dei webhook: POST JSON firmato (X-Raptor-Signature: sha256=HMAC del
// corpo con il segreto del webhook), 5 secondi al massimo, nessun redirect.
// Contro gli abusi (SSRF) vale il controllo di reti.js; le reti private solo con
// WEBHOOK_ALLOW_PRIVATE=true (es. n8n in casa).
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { ipKind, guard } = require('./reti');

const TIMEOUT = 5000, MAX_REPLY = 1024 * 1024;

const rete = guard(() => process.env.WEBHOOK_ALLOW_PRIVATE === 'true');

const sign = (secret, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

// delivery: sempre lo stesso se la chiamata si rifà, così chi riceve riconosce un doppione.
function post(url, secret, event, payload, delivery = crypto.randomUUID()) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ ok: false, status: 'indirizzo non valido' }); }
    try { rete.literal(u); } catch (e) { return resolve({ ok: false, status: e.message }); }
    const body = JSON.stringify(payload);
    const lib = u.protocol === 'https:' ? https : http;
    let reply = null;
    const req = lib.request(u, {
      method: 'POST', lookup: rete.lookup, signal: AbortSignal.timeout(TIMEOUT), agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'Raptor-Webhook/1',
        'X-Raptor-Event': event, 'X-Raptor-Delivery': delivery, 'X-Raptor-Signature': sign(secret, body) },
    }, (res) => {
      // La risposta non serve, ma chiudere subito fermerebbe a metà chi risponde e poi
      // continua a lavorare. Si lascia finire, entro il tempo massimo e senza scaricare all'infinito.
      // L'esito è già questo, ma il posto in fila si libera solo a connessione chiusa.
      let size = 0;
      reply = { ok: res.statusCode >= 200 && res.statusCode < 300, status: `HTTP ${res.statusCode}` };
      res.on('error', () => {}).on('data', (b) => { size += b.length; if (size > MAX_REPLY) res.destroy(); })
        .on('close', () => resolve(reply));
    });
    req.on('error', (e) => resolve(reply || { ok: false, status: /^(Abort|Timeout)Error$/.test(e.name) ? 'tempo scaduto' : e.message.slice(0, 120) }));
    req.end(body);
  });
}

// Poche chiamate insieme per ogni webhook, le altre in fila: mille task importati in
// un colpo non aprono mille connessioni, e un indirizzo lento non ferma quelli degli altri.
const PARALLEL = 10;
const lanes = new Map(); // id del webhook → { busy, waiting }: chiamate in corso e in fila
function enqueue(db, call) {
  if (!lanes.has(call.hook)) lanes.set(call.hook, { busy: new Set(), waiting: [] });
  const lane = lanes.get(call.hook);
  const next = () => {
    while (lane.busy.size < PARALLEL && lane.waiting.length) {
      const c = lane.waiting.shift();
      lane.busy.add(c);
      send(db, c).catch((e) => console.warn('[webhook]', e.message)).finally(() => { lane.busy.delete(c); next(); });
    }
    if (!lane.busy.size) lanes.delete(call.hook);
  };
  lane.waiting.push(call);
  next();
}
async function send(db, { hook, born, event, payload, delivery, again }) {
  // Mentre aspettava in fila può essere stato spento dopo troppi errori, o tolto: l'id di
  // uno tolto può passare a un webhook nuovo, anche di un'altra persona. Conta quando è nato.
  const h = db.getWebhook(hook);
  if (!h?.active || h.created_at !== born) return;
  const r = await post(h.url, h.secret, event, payload, delivery);
  // Dopo un riavvio chi riceve può non essere ancora pronto: quegli errori non lo spengono.
  if (r.ok || !again) db.webhookResult(hook, r.ok, r.status);
}

// La fila sta in memoria. Fermando il server (anche per un aggiornamento) le chiamate
// non finite si mettono da parte, e al prossimo avvio ripartono. Quelle a metà possono
// arrivare due volte, con lo stesso X-Raptor-Delivery. Restituisce quante sono.
// Dopo un giorno (server fermo a lungo, backup ripristinato) sono notizie vecchie: si lasciano perdere.
const SAVED = 'webhook:in-attesa', RESUME_FOR = 86400000;
function save(db) {
  const calls = [...lanes.values()].flatMap((l) => [...l.busy, ...l.waiting]);
  if (calls.length) db.setSetting(SAVED, JSON.stringify(calls));
  return calls.length;
}
function resume(db) {
  const saved = db.getSetting(SAVED);
  if (!saved) return;
  db.raw.prepare('DELETE FROM settings WHERE key = ?').run(SAVED);
  let calls = [];
  try { calls = JSON.parse(saved).filter((c) => Date.now() - Date.parse(c.payload.at) < RESUME_FOR); } catch (e) { console.warn('[webhook] chiamate in attesa non leggibili:', e.message); }
  if (calls.length) console.log(`[webhook] ripartono ${calls.length} chiamate rimaste dall'ultimo arresto`);
  for (const c of calls) enqueue(db, { ...c, again: true });
}

// Da un cambiamento (db.onChange) alle chiamate: dopo la scrittura, senza
// bloccare la richiesta dell'utente.
function start(db, base) {
  resume(db);
  db.onChange((ev) => {
    const hooks = db.webhooksFor(ev.project_id, ev.event);
    if (!hooks.length) return;
    setImmediate(() => {
      const t = db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(ev.task_id);
      const p = db.raw.prepare('SELECT id, name FROM projects WHERE id = ?').get(ev.project_id);
      if (!t || !p) return;
      const task = { id: t.id, title: t.title, notes: t.notes, status: t.status, due_date: t.due_date, due_time: t.due_time, deadline: t.deadline, priority: t.priority,
        project_id: t.project_id, parent_id: t.parent_id, section_id: t.section_id || null, deleted: !!t.deleted, completed_at: t.completed_at, updated_at: t.updated_at,
        assignees: db.cleanAssigneesNames(t.assignees), labels: (() => { try { return JSON.parse(t.labels || '[]'); } catch { return []; } })() };
      for (const h of hooks) {
        const payload = { event: ev.event, at: new Date().toISOString(), project: p, task, by: ev.by || null, ...(ev.comment ? { comment: ev.comment } : {}), url: base ? base + '/' : undefined };
        enqueue(db, { hook: h.id, born: h.created_at, event: ev.event, payload, delivery: crypto.randomUUID() });
      }
    });
  });
}

// Prova: un «ping» firmato, per controllare indirizzo e firma.
const ping = (h) => post(h.url, h.secret, 'ping', { event: 'ping', at: new Date().toISOString(), webhook: h.id });

// Solo per i test: come un processo appena partito.
const forget = () => lanes.clear();

module.exports = { start, save, resume, forget, post, ping, sign, ipKind };
