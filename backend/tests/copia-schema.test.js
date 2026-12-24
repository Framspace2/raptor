// Prima di cambiare lo schema il server mette da parte una copia del DB
// (raptor.db.schema-N): è quella che aggiorna.sh rimette se la versione nuova
// non parte, e l'unica rete per chi usa l'immagine pronta.
const { test } = require('node:test');
const assert = require('node:assert');
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Database = require('better-sqlite3');

const DB_JS = path.join(__dirname, '..', 'db.js');
const apri = (file, js = '') => spawnSync(process.execPath, ['-e', `const db = require(${JSON.stringify(DB_JS)}); ${js}`],
  { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
const leggi = (file, fn) => { const db = new Database(file, { readonly: true }); try { return fn(db); } finally { db.close(); } };
const schema = (file) => leggi(file, (db) => db.pragma('user_version', { simple: true }));
const utenti = (file) => leggi(file, (db) => db.prepare('SELECT username FROM users ORDER BY id').all().map((u) => u.username));

// Un DB con un utente, riportato allo schema 1.
function vecchio() {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-schema-')), 'raptor.db');
  assert.equal(apri(file, "db.createUser({ username: 'anna', password: 'password1' })").status, 0);
  indietro(file);
  return file;
}
function indietro(file) {
  const db = new Database(file);
  db.exec('ALTER TABLE users DROP COLUMN first_name; ALTER TABLE users DROP COLUMN last_name; PRAGMA user_version = 1');
  db.close();
}

test('un DB nuovo non lascia copie', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-schema-')), 'raptor.db');
  assert.equal(apri(file).status, 0);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((f) => f.includes('.schema-')), []);
});

test('prima di una migrazione la copia ha i dati e lo schema di partenza', () => {
  const file = vecchio();
  const r = apri(file);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(schema(file) > 1);
  assert.equal(schema(file + '.schema-1'), 1);
  assert.deepEqual(utenti(file + '.schema-1'), ['anna']);
  assert.match(r.stdout, /raptor\.db\.schema-1/);
});

test('un secondo tentativo rifà la copia: le scritture nuove ci sono', () => {
  const file = vecchio();
  assert.equal(apri(file, "db.createUser({ username: 'bruno', password: 'password1' })").status, 0);
  indietro(file);
  assert.equal(apri(file).status, 0);
  assert.deepEqual(utenti(file + '.schema-1'), ['anna', 'bruno']);
});

test('se la copia non riesce lo schema non si tocca', () => {
  const file = vecchio();
  fs.mkdirSync(file + '.schema-1.tmp'); // al suo posto c'è una cartella
  fs.writeFileSync(path.join(file + '.schema-1.tmp', 'x'), '');
  const r = apri(file);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /copia/i);
  assert.equal(schema(file), 1);
});

test('se una voce fallisce si annullano anche quelle già riuscite', () => {
  const file = vecchio();
  // Dallo schema 0 la voce 1 riesce (crea gli indici) e la 2 no: le sue colonne ci sono già.
  const db = new Database(file);
  db.exec('DROP INDEX tasks_project_rev; ALTER TABLE users ADD COLUMN first_name TEXT; PRAGMA user_version = 0');
  db.close();
  const r = apri(file);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /fermato alla versione 2 .*resta allo schema 0/);
  assert.equal(schema(file), 0);
  assert.equal(leggi(file, (d) => d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'tasks_project_rev'").get().n), 0);
  assert.deepEqual(utenti(file), ['anna']);
});
