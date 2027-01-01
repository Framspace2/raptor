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

  try { localStorage.removeItem('raptor.saved'); } catch {}
  const KINDS = ['tasks', 'projects', 'events', 'alarms', 'sections', 'filters', 'reminders'];
  const emptyKinds = () => Object.fromEntries(KINDS.map((k) => [k, {}]));
  // La data da cui parte una ricorrenza (serve già a load).
  const DUE_KEY = { tasks: 'due_date', events: 'start_date' };
  let data = load();
  const listeners = new Set(), movers = new Set();
  let syncTimer = null, syncing = null, filtersChecked = false;
  // Cambia a ogni collegamento o scollegamento: riconosce le risposte e i
  // ripristini iniziati col server di prima.
  let link = 0;
  // L'ultima revisione vista su questo server prima di scollegarsi (vedi relink), o 0.
  let seenBefore = 0;
  // Collegamento finito, anche se la memoria piena non lascia togliere il segno.
  let linked = false;
  const unlinked = () => new Error('Il server è stato scollegato');
  let status = { online: navigator.onLine, lastSync: data.lastSync || 0, error: null };

  // Il server manda i valori in conflitto come li tiene, con elenchi e oggetti scritti in JSON.
  // Una funzione, non una costante: load() gira prima di questa riga.
  function plainConflict(c) {
    if (!['labels', 'assignees', 'deps', 'place', 'config', 'board'].includes(c.field)) return c;
    const plain = (v) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return null; } };
    return { ...c, mine: plain(c.mine), theirs: plain(c.theirs) };
  }
  function load() {
    try {
      const d = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (d && d.tasks && d.projects) {
        d.base = d.base || {}; d.dirty = d.dirty || {}; d.tries = d.tries || {}; d.conflicts = (d.conflicts || []).map(plainConflict);
        for (const k of KINDS) { d[k] = d[k] || {}; d.base[k] = d.base[k] || {}; d.dirty[k] = d.dirty[k] || {}; d.tries[k] = d.tries[k] || {}; }
        d.collapsed = d.collapsed || {}; d.dirtyCollapsed = d.dirtyCollapsed || {};
        d.sectionCollapsed = d.sectionCollapsed || {}; d.dirtySectionCollapsed = d.dirtySectionCollapsed || {};
        d.taskOrder = d.taskOrder || {}; d.dirtyTaskOrder = d.dirtyTaskOrder || {}; d.viewSort = d.viewSort || {}; d.dirtyViewSort = d.dirtyViewSort || {};
        // Più utenti: una volta si riprende tutto per avere permessi e persone dei progetti.
        if (!d.mu) { d.since = 0; d.mu = 1; }
        d.myViews = d.myViews || {};
        upgradeRules(d);
        migrateReminders(d);
        d.prefs = cleanPrefs(d.prefs);
        return d;
      }
    } catch {}
    return { ...emptyKinds(), since: 0, dirty: emptyKinds(), base: emptyKinds(), tries: emptyKinds(), conflicts: [], lastSync: 0, collapsed: {}, dirtyCollapsed: {}, sectionCollapsed: {}, dirtySectionCollapsed: {},
      taskOrder: {}, dirtyTaskOrder: {}, viewSort: {}, dirtyViewSort: {}, myViews: {}, prefs: cleanPrefs(null), rem: 1 };
  }
  // Le ricorrenze scritte prima delle RRULE, nei dati salvati e in quelli di un
  // server vecchio: stessa conversione del server (M.upgradeRepeat). Non sono
  // modifiche: updated_at e dirty restano come sono.
  // Un task segue la sua data; la serie di un evento sta sul giorno d'inizio.
  function ruleDay(kind, row) { return (kind === 'events' && row.start_date) || null; }
  function upgradeRow(kind, row, day = row) {
    return row && DUE_KEY[kind] && M.isLegacyRepeat(row.repeat) ? { ...row, repeat: M.upgradeRepeat(row.repeat, ruleDay(kind, day)) } : row;
  }
  function upgradeRules(d) {
    for (const kind in DUE_KEY) {
      for (const id in d[kind]) {
        // Modificata e non ancora partita: la regola è quella della versione che il server conosce.
        const base = d.base[kind][id];
        d[kind][id] = upgradeRow(kind, d[kind][id], base && base.repeat === d[kind][id].repeat ? base : d[kind][id]);
        if (base) d.base[kind][id] = upgradeRow(kind, base);
      }
    }
  }
  // Promemoria (ADR 0019): una volta, dai campi vecchi dei task quelli che avvisano questa
  // persona, chiusi ed eliminati compresi. Con un server già collegato non sono modifiche: le
  // stesse righe le fa lui. È una modifica solo quella che il task aveva in coda, e parte da
  // com'era la sua base. updated_at 1: non vince su niente che sia stato cambiato davvero.
  function migrateReminders(d) {
    if (d.rem) return;
    d.rem = 1;
    const me = d.me ?? null, linked = !!server(), now = Date.now();
    for (const t of Object.values(d.tasks)) {
      if ((t.deleted && !('project_id' in t)) || !M.remindsMe(t, me, d.projects[t.project_id])) continue;
      const id = M.reminderId(t.id, me ?? 0), queued = d.dirty.tasks[t.id], b = d.base.tasks[t.id], base = typeof b === 'object' ? b : null;
      const make = (x) => { const r = M.fromLegacy(x, now); return r && { id, task_id: t.id, user_id: me, created_by: me, ...r, updated_at: 1, deleted: 0 }; };
      const row = make(t), was = queued && base ? make(base) : row, same = (r) => JSON.stringify(r) === JSON.stringify(row);
      // Partito senza sapere l'esito: il server può avere il promemoria di una di quelle versioni.
      const sent = (queued && (base || b === null) && d.tries.tasks[t.id] || []).filter((x) => x !== 1).map((x) => make({ ...base, ...x })), changed = !same(was) || !sent.every(same);
      if (!row && !was && !changed) continue;
      // Un task nato qui e mai arrivato: anche il suo promemoria.
      d.reminders[id] = changed || (queued && b === null) ? { ...(row || { ...(was || sent.find(Boolean)), deleted: 1 }), updated_at: t.updated_at } : row;
      if (!changed && linked && (!queued || base)) continue;
      d.dirty.reminders[id] = 1;
      d.base.reminders[id] = changed && b !== null ? was : typeof b === 'number' ? b : null;
      const tries = sent.map((x) => x || (was && { ...was, deleted: 1 })).filter(Boolean).map((x) => changes(x, d.base.reminders[id] && was));
      if (tries.length) d.tries.reminders[id] = tries;
      // Tolta l'ora, il server elimina l'anticipo che c'era: un valore messo dopo è un altro promemoria.
      if (changed && base && row && was && M.lostReminders(base, t, [was]).length) {
        if (row.type !== was.type || row.offset_min !== was.offset_min) {
          const next = M.uuid();
          d.reminders[next] = { ...d.reminders[id], id: next };
          d.dirty.reminders[next] = 1;
          d.base.reminders[next] = null;
        }
        d.reminders[id] = { ...was, updated_at: t.updated_at, deleted: 1 };
      }
    }
  }
  // I campi della ricorrenza in ordine, e la frase di prima via se la regola è cambiata.
  const settleRule = (kind, prev, row) => {
    const f = M.settleRepeat(row, ruleDay(kind, row));
    if (kind === 'events') delete f.repeat_from;
    return Object.assign(row, M.dropPhrase(prev, { ...row, ...f }));
  };
  // Preferenze dei progetti, di questa persona: preferiti (in ordine),
  // sottoprogetti chiusi nella barra, madri che non mostrano i task dei
  // sottoprogetti. Col server si sincronizzano. views è di prima di
  // projects.view (#106): serve solo come valore di partenza (startView).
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
      const text = JSON.stringify(data);
      // Prima dei task si perdono le voci più vecchie del registro locale, a metà per volta.
      for (;;) { try { localStorage.setItem(KEY, text); break; } catch (e) { if (!shrinkLog()) throw e; } }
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
      if (kind === 'filters' && (disk.filterScope || '') !== (data.filterScope || '')) continue;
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
    for (const [state, dirty] of PERSONAL) for (const k in disk[dirty] || {}) {
      if (!disk[state]?.[k] || (data[state][k]?.updated_at || 0) >= disk[state][k].updated_at) continue;
      data[state][k] = disk[state][k];
      data[dirty][k] = 1;
    }
    if (disk.prefsDirty && (disk.prefs?.updated_at || 0) > (data.prefs.updated_at || 0)) { data.prefs = cleanPrefs(disk.prefs); data.prefsDirty = 1; }
    byTask = null;
    showReminders();
    // Solo i conflitti nuovi: uno già risolto qui non torna.
    for (const c of disk.conflicts || []) if (c.at > savedAt && !data.conflicts.some((x) => x.kind === c.kind && x.id === c.id && x.field === c.field)) data.conflicts.push(c);
  }

  function server() {
    if (!isApp) return { url: '', token: null };
    try { return JSON.parse(localStorage.getItem(SERVER_KEY) || 'null'); } catch { return null; }
  }
  // Un indirizzo o una credenziale nuovi vanno autenticati prima di caricare
  // o inviare le righe dell'account. Il contenitore senza account si adotta una
  // sola volta, dopo la prima risposta autenticata del server.
  function activateFilterScope(scope, adoptOffline = false) {
    const current = data.filterScope || '';
    if (current === scope) return;
    data.filterAccounts = data.filterAccounts || {};
    data.filterAccounts[current] = { rows: data.filters, base: data.base.filters, dirty: data.dirty.filters, tries: data.tries.filters };
    const saved = data.filterAccounts[scope];
    data.filters = saved?.rows || {};
    data.base.filters = saved?.base || {};
    data.dirty.filters = saved?.dirty || {};
    data.tries.filters = saved?.tries || {};
    delete data.filterAccounts[scope];
    data.filterScope = scope;
    if (!adoptOffline) return;
    const offline = data.filterAccounts[''];
    for (const [id, row] of Object.entries(offline?.rows || {})) {
      if (row.deleted || data.filters[id]) continue;
      data.filters[id] = row;
      data.dirty.filters[id] = 1;
    }
    delete data.filterAccounts[''];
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
      // Se non conosceva le sezioni, al ritorno si saprà quando mandare quelle rimaste qui.
      if (data.me) {
        const shared = Object.values(data.projects).filter((p) => p.people?.length > 1 || p.owner || !owns(p)).map(({ id, role, owner, people, was }) => [id, { role, owner, people, ...(was && { was }) }]);
        data.home = { url: old.url, me: data.me, since: data.since,
          ...(data.noSections && { noSections: 1 }), ...(!data.viewsKnown && { noViews: 1 }), shared: Object.fromEntries(shared) };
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
    filtersChecked = false;
    news = null;
    activateFilterScope('');
    // Cambiando server si riparte da zero col pull, tenendo i task locali
    // come modifiche da inviare.
    link++;
    syncing = null;
    linked = false;
    data.since = 0;
    delete data.again;
    delete data.noSections;
    delete data.skipped;
    delete data.rrule; // il server nuovo deve ancora dire se conosce le RRULE
    delete data.remindersKnown; delete data.carried; // …e i promemoria
    for (const k of KINDS) if (k !== 'filters') for (const id in data[k]) {
      if (k === 'reminders' && !canEditReminder(data[k][id])) continue;
      if (known && !data.dirty[k][id] && isRow(k, data[k][id])) data.base[k][id] = 2;
      data.dirty[k][id] = 1;
    }
    for (const id in data.collapsed) data.dirtyCollapsed[id] = 1;
    for (const id in data.sectionCollapsed) data.dirtySectionCollapsed[id] = 1;
    for (const k in data.taskOrder) data.dirtyTaskOrder[k] = 1;
    for (const k in data.viewSort) data.dirtyViewSort[k] = 1;
    // Il nuovo server deve ancora dire se conosce l'ordine manuale.
    data.order = 0;
    data.calendars = [];
    data.filtersSupported = 0;
    // Si rimettono in attesa le viste che il server non aveva mai salvato.
    if (cfg) {
      delete data.viewsKnown;
      data.viewWait = cfg.url !== data.home?.url || data.home.noViews ? localProjectViews() : {};
    }
    persist();
    if (cfg) write(cfg);
    else {
      localStorage.removeItem(SERVER_KEY);
      ensureLocalInbox(); // senza server l'app torna ad avere il suo In arrivo
    }
    tellNativeServer();
    tellWidget(); // cambiato il server il telefono svuota i widget: qui i task ci sono ancora
    emit();
  }
  const hasServer = () => !!server();

  // network: il server non è stato raggiunto (diverso da un suo rifiuto).
  const unreachable = (e) => Object.assign(new Error(e.name === 'AbortError' ? 'Il server non risponde' : 'Server non raggiungibile', { cause: e }), { network: true });
  // Indirizzi che stanno di certo nella stessa rete del telefono. 100.64.0.0/10 e fd7a:115c no: li usa
  // Tailscale, che passa da una VPN. Un nome qualunque può portare ovunque: lo dice solo un tentativo.
  function localAddress(url) {
    let h;
    try { h = new URL(url).hostname.toLowerCase(); } catch { return false; }
    if (h[0] === '[') return /^\[f(e[89ab]|[cd])/.test(h) && !h.startsWith('[fd7a:115c:');
    return /^(10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))\.[\d.]+$/.test(h) || /\.local\.?$/.test(h);
  }
  const notRaptor = () => Object.assign(new Error('Il server non ha risposto come previsto'), { network: true });
  // ── In arrivo (E1, #81; spec #120) ──────────────────────────
  // Nel browser l'In arrivo lo manda il server. Nell'app senza server lo crea
  // e lo tiene l'app: uno solo, con dentro i task che non avevano progetto.
  const inbox = () => Object.values(data.projects).find((p) => !p.deleted && M.isInbox(p)) || null;
  function ensureLocalInbox() {
    if (hasServer()) return;
    let box = inbox();
    const now = Date.now();
    if (!box) { const id = M.uuid(); box = data.projects[id] = { id, name: M.INBOX_NAME, color: M.INBOX_COLOR, position: 0, deleted: 0, inbox_project: 1, updated_at: now }; }
    fillInbox(box);
    persist();
  }
  // Task e sezioni senza progetto stanno in In arrivo. Non è una modifica: la data resta.
  function fillInbox(box, waits = () => false) {
    for (const k of ['tasks', 'sections']) for (const r of Object.values(data[k])) {
      if (!r.project_id && isRow(k, r) && !waits(k, r)) data[k][r.id] = { ...r, project_id: box.id };
    }
    const view = data.boxView;
    delete data.boxView;
    if (view && !M.isProjectView(box.view)) saveProject({ id: box.id, view });
    const k = 'project:' + box.id, sort = data.boxSort;
    if (!sort) return false;
    delete data.boxSort;
    if (data.viewSort[k]) return false;
    data.viewSort[k] = sort;
    data.dirtyViewSort[k] = 1;
    return true;
  }
  // Collegato un server che questo In arrivo non ce l'ha (creato dall'app, o di un
  // altro server o account): i suoi task passano in quello del server (project_id
  // vuoto = In arrivo di chi invia) e qui sparisce. Lo decide relink.
  function dropInbox() {
    const box = inbox();
    if (!box) return;
    // Non è una modifica di chi usa l'app: la data resta quella, anche nella riga di partenza.
    for (const rows of [data.tasks, data.base.tasks, data.sections, data.base.sections]) for (const id in rows) {
      if (rows[id]?.project_id === box.id) rows[id] = { ...rows[id], project_id: null };
    }
    // Vista e ordinamento scelti per In arrivo aspettano quello nuovo (vedi fillInbox).
    if (M.isProjectView(box.view)) data.boxView = box.view;
    const k = 'project:' + box.id;
    if (data.viewSort[k]) data.boxSort = data.viewSort[k];
    delete data.viewSort[k]; delete data.dirtyViewSort[k];
    delete data.projects[box.id]; settle('projects', box.id);
  }

  const READ_TIMEOUT = 300000;
  async function api(path, opts = {}) {
    checkOwner();
    const s = server();
    if (!s) throw new Error('Nessun server collegato');
    // text: un file di testo mandato com'è (calendario .ics).
    const headers = { ...(opts.text != null ? { 'Content-Type': 'text/calendar' } : opts.body ? { 'Content-Type': 'application/json' } : {}), ...(opts.headers || {}) };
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
        method: opts.method || (opts.body || opts.text != null ? 'POST' : 'GET'),
        headers, body: opts.text ?? (opts.body ? JSON.stringify(opts.body) : undefined),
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
  // Come li mostrano Archiviati e Cestino: solo quelli in cima, i sottoprogetti seguono la madre.
  const archivedRoots = () => archivedProjects().filter((p) => !p.parent_id || !project(p.parent_id)?.archived_at);
  const trashedRoots = () => trashedProjects().filter((p) => !p.parent_id || !project(p.parent_id)?.trashed_at);
  const tasks = () => Object.values(data.tasks).filter((t) => !t.deleted && !inHidden(t));
  const allTasks = () => Object.values(data.tasks).filter((t) => !t.deleted);
  const filters = () => Object.values(data.filters).filter((f) => !f.deleted).sort((a, b) => a.position - b.position || a.id.localeCompare(b.id));
  const filter = (id) => data.filters[id]?.deleted ? null : data.filters[id] || null;
  function saveFilter(fields) {
    const prev = fields.id ? filter(fields.id) : null;
    return touch('filters', { id: M.uuid(), color: '#2f6f9f', description: '', favorite: 0, position: (filters().slice(-1)[0]?.position || 0) + 1,
      deleted: 0, ...prev, ...fields });
  }
  const task = (id) => data.tasks[id] || null;
  const project = (id) => (id && data.projects[id] && !data.projects[id].deleted ? data.projects[id] : null);
  // Sottotask fino a 4 livelli (regole in model.js), nell'ordine in cui sono stati aggiunti.
  const parent = (t) => (t && t.parent_id && data.tasks[t.parent_id] && !data.tasks[t.parent_id].deleted ? data.tasks[t.parent_id] : null);
  const children = (id) => tasks().filter((t) => t.parent_id === id).sort((a, b) => a.position - b.position);
  const descendants = (id) => M.descendants(id, tasks());
  const ancestors = (id) => (data.tasks[id] ? M.ancestors(data.tasks[id], task) : []);
  // Sottotask compressi in lista: scelta personale (anche in sola lettura),
  // sincronizzata coi miei dispositivi. Assente = aperto.
  const isCollapsed = (id) => !!data.collapsed[id]?.collapsed;
  function setCollapsed(id, on) {
    data.collapsed[id] = { collapsed: on ? 1 : 0, updated_at: Math.max(Date.now(), (data.collapsed[id]?.updated_at || 0) + 1) };
    data.dirtyCollapsed[id] = 1;
    changed();
  }
  // Sezioni compresse in lista (B4): stesso meccanismo dei sottotask, per utente.
  const sectionCollapsed = (id) => !!data.sectionCollapsed[id]?.collapsed;
  function setSectionCollapsed(id, on) {
    data.sectionCollapsed[id] = { collapsed: on ? 1 : 0, updated_at: Math.max(Date.now(), (data.sectionCollapsed[id]?.updated_at || 0) + 1) };
    data.dirtySectionCollapsed[id] = 1;
    changed();
  }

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
  function changes(row, base) { return Object.fromEntries(Object.entries(row).filter(([k, v]) => k !== 'updated_at' && (!base || JSON.stringify(v ?? null) !== JSON.stringify(base[k] ?? null)))); }
  function rememberTry(kind, id) {
    const tries = data.tries[kind][id] || [];
    if (tries.includes(1)) return;
    // Oltre il limite restano la prima, partita quando la rete è caduta, e le ultime.
    data.tries[kind][id] = [...tries.slice(0, 1), ...tries.slice(1).slice(2 - MAX_TRIES), 1];
  }
  // Non c'è più niente in sospeso per questa riga.
  function settle(kind, id) { for (const x of [data.dirty, data.base, data.tries]) delete x[kind][id]; }
  // Il progetto ha sezioni nate dalle colonne qui e mai arrivate al server, che
  // aggiornandosi le farà uguali dalle sue colonne. Dei task messi a mano in una
  // sezione, o tolti, si tiene nota (data.placed): vale la scelta di qui, mentre per
  // gli altri vale quella del server (vedi learned in sync).
  const unsentColumns = (pid) => !!pid && Object.keys(data.dirty.sections).some((id) => id.startsWith(M.colPrefix(pid)) && data.sections[id]?.project_id === pid);
  // Nella coda (dirty) 1 è una modifica normale, 2 una riga della copia (copy)
  // che nessuno ha più toccato: il server le tratta con regole diverse.
  function touch(kind, row, flush = true, copy = false) {
    if (kind === 'tasks') followTask(row, !flush || copy);
    return put(kind, row, flush, copy);
  }
  function put(kind, row, flush = true, copy = false, natoColTask = false) {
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
    if (!hasServer() && !natoColTask) logLocal(kind, prev, row, flush);
    if (kind === 'tasks' && data.sec && (!prev || (prev.section_id || null) !== (row.section_id || null)) && unsentColumns(row.project_id)) data.placed = { ...data.placed, [row.id]: 1 };
    data[kind][row.id] = row;
    data.dirty[kind][row.id] = copy ? 2 : 1;
    if (kind === 'reminders') noteReminder(row);
    if (flush) changed();
    return row;
  }

  // ── Promemoria personali (#265; ADR 0019) ───────────────────
  // data.reminders è l'unica fonte. Nei campi remind, remind_offset, remind_at e reminded_at
  // dei task c'è solo una vista (M.legacyFields) del primo promemoria di questa persona: la
  // leggono Scrivi in blocco e le sezioni, e la porta il task a un server che non conosce la tabella. Chi
  // scrive remind o remind_offset in un task cambia quel promemoria (followTask).
  // user_id null: messo prima di sapere chi si è su un server (claimReminders).
  // remindersKnown: 0 il server non li conosce o non si sa, 1 li conosce e si deve ancora
  // rileggere tutto (le righe della sua migrazione hanno una revisione già superata), 2 a posto.
  const remindersReady = () => hasServer() && data.remindersKnown === 2;
  const isMine = (r) => r.user_id == null || r.user_id === data.me;
  // Lo cambia chi lo riceve e chi l'ha messo, anche in sola lettura.
  const canEditReminder = (r) => isMine(r) || (r.created_by != null && r.created_by === data.me);
  // task → id dei suoi promemoria. Un id di troppo non conta; null: da rifare.
  let byTask = null;
  function noteReminder(r) {
    if (!byTask || !r.task_id) return;
    if (!byTask.has(r.task_id)) byTask.set(r.task_id, new Set());
    byTask.get(r.task_id).add(r.id);
  }
  // Tutti quelli del task, anche eliminati, di chiunque.
  function reminderRows(taskId) {
    if (!byTask) { byTask = new Map(); Object.values(data.reminders).forEach(noteReminder); }
    return [...(byTask.get(taskId) || [])].map((id) => data.reminders[id]).filter((r) => r && r.task_id === taskId);
  }
  const reminders = (taskId) => reminderRows(taskId).filter((r) => !r.deleted);
  const myReminders = (taskId) => reminders(taskId).filter(isMine);
  // La vista nei campi vecchi. Finché il server non li conosce quei campi sono di tutto il
  // progetto: dove questa persona non ha mai avuto un promemoria restano com'erano.
  const legacyView = (t) => (remindersReady() || reminderRows(t.id).some(isMine) ? M.legacyFields(t, myReminders(t.id)) : {});
  const sameView = (t, view) => { const none = M.legacyFields(t, []); return Object.keys(view).every((k) => (t[k] ?? none[k]) === view[k]); };
  // Vista rifatta dopo che i promemoria sono arrivati da altrove: non è una modifica.
  function showReminders() {
    for (const t of Object.values(data.tasks)) {
      if (!isRow('tasks', t)) continue;
      const view = legacyView(t);
      if (!sameView(t, view)) data.tasks[t.id] = { ...t, ...view };
    }
  }
  // Nasce un promemoria; null, e lo si dice (takeLost), se chi lo riceve ne ha già il massimo.
  // Finché il server non li conosce, il primo di questa persona ha l'id che darebbe la
  // migrazione: aggiornandosi il server ritrova la stessa riga invece di farne un'altra.
  // Lo stesso per una copia: un altro telefono può avere quel task convertito con lo stesso id.
  function addReminder(fields, unlimited = false, natoColTask = false) {
    const me = data.me ?? null, r = { user_id: me, created_by: me, type: 'notify', offset_min: null, at: null, notified_at: null, snoozed_to: null, deleted: 0, ...fields };
    const open = (t) => t && !t.deleted && t.status !== 'done';
    if (!unlimited && Object.values(data.reminders).filter((x) => !x.deleted && (x.user_id ?? null) === r.user_id && open(data.tasks[x.task_id])).length >= M.MAX_REMINDERS) {
      data.lost = { ...data.lost, limit: (data.lost?.limit || 0) + 1 };
      return null;
    }
    const first = M.reminderId(r.task_id, me ?? 0);
    r.id = (!remindersReady() || unlimited) && r.user_id === me && r.offset_min != null && !data.reminders[first] ? first : M.uuid();
    return put('reminders', r, false, false, natoColTask);
  }
  // Un task si salva: tolta l'ora i suoi anticipi vanno via (quelli degli altri li toglie il
  // server), e il promemoria scritto nei campi vecchi diventa la sua riga. restored: riga di una
  // copia, che non elimina niente.
  // cut: gli anticipi, di chiunque, che la modifica in corso fa perdere. Li rimette «Annulla».
  let cut = [];
  function followTask(row, restored, personalReminders = false) {
    const old = data.tasks[row.id], prev = old && isRow('tasks', old) ? old : null;
    const lost = prev && !restored ? M.lostReminders(prev, row, reminders(row.id)) : [];
    if (lost.length) { if (!cut.length) setTimeout(() => { cut = []; }); cut = [...cut, ...lost]; }
    for (const r of lost.filter(canEditReminder)) put('reminders', { ...r, deleted: 1 }, false);
    // Nei campi vecchi di una copia può esserci l'avviso di un altro: non diventa di chi la ripristina.
    const altrui = restored && prev && !M.remindsMe(prev, data.me ?? null, data.projects[prev.project_id]);
    const r = !personalReminders && !altrui && M.legacyChange(row, prev ? [prev] : [], myReminders(row.id), restored);
    if (r?.id) put('reminders', r, false);
    else if (r) {
      const added = addReminder({ ...r, task_id: row.id }, restored, !prev);
      if (!added) Object.assign(row, M.legacyFields(row, []));
      // Senza server non si sa se altrove è già cambiato: come le altre righe di una copia.
      else if (restored && !hasServer()) added.updated_at = 1;
    }
    Object.assign(row, legacyView(row));
  }
  // Cambiato un promemoria da solo: un server che non li conosce lo riceve con il task.
  function carryReminders(taskId) {
    const t = data.tasks[taskId], view = t ? legacyView(t) : {};
    if (sameView(t, view)) return;
    if (!remindersReady() && canEdit(t.project_id)) put('tasks', { ...t, ...view }, false);
    else data.tasks[taskId] = { ...t, ...view };
  }
  // Aggiunge ({ task_id, type, offset_min o at, user_id per avvisare un altro }) o cambia ({ id, … })
  // un promemoria. null se non si può. deleted: 0 rimette quello appena tolto.
  function saveReminder(fields, { natoColTask = false } = {}) {
    const prev = fields.id ? data.reminders[fields.id] : null;
    if (fields.id && (!prev || !isRow('reminders', prev))) return null;
    const t = data.tasks[prev ? prev.task_id : fields.task_id];
    if (!t || t.deleted) return null;
    if (prev ? !canEditReminder(prev) : fields.user_id != null && fields.user_id !== data.me && !(remindersReady() && canEdit(t.project_id))) return deny(prev);
    const when = fields.at ? { at: fields.at, offset_min: null } : fields.offset_min != null ? { at: null, offset_min: fields.offset_min } : prev ? {} : { at: null, offset_min: 0 };
    const { id, task_id, user_id, created_by, ...rest } = fields;
    const row = prev ? put('reminders', { ...prev, ...rest, ...when }, false) : addReminder({ ...rest, ...when, task_id, ...(user_id != null && { user_id }) }, false, natoColTask);
    if (row) carryReminders(t.id);
    changed();
    return row;
  }
  const deleteReminder = (id) => saveReminder({ id, deleted: 1 });
  // Gli avvisi di questa persona fra after e until (ms): [{ task, at, type, reminders }].
  // notified_at può averlo scritto il server, che ha avvisato altrove: qui non fa tacere.
  // Conta solo per sapere se c'è un posticipo.
  function alerts(after, until = Infinity, list = tasks()) {
    return list.flatMap((task) => M.reminderAlerts(task, myReminders(task.id).map((r) => (r.snoozed_to == null ? { ...r, notified_at: null } : r)), until)
      .filter((a) => a.at > after).map((a) => ({ task, ...a })));
  }
  // «Posticipa»: solo i promemoria che hanno suonato (ids; senza, gli ultimi), come sul
  // server. Se il task intanto si è spostato ne nasce uno a quell'istante: posticipare
  // l'anticipo gli farebbe saltare la volta nuova.
  function snoozeUntil(id, until, ids) {
    const t = data.tasks[id], now = Date.now();
    if (!t || t.deleted) return;
    const slot = (r) => M.reminderSlot(t, r) || '', past = (r) => !r.deleted && slot(r) && new Date(slot(r)).getTime() <= now;
    const mine = reminderRows(id).filter(isMine), asked = ids ? mine.filter((r) => ids.includes(r.id)) : mine;
    const rang = asked.filter(past), last = rang.map(slot).sort().pop();
    for (const r of rang) if (ids || slot(r) === last) put('reminders', { ...r, ...M.reminderSnoozed(t, r, until) }, false);
    if (!rang.length && until > now) {
      const { type, at } = M.snoozedNew(ids ? asked : [], until);
      if (!mine.some((r) => !r.deleted && r.type === type && r.at === at)) addReminder({ task_id: id, type, at });
    }
    carryReminders(id);
    changed();
  }
  const snooze = (id, minutes, ids) => snoozeUntil(id, Date.now() + minutes * 60000, ids);
  // Cambia l'id a dei promemoria: { vecchio: nuovo }. Le notifiche degli ultimi giorni
  // possono avere ancora quello di prima (data.moved, come in moveIds).
  function renameReminders(next) {
    if (!Object.keys(next).length) return;
    const now = Date.now(), shown = new Set(alerts(now - 3 * DAY, now).flatMap((a) => a.reminders.map((r) => r.id)));
    data.moved = Object.fromEntries(Object.entries(recentMoves()).map(([id, m]) => [id, { ...m, to: next[m.to] || m.to }]));
    for (const id in next) {
      if (shown.has(id)) data.moved[id] = { to: next[id], at: now };
      for (const rows of [data.reminders, data.base.reminders, data.dirty.reminders, data.tries.reminders]) if (id in rows) {
        const x = rows[id];
        delete rows[id];
        rows[next[id]] = x;
        if (x && x.id) x.id = next[id];
      }
    }
    for (const list of Object.values(data.carried || {})) for (const c of list) c.id = next[c.id] || c.id;
    byTask = null;
    for (const fn of movers) try { fn(next); } catch (e) { console.error(e); }
  }
  // Un altro server o un altro account: le persone di prima lì non sono nessuno. I propri
  // restano, senza persona, come quelli messi senza server; quelli degli altri no.
  function disownReminders() {
    const next = {};
    for (const r of Object.values(data.reminders)) {
      if (!isMine(r) || r.deleted) { delete data.reminders[r.id]; settle('reminders', r.id); continue; }
      const { id, task_id, user_id } = r, restored = data.dirty.reminders[id] === 2;
      settle('reminders', id);
      // Non è più una riga convertita che cede a quella del server (meetReminders).
      Object.assign(r, { user_id: null, created_by: null, updated_at: Date.now() });
      data.base.reminders[id] = null;
      data.dirty.reminders[id] = restored ? 2 : 1;
      if (user_id != null && id === M.reminderId(task_id, user_id)) next[id] = M.reminderId(task_id, 0);
    }
    renameReminders(next);
    data.me = null;
    byTask = null;
  }
  // Ora si sa chi si è: i promemoria senza persona sono i suoi, con l'id che avrebbero sul server.
  function claimReminders(me) {
    data.me = me;
    const next = {};
    for (const r of Object.values(data.reminders)) {
      if (r.user_id != null || !isRow('reminders', r)) continue;
      const { id, task_id } = r;
      for (const x of [r, data.base.reminders[id]]) if (x && typeof x === 'object') { x.user_id = me; x.created_by = me; }
      if (id !== M.reminderId(task_id, 0)) continue;
      const mine = M.reminderId(task_id, me);
      next[id] = data.reminders[mine] ? M.uuid() : mine;
    }
    renameReminders(next);
  }
  // Un server che non li conosce, aggiornandosi, farà per questa persona una riga sola per
  // task: id ricavato e valore dei campi vecchi. row: il task come lo ha lui. Qui quella riga è
  // il promemoria con lo stesso valore, che prende quell'id e non è più una modifica; gli
  // altri vivi restano in coda da nuovi, perché là non ci sono. Così le modifiche di dopo,
  // da qualunque dispositivo, toccano lo stesso promemoria.
  const legacyKey = (r) => (r && !r.at ? `${r.type} ${r.offset_min}` : null);
  function matchLegacy(row) {
    const t = data.tasks[row.id];
    if (!t || data.dirty.tasks[row.id] || !canEdit(t.project_id)) return;
    const mine = reminderRows(row.id).filter(isMine), first = M.reminderId(row.id, data.me ?? 0);
    const key = M.remindsMe(t, data.me ?? null, data.projects[t.project_id]) && row.remind && row.remind !== 'none' ? `${row.remind} ${row.remind_offset || 0}` : null;
    const same = key ? mine.filter((r) => !r.deleted && legacyKey(r) === key) : [], there = same.find((r) => r.id === first) || same[0];
    for (const r of mine) {
      settle('reminders', r.id);
      if (r === there) r.updated_at = 1;
      else if (!r.deleted) queueNew(r);
    }
    if (there) giveFirstId(there, first);
    if (data.carried) delete data.carried[row.id];
  }
  // Parte un task verso un server che non li conosce, o non si sa: quale promemoria porta nei
  // campi vecchi. Vale finché non si sa com'è finita: { task: [{ id, key }] }.
  function noteCarried(t) {
    const r = M.firstReminder(myReminders(t.id).filter((x) => !x.at));
    if (!r) return;
    const list = ((data.carried = data.carried || {})[t.id] || []).filter((c) => c.id !== r.id || c.key !== legacyKey(r));
    data.carried[t.id] = [...list, { id: r.id, key: legacyKey(r) }].slice(-MAX_TRIES);
  }
  // In coda senza base. updated_at 1 è delle righe convertite, che cedono a quelle del server.
  function queueNew(r) {
    data.dirty.reminders[r.id] = 1;
    data.base.reminders[r.id] = null;
    if (r.updated_at === 1) r.updated_at = 2;
  }
  function giveFirstId(r, first) {
    if (r.id === first) return;
    if (data.reminders[first]) renameReminders({ [first]: M.uuid() });
    renameReminders({ [r.id]: first });
  }
  // Il primo elenco intero di un server che li conosce. theirs: i task che aveva già. Quelli
  // convertiti qui e mai toccati cedono ai suoi, e se non ce ne sono lì sono stati tolti.
  function meetReminders(rows, theirs) {
    // Il task era arrivato prima che il server si aggiornasse, ma la risposta si è persa: la riga
    // della migrazione è il promemoria che il task portava allora (carried), com'era allora.
    for (const x of rows) {
      const sent = x.updated_at === 1 && !x.deleted && x.user_id === data.me && x.id === M.reminderId(x.task_id, data.me) && data.carried?.[x.task_id];
      const id = sent && [...sent].reverse().find((c) => c.key === legacyKey(x))?.id;
      if (!id || !data.tasks[x.task_id]) continue;
      // Tolto senza che fosse mai partito da solo: qui può non esserci più.
      const r = (data.reminders[id] = data.reminders[id] || { ...x, id, deleted: 1, updated_at: Date.now() }), old = data.reminders[x.id];
      if (old && old !== r) { settle('reminders', x.id); if (!old.deleted) queueNew(old); }
      giveFirstId(r, x.id);
      settle('reminders', x.id);
      if (!r.deleted && legacyKey(r) === legacyKey(x)) continue;
      data.dirty.reminders[x.id] = 1;
      data.base.reminders[x.id] = { ...x };
    }
    delete data.carried;
    // Eliminata là e cambiata qui: può valere per un'altra riga, rimessa con un id nuovo.
    const known = new Set(rows.filter((r) => !r.deleted || !data.dirty.reminders[r.id]).map((r) => r.id)), next = {}, live = new Map();
    for (const r of rows) if (r.user_id === data.me && !r.deleted && !data.reminders[r.id]) live.set(`${r.task_id} ${r.type} ${r.offset_min}`, r.id);
    for (const r of Object.values(data.reminders)) {
      if (known.has(r.id)) continue;
      if (!data.dirty.reminders[r.id] || (r.updated_at === 1 && theirs.has(r.task_id))) { delete data.reminders[r.id]; settle('reminders', r.id); continue; }
      // Cambiato qui da un'app che non li conosceva: è quello che lì vale come la base.
      const b = baseOf('reminders', r.id);
      const key = b && b.offset_min != null && isMine(r) ? `${r.task_id} ${b.type} ${b.offset_min}` : null;
      if (live.has(key)) { next[r.id] = live.get(key); live.delete(key); }
    }
    renameReminders(next);
    byTask = null;
  }
  // Un task da un server che non conosce i promemoria: quello che è cambiato nei suoi campi,
  // da un altro dispositivo o da un altro, cambia il promemoria di qui. Non è una modifica.
  function hearLegacy(prev, row) {
    const me = data.me ?? null, first = M.reminderId(row.id, me ?? 0);
    const r = reminderRows(row.id).some(isMine) ? prev && M.legacyChange(row, [prev], myReminders(row.id))
      : M.remindsMe(row, me, data.projects[row.project_id]) && M.fromLegacy(row);
    if (!r) return;
    const cur = data.reminders[r.id || first];
    if (!r.id && cur && !cur.deleted) { addReminder({ ...r, task_id: row.id }, true); return; }
    const next = { id: first, task_id: row.id, user_id: me, created_by: me, updated_at: 1, ...cur, deleted: 0, ...r };
    data.reminders[next.id] = next;
    noteReminder(next);
  }
  // Senza il suo task un promemoria non serve; se il task torna, il server li rimanda.
  function dropLooseReminders() {
    for (const r of Object.values(data.reminders)) {
      const t = data.tasks[r.task_id];
      if (!t || !isRow('tasks', t)) { delete data.reminders[r.id]; settle('reminders', r.id); }
    }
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
  // Fa posto nella memoria del browser. false: non c'è più niente da togliere.
  function shrinkLog() {
    if (!readLog().length) return false;
    localLog = localLog.slice(Math.ceil(localLog.length / 2));
    try {
      localStorage.removeItem(LOG_KEY);
      if (localLog.length) localStorage.setItem(LOG_KEY, JSON.stringify(localLog));
    } catch (e) { console.warn('activity', e); }
    return true;
  }
  let logQueued = false;
  function logLocal(kind, prev, row, flush) {
    const A = window.RaptorActivity;
    const d = A && (kind === 'reminders' ? A.reminderDiff(prev, row, data.tasks[row.task_id]) : A.diff(kind, prev, row));
    if (!d) return;
    const log = readLog();
    // Un ripristino (flush false) scrive migliaia di voci: non prende il posto di quelle già qui.
    if (!flush && log.length >= 3000) return;
    log.push({ id: (log.length ? log[log.length - 1].id : 0) + 1, at: Date.now(), ...d, source: isApp ? 'telefono' : 'browser' });
    if (log.length > 3000) log.splice(0, log.length - 3000);
    if ((!flush && kind !== 'reminders') || logQueued) return;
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
  const explicitOf = M.explicitFields;
  const saveTask = (fields, opts) => enterTask(fields, opts).task;
  // Come saveTask, ma dice anche cosa hanno fatto le regole della sezione in cui
  // il task è entrato (B3): { task, entry }. entry: M.enterSection + added (id dei
  // sottotask creati dalle regole). opts.explicit: campi che non si toccano.
  function enterTask(fields, opts = {}) {
    const prev = fields.id ? data.tasks[fields.id] : null;
    if (vanished('tasks', prev)) return { task: deny({ ...prev, ...fields }, true), entry: null };
    if (prev && !canEdit(prev.project_id)) return { task: deny(prev), entry: null };
    // Nuovo in un progetto in sola lettura: lo si tiene, senza progetto.
    if (!prev && fields.project_id && !canEdit(fields.project_id)) { deny(); fields = { ...fields, project_id: null }; }
    const t = {
      id: M.uuid(), title: '', notes: '', status: 'todo', project_id: null, parent_id: null, position: Date.now(),
      due_date: null, due_time: null, repeat: 'none', remind: 'none', remind_offset: 0, created_at: Date.now(), deleted: 0,
      ...(prev || {}), ...fields,
    };
    t.created_by = (prev ? prev.created_by : data.me) ?? null;
    if (t.status === 'done' && !t.completed_at) t.completed_at = Date.now();
    if (t.status !== 'done') t.completed_at = null;
    // Padre che farebbe un giro o porterebbe il task oltre L4: resta quello di prima.
    if (t.parent_id && t.parent_id !== (prev?.parent_id ?? null) && !M.canNest(t.id, t.parent_id, tasks(), false)) t.parent_id = prev ? prev.parent_id : null;
    // Padre in un progetto in sola lettura: il task entrerebbe lì (A2 §6); resta quello di prima.
    if (t.parent_id && t.parent_id !== (prev?.parent_id ?? null) && !canEdit(data.tasks[t.parent_id]?.project_id)) { deny(); t.parent_id = prev ? prev.parent_id : null; }
    Object.assign(t, M.settleProject(t, prev, parent(t)));
    // Promosso a radice nello stesso progetto: prende la sezione dell'ex radice (B3).
    if (prev && prev.parent_id && !t.parent_id && !('section_id' in fields) && (prev.project_id ?? null) === (t.project_id ?? null)) t.section_id = ancestors(t.id).pop()?.section_id || null;
    // Solo le radici hanno una sezione, e dev'essere viva e del progetto del task.
    t.section_id = M.settleSection(t, !!parent(t), (id) => data.sections[id]);
    // Lo split conserva la sezione esistente, anche se archiviata.
    if (!opts.sameSection && t.section_id && t.section_id !== (prev?.section_id ?? null) && data.sections[t.section_id].archived) t.section_id = M.settleSection({ ...t, section_id: prev?.section_id }, !!parent(t), (id) => data.sections[id]);
    // Ingresso in una sezione (creato lì o spostato; non un sottotask promosso): scattano le sue regole.
    let entry = null, ruleReminder = null;
    const explicit = opts.explicit || (prev ? [] : explicitOf(fields));
    if (!opts.sameSection && !t.parent_id && t.section_id && t.section_id !== (prev?.section_id ?? null) && !prev?.parent_id) {
      entry = M.enterSection(t, data.sections[t.section_id], M.today(), { descendants: prev ? descendants(t.id) : [], children: prev ? children(t.id) : [], explicit });
      ruleReminder = M.sectionReminder(data.sections[t.section_id], explicit);
      if (ruleReminder && (prev || opts.written)) {
        delete entry.patch.remind;
        delete entry.patch.remind_offset;
      }
      Object.assign(t, entry.patch);
    }
    // Senza progetto scelto il task va nell'In arrivo (col server vecchio non c'è: resta vuoto).
    if (!t.project_id && inbox()) t.project_id = inbox().id;
    // Spostato in In arrivo: gli assegnati si tolgono (i sottotask li segue treeFixes più sotto).
    const toInbox = !!prev && prev.project_id !== t.project_id && M.isInbox(project(t.project_id));
    if (M.isInbox(project(t.project_id))) t.assignees = [];
    if (!t.assignees?.length) t.assigned_by = null;
    else if (t.assignees.some((id) => !(prev?.assignees || []).includes(id))) t.assigned_by = data.me || null;
    // Non piazzato a mano (nuovo, rimandato, cambio di progetto, sezione o padre, riaperto): la regola d'inserimento (F1).
    if (!('position' in fields) && M.needsPlace(prev, t)) place(t);
    // Rimandato: perde anche il posto in Oggi e Prossimi, anche se poi torna al giorno di prima.
    if (prev && (prev.due_date ?? null) !== (t.due_date ?? null)) {
      for (const sc of M.ORDER_SCOPES) { const o = data.taskOrder[sc + ':' + t.id]; if (o && o.day) setOrder(sc, { id: t.id, due_date: null }, o.position); }
    }
    if (!prev || (prev.due_date ?? null) !== (t.due_date ?? null)) placeMine(t);
    settleRule('tasks', prev, t);
    // Sulla riga intera: chi cambia solo il numero, o solo l'unità, non manda anche l'altro.
    if (M.hasDurationFields(fields)) Object.assign(t, M.settleDuration(t));
    const at = M.computeRemindAt(t);
    if (at !== t.remind_at) { t.remind_at = at; t.reminded_at = (!prev && fields.reminded_at) || null; }
    const saved = touch('tasks', t);
    // Nuovo padre o progetto: l'albero torna nelle regole (discendenti oltre L4
    // appiattiti, tutti nel progetto della radice).
    if (prev ? prev.parent_id !== t.parent_id || prev.project_id !== t.project_id : t.parent_id) {
      const root = ancestors(t.id).pop() || t;
      for (const { id, ...f } of M.treeFixes(root, [root, ...descendants(root.id)])) touch('tasks', { ...data.tasks[id], ...f });
    }
    if (toInbox) for (const d of descendants(t.id)) if (d.assignees?.length || d.assigned_by != null) touch('tasks', { ...data.tasks[d.id], project_id: t.project_id, assignees: [], assigned_by: null });
    if (prev && (prev.due_date !== t.due_date || (prev.start_date || null) !== (t.start_date || null))) shiftAfter(prev);
    if (!prev && opts.written) {
      const standard = opts.standard ?? ruleReminder ?? undefined;
      for (const { id, ...r } of M.newReminders(saved, data.me ?? null, opts.written, Date.now(), standard)) {
        saveReminder(r, { natoColTask: true });
      }
    } else if (prev && ruleReminder) {
      const { remove, add } = M.sectionReminderChanges(myReminders(t.id), ruleReminder);
      entry.remindersRemoved = remove.filter((r) => deleteReminder(r.id));
      entry.remindersAdded = add.map((r) => saveReminder({ ...r, task_id: t.id })).filter(Boolean);
    }
    let result = saved;
    if (entry) {
      if (entry.done) result = toggleDone(t.id);
      for (const k of entry.close) if (data.tasks[k.id]) touch('tasks', { ...data.tasks[k.id], status: k.status, completed_at: k.completed_at });
      // Posizione esplicita: i sottotask delle regole vanno in fondo, nell'ordine delle regole, come in Todoist.
      entry.added = entry.subs.map((title, i) => saveTask({ parent_id: t.id, project_id: t.project_id, title, status: 'todo', position: Date.now() + i }).id);
    }
    return { task: task(result.id), entry };
  }
  function moveTaskOccurrence(id, day, patch) {
    const source = task(id);
    if (!source || source.deleted || source.status === 'done' || !canEdit(source.project_id)) return null;
    if (!source.due_date || day < source.due_date || day < M.today() || !M.isRepeat(source.repeat)) return null;
    // La prossima data di «ogni!» nasce solo quando si spunta il task.
    if (source.repeat_from === 'completion') return day === source.due_date ? saveTask({ id, ...patch }) : null;
    const { series, tail } = window.RaptorCalendario.splitTask(source, day);
    const single = { due_date: day, repeat: 'none', repeat_text: null, ...patch };
    if (!series && !tail) return saveTask({ id, ...single });

    const kids = descendants(id);
    const plan = window.RaptorPlan;
    const reopen = new Map(M.childrenAfterDone(source, kids, Date.now(), true).map((child) => [child.id, child]));
    // Gli anticipi valgono per tutte e due, di chiunque siano; l'istante preciso resta alla serie.
    const ahead = new Map([source, ...kids].map((row) => [row.id, reminders(row.id).filter((r) => !r.at && (isMine(r) || remindersReady()))]));
    function cloneBranch(fields, freshChecklist) {
      const ids = new Map([source, ...kids].map((row) => [row.id, M.uuid()]));
      let root;
      for (const row of [source, ...kids]) {
        const { id: oldId, user_id, owner, rev, _base, created_at, updated_at, remind_at, reminded_at, last_done_at, ...copy } = row;
        if (reminderRows(oldId).some(isMine)) { delete copy.remind; delete copy.remind_offset; }
        const isRoot = oldId === id;
        const checklist = freshChecklist ? reopen.get(oldId) : null;
        const saved = saveTask({
          ...copy, ...(isRoot ? fields : checklist), id: ids.get(oldId),
          parent_id: ids.get(row.parent_id) || row.parent_id,
          deps: (plan?.deps(row) || []).map((dep) => ids.get(dep) || dep),
          time_spent: 0,
        }, { sameSection: true });
        const lost = new Set(M.lostReminders(row, saved, ahead.get(oldId)));
        for (const { id: rid, created_by, updated_at: at, ...r } of ahead.get(oldId)) if (![...lost].some((x) => x.id === rid)) addReminder({ ...r, task_id: saved.id }, false, true);
        carryReminders(saved.id);
        if (isRoot) root = data.tasks[saved.id];
      }
      return root;
    }

    if (series) {
      saveTask({ id, ...series });
      if (tail) cloneBranch(tail, true);
      return cloneBranch(single, true);
    }
    const moved = cloneBranch(single, false);
    saveTask({ id, ...tail });
    for (const child of reopen.values()) touch('tasks', { ...task(child.id), ...child });
    return moved;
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
      touch('tasks', x);
    }
    if (onShift) onShift(moved, before, { id: prev.id, start_date: prev.start_date || null, due_date: prev.due_date || null, due_time: prev.due_time || null });
  }
  function toggleDone(id, now = Date.now(), day) {
    const t = data.tasks[id];
    if (!t) return;
    if (!canEdit(t.project_id)) return deny(t);
    // Riaperto: con lui gli antenati chiusi. Fatto: con lui tutti i discendenti.
    if (t.status === 'done') {
      const saved = saveTask({ id, status: 'todo' });
      for (const a of M.reopenAncestors(t, task)) touch('tasks', { ...data.tasks[a.id], ...a });
      return saved;
    }
    const kids = descendants(id);
    const next = { ...t, ...M.nextAfterDone(t, now, day) };
    // Ricorrenza spuntata: cambia data e si ripiazza nel progetto.
    if (M.needsPlace(t, next)) place(next);
    const saved = touch('tasks', next);
    for (const c of M.childrenAfterDone(t, kids, now, next.status !== 'done')) touch('tasks', { ...data.tasks[c.id], ...c });
    return saved;
  }
  function deleteTask(id) {
    const t = data.tasks[id];
    if (!t) return;
    if (!canEdit(t.project_id)) return deny(t);
    const gone = [t, ...descendants(id)];
    for (const x of gone) touch('tasks', { ...x, deleted: 1 });
    dropDeps(new Set(gone.map((x) => x.id)), touch);
  }
  // Una copia del task e di tutti i suoi sottotask subito dopo l'originale, nella
  // stessa sezione: senza allegati, commenti, dipendenze e tempo lavorato. Torna la
  // copia e gli id creati (per Annulla). Dei promemoria riceve solo l'avviso di serie (#251).
  const COPIED = ['title', 'notes', 'status', 'project_id', 'section_id', 'due_date', 'due_time', 'start_date', 'deadline', ...M.DURATION_FIELDS, 'priority', 'labels', 'assignees', ...M.REPEAT_FIELDS, 'place'];
  function duplicateTask(id) {
    const source = task(id), ids = [];
    if (!source || !canEdit(source.project_id)) return { copia: null, ids };
    const clone = (t, extra) => {
      const kids = children(t.id);
      const fields = Object.fromEntries(COPIED.filter((k) => t[k] !== undefined).map((k) => [k, t[k]]));
      const row = saveTask({ ...fields, ...M.defaultRemindFields(fields), ...extra }, { sameSection: true });
      ids.push(row.id);
      for (const k of kids) clone(k, { parent_id: row.id, position: k.position });
      return row;
    };
    return { copia: clone(source, { parent_id: source.parent_id || null, position: source.position + 1e-3 }), ids };
  }
  // Chi dipendeva da uno di questi task non lo aspetta più.
  function dropDeps(ids, put) {
    const P = window.RaptorPlan;
    if (P) for (const d of allTasks().filter((x) => P.deps(x).some((y) => ids.has(y)))) put('tasks', { ...d, deps: P.deps(d).filter((y) => !ids.has(y)) });
  }
  // Modifiche con Annulla: ricorda com'erano le righe prima di toccarle.
  function undoable() {
    const was = new Map();
    return {
      put(kind, row) {
        const k = kind + ':' + row.id;
        if (!was.has(k)) was.set(k, [kind, data[kind][row.id] ? { ...data[kind][row.id] } : null]);
        return touch(kind, row);
      },
      undo() { for (const [kind, row] of [...was.values()].reverse()) if (row) touch(kind, { ...row }); },
    };
  }
  function saveProject(fields) {
    const prev = fields.id ? data.projects[fields.id] : null;
    if (vanished('projects', prev)) return deny({ ...prev, ...fields }, true);
    // In arrivo non si rinomina, archivia, elimina né ha madre: restano colore, ordine e colonne.
    if (M.isInbox(prev)) fields = Object.fromEntries(Object.entries(fields).filter(([k]) => !M.INBOX_LOCKED.includes(k)));
    const pos = allProjects().reduce((m, p) => Math.max(m, p.position), 0) + 1;
    // Un progetto nuovo parte da Elenco (#106).
    const row = { id: M.uuid(), name: '', color: '#2f6f9f', position: pos, deleted: 0, ...(prev || { view: 'list' }), ...fields };
    if (!prev || 'view' in fields) waitView(row.id);
    return touch('projects', row);
  }
  // ── Vista del progetto (#106) ───────────────────────────────
  // projects.view, comune a chi vede il progetto. Chi ha la sola lettura la
  // cambia per sé, su questo dispositivo (myViews), senza scrivere sul progetto.
  // viewsKnown: il server la conosce (views: 1), o senza server i progetti di
  // prima hanno già la loro. Finché non è così vale startView, e le viste scelte
  // qui (viewWait) si rimandano quando il server si aggiorna.
  const VIEW_KEY = 'raptor.projView'; // prima: l'ultima vista usata, una per tutti i progetti
  function startView(p) {
    const mine = data.prefs.views[p.id], last = localStorage.getItem(VIEW_KEY);
    let board = p.board;
    if (typeof board === 'string') { try { board = JSON.parse(board); } catch { board = null; } }
    return M.isProjectView(mine) ? mine : !M.isDefaultBoard(board) ? 'kanban' : M.isProjectView(last) ? last : null;
  }
  function projectView(id) {
    const p = project(id);
    if ((!p || !canEdit(id)) && data.myViews[id]) return data.myViews[id];
    return M.projectView(p && !data.viewsKnown && !M.isProjectView(p.view) ? { view: startView(p) } : p);
  }
  const localProjectViews = () => Object.fromEntries(Object.values(data.projects).filter((p) => M.isProjectView(p.view)).map((p) => [p.id, 1]));
  const waitView = (id) => { if (hasServer() && !data.viewsKnown) (data.viewWait = data.viewWait || {})[id] = 1; };
  function setProjectView(id, view) {
    if (!M.isProjectView(view)) return;
    const p = project(id);
    if (p && canEdit(id)) { delete data.myViews[id]; if (p.view !== view) saveProject({ id, view }); return; }
    // Scegliere quella comune vuol dire tornare a seguirla.
    delete data.myViews[id];
    if (projectView(id) !== view) data.myViews[id] = view;
    persist();
    emit();
  }
  // Una volta, quando si sa che la vista si salva: i progetti di prima ne
  // prendono una e la preferenza del dispositivo sparisce. Col server solo i
  // miei che non ce l'hanno; in sola lettura resta quella che vedevo io.
  function adoptViews() {
    for (const p of Object.values(data.projects)) {
      if (p.deleted) continue;
      const mine = data.prefs.views[p.id], view = M.isProjectView(p.view) ? null : startView(p);
      if (hasServer() && !canEdit(p.id)) { if (M.isProjectView(mine) && mine !== M.projectView(p) && !data.myViews[p.id]) data.myViews[p.id] = mine; }
      else if (!view) continue;
      else if (!hasServer()) data.projects[p.id] = { ...p, view };
      else if (owns(p)) touch('projects', { ...p, view }, false);
    }
    data.viewsKnown = 1;
    try { localStorage.removeItem(VIEW_KEY); } catch {}
  }
  // Il progetto e tutti i suoi sottoprogetti (anche archiviati), lui per primo.
  function family(id) {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const p of Object.values(data.projects)) if (!p.deleted && p.parent_id === out[i] && !out.includes(p.id)) out.push(p.id);
    return out.filter((x) => data.projects[x]);
  }
  // Quello che va via eliminandolo: non i sottoprogetti di altre persone, che il server fa risalire.
  function doomed(id) {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const p of Object.values(data.projects)) if (!p.deleted && p.parent_id === out[i] && owns(p) && !out.includes(p.id)) out.push(p.id);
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
    if (!M.projectAllows(p, 'archive')) return null;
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
    if (!M.projectAllows(p, 'delete')) return null;
    const at = on ? Date.now() : null;
    for (const x of family(id)) if (owns(data.projects[x]) && !!data.projects[x].trashed_at !== !!on) touch('projects', { ...data.projects[x], trashed_at: at });
    if (!on && p.parent_id && hidden(data.projects[p.parent_id])) touch('projects', { ...data.projects[id], parent_id: null });
    return data.projects[id];
  }
  // Elimina per sempre: progetto, sottoprogetti, sezioni, task ed eventi.
  function destroyProject(id) {
    if (!owns(data.projects[id])) return deny(null);
    if (!M.projectAllows(data.projects[id], 'delete')) return null;
    const ids = new Set(doomed(id));
    const gone = new Set(Object.values(data.tasks).filter((t) => !t.deleted && ids.has(t.project_id)).map((t) => t.id));
    for (const t of Object.values(data.tasks)) if (!t.deleted && ids.has(t.project_id)) touch('tasks', { ...t, deleted: 1 });
    for (const e of Object.values(data.events)) if (!e.deleted && ids.has(e.project_id)) touch('events', { ...e, deleted: 1 });
    for (const x of Object.values(data.sections)) if (!x.deleted && ids.has(x.project_id)) touch('sections', { ...x, deleted: 1 });
    dropDeps(gone, touch);
    for (const x of ids) touch('projects', { ...data.projects[x], deleted: 1 });
  }
  // Senza server il cestino lo svuota il telefono (col server lo fa lui).
  function purgeTrash(now = Date.now()) {
    for (const p of trashedProjects()) if (p.trashed_at < now - TRASH_DAYS * 86400000 && (!p.parent_id || !data.projects[p.parent_id]?.trashed_at)) destroyProject(p.id);
  }
  // Duplica con i sottoprogetti, le sezioni e i task aperti (con i loro
  // sottotask e le dipendenze tra loro). Non si copiano persone, promemoria,
  // luoghi e allegati.
  const PROJECT_FIELDS = ['name', 'color', 'position', 'description', 'status', 'target_date', 'parent_id'];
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
        name: x === id ? name || `${p.name} (copia)` : p.name, position: x === id ? pos : p.position, view: projectView(x), archived_at: null, trashed_at: null, deleted: 0 });
      waitView(pmap.get(x));
    }
    const all = Object.values(data.tasks).filter((t) => !t.deleted && pmap.has(t.project_id));
    const top = all.filter((t) => !t.parent_id || !all.some((x) => x.id === t.parent_id));
    const keep = new Set(top.filter((t) => t.status !== 'done').flatMap((t) => [t.id, ...M.descendants(t.id, all).map((x) => x.id)]));
    const smap = new Map();
    for (const s of Object.values(data.sections)) if (!s.deleted && !s.archived && pmap.has(s.project_id)) {
      smap.set(s.id, M.uuid());
      // Come per i task, le persone non si copiano: nemmeno quelle delle regole.
      const config = M.cleanSectionConfig(s.config);
      delete config.rules.assign;
      touch('sections', { id: smap.get(s.id), project_id: pmap.get(s.project_id), name: s.name, position: s.position, archived: 0, archived_at: null, config, created_at: Date.now(), deleted: 0 });
    }
    const tmap = new Map([...keep].map((x) => [x, M.uuid()]));
    const now = Date.now();
    for (const tid of keep) {
      const t = data.tasks[tid];
      const { _base, rev, user_id, owner, ...rest } = t;
      touch('tasks', { ...rest, id: tmap.get(tid), project_id: pmap.get(t.project_id), parent_id: t.parent_id ? tmap.get(t.parent_id) || null : null, section_id: smap.get(t.section_id) || null,
        deps: (Array.isArray(t.deps) ? t.deps : []).map((d) => tmap.get(d)).filter(Boolean), assignees: [], remind: 'none', remind_offset: 0, remind_at: null,
        reminded_at: null, place: null, time_spent: 0, created_at: now, completed_at: t.status === 'done' ? t.completed_at : null, deleted: 0 });
    }
    // L'ordine a mano resta quello che si vedeva.
    for (const [from, to] of pmap) if (sortMode('project:' + from) === 'manual') setSort('project:' + to, 'manual');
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
  // Elimina il progetto, i sottoprogetti, le loro sezioni e i loro task (e sottotask)
  // a cascata (B3); gli Eventi restano, senza progetto. Torna la funzione che annulla tutto.
  function deleteProject(id) {
    const p = data.projects[id];
    if (!p || !M.projectAllows(p, 'delete')) return null;
    if (!owns(p)) return deny(null);
    const u = undoable();
    const pids = new Set(doomed(id));
    const gone = allTasks().filter((t) => pids.has(t.project_id));
    for (const t of gone) u.put('tasks', { ...t, deleted: 1 });
    dropDeps(new Set(gone.map((t) => t.id)), u.put);
    for (const x of Object.values(data.sections)) if (!x.deleted && pids.has(x.project_id)) u.put('sections', { ...x, deleted: 1 });
    for (const e of Object.values(data.events)) if (!e.deleted && pids.has(e.project_id)) u.put('events', { ...e, project_id: null });
    for (const pid of pids) u.put('projects', { ...data.projects[pid], deleted: 1 });
    return u.undo;
  }

  // ── Ordine manuale (F1, #83; spec #131) ────────────────────
  // Ordine del progetto: position dei task, comune. Ordine di Oggi e Prossimi:
  // personale (taskOrder, «scope:id» → { position, day, updated_at }), valido
  // finché il task ha ancora la data day. Scelta Automatico/Manuale per vista
  // (viewSort, chiavi di M.isViewKey): personale. Tutto sincronizzato coi miei
  // dispositivi; un server vecchio non lo conosce e allora Manuale non c'è.
  const manualSupported = () => !hasServer() || !!data.order;
  const sortMode = (key) => (manualSupported() && data.viewSort[key]?.mode === 'manual' ? 'manual' : 'auto');
  // Sceglie Automatico o Manuale per la vista: vale anche in sola lettura. false se non si può.
  function setSort(key, mode) {
    if (!M.isViewKey(key) || !M.SORT_MODES.includes(mode) || (mode === 'manual' && !manualSupported())) return false;
    if ((data.viewSort[key]?.mode || 'auto') === mode) return true;
    data.viewSort[key] = { mode, updated_at: Math.max(Date.now(), (data.viewSort[key]?.updated_at || 0) + 1) };
    data.dirtyViewSort[key] = 1;
    changed();
    return true;
  }
  const personal = (key) => M.ORDER_SCOPES.includes(key);
  // Posizione personale di t nella vista (today/upcoming), o null se non piazzato.
  const orderPos = (scope, t) => { const o = data.taskOrder[scope + ':' + t.id]; return o && o.day === (t.due_date ?? null) ? o.position : null; };
  // auto: posto calcolato, non scelto. Non prende l'ora di adesso ma quella già salvata
  // più 1, così un dispositivo non aggiornato perde sempre contro un trascinamento fatto
  // altrove (il server tiene il più recente e gli rimanda quello; a pari merito vale
  // l'ultimo arrivato, che torna a tutti).
  function setOrder(scope, t, position, auto = false) {
    const k = scope + ':' + t.id, next = (data.taskOrder[k]?.updated_at || 0) + 1;
    data.taskOrder[k] = { position, day: t.due_date ?? null, updated_at: auto ? next : Math.max(Date.now(), next) };
    data.dirtyTaskOrder[k] = 1;
  }
  // I task della lista nell'ordine della vista: Automatico (data, ora, priorità;
  // i sottotask per posizione) o Manuale (posizione; in Oggi e Prossimi chi non è
  // piazzato entra con la regola). list: un gruppo intero (un giorno, una sezione).
  function sorted(key, list, { notifica = true } = {}) {
    const mode = sortMode(key);
    if (!personal(key) || mode !== 'manual') return M.sortTasks(list, M.viewOrder(key, mode));
    const pos = (t) => orderPos(key, t);
    const out = M.manualOrder(list, pos);
    // Arrivato senza posto (da un collaboratore, dall'API, rimandato altrove): la prima
    // volta che compare in Manuale il posto dove compare diventa il suo, così non si
    // sposta più quando lui o gli altri cambiano ora o priorità.
    const fill = M.fillPositions(out, pos);
    for (const r of fill) setOrder(key, data.tasks[r.id], r.position, true);
    if (fill.length) changed(notifica);
    return out;
  }
  // Posizione nel progetto per t con la regola d'inserimento, fra i fratelli
  // aperti (radici della sua sezione, o figli del suo padre); se serve rinumera.
  function place(t) {
    const sib = tasks().filter((x) => x.id !== t.id && x.status !== 'done' && M.sameSiblings(x, t, parent));
    const slot = M.insertSlot(M.sortTasks(sib, 'manual'), t);
    for (const r of slot.renumber || []) touch('tasks', { ...data.tasks[r.id], position: r.position });
    t.position = slot.position;
  }
  // Nuovo o rimandato in un giorno la cui vista (Oggi o Prossimi) è in Manuale:
  // prende subito il suo posto personale con la regola, così poi non si sposta
  // più quando gli altri cambiano ora o priorità. Chi non era piazzato lo
  // diventa, nell'ordine mostrato.
  function placeMine(t) {
    const t0 = M.today();
    const scope = t.due_date === t0 ? 'today' : t.due_date > t0 ? 'upcoming' : null;
    if (!scope || t.status === 'done' || sortMode(scope) !== 'manual') return;
    const list = M.manualOrder(tasks().filter((x) => x.id !== t.id && x.status !== 'done' && x.due_date === t.due_date), (x) => orderPos(scope, x));
    const known = list.every((x) => orderPos(scope, x) != null);
    const rows = list.map((x, i) => ({ ...x, position: known ? orderPos(scope, x) : i + 1 }));
    if (!known) for (const r of rows) setOrder(scope, r, r.position, true);
    const slot = M.insertSlot(rows, t);
    for (const r of slot.renumber || []) setOrder(scope, data.tasks[r.id], r.position, true);
    setOrder(scope, t, slot.position, true);
  }
  // Passaggio a Manuale: col primo trascinamento (to: il task come sarà nel punto
  // d'arrivo) o con l'import (senza to). Il gruppo d'arrivo si riscrive com'è mostrato.
  // Degli altri gruppi del progetto (sezioni, «Senza sezione») quelli già ordinati a
  // mano tengono le loro posizioni; i mai ordinati (M.handOrdered) prendono l'ordine
  // mostrato, altrimenti comparirebbero in quello di creazione, e restano riconoscibili
  // come mai ordinati. Dopo un import invece contano come ordinati, come il file.
  // In Oggi e Prossimi basta il giorno d'arrivo: gli altri li completa sorted, che
  // tiene i posti ancora validi. I sottotask sono già per posizione.
  function freeze(key, to = null) {
    const open = tasks().filter((x) => x.status !== 'done');
    if (personal(key)) {
      M.sortTasks(open.filter((x) => x.due_date === to.due_date && M.reorderable(x, key))).forEach((x, i) => setOrder(key, x, i + 1));
      return;
    }
    const pid = key.startsWith('project:') ? key.slice(8) : null;
    if (!pid || !canEdit(pid)) return;
    const groups = [];
    for (const x of open) if (x.project_id === pid && !parent(x)) { const g = groups.find((l) => M.sameSiblings(l[0], x, parent)); if (g) g.push(x); else groups.push([x]); }
    for (const list of groups) {
      const here = !!to && M.sameSiblings(list[0], to, parent);
      if (!here && M.handOrdered(list)) continue;
      const from = to && !here ? M.createdFrom(list) : 1;
      M.sortTasks(list, sortMode(key)).forEach((x, i) => { if (x.position !== from + i) touch('tasks', { ...data.tasks[x.id], position: from + i }); });
    }
  }
  // Trascinamento: id va al posto index della lista mostrata (ids: gli id nell'ordine
  // mostrato, con o senza id), con patch per i campi del punto d'arrivo (giorno,
  // sezione). La vista passa a Manuale partendo dall'ordine mostrato (freeze). In Oggi e Prossimi l'ordine è
  // personale (anche in sola lettura, ma la patch no); nel progetto serve poter
  // scrivere. Gli In ritardo di Oggi non si riordinano. Torna il task o null;
  // out.entry dice cosa hanno fatto le regole della sezione d'arrivo (come enterTask),
  // out.undo rimette tutte le posizioni cambiate qui, anche degli altri gruppi.
  function reorder(key, ids, id, index, patch = {}, out = {}) {
    let t = data.tasks[id];
    if (!t || t.deleted || !M.isViewKey(key) || !manualSupported()) return null;
    if (key === 'today' && !M.reorderable(t, key)) return null;
    const mine = personal(key);
    if ((!mine || Object.keys(patch).length) && (!canEdit(t.project_id) || ('project_id' in patch && !canEdit(patch.project_id)))) return deny(null);
    const wasPos = tasks().map((x) => [x.id, x.position]), wasOrder = { ...data.taskOrder };
    // In Oggi e Prossimi la patch (il giorno d'arrivo) va prima: può piazzare gli altri della lista.
    if (mine && Object.keys(patch).length) t = saveTask({ id, ...patch });
    const others = ids.filter((x) => x !== id).map((x) => data.tasks[x]).filter(Boolean);
    const pos = mine ? (x) => orderPos(key, x) : (x) => data.tasks[x.id].position;
    if (sortMode(key) !== 'manual') freeze(key, { ...t, ...patch });
    const rows = others.map((x) => ({ id: x.id, position: pos(x) }));
    // Nel progetto il primo riordino a mano di un gruppo lo rinumera da 1: è il segno che legge M.handOrdered.
    const ok = rows.every((r, i) => r.position != null && (!i || r.position > rows[i - 1].position)) && (mine || !rows.length || M.handOrdered(rows));
    let slot;
    if (ok) slot = M.sectionSlot(rows, index, id);
    else {
      const at = Math.max(0, Math.min(rows.length, index));
      slot = { position: at + 1, renumber: rows.map((r, i) => ({ id: r.id, position: i < at ? i + 1 : i + 2 })) };
    }
    if (mine) {
      // Tutto l'ordine mostrato diventa scelto, non solo il task trascinato: i posti automatici
      // dei vicini altrimenti perderebbero contro quelli di un dispositivo non aggiornato.
      const now = new Map((slot.renumber || rows).map((r) => [r.id, r.position]));
      for (const x of others) setOrder(key, x, now.get(x.id));
      setOrder(key, t, slot.position);
      changed();
    } else {
      for (const r of slot.renumber || []) touch('tasks', { ...data.tasks[r.id], position: r.position });
      const r = enterTask({ id, ...patch, position: slot.position });
      t = r.task;
      out.entry = r.entry;
    }
    setSort(key, 'manual');
    const moved = wasPos.filter(([x, p]) => data.tasks[x].position !== p);
    const orders = Object.keys(data.taskOrder).filter((k) => data.taskOrder[k] !== wasOrder[k]);
    out.undo = () => {
      for (const [x, position] of moved) if (data.tasks[x] && !data.tasks[x].deleted) touch('tasks', { ...data.tasks[x], position });
      // Chi non aveva un posto personale torna non piazzato (senza giorno la posizione non vale).
      for (const k of orders) { const o = wasOrder[k], i = k.indexOf(':'); setOrder(k.slice(0, i), { id: k.slice(i + 1), due_date: o ? o.day : null }, o ? o.position : 0); }
      if (orders.length) changed();
    };
    return t;
  }
  // Il + lasciato al posto index della lista mostrata: il task nuovo (fields, con
  // il giorno o la sezione di quel punto) nasce lì. Torna il task o null.
  function placeNew(key, ids, index, fields, opts) {
    const t = saveTask(fields, opts);
    return (t && reorder(key, ids, t.id, index)) || t;
  }

  // ── Import da Todoist ──────────────────────────────────────
  // Salva quello che RaptorImport ha letto (fromCsv, fromApi). I progetti con lo
  // stesso nome si riusano; niente doppioni (stesso progetto, titolo, data e titolo del
  // padre) se importi due volte lo stesso file. Ordine manuale (F1): ogni progetto in cui
  // l'import crea task, anche uno che c'era già o In arrivo, si apre in Manuale con
  // l'ordine del file. I task che c'erano già restano nell'ordine a mano del loro
  // gruppo o, se non l'ha, in quello in cui li si vedeva (freeze); i nuovi vanno dopo.
  function importTodoist(I) {
    const projByKey = new Map();
    for (const p of I.projects) {
      const same = projects().find((x) => x.name.trim().toLowerCase() === p.name.trim().toLowerCase());
      projByKey.set(p.key, same ? same.id : saveProject({ name: p.name, color: p.color, ...(p.view && { view: p.view }) }).id);
    }
    const projectOf = (key) => projByKey.get(key) || inbox()?.id || null;
    // Un progetto omonimo in sola lettura non riceve niente: i suoi task finiscono in In arrivo (saveTask).
    const destOf = (key) => { const id = projectOf(key); return canEdit(id) ? id : inbox()?.id || null; };
    const titleOf = (t) => t.title || 'Senza titolo', inFile = new Map(I.tasks.map((t) => [t.key, t]));
    const sign = (project_id, t, up) => JSON.stringify([project_id, up ? titleOf(up) : null, titleOf(t), t.due_date || '']);
    const existing = new Map(tasks().map((t) => [sign(t.project_id, t, parent(t)), t.id]));
    // Chiave del file → id: anche dei task che ci sono già, così un sottotask nuovo trova suo padre.
    const idByKey = new Map();
    for (const t of I.tasks) {
      const twin = [projectOf(t.project), destOf(t.project)].map((id) => existing.get(sign(id, t, inFile.get(t.parent)))).find(Boolean);
      if (twin) idByKey.set(t.key, twin);
    }
    const fresh = I.tasks.filter((t) => !idByKey.has(t.key)), oldParents = new Set(fresh.map((t) => idByKey.get(t.parent)).filter(Boolean));
    // Le viste dei progetti in cui nascono task: con un server che non conosce l'ordine manuale restano in Automatico.
    const keys = [...new Set(fresh.map((t) => destOf(t.project)).filter(Boolean))].map((id) => 'project:' + id).filter((k) => M.isViewKey(k) && manualSupported());
    for (const k of keys) freeze(k);
    // Sezioni nell'ordine del file (anche oltre le 20: l'import non tronca); quelle archiviate si archiviano dopo i task.
    // Nomi uguali nello stesso progetto restano sezioni distinte (B3); compressa vale per chi importa (B4).
    // Una sezione che c'era già e in cui non nasce nessun task (file reimportato) non si ripete.
    const secByKey = new Map(), had = new Set(Object.values(data.sections).filter((x) => !x.deleted).map((x) => `${x.project_id}|${x.name}`));
    for (const x of I.sections || []) {
      const project_id = x.project ? projByKey.get(x.project) : inbox()?.id || null;
      if (had.has(`${project_id}|${M.sectionName(x.name)}`) && !fresh.some((t) => t.section === x.key)) continue;
      const row = project_id && saveSection({ project_id, name: x.name, config: {} }, { force: true });
      if (!row) continue;
      secByKey.set(x.key, row.id);
      if (x.collapsed) setSectionCollapsed(row.id, true);
    }
    let n = 0;
    // La posizione segue l'ordine del file (t.order, che vale fra fratelli), dopo le radici
    // aperte che ci sono già in «Senza sezione» o dopo i sottotask che il padre ha già; il resto è nuovo: da 1.
    const opened = tasks().filter((t) => t.status !== 'done'), ends = new Map(fresh.map((t) => destOf(t.project)).filter(Boolean).map((id) => [id, M.sectionEnd(opened, id, null)]));
    for (const id of oldParents) ends.set(id, Math.max(0, ...children(id).map((t) => t.position || 0)) + 1);
    // I.tasks è già in ordine di livello: il padre è sempre creato prima.
    for (const t of fresh) {
      const project_id = projectOf(t.project);
      const parent_id = t.parent ? idByKey.get(t.parent) || null : null;
      const base = parent_id ? ends.get(parent_id) || 1 : secByKey.has(t.section) ? 1 : ends.get(destOf(t.project)) || 1;
      const repeat = M.settleRepeat(t);
      const notes = [t.notes, t.labels && t.labels.length ? 'Etichette: ' + t.labels.join(', ') : ''].filter(Boolean).join('\n\n');
      const saved = saveTask({ title: titleOf(t), notes, priority: t.priority || 0, project_id, parent_id,
        due_date: t.due_date || (repeat.repeat !== 'none' ? M.today() : null), due_time: t.due_date ? t.due_time : null, deadline: t.deadline || null, ...M.settleDuration(t), ...repeat, position: base + (Number.isFinite(t.order) ? t.order : I.tasks.length + n),
        ...(t.section && secByKey.has(t.section) && !parent_id ? { section_id: secByKey.get(t.section) } : {}) });
      idByKey.set(t.key, saved.id);
      // Anche i sottotask restano nell'ordine del file: la vista del padre in Manuale.
      if (parent_id) setSort('task:' + parent_id, 'manual');
      n++;
    }
    for (const x of I.sections || []) if (x.archived && secByKey.has(x.key)) archiveSection(secByKey.get(x.key));
    for (const k of keys) setSort(k, 'manual');
    return { n, skipped: I.tasks.length - n, projects: I.projects.length, sections: secByKey.size };
  }

  // ── Sezioni (B2 #70, B3 #71; ticket #126) ──────────────────
  // Sezioni della lista e colonne del Kanban sono la stessa cosa.
  const sections = (projectId) => M.activeSections(Object.values(data.sections), projectId);
  const section = (id) => (id && data.sections[id] && !data.sections[id].deleted ? data.sections[id] : null);
  // Crea (senza id) o cambia una sezione. null se il progetto ha già 20 sezioni
  // attive o in sola lettura. position: in coda se non detta. opts.force: l'import
  // da Todoist non tronca i dati oltre il limite (B3 sez. 1).
  function saveSection(fields, opts = {}) {
    const prev = fields.id ? data.sections[fields.id] : null;
    if (vanished('sections', prev)) return deny({ ...prev, ...fields }, true);
    const pid = prev ? prev.project_id : fields.project_id;
    if (!pid || !data.projects[pid] || data.projects[pid].deleted) return null;
    if (!canEdit(pid)) return deny(prev);
    if (!prev && !opts.force && !M.canAddSection(Object.values(data.sections), pid)) return null;
    const list = sections(pid).filter((x) => !prev || x.id !== prev.id);
    const row = { id: M.uuid(), project_id: pid, name: '', position: null, archived: 0, archived_at: null, created_at: Date.now(), deleted: 0, ...(prev || {}), ...fields, project_id: pid };
    row.name = M.sectionName(row.name);
    if (!row.name) return prev || null;
    row.config = M.cleanSectionConfig(row.config);
    if (row.position == null || typeof row.position !== 'number') {
      const slot = M.sectionSlot(list, list.length, row.id);
      row.position = slot.position;
    }
    return touch('sections', row);
  }
  // Mette la sezione al posto index fra le vive del progetto, rinumerando se serve.
  function moveSection(id, index) {
    const x = section(id);
    if (!x || !canEdit(x.project_id)) return x;
    const slot = M.sectionSlot(sections(x.project_id).filter((y) => y.id !== id), index, id);
    for (const r of slot.renumber || []) touch('sections', { ...data.sections[r.id], position: r.position });
    return touch('sections', { ...x, position: slot.position });
  }
  // Tutte le sezioni attive, di ogni progetto (per «/sezione» nell'inserimento rapido).
  const allSections = () => Object.values(data.sections).filter((x) => !x.deleted && !x.archived);
  const archivedSections = (projectId) => M.sortSections(Object.values(data.sections).filter((s) => !s.deleted && s.archived && (s.project_id ?? null) === (projectId ?? null)));
  // I task radice della sezione (anche fatti) e i loro sottotask.
  const sectionTasks = (id) => tasks().filter((t) => t.section_id === id && !parent(t)).flatMap((t) => [t, ...descendants(t.id)]);
  // Il ciclo di vita (B3 sez. 2-4) torna la funzione che annulla, o null se non si può.
  // Archivia: sezione archiviata, task e sottotask chiusi (i ricorrenti non avanzano).
  function archiveSection(id) {
    const x = data.sections[id];
    if (!x || x.deleted || x.archived) return null;
    if (!canEdit(x.project_id)) return deny(null);
    const u = undoable(), now = Date.now();
    for (const t of sectionTasks(id)) if (t.status !== 'done') u.put('tasks', { ...t, status: 'done', completed_at: now });
    u.put('sections', { ...x, archived: 1, archived_at: now });
    return u.undo;
  }
  // Ripristina: i task restano fatti. Con 20 sezioni attive non si può.
  function unarchiveSection(id) {
    const x = data.sections[id];
    if (!x || x.deleted || !x.archived) return null;
    if (!canEdit(x.project_id)) return deny(null);
    if (!M.canAddSection(Object.values(data.sections), x.project_id)) return null;
    const u = undoable();
    u.put('sections', { ...x, archived: 0, archived_at: null });
    return u.undo;
  }
  // Elimina la sezione con tutti i suoi task e sottotask.
  function deleteSection(id) {
    const x = data.sections[id];
    if (!x || x.deleted) return null;
    if (!canEdit(x.project_id)) return deny(null);
    const u = undoable();
    const gone = sectionTasks(id);
    for (const t of gone) u.put('tasks', { ...t, deleted: 1 });
    dropDeps(new Set(gone.map((t) => t.id)), u.put);
    u.put('sections', { ...x, deleted: 1 });
    return u.undo;
  }
  // Sposta la sezione, con task e sottotask, in un altro progetto (write su entrambi,
  // meno di 20 sezioni attive là); gli assegnati si limitano alle persone del nuovo progetto.
  function moveSectionToProject(id, projectId) {
    const x = section(id), p2 = project(projectId);
    if (!x || !p2 || x.project_id === projectId) return null;
    if (!canEdit(x.project_id) || !canEdit(projectId)) return deny(null);
    if (!x.archived && !M.canAddSection(Object.values(data.sections), projectId)) return null;
    const aud = M.isInbox(p2) ? new Set() : Array.isArray(p2.people) ? new Set(p2.people.map((q) => q.id)) : null;
    const only = (list) => (aud && Array.isArray(list) ? list.filter((i) => aud.has(i)) : list);
    const u = undoable();
    const list = sections(projectId), slot = M.sectionSlot(list, list.length, id);
    for (const r of slot.renumber || []) u.put('sections', { ...data.sections[r.id], position: r.position });
    const config = JSON.parse(JSON.stringify(x.config || {}));
    if (config.rules && config.rules.assign) {
      config.rules.assign.to = only(config.rules.assign.to);
      if (!config.rules.assign.to.length && config.rules.assign.add) delete config.rules.assign;
    }
    for (const t of sectionTasks(id)) u.put('tasks', { ...t, project_id: projectId, assignees: only(t.assignees) });
    u.put('sections', { ...x, project_id: projectId, position: slot.position, config });
    return u.undo;
  }
  // Dati salvati prima delle sezioni: board e col dei progetti diventano
  // sezioni e section_id delle radici (B2 sez. 4). Una volta sola, e solo per
  // l'app senza server: col server le sezioni le dà il server. Gli id sono quelli che
  // darebbe lui (M.colSectionIds), e la conversione non è una modifica: con updated_at 1,
  // e un passo avanti per i task, non vince su niente che sia stato cambiato davvero.
  function migrateLocalSections() {
    if (data.sec || hasServer()) return;
    for (const p of allProjects()) {
      if (!p.board || Object.values(data.sections).some((x) => x.project_id === p.id)) continue;
      const board = typeof p.board === 'string' ? (() => { try { return JSON.parse(p.board); } catch { return null; } })() : p.board;
      const r = M.sectionsFromBoard(board, Object.values(data.tasks).filter((t) => t.project_id === p.id));
      if (!r.sections.length) continue;
      const ids = M.colSectionIds(p.id, board.cols, (id) => !!data.sections[id]);
      // Con le colonne cambiate da scollegati il server può non avere queste sezioni.
      const sameBoard = !data.dirty.projects[p.id] || JSON.stringify(baseOf('projects', p.id)?.board ?? null) === JSON.stringify(p.board);
      r.sections.forEach((c, i) => { touch('sections', { id: ids[i], project_id: p.id, archived: 0, archived_at: null, created_at: Date.now(), deleted: 0, ...c }).updated_at = 1; });
      for (const [tid, i] of r.assign) {
        const at = data.tasks[tid].updated_at || 0;
        touch('tasks', { ...data.tasks[tid], section_id: ids[i] }).updated_at = at + 1;
        // Un server dove il task c'era già lo mette, aggiornandosi, nella colonna che aveva nella base.
        // Se qui non l'ha cambiata, anche la base ha già quella sezione e la conversione non risulta
        // una modifica; altrimenti è una versione che il server può avere (vedi rememberTry).
        const b = baseOf('tasks', tid), c = b && M.legacyColOf(b, board.cols), there = c ? board.cols.indexOf(c) : i;
        if (b && c && there === i && sameBoard) b.section_id = ids[i];
        else if (b) data.tries.tasks[tid] = [...(data.tries.tasks[tid] || []), { section_id: ids[there] }].slice(-MAX_TRIES);
      }
    }
    data.sec = 1;
    persist();
  }

  // ── Eventi del calendario e sveglie ─────────────────────────
  // I calendari collegati, dal server a ogni sync (ADR 0020). Quelli nascosti non si
  // vedono da nessuna parte e non avvisano; gli eventi restano qui.
  const calendars = () => data.calendars || [];
  const calendar = (id) => (id ? calendars().find((c) => c.id === id) || null : null);
  const eventLock = (e) => M.eventLock(e, calendar(e?.calendar));
  const events = () => { const off = new Set(calendars().filter((c) => c.hidden).map((c) => c.id)); return Object.values(data.events).filter((e) => !e.deleted && !inHidden(e) && !off.has(e.calendar)); };
  // Si vede subito; se il server non risponde torna com'era.
  async function setCalendar(id, patch) {
    const c = calendar(id), old = c && { ...c };
    if (!c) return;
    // Un calendario nascosto non avvisa: il telefono riprogramma.
    Object.assign(c, patch); persist(); emit(); scheduleNative();
    try { await api('/api/calendars/' + encodeURIComponent(id), { method: 'PATCH', body: patch }); } catch (err) {
      const now = calendar(id);
      if (now) Object.assign(now, old);
      persist(); emit(); scheduleNative();
      throw err;
    }
  }
  // Risposta a un invito: solo con la rete, perché chi risponde deve sapere se è partita.
  async function rsvp(id, response, all = false) {
    const r = await api('/api/events/' + encodeURIComponent(id) + '/rsvp', { body: { response, all }, timeout: 60000 });
    await sync().catch(() => {});
    return r;
  }
  const event = (id) => data.events[id] || null;
  const alarms = () => Object.values(data.alarms).filter((a) => !a.deleted).sort((a, b) => a.time.localeCompare(b.time) || a.created_at - b.created_at);
  const alarm = (id) => data.alarms[id] || null;
  function saveEvent(fields) {
    const prev = fields.id ? data.events[fields.id] : null;
    if (vanished('events', prev)) return deny({ ...prev, ...fields }, true);
    if (prev && !canEdit(prev.project_id)) return deny(prev);
    if (fields.project_id && !canEdit(fields.project_id)) { deny(); fields = { ...fields, project_id: prev ? prev.project_id || null : null }; }
    const e = { id: M.uuid(), title: '', notes: '', location: '', start_date: M.today(), start_time: null, end_date: null, end_time: null,
      repeat: 'none', color: null, remind: 'none', remind_offset: 0, calendar: null, busy: 1, attendees: [], meeting_url: null, created_at: Date.now(), deleted: 0, ...(prev || {}), ...fields };
    if (e.end_date && e.end_date <= e.start_date) e.end_date = null;
    if (!e.start_time) e.end_time = null;
    if (e.remind === 'none') e.remind_offset = 0;
    if (!prev) for (const k of ['others', 'locked']) delete e[k]; // la copia di un evento altrui è propria
    settleRule('events', prev, e);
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
  let notificaInCoda = false;
  function changed(notifica = true) {
    if (hasServer()) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 700); }
    notificaInCoda = notificaInCoda || notifica;
    if (flushQueued) return;
    flushQueued = true;
    queueMicrotask(() => {
      const aggiorna = notificaInCoda;
      flushQueued = notificaInCoda = false;
      persist();
      if (aggiorna) { emit(); scheduleNative(); }
    });
  }
  // Cancellazioni già sincronizzate e vecchie di 30 giorni: il server le
  // conserva, sul dispositivo non servono più. Se un server non c'è mai stato, le
  // righe nate qui non le aspetta nessuno: senza questo la memoria del telefono
  // crescerebbe sempre. Quelle di una copia hanno una base: il loro server le ha.
  function dropOldTombstones() {
    if (data.moved) data.moved = recentMoves();
    dropLooseReminders();
    const old = Date.now() - 30 * 86400000, alone = !hasServer() && !data.me && !data.home;
    for (const k of KINDS) for (const id in data[k]) {
      const r = data[k][id];
      if (r.deleted && ((alone && !data.base[k][id]) || !data.dirty[k][id]) && (r.updated_at || 0) < old) { delete data[k][id]; settle(k, id); }
    }
  }
  function emit() { for (const fn of listeners) try { fn(); } catch (e) { console.error(e); } }

  // Modelli sul telefono: la lista è anche la coda di invio.
  const templateKey = 'raptor.templates', Templates = window.RaptorTemplates;
  let templateRun, templateLink, templateNotice = 0;
  const deletingTemplates = new Set(), templateErrors = new Map();
  function localTemplates() {
    if (!isApp) return [];
    try {
      const rows = JSON.parse(localStorage.getItem(templateKey) || '[]');
      // Il motivo di un rifiuto riguarda il server collegato.
      return Array.isArray(rows) ? rows.map(({ error, ...r }) => { const e = server() && (templateErrors.get(r.id) || error); return e ? { ...r, error: e } : r; }) : [];
    } catch { return []; }
  }
  const templateRow = (data) => ({ id: M.uuid(), data, created_at: Date.now() });
  function writeTemplates(rows) {
    try { localStorage.setItem(templateKey, JSON.stringify(rows)); }
    catch { throw new Error('Su questo telefono non c’è abbastanza spazio per il modello'); }
  }
  function saveLocalTemplate(data) {
    const rows = localTemplates();
    if (rows.length >= Templates.MAX_TEMPLATES) throw new Error(`Al massimo ${Templates.MAX_TEMPLATES} modelli`);
    const row = templateRow(Templates.checked(data));
    writeTemplates([...rows, row]);
    return row;
  }
  function restoreLocalTemplates(models) {
    if (!models.length) return { values: {}, added: 0, skipped: 0 };
    const rows = localTemplates();
    const next = Templates.missing(models, rows.map((r) => Templates.key(r.data)));
    const added = next.filter(Templates.fits).slice(0, Math.max(0, Templates.MAX_TEMPLATES - rows.length));
    return { values: added.length ? { [templateKey]: JSON.stringify([...rows, ...added.map(templateRow)]) } : {},
      added: added.length, skipped: next.length - added.length };
  }
  function matchingTemplate(list, data) {
    if (!Array.isArray(list)) throw notRaptor();
    const wanted = Templates.key(data);
    return list.find((t) => t.mine && Templates.key(t.data) === wanted);
  }
  function sendTemplates(retry = false) {
    if (!isApp || !server() || server().linking) return;
    if (templateRun?.from === link) return templateRun.done;
    if (templateLink?.from !== link) templateLink = { from: link, tried: new Set(), refused: new Set() };
    const { tried, refused } = templateLink;
    const run = { from: link, active: null };
    const rows = localTemplates().filter((r) => retry || !tried.has(r.id));
    if (!rows.length) return;
    templateRun = run;
    run.done = (async () => {
      for (const row of rows) {
        if (run.from !== link) return;
        if (deletingTemplates.has(row.id) || !localTemplates().some((r) => r.id === row.id)) continue;
        const active = run.active = { id: row.id };
        try {
          const { templates } = await api('/api/templates');
          if (run.from !== link) return;
          active.remote = matchingTemplate(templates, row.data);
          if (!active.remote && !deletingTemplates.has(row.id)) {
            active.posted = true;
            try {
              const res = await api('/api/templates', { body: { data: row.data, shared: false } });
              if (run.from !== link) return;
              // Un server vecchio può scartare un campo: quello appena creato vale lo stesso, o si rimanderebbe a ogni sync.
              active.remote = matchingTemplate(res.templates, row.data) || res.templates.find((t) => t.id === res.template?.id);
              if (!active.remote) return;
            } catch (e) {
              if (run.from !== link || !e.status || e.status === 401 || e.status === 429 || e.status >= 500) return;
              active.posted = false;
              tried.add(row.id);
              refused.add(row.id);
              try {
                writeTemplates(localTemplates().map((r) => r.id === row.id ? { ...r, error: e.message } : r));
                templateErrors.delete(row.id);
              }
              catch { templateErrors.set(row.id, e.message); }
            }
          }
          if (active.remote) {
            writeTemplates(localTemplates().filter((r) => r.id !== row.id));
            templateErrors.delete(row.id);
            refused.delete(row.id);
          }
        } catch { return; }
        finally { run.active = null; }
      }
      if (run.from !== link) return;
      // Dalla pagina Modelli il motivo è già nella riga.
      // Già detto per questo server: il motivo resta nella riga, senza un avviso a ogni avvio.
      const { url } = server(), nuovi = localTemplates().filter((r) => refused.has(r.id) && r.refused_by !== url);
      if (!retry) templateNotice = nuovi.length;
      refused.clear();
      if (nuovi.length) {
        try { writeTemplates(localTemplates().map((r) => nuovi.some((x) => x.id === r.id) ? { ...r, refused_by: url } : r)); }
        catch { /* memoria piena: al prossimo avvio l'avviso torna */ }
      }
      emit();
    })().finally(() => { if (templateRun === run) templateRun = null; });
    return run.done;
  }
  async function deleteLocalTemplate(id) {
    const row = localTemplates().find((r) => r.id === id);
    if (!row || deletingTemplates.has(id)) return;
    const from = link;
    deletingTemplates.add(id);
    const run = templateRun?.from === from ? templateRun : null;
    try {
      const active = run?.active?.id === id ? run.active : null;
      if (active) {
        await run.done;
        if (from === link) {
          // Quello che c'era già sul server non è di questo invio: resta.
          const remote = active.posted && (active.remote || matchingTemplate((await api('/api/templates')).templates, row.data));
          if (from !== link) throw unlinked();
          if (remote) await api('/api/templates/' + encodeURIComponent(remote.id), { method: 'DELETE' });
        }
      }
      writeTemplates(localTemplates().filter((r) => r.id !== id));
      templateErrors.delete(id);
    } finally { deletingTemplates.delete(id); }
    await run?.done;
    await sendTemplates(true);
  }

  // ── Copia e ripristino (backup.js) ──────────────────────────
  // Stati di questa persona sulle viste, e l'elenco di quelli da inviare.
  const PERSONAL = [['collapsed', 'dirtyCollapsed'], ['sectionCollapsed', 'dirtySectionCollapsed'], ['taskOrder', 'dirtyTaskOrder'], ['viewSort', 'dirtyViewSort']];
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
  const isRow = (kind, r) => kind === 'alarms' || !r.deleted || 'project_id' in r || 'color' in r || 'task_id' in r;
  // personal: { collapsed, sectionCollapsed, taskOrder, viewSort }, solo le voci da scrivere.
  async function putRows(rows, { prefs, prefsAt, personal, local, link: from = link, bases, personalReminders = false } = {}) {
    if (from !== link) throw unlinked();
    const connected = hasServer();
    const before = data, log = connected ? null : readLog();
    if (!connected) {
      const copyKinds = (from) => Object.fromEntries(KINDS.map((k) => [k, { ...from[k] }]));
      data = { ...before, ...copyKinds(before), dirty: copyKinds(before.dirty), base: copyKinds(before.base), tries: copyKinds(before.tries),
        ...Object.fromEntries(PERSONAL.flat().map((k) => [k, { ...before[k] }])) };
      localLog = [...log];
      byTask = null;
    }

    const putCopy = (kind, row) => touch(kind, row, connected, connected || kind === 'reminders');
    try {
      for (const kind of KINDS) for (const row of rows[kind] || []) {
        const prev = before[kind][row.id], added = !connected && !(prev && isRow(kind, prev)), fresh = !data.dirty[kind][row.id];
        // was non viene dal server: resta finché il progetto non torna mio (vedi sync).
        const was = data[kind][row.id]?.was && { was: 1 };
        const next = { ...row, ...was };
        if (kind === 'tasks' && personalReminders) {
          followTask(next, true, true);
          put(kind, next, connected, connected);
        } else putCopy(kind, next);
        if (connected && bases && (fresh || !bases[kind][row.id])) {
          data.base[kind][row.id] = bases[kind][row.id] ? { ...bases[kind][row.id], ...was } : null;
          delete data.tries[kind][row.id];
        }
        // Senza server non si sa se altrove è già cambiata: al collegamento
        // conta solo quello che si modifica da qui in poi.
        if (added) data.base[kind][row.id] = 1;
      }
      if (rows.reminders?.length) showReminders();
      if (prefs) {
        setPrefs((p) => Object.assign(p, cleanPrefs(prefs)), connected);
        // Lo stesso per le preferenze: valgono da quando è stata fatta la copia,
        // o dall'ultima modifica fatta qui se è più recente.
        if (!connected) data.prefs.updated_at = Math.max(before.prefsDirty ? before.prefs.updated_at : 0, Math.min(Number(prefsAt) || 1, Date.now()));
      }
      let touched = false;
      for (const [state, dirty] of PERSONAL) for (const [k, v] of Object.entries(personal?.[state] || {})) {
        data[state][k] = { ...v, updated_at: Math.max(Date.now(), (data[state][k]?.updated_at || 0) + 1) };
        data[dirty][k] = 1;
        touched = true;
      }
      if (connected) {
        if (touched) changed();
        return await syncAll();
      }

      const values = { ...local };
      if (touched || data.prefs !== before.prefs || KINDS.some((k) => rows[k]?.length)) values[KEY] = JSON.stringify(data);
      if (localLog[localLog.length - 1]?.id !== log[log.length - 1]?.id) values[LOG_KEY] = JSON.stringify(localLog);
      putBackupLocal(values);
      if (KEY in values) storageFull = false;
    } catch (error) {
      if (connected) throw error;
      data = before;
      localLog = log;
      byTask = null;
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
          if (row.deleted || (bases[kind]?.[id] && !late.has(to(kind, id)))) continue;
          if (row.project_id) row.project_id = to('projects', row.project_id);
          if (row.parent_id) row.parent_id = to(kind, row.parent_id);
          if (row.section_id) row.section_id = to('sections', row.section_id);
          if (Array.isArray(row.deps)) row.deps = row.deps.map((x) => to('tasks', x));
          if (row.task_id) row.task_id = to('tasks', row.task_id);
        }
      }
      byTask = null;
      if (moved) moveIds(moves);
    }
    for (const kind of KINDS) for (const { id } of rows[kind] || []) {
      if (!data[kind][id]) continue;
      if (!data.dirty[kind][id] || !bases[kind][id]) { settle(kind, id); data.base[kind][id] = bases[kind][id] ? { ...bases[kind][id] } : null; }
      data.dirty[kind][id] = data.dirty[kind][id] || 1;
      // Con il task tornano i suoi promemoria.
      if (kind === 'tasks') for (const r of myReminders(id)) if (!data.dirty.reminders[r.id]) { settle('reminders', r.id); data.base.reminders[r.id] = null; data.dirty.reminders[r.id] = 1; }
    }
    persist();
    return moved;
  }
  // Qualcosa in coda può partire: non le righe trattenute per un server vecchio,
  // né i filtri prima che il server dica di chi sono, né sezioni e promemoria se non li conosce.
  const queued = (held = heldForSync()) => KINDS.some((k) => (k !== 'filters' || filtersReady()) && !(k === 'sections' && data.noSections) && (k !== 'reminders' || remindersReady()) && Object.keys(data.dirty[k]).some((id) => !held.has(id)));
  // C'è ancora qualcosa da mandare o da rileggere.
  const pending = () => hasServer() && (!!data.prefsDirty || data.again != null || queued());
  // Modifiche fatte qui, o in un'altra scheda, che il server non ha: uscendo si perdono.
  function unsent() {
    absorb();
    return !!data.prefsDirty || KINDS.some((k) => Object.keys(data.dirty[k]).some((id) => data[k][id] && isRow(k, data[k][id])));
  }
  // Manda tutto quello che manca e riprende il resto; se non ci riesce, errore.
  // rejected: righe della copia rifiutate. moved: gli id cambiati nell'attesa,
  // { vecchio: nuovo }; chi ne aveva uno da parte lo traduce prima di usarlo.
  // Un altro sync può partire mentre si aspettano i modelli: i rifiuti contano anche lì.
  const refusals = new Set();
  async function syncAll() {
    if (!hasServer()) return { rejected: [], moved: {} };
    const from = link, rejected = [], moved = {};
    const off = onMove((ids) => {
      for (const id in moved) if (ids[moved[id]]) moved[id] = ids[moved[id]];
      Object.assign(moved, ids);
    });
    refusals.add(rejected);
    try {
      do {
        await sync();
        if (link !== from) throw unlinked();
        if (status.error) throw new Error(status.error);
      } while (pending());
    } finally { off(); refusals.delete(rejected); }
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
    // L'id ricavato dal task e dalla persona segue quello del task.
    for (const r of Object.values(data.reminders)) {
      const task = data.dirty.reminders[r.id] && moves.tasks?.[r.task_id], person = r.user_id ?? 0;
      if (task && r.id === M.reminderId(r.task_id, person)) (moves.reminders = moves.reminders || Object.create(null))[r.id] = M.reminderId(task, person);
    }
    const rung = { ...moves.tasks, ...moves.reminders };
    const recent = Object.entries(recentMoves()).map(([id, m]) => [id, { ...m, to: rung[m.to] || m.to }]);
    data.moved = Object.fromEntries([...recent, ...Object.entries(rung).map(([id, to]) => [id, { to, at: Date.now() }])]);
    const all = Object.assign({}, ...Object.values(moves));
    const to = (kind, id) => (moves[kind] && moves[kind][id]) || id;
    for (const kind in moves) for (const id in moves[kind]) {
      const next = moves[kind][id];
      // Lo stesso oggetto: chi tiene aperta la riga la segue da solo.
      data[kind][id].id = next;
      for (const rows of [data[kind], data.base[kind], data.dirty[kind]]) if (id in rows) { rows[next] = rows[id]; delete rows[id]; }
      delete data.tries[kind][id]; // con l'id nuovo non è mai partita
    }
    for (const rows of [data.viewWait, data.myViews]) for (const id in moves.projects) if (rows && id in rows) { rows[moves.projects[id]] = rows[id]; delete rows[id]; }
    // I riferimenti cambiano solo nelle righe in coda: in una già allineata
    // quell'id può essere la riga di un altro, ricevuta dal server.
    const deps = (list) => (Array.isArray(list) ? list.map((x) => to('tasks', x)) : list);
    for (const kind of KINDS) for (const id in data.dirty[kind]) for (const row of [data[kind][id], data.base[kind][id], ...(data.tries[kind][id] || [])]) {
      if (!row || typeof row !== 'object') continue;
      row.id = id;
      if (row.project_id) row.project_id = to('projects', row.project_id);
      if (row.parent_id) row.parent_id = to(kind, row.parent_id);
      if (row.section_id) row.section_id = to('sections', row.section_id);
      if (row.task_id) row.task_id = to('tasks', row.task_id);
      if (row.deps) row.deps = deps(row.deps);
    }
    byTask = null;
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
    // Stati compressi e ordine di questa persona: seguono la riga, e vanno rimandati.
    const VIEW_KINDS = { task: 'tasks', project: 'projects' };
    const keyOf = {
      collapsed: (k) => to('tasks', k), sectionCollapsed: (k) => to('sections', k),
      taskOrder: (k) => { const i = k.indexOf(':'); return k.slice(0, i + 1) + to('tasks', k.slice(i + 1)); },
      viewSort: (k) => { const i = k.indexOf(':'); return i < 0 ? k : k.slice(0, i + 1) + to(VIEW_KINDS[k.slice(0, i)], k.slice(i + 1)); },
    };
    for (const [state, dirty] of PERSONAL) for (const k of Object.keys(data[state])) {
      const next = keyOf[state](k);
      if (next === k) continue;
      data[state][next] = data[state][k];
      data[dirty][next] = 1;
      delete data[state][k];
      delete data[dirty][k];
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
        sections: inside('sections'), tasks: inside('tasks'), events: inside('events'), alarms: rows('alarms').map((a) => a.id),
      } });
      // Un 200 può venire da altro, come la pagina d'accesso di un Wi-Fi.
      if (!here?.ids || (view && !view.tasks)) throw notRaptor();
    } catch (e) {
      if (link !== from) return null;
      if (e.status === 404) { // server di prima: gli id restano questi
        if (!there) { forgetHome(); if (!data.since) disownReminders(); }
        seenBefore = 0;
        if (!inbox()?.role) dropInbox(); // role: è arrivato da un server
        return {};
      }
      status = { ...status, error: e.message, network: !!e.network, online: navigator.onLine };
      emit();
      return null;
    }
    if (link !== from) return null;

    const { ids, vacant = {}, seen = {} } = here, same = there && data.home.me === here.me;
    if (!same) {
      forgetHome();
      if (!data.since) disownReminders();
      // Lo stesso indirizzo può ora usare un altro account.
      if (there && !data.since) data.viewWait = localProjectViews();
    }
    seenBefore = same ? data.home.since || 0 : 0;
    // relink può ripetersi fra lotti: si riprende il dato solo prima della prima risposta.
    if (same && !data.since && data.home.noSections) data.noSections = 1;
    const box = inbox();
    if (box && (box.id in ids || !vacant.projects || vacant.projects.includes(box.id))) dropInbox();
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
    const dropSection = (id) => { if (moves.sections[id]) { delete moves.sections[id]; copies--; } drop('sections', id); };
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
      const box = k === 'projects' ? 'parent_id' : 'project_id', list = k === 'alarms' || !view ? null : new Map((view[k] || []).map((r) => [r.id, r]));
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
          if (k !== 'sections') copy(k, id);
        }
        // Una sezione non esiste senza il suo progetto: i suoi task si staccano.
        if (k === 'sections') { dropSection(id); continue; }
        row[box] = null;
        loose.add(id);
      }
    }
    // Righe mie rimaste in un progetto, o sotto un task, che si è tolto: si staccano.
    // Per quelle già arrivate decide il server, salvo che quel posto ora lo veda
    // con un altro proprietario.
    const leave = (k, row, f) => { if (gone.has(row[f]) && (!arrived(k, row.id) || row[f] in seen)) { row[f] = null; loose.add(row.id); } };
    for (const p of Object.values(data.projects)) leave('projects', p, 'parent_id');
    for (const x of Object.values(data.sections)) if (gone.has(x.project_id) && (!arrived('sections', x.id) || x.project_id in seen)) dropSection(x.id);
    for (const k of ['tasks', 'events']) for (const r of Object.values(data[k])) leave(k, r, 'project_id');
    for (const t of Object.values(data.tasks)) {
      leave('tasks', t, 'parent_id');
      // Un sottotask seguirebbe il padre.
      if (loose.has(t.id) && t.parent_id && (data.tasks[t.parent_id]?.project_id || null) !== (t.project_id || null)) t.parent_id = null;
      // La sezione resta solo a chi è ancora nel suo progetto.
      if (t.section_id && ((loose.has(t.id) && data.sections[t.section_id]?.project_id !== t.project_id) || (gone.has(t.section_id) && !arrived('tasks', t.id)))) t.section_id = null;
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
  const MAX_ROWS = { projects: 5000, sections: 5000, tasks: 10000, events: 10000, alarms: 500, filters: 5000, reminders: 20000 };
  function projectDepth(id) {
    let depth = 0;
    for (let p = project(id); p?.parent_id && depth < 5; p = project(p.parent_id)) depth++;
    return depth;
  }
  // Task ed eventi ricorrenti modificati qui restano in coda finché il server non
  // dice di conoscere le RRULE (rrule: 1): uno vecchio perderebbe la regola (C2).
  // Lo stesso i task con una durata, che è uscita con le RRULE; eliminarli non perde niente e parte subito.
  // Aspettano anche i sottotask di un ricorrente che il server non ha ancora.
  // news: durante un collegamento, le righe che questo server non ha (vedi relink).
  // La base che hanno viene dal server di prima, e qui non conta.
  let news = null;
  const filtersReady = () => filtersChecked && !!data.filtersSupported;
  const notThere = (id) => !data.base.tasks[id] || !!news?.tasks?.has(id);
  function heldRows() {
    const held = new Set();
    if (data.rrule === 1) return held;
    for (const kind in DUE_KEY) for (const id in data.dirty[kind]) if (M.isRepeat(data[kind][id]?.repeat) || M.isRepeat(data.base[kind][id]?.repeat) || (data[kind][id]?.duration && !data[kind][id].deleted)) held.add(id);
    const fresh = (t) => held.has(t.id) && notThere(t.id);
    for (const id in data.dirty.tasks) if (data.tasks[id] && ancestors(id).some(fresh)) held.add(id);
    return held;
  }
  function heldForSync() {
    const held = heldRows();
    // Un progetto eliminato aspetta le righe trattenute che ne stanno uscendo.
    for (const id of held) {
      const pid = (data.base.tasks[id] || data.base.events[id])?.project_id;
      if (data.projects[pid]?.deleted) held.add(pid);
    }
    // Un promemoria aspetta il suo task, se il server non ce l'ha ancora.
    for (const id in data.dirty.reminders) { const t = data.reminders[id]?.task_id; if (held.has(t) && notThere(t)) held.add(id); }
    return held;
  }
  async function sync() {
    if (!hasServer()) return;
    if (syncing) return syncing;
    const from = link;
    let freed = false;
    syncing = (async () => {
      const fresh = server().linking && !linked ? await relink(from) : {};
      if (!fresh) {
        if (link === from) syncing = null;
        return;
      }
      const asked = new Set(waitingTicks);
      // Un avviso di «non più visibile» (vedi isRow) non è un'eliminazione: non si manda.
      // Si tolgono tutti insieme, o un task tornato visibile sembrerebbe senza il suo progetto.
      for (const k of KINDS) for (const id in data.dirty[k]) {
        if (data[k][id] && !isRow(k, data[k][id])) settle(k, id);
      }
      absorb();
      dropLooseReminders();
      news = server().linking && !linked ? fresh : null;
      const sent = emptyKinds(), copied = emptyKinds();
      // Una riga ricevuta e saltata perché era in coda: a coda vuota si rilegge da lì.
      const again = data.again != null && !queued();
      const body = { since: again ? data.again : data.since || 0, ...Object.fromEntries(KINDS.map((k) => [k, []])) };
      // Il server può essere tornato a un Backup mentre si era scollegati.
      if (server().linking && !linked && seenBefore) body.seen = seenBefore;
      if (filtersChecked && data.me) body.filter_owner = data.me;
      const prefsSent = data.prefsDirty ? data.prefs.updated_at : null;
      if (prefsSent) body.prefs = data.prefs;
      let size = 0, more = false, restore = null;
      const held = heldForSync();
      const awaitingTask = (id) => held.has(id) && notThere(id);
      // Prima i progetti, in ordine di profondità (gli eventi sono elaborati dal
      // server prima dei progetti della stessa richiesta), poi le sezioni e i task.
      // I progetti eliminati per ultimi, in una richiesta a parte: il server tocca
      // i task che vi trova ancora, e quelli spostati altrove devono essere già arrivati.
      // I padri prima dei figli, un lotto non cita righe di quelli dopo: se padre e figlio si scambiano, il
      // server deve sapere che il figlio è libero prima di metterci sotto l'altro.
      // A parità di livello prima le righe della copia: le regole del ripristino
      // valgono per una richiesta intera, che finisce dove cambia il tipo di riga.
      queue: for (const [kind, gone] of [...['projects', 'sections', 'tasks', ...KINDS.filter((k) => !['projects', 'sections', 'tasks'].includes(k))].map((k) => [k, false]), ['projects', true]]) {
        if ((kind === 'filters' && !filtersReady()) || (kind === 'sections' && data.noSections) || (kind === 'reminders' && !remindersReady())) continue;
        const ids = Object.keys(data.dirty[kind]).filter((id) => !held.has(id) && (kind !== 'projects' || !!data.projects[id]?.deleted === gone));
        if (gone && (more || size)) { more = more || ids.length > 0; break; }
        if (kind !== 'projects' && body.projects.length) { more = more || ids.length > 0; continue; }
        const depth = new Map(ids.map((id) => [id, kind === 'projects' ? projectDepth(id) : kind === 'tasks' && data.tasks[id] ? M.level(data.tasks[id], task) : 0])), level = (id) => depth.get(id);
        ids.sort((a, b) => level(a) - level(b) || data.dirty[kind][b] - data.dirty[kind][a]);
        for (const id of ids) {
          const row = data[kind][id];
          if (!row) { settle(kind, id); continue; }
          // Il suo task parte con un lotto dopo: di qui lo rifiuterebbe.
          if (kind === 'reminders' && data.dirty.tasks[row.task_id] && !held.has(row.task_id) && !(row.task_id in sent.tasks)) { more = true; continue; }
          const copy = data.dirty[kind][id] === 2;
          if (restore !== null && copy !== restore) { more = true; break queue; }
          const isNew = fresh[kind]?.has(id);
          let base = isNew ? null : baseOf(kind, id);
          // Un server vecchio non ha salvato la vista: se si è aggiornato, per lui è una modifica.
          const waitingView = kind === 'projects' && base && !data.viewsKnown && data.viewWait?.[id];
          if (waitingView) { base = { ...base }; delete base.view; }
          // Senza una riga di partenza (_base null) è nuova: il server non la mette
          // sopra quella di un altro. Se la voce manca del tutto, non si dice nulla.
          // Nemmeno di una riga in coda solo perché ci si è scollegati (2): non è una
          // modifica, e se il server è tornato a un Backup la sua è la più vecchia.
          // Fa eccezione una vista da far arrivare per la prima volta.
          const out = isNew || waitingView || (id in data.base[kind] && data.base[kind][id] !== 2) ? { ...row, _base: base || null } : row;
          // Una riga di prima delle sezioni non ha section_id: detto null, il server unisce
          // la sezione invece di credere che la base avesse già la sua.
          if (kind === 'tasks' && out._base) {
            out.section_id = out.section_id ?? null;
            out._base = { ...out._base, section_id: out._base.section_id ?? null };
          }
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
      // Con un task modificato vanno anche i suoi promemoria già allineati, eliminati compresi, senza base: contano solo
      // se il server è tornato a un Backup e li ha più vecchi, come gli altri campi del task.
      if (!restore && remindersReady()) for (const t of body.tasks) if (t._base) body.reminders.push(...reminderRows(t.id).filter((r) => canEditReminder(r) && !data.dirty.reminders[r.id]));
      if (restore) body.restore = 1;
      // I progetti da eliminare partono dopo: per il limite dei livelli è come se non
      // ci fossero già più, o lo spostamento del ramo che li conteneva verrebbe annullato.
      if (body.projects.length) body.deleting = Object.keys(data.dirty.projects).filter((id) => data.projects[id]?.deleted && !(id in sent.projects));
      // Compressione e ordine personale solo con l'ultimo lotto: il server scarta
      // quelli di righe che non ha ancora ricevuto.
      const sentCollapsed = {};
      body.collapsed = more ? [] : Object.keys(data.dirtyCollapsed).filter((id) => data.collapsed[id] && !awaitingTask(id)).map((id) => {
        sentCollapsed[id] = data.collapsed[id].updated_at;
        return { task_id: id, ...data.collapsed[id] };
      });
      const sentSectionCollapsed = {};
      body.section_collapsed = more ? [] : Object.keys(data.dirtySectionCollapsed).filter((id) => data.sectionCollapsed[id]).map((id) => {
        sentSectionCollapsed[id] = data.sectionCollapsed[id].updated_at;
        return { section_id: id, ...data.sectionCollapsed[id] };
      });
      const sentOrder = {}, sentSort = {};
      body.task_order = more ? [] : Object.keys(data.dirtyTaskOrder).filter((k) => data.taskOrder[k] && !awaitingTask(k.slice(k.indexOf(':') + 1))).map((k) => {
        sentOrder[k] = data.taskOrder[k].updated_at;
        const i = k.indexOf(':');
        return { scope: k.slice(0, i), task_id: k.slice(i + 1), ...data.taskOrder[k] };
      });
      body.view_sort = more ? [] : Object.keys(data.dirtyViewSort).filter((k) => data.viewSort[k]).map((k) => {
        sentSort[k] = data.viewSort[k].updated_at;
        return { view_key: k, ...data.viewSort[k] };
      });
      // Questa app gestisce le posizioni (F1): senza, il server le ignora come da un'app vecchia.
      body.order = 1;
      // …e le ricorrenze come RRULE: senza, il server tiene le sue.
      body.rrule = 1;
      // Si segna prima di partire, e sul disco: l'app può chiudersi mentre aspetta.
      let noted = false;
      for (const k of KINDS) for (const id in sent[k]) if (id in data.base[k]) { rememberTry(k, id); noted = true; }
      if (!remindersReady()) for (const t of body.tasks) { noteCarried(t); noted = true; }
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
          status = { ...status, error: null, network: false, online: true };
          moveIds(moves);
          clearTimeout(syncTimer);
          syncTimer = setTimeout(sync, 0);
          return;
        }
        if (again) delete data.again;
        // Il server non conosce le sezioni: quelle di qui restano, con i loro task,
        // e partono quando si aggiorna.
        const noSections = !Array.isArray(res.sections), learned = !!data.noSections && !noSections;
        if (noSections) data.noSections = 1;
        else {
          delete data.noSections;
          if (data.home?.url === server().url && data.home.me === res.me) delete data.home.noSections;
        }
        const scope = res.me ? JSON.stringify([server().url, res.me]) : null;
        const firstAccount = !!scope && data.filterScope !== scope;
        if (scope) {
          activateFilterScope(scope, true);
          filtersChecked = true;
          if (firstAccount) sent.filters = {};
        }
        // I promemoria: chi si è si sa adesso. La prima volta che il server li manda si rilegge
        // da zero, e quelli di qui partono solo dopo (vedi remindersKnown).
        if (res.me) claimReminders(res.me);
        const noReminders = !Array.isArray(res.reminders), before = data.remindersKnown;
        data.remindersKnown = noReminders ? 0 : before === 2 || !body.since ? 2 : 1;
        if (data.remindersKnown === 2 && before !== 2) {
          // Nati qui, o di una copia e forse già arrivati con un invio di cui non si sa l'esito.
          const isNew = new Set(body.tasks.filter((t) => t._base === null || (t._sent && (t._base._copy || data.base.tasks[t.id] === 1))).map((t) => t.id));
          meetReminders(res.reminders, new Set((res.tasks || []).map((t) => t.id).filter((id) => !isNew.has(id))));
          if (Object.keys(data.dirty.reminders).length) more = true;
        }
        const heard = [];
        // denied: non ho (più) il permesso. Senza una base non si sa se qui era cambiata.
        const denied = (res.denied || []).filter(({ kind, id }) => sent[kind] && id in sent[kind] && id in data.base[kind]);
        for (const x of [...(res.rejected || []), ...denied]) {
          const { kind, id } = x;
          if (!sent[kind] || !(id in sent[kind]) || data[kind][id]?.updated_at !== sent[kind][id]) continue;
          if (denied.includes(x) && Object.keys(changes(data[kind][id], baseOf(kind, id))).length) {
            const why = x.limit ? 'limit' : 'denied';
            data.lost = { ...data.lost, [why]: (data.lost?.[why] || 0) + 1 };
          }
          const before = baseOf(kind, id);
          if (before) data[kind][id] = before;
          else delete data[kind][id];
          settle(kind, id);
        }
        // Senza progetto qui, nell'In arrivo là: è lo stesso posto.
        const theirBox = ((res.projects || []).find((p) => !p.deleted && M.isInbox(p)) || inbox())?.id;
        const theirs = new Map(); // learned: la sezione che ogni task ha sul server
        // Il server salva la vista dei progetti e fin qui non lo si sapeva: quelle scelte
        // intanto si rimandano, a partire da quella che ha lui (serverView).
        const viewsLearned = res.views === 1 && !data.viewsKnown, serverView = {};
        const samePlace = (a, b) => (a.project_id || theirBox || null) === (b.project_id || theirBox || null);
        for (const kind of KINDS) {
          if (kind === 'sections' && noSections) continue;
          if (kind === 'filters' && (!scope || !Array.isArray(res.filters))) continue;
          if (kind === 'reminders' && !remindersReady()) continue;
          // Inviato e non più modificato nel frattempo: non è più "sporco"
          for (const id in sent[kind]) if (data[kind][id]?.updated_at === sent[kind][id]) settle(kind, id);
          // Inviato e poi modificato ancora: il server ha già la prima versione, quindi
          // è da quella che si riparte. Con la base di prima riproporrebbe come sue
          // anche le modifiche già mandate.
          const refused = new Set([...(res.rejected || []), ...denied].filter((x) => x.kind === kind).map((x) => x.id));
          for (const { _base, _sent, ...row } of body[kind]) if (row.id in sent[kind] && data.dirty[kind][row.id] && !refused.has(row.id)) { data.base[kind][row.id] = row; delete data.tries[kind][row.id]; }
          for (const raw of res[kind] || []) {
            // «constructor» e simili: un server vecchio li accettava (vedi M.isId).
            if (raw.id in {}) continue;
            const row = upgradeRow(kind, raw);
            const local = data[kind][row.id];
            if (learned && kind === 'tasks' && !row.deleted) theirs.set(row.id, row.section_id || null);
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
              const reread = kind === 'projects' || row.deleted || !data.base[kind][row.id] || newer;
              if (reread && held.has(row.id)) data.skipped = 1;
              else if (reread) data.again = Math.min(data.again ?? Infinity, body.since);
              continue;
            }
            // L'unione lascia eliminata una riga della copia senza segnalare un conflitto.
            if (row.deleted && row.id in copied[kind] && !(res.conflicts || []).some((c) => c.kind === kind && c.id === row.id && c.field === 'deleted')) {
              data.lost = { ...data.lost, deleted: (data.lost?.deleted || 0) + 1 };
            }
            // was: era mio e ora è di un altro. Il ripristino non gli manda quello che
            // è rimasto solo qui. owner: la riga era già di un altro.
            if (kind === 'projects' && row.role !== 'owner' && (local?.was || (local?.role === 'owner' && !local.owner && !row.deleted))) row.was = 1;
            if (kind === 'tasks' && (noSections || learned) && !row.deleted && local && samePlace(local, row)
              && (row.section_id ? data.placed?.[row.id] && data.dirty.sections[row.section_id] : local.section_id)) row.section_id = local.section_id || null;
            // Un server vecchio non manda la vista: resta quella di qui.
            if (kind === 'projects' && !row.deleted && M.isProjectView(local?.view)) {
              if (!('view' in row)) row.view = local.view;
              else if (viewsLearned && row.role !== 'read' && data.viewWait?.[row.id] && !(row.id in sent.projects)) { serverView[row.id] = row.view; row.view = local.view; }
            }
            if (kind === 'tasks' && noReminders && isRow(kind, row)) heard.push([local && isRow(kind, local) ? local : null, row]);
            data[kind][row.id] = row;
          }
        }
        byTask = null;
        for (const [prev, row] of heard) hearLegacy(prev, row);
        if (noReminders) for (const row of [...body.tasks.filter((t) => !(res.tasks || []).some((x) => x.id === t.id)), ...heard.map(([, row]) => row)]) matchLegacy(row);
        showReminders();
        if (viewsLearned) {
          for (const id in data.viewWait) {
            const p = project(id), was = serverView[id] ?? null;
            if (!p || !canEdit(id) || id in sent.projects) continue;
            if (data.dirty.projects[id]) {
              // Parte con un altro lotto: anche lì la vista è una modifica.
              const b = data.base.projects[id], { view, ...rest } = baseOf('projects', id) || {};
              if (b) data.base.projects[id] = b === 1 ? { ...rest, _copy: 1 } : rest;
              continue;
            }
            if (p.view === was) continue;
            data.base.projects[id] = { ...p, view: was };
            data.dirty.projects[id] = 1;
          }
          delete data.viewWait;
        }
        if (learned) for (const t of Object.values(data.tasks)) {
          // Il server aggiornandosi ha messo il task nella sezione della sua colonna: si
          // rimanda solo se qui è stato messo a mano in un'altra, partendo da quella.
          const there = theirs.get(t.id) || null;
          if (t.deleted || there === (t.section_id || null)) continue;
          if (there ? !data.placed?.[t.id] || !data.dirty.sections[there] : !data.dirty.sections[t.section_id]) continue;
          // Anche per uno già in coda: di là la sezione era quella, qualunque base abbia qui.
          const queuedRow = data.dirty.tasks[t.id], base = baseOf('tasks', t.id);
          if (queuedRow && !base) continue;
          data.base.tasks[t.id] = { ...(queuedRow ? base : t), section_id: there };
          data.dirty.tasks[t.id] = queuedRow || 1;
        }
        if (!noSections) delete data.placed;
        // Inviato senza progetto e già uguale sul server, che allora non lo rimanda: è nel suo In arrivo.
        const box = inbox();
        if (box?.role && fillInbox(box, (k, r) => r.deleted || data.dirty[k][r.id])) more = true;
        // Un server vecchio non manda collapsed: lo stato resta locale e «sporco».
        if (Array.isArray(res.collapsed)) {
          for (const id in sentCollapsed) if (data.collapsed[id]?.updated_at === sentCollapsed[id]) delete data.dirtyCollapsed[id];
          for (const row of res.collapsed) {
            const local = data.collapsed[row.task_id];
            if (local && data.dirtyCollapsed[row.task_id] && local.updated_at > row.updated_at) continue;
            data.collapsed[row.task_id] = { collapsed: row.collapsed ? 1 : 0, updated_at: row.updated_at };
          }
        }
        if (Array.isArray(res.section_collapsed)) {
          for (const id in sentSectionCollapsed) if (data.sectionCollapsed[id]?.updated_at === sentSectionCollapsed[id]) delete data.dirtySectionCollapsed[id];
          for (const row of res.section_collapsed) {
            const local = data.sectionCollapsed[row.section_id];
            if (local && data.dirtySectionCollapsed[row.section_id] && local.updated_at > row.updated_at) continue;
            data.sectionCollapsed[row.section_id] = { collapsed: row.collapsed ? 1 : 0, updated_at: row.updated_at };
          }
        }
        // Un server vecchio non manda order, task_order né view_sort: niente Manuale, e l'ordine resta locale e «sporco».
        data.order = res.order === 1 ? 1 : 0;
        data.calendars = Array.isArray(res.calendars) ? res.calendars : [];
        data.rrule = res.rrule === 1 ? 1 : 0;
        // Ora si sa che il server le conosce: le righe trattenute partono subito.
        if (held.size && data.rrule) {
          more = true;
          if (data.skipped) data.again = 0;
          delete data.skipped;
        }
        if (Array.isArray(res.task_order)) {
          for (const k in sentOrder) if (data.taskOrder[k]?.updated_at === sentOrder[k]) delete data.dirtyTaskOrder[k];
          for (const row of res.task_order) {
            const k = row.scope + ':' + row.task_id, local = data.taskOrder[k];
            if (local && data.dirtyTaskOrder[k] && local.updated_at > row.updated_at) continue;
            data.taskOrder[k] = { position: row.position, day: row.day ?? null, updated_at: row.updated_at };
          }
        }
        if (Array.isArray(res.view_sort)) {
          for (const k in sentSort) if (data.viewSort[k]?.updated_at === sentSort[k]) delete data.dirtyViewSort[k];
          for (const row of res.view_sort) {
            const local = data.viewSort[row.view_key];
            if (local && data.dirtyViewSort[row.view_key] && local.updated_at > row.updated_at) continue;
            data.viewSort[row.view_key] = { mode: row.mode, updated_at: row.updated_at };
          }
        }
        for (const c of (res.conflicts || []).map(plainConflict)) {
          data.conflicts = data.conflicts.filter((x) => !(x.kind === c.kind && x.id === c.id && x.field === c.field));
          data.conflicts.push({ ...c, at: Date.now() });
        }
        data.conflicts = data.conflicts.slice(-100);
        const firstFilters = !!scope && Array.isArray(res.filters) && (!data.filtersSupported || firstAccount);
        data.filtersSupported = Number(!!scope && Array.isArray(res.filters));
        if (firstFilters && (data.since || Object.keys(data.dirty.filters).length)) more = true;
        if (data.remindersKnown === 1) more = true;
        data.since = (firstFilters && data.since) || data.remindersKnown === 1 ? 0 : res.rev || data.since;
        if (prefsSent && data.prefs.updated_at === prefsSent) data.prefsDirty = 0;
        if (res.prefs && !data.prefsDirty && (res.prefs.updated_at || 0) >= (data.prefs.updated_at || 0)) data.prefs = cleanPrefs(res.prefs);
        // Chi ora può scrivere vede e cambia quella comune.
        for (const id in data.myViews) if (data.projects[id] && canEdit(id)) delete data.myViews[id];
        if (res.views === 1) {
          if (viewsLearned) adoptViews();
          if (data.home?.url === server().url && data.home.me === res.me) delete data.home.noViews;
        } else data.viewsKnown = 0;
        data.lastSync = Date.now();
        dropOldTombstones();
        status = { ...status, lastSync: data.lastSync, error: null, network: false, online: true };
        persist();
        const { linking, ...cfg } = server();
        if (linking && !queued()) {
          linked = true;
          // Trattenute e mai arrivate qui: partiranno come nuove, non con la base di un altro server.
          for (const id of heldForSync()) for (const k of KINDS) if (news?.[k]?.has(id)) data.base[k][id] = null;
          news = null;
          // Sul disco c'è ancora la coda di prima: riaprendo l'app si ricontrolla.
          if (!storageFull) localStorage.setItem(SERVER_KEY, JSON.stringify(cfg));
        }
        takeNativeActions(asked);
        emit();
        scheduleNative();
        if (more || (data.again != null && !queued())) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 0); }
        // Arrivato in coda durante l'invio: chi ha chiamato sync() allora ha avuto questo giro.
        else if (queued()) { clearTimeout(syncTimer); syncTimer = setTimeout(sync, 700); }
        // I modelli possono metterci molto: intanto le modifiche ai task continuano a partire.
        if (link === from) syncing = null;
        freed = true;
        for (const list of refusals) list.push(...(res.rejected || []));
        await sendTemplates();
      } catch (e) {
        if (link !== from) return;
        status = { ...status, error: e.message, network: !!e.network, online: navigator.onLine };
        emit();
      } finally {
        if (link === from && !freed) syncing = null;
      }
    })();
    // Un errore prima dell'invio non deve lasciare la sincronizzazione «in corso» fino al riavvio.
    const run = syncing;
    run.catch(() => { if (syncing === run) syncing = null; });
    return run;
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
    // Ogni avviso ha l'id di un suo promemoria; reminders sono tutti quelli che suonano insieme.
    // stays: «Fatto» su un altro avviso del task non lo spegne: l'istante preciso di un ricorrente,
    // e tutti se il task è in sola lettura, perché «Fatto» lì non lo chiude.
    const list = alerts(now - DAY).map(({ task: t, at, type, reminders: rows }) => {
      const ids = rows.map((r) => r.id);
      // local vale per un'ora prevista (rows ha quella in notified_at), non per un posticipo.
      return { id: ids[0], task: t.id, reminders: ids, at, title: t.title || 'Task', ...dayTexts(t.due_date, (day) => describe(t, day)), alarm: type === 'alarm', stays: !canEdit(t.project_id) || M.staysAfterDone(t, rows),
        local: rows.some((r) => r.notified_at === M.stamp(at)) ? M.stamp(at) : '' };
    });
    // Eventi: le prossime volte (30 giorni), ognuna con il suo id.
    for (const e of events()) {
      for (const r of M.eventReminders(e, now - DAY, 31, 11)) {
        list.push({ id: `ev:${e.id}:${r.start}`, at: r.at, title: e.title || 'Evento', ...dayTexts(r.start, (day) => describeEvent(e, r.start, day)), alarm: e.remind === 'alarm', kind: 'event', local: M.stamp(r.at) });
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
    tellWidget(now);
  }

  // I dati dei widget. clean: qui non c'è niente da inviare, quindi ad app chiusa il telefono può
  // chiedere al server elenchi più nuovi. Con l'ultimo sync riconosce chi dei due è più indietro.
  function tellWidget(now = Date.now()) {
    if (!native?.setWidget) return;
    try {
      const clean = !!data.since && !server()?.linking && !KINDS.some((k) => Object.keys(data.dirty[k]).length);
      native.setWidget(JSON.stringify(M.widgetData({ tasks: tasks(), events: events(), projects: projects(), sections: allSections(),
        filters: filters(), reminders: Object.values(data.reminders), me: data.me, manual: (key) => sortMode(key) === 'manual', clean },
      window.RaptorFiltri.compile, new Date(now))), String(data.lastSync || 0));
    } catch (e) { console.warn('setWidget', e); }
  }

  // Azioni fatte dalla notifica o dalla sveglia dell'app mentre l'interfaccia
  // era chiusa (Fatto, Posticipa).
  // waitingTicks: le spunte dei widget che aspettano un sync. asked: quelle che aspettavano già
  // quando è partito il sync appena finito.
  const waitingTicks = new Set();
  function takeNativeActions(asked) {
    if (!native?.takeActions) return;
    let actions = [];
    try { actions = JSON.parse(native.takeActions() || '[]'); } catch {}
    const widgetKeys = [];
    for (const a of actions) {
      const moves = recentMoves(), to = (x) => (moves[x] ? moves[x].to : x);
      if (a.widget) {
        const t = data.tasks[to(a.task)], matches = M.widgetMatches(t, a);
        // Il server ha già una versione più nuova di questa: la spunta l'ha confermata lui, o il
        // widget mostrava una volta non ancora arrivata qui. Si decide dopo un sync che parte da adesso:
        // uno già in viaggio può portare ancora la volta di prima.
        const behind = a.confirmed ? matches : !matches && (!t || t.updated_at < a.updated);
        if (behind && hasServer() && !asked?.has(a.key)) { waitingTicks.add(a.key); continue; }
        waitingTicks.delete(a.key);
        widgetKeys.push(a.key);
        if (matches && !a.confirmed) toggleDone(t.id, a.at, a.day);
        continue;
      }
      // L'avviso ha l'id di un promemoria; quello del task se il promemoria non c'è più,
      // se è per luogo o se viene dalla 0.6.1.
      const from = data.reminders[to(a.id)] ? a.id : a.task || a.id, moved = moves[from], now = data.tasks[from];
      let id = to(from);
      // L'id di prima è ormai il task di un altro, con le sue notifiche: decide
      // l'ora a cui è suonata (rang). Se non basta a distinguerli, non si tocca nulla.
      if (moved && now && !now.deleted) {
        const mine = a.rang < moved.at, other = a.rang === now.remind_at;
        if (mine === other) continue;
        if (other) id = from;
      }
      const r = data.reminders[id], t = data.tasks[r ? r.task_id : id];
      if (!t || t.deleted) continue;
      if (a.type === 'done' && t.status !== 'done') toggleDone(t.id);
      if (a.type !== 'snooze' || !a.at) continue;
      // Un id cambiato può essere passato a un altro promemoria del task: decide l'ora a cui è suonato.
      const rang = alerts(0, Infinity, [t]).find((x) => x.at === a.rang)?.reminders.map((x) => x.id);
      snoozeUntil(t.id, a.at, a.reminders?.length && !(rang && a.reminders.some((x) => moves[x])) ? a.reminders.map(to) : rang);
    }
    if (widgetKeys.length && native.ackWidgetActions) {
      persist();
      if (!storageFull) native.ackWidgetActions(JSON.stringify(widgetKeys));
      changed();
    }
  }

  const MESI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  // Il giorno di un avviso visto da «today»; senza, la data.
  function dayName(day, today) {
    const d = M.parseYmd(day);
    return day === today ? 'Oggi' : M.addDays(day, -1) === today ? 'Domani' : `${d.getDate()} ${MESI[d.getMonth()]}`;
  }
  // L'app riceve i testi anche giorni prima, e può mostrare l'avviso tardi o posticipato:
  // sceglie lei in dated quello del giorno in cui lo mostra, e negli altri giorni usa body.
  const dayTexts = (day, text) => ({ body: text(null), dated: day ? Object.fromEntries([M.addDays(day, -1), day].map((d) => [d, text(d)])) : {} });
  function describe(t, today = M.today()) {
    const parts = [];
    if (t.due_date) parts.push(dayName(t.due_date, today) + (t.due_time ? ' alle ' + t.due_time : ''));
    const p = project(t.project_id);
    if (p) parts.push(p.name);
    return parts.join(' · ') || 'Promemoria';
  }

  function describeEvent(e, start = e.start_date, today = M.today()) {
    const rel = dayName(start, today);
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
    if (!hasServer()) { ensureLocalInbox(); migrateLocalSections(); if (!data.viewsKnown) adoptViews(); purgeTrash(); dropOldTombstones(); persist(); }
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
    isApp, native, api, fetchRaw, server, setServer, hasServer, localAddress, sync, start, status: () => status,
    conflicts: () => (data.conflicts || []).filter((c) => data[c.kind]?.[c.id] && !vanished(c.kind, data[c.kind][c.id])),
    // Conflitto: tieni il valore rimasto (keep) o metti l'altro.
    resolveConflict(c, useOther) {
      data.conflicts = data.conflicts.filter((x) => x !== c && !(x.kind === c.kind && x.id === c.id && x.field === c.field));
      if (useOther) {
        const v = c.kept === 'mine' ? c.theirs : c.mine;
        const row = data[c.kind][c.id];
        // L'elenco può essere rimasto aperto da prima.
        if (vanished(c.kind, row)) deny(row, true);
        else if (row) {
          if (c.field === 'repeat' && DUE_KEY[c.kind]) {
            const values = v && typeof v === 'object' ? v : { repeat: v };
            const fields = Object.fromEntries(M.REPEAT_FIELDS.map((k) => [k, values[k] ?? null]));
            if (c.kind === 'events') delete fields.repeat_from;
            touch(c.kind, settleRule(c.kind, null, { ...row, ...fields }));
          } else if (c.field === 'duration' && c.kind === 'tasks') {
            touch(c.kind, { ...row, ...M.settleDuration(v || {}) });
          } else if (c.kind === 'reminders') {
            put(c.kind, { ...row, ...(v && typeof v === 'object' ? v : { [c.field]: v }) });
            carryReminders(row.task_id);
          } else {
            const next = { ...row, [c.field]: v };
            // I campi calcolati seguono la scelta, come quando si salva a mano (enterTask).
            if (c.kind === 'tasks' && ['due_date', 'due_time', 'remind', 'remind_offset'].includes(c.field)) Object.assign(next, { remind_at: M.computeRemindAt(next), reminded_at: null });
            if (c.kind === 'tasks' && c.field === 'status') next.completed_at = v === 'done' ? row.completed_at || Date.now() : null;
            touch(c.kind, DUE_KEY[c.kind] ? settleRule(c.kind, row, next) : next);
          }
        }
      }
      persist(); emit();
    },
    localTemplates, saveLocalTemplate, restoreLocalTemplates, deleteLocalTemplate, sendTemplates,
    takeTemplateNotice() { const n = templateNotice; templateNotice = 0; return n; },
    calendars, calendar, setCalendar, eventLock, rsvp, events, event, saveEvent, deleteEvent, describeEvent, alarms, alarm, saveAlarm, deleteAlarm,
    // Ricorrenti che aspettano un server aggiornato (0 se il server le conosce o non si sa ancora).
    heldByServer: () => (hasServer() && data.rrule === 0 ? heldRows().size : 0),
    canEdit, onDenied: (fn) => { onDenied = fn; }, me: () => data.me || null,
    filters, filter, saveFilter, inbox, tasks, projects, task, project, parent, children, descendants, ancestors, isCollapsed, setCollapsed, sectionCollapsed, setSectionCollapsed, saveTask, moveTaskOccurrence, toggleDone, onShift: (fn) => { onShift = fn; }, reminders, myReminders, canEditReminder, saveReminder, deleteReminder, cutReminders: () => cut, alerts, snooze, deleteTask, saveProject, projectView, setProjectView, deleteProject, describe, duplicateTask,
    manualSupported, sortMode, setSort, sorted, reorder, placeNew, importTodoist,
    sections, section, allSections, archivedSections, sectionTasks, saveSection, moveSection, deleteSection, archiveSection, unarchiveSection, moveSectionToProject, enterTask,
    allTasks, allProjects, archivedRoots, trashedRoots, family, doomed, owns, manages, archiveProject, trashProject, destroyProject, duplicateProject, TRASH_DAYS,
    prefs, setPrefs, snapshot: () => data, putRows, resend, putBackupLocal, syncAll, pending, unsent, takeLost, link: () => link,
    takeNativeActions, scheduleNative, activity, READ_TIMEOUT,
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }, onMove,
    resetLocal() { native?.clearWidget?.(); localStorage.removeItem(KEY); data = load(); byTask = null; ensureLocalInbox(); emit(); },
    // Chi è entrato in questo browser. Se in memoria c'erano i dati di un altro, si rileggono.
    setOwner(id) {
      if (owner === id) return;
      owner = id;
      data = load();
      byTask = null;
      borrow();
      emit();
    },
  };
})();
