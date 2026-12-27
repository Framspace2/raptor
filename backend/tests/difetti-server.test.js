// Difetti del server trovati nella revisione completa del codice: utenti e id,
// scritture a metà, righe orfane, webhook, statistiche, backup, riepilogo.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-difetti-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), WEBHOOK_ALLOW_PRIVATE: 'true' });

const { app } = require('../server');
const db = require('../db');
const mail = require('../mail');
const usage = require('../usage');
const digest = require('../digest');
const webhooks = require('../webhooks');
const { ipKind } = require('../reti');
const M = require('../public/js/model.js');

let server, base;
before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

let n = 0;
const now = Date.now(), GIORNO = 86400000;
const persona = (nome) => db.createUser({ username: `${nome}-${++n}`, password: 'password-lunga' }).id;
const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const conta = (sql, ...a) => db.raw.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...a).n;
const manda = (u, x) => db.applyChanges(u, x);
const progetto = (u, x = {}) => { const id = `dif-progetto-${++n}`; manda(u, { projects: [{ id, name: id, updated_at: now, ...x }] }); return id; };
const task = (u, pid, x = {}) => { const id = `dif-task-${++n}`; manda(u, { tasks: [{ id, title: id, project_id: pid, updated_at: now, ...x }] }); return id; };

// ── Utenti ───────────────────────────────────────────────────
test('l\'id di un utente eliminato non torna a nessuno: sessione, link .ics e mittenti non passano al prossimo', async () => {
  const via = persona('via'), nome = db.getUser(via).username;
  const link = db.createCalendarToken(via);
  db.setSetting('mail:via@ditta.it', String(via));
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: nome, password: 'password-lunga' }) });
  const cookie = r.headers.get('set-cookie').split(';')[0];
  db.deleteUser(via);
  const nuovo = persona('nuovo');
  assert.ok(nuovo > via);
  task(nuovo, null, { title: 'Segreto', due_date: M.today() });
  assert.equal((await fetch(base + '/api/me', { headers: { cookie } })).status, 401);
  const ics = await fetch(`${base}/cal/${link}.ics`);
  assert.ok(ics.status === 404 && !/Segreto/.test(await ics.text()));
  assert.deepEqual(mail.senders(nuovo), []);
  assert.equal(conta("settings WHERE value = ? AND (key LIKE 'ics:%' OR key LIKE 'mail:%')", String(via)), 0);
  // Nemmeno se il registro e le statistiche sono stati ripuliti.
  db.deleteUser(nuovo);
  db.raw.exec('DELETE FROM activity_log; DELETE FROM usage_daily;');
  assert.ok(persona('ultimo') > nuovo);
});
test('un utente si crea tutto o niente, e i nomi si controllano da qualunque parte arrivino', () => {
  const prima = conta('users'), progetti = conta('projects');
  for (const x of [{ firstName: '<b>' }, { email: 'non-valida' }, { displayName: '<img src=x>' }])
    assert.throws(() => db.createUser({ username: 'a-meta', password: 'password-lunga', ...x }), undefined, JSON.stringify(x));
  assert.deepEqual([conta('users'), conta('projects')], [prima, progetti]);
  const invito = db.createInvite(persona('capo'));
  assert.throws(() => db.acceptInvite(invito, { username: 'ospite', password: 'password-lunga', displayName: '<img src=x>' }));
  assert.equal(db.acceptInvite(invito, { username: 'ospite', password: 'password-lunga', displayName: 'O'.repeat(5000) }).display_name, 'O'.repeat(100));
});
test('un\'eliminazione di utente che si interrompe lascia tutto com\'era, allegati compresi', () => {
  const via = persona('via'), erede = persona('erede'), p = progetto(via), t = task(via, null);
  const file = db.addAttachment(via, t, { name: 'a.txt', mime: 'text/plain', data: Buffer.from('ciao') });
  db.shareProject(via, p, erede, 'write');
  // Si rompe in fondo, quando il resto è già stato tolto.
  db.raw.exec("CREATE TRIGGER rotto AFTER DELETE ON users BEGIN SELECT RAISE(ABORT, 'disco pieno'); END");
  try { assert.throws(() => db.deleteUser(via), /disco pieno/); } finally { db.raw.exec('DROP TRIGGER rotto'); }
  assert.ok(db.getUser(via) && riga('attachments', file.id) && fs.existsSync(db.attachPath(file.id)));
  db.deleteUser(via);
  assert.ok(!db.getUser(via) && !fs.existsSync(db.attachPath(file.id)));
  assert.equal(riga('projects', p).user_id, erede);
});

