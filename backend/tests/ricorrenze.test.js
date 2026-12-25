// Ricorrenze (vessel C, spec #137): le tabelle delle risoluzioni C3 (#73),
// C2 (#74), C4 (#108), C5 (#109), C6 (#110) e i casi di #61.
process.env.TZ = 'Europe/Rome';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/model.js');
const R = require('../public/js/ricorrenza.js');
const { parse } = require('../public/js/parse.js');

const OGGI = '2026-12-16'; // mercoledì
// Le prime n date di una frase (o di una regola) da oggi.
function volte(x, n, oggi = OGGI) {
  const r = typeof x === 'string' ? R.read(x, oggi) : x;
  assert.ok(r, `non riconosciuta: ${x}`);
  const out = [];
  for (let d = r.date; d && out.length < n; d = M.nextDue(d, r.repeat, r.repeat_step || 1)) out.push(d);
  return out;
}
// Spunta un task come se oggi fosse quel giorno.
function spunta(t, mock, giorno) {
  mock.timers.enable({ apis: ['Date'], now: new Date(giorno + 'T12:00:00+01:00') });
  try { return M.nextAfterDone(t); } finally { mock.timers.reset(); }
}

test('C3: ogni frase dà le date e la regola scritte nella tabella', () => {
  for (const [frase, repeat, date] of [
    ['ogni lunedì e giovedì', 'FREQ=WEEKLY;BYDAY=MO,TH', ['2026-12-17', '2026-12-21', '2026-12-24']],
    ['il lunedì', 'FREQ=WEEKLY;BYDAY=MO', ['2026-12-21']],
    ['ogni 15 del mese', 'FREQ=MONTHLY;BYMONTHDAY=15', ['2027-01-15', '2027-02-15']],
    ['ogni fine mese', 'FREQ=MONTHLY;BYMONTHDAY=-1', ['2026-12-31', '2027-01-31']],
    ['ogni primo lunedì del mese', 'FREQ=MONTHLY;BYDAY=1MO', ['2027-01-04']],
    ['ogni ultimo venerdì', 'FREQ=MONTHLY;BYDAY=-1FR', ['2026-12-25']],
    ['ogni fine settimana', 'FREQ=WEEKLY;BYDAY=SA', ['2026-12-19']],
    ['ogni gennaio', 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=1', ['2027-01-01']],
    ['ogni 15 gennaio', 'FREQ=YEARLY;BYMONTH=1;BYMONTHDAY=15', ['2027-01-15']],
    ['ogni primo lunedì di gennaio', 'FREQ=YEARLY;BYMONTH=1;BYDAY=1MO', ['2027-01-04']],
    ['ogni ultimo venerdì di marzo', 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1FR', ['2027-03-26']],
    ['ogni 2 venerdì', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', ['2026-12-18', '2027-01-01', '2027-01-15']],
    ['ogni 2 settimane il lunedì e il giovedì', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', ['2026-12-17', '2026-12-28', '2026-12-31']],
    ['ogni 31 del mese', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', ['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30']],
    ['ogni 29 febbraio', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', ['2027-02-28', '2028-02-29', '2029-02-28']],
    ['ogni giorno a partire dal 20/12', 'FREQ=DAILY', ['2026-12-20', '2026-12-21']],
    ['ogni settimana fino a marzo', 'FREQ=WEEKLY;UNTIL=20270331', ['2026-12-16', '2026-12-23']],
    ['ogni 3 giorni feriali', M.WEEKDAYS, ['2026-12-16', '2026-12-21', '2026-12-24', '2026-12-29']],
    ['ogni 2 giorni feriali', M.WEEKDAYS, ['2026-12-16', '2026-12-18', '2026-12-22']],
  ]) {
    assert.equal(R.read(frase, OGGI)?.repeat, repeat, frase);
    assert.deepEqual(volte(frase, date.length), date, frase);
  }
  // La fine è inclusa, poi la serie è finita.
  assert.deepEqual(volte('ogni giorno fino al 20/12', 9), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  assert.equal(volte('ogni giorno dal 20 al 31 dicembre', 20).length, 12);
  assert.deepEqual([volte('ogni giorno dal 20 al 31 dicembre', 1)[0], volte('ogni giorno dal 20 al 31 dicembre', 20).at(-1)], ['2026-12-20', '2026-12-31']);
  assert.deepEqual(volte('ogni 3 giorni feriali fino al 24/12', 9), ['2026-12-16', '2026-12-21', '2026-12-24']);
  // L'inizio di sabato con i feriali: il lunedì (C6).
  assert.equal(volte('ogni 3 giorni feriali a partire dal 19/12', 1)[0], '2026-12-21');
});

test('C3: le forme escluse e le frasi riconosciute solo in parte non danno nulla', () => {
  for (const frase of ['ogni! lunedì', 'ogni! fine mese', 'dopo 10 giorni', 'ogni giorno per 0 settimane', 'ogni 2 ore', 'ogni ora', 'ogni halloween', 'ogni capodanno',
    'ogni 2, 15, 27', 'ogni 14 gen, 14 apr', 'ogni ultimo giorno lavorativo', 'ogni mar', 'ogni', 'ogni!', 'ogni 0 giorni', 'ogni lunedì palestra', 'ogni 32 del mese',
    'ogni 30 febbraio', 'ogni 5 venerdì del mese', 'venerdì', '', 'ogni giorno fino al 31/02', 'ogni giorno dal 20/12/2026 al 10/12/2026', 'ogni giorno e lunedì']) assert.equal(R.read(frase, OGGI), null, frase);
});

test('altre forme: abbreviazioni, intervalli di giorni, sinonimi, maiuscole', () => {
  const rule = (f) => R.read(f, OGGI)?.repeat;
  assert.equal(rule('Ogni Lun, Mer e Ven'), 'FREQ=WEEKLY;BYDAY=MO,WE,FR');
  assert.equal(rule('ogni mart'), 'FREQ=WEEKLY;BYDAY=TU');
  for (const f of ['lun-ven', 'ogni lun-ven', 'ogni lunedì - venerdì', 'dal lunedì al venerdì', 'giorni feriali', 'ogni giorno feriale', 'tutti i giorni feriali']) assert.equal(rule(f), M.WEEKDAYS, f);
  assert.equal(rule('ogni lun-ven fino al 20/1'), M.WEEKDAYS + ';UNTIL=20270120');
  assert.equal(rule('lun-gio'), 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH');
  assert.equal(rule('tutte le domeniche'), 'FREQ=WEEKLY;BYDAY=SU');
  assert.equal(rule('il 15 di ogni mese'), 'FREQ=MONTHLY;BYMONTHDAY=15');
  assert.equal(rule("l'8 di ogni mese"), 'FREQ=MONTHLY;BYMONTHDAY=8');
  assert.equal(rule('ogni due settimane'), 'FREQ=WEEKLY;INTERVAL=2');
  // Senza un giorno scritto la serie segue la data del task.
  assert.equal(rule('ogni mese'), 'FREQ=MONTHLY');
  assert.equal(rule('ogni anno'), 'FREQ=YEARLY');
  assert.equal(rule('ogni settimana'), 'FREQ=WEEKLY');
  for (const f of ['lun-ven fino al 20/1', 'dal lunedì al venerdì fino al 20/1']) assert.equal(rule(f), M.WEEKDAYS + ';UNTIL=20270120', f);
});

test('«per N settimane»: la fine si conta dall’inizio della serie', () => {
  for (const [frase, repeat, date] of [
    ['ogni giorno per 3 settimane', 'FREQ=DAILY;UNTIL=20270106', '2026-12-16'],
    ['per 2 giorni', 'FREQ=DAILY;UNTIL=20261218', '2026-12-16'],
    ['ogni lunedì per 2 mesi', 'FREQ=WEEKLY;BYDAY=MO;UNTIL=20270216', '2026-12-21'],
    ['ogni giorno dal 31/12 per 2 mesi', 'FREQ=DAILY;UNTIL=20270228', '2026-12-31'],
    ['ogni settimana per un anno', 'FREQ=WEEKLY;UNTIL=20271216', '2026-12-16'],
  ]) { const r = R.read(frase, OGGI); assert.deepEqual([r?.repeat, r?.date], [repeat, date], frase); }
  assert.equal(R.read('ogni giorno fino al 20/1 per 2 settimane', OGGI), null);
});

test('«ogni!»: riparte dal giorno della spunta', (t) => {
  const r = R.read('ogni! 4 settimane', OGGI);
  assert.deepEqual([r.repeat, r.repeat_from, r.repeat_text], ['FREQ=WEEKLY;INTERVAL=4', 'completion', 'ogni! 4 settimane']);
  const task = { ...r, due_date: '2026-12-20' };
  assert.equal(spunta(task, t.mock, '2026-12-16').due_date, '2027-01-13');
  assert.equal(spunta(task, t.mock, '2026-12-27').due_date, '2027-01-24');
  const f = { ...R.read('ogni! 3 giorni feriali', OGGI), due_date: '2026-12-28' };
  assert.equal(f.repeat_step, 3);
  assert.equal(spunta(f, t.mock, '2026-12-16').due_date, '2026-12-21');
  // Un mese più corto: l'ultimo giorno. La fine vale anche qui.
  assert.equal(spunta({ ...R.read('ogni! mese', OGGI), due_date: '2027-01-31' }, t.mock, '2027-01-31').due_date, '2027-02-28');
  assert.equal(spunta({ ...R.read('ogni! 10 giorni fino al 20/12', OGGI), due_date: OGGI }, t.mock, OGGI).status, 'done');
});

test('mensili e annuali: senza un giorno scritto seguono la data, col giorno scritto ci tornano', (t) => {
  const serie = (repeat, due, volte) => {
    let x = { repeat, repeat_text: null, due_date: due };
    return Array.from({ length: volte }, () => (x = { ...x, ...spunta(x, t.mock, x.due_date) }).due_date);
  };
  assert.deepEqual(serie('FREQ=MONTHLY', '2027-01-31', 3), ['2027-02-28', '2027-03-28', '2027-04-28']);
  assert.deepEqual(serie(R.read('ogni 31', OGGI).repeat, '2027-01-31', 3), ['2027-02-28', '2027-03-31', '2027-04-30']);
  // La stessa cosa scritta nella barra.
  const barra = parse('il 31 di ogni mese affitto', { now: new Date(2027, 0, 10, 12) });
  assert.equal(barra.due_date, '2027-01-31');
  assert.deepEqual(serie(barra.repeat, barra.due_date, 3), ['2027-02-28', '2027-03-31', '2027-04-30']);
  // Rimandata dal 25 al 28, continua dal 28; «ogni 25» torna al 25.
  assert.deepEqual(serie('FREQ=MONTHLY', '2026-12-28', 2), ['2027-01-28', '2027-02-28']);
  assert.deepEqual(serie(R.read('ogni 25 del mese', OGGI).repeat, '2026-12-28', 1), ['2027-01-25']);
  assert.deepEqual(serie('FREQ=YEARLY', '2026-12-28', 1), ['2027-12-28']);
  assert.deepEqual(serie('FREQ=WEEKLY', '2026-12-28', 1), ['2027-01-04']);
  assert.equal(M.nextAfterDone({ repeat: 'FREQ=MONTHLY', due_date: '2027-01-31' }).repeat, undefined);
});

test('un ricorrente scaduto senza un giorno scritto riparte dal giorno della spunta', (t) => {
  const dopo = (repeat, due) => spunta({ repeat, due_date: due }, t.mock, '2026-12-25').due_date;
  for (const [repeat, due, next] of [
    ['FREQ=WEEKLY', '2026-12-14', '2027-01-01'], ['FREQ=DAILY;INTERVAL=3', '2026-12-15', '2026-12-28'],
    ['FREQ=WEEKLY;INTERVAL=2', '2026-12-03', '2027-01-08'], ['FREQ=MONTHLY', '2026-11-20', '2027-01-25'],
    ['FREQ=MONTHLY;INTERVAL=2', '2026-10-20', '2027-02-25'], ['FREQ=YEARLY', '2026-11-20', '2027-12-25'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH', '2026-12-03', '2026-12-28'],
  ]) assert.equal(dopo(repeat, due), next, repeat);
  // Non scaduto: conta dalla data prevista.
  assert.equal(dopo('FREQ=WEEKLY', '2026-12-28'), '2027-01-04');
  assert.equal(spunta({ repeat: 'FREQ=WEEKLY;UNTIL=20261230', due_date: '2026-12-14' }, t.mock, '2026-12-25').status, 'done');
});

test('l’avviso a un istante preciso si conta sulla data e l’ora definitive', () => {
  const abs = new Date(2026, 11, 25, 22, 30).getTime(), r = { remind: 'notify', remind_abs: abs };
  assert.equal(M.remindOffset(r, '2026-12-26', '15:00'), 990);
  assert.equal(M.remindOffset(r, '2026-12-25', '22:30'), 0);
  assert.equal(M.remindOffset(r, '2026-12-25', '22:10'), null);
  assert.equal(M.remindOffset(r, null, null), null);
  assert.equal(M.remindOffset({ remind: 'notify', remind_offset: 60 }, '2026-12-26', '15:00'), 60);
});

test('#61: un ricorrente scaduto passa a dopo oggi; gli altri restano com’erano', (t) => {
  const dopo = (repeat, due, giorno, extra = {}) => spunta({ repeat, due_date: due, ...extra }, t.mock, giorno).due_date;
  assert.equal(dopo('FREQ=DAILY', '2026-12-07', '2026-12-10'), '2026-12-11');
  assert.equal(dopo('FREQ=DAILY;INTERVAL=3', '2026-12-07', '2026-12-10'), '2026-12-13');
  assert.equal(dopo('FREQ=WEEKLY;BYDAY=TH', '2026-12-03', '2026-12-10'), '2026-12-17');
  assert.equal(dopo('FREQ=MONTHLY;BYMONTHDAY=10', '2026-11-10', '2026-12-10'), '2027-01-10');
  assert.equal(dopo('FREQ=WEEKLY;BYDAY=TH', '2026-12-10', '2026-12-10'), '2026-12-17');
  assert.equal(dopo('FREQ=DAILY', '2026-12-14', '2026-12-10'), '2026-12-15');
  // C6: passo N, da un sabato; C4: spostato dal calendario, la serie resta.
  assert.equal(dopo(M.WEEKDAYS, '2027-01-02', '2027-01-02', { repeat_step: 3 }), '2027-01-06');
  assert.equal(dopo('FREQ=MONTHLY;BYMONTHDAY=16', '2026-12-18', '2026-12-18'), '2027-01-16');
});

test('serie finita: il task si chiude, e con lui i sottotask', (t) => {
  const p = { repeat: 'FREQ=DAILY;UNTIL=20261220', due_date: '2026-12-20' };
  assert.equal(spunta(p, t.mock, '2026-12-20').status, 'done');
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-20T12:00:00+01:00') });
  const kids = [{ id: 'a', status: 'todo' }, { id: 'b', status: 'done' }];
  assert.deepEqual(M.childrenAfterDone(p, kids, 5), [{ id: 'a', status: 'done', completed_at: 5 }]);
  assert.deepEqual(M.childrenAfterDone({ ...p, due_date: '2026-12-19', repeat: 'FREQ=DAILY' }, kids, 5), [{ id: 'b', status: 'todo', completed_at: null }]);
  t.mock.timers.reset();
});

test('i valori di prima si convertono e danno le stesse date', () => {
  const wed = OGGI;
  for (const [old, date, rule] of [
    ['none', wed, 'none'], ['daily', wed, 'FREQ=DAILY'], ['weekdays', wed, M.WEEKDAYS], ['weekly', wed, 'FREQ=WEEKLY;BYDAY=WE'],
    ['monthly', wed, 'FREQ=MONTHLY;BYMONTHDAY=16'], ['yearly', wed, 'FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=16'],
    ['every:1:day', wed, 'FREQ=DAILY'], ['every:2:week', wed, 'FREQ=WEEKLY;INTERVAL=2'], ['every:3:month', '2026-01-30', 'FREQ=MONTHLY;INTERVAL=3;BYMONTHDAY=28,29,30;BYSETPOS=-1'],
    ['monthly', '2026-01-31', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1'], ['yearly', '2024-02-29', 'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1'],
    ['weekly', null, 'FREQ=WEEKLY'], ['FREQ=DAILY', wed, 'FREQ=DAILY'],
  ]) assert.equal(M.upgradeRepeat(old, date), rule, old);
  for (const old of ['daily', 'weekdays', 'weekly', 'monthly', 'yearly', 'every:5:day', 'every:2:month', 'every:2:year']) {
    const rule = M.upgradeRepeat(old, wed);
    assert.equal(M.cleanRepeat(rule), rule, rule);
    assert.equal(M.nextDue(wed, old), M.nextDue(wed, rule));
  }
});

test('«ogni N mesi» o anni spostato a fine mese non salta i mesi corti', () => {
  assert.equal(M.nextDue('2026-12-31', 'FREQ=MONTHLY;INTERVAL=2'), '2027-02-28');
  assert.equal(M.nextDue('2027-01-31', 'FREQ=MONTHLY'), '2027-02-28');
  assert.equal(M.nextDue('2028-02-29', 'FREQ=YEARLY;INTERVAL=3'), '2031-02-28');
  assert.equal(M.nextDue('2026-12-31', 'FREQ=MONTHLY;INTERVAL=2;UNTIL=20270201'), null);
  assert.deepEqual(M.eventStarts({ start_date: '2026-12-31', repeat: 'FREQ=MONTHLY;INTERVAL=2' }, '2026-12-01', '2027-06-30'), ['2026-12-31', '2027-02-28', '2027-04-30', '2027-06-30']);
});

test('cleanRepeat: forma ordinata, e null per quello che Raptor non calcola', () => {
  assert.equal(M.cleanRepeat('byday=th,mo;freq=weekly;interval=1;wkst=mo'), 'FREQ=WEEKLY;BYDAY=MO,TH');
  assert.equal(M.cleanRepeat(null), 'none');
  for (const r of ['weekly', 'every:2:week', 'FREQ=HOURLY', 'FREQ=DAILY;COUNT=3', 'FREQ=DAILY;BYHOUR=9', 'FREQ=DAILY;UNTIL=20261220T090000Z', 'FREQ=DAILY;UNTIL=20261340',
    'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=30', 'FREQ=WEEKLY;BYDAY=1MO', 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SU;WKST=SU', 'FREQ=DAILY;INTERVAL=0', 'FREQ=DAILY;FREQ=WEEKLY', 'BYDAY=MO', 'x', 5, {}]) assert.equal(M.cleanRepeat(r), null, String(r));
  assert.equal(M.isRepeat('toString'), false);
  assert.deepEqual([M.canFromDone('FREQ=DAILY;INTERVAL=3;UNTIL=20270101'), M.canFromDone(M.WEEKDAYS), M.canFromDone('FREQ=WEEKLY;BYDAY=MO'), M.canStep(M.WEEKDAYS), M.canStep('FREQ=DAILY')], [true, true, false, true, false]);
});

test('il testo ricavato si legge, e riletto dà la stessa regola', () => {
  for (const [rule, testo] of [
    ['FREQ=WEEKLY;BYDAY=WE', 'Ogni settimana il mercoledì'], ['FREQ=WEEKLY;BYDAY=SU', 'Ogni settimana la domenica'], ['FREQ=MONTHLY;BYMONTHDAY=16', 'Ogni mese il 16'],
    ['FREQ=MONTHLY;BYMONTHDAY=8', "Ogni mese l'8"], ['FREQ=MONTHLY;BYDAY=3WE', 'Ogni mese il 3º mercoledì'], ['FREQ=MONTHLY;BYDAY=-1SU', "Ogni mese l'ultima domenica"],
    ['FREQ=MONTHLY;BYMONTHDAY=-1', "Ogni mese l'ultimo giorno"], ['FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', 'Ogni mese il 31'],
    ['FREQ=YEARLY;BYMONTH=12;BYMONTHDAY=16', 'Ogni anno il 16 dicembre'], ['FREQ=YEARLY;BYMONTH=3;BYDAY=-1FR', "Ogni anno l'ultimo venerdì di marzo"],
    ['FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=-1', 'Ogni anno il 29 febbraio'], [M.WEEKDAYS, 'Giorni feriali'], ['FREQ=DAILY', 'Ogni giorno'],
    ['FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,TH;UNTIL=20270331', 'Ogni 2 settimane il lunedì e il giovedì fino al 31 marzo 2027'],
  ]) {
    assert.equal(M.repeatLabel(rule), testo);
    assert.equal(R.read(testo, OGGI)?.repeat, rule, testo);
  }
  assert.equal(M.repeatLabel('FREQ=WEEKLY;INTERVAL=4', { repeat_from: 'completion' }), 'Ogni 4 settimane dal completamento');
  assert.equal(M.repeatLabel(M.WEEKDAYS, { repeat_step: 3 }), 'Ogni 3 giorni feriali');
  assert.equal(M.repeatLabel('FREQ=WEEKLY;BYDAY=MO', { repeat_text: 'il lunedì' }), 'il lunedì');
  assert.equal(M.repeatLabel('none'), 'Non si ripete');
});

test('eventi: inizio sempre compreso, giorni saltati, passo, serie vecchie senza rallentare', () => {
  const ev = (repeat, start, from, to, x = {}) => M.eventStarts({ repeat, start_date: start, ...x }, from, to);
  assert.deepEqual(ev('FREQ=WEEKLY;BYDAY=MO,TH', '2026-12-16', '2026-12-01', '2026-12-25'), ['2026-12-16', '2026-12-17', '2026-12-21', '2026-12-24']);
  assert.deepEqual(ev('FREQ=DAILY;UNTIL=20261218', OGGI, OGGI, '2026-12-31', { skip: '2026-12-17' }), ['2026-12-16', '2026-12-18']);
  assert.deepEqual(ev(M.WEEKDAYS, OGGI, '2026-12-20', '2026-12-31', { repeat_step: 3 }), ['2026-12-21', '2026-12-24', '2026-12-29']);
  // Partire vicino al periodo chiesto dà le stesse date che partire dall'inizio.
  for (const r of ['FREQ=DAILY;INTERVAL=3', 'FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,TH', 'FREQ=MONTHLY;INTERVAL=5;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', 'FREQ=MONTHLY;BYDAY=-1FR', 'FREQ=MONTHLY;INTERVAL=2',
    'FREQ=YEARLY;INTERVAL=2;BYMONTH=2;BYMONTHDAY=-1', 'FREQ=YEARLY', 'FREQ=YEARLY;INTERVAL=3;BYMONTH=1;BYDAY=1MO', 'FREQ=DAILY;BYDAY=MO,WE', M.WEEKDAYS]) {
    const all = ev(r, '2015-05-21', '2015-05-21', '2030-12-31', {}).length < 400 ? ev(r, '2015-05-21', '2015-05-21', '2030-12-31') : null;
    const far = ev(r, '2015-05-21', '2024-03-10', '2026-12-31');
    const slow = []; for (let d = '2015-05-21'; d && d <= '2026-12-31'; d = M.nextDue(d, r)) if (d >= '2024-03-10') slow.push(d);
    assert.deepEqual(far, (all ? all.filter((d) => d >= '2024-03-10' && d <= '2026-12-31') : slow).slice(0, 400), r);
  }
});

test('le forme RRULE fuori dal sottoinsieme non vengono accettate', () => {
  for (const repeat of [
    'FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=29',
    'FREQ=YEARLY;BYMONTH=3',
    'FREQ=YEARLY;BYMONTHDAY=15',
    'FREQ=MONTHLY;BYMONTH=6,12;BYDAY=1MO',
    'FREQ=MONTHLY;BYMONTHDAY=-1;BYDAY=MO',
    'FREQ=MONTHLY;BYDAY=5MO',
    'FREQ=DAILY;INTERVAL=2;BYDAY=MO',
  ]) {
    assert.equal(M.cleanRepeat(repeat), null, repeat);
    assert.ok(M.repeatError({ repeat }), repeat);
  }
  assert.equal(M.repeatLabel('FREQ=DAILY;BYDAY=MO,WE'), 'Il lunedì e il mercoledì');
  assert.equal(M.firstDue('2026-12-17', 'FREQ=DAILY;BYDAY=MO,WE'), '2026-12-21');
});

test('gli intervalli di giorni della settimana non fissano una data di fine', () => {
  for (const frase of ['ogni giorno da lunedì a venerdì', 'ogni settimana da lunedì a venerdì']) {
    assert.equal(R.read(frase, OGGI)?.repeat, M.WEEKDAYS);
    assert.deepEqual(volte(frase, 6), ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21', '2026-12-22', '2026-12-23']);
  }
  assert.equal(R.read('ogni giorno da lunedì a domenica', OGGI)?.repeat, 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU');
});

test('il giorno iniziale abbreviato può appartenere al mese precedente', () => {
  for (const frase of ['ogni giorno dal 20 al 5 gennaio', 'ogni giorno dal 20 al 5 gennaio 2027']) {
    assert.equal(R.read(frase, OGGI)?.repeat, 'FREQ=DAILY;UNTIL=20270105');
    const date = volte(frase, 40);
    assert.equal(date[0], '2026-12-20');
    assert.equal(date.at(-1), '2027-01-05');
  }
  assert.equal(R.read('ogni giorno dal 20 al 31 dicembre 2026', OGGI)?.date, '2026-12-20');
});

test('una ricorrenza annuale con mese esplicito mantiene la fase quando cambia la prossima data', () => {
  const repeat = 'FREQ=YEARLY;INTERVAL=2;BYMONTH=1;BYMONTHDAY=-1';
  const date = '2024-02-29';
  assert.equal(M.firstDue(date, repeat), '2026-01-31');
  assert.equal(M.nextDue(date, repeat, 1, '2030-07-01'), '2032-01-31');
  assert.deepEqual(M.eventStarts({ repeat, start_date: date }, '2030-07-01', '2035-02-28'), ['2032-01-31', '2034-01-31']);
});

test('una nuova serie di più settimane parte dal primo giorno scelto, poi conserva la fase', () => {
  assert.deepEqual(volte('ogni 2 lunedì', 3), ['2026-12-21', '2027-01-04', '2027-01-18']);
  assert.deepEqual(volte('ogni 2 venerdì', 3, '2026-12-19'), ['2026-12-25', '2027-01-08', '2027-01-22']);
  assert.deepEqual(volte('ogni 2 venerdì fino al 27 dicembre', 3, '2026-12-19'), ['2026-12-25']);
});
