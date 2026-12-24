// Versione dello schema, indici del sync e backup degli allegati.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-manut-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
const db = require('../db');

test('schema: versione e indici del sync', () => {
  const D = new (require('better-sqlite3'))(process.env.DB_PATH, { readonly: true });
  assert.ok(D.pragma('user_version', { simple: true }) >= 2);
  const cols = D.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  assert.ok(cols.includes('first_name') && cols.includes('last_name'));
  const idx = new Set(D.prepare("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name));
  for (const i of ['tasks_project_rev', 'events_project_rev', 'projects_parent']) assert.ok(idx.has(i), i);
  const plan = D.prepare(`EXPLAIN QUERY PLAN SELECT * FROM tasks WHERE rev > 0 AND (user_id = 1 OR project_id IN (SELECT id FROM projects WHERE user_id = 1))`).all().map((r) => r.detail).join(' | ');
  assert.match(plan, /tasks_project_rev/);
  assert.doesNotMatch(plan, /SCAN tasks/);
  D.close();
});

test('schema: un DB di una versione più nuova non si apre', () => {
  const f = path.join(dir, 'nuovo.db');
  const D = new (require('better-sqlite3'))(f);
  D.pragma('user_version = 999');
  D.close();
  assert.throws(() => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: f }, stdio: 'pipe' }), /più nuova/);
});

test('backup: DB e allegati, i tolti restano per BACKUP_KEEP giorni', () => {
  const u = db.createUser({ username: 'bk', password: 'password1' });
  assert.ok(u);
  const att = path.join(dir, 'attachments');
  fs.writeFileSync(path.join(att, 'a1'), 'uno');
  fs.writeFileSync(path.join(att, 'a2'), 'due');
  const out = path.join(dir, 'backups');
  const run = () => execFileSync(process.execPath, [path.join(__dirname, '..', 'backup.js')], { env: { ...process.env, BACKUP_DIR: out, BACKUP_KEEP: '3' } }).toString();
  run();
  assert.ok(fs.readdirSync(out).some((f) => /^raptor-.*\.db$/.test(f)));
  assert.strictEqual(fs.readFileSync(path.join(out, 'attachments', 'a1'), 'utf8'), 'uno');
  fs.rmSync(path.join(att, 'a2'));
  run();
  assert.ok(fs.existsSync(path.join(out, 'attachments', 'a2.gone')));
  const old = new Date(Date.now() - 10 * 86400000);
  fs.utimesSync(path.join(out, 'attachments', 'a2.gone'), old, old);
  run();
  assert.ok(!fs.existsSync(path.join(out, 'attachments', 'a2.gone')));
  assert.ok(fs.existsSync(path.join(out, 'attachments', 'a1')));
});

test('backup: con una copia ogni tanto gli allegati restano finché una copia tenuta li cita', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-bk-'));
  const src = path.join(dir, 'raptor.db'), out = path.join(dir, 'backups'), att = path.join(dir, 'attachments');
  new Database(src).exec('CREATE TABLE t (x)').close();
  fs.mkdirSync(att);
  const run = () => execFileSync(process.execPath, [path.join(__dirname, '..', 'backup.js')], { env: { ...process.env, DB_PATH: src, BACKUP_DIR: out, BACKUP_KEEP: '3' } });
  fs.writeFileSync(path.join(att, 'a'), 'A');
  run();
  fs.rmSync(path.join(att, 'a'));
  run();
  const gone = path.join(out, 'attachments', 'a.gone');
  // Backup settimanale: la prima copia, che cita l'allegato, è di 14 giorni fa; l'allegato è stato tolto 7 giorni fa.
  const giorni = (n) => new Date(Date.now() - n * 86400000);
  const nome = (n) => path.join(out, `raptor-${giorni(n).toISOString().replace(/[:T]/g, '-').slice(0, 19)}.db`);
  const copie = fs.readdirSync(out).filter((f) => f.endsWith('.db')).sort();
  fs.renameSync(path.join(out, copie[0]), nome(14));
  fs.renameSync(path.join(out, copie[1]), nome(7.01));
  fs.utimesSync(gone, giorni(7), giorni(7));
  run();
  assert.ok(fs.existsSync(gone), 'la copia di 14 giorni fa lo cita ancora');
  run(); // KEEP=3: la copia di 14 giorni fa esce
  run(); // esce anche quella del giorno in cui è stato tolto
  assert.ok(!fs.existsSync(gone), 'nessuna copia tenuta lo cita più');
});