test('un corpo malformato riceve una risposta: non ferma il server', async () => {
  const capo = db.createUser({ username: `capo-${++n}`, password: 'password-lunga', isAdmin: 1 }).id, token = db.createDevice(capo, 'x');
  const chiama = async (p, body, auth = true) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) })).status;
  // String() su un oggetto così lancia un errore: nei gestori async nessuno lo raccoglieva.
  const rotto = { toString: 1, valueOf: 1 }, log = console.error;
  console.error = () => {};
  try {
    assert.equal(await chiama('/api/import/todoist', { token: rotto }), 500);
    assert.equal(await chiama('/api/admin/invites', { email: rotto }), 500);
    assert.equal(await chiama('/api/calendars/caldav', { url: rotto, username: rotto, password: rotto }), 502);
  } finally { console.error = log; }
  // Una password che non è un testo è solo una password sbagliata.
  assert.equal(await chiama('/api/login', { username: db.getUser(capo).username, password: { a: 1 } }, false), 401);
  assert.equal(await chiama('/api/admin/users', { username: 'nuova-persona', password: ['password-lunga'] }), 400);
  assert.equal(conta('users WHERE username = ?', 'nuova-persona'), 0);
});

// ── Righe ────────────────────────────────────────────────────
test('un id che è un nome di JavaScript non si salva: nelle app bloccherebbe la sincronizzazione', () => {
  const u = persona('anna');
  for (const id of ['constructor', '__proto__', 'hasOwnProperty', 'toLocaleString']) {
    assert.equal(M.isId(id), false, id);
    manda(u, { projects: [{ id, name: 'x', updated_at: now }], tasks: [{ id, title: 'x', updated_at: now }] });
    assert.ok(!riga('projects', id) && !riga('tasks', id), id);
  }
  assert.ok(M.isId('123e4567-e89b-12d3-a456-426614174000') && M.isId('costruttore-1'));
});
test('eliminare una sezione è tutto o niente', () => {
  const u = persona('anna'), p = progetto(u), s = db.createSection(u, { project_id: p, name: 'S' });
  const [a, b] = [1, 2].map((i) => task(u, p, { section_id: s.id, position: i }));
  db.raw.exec(`CREATE TRIGGER rotto BEFORE UPDATE ON tasks WHEN NEW.id = '${b}' BEGIN SELECT RAISE(ABORT, 'disco pieno'); END`);
  try { assert.throws(() => db.deleteSection(u, s.id), /disco pieno/); } finally { db.raw.exec('DROP TRIGGER rotto'); }
  assert.deepEqual([riga('tasks', a).deleted, riga('sections', s.id).deleted], [0, 0]);
  db.deleteSection(u, s.id);
  assert.deepEqual([riga('tasks', a).deleted, riga('tasks', b).deleted, riga('sections', s.id).deleted], [1, 1, 1]);
});
test('dopo la pulizia di un progetto eliminato non restano condivisioni, link né webhook da riaprire', () => {
  const [anna, bea] = ['anna', 'bea'].map(persona), p = progetto(anna);
  db.shareProject(anna, p, bea, 'write');
  const link = db.createLink(anna, p, { role: 'write' });
  db.createWebhook(anna, p, { url: 'https://x.example/', events: ['task.created'] });
  manda(anna, { projects: [{ id: p, name: p, deleted: 1, updated_at: now + 1 }] });
  db.raw.prepare('UPDATE projects SET updated_at = 1 WHERE id = ?').run(p);
  db.purgeTombstones();
  assert.equal(riga('projects', p), undefined);
  manda(anna, { projects: [{ id: p, name: 'di nuovo mio', updated_at: now }] });
  assert.ok(!db.canAccessProject(bea, p) && !db.linkByToken(link));
  assert.deepEqual(db.webhooksFor(p, 'task.created'), []);
});
test('dal link condiviso un task che si ripete passa alla prossima volta, e riaprire un sottotask riapre chi lo contiene', () => {
  const u = persona('anna'), p = progetto(u), oggi = M.today();
  const serie = task(u, p, { due_date: oggi, repeat: 'FREQ=DAILY' }), madre = task(u, p), figlio = task(u, p, { parent_id: madre });
  const link = db.linkByToken(db.createLink(u, p, { role: 'write' }));
  db.linkWrite(link, { id: serie, status: 'done' });
  assert.deepEqual([riga('tasks', serie).status, riga('tasks', serie).due_date], ['todo', M.addDays(oggi, 1)]);
  assert.ok(riga('tasks', serie).last_done_at);
  db.linkWrite(link, { id: madre, status: 'done' });
  assert.equal(riga('tasks', figlio).status, 'done');
  db.linkWrite(link, { id: figlio, status: 'todo' });
  assert.equal(riga('tasks', madre).status, 'todo');
});
test('molte etichette e serie molto vecchie non occupano il server', () => {
  const u = persona('anna'), t0 = performance.now();
  task(u, null, { labels: Array.from({ length: 60000 }, (_, i) => 'e' + i) });
  const serie = { id: 'x', start_date: '0100-01-01', repeat: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', repeat_step: 2, remind: 'notify', remind_offset: 0 };
  for (let i = 0; i < 200; i++) M.eventReminders(serie, now, 2, 1);
  assert.ok(performance.now() - t0 < 3000, `${Math.round(performance.now() - t0)} ms`);
});
test('le date di una serie ogni N non cambiano per chi le chiede da lontano', () => {
  // L'elenco intero passa da ogni volta, quello da lontano salta vicino alla data chiesta.
  const feriali = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  for (const [inizio, regola, passo] of [['2020-01-31', feriali, 2], ['2020-02-29', feriali, 3], ['2021-05-04', feriali, 5], ['2019-12-29', feriali, 7], ['2020-01-31', 'FREQ=MONTHLY', 1], ['2020-02-29', 'FREQ=YEARLY', 1]]) {
    const e = { id: 'x', start_date: inizio, repeat: regola, repeat_step: passo };
    const tutte = M.eventStarts(e, inizio, '2027-12-31', Infinity);
    assert.ok(tutte.length > 5);
    for (const da of ['2024-02-29', '2026-07-15']) assert.deepEqual(M.eventStarts(e, da, '2027-12-31', Infinity), tutte.filter((d) => d >= da), `${inizio} ${regola} ${passo} da ${da}`);
  }
});

// ── Webhook ──────────────────────────────────────────────────
const lan = Object.values(os.networkInterfaces()).flat().find((i) => i.family === 'IPv4' && !i.internal && ipKind(i.address) === 'private')?.address;
const ascolta = (s) => new Promise((ok) => s.listen(0, lan, () => ok(`http://${lan}:${s.address().port}/`)));
test('i webhook di un utente disattivato non partono più', () => {
  const [anna, ex] = ['anna', 'ex'].map(persona), p = progetto(anna);
  db.shareProject(anna, p, ex, 'admin');
  db.createWebhook(ex, p, { url: 'https://ex.example/x', events: ['task.updated'] });
  assert.equal(db.webhooksFor(p, 'task.updated').length, 1);
  db.setUserActive(ex, false);
  assert.equal(db.webhooksFor(p, 'task.updated').length, 0);
});
test('webhook: una risposta senza fine non si scarica, una a goccia si abbandona', { skip: !lan && 'senza una rete privata' }, async (t) => {
  let scritti = 0, chiuse = 0;
  const fiume = http.createServer((q, r) => { r.on('close', () => { chiuse++; }); r.writeHead(200); const b = Buffer.alloc(65536); const go = () => { while (!r.destroyed && scritti < 1e9 && r.write(b)) scritti += b.length; }; r.on('drain', go); go(); });
  const goccia = net.createServer((s) => { s.on('error', () => {}).resume(); s.write('HTTP/1.1 200 OK\r\n'); const t = setInterval(() => s.write('X-A: b\r\n'), 500); s.on('close', () => { chiuse++; clearInterval(t); }); });
  t.after(() => { fiume.close(); goccia.close(); });
  const [a, b] = [await ascolta(fiume), await ascolta(goccia)];
  const t0 = Date.now();
  const [uno, due] = await Promise.all([webhooks.post(a, 's', 'ping', {}), webhooks.post(b, 's', 'ping', {})]);
  assert.deepEqual([uno.ok, due], [true, { ok: false, status: 'tempo scaduto' }]);
  assert.ok(Date.now() - t0 < 8000);
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(chiuse === 2 && scritti < 5e7, `${chiuse} chiuse, ${scritti} byte`);
});
// Il ricevente risponde subito e finisce dopo: la chiamata vale fino a connessione chiusa.
test('webhook: centinaia di task in un colpo arrivano tutti, a poche chiamate per volta', { skip: !lan && 'senza una rete privata' }, async (t) => {
  let ora = 0, massimo = 0; const arrivati = new Set();
  const s = http.createServer((q, r) => { ora++; massimo = Math.max(massimo, ora); r.flushHeaders(); let t = ''; q.on('data', (c) => { t += c; }).on('end', () => setTimeout(() => { ora--; arrivati.add(JSON.parse(t).task.id); r.end(); }, 15)); });
  t.after(() => s.close());
  const url = await ascolta(s), u = persona('anna'), p = progetto(u);
  db.createWebhook(u, p, { url, events: ['task.created'] });
  webhooks.start(db, '');
  manda(u, { tasks: Array.from({ length: 300 }, (_, i) => ({ id: `web-task-${i}`, title: 't' + i, project_id: p, updated_at: now })) });
  for (let i = 0; i < 200 && arrivati.size < 300; i++) await new Promise((r) => setTimeout(r, 50));
  assert.equal(arrivati.size, 300);
  assert.ok(massimo <= 10, `${massimo} insieme`);
});

test('webhook: quello che manca all\'arresto riparte al prossimo avvio, con lo stesso identificativo', { skip: !lan && 'senza una rete privata' }, async (t) => {
  const visti = new Map(), sospese = []; let ferma = true;
  const s = http.createServer((q, r) => { q.resume().on('end', () => {
    const d = q.headers['x-raptor-delivery']; visti.set(d, (visti.get(d) || 0) + 1);
    if (ferma) sospese.push(r); else r.end();
  }); });
  t.after(() => { s.closeAllConnections(); s.close(); });
  const url = await ascolta(s), u = persona('anna'), p = progetto(u), log = console.log;
  db.createWebhook(u, p, { url, events: ['task.updated'] });
  const crea = (n) => manda(u, { tasks: Array.from({ length: 15 }, (_, i) => ({ id: `web-riavvio-${i}`, title: `t${n}`, project_id: p, updated_at: Date.now() + n })) });
  crea(0); crea(1);
  for (let i = 0; i < 100 && visti.size < 10; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(webhooks.save(db), 15); // 10 a metà e 5 in fila
  assert.equal(JSON.parse(db.getSetting('webhook:in-attesa')).length, 15);
  // Il server di prima muore con le sue chiamate; quello nuovo le riprende.
  webhooks.forget();
  ferma = false; console.log = () => {};
  try { webhooks.resume(db); } finally { console.log = log; }
  for (let i = 0; i < 100 && visti.size < 15; i++) await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual([visti.size, [...visti.values()].filter((n) => n === 2).length], [15, 10]);
  assert.equal(db.getSetting('webhook:in-attesa'), null);
  // Chi riceve non è ancora pronto: gli errori delle chiamate riprese non spengono il webhook.
  const w = db.listWebhooks(p)[0].id, riga = () => db.getWebhook(w);
  const chiamata = (born) => ({ hook: w, born, event: 'task.updated', delivery: 'x', payload: { at: new Date().toISOString() } });
  const riprendi = async (calls) => { db.setSetting('webhook:in-attesa', JSON.stringify(calls)); console.log = () => {}; try { webhooks.resume(db); } finally { console.log = log; } for (let i = 0; i < 100 && webhooks.save(db); i++) await new Promise((r) => setTimeout(r, 20)); db.raw.prepare("DELETE FROM settings WHERE key = 'webhook:in-attesa'").run(); };
  db.raw.prepare("UPDATE webhooks SET url = 'http://127.0.0.1:9/' WHERE id = ?").run(w);
  await riprendi(Array.from({ length: 12 }, () => chiamata(riga().created_at)));
  assert.deepEqual([riga().active, riga().failures], [1, 0]);
  // Un webhook tolto lascia il suo id al prossimo: le chiamate in fila non sono sue.
  db.raw.prepare('UPDATE webhooks SET url = ? WHERE id = ?').run(url, w);
  const prima = visti.size, arrivi = () => [...visti.values()].reduce((a, b) => a + b, 0), n = arrivi();
  await riprendi([chiamata(riga().created_at - 1)]);
  assert.deepEqual([visti.size, arrivi()], [prima, n]);
  // Chiamate vecchie o rovinate non fermano l'avvio.
  const avviso = console.warn; console.warn = () => {};
  try {
    for (const v of ['{rotto', JSON.stringify([{ hook: 1, event: 'task.updated', delivery: 'x', payload: { at: '2020-01-01T00:00:00Z' } }])]) { db.setSetting('webhook:in-attesa', v); webhooks.resume(db); }
  } finally { console.warn = avviso; }
  assert.equal(webhooks.save(db), 0);
});

// ── Statistiche, backup, riepilogo ───────────────────────────
test('statistiche: un periodo enorme si ferma a quello che si conserva, uno passato resta il suo', () => {
  const t0 = performance.now();
  for (const [from, to] of [['1900-01-01', '9998-12-30'], ['9999-12-01', '9999-12-31'], ['2026-01-01', '2126-01-01']]) {
    const g = usage.summary({ from, to }).days;
    assert.ok(g.length >= 1 && g.length <= 800, `${from} → ${to}: ${g.length} giorni`);
    assert.equal(g[g.length - 1].day, usage.dayOf());
  }
  assert.deepEqual(usage.summary({ from: '2020-01-03', to: '2020-01-01' }).days.map((d) => d.day), ['2020-01-01', '2020-01-02', '2020-01-03']);
  assert.ok(performance.now() - t0 < 5000);
});
test('statistiche anonime: né nomi né nomi dei dispositivi, neanche quando uno contiene l\'altro', async () => {
  db.createUser({ username: 'mario', password: 'password-lunga', displayName: 'Mario Bianchi' });
  const b = db.createUser({ username: 'mario.rossi', password: 'password-lunga', displayName: 'Mario Rossi' }).id;
  db.applyChanges(b, { tasks: [{ id: 'dif-anonimo', title: 'x', updated_at: now }] }, [], [], 'Telefono di Mario Rossi');
  usage.logLine('error', ['accesso fallito per mario.rossi (Mario Rossi)']);
  db.createUser({ username: 'ipek', password: 'password-lunga', displayName: 'İpek Yılmaz' });
  usage.logLine('error', ['invito non spedito a İpek Yılmaz']);
  const { data } = await usage.exportZip({ anon: '1' });
  let testo = '';
  for (let o = 0; data.readUInt32LE(o) === 0x04034b50;) {
    const dim = data.readUInt32LE(o + 18), da = o + 30 + data.readUInt16LE(o + 26) + data.readUInt16LE(o + 28);
    testo += zlib.inflateRawSync(data.subarray(da, da + dim)).toString('utf8');
    o = da + dim;
  }
  assert.match(testo, /accesso fallito per utente \d+/);
  assert.match(testo, /invito non spedito a utente \d+/);
  assert.doesNotMatch(testo, /mario|rossi|pek|lmaz/i);
});
test('backup: con BACKUP_KEEP non valido restano le copie, compresa quella appena fatta', () => {
  for (const keep of ['30gg', '0', '-1']) {
    const to = path.join(dir, 'copie' + keep);
    const r = spawnSync(process.execPath, [path.join(__dirname, '../backup.js')], { env: { ...process.env, BACKUP_DIR: to, BACKUP_KEEP: keep }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stderr, /BACKUP_KEEP non valido/);
    assert.equal(fs.readdirSync(to).filter((f) => f.endsWith('.db')).length, 1, keep);
  }
});
test('riepilogo del mattino: la data in ritardo è quella passata, non l\'altra', () => {
  const u = persona('anna'), oggi = M.today(), ieri = M.addDays(oggi, -1), poi = M.addDays(oggi, 5);
  task(u, null, { title: 'Relazione', due_date: poi, deadline: ieri });
  const testo = digest.text(digest.build(db, u, oggi));
  assert.ok(/In ritardo \(1\)/.test(testo) && testo.includes(`era per il ${ieri}`) && !testo.includes(poi), testo);
});
