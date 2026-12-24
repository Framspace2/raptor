// Sottotask fino a 4 livelli sotto la radice (A2, #68; spec #116): le regole
// di model.js con gli esempi input → risultato della decisione.
const { test, mock } = require('node:test');
const assert = require('node:assert');
const M = require('../public/js/model.js');

// Albero da coppie [id, padre, campi]: righe come quelle salvate.
const albero = (...righe) => righe.map(([id, parent_id = null, f = {}], i) => ({ id, parent_id, status: 'todo', repeat: 'none', project_id: 'P1', position: i, ...f }));
const getter = (list) => (id) => list.find((t) => t.id === id) || null;
const ids = (list) => list.map((t) => t.id);

test('livello: la radice è 0, i discendenti contano i padri vivi', () => {
  const l = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['L4', 'L3'], ['X', 'via', { }], ['Y', 'Z'], ['Z', null, { deleted: 1 }]);
  const get = getter(l);
  assert.deepStrictEqual(['R', 'L1', 'L2', 'L3', 'L4'].map((id) => M.level(get(id), get)), [0, 1, 2, 3, 4]);
  assert.strictEqual(M.level(get('X'), get), 0);   // padre assente: vale come radice
  assert.strictEqual(M.level(get('Y'), get), 0);   // padre cancellato: idem
  assert.deepStrictEqual(ids(M.ancestors(get('L3'), get)), ['L2', 'L1', 'R']);
});

test('discendenti a ogni livello, il padre prima dei figli, anche con un giro', () => {
  const l = albero(['R'], ['A', 'R'], ['B', 'A'], ['C', 'B'], ['A2', 'R'], ['G1', 'G2'], ['G2', 'G1']);
  assert.deepStrictEqual(ids(M.descendants('R', l)), ['A', 'B', 'C', 'A2']);
  assert.deepStrictEqual(ids(M.descendants('C', l)), []);
  assert.deepStrictEqual(ids(M.descendants('G1', l)), ['G2']);
});

test('limite: sotto L4 non si mette niente, niente giri, si conta il sottoalbero', () => {
  const l = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['L4', 'L3'], ['X'], ['E'], ['S', 'E']);
  assert.strictEqual(M.canNest('X', 'L4', l), false);
  assert.strictEqual(M.canNest('X', 'L3', l), true);
  assert.strictEqual(M.canNest('R', 'L2', l), false);   // giro
  assert.strictEqual(M.canNest('L1', 'L1', l), false);
  assert.strictEqual(M.canNest('E', 'L3', l), false);   // S finirebbe a L5
  assert.strictEqual(M.canNest('E', 'L3', l, false), true);   // store: si appiattisce dopo
  assert.strictEqual(M.canNest('E', 'L2', l), true);
  assert.strictEqual(M.canNest('X', null, l), true);
});

test('A2 §2: spunto A in R → A → B → C (C giornaliero): A, B e C fatti, R resta da fare', () => {
  const l = albero(['R'], ['A', 'R'], ['B', 'A'], ['C', 'B', { repeat: 'daily', due_date: '2026-12-15' }]);
  const out = M.childrenAfterDone(l[1], M.descendants('A', l), 7);
  assert.deepStrictEqual(out, [{ id: 'B', status: 'done', completed_at: 7 }, { id: 'C', status: 'done', completed_at: 7 }]);
});

test('A2 §2: riapro B in un albero chiuso: B, A e R da fare, il fratello A2 resta fatto', () => {
  const l = albero(['R', null, { status: 'done' }], ['A', 'R', { status: 'done' }], ['B', 'A', { status: 'done' }], ['A2', 'R', { status: 'done' }]);
  const get = getter(l);
  assert.deepStrictEqual(M.reopenAncestors(get('B'), get), [{ id: 'A', status: 'todo', completed_at: null }, { id: 'R', status: 'todo', completed_at: null }]);
  // Riaprire R lascia A chiuso: R non ha antenati da riaprire.
  assert.deepStrictEqual(M.reopenAncestors(get('R'), get), []);
});

