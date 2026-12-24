// Sezioni, ticket 126 (B2 #70, B3 #71): migrazione 6 di projects.board e
// tasks.col in sections e tasks.section_id (esempi A e B), regole in
// model.js, migrazione locale dello store e modelli di progetto.
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');
const M = require('../public/js/model.js');
const T = require('../public/js/templates.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
const file = path.join(dir, 'raptor.db');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file, SESSION_SECRET: 'x'.repeat(32) }, encoding: 'utf8' });

const DEFAULT = { cols: [
  { id: 'todo', name: 'Da fare', status: 'todo', limit: 0, pull: '', rules: {} },
  { id: 'doing', name: 'In corso', status: 'doing', limit: 0, pull: '', rules: {} },
  { id: 'done', name: 'Fatto', status: 'done', limit: 0, pull: '', rules: {} },
] };
const OFFICINA = { cols: [
  { id: 'todo', name: 'Da fare', status: 'todo', limit: 0, pull: '', rules: {} },
  { id: 'c4', name: 'Verifica', status: 'doing', limit: 3, pull: 'today', rules: { priority: 1 } },
  { id: 'c5', name: 'Spedito', status: 'done', limit: 0, pull: '', rules: { subsDone: true } },
] };

function prepara() {
  boot();
  const raw = new Database(file);
  const uid = raw.prepare("INSERT INTO users (username, password_hash, created_at) VALUES ('sez', 'x', 0)").run().lastInsertRowid;
  const pr = raw.prepare('INSERT INTO projects (id, user_id, name, board, updated_at, rev) VALUES (?, ?, ?, ?, 1, 1)');
  pr.run('casa', uid, 'Casa', null);
  pr.run('std', uid, 'Standard', JSON.stringify(DEFAULT));
  pr.run('off', uid, 'Officina', JSON.stringify(OFFICINA));
  const tk = raw.prepare('INSERT INTO tasks (id, user_id, project_id, parent_id, title, status, col, created_at, updated_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 1)');
  tk.run('T1', uid, 'casa', null, 'Pagare bolletta', 'todo', null);
  tk.run('T2', uid, 'casa', null, 'Chiamare idraulico', 'doing', null);
  tk.run('T3', uid, 'casa', null, 'Cambiare lampadina', 'done', null);
  tk.run('S1', uid, 'std', null, 'Nello standard', 'doing', 'doing');
  tk.run('O1', uid, 'off', null, 'Preventivo', 'todo', null);
  tk.run('O2', uid, 'off', null, 'Collaudo freni', 'doing', 'c4');
  tk.run('O2a', uid, 'off', 'O2', 'Controllo pastiglie', 'todo', null);
  tk.run('O3', uid, 'off', null, 'Tagliando furgone', 'done', 'c5');
  tk.run('O4', uid, 'off', null, 'Ordine ricambi', 'doing', 'c_eliminata');
  raw.exec('DROP TABLE sections');
  raw.pragma('user_version = 5');
  raw.close();
  boot();
}

test('migrazione 6: esempio A (nessun board) e board di serie: 0 sezioni, task senza sezione', () => {
  prepara();
  const db = new Database(file, { readonly: true });
  assert.equal(db.pragma('user_version', { simple: true }), 12);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sections WHERE project_id IN ('casa', 'std')").get().n, 0);
  const t = db.prepare("SELECT id, status, section_id, rev FROM tasks WHERE project_id IN ('casa', 'std')").all();
  assert.equal(t.length, 4);
  assert.ok(t.every((x) => x.section_id === null && x.rev === 1));
  assert.deepEqual(db.prepare("SELECT status FROM tasks WHERE id IN ('T1', 'T2', 'T3') ORDER BY id").all().map((x) => x.status), ['todo', 'doing', 'done']);
  db.close();
});

