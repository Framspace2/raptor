const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const M = require('../public/js/model.js');

const sorgente = fs.readFileSync(path.join(__dirname, '../public/js/app.js'), 'utf8');
const funzione = (nome) => sorgente.match(new RegExp(`^  function ${nome}\\([\\s\\S]*?^  \\}`, 'm'))[0];
const costante = (nome) => sorgente.match(new RegExp(`^  const ${nome} = .*;$`, 'm'))[0];
const oggi = '2026-03-20';
const giorno = (n) => M.addDays(oggi, n);
const date = (html) => Array.from(html.matchAll(/data-order="upcoming" data-day="([^"]+)"/g), (m) => m[1]);

function agenda({ partenza = oggi, giorniAgenda = 28, tasks = [], events = [],
  crescita = 1400, server = false, app = false, online = true, stato = {}, soloGiorno = false } = {}) {
  const letture = { task: 0, eventi: 0, occorrenze: 0, ordinamenti: [] };
  const S = {
    hasServer: () => server, isApp: app, status: () => stato, tasks: () => tasks,
    events() { letture.eventi++; return events; },
    sorted(chiave, gruppo, opzioni) {
      assert.equal(chiave, 'upcoming');
      letture.ordinamenti.push(opzioni?.notifica ?? true);
      return M.sortTasks(gruppo);
    },
  };
  const ui = { tab: 'prossimi', sel: soloGiorno ? giorno(1) : null, giorniAgenda, user: {} };
  const nodi = { dataset: { oggi: partenza }, insertAdjacentHTML(dove, html) {
    assert.equal(dove, 'beforeend');
    this.aggiunto = html;
    main.scrollHeight += crescita;
  } };
  const main = { scrollHeight: 1400, scrollTop: 850, clientHeight: 500 };
  const contesto = {
    S, M: { ...M, today: () => partenza, eventDays(...args) { letture.occorrenze++; return M.eventDays(...args); } },
    ui, GIORNI_AGENDA: 28, LIMITE_AGENDA: 728, main, $: () => nodi, hourOn: () => false,
    navigator: { onLine: online }, eventsOn: () => [], rap: () => '', byDue: M.byAuto,
    open() { letture.task++; return tasks; },
    dayLabel: (d) => d, longDate: (d) => d, esc: (s) => s, ic: () => '+',
    eventRowHtml: ({ e, o }) => `<p>${e.title} · ${o.start}</p>`,
    rowHtml: (t) => `<p>${t.title}</p>`,
    emptyHtml: (_, titolo) => `<p>${titolo}</p>`,
  };
  const funzioni = [
    costante('evKey'), costante('byEvent'), costante('taskFuturiAgenda'), costante('agendaOn'), funzione('visibleTasks'),
    funzione('eventsByDay'), funzione('giorniAgendaHtml'), funzione('renderProssimi'), funzione('estendiAgenda'),
    funzione('intervalloAgenda'), funzione('oltreAgenda'), funzione('syncHtml'),
  ].join('\n');
  const html = vm.runInNewContext(`${funzioni}\nrenderProssimi();`, contesto);
  const estendi = () => {
    nodi.aggiunto = '';
    vm.runInContext('estendiAgenda(main);', contesto);
    return nodi.aggiunto;
  };
  return { html, letture, estendi, main, sync: () => vm.runInContext('syncHtml();', contesto), visibili: () => vm.runInContext('visibleTasks();', contesto) };
}

