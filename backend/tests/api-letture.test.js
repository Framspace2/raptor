// API v1 senza il sync completo (#182): legge solo le righe che servono, ma
// vede esattamente quello che vedrebbe il sync.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), os = require('os'), path = require('path');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-letture-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
const { app } = require('../server');
const db = require('../db');

let server, base, anna, bruno, full = 0;
const cookies = {};
before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
async function call(who, p, method = 'GET', body) {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Cookie: cookies[who] || '' }, body: body && JSON.stringify(body) });
  if (res.headers.get('set-cookie')) cookies[who] = res.headers.get('set-cookie').split(';')[0];
  return { status: res.status, json: await res.json() };
}
const api = async (who, p, ...a) => (await call(who, `/api/v1${p}`, ...a)).json;
const ids = (rows) => rows.map((x) => x.id).sort();

test('l\'API vede quello che vede il sync: condivisi sì, cestino e altrui no', async () => {
  await call('anna', '/api/setup', 'POST', { username: 'anna', password: 'password-lunga' });
  db.createUser({ username: 'bruno', password: 'password-lunga' });
  await call('bruno', '/api/login', 'POST', { username: 'bruno', password: 'password-lunga' });
  [anna, bruno] = ['anna', 'bruno'].map((u) => db.getUserByUsername(u).id);
  const t = (id, more) => ({ id, title: id, updated_at: Date.now(), ...more });
  await call('anna', '/api/sync', 'POST', { since: 0, order: 1, rrule: 1,
    projects: [{ id: 'letture-casa', name: 'Casa' }, { id: 'letture-figlio', name: 'Figlio', parent_id: 'letture-casa' }, { id: 'letture-privato', name: 'Privato' }, { id: 'letture-cestino', name: 'Cestino', trashed_at: Date.now() }].map((p) => ({ ...p, updated_at: Date.now() })),
    sections: [{ id: 'letture-sez', project_id: 'letture-casa', name: 'Sezione', updated_at: Date.now() }],
    tasks: [t('letture-1', { project_id: 'letture-casa', labels: ['Urgente'] }), t('letture-2', { project_id: 'letture-casa', parent_id: 'letture-1' }), t('letture-3', { project_id: 'letture-casa', parent_id: 'letture-2' }),
      t('letture-4', { project_id: 'letture-figlio', deps: ['letture-2'] }), t('letture-5', { project_id: 'letture-privato', labels: ['segreta'] }), t('letture-6', { project_id: 'letture-cestino' })] });
  await call('anna', '/api/projects/letture-casa/members', 'POST', { username: 'bruno', role: 'write' });
  for (const [who, id] of [['anna', anna], ['bruno', bruno]]) {
    const s = db.changesSince(id, 0), projects = s.projects.filter((p) => !p.deleted && !p.trashed_at), seen = new Set(projects.map((p) => p.id));
    const tasks = s.tasks.filter((x) => !x.deleted && (!x.project_id || seen.has(x.project_id)));
    assert.deepEqual(ids((await api(who, '/tasks')).tasks), ids(tasks), who);
    assert.deepEqual(ids((await api(who, '/projects')).projects), ids(projects), who);
    assert.deepEqual(ids((await api(who, '/sections')).sections), ['letture-sez'], who);
  }
  assert.deepEqual(ids((await api('bruno', '/tasks')).tasks), ['letture-1', 'letture-2', 'letture-3', 'letture-4']);
  assert.deepEqual((await api('bruno', '/labels')).labels, ['Urgente']);
  for (const id of ['letture-5', 'letture-6']) assert.equal((await call('bruno', `/api/v1/tasks/${id}`)).status, 404, id);
  assert.equal((await call('anna', '/api/v1/tasks/letture-6')).status, 404);
  assert.deepEqual(ids((await api('anna', '/tasks?project_id=letture-casa&label=urgente')).tasks), ['letture-1']);
  assert.equal((await api('anna', '/tasks?project_id=letture-casa')).total, 4, 'con i sottoprogetti');
});

