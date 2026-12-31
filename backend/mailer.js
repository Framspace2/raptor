// Mail in uscita (facoltativa): serve solo per gli inviti. Senza SMTP nel
// file .env l'amministratore copia il link e lo manda come vuole.
const nodemailer = require('nodemailer');

const cfg = () => ({
  host: process.env.SMTP_HOST || '',
  port: Number(process.env.SMTP_PORT || 587),
  secure: process.env.SMTP_TLS === 'true' || Number(process.env.SMTP_PORT) === 465,
  user: process.env.SMTP_USER || '',
  pass: process.env.SMTP_PASS || '',
  from: process.env.SMTP_FROM || process.env.SMTP_USER || '',
  rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false',
});
const enabled = () => { const c = cfg(); return !!(c.host && c.from); };

let transport = null, key = '';
function transporter() {
  const c = cfg();
  const k = JSON.stringify(c);
  if (!transport || k !== key) {
    transport = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure,
      auth: c.user ? { user: c.user, pass: c.pass } : undefined, tls: { rejectUnauthorized: c.rejectUnauthorized } });
    key = k;
  }
  return transport;
}

// All'avvio: con un mittente che nodemailer rifiuta non parte nessuna mail, e
// se ne vedrebbe solo un avviso a ogni invio. Lo decide nodemailer stesso, con
// una mail composta in memoria. Restituisce l'errore da scrivere nel log, o null.
async function senderError() {
  if (!enabled()) return null;
  const { from } = cfg();
  try {
    await nodemailer.createTransport({ streamTransport: true, buffer: true }).sendMail({ from, to: 'prova@example.com', text: '' });
    return null;
  } catch (e) {
    const origine = process.env.SMTP_FROM ? 'SMTP_FROM non è un mittente valido' : 'SMTP_FROM è vuoto e SMTP_USER, usato al suo posto, non è un indirizzo';
    return `${origine}: ${from} (${e.message}). Nessuna mail partirà. Correggi SMTP_FROM nel file .env, per esempio: SMTP_FROM=Raptor <raptor@example.com>`;
  }
}

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
async function sendInvite(to, { url, by, org }) {
  const where = org ? `Raptor di ${org}` : 'Raptor';
  const text = `${by} ti invita su ${where}.\n\nApri questo link per scegliere nome utente e password (vale 7 giorni):\n${url}\n`;
  await transporter().sendMail({
    from: cfg().from, to, subject: `Invito su ${where}`, text,
    html: `<p>${esc(by)} ti invita su <b>${esc(where)}</b>.</p><p><a href="${esc(url)}">Crea il tuo account</a> (il link vale 7 giorni).</p>`,
  });
}

// Notifica (task assegnato, commento, promemoria): testo semplice e un link all'app.
async function sendNotice(to, { subject, text, url, org }) {
  const where = org ? `Raptor · ${org}` : 'Raptor';
  await transporter().sendMail({
    from: cfg().from, to, subject: `${subject} · ${where}`,
    text: `${text}\n\n${url ? 'Apri Raptor: ' + url + '\n\n' : ''}Ricevi questa mail perché l'hai attivata in Raptor › Impostazioni › Notifiche › Notifiche via email e calendari.\n`,
    html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>${url ? `<p><a href="${esc(url)}">Apri Raptor</a></p>` : ''}<p style="color:#777;font-size:12px">Ricevi questa mail perché l'hai attivata in Raptor › Impostazioni › Notifiche › Notifiche via email e calendari.</p>`,
  });
}
// by: chi vuole creare task con le mail di questo indirizzo; senza, è per ricevere le notifiche.
async function sendVerify(to, { url, org, by }) {
  const where = org ? `Raptor di ${org}` : 'Raptor';
  const why = by ? `Le mail che questo indirizzo manda a ${where} diventeranno task di ${by}.` : `A questo indirizzo arriveranno le notifiche di ${where}.`;
  await transporter().sendMail({
    from: cfg().from, to, subject: `Conferma l'indirizzo per ${where}`,
    text: `${why}\nPer confermare apri il link e premi Conferma (vale 24 ore):\n${url}\n\nSe non l'hai chiesto tu, ignora questa mail.`,
    html: `<p>${esc(why)}</p><p><a href="${esc(url)}">Conferma l'indirizzo</a> (il link vale 24 ore).</p><p>Se non hai chiesto tu questa mail, ignorala.</p>`,
  });
}

module.exports = { enabled, senderError, sendInvite, sendNotice, sendVerify };
