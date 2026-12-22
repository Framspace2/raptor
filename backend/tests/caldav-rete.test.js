// CalDAV e rete interna (#157), con richieste vere verso server di prova su
// questa macchina. In un file suo: qui non ci sono altri calendari collegati,
// che senza il finto fetch chiamerebbero i servizi veri.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-caldav-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.CALDAV_ENABLED = 'true';
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const db = require('../db');
const cal = require('../calsync');
const M = require('../public/js/model.js');
const { fakeDav } = require('./finto-caldav');
const ev = (over) => ({ id: M.uuid(), title: 'Audit', start_date: M.addDays(M.today(), 2), start_time: '10:00', end_time: '11:30', updated_at: Date.now(), ...over });
const statusOf = (uid, p) => cal.status(uid).find((x) => x.id === p);
const http = require('http');
const { ipKind } = require('../reti');
// Il finto CalDAV su un server vero, all'indirizzo di questa macchina in rete.
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal && ipKind(i.address) === 'private')?.address;
async function davServer(d, host, hook) {
  const seen = [];
  const s = http.createServer((req, res) => {
    const parts = [];
    req.on('data', (c) => parts.push(c)).on('end', async () => {
      seen.push({ path: req.url, auth: req.headers.authorization });
      if (hook?.(req, res)) return;
      const headers = {};
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers[req.rawHeaders[i]] = req.rawHeaders[i + 1];
      const r = await d.fetch(`http://${req.headers.host}${req.url}`, { method: req.method, headers, body: Buffer.concat(parts).toString() || undefined });
      const etag = r.headers.get('etag');
      res.writeHead(r.status, etag ? { etag } : {});
      res.end(await r.text());
    });
  });
  await new Promise((ok) => s.listen(0, host, ok));
  return { seen, url: `http://${host}:${s.address().port}/`, close: () => { s.closeAllConnections(); s.close(); } };
}
const conEnv = async (env, fn) => {
  const old = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  Object.assign(process.env, env);
  try { await fn(); } finally { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};

test('CalDAV in LAN: senza consenso niente richieste, e col consenso arriva anche la modifica fatta prima', async (t) => {
  if (!lan) return t.skip('nessun indirizzo di rete privata su questa macchina');
  const d = fakeDav();
  const s = await davServer(d, lan);
  const u = db.createUser({ username: 'lanmarco', password: 'password123' });
  const login = { url: s.url, username: 'marco', password: 'app-pass' };
  try {
    await conEnv({ CALDAV_ALLOW_HTTP: 'true' }, async () => {
      await assert.rejects(cal.connectWithPassword(u.id, 'caldav', login), /CALDAV_ALLOW_PRIVATE/);
      assert.strictEqual(s.seen.length, 0, 'nessuna richiesta in LAN');
      await conEnv({ CALDAV_ALLOW_PRIVATE: 'true' }, async () => {
        await cal.connectWithPassword(u.id, 'caldav', login);
        await cal.syncUser(u.id);
        assert.strictEqual(statusOf(u.id, 'caldav').error, null);
      });
      // Consenso tolto (o aggiornamento da una versione che non lo chiedeva).
      const prima = s.seen.length;
      db.applyChanges(u.id, { events: [ev({ title: 'Fatto durante il blocco' })] });
      await cal.syncUser(u.id);
      assert.match(statusOf(u.id, 'caldav').error, /CALDAV_ALLOW_PRIVATE/);
      assert.strictEqual(s.seen.length, prima);
      await conEnv({ CALDAV_ALLOW_PRIVATE: 'true' }, () => cal.syncUser(u.id));
      assert.strictEqual(statusOf(u.id, 'caldav').error, null);
      assert.ok([...d.objs.values()].some((o) => o.ics.includes('Fatto durante il blocco')), 'la modifica non si è persa');
    });
  } finally { s.close(); cal.disconnect(u.id, 'caldav'); }
});

test('CalDAV: loopback vietato anche col consenso, e i rimandi si controllano', async (t) => {
  if (!lan) return t.skip('nessun indirizzo di rete privata su questa macchina');
  const u = db.createUser({ username: 'rimandi', password: 'password123' });
  const dentro = await davServer(fakeDav(), '127.0.0.1');
  const fuori = await davServer(fakeDav(), lan, (req, res) => { res.writeHead(307, { location: dentro.url }); res.end(); return true; });
  const altro = await davServer(fakeDav(), lan);
  const verso = await davServer(fakeDav(), lan, (req, res) => { res.writeHead(307, { location: altro.url + 'x' }); res.end(); return true; });
  const prova = (url) => cal.connectWithPassword(u.id, 'caldav', { url, username: 'marco', password: 'app-pass' });
  try {
    await conEnv({ CALDAV_ALLOW_HTTP: 'true', CALDAV_ALLOW_PRIVATE: 'true' }, async () => {
      await assert.rejects(prova(dentro.url), /non permesso/);
      await assert.rejects(prova(dentro.url.replace('127.0.0.1', '[::ffff:7f00:1]')), /non permesso/);
      await assert.rejects(prova(dentro.url.replace('127.0.0.1', 'localhost')), /non permesso/);
      await assert.rejects(prova(fuori.url), /non permesso/);
      assert.ok(fuori.seen.length, 'il primo server ha risposto');
      assert.strictEqual(dentro.seen.length, 0, 'niente arriva a localhost');
      await assert.rejects(prova(verso.url));
      assert.ok(altro.seen.length && altro.seen.every((x) => !x.auth), 'la password non segue un rimando verso un altro server');
    });
    // Senza http, nemmeno un indirizzo dato dal server può esserlo.
    await assert.rejects(require('../calsync/caldav').fetch('http://dav.example.com/'), /https/);
  } finally { for (const s of [dentro, fuori, altro, verso]) s.close(); }
});

test('CalDAV: una risposta compressa o che non è un elenco non svuota il calendario', async (t) => {
  if (!lan) return t.skip('nessun indirizzo di rete privata su questa macchina');
  const u = db.createUser({ username: 'compresso', password: 'password123' });
  let guasto = null;
  const chieste = new Set();
  const s = await davServer(fakeDav(), lan, (req, res) => { chieste.add(req.headers['accept-encoding']); return guasto?.(res); });
  const mio = ev({ title: 'Mio' });
  try {
    await conEnv({ CALDAV_ALLOW_HTTP: 'true', CALDAV_ALLOW_PRIVATE: 'true' }, async () => {
      await cal.connectWithPassword(u.id, 'caldav', { url: s.url, username: 'marco', password: 'app-pass' });
      db.applyChanges(u.id, { events: [mio] });
      await cal.syncUser(u.id);
      assert.strictEqual(statusOf(u.id, 'caldav').error, null);
      assert.deepStrictEqual([...chieste], ['identity']);
      for (const [f, errore] of [
        [(res) => { res.writeHead(207, { 'content-encoding': 'gzip' }); res.end(require('zlib').gzipSync('<multistatus/>')); return true; }, /fetch failed|compressa/],
        [(res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>Manutenzione</html>'); return true; }, /non riconosciuta/],
      ]) {
        guasto = f;
        await cal.syncUser(u.id);
        assert.match(statusOf(u.id, 'caldav').error || '', errore);
        assert.strictEqual(db.raw.prepare('SELECT deleted FROM events WHERE id = ?').get(mio.id).deleted, 0);
      }
      guasto = null;
      await cal.syncUser(u.id);
      assert.strictEqual(statusOf(u.id, 'caldav').error, null);
    });
  } finally { s.close(); cal.disconnect(u.id, 'caldav'); }
});
