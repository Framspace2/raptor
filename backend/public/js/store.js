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
  // Browser condiviso: di chi sono i dati in memoria. Se in un'altra scheda esce, o entra
  // un'altra persona, da qui non si salva e non si manda più nulla, e si ricarica la pagina.
  const OWNER_KEY = 'raptor.owner';
  let owner = isApp ? null : localStorage.getItem(OWNER_KEY);
  const stale = () => owner !== null && localStorage.getItem(OWNER_KEY) !== owner;
  // Un ricaricamento alla volta: ripeterlo mentre è in corso può far cadere la scheda in
  // Chrome. Se dopo mezzo minuto la pagina è ancora qui (annullato), si può riprovare.
  let reloadedAt = -Infinity;
  const reload = () => {
    if (performance.now() - reloadedAt < 30000) return;
    reloadedAt = performance.now();
    location.reload();
  };
  const checkOwner = () => {
    if (!stale()) return;
    reload();
    throw new Error('In questo browser è cambiato l\'account: ricarico la pagina');
  };
  if (!isApp) window.addEventListener('storage', () => { if (stale()) reload(); });

  const KINDS = ['tasks', 'projects', 'events', 'alarms'];
  const emptyKinds = () => Object.fromEntries(KINDS.map((k) => [k, {}]));
  let data = load();
  const listeners = new Set(), movers = new Set();
  let syncTimer = null, syncing = null;
  // Cambia a ogni collegamento o scollegamento: riconosce le risposte e i
  // ripristini iniziati col server di prima.
  let link = 0;
  // L'ultima revisione vista su questo server prima di scollegarsi (vedi relink), o 0.
  let seenBefore = 0;
  // Collegamento finito, anche se la memoria piena non lascia togliere il segno.
  let linked = false;
  const unlinked = () => new Error('Il server è stato scollegato');
  let status = { online: navigator.onLine, lastSync: data.lastSync || 0, error: null };

  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (d && d.tasks && d.projects) {
        d.base = d.base || {}; d.dirty = d.dirty || {}; d.tries = d.tries || {}; d.conflicts = d.conflicts || [];
        for (const k of KINDS) { d[k] = d[k] || {}; d.base[k] = d.base[k] || {}; d.dirty[k] = d.dirty[k] || {}; d.tries[k] = d.tries[k] || {}; }
        // Più utenti: una volta si riprende tutto per avere permessi e persone dei progetti.
        if (!d.mu) { d.since = 0; d.mu = 1; }
        d.prefs = cleanPrefs(d.prefs);
        return d;
      }
    } catch {}
    return { ...emptyKinds(), since: 0, dirty: emptyKinds(), base: emptyKinds(), tries: emptyKinds(), conflicts: [], lastSync: 0, prefs: cleanPrefs(null) };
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
    if (stale()) return;
    absorb();
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
      if (!isApp) { localStorage.setItem(TAB_KEY, TAB); savedAt = Date.now(); }
      storageFull = false;
    } catch (e) {
      console.warn('persist', e);
      if (!storageFull) { storageFull = true; window.dispatchEvent(new Event('raptor-storage-full')); }
    }
  }

  // Più schede dello stesso browser scrivono la stessa memoria, ognuna per intero.
  // Prima di scrivere o di mandare si prende quello che un'altra ha lasciato in coda:
  // chiudendola, o uscendo da qui, non si perde. borrowed: le righe prese da lì e non
  // toccate qui, per cui decide ancora l'altra scheda.
  const TAB_KEY = 'raptor.writer', TAB = M.uuid(), borrowed = new Map();
  let savedAt = Date.now();
  // Anche quello già in coda all'apertura: la scheda che l'ha scritto può essere ancora viva.
  function borrow() {
    borrowed.clear();
    if (!isApp) for (const kind of KINDS) for (const id in data.dirty[kind]) borrowed.set(kind + ':' + id, data[kind][id]?.updated_at);
  }
  borrow();
  function absorb() {
    if (isApp || owner === null || stale() || localStorage.getItem(TAB_KEY) === TAB) return;
    let disk = null;
    try { disk = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch {}
    if (!disk?.dirty || !disk.base) return;
    for (const kind of KINDS) {
      const theirs = disk[kind] || {}, queue = disk.dirty[kind] || {}, key = (id) => kind + ':' + id;
      for (const id of new Set([...Object.keys(queue), ...Object.keys(data.dirty[kind]).filter((x) => borrowed.has(key(x)))])) {
        const row = theirs[id], mine = data[kind][id], base = disk.base[kind]?.[id];
        const following = data.dirty[kind][id] && borrowed.get(key(id)) === mine?.updated_at;
        if (!row || !isRow(kind, row) || (data.dirty[kind][id] && !following) || (following && queue[id] && row.updated_at === mine.updated_at)) continue;
        // Già arrivata qui passando dal server.
        if (queue[id] && !following && mine && base && typeof base === 'object' && Object.keys(changes(row, base)).every((f) => JSON.stringify(mine[f] ?? null) === JSON.stringify(row[f] ?? null))) continue;
        settle(kind, id);
        borrowed.delete(key(id));
        data[kind][id] = row;
        if (!queue[id]) continue; // l'altra scheda l'ha già mandata
        data.dirty[kind][id] = queue[id];
        if (base !== undefined) data.base[kind][id] = base;
        if (disk.tries?.[kind]?.[id]) data.tries[kind][id] = disk.tries[kind][id];
        borrowed.set(key(id), row.updated_at);
      }
    }
    if (disk.prefsDirty && (disk.prefs?.updated_at || 0) > (data.prefs.updated_at || 0)) { data.prefs = cleanPrefs(disk.prefs); data.prefsDirty = 1; }
    // Solo i conflitti nuovi: uno già risolto qui non torna.
    for (const c of disk.conflicts || []) if (c.at > savedAt && !data.conflicts.some((x) => x.kind === c.kind && x.id === c.id && x.field === c.field)) data.conflicts.push(c);
  }

  function server() {
    if (!isApp) return { url: '', token: null };
    try { return JSON.parse(localStorage.getItem(SERVER_KEY) || 'null'); } catch { return null; }
  }
  // linking: collegamento non ancora finito. Finché c'è, prima di ogni invio si
  // chiede al server quali id si possono usare (vedi relink). Sta accanto
  // all'indirizzo: non si è mai collegati con tutto in coda e senza il segno.
  function setServer(cfg) {
    let known = false; // le righe già allineate sono come le ha il server che si lascia
    const old = server(), write = (s) => localStorage.setItem(SERVER_KEY, JSON.stringify({ ...s, linking: 1 }));
    if (old && !old.linking) {
      // home: il server e la persona dell'ultimo collegamento finito. shared:
      // di chi e con chi sono i progetti condivisi; un altro server li dà tutti miei.
      if (data.me) {
        const shared = Object.values(data.projects).filter((p) => p.people?.length > 1 || p.owner || !owns(p)).map(({ id, role, owner, people, was }) => [id, { role, owner, people, ...(was && { was }) }]);
        data.home = { url: old.url, me: data.me, since: data.since, shared: Object.fromEntries(shared) };
        known = true;
        persist();
      }
      // Se l'app si chiude prima della fine, si riparte da qui col controllo. A memoria
      // piena si va avanti lo stesso: scollegare deve riuscire.
      try { write(old); } catch {}
    }
    // Si torna lì, e il server di mezzo li aveva presi come solo miei.
    if (cfg && cfg.url === data.home?.url) for (const id in data.home.shared) {
      const p = data.projects[id];
      if (p?.role === 'owner' && !p.owner) Object.assign(p, data.home.shared[id]);
    }
    // Cambiando server si riparte da zero col pull, tenendo i task locali
    // come modifiche da inviare.
    link++;
    syncing = null;
    linked = false;
    data.since = 0;
    delete data.again;
    for (const k of KINDS) for (const id in data[k]) {
      if (known && !data.dirty[k][id] && isRow(k, data[k][id])) data.base[k][id] = 2;
      data.dirty[k][id] = 1;
    }
    persist();
    if (cfg) write(cfg);
    else localStorage.removeItem(SERVER_KEY);
    tellNativeServer();
    emit();
  }
  const hasServer = () => !!server();

  // network: il server non è stato raggiunto (diverso da un suo rifiuto).
  const unreachable = (e) => Object.assign(new Error(e.name === 'AbortError' ? 'Il server non risponde' : 'Server non raggiungibile', { cause: e }), { network: true });
  const notRaptor = () => Object.assign(new Error('Il server non ha risposto come previsto'), { network: true });
  const READ_TIMEOUT = 300000;
  async function api(path, opts = {}) {
    checkOwner();
    const s = server();
    if (!s) throw new Error('Nessun server collegato');
    const headers = { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) };
    if (s.token) headers.Authorization = 'Bearer ' + s.token;
    // Nel browser la sessione può essere passata a un altro prima che questa scheda lo
    // sappia: il server rifiuta. anyUser: la domanda è proprio chi c'è.
    if (owner !== null && !opts.anyUser) headers['X-Raptor-User'] = owner;
    // Una rete appesa non deve bloccare per sempre la sincronizzazione, nemmeno a metà risposta.
    const ctrl = new AbortController();
    let timer = setTimeout(() => ctrl.abort(), opts.timeout || 20000);
    let res, json;
    try {
      res = await fetch(s.url + path, {
        method: opts.method || (opts.body ? 'POST' : 'GET'),
        headers, body: opts.body ? JSON.stringify(opts.body) : undefined,
        credentials: s.token ? 'omit' : 'same-origin', signal: ctrl.signal,
      });
      clearTimeout(timer);
      timer = setTimeout(() => ctrl.abort(), READ_TIMEOUT);
      // Un proxy o la pagina di accesso di una rete Wi-Fi possono rispondere 200 al
      // posto del server, e una risposta può arrivare troncata: non è un esito.
      json = await res.json().catch(() => (res.ok ? null : {}));
    } catch (e) {
      throw unreachable(e);
    } finally { clearTimeout(timer); }
    checkOwner(); // può essere cambiato mentre si aspettava
    if (res.status === 401 && !isApp && !path.startsWith('/api/login')) { location.href = '/login.html'; throw new Error('Sessione scaduta'); }
    if (json?.other_user) reload();
    if (!res.ok) throw Object.assign(new Error(json.error || `Errore ${res.status}`), { status: res.status });
    if (!json || typeof json !== 'object') throw notRaptor();
    return json;
  }

  // Richiesta senza JSON (allegati): stessa autenticazione di api().
  async function fetchRaw(path, opts = {}) {
    checkOwner();
    const s = server();
    if (!s) throw new Error('Nessun server collegato');
    const headers = { ...(opts.headers || {}) };
    if (s.token) headers.Authorization = 'Bearer ' + s.token;
    if (owner !== null) headers['X-Raptor-User'] = owner;
    // Come api(): una rete appesa non resta in attesa per sempre. Tempo largo
    // per gli invii, che su una linea lenta durano minuti.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.body ? 600000 : 120000);
    let res;
    try {
      res = await fetch(s.url + path, { method: opts.method || 'GET', headers, body: opts.body, cache: opts.cache, credentials: s.token ? 'omit' : 'same-origin', signal: ctrl.signal });
    } catch (e) {
      throw unreachable(e);
    } finally { clearTimeout(timer); }
    if (!res.ok) { const j = await res.json().catch(() => ({})); throw Object.assign(new Error(j.error || `Errore ${res.status}`), { status: res.status }); }
    // La rete può cadere anche mentre si legge la risposta.
    for (const read of ['blob', 'json']) { const get = res[read].bind(res); res[read] = () => get().catch((e) => { throw e.name === 'SyntaxError' ? e : unreachable(e); }); }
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
  // La riga da cui si è partiti. 1: la base è la riga stessa, ripristinata
  // senza server e non più toccata (una copia intera raddoppierebbe lo spazio).
  // 2: lo stesso per una riga uguale a quella del server da cui ci si è scollegati (home).
  const baseOf = (kind, id) => (typeof data.base[kind][id] === 'number' ? data[kind][id] : data.base[kind][id]);
  // Partita senza sapere com'è finita (rete caduta, risposta persa): il server può
  // avere già una di queste versioni, e la modifica dopo parte da lì (ADR 0018).
  // tries: { tipo: { id: [versione, …] } }; di ogni versione solo i campi diversi dalla
  // base, o tutti se la riga è nuova. 1: la riga com'è adesso, non più toccata.
  const MAX_TRIES = 5;
  const changes = (row, base) => Object.fromEntries(Object.entries(row).filter(([k, v]) => k !== 'updated_at' && (!base || JSON.stringify(v ?? null) !== JSON.stringify(base[k] ?? null))));
  function rememberTry(kind, id) {
    const tries = data.tries[kind][id] || [];
    if (tries.includes(1)) return;
    // Oltre il limite restano la prima, partita quando la rete è caduta, e le ultime.
    data.tries[kind][id] = [...tries.slice(0, 1), ...tries.slice(1).slice(2 - MAX_TRIES), 1];
  }
  // Non c'è più niente in sospeso per questa riga.
  function settle(kind, id) { for (const x of [data.dirty, data.base, data.tries]) delete x[kind][id]; }
  // Nella coda (dirty) 1 è una modifica normale, 2 una riga della copia (copy)
  // che nessuno ha più toccato: il server le tratta con regole diverse.
  function touch(kind, row, flush = true, copy = false) {
    const prev = data[kind][row.id];
    const tries = data.tries[kind][row.id];
    if (prev && tries?.includes(1)) data.tries[kind][row.id] = tries.map((x) => (x === 1 ? changes(prev, baseOf(kind, row.id)) : x));
    // Prima modifica dopo l'ultimo sync: si ricorda com'era, per l'unione sul server.
    if (!data.dirty[kind][row.id]) { settle(kind, row.id); data.base[kind][row.id] = prev ? { ...prev } : null; }
    // _copy: quella base viene da una copia, non da un server.
    else if (data.base[kind][row.id] === 1) data.base[kind][row.id] = { ...prev, _copy: 1 };
    // _off: quella base vale solo per il server di home (vedi relink).
    else if (data.base[kind][row.id] === 2) data.base[kind][row.id] = { ...prev, _off: 1 };
    row.updated_at = Math.max(Date.now(), (prev?.updated_at || 0) + 1);
    if (!hasServer()) logLocal(kind, prev, row, flush);
    data[kind][row.id] = row;
    data.dirty[kind][row.id] = copy ? 2 : 1;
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
    // Un ripristino (flush false) scrive migliaia di voci: non prende il posto di quelle già qui.
    if (!flush && log.length >= 3000) return;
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
  const deny = (row, gone) => { if (onDenied) onDenied(gone); return row; };
  // Di quello che non si vede più resta solo un avviso (vedi isRow): scrivendoci sopra
  // diventerebbe un'eliminazione con tutti i campi, che poi partirebbe.
  const vanished = (kind, prev) => !!prev && !isRow(kind, prev);
  function saveTask(fields) {
    const prev = fields.id ? data.tasks[fields.id] : null;
    if (vanished('tasks', prev)) return deny({ ...prev, ...fields }, true);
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
    if (vanished('projects', prev)) return deny({ ...prev, ...fields }, true);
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
  // Un sottoprogetto creato da un altro dentro un mio progetto ha role «owner»
  // (il permesso viene dalla madre) ma anche owner, il nome di chi l'ha creato:
  // lo gestisco, ma non è mio e non lo elimino.
  const fullRole = (p) => !!p && (!p.role || p.role === 'owner');
  const owns = (p) => fullRole(p) && !p.owner;
  const manages = (p) => fullRole(p) || p?.role === 'admin';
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
  // Elimina per sempre: progetto, sottoprogetti, task ed eventi. I sottoprogetti
  // di altri restano: il server li fa salire in cima.
  function destroyProject(id) {
    if (!owns(data.projects[id])) return deny(null);
    const ids = new Set(family(id).filter((x) => owns(data.projects[x])));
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
    if (!owns(p)) return deny(null);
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
    if (vanished('events', prev)) return deny({ ...prev, ...fields }, true);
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
  // conserva, sul dispositivo non servono più. Se un server non c'è mai stato, le
  // righe nate qui non le aspetta nessuno: senza questo la memoria del telefono
  // crescerebbe sempre. Quelle di una copia hanno una base: il loro server le ha.
  function dropOldTombstones() {
    if (data.moved) data.moved = recentMoves();
    const old = Date.now() - 30 * 86400000, alone = !hasServer() && !data.me && !data.home;
    for (const k of KINDS) for (const id in data[k]) {
      const r = data[k][id];
      if (r.deleted && ((alone && !data.base[k][id]) || !data.dirty[k][id]) && (r.updated_at || 0) < old) { delete data[k][id]; settle(k, id); }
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
  // (sul server, se c'è). from: il collegamento per cui sono state preparate.
  // prefsAt: di quando sono le preferenze della copia.
  // bases: le righe come stavano sul server prima del controllo degli id. Una
  // che lì non c'era parte come nuova, anche se nel frattempo è arrivata qui ed
  // è stata toccata.
  // Un avviso di «non più visibile» ha solo l'id: non è una riga.
  const isRow = (kind, r) => kind === 'alarms' || !r.deleted || 'project_id' in r || 'color' in r;
  async function putRows(rows, { prefs, prefsAt, local, link: from = link, bases } = {}) {
    if (from !== link) throw unlinked();
    const connected = hasServer();
    const before = data, log = connected ? null : readLog();
    if (!connected) {
      const copyKinds = (from) => Object.fromEntries(KINDS.map((k) => [k, { ...from[k] }]));
      data = { ...before, ...copyKinds(before), dirty: copyKinds(before.dirty), base: copyKinds(before.base), tries: copyKinds(before.tries) };
      localLog = [...log];
    }

    try {
      for (const kind of KINDS) for (const row of rows[kind] || []) {
        const prev = before[kind][row.id], added = !connected && !(prev && isRow(kind, prev)), fresh = !data.dirty[kind][row.id];
        // was non viene dal server: resta finché il progetto non torna mio (vedi sync).
        const was = data[kind][row.id]?.was && { was: 1 };
        touch(kind, { ...row, ...was }, connected, connected);
        if (connected && bases && (fresh || !bases[kind][row.id])) {
          data.base[kind][row.id] = bases[kind][row.id] ? { ...bases[kind][row.id], ...was } : null;
          delete data.tries[kind][row.id];
        }
        // Senza server non si sa se altrove è già cambiata: al collegamento
        // conta solo quello che si modifica da qui in poi.
        if (added) data.base[kind][row.id] = 1;
      }
      if (prefs) {
        setPrefs((p) => Object.assign(p, cleanPrefs(prefs)), connected);
        // Lo stesso per le preferenze: valgono da quando è stata fatta la copia,
        // o dall'ultima modifica fatta qui se è più recente.
        if (!connected) data.prefs.updated_at = Math.max(before.prefsDirty ? before.prefs.updated_at : 0, Math.min(Number(prefsAt) || 1, Date.now()));
      }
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
      throw Object.assign(new Error('Su questo dispositivo non c\'è abbastanza spazio per tutta la copia: non è stato cambiato nulla. Collega un server e riprova', { cause: error }), { unchanged: true });
    }
    emit();
    scheduleNative();
  }
  // Righe di questo dispositivo che il server ha perso o ha più vecchie: tornano in
  // coda come modifiche normali, con la loro data. bases: come stanno sul server.
  // links: id che ora sono di un altro → quelli nuovi. Chi li cita si corregge; la
  // riga cambia id se quello nuovo qui non c'è già (vedi moveIds).
  // Restituisce se degli id sono cambiati.
  function resend(rows, bases, links = {}) {
    const moves = {};
    for (const kind in links) for (const id in links[kind]) {
      if (data[kind][id] && !data[kind][links[kind][id]]) (moves[kind] = moves[kind] || Object.create(null))[id] = links[kind][id];
    }
    const moved = Object.keys(moves).length > 0, to = (kind, x) => (links[kind] && links[kind][x]) || x;
    if (KINDS.some((k) => Object.keys(links[k] || {}).length)) {
      for (const kind of KINDS) {
        const late = new Set((rows[kind] || []).map((r) => r.id));
        for (const id in data[kind]) {
          const row = data[kind][id];
          if (row.deleted || (bases[kind][id] && !late.has(to(kind, id)))) continue;
          if (row.project_id) row.project_id = to('projects', row.project_id);
          if (row.parent_id) row.parent_id = to(kind, row.parent_id);
          if (Array.isArray(row.deps)) row.deps = row.deps.map((x) => to('tasks', x));
        }
      }
      if (moved) moveIds(moves);
    }
    for (const kind of KINDS) for (const { id } of rows[kind] || []) {
      if (!data[kind][id]) continue;
      if (!data.dirty[kind][id] || !bases[kind][id]) { settle(kind, id); data.base[kind][id] = bases[kind][id] ? { ...bases[kind][id] } : null; }
      data.dirty[kind][id] = data.dirty[kind][id] || 1;
    }
    persist();
    return moved;
  }
  const queued = () => KINDS.some((k) => Object.keys(data.dirty[k]).length);
  // C'è ancora qualcosa da mandare o da rileggere.
  const pending = () => !!data.prefsDirty || data.again != null || queued();
  // Modifiche fatte qui, o in un'altra scheda, che il server non ha: uscendo si perdono.
  function unsent() {
    absorb();
    return !!data.prefsDirty || KINDS.some((k) => Object.keys(data.dirty[k]).some((id) => data[k][id] && isRow(k, data[k][id])));
  }
  // Manda tutto quello che manca e riprende il resto; se non ci riesce, errore.
  // rejected: righe della copia rifiutate. moved: gli id cambiati nell'attesa,
  // { vecchio: nuovo }; chi ne aveva uno da parte lo traduce prima di usarlo.
  async function syncAll() {
    if (!hasServer()) return { rejected: [], moved: {} };
    const from = link, rejected = [], moved = {};
    const off = onMove((ids) => {
      for (const id in moved) if (ids[moved[id]]) moved[id] = ids[moved[id]];
      Object.assign(moved, ids);
    });
    try {
      do {
        const batch = await sync();
        if (link !== from) throw unlinked();
        if (status.error) throw new Error(status.error);
        if (batch) rejected.push(...batch);
      } while (pending());
    } finally { off(); }
    return { rejected, moved };
  }
  const onMove = (fn) => { movers.add(fn); return () => movers.delete(fn); };
  // Un id nuovo, della stessa forma di quello che sostituisce.
  const newId = (id) => (M.EXTERNAL_ID.test(id) ? id.slice(0, 3) + (M.uuid() + M.uuid()).replace(/-/g, '').slice(0, 40) : M.uuid());
  // Cambia l'id a righe in coda. moves: { tipo: { vecchio: nuovo } }.
  // Chi conserva un id fuori da data lo aggiorna (onMove), e una riga mai
  // arrivata non si sovrascrive con quella ricevuta (sync).
  const recentMoves = () => Object.fromEntries(Object.entries(data.moved || {}).filter(([, m]) => m.at > Date.now() - 3 * DAY));
  function moveIds(moves) {
    // I tocchi già fatti sulle notifiche valgono per l'id di prima; quelli su una
    // notifica ancora a schermo si traducono (data.moved), per qualche giorno.
    takeNativeActions();
    const recent = Object.entries(recentMoves()).map(([id, m]) => [id, { ...m, to: moves.tasks?.[m.to] || m.to }]);
    data.moved = Object.fromEntries([...recent, ...Object.entries(moves.tasks || {}).map(([id, to]) => [id, { to, at: Date.now() }])]);
    const all = Object.assign({}, ...Object.values(moves));
    const to = (kind, id) => (moves[kind] && moves[kind][id]) || id;
    for (const kind in moves) for (const id in moves[kind]) {
      const next = moves[kind][id];
      // Lo stesso oggetto: chi tiene aperta la riga la segue da solo.
      data[kind][id].id = next;
      for (const rows of [data[kind], data.base[kind], data.dirty[kind]]) if (id in rows) { rows[next] = rows[id]; delete rows[id]; }
      delete data.tries[kind][id]; // con l'id nuovo non è mai partita
    }
    // I riferimenti cambiano solo nelle righe in coda: in una già allineata
    // quell'id può essere la riga di un altro, ricevuta dal server.
    const deps = (list) => (Array.isArray(list) ? list.map((x) => to('tasks', x)) : list);
    for (const kind of KINDS) for (const id in data.dirty[kind]) for (const row of [data[kind][id], data.base[kind][id], ...(data.tries[kind][id] || [])]) {
      if (!row || typeof row !== 'object') continue;
      row.id = id;
      if (row.project_id) row.project_id = to('projects', row.project_id);
      if (row.parent_id) row.parent_id = to(kind, row.parent_id);
      if (row.deps) row.deps = deps(row.deps);
    }
    // Le dipendenze sono l'unico riferimento che può partire prima di ciò che
    // cita: un mio task già arrivato si corregge, come modifica normale.
    for (const t of allTasks()) {
      const p = t.project_id && data.projects[t.project_id];
      if (data.dirty.tasks[t.id] || (p && !fullRole(p)) || !Array.isArray(t.deps) || !t.deps.some((x) => to('tasks', x) !== x)) continue;
      touch('tasks', { ...t, deps: deps(t.deps) }, false);
    }
    const p = data.prefs, swap = (x) => to('projects', x);
    if ([...p.fav, ...p.closed, ...p.nosubs, ...Object.keys(p.views)].some((x) => swap(x) !== x)) {
      const change = (q) => { for (const k of ['fav', 'closed', 'nosubs']) q[k] = q[k].map(swap); q.views = Object.fromEntries(Object.entries(q.views).map(([x, v]) => [swap(x), v])); };
      // Già da inviare: tengono la loro data. Altrimenti il server ha ancora l'id di prima.
      if (data.prefsDirty) change(p); else setPrefs(change, false);
    }
    for (const c of data.conflicts) c.id = to(c.kind, c.id);
    persist();
    for (const fn of movers) try { fn(all); } catch (e) { console.error(e); }
    emit();
    scheduleNative();
  }
  // Prima di mandare qualcosa a un server appena collegato: di chi è lì ogni id del
  // telefono. Lo decide /api/backup/check; qui si cambiano gli id, si toglie quello
  // che non è più accessibile, e si stacca dai progetti che ora leggerebbe qualcun
  // altro. Si può ripetere. Restituisce le righe che sul server non ci sono, per
  // tipo, o null se non si può mandare.
  async function relink(from) {
    // Un altro server o un altro account: le righe com'erano su quello di prima non
    // dicono cosa è cambiato qui, e vale la più recente.
    const forgetHome = () => { for (const k of KINDS) for (const id in data.base[k]) if (data.base[k][id] === 2 || data.base[k][id]?._off) { delete data.base[k][id]; delete data.tries[k][id]; } };
    const { url } = server(), there = data.home?.url === url, all = Object.values(data.projects);
    const rows = (k) => Object.values(data[k]).filter((r) => isRow(k, r));
    // Un progetto di un altro: nome utente del proprietario e, se il server è quello
    // di prima, il suo numero, che resta anche se cambia nome.
    const owner = (p) => {
      const first = p.people?.[0];
      if (first && first.name === p.owner) return [first.username, ...(there ? [first.id] : [])];
      return typeof p.theirs === 'string' ? [p.theirs] : [];
    };
    const inside = (k) => rows(k).map((r) => [r.id, r.project_id || null]);
    let here, view = null;
    try {
      // was: progetti che erano miei e ora sono di un altro. Serve sapere cosa ci vede già.
      if (all.some((p) => p.was)) view = await api('/api/sync?since=0', { timeout: 120000 });
      here = await api('/api/backup/check', { timeout: 120000, body: {
        link: 1, user: null, people: [], comments: [], attachments: [],
        projects: rows('projects').map((p) => (p.theirs || p.owner || !owns(p) ? [p.id, 0, ...owner(p)] : [p.id, 1])),
        tasks: inside('tasks'), events: inside('events'), alarms: rows('alarms').map((a) => a.id),
      } });
      // Un 200 può venire da altro, come la pagina d'accesso di un Wi-Fi.
      if (!here?.ids || (view && !view.tasks)) throw notRaptor();
    } catch (e) {
      if (link !== from) return null;
      if (e.status === 404) { // server di prima: gli id restano questi
        if (!there) forgetHome();
        seenBefore = 0;
        return {};
      }
      status = { ...status, error: e.message, online: navigator.onLine };
      emit();
      return null;
    }
    if (link !== from) return null;

    const { ids, vacant = {}, seen = {} } = here, same = there && data.home.me === here.me;
    if (!same) forgetHome();
    seenBefore = same ? data.home.since || 0 : 0;
    const moves = Object.fromEntries(KINDS.map((k) => [k, Object.create(null)]));
    const kept = new Set(), gone = new Set(), loose = new Set();
    let hidden = 0, copies = 0;
    // Era mio (was) il progetto, o uno di quelli che lo contengono.
    const lost = (pid) => { for (let p = data.projects[pid], n = 0; p && n < 10; p = data.projects[p.parent_id], n++) if (p.was) return true; return false; };
    // Arrivati da un server, di un'altra persona: non diventano copie mie.
    const foreign = new Set(all.filter((p) => !fullRole(p) && !p.theirs && !lost(p.id)).map((p) => p.id));
    // La riga viene da un server, non da una copia né da questo telefono.
    const arrived = (k, id) => { const b = data.base[k][id]; return b !== null && b !== 1 && !b?._copy; };
    const drop = (k, id) => { gone.add(id); delete data[k][id]; settle(k, id); };
    const copy = (k, id, to) => {
      moves[k][id] = to && !data[k][to] ? to : newId(id);
      delete data[k][id].was;
      copies++;
    };
    // Stesso account: un task o un evento di un altro, che era con me nel progetto,
    // resta quello anche se è stato spostato. Se il progetto era solo mio, la riga
    // era mia, e quell'id nel frattempo l'ha preso un altro. In un progetto altrui
    // resta solo se lo vedo ancora.
    const still = (k, id, pid) => {
      if (!same || !pid || pid in moves.projects || foreign.has(id) || lost(pid) || !arrived(k, id)) return false;
      const people = data.projects[pid]?.people || [];
      return people.length > 1 && (id in seen ? people.some((u) => u.id === seen[id]) : !foreign.has(pid));
    };
    const equal = (a, b) => Object.keys(a).every((f) => f === 'updated_at' || JSON.stringify(a[f] ?? null) === JSON.stringify(b[f] ?? null));

    // Prima i progetti, dalle madri: i task seguono quello che succede a loro.
    for (const k of KINDS.slice().sort((a, b) => (b === 'projects') - (a === 'projects'))) {
      const box = k === 'projects' ? 'parent_id' : 'project_id', list = k === 'alarms' || !view ? null : new Map(view[k].map((r) => [r.id, r]));
      const order = Object.keys(data[k]);
      if (k === 'projects') { const depth = new Map(order.map((id) => [id, projectDepth(id)])); order.sort((a, b) => depth.get(a) - depth.get(b)); }
      for (const id of order) {
        const row = data[k][id], pid = row[box];
        if (id in ids) {
          if (still(k, id, pid)) { kept.add(id); continue; }
          if (foreign.has(k === 'projects' ? id : pid)) { if (!row.deleted) hidden++; drop(k, id); continue; }
          if (row.deleted) { drop(k, id); continue; }
          copy(k, id, ids[id]);
        }
        if (!list || row.deleted || !lost(pid) || pid in moves.projects || (vacant.projects?.includes(pid) && !(pid in ids))) continue;
        // In un progetto che era mio: resta lì solo quello che c'è già, com'è. Se invece sul
        // server quell'id è libero, il progetto parte come nuovo e lì non legge nessun altro.
        // Una riga cambiata qui (con una base) non basta che là sia più recente: si unirebbero.
        const there = list.get(id);
        if (there && !there.deleted && !(id in moves[k])) {
          if (there[box] === pid && ((there.updated_at >= row.updated_at && (data.base[k][id] || 2) === 2) || equal(there, row))) continue;
          copy(k, id);
        }
        row[box] = null;
        loose.add(id);
      }
    }
    // Righe mie rimaste in un progetto, o sotto un task, che si è tolto: si staccano.
    // Per quelle già arrivate decide il server, salvo che quel posto ora lo veda
    // con un altro proprietario.
    const leave = (k, row, f) => { if (gone.has(row[f]) && (!arrived(k, row.id) || row[f] in seen)) { row[f] = null; loose.add(row.id); } };
    for (const p of Object.values(data.projects)) leave('projects', p, 'parent_id');
    for (const k of ['tasks', 'events']) for (const r of Object.values(data[k])) leave(k, r, 'project_id');
    for (const t of Object.values(data.tasks)) {
      leave('tasks', t, 'parent_id');
      // Un sottotask seguirebbe il padre.
      if (loose.has(t.id) && t.parent_id && (data.tasks[t.parent_id]?.project_id || null) !== (t.project_id || null)) t.parent_id = null;
    }
    // Sul server non c'è nessuna riga con quell'id: parte come nuova, e se intanto
    // lo prende un altro non gli si scrive sopra (vedi taken in sync). Vale per questo
    // invio: la base salvata serve se si torna al server di prima. Può essere già
    // partita in un tentativo di prima: torna in coda.
    const fresh = Object.fromEntries(KINDS.map((k) => [k, new Set()]));
    for (const k of KINDS) for (const id of vacant[k] || []) {
      if (!data[k][id] || kept.has(id)) continue;
      fresh[k].add(moves[k][id] || id);
      if (!data[k][id].deleted) data.dirty[k][id] = data.dirty[k][id] || 1;
    }
    // Le righe del server con gli id di prima possono essere già passate, saltate
    // perché qui c'erano le mie: si rilegge tutto.
    if ((copies || gone.size) && data.since) data.again = 0;
    if (hidden) data.lost = { ...data.lost, hidden: (data.lost?.hidden || 0) + hidden };
    if (copies) data.lost = { ...data.lost, copies: (data.lost?.copies || 0) + copies };
    if (copies) moveIds(moves);
    return fresh;
  }
  // Cosa è successo alle righe collegando un server, in numeri: deleted, righe della
  // copia già eliminate lì; hidden, tolte da qui; copies, salvate con un altro id; denied, modifiche
  // rifiutate perché manca il permesso (anche senza collegare nulla). Si dice una volta.
  function takeLost() {
    const lost = data.lost || null;
    if (lost) { delete data.lost; persist(); }
    return lost;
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
    const from = link;
    syncing = (async () => {
      const fresh = server().linking && !linked ? await relink(from) : {};
      if (!fresh) {
        if (link === from) syncing = null;
        return;
      }
      // Un avviso di «non più visibile» (vedi isRow) non è un'eliminazione: non si manda.
      // Si tolgono tutti insieme, o un task tornato visibile sembrerebbe senza il suo progetto.
      for (const k of KINDS) for (const id in data.dirty[k]) {
        if (data[k][id] && !isRow(k, data[k][id])) settle(k, id);
      }
      absorb();
      const sent = emptyKinds(), copied = emptyKinds();
      // Una riga ricevuta e saltata perché era in coda: a coda vuota si rilegge da lì.
      const again = data.again != null && !queued();
      const body = { since: again ? data.again : data.since || 0, ...Object.fromEntries(KINDS.map((k) => [k, []])) };
      // Il server può essere tornato a un Backup mentre si era scollegati.
      if (server().linking && !linked && seenBefore) body.seen = seenBefore;
      const prefsSent = data.prefsDirty ? data.prefs.updated_at : null;
      if (prefsSent) body.prefs = data.prefs;
      let size = 0, more = false, restore = null;
      // Prima i progetti, in ordine di profondità. Gli eventi sono elaborati
      // dal server prima dei progetti della stessa richiesta.
      // I progetti eliminati per ultimi, in una richiesta a parte: il server tocca
      // i task che vi trova ancora, e quelli spostati altrove devono essere già arrivati.
      // I task senza padre prima dei sottotask: se padre e figlio si scambiano, il
      // server deve sapere che il figlio è libero prima di metterci sotto l'altro.
      // A parità di livello prima le righe della copia: le regole del ripristino
      // valgono per una richiesta intera, che finisce dove cambia il tipo di riga.
      queue: for (const [kind, gone] of [...['projects', ...KINDS.filter((k) => k !== 'projects')].map((k) => [k, false]), ['projects', true]]) {
        const ids = Object.keys(data.dirty[kind]).filter((id) => kind !== 'projects' || !!data.projects[id]?.deleted === gone);
        if (gone && (more || size)) { more = more || ids.length > 0; break; }
        if (kind !== 'projects' && body.projects.length) { more = more || ids.length > 0; continue; }
        const level = (id) => (kind === 'projects' ? projectDepth(id) : kind === 'tasks' && data.tasks[id]?.parent_id ? 1 : 0);
        ids.sort((a, b) => level(a) - level(b) || data.dirty[kind][b] - data.dirty[kind][a]);
        for (const id of ids) {
          const row = data[kind][id];
          if (!row) { settle(kind, id); continue; }
          const copy = data.dirty[kind][id] === 2;
          if (restore !== null && copy !== restore) { more = true; break queue; }
          const isNew = fresh[kind]?.has(id), base = isNew ? null : baseOf(kind, id);
          // Senza una riga di partenza (_base null) è nuova: il server non la mette
          // sopra quella di un altro. Se la voce manca del tutto, non si dice nulla.
          // Nemmeno di una riga in coda solo perché ci si è scollegati (2): non è una
          // modifica, e se il server è tornato a un Backup la sua è la più vecchia.
          const out = isNew || (id in data.base[kind] && data.base[kind][id] !== 2) ? { ...row, _base: base || null } : row;
          const tries = !isNew && '_base' in out && data.tries[kind][id];
          if (tries) out._sent = tries.map((x) => (x === 1 ? {} : x));
          const entrySize = JSON.stringify(out).length + 1;
          if ((size && size + entrySize > MAX_SEND) || body[kind].length >= MAX_ROWS[kind]) { more = true; break; }
          size += entrySize;
          restore = copy;
          body[kind].push(out);
          sent[kind][id] = row.updated_at;
          if (base && (data.base[kind][id] === 1 || base._copy) && !row.deleted && !base.deleted) copied[kind][id] = 1;
        }
      }
      if (restore) body.restore = 1;
      // I progetti da eliminare partono dopo: per il limite dei livelli è come se non
      // ci fossero già più, o lo spostamento del ramo che li conteneva verrebbe annullato.
      if (body.projects.length) body.deleting = Object.keys(data.dirty.projects).filter((id) => data.projects[id]?.deleted && !(id in sent.projects));
      // Si segna prima di partire, e sul disco: l'app può chiudersi mentre aspetta.
      let noted = false;
      for (const k of KINDS) for (const id in sent[k]) if (id in data.base[k]) { rememberTry(k, id); noted = true; }
      if (noted) persist();
      try {
        // Una rete lenta (10 KB al secondo) deve fare in tempo, o lo stesso lotto riparte per
        // sempre. Da zero il server può far aspettare il turno (fullSyncSlot).
        const res = await api('/api/sync', { body, timeout: (body.since ? 20000 : 120000) + Math.round(size / 10) });
        // Nel frattempo il server è cambiato: questa risposta non riguarda più la coda.
        if (link !== from) return;
        // Senza rev non è l'esito di un invio: la coda resta com'è.
        if (!res.taken?.length && !Number.isFinite(res.rev)) throw notRaptor();
        // Id già di un altro: il server non ha scritto nulla di questo invio. Con
        // gli id nuovi si rimanda tutto com'è, e si rilegge dall'inizio: la riga
        // dell'altro può essere già arrivata qui, sotto la mia.
        if (res.taken?.length) {
          const moves = {}, used = new Set();
          for (const { kind, id, to } of res.taken) {
            if (!(id in sent[kind]) || !data[kind][id]) continue;
            const next = to && !data[kind][to] && !used.has(to) ? to : newId(id);
            used.add(next);
            moves[kind] = moves[kind] || Object.create(null);
            moves[kind][id] = next;
          }
          data.again = 0;
          status = { ...status, error: null, online: true };
          moveIds(moves);
          clearTimeout(syncTimer);
          syncTimer = setTimeout(sync, 0);
          return;
        }
        if (again) delete data.again;
        // denied: non ho (più) il permesso. Senza una base non si sa se qui era cambiata.
        const denied = (res.denied || []).filter(({ kind, id }) => sent[kind] && id in sent[kind] && id in data.base[kind]);
        for (const x of [...(res.rejected || []), ...denied]) {
          const { kind, id } = x;
          if (!(id in sent[kind]) || data[kind][id]?.updated_at !== sent[kind][id]) continue;
          if (denied.includes(x) && Object.keys(changes(data[kind][id], baseOf(kind, id))).length) data.lost = { ...data.lost, denied: (data.lost?.denied || 0) + 1 };
          const before = baseOf(kind, id);
          if (before) data[kind][id] = before;
          else delete data[kind][id];
          settle(kind, id);
        }
        for (const kind of KINDS) {
          // Inviato e non più modificato nel frattempo: non è più "sporco"
          for (const id in sent[kind]) if (data[kind][id]?.updated_at === sent[kind][id]) settle(kind, id);
          // Inviato e poi modificato ancora: il server ha già la prima versione, quindi
          // è da quella che si riparte. Con la base di prima riproporrebbe come sue
          // anche le modifiche già mandate.
          const refused = new Set([...(res.rejected || []), ...denied].filter((x) => x.kind === kind).map((x) => x.id));
          for (const { _base, _sent, ...row } of body[kind]) if (data.dirty[kind][row.id] && !refused.has(row.id)) { data.base[kind][row.id] = row; delete data.tries[kind][row.id]; }
          for (const row of res[kind] || []) {
            const local = data[kind][row.id];
            // Toccata qui quando non si vedeva: non c'è niente da unire, vale quella che arriva.
            if (vanished(kind, local)) settle(kind, row.id);
            // Cambiata qui e non ancora partita: andrà con la sua base (null se
            // è nata qui), e le due modifiche le unisce il server.
            const waiting = (row.id in data.base[kind] || fresh[kind]?.has(row.id)) && !(row.id in sent[kind]);
            // Lo stesso se è stata toccata dopo l'invio: l'ora non conta, l'altro
            // dispositivo può avere l'orologio avanti.
            if (local && data.dirty[kind][row.id] && (waiting || row.id in sent[kind] || local.updated_at > row.updated_at)) {
              // Con una base basta l'invio: il server unisce e rimanda la riga giusta.
              // Si rilegge se una base non c'è, se è in coda solo per lo scollegamento (2, parte
              // senza base) e là è più recente, se qui non è più visibile, e per i progetti,
              // che portano anche ruolo e persone.
              const newer = data.base[kind][row.id] === 2 && row.updated_at > local.updated_at;
              if (kind === 'projects' || row.deleted || !data.base[kind][row.id] || newer) data.again = Math.min(data.again ?? Infinity, body.since);
              continue;
            }
            // L'unione lascia eliminata una riga della copia senza segnalare un conflitto.
            if (row.deleted && row.id in copied[kind] && !(res.conflicts || []).some((c) => c.kind === kind && c.id === row.id && c.field === 'deleted')) {
              data.lost = { ...data.lost, deleted: (data.lost?.deleted || 0) + 1 };
            }
            // was: era mio e ora è di un altro. Il ripristino non gli manda quello che
            // è rimasto solo qui. owner: la riga era già di un altro.
            if (kind === 'projects' && row.role !== 'owner' && (local?.was || (local?.role === 'owner' && !local.owner && !row.deleted))) row.was = 1;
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
        dropOldTombstones();
        status = { ...status, lastSync: data.lastSync, error: null, online: true };
        persist();
        const { linking, ...cfg } = server();
        if (linking && !queued()) {
          linked = true;
          // Sul disco c'è ancora la coda di prima: riaprendo l'app si ricontrolla.
          if (!storageFull) localStorage.setItem(SERVER_KEY, JSON.stringify(cfg));
        }
        emit();
        scheduleNative();
        if (more || (data.again != null && !queued())) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 0); }
        // Arrivato in coda durante l'invio: chi ha chiamato sync() allora ha avuto questo giro.
        else if (queued()) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 700); }
        return res.rejected;
      } catch (e) {
        if (link !== from) return;
        status = { ...status, error: e.message, online: navigator.onLine };
        emit();
      } finally {
        if (link === from) syncing = null;
      }
    })();
    return syncing;
  }

  // ── Promemoria sull'app Android (AlarmManager) ──────────────
  // Si passa all'app l'elenco completo dei prossimi promemoria: l'app
  // cancella i vecchi e programma questi, anche dopo un riavvio.
  const DAY = 86400000;
  function scheduleNative() {
    if (!native?.setReminders) return;
    const now = Date.now();
    // Anche quelli passati da meno di un giorno: se il telefono era spento
    // l'app li ha ancora in archivio e avvisa adesso, se no li ignora.
    const list = tasks()
      .filter((t) => t.remind_at && t.remind !== 'none' && t.status !== 'done')
      .map((t) => ({ id: t.id, ...M.remindHere(t), title: t.title || 'Task', body: describe(t), alarm: t.remind === 'alarm' }))
      .filter((r) => r.at > now - DAY);
    // Eventi: le prossime volte (30 giorni), ognuna con il suo id.
    for (const e of events()) {
      for (const r of M.eventReminders(e, now - DAY, 31, 11)) {
        list.push({ id: `ev:${e.id}:${r.start}`, at: r.at, title: e.title || 'Evento', body: describeEvent(e, r.start), alarm: e.remind === 'alarm', kind: 'event', local: M.stamp(r.at) });
      }
    }
    // Sveglie: la prossima; dopo che ha suonato l'app calcola da sola la
    // successiva (days, time, skip), anche se l'interfaccia resta chiusa.
    for (const a of alarms()) {
      const at = M.nextAlarm(a, now);
      if (at) list.push({ id: 'al:' + a.id, at, title: a.label || 'Sveglia', body: M.alarmBody(a), alarm: true, kind: 'clock', time: a.time, days: a.days, skip: a.skip || '', snooze: a.snooze || 10, local: M.stamp(at) });
    }
    list.sort((x, y) => x.at - y.at);
    // Quelli già passati non tolgono posto ai prossimi.
    const first = list.findIndex((r) => r.at > now);
    list.splice((first < 0 ? 0 : first) + 450);
    // Pomodoro in corso: la fine arriva come notifica anche ad app chiusa.
    try {
      const p = JSON.parse(localStorage.getItem('raptor.pomo') || 'null');
      if (p && p.paused == null && p.end > now) list.push({ id: 'pomodoro', at: p.end, title: p.phase === 'work' ? 'Pomodoro finito' : 'Pausa finita', body: p.phase === 'work' ? `25 min su «${p.title}». Pausa di 5 minuti.` : 'Pronto per un altro pomodoro?', alarm: false });
    } catch {}
    // dirty: sveglie da inviare. off: spente o eliminate, via anche i posticipi.
    // synced: ultimo sync; l'app può aver scaricato sveglie più nuove di queste.
    const info = {
      dirty: Object.keys(data.dirty.alarms).map((id) => 'al:' + id),
      off: [...Object.values(data.alarms).filter((a) => a.deleted || !a.enabled).map((a) => 'al:' + a.id),
        ...Object.values(data.events).filter((e) => e.deleted || !e.remind || e.remind === 'none').map((e) => 'ev:' + e.id)],
      synced: hasServer() ? data.lastSync || 0 : now,
    };
    try { native.setReminders(JSON.stringify(list), JSON.stringify(info)); } catch (e) { console.warn('setReminders', e); }
    // Promemoria per luogo: i task aperti con un luogo
    if (native.setPlaces) {
      const places = tasks().filter((t) => t.place && t.status !== 'done' && Number.isFinite(t.place.lat))
        .map((t) => ({ id: t.id, title: t.title || 'Task', name: t.place.name || '', lat: t.place.lat, lng: t.place.lng, radius: t.place.radius || 200, arrive: t.place.on !== 'leave' }));
      try { native.setPlaces(JSON.stringify(places)); } catch (e) { console.warn('setPlaces', e); }
    }
    if (native.setWidget) {
      try { native.setWidget(JSON.stringify({ days: M.widgetDays(tasks(), events(), now) })); } catch (e) { console.warn('setWidget', e); }
    }
  }

  // Azioni fatte dalla notifica o dalla sveglia dell'app mentre l'interfaccia
  // era chiusa (Fatto, Posticipa).
  function takeNativeActions() {
    if (!native?.takeActions) return;
    let actions = [];
    try { actions = JSON.parse(native.takeActions() || '[]'); } catch {}
    for (const a of actions) {
      const moved = recentMoves()[a.id], now = data.tasks[a.id];
      let id = moved ? moved.to : a.id;
      // L'id di prima è ormai il task di un altro, con le sue notifiche: decide
      // l'ora a cui è suonata (rang). Se non basta a distinguerli, non si tocca nulla.
      if (moved && now && !now.deleted) {
        const mine = a.rang < moved.at, other = a.rang === now.remind_at;
        if (mine === other) continue;
        if (other) id = a.id;
      }
      const t = data.tasks[id];
      if (!t || t.deleted) continue;
      if (a.type === 'done' && t.status !== 'done') toggleDone(id);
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
    conflicts: () => (data.conflicts || []).filter((c) => data[c.kind]?.[c.id] && !vanished(c.kind, data[c.kind][c.id])),
    // Conflitto: tieni il valore rimasto (keep) o metti l'altro.
    resolveConflict(c, useOther) {
      data.conflicts = data.conflicts.filter((x) => x !== c && !(x.kind === c.kind && x.id === c.id && x.field === c.field));
      if (useOther) {
        const v = c.kept === 'mine' ? c.theirs : c.mine;
        const row = data[c.kind][c.id];
        let val = v;
        if (c.field === 'deps' && typeof v === 'string') { try { val = JSON.parse(v); } catch { val = []; } }
        // L'elenco può essere rimasto aperto da prima.
        if (vanished(c.kind, row)) deny(row, true);
        else if (row) touch(c.kind, { ...row, [c.field]: val });
      }
      persist(); emit();
    },
    events, event, saveEvent, deleteEvent, describeEvent, alarms, alarm, saveAlarm, deleteAlarm,
    canEdit, onDenied: (fn) => { onDenied = fn; }, me: () => data.me || null,
    tasks, projects, task, project, parent, children, saveTask, toggleDone, onShift: (fn) => { onShift = fn; }, snooze, deleteTask, saveProject, deleteProject, describe,
    allTasks, allProjects, archivedProjects, trashedProjects, family, owns, manages, archiveProject, trashProject, destroyProject, duplicateProject, TRASH_DAYS,
    prefs, setPrefs, snapshot: () => data, putRows, resend, putBackupLocal, syncAll, pending, unsent, takeLost, link: () => link,
    takeNativeActions, scheduleNative, activity, READ_TIMEOUT,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }, onMove,
    resetLocal() { localStorage.removeItem(KEY); data = load(); emit(); },
    // Chi è entrato in questo browser. Se in memoria c'erano i dati di un altro, si rileggono.
    setOwner(id) {
      if (owner === id) return;
      owner = id;
      data = load();
      borrow();
      emit();
    },
  };
})();
