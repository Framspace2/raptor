const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const F = require('../public/js/filtri.js');

const context = {
  now: new Date(2026, 11, 20, 12), me: 1,
  projects: [
    { id: 'm', name: 'Lavoro di oggi', members: 2, people: [{ id: 2, username: 'luca', name: 'Luca Verdi' }] },
    { id: 'f', name: 'Figlio', parent_id: 'm' },
  ],
  sections: [{ id: 's', name: 'Riunioni' }],
  // I promemoria di chi guarda: basta uno, anche a un istante preciso.
  reminders: (id) => (id === 'a' ? [{ at: '2026-12-20T09:00', offset_min: null }] : []),
};
const tasks = [
  { id: 'a', title: 'Latte', notes: 'fresco @casa', due_date: '2026-12-19', deadline: '2026-12-20', priority: 1, labels: ['Casa mia'], project_id: 'm', section_id: 's', status: 'doing', assignees: [2], assigned_by: 1, created_by: 2, created_at: new Date(2026, 11, 19, 9).valueOf() },
  { id: 'b', title: 'fatti', project_id: 'f', due_date: '2026-12-20', created_at: new Date(2026, 11, 20, 9).valueOf(), status: 'todo', parent_id: 'a' },
  { id: 'c', title: 'Fresco latte', deadline: '2026-12-21', status: 'done' },
  { id: 'd', title: 'Latte', deadline: '2026-12-21', status: 'todo' },
];
const find = (q, opts) => tasks.filter(F.compile(q, context, opts).predicate).map((t) => t.id);
test('G2: sintassi italiana, ricerca letterale, operatori e liste separate', () => {
  const cases = [
    ['latte fresco', ['a', 'c']], ['@casa', ['a']], ['fatti', ['c']], ['cerca: fatti', ['b']],
    ['scaduta & %casa*', ['a']], ['oggi | scaduta & p2', ['b']], ['(oggi | scaduta) & p1', ['a']],
    ['ieri & /Riunioni', ['a']], ['nessuna data & nessun orario & p4', ['d']], ['!/* & !assegnata', ['b', 'd']],
    ['#Lavoro\\ di\\ oggi', ['a']], ['##Lavoro\\ di\\ oggi', ['a', 'b']],
    ['data: 19 dic & scadenza: oggi', ['a']], ['data prima: oggi', ['a']], ['data dopo: ieri', ['b']],
    ['da fare: domani', ['d']], ['da fare prima di: domani', ['a', 'b']], ['7 giorni', ['b']], ['-3 giorni', ['a', 'b']],
    ['assegnata a: Luca', ['a']], ['assegnata a: altri & assegnata da: me', ['a']],
    ['aggiunta da: Luca\\ Verdi', ['a']], ['creata: oggi', ['b']], ['aggiunta prima di: oggi', ['a']],
    ['sotto-attività & nessuna etichetta', ['b']], ['in corso & promemoria & condivisa', ['a']],
    ['mostra tutto', ['a', 'b', 'c', 'd']], ['oggi domani', []],
  ];
  for (const [q, result] of cases) assert.deepEqual(find(q), result, q);
  assert.throws(() => F.compile('(oggi |', context, true), /Sintassi/);
  assert.deepEqual(find('(oggi |'), []);
  assert.equal(F.compile('latte fresco', context, true).query, 'cerca: latte\\ fresco');
  assert.deepEqual(F.compile('fatti, ieri', context).groups.map((test) => tasks.filter(test).map((t) => t.id)), [['c'], ['a']]);
  assert.deepEqual(find('%Casa\\ mia'), ['a']);
  // La forma salvata si rilegge sempre: altrimenti il server scarta il filtro e la copia non si legge più.
  for (const [q] of [...cases, ['latte\npane'], ['oggi\n| ieri'], ['a\tb  c'], ['100% (forse)'], ['latte\\'], ['c\\\nd'], ['è * vero!']]) {
    let saved;
    try { saved = F.compile(q, context, true).query; } catch { continue; }
    assert.equal(F.compile(saved, context, true).query, saved, q);
  }
  assert.deepEqual(find(F.compile('latte\nfresco', context, true).query), ['a']);
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-filtri-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
const { app } = require('../server');
const db = require('../db');
let server, url, owner, reader, ownerKey, readerKey;
before(async () => {
  owner = db.createUser({ username: 'owner', password: 'password-lunga' }).id;
  reader = db.createUser({ username: 'reader', password: 'password-lunga' }).id;
  ownerKey = db.createApiKey(owner, { scope: 'write' });
  readerKey = db.createApiKey(reader, { scope: 'write' });
  await new Promise((resolve) => { server = app.listen(0, resolve); });
  url = 'http://127.0.0.1:' + server.address().port + '/api/v1';
});
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });
async function api(suffix, { method = 'GET', body, token = ownerKey } = {}) {
  const response = await fetch(url + suffix, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json() };
}

