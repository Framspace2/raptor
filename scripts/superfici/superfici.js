// Schermate di Raptor sulle quattro superfici e confronto tra due serie.
//
//   node superfici.js scatta <cartella>
//   node superfici.js confronta <prima> <dopo>
//
// Serve backend/public con python3 -m http.server, apre Chrome di sistema e
// crea da sé i dati di prova (mai task veri), con data e ora fisse: due serie
// scattate dallo stesso codice devono risultare identiche. Vedi LEGGIMI.md.
const { chromium } = require('playwright-core');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PORTA = Number(process.env.PORTA || 8137);
const PUBLIC = path.resolve(__dirname, '../../backend/public');
// Lunedì 14 dicembre 2026, ore 10, fuso di Roma: la data dei dati di prova.
const ADESSO = new Date('2026-12-14T10:00:00+01:00');

// Le quattro superfici: solo «app» ha il ponte nativo simulato.
const SUPERFICI = [
  { nome: 'pc-1280', viewport: { width: 1280, height: 800 }, mobile: false, app: false },
  { nome: 'pc-800', viewport: { width: 800, height: 800 }, mobile: false, app: false },
  { nome: 'telefono', viewport: { width: 412, height: 915 }, mobile: true, app: false },
  { nome: 'app', viewport: { width: 412, height: 915 }, mobile: true, app: true },
];

const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const IDS = { casa: ID(1), lavoro: ID(2), assicurazione: ID(11) };

// Le nove schermate del criterio d'arrivo (spec #89, storia 1).
const tab = (t) => `document.querySelector('.tabs [data-tab="${t}"]').click()`;
const SCHERMATE = [
  ['01-oggi', tab('oggi')],
  ['02-prossimi', tab('prossimi')],
  ['03-sveglie', tab('sveglie')],
  ['04-progetti', tab('progetti')],
  ['05-progetto', `${tab('progetti')}; document.querySelector('[data-proj="${IDS.casa}"]').click()`],
  ['06-aggiunta', `${tab('oggi')}; document.querySelector('[data-act="newTask"]').click()`],
  ['07-dettaglio', `${tab('oggi')}; document.querySelector('#main [data-open="${IDS.assicurazione}"]').click()`],
  ['08-ricerca', `${tab('oggi')}; document.querySelector('#btnSearch').click(); const q = document.querySelector('#q'); q.value = 'bolletta'; q.dispatchEvent(new Event('input', { bubbles: true }))`],
  ['09-impostazioni', `document.querySelector('[data-act="settings"]').click()`],
];

// Gira prima di ogni script della pagina: niente intro né suggerimenti,
// identificativi prevedibili e, nell'app, un RaptorNative finto.
function iniziale(app) {
  localStorage.setItem('raptor.intro', 'off');
  localStorage.setItem('raptor.tips', '2');
  localStorage.setItem('raptor.owner', '1');
  let n = 1000;
  crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
  if (!app) return;
  const fisso = {
    getServer: '', isNight: false, canUpdate: false, appVersion: '0.0.0-prova', takeCompose: false, deviceName: 'Telefono di prova',
    status: JSON.stringify({ notifications: true, exactAlarms: true, fullScreen: true, location: true, backgroundLocation: true }),
  };
  window.RaptorNative = new Proxy({}, { get: (o, k) => (k === 'then' ? undefined : () => (k in fisso ? fisso[k] : '[]')) });
}

// Le GIF della mascotte si animano anche con le animazioni CSS ferme: ogni
// GIF diventa il suo primo fotogramma, sempre lo stesso.
async function fermaGif() {
  const primo = new Map();
  for (const img of document.querySelectorAll('img[src$=".gif"]')) {
    if (!primo.has(img.src)) {
      primo.set(img.src, (async () => {
        const dec = new ImageDecoder({ data: await (await fetch(img.src)).arrayBuffer(), type: 'image/gif' });
        const { image } = await dec.decode({ frameIndex: 0 });
        const c = new OffscreenCanvas(image.displayWidth, image.displayHeight);
        c.getContext('2d').drawImage(image, 0, 0);
        const blob = await c.convertToBlob();
        return URL.createObjectURL(blob);
      })());
    }
    img.src = await primo.get(img.src);
  }
  await Promise.all([...document.images].map((i) => i.decode().catch(() => {})));
}