test('28 giorni consecutivi, anche al cambio di mese e ora legale', () => {
  const { html, letture } = agenda();
  assert.deepEqual(date(html), [
    '2026-03-21', '2026-03-22', '2026-03-23', '2026-03-24', '2026-03-25', '2026-03-26', '2026-03-27',
    '2026-03-28', '2026-03-29', '2026-03-30', '2026-03-31', '2026-04-01', '2026-04-02', '2026-04-03',
    '2026-04-04', '2026-04-05', '2026-04-06', '2026-04-07', '2026-04-08', '2026-04-09', '2026-04-10',
    '2026-04-11', '2026-04-12', '2026-04-13', '2026-04-14', '2026-04-15', '2026-04-16', '2026-04-17',
  ]);
  assert.equal((html.match(/data-day="[^"]+"><\/div>/g) || []).length, 28);
  assert.ok(html.indexOf('Niente in arrivo') < html.indexOf(giorno(1)));
  assert.doesNotMatch(html, /Giorno libero|Mostra altre/);
  assert.deepEqual(letture, { task: 1, eventi: 1, occorrenze: 0, ordinamenti: [] });
});

test('il cambio di anno mantiene tutti i giorni in fila', () => {
  const { html } = agenda({ partenza: '2026-12-29' });
  // L'anno si scrive solo quando non è quello di oggi.
  assert.match(html, />2026-12-31<\/h2>/);
  assert.match(html, />2027-01-01 2027<\/h2>/);
  assert.deepEqual(date(html).slice(0, 5), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
});

test('un task oltre i giorni caricati compare solo quando se ne accoda la data', () => {
  const { html, estendi, main, letture } = agenda({ tasks: [{ id: 'lontano', due_date: giorno(30), title: 'Task lontano' }] });
  assert.doesNotMatch(html, /Task lontano|Niente in arrivo/);
  const aggiunto = estendi();
  assert.deepEqual(date(aggiunto), Array.from({ length: 28 }, (_, i) => giorno(29 + i)));
  assert.match(aggiunto, /Task lontano/);
  assert.equal(main.scrollTop, 850);
  assert.deepEqual(letture.ordinamenti, [false]);
});

test('i task senza data non compaiono e non nascondono lo stato vuoto', () => {
  const { html } = agenda({ tasks: [{ title: 'Da collocare' }] });
  assert.doesNotMatch(html, /Senza data|Da collocare/);
  assert.match(html, /Niente in arrivo/);
});

test('un evento lontano conta anche prima di caricare il suo giorno', () => {
  const { html } = agenda({ events: [{ title: 'Evento lontano', start_date: giorno(80) }] });
  assert.doesNotMatch(html, /Evento lontano|Niente in arrivo/);
});

test('gli eventi si vedono anche oltre 60 giorni e una ricorrenza sovrapposta compare una volta al giorno', () => {
  const { html } = agenda({ giorniAgenda: 420, events: [
    { title: 'Ricorrente', start_date: giorno(1), end_date: giorno(2), repeat: 'FREQ=DAILY' },
    { title: 'Evento lontano', start_date: giorno(200) },
  ] });
  assert.equal((html.match(/Ricorrente/g) || []).length, 420);
  assert.match(html, new RegExp(`data-day="${giorno(2)}"><p>Ricorrente · ${giorno(1)}`));
  assert.match(html, new RegExp(`data-day="${giorno(200)}">.*Evento lontano`));
});

test('al tetto seguono solo le date lontane con task o eventi singoli', () => {
  const { html, estendi } = agenda({ giorniAgenda: 700,
    tasks: [{ due_date: giorno(800), title: 'Task molto lontano' }],
    events: [{ title: 'Evento singolo', start_date: giorno(750) },
      { title: 'Ricorrente', start_date: giorno(751), repeat: 'FREQ=DAILY' }],
  });
  assert.equal(date(html).at(-1), giorno(700));
  const aggiunto = estendi();
  assert.deepEqual(date(aggiunto), [...Array.from({ length: 28 }, (_, i) => giorno(701 + i)), giorno(750), giorno(800)]);
  assert.doesNotMatch(aggiunto, /Ricorrente/);
  assert.equal(estendi(), '');
});

test('un ridisegno al tetto conserva i giorni lontani e non ne inserisce di vuoti', () => {
  const { html, estendi } = agenda({ giorniAgenda: 728, tasks: [{ due_date: giorno(900), title: 'Task lontano' }] });
  assert.equal(date(html).length, 729);
  assert.deepEqual(date(html).slice(-2), [giorno(728), giorno(900)]);
  assert.equal(estendi(), '');
});

test('«Modifica come testo» prende anche i task dei giorni non ancora caricati', () => {
  const tasks = [900, 40, 1].map((n) => ({ due_date: giorno(n), title: `Tra ${n}` }));
  const { html, visibili } = agenda({ tasks });
  assert.doesNotMatch(html, /Tra 40/);
  assert.deepEqual(Array.from(visibili(), (t) => t.title), ['Tra 1', 'Tra 40', 'Tra 900']);
});

test('se l’altezza resta ferma si prova ad aggiungere un solo blocco', () => {
  const { estendi, main } = agenda({ crescita: 0 });
  main.clientHeight = 1800;
  assert.equal(date(estendi()).length, 28);
});

test('gli avvisi di sync precedono i giorni solo nell’agenda completa', () => {
  for (const [opzioni, avviso] of [
    [{ online: false }, 'Offline:'],
    [{ app: true, stato: { error: 'Server irraggiungibile' } }, 'Non sincronizzato: Server irraggiungibile'],
  ]) {
    const { html } = agenda({ server: true, ...opzioni });
    assert.ok(html.includes(avviso) && html.indexOf(avviso) < html.indexOf(giorno(1)));
    const singolo = agenda({ server: true, soloGiorno: true, ...opzioni });
    assert.ok(!singolo.html.includes(avviso) && singolo.sync().includes(avviso));
  }
  const conferma = agenda({ server: true, app: true, stato: { lastSync: 1 } });
  assert.doesNotMatch(conferma.html, /Sincronizzato alle/);
  assert.match(conferma.sync(), /Sincronizzato alle/);
});
