// Difetti di calendari e posta trovati nella revisione completa del codice, con
// server finti in memoria: qui nessuna chiamata esce davvero.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-difetti-cal-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), TZ: 'Europe/Rome', CALDAV_ENABLED: 'true', GOOGLE_CLIENT_ID: 'g', GOOGLE_CLIENT_SECRET: 'g',
  MAIL_IMAP_HOST: 'imap.invalid', MAIL_IMAP_USER: 'raptor@x.it', MAIL_IMAP_PASS: 'p' });
after(() => fs.rmSync(dir, { recursive: true, force: true }));
globalThis.fetch = () => { throw new Error('nessuna chiamata vera nei test'); };

const db = require('../db');
const cal = require('../calsync');
const caldav = require('../calsync/caldav');
const mail = require('../mail');
const M = require('../public/js/model.js');
const { fakeDav } = require('./finto-caldav');
const { newObject, parseObject, responses } = caldav._internal;

const fra = (n) => M.addDays(M.today(), n), compatta = (d) => d.replace(/-/g, '');
let n = 0;
const utente = (nome) => db.createUser({ username: `${nome}-${++n}`, password: 'password-lunga' }).id;
const righe = (u) => db.raw.prepare('SELECT * FROM events WHERE user_id = ? AND deleted = 0').all(u);
const errore = (u, p = 'caldav') => cal.status(u).find((x) => x.id === p).error;
const evento = (x = {}) => ({ id: M.uuid(), title: 'Audit', start_date: fra(2), start_time: '10:00', end_time: '11:30', updated_at: Date.now(), ...x });
const vcal = (uid, ...l) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:x', 'BEGIN:VEVENT', 'UID:' + uid, 'DTSTAMP:20260101T000000Z', ...l, 'END:VEVENT', 'END:VCALENDAR', ''].join('\r\n');
const risposta = (status, testo = '') => ({ ok: status < 300, status, headers: { get: () => null }, text: async () => testo, json: async () => JSON.parse(testo) });
// Un utente con un CalDAV finto; «passa» può rispondere al suo posto (o cambiare la risposta).
async function collegato(nome, passa) {
  const d = fakeDav(), vero = d.fetch, u = utente(nome);
  d.fetch = async (url, o) => (passa && await passa(() => vero(url, o), url, o || {})) || vero(url, o);
  d.arriva = (file, ...l) => d.put(`/cal/marco/lavoro/${file}.ics`, vcal(file, ...l));
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(u, 'caldav', { url: 'https://dav.test/', username: 'marco', password: 'app-pass' });
  return { d, u };
}

