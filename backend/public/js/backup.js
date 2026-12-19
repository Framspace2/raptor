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
  const m = node ? factory(require('./model.js'), require('./board.js'), require('./plan.js'), require('./templates.js'))
    : factory(root.RaptorModel, root.RaptorBoard, root.RaptorPlan, root.RaptorTemplates);
  if (node) module.exports = m;
  else root.RaptorBackup = m;
})(typeof self !== 'undefined' ? self : this, function (M, Board, Plan, Templates) {
  // Versione del formato. Cambia quando un Raptor che conosce solo quella
  // prima leggerebbe male il file; chi la alza converte anche i file vecchi.
  const FORMAT = 1;
  const KINDS = ['projects', 'tasks', 'events', 'alarms'];
  const DAMAGED = 'Il file è rovinato o incompleto: non è stato cambiato nulla';
  const NOT_OURS = 'Questo file non è una copia di Raptor';
  const fail = (msg, code = null) => Object.assign(new Error(msg), { code });

  // ── I campi del file ────────────────────────────────────────
  // Ogni campo con la sua pulizia: vale quando si scrive e quando si rilegge
  // (un file modificato a mano non deve portare valori strani nell'app). Una
  // colonna nuova del DB va aggiunta qui: un test controlla che non manchi.
  const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) && v !== '__proto__';
  const id = (v) => (isId(v) ? v : null);
  const text = (max) => (v) => (v == null ? '' : String(v)).slice(0, max);
  const num = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : 0);
  const stamp = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
  const int = (min, max, def = 0) => (v) => { const n = stamp(v); return n === null ? def : Math.max(min, Math.min(max, n)); };
  const one = (list, def) => (v) => (list.includes(v) ? v : def);
  const date = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  const time = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? v : null);
  const color = (def) => (v) => (/^#[0-9a-fA-F]{6}$/.test(v || '') ? v : def);
  const repeat = (v) => (M.isRepeat(v) ? v : 'none');
  const array = (v) => { if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return []; } } return Array.isArray(v) ? v : []; };
  const days = (max) => (v) => [...new Set(String(v || '').split(',').map(date).filter(Boolean))].sort().slice(-max).join(',') || null;
  function place(v) {
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch { return null; } }
    if (!v || typeof v !== 'object' || v.lat == null || v.lng == null) return null;
    const lat = Number(v.lat), lng = Number(v.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    // L'app locale non impone un limite al nome dei luoghi.
    const name = typeof v.name === 'string' && v.name ? v.name : 'Luogo';
    return { name, lat, lng, radius: int(50, 5000, 200)(v.radius), on: v.on === 'leave' ? 'leave' : 'arrive' };
  }
  const REMIND = one(['none', 'notify', 'alarm'], 'none');
  const SCHEMA = {
    projects: {
      parent_id: id, name: text(120), color: color('#2f6f9f'), position: num, board: (v) => Board.clean(v), description: (v) => text(4000)(v) || null,
      status: one(['plan', 'run', 'pause', 'done'], null), target_date: date, archived_at: stamp, trashed_at: stamp,
    },
    tasks: {
      project_id: id, parent_id: id, title: text(500), notes: text(20000), status: one(['todo', 'doing', 'done'], 'todo'), position: num,
      due_date: date, due_time: time, start_date: date, deadline: date, deps: (v, row) => Plan.clean(v, row.id),
      assignees: (v) => [...new Set(array(v).map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20),
      labels: (v) => array(v).filter((x) => typeof x === 'string').map((x) => x.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40)).filter(Boolean).slice(0, 20),
      repeat, priority: int(0, 3), time_spent: int(0, 10 ** 8), place, col: (v) => (typeof v === 'string' && /^[a-z0-9]{1,16}$/i.test(v) ? v : null),
      remind: REMIND, remind_offset: int(0, 43200), remind_at: stamp, reminded_at: stamp, completed_at: stamp, last_done_at: stamp, created_at: stamp,
    },
    events: {
      project_id: id, title: text(500), notes: text(20000), location: text(300), start_date: date, start_time: time, end_date: date, end_time: time,
      repeat, color: color(null), remind: REMIND, remind_offset: int(0, 43200), skip: days(500), created_at: stamp,
    },
    alarms: {
      label: text(200), time: (v) => time(v) || '07:00', days: (v) => [...new Set(String(v || '').replace(/[^1-7]/g, ''))].sort().join(''), date, skip: days(100),
      enabled: (v) => (v === false || v === 0 ? 0 : 1), snooze: int(1, 60, 10), created_at: stamp,
    },
  };
  // Stati che cambiano da soli: non rendono «diverso» un elemento.
  const QUIET = new Set(['reminded_at', 'last_done_at']);
  function pick(kind, row) {
    const out = { id: row.id };
    for (const [k, clean] of Object.entries(SCHEMA[kind])) out[k] = clean(row[k], row);
    out.updated_at = stamp(row.updated_at) || 0;
    return out;
  }
  // L'ordine delle chiavi non conta (place e board arrivano da fonti diverse).
  const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  const own = (o, k) => (k && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : null);

  // ── Il file .zip ────────────────────────────────────────────
  // Si scrive senza comprimere: funziona anche nelle WebView vecchie e foto e
  // PDF sono già compressi. Si leggono anche gli archivi rifatti con un altro
  // programma, che di solito comprime.
  const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  async function crc32(blob) {
    let c = 0xffffffff;
    for (let at = 0; at < blob.size; at += 1 << 20) {
      const b = new Uint8Array(await blob.slice(at, at + (1 << 20)).arrayBuffer());
      for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
    }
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
  // Blob → Map nome → funzione che legge il file (e controlla che sia integro).
  async function unpack(blob) {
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
    const dir = await view(tail.getUint32(e + 16, true), tail.getUint32(e + 12, true));
    const out = new Map();
    for (let n = 0, p = 0; n < count; n++) {
      if (p + 46 > dir.byteLength || dir.getUint32(p, true) !== 0x02014b50) throw fail(DAMAGED);
      const method = dir.getUint16(p + 10, true), crc = dir.getUint32(p + 16, true), packed = dir.getUint32(p + 20, true), size = dir.getUint32(p + 24, true);
      const nameLen = dir.getUint16(p + 28, true), at = dir.getUint32(p + 42, true);
      if (p + 46 + nameLen > dir.byteLength) throw fail(DAMAGED);
      const name = new TextDecoder().decode(new Uint8Array(dir.buffer, p + 46, nameLen));
      p += 46 + nameLen + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
      out.set(name, async () => {
        const head = await view(at, 30);
        if (head.getUint32(0, true) !== 0x04034b50) throw fail(DAMAGED);
        const from = at + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        if (from + packed > blob.size) throw fail(DAMAGED);
        let data = blob.slice(from, from + packed);
        if (method === 8) {
          if (typeof DecompressionStream === 'undefined') throw fail('Questo archivio è stato ricompresso: usa il file originale');
          try { data = await new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob(); } catch { throw fail(DAMAGED); }
        } else if (method !== 0) throw fail(DAMAGED);
        if (data.size !== size || await crc32(data) !== crc) throw fail(DAMAGED);
        return data;
      });
    }
    return out;
  }

  // ── Esportare ───────────────────────────────────────────────
  const pad = (n) => String(n).padStart(2, '0');
  // Si taglia per caratteri interi: mezza emoji non si può scrivere in UTF-8.
  const safeName = (n) => (Array.from(String(n || '')).slice(0, 120).map((c) => (/^[\ud800-\udfff]$/.test(c) ? '_' : c)).join('').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/^\.+/, '_') || 'file');
  const entryOf = (a) => `allegati/${a.id}/${safeName(a.name)}`;
  const alive = (rows) => Object.values(rows).filter((r) => r && !r.deleted && isId(r.id));
  function exportSnapshot(data) {
    const people = new Map();
    for (const p of alive(data.projects)) for (const u of p.people || []) people.set(u.id, { id: u.id, username: u.username, name: u.name });
    const rows = Object.fromEntries(KINDS.map((k) => [k, alive(data[k]).map((r) => pick(k, r))]));
    return { rows, people, prefs: JSON.parse(JSON.stringify(data.prefs || null)), rev: data.since || 0 };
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
  // S: RaptorStore. local: ricerche e luoghi salvati sul dispositivo.
  // extras false: senza quello che sta solo sul server (non raggiungibile, o
  // di una versione che non lo sa dare); il file lo dice.
  async function exportAll(S, { local = {}, extras = true, version = '', onStep = () => {}, now = new Date() } = {}) {
    let ex = { user: null, comments: [], attachments: [], templates: [], history: [] };
    const log = [];
    let data;
    if (S.hasServer() && extras) {
      onStep('Leggo i dati dal server…');
      for (let attempt = 0; ; attempt++) {
        await S.syncAll();
        // Congela le righe prima di leggere commenti e allegati. Una modifica
        // mentre si scaricano i file non deve cambiare le righe già esportate.
        data = exportSnapshot(S.snapshot());
        ex = await S.api('/api/backup', { timeout: 120000 });
        if (ex.rev === data.rev) break;
        if (attempt === 2) throw fail('I dati sul server sono cambiati durante la copia: riprova');
      }
    } else data = exportSnapshot(S.snapshot());
    if (!S.hasServer() || extras) {
      for (let before = null; ;) {
        const page = await S.activity({ before, limit: 5000 });
        log.push(...page);
        if (page.length < 5000) break;
        before = page[page.length - 1].id;
      }
    }
    if (ex.user) data.people.set(ex.user.id, ex.user);
    const files = [], attachments = [], missing = [];
    for (const [i, a] of ex.attachments.entries()) {
      onStep(`Allegati: ${i + 1} di ${ex.attachments.length}`);
      let blob;
      try { blob = await patient(async () => (await S.fetchRaw('/api/attachments/' + encodeURIComponent(a.id), { cache: 'no-store' })).blob()); } catch (e) {
        // Sul server manca il file (non la rete): gli altri si salvano lo stesso.
        if (e.status !== 404) throw e;
      }
      if (!blob || blob.size !== a.size) {
        missing.push(a.name);
        continue;
      }
      attachments.push({ id: a.id, task_id: a.task_id, name: a.name, mime: a.mime, size: blob.size, created_at: a.created_at });
      files.push({ name: entryOf(a), data: blob });
    }
    onStep('Preparo il file…');
    const day = M.ymd(now), hm = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
    const doc = {
      app: 'raptor', kind: 'backup', format: FORMAT, date: day, time: hm, version, complete: !S.hasServer() || (extras && !missing.length), user: ex.user, people: [...data.people.values()],
      ...data.rows, prefs: data.prefs, comments: ex.comments, attachments, templates: ex.templates, searches: local.searches || [], places: local.places || [],
    };
    const blob = await pack([{ name: 'raptor.json', data: JSON.stringify(doc) }, { name: 'registro.json', data: JSON.stringify({ log, history: ex.history }) }, ...files], now);
    // Una copia che non si rilegge non serve: lo si scopre adesso.
    onStep('Controllo il file…');
    await read(blob);
    return { name: `raptor-${day}-${hm.replace(':', '')}.zip`, blob, missing, complete: doc.complete,
      counts: { ...Object.fromEntries(KINDS.map((k) => [k, doc[k].length])), comments: doc.comments.length, attachments: attachments.length } };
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
    const person = (u) => (u && Number.isInteger(u.id) ? { id: u.id, username: text(64)(u.username), name: text(100)(u.name) } : null);
    doc.user = person(raw.user);
    doc.people = list('people').map(person).filter(Boolean);
    for (const k of KINDS) {
      const rows = new Map();
      for (const r of list(k)) {
        if (!r || !isId(r.id) || (k === 'events' && !date(r.start_date))) throw fail(DAMAGED);
        rows.set(r.id, pick(k, r));
      }
      doc[k] = [...rows.values()];
    }
    const taskIds = new Set(doc.tasks.map((t) => t.id));
    const child = (r) => { if (!r || !isId(r.id) || !taskIds.has(r.task_id)) throw fail(DAMAGED); return { id: r.id, task_id: r.task_id, created_at: stamp(r.created_at) || 0 }; };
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
    doc.searches = list('searches').filter((x) => typeof x === 'string' && x.trim());
    doc.places = list('places').map(place).filter(Boolean);
    return doc;
  }

  // ── Cosa cambierebbe ────────────────────────────────────────
  // Confronta la copia con i dati di adesso (cur: righe per id, anche
  // cancellate) e prepara le righe da scrivere, senza toccare nulla.
  //   ids        id della copia → id da usare qui (vedi /api/backup/check)
  //   people     id delle persone della copia → id qui (stesso nome utente);
  //              null senza server: gli assegnati restano quelli di adesso
  //   overwrite  gli elementi presenti e diversi tornano come nella copia
  // Niente si elimina mai. Un progetto in sola lettura non si tocca.
  function plan(doc, cur, { ids = {}, absent = {}, people = null, me = null, overwrite = false, now = Date.now() } = {}) {
    const to = (x) => own(ids, x) || x;
    const missing = Object.fromEntries(KINDS.map((k) => [k, new Set((absent[k] || []).map(to))]));
    const live = (kind, x) => { const r = own(cur[kind], x); return r && !r.deleted && !missing[kind].has(x) ? r : null; };
    const locked = (pid) => live('projects', pid)?.role === 'read';
    const stats = Object.fromEntries(KINDS.map((k) => [k, { add: 0, change: 0, same: 0, locked: 0 }]));
    const rows = Object.fromEntries(KINDS.map((k) => [k, new Map()]));
    const inFile = Object.fromEntries(KINDS.map((k) => [k, new Set(doc[k].map((r) => to(r.id)))]));
    const exists = (kind, x) => !!x && (inFile[kind].has(x) || !!live(kind, x));
    const ref = (kind, x) => { const y = x && to(x); return exists(kind, y) ? y : null; };

    // Si assegna solo a chi vede il progetto (uno che torna, lo vedo io).
    const audience = (pid, list) => { const who = new Set((live('projects', pid)?.people || []).map((u) => u.id).concat(me || [])); return list.filter((u) => who.has(u)); };
    const assigneesHere = (pid, list) => [...new Set(audience(pid, list.map((u) => own(people, String(u)))))];
    function boardHere(board, pid, prev) {
      const clean = Board.clean(board);
      if (!clean) return null;
      const current = people ? null : Board.clean(prev?.board);
      for (const col of clean.cols) {
        const assign = col.rules.assign;
        if (!assign?.to.length) continue; // to: [] è una regola esplicita che toglie gli assegnati.
        if (people) {
          const to = assigneesHere(pid, assign.to);
          if (to.length) { col.rules.assign = { ...assign, to }; continue; }
        } else {
          const rule = current?.cols.find((c) => c.id === col.id)?.rules.assign;
          if (rule) { col.rules.assign = rule; continue; }
        }
        delete col.rules.assign;
      }
      return clean;
    }
    // La riga di adesso, senza i riferimenti a cose che non ci sono più: la
    // copia non li riporta, e da soli non sono una differenza.
    function current(kind, prev) {
      const was = pick(kind, prev), keep = (k, x) => (exists(k, x) ? x : null);
      if ('project_id' in was) was.project_id = keep('projects', was.project_id);
      if ('parent_id' in was) was.parent_id = keep(kind, was.parent_id);
      if (kind === 'tasks') { was.deps = was.deps.filter((d) => exists('tasks', d)); if (people) was.assignees = audience(was.project_id, was.assignees); }
      return was;
    }

    function put(kind, row, isLocked) {
      const prev = live(kind, row.id), s = stats[kind];
      if (isLocked) { s.locked++; return; }
      if (!prev) { s.add++; rows[kind].set(row.id, { ...row, created_at: row.created_at || now, deleted: 0 }); return; }
      const was = current(kind, prev);
      if (Object.keys(SCHEMA[kind]).every((k) => QUIET.has(k) || canon(was[k]) === canon(row[k]))) { s.same++; return; }
      s.change++;
      if (overwrite) rows[kind].set(row.id, { ...prev, ...row, created_at: prev.created_at || row.created_at || now });
    }

    // Le madri prima dei figli: il server mette un sottoprogetto solo dentro
    // un progetto che conosce già.
    const byId = new Map(doc.projects.map((p) => [p.id, p]));
    const depth = (p) => { let n = 0; for (let x = byId.get(p.parent_id); x && n < 10; x = byId.get(x.parent_id)) n++; return n; };
    const projectNow = (x) => rows.projects.get(x) || live('projects', x);
    function validParent(p, parent) {
      const seen = new Set([p.id]);
      for (let x = parent; x;) {
        const up = projectNow(x);
        if (!up || seen.has(x) || seen.size >= 5 || (!p.trashed_at && up.trashed_at)) return false;
        seen.add(x);
        x = up.parent_id;
      }
      return true;
    }
    function keepSafeParent(row, prev) {
      if (validParent(row, row.parent_id)) return;
      const current = prev?.parent_id || null;
      row.parent_id = validParent(row, current) ? current : null;
    }
    for (const p of [...doc.projects].sort((a, b) => depth(a) - depth(b))) {
      const pid = to(p.id), prev = live('projects', pid);
      const mine = !prev || !prev.role || prev.role === 'owner';
      const row = { ...p, id: pid, parent_id: ref('projects', p.parent_id), board: boardHere(p.board, pid, prev) };
      // Dal cestino della copia torna nel cestino, con 30 giorni da oggi. Uno
      // che oggi è in uso non ci torna: si porterebbe via i task nati dopo.
      if (!mine || (prev && row.trashed_at)) row.trashed_at = stamp(prev.trashed_at);
      else if (row.trashed_at) row.trashed_at = now;
      keepSafeParent(row, prev);
      put('projects', row, !mine && prev.role !== 'admin');
    }
    // Anche la catena attraverso progetti già presenti può cambiare durante il ripristino.
    for (const [pid, p] of rows.projects) keepSafeParent(p, live('projects', pid));

    for (const t of doc.tasks) {
      const tid = to(t.id), prev = live('tasks', tid), pid = ref('projects', t.project_id);
      const assignees = people ? assigneesHere(pid, t.assignees) : pick('tasks', prev || { id: tid }).assignees;
      put('tasks', { ...t, id: tid, project_id: pid, parent_id: ref('tasks', t.parent_id), deps: t.deps.map((d) => ref('tasks', d)).filter(Boolean), assignees },
        locked(pid) || (!!prev && locked(prev.project_id)));
    }
    // Sottotask: un livello solo, nel progetto del padre, anche quando il
    // padre (o i figli già presenti) nel frattempo sono stati spostati.
    const taskNow = (x) => rows.tasks.get(x) || live('tasks', x);
    for (const t of rows.tasks.values()) {
      let up = taskNow(t.parent_id);
      for (let n = 0; up && up.parent_id && taskNow(up.parent_id) && n < 10; n++) up = taskNow(up.parent_id);
      if (!up || up.id === t.id || locked(up.project_id)) { t.parent_id = null; continue; }
      t.parent_id = up.id;
      t.project_id = up.project_id || null;
    }
    const kids = new Map();
    for (const k of alive(cur.tasks)) if (k.parent_id && !rows.tasks.has(k.id)) { if (!kids.has(k.parent_id)) kids.set(k.parent_id, []); kids.get(k.parent_id).push(k); }
    for (const t of [...rows.tasks.values()]) for (const k of kids.get(t.id) || []) {
      const parent_id = t.parent_id || t.id, project_id = t.project_id || null;
      if (k.parent_id !== parent_id || (k.project_id || null) !== project_id) rows.tasks.set(k.id, { ...k, parent_id, project_id });
    }

    for (const e of doc.events) {
      const eid = to(e.id), pid = ref('projects', e.project_id), prev = live('events', eid);
      put('events', { ...e, id: eid, project_id: pid }, locked(pid) || (!!prev && locked(prev.project_id)));
    }
    for (const a of doc.alarms) put('alarms', { ...a, id: to(a.id) }, false);

    // Commenti e allegati vanno sui task che ci saranno e che posso modificare.
    const writable = (x) => { const t = taskNow(to(x)); return !!t && !locked(t.project_id); };
    return { rows: Object.fromEntries(KINDS.map((k) => [k, [...rows[k].values()]])), stats, writable, to, projectNow };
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
      if (isId(x) && projectNow(pid) && ['kanban', 'list', 'gantt'].includes(v) && (overwrite || !own(next.views, pid))) next.views[pid] = v;
    }
    if (keys.some((k) => next[k].length !== current[k].length) || canon(next.views) !== canon(current.views)) return next;
  }

  function savedHere(doc, storage) {
    const local = {}, localCounts = { searches: 0, places: 0 };
    if (!storage) return { local, localCounts };
    for (const [kind, key, max, identity] of [
      ['searches', 'raptor.saved', 20, (x) => x],
      ['places', 'raptor.places', 30, (x) => x?.name],
    ]) {
      const saved = array(storage.getItem(key)), next = [...saved], seen = new Set(saved.map(identity));
      for (const value of doc[kind]) {
        if (next.length >= max) break;
        const id = identity(value);
        if (seen.has(id)) continue;
        next.push(value);
        seen.add(id);
      }
      if (next.length > saved.length) local[key] = JSON.stringify(next);
      localCounts[kind] = next.length - saved.length;
    }
    return { local, localCounts };
  }

  // ── Ripristinare ────────────────────────────────────────────
  // check: allinea col server e dice cosa cambierebbe. Non scrive nulla.
  const question = (doc) => ({ ...Object.fromEntries(KINDS.map((k) => [k, doc[k].map((r) => r.id)])), people: doc.people,
    comments: doc.comments.map((c) => [c.id, c.task_id]), attachments: doc.attachments.map((a) => [a.id, a.task_id]) });
  const ask = (S, doc) => S.api('/api/backup/check', { timeout: 120000, body: question(doc) });
  async function check(S, doc, { storage } = {}) {
    let here = { ids: {}, people: null, me: null, comments: [], attachments: [], templates: [] };
    if (S.hasServer()) {
      await S.syncAll();
      try {
        here = await ask(S, doc);
      } catch (e) { throw e.status === 404 ? fail('Il server è di una versione precedente: aggiornalo, poi ripristina', 'old') : e; }
    }
    const preview = (overwrite) => {
      const p = plan(doc, S.snapshot(), { ...here, overwrite });
      const missing = (key) => { const gone = new Set(here[key]); return doc[key].filter((x) => gone.has(x.id)); };
      const comments = missing('comments'), attachments = missing('attachments');
      const canWrite = (x) => p.writable(x.task_id);
      const writableComments = comments.filter(canWrite), writableAttachments = attachments.filter(canWrite);
      const have = new Set(here.templates);
      const prefs = mergePrefs(S.prefs(), doc.prefs, p, overwrite);
      // Opzione di sovrascrittura anche se differiscono solo le viste di apertura.
      const prefsOverwrite = !overwrite && canon(prefs) !== canon(mergePrefs(S.prefs(), doc.prefs, p, true));
      return { ...p, ...savedHere(doc, storage), prefs, prefsOverwrite,
        comments: writableComments, attachments: writableAttachments,
        blockedComments: comments.length - writableComments.length, blockedAttachments: attachments.length - writableAttachments.length,
        templates: S.hasServer() ? doc.templates.filter((t) => !have.has(JSON.stringify(t))) : [],
        // Senza server commenti, allegati e modelli non hanno dove stare.
        left: S.hasServer() ? 0 : doc.comments.length + doc.attachments.length + doc.templates.length };
    };
    return { here, preview };
  }
  // Scrive. Se si interrompe a metà si ripete con lo stesso file: quello che
  // c'è già non si raddoppia.
  async function restore(S, doc, { overwrite = false, onStep = () => {}, storage, previewIds } = {}) {
    const { here, preview } = await check(S, doc, { storage });
    if (previewIds && canon(previewIds) !== canon(here.ids)) throw fail('I progetti accessibili sono cambiati. Riapri la copia per aggiornare l’anteprima');
    const p = preview(overwrite);
    onStep('Ripristino progetti e task…');
    let rejected = [];
    // Col server prima i progetti: un evento non si salva in un progetto che
    // non conosce ancora. Senza, tutto insieme: o ci sta o non cambia nulla.
    if (S.hasServer()) {
      const projects = p.rows.projects.length ? await S.putRows({ projects: p.rows.projects }) : [];
      const rest = await S.putRows({ tasks: p.rows.tasks, events: p.rows.events, alarms: p.rows.alarms }, { prefs: p.prefs });
      rejected = [...(projects || []), ...(rest || [])];
    } else await S.putRows(p.rows, { prefs: p.prefs, local: p.local });
    const failed = [];
    let files = 0, addedComments = 0;
    if (S.hasServer()) {
      const names = { projects: 'progetti', tasks: 'task', events: 'eventi', alarms: 'sveglie' };
      for (const k of KINDS) if (p.stats[k].locked) failed.push(`${names[k]} senza permesso di modifica: ${p.stats[k].locked}`);
      if (p.blockedComments) failed.push(`commenti senza un task modificabile: ${p.blockedComments}`);
      if (p.blockedAttachments) failed.push(`allegati senza un task modificabile: ${p.blockedAttachments}`);
      const self = doc.user && own(here.people, String(doc.user.id)) === here.me ? doc.user.id : null;
      for (let i = 0; i < p.comments.length; i += 500) {
        onStep(`Commenti: ${i + 1} di ${p.comments.length}`);
        const result = await S.api('/api/backup/comments', { timeout: 60000, body: { comments: p.comments.slice(i, i + 500).map(({ user_id, ...c }) => ({ ...c, task_id: p.to(c.task_id), mine: !!self && user_id === self })) } });
        addedComments += result.added;
      }
      const failedFiles = new Set();
      for (const [i, a] of p.attachments.entries()) {
        onStep(`Allegati: ${i + 1} di ${p.attachments.length}`);
        const q = new URLSearchParams({ task: p.to(a.task_id), name: a.name, mime: a.mime, at: a.created_at });
        const body = await a.file();
        try {
          const res = await patient(() => S.fetchRaw(`/api/backup/attachments/${encodeURIComponent(a.id)}?${q}`, { method: 'POST', body, headers: { 'Content-Type': 'application/octet-stream' } }));
          files += (await res.json()).added;
        } catch (e) {
          if (!e.status || e.status >= 500) throw e;
          failedFiles.add(a.id);
          failed.push(`${a.name}: ${e.message}`);
        }
      }
      for (const data of p.templates) {
        try { await S.api('/api/templates', { body: { data, shared: false } }); } catch (e) {
          if (!e.status || e.status >= 500) throw e;
          failed.push(`Modello ${data.name}: ${e.message}`);
        }
      }
      // Il server può rifiutare una riga senza dare errore: si ricontrolla.
      onStep('Controllo il risultato…');
      const after = await ask(S, doc);
      for (const k of KINDS) {
        const unavailable = new Set(after.absent[k].map(p.to));
        for (const row of rejected) if (row.kind === k) unavailable.add(row.id);
        const lost = p.rows[k].filter((r) => unavailable.has(r.id));
        if (lost.length) {
          failed.push(`${names[k]} non accettati dal server: ${lost.length}`);
          const originallyMissing = new Set(here.absent[k].map(p.to));
          for (const row of lost) {
            const stat = originallyMissing.has(row.id) ? 'add' : 'change';
            p.stats[k][stat] = Math.max(0, p.stats[k][stat] - 1);
          }
        }
      }
      const gone = new Set(after.comments), lost = p.comments.filter((c) => gone.has(c.id)).length;
      if (lost) failed.push(`commenti non accettati dal server: ${lost}`);
      const missingFiles = new Set(after.attachments);
      const lostFiles = p.attachments.filter((a) => missingFiles.has(a.id) && !failedFiles.has(a.id)).length;
      if (lostFiles) failed.push(`allegati non ripristinati sul server: ${lostFiles}`);
      if (Object.keys(p.local).length) S.putBackupLocal(p.local);
    }
    return { stats: p.stats, comments: addedComments, attachments: files, localCounts: p.localCounts, prefs: !!p.prefs, failed };
  }

  return { FORMAT, KINDS, SCHEMA, pack, unpack, exportAll, read, plan, check, restore };
});
