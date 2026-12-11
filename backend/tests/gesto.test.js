// Gesto dei fogli dal basso nell'app (punto D della spec #89, regole di T9 #47):
// stato del foglio, origine del trascinamento, direzione, distanza e
// scorrimento del contenuto → nuovo stato, chiusura o scorrimento.
const { test } = require('node:test');
const assert = require('node:assert');
const { esito, SOGLIA, SCATTO, VELOCE } = require('../public/js/gesto.js');

const SU = -(SOGLIA + 20), GIU = SOGLIA + 20;
const conMeta = (x) => esito({ meta: true, ...x });

test('su porta a tutto schermo, dalla maniglia e dal contenuto', () => {
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'maniglia', dy: SU }), 'tutto');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: SU }), 'tutto');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: SU, scrollTop: 120 }), 'tutto');
});

test('su a tutto schermo: dal contenuto scorre, dalla maniglia resta', () => {
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'contenuto', dy: SU }), 'scorri');
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'maniglia', dy: SU }), 'tutto');
});

test('giù dalla maniglia chiude sempre', () => {
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'maniglia', dy: GIU }), 'chiudi');
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'maniglia', dy: GIU }), 'chiudi');
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'maniglia', dy: GIU, scrollTop: 300 }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: GIU, scrollTop: 300 }), 'chiudi');
});

test('giù dal contenuto in cima: da tutto schermo torna a metà, da metà chiude', () => {
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'contenuto', dy: GIU, scrollTop: 0 }), 'meta');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: GIU, scrollTop: 0 }), 'chiudi');
});

test('giù dal contenuto scorso: scorre e il foglio resta', () => {
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'contenuto', dy: GIU, scrollTop: 1 }), 'scorri');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: GIU, scrollTop: 40 }), 'scorri');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: GIU, scrollTop: 40 }), 'scorri');
});

test('foglio senza metà schermo: tirato giù chiude e basta', () => {
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: GIU }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: GIU, scrollTop: 0 }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: SU }), 'scorri');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SU }), 'tutto');
});

test('trascinamento corto: il foglio torna com\'era', () => {
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'maniglia', dy: SOGLIA - 1 }), 'meta');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: -(SOGLIA - 1) }), 'meta');
  assert.strictEqual(conMeta({ stato: 'tutto', origine: 'contenuto', dy: SOGLIA - 1 }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SOGLIA - 1 }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SOGLIA }), 'chiudi');
});

test('uno scatto veloce vale anche se corto, ma non sotto SCATTO né al contrario', () => {
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SCATTO, vy: VELOCE }), 'chiudi');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'maniglia', dy: -SCATTO, vy: -VELOCE }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SCATTO - 1, vy: 2 }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SCATTO, vy: VELOCE - 0.01 }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: SOGLIA - 1, vy: -1 }), 'tutto');
});

test('metà: su corto dal contenuto resta a metà', () => {
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: -(SOGLIA - 1) }), 'meta');
});

test('scatto veloce giù dal contenuto in cima chiude', () => {
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'contenuto', dy: SCATTO, vy: VELOCE, scrollTop: 0 }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: SCATTO, vy: VELOCE, scrollTop: 0 }), 'chiudi');
});

test('valori fissi in px, indipendenti dalle costanti', () => {
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: 100, vy: 0 }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: 30, vy: 0 }), 'tutto');
});