// Dati di prova, creati con lo stesso store dell'app.
function semina(IDS) {
  const S = window.RaptorStore, M = window.RaptorModel;
  const d = M.today(), dom = M.addDays(d, 1), ieri2 = M.addDays(d, -2), tra3 = M.addDays(d, 3);
  S.saveProject({ id: IDS.casa, name: 'Casa', color: '#5b8c5a', position: 1 });
  S.saveProject({ id: IDS.lavoro, name: 'Lavoro', color: '#2f6f9f', position: 2 });
  const ID = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const t = (n, f) => S.saveTask({ id: ID(n), position: n, created_at: n, ...f });
  t(11, { title: "Rinnovare l'assicurazione auto", project_id: IDS.casa, due_date: d, due_time: '18:00', priority: 1, labels: ['auto'], remind: 'notify', remind_offset: 30, notes: 'Chiedere il preventivo anche alla concorrenza.' });
  t(12, { title: 'Pagare la bolletta della luce', project_id: IDS.casa, due_date: ieri2, priority: 2 });
  t(13, { title: 'Comprare il pane', due_date: d });
  t(14, { title: 'Preparare la riunione di lunedì', project_id: IDS.lavoro, due_date: d, due_time: '09:30', priority: 3 });
  t(15, { title: 'Rispondere a Marco', project_id: IDS.lavoro, due_date: dom });
  t(16, { title: 'Portare la macchina dal meccanico', project_id: IDS.casa, due_date: tra3, due_time: '08:30' });
  t(17, { title: 'Controllare le gomme', project_id: IDS.casa, parent_id: IDS.assicurazione });
  t(18, { title: 'Riordinare la cantina', project_id: IDS.casa });
  S.saveEvent({ id: ID(31), title: 'Dentista', start_date: dom, start_time: '15:00', end_time: '16:00', created_at: 31 });
  S.saveAlarm({ id: ID(41), label: 'Sveglia lavoro', time: '07:00', days: '12345', created_at: 41 });
  S.saveAlarm({ id: ID(42), label: 'Palestra', time: '18:30', days: '24', enabled: 0, created_at: 42 });
}

// Nel browser la pagina chiede chi è l'utente e sincronizza: un server finto
// che risponde il minimo, così non si tocca mai un server vero.
async function serverFinto(route) {
  const p = new URL(route.request().url()).pathname;
  const corpo = p === '/api/me' ? { user: { id: 1, username: 'prova', displayName: 'Prova', isAdmin: false } }
    : p === '/api/sync' ? { rev: 1, tasks: [], projects: [], events: [], alarms: [], conflicts: [] }
    : p === '/api/devices' ? { devices: [] }
    : p === '/api/calendars' ? { calendars: [] }
    : p.endsWith('/attachments') ? { attachments: [] }
    : {};
  await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(corpo) });
}

function avviaServer() {
  const srv = spawn('python3', ['-m', 'http.server', String(PORTA), '--bind', '127.0.0.1'], { cwd: PUBLIC, stdio: 'ignore' });
  return srv;
}
async function aspettaServer() {
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`http://127.0.0.1:${PORTA}/index.html`)).ok) return; } catch { /* non ancora su */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Il server su ${PORTA} non risponde`);
}

async function scatta(cartella) {
  fs.mkdirSync(cartella, { recursive: true });
  const srv = avviaServer();
  const b = await chromium.launch({ executablePath: CHROME, args: ['--lang=it-IT', '--font-render-hinting=none', '--force-color-profile=srgb', '--disable-gpu', '--disable-lcd-text', '--disable-partial-raster', '--disable-skia-runtime-opts'] });
  const errori = [];
  try {
    await aspettaServer();
    for (const s of SUPERFICI) {
      const ctx = await b.newContext({
        viewport: s.viewport, deviceScaleFactor: 1, isMobile: s.mobile, hasTouch: s.mobile,
        locale: 'it-IT', timezoneId: 'Europe/Rome', colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block',
      });
      await ctx.route('**/api/**', serverFinto);
      await ctx.addInitScript(iniziale, s.app);
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errori.push(`${s.nome}: ${e.stack}`));
      p.on('console', (m) => m.type() === 'error' && errori.push(`${s.nome}: ${m.text()}`));
      await p.clock.setFixedTime(ADESSO);
      const apri = async () => {
        await p.goto(`http://127.0.0.1:${PORTA}/`);
        await p.waitForFunction(() => window.raptorBack && document.querySelector('#main').childElementCount > 0);
        await p.evaluate(() => document.fonts.ready);
        await p.waitForTimeout(400);
      };
      await apri();
      await p.evaluate(semina, IDS);
      await p.waitForTimeout(1200); // salvataggio e sincronizzazione finta
      for (const [nome, azione] of SCHERMATE) {
        await apri();
        await p.evaluate(azione);
        await p.waitForTimeout(700);
        await p.evaluate(fermaGif);
        await p.screenshot({ path: path.join(cartella, `${s.nome}--${nome}.png`), animations: 'disabled', caret: 'hide' });
      }
      await ctx.close();
      console.log(`${s.nome}: ${SCHERMATE.length} schermate`);
    }
  } finally {
    await b.close();
    srv.kill();
  }
  if (errori.length) { console.log('Errori nella pagina:'); for (const e of errori) console.log('  ' + e); }
}