test('migrazione 6: esempio B (Officina) in 3 sezioni, task, sottotask e colonna eliminata', () => {
  const db = new Database(file, { readonly: true });
  const sec = db.prepare("SELECT * FROM sections WHERE project_id = 'off' ORDER BY position").all();
  assert.deepEqual(sec.map((s) => [s.name, s.position]), [['Da fare', 1], ['Verifica', 2], ['Spedito', 3]]);
  assert.deepEqual(sec.map((s) => JSON.parse(s.config)), [
    { limit: 0, pull: '', rules: { status: 'todo' } },
    { limit: 3, pull: 'today', rules: { priority: 1, status: 'doing' } },
    { limit: 0, pull: '', rules: { subsDone: true, status: 'done' } },
  ]);
  assert.ok(sec.every((s) => s.archived === 0 && s.deleted === 0 && s.rev > 0 && s.user_id));
  const idOf = (name) => sec.find((s) => s.name === name).id;
  const t = Object.fromEntries(db.prepare("SELECT id, status, section_id, parent_id, rev, updated_at FROM tasks WHERE project_id = 'off'").all().map((x) => [x.id, x]));
  assert.equal(t.O1.section_id, idOf('Da fare'));
  assert.equal(t.O2.section_id, idOf('Verifica'));
  assert.equal(t.O2a.section_id, null);
  assert.equal(t.O2a.parent_id, 'O2');
  assert.equal(t.O3.section_id, idOf('Spedito'));
  assert.equal(t.O4.section_id, idOf('Verifica'));   // colonna eliminata: la prima con lo stesso stato
  assert.deepEqual(['O1', 'O2', 'O3', 'O4'].map((id) => t[id].status), ['todo', 'doing', 'done', 'doing']);
  assert.ok(['O1', 'O2', 'O3', 'O4'].every((id) => t[id].rev > 1 && t[id].updated_at > 1));   // tornano ai dispositivi
  assert.deepEqual([t.O2a.rev, t.O2a.updated_at], [1, 1]);
  db.close();
});

