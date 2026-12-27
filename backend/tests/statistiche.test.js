// Statistiche e log per l'amministratore: richieste contate per utente e
// client, tempi, stato del server, log, esportazione .zip di CSV.
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-stat-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');

const { app } = require('../server');
const usage = require('../usage');
const zip = require('../zip');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

function client(headers = {}) {
  let cookie = '';
  return async (p, { method, body, raw } = {}) => {
    const res = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'),
      headers: { ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    if (raw) return { status: res.status, headers: res.headers, buf: Buffer.from(await res.arrayBuffer()) };
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
}
// Legge un .zip (quelli fatti da zip.js): nome → testo.
function unzip(buf) {
  const out = {};
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = buf.readUInt32LE(end + 16);
  const n = buf.readUInt16LE(end + 10);
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const csize = buf.readUInt32LE(p + 20), size = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42), crc = buf.readUInt32LE(p + 16);
    const name = buf.slice(p + 46, p + 46 + nl).toString('utf8');
    const lnl = buf.readUInt16LE(off + 26), lex = buf.readUInt16LE(off + 28);
    const data = zlib.inflateRawSync(buf.slice(off + 30 + lnl + lex, off + 30 + lnl + lex + csize));
    assert.equal(data.length, size, name);
    assert.equal(zlib.crc32(data), crc, `${name}: CRC`);
    out[name] = data.toString('utf8');
    p += 46 + nl + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

let admin, anna;
test('preparazione: un amministratore e un utente che lavorano', async () => {
  admin = client();
  assert.equal((await admin('/api/setup', { body: { username: 'capo', password: 'password-lunga' } })).status, 200);
  assert.equal((await admin('/api/admin/users', { body: { username: 'anna', password: 'password-lunga' } })).status, 200);
  anna = client();
  assert.equal((await anna('/api/login', { body: { username: 'anna', password: 'password-lunga' } })).status, 200);
  const now = Date.now();
  const tasks = Array.from({ length: 3 }, (_, i) => ({ id: crypto.randomUUID(), title: `Task ${i}`, created_at: now, updated_at: now }));
  await anna('/api/sync', { body: { since: 0, tasks } });
  await anna('/api/sync', { body: { since: 0, tasks: [{ ...tasks[0], status: 'done', completed_at: now, updated_at: now + 1 }] } });
  await anna(`/api/tasks/${tasks[1].id}/comments`, { body: { body: 'ciao' } });
  // Dall'app Android, con il token del dispositivo.
  const tok = (await client()('/api/devices/login', { body: { username: 'anna', password: 'password-lunga', name: 'Pixel' } })).json.token;
  assert.equal((await client({ Authorization: 'Bearer ' + tok })('/api/sync', { body: { since: 0 } })).status, 200);
  assert.equal((await client()('/api/login', { body: { username: 'anna', password: 'sbagliata!' } })).status, 401);
  console.error('una riga di prova nel log');
  usage.logLine('error', ['[prova] errore di prova per anna@example.com']);
  usage.sample();
});

test('riepilogo: solo l\'amministratore; richieste per utente e client, task, tempi', async () => {
  assert.equal((await anna('/api/admin/usage')).status, 403);
  const r = await admin('/api/admin/usage');
  assert.equal(r.status, 200);
  const s = r.json;
  const a = s.users.find((u) => u.username === 'anna');
  assert.ok(a.requests >= 5, `richieste di anna: ${a.requests}`);
  assert.ok(a.browser >= 3 && a.android >= 1, 'divise tra browser e app');
  assert.equal(a.created, 3);
  assert.equal(a.done, 1);
  assert.equal(a.comments, 1);
  assert.equal(a.devices, 1);
  assert.equal(a.days, 1);
  const today = s.days.find((d) => d.day === usage.dayOf());
  assert.ok(today.active >= 2 && today.syncs >= 3 && today.created === 3 && today.done === 1);
  const sync = s.routes.find((x) => x.route === 'POST /api/sync');
  assert.ok(sync.n >= 3 && sync.p95 != null && sync.p50 <= sync.p95);
  assert.ok(s.routes.find((x) => x.route === 'POST /api/login').e4 >= 1, 'accesso fallito contato come 4xx');
  assert.ok(s.routes.some((x) => x.route === 'POST /api/tasks/:id/comments'), 'percorsi con i parametri, non con gli id');
  assert.equal(s.health.samples, 1);
  assert.ok(s.totals.tasks >= 3 && s.server.db_mb > 0 && s.server.max_visible_tasks >= 3);
  assert.ok(['Basta così', "Da tenere d'occhio", 'Da potenziare', 'Ancora pochi dati'].includes(s.capacity.label));
  assert.ok(s.errors.some((e) => e.message.includes('errore di prova')));
  // Periodo senza dati: zeri, non errori.
  const empty = (await admin('/api/admin/usage?from=2020-01-01&to=2020-01-03')).json;
  assert.equal(empty.days.length, 3);
  assert.equal(empty.overview.requests, 0);
});

test('log del server: ultime righe, filtro per livello', async () => {
  assert.equal((await anna('/api/admin/log')).status, 403);
  const all = (await admin('/api/admin/log?limit=50')).json.entries;
  assert.ok(all.length >= 1);
  const errs = (await admin('/api/admin/log?level=error')).json.entries;
  assert.ok(errs.length && errs.every((e) => e.level === 'error'));
});

test('soglie: da quando serve potenziare', () => {
  const ok = usage.capacity({ health: { samples: 10, cpu_p95: 12, loop_p99_p95: 30 }, server: { max_visible_tasks: 3000, db_mb: 50 }, routes: [{ route: 'POST /api/sync', p95: 25 }] });
  assert.equal(ok.level, 0);
  const warn = usage.capacity({ health: { samples: 10, cpu_p95: 55, loop_p99_p95: 30 }, server: { max_visible_tasks: 3000, db_mb: 50 }, routes: [] });
  assert.equal(warn.level, 1);
  const bad = usage.capacity({ health: { samples: 10, cpu_p95: 20, loop_p99_p95: 400 }, server: { max_visible_tasks: 60000, db_mb: 50 }, routes: [{ route: 'POST /api/sync', p95: 1000 }] });
  assert.equal(bad.level, 2);
  assert.ok(bad.reasons.length >= 3);
});

test('esportazione: .zip di CSV per Excel, anche anonimizzato', async () => {
  assert.equal((await anna('/api/admin/usage/export', { raw: true })).status, 403);
  const r = await admin('/api/admin/usage/export', { raw: true });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-disposition'), /attachment; filename="raptor-statistiche-.*\.zip"/);
  const files = unzip(r.buf);
  for (const f of ['LEGGIMI.txt', 'riepilogo.json', 'giorni.csv', 'utenti.csv', 'richieste.csv', 'tempi.csv', 'salute.csv', 'log-server.csv', 'registro-attivita.csv']) assert.ok(f in files, f);
  assert.ok(files['utenti.csv'].startsWith('﻿utente;nome;'), 'CSV col punto e virgola e il BOM per Excel');
  assert.match(files['utenti.csv'], /\r\nanna;anna;no;sì;locale;/);
  assert.match(files['registro-attivita.csv'], /;anna;;tasks;done;Task 0;browser;status/);
  assert.match(files['log-server.csv'], /anna@example\.com/);
  JSON.parse(files['riepilogo.json']);
  const an = unzip((await admin('/api/admin/usage/export?anon=1', { raw: true })).buf);
  assert.ok(!/anna/.test(Object.values(an).join('\n')), 'anonimo: nessun nome, email o titolo');
  assert.match(an['registro-attivita.csv'], /;utente \d;;tasks;created;;browser;/);
});
