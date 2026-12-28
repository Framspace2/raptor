// Attivare Google, Outlook e CalDAV dalle Impostazioni (ADR 0021). Server vero, servizi finti.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-chiavi-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), ALLOW_HTTP: 'true', TZ: 'Europe/Rome' });
const ENV = ['PUBLIC_URL', 'MS_TENANT_ID', 'MS_CLIENT_ID', 'MS_CLIENT_SECRET', 'MS_REDIRECT_URI', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'CALDAV_ENABLED'];
for (const k of ENV) delete process.env[k];
const { app } = require('../server');
const db = require('../db');
const cal = require('../calsync');
const chiavi = require('../calsync/chiavi');
const M = require('../public/js/model.js');
const { fakeGoogle, res } = require('./finti-calendari');
const { fakeDav } = require('./finto-caldav');

let server, base, boss, other, bossId;
before(async () => {
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  bossId = db.createUser({ username: 'capo', password: 'password-lunga', isAdmin: true }).id;
  const o = db.createUser({ username: 'altra', password: 'password-lunga' });
  boss = db.createDevice(bossId, 'prova'); other = db.createDevice(o.id, 'prova');
});
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
beforeEach(() => { for (const k of ENV) delete process.env[k]; for (const id of ['google', 'outlook', 'caldav']) chiavi.clear(id); db.raw.exec('DELETE FROM cal_links; DELETE FROM cal_map'); cal._setFetch(null); });

