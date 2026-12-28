// Test della logica pura del calendario espandibile di Prossimi (#103).
// Valori letterali indipendenti in fuso Europe/Rome.
process.env.TZ = 'Europe/Rome';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const RC = require('../public/js/calendario.js');
const MODEL = path.join(__dirname, '../public/js/model.js');
const M = require(MODEL);

test('lunediDi: lunedì, infrasettimanali, domenica, cambio mese e cambio anno', () => {
  assert.strictEqual(RC.lunediDi('2026-12-14'), '2026-12-14'); // lunedì
  assert.strictEqual(RC.lunediDi('2026-12-16'), '2026-12-14'); // mercoledì
  assert.strictEqual(RC.lunediDi('2026-12-20'), '2026-12-14'); // domenica
  assert.strictEqual(RC.lunediDi('2026-12-01'), '2026-11-30'); // cambio mese
  assert.strictEqual(RC.lunediDi('2027-01-01'), '2026-12-28'); // venerdì 1 gen 2027
});

test('lunediDi: settimane a cavallo del cambio ora legale (marzo e ottobre)', () => {
  // Marzo 2026: ora legale domenica 29 marzo 2026
  assert.strictEqual(RC.lunediDi('2026-03-29'), '2026-03-23');
  assert.strictEqual(RC.lunediDi('2026-03-30'), '2026-03-30');
  // Ottobre 2026: ora solare domenica 25 ottobre 2026
  assert.strictEqual(RC.lunediDi('2026-10-25'), '2026-10-19');
  assert.strictEqual(RC.lunediDi('2026-10-26'), '2026-10-26');
});

test('settimanaDi: 7 giorni L–D, weekend, etichetta giorno 1 e alternanza mese', () => {
  // Settimana 28 dic 2026 – 3 gen 2027: cavallo anno e mese
  const s = RC.settimanaDi('2026-12-28');
  assert.strictEqual(s.lunedi, '2026-12-28');
  assert.strictEqual(s.giorni.length, 7);
  assert.deepStrictEqual(
    s.giorni.map((g) => g.ymd),
    ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']
  );
  assert.deepStrictEqual(s.giorni.map((g) => g.weekend), [false, false, false, false, false, true, true]);
  assert.deepStrictEqual(s.giorni.map((g) => g.primoDelMese), [false, false, false, false, true, false, false]);
  assert.deepStrictEqual(s.giorni.map((g) => g.meseBreve), ['', '', '', '', 'Gen', '', '']);
  // Dicembre (mese 11): (2026*12+11) % 2 === 1 -> true; Gennaio (mese 0): (2027*12+0) % 2 === 0 -> false
  assert.deepStrictEqual(s.giorni.map((g) => g.meseAlt), [true, true, true, true, false, false, false]);
});

test('finestraSettimane: lunghezza, estremi e indiceCentro esatti', () => {
  const w = RC.finestraSettimane('2026-12-15', 2, 3);
  assert.strictEqual(w.centro, '2026-12-14');
  assert.strictEqual(w.settimane.length, 6);
  assert.strictEqual(w.indiceCentro, 2);
  assert.strictEqual(w.da, '2026-11-30');
  assert.strictEqual(w.a, '2027-01-10');
});

test('meseSettimana: settimana interna, a cavallo e precedenza a sel', () => {
  assert.strictEqual(RC.meseSettimana('2026-12-14').testo, 'Dicembre 2026');
  // 28 dic 2026 – 3 gen 2027: giovedì è 31 dic 2026
  assert.strictEqual(RC.meseSettimana('2026-12-28').testo, 'Dicembre 2026');
  // Se sel è 2 gen 2027 nella stessa settimana, prevale Gennaio 2027
  assert.strictEqual(RC.meseSettimana('2026-12-28', '2027-01-02').testo, 'Gennaio 2027');
  // Se sel è fuori settimana, vale il giovedì
  assert.strictEqual(RC.meseSettimana('2026-12-28', '2027-01-15').testo, 'Dicembre 2026');
});

test('meseGriglia: segue la settimana centrale delle 5 righe visibili', () => {
  const w = RC.finestraSettimane('2026-12-15', 4, 8); // indiceCentro 4 = 2026-12-14
  // indiceAlto 3 -> riga centrale 5 = 2026-12-21 -> Dicembre 2026
  assert.strictEqual(RC.meseGriglia(w.settimane, 3, 5).testo, 'Dicembre 2026');
  // indiceAlto 5 -> riga centrale 7 = 2027-01-04 -> Gennaio 2027
  assert.strictEqual(RC.meseGriglia(w.settimane, 5, 5).testo, 'Gennaio 2027');
});

