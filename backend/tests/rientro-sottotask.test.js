// Rientro e uscita dei sottotask (A3, #105; spec #116 storia 12; ticket #119):
// le regole di model.js con gli esempi della tabella A3.
const { test } = require('node:test');
const assert = require('node:assert');
const M = require('../public/js/model.js');

// Albero da coppie [id, padre, campi]; position 10, 20, 30… nell'ordine scritto.
const albero = (...righe) => righe.map(([id, parent_id = null, f = {}], i) => ({ id, parent_id, status: 'todo', repeat: 'none', project_id: 'Casa', position: (i + 1) * 10, ...f }));
// Applica una patch e restituisce l'albero in ordine di lista: radici per
// posizione, ognuna seguita dal suo ramo, come «Titolo» o «  Titolo» per livello.
function applica(l, patch) {
  const rows = l.map((t) => (patch && t.id === patch.id ? { ...t, ...patch } : t));
  const out = [];
  const giu = (id, d) => rows.filter((t) => t.parent_id === id).sort((a, b) => a.position - b.position)
    .forEach((t) => { out.push('  '.repeat(d) + t.id); giu(t.id, d + 1); });
  giu(null, 0);
  return out;
}
// L'albero degli esempi A3: Trasloco → S1, S2, S3, poi «Dopo».
const trasloco = () => albero(['Trasloco'], ['S1', 'Trasloco'], ['S2', 'Trasloco'], ['S3', 'Trasloco'], ['Dopo']);

test('A3: trascino S3 a sinistra → Trasloco → S1, S2, poi S3, poi Dopo', () => {
  const l = trasloco();
  // S3 lasciato dov'è: sopra S2, sotto Dopo. La linea va da Dopo (0) a un livello sotto S2 (2).
  assert.deepStrictEqual(M.lineLevels('S3', 'S2', 'Dopo', l), { min: 0, max: 2 });
  const p = M.dropPatch('S3', 'S2', 0, l);
  assert.strictEqual(p.parent_id, null);
  assert.deepStrictEqual(applica(l, p), ['Trasloco', '  S1', '  S2', 'S3', 'Dopo']);
});

test('A3: trascino S1 a sinistra senza spostarlo → resta dov\'era', () => {
  const l = trasloco();
  // Fra Trasloco e S2: più a sinistra di S2 spezzerebbe il ramo.
  assert.deepStrictEqual(M.lineLevels('S1', 'Trasloco', 'S2', l), { min: 1, max: 1 });
  assert.strictEqual(M.dropPatch('S1', 'Trasloco', 1, l), null);
});

test('A3: «Porta su di un livello» su S1 → Trasloco → S2, S3, poi S1, poi Dopo', () => {
  const l = trasloco();
  const p = M.outdentPatch('S1', l);
  assert.strictEqual(p.parent_id, null);
  assert.deepStrictEqual(applica(l, p), ['Trasloco', '  S2', '  S3', 'S1', 'Dopo']);
  // Ctrl+[ su S3 (ultimo figlio): stesso posto del trascinamento a sinistra.
  assert.deepStrictEqual(applica(l, M.outdentPatch('S3', l)), ['Trasloco', '  S1', '  S2', 'S3', 'Dopo']);
  // Una radice non esce.
  assert.strictEqual(M.outdentPatch('Trasloco', l), null);
});

test('uscita da L2: va dopo il ramo dell\'ex padre, sotto il nonno', () => {
  const l = albero(['R'], ['A', 'R'], ['A1', 'A'], ['A2', 'A'], ['B', 'R']);
  const p = M.outdentPatch('A1', l);
  assert.strictEqual(p.parent_id, 'R');
  assert.deepStrictEqual(applica(l, p), ['R', '  A', '    A2', '  A1', '  B']);
});

test('A3: trascino «Nastro» sotto «Trasloco» e verso destra → diventa suo sottotask', () => {
  const l = albero(['Trasloco'], ['Scatole', 'Trasloco'], ['Nastro']);
  // Nastro lasciato sotto Scatole (L1), in fondo: da 0 a 2.
  assert.deepStrictEqual(M.lineLevels('Nastro', 'Scatole', null, l), { min: 0, max: 2 });
  const p = M.dropPatch('Nastro', 'Scatole', 1, l);
  assert.strictEqual(p.parent_id, 'Trasloco');
  assert.deepStrictEqual(applica(l, p), ['Trasloco', '  Scatole', '  Nastro']);
  // Un livello più a destra: sotto Scatole.
  assert.deepStrictEqual(applica(l, M.dropPatch('Nastro', 'Scatole', 2, l)), ['Trasloco', '  Scatole', '    Nastro']);
});