test('migrazione 6: idempotente, board e col restano nello schema senza essere riscritti', () => {
  const a = new Database(file, { readonly: true });
  const prima = JSON.stringify([a.prepare('SELECT * FROM sections ORDER BY id').all(), a.prepare('SELECT id, section_id, rev FROM tasks ORDER BY id').all()]);
  a.close();
  const raw = new Database(file);
  raw.pragma('user_version = 5');
  raw.close();
  boot();
  const b = new Database(file, { readonly: true });
  assert.equal(JSON.stringify([b.prepare('SELECT * FROM sections ORDER BY id').all(), b.prepare('SELECT id, section_id, rev FROM tasks ORDER BY id').all()]), prima);
  assert.equal(JSON.parse(b.prepare("SELECT board FROM projects WHERE id = 'off'").get().board).cols.length, 3);
  assert.equal(b.prepare("SELECT col FROM tasks WHERE id = 'O2'").get().col, 'c4');
  assert.ok(b.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'tasks_section'").get());
  b.close();
});

test('migrazione 6: ogni sezione ha l\'id ricavato dalla sua colonna, lo stesso dell\'app e della copia', () => {
  const lungo = 'td_' + 'a'.repeat(50), brutti = { cols: [
    { id: 'c1', name: 'Uno', status: 'todo' }, { id: 'c1', name: 'Doppia', status: 'doing' }, { id: 'non valido!', name: 'Strana', status: 'done' }, { id: 'c9', name: 'Presa', status: 'done' }] };
  const raw = new Database(file);
  const uid = raw.prepare("SELECT id FROM users WHERE username = 'sez'").get().id;
  const pr = raw.prepare('INSERT INTO projects (id, user_id, name, board, updated_at, rev) VALUES (?, ?, ?, ?, 1, 1)');
  pr.run(lungo, uid, 'Lungo', JSON.stringify(OFFICINA));
  pr.run('brutti', uid, 'Brutti', JSON.stringify(brutti));
  raw.prepare("INSERT INTO sections (id, user_id, project_id, name, created_at, updated_at) VALUES ('brutti_c9', ?, 'casa', 'Di un altro progetto', 1, 1)").run(uid);
  raw.pragma('user_version = 5');
  raw.close();
  boot();
  const db = new Database(file);
  const ids = (p) => db.prepare('SELECT id FROM sections WHERE project_id = ? ORDER BY position').all(p).map((x) => x.id);
  for (const p of ['off', lungo]) {
    const attesi = OFFICINA.cols.map((c) => M.colSectionId(p, c.id));
    assert.deepEqual(ids(p), attesi);
    assert.ok(attesi.every((x) => x.length <= 64));
    const S = avvia({ since: 0, mu: 1, events: {}, alarms: {}, tasks: {}, projects: { [p]: { id: p, name: 'P', position: 1, board: OFFICINA, updated_at: 1 } } });
    assert.deepEqual(S.sections(p).map((x) => x.id), attesi);
  }
  const b = ids('brutti');
  assert.equal(b[0], 'brutti_c1');
  assert.equal(new Set(b).size, 4);
  assert.ok(b.slice(1).every((x) => /^[0-9a-f-]{36}$/.test(x)));
  // Una sezione solo convertita non vince mai su una modifica vera.
  assert.ok(db.prepare("SELECT updated_at FROM sections WHERE project_id = 'off'").all().every((x) => x.updated_at === 1));
  db.prepare("DELETE FROM sections WHERE id = 'brutti_c9'").run();
  db.close();
});

test('model: sezioni attive in ordine, limite 20, nome, config', () => {
  const s = (id, position, extra = {}) => ({ id, project_id: 'p', position, created_at: 1, ...extra });
  const list = [s('c', 2), s('b', 1, { created_at: 5 }), s('a', 1), s('x', 3, { deleted: 1 }), s('y', 4, { archived: 1 }), { ...s('z', 0), project_id: 'q' }];
  assert.deepEqual(M.activeSections(list, 'p').map((x) => x.id), ['a', 'b', 'c']);
  assert.equal(M.canAddSection(Array.from({ length: 20 }, (_, i) => s('s' + i, i)), 'p'), false);
  assert.equal(M.canAddSection([...Array.from({ length: 19 }, (_, i) => s('s' + i, i)), s('arch', 99, { archived: 1 })], 'p'), true);
  assert.equal(M.sectionName('  Fase\u0001 uno  '), 'Fase  uno');
  assert.equal(M.sectionName('x'.repeat(200)).length, 120);
  assert.equal(M.sectionName('   '), '');
  assert.deepEqual(M.cleanSectionConfig({ limit: 500, pull: 'boh', rules: { status: 'doing', priority: 9, hack: 1, subs: ['a', ''] } }), { limit: 99, pull: '', rules: { status: 'doing', subs: ['a'] } });
  assert.deepEqual(M.cleanSectionConfig(null), { limit: 0, pull: '', rules: {} });
});

test('model: posizione fra due vicine, rinumerazione sotto 1e-6', () => {
  const l = [{ id: 'a', position: 1 }, { id: 'b', position: 2 }];
  assert.deepEqual(M.sectionSlot(l, 1, 'n'), { position: 1.5, renumber: null });
  assert.deepEqual(M.sectionSlot(l, 2, 'n'), { position: 3, renumber: null });
  assert.deepEqual(M.sectionSlot(l, 0, 'n'), { position: 0, renumber: null });
  assert.deepEqual(M.sectionSlot([], 0, 'n'), { position: 1, renumber: null });
  const vicine = [{ id: 'a', position: 1 }, { id: 'b', position: 1 + 1e-7 }, { id: 'c', position: 2 }];
  assert.deepEqual(M.sectionSlot(vicine, 1, 'n'), { position: 2, renumber: [{ id: 'a', position: 1 }, { id: 'b', position: 3 }, { id: 'c', position: 4 }] });
});

test('model: invarianti di section_id', () => {
  const sezioni = { s1: { id: 's1', project_id: 'p' }, s2: { id: 's2', project_id: 'q' }, gone: { id: 'gone', project_id: 'p', deleted: 1 } };
  const get = (id) => sezioni[id] || null;
  assert.equal(M.settleSection({ section_id: 's1', project_id: 'p' }, false, get), 's1');
  assert.equal(M.settleSection({ section_id: 's1', project_id: 'p' }, true, get), null);     // sottotask
  assert.equal(M.settleSection({ section_id: 'gone', project_id: 'p' }, false, get), null);  // sezione eliminata
  assert.equal(M.settleSection({ section_id: 's2', project_id: 'p' }, false, get), null);    // altro progetto
  assert.equal(M.settleSection({ section_id: 'nope', project_id: 'p' }, false, get), null);
  assert.equal(M.settleSection({ project_id: 'p' }, false, get), null);
});

test('model: regole d\'ingresso (B3 sez. 4), esempio R → S2', () => {
  const S2 = { id: 'S2', config: { rules: { priority: 1, status: 'doing', subsDone: true, subs: ['Controllo', 'controllo', 'Firma'] } } };
  const R = { id: 'R', status: 'todo', priority: 0, section_id: 'S1', title: 'R' };
  const A = { id: 'A', status: 'todo', parent_id: 'R', title: 'Firma' };
  const e = M.enterSection(R, S2, '2026-12-18', { descendants: [A], children: [A], now: 7 });
  assert.deepEqual(e.patch, { priority: 1, status: 'doing', completed_at: null });
  assert.deepEqual(e.close, [{ id: 'A', status: 'done', completed_at: 7 }]);
  assert.deepEqual(e.subs, ['Controllo']);   // «Firma» c'è già, i doppioni si saltano
  assert.equal(e.done, false);
  // chi scrive un attributo ha la precedenza sulla regola
  assert.deepEqual(M.enterSection({ ...R, priority: 2 }, S2, '2026-12-18', { explicit: ['priority'] }).patch, { status: 'doing', completed_at: null });
  // regola «fatto»: chi chiama completa (un ricorrente avanza con nextAfterDone)
  const fatto = { config: { rules: { status: 'done', due: 'tomorrow' } } };
  const d = M.enterSection({ ...R, due_date: null }, fatto, '2026-12-18');
  assert.deepEqual([d.done, d.patch], [true, { due_date: '2026-12-19' }]);
  assert.deepEqual(M.enterSection(R, null, '2026-12-18'), { patch: {}, done: false, close: [], subs: [] });
  // raccolta
  const sez = [{ id: 'a', config: {} }, { id: 'b', config: { pull: 'today', rules: {} } }];
  assert.equal(M.pullTarget({ status: 'todo', due_date: '2026-12-18', section_id: 'a' }, sez, '2026-12-18').id, 'b');
  assert.equal(M.pullTarget({ status: 'todo', due_date: '2026-12-18', section_id: 'b' }, sez, '2026-12-18'), null);
});

test('model: esplodi lascia la sezione ai figli che diventano radici', () => {
  const root = { id: 'R', parent_id: null, position: 1, section_id: 'S1' }, sub = { id: 'Q', parent_id: 'R', position: 1 };
  assert.equal(M.explodePatch(root, [sub]).patches[0].section_id, 'S1');
  const mid = { id: 'Q', parent_id: 'R', position: 1 }, leaf = { id: 'F', parent_id: 'Q', position: 1 };
  assert.equal(M.explodePatch(mid, [leaf]).patches[0].section_id, undefined);
});

// ── Store dell'app senza server ──────────────────────────────
const src = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
function avvia(dati) {
  const mem = new Map(dati ? [['raptor.data.v1', JSON.stringify(dati)]] : []);
  const window = { RaptorModel: M, RaptorNative: { setSyncServer() {} }, dispatchEvent() {}, addEventListener() {} };
  const localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  vm.runInNewContext(src, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, console, queueMicrotask, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch: async () => { throw new Error('rete'); }, AbortController, crypto });
  window.RaptorStore.start();
  return window.RaptorStore;
}
const vecchio = () => ({ since: 0, mu: 1, events: {}, alarms: {}, projects: {
  casa: { id: 'casa', name: 'Casa', color: '#111111', position: 1, updated_at: 1 },
  off: { id: 'off', name: 'Officina', color: '#222222', position: 2, board: OFFICINA, updated_at: 1 },
}, tasks: {
  T1: { id: 'T1', title: 'Bolletta', project_id: 'casa', status: 'todo', updated_at: 1 },
  O1: { id: 'O1', title: 'Preventivo', project_id: 'off', status: 'todo', updated_at: 1 },
  O2: { id: 'O2', title: 'Collaudo', project_id: 'off', status: 'doing', col: 'c4', updated_at: 1 },
  O2a: { id: 'O2a', title: 'Pastiglie', project_id: 'off', parent_id: 'O2', status: 'todo', updated_at: 1 },
  O3: { id: 'O3', title: 'Tagliando', project_id: 'off', status: 'done', col: 'c5', updated_at: 1 },
  O4: { id: 'O4', title: 'Ricambi', project_id: 'off', status: 'doing', col: 'gone', updated_at: 1 },
} });

