// Sezioni lato client (B3 #71, ticket 128; spec #125): ciclo di vita nello store
// dell'app senza server, regole d'ingresso, /sezione in parse.js e bulk.js, import.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const I = require('../public/js/importer.js');
const BK = require('../public/js/bulk.js');
const { parse } = require('../public/js/parse.js');

const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
let S;
function avvia() {
  const mem = new Map();
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: async () => { throw new Error('rete'); }, AbortController, crypto });
  S = window.RaptorStore;
  S.start();
}
beforeEach(avvia);
const progetto = (name = 'Libri') => S.saveProject({ name }).id;

test('archivia: chiude task e sottotask senza far avanzare i ricorrenti; ripristina lascia i task fatti; Annulla rimette tutto', () => {
  const p = progetto();
  const s = S.saveSection({ project_id: p, name: 'Sprint 1' });
  const t1 = S.saveTask({ title: 'T1', project_id: p, section_id: s.id, repeat: 'daily', due_date: '2026-12-15' });
  const t1a = S.saveTask({ title: 'T1a', project_id: p, parent_id: t1.id });
  const t2 = S.saveTask({ title: 'T2', project_id: p, section_id: s.id, status: 'done' });
  const undo = S.archiveSection(s.id);
  assert.equal(S.section(s.id).archived, 1);
  assert.deepEqual([t1.id, t1a.id, t2.id].map((id) => S.task(id).status), ['done', 'done', 'done']);
  assert.equal(S.task(t1.id).due_date, '2026-12-15');
  assert.deepEqual(S.sections(p), []);                       // fuori dalle sezioni attive
  assert.deepEqual(S.archivedSections(p).map((x) => x.id), [s.id]);
  undo();
  assert.equal(S.section(s.id).archived, 0);
  assert.deepEqual([t1.id, t1a.id, t2.id].map((id) => S.task(id).status), ['todo', 'todo', 'done']);
  S.archiveSection(s.id);
  assert.ok(S.unarchiveSection(s.id));
  assert.deepEqual([t1.id, t1a.id, t2.id].map((id) => S.task(id).status), ['done', 'done', 'done']);
});

test('ripristino bloccato con 20 sezioni attive; non si crea la 21ª; anche l\'ultima si archivia', () => {
  const p = progetto();
  const a = S.saveSection({ project_id: p, name: 'A' });
  S.archiveSection(a.id);
  assert.deepEqual(S.sections(p), []);
  for (let i = 0; i < 20; i++) assert.ok(S.saveSection({ project_id: p, name: 'S' + i }));
  assert.equal(S.saveSection({ project_id: p, name: 'Di troppo' }), null);
  assert.equal(S.unarchiveSection(a.id), null);
  assert.equal(S.section(a.id).archived, 1);
});

test('elimina sezione: a cascata su task e sottotask (anche fatti), pulisce deps, Annulla ripristina tutto', () => {
  const p = progetto('Casa');
  const s = S.saveSection({ project_id: p, name: 'Vecchi' });
  const t1 = S.saveTask({ title: 'T1', project_id: p, section_id: s.id });
  const t1a = S.saveTask({ title: 'T1a', project_id: p, parent_id: t1.id });
  const t2 = S.saveTask({ title: 'T2', project_id: p, section_id: s.id, status: 'done' });
  const fuori = S.saveTask({ title: 'Fuori', project_id: p, deps: [t1.id] });
  assert.equal(S.sectionTasks(s.id).length, 3);
  const undo = S.deleteSection(s.id);
  assert.equal(S.section(s.id), null);
  assert.deepEqual([t1.id, t1a.id, t2.id].map((id) => S.task(id).deleted), [1, 1, 1]);
  assert.deepEqual(S.task(fuori.id).deps, []);
  assert.ok(S.project(p));                                    // il progetto resta, a 0 sezioni
  undo();
  assert.ok(S.section(s.id));
  assert.deepEqual([t1.id, t1a.id, t2.id].map((id) => [S.task(id).deleted, S.task(id).status]), [[0, 'todo'], [0, 'todo'], [0, 'done']]);
  assert.deepEqual(S.task(fuori.id).deps, [t1.id]);
});

