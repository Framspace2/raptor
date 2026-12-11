// Barra di navigazione dell'app (punto B della spec #89, tabella di T12 #80):
// valore grezzo di «raptor.navbar» → barra valida, e i limiti di ⋯ e «Aggiungi».
// L'ultima riga della tabella (PC, browser del telefono, PWA: nessuna
// impostazione, barra di oggi) è dell'interfaccia: la provano le superfici.
const { test } = require('node:test');
const assert = require('node:assert');
const { barra, puoTogliere, puoAggiungere, mancanti } = require('../public/js/barra.js');

const DI_SERIE = { pulsanti: ['oggi', 'prossimi', 'sveglie', 'naviga'], piu: 'destra' };

test('T12: nessuna raptor.navbar → Oggi · Prossimi · Sveglie · Naviga, + a destra', () => {
  assert.deepStrictEqual(barra(null), DI_SERIE);
});

test('T12: In arrivo, Oggi, Cerca con + al Centro → In arrivo · Oggi · Cerca · Naviga, + al centro', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["inarrivo","oggi","cerca"],"piu":"centro"}'),
    { pulsanti: ['inarrivo', 'oggi', 'cerca', 'naviga'], piu: 'centro' });
});

test('T12: con 5 pulsanti nessuna voce «Aggiungi»; sotto i 5 c\'è, con i pulsanti mancanti', () => {
  const cinque = barra('{"pulsanti":["oggi","prossimi","sveglie","inarrivo","naviga"],"piu":"destra"}');
  assert.deepStrictEqual(cinque.pulsanti, ['oggi', 'prossimi', 'sveglie', 'inarrivo', 'naviga']);
  assert.strictEqual(puoAggiungere(cinque), false);
  const quattro = barra('{"pulsanti":["oggi","prossimi","sveglie","naviga"],"piu":"destra"}');
  assert.strictEqual(puoAggiungere(quattro), true);
  assert.deepStrictEqual(mancanti(quattro), ['inarrivo', 'cerca', 'filtri']);
});

test('T12: con 3 pulsanti (Naviga + 2) il menu ⋯ non toglie nessun pulsante', () => {
  const tre = barra('{"pulsanti":["oggi","cerca","naviga"],"piu":"sinistra"}');
  assert.deepStrictEqual(tre, { pulsanti: ['oggi', 'cerca', 'naviga'], piu: 'sinistra' });
  assert.strictEqual(puoTogliere(tre, 'oggi'), false);
  assert.strictEqual(puoTogliere(tre, 'cerca'), false);
  assert.strictEqual(puoTogliere(tre, 'naviga'), false);
});

test('con 4 pulsanti ⋯ toglie gli altri ma mai Naviga', () => {
  const quattro = barra('{"pulsanti":["oggi","prossimi","sveglie","naviga"],"piu":"destra"}');
  assert.strictEqual(puoTogliere(quattro, 'prossimi'), true);
  assert.strictEqual(puoTogliere(quattro, 'naviga'), false);
});

test('T12: chiave illeggibile → barra di serie', () => {
  assert.deepStrictEqual(barra('{pulsanti: oggi'), DI_SERIE);
  assert.deepStrictEqual(barra(''), DI_SERIE);
  assert.deepStrictEqual(barra('42'), DI_SERIE);
  assert.deepStrictEqual(barra('null'), DI_SERIE);
  assert.deepStrictEqual(barra('["oggi","prossimi","naviga"]'), DI_SERIE);
  assert.deepStrictEqual(barra('{"pulsanti":"oggi,prossimi,naviga","piu":"centro"}'), DI_SERIE);
  assert.deepStrictEqual(barra('{"piu":"sinistra"}'), DI_SERIE);
});

test('T12: meno di 3 pulsanti validi dopo aver scartato gli sconosciuti → barra di serie, + a destra', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["oggi","progetti","calendario","naviga"],"piu":"centro"}'), DI_SERIE);
  assert.deepStrictEqual(barra('{"pulsanti":["Oggi","Prossimi","naviga"],"piu":"sinistra"}'), DI_SERIE);
  assert.deepStrictEqual(barra('{"pulsanti":[1,null,{"id":"oggi"},"naviga"],"piu":"destra"}'), DI_SERIE);
  assert.deepStrictEqual(barra('{"pulsanti":[],"piu":"centro"}'), DI_SERIE);
});

test('gli sconosciuti si scartano e se ne restano 3 la barra vale', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["oggi","progetti","sveglie","naviga"],"piu":"centro"}'),
    { pulsanti: ['oggi', 'sveglie', 'naviga'], piu: 'centro' });
});

test('ogni pulsante una volta: i doppioni si scartano tenendo il primo', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["cerca","oggi","cerca","oggi","naviga"],"piu":"destra"}'),
    { pulsanti: ['cerca', 'oggi', 'naviga'], piu: 'destra' });
  assert.deepStrictEqual(barra('{"pulsanti":["oggi","oggi","naviga"],"piu":"destra"}'), DI_SERIE);
});

test('Naviga c\'è sempre ed è in fondo: aggiunta se manca, spostata se è in mezzo, una volta sola', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["oggi","prossimi"],"piu":"destra"}'),
    { pulsanti: ['oggi', 'prossimi', 'naviga'], piu: 'destra' });
  assert.deepStrictEqual(barra('{"pulsanti":["naviga","oggi","prossimi","sveglie"],"piu":"destra"}'),
    { pulsanti: ['oggi', 'prossimi', 'sveglie', 'naviga'], piu: 'destra' });
  assert.deepStrictEqual(barra('{"pulsanti":["oggi","naviga","filtri","naviga"],"piu":"sinistra"}'),
    { pulsanti: ['oggi', 'filtri', 'naviga'], piu: 'sinistra' });
});

test('più di 5 pulsanti: si tengono i primi 4 e Naviga', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["oggi","prossimi","sveglie","inarrivo","cerca","filtri","naviga"],"piu":"centro"}'),
    { pulsanti: ['oggi', 'prossimi', 'sveglie', 'inarrivo', 'naviga'], piu: 'centro' });
  assert.deepStrictEqual(barra('{"pulsanti":["filtri","cerca","inarrivo","sveglie","prossimi"],"piu":"destra"}'),
    { pulsanti: ['filtri', 'cerca', 'inarrivo', 'sveglie', 'naviga'], piu: 'destra' });
});

test('posizione del + assente o non valida → a destra, pulsanti tenuti', () => {
  assert.deepStrictEqual(barra('{"pulsanti":["inarrivo","oggi","cerca"]}'),
    { pulsanti: ['inarrivo', 'oggi', 'cerca', 'naviga'], piu: 'destra' });
  assert.deepStrictEqual(barra('{"pulsanti":["inarrivo","oggi","cerca"],"piu":"Centro"}'),
    { pulsanti: ['inarrivo', 'oggi', 'cerca', 'naviga'], piu: 'destra' });
  assert.deepStrictEqual(barra('{"pulsanti":["inarrivo","oggi","cerca"],"piu":2}'),
    { pulsanti: ['inarrivo', 'oggi', 'cerca', 'naviga'], piu: 'destra' });
});

test('le tre posizioni del + valide restano', () => {
  for (const piu of ['sinistra', 'centro', 'destra']) {
    assert.strictEqual(barra(`{"pulsanti":["oggi","prossimi","sveglie"],"piu":"${piu}"}`).piu, piu);
  }
});