test('store: migrazione locale board/col → sezioni, idempotente', () => {
  const S = avvia(vecchio());
  const sez = S.sections('off');
  assert.deepEqual(sez.map((s) => [s.name, s.config.rules.status, s.config.limit]), [['Da fare', 'todo', 0], ['Verifica', 'doing', 3], ['Spedito', 'done', 0]]);
  assert.deepEqual(S.sections('casa'), []);
  const sid = (n) => sez.find((s) => s.name === n).id;
  assert.deepEqual(['O1', 'O2', 'O3', 'O4'].map((id) => S.task(id).section_id), [sid('Da fare'), sid('Verifica'), sid('Spedito'), sid('Verifica')]);
  const figlio = S.task('O2a');
  assert.deepEqual([figlio.parent_id, figlio.section_id ?? null], ['O2', null]);
  assert.equal(S.task('T1').section_id ?? null, null);
  assert.ok(S.task('O2').updated_at > 1);
  const ids = sez.map((s) => s.id);
  S.start();
  assert.deepEqual(S.sections('off').map((s) => s.id), ids);
});

test('store: sezioni, limite 20 e invarianti nel salvataggio dei task', () => {
  const S = avvia(null);
  const p = S.saveProject({ name: 'Libri' }).id;
  assert.deepEqual(S.sections(p), []);   // progetto nuovo: 0 sezioni
  const a = S.saveSection({ project_id: p, name: 'Da leggere' });
  const b = S.saveSection({ project_id: p, name: 'Letti', config: { rules: { status: 'done' } } });
  assert.deepEqual(S.sections(p).map((s) => s.position), [1, 2]);
  S.moveSection(b.id, 0);
  assert.deepEqual(S.sections(p).map((s) => s.name), ['Letti', 'Da leggere']);
  for (let i = 0; i < 18; i++) assert.ok(S.saveSection({ project_id: p, name: 'S' + i }));
  assert.equal(S.saveSection({ project_id: p, name: 'Ventunesima' }), null);
  const r = S.saveTask({ title: 'Radice', project_id: p, section_id: a.id });
  assert.equal(r.section_id, a.id);
  const k = S.saveTask({ title: 'Figlio', project_id: p, parent_id: r.id, section_id: a.id });
  assert.equal(k.section_id, null);                                            // i sottotask non hanno sezione
  assert.equal(S.saveTask({ id: k.id, parent_id: null }).section_id, a.id);    // promosso a radice: quella dell'ex radice
  const altro = S.saveProject({ name: 'Altro' }).id;
  assert.equal(S.saveTask({ id: r.id, project_id: altro }).section_id, null);  // sezione di un altro progetto
  S.deleteSection(a.id);
  assert.equal(S.task(k.id).deleted, 1);                                       // sezione eliminata: via anche i suoi task (B3)
  assert.equal(S.saveTask({ title: 'Nuovo', project_id: p, section_id: a.id }).section_id, null);
});

