// Salvataggio alla chiusura del Foglio del task (punto E della spec #89, T9 #47):
// istantanea all'apertura + valori del modulo → modifiche o nulla; Annulla
// rimette i campi salvati com'erano all'apertura. Valori scritti a mano.
const { test } = require('node:test');
const assert = require('node:assert');
const { modifiche, daSalvare, ripristino } = require('../public/js/foglio.js');
const M = require('../public/js/model.js');

const ID = 'aaaaaaaa-0000-4000-8000-000000000001';
// I valori del modulo all'apertura di «Comprare il pane».
const apertura = () => ({
  id: ID, title: 'Comprare il pane', notes: '', due_date: '2026-12-14', due_time: null, start_date: null, deadline: null,
  project_id: 'p-casa', repeat: 'none', status: 'todo', priority: 0, place: null, remind: 'none', remind_offset: 0,
  assignees: [], labels: ['spesa'],
});

test('niente cambiato: nulla, quindi niente salvataggio né snackbar', () => {
  assert.strictEqual(modifiche(apertura(), apertura()), null);
});

test('una lettera nel titolo: solo il titolo, con l\'id', () => {
  assert.deepStrictEqual(modifiche(apertura(), { ...apertura(), title: 'Comprare il panex' }), { id: ID, title: 'Comprare il panex' });
});

test('priorità cambiata: solo la priorità', () => {
  assert.deepStrictEqual(modifiche(apertura(), { ...apertura(), priority: 1 }), { id: ID, priority: 1 });
});

test('più campi cambiati: tutti e soli quelli', () => {
  const m = modifiche(apertura(), { ...apertura(), due_date: '2026-12-15', due_time: '09:00', labels: ['spesa', 'urgente'] });
  assert.deepStrictEqual(m, { id: ID, due_date: '2026-12-15', due_time: '09:00', labels: ['spesa', 'urgente'] });
});

test('vuoto, null e assente valgono uguale', () => {
  assert.strictEqual(modifiche({ ...apertura(), notes: null }, { ...apertura(), notes: '' }), null);
  const { deadline, ...senza } = apertura();
  assert.strictEqual(modifiche(senza, apertura()), null);
});

test('liste e oggetti per contenuto: stesse etichette e stesso luogo non sono modifiche', () => {
  const luogo = { name: 'Casa', lat: 45.1, lng: 9.2, on: 'arrive' };
  const a = { ...apertura(), place: luogo, labels: ['spesa'] };
  const b = { ...apertura(), place: { on: 'arrive', lng: 9.2, lat: 45.1, name: 'Casa' }, labels: ['spesa'] };
  assert.strictEqual(modifiche(a, b), null);
  assert.deepStrictEqual(modifiche(a, { ...b, place: { ...luogo, on: 'leave' } }), { id: ID, place: { name: 'Casa', lat: 45.1, lng: 9.2, on: 'leave' } });
  assert.deepStrictEqual(modifiche(a, { ...b, labels: [] }), { id: ID, labels: [] });
});

test('titolo svuotato e rimesso uguale: nessuna modifica', () => {
  assert.strictEqual(modifiche(apertura(), { ...apertura(), title: 'Comprare il pane' }), null);
});

test('Annulla: la lettera nel titolo torna com\'era all\'apertura', () => {
  const prima = { id: ID, title: 'Comprare il pane', notes: null, priority: 0, labels: ['spesa'], position: 3, created_at: 1 };
  assert.deepStrictEqual(ripristino(prima, { id: ID, title: 'Comprare il panex' }), { id: ID, title: 'Comprare il pane' });
});

test('Annulla: solo i campi salvati, e quelli che il task non aveva tornano vuoti', () => {
  const prima = { id: ID, title: 'Comprare il pane', priority: 2, labels: ['spesa'] };
  assert.deepStrictEqual(ripristino(prima, { id: ID, priority: 1, deadline: '2026-12-20', labels: [] }),
    { id: ID, priority: 2, deadline: null, labels: ['spesa'] });
});

test('nessuna istantanea o nessun modulo: nulla', () => {
  assert.strictEqual(modifiche(null, apertura()), null);
  assert.strictEqual(modifiche(apertura(), null), null);
});

// Data e avviso si correggono insieme (M.settleWhen), ma solo se si tocca uno di loro.
const salva = (prima, dopo) => daSalvare({ ...apertura(), ...prima }, { ...apertura(), ...prima, ...dopo }, M.settleWhen);

test('solo il promemoria: un inizio rimasto dopo la data non si perde', () => {
  const rimandato = { due_date: '2026-12-28', start_date: '2027-01-01' };
  assert.deepStrictEqual(salva(rimandato, { remind: 'notify' }), { id: ID, remind: 'notify' });
  assert.deepStrictEqual(salva(rimandato, { due_date: '2026-12-29' }), { id: ID, due_date: '2026-12-29', start_date: null });
  assert.deepStrictEqual(salva(rimandato, { title: 'Altro' }), { id: ID, title: 'Altro' });
});

test('avviso messo e tolto, o data tolta che torna a oggi: niente da salvare', () => {
  assert.strictEqual(salva({}, { remind_offset: 30 }), null);
  assert.strictEqual(salva({ due_date: M.today(), remind: 'notify' }, { due_date: null }), null);
});

test('avviso senza giorno: prende oggi, anche scelto a mano, e toglie un inizio dopo', () => {
  assert.deepStrictEqual(salva({ due_date: null }, { remind: 'notify' }), { id: ID, due_date: M.today(), remind: 'notify' });
  assert.deepStrictEqual(salva({ due_date: null, remind: 'notify' }, { due_date: M.today() }), { id: ID, due_date: M.today() });
  assert.deepStrictEqual(salva({ due_date: null, start_date: '2999-01-01' }, { remind: 'notify' }), { id: ID, due_date: M.today(), start_date: null, remind: 'notify' });
});
