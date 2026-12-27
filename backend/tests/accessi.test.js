// Password cambiata: sessioni, dispositivi, chiavi API e push di prima non
// valgono più (#162). Uscire dall'app revoca il suo token (#192). Un utente
// eliminato non lascia accessi aperti, e chi non è entrato non pesa sul server.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-accessi-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

async function chiama(p, { method, body, token, cookie } = {}) {
  const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get('set-cookie')?.split(';')[0] };
}
const entra = async (username, password) => (await chiama('/api/login', { body: { username, password } })).cookie;
const stato = async (x) => (await chiama('/api/me', x)).status;
const VECCHIA = 'password-vecchia', NUOVA = 'password-nuova';
let anna, bruno;

function accessi(id) {
  const token = db.createDevice(id, 'Telefono');
  const chiave = db.createApiKey(id, { name: 'script', scope: 'read' });
  db.raw.prepare("INSERT INTO push_subs (user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, 'x', 'x', 0)").run(id, 'https://push.invalid/' + Math.random());
  return { token, chiave: chiave.token || chiave.key || chiave };
}
const push = (id) => db.raw.prepare('SELECT count(*) n FROM push_subs WHERE user_id = ?').get(id).n;

test('cambio della propria password: resta solo la sessione di chi la cambia, con un codice nuovo', async () => {
  anna = db.createUser({ username: 'anna', password: VECCHIA, isAdmin: 1 }).id;
  bruno = db.createUser({ username: 'bruno', password: VECCHIA }).id;
  const [qui, altrove, diBruno] = [await entra('anna', VECCHIA), await entra('anna', VECCHIA), await entra('bruno', VECCHIA)];
  const { token, chiave } = accessi(anna);
  assert.equal((await chiama('/api/v1/tasks', { token: chiave })).status, 200);
  // rifiutata: non cambia nulla
  assert.equal((await chiama('/api/me/password', { cookie: qui, body: { current: VECCHIA, password: 'corta' } })).status, 400);
  assert.deepEqual([await stato({ cookie: altrove }), await stato({ token })], [200, 200]);
  const r = await chiama('/api/me/password', { cookie: qui, body: { current: VECCHIA, password: NUOVA } });
  assert.deepEqual([r.status, r.json.revoked], [200, { devices: 1, keys: 1, push: 1, sessions: 2 }]);
  assert.equal(await stato({ cookie: r.cookie }), 200);
  assert.deepEqual([await stato({ cookie: qui }), await stato({ cookie: altrove }), await stato({ token })], [401, 401, 401]);
  assert.equal((await chiama('/api/v1/tasks', { token: chiave })).status, 401);
  assert.equal(await stato({ cookie: diBruno }), 200);
});

test('cambio dall’app: resta collegato solo quel telefono', async () => {
  const qui = db.createDevice(anna, 'Questo'), altro = db.createDevice(anna, 'Altro');
  const web = await entra('anna', NUOVA);
  assert.equal((await chiama('/api/me/password', { token: qui, body: { current: NUOVA, password: VECCHIA } })).status, 200);
  assert.deepEqual([await stato({ token: qui }), await stato({ token: altro }), await stato({ cookie: web })], [200, 401, 401]);
});

test('reset dell’amministratore: l’utente resta fuori da tutto, l’amministratore no', async () => {
  const admin = await entra('anna', VECCHIA), diBruno = await entra('bruno', VECCHIA);
  const { token } = accessi(bruno);
  assert.equal((await chiama(`/api/admin/users/${bruno}/password`, { cookie: admin, body: { password: NUOVA } })).status, 200);
  assert.deepEqual([await stato({ cookie: diBruno }), await stato({ token }), push(bruno), await stato({ cookie: admin })], [401, 401, 0, 200]);
  assert.ok(await entra('bruno', NUOVA));
});

test('uscire dall’app revoca solo il suo token', async () => {
  const [a, b] = [db.createDevice(bruno, 'A'), db.createDevice(bruno, 'B')];
  assert.equal((await chiama('/api/logout', { token: a, body: {} })).status, 200);
  assert.deepEqual([await stato({ token: a }), await stato({ token: b })], [401, 200]);
});

