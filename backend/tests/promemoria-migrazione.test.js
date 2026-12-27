// Migrazione 14 (#263; ADR 0019): da un database allo schema 13, una riga per ogni
// persona che oggi viene avvisata. Nessuno perde un avviso, nessuno lo riceve doppio.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');
process.env.TZ = 'Europe/Rome';
const M = require('../public/js/model.js');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-promigra-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = path.join(dir, 'raptor.db');
const apri = (js = '') => {
  const r = spawnSync(process.execPath, ['-e', `const db = require(${JSON.stringify(path.join(__dirname, '..', 'db.js'))}); ${js}`], { env: { ...process.env, DB_PATH: file }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
};
const [ANNA, BEA, CARLA, DINO] = [1, 2, 3, 4];
const domani = M.addDays(M.today(), 1), ieri = M.addDays(M.today(), -1);
const ms = (s) => new Date(s).getTime();
let righe;

test('schema 13 → 14: persone, stati e valori', () => {
  apri("for (const u of ['anna', 'bea', 'carla', 'dino']) db.createUser({ username: u, password: 'password-lunga' })");
  const old = new Database(file);
  old.exec('DROP TABLE reminders; PRAGMA user_version = 13');
  const p = old.prepare('INSERT INTO projects (id, user_id, name, parent_id, deleted, updated_at, rev) VALUES (?, ?, ?, ?, ?, 1, 1)');
  p.run('pm-madre-01', ANNA, 'Madre', null, 0);
  p.run('pm-figlio-1', BEA, 'Figlio', 'pm-madre-01', 0);
  p.run('pm-morto-01', ANNA, 'Eliminato', null, 1);
  old.prepare("INSERT INTO project_members (project_id, user_id, added_at, role) VALUES ('pm-madre-01', ?, 1, 'write')").run(BEA);
  old.exec("INSERT INTO teams (id, name, created_at) VALUES (1, 'T', 1); INSERT INTO project_teams (project_id, team_id, role, added_at) VALUES ('pm-madre-01', 1, 'read', 1)");
  old.prepare('INSERT INTO team_members (team_id, user_id, added_at) VALUES (1, ?, 1)').run(CARLA);
  const t = (id, x = {}) => {
    const row = { id, user_id: ANNA, created_by: ANNA, project_id: 'pm-madre-01', title: id, remind: 'notify', due_date: domani, due_time: '15:00', remind_offset: 0, status: 'todo', created_at: 1, updated_at: 1000, rev: 1, ...x };
    if (!('remind_at' in x)) row.remind_at = M.computeRemindAt(row);
    old.prepare(`INSERT INTO tasks (${Object.keys(row).join(',')}) VALUES (${Object.keys(row).map((k) => '@' + k).join(',')})`).run(row);
  };
  // Chi
  t('chi-autore-1');
  t('chi-assegnati', { user_id: BEA, created_by: BEA, assignees: `[${CARLA},${DINO},99]` }); // Dino non vede il progetto, 99 non c'è
  t('chi-senza-autore', { created_by: null, user_id: BEA });
  t('chi-autore-uscito', { created_by: DINO });
  t('chi-uscito-prima', { created_by: DINO, user_id: DINO }); // lo sistemerebbe repairLeft
  t('chi-uscito-figlio', { created_by: DINO, user_id: BEA, project_id: 'pm-figlio-1' });
  t('chi-senza-progetto', { project_id: null, user_id: DINO, created_by: DINO, assignees: `[${ANNA}]` });
  t('chi-progetto-morto', { project_id: 'pm-morto-01', user_id: BEA, created_by: ANNA });
  t('chi-nessuno-1', { remind: 'none' });
  // Stato
  t('st-anticipo-1', { remind: 'alarm', remind_offset: 30 });
  t('st-chiuso-01', { status: 'done' });
  t('st-eliminato', { deleted: 1 });
  t('st-partito-1', { due_date: ieri, reminded_at: 5000 });
  t('st-posticipo', { due_date: ieri, remind_at: Date.now() + 600123 });
  t('st-posticipo-partito', { due_date: ieri, remind_at: ms(`${ieri}T16:00`) + 123, reminded_at: 6000 });
  t('st-senza-ora', { due_time: null });
  t('st-senza-data', { due_date: null, due_time: null, remind_at: null });
  t('st-senza-data-posticipo', { due_date: null, due_time: null, remind_at: 1800000000123 });
  t('st-altro-fuso', { remind_at: ms(`${domani}T15:00`) + 3 * 3600000 });
  t('st-mai-calcolato', { remind_at: null });
  const lungo = 'l'.repeat(64);
  t(lungo);
  const prima = old.prepare('SELECT * FROM tasks ORDER BY id').all();
  old.close();

  assert.match(apri(), /schema-13/);
  const d = new Database(file, { readonly: true });
  assert.equal(d.pragma('user_version', { simple: true }), 15);
  assert.deepEqual(d.prepare('SELECT * FROM tasks ORDER BY id').all(), prima, 'i task non cambiano');
  righe = d.prepare('SELECT * FROM reminders ORDER BY task_id, user_id').all();
  d.close();
  const chi = {}, stato = {};
  for (const r of righe) {
    (chi[r.task_id] ||= []).push(r.user_id);
    stato[r.task_id] = [r.type, r.offset_min, r.notified_at, r.snoozed_to];
  }
  assert.deepEqual(Object.fromEntries(Object.entries(chi).filter(([id]) => id.startsWith('chi-'))), {
    'chi-autore-1': [ANNA], 'chi-assegnati': [BEA, CARLA], 'chi-senza-autore': [ANNA, BEA], 'chi-autore-uscito': [ANNA], 'chi-uscito-prima': [ANNA],
    'chi-uscito-figlio': [ANNA, BEA], 'chi-senza-progetto': [DINO], 'chi-progetto-morto': [BEA],
  });
  const post = prima.find((x) => x.id === 'st-posticipo').remind_at;
  assert.deepEqual(Object.fromEntries(Object.entries(stato).filter(([id]) => id.startsWith('st-'))), {
    'st-anticipo-1': ['alarm', 30, null, null], 'st-chiuso-01': ['notify', 0, null, null], 'st-eliminato': ['notify', 0, null, null],
    'st-partito-1': ['notify', 0, `${ieri}T15:00`, null], 'st-posticipo': ['notify', 0, `${ieri}T15:00`, post], 'st-posticipo-partito': ['notify', 0, `${ieri}T15:00`, null],
    'st-senza-ora': ['notify', 0, null, null], 'st-senza-data': ['notify', 0, null, null], 'st-senza-data-posticipo': ['notify', 0, null, 1800000000123],
    'st-altro-fuso': ['notify', 0, null, null], 'st-mai-calcolato': ['notify', 0, `${domani}T15:00`, null],
  });
  // Avvisa quando avvisava prima, e chi era già stato avvisato non lo è di nuovo.
  for (const r of righe) {
    const x = prima.find((y) => y.id === r.task_id);
    const atteso = x.reminded_at || x.status === 'done' || x.deleted ? null : x.id === 'st-altro-fuso' ? ms(`${domani}T15:00`) : x.remind_at;
    assert.equal(M.reminderAt(x, r), atteso, x.id);
  }
  assert.ok(righe.every((r) => r.id === M.reminderId(r.task_id, r.user_id) && r.created_by === r.user_id && r.updated_at === 1 && r.rev > 1));
  assert.equal(new Set(righe.map((r) => r.rev)).size, righe.length);
});

test('ripetuta non raddoppia', () => {
  const raw = new Database(file);
  raw.pragma('user_version = 13');
  raw.close();
  apri();
  const d = new Database(file, { readonly: true });
  assert.deepEqual(d.prepare('SELECT * FROM reminders ORDER BY task_id, user_id').all(), righe);
  d.close();
});

test('oltre 700 promemoria: la migrazione non ha limite', () => {
  const raw = new Database(file);
  const ins = raw.prepare("INSERT INTO tasks (id, user_id, created_by, title, remind, due_date, created_at, updated_at, rev) VALUES (?, 1, 1, 'x', 'notify', '2027-01-10', 1, 1, 1)");
  raw.transaction(() => { for (let i = 0; i < 750; i++) ins.run('molti-' + i); })();
  raw.pragma('user_version = 13');
  raw.close();
  apri();
  const d = new Database(file, { readonly: true });
  assert.equal(d.prepare("SELECT COUNT(*) n FROM reminders WHERE task_id LIKE 'molti-%'").get().n, 750);
  d.close();
});
