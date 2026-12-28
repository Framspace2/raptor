// Quali calendari sono attivi sul server, e con quali chiavi (ADR 0021).
// Vince il file .env; dove lì manca qualcosa valgono quelle scritte da un
// amministratore in Impostazioni › Integrazioni, cifrate nel database.
const net = require('net');
const { seal, unseal } = require('./cifra');
const { HttpError } = require('./common');

// Solo quando serve: leggere un calendario con le chiavi del .env non deve aprire il database.
const db = () => require('../db');
const env = (k) => (process.env[k] || '').trim();
const SERVICES = {
  outlook: { fields: { tenant: 'Tenant ID', clientId: 'Client ID', secret: 'Client secret' }, env: () => ({ tenant: env('MS_TENANT_ID'), clientId: env('MS_CLIENT_ID'), secret: process.env.MS_CLIENT_SECRET || '' }) },
  google: { fields: { clientId: 'Client ID', secret: 'Client secret' }, env: () => ({ clientId: env('GOOGLE_CLIENT_ID'), secret: process.env.GOOGLE_CLIENT_SECRET || '' }) },
  // Senza chiavi: solo acceso o spento. La rete interna resta una scelta del .env (ADR 0013).
  caldav: { fields: {}, env: () => (process.env.CALDAV_ENABLED === 'true' ? {} : null) },
};
const has = (id) => Object.hasOwn(SERVICES, id);
const place = (id) => 'calendari:' + id;

const saved = new Map(); // decifrate una volta: si leggono a ogni richiesta
function fromDb(id) {
  if (saved.has(id)) return saved.get(id);
  const row = db().getSetting(place(id));
  let v = null;
  if (row) try { v = { keys: unseal(row) }; } catch { v = { broken: true }; console.error(`[calendari] le chiavi salvate di ${id} non si leggono più: vanno riscritte da Impostazioni › Integrazioni`); }
  saved.set(id, v);
  return v;
}
function get(id) {
  const s = SERVICES[id], fixed = s.env();
  if (fixed && Object.keys(s.fields).every((k) => fixed[k])) return { source: 'env', ...fixed };
  const v = fromDb(id);
  return v?.keys ? { source: 'settings', ...v.keys } : { source: null, broken: !!v?.broken };
}
const active = (id) => !!get(id).source;

// Quello scritto nel modulo. Un segreto vuoto è quello già salvato: non si rimanda mai al browser.
function read(id, input) {
  const old = get(id), keys = {};
  for (const [k, label] of Object.entries(SERVICES[id].fields)) {
    const v = typeof input?.[k] === 'string' ? input[k].trim() : '';
    keys[k] = v || (k === 'secret' && old.secret) || '';
    if (!keys[k]) throw new HttpError(400, `Manca: ${label}`);
    if (keys[k].length > 500 || /\s/.test(keys[k])) throw new HttpError(400, `${label} non valido: incollalo senza spazi`);
  }
  // Finisce in un indirizzo di Microsoft: un nome di dominio o un id.
  if (keys.tenant && !/^[A-Za-z0-9.-]{1,100}$/.test(keys.tenant)) throw new HttpError(400, 'Tenant ID non valido: è l’id o il dominio dell’organizzazione');
  return keys;
}
function save(id, keys) { db().setSetting(place(id), seal(keys)); saved.delete(id); }
function clear(id) { db().raw.prepare('DELETE FROM settings WHERE key = ?').run(place(id)); saved.delete(id); }

// Per il modulo: mai il segreto. missing: che cosa manca nel .env, se lì c'è solo una parte.
function describe(id) {
  const { source, broken, tenant, clientId } = get(id), fixed = SERVICES[id].env(), gaps = fixed ? Object.keys(fixed).filter((k) => !fixed[k]) : [];
  return { source, broken: !!broken, missing: source !== 'env' && gaps.length < Object.keys(fixed || {}).length ? gaps.map((k) => SERVICES[id].fields[k]) : [], ...(source === 'settings' && { tenant, clientId }) };
}

// Perché un indirizzo di ritorno sarà rifiutato, o null.
function redirectProblem(id, url) {
  let u;
  try { u = new URL(url); } catch { return 'L’indirizzo di Raptor non è valido: controlla PUBLIC_URL nel file .env.'; }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost' || host === '127.0.0.1') return null;
  if (u.protocol !== 'https:') return 'Serve un indirizzo che inizia con https://. Se Raptor sta dietro un proxy, scrivi il suo indirizzo in PUBLIC_URL nel file .env.';
  if (id === 'google' && (net.isIP(host) || !host.includes('.') || /\.(local|localdomain|lan|home|internal|intranet|corp|arpa)$/.test(host))) {
    return 'Google non accetta un indirizzo IP né un nome che vale solo nella rete interna: serve un nome di dominio pubblico, per esempio raptor.azienda.it. Può anche puntare a un indirizzo interno.';
  }
  return null;
}
module.exports = { SERVICES, has, get, active, read, save, clear, describe, redirectProblem };
