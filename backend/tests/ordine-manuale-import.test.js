// Ordine manuale (F1, #83; spec #131, ticket #133): import da Todoist con
// l'ordine del file e il progetto in Manuale (S.importTodoist, anche in un
// progetto che c'era già e in In arrivo); i trascinamenti dell'interfaccia
// come li chiede app.js allo store (sezione che cambia, sottotask, In ritardo
// portato a oggi). Store dell'app senza server, come sul telefono.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const I = require('../public/js/importer.js');

const titles = (list) => list.map((t) => t.title);
const oggi = M.today();

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
function avvia() {
  const mem = new Map();
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: async () => { throw new Error('rete'); }, AbortController, crypto });
  const S = window.RaptorStore;
  S.start();
  return S;
}

// L'import lo salva S.importTodoist (lo stesso che usa app.js): torna gli id dei progetti per nome.
function salva(S, data) {
  S.importTodoist(data);
  return data.projects.map((p) => S.projects().find((x) => x.name === p.name).id);
}

test('import CSV: order è il posto nel file', () => {
  const csv = 'TYPE,CONTENT,PRIORITY,INDENT,DATE\ntask,Zeta,1,1,\ntask,Alfa urgente,4,1,\ntask,Figlio B,1,2,\ntask,Figlio A,4,2,\nsection,Dopo,,,\ntask,Beta,1,1,\n';
  const r = I.fromCsv(csv, 'Lavoro', { now: new Date(2026, 11, 6) });
  assert.deepEqual(r.tasks.map((t) => [t.title, t.order]), [['Zeta', 0], ['Alfa urgente', 1], ['Figlio B', 2], ['Figlio A', 3], ['Beta', 4]]);
});

test('import API: l\'ordine di Todoist (child_order, o order della v2) fra fratelli, anche se le righe arrivano mescolate', () => {
  const a = I.fromApi({
    projects: [{ id: 'p1', name: 'Casa' }],
    tasks: [
      { id: 't3', content: 'Terzo', project_id: 'p1', child_order: 3, priority: 4 },
      { id: 't1', content: 'Primo', project_id: 'p1', child_order: 1 },
      { id: 'k2', content: 'Figlio 2', project_id: 'p1', parent_id: 't1', child_order: 2 },
      { id: 'k1', content: 'Figlio 1', project_id: 'p1', parent_id: 't1', child_order: 1 },
      { id: 't2', content: 'Secondo', project_id: 'p1', order: 2 },
    ],
  });
  const ord = (title) => a.tasks.find((t) => t.title === title).order;
  assert.ok(ord('Primo') < ord('Secondo') && ord('Secondo') < ord('Terzo'));
  assert.ok(ord('Figlio 1') < ord('Figlio 2'));
  // Il padre resta prima dei figli (ordine di livello).
  assert.ok(a.tasks.findIndex((t) => t.title === 'Primo') < a.tasks.findIndex((t) => t.title === 'Figlio 1'));
  // Senza nessun ordine: quello delle righe.
  const b = I.fromApi({ projects: [{ id: 'p1', name: 'Casa' }], tasks: [{ id: 'x', content: 'X', project_id: 'p1' }, { id: 'y', content: 'Y', project_id: 'p1' }] });
  assert.deepEqual(b.tasks.map((t) => t.order), [0, 1]);
});

test('import: il progetto si apre in Manuale con l\'ordine del file, anche contro priorità e data; sottotask nell\'ordine del file', () => {
  const S = avvia();
  const csv = `TYPE,CONTENT,PRIORITY,INDENT,DATE\ntask,Zeta,1,1,\ntask,Alfa urgente,4,1,${oggi}\ntask,Figlio B,1,2,\ntask,Figlio A,4,2,\nsection,Dopo,,,\ntask,Beta,1,1,\ntask,Gamma,4,1,\n`;
  const [p] = salva(S, I.fromCsv(csv, 'Lavoro'));
  const key = 'project:' + p;
  assert.equal(S.sortMode(key), 'manual');
  const radici = (sec) => S.tasks().filter((t) => t.project_id === p && !t.parent_id && (t.section_id || null) === sec);
  assert.deepEqual(titles(S.sorted(key, radici(null))), ['Zeta', 'Alfa urgente']);
  const dopo = S.sections(p)[0].id;
  assert.deepEqual(titles(S.sorted(key, radici(dopo))), ['Beta', 'Gamma']);
  const alfa = S.tasks().find((t) => t.title === 'Alfa urgente');
  assert.deepEqual(titles(S.sorted('task:' + alfa.id, S.children(alfa.id))), ['Figlio B', 'Figlio A']);
  // In Automatico tornano data e priorità.
  S.setSort(key, 'auto');
  assert.deepEqual(titles(S.sorted(key, radici(null))), ['Alfa urgente', 'Zeta']);
});

test('Elenco e Kanban: trascinato in un\'altra sezione fra due task, entra lì con le regole della sezione', () => {
  const S = avvia();
  const p = S.saveProject({ name: 'Sito' }).id, key = 'project:' + p;
  const fatto = S.saveSection({ project_id: p, name: 'In revisione', config: { rules: { priority: 1 } } });
  const x = S.saveTask({ title: 'X', project_id: p });
  const a = S.saveTask({ title: 'A', project_id: p, section_id: fatto.id });
  const b = S.saveTask({ title: 'B', project_id: p, section_id: fatto.id });
  const fila = () => S.sorted(key, S.tasks().filter((t) => t.section_id === fatto.id && t.status !== 'done'));
  const ids = fila().map((t) => t.id);
  assert.deepEqual(titles(fila()), ['A', 'B']);
  assert.ok(S.reorder(key, ids, x.id, 1, { section_id: fatto.id }));
  assert.deepEqual(titles(fila()), ['A', 'X', 'B']);
  assert.equal(S.task(x.id).priority, 1);           // regola d'ingresso della sezione
  assert.equal(S.sortMode(key), 'manual');
  assert.ok(a && b);
});

