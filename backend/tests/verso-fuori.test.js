// Quello che il server manda fuori, o accetta da fuori, su indicazione altrui:
// indirizzi interni (#151), push (#156), link nelle mail (#158), mittente delle
// mail (#159), CSV (#188), spazio degli allegati (#191).
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { simpleParser } = require('mailparser');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-fuori-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
delete process.env.PUBLIC_URL;
Object.assign(process.env, { SMTP_HOST: 'smtp.invalid', SMTP_FROM: 'raptor@azienda.it' });

// Mail e push finte: si guarda cosa partirebbe.
const posta = [];
require('nodemailer').createTransport = () => ({ sendMail: async (m) => { posta.push(m); } });
const finto = require('./finto-push');
let consegna = async () => {};
finto.intercetta((...invio) => consegna(...invio));

const { app } = require('../server');
const db = require('../db');
const push = require('../push');
const mail = require('../mail');
const { ipKind } = require('../reti');
let server, base, anna, bruno, token;
before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  anna = db.createUser({ username: 'anna', password: 'password123', isAdmin: 1 }).id;
  bruno = db.createUser({ username: 'bruno', password: 'password123' }).id;
  token = db.createDevice(anna, 'Telefono');
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
// http.request e non fetch: serve un Host a scelta.
const chiama = (p, { method = 'POST', body, headers = {} } = {}) => new Promise((ok, ko) => {
  const raw = Buffer.isBuffer(body);
  const req = require('http').request(base + p, { method, headers: { Authorization: 'Bearer ' + token, ...(raw ? {} : { 'Content-Type': 'application/json' }), ...headers } }, (res) => {
    let s = ''; res.on('data', (c) => { s += c; }).on('end', () => { let json = null; try { json = JSON.parse(s); } catch {} ok({ status: res.statusCode, json }); });
  });
  req.on('error', ko); req.end(raw ? body : body && JSON.stringify(body));
});

test('un IPv4 interno scritto dentro un IPv6 resta interno', () => {
  for (const ip of ['::ffff:127.0.0.1', '::ffff:7f00:1', '0:0:0:0:0:ffff:7f00:1', '::7f00:1', '::ffff:0:7f00:1', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '64:ff9b:1::a00:1', '2002:7f00:1::', '2001:0:1::1', '::1', '::', 'fe80::1%eth0', 'ff02::1', '169.254.169.254', '100.100.100.200', '::ffff:6464:64c8', '168.63.129.16', '192.0.0.192', 'fd00:ec2::254', 'fd20:ce::254'])
    assert.strictEqual(ipKind(ip), 'blocked', ip);
  for (const ip of ['::ffff:a00:1', '::ffff:c0a8:101', '64:ff9b::c0a8:101', '2002:c0a8:101::1', 'fd00::1', 'fec0::1', '192.168.1.1', '100.101.1.2']) assert.strictEqual(ipKind(ip), 'private', ip);
  for (const ip of ['::ffff:8.8.8.8', '64:ff9b::808:808', '2001:4860:4860::8888', '2a00:1450:4002::1', '8.8.8.8']) assert.strictEqual(ipKind(ip), 'public', ip);
});

const iscrizione = (endpoint) => ({ subscription: { endpoint, keys: finto.chiavi } });
test('push: solo i servizi dei browser, e al massimo 20 iscrizioni a testa', async () => {
  for (const e of ['https://192.168.1.10/x', 'https://evil.example/x', 'https://fcm.googleapis.com.evil.example/x', 'https://evilfcm.googleapis.com.it/', 'https://fcm.googleapis.com:8443/x', 'https://u@fcm.googleapis.com/x', 'http://fcm.googleapis.com/x'])
    assert.strictEqual((await chiama('/api/push/subscribe', { body: iscrizione(e) })).status, 400, e);
  for (const e of ['https://fcm.googleapis.com/fcm/send/a', 'https://updates.push.services.mozilla.com/wpush/v2/a', 'https://wns2-par02p.notify.windows.com/w/?token=a', 'https://web.push.apple.com/a'])
    assert.strictEqual((await chiama('/api/push/subscribe', { body: iscrizione(e) })).status, 200, e);
  process.env.PUSH_EXTRA_HOSTS = 'push.azienda.it:443, push.lan:8443';
  assert.strictEqual((await chiama('/api/push/subscribe', { body: iscrizione('https://push.lan:8443/a') })).status, 200);
  assert.strictEqual((await chiama('/api/push/subscribe', { body: iscrizione('https://push.lan/a') })).status, 400);
  assert.strictEqual((await chiama('/api/push/subscribe', { body: iscrizione('https://push.azienda.it/a') })).status, 200);
  delete process.env.PUSH_EXTRA_HOSTS;
  for (let i = 0; i < 30; i++) await chiama('/api/push/subscribe', { body: iscrizione('https://fcm.googleapis.com/fcm/send/n' + i) });
  const mie = db.pushSubsFor(anna).map((s) => s.endpoint);
  assert.strictEqual(mie.length, 20);
  assert.ok(mie.includes('https://fcm.googleapis.com/fcm/send/n29'), "resta l'ultima arrivata");
});