test('elimina progetto: a cascata su sottoprogetti, sezioni, task; gli Eventi restano personali; Annulla', () => {
  const p = progetto('Casa'), figlio = S.saveProject({ name: 'Orto', parent_id: p }).id;
  const s = S.saveSection({ project_id: p, name: 'Sez' });
  const t = S.saveTask({ title: 'Uno', project_id: p, section_id: s.id });
  const tf = S.saveTask({ title: 'Nell\'orto', project_id: figlio });
  const altro = S.saveTask({ title: 'Altro', project_id: progetto('Lavoro'), deps: [t.id] });
  const ev = S.saveEvent({ title: 'Cena', project_id: p });
  const undo = S.deleteProject(p);
  assert.equal(S.project(p), null);
  assert.equal(S.project(figlio), null);
  assert.equal(S.section(s.id), null);
  assert.deepEqual([t.id, tf.id].map((id) => S.task(id).deleted), [1, 1]);
  assert.equal(S.task(altro.id).deleted, 0);
  assert.deepEqual(S.task(altro.id).deps, []);
  assert.equal(S.event(ev.id).project_id, null);
  assert.equal(S.event(ev.id).deleted ?? 0, 0);
  assert.equal(S.tasks().filter((x) => x.project_id === S.inbox().id).length, 0);
  undo();
  assert.ok(S.project(p) && S.project(figlio) && S.section(s.id));
  assert.deepEqual([t.id, tf.id].map((id) => S.task(id).deleted), [0, 0]);
  assert.deepEqual(S.task(altro.id).deps, [t.id]);
});

test('sposta sezione in un altro progetto: task e sottotask la seguono, assegnati filtrati, limite 20 e permessi', () => {
  const p1 = progetto('P1'), p2 = progetto('P2');
  const s = S.saveSection({ project_id: p1, name: 'S1', config: { rules: { assign: { to: [1, 2], add: false } } } });
  const r = S.saveTask({ title: 'R', project_id: p1, section_id: s.id, assignees: [1, 2] });
  const a = S.saveTask({ title: 'A', project_id: p1, parent_id: r.id });
  S.saveProject({ id: p2, people: [{ id: 1, name: 'Io' }] });
  const undo = S.moveSectionToProject(s.id, p2);
  assert.equal(S.section(s.id).project_id, p2);
  assert.deepEqual([S.task(r.id).project_id, S.task(r.id).section_id, S.task(a.id).project_id, S.task(a.id).parent_id], [p2, s.id, p2, r.id]);
  assert.deepEqual(S.task(r.id).assignees, [1]);
  assert.deepEqual(S.section(s.id).config.rules.assign.to, [1]);
  undo();
  assert.deepEqual([S.section(s.id).project_id, S.task(r.id).project_id, S.task(r.id).assignees], [p1, p1, [1, 2]]);
  // limite nel progetto di arrivo
  for (let i = 0; i < 20; i++) S.saveSection({ project_id: p2, name: 'X' + i });
  assert.equal(S.moveSectionToProject(s.id, p2), null);
  assert.equal(S.section(s.id).project_id, p1);
  // sola lettura su uno dei due
  const ro = progetto('Sola');
  S.saveProject({ id: ro, role: 'read' });
  assert.equal(S.moveSectionToProject(s.id, ro), null);
});