test('una richiesta già aperta non sopravvive al cambio password', async () => {
  const token = db.createDevice(bruno, 'Rubato');
  const corpo = JSON.stringify({ name: 'nuovo' });
  const req = http.request(base + '/api/devices', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Content-Length': corpo.length } });
  const risposta = new Promise((ok, no) => { req.on('response', (r) => { r.resume(); ok(r.statusCode); }); req.on('error', no); });
  req.write(corpo.slice(0, 5));
  await new Promise((r) => setTimeout(r, 100));
  const cookie = await entra('bruno', NUOVA);
  assert.equal((await chiama('/api/me/password', { cookie, body: { current: NUOVA, password: VECCHIA } })).status, 200);
  req.end(corpo.slice(5));
  assert.equal(await risposta, 401);
  assert.equal(db.listDevices(bruno).length, 0);
});

test('una sessione riscritta dopo la revoca non torna valida', async () => {
  const cookie = await entra('bruno', VECCHIA);
  const s = new (require('better-sqlite3'))(path.join(dir, 'sessions.db'));
  const prima = s.prepare("SELECT * FROM sessions WHERE json_extract(sess, '$.userId') = ?").all(bruno);
  const admin = await entra('anna', VECCHIA);
  await chiama(`/api/admin/users/${bruno}/password`, { cookie: admin, body: { password: NUOVA } });
  for (const r of prima) s.prepare('INSERT OR REPLACE INTO sessions (sid, expired, sess) VALUES (?, ?, ?)').run(r.sid, r.expired, r.sess);
  s.close();
  assert.equal(await stato({ cookie }), 401);
});

test('il link .ics smette di funzionare; disattivare e riattivare non riapre gli accessi', async () => {
  const ics = db.createCalendarToken(bruno);
  assert.equal((await fetch(`${base}/cal/${ics}.ics`)).status, 200);
  const cookie = await entra('bruno', NUOVA), token = db.createDevice(bruno, 'Telefono'), admin = await entra('anna', VECCHIA);
  for (const active of [false, true]) assert.equal((await chiama(`/api/admin/users/${bruno}/active`, { cookie: admin, body: { active } })).status, 200);
  assert.deepEqual([await stato({ cookie }), await stato({ token })], [401, 401]);
  assert.notEqual((await fetch(`${base}/cal/${ics}.ics`)).status, 200);
  assert.equal(await stato({ cookie: await entra('bruno', NUOVA) }), 200);
});

test('utente eliminato: la sua sessione non diventa quella del prossimo utente creato', async () => {
  const carla = db.createUser({ username: 'carla', password: VECCHIA }).id;
  const cookie = await entra('carla', VECCHIA), admin = await entra('anna', VECCHIA);
  assert.equal(await stato({ cookie }), 200);
  assert.equal((await chiama(`/api/admin/users/${carla}`, { method: 'DELETE', cookie: admin })).status, 200);
  const dario = db.createUser({ username: 'dario', password: VECCHIA }).id;
  assert.equal(await stato({ cookie }), 401);
  assert.notEqual(dario, carla, 'un id già usato non torna');
});

test('le sessioni di utenti che non ci sono più si chiudono, le altre restano', async () => {
  const cookie = await entra('anna', VECCHIA);
  const s = new (require('better-sqlite3'))(path.join(dir, 'sessions.db'));
  const metti = s.prepare('INSERT INTO sessions (sid, expired, sess) VALUES (?, ?, ?)');
  metti.run('orfana', Date.now() + 1e6, JSON.stringify({ userId: 9999 }));
  metti.run('sso-a-meta', Date.now() + 1e6, JSON.stringify({ oidc: { state: 'x' } }));
  metti.run('rovinata', Date.now() + 1e6, '{');
  const Store = require('../session-store')(require('express-session'));
  assert.equal(new Store({ dir }).destroyMissing(db.listUsers().map((u) => u.id)), 1);
  const ci = s.prepare('SELECT 1 FROM sessions WHERE sid = ?');
  assert.deepEqual(['orfana', 'sso-a-meta', 'rovinata'].map((x) => !!ci.get(x)), [false, true, true]);
  s.close();
  assert.equal(await stato({ cookie }), 200);
});

test('accesso con un nome che non esiste, disattivato o SSO: stesso lavoro e stessa risposta', async (t) => {
  db.setUserActive(db.createUser({ username: 'spento', password: VECCHIA }).id, false);
  db.createUser({ username: 'sso', source: 'oidc' });
  const conta = t.mock.method(db, 'checkPassword');
  for (const username of ['nessuno', 'spento', 'sso', 'anna']) {
    const prima = conta.mock.callCount();
    const r = await chiama('/api/login', { body: { username, password: 'sbagliata' } });
    assert.deepEqual([username, r.status, r.json.error, conta.mock.callCount() - prima], [username, 401, 'Credenziali non valide', 1]);
    assert.match(conta.mock.calls.at(-1).arguments[1], /^scrypt\$/, username);
  }
  assert.equal((await chiama('/api/login', { body: { username: 'spento', password: VECCHIA } })).status, 401);
});

test('chi non è entrato non può mandare corpi enormi, e gli si chiede di entrare; chi è entrato sì', async () => {
  const body = { since: 1, tasks: [], nota: 'x'.repeat(300 * 1024) };
  // 401 come per ogni sessione scaduta: con 413 l'app non tornerebbe alla pagina di accesso.
  assert.equal((await chiama('/api/sync', { body })).status, 401);
  assert.equal((await chiama('/api/login', { body: { username: 'anna', password: 'x'.repeat(300 * 1024) } })).status, 413);
  assert.equal((await chiama('/api/sync', { body, cookie: await entra('anna', VECCHIA) })).status, 200);
  assert.equal((await chiama('/api/sync', { body, token: db.createDevice(anna, 'Telefono') })).status, 200);
});

test('le pagine fanno girare solo gli script di Raptor', async () => {
  const cookie = await entra('anna', VECCHIA);
  const pub = path.join(__dirname, '../public');
  for (const f of fs.readdirSync(pub).filter((x) => x.endsWith('.html'))) {
    const res = await fetch(`${base}/${f}`, { headers: { Cookie: cookie } });
    const csp = res.headers.get('content-security-policy'), html = await res.text();
    const scritti = /script-src ([^;]+)/.exec(csp)[1];
    assert.doesNotMatch(scritti, /unsafe|\*|https?:/, f);
    for (const [, attr, code] of html.matchAll(/<script([^>]*)>([\s\S]*?)<\/script>/g)) {
      if (attr) assert.match(attr, /^ src="js\/[\w-]+\.js"$/, f);
      else assert.ok(scritti.includes(`'sha256-${require('crypto').createHash('sha256').update(code).digest('base64')}'`), `${f}: script senza impronta`);
    }
    assert.doesNotMatch(html, /<[^>]+\son[a-z]+\s*=/i, `${f}: gestore scritto nell'HTML, la CSP lo blocca`);
  }
  assert.match((await fetch(`${base}/healthz`)).headers.get('content-security-policy'), /^script-src 'self';/);
});