test('backup: un allegato riscritto si copia di nuovo, uno troncato non prende il posto di quello buono', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-riscritto-'));
  const src = path.join(dir, 'raptor.db'), out = path.join(dir, 'backups'), att = path.join(dir, 'attachments'), dst = path.join(out, 'attachments');
  new Database(src).exec("CREATE TABLE attachments (id TEXT, size INTEGER); INSERT INTO attachments VALUES ('a', 3), ('b', 3)").close();
  fs.mkdirSync(att);
  const run = () => execFileSync(process.execPath, [path.join(__dirname, '..', 'backup.js')], { env: { ...process.env, DB_PATH: src, BACKUP_DIR: out, BACKUP_KEEP: '3' } });
  for (const f of ['a', 'b']) fs.writeFileSync(path.join(att, f), 'uno');
  run();
  const later = new Date(Date.now() + 5000);
  fs.writeFileSync(path.join(att, 'a'), 'due');
  fs.utimesSync(path.join(att, 'a'), later, later);
  fs.writeFileSync(path.join(att, 'b'), '');
  run();
  assert.strictEqual(fs.readFileSync(path.join(dst, 'a'), 'utf8'), 'due');
  assert.strictEqual(fs.readFileSync(path.join(dst, 'b'), 'utf8'), 'uno');
  const prev = fs.readdirSync(dst).filter((f) => f.startsWith('.a.') && f.endsWith('.gone'));
  assert.deepStrictEqual(prev.map((f) => fs.readFileSync(path.join(dst, f), 'utf8')), ['uno']);
  fs.rmSync(dir, { recursive: true, force: true });
});

// Due allegati già copiati, e il modo di rifare la copia.
function giaCopiati(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-gia-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const src = path.join(dir, 'raptor.db'), out = path.join(dir, 'backups'), att = path.join(dir, 'attachments'), dst = path.join(out, 'attachments');
  new Database(src).exec("CREATE TABLE attachments (id TEXT, size INTEGER); INSERT INTO attachments VALUES ('a', 3), ('b', 3)").close();
  fs.mkdirSync(att);
  for (const f of ['a', 'b']) fs.writeFileSync(path.join(att, f), 'uno');
  const run = () => spawnSync(process.execPath, [path.join(__dirname, '..', 'backup.js')], { env: { ...process.env, DB_PATH: src, BACKUP_DIR: out, BACKUP_KEEP: '3' }, encoding: 'utf8' });
  assert.strictEqual(run().status, 0);
  return { src, att, dst, run, later: new Date(Date.now() + 5000), left: () => fs.readdirSync(dst).filter((f) => /\.(gone|tmp)$/.test(f)) };
}

test('backup: un allegato identico con la data nuova non si copia di nuovo', (t) => {
  const { att, dst, run, later, left } = giaCopiati(t);
  fs.utimesSync(path.join(att, 'a'), later, later);
  assert.match(run().stdout, /allegati: 0 copiati/);
  assert.deepStrictEqual(left(), []);
  assert.ok(fs.statSync(path.join(dst, 'a')).mtimeMs >= Math.floor(later.getTime() / 1000) * 1000, 'la data nuova resta: domani non si rilegge');
});

test('backup: un allegato che non si legge non lascia copie di prima e non ferma la pulizia', (t) => {
  const { src, att, dst, run, later, left } = giaCopiati(t), b = path.join(att, 'b');
  // Una cartella al posto del file: c'è, ma non si legge.
  fs.rmSync(b);
  fs.mkdirSync(b);
  fs.utimesSync(b, later, later);
  const D = new Database(src);
  D.prepare("UPDATE attachments SET size = ? WHERE id = 'b'").run(fs.statSync(b).size);
  D.close();
  fs.writeFileSync(path.join(dst, 'vecchio.gone'), 'x');
  fs.utimesSync(path.join(dst, 'vecchio.gone'), new Date(0), new Date(0));
  const r = run();
  assert.strictEqual(r.status, 1);
  assert.match(r.stderr, /allegato b non copiato/);
  assert.deepStrictEqual(left(), []);
  assert.strictEqual(fs.readFileSync(path.join(dst, 'b'), 'utf8'), 'uno');
});
