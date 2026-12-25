// Posta in uscita e in arrivo contro un server SMTP finto su 127.0.0.1: le
// mail spedite da mailer.js si rileggono con mailparser, come fa mail.js.
const { test, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-posta-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.TZ = 'Europe/Rome';

const nodemailer = require('nodemailer');
const { simpleParser } = require('mailparser');
const db = require('../db');
const mail = require('../mail');
const mailer = require('../mailer');
const digest = require('../digest');

execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
  '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem')], { stdio: 'ignore' });
const cert = { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) };

// Con STARTTLS, e AUTH solo dopo, come un server vero sulla 587.
const ricevute = [];
function sessione(socket, cifrata) {
  let resto = '', dati = null, m = { cifrata, a: [] };
  const di = (r) => socket.write(r + '\r\n');
  const comando = (riga) => {
    if (/^EHLO/i.test(riga)) di(cifrata ? '250-finto\r\n250 AUTH PLAIN' : '250-finto\r\n250 STARTTLS');
    else if (/^STARTTLS/i.test(riga)) {
      socket.removeAllListeners('data');
      di('220 pronto');
      sessione(new tls.TLSSocket(socket, { isServer: true, ...cert }), true);
    } else if (/^AUTH PLAIN /i.test(riga)) { m.auth = Buffer.from(riga.slice(11), 'base64').toString().split('\0').slice(1); di('235 ok'); }
    else if (/^MAIL FROM:/i.test(riga)) { m.da = riga.match(/<(.*?)>/)[1]; di('250 ok'); }
    else if (/^RCPT TO:/i.test(riga)) { m.a.push(riga.match(/<(.*?)>/)[1]); di('250 ok'); }
    else if (/^DATA/i.test(riga)) { dati = []; di('354 avanti'); }
    else if (/^QUIT/i.test(riga)) { di('221 ciao'); socket.end(); }
    else di('250 ok');
  };
  socket.on('error', () => {});
  socket.on('data', (pezzo) => {
    resto += pezzo.toString('latin1');
    for (let i; (i = resto.indexOf('\r\n')) >= 0;) {
      const riga = resto.slice(0, i);
      resto = resto.slice(i + 2);
      if (!dati) comando(riga);
      else if (riga !== '.') dati.push(riga.replace(/^\./, ''));
      else {
        ricevute.push({ ...m, sorgente: Buffer.from(dati.join('\r\n'), 'latin1') });
        dati = null; m = { ...m, a: [] };
        di('250 presa');
      }
    }
  });
}
const server = net.createServer((s) => { sessione(s, false); s.write('220 finto ESMTP\r\n'); });
const pronto = new Promise((ok) => server.listen(0, '127.0.0.1', ok));
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

beforeEach(async () => {
  await pronto;
  ricevute.length = 0;
  Object.assign(process.env, { SMTP_HOST: '127.0.0.1', SMTP_PORT: String(server.address().port), SMTP_TLS: 'false',
    SMTP_USER: 'raptor', SMTP_PASS: 'segreta', SMTP_FROM: 'Raptor <raptor@example.com>', SMTP_TLS_REJECT_UNAUTHORIZED: 'false' });
});

test('mail in uscita: invito, conferma e notifica arrivano con STARTTLS e autenticazione', async () => {
  await mailer.sendInvite('anna@example.com', { url: 'https://r.example.com/?a=1&b=2', by: 'Niccolò <N>', org: 'Società' });
  await mailer.sendVerify('anna@example.com', { url: 'https://r.example.com/v', org: '' });
  await mailer.sendNotice('anna@example.com', { subject: 'Task assegnato', text: 'Perché no?\n.punto a inizio riga', url: 'https://r.example.com/', org: 'Società' });
  assert.equal(ricevute.length, 3);
  for (const m of ricevute) {
    assert.deepEqual([m.cifrata, m.auth, m.da, m.a], [true, ['raptor', 'segreta'], 'raptor@example.com', ['anna@example.com']]);
  }
  const [invito, conferma, notifica] = await Promise.all(ricevute.map((m) => simpleParser(m.sorgente)));
  assert.equal(invito.from.text, '"Raptor" <raptor@example.com>');
  assert.equal(invito.subject, 'Invito su Raptor di Società');
  assert.match(invito.text, /^Niccolò <N> ti invita/);
  assert.match(invito.html, /Niccolò &lt;N&gt;.*href="https:\/\/r\.example\.com\/\?a=1&amp;b=2"/);
  assert.equal(conferma.subject, "Conferma l'indirizzo per Raptor");
  assert.equal(notifica.subject, 'Task assegnato · Raptor · Società');
  assert.match(notifica.text, /Perché no\?\n\.punto a inizio riga/);
});

test('mail in uscita: riepilogo del mattino', async () => {
  const u = db.createUser({ username: 'riepilogo', password: 'password-lunga' });
  db.raw.prepare("UPDATE users SET email = 'riepilogo@example.com', notify = '{\"digest\":true}' WHERE id = ?").run(u.id);
  db.applyChanges(u.id, { tasks: [{ id: 'posta-t1', title: 'Chiama Mario', due_date: '2026-12-10', updated_at: Date.now() }] });
  assert.equal(await digest.run(db, mailer, '', new Date(2026, 11, 10, 12, 0)), 1);
  assert.deepEqual(ricevute[0].a, ['riepilogo@example.com']);
  assert.match((await simpleParser(ricevute[0].sorgente)).text, /Oggi \(1\)\n• Chiama Mario/);
});

