const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
const parti = [
  src.slice(src.indexOf('  const IC ='), src.indexOf('  const checkSvg =')),
  src.slice(src.indexOf('  let sideParent'), src.indexOf('  // ── Foglio delle spiegazioni')),
  src.slice(src.indexOf('  function settingText('), src.indexOf('  function calSetupHtml(')),
  src.slice(src.indexOf('  function copyWait('), src.indexOf('  function openRestore(')),
  src.slice(src.indexOf('  function openWorkload('), src.indexOf('  function openStats(')),
];

function pannello({ app = false, server = !app } = {}) {
  const document = { body: {} };
  document.activeElement = document.body;
  let html = '', titolo;
  const timer = [];
  const body = {
    get innerHTML() { return html; },
    set innerHTML(valore) {
      if (document.activeElement === titolo) document.activeElement = document.body;
      html = valore;
      titolo = { id: 'sideSheetTitle', focus() { document.activeElement = this; } };
    },
  };
  const pulsante = { isConnected: true, focus() {} };
  const azioni = {};
  const letture = [];
  const statoLink = { textContent: '' };
  const bottoniLink = { innerHTML: '' };
  const link = {};
  let pagina = false;
  const side = {
    open: false, scrollTop: 0,
    classList: { toggle(_, on) { pagina = on; }, remove() {}, contains: () => pagina },
    addEventListener(tipo, fn) { azioni[tipo] = fn; },
    showModal() { this.open = true; },
    close() { this.open = false; azioni.close(); },
  };
  let rispondi;
  const risposta = new Promise((resolve) => { rispondi = resolve; });
  const api = vm.runInNewContext(parti.join('\n') + '\n({ openSettings, sideBack, head, openExport, openWorkload, openData, openOrganize, copyWait })', {
    side, document, $$: () => [], allPeople: () => [], M: { today: () => '2026-12-31', addDays: () => '2027-01-07' },
    $: (sel) => {
      if (sel === '#sideBody') return body;
      if (sel === '#sideSheetTitle') return titolo;
      if (sel === '[data-exp="back"]') return pulsante;
      if (sel === '#calLink' && body.innerHTML.includes('id="calLink"')) return link;
      if (sel === '#calBtns') return bottoniLink;
      if (sel === 'small') return statoLink;
      return null;
    },
    S: {
      isApp: app, hasServer: () => server, server: () => null, status: () => ({}),
      tasks: () => [], projects: () => [],
      api: (url) => { letture.push(url); return risposta; },
    },
    deskMq: { addEventListener() {} }, appNav: () => app,
    localStorage: { getItem: () => null }, esc: (s) => String(s),
    ui: { user: server ? { username: 'prova', isAdmin: true } : null },
    navigator: {}, pushState: { supported: false }, refreshPush: async () => {},
    nativeStatus: () => ({}), needsAttention: () => true, shared: () => false,
    copyState: () => ({}), updateStatus() {}, setTimeout(fn) { timer.push(fn); },
  });
  const righe = () => [...body.innerHTML.matchAll(/data-s="(group-\d+)"><svg[^>]* aria-hidden="true">((?:<(?:path|circle|rect) [^>]+\/>)+)<\/svg><span class="txt"><b>([^<]+)<\/b>/g)];
  const apri = (nome) => {
    const [, s] = righe().find((r) => r[3] === nome);
    return body.onclick({ target: { closest: (sel) => sel === '[data-s]' ? { dataset: { s } } : null } });
  };
  return { ...api, body, side, letture, statoLink, righe, apri, rispondi, document, pulsante, titolo: () => titolo, eseguiTimer: () => timer.splice(0).forEach((fn) => fn()) };
}

test('le Impostazioni elencano in ordine solo le pagine con voci', async () => {
  const web = pannello();
  web.openSettings();
  assert.deepEqual(web.righe().map((r) => r[3]), ['Account', 'Notifiche', 'Aspetto', 'Organizza', 'Integrazioni', 'I tuoi dati', 'Sistema']);
  assert.equal(new Set(web.righe().map((r) => r[2])).size, 7);
  assert.match(web.body.innerHTML, /<b>Notifiche<\/b><small>Da controllare<\/small>/);
  assert.doesNotMatch(web.body.innerHTML, /data-theme-v|id="linkForm"|data-s="profile"/);
  assert.deepEqual(web.letture, []);

  const app = pannello({ app: true });
  app.openSettings();
  assert.deepEqual(app.righe().map((r) => r[3]), ['Account', 'Notifiche', 'Aspetto', 'Integrazioni', 'I tuoi dati', 'Sistema']);
  await app.apri('Account');
  assert.match(app.body.innerHTML, /id="linkForm"/);
  assert.doesNotMatch(app.body.innerHTML, /setLinkIcon/);
});

