// Importare un file .ics: gli eventi diventano di Raptor, come se li si fosse
// scritti qui. Senza invitati: se l'evento va in un calendario collegato
// partirebbero gli inviti (ADR 0020).
const crypto = require('crypto');
const db = require('../db');
const { objectsOf } = require('./abbonamento');
const { parseObject } = require('./caldav')._internal;

const get = db.raw.prepare('SELECT deleted FROM events WHERE id = ?');
// L'id viene dall'UID: lo stesso file importato due volte non duplica. Tre
// lettere davanti, così non sembra nato in un calendario esterno (EXTERNAL_ID).
const idFor = (userId, rid) => 'ics-' + crypto.createHash('sha256').update(`${userId}:${rid}`).digest('base64url').slice(0, 40);

function importIcs(userId, text, calendar = null) {
  const { objects, name } = objectsOf(String(text || ''));
  const out = { name, added: 0, skipped: 0, single: 0, failed: 0 }, events = [];
  for (const o of objects) {
    let items;
    try { items = parseObject(o.uid, o.component(), o.tag); } catch { out.failed++; continue; }
    // Una serie che Raptor non sa ripetere: le sue volte, fino a poco più di un anno.
    const whole = items.some((i) => i.rid === o.uid);
    if (!whole) out.single++;
    for (const it of items) {
      if (it.cancelled) continue;
      const id = idFor(userId, it.rid), cur = get.get(id);
      if (cur && !cur.deleted) { out.skipped++; continue; }
      const now = Date.now();
      events.push({ ...it.fields, id, attendees: [], calendar, created_at: now, updated_at: now, deleted: 0 });
      out.added++;
    }
  }
  if (events.length) db.applyChanges(userId, { events, current: true, rules: true }, [], [], 'importazione .ics');
  return out;
}
module.exports = { importIcs };
