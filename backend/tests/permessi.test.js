// Chi può fare che cosa in un progetto condiviso (#245, #208): la tabella è scritta
// come dati, una voce per azione con il permesso minimo, e si prova riga per riga per
// ogni permesso e per ogni strada da cui arriva, dal sync e dalle API.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-permessi-'));
process.env.DB_PATH = path.join(dir, 'raptor.db');
process.env.SESSION_SECRET = 'x'.repeat(32);
process.env.CERT_PATH = path.join(dir, 'none.crt');
process.env.API_RATE_PER_MIN = '1000000';

const { app } = require('../server');
const db = require('../db');

let server, base, n = 0;
const u = {}; // ada e carla lavorano nel progetto, xeno è chi si prova
let X, K, SOLA; // la sessione di xeno, la sua chiave API e quella in sola lettura

const riga = (t, id) => db.raw.prepare(`SELECT * FROM ${t} WHERE id = ?`).get(id);
const id = (che) => `pe-${che}-${++n}`;
const manda = (chi, x) => db.applyChanges(chi, { tasks: [], projects: [], events: [], alarms: [], ...x });
const dopo = (t, i, patch) => { const r = riga(t, i); return { ...r, ...patch, updated_at: Math.max(Date.now(), r.updated_at + 1) }; };
const assegnati = (i) => JSON.parse(riga('tasks', i).assignees || '[]');
function chiama(testate) {
  return async (p, { method, body } = {}) => {
    const r = await fetch(base + p, { method: method || (body ? 'POST' : 'GET'), headers: { ...testate, ...(body && { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }) },
      body: Buffer.isBuffer(body) ? body : body && JSON.stringify(body) });
    const testo = await r.text();
    let json = null;
    try { json = JSON.parse(testo); } catch { /* un file */ }
    return { ok: r.ok, status: r.status, json };
  };
}
// Le scritture chiedono solo le novità: il primo sync intero serve a chi guarda che cosa vede.
let visto = 0;
const sync = async (x) => {
  const { json } = await X('/api/sync', { body: { since: x ? visto : 0, order: 1, rrule: 1, ...x } });
  visto = json.rev;
  return json;
};
const patch = (p, body) => K('/api/v1' + p, { method: 'PATCH', body });
const via = (p) => X(p, { method: 'DELETE' });

before(async () => {
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
  for (const nome of ['ada', 'carla', 'xeno']) u[nome] = db.createUser({ username: nome, password: 'password-lunga' }).id;
  const r = await fetch(base + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'xeno', password: 'password-lunga' }) });
  X = chiama({ Cookie: r.headers.get('set-cookie').split(';')[0] });
  K = chiama({ Authorization: 'Bearer ' + db.createApiKey(u.xeno, { name: 'prova', scope: 'write' }) });
  SOLA = chiama({ Authorization: 'Bearer ' + db.createApiKey(u.xeno, { name: 'letta', scope: 'read' }) });
});
after(() => { server.close(); server.closeAllConnections(); fs.rmSync(dir, { recursive: true, force: true }); });

