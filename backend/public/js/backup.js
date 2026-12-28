// La copia dei propri dati: un solo file .zip da scaricare e da rileggere.
//
//   raptor.json     tutto quello che si ripristina (vedi FORMAT e SCHEMA)
//   registro.json   registro delle attività e storico dei task: solo da leggere
//   allegati/<id>/  i file allegati
//
// Il file lo fa e lo legge il dispositivo, così funziona anche nell'app senza
// server. Al server si chiedono solo commenti, allegati e modelli, che stanno
// lì. Formato e regole del ripristino: docs/adr/0005-backup-utente.md.
// Condiviso da browser, app Android e test (Node).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = node ? factory(require('./model.js'), require('./board.js'), require('./plan.js'), require('./templates.js'), require('./filtri.js'))
    : factory(root.RaptorModel, root.RaptorBoard, root.RaptorPlan, root.RaptorTemplates, root.RaptorFiltri);
  if (node) module.exports = m;
  else root.RaptorBackup = m;
})(typeof self !== 'undefined' ? self : this, function (M, Board, Plan, Templates, Filtri) {
  // Versione del formato. Cambia quando un Raptor che conosce solo quella
  // prima leggerebbe male il file; chi la alza converte anche i file vecchi.
  //   1  colonne del Kanban in projects.board e tasks.col, task senza progetto
  //   2  sezioni, In arrivo, ordine manuale e stati compressi
  //   3  ricorrenze come RRULE, con dal completamento, passo e frase
  //   4  durata e unità
  //   5  filtri personali
  //   6  tutti i promemoria personali
  const FORMAT = 6;
  // Nell'ordine in cui servono: una sezione sta in un progetto, un task in entrambi.
  const KINDS = ['projects', 'sections', 'tasks', 'events', 'alarms', 'filters'];
  const DAMAGED = 'Il file è rovinato o incompleto: non è stato cambiato nulla';
  const NOT_OURS = 'Questo file non è una copia di Raptor';
  const REPACKED = 'Questo archivio è stato ricompresso in un modo che non si può leggere: usa il file originale esportato da Raptor';
  const UNREADABLE = 'Il file non si legge più: controlla che sia ancora al suo posto e sceglilo di nuovo';
  // Un archivio di pochi MB può dichiararne, o contenerne, migliaia: oltre questo
  // non si apre. Una copia vera, anche ricompressa, resta molto sotto.
  const maxExpanded = (size) => Math.max(256 * 2 ** 20, 20 * size);
  const fail = (msg, code = null) => Object.assign(new Error(msg), { code });
  // unchanged: non si è ancora scritto nulla, e il messaggio basta da solo.
  const early = (msg) => Object.assign(fail(msg), { unchanged: true });

  // ── I campi del file ────────────────────────────────────────
  // Ogni campo con la sua pulizia: vale quando si scrive e quando si rilegge
  // (un file modificato a mano non deve portare valori strani nell'app). Una
  // colonna nuova del DB va aggiunta qui: un test controlla che non manchi.
  const { isId } = M;
  const id = (v) => (isId(v) ? v : null);
  // I limiti ai testi sono del server. Senza server un testo più lungo resta
  // intero (whole), nel file e quando si rilegge: si accorcia solo per il server.
  // Il tetto serve solo per un file alterato: più grande, il server rifiuterebbe ogni invio.
  const text = (max) => (v, row, whole) => (v == null ? '' : String(v)).slice(0, whole ? 5e5 : max);
  const num = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : 0);
  const stamp = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  const int = (min, max, def = 0) => (v) => { const n = stamp(v); return n === null ? def : Math.max(min, Math.min(max, n)); };
  const one = (list, def) => (v) => (list.includes(v) ? v : def);
  const date = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
  const color = (def) => (v) => (/^#[0-9a-fA-F]{6}$/.test(v || '') ? v : def);
  // I campi della ricorrenza, dalla regola condivisa: i valori dei formati 1 e 2
  // si convertono come fa la migrazione, quelli degli eventi col giorno d'inizio.
  const ruleFields = (dateKey, keys) => Object.fromEntries(keys.map((k) => [k, (v, row) => M.settleRepeat(row, dateKey === 'start_date' ? date(row[dateKey]) : null)[k]]));
  const durationFields = Object.fromEntries(M.DURATION_FIELDS.map((k) => [k, (v, row) => M.settleDuration(row)[k]]));
  const array = (v) => { if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } } return Array.isArray(v) ? v : []; };
  const days = (max) => (v) => [...new Set(String(v || '').split(',').map(date).filter(Boolean))].sort().slice(-max).join(',') || null;
  function place(v, row, whole) {
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
    if (!v || typeof v !== 'object' || v.lat == null || v.lng == null) return null;
    const lat = Number(v.lat), lng = Number(v.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    // L'app locale non impone un limite al nome dei luoghi.
    const name = (typeof v.name === 'string' && (whole ? v.name : v.name.slice(0, 80))) || 'Luogo';
    return { name, lat, lng, radius: int(50, 5000, 200)(v.radius), on: v.on === 'leave' ? 'leave' : 'arrive' };
  }
  const REMIND = one(['none', 'notify', 'alarm'], 'none');
  // Una fine prima dell'inizio non si tiene, come in cleanEvent (db.js).
  const endDate = (v, row) => (date(v) && date(v) > row.start_date ? v : null);
  const endTime = (v, row) => (time(v) && time(row.start_time) && (endDate(row.end_date, row) || v >= row.start_time) ? v : null);
  const SCHEMA = {
    projects: {
      parent_id: id, name: text(120), color: color('#2f6f9f'), position: num, inbox_project: (v) => (v ? 1 : 0), description: (...v) => text(4000)(...v) || null,
      status: one(['plan', 'run', 'pause', 'done'], null), target_date: date, view: one(M.PROJECT_VIEWS, null), archived_at: stamp, trashed_at: stamp,
    },
    sections: {
      project_id: id, name: (v) => M.sectionName(v) || 'Sezione', position: num, archived: (v) => (v ? 1 : 0), archived_at: (v, row) => (row.archived ? stamp(v) : null),
      config: (v) => { if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = null; } } return M.cleanSectionConfig(v); }, created_at: stamp,
    },
    tasks: {
      project_id: id, section_id: id, parent_id: id, title: text(500), notes: text(20000), status: one(['todo', 'doing', 'done'], 'todo'), position: num,
      due_date: date, due_time: time, start_date: date, deadline: date, ...durationFields, deps: (v, row) => Plan.clean(v, row.id),
      assignees: (v) => [...new Set(array(v).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20),
      labels: (v) => array(v).slice(0, 1000).filter((x) => typeof x === 'string').map((x) => x.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40))
        .filter((x, i, all) => x && all.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === i).slice(0, 20),
      ...ruleFields('due_date', M.REPEAT_FIELDS), priority: int(0, 3), time_spent: int(0, 10 ** 8), place,
      remind: REMIND, remind_offset: int(0, 43200), remind_at: stamp, reminded_at: stamp, completed_at: stamp, last_done_at: stamp, created_at: stamp,
    },
    reminders: {
      task_id: id, type: one(['notify', 'alarm'], null),
      offset_min: (v) => stamp(v) === null ? null : int(0, 43200)(v),
      at: (v) => M.isLocalTime(v) ? v : null,
      notified_at: (v) => M.isLocalTime(v) ? v : null,
      snoozed_to: stamp,
    },
    events: {
      project_id: id, title: text(500), notes: text(20000), location: text(300), start_date: date, start_time: time, end_date: endDate, end_time: endTime,
      ...ruleFields('start_date', ['repeat', 'repeat_step', 'repeat_text']), color: color(null), remind: REMIND, remind_offset: int(0, 43200), skip: days(500), created_at: stamp,
      // Gli invitati senza le risposte: quelle le ridà il calendario collegato (ADR 0020).
      // Il calendario non c'è: rimesso, farebbe ripartire gli inviti.
      busy: (v) => (v === false || v === 0 ? 0 : 1), meeting_url: (v) => (M.isWebUrl(v) ? v : null),
      attendees: (v) => M.guestsOf({ attendees: M.cleanAttendees(v) }).map(({ email, name, optional }) => ({ email, ...(name && { name }), ...(optional && { optional }) })),
    },
    filters: {
      name: text(120), query: text(1000), color: color('#2f6f9f'), description: text(1000),
      favorite: (v) => v ? 1 : 0, position: num,
    },
    alarms: {
      label: text(200), time: (v) => time(v) || '07:00', days: (v) => [...new Set(String(v || '').replace(/[^1-7]/g, ''))].sort().join(''), date, skip: days(100),
      enabled: (v) => (v === false || v === 0 ? 0 : 1), snooze: int(1, 60, 10), created_at: stamp,
    },
  };
  // Stati che cambiano da soli: non rendono «diverso» un elemento.
  // La data di nascita di una sezione nata da una colonna (formato 1) non c'è.
  const QUIET = new Set(['reminded_at', 'last_done_at']);
  const quiet = (kind, k) => QUIET.has(k) || (kind === 'sections' && k === 'created_at');
  function pick(kind, row, whole = false) {
    const out = { id: row.id };
    for (const [k, clean] of Object.entries(SCHEMA[kind])) out[k] = clean(row[k], row, whole);
    out.updated_at = stamp(row.updated_at) || 0;
    return out;
  }
  // L'ordine delle chiavi non conta (place e config arrivano da fonti diverse).
  const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const own = (o, k) => (k && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

  // ── Dal formato 1 al 2 ──────────────────────────────────────
  // Le colonne del Kanban diventano sezioni con le regole della migrazione
  // (M.sectionsFromBoard, ADR 0003): vale per i file vecchi e per i dati di un
  // server che le sezioni non le conosce ancora. L'id si ricava da progetto e
  // colonna, così lo stesso file dà sempre le stesse sezioni.
  const { colPrefix, colSectionId } = M;
  // rows: { projects, sections, tasks } già puliti; boards: id progetto →
  // board; cols: id task → colonna. Un progetto che ha già sezioni resta com'è.
  function fromBoards(rows, boards, cols) {
    const have = new Set(rows.sections.map((x) => x.project_id)), tasks = new Map();
    for (const t of rows.tasks) if (boards.has(t.project_id)) { if (!tasks.has(t.project_id)) tasks.set(t.project_id, []); tasks.get(t.project_id).push(t); }
    for (const [pid, raw] of boards) {
      const board = Board.clean(raw);
      if (!board || have.has(pid)) continue;
      const list = tasks.get(pid) || [], r = M.sectionsFromBoard(board, list.map((t) => ({ ...t, col: cols.get(t.id) })));
      const ids = r.sections.map((_, i) => colSectionId(pid, board.cols[i].id));
      r.sections.forEach((x, i) => rows.sections.push(pick('sections', { ...x, id: ids[i], project_id: pid })));
      for (const t of list) if (r.assign.has(t.id)) t.section_id = ids[r.assign.get(t.id)];
    }
  }
  // Una copia fatta prima di projects.view (#106): la vista in cui la persona
  // vedeva i suoi progetti, o Kanban se le sezioni erano colonne. Le stesse
  // regole della migrazione. Vuota: non lo dice, e resta quella di adesso.
  // old: id dei progetti senza il campo view; se c'è, anche vuoto, vale quello.
  function fromPrefs(rows, prefs, old) {
    const cols = new Set(rows.sections.filter((x) => x.project_id && x.id.startsWith(colPrefix(x.project_id))).map((x) => x.project_id));
    for (const p of rows.projects) if (old.has(p.id) && !p.theirs) p.view = SCHEMA.projects.view(own(prefs?.views || {}, p.id)) || (cols.has(p.id) ? 'kanban' : null);
  }
  // Le regole dell'albero dentro il file: niente giri, quattro livelli, i
  // sottotask nel progetto della radice, una sezione solo sulle radici e del
  // loro progetto. Una copia fatta da Raptor le rispetta già; una vecchia, o
  // ritoccata a mano, forse no.
  function settle(rows) {
    const byId = new Map(rows.tasks.map((t) => [t.id, t]));
    for (const f of M.repairTree(rows.tasks)) byId.get(f.id).parent_id = f.parent_id;
    const home = new Map(rows.sections.map((x) => [x.id, x]));
    const kids = M.childIndex(rows.tasks);
    for (const root of rows.tasks.filter((t) => !byId.has(t.parent_id))) for (const f of M.treeFixes(root, null, kids)) Object.assign(byId.get(f.id), f);
    for (const t of rows.tasks) t.section_id = M.settleSection(t, byId.has(t.parent_id), (x) => home.get(x));
    return rows;
  }

  // ── Il file .zip ────────────────────────────────────────────
  // Si scrive senza comprimere: funziona anche nelle WebView vecchie e foto e
  // PDF sono già compressi. Si leggono anche gli archivi rifatti con un altro
  // programma, che di solito comprime.
  const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crcOf = (c, b) => { for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return c; };
  async function crc32(blob) {
    let c = 0xffffffff;
    for (let at = 0; at < blob.size; at += 1 << 20) c = crcOf(c, new Uint8Array(await blob.slice(at, at + (1 << 20)).arrayBuffer()));
    return (c ^ 0xffffffff) >>> 0;
  }
  // files: [{ name, data: Blob | string }] → Blob
  async function pack(files, when = new Date()) {
    const dosTime = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
    const dosDate = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
    const parts = [], central = [];
    let offset = 0;
    for (const f of files) {
      const data = f.data instanceof Blob ? f.data : new Blob([f.data]);
      const name = new TextEncoder().encode(f.name);
      const crc = await crc32(data);
      const common = (v, at) => { // i campi uguali nelle due intestazioni
        v.setUint16(at, 20, true); v.setUint16(at + 2, 0x0800, true); v.setUint16(at + 6, dosTime, true); v.setUint16(at + 8, dosDate, true);
        v.setUint32(at + 10, crc, true); v.setUint32(at + 14, data.size, true); v.setUint32(at + 18, data.size, true); v.setUint16(at + 22, name.length, true);
      };
      const local = new DataView(new ArrayBuffer(30)), cen = new DataView(new ArrayBuffer(46));
      local.setUint32(0, 0x04034b50, true); common(local, 4);
      cen.setUint32(0, 0x02014b50, true); cen.setUint16(4, 20, true); common(cen, 6); cen.setUint32(42, offset, true);
      parts.push(local.buffer, name, data);
      central.push(cen.buffer, name);
      offset += 30 + name.length + data.size;
    }
    const dir = new Blob(central), end = new DataView(new ArrayBuffer(22));
    // Oltre questi limiti servirebbe il formato zip64.
    if (files.length > 65000 || offset + dir.size > 0xfffffff0) throw fail('I dati superano i 4 GB: esporta senza allegati');
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, dir.size, true); end.setUint32(16, offset, true);
    return new Blob([...parts, dir, end.buffer], { type: 'application/zip' });
  }
  // Spostato, cambiato o tolto dopo averlo scelto: il browser lo dice in inglese.
  const readable = async (fn) => {
    try { return await fn(); } catch (e) { throw ['NotReadableError', 'NotFoundError'].includes(e?.name) ? fail(UNREADABLE) : e; }
  };
  // Espande contando i byte veri, e si ferma appena superano quelli dichiarati.
  async function inflate(data, size) {
    let stream;
    // Le WebView vecchie non hanno DecompressionStream, o non conoscono deflate-raw.
    try { stream = new DecompressionStream('deflate-raw'); } catch { throw fail(REPACKED); }
    const reader = data.stream().pipeThrough(stream).getReader(), parts = [];
    for (let n = 0; ;) {
      let r;
      try { r = await reader.read(); } catch (e) { throw e?.name === 'NotReadableError' ? e : fail(DAMAGED); }
      if (r.done) return new Blob(parts);
      n += r.value.length;
      if (n > size) { reader.cancel().catch(() => {}); throw fail(DAMAGED); }
      parts.push(r.value);
    }
  }
  // Blob → Map nome → funzione che legge il file (e controlla che sia integro).
  const unpack = (blob) => readable(() => entries(blob));
  async function entries(blob) {
    const view = async (from, size) => {
      if (from < 0 || from + size > blob.size) throw fail(DAMAGED);
      return new DataView(await blob.slice(from, from + size).arrayBuffer());
    };
    const first = blob.size >= 4 ? (await view(0, 4)).getUint32(0, true) : 0;
    if (first !== 0x04034b50) throw fail(NOT_OURS);
    const tailSize = Math.min(blob.size, 22 + 65535), tail = await view(blob.size - tailSize, tailSize);
    let e = tailSize - 22;
    while (e >= 0 && tail.getUint32(e, true) !== 0x06054b50) e--;
    if (e < 0) throw fail(DAMAGED);
    const count = tail.getUint16(e + 10, true);
    // Il valore più alto rimanda ai campi dello zip64, che qui non si legge.
    if (count === 0xffff || [12, 16].some((x) => tail.getUint32(e + x, true) === 0xffffffff)) throw fail(REPACKED);
    const dir = await view(tail.getUint32(e + 16, true), tail.getUint32(e + 12, true));
    const out = new Map();
    let expanded = 0;
    for (let n = 0, p = 0; n < count; n++) {
      if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== 0x02014b50) throw fail(DAMAGED);
      const locked = dir.getUint16(p + 8, true) & 1, method = dir.getUint16(p + 10, true), crc = dir.getUint32(p + 16, true), packed = dir.getUint32(p + 20, true), size = dir.getUint32(p + 24, true);
      const nameLen = dir.getUint16(p + 28, true), at = dir.getUint32(p + 42, true);
      if (p + 46 + nameLen > dir.byteLength) throw fail(DAMAGED);
      if ([packed, size, at].includes(0xffffffff)) throw fail(REPACKED);
      const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, nameLen));
      p += 46 + nameLen + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
      if (name.endsWith('/')) continue; // una cartella
      expanded += size;
      if (expanded > maxExpanded(blob.size)) throw fail('Il contenuto del file è troppo grande: non è stato cambiato nulla');
      out.set(name, () => readable(async () => {
        const head = await view(at, 30);
        if (head.getUint32(0, true) !== 0x04034b50) throw fail(DAMAGED);
        const from = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        if (from + packed > blob.size) throw fail(DAMAGED);
        let data = blob.slice(from, from + packed);
        if (locked || (method !== 0 && method !== 8)) throw fail(REPACKED);
        if (method === 8) data = await inflate(data, size);
        if (data.size !== size || await crc32(data) !== crc) throw fail(DAMAGED);
        return data;
      }));
    }
    // Estratto in una cartella e ricompresso con lei: si toglie il suo nome.
    const inside = out.has('raptor.json') ? null : [...out.keys()].find((x) => /^[^/]+\/raptor\.json$/.test(x));
    if (!inside) return out;
    const folder = inside.slice(0, -'raptor.json'.length);
    return new Map([...out].filter(([x]) => x.startsWith(folder)).map(([x, get]) => [x.slice(folder.length), get]));
  }

  // ── Esportare ───────────────────────────────────────────────
  const pad = (n) => String(n).padStart(2, '0');
  // Si taglia per caratteri interi: mezza emoji non si può scrivere in UTF-8.
  const safeName = (n) => (Array.from(String(n || '')).slice(0, 120).map((c) => (/^[\ud800-\udfff]$/.test(c) ? '_' : c)).join('').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_') || 'file');
  const entryOf = (a) => `allegati/${a.id}/${safeName(a.name)}`;
  const alive = (rows) => Object.values(rows || {}).filter((r) => r && !r.deleted && isId(r.id));
  // Ordine e stati di chi guarda (data.collapsed e simili), solo per quello
  // che è nella copia.
  function exportPersonal(data, rows) {
    const has = Object.fromEntries(KINDS.map((k) => [k, new Set(rows[k].map((r) => r.id))]));
    const states = (from, kind) => Object.entries(from || {}).filter(([x]) => has[kind].has(x)).map(([x, v]) => ({ id: x, collapsed: v.collapsed ? 1 : 0 }));
    return {
      collapsed: states(data.collapsed, 'tasks'), section_collapsed: states(data.sectionCollapsed, 'sections'),
      task_order: Object.entries(data.taskOrder || {}).map(([k, v]) => { const i = k.indexOf(':'); return { scope: k.slice(0, i), task_id: k.slice(i + 1), position: v.position, day: v.day ?? null }; }).filter((x) => has.tasks.has(x.task_id)),
      view_sort: Object.entries(data.viewSort || {}).map(([key, v]) => ({ key, mode: v.mode })).filter(({ key }) => { const [k, x] = key.split(':'); return !x || has[k === 'task' ? 'tasks' : 'projects'].has(x); }),
    };
  }
  // legacy: i dati arrivano da un server che ha ancora board e col. Quelli di
  // un telefono che non gli ha ancora parlato (since 0) sono già convertiti.
  function exportSnapshot(data, legacy) {
    const people = new Map();
    for (const p of alive(data.projects)) for (const u of p.people || []) people.set(u.id, { id: u.id, username: u.username, name: u.name });
    const rows = Object.fromEntries(KINDS.map((k) => [k, alive(data[k]).map((r) => pick(k, r, true))]));
    // Il mio permesso: rileggendo dice quali progetti erano di altri. Non è un
    // campo da ripristinare, quindi non sta in SCHEMA. owner: il nome utente del
    // proprietario; sul dispositivo è la prima delle persone (projectAudience).
    // Un sottoprogetto può essere di altri anche dove il mio ruolo è owner.
    for (const p of rows.projects) {
      const r = data.projects[p.id], first = r.people?.[0];
      p.role = r.theirs ? 'write' : r.role || 'owner';
      if (typeof r.theirs === 'string') p.owner = r.theirs;
      else if (first && first.name === r.owner) p.owner = first.username;
    }
    if (legacy) fromBoards(rows, new Map(alive(data.projects).filter((p) => p.board).map((p) => [p.id, p.board])), new Map(alive(data.tasks).map((t) => [t.id, t.col])));
    settle(rows);
    const taskIds = new Set(rows.tasks.map((t) => t.id));
    rows.reminders = alive(data.reminders)
      .filter((r) => (r.user_id == null || r.user_id === data.me) && taskIds.has(r.task_id))
      .map((r) => pick('reminders', r));
    if (legacy) {
      const have = new Set(Object.values(data.reminders || {}).filter((r) => r.user_id == null || r.user_id === data.me).map((r) => r.task_id));
      for (const t of rows.tasks) {
        const original = data.tasks[t.id];
        if (have.has(t.id) || !M.remindsMe(original, data.me ?? null, data.projects[original.project_id])) continue;
        const r = M.fromLegacy(t);
        if (r) rows.reminders.push(pick('reminders', { ...r, id: M.reminderId(t.id, data.me ?? 0), task_id: t.id, updated_at: t.updated_at }));
      }
    }
    return { rows, people, personal: exportPersonal(data, rows), prefs: JSON.parse(JSON.stringify(data.prefs || null)), rev: data.since || 0 };
  }
  // Molti allegati di fila superano le richieste al minuto ammesse: si aspetta.
  async function patient(fn, wait = 10000) {
    for (let n = 0; ; n++) {
      try { return await fn(); } catch (e) {
        if (e.status !== 429 || n >= 12) throw e;
        await new Promise((r) => setTimeout(r, wait));
      }
    }
  }
  // S: RaptorStore. local: luoghi salvati sul dispositivo.
  // extras false: senza quello che sta solo sul server (non raggiungibile, o
  // di una versione che non lo sa dare); il file lo dice.
  async function exportAll(S, { local = {}, extras = true, version = '', onStep = () => {}, now = new Date() } = {}) {
    let ex = { user: null, comments: [], attachments: [], templates: [], history: [] };
    const log = [], legacy = () => !S.manualSupported() && S.snapshot().since > 0;
    let data, phoneTemplates;
    const phoneModels = () => (S.localTemplates?.() || []).map((r) => r.data);
    if (S.hasServer() && extras) {
      onStep('Leggo i dati dal server…');
      for (let attempt = 0; ; attempt++) {
        await S.syncAll();
        // Congela le righe prima di leggere commenti e allegati. Una modifica
        // mentre si scaricano i file non deve cambiare le righe già esportate.
        const v = await view(S, true), local = S.snapshot();
        const reminders = { ...local.reminders, ...v.reminders };
        for (const [id, r] of Object.entries(local.reminders || {})) if (r.updated_at > (v.reminders[id]?.updated_at ?? 0)) reminders[id] = r;
        data = exportSnapshot({ ...local, ...newest(v, local), reminders, since: v.rev }, legacy());
        phoneTemplates = phoneModels();
        ex = await S.api('/api/backup?format=' + FORMAT + '&seen=' + data.rev, { timeout: 120000 });
        if (!ex.changed) break;
        if (attempt === 2) throw fail('I dati sul server sono cambiati durante la copia: riprova');
      }
      const here = new Set(data.rows.tasks.map((t) => t.id));
      for (const k of ['comments', 'attachments', 'history']) ex[k] = ex[k].filter((x) => here.has(x.task_id));
    } else data = exportSnapshot(S.snapshot(), legacy());
    const localModels = phoneTemplates || phoneModels();
    const templates = S.hasServer() ? Templates.missing([...ex.templates, ...localModels]) : localModels;
    if (!S.hasServer() || extras) {
      for (let before = null; ;) {
        const page = await S.activity({ before, limit: 5000 });
        log.push(...page);
        if (page.length < 5000) break;
        before = page[page.length - 1].id;
      }
    }
    if (ex.user) data.people.set(ex.user.id, ex.user);
    // Il server sa anche i nomi utente cambiati dopo l'ultima lettura.
    const owners = new Map((ex.owners || []).map((o) => [o.project_id, o]));
    for (const p of data.rows.projects) {
      const o = owners.get(p.id);
      if (o) { p.owner = o.username; data.people.set(o.id, { id: o.id, username: o.username, name: o.name }); }
    }
    const files = [], attachments = [], missing = [];
    for (const [i, a] of ex.attachments.entries()) {
      onStep(`Allegati: ${i + 1} di ${ex.attachments.length}`);
      let blob;
      try { blob = await patient(async () => (await S.fetchRaw('/api/attachments/' + encodeURIComponent(a.id), { cache: 'no-store' })).blob()); } catch (e) {
        // Sul server manca il file (non la rete): gli altri si salvano lo stesso.
        if (e.status !== 404) throw e;
      }
      if (!blob || blob.size !== a.size) {
        missing.push({ id: a.id, task_id: a.task_id, name: a.name });
        continue;
      }
      attachments.push({ id: a.id, task_id: a.task_id, name: a.name, mime: a.mime, size: blob.size, created_at: a.created_at });
      files.push({ name: entryOf(a), data: blob });
    }
    onStep('Preparo il file…');
    const day = M.ymd(now), hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const doc = {
      app: 'raptor', kind: 'backup', format: FORMAT, date: day, time: hm, version: version || ex.version || '', complete: !S.hasServer() || (extras && !missing.length), ...(missing.length && { missing }), user: ex.user, people: [...data.people.values()],
      ...data.rows, ...data.personal, prefs: data.prefs, comments: ex.comments, attachments, templates, places: local.places || [],
    };
    const blob = await pack([{ name: 'raptor.json', data: JSON.stringify(doc) }, { name: 'registro.json', data: JSON.stringify({ log, history: ex.history }) }, ...files], now);
    // Una copia che non si rilegge non serve: lo si scopre adesso.
    onStep('Controllo il file…');
    await read(blob);
    return { name: `raptor-${day}-${hm.replace(':', '')}.zip`, blob, missing: missing.map((a) => a.name), complete: doc.complete,
      counts: { ...Object.fromEntries(KINDS.map((k) => [k, doc[k].filter((r) => !r.inbox_project).length])), comments: doc.comments.length, attachments: attachments.length, templates: doc.templates.length } };
  }

  // ── Rileggere ───────────────────────────────────────────────
  // Controlla tutto il file prima di restituire qualcosa: se una parte è
  // rovinata non si ripristina nulla.
  async function read(blob) {
    const zip = await unpack(blob);
    if (!zip.has('raptor.json')) throw fail(NOT_OURS);
    const json = await (await zip.get('raptor.json')()).text();
    let raw;
    try { raw = JSON.parse(json); } catch { throw fail(DAMAGED); }
    if (!raw || raw.app !== 'raptor' || raw.kind !== 'backup') throw fail(NOT_OURS);
    if (!Number.isInteger(raw.format) || raw.format < 1) throw fail(DAMAGED);
    if (raw.format > FORMAT) throw fail('Questa copia viene da un Raptor più nuovo: aggiorna e riprova');
    const list = (k) => { if (!Array.isArray(raw[k])) throw fail(DAMAGED); return raw[k]; };
    const doc = { format: raw.format, date: date(raw.date), time: time(raw.time), complete: raw.complete !== false, prefs: raw.prefs && typeof raw.prefs === 'object' ? raw.prefs : null };
    // Gli allegati che chi ha fatto la copia non è riuscito a leggere: solo da mostrare.
    doc.missing = array(raw.missing).filter((a) => a && isId(a.id) && isId(a.task_id)).slice(0, 10000).map((a) => ({ id: a.id, task_id: a.task_id, name: text(200)(a.name) }));
    const person = (u) => (u && Number.isInteger(u.id) ? { id: u.id, username: text(64)(u.username), name: text(100)(u.name) } : null);
    doc.user = person(raw.user);
    doc.people = list('people').map(person).filter(Boolean);
    for (const k of KINDS) {
      const rows = new Map();
      if ((k !== 'sections' || raw.format > 1) && (k !== 'filters' || raw.format >= 5)) for (const r of list(k)) {
        if (!r || !isId(r.id) || (k === 'events' && !date(r.start_date))) throw fail(DAMAGED);
        const row = pick(k, r, true);
        // Copia fatta prima di questi campi: valgono quelli che l'evento ha qui.
        if (k === 'events' && !('busy' in r)) row.bare = true;
        // Era di altri, condiviso con chi ha fatto la copia: il nome utente del
        // proprietario, o 1 se il file non lo dice.
        if (k === 'projects' && (r.owner || (r.role && r.role !== 'owner'))) row.theirs = (typeof r.owner === 'string' && text(64)(r.owner)) || 1;
        if (k === 'filters') {
          if (!row.name.trim()) throw fail(DAMAGED);
          try {
            row.query = Filtri.compile(row.query, {}, true).query;
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error;
            throw fail(DAMAGED);
          }
          if (row.query.length > 1000) throw fail(DAMAGED);
        }
        rows.set(r.id, row);
      }
      doc[k] = [...rows.values()];
    }
    if (raw.format === 1) fromBoards(doc, new Map(raw.projects.filter((p) => p.board).map((p) => [p.id, p.board])), new Map(raw.tasks.map((t) => [t.id, t.col])));
    fromPrefs(doc, doc.prefs, new Set(raw.projects.filter((p) => !('view' in p)).map((p) => p.id)));
    settle(doc);
    doc.collapsed = array(raw.collapsed).filter((x) => isId(x?.id)).map((x) => ({ id: x.id, collapsed: x.collapsed ? 1 : 0 }));
    doc.section_collapsed = array(raw.section_collapsed).filter((x) => isId(x?.id)).map((x) => ({ id: x.id, collapsed: x.collapsed ? 1 : 0 }));
    doc.task_order = array(raw.task_order).filter((x) => M.ORDER_SCOPES.includes(x?.scope) && isId(x.task_id)).map((x) => ({ scope: x.scope, task_id: x.task_id, position: num(x.position), day: date(x.day) }));
    doc.view_sort = array(raw.view_sort).filter((x) => M.isViewKey(x?.key) && M.SORT_MODES.includes(x.mode)).map((x) => ({ key: x.key, mode: x.mode }));
    const taskIds = new Set(doc.tasks.map((t) => t.id));
    const child = (r) => { if (!r || !isId(r.id) || !taskIds.has(r.task_id)) throw fail(DAMAGED); return { id: r.id, task_id: r.task_id, created_at: stamp(r.created_at) || 0 }; };
    doc.reminders = [];
    if (raw.format >= 6) {
      const rows = new Map();
      for (const r of list('reminders')) {
        if (!r || !isId(r.id) || !taskIds.has(r.task_id)) throw fail(DAMAGED);
        const row = pick('reminders', r);
        if (!row.type || (row.at === null) === (row.offset_min === null)) throw fail(DAMAGED);
        rows.set(row.id, row);
      }
      doc.reminders = [...rows.values()];
    }
    doc.comments = list('comments').map((c) => ({ ...child(c), user_id: stamp(c.user_id), author: text(100)(c.author), body: text(5000)(c.body), updated_at: stamp(c.updated_at) || 0 }));
    if (zip.has('registro.json')) await zip.get('registro.json')();
    // Il file si trova dal suo id: il nome dentro lo zip può essere accorciato.
    const stored = new Map([...zip].map(([name, get]) => [name.split('/'), get]).filter(([p]) => p.length === 3 && p[0] === 'allegati').map(([p, get]) => [p[1], get]));
    doc.attachments = [];
    for (const a of list('attachments')) {
      const row = { ...child(a), name: text(200)(a.name), mime: text(120)(a.mime), size: stamp(a.size) };
      const file = stored.get(a.id);
      if (!file || (await file()).size !== row.size) throw fail(DAMAGED);
      doc.attachments.push({ ...row, file });
    }
    doc.templates = list('templates').map((t) => Templates.clean(t)).filter(Boolean);
    doc.places = list('places').map((p) => place(p, null, true)).filter(Boolean);
    return doc;
  }

  // ── Cosa cambierebbe ────────────────────────────────────────
  // Promemoria già passati: chi ripristina non va avvisato di nuovo.
  const alreadyRung = (row, now) => (row.remind_at && row.remind_at <= now && !row.reminded_at ? { reminded_at: now } : {});
  // Confronta la copia con i dati di adesso (cur: righe per id, anche
  // cancellate) e prepara le righe da scrivere, senza toccare nulla.
  //   ids        id della copia → id da usare qui (vedi /api/backup/check);
  //              null: non c'è un posto, l'elemento si salta e si conta
  //   people     id delle persone della copia → id qui (stesso nome utente);
  //              null senza server: gli assegnati restano quelli di adesso
  //   overwrite  gli elementi presenti e diversi tornano come nella copia
  //   peopleOf   progetto → chi lo vede, se si sa meglio di cur
  //   lacks      (tipo, id) → c'è sul server ma non su questo dispositivo: vi si
  //              rimette, e conta fra le aggiunte
  //   ahead      (tipo, id) → qui è più recente che sul server: con overwrite torna
  //              alla copia anche se il server è già uguale
  //   only       (tipo, id) → è in cur, ma il server non ce l'ha
  // others: quanti diversi stanno in un progetto con più persone.
  // Niente si elimina mai. Un progetto in sola lettura non si tocca.
  // In arrivo è uno solo per persona: quello della copia è quello di qui, e ci
  // vanno i task che nella copia non hanno progetto. Le sezioni nate da una
  // colonna durante la copia (si riconoscono dall'id) sono quelle che la
  // migrazione ha già creato qui, se nel progetto ce n'è una con lo stesso nome.
  function sameHere(doc, cur, ids) {
    const map = { ...ids }, matched = { projects: new Set(), sections: new Set() };
    const to = (x) => (x && Object.prototype.hasOwnProperty.call(map, x) ? map[x] : x);
    const box = alive(cur.projects).find((p) => p.inbox_project) || null, theirs = doc.projects.find((p) => p.inbox_project);
    if (box && theirs && theirs.id !== box.id) { map[theirs.id] = box.id; matched.projects.add(theirs.id); }
    const fromCols = doc.sections.filter((x) => x.id.startsWith(colPrefix(x.project_id)));
    if (fromCols.length) {
      const here = new Map();
      for (const x of M.sortSections(alive(cur.sections))) { if (!here.has(x.project_id)) here.set(x.project_id, []); here.get(x.project_id).push(x); }
      const mine = new Set(doc.sections.map((x) => to(x.id)));
      for (const x of fromCols) {
        const prev = own(cur.sections, to(x.id));
        if (prev && !prev.deleted) continue;
        const same = (here.get(to(x.project_id)) || []).find((y) => y.name === x.name && !mine.has(y.id));
        if (same) { mine.add(same.id); map[x.id] = same.id; matched.sections.add(x.id); }
      }
    }
    return { to, box, matched };
  }
  function plan(doc, cur, { ids = {}, absent = {}, people = null, me = null, overwrite = false, now = Date.now(), peopleOf = null, calendar = () => null, lacks = () => false, ahead = () => false, only = () => false } = {}) {
    doc = { ...Object.fromEntries(KINDS.map((k) => [k, []])), ...doc };
    const { to, box, matched } = sameHere(doc, cur, ids);
    // Quello che manca sul server, con gli id di qui: gli elementi ritrovati sopra ci sono.
    const gone = (kind, list) => new Set((list || []).filter((x) => !matched[kind]?.has(x)).map(to));
    const missing = Object.fromEntries(KINDS.map((k) => [k, gone(k, absent[k])]));
    const live = (kind, x) => { const r = own(cur[kind], x); return r && !r.deleted && !missing[kind].has(x) ? r : null; };
    const locked = (pid) => live('projects', pid)?.role === 'read';
    const stats = Object.fromEntries(KINDS.map((k) => [k, { add: 0, change: 0, same: 0, locked: 0 }]));
    let others = 0;
    const rows = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
    const inFile = Object.fromEntries(KINDS.map((k) => [k, new Set(doc[k].map((r) => to(r.id)))]));
    // Senza un posto: si salta, e chi lo cita resta senza quel legame.
    const blocked = (kind, r) => to(r.id) === null && !!(stats[kind].blocked = (stats[kind].blocked || 0) + 1);
    const exists = (kind, x) => !!x && (inFile[kind].has(x) || !!live(kind, x));
    // C'è ma non lo vedo (o non lo so): il legame con lui resta com'è. Salvo quello
    // che stava in un mio progetto della copia: torna con lui, sotto un altro id.
    const byId = new Map(doc.projects.map((p) => [p.id, p])), homeIn = Object.fromEntries(['sections', 'tasks', 'events'].map((k) => [k, new Map(doc[k].map((r) => [r.id, r.project_id]))]));
    const inMine = (pid) => { for (let p = byId.get(pid), n = 0; p && n < 10; p = byId.get(p.parent_id), n++) if (!p.theirs) return true; return false; };
    const unseen = (kind, x) => !!x && !inFile[kind].has(x) && !isRow(kind, own(cur[kind], x)) && !inMine(kind === 'projects' ? x : homeIn[kind]?.get(x));
    const keep = (kind, x) => (exists(kind, x) || unseen(kind, x) ? x : null);
    const ref = (kind, x) => { const y = x && to(x); return exists(kind, y) ? y : null; };

    const inBox = (pid) => !!box && pid === box.id; // In arrivo è solo mio: niente assegnati
    // Si assegna solo a chi vede il progetto (uno che torna, lo vedo io).
    const audience = (pid, list) => { const who = new Set(((peopleOf && peopleOf(pid)) || live('projects', pid)?.people || []).map((u) => u.id).concat(me || [])); return list.filter((u) => who.has(u)); };
    const assigneesHere = (pid, list) => [...new Set(audience(pid, list.map((u) => own(people, String(u)))))];
    function configHere(config, pid, prev) {
      const assign = config.rules.assign;
      if (!assign?.to.length) return config; // to: [] è una regola esplicita che toglie gli assegnati.
      const { assign: _, ...rules } = config.rules;
      if (people) {
        const to = inBox(pid) ? [] : assigneesHere(pid, assign.to);
        if (to.length) rules.assign = { ...assign, to };
      } else {
        const rule = prev && pick('sections', prev).config.rules.assign;
        if (rule) rules.assign = rule;
      }
      return { ...config, rules };
    }
    // La riga di adesso, senza i riferimenti a cose che non ci sono più: la
    // copia non li riporta, e da soli non sono una differenza.
    function current(kind, prev) {
      const was = pick(kind, prev, !people);
      if ('project_id' in was) was.project_id = keep('projects', was.project_id);
      if ('parent_id' in was) was.parent_id = keep(kind, was.parent_id);
      if (kind === 'tasks') { was.section_id = keep('sections', was.section_id); was.deps = [...was.deps.filter((d) => exists('tasks', d)), ...was.deps.filter((d) => unseen('tasks', d))]; if (people) was.assignees = audience(was.project_id, was.assignees); }
      return was;
    }

    function put(kind, row, isLocked) {
      if (people) row = { ...row, ...pick(kind, row) }; // i testi come li terrà il server
      const prev = live(kind, row.id), s = stats[kind];
      if (!prev && isLocked) { s.locked++; return; }
      if (!prev) { s.add++; rows[kind].set(row.id, { ...(kind === 'events' && { calendar: null }), ...row, ...alreadyRung(row, now), created_at: row.created_at || now, deleted: 0 }); return; }
      const was = current(kind, prev);
      if (!(overwrite && ahead(kind, row.id)) && Object.keys(SCHEMA[kind]).every((k) => quiet(kind, k) || canon(was[k]) === canon(row[k]))) { if (lacks(kind, row.id) && !isLocked) { s.add++; rows[kind].set(row.id, { ...prev }); } else s.same++; return; }
      if (isLocked) { s.locked++; return; }
      if (lacks(kind, row.id) && !overwrite) { s.add++; rows[kind].set(row.id, { ...prev }); return; }
      s.change++;
      if (((kind === 'projects' ? prev : live('projects', prev.project_id))?.people || []).length > 1) others++;
      if (overwrite) rows[kind].set(row.id, { ...prev, ...row, ...alreadyRung(row, now), created_at: prev.created_at || row.created_at || now });
    }

    // Le madri prima dei figli: il server mette un sottoprogetto solo dentro
    // un progetto che conosce già.
    const depth = (p) => { let n = 0; for (let x = byId.get(p.parent_id); x && n < 10; x = byId.get(x.parent_id)) n++; return n; };
    const projectNow = (x) => rows.projects.get(x) || live('projects', x);
    function validParent(p, parent) {
      const seen = new Set([p.id]);
      for (let x = parent; x;) {
        const up = projectNow(x);
        if (!up && unseen('projects', x)) return true;
        if (!up || seen.has(x) || seen.size >= 5 || (!p.trashed_at && up.trashed_at)) return false;
        seen.add(x);
        x = up.parent_id;
      }
      return true;
    }
    function keepSafeParent(row, prev) {
      // Sotto una madre in sola lettura resta solo chi sul server c'è già: gli altri li rifiuta.
      const there = only('projects', row.id) ? null : own(cur.projects, row.id)?.parent_id;
      const ok = (x) => validParent(row, x) && (x === there || !locked(x));
      if (ok(row.parent_id)) return;
      const current = prev?.parent_id || null;
      row.parent_id = ok(current) ? current : null;
    }
    for (const p of [...doc.projects].sort((a, b) => depth(a) - depth(b))) {
      if (blocked('projects', p)) continue;
      const pid = to(p.id), prev = live('projects', pid);
      // Di In arrivo cambiano solo colore e posto; se è uguale non è una riga da contare.
      if (p.inbox_project) {
        const now = box && pick('projects', box), row = now && { ...now, color: p.color, position: p.position, view: p.view || now.view };
        if (now && (canon(now) !== canon(row) || (overwrite && ahead('projects', box.id)))) put('projects', row, false);
        continue;
      }
      const mine = !prev || ((!prev.role || prev.role === 'owner') && !prev.owner);
      const row = { ...p, id: pid, parent_id: ref('projects', p.parent_id), view: p.view || SCHEMA.projects.view(prev?.view) };
      if (people) delete row.theirs; // col server lo dice lui
      if (prev && unseen('projects', prev.parent_id)) row.parent_id = prev.parent_id;
      // Dal cestino della copia torna nel cestino, con 30 giorni da oggi. Uno
      // che oggi è in uso non ci torna: si porterebbe via i task nati dopo.
      if (!mine || (prev && row.trashed_at)) row.trashed_at = stamp(prev.trashed_at);
      else if (row.trashed_at) row.trashed_at = now;
      keepSafeParent(row, prev);
      put('projects', row, !mine && !['admin', 'owner'].includes(prev.role));
    }
    // Anche la catena attraverso progetti già presenti può cambiare durante il ripristino.
    for (const [pid, p] of rows.projects) keepSafeParent(p, live('projects', pid));

    // Sta in un progetto (o sotto un task) che non vedo: resta dov'è, ma solo se
    // stava lì anche nella copia (c). Altrimenti i testi della copia arriverebbero
    // a chi non li ha mai visti.
    const stays = (prev, c) => !!prev && !!c && (unseen('projects', prev.project_id) ? c.project_id === prev.project_id : unseen('tasks', prev.parent_id) && c.parent_id === prev.parent_id);
    const inCopy = new Map(doc.tasks.map((t) => [to(t.id), t]));
    const sectionNow = (x) => rows.sections.get(x) || live('sections', x);
    for (const x of doc.sections) {
      if (blocked('sections', x)) continue;
      const sid = to(x.id), prev = live('sections', sid), pid = ref('projects', x.project_id);
      if (pid) put('sections', { ...x, id: sid, project_id: pid, config: configHere(x.config, pid, prev) }, locked(pid) || (!!prev && locked(prev.project_id)));
    }

    // Una sezione vale solo per un task radice del suo progetto.
    const sectionFor = (sid, pid, parent) => M.settleSection({ section_id: sid, project_id: pid }, !!parent, sectionNow);
    for (const t of doc.tasks) {
      if (blocked('tasks', t)) continue;
      const tid = to(t.id), prev = live('tasks', tid), stay = stays(prev, t), pid = stay ? prev.project_id || null : ref('projects', t.project_id) || box?.id || null;
      const parent_id = stay ? prev.parent_id || null : ref('tasks', t.parent_id);
      const section_id = stay ? keep('sections', pick('tasks', prev).section_id) : sectionFor(ref('sections', t.section_id), pid, parent_id);
      const assignees = !people ? pick('tasks', prev || { id: tid }).assignees : inBox(pid) ? [] : assigneesHere(pid, t.assignees);
      const legacy = doc.format >= 6 ? Object.fromEntries(M.LEGACY_REMIND.map((k) => [k, SCHEMA.tasks[k](prev?.[k])])) : {};
      put('tasks', { ...t, ...legacy, id: tid, project_id: pid, parent_id, section_id, deps: [...new Set([...t.deps.map((d) => ref('tasks', d)).filter(Boolean), ...(prev ? pick('tasks', prev).deps.filter((d) => unseen('tasks', d)) : [])])], assignees },
        locked(pid) || (!!prev && locked(prev.project_id)));
    }
    // Le regole dell'albero valgono anche quando il padre, o i figli già
    // presenti, nel frattempo sono stati spostati: un padre che non si può
    // modificare non prende sottotask, niente giri, quattro livelli, e tutto il
    // ramo sta nel progetto della radice.
    const taskNow = (x) => rows.tasks.get(x) || live('tasks', x);
    const still = (t) => stays(live('tasks', t.id), inCopy.get(t.id));
    if (rows.tasks.size) {
      for (const t of rows.tasks.values()) {
        if (still(t)) continue;
        const up = taskNow(t.parent_id);
        if (!up || locked(up.project_id) || unseen('projects', up.project_id)) t.parent_id = null;
      }
      const tree = new Map(alive(cur.tasks).filter((t) => !missing.tasks.has(t.id)).map((t) => [t.id, t]));
      for (const t of rows.tasks.values()) tree.set(t.id, t);
      const set = (x, fix) => {
        const t = tree.get(x);
        if (!t || locked(t.project_id)) return;
        const row = rows.tasks.has(x) ? Object.assign(t, fix) : { ...t, ...fix };
        rows.tasks.set(x, row); tree.set(x, row);
      };
      const rootOf = (t) => { for (let n = 0; n < 1000 && tree.get(t.parent_id); n++) t = tree.get(t.parent_id); return t; };
      const touched = (t) => { for (let n = 0; t && n < 1000; n++, t = tree.get(t.parent_id)) if (rows.tasks.has(t.id)) return true; return false; };
      for (const { id: x, parent_id } of M.repairTree([...tree.values()])) if (touched(tree.get(x))) set(x, { parent_id });
      const kids = M.childIndex([...tree.values()]);
      for (const root of new Set([...rows.tasks.values()].map(rootOf))) {
        for (const { id: x, project_id } of M.treeFixes(root, null, kids)) if (project_id !== undefined) set(x, { project_id });
      }
      for (const t of rows.tasks.values()) {
        if (still(t)) continue;
        t.section_id = sectionFor(t.section_id, t.project_id, t.parent_id);
        if (people) t.assignees = inBox(t.project_id) ? [] : audience(t.project_id, array(t.assignees));
      }
    }

    for (const { bare, ...e } of doc.events) {
      if (blocked('events', e)) continue;
      const eid = to(e.id), prev = live('events', eid), pid = stays(prev, e) ? prev.project_id : ref('projects', e.project_id);
      if (prev) {
        // Di una riunione di altri, o di un calendario in sola lettura, tornano solo i campi propri.
        const mine = current('events', prev), lock = M.eventLock(prev, calendar(prev.calendar));
        for (const k of Object.keys(SCHEMA.events)) if ((bare && ['busy', 'meeting_url', 'attendees'].includes(k)) || (lock && !M.LOCK_FIELDS[lock].includes(k))) e[k] = mine[k];
      }
      put('events', { ...e, id: eid, project_id: pid }, locked(pid) || (!!prev && locked(prev.project_id)));
    }
    for (const a of doc.alarms) if (!blocked('alarms', a)) put('alarms', { ...a, id: to(a.id) }, false);
    for (const f of doc.filters) if (!blocked('filters', f)) put('filters', { ...f, id: to(f.id) }, false);

    // Commenti e allegati vanno sui task che ci saranno e che posso modificare.
    const writable = (x) => { const t = taskNow(to(x)); return !!t && !locked(t.project_id); };
    const inTrash = (pid) => { for (let p = projectNow(pid), n = 0; p && n < 10; p = projectNow(p.parent_id), n++) if (p.trashed_at) return true; return false; };
    const trashed = [...rows.tasks.values()].filter((t) => !live('tasks', t.id) && inTrash(t.project_id)).length;
    return { rows: Object.fromEntries(KINDS.map((k) => [k, [...rows[k].values()]])), stats, writable, to, gone, projectNow, sectionNow, taskNow, others, trashed };
  }

  // Le preferenze si possono recuperare anche quando i progetti sono già presenti.
  function mergePrefs(current, from, { to, projectNow }, overwrite) {
    if (!from) return;
    const keys = ['fav', 'closed', 'nosubs'];
    const next = { ...Object.fromEntries(keys.map((k) => [k, [...current[k]]])), views: { ...current.views } };
    for (const k of keys) {
      const seen = new Set(next[k]);
      for (const x of array(from[k]).filter(isId).map(to)) if (projectNow(x)) seen.add(x);
      next[k] = [...seen];
    }
    for (const [x, v] of Object.entries(from.views || {})) {
      const pid = to(x);
      if (isId(x) && projectNow(pid) && M.isProjectView(v) && (overwrite || !own(next.views, pid))) next.views[pid] = v;
    }
    if (keys.some((k) => next[k].length !== current[k].length) || canon(next.views) !== canon(current.views)) return next;
  }

  // Ordine a mano, Automatico/Manuale e stati compressi: solo le voci che qui
  // mancano, o con overwrite anche quelle diverse. null se non c'è nulla.
  function mergePersonal(data, doc, { to, projectNow, sectionNow, taskNow }, overwrite) {
    const out = { collapsed: {}, sectionCollapsed: {}, taskOrder: {}, viewSort: {} };
    const add = (state, key, value) => {
      const now = own(data[state] || {}, key);
      if (now && (!overwrite || Object.keys(value).every((k) => (now[k] ?? null) === value[k]))) return;
      out[state][key] = value;
    };
    for (const x of doc.collapsed || []) if (taskNow(to(x.id))) add('collapsed', to(x.id), { collapsed: x.collapsed });
    for (const x of doc.section_collapsed || []) if (sectionNow(to(x.id))) add('sectionCollapsed', to(x.id), { collapsed: x.collapsed });
    for (const x of doc.task_order || []) if (taskNow(to(x.task_id))) add('taskOrder', `${x.scope}:${to(x.task_id)}`, { position: x.position, day: x.day });
    for (const x of doc.view_sort || []) {
      const [kind, of] = x.key.split(':');
      if (!of) add('viewSort', x.key, { mode: x.mode });
      else if ((kind === 'task' ? taskNow : projectNow)(to(of))) add('viewSort', `${kind}:${to(of)}`, { mode: x.mode });
    }
    return Object.values(out).some((m) => Object.keys(m).length) ? out : null;
  }

  function savedHere(doc, storage) {
    const local = {}, localCounts = { places: 0 }, localSkipped = { places: 0 };
    if (!storage) return { local, localCounts, localSkipped };
    const key = 'raptor.places', saved = array(storage.getItem(key)), next = [...saved];
    const seen = new Map(saved.map((value) => [value?.name, value]));
    for (const value of doc.places) {
      const current = seen.get(value.name);
      if (current) {
        // Stesso nome ma un altro posto: resta quello di qui.
        if (Number(current.lat) !== value.lat || Number(current.lng) !== value.lng) localSkipped.places++;
        continue;
      }
      if (next.length >= 30) { localSkipped.places++; continue; }
      next.push(value);
      seen.set(value.name, value);
    }
    if (next.length > saved.length) local[key] = JSON.stringify(next);
    localCounts.places = next.length - saved.length;
    return { local, localCounts, localSkipped };
  }

  // ── Ripristinare ────────────────────────────────────────────
  // check: allinea col server e dice cosa cambierebbe. Non scrive nulla.
  const OLD_SERVER = 'Il server è di una versione precedente: aggiornalo, poi ripristina';
  // fixed: id della copia → id con cui l'ha già scritto questo ripristino,
  // quando non è quello del controllo (vedi restore). Vale più di ids.
  async function ask(S, doc, fixed = {}) {
    const at = (x) => own(fixed, x) || x;
    const here = await S.api('/api/backup/check', { timeout: 120000, body: {
      format: FORMAT, user: doc.user, people: doc.people,
      projects: doc.projects.map((p) => (p.theirs ? [at(p.id), 0, p.theirs] : [at(p.id), 1])),
      sections: doc.sections.map((x) => [at(x.id), at(x.project_id)]),
      tasks: doc.tasks.map((t) => [at(t.id), at(t.project_id)]), events: doc.events.map((e) => [at(e.id), at(e.project_id)]),
      alarms: doc.alarms.map((a) => at(a.id)), filters: doc.filters.map((f) => at(f.id)),
      reminders: (doc.reminders || []).map((r) => [r.id, at(r.task_id)]),
      comments: doc.comments.map((c) => [c.id, at(c.task_id), c.updated_at]), attachments: doc.attachments.map((a) => [a.id, at(a.task_id)]),
    } });
    here.ids = { ...here.ids, ...fixed };
    for (const k of KINDS) {
      const used = doc[k].map((r) => (r.id in here.ids ? here.ids[r.id] : r.id)).filter(Boolean);
      if (new Set(used).size !== used.length) throw fail('Due elementi della copia finirebbero sullo stesso posto', 'twice');
    }
    return here;
  }
  // Una riga vera: gli avvisi di «non più visibile» hanno solo l'id.
  const isRow = (k, r) => !!r && (k === 'alarms' || !r.deleted || 'project_id' in r || 'color' in r || 'task_id' in r);
  const same = (k, a, b) => { const x = pick(k, a), y = pick(k, b); return Object.keys(SCHEMA[k]).every((f) => quiet(k, f) || canon(x[f]) === canon(y[f])); };
  // La più recente fra server (v) e dispositivo (l): un server rimesso a una sua
  // copia più vecchia ha meno di quello che c'è qui. Ruolo, persone e
  // proprietario li sa il server, ma non di un progetto che lì è eliminato.
  function newest(v, l) {
    const out = {};
    for (const k of KINDS) {
      out[k] = {};
      for (const id in l[k]) if (isRow(k, l[k][id])) out[k][id] = l[k][id];
      for (const id in v[k]) {
        const a = v[k][id], b = own(out[k], id);
        // Un server che non conosce le sezioni non dice dove sta un task: lo sa il dispositivo.
        if (!b || b.updated_at <= a.updated_at) out[k][id] = k === 'tasks' && b?.section_id && !('section_id' in a) && (a.project_id || null) === (b.project_id || null) ? { ...a, section_id: b.section_id }
          : k === 'projects' && b?.view && !a.deleted && !('view' in a) ? { ...a, view: b.view } : a; // né com'è la vista di un progetto
        else if (k === 'projects' && !a.deleted) out[k][id] = { ...b, role: a.role, people: a.people, owner: a.owner };
      }
    }
    // In un progetto che era mio e ora è di un altro (was), e il server non le mette
    // già lì: nel file ne stanno fuori, o ripristinandole le leggerebbe lui. Vale il
    // posto che hanno sul server se è solo mio, altrimenti nessuno.
    const there = (k, id) => { const s = own(v[k], id); return s && !s.deleted ? s : null; };
    const mine = (pid) => { const p = there('projects', pid); return !pid || (!!p && !p.owner && (!p.role || p.role === 'owner') && (p.people || []).length < 2); };
    for (const [k, f] of [['projects', 'parent_id'], ['sections', 'project_id'], ['tasks', 'project_id'], ['events', 'project_id']]) for (const id in out[k]) {
      const r = out[k][id], s = there(k, id);
      if (r.deleted || !own(l.projects, r[f])?.was || (s && s[f] === r[f])) continue;
      // Una sezione non sta fuori da un progetto.
      if (k === 'sections') { if (s) out[k][id] = s; else delete out[k][id]; continue; }
      out[k][id] = { ...r, [f]: (s && mine(s[f]) && s[f]) || null };
      // Un sottotask seguirebbe il padre.
      if (k === 'tasks' && r.parent_id && !mine(there(k, r.parent_id)?.project_id)) out[k][id].parent_id = null;
    }
    return out;
  }
  // Server (v) e dispositivo (l) a confronto, prima di guardare la copia.
  //   cur   le righe del server, più quelle che solo il dispositivo ha più nuove
  //   only  quali sono: il server le dà per assenti
  //   late  da rimandare al server, che è rimasto indietro
  //   kept  quante restano solo qui: il progetto era mio e ora è di un altro
  //         (was, vedi store.js), è in sola lettura, o era di un altro e non c'è più
  //   back  di queste, le più nuove di una riga della copia (per id della copia):
  //         tornano con lei, dove le mette lei
  //   ahead di late, quelle che il server ha più vecchie
  //   moves righe della copia rimaste solo qui, col loro id ora di un altro che non
  //         vedo: prendono quello che la copia avrà, { tipo: { vecchio: nuovo } }
  //   links lo stesso, anche per quelle che qui il nuovo id ce l'hanno già: chi le
  //         cita passa a quello
  //   here  le righe del dispositivo con quegli id
  function compare(v, phone, doc, ids) {
    const cur = {}, only = {}, late = {}, back = {}, ahead = {}, moves = {}, links = {}, l = {};
    let kept = 0;
    const gone = (k, id, r) => { const s = own(v[k], id); return !s || (!!s.deleted && s.updated_at < r.updated_at); };
    for (const k of KINDS) {
      moves[k] = {}; links[k] = {};
      for (const { id } of doc[k]) {
        const r = own(phone[k], id), to = own(ids, id);
        if (!to || to === id || !r || r.deleted || !gone(k, id, r)) continue;
        links[k][id] = to;
        if (!own(phone[k], to)) moves[k][id] = to;
      }
      l[k] = {};
      for (const id in phone[k]) { const to = own(moves[k], id); l[k][to || id] = to ? { ...phone[k][id], id: to } : phone[k][id]; }
    }
    const at = (k, x) => own(links[k], x) || x;
    const linked = (k, r) => ({ ...r, ...('project_id' in r && { project_id: at('projects', r.project_id) }), ...('parent_id' in r && { parent_id: at(k, r.parent_id) }), ...(r.section_id && { section_id: at('sections', r.section_id) }), ...(array(r.deps).length && { deps: array(r.deps).map((x) => at('tasks', x)) }) });
    const lost = (pid) => { for (let p = own(l.projects, pid), n = 0; p && n < 10; p = own(l.projects, p.parent_id), n++) if (p.was) return true; return false; };
    const can = (pid) => {
      const there = own(v.projects, pid), p = own(l.projects, pid);
      if (there && !there.deleted) return there.role !== 'read';
      // owner: la riga è di un altro, anche dove il mio ruolo è owner perché sta in un mio progetto.
      return !!p && !p.deleted && !p.theirs && !p.owner && (!p.role || p.role === 'owner');
    };
    for (const k of KINDS) {
      cur[k] = { ...v[k] }; only[k] = new Set(); late[k] = []; back[k] = new Map(); ahead[k] = new Set();
      const copy = new Map(doc[k].map((r) => [r.id in ids ? ids[r.id] : r.id, r]));
      for (const id in l[k]) {
        const s = own(v[k], id), c = copy.get(id);
        if (l[k][id].deleted) continue;
        const missing = gone(k, id, l[k][id]);
        if (missing ? c && c.updated_at >= l[k][id].updated_at : s.deleted || s.updated_at >= l[k][id].updated_at || same(k, l[k][id], s)) continue;
        // Il suo id è di un altro e quello nuovo qui c'è già: resta dov'è.
        if (missing && own(ids, id) && ids[id] !== id) { kept++; continue; }
        const r = l[k][id] = linked(k, l[k][id]);
        const pid = k === 'projects' ? id : r.project_id, stuck = !!pid && (lost(pid) || !can(pid));
        if (stuck && missing && c) { back[k].set(c.id, r); continue; }
        if (stuck) { kept++; continue; }
        late[k].push(r);
        if (missing) { cur[k][id] = r; only[k].add(id); } else ahead[k].add(id);
      }
    }
    return { cur, only, late, kept, back, ahead, links, here: l };
  }
  // Le righe come stanno sul server, a parte: i dati del dispositivo non si toccano.
  async function view(S, reminders = false) {
    const all = await S.api('/api/sync?since=0' + (reminders ? '&reminders=1' : ''), { timeout: 120000 }), out = { rev: all.rev };
    for (const k of [...KINDS, 'reminders']) {
      out[k] = Object.create(null);
      for (const r of all[k] || []) if (isRow(k, r)) out[k][r.id] = r;
    }
    return out;
  }
  async function check(S, doc, { storage } = {}) {
    let here = { ids: {}, people: null, me: null, comments: [], attachments: [], templates: [] }, bases, phone;
    if (S.hasServer()) {
      await S.syncAll();
      // Com'è il dispositivo adesso: quello che vi cambia da qui in poi è dell'utente.
      const snapshot = S.snapshot();
      phone = JSON.parse(JSON.stringify(Object.fromEntries([...KINDS, 'reminders'].map((k) => [k, snapshot[k]]))));
      // Prima le righe, poi il controllo degli id: letta dopo, la riga di un altro
      // arrivata nel mezzo sembrerebbe quella da cui sono partito.
      bases = await view(S);
      try {
        here = await ask(S, doc);
      } catch (e) {
        if (e.code === 'twice') throw early(`${e.message}: non è stato cambiato nulla`);
        throw e.status === 404 ? fail(OLD_SERVER, 'old') : e;
      }
      // Un server che non conosce le sezioni le scarterebbe in silenzio.
      if (here.format !== FORMAT) throw fail(OLD_SERVER, 'old');
    }
    const again = async (fixed) => { here = await ask(S, doc, fixed); };
    const preview = (overwrite, peopleOf) => {
      let p;
      if (bases) {
        const { cur, only, late, kept, back, ahead, links, here: mine } = compare(bases, phone, doc, here.ids);
        const absent = Object.fromEntries(KINDS.map((k) => [k, here.absent[k].filter((x) => !only[k].has(x in here.ids ? here.ids[x] : x))]));
        const lacks = (k, x) => { const r = own(mine[k], x); return !r || !!r.deleted; };
        const newer = (k, links) => (overwrite ? doc[k] : doc[k].map((c) => {
          const r = back[k].get(c.id);
          return r ? { ...pick(k, r), ...Object.fromEntries(links.map((f) => [f, c[f]])) } : c;
        }));
        const from = { ...doc, projects: newer('projects', ['id', 'parent_id', 'inbox_project', 'theirs']), sections: newer('sections', ['id', 'project_id', 'config']), tasks: newer('tasks', ['id', 'project_id', 'section_id', 'parent_id', 'deps', 'assignees']), events: newer('events', ['id', 'project_id']) };
        p = plan(from, cur, { ...here, absent, overwrite, peopleOf, calendar: S.calendar, lacks, ahead: (k, x) => ahead[k].has(x), only: (k, x) => only[k].has(x) });
        p.links = links;
        // Regole delle sezioni cambiate qui dopo la copia: tornano quelle della copia.
        p.configs = overwrite ? 0 : doc.sections.filter((c) => { const r = back.sections.get(c.id); return r && canon(pick('sections', r).config) !== canon(c.config); }).length;
        const written = new Set(KINDS.flatMap((k) => p.rows[k].map((r) => k + r.id)));
        p.resend = Object.fromEntries(KINDS.map((k) => [k, late[k].filter((r) => !written.has(k + r.id))]));
        p.resent = KINDS.reduce((n, k) => n + p.resend[k].length, 0);
        p.kept = kept;
        // Com'era al controllo, o come l'ha portata il sync: si può scriverci sopra.
        p.untouched = (k, r) => { const a = own(mine[k], r.id), b = own(S.snapshot()[k], r.id); return !a || [a, bases[k][r.id]].some((x) => x?.updated_at === b?.updated_at); };
      } else p = { ...plan(doc, S.snapshot(), { ...here, overwrite, calendar: S.calendar }), resent: 0, kept: 0 };
      const missing = (key) => { const gone = new Set(here[key]); return doc[key].filter((x) => gone.has(x.id)); };
      const comments = missing('comments'), attachments = missing('attachments');
      const canWrite = (x) => p.writable(x.task_id);
      const writableComments = comments.filter(canWrite), writableAttachments = attachments.filter(canWrite);
      const have = S.hasServer() ? here.templates : (S.localTemplates?.() || []).map((r) => Templates.key(r.data));
      const prefs = mergePrefs(S.prefs(), doc.prefs, p, overwrite);
      // Opzione di sovrascrittura anche se differiscono solo le viste di apertura o l'ordine.
      const personal = mergePersonal(S.snapshot(), doc, p, overwrite);
      const prefsOverwrite = !overwrite && (canon(prefs) !== canon(mergePrefs(S.prefs(), doc.prefs, p, true)) || canon(personal) !== canon(mergePersonal(S.snapshot(), doc, p, true)));
      p.reminderIds = here.reminderIds;
      p.stats.reminders = restoreReminders(doc, p, here.me, S.snapshot(), overwrite).stats;
      return { ...p, ...savedHere(doc, storage), prefs, personal, prefsOverwrite,
        comments: writableComments, attachments: writableAttachments,
        blockedComments: comments.length - writableComments.length, blockedAttachments: attachments.length - writableAttachments.length,
        templates: Templates.missing(doc.templates, have),
        left: S.hasServer() ? 0 : doc.comments.length + doc.attachments.length };
    };
    return { here, preview, bases, again, initialReminders: phone?.reminders };
  }
  // I riferimenti seguono i task dopo che il controllo della copia ha risolto gli id.
  function restoreReminders(doc, plan, owner, snapshot, overwrite, refused = new Set()) {
    const rows = [], me = owner ?? snapshot.me ?? null;
    const stats = { add: 0, change: 0, same: 0, locked: 0 }, now = Date.now();
    for (const r of doc.reminders || []) {
      const task_id = plan.to(r.task_id);
      const id = own(plan.reminderIds || {}, r.id) ?? r.id;
      const t = task_id && plan.taskNow(task_id);
      if (!t || refused.has(task_id) || plan.reminderIds?.[r.id] === null) { stats.locked++; continue; }
      const prev = own(snapshot.reminders || {}, id);
      if (prev && (prev.task_id !== task_id || (prev.user_id ?? null) !== me)) { stats.locked++; continue; }
      const at = M.reminderAt({ ...t, status: 'todo' }, r);
      const next = { ...r, ...(at != null && at <= now ? M.reminderFired(t, r) : {}), id, task_id, user_id: me, deleted: 0 };
      if (prev && !prev.deleted) {
        if (same('reminders', prev, next)) { stats.same++; continue; }
        stats.change++;
        if (!overwrite) continue;
      } else stats.add++;
      rows.push(next);
    }
    return { rows, stats };
  }

  // Scrive. Se si interrompe a metà si ripete con lo stesso file: quello che
  // c'è già non si raddoppia.
  async function restore(S, doc, { overwrite = false, onStep = () => {}, storage, previewIds, wait } = {}) {
    // Se a metà si scollega il server, il resto non finisce sul telefono, né
    // sull'account collegato dopo.
    const link = S.link();
    const sameLink = () => { if (S.link() !== link) throw fail('Il server è stato scollegato'); };
    const { here, preview, bases, again, initialReminders } = await check(S, doc, { storage });
    if (previewIds && canon(previewIds) !== canon(here.ids)) throw early('I progetti accessibili sono cambiati. Riapri la copia per aggiornare l’anteprima');
    const personalReminders = doc.format >= 6;
    const first = preview(overwrite), rejected = [], fixed = {}, skipped = new Set();
    let p = first, templates = 0, templatesSkipped = 0;
    // Chi vede un progetto si sa davvero solo quando è tornato.
    const peopleOf = (pid) => S.project(pid)?.people;
    // Un invio può cambiare degli id (S.putRows): il resto della copia, commenti
    // e allegati seguono quelli nuovi (p.to). I conteggi restano quelli del primo piano.
    const send = async (rows, opts) => {
      const r = (await S.putRows(rows, { link, bases, personalReminders, ...opts })) || {};
      rejected.push(...(r.rejected || []));
      if (!Object.keys(r.moved || {}).length) return;
      for (const k of KINDS) for (const { id } of doc[k]) { const x = own(r.moved, p.to(id)); if (x) fixed[id] = x; }
      sameLink();
      await again(fixed);
      p = preview(overwrite, peopleOf);
    };
    onStep('Ripristino progetti e task…');
    // Col server prima i progetti: un evento non si salva in un progetto che
    // non conosce ancora. Senza, tutto insieme: o ci sta o non cambia nulla.
    // Ogni tipo va tutto in una volta: un id nuovo dato durante l'invio (S.putRows)
    // non cade su un'altra riga della copia, che è già sul dispositivo.
    if (S.hasServer()) {
      // Una riga che l'utente ha cambiato dopo il controllo resta com'è.
      const free = (k) => p.rows[k].filter((r) => p.untouched(k, r) || !skipped.add(r.id));
      // Con gli id cambiati cambiano anche le preferenze da cui parte il piano.
      if (S.resend(first.resend, bases, first.links)) p = preview(overwrite);
      if (p.rows.projects.length) {
        await send({ projects: free('projects') });
        // Ora si sa a chi si può assegnare, nei task e nelle regole delle sezioni.
        p = preview(overwrite, peopleOf);
      }
      await send({ sections: free('sections'), tasks: free('tasks'), events: free('events'), alarms: free('alarms'), filters: free('filters') }, { prefs: p.prefs, personal: p.personal });
    }
    sameLink();
    const refused = new Set(rejected.filter((r) => r.kind === 'tasks').map((r) => r.id));
    const reminders = restoreReminders(doc, p, here.me, S.snapshot(), overwrite, refused);
    if (S.hasServer()) {
      const current = S.snapshot().reminders;
      const untouched = (r) => current[r.id]?.updated_at === initialReminders?.[r.id]?.updated_at;
      const rows = reminders.rows.filter(untouched);
      if (rows.length) await send({ reminders: rows }, { bases: { ...bases, reminders: initialReminders || {} } });
    } else {
      const models = p.templates.length ? S.restoreLocalTemplates(p.templates) : { values: {}, added: 0, skipped: 0 };
      await S.putRows({ ...p.rows, reminders: reminders.rows }, { prefs: p.prefs, prefsAt: doc.prefs?.updated_at,
        personal: p.personal, local: { ...p.local, ...models.values }, link, personalReminders });
      templates = models.added;
      templatesSkipped = models.skipped;
    }
    const failed = [];
    if (templatesSkipped) failed.push(`modelli senza un posto libero o troppo grandi: ${templatesSkipped}`);
    if (reminders.stats.locked) failed.push(`promemoria senza un task accessibile o un posto libero: ${reminders.stats.locked}`);
    const refusedReminders = rejected.filter((r) => r.kind === 'reminders').length;
    if (refusedReminders) failed.push(`promemoria non accettati dal server: ${refusedReminders}`);
    let files = 0, addedComments = 0, copied = 0;
    if (S.hasServer()) {
      const names = { projects: 'progetti', sections: 'sezioni', tasks: 'task', events: 'eventi', alarms: 'sveglie', filters: 'filtri' };
      for (const k of KINDS) {
        if (k === 'sections' && first.configs) failed.push(`sezioni con le regole tornate a quelle della copia: ${first.configs}`);
        if (first.stats[k].locked) failed.push(`${names[k]} senza permesso di modifica: ${first.stats[k].locked}`);
        if (p.stats[k].blocked) failed.push(`${names[k]} senza un posto libero: ${p.stats[k].blocked}`);
      }
      // Quelli di un task appena rifiutato non partono: si contano con gli altri.
      const canGo = (x) => !refused.has(p.to(x.task_id));
      const comments = p.comments.filter(canGo), attachments = p.attachments.filter(canGo);
      const heldComments = p.blockedComments + p.comments.length - comments.length, heldFiles = p.blockedAttachments + p.attachments.length - attachments.length;
      if (heldComments) failed.push(`commenti senza un task modificabile: ${heldComments}`);
      if (heldFiles) failed.push(`allegati senza un task modificabile: ${heldFiles}`);
      const self = doc.user && own(here.people, String(doc.user.id)) === here.me ? doc.user.id : null;
      for (let i = 0; i < comments.length; i += 500) {
        onStep(`Commenti: ${i + 1} di ${comments.length}`);
        const body = { comments: comments.slice(i, i + 500).map(({ user_id, ...c }) => ({ ...c, task_id: p.to(c.task_id), mine: !!self && user_id === self })) };
        const result = await patient(() => { sameLink(); return S.api('/api/backup/comments', { timeout: 60000, body }); }, wait);
        addedComments += result.added;
      }
      const failedFiles = new Set();
      for (const [i, a] of attachments.entries()) {
        onStep(`Allegati: ${i + 1} di ${attachments.length}`);
        const q = new URLSearchParams({ task: p.to(a.task_id), name: a.name, mime: a.mime, at: a.created_at });
        const body = await a.file();
        try {
          const res = await patient(() => { sameLink(); return S.fetchRaw(`/api/backup/attachments/${encodeURIComponent(a.id)}?${q}`, { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } }); }, wait);
          files += (await res.json()).added;
        } catch (e) {
          if (!e.status || e.status >= 500) throw e;
          failedFiles.add(a.id);
          failed.push(`${a.name}: ${e.message}`);
        }
      }
      for (const data of p.templates) {
        try { await patient(() => { sameLink(); return S.api('/api/templates', { body: { data, shared: false } }); }, wait); templates++; } catch (e) {
          if (!e.status || e.status >= 500) throw e;
          failed.push(`Modello ${data.name}: ${e.message}`);
        }
      }
      // Il server può rifiutare una riga senza dare errore: si ricontrolla.
      onStep('Controllo il risultato…');
      const after = await patient(() => ask(S, doc, fixed), wait);
      for (const k of KINDS) {
        const unavailable = p.gone(k, after.absent[k]);
        for (const row of rejected) if (row.kind === k) unavailable.add(row.id);
        // Id nel primo piano → id di adesso (null: non c'è più un posto, già detto sopra).
        const now = new Map(doc[k].map(({ id }) => [first.to(id), p.to(id)]));
        // Un figlio che segue la madre può non essere nella copia: vale il suo id.
        const lost = first.rows[k].filter((r) => { const x = now.has(r.id) ? now.get(r.id) : r.id; return unavailable.has(x) && !skipped.has(x); });
        const refusedRows = lost.filter((r) => now.get(r.id) !== null).length;
        if (refusedRows) failed.push(`${names[k]} non accettati dal server: ${refusedRows}`);
        // Cambiate dall'utente durante il ripristino: non è un errore, ma non sono tornate alla copia.
        lost.push(...first.rows[k].filter((r) => skipped.has(now.get(r.id))));
        const originallyMissing = first.gone(k, here.absent[k]);
        for (const row of lost) {
          if (!now.has(row.id)) continue; // nei conti stanno solo le righe della copia
          const stat = originallyMissing.has(row.id) ? 'add' : 'change';
          first.stats[k][stat] = Math.max(0, first.stats[k][stat] - 1);
        }
        // Aggiunti con un id diverso da quello della copia: l'originale è di un altro.
        const written = new Set(first.rows[k].filter((r) => !lost.includes(r)).map((r) => r.id));
        for (const { id } of doc[k]) { const x = first.to(id); if (written.has(x) && (originallyMissing.has(x) || now.get(x) !== x) && now.get(x) !== id) copied++; }
      }
      const gone = new Set(after.comments), lost = comments.filter((c) => gone.has(c.id)).length;
      if (lost) failed.push(`commenti non accettati dal server: ${lost}`);
      const missingFiles = new Set(after.attachments);
      const lostFiles = attachments.filter((a) => missingFiles.has(a.id) && !failedFiles.has(a.id)).length;
      if (lostFiles) failed.push(`allegati non ripristinati sul server: ${lostFiles}`);
      if (Object.keys(first.local).length) S.putBackupLocal(first.local);
    }
    return { stats: first.stats, copied, comments: addedComments, attachments: files, localCounts: first.localCounts, localSkipped: first.localSkipped, trashed: first.trashed, edited: here.edited?.length || 0, prefs: !!first.prefs, personal: !!first.personal, failed, resent: first.resent, kept: first.kept, templates };
  }

  return { FORMAT, KINDS, SCHEMA, pack, unpack, exportAll, read, plan, check, restore };
});