test('regole d\'ingresso: spostare R in S2 (esempio B3) e creare un task con attributi espliciti', () => {
  const p = progetto('Officina');
  const s1 = S.saveSection({ project_id: p, name: 'S1' });
  const s2 = S.saveSection({ project_id: p, name: 'Verifica', config: { rules: { priority: 1, status: 'doing', subsDone: true } } });
  const r = S.saveTask({ title: 'R', project_id: p, section_id: s1.id });
  const a = S.saveTask({ title: 'A', project_id: p, parent_id: r.id });
  const { task, entry } = S.enterTask({ id: r.id, section_id: s2.id });
  assert.deepEqual([task.section_id, task.priority, task.status], [s2.id, 1, 'doing']);
  assert.equal(S.task(a.id).status, 'done');
  assert.equal(S.task(a.id).section_id, null);
  assert.deepEqual(entry.close.map((k) => k.id), [a.id]);
  // creazione: lo stato dalla regola, la priorità scritta prevale
  const n = S.saveTask({ title: 'Chiama fornitore', project_id: p, section_id: s2.id, priority: 2 });
  assert.deepEqual([n.status, n.priority, n.section_id], ['doing', 2, s2.id]);
  // «Senza sezione» non applica regole
  assert.equal(S.saveTask({ id: n.id, section_id: null, priority: 3 }).priority, 3);
  // sezione archiviata: non accoglie
  S.archiveSection(s1.id);
  assert.equal(S.saveTask({ title: 'Z', project_id: p, section_id: s1.id }).section_id, null);
});

test('regole d\'ingresso: sottotask creati dalle regole, stato «fatto» avanza il ricorrente; altro progetto → senza sezione', () => {
  const p = progetto('P'), q = progetto('Q');
  const fatto = S.saveSection({ project_id: p, name: 'Fatti', config: { rules: { status: 'done' } } });
  const sub = S.saveSection({ project_id: p, name: 'Da dividere', config: { rules: { subs: ['Uno', 'Due'] } } });
  const rec = S.saveTask({ title: 'Ricorrente', project_id: p, repeat: 'daily', due_date: '2026-12-15' });
  S.saveTask({ id: rec.id, section_id: fatto.id });
  assert.equal(S.task(rec.id).status, 'todo');                      // avanza alla prossima occorrenza
  assert.ok(S.task(rec.id).due_date > '2026-12-15');
  const t = S.saveTask({ title: 'T', project_id: p, section_id: sub.id });
  assert.deepEqual(S.children(t.id).map((k) => k.title).sort(), ['Due', 'Uno']);
  assert.equal(S.saveTask({ id: t.id, project_id: q }).section_id, null);
  assert.ok(S.children(t.id).every((k) => k.project_id === q));
});

// ── parse.js ──
const projects = [{ id: 'L', name: 'Lavoro' }, { id: 'C', name: 'Casa' }];
const sections = [{ id: 'F', project_id: 'L', name: 'Fatture', position: 1 }, { id: 'V', project_id: 'L', name: 'Verifica', position: 2 },
  { id: 'A', project_id: 'L', name: 'Archiviata', position: 3, archived: 1 }, { id: 'X', project_id: 'C', name: 'Spesa', position: 1 }];
const P = (t, o = {}) => parse(t, { projects, sections, now: new Date(2026, 11, 18, 10), ...o });

test('/sezione: con #progetto, di contesto, sezioni attive soltanto', () => {
  const a = P('Invia ricevuta #Lavoro /Fatture domani');
  assert.deepEqual([a.title, a.project_id, a.section_id, a.due_date], ['Invia ricevuta', 'L', 'F', '2026-12-19']);
  const b = P('Invia ricevuta /Fatture', { project_id: 'L' });
  assert.deepEqual([b.title, b.section_id], ['Invia ricevuta', 'F']);
  assert.equal(P('Invia ricevuta /Fatture').section_id, null);                    // nessun progetto
  assert.equal(P('Compra /Spesa #Lavoro').section_id, null);                      // è di un altro progetto
  assert.equal(P('Compra /Spesa #Casa').section_id, 'X');
  assert.equal(P('Compra /Archiviata #Lavoro').section_id, null);                 // archiviata: non conta
  assert.equal(P('Verifica /ver #Lavoro').section_id, 'V');                       // prefisso di almeno 3 lettere
  assert.equal(P('Chiama fornitore p2 #Lavoro /Verifica').priority, 2);
});