// ── La tabella ───────────────────────────────────────────────
const NESSUNO = 0, LETTURA = 1, SCRITTURA = 2, ADMIN = 3, PROPRIETARIO = 4, MAI = 9;
// Ogni prova torna true se l'azione è riuscita. c: il progetto p e quello che contiene.
const TABELLA = [
  ['vedere', LETTURA, {
    'sync': async (c) => { const s = await sync(); return ['projects', 'tasks', 'events', 'sections'].every((k) => s[k].some((x) => x.id === c[k] && !x.deleted)); },
    'API: progetto': async (c) => (await K('/api/v1/projects')).json.projects.some((p) => p.id === c.projects),
    'API: task': async (c) => (await K(`/api/v1/tasks/${c.tasks}`)).ok,
    'API: sezione': async (c) => (await K(`/api/v1/sections/${c.sections}`)).ok,
    'commenti': async (c) => (await X(`/api/tasks/${c.tasks}/comments`)).json.comments.length > 0,
    'API: commenti': async (c) => (await K(`/api/v1/tasks/${c.tasks}/comments`)).ok,
    'allegati': async (c) => (await X(`/api/tasks/${c.tasks}/attachments`)).json.attachments.length > 0,
    'file': async (c) => (await X(`/api/attachments/${c.file}`)).ok,
    'storico': async (c) => (await X(`/api/tasks/${c.tasks}/activity`)).json.activity.length > 0,
    'persone': async (c) => (await X(`/api/projects/${c.projects}/members`)).ok,
  }],
  ['ricevere un task assegnato', LETTURA, {
    'sync': async (c) => { manda(u.ada, { tasks: [dopo('tasks', c.tasks, { assignees: [u.xeno] })] }); return assegnati(c.tasks).includes(u.xeno); },
  }],
  ['creare, modificare, completare, spostare ed eliminare task ed eventi di altri', SCRITTURA, {
    'sync: task nuovo': async (c) => { const t = id('task'); await sync({ tasks: [{ id: t, title: 'Nuovo', project_id: c.projects, updated_at: Date.now() }] }); return riga('tasks', t).project_id === c.projects; },
    'sync: evento nuovo': async (c) => { const e = id('event'); await sync({ events: [{ id: e, title: 'Nuovo', project_id: c.projects, start_date: '2027-01-10', updated_at: Date.now() }] }); return riga('events', e).project_id === c.projects; },
    'sync: titolo': async (c) => { await sync({ tasks: [dopo('tasks', c.tasks, { title: 'Cambiato' })] }); return riga('tasks', c.tasks).title === 'Cambiato'; },
    'sync: fatto': async (c) => { await sync({ tasks: [dopo('tasks', c.tasks, { status: 'done' })] }); return riga('tasks', c.tasks).status === 'done'; },
    'sync: spostato': async (c) => { const altro = suo(); await sync({ tasks: [dopo('tasks', c.tasks, { project_id: altro })] }); return riga('tasks', c.tasks).project_id === altro; },
    'sync: eliminato': async (c) => { await sync({ tasks: [dopo('tasks', c.tasks, { deleted: 1 })] }); return !!riga('tasks', c.tasks).deleted; },
    'sync: evento cambiato': async (c) => { await sync({ events: [dopo('events', c.events, { title: 'Cambiato' })] }); return riga('events', c.events).title === 'Cambiato'; },
    'sync: evento eliminato': async (c) => { await sync({ events: [dopo('events', c.events, { deleted: 1 })] }); return !!riga('events', c.events).deleted; },
    'API: task nuovo': async (c) => { const r = await K('/api/v1/tasks', { body: { title: 'Nuovo', project_id: c.projects } }); return r.json?.task?.project_id === c.projects; },
    'API: titolo': async (c) => (await patch(`/tasks/${c.tasks}`, { title: 'Cambiato' })).ok && riga('tasks', c.tasks).title === 'Cambiato',
    'API: fatto': async (c) => (await K(`/api/v1/tasks/${c.tasks}/done`, { body: {} })).ok && riga('tasks', c.tasks).status === 'done',
    'API: spostato': async (c) => { const altro = suo(); return (await patch(`/tasks/${c.tasks}`, { project_id: altro })).ok && riga('tasks', c.tasks).project_id === altro; },
    'API: eliminato': async (c) => (await K(`/api/v1/tasks/${c.tasks}`, { method: 'DELETE' })).ok && !!riga('tasks', c.tasks).deleted,
    'notifica: fatto': async (c) => (await X(`/api/tasks/${c.tasks}/done`, { body: {} })).ok && riga('tasks', c.tasks).status === 'done',
  }],
  ['assegnare a chi vede il progetto', SCRITTURA, {
    'sync': async (c) => { await sync({ tasks: [dopo('tasks', c.tasks, { assignees: [u.carla] })] }); return assegnati(c.tasks).includes(u.carla); },
    'API': async (c) => { await patch(`/tasks/${c.tasks}`, { assignees: [u.carla] }); return assegnati(c.tasks).includes(u.carla); },
  }],
  ['commentare; aggiungere e togliere allegati', SCRITTURA, {
    'commento': async (c) => (await X(`/api/tasks/${c.tasks}/comments`, { body: { body: 'Ciao' } })).ok,
    'API: commento': async (c) => (await K(`/api/v1/tasks/${c.tasks}/comments`, { body: { body: 'Ciao' } })).ok,
    'allegato': async (c) => (await X(`/api/tasks/${c.tasks}/attachments`, { body: Buffer.from('x') })).ok,
    'allegato tolto': async (c) => (await via(`/api/attachments/${c.file}`)).ok && !db.getAttachment(c.file),
  }],
  ['modificare ed eliminare un proprio commento', SCRITTURA, {
    'modifica': async (c) => (await X(`/api/comments/${c.mio}`, { method: 'PATCH', body: { body: 'Corretto' } })).ok && db.getComment(c.mio).body === 'Corretto',
    'elimina': async (c) => (await via(`/api/comments/${c.mio}`)).ok && !db.getComment(c.mio),
  }],
  ['modificare il commento di un altro', MAI, {
    'modifica': async (c) => (await X(`/api/comments/${c.altrui}`, { method: 'PATCH', body: { body: 'Corretto' } })).ok || db.getComment(c.altrui).body === 'Corretto',
  }],
  ['eliminare il commento di un altro', ADMIN, {
    'elimina': async (c) => (await via(`/api/comments/${c.altrui}`)).ok && !db.getComment(c.altrui),
  }],
  ['gestire le sezioni e le regole; cambiare vista e ordine comuni', SCRITTURA, {
    'sync: sezione nuova': async (c) => { const x = id('sect'); await sync({ sections: [{ id: x, name: 'Nuova', project_id: c.projects, position: 9, updated_at: Date.now() }] }); return riga('sections', x)?.project_id === c.projects; },
    'sync: regola': async (c) => { await sync({ sections: [dopo('sections', c.sections, { config: { rules: { priority: 1 } } })] }); return JSON.parse(riga('sections', c.sections).config).rules?.priority === 1; },
    'sync: sezione eliminata': async (c) => { await sync({ sections: [dopo('sections', c.sections, { deleted: 1 })] }); return !!riga('sections', c.sections).deleted; },
    'sync: vista': async (c) => { await sync({ projects: [dopo('projects', c.projects, { view: 'kanban' })] }); return riga('projects', c.projects).view === 'kanban'; },
    'sync: ordine': async (c) => { await sync({ tasks: [dopo('tasks', c.tasks, { position: 77 })] }); return riga('tasks', c.tasks).position === 77; },
    'API: sezione nuova': async (c) => (await K('/api/v1/sections', { body: { project_id: c.projects, name: 'Nuova' } })).ok,
    'API: regola': async (c) => (await patch(`/sections/${c.sections}`, { config: { rules: { priority: 1 } } })).ok,
    'API: sezione eliminata': async (c) => (await K(`/api/v1/sections/${c.sections}`, { method: 'DELETE' })).ok,
    'API: vista': async (c) => (await patch(`/projects/${c.projects}`, { view: 'kanban' })).ok && riga('projects', c.projects).view === 'kanban',
    'API: ordine': async (c) => (await patch(`/tasks/${c.tasks}`, { position: 77 })).ok && riga('tasks', c.tasks).position === 77,
  }],
  ['creare un sottoprogetto', SCRITTURA, {
    'sync': async (c) => { const p = id('proj'); await sync({ projects: [{ id: p, name: 'Sotto', parent_id: c.projects, updated_at: Date.now() }] }); return riga('projects', p).parent_id === c.projects; },
    'API': async (c) => (await K('/api/v1/projects', { body: { name: 'Sotto', parent_id: c.projects } })).ok,
  }],
  ['cambiare nome, colore, descrizione, stato, obiettivo e padre; archiviare e riprendere', ADMIN, {
    ...Object.fromEntries(Object.entries({ name: 'Cambiato', color: '#123456', description: 'Testo', status: 'pause', target_date: '2027-05-01', archived_at: 1700000000000 })
      .map(([k, v]) => ['sync: ' + k, async (c) => { await sync({ projects: [dopo('projects', c.projects, { [k]: v })] }); return riga('projects', c.projects)[k] === v; }])),
    'sync: ripreso': async (c) => { db.raw.prepare('UPDATE projects SET archived_at = 5 WHERE id = ?').run(c.projects); await sync({ projects: [dopo('projects', c.projects, { archived_at: null })] }); return !riga('projects', c.projects).archived_at; },
    'sync: padre': async (c) => { const altro = suo(); await sync({ projects: [dopo('projects', c.projects, { parent_id: altro })] }); return riga('projects', c.projects).parent_id === altro; },
    'API: nome': async (c) => (await patch(`/projects/${c.projects}`, { name: 'Cambiato' })).ok,
    'API: colore': async (c) => (await patch(`/projects/${c.projects}`, { color: '#123456' })).ok,
    'API: padre': async (c) => (await patch(`/projects/${c.projects}`, { parent_id: suo() })).ok,
  }],
  ['aggiungere e togliere persone e team, cambiare i permessi', ADMIN, {
    'aggiunge': async (c) => { db.unshareProject(c.projects, u.carla); return (await X(`/api/projects/${c.projects}/members`, { body: { username: 'carla', role: 'read' } })).ok && db.canAccessProject(u.carla, c.projects); },
    'cambia': async (c) => (await X(`/api/projects/${c.projects}/members/${u.carla}`, { method: 'PATCH', body: { role: 'admin' } })).ok && db.projectRight(u.carla, c.projects) === 3,
    'toglie': async (c) => (await via(`/api/projects/${c.projects}/members/${u.carla}`)).ok && !db.canAccessProject(u.carla, c.projects),
    'aggiunge un team': async (c) => (await X(`/api/projects/${c.projects}/teams`, { body: { teamId: c.squadra } })).ok,
    'toglie un team': async (c) => { db.shareProjectTeam(db.projectOwner(c.projects), c.projects, c.squadra); return (await via(`/api/projects/${c.projects}/teams/${c.squadra}`)).ok && !db.projectTeams(c.projects).some((t) => t.id === c.squadra); },
  }],
  ['link senza account e webhook', ADMIN, {
    'crea un link': async (c) => (await X(`/api/projects/${c.projects}/links`, { body: { name: 'Cliente' } })).ok,
    'vede i link': async (c) => (await X(`/api/projects/${c.projects}/links`)).ok,
    'crea un webhook': async (c) => (await X(`/api/projects/${c.projects}/webhooks`, { body: { url: 'https://hooks.example.com/x', events: ['task.created'] } })).ok,
    'vede i webhook': async (c) => (await X(`/api/projects/${c.projects}/webhooks`)).ok,
  }],
  ['mettere nel cestino, ripristinare ed eliminare il progetto', PROPRIETARIO, {
    'sync: cestino': async (c) => { await sync({ projects: [dopo('projects', c.projects, { trashed_at: 1700000000000 })] }); return !!riga('projects', c.projects).trashed_at; },
    'sync: ripristino': async (c) => { db.raw.prepare('UPDATE projects SET trashed_at = 5 WHERE id = ?').run(c.projects); await sync({ projects: [dopo('projects', c.projects, { trashed_at: null })] }); return !riga('projects', c.projects).trashed_at; },
    'sync: eliminato': async (c) => { await sync({ projects: [dopo('projects', c.projects, { deleted: 1 })] }); return !!riga('projects', c.projects).deleted; },
  }],
];

