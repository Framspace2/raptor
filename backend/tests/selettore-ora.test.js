// Selettore dell'ora (#259): quadrante e campi della tastiera. Valori scritti a mano.
const test = require('node:test');
const assert = require('node:assert/strict');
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
