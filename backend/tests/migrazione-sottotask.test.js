// Migrazione 3 (A2, #68): un DB fermo allo schema 2 con giri e catene oltre
// L4 si ripara all'avvio, senza eliminare task, e i dispositivi ricevono le
// righe corrette (rev nuovo).
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const Database = require('better-sqlite3');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-test-'));
const file = path.join(dir, 'raptor.db');
after(() => fs.rmSync(dir, { recursive: true, force: true }));
// Avvia db.js in un processo a parte (le migrazioni partono al require).
const boot = () => execFileSync(process.execPath, ['-e', "require('./db')"], { cwd: path.join(__dirname, '..'), env: { ...process.env, DB_PATH: file, SESSION_SECRET: 'x'.repeat(32) }, encoding: 'utf8' });

test('migrazione 3: giri spezzati e catene oltre L4 appiattite, nessun task perso', () => {
  boot();
  const raw = new Database(file);
  const uid = raw.prepare("INSERT INTO users (username, password_hash, created_at) VALUES ('m', 'x', 0)").run().lastInsertRowid;
  const ins = raw.prepare('INSERT INTO tasks (id, user_id, project_id, parent_id, title, deleted, created_at, updated_at, rev) VALUES (?, ?, \'prog\', ?, ?, ?, 1, 1, 1)');
  // Giro A → B → C → A; catena c0 → … → c6; un albero lecito; una catena
  // d0 → … → d7 con d2 cancellato: per l'app d3 è una radice con 4 livelli.
  for (const [id, p] of [['A', 'C'], ['B', 'A'], ['C', 'B'], ['c0', null], ['c1', 'c0'], ['c2', 'c1'], ['c3', 'c2'], ['c4', 'c3'], ['c5', 'c4'], ['c6', 'c5'], ['ok', null], ['ok1', 'ok']]) ins.run(id, uid, p, id, 0);
  for (let i = 0; i < 8; i++) ins.run('d' + i, uid, i ? 'd' + (i - 1) : null, 'd' + i, i === 2 ? 1 : 0);
  raw.pragma('user_version = 2');
  raw.close();
  boot();
  const db = new Database(file, { readonly: true });
  const rows = db.prepare('SELECT id, parent_id, rev, updated_at FROM tasks').all();
  const get = (id) => rows.find((r) => r.id === id);
  assert.equal(db.pragma('user_version', { simple: true }) >= 3, true);
  assert.equal(rows.length, 20);
  assert.equal(['A', 'B', 'C'].filter((id) => !get(id).parent_id).length, 1);
  assert.deepEqual(['c4', 'c5', 'c6'].map((id) => get(id).parent_id), ['c3', 'c3', 'c3']);
  assert.ok(get('c5').rev > 1 && get('c5').updated_at > 1);   // torna ai dispositivi
  assert.deepEqual([get('ok1').parent_id, get('ok1').rev], ['ok', 1]);   // il resto non si tocca
  assert.deepEqual(['d3', 'd4', 'd5', 'd6', 'd7'].map((id) => [get(id).parent_id, get(id).rev]), [['d2', 1], ['d3', 1], ['d4', 1], ['d5', 1], ['d6', 1]]);
  db.close();
});