// ── Le strade: di persona, da un team, dal progetto padre, e sovrapposte ──
const team = (chi) => { const t = db.createTeam(u.ada, { name: id('team') }).id; if (chi) db.addTeamMember(t, chi); return t; };
const progetto = (chi, x = {}) => { const p = id('proj'); manda(chi, { projects: [{ id: p, name: 'Progetto', updated_at: Date.now(), ...x }] }); return p; };
// Un progetto di xeno dove ada vede: lì può portare anche i task di lei.
const suo = () => { const p = progetto(u.xeno); db.shareProject(u.xeno, p, u.ada, 'read'); return p; };
const STRADE = {
  'di persona': (ruolo) => { const p = progetto(u.ada); db.shareProject(u.ada, p, u.xeno, ruolo); return p; },
  'dal team': (ruolo) => { const p = progetto(u.ada); db.shareProjectTeam(u.ada, p, team(u.xeno), ruolo); return p; },
  'dal padre': (ruolo) => { const m = progetto(u.ada); db.shareProject(u.ada, m, u.xeno, ruolo); return progetto(u.ada, { parent_id: m }); },
  'dal team del padre': (ruolo) => { const m = progetto(u.ada); db.shareProjectTeam(u.ada, m, team(u.xeno), ruolo); return progetto(u.ada, { parent_id: m }); },
};
const CASI = [
  ['estraneo', NESSUNO, () => progetto(u.ada)],
  ...Object.entries({ read: LETTURA, write: SCRITTURA, admin: ADMIN }).flatMap(([ruolo, r]) => Object.entries(STRADE).map(([strada, crea]) => [`${ruolo} ${strada}`, r, () => crea(ruolo)])),
  ['sola lettura di persona, admin dal team: vale il più alto', ADMIN, () => { const p = STRADE['dal team']('admin'); db.shareProject(u.ada, p, u.xeno, 'read'); return p; }],
  ['scrittura dal padre, sola lettura di persona: vale il più alto', SCRITTURA, () => { const p = STRADE['dal padre']('write'); db.shareProject(u.ada, p, u.xeno, 'read'); return p; }],
  ['proprietario del padre, non del sottoprogetto', ADMIN, () => { const m = progetto(u.xeno); db.shareProject(u.xeno, m, u.ada, 'admin'); return progetto(u.ada, { parent_id: m }); }],
  ['proprietario', PROPRIETARIO, () => { const p = progetto(u.xeno); db.shareProject(u.xeno, p, u.ada, 'admin'); return p; }],
];
// Il contenuto lo mette ada; carla è un'altra persona del progetto. Si riparte ogni volta da
// un database quasi vuoto: con centinaia di progetti ogni lettura rallenta.
function prepara(crea) {
  db.raw.exec('DELETE FROM tasks; DELETE FROM events; DELETE FROM sections; DELETE FROM teams; DELETE FROM gone; DELETE FROM projects WHERE COALESCE(inbox_project, 0) = 0');
  const c = { projects: crea(), tasks: id('task'), events: id('event'), sections: id('sect') };
  db.shareProject(db.projectOwner(c.projects), c.projects, u.carla, 'write');
  manda(u.ada, { tasks: [{ id: c.tasks, title: 'Task', project_id: c.projects, updated_at: Date.now() }], events: [{ id: c.events, title: 'Evento', project_id: c.projects, start_date: '2027-01-10', updated_at: Date.now() }],
    sections: [{ id: c.sections, name: 'Sezione', project_id: c.projects, position: 1, updated_at: Date.now() }] });
  c.file = db.addAttachment(u.ada, c.tasks, { name: 'a.txt', mime: 'text/plain', data: Buffer.from('x') }).id;
  c.altrui = db.addComment(u.ada, c.tasks, 'Di Ada').id;
  c.mio = db.addComment(u.xeno, c.tasks, 'Di Xeno').id;
  c.squadra = db.createTeam(u.xeno, { name: id('team') }).id;
  return c;
}

