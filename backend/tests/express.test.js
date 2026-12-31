// Quello che è cambiato con Express 5 (#271): senza corpo req.body sarebbe undefined, e sendFile
// rifiuta i percorsi che passano da una cartella nascosta.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const radice = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-express-'));
const dir = path.join(radice, '.nascosta');
fs.mkdirSync(dir);
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const db = require('../db');
let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(radice, { recursive: true, force: true }); });

test('una richiesta senza corpo ha una risposta chiara, non un errore del server', async () => {
  const chiama = async (method, p, token) => {
    const r = await fetch(base + p, { method, headers: token ? { Authorization: 'Bearer ' + token } : {} });
    return [r.status, await r.json()];
  };
  assert.equal((await chiama('POST', '/api/setup'))[0], 400);
  const anna = db.createUser({ username: 'anna', password: 'password123', isAdmin: 1 }).id;
  const token = db.createDevice(anna, 'Telefono');
  assert.equal((await chiama('POST', '/api/login'))[0], 401);
  assert.equal((await chiama('POST', '/api/devices/login'))[0], 401);
  const [stato, { error }] = await chiama('POST', '/api/me/password', token);
  assert.deepEqual([stato, error], [400, 'Password attuale errata']);
  assert.equal((await chiama('POST', '/api/devices', token))[0], 200);
  assert.equal((await chiama('POST', '/api/sync', token))[0], 200);
  assert.equal((await chiama('POST', '/api/admin/users', token))[0], 400);
  assert.equal((await chiama('POST', '/api/widget', token))[0], 400);
});

test('un allegato si scarica anche se i dati stanno sotto una cartella nascosta', async () => {
  const anna = db.getUserByUsername('anna').id, token = db.createDevice(anna, 'PC');
  db.applyChanges(anna, { tasks: [{ id: 'express-task-1', title: 'Con allegato', updated_at: Date.now() }] });
  const a = db.addAttachment(anna, 'express-task-1', { name: 'nota.txt', mime: 'text/plain', data: Buffer.from('ciao') });
  const r = await fetch(`${base}/api/attachments/${a.id}`, { headers: { Authorization: 'Bearer ' + token } });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'ciao');
});
