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
  session = await ctx.storageState();
  session.origins = [];
  await ctx.close();
}
async function login(ctx) {
  const p = await ctx.newPage();
  p.on('pageerror', (e) => console.error('[pagina]', e.message));
  await p.goto(BASE + '/');
  await p.waitForSelector('[data-open]', { state: 'attached', timeout: 8000 }).catch(() => {});
  await wait(p, 800);
  return p;
}
async function settings(p, key) {
  if (await p.isVisible('#deskHead')) await p.click('#deskHead [data-act="settings"]');
  else { await p.click('#headMain [data-act="listMenu"]'); await wait(p, 300); await p.click('#sideBody [data-pk]:has-text("Impostazioni")'); }
  await wait(p, 500);
  if (key) { await p.click(`#sideBody [data-s="${key}"]`); await wait(p, 600); }
}

(async () => {
  const browser = await chromium.launch({ args: ['--lang=it-IT'] });
  const desk = { viewport: { width: 1360, height: 860 }, deviceScaleFactor: 1 };
  const phone = { ...devices['Pixel 7'], deviceScaleFactor: 2 };
  let ctx, p;
  await signIn(browser);

  // Accesso
  ctx = await browser.newContext({ ...desk, locale: 'it-IT' });
  p = await ctx.newPage();
  await p.goto(BASE + '/login.html');
  await shot(p, 'accesso');
  await ctx.close();

  // Oggi, chiaro e scuro
  ctx = await context(browser, desk); p = await login(ctx);
  await shot(p, 'oggi');
  // Barra: scrivi come parli
  await p.keyboard.press('n');
  await p.waitForSelector('#fTitle');
  await p.type('#fTitle', 'domani alle 9 verificare il preventivo #bagno +luca %urgente p1 !30m prima', { delay: 5 });
  await shot(p, 'barra');
  await p.keyboard.press('Escape');
  await wait(p);
  if (await p.isVisible('#taskSheet')) await p.keyboard.press('Escape');
  // Task aperto
  await p.click(`[data-open="${IDS.pres}"]`);
  await shot(p, 'task');
  await p.keyboard.press('Escape');
  await wait(p);
  // Impostazioni e registro attività
  await settings(p);
  await shot(p, 'impostazioni');
  await p.keyboard.press('Escape');
  await settings(p, 'activity');
  await shot(p, 'registro', { wait: 1500 });
  await p.keyboard.press('Escape');
  // Condividi un progetto
  await settings(p, 'projects');
  await p.click(`#sideBody [data-pshare="${IDS.projects.sito}"]`);
  await shot(p, 'condividi', { wait: 1500 });
  await ctx.close();

  ctx = await context(browser, desk, { theme: 'dark' }); p = await login(ctx);
  await shot(p, 'oggi-scuro');
  await ctx.close();

  // Prossimi (mese)
  ctx = await context(browser, desk, { tab: 'prossimi', cal: 'month' }); p = await login(ctx);
  await shot(p, 'prossimi');
  await ctx.close();

  // Progetto: Kanban, Gantt, Scrivi in blocco
  const openSito = async (p) => { await p.locator(`[data-proj="${IDS.projects.sito}"]`).first().click(); await wait(p); };
  ctx = await context(browser, desk, { view: 'kanban' }); p = await login(ctx);
  await openSito(p);
  await shot(p, 'kanban');
  await p.keyboard.press('t');
  await shot(p, 'blocco');
  await p.keyboard.press('Escape');
  await ctx.close();
  ctx = await context(browser, desk, { view: 'gantt' }); p = await login(ctx);
  await openSito(p);
  await shot(p, 'gantt', { wait: 1500 });
  await ctx.close();

  // Telefono
  ctx = await context(browser, phone); p = await login(ctx);
  await shot(p, 'telefono-oggi');
  await ctx.close();
  ctx = await context(browser, phone, { theme: 'dark' }); p = await login(ctx);
  await shot(p, 'telefono-oggi-scuro');
  await ctx.close();
  ctx = await context(browser, phone, { tab: 'progetti' }); p = await login(ctx);
  await shot(p, 'telefono-progetti');
  await ctx.close();
  ctx = await context(browser, phone, { tab: 'sveglie', theme: 'dark' }); p = await login(ctx);
  await shot(p, 'telefono-sveglie', { wait: 2000 });
  await ctx.close();

  await browser.close();
})().catch((e) => { console.error(e); process.exit(1); });