test('A2 §3: R giornaliero spuntato riapre i discendenti a ogni livello', () => {
  const l = albero(['R', null, { repeat: 'daily', due_date: '2026-12-15' }], ['L1', 'R', { status: 'done' }], ['L2', 'L1', { status: 'done' }], ['L3', 'L2']);
  assert.deepStrictEqual(M.childrenAfterDone(l[0], M.descendants('R', l)), [{ id: 'L1', status: 'todo', completed_at: null }, { id: 'L2', status: 'todo', completed_at: null }]);
});

test('A2 §3: R giornaliero con scadenza 2026-12-15 spuntato quel giorno: 2026-12-16, L1 e L2 riaperti, L3 da fare', () => {
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 11, 15, 10).getTime() });
  try {
    const l = albero(['R', null, { repeat: 'daily', due_date: '2026-12-15' }], ['L1', 'R', { status: 'done', completed_at: 5 }], ['L2', 'L1', { status: 'done', completed_at: 5 }], ['L3', 'L2']);
    const r = M.nextAfterDone(l[0]);
    assert.deepStrictEqual([r.due_date, r.status, r.completed_at], ['2026-12-16', 'todo', null]);
    const out = M.childrenAfterDone(l[0], M.descendants('R', l));
    const after = l.slice(1).map((t) => ({ ...t, ...out.find((c) => c.id === t.id) }));
    assert.deepStrictEqual(after.map((t) => [t.id, t.status, t.completed_at ?? null, t.position]), [['L1', 'todo', null, 1], ['L2', 'todo', null, 2], ['L3', 'todo', null, 3]]);
  } finally { mock.timers.reset(); }
});

test('padre cancellato a metà catena: i suoi figli sono radici, la riparazione non scende sotto di lui', () => {
  // R (P1) → L1 → D (cancellato) → X (P2) → X1 → X2 → X3 → X4: per l'app X è una radice con 4 livelli.
  const l = albero(['R'], ['L1', 'R'], ['D', 'L1', { deleted: 1 }], ['X', 'D', { project_id: 'P2' }], ['X1', 'X', { project_id: 'P2' }], ['X2', 'X1', { project_id: 'P2' }], ['X3', 'X2', { project_id: 'P2' }], ['X4', 'X3', { project_id: 'P2' }]);
  assert.deepStrictEqual(ids(M.descendants('R', l)), ['L1']);
  assert.deepStrictEqual(M.treeFixes(l[0], l), []);
  assert.deepStrictEqual(M.treeFixes(l[3], l), []);
  assert.deepStrictEqual(M.repairTree(l), []);
});

test('A2 §8: Esplodi sale di un livello: su Documenti Passaporto va sotto Viaggio, su Viaggio Documenti diventa radice', () => {
  const l = albero(['Viaggio', null, { position: 100, due_date: '2026-12-20', priority: 2 }], ['Documenti', 'Viaggio', { position: 200 }], ['Passaporto', 'Documenti', { position: 300, priority: 1 }]);
  const get = getter(l);
  let x = M.explodePatch(get('Documenti'), [get('Passaporto')]);
  assert.deepStrictEqual(x.patches.map((f) => [f.id, f.parent_id]), [['Passaporto', 'Viaggio']]);
  assert.deepStrictEqual(x.undo.map((f) => [f.id, f.parent_id, f.position, f.priority]), [['Passaporto', 'Documenti', 300, 1]]);
  x = M.explodePatch(get('Viaggio'), [get('Documenti')]);
  assert.deepStrictEqual(x.patches, [{ id: 'Documenti', parent_id: null, position: 100, due_date: '2026-12-20', due_time: null, priority: 2 }]);
  assert.deepStrictEqual(x.undo, [{ id: 'Documenti', parent_id: 'Viaggio', position: 200, due_date: null, due_time: null, priority: 0, assignees: [], section_id: null }]);
});