test('nessuna chiamata ricalcola il sync, e il ramo si muove intero', async () => {
  const real = db.changesSince;
  db.changesSince = (...a) => { full++; return real(...a); };
  try {
    const giu = (await call('bruno', '/api/v1/tasks', 'POST', { title: 'Penultimo', parent_id: 'letture-3' })).json.task;
    const fondo = (await call('bruno', '/api/v1/tasks', 'POST', { title: 'Ultimo livello', parent_id: giu.id })).json.task;
    assert.equal((await call('bruno', '/api/v1/tasks', 'POST', { title: 'Di troppo', parent_id: fondo.id })).status, 400);
    assert.equal((await call('bruno', '/api/v1/tasks/letture-1', 'PATCH', { parent_id: giu.id })).status, 400, 'niente giri');
    assert.equal((await call('bruno', '/api/v1/tasks', 'POST', { title: 'x', parent_id: 'letture-5' })).status, 404);
    await api('bruno', '/tasks/letture-1/done', 'POST', {});
    assert.equal((await api('bruno', `/tasks/${giu.id}`)).task.status, 'done');
    await api('bruno', `/tasks/${giu.id}`, 'PATCH', { status: 'todo' });
    assert.equal((await api('bruno', '/tasks/letture-1')).task.status, 'todo', 'si riaprono gli antenati');
    await api('bruno', '/tasks', 'POST', { text: 'domani chiama #Casa' });
    await api('bruno', '/tasks/letture-2', 'DELETE');
    assert.equal((await call('bruno', `/api/v1/tasks/${giu.id}`)).status, 404);
    assert.deepEqual(JSON.parse(db.raw.prepare("SELECT deps FROM tasks WHERE id = 'letture-4'").get().deps || '[]'), []);
    await api('bruno', '/tasks'); await api('bruno', '/labels'); await api('bruno', '/projects');
  } finally { db.changesSince = real; }
  assert.equal(full, 0);
});

test('POST /tasks: un repeat esplicito sostituisce tutta la ripetizione scritta in text', async () => {
  const r = await call('anna', '/api/v1/tasks', 'POST', { text: 'ogni! 3 giorni annaffia', repeat: 'FREQ=WEEKLY;BYDAY=MO' });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.deepEqual([r.json.task.title, r.json.task.repeat, r.json.task.repeat_from, r.json.task.repeat_text], ['Annaffia', 'FREQ=WEEKLY;BYDAY=MO', null, null]);
});

test('POST /tasks: «!30m» avvisa fra 30 minuti, contati sulla data e l’ora definitive', async () => {
  const M = require('../public/js/model.js'), giorno = M.addDays(M.today(), 2);
  const riga = (id) => db.visibleTask(anna, id);
  const righe = (id) => db.personalReminders(anna)(id);
  const fra30 = (t) => righe(t.id).some((r) => Math.abs(M.reminderAt(t, r) - Date.now() - 30 * 60000) < 2 * 60000);
  for (const body of [{ text: 'dopodomani alle 15 riunione !30m' }, { text: 'riunione !30m', due_date: giorno, due_time: '15:00' }, { text: 'domani riunione !30m', due_date: giorno, due_time: '08:00' }]) {
    const t = riga((await call('anna', '/api/v1/tasks', 'POST', body)).json.task.id);
    assert.deepEqual([t.title, t.due_date, t.remind], ['Riunione', giorno, 'notify'], JSON.stringify(body));
    assert.ok(fra30(t), JSON.stringify(t));
  }
  // La v1 proietta l'avviso all'ora. L'istante preciso è comunque salvato.
  const lontano = riga((await call('anna', '/api/v1/tasks', 'POST', { text: 'domani alle 9 riunione !30m', due_date: M.addDays(giorno, 60) })).json.task.id);
  assert.deepEqual([lontano.title, lontano.remind, lontano.remind_offset], ['Riunione', 'notify', 0]);
  assert.ok(fra30(lontano));
});

test('POST /tasks: «da» e un nome dopo la ripetizione, nel campo text (#252)', async () => {
  for (const [text, title, repeat] of [['Lezione ogni lunedì da Mario', 'Lezione da Mario', 'FREQ=WEEKLY;BYDAY=MO'],
    ['Affitto il 15 di ogni mese da Mario', 'Affitto da Mario', 'FREQ=MONTHLY;BYMONTHDAY=15'], ['Lezione ogni lunedì da domani', 'Lezione', 'FREQ=WEEKLY;BYDAY=MO']]) {
    const r = await call('anna', '/api/v1/tasks', 'POST', { text });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    assert.deepEqual([r.json.task.title, r.json.task.repeat], [title, repeat], text);
  }
});