test('/sezione inesistente o fuori contesto resta nel titolo; date, URL, 1/2, 24/7 non si intercettano', () => {
  const a = P('Test #Lavoro /SezInesistente');
  assert.deepEqual([a.title, a.project_id, a.section_id], ['Test /SezInesistente', 'L', null]);
  const b = P('Controlla /etc/hosts #Lavoro');
  assert.deepEqual([b.title, b.section_id], ['Controlla /etc/hosts', null]);
  const c = P('Vai 1/2 24/7 qualità/prezzo https://x.it/Fatture #Lavoro');
  assert.equal(c.section_id, null);
  assert.ok(c.title.includes('24/7') && c.title.includes('qualità/prezzo') && c.title.includes('https://x.it/Fatture'));
  assert.equal(P('Scadenza 15/12/2026 #Lavoro').due_date, '2026-12-15');
  assert.equal(P('Nota "/Fatture" #Lavoro').section_id, null);                    // tra virgolette
  assert.equal(P('Invia /Fatture #Lavoro', { sections: [] }).section_id, null);   // sottotask: nessuna sezione passata
});

test('/sezione da creare (menu /): solo se scelta, anche col progetto nuovo', () => {
  assert.equal(P('Test #Lavoro /Bozze').section_missing, null);
  const a = P('Test #Lavoro /Bozze', { createSections: ['Bozze'] });
  assert.deepEqual([a.title, a.section_id, a.section_missing], ['Test', null, 'Bozze']);
  const b = P('Test #Nuovo /Bozze', { createSections: ['Bozze'], newProjects: true });
  assert.deepEqual([b.title, b.section_missing], ['Test', 'Bozze']);
});

// ── bulk.js ──
const plan = (text, o = {}) => BK.plan(text, { projects, sections, parse: (x, op) => parse(x, op), now: new Date(2026, 11, 18, 10), ...o });

test('bulk: /sezione sulle righe nuove e su quelle con id senza «|»; con «|» la sezione non si azzera', () => {
  const t = { id: 'abcd1234', title: 'Vecchio', status: 'todo', project_id: 'L', section_id: 'V', due_date: null };
  const nuova = plan('Fattura marzo #Lavoro /Fatture').items[0];
  assert.deepEqual([nuova.type, nuova.fields.title, nuova.fields.section_id], ['new', 'Fattura marzo', 'F']);
  const conPipe = plan('[ ] Fattura | domani #Lavoro /Fatture').items[0];
  assert.equal(conPipe.fields.section_id, 'F');
  const senza = plan('[ ] Vecchio domani /Fatture {abcd1234}', { tasks: [t] }).items[0];
  assert.deepEqual(senza.changes.map((c) => [c.f, c.to]).filter(([f]) => f === 'section_id'), [['section_id', 'F']]);
  const modifica = plan('[ ] Vecchio | domani #Lavoro {abcd1234}', { tasks: [t] }).items[0];
  assert.ok(!('section_id' in modifica.fields));
  assert.ok(!modifica.changes.some((c) => c.f === 'section_id'));
  const sotto = plan('Padre #Lavoro\n  Figlio /Fatture').items[1];
  assert.equal(sotto.fields.section_id, undefined);
  assert.ok(sotto.fields.title.includes('/Fatture'));
});

// ── importer.js ──
test('CSV: TYPE=section nell\'ordine del file; radici successive entrano, prima e sottotask no; board → Kanban', () => {
  const csv = 'TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,IS_COLLAPSED\nmeta,view_style=board,,,,\ntask,Prima,,1,1,\nsection,Fase 1,,,,TRUE\ntask,Passo A,,1,1,\ntask,Sub A1,,1,2,\nsection,Fase 2,,,,\ntask,Passo B,,1,1,\n';
  const r = I.fromCsv(csv, 'Lavoro', { now: new Date(2026, 11, 6) });
  assert.deepEqual(r.sections.map((s) => [s.name, s.project]), [['Fase 1', 'csv:Lavoro'], ['Fase 2', 'csv:Lavoro']]);
  assert.deepEqual(r.sections.map((s) => s.collapsed), [true, false]);  // compressa per chi importa (B4)
  const sec = (title) => r.tasks.find((t) => t.title === title).section;
  assert.deepEqual([sec('Prima'), sec('Passo A'), sec('Sub A1'), sec('Passo B')], [null, r.sections[0].key, null, r.sections[1].key]);
  assert.equal(r.projects[0].view, 'kanban');
  assert.equal(I.fromCsv('TYPE,CONTENT\nmeta,view_style=list\ntask,X\n', 'Lavoro').projects[0].view, undefined);
  const lungo = I.fromCsv('TYPE,CONTENT\nsection,' + 'n'.repeat(200) + '\n', 'P');
  assert.equal(lungo.sections[0].name.length, 120);
});

