// Inserimento rapido: frasi in italiano → titolo, data, ora, progetto,
// ripetizione e promemoria. Riferimento: sabato 5 dicembre 2026, ore 22:00.
const { test } = require('node:test');
const assert = require('node:assert');
const { parse, dropTime } = require('../public/js/parse.js');
const Ricorrenza = require('../public/js/ricorrenza.js');

const now = new Date(2026, 11, 5, 22, 0);
const projects = [{ id: 'L', name: 'Lavoro' }, { id: 'C', name: 'Casa' }, { id: 'P', name: 'Personale' }];
const p = (text, extra = {}) => parse(text, { now, projects, newProjects: true, ...extra });

function check(text, want, extra) {
  const r = p(text, extra);
  for (const [k, v] of Object.entries(want)) assert.deepStrictEqual(r[k], v, `«${text}»: ${k} = ${JSON.stringify(r[k])}, atteso ${JSON.stringify(v)}`);
  return r;
}

test('la data esce dal titolo', () => {
  check('domani faccio questo', { title: 'Faccio questo', due_date: '2026-12-06', due_time: null });
  check('faccio questo domani', { title: 'Faccio questo', due_date: '2026-12-06' });
  check('preparare report per domani e inviarlo', { title: 'Preparare report e inviarlo', due_date: '2026-12-06' });
  check('dopodomani alle 18 palestra', { title: 'Palestra', due_date: '2026-12-07', due_time: '18:00' });
  check('domani: preparare slide, alle 9', { title: 'Preparare slide', due_date: '2026-12-06', due_time: '09:00' });
});

test('parti del giorno', () => {
  check('oggi sera palestra', { title: 'Palestra', due_date: '2026-12-05', due_time: '19:00' });
  check('domani sera alle 21 cena', { title: 'Sera cena', due_date: '2026-12-06', due_time: '21:00' });
  check('giovedì mattina call', { title: 'Call', due_date: '2026-12-10', due_time: '09:00' });
  check('domani mattina banca', { title: 'Banca', due_date: '2026-12-06', due_time: '09:00' });
  // Come Todoist: niente «stasera», «domattina» e simili.
  for (const t of ['stasera palestra', 'domattina banca', 'stamattina corsa', 'stamani spesa', 'stanotte backup']) check(t, { title: t, due_date: null, due_time: null });
});

test('giorni della settimana', () => {
  check('sabato cinema', { due_date: '2026-12-05' });
  check('questo sabato cinema', { due_date: '2026-12-05' });
  check('mercoledi riunione', { title: 'Riunione', due_date: '2026-12-09' });
  check('entro venerdì consegna', { title: 'Consegna', due_date: '2026-12-11' });
  check('chiamare Mario lunedì alle 3', { title: 'Chiamare Mario', due_date: '2026-12-07', due_time: '03:00' });
  check('lunedì 9:30 standup', { title: 'Standup', due_date: '2026-12-07', due_time: '09:30' });
});

test('date scritte', () => {
  check('dentista 15/12 alle 16', { title: 'Dentista', due_date: '2026-12-15', due_time: '16:00' });
  check('compleanno mamma 3 gennaio', { title: 'Compleanno mamma', due_date: '2027-01-03' });
  check("l'8 dicembre festa", { title: 'Festa', due_date: '2026-12-08' });
  check('il 20 bonifico', { title: 'Bonifico', due_date: '2026-12-20' });
  check('1/1 auguri', { due_date: '2027-01-01' });
  check('15.12.2026 scadenza', { title: 'Scadenza', due_date: '2026-12-15' });
  check('natale regali', { title: 'natale regali', due_date: null });
  check('pagare bolletta entro fine mese', { title: 'Pagare bolletta', due_date: '2026-12-31' });
  check('settimana prossima ferie', { title: 'Ferie', due_date: '2026-12-07' });
});

test('tra quanto', () => {
  check('tra 2 ore richiamare cliente', { title: 'Richiamare cliente', due_date: '2026-12-06', due_time: '00:00' });
  check("tra mezz'ora pausa", { title: 'Pausa', due_date: '2026-12-05', due_time: '22:30' });
  check('fra tre giorni scadenza', { title: 'Scadenza', due_date: '2026-12-08' });
  check('tra una settimana check', { due_date: '2026-12-12' });
  check('tra 1 mese rinnovo', { due_date: '2027-01-05' });
});

test('ore', () => {
  check('alle 9 chiama fornitore', { title: 'Chiama fornitore', due_date: '2026-12-06', due_time: '09:00' });
  check('alle 3 e mezza dentista', { due_time: '03:30' });
  check("all'una pranzo", { title: 'Pranzo', due_time: '01:00' });
  check('a mezzogiorno pranzo', { title: 'Pranzo', due_time: '12:00' });
  check('alle 23 controllo', { due_date: '2026-12-05', due_time: '23:00' });
});