test('la freccia del gruppo torna alle Impostazioni e la pagina parte dall’alto', async () => {
  const web = pannello();
  web.openSettings();
  web.side.scrollTop = 90;
  await web.apri('Aspetto');
  assert.equal(web.side.scrollTop, 0);
  assert.match(web.body.innerHTML, /data-side-back aria-label="Indietro"/);
  assert.match(web.body.innerHTML, /id="sideSheetTitle"[^>]*>Aspetto</);
  web.sideBack();
  assert.match(web.body.innerHTML, /id="sideSheetTitle"[^>]*>Impostazioni</);
  assert.doesNotMatch(web.body.innerHTML, /data-side-back/);
  web.sideBack();
  assert.equal(web.side.open, false);
});

test('la risposta del link calendario vale solo nella visita a Integrazioni che l’ha chiesta', async () => {
  const web = pannello();
  web.openSettings();
  await web.apri('Integrazioni');
  assert.deepEqual(web.letture, ['/api/calendar']);
  web.sideBack();
  const indice = web.body.innerHTML;
  web.rispondi({ active: true });
  await Promise.resolve();
  assert.equal(web.body.innerHTML, indice);
  assert.equal(web.statoLink.textContent, '');
});

test('Esporta e Carico di lavoro chiudono da fuori, dalle Impostazioni tornano al gruppo', async () => {
  const p = pannello();
  for (const [apri, gruppo, nome, selettore] of [
    [(back) => p.openExport(back), p.openData, 'I tuoi dati', '[data-exp]'],
    [(back) => p.openWorkload(null, back), p.openOrganize, 'Organizza', '[data-back]'],
  ]) {
    const indietro = () => p.body.onclick({ target: { closest: (sel) => sel === selettore ? { dataset: { exp: 'back' } } : null } });
    apri();
    assert.match(p.body.innerHTML, />Chiudi<\/button>/);
    assert.doesNotMatch(p.body.innerHTML, /data-side-back/);
    if (selettore === '[data-exp]') {
      p.copyWait(p.body, p.pulsante, false);
      assert.equal(p.pulsante.textContent, 'Chiudi');
    }
    await indietro();
    assert.equal(p.side.open, false);

    gruppo();
    apri(gruppo);
    assert.match(p.body.innerHTML, />Indietro<\/button>/);
    if (selettore === '[data-exp]') {
      p.copyWait(p.body, p.pulsante, true);
      assert.equal(p.pulsante.textContent, 'Chiudi');
      p.copyWait(p.body, p.pulsante, false);
      assert.equal(p.pulsante.textContent, 'Indietro');
    }
    await indietro();
    assert.match(p.body.innerHTML, new RegExp(`id="sideSheetTitle"[^>]*>${nome}<`));
    p.side.close();
  }
});

test('un foglio Android già aperto resta un foglio e conserva il ritorno al genitore', async () => {
  const p = pannello({ app: true });
  p.openExport();
  p.openSettings();
  await p.apri('Aspetto');
  assert.equal(p.side.classList.contains('pagina'), false);
  assert.match(p.body.innerHTML, /data-side-back/);
  p.sideBack();
  assert.match(p.body.innerHTML, /id="sideSheetTitle"[^>]*>Impostazioni</);
});

test('il titolo prende e riprende il fuoco nei passaggi interni senza strapparlo a un campo', async () => {
  const p = pannello();
  p.openSettings();
  p.eseguiTimer();
  assert.equal(p.document.activeElement, p.document.body);

  await p.apri('Aspetto');
  p.eseguiTimer();
  assert.equal(p.document.activeElement, p.titolo());
  p.body.innerHTML = p.head('Aspetto', p.openSettings) + '<p>Dati arrivati</p>';
  p.eseguiTimer();
  assert.equal(p.document.activeElement, p.titolo());

  p.sideBack();
  const campo = { id: 'testo' };
  p.document.activeElement = campo;
  p.eseguiTimer();
  assert.equal(p.document.activeElement, campo);
});
