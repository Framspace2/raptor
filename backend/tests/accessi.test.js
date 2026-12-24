// Password cambiata: sessioni, dispositivi, chiavi API e push di prima non
// valgono più (#162). Uscire dall'app revoca il suo token (#192).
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