test('API: sezioni nell\'ordine di Todoist, archiviate segnate, task collegati solo se radici dello stesso progetto', () => {
  const a = I.fromApi({
    projects: [{ id: 'p1', name: 'Casa' }, { id: 'p2', name: 'Altro' }],
    sections: [{ id: 's2', project_id: 'p1', name: 'Seconda', section_order: 2, is_collapsed: true }, { id: 's1', project_id: 'p1', name: 'Prima', section_order: 1 },
      { id: 's3', project_id: 'p1', name: 'Vecchia', section_order: 3, is_archived: true }, { id: 's4', project_id: 'p1', name: 'Via', is_deleted: true }],
    tasks: [{ id: 't1', content: 'Uno', project_id: 'p1', section_id: 's1' }, { id: 't2', content: 'Figlio', project_id: 'p1', parent_id: 't1', section_id: 's1' },
      { id: 't3', content: 'Altro progetto', project_id: 'p2', section_id: 's1' }, { id: 't4', content: 'Due', project_id: 'p1', section_id: 's2' }],
  });
  assert.deepEqual(a.sections.map((s) => [s.key, s.archived]), [['s1', false], ['s2', false], ['s3', true]]);
  const sec = (title) => a.tasks.find((t) => t.title === title).section;
  assert.deepEqual([sec('Uno'), sec('Figlio'), sec('Altro progetto'), sec('Due')], ['s1', null, null, 's2']);
  assert.deepEqual(a.sections.map((s) => s.collapsed), [false, true, false]);   // is_collapsed: per chi importa (B4)
});

test('API: le sezioni di progetti archiviati o eliminati si scartano; quelle dell\'Inbox restano; nomi uguali restano due', () => {
  const a = I.fromApi({
    projects: [{ id: 'in', name: 'Inbox', inbox_project: true }, { id: 'p1', name: 'Casa' }, { id: 'pa', name: 'Vecchio', is_archived: true }, { id: 'pd', name: 'Via', is_deleted: true }],
    sections: [{ id: 's1', project_id: 'p1', name: 'Uguale', section_order: 1 }, { id: 's2', project_id: 'p1', name: 'Uguale', section_order: 2 },
      { id: 'sa', project_id: 'pa', name: 'Di un archiviato' }, { id: 'sd', project_id: 'pd', name: 'Di un eliminato' }, { id: 'si', project_id: 'in', name: 'Nell\'Inbox', section_order: 3 }],
    tasks: [{ id: 't1', content: 'Nel vecchio', project_id: 'pa', section_id: 'sa' }],
  });
  assert.deepEqual(a.sections.map((s) => [s.key, s.project]), [['s1', 'p1'], ['s2', 'p1'], ['si', null]]);
  assert.equal(a.tasks[0].section, null);
});

test('CSV: una riga section senza nome non lascia attiva la sezione di prima', () => {
  const csv = 'TYPE,CONTENT,INDENT\nsection,Fase 1,\ntask,A,1\nsection,,\ntask,B,1\n';
  const r = I.fromCsv(csv, 'Lavoro');
  assert.deepEqual(r.sections.map((s) => s.name), ['Fase 1']);
  assert.deepEqual(r.tasks.map((t) => t.section), [r.sections[0].key, null]);
});

