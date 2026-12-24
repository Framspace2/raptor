const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/model.js');
const SD = require('../public/js/selettore-data.js');

test('Data: la frase riconosciuta fissa una serie, una data sola no', () => {
  const now = new Date(2026, 11, 16, 12);
  const fields = SD.readDate('ogni 2 venerdì', null, now);
  assert.deepEqual(fields, { repeat: 'FREQ=WEEKLY;INTERVAL=2;BYDAY=FR', repeat_from: null, repeat_step: null, repeat_text: 'ogni 2 venerdì', date: '2026-12-18' });
  assert.equal(M.nextDue(fields.date, fields.repeat), '2027-01-01');
  assert.deepEqual(SD.readDate('venerdì', fields.date, now), { date: '2026-12-18', time: null });
  assert.deepEqual(SD.readDate('domani alle 14', fields.date, now), { date: '2026-12-17', time: '14:00' });
  assert.equal(SD.readDate('domani forse', fields.date, now), null);
  assert.equal(SD.readDate('ogni due venerdì e martina', fields.date, now), null);
});

test('Ripeti: scorciatoie del giorno scelto, con rinvio di un solo task ricorrente', () => {
  const from = '2026-12-16';
  const fields = M.repeatChoice(from, { unit: 'month' });
  assert.equal(fields.repeat, 'FREQ=MONTHLY;BYMONTHDAY=16');
  assert.equal(fields.repeat_text, 'Ogni mese il 16');
  assert.equal(M.nextDue('2026-12-18', fields.repeat), '2027-01-16');
  const updated = M.repeatChoice('2026-12-18', { unit: 'month', pattern: 'current', previous: fields.repeat, until: '2027-03-16' });
  assert.equal(updated.repeat, 'FREQ=MONTHLY;BYMONTHDAY=16;UNTIL=20270316');
  assert.equal(updated.date, '2026-12-18');
  assert.equal(M.repeatChoice(from, { unit: 'week' }).repeat_text, 'Ogni settimana il mercoledì');
  assert.equal(M.repeatChoice(from, { unit: 'year' }).repeat_text, 'Ogni anno il 16 dicembre');
  assert.equal(M.repeatChoice(from, { unit: 'weekday' }).repeat, M.WEEKDAYS);
  assert.equal(M.repeatLabel('FREQ=WEEKLY;BYDAY=WE', { repeat_text: null }), 'Ogni settimana il mercoledì');
});

test('Personalizza: ordinali, intervalli, fine inclusa e conteggio dal completamento', () => {
  assert.equal(M.repeatChoice('2026-12-25', { unit: 'month', pattern: 'last-weekday' }).repeat, 'FREQ=MONTHLY;BYDAY=-1FR');
  assert.equal(M.repeatChoice('2027-03-26', { unit: 'year', pattern: 'last-weekday' }).repeat, 'FREQ=YEARLY;BYMONTH=3;BYDAY=-1FR');
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'week', n: 2, days: ['FR', 'MO'] }).repeat, 'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR');
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'weekday', n: 3, fromDone: true, until: '2026-12-24' }).repeat_step, 3);
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'weekday', n: 3, fromDone: true, until: '2026-12-24' }).repeat_from, 'completion');
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'weekday', n: 3, fromDone: true, until: '2026-12-24' }).repeat, M.WEEKDAYS + ';UNTIL=20261224');
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'week', n: 4, fromDone: true }).repeat, 'FREQ=WEEKLY;INTERVAL=4');
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'day', until: '2026-12-15' }), null);
  assert.equal(M.repeatChoice('2026-12-16', { unit: 'day', n: 0 }), null);
});

test('Evento: il cambio di inizio trasla una serie a giorno singolo e scarta la frase vecchia', () => {
  const fields = M.repeatChoice('2026-12-16', { unit: 'week' });
  const shifted = M.moveEventRepeat(fields, '2026-12-16', '2026-12-17');
  assert.equal(shifted.repeat, 'FREQ=WEEKLY;BYDAY=TH');
  assert.equal(shifted.repeat_text, null);
  assert.deepEqual(M.eventStarts({ start_date: '2026-12-17', ...shifted }, '2026-12-17', '2026-12-24'), ['2026-12-17', '2026-12-24']);
  const diverse = M.repeatChoice('2026-12-16', { unit: 'week', days: ['WE', 'FR'] });
  assert.equal(M.moveEventRepeat(diverse, '2026-12-16', '2026-12-17').repeat, 'FREQ=WEEKLY;BYDAY=WE,FR');
});