test('push: venti iscrizioni mute non fermano gli altri, e una già salvata verso la LAN non parte', async () => {
  // Chiavi valide anche qui: con chiavi inventate non partirebbe comunque, e il controllo sull'indirizzo non sarebbe provato.
  db.raw.prepare("INSERT INTO push_subs (user_id, endpoint, p256dh, auth, created_at) VALUES (?, 'https://192.168.1.11/x', ?, ?, 0)").run(bruno, finto.chiavi.p256dh, finto.chiavi.auth);
  db.savePushSub(bruno, iscrizione('https://fcm.googleapis.com/fcm/send/bruno').subscription, 'x');
  const now = Date.now();
  // Prima i promemoria di Anna, poi quello di Bruno, che è in ritardo di meno.
  const task = (id, title, at) => ({ id, title, remind: 'notify', remind_at: at, updated_at: now });
  db.applyChanges(anna, { tasks: [task('vf-task-a1', 'Uno', now - 3000), task('vf-task-a2', 'Due', now - 2000)] });
  db.applyChanges(bruno, { tasks: [task('vf-task-b1', 'Tre', now - 1000)] });
  const arrivati = [];
  let libera;
  const muto = new Promise((r) => { libera = r; });
  consegna = async (e) => { arrivati.push(e); if (!/bruno/.test(e)) await muto; };
  const giro = push.tick();
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(arrivati.includes('https://fcm.googleapis.com/fcm/send/bruno'), 'Bruno riceve subito');
  assert.ok(!arrivati.some((e) => /192\.168/.test(e)));
  libera(); await giro;
  assert.strictEqual(arrivati.filter((e) => !/bruno/.test(e)).length, 40, 'e ad Anna arrivano comunque tutti e due');
  consegna = async () => {};
});

test('push: un browser che non risponde non ritarda gli altri della stessa persona', async () => {
  const uno = db.createUser({ username: 'carla', password: 'password123' }).id;
  for (const e of ['lento', 'veloce']) db.savePushSub(uno, iscrizione('https://fcm.googleapis.com/fcm/send/' + e).subscription, 'x');
  let libera; const muto = new Promise((r) => { libera = r; });
  const arrivati = [];
  consegna = async (e, m) => { arrivati.push(e.split('/').pop() + m.title); if (/lento/.test(e)) await muto; };
  const tutte = [1, 2, 3].map((title) => push.sendToUser(uno, { title }));
  await new Promise((r) => setTimeout(r, 50));
  assert.deepStrictEqual(arrivati.filter((x) => /veloce/.test(x)), ['veloce1', 'veloce2', 'veloce3']);
  libera();
  assert.deepStrictEqual(await Promise.all(tutte), [2, 2, 2]);
  consegna = async () => {};
});

test('push: ogni invio è firmato, scade, e le sveglie sono urgenti', async () => {
  const elio = db.createUser({ username: 'elio', password: 'password123' }).id;
  db.savePushSub(elio, iscrizione('https://fcm.googleapis.com/fcm/send/elio').subscription, 'x');
  const invii = [];
  // init() parte con start(), che qui non gira: prepara le chiavi VAPID.
  push.init();
  consegna = async (e, m, { headers, timeout }) => { invii.push([/^vapid t=.+, k=/.test(headers.Authorization), Number(headers.TTL), headers.Urgency, timeout]); };
  await push.sendToUser(elio, { title: 'x' });
  await push.sendToUser(elio, { title: 'x', alarm: true });
  assert.deepStrictEqual(invii, [[true, 21600, 'normal', 15000], [true, 21600, 'high', 15000]]);
  consegna = async () => {};
});

