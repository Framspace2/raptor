// Task via email: chi registra un indirizzo deve dimostrare che è suo, se il
// server può spedire. Senza posta in uscita l'indirizzo vale subito, come prima.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-mittenti-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'),
  PUBLIC_URL: 'https://raptor.example', SMTP_HOST: 'smtp.invalid', SMTP_FROM: 'raptor@azienda.it' });
const posta = [];
let guasto = false;
require('nodemailer').createTransport = () => ({ sendMail: async (m) => { if (guasto) throw new Error('rifiutata'); posta.push(m); } });

const { app } = require('../server');
const db = require('../db');
const mail = require('../mail');
let server, base;
const token = {}, id = {};
before(async () => {
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const nome of ['anna', 'bruno', 'carla', 'dario']) {
    id[nome] = db.createUser({ username: nome, password: 'password-lunga', displayName: nome === 'anna' ? 'Anna & figli' : null }).id;
    token[nome] = db.createDevice(id[nome], 'Telefono');
  }
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
const chiama = async (chi, p, { method = 'GET', body } = {}) => {
  const r = await fetch(base + p, { method, headers: { Authorization: 'Bearer ' + token[chi], 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => null) };
};
const registra = (chi, address) => chiama(chi, '/api/mail/senders', { method: 'POST', body: { address } });
const scrive = (address) => mail.taskFromMail({ from: { value: [{ address }] }, subject: 'Prova', text: '' });
// 200 confermato, 410 scaduto o già usato.
const conferma = async (url) => (await fetch(base + url, { method: 'POST' })).status;
const link = () => new URL(posta.at(-1).text.match(/https:\S+/)[0]).pathname;

test('un indirizzo vale solo dopo la conferma, e la mail dice di chi saranno i task', async () => {
  let r = await registra('anna', 'Capo@Azienda.it');
  assert.deepEqual(r.json, { senders: [], pending: ['capo@azienda.it'] });
  assert.equal(posta.length, 1);
  assert.equal(posta[0].to, 'capo@azienda.it');
  assert.match(posta[0].text, /diventeranno task di Anna & figli/);
  assert.match(posta[0].html, /Anna &amp; figli/);
  assert.ok(scrive('capo@azienda.it').skipped);
  // Nel database c'è solo l'hash del codice.
  const codice = link().split('/').pop();
  assert.equal(db.raw.prepare('SELECT COUNT(*) n FROM settings WHERE key LIKE ? OR value LIKE ?').get(`%${codice}%`, `%${codice}%`).n, 0);

  // Un filtro antispam che apre il link non conferma al posto della persona.
  for (const method of ['HEAD', 'GET']) assert.equal((await fetch(base + link(), { method })).status, 200);
  assert.deepEqual(mail.senders(id.anna), []);
  assert.equal(await conferma(link()), 200);
  assert.ok(scrive('capo@azienda.it').task);
  assert.deepEqual((await chiama('anna', '/api/mail')).json.senders, ['capo@azienda.it']);
  assert.equal(await conferma(link()), 410); // una volta sola
  // Già suo: niente mail in più. Di un altro: no.
  assert.deepEqual((await registra('anna', 'capo@azienda.it')).json, { senders: ['capo@azienda.it'], pending: [] });
  assert.equal(posta.length, 1);
  assert.equal((await registra('bruno', 'capo@azienda.it')).status, 400);
});

test('in due sullo stesso indirizzo: lo ottiene chi lo conferma', async () => {
  await registra('anna', 'conteso@azienda.it');
  const diAnna = link();
  await registra('bruno', 'conteso@azienda.it');
  assert.equal(await conferma(link()), 200);
  assert.equal(await conferma(diAnna), 410);
  assert.deepEqual(mail.senders(id.bruno), ['conteso@azienda.it']);
  assert.deepEqual(mail.pendingSenders(id.anna), []);
});

test('scaduto, tolto, o di un utente disattivato: il link non vale più', async () => {
  await registra('carla', 'uno@azienda.it');
  db.raw.prepare("UPDATE settings SET value = json_set(value, '$.until', 1) WHERE key LIKE 'mail-attesa:%'").run();
  assert.equal(await conferma(link()), 410);
  await registra('carla', 'due@azienda.it');
  assert.deepEqual((await chiama('carla', '/api/mail/senders/due%40azienda.it', { method: 'DELETE' })).json, { senders: [], pending: [] });
  assert.equal(await conferma(link()), 410);
  await registra('carla', 'tre@azienda.it');
  db.raw.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(id.carla);
  assert.equal(await conferma(link()), 410);
  assert.deepEqual(mail.senders(id.carla), []);
});

test('mail non partita: si dice, e l\'indirizzo non resta in attesa; oltre 5 all\'ora ci si ferma', async () => {
  guasto = true;
  const r = await registra('dario', 'x@azienda.it');
  guasto = false;
  assert.deepEqual([r.status, mail.pendingSenders(id.dario)], [502, []]);
  const esiti = [];
  for (let i = 0; i < 6; i++) esiti.push((await registra('dario', `y${i}@azienda.it`)).status);
  assert.deepEqual(esiti, [200, 200, 200, 200, 200, 429]);
});

test('senza posta in uscita l\'indirizzo vale subito, senza limiti', async () => {
  const { SMTP_HOST } = process.env;
  delete process.env.SMTP_HOST;
  try { for (let i = 0; i < 7; i++) assert.equal((await registra('dario', `z${i}@azienda.it`)).status, 200); } finally { process.env.SMTP_HOST = SMTP_HOST; }
  assert.equal(mail.senders(id.dario).length, 7);
});