test('modelli: progetti nuovi a 0 sezioni, i modelli con board istanziano sezioni', () => {
  let n = 0;
  const uuid = () => 'id-' + n++;
  const evento = T.instantiate(T.BUILTIN.find((x) => x.id === 'evento'), { start: '2026-12-14', uuid });
  assert.deepEqual(evento.sections, []);
  assert.ok(evento.tasks.every((t) => !t.section_id));
  const sprint = T.instantiate(T.BUILTIN.find((x) => x.id === 'sprint'), { start: '2026-12-14', uuid });
  assert.deepEqual(sprint.sections.map((s) => [s.name, s.position, s.config.rules.status]), [['Da fare', 1, 'todo'], ['In corso', 2, 'doing'], ['Revisione', 3, 'doing'], ['Fatto', 4, 'done']]);
  assert.ok(sprint.sections.every((s) => s.project_id === sprint.project.id && s.id));
  // vecchio formato salvato (board e col): si converte in sezioni
  const old = T.clean({ name: 'Vecchio', board: { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'c4', name: 'Verifica', status: 'doing', limit: 3, rules: { priority: 1, assign: { to: [1], add: false } } }] },
    tasks: [{ title: 'Uno', col: 'c4' }, { title: 'Due', col: 'sparita' }] });
  assert.deepEqual(old.sections.map((s) => [s.id, s.name, s.config]), [['todo', 'Da fare', { limit: 0, pull: '', rules: { status: 'todo' } }], ['c4', 'Verifica', { limit: 3, pull: '', rules: { priority: 1, status: 'doing' } }]]);
  assert.deepEqual(old.tasks.map((t) => t.section), ['c4', null]);
  const r = T.instantiate(old, { start: '2026-12-14', uuid });
  assert.equal(r.tasks[0].section_id, r.sections[1].id);
  assert.equal(r.tasks[0].status, 'doing');
  assert.equal(r.tasks[1].section_id, null);
});