for (const [caso, permesso, crea] of CASI) {
  test(`permessi: ${caso}`, async () => {
    const diversi = [];
    for (const [azione, minimo, prove] of TABELLA) {
      for (const [come, prova] of Object.entries(prove)) {
        const riuscita = await prova(prepara(crea));
        if (riuscita !== (permesso >= minimo)) diversi.push(`${azione} · ${come}: ${riuscita ? 'riesce' : 'non riesce'}`);
      }
    }
    assert.deepEqual(diversi, []);
  });
}

// «Lasciare il progetto» dipende dalla strada, non dal permesso: può solo chi è stato aggiunto di persona.
for (const [caso, , crea] of CASI) {
  const diPersona = / di persona/.test(caso), altre = / dal (team|padre)/.test(caso), dentro = caso !== 'estraneo';
  test(`lasciare il progetto: ${caso}`, async () => {
    const c = prepara(crea), prima = db.projectMembers(c.projects).length, r = await via(`/api/projects/${c.projects}/members/${u.xeno}`);
    assert.equal(r.status, dentro && !diPersona ? 409 : 200);
    assert.equal(!!r.json.left, !dentro || (diPersona && !altre));
    assert.equal(prima - db.projectMembers(c.projects).length, diPersona ? 1 : 0);
    assert.equal(db.canAccessProject(u.xeno, c.projects), dentro && !(diPersona && !altre));
  });
}

