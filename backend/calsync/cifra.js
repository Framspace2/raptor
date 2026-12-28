// Segreti cifrati nel database (password, refresh token, chiavi dei servizi)
// con una chiave in DATA_DIR/calendari.key.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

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
module.exports = { seal, unseal };
