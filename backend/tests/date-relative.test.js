// relDate e isLate di backend/public/js/model.js: casi principali.
// Valori letterali, nel fuso dei test di produzione.
process.env.TZ = 'Europe/Rome';
const { test } = require('node:test');
const assert = require('node:assert');
const M = require('../public/js/model.js');

// Riferimento: lunedì 14 dicembre 2026
const OGGI = '2026-12-14';

test('relDate: oggi, domani, ieri', () => {
  assert.strictEqual(M.relDate('2026-12-14', OGGI), 'Oggi');
  assert.strictEqual(M.relDate('2026-12-15', OGGI), 'Domani');
  assert.strictEqual(M.relDate('2026-12-13', OGGI), 'Ieri');
});

test('relDate: 2..6 giorni avanti → giorno breve + numero', () => {
  // mercoledì 16 (diff = 2)
  assert.strictEqual(M.relDate('2026-12-16', OGGI), 'mer 16');
  // giovedì 17 (diff = 3)
  assert.strictEqual(M.relDate('2026-12-17', OGGI), 'gio 17');
  // venerdì 18 (diff = 4)
  assert.strictEqual(M.relDate('2026-12-18', OGGI), 'ven 18');
  // sabato 19 (diff = 5)
  assert.strictEqual(M.relDate('2026-12-19', OGGI), 'sab 19');
  // domenica 20 (diff = 6)
  assert.strictEqual(M.relDate('2026-12-20', OGGI), 'dom 20');
});

test('relDate: 7 giorni avanti → forma con mese (stesso anno, niente anno in coda)', () => {
  // lunedì 21 (diff = 7)
  assert.strictEqual(M.relDate('2026-12-21', OGGI), '21 dic');
});

test('relDate: 2 giorni indietro → forma con mese (stesso anno)', () => {
  // sabato 12 (diff = -2)
  assert.strictEqual(M.relDate('2026-12-12', OGGI), '12 dic');
});

test('relDate: passaggio d\'anno, entro 6 giorni → giorno breve', () => {
  // oggi 30 dicembre 2026, 5 gennaio 2027 è a 6 giorni → martedì
  assert.strictEqual(M.relDate('2027-01-05', '2026-12-30'), 'mar 5');
});

test('relDate: passaggio d\'anno, oltre 6 giorni → "numero mese anno"', () => {
  // oggi 30 dicembre 2026, 10 gennaio 2027 è a 11 giorni
  assert.strictEqual(M.relDate('2027-01-10', '2026-12-30'), '10 gen 2027');
});

test('relDate: stesso anno, oltre la settimana → "numero mese" senza anno', () => {
  // 21 dicembre 2026 da 14 dicembre 2026 (diff = 7)
  assert.strictEqual(M.relDate('2026-12-21', '2026-12-14'), '21 dic');
  // 31 dicembre 2026 da 14 dicembre 2026 (diff = 17)
  assert.strictEqual(M.relDate('2026-12-31', '2026-12-14'), '31 dic');
});

// isLate(t, oggi, ora) -> true se t.status !== 'done', t.due_date presente e
// (due_date < oggi, oppure due_date === oggi con due_time presente e due_time < ora)

test('isLate: task fatto non è mai in ritardo', () => {
  assert.strictEqual(M.isLate({ status: 'done', due_date: '2026-12-13' }, OGGI, '10:00'), false);
  assert.strictEqual(M.isLate({ status: 'done', due_date: '2026-12-14', due_time: '08:00' }, OGGI, '10:00'), false);
});

test('isLate: senza due_date è false', () => {
  assert.strictEqual(M.isLate({ status: 'todo' }, OGGI, '10:00'), false);
  assert.strictEqual(M.isLate({ status: 'todo', due_time: '10:00' }, OGGI, '10:00'), false);
});

test('isLate: ieri è true', () => {
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-13' }, OGGI, '10:00'), true);
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-13', due_time: '09:00' }, OGGI, '10:00'), true);
});

test('isLate: domani è false', () => {
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-15' }, OGGI, '10:00'), false);
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-15', due_time: '09:00' }, OGGI, '10:00'), false);
});

test('isLate: oggi senza ora è false', () => {
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-14' }, OGGI, '10:00'), false);
});

test('isLate: oggi con ora passata è true', () => {
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-14', due_time: '09:59' }, OGGI, '10:00'), true);
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-14', due_time: '08:00' }, OGGI, '10:00'), true);
});

test('isLate: oggi con ora uguale a ora è false', () => {
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-14', due_time: '10:00' }, OGGI, '10:00'), false);
});

test('isLate: oggi con ora futura è false', () => {
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-14', due_time: '10:01' }, OGGI, '10:00'), false);
  assert.strictEqual(M.isLate({ status: 'todo', due_date: '2026-12-14', due_time: '18:00' }, OGGI, '10:00'), false);
});
