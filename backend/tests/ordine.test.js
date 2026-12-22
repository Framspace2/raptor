// Un solo invio con cose nuove che dipendono l'una dall'altra, come dopo un
// po' di lavoro offline: l'ordine in cui arrivano non deve far perdere niente.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-ordine-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
const db = require('../db');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const anna = db.createUser({ username: 'anna', password: 'password123' }).id;
const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const t0 = Date.now() - 10000;

test('evento e task creati offline in un progetto nuovo restano nel progetto', () => {
  db.applyChanges(anna, { events: [{ id: 'ordine-ev-1', title: 'Sopralluogo', project_id: 'ordine-pr-1', start_date: '2027-03-10', updated_at: t0 }],
    tasks: [{ id: 'ordine-ta-1', title: 'Preventivo', project_id: 'ordine-pr-1', updated_at: t0 }], projects: [{ id: 'ordine-pr-1', name: 'Cantiere', updated_at: t0 }] });
  assert.strictEqual(riga('events', 'ordine-ev-1').project_id, 'ordine-pr-1');
  assert.strictEqual(riga('tasks', 'ordine-ta-1').project_id, 'ordine-pr-1');
});

test('sottoprogetti nuovi: restano al loro posto anche se la madre arriva dopo', () => {
  const p = (id, parent_id) => ({ id, name: id, parent_id, updated_at: t0 });
  db.applyChanges(anna, { projects: [p('ordine-figlio', 'ordine-madre'), p('ordine-nipote', 'ordine-figlio'), p('ordine-madre', 'ordine-nonna'), p('ordine-nonna', null)] });
  assert.deepStrictEqual(['ordine-nipote', 'ordine-figlio', 'ordine-madre', 'ordine-nonna'].map((id) => riga('projects', id).parent_id), ['ordine-figlio', 'ordine-madre', 'ordine-nonna', null]);
  // Un giro fra progetti nuovi non blocca l'invio.
  db.applyChanges(anna, { projects: [p('ordine-giro-1', 'ordine-giro-2'), p('ordine-giro-2', 'ordine-giro-1')] });
  assert.ok(['ordine-giro-1', 'ordine-giro-2'].some((id) => riga('projects', id).parent_id === null));
});

test('progetto eliminato e suo evento modificato nello stesso invio: l’evento resta, senza progetto', () => {
  const e = { ...riga('events', 'ordine-ev-1') }, p = riga('projects', 'ordine-pr-1');
  db.applyChanges(anna, { events: [{ ...e, title: 'Sopralluogo spostato', project_id: null, updated_at: t0 + 2000, _base: e }], projects: [{ ...p, deleted: 1, updated_at: t0 + 2000, _base: p }] });
  const dopo = riga('events', 'ordine-ev-1');
  assert.deepStrictEqual([dopo.title, dopo.project_id, dopo.deleted], ['Sopralluogo spostato', null, 0]);
});

test('evento tolto da un progetto che nello stesso invio esce dalla madre condivisa: resta a chi l’ha creato', () => {
  const capo = db.createUser({ username: 'capo', password: 'password123' }).id;
  db.applyChanges(capo, { projects: [{ id: 'ordine-m', name: 'M', updated_at: t0 }] });
  db.applyChanges(capo, { projects: [{ id: 'ordine-f', name: 'F', parent_id: 'ordine-m', updated_at: t0 }] });
  db.shareProject(capo, 'ordine-m', anna, 'admin');
  db.applyChanges(anna, { events: [{ id: 'ordine-ev-2', title: 'Mio', project_id: 'ordine-f', start_date: '2027-03-10', updated_at: t0 }] });
  const e = riga('events', 'ordine-ev-2'), p = riga('projects', 'ordine-f');
  db.applyChanges(anna, { events: [{ ...e, project_id: null, updated_at: t0 + 1000, _base: e }], projects: [{ ...p, parent_id: null, updated_at: t0 + 2000, _base: p }] });
  const dopo = riga('events', 'ordine-ev-2');
  assert.deepStrictEqual([dopo.user_id, dopo.project_id], [anna, null]);
});