test('indiceInizioMese: allinea alla prima settimana del mese o fa fallback vicino alla vista', () => {
  const w = RC.finestraSettimane('2026-12-15', 16, 24);
  // 14 dic 2026 è nella 3a settimana di dicembre -> inizia dal lunedì della settimana di 1 dic (2026-11-30)
  const idx = RC.indiceInizioMese(w.settimane, '2026-12-14', 5);
  assert.strictEqual(w.settimane[idx].lunedi, '2026-11-30');
  // 28 dic 2026 è la 5a settimana di dicembre -> rientra in [0..4] da 2026-11-30
  const idxFine = RC.indiceInizioMese(w.settimane, '2026-12-28', 5);
  assert.strictEqual(w.settimane[idxFine].lunedi, '2026-11-30');
  // Se la prima settimana del mese è fuori dalla finestra, ripiega sulla riga precedente a lunediVista
  const wCorto = RC.finestraSettimane('2026-03-25', 2, 4); // centro 2026-03-23 all'indice 2; 2026-02-23 è fuori finestra
  const idxFallback = RC.indiceInizioMese(wCorto.settimane, '2026-03-23', 5);
  assert.strictEqual(wCorto.settimane[idxFallback].lunedi, '2026-03-16');
});

test('settimanaAllaChiusura: torna alla settimana di partenza, se non si è toccato un giorno o scorso altrove', () => {
  const { settimane } = RC.finestraSettimane('2026-12-21', 16, 24), alto = RC.indiceInizioMese(settimane, '2026-12-21');
  assert.equal(settimane[alto].lunedi, '2026-11-30');
  const chiudi = (o) => RC.settimanaAllaChiusura({ settimane, indiceAlto: alto, apertura: { lunedi: '2026-12-21', sel: null }, ...o });
  assert.equal(chiudi({}), '2026-12-21');
  assert.equal(chiudi({ sel: '2026-12-09' }), '2026-12-07'); // toccato nel mese
  // Il giorno era scelto già prima, in un'altra settimana: non sposta quella in vista.
  assert.equal(chiudi({ sel: '2026-12-09', apertura: { lunedi: '2026-12-21', sel: '2026-12-09' } }), '2026-12-21');
  assert.equal(chiudi({ indiceAlto: alto + 9 }), settimane[alto + 11].lunedi); // scorso altrove
  assert.equal(chiudi({ sel: '2026-12-09', apertura: null }), '2026-12-07');
});

test('mostraTornaOggi: chiuso ed espanso con e senza selezione', () => {
  const OGGI = '2026-12-15';
  // Chiuso sulla settimana corrente
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-12-14', oggi: OGGI, sel: null, espanso: false }), false);
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-12-14', oggi: OGGI, sel: '2026-12-15', espanso: false }), false);
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-12-14', oggi: OGGI, sel: '2026-12-18', espanso: false }), true);
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-12-21', oggi: OGGI, sel: null, espanso: false }), true);

  // Espanso a 5 settimane
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-11-30', oggi: OGGI, sel: null, espanso: true, visibili: 5 }), false);
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-11-30', oggi: OGGI, sel: '2026-12-20', espanso: true, visibili: 5 }), true);
  assert.strictEqual(RC.mostraTornaOggi({ settimanaVista: '2026-12-21', oggi: OGGI, sel: null, espanso: true, visibili: 5 }), true);
});

test('esitoManiglia: soglie distanza, scatto veloce e versi opposti', () => {
  // Da chiuso: apre da +44 px, oppure da +20 px con vy >= 0.45
  assert.strictEqual(RC.esitoManiglia({ espanso: false, dy: 44, vy: 0 }), true);
  assert.strictEqual(RC.esitoManiglia({ espanso: false, dy: 43, vy: 0 }), false);
  assert.strictEqual(RC.esitoManiglia({ espanso: false, dy: 20, vy: 0.45 }), true);
  assert.strictEqual(RC.esitoManiglia({ espanso: false, dy: 19, vy: 0.6 }), false);
  assert.strictEqual(RC.esitoManiglia({ espanso: false, dy: 25, vy: 0.44 }), false);
  assert.strictEqual(RC.esitoManiglia({ espanso: false, dy: 30, vy: -0.8 }), false);

  // Da espanso: chiude da -44 px, oppure da -20 px con vy <= -0.45
  assert.strictEqual(RC.esitoManiglia({ espanso: true, dy: -44, vy: 0 }), false);
  assert.strictEqual(RC.esitoManiglia({ espanso: true, dy: -43, vy: 0 }), true);
  assert.strictEqual(RC.esitoManiglia({ espanso: true, dy: -20, vy: -0.45 }), false);
  assert.strictEqual(RC.esitoManiglia({ espanso: true, dy: -19, vy: -0.8 }), true);
  assert.strictEqual(RC.esitoManiglia({ espanso: true, dy: -30, vy: 0.8 }), true);
});