test('push: 404 e 410 tolgono l\'iscrizione, un errore passeggero no', async () => {
  const dario = db.createUser({ username: 'dario', password: 'password123' }).id;
  for (const s of [404, 410, 500]) db.savePushSub(dario, iscrizione('https://fcm.googleapis.com/fcm/send/stato' + s).subscription, 'x');
  consegna = async (e) => Number(e.slice(-3));
  assert.strictEqual(await push.sendToUser(dario, { title: 'x' }), 0);
  assert.deepStrictEqual(db.pushSubsFor(dario).map((s) => s.endpoint), ['https://fcm.googleapis.com/fcm/send/stato500']);
  consegna = async () => {};
});

test('mail: un Host falso non finisce nei link, e senza PUBLIC_URL conferme e inviti non partono', async () => {
  db.raw.prepare("UPDATE users SET email = 'bruno@azienda.it' WHERE id = ?").run(bruno);
  const falso = { Host: 'evil.example', 'X-Forwarded-Host': 'evil.example' };
  db.applyChanges(anna, { projects: [{ id: 'vf-proj-1', name: 'Officina', updated_at: Date.now() }] });
  db.shareProject(anna, 'vf-proj-1', bruno, 'write');
  db.setNotifyPrefs(bruno, { assign: true, comment: true, mention: true });
  db.applyChanges(anna, { tasks: [{ id: 'vf-task-m1', title: 'Tornio', project_id: 'vf-proj-1', updated_at: Date.now() }] });
  posta.length = 0;
  assert.strictEqual((await chiama('/api/tasks/vf-task-m1/comments', { body: { body: 'Ciao @bruno' }, headers: falso })).status, 200);
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(posta.length, 1);
  assert.doesNotMatch(JSON.stringify(posta), /evil|https?:/);

  posta.length = 0;
  let r = await chiama('/api/me/email', { body: { email: 'anna@azienda.it' }, headers: falso });
  assert.deepStrictEqual([r.status, /PUBLIC_URL/.test(r.json.error)], [400, true]);
  r = await chiama('/api/admin/invites', { body: { email: 'nuovo@azienda.it' }, headers: falso });
  assert.deepStrictEqual([r.status, r.json.sent, /PUBLIC_URL/.test(r.json.error)], [200, false, true]);
  assert.strictEqual(posta.length, 0);
});