test('API v1: text, proiezione e filtro usano tutti e soli i promemoria personali', async () => {
  const { task } = await api('anna', '/tasks', 'POST', {
    project_id: 'letture-casa', text: 'ogni giorno alle 15 prova !30m prima !20m',
  });
  const righe = () => db.raw.prepare('SELECT * FROM reminders WHERE task_id = ? AND deleted = 0').all(task.id);
  assert.deepEqual([task.remind, task.remind_offset], ['notify', 30]);
  assert.deepEqual(righe().map((r) => r.at ? 'istante' : r.offset_min).sort(), [0, 30, 'istante']);
  assert.equal((await api('bruno', '/tasks/' + task.id)).task.remind, 'none');
  const filter = '/tasks?project_id=letture-casa&filter=promemoria';
  assert.ok((await api('anna', filter)).tasks.some((t) => t.id === task.id));
  assert.ok(!(await api('bruno', filter)).tasks.some((t) => t.id === task.id));
  await api('bruno', '/tasks/' + task.id, 'PATCH', { remind: 'alarm', remind_offset: 10 });
  const rev = () => db.raw.prepare('SELECT rev FROM tasks WHERE id = ?').get(task.id).rev;
  const before = rev();
  await api('anna', '/tasks/' + task.id, 'PATCH', { remind: 'none' });
  assert.equal(rev(), before);
  assert.deepEqual(righe().filter((r) => r.user_id === anna).map((r) => r.at ? 'istante' : r.offset_min).sort(), [0, 'istante']);
  assert.deepEqual(righe().filter((r) => r.user_id === bruno).map((r) => [r.type, r.offset_min]), [['alarm', 10]]);
});

test('API v1: conta anche l’istante preciso e segnala il limite', async () => {
  const { task } = await api('bruno', '/tasks', 'POST', { text: 'ogni giorno alle 15 prova !20m', remind: 'none' });
  assert.equal(task.remind, 'none');
  assert.ok((await api('bruno', '/tasks?filter=promemoria')).tasks.some((t) => t.id === task.id));
  const before = () => db.raw.prepare('SELECT COUNT(*) AS n FROM tasks WHERE deleted = 0').get().n;
  const insert = db.raw.prepare('INSERT INTO reminders (id, task_id, user_id, type, offset_min, updated_at, rev) VALUES (?, ?, ?, ?, ?, 1, 1)');
  for (let i = 0; i < 697; i++) insert.run('prova-limite-' + i, task.id, bruno, 'notify', i);
  const taskCount = before();
  const r = await call('bruno', '/api/v1/tasks', 'POST', { text: 'domani alle 15 oltre il limite !30m prima' });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /al massimo 700/);
  assert.equal(before(), taskCount);
  assert.equal(db.raw.prepare('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND deleted = 0').get(bruno).n, 699);
  insert.run('prova-limite-697', task.id, bruno, 'notify', 698);
  const plain = (await api('bruno', '/tasks', 'POST', { title: 'Senza' })).task;
  const patch = await call('bruno', '/api/v1/tasks/' + plain.id, 'PATCH', { remind: 'alarm', title: 'Titolo da annullare' });
  assert.equal(patch.status, 400);
  assert.match(patch.json.error, /al massimo 700/);
  assert.deepEqual((await api('bruno', '/tasks/' + plain.id)).task, plain);
});

test('una richiesta che scrive più righe le scrive tutte o nessuna, e gli avvisi partono solo se è andata', async () => {
  const padre = (await api('anna', '/tasks', 'POST', { title: 'Padre' })).task;
  const figlio = (await api('anna', '/tasks', 'POST', { title: 'Figlio', parent_id: padre.id })).task;
  const stati = () => [padre.id, figlio.id].map((id) => { const t = db.raw.prepare('SELECT status, deleted FROM tasks WHERE id = ?').get(id); return `${t.status}/${t.deleted}`; });
  const vera = db.applyChanges, errori = console.error;
  console.error = () => {};
  try {
    for (const [p, method, body] of [['/done', 'POST', {}], ['', 'PATCH', { status: 'done' }], ['', 'DELETE']]) {
      let n = 0;
      db.applyChanges = (...a) => { if (++n === 2) throw new Error('disco pieno'); return vera(...a); };
      assert.equal((await call('anna', `/api/v1/tasks/${padre.id}${p}`, method, body)).status, 500);
      assert.deepEqual([method, n, ...stati()], [method, 2, 'todo/0', 'todo/0']);
    }
  } finally { db.applyChanges = vera; console.error = errori; }
  await api('anna', `/tasks/${padre.id}/done`, 'POST', {});
  assert.deepEqual(stati(), ['done/0', 'done/0']);
});

