// Accesso: account locali (password) e SSO con qualsiasi provider OIDC
// (Keycloak, Authentik, Entra ID, Google…). Raptor fa solo da client OIDC:
// non installa nessun provider. Configurazione dal file .env.
const crypto = require('crypto');
const { Agent } = require('undici');
const db = require('./db');

function oidcConfig() {
  const issuer = (process.env.OIDC_ISSUER || '').replace(/\/+$/, '');
  return {
    enabled: !!(issuer && process.env.OIDC_CLIENT_ID),
    issuer,
    // URL dell'issuer raggiungibile dal container, se diverso da quello pubblico.
    internalUrl: (process.env.OIDC_INTERNAL_URL || '').replace(/\/+$/, ''),
    clientId: process.env.OIDC_CLIENT_ID || '',
    clientSecret: process.env.OIDC_CLIENT_SECRET || '',
    redirectUri: process.env.OIDC_REDIRECT_URI || '',
    scope: process.env.OIDC_SCOPE || 'openid profile email',
    label: process.env.OIDC_LABEL || 'Accedi con SSO',
    // Solo ultima spiaggia: meglio mettere la CA aziendale in ./ca
    tlsReject: process.env.OIDC_TLS_REJECT_UNAUTHORIZED !== 'false',
    // Crea l'account al primo accesso SSO (false = solo utenti già creati)
    autoCreate: process.env.OIDC_AUTO_CREATE !== 'false',
  };
}

// Un solo Agent per tutta la vita del server, non uno nuovo a ogni richiesta.
let insecureAgent = null;
const fetchOpts = (cfg) => (cfg.tlsReject ? {} : { dispatcher: insecureAgent || (insecureAgent = new Agent({ connect: { rejectUnauthorized: false } })) });

function rebase(url, from, to) {
  if (!url || !from || !to || from === to) return url;
  if (url.startsWith(from)) return to + url.slice(from.length);
  const u = new URL(url), f = new URL(from), t = new URL(to);
  return u.origin === f.origin ? t.origin + u.pathname + u.search : url;
}

let cache = null;
async function discover(cfg) {
  const base = cfg.internalUrl || cfg.issuer;
  if (cache && cache.base === base && Date.now() - cache.at < 5 * 60 * 1000) return cache.doc;
  const res = await fetch(`${base}/.well-known/openid-configuration`, { ...fetchOpts(cfg), signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`discovery HTTP ${res.status}`);
  const m = await res.json();
  const doc = {
    authorizationEndpoint: rebase(m.authorization_endpoint, cfg.internalUrl, cfg.issuer),
    tokenEndpoint: rebase(m.token_endpoint, cfg.issuer, base),
  };
  if (!doc.authorizationEndpoint || !doc.tokenEndpoint) throw new Error('discovery incompleta');
  cache = { base, at: Date.now(), doc };
  return doc;
}

const b64url = (buf) => buf.toString('base64url');

async function startLogin(cfg, redirectUri) {
  const d = await discover(cfg);
  const state = b64url(crypto.randomBytes(24));
  const nonce = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const url = new URL(d.authorizationEndpoint);
  url.search = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: redirectUri, scope: cfg.scope,
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
  }).toString();
  return { url: url.toString(), pending: { state, nonce, verifier, redirectUri } };
}

async function finishLogin(cfg, pending, code) {
  const d = await discover(cfg);
  const body = new URLSearchParams({
    grant_type: 'authorization_code', code, redirect_uri: pending.redirectUri,
    client_id: cfg.clientId, code_verifier: pending.verifier,
  });
  if (cfg.clientSecret) body.set('client_secret', cfg.clientSecret);
  const res = await fetch(d.tokenEndpoint, {
    method: 'POST', body, ...fetchOpts(cfg), signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`token HTTP ${res.status}`);
  const tok = await res.json();
  if (!tok.id_token) throw new Error('id_token mancante');
  // id_token ricevuto direttamente dal token endpoint su TLS, autenticandosi
  // come client: per OIDC Core 3.1.3.7 basta controllare iss, aud e nonce.
  const payload = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString('utf8'));
  const norm = (v) => String(v || '').replace(/\/+$/, '');
  if (![cfg.issuer, cfg.internalUrl].filter(Boolean).includes(norm(payload.iss))) throw new Error('issuer non valido');
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(cfg.clientId)) throw new Error('audience non valida');
  if (payload.nonce !== pending.nonce) throw new Error('nonce non valido');
  if (payload.exp && payload.exp * 1000 < Date.now() - 60000) throw new Error('token scaduto');
  if (!payload.sub) throw new Error('sub mancante');
  const username = String(payload.preferred_username || payload.email || payload.sub).slice(0, 64);
  // Emittente sempre quello pubblico: con OIDC_INTERNAL_URL il provider può
  // firmarsi con l'uno o con l'altro indirizzo, ma è lo stesso.
  return { iss: cfg.issuer, sub: String(payload.sub), username, displayName: payload.name || username,
    // Un'email che il provider dice non verificata non prova chi è l'utente.
    nameTrusted: !!payload.preferred_username || ![false, 'false'].includes(payload.email_verified) };
}

// Utente da SSO: si riconosce da emittente e sub (ADR 0015), mai dal nome, che
// nel provider si può cambiare. Al primo accesso si crea; un account SSO non
// ancora collegato a questo emittente si aggancia per nome, una volta sola.
// Un account locale con lo stesso nome non si eredita.
function syncOidcUser(cfg, { iss, sub, username, displayName, nameTrusted = true }) {
  let u = db.getUserByOidc(iss, sub);
  if (!u) {
    const clean = username.replace(/[^\w.@-]/g, '_');
    const same = db.getUserByUsername(clean);
    if (same && same.source !== 'oidc') throw new Error('Esiste già un account locale con questo nome');
    if (same && same.oidc_iss !== iss) {
      if (!nameTrusted) throw new Error('Email non verificata dal provider: account esistente non collegato');
      if (!same.is_active) throw new Error('Account disattivato');
      u = same;
    } else {
      if (!cfg.autoCreate) throw new Error('Utente non abilitato');
      let name = clean;
      for (let n = 2; db.getUserByUsername(name); n++) name = `${clean.slice(0, 60)}-${n}`;
      u = db.createUser({ username: name, displayName: String(displayName || '').replace(/[<>]/g, ''), source: 'oidc', isAdmin: db.countUsers() === 0 });
    }
    db.linkOidc(u.id, iss, sub);
  }
  if (!u.is_active) throw new Error('Account disattivato');
  db.touchLogin(u.id);
  return u;
}

// Anche per un nome che non esiste (o SSO, o disattivato) si calcola una
// password: altrimenti il tempo di risposta direbbe quali nomi ci sono.
const NOBODY = db.hashPassword(crypto.randomBytes(16).toString('hex'));
function localLogin(username, password) {
  const u = db.getUserByUsername(username);
  const local = !!u && u.source === 'local' && !!u.is_active && !!u.password_hash;
  if (!db.checkPassword(password, local ? u.password_hash : NOBODY) || !local) throw new Error('Credenziali non valide');
  db.touchLogin(u.id);
  return u;
}

module.exports = { oidcConfig, startLogin, finishLogin, syncOidcUser, localLogin };
