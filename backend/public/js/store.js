// Dati sul dispositivo (localStorage) e sincronizzazione con il server.
//
// Nel browser il server è quello che serve la pagina (cookie di sessione).
// Nell'app Android l'interfaccia è dentro l'app: i task stanno sul telefono
// e, se colleghi un server dalle impostazioni, si sincronizzano con il token
// del dispositivo. Senza server l'app funziona lo stesso.
(function () {
  const M = window.RaptorModel;
  const KEY = 'raptor.data.v1';
  const SERVER_KEY = 'raptor.server';
  const native = window.RaptorNative || null;
  const isApp = !!native;

  const KINDS = ['tasks', 'projects', 'events', 'alarms'];
  const emptyKinds = () => Object.fromEntries(KINDS.map((k) => [k, {}]));
  let data = load();
  const listeners = new Set();
  let syncTimer = null, syncing = null;
  let status = { online: navigator.onLine, lastSync: data.lastSync || 0, error: null };

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (d && d.tasks && d.projects) {
        d.base = d.base || {}; d.dirty = d.dirty || {}; d.conflicts = d.conflicts || [];
        for (const k of KINDS) { d[k] = d[k] || {}; d.base[k] = d.base[k] || {}; d.dirty[k] = d.dirty[k] || {}; }
        // Più utenti: una volta si riprende tutto per avere permessi e persone dei progetti.
        if (!d.mu) { d.since = 0; d.mu = 1; }
        d.prefs = cleanPrefs(d.prefs);
        return d;
      }
    } catch {}
    return { ...emptyKinds(), since: 0, dirty: emptyKinds(), base: emptyKinds(), conflicts: [], lastSync: 0, prefs: cleanPrefs(null) };
  }
  // Preferenze dei progetti, di questa persona: preferiti (in ordine), vista
  // con cui si apre ogni progetto, sottoprogetti chiusi nella barra, madri che
  // non mostrano i task dei sottoprogetti. Col server si sincronizzano.
  function cleanPrefs(p) {
    const ids = (a) => [...new Set(Array.isArray(a) ? a.filter((x) => typeof x === 'string') : [])];
    return { fav: ids(p?.fav), closed: ids(p?.closed), nosubs: ids(p?.nosubs), views: p && typeof p.views === 'object' && p.views ? { ...p.views } : {}, updated_at: p?.updated_at || 0 };
  }
  // Spazio del browser pieno (circa 5 MB): la modifica resta in memoria e
  // si sincronizza lo stesso; l'interfaccia avvisa una volta.
  let storageFull = false;
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); storageFull = false; } catch (e) {
      console.warn('persist', e);
      if (!storageFull) { storageFull = true; window.dispatchEvent(new Event('raptor-storage-full')); }
    }
  }

  function server() {
    if (!isApp) return { url: '', token: null };
    try { return JSON.parse(localStorage.getItem(SERVER_KEY) || 'null'); } catch { return null; }
  }
  function setServer(cfg) {
    if (cfg) localStorage.setItem(SERVER_KEY, JSON.stringify(cfg));
    else localStorage.removeItem(SERVER_KEY);
    tellNativeServer();
    // Cambiando server si riparte da zero col pull, tenendo i task locali
    // come modifiche da inviare.
    data.since = 0;
    for (const k of KINDS) for (const id in data[k]) data.dirty[k][id] = 1;
    persist();
    emit();
  }
  const hasServer = () => !!server();

  async function api(path, opts = {}) {
    const s = server();
    if (!s) throw new Error('Nessun server collegato');
    const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) };
    if (s.token) headers.Authorization = 'Bearer ' + s.token;
    // Una rete appesa non deve bloccare per sempre la sincronizzazione.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeout || 20000);
    let res;
    try {
      res = await fetch(s.url + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers, body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: s.token ? 'omit' : 'same-origin', signal: ctrl.signal,
      });
    } catch (e) {
      // network: il server non è stato raggiunto (diverso da un suo rifiuto).
      throw Object.assign(e.name === 'AbortError' ? new Error('Il server non risponde') : e, { network: true });
    } finally { clearTimeout(timer); }
    const json = await res.json().catch(() => ({}));
    if (res.status === 401 && !isApp && !path.startsWith('/api/login')) { location.href = '/login.html'; throw new Error('Sessione scaduta'); }
    if (!res.ok) throw Object.assign(new Error(json.error || `Errore ${res.status}`), { status: res.status });
    return json;
  }

  // Richiesta senza JSON (allegati): stessa autenticazione di api().
  async function fetchRaw(path, opts = {}) {
    const s = server();
    if (!s) throw new Error('Nessun server collegato');
    const headers = { ...(opts.headers || {}) };
    if (s.token) headers.Authorization = 'Bearer ' + s.token;
    // Come api(): una rete appesa non resta in attesa per sempre. Tempo largo
    // per gli invii, che su una linea lenta durano minuti.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.body ? 600000 : 120000);
    let res;
    try {
      res = await fetch(s.url + path, { method: opts.method || 'GET', headers, body: opts.body, cache: opts.cache, credentials: s.token ? 'omit' : 'same-origin', signal: ctrl.signal });
    } catch (e) {
      throw e.name === 'AbortError' ? new Error('Il server non risponde') : e;
    } finally { clearTimeout(timer); }
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw Object.assign(new Error(j.error || `Errore ${res.status}`), { status: res.status }); }
    return res;
  }

  // ── Lettura ─────────────────────────────────────────────────
  // Progetti archiviati o nel cestino: spariscono da elenchi, barra, ricerca
  // e promemoria insieme ai loro task ed eventi; project(id) li trova ancora.
  const hidden = (p) => !!(p && !p.deleted && (p.archived_at || p.trashed_at));
  const inHidden = (x) => !!(x.project_id && hidden(data.projects[x.project_id]));
  const allProjects = () => Object.values(data.projects).filter((p) => !p.deleted).sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
  const projects = () => allProjects().filter((p) => !hidden(p));
  const archivedProjects = () => allProjects().filter((p) => p.archived_at && !p.trashed_at);
  const trashedProjects = () => allProjects().filter((p) => p.trashed_at);
  const tasks = () => Object.values(data.tasks).filter((t) => !t.deleted && !inHidden(t));
  const allTasks = () => Object.values(data.tasks).filter((t) => !t.deleted);
  const task = (id) => data.tasks[id] || null;
  const project = (id) => (id && data.projects[id] && !data.projects[id].deleted ? data.projects[id] : null);
  // Sottotask: un livello solo, nell'ordine in cui sono stati aggiunti.
  const parent = (t) => (t && t.parent_id && data.tasks[t.parent_id] && !data.tasks[t.parent_id].deleted ? data.tasks[t.parent_id] : null);
  const children = (id) => tasks().filter((t) => t.parent_id === id).sort((a, b) => a.position - b.position);

  // ── Scrittura ───────────────────────────────────────────────
  function touch(kind, row, flush = true) {
    const prev = data[kind][row.id];
    // Prima modifica dopo l'ultimo sync: si ricorda com'era, per l'unione sul server.
    if (!data.dirty[kind][row.id]) data.base[kind][row.id] = prev ? { ...prev } : null;
    row.updated_at = Math.max(Date.now(), (prev?.updated_at || 0) + 1);
    if (!hasServer()) logLocal(kind, prev, row, flush);
    data[kind][row.id] = row;
    data.dirty[kind][row.id] = 1;
    if (flush) changed();
    return row;
  }
  // ── Registro delle attività senza server ────────────────────
  // Con il server il registro lo tiene lui (tutti i dispositivi, email,
  // notifiche); senza, l'app lo tiene sul telefono: le ultime 3000 voci.
  const LOG_KEY = 'raptor.activity.v1';
  let localLog = null;
  function readLog() {
    if (!localLog) { try { localLog = JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch { localLog = []; } }
    return localLog;
  }
  let logQueued = false;
  function logLocal(kind, prev, row, flush) {
    const A = window.RaptorActivity;
    const d = A && A.diff(kind, prev, row);
    if (!d) return;
    const log = readLog();
    log.push({ id: (log.length ? log[log.length - 1].id : 0) + 1, at: Date.now(), ...d, source: isApp ? 'telefono' : 'browser' });
    if (log.length > 3000) log.splice(0, log.length - 3000);
    if (!flush || logQueued) return;
    logQueued = true;
    queueMicrotask(() => { logQueued = false; try { localStorage.setItem(LOG_KEY, JSON.stringify(localLog)); } catch (e) { console.warn('activity', e); } });
  }
  // Stessa forma di GET /api/activity: le più recenti prima.
  async function activity({ before = null, limit = 200, from = null, kind = null } = {}) {
    if (hasServer()) {
      const q = new URLSearchParams({ limit });
      if (before) q.set('before', before);
      if (from) q.set('from', from);
      if (kind) q.set('kind', kind);
      return (await api('/api/activity?' + q)).entries;
    }
    return readLog().filter((e) => (!before || e.id < before) && (!from || e.at >= from) && (!kind || e.kind === kind)).slice(-limit).reverse();
  }

  // Progetti condivisi in sola lettura: niente modifiche (il server le
  // rifiuterebbe comunque). L'app mostra un avviso.
  let onDenied = null;
  const canEdit = (pid) => { const p = pid && data.projects[pid]; return !p || p.deleted || p.role !== 'read'; };
  const deny = (row) => { if (onDenied) onDenied(); return row; };
  function saveTask(fields) {
    const prev = fields.id ? data.tasks[fields.id] : null;
    if (prev && !canEdit(prev.project_id)) return deny(prev);
    // Nuovo in un progetto in sola lettura: lo si tiene, senza progetto.
    if (!prev && fields.project_id && !canEdit(fields.project_id)) { deny(); fields = { ...fields, project_id: null }; }
    const t = {
      id: M.uuid(), title: '', notes: '', status: 'todo', project_id: null, parent_id: null, position: Date.now(),
      due_date: null, due_time: null, repeat: 'none', remind: 'none', remind_offset: 0, created_at: Date.now(), deleted: 0,
      ...(prev || {}), ...fields,
    };
    if (t.status === 'done' && !t.completed_at) t.completed_at = Date.now();
    if (t.status !== 'done') t.completed_at = null;
    // Il sottotask sta nel progetto del padre; se il padre cambia progetto, lo seguono.
    const p = parent(t);
    if (p) t.project_id = p.project_id;
    const at = M.computeRemindAt(t);
    if (at !== t.remind_at) { t.remind_at = at; t.reminded_at = null; }
    const saved = touch('tasks', t);
    if (prev && prev.project_id !== t.project_id) for (const c of children(t.id)) touch('tasks', { ...c, project_id: t.project_id });
    if (prev && (prev.due_date !== t.due_date || (prev.start_date || null) !== (t.start_date || null))) shiftAfter(prev);
    return saved;
  }
  // Gantt: spostando un task più avanti, quelli che ne dipendono lo seguono.
  // L'app riceve cosa si è mosso (e com'era prima) per offrire Annulla.
  let onShift = null;
  function shiftAfter(prev) {
    const P = window.RaptorPlan;
    if (!P) return;
    const moved = P.cascade(prev.id, tasks());
    if (!moved.length) return;
    const before = moved.map((m) => ({ id: m.id, start_date: data.tasks[m.id].start_date || null, due_date: data.tasks[m.id].due_date || null }));
    for (const m of moved) {
      const x = { ...data.tasks[m.id], start_date: m.start_date, due_date: m.due_date };
      const at = M.computeRemindAt(x);
      if (at !== x.remind_at) { x.remind_at = at; x.reminded_at = null; }
      touch('tasks', x);
    }
    if (onShift) onShift(moved, before, { id: prev.id, start_date: prev.start_date || null, due_date: prev.due_date || null, due_time: prev.due_time || null });
  }
  function toggleDone(id) {
    const t = data.tasks[id];
    if (!t) return;
    if (!canEdit(t.project_id)) return deny(t);
    if (t.status === 'done') return saveTask({ id, status: 'todo' });
    const kids = children(id);
    const saved = touch('tasks', { ...t, ...M.nextAfterDone(t) });
    for (const c of M.childrenAfterDone(t, kids)) touch('tasks', { ...data.tasks[c.id], ...c });
    return saved;
  }
  // Posticipa solo il promemoria: la scadenza del task non cambia.
  function snooze(id, minutes) {
    const t = data.tasks[id];
    if (t && !canEdit(t.project_id)) return deny(t);
    if (t) touch('tasks', { ...t, remind_at: Date.now() + minutes * 60000, reminded_at: null });
  }
  function deleteTask(id) {
    const t = data.tasks[id];
    if (!t) return;
    if (!canEdit(t.project_id)) return deny(t);
    for (const c of children(id)) touch('tasks', { ...c, deleted: 1 });
    touch('tasks', { ...t, deleted: 1 });
    // Chi dipendeva da questo task non lo aspetta più.
    const P = window.RaptorPlan;
    if (P) for (const d of P.dependents(id, tasks())) touch('tasks', { ...d, deps: P.deps(d).filter((x) => x !== id) });
  }
  function saveProject(fields) {
    const prev = fields.id ? data.projects[fields.id] : null;
    const pos = allProjects().reduce((m, p) => Math.max(m, p.position), 0) + 1;
    return touch('projects', { id: M.uuid(), name: '', color: '#2f6f9f', position: pos, deleted: 0, ...(prev || {}), ...fields });
  }
  // Il progetto e tutti i suoi sottoprogetti (anche archiviati), lui per primo.
  function family(id) {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const p of Object.values(data.projects)) if (!p.deleted && p.parent_id === out[i] && !out.includes(p.id)) out.push(p.id);
    return out.filter((x) => data.projects[x]);
  }
  // Permessi sul progetto: proprietario (o progetto solo su questo telefono),
  // admin (gestisce), scrittura, lettura.
  const owns = (p) => !!p && (!p.role || p.role === 'owner');
  const manages = (p) => !!p && (owns(p) || p.role === 'admin');
  // Archivia (on) o ripristina, con i sottoprogetti. Ripristinato dentro una
  // madre ancora nascosta, sale in cima.
  function archiveProject(id, on) {
    const p = data.projects[id];
    if (!manages(p)) return deny(null);
    const at = on ? Date.now() : null;
    for (const x of family(id)) if (manages(data.projects[x]) && !!data.projects[x].archived_at !== !!on) touch('projects', { ...data.projects[x], archived_at: at });
    if (!on && p.parent_id && hidden(data.projects[p.parent_id])) touch('projects', { ...data.projects[id], parent_id: null });
    return data.projects[id];
  }
  // Cestino: come l'archivio, ma dopo 30 giorni si cancella tutto.
  const TRASH_DAYS = 30;
  function trashProject(id, on) {
    const p = data.projects[id];
    if (!owns(p)) return deny(null);
    const at = on ? Date.now() : null;
    for (const x of family(id)) if (owns(data.projects[x]) && !!data.projects[x].trashed_at !== !!on) touch('projects', { ...data.projects[x], trashed_at: at });
    if (!on && p.parent_id && hidden(data.projects[p.parent_id])) touch('projects', { ...data.projects[id], parent_id: null });
    return data.projects[id];
  }
  // Elimina per sempre: progetto, sottoprogetti, task ed eventi.
  function destroyProject(id) {
    if (!owns(data.projects[id])) return deny(null);
    const ids = new Set(family(id));
    for (const t of Object.values(data.tasks)) if (!t.deleted && ids.has(t.project_id)) touch('tasks', { ...t, deleted: 1 });
    for (const e of Object.values(data.events)) if (!e.deleted && ids.has(e.project_id)) touch('events', { ...e, deleted: 1 });
    for (const x of ids) touch('projects', { ...data.projects[x], deleted: 1 });
  }
  // Senza server il cestino lo svuota il telefono (col server lo fa lui).
  function purgeTrash(now = Date.now()) {
    for (const p of trashedProjects()) if (p.trashed_at < now - TRASH_DAYS * 86400000 && (!p.parent_id || !data.projects[p.parent_id]?.trashed_at)) destroyProject(p.id);
  }
  // Duplica con i sottoprogetti, le colonne e i task aperti (con i loro
  // sottotask e le dipendenze tra loro). Non si copiano persone, promemoria,
  // luoghi e allegati.
  const PROJECT_FIELDS = ['name', 'color', 'position', 'board', 'description', 'status', 'target_date', 'parent_id'];
  function duplicateProject(id, name) {
    const src = data.projects[id];
    if (!src) return null;
    const fam = family(id).filter((x) => !data.projects[x].trashed_at);
    const pmap = new Map(fam.map((x) => [x, M.uuid()]));
    const siblings = allProjects().filter((p) => (p.parent_id || null) === (src.parent_id || null) && p.position > src.position);
    const pos = siblings.length ? (src.position + siblings[0].position) / 2 : src.position + 1;
    for (const x of fam) {
      const p = data.projects[x];
      const row = Object.fromEntries(PROJECT_FIELDS.map((k) => [k, p[k] ?? null]));
      touch('projects', { ...row, id: pmap.get(x), parent_id: x === id ? src.parent_id || null : pmap.get(p.parent_id) || null,
        name: x === id ? name || `${p.name} (copia)` : p.name, position: x === id ? pos : p.position, archived_at: null, trashed_at: null, deleted: 0 });
    }
    const all = Object.values(data.tasks).filter((t) => !t.deleted && pmap.has(t.project_id));
    const top = all.filter((t) => !t.parent_id || !all.some((x) => x.id === t.parent_id));
    const keep = new Set(top.filter((t) => t.status !== 'done').map((t) => t.id));
    for (const t of all) if (t.parent_id && keep.has(t.parent_id)) keep.add(t.id);
    const tmap = new Map([...keep].map((x) => [x, M.uuid()]));
    const now = Date.now();
    for (const tid of keep) {
      const t = data.tasks[tid];
      const { _base, rev, user_id, owner, ...rest } = t;
      touch('tasks', { ...rest, id: tmap.get(tid), project_id: pmap.get(t.project_id), parent_id: t.parent_id ? tmap.get(t.parent_id) || null : null,
        deps: (Array.isArray(t.deps) ? t.deps : []).map((d) => tmap.get(d)).filter(Boolean), assignees: [], remind: 'none', remind_offset: 0, remind_at: null,
        reminded_at: null, place: null, time_spent: 0, created_at: now, completed_at: t.status === 'done' ? t.completed_at : null, deleted: 0 });
    }
    return data.projects[pmap.get(id)];
  }
  // ── Preferenze dei progetti ─────────────────────────────────
  const prefs = () => data.prefs;
  function setPrefs(fn, flush = true) {
    const p = cleanPrefs(data.prefs);
    fn(p);
    p.updated_at = Math.max(Date.now(), (data.prefs.updated_at || 0) + 1);
    data.prefs = p;
    data.prefsDirty = 1;
    if (flush) changed();
  }
  function deleteProject(id) {
    const p = data.projects[id];
    if (!p) return;
    for (const t of allTasks()) if (t.project_id === id) touch('tasks', { ...t, project_id: null });
    // I sottoprogetti salgono al posto della madre eliminata.
    for (const c of allProjects()) if (c.parent_id === id) touch('projects', { ...c, parent_id: p.parent_id || null });
    touch('projects', { ...p, deleted: 1 });
  }

  // ── Eventi del calendario e sveglie ─────────────────────────
  const events = () => Object.values(data.events).filter((e) => !e.deleted && !inHidden(e));
  const event = (id) => data.events[id] || null;
  const alarms = () => Object.values(data.alarms).filter((a) => !a.deleted).sort((a, b) => a.time.localeCompare(b.time) || a.created_at - b.created_at);
  const alarm = (id) => data.alarms[id] || null;
  function saveEvent(fields) {
    const prev = fields.id ? data.events[fields.id] : null;
    if (prev && !canEdit(prev.project_id)) return deny(prev);
    if (fields.project_id && !canEdit(fields.project_id)) { deny(); fields = { ...fields, project_id: prev ? prev.project_id || null : null }; }
    const e = { id: M.uuid(), title: '', notes: '', location: '', start_date: M.today(), start_time: null, end_date: null, end_time: null,
      repeat: 'none', color: null, remind: 'none', remind_offset: 0, created_at: Date.now(), deleted: 0, ...(prev || {}), ...fields };
    if (e.end_date && e.end_date <= e.start_date) e.end_date = null;
    if (!e.start_time) e.end_time = null;
    if (e.remind === 'none') e.remind_offset = 0;
    return touch('events', e);
  }
  function deleteEvent(id) { const e = data.events[id]; if (e && !canEdit(e.project_id)) return deny(e); if (e) touch('events', { ...e, deleted: 1 }); }
  function saveAlarm(fields) {
    const prev = fields.id ? data.alarms[fields.id] : null;
    const a = { id: M.uuid(), label: '', time: '07:00', days: '', date: null, skip: null, enabled: 1, snooze: 10, created_at: Date.now(), deleted: 0, ...(prev || {}), ...fields };
    a.days = [...new Set(String(a.days || '').replace(/[^1-7]/g, ''))].sort().join('');
    // Una volta sola: suona la prossima volta che arriva quell'ora.
    if (!a.days && a.enabled && (!a.date || !M.nextAlarm(a))) a.date = M.onceDate(a.time);
    if (a.days) a.date = null;
    // Giorni saltati: solo per le sveglie che si ripetono, e solo da oggi in poi.
    a.skip = a.days ? M.skipList(a.skip).filter((d) => d >= M.today()).sort().join(',') || null : null;
    return touch('alarms', a);
  }
  function deleteAlarm(id) { const a = data.alarms[id]; if (a) touch('alarms', { ...a, deleted: 1 }); }

  // Un'azione può toccare più righe (sottotask, cascata del Gantt): si salva,
  // si ridisegna e si riprogrammano gli avvisi una volta sola, alla fine.
  let flushQueued = false;
  function changed() {
    if (hasServer()) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 700); }
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => { flushQueued = false; persist(); emit(); scheduleNative(); });
  }
  // Cancellazioni già sincronizzate e vecchie di 30 giorni: il server le
  // conserva, sul dispositivo non servono più.
  function dropOldTombstones() {
    const old = Date.now() - 30 * 86400000;
    for (const k of KINDS) for (const id in data[k]) {
      const r = data[k][id];
      if (r.deleted && !data.dirty[k][id] && (r.updated_at || 0) < old) { delete data[k][id]; delete data.base[k][id]; }
    }
  }
  function emit() { for (const fn of listeners) try { fn(); } catch (e) { console.error(e); } }

  // ── Copia e ripristino (backup.js) ──────────────────────────
  function putBackupLocal(local) {
    const written = [];
    try {
      for (const [key, value] of Object.entries(local)) {
        const old = localStorage.getItem(key);
        if (value === old) continue;
        localStorage.setItem(key, value);
        written.push([key, old]);
      }
    } catch (error) {
      // In ordine inverso si torna a occupare lo spazio di prima.
      for (const [key, old] of written.reverse()) {
        if (old === null) localStorage.removeItem(key);
        else localStorage.setItem(key, old);
      }
      throw new Error('Su questo dispositivo non c\'è abbastanza spazio per tutta la copia', { cause: error });
    }
  }

  // Righe già pronte, come le ha preparate il ripristino: niente regole di
  // saveTask, che sposterebbero date e sottotask. Torna quando sono al sicuro
  // (sul server, se c'è).
  async function putRows(rows, { prefs, local } = {}) {
    const connected = hasServer();
    const before = data, log = connected ? null : readLog();
    if (connected) {
      // L'indicazione per gli avvisi resta finché la coda non è partita.
      data.restoring = 1;
    } else {
      const copyKinds = (from) => Object.fromEntries(KINDS.map((k) => [k, { ...from[k] }]));
      data = { ...before, ...copyKinds(before), dirty: copyKinds(before.dirty), base: copyKinds(before.base) };
      localLog = [...log];
    }

    try {
      for (const kind of KINDS) for (const row of rows[kind] || []) touch(kind, { ...row }, connected);
      if (prefs) setPrefs((p) => Object.assign(p, cleanPrefs(prefs)), connected);
      if (connected) return syncAll();

      const values = { ...local };
      if (data.prefs !== before.prefs || KINDS.some((k) => rows[k]?.length)) values[KEY] = JSON.stringify(data);
      if (localLog[localLog.length - 1]?.id !== log[log.length - 1]?.id) values[LOG_KEY] = JSON.stringify(localLog);
      putBackupLocal(values);
      if (KEY in values) storageFull = false;
    } catch (error) {
      if (connected) throw error;
      data = before;
      localLog = log;
      throw new Error('Su questo dispositivo non c\'è abbastanza spazio per tutta la copia: non è stato cambiato nulla. Collega un server e riprova', { cause: error });
    }
    emit();
    scheduleNative();
  }
  // Manda tutto quello che manca e riprende il resto; se non ci riesce, errore.
  async function syncAll() {
    if (!hasServer()) return;
    const rejected = [];
    do {
      const batch = await sync();
      if (status.error) throw new Error(status.error);
      if (batch) rejected.push(...batch);
    } while (data.prefsDirty || KINDS.some((k) => Object.keys(data.dirty[k]).length));
    return rejected;
  }

  // ── Sincronizzazione ────────────────────────────────────────
  // Più righe di così non partono in una richiesta sola: il server ha un
  // limite di dimensione e di numero. Le altre partono subito dopo.
  const MAX_SEND = 4e6;
  const MAX_ROWS = { projects: 5000, tasks: 10000, events: 10000, alarms: 500 };
  function projectDepth(id) {
    let depth = 0;
    for (let p = project(id); p?.parent_id && depth < 5; p = project(p.parent_id)) depth++;
    return depth;
  }
  async function sync() {
    if (!hasServer()) return;
    if (syncing) return syncing;
    syncing = (async () => {
      const sent = emptyKinds();
      const body = { since: data.since || 0, ...Object.fromEntries(KINDS.map((k) => [k, []])) };
      const prefsSent = data.prefsDirty ? data.prefs.updated_at : null;
      if (prefsSent) body.prefs = data.prefs;
      if (data.restoring) body.restore = 1;
      let size = 0, more = false;
      // Prima i progetti, in ordine di profondità. Gli eventi sono elaborati
      // dal server prima dei progetti della stessa richiesta.
      // I progetti eliminati per ultimi, in una richiesta a parte: il server tocca
      // i task che vi trova ancora, e quelli spostati altrove devono essere già arrivati.
      for (const [kind, gone] of [...['projects', ...KINDS.filter((k) => k !== 'projects')].map((k) => [k, false]), ['projects', true]]) {
        const ids = Object.keys(data.dirty[kind]).filter((id) => kind !== 'projects' || !!data.projects[id]?.deleted === gone);
        if (gone && (more || size)) { more ||= ids.length > 0; break; }
        if (kind !== 'projects' && body.projects.length) { more ||= ids.length > 0; continue; }
        if (kind === 'projects') ids.sort((a, b) => projectDepth(a) - projectDepth(b));
        for (const id of ids) {
          const row = data[kind][id];
          if (!row) { delete data.dirty[kind][id]; continue; }
          const base = data.base[kind][id], out = base ? { ...row, _base: base } : row;
          const entrySize = JSON.stringify(out).length + 1;
          if ((size && size + entrySize > MAX_SEND) || body[kind].length >= MAX_ROWS[kind]) { more = true; break; }
          size += entrySize;
          body[kind].push(out);
          sent[kind][id] = row.updated_at;
        }
      }
      try {
        const res = await api('/api/sync', { body });
        for (const { kind, id } of res.rejected || []) {
          if (!(id in sent[kind]) || data[kind][id]?.updated_at !== sent[kind][id]) continue;
          const before = data.base[kind][id];
          if (before) data[kind][id] = before;
          else delete data[kind][id];
          delete data.dirty[kind][id];
          delete data.base[kind][id];
        }
        for (const kind of KINDS) {
          // Inviato e non più modificato nel frattempo: non è più "sporco"
          for (const id in sent[kind]) if (data[kind][id]?.updated_at === sent[kind][id]) { delete data.dirty[kind][id]; delete data.base[kind][id]; }
          for (const row of res[kind] || []) {
            const local = data[kind][row.id];
            // Cambiata qui e non ancora partita: andrà con la sua base, e le
            // due modifiche le unisce il server.
            if (local && data.dirty[kind][row.id] && data.base[kind][row.id] && !(row.id in sent[kind])) continue;
            if (local && data.dirty[kind][row.id] && local.updated_at > row.updated_at) continue;
            data[kind][row.id] = row;
          }
        }
        for (const c of res.conflicts || []) {
          data.conflicts = data.conflicts.filter((x) => !(x.kind === c.kind && x.id === c.id && x.field === c.field));
          data.conflicts.push({ ...c, at: Date.now() });
        }
        data.conflicts = data.conflicts.slice(-100);
        data.since = res.rev || data.since;
        if (res.me) data.me = res.me;
        if (prefsSent && data.prefs.updated_at === prefsSent) data.prefsDirty = 0;
        if (res.prefs && !data.prefsDirty && (res.prefs.updated_at || 0) >= (data.prefs.updated_at || 0)) data.prefs = cleanPrefs(res.prefs);
        data.lastSync = Date.now();
        if (data.restoring && !KINDS.some((k) => Object.keys(data.dirty[k]).length)) delete data.restoring;
        dropOldTombstones();
        status = { ...status, lastSync: data.lastSync, error: null, online: true };
        persist();
        emit();
        scheduleNative();
        if (more) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 0); }
        return res.rejected;
      } catch (e) {
        status = { ...status, error: e.message, online: navigator.onLine };
        emit();
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  }

  // ── Promemoria sull'app Android (AlarmManager) ──────────────
  // Si passa all'app l'elenco completo dei prossimi promemoria: l'app
  // cancella i vecchi e programma questi, anche dopo un riavvio.
  function scheduleNative() {
    if (!native?.setReminders) return;
    const now = Date.now();
    const list = tasks()
      .filter((t) => t.remind_at && t.remind !== 'none' && t.status !== 'done' && t.remind_at > now - 60000)
      .sort((a, b) => a.remind_at - b.remind_at)
      .slice(0, 400)
      .map((t) => ({ id: t.id, at: t.remind_at, title: t.title || 'Task', body: describe(t), alarm: t.remind === 'alarm' }));
    // Eventi: le prossime volte (30 giorni), ognuna con il suo id.
    for (const e of events()) {
      for (const r of M.eventReminders(e, now - 60000, 30, 10)) {
        list.push({ id: `ev:${e.id}:${r.start}`, at: r.at, title: e.title || 'Evento', body: describeEvent(e, r.start), alarm: e.remind === 'alarm', kind: 'event' });
      }
    }
    // Sveglie: la prossima; dopo che ha suonato l'app calcola da sola la
    // successiva (days, time, skip), anche se l'interfaccia resta chiusa.
    for (const a of alarms()) {
      const at = M.nextAlarm(a, now);
      if (at) list.push({ id: 'al:' + a.id, at, title: a.label || 'Sveglia', body: `Sveglia delle ${a.time} · ${M.daysLabel(a.days).toLowerCase()}`, alarm: true, kind: 'clock', time: a.time, days: a.days, skip: a.skip || '', snooze: a.snooze || 10 });
    }
    list.sort((x, y) => x.at - y.at);
    list.splice(450);
    // Pomodoro in corso: la fine arriva come notifica anche ad app chiusa.
    try {
      const p = JSON.parse(localStorage.getItem('raptor.pomo') || 'null');
      if (p && p.paused == null && p.end > now) list.push({ id: 'pomodoro', at: p.end, title: p.phase === 'work' ? 'Pomodoro finito' : 'Pausa finita', body: p.phase === 'work' ? `25 min su «${p.title}». Pausa di 5 minuti.` : 'Pronto per un altro pomodoro?', alarm: false });
    } catch {}
    try { native.setReminders(JSON.stringify(list)); } catch (e) { console.warn('setReminders', e); }
    // Promemoria per luogo: i task aperti con un luogo
    if (native.setPlaces) {
      const places = tasks().filter((t) => t.place && t.status !== 'done' && Number.isFinite(t.place.lat))
        .map((t) => ({ id: t.id, title: t.title || 'Task', name: t.place.name || '', lat: t.place.lat, lng: t.place.lng, radius: t.place.radius || 200, arrive: t.place.on !== 'leave' }));
      try { native.setPlaces(JSON.stringify(places)); } catch (e) { console.warn('setPlaces', e); }
    }
    // Widget «Oggi»: ritardi e task di oggi, già in ordine
    if (native.setWidget) {
      const t0 = M.today();
      const hm = new Date().toTimeString().slice(0, 5);
      const late = (t) => t.due_date < t0 || (t.due_date === t0 && t.due_time && t.due_time < hm);
      const items = tasks().filter((t) => t.status !== 'done' && t.due_date && t.due_date <= t0 && (!t.parent_id || t.due_date))
        .sort((a, b) => (late(b) - late(a)) || (a.due_time || '99').localeCompare(b.due_time || '99') || (a.priority || 9) - (b.priority || 9));
      const rows = items.map((t) => ({ title: t.title || 'Senza titolo', time: t.due_date < t0 ? '' : t.due_time || '', late: late(t) }));
      // Gli eventi di oggi non ancora finiti, al loro orario.
      for (const e of events()) {
        const o = M.occursOn(e, t0);
        if (!o || M.eventSpan(e, o.start).end < now) continue;
        const time = o.first && e.start_time ? e.start_time : '';
        const i = time ? rows.findIndex((r) => !r.late && (!r.time || r.time > time)) : rows.findIndex((r) => !r.late);
        rows.splice(i < 0 ? rows.length : i, 0, { title: '◷ ' + (e.title || 'Evento'), time, late: false });
      }
      try { native.setWidget(JSON.stringify({ date: t0, count: items.length, items: rows.slice(0, 5) })); } catch (e) { console.warn('setWidget', e); }
    }
  }

  // Azioni fatte dalla notifica o dalla sveglia dell'app mentre l'interfaccia
  // era chiusa (Fatto, Posticipa).
  function takeNativeActions() {
    if (!native?.takeActions) return;
    let actions = [];
    try { actions = JSON.parse(native.takeActions() || '[]'); } catch {}
    for (const a of actions) {
      const t = data.tasks[a.id];
      if (!t) continue;
      if (a.type === 'done' && t.status !== 'done') toggleDone(a.id);
      if (a.type === 'snooze' && a.at) touch('tasks', { ...t, remind_at: a.at, reminded_at: null });
    }
  }

  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  function describe(t) {
    const parts = [];
    if (t.due_date) {
      const d = M.parseYmd(t.due_date);
      const rel = t.due_date === M.today() ? 'Oggi' : t.due_date === M.addDays(M.today(), 1) ? 'Domani' : `${d.getDate()} ${MESI[d.getMonth()]}`;
      parts.push(rel + (t.due_time ? ' alle ' + t.due_time : ''));
    }
    const p = project(t.project_id);
    if (p) parts.push(p.name);
    return parts.join(' · ') || 'Promemoria';
  }

  function describeEvent(e, start = e.start_date) {
    const d = M.parseYmd(start);
    const rel = start === M.today() ? 'Oggi' : start === M.addDays(M.today(), 1) ? 'Domani' : `${d.getDate()} ${MESI[d.getMonth()]}`;
    const when = e.start_time ? `${rel} alle ${e.start_time}${e.end_time ? '–' + e.end_time : ''}` : `${rel}, tutto il giorno`;
    return [when, e.location].filter(Boolean).join(' · ');
  }

  // L'app scarica le sveglie dal server anche quando l'interfaccia è chiusa.
  function tellNativeServer() {
    if (!native?.setSyncServer) return;
    const s = server();
    try { native.setSyncServer(JSON.stringify(s && s.token ? { url: s.url, token: s.token } : null)); } catch (e) { console.warn('setSyncServer', e); }
  }

  function start() {
    if (!hasServer()) { purgeTrash(); dropOldTombstones(); persist(); }
    tellNativeServer();
    takeNativeActions();
    scheduleNative();
    if (hasServer()) sync();
    setInterval(() => { if (hasServer() && !document.hidden) sync(); }, 60000);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      takeNativeActions();
      if (hasServer()) sync();
    });
    window.addEventListener('online', () => { status.online = true; sync(); });
    window.addEventListener('offline', () => { status.online = false; emit(); });
  }

  window.RaptorStore = {
    isApp, native, api, fetchRaw, server, setServer, hasServer, sync, start, status: () => status,
    conflicts: () => (data.conflicts || []).filter((c) => data[c.kind]?.[c.id]),
    // Conflitto: tieni il valore rimasto (keep) o metti l'altro.
    resolveConflict(c, useOther) {
      data.conflicts = data.conflicts.filter((x) => x !== c && !(x.kind === c.kind && x.id === c.id && x.field === c.field));
      if (useOther) {
        const v = c.kept === 'mine' ? c.theirs : c.mine;
        const row = data[c.kind][c.id];
        let val = v;
        if (c.field === 'deps' && typeof v === 'string') { try { val = JSON.parse(v); } catch { val = []; } }
        if (row) touch(c.kind, { ...row, [c.field]: val });
      }
      persist(); emit();
    },
    events, event, saveEvent, deleteEvent, describeEvent, alarms, alarm, saveAlarm, deleteAlarm,
    canEdit, onDenied: (fn) => { onDenied = fn; }, me: () => data.me || null,
    tasks, projects, task, project, parent, children, saveTask, toggleDone, onShift: (fn) => { onShift = fn; }, snooze, deleteTask, saveProject, deleteProject, describe,
    allTasks, allProjects, archivedProjects, trashedProjects, family, owns, manages, archiveProject, trashProject, destroyProject, duplicateProject, TRASH_DAYS,
    prefs, setPrefs, snapshot: () => data, putRows, putBackupLocal, syncAll,
    takeNativeActions, scheduleNative, activity,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    resetLocal() { localStorage.removeItem(KEY); data = load(); emit(); },
  };
})();