test('serveRicentrare: bordi e zona centrale', () => {
  assert.strictEqual(RC.serveRicentrare(0, 25, 3), true);
  assert.strictEqual(RC.serveRicentrare(2, 25, 3), true);
  assert.strictEqual(RC.serveRicentrare(3, 25, 3), false);
  assert.strictEqual(RC.serveRicentrare(21, 25, 3), false);
  assert.strictEqual(RC.serveRicentrare(22, 25, 3), true);
});

test('statoTrascinamento: apertura segue il dito e tiene visibile la settimana iniziale', () => {
  // rowH 48, 5 righe (240px max), maxDelta 192; idxAlto = 14, idxVista = 16
  const base = { espanso: false, rowH: 48, idxVista: 16, idxAlto: 14, visibili: 5 };
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: 0 }), { h: 48, scrollTop: 768 });
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: -40 }), { h: 48, scrollTop: 768 });
  // dy = 96 -> metà corsa: h = 144, scrollTop = 15 * 48 = 720; settimana 16 occupa [768, 816] ⊂ [720, 864]
  const meta = RC.statoTrascinamento({ ...base, dy: 96 });
  assert.deepStrictEqual(meta, { h: 144, scrollTop: 720 });
  assert.ok(meta.scrollTop <= 16 * 48 && 16 * 48 + 48 <= meta.scrollTop + meta.h);
  // Oltre il massimo (192px) si ferma a 240px e idxAlto * 48 = 672
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: 192 }), { h: 240, scrollTop: 672 });
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: 300 }), { h: 240, scrollTop: 672 });
});

test('statoTrascinamento: chiusura riduce altezza da 240px a 48px', () => {
  const base = { espanso: true, rowH: 48, idxVista: 16, idxAlto: 14, visibili: 5 };
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: 0 }), { h: 240, scrollTop: null });
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: 50 }), { h: 240, scrollTop: null });
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: -100 }), { h: 140, scrollTop: null });
  assert.deepStrictEqual(RC.statoTrascinamento({ ...base, dy: -300 }), { h: 48, scrollTop: null });
});

// Prossimi chiede un giorno alla volta, per 60 giorni. In un processo a parte:
// un ciclo lungo fermerebbe anche il limite di tempo di node:test.
for (const repeat of ['none', 'daily', 'yearly']) for (const [end, last] of [['4000-12-31', '4000-12-31'], ['9999-12-31', '9999-12-31']]) {
  test(`evento dal 2000 al ${end.slice(0, 4)}, ${repeat === 'none' ? 'singolo' : `ripetuto (${repeat})`}: 60 giorni in meno di un secondo`, () => {
    const code = `
      const M = require(process.argv[1]), e = { start_date: '2000-01-01', end_date: process.argv[2], repeat: process.argv[3] };
      const from = performance.now(), days = [];
      for (let i = 0; i < 60; i++) days.push(M.occursOn(e, M.addDays('2026-12-23', i)));
      const ms = performance.now() - from;
      console.log(JSON.stringify({ ms, days, edges: [M.occursOn(e, '2000-01-01'), M.occursOn(e, process.argv[2])] }));`;
    const r = spawnSync(process.execPath, ['-e', code, MODEL, end, repeat], { timeout: 10000, encoding: 'utf8' });
    assert.strictEqual(r.error?.code, undefined, 'il calcolo non finisce: la pagina resterebbe ferma');
    assert.strictEqual(r.status, 0, r.stderr);
    const { ms, days, edges } = JSON.parse(r.stdout);
    assert.deepStrictEqual([days[0], days[59]], ['2026-12-23', '2027-02-20'].map((date) => ({ date, start: '2000-01-01', first: false, last: false })));
    assert.ok(days.every(Boolean));
    assert.deepStrictEqual(edges, [{ date: '2000-01-01', start: '2000-01-01', first: true, last: false }, { date: last, start: '2000-01-01', first: false, last: true }]);
    assert.ok(ms < 1000, `${ms} ms`);
  });
}

test('eventDays: volte che si sovrappongono, primo e ultimo giorno', () => {
  const e = { start_date: '2026-12-01', end_date: '2026-12-10', repeat: 'weekly' };
  assert.deepStrictEqual(M.eventDays(e, '2026-12-14', '2026-12-17').map((d) => [d.date, d.start, d.first, d.last]), [
    ['2026-12-14', '2026-12-08', false, false], ['2026-12-15', '2026-12-08', false, false], ['2026-12-16', '2026-12-08', false, false], ['2026-12-17', '2026-12-08', false, true],
    ['2026-12-15', '2026-12-15', true, false], ['2026-12-16', '2026-12-15', false, false], ['2026-12-17', '2026-12-15', false, false],
  ]);
  assert.strictEqual(M.occursOn({ start_date: '2026-12-01', end_date: '2026-12-03' }, '2026-12-04'), null);
  assert.strictEqual(M.occursOn({ start_date: '2026-12-01', end_date: '2026-12-03' }, '2026-11-30'), null);
});

