// Selettore dell'ora (#259): quadrante e campi della tastiera. Valori scritti a mano.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/model.js');
const SO = require('../public/js/selettore-ora.js');

// Un punto del quadrante di raggio 100: gradi dall'alto in senso orario e distanza dal centro.
const at = (part, degrees, distance, step) => {
  const a = degrees * Math.PI / 180;
  return SO.pointed(part, Math.sin(a) * distance, -Math.cos(a) * distance, 100, step);
};

test('Ore: 0–11 fuori e 12–23 dentro, ognuna al suo posto', () => {
  const face = SO.face('h');
  assert.deepEqual(face.map((x) => x.value), Array.from({ length: 24 }, (_, i) => i));
  assert.deepEqual(face.filter((x) => !x.inner).map((x) => x.value), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  assert.deepEqual([at('h', 0, 80), at('h', 90, 80), at('h', 330, 80)], [0, 3, 11]);
  assert.deepEqual([at('h', 0, 50), at('h', 90, 50), at('h', 330, 50)], [12, 15, 23]);
  // Il numero disegnato e quello scelto toccandolo coincidono.
  for (const { value, x, y } of face) assert.equal(SO.pointed('h', x - 50, y - 50, 50), value);
});

test('Ore: vicino al confine fra due numeri vince il più vicino, anche a cavallo di mezzanotte', () => {
  assert.deepEqual([at('h', 14, 80), at('h', 16, 80), at('h', 344, 80), at('h', 346, 80)], [0, 1, 11, 0]);
  assert.deepEqual([at('h', 344, 50), at('h', 346, 50)], [23, 12]);
});

test('Minuti: segnati di 5 in 5; un tocco va al segno, trascinando vale ogni minuto', () => {
  assert.deepEqual(SO.face('m').map((x) => x.value), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]);
  for (const { value, x, y } of SO.face('m')) assert.equal(SO.pointed('m', x - 50, y - 50, 50, 5), value);
  assert.deepEqual([at('m', 42, 80, 5), at('m', 48, 80, 5), at('m', 357, 80, 5)], [5, 10, 0]);
  assert.deepEqual(Array.from({ length: 60 }, (_, i) => at('m', i * 6, 80)), Array.from({ length: 60 }, (_, i) => i));
  assert.equal(at('m', 358, 80), 0);
  // La distanza conta solo per le ore, e un dito fuori dal quadrante continua a scegliere.
  assert.deepEqual([at('m', 90, 50), at('m', 90, 300), at('h', 90, 300)], [15, 15, 3]);
});

test('Al centro la direzione non dice niente', () => {
  assert.deepEqual([at('h', 90, 5), at('m', 90, 5)], [null, null]);
});

test('Tastiera: due campi diventano HH:MM, il resto non è un\'ora', () => {
  assert.deepEqual([['9', '5'], ['09', '05'], ['0', '0'], ['23', '59']].map((x) => SO.readFields(...x)), ['09:05', '09:05', '00:00', '23:59']);
  assert.deepEqual([['24', '00'], ['12', '60'], ['', '30'], ['12', ''], ['-1', '10'], ['1e', '10'], ['012', '10']].map((x) => SO.readFields(...x)), Array(7).fill(null));
});

test('Inizio e Fine: la durata sposta la Fine, anche al giorno dopo', () => {
  assert.deepEqual([['09:32', 60], ['14:00', 1380], ['23:30', 45], ['23:00', 60]].map(([time, duration]) => M.endOf(time, duration)),
    [{ time: '10:32', days: 0 }, { time: '13:00', days: 1 }, { time: '00:15', days: 1 }, { time: '00:00', days: 1 }]);
});

test('Cambiare la Fine ricalcola la durata: prima dell\'Inizio è il giorno dopo, uguale la toglie', () => {
  const min = (duration) => ({ duration, duration_unit: 'minute' });
  assert.deepEqual([['09:32', '10:32'], ['14:00', '13:00'], ['23:30', '00:15']].map((x) => SO.between(...x)), [min(60), min(1380), min(45)]);
  assert.deepEqual(SO.between('14:00', '14:00'), { duration: null, duration_unit: null });
});

