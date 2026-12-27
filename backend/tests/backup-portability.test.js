const { test } = require('node:test');
const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const B = require('../public/js/backup.js');
const M = require('../public/js/model.js');
const Plan = require('../public/js/plan.js');
const Activity = require('../public/js/activity.js');
const store = fs.readFileSync(path.join(__dirname, '../public/js/store.js'), 'utf8');
const cwd = path.join(__dirname, '..');

async function backend(t, dir, role) {
  fs.mkdirSync(dir);
  const child = fork('-e', [`
    const { app } = require('./server');
    const db = require('./db');
    const role = process.argv[1];
    const user = (username) => db.createUser({ username, password: 'password-di-prova' }).id;
    if (role === 'target') { user('altro'); user('secondo'); }
    const owner = user('anna'), teammate = user('bea');
    const token = db.createDevice(owner, 'Test');
    const server = app.listen(0, '127.0.0.1', () => process.send({ url: 'http://127.0.0.1:' + server.address().port, token, owner, teammate }));
    process.on('message', ({ project, task }) => {
      db.shareProject(owner, project, teammate, 'write');
      if (task) db.addComment(teammate, task, 'Nota della collega');
      process.send({ done: true });
    });
  `, role], { cwd, env: { ...process.env, DB_PATH: path.join(dir,'raptor.db'), CERT_PATH: path.join(dir,'none.crt'), SESSION_SECRET: 'backup-portability-ephemeral' }, execArgv: [] });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const closed = once(child, 'exit');
      child.kill();
      await closed;
    }
  });
  const result = await Promise.race([
    once(child, 'message').then(([result]) => result),
    once(child, 'exit').then(([code]) => { throw new Error(`Server di prova terminato con codice ${code}`); }),
  ]);
  return { ...result, async share(project, task) {
    const reply = once(child, 'message');
    child.send({ project, task });
    assert.deepEqual((await reply)[0], { done: true });
  }};
}