// Confronto pixel per pixel, fatto da Chrome stesso (nessuna libreria PNG).
async function confronta(prima, dopo) {
  const nomi = (c) => fs.readdirSync(c).filter((f) => f.endsWith('.png'));
  const tutti = [...new Set([...nomi(prima), ...nomi(dopo)])].sort();
  const b = await chromium.launch({ executablePath: CHROME });
  const p = await b.newPage();
  const diverse = [];
  try {
    for (const f of tutti) {
      const a = path.join(prima, f), d = path.join(dopo, f);
      if (!fs.existsSync(a) || !fs.existsSync(d)) { diverse.push({ f, nota: `manca in ${fs.existsSync(a) ? 'dopo' : 'prima'}` }); continue; }
      const r = await p.evaluate(async ([x, y]) => {
        const px = async (b64) => {
          const img = await createImageBitmap(await (await fetch('data:image/png;base64,' + b64)).blob());
          const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
          c.drawImage(img, 0, 0);
          return c.getImageData(0, 0, img.width, img.height);
        };
        const [i, j] = [await px(x), await px(y)];
        if (i.width !== j.width || i.height !== j.height) return { dim: `${i.width}×${i.height} → ${j.width}×${j.height}` };
        let n = 0, x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
        for (let k = 0; k < i.data.length; k += 4) {
          if (i.data[k] !== j.data[k] || i.data[k + 1] !== j.data[k + 1] || i.data[k + 2] !== j.data[k + 2] || i.data[k + 3] !== j.data[k + 3]) {
            n++;
            const x = (k / 4) % i.width, y = Math.floor(k / 4 / i.width);
            x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
          }
        }
        return { n, tot: i.width * i.height, box: `${x0},${y0}–${x1},${y1}` };
      }, [fs.readFileSync(a).toString('base64'), fs.readFileSync(d).toString('base64')]);
      if (r.dim) diverse.push({ f, nota: `dimensioni diverse ${r.dim}` });
      else if (r.n) diverse.push({ f, nota: `${(100 * r.n / r.tot).toFixed(2)}% di pixel diversi (${r.n}, nel riquadro ${r.box})` });
    }
  } finally { await b.close(); }
  console.log(`${tutti.length} schermate confrontate, ${diverse.length} diverse`);
  for (const x of diverse) console.log(`  ${x.f}: ${x.nota}`);
  // Fuori dall'app non deve cambiare nulla (spec #89, storia 1).
  const fuori = diverse.filter((x) => !x.f.startsWith('app--'));
  if (fuori.length) { console.log(`${fuori.length} diverse fuori dall'app`); process.exitCode = 1; }
}

const [cmd, a, b] = process.argv.slice(2);
if (cmd === 'scatta' && a) scatta(path.resolve(a)).catch((e) => { console.error(e); process.exit(2); });
else if (cmd === 'confronta' && a && b) confronta(path.resolve(a), path.resolve(b)).catch((e) => { console.error(e); process.exit(2); });
else { console.error('Uso: node superfici.js scatta <cartella> | confronta <prima> <dopo>'); process.exit(2); }