test('API v1: la regola della Sezione determina l’Avviso di serie dopo la data', async () => {
  const section = db.createSection(anna, { project_id: 'letture-casa', name: 'Avvisi', config: { rules: { due: 'tomorrow', remind: 'alarm' } } });
  const result = await call('anna', '/api/v1/tasks', 'POST', { text: 'dopodomani alle 15 prova !30m prima', section_id: section.id });
  assert.equal(result.status, 201, JSON.stringify(result.json));
  const { task } = result.json;
  const M = require('../public/js/model.js');
  assert.equal(task.due_date, M.addDays(M.today(), 2));
  assert.deepEqual(db.personalReminders(anna)(task.id).map((r) => [r.type, r.offset_min]).sort(), [['alarm', 0], ['notify', 30]]);
  const legacy = await call('anna', '/api/v1/tasks', 'POST', { title: 'Campi legacy', section_id: section.id, remind: 'alarm', remind_offset: 15 });
  assert.equal(legacy.status, 201);
  assert.equal(legacy.json.task.due_date, M.addDays(M.today(), 1));
  assert.deepEqual(db.personalReminders(anna)(legacy.json.task.id).map((r) => [r.type, r.offset_min]), [['alarm', 15]]);
});

test('API v1: un promemoria scritto all’ora del task prende il posto della regola, non dell’Avviso di serie né di remind', async () => {
  const section = db.createSection(anna, { project_id: 'letture-casa', name: 'Sveglia', config: { rules: { remind: 'alarm' } } });
  const crea = async (body) => {
    const { status, json } = await call('anna', '/api/v1/tasks', 'POST', { project_id: 'letture-casa', ...body });
    assert.equal(status, 201, JSON.stringify(json));
    return db.personalReminders(anna)(json.task.id).map((r) => [r.type, r.at ? 'istante' : r.offset_min]).sort();
  };
  const text = 'domani alle 15 prova !0m prima';
  const scritto = require('../public/js/parse.js').parse(text, {}).reminders;
  assert.deepEqual(scritto.map((r) => r.offset_min), [0]);
  assert.deepEqual(await crea({ text }), [['notify', 0]]);
  assert.deepEqual(await crea({ text, section_id: section.id }), [['notify', 0]]);
  assert.deepEqual(await crea({ text: 'domani alle 15 prova', section_id: section.id }), [['alarm', 0]]);
  assert.deepEqual(await crea({ text, remind: 'alarm', remind_offset: 10 }), [['alarm', 10], ['notify', 0]]);
  assert.deepEqual(await crea({ text, remind: 'alarm' }), [['alarm', 0], ['notify', 0]]);
});

test('PATCH Sezione: regola all’ora, campi espliciti, Nessuno, figlio e sola lettura', async () => {
  const pid = 'letture-casa', M = require('../public/js/model.js');
  const section = (name, remind) => db.createSection(anna, { project_id: pid, name, config: { rules: { remind } } }).id;
  const alarm = section('Sveglie', 'alarm'), none = section('Silenzio', 'none'), notify = section('Notifiche', 'notify');
  const { task } = await api('anna', '/tasks', 'POST', { project_id: pid, text: 'domani alle 15 prova !30m prima' });
  const url = '/api/v1/tasks/' + task.id;
  const rows = () => db.personalReminders(anna)(task.id).map((r) => [r.type, r.offset_min]).sort();
  assert.equal((await call('anna', url, 'PATCH', { section_id: alarm })).status, 200);
  assert.deepEqual(rows(), [['alarm', 0], ['notify', 30]]);
  assert.equal((await call('anna', url, 'PATCH', { section_id: notify, remind: 'alarm', remind_offset: 25 })).status, 200);
  assert.deepEqual(rows(), [['alarm', 0], ['alarm', 25]]);
  assert.equal((await call('anna', url, 'PATCH', { section_id: none })).status, 200);
  assert.deepEqual(rows(), [['alarm', 25]]);
  const child = (await api('anna', '/tasks', 'POST', { title: 'Figlio', parent_id: task.id, due_date: M.addDays(M.today(), 1), remind: 'none' })).task;
  assert.equal((await call('anna', '/api/v1/tasks/' + child.id, 'PATCH', { section_id: alarm })).status, 400);
  assert.deepEqual(db.personalReminders(anna)(child.id), []);
  db.shareProject(anna, pid, bruno, 'read');
  try {
    assert.equal((await call('bruno', url, 'PATCH', { section_id: alarm })).status, 403);
    assert.deepEqual(rows(), [['alarm', 25]]);
  } finally { db.shareProject(anna, pid, bruno, 'write'); }
});

