// Invio dei webhook: POST JSON firmato (X-Raptor-Signature: sha256=HMAC del
// corpo con il segreto del webhook), 5 secondi al massimo, nessun redirect.
// Contro gli abusi (SSRF) vale il controllo di reti.js; le reti private solo con
// WEBHOOK_ALLOW_PRIVATE=true (es. n8n in casa).
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { ipKind, guard } = require('./reti');

const TIMEOUT = 5000;

const rete = guard(() => process.env.WEBHOOK_ALLOW_PRIVATE === 'true');

const sign = (secret, body) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

function post(url, secret, event, payload) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(url); } catch { return resolve({ ok: false, status: 'indirizzo non valido' }); }
    try { rete.literal(u); } catch (e) { return resolve({ ok: false, status: e.message }); }
    const body = JSON.stringify(payload);
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.request(u, {
      method: 'POST', lookup: rete.lookup, timeout: TIMEOUT, agent: false,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'User-Agent': 'Raptor-Webhook/1',
        'X-Raptor-Event': event, 'X-Raptor-Delivery': crypto.randomUUID(), 'X-Raptor-Signature': sign(secret, body) },
    }, (res) => {
      res.resume(); // la risposta non serve
      const ok = res.statusCode >= 200 && res.statusCode < 300;
      resolve({ ok, status: `HTTP ${res.statusCode}` });
    });
    req.on('timeout', () => req.destroy(new Error('tempo scaduto')));
    req.on('error', (e) => resolve({ ok: false, status: e.message.slice(0, 120) }));
    req.end(body);
  });
}

// Da un cambiamento (db.onChange) alle chiamate: dopo la scrittura, senza
// bloccare la richiesta dell'utente.
function start(db, base) {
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
        post(h.url, h.secret, ev.event, payload).then((r) => db.webhookResult(h.id, r.ok, r.status));
      }
    });
  });
}

// Prova: un «ping» firmato, per controllare indirizzo e firma.
const ping = (h) => post(h.url, h.secret, 'ping', { event: 'ping', at: new Date().toISOString(), webhook: h.id });

module.exports = { start, post, ping, sign, ipKind };