// ── Vista Elenco a sezioni (B4) ──
test('listGroups: in cima i senza sezione (o con sezione che qui non c\'è), poi le sezioni in ordine anche vuote; i fatti nella sezione della radice', () => {
  const p = progetto();
  const a = S.saveSection({ project_id: p, name: 'Da leggere' });
  const b = S.saveSection({ project_id: p, name: 'Letti' });
  const vuota = S.saveSection({ project_id: p, name: 'Vuota' });
  const t0 = S.saveTask({ title: 'Senza', project_id: p });
  const t1 = S.saveTask({ title: 'Uno', project_id: p, section_id: a.id });
  const t1a = S.saveTask({ title: 'Figlio', project_id: p, parent_id: t1.id });
  const t2 = S.saveTask({ title: 'Due', project_id: p, section_id: b.id });
  S.toggleDone(t1a.id);
  S.toggleDone(t2.id);
  const roots = S.tasks().filter((t) => !t.parent_id && t.project_id === p);
  const open = roots.filter((t) => t.status !== 'done');
  const done = S.tasks().filter((t) => t.project_id === p && t.status === 'done');
  const g = M.listGroups(S.sections(p), open, done, (t) => (S.ancestors(t.id).pop() || t).section_id);
  assert.deepEqual(g.map((x) => x.section && x.section.name), [null, 'Da leggere', 'Letti', 'Vuota']);
  assert.deepEqual(g.map((x) => x.open.map((t) => t.title)), [['Senza'], ['Uno'], [], []]);
  assert.deepEqual(g.map((x) => x.done.map((t) => t.title)), [[], ['Figlio'], ['Due'], []]);
  // Una sezione archiviata o fuori progetto non è fra quelle mostrate: i suoi fatti non compaiono;
  // i fatti senza sezione restano in cima.
  S.archiveSection(vuota.id);
  const g2 = M.listGroups(S.sections(p), [t0], [{ ...t2, section_id: 'altrove' }, { ...t2, id: 'x', title: 'Libero', section_id: null }]);
  assert.equal(g2.length, 3);
  assert.deepEqual(g2.map((x) => x.done.map((t) => t.title)), [['Libero'], [], []]);
});

test('trascinare un task su un\'altra sezione: entra in fondo (sectionEnd), con le regole; su «Senza sezione» nessuna regola', () => {
  const p = progetto();
  const a = S.saveSection({ project_id: p, name: 'A' });
  const b = S.saveSection({ project_id: p, name: 'B', config: { rules: { priority: 1 } } });
  const x = S.saveTask({ title: 'X', project_id: p, section_id: a.id, position: 5 });
  S.saveTask({ title: 'Y', project_id: p, section_id: b.id, position: 40 });
  S.saveTask({ title: 'Altrove', project_id: progetto('Altro'), position: 900 });
  assert.equal(M.sectionEnd(S.tasks(), p, b.id), 41);
  assert.equal(M.sectionEnd(S.tasks(), p, null), 1);
  const { task, entry } = S.enterTask({ id: x.id, section_id: b.id, position: M.sectionEnd(S.tasks(), p, b.id) });
  assert.equal(task.section_id, b.id);
  assert.equal(task.position, 41);
  assert.equal(task.priority, 1);
  assert.ok(entry);
  const back = S.enterTask({ id: x.id, section_id: null, position: M.sectionEnd(S.tasks(), p, null) });
  assert.equal(back.task.section_id, null);
  assert.equal(back.entry, null);
  assert.equal(back.task.priority, 1);                                   // uscire non toglie niente
});

test('riordino delle sezioni (trascinamento): moveSection al posto voluto e Annulla col posto di prima; vale per Elenco e Kanban', () => {
  const p = progetto();
  const [a, b, c] = ['Da leggere', 'In lettura', 'Letti'].map((name) => S.saveSection({ project_id: p, name }));
  const was = S.sections(p).findIndex((x) => x.id === c.id);
  S.moveSection(c.id, 0);
  assert.deepEqual(S.sections(p).map((x) => x.name), ['Letti', 'Da leggere', 'In lettura']);
  S.moveSection(c.id, was);
  assert.deepEqual(S.sections(p).map((x) => x.id), [a.id, b.id, c.id]);
});
