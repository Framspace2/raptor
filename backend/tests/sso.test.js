// Accesso SSO: l'account segue emittente e sub, non il nome (#163, ADR 0015).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-sso-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
const db = require('../db');
let server, base, idp, claims, app;
before(async () => {
  // Finto provider: accetta ogni codice e firma chi c'è in claims.
  let nonce;
  idp = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'), me = `http://127.0.0.1:${idp.address().port}`;
    if (u.pathname === '/auth') { nonce = u.searchParams.get('nonce'); return res.end('{}'); }
    res.setHeader('Content-Type', 'application/json');
    if (u.pathname === '/token') {
      const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      return res.end(JSON.stringify({ id_token: `${part({})}.${part({ iss: me, aud: 'raptor', nonce, ...claims })}.x` }));
    }
    res.end(JSON.stringify({ issuer: me, authorization_endpoint: `${me}/auth`, token_endpoint: `${me}/token` }));
  });
  await new Promise((r) => idp.listen(0, '127.0.0.1', r));
  Object.assign(process.env, { OIDC_ISSUER: `http://127.0.0.1:${idp.address().port}`, OIDC_CLIENT_ID: 'raptor', OIDC_CLIENT_SECRET: 's' });
  ({ app } = require('../server'));
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); idp.close(); fs.rmSync(dir, { recursive: true, force: true }); });
// Il giro completo del browser; torna l'utente entrato, o null.
async function entra(c) {
  claims = c;
  const a = await fetch(`${base}/auth/oidc`, { redirect: 'manual' });
  let cookie = a.headers.get('set-cookie').split(';')[0];
  const go = a.headers.get('location');
  await fetch(go);
  const b = await fetch(`${base}/auth/oidc/callback?code=x&state=${new URL(go).searchParams.get('state')}`, { redirect: 'manual', headers: { Cookie: cookie } });
  if (b.headers.get('location') !== '/') return null;
  cookie = (b.headers.get('set-cookie') || cookie).split(';')[0];
  const me = await (await fetch(`${base}/api/me`, { headers: { Cookie: cookie } })).json();
  return me.user || me;
}

test('chi prende il nome di un collega non entra nel suo account', async () => {
  const mario = await entra({ sub: 's-mario', preferred_username: 'mario', name: 'Mario' });
  assert.equal(mario.username, 'mario');
  const luca = await entra({ sub: 's-luca', preferred_username: 'luca' });
  const finto = await entra({ sub: 's-luca', preferred_username: 'mario' });
  assert.equal(finto.id, luca.id, 'resta nel suo');
  assert.equal((await entra({ sub: 's-mario', preferred_username: 'mario.rossi' })).id, mario.id, 'chi si rinomina ritrova il suo');
  const terzo = await entra({ sub: 's-terzo', preferred_username: 'mario' });
  assert.notEqual(terzo.id, mario.id);
  assert.equal(terzo.username, 'mario-2');
  assert.equal((await entra({ sub: 's-terzo', preferred_username: 'mario' })).id, terzo.id);
});

test('nomi che ripuliti coincidono restano due account', async () => {
  const a = await entra({ sub: 's-a', preferred_username: 'anna rossi' }), b = await entra({ sub: 's-b', preferred_username: "anna'rossi" });
  assert.equal(a.username, 'anna_rossi');
  assert.notEqual(a.id, b.id);
});

test('un account di prima si collega per nome una volta sola', async () => {
  const old = db.createUser({ username: 'vecchio@x.it', source: 'oidc' });
  assert.equal(await entra({ sub: 's-ladro', email: 'vecchio@x.it', email_verified: false }), null, 'email non verificata');
  assert.equal((await entra({ sub: 's-vecchio', email: 'vecchio@x.it', email_verified: true })).id, old.id);
  assert.notEqual((await entra({ sub: 's-altro', email: 'vecchio@x.it' })).id, old.id);
});

test('un account locale non si eredita, uno disattivato non entra né si collega', async () => {
  db.createUser({ username: 'locale', password: 'password-lunga' });
  assert.equal(await entra({ sub: 's-loc', preferred_username: 'locale' }), null);
  const off = db.createUser({ username: 'spento', source: 'oidc' });
  db.setUserActive(off.id, false);
  assert.equal(await entra({ sub: 's-off', preferred_username: 'spento' }), null);
  assert.equal(db.getUser(off.id).oidc_sub, null);
});