test('G2: CRUD, validazione, sync privato e cancellazione incrementale', async () => {
  assert.equal((await api('/filters', { method: 'POST', body: { name: 'Rotto', query: 'oggi &' } })).status, 400);
  const created = await api('/filters', { method: 'POST', body: { name: 'Spesa', query: 'latte', color: '#008800', favorite: true, description: 'Prima', position: 9 } });
  assert.equal(created.status, 201);
  const f = created.json.filter, endpoint = '/filters/' + f.id, cursor = db.changesSince(owner).rev;
  assert.equal(f.query, 'cerca: latte');
  assert.deepEqual((await api('/filters')).json.filters, [f]);
  assert.deepEqual((await api('/filters', { token: readerKey })).json.filters, []);
  for (const method of ['GET', 'PATCH', 'DELETE']) assert.equal((await api(endpoint, { token: readerKey, method })).status, 404);
  assert.equal(db.applyChanges(reader, { filters: [{ ...f, name: 'intruso', updated_at: f.updated_at + 1 }] }), 0);
  assert.equal(db.applyChanges(owner, { filters: [{ ...f, description: 'Secondo dispositivo', updated_at: f.updated_at + 1 }] }), 1);
  assert.equal(db.changesSince(owner, cursor).filters[0].description, 'Secondo dispositivo');
  assert.deepEqual(db.changesSince(reader, cursor).filters, []);
  const patched = await api(endpoint, { method: 'PATCH', body: { position: 2, favorite: false } });
  assert.deepEqual([patched.json.filter.position, patched.json.filter.favorite, patched.json.filter.color], [2, 0, '#008800']);
  assert.equal((await api(endpoint, { method: 'DELETE' })).status, 200);
  assert.equal(db.changesSince(owner, cursor).filters[0].deleted, 1);
  assert.deepEqual((await api('/filters')).json.filters, []);
});

test('G2: attribuzione del server, assegnazione e trasferimento in In arrivo', () => {
  const project_id = 'filtri-condiviso', id = 'task-condiviso-g2', updated_at = Date.now();
  db.applyChanges(owner, { projects: [{ id: project_id, name: 'Condiviso', updated_at }] });
  db.shareProject(owner, project_id, reader, 'write');
  db.applyChanges(owner, { tasks: [{ id, project_id, title: 'Originale', created_by: reader, assigned_by: reader, updated_at }] });
  const first = db.getTask(owner, id);
  assert.deepEqual([first.created_by, first.assigned_by], [owner, null]);
  db.applyChanges(reader, { tasks: [{ ...first, assignees: [owner], created_by: reader, assigned_by: owner, updated_at: updated_at + 1 }] });
  const snapshot = db.changesSince(reader).tasks.find((t) => t.id === id);
  assert.deepEqual([snapshot.created_by, snapshot.assigned_by, snapshot.creator_name, snapshot.assigner_name], [owner, reader, 'owner', 'reader']);
  db.applyChanges(owner, { tasks: [{ ...first, _base: first, title: 'Aggiornato da app vecchia', updated_at: updated_at + 2 }] });
  assert.equal(db.getTask(owner, id).assigned_by, reader);
  db.applyChanges(reader, { tasks: [{ ...snapshot, project_id: null, updated_at: updated_at + 10 }] });
  const moved = db.getTask(reader, id);
  assert.deepEqual([moved.created_by, moved.assigned_by], [owner, null]);
});

test('G2: cancellare l’unico assegnato pubblica una revisione senza assegnante', () => {
  const recipient = db.createUser({ username: 'recipient', password: 'password-lunga' }).id;
  const project_id = 'filtri-delete-project', id = 'filtri-delete-assignee', updated_at = Date.now();
  db.applyChanges(owner, { projects: [{ id: project_id, name: 'Progetto assegnato', updated_at }] });
  db.shareProject(owner, project_id, recipient, 'write');
  db.applyChanges(owner, { tasks: [{ id, project_id, title: 'Task assegnato', assignees: [recipient], updated_at }] });
  const since = db.changesSince(owner).rev;
  assert.equal(db.getTask(owner, id).assigned_by, owner);
  db.deleteUser(recipient);
  const update = db.changesSince(owner, since).tasks.find((t) => t.id === id);
  assert.deepEqual([update.assignees, update.assigned_by], [[], null]);
});

test('G2: recuperare un task da un progetto eliminato azzera l’assegnante', () => {
  const project_id = 'filtri-old-deleted-project', id = 'filtri-orphan-task', updated_at = Date.now();
  db.applyChanges(owner, { projects: [{ id: project_id, name: 'Progetto vecchio', updated_at }] });
  db.shareProject(owner, project_id, reader, 'write');
  db.applyChanges(owner, { tasks: [{ id, project_id, title: 'Rimasto orfano', assignees: [reader], updated_at }] });
  assert.equal(db.getTask(owner, id).assigned_by, owner);
  db.raw.prepare('UPDATE projects SET deleted = 1 WHERE id = ?').run(project_id);
  const since = db.changesSince(owner).rev;
  db.repairOrphans();
  const recovered = db.changesSince(owner, since).tasks.find((t) => t.id === id);
  assert.notEqual(recovered.project_id, project_id);
  assert.deepEqual([recovered.assignees, recovered.assigned_by], [[], null]);
});