test('Le durate in giorni o da 24 ore in su sono lunghe: non passano dai rulli', () => {
  const rows = [[1439, 'minute'], [1440, 'minute'], [2160, 'minute'], [1, 'day'], [null, null]];
  assert.deepEqual(rows.map(([duration, duration_unit]) => M.longDuration({ duration, duration_unit })), [false, true, true, true, false]);
});

// ── Campi con elenco (#261) ──
const time = (text, before = '18:20') => SO.settleText(text, SO.timeChoices(text, '10:07'), before);
const length = (text, before = 60) => SO.settleText(text, SO.lengthChoices(text), before);

test('Ora scritta: le letture della storia 1', () => {
  assert.deepEqual(['9', '1300', '9 pm', '13:07', '25:00'].map((x) => time(x)), ['09:00', '13:00', '21:00', '13:07', '05:00']);
});

test('Ora scritta: altre forme, e mezzogiorno e mezzanotte in 12 ore', () => {
  assert.deepEqual(['930', '09.05', ' 9PM ', '9:30 a.m.', '12 am', '12 pm', '0', '24', '13:', '13:1'].map((x) => time(x)),
    ['09:30', '09:05', '21:00', '09:30', '00:00', '12:00', '00:00', '04:00', '13:00', '13:15']);
});

test('Un testo che non è un\'ora rimette il valore di prima, anche quando non c\'era', () => {
  assert.deepEqual(['', '  ', 'domani', '13:75', '1360', '-9', '9 xm', '12345', '13:2'].map((x) => time(x)), Array(9).fill('18:20'));
  assert.equal(time('boh', ''), '');
});

test('Elenco delle ore: ogni 15 minuti dal prossimo quarto d\'ora, per 24 ore', () => {
  const all = SO.timeChoices('', '10:07');
  assert.equal(all.length, 96);
  assert.equal(new Set(all).size, 96);
  assert.deepEqual([all[0], all[1], all[55], all[56], all[95]], ['10:15', '10:30', '00:00', '00:15', '10:00']);
  assert.deepEqual([SO.timeChoices('', '10:15')[0], SO.timeChoices('', '23:50')[0]], ['10:30', '00:00']);
});

test('Scrivendo l\'elenco delle ore si restringe', () => {
  assert.deepEqual(['9', '9 pm', '13:3', '13:07', 'x'].map((x) => SO.timeChoices(x, '10:07')),
    [['09:00', '09:15', '09:30', '09:45'], ['21:00', '21:15', '21:30', '21:45'], ['13:30'], ['13:07'], []]);
});

test('Elenco delle durate: nessuna, 15, 30, 45, 1 ora, poi ogni mezz\'ora fino a 23:30', () => {
  const all = SO.lengthChoices('');
  assert.deepEqual(all.slice(0, 7), [0, 15, 30, 45, 60, 90, 120]);
  assert.deepEqual([all.length, all[all.length - 2], all[all.length - 1]], [50, 1380, 1410]);
  assert.deepEqual([0, 15, 60, 90, 120, 1410].map(SO.lengthLabel), ['Nessuna', '15 min', '1 ora', '1 h 30 min', '2 ore', '23 h 30 min']);
  // Ciò che l'elenco scrive nel campo si rilegge uguale.
  assert.deepEqual(all.map((n) => length(SO.lengthLabel(n), -1)), all);
});

test('Durata scritta: minuti, ore, e ciò che non si legge resta com\'era', () => {
  assert.deepEqual(['20', '75 min', '2h', '1h30', '1:15', '1 ora e 10', '24 ore', 'ness'].map((x) => length(x)), [20, 75, 120, 90, 75, 70, 1440, 0]);
  assert.deepEqual(['', 'boh', '0', '1:75', '25 ore', '1441'].map((x) => length(x)), Array(6).fill(60));
  assert.deepEqual(SO.lengthChoices('45'), [45]);
});
