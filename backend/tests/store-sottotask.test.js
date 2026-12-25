// store.js con i sottotask a 4 livelli (A2, #68), come gira nell'app senza
// server: localStorage in memoria, nessuna rete.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
let S;
beforeEach(() => {
  const mem = new Map();
  const window = { RaptorModel: M, RaptorPlan: Plan, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: {}, console, queueMicrotask, setTimeout, clearTimeout, crypto });
  S = window.RaptorStore;
});
// Albero da coppie [titolo, titolo del padre, campi]: torna titolo → id.
function albero(...righe) {
  const id = {};
  for (const [t, p, f = {}] of righe) id[t] = S.saveTask({ title: t, parent_id: p ? id[p] : null, ...f }).id;
  return id;
}
const get = (id) => S.task(id);
const field = (ids, k) => ids.map((id) => get(id)[k]);

test('A2 §1: lo store non mette niente sotto L4 né fa giri; un ramo spostato si appiattisce a L4', () => {
  const c = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['L4', 'L3'], ['X'], ['Extra'], ['SubFiglio', 'Extra']);
  assert.equal(get(c.L4).parent_id, c.L3);
  S.saveTask({ id: c.X, parent_id: c.L4 });
  assert.equal(get(c.X).parent_id, null);
  S.saveTask({ id: c.R, parent_id: c.L2 });
  assert.equal(get(c.R).parent_id, null);
  S.saveTask({ id: c.Extra, parent_id: c.L3 });
  assert.deepEqual(field([c.Extra, c.SubFiglio], 'parent_id'), [c.L3, c.L3]);
  assert.equal(S.saveTask({ title: 'Nuovo', parent_id: c.L4 }).parent_id, null);
});

test('A2 §2: spunto A in R → A → B → C: tutto il ramo fatto, C ricorrente senza avanzare, R aperto', () => {
  const c = albero(['R'], ['A', 'R'], ['B', 'A'], ['C', 'B', { repeat: 'daily', due_date: '2026-12-15' }]);
  S.toggleDone(c.A);
  assert.deepEqual(field([c.R, c.A, c.B, c.C], 'status'), ['todo', 'done', 'done', 'done']);
  assert.equal(get(c.C).due_date, '2026-12-15');
});

test('A2 §2: riapro B: B, A e R da fare, il fratello A2 resta fatto; riapro R: A resta fatto', () => {
  const c = albero(['R'], ['A', 'R'], ['B', 'A'], ['A2', 'R']);
  S.toggleDone(c.R);
  assert.deepEqual(field([c.R, c.A, c.B, c.A2], 'status'), ['done', 'done', 'done', 'done']);
  S.toggleDone(c.B);
  assert.deepEqual(field([c.R, c.A, c.B, c.A2], 'status'), ['todo', 'todo', 'todo', 'done']);
  S.toggleDone(c.R);
  S.toggleDone(c.R);
  assert.deepEqual(field([c.R, c.A], 'status'), ['todo', 'done']);
});

test('A2 §3: R giornaliero spuntato avanza e riapre i discendenti a ogni livello', () => {
  const c = albero(['R', null, { repeat: 'daily', due_date: M.today() }], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2']);
  S.saveTask({ id: c.L1, status: 'done' }); S.saveTask({ id: c.L2, status: 'done' });
  S.toggleDone(c.R);
  assert.equal(get(c.R).due_date, M.addDays(M.today(), 1));
  assert.deepEqual(field([c.R, c.L1, c.L2, c.L3], 'status'), ['todo', 'todo', 'todo', 'todo']);
});

test('A2 §5: spostare R sposta tutti; cambiare progetto ad A lo stacca con i suoi discendenti', () => {
  const P1 = S.saveProject({ name: 'Uno' }).id, P2 = S.saveProject({ name: 'Due' }).id;
  const c = albero(['R', null, { project_id: P1 }], ['A', 'R'], ['B', 'A']);
  assert.deepEqual(field([c.A, c.B], 'project_id'), [P1, P1]);
  S.saveTask({ id: c.R, project_id: P2 });
  assert.deepEqual(field([c.R, c.A, c.B], 'project_id'), [P2, P2, P2]);
  S.saveTask({ id: c.A, project_id: P1 });
  assert.deepEqual([get(c.A).parent_id, get(c.A).project_id, get(c.B).parent_id, get(c.B).project_id, get(c.R).project_id], [null, P1, c.A, P1, P2]);
});

test('A2 §6: cancellare A cancella il ramo e le dipendenze verso di esso; R resta', () => {
  const c = albero(['R'], ['A', 'R'], ['B', 'A'], ['C', 'B'], ['W']);
  S.saveTask({ id: c.W, deps: [c.C] });
  assert.deepEqual(S.descendants(c.A).map((t) => t.id), [c.B, c.C]);
  S.deleteTask(c.A);
  assert.deepEqual(field([c.R, c.A, c.B, c.C], 'deleted'), [0, 1, 1, 1]);
  assert.deepEqual(get(c.W).deps, []);
});

test('A2 §4: contatore fatti/totali sui soli figli diretti (S.children), anche dopo la cascata', () => {
  const c = albero(['R'], ['L1', 'R'], ['L2a', 'L1', { status: 'done' }], ['L2b', 'L1']);
  const conta = (id) => { const k = S.children(id); return `${k.filter((x) => x.status === 'done').length}/${k.length}`; };
  assert.deepEqual([conta(c.R), conta(c.L1)], ['0/1', '1/2']);
  S.toggleDone(c.L1);
  assert.deepEqual([conta(c.R), conta(c.L1)], ['1/1', '2/2']);
});

test('A2 §8: Esplodi su Documenti e su Viaggio con model.explodePatch, poi Annulla', () => {
  const c = albero(['Viaggio'], ['Documenti', 'Viaggio'], ['Passaporto', 'Documenti']);
  const esplodi = (id) => { const x = M.explodePatch(get(id), S.children(id)); for (const f of x.patches) S.saveTask(f); return x.undo; };
  let undo = esplodi(c.Documenti);
  assert.deepEqual(field([c.Documenti, c.Passaporto], 'parent_id'), [c.Viaggio, c.Viaggio]);
  for (const f of undo) S.saveTask(f);
  assert.deepEqual(field([c.Documenti, c.Passaporto], 'parent_id'), [c.Viaggio, c.Documenti]);
  undo = esplodi(c.Viaggio);
  assert.deepEqual(field([c.Viaggio, c.Documenti, c.Passaporto], 'parent_id'), [null, null, c.Documenti]);
  for (const f of undo) S.saveTask(f);
  assert.deepEqual(field([c.Documenti, c.Passaporto], 'parent_id'), [c.Viaggio, c.Documenti]);
});