test('D4: durata visiva predefinita, blocco a mezzanotte e durata a giorni', () => {
  assert.deepEqual(RC.taskSpan({ due_time: '11:00' }), { start: 660, end: 675 });
  assert.deepEqual(RC.taskSpan({ due_time: '23:30', duration: 90, duration_unit: 'minute' }), { start: 1410, end: 1500 });
  assert.equal(RC.taskSpan({ due_time: '09:00', duration: 3, duration_unit: 'day' }), null);
  assert.equal(RC.slot(1), 1425);
  assert.equal(RC.slot(960 / 1440), 960);
});

test('D4: sovrapposizioni affiancate e corsie riutilizzate', () => {
  const ranges = [{ start: 540, end: 630 }, { start: 570, end: 600 }, { start: 600, end: 660 }, { start: 660, end: 690 }];
  assert.deepEqual(RC.overlap(ranges).map(({ lane, lanes }) => [lane, lanes]), [[0, 2], [1, 2], [1, 2], [0, 1]]);
});

test('D4: un evento spostato o allungato usa le date vere di inizio e fine', () => {
  const e = { start_date: '2026-12-17', start_time: '23:30', end_date: '2026-12-18', end_time: '01:00' };
  assert.deepEqual(RC.eventSpan(e, '2026-12-17', '2026-12-18'), { start: 0, end: 60 });
  assert.deepEqual(RC.eventPatch(e, '2026-12-19', 900), { start_date: '2026-12-19', start_time: '15:00', end_date: '2026-12-19', end_time: '16:30' });
  assert.deepEqual(RC.eventPatch(e, '2026-12-19', 1410, 120), { start_date: '2026-12-19', start_time: '23:30', end_date: '2026-12-20', end_time: '01:30' });
});

test('D4: estrae una singola data senza spostare il passo del ricorrente', () => {
  const t = { due_date: '2026-12-17', repeat: 'FREQ=DAILY;INTERVAL=2;UNTIL=20261224' };
  assert.deepEqual(RC.splitTask(t, '2026-12-17'), { series: null, tail: { due_date: '2026-12-19' } });
  assert.deepEqual(RC.splitTask(t, '2026-12-21'), { series: { repeat: 'FREQ=DAILY;INTERVAL=2;UNTIL=20261220', repeat_text: null }, tail: { due_date: '2026-12-23' } });
  assert.deepEqual(RC.splitTask(t, '2026-12-23'), { series: { repeat: 'FREQ=DAILY;INTERVAL=2;UNTIL=20261222', repeat_text: null }, tail: null });
});

test('D4: le durate in giorni accettano solo un rilascio nella riga senza ora', () => {
  assert.equal(RC.canDropTask({ duration: 3, duration_unit: 'day' }, 600), false);
  assert.equal(RC.canDropTask({ duration: 3, duration_unit: 'day' }, null), true);
  assert.equal(RC.canDropTask({ duration: 30, duration_unit: 'minute' }, 600), true);
});

test('D4: il tratto dopo una volta estratta conserva le settimane alternate', () => {
  const task = { due_date: '2026-12-07', repeat: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR' };
  assert.deepEqual(RC.splitTask(task, '2026-12-11').tail, { due_date: '2026-12-21' });
  assert.deepEqual(RC.splitTask({ due_date: '2027-01-31', repeat: 'FREQ=MONTHLY' }, '2027-03-31').tail, { due_date: '2027-04-30' });
});

test('trascinare il pezzo dopo la mezzanotte sposta l\'inizio di quanto si è mosso', () => {
  // 26/12 22:00 → 27/12 02:00, preso dal 27 e abbassato di un'ora.
  assert.deepEqual(RC.dropStart('22:00', '2026-12-26', '2026-12-27', '2026-12-27', 60), { day: '2026-12-26', minute: 23 * 60 });
  assert.deepEqual(RC.dropStart('22:00', '2026-12-26', '2026-12-27', '2026-12-28', 180), { day: '2026-12-28', minute: 60 });
  // Dal primo giorno e verso «Tutto il giorno» resta com'era.
  assert.deepEqual(RC.dropStart('22:00', '2026-12-26', '2026-12-26', '2026-12-25', 600), { day: '2026-12-25', minute: 600 });
  assert.deepEqual(RC.dropStart('22:00', '2026-12-26', '2026-12-27', '2026-12-27', null), { day: '2026-12-26', minute: null });
});