test('mail in uscita: certificato non valido e mittente malformato danno errore', async () => {
  process.env.SMTP_TLS_REJECT_UNAUTHORIZED = 'true';
  await assert.rejects(mailer.sendVerify('anna@example.com', { url: 'x' }), /self-signed certificate/);
  process.env.SMTP_TLS_REJECT_UNAUTHORIZED = 'false';
  process.env.SMTP_FROM = 'raptor';
  await assert.rejects(mailer.sendVerify('anna@example.com', { url: 'x' }), { code: 'EENVELOPE' });
  assert.equal(ricevute.length, 0);
});

test('avvio: il mittente si controlla come fa nodemailer', async () => {
  for (const from of ['raptor@example.com', 'Raptor <raptor@example.com>', '"Raptor @ Casa" <raptor@example.com>', 'Raptor di Acme, Inc. <raptor@example.com>', 'raptor@localhost']) {
    process.env.SMTP_FROM = from;
    assert.equal(await mailer.senderError(), null, from);
  }
  for (const from of ['Raptor @ Casa <raptor@example.com>', '"Raptor <raptor@example.com>"', 'raptor@example.com Raptor', 'raptor']) {
    process.env.SMTP_FROM = from;
    const e = await mailer.senderError();
    assert.ok(e.startsWith(`SMTP_FROM non è un mittente valido: ${from} (`), e);
    assert.match(e, /per esempio: SMTP_FROM=Raptor <raptor@example\.com>$/);
  }
  process.env.SMTP_FROM = '';
  assert.match(await mailer.senderError(), /^SMTP_FROM è vuoto e SMTP_USER, usato al suo posto, non è un indirizzo: raptor \(/);
  process.env.SMTP_USER = 'raptor@example.com';
  assert.equal(await mailer.senderError(), null);
  process.env.SMTP_FROM = 'raptor';
  process.env.SMTP_HOST = '';
  assert.equal(await mailer.senderError(), null); // posta spenta
  assert.equal(ricevute.length, 0);
});

// Manda una mail al server finto e la rilegge come fa poll() in mail.js.
async function arriva(messaggio) {
  const t = nodemailer.createTransport({ host: '127.0.0.1', port: server.address().port, tls: { rejectUnauthorized: false } });
  await t.sendMail({ from: 'Marta <marta@example.com>', to: 'raptor@example.com', ...messaggio });
  return mail.taskFromMail(await simpleParser(ricevute.at(-1).sorgente));
}

test('mail in arrivo: oggetto, testo e allegati diventano un task', async () => {
  const u = db.createUser({ username: 'marta', password: 'password-lunga' });
  mail.addSender(u.id, 'marta@example.com');
  const pdf = Buffer.from(Array.from({ length: 3000 }, (_, i) => i % 256));
  const r = await arriva({ subject: 'Fwd: domani alle 9 chiama Niccolò p1', text: 'Così è più chiaro.\n\n> citato\n-- \nfirma',
    attachments: [{ filename: 'offerta è pronta.pdf', contentType: 'application/pdf', content: pdf }, { filename: 'note.txt', content: 'ciao' }] });
  assert.equal(r.task.title, 'Chiama Niccolò');
  assert.equal(r.task.due_time, '09:00');
  assert.equal(r.task.notes, 'Così è più chiaro.');
  assert.equal(r.files, 2);
  const files = db.listAttachments(r.task.id);
  assert.deepEqual(files.map((f) => f.name).sort(), ['note.txt', 'offerta è pronta.pdf']);
  const id = files.find((f) => f.name.endsWith('.pdf')).id;
  assert.ok(pdf.equals(fs.readFileSync(path.join(dir, 'attachments', id))));
  assert.match((await arriva({ from: 'altro@example.com', subject: 'x', text: 'x' })).skipped, /non registrato/);
  const { task } = await arriva({ subject: 'il 15 di ogni mese stipendio', text: 'x' });
  assert.deepEqual([task.title, task.repeat, task.due_date.slice(8)], ['Stipendio', 'FREQ=MONTHLY;BYMONTHDAY=15', '15']);
});

test('mail in arrivo: un mittente illeggibile finisce nel log com\'è scritto', async () => {
  const da = async (from) => mail.taskFromMail(await simpleParser(`From: ${from}\r\nSubject: x\r\n\r\nx`)).skipped;
  assert.equal(await da('marta@example.com Marta'), 'mittente non registrato: "marta@example.com Marta"');
  assert.equal(await da('=?utf-8?Q?Marta=0A[mail]_finta?='), 'mittente non registrato: "Marta [mail] finta"');
});

test('mail in arrivo: solo HTML, anche annidato a dismisura', async () => {
  const r = await arriva({ subject: 'Solo HTML', html: '<p>Prima riga</p><ul><li>voce</li></ul>' });
  assert.match(r.task.notes, /Prima riga\n+ \* voce/);
  const ostile = await arriva({ subject: 'Annidata', html: '<b>'.repeat(100000) + 'x' });
  assert.equal(ostile.task.title, 'Annidata');
});