function device(server) {
  const mem = new Map(server ? [['raptor.server', JSON.stringify({ url: server.url, token: server.token })]] : []);
  const localStorage = { getItem: (key) => mem.get(key) ?? null, setItem: (key, value) => mem.set(key, value), removeItem: (key) => mem.delete(key) };
  const window = { RaptorModel: M, RaptorPlan: Plan, RaptorActivity: Activity, RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
  vm.runInNewContext(store, { window, localStorage, navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams, setTimeout, clearTimeout, fetch, AbortController, crypto });
  return window.RaptorStore;
}

test('la copia viaggia fra due server indipendenti e rimappa le persone', { timeout: 10000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-portabilita-'));
  const [origin, target] = await Promise.all(['origin', 'target'].map((role) => backend(t, path.join(dir, role), role)));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.notEqual(origin.owner, target.owner);
  assert.notEqual(origin.teammate, target.teammate);

  const A = device(origin), T = device(target);
  const p = A.saveProject({ name: 'Casa' });
  const task = A.saveTask({ title: 'Tinteggiare 🦖', notes: 'Prima mano\nBianco', project_id: p.id });
  A.saveTask({ title: 'Sottotask', parent_id: task.id, status: 'done' });
  A.saveEvent({ title: 'Riunione', project_id: p.id, start_date: '2027-01-30' });
  A.saveAlarm({ label: 'Sveglia', time: '07:30', days: '15' });
  await A.syncAll();
  await origin.share(p.id, task.id);
  await A.syncAll();
  const section = A.saveSection({ project_id: p.id, name: 'Da fare', config: { rules: { assign: { to: [origin.owner, origin.teammate] } } } });
  A.saveTask({ id: task.id, section_id: section.id, assignees: [origin.owner, origin.teammate] });
  await A.syncAll();
  await A.api(`/api/tasks/${task.id}/comments`, { body: { body: 'Nota mia' } });
  const bytes = Buffer.from([0, 7, 42, 255, 0, 32, 127]);
  await A.fetchRaw(`/api/tasks/${task.id}/attachments`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Filename': 'test.bin' }, body: bytes });
  const archive = await B.exportAll(A);
  const doc = await B.read(archive.blob);

  // Un progetto nuovo è privato. Vengono preservate le assegnazioni di Anna.
  const result = await B.restore(T, doc);
  assert.deepEqual(result.failed, []);
  assert.deepEqual([...T.task(task.id).assignees], [target.owner]);
  assert.deepEqual([...T.section(section.id).config.rules.assign.to], [target.owner]);

  // Dopo avere ricreato la condivisione, la stessa copia riconosce Bea per nome.
  await target.share(p.id);
  assert.deepEqual((await B.restore(T, doc, { overwrite: true })).failed, []);
  assert.deepEqual([...T.task(task.id).assignees], [target.owner, target.teammate]);
  assert.deepEqual([...T.section(section.id).config.rules.assign.to], [target.owner, target.teammate]);

  const reexport = await B.read((await B.exportAll(device(target))).blob);
  const assigneeNames = (copy, values) => values.map((id) => copy.people.find((person) => person.id === id)?.username);
  for (const kind of B.KINDS) {
    const rows = (copy) => copy[kind].map(({ updated_at, ...row }) => {
      if (kind === 'tasks') row.assignees = assigneeNames(copy, row.assignees);
      const assign = row.config?.rules.assign;
      if (assign) row.config = { ...row.config, rules: { ...row.config.rules, assign: { ...assign, to: assigneeNames(copy, assign.to) } } };
      // In arrivo è uno per persona, con un id suo.
      if (row.inbox_project) { delete row.id; delete row.created_at; }
      return row;
    }).sort((a, b) => String(a.id).localeCompare(String(b.id)));
    assert.deepEqual(rows(reexport), rows(doc));
  }
  assert.equal(reexport.attachments.length, 1);
  const [attachment] = reexport.attachments;
  assert.equal(attachment.name, 'test.bin');
  assert.equal(attachment.created_at, doc.attachments[0].created_at);
  assert.deepEqual(Buffer.from(await (await attachment.file()).arrayBuffer()), bytes);
  const comments = new Map(reexport.comments.map((comment) => [comment.body, comment]));
  assert.equal(comments.size, 2);
  assert.equal(comments.get('Nota mia').user_id, target.owner);
  assert.equal(comments.get('Nota della collega').user_id, null);
  assert.equal(comments.get('Nota della collega').author, 'bea (dal backup)');
  for (const { body, created_at } of doc.comments) assert.equal(comments.get(body).created_at, created_at);
});

// Con il limite di richieste di serie. Quando si supera, il ripristino aspetta
// che il minuto finisca: i due casi girano insieme, ognuno col suo server.
test('molti allegati di fila, col limite di richieste di serie', { timeout: 150000, concurrency: true }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-limite-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(process.env.API_RATE_PER_MIN, undefined, 'preparazione: il limite è quello di serie');
  const real = globalThis.fetch, calls = [];
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = (url, opts) => { calls.push([String(url), Date.now()]); return real(url, opts); };
  // Nel secondo caso il limite cade sui modelli, non su un allegato.
  await Promise.all([[597, 0], [590, 20]].map(([files, models]) => t.test(`${files} allegati e ${models} modelli`, async (t) => {
    const target = await backend(t, path.join(dir, String(files)), 'target'), A = device(), T = device(target);
    const task = A.saveTask({ title: 'Con tanti file' }), doc = await B.read((await B.exportAll(A)).blob);
    doc.attachments = Array.from({ length: files }, (_, i) => ({ id: `allegato-${i}`, task_id: task.id, name: `${i}.txt`, mime: 'text/plain', size: 1, created_at: 1, file: async () => new Blob(['x']) }));
    doc.templates = Array.from({ length: models }, (_, i) => ({ name: `Modello ${i}`, tasks: [{ title: 'x' }] }));
    const r = await B.restore(T, doc);
    const at = calls.filter(([url]) => url.startsWith(target.url)).map(([, ms]) => ms), minute = at.filter((ms) => ms - at[0] < 60000).length;
    t.diagnostic(`${minute} richieste nel primo minuto`);
    assert.ok(minute > 600, `${minute} richieste: il limite non è stato raggiunto, la prova non vale`);
    assert.deepEqual([r.attachments, r.failed], [files, []]);
    assert.equal((await T.api('/api/templates')).templates.filter((x) => x.mine).length, models);
  })));
});