test('sottotask: riordinati nella vista «task:<padre>», o portati sotto un altro padre in un punto preciso', () => {
  const S = avvia();
  const p = S.saveProject({ name: 'Viaggio' }).id;
  const pa = S.saveTask({ title: 'Padre', project_id: p });
  const altro = S.saveTask({ title: 'Altro', project_id: p });
  const [k1, k2, k3] = ['K1', 'K2', 'K3'].map((title) => S.saveTask({ title, project_id: p, parent_id: pa.id }));
  const figli = (id) => S.sorted('task:' + id, S.children(id).filter((k) => k.status !== 'done'));
  assert.deepEqual(titles(figli(pa.id)), ['K1', 'K2', 'K3']);
  S.reorder('task:' + pa.id, figli(pa.id).map((k) => k.id), k3.id, 0);
  assert.deepEqual(titles(figli(pa.id)), ['K3', 'K1', 'K2']);
  assert.equal(S.sortMode('task:' + pa.id), 'manual');
  assert.equal(S.sortMode('project:' + p), 'auto');   // la vista del progetto resta com'era
  const sotto = S.saveTask({ title: 'S1', project_id: p, parent_id: altro.id });
  S.reorder('task:' + altro.id, figli(altro.id).map((k) => k.id), k1.id, 0, { parent_id: altro.id });
  assert.deepEqual(titles(figli(altro.id)), ['K1', 'S1']);
  assert.deepEqual(titles(figli(pa.id)), ['K3', 'K2']);
  assert.ok(k2 && sotto);
});

test('In ritardo portato su Oggi: prima la data, poi il posto (come dayDrop in app.js)', () => {
  const S = avvia();
  const a = S.saveTask({ title: 'A', due_date: oggi });
  const b = S.saveTask({ title: 'B', due_date: oggi });
  const vecchio = S.saveTask({ title: 'Vecchio', due_date: M.addDays(oggi, -3) });
  const ids = S.sorted('today', [S.task(a.id), S.task(b.id)]).map((t) => t.id);
  // Così com'è non si riordina in Oggi...
  assert.equal(M.reorderable(S.task(vecchio.id), 'today'), false);
  assert.equal(S.reorder('today', ids, vecchio.id, 1, { due_date: oggi }), null);
  // ...ma portato a oggi (senza ora passata) prende il suo posto.
  S.saveTask({ id: vecchio.id, due_date: oggi });
  assert.ok(S.reorder('today', ids, vecchio.id, 1));
  assert.deepEqual(titles(S.sorted('today', S.tasks().filter((t) => t.due_date === oggi))), ['A', 'Vecchio', 'B']);
});

test('import in un progetto che c\'era già (stesso nome): passa a Manuale, i suoi task restano come li si vedeva, i nuovi dopo nell\'ordine del file', () => {
  const S = avvia();
  const p = S.saveProject({ name: 'Lavoro' }).id, key = 'project:' + p;
  // Creati in quest'ordine, mostrati in Automatico per data e priorità: Urgente, Domani, Vecchio.
  for (const f of [{ title: 'Vecchio' }, { title: 'Domani', due_date: M.addDays(oggi, 1) }, { title: 'Urgente', due_date: oggi, priority: 1 }]) S.saveTask({ ...f, project_id: p });
  const radici = () => S.tasks().filter((t) => t.project_id === p && !t.parent_id && t.status !== 'done');
  const prima = titles(S.sorted(key, radici()));
  assert.deepEqual(prima, ['Urgente', 'Domani', 'Vecchio']);
  const r = S.importTodoist(I.fromCsv(`TYPE,CONTENT,PRIORITY,INDENT,DATE\ntask,Zeta,1,1,\ntask,Alfa,4,1,${oggi}\ntask,Vecchio,1,1,\n`, 'lavoro'));
  assert.deepEqual([r.n, r.skipped], [2, 1]);                 // «Vecchio» c'era già: niente doppione
  assert.equal(S.projects().filter((x) => x.name.toLowerCase() === 'lavoro').length, 1);
  assert.equal(S.sortMode(key), 'manual');
  assert.deepEqual(titles(S.sorted(key, radici())), [...prima, 'Zeta', 'Alfa']);
});

test('import senza progetto: In arrivo passa a Manuale, i task che c\'erano restano come li si vedeva, i nuovi dopo', () => {
  const S = avvia();
  const box = S.inbox().id, key = 'project:' + box;
  S.saveTask({ title: 'Senza data' });
  S.saveTask({ title: 'Oggi p1', due_date: oggi, priority: 1 });
  const radici = () => S.tasks().filter((t) => t.project_id === box && !t.parent_id && t.status !== 'done');
  assert.deepEqual(titles(S.sorted(key, radici())), ['Oggi p1', 'Senza data']);
  // Righe dell'In arrivo di Todoist (API): nessun progetto in Raptor.
  S.importTodoist(I.fromApi({ projects: [{ id: 'ib', name: 'Inbox', inbox_project: true }], tasks: [
    { id: 'b', content: 'Secondo', project_id: 'ib', child_order: 2, priority: 4 }, { id: 'a', content: 'Primo', project_id: 'ib', child_order: 1 }] }));
  assert.equal(S.sortMode(key), 'manual');
  assert.deepEqual(titles(S.sorted(key, radici())), ['Oggi p1', 'Senza data', 'Primo', 'Secondo']);
});
