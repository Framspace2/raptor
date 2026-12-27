// Importare un file .ics: gli eventi diventano di Raptor, come se li si fosse
// scritti qui. Senza invitati: se l'evento va in un calendario collegato
// partirebbero gli inviti (ADR 0020).
const crypto = require('crypto');
const db = require('../db');
const { objectsOf, breathe } = require('./abbonamento');
const { parseObject } = require('./caldav')._internal;
const { HttpError } = require('./common');

const get = db.raw.prepare('SELECT deleted FROM events WHERE id = ?');
// L'id viene dall'UID: lo stesso file importato due volte non duplica. Tre
// lettere davanti, così non sembra nato in un calendario esterno (EXTERNAL_ID).
const idFor = (userId, rid) => 'ics-' + crypto.createHash('sha256').update(`${userId}:${rid}`).digest('base64url').slice(0, 40);

async function importIcs(userId, text, calendar = null) {
  const { objects, name, left } = objectsOf(String(text || ''));
  const out = { name, added: 0, skipped: 0, single: 0, failed: 0 }, events = [];
  for (const [i, o] of objects.entries()) {
    if (i && i % 50 === 0) await breathe();
    let items;
    try { items = parseObject(o.uid, o.component(), o.tag, null, left); } catch (err) { if (err.status === 413) throw err; out.failed++; continue; }
    if ((left.items -= items.length) < 0) throw new HttpError(413, 'Il file ha troppi eventi: importalo in più parti');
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
  // A gruppi: intanto il server risponde agli altri. Se si ferma a metà, rifarlo non raddoppia.
  for (let i = 0; i < events.length; i += 200) {
    if (i) await breathe();
    db.applyChanges(userId, { events: events.slice(i, i + 200), current: true, rules: true }, [], [], 'importazione .ics');
  }
  return out;
}
module.exports = { importIcs };
