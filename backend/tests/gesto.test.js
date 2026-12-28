// Gesto dei fogli dal basso nell'app (punto D della spec #89, regole di T9 #47):
// stato del foglio, origine del trascinamento, direzione, distanza e
// scorrimento del contenuto → nuovo stato, chiusura o scorrimento.
const { test } = require('node:test');
const assert = require('node:assert');
const { esito, prendi, velocita, tiraGiu, spinta, SOGLIA } = require('../public/js/gesto.js');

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
  // Valori letterali ai bordi (SCATTO 24 px, VELOCE 0,5 px/ms), dal contenuto in cima.
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: 24, vy: 0.5, scrollTop: 0 }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: 23, vy: 0.5, scrollTop: 0 }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: 24, vy: 0.49, scrollTop: 0 }), 'tutto');
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'maniglia', dy: -24, vy: -0.5 }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: 79, vy: -1 }), 'tutto');
});

test('metà: su di 100 px dalla maniglia porta a tutto schermo', () => {
  assert.strictEqual(conMeta({ stato: 'meta', origine: 'maniglia', dy: -100 }), 'tutto');
});

test('valori fissi in px, indipendenti dalle costanti', () => {
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: 80, vy: 0 }), 'chiudi');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'maniglia', dy: 79, vy: 0 }), 'tutto');
});

test('velocità: dopo una pausa oltre PAUSA il dito è fermo', () => {
  assert.strictEqual(velocita(0.8, 100), 0.8);
  assert.strictEqual(velocita(0.8, 101), 0);
  assert.strictEqual(velocita(-0.8, 150), 0);
});

// Tira giù per sincronizzare (#93): valori letterali, soglia 70 px, presa 8 px.
test('tira giù dalla cima: sincronizza da 70 px, sotto tira', () => {
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 0, dy: 70 }), 'sincronizza');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 10, dy: 200 }), 'sincronizza');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 0, dy: 69 }), 'tira');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 0, dy: 8 }), 'tira');
});

test('tira giù: prima di 8 px il dito non ha scelto', () => {
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 0, dy: 7 }), 'presto');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: -7, dy: 7 }), 'presto');
});

test('tira giù: contenuto scorso, verso l\'alto o in orizzontale non è un tira giù', () => {
  assert.strictEqual(tiraGiu({ scrollTop: 1, dx: 0, dy: 120 }), 'no');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 0, dy: -120 }), 'no');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: 40, dy: 30 }), 'no');
  assert.strictEqual(tiraGiu({ scrollTop: 0, dx: -90, dy: 80 }), 'no');
});

// Aggiunta rapida (#219): foglio non scorrevole e aggancio verticale anche da input riga singola.
test('esito con scorrevole: false: swipe su già esteso resta sul foglio', () => {
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: SU, meta: true, scorrevole: false }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: SU, meta: false, scorrevole: false }), 'tutto');
  assert.strictEqual(esito({ stato: 'tutto', origine: 'contenuto', dy: SU, meta: true, scorrevole: true }), 'scorri');
});

test('prendi: sotto PRESA aspetta, orizzontale e multilinea lasciano al browser, verticale aggancia', () => {
  assert.strictEqual(prendi({ dx: 0, dy: 7 }), 'presto');
  assert.strictEqual(prendi({ dx: -7, dy: 7, campo: true, rigaSingola: true }), 'presto');
  assert.strictEqual(prendi({ dx: 20, dy: 5 }), 'no');
  assert.strictEqual(prendi({ dx: -20, dy: 10, campo: true, rigaSingola: true }), 'no');
  assert.strictEqual(prendi({ dx: 20, dy: 10, campo: true, rigaSingola: false }), 'no');
  assert.strictEqual(prendi({ dx: 0, dy: 12 }), 'si');
  assert.strictEqual(prendi({ dx: 2, dy: -12, campo: true, rigaSingola: true }), 'si');
  assert.strictEqual(prendi({ dx: 2, dy: 12, campo: true, rigaSingola: false }), 'no');
});

// Contenitore fra 100 e 700, fascia di 56 px: in basso comincia a 644.
const inBasso = (x) => spinta({ a: 100, b: 700, ...x });

test('bordo: chi prende vicino al bordo e sta fermo, o trema, non fa scorrere', () => {
  for (const p of [690, 695, 680]) assert.deepStrictEqual(inBasso({ da: 690, p }), { v: 0, libero: false });
  assert.deepStrictEqual(inBasso({ da: 105, p: 102 }), { v: 0, libero: false });
});

test('bordo: verso il bordo di 16 px scorre, nella direzione giusta', () => {
  assert.ok(inBasso({ da: 670, p: 686 }).v > 0);
  assert.ok(inBasso({ da: 140, p: 124 }).v < 0);
  assert.strictEqual(inBasso({ da: 670, p: 685 }).v, 0);
});

test('bordo: uscito una volta dalla fascia, al ritorno scorre subito e più forte sul bordo', () => {
  const fuori = inBasso({ da: 690, p: 400 });
  assert.deepStrictEqual(fuori, { v: 0, libero: true });
  const poco = inBasso({ da: 690, p: 650, libero: true }).v, tanto = inBasso({ da: 690, p: 690, libero: true }).v;
  assert.ok(poco > 0 && tanto > poco);
  assert.strictEqual(inBasso({ da: 690, p: 900, libero: true }).v, 0.7);
});