test('A2 §5: progetto di un sottotask', () => {
  const R = { id: 'R', project_id: 'P1' };
  const A = { id: 'A', parent_id: 'R', project_id: 'P1' };
  // Cambio di progetto diretto al sottotask: si stacca e diventa radice.
  assert.deepStrictEqual(M.settleProject({ ...A, project_id: 'P2' }, A, R), { parent_id: null });
  // Altrimenti segue il padre: nuovo, spostato sotto un altro padre, o senza cambi.
  assert.deepStrictEqual(M.settleProject({ id: 'N', parent_id: 'R', project_id: null }, null, R), { project_id: 'P1' });
  assert.deepStrictEqual(M.settleProject({ ...A, parent_id: 'R', project_id: 'P9' }, { ...A, parent_id: 'Q', project_id: 'P9' }, R), { project_id: 'P1' });
  assert.deepStrictEqual(M.settleProject(A, A, R), { project_id: 'P1' });
  assert.deepStrictEqual(M.settleProject({ id: 'R', project_id: 'P2' }, R, null), {});
});

test('A2 §1 e §7: riparazione di un albero: oltre L4 sotto l\'antenato L3, tutti nel progetto della radice', () => {
  // Extra → SubFiglio spostato sotto L3: Extra a L4, SubFiglio appiattito a L4.
  const l = albero(['R', null, { project_id: 'P2' }], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['Extra', 'L3'], ['SubFiglio', 'Extra'], ['Giù', 'SubFiglio']);
  assert.deepStrictEqual(M.treeFixes(l[0], l), [
    { id: 'L1', project_id: 'P2' }, { id: 'L2', project_id: 'P2' }, { id: 'L3', project_id: 'P2' }, { id: 'Extra', project_id: 'P2' },
    { id: 'SubFiglio', parent_id: 'L3', project_id: 'P2' }, { id: 'Giù', parent_id: 'L3', project_id: 'P2' },
  ]);
  assert.deepStrictEqual(M.treeFixes(l[1], l.slice(1, 4)), []);
});

test('riparazione dei dati salvati: giri spezzati e catene oltre L4 appiattite, nessun task perso', () => {
  const l = albero(['A', 'C'], ['B', 'A'], ['C', 'B'], ['c0'], ['c1', 'c0'], ['c2', 'c1'], ['c3', 'c2'], ['c4', 'c3'], ['c5', 'c4'], ['c6', 'c5'], ['ok']);
  const fixes = M.repairTree(l);
  const after = l.map((t) => ({ ...t, ...fixes.find((f) => f.id === t.id) }));
  const get = getter(after);
  assert.strictEqual(after.length, l.length);
  assert.strictEqual(after.filter((t) => ['A', 'B', 'C'].includes(t.id) && !t.parent_id).length, 1);   // un solo padre tolto
  assert.ok(after.every((t) => M.level(t, get) <= 4));
  assert.deepStrictEqual(['c5', 'c6'].map((id) => get(id).parent_id), ['c3', 'c3']);
  assert.ok(!fixes.some((f) => f.id === 'ok' || f.id === 'c4'));
  assert.deepStrictEqual(M.repairTree(after), []);
});

test('ordine per livello (import): radici prima, ogni padre prima dei figli, oltre L4 appiattito', () => {
  const l = albero(['n5', 'n4'], ['n4', 'n3'], ['n3', 'n2'], ['n2', 'n1'], ['n1', 'n0'], ['n0']);
  const out = M.byLevel(l);
  assert.deepStrictEqual(ids(out).slice(0, 4), ['n0', 'n1', 'n2', 'n3']);
  assert.ok(out.every((t, i) => !t.parent_id || ids(out.slice(0, i)).includes(t.parent_id)));
  assert.strictEqual(out.find((t) => t.id === 'n5').parent_id, 'n3');
});

test('padreDelPiu: il + lasciato su un task fino a L3 ne crea un sottotask, su L4 no', () => {
  const l = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['L4', 'L3'], ['O', 'sparito'], ['D', null, { deleted: 1 }]);
  const get = getter(l);
  assert.deepStrictEqual(['R', 'L1', 'L3', 'O'].map((id) => M.padreDelPiu(get(id), get)), ['R', 'L1', 'L3', 'O']);
  assert.strictEqual(M.padreDelPiu(get('L4'), get), null);
  assert.strictEqual(M.padreDelPiu(get('D'), get), null);
  assert.strictEqual(M.padreDelPiu(null, get), null);
});

// ── Import e «Scrivi in blocco» (A2 §8) ─────────────────────
const I = require('../public/js/importer.js');
const B = require('../public/js/bulk.js');
const { parse } = require('../public/js/parse.js');