test('PATCH: un avviso che cade con l’ora non conta per la regola, e uno richiesto uguale resta', async () => {
  const project = 'letture-casa', M = require('../public/js/model.js');
  const section = (rules) => db.createSection(anna, { project_id: project, name: JSON.stringify(rules), config: { rules } }).id;
  const due = { project_id: project, due_date: M.addDays(M.today(), 2), due_time: '15:00' };
  const dopo = async (before, body, giorno) => {
    const { task } = await api('anna', '/tasks', 'POST', { title: 'X', ...due, ...before });
    const { status, json } = await call('anna', '/api/v1/tasks/' + task.id, 'PATCH', body);
    assert.equal(status, 200, JSON.stringify(json));
    if (giorno) assert.equal(json.task.due_date, giorno);
    return db.personalReminders(anna)(task.id).map((r) => [r.type, r.offset_min]);
  };
  assert.deepEqual(await dopo({ remind: 'alarm' }, { section_id: section({ due: 'none', remind: 'alarm' }) }), [['alarm', 0]]);
  assert.deepEqual(await dopo({ remind: 'alarm' }, { section_id: section({ remind: 'alarm' }), due_time: null }), [['alarm', 0]]);
  assert.deepEqual(await dopo({ remind: 'notify' }, { due_time: null, remind: 'notify', remind_offset: 0 }), [['notify', 0]]);
  assert.deepEqual(await dopo({ remind: 'notify' }, { due_time: null }), []);
  for (const via of [{ due_date: null }, { due_date: null, due_time: null }, { section_id: section({ due: 'none' }) }]) {
    assert.deepEqual(await dopo({ remind: 'notify' }, { ...via, remind: 'notify', remind_offset: 0 }, M.today()), [['notify', 0]]);
  }
});

test('POST /tasks salva inizio e ora come arrivano, anche senza una data coerente', async () => {
  const { task } = await api('anna', '/tasks', 'POST', { title: 'Inizio', start_date: '2027-01-10', due_date: '2027-01-10' });
  assert.equal(task.start_date, '2027-01-10');
  assert.equal((await api('anna', '/tasks', 'POST', { title: 'Ora', due_time: '15:00' })).task.due_time, '15:00');
});

test('PATCH Sezione: a quota piena annulla anche lo spostamento', async () => {
  const section = db.createSection(anna, { project_id: 'letture-casa', name: 'Quota', config: { rules: { remind: 'alarm' } } });
  const { task } = await api('anna', '/tasks', 'POST', { title: 'Anticipo a quota piena', project_id: 'letture-casa', remind: 'notify', remind_offset: 30 });
  const count = db.raw.prepare('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ? AND deleted = 0').get(anna).n;
  const insert = db.raw.prepare('INSERT INTO reminders (id, task_id, user_id, type, offset_min, updated_at, rev) VALUES (?, ?, ?, ?, ?, 1, 1)');
  for (let i = count; i < 700; i++) insert.run('quota-sezione-' + i, task.id, anna, 'notify', i + 1);
  const url = '/api/v1/tasks/' + task.id;
  const prima = (await call('anna', url)).json.task;
  const r = await call('anna', url, 'PATCH', { section_id: section.id });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /al massimo 700/);
  assert.deepEqual((await call('anna', url)).json.task, prima);
});