test('ripetizioni', () => {
  check('ogni lunedì riunione alle 9:30', { title: 'Riunione', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_date: '2026-12-07', due_time: '09:30' });
  check('report mensile ogni mese', { title: 'Report mensile', repeat: 'FREQ=MONTHLY', due_date: '2026-12-05' });
  check('backup giorni feriali alle 8', { title: 'Backup', repeat: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', due_time: '08:00' });
  // Alle 22 le 9 sono passate: la prima volta è quella dopo della serie, non domani.
  check('report ogni mese alle 9', { title: 'Report', repeat: 'FREQ=MONTHLY', due_date: '2027-01-05', due_time: '09:00' });
  check('report ogni settimana alle 9', { repeat: 'FREQ=WEEKLY', due_date: '2026-12-12' });
  check('report ogni 2 giorni alle 23', { repeat: 'FREQ=DAILY;INTERVAL=2', due_date: '2026-12-05' });
  check('palestra ogni lunedì ore 18', { title: 'Palestra', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_time: '18:00' });
  check('palestra ogni 2 giorni h 9', { title: 'Palestra', repeat: 'FREQ=DAILY;INTERVAL=2', due_time: '09:00' });
  check('palestra giorni feriali ore 8', { title: 'Palestra', repeat: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', due_time: '08:00' });
  check('affitto ogni 31', { title: 'Affitto', due_date: '2026-12-31' });
  for (const [text, more] of [['affitto ogni 31 alle 9', { due_time: '09:00' }], ['affitto ogni 31 p1', { priority: 1 }], ['affitto ogni 31, p1', { priority: 1 }], ['affitto ogni 31 per 3 mesi', {}], ['affitto ogni 31 {31 gennaio}', { deadline: '2027-01-31' }], ['affitto ogni 31 mattina', { due_time: '09:00' }], ['ogni 31 del mese affitto', {}]])
    check(text, { title: 'Affitto', due_date: '2026-12-31', ...more });
  for (const text of ['leggere ogni 20 pagine', 'pausa ogni 10 km', 'cena ogni 2 weekend', 'pulizie ogni 15 gg', 'acqua ogni 2 notti']) check(text, { title: text, due_date: null, repeat: 'none' });
  for (const span of ['per 1 mese', 'per 3 mesi']) check(`${span} corsa domani`, { title: `P${span.slice(1)} corsa`, due_date: '2026-12-06', repeat: 'none' });
  for (const n of [1, 2, 3]) check(`corso per ${n} mes${n > 1 ? 'i' : 'e'}`, { title: 'Corso', due_date: '2026-12-05', repeat: `FREQ=DAILY;UNTIL=2027${['0105', '0205', '0305'][n - 1]}` });
  for (const text of ['pillola ogni 2 ore', 'farmaco ogni 8 h', 'acqua ogni 30 min', 'pillola ogni 2, 15, 27', 'pillola ogni 2 e 15', 'pillola ogni 30 febbraio', 'pillola ogni 32']) check(text, { title: text, due_date: null, repeat: 'none' });
  check('pillola tutti i giorni alle 21', { title: 'Pillola', repeat: 'FREQ=DAILY', due_time: '21:00' });
});

test('«il 31 di ogni mese»: il giorno resta nella regola', () => {
  const il31 = 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', il15 = 'FREQ=MONTHLY;BYMONTHDAY=15';
  const r = check('il 31 di ogni mese affitto', { title: 'Affitto', repeat: il31, repeat_text: 'il 31 di ogni mese', due_date: '2026-12-31', due_time: null });
  assert.deepStrictEqual(r.tokens.map((x) => [x.kind, x.text]), [['repeat', 'il 31 di ogni mese']]);
  check('il 15 di ogni mese stipendio', { title: 'Stipendio', repeat: il15, due_date: '2026-12-15' });
  check('pagare il 31 di ogni mese affitto', { title: 'Pagare affitto', repeat: il31, due_date: '2026-12-31' });
  check('affitto il 31 di ogni mese alle 9 p1', { title: 'Affitto', repeat: il31, due_date: '2026-12-31', due_time: '09:00', priority: 1 });
  for (const l of ["l'1", 'l’1']) check(`${l} di ogni mese affitto`, { title: 'Affitto', repeat: 'FREQ=MONTHLY;BYMONTHDAY=1', due_date: '2027-01-01' });
  check('entro il 15 di ogni mese affitto', { title: 'Affitto', repeat: il15, due_date: '2026-12-15' });
  check('il 15 di ogni mese alle 9 fino a marzo affitto', { title: 'Affitto', repeat: il15 + ';UNTIL=20270331', due_date: '2026-12-15', due_time: '09:00' });
  check('il 15 di ogni mese dal 20 gennaio affitto', { title: 'Affitto', repeat: il15, due_date: '2027-02-15' });
  // Alle 22 le 9 di oggi sono passate: si parte dal 5 del mese dopo.
  check('il 5 di ogni mese alle 9 affitto', { repeat: 'FREQ=MONTHLY;BYMONTHDAY=5', due_date: '2027-01-05' });
  // Tenuta nel titolo: niente serie, e senza la data torna tutta la frase.
  check('il 31 di ogni mese affitto', { repeat: 'none' }, { ignore: ['il 31 di ogni mese'] });
  check('il 31 di ogni mese affitto', { title: 'il 31 di ogni mese affitto', repeat: 'none', due_date: null }, { ignore: ['il 31 di ogni mese', 'il 31'] });
  // Il resto non cambia.
  for (const t of ['il 15 marzo dentista', 'il 15 di marzo dentista']) check(t, { title: 'Dentista', repeat: 'none', due_date: '2027-03-15' });
  check('il 15 dentista', { title: 'Dentista', repeat: 'none', due_date: '2026-12-15' });
  check('ogni 31 affitto', { title: 'ogni 31 affitto', repeat: 'none', due_date: null });
  check('ogni mese il 31 affitto', { title: 'Affitto', repeat: il31, due_date: '2026-12-31' });
});

test('«il primo di ogni mese» e le altre forme col giorno davanti', () => {
  const m = (x) => 'FREQ=MONTHLY;' + x;
  for (const [frase, repeat, due_date] of [
    ['il primo di ogni mese', m('BYMONTHDAY=1'), '2027-01-01'], ['il primo giorno di ogni mese', m('BYMONTHDAY=1'), '2027-01-01'],
    ["l'ultimo giorno di ogni mese", m('BYMONTHDAY=-1'), '2026-12-31'], ['alla fine di ogni mese', m('BYMONTHDAY=-1'), '2026-12-31'],
    ['il primo lunedì di ogni mese', m('BYDAY=1MO'), '2026-12-07'], ['il 2° martedì di ogni mese', m('BYDAY=2TU'), '2026-12-08'],
    ['il terzo giovedì di ogni mese', m('BYDAY=3TH'), '2026-12-17'], ["l'ultima domenica di ogni mese", m('BYDAY=-1SU'), '2026-12-27'],
    ['il giorno 15 di ogni mese', m('BYMONTHDAY=15'), '2026-12-15'], ['15 di ogni mese', m('BYMONTHDAY=15'), '2026-12-15'],
    ['tutti i 15 di ogni mese', m('BYMONTHDAY=15'), '2026-12-15'],
    ['il 15 di ogni 2 mesi', m('INTERVAL=2;BYMONTHDAY=15'), '2026-12-15'], ['il primo lunedì di ogni due mesi', m('INTERVAL=2;BYDAY=1MO'), '2026-12-07'],
  ]) {
    for (const t of [`${frase} affitto`, `affitto ${frase}`, `entro ${frase} affitto`, `per ${frase} affitto`]) if (!/^(?:entro|per) (?:alla|tutti)/.test(t)) check(t, { title: 'Affitto', repeat, due_date });
    // Barra e campo «Ripeti» danno la stessa regola.
    assert.equal(Ricorrenza.read(frase, '2026-12-05').repeat, repeat, frase);
  }
  // Fuori grammatica: resta tutto nel titolo, senza una serie o una data a metà.
  for (const frase of ['dal 15 di ogni mese', 'dal 15 al 20 di ogni mese', 'al 15 di ogni mese', 'il 15 e il 30 di ogni mese', '15 e 30 di ogni mese', '15 e il 30 di ogni mese', 'tutti i 15 e i 30 di ogni mese', 'del 15 e del 30 di ogni mese',
    'il 5, il 15 e il 25 di ogni mese', 'nei giorni 15 e 30 di ogni mese', 'il primo e il terzo lunedì di ogni mese', 'il quinto lunedì di ogni mese', 'il terzo di ogni mese', 'il 32 di ogni mese']) {
    check(`${frase} affitto`, { title: `${frase} affitto`, repeat: 'none', due_date: null });
    assert.equal(Ricorrenza.read(frase, '2026-12-05'), null, frase);
  }
  check('alle 9 del 15 di ogni mese riunione', { title: 'Riunione', due_time: '09:00', repeat: m('BYMONTHDAY=15'), due_date: '2026-12-15' });
  check("riunione del primo lunedì di ogni mese", { title: 'Riunione', repeat: m('BYDAY=1MO') });
  check("report dell'ultimo giorno di ogni mese", { title: 'Report', repeat: m('BYMONTHDAY=-1') });
  for (const prima of ['prima del 15', 'dopo il 15', 'fino al 15', 'prima della fine', 'della fine', 'dalla fine', 'fino alla fine', 'fino a fine']) check(`${prima} di ogni mese report`, { title: `${prima} di ogni mese report`, repeat: 'none', due_date: null });
  for (const t of ['non oltre il 15', 'entro e non oltre il 15']) check(`${t} di ogni mese affitto`, { title: 'Affitto', repeat: m('BYMONTHDAY=15'), due_date: '2026-12-15' });
  for (const t of ['oltre il 15', 'prima di fine']) check(`${t} di ogni mese affitto`, { title: `${t} di ogni mese affitto`, repeat: 'none', due_date: null });
  // Due ripetizioni: vale la prima, e la data resta la sua.
  check('il 15 di ogni mese affitto e il 20 di ogni mese luce', { title: 'Affitto e il 20 di ogni mese luce', repeat: m('BYMONTHDAY=15'), due_date: '2026-12-15' });
  check('il 15 di ogni mese spesa ogni lunedì', { title: 'Spesa ogni lunedì', repeat: m('BYMONTHDAY=15'), due_date: '2026-12-15' });
  // La fine di «per 3 mesi» è la stessa di «ogni mese il 15 per 3 mesi».
  assert.equal(p('il 15 di ogni mese per 3 mesi affitto').repeat, p('ogni mese il 15 per 3 mesi affitto').repeat);
});

test('un numero o un ordinale che non è un giorno del mese resta com\'era', () => {
  for (const t of ['comprare 15 di ogni tipo', 'il primo capitolo', "l'ultimo giorno di marzo"]) check(t, { title: t, repeat: 'none', due_date: null });
  check('il primo di marzo affitto', { title: 'Affitto', repeat: 'none', due_date: '2027-03-01' });
  const mese = { repeat: 'FREQ=MONTHLY' };
  check('15 mele ogni mese', { title: '15 mele', ...mese });
  check('il primo capitolo di ogni mese', { title: 'Il primo capitolo', ...mese });
  check('alle 15 di ogni mese riunione', { title: 'Riunione', due_time: '15:00', ...mese });
  check('alle 9 e 15 di ogni mese riunione', { title: 'Riunione', due_time: '09:15', ...mese });
  check('venerdì 15 di ogni mese riunione', { title: 'Venerdì di riunione', due_date: '2026-12-15', ...mese });
  check('i primi 15 di ogni mese riunione', { title: 'I primi 15 di riunione', ...mese });
  check('rata 1/15 di ogni mese', { title: 'Rata 1/15', ...mese });
  check('verso le 15 di ogni mese riunione', { title: 'Verso le 15 di riunione', ...mese });
  check('€ 15 di ogni mese', { title: '€ 15', ...mese });
  for (const n of ['n. 15', 'n° 15']) check(`rata ${n} di ogni mese`, { title: `Rata ${n}`, ...mese });
  check('mettere da parte 50 di ogni mese', { title: 'Mettere da parte 50', ...mese });
  check('alle 9:15 di ogni mese riunione', { title: 'Riunione', due_time: '09:15', ...mese });
  check('palazzina 3, il 15 di ogni mese pulizie', { title: 'Palazzina 3, pulizie', repeat: 'FREQ=MONTHLY;BYMONTHDAY=15' });
});

test('un testo ostile non blocca il parser', () => {
  // L'oggetto delle mail arriva senza un limite di lunghezza.
  for (const [pezzo, n] of [[' ', 2000], ['\t', 2000], [',', 2000], ['15 ', 700], ['e ', 1000], ['15 e ', 400], ['il 15, ', 250], ['primo e ', 250], ['di ogni mese ', 150]]) for (const coda of ['x', '15 di ogni mese x']) {
    const da = performance.now();
    p('a' + pezzo.repeat(n) + coda);
    assert.ok(performance.now() - da < 1000, `«${pezzo}» × ${n}: ${Math.round(performance.now() - da)} ms`);
  }
});

test('ripetizioni: inizio e fine scritti dopo l\'ora o la durata', () => {
  const serie = { title: 'Palestra', repeat: 'FREQ=DAILY;UNTIL=20270131' };
  check('palestra ogni giorno alle 18 fino al 31 gennaio', { ...serie, due_date: '2026-12-06', due_time: '18:00', repeat_text: 'ogni giorno fino al 31 gennaio' });
  check('palestra ogni giorno alle 18 per 1 ora fino al 31 gennaio', { ...serie, due_time: '18:00', duration: 60 });
  check('palestra ogni giorno dalle 18 alle 19 dal 10 gennaio fino al 31 gennaio', { ...serie, due_date: '2027-01-10', due_time: '18:00', duration: 60 });
  check('palestra ogni lunedì alle 18 dal 10 gennaio #casa', { title: 'Palestra', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_date: '2027-01-11', project_id: 'C' });
  check('palestra ogni sera fino al 31 gennaio', { ...serie, due_time: '19:00', repeat_text: 'ogni sera fino al 31 gennaio' });
  check('palestra ogni giorno p1 fino al 31 gennaio', { ...serie, priority: 1 });
  // Una parte tenuta nel titolo non limita la serie.
  check('palestra ogni giorno alle 18 fino al 31 gennaio', { title: 'Palestra fino al 31 gennaio', repeat: 'FREQ=DAILY', due_date: '2026-12-06' }, { ignore: ['fino al 31 gennaio'] });
  check('palestra ogni giorno alle 18 fino a marzo', { title: 'Palestra fino a marzo', repeat: 'FREQ=DAILY' }, { ignore: ['fino a marzo'] });
  // Quello che non è un limite resta com'è.
  check('caffè ogni giorno alle 18 da Mario', { title: 'Caffè da Mario', repeat: 'FREQ=DAILY', due_time: '18:00' });
  const t = p('palestra ogni giorno alle 18 fino al 31 gennaio');
  assert.deepStrictEqual(t.tokens.map((x) => x.text), ['ogni giorno', 'alle 18', 'fino al 31 gennaio']);
});

test('promemoria a un\'ora diversa da quella del task', () => {
  check('riunione domani alle 15 !14:00', { title: 'Riunione', due_time: '15:00', remind: 'notify', remind_offset: 60 });
  check('riunione domani alle 15 !16:00', { title: 'Riunione !16:00', due_time: '15:00', remind: 'none', remind_offset: 0 });
  check('riunione domani !14:00', { title: 'Riunione', due_time: '14:00', remind: 'notify', remind_offset: 0 });
});

test('«di N mesi» è una misura, non una data', () => {
  check('garanzia di 6 mesi', { title: 'garanzia di 6 mesi', due_date: null });
  check('garanzia sei mesi', { title: 'Garanzia', due_date: '2027-06-05' });
});

test('promemoria e sveglia con ! (D2)', () => {
  check('domani alle 21 verifica backup NAS #lavoro !30m prima!', { title: 'Verifica backup NAS', due_date: '2026-12-06', due_time: '21:00', project_id: 'L', remind: 'alarm', remind_offset: 30 });
  check("ricordami di pagare l'affitto il 10", { title: "Ricordami di pagare l'affitto", due_date: '2026-12-10', remind: 'none' });
  check('venerdì alle 20 cena !1 ora prima', { title: 'Cena', remind: 'notify', remind_offset: 60 });
  // «prima» si conta dall'ora del task: senza un'ora resta testo.
  check('venerdì cena !1 ora prima', { title: 'Cena !1 ora prima', remind: 'none', due_time: null });
  check('cena !30m prima', { title: 'cena !30m prima', remind: 'none', due_date: null });
  check('cena !30m prima', { title: 'Cena', remind: 'notify', remind_offset: 30 }, { due_date: '2026-12-08', due_time: '20:00' });
  check('!30m prima riunione domani alle 10', { title: 'Riunione', remind: 'notify', remind_offset: 30 });
  check('treno domani !07:00!', { title: 'Treno', remind: 'alarm', remind_offset: 0, due_time: '07:00' });
  check('pagare bolletta !30m', { title: 'Pagare bolletta', remind: 'notify', due_time: '22:30' });
  // Con una data o un'ora «!30m» avvisa fra 30 minuti da adesso (sono le 22:00 del 5) e il task resta dov'è.
  check('riunione domani alle 15 !30m', { title: 'Riunione', due_date: '2026-12-06', due_time: '15:00', remind: 'notify', remind_offset: 16 * 60 + 30 });
  check('riunione domani !30m!', { title: 'Riunione', due_date: '2026-12-06', due_time: null, remind: 'alarm' });
  check('riunione !30m', { title: 'Riunione', due_date: null, remind: 'notify' }, { due_date: '2026-12-08', due_time: '15:00' });
  check('riunione !30m', { title: 'Riunione', due_date: '2026-12-05', due_time: '22:30', remind: 'notify' }, { due_date: '2026-12-05' });
  // Dopo un task singolo resta testo. Su una serie l'istante suona una sola volta.
  check('riunione oggi alle 22:10 !30m', { title: 'Riunione !30m', due_time: '22:10', remind: 'none' });
  check('pillola ogni giorno alle 9 !30m', { title: 'Pillola', repeat: 'FREQ=DAILY', due_time: '09:00', remind: 'none', reminders: [{ type: 'notify', at: '2026-12-05T22:30' }] });
  // Il giorno del chip Data, o quello deciso a parte, vale più di quello che l'ora sottintende.
  const chip = { due_date: '2026-12-08', chip: true };
  check('riunione alle 22:10 !30m', { title: 'Riunione', remind: 'notify', remind_offset: 3 * 1440 - 20 }, chip);
  check('riunione alle 23 !30m', { title: 'Riunione', remind_offset: 3 * 1440 + 30 }, chip);
  check('riunione domani alle 15 !30m', { remind_offset: 16 * 60 + 30 }, chip);
  // Un giorno scritto toglie anche l'ora del chip: l'avviso si conta dalle 9 predefinite, e «prima» non ha un'ora.
  check('riunione domani !30m', { title: 'Riunione', remind_offset: 10 * 60 + 30 }, { ...chip, due_time: '18:00' });
  // Senza un'ora il task di oggi vale fino a sera: «!30m» funziona anche dopo le 9.
  check('riunione oggi !30m', { title: 'Riunione', due_date: '2026-12-05', due_time: null, reminders: [{ type: 'notify', at: '2026-12-05T22:30' }] }, { ...chip, due_time: '23:30' });
  check('riunione oggi !3h', { title: 'Riunione !3h', remind: 'none' });
  // Tolta l'ora a mano, «prima» non ha più un'ora da cui contare; tolta anche la data, «!14:00» non ha un giorno.
  check('riunione domani alle 15 !30m prima!', { title: 'Riunione !30m prima!', reminders: [] }, { decided: { due_time: null } });
  check('riunione !14:00', { title: 'riunione !14:00', reminders: [] }, { decided: { due_date: null, due_time: null } });
  // «!30m» da solo non fissa più l'ora del task se è stata tolta: resta l'avviso fra 30 minuti.
  check('riunione !30m', { title: 'Riunione', due_time: null, reminders: [{ type: 'notify', at: '2026-12-05T22:30' }] }, { decided: { due_time: null } });
  check('riunione !30m', { title: 'Riunione', due_time: null, reminders: [{ type: 'notify', at: '2026-12-05T22:30' }] }, { decided: { due_date: null, due_time: null } });
  check('riunione 31 febbraio ogni lunedì alle 9', { due_date: '2026-12-07', due_time: '09:00', repeat: 'FREQ=WEEKLY;BYDAY=MO' });
  check('riunione domani !30m prima', { title: 'Riunione !30m prima', remind: 'none' }, { ...chip, due_time: '18:00' });
  check('riunione !30m', { remind_offset: 3 * 1440 - 4 * 60 - 30 }, { ...chip, due_time: '18:00' });
  check('riunione domani !30m', { remind_offset: 16 * 60 + 30 }, { chip: true, decided: { due_time: '15:00' } });
  // Un'ora scelta apposta dal selettore resta anche con un giorno scritto; quella scritta prevale.
  const scelta = { ...chip, due_time: '18:00', chipTime: true };
  check('riunione domani !30m', { remind_offset: 19 * 60 + 30 }, scelta);
  check('riunione domani !30m prima', { title: 'Riunione', remind_offset: 30 }, scelta);
  check('riunione domani alle 15 !30m', { due_time: '15:00', remind_offset: 16 * 60 + 30 }, scelta);
  check('riunione domani alle 15 !30m', { remind_offset: 3 * 1440 - 7 * 60 - 30 }, { decided: { due_date: '2026-12-08' } });
  check('riunione alle 23 !30m', { title: 'Riunione', remind: 'none', reminders: [{ type: 'notify', at: '2026-12-05T22:30' }] }, { due_date: '2027-03-15', chip: true });
  check('pillola ogni giorno !30m', { title: 'Pillola', repeat: 'FREQ=DAILY', due_time: '22:30', remind: 'notify' });
  check('pillola !30m', { title: 'Pillola', remind: 'none', reminders: [{ type: 'notify', at: '2026-12-05T22:30' }] }, { due_date: '2026-12-06', due_time: '09:00', repeat: 'FREQ=DAILY' });
  check('backup !ogni giorno alle 21!', { title: 'Backup', remind: 'alarm', repeat: 'FREQ=DAILY', due_date: '2026-12-06', due_time: '21:00' });
  check('metti la sveglia domani alle 6 treno', { title: 'Metti la sveglia treno', remind: 'none', due_time: '06:00' });
  check('domani alle 9 !il giorno prima', { remind: 'notify', remind_offset: 1440 });
  for (const text of ['spesa !!', 'spesa !', 'spesa !1', 'spesa con sveglia', 'spesa !24:00', 'spesa 30 min prima']) check(text, { title: text, remind: 'none' });
});

test('progetti', () => {
  check('#Lav report', { title: 'Report', project_id: 'L', project_name: 'Lavoro' });
  check('cena #amici venerdì', { title: 'Cena', project_id: null, project_name: 'amici' });
  check('cena #amici', { title: 'cena #amici', project_name: null }, { newProjects: false });
});

test('niente falsi positivi', () => {
  check('riunione tra Mario e Luca', { title: 'riunione tra Mario e Luca', due_date: null, remind: 'none' });
  check('aggiornare firmware 1.20', { title: 'aggiornare firmware 1.20', due_time: null });
  check('comprare sveglia', { title: 'comprare sveglia', remind: 'none' });
  check('sistemare notifica email', { title: 'sistemare notifica email', remind: 'none' });
  check('il 31 febbraio test', { due_date: null });
});

test('virgolette e parti da tenere come testo', () => {
  check('comprare "domani" il libro', { title: 'Comprare il libro', due_date: '2026-12-06' });
  check('prova "domani alle 9"', { title: 'Prova', due_date: '2026-12-06', due_time: '09:00' });
  check('riunione "ogni lunedì" alle 9', { title: 'Riunione', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_time: '09:00' });
  check('domani leggere "Oggi"', { title: 'Leggere "Oggi"', due_date: '2026-12-06' });
  check('rivedere "domani" e "oggi"', { title: 'Rivedere e "oggi"', due_date: '2026-12-06' });
  check('comprare "domani" domani', { title: 'comprare "domani" domani', due_date: null }, { ignore: ['domani'] });
  check('x "domani alle 9"', { title: 'x "domani alle 9"', due_time: null }, { ignore: ['domani'] });
  // Un titolo citato non si tocca, anche se dentro c'è una data o un simbolo.
  for (const text of ['leggere "Domani è un altro giorno"', 'vedere "Venerdì 13 di sangue"', 'comprare "%sconto #lavoro"']) check(text, { title: text, due_date: null, labels: [], project_id: null });
  check('leggere "Guerra e pace" domani', { title: 'Leggere "Guerra e pace"', due_date: '2026-12-06' });
  const r = check('domani alle 9 chiama Mario', { due_date: '2026-12-06', due_time: '09:00' });
  assert.deepStrictEqual(r.tokens.map((t) => t.kind), ['date', 'time']);
  check('domani alle 9 chiama Mario', { title: 'Domani chiama Mario', due_date: '2026-12-06', due_time: '09:00' }, { ignore: ['domani'] });
});

test('priorità, ora dopo il giorno, ogni N', () => {
  check('domani 9 chiama fornitore #lavoro p1', { title: 'Chiama fornitore', due_date: '2026-12-06', due_time: '09:00', project_id: 'L', priority: 1 });
  check('p2 rivedere offerta', { title: 'Rivedere offerta', priority: 2 });
  check('urgente chiama Mario', { title: 'urgente chiama Mario', priority: 0 });
  check('priorità bassa leggere report', { title: 'priorità bassa leggere report', priority: 0 });
  check('oggi 15:30 call', { title: 'Call', due_date: '2026-12-05', due_time: '15:30' });
  check('ogni 2 settimane riunione', { title: 'Riunione', repeat: 'FREQ=WEEKLY;INTERVAL=2' });
  check('pulizia filtri ogni tre mesi', { title: 'Pulizia filtri', repeat: 'FREQ=MONTHLY;INTERVAL=3' });
  check('ogni 1 mesi affitto', { title: 'Affitto', repeat: 'FREQ=MONTHLY' });
  check('domani 2 ore di lavoro', { due_time: null });
});

test('luoghi e parole di promemoria restano testo (D2)', () => {
  for (const title of ['quando arrivo a casa compra latte', "chiama Mario quando esco dall'ufficio", 'spesa con notifica', 'spesa svegliami']) {
    check(title, { title, place: null, remind: 'none' });
  }
});

// Issue #21: come Todoist. Riferimento: martedì 8 dicembre 2026, ore 10:00.
const now8 = new Date(2026, 11, 8, 10, 0);
const p8 = (text, extra = {}) => parse(text, { now: now8, projects, ...extra });

test('orologio a 24 ore: niente +12', () => {
  assert.deepEqual([p8('alle 6 palestra').due_date, p8('alle 6 palestra').due_time], ['2026-12-09', '06:00']);
  // La parte del giorno non cambia un'ora scritta: resta nel titolo.
  const r = p8('alle 6 di sera palestra');
  assert.deepEqual([r.due_time, r.title], ['06:00', 'Di sera palestra']);
  assert.deepEqual([p8('domani sera alle 9 cena').due_time, p8('domani sera alle 9 cena').title], ['09:00', 'Sera cena']);
  assert.equal(p8('alle 18 palestra').due_time, '18:00');
  const c = (text, want) => { const r = p8(text); assert.deepEqual([r.due_date, r.due_time, r.repeat, r.title], want, text); };
  c('lunedì sera alle 9 cena', ['2026-12-14', '09:00', 'none', 'Sera cena']);
  c('15 dicembre sera alle 9 cena', ['2026-12-15', '09:00', 'none', 'Sera cena']);
  c('ogni lunedì sera alle 9 cena', ['2026-12-14', '09:00', 'FREQ=WEEKLY;BYDAY=MO', 'Sera cena']);
  c('tutti i giorni alle 9 di sera cena', ['2026-12-09', '09:00', 'FREQ=DAILY', 'Di sera cena']);
  // Come Todoist: «ogni sera alle 9» è ogni giorno alle 9.
  c('ogni sera alle 9 cena', ['2026-12-09', '09:00', 'FREQ=DAILY', 'Cena']);
  c('ogni mattina alle 7 corsa', ['2026-12-09', '07:00', 'FREQ=DAILY', 'Corsa']);
  c('ogni sera cena', ['2026-12-08', '19:00', 'FREQ=DAILY', 'Cena']);
  // Un'ora impossibile resta testo e la parte del giorno vale ancora.
  c('domani sera alle 25 cena', ['2026-12-09', '19:00', 'none', 'Alle 25 cena']);
  c('ogni lunedì sera alle 25', ['2026-12-14', '19:00', 'FREQ=WEEKLY;BYDAY=MO', 'Alle 25']);
  c('domani nel pomeriggio alle 9:75', ['2026-12-09', '12:00', 'none', 'Alle 9:75']);
});

test('«prossimo»: il giorno della settimana dopo', () => {
  assert.equal(p8('venerdì prossimo spesa').due_date, '2026-12-18');
  assert.equal(p8('prossimo lunedì spesa').due_date, '2026-12-14');
  assert.equal(p8('domenica prossima spesa').due_date, '2026-12-20');
  assert.equal(p8('venerdì spesa').due_date, '2026-12-11');
  assert.equal(parse('venerdì prossimo spesa', { now: new Date(2026, 11, 12, 10, 0) }).due_date, '2026-12-18');
});

test('giorno della settimana che non combacia: resta nel titolo', () => {
  const r = p8('lunedì 15 dicembre dentista');
  assert.deepEqual([r.title, r.due_date], ['Lunedì dentista', '2026-12-15']);
  const t = p8('martedì 15 dicembre dentista');
  assert.deepEqual([t.title, t.due_date], ['Dentista', '2026-12-15']);
  const k = p8('lunedì 15 dicembre dentista', { ignore: [r.tokens[0].text] });
  assert.deepEqual([k.title, k.due_date], ['lunedì 15 dicembre dentista', null]);
});

test('tenere nel titolo salta solo un\'occorrenza', () => {
  const r = p8('domani spesa domani', { ignore: ['domani'] });
  assert.deepEqual([r.title, r.due_date], ['Domani spesa', '2026-12-09']);
  const t = p8('domani spesa domani', { ignore: ['domani', 'domani'] });
  assert.deepEqual([t.title, t.due_date], ['domani spesa domani', null]);
});

test('ora già passata: token segnato, data letterale', () => {
  const r = p8('oggi alle 7 chiama');
  assert.deepEqual([r.due_date, r.due_time], ['2026-12-08', '07:00']);
  assert.deepEqual(r.tokens.map((t) => !!t.past), [true, true]);
  assert.ok(!p8('oggi alle 11 chiama').tokens.some((t) => t.past));
  assert.ok(!p8('alle 7 chiama').tokens.some((t) => t.past)); // senza giorno: domani
  assert.ok(!p8('oggi chiama').tokens.some((t) => t.past));
});

test('solo data e ora: titolo vuoto, sveglie e promemoria no', () => {
  assert.equal(p8('venerdì alle 18').title, '');
  assert.equal(p8('domani !06:00!').title, 'Sveglia');
  assert.equal(p8('domani !09:00').title, 'Promemoria');
});

// Issue #18: ore parlate, come Todoist (pomeriggio 12, sera 19, notte 22).
test('ore parlate (#18)', () => {
  const c = (text, want) => {
    const r = p8(text);
    assert.deepEqual([r.due_date, r.due_time, r.title], want, `«${text}»`);
    return r;
  };
  c('alle diciotto chiama', ['2026-12-08', '18:00', 'Chiama']);
  c('alle ventitré chiama', ['2026-12-08', '23:00', 'Chiama']);
  c("all'una pranzo", ['2026-12-09', '01:00', 'Pranzo']);
  c('alle tre e mezza dentista', ['2026-12-09', '03:30', 'Dentista']);
  c('dalle 11-12 riunione', ['2026-12-08', '11:00', 'Riunione']);
  c('dalle 11:30-12:30 riunione', ['2026-12-08', '11:30', 'Riunione']);
  c('dalle undici alle dodici riunione', ['2026-12-08', '11:00', 'Riunione']);
  const r = c('dalle 11 alle 12 riunione', ['2026-12-08', '11:00', 'Riunione']);
  assert.deepEqual(r.tokens.map((t) => [t.kind, t.text]), [['time', 'dalle 11 alle 12']]);
  const p = c('nel pomeriggio call', ['2026-12-08', '12:00', 'Call']);
  assert.deepEqual(p.tokens.map((t) => [t.kind, t.label]), [['part', 'Oggi 12:00']]);
  c('in serata chiama', ['2026-12-08', '19:00', 'Chiama']);
  c('in mattinata banca', ['2026-12-09', '09:00', 'Banca']);
  c('domani nel pomeriggio call', ['2026-12-09', '12:00', 'Call']);
  c('alle 9 in serata cena', ['2026-12-09', '09:00', 'In serata cena']);
  c('alle 21 di Sera cena', ['2026-12-08', '21:00', 'Di Sera cena']);
  c('tra diciotto minuti pausa', ['2026-12-08', '10:18', 'Pausa']);
  c('alle 9 mandare mail', ['2026-12-09', '09:00', 'Mandare mail']);
  c('alle 10 e 11 call', ['2026-12-08', '10:11', 'Call']);
  c("entro l'11 bollette", ['2026-12-11', null, 'Bollette']);
  c('entro alle 17 mail', ['2026-12-08', '17:00', 'Entro mail']);
  c('dalle 21 alle 23 film', ['2026-12-08', '21:00', 'Film']);
  c('dalle 9 alle 11 di sera film', ['2026-12-09', '09:00', 'Di sera film']);
  c('dalle 10 alle 25 x', [null, null, 'dalle 10 alle 25 x']);
  const d = c('domani call nel pomeriggio', ['2026-12-09', '12:00', 'Call']);
  assert.deepEqual(d.tokens.map((t) => t.label), ['Domani', '12:00']);
  // Forme che Todoist non ha: l'ora resta nel titolo.
  c('domani verso le 18 call', ['2026-12-09', null, 'Verso le 18 call']);
  c('domani tra le 10 e le 11 call', ['2026-12-09', null, 'Tra le 10 e le 11 call']);
  for (const t of ['mandare mail a Mario entro le 17', 'dopo pranzo call', 'a fine giornata report', 'leggere le 18 pagine', 'scegliere tra le due opzioni', 'turno di notte', 'ventitre euro', 'allenamento 2 ore tre volte a settimana', "pausa alle un'ora", 'riunione tra Mario e Luca']) c(t, [null, null, t]);
});

// Issue #23: il campo sottotask usa le stesse opzioni e la stessa regola.
test('campo sottotask: solo data e ora non crea nulla (#23)', () => {
  const sub = (text) => parse(text, { now: new Date(2026, 11, 8, 10, 0), projects: [], newProjects: false });
  const vuoto = sub('venerdì alle 18');
  assert.deepEqual([vuoto.title, vuoto.tokens.map((t) => t.kind)], ['', ['date', 'time']]);
  const mario = sub('domani alle 9 chiama Mario');
  assert.deepEqual([mario.title, mario.due_time], ['Chiama Mario', '09:00']);
  assert.equal(sub('domani !06:00!').title, 'Sveglia');
  assert.equal(sub('domani !09:00').title, 'Promemoria');
  assert.equal(sub('comprare latte #Casa').title, 'comprare latte #Casa'); // niente progetti: resta testo
  // Solo priorità o luogo: titolo vuoto ma nessun pezzo usato dal sottotask, che si chiama come il testo.
  assert.deepEqual(sub('Urgente').tokens.map((t) => t.kind), []);
  assert.deepEqual(sub('P1').tokens.map((t) => t.kind), ['priority']);
  assert.deepEqual(sub('quando arrivo a casa').tokens.map((t) => t.kind), []);
});

// Issue #19: date come Todoist. Riferimento: martedì 8 dicembre 2026, ore 10:00.
test('date abbreviate, ISO, ordinali e mesi (#19)', () => {
  const c = (text, want) => { const r = p8(text); assert.deepEqual([r.due_date, r.due_time, r.repeat, r.title], want, text); };
  c('lun alle 9 standup', ['2026-12-14', '09:00', 'none', 'Standup']);
  c('lun. alle 9 standup', ['2026-12-14', '09:00', 'none', 'Standup']);
  c('ven 18 aperitivo', ['2026-12-11', null, 'none', '18 aperitivo']);
  c('gio pom call', ['2026-12-10', null, 'none', 'Pom call']);
  c('ogni lun palestra', ['2026-12-14', null, 'FREQ=WEEKLY;BYDAY=MO', 'Palestra']);
  c('15 mar gita', ['2027-03-15', null, 'none', 'Gita']); // numero davanti: marzo
  c('mar 15 dicembre dentista', ['2026-12-15', null, 'none', 'Mar dentista']);
  c('2026-12-20 scadenza', ['2026-12-20', null, 'none', 'Scadenza']);
  c('il primo dicembre festa', ['2027-12-01', null, 'none', 'Festa']);
  c('il terzo gennaio saldi', ['2027-01-03', null, 'none', 'Saldi']);
  c('il primo del mese affitto', ['2027-01-01', null, 'none', 'Affitto']);
  c('mese prossimo revisione', ['2027-01-08', null, 'none', 'Revisione']); // stesso giorno
  c('anno prossimo bilancio', ['2027-01-01', null, 'none', 'Bilancio']);
  c('tra due mesi rinnovo', ['2027-02-08', null, 'none', 'Rinnovo']);
  // Fine mese: l'ultimo giorno del mese d'arrivo.
  assert.equal(parse('tra 1 mese x', { now: new Date(2027, 0, 31, 10) }).due_date, '2027-02-28');
  assert.equal(parse('tra 1 anno x', { now: new Date(2028, 1, 29, 10) }).due_date, '2029-02-28');
  // Forme che Todoist non ha: restano nel titolo.
  for (const t of ['il secondo piatto', 'terzo set', '2026-13-01 x', 'tra un paio di giorni', 'fra qualche ora', 'inizio mese report', 'metà mese controllo', 'fine anno bilancio']) {
    assert.equal(p8(t).due_date, null, t);
  }
});

test('abbreviazioni, intervalli feriali, ordinali e ISO: casi limite (#19)', () => {
  const c = (text, d, h, r, title = text) => { const x = p8(text); assert.deepEqual([x.due_date, x.due_time, x.repeat, x.title], [d, h, r, title], text); };
  // Un'abbreviazione da sola cede a qualsiasi altra data o ripetizione.
  c('chiama Gio domani', '2026-12-09', null, 'none', 'Chiama Gio');
  c('chiama Gio il 20', '2026-12-20', null, 'none', 'Chiama Gio');
  c('chiama Gio venerdì', '2026-12-11', null, 'none', 'Chiama Gio');
  c('Gio fine mese', '2026-12-31', null, 'none', 'Gio');
  c('Gio ogni lunedì', '2026-12-14', null, 'FREQ=WEEKLY;BYDAY=MO', 'Gio');
  c('lun 2026-12-20', '2026-12-20', null, 'none', 'Lun');
  c('mer lun', '2026-12-09', null, 'none', 'Lun');
  c('sab alle 10 calcetto', '2026-12-12', '10:00', 'none', 'Calcetto');
  c('ven. pom. call', '2026-12-11', null, 'none', 'Pom. call');
  c('ven 18 alle 20', '2026-12-11', '20:00', 'none', '18');
  c('gio 10 dic 2027', '2027-12-10', null, 'none', 'Gio'); // il 10/12/2027 è venerdì
  for (const t of ['dal lun al ven palestra', 'lun-ven palestra', 'lunedì-venerdì palestra']) c(t, '2026-12-08', null, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Palestra');
  c('lun - standup', '2026-12-14', null, 'none', 'Standup');
  c('ven - aperitivo', '2026-12-11', null, 'none', 'Aperitivo');
  c('lun - ven palestra', '2026-12-08', null, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Palestra');
  c('dal lun al ven alle 7 corsa', '2026-12-09', '07:00', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', 'Corsa');
  c('il primo del mese prossimo', '2027-01-01', null, 'none', '');
  c('il primo del prossimo mese', '2027-01-01', null, 'none', '');
  c('il secondo del mese prossimo alle 9', '2027-01-02', '09:00', 'none', '');
  c('release 2026-12-20', '2026-12-20', null, 'none', 'Release');
  for (const t of ['gio-ven palestra', 'v1.2026-12-20', 'ticket 2026-12-20-01', '2026-13-40 bug', 'mar 2027', 'il decimo anniversario', 'torta della pom', 'di pom']) c(t, null, null, 'none');
  assert.equal(parse('mese prossimo', { now: new Date(2027, 0, 31, 10) }).due_date, '2027-02-28');
});

// Punto A della spec #89: l'Aggiunta rapida colora le parole capite usando la
// posizione dei token (start incluso, end escluso, sul testo così com'è).
// Posizioni contate a mano sul testo, non ricalcolate col parser.
const pos = (text, extra) => p(text, extra).tokens.map((t) => [t.kind, t.start, t.end, t.text]);

test('token con posizione: la frase dell\'Aggiunta rapida', () => {
  //            0         1         2         3
  //            0123456789012345678901234567890123456
  assert.deepStrictEqual(pos('domani alle 9 pagare affitto p1 #Cas'), [
    ['date', 0, 6, 'domani'], ['time', 7, 13, 'alle 9'], ['priority', 29, 31, 'p1'], ['project', 32, 36, '#Cas'],
  ]);
});

test('token con posizione: in mezzo, con spazi in testa e in coda', () => {
  //            0         1         2
  //            0123456789012345678901234567
  assert.deepStrictEqual(pos('  chiamare Mario venerdì  '), [['date', 17, 24, 'venerdì']]);
  assert.deepStrictEqual(pos('spesa %casa +Anna !14:00', { people: [{ id: 7, name: 'Anna' }] }), [
    ['label', 6, 11, '%casa'], ['assign', 12, 17, '+Anna'], ['remind', 18, 24, '!14:00'],
  ]);
  assert.deepStrictEqual(pos('palestra ogni lunedì p2'), [['repeat', 9, 20, 'ogni lunedì'], ['priority', 21, 23, 'p2']]);
});

test('token con posizione: i connettori fanno parte della data', () => {
  assert.deepStrictEqual(pos('consegna entro domani'), [['date', 9, 21, 'entro domani']]);
  assert.deepStrictEqual(pos('cena domani sera'), [['date', 5, 16, 'domani sera']]);
});

test('token con posizione: un testo tenuto nel titolo non è un token', () => {
  assert.deepStrictEqual(pos('domani spesa domani', { ignore: ['domani'] }), [['date', 13, 19, 'domani']]);
  assert.deepStrictEqual(pos('comprare "domani" il libro', { ignore: ['domani'] }), []);
  assert.deepStrictEqual(pos('comprare "domani" il libro'), [['date', 10, 16, 'domani']]);
});

test('progetti ed etichette con punteggiatura: il testo che scrive il menu # ritrova quello vero', () => {
  const pr = [{ id: 'p1', name: 'Casa (prova)' }, { id: 'p2', name: "L'orto" }];
  assert.strictEqual(p('spesa #Casa_prova', { projects: pr }).project_id, 'p1');
  assert.strictEqual(p('spesa #Casa_prova', { projects: pr }).project_name, 'Casa (prova)');
  assert.strictEqual(p('spesa #Lorto', { projects: pr }).project_id, 'p2');
  assert.deepStrictEqual(p('spesa %Casa_prova', { labels: ['Casa (prova)'] }).labels, ['Casa (prova)']);
});

test('progetti: il nome esatto vince su uno ridotto a lettere e cifre', () => {
  const pr = [{ id: 'a', name: 'Casa (prova)' }, { id: 'b', name: 'Casa prova' }];
  assert.strictEqual(p('spesa #Casa_prova', { projects: pr }).project_id, 'b');
});

test('etichette: i doppioni si contano sul nome risolto', () => {
  assert.deepStrictEqual(p('x %ab %a-b', { labels: ['ab'] }).labels, ['ab']);
  assert.deepStrictEqual(p('x %Casa_prova %casa-prova', { labels: ['Casa (prova)'] }).labels, ['Casa (prova)']);
});

test('lettere e cifre: la corrispondenza vale solo se è unica', () => {
  const pr = [{ id: 'a', name: 'Casa (prova)' }, { id: 'b', name: 'Casa-prova' }];
  const r = p('spesa #Casaprova', { projects: pr, newProjects: true });
  assert.strictEqual(r.project_id, null);
  assert.deepStrictEqual(r.project_missing, ['Casaprova']);
  assert.deepStrictEqual(p('x %ab', { labels: ['a-b', 'a.b'] }).labels, ['ab']);
});

test('D2, D5 e C3: nuovi simboli, date ambigue e una serie estesa condivisa', () => {
  const d = (text) => parse(text, { now: new Date(2026, 11, 17, 13), projects, people: [{ id: 7, name: 'Luca' }] });
  const task = d('Spesa +luca %casa p4 #Lavoro domani !14:00!');
  assert.deepEqual([task.title, task.labels, task.assignees, task.project_id, task.priority, task.due_time, task.remind],
    ['Spesa', ['casa'], [7], 'L', 0, '14:00', 'alarm']);
  assert.ok(task.tokens.some((t) => t.kind === 'priority' && t.text === 'p4'));
  for (const text of ['Spesa @luca *casa !3', 'Spesa #Casa#Bagno', 'Mar Rosso', 'ogni mar', 'Vigilia di Natale', 'Santo Stefano', 'Epifania', 'Befana', 'merc']) {
    const r = d(text);
    assert.deepEqual([r.title, r.due_date, r.repeat], [text, null, 'none']);
  }
  for (const [text, due, title] of [['gio', '2026-12-17', ''], ['giovedì prossimo', '2026-12-24', ''], ['ven 18', '2026-12-18', '18'],
    ['mart.', '2026-12-22', ''], ['metà gennaio', '2027-01-15', ''], ['prossimo weekend', '2026-12-26', ''], ['più tardi in settimana', '2026-12-19', ''],
    ['un giorno', '2027-02-17', ''], ['due mesi', '2027-02-17', ''], ['Ferragosto', '2027-08-15', ''], ['Capodanno', '2027-01-01', ''], ['San Valentino', '2027-02-14', '']]) {
    const r = d(text); assert.deepEqual([r.due_date, r.title], [due, title], text);
  }
  // «Più tardi in settimana» è fra due giorni, da qualunque giorno si scriva.
  for (let i = 14; i <= 20; i++) assert.equal(parse('spesa più tardi in settimana', { now: new Date(2026, 11, i, 13) }).due_date, `2026-12-${i + 2}`);
  // Il weekend è il primo sabato, oggi compreso: di domenica è quello dopo.
  for (const [day, due] of [[18, 19], [19, 19], [20, 26]]) assert.equal(parse('gita questo weekend', { now: new Date(2026, 11, day, 13) }).due_date, `2026-12-${due}`);
  assert.deepEqual([d('di pomeriggio').due_date, d('di pomeriggio').due_time], ['2026-12-18', '12:00']);
  const rec = d('Annaffia ogni! 3 giorni feriali dal 20 al 31 dicembre');
  assert.deepEqual([rec.title, rec.due_date, rec.repeat, rec.repeat_from, rec.repeat_step, rec.repeat_text],
    ['Annaffia', '2026-12-21', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR;UNTIL=20261231', 'completion', 3, 'ogni! 3 giorni feriali dal 20 al 31 dicembre']);
  for (const text of ['Test ogni! lunedì', 'Test ogni 14 gen, 14 apr']) assert.equal(d(text).title, text);
});

test('dopo la ripetizione «da» e un nome restano nel titolo (#252)', () => {
  const lun = { title: 'Lezione da Mario', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_date: '2026-12-07' };
  check('Lezione ogni lunedì da Mario', lun);
  check('Affitto il 15 di ogni mese da Mario', { title: 'Affitto da Mario', repeat: 'FREQ=MONTHLY;BYMONTHDAY=15', due_date: '2026-12-15' });
  check('Lezione ogni lunedì da domani', { title: 'Lezione', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_date: '2026-12-07' });
  // Con un nome valgono i simboli e un'ora dopo.
  check('Lezione ogni lunedì da Mario #casa', { ...lun, project_id: 'C' });
  check('Lezione ogni lunedì da Mario Rossi alle 18:30 p2', { title: 'Lezione da Mario Rossi', repeat: 'FREQ=WEEKLY;BYDAY=MO', due_time: '18:30', priority: 2 });
  check('Lezione ogni lunedì da Mario !30m prima alle 18 %scuola', { ...lun, due_time: '18:00', remind_offset: 30, labels: ['scuola'] });
  check('Lezione ogni lunedì da Domenico', { title: 'Lezione da Domenico', repeat: 'FREQ=WEEKLY;BYDAY=MO' });
  check('Lezione ogni lunedì fino al 3 marzo da Mario', { ...lun, repeat: 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270303' });
});

test('dopo la ripetizione, «da» con qualunque altra cosa resta tutto nel titolo, senza serie (#252)', () => {
  for (const c of ['il 5', 'un mese', 'Mario sino al 3 marzo', 'Mario sino a marzo', 'Mario fino al 3 marzo', 'Mario fino a marzo', 'Mario dal 3 marzo', 'Mario a partire dall’1 maggio',
    'Mario entro il 3 marzo', 'Mario non oltre il 3 marzo', 'Mario finché non torno', 'Mario al massimo 3 volte', 'Mario per altre 3', 'Mario per altri 3', 'Mario per i prossimi 3',
    'Mario per 3 settimane', 'Mario per 3 sett.', 'Mario per 2 gg', 'Mario per tre volte', 'Mario 3 volte', 'Mario x3', 'Mario per 10 lezioni', 'Mario per un po\'', 'Mario a marzo',
    'Mario nel 2027', 'Mario prima del 3 marzo', 'Mario dopo il 3 marzo', 'Mario solo d’estate', 'Mario, porta il libro', 'Mario Rossi Bianchi Verdi', 'Mario domani', 'Mario martedì', 'stasera', 'Natale', 'Pasqua', 'Epifania', 'Carnevale', 'Mario sinché torno', 'Mario fintantoché torno',
    'Mario alle 18 fino al 3 marzo', 'Mario alle 18 per 10 lezioni']) {
    const t = `Lezione ogni lunedì da ${c}`;
    check(t, { title: t, repeat: 'none' });
  }
  // Dopo un simbolo vale la stessa prudenza: nessuna serie, come nella 0.6.1.
  check('Lezione ogni lunedì da Mario #casa fino al 3 marzo', { repeat: 'none' });
});

test('«!14:00» con un’ora scelta apposta è solo l’avviso', () => {
  const con = (due_time, x = {}) => p('Cose domani !14:00', { chip: true, due_time, ...x });
  const r = con('16:00', { chipTime: true });
  assert.deepEqual([r.title, r.due_time, r.remind, r.remind_offset], ['Cose', null, 'notify', 120]);
  assert.equal(con(null, { chipTime: true }).due_time, '14:00');
  assert.equal(con('13:00', { chipTime: true }).remind, 'none', 'dopo l’ora del task resta testo');
});

test('dropTime: escono solo le parole dell’ora, il giorno e la serie restano', () => {
  const now = new Date(2026, 11, 14, 10, 0), casi = {
    'Uno ogni lunedì sera': 'Uno ogni lunedì', 'Uno ogni sera': 'Uno ogni giorno', 'Uno ogni sera alle 9': 'Uno ogni giorno', 'Uno ogni giorno feriale mattina': 'Uno ogni giorno feriale',
    'Uno ogni weekend sera': 'Uno ogni weekend', 'Uno ogni lunedì sera alle 9': 'Uno ogni lunedì', 'Uno domani sera': 'Uno domani', 'Uno domani alle 18:30 p1': 'Uno domani p1',
    'Uno domani sera alle 9': 'Uno domani', 'Uno domani 9:30-10:00': 'Uno domani', 'Uno stasera': 'Uno stasera', 'Turno di notte domani': 'Turno di notte domani', 'Uno per 2 ore': 'Uno per 2 ore',
  };
  for (const [testo, atteso] of Object.entries(casi)) assert.equal(dropTime(testo, { now }).trim(), atteso, testo);
});

test('promemoria scritti e Avviso di serie (#251)', () => {
  const M = require('../public/js/model.js');
  const use = (text) => {
    const r = p(text);
    return M.newReminders({ ...r, id: 'task' }, 7, r.reminders, +now).map((w) => [w.type, M.reminderSlot(r, w)]);
  };
  assert.deepStrictEqual(use('Riunione domani alle 15 !30m prima'), [
    ['notify', '2026-12-06T14:30'], ['notify', '2026-12-06T15:00'],
  ]);
  assert.deepStrictEqual(use('Riunione domani alle 15 !30m'), [
    ['notify', '2026-12-05T22:30'], ['notify', '2026-12-06T15:00'],
  ]);
  assert.deepStrictEqual(use('Pillola ogni giorno alle 23:40 !30m'), [
    ['notify', '2026-12-05T22:30'], ['notify', '2026-12-05T23:40'],
  ]);
  const r = check('Pillola ogni giorno alle 23:40 !30m !15m prima! !15m prima! !23:40', {
    title: 'Pillola', repeat: 'FREQ=DAILY', reminders: [
      { type: 'notify', at: '2026-12-05T22:30' }, { type: 'alarm', offset_min: 15 }, { type: 'notify', offset_min: 0 },
    ],
  });
  assert.equal(M.newReminders(r, 7, r.reminders, +now).length, 3);
  check('Bolletta !30m! !45m', { due_time: '22:30', reminders: [
    { type: 'alarm', offset_min: 0 }, { type: 'notify', at: '2026-12-05T22:45' },
  ] });
  check('Cena !30m prima !20:00 !16:00', {
    title: 'Cena', due_time: '20:00',
    reminders: [{ type: 'notify', offset_min: 30 }, { type: 'notify', offset_min: 0 }, { type: 'notify', offset_min: 240 }],
  });
});

test('scrivere un anticipo usa la data e l’ora già scelte', () => {
  check('Cena !30m prima !14:00', {
    due_date: null, due_time: null, reminders: [{ type: 'notify', offset_min: 30 }, { type: 'notify', offset_min: 60 }],
  }, { due_date: '2026-12-10', decided: { due_time: '15:00' } });
  check('Pillola ogni giorno alle 9 !30m', {
    due_date: '2026-12-06', reminders: [{ type: 'notify', at: '2026-12-05T22:30' }],
  });
  check('Pillola ogni giorno alle 9 !30m', { title: 'Pillola !30m', reminders: [] }, { singleReminder: true });
});

test('!HH:mm conta i minuti reali nella notte del cambio d’ora', () => {
  const M = require('../public/js/model.js');
  const r = check('X 2026-03-29 alle 03:30 !01:30', {
    reminders: [{ type: 'notify', offset_min: 60 }],
  });
  assert.equal(M.reminderSlot(r, r.reminders[0]), '2026-03-29T01:30');
  check('X ogni domenica alle 03:30 !01:30', {
    due_date: '2026-03-29', reminders: [{ type: 'notify', offset_min: 60 }],
  }, { now: new Date(2026, 2, 23, 2) });
});

test('la serie scritta col solo istante preciso riceve il titolo di ripiego', () => {
  check('ogni giorno alle 23:40 !30m', { title: 'Promemoria', repeat: 'FREQ=DAILY' });
});

test('!30m distingue il giorno scelto dal giorno predefinito della vista', () => {
  const now = new Date(2026, 11, 5, 7);
  const due_date = '2026-12-05';
  check('X !30m', { due_time: null, reminders: [{ type: 'notify', at: due_date + 'T07:30' }] }, { now, due_date, chip: true });
  check('X !30m', { due_time: '07:30', reminders: [{ type: 'notify', offset_min: 0 }] }, { now, due_date });
});

test('le forme ! rimaste nel titolo conservano la punteggiatura', () => {
  for (const literal of ['!14::60', '!12:00:', '!14::60;']) {
    check('X ' + literal + ' !20m', { title: 'X ' + literal, due_time: '22:20' });
  }
});

test('!HH:mm si convalida sulla prima data della serie', () => {
  const now = new Date(2026, 2, 29, 0, 1);
  for (const [text, day] of [
    ['X ogni lunedì alle 03:00 !02:30', '2026-03-30'],
    ['X ogni martedì alle 03:00 !02:15', '2026-03-31'],
    ['X ogni lunedì alle 03:00 !03:15', '2026-03-30'],
  ]) {
    const late = text.endsWith('!03:15');
    check(text, {
      title: late ? 'X !03:15' : 'X', due_date: day, due_time: '03:00',
      reminders: late ? [] : [{ type: 'notify', offset_min: text.endsWith('!02:15') ? 45 : 30 }],
    }, { now });
  }
});

test('la pulizia lascia integre più forme di promemoria invalide', () => {
  for (const text of ['(!14::60)', '!  999999m:', '[!12::00]; (!14:99),', '!  14::60;  (!  25:99):']) {
    check('X ' + text + ' !20m', { title: 'X ' + text.replace(';  (', '; ('), due_time: '22:20' });
  }
});

test('tolta l’ora a mano, nessun promemoria scritto la rimette', () => {
  const decided = { due_time: null };
  check('X domani !14:00 !30m', { title: 'X', due_time: null, reminders: [{ type: 'notify', at: '2026-12-06T14:00' }, { type: 'notify', at: '2026-12-05T22:30' }] }, { decided });
  check('X !30m', { title: 'X', due_time: null }, { decided: { ...decided, due_date: '2026-12-06' } });
});

test('una data impossibile accanto a una serie non blocca la lettura', () => {
  assert.doesNotThrow(() => p('X 31 febbraio ogni lunedì alle 9 !8:30'));
});
