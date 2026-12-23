// Data nella riga del task dell'app (punto C della spec #89, variante B di
// T7 #45): testo e colore per oggi, domani, in ritardo; in Oggi solo l'ora.
// Valori letterali, nel fuso dei test di produzione.
process.env.TZ = 'Europe/Rome';
const { test } = require('node:test');
const assert = require('node:assert');
const M = require('../public/js/model.js');

const LUN = { oggi: '2026-12-14', ora: '10:00' }; // lunedì 14 dicembre 2026, ore 10
const riga = (t, o = {}) => M.dataRiga({ status: 'todo', ...t }, { ...LUN, ...o });

test('oggi verde, domani arancione, in ritardo rosso', () => {
  assert.deepStrictEqual(riga({ due_date: '2026-12-14', due_time: '18:00' }), { testo: 'Oggi 18:00', tono: 'today', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-14' }), { testo: 'Oggi', tono: 'today', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-15', due_time: '09:00' }), { testo: 'Domani 09:00', tono: 'tomorrow', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-13' }), { testo: 'Ieri', tono: 'late', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-09', due_time: '08:30' }), { testo: '9 dic 08:30', tono: 'late', soloOra: false });
});

test('oggi con l\'ora già passata è in ritardo, all\'ora esatta non ancora', () => {
  assert.deepStrictEqual(riga({ due_date: '2026-12-14', due_time: '09:59' }), { testo: 'Oggi 09:59', tono: 'late', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-14', due_time: '10:00' }), { testo: 'Oggi 10:00', tono: 'today', soloOra: false });
});

test('gli altri giorni non hanno colore: nella settimana il giorno, poi la data, con l\'anno se cambia', () => {
  assert.deepStrictEqual(riga({ due_date: '2026-12-17' }), { testo: 'gio 17', tono: '', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-20', due_time: '07:15' }), { testo: 'dom 20 07:15', tono: '', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-21' }), { testo: '21 dic', tono: '', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2027-01-05' }), { testo: '5 gen 2027', tono: '', soloOra: false });
});

test('in Oggi solo l\'ora per i task di oggi; quelli dei giorni prima tengono la data', () => {
  const inOggi = { giorno: '2026-12-14' };
  assert.deepStrictEqual(riga({ due_date: '2026-12-14', due_time: '18:00' }, inOggi), { testo: '18:00', tono: 'today', soloOra: true });
  assert.deepStrictEqual(riga({ due_date: '2026-12-14', due_time: '08:00' }, inOggi), { testo: '08:00', tono: 'late', soloOra: true });
  assert.strictEqual(riga({ due_date: '2026-12-14' }, inOggi), null);
  assert.deepStrictEqual(riga({ due_date: '2026-12-13' }, inOggi), { testo: 'Ieri', tono: 'late', soloOra: false });
});

test('in un giorno di Prossimi solo l\'ora, col colore del giorno', () => {
  assert.deepStrictEqual(riga({ due_date: '2026-12-15', due_time: '09:00' }, { giorno: '2026-12-15' }), { testo: '09:00', tono: 'tomorrow', soloOra: true });
  assert.deepStrictEqual(riga({ due_date: '2026-12-18', due_time: '16:45' }, { giorno: '2026-12-18' }), { testo: '16:45', tono: '', soloOra: true });
});

test('senza data niente; un task fatto non ha colore', () => {
  assert.strictEqual(riga({}), null);
  assert.strictEqual(riga({ due_time: '10:00' }), null);
  assert.deepStrictEqual(riga({ status: 'done', due_date: '2026-12-14', due_time: '08:00' }), { testo: 'Oggi 08:00', tono: '', soloOra: false });
  assert.deepStrictEqual(riga({ status: 'done', due_date: '2026-12-10' }), { testo: '10 dic', tono: '', soloOra: false });
});

test('a cavallo di mezzanotte e dell\'anno', () => {
  const sera = { oggi: '2026-12-31', ora: '23:59' };
  assert.deepStrictEqual(riga({ due_date: '2026-12-31', due_time: '23:30' }, sera), { testo: 'Oggi 23:30', tono: 'late', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2027-01-01', due_time: '00:00' }, sera), { testo: 'Domani 00:00', tono: 'tomorrow', soloOra: false });
  const notte = { oggi: '2027-01-01', ora: '00:00' };
  assert.deepStrictEqual(riga({ due_date: '2026-12-31', due_time: '23:30' }, notte), { testo: 'Ieri 23:30', tono: 'late', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2027-01-01', due_time: '00:00' }, notte), { testo: 'Oggi 00:00', tono: 'today', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-12-28' }, notte), { testo: '28 dic 2026', tono: 'late', soloOra: false });
  assert.strictEqual(M.nowHm(new Date(2027, 0, 1, 0, 5)), '00:05');
  assert.strictEqual(M.ymd(new Date(2027, 0, 1, 0, 5)), '2027-01-01');
});

test('nei giorni del cambio d\'ora (Europe/Rome) domani e la settimana restano giusti', () => {
  // L'ora legale parte domenica 29 marzo 2026 e finisce domenica 25 ottobre 2026.
  assert.deepStrictEqual(riga({ due_date: '2026-03-29' }, { oggi: '2026-03-28' }), { testo: 'Domani', tono: 'tomorrow', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-03-31' }, { oggi: '2026-03-29' }), { testo: 'mar 31', tono: '', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-10-25' }, { oggi: '2026-10-24' }), { testo: 'Domani', tono: 'tomorrow', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-10-30' }, { oggi: '2026-10-24' }), { testo: 'ven 30', tono: '', soloOra: false });
  assert.deepStrictEqual(riga({ due_date: '2026-10-31' }, { oggi: '2026-10-24' }), { testo: '31 ott', tono: '', soloOra: false });
});

// + dell'Aggiunta rapida lasciato su un task (#96): diventa padre solo un task
// che nell'app non è un sottotask (S.parent: padre che esiste e non è cancellato).
test('padreDelPiu: padre solo un task principale, anche orfano', () => {
  const capo = { id: 'a' };
  assert.strictEqual(M.padreDelPiu(capo, null), 'a');
  assert.strictEqual(M.padreDelPiu({ id: 'b', parent_id: 'a' }, capo), null);
  assert.strictEqual(M.padreDelPiu({ id: 'c', parent_id: 'sparito' }, null), 'c');
  assert.strictEqual(M.padreDelPiu({ id: 'd', deleted: 1 }, null), null);
  assert.strictEqual(M.padreDelPiu(null, null), null);
});
