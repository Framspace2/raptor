// store.js con i sottotask a 4 livelli (A2, #68), come gira nell'app senza
// server: localStorage in memoria, nessuna rete.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const Calendar = require('../public/js/calendario.js');

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
let S;
beforeEach(() => {
  const mem = new Map();
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorCalendario: Calendar, dispatchEvent() {}, addEventListener() {} };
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

test('D4: estrarre una volta futura conserva il ramo, la sezione e le dipendenze interne', () => {
  const day = M.today(), occurrence = M.addDays(day, 2);
  const p = S.saveProject({ name: 'Lavoro' }).id;
  const section = S.saveSection({ project_id: p, name: 'Verifica' }).id;
  const ids = albero(
    ['R', null, { project_id: p, section_id: section, repeat: 'daily', due_date: day, due_time: '09:00', duration: 90, duration_unit: 'minute', deadline: occurrence }],
    ['Controllo', 'R', { status: 'done' }],
    ['Firma', 'Controllo']
  );
  S.saveTask({ id: ids.Firma, deps: [ids.Controllo] });
  S.saveSection({ id: section, config: { rules: { status: 'done', subs: ['Nuovo modello'] } } });

  const moved = S.moveTaskOccurrence(ids.R, occurrence, { due_date: M.addDays(day, 5), due_time: '14:00' });
  assert.equal(moved.repeat, 'none');
  assert.equal(moved.due_time, '14:00');
  const tail = S.tasks().find((row) => row.title === 'R' && row.id !== moved.id && row.id !== ids.R);
  assert.equal(tail.due_date, M.addDays(day, 3));
  assert.equal(M.nextDue(M.addDays(day, 1), get(ids.R).repeat), null);
  assert.equal(get(ids.Controllo).status, 'done');
  for (const root of [moved, tail]) {
    assert.equal(root.section_id, section);
    assert.equal(root.status, 'todo');
    assert.equal(root.duration, 90);
    assert.equal(root.deadline, occurrence);
    const [check, sign] = S.descendants(root.id);
    assert.equal(S.descendants(root.id).length, 2);
    assert.equal(check.title, 'Controllo');
    assert.notEqual(check.id, ids.Controllo);
    assert.equal(check.parent_id, root.id);
    assert.equal(check.status, 'todo');
    assert.equal(sign.parent_id, check.id);
    assert.equal(sign.deps[0], check.id);
  }
  assert.notEqual(S.children(moved.id)[0].id, S.children(tail.id)[0].id);
});

test('D4: spostare la prossima volta mantiene il ramo originale per la continuazione', () => {
  const day = M.today();
  const ids = albero(['R', null, { repeat: 'daily', due_date: day, due_time: '09:00' }], ['Già fatto', 'R', { status: 'done' }]);
  const moved = S.moveTaskOccurrence(ids.R, day, { due_date: day, due_time: '14:00' });
  assert.equal(get(ids.R).due_date, M.addDays(day, 1));
  assert.equal(get(ids['Già fatto']).status, 'todo');
  assert.equal(S.children(moved.id)[0].status, 'done');
});

test('D4: spostare ogni! conserva il ramo e aspetta la spunta per la prossima data', () => {
  const today = M.today(), movedDay = M.addDays(today, 5);
  const ids = albero(
    ['R', null, { repeat: 'FREQ=DAILY;INTERVAL=2', repeat_from: 'completion', repeat_text: 'ogni! 2 giorni', due_date: today, due_time: '09:00' }],
    ['Controllo', 'R', { status: 'done' }]
  );
  const before = get(ids.R);
  const moved = S.moveTaskOccurrence(ids.R, today, { due_date: movedDay, due_time: '14:00' });
  assert.equal(moved.id, ids.R);
  assert.equal(moved.due_date, movedDay);
  assert.equal(moved.due_time, '14:00');
  for (const field of M.REPEAT_FIELDS) assert.equal(moved[field], before[field]);
  assert.equal(S.tasks().length, 2);
  assert.equal(get(ids.Controllo).parent_id, ids.R);
  assert.equal(get(ids.Controllo).status, 'done');

  S.toggleDone(ids.R);
  assert.equal(get(ids.R).due_date, M.addDays(M.today(), 2));
  assert.equal(get(ids.R).due_time, '14:00');
  assert.equal(get(ids.Controllo).status, 'todo');
});