test('import CSV: INDENT 1–5 tiene i livelli, oltre 5 si appiattisce a L4, i salti si agganciano', () => {
  const csv = 'TYPE,CONTENT,INDENT\ntask,Viaggio,1\ntask,Documenti,2\ntask,Passaporto,3\ntask,Visto,4\ntask,Foto,5\ntask,Troppo,7\ntask,Altro,1\ntask,Salto,4\n';
  const t = I.fromCsv(csv, 'Viaggi').tasks;
  const key = (title) => t.find((x) => x.title === title)?.key || null;
  const parentOf = (title) => t.find((x) => x.title === title).parent;
  assert.deepStrictEqual(['Viaggio', 'Documenti', 'Passaporto', 'Visto', 'Foto', 'Troppo', 'Altro', 'Salto'].map(parentOf),
    [null, key('Viaggio'), key('Documenti'), key('Passaporto'), key('Visto'), key('Visto'), null, key('Altro')]);
});

test('import API: ordine topologico (radici, poi un livello alla volta) e catene oltre L4 appiattite', () => {
  const api = [6, 5, 4, 3, 2, 1].map((n) => ({ id: n, content: 'n' + n, parent_id: n > 1 ? n - 1 : null, project_id: null }));
  const out = I.fromApi({ tasks: api }).tasks;
  assert.deepStrictEqual(out.slice(0, 4).map((t) => t.title), ['n1', 'n2', 'n3', 'n4']);
  assert.ok(out.every((t, i) => !t.parent || out.slice(0, i).some((p) => p.key === t.parent)));
  assert.strictEqual(out.find((t) => t.title === 'n6').parent, '4');
});

test('Scrivi in blocco: un rientro per livello fino a L4, salti e oltre agganciati alla riga sopra', () => {
  const p = B.plan('Viaggio\n  Documenti\n    Passaporto\n\t\t\tVisto\n        Foto\n          Troppo\nAltro\n      Salto\n', { tasks: [], projects: [], parse });
  const it = (title) => p.items.find((i) => i.fields.title === title);
  const parentOf = (title) => it(title).parent?.fields.title || null;
  assert.deepStrictEqual(['Viaggio', 'Documenti', 'Passaporto', 'Visto', 'Foto', 'Troppo', 'Altro', 'Salto'].map(parentOf),
    [null, 'Viaggio', 'Documenti', 'Passaporto', 'Visto', 'Visto', null, 'Altro']);
});

test('Scrivi in blocco: format scrive tutti i livelli rientrati e si rilegge uguale', () => {
  const l = albero(['R', null, { title: 'R' }], ['L1', 'R', { title: 'Uno' }], ['L2', 'L1', { title: 'Due' }], ['L3', 'L2', { title: 'Tre' }], ['L4', 'L3', { title: 'Quattro' }])
    .map((t) => ({ ...t, id: t.id + '-0000-0000', parent_id: t.parent_id && t.parent_id + '-0000-0000', project_id: null, due_date: null, due_time: null, priority: 0, remind: 'none', remind_offset: 0 }));
  const text = B.format(l);
  assert.deepStrictEqual(text.split('\n').filter(Boolean).map((r) => /^ */.exec(r)[0].length), [0, 2, 4, 6, 8]);
  assert.strictEqual(B.plan(text, { tasks: l, projects: [], parse }).counts.same, 5);
});

test('Scrivi in blocco: un sottotask sotto una riga con un errore è un errore, non va sotto un altro padre', () => {
  const p = B.plan('Viaggio\n  Documenti\n  | boh boh\n    Passaporto\n      Visto\n  Biglietti\n', { tasks: [], projects: [], parse });
  const it = (title) => p.items.find((i) => i.fields.title === title);
  assert.strictEqual(p.items[2].type, 'error');
  assert.deepStrictEqual([it('Passaporto').type, it('Visto').type], ['error', 'error']);
  assert.strictEqual(it('Passaporto').parent, undefined);
  assert.strictEqual(it('Biglietti').parent, it('Viaggio'));
  assert.strictEqual(p.counts.new, 3);
});