test('A3: task con figli che finirebbero oltre L4 → la linea non va più a destra', () => {
  const l = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['X'], ['X1', 'X'], ['X2', 'X1']);
  assert.strictEqual(M.branchDepth('X', l), 2);
  // Sotto L3 la linea arriverebbe a L4, ma X porta due livelli: si ferma a L2.
  assert.deepStrictEqual(M.lineLevels('X', 'L3', null, l), { min: 0, max: 2 });
  // Senza figli arriverebbe a L4.
  assert.deepStrictEqual(M.lineLevels('X2', 'L3', null, l), { min: 0, max: 4 });
  // Fra un padre e il suo figlio più profondo di quanto X possa stare: nessun posto.
  assert.strictEqual(M.lineLevels('X', 'L2', 'L3', l), null);
  // Il + (nessun task trascinato) arriva fino a L4, mai oltre.
  assert.deepStrictEqual(M.lineLevels(null, 'L3', null, l), { min: 0, max: 4 });
  const l4 = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['L4', 'L3']);
  assert.deepStrictEqual(M.lineLevels(null, 'L4', null, l4), { min: 0, max: 4 });
});

test('il + trascinato: livello della linea → padre e posizione del task nuovo', () => {
  const l = trasloco();
  // Sotto S1 a livello 1: fratello dopo S1, prima di S2.
  assert.deepStrictEqual(M.lineSpot('S1', 1, l), { parent_id: 'Trasloco', after: 'S1' });
  assert.strictEqual(M.positionAfter('Trasloco', 'S1', l), 25);
  // Sotto S1 a livello 2: primo figlio di S1.
  assert.deepStrictEqual(M.lineSpot('S1', 2, l), { parent_id: 'S1', after: null });
  // Sotto S3 a livello 0: radice dopo Trasloco, prima di Dopo.
  assert.deepStrictEqual(M.lineSpot('S3', 0, l), { parent_id: null, after: 'Trasloco' });
  assert.strictEqual(M.positionAfter(null, 'Trasloco', l, { projectId: 'Casa' }), 30);
  // In cima alla lista: radice in testa.
  assert.deepStrictEqual(M.lineSpot(null, 0, l), { parent_id: null, after: null });
  assert.strictEqual(M.positionAfter(null, null, l, { projectId: 'Casa' }), 9);
});

test('Ctrl+] e «Sposta sotto un task…»: ultimo figlio del nuovo padre, entro L4 contando il ramo', () => {
  const l = trasloco();
  // Ctrl+] su S2: rientra sotto S1, il task sopra.
  assert.deepStrictEqual(applica(l, M.nestPatch('S2', 'S1', l)), ['Trasloco', '  S1', '    S2', '  S3', 'Dopo']);
  // «Dopo» sotto Trasloco: in fondo ai figli.
  assert.deepStrictEqual(applica(l, M.nestPatch('Dopo', 'Trasloco', l)), ['Trasloco', '  S1', '  S2', '  S3', '  Dopo']);
  // Sotto sé stesso o un proprio discendente: no.
  assert.strictEqual(M.nestPatch('Trasloco', 'S1', l), null);
  const deep = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['X'], ['X1', 'X']);
  assert.strictEqual(M.nestPatch('X', 'L3', deep), null);   // X1 finirebbe a L5
  assert.strictEqual(M.nestPatch('X', 'L2', deep).parent_id, 'L2');
});

test('«Sposta sotto un task…»: solo padri dello stesso progetto che non fanno superare L4', () => {
  const l = albero(['R'], ['L1', 'R'], ['L2', 'L1'], ['L3', 'L2'], ['X'], ['X1', 'X'], ['F', null, { status: 'done' }],
    ['Altro', null, { project_id: 'Lavoro' }], ['Y', 'X']);
  const offerti = (id) => M.nestTargets(id, l).map((n) => `${n.lvl}:${n.t.id}`);
  // X porta un livello sotto di sé: non sotto L3; non sotto sé stesso o i suoi figli; niente task fatti o di altri progetti.
  assert.deepStrictEqual(offerti('X'), ['0:R', '1:L1', '2:L2']);
  // Y (figlio di X) può andare ovunque fino a L3, ma non di nuovo sotto X.
  assert.deepStrictEqual(offerti('Y'), ['0:R', '1:L1', '2:L2', '3:L3', '1:X1']);
});

test('position: fra due fratelli a metà, in coda +1, in testa −1', () => {
  const l = albero(['A'], ['B'], ['C']);
  assert.strictEqual(M.positionAfter(null, 'A', l, { projectId: 'Casa' }), 15);
  assert.strictEqual(M.positionAfter(null, 'C', l, { projectId: 'Casa' }), 31);
  assert.strictEqual(M.positionAfter(null, null, l, { projectId: 'Casa' }), 9);
  // Le radici di un altro progetto non contano.
  assert.strictEqual(M.positionAfter(null, 'C', l, { projectId: 'Lavoro' }), null);
});
