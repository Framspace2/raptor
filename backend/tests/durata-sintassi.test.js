const { test } = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/model');
const P = require('../public/js/parse');
const B = require('../public/js/bulk');
const I = require('../public/js/importer');
const SD = require('../public/js/selettore-data');
const ics = require('../ics');

const now = new Date(2026, 11, 17, 8);
const read = (text) => P.parse(text, { now });
const fields = (row) => [row.due_date, row.due_time, row.duration, row.duration_unit, row.deadline];

test('D3: la barra legge durata, intervalli e scadenza con la stessa grammatica', () => {
  for (const [text, expected] of [
    ['chiamare Luca per 30 min', [null, null, 30, 'minute', null]],
    ['studio per 2 ore', [null, null, 120, 'minute', null]],
    ['studio per 2h', [null, null, 120, 'minute', null]],
    ['studio per 1h15m', [null, null, 75, 'minute', null]],
    ['studio per 24 ore', [null, null, 1440, 'minute', null]],
    ['cena domani dalle 21 alle 22', ['2026-12-18', '21:00', 60, 'minute', null]],
    ['call domani 9:30-10:00', ['2026-12-18', '09:30', 30, 'minute', null]],
    ['call domani dalle 23 e mezza alle 1:15 per 10 min', ['2026-12-18', '23:30', 105, 'minute', null]],
    ['tasse domani {20 dic}', ['2026-12-18', null, null, null, '2026-12-20']],
    ['x {venerdì}', [null, null, null, null, '2026-12-18']],
    ['x {tra 3 giorni}', [null, null, null, null, '2026-12-20']],
  ]) assert.deepEqual(fields(read(text)), expected, text);
  for (const text of ['studio 1h15m', 'regalo per 2 persone', 'x per 25 ore', 'x {ogni lunedì}', 'x {20 dic alle 9}',
    'x {bozza}', 'x { 20 dic  alle  9 }', 'x {20 dic 21 dic}', 'x {domani', 'x 25:00-10:00', 'x 09:00-09:00']) {
    const row = read(text);
    assert.deepEqual(fields(row), [null, null, null, null, null], text);
    assert.equal(row.title, text);
  }
  assert.equal(read('oggi x { 20 dic  alle  9 }').title, 'X { 20 dic  alle  9 }');
});

test('D3: Scrivi in blocco conserva gli attributi esposti e le durate importate non rappresentabili', () => {
  const options = { parse: P.parse, now };
  const entry = B.plan('Studio per 1h15m {20 dic}', options).items[0];
  assert.deepEqual(M.settleDuration(entry.fields), { duration: 75, duration_unit: 'minute' });
  assert.equal(entry.fields.deadline, '2026-12-20');
  assert.equal(B.plan('Studio {venerdi}', options).items[0].fields.deadline, '2026-12-18');
  assert.equal(B.plan('Studio {2026-12-20}', options).items[0].fields.deadline, '2026-12-20');
  assert.equal(B.plan('Studio {bozza}', options).items[0].fields.title, 'Studio {bozza}');
  const current = { ...entry.fields, id: 'abcdef00-123', status: 'todo' };
  const edit = B.plan('[ ] Studio | {2026-12-20} per 75 min {abcdef00}', { ...options, tasks: [current] });
  assert.equal(edit.items[0].changes.length, 0);
  const day = { ...current, duration: 3, duration_unit: 'day' };
  const rename = B.plan('[ ] Lettura | {2026-12-20} {abcdef00}', { ...options, tasks: [day] });
  assert.equal(rename.items[0].type, 'edit');
  assert.equal(rename.items[0].changes.some(({ f }) => M.DURATION_FIELDS.includes(f)), false);
});

test('D3: selettore di data permette durata senza data e orario a cavallo di mezzanotte', () => {
  assert.deepEqual(SD.readDate('per 75 min', null, now), { date: null, time: null, duration: 75, duration_unit: 'minute' });
  assert.equal(SD.readDate('per 25 ore', null, now), null);
  const row = read('Guardia domani 23:30-00:15');
  assert.match(M.dataRiga(row, { giorno: row.due_date }).testo, /^23:30–00:15 \+1 g$/);
  assert.equal(M.dataRiga({ duration: 3, duration_unit: 'day' }).testo, '3 giorni');
});

test('D3: import API e CSV conservano la coppia e la scadenza', () => {
  const options = { now, parse: P.parse };
  const snapshot = I.fromApi({ projects: [], tasks: [{ id: 't', content: 'Studio', duration: { amount: 3, unit: 'day' }, deadline: { date: '2026-12-20' } }] }, options);
  assert.deepEqual(fields(snapshot.tasks[0]), [null, null, 3, 'day', '2026-12-20']);
  const csv = I.fromCsv('TYPE,CONTENT,DURATION,DURATION_UNIT,DEADLINE,DEADLINE_LANG\ntask,Studio,65,minute,20 dic,it', 'Studio', options);
  assert.deepEqual(fields(csv.tasks[0]), [null, null, 65, 'minute', '2026-12-20']);
});

test('D3: .ics usa il tempo effettivo e mantiene il valore storico senza durata', () => {
  const entries = [{ id: 'with', ...read('Guardia 2026-12-18 23:30-00:15') }, { id: 'without', ...read('Pausa 2026-12-18 alle 13') }];
  const output = ics.build(entries, [], { now: now.getTime() });
  const ends = [...output.matchAll(/DTSTART:(\d{8}T\d{6})Z\r?\nDTEND:(\d{8}T\d{6})Z/g)];
  const stamp = (s) => Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8), +s.slice(9, 11), +s.slice(11, 13));
  assert.deepEqual(ends.map(([, start, end]) => (stamp(end) - stamp(start)) / 60000), [45, 30]);
});
