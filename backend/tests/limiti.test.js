// Limiti di richieste per indirizzo: con IPv6 conta la rete, non il singolo
// indirizzo, che chi ne ha una cambia quando vuole (#272).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-limiti-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.TRUST_PROXY = '1'; // l'indirizzo arriva da X-Forwarded-For
const avvisi = [];
for (const k of ['warn', 'error']) { const vero = console[k]; console[k] = (...a) => { if (/ERR_ERL|express-rate-limit/.test(a.map(String).join(' '))) avvisi.push(a.map(String).join(' ')); else vero(...a); }; }

const { app } = require('../server');
require('../db').createUser({ username: 'anna', password: 'password-lunga' });
let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const entra = async (ip, password = 'sbagliata') => (await fetch(`${base}/api/login`, { method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ username: 'anna', password }) })).status;
const link = async (ip) => (await fetch(`${base}/api/link`, { headers: { 'X-Forwarded-For': ip, 'X-Link': 'inventato' } })).status;
const volte = async (n, fn) => { const out = []; for (let i = 0; i < n; i++) out.push(await fn(i)); return out; };

test('accesso: due indirizzi della stessa rete /56 consumano lo stesso limite', async () => {
  assert.deepEqual(new Set(await volte(10, (i) => entra(`2001:db8:1:1${i}::${i + 1}`))), new Set([401]));
  assert.equal(await entra('2001:db8:1:1f::99', 'password-lunga'), 429);
  assert.equal(await entra('2001:db8:1:200::1', 'password-lunga'), 200, 'un’altra rete');
});

test('link condivisi: lo stesso, sui codici sbagliati', async () => {
  assert.deepEqual(new Set(await volte(20, (i) => link(`2001:db8:2:1${i % 10}::${i + 1}`))), new Set([404]));
  assert.equal(await link('2001:db8:2:1a::1'), 429);
  assert.equal(await link('2001:db8:2:200::1'), 404, 'un’altra rete');
});

test('con IPv4 ogni indirizzo conta per sé, anche scritto come IPv6', async () => {
  await volte(9, () => entra('192.0.2.1'));
  assert.equal(await entra('::ffff:192.0.2.1'), 401);
  assert.equal(await entra('192.0.2.1', 'password-lunga'), 429);
  assert.equal(await entra('192.0.2.2', 'password-lunga'), 200);
});

test('la libreria non ha niente da segnalare', () => assert.deepEqual(avvisi, []));