const call = async (method, url, body, token = boss) => {
  const r = await fetch(base + url, { method, headers: { ...(token && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) }, body: body && JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, text, body: JSON.parse(text) };
};
const list = (token) => call('GET', '/api/calendars', null, token).then((r) => r.body);
const of = (r, id) => r.setup.find((s) => s.id === id);
const KEYS = { clientId: 'client-1.apps.googleusercontent.com', secret: 'GOCSPX-segretissimo' };
const answers = (json, status = 400) => cal._setFetch(async () => res(status, json));

test('solo un amministratore vede e cambia le chiavi', async () => {
  assert.equal((await list(other)).setup, null);
  assert.equal((await call('PUT', '/api/admin/calendars/google', KEYS, other)).status, 403);
  assert.equal((await call('DELETE', '/api/admin/calendars/google', null, other)).status, 403);
  assert.equal((await call('PUT', '/api/admin/calendars/google', KEYS, null)).status, 401);
  const r = await list();
  assert.deepEqual(r.setup.map((s) => [s.id, s.source, s.kind]), [['outlook', null, 'oauth'], ['google', null, 'oauth'], ['caldav', null, 'password']]);
  assert.deepEqual(r.providers, []);
  assert.equal(of(r, 'google').redirect, base + '/auth/cal/google/callback');
  assert.equal((await call('PUT', '/api/admin/calendars/ics', {})).status, 404);
  assert.equal((await call('PUT', '/api/admin/calendars/constructor', {})).status, 404);
});

test('Google: le chiavi si provano, si salvano cifrate e il segreto non torna mai indietro', async () => {
  answers({ error: 'invalid_client', error_description: 'The OAuth client was not found.' }, 401);
  let r = await call('PUT', '/api/admin/calendars/google', KEYS);
  assert.deepEqual([r.status, /non conosce questo Client ID/.test(r.body.error)], [400, true]);
  answers({ error: 'invalid_client', error_description: 'The provided client secret is invalid.' }, 401);
  assert.match((await call('PUT', '/api/admin/calendars/google', KEYS)).body.error, /Client secret/);
  cal._setFetch(async () => { throw new TypeError('fetch failed'); });
  r = await call('PUT', '/api/admin/calendars/google', KEYS);
  assert.deepEqual([r.status, /non riesce a contattare Google/.test(r.body.error)], [502, true]);
  assert.deepEqual((await list()).providers, []);
  // Il codice di prova è finto: se si lamenta di quello, le chiavi vanno bene.
  let asked;
  cal._setFetch(async (url, o) => { asked = [url, Object.fromEntries(new URLSearchParams(o.body))]; return res(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' }); });
  r = await call('PUT', '/api/admin/calendars/google', { clientId: ` ${KEYS.clientId} `, secret: KEYS.secret + '\n' });
  assert.equal(r.status, 200);
  assert.deepEqual([asked[0], asked[1].client_id, asked[1].client_secret], ['https://oauth2.googleapis.com/token', KEYS.clientId, KEYS.secret]);
  assert.deepEqual(r.body.providers.map((p) => [p.id, p.connected]), [['google', false]]);
  assert.deepEqual([of(r.body, 'google').source, of(r.body, 'google').clientId], ['settings', KEYS.clientId]);
  assert.ok(!r.text.includes(KEYS.secret));
  assert.deepEqual((await list(other)).providers.map((p) => p.id), ['google']);
  const stored = db.getSetting('calendari:google');
  assert.ok(stored && !stored.includes('GOCSPX') && !stored.includes('googleusercontent'));
});

test('segreto vuoto: resta quello salvato; senza le altre chiavi si dice quale manca', async () => {
  answers({ error: 'invalid_grant' });
  assert.match((await call('PUT', '/api/admin/calendars/google', { clientId: 'solo-id' })).body.error, /Manca: Client secret/);
  assert.match((await call('PUT', '/api/admin/calendars/google', { secret: 'solo' })).body.error, /Manca: Client ID/);
  assert.match((await call('PUT', '/api/admin/calendars/google', { clientId: 'con spazio', secret: 'x' })).body.error, /senza spazi/);
  assert.match((await call('PUT', '/api/admin/calendars/google', { clientId: ['a'], secret: { a: 1 } })).body.error, /Manca/);
  await call('PUT', '/api/admin/calendars/google', KEYS);
  assert.equal((await call('PUT', '/api/admin/calendars/google', { clientId: 'client-2', secret: '' })).status, 200);
  assert.deepEqual([chiavi.get('google').clientId, chiavi.get('google').secret], ['client-2', KEYS.secret]);
});

test('il file .env vince, e dalle Impostazioni non si tocca', async () => {
  answers({ error: 'invalid_grant' });
  await call('PUT', '/api/admin/calendars/google', KEYS);
  Object.assign(process.env, { GOOGLE_CLIENT_ID: 'dal-env', GOOGLE_CLIENT_SECRET: 'segreto-env', CALDAV_ENABLED: 'true' });
  const r = await call('GET', '/api/calendars');
  assert.deepEqual(['google', 'caldav', 'outlook'].map((id) => of(r.body, id).source), ['env', 'env', null]);
  assert.ok(!r.text.includes('dal-env') && !r.text.includes('segreto-env') && !r.text.includes(KEYS.clientId));
  assert.equal(chiavi.get('google').clientId, 'dal-env');
  const put = await call('PUT', '/api/admin/calendars/google', KEYS);
  assert.deepEqual([put.status, /\.env/.test(put.body.error)], [409, true]);
  assert.equal((await call('DELETE', '/api/admin/calendars/caldav')).status, 409);
  // A metà non vale: restano quelle salvate.
  delete process.env.GOOGLE_CLIENT_SECRET;
  assert.equal(chiavi.get('google').clientId, KEYS.clientId);
  assert.deepEqual([of(await list(), 'google').missing, of(await list(), 'outlook').missing], [['Client secret'], []]);
});

test('Outlook: Microsoft dice quale chiave è sbagliata', async () => {
  const keys = { tenant: 'azienda.onmicrosoft.com', clientId: 'app-1', secret: 'valore' };
  for (const [code, want] of [['AADSTS90002: Tenant not found', /Tenant ID/], ['AADSTS700016: Application not found', /Client ID/], ['AADSTS7000215: Invalid client secret', /«Value», non «Secret ID»/], ['AADSTS7000222: expired', /scaduto/]]) {
    answers({ error: 'invalid_client', error_description: code });
    const r = await call('PUT', '/api/admin/calendars/outlook', keys);
    assert.equal(r.status, 400); assert.match(r.body.error, want);
  }
  assert.match((await call('PUT', '/api/admin/calendars/outlook', { ...keys, tenant: '../altro' })).body.error, /Tenant ID non valido/);
  const urls = [];
  cal._setFetch(async (url) => { urls.push(url); return res(200, { access_token: 'x' }); });
  assert.equal((await call('PUT', '/api/admin/calendars/outlook', keys)).status, 200);
  assert.deepEqual(urls, ['https://login.microsoftonline.com/azienda.onmicrosoft.com/oauth2/v2.0/token']);
  // Un tenant generico non si può provare: si salva.
  assert.equal((await call('PUT', '/api/admin/calendars/outlook', { ...keys, tenant: 'common' })).status, 200);
  assert.equal(urls.length, 1);
});

test('dalle chiavi salvate al calendario collegato; spento si ferma, riacceso riprende', async () => {
  const g = fakeGoogle('capo@gmail.com'), sent = [];
  cal._setFetch(async (url, o) => { if (String(url).includes('/token')) sent.push(new URLSearchParams(o.body).get('client_id')); return g.fetch(url, o); });
  await call('PUT', '/api/admin/calendars/google', KEYS);
  // Dal browser, con la sessione: si va da Google con il Client ID salvato.
  const login = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'capo', password: 'password-lunga' }) });
  const go = await fetch(base + '/auth/cal/google', { redirect: 'manual', headers: { cookie: login.headers.get('set-cookie').split(';')[0] } }), to = new URL(go.headers.get('location'));
  assert.deepEqual([to.host, to.searchParams.get('client_id'), to.searchParams.get('redirect_uri')], ['accounts.google.com', KEYS.clientId, base + '/auth/cal/google/callback']);
  await cal.finishOAuth(bossId, { provider: 'google', verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  const day = M.addDays(M.today(), 3), e = { id: M.uuid(), title: 'Sopralluogo', start_date: day, start_time: '10:00', end_time: '11:00', updated_at: Date.now() };
  db.applyChanges(bossId, { events: [e] });
  await cal.syncUser(bossId);
  assert.deepEqual(g.in('primary').map((o) => o.summary), ['Sopralluogo']);

  let r = await call('DELETE', '/api/admin/calendars/google');
  assert.deepEqual([r.body.providers.map((p) => [p.id, p.connected, p.off]), r.body.calendars, of(r.body, 'google').source], [[['google', true, true]], [], null]);
  assert.match(r.body.providers[0].error, /Spento su questo server/);
  // Dal servizio spento non partono inviti né risposte.
  assert.deepEqual(db.calendarsOf(bossId).map((c) => [c.id, c.invites]), [['google', 0]]);
  const edit = (title) => { const { rev, user_id, ...cur } = db.raw.prepare('SELECT * FROM events WHERE id = ?').get(e.id); db.applyChanges(bossId, { events: [{ ...cur, title, _base: cur, updated_at: cur.updated_at + 10 }] }); };
  edit('Sopralluogo 2');
  await cal.syncUser(bossId);
  assert.deepEqual([g.in('primary').map((o) => o.summary), db.raw.prepare('SELECT deleted FROM events WHERE id = ?').get(e.id).deleted], [['Sopralluogo'], 0]);

  // Riacceso con un altro Client ID: il token di prima non si usa più.
  sent.length = 0;
  await call('PUT', '/api/admin/calendars/google', { ...KEYS, clientId: 'client-nuovo' });
  await cal.syncUser(bossId);
  assert.deepEqual([g.in('primary').map((o) => o.summary), [...new Set(sent)]], [['Sopralluogo 2'], ['client-nuovo']]);
});

test('una risposta che non parla delle chiavi non le fa salvare', async () => {
  answers({ error: 'invalid_grant' });
  await call('PUT', '/api/admin/calendars/google', KEYS);
  const html = (status) => async () => ({ ok: status < 400, status, headers: new Headers(), json: async () => JSON.parse('<html>'), text: async () => '<html>' });
  const outlook = { tenant: 'azienda.it', clientId: 'app-1', secret: 'valore' };
  for (const f of [html(503), html(403), html(200), async () => res(500, { error: 'internal_failure' }), async () => res(429, { error: 'rate_limit_exceeded' }), async () => res(200, null)]) {
    cal._setFetch(f);
    for (const [id, keys] of [['google', { ...KEYS, clientId: 'sbagliato' }], ['outlook', outlook]]) {
      const r = await call('PUT', '/api/admin/calendars/' + id, keys);
      assert.deepEqual([r.status, /riprova tra poco/.test(r.body.error)], [502, true]);
    }
  }
  assert.deepEqual([chiavi.get('google').clientId, chiavi.get('outlook').source], [KEYS.clientId, null]);
  for (const error of ['deleted_client', 'disabled_client', 'unauthorized_client']) { answers({ error }, 401); assert.equal((await call('PUT', '/api/admin/calendars/google', KEYS)).status, 400); }
  answers({ error: 'unauthorized_client', error_description: 'AADSTS7000112: Application is disabled.' });
  assert.match((await call('PUT', '/api/admin/calendars/outlook', outlook)).body.error, /disattivata/);
});

test('con un altro Client ID chi era collegato lo sa, e ricollegandosi tiene i suoi eventi', async () => {
  const g = fakeGoogle('capo@gmail.com'), day = M.addDays(M.today(), 4);
  // Google: un accesso dato con un Client ID non vale con un altro.
  let owner = KEYS.clientId;
  cal._setFetch(async (url, o) => {
    const q = String(url).includes('/token') && new URLSearchParams(o.body);
    if (q && q.get('grant_type') === 'refresh_token' && q.get('client_id') !== owner) return res(401, { error: 'unauthorized_client', error_description: 'Unauthorized' });
    return g.fetch(url, o);
  });
  await call('PUT', '/api/admin/calendars/google', KEYS);
  await cal.finishOAuth(bossId, { provider: 'google', verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  g.add('primary', { id: 'P1', summary: 'Dentista', start: { dateTime: `${day}T09:00:00`, timeZone: 'Europe/Rome' }, end: { dateTime: `${day}T10:00:00`, timeZone: 'Europe/Rome' } });
  await cal.syncUser(bossId);
  const mine = () => db.raw.prepare("SELECT id, color FROM events WHERE user_id = ? AND deleted = 0 AND title = 'Dentista'").all(bossId);
  const [e] = mine();
  db.raw.prepare("UPDATE events SET color = '#123456' WHERE id = ?").run(e.id);
  const google = () => list().then((r) => r.providers[0]);

  await call('PUT', '/api/admin/calendars/google', { ...KEYS, clientId: 'client-nuovo' });
  await cal.syncUser(bossId);
  let p = await google();
  assert.deepEqual([p.stopped, /Ricollega il calendario/.test(p.error)], [true, true]);
  // Rimesso quello di prima, riparte da solo.
  await call('PUT', '/api/admin/calendars/google', KEYS);
  await cal.syncUser(bossId);
  p = await google();
  assert.deepEqual([p.stopped, p.error], [false, null]);
  await call('PUT', '/api/admin/calendars/google', { ...KEYS, clientId: 'client-nuovo' });
  await cal.syncUser(bossId);
  owner = 'client-nuovo';
  await cal.finishOAuth(bossId, { provider: 'google', verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  await cal.syncUser(bossId);
  p = await google();
  assert.deepEqual([p.stopped, p.error, mine()], [false, null, [{ id: e.id, color: '#123456' }]]);
});

test('a un invito di un calendario spento non si risponde, e il server non lo contatta', async () => {
  const g = fakeGoogle('capo@gmail.com'), day = M.addDays(M.today(), 5), at = (h) => ({ dateTime: `${day}T${h}:00`, timeZone: 'Europe/Rome' });
  cal._setFetch(g.fetch);
  await call('PUT', '/api/admin/calendars/google', KEYS);
  await cal.finishOAuth(bossId, { provider: 'google', verifier: 'v', redirectUri: 'https://x/cb' }, 'code');
  g.add('primary', { id: 'I1', summary: 'Invito', start: at('09:00'), end: at('10:00'), organizer: { email: 'rossi@example.com' }, attendees: [{ email: 'rossi@example.com', organizer: true, responseStatus: 'accepted' }, { email: 'capo@gmail.com', self: true, responseStatus: 'needsAction' }] });
  await cal.syncUser(bossId);
  const id = db.raw.prepare("SELECT id FROM events WHERE title = 'Invito' AND user_id = ?").get(bossId).id;
  await call('DELETE', '/api/admin/calendars/google');
  let calls = 0;
  cal._setFetch(async (...a) => { calls++; return g.fetch(...a); });
  const r = await call('POST', `/api/events/${id}/rsvp`, { response: 'accepted' });
  assert.deepEqual([r.status, /spento/.test(r.body.error), calls], [409, true, 0]);
});

test('CalDAV si accende e si spegne senza chiavi', async () => {
  const d = fakeDav(), input = { url: 'https://dav.example.com/', username: 'marco', password: 'app-pass' };
  cal._setFetch(d.fetch);
  assert.match((await call('POST', '/api/calendars/caldav', input, other)).body.error, /non attivo/);
  assert.deepEqual((await call('PUT', '/api/admin/calendars/caldav', {})).body.providers.map((p) => p.id), ['caldav']);
  assert.equal((await call('POST', '/api/calendars/caldav', input, other)).body.providers[0].connected, true);
  assert.deepEqual((await call('DELETE', '/api/admin/calendars/caldav')).body.providers, []);
});

test('chiavi non più leggibili: il servizio risulta spento e si dice di riscriverle', async () => {
  answers({ error: 'invalid_grant' });
  await call('PUT', '/api/admin/calendars/google', KEYS);
  chiavi.clear('google');
  db.setSetting('calendari:google', 'v1:' + Buffer.alloc(60).toString('base64'));
  const r = await list();
  assert.deepEqual([of(r, 'google').source, of(r, 'google').broken, r.providers], [null, true, []]);
  assert.equal((await call('PUT', '/api/admin/calendars/google', KEYS)).status, 200);
  assert.equal(of(await list(), 'google').broken, false);
});

test('gli indirizzi di ritorno che Google e Microsoft rifiutano', () => {
  const bad = (id, url) => !!chiavi.redirectProblem(id, url);
  for (const h of ['https://192.168.1.20:8443', 'https://[fd00::1]:8443', 'https://raptor:8443', 'https://raptor.lan', 'https://nas.local:8443', 'http://raptor.azienda.it']) assert.equal(bad('google', h + '/x'), true, h);
  for (const h of ['https://raptor.azienda.it', 'https://raptor.azienda.it:8443', 'http://localhost:3000']) assert.equal(bad('google', h + '/x'), false, h);
  assert.deepEqual([bad('outlook', 'https://192.168.1.20:8443/x'), bad('outlook', 'http://raptor.azienda.it/x')], [false, true]);
});
