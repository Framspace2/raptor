// Schermate della guida e del mockup: guida l'app vera (server locale con i
// dati di docs/screenshots/dati.js) e salva i PNG in $WORK/png.
// La lancia docs/screenshots/make.sh.
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://localhost:3300';
const OUT = path.join(process.env.WORK || '/tmp', 'png');
const IDS = JSON.parse(fs.readFileSync(path.join(process.env.WORK || '/tmp', 'ids.json'), 'utf8'));
fs.mkdirSync(OUT, { recursive: true });
const wait = (p, ms = 700) => p.waitForTimeout(ms);
const shot = async (p, name, opts = {}) => { await wait(p, opts.wait ?? 900); await p.screenshot({ path: path.join(OUT, name + '.png'), ...opts.shot }); console.log('  ' + name); };

async function context(browser, opts, { theme = 'light', tab = 'oggi', project = null, view = 'kanban', cal = 'week' } = {}) {
  const ctx = await browser.newContext({ locale: 'it-IT', timezoneId: 'Europe/Rome', colorScheme: theme, storageState: session, ...opts });
  await ctx.addInitScript(([theme, tab, project, view, cal]) => {
    if (sessionStorage.getItem('guida')) return;
    sessionStorage.setItem('guida', '1');
    Object.entries({ 'raptor.intro': 'off', 'raptor.tips': '2', 'raptor.theme': theme, 'raptor.tab': tab, 'raptor.projView': view, 'raptor.cal': cal })
      .forEach(([k, v]) => localStorage.setItem(k, v));
    if (project) localStorage.setItem('raptor.openProject', project); else localStorage.removeItem('raptor.openProject');
  }, [theme, tab, project, view, cal]);
  return ctx;
}
// Un solo accesso (il server ne limita il numero): la sessione si riusa.
let session;
async function signIn(browser) {
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  await p.goto(BASE + '/login.html');
  await p.evaluate(async () => fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'anna', password: 'password-della-guida' }) }));
  appToken = await p.evaluate(async () => (await (await fetch('/api/devices', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Telefono di Anna' }) })).json()).token);
  session = await ctx.storageState();
  session.origins = [];
  await ctx.close();
}
async function login(ctx) {
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  // Di prima mattina: la giornata di esempio è ancora da fare.
  await p.clock.setSystemTime(new Date(new Date().setHours(8, 40, 0, 0)));
  p.on('pageerror', (e) => console.error('[pagina]', e.message));
  p.on('requestfailed', (r) => console.error('[rete]', r.url(), r.failure()?.errorText));
  p.on('response', (r) => { if (r.status() >= 400) console.error('[rete]', r.status(), r.url()); });
  await p.goto(BASE + '/');
  await p.waitForFunction(() => document.querySelector('#main')?.children.length, null, { timeout: 8000 });
  await wait(p, 800);
  // L'invito a fare una copia dei dati coprirebbe la giornata.
  const dopo = p.getByRole('button', { name: 'Più tardi', exact: true });
  if (await dopo.isVisible()) { await dopo.click(); await wait(p, 300); }
  return p;
}
// Il telefono mostra l'app: stessa interfaccia, con il ponte Android simulato e
// il server collegato con un codice, a 360 px come nella WebView.
let appToken;
async function appContext(browser, opts) {
  const ctx = await context(browser, { viewport: { width: 360, height: 760 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' }, opts);
  await ctx.addInitScript((server) => {
    localStorage.setItem('raptor.server', JSON.stringify(server));
    localStorage.setItem('raptor.permessi', '1');
    const niente = () => {};
    window.RaptorNative = { isNight: () => false, appVersion: () => '', takeActions: () => '[]', takeWidgetCommand: () => '',
      status: () => '{"notifications":true,"exactAlarms":true,"fullScreen":true,"location":true,"backgroundLocation":true}',
      setReminders: niente, setTheme: niente, setWidget: niente, setPlaces: niente, vibrate: niente };
  }, { url: BASE, token: appToken });
  return ctx;
}
async function settings(p, key) {
  if (await p.isVisible('#deskHead')) await p.click('#deskHead [data-act="settings"]');
  else { await p.click('#headMain [data-act="listMenu"]'); await wait(p, 300); await p.click('#sideBody [data-pk]:has-text("Impostazioni")'); }
  await wait(p, 500);
  if (key) { await p.click(`#sideBody [data-s="${key}"]`); await wait(p, 600); }
}

(async () => {
  const browser = await chromium.launch({ args: ['--lang=it-IT'], channel: process.env.CANALE || undefined });
  const desk = { viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 };
  const phone = { ...devices['Pixel 7'], deviceScaleFactor: 2 };
  await signIn(browser);

  // Ogni scena ha il suo contesto: vanno insieme.
  const scene = [], scena = (f) => scene.push(f());
  const openSito = async (p) => { await p.locator(`[data-proj="${IDS.projects.sito}"]`).first().click(); await wait(p); };
  scena(async () => {
    let ctx, p;
    // Oggi, chiaro e scuro
    ctx = await context(browser, desk); p = await login(ctx);
    await shot(p, 'oggi');
    // Barra: scrivi come parli
    await p.keyboard.press('n');
    await p.waitForSelector('#fTitle');
    await p.type('#fTitle', 'verificare i testi domani alle 9 #sito +luca %urgente p1', { delay: 5 });
    await shot(p, 'barra');
    await p.keyboard.press('Escape');
    await wait(p);
    if (await p.isVisible('#taskSheet')) await p.keyboard.press('Escape');
    // Task aperto
    await p.click(`[data-open="${IDS.pres}"]`);
    await shot(p, 'task');
    await p.keyboard.press('Escape');
    await wait(p);
    // Registro attività
    await settings(p, 'activity');
    await shot(p, 'registro', { wait: 1500 });
    await p.keyboard.press('Escape');
    // Condividi un progetto
    await wait(p);
    await p.locator(`[data-proj="${IDS.projects.sito}"]:visible`).first().click({ button: 'right' });
    await p.getByText('Condividi…', { exact: true }).click();
    await shot(p, 'condividi', { wait: 1500 });
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    ctx = await context(browser, desk, { theme: 'dark' }); p = await login(ctx);
    await shot(p, 'oggi-scuro');
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    // Prossimi (mese)
    ctx = await context(browser, desk, { tab: 'prossimi', cal: 'month' }); p = await login(ctx);
    await shot(p, 'prossimi');
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    // Calendario: la settimana a ore
    // Uno schermo più largo, per far stare tutti i giorni.
    ctx = await context(browser, { ...desk, viewport: { width: 1920, height: 1080 } }); p = await login(ctx);
    await openSito(p);
    await p.getByRole('button', { name: 'Calendario', exact: true }).first().click();
    // La settimana dopo: è piena in qualunque giorno si facciano le schermate.
    await p.locator('[data-hour-nav="1"]').click();
    await shot(p, 'calendario', { wait: 1500 });
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    // Progetto: Kanban, Gantt, Scrivi in blocco
    ctx = await context(browser, desk, { view: 'kanban' }); p = await login(ctx);
    await openSito(p);
    await shot(p, 'kanban');
    await p.keyboard.press('t');
    await shot(p, 'blocco');
    await p.keyboard.press('Escape');
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    ctx = await context(browser, desk, { view: 'gantt' }); p = await login(ctx);
    await openSito(p);
    await shot(p, 'gantt', { wait: 1500 });
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    // Telefono: l'app
    ctx = await appContext(browser); p = await login(ctx);
    await shot(p, 'telefono-oggi');
    await p.locator('nav [data-tab="naviga"]:visible').first().tap();
    await shot(p, 'telefono-naviga');
    await p.locator('nav [data-tab="oggi"]:visible').first().tap();
    await wait(p);
    await p.locator('.fab:visible').first().tap();
    await p.waitForSelector('#qaSheet[open]');
    await p.locator('#qaCampo input:visible, #qaCampo textarea:visible').first().fill('Demo domani alle 9 #Sito p1');
    await shot(p, 'telefono-aggiunta');
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    ctx = await appContext(browser); p = await login(ctx);
    await p.locator(`[data-open="${IDS.pres}"]:visible`).first().tap();
    await p.waitForSelector('#taskSheet[open]');
    await shot(p, 'telefono-task');
    await p.locator('[data-fgv="data"]').tap();
    await p.locator('#sideBody [data-date-picker]').waitFor();
    await p.evaluate(() => { const s = document.getElementById('sideSheet'); for (const e of [s, ...s.querySelectorAll('*')]) if (e.scrollHeight > e.clientHeight + 40 && getComputedStyle(e).overflowY !== 'visible') e.scrollTop = e.scrollHeight; });
    await shot(p, 'telefono-quando');
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    ctx = await appContext(browser, { theme: 'dark' }); p = await login(ctx);
    await shot(p, 'telefono-oggi-scuro');
    await ctx.close();
  });
  scena(async () => {
    let ctx, p;
    ctx = await appContext(browser, { tab: 'sveglie' }); p = await login(ctx);
    await shot(p, 'telefono-sveglie', { wait: 2000 });
    await ctx.close();
  });
  await Promise.all(scene);
  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
