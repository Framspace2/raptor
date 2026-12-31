// Servizio push finto: web-push è un modulo ESM e le sue funzioni non si possono sostituire,
// quindi si intercetta la richiesta HTTPS. Il messaggio passa da push.js e dalla cifratura
// vere, e qui si decifra con la chiave del browser finto.
const https = require('https');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const ece = require('http_ece');

const browser = crypto.createECDH('prime256v1');
browser.generateKeys();
const auth = crypto.randomBytes(16);
/** Chiavi d'iscrizione valide: con chiavi inventate web-push si ferma prima di inviare. */
const chiavi = { p256dh: browser.getPublicKey('base64url'), auth: auth.toString('base64url') };

/** Ogni invio chiama consegna(endpoint, messaggio, opzioni); può restituire lo stato HTTP (di serie 201). */
function intercetta(consegna) {
  const vera = https.request;
  https.request = (opzioni, risposta) => {
    // TTL c'è in ogni invio push: nessuno deve uscire in rete, nemmeno con un'altra codifica.
    if (opzioni?.headers?.TTL === undefined) return vera.call(https, opzioni, risposta);
    const richiesta = new EventEmitter(), pezzi = [];
    richiesta.write = (b) => { pezzi.push(b); };
    richiesta.destroy = (e) => { richiesta.emit('error', e); };
    richiesta.end = async () => {
      try {
        if (opzioni.headers['Content-Encoding'] !== 'aes128gcm') throw new Error('codifica push inattesa');
        const messaggio = ece.decrypt(Buffer.concat(pezzi), { version: 'aes128gcm', privateKey: browser, authSecret: auth });
        const endpoint = `https://${opzioni.hostname}${opzioni.port ? ':' + opzioni.port : ''}${opzioni.path}`;
        const stato = await consegna(endpoint, JSON.parse(messaggio), opzioni) || 201;
        const r = Object.assign(new EventEmitter(), { statusCode: stato, headers: {} });
        risposta(r);
        r.emit('end');
      } catch (e) { richiesta.emit('error', e); }
    };
    return richiesta;
  };
}

module.exports = { chiavi, intercetta };