// ── I casi a parte ───────────────────────────────────────────
test('una chiave API in sola lettura non scrive, nemmeno nel proprio progetto', async () => {
  const c = prepara(CASI.at(-1)[2]);
  assert.ok((await SOLA(`/api/v1/tasks/${c.tasks}`)).ok);
  assert.equal((await SOLA(`/api/v1/tasks/${c.tasks}`, { method: 'PATCH', body: { title: 'No' } })).status, 403);
  assert.equal((await SOLA('/api/v1/tasks', { body: { title: 'No' } })).status, 403);
  assert.equal(riga('tasks', c.tasks).title, 'Task');
});

test('il task di un altro va solo dove anche il suo creatore vede, o nel proprio In arrivo', async () => {
  for (const manda1 of [(t, p) => sync({ tasks: [dopo('tasks', t, { project_id: p })] }), (t, p) => patch(`/tasks/${t}`, { project_id: p })]) {
    const c = prepara(() => STRADE['di persona']('write')), privato = progetto(u.xeno);
    await manda1(c.tasks, privato);
    assert.equal(riga('tasks', c.tasks).project_id, c.projects);
    const arrivo = db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(u.xeno).id;
    await manda1(c.tasks, arrivo);
    assert.deepEqual([riga('tasks', c.tasks).project_id, riga('tasks', c.tasks).user_id], [arrivo, u.xeno]);
  }
});

