// Ha scritto le copie di questa cartella con il codice della versione 1 vera
// (commit 03ae74d, l'ultima con le colonne del Kanban). Non si rigenerano: i
// test devono leggere file nati prima delle sezioni.
//   node genera.js <cartella backend della versione 1>
const fs = require('fs'), os = require('os'), path = require('path'), vm = require('vm'), zlib = require('zlib');
const v1 = path.resolve(process.argv[2]), out = __dirname;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'raptor-v1-'));
Object.assign(process.env, { DB_PATH: path.join(dir, 'raptor.db'), SESSION_SECRET: 'x'.repeat(32), CERT_PATH: path.join(dir, 'none.crt'), API_RATE_PER_MIN: '100000' });
const { app } = require(v1 + '/server'), db = require(v1 + '/db'), B = require(v1 + '/public/js/backup.js');
const js = (n) => require(`${v1}/public/js/${n}.js`), src = fs.readFileSync(v1 + '/public/js/store.js', 'utf8');
if (B.FORMAT !== 1) throw new Error('Serve la versione 1');

const server = app.listen(0, async () => {
  const base = `http://127.0.0.1:${server.address().port}`;
  function device(userId) {
    const mem = new Map();
    if (userId) mem.set('raptor.server', JSON.stringify({ url: base, token: db.createDevice(userId, 'prova') }));
    const window = { RaptorModel: js('model'), RaptorPlan: js('plan'), RaptorActivity: js('activity'), RaptorNative: {}, dispatchEvent() {}, addEventListener() {} };
    vm.runInNewContext(src, { window, localStorage: { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) },
      navigator: { onLine: true }, document: { addEventListener() {} }, location: {}, console, queueMicrotask, Event, URLSearchParams, setTimeout: () => 0, clearTimeout() {}, setInterval() {}, fetch, AbortController, crypto });
    return Object.assign(window.RaptorStore, { mem });
  }
  const user = (username) => db.createUser({ username, password: 'password-di-prova' }).id;
  const anna = user('anna'), bea = user('bea');
  function fill(S, people) {
    const casa = S.saveProject({ name: 'Casa', color: '#112233', description: 'Lavori', status: 'run', target_date: '2027-01-31', board: { cols: [
      { id: 'todo', name: 'Da fare', status: 'todo' },
      { id: 'verifica', name: 'Verifica', status: 'doing', limit: 3, rules: { priority: 2, labels: { add: ['controllo'], remove: [] } } },
      { id: 'bea', name: 'A Bea', status: 'todo', pull: 'today', ...(people ? { rules: { assign: { to: people } } } : {}) },
      { id: 'done', name: 'Fatto', status: 'done', rules: { subsDone: true } }] } });
    const bagno = S.saveProject({ name: 'Bagno', parent_id: casa.id });
    const vecchio = S.saveProject({ name: 'Vecchio' });
    const serie = S.saveProject({ name: 'Di serie', board: { cols: [{ id: 'todo', name: 'Da fare', status: 'todo' }, { id: 'doing', name: 'In corso', status: 'doing' }, { id: 'done', name: 'Fatto', status: 'done' }] } });
    const a = S.saveTask({ title: 'Tinteggiare', notes: 'però «così»\n€', project_id: casa.id, due_date: '2026-12-20', due_time: '09:00', remind: 'notify', priority: 1, labels: ['casa', 'urgente'], col: 'verifica', status: 'doing', position: 5,
      place: { name: 'Ferramenta', lat: 45.1, lng: 9.2, radius: 300, on: 'leave' } });
    S.saveTask({ title: 'Comprare la vernice', parent_id: a.id, status: 'done' });
    S.saveTask({ title: 'Senza colonna', project_id: casa.id });
    S.saveTask({ title: 'Colonna che non c\'è più', project_id: casa.id, col: 'tolta', status: 'doing' });
    S.saveTask({ title: 'Colonna di un altro stato', project_id: casa.id, col: 'verifica', status: 'done' });
    S.saveTask({ title: 'Piastrelle', project_id: bagno.id, deps: [a.id], start_date: '2026-12-21', due_date: '2026-12-24', deadline: '2026-12-31', repeat: 'every:2:week', time_spent: 1500 });
    const sciolto = S.saveTask({ title: 'Senza progetto', col: 'doing', status: 'doing' });
    S.saveTask({ title: 'Sotto quello sciolto', parent_id: sciolto.id });
    S.saveTask({ title: 'Archiviato', project_id: vecchio.id });
    S.saveTask({ title: 'Nel progetto di serie', project_id: serie.id, col: 'doing', status: 'doing' });
    S.archiveProject(vecchio.id, true);
    S.saveEvent({ title: 'Idraulico', project_id: casa.id, location: 'Via Roma', start_date: '2026-12-22', start_time: '10:00', end_time: '11:30', repeat: 'weekly', skip: '2026-12-29', color: '#445566' });
    S.saveAlarm({ label: 'Sveglia', time: '06:45', days: '12345' });
    S.setPrefs((p) => { p.fav.push(casa.id); p.views[casa.id] = 'gantt'; p.closed.push(casa.id); });
    return { casa, a };
  }
  const local = { searches: ['#casa oggi'], places: [{ name: 'Casa', lat: 45, lng: 9, radius: 200 }] }, now = new Date(2026, 11, 19, 14, 5);
  const save = async (name, S) => {
    const copy = await B.exportAll(S, { local, now, version: '1' });
    if (!copy.complete) throw new Error('Copia incompleta: ' + name);
    fs.writeFileSync(path.join(out, name), Buffer.from(await copy.blob.arrayBuffer()));
  };

  const A = device(anna), x = fill(A);
  await A.syncAll();
  db.shareProject(anna, x.casa.id, bea, 'write');
  await A.syncAll();
  const board = JSON.parse(JSON.stringify(A.project(x.casa.id).board));
  board.cols.find((c) => c.id === 'bea').rules = { assign: { to: [bea, anna] } };
  A.saveProject({ id: x.casa.id, board });
  A.saveTask({ id: x.a.id, assignees: [anna, bea] });
  await A.syncAll();
  db.addComment(anna, x.a.id, 'Colore scelto: bianco');
  db.addComment(bea, x.a.id, 'Va bene');
  db.addAttachment(anna, x.a.id, { name: 'muro.bin', mime: 'application/octet-stream', data: Buffer.from(Array.from({ length: 3000 }, (_, i) => (i * 7) & 255)) });
  db.saveTemplate(anna, { name: 'Trasloco', board, tasks: [{ title: 'Scatole', col: 'verifica', status: 'doing' }] }, false);
  await save('server.zip', A);
  await db.raw.backup(path.join(dir, 'copia.db'));
  fs.writeFileSync(path.join(out, 'server.db.gz'), zlib.gzipSync(fs.readFileSync(path.join(dir, 'copia.db'))));

  const T = device();
  fill(T);
  await new Promise((r) => setImmediate(r));
  await save('telefono.zip', T);
  fs.writeFileSync(path.join(out, 'telefono.json'), T.mem.get('raptor.data.v1'));
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exit(0);
});