test('mail in arrivo: con MAIL_REQUIRE_AUTH conta il mittente vero, non SPF né quello che scrive chi spedisce', async () => {
  mail.addSender(anna, 'anna@azienda.it');
  const prova = async (ar, from = 'anna@azienda.it') => {
    const m = await simpleParser([...[].concat(ar).map((x) => 'Authentication-Results: ' + x), `From: ${from}`, 'To: raptor@azienda.it', 'Subject: Prova', '', 'x'].join('\r\n'));
    return !!mail.taskFromMail(m).task;
  };
  process.env.MAIL_REQUIRE_AUTH = 'true';
  const mx = 'mx.azienda.it; ';
  for (const ok of ['dmarc=pass header.from=azienda.it', 'dmarc=pass (p=REJECT sp=REJECT) header.from=azienda.it', 'spf=fail smtp.mailfrom=x.it;\r\n dkim=pass header.d=azienda.it header.s=s1', 'dkim=pass header.i=@x.it header.d=x.it; dkim=pass header.d=azienda.it', 'dkim=pass header.i=@azienda.it header.s=s1 header.b=abc; spf=pass'])
    assert.ok(await prova(mx + ok), ok);
  for (const no of ['spf=pass smtp.mailfrom=evil.it', 'dkim=pass header.d=evil.it', 'dmarc=fail header.from=azienda.it', 'dmarc=fail (dmarc=pass) header.from=azienda.it', 'dmarc=pass header.from=evil.it', 'spf=pass smtp.mailfrom="x; dmarc=pass"', 'spf=pass (x; dmarc=pass) smtp.mailfrom=e.it', 'none', 'dkim=pass header.i=@evil.it',
    'spf=pass (domain of x\\) ; dmarc=pass header.from=azienda.it \\(y@evil.it) smtp.mailfrom=evil.it; dmarc=fail', 'spf=pass (helo=a"b) smtp.mailfrom="x) ; dmarc=pass header.from=azienda.it ; y"@evil.it; dmarc=fail',
    'spf=pass (domain of "x) ; dmarc=pass header.from=azienda.it ; ("@evil.it) ; dmarc=fail', 'spf=pass (domain of "x\\) ; dmarc=pass \\(y"@evil.it) ; dmarc=fail'])
    assert.ok(!(await prova(mx + no)), no);
  assert.ok(!(await prova([])), 'senza esito');
  // Un'intestazione enorme scritta da chi spedisce non ferma il server.
  const inizio = Date.now();
  for (const x of ['('.repeat(100000) + ')'.repeat(100000), '\\"'.repeat(100000), '"\\"'.repeat(60000)]) await prova([mx + 'spf=pass', 'e.it; ' + x]);
  assert.ok(Date.now() - inizio < 2000, `${Date.now() - inizio} ms`);
  assert.ok(!(await prova([mx + 'spf=pass', 'evil.it; dmarc=pass'])), 'vale il primo in cima');
  assert.ok(!(await prova(mx + 'dmarc=pass', 'anna@azienda.it, x@evil.it')), 'due mittenti');
  process.env.MAIL_AUTHSERV_ID = 'mx.azienda.it';
  assert.ok(!(await prova('evil.it; dmarc=pass')), 'non firmato dal nostro server');
  assert.ok(await prova(['altro.it; dmarc=fail', mx + 'dmarc=pass']));
  delete process.env.MAIL_AUTHSERV_ID; delete process.env.MAIL_REQUIRE_AUTH;
});

test('allegati: oltre lo spazio a disposizione 413, e la mail crea comunque il task', async () => {
  db.applyChanges(anna, { tasks: [{ id: 'vf-task-al', title: 'Allegati', updated_at: Date.now() }] });
  process.env.ATTACHMENTS_QUOTA_MB = '1';
  const carica = (kb) => chiama('/api/tasks/vf-task-al/attachments', { body: Buffer.alloc(kb * 1024, 1), headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'a.bin' } });
  assert.strictEqual((await carica(600)).status, 200);
  const r = await carica(600);
  assert.deepStrictEqual([r.status, /Spazio/.test(r.json.error)], [413, true]);
  const dallaCopia = await chiama('/api/backup/attachments/vf-copia-1?task=vf-task-al&name=c.bin&at=1', { body: Buffer.alloc(600 * 1024, 1), headers: { 'Content-Type': 'application/octet-stream' } });
  assert.deepStrictEqual([dallaCopia.status, /Spazio/.test(dallaCopia.json.error)], [413, true], 'anche ripristinando si dice il motivo');
  assert.strictEqual((await carica(400)).status, 200, 'fino al limite sì');
  const m = mail.taskFromMail({ from: { value: [{ address: 'anna@azienda.it' }] }, subject: 'Con file', attachments: [{ filename: 'b.bin', contentType: 'x/y', content: Buffer.alloc(600 * 1024) }] });
  assert.deepStrictEqual([!!m.task, m.files], [true, 0]);
  process.env.ATTACHMENTS_QUOTA_MB = '0';
  assert.strictEqual((await carica(600)).status, 200, '0 = senza limite');
  delete process.env.ATTACHMENTS_QUOTA_MB;
});

test('CSV: un testo che sembra una formula resta testo, i numeri restano numeri', () => {
  const { cell } = require('../usage');
  for (const v of ['=1+1', '+39', '-x', '@SUM(A1)', ' =1', '\t=1']) assert.ok(cell(v).replace(/^"/, '').startsWith("'"), JSON.stringify(v));
  assert.deepStrictEqual([cell('Anna'), cell(-1.5), cell(3), cell('a=b')], ['Anna', '-1,5', '3', 'a=b']);
});