test('In arrivo non si condivide', async () => {
  await sync();
  const arrivo = db.raw.prepare('SELECT id FROM projects WHERE user_id = ? AND inbox_project = 1').get(u.xeno).id;
  assert.equal((await X(`/api/projects/${arrivo}/members`, { body: { username: 'ada' } })).status, 400);
  assert.equal((await X(`/api/projects/${arrivo}/links`, { body: { name: 'Cliente' } })).status, 400);
  assert.ok(!db.canAccessProject(u.ada, arrivo));
});

test('l’amministratore del server non vede i progetti a cui non è stato aggiunto, ma gestisce i team', async () => {
  const c = prepara(() => progetto(u.ada)), t = team(null);
  db.raw.prepare('UPDATE users SET is_admin = 1 WHERE id = ?').run(u.xeno);
  try {
    assert.equal((await X(`/api/projects/${c.projects}/members`)).status, 404);
    assert.ok(!(await sync()).projects.some((p) => p.id === c.projects));
    assert.ok((await X(`/api/teams/${t}/members`, { body: { username: 'carla' } })).ok);
  } finally { db.raw.prepare('UPDATE users SET is_admin = 0 WHERE id = ?').run(u.xeno); }
});

test('link senza account: si guarda o si scrive, e si spegne se chi l’ha creato perde Admin', async () => {
  const c = prepara(() => STRADE['di persona']('admin'));
  const crea = async (role) => { const r = await X(`/api/projects/${c.projects}/links`, { body: { name: 'Cliente', role } }); return chiama({ 'X-Link': r.json.url.split('#')[1] }); };
  const legge = await crea('read'), scrive = await crea('write');
  const azioni = (l) => [l('/api/link/tasks', { body: { title: 'Dal link' } }), l(`/api/link/tasks/${c.tasks}`, { method: 'PATCH', body: { title: 'Cambiato', status: 'done' } }), l(`/api/link/tasks/${c.tasks}/comments`, { body: { body: 'Ciao' } })];
  const esiti = async (l) => (await Promise.all(azioni(l))).map((r) => r.status);
  assert.equal((await legge('/api/link')).status, 200);
  assert.deepEqual(await esiti(legge), [403, 403, 403]);
  assert.deepEqual(await esiti(scrive), [200, 200, 200]);
  db.shareProject(u.ada, c.projects, u.xeno, 'write');
  assert.deepEqual([(await legge('/api/link')).status, (await scrive('/api/link')).status], [404, 404]);
});
