// Dati che si correggono da soli o che non devono sparire: promemoria dopo un
// merge (#170), allegati di chi viene eliminato (#180), schema completo prima
// delle migrazioni (#181), giorno di Roma negli eventi (#185).
const { test, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-dati-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.TZ = 'Europe/Rome';
// Lo schema com'è quando migrate() legge la versione, cioè prima di partire.
const Database = require('better-sqlite3');
const { pragma } = Database.prototype;
let prima = null;
Database.prototype.pragma = function (q, ...a) {
  if (q === 'user_version' && !prima) {
    prima = {};
    for (const { name } of this.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) prima[name] = this.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
  }
  return pragma.call(this, q, ...a);
};
const db = require('../db');
const M = require('../public/js/model.js');
Database.prototype.pragma = pragma;
require('../calsync'); require('../usage');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const utente = (username) => db.createUser({ username, password: 'password123' }).id;
const riga = (id) => db.raw.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
const anna = utente('anna'), bruno = utente('bruno');

test('le migrazioni trovano tutte le tabelle e le colonne', () => {
  const dopo = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  // Queste le creano le migrazioni stesse (3, 6, 7, 8, 11 e 14).
  const nuove = ['task_collapsed', 'sections', 'section_collapsed', 'task_order', 'view_sort', 'filters', 'reminders'];
  for (const t of dopo.filter((x) => !x.startsWith('sqlite_') && !nuove.includes(x))) assert.ok(prima[t], t);
  for (const c of ['archived_at', 'trashed_at', 'description', 'status', 'target_date']) assert.ok(prima.projects.includes(c), c);
  assert.ok(prima.users.includes('project_prefs'));
});

// Due dispositivi partono dalla stessa riga; `a` arriva prima, `b` dopo.
let n = 0;
function dueDispositivi(a, b, { bPrima = false } = {}) {
  const id = 'dati-task-' + ++n, t0 = Date.now() - 60000;
  const conta = (t) => ({ ...t, remind_at: M.computeRemindAt(t) });
  const start = { id, title: 'Tornio', due_date: '2027-03-10', due_time: '09:00', remind: 'notify', remind_offset: 0, status: 'todo', updated_at: t0 };
  db.applyChanges(anna, { tasks: [conta(start)] });
  const base = db.visibleTask(anna, id);
  const manda = (x, at) => db.applyChanges(anna, { tasks: [{ ...('remind_at' in x ? { ...base, ...x } : conta({ ...base, ...x })), updated_at: at, _base: base }] });
  manda(a, t0 + (bPrima ? 2000 : 1000));
  manda(b, t0 + (bPrima ? 1000 : 2000));
  return db.visibleTask(anna, id);
}
const quando = (d, t) => new Date(`${d}T${t}:00+01:00`).getTime();

test('promemoria: ora da un telefono e data da un altro, parte a data e ora del risultato', () => {
  for (const bPrima of [false, true]) {
    const t = dueDispositivi({ due_time: '15:00' }, { due_date: '2027-03-12' }, { bPrima });
    assert.deepStrictEqual([t.due_date, t.due_time], ['2027-03-12', '15:00']);
    assert.strictEqual(t.remind_at, quando('2027-03-12', '15:00'));
  }
  const t = dueDispositivi({ due_time: '15:00' }, { remind_offset: 30 });
  assert.strictEqual(t.remind_at, quando('2027-03-10', '14:30'));
});

test('promemoria: spento da un telefono resta spento, un rinvio resta se la data non cambia', () => {
  const spento = dueDispositivi({ remind: 'none' }, { due_date: '2027-03-12' });
  assert.deepStrictEqual([spento.remind, spento.remind_at], ['none', null]);
  const rinvio = Date.now() + 600000;
  assert.strictEqual(dueDispositivi({ remind_at: rinvio }, { title: 'Fresa' }).remind_at, rinvio, 'altro campo cambiato');
  // Notifica cambiata in sveglia altrove, alla stessa ora: il rinvio resta.
  for (const bPrima of [false, true]) assert.strictEqual(dueDispositivi({ remind_at: rinvio }, { remind: 'alarm' }, { bPrima }).remind_at, rinvio);
  // Rinviato qui, ma altrove spostato a un altro giorno: vale il giorno nuovo.
  for (const bPrima of [false, true]) assert.strictEqual(dueDispositivi({ remind_at: rinvio }, { due_date: '2027-03-12' }, { bPrima }).remind_at, quando('2027-03-12', '09:00'));
});

test('eliminare un utente: i file caricati su task di altri restano, i suoi no', () => {
  db.applyChanges(anna, { projects: [{ id: 'dati-proj-1', name: 'Officina', updated_at: Date.now() }], tasks: [{ id: 'dati-del-1', title: 'Di Anna', project_id: 'dati-proj-1', updated_at: Date.now() }, { id: 'dati-del-3', title: 'Uscito dal progetto', project_id: 'dati-proj-1', updated_at: Date.now() - 1000 }] });
  db.shareProject(anna, 'dati-proj-1', bruno, 'write');
  db.applyChanges(bruno, { tasks: [{ id: 'dati-del-2', title: 'Privato di Bruno', updated_at: Date.now() }] });
  const f = (t) => db.addAttachment(bruno, t, { name: 'a.pdf', mime: 'application/pdf', data: Buffer.from('x') }).id;
  const resta = f('dati-del-1'), via = f('dati-del-2'), uscito = f('dati-del-3');
  // Anna lo porta fuori dal progetto: Bruno non lo vede più, ma il file resta sul task.
  db.applyChanges(anna, { tasks: [{ ...riga('dati-del-3'), project_id: null, updated_at: Date.now() }] });
  db.deleteUser(bruno);
  for (const id of [resta, uscito]) {
    assert.strictEqual(db.raw.prepare('SELECT user_id FROM attachments WHERE id = ?').get(id)?.user_id, anna);
    assert.ok(fs.existsSync(db.attachPath(id)));
  }
  assert.ok(!db.raw.prepare('SELECT 1 FROM attachments WHERE id = ?').get(via) && !fs.existsSync(db.attachPath(via)));
});

test('evento senza date: il giorno è quello di Roma, non quello UTC', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2027-03-10T23:30:00Z') });
  db.applyChanges(anna, { events: [{ id: 'dati-event-1', title: 'Notte', updated_at: Date.now() }] });
  assert.strictEqual(db.raw.prepare('SELECT start_date FROM events WHERE id = ?').get('dati-event-1').start_date, '2027-03-11');
});