// ── Formato iCalendar ────────────────────────────────────────
test('CalDAV: le righe lunghe si spezzano senza rompere le emoji, e gli a capo restano nel testo', () => {
  for (const k of [60, 61, 62, 63, 64, 65, 66, 67]) {
    const title = 'a'.repeat(k) + '😀 è finita', file = Buffer.from(newObject(evento({ title }))).toString('utf8');
    assert.ok(file.split('\r\n').every((r) => Buffer.byteLength(r) <= 75), `${k}: riga troppo lunga`);
    assert.equal(parseObject('/x.ics', file, 'e')[0].fields.title, title);
  }
  const file = newObject(evento({ title: 'uno\rEND:VEVENT\rBEGIN:VEVENT', notes: 'a\r\nb\nc' }));
  assert.ok(!/\r(?!\n)/.test(file) && file.match(/BEGIN:VEVENT/g).length === 1 + (file.match(/\\nBEGIN:VEVENT/g) || []).length);
  assert.equal(parseObject('/x.ics', file, 'e').length, 1);
});
test('CalDAV: una durata in giorni a cavallo del cambio dell\'ora dura quei giorni', () => {
  for (const [da, a] of [['2026-10-24', '2026-10-25'], ['2026-03-28', '2026-03-29'], ['2026-10-10', '2026-10-11']]) {
    const { fields } = parseObject('/x', vcal('x', `DTSTART;VALUE=DATE:${compatta(da)}`, 'DURATION:P2D', 'SUMMARY:Fiera'), 'e')[0];
    assert.deepEqual([fields.start_date, fields.end_date], [da, a]);
  }
});
test('CalDAV: una risposta fatta per bloccare il server si abbandona, una grande ma valida si legge', () => {
  const t0 = performance.now();
  try { responses('<d:multistatus>' + '<d:response>'.repeat(200000)); } catch { /* rifiutata: va bene */ }
  assert.ok(performance.now() - t0 < 8000, `${Math.round(performance.now() - t0)} ms`);
  const una = (i) => `<d:response><d:href>/cal/${i}.ics</d:href><d:propstat><d:prop><d:getetag>"${i}"</d:getetag></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;
  assert.equal(responses(`<d:multistatus xmlns:d="DAV:">${Array.from({ length: 10000 }, (_, i) => una(i)).join('')}</d:multistatus>`).length, 10000);
});

// ── Sincronizzazione ─────────────────────────────────────────
test('CalDAV: in un CDATA il testo resta quello scritto, senza entità da interpretare', async () => {
  const { d, u } = await collegato('cdata', async (vai, url, o) => {
    if (o.method !== 'REPORT') return null;
    const testo = (await (await vai()).text()).replace(/(<cal:calendar-data>)([\s\S]*?)(<\/cal:calendar-data>)/g, (_, a, b, c) => `${a}<![CDATA[${b.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')}]]>${c}`);
    return risposta(207, testo);
  });
  d.arriva('a', `DTSTART:${compatta(fra(3))}T090000Z`, 'SUMMARY:Scrivere &lt;b&gt; e &amp;amp;');
  d.arriva('b', `DTSTART:${compatta(fra(3))}T090000Z`, 'SUMMARY:Riga&#10;LOCATION:iniettato');
  await cal.syncUser(u);
  assert.deepEqual(righe(u).map((e) => [e.title, e.location || '']).sort(), [['Riga&#10;LOCATION:iniettato', ''], ['Scrivere &lt;b&gt; e &amp;amp;', '']]);
});
test('CalDAV: una serie impossibile non ferma il giro né gli altri eventi', async () => {
  const { d, u } = await collegato('impossibile');
  d.arriva('mai', `DTSTART;VALUE=DATE:${compatta(fra(3))}`, 'RRULE:FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', 'SUMMARY:Mai');
  d.arriva('ok', `DTSTART:${compatta(fra(3))}T090000Z`, 'SUMMARY:Normale');
  const t0 = performance.now();
  await cal.syncUser(u);
  assert.ok(performance.now() - t0 < 8000);
  assert.ok(righe(u).some((e) => e.title === 'Normale'));
});
test('CalDAV: un evento che il server non ha saputo dare si richiede al giro dopo, anche se nulla è cambiato', async () => {
  let salta = true;
  const { d, u } = await collegato('parziale', async (vai, url, o) => {
    if (!salta || o.method !== 'REPORT') return null;
    return risposta(207, (await (await vai()).text()).replace(/<d:response><d:href>[^<]*due\.ics[\s\S]*?<\/d:response>/, ''));
  });
  for (const x of ['uno', 'due']) d.arriva(x, `DTSTART:${compatta(fra(3))}T090000Z`, 'SUMMARY:' + x);
  await cal.syncUser(u);
  salta = false;
  await cal.syncUser(u); await cal.syncUser(u);
  assert.deepEqual(righe(u).map((e) => e.title).sort(), ['due', 'uno']);
});
test('CalDAV: se una copia non si può togliere, il resto si sincronizza lo stesso', async () => {
  let vieta = false;
  const { d, u } = await collegato('vietato', async (vai, url, o) => (vieta && o.method === 'DELETE' ? risposta(403) : null)), p = M.uuid();
  db.applyChanges(u, { projects: [{ id: p, name: 'P', updated_at: Date.now() }], events: [evento({ title: 'Nel progetto', project_id: p })] });
  await cal.syncUser(u);
  assert.equal(d.objs.size, 1);
  vieta = true;
  db.applyChanges(u, { projects: [{ id: p, name: 'P', archived_at: Date.now(), updated_at: Date.now() + 5 }], events: [evento({ title: 'Nuovo da Raptor' })] });
  d.arriva('nuovo', `DTSTART:${compatta(fra(3))}T090000Z`, 'SUMMARY:Nuovo da fuori');
  await cal.syncUser(u); await cal.syncUser(u);
  assert.ok(righe(u).some((e) => e.title === 'Nuovo da fuori'));
  assert.ok([...d.objs.values()].some((o) => /Nuovo da Raptor/.test(o.ics)));
});
test('CalDAV: una password scritta nell\'indirizzo non resta in chiaro né compare negli errori', async () => {
  const d = fakeDav(), u = utente('indirizzo');
  cal._setFetch(d.fetch);
  await cal.connectWithPassword(u, 'caldav', { url: 'https://marco:segretissima@dav.test/', username: 'marco', password: 'app-pass' });
  assert.doesNotMatch(JSON.stringify(db.raw.prepare('SELECT * FROM cal_links WHERE user_id = ?').all(u)), /segretissima/);
  cal._setFetch(async (url) => { throw new Error('fetch failed ' + url); });
  await cal.syncUser(u);
  assert.ok(errore(u) && !/segretissima/.test(errore(u)), errore(u));
});
test('chi è disattivato non riceve più nel suo calendario gli eventi dei progetti condivisi', async () => {
  const { d, u } = await collegato('ex'), capo = utente('capo'), p = M.uuid();
  db.applyChanges(capo, { projects: [{ id: p, name: 'Clienti', updated_at: Date.now() }] });
  db.shareProject(capo, p, u, 'read');
  await cal.syncUser(u);
  db.setUserActive(u, false);
  d.log.length = 0;
  db.applyChanges(capo, { events: [evento({ title: 'Riservato', project_id: p })] });
  await cal.syncUser(u);
  assert.deepEqual([d.log, d.objs.size], [[], 0]);
});
test('Google: una serie finita da poco resta in Raptor dopo la lettura completa', async () => {
  const at = (d, h) => ({ dateTime: new Date(M.parseYmd(d).getTime() + h * 3600000).toISOString(), timeZone: 'Europe/Rome' });
  const fine = fra(-20), serie = { id: 'serie', status: 'confirmed', etag: '"1"', updated: '2026-01-01T00:00:00Z', summary: 'Corso finito', start: at(fra(-48), 9), end: at(fra(-48), 10), recurrence: [`RRULE:FREQ=WEEKLY;UNTIL=${compatta(fine)}T215959Z`] };
  const json = (x) => risposta(200, JSON.stringify(x));
  cal._setFetch(async (url, o = {}) => {
    const x = new URL(url);
    if (x.hostname === 'oauth2.googleapis.com') return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
    if (x.pathname.includes('/users/me')) return json({ id: 'm@g', defaultReminders: [] });
    if (x.pathname.endsWith('/events') && (o.method || 'GET') === 'GET') {
      // Come il servizio vero: con timeMin solo quello che finisce dopo.
      const min = x.searchParams.get('timeMin'), c = x.searchParams.has('privateExtendedProperty') || x.searchParams.has('syncToken') || (min && min > `${fine}T23:59:59Z`);
      return json({ items: c ? [] : [serie], nextSyncToken: '1' });
    }
    return risposta(400, '{}');
  });
  const u = utente('google');
  await cal.finishOAuth(u, { provider: 'google', verifier: 'v', redirectUri: 'https://x/' }, 'c');
  await cal.syncUser(u);
  assert.deepEqual(righe(u).map((e) => e.title), ['Corso finito']);
  // Quindici giorni dopo la serie è fuori dalla finestra letta: non è stata eliminata.
  const Vera = Date, salto = 15 * 86400000;
  globalThis.Date = class extends Vera { constructor(...a) { if (a.length) super(...a); else super(Vera.now() + salto); } static now() { return Vera.now() + salto; } };
  try { await cal.syncUser(u); } finally { globalThis.Date = Vera; }
  assert.deepEqual(righe(u).map((e) => e.title), ['Corso finito']);
});

test('un calendario lento non fa aspettare gli altri dello stesso utente', async () => {
  const { d, u } = await collegato('svelto');
  cal.register({ id: 'lento', label: 'Lento', enabled: () => true, pollMs: () => 180000, calendar: () => 'x', account: async () => 'x', pull: () => new Promise((r) => setTimeout(r, 1500)), push: async () => null, remove: async () => {} });
  db.raw.prepare("INSERT INTO cal_links (user_id, provider, account, secret, state, created_at) SELECT user_id, 'lento', account, secret, '{}', created_at FROM cal_links WHERE user_id = ?").run(u);
  await cal.syncUser(u, 'caldav');
  const giro = cal.syncUser(u, 'lento');
  db.applyChanges(u, { events: [evento({ title: 'Subito fuori' })] });
  cal.kick(u, 10);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok([...d.objs.values()].some((o) => /Subito fuori/.test(o.ics)));
  await giro;
});

// ── Posta ────────────────────────────────────────────────────
test('mail in arrivo: con un errore passeggero il task si crea al giro dopo; se fallisce sempre si smette', async () => {
  const u = utente('posta'), lette = [];
  db.setSetting('mail:capo@azienda.it', String(u));
  let uid = 1;
  const fonte = () => Buffer.from(`From: capo@azienda.it\r\nTo: raptor@x.it\r\nSubject: Contratto ${uid}\r\nMessage-ID: <${uid}@x>\r\n\r\nTesto\r\n`);
  require('imapflow').ImapFlow = class { on() {} async connect() {} async getMailboxLock() { return { release() {} }; } async search() { return lette.includes(uid) ? [] : [uid]; }
    async fetchOne() { return { source: fonte() }; } async messageFlagsAdd(x) { lette.push(x); } async logout() {} close() {} };
  const vera = db.createTaskWithReminders, conta = () => db.raw.prepare("SELECT COUNT(*) AS n FROM tasks WHERE user_id = ? AND deleted = 0").get(u).n, log = console.error;
  console.error = () => {};
  try {
    db.createTaskWithReminders = () => { throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' }); };
    await mail.poll();
    assert.deepEqual([lette, conta()], [[], 0]);
    db.createTaskWithReminders = vera;
    await mail.poll();
    assert.deepEqual([lette, conta()], [[1], 1]);
    uid = 2;
    db.createTaskWithReminders = () => { throw new Error('sempre'); };
    for (let i = 0; i < 8 && !lette.includes(2); i++) await mail.poll();
    assert.deepEqual([lette, conta()], [[1, 2], 1]);
  } finally { db.createTaskWithReminders = vera; console.error = log; }
});
test('mail in arrivo: se l\'allegato non si salva il task nasce lo stesso', () => {
  const u = utente('allegato'), vera = db.addAttachment, avviso = console.warn;
  db.setSetting('mail:allegati@azienda.it', String(u));
  db.addAttachment = () => { throw Object.assign(new Error('permission denied'), { code: 'EACCES' }); };
  console.warn = () => {};
  try {
    const r = db.inTx(() => mail.taskFromMail({ from: { value: [{ address: 'allegati@azienda.it' }] }, subject: 'Con allegato', text: 'x', attachments: [{ content: Buffer.from('a'), filename: 'a.txt', contentType: 'text/plain' }] }));
    assert.deepEqual([r.task.title, r.files], ['Con allegato', 0]);
  } finally { db.addAttachment = vera; console.warn = avviso; }
});
test('mail in arrivo: se il disco pieno annulla la transazione non si continua a scrivere fuori', () => {
  const u = utente('pieno'), vera = db.addAttachment, avviso = console.warn;
  db.setSetting('mail:pieno@azienda.it', String(u));
  let provati = 0;
  // Come SQLITE_FULL: SQLite ha già annullato tutto quando l'errore arriva.
  db.addAttachment = () => { provati++; db.raw.exec('ROLLBACK'); throw Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' }); };
  console.warn = () => {};
  const a = { content: Buffer.from('a'), filename: 'a.txt', contentType: 'text/plain' };
  try {
    assert.throws(() => db.inTx(() => mail.taskFromMail({ from: { value: [{ address: 'pieno@azienda.it' }] }, subject: 'Disco pieno', text: 'x', attachments: [a, a, a] })), /disk is full/);
  } finally { db.addAttachment = vera; console.warn = avviso; }
  assert.equal(provati, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) n FROM tasks WHERE title = 'Disco pieno'").get().n, 0);
});
