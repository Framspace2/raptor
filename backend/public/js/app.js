// Interfaccia di Raptor: tre domande, tre schede in basso.
//   Oggi      cosa faccio adesso (il prossimo task, i ritardi, quanto manca)
//   Prossimi  cosa arriva (settimana o mese, poi l'agenda)
//   Progetti  dove sta ogni cosa; il Kanban è dentro ogni progetto
// Per aggiungere c'è una sola barra: si scrive una frase e l'app capisce.
(function () {
  const S = window.RaptorStore;
  const M = window.RaptorModel;
  const PL = window.RaptorPlan;
  const RC = window.RaptorCalendario;
  const G = window.RaptorGesto;
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Form che chiamano il server: un secondo invio (doppio clic, Invio ripetuto)
  // viene ignorato finché il primo non è tornato.
  const once = (fn) => async (e) => {
    e.preventDefault();
    const f = e.currentTarget;
    if (f.dataset.busy) return;
    f.dataset.busy = '1';
    try { await fn(e); } finally { delete f.dataset.busy; }
  };

  const MESI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const MESI_B = M.MESI_B;
  const GIORNI = ['domenica', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato'];
  const GIORNI_B = M.GIORNI_B;
  const STATUS = { todo: 'Da fare', doing: 'In corso', done: 'Fatto' };
  const NO_PROJECT = '#8a93a0';
  const NO_SEC = 'none'; // «Senza sezione» nel Kanban: non è una sezione vera

  const IC = {
    alert: '<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17.5v.01"/>',
    bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>',
    alarm: '<circle cx="12" cy="13" r="7"/><path d="M12 10v3l2 2M5 4 2.5 6.5M19 4l2.5 2.5"/>',
    repeat: '<path d="M17 2l3 3-3 3"/><path d="M4 11V9a4 4 0 0 1 4-4h12M7 22l-3-3 3-3"/><path d="M20 13v2a4 4 0 0 1-4 4H4"/>',
    left: '<path d="m15 6-6 6 6 6"/>', right: '<path d="m9 6 6 6-6 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    close: '<path d="M6 6l12 12M18 6 6 18"/>', notes: '<path d="M5 4h14v16H5z"/><path d="M9 9h6M9 13h6"/>',
    sub: '<path d="M6 4v7a4 4 0 0 0 4 4h9"/><path d="m15 11 4 4-4 4"/>',
    person: '<circle cx="12" cy="8" r="3.5"/><path d="M5.5 20a6.5 6.5 0 0 1 13 0"/>',
    people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.5a3.5 3.5 0 0 1 0 7M18 14a6 6 0 0 1 3.5 6"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1"/>',
    pin: '<path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    timer: '<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2.5 2.5M9.5 2.5h5"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    subs: '<path d="M10 6h10M10 12h10M10 18h10"/><path d="m3.5 6 1.2 1.2L7 5M3.5 12l1.2 1.2L7 11M3.5 18l1.2 1.2L7 17"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    bolt: '<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H13z"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    later: '<rect x="3" y="5" width="13" height="14" rx="2"/><path d="M3 9h13M7 3v4M12 3v4"/><path d="M15 15h7m-3-3 3 3-3 3"/>',
    cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    folder: '<path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2.5h8.5A1.5 1.5 0 0 1 21 9v9.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5z"/>',
    flag: '<path d="M5 21V4M5 4h11l-2 4 2 4H5"/>',
    inbox: '<path d="M3 13h5l1.5 3h5l1.5-3h5"/><path d="M5.5 5h13L21 13v5.5a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 18.5V13z"/>',
    tag: '<path d="M3 12V4.5A1.5 1.5 0 0 1 4.5 3H12l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    cog: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    gantt: '<path d="M4 4v16h16"/><path d="M7 7h6M10 11h7M8 15h5"/>',
    // Naviga nella pagina della barra: tre righe.
    browse: '<path d="M4 6h16M4 12h16M4 18h16"/>',
    // Maniglia per riordinare: sei puntini.
    grip: '<circle cx="9" cy="6" r="1.3"/><circle cx="15" cy="6" r="1.3"/><circle cx="9" cy="12" r="1.3"/><circle cx="15" cy="12" r="1.3"/><circle cx="9" cy="18" r="1.3"/><circle cx="15" cy="18" r="1.3"/>',
    down: '<path d="m6 9 6 6 6-6"/>',
    star: '<path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    starF: '<path fill="currentColor" d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/>',
    archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v10a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V9M10 13h4"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    tpl: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M9 9v11"/>',
    hand: '<path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V10m0-1.5a1.5 1.5 0 0 1 3 0V11m0-1a1.5 1.5 0 0 1 3 0v4.5a6.5 6.5 0 0 1-6.5 6.5h-.6a6 6 0 0 1-4.6-2.2L4 15.6a1.5 1.5 0 0 1 2.2-2L9 16"/>',
  };
  const ic = (n, cls = '') => `<svg class="i ${cls}" viewBox="0 0 24 24" aria-hidden="true">${IC[n]}</svg>`;
  const checkSvg = '<span><svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg></span>';

  // Raptor, la mascotte: una GIF per tema, il CSS mostra quella giusta.
  // Vibrazione breve per i gesti: nell'app passa dal telefono.
  const buzz = (ms = 10) => {
    if (localStorage.getItem('raptor.haptics') === 'off') return;
    try { if (S.native?.vibrate) S.native.vibrate(ms); else navigator.vibrate?.(ms); } catch {}
  };
  // Dimensione del testo = zoom della pagina: i gesti convertono i pixel del dito.
  const zoom = () => parseFloat(document.documentElement.style.zoom) || 1;
  const rap = (pose, cls = '') => `<img class="px rd ${cls}" src="img/raptor/raptor-${pose}-scuro.gif" alt="" aria-hidden="true"><img class="px rl ${cls}" src="img/raptor/raptor-${pose}-chiaro.gif" alt="" aria-hidden="true">`;

  // Stato vuoto: Raptor e una riga su cosa fare.
  const emptyHtml = (pose, title, text) => `<div class="empty">${rap(pose, 'emptyRap')}<b>${title}</b>${text}</div>`;

  // ── Stato dell'interfaccia ──────────────────────────────────
  const TABS = ['oggi', 'prossimi', 'sveglie', 'progetti', 'progetto', 'naviga'];
  const GIORNI_AGENDA = 28;
  const LIMITE_AGENDA = 728;
  const ui = {
    showNoDate: localStorage.getItem('raptor.noDate') === '1',
    tab: TABS.includes(localStorage.getItem('raptor.tab')) ? localStorage.getItem('raptor.tab') : 'oggi',
    project: localStorage.getItem('raptor.openProject') || null,   // id; 'none' (salvato da versioni vecchie) vale In arrivo
    get projView() { return S.projectView(this.project); },   // è del progetto (projects.view, #106)
    swim: localStorage.getItem('raptor.swim') === 'on',
    gZoom: localStorage.getItem('raptor.gZoom') === 'week' ? 'week' : 'day',
    gDone: false,
    qDone: false,
    gx: null, gy: 0, gKey: null,   // scorrimento del Gantt
    cal: localStorage.getItem('raptor.cal') === 'month' ? 'month' : 'week',
    sel: null,          // giorno scelto in Prossimi (null = tutti)
    giorniAgenda: GIORNI_AGENDA,
    month: null,        // {y, m} del calendario
    q: '',
    showDone: false,
    mood: 'idle',       // Raptor nella barra laterale del PC: idle | roar
    filter: null,       // il filtro aperto da «Filtri ed etichette» (Naviga dell'app)
    user: null,
  };
  { const d = new Date(); ui.month = { y: d.getFullYear(), m: d.getMonth() }; }
  // Stato effimero del calendario espandibile in Prossimi (solo app < 1280px, #103).
  // apertura: la settimana e il giorno scelto quando si è aperto il mese, per tornarci.
  const calApp = { exp: false, apertura: null, centro: null, vista: null, idxAlto: 0, scrollY: null, drag: false, ingoia: false, syncing: false, timer: null, win: null, rowH: 48 };
  function resetCalApp(giorno) {
    if (!RC) return;
    clearTimeout(calApp.timer);
    calApp.timer = null;
    calApp.exp = false;
    calApp.centro = calApp.vista = RC.lunediDi(giorno || M.today());
    calApp.idxAlto = 0;
    calApp.scrollY = null;
    calApp.win = null;
  }
  // Altezza di una riga in px CSS: getBoundingClientRect conterrebbe anche lo zoom di «Dimensione del testo».
  const calRigaH = (el) => (el && parseFloat(getComputedStyle(el).height)) || calApp.rowH;
  function calIndiceAlto(win) {
    if (!RC || !win) return 0;
    const maxIdx = Math.max(0, win.settimane.length - RC.RIGHE_GRIGLIA);
    if (calApp.scrollY !== null) return Math.max(0, Math.min(maxIdx, Math.round(calApp.scrollY / calApp.rowH)));
    // Dalla settimana di partenza, non da vista: a mese aperto vista è la prima riga, che cambia scorrendo.
    return RC.indiceApertura(win.settimane, calApp.apertura?.lunedi || calApp.vista, RC.RIGHE_GRIGLIA);
  }
  resetCalApp(M.today());
  const save = (k, v) => localStorage.setItem(k, v);

  // ── Utilità sulle date ──────────────────────────────────────
  const pad = (n) => String(n).padStart(2, '0');
  const relDate = (s) => M.relDate(s);
  const longDate = (s) => { const d = M.parseYmd(s); return `${GIORNI[d.getDay()]} ${d.getDate()} ${MESI[d.getMonth()]}`; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  function until(hm) {
    const [h, m] = hm.split(':').map(Number);
    const d = new Date(); const mins = h * 60 + m - (d.getHours() * 60 + d.getMinutes());
    if (mins <= 0) return 'adesso';
    return 'tra ' + (mins >= 60 ? Math.floor(mins / 60) + ' h' + (mins % 60 ? ' ' : '') : '') + (mins % 60 ? (mins % 60) + ' min' : '');
  }
  // Tempo lavorato: «25 min», «1 h 15 min»
  function spent(sec) {
    const m = Math.round((sec || 0) / 60);
    if (m < 60) return m + ' min';
    return Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '');
  }
  const dayLabel = (s) => (s === M.addDays(M.today(), 1) ? 'Domani · ' : '') + cap(longDate(s));

  // ── Filtri e ordinamento ────────────────────────────────────
  // Sottotask: nelle viste per data compaiono solo se hanno una data loro;
  // nei progetti stanno dentro il task padre.
  const isSub = (t) => !!S.parent(t);
  const listed = (t) => !t.parent_id || !!t.due_date || !isSub(t);
  const open = () => S.tasks().filter((t) => t.status !== 'done' && listed(t));
  let kidIndex = null;
  function kidsOf(id) {
    if (!kidIndex) {
      kidIndex = new Map();
      for (const t of S.tasks()) if (t.parent_id) { const a = kidIndex.get(t.parent_id) || []; a.push(t); kidIndex.set(t.parent_id, a); }
    }
    return kidIndex.get(id) || [];
  }
  // Data, ora, priorità, poi la posizione: l'ordine automatico di model.js.
  const byDue = M.byAuto;
  const color = (t) => S.project(t.project_id)?.color || NO_PROJECT;
  // Testo bianco o scuro sopra un colore pieno: vince quello che contrasta di più.
  const inkOn = (hex) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return 'onDark';
    const ch = (i) => { const v = parseInt(m[1].slice(i, i + 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    const L = 0.2126 * ch(0) + 0.7152 * ch(2) + 0.0722 * ch(4);
    return 1.05 / (L + 0.05) >= (L + 0.05) / 0.0603 ? 'onDark' : 'onLight';
  };
  const isLate = (t) => M.isLate(t);
  // Scadenza (entro quando): «late» se passata, «soon» se mancano 3 giorni o meno.
  function dlState(t) {
    if (!t.deadline || t.status === 'done') return '';
    const t0 = M.today();
    return t.deadline < t0 ? 'late' : t.deadline <= M.addDays(t0, 3) ? 'soon' : 'ok';
  }
  // 'none' resta solo col server vecchio, che non manda l'In arrivo: i task senza progetto.
  // Dentro un progetto si vedono anche i task dei sottoprogetti, salvo che
  // la persona l'abbia tolto (preferenza «nosubs»).
  const inProject = (t, id) => (id === 'none' ? !S.project(t.project_id) : withSubs(id) ? famOf(id).has(t.project_id) : t.project_id === id);
  // La chiave di In arrivo per inProject e per aprirlo.
  const inboxKey = () => S.inbox()?.id || 'none';
  // Chiave della vista per l'Ordinamento (F1): una per progetto (Elenco e Kanban, anche In arrivo).
  const projKey = (id) => 'project:' + id;

  function today() {
    const t0 = M.today();
    const o = open();
    const late = o.filter(isLate).sort(byDue);
    // Gli In ritardo restano per data (non si riordinano a mano); gli altri seguono l'Ordinamento di Oggi (F1).
    const todayAll = S.sorted('today', o.filter((t) => t.due_date === t0 && !isLate(t)));
    // In Manuale niente «Adesso»: l'ordine a mano vince sull'ora.
    const next = S.sortMode('today') === 'manual' ? null : todayAll.find((t) => t.due_time) || null;
    const rest = todayAll.filter((t) => t !== next);
    const done = S.tasks().filter((t) => t.status === 'done' && listed(t) && t.completed_at && M.ymd(new Date(t.completed_at)) === t0)
      .sort((a, b) => b.completed_at - a.completed_at);
    return { late, todayAll, next, rest, done, total: late.length + todayAll.length + done.length };
  }

  // ── Più utenti ──────────────────────────────────────────────
  // Persone di un progetto condiviso (per assegnare i task) e permesso.
  const people = (pid) => S.project(pid)?.people || [];
  const shared = () => S.projects().some((p) => p.people?.length > 1);
  const peopleNames = (pid) => Object.fromEntries(people(pid).map((x) => [x.id, x.name.split(/\s+/)[0]]));
  // Per un progetto nuovo: il primo colore che nessun altro usa.
  function freeColor() {
    const used = S.allProjects().map((p) => p.color);
    return SWATCHES.find((c) => !used.includes(c)) || SWATCHES[0];
  }
  // Il simbolo # crea un solo progetto.
  function createProjectFromText(r) {
    const name = cap(r.project_name);
    return S.saveProject({ name, color: freeColor() }).id;
  }
  // Progetti in ordine ad albero, con la profondità e il percorso «Madre › Figlio».
  function projTree() {
    const all = S.projects().filter((p) => !M.isInbox(p));
    const ids = new Set(all.map((p) => p.id));
    const kids = (id) => all.filter((p) => (p.parent_id && ids.has(p.parent_id) ? p.parent_id : null) === id);
    const out = [];
    const walk = (id, depth, path) => { for (const p of kids(id)) { if (out.some((x) => x.p.id === p.id) || depth > 5) continue; const pa = [...path, p.name]; out.push({ p, depth, path: pa.join(' › ') }); walk(p.id, depth + 1, pa); } };
    walk(null, 0, []);
    return out;
  }
  const projPath = (id) => projTree().find((x) => x.p.id === id)?.path || S.project(id)?.name || '';
  // Preferenze dei progetti di questa persona (sincronizzate col server).
  const isFav = (id) => S.prefs().fav.includes(id);
  const isClosed = (id) => S.prefs().closed.includes(id);
  const withSubs = (id) => !S.prefs().nosubs.includes(id);
  const hasKids = (id) => S.projects().some((x) => x.parent_id === id);
  function togglePref(key, id, on) {
    S.setPrefs((p) => {
      const has = p[key].includes(id);
      const want = on === undefined ? !has : on;
      if (want && !has) p[key].push(id);
      if (!want && has) p[key] = p[key].filter((x) => x !== id);
    });
  }
  // Famiglia di un progetto, una volta per ridisegno.
  let famCache = new Map();
  const famOf = (id) => { let f = famCache.get(id); if (!f) { f = projFamily(id); famCache.set(id, f); } return f; };
  const depthOf = (id) => { let d = 0, p = S.project(id); while (p && p.parent_id && d < 8) { p = S.project(p.parent_id); d++; } return d; };
  const heightOf = (id, n = 0) => (n > 6 ? 0 : Math.max(0, ...S.allProjects().filter((x) => x.parent_id === id).map((x) => 1 + heightOf(x.id, n + 1))));
  const underClosed = (p) => { let m = p.parent_id && S.project(p.parent_id), n = 0; while (m && n++ < 8) { if (isClosed(m.id)) return true; m = m.parent_id && S.project(m.parent_id); } return false; };
  const canWriteP = (p) => !!p && p.role !== 'read';
  // Il progetto e tutti i suoi sottoprogetti.
  function projFamily(id) {
    const out = new Set([id]);
    let grew = true;
    while (grew) { grew = false; for (const p of S.projects()) if (p.parent_id && out.has(p.parent_id) && !out.has(p.id)) { out.add(p.id); grew = true; } }
    return out;
  }
  // Tutte le persone dei progetti condivisi, per «@nome» nella barra.
  const allPeople = () => { const m = new Map(); for (const p of S.projects()) for (const x of p.people || []) m.set(x.id, x); return [...m.values()]; };
  const readOnly = (pid) => S.project(pid)?.role === 'read';
  // Etichette: quelle dei task che vedo (anche degli altri, nei progetti
  // condivisi), le più usate prima. Il colore viene dal nome.
  function allLabels() {
    const n = new Map();
    for (const t of S.tasks()) for (const l of t.labels || []) { const k = l.toLowerCase(); const c = n.get(k) || { l, n: 0 }; c.n++; n.set(k, c); }
    return [...n.values()].sort((a, b) => b.n - a.n || a.l.localeCompare(b.l)).map((x) => x.l);
  }
  const LABEL_HUES = [12, 32, 48, 95, 150, 175, 200, 225, 260, 290, 320, 345];
  const labelColor = (l) => { let h = 0; for (const ch of l.toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0; return `hsl(${LABEL_HUES[h % LABEL_HUES.length]} 60% 45%)`; };
  const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  const ROLE_LABEL = { read: 'Sola lettura', write: 'Lettura e scrittura', admin: 'Admin', owner: 'Proprietario' };
  const roleSelect = (cur, attrs) => `<select class="inp sm" ${attrs}>${['read', 'write', 'admin'].map((r) => `<option value="${r}" ${r === cur ? 'selected' : ''}>${ROLE_LABEL[r]}</option>`).join('')}</select>`;
  function whoHtml(t) {
    const ids = t.assignees || [];
    if (!ids.length) return '';
    const ps = people(t.project_id);
    const names = ids.map((id) => ps.find((x) => x.id === id)?.name).filter(Boolean);
    if (!names.length) return '';
    return `<span class="who" title="Assegnato a ${esc(names.join(', '))}">${names.slice(0, 3).map((n) => `<i class="av">${esc(initials(n))}</i>`).join('')}${names.length > 3 ? '+' + (names.length - 3) : ''}<span class="sr">Assegnato a ${esc(names.join(', '))}</span></span>`;
  }

  // ── Pezzi di markup ─────────────────────────────────────────
  // riga: la riga del task nell'app sotto i 1280px (variante B di T7, #45):
  // riga 2 con data, ricorrenza, sveglia, notifica, scadenza, sottotask, luogo
  // (solo l'icona) e blocco a sinistra e il progetto o il padre a destra;
  // riga 3 con etichette e assegnati. Niente priorità (la dice la spunta),
  // note, tempo lavorato e nome del luogo.
  function metaHtml(t, { date = true, project = true, time = true, riga = false } = {}) {
    const done = t.status === 'done';
    const p = S.project(t.project_id);
    const bl = blockedBy(t);
    const blk = bl.length ? `<span class="blk" title="Aspetta: ${esc(bl.map((b) => b.title).join(', '))}">${ic('lock')}<span class="bt">Dopo ${esc(bl[0].title || 'Senza titolo')}</span>${bl.length > 1 ? ' +' + (bl.length - 1) : ''}</span>` : '';
    const dl = dlState(t);
    const par = project ? S.parent(t) : null;
    let dove = par ? `<span class="par">${ic('sub')}${esc(par.title || 'Senza titolo')}</span>`
      : project && p ? `<span><i class="pdot" style="background:${esc(p.color)}"></i>${esc(p.name)}</span>` : '';
    const kids = kidsOf(t.id);
    const fatti = kids.filter((k) => k.status === 'done').length;
    const sub = kids.length ? `<span class="kids ${fatti === kids.length ? 'all' : ''}">${ic('subs')}${fatti}/${kids.length}<span class="sr"> sottotask fatti</span></span>` : '';
    const rip = M.isRepeat(t.repeat) ? `<span title="${esc(M.repeatLabel(t.repeat))}">${ic('repeat')}<span class="sr">${esc(M.repeatLabel(t.repeat))}</span></span>` : '';
    const mine = done ? [] : S.myReminders(t.id);
    const al = mine.some((r) => r.type === 'alarm') ? `<span class="al">${ic('alarm')}<span class="sr">Sveglia</span></span>` : '';
    const nt = mine.some((r) => r.type === 'notify') ? `<span class="nt">${ic('bell')}<span class="sr">Notifica</span></span>` : '';
    const posto = t.place && !done ? `${t.place.on === 'leave' ? 'Uscendo da' : 'Arrivando a'} ${t.place.name}` : '';
    const labs = (t.labels || []).slice(0, 4).map((l) => `<span class="tlab" style="--lc:${esc(labelColor(l))}">${esc(l)}</span>`).join('');
    const who = whoHtml(t);
    if (riga) {
      const d = M.dataRiga(t, { giorno: !date ? t.due_date : ui.tab === 'oggi' ? M.today() : null });
      const quando = d ? `<span class="dt ${d.tono}">${ic(d.soloOra ? 'clock' : 'cal')}${esc(d.testo)}</span>` : '';
      const scad = dl ? `<span class="dl ${dl}" title="Scadenza ${esc(longDate(t.deadline))}">${ic('flag')}<span class="sr">Scadenza </span>${esc(relDate(t.deadline))}</span>` : '';
      const luogo = posto ? `<span title="${esc(posto)}">${ic('pin')}<span class="sr">${esc(posto)}</span></span>` : '';
      const sx = quando + rip + al + nt + scad + sub + luogo + blk || labs;
      // Senza progetto, a destra «In arrivo» come in Todoist; non dove il
      // progetto è nascosto (project: false), come nella vista del progetto.
      if (!dove && project && !p) dove = `<span><i class="pdot" style="background:${NO_PROJECT}"></i>${esc(noProjectName('Senza progetto'))}</span>`;
      return (sx || dove ? `<span class="meta l2"><span class="sx">${sx}</span>${dove ? `<span class="dx">${dove}</span>` : ''}</span>` : '')
        + (labs && sx !== labs || who ? `<span class="meta l3">${sx === labs ? '' : labs}${who}</span>` : '');
    }
    const late = isLate(t);
    const parts = [];
    if (t.priority && !done) parts.push(`<span class="prio p${t.priority}"><i class="flag p${t.priority}"></i>${esc(M.PRIORITY_LABEL[t.priority])}<span class="sr"> priorità</span></span>`);
    parts.push(blk);
    const detail = M.taskTimeLabel(t) || M.durationLabel(t);
    if (date && t.due_date) parts.push(`<span class="${late ? 'late' : ''}">${esc(relDate(t.due_date))}${detail ? ' ' + esc(detail) : ''}</span>`);
    else if (detail && (time || !t.due_time)) parts.push(`<span class="tm ${late ? 'late' : ''}">${esc(detail)}</span>`);
    if (dl) parts.push(`<span class="dl ${dl}" title="Scadenza ${esc(longDate(t.deadline))}">${ic('flag')}entro ${esc(relDate(t.deadline).toLowerCase())}</span>`);
    parts.push(dove, sub, rip);
    if (posto) parts.push(`<span title="${esc(posto)}">${ic('pin')}${esc(t.place.name)}</span>`);
    if (t.time_spent >= 60) parts.push(`<span title="Tempo lavorato">${ic('timer')}${esc(spent(t.time_spent))}</span>`);
    parts.push(al, nt);
    if (t.notes) parts.push(`<span title="Ha delle note">${ic('notes')}<span class="sr">Note</span></span>`);
    parts.push(labs, who);
    return `<span class="meta">${parts.join('')}</span>`;
  }
  // «blocked» sulla riga e sulla card di un task che aspetta un altro task ancora
  // aperto (titolo grigio, spunta tratteggiata).
  const blockedBy = (t) => (t.status === 'done' ? [] : PL.blockers(t, S.task));
  const blockedCls = (t) => (blockedBy(t).length ? 'blocked' : '');
  // Nella vista Oggi: un tocco per rimandare a domani (o per fare oggi un task senza data).
  function quickBtn(t, opts) {
    const k = opts && opts.quick;
    if (!k || t.status === 'done') return '';
    const l = k === 'today' ? 'Fai oggi' : 'Rimanda a domani';
    return `<button class="qk" data-quick="${k}:${t.id}" aria-label="${l}: ${esc(t.title)}" title="${l}">${ic(k === 'today' ? 'sun' : 'later')}</button>`;
  }
  // Spunta del task. Nell'app sotto i 1280px è un quadrato col colore della
  // priorità (rosso alta, ambra media, blu bassa, fondo tenue; grigio senza):
  // classi «sq» e «prN», disegnate solo sotto html.app (T7, #45). Fuori
  // dall'app resta col colore del progetto. La usa anche il Foglio del task (#97).
  function spunta(t) {
    const done = t.status === 'done';
    // Nell'app la priorità è solo nel colore: la dice l'aria-label. Fuori
    // dall'app la dice già il testo della meta.
    const prio = t.priority && appNav() ? `, priorità ${M.PRIORITY_LABEL[t.priority].toLowerCase()}` : '';
    return `<button class="check sq${t.priority ? ' pr' + t.priority : ''}" data-toggle="${t.id}" aria-pressed="${done}" aria-label="${done ? 'Segna da fare' : 'Segna come fatto'}: ${esc(t.title)}${prio}">${checkSvg}</button>`;
  }
  // Albero dei sottotask (A3, #118): su PC in ogni vista, sul telefono solo
  // in progetto e In arrivo (altrove resta il contatore). Aperti di serie;
  // comprimere è personale (store). I figli completati non compaiono.
  const treeOn = () => desk() || ui.tab === 'progetto';
  // Righe di primo livello della vista: un sottotask che è già una riga
  // propria (ha una data, vista per data) non si annida anche sotto il padre.
  // `tops` si raccoglie nel primo disegno; se ne emerge un doppione, render()
  // ridisegna con `skipNest` pieno.
  let refocusTwisty = null, refocusOpen = null, refocusSec = null;
  let tops = new Set(), nested = new Set(), skipNest = new Set();
  function rowHtml(t, opts) {
    const done = t.status === 'done';
    const lvl = (opts && opts.lvl) || 0;
    if (!lvl) tops.add(t.id);
    const seen = (opts && opts.seen) || new Set();
    // Niente oltre M.MAX_LEVEL livelli sotto la riga di partenza né id già visitati (dati locali con un giro).
    const esclusi = opts?.skipNest || skipNest;
    const kids = treeOn() && lvl < M.MAX_LEVEL ? kidsOf(t.id).filter((k) => k.status !== 'done' && !seen.has(k.id) && k.id !== t.id && !esclusi.has(k.id)) : [];
    const chiuso = S.isCollapsed(t.id);
    const tw = kids.length ? `<button type="button" class="twisty" data-twisty="${t.id}" aria-expanded="${!chiuso}" aria-label="${chiuso ? 'Mostra' : 'Nascondi'} i sottotask di ${esc(t.title || 'Senza titolo')}">${ic('right')}</button>` : '';
    // I sottotask seguono l'Ordinamento della vista «task:<padre>» (F1).
    const aperti = kids.length && !chiuso ? S.sorted('task:' + t.id, kids, opts?.ordine) : [];
    for (const k of aperti) nested.add(k.id);
    const path = new Set(seen).add(t.id);
    return `<div class="row ${done ? 'done' : ''} ${blockedCls(t)}${tw ? ' hasTwisty' : ''}" style="--c:${esc(color(t))}${lvl ? `;--lvl:${lvl}` : ''}">
      ${tw}${spunta(t)}
      <button class="open" data-open="${t.id}" data-drag="${t.id}"><span class="ttl">${esc(t.title || 'Senza titolo')}</span>${metaHtml(t, { ...opts, riga: appNav() })}</button>${quickBtn(t, opts)}
    </div>` + (aperti.length ? `<div class="subtree" role="group" aria-label="Sottotask di ${esc(t.title || 'Senza titolo')}">${aperti.map((k) => rowHtml(k, { ...opts, project: false, quick: null, date: true, lvl: lvl + 1, seen: path })).join('')}</div>` : '');
  }
  const section = (label, items, opts = {}) => items.length ? `<section>
      <h2 class="secTitle ${opts.cls || ''}"><i></i>${label}${opts.count === false ? '' : ' · ' + items.length}${opts.action || ''}</h2>
      <div class="rows"${opts.order ? ` data-order="${opts.order}" data-day="${opts.day}"${opts.lead ? ` data-lead="${opts.lead}"` : ''}` : ''}>${items.map((t) => rowHtml(t, typeof opts.meta === 'function' ? opts.meta(t) : opts.meta)).join('')}</div></section>` : '';
  function doneSection(items) {
    if (!items.length) return '';
    return `<section><h2 class="secTitle muted"><i></i><button data-act="toggleDone" aria-expanded="${ui.showDone}">Fatti oggi · ${items.length} <span class="more">${ui.showDone ? 'Nascondi' : 'Mostra'}</span></button></h2>
      ${ui.showDone ? `<div class="rows">${items.map((t) => rowHtml(t)).join('')}</div>` : ''}</section>`;
  }

  // ── Oggi ────────────────────────────────────────────────────
  function renderOggi() {
    const d = today();
    let html = '<div class="list">' + copyHtml() + nextAlarmHtml();
    const movable = d.late.filter((t) => t.due_date < M.today());
    const evToday = eventsOn(M.today()).filter((x) => M.eventSpan(x.e, x.o.start).end > Date.now() || !x.e.start_time);
    html += eventsSection('Agenda di oggi', evToday);
    html += section('In ritardo', d.late, { cls: 'late', meta: { quick: 'tomorrow' }, action: movable.length ? '<button class="secAct" data-act="lateToToday">Sposta a oggi</button>' : '' });
    if (d.next) {
      const t = d.next;
      html += `<section><h2 class="secTitle"><i class="amber"></i>Adesso</h2>
        <div class="hero ${blockedCls(t)}" style="--c:${esc(color(t))}">
          <button class="open" data-open="${t.id}">
            <span class="when"><span class="hm ${t.duration ? 'durata' : ''}">${esc(M.taskTimeLabel(t))}</span><span class="in">${esc(until(t.due_time))}</span></span>
            <span class="txt"><span class="ttl">${esc(t.title || 'Senza titolo')}</span>${metaHtml(t, { date: false, time: false })}</span>
          </button>
          <button class="check" data-toggle="${t.id}" aria-pressed="false" aria-label="Segna come fatto: ${esc(t.title)}">${checkSvg}</button>
        </div></section>`;
    }
    html += section(d.next || d.late.length ? 'Poi oggi' : 'Oggi', d.rest, { cls: 'amber', meta: { date: false, quick: 'tomorrow' }, order: 'today', day: M.today(), lead: d.next?.id });
    // Scadenze vicine o passate dei task non già in elenco oggi.
    const shown = new Set([...d.late, ...d.todayAll].map((t) => t.id));
    const dls = open().filter((t) => !shown.has(t.id) && ['late', 'soon'].includes(dlState(t))).sort((a, b) => a.deadline.localeCompare(b.deadline));
    html += section('Scadenze vicine', dls, { cls: 'late', meta: { quick: 'today' } });
    if (!d.late.length && !d.todayAll.length) html += clearHtml(d.done.length > 0);
    const nodate = open().filter((t) => !t.due_date && !isSub(t)).sort(byDue);
    if (nodate.length) {
      html += `<section><h2 class="secTitle muted"><i></i><button data-act="toggleNoDate" aria-expanded="${ui.showNoDate}">Senza data · ${nodate.length} <span class="more">${ui.showNoDate ? 'Nascondi' : 'Mostra'}</span></button></h2>
        ${ui.showNoDate ? `<div class="rows">${nodate.map((t) => rowHtml(t, { quick: 'today' })).join('')}</div>` : ''}</section>`;
    }
    html += doneSection(d.done);
    return html + '</div>';
  }
  // Niente da fare oggi: Raptor dorme e indica il prossimo giorno con dei task.
  function clearHtml(didSome) {
    const t0 = M.today();
    const next = open().filter((t) => t.due_date && t.due_date > t0).sort(byDue)[0];
    const n = next ? open().filter((t) => t.due_date === next.due_date).length : 0;
    const name = next ? (next.due_date === M.addDays(t0, 1) ? 'domani' : longDate(next.due_date)) : '';
    return `<div class="clear">
      <div class="sleep">${rap('dorme')}</div>
      <span class="kicker">${didSome ? 'Oggi è fatta' : 'Oggi niente in programma'}</span>
      <p>Niente altro per oggi.<br>Raptor dorme.</p>
      ${next ? `<button class="btn" data-goday="${next.due_date}">Prossimo: ${esc(name)}, ${n} task</button>` : '<button class="btn" data-act="compose">Scrivi un task</button>'}
    </div>`;
  }

  // ── Prossimi ────────────────────────────────────────────────
  function renderProssimi() {
    const t0 = M.today();
    let html = '<div class="list">';
    if (ui.sel) {
      const all = S.tasks().filter((t) => t.due_date === ui.sel);
      // Oggi e i giorni dopo seguono l'Ordinamento della loro vista (F1); i giorni passati restano per ora e priorità.
      const key = ui.sel === t0 ? 'today' : ui.sel > t0 ? 'upcoming' : null;
      const todo = all.filter((t) => t.status !== 'done' && !(key === 'today' && isLate(t)));
      const items = [...(key ? S.sorted(key, todo) : todo.sort(byDue)), ...all.filter((t) => t.status !== 'done' && !todo.includes(t)).sort(byDue), ...all.filter((t) => t.status === 'done')];
      const evs = eventsOn(ui.sel);
      html += `<section><h2 class="secTitle amber"><i></i>${esc(dayLabel(ui.sel))}${ui.sel === t0 ? ' · oggi' : ''}<button class="secAct" data-act="allDays">Tutti i giorni</button></h2>
        <div class="rows"${key ? ` data-order="${key}" data-day="${ui.sel}"` : ''}>${evs.map(eventRowHtml).join('')}${items.map((t) => rowHtml(t, { date: false })).join('') || (evs.length ? '' : `<div class="free">${rap('dorme')}<span>Giorno libero</span></div>`)}
        <div class="addRow"><button class="addCol" data-new-date="${ui.sel}">+ Task</button><button class="addCol" data-new-ev="${ui.sel}">+ Evento</button></div></div></section>`;
      return html + '</div>';
    }
    const domani = M.addDays(t0, 1), fine = M.addDays(t0, ui.giorniAgenda);
    const futuri = taskFuturiAgenda(t0), eventi = S.events();
    const perData = eventsByDay(eventi, domani, fine);
    html = `<div class="list agenda" data-oggi="${t0}">${syncHtml(true)}`;
    if (!futuri.length && !perData.size && !eventi.some((e) => M.eventStarts(e, domani, '9999-12-31', 1).length)) {
      html += emptyHtml('aspetta', 'Niente in arrivo', 'Tocca + e scrivi come parli: «venerdì alle 9 riunione».');
    }
    html += giorniAgendaHtml(intervalloAgenda(domani, fine), futuri, perData, { domani });
    if (ui.giorniAgenda === LIMITE_AGENDA) html += oltreAgenda(fine, futuri, eventi);
    return html + '</div>';
  }
  // Prossimi con tutti i giorni in fila, senza un giorno scelto.
  const agendaOn = () => ui.tab === 'prossimi' && !ui.sel && !ui.q && !hourOn();
  const taskFuturiAgenda = (oggi) => open().filter((t) => t.due_date > oggi);
  function intervalloAgenda(da, a) {
    const giorni = new Set();
    for (let d = da; d <= a; d = M.addDays(d, 1)) giorni.add(d);
    return giorni;
  }
  function oltreAgenda(fine, futuri, eventi, ordine) {
    const giorni = new Set(futuri.filter((t) => t.due_date > fine).map((t) => t.due_date));
    const perData = new Map();
    // Oltre il tetto gli eventi singoli compaiono nel giorno d'inizio.
    for (const e of eventi) {
      if (e.start_date <= fine || M.isRepeat(e.repeat)) continue;
      const o = M.occursOn(e, e.start_date);
      if (!o) continue;
      giorni.add(o.date);
      if (!perData.has(o.date)) perData.set(o.date, []);
      perData.get(o.date).push({ e, o });
    }
    for (const gruppo of perData.values()) gruppo.sort(byEvent);
    return giorniAgendaHtml(new Set([...giorni].sort()), futuri, perData, { ordine });
  }
  function giorniAgendaHtml(giorni, futuri, eventi, { domani, ordine } = {}) {
    const perGiorno = new Map();
    for (const t of futuri) {
      if (!giorni.has(t.due_date)) continue;
      if (!perGiorno.has(t.due_date)) perGiorno.set(t.due_date, []);
      perGiorno.get(t.due_date).push(t);
    }
    // I sottotask futuri hanno già un giorno proprio, anche se arriverà con lo scorrimento.
    const opts = { date: false, skipNest: new Set(futuri.map((t) => t.id)), ordine };
    const anno = M.today().slice(0, 4);
    let html = '';
    for (const d of giorni) {
      const evs = eventi.get(d) || [], gruppo = perGiorno.get(d);
      const ts = gruppo ? S.sorted('upcoming', gruppo, ordine) : [];
      html += `<section><h2 class="secTitle agendaHead ${d === domani ? 'amber' : ''}"><i></i>${esc(dayLabel(d) + (d.slice(0, 4) === anno ? '' : ' ' + d.slice(0, 4)))}</h2>
        <div class="rows" data-order="upcoming" data-day="${d}">${evs.map(eventRowHtml).join('')}${ts.map((t) => rowHtml(t, opts)).join('')}</div></section>`;
    }
    return html;
  }
  function estendiAgenda(main) {
    if (!agendaOn() || ui.giorniAgenda >= LIMITE_AGENDA) return;
    const agenda = $('.agenda', main);
    const vicino = () => main.clientHeight && main.scrollHeight - main.scrollTop <= main.clientHeight * 1.5;
    if (!agenda || !vicino()) return;
    const oggi = agenda.dataset.oggi, futuri = taskFuturiAgenda(oggi), eventi = S.events();
    const ordine = { notifica: false };
    do {
      const altezzaPrima = main.scrollHeight;
      const da = M.addDays(oggi, ui.giorniAgenda + 1);
      ui.giorniAgenda = Math.min(ui.giorniAgenda + GIORNI_AGENDA, LIMITE_AGENDA);
      const a = M.addDays(oggi, ui.giorniAgenda);
      let html = giorniAgendaHtml(intervalloAgenda(da, a), futuri, eventsByDay(eventi, da, a), { ordine });
      if (ui.giorniAgenda === LIMITE_AGENDA) html += oltreAgenda(a, futuri, eventi, ordine);
      agenda.insertAdjacentHTML('beforeend', html);
      if (main.scrollHeight <= altezzaPrima) break;
    } while (ui.giorniAgenda < LIMITE_AGENDA && vicino());
  }
  $('#main').addEventListener('scroll', (e) => estendiAgenda(e.currentTarget), { passive: true });
  window.addEventListener('resize', () => estendiAgenda($('#main')));
  function dotsFor(s) {
    const ev = eventsOn(s).slice(0, 2).map(({ e }) => `<i class="ev" style="--c:${esc(evColor(e))}"></i>`);
    return [...ev, ...open().filter((t) => t.due_date === s).slice(0, 3 - ev.length).map((t) => `<i style="--c:${esc(color(t))}"></i>`)].join('');
  }
  function weekHtml() {
    const t0 = M.today();
    let h = '<div class="week">';
    for (let i = 1; i <= 7; i++) {
      const s = M.addDays(t0, i), d = M.parseYmd(s);
      const n = open().filter((t) => t.due_date === s).length;
      h += `<button class="wday ${d.getDay() % 6 === 0 ? 'we' : ''}" data-day="${s}" data-drop="date:${s}" aria-pressed="${ui.sel === s}" aria-label="${cap(longDate(s))}, ${n ? n + ' task' : 'libero'}">
        <span class="wd">${GIORNI_B[d.getDay()]}</span><span class="dn">${d.getDate()}</span><span class="dots">${dotsFor(s)}</span></button>`;
    }
    return h + '</div>';
  }
  function monthHtml() {
    const { y, m } = ui.month;
    const lead = (new Date(y, m, 1).getDay() + 6) % 7;   // lunedì = 0
    const cells = Math.ceil((lead + new Date(y, m + 1, 0).getDate()) / 7) * 7;
    const t0 = M.today();
    let days = '';
    for (let i = 0; i < cells; i++) {
      const d = new Date(y, m, 1 - lead + i), s = M.ymd(d);
      const cls = ['mday', d.getMonth() !== m && 'out', s === t0 && 'today', s < t0 && 'past'].filter(Boolean).join(' ');
      days += `<button class="${cls}" data-day="${s}" data-drop="date:${s}" aria-pressed="${ui.sel === s}" aria-label="${cap(longDate(s))}"><span class="dn">${d.getDate()}</span><span class="dots">${dotsFor(s)}</span></button>`;
    }
    return `<div class="month">
      <div class="mHead"><button class="iconBtn" data-act="calPrev" aria-label="Mese precedente">${ic('left')}</button><b>${MESI[m]} ${y}</b><button class="iconBtn" data-act="calNext" aria-label="Mese successivo">${ic('right')}</button></div>
      <div class="wdays" aria-hidden="true"><span>L</span><span>M</span><span>M</span><span>G</span><span>V</span><span>S</span><span>D</span></div>
      <div class="mdays">${days}</div></div>`;
  }

  // Pre-indicizza eventi e task aperti nella finestra [da, a] per disegnare i puntini in O(N).
  function dotsIndex(da, a) {
    const evMap = new Map();
    for (const e of S.events()) {
      for (const d of M.eventDays(e, da, a)) {
        let arr = evMap.get(d.date);
        if (!arr) { arr = []; evMap.set(d.date, arr); }
        arr.push({ e, o: d });
      }
    }
    const tMap = new Map();
    for (const t of open()) {
      if (t.due_date && t.due_date >= da && t.due_date <= a) {
        let arr = tMap.get(t.due_date);
        if (!arr) { arr = []; tMap.set(t.due_date, arr); }
        arr.push(t);
      }
    }
    return (ymdStr) => {
      const evs = evMap.get(ymdStr);
      if (evs && evs.length > 1) evs.sort((x, y) => evKey(x).localeCompare(evKey(y)) || (x.e.title || '').localeCompare(y.e.title || ''));
      const ts = tMap.get(ymdStr) || [];
      const evDots = (evs || []).slice(0, 2).map(({ e }) => `<i class="ev" style="--c:${esc(evColor(e))}"></i>`);
      const tkDots = ts.slice(0, 3 - evDots.length).map((t) => `<i style="--c:${esc(color(t))}"></i>`);
      const ec = evs ? evs.length : 0;
      return { html: [...evDots, ...tkDots].join(''), tasks: ts.length, events: ec, tot: ts.length + ec };
    };
  }
  function calWeeksHtml(win, exp) {
    const t0 = M.today();
    const dotsOf = dotsIndex(win.da, win.a);
    const dayBtn = (g) => {
      const info = dotsOf(g.ymd);
      const cls = ['calDay', g.ymd < t0 && 'past', g.ymd === t0 && 'today', exp && g.meseAlt && 'mAlt'].filter(Boolean).join(' ');
      const cosa = [info.tasks ? `${info.tasks} task` : '', info.events ? `${info.events} ${info.events === 1 ? 'evento' : 'eventi'}` : ''].filter(Boolean).join(', ') || 'libero';
      return `<button type="button" class="${cls}" data-day="${g.ymd}" data-drop="date:${g.ymd}" aria-pressed="${ui.sel === g.ymd}" aria-label="${cap(longDate(g.ymd))}, ${cosa}">${exp ? `<span class="mTag">${g.meseBreve}</span>` : ''}<span class="dn">${g.giorno}</span><span class="dots">${info.html}</span></button>`;
    };
    return win.settimane.map((w) => `<div class="calWeek">${w.giorni.map(dayBtn).join('')}</div>`).join('');
  }
  function calAppHtml() {
    const t0 = M.today();
    if (!calApp.centro || !calApp.vista) resetCalApp(ui.sel || t0);
    const win = calApp.exp ? RC.finestraSettimane(calApp.centro, 16, 24) : RC.finestraSettimane(calApp.centro, 12, 12);
    calApp.win = win;
    const idxAlto = calApp.exp ? calIndiceAlto(win) : -1;
    if (calApp.exp) { calApp.idxAlto = idxAlto; calApp.vista = win.settimane[idxAlto].lunedi; }
    const meseInfo = calApp.exp ? RC.meseGriglia(win.settimane, idxAlto, RC.RIGHE_GRIGLIA) : RC.meseSettimana(calApp.vista, ui.sel);
    const tornaOggi = RC.mostraTornaOggi({ settimanaVista: calApp.vista, oggi: t0, sel: ui.sel, espanso: calApp.exp, visibili: RC.RIGHE_GRIGLIA });
    const dowHtml = M.DOW_SHORT.slice(1).map((l) => `<span>${l}</span>`).join('');
    const weeksHtml = calWeeksHtml(win, calApp.exp);
    return `<div class="calApp${calApp.exp ? ' exp' : ''}" id="calApp">
      <div class="calBar">
        <button type="button" class="calMese" id="calMese" data-act="calToggle" aria-expanded="${calApp.exp}" aria-controls="calBody"><span class="calMeseTxt">${esc(meseInfo.testo)}</span><span class="calChev" aria-hidden="true">${calApp.exp ? '▴' : '▾'}</span></button>
        <button type="button" class="calOggi" id="calOggi" data-act="calToday" aria-label="Torna a oggi"${tornaOggi ? '' : ' hidden'}><span class="calOggiIco" aria-hidden="true">${M.parseYmd(t0).getDate()}</span></button>
      </div>
      <div class="calDow" aria-hidden="true">${dowHtml}</div>
      <div class="calBody" id="calBody">${calApp.exp ? `<div class="calGrid" id="calGrid">${weeksHtml}</div>` : `<div class="calStrip" id="calStrip">${weeksHtml}</div>`}</div>
      <button type="button" class="calGrab" id="calGrab" data-act="calToggle" aria-expanded="${calApp.exp}" aria-label="${calApp.exp ? 'Riduci calendario alla settimana' : 'Espandi calendario al mese'}"><i aria-hidden="true"></i></button>
    </div>`;
  }
  function calToggleApp() {
    if (!calApp.exp) {
      calApp.exp = true;
      calApp.centro = calApp.vista || RC.lunediDi(M.today());
      calApp.apertura = { lunedi: calApp.centro, sel: ui.sel };
      calApp.scrollY = null;
      return render();
    }
    const win = calApp.win;
    let target = calApp.vista || RC.lunediDi(M.today());
    if (win) {
      const idxAlto = calApp.scrollY !== null ? calIndiceAlto(win) : calApp.idxAlto;
      target = RC.settimanaAllaChiusura({ settimane: win.settimane, indiceAlto: idxAlto, sel: ui.sel, apertura: calApp.apertura }) || target;
    }
    calApp.exp = false;
    calApp.vista = RC.lunediDi(target);
    calApp.centro = calApp.vista;
    calApp.scrollY = null;
    render();
  }
  function paintCalApp() {
    clearTimeout(calApp.timer);
    calApp.timer = null;
    if (ui.q || ui.tab !== 'prossimi' || !appNav()) return;
    const root = $('#calApp'), body = $('#calBody'), grab = $('#calGrab'), win = calApp.win;
    const meseTxt = $('#calMese .calMeseTxt'), oggiBtn = $('#calOggi');
    if (!root || !body || !win) return;
    const aggiornaBarra = (txt, showToday) => {
      if (meseTxt) meseTxt.textContent = txt;
      if (oggiBtn) oggiBtn.hidden = !showToday;
    };
    if (!calApp.exp) {
      const strip = $('#calStrip', body);
      if (strip && strip.clientWidth) {
        let idx = win.settimane.findIndex((s) => s.lunedi === calApp.vista);
        if (idx < 0) idx = win.indiceCentro;
        calApp.syncing = true;
        strip.scrollLeft = idx * strip.clientWidth;
        requestAnimationFrame(() => { calApp.syncing = false; });
        strip.addEventListener('scroll', () => {
          if (calApp.syncing || !strip.clientWidth) return;
          const i = Math.max(0, Math.min(win.settimane.length - 1, Math.round(strip.scrollLeft / strip.clientWidth)));
          calApp.vista = win.settimane[i].lunedi;
          aggiornaBarra(RC.meseSettimana(calApp.vista, ui.sel).testo, RC.mostraTornaOggi({ settimanaVista: calApp.vista, oggi: M.today(), sel: ui.sel, espanso: false }));
          clearTimeout(calApp.timer);
          calApp.timer = setTimeout(function ricentra() {
            if (!strip.isConnected || calApp.exp || calApp.drag || !strip.clientWidth) return;
            if (presa.on) { calApp.timer = setTimeout(ricentra, 150); return; }   // come nel mese, qui sotto
            const cur = Math.max(0, Math.min(win.settimane.length - 1, Math.round(strip.scrollLeft / strip.clientWidth)));
            if (RC.serveRicentrare(cur, win.settimane.length, 3)) {
              calApp.vista = win.settimane[cur].lunedi;
              calApp.centro = calApp.vista;
              render();
            }
          }, 150);
        }, { passive: true });
      }
    } else {
      const grid = $('#calGrid', body);
      const rowEl = grid?.querySelector('.calWeek');
      const rowH = calRigaH(rowEl);
      if (grid && grid.clientWidth && rowH) {
        calApp.rowH = rowH;
        const maxIdx = Math.max(0, win.settimane.length - RC.RIGHE_GRIGLIA);
        const targetY = calApp.scrollY !== null ? calApp.scrollY : calApp.idxAlto * rowH;
        calApp.syncing = true;
        grid.scrollTop = targetY;
        requestAnimationFrame(() => { calApp.syncing = false; });
        grid.addEventListener('scroll', () => {
          if (calApp.syncing || !grid.clientWidth || !calApp.rowH) return;
          calApp.scrollY = grid.scrollTop;
          const iAlto = Math.max(0, Math.min(maxIdx, Math.round(grid.scrollTop / calApp.rowH)));
          calApp.idxAlto = iAlto;
          calApp.vista = win.settimane[iAlto].lunedi;
          aggiornaBarra(RC.meseGriglia(win.settimane, iAlto, RC.RIGHE_GRIGLIA).testo, RC.mostraTornaOggi({ settimanaVista: calApp.vista, oggi: M.today(), sel: ui.sel, espanso: true, visibili: RC.RIGHE_GRIGLIA }));
          clearTimeout(calApp.timer);
          calApp.timer = setTimeout(function ricentra() {
            if (!grid.isConnected || !calApp.exp || calApp.drag || !calApp.rowH) return;
            // Col dito giù render() aspetta: cambiare centro adesso mescolerebbe la finestra
            // nuova con lo scorrimento di quella vecchia.
            if (presa.on) { calApp.timer = setTimeout(ricentra, 180); return; }
            const cur = Math.max(0, Math.min(maxIdx, Math.round(grid.scrollTop / calApp.rowH)));
            if (RC.serveRicentrare(cur, win.settimane.length, 4)) {
              const lun = win.settimane[cur].lunedi;
              const fraz = grid.scrollTop - cur * calApp.rowH;
              calApp.centro = lun;
              calApp.vista = lun;
              calApp.scrollY = 16 * calApp.rowH + fraz;
              render();
            }
          }, 180);
        }, { passive: true });
      }
    }
    if (!grab) return;
    const stripEl = !calApp.exp ? $('#calStrip', body) : null;
    const riduciMoto = matchMedia('(prefers-reduced-motion: reduce)');
    let settleRaf = 0, settleDone = null;
    const interrompiSettle = () => {
      if (settleRaf) { cancelAnimationFrame(settleRaf); settleRaf = 0; }
      if (settleDone) { const fn = settleDone; settleDone = null; fn(); }
    };
    const aggancia = (el, suStriscia) => {
      if (!el) return;
      let x0 = 0, y0 = 0, lastY = 0, lastT = 0, dy = 0, vy = 0;
      let mosso = false, abbandona = false;
      let dragGrid = null, curH = 0, stripScrollLeft = 0;
      const pulisciDrag = () => {
        if (dragGrid) { dragGrid.remove(); dragGrid = null; }
        if (stripEl) {
          stripEl.hidden = false;
          if (!calApp.exp) {
            calApp.syncing = true;
            stripEl.scrollLeft = stripScrollLeft;
            requestAnimationFrame(() => { calApp.syncing = false; });
          }
        }
        body.style.maxHeight = '';
        body.style.overflow = '';
        root.classList.remove('pronta');
      };
      el.addEventListener('touchstart', (e) => {
        if (e.touches.length !== 1) return;
        interrompiSettle();
        if (!body.isConnected) { abbandona = true; return; }
        const t = e.touches[0];
        x0 = t.clientX;
        y0 = lastY = t.clientY;
        lastT = Date.now();
        dy = 0; vy = 0; mosso = false; abbandona = false;
        dragGrid = null;
      }, { passive: true });
      el.addEventListener('touchmove', (e) => {
        if (abbandona || !e.touches.length || !body.isConnected) return;
        const t = e.touches[0], now = Date.now(), z = zoom();
        const dx = (t.clientX - x0) / z;
        dy = (t.clientY - y0) / z;
        const dt = Math.max(1, now - lastT);
        vy = ((t.clientY - lastY) / z) / dt;
        lastY = t.clientY;
        lastT = now;
        if (!mosso) {
          if (suStriscia) {
            if ((Math.abs(dx) >= RC.PRESA && Math.abs(dx) >= Math.abs(dy)) || dy <= -RC.PRESA) { abbandona = true; return; }
            if (dy < RC.PRESA) return;
          } else if (!calApp.exp) {
            if (dy <= -RC.PRESA) { abbandona = true; return; }
            if (dy < RC.PRESA) return;
          } else {
            if (dy >= RC.PRESA) { abbandona = true; return; }
            if (dy > -RC.PRESA) return;
          }
          mosso = true;
          calApp.drag = true;
          if (!calApp.exp) {
            calApp.rowH = calRigaH(stripEl?.querySelector('.calWeek'));
            const expWin = RC.finestraSettimane(calApp.vista || calApp.centro || M.today(), 16, 24);
            dragGrid = document.createElement('div');
            dragGrid.className = 'calGrid';
            dragGrid.id = 'calGridDrag';
            dragGrid.innerHTML = calWeeksHtml(expWin, true);
            stripScrollLeft = stripEl ? stripEl.scrollLeft : 0;
            if (stripEl) stripEl.hidden = true;
            body.append(dragGrid);
            dragGrid.scrollTop = expWin.indiceCentro * calApp.rowH;   // la settimana in vista, che resta in prima riga
          }
          body.style.overflow = 'hidden';
        }
        e.preventDefault();
        curH = RC.altezzaTrascinata({ espanso: calApp.exp, dy, rowH: calApp.rowH });
        body.style.maxHeight = `${curH}px`;
        root.classList.toggle('pronta', (calApp.exp ? -dy : dy) >= RC.SOGLIA);
      }, { passive: false });
      const fine = (e) => {
        if (!mosso) return;
        e.preventDefault();
        const v = G.velocita(vy, Date.now() - lastT);
        const prossimo = e.type === 'touchend' ? RC.esitoManiglia({ espanso: calApp.exp, dy, vy: v }) : calApp.exp;
        if (!suStriscia) {
          calApp.ingoia = true;
          setTimeout(() => { calApp.ingoia = false; }, 400);
        }
        const h0 = curH, h1 = prossimo ? RC.RIGHE_GRIGLIA * calApp.rowH : calApp.rowH;
        const concludi = () => {
          pulisciDrag();
          calApp.drag = false;
          if (prossimo !== calApp.exp) calToggleApp();
          else if (renderLater) render();
        };
        if (riduciMoto.matches || Math.abs(h1 - h0) < 1 || !body.isConnected) {
          concludi();
          return;
        }
        const inizio = performance.now(), durata = 180;
        settleDone = concludi;
        const passo = (now) => {
          if (!body.isConnected) { settleRaf = 0; settleDone = null; calApp.drag = false; return; }
          const t = Math.min(1, (now - inizio) / durata);
          const k = 1 - Math.pow(1 - t, 3);
          body.style.maxHeight = `${h0 + (h1 - h0) * k}px`;
          if (t < 1) { settleRaf = requestAnimationFrame(passo); return; }
          settleRaf = 0;
          const fn = settleDone;
          settleDone = null;
          if (fn) fn();
        };
        settleRaf = requestAnimationFrame(passo);
      };
      el.addEventListener('touchend', fine);
      el.addEventListener('touchcancel', fine);
    };
    aggancia(grab, false);
    if (stripEl) aggancia(stripEl, true);
  }

  // ── Progetti ────────────────────────────────────────────────
  function projectList() {
    const box = S.inbox();
    const list = projTree().map(({ p, depth, path }) => ({ id: p.id, name: p.name, color: p.color, depth, path }));
    if (box) list.unshift({ id: box.id, name: box.name, color: box.color || NO_PROJECT });
    else if (open().some((t) => !S.project(t.project_id))) list.push({ id: 'none', name: noProjectName('Senza progetto'), color: NO_PROJECT });
    return list;
  }
  // Elenco dei progetti: righe compatte in una card. Preferiti in cima,
  // poi l'albero (i sottoprogetti si chiudono), archiviati e cestino in fondo.
  // «Riordina» mostra le maniglie per trascinare (sul telefono serve quella).
  const PSTATUS = { plan: 'Pianificato', run: 'In corso', pause: 'In pausa', done: 'Concluso' };
  function projStats(id) {
    const all = S.tasks().filter((t) => inProject(t, id) && !isSub(t));
    const todo = all.filter((t) => t.status !== 'done');
    return {
      open: todo.length, doing: todo.filter((t) => t.status === 'doing').length, late: todo.filter(isLate).length,
      next: todo.filter((t) => t.due_date && !isLate(t)).sort(byDue)[0] || null,
      pct: all.length ? Math.round((all.length - todo.length) / all.length * 100) : 0,
    };
  }
  function projMeta(p, st, kids) {
    const parts = [];
    if (st.next) parts.push(`Prossimo: ${relDate(st.next.due_date).toLowerCase()}${st.next.due_time ? ' ' + st.next.due_time : ''}`);
    else parts.push(st.open ? 'Niente in programma' : 'Niente da fare');
    if (st.doing) parts.push(`${st.doing} in corso`);
    if (kids) parts.push(`${kids} ${kids === 1 ? 'sottoprogetto' : 'sottoprogetti'}`);
    if (p.target_date) parts.push(`entro ${relDate(p.target_date).toLowerCase()}`);
    if (p.owner) parts.push(`di ${p.owner}`);
    return parts.join(' · ');
  }
  function projRowHtml(p, { depth = 0, kids = 0, reorder = false, fav = false } = {}) {
    const st = projStats(p.id);
    const closed = isClosed(p.id);
    const shared = (p.people?.length || 0) > 1;
    const tw = kids && !fav && !reorder
      ? `<button class="ptw" data-ptw="${esc(p.id)}" aria-expanded="${!closed}" aria-label="${closed ? 'Mostra' : 'Nascondi'} i sottoprogetti di ${esc(p.name)}">${ic(closed ? 'right' : 'down')}</button>`
      : '<span class="ptw" aria-hidden="true"></span>';
    return `<div class="prow" style="--d:${fav ? 0 : depth}" data-prow="${esc(p.id)}" ${reorder ? `data-preo="${esc(p.id)}"` : ''}>${tw}
      <button class="pmain" data-proj="${esc(p.id)}"><i class="psq" style="background:${esc(p.color)}"></i>
        <span class="ptxt"><b><span class="pn">${esc(p.name)}</span>${shared ? ic('people', 'psh') : ''}</b><small>${esc(projMeta(p, st, kids))}</small></span>
        ${st.late ? `<span class="pBad late">${st.late} in ritardo</span>` : ''}${p.status ? `<span class="pBad st-${esc(p.status)}">${PSTATUS[p.status]}</span>` : ''}
        <span class="pBar" aria-label="${st.pct}% fatto"><i style="width:${st.pct}%"></i></span><span class="pnum" aria-label="${st.open} aperti">${st.open}</span></button>
      ${reorder ? `<span class="pgrip" data-pdrag="${esc(p.id)}" role="button" aria-label="Trascina ${esc(p.name)}">${ic('grip')}</span>`
        : `<button class="pmore" data-pmore="${esc(p.id)}" aria-label="Menu di ${esc(p.name)}">${ic('menu')}</button>`}</div>`;
  }
  function renderProgetti() {
    const tree = projTree();
    const kidsN = (id) => tree.filter((x) => x.p.parent_id === id).length;
    const reo = !!ui.reorder;
    const live = new Set(tree.map((x) => x.p.id));
    const favs = S.prefs().fav.filter((id) => live.has(id)).map((id) => S.project(id));
    const rows = tree.filter((x) => reo || !underClosed(x.p)).map((x) => projRowHtml(x.p, { depth: x.depth, kids: kidsN(x.p.id), reorder: reo })).join('');
    const loose = open().filter((t) => !S.project(t.project_id) && !isSub(t)).length;
    const nArch = S.archivedRoots().length;
    const nTrash = S.trashedRoots().length;
    const box = S.inbox();
    let html = '<div class="list projList">';
    if (box && !reo) html += `<section><div class="pcardList"><div class="prow inbox" data-prow="none"><span class="ptw" aria-hidden="true"></span><button class="pmain" data-proj="${esc(box.id)}">${ic('inbox', 'pin')}<span class="ptxt"><b>${esc(box.name)}</b><small>I task appena scritti, da smistare</small></span><span class="pnum">${open().filter((t) => t.project_id === box.id && !isSub(t)).length}</span></button><span class="pmore" aria-hidden="true"></span></div></div></section>`;
    if (loose && !reo) html += `<section><div class="pcardList"><div class="prow inbox" data-prow="none"><span class="ptw" aria-hidden="true"></span><button class="pmain" data-proj="none">${ic('inbox', 'pin')}<span class="ptxt"><b>Senza progetto</b><small>Task che non stanno in un progetto</small></span><span class="pnum">${loose}</span></button><span class="pmore" aria-hidden="true"></span></div></div></section>`;
    if (favs.length && !reo) html += `<section><h2 class="secTitle amber"><i></i>Preferiti</h2><div class="pcardList">${favs.map((p) => projRowHtml(p, { fav: true })).join('')}</div></section>`;
    if (tree.length) {
      html += `<section><div class="secRow"><h2 class="secTitle"><i></i>${reo ? 'Riordina' : 'Tutti i progetti'}</h2>${reo ? '<button class="btn sm primary" data-act="reorder">Fatto</button>' : tree.length > 1 ? `<button class="linkBtn" data-act="reorder">${ic('grip')}Riordina</button>` : ''}</div>
        ${reo ? '<p class="hint">Trascina la maniglia. Lascia sopra la metà alta o bassa di un progetto per metterlo prima o dopo, al centro per metterlo dentro.</p>' : ''}
        <div class="pcardList">${rows}</div></section>`;
    } else html += emptyHtml('aspetta', 'Nessun progetto', 'I progetti raggruppano i task: lavoro, casa, un cliente.');
    if (!reo && (nArch || nTrash)) {
      html += `<section class="pAside">${nArch ? `<button class="pAsideBtn" data-act="archive">${ic('archive')}<span><b>Archiviati · ${nArch}</b><small>Nascosti da elenchi e promemoria. Si ripristinano.</small></span>${ic('right')}</button>` : ''}
        ${nTrash ? `<button class="pAsideBtn" data-act="trash">${ic('trash')}<span><b>Cestino · ${nTrash}</b><small>Si svuota da solo dopo ${S.TRASH_DAYS} giorni.</small></span>${ic('right')}</button>` : ''}</section>`;
    }
    if (!reo) html += `<div class="projAdd"><button class="addCol" data-act="newProject">${ic('plus')}Nuovo progetto</button><button class="addCol" data-act="templates">${ic('copy')}Da un modello</button></div>`;
    return html + '</div>';
  }
  function currentProject() {
    if (ui.project === 'none' && S.inbox()) ui.project = S.inbox().id;
    if (ui.project === 'none') return { id: 'none', name: noProjectName('Senza progetto'), color: NO_PROJECT };
    return S.project(ui.project);
  }
  function renderProgetto() {
    const p = currentProject();
    const mine = S.tasks().filter((t) => inProject(t, p.id) && !isSub(t));
    if (ui.projView === 'gantt') return renderGantt(mine);
    if (ui.projView === 'kanban') {
      // Sezioni del progetto, con in testa «Senza sezione» (task senza sezione,
      // o progetto a 0 sezioni).
      const real = S.project(p.id);
      const list = real ? S.sections(real.id) : [];
      const by = new Map([[NO_SEC, []], ...list.map((c) => [c.id, []])]);
      for (const t of mine) (by.get(t.section_id) || by.get(NO_SEC)).push(t);
      const cols = [...(by.get(NO_SEC).length || !list.length ? [{ id: NO_SEC, name: 'Senza sezione', config: { limit: 0, pull: '', rules: {} } }] : []), ...list];
      const st = (c) => c.config.rules.status || 'todo';
      // Task di un sottoprogetto (madre con i sottoprogetti): col suo nome.
      const card = (t) => `<button class="card ${t.status === 'done' ? 'done' : ''} ${blockedCls(t)}" data-open="${t.id}" data-drag="${t.id}">
            <span class="ttl">${esc(t.title || 'Senza titolo')}</span>${metaHtml(t, { project: t.project_id !== p.id })}</button>`;
      const itemsOf = (all, max) => [...S.sorted(projKey(p.id), all.filter((t) => t.status !== 'done')), ...all.filter((t) => t.status === 'done').sort((a, b) => (b.completed_at || 0) - (a.completed_at || 0)).slice(0, max)];
      const nOf = (c, all) => (st(c) === 'done' ? all.length : all.filter((t) => t.status !== 'done').length);
      // Corsie per persona: una riga per chi è nel progetto, più «Nessuno».
      // Un task assegnato a due persone sta in entrambe le corsie.
      const ps = people(p.id);
      if (ui.swim && real && ps.length > 1) {
        const lanes = [...ps.map((x) => ({ id: x.id, name: x.name })), { id: 0, name: 'Nessuno' }];
        const inLane = (t, l) => (l.id ? (t.assignees || []).includes(l.id) : !(t.assignees || []).length);
        return `<div class="lanes">${lanes.map((l) => {
          const n = mine.filter((t) => t.status !== 'done' && inLane(t, l)).length;
          return `<section class="lane" aria-label="${esc(l.name)}"><h2 class="laneHead">${l.id ? `<span class="av">${esc(initials(l.name))}</span>` : ''}<span>${esc(l.name)}${l.id === S.me() ? ' (tu)' : ''}</span><small>${n === 1 ? "1 aperto" : n + " aperti"}</small></h2>
          <div class="board">${cols.map((c) => {
            const all = by.get(c.id).filter((t) => inLane(t, l));
            return `<div class="col" data-drop="col:${esc(c.id)}:${l.id}"><div class="colHead"><h3><i class="st-${st(c)}"></i><span class="cn">${esc(c.name)}</span></h3><span class="count">${nOf(c, all)}</span></div>
              ${itemsOf(all, 10).map(card).join('')}<button class="addCol" data-new-col="${esc(c.id)}" data-new-lane="${l.id}" aria-label="Aggiungi in ${esc(c.name)} per ${esc(l.name)}">+</button></div>`;
          }).join('')}</div></section>`;
        }).join('')}</div>`;
      }
      return `<div class="board">${cols.map((c) => {
        const all = by.get(c.id);
        const n = nOf(c, all);
        const auto = c.id === NO_SEC ? [] : M.describeRules(c, peopleNames(p.id));
        const lim = c.config.limit;
        const full = lim && n > lim;
        return `<section class="col" data-drop="col:${esc(c.id)}" aria-label="${esc(c.name)}">
          <div class="colHead"><h2><i class="st-${st(c)}"></i><span class="cn">${esc(c.name)}</span></h2>
            <span class="count ${full ? 'full' : ''}" title="${lim ? `Limite: ${lim}` : ''}">${n}${lim ? '/' + lim : ''}</span>
            ${real && c.id !== NO_SEC && !readOnly(real.id) ? `<button class="colEdit" data-secmenu="${esc(c.id)}" aria-label="Menu della sezione ${esc(c.name)}">${ic('menu')}</button>` : ''}</div>
          ${auto.length ? `<button class="colAuto" data-coledit="${esc(c.id)}" aria-label="Regole di ${esc(c.name)}">${ic('bolt')}<span>${esc(cap(auto.join(', ')))}</span></button>` : ''}
          ${itemsOf(all, 30).map(card).join('')}
          <button class="addCol" data-new-col="${esc(c.id)}">+ Aggiungi</button>
        </section>`;
      }).join('')}${real && !readOnly(real.id) ? '<button class="colNew" data-act="colNew">+ Sezione</button>' : ''}</div>`;
    }
    // Elenco a sezioni (B4): niente gruppi per data (la data resta sulla riga, rossa
    // se scaduta). In cima i task senza sezione, senza intestazione; poi le sezioni
    // nel loro ordine, anche vuote. «Fatti · N» in fondo: aperto, ogni completato
    // (anche un sottotask, A3) scende in fondo alla sezione della sua radice.
    const real = S.project(p.id);
    const ro = !real || readOnly(real.id);
    const list = real ? S.sections(real.id) : [];
    const o = S.sorted(projKey(p.id), mine.filter((t) => t.status !== 'done'));
    const done = M.doneList(S.tasks().filter((t) => inProject(t, p.id)));
    const doneAll = S.tasks().filter((t) => inProject(t, p.id) && t.status === 'done').length;
    const groups = M.listGroups(list, o, ui.showDone ? done : [], (t) => { const r = S.ancestors(t.id).pop() || t; return r.project_id === p.id ? r.section_id : null; });
    const meta = (t) => ({ project: t.project_id !== p.id });
    const rowsOf = (g, sid) => `<div class="rows" data-sec="${esc(sid)}">${[...g.open, ...g.done].map((t) => rowHtml(t, meta(t))).join('')}</div>`;
    const addTask = (sid, name) => (ro ? '' : `<button type="button" class="secAdd" data-secadd="${esc(sid)}"${name ? ` aria-label="Aggiungi task in ${esc(name)}"` : ''}>${ic('plus')}Aggiungi task</button>`);
    let html = '<div class="list plist">';
    if (!o.length && !list.length) html += emptyHtml('dorme', 'Niente da fare', 'Tocca + per un task: finisce in questo progetto.');
    html += `<section class="psec" data-sec="${NO_SEC}" data-drop="col:${NO_SEC}" aria-label="Senza sezione">${rowsOf(groups[0], NO_SEC)}${list.length ? addTask(NO_SEC) : ''}</section>`;
    for (const g of groups.slice(1)) {
      const x = g.section, shut = S.sectionCollapsed(x.id);
      html += `<section class="psec${shut ? ' shut' : ''}" data-sec="${esc(x.id)}" data-drop="col:${esc(x.id)}" aria-label="${esc(x.name)}">
        <h2 class="secHead"${ro ? '' : ` data-secdrag="${esc(x.id)}"`}><button type="button" class="secTw" data-sectw="${esc(x.id)}" aria-expanded="${!shut}">${ic('right')}<span class="secName">${esc(x.name)}</span><span class="secN">${g.open.length}<span class="sr"> ${g.open.length === 1 ? 'task aperto' : 'task aperti'}</span></span></button>${ro ? '' : `<button type="button" class="secMore" data-secmenu="${esc(x.id)}" aria-label="Menu della sezione ${esc(x.name)}">${ic('menu')}</button>`}</h2>
        ${shut ? '' : rowsOf(g, x.id) + addTask(x.id, x.name)}</section>`;
    }
    const arch = real ? S.archivedSections(real.id).length : 0;
    if (real && (!ro || arch)) html += `<div class="secFoot">${ro ? '' : '<button type="button" class="addCol secNew" data-act="secNew">+ Aggiungi sezione</button>'}${arch ? `<button type="button" class="secAct" data-act="secArchived">Sezioni archiviate · ${arch}</button>` : ''}</div>`;
    if (done.length) {
      html += `<section><h2 class="secTitle muted"><i></i><button data-act="toggleDone" aria-expanded="${ui.showDone}">Fatti · ${doneAll > done.length ? done.length + '+' : done.length} <span class="more">${ui.showDone ? 'Nascondi' : 'Mostra'}</span></button></h2></section>`;
    }
    return html + '</div>';
  }

  // ── Gantt del progetto ──────────────────────────────────────
  // Una riga per task: la barra va dall'inizio alla scadenza, le frecce
  // collegano un task a quelli che lo aspettano (rosse se uno comincia prima
  // che l'altro finisca). Si trascina la barra per spostarla, un bordo per
  // cambiare la durata, il pallino su un altro task per dire che viene dopo.
  const narrowMq = matchMedia('(max-width: 640px)');
  const gDW = () => (ui.gZoom === 'week' ? 12 : narrowMq.matches ? 30 : 36);
  const G_RH = 42;
  const dow = (s) => (M.parseYmd(s).getDay() + 6) % 7;   // lunedì = 0
  function ganttRange(rows) {
    const t0 = M.today();
    let a = PL.add(t0, -7), b = PL.add(t0, ui.gZoom === 'week' ? 120 : 35);
    for (const r of rows) {
      const sp = PL.span(r);
      if (!sp) continue;
      if (sp.start < PL.add(a, 3)) a = PL.add(sp.start, -3);
      if (sp.end > PL.add(b, -7)) b = PL.add(sp.end, 14);
    }
    a = PL.add(a, -dow(a));
    b = PL.add(b, 6 - dow(b));
    if (PL.diff(a, b) > 727) b = PL.add(a, 727);
    return { a, n: PL.diff(a, b) + 1 };
  }
  const shortDate = (s) => { const d = M.parseYmd(s); return `${d.getDate()} ${MESI_B[d.getMonth()]}`; };
  const spanLabel = (sp) => (sp.start === sp.end ? shortDate(sp.end) : `${shortDate(sp.start)} → ${shortDate(sp.end)}`);
  function renderGantt(mine) {
    const rows = mine.filter((t) => ui.gDone || t.status !== 'done');
    const st = (t) => PL.span(t);
    const dated = rows.filter(st).sort((x, y) => st(x).start.localeCompare(st(y).start) || st(x).end.localeCompare(st(y).end) || x.position - y.position);
    const order = [...dated, ...rows.filter((t) => !st(t)).sort(byDue)];
    const doneN = mine.filter((t) => t.status === 'done').length;
    const tools = `<div class="gTools">
      <button class="btn sm" data-act="gToday">Oggi</button>
      <div class="seg mini" role="group" aria-label="Scala"><button data-act="gDay" aria-pressed="${ui.gZoom === 'day'}">Giorni</button><button data-act="gWeek" aria-pressed="${ui.gZoom === 'week'}">Settimane</button></div>
      ${doneN ? `<button class="chip" data-act="gDone" aria-pressed="${ui.gDone}">Fatti · ${doneN}</button>` : ''}
      <span class="gHelp">Trascina una barra per spostarla, un bordo per cambiare la durata, il pallino su un altro task: viene dopo.</span></div>`;
    if (!order.length) return `<div class="gantt">${tools}${emptyHtml('dorme', 'Niente da pianificare', 'Tocca + per un task: compare qui, poi lo trascini sui giorni.')}</div>`;
    const dw = gDW(), { a, n } = ganttRange(order), W = n * dw, H = order.length * G_RH, t0 = M.today();
    const idx = new Map(order.map((t, i) => [t.id, i]));
    // Intestazione: mesi, poi giorni (o settimane).
    let months = '', cells = '';
    for (let i = 0; i < n;) {
      const d = M.parseYmd(PL.add(a, i));
      const left = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() - d.getDate() + 1;
      const k = Math.min(left, n - i);
      months += `<span style="width:${k * dw}px"><b>${k * dw >= 60 ? `${MESI[d.getMonth()]} ${d.getFullYear()}` : k * dw >= 30 ? MESI_B[d.getMonth()] : ''}</b></span>`;
      i += k;
    }
    if (ui.gZoom === 'week') {
      for (let i = 0; i < n; i += 7) { const s0 = PL.add(a, i); cells += `<span class="wk ${s0 <= t0 && t0 <= PL.add(s0, 6) ? 'now' : ''}" style="width:${7 * dw}px">${shortDate(s0)}</span>`; }
    } else {
      for (let i = 0; i < n; i++) { const s0 = PL.add(a, i), d = M.parseYmd(s0); cells += `<span class="${s0 === t0 ? 'now' : ''} ${dow(s0) > 4 ? 'we' : ''}" style="width:${dw}px"><small>${GIORNI_B[d.getDay()].charAt(0)}</small>${d.getDate()}</span>`; }
    }
    const names = order.map((t) => {
      const sp = st(t), done = t.status === 'done';
      const bl = blockedBy(t).length;
      return `<div class="gName ${done ? 'done' : ''} ${bl ? 'blocked' : ''}" data-gname="${t.id}" style="--c:${esc(color(t))}">
        <button class="check" data-toggle="${t.id}" aria-pressed="${done}" aria-label="${done ? 'Segna da fare' : 'Segna come fatto'}: ${esc(t.title)}">${checkSvg}</button>
        <button class="open" data-open="${t.id}"><span class="ttl">${bl ? ic('lock') : ''}<span>${esc(t.title || 'Senza titolo')}</span></span><small class="${isLate(t) ? 'late' : ''}">${sp ? esc(spanLabel(sp)) : 'Senza data'}</small></button></div>`;
    }).join('');
    const bars = order.map((t, i) => {
      const sp = st(t);
      const top = i * G_RH;
      if (!sp) return `<div class="gEmpty" data-gplan="${t.id}" style="top:${top}px;height:${G_RH}px"><span>Clic su un giorno per pianificarlo</span></div>`;
      const x = PL.diff(a, sp.start) * dw, w = (PL.diff(sp.start, sp.end) + 1) * dw;
      const late = t.status !== 'done' && sp.end < t0;
      const bad = PL.deps(t).some((d) => S.task(d) && PL.conflict(S.task(d), t));
      const cls = [t.status, late ? 'late' : '', blockedBy(t).length ? 'blk' : '', bad ? 'bad' : '', w < 90 ? 'out' : ''].join(' ');
      return `<div class="gBar ${cls}" data-gbar="${t.id}" data-open="${t.id}" style="left:${x + 2}px;width:${w - 4}px;top:${top + 8}px;height:${G_RH - 16}px;--c:${esc(color(t))}" title="${esc(t.title)} · ${esc(spanLabel(sp))}">
        <span class="gH l" data-gh="start"></span><span class="gLbl">${esc(t.title || 'Senza titolo')}</span><span class="gH r" data-gh="end"></span><span class="gDot" data-gh="link" title="Trascina su un altro task: viene dopo questo"></span></div>`;
    }).join('');
    // Frecce: dalla fine del task alla partenza di chi lo aspetta.
    let links = '';
    for (const t of order) {
      const b = st(t);
      if (!b) continue;
      for (const did of PL.deps(t)) {
        const d = S.task(did);
        if (!d || !idx.has(did) || !st(d)) continue;
        const sa = st(d), y1 = idx.get(did) * G_RH + G_RH / 2, y2 = idx.get(t.id) * G_RH + G_RH / 2;
        const x1 = (PL.diff(a, sa.end) + 1) * dw - 2, x2 = PL.diff(a, b.start) * dw + 2;
        const yb = y2 > y1 ? y2 - G_RH / 2 : y2 + G_RH / 2;
        const bad = PL.conflict(d, t);
        let path;
        if (x2 - x1 >= 16) path = `M${x1} ${y1}H${x1 + 8}V${y2}H${x2}`;
        else if (!bad) {
          // Comincia il giorno in cui l'altro finisce, o quello dopo: la freccia
          // scende dalla barra e non fa il giro all'indietro.
          const xs = PL.diff(a, sa.start) * dw + 2, xm = Math.max(xs + 8, Math.min(x1 - 8, x2 + 12));
          const down = y2 > y1, edge = G_RH / 2 - 8, from = down ? y1 + edge : y1 - edge;
          path = x2 >= xm + 6 ? `M${xm} ${from}V${y2}H${x2}` : `M${xm} ${from}V${down ? y2 - edge : y2 + edge}`;
        } else path = `M${x1} ${y1}h8V${yb}H${x2 - 10}V${y2}H${x2}`;
        links += `<path class="${bad ? 'bad' : ''}" d="${path}" marker-end="url(#${bad ? 'gArrBad' : 'gArr'})"/>`;
      }
    }
    const ti = PL.diff(a, t0);
    return `<div class="gantt" style="--dw:${dw}px;--rh:${G_RH}px">${tools}
      <div class="gWrap" id="gWrap"><div class="gIn" style="width:calc(var(--nw) + ${W}px)">
        <div class="gHead"><div class="gCorner">${order.length} task</div><div class="gScale" style="width:${W}px"><div class="gMonths">${months}</div><div class="gDays ${ui.gZoom}">${cells}</div></div></div>
        <div class="gBody"><div class="gNames">${names}</div>
          <div class="gLanes ${ui.gZoom}" id="gLanes" data-from="${a}" style="width:${W}px;height:${H}px">
            ${ti >= 0 && ti < n ? `<i class="gNow" style="left:${ti * dw}px;width:${dw}px"></i>` : ''}
            <svg class="gLinks" width="${W}" height="${H}" aria-hidden="true"><defs>
              <marker id="gArr" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker>
              <marker id="gArrBad" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z"/></marker></defs>${links}<line class="gTmp" x1="0" y1="0" x2="0" y2="0" hidden/></svg>
            ${bars}
          </div></div>
      </div></div></div>`;
  }
  // Dopo il disegno: si torna dove si era (o a oggi, la prima volta).
  function paintGantt() {
    const w = $('#gWrap');
    if (!w) return;
    const key = ui.project + ':' + ui.gZoom;
    if (ui.gKey !== key) { ui.gKey = key; ui.gx = null; ui.gy = 0; }
    if (ui.gx == null) gToToday(w); else w.scrollLeft = ui.gx;
    w.scrollTop = ui.gy;
    w.onscroll = () => { ui.gx = w.scrollLeft; ui.gy = w.scrollTop; };
  }
  function gToToday(w = $('#gWrap')) {
    const lanes = $('#gLanes');
    if (!w || !lanes) return;
    w.scrollLeft = Math.max(0, PL.diff(lanes.dataset.from, M.today()) * gDW() - gDW() * (ui.gZoom === 'week' ? 14 : 3));
    ui.gx = w.scrollLeft;
  }
  // Sposta senza il messaggio automatico: chi chiama dice tutto in un messaggio.
  let shiftMute = false, lastShift = null;
  // gone: non si vede più. Si dice a fine gesto: il pannello da cui si salvava è chiuso
  // (dentro, il messaggio sparirebbe con lui), e il suo «salvato» non resta a schermo.
  S.onDenied((gone) => (gone ? queueMicrotask(() => toast('Non hai più accesso a questo elemento: la modifica non è stata salvata'))
    : toast('Progetto condiviso in sola lettura: non puoi modificarlo')));
  // Il task o l'evento aperto intanto è stato eliminato, non si vede più o è in sola
  // lettura: si dice, e chi chiama si ferma senza annunciare un salvataggio.
  function intoccabile(row) {
    const via = !row || row.deleted;
    if (!via && !readOnly(row.project_id)) return false;
    toast(via ? 'Questo elemento non c\'è più, o non hai più accesso: non è stato cambiato nulla' : 'Progetto condiviso in sola lettura: non puoi modificarlo');
    return true;
  }
  S.onShift((moved, before, origin) => {
    lastShift = { moved, before, origin };
    if (shiftMute) return;
    setTimeout(() => toast(moved.length === 1 ? 'Spostato anche 1 task che dipende' : `Spostati anche ${moved.length} task che dipendono`, 'Annulla', () => {
      S.saveTask(origin);
      for (const b of before) S.saveTask(b);
    }), 0);
  });
  function quietly(fn) {
    shiftMute = true; lastShift = null;
    try { fn(); } finally { shiftMute = false; }
    return lastShift;
  }
  function gCommit(id, mode, k) {
    const t = S.task(id), sp = t && PL.span(t);
    if (!sp || !k) return;
    let a = sp.start, b = sp.end;
    if (mode === 'move') { a = PL.add(a, k); b = PL.add(b, k); }
    else if (mode === 'end') { b = PL.add(b, k); if (b < a) b = a; }
    else if (mode === 'start') { a = PL.add(a, k); if (a > b) a = b; }
    const prev = { id, start_date: t.start_date || null, due_date: t.due_date || null };
    const sh = quietly(() => S.saveTask({ id, due_date: b, start_date: a < b ? a : null }));
    buzz(10);
    const n = sh ? sh.moved.length : 0;
    toast(`${t.title}: ${spanLabel({ start: a, end: b })}${n ? ` · ${n === 1 ? 'spostato anche 1 task dopo' : `spostati anche ${n} task dopo`}` : ''}`, 'Annulla', () => {
      S.saveTask(prev);
      if (sh) for (const x of sh.before) S.saveTask(x);
    });
  }
  function gEnd() {
    clearTimeout(gd.timer);
    if (gd.el) { gd.el.classList.remove('gDrag'); gd.el.querySelector('.gTip')?.remove(); }
    const tmp = $('.gTmp');
    if (tmp) tmp.setAttribute('hidden', '');
    $('.gTarget')?.classList.remove('gTarget');
    const was = gd.on;
    if (was) scorriAlBordo();
    Object.assign(gd, { el: null, on: false });
    if (was && renderLater) render();
  }
  function gStart() {
    clearTimeout(gd.timer);
    if (!gd.el) return;
    gd.on = true;
    gd.el.classList.add('gDrag');
    buzz(14);
    if (gd.mode !== 'link') { const tip = document.createElement('span'); tip.className = 'gTip'; gd.el.appendChild(tip); }
  }
  function gMove(x, y) {
    const w = $('#gWrap'), lanes = $('#gLanes');
    if (!w || !lanes || !gd.el) return;
    const r = w.getBoundingClientRect();
    // I giorni cominciano dopo la colonna dei nomi e sotto la riga delle date, che restano ferme.
    scorriAlBordo([[w, spinta('x', x, r.left + (narrowMq.matches ? 128 : 220) * zoom(), r.right, 40), spinta('y', y, r.top + 30 * zoom(), r.bottom, 30)]], () => { if (gd.on) gMove(x, y); });
    const dw = gDW();
    if (gd.mode === 'link') {
      const lr = lanes.getBoundingClientRect();
      const tmp = $('.gTmp');
      tmp.removeAttribute('hidden');
      tmp.setAttribute('x1', gd.el.offsetLeft + gd.el.offsetWidth);
      tmp.setAttribute('y1', gd.el.offsetTop + gd.el.offsetHeight / 2);
      tmp.setAttribute('x2', (x - lr.left) / zoom());
      tmp.setAttribute('y2', (y - lr.top) / zoom());
      const over = document.elementFromPoint(x, y)?.closest('[data-gbar], [data-gname], [data-gplan]');
      const id = over && (over.dataset.gbar || over.dataset.gname || over.dataset.gplan);
      const bar = id && id !== gd.id ? $(`[data-gbar="${CSS.escape(id)}"], [data-gplan="${CSS.escape(id)}"]`) : null;
      if (bar !== $('.gTarget')) { $('.gTarget')?.classList.remove('gTarget'); bar?.classList.add('gTarget'); if (bar) buzz(5); }
      return;
    }
    const days = PL.diff(gd.span.start, gd.span.end) + 1;
    let k = Math.round(((x - gd.x) / zoom() + (w.scrollLeft - gd.sl)) / dw);
    if (gd.mode === 'end') k = Math.max(k, 1 - days);
    if (gd.mode === 'start') k = Math.min(k, days - 1);
    if (k !== gd.k) buzz(4);
    gd.k = k;
    const el = gd.el;
    if (gd.mode === 'move') el.style.left = gd.left + k * dw + 'px';
    if (gd.mode === 'end') el.style.width = gd.width + k * dw + 'px';
    if (gd.mode === 'start') { el.style.left = gd.left + k * dw + 'px'; el.style.width = gd.width - k * dw + 'px'; }
    const s0 = gd.mode === 'end' ? gd.span.start : PL.add(gd.span.start, k);
    const e0 = gd.mode === 'start' ? gd.span.end : PL.add(gd.span.end, k);
    const tip = el.querySelector('.gTip');
    if (tip) tip.textContent = spanLabel({ start: s0, end: e0 });
  }
  document.addEventListener('pointerdown', (e) => {
    const bar = e.target.closest('.gBar');
    if (!bar || !e.isPrimary || e.button > 0 || selOn()) return;
    const t = S.task(bar.dataset.gbar), sp = t && PL.span(t);
    if (!sp) return;
    const h = e.target.closest('[data-gh]');
    Object.assign(gd, { el: bar, id: t.id, mode: h ? h.dataset.gh : 'move', x: e.clientX, y: e.clientY, on: false, k: 0, pt: e.pointerType,
      left: bar.offsetLeft, width: bar.offsetWidth, span: sp, sl: $('#gWrap').scrollLeft, timer: null });
    if (e.pointerType !== 'mouse') gd.timer = setTimeout(gStart, 300);
  });
  document.addEventListener('pointermove', (e) => {
    if (!gd.el || !e.isPrimary) return;
    if (!gd.on) {
      const m = Math.hypot(e.clientX - gd.x, e.clientY - gd.y);
      if (gd.pt === 'mouse' && m > 4) gStart();
      else if (gd.pt !== 'mouse' && m > 10) { clearTimeout(gd.timer); gd.el = null; }
      if (!gd.on) return;
    }
    gMove(e.clientX, e.clientY);
  });
  document.addEventListener('touchmove', (e) => { if (gd.on) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('.gBar') && e.pointerType !== 'mouse') e.preventDefault(); });
  document.addEventListener('pointerup', (e) => {
    if (!gd.el || !e.isPrimary) return;
    const { id, mode, k, on } = gd;
    const over = on && mode === 'link' ? document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-gbar], [data-gname], [data-gplan]') : null;
    gEnd();
    if (!on) return;
    drag.justDropped = true;
    setTimeout(() => { drag.justDropped = false; }, 80);
    if (mode === 'link') {
      const to = over && (over.dataset.gbar || over.dataset.gname || over.dataset.gplan);
      if (to && to !== id) addDep(to, id);
      return;
    }
    gCommit(id, mode, k);
  });
  document.addEventListener('pointercancel', (e) => { if (gd.el && e.isPrimary) gEnd(); });
  // Task senza data: un clic sul giorno lo pianifica.
  document.addEventListener('click', (e) => {
    const lane = e.target.closest('[data-gplan]');
    if (!lane || drag.justDropped) return;
    const lanes = $('#gLanes'), t = S.task(lane.dataset.gplan);
    if (!lanes || !t) return;
    const i = Math.floor((e.clientX - lanes.getBoundingClientRect().left) / zoom() / gDW());
    const day = PL.add(lanes.dataset.from, Math.max(0, i));
    const prev = { id: t.id, due_date: t.due_date || null, start_date: t.start_date || null };
    S.saveTask({ id: t.id, due_date: day });
    buzz(10);
    toast(`${t.title}: ${relDate(day).toLowerCase()}`, 'Annulla', () => S.saveTask(prev));
  });

  // ── PC largo: header di AUROR, progetti a sinistra, calendario a destra ──
  // Da 1280 px: in alto l'header flottante di AUROR (segno, nome, pagina,
  // sezioni, comandi); sotto tre colonne: progetti, elenco, mese con i task
  // di ogni giorno. Si trascinano i task su un giorno, su «Senza data» o su
  // un progetto.
  const deskMq = matchMedia('(min-width: 1280px)');
  const desk = () => deskMq.matches;
  // Nell'app sotto i 1280px: barra Oggi · Prossimi · Sveglie · Naviga, e i
  // task senza progetto si chiamano «In arrivo» (#92, T6 #44).
  const appNav = () => S.isApp && !desk();
  // Il nome dei task senza progetto: nell'app «In arrivo», fuori il testo
  // che ogni punto usava già (Senza progetto, Nessun progetto, nessuno…).
  const noProjectName = (fuori) => (appNav() ? 'In arrivo' : fuori);
  // Avviso dopo aver spostato un task: «In ‹progetto›». Verso nessun progetto
  // nell'app «Spostato in In arrivo» (non «In In arrivo»), fuori il testo di oggi.
  const movedTo = (p, fuori) => (p ? `In ${p.name}` : appNav() ? 'Spostato in In arrivo' : fuori);
  // Da dove si torna indietro da un progetto o da una lista di Naviga.
  const parentTab = () => (ui.tab === 'filtro' ? 'filtri' : appNav() ? 'naviga' : 'progetti');
  // Barra personalizzata nell'app (#94, T12 #80): pulsanti e posizione del +
  // da raptor.navbar, sempre letti con RaptorBarra. Fuori dall'app resta la
  // barra scritta in index.html.
  const RB = window.RaptorBarra;
  const TABS_WEB = $('.tabs').innerHTML;
  let navbar = RB.barra(localStorage.getItem('raptor.navbar'));
  let tabsKey = '';
  const NAV_BTN = {
    oggi: 'data-tab="oggi"', prossimi: 'data-tab="prossimi"', sveglie: 'data-tab="sveglie"', inarrivo: 'data-act="inbox"',
    cerca: 'data-act="search"', filtri: 'data-tab="filtri" aria-label="Filtri ed etichette"', naviga: 'data-tab="naviga"',
  };
  const NAV_N = { oggi: 'nOggi', prossimi: 'nProssimi', sveglie: 'nSveglie', inarrivo: 'nInArrivo' };
  function paintTabs() {
    const key = appNav() ? JSON.stringify(navbar) : '';
    if (key === tabsKey) return;
    tabsKey = key;
    const nav = $('.tabs'), fab = $('.fab');
    if (!key) { nav.innerHTML = TABS_WEB; nav.style.removeProperty('--nb'); delete fab.dataset.piu; return; }
    nav.innerHTML = navbar.pulsanti.map((p) => `<button ${NAV_BTN[p]} data-nav="${p}"><span class="bar"></span><span class="lbl">${p === 'filtri' ? 'Filtri' : RB.NOMI[p]}</span>${NAV_N[p] ? `<span class="n" id="${NAV_N[p]}"></span>` : ''}${p === 'naviga' ? '<span class="dot" id="navDot" hidden><span class="sr">, Impostazioni da controllare</span></span>' : ''}</button>`).join('');
    nav.style.setProperty('--nb', navbar.pulsanti.length);
    fab.dataset.piu = navbar.piu;
  }
  // Il pulsante acceso segue la scheda; nell'app In arrivo, Cerca e Filtri
  // ed etichette si accendono se sono nella barra, altrimenti vale Naviga.
  function paintNavCur() {
    const has = (p) => navbar.pulsanti.includes(p);
    const cur = !appNav() ? (ui.tab === 'progetto' ? 'progetti' : ui.tab)
      : has('cerca') && $('#searchBox').classList.contains('on') ? 'cerca'
      : has('inarrivo') && ui.tab === 'progetto' && ui.project === inboxKey() ? 'inarrivo'
      : has('filtri') && ['filtri', 'filtro'].includes(ui.tab) ? 'filtri'
      : ['progetti', 'progetto', 'filtri', 'filtro'].includes(ui.tab) ? 'naviga' : ui.tab;
    for (const b of $$('.tabs button')) b.setAttribute('aria-current', (b.dataset.nav || b.dataset.tab) === cur ? 'page' : 'false');
  }
  function renderRail() {
    const d = today(), t0 = M.today();
    const navTab = ui.tab === 'progetto' ? 'progetti' : ui.tab;
    const item = (tab, label, n) => `<button data-tab="${tab}" aria-current="${navTab === tab ? 'page' : 'false'}">${label}${n ? `<span class="n">${n}</span>` : ''}</button>`;
    // Dentro un progetto la barra porta le sue viste; si torna indietro dal
    // segno, da Esc o dalla colonna dei progetti.
    $('#deskNav').innerHTML = (ui.tab === 'progetto'
      ? [['kanban', 'Kanban'], ['list', 'Elenco'], ['gantt', 'Gantt'], ['calendar', 'Calendario']].map(([v, l]) => `<button data-projview="${v}" aria-current="${ui.projView === v ? 'page' : 'false'}">${l}</button>`).join('')
      : item('oggi', 'Oggi', d.late.length + d.todayAll.length)
        + item('prossimi', 'Prossimi', open().filter((t) => t.due_date && t.due_date > t0).length)
        + item('progetti', 'Progetti', 0) + item('filtri', 'Filtri ed etichette', 0)) + sortBtn('dsSort');
    const proj = ui.tab === 'progetto' && projectList().find((p) => p.id === ui.project);
    $('#deskPage').textContent = proj ? proj.name : ({ oggi: 'Oggi', prossimi: 'Prossimi', progetti: 'Progetti', filtri: 'Filtri ed etichette', filtro: filtroName() })[ui.tab] || '';
    // Dentro un progetto, accanto al nome: preferito e menu del progetto.
    $('#deskPageAct').innerHTML = proj && proj.id !== 'none' && !M.isInbox(proj)
      ? `<button class="hIco ${isFav(proj.id) ? 'on' : ''}" data-pfav="${esc(proj.id)}" aria-pressed="${isFav(proj.id)}" title="${isFav(proj.id) ? 'Togli dai preferiti' : 'Aggiungi ai preferiti'}" aria-label="Preferito">${ic(isFav(proj.id) ? 'starF' : 'star')}</button><button class="hIco" data-pmore="${esc(proj.id)}" title="Menu del progetto" aria-label="Menu del progetto">${ic('menu')}</button>` : '';
    // Barra dei progetti: In arrivo, preferiti, l'albero (i sottoprogetti
    // si chiudono con la freccia), archiviati e cestino. Ogni progetto si
    // trascina (ordine o dentro un altro), con il tasto destro ha il suo menu.
    const projItem = (p, depth, fav) => {
      const n = open().filter((t) => inProject(t, p.id) && !isSub(t)).length;
      const on = ui.tab === 'progetto' && ui.project === p.id && !fav;
      const kids = !fav && hasKids(p.id);
      const closed = isClosed(p.id);
      const shared = (p.people?.length || 0) > 1;
      return `<button class="railItem proj" data-proj="${esc(p.id)}" data-drop="proj:${esc(p.id)}" ${fav ? '' : `data-pdrag="${esc(p.id)}" data-preo="${esc(p.id)}"`} aria-current="${on ? 'page' : 'false'}" style="--d:${fav ? 0 : depth}">`
        + (fav ? '' : `<span class="ptw" ${kids ? `data-ptw="${esc(p.id)}" role="button" aria-expanded="${!closed}" aria-label="${closed ? 'Mostra' : 'Nascondi'} i sottoprogetti"` : 'aria-hidden="true"'}>${kids ? ic(closed ? 'right' : 'down') : ''}</span>`)
        + `<i class="pdot" style="background:${esc(p.color)}"></i><span class="nm">${esc(p.name)}</span>${shared ? ic('people', 'psh') : ''}<span class="n">${n || ''}</span>`
        + `<span class="pmore" data-pmore="${esc(p.id)}" role="button" aria-label="Menu di ${esc(p.name)}">${ic('menu')}</span></button>`;
    };
    const tree = projTree(), box = S.inbox();
    const live = new Set(tree.map((x) => x.p.id));
    const favs = S.prefs().fav.filter((id) => live.has(id)).map((id) => S.project(id));
    const loose = open().filter((t) => !S.project(t.project_id) && !isSub(t)).length;
    const nArch = S.archivedRoots().length;
    const nTrash = S.trashedRoots().length;
    $('#rail').innerHTML = (box ? `<button class="railItem proj inbox" data-proj="${esc(box.id)}" data-drop="proj:${esc(box.id)}" aria-current="${ui.tab === 'progetto' && ui.project === box.id ? 'page' : 'false'}">${ic('inbox')}<span class="nm">${esc(box.name)}</span><span class="n">${open().filter((t) => t.project_id === box.id && !isSub(t)).length || ''}</span></button>` : '') + (loose ? `<button class="railItem proj inbox" data-proj="none" data-drop="proj:" aria-current="${ui.tab === 'progetto' && ui.project === 'none' ? 'page' : 'false'}">${ic('inbox')}<span class="nm">Senza progetto</span><span class="n">${loose}</span></button>` : '')
      + (favs.length ? `<div class="railSec"><span>Preferiti</span></div><div class="railProj">${favs.map((p) => projItem(p, 0, true)).join('')}</div>` : '')
      + `<div class="railSec"><span>Progetti</span><button class="railAdd" data-act="newProject" aria-label="Nuovo progetto" title="Nuovo progetto">${ic('plus')}</button></div>
      <div class="railProj">${tree.filter((x) => !underClosed(x.p)).map((x) => projItem(x.p, x.depth, false)).join('') || '<p class="railHint">Nessun progetto</p>'}</div>`
      + (nArch || nTrash ? `<div class="railMore">${nArch ? `<button data-act="archive">${ic('archive')}Archiviati · ${nArch}</button>` : ''}${nTrash ? `<button data-act="trash">${ic('trash')}Cestino · ${nTrash}</button>` : ''}</div>` : '')
      + `
      <div class="railSec"><span>Sveglie</span><button class="railAdd" data-act="newAlarm" aria-label="Nuova sveglia">${ic('plus')}</button></div>
      <div class="railAlarms">${S.alarms().map((a) => { const at = M.nextAlarm(a); return `<button class="railItem alarm ${at ? '' : 'off'}" data-open-alarm="${esc(a.id)}" title="${esc(at ? 'Suona ' + inLabel(at) : 'Spenta')}"><b>${esc(a.time)}</b><span>${esc(a.label || M.daysLabel(a.days))}</span></button>`; }).join('') || '<p class="railHint">Nessuna sveglia</p>'}</div>
      <div class="railDay"><div class="kick"><i class="amber"></i>${esc(cap(longDate(t0)))}</div>
        ${d.late.length + d.todayAll.length ? residentHtml() : ''}<button class="progress" data-act="stats" aria-label="${d.done.length} di ${d.total} fatti oggi: apri la tua settimana">${fattiHtml(d)}</button></div>`;
  }
  let paneMax = 3;
  function renderPane() {
    const now = new Date();
    const { y, m } = ui.pane || { y: now.getFullYear(), m: now.getMonth() };
    const lead = (new Date(y, m, 1).getDay() + 6) % 7;
    const weeks = Math.ceil((lead + new Date(y, m + 1, 0).getDate()) / 7);
    const t0 = M.today();
    // Quanti task stanno in una casella: dipende dall'altezza della finestra.
    paneMax = Math.max(1, Math.floor(((window.innerHeight - 250) / weeks - 30) / 22));
    const byDay = new Map();
    for (const t of (hourOn() ? hourTasks() : S.tasks())) {
      if (!t.due_date || !listed(t)) continue;
      const a = byDay.get(t.due_date) || [];
      a.push(t);
      byDay.set(t.due_date, a);
    }
    // Scadenze (entro quando) dei task aperti, nel loro giorno.
    const dlByDay = new Map();
    for (const t of (hourOn() ? hourTasks() : open())) {
      if (t.status === 'done' || !t.deadline || t.deadline === t.due_date) continue;
      dlByDay.set(t.deadline, [...(dlByDay.get(t.deadline) || []), t]);
    }
    // Sveglie accese, da oggi in poi: nel giorno in cui suonano.
    const alarms = S.alarms().filter((a) => a.enabled && /^\d\d:\d\d$/.test(a.time || '')).sort((a, b) => a.time.localeCompare(b.time));
    const alarmsOn = (s) => s < t0 ? [] : alarms.filter((a) => M.alarmOn(a, s));
    let cells = '';
    for (let i = 0; i < weeks * 7; i++) {
      const d = new Date(y, m, 1 - lead + i), s = M.ymd(d);
      const als = alarmsOn(s);
      const evs = hourOn() && (ui.tab === 'progetto' || ui.tab === 'filtro') ? eventsOn(s).filter(({ e }) => ui.tab === 'progetto' && inProject(e, ui.project)) : eventsOn(s);
      const all = (byDay.get(s) || []).sort((a, b) => (a.status === 'done') - (b.status === 'done') || byDue(a, b));
      const dls = dlByDay.get(s) || [];
      const total = als.length + evs.length + all.length + dls.length;
      const cut = total > paneMax ? paneMax - 1 : paneMax;
      const alCut = Math.min(als.length, cut);
      const evCut = Math.min(evs.length, cut - alCut);
      const alHtml = als.slice(0, alCut).map((a) => `<button class="cpTask cpAl" data-open-alarm="${esc(a.id)}" data-al-day="${s}" title="${esc('Sveglia ' + a.time + (a.label ? ' · ' + a.label : ''))}">${ic('alarm')}<span class="tm">${esc(a.time)}</span>${esc(a.label || 'Sveglia')}</button>`).join('');
      const evHtml = evs.slice(0, evCut).map(({ e, o }) => `<button class="cpTask cpEv ${inkOn(evColor(e))} ${evState(e)} ${o.first ? '' : 'cont'} ${o.last ? '' : 'more'} ${d.getDay() === 1 ? 'wk' : ''}" data-open-ev="${esc(e.id)}" data-ev-day="${esc(o.start)}" style="--c:${esc(evColor(e))}" title="${esc((e.title || 'Evento') + ' · ' + evWhen(e, o) + (e.location ? ' · ' + e.location : ''))}">${ic('cal')}${e.start_time && o.first ? `<span class="tm">${esc(e.start_time)}</span>` : ''}${esc(e.title || 'Evento')}</button>`).join('');
      const cls = ['cpCell', d.getMonth() !== m && 'out', s === t0 && 'today', s < t0 && 'past', d.getDay() % 6 === 0 && 'we', ui.tab === 'prossimi' && ui.sel === s && 'sel'].filter(Boolean).join(' ');
      cells += `<div class="${cls}" data-drop="date:${s}">
        <div class="cpTop"><button class="cpNum" data-goday="${s}" aria-label="${esc(cap(longDate(s)))}">${d.getDate()}</button><button class="cpAdd" data-new-date="${s}" aria-label="Nuovo task ${esc(longDate(s))}">${ic('plus')}</button></div>
        ${alHtml}${evHtml}${all.slice(0, cut - alCut - evCut).map((t) => `<button class="cpTask ${inkOn(color(t))} ${t.status === 'done' ? 'done' : ''} ${isLate(t) ? 'late' : ''}" data-open="${t.id}" data-drag="${t.id}" style="--c:${esc(color(t))}" title="${esc(t.title)}">${ic('check')}${(t.due_time || t.duration) ? `<span class="tm">${esc(M.taskTimeLabel(t) || M.durationLabel(t))}</span>` : ''}${esc(t.title || 'Senza titolo')}</button>`).join('')}${dls.slice(0, Math.max(0, cut - alCut - evCut - all.length)).map((t) => `<button class="cpTask ${dlState(t) === 'late' ? 'late' : inkOn(color(t))}" data-open="${t.id}" style="--c:${esc(color(t))}" title="${esc('Scadenza: ' + t.title)}">${ic('flag')}Entro: ${esc(t.title || 'Senza titolo')}</button>`).join('')}
        ${total > cut ? `<button class="cpMore" data-goday="${s}">+${total - cut} altri</button>` : ''}
      </div>`;
    }
    const nodate = (hourOn() ? hourTasks() : open()).filter((t) => !t.due_date && !isSub(t) && t.status !== 'done').sort(byDue);
    $('#deskCal').innerHTML = `<b>${MESI[m]} <span>${y}</span></b><button class="hBtn" data-act="panePrev" aria-label="Mese precedente" title="Mese precedente">${ic('left')}</button><button class="hTxt" data-act="paneToday">Oggi</button><button class="hBtn" data-act="paneNext" aria-label="Mese successivo" title="Mese successivo">${ic('right')}</button>`;
    $('#calPane').innerHTML = `
      <div class="cpDays" aria-hidden="true"><span>Lun</span><span>Mar</span><span>Mer</span><span>Gio</span><span>Ven</span><span>Sab</span><span>Dom</span></div>
      <div class="cpGrid" style="grid-template-rows: repeat(${weeks}, minmax(0, 1fr))">${cells}</div>
      <div class="cpTray" data-drop="date:"><div class="cpTrayHead">Senza data · ${nodate.length}<small>trascina su un giorno per pianificare</small></div>
        <div class="cpTrayList">${nodate.slice(0, 24).map((t) => `<button class="cpTask ${inkOn(color(t))}" data-open="${t.id}" ${hourOn() && !readOnly(t.project_id) ? `data-hour-item="${esc(t.id)}" data-hour-kind="task"` : 'data-drag="' + esc(t.id) + '"'} style="--c:${esc(color(t))}" title="${esc(t.title)}">${ic('check')}${esc(t.title || 'Senza titolo')}</button>`).join('') || '<span class="railHint">Tutto ha una data</span>'}</div></div>`;
  }
  let paneTimer = null;
  window.addEventListener('resize', () => { clearTimeout(paneTimer); paneTimer = setTimeout(() => { if (desk()) renderPane(); }, 150); });

  // ── Ricerca ─────────────────────────────────────────────────
  const F = window.RaptorFiltri;
  const fold = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const compiledFilter = (query, strict) => F.compile(query, { projects: S.projects(), sections: S.allSections(), me: S.me(), reminders: S.myReminders }, strict);
  const hitsFor = (test) => S.tasks().filter(test).sort((a, b) => (a.status === 'done') - (b.status === 'done') || byDue(a, b));
  function renderSearch(query = compiledFilter(ui.q), title = 'Risultati', empty = emptyHtml('frena', 'Nessun task trovato', 'Prova con un’altra parola o togli un filtro.')) {
    // Cercando un testo i completati non si vedono: si aprono con il pulsante.
    if (query.literal) {
      const hits = hitsFor(query.predicate), done = hits.filter((t) => t.status === 'done');
      // Anche gli eventi, con il giorno: prima i prossimi.
      const found = ui.q ? M.findEvents(S.events(), ui.q).slice(0, 60) : [];
      const evs = found.length ? `<section><h2 class="secTitle"><i class="ev"></i>Eventi</h2><div class="rows">${found.map(({ e, start }) => eventRowHtml({ e, o: M.occursOn(e, start) || { date: start, start, first: true, last: true }, dated: true })).join('')}</div></section>` : '';
      return `<div class="list">${section(title, hits.filter((t) => t.status !== 'done')) || (evs || (ui.qDone && done.length) ? '' : empty)}${evs}
        ${!done.length ? '' : ui.qDone ? section('Completati', done) : '<button class="addCol" data-act="searchDone">Cerca nei completati</button>'}</div>`;
    }
    return `<div class="list">${query.groups.map((test, i) => section(query.groups.length > 1 ? `${title} ${i + 1}` : title, hitsFor(test))).join('') || empty}</div>`;
  }

  const QUICK = [['scaduta', 'In ritardo'], ['oggi', 'Oggi'], ['7 giorni', 'Settimana'], ['p1', 'Priorità alta'], ['nessuna data', 'Senza data'], ['in corso', 'In corso'], ['ricorrente', 'Ricorrenti'], ['fatti', 'Fatti']];
  // Naviga dell'app (#92): le voci, «Filtri ed etichette» e la lista di un
  // filtro. Le liste riusano i filtri della ricerca; un'etichetta si confronta
  // intera, anche con gli spazi.
  const NAV_FILTERS = [...QUICK.filter(([k]) => k !== 'oggi'), ['assegnata a: me', 'Assegnati a me']];
  const navItem = (icon, label, attrs, n = '') => `<button class="navItem" ${attrs}>${icon}<span class="grow">${esc(label)}</span>${n !== '' ? `<span class="n">${n}</span>` : ''}</button>`;
  function renderNaviga() {
    const inbox = open().filter((t) => inProject(t, inboxKey()) && !isSub(t)).length;
    const nArch = S.archivedRoots().length, nTrash = S.trashedRoots().length;
    const favs = S.prefs().fav.map((id) => S.project(id)).filter(Boolean).map((p) => navItem(`<i class="pdot" style="background:${esc(p.color)}"></i>`, p.name, `data-proj="${esc(p.id)}"`, open().filter((t) => inProject(t, p.id) && !isSub(t)).length)).join('');
    const projs = projTree().map(({ p, depth }) => navItem(`<i class="pdot" style="background:${esc(p.color)}"></i>`, p.name,
      `data-proj="${esc(p.id)}" style="--d:${depth}"`, open().filter((t) => inProject(t, p.id) && !isSub(t)).length)).join('');
    return `<div class="list navPage">
      <div class="navGroup">${navItem(ic('search'), 'Cerca', 'data-act="search"')}${navItem(ic('inbox'), 'In arrivo', 'data-act="inbox"', inbox)}${navItem(ic('clock'), 'Sveglie', 'data-tab="sveglie"')}${navItem(ic('tag'), 'Filtri ed etichette', 'data-act="navFilters"')}</div>
      <section><h2 class="secTitle"><i></i>Report</h2><div class="navGroup">${navItem(ic('chart'), 'La tua settimana', 'data-act="stats"')}${navItem(ic('clock'), 'Registro attività', 'data-act="activity"')}${navItem(ic('people'), 'Carico di lavoro', 'data-act="workloadAll"')}</div></section>
      ${favs ? `<section><h2 class="secTitle amber"><i></i>Preferiti</h2><div class="navGroup">${favs}</div></section>` : ''}
      <section><h2 class="secTitle"><i></i>I miei progetti</h2><div class="navGroup">${projs || '<p class="hint">Nessun progetto</p>'}</div>
        <div class="projAdd"><button class="addCol" data-act="newProject">${ic('plus')}Nuovo progetto</button><button class="addCol" data-act="templates">${ic('copy')}Da un modello</button></div></section>
      ${nArch || nTrash ? `<div class="navGroup">${nArch ? navItem(ic('archive'), 'Progetti archiviati', 'data-act="archive"', nArch) : ''}${nTrash ? navItem(ic('trash'), 'Cestino dei progetti', 'data-act="trash"', nTrash) : ''}</div>` : ''}
      <div class="navGroup">${navItem(ic('copy'), 'Modelli', 'data-act="templates"')}${navItem(ic('notes'), 'Guida', 'data-act="guide"')}${navItem(ic('hand'), 'Gesti e scorciatoie', 'data-act="tips"')}</div></div>`;
  }
  const currentFilter = () => ui.savedFilter ? S.filter(ui.savedFilter) : null;
  const filterView = () => localStorage.getItem('raptor.filterView.' + (ui.savedFilter || 'quick')) || 'list';
  function renderFiltri() {
    const labels = allLabels().map((l) => navItem(`<i class="pdot" style="background:${esc(labelColor(l))};border-radius:50%"></i>`, l, `data-act="filtro" data-k="${esc('%' + F.escape(l))}"`)).join('');
    const saved = S.filters().slice().sort((a, b) => b.favorite - a.favorite || a.position - b.position).map((f) =>
      `<div class="filterRow">${navItem(`<i class="pdot" style="background:${esc(f.color)}"></i>`, f.name, `data-act="openFilter" data-k="${esc(f.id)}"`)}
      <button class="iconBtn" data-act="editFilter" data-k="${esc(f.id)}" aria-label="Modifica ${esc(f.name)}">${ic('edit')}</button></div>`).join('');
    return `<div class="list navPage">
      <section><h2 class="secTitle"><i></i>Filtri salvati</h2><div class="navGroup">${saved}${navItem(ic('plus'), 'Nuovo filtro', 'data-act="newFilter"')}</div></section>
      <section><h2 class="secTitle"><i></i>Filtri rapidi</h2><div class="navGroup">${NAV_FILTERS.map(([k, l]) => navItem(ic('flag'), l, `data-act="filtro" data-k="${esc(k)}"`)).join('')}</div></section>
      <section><h2 class="secTitle"><i></i>Etichette</h2><div class="navGroup">${labels || '<p class="hint">Nessuna etichetta: si aggiungono nel task.</p>'}</div></section></div>`;
  }
  const filtroName = () => currentFilter()?.name || (ui.filter?.startsWith('%') ? ui.filter.slice(1).replace(/\\(.)/g, '$1') : NAV_FILTERS.find(([k]) => k === ui.filter)?.[1] || '');
  const filtroCompiled = () => compiledFilter(currentFilter()?.query || ui.filter || 'mostra tutto');
  function filterViews() {
    const split = [['list', 'Elenco'], ['board', 'Bacheca'], ['calendar', 'Calendario']];
    return `<div class="seg mini" role="group" aria-label="Vista">${split.map(([key, label]) => `<button data-act="filterView" data-k="${key}" aria-pressed="${filterView() === key}">${label}</button>`).join('')}</div>`;
  }
  function renderFiltro() {
    const query = filtroCompiled();
    if (filterView() === 'board') {
      // Una colonna per ogni parte della query divisa da virgole.
      return `<div class="board filterBoard">${query.groups.map((test, i) => {
        const cards = hitsFor(test), title = query.groups.length > 1 ? query.clauses[i] : filtroName() || 'Task';
        return `<section class="col" aria-label="${esc(title)}"><div class="colHead"><h2><span class="cn">${esc(title)}</span></h2><span class="count">${cards.length}</span></div>
          ${cards.map((t) => `<button type="button" class="card ${t.status === 'done' ? 'done' : ''} ${blockedCls(t)}" data-open="${esc(t.id)}"><span class="ttl">${esc(t.title || 'Senza titolo')}</span>${metaHtml(t, { project: true })}</button>`).join('')}</section>`;
      }).join('')}</div>`;
    }
    return renderSearch(query, 'Task', emptyHtml('aspetta', 'Niente qui', 'Quando un task corrisponde a questa lista, compare qui.'));
  }
  function editFilter(filter = null, query = '') {
    const body = $('#sideBody');
    body.innerHTML = head(filter ? 'Modifica filtro' : 'Nuovo filtro') + `<form class="setList">
      <label class="field"><span>Nome</span><input class="inp" name="name" required maxlength="120" value="${esc(filter?.name || '')}"></label>
      <label class="field"><span>Query</span><textarea class="inp" name="query" rows="2" required maxlength="1000" placeholder="Es. scaduta &amp; %casa">${esc(filter?.query || query)}</textarea></label>
      <div class="field"><span>Colore</span><div id="fltColore"></div></div>
      <label class="field"><span>Descrizione</span><textarea class="inp" name="description" rows="2" maxlength="1000">${esc(filter?.description || '')}</textarea></label>
      <button type="button" class="tglRow" data-flt-fav aria-pressed="${!!filter?.favorite}"><span class="txt"><b>Preferito</b><small>In cima ai filtri salvati</small></span><span class="switch" aria-hidden="true"></span></button>
      ${filter ? `<label class="field"><span>Ordine</span><input class="inp" name="position" type="number" step="any" value="${filter.position}"></label>` : ''}
      <p class="hint warn" role="alert" hidden></p>
      <button class="btn primary" type="submit">Salva filtro</button>
      ${filter ? '<button class="btn danger" type="button" data-delete-filter>Elimina filtro</button>' : ''}</form>`;
    const form = $('form', body);
    let colore = String(filter?.color || SWATCHES[0]).toLowerCase();
    const colori = (c) => { colore = c; $('#fltColore', body).innerHTML = swatchesHtml(c); };
    colori(colore);
    // I gestori di #sideBody restano da un pannello all'altro: qui i suoi.
    body.oninput = null;
    body.onchange = (e) => { if (e.target.matches('[data-swother]')) colori(e.target.value.toLowerCase()); };
    body.onclick = (e) => {
      const b = e.target.closest('[data-sw], [data-flt-fav]');
      if (b?.dataset.sw) { colori(b.dataset.sw); $(`[data-sw="${b.dataset.sw}"]`, body).focus(); } else if (b) b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const f = new FormData(form), name = f.get('name').trim();
      try {
        const { query } = compiledFilter(f.get('query'), true);
        if (!name || query.length > 1000) throw new Error('Nome o query non validi');
        const row = S.saveFilter({ ...(filter ? { id: filter.id, position: Number(f.get('position')) } : {}), name, query,
          color: colore, description: f.get('description'), favorite: Number($('[data-flt-fav]', form).getAttribute('aria-pressed') === 'true') });
        side.close();
        closeSearch();
        go('filtro', { savedFilter: row.id, filter: '' });
      } catch (error) { const p = $('[role="alert"]', form); p.hidden = false; p.textContent = error.message; }
    };
    if (filter) $('[data-delete-filter]', form).onclick = () => {
      if (!confirm('Eliminare il filtro?')) return;
      S.saveFilter({ id: filter.id, deleted: 1 });
      side.close();
      go('filtri');
    };
    if (!side.open) side.showModal();
  }
  let chipBase = '', activeChips = [];
  function resetChips() { ui.qDone = false; chipBase = ''; activeChips = []; }
  function paintFilters() {
    const q = ui.q.trim(), saved = S.filters();
    const has = (k) => activeChips.includes(k) || q === k;
    $('#filters').innerHTML =
      saved.filter((f) => f.favorite).map((f) => `<button class="chip saved" data-saved="${esc(f.id)}" aria-pressed="${q === f.query}">${esc(f.name)}</button>`).join('') +
      [...QUICK, ...(shared() ? [['assegnata a: me', 'Assegnati a me']] : [])].map(([k, l]) => `<button class="chip" data-filter="${esc(k)}" aria-pressed="${has(k)}">${l}</button>`).join('') +
      allLabels().slice(0, 8).map((l) => { const k = '%' + F.escape(l); return `<button class="chip" data-filter="${esc(k)}" aria-pressed="${has(k)}"><i class="sw" style="background:${esc(labelColor(l))};border-radius:50%"></i>${esc(l)}</button>`; }).join('') +
      S.projects().slice(0, 12).map((p) => { const k = '##' + F.escape(p.name); return `<button class="chip" data-filter="${esc(k)}" aria-pressed="${has(k)}"><i class="sw" style="background:${esc(p.color)}"></i>${esc(p.name)}</button>`; }).join('') +
      '<button class="chip" data-open-filters>Filtri ed etichette</button>' +
      (q && !saved.some((f) => f.query === q) ? '<button class="chip saved" data-act-save>+ Salva filtro</button>' : '');
  }
  function setQuery(q) { $('#q').value = q; ui.q = q; paintFilters(); render(); }
  $('#filters').addEventListener('click', (e) => {
    const saved = e.target.closest('[data-saved]');
    if (saved) { resetChips(); return setQuery(S.filter(saved.dataset.saved)?.query || ''); }
    if (e.target.closest('[data-open-filters]')) { closeSearch(); return go('filtri'); }
    if (e.target.closest('[data-act-save]')) return editFilter(null, ui.q.trim());
    const chip = e.target.closest('[data-filter]');
    if (!chip) return;
    const k = chip.dataset.filter;
    if (!activeChips.length) {
      chipBase = ui.q.trim();
      if (chipBase === k) { resetChips(); return setQuery(''); }
    }
    activeChips = activeChips.includes(k) ? activeChips.filter((x) => x !== k) : [...activeChips, k];
    if (!activeChips.length) return setQuery(chipBase);
    const clauses = chipBase ? compiledFilter(chipBase).clauses.map((x) => `(${x})`) : [''];
    setQuery(clauses.map((x) => [x, ...activeChips].filter(Boolean).join(' & ')).join(', '));
  });

  // ── Intestazione ────────────────────────────────────────────
  // ☰ apre sempre un menu, qui e sulle righe. Sotto i 1280px quello a destra del
  // titolo è un foglio dal basso (listMenu); nel browser ha anche Barra comandi e
  // Impostazioni, col pallino, che nell'app stanno in Naviga (#93, T6 #44).
  const PROJ_VIEWS = [['list', 'Elenco'], ['kanban', 'Kanban'], ['gantt', 'Gantt'], ['calendar', 'Calendario']];
  const menuBtn = () => `<button class="iconBtn" data-act="listMenu">${ic('menu')}<span class="sr">Menu</span>${appNav() ? '' : '<span class="dot" id="settingsDot" hidden><span class="sr"></span></span>'}</button>`;
  const toggleSwim = () => { ui.swim = !ui.swim; localStorage.setItem('raptor.swim', ui.swim ? 'on' : 'off'); render(); };
  const canSwim = (p) => ui.projView === 'kanban' && p.people?.length > 1;
  // «Ordinamento: Automatico / Manuale» della vista aperta (F1): chiave della
  // vista o null dove non c'è (Gantt, ricerca, filtri). Con un server che non
  // conosce l'ordine manuale (S.manualSupported) il menu non c'è: resterebbe solo Automatico.
  const SORT_LABEL = { auto: 'Automatico', manual: 'Manuale' };
  function viewKey() {
    if (hourOn()) return null;
    if (ui.q || !S.manualSupported()) return null;
    if (ui.tab === 'oggi') return 'today';
    if (ui.tab === 'prossimi') return 'upcoming';
    if (ui.tab === 'progetto' && ui.projView !== 'gantt' && M.isViewKey(projKey(ui.project))) return projKey(ui.project);
    return null;
  }
  const sortItem = (key) => ({ label: 'Ordinamento', sub: SORT_LABEL[S.sortMode(key)], run: () => sortSheet(key) });
  // Tornando ad Automatico le posizioni restano: rimettendo Manuale riappare l'ordine a mano.
  function sortSheet(key) {
    const cur = S.sortMode(key);
    pickSheet('Ordinamento', [['auto', 'Data, ora e priorità'], ['manual', 'L\'ordine in cui trascini i task']]
      .filter(([m]) => m === 'auto' || S.manualSupported())
      .map(([m, d]) => ({ label: SORT_LABEL[m], sub: cur === m ? 'In uso' : d, run: () => S.setSort(key, m) })));
  }
  const sortBtn = (cls) => { const k = viewKey(); return k ? `<button class="${cls}" data-act="sortMenu">Ordinamento: ${SORT_LABEL[S.sortMode(k)]}</button>` : ''; };
  const searchBtn = () => `<button class="iconBtn" data-act="search" aria-label="Cerca" aria-expanded="${$('#searchBox').classList.contains('on')}">${ic('search')}</button>`;
  const backIconBtn = () => `<button class="iconBtn hBack" data-act="back" aria-label="Indietro">${ic('left')}</button>`;
  // Sul PC largo titolo, persone e azioni stanno nella barra in alto (renderRail).
  // Sotto i 1280px restano davanti titolo, ricerca e viste; il resto è nel menu.
  function headHtml() {
    const seg = (act, items, cur) => `<div class="seg mini" role="group" aria-label="Vista">${items.map(([v, l]) => `<button data-${act}="${v}" aria-pressed="${cur === v}">${l}</button>`).join('')}</div>`;
    const riga = (left, acts) => `<div class="hRow">${left}<div class="hActs">${acts}</div></div>`;
    const sotto = (html) => `<div class="hRow2">${html}</div>`;
    if (ui.tab === 'progetto') {
      const p = currentProject();
      const mom = p.parent_id && S.project(p.parent_id);
      const kids = S.projects().filter((x) => x.parent_id === p.id);
      const real = p.id !== 'none' && !M.isInbox(p);
      const left = p.target_date ? Math.round((M.parseYmd(p.target_date) - M.parseYmd(M.today())) / 86400000) : null;
      const info = real && (p.status || p.target_date) ? `<div class="pInfo">${p.status ? `<span class="pBad st-${esc(p.status)}">${PSTATUS[p.status]}</span>` : ''}${p.target_date ? `<span class="${left < 0 && p.status !== 'done' ? 'late' : ''}">${ic('flag')}Obiettivo: ${esc(relDate(p.target_date).toLowerCase())}${left > 1 ? ` · tra ${left} giorni` : left < -1 && p.status !== 'done' ? ` · ${-left} giorni fa` : ''}</span>` : ''}</div>` : '';
      const crumb = mom ? `<button class="crumb" data-proj="${esc(mom.id)}">${ic('left')}${esc(projPath(mom.id))}</button>` : '';
      const about = `${real && p.description ? `<p class="pDesc">${esc(p.description)}</p>` : ''}${info}
        ${kids.length ? `<div class="subProjs" aria-label="Sottoprogetti">${kids.map((k) => `<button class="chip" data-proj="${esc(k.id)}"><i class="sw" style="background:${esc(k.color)}"></i>${esc(k.name)}</button>`).join('')}
          <button class="chip subsTgl" data-psubs="${esc(p.id)}" aria-pressed="${withSubs(p.id)}" title="Mostra qui anche i task dei sottoprogetti">${withSubs(p.id) ? ic('check') : ''}Con i sottoprogetti</button>
          ${canWriteP(p) && depthOf(p.id) < 4 ? `<button class="chip dashed" data-act="newSub">${ic('plus')}Sottoprogetto</button>` : ''}</div>` : ''}`;
      if (desk()) return crumb + about;
      return riga(`<div class="hLeft">${backIconBtn()}<h1><i class="sq" style="background:${esc(p.color)}"></i>${esc(p.name)}</h1></div>`, searchBtn() + menuBtn())
        + crumb + about + sotto(seg('projview', [['kanban', 'Kanban'], ['list', 'Elenco'], ['gantt', 'Gantt'], ['calendar', 'Calendario']], ui.projView));
    }
    const week = () => (ui.cal === 'month' && !desk() ? monthHtml() : weekHtml());
    if (desk()) {
      const right = ui.tab === 'filtro' ? filterViews() : '';
      return (right ? `<div class="hRow">${right}</div>` : '') + (ui.tab === 'prossimi' && !hourOn() ? week() : '');
    }
    const heading = { oggi: 'Oggi', prossimi: 'Prossimi', sveglie: 'Sveglie', progetti: 'Progetti', naviga: 'Naviga', filtri: 'Filtri ed etichette', filtro: esc(filtroName()) }[ui.tab];
    const sub = ui.tab === 'oggi' ? cap(longDate(M.today()))
      : ui.tab === 'sveglie' ? alarmsKick()
      : ui.tab === 'progetti' && !ui.reorder ? `${projTree().length === 1 ? '1 progetto' : `${projTree().length} progetti`} · ${open().length === 1 ? '1 task aperto' : `${open().length} task aperti`}` : '';
    const left = ui.tab === 'filtri' || ui.tab === 'filtro' ? `<div class="hLeft">${backIconBtn()}<h1>${heading}</h1></div>`
      : sub ? `<div class="hTitle"><h1>${heading}</h1><div class="hSub">${esc(sub)}</div></div>` : `<h1>${heading}</h1>`;
    const acts = !appNav() || ui.tab === 'oggi' || ui.tab === 'prossimi' ? menuBtn()
      : ui.tab === 'naviga' ? `<button class="iconBtn" data-act="settings" aria-label="Impostazioni">${ic('cog')}</button>` : '';
    let h = riga(left, hourSwitch() + searchBtn() + acts);
    // Le viste stanno sotto, come nei progetti: accanto coprirebbero il nome del filtro.
    if (ui.tab === 'filtro') h += sotto(filterViews());
    // Qui la barra dice solo a che punto è la giornata: «La tua settimana» è nel menu.
    const d = ui.tab === 'oggi' && !hourOn() ? today() : null;
    if (d?.total) h += `<div class="progress">${fattiHtml(d)}</div>`;
    if (ui.tab === 'prossimi' && !hourOn()) h += appNav() ? calAppHtml() : sotto(seg('cal', [['week', 'Settimana'], ['month', 'Mese']], ui.cal)) + week();
    return h;
  }
  // Sul PC largo persone e «Corsie» stanno in una barra in testa alla board
  // (in alto a sinistra la vista, a destra chi c'è); sotto i 1280px
  // sono nel menu accanto al titolo.
  function boardBarHtml() {
    const p = currentProject();
    if (!(p.people?.length > 1)) return '';
    const n = p.people.length;
    return `<div class="boardBar">${ui.projView === 'kanban' ? `<button class="barBtn" data-act="swim" aria-pressed="${!!ui.swim}" title="Una riga per persona">${ic('subs')}Corsie per persona</button>` : ''}
      <button class="barBtn barPeople" data-act="workload" title="Carico di lavoro" aria-label="Carico di lavoro: ${n} persone"><span class="avs">${p.people.slice(0, 4).map((x) => `<span class="av">${esc(initials(x.name))}</span>`).join('')}${n > 4 ? `<span class="av more">+${n - 4}</span>` : ''}</span>${n} persone</button></div>`;
  }
  const residentHtml = () => `<button class="resident ${ui.mood === 'roar' ? 'roar' : ''}" data-act="intro" aria-label="Raptor: rivedi l'ingresso"><span class="idle">${rap('aspetta')}</span><span class="loud">${rap('ruggisce')}</span></button>`;
  function fattiHtml(d) {
    const pct = d.total ? Math.round(d.done.length / d.total * 100) : 0;
    return `<span>${d.done.length} di ${d.total} fatti</span><div class="track" role="progressbar" aria-label="Fatti oggi" aria-valuemin="0" aria-valuemax="${d.total}" aria-valuenow="${d.done.length}"><i style="width:${pct}%"></i></div>`;
  }

  // Calendario a ore: la stessa griglia nel browser e nella WebView offline.
  const hourView = { day: null, mode: null, future: false, undated: false, scroll: null };
  const hourDrag = { pending: null, active: false, swallow: false };
  const hourContext = () => ['oggi', 'prossimi', 'filtro', 'progetto'].includes(ui.tab);
  const hourOn = () => !ui.q && hourContext() && (ui.tab === 'progetto' ? ui.projView === 'calendar' : ui.tab === 'filtro' ? filterView() === 'calendar' : localStorage.getItem('raptor.hour.' + ui.tab) === '1');
  const calName = (c) => c.name || { google: 'Google Calendar', outlook: 'Outlook', caldav: 'CalDAV' }[M.calendarService(c.id)] || 'Calendario';
  // el: la casella toccata, da rimettere com'era se il server non risponde.
  const setCalOn = (id, on, el = null) => S.setCalendar(id, { hidden: on ? 0 : 1 }).catch((e) => { if (el?.isConnected) el.checked = !on; toast(`Non cambiato: ${e.message}`); });
  const hourTasks = () => {
    if (ui.tab === 'filtro') return S.tasks().filter(filtroCompiled().predicate);
    return S.tasks().filter((t) => listed(t) && (ui.tab !== 'progetto' || inProject(t, ui.project)) && (t.status !== 'done' || ui.showDone));
  };
  const hourEvents = () => S.events().filter((e) => ui.tab === 'progetto' ? inProject(e, ui.project) : ui.tab !== 'filtro');
  const hourWide = () => desk() || matchMedia('(orientation: landscape)').matches;
  const hourMode = () => {
    if (ui.tab === 'oggi') return '1';
    if (hourView.mode === 'month' && !desk()) return hourWide() ? '7' : '3';
    if (hourView.mode === '7' && !hourWide()) return '3';
    return hourView.mode || (hourWide() ? '7' : '3');
  };
  deskMq.addEventListener('change', () => { if (hourOn()) render(); });
  matchMedia('(orientation: landscape)').addEventListener('change', () => { if (!desk() && hourOn()) render(); });
  const hourDay = () => ui.tab === 'oggi' ? M.today() : hourView.day || ui.sel || M.today();
  const hourMayAdd = () => ui.tab !== 'progetto' || !readOnly(ui.project);
  // Oggi e Prossimi: sul telefono si apre e si chiude dalla testata. Sul PC, che ha
  // già il mese a destra, dalla barra comandi, e si chiude dalla sua barra.
  const hourChoice = () => ui.tab === 'oggi' || ui.tab === 'prossimi';
  const hourBack = () => ui.tab === 'prossimi' ? 'Agenda' : 'Elenco';
  const hourSwitch = () => hourChoice() ? `<button class="iconBtn ${hourOn() ? 'on' : ''}" data-act="hourToggle" aria-pressed="${hourOn()}" aria-label="Calendario a ore">${ic('cal')}</button>` : '';
  const hourToggle = () => { save('raptor.hour.' + ui.tab, hourOn() ? '0' : '1'); render(); };
  function hourOpen(day, minute) {
    if (!hourMayAdd()) return;
    const slot = { ...composeDefaults(), due_date: day, due_time: RC.timeAt(minute), duration: 30, duration_unit: 'minute' };
    // L'Aggiunta rapida è dell'app: nel browser il campo del titolo sta nel pannello.
    if (!appNav()) return openTask(null, slot);
    apriAggiunta({ ...slot, dataDalChip: true });
  }
  function hourItem(row, kind, day, opts = {}) {
    const { occ = day, text = '', span, locked = false, lane = 0, lanes = 1 } = opts;
    const accent = kind === 'event' ? evColor(row) : color(row);
    const title = row.title || (kind === 'event' ? 'Evento' : 'Senza titolo');
    const editable = kind !== 'deadline' && !locked && !readOnly(row.project_id) && row.status !== 'done' && (kind !== 'event' || !S.eventLock(row));
    const mark = kind === 'event' ? evState(row) : '';
    const target = locked && kind === 'event' ? 'disabled' : kind === 'event' ? `data-open-ev="${esc(row.id)}" data-ev-day="${occ}"` : `data-open="${esc(row.id)}"`;
    const geometry = span ? `;--start:${span.start};--length:${Math.max(1, span.end - span.start)};--lane:${lane};--lanes:${lanes}` : '';
    return `<div class="hourItem ${span ? 'timed' : ''} ${span && span.end - span.start < 30 ? 'short' : ''} ${inkOn(accent)} ${row.status === 'done' ? 'done' : ''} ${mark}" style="--c:${esc(accent)}${geometry}"
      ${editable ? `data-hour-item="${esc(row.id)}" data-hour-kind="${kind}" data-hour-occ="${occ}" data-hour-origin="${day}"` : ''}>
      <button type="button" class="hourOpen" ${target} title="${esc([text, title].filter(Boolean).join(' · '))}">${text ? `<small>${esc(text)}</small>` : ''}<span>${esc(title)}</span></button>
      ${editable && span ? '<span class="hourResize" data-hour-resize aria-hidden="true"></span>' : ''}</div>`;
  }
  function renderHour() {
    const mode = hourMode(), day = hourDay(), d = M.parseYmd(day);
    const from = mode === '7' ? RC.lunediDi(day) : mode === 'month' ? M.ymd(new Date(d.getFullYear(), d.getMonth(), 1)) : day;
    const count = mode === 'month' ? new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() : Number(mode);
    const days = Array.from({ length: count }, (_, i) => M.addDays(from, i));
    const end = days[days.length - 1], now = M.today(), tasks = hourTasks(), events = hourEvents();
    const slots = new Map(days.map((date) => [date, { all: [], timed: [] }]));
    for (const t of tasks) {
      if (slots.has(t.deadline) && t.status !== 'done') slots.get(t.deadline).all.push(hourItem(t, 'deadline', t.deadline, { text: 'Entro:' }));
      const span = RC.taskSpan(t);
      let date = t.due_date;
      for (let i = 0; date && date <= end && i < 5000; i++) {
        const locked = M.isRepeat(t.repeat) && date < now;
        // I blocchi che passano la mezzanotte continuano nelle colonne successive.
        if (span && date >= M.addDays(from, -Math.ceil(span.end / 1440)) && date <= end) {
          for (const column of days) {
            const shift = M.daysBetween(date, column) * 1440;
            if (shift < 0 || shift >= span.end) continue;
            const start = Math.max(0, span.start - shift), end = Math.min(1440, span.end - shift);
            slots.get(column).timed.push({ row: t, kind: 'task', occ: date, start, end, locked, text: M.taskTimeLabel(t) || `${t.due_time}–${RC.timeAt(span.end)}` });
          }
        } else if (!span && slots.has(date)) {
          slots.get(date).all.push(hourItem(t, 'task', date, { occ: date, locked, text: M.durationLabel(t) }));
        }
        if (!hourView.future || t.status === 'done' || t.repeat_from === 'completion') break;
        date = M.nextDue(date, t.repeat, M.stepOf(t));
      }
    }
    for (const e of events) {
      const lookback = Math.ceil(RC.eventLength(e) / 1440);
      const repeating = M.isRepeat(e.repeat);
      const starts = repeating && !hourView.future
        ? M.eventStarts(e, M.addDays(now, -lookback), end).filter((start) => M.ymd(new Date(M.eventSpan(e, start).end - 1)) >= now).slice(0, 1)
        : M.eventStarts(e, M.addDays(from, -lookback), end);
      for (const occ of starts) {
        const last = M.addDays(occ, M.daysBetween(e.start_date, M.evEnd(e)));
        for (const date of days) {
          if (date < occ) continue;
          const span = RC.eventSpan(e, occ, date), locked = repeating && occ < now;
          if (!span && date <= last) slots.get(date).all.push(hourItem(e, 'event', date, { occ, locked }));
          else if (span && span.end > span.start) slots.get(date).timed.push({ row: e, kind: 'event', occ, locked, ...span, text: `${RC.timeAt(span.start)}–${span.end === 1440 ? '24:00' : RC.timeAt(span.end)}` });
        }
      }
    }
    const bar = `<div class="hourBar">${desk() && hourChoice() ? `<button class="btn sm" data-act="hourToggle">${ic('left')}${hourBack()}</button>` : ''}
${ui.tab === 'oggi' ? '' : `
      <button class="btn sm" data-hour-nav="-1" aria-label="Periodo precedente">${ic('left')}</button>
      <button class="btn sm" data-hour-nav="0">Oggi</button>
      <button class="btn sm" data-hour-nav="1" aria-label="Periodo successivo">${ic('right')}</button>
      <b>${esc(mode === 'month' ? MESI[d.getMonth()] + ' ' + d.getFullYear() : days.length === 1 ? cap(longDate(day)) : cap(longDate(from)) + ' – ' + longDate(end))}</b>
      <label class="sr" for="hourMode">Periodo</label><select class="inp" id="hourMode">
        ${[['1','Giorno'],['3','3 giorni'],['7','Settimana'],['month','Mese']].filter(([v]) => v === mode || (v === 'month' ? desk() : v !== '7' || desk() || matchMedia('(orientation: landscape)').matches)).map(([v, label]) => `<option value="${v}" ${v === mode ? 'selected' : ''}>${label}</option>`).join('')}</select>`}
      <button class="btn sm" data-act="hourMenu">Visualizza</button>
      ${desk() ? '' : `<button class="btn sm" data-act="hourUndated" aria-expanded="${hourView.undated}">Senza data</button>`}</div>`;
    const undated = hourView.undated && !desk() ? `<section class="hourUndated">${tasks.filter((t) => !t.due_date).map((t) => `<div>${hourItem(t, 'task', day, { locked: t.status === 'done' })}${!readOnly(t.project_id) && t.status !== 'done' ? `<button class="btn sm" data-hour-plan="${esc(t.id)}">Pianifica</button>` : ''}</div>`).join('') || '<p>Tutto ha una data</p>'}</section>` : '';
    const dayLabel = (date) => `<button class="hourDate ${date === now ? 'today' : ''}" data-hour-date="${date}">${esc(cap(longDate(date)))}</button>`;
    if (mode === 'month') {
      return bar + undated + `<div class="hourMonth" style="--lead:${M.isoDow(M.parseYmd(from)) - 1}">${days.map((date) => {
        const { all, timed } = slots.get(date);
        return `<section>${dayLabel(date)}${all.join('')}${timed.map((v) => hourItem(v.row, v.kind, date, { ...v, locked: v.locked })).join('')}</section>`;
      }).join('')}</div>`;
    }
    const headings = days.map((date) => `<section>${dayLabel(date)}<div class="hourAll" data-hour-day="${date}" data-hour-all>${slots.get(date).all.join('')}</div></section>`).join('');
    const cols = days.map((date) => {
      const alarms = ui.tab === 'oggi' || ui.tab === 'prossimi' ? S.alarms().filter((a) => date >= now && a.enabled && a.time && M.alarmOn(a, date)) : [];
      return `<div class="hourCol" data-hour-day="${date}">${RC.overlap(slots.get(date).timed).map((v) => hourItem(v.row, v.kind, date, { ...v, span: v })).join('')}
        ${date === now ? `<span class="hourNow" style="--start:${RC.minutes(M.nowHm())}"></span>` : ''}
        ${alarms.map((a) => `<button type="button" class="hourAlarm" style="--start:${RC.minutes(a.time)}" data-open-alarm="${esc(a.id)}" data-al-day="${date}" title="${esc((a.label || 'Sveglia') + ' · ' + a.time)}" aria-label="${esc((a.label || 'Sveglia') + ' · ' + a.time)}"></button>`).join('')}
        ${hourMayAdd() ? `<button class="sr" data-hour-new="${date}">Nuovo task per ${esc(longDate(date))}</button>` : ''}</div>`;
    }).join('');
    return bar + undated + `<div class="hourScroll" style="--days:${days.length}"><div class="hourGrid"><div class="hourHead"><span>Tutto il giorno</span>${headings}</div>
      <div class="hourBody"><div class="hourScale" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<span>${RC.timeAt(i * 60)}</span>`).join('')}</div>${cols}</div></div></div>`;
  }

  function hourTarget(x, y, offset = 0) {
    const col = document.elementFromPoint(x, y)?.closest('[data-hour-day]');
    if (!col) return null;
    const rect = col.getBoundingClientRect();
    const minute = col.hasAttribute('data-hour-all') ? null : RC.slot((y - rect.top - offset) / rect.height);
    return { day: col.dataset.hourDay, minute, col };
  }
  function hourApply(g, target) {
    const { id, kind, occ, origin, resize } = g;
    let { day, minute } = target;
    if (kind === 'task') {
      const t = S.task(id);
      if (!t || readOnly(t.project_id) || t.status === 'done') return;
      if (!RC.canDropTask(t, minute)) return toast('I task con durata in giorni restano nella riga Tutto il giorno');
      if (!resize && occ && t.due_time && minute !== null) ({ day, minute } = RC.dropStart(t.due_time, occ, origin, day, minute));
      const patch = resize ? { duration: resizeLength(g, target), duration_unit: 'minute' } : {
        due_date: day, due_time: minute === null ? null : RC.timeAt(minute),
        ...(!t.duration && !t.due_time && minute !== null ? { duration: 30, duration_unit: 'minute' } : {}),
      };
      if (resize && !patch.duration) return;
      if (!resize && occ === patch.due_date && t.due_time === patch.due_time) return;
      if (!occ || !M.isRepeat(t.repeat)) return S.saveTask({ id, ...patch });
      return S.moveTaskOccurrence(id, occ, patch);
    }
    const e = S.event(id);
    if (!e || readOnly(e.project_id) || S.eventLock(e)) return;
    const start = resize ? { day: occ, minute: RC.minutes(e.start_time) } : occ && origin ? RC.dropStart(e.start_time, occ, origin, day, minute) : { day, minute };
    const length = resize ? resizeLength(g, target) : RC.eventLength(e);
    if (!length) return;
    const patch = RC.eventPatch(e, start.day, start.minute, length);
    if (patch.start_date === (occ || e.start_date) && patch.start_time === e.start_time && length === RC.eventLength(e)) return;
    if (!M.isRepeat(e.repeat)) return S.saveEvent({ id, ...patch });
    if (!occ || occ < M.today()) return;
    const { id: _id, created_at, updated_at, user_id, ...copy } = e;
    S.saveEvent({ id, skip: M.addSkip(e.skip, occ) });
    return S.saveEvent({ ...copy, ...patch, repeat: 'none', skip: null, repeat_text: null });
  }
  function resizeLength(g, { day, minute }) {
    if (minute === null) return null;
    const shift = M.daysBetween(g.occ, day);
    const start = g.kind === 'task' ? S.task(g.id)?.due_time : S.event(g.id)?.start_time;
    return start ? Math.max(15, shift * 1440 + minute - RC.minutes(start)) : null;
  }
  function hourStart(g) {
    if (hourDrag.pending !== g) return;
    hourDrag.active = true;
    g.el.classList.add('hourDragging');
    buzz(8);
  }
  function hourClear() {
    const g = hourDrag.pending;
    if (!g) return;
    clearTimeout(g.timer);
    if (hourDrag.active) scorriAlBordo();
    g.el.classList.remove('hourDragging');
    g.target?.col.classList.remove('hourOver');
    hourDrag.pending = null;
    hourDrag.active = false;
    // Il ridisegno rimandato aspetta il tocco che può seguire: rifare la
    // griglia subito toglierebbe l'elemento da sotto il dito.
    if (renderLater) setTimeout(() => { if (renderLater) render(); }, 400);
  }
  document.addEventListener('pointerdown', (ev) => {
    if (!hourOn() || !ev.isPrimary || ev.button !== 0 || ev.target.closest('.hourUndated, .hourMonth')) return;
    const el = ev.target.closest('[data-hour-item]'), col = ev.target.closest('.hourCol');
    if (!el && (!col || ev.target.closest('button') || !hourMayAdd() || ev.pointerType === 'mouse')) return;
    const resize = !!ev.target.closest('[data-hour-resize]');
    const g = { el: el || col, id: el?.dataset.hourItem, kind: el?.dataset.hourKind, occ: el?.dataset.hourOcc,
      origin: el?.dataset.hourOrigin, resize, x: ev.clientX, y: ev.clientY, pointer: ev.pointerId,
      touch: ev.pointerType !== 'mouse', offset: el?.classList.contains('timed') ? ev.clientY - el.getBoundingClientRect()[resize ? 'bottom' : 'top'] : 0 };
    hourDrag.pending = g;
    if (g.touch && !resize) {
      g.timer = setTimeout(() => {
        if (el) return hourStart(g);
        const target = hourTarget(g.x, g.y);
        hourClear();
        if (target) {
          // Il clic che può seguire il rilascio non deve chiudere il foglio appena aperto.
          hourDrag.swallow = true;
          const release = () => {
            for (const type of ['pointerup', 'pointercancel']) document.removeEventListener(type, release);
            setTimeout(() => { hourDrag.swallow = false; }, 400);
            // La pressione lunga di Android toglie il fuoco al campo appena aperto: torna al rilascio, con la tastiera.
            if (qa.open) $('#quick').focus();
          };
          for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, release);
          hourOpen(target.day, target.minute);
        }
      }, 400);
    }
    if (resize) hourStart(g);
  });
  document.addEventListener('pointermove', (ev) => {
    const g = hourDrag.pending;
    if (!g || g.pointer !== ev.pointerId) return;
    if (!hourDrag.active && Math.hypot(ev.clientX - g.x, ev.clientY - g.y) > 8) {
      if (g.touch) return hourClear();
      hourStart(g);
    }
    if (hourDrag.active) hourMove(g, ev.clientX, ev.clientY);
  });
  function hourMove(g, x, y) {
    const scroller = $('.hourScroll');
    if (scroller) {
      // «Tutto il giorno» in testa resta ferma e riceve i task: si scorre solo sotto di lei.
      const r = scroller.getBoundingClientRect(), testa = $('.hourHead', scroller)?.getBoundingClientRect(), b = mainVisibile();
      const su = Math.max(r.top, testa ? testa.bottom : r.top), sopra = y > su || g.resize;
      scorriAlBordo([[scroller, g.resize ? 0 : spinta('x', x, r.left, r.right, 28), sopra ? spinta('y', y, su, Math.min(r.bottom, b.bottom), 32) : 0]], () => { if (hourDrag.active && hourDrag.pending === g) hourMove(g, x, y); });
    }
    g.target?.col.classList.remove('hourOver');
    g.target = hourTarget(x, y, g.offset);
    if (g.target && (g.kind !== 'task' || RC.canDropTask(S.task(g.id), g.target.minute))) g.target.col.classList.add('hourOver');
  }
  document.addEventListener('touchmove', (ev) => { if (hourDrag.active) ev.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (ev) => {
    if (ev.target.closest('[data-hour-item], .hourCol') && (hourDrag.active || hourDrag.pending)) ev.preventDefault();
  });
  document.addEventListener('pointercancel', (ev) => {
    if (hourDrag.pending?.pointer !== ev.pointerId) return;
    hourClear();
    if (renderLater) render();
  });
  document.addEventListener('pointerup', (ev) => {
    const g = hourDrag.pending;
    if (!g || g.pointer !== ev.pointerId) return;
    const active = hourDrag.active;
    const target = active && hourTarget(ev.clientX, ev.clientY, g.offset);
    hourClear();
    if (active) {
      hourDrag.swallow = true;
      setTimeout(() => { hourDrag.swallow = false; }, 400);
      if (target && (!g.resize || Math.hypot(ev.clientX - g.x, ev.clientY - g.y) > 5)) hourApply(g, target);
      if (renderLater) render();
    }
  });
  document.addEventListener('click', (ev) => {
    if (hourDrag.swallow && (ev.target === qa || ev.target === sheet || ev.target.closest('.hourScroll, .cpTray'))) {
      ev.preventDefault();
      ev.stopImmediatePropagation();
      return;
    }
    const t = ev.target.closest('[data-hour-nav], [data-hour-date], [data-hour-new], [data-hour-plan], .hourCol');
    if (!t || !hourOn()) return;
    if (t.dataset.hourNav !== undefined) {
      const sign = Number(t.dataset.hourNav), mode = hourMode(), d = M.parseYmd(hourDay());
      hourView.day = !sign ? M.today() : mode === 'month' ? M.ymd(new Date(d.getFullYear(), d.getMonth() + sign, 1)) : M.addDays(hourDay(), sign * Number(mode));
      render();
      return $(`[data-hour-nav="${t.dataset.hourNav}"]`)?.focus();
    }
    if (t.dataset.hourDate && ui.tab !== 'oggi') { hourView.day = t.dataset.hourDate; hourView.mode = '1'; return render(); }
    if (t.dataset.hourPlan) {
      const row = S.task(t.dataset.hourPlan);
      if (row && !readOnly(row.project_id)) {
        const plan = (date) => setFields(row, { due_date: date }, `Pianificato: ${row.title}`);
        pickSheet('Pianifica', dateOpts(plan).slice(0, 4), plan);
      }
      return;
    }
    if (t.dataset.hourNew) return hourOpen(t.dataset.hourNew, 9 * 60);
    if (ev.target === t && t.classList.contains('hourCol') && ev.pointerType !== 'touch') {
      const target = hourTarget(ev.clientX, ev.clientY);
      if (target) hourOpen(target.day, target.minute);
    }
  }, true);
  document.addEventListener('change', (ev) => {
    if (ev.target.id !== 'hourMode') return;
    hourView.mode = ev.target.value;
    render();
  });


  // ── Render ──────────────────────────────────────────────────
  // Durante uno swipe o un trascinamento non si ridisegna (una sincronizzazione
  // in arrivo toglierebbe la riga dal dito): lo si fa appena finito.
  let renderLater = false;
  // Lista tirata giù per sincronizzare (#93): neanche allora si ridisegna.
  const tira = { on: false };
  const boardVista = { chiave: '' };
  // Con un dito sulla pagina, o mentre scorre ancora per inerzia, una
  // sincronizzazione in arrivo non ridisegna: rifare bacheca e liste sotto il dito
  // fermerebbe lo scorrimento a metà, e fra pressione e rilascio perderebbe il tocco.
  // pointerup arriva solo se il browser non sta scorrendo (se no manda pointercancel).
  const presa = { on: false, giu: false, t: 0 };
  const presaFine = (ms) => {
    clearTimeout(presa.t);
    presa.t = setTimeout(() => { presa.on = presa.giu = false; if (renderLater) render(); }, ms);
  };
  document.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary || e.button > 0 || !e.target.closest('#main, #headMain')) return;
    presa.on = presa.giu = true;
    // Se il rilascio non arrivasse mai, la pagina non deve restare ferma.
    presaFine(4000);
  }, true);
  document.addEventListener('touchmove', () => { if (presa.giu) presaFine(4000); }, { capture: true, passive: true });
  document.addEventListener('scroll', () => { if (presa.on && !presa.giu) presaFine(160); }, { capture: true, passive: true });
  for (const ev of ['touchend', 'touchcancel']) document.addEventListener(ev, (e) => {
    if (presa.on && !e.touches.length) { presa.giu = false; presaFine(160); }
  }, { capture: true, passive: true });
  // Un menu a tendina si prende il rilascio, e chi sceglie o scrive non deve aspettare.
  for (const ev of ['change', 'input', 'keydown', 'click']) document.addEventListener(ev, () => { presa.on = presa.giu = false; }, true);
  // Un tocco o un trascinamento finito: quello che chiede si disegna subito, il resto dopo il clic.
  document.addEventListener('pointerup', (e) => { if (presa.on && e.isPrimary) { presa.on = presa.giu = false; presaFine(60); } }, true);
  function render() {
    kidIndex = null;
    famCache = new Map();
    // sw.bg: la riga sta ancora tornando al suo posto dopo il rilascio.
    if ((sw.row && sw.on) || sw.bg || drag.active || sd.on || gd.on || tira.on || piu.on || pd.on || presa.on || calApp.drag || hourDrag.active || hourDrag.pending) { renderLater = true; return; }
    clearTimeout(calApp.timer);
    calApp.timer = null;
    renderLater = false;
    evCache = new Map();
    if (ui.tab === 'progetto' && !currentProject()) ui.tab = 'progetti';
    // Sul PC le sveglie stanno nella colonna a sinistra: niente scheda.
    if (ui.tab === 'sveglie' && desk()) ui.tab = 'oggi';
    // Naviga c'è solo nell'app sotto i 1280px: lì prende il posto di Progetti.
    if (!appNav() && ui.tab === 'naviga') ui.tab = 'progetti';
    if (ui.tab === 'filtro' && ui.savedFilter && !currentFilter()) ui.tab = 'filtri';
    if (appNav() && ui.tab === 'progetti' && !ui.reorder) ui.tab = 'naviga';
    if (sheet.open && editing) { paintSubs(); paintDeps(); remArrivati(); }
    const testa = $('#headMain');
    // Chi usa la tastiera resta sul pulsante della testata anche quando si ridisegna.
    const fuoco = testa.contains(document.activeElement) ? document.activeElement.dataset.act : '';
    testa.innerHTML = ui.q ? '' : headHtml();
    if (fuoco) $(`[data-act="${fuoco}"]`, testa)?.focus({ preventScroll: true });
    const main = $('#main');
    const scroll = main.scrollTop;
    // Se cambia qualcosa sopra lo schermo, il primo giorno visibile dell'agenda resta fermo.
    const giorniASchermo = () => $$('.agenda > section > .rows', main);
    const fermo = scroll ? giorniASchermo().find((g) => g.offsetTop + g.offsetHeight > scroll + main.offsetTop) : null;
    const fermoPrima = fermo && { day: fermo.dataset.day, top: fermo.parentElement.offsetTop };
    const attivo = document.activeElement;
    const attributo = attivo?.closest('#main .agenda') && ['data-open', 'data-toggle', 'data-twisty', 'data-open-ev'].find((a) => attivo.hasAttribute(a));
    const giornoAttivo = attributo && attivo.closest('.rows')?.dataset.day;
    // Anche la bacheca resta sulla colonna che si stava guardando (con le corsie ce n'è una per persona).
    const chiaveBoard = [ui.tab, ui.project, ui.projView, ui.savedFilter, ui.filter, !!ui.swim].join();
    const oldBoard = chiaveBoard === boardVista.chiave ? $$('.board', main).map((b) => b.scrollLeft) : [];
    boardVista.chiave = chiaveBoard;
    const oldHour = $('.hourScroll', main);
    if (oldHour) hourView.scroll = { top: oldHour.scrollTop, left: oldHour.scrollLeft };
    const vista = () => ui.q ? renderSearch()
      : hourOn() ? renderHour()
      : ui.tab === 'prossimi' ? renderProssimi()
      : ui.tab === 'sveglie' ? renderSveglie()
      : ui.tab === 'progetti' ? renderProgetti()
      : ui.tab === 'naviga' ? renderNaviga()
      : ui.tab === 'filtri' ? renderFiltri()
      : ui.tab === 'filtro' ? renderFiltro()
      : ui.tab === 'progetto' ? boardBarHtml() + renderProgetto()
      : renderOggi();
    tops = new Set(); nested = new Set(); skipNest = new Set();
    let corpo = vista();
    skipNest = new Set([...nested].filter((id) => tops.has(id)));
    if (skipNest.size) corpo = vista();
    const agenda = agendaOn();
    main.innerHTML = conflictBarHtml() + corpo + (agenda ? '' : syncHtml());
    const fermoDopo = fermoPrima && giorniASchermo().find((g) => g.dataset.day >= fermoPrima.day);
    let arrivo = scroll;
    if (fermoDopo) {
      const cima = fermoDopo.parentElement.offsetTop;
      arrivo += cima - fermoPrima.top;
      // Se quel giorno non c'è più, il successivo ne prende il posto senza finire sopra lo schermo.
      if (fermoDopo.dataset.day !== fermoPrima.day) arrivo = Math.min(arrivo, cima - main.offsetTop);
    }
    main.scrollTop = arrivo;
    if (agenda && attributo && !refocusTwisty && !refocusOpen && !refocusSec) {
      const giorno = giornoAttivo ? `[data-day="${giornoAttivo}"] ` : '';
      $(`.agenda ${giorno}[${attributo}="${CSS.escape(attivo.getAttribute(attributo))}"]`, main)?.focus({ preventScroll: true });
    }
    if (oldBoard.some(Boolean)) $$('.board', main).forEach((b, i) => { b.scrollLeft = oldBoard[i] || 0; });
    const hs = $('.hourScroll', main);
    if (hs) {
      hs.scrollTop = hourView.scroll?.top ?? Math.max(0, ((RC.minutes(M.nowHm()) / 60) - 2) * 52 - 8);
      hs.scrollLeft = hourView.scroll?.left || 0;
    }
    if (refocusTwisty) { $(`#main [data-twisty="${refocusTwisty}"]`)?.focus(); refocusTwisty = null; }
    if (refocusOpen) { $(`#main [data-open="${refocusOpen}"]`)?.focus(); refocusOpen = null; }
    if (refocusSec) { $(`#main [data-sectw="${refocusSec}"]`)?.focus(); refocusSec = null; }
    paintTabs();
    paintNavCur();
    const d = today(), t0 = M.today();
    // Nell'app i numeri ci sono solo per i pulsanti nella barra.
    const setN = (id, v) => { const el = $('#' + id); if (el) el.textContent = v(); };
    setN('nOggi', () => d.late.length + d.todayAll.length);
    setN('nProssimi', () => open().filter((t) => t.due_date && t.due_date > t0).length);
    setN('nProgetti', () => projTree().length);
    setN('nInArrivo', () => open().filter((t) => inProject(t, inboxKey()) && !isSub(t)).length);
    setN('nSveglie', () => { const na = nextAlarmOverall(); return na ? na.a.time : '–'; });
    const p = ui.tab === 'progetto' ? currentProject() : null;
    // Nell'Aggiunta rapida un segnaposto breve, senza testo d'aiuto (#96).
    $('#quick').placeholder = appNav() ? 'Nome del task' : p ? `Nuovo task in ${p.name}…` : ui.tab === 'prossimi' && ui.sel ? `Nuovo task ${relDate(ui.sel).toLowerCase()}…` : 'Scrivi un task: domani alle 9 chiama Mario';
    updateStatus();
    document.body.classList.toggle('wideBoard', ui.tab === 'progetto' && !['list', 'calendar'].includes(ui.projView));
    if (desk()) { renderRail(); renderPane(); }
    paintGantt();
    paintCalApp();
    paintSel();
    estendiAgenda(main);
  }
  function syncHtml(soloAvvisi = false) {
    if (!S.hasServer()) return '';
    const st = S.status();
    if (!S.isApp) return !navigator.onLine || st.error || !ui.user ? `<p class="syncState off">Offline: le modifiche restano qui e si sincronizzano appena torna la rete.</p>` : '';
    if (st.error) return `<p class="syncState err">Non sincronizzato: ${esc(st.error)}</p>`;
    return !soloAvvisi && st.lastSync ? `<p class="syncState">Sincronizzato alle ${new Date(st.lastSync).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</p>` : '';
  }
  function needsAttention() {
    if (S.isApp) {
      const st = nativeStatus();
      return st && (!st.notifications || !st.exactAlarms);
    }
    return 'Notification' in window && Notification.permission === 'default';
  }

  // La vista si salva sul progetto, per tutti; in sola lettura solo qui (S.setProjectView).
  function setProjView(v) {
    S.setProjectView(ui.project, v);
    render();
  }
  function go(tab, extra = {}) {
    const prevTab = ui.tab;
    if (prevTab === 'prossimi' && tab !== 'prossimi') ui.giorniAgenda = GIORNI_AGENDA;
    if (tab !== prevTab || extra.project) hourView.day = extra.sel || null;
    sel.clear(); selAperta = false;
    if (tab !== 'progetti') ui.reorder = false;
    Object.assign(ui, { tab, showDone: false }, extra);
    if (tab === 'prossimi' && prevTab !== 'prossimi' && appNav()) {
      if (!('sel' in extra)) ui.sel = null;
      resetCalApp(ui.sel || M.today());
    }
    save('raptor.tab', tab === 'filtri' || tab === 'filtro' ? 'naviga' : tab);
    if (ui.project) save('raptor.openProject', ui.project);
    $('#main').scrollTop = 0;
    presa.on = presa.giu = false;   // chiesto adesso: non aspetta l'inerzia
    render();
  }

  // Raptor ruggisce quando chiudi un task.
  let moodTimer = null;
  function roar() {
    ui.mood = 'roar';
    clearTimeout(moodTimer);
    moodTimer = setTimeout(() => { ui.mood = 'idle'; render(); }, 1000);
  }
  function toggle(id) {
    const before = S.task(id);
    buzz(8);
    if (before && before.status !== 'done' && !readOnly(before.project_id)) roar();
    // Annulla rimette com'erano discendenti (chiusi o riaperti con lui) e antenati (riaperti).
    const kids = [...S.descendants(id), ...S.ancestors(id)].map((k) => ({ id: k.id, status: k.status }));
    const r = S.toggleDone(id);
    maybeUndo(r, kids, before && before.status);
  }

  // ── Eventi principali ───────────────────────────────────────
  document.addEventListener('click', (e) => {
    if (drag.justDropped) return;
    // Selezione multipla: mentre si seleziona (o con Ctrl/⌘) un tocco sceglie il task.
    const pk = e.target.closest('#main [data-open], #main [data-toggle]');
    if (pk && (selOn() || ((e.ctrlKey || e.metaKey) && !S.isApp))) { e.preventDefault(); return pick(pk.dataset.open || pk.dataset.toggle); }
    const t = e.target.closest('[data-pmore],[data-ptw],[data-pfav],[data-psubs],[data-open-ev],[data-new-ev],[data-open-alarm],[data-quick],[data-twisty],[data-toggle],[data-open],[data-tab],[data-proj],[data-act],[data-day],[data-goday],[data-cal],[data-projview],[data-new-date],[data-new-col],[data-coledit],[data-sectw],[data-secmenu],[data-secadd]');
    if (!t || t.closest('dialog') || t.closest('#intro') || t.closest('.ctx')) return;
    if (t.dataset.pmore) { e.preventDefault(); return projectMenuFrom(t, t.dataset.pmore, e); }
    if (t.dataset.ptw) { e.preventDefault(); togglePref('closed', t.dataset.ptw); return; }
    if (t.dataset.pfav) return toggleFav(t.dataset.pfav);
    if (t.dataset.psubs) return togglePref('nosubs', t.dataset.psubs);
    if (t.dataset.openEv) return openEvent(S.event(t.dataset.openEv), {}, t.dataset.evDay);
    if (t.dataset.newEv) return openEvent(null, { start_date: t.dataset.newEv, end_date: t.dataset.newEv });
    if (t.dataset.openAlarm) return openAlarm(S.alarm(t.dataset.openAlarm), {}, t.dataset.alDay);
    if (t.dataset.quick) { const [k, id] = t.dataset.quick.split(':'); return quickDate(id, k); }
    if (t.dataset.twisty) { refocusTwisty = t.dataset.twisty; return S.setCollapsed(refocusTwisty, !S.isCollapsed(refocusTwisty)); }
    if (t.dataset.toggle) return toggle(t.dataset.toggle);
    if (t.dataset.open) return openTask(S.task(t.dataset.open));
    // Un pulsante della barra in basso, tranne Cerca, chiude la ricerca anche senza testo.
    if (t.closest('.tabs') && t.dataset.act !== 'search' && $('#searchBox').classList.contains('on')) closeSearch();
    if (t.dataset.tab) { if (ui.q) closeSearch(); return go(t.dataset.tab, t.dataset.tab === 'prossimi' ? {} : { sel: null }); }
    if (t.dataset.proj) return go('progetto', { project: t.dataset.proj });
    if (t.dataset.day) {
      ui.sel = ui.sel === t.dataset.day ? null : t.dataset.day;
      if (appNav()) {
        if (!calApp.exp) {
          calApp.vista = RC.lunediDi(t.dataset.day);
          if (!calApp.win || !calApp.win.settimane.some((s) => s.lunedi === calApp.vista)) calApp.centro = calApp.vista;
        }
        return render();
      }
      const d = M.parseYmd(t.dataset.day);
      if (ui.cal === 'month') ui.month = { y: d.getFullYear(), m: d.getMonth() };
      return render();
    }
    if (t.dataset.goday && hourOn() && ui.tab !== 'oggi') {
      hourView.day = t.dataset.goday; hourView.mode = '1';
      return render();
    }
    if (t.dataset.goday) { const d = M.parseYmd(t.dataset.goday); return go('prossimi', { sel: t.dataset.goday, month: { y: d.getFullYear(), m: d.getMonth() } }); }
    if (t.dataset.cal) { ui.cal = t.dataset.cal; save('raptor.cal', ui.cal); if (ui.cal === 'week' && ui.sel && (ui.sel <= M.today() || ui.sel > M.addDays(M.today(), 7))) ui.sel = null; return render(); }
    if (t.dataset.projview) return setProjView(t.dataset.projview);
    if (t.dataset.newCol) {
      const c = t.dataset.newCol === NO_SEC ? null : S.section(t.dataset.newCol);
      const lane = Number(t.dataset.newLane);
      return openTask(null, { status: (c && c.config.rules.status !== 'done' && c.config.rules.status) || 'todo', section: c ? c.id : null, assignees: lane ? [lane] : [] });
    }
    if (t.dataset.coledit) return openColEdit(ui.project, t.dataset.coledit);
    // Sezioni nell'Elenco (B4): comprimere è personale e vale anche in sola lettura.
    if (t.dataset.sectw) { refocusSec = t.dataset.sectw; return S.setSectionCollapsed(refocusSec, !S.sectionCollapsed(refocusSec)); }
    if (t.dataset.secmenu) return sectionMenu(ui.project, t.dataset.secmenu);
    if (t.dataset.secadd) {
      const sec = t.dataset.secadd === NO_SEC ? null : t.dataset.secadd;
      if (appNav()) return apriAggiunta({ ...composeDefaults(), ...(sec ? { section_id: sec } : {}) });
      return openTask(null, { ...composeDefaults(), section: sec });
    }
    if (t.dataset.newDate) return openTask(null, { due_date: t.dataset.newDate });
    const a = t.dataset.act;
    if (a === 'searchDone') { ui.qDone = true; render(); }
    if (a === 'toggleDone') { ui.showDone = !ui.showDone; render(); }
    if (a === 'toggleNoDate') { ui.showNoDate = !ui.showNoDate; save('raptor.noDate', ui.showNoDate ? '1' : '0'); render(); }
    if (a === 'calToggle') { if (calApp.ingoia) { calApp.ingoia = false; return; } calToggleApp(); }
    if (a === 'calToday') { ui.sel = null; calApp.centro = calApp.vista = RC.lunediDi(M.today()); calApp.apertura = { lunedi: calApp.vista, sel: null }; calApp.scrollY = null; render(); }
    if (a === 'calPrev' || a === 'calNext') { const d = new Date(ui.month.y, ui.month.m + (a === 'calNext' ? 1 : -1), 1); ui.month = { y: d.getFullYear(), m: d.getMonth() }; render(); }
    if (a === 'allDays') { ui.sel = null; render(); }
    if (a === 'gToday') gToToday();
    if (a === 'gDay' || a === 'gWeek') { ui.gZoom = a === 'gWeek' ? 'week' : 'day'; save('raptor.gZoom', ui.gZoom); render(); }
    if (a === 'gDone') { ui.gDone = !ui.gDone; render(); }
    if (a === 'back') go(parentTab());
    if (a === 'inbox') go('progetto', { project: inboxKey() });
    if (a === 'navFilters') go('filtri');
    if (a === 'filtro') go('filtro', { savedFilter: null, filter: t.dataset.k });
    if (a === 'openFilter') go('filtro', { savedFilter: t.dataset.k, filter: '' });
    if (a === 'newFilter') editFilter();
    if (a === 'editFilter') editFilter(S.filter(t.dataset.k));
    if (a === 'filterView') { save('raptor.filterView.' + (ui.savedFilter || 'quick'), t.dataset.k); return render(); }
    if (a === 'activity') openActivity();
    if (a === 'workloadAll') openWorkload();
    if (a === 'guide') openGuide();
    if (a === 'tips') openTips();
    if (a === 'newProject') openProjectForm(null);
    if (a === 'newSub') openProjectForm(null, { parent: ui.project });
    if (a === 'archive') openArchive();
    if (a === 'trash') openTrash();
    if (a === 'reorder') { ui.reorder = !ui.reorder; render(); }
    if (a === 'cmd') openCmd();
    if (a === 'listMenu') {
      const web = !appNav(), prog = ui.tab === 'progetto', pid = prog && S.project(ui.project) ? ui.project : null, p = pid && currentProject();
      const k = viewKey();
      pickSheet('Menu', [...(k ? [sortItem(k)] : []),
        ...(p && canSwim(p) ? [{ label: 'Corsie per persona', sub: ui.swim ? 'Mostrate' : 'Nascoste', run: toggleSwim }] : []),
        ...(p?.people?.length > 1 ? [{ label: 'Carico di lavoro', sub: `${p.people.length} persone`, run: () => openWorkload(pid) }] : []),
        ...(prog || ui.tab === 'oggi' || ui.tab === 'prossimi' ? [{ label: 'Modifica come testo', run: editAsText }, { label: 'Seleziona più task', run: selectMore }, { label: 'Registro attività', run: () => openActivity() }] : []),
        ...(ui.tab === 'oggi' ? [{ label: 'La tua settimana', run: openStats }] : []),
        ...(ui.tab === 'progetti' && !ui.reorder ? [{ label: 'Nuovo progetto', run: () => openProjectForm(null) }] : []),
        ...(projectItems(pid) ? [{ label: 'Menu del progetto', run: () => openProjectSheet(pid) }] : []),
        ...(pid && !readOnly(pid) ? [{ label: 'Aggiungi sezione', run: () => addColumn(pid) }] : []),
        ...(pid && S.archivedSections(pid).length ? [{ label: 'Sezioni archiviate', sub: String(S.archivedSections(pid).length), run: () => openArchivedSections(pid) }] : []),
        ...(web ? [{ label: 'Barra comandi', run: openCmd }, { label: 'Impostazioni', sub: needsAttention() ? 'Da controllare' : '', run: openSettings }] : [])]);
    }
    if (a === 'hourToggle') return hourToggle();
    if (a === 'hourUndated') { hourView.undated = !hourView.undated; return render(); }
    if (a === 'hourMenu') return pickSheet('Visualizza', [
      { label: 'Occorrenze future', sub: hourView.future ? 'Mostrate' : 'Nascoste', run: () => { hourView.future = !hourView.future; render(); } },
      { label: 'Task completati', sub: ui.showDone ? 'Mostrati' : 'Nascosti', run: () => { ui.showDone = !ui.showDone; render(); } },
      // In un filtro gli eventi non ci sono: nasconderne un calendario non si vedrebbe.
      ...(ui.tab === 'filtro' ? [] : S.calendars()).map((c) => ({ label: calName(c), dot: c.color || EV_COLOR, sub: c.hidden ? 'Nascosto' : 'Mostrato', run: () => setCalOn(c.id, !!c.hidden) })),
    ]);
    if (a === 'sortMenu' && viewKey()) sortSheet(viewKey());
    if (a === 'settings') openSettings();
    if (a === 'search') toggleSearch();
    if (a === 'conflicts') openConflicts();
    if (a === 'newTask') newItem();
    if (a === 'alarms') showAlarms();
    if (a === 'newAlarm') openAlarm(null);
    if (a === 'theme') setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');
    if (a === 'paneToday' || a === 'panePrev' || a === 'paneNext') {
      const now = new Date(), cur = ui.pane || { y: now.getFullYear(), m: now.getMonth() };
      const d = a === 'paneToday' ? now : new Date(cur.y, cur.m + (a === 'paneNext' ? 1 : -1), 1);
      ui.pane = { y: d.getFullYear(), m: d.getMonth() };
      renderPane();
    }
    if (a === 'colNew' || a === 'secNew') addColumn(ui.project);
    if (a === 'secArchived') openArchivedSections(ui.project);
    if (a === 'compose') newItem();
    if (a === 'intro') playIntro();
    if (a === 'stats') openStats();
    if (a === 'workload') openWorkload(ui.project);
    if (a === 'templates') openTemplates();
    if (a === 'copyNow') openExport();
    if (a === 'copyLater') { setCopyState({ later: Date.now() + 3 * 86400000 }); render(); }
    if (a === 'swim') toggleSwim();
    if (a === 'lateToToday') {
      const moved = today().late.filter((x) => x.due_date < M.today()).map((x) => ({ id: x.id, due_date: x.due_date }));
      for (const m of moved) S.saveTask({ id: m.id, due_date: M.today() });
      toast(`${moved.length === 1 ? 'Spostato' : 'Spostati'} a oggi: ${moved.length}`, 'Annulla', () => { for (const m of moved) S.saveTask(m); });
    }
  });

  function maybeUndo(t, kids = [], was = 'todo') {
    if (!t) return;
    const undoKids = () => { for (const k of kids) if (S.task(k.id) && S.task(k.id).status !== k.status) S.saveTask(k); };
    // Chiuso un task: chi lo aspettava può partire.
    const free = t.status === 'done' ? PL.dependents(t.id, S.tasks()).filter((d) => d.status !== 'done' && !PL.blockers(d, S.task).length) : [];
    const tail = free.length === 1 ? ` · ora tocca a «${free[0].title}»` : free.length ? ` · ${free.length} task sbloccati` : '';
    if (t.status === 'done') toast(`Fatto: ${t.title}${tail}`, 'Annulla', () => { S.saveTask({ id: t.id, status: was === 'doing' ? 'doing' : 'todo' }); undoKids(); }, true);
    else if (t.repeat !== 'none' && t.due_date && was !== 'done') toast(`Prossima volta: ${relDate(t.due_date)}`, null, null, true);
    else if (was === 'done') toast(`Di nuovo da fare: ${t.title}`, 'Annulla', () => { S.toggleDone(t.id); undoKids(); });
  }

  function composeDefaults() {
    if (ui.tab === 'progetto') return { project_id: ui.project === 'none' ? null : ui.project };
    if (ui.tab === 'prossimi' && ui.sel) return { due_date: ui.sel };
    if (ui.tab === 'oggi') return { due_date: M.today() };
    return {};
  }
  // ── Scrittura veloce nella barra in basso ───────────────────
  // Si scrive lì e Invio aggiunge. Il pulsante dei dettagli apre il pannello.
  // «/sezione»: del progetto scritto con #, o di quello da cui si aggiunge (o l'In arrivo); non per i sottotask.
  const qContesto = () => (qa.open ? qaScelte : composeDefaults());
  const qOpzioni = (extra) => {
    const d = qContesto(), sec = qa.open ? qaScelte.secMenu : null, par = d.parent_id ? S.task(d.parent_id) : null;
    // Un sottotask segue il task in cima: «#progetto» e «/sezione» restano testo.
    return { projects: par ? [] : S.projects(), newProjects: !par, peopleForProject: people, me: S.me(), labels: allLabels(), ignore: qaTieni,
      sections: par ? [] : S.allSections(), project_id: (par || d).project_id || S.inbox()?.id || null, ...(d.dataDalChip ? { due_date: d.due_date, due_time: d.due_time, chip: true, chipTime: d.oraDalChip } : {}), ...extra, createSections: sec?.nuovo ? [sec.nuovo] : [] };
  };
  const qParse = (extra) => P.parse($('#quick').value, qOpzioni(extra));
  function paintQuick() {
    const text = $('#quick').value;
    if (!text.trim()) qaTieni = [];
    const r = text.trim() ? qParse() : null;
    $('#qAdd').disabled = !!r && !r.title;
    if (qa.open) paintQa(r);   // l'Aggiunta rapida aperta si ridisegna con la barra
  }
  // Il punto dove è stato lasciato il + (d.place, F1) vale ancora per il task
  // scritto (f: giorno, padre, progetto e sezione finali)? Data, #progetto o padre
  // scritti nel testo possono portarlo altrove: allora entra con la regola.
  function placeValid(d, f) {
    const k = d.place?.key;
    // Server che non conosce l'ordine manuale, o nessun punto: niente.
    if (!k || !S.manualSupported()) return false;
    // Oggi: solo se il task resta per oggi.
    if (k === 'today') return f.due_date === M.today();
    // Prossimi: solo se resta nel giorno dove è stato lasciato.
    if (k === 'upcoming') return f.due_date === d.due_date;
    // Sottotask: solo se resta figlio di quel padre.
    if (k.startsWith('task:')) return k === 'task:' + (f.parent_id || '');
    // Progetto: radice dello stesso progetto e della stessa sezione.
    if (k.startsWith('project:')) return !f.parent_id && k === projKey(f.project_id) && (f.section_id || null) === (d.section_id || null);
    return true;
  }
  // I campi scritti da chi crea il task, che prevalgono sulle regole della sezione:
  // la priorità anche se è «nessuna», l'avviso solo se scelto (anche «Nessuno»).
  const scelti = (fields, priorita, avviso) => ({ explicit: [...M.explicitFields(fields).filter((k) => k !== 'remind'), ...(priorita ? ['priority'] : []), ...(avviso ? ['remind', 'remind_offset'] : [])] });
  const oraAvviso = (t) => t.remind_offset ? qaPrima(t.remind_offset) : ' ' + M.stamp(M.computeRemindAt(t)).slice(11);
  const tipoAvviso = (rows) => rows.some((r) => r.type === 'alarm') ? 'alarm' : rows.length ? 'notify' : 'none';
  const righeQa = (r, s) => M.uniqueReminders([
    ...(r?.reminders || []),
    ...(s.remind && s.remind !== 'none' ? [{ type: s.remind, offset_min: s.remind_offset || 0 }] : []),
  ]);
  const descriviAvvisi = (rows, t) => {
    if (rows.length > 1) return rows.length + ' promemoria';
    const [r] = rows;
    if (!r) return '';
    return remTipo(r) + (r.at ? ' ' + r.at.slice(11) : oraAvviso({ ...t, remind: r.type, remind_offset: r.offset_min }));
  };
  // La sezione che c'è già in cui entra il task scritto: quella del menu / o di
  // «/», se no quella da cui si aggiunge; solo se è del progetto del task.
  function qaSezione(r, d, project_id) {
    const ms = qa.open ? qaMenuSezione(r) : null;
    const id = ms?.id && S.section(ms.id) ? ms.id : r?.section_id || (r?.tokens.some((t) => t.kind === 'section') ? null : d.section_id) || null;
    return id && S.section(id)?.project_id === project_id ? id : null;
  }
  // poi: chi chiama chiede il permesso delle notifiche per conto suo.
  function quickSave(poi = false) {
    const text = $('#quick').value.trim();
    if (!text) return qa.open ? $('#quick').focus() : openTask(null, composeDefaults());
    // Sotto un padre si scrive un sottotask, anche se comincia con «Evento» o «Sveglia».
    if (!(qa.open && qaScelte.parent_id) && quickOther(text)) return;
    let r = qParse();
    if (!r.title) { paintQuick(); return $('#quick').focus(); }
    // Nell'Aggiunta rapida valgono anche le scelte dei chip e il padre del + trascinato.
    const d = qa.open ? qaScelte : composeDefaults();
    const par = d.parent_id ? S.task(d.parent_id) : null;
    // Il sottotask sta nel progetto del padre. Il progetto scelto dal menu # vale finché la sua parola resta nel testo.
    const mp = qa.open ? qaMenuProgetto(r) : null;
    let project_id;
    if (par) project_id = par.project_id || null;
    else if (mp?.id) project_id = mp.id;
    else if (mp?.nuovo) project_id = createProjectFromText({ project_name: mp.nuovo });
    else {
      project_id = r.project_id || d.project_id || S.inbox()?.id || null;
      if (!r.project_id && r.project_name) project_id = createProjectFromText(r);
    }
    // Sezione: quella scritta con «/» (o scelta dal menu), solo se è del progetto del task; «+ Aggiungi sezione» la crea qui.
    // Senza «/» vale la sezione da cui si aggiunge («+ Aggiungi task» o il + lasciato in una sezione).
    let section_id = null, senzaPosto = false;
    if (!par && project_id) {
      const ms = qa.open ? qaMenuSezione(r) : null;
      if (ms?.nuovo && r.section_missing) {
        const x = S.saveSection({ project_id, name: ms.nuovo, config: {} });
        // Sezione che non si può creare (20 già attive): «/nome» resta nel titolo.
        if (x) section_id = x.id; else { senzaPosto = true; qaScelte.secMenu = null; r = qParse(); }
      } else section_id = qaSezione(r, d, project_id);
    }
    const g = qa.open ? qaGiorno(r, d) : { due: r.due_date || d.due_date || null, ora: r.due_time };
    let due = g.due;
    const written = righeQa(r, d);
    if (written.some((w) => !w.at) && !due) due = M.today();
    // +nome vale solo per le persone del progetto del task.
    const ps = people(project_id).map((x) => x.id);
    const assignees = (r.assignees || []).filter((id) => ps.includes(id));
    if (r.assignees?.length > assignees.length) setTimeout(() => toast(project_id ? 'Si assegna solo a chi è nel progetto' : 'Per assegnare scegli un progetto condiviso (#progetto)'), 2600);
    const notes = qa.open ? $('#qaNotes').value.trim() : '';
    // Dal + lasciato sulla linea del livello: subito dopo il fratello sopra (d.after).
    // Con l'ordine manuale (F1) il task nasce nel punto della lista dove è stato lasciato il + (d.place): S.placeNew.
    const pl = placeValid(d, { due_date: due, parent_id: par ? par.id : null, project_id, section_id }) ? d.place : null;
    const pos = !pl && 'after' in d ? M.positionAfter(par ? par.id : null, d.after, S.tasks(), { projectId: project_id }) : null;
    const fields = { title: r.title, notes, due_date: due, due_time: due ? g.ora : null, project_id, parent_id: par ? par.id : null, deadline: r.deadline || d.deadline || null, ...M.settleDuration(r.duration ? r : d), status: d.status || 'todo',
      ...M.settleRepeat(r), priority: r.tokens.some((t) => t.kind === 'priority') ? r.priority : d.priority || 0, assignees, labels: M.uniqueLabels([...(d.labels || []), ...(r.labels || [])]),
      ...(section_id ? { section_id } : {}), ...(pos != null ? { position: pos } : {}) };
    const options = { ...scelti(fields, r.tokens.some((t) => t.kind === 'priority'), !!d.remind), written,
      ...(d.remind && { standard: 'none' }) };
    const saved = pl ? S.placeNew(pl.key, pl.ids, pl.index, fields, options) : S.saveTask(fields, options);
    // Dopo l'invio l'Aggiunta rapida resta aperta e vuota, con le scelte dell'apertura;
    // dalla linea, il task seguente va dopo quello appena aggiunto.
    if (qa.open && 'after' in qaInizio) qaInizio.after = saved.id;
    if (qa.open && pl && qaInizio.place) qaInizio.place = { ...pl, ids: [...pl.ids.slice(0, pl.index), saved.id, ...pl.ids.slice(pl.index)], index: pl.index + 1 };
    if (qa.open) { qaScelte = { ...qaInizio }; $('#qaNotes').value = ''; qaStato('meta'); }
    $('#quick').value = ''; paintQuick();
    const mine = S.myReminders(saved.id), desc = descriviAvvisi(mine, saved);
    const msg = `Aggiunto${par ? ` sotto «${par.title}»` : saved.due_date ? ' a ' + relDate(saved.due_date).toLowerCase() + (saved.due_time ? ' ' + saved.due_time : '') : ''}${desc ? ' · ' + desc : ''}: ${saved.title}`;
    if (qa.open) { $('#quick').focus(); toast(msg, 'Mostra', () => qaMostra(saved.id)); }
    else toast(msg, 'Apri', () => openTask(S.task(saved.id)));
    // Con l'Aggiunta rapida ancora aperta, «Apri» la chiude prima, come «Mostra».
    // Il chip ha già chiesto alla scelta: qui si insiste solo per un avviso scritto.
    if (!poi) permessiAvviso(tipoAvviso(mine), !written.length);
    if (senzaPosto) setTimeout(() => toast(`Al massimo ${M.SECTION_MAX} sezioni per progetto`), 2600);
    if (r.place && !Number.isFinite(r.place.lat)) setTimeout(() => toast(`Luogo «${r.place.name}» da impostare: apri il task`, 'Apri', () => (qa.open ? qaMostra(saved.id) : openTask(S.task(saved.id)))), 2600);
    return saved;
  }
  $('#quick').addEventListener('input', paintQuick);
  // Incollare più righe nella barra: si apre Scrivi in blocco, una riga per task.
  $('#quick').addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') || '';
    if (text.split(/\r?\n/).filter((l) => l.trim()).length < 2) return;
    e.preventDefault();
    const before = $('#quick').value.trim();
    $('#quick').value = ''; paintQuick();
    openBulk({ text: (before ? before + '\n' : '') + text });
  });
  $('#quick').addEventListener('keydown', (e) => { if (e.key === 'Escape' && !qa.open) { $('#quick').value = ''; paintQuick(); $('#quick').blur(); } });
  $('#composer').addEventListener('submit', (e) => { e.preventDefault(); quickSave(); });
  // Dettagli: il pannello completo con quello che hai già scritto.
  $('#qMore').addEventListener('click', () => {
    const text = $('#quick').value;
    openTask(null, composeDefaults());
    if (text.trim()) { $('#fTitle').value = text; keepText = []; liveParse(); $('#quick').value = ''; paintQuick(); }
  });

  // ── Aggiunta rapida (app sotto i 1280px, #96, T8 #46) ───────
  // Il + apre #qaSheet sulla tastiera. Il #composer della barra entra nel
  // foglio (parser, incolla più righe, dettatura, invio) e alla chiusura torna
  // nella barra, vuoto. Le parole capite si colorano in uno specchio sotto il
  // campo (#qSpecchio, il testo del campo è trasparente) con le posizioni dei
  // token del parser. I chip mostrano quello che il parser ha capito o, se nel
  // testo non c'è, la scelta fatta dal chip (qaScelte); scegliere da un chip
  // toglie dal testo le parole di quel tipo, così vale una cosa sola.
  // Fuori dall'app il + apre il pannello del task, come prima.
  const qa = $('#qaSheet');
  // qaTieni: le parole toccate, che restano nel titolo.
  let qaScelte = {}, qaInizio = {}, qaEsteso = false, qaTieni = [];
  function qaStato(s) {
    qaEsteso = s === 'tutto';
    qa.classList.toggle('qaEsteso', qaEsteso);
    const ex = $('#qaExtra');
    ex.setAttribute('aria-hidden', String(!qaEsteso));
    if (!qaEsteso && qa.open && ex.contains(document.activeElement)) $('#quick').focus();
  }
  const QA_PROMEMORIA = [['notify', 0, 'All\'orario del task'], ['notify', 15, 'Notifica 15 min prima'], ['notify', 60, 'Notifica 1 ora prima'],
    ['alarm', 0, 'Sveglia all\'orario del task'], ['alarm', 15, 'Sveglia 15 min prima'], ['alarm', 60, 'Sveglia 1 ora prima'], ['none', 0, 'Nessuno']];
  const qaPrima = (m) => (!m ? '' : m < 60 ? ` ${m} min prima` : ` ${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''} prima`);
  function apriAggiunta(def) {
    qaInizio = { ...def };
    qaScelte = { ...def };
    qaStato('meta');
    $('#qaNotes').value = '';
    $('#qaChiedi').hidden = true;
    $('#qaCampo').append($('#composer'));
    document.body.classList.add('qaOpen');
    if (!qa.open) qa.showModal();
    paintQuick();
    $('#quick').focus();
  }
  // Lo specchio di un campo: il suo testo con le parole capite colorate.
  function paintSpecchio(q, box, tokens) {
    const text = q.value;
    let html = '', at = 0;
    for (const t of tokens) {
      if (t.start < at) continue;
      html += esc(text.slice(at, t.start)) + `<mark data-keep="${esc(t.text)}">${esc(text.slice(t.start, t.end))}</mark>`;
      at = t.end;
    }
    box.innerHTML = html + esc(text.slice(at));
    box.scrollLeft = q.scrollLeft;
  }
  // La parola colorata toccata in un campo, da lasciare nel titolo. Il tocco arriva al campo.
  const parolaToccata = (e, box) => $$('mark', box).find((m) => { const b = m.getBoundingClientRect(); return e.clientX >= b.left && e.clientX <= b.right; })?.dataset.keep;
  function paintQa(r) {
    const q = $('#quick'), text = q.value;
    qa.classList.toggle('scritto', !!text.trim());
    $('#qAdd').disabled = !r || !r.title;
    paintSpecchio(q, $('#qSpecchio'), r ? r.tokens : []);
    paintQaChips(r);
    paintQaMenu();
  }
  function paintQaChips(r) {
    const s = qaScelte;
    const par = s.parent_id ? S.task(s.parent_id) : null;
    const mp = qaMenuProgetto(r);
    const p = mp ? (mp.id ? S.project(mp.id) : null) : r?.project_id ? S.project(r.project_id) : !r?.project_name && s.project_id ? S.project(s.project_id) : null;
    const nuovo = mp ? mp.nuovo || '' : !p && r?.project_name ? r.project_name : '';
    // La sezione in cui entrerà il task: la sua regola può decidere il promemoria.
    const sid = par || nuovo ? null : qaSezione(r, s, p?.id || S.inbox()?.id);
    const g = qaGiorno(r, s), written = righeQa(r, s);
    const timed = { due_date: g.due, due_time: g.ora, repeat: r?.repeat };
    const standard = s.remind ? 'none' : M.sectionReminder(S.section(sid), []) || undefined;
    const reminders = M.newReminders(timed, S.me(), written, Date.now(), standard);
    let due = g.due;
    // La data messa da un promemoria scelto; quella di una regola arriva col salvataggio.
    if (written.some((w) => !w.at) && !due) due = M.today();
    const dr = M.dataRiga({ status: 'todo', due_date: due, due_time: g.due ? g.ora : null, ...M.settleDuration(r?.duration ? r : s) });
    const deadline = r?.deadline || s.deadline;
    const remL = descriviAvvisi(reminders, { due_date: due || M.today(), due_time: g.ora });
    const prio = r?.priority || s.priority || 0;
    $('#qaChips').innerHTML = `<button type="button" class="qaChip" id="qaPiu" data-qa="altro" aria-label="Altre azioni">${ic('plus')}</button>`
      + (par ? `<span class="qaChip on">${ic('sub')}Sotto «${esc(par.title)}»</span>` : '')
      + (s.labels || []).map((l) => `<span class="qaChip on">%${esc(l)}</span>`).join('')
      + `<button type="button" class="qaChip${dr ? ' on ' + dr.tono : ''}" id="qaData" data-qa="data">${ic('cal')}${dr ? esc(dr.testo) : 'Data'}</button>`
      + `<button type="button" class="qaChip${remL ? ' on avviso' : ''}" id="qaPromemoria" data-qa="promemoria">${ic(tipoAvviso(reminders) === 'alarm' ? 'alarm' : 'bell')}${remL || 'Promemoria'}</button>`
      + `<button type="button" class="qaChip${prio ? ' on pr' + prio : ''}" id="qaPriorita" data-qa="priorita"${prio ? ` aria-label="Priorità ${M.PRIORITY_LABEL[prio].toLowerCase()}"` : ''}>${ic('flag')}${prio ? 'P' + prio : 'Priorità'}</button>`
      + (deadline ? `<button type="button" class="qaChip on" id="qaScadenza" data-qa="scadenza">${ic('clock')}Entro ${esc(relDate(deadline).toLowerCase())}</button>` : '')
      + (par ? '' : `<button type="button" class="qaChip${p || nuovo ? ' on' : ''}" id="qaProgetto" data-qa="progetto">${p ? `<i class="pdot" style="background:${esc(p.color)}"></i>${esc(p.name)}` : `# ${esc(nuovo || 'In arrivo')}`}</button>`);
    $('#qaExtraScadenza').hidden = !!s.deadline;
  }
  // Giorno e ora: vince il testo. Il giorno scelto dal chip Data vale anche con
  // un'ora scritta senza giorno («alle 9»), che il parser metterebbe a oggi o
  // domani; s.due_time è l'ora di un giorno tolto dal chip («domani sera»), che
  // cade se poi si scrive un altro giorno, o quella scelta nel selettore (oraDalChip).
  function qaGiorno(r, s) {
    const giorno = r?.tokens.some((t) => t.kind === 'date' || t.kind === 'repeat');
    const dalChip = s.dataDalChip && !giorno;
    // Tolto dal testo il giorno a cui era legata, l'ora scelta vale per oggi.
    const oggi = s.oraDalChip && s.due_time ? M.today() : null;
    return { due: (dalChip ? s.due_date || r?.due_date : r?.due_date || s.due_date) || oggi, ora: r?.due_time || (dalChip || s.oraDalChip ? s.due_time : null) || null };
  }
  // Progetto scelto dal menu # (esistente o da creare): vale finché la sua
  // parola resta nel testo, così #Cas non finisce in «Casa (prova)» per prefisso
  // e «Casa (prova)» non in «Casa prova».
  function qaMenuProgetto(r) {
    const m = qaScelte.progMenu;
    return m && r?.tokens.some((t) => t.kind === 'project' && t.text === m.tok) ? m : null;
  }
  // Sezione scelta dal menu / (esistente o da creare): vale finché la sua parola resta nel testo.
  function qaMenuSezione(r) {
    const m = qaScelte.secMenu;
    return m && r?.tokens.some((t) => t.kind === 'section' && t.text === m.tok) ? m : null;
  }
  // Il progetto di destinazione per il menu /: scelto col menu #, scritto con #, o quello di contesto (o l'In arrivo).
  function qaProgettoSezioni() {
    const r = qParse(), mp = qaMenuProgetto(r);
    if (mp) return mp.id || null;
    if (r.project_id) return r.project_id;
    if (r.project_name) return null;
    return (qaScelte.parent_id && S.task(qaScelte.parent_id) || qaScelte).project_id || S.inbox()?.id || null;
  }
  // # (progetti), % (etichette), + (persone) o / (sezioni) appena prima del cursore: il menu sopra il campo.
  function qaParola() {
    const q = $('#quick');
    const prima = q.value.slice(0, q.selectionStart ?? q.value.length);
    const m = /(?:^|\s)([#%+/])([^\s#%+/]*)$/.exec(prima);
    return m ? { segno: m[1], cerca: m[2], da: prima.length - m[2].length - 1, a: prima.length } : null;
  }
  function paintQaMenu() {
    const box = $('#qaMenu'), w = qaParola();
    box.innerHTML = '';
    box.hidden = !w;
    if (!w) return;
    if (w.segno === '/') return paintQaSezioni(box, w);
    if (w.segno === '#' && qaScelte.parent_id) { box.hidden = true; return; }
    const progetti = w.segno === '#', persone = w.segno === '+';
    const k = fold(w.cerca).replace(/\s+/g, '');
    const nomi = progetti ? S.projects().map((p) => ({ nome: p.name, colore: p.color, id: p.id }))
      : persone ? people(qaProgettoSezioni()).map((p) => ({ nome: p.name, token: p.username || p.name.replace(/\s+/g, ''), colore: labelColor(p.name) }))
        : allLabels().map((l) => ({ nome: l, colore: labelColor(l) }));
    const trovati = nomi.filter((x) => fold(x.nome).replace(/\s+/g, '').includes(k) || (x.token && fold(x.token).includes(k)))
      .sort((a, b) => fold(b.nome).startsWith(k) - fold(a.nome).startsWith(k)).slice(0, 6);
    box.setAttribute('aria-label', progetti ? 'Progetti' : persone ? 'Persone' : 'Etichette');
    box.innerHTML = trovati.map((x) => `<button type="button" data-qa-nome="${esc(x.nome)}"${x.token ? ` data-qa-token="${esc(x.token)}"` : ''}${x.id ? ` data-qa-id="${esc(x.id)}"` : ''}><i class="pdot" style="background:${esc(x.colore)}"></i>${esc(x.nome)}</button>`).join('')
      + (!persone && w.cerca && !nomi.some((x) => fold(x.nome) === fold(w.cerca)) ? `<button type="button" data-qa-nome="${esc(w.cerca)}" data-qa-nuovo>${ic('plus')}Aggiungi ${progetti ? 'progetto' : 'etichetta'} «${esc(w.cerca)}»</button>` : '');
    box.hidden = !box.innerHTML;
  }
  // Menu /: le sezioni attive del progetto di destinazione filtrate, e «+ Aggiungi sezione» se ce n'è posto.
  // Senza un progetto con sezioni (o su un sottotask) il menu non c'è: «/…» resta testo.
  function paintQaSezioni(box, w) {
    const d = qaScelte, pid = d.parent_id ? null : qaProgettoSezioni();
    const nuovoProg = !d.parent_id && !pid && qParse().project_name;
    if (!pid && !nuovoProg) { box.hidden = true; return; }
    const k = fold(w.cerca).replace(/[\s_]+/g, '');
    const nomi = pid ? S.sections(pid) : [];
    const trovati = nomi.filter((x) => fold(x.name).replace(/\s+/g, '').includes(k)).slice(0, 6);
    const posto = !pid || M.canAddSection(S.allSections(), pid);
    box.setAttribute('aria-label', 'Sezioni');
    box.innerHTML = trovati.map((x) => `<button type="button" data-qa-nome="${esc(x.name)}" data-qa-id="${esc(x.id)}">${esc(x.name)}</button>`).join('')
      + (w.cerca && posto && !nomi.some((x) => fold(x.name) === fold(w.cerca.replace(/_/g, ' '))) ? `<button type="button" data-qa-nome="${esc(w.cerca.replace(/_/g, ' '))}" data-qa-nuovo>${ic('plus')}Aggiungi sezione «${esc(w.cerca.replace(/_/g, ' '))}»</button>` : '');
    box.hidden = !box.innerHTML;
  }
  // Scelta dal menu: la parola diventa #Nome, %nome, /nome o +nome come la legge il parser,
  // con _ al posto degli spazi. Per i progetti si ricorda anche quale (o che
  // va creato): il parser da solo ritroverebbe per prefisso o per lettere.
  function qaScegli(b) {
    const w = qaParola();
    if (!w) return;
    const q = $('#quick'), nome = b.dataset.qaNome;
    const ins = w.segno + (b.dataset.qaToken || nome).trim().replace(/\s+/g, '_').replace(w.segno === '#' || w.segno === '+' ? /[^\p{L}\p{N}_\-.]/gu : /[^\p{L}\p{N}_\-]/gu, '') + ' ';
    if (w.segno === '#') qaScelte.progMenu = b.dataset.qaId ? { tok: ins.trim(), id: b.dataset.qaId } : { tok: ins.trim(), nuovo: nome.replace(/_+/g, ' ').trim() };
    if (w.segno === '/') qaScelte.secMenu = b.dataset.qaId ? { tok: ins.trim(), id: b.dataset.qaId } : { tok: ins.trim(), nuovo: nome.replace(/_+/g, ' ').trim() };
    const dopo = q.value.slice(w.a).replace(/^\S*\s*/, '');
    q.value = q.value.slice(0, w.da) + ins + dopo;
    q.focus();
    q.setSelectionRange(w.da + ins.length, w.da + ins.length);
    paintQuick();
  }
  function qaTogli(kinds) {
    const q = $('#quick');
    if (!q.value.trim()) return;
    let v = q.value;
    for (const t of qParse().tokens.filter((x) => kinds.includes(x.kind)).sort((a, b) => b.start - a.start)) v = v.slice(0, t.start) + v.slice(t.end);
    q.value = v.replace(/\s{2,}/g, ' ').replace(/^\s+/, '');
  }
  // Chiudere: prima il menu # aperto; con del testo scritto si chiede.
  // Da Indietro (o Esc) con la domanda già aperta vale Continua.
  function qaChiudi(indietro) {
    if (!$('#qaMenu').hidden) { $('#qaMenu').hidden = true; return; }
    if (!$('#qaChiedi').hidden) { if (indietro) { $('#qaChiedi').hidden = true; $('#quick').focus(); } return; }
    if ($('#quick').value.trim() || $('#qaNotes').value.trim()) { $('#qaChiedi').hidden = false; return; }
    qa.close();
  }
  function qaMostra(id) {
    if ($('#quick').value.trim() || $('#qaNotes').value.trim()) return qaChiudi();
    qa.close();
    openTask(S.task(id));
  }
  // Tutti i dettagli, Allegato: il task si salva con tutte le scelte e si apre
  // nel pannello completo (sul campo che serve).
  function qaDettagli(campo) {
    const notes = $('#qaNotes').value.trim();
    if (!$('#quick').value.trim()) {
      if (campo === '#fFileIn') { toast('Scrivi prima il nome del task'); return $('#quick').focus(); }
      // Al pannello vanno le scelte dei chip che accetta; il padre no (il
      // pannello crea solo task principali), ma il progetto è il suo.
      const s = qaScelte, par = s.parent_id ? S.task(s.parent_id) : null;
      qa.close();
      openTask(null, { due_date: par ? null : qaGiorno(null, s).due ?? (s.remind && s.remind !== 'none' ? M.today() : null), project_id: par ? par.project_id : s.project_id ?? null,
        due_time: par ? null : s.due_time, ...M.settleDuration(s), priority: s.priority, remind: s.remind, remind_offset: s.remind_offset, deadline: s.deadline, labels: s.labels });
      if (notes) { $('#fNotes').value = notes; sheet.classList.add('show-notes'); }
    } else {
      const saved = quickSave(true);
      if (!saved?.id) return;
      $('.toast', qa)?.remove();
      qa.close();
      openTask(S.task(saved.id));
      if (!campo) permessiAvviso(tipoAvviso(S.myReminders(saved.id)), true);
      // Allegato: il permesso si chiede a scelta del file chiusa (la chiama MainActivity), così non si coprono.
      else window.raptorFileChiuso = () => { window.raptorFileChiuso = null; permessiAvviso(tipoAvviso(S.myReminders(saved.id)), true); };
    }
    if (campo === '#fFileIn') $(campo).click();
    else if (campo) $(campo).focus();
  }
  const qaScadenza = () => {
    const set = (v) => {
      qaTogli(['deadline']);
      qaScelte.deadline = v;
      paintQuick();
      $('#quick').focus();
    };
    pickSheet('Scadenza', dateOpts(set), set);
  };
  qa.addEventListener('click', (e) => {
    if (e.target === qa) return qaChiudi();   // tocco sul fondo scuro
    const n = e.target.closest('[data-qa-nome]');
    if (n) return qaScegli(n);
    const b = e.target.closest('[data-qa]');
    if (!b) return;
    const k = b.dataset.qa, s = qaScelte;
    const torna = () => { paintQuick(); $('#quick').focus(); };
    // Un giorno dal chip toglie solo il giorno scritto e tiene l'ora («alle 9»),
    // come Todoist; «domani sera» è un pezzo solo, e la sua ora resta nella scelta.
    // «Senza data» toglie anche l'ora.
    const data = (v) => {
      const r = $('#quick').value.trim() ? qParse() : null;
      if (!v && r?.duration) Object.assign(s, M.settleDuration(r));
      if (v) {
        if (r?.due_time && r.tokens.some((t) => t.kind === 'date') && !r.tokens.some((t) => t.kind === 'time' || t.kind === 'part')) s.due_time = r.due_time;
        qaTogli(['date']);
      } else { qaTogli(['date', 'time', 'part']); delete s.due_time; delete s.oraDalChip; }
      s.due_date = v; s.dataDalChip = true; torna();
    };
    // Ora o durata dal selettore: le parole che la dicono escono dal testo, così quello
    // che si scrive dopo prevale. Se dicono anche altro, il resto passa nella scelta.
    const scegli = (campi) => {
      const ora = 'due_time' in campi, q = $('#quick');
      const r = qParse(), g = qaGiorno(r, s), ha = (x, k) => x.tokens.some((t) => t.kind === k);
      const intervallo = r.duration && !ha(r, 'duration');
      if (intervallo) Object.assign(s, M.settleDuration(r));
      if (ora || intervallo) {
        const solo = { due_date: undefined, due_time: undefined };
        const fonte = ora && !campi.due_time && r.tokens.find((t) => t.setsTime);
        if (fonte) q.value = q.value.slice(0, fonte.start) + q.value.slice(fonte.end);
        q.value = P.dropTime(q.value, qOpzioni(solo));
        // Un giorno che dice ancora l'ora («stasera») è una parola sola: passa nella scelta.
        // L'ora di «!14:00» invece è dell'avviso: esce solo se si toglie l'ora.
        const resto = qParse(solo), avvisi = resto.tokens.filter((t) => t.kind === 'remind').reverse();
        const senza = avvisi.reduce((v, t) => v.slice(0, t.start) + v.slice(t.end), q.value), conOra = ha(resto, 'date') && P.parse(senza, qOpzioni(solo)).due_time;
        if (conOra) qaTogli(['date']);
        if (!ha(resto, 'repeat') && (conOra || !ha(resto, 'date'))) s.due_date = g.due;
        Object.assign(s, { due_time: g.ora, dataDalChip: true, oraDalChip: true });
      }
      if (!ora) qaTogli(['duration']);
      Object.assign(s, campi);
      // Tolta l'ora, nessun altro «!12:00» già scritto può rimetterla.
      for (let t; ora && !campi.due_time && (t = qParse().tokens.find((x) => x.setsTime));) q.value = q.value.slice(0, t.start) + q.value.slice(t.end);
      paintQuick();
    };
    if (k === 'continua') { $('#qaChiedi').hidden = true; $('#quick').focus(); }
    if (k === 'chiudi') qa.close();
    if (k === 'data') {
      const body = $('#sideBody');
      body.oninput = body.onchange = body.onclick = null;
      body.innerHTML = head('Data') + '<div class="datePicker" data-date-picker></div>';
      SD.mountDate($('[data-date-picker]', body), {
        getDate: () => qaGiorno(qParse(), s).due, setDate: data,
        getTime: () => qaGiorno(qParse(), s).ora || '', setTime: (v) => scegli({ due_time: v || null }),
        getDuration: () => { const r = qParse(); return r.duration ? r : s; }, setDuration: scegli,
        pickTime,
        close: () => { side.close(); torna(); },
        quickDates: dateOpts(data), dateLabel: (date) => cap(longDate(date)),
      });
      if (!side.open) side.showModal();
    }
    if (k === 'promemoria') pickSheet('Promemoria', QA_PROMEMORIA.map(([rm, off, label]) => ({ label, run: () => { qaTogli(['remind', 'offset']); s.remind = rm; s.remind_offset = off; torna(); permessiAvviso(rm); } })));
    if (k === 'priorita') pickSheet('Priorità', prioOpts((v) => { qaTogli(['priority']); s.priority = v; torna(); }));
    if (k === 'progetto') pickSheet('Progetto', projOpts((p) => { qaTogli(['project']); delete s.progMenu; s.project_id = p.id; torna(); }));
    if (k === 'scadenza') qaScadenza();
    if (k === 'dettagli') qaDettagli();
    if (k === 'altro') {
      const r = () => ($('#quick').value.trim() ? qParse() : {});
      // Sveglia e Scrivi in blocco non hanno una descrizione: se c'è, il foglio resta aperto invece di perderla.
      const senzaNote = (cosa) => {
        if (!$('#qaNotes').value.trim()) return true;
        qaStato('tutto');
        toast(`${cosa} non ha una descrizione: cancellala per continuare`);
        return false;
      };
      pickSheet('Altre azioni', [
        { label: 'Descrizione', run: () => { qaStato('tutto'); $('#qaNotes').focus(); } },
        { label: 'Scadenza', run: qaScadenza },
        { label: 'Tutti i dettagli', run: () => qaDettagli() },
        ...(S.hasServer() ? [{ label: 'Allegato', run: () => qaDettagli('#fFileIn') }] : []),
        { label: 'Evento', run: () => { const x = r(), notes = $('#qaNotes').value.trim(); const g = qaGiorno(x.tokens ? x : null, s), giorno = g.due || M.today(); qa.close(); openEvent(null, { title: x.title || '', notes, start_date: giorno, start_time: g.ora, ...evFine(giorno, g.ora, x.duration || s.duration) }); } },
        { label: 'Sveglia', run: () => { if (!senzaNote('La sveglia')) return; const x = r(); qa.close(); openAlarm(null, { label: x.title || '', time: x.due_time || (s.oraDalChip && s.due_time) || undefined }); } },
        { label: 'Scrivi in blocco', run: () => { if (!senzaNote('Scrivi in blocco')) return; const t = $('#quick').value; qa.close(); openBulk(t.trim() ? { text: t } : {}); } },
      ]);
    }
  });
  // Esc da tastiera fisica: come Indietro.
  qa.addEventListener('cancel', (e) => { e.preventDefault(); qaChiudi(true); });
  // Il fuoco resta nel campo toccando l'invio: la tastiera non si chiude.
  $('#qAdd').addEventListener('mousedown', (e) => { if (qa.open) e.preventDefault(); });
  $('#quick').addEventListener('scroll', () => { $('#qSpecchio').scrollLeft = $('#quick').scrollLeft; });
  // Il menu # segue il cursore anche quando si sposta senza scrivere.
  $('#quick').addEventListener('keyup', () => { if (qa.open) { $('#qSpecchio').scrollLeft = $('#quick').scrollLeft; paintQaMenu(); } });
  $('#quick').addEventListener('click', (e) => {
    if (!qa.open) return;
    const parola = parolaToccata(e, $('#qSpecchio'));
    if (parola) { qaTieni.push(parola); paintQuick(); } else paintQaMenu();
  });
  qa.addEventListener('close', () => {
    document.body.classList.remove('qaOpen');
    $('.dock').append($('#composer'));
    $('#quick').value = ''; paintQuick();
    $('#qaNotes').value = '';
    qaStato('meta');
    $('#qaMenu').hidden = true;
    $('#qaChiedi').hidden = true;
    qaScelte = {};
    // Lo snackbar ancora acceso esce dal foglio, che non si vede più.
    const t = $('.toast', qa);
    if (t) (fg.on && sheet.open ? sheet : document.body).append(t);
  });
  // Diventata larga (tablet ruotato, finestra): fuori dall'app l'Aggiunta rapida non c'è.
  deskMq.addEventListener('change', () => { if (qa.open && !appNav()) qa.close(); });

  // Pressione lunga sul + (solo nell'app sotto i 1280px, non in Sveglie): il +
  // si trascina. Lasciato su un giorno della striscia di Prossimi il task nuovo
  // prende quella data; su un task ne diventa sottotask (M.padreDelPiu: non su
  // un task a L4); in progetto e In arrivo segue invece la linea del livello e
  // il task nasce lì, fino a L4 (A3, #119); altrove è come un tocco. Il clic che segue il rilascio non
  // riapre il foglio.
  const fab = $('.fab');
  const piu = { timer: null, on: false, x: 0, y: 0, su: null, ingoia: false, line: null, spot: null };
  function piuSotto(x, y) {
    fab.style.visibility = 'hidden';
    const el = document.elementFromPoint(x, y);
    fab.style.visibility = '';
    return el?.closest('#headMain [data-day], #main .row') || null;
  }
  fab.addEventListener('pointerdown', (e) => {
    if (!appNav() || ui.tab === 'sveglie' || !e.isPrimary || e.button > 0) return;
    Object.assign(piu, { x: e.clientX, y: e.clientY, on: false, su: null, line: null, spot: null });
    fab.setPointerCapture(e.pointerId);
    clearTimeout(piu.timer);
    piu.timer = setTimeout(() => { piu.on = true; fab.classList.add('trascina'); buzz(15); }, 350);
  });
  fab.addEventListener('pointermove', (e) => { if (e.isPrimary) piuMuovi(e); });
  function piuMuovi(e) {
    if (!piu.on) { if (Math.hypot(e.clientX - piu.x, e.clientY - piu.y) > 10) clearTimeout(piu.timer); return; }
    fab.style.transform = `translate(${(e.clientX - piu.x) / zoom()}px, ${(e.clientY - piu.y) / zoom()}px)`;
    // In progetto e In arrivo il + porta la linea del livello (A3, #119): il
    // livello cresce verso destra, una fascia ogni 48px dal bordo della sezione.
    if (levelOn()) {
      fab.style.visibility = 'hidden';
      const box = document.elementFromPoint(e.clientX, e.clientY)?.closest('#main .rows');
      fab.style.visibility = '';
      if (box && box !== piu.line?.box) piu.line = { box, items: lineRows(box, null), id: null, tasks: S.tasks() };
      const prev = piu.spot;
      piu.spot = piu.line ? lineAt(piu.line, e.clientY, Math.floor((e.clientX - piu.line.box.getBoundingClientRect().left) / (48 * zoom()))) : null;
      if (!piu.spot) lineEl.hidden = true;
      else if (!prev || prev.lvl !== piu.spot.lvl || prev.above !== piu.spot.above) buzz(5);
    }
    let t = levelOn() ? null : piuSotto(e.clientX, e.clientY);
    // Oggi e Prossimi (F1): fra due righe di un giorno il + porta la linea e il task
    // nasce lì, con quel giorno; al centro di una riga resta il sottotask.
    piu.dspot = null;
    if (!levelOn() && (ui.tab === 'oggi' || ui.tab === 'prossimi') && S.manualSupported()) {
      fab.style.visibility = 'hidden';
      const box = dayBox(document.elementFromPoint(e.clientX, e.clientY));
      fab.style.visibility = '';
      const r = t && t.parentElement === box ? t.getBoundingClientRect() : null;
      const mid = r && e.clientY > r.top + r.height * 0.3 && e.clientY < r.bottom - r.height * 0.3;
      if (box && !mid) { piu.dspot = rowSpot(box, e.clientY, null); t = null; }
      else lineEl.hidden = true;
    }
    if (t !== piu.su) { piu.su?.classList.remove('piuSu'); t?.classList.add('piuSu'); piu.su = t; if (t) buzz(5); }
    // Sopra la testata il + sceglie un giorno della striscia: lì la pagina sta ferma.
    scorriAlBordo(e.clientY > $('#main').getBoundingClientRect().top ? [passoMain(e.clientY)] : [], () => { if (piu.on) piuMuovi(e); });
  }
  function piuFine(e) {
    if (!e.isPrimary) return;
    clearTimeout(piu.timer);
    if (!piu.on) return;
    scorriAlBordo();
    const t = piu.su;
    const def = composeDefaults();
    if (piu.spot) {
      // Sulla linea: il task nuovo nasce al livello indicato, subito dopo il fratello sopra;
      // a livello 0 nella sezione della linea (B4).
      const s = M.lineSpot(piu.spot.above, piu.spot.lvl, S.tasks());
      def.parent_id = s.parent_id;
      def.after = s.after;
      const sec = piu.line?.box.dataset.sec;
      if (!s.parent_id && sec && sec !== NO_SEC) def.section_id = sec;
      // Ordine manuale (F1): il task nasce in quel punto della lista, e la vista passa a Manuale.
      if (piu.line?.box && !readOnly(currentProject()?.id)) {
        const g = rowGroup(s.parent_id, piu.line.box);
        if (g) def.place = { key: g.key, ids: g.ids, index: s.after ? (g.ids.indexOf(s.after) + 1 || g.ids.length) : 0 };
      }
    } else if (piu.dspot) {
      def.due_date = piu.dspot.day;
      def.place = { key: piu.dspot.key, ids: piu.dspot.ids, index: piu.dspot.index };
    } else if (t?.dataset.day) def.due_date = t.dataset.day;
    else if (t) {
      const tk = S.task($('[data-open]', t)?.dataset.open);
      const id = M.padreDelPiu(tk, S.task);
      if (id) { def.parent_id = id; delete def.due_date; }
    }
    t?.classList.remove('piuSu');
    lineEl.hidden = true;
    Object.assign(piu, { on: false, su: null, ingoia: true, line: null, spot: null, dspot: null });
    setTimeout(() => { piu.ingoia = false; }, 400);
    fab.classList.remove('trascina');
    fab.style.transform = '';
    if (renderLater) render();
    if (e.type === 'pointerup') apriAggiunta(def);
  }
  fab.addEventListener('pointerup', piuFine);
  fab.addEventListener('pointercancel', piuFine);
  fab.addEventListener('contextmenu', (e) => { if (appNav()) e.preventDefault(); });
  function paintSearchExp(on) {
    for (const b of $$('[data-act="search"]:not(.searchClose)')) b.setAttribute('aria-expanded', String(on));
  }
  function closeSearch() {
    $('#searchBox').classList.remove('on');
    paintSearchExp(false);
    resetChips(); ui.q = ''; $('#q').value = ''; $('#q').blur();
  }
  function toggleSearch() {
    if ($('#searchBox').classList.contains('on')) {
      closeSearch(); render();
      // Il pulsante con cui si era aperta: la X si è appena nascosta.
      return $(`${desk() ? '#deskHead' : '#headMain'} [data-act="search"]`)?.focus({ preventScroll: true });
    }
    $('#searchBox').classList.add('on');
    paintSearchExp(true);
    paintNavCur();
    paintFilters();
    $('#q').focus();
  }
  $('#q').addEventListener('input', (e) => { resetChips(); ui.q = e.target.value; paintFilters(); render(); });

  // ── L'ingresso di Raptor all'apertura ───────────────────────
  // Corre dentro, frena, ruggisce e saluta; poi lascia il posto all'app.
  // Un tocco lo salta; si spegne da Impostazioni.
  let introTimers = [], introRun = 0;
  // Il saluto si scrive quando Raptor ruggisce: al primo avvio i task
  // arrivano dal server mentre lui corre.
  function introWords() {
    const d = today();
    const n = d.late.length + d.todayAll.length;
    const h = new Date().getHours();
    const who = (ui.user?.displayName || S.server?.()?.user || '').split(/\s+/)[0];
    const hello = (h < 13 ? 'Buongiorno' : h < 18 ? 'Buon pomeriggio' : 'Buonasera') + (who ? ', ' + who : '');
    // Il prossimo con un'ora anche in Manuale, dove la card «Adesso» non c'è.
    const nx = d.todayAll.filter((t) => t.due_time).sort(byDue)[0];
    const line = n ? `${n} task per oggi${nx ? ' · il prossimo alle ' + nx.due_time : ''}` : 'Oggi niente in programma';
    return `<span class="kicker"><i class="amber"></i>Raptor</span><b>${esc(hello)}</b><span>${esc(line)}</span>`;
  }
  function playIntro() {
    const el = $('#intro');
    introTimers.forEach(clearTimeout);
    el.innerHTML = `<div class="stage"><div class="pulse"></div>
        <div class="p p-run">${rap('corre')}</div><div class="p p-skid">${rap('frena')}</div>
        <div class="p p-roar">${rap('ruggisce')}</div><div class="p p-idle">${rap('aspetta')}</div></div>
      <div class="ground"></div>
      <div class="words"></div>`;
    el.hidden = false;
    el.className = 'intro';
    delete el.dataset.phase;
    // Parte quando la corsa è caricata (al massimo dopo 800 ms).
    const run = $$('.p-run img', el).find((i) => getComputedStyle(i).display !== 'none') || $('.p-run img', el);
    const token = ++introRun;
    let started = false;
    const start = () => {
      if (started || token !== introRun) return;
      started = true;
      el.dataset.phase = 'run';
      const at = (ms, phase, fn) => introTimers.push(setTimeout(() => { if (fn) fn(); el.dataset.phase = phase; }, ms));
      at(1000, 'skid'); at(1450, 'roar', () => { $('.words', el).innerHTML = introWords(); }); at(2500, 'idle'); at(3300, 'exit');
      introTimers.push(setTimeout(() => { el.hidden = true; el.innerHTML = ''; }, 3750));
    };
    if (run.complete) start();
    else { run.addEventListener('load', start, { once: true }); run.addEventListener('error', start, { once: true }); introTimers.push(setTimeout(start, 800)); }
  }
  $('#intro').addEventListener('click', () => {
    const el = $('#intro');
    introRun++;
    introTimers.forEach(clearTimeout);
    el.dataset.phase = 'exit';
    introTimers = [setTimeout(() => { el.hidden = true; el.innerHTML = ''; }, 450)];
  });
  // Nell'app la guida prende il posto della pagina: tornando, Raptor si ricarica ma non si sta aprendo.
  const introOn = () => !/\/guida\.html$/.test(document.referrer) && localStorage.getItem('raptor.intro') !== 'off' && document.documentElement.dataset.theme !== 'eink' && !matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ── Rientro e uscita dei sottotask (A3, #119) ──────────────
  // Le regole (chi sta sotto chi, dove va chi esce, limite contando il ramo)
  // sono in model.js; qui si salva con Annulla. L'ordine della vista non cambia.
  const titolo = (t) => t.title || 'Senza titolo';
  function moveLevel(p, msg) {
    const t = p && S.task(p.id);
    if (!t) return false;
    const prev = { id: t.id, parent_id: t.parent_id ?? null, position: t.position };
    S.saveTask(p);
    buzz(10);
    toast(msg, 'Annulla', () => S.saveTask(prev));
    return true;
  }
  function outdent(id) {
    const t = S.task(id), par = t && S.parent(t);
    if (!par || readOnly(t.project_id)) return false;
    return moveLevel(M.outdentPatch(id, S.tasks()), `Fuori da «${titolo(par)}»: ${titolo(t)}`);
  }
  function nestUnder(id, parentId) {
    const t = S.task(id), par = S.task(parentId);
    if (!t || !par || readOnly(t.project_id)) return false;
    return moveLevel(M.nestPatch(id, parentId, S.tasks()), `Sotto «${titolo(par)}»: ${titolo(t)}`);
  }
  // Voci del menu del task, in ogni vista. before() prepara (il Foglio salva e si chiude).
  function levelMenuItems(t, before = () => {}) {
    const x = t && S.task(t.id);
    if (!x || readOnly(x.project_id)) return [];
    const out = [];
    if (M.nestTargets(x.id, S.tasks()).length) out.push({ label: 'Sposta sotto un task…', icon: 'subs', run: () => { before(); nestPicker(x.id); } });
    if (S.parent(x)) out.push({ label: 'Porta su di un livello', icon: 'left', run: () => { before(); outdent(x.id); } });
    return out;
  }
  // Rientro e uscita col trascinamento e da tastiera: solo in progetto e In arrivo, nell'elenco.
  const levelOn = () => ui.tab === 'progetto' && ui.projView === 'list' && !ui.q;
  // Ctrl+] (dir 1): sotto il task sopra, cioè la riga precedente allo stesso
  // livello (il ramo aperto di quella si salta). Ctrl+[ (dir -1): esce.
  function levelKey(id, dir) {
    refocusOpen = id;
    if (dir < 0) { if (!outdent(id)) refocusOpen = null; return; }
    let r = $(`#main [data-open="${id}"]`)?.closest('.row')?.previousElementSibling;
    while (r && !r.classList.contains('row')) r = r.previousElementSibling;
    const above = r && $('[data-open]', r)?.dataset.open;
    if (above && nestUnder(id, above)) return;
    refocusOpen = null;
    if (above && !readOnly(S.task(id)?.project_id)) toast(`Al massimo ${M.MAX_LEVEL} livelli di sottotask`);
  }
  // Solo i padri dello stesso progetto sotto cui il task e il suo ramo restano entro L4.
  function nestPicker(id) {
    pickSheet('Sposta sotto un task', M.nestTargets(id, S.tasks()).map(({ t: p }) => ({
      label: titolo(p), sub: S.ancestors(p.id).reverse().map(titolo).join(' › '), run: () => nestUnder(id, p.id) })));
  }

  // ── Scorrere trascinando ────────────────────────────────────
  // Vicino a un bordo il contenitore scorre da solo, più in fretta quanto più il
  // dito è sul bordo. Il passo si fa a ogni fotogramma, non a ogni movimento:
  // a dito fermo il browser non manda pointermove, e la pagina si fermerebbe.
  const bordo = { raf: 0, t: 0, passi: [], ancora: null, x: null, y: null };
  // Dove il dito ha preso, per asse: la regola che ne dipende è RaptorGesto.spinta.
  document.addEventListener('pointerdown', (e) => {
    if (e.isPrimary) Object.assign(bordo, { x: { da: e.clientX, libero: false }, y: { da: e.clientY, libero: false } });
  }, true);
  // Velocità in px/ms sull'asse 'x' o 'y' col dito in p, fra gli estremi a e b del contenitore.
  const spinta = (asse, p, a, b, largo) => {
    const m = bordo[asse] || { da: p, libero: true }, r = G.spinta({ p, a, b, largo, ...m });
    m.libero = r.libero;
    return r.v;
  };
  // passi: [elemento, vx, vy]; ancora() rifà la mossa, perché sotto il dito
  // adesso c'è altro, e se serve richiama scorriAlBordo: così il giro continua.
  // Senza passi si ferma: la chiama così ogni trascinamento che finisce.
  function scorriAlBordo(passi = [], ancora = null) {
    bordo.passi = passi.filter(([el, vx, vy]) => el && (vx || vy));
    bordo.ancora = ancora;
    if (!bordo.passi.length) { cancelAnimationFrame(bordo.raf); bordo.raf = bordo.t = 0; return; }
    if (bordo.raf) return;
    bordo.raf = requestAnimationFrame((ora) => {
      const ms = bordo.t ? Math.min(40, ora - bordo.t) : 16;
      bordo.raf = 0;
      bordo.t = ora;
      let mosso = false;
      for (const [el, vx, vy] of bordo.passi) {
        const l = el.scrollLeft, t = el.scrollTop;
        if (vx) el.scrollLeft += Math.sign(vx) * Math.max(1, Math.abs(vx) * ms);
        if (vy) el.scrollTop += Math.sign(vy) * Math.max(1, Math.abs(vy) * ms);
        mosso = mosso || el.scrollLeft !== l || el.scrollTop !== t;
      }
      if (mosso) bordo.ancora(); else bordo.t = 0;
    });
  }
  // La parte di #main che si vede: sul telefono la barra in basso ci sta sopra.
  function mainVisibile() {
    const r = $('#main').getBoundingClientRect(), b = $('.tabs').getBoundingClientRect();
    return { top: r.top, bottom: b.height && b.top < r.bottom ? b.top : r.bottom, left: r.left, right: r.right };
  }
  const passoMain = (y) => { const r = mainVisibile(); return [$('#main'), 0, spinta('y', y, r.top, r.bottom)]; };

  // ── Trascinamento (Kanban → stato, calendario → giorno) ─────
  // Con il mouse parte dopo pochi pixel; col dito dopo una pressione lunga,
  // così lo scorrimento della pagina resta normale.
  const drag = { el: null, id: null, ghost: null, active: false, timer: null, x: 0, y: 0, over: null, justDropped: false };
  const gd = { el: null, on: false };   // trascinamento sul Gantt
  const sd = { el: null, id: null, on: false, timer: null, x: 0, y: 0, pointerType: '', at: null };   // sezioni nell'Elenco
  // Conta solo il primo dito (isPrimary): un secondo dito appoggiato per sbaglio
  // non sposta né lascia cadere quello che il primo sta portando.
  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('[data-drag]');
    if (!el || !e.isPrimary || e.button > 0) return;
    Object.assign(drag, { el, id: el.dataset.drag, x: e.clientX, y: e.clientY, active: false, pointerType: e.pointerType, moved: 0 });
    if (e.pointerType !== 'mouse') drag.timer = setTimeout(() => beginDrag(e.clientX, e.clientY), 350);
  });
  document.addEventListener('pointermove', (e) => {
    if (!drag.el || !e.isPrimary) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.active) {
      if (drag.pointerType === 'mouse' && Math.hypot(dx, dy) > 6) beginDrag(e.clientX, e.clientY);
      else if (drag.pointerType !== 'mouse' && Math.hypot(dx, dy) > 10) cancelDrag();
      return;
    }
    moveDrag(e.clientX, e.clientY);
  });
  document.addEventListener('touchmove', (e) => { if (drag.active) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('[data-drag]') && e.pointerType !== 'mouse') e.preventDefault(); });
  document.addEventListener('pointerup', (e) => {
    if (!drag.el || !e.isPrimary) return;
    if (drag.active) {
      const target = drag.over;
      const id = drag.id;
      // Pressione lunga senza spostarsi: seleziona il task.
      const still = drag.pointerType !== 'mouse' && drag.moved < 16, inLista = !!drag.el.closest('#main');
      const L = drag.line, spot = L && L.spot, D = drag.dl, K = drag.kb;
      endDrag();
      drag.justDropped = true;
      setTimeout(() => { drag.justDropped = false; }, 80);
      if (still) { if (inLista) pick(id, true); } else if (target) { buzz(12); dropOn(id, target.dataset.drop, K); } else if (spot) lineDrop(id, spot, L); else if (D && D.spot) dayDrop(id, D);
    } else cancelDrag();
  });
  document.addEventListener('pointercancel', (e) => { if (drag.el && e.isPrimary) { drag.active ? endDrag() : cancelDrag(); } });

  function beginDrag(x, y) {
    clearTimeout(drag.timer);
    if (!drag.el) return;
    drag.active = true;
    const r = drag.el.getBoundingClientRect();
    const g = drag.el.cloneNode(true);
    g.classList.add('dragGhost');
    g.style.width = Math.min(r.width / zoom(), 300) + 'px';
    g.style.left = x / zoom() - 20 + 'px';
    g.style.top = y / zoom() - 20 + 'px';
    document.body.appendChild(g);
    drag.ghost = g;
    drag.el.classList.add('dragging');
    // In progetto e In arrivo, nell'elenco, la riga porta la linea del livello (A3, #119).
    const row = levelOn() && drag.el.closest('#main .rows .row'), t = S.task(drag.id);
    drag.line = row && t && t.status !== 'done' && !readOnly(t.project_id) ? lineStart(row, t, x) : null;
    // Oggi e Prossimi (F1): una riga di primo livello si riordina nel suo giorno o va in un altro.
    const r0 = drag.el.closest('#main .row'), b0 = r0?.parentElement;
    drag.dl = (ui.tab === 'oggi' || ui.tab === 'prossimi') && !ui.q && t && t.status !== 'done' && b0?.classList.contains('rows') && S.manualSupported()
      ? { from: b0.dataset.order ? { key: b0.dataset.order, ...boxIds(b0) } : null, spot: null } : null;
    if (drag.dl?.from) drag.dl.from.index = drag.dl.from.ids.indexOf(t.id);
    // Kanban (F1): la colonna di partenza, per Annulla; la linea dice dove entra fra le card.
    // Nelle corsie no: ogni corsia mostra solo una parte della sezione, e lì si cambia persona.
    const col0 = ui.tab === 'progetto' && ui.projView === 'kanban' && !ui.q && t && t.status !== 'done' && !readOnly(t.project_id) && S.manualSupported() ? drag.el.closest('#main section.col[data-drop]') : null;
    drag.kb = col0 && M.isViewKey(projKey(ui.project)) ? { from: { key: projKey(ui.project), ...cardIds(col0, null) }, spot: null } : null;
    if (drag.kb) drag.kb.from.index = drag.kb.from.ids.indexOf(t.id);
    // La bacheca si aggancia alle colonne: durante il trascinamento no, o ogni passo tornerebbe indietro.
    drag.board = drag.el.closest('#main .board');
    drag.board?.classList.add('libera');
    buzz(15);
    moveDrag(x, y);
  }
  function moveDrag(x, y) {
    drag.ghost.style.left = x / zoom() - 20 + 'px';
    drag.ghost.style.top = y / zoom() - 20 + 'px';
    drag.moved = Math.max(drag.moved || 0, Math.hypot(x - drag.x, y - drag.y));
    let under = document.elementFromPoint(x, y)?.closest('[data-drop]') || null;
    // Nell'Elenco la sezione del task non è un bersaglio: lì vale la linea del livello.
    // Con l'ordine manuale (F1) la linea passa anche nelle altre sezioni aperte (e torna in
    // quella di partenza): il task entra in quel punto. Una sezione compressa resta un bersaglio.
    const altra = drag.line && under && under.classList.contains('psec') && S.manualSupported() ? $(':scope > .rows', under) : null;
    if (altra) {
      if (altra !== drag.line.box) Object.assign(drag.line, { box: altra, items: lineRows(altra, drag.line.row) });
      under = null;
    }
    if (under && under.classList.contains('psec') && under.contains(drag.el)) under = null;
    if (under !== drag.over) { drag.over?.classList.remove('over'); under?.classList.add('over'); drag.over = under; if (under) buzz(5); }
    // Sopra un altro bersaglio (un progetto nella colonna) vince quello.
    if (drag.line) {
      const L = drag.line, prev = L.spot;
      // Sul titolo o su «Aggiungi task» di una sezione aperta la linea resta alla riga più vicina.
      const b = altra && altra.getBoundingClientRect(), ly = b ? Math.max(b.top, Math.min(b.bottom, y)) : y;
      L.spot = under ? null : lineAt(L, ly, L.lvl0 + Math.round((x - L.x0) / (32 * zoom())));
      if (!L.spot) lineEl.hidden = true;
      else if (prev && (prev.lvl !== L.spot.lvl || prev.above !== L.spot.above)) buzz(5);
    }
    // Kanban (F1): sopra una colonna la linea dice fra quali card entra.
    if (drag.kb) drag.kb.spot = under && under.classList.contains('col') ? cardSpot(under, y, drag.id) : null;
    // Oggi e Prossimi (F1): fra le righe di un giorno; sopra un altro bersaglio (un giorno del calendario) vince quello.
    if (drag.dl) { const box = under ? null : dayBox(document.elementFromPoint(x, y)); drag.dl.spot = box ? rowSpot(box, y, drag.id) : null; }
    if (!drag.line?.spot && !drag.kb?.spot && !drag.dl?.spot) lineEl.hidden = true;
    const b = drag.board?.isConnected ? drag.board.getBoundingClientRect() : null;
    scorriAlBordo([passoMain(y), b ? [drag.board, spinta('x', x, Math.max(0, b.left), Math.min(innerWidth, b.right)), 0] : []], () => { if (drag.active) moveDrag(x, y); });
  }
  function endDrag() {
    drag.ghost?.remove();
    drag.el?.classList.remove('dragging');
    drag.over?.classList.remove('over');
    drag.line?.sub?.classList.remove('dragging');
    if (drag.board) {
      // Tolta la classe il browser tornerebbe alla colonna di prima: si va su quella
      // dove la card è entrata, se si vede a metà, o si resta sulla più vicina.
      const b = drag.board.getBoundingClientRect(), c = drag.over?.classList.contains('col') ? drag.over.getBoundingClientRect() : null;
      const l = drag.board.scrollLeft + (c && (c.left < b.left || c.right > b.right) ? (c.left - b.left) / zoom() : 0);
      drag.board.classList.remove('libera');
      drag.board.scrollLeft = l;
    }
    lineEl.hidden = true;
    scorriAlBordo();
    Object.assign(drag, { el: null, ghost: null, active: false, over: null, line: null, dl: null, kb: null, board: null });
    if (renderLater) render();
  }
  // ── Linea del livello (A3, #119) ──
  // Trascinando una riga (o il +) in progetto e In arrivo, la linea sta fra due
  // righe della sezione, rientrata al livello dove il task finirà; a destra
  // rientra sotto la riga sopra, a sinistra esce. Si ferma dove model.js dice
  // che non può stare (M.lineLevels, contando i figli del task trascinato).
  const lineEl = document.createElement('div');
  lineEl.className = 'levelLine';
  lineEl.hidden = true;
  lineEl.setAttribute('aria-hidden', 'true');
  document.body.appendChild(lineEl);
  // Righe della sezione box in ordine di lista, senza la riga row e il suo ramo aperto.
  function lineRows(box, row) {
    const sub = row && row.nextElementSibling?.classList.contains('subtree') ? row.nextElementSibling : null;
    return $$('.row', box).filter((r) => r !== row && !(sub && sub.contains(r)) && $('[data-open]', r))
      .map((r) => ({ el: r, id: $('[data-open]', r).dataset.open }));
  }
  function lineStart(row, t, x) {
    const box = row.closest('.rows');
    const sub = row.nextElementSibling?.classList.contains('subtree') ? row.nextElementSibling : null;
    sub?.classList.add('dragging');
    return { box, row, sub, items: lineRows(box, row), id: t.id, tasks: S.tasks(), lvl0: M.level(t, S.task), x0: x, spot: null };
  }
  // st: { box, items, id, tasks }; want: il livello voluto. Disegna la linea e
  // torna { above, lvl } (above: id della riga sopra o null), o null se lì non può stare.
  function lineAt(st, y, want) {
    const z = zoom(), b = st.box.getBoundingClientRect();
    if (y < b.top - 24 || y > b.bottom + 24) return null;
    let g = st.items.findIndex((it) => { const r = it.el.getBoundingClientRect(); return y < r.top + r.height / 2; });
    if (g < 0) g = st.items.length;
    const above = st.items[g - 1]?.id || null, below = st.items[g]?.id || null;
    const range = M.lineLevels(st.id, above, below, st.tasks);
    if (!range) return null;
    const lvl = Math.max(range.min, Math.min(range.max, want));
    const ra = st.items[g - 1]?.el.getBoundingClientRect(), rb = st.items[g]?.el.getBoundingClientRect();
    const top = ra && rb ? (ra.bottom + rb.top) / 2 : ra ? ra.bottom + 3 : rb ? rb.top - 3 : b.top;
    const ind = lvl * (desk() ? 16 : 12);
    Object.assign(lineEl.style, { top: top / z - 1.5 + 'px', left: b.left / z + ind + 'px', width: Math.max(40, b.width / z - ind) + 'px' });
    lineEl.hidden = false;
    return { above, lvl };
  }
  // Rilascio sulla linea: padre (e sezione) da model.js; lasciato dov'era non cambia niente.
  // Con l'ordine manuale (F1) il task va nel punto della linea fra quelli mostrati
  // e la vista (progetto o sottotask di quel padre) passa a Manuale.
  // Il task di un sottoprogetto, mostrato nella madre, lasciato in una sezione della madre passa a lei.
  const intoSec = (t, c) => (c && c.project_id !== t.project_id ? { project_id: c.project_id } : {});
  function lineDrop(id, spot, L) {
    const t = S.task(id);
    if (!t) return;
    const was = S.parent(t)?.id || null;
    const said = (parId, rest) => { const par = parId ? S.task(parId) : null;
      return par && par.id !== was ? `Sotto «${titolo(par)}»: ${titolo(t)}` : !par && was ? `Fuori da «${titolo(S.task(was))}»: ${titolo(t)}` : rest; };
    // Server che non conosce l'ordine manuale: solo il livello (A3), nella sezione di partenza.
    if (!S.manualSupported() || !L) {
      const p = M.dropPatch(id, spot.above, spot.lvl, S.tasks());
      if (p) moveLevel(p, said(p.parent_id, `Spostato: ${titolo(t)}`));
      return;
    }
    const s = M.lineSpot(spot.above, spot.lvl, S.tasks());
    const g = rowGroup(s.parent_id, L.box);
    if (!g) return;
    const ids = g.ids.filter((x) => x !== id), i = s.after ? ids.indexOf(s.after) : -1;
    const index = !s.after ? 0 : i < 0 ? ids.length : i + 1;
    const sec = L.box.dataset.sec, secId = sec && sec !== NO_SEC ? sec : null;
    const patch = {};
    if (was !== (s.parent_id || null)) patch.parent_id = s.parent_id || null;
    if (!s.parent_id && (was || (t.section_id || null) !== secId)) Object.assign(patch, { section_id: secId }, intoSec(t, secId ? S.section(secId) : null));
    if (!Object.keys(patch).length && g.ids.indexOf(id) === index) return;
    const x = 'section_id' in patch && !was && !patch.parent_id ? (secId ? S.section(secId) : null) : undefined;
    placeAt(id, g.key, g.ids, index, patch, said(patch.parent_id, x === undefined ? `Spostato: ${titolo(t)}` : x ? `In «${x.name}»: ${titolo(t)}` : `Senza sezione: ${titolo(t)}`));
  }

  // ── Ordine manuale (F1, #83; spec #131) ──
  // Trascinare riordina la vista e la passa a Manuale: regole in model.js,
  // posizioni e scelta per vista in store.js (S.reorder, S.placeNew). Qui si legge
  // dalla pagina l'ordine mostrato e si disegna la linea dove il task entrerà.
  // Contenitore di un giorno di Oggi o Prossimi che si riordina (data-order: today o upcoming).
  const dayBox = (el) => el?.closest('#main .rows[data-order]')
    || el?.closest('#main .agendaHead')?.nextElementSibling || null;
  // Righe di primo livello del contenitore (non i sottotask annidati né gli eventi), col loro
  // task; end è l'ultimo elemento della riga (il ramo aperto, se c'è), per la linea.
  const topRows = (box) => [...box.children].filter((r) => r.classList.contains('row')).map((el) => ({
    el, end: el.nextElementSibling?.classList.contains('subtree') ? el.nextElementSibling : el, t: S.task($('[data-open]', el)?.dataset.open) })).filter((x) => x.t);
  // Task aperti di un giorno che si riordinano (gli In ritardo di Oggi no), nell'ordine mostrato.
  const dayRows = (box, id) => topRows(box).filter(({ t }) => t.id !== id && t.status !== 'done' && M.reorderable(t, box.dataset.order));
  // La card «Adesso» di Oggi (data-lead) sta sopra le righe: nell'ordine mostrato è
  // la prima, e il passaggio a Manuale deve tenerla in testa.
  const leadIds = (box, id) => (box.dataset.lead && box.dataset.lead !== id && S.task(box.dataset.lead) ? [box.dataset.lead] : []);
  const boxIds = (box) => ({ day: box.dataset.day, ids: [...leadIds(box, null), ...dayRows(box, null).map(({ t }) => t.id)] });
  // Linea orizzontale nel contenitore box prima dell'elemento g di items ({ el, end }).
  function lineBetween(box, items, g) {
    const z = zoom(), b = box.getBoundingClientRect();
    const ra = items[g - 1]?.end.getBoundingClientRect(), rb = items[g]?.el.getBoundingClientRect();
    const top = ra && rb ? (ra.bottom + rb.top) / 2 : ra ? ra.bottom + 3 : rb ? rb.top - 3 : b.top;
    Object.assign(lineEl.style, { top: top / z - 1.5 + 'px', left: b.left / z + 'px', width: b.width / z + 'px' });
    lineEl.hidden = false;
  }
  // Indice della prima riga la cui metà sta sotto y (in fondo se nessuna).
  const gapAt = (items, y) => { const g = items.findIndex(({ el }) => { const r = el.getBoundingClientRect(); return y < r.top + r.height / 2; }); return g < 0 ? items.length : g; };
  // Dove entra, nel giorno box, il task id (null: il + nuovo) lasciato all'altezza y:
  // { key, day, ids, index }, con index nella lista mostrata senza id. Disegna la linea;
  // null per un In ritardo che resta nel suo giorno (non si riordina).
  function rowSpot(box, y, id) {
    const key = box.dataset.order, day = box.dataset.day, t = id ? S.task(id) : null;
    if (t && (t.due_date || null) === day && !M.reorderable(t, key)) return null;
    const rows = dayRows(box, id), g = gapAt(rows, y), lead = leadIds(box, id);
    lineBetween(box, rows, g);
    return { key, day, ids: [...lead, ...rows.map(({ t: x }) => x.id)], index: lead.length + g };
  }
  // Gruppo di fratelli in cui entra un task del progetto aperto: i sottotask aperti
  // del padre (vista «task:<padre>») o le radici aperte della sezione box (vista del
  // progetto), nell'ordine mostrato. null se la vista non ha una chiave valida.
  function rowGroup(parentId, box) {
    if (parentId) {
      const key = 'task:' + parentId;
      return M.isViewKey(key) ? { key, ids: S.sorted(key, S.children(parentId).filter((k) => k.status !== 'done' && !k.deleted)).map((k) => k.id) } : null;
    }
    const key = projKey(ui.project);
    return box && M.isViewKey(key) ? { key, ids: topRows(box).filter(({ t }) => t.status !== 'done' && !S.parent(t)).map(({ t }) => t.id) } : null;
  }
  // Colonna del Kanban: sezione (null per «Senza sezione»), corsia e card aperte nell'ordine mostrato, senza id.
  function cardIds(col, id) {
    const [, sec, lane] = col.dataset.drop.split(':');
    const cards = $$('.card[data-open]', col).map((el) => ({ el, end: el, t: S.task(el.dataset.open) })).filter((x) => x.t && x.t.id !== id && x.t.status !== 'done');
    return { sec: sec === NO_SEC ? null : sec, lane: lane ?? null, cards, ids: cards.map((x) => x.t.id) };
  }
  // Dove entra nella colonna col il task id lasciato all'altezza y: { sec, ids, index }; disegna la linea.
  function cardSpot(col, y, id) {
    const c = cardIds(col, id);
    if (c.lane != null) return null;
    const g = gapAt(c.cards, y);
    lineBetween(col, c.cards, g);
    return { sec: c.sec, ids: c.ids, index: g };
  }
  // Porta id al posto index della lista mostrata ids della vista key, con patch (giorno,
  // sezione, padre), e passa la vista a Manuale (S.reorder). Annulla rimette campi,
  // posizioni (tutte quelle cambiate da S.reorder, info.undo), sottotask e
  // Automatico/Manuale, anche della vista di partenza (from: { key, ids, index }).
  function placeAt(id, key, ids, index, patch, msg, from) {
    const t = S.task(id);
    if (!t) return null;
    const keys = [...new Set([...SNAP, 'parent_id', ...Object.keys(patch)])];
    const prev = Object.fromEntries(keys.map((k) => [k, t[k] ?? null]));
    const modes = Object.fromEntries([key, from?.key].filter(Boolean).map((k) => [k, S.sortMode(k)]));
    const kidsPrev = S.descendants(id).map((k) => ({ id: k.id, status: k.status }));
    // Un In ritardo portato su un giorno: prima la data; il posto solo se non è più in ritardo.
    let pre = null;
    if (Object.keys(patch).length && !M.reorderable(t, key)) {
      pre = S.saveTask({ id, ...patch });
      if (!pre || Object.keys(patch).some((k) => (pre[k] ?? null) !== (patch[k] ?? null))) return null;
      patch = {};
    }
    const info = {};
    const saved = S.reorder(key, ids, id, index, patch, info) || pre;
    if (!saved) return null;
    buzz(12);
    const added = S.descendants(id).map((k) => k.id).filter((k) => !kidsPrev.some((x) => x.id === k));
    const undo = () => {
      for (const k of added) S.deleteTask(k);
      S.saveTask({ id, ...prev }, { sameSection: true });
      annullaPromemoria(info.entry?.remindersAdded, info.entry?.remindersRemoved);
      for (const k of kidsPrev) if (S.task(k.id) && S.task(k.id).status !== k.status) S.saveTask(k);
      info.undo?.();
      for (const k in modes) S.setSort(k, modes[k]);
    };
    const now = S.task(id);
    // Entrato in un'altra sezione o colonna: lo stesso messaggio di quando ci entra dal menu (regole, limite, ricorrente).
    const c = patch.section_id ? S.section(patch.section_id) : null;
    if (c && info.entry && now) { if (info.entry.done) roar(); sectionToast(t, now, c, info.entry, undo); }
    else if (now && now.status === 'done' && t.status !== 'done') { roar(); toast(`Fatto: ${titolo(t)}`, 'Annulla', undo, true); }
    else toast(msg, 'Annulla', undo);
    return saved;
  }
  // Rilascio fra due righe di un giorno di Oggi o Prossimi: in un altro giorno cambia
  // data e resta in quel punto; nello stesso giorno cambia solo il posto.
  function dayDrop(id, D) {
    const t = S.task(id), s = D.spot;
    if (!t || !s) return;
    const moved = (t.due_date || null) !== s.day;
    if (!moved && D.from && D.from.key === s.key && D.from.index === s.index) return;
    placeAt(id, s.key, s.ids, s.index, moved ? { due_date: s.day } : {},
      moved ? `Spostato a ${relDate(s.day).toLowerCase()}: ${titolo(t)}` : `Spostato: ${titolo(t)}`, D.from);
  }
  function cancelDrag() { clearTimeout(drag.timer); drag.el = null; }

  // ── Trascinare le sezioni nell'Elenco (B4) ──
  // Dall'intestazione: col mouse dopo pochi pixel, col dito dopo una pressione
  // lunga, come i task. Durante il gesto le sezioni si mostrano compresse e la
  // linea dice dove finirà; al rilascio l'ordine cambia per tutti, con Annulla.
  // L'intestazione è trascinabile solo con il permesso di scrittura.
  document.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('#main [data-secdrag]');
    if (!h || !e.isPrimary || e.button > 0 || e.target.closest('[data-secmenu]')) return;
    Object.assign(sd, { el: h, id: h.dataset.secdrag, on: false, x: e.clientX, y: e.clientY, pointerType: e.pointerType, at: null });
    if (e.pointerType !== 'mouse') sd.timer = setTimeout(secDragStart, 350);
  });
  document.addEventListener('pointermove', (e) => {
    if (!sd.el || !e.isPrimary) return;
    if (!sd.on) {
      const d = Math.hypot(e.clientX - sd.x, e.clientY - sd.y);
      if (sd.pointerType === 'mouse' && d > 6) secDragStart();
      else if (sd.pointerType !== 'mouse' && d > 10) secDragStop();
      if (!sd.on) return;
    }
    secDragMove(e.clientY);
  });
  document.addEventListener('touchmove', (e) => { if (sd.on) e.preventDefault(); }, { passive: false });
  document.addEventListener('contextmenu', (e) => { if (e.target.closest('#main [data-secdrag]') && e.pointerType !== 'mouse') e.preventDefault(); });
  document.addEventListener('pointerup', (e) => { if (sd.el && e.isPrimary) secDragEnd(true); });
  document.addEventListener('pointercancel', (e) => { if (sd.el && e.isPrimary) secDragEnd(false); });
  function secDragStart() {
    clearTimeout(sd.timer);
    if (!sd.el || !sd.el.isConnected) return secDragStop();
    sd.on = true;
    // Le sezioni si comprimono: la pagina scorre perché l'intestazione presa resti sotto il dito.
    const y0 = sd.el.getBoundingClientRect().top;
    // In cima alla pagina non si scorre oltre: lo spazio che manca va sopra la lista, fino al rilascio.
    const box = $('#main .plist');
    box?.classList.add('secDrag');
    $('#main').scrollTop += sd.el.getBoundingClientRect().top - y0;
    const manca = y0 - sd.el.getBoundingClientRect().top;
    if (box && manca > 0) box.style.paddingTop = manca + 'px';
    sd.el.closest('.psec')?.classList.add('dragging');
    buzz(15);
  }
  function secDragMove(y) {
    const box = $('#main .plist');
    if (!box) return;
    const others = $$('.psec[data-sec]', box).filter((x) => x.dataset.sec !== NO_SEC && x.dataset.sec !== sd.id);
    let at = others.findIndex((x) => { const r = x.getBoundingClientRect(); return y < r.top + r.height / 2; });
    if (at < 0) at = others.length;
    if (sd.at !== null && at !== sd.at) buzz(5);
    sd.at = at;
    const z = zoom(), b = box.getBoundingClientRect();
    const ra = others[at - 1]?.getBoundingClientRect(), rb = others[at]?.getBoundingClientRect();
    const top = ra && rb ? (ra.bottom + rb.top) / 2 : ra ? ra.bottom + 3 : rb ? rb.top - 3 : b.top;
    Object.assign(lineEl.style, { top: top / z - 1.5 + 'px', left: b.left / z + 'px', width: b.width / z + 'px' });
    lineEl.hidden = false;
    scorriAlBordo([passoMain(y)], () => { if (sd.on) secDragMove(y); });
  }
  function secDragEnd(drop) {
    const { id, on, at } = sd;
    secDragStop();
    if (!on) return;
    lineEl.hidden = true;
    drag.justDropped = true;
    setTimeout(() => { drag.justDropped = false; }, 80);
    const x = S.section(id);
    if (drop && x && at != null && !readOnly(x.project_id)) {
      const was = S.sections(x.project_id).findIndex((c) => c.id === id);
      if (at !== was) {
        buzz(12);
        S.moveSection(id, at);
        toast(`Sezione «${x.name}» spostata`, 'Annulla', () => S.moveSection(id, was));
      }
    }
    render();
  }
  function secDragStop() { clearTimeout(sd.timer); if (sd.on) scorriAlBordo(); Object.assign(sd, { el: null, on: false }); }
  // K: il trascinamento nel Kanban (F1), con la colonna di partenza e il punto fra le card.
  function dropOn(id, target, K) {
    const t = S.task(id);
    if (!t || !target) return;
    const [kind, v, lane] = target.split(':');
    // Kanban con l'ordine manuale (F1): il task entra fra le card dove l'indica la linea
    // (in un'altra colonna con le regole della sezione) e la vista passa a Manuale.
    if (kind === 'col' && lane == null && K && K.spot) {
      const sec = v === NO_SEC ? null : v, s = K.spot;
      if (K.from.sec === sec && K.from.index === s.index) return null;
      const c = sec ? S.section(sec) : null;
      return placeAt(id, K.from.key, s.ids, s.index, K.from.sec !== sec ? { section_id: sec, ...intoSec(t, c) } : {},
        K.from.sec === sec ? `Spostato: ${titolo(t)}` : c ? `In «${c.name}»: ${titolo(t)}` : `Senza sezione: ${titolo(t)}`);
    }
    if (kind === 'col') {
      // Lasciato su una sezione (anche compressa, sull'intestazione): entra in fondo.
      const r = moveToSection(id, v === NO_SEC ? null : v, { bottom: true, cross: true });
      // Nella corsia di un'altra persona: il task passa a lei (se aveva una
      // persona sola), o lei si aggiunge; in «Nessuno» non è più di nessuno.
      if (lane != null) {
        const now = S.task(id), who = now?.assignees || [], uid = Number(lane);
        const next = !uid ? [] : who.includes(uid) ? who : who.length <= 1 ? [uid] : [...who, uid];
        if (now && !readOnly(now.project_id) && JSON.stringify(next) !== JSON.stringify(who)) {
          S.saveTask({ id, assignees: next });
          if (!r) toast(uid ? `Assegnato a ${people(now.project_id).find((x) => x.id === uid)?.name || 'lei'}` : 'Non più assegnato', 'Annulla', () => S.saveTask({ id, assignees: who }));
        }
      }
      return r;
    }
    if (kind === 'date' && (v || null) !== (t.due_date || null)) {
      const prev = { id, due_date: t.due_date, due_time: t.due_time };
      S.saveTask({ id, due_date: v || null, due_time: v ? t.due_time : null });
      toast(v ? `Spostato a ${relDate(v).toLowerCase()}` : 'Data tolta', 'Annulla', () => S.saveTask(prev));
    }
    if (kind === 'proj' && (v || null) !== (t.project_id || null)) {
      const prev = { id, project_id: t.project_id };
      S.saveTask({ id, project_id: v || null });
      toast(movedTo(S.project(v), 'In nessun progetto'), 'Annulla', () => S.saveTask(prev));
    }
  }

  // ── Kanban: spostare tra sezioni, regole d'ingresso ────────
  // Entrando in una sezione il task prende le sue regole (stato, scadenza,
  // priorità, avviso, sottotask: M.enterSection). Annulla rimette tutto.
  const SNAP = ['section_id', 'position', 'status', 'due_date', 'due_time', 'priority', 'assignees', 'labels'];
  const sameProject = (a, b) => (a.project_id || null) === (b.project_id || null);
  // secId null: «Senza sezione», nessuna regola. opts: force (anche se è già lì), cross (il task di un sottoprogetto passa al progetto della sezione), quiet, explicit (campi già scritti dall'utente), bottom (in fondo alla sezione).
  function moveToSection(id, secId, opts = {}) {
    const t = S.task(id);
    if (!t || isSub(t)) return null;
    const c = secId ? S.section(secId) : null;
    if (secId && (!c || (c.project_id !== t.project_id && !opts.cross))) return null;
    const pid = c ? c.project_id : t.project_id;
    if ((t.section_id || null) === (c ? c.id : null) && !opts.force) return null;
    if (!opts.quiet) buzz(12);
    const prev = Object.fromEntries([...SNAP, ...(pid !== t.project_id ? ['project_id'] : [])].map((k) => [k, t[k] ?? null]));
    const kidsPrev = S.descendants(id).map((k) => ({ id: k.id, status: k.status }));
    // Le regole d'ingresso le applica lo store (S.enterTask), come per ogni task che entra in una sezione.
    const { task: saved, entry } = S.enterTask({ id, ...(pid !== t.project_id ? { project_id: pid } : {}), section_id: c ? c.id : null, ...(opts.bottom ? { position: M.sectionEnd(S.tasks(), pid, c ? c.id : null) } : {}) }, { explicit: opts.explicit });
    const e = entry || { patch: {}, done: false, close: [], subs: [], added: [] };
    const added = e.added || [];
    if (e.done && !opts.quiet) roar();
    if (opts.quiet) return saved;
    const undo = () => {
      S.saveTask({ id, ...prev }, { explicit: [...Object.keys(prev), 'remind'], sameSection: true });
      annullaPromemoria(e.remindersAdded, e.remindersRemoved);
      for (const k of kidsPrev) if (S.task(k.id) && S.task(k.id).status !== k.status) S.saveTask(k);
      for (const k of added) S.deleteTask(k);
    };
    if (!c) return toast('Senza sezione', 'Annulla', undo), saved;
    sectionToast(t, saved, c, e, undo);
    return saved;
  }
  // Messaggio del task t entrato nella sezione c (dal menu, sull'intestazione o
  // trascinato in un punto preciso): fatto, «Prossima volta» per un ricorrente in
  // una sezione che chiude, le regole applicate (e: M.enterSection con added) e
  // il limite della colonna superato.
  function sectionToast(t, saved, c, e, undo) {
    const n = S.tasks().filter((x) => sameProject(x, t) && !isSub(x) && x.section_id === c.id && (c.config.rules.status === 'done' || x.status !== 'done')).length;
    const lim = c.config.limit;
    const over = lim && n > lim ? ` · ${n} su ${lim}, oltre il limite` : '';
    const ruled = Object.keys(e.patch).length || e.remindersAdded?.length || e.remindersRemoved?.length || e.done || e.close.length || (e.added || []).length;
    if (saved.status === 'done') toast(`Fatto: ${t.title}${over}`, 'Annulla', undo, true);
    else if (e.done) toast(`Prossima volta: ${relDate(saved.due_date)}`, 'Annulla', undo, true);
    else toast(`In «${c.name}»${ruled ? ': ' + M.describeRules({ config: { rules: c.config.rules } }, peopleNames(t.project_id)).join(', ') : ''}${over}`, 'Annulla', undo);
  }

  // «Raccogli qui da sola»: dopo ogni modifica, all'avvio e al ritorno
  // nell'app, i task che ne hanno diritto vanno nella sezione che li raccoglie.
  let pullTimer = null;
  const schedulePull = () => { clearTimeout(pullTimer); pullTimer = setTimeout(autoPull, 400); };
  function autoPull() {
    const t0 = M.today();
    let all = null; // letti una volta sola, e solo se serve
    for (const p of S.projects()) {
      const list = S.sections(p.id);
      if (!list.some((c) => c.config.pull)) continue;
      for (const t of all || (all = S.tasks())) {
        if (t.project_id !== p.id || t.status === 'done' || isSub(t)) continue;
        const c = M.pullTarget(t, list, t0);
        if (c) moveToSection(t.id, c.id, { quiet: true });
      }
    }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) schedulePull(); });

  // ── Modifica delle sezioni ──────────────────────────────────
  const secOf = (pid, sid) => { const x = S.section(sid); return x && x.project_id === pid ? x : null; };
  const tasksInSec = (pid, sid) => S.tasks().filter((t) => t.project_id === pid && !isSub(t) && t.section_id === sid);
  // Sezione nuova in coda, o al posto index («Aggiungi sezione sopra / sotto»).
  function addColumn(pid, index = null) {
    if (S.sections(pid).length >= M.SECTION_MAX) return toast(`Al massimo ${M.SECTION_MAX} sezioni per progetto`);
    const x = S.saveSection({ project_id: pid, name: 'Nuova sezione', config: {} });
    if (!x) return;
    if (index != null) S.moveSection(x.id, index);
    openColEdit(pid, x.id, true);
  }
  // Il menu ☰ di una sezione, uguale nell'Elenco e nel Kanban (B4). Serve il permesso di scrittura.
  // Le voci di una sezione: nel foglio del ☰ e nel menu del tasto destro sul PC.
  function sectionItems(pid, sid) {
    const x = secOf(pid, sid);
    if (!x || readOnly(pid)) return null;
    const i = S.sections(pid).findIndex((c) => c.id === sid);
    const altri = S.projects().filter((q) => q.id !== pid && !readOnly(q.id));
    const tot = S.sectionTasks(sid).length;
    return [
      { label: 'Rinomina', icon: 'edit', run: () => openColEdit(pid, sid, true) },
      { label: 'Aggiungi sezione sopra', icon: 'plus', run: () => addColumn(pid, i) },
      { label: 'Aggiungi sezione sotto', icon: 'plus', run: () => addColumn(pid, i + 1) },
      { label: 'Limite e regole', icon: 'bolt', run: () => openColEdit(pid, sid) },
      ...(altri.length ? [{ label: 'Sposta in un altro progetto', icon: 'folder', run: () => pickSheet('Sposta la sezione in', altri.map((q) => ({ label: q.name, dot: q.color, run: () => {
        const undo = S.moveSectionToProject(sid, q.id);
        if (!undo) return toast(`Al massimo ${M.SECTION_MAX} sezioni per progetto`);
        toast(`Sezione «${x.name}» spostata in ${q.name}`, 'Annulla', undo);
      } }))) }] : []),
      { label: 'Archivia', icon: 'archive', note: tot ? 'I suoi task diventano fatti' : '', run: () => { const undo = S.archiveSection(sid); if (undo) toast('Sezione archiviata', 'Annulla', undo); } },
      { label: 'Elimina', icon: 'trash', danger: true, note: tot ? `Con ${tot === 1 ? 'il suo task' : `i suoi ${tot} task`}` : '', run: () => deleteSec(pid, sid) },
    ];
  }
  function sectionMenu(pid, sid) {
    const items = sectionItems(pid, sid);
    if (items) pickSheet(`Sezione «${secOf(pid, sid).name}»`, items.map((it) => ({ label: it.label, sub: it.note, run: it.run })));
  }
  // Elimina con i task: se ce ne sono si chiede, col conteggio; poi Annulla (B3).
  function deleteSec(pid, sid) {
    const c = secOf(pid, sid);
    if (!c) return false;
    const tot = S.sectionTasks(sid).length;
    if (tot && !confirm(`Eliminare la sezione «${c.name}» e ${tot === 1 ? 'il suo task' : `i suoi ${tot} task`}?`)) return false;
    const undo = S.deleteSection(sid);
    if (undo) toast(`Sezione «${c.name}» eliminata`, 'Annulla', undo);
    return !!undo;
  }
  // Le sezioni archiviate del progetto: si vedono e, con il permesso di scrittura, si ripristinano.
  function openArchivedSections(pid) {
    const list = S.archivedSections(pid), ro = readOnly(pid);
    if (!list.length) return toast('Nessuna sezione archiviata');
    pickSheet('Sezioni archiviate', list.map((x) => ({ label: x.name, sub: ro ? '' : 'Tocca per ripristinare: i task restano fatti', run: () => {
      if (ro) return;
      const undo = S.unarchiveSection(x.id);
      if (undo) toast(`Sezione «${x.name}» ripristinata`, 'Annulla', undo);
      else toast(`Al massimo ${M.SECTION_MAX} sezioni per progetto`);
    } })));
  }
  function openColEdit(pid, cid, fresh = false) {
    const body = $('#sideBody');
    if (!S.project(pid)) return;
    // A pannello aperto un sync può cambiare gli id.
    side.addEventListener('close', S.onMove((ids) => { pid = ids[pid] || pid; cid = ids[cid] || cid; }), { once: true });
    // «Assegna a» scelto ma nessuna persona ancora: la regola non c'è, la scelta resta qui.
    let colMode = null;
    const assignMode = (r) => colMode ?? (!r.assign ? '' : !r.assign.to.length ? 'none' : r.assign.add ? 'add' : 'set');
    const opt = (list, cur) => list.map(([v, l]) => `<option value="${v}" ${String(cur ?? '') === v ? 'selected' : ''}>${l}</option>`).join('');
    const draw = () => {
      const list = S.sections(pid);
      const x = secOf(pid, cid);
      const i = x ? list.findIndex((c) => c.id === cid) : -1;
      if (i < 0) return side.close();
      const c = { name: x.name, limit: x.config.limit, pull: x.config.pull, rules: x.config.rules }, r = c.rules;
      body.innerHTML = head('Sezione') + `<form class="setList colForm" novalidate>
        <label class="field"><span>Nome</span><input class="inp" name="name" maxlength="${M.SECTION_NAME_MAX}" value="${esc(c.name)}" autocomplete="off"></label>
        <div class="field"><span>I task che entrano qui diventano</span><div class="seg" role="group" aria-label="Stato"><button type="button" data-cst="" aria-pressed="${!r.status}">Come sono</button>${['todo', 'doing', 'done'].map((st) => `<button type="button" data-cst="${st}" aria-pressed="${r.status === st}">${STATUS[st]}</button>`).join('')}</div></div>
        <label class="field"><span>Limite di task (0 = nessuno)</span><input class="inp" name="limit" type="number" min="0" max="99" inputmode="numeric" value="${c.limit || 0}"></label>
        <h3 class="setGroup">${ic('bolt')}Quando un task entra qui</h3>
        <div class="grid2">
          <label class="field"><span>Data</span><select class="inp" name="due">${opt([['', 'Non cambiare'], ['today', 'Oggi'], ['tomorrow', 'Domani'], ['+3', 'Tra 3 giorni'], ['+7', 'Tra una settimana'], ['none', 'Togli la data']], r.due)}</select></label>
          <label class="field"><span>Priorità</span><select class="inp" name="priority">${opt([['', 'Non cambiare'], ['1', 'Alta'], ['2', 'Media'], ['3', 'Bassa'], ['0', 'Nessuna']], r.priority)}</select></label>
        </div>
        <label class="field"><span>Avviso</span><select class="inp" name="remind">${opt([['', 'Non cambiare'], ['notify', 'Notifica'], ['alarm', 'Sveglia'], ['none', 'Nessuno']], r.remind)}</select></label>
        ${people(pid).length > 1 ? `<label class="field"><span>Assegna</span><select class="inp" name="assignMode">${opt([['', 'Non cambiare'], ['set', 'Assegna solo a…'], ['add', 'Aggiungi agli assegnati…'], ['none', 'Togli tutti gli assegnati']], assignMode(r))}</select></label>
        <div class="chips wrap" id="colWho" ${['set', 'add'].includes(assignMode(r)) ? '' : 'hidden'}>${people(pid).map((x) => `<button type="button" class="chip" data-cwho="${x.id}" aria-pressed="${!!r.assign?.to.includes(x.id)}"><i class="av">${esc(initials(x.name))}</i>${esc(x.name)}</button>`).join('')}</div>` : ''}
        <div class="grid2">
          <label class="field"><span>Metti le etichette</span><input class="inp" name="labelsAdd" maxlength="300" list="labelList" placeholder="urgente, cliente" value="${esc((r.labels?.add || []).join(', '))}" autocomplete="off"></label>
          <label class="field"><span>Togli le etichette</span><input class="inp" name="labelsRemove" maxlength="300" placeholder="da rivedere" value="${esc((r.labels?.remove || []).join(', '))}" autocomplete="off"></label>
        </div>
        <label class="field"><span>Aggiungi sottotask (uno per riga)</span><textarea class="inp" name="subs" rows="3" placeholder="Es. Controllare il preventivo">${esc((r.subs || []).join('\n'))}</textarea></label>
        <label class="chkRow"><input type="checkbox" name="subsDone" ${r.subsDone ? 'checked' : ''}> Segna come fatti i sottotask</label>
        <h3 class="setGroup">Raccogli qui da sola</h3>
        <label class="field"><span class="sr">Raccogli qui da sola</span><select class="inp" name="pull">${opt([['', 'No'], ['late', 'I task in ritardo'], ['today', 'I task di oggi o in ritardo']], c.pull)}</select></label>
        <p class="hint spieg">Le regole valgono quando sposti un task qui, quando lo crei con «+ Aggiungi» in questa sezione e quando la sezione lo raccoglie da sola.</p>
        <div class="colMove"><button type="button" class="btn sm grow" data-cmove="-1" ${i === 0 ? 'disabled' : ''}>${ic('left')}${ui.projView === 'kanban' ? 'A sinistra' : 'Più su'}</button><button type="button" class="btn sm grow" data-cmove="1" ${i === list.length - 1 ? 'disabled' : ''}>${ui.projView === 'kanban' ? 'A destra' : 'Più giù'}${ic('right')}</button></div>
        <button type="button" class="btn danger" data-cdel>Elimina sezione</button>
      </form>`;
    };
    const update = (fn) => {
      const x = secOf(pid, cid);
      if (!x) return;
      const c = { name: x.name, limit: x.config.limit, pull: x.config.pull, rules: JSON.parse(JSON.stringify(x.config.rules)) };
      fn(c);
      S.saveSection({ id: x.id, name: c.name, config: { limit: c.limit, pull: c.pull, rules: c.rules } });
    };
    const setRule = (c, k, v) => { if (v === '' || v === false) delete c.rules[k]; else c.rules[k] = v; };
    const apply = (el) => update((c) => {
      const n = el.name;
      if (n === 'name') c.name = el.value.trim() || 'Sezione';
      if (n === 'limit') c.limit = Math.max(0, Math.min(99, Math.round(Number(el.value)) || 0));
      if (n === 'pull') c.pull = el.value;
      if (n === 'due' || n === 'remind') setRule(c, n, el.value);
      if (n === 'priority') setRule(c, n, el.value === '' ? '' : Number(el.value));
      if (n === 'subs') { const l = el.value.split('\n').map((x) => x.trim()).filter(Boolean); setRule(c, n, l.length ? l : ''); }
      if (n === 'subsDone') setRule(c, n, el.checked);
      if (n === 'labelsAdd' || n === 'labelsRemove') {
        const list = (v) => String(v || '').split(/[,\n]/).map((x) => x.replace(/^\s*\*+/, '').trim()).filter(Boolean);
        const cur = c.rules.labels || { add: [], remove: [] };
        const next = { ...cur, [n === 'labelsAdd' ? 'add' : 'remove']: list(el.value) };
        setRule(c, 'labels', next.add.length || next.remove.length ? next : '');
      }
      if (n === 'assignMode') {
        colMode = el.value;
        const to = c.rules.assign?.to || [];
        if (el.value === '') delete c.rules.assign;
        else if (el.value === 'none') c.rules.assign = { to: [], add: false };
        else if (to.length) c.rules.assign = { to, add: el.value === 'add' };
        else delete c.rules.assign;
      }
    });
    let typing = null;
    body.oninput = (e) => {
      if (!['name', 'limit', 'subs', 'labelsAdd', 'labelsRemove'].includes(e.target.name)) return;
      clearTimeout(typing);
      typing = setTimeout(() => apply(e.target), 400);
    };
    body.onchange = (e) => { if (e.target.name) { clearTimeout(typing); apply(e.target); if (e.target.name === 'assignMode') draw(); } };
    body.onclick = (e) => {
      const who = e.target.closest('[data-cwho]');
      if (who) {
        const id = Number(who.dataset.cwho);
        update((c) => {
          const mode = assignMode(c.rules);
          const to = new Set(c.rules.assign?.to || []);
          if (to.has(id)) to.delete(id); else to.add(id);
          colMode = mode;
          if (to.size) c.rules.assign = { to: [...to], add: mode === 'add' }; else delete c.rules.assign;
        });
        return draw();
      }
      const st = e.target.closest('[data-cst]');
      if (st) {
        // Cambia lo stato della sezione: i task che ci sono lo seguono.
        const v = st.dataset.cst;
        update((c) => { if (v) c.rules.status = v; else delete c.rules.status; });
        if (v) for (const t of tasksInSec(pid, cid)) for (const f of M.alignStatus(t, v, S.descendants(t.id))) S.saveTask(f);
        return draw();
      }
      const mv = e.target.closest('[data-cmove]');
      if (mv) {
        const i = S.sections(pid).findIndex((c) => c.id === cid);
        S.moveSection(cid, i + Number(mv.dataset.cmove));
        return draw();
      }
      if (e.target.closest('[data-cdel]')) {
        if (!secOf(pid, cid)) return;
        side.close();
        deleteSec(pid, cid);
      }
    };
    draw();
    if (!side.open) side.showModal();
    if (fresh) { const n = $('[name="name"]', body); n.focus(); n.select(); }
  }

  // ── Swipe sulle righe (dito) ────────────────────────────────
  // Verso destra: fatto. Verso sinistra: Rimanda. La riga scorre tutta intera
  // sopra uno sfondo della stessa forma, che si colora oltre la soglia.
  // Lo scorrimento verticale resta della pagina; la pressione lunga resta per trascinare.
  const sw = { row: null, id: null, x: 0, y: 0, dx: 0, on: false, bg: null };
  const swLimit = (row) => Math.min(110, row.offsetWidth * 0.3);
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' || !e.isPrimary || sw.bg || selOn()) return;
    const row = e.target.closest('.list .row');
    if (!row || row.closest('dialog')) return;
    const id = row.querySelector('[data-toggle]')?.dataset.toggle;
    if (id) Object.assign(sw, { row, id, x: e.clientX, y: e.clientY, dx: 0, on: false, bg: null });
  });
  function startSwipe() {
    const row = sw.row, host = row.parentElement;
    const back = row.classList.contains('done');
    const bg = document.createElement('div');
    bg.className = 'swBg';
    bg.setAttribute('aria-hidden', 'true');
    bg.innerHTML = `<span class="swDo">${ic(back ? 'undo' : 'check')}<b>${back ? 'Da fare' : 'Fatto'}</b></span><span class="swLater"><b>Rimanda</b>${ic('clock')}</span>`;
    host.classList.add('swHost');
    bg.style.top = `${row.offsetTop}px`;
    bg.style.height = `${row.offsetHeight}px`;
    row.before(bg);
    row.classList.add('swiping');
    sw.bg = bg;
  }
  document.addEventListener('pointermove', (e) => {
    if (!sw.row || !e.isPrimary || drag.active) return;
    const dx = (e.clientX - sw.x) / zoom(), dy = (e.clientY - sw.y) / zoom();
    if (!sw.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { sw.row = null; return; }
      if (Math.abs(dx) < 14 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      sw.on = true;
      cancelDrag();
      startSwipe();
    }
    sw.dx = dx;
    const { row, bg } = sw;
    const w = row.offsetWidth, lim = swLimit(row);
    const far = Math.abs(dx) > lim;
    row.style.setProperty('--sx', `${Math.max(-w * 0.75, Math.min(w * 0.75, dx))}px`);
    bg.style.setProperty('--p', Math.min(1, Math.abs(dx) / lim).toFixed(3));
    bg.classList.toggle('r', dx > 0);
    bg.classList.toggle('l', dx < 0);
    if (far !== bg.classList.contains('far')) { bg.classList.toggle('far', far); if (far) buzz(8); }
  });
  function endSwipe(apply) {
    const { row, id, dx, on, bg } = sw;
    sw.row = null;
    if (!row || !on || !bg) return;
    drag.justDropped = true;
    setTimeout(() => { drag.justDropped = false; }, 80);
    const go = apply && Math.abs(dx) > swLimit(row) && S.task(id);
    const clean = () => {
      if (sw.bg === bg) sw.bg = null;
      bg.remove();
      row.parentElement?.classList.remove('swHost');
      row.classList.remove('swiping', 'swBack');
      row.style.removeProperty('--sx');
      if (renderLater) render();
    };
    row.classList.add('swBack');
    if (go && dx > 0) {
      // Fatto: la riga esce di lato, poi l'elenco si aggiorna.
      row.style.setProperty('--sx', `${row.offsetWidth + 16}px`);
      setTimeout(() => { clean(); toggle(id); }, 170);
      return;
    }
    row.style.setProperty('--sx', '0px');
    setTimeout(clean, 220);
    if (go) openSnooze(S.task(id));
  }
  document.addEventListener('pointerup', (e) => { if (e.isPrimary) endSwipe(true); });
  document.addEventListener('pointercancel', (e) => { if (e.isPrimary) endSwipe(false); });

  // Rimanda veloce, dallo swipe: le stesse scelte del pannello del task.
  function openSnooze(t) {
    const body = $('#sideBody');
    body.onchange = null;
    const opts = snoozeOptions(t);
    body.innerHTML = head('Rimanda') + `<p class="hint">${esc(t.title || 'Senza titolo')}</p>
      <div class="snoozeBig">${opts.map((o, i) => `<button class="btn" data-sn="${i}">${o.label}<small>${esc(relDate(o.due_date))}${o.due_time ? ' ' + esc(o.due_time) : ''}</small></button>`).join('')}
      <button class="btn" data-sn="none">Senza data<small>Toglie la data</small></button></div>`;
    body.onclick = (e) => {
      const b = e.target.closest('[data-sn]');
      if (!b) return;
      const prev = { id: t.id, due_date: t.due_date, due_time: t.due_time };
      const o = b.dataset.sn === 'none' ? { due_date: null, due_time: null } : opts[Number(b.dataset.sn)];
      S.saveTask({ id: t.id, due_date: o.due_date, due_time: o.due_date ? o.due_time || null : null });
      side.close();
      toast(o.due_date ? `Rimandato a ${relDate(o.due_date).toLowerCase()}${o.due_time ? ' ' + o.due_time : ''}` : 'Data tolta', 'Annulla', () => S.saveTask(prev));
    };
    if (!side.open) side.showModal();
  }

  // ── Pannello del task ───────────────────────────────────────
  const sheet = $('#taskSheet');
  deskMq.addEventListener('change', () => {
    calApp.drag = false;
    clearTimeout(calApp.timer);
    calApp.timer = null;
    render();
  });
  const modalOpen = () => [...document.querySelectorAll('dialog[open]')].some((d) => d.matches(':modal'));
  const form = $('#taskForm');
  let editing = null;
  let newSection = null; // nuovo task creato dentro una sezione del Kanban
  // Foglio del task (#97): on se il pannello è il Foglio (app sotto i 1280px,
  // task esistente); stato 'meta' | 'tutto'; aperti: righe col campo aperto;
  // ist e prima: valori del modulo e copia del task all'apertura; salta: già
  // salvato, o chiuso da un'azione che non risalva il modulo.
  const fg = { on: false, stato: 'meta', aperti: new Set(), ist: null, salta: false, park: new Map(), barra: null };
  let fStatus = 'todo', fPriority = 0, fPlace = null;
  // Inserimento a parole: cosa ha riconosciuto, cosa resta testo, cosa è stato cambiato a mano.
  const P = window.RaptorParse;
  let fDuration = M.settleDuration({});
  let parsed = null, keepText = [], byHand = new Set(), base = {};

  const SD = window.RaptorSelettoreData;
  let fRepeat = M.settleRepeat({ repeat: 'none' });
  const taskRepeatText = () => M.isRepeat(fRepeat.repeat) ? M.repeatLabel(fRepeat.repeat, fRepeat) : '';

  function paintTaskDate() {
    const date = $('#fDate').value, time = $('#fTime').value;
    const detail = M.taskTimeLabel({ due_time: time, ...fDuration }) || M.durationLabel(fDuration);
    $('#fDateValue').textContent = [date ? cap(relDate(date)) : 'Senza data', detail].filter(Boolean).join(' · ');
    const phrase = taskRepeatText(), subtitle = $('#fDateRepeat');
    subtitle.hidden = !phrase;
    subtitle.textContent = phrase ? '↻ ' + phrase : '';
  }

  function setSeg(el, v) { for (const b of $$('button', el)) b.setAttribute('aria-pressed', String(b.dataset.v === v)); }
  // ── Promemoria del pannello e del Foglio (#267; ADR 0019) ───
  // Per id, la bozza tiene solo i campi cambiati oppure un promemoria nuovo.
  let fRem = new Map(), fAgenda, remN = 0;
  const remAgenda = () => ({ due_date: $('#fDate').value, due_time: $('#fTime').value });
  function remAgendaEffettiva(prima) {
    const agenda = remAgenda();
    if (!prima || !fAgenda) return agenda;
    return {
      due_date: agenda.due_date !== fAgenda.due_date ? agenda.due_date : prima.due_date,
      due_time: agenda.due_time !== fAgenda.due_time ? agenda.due_time : prima.due_time,
    };
  }
  const formTimed = () => {
    const { due_date, due_time } = remAgendaEffettiva(editing && S.task(editing.id));
    return !!(due_date && due_time);
  };
  const remMio = (r) => r.user_id == null || r.user_id === S.me();
  const remUguali = (a, b) => (remMio(a) ? remMio(b) : a.user_id === b.user_id) && M.sameReminder(a, b);
  function remCampi(prima, dopo) {
    const cambi = {};
    if (prima.type !== dopo.type) cambi.type = dopo.type;
    if (prima.at !== dopo.at || prima.offset_min !== dopo.offset_min) {
      cambi.at = dopo.at;
      cambi.offset_min = dopo.offset_min;
    }
    return cambi;
  }
  function remRows() {
    const membri = people($('#fProject').value), prima = editing && S.task(editing.id);
    const dopo = remAgendaEffettiva(prima);
    const salvati = prima ? S.reminders(prima.id).map((r) => ({ ...r, ...fRem.get(r.id) })) : [];
    const persi = new Set(prima ? M.lostReminders(prima, dopo, salvati) : []);
    const nuovi = [...fRem.values()].filter((r) => r.nuovo && (remMio(r) || membri.some((x) => x.id === r.user_id)) && !M.lostReminders(r.agenda, dopo, [r]).length);
    const rows = [...salvati, ...nuovi].filter((r) => !r.deleted && !persi.has(r));
    const regola = !prima && regolaAvviso();
    // Conta anche uno scritto tolto a mano: toglierlo non fa tornare l'avviso della Sezione.
    const senzaSerie = regola && M.standardReminder(dopo, [...fRem.values()].filter((r) => r.scritto), Date.now(), regola) === 'none';
    const visibili = senzaSerie ? rows.filter((r) => !r.diSerie) : rows;
    return visibili.filter((r, i) => !r.scritto || !visibili.some((x, j) => x !== r && (!x.scritto || j < i) && remUguali(x, r)))
      .sort((a, b) => remMio(b) - remMio(a) || !!a.at - !!b.at || (a.at ? a.at.localeCompare(b.at) : b.offset_min - a.offset_min));
  }
  function remBozza(rows) {
    for (const r of rows) {
      const id = 'nuovo-' + ++remN;
      fRem.set(id, { at: null, offset_min: null, ...r, id, nuovo: true,
        user_id: S.me(), created_by: S.me(), agenda: remAgendaEffettiva(editing && S.task(editing.id)) });
    }
  }
  function remTesto(tokens) {
    // «!30m !30m» può dare due avvisi diversi: conta anche quale dei due è.
    const scritti = new Map(), volte = {};
    for (const t of tokens) if (t.reminder) {
      const k = t.text.toLowerCase();
      volte[k] = (volte[k] || 0) + 1;
      scritti.set(k + '\n' + volte[k], t.reminder);
    }
    for (const [id, r] of fRem) {
      if (!r.scritto) continue;
      const valore = scritti.get(r.scritto);
      if (!valore) fRem.delete(id);
      else {
        if (!r.deleted) fRem.set(id, { ...r, at: null, offset_min: null, ...valore, agenda: remAgenda() });
        scritti.delete(r.scritto);
      }
    }
    for (const [scritto, r] of scritti) remBozza([{ ...r, scritto }]);
  }
  function remAuto(type, offset_min = 0) {
    fRem = new Map();
    if (type && type !== 'none') remBozza([{ type, offset_min }]);
  }
  // Un anticipo senza data conta da oggi. In sola lettura la data non si tocca.
  const remVuoleData = () => !remAgendaEffettiva(editing && S.task(editing.id)).due_date && !(editing && readOnly(editing.project_id)) && remRows().some((r) => !r.at && (r.nuovo || remMio(r)));
  const remTipo = (r) => (r.type === 'alarm' ? 'Sveglia' : 'Notifica');
  const remQuando = (r) => (r.at ? `${cap(relDate(r.at.slice(0, 10)))} alle ${r.at.slice(11)}` : r.offset_min || formTimed() ? cap(P.OFFSET_LABEL(r.offset_min)) : `Alle ${M.DEFAULT_TIME}`);
  const remChi = (r) => (remMio(r) ? 'Io' : people($('#fProject').value).find((x) => x.id === r.user_id)?.name || 'Un\'altra persona');
  function paintRemind() {
    const rows = remRows(), mine = rows.filter(remMio), condiviso = people($('#fProject').value).length > 1;
    const html = rows.map((r) => {
      const chi = condiviso || !remMio(r) ? remChi(r) : '', detto = esc([remTipo(r), remQuando(r), chi].filter(Boolean).join(', '));
      const testo = `<b>${esc(remQuando(r))}</b><small>${esc([remTipo(r), chi].filter(Boolean).join(' · '))}</small>`;
      return `<div class="file rem">${ic(r.type === 'alarm' ? 'alarm' : 'bell')}${S.canEditReminder(r)
        ? `<button type="button" class="fname" data-rem="${esc(r.id)}" aria-haspopup="dialog" aria-label="Cambia: ${detto}">${testo}</button><button type="button" class="iconBtn" data-rem-del="${esc(r.id)}" aria-label="Togli: ${detto}">${ic('close')}</button>`
        : `<span class="fname">${testo}</span>`}</div>`;
    }).join('');
    // Solo se è cambiato: un sync non deve far perdere il fuoco.
    const box = $('#fRems');
    if (box._html !== html) {
      const attivo = document.activeElement;
      const azione = box.contains(attivo) && (attivo.dataset.rem ? 'rem' : attivo.dataset.remDel ? 'remDel' : null);
      const id = azione && attivo.dataset[azione];
      box.innerHTML = box._html = html;
      box.hidden = !html;
      if (id) {
        const prossimo = $$('button', box).find((b) => b.dataset[azione] === id) || $('#fRemAdd');
        prossimo.focus({ preventScroll: true });
      }
    }
    // Il pulsante del nuovo task dice se avviserà, anche con il campo chiuso.
    const [r] = rows;
    $('#fQuick [data-more="remind"]').textContent = rows.length > 1 ? `${rows.length} promemoria` : !r ? 'Promemoria' : remTipo(r)
      + (r.at ? ' ' + r.at.slice(11) : oraAvviso({ remind: r.type, remind_offset: r.offset_min, due_date: $('#fDate').value || M.today(), due_time: $('#fTime').value || null }));
    const hint = $('#fHint'), sveglia = mine.some((x) => x.type === 'alarm');
    hint.classList.remove('warn');
    hint.hidden = !mine.length;
    if (!mine.length) return;
    let txt = '';
    if (mine.some((x) => !x.at)) txt = remVuoleData() ? 'Senza data il promemoria usa la data di oggi.' : !formTimed() ? `Senza orario il promemoria parte alle ${M.DEFAULT_TIME}.` : '';
    if (S.isApp) {
      txt += sveglia ? ' La sveglia suona a schermo intero, anche con il telefono in silenzioso.' : ' Notifica sul telefono, anche ad app chiusa e senza rete.';
    } else if (sveglia) {
      txt += " Nel browser la sveglia arriva come notifica insistente; a schermo intero suona nell'app Android.";
    } else {
      txt += pushState.subscribed ? ' Notifica push su questo browser e sugli altri dispositivi collegati.' : ' Per riceverla anche a pagina chiusa attiva le notifiche nelle Impostazioni.';
      if (!pushState.subscribed) hint.classList.add('warn');
    }
    hint.textContent = txt.trim();
  }
  // Cambiati a mano. id: quello da cui riprende il fuoco, che la riga ridisegnata perderebbe.
  function remCambiati(id) {
    byHand.add('remind');
    paintRemind();
    saveLabel();
    if (fg.on) fgDisegna();
    const riga = id && $$('[data-rem]', sheet).find((b) => b.dataset.rem === id);
    (fg.on && !fg.aperti.has('promemoria') ? $('[data-fg="promemoria"]', sheet) : riga || $('#fRemAdd'))?.focus();
  }
  // Arrivati dal sync a pannello aperto. Nel Foglio la riga può comparire o tornare chip.
  function remArrivati() {
    paintRemind();
    if (!fg.on) return;
    if (!fg.aperti.has('promemoria') && !!$('[data-fgv="promemoria"]', sheet) !== remRows().length > 0) setTimeout(() => { if (fg.on) fgDisegna(); });
    else fgValori();
  }
  // Aggiunge un promemoria al pannello, o cambia r. Si salva con il task.
  function remEdit(r) {
    const body = $('#sideBody'), pid = $('#fProject').value;
    const { due_date: day, due_time } = remAgendaEffettiva(editing && S.task(editing.id)), time = due_time || M.DEFAULT_TIME;
    // Con un server che non conosce i promemoria personali si mettono solo i propri.
    const altri = r || readOnly(pid) || S.snapshot().remindersKnown !== 2 ? [] : people(pid).filter((x) => x.id !== S.me());
    // Senza data, e senza poterla mettere, un anticipo non suonerebbe mai.
    const solo = !day && !!editing && readOnly(editing.project_id);
    let type = r?.type || 'notify', offset = r && !r.at ? r.offset_min : remRows().some((x) => remMio(x) && x.offset_min === 0) ? 30 : 0;
    let preciso = !!r?.at || solo, quando = r?.at || `${day}T${time}`;
    // Di partenza l'ora del task, se deve ancora venire, se no fra un'ora.
    if (!r?.at && !(new Date(quando).getTime() > Date.now())) quando = M.stamp(Date.now() + 3600000).slice(0, 14) + '00';
    let giorno = quando.slice(0, 10);
    body.oninput = body.onchange = null;
    body.innerHTML = head('Promemoria') + `<form class="setList" id="remForm" novalidate>
      ${r && !remMio(r) ? `<p class="hint">Avvisa ${esc(remChi(r))}.</p>` : ''}
      <div class="seg" role="group" aria-label="Tipo" id="remType"><button type="button" data-v="notify">${ic('bell')}Notifica</button><button type="button" data-v="alarm">${ic('alarm')}Sveglia</button></div>
      ${altri.length ? `<label class="field"><span>Chi avvisare</span><select class="inp" name="who"><option value="">Io</option>${altri.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label>` : ''}
      <div class="field"><span class="lbl" id="lblRemWhen">Quando</span><div class="offs" role="group" aria-labelledby="lblRemWhen" id="remOffs"></div></div>
      <div class="setList" id="remAt"><div class="datePicker" data-date-picker></div><div class="field"><span aria-hidden="true">Ora</span>${timeField('time', quando.slice(11), 'Ora')}</div></div>
      <p class="hint warn" id="remErr" role="status" hidden></p>
      <button type="submit" class="btn primary">${r ? 'Applica' : 'Aggiungi'}</button></form>`;
    const f = $('#remForm', body), err = $('#remErr', body);
    const passi = solo ? [] : [...new Set([...M.OFFSETS.map(([v]) => v), offset])].sort((a, b) => a - b);
    const paint = () => {
      err.hidden = true;
      setSeg($('#remType', body), type);
      $('#remOffs', body).innerHTML = passi.map((v) => `<button type="button" class="chip" data-off="${v}" aria-pressed="${!preciso && v === offset}">${esc(remQuando({ offset_min: v }))}</button>`).join('')
        + `<button type="button" class="chip" data-off="preciso" aria-pressed="${preciso}">Giorno e ora precisi</button>`;
      $('#remAt', body).hidden = !preciso;
    };
    const calendario = () => SD.mountDate($('[data-date-picker]', f), {
      getDate: () => giorno, setDate: (d) => { giorno = d; err.hidden = true; }, quickDates: [], dateLabel: (d) => cap(longDate(d)),
      close: () => { calendario(); $(`[data-date-day="${giorno}"]`, f).focus(); },
    });
    paint();
    paintTimes(f);
    calendario();
    body.onclick = (e) => {
      if (clickTime(e, f)) return;
      const t = e.target.closest('#remType button'), o = e.target.closest('[data-off]');
      if (t) type = t.dataset.v;
      else if (o) { preciso = o.dataset.off === 'preciso'; if (!preciso) offset = Number(o.dataset.off); } else return;
      const { off } = o?.dataset || {};
      paint();
      if (off) $(`[data-off="${off}"]`, body).focus();
    };
    f.onsubmit = (e) => {
      e.preventDefault();
      const di = (testo) => { err.hidden = false; err.textContent = testo; };
      const x = { type, at: preciso ? `${giorno}T${f.time.value}` : null, offset_min: preciso ? null : offset };
      const user_id = r ? r.user_id : Number(f.who?.value) || S.me();
      const id = r ? r.id : 'nuovo-' + ++remN;
      const corrente = r && !r.nuovo ? S.reminders(editing.id).find((y) => y.id === id) : null;
      const delta = r ? remCampi(r, x) : x;
      const valore = { ...corrente, ...fRem.get(id), ...delta, user_id };
      if (delta.at && new Date(delta.at).getTime() <= Date.now()) return di('Questo momento è già passato: scegline uno che deve ancora venire.');
      if (Object.keys(delta).length && remRows().some((y) => y.id !== id && remUguali(y, valore))) return di('C\'è già un promemoria uguale.');
      if (!r || r.nuovo) {
        if (r?.scritto) fRem.set('tolto-' + ++remN, { ...r, deleted: 1 });
        fRem.set(id, { ...valore, scritto: null, diSerie: false, id, nuovo: true, created_by: S.me(), agenda: remAgendaEffettiva(editing && S.task(editing.id)) });
      }
      else if (corrente) {
        const cambi = remCampi(corrente, valore);
        if (Object.keys(cambi).length) fRem.set(id, cambi);
        else fRem.delete(id);
      }
      side.close();
      remCambiati(id);
      if (remMio({ user_id })) permessiAvviso(type);
    };
    // Un sync può cambiargli l'id mentre lo si modifica.
    if (r) side.addEventListener('close', S.onMove((ids) => { r = { ...r, id: ids[r.id] || r.id }; }), { once: true });
    if (!side.open) side.showModal();
  }
  // I campi da scrivere si leggono prima del task: il suo salvataggio può
  // eliminare l'anticipo che la bozza ha trasformato in un istante preciso.
  function remDaSalvare() {
    const rows = new Map(remRows().map((r) => [r.id, r])), cambi = [...fRem], natoColTask = !editing;
    const prima = new Map(editing ? S.reminders(editing.id).map((r) => [r.id, r]) : []);
    return (task_id) => {
      const annulla = [];
      const nuovo = ({ type, at, offset_min, notified_at, ...r }) => {
        if (S.reminders(task_id).some((y) => remUguali(y, { ...r, type, at, offset_min }))) return;
        const x = S.saveReminder({ task_id, type, at, offset_min, ...(notified_at && { notified_at }), ...(remMio(r) ? {} : { user_id: r.user_id }) }, { natoColTask });
        if (x) annulla.push(() => { if (S.reminders(task_id).some((y) => y.id === x.id)) S.deleteReminder(x.id); });
      };
      for (const [id, x] of cambi) {
        const r = rows.get(id), era = prima.get(id);
        if (x.nuovo) { if (r) nuovo(r); continue; }
        if (!era) continue;
        if (S.snapshot().reminders[id]?.deleted) { if (r) nuovo(r); continue; }
        if (!r && !x.deleted) continue;
        const patch = x.deleted ? { deleted: 1 } : remCampi(era, r);
        if (!Object.keys(patch).length) continue;
        const scritto = S.saveReminder({ id, ...patch });
        if (!scritto) continue;
        annulla.push(() => {
          const attuale = S.snapshot().reminders[id];
          if (!attuale) return;
          if (patch.deleted) { if (attuale.deleted) S.saveReminder({ id, deleted: 0 }); return; }
          if (attuale.deleted) return;
          const inverso = {};
          if ('type' in patch && attuale.type === scritto.type) inverso.type = era.type;
          if ('at' in patch && attuale.at === scritto.at && attuale.offset_min === scritto.offset_min) {
            inverso.at = era.at;
            inverso.offset_min = era.offset_min;
          }
          if (Object.keys(inverso).length) S.saveReminder({ id, ...inverso });
        });
      }
      fRem = new Map();
      fAgenda = remAgenda();
      return () => annulla.forEach((fn) => fn());
    };
  }
  function annullaPromemoria(aggiunti = [], tolti = []) {
    for (const r of aggiunti) {
      const cur = S.snapshot().reminders[r.id];
      if (cur && !cur.deleted && M.sameReminder(cur, r)) S.deleteReminder(r.id);
    }
    remRimetti(tolti);
  }
  function remRimetti(rows) {
    for (const r of rows) {
      if (S.snapshot().reminders[r.id]?.deleted && S.canEditReminder(r)) S.saveReminder({ id: r.id, deleted: 0 });
    }
  }
  // Gli anticipi altrui spariscono solo sul server. Dopo «Annulla» aspettiamo
  // una risposta riuscita che includa il ripristino del task, anche dopo un errore.
  const remInAttesa = new Map();
  S.onChange(() => {
    const stato = S.status(), dati = S.snapshot();
    for (const [id, { r, link, me, prima }] of remInAttesa) {
      if (link !== S.link() || me !== S.me()) { remInAttesa.delete(id); continue; }
      if (stato === prima || stato.error || dati.remindersKnown !== 2 || dati.dirty.tasks[r.task_id] || dati.again != null) continue;
      remInAttesa.delete(id);
      const t = S.task(r.task_id);
      // Tolta di nuovo l'ora, l'anticipo non torna.
      if (!t || t.deleted || !(t.due_date && t.due_time) || readOnly(t.project_id) || !people(t.project_id).some((x) => x.id === r.user_id)
        || S.reminders(t.id).some((x) => x.id === id || remUguali(x, r))) continue;
      S.saveReminder({ task_id: t.id, user_id: r.user_id, type: r.type, at: r.at, offset_min: r.offset_min });
    }
  });
  function remAnnulla(fn) {
    const persi = S.cutReminders();
    return () => {
      remRimetti(persi);
      fn();
      const tutti = [...persi, ...S.cutReminders()];
      remRimetti(tutti);
      if (!S.hasServer()) return;
      const prima = S.status(), link = S.link(), me = S.me();
      for (const r of tutti) if (!S.canEditReminder(r)) remInAttesa.set(r.id, { r, link, me, prima });
      if (remInAttesa.size) void S.sync();
    };
  }

  // Un task nuovo: solo la frase, i pezzi capiti e quattro pulsanti per
  // cambiarli. Un task esistente: tutti i campi, Rimanda e Segna come fatto.
  function openTask(t, defaults = {}) {
    // Dal Foglio a un altro task (padre, sottotask): prima si salva.
    if (fg.on) { fgSalva(); fgEsci(); }
    editing = t;
    newSection = t ? null : defaults.section || null;
    const v = t || { title: '', notes: '', due_date: defaults.due_date ?? null, due_time: defaults.due_time || null, ...M.settleDuration(defaults), project_id: defaults.project_id ?? (ui.tab === 'progetto' && ui.project !== 'none' ? ui.project : null), status: defaults.status || 'todo', repeat: 'none',
      remind: defaults.remind || M.defaultRemind(defaults), remind_offset: defaults.remind_offset || 0, priority: defaults.priority || 0, deadline: defaults.deadline || null, assignees: defaults.assignees || [], labels: defaults.labels || [] };
    const par = t && S.parent(t);
    sheet.className = 'sheet task ' + (t ? 'isEdit' : 'isNew') + (par ? ' isSub' : '');
    for (const b of $$('[data-more]', sheet)) b.setAttribute('aria-expanded', 'false');
    const p = t && S.project(t.project_id);
    $('#taskSheetTitle').innerHTML = !t ? 'Nuovo task'
      : par ? `<button type="button" class="kicker parentLink" data-parent-open="${esc(par.id)}" aria-label="${S.ancestors(t.id).length > 1 ? 'Vai a un antenato' : 'Apri ' + esc(par.title || 'Senza titolo')}">${ic('left')}<i style="background:${esc(p ? p.color : NO_PROJECT)}"></i><span>${esc(p ? p.name : noProjectName('Senza progetto'))} › ${esc(par.title || 'Senza titolo')}</span></button>`
      : `<span class="kicker"><i style="background:${esc(p ? p.color : NO_PROJECT)}"></i>${esc(p ? p.name : noProjectName('Senza progetto'))}</span>`;
    // Anche un sottotask ha i suoi figli diretti; a L4 la sezione non c'è.
    $('#fSubsBox').hidden = !t || M.level(t, S.task) >= M.MAX_LEVEL;
    $('#fSubNew').value = '';
    paintSubAdd();
    $('#fDone').hidden = !t;
    $('#fDone').textContent = t && t.status === 'done' ? 'Segna da fare' : 'Segna come fatto';
    $('#fSnoozeBox').hidden = !t || t.status === 'done';
    if (t) $('#fSnooze').innerHTML = snoozeOptions(t).map((o, i) => `<button type="button" class="chip" data-snooze="${i}">${o.label}</button>`).join('');
    $('#fTitle').value = v.title;
    $('#fNotes').value = v.notes || '';
    $('#fDate').value = v.due_date || '';
    $('#fTime').value = v.due_time || '';
    $('#fStart').value = v.start_date || '';
    $('#fDeadline').value = v.deadline || '';
    fDuration = M.settleDuration(v);
    $('#fDepFind').value = '';
    $('#fDepRes').hidden = true;
    const inboxP = S.inbox();
    $('#fProject').innerHTML = (inboxP ? `<option value="${esc(inboxP.id)}">${esc(inboxP.name)}</option>` : `<option value="">${noProjectName('Nessun progetto')}</option>`) + projTree().filter(({ p }) => !readOnly(p.id) || p.id === v.project_id)
      .map(({ p, path }) => `<option value="${esc(p.id)}">${esc(path)}${p.role === 'read' ? ' (sola lettura)' : ''}</option>`).join('');
    $('#fProject').value = v.project_id || inboxP?.id || '';
    fWho = new Set(v.assignees || []);
    paintWho();
    fLabels = [...(v.labels || [])];
    $('#fLabelIn').value = ''; // rimasto a metà nel task aperto prima
    paintLabels();
    // Progetto condiviso in sola lettura: si guarda soltanto.
    const ro = !!t && readOnly(t.project_id);
    $('#fReadOnly').hidden = !ro;
    for (const el of form.elements) if (!el.closest('.sheetHead') && !el.closest('#fTalkSeg') && !el.closest('.more-remind') && el.id !== 'fSave') el.disabled = ro;
    $('#fTalkBox').hidden = !t || !S.hasServer();
    $('#fComment').value = '';
    talkTab = 'comments';
    paintTalk();
    sheet.classList.toggle('ro', ro);
    fRepeat = M.settleRepeat(v);
    fStatus = v.status; setSeg($('#fStatus'), fStatus);
    fPriority = v.priority || 0; setSeg($('#fPriority'), String(fPriority));
    fPlace = v.place ? { ...v.place } : null;
    paintPlace();
    $('#fMic').hidden = !!t || !voiceOk();
    $('#fPomoBox').hidden = !t || t.status === 'done';
    paintPomoField();
    $('#fFilesBox').hidden = !t || !S.hasServer();
    paintFiles();
    parsed = null;
    fAgenda = remAgenda();
    if (t) fRem = new Map(); else remAuto(v.remind, v.remind_offset);
    paintRemind();
    $('#fDelete').hidden = !t;
    $('#fDelAsk').hidden = true;
    testoDaCapo();
    if (!t && defaults.remind) byHand.add('remind');
    saveLabel();
    paintSubs();
    paintDeps();
    fg.ist = t ? readForm() : null;
    if (t && appNav()) fgEntra();
    // Sempre in sovraimpressione, centrato sopra a tutto (come gli eventi).
    if (!sheet.open) sheet.showModal();
    if (fg.on && document.activeElement === $('#fgCrumb')) $('#fgCrumb').blur();
    sheet.scrollTop = 0;
    if (!t) setTimeout(() => $('#fTitle').focus(), 50);
  }

  // Dal pannello del nuovo task si passa a evento o sveglia con quello già scritto.
  $('#fKind').addEventListener('click', (e) => {
    const k = e.target.closest('[data-kind]')?.dataset.kind;
    if (!k || k === 'task') return;
    const text = $('#fTitle').value.trim();
    const r = text ? P.parse(text, { projects: [], ignore: [] }) : {};
    const time = $('#fTime').value || r.due_time || null;
    const date = $('#fDate').value || r.due_date || composeDefaults().due_date || M.today();
    sheet.close();
    if (k === 'event') openEvent(null, { title: r.title || '', start_date: date, end_date: date, start_time: time, ...evFine(date, time, fDuration.duration_unit === 'minute' ? fDuration.duration : r.duration) });
    else openAlarm(null, { time: time || '07:00', label: r.title && r.title !== 'Sveglia' ? r.title : '' });
  });

  // ── Sottotask, dentro il pannello del task padre ────────────
  function paintSubs() {
    if (!editing || $('#fSubsBox').hidden) return;
    const kids = S.children(editing.id);
    const d = kids.filter((k) => k.status === 'done').length;
    $('#lblSubs').textContent = kids.length ? `Sottotask · ${d}/${kids.length}` : 'Sottotask';
    $('#fExplode').hidden = kids.length < 1 || readOnly(editing.project_id);
    $('#fExplodeAsk').hidden = true;
    // Aperti nell'Ordinamento della vista «task:<padre>» (F1), poi i fatti.
    $('#fSubs').innerHTML = [...S.sorted('task:' + editing.id, kids.filter((k) => k.status !== 'done')), ...kids.filter((k) => k.status === 'done')].map((k) => {
      const done = k.status === 'done';
      return `<div class="row ${done ? 'done' : ''}" style="--c:${esc(color(k))}">
        <button type="button" class="check" data-sub-toggle="${k.id}" aria-pressed="${done}" aria-label="${done ? 'Segna da fare' : 'Segna come fatto'}: ${esc(k.title)}">${checkSvg}</button>
        <button type="button" class="open" data-sub-open="${k.id}"><span class="ttl">${esc(k.title || 'Senza titolo')}</span>${metaHtml(k, { project: false })}</button></div>`;
    }).join('');
  }
  // Prima di passare dal padre a un sottotask (o indietro) si tengono le modifiche.
  function keepForm() {
    if (fg.on) return fgSalva();
    const row = editing && S.task(editing.id);
    if (!row) return;
    if (soloParole()) titoloDiPrima();
    const m = cambiati(), promemoria = remDaSalvare();
    if (m) S.saveTask(m, scrittiIn(m));
    promemoria(row.id);
    if (m) ripartiDaQui();
  }
  // «domani alle 9» e «!30m prima» funzionano anche qui; progetto e sezione sono quelli
  // del padre, quindi «#» e «/» restano testo. subKeep: le parole toccate, da lasciare nel nome.
  let subKeep = [];
  const subParse = (text) => (P && text && editing ? P.parse(text, { projects: [], newProjects: false, labels: allLabels(), peopleForProject: people, me: S.me(), project_id: editing.project_id, ignore: subKeep }) : null);
  // Come la barra veloce: solo data e ora non crea nulla, il + si spegne.
  const subEmpty = (r) => !!r && !r.title && r.tokens.length > 0;
  function paintSubAdd() {
    const text = $('#fSubNew').value.trim(), box = $('#fSubParsed');
    if (!text) subKeep = [];
    const r = subParse(text);
    $('#fSubAdd').disabled = subEmpty(r);
    box.hidden = !r?.tokens.length;
    box.innerHTML = box.hidden ? '' : pezziCapiti(r);
  }
  function addSub() {
    const inp = $('#fSubNew');
    const text = inp.value.trim();
    if (!text || !editing) return;
    const r = subParse(text);
    if (subEmpty(r)) return inp.focus();
    // Posizione esplicita: il sottotask scritto qui va in fondo agli altri, come in Todoist.
    const f = { parent_id: editing.id, title: (r && r.title) || text, status: 'todo', position: Date.now() };
    if (r && r.tokens.length) {
      Object.assign(f, { due_date: r.due_date, due_time: r.due_time, deadline: r.deadline, ...M.settleDuration(r), ...M.settleRepeat(r), priority: r.priority, labels: r.labels, assignees: r.assignees });
    }
    const saved = S.saveTask(f, { written: r?.reminders || [] });
    permessiAvviso(tipoAvviso(S.myReminders(saved.id)), !r?.reminders.length);
    inp.value = '';
    paintSubAdd();
    paintSubs();
    inp.focus();
  }
  // Esplodi: i figli diretti salgono di un livello con i loro sottoalberi (M.explodePatch).
  $('#fExplode').addEventListener('click', () => {
    const n = S.children(editing.id).length;
    $('#fExplodeAsk').hidden = false;
    $('#fExplodeAsk').innerHTML = `<p class="hint">${n === 1 ? 'Il sottotask diventa un task singolo' : `I ${n} sottotask diventano task singoli`}. E «${esc(editing.title || 'Senza titolo')}»?</p>
      <div class="btns"><button type="button" class="btn sm" data-explode="keep">Tienilo</button><button type="button" class="btn sm danger" data-explode="drop">Eliminalo</button><button type="button" class="btn sm" data-explode="no">Annulla</button></div>`;
  });
  $('#fExplodeAsk').addEventListener('click', (e) => {
    const b = e.target.closest('[data-explode]');
    if (!b) return;
    if (b.dataset.explode === 'no') { $('#fExplodeAsk').hidden = true; return; }
    keepForm();
    const par = S.task(editing.id);
    const kids = S.children(par.id);
    const { patches, undo } = M.explodePatch(par, kids);
    for (const f of patches) S.saveTask(f);
    const drop = b.dataset.explode === 'drop';
    if (drop) S.deleteTask(par.id);
    sheet.close();
    toast(`${kids.length} ${kids.length === 1 ? 'task singolo' : 'task singoli'}${drop ? ', padre eliminato' : ''}`, 'Annulla', () => {
      if (drop) S.saveTask({ id: par.id, deleted: 0 });
      for (const f of undo) S.saveTask(f);
    });
  });
  $('#fSubNew').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); addSub(); } });
  $('#fSubAdd').addEventListener('click', addSub);
  $('#fSubNew').addEventListener('input', paintSubAdd);
  $('#fSubParsed').addEventListener('click', (e) => {
    const b = e.target.closest('[data-keep]');
    if (!b) return;
    subKeep.push(b.dataset.keep);
    paintSubAdd();
    $('#fSubNew').focus();
  });
  // Nel Foglio il sottotask si scrive nell'Aggiunta rapida, con il padre già scelto; va in fondo agli altri.
  $('#fSubQa').addEventListener('click', () => {
    const ultimo = S.children(editing.id).reduce((a, k) => (a && (a.position || 0) > (k.position || 0) ? a : k), null);
    apriAggiunta({ parent_id: editing.id, project_id: editing.project_id, after: ultimo?.id || null });
  });
  $('#fSubs').addEventListener('click', (e) => {
    const tg = e.target.closest('[data-sub-toggle]');
    if (tg) { S.toggleDone(tg.dataset.subToggle); return paintSubs(); }
    const op = e.target.closest('[data-sub-open]');
    if (op) { keepForm(); openTask(S.task(op.dataset.subOpen)); }
  });
  $('#taskSheetTitle').addEventListener('click', (e) => {
    if (e.target.closest('[data-parent-open]')) vaiA(editing);
  });
  // Percorso in testa al task: col solo padre lo apre; con più antenati
  // l'elenco «Vai a» con la catena, dalla radice al padre.
  function vaiA(t) {
    const chain = S.ancestors(t.id).reverse();
    const apri = (x) => { keepForm(); openTask(S.task(x.id)); };
    if (chain.length > 1) return pickSheet('Vai a', chain.map((x) => ({ label: x.title || 'Senza titolo', run: () => apri(x) })));
    if (chain.length) apri(chain[0]);
  }

  // ── Dipendenze, dentro il pannello del task ─────────────────
  // «Dipende da»: i task che vanno fatti prima. Finché sono aperti questo è
  // bloccato (in grigio, con il lucchetto). Sotto: chi aspetta questo task.
  function paintDeps() {
    const box = $('#fDepsBox');
    box.hidden = !editing;
    if (!editing) return;
    const t = S.task(editing.id) || editing;
    const list = PL.deps(t).map(S.task).filter(Boolean);
    const open = list.filter((d) => d.status !== 'done').length;
    $('#lblDeps').textContent = list.length ? `Dipende da · ${open ? open + ' da fare' : 'tutti fatti'}` : 'Dipende da';
    $('#fDeps').innerHTML = list.map((d) => {
      const done = d.status === 'done';
      return `<div class="row dep ${done ? 'done' : ''}" style="--c:${esc(color(d))}">
        <span class="depSt" title="${done ? 'Fatto' : 'Da fare'}">${ic(done ? 'check' : 'lock')}</span>
        <button type="button" class="open" data-dep-open="${d.id}"><span class="ttl">${esc(d.title || 'Senza titolo')}</span>${metaHtml(d, { project: d.project_id !== t.project_id })}</button>
        <button type="button" class="iconBtn" data-dep-del="${d.id}" aria-label="Togli la dipendenza da ${esc(d.title)}">${ic('close')}</button></div>`;
    }).join('');
    const nx = PL.dependents(t.id, S.tasks());
    const el = $('#fDepNext');
    el.hidden = !nx.length;
    el.innerHTML = nx.length ? `${ic('lock')}<span>Aspettano questo: ${nx.map((n) => `<button type="button" class="linkBtn" data-dep-open="${n.id}">${esc(n.title || 'Senza titolo')}</button>`).join(', ')}</span>` : '';
  }
  // Prima i task dello stesso progetto; niente giri (A dopo B dopo A).
  function paintDepRes() {
    const t = editing && S.task(editing.id);
    const res = $('#fDepRes');
    if (!t) { res.hidden = true; return; }
    const q = fold($('#fDepFind').value.trim());
    const have = new Set(PL.deps(t));
    const list = S.tasks().filter((x) => x.id !== t.id && !have.has(x.id) && x.status !== 'done' && x.parent_id !== t.id && (!q || fold(x.title).includes(q)) && !PL.wouldCycle(t.id, x.id, S.task))
      .sort((a, b) => ((b.project_id === t.project_id) - (a.project_id === t.project_id)) || byDue(a, b)).slice(0, 8);
    res.hidden = false;
    res.innerHTML = list.length ? list.map((x) => `<button type="button" class="depPick" data-dep-add="${x.id}" style="--c:${esc(color(x))}"><span class="ttl">${esc(x.title || 'Senza titolo')}</span>${metaHtml(x, { project: x.project_id !== t.project_id })}</button>`).join('')
      : `<p class="hint">${q ? 'Nessun task aperto con queste parole' : 'Nessun altro task aperto'}</p>`;
  }
  // t viene dopo dep. Se cominciava prima che dep finisca, si sposta dopo
  // (con chi lo segue); Annulla rimette date e dipendenze.
  function addDep(tId, depId) {
    const t = S.task(tId), d = S.task(depId);
    if (!t || !d || tId === depId) return false;
    const prev = PL.deps(t);
    if (prev.includes(depId)) return false;
    if (PL.wouldCycle(tId, depId, S.task)) { toast(`«${d.title}» aspetta già «${t.title}»`); return false; }
    if (prev.length >= PL.MAX_DEPS) { toast(`Al massimo ${PL.MAX_DEPS} dipendenze per task`); return false; }
    const before = { id: tId, start_date: t.start_date || null, due_date: t.due_date || null };
    let sh = null, movedSelf = false;
    sh = quietly(() => {
      S.saveTask({ id: tId, deps: [...prev, depId] });
      const a = PL.span(d), b = PL.span(S.task(tId));
      if (a && b && d.status !== 'done' && b.start < a.end) {
        const k = PL.diff(b.start, a.end);
        S.saveTask({ id: tId, start_date: t.start_date ? PL.add(t.start_date, k) : null, due_date: t.due_date ? PL.add(t.due_date, k) : null });
        movedSelf = true;
      }
    });
    buzz(12);
    const n = sh ? sh.moved.length : 0;
    toast(`«${t.title}» dopo «${d.title}»${movedSelf ? `: spostato a ${relDate(S.task(tId).due_date || S.task(tId).start_date).toLowerCase()}` : ''}${n ? ` (e ${n} dopo)` : ''}`, 'Annulla', () => {
      S.saveTask({ ...before, deps: prev });
      if (sh) for (const x of sh.before) S.saveTask(x);
    });
    return true;
  }
  $('#fDepFind').addEventListener('input', paintDepRes);
  $('#fDepFind').addEventListener('focus', paintDepRes);
  $('#fDepFind').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.target.blur(); $('#fDepRes').hidden = true; } });
  $('#fDepFind').addEventListener('blur', () => setTimeout(() => { if (document.activeElement?.closest('#fDepRes')) return; $('#fDepRes').hidden = true; }, 200));
  $('#fDepsBox').addEventListener('click', (e) => {
    const add = e.target.closest('[data-dep-add]');
    if (add && editing) { addDep(editing.id, add.dataset.depAdd); $('#fDepFind').value = ''; $('#fDepRes').hidden = true; return paintDeps(); }
    const del = e.target.closest('[data-dep-del]');
    if (del && editing) {
      const t = S.task(editing.id), prev = PL.deps(t);
      S.saveTask({ id: t.id, deps: prev.filter((x) => x !== del.dataset.depDel) });
      toast('Dipendenza tolta', 'Annulla', () => { S.saveTask({ id: t.id, deps: prev }); paintDeps(); });
      return paintDeps();
    }
    const op = e.target.closest('[data-dep-open]');
    if (op) { keepForm(); openTask(S.task(op.dataset.depOpen)); }
  });

  // I pezzi capiti di un testo, da toccare per lasciarli nel titolo.
  const chipCapiti = (r) => r.tokens.map((t) => `<button type="button" class="pchip k-${t.kind}${t.past ? ' is-past' : ''}" data-keep="${esc(t.text)}" aria-label="${esc(t.label)}${t.past ? ', già passata' : ''}: tocca per lasciare «${esc(t.text)}» nel titolo">${esc(t.label)}${ic('close')}</button>`).join('');
  const pezziCapiti = (r) => chipCapiti(r) + `<p class="ptitle">Titolo: <b>${esc(r.title)}</b></p>`;
  // Il tipo scritto in testa («sveglia…», «evento…») vale solo per un task nuovo.
  const tipoScritto = () => (editing ? null : otherKind($('#fTitle').value));
  function opzioniTitolo() {
    const sub = !!editing && !!S.parent(editing), mano = (k) => byHand.has(k), conData = editing || base.due_time;
    return { singleReminder: !!tipoScritto(), projects: sub ? [] : S.projects(), ignore: keepText, newProjects: !sub, peopleForProject: people, me: S.me(), labels: allLabels(),
      sections: sub ? [] : S.allSections(), project_id: (mano('project') ? $('#fProject').value : base.project_id) || S.inbox()?.id, task: !!editing,
      due_date: mano('date') ? $('#fDate').value : conData ? base.due_date : null, due_time: mano('time') ? $('#fTime').value : base.due_time, repeat: mano('repeat') ? fRepeat.repeat : base.repeat,
      decided: { ...(mano('date') && { due_date: $('#fDate').value || null }), ...(mano('time') && { due_time: $('#fTime').value || null }) } };
  }
  // Il testo del titolo riparte da qui: i campi di adesso sono quelli a cui si torna
  // togliendo una parola, e quelle già nel titolo di un task che c'è non si rileggono.
  function testoDaCapo() {
    parsed = null; keepText = []; byHand = new Set();
    base = { title: $('#fTitle').value, due_date: $('#fDate').value, due_time: $('#fTime').value, deadline: $('#fDeadline').value, project_id: $('#fProject').value, ...fDuration, ...fRepeat, priority: fPriority, place: fPlace,
      labels: [...fLabels], assignees: editing ? [...fWho] : [] };
    $('#fParsed').hidden = true;
    $('#fParsed').innerHTML = '';
    paintSpecchio($('#fTitle'), $('#fSpecchio'), []);
  }
  // Nel titolo restano solo parole capite («venerdì alle 18»): non si salva.
  const soloParole = () => !!parsed && !parsed.title;
  function titoloDiPrima() {
    $('#fTitle').value = base.title;
    liveParse();
  }
  // Mentre si scrive il titolo: data, ora, #progetto, ripetizione e promemoria ne
  // escono e riempiono i campi (non quelli cambiati a mano). Su un task che c'è
  // già valgono le regole di M.applyText.
  function liveParse() {
    if (!P) return;
    const testo = $('#fTitle').value, r = editing ? P.parseEdit(testo, base.title, opzioniTitolo()) : P.parse(testo, opzioniTitolo());
    // Un progetto in sola lettura non può ricevere il task: il suo nome resta nel titolo.
    if (editing && r.project_id && r.project_id !== base.project_id && readOnly(r.project_id)) {
      keepText.push(r.tokens.find((t) => t.kind === 'project').text);
      return liveParse();
    }
    parsed = r.tokens.length ? r : null;
    const kind = tipoScritto();
    const box = $('#fParsed');
    box.hidden = !parsed && !kind;
    box.innerHTML = (kind ? `<span class="pchip k-kind">${ic(kind === 'alarm' ? 'alarm' : 'cal')}${kind === 'alarm' ? 'Nuova sveglia' : 'Nuovo evento'}</span>` : '') + (parsed ? (kind ? chipCapiti(r) : pezziCapiti(r)) : '')
      + (kind && otherTitle(testo) ? `<p class="ptitle">${kind === 'alarm' ? 'Nome' : 'Titolo'}: <b>${esc(otherTitle(testo))}</b></p>` : '');
    const v = editing ? M.applyText(base, r) : { due_date: r.due_date || base.due_date, due_time: r.due_time || base.due_time, deadline: r.deadline || base.deadline, project_id: r.project_id || base.project_id,
      ...M.settleDuration(r.duration ? r : base), ...M.settleRepeat(M.isRepeat(r.repeat) ? r : base), priority: r.tokens.some((t) => t.kind === 'priority') ? r.priority : base.priority, labels: M.uniqueLabels([...base.labels, ...r.labels]), assignees: r.assignees };
    const set = (k, el, x) => { if (!byHand.has(k)) el.value = x || ''; };
    set('date', $('#fDate'), v.due_date);
    set('deadline', $('#fDeadline'), v.deadline);
    if (!byHand.has('duration')) fDuration = M.settleDuration(v);
    set('time', $('#fTime'), v.due_time);
    set('project', $('#fProject'), v.project_id);
    if (!byHand.has('who')) fWho = new Set(v.assignees);
    paintWho();
    if (!byHand.has('labels')) { fLabels = [...v.labels]; paintLabels(); }
    if (!byHand.has('repeat')) fRepeat = M.settleRepeat(v);
    if (!byHand.has('priority')) { fPriority = v.priority; setSeg($('#fPriority'), String(fPriority)); }
    if (!byHand.has('place')) { fPlace = r.place || base.place; if (r.place) sheet.classList.add('show-place'); paintPlace(); }
    if (!byHand.has('remind')) {
      fRem = new Map();
      const agenda = { ...remAgenda(), repeat: fRepeat.repeat };
      const serie = editing ? M.titleReminders(agenda, r, S.reminders(editing.id), S.me(), Date.now(), regolaAvviso()) : M.newReminders(agenda, S.me(), [], Date.now(), regolaAvviso());
      remBozza(serie.map((w) => ({ ...w, diSerie: true })));
    }
    remTesto(r.tokens);
    paintRemind();
    saveLabel();
    paintSpecchio($('#fTitle'), $('#fSpecchio'), r.tokens);
    if (fg.on) fgDisegna();
  }
  const sezioneAvviso = () => S.section(parsed?.section_id || newSection || (editing && $('#fProject').value === base.project_id && editing.section_id));
  const regolaAvviso = () => M.sectionReminder(sezioneAvviso(), []) || undefined;
  const avvisoDiSerie = () => M.newRemind({ ...remAgenda(), repeat: fRepeat.repeat }, sezioneAvviso());
  const avvisoScelto = () => byHand.has('remind');
  $('#fTitle').addEventListener('input', liveParse);
  // Nel Foglio le parole capite sono colorate nel titolo: si toccano lì.
  $('#fTitle').addEventListener('click', (e) => {
    const parola = fg.on && parolaToccata(e, $('#fSpecchio'));
    if (parola) { keepText.push(parola); liveParse(); }
  });
  for (const ev of ['scroll', 'keyup', 'blur']) $('#fTitle').addEventListener(ev, () => { $('#fSpecchio').scrollLeft = $('#fTitle').scrollLeft; });
  // Incollare più righe nel titolo di un task nuovo: si apre Scrivi in blocco.
  $('#fTitle').addEventListener('paste', (e) => {
    if (editing) return;
    const text = e.clipboardData?.getData('text') || '';
    if (text.split(/\r?\n/).filter((l) => l.trim()).length < 2) return;
    e.preventDefault();
    const before = $('#fTitle').value.trim();
    sheet.close();
    openBulk({ text: (before ? before + '\n' : '') + text });
  });
  // Il pulsante dice dove finisce il task: «Aggiungi a domani».
  function saveLabel() {
    paintTaskDate();
    const b = $('#fSave');
    b.disabled = soloParole();
    if (editing) { b.textContent = 'Salva'; b.classList.remove('primary'); return; }
    b.classList.add('primary');
    const kind = otherKind($('#fTitle').value);
    if (kind) { b.disabled = false; b.textContent = kind === 'alarm' ? 'Crea la sveglia' : "Crea l'evento"; return; }
    const d = $('#fDate').value;
    b.textContent = !d ? (remVuoleData() ? 'Aggiungi a oggi' : 'Aggiungi senza data') : 'Aggiungi a ' + relDate(d).toLowerCase();
  }
  $('#fQuick').addEventListener('click', (e) => {
    const b = e.target.closest('[data-more]');
    if (!b) return;
    if (b.dataset.more === 'when') {
      sheet.classList.add('show-when');
      return fgData('data');
    }
    const on = b.getAttribute('aria-expanded') !== 'true';
    b.setAttribute('aria-expanded', String(on));
    sheet.classList.toggle('show-' + b.dataset.more, on);
  });
  // Rimanda: un tocco e il task si sposta.
  function nextMonday() { const d = new Date(); d.setDate(d.getDate() + ((8 - d.getDay()) % 7 || 7)); return M.ymd(d); }
  function snoozeOptions(t) {
    const d = new Date(Date.now() + 3600000);
    const opts = [{ label: '+1 ora', due_date: M.ymd(d), due_time: pad(d.getHours()) + ':' + pad(d.getMinutes()) }];
    // L'ora della sera è quella del parser.
    const [sh, sm] = RaptorParse.PARTE_ORA.sera;
    if (new Date().getHours() < sh - 1) opts.push({ label: 'Sera', due_date: M.today(), due_time: pad(sh) + ':' + pad(sm) });
    opts.push({ label: 'Domani', due_date: M.addDays(M.today(), 1), due_time: t.due_time });
    opts.push({ label: 'Lunedì', due_date: nextMonday(), due_time: t.due_time });
    return opts;
  }
  $('#fSnooze').addEventListener('click', (e) => {
    const b = e.target.closest('[data-snooze]');
    if (!b || !editing) return;
    if (intoccabile(S.task(editing.id))) return sheet.close();
    const o = snoozeOptions(editing)[Number(b.dataset.snooze)];
    const prev = { id: editing.id, due_date: editing.due_date, due_time: editing.due_time };
    S.saveTask({ id: editing.id, due_date: o.due_date, due_time: o.due_time || null });
    sheet.close();
    toast(`Rimandato a ${relDate(o.due_date).toLowerCase()}${o.due_time ? ' ' + o.due_time : ''}`, 'Annulla', () => S.saveTask(prev));
  });
  $('#fDone').addEventListener('click', () => {
    if (!editing) return;
    const id = editing.id;
    if (intoccabile(S.task(id))) return sheet.close();
    sheet.close();
    toggle(id);
  });
  $('#fParsed').addEventListener('click', (e) => {
    const b = e.target.closest('[data-keep]');
    if (!b) return;
    keepText.push(b.dataset.keep);
    liveParse();
    $('#fTitle').focus();
  });
  for (const [id, k] of [['#fDate', 'date'], ['#fTime', 'time'], ['#fDeadline', 'deadline'], ['#fProject', 'project']]) $(id).addEventListener('change', () => byHand.add(k));

  $('#fPriority').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { byHand.add('priority'); fPriority = Number(b.dataset.v); setSeg($('#fPriority'), b.dataset.v); } });
  $('#fStatus').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { fStatus = b.dataset.v; setSeg($('#fStatus'), fStatus); } });
  $('#fRemAdd').addEventListener('click', () => remEdit());
  $('#fRems').addEventListener('click', (e) => {
    const b = e.target.closest('[data-rem], [data-rem-del]');
    if (!b) return;
    if (b.dataset.rem) return remEdit(remRows().find((r) => r.id === b.dataset.rem));
    const id = b.dataset.remDel, x = fRem.get(id);
    if (x?.nuovo) {
      for (const [key, r] of fRem) if (r.scritto && remUguali(r, x)) fRem.set(key, { ...r, deleted: 1 });
      if (!x.scritto) fRem.delete(id);
    } else fRem.set(id, { ...x, deleted: 1 });
    remCambiati();
  });
  const rifaiAvviso = () => {
    if ($('#fTitle').value.includes('!')) liveParse(); // «!30m» si conta dalla data definitiva
    else if (!editing && !avvisoScelto()) remAuto(avvisoDiSerie());
  };
  $('#fDate').addEventListener('change', () => { rifaiAvviso(); paintRemind(); saveLabel(); });
  $('#fTime').addEventListener('change', () => { rifaiAvviso(); paintRemind(); paintTaskDate(); });
  $('#fDatePick').addEventListener('click', () => fgData('data'));
  for (const b of $$('[data-close]', sheet)) b.addEventListener('click', () => sheet.close());
  sheet.addEventListener('click', (e) => { if (e.target === sheet) sheet.close(); });
  function deleteWithUndo(id) {
    const kids = S.descendants(id).map((k) => k.id);
    // Un server che non conosce la durata rimanda la riga senza: «Annulla» la rimette.
    const length = new Map([id, ...kids].map((x) => { const { duration, duration_unit } = S.task(x) || {}; return [x, { duration, duration_unit }]; }));
    S.deleteTask(id);
    toast(kids.length ? `Task eliminato con ${kids.length} sottotask` : 'Task eliminato', 'Annulla', () => {
      for (const x of [id, ...kids]) { const t = S.task(x); if (t) S.saveTask({ ...t, ...length.get(x), deleted: 0 }); }
    });
  }
  $('#fDelete').addEventListener('click', () => {
    if (!editing) return;
    const t = editing;
    if (intoccabile(S.task(t.id))) return sheet.close();
    // Task ricorrente: prima si chiede se saltare solo questa volta o togliere tutta la serie.
    if (M.isRepeat(t.repeat) && t.due_date && t.status !== 'done') {
      $('#fDelOne').textContent = `Solo ${relDate(t.due_date).toLowerCase()}`;
      $('#fDelAsk').hidden = false;
      $('#fDelAsk').scrollIntoView({ block: 'nearest' });
      return;
    }
    sheet.close();
    deleteWithUndo(t.id);
  });
  $('#fDelAsk').addEventListener('click', (e) => {
    const k = e.target.closest('[data-del]')?.dataset.del;
    if (!k || !editing) return;
    if (k === 'no') { $('#fDelAsk').hidden = true; return; }
    if (intoccabile(S.task(editing.id))) return sheet.close();
    // Com'è adesso, non com'era all'apertura: intanto può essere cambiato altrove.
    const t = S.task(editing.id) || editing;
    sheet.close();
    if (k === 'all') return deleteWithUndo(t.id);
    // Solo questa volta: passa alla prossima data, senza contarla come fatta.
    const { status, completed_at, last_done_at, ...next } = M.nextAfterDone(t);
    // Era l'ultima volta della serie: non ne resta nessuna.
    if (status === 'done') return deleteWithUndo(t.id);
    const old = { due_date: t.due_date, repeat: t.repeat, repeat_text: t.repeat_text, remind_at: t.remind_at, reminded_at: t.reminded_at };
    S.saveTask({ id: t.id, ...next });
    toast(`Saltato ${relDate(old.due_date).toLowerCase()}: ora ${relDate(next.due_date).toLowerCase()}`, 'Annulla', () => { if (S.task(t.id)) S.saveTask({ id: t.id, ...old }); });
  });
  // «#spesa» senza un progetto con quel nome: lo crea.
  // Un task eliminato o in sola lettura non si salva: niente progetto per lui.
  const bloccato = () => { const t = editing && S.task(editing.id); return !!editing && (!t || !!t.deleted || readOnly(t.project_id)); };
  const nuovoProgetto = () => (!parsed || bloccato() || parsed.project_id || !parsed.project_name || byHand.has('project') ? '' : cap(parsed.project_name));
  const newProjectFromText = () => (nuovoProgetto() ? createProjectFromText(parsed) : null);
  // Assegnato a: le persone del progetto scelto (solo se condiviso).
  let fWho = new Set();
  function paintWho() {
    const ps = people($('#fProject').value);
    $('#fWhoBox').hidden = ps.length < 2;
    const me = S.me();
    $('#fWho').innerHTML = ps.map((x) => `<button type="button" class="chip" data-who="${x.id}" aria-pressed="${fWho.has(x.id)}"><i class="av">${esc(initials(x.name))}</i>${esc(x.id === me ? 'Io' : x.name)}</button>`).join('');
  }
  $('#fWho').addEventListener('click', (e) => {
    const b = e.target.closest('[data-who]');
    if (!b) return;
    const id = Number(b.dataset.who);
    if (fWho.has(id)) fWho.delete(id); else fWho.add(id);
    byHand.add('who');
    paintWho();
  });
  // «/sezione» vale nel progetto scelto adesso: se lì non c'è, torna testo.
  $('#fProject').addEventListener('change', () => { if ($('#fTitle').value.includes('/')) liveParse(); paintWho(); paintRemind(); });
  // Etichette: chip da togliere, un campo per aggiungerne (con quelle già usate).
  let fLabels = [];
  function paintLabels() {
    sheet.classList.toggle('has-labels', fLabels.length > 0);
    $('#fLabels').innerHTML = fLabels.map((l) => `<button type="button" class="chip lblChip" data-ldrop="${esc(l)}" style="--lc:${esc(labelColor(l))}" aria-label="Togli l'etichetta ${esc(l)}"><i class="lc"></i>${esc(l)}${ic('close')}</button>`).join('');
    $('#labelList').innerHTML = allLabels().filter((l) => !fLabels.some((x) => x.toLowerCase() === l.toLowerCase())).slice(0, 50).map((l) => `<option value="${esc(l)}">`).join('');
  }
  function addLabel(v) {
    const l = String(v || '').replace(/^\*+/, '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
    if (!l || fLabels.length >= 20) return;
    const known = allLabels().find((x) => x.toLowerCase() === l.toLowerCase());
    if (!fLabels.some((x) => x.toLowerCase() === l.toLowerCase())) fLabels.push(known || l);
    byHand.add('labels');
    paintLabels();
  }
  $('#fLabels').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ldrop]');
    if (!b) return;
    fLabels = fLabels.filter((x) => x !== b.dataset.ldrop);
    byHand.add('labels');
    paintLabels();
  });
  $('#fLabelIn').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ',') return;
    e.preventDefault();
    addLabel(e.target.value); e.target.value = '';
  });
  $('#fLabelIn').addEventListener('change', (e) => { if (allLabels().includes(e.target.value)) { addLabel(e.target.value); e.target.value = ''; } });
  // Quello che c'è scritto nei campi, così com'è (vedi cambiati), e corretto (formFields).
  function readForm() {
    const typed = $('#fTitle').value.trim();
    if (!typed) return null;
    const title = parsed ? parsed.title : typed;
    if (!title) return null;
    const fields = {
      title, notes: $('#fNotes').value, due_date: $('#fDate').value || null, due_time: $('#fTime').value || null, start_date: $('#fStart').value || null, deadline: $('#fDeadline').value || null, ...fDuration,
      project_id: (editing || !$('#fProject').value || $('#fProject').value === S.inbox()?.id ? newProjectFromText() : null) || $('#fProject').value, ...fRepeat, status: fStatus, priority: fPriority,
      place: fPlace && Number.isFinite(fPlace.lat) ? fPlace : null,
    };
    const ps = people(fields.project_id).map((x) => x.id);
    fields.assignees = [...fWho].filter((id) => ps.includes(id));
    if ($('#fLabelIn').value.trim()) { addLabel($('#fLabelIn').value); $('#fLabelIn').value = ''; }
    fields.labels = [...fLabels];
    if (editing) fields.id = editing.id;
    const section = parsed?.section_id || newSection;
    if (section && S.section(section)?.project_id === fields.project_id) fields.section_id = section;
    return fields;
  }
  function formFields() { const f = readForm(); return f && M.settleWhen(f, remVuoleData()); }
  // Di un task che c'è già si salva solo quello che è cambiato nel modulo da
  // quando si è aperto (fg.ist): il resto può essere arrivato intanto da un altro
  // dispositivo, e rimandarlo com'era lo cancellerebbe senza dirlo. Si confrontano
  // i campi come sono scritti: quelli corretti il task poteva non averli.
  function cambiati() {
    const oggi = remVuoleData(), avviso = oggi && [...fRem.values()].some((r) => !r.deleted);
    if (!fg.ist) return formFields();
    const m = RF.daSalvare(fg.ist, readForm(), (f) => M.settleWhen(f, oggi), avviso);
    // Etichette e persone scritte nel titolo si aggiungono a quelle che il task ha adesso.
    const ora = m && parsed && S.task(editing.id);
    if (ora) {
      const v = M.applyText(ora, parsed);
      if (m.labels && !byHand.has('labels')) m.labels = v.labels;
      if (m.assignees && !byHand.has('who')) { const ps = people(m.project_id || ora.project_id).map((x) => x.id); m.assignees = v.assignees.filter((id) => ps.includes(id)); }
    }
    return m;
  }
  // Entrando nella sezione scritta con «/», ciò che si è cambiato prevale sulle sue regole.
  const scrittiIn = (m) => ('section_id' in m ? { explicit: M.changedFields(m, [
    ...(byHand.has('priority') || parsed?.tokens.some((t) => t.kind === 'priority') ? ['priority'] : []),
    ...(byHand.has('remind') || parsed?.reminders.some((w) => w.offset_min === 0) ? ['remind', 'remind_offset'] : [])]) } : undefined);
  // Salvato a pannello aperto: data e avviso tornano nei campi come sono nel task (un
  // avviso senza giorno prende oggi), e il confronto riparte da qui.
  function ripartiDaQui() {
    const t = S.task(editing.id);
    if (parsed) $('#fTitle').value = parsed.title;
    // Il progetto creato da «#nome» non era fra quelli da scegliere.
    if (nuovoProgetto()) { $('#fProject').add(new Option(S.project(t.project_id).name, t.project_id)); $('#fProject').value = t.project_id; paintWho(); }
    $('#fDate').value = t.due_date || '';
    $('#fTime').value = t.due_time || '';
    $('#fStart').value = t.start_date || '';
    testoDaCapo();
    paintRemind();
    saveLabel();
    if (fg.on && sheet.open) { fgDisegna(); fgValori(); }
    fg.ist = readForm();
  }
  // ── Foglio del task (app sotto i 1280px, #97, T9 #47) ────────
  // Il pannello di un task esistente diventa il Foglio: maniglia, percorso del
  // progetto e ☰ in alto, spunta e titolo, una riga per ogni attributo
  // impostato e chip per quelli vuoti, poi sottotask e commenti con la barra
  // fissa in basso. I campi restano quelli del pannello: un tocco su una riga
  // li sposta sotto di lei (senza fuoco, il nome lo dice già la riga) e
  // tornano al loro posto chiudendo. Data e Scadenza si scelgono in un foglio.
  // Niente Salva: chiudere in qualsiasi modo, o passare a un altro task, salva
  // se qualcosa è cambiato (RaptorFoglio) e lo snackbar ha Annulla.
  // Fuori dall'app resta il pannello con Salva.
  const RF = window.RaptorFoglio;
  // chiave, nome, icona, campo del pannello che si apre sotto la riga
  const FG = [
    ['data', 'Data', 'cal'], ['scadenza', 'Scadenza', 'clock'],
    ['promemoria', 'Promemoria', 'bell', '.field.more-remind'], ['luogo', 'Luogo', 'pin', '.field.more-place'],
    ['priorita', 'Priorità', 'flag', '.field.more-priority'], ['etichette', 'Etichette', 'tag', '#fLabelBox'],
    ['assegnato', 'Assegnato a', 'people', '#fWhoBox'], ['stato', 'Stato', 'check', '.field.more-status'],
    ['dipende', 'Dipende da', 'lock', '#fDepsBox'], ['descrizione', 'Descrizione', 'notes', 'label.more-notes'],
    ['allegati', 'Allegati', 'copy', '#fFilesBox'], ['pomodoro', 'Pomodoro', 'timer', '#fPomoBox'],
  ];
  $('#fgMenu').innerHTML = ic('menu');
  $('#fgCheck').innerHTML = checkSvg;
  // Una riga c'è solo se il suo campo c'è per questo task (persone, server, task aperto).
  const FG_SE = { assegnato: '#fWhoBox', allegati: '#fFilesBox', pomodoro: '#fPomoBox' };
  const fgC = (k) => !FG_SE[k] || !$(FG_SE[k]).hidden;
  function fgValore(k) {
    const t = S.task(editing.id) || editing;
    switch (k) {
      case 'data': { const r = M.dataRiga({ status: fStatus, due_date: $('#fDate').value || null, due_time: $('#fTime').value || null, ...fDuration }); return { testo: r ? cap(r.testo) : taskRepeatText() ? 'Senza data' : '', tono: r?.tono, frase: taskRepeatText() }; }
      case 'scadenza': return { testo: $('#fDeadline').value ? cap(relDate($('#fDeadline').value)) : '' };
      case 'promemoria': { const l = remRows(), [r] = l; return { testo: l.length > 1 ? `${l.length} promemoria` : r ? [remTipo(r), remQuando(r).toLowerCase(), remMio(r) ? '' : remChi(r)].filter(Boolean).join(' · ') : '' }; }
      case 'luogo': return { testo: fPlace?.name || '' };
      case 'priorita': return { testo: fPriority ? M.PRIORITY_LABEL[fPriority] : '', tono: fPriority ? 'pr' + fPriority : '' };
      case 'etichette': return { testo: fLabels.join(', ') };
      case 'assegnato': return { testo: people($('#fProject').value).filter((x) => fWho.has(x.id)).map((x) => (x.id === S.me() ? 'Io' : x.name)).join(', ') };
      case 'stato': return { testo: fStatus === 'doing' ? 'In corso' : fStatus === 'done' ? 'Fatto' : '' };
      case 'dipende': { const l = PL.deps(t).map(S.task).filter(Boolean); const n = l.filter((d) => d.status !== 'done').length; return { testo: l.length ? (n ? `${n} da fare` : 'tutti fatti') : '' }; }
      case 'descrizione': return { testo: $('#fNotes').value.trim().split('\n')[0] };
      case 'allegati': { const n = $$('#fFiles .file').length; return { testo: n ? `${n} file` : '' }; }
      case 'pomodoro': return { testo: t.time_spent >= 60 ? spent(t.time_spent) : '' };
    }
    return { testo: '' };
  }
  // Rimette al loro posto i campi spostati sotto le righe.
  function fgRimetti() {
    for (const [el, segno] of fg.park) segno.replaceWith(el);
    fg.park.clear();
  }
  function fgSposta(el, dove) {
    const segno = document.createComment('foglio');
    el.before(segno);
    fg.park.set(el, segno);
    dove.append(el);
  }
  function fgDisegna() {
    // Il campo col fuoco, spostato, lo perderebbe: lo si riprende dopo.
    const fuoco = document.activeElement;
    fgRimetti();
    const t = editing, par = S.parent(t), p = S.project($('#fProject').value), ro = readOnly(t.project_id);
    const sez = parsed?.section_id && S.section(parsed.section_id);
    const nome = nuovoProgetto() || (p ? p.name : 'In arrivo') + (sez && sez.project_id === p?.id ? ' › ' + sez.name : '');
    const crumb = $('#fgCrumb');
    crumb.innerHTML = `<i class="pdot" style="background:${esc(p ? p.color : NO_PROJECT)}"></i><span>${esc(par ? `${nome} › ${par.title || 'Senza titolo'}` : nome)}</span>`;
    crumb.setAttribute('aria-label', par ? (S.ancestors(t.id).length > 1 ? 'Vai a un antenato' : `Apri ${par.title || 'Senza titolo'}`) : `Progetto: ${nome}`);
    crumb.disabled = !par && ro;
    // In sola lettura il ☰ non avrebbe voci.
    $('#fgMenu').hidden = ro;
    const ci = FG.filter(([k]) => fgC(k));
    const righe = ci.filter(([k]) => fg.aperti.has(k) || fgValore(k).testo);
    const chip = ci.filter((x) => !righe.includes(x) && (ro ? x[0] === 'promemoria' : x[0] !== 'pomodoro'));
    $('#fgAttr').innerHTML = righe.map(([k, nomeK, icona, campo]) => {
      const v = fgValore(k), aperta = fg.aperti.has(k);
      return `<div class="fgRiga${aperta ? ' aperta' : ''}"><button type="button" class="fgTesta" data-fg="${k}" ${campo ? `aria-expanded="${aperta}"` : 'aria-haspopup="dialog"'}>${ic(icona)}<span class="fgLab">${nomeK}</span><span class="fgVal ${v.tono || ''}" data-fgv="${k}">${fgTesto(v)}</span></button>${aperta ? `<div class="fgSlot" data-fgslot="${k}"></div>` : ''}</div>`;
    }).join('') + (chip.length ? `<div class="fgChips">${chip.map(([k, nomeK, icona]) => `<button type="button" class="fgChip" data-fg="${k}">${ic(icona)}${nomeK}</button>`).join('')}</div>` : '');
    for (const k of fg.aperti) {
      const campo = FG.find((x) => x[0] === k)[3], slot = $(`[data-fgslot="${k}"]`, form);
      if (campo && slot) fgSposta($(campo, form), slot);
    }
    if (fuoco && fuoco !== document.activeElement && form.contains(fuoco)) fuoco.focus({ preventScroll: true });
    fgSpunta();
  }
  const fgTesto = (v) => esc(v.testo) + (v.frase ? '<small class="datePhrase">↻ ' + esc(v.frase) + '</small>' : '');
  // Solo i valori, a ogni modifica: le righe e i campi restano dove sono.
  function fgValori() {
    if (!fg.on) return;
    for (const el of $$('[data-fgv]', sheet)) { const v = fgValore(el.dataset.fgv); el.innerHTML = fgTesto(v); el.className = 'fgVal ' + (v.tono || ''); }
    fgSpunta();
  }
  function fgSpunta() {
    const b = $('#fgCheck'), done = fStatus === 'done';
    b.className = 'check sq' + (fPriority ? ' pr' + fPriority : '');
    b.setAttribute('aria-pressed', String(done));
    b.setAttribute('aria-label', (done ? 'Segna da fare' : 'Segna come fatto') + (fPriority ? `, priorità ${M.PRIORITY_LABEL[fPriority].toLowerCase()}` : ''));
    b.disabled = readOnly(editing.project_id);
  }
  function fgStato(s) {
    fg.stato = s;
    sheet.classList.toggle('fgTutto', s === 'tutto');
  }
  function fgEntra() {
    fg.on = true;
    fg.salta = false;
    fg.aperti.clear();
    sheet.classList.add('fg');
    // Su uno schermo largo (tablet) il foglio è una finestra centrata: niente metà.
    fgStato(foglioBasso.matches ? 'meta' : 'tutto');
    for (const id of ['#fgTop', '#fgCheck', '#fgAttr']) $(id).hidden = false;
    // La barra dei commenti esce dalla sua sezione per restare in fondo al foglio.
    if (!$('#fTalkBox').hidden) { fg.barra = document.createComment('commenti'); $('#fCommentAdd').before(fg.barra); form.append($('#fCommentAdd')); }
    // Un task senza titolo: il titolo vuoto non si salva, quindi lo si scrive.
    if (!$('#fTitle').value.trim()) {
      $('#fTitle').value = base.title = 'Senza titolo';
      paintSpecchio($('#fTitle'), $('#fSpecchio'), []);
    }
    fgDisegna();
    fg.ist = readForm();
  }
  function fgEsci() {
    if (!fg.on) return;
    fg.on = false;
    fgRimetti();
    if (fg.barra) { fg.barra.replaceWith($('#fCommentAdd')); fg.barra = null; }
    fg.aperti.clear();
    sheet.classList.remove('fg', 'fgTutto');
    for (const id of ['#fgTop', '#fgCheck', '#fgAttr']) $(id).hidden = true;
    // Lo snackbar ancora acceso esce dal foglio chiuso, che non si vede più.
    const t = !sheet.open && $('.toast', sheet);
    if (t) document.body.append(t);
  }
  // Salva se qualcosa è cambiato; Annulla rimette il task com'era prima di
  // questo salvataggio, nei soli campi scritti. Un titolo svuotato, o con solo una data, torna quello di prima. Se il foglio
  // resta aperto (allegato caricato) l'istantanea riparte da qui, così la
  // chiusura salva solo quello che cambia dopo. muto: senza snackbar.
  function fgSalva(muto) {
    if (!fg.on || fg.salta) return;
    if (!editing) return;
    if (!$('#fTitle').value.trim() || soloParole()) titoloDiPrima();
    const m = cambiati();
    const row = S.task(editing.id);
    // Con la sola lettura si salvano i propri promemoria, se il task c'è ancora.
    if (!m && !fRem.size || (m || !row || row.deleted) && intoccabile(row)) return;
    const promemoria = remDaSalvare(), avviso = avvisoScritto(), figli = S.descendants(row.id).map((k) => ({ id: k.id, status: k.status }));
    const { task: scritto, entry } = m ? S.enterTask(m, scrittiIn(m)) : {};
    const annulla = promemoria(row.id);
    ripartiDaQui();
    if (!muto) toast('Modifiche salvate', 'Annulla', () => {
      // Prima i promemoria: uno nato con l'ora, tolto dopo di lei, tornerebbe con remAnnulla.
      annulla();
      if (entry) annullaPromemoria(entry.remindersAdded, entry.remindersRemoved);
      const attuale = S.task(row.id);
      if (scritto && attuale && !attuale.deleted) {
        // Con il progetto torna la sezione; se si è entrati in una sezione, anche ciò che hanno cambiato le sue regole.
        const campi = { ...m, ...('project_id' in m && { section_id: null }), ...(entry && Object.fromEntries(SNAP.map((k) => [k, null]))) };
        const ripristino = RF.ripristino(row, campi);
        for (const k of Object.keys(campi)) {
          if (k !== 'id' && RF.modifiche({ [k]: scritto[k] }, { [k]: attuale[k] })) delete ripristino[k];
        }
        if (Object.keys(ripristino).length > 1) S.saveTask(ripristino, { sameSection: true });
      }
      if (!entry) return;
      for (const k of figli) if (S.task(k.id) && S.task(k.id).status !== k.status) S.saveTask(k);
      for (const k of entry.added) S.deleteTask(k);
    });
    permessiAvviso(avviso.tipo, avviso.diSerie);
  }
  // L'avviso nato da ciò che si è scritto nel titolo, per chiederne il permesso.
  function avvisoScritto() {
    const righe = editing ? remRows().filter((r) => r.scritto || r.diSerie) : [];
    return { tipo: tipoAvviso(righe), diSerie: !righe.some((r) => r.scritto) };
  }
  sheet.addEventListener('close', () => { if (sheet.open) return; fgSalva(); fgEsci(); });
  deskMq.addEventListener('change', () => { if (fg.on && !appNav()) sheet.close(); });
  for (const ev of ['input', 'change', 'click']) form.addEventListener(ev, () => { if (fg.on) setTimeout(fgValori); });
  // Il pannello e il Foglio del task usano lo stesso selettore.
  function fgData(k) {
    if (editing && readOnly(editing.project_id)) return;
    const scad = k === 'scadenza', inp = $(scad ? '#fDeadline' : '#fDate');
    const time = $('#fTime');
    const avvisa = (el) => el.dispatchEvent(new Event('change', { bubbles: true }));
    const setTime = (value) => { time.value = value || ''; avvisa(time); };
    const setDate = (date) => {
      inp.value = date || '';
      avvisa(inp);
      if (!scad && !date) setTime('');
      if (fg.on) { fgDisegna(); fgValori(); }
    };
    const body = $('#sideBody');
    body.oninput = body.onchange = body.onclick = null;
    body.innerHTML = head(scad ? 'Scadenza' : 'Data') + '<div class="datePicker" data-date-picker></div>';
    SD.mountDate($('[data-date-picker]', body), {
      getDate: () => inp.value, setDate, getTime: () => time.value, setTime: scad ? null : setTime,
      getDuration: scad ? null : () => fDuration,
      setDuration: scad ? null : (fields) => {
        fDuration = fields;
        byHand.add('duration');
        paintTaskDate();
        fgValori();
      },
      getRepeat: scad ? null : () => fRepeat,
      onRepeat: (next) => {
        fRepeat = M.settleRepeat(next);
        byHand.add('repeat');
        if (next.date) setDate(next.date);
        rifaiAvviso();
        paintTaskDate();
        fgValori();
      },
      close: () => side.close(), quickDates: dateOpts(setDate), dateLabel: (date) => cap(longDate(date)),
      pickTime,
    });
    if (!side.open) side.showModal();
  }
  // Duplica: una copia del task (con tutti i suoi sottotask) subito dopo, senza
  // allegati, commenti, dipendenze e tempo lavorato. Annulla la toglie.
  // Le modifiche si salvano senza snackbar: la copia parte da loro, e uno
  // snackbar proprio sparirebbe subito sotto «Task duplicato».
  function fgDuplica() {
    const t0 = S.task(editing.id);
    if (intoccabile(t0)) { fg.salta = true; return sheet.close(); }
    fgSalva(true);
    const t = S.task(editing.id);
    if (!t) return;
    const { copia, ids } = S.duplicateTask(t.id);
    if (!copia) return;
    fg.salta = true;
    sheet.close();
    toast('Task duplicato', 'Annulla', () => { for (const id of ids) S.deleteTask(id); });
  }
  function fgMenu() {
    const t = S.task(editing.id) || editing, ro = readOnly(t.project_id);
    const voci = [];
    if (!ro && t.status !== 'done') voci.push(...snoozeOptions(t).map((o, i) => ({ label: 'Rimanda: ' + o.label, sub: cap(relDate(o.due_date)) + (o.due_time ? ' ' + o.due_time : ''), run: () => { fg.salta = true; $(`#fSnooze [data-snooze="${i}"]`)?.click(); } })));
    if (!ro && !$('#fPomoBox').hidden) voci.push({ label: $('#fPomo').textContent === 'Ferma' ? 'Ferma il pomodoro' : 'Avvia un pomodoro', run: () => $('#fPomo').click() });
    // Ordinamento dei sottotask (F1): personale, anche in sola lettura.
    const sk = 'task:' + t.id;
    if (S.manualSupported() && M.isViewKey(sk) && S.children(t.id).some((k) => k.status !== 'done')) voci.push({ label: 'Ordinamento dei sottotask', sub: SORT_LABEL[S.sortMode(sk)], run: () => sortSheet(sk) });
    if (!$('#fExplode').hidden) voci.push({ label: 'Rendi i sottotask task singoli', run: () => { $('#fExplode').click(); fgStato('tutto'); $('#fExplodeAsk').scrollIntoView({ block: 'nearest' }); } });
    if (!ro) {
      // Prima del cambio di livello il Foglio salva e si chiude, come Duplica.
      voci.push(...levelMenuItems(t, () => { fgSalva(true); fg.salta = true; sheet.close(); }));
      voci.push({ label: 'Duplica', run: fgDuplica });
      voci.push({ label: 'Elimina', sub: 'Si può annullare', run: () => {
        // Ricorrente: solo questa volta o tutta la serie, come nel pannello.
        if (M.isRepeat(t.repeat) && t.due_date && t.status !== 'done') {
          return pickSheet('Elimina', [
            { label: `Solo ${relDate(t.due_date).toLowerCase()}`, sub: 'Passa alla prossima data', run: () => { fg.salta = true; $('#fDelAsk [data-del="one"]').click(); } },
            { label: 'Tutta la serie', run: () => { fg.salta = true; $('#fDelAsk [data-del="all"]').click(); } },
          ]);
        }
        fg.salta = true;
        $('#fDelete').click();
      } });
    }
    pickSheet('Menu', voci);
  }
  form.addEventListener('click', (e) => {
    if (!fg.on) return;
    if (e.target.closest('#fgCheck')) { fg.salta = true; return $('#fDone').click(); }
    if (e.target.closest('#fgMenu')) return fgMenu();
    if (e.target.closest('#fgCrumb')) {
      if (S.parent(editing)) return vaiA(editing);
      return pickSheet('Progetto', [...$('#fProject').options].map((o) => ({ label: o.textContent, dot: o.value ? S.project(o.value)?.color : NO_PROJECT,
        run: () => { $('#fProject').value = o.value; $('#fProject').dispatchEvent(new Event('change', { bubbles: true })); fgDisegna(); } })));
    }
    const r = e.target.closest('[data-fg]');
    if (!r) return;
    const k = r.dataset.fg;
    if (k === 'data' || k === 'scadenza') return fgData(k);
    if (k === 'promemoria' && !remRows().length) return remEdit();
    if (fg.aperti.has(k)) fg.aperti.delete(k); else fg.aperti.add(k);
    fgDisegna();
    // Un campo aperto si vede intero: il foglio va a tutto schermo.
    if (fg.aperti.has(k)) { fgStato('tutto'); $(`[data-fgslot="${k}"]`, form).scrollIntoView({ block: 'nearest' }); }
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    // Nel Foglio Invio nel titolo finisce la modifica: si salva chiudendo.
    if (fg.on) { document.activeElement?.blur(); return; }
    // «sveglia alle 7 giorni feriali», «evento venerdì dalle 10 alle 12 audit»:
    // dal pannello del nuovo task come dalla vecchia barra veloce.
    if (!editing && otherKind($('#fTitle').value)) {
      const text = $('#fTitle').value.trim();
      if (/^\s*sveglia\b/i.test(text) && !P.parse(text.replace(/^\s*sveglia\b[\s:,-]*/i, ''), { projects: [], ignore: [] }).due_time) { toast('Scrivi anche l\'ora: «sveglia alle 7»'); return $('#fTitle').focus(); }
      sheet.close();
      quickOther(text);
      return;
    }
    // Leggere i campi crea il progetto scritto con «#»: una volta sola.
    const nuovo = !editing, fields = nuovo && formFields();
    if (nuovo ? !fields : !$('#fTitle').value.trim() || soloParole()) return $('#fTitle').focus();
    // Con la sola lettura si salvano solo i propri promemoria.
    const row = editing && S.task(editing.id), ro = !!row && !row.deleted && readOnly(row.project_id);
    if (editing && !ro && intoccabile(row)) return sheet.close();
    const explicitPriority = parsed?.tokens.some((t) => t.kind === 'priority') || byHand.has('priority');
    const scelto = avvisoScelto(), scritto = !!parsed?.reminders.length, avviso = avvisoScritto();
    const promemoria = remDaSalvare();
    const patch = nuovo ? fields : cambiati();
    const options = nuovo ? { ...scelti(fields, explicitPriority, scelto), ...(!scelto && { written: parsed?.reminders || [] }) } : patch && scrittiIn(patch);
    const saved = ro || !patch ? row : S.saveTask(patch, options);
    if (!nuovo || scelto) promemoria(saved.id);
    sheet.close();
    if (fPlace && !Number.isFinite(fPlace.lat)) toast(`Luogo «${fPlace.name}» non impostato: apri il task e tocca Qui`);
    else if (saved.place && S.isApp) { const st = nativeStatus(); if (st && !st.backgroundLocation) toast('Per gli avvisi ad app chiusa consenti la posizione «sempre»', 'Consenti', () => S.native.requestLocation()); }
    const mine = S.myReminders(saved.id);
    if (nuovo && mine.length) permessiAvviso(mine.some((r) => r.type === 'alarm') ? 'alarm' : 'notify', !scritto);
    if (!nuovo) permessiAvviso(avviso.tipo, avviso.diSerie);
    if (M.reminderAlerts(saved, mine, Date.now()).length) toast("L'orario del promemoria è già passato");
  });

  // ── Pannello laterale (impostazioni, progetti) ──────────────
  const side = $('#sideSheet');
  side.addEventListener('click', (e) => {
    if (e.target.closest('[data-side-back]')) return sideBack();
    if ((e.target === side && !side.classList.contains('pagina')) || e.target.closest('[data-side-close]')) side.close();
  });
  // Nell'app sotto i 1280px le Impostazioni e le loro sottopagine sono una
  // pagina a tutto schermo, non un foglio (#92): il pannello prende la classe
  // «pagina» se si è aperto dalle Impostazioni (sidePath) e la tiene finché
  // resta aperto. Ogni pagina dichiara in head() dove si torna (sideParent):
  // ‹, Indietro di Android e il suo pulsante Indietro chiamano sideBack(), che
  // apre il genitore o, senza genitore, chiude il pannello.
  let sideParent = null, sidePath = false, sideTitle = '';
  const paintSide = () => side.classList.toggle('pagina', appNav() && sidePath);
  deskMq.addEventListener('change', paintSide);
  // Nei passaggi interni e nei ridisegni del titolo già a fuoco si annuncia
  // il titolo nuovo. Un controllo raggiunto nel frattempo conserva il fuoco.
  function head(title, back = null) {
    const nuova = title !== sideTitle || back !== sideParent;
    const avevaFuoco = document.activeElement?.id === 'sideSheetTitle';
    sideParent = back; sideTitle = title;
    side.classList.remove('wide');
    paintSide();
    if (nuova && (sidePath || back || title === 'Impostazioni')) side.scrollTop = 0;
    const pagina = side.classList.contains('pagina');
    const primaPagina = !side.open && pagina;
    if ((nuova && (side.open || pagina)) || avevaFuoco) setTimeout(() => {
      const attivo = document.activeElement;
      if (side.open && sideTitle === title && sideParent === back &&
        (attivo === document.body || primaPagina && attivo === $('[data-side-back]', side))) {
        $('#sideSheetTitle')?.focus();
      }
    });
    const freccia = pagina || back;
    return `<div class="grab"></div><div class="sheetHead">${freccia ? `<button type="button" class="iconBtn" data-side-back aria-label="Indietro">${ic('left')}</button>` : ''}<h2 id="sideSheetTitle"${side.open || pagina ? ' tabindex="-1"' : ''}>${title}</h2><button type="button" class="iconBtn" data-side-close aria-label="Chiudi">${ic('close')}</button></div>`;
  }
  side.addEventListener('close', () => {
    if (side.open) return;
    sideParent = null; sidePath = false; sideTitle = ''; paintSide();
    const t = $('.toast', side);
    if (t) (qa.open ? qa : fg.on && sheet.open ? sheet : document.body).append(t);
    setTimeout(() => { if (qa.open && !side.open && document.activeElement !== $('#qaNotes')) $('#quick').focus(); });
  });
  // Copia il testo di un campo; dove gli appunti non si possono usare lo seleziona.
  async function copyField(el, done) {
    try { await navigator.clipboard.writeText(el.value); toast(done); } catch { el.select(); }
  }
  // Una risposta lenta non deve disegnare sopra un altro pannello aperto intanto.
  // Si chiama dopo aver messo body.onclick, che ogni pannello ha suo: la funzione
  // che torna dice se quello di adesso è ancora lui.
  const sideHere = () => {
    const el = $('#sideBody'), mine = el.onclick;
    return () => side.open && el.onclick === mine;
  };
  function sideBack() {
    if (sideParent) sideParent();
    else side.close();
  }

  // ── Foglio delle spiegazioni (dietro «?») nell'app (#99) ───────
  const spiegSheet = $('#spiegSheet');
  const spiegBody = $('#spiegBody');
  spiegSheet.addEventListener('click', (e) => {
    if (e.target === spiegSheet || e.target.closest('[data-close]')) spiegSheet.close();
  });
  // Titolo della sezione di una Spiegazione: il primo h3.setGroup che la
  // precede (fratelli precedenti, poi quelli dei genitori fino a root),
  // altrimenti il titolo della pagina.
  function titoloDi(p, root) {
    for (let n = p; n && n !== root; n = n.parentElement) {
      for (let s = n.previousElementSibling; s; s = s.previousElementSibling) if (s.matches('h3.setGroup')) return s;
    }
    return $('#sideSheetTitle');
  }
  function spiegazioni(root) {
    if (!root || !appNav()) return;
    const gruppi = new Map();
    for (const p of root.querySelectorAll('.hint.spieg')) {
      const h = titoloDi(p, root);
      if (h) gruppi.set(h, [...(gruppi.get(h) || []), p]);
    }
    for (const [h, ps] of gruppi) {
      const gia = h.id === 'sideSheetTitle' ? h.nextElementSibling?.classList.contains('spiegBtn') : h.querySelector('.spiegBtn');
      if (gia) continue;
      const titolo = h.textContent.trim();
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'spiegBtn';
      btn.textContent = '?';
      btn.setAttribute('aria-label', 'Spiegazione: ' + titolo);
      btn.addEventListener('click', () => {
        $('#spiegTitle').textContent = titolo;
        spiegBody.innerHTML = ps.map((x) => `<p>${x.innerHTML}</p>`).join('');
        spiegSheet.showModal();
      });
      // Il titolo della pagina prende il fuoco al cambio di pagina: il «?»
      // gli va accanto, non dentro, così non entra nel nome del titolo.
      if (h.id === 'sideSheetTitle') h.after(btn); else h.appendChild(btn);
    }
  }
  // MutationObserver su #sideBody per iniettare i pulsanti «?» quando si apre una pagina delle Impostazioni
  new MutationObserver(() => spiegazioni($('#sideBody'))).observe($('#sideBody'), { childList: true });

  // Gesto dei fogli dal basso sotto i 1280px, nell'app (#91), nel browser del
  // telefono e nella PWA (#104): il foglio segue il dito e al rilascio decide
  // RaptorGesto. Chiudere col gesto è close(), come la X, Indietro e il tocco
  // fuori. Solo il Foglio del task dell'app (#97) ha la metà schermo: parte lì
  // e tirato su va a tutto schermo.
  // Tirando su l'Aggiunta rapida si mostra la Descrizione (#219).
  // Foglio dal basso con la maniglia: stessa soglia del CSS (app.css,
  // @media (min-width: 700px) → finestra centrata e .grab nascosta): la
  // negazione esatta di quella regola, senza ripetere 699 a mano.
  const foglioBasso = matchMedia('not all and (min-width: 700px)');
  for (const dlg of [sheet, side, qa, spiegSheet]) {
    let d = null;
    const meta = () => (dlg === sheet && fg.on) || dlg === qa;
    const stato = () => (dlg === qa ? (qaEsteso ? 'tutto' : 'meta') : meta() ? fg.stato : 'tutto');
    const scorrevole = () => dlg !== qa;
    const extra = dlg === qa ? $('#qaExtra') : null;
    const resetExtra = () => { if (extra) extra.style.transition = extra.style.maxHeight = extra.style.opacity = extra.style.visibility = extra.style.marginTop = ''; };
    const aPosto = () => { resetExtra(); dlg.style.transition = ''; dlg.style.transform = ''; };
    dlg.addEventListener('touchstart', (e) => {
      // Un secondo dito a metà gesto: il foglio torna al suo posto, non resta spostato.
      if (d?.preso && !d.sfondo) aPosto();
      d = null;
      if (desk() || !foglioBasso.matches || e.touches.length !== 1 || dlg.classList.contains('pagina')) return;
      // Il menu dell’Aggiunta rapida scorre per conto suo quando supera la sua altezza massima.
      const menuEl = dlg === qa ? e.target.closest('.qaMenu') : null;
      if (menuEl && menuEl.scrollHeight > menuEl.clientHeight) return;
      // Tocco sullo sfondo, fuori dal foglio: resta il tocco fuori; su #qaSheet
      // un trascinamento sullo sfondo non deve comunque spostare la schermata dietro.
      const r = dlg.getBoundingClientRect(), p0 = e.touches[0];
      if (e.target === dlg && (p0.clientX < r.left || p0.clientX > r.right || p0.clientY < r.top || p0.clientY > r.bottom)) {
        if (dlg === qa) d = { sfondo: true, x0: p0.clientX, y0: p0.clientY, preso: false };
        return;
      }
      // Il contenuto è in cima se lo sono il foglio e ogni parte che scorre sotto il dito.
      let scrollTop = 0;
      for (let el = e.target; el; el = el === dlg ? null : el.parentElement) scrollTop += el.scrollTop;
      const t = e.touches[0];
      const presa = e.target.closest('.grab, .sheetHead');
      const campoEl = !presa ? e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') : null;
      d = { x0: t.clientX, y0: t.clientY, y: t.clientY, ts: e.timeStamp, dy: 0, vy: 0, preso: false, scrollTop,
        origine: presa ? 'maniglia' : 'contenuto',
        campo: !!campoEl,
        // Solo nell'Aggiunta rapida: negli altri fogli il gesto da un campo resta del campo.
        rigaSingola: dlg === qa && campoEl?.tagName === 'INPUT' };
    }, { passive: true });
    dlg.addEventListener('touchmove', (e) => {
      if (!d) return;
      if (d.sfondo) {
        const t = e.touches[0];
        if (!d.preso && Math.abs(t.clientX - d.x0) < G.PRESA && Math.abs(t.clientY - d.y0) < G.PRESA) return;
        d.preso = true;
        e.preventDefault();
        return;
      }
      // Trascinamento a pressione lunga di un task in corso: il foglio resta al suo posto.
      if (drag.active) { d = null; aPosto(); return; }
      const t = e.touches[0];
      const dx = t.clientX - d.x0, dy = t.clientY - d.y0;
      if (!d.preso) {
        const p = G.prendi({ dx, dy, campo: d.campo, rigaSingola: d.rigaSingola });
        if (p === 'presto') return;
        // In orizzontale (file di chip), da un campo multilinea o se il gesto è del contenuto, il foglio non si muove.
        if (p === 'no' || G.esito({ stato: stato(), origine: d.origine, dy, scrollTop: d.scrollTop, meta: meta(), scorrevole: scorrevole() }) === 'scorri') { d = null; return; }
        d.preso = true;
        dlg.style.transition = 'none';
      }
      e.preventDefault();
      if (e.timeStamp > d.ts) d.vy = (t.clientY - d.y) / (e.timeStamp - d.ts);
      d.y = t.clientY; d.ts = e.timeStamp; d.dy = dy;
      // Nell'Aggiunta rapida su apre la parte estesa e giù dal contenuto la richiude, seguendo il dito.
      if (extra && (qaEsteso ? dy > 0 && d.origine === 'contenuto' : dy < 0)) {
        const extraH = extra.scrollHeight || 140;
        const h = Math.max(0, Math.min(extraH, qaEsteso ? extraH - dy / zoom() : -dy / zoom()));
        Object.assign(extra.style, { transition: 'none', visibility: 'visible', marginTop: '0', maxHeight: h + 'px', opacity: String(h / extraH) });
        dlg.style.transform = '';
      } else {
        resetExtra();
        dlg.style.transform = `translateY(${Math.max(0, dy) / zoom()}px)`;
      }
    }, { passive: false });
    // Al rilascio l'esito; un gesto interrotto dal sistema riporta il foglio com'era.
    const end = (e) => {
      const g = d;
      d = null;
      if (!g?.preso || g.sfondo) return;
      g.vy = G.velocita(g.vy, e.timeStamp - g.ts);
      // L'Aggiunta rapida con del testo chiede prima di chiudersi.
      const es = e.type === 'touchend' ? G.esito({ stato: stato(), origine: g.origine, dy: g.dy, vy: g.vy, scrollTop: g.scrollTop, meta: meta(), scorrevole: scorrevole() }) : null;
      resetExtra();
      if (es === 'chiudi') { if (dlg === qa) qaChiudi(); else dlg.close(); }
      else if (es === 'meta' || es === 'tutto') { if (dlg === qa) qaStato(es); else if (meta()) fgStato(es); }
      aPosto();
    };
    dlg.addEventListener('touchend', end);
    dlg.addEventListener('touchcancel', end);
  }

  // Tira giù per sincronizzare, solo nell'app sotto i 1280px (#93, T6 #44):
  // una lista o Naviga, col contenuto in cima, tirata giù oltre la soglia di
  // RaptorGesto.tiraGiu avvia S.sync(), come «Sincronizza ora». Lo swipe delle
  // righe, la pressione lunga e il Gantt hanno la precedenza. Senza server il
  // gesto si segue senza indicatore e, oltre la soglia, al rilascio compare
  // l'avviso «Nessun server collegato» con l'azione che apre le Impostazioni.
  const pull = document.createElement('div');
  pull.className = 'pull';
  pull.hidden = true;
  pull.innerHTML = `${ic('repeat')}<span class="sr" role="status"></span>`;
  document.body.appendChild(pull);
  {
    const mainEl = $('#main');
    let p = null, syncing = false;
    const hide = () => { pull.hidden = true; pull.className = 'pull'; pull.style.transform = pull.style.opacity = ''; };
    mainEl.addEventListener('touchstart', (e) => {
      p = null;
      // Un gesto rimasto senza rilascio non blocca il disegno della lista.
      if (tira.on) { tira.on = false; hide(); if (renderLater) render(); }
      if (!appNav() || syncing || e.touches.length !== 1 || e.target.closest('.hourScroll')) return;
      // In cima se lo sono la lista e ogni parte che scorre sotto il dito.
      let scrollTop = 0;
      for (let el = e.target; el; el = el === mainEl ? null : el.parentElement) scrollTop += el.scrollTop;
      const t = e.touches[0];
      p = { x0: t.clientX, y0: t.clientY, scrollTop, preso: false, esito: 'presto' };
    }, { passive: true });
    mainEl.addEventListener('touchmove', (e) => {
      if (!p) return;
      if (drag.active || sd.on || (sw.row && sw.on) || gd.on) { p = null; tira.on = false; return hide(); }
      const t = e.touches[0];
      const dy = t.clientY - p.y0;
      p.esito = G.tiraGiu({ scrollTop: p.scrollTop, dx: t.clientX - p.x0, dy });
      if (!p.preso) {
        if (p.esito === 'presto') return;
        if (p.esito === 'no') { p = null; return; }
        p.preso = tira.on = true;
        if (S.hasServer()) {
          pull.style.top = mainEl.getBoundingClientRect().top / zoom() + 'px';
          pull.hidden = false;
        }
      }
      if (!S.hasServer()) return;
      const k = Math.max(0, Math.min(dy, G.TIRA)) / G.TIRA;
      pull.classList.toggle('pronto', p.esito === 'sincronizza');
      pull.style.opacity = p.esito === 'no' ? '0' : '';
      pull.style.transform = `translateY(${k * 56}px) rotate(${k * 270}deg)`;
    }, { passive: true });
    const end = async (e) => {
      const g = p;
      p = null;
      if (!g?.preso) return;
      tira.on = false;
      if (renderLater) render();
      if (e.type !== 'touchend' || g.esito !== 'sincronizza') return hide();
      if (!S.hasServer()) return toast('Nessun server collegato', 'Impostazioni', openAccount);
      syncing = true;
      pull.className = 'pull gira';
      pull.style.transform = 'translateY(56px)';
      $('.sr', pull).textContent = 'Sincronizzo…';
      try { await S.sync(); } finally { syncing = false; $('.sr', pull).textContent = ''; hide(); }
    };
    mainEl.addEventListener('touchend', end);
    mainEl.addEventListener('touchcancel', end);
  }

  const SWATCHES = ['#2f6f9f', '#5b8c5a', '#b15a3c', '#6b4f9c', '#d98c00', '#c0392b', '#0f766e', '#6b7280'];
  const SWATCH_NAMES = ['Blu', 'Verde', 'Terracotta', 'Viola', 'Ambra', 'Rosso', 'Petrolio', 'Grigio'];
  // Scelta del colore di progetti e filtri: data-sw è un colore pronto, data-swother uno qualsiasi.
  function swatchesHtml(color, dis = '') {
    const other = !SWATCHES.includes(color);
    return `<div class="swatches" role="radiogroup" aria-label="Colore">${SWATCHES.map((c, i) => `<button type="button" class="swb" role="radio" data-sw="${c}" aria-checked="${color === c}" aria-label="${SWATCH_NAMES[i]}" style="background:${c}" ${dis}>${color === c ? ic('check') : ''}</button>`).join('')}
      <label class="swOther ${other ? 'on' : ''}" title="Un altro colore">${other ? `<i style="background:${esc(color)}">${ic('check')}</i>` : ''}<input type="color" value="${esc(color)}" data-swother ${dis}><span>Altro…</span></label></div>`;
  }

  // ── Progetti: nuovo, impostazioni, menu ─────────────────────
  // Tutto parte dal progetto: il menu ☰ (o il tasto destro sul PC, la
  // pressione lunga sul telefono) e la scheda Impostazioni progetto con
  // Generale, Persone, Link e Webhook.
  const projKick = (p, label) => `<span class="pKick"><i style="background:${esc(p.color)}"></i>${label}</span>`;
  function projTabs(p, tab) {
    if (!p || !S.hasServer()) return '';
    const tabs = [['general', 'Generale'], ['people', 'Persone'], ...(S.manages(p) ? [['links', 'Link'], ['hooks', 'Webhook']] : [])];
    const n = p.people?.length || 0;
    return `<div class="seg mini pTabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-ptab="${k}" aria-pressed="${tab === k}">${l}${k === 'people' && n > 1 ? ` <span class="cnt">${n}</span>` : ''}</button>`).join('')}</div>`;
  }
  const projSheetHead = (p, tab) => head(projKick(p, 'Impostazioni progetto') + esc(p.name)) + projTabs(p, tab);
  const openProjectSettings = (pid, tab = 'general') => (tab !== 'general' && S.hasServer() ? openShare(pid, tab) : openProjectForm(pid));

  // Nuovo progetto, o la scheda Generale: nome, madre, colore, vista,
  // obiettivo, stato, descrizione. Preferito e sottoprogetti sono scelte di chi
  // guarda. La vista è del progetto: la cambia chi scrive, e chi legge solo per sé.
  function openProjectForm(pid, { parent = null } = {}) {
    const p = pid ? S.project(pid) : null;
    if (pid && (!p || M.isInbox(p))) return;
    const isNew = !p;
    const can = isNew || S.manages(p);
    const mom = isNew && parent ? S.project(parent) : null;
    const v = {
      name: p ? p.name : '', parent: p ? p.parent_id || '' : mom ? mom.id : '',
      color: (p ? p.color : mom ? mom.color : freeColor()).toLowerCase(),
      view: isNew ? 'list' : S.projectView(p.id),
      target: p?.target_date || '', status: p?.status || '', desc: p?.description || '',
      fav: p ? isFav(p.id) : false, subs: p ? withSubs(p.id) : true,
    };
    const fam = p ? new Set(S.family(p.id)) : new Set();
    const h = p ? heightOf(p.id) : 0;
    const parents = projTree().filter((x) => !fam.has(x.p.id) && x.depth + 1 + h <= 4 && canWriteP(x.p));
    if (v.parent && !parents.some((x) => x.p.id === v.parent) && S.project(v.parent)) parents.unshift({ p: S.project(v.parent), path: projPath(v.parent) });
    const kids = p ? S.projects().filter((x) => x.parent_id === p.id) : [];
    const body = $('#sideBody');
    body.oninput = null;
    const dis = can ? '' : 'disabled';
    const seg = (key, items, cur, off = false) => `<div class="seg mini" role="group">${items.map(([k, l]) => `<button type="button" data-${key}="${k}" aria-pressed="${cur === k}" ${off ? 'disabled' : ''}>${l}</button>`).join('')}</div>`;
    const tgl = (k, title, sub, on) => `<button type="button" class="tglRow" data-ptgl="${k}" aria-pressed="${on}"><span class="txt"><b>${title}</b><small>${sub}</small></span><span class="switch" aria-hidden="true"></span></button>`;
    const grab = () => {
      const f = $('#pForm', body);
      if (!f) return;
      v.name = f.name.value; v.parent = f.parent.value;
      if (f.desc) v.desc = f.desc.value;
      if (f.target) v.target = f.target.value;
    };
    const draw = () => {
      body.innerHTML = (isNew ? head(mom ? `Nuovo sottoprogetto in ${esc(mom.name)}` : 'Nuovo progetto') : projSheetHead(p, 'general')) + `<form class="setList pForm" id="pForm" novalidate>
        ${!isNew && !can ? `<p class="hint">${p.owner ? `Condiviso da ${esc(p.owner)} · ` : ''}${esc(ROLE_LABEL[p.role] || '')}. Nome, colore e stato li cambia chi gestisce il progetto.</p>` : ''}
        <div class="grid2 pG"><label class="field"><span>Nome</span><input class="inp" name="name" maxlength="120" required value="${esc(v.name)}" ${dis} placeholder="Es. Ristrutturazione cucina" autocomplete="off"></label>
          <label class="field"><span>Dentro a</span><select class="inp" name="parent" ${dis}><option value="">In cima</option>${parents.map((x) => `<option value="${esc(x.p.id)}" ${x.p.id === v.parent ? 'selected' : ''}>${esc(x.path)}</option>`).join('')}</select></label></div>
        <div class="field"><span>Colore</span>${swatchesHtml(v.color, dis)}</div>
        <div class="field"><span>Vista</span>${seg('pview', PROJ_VIEWS, v.view)}${!isNew && readOnly(p.id) ? '<small class="hint">Solo per te, su questo dispositivo.</small>' : p?.people?.length > 1 ? '<small class="hint">Uguale per tutti quelli del progetto.</small>' : ''}</div>
        ${isNew ? '' : `<label class="field"><span>Obiettivo (facoltativo)</span><input class="inp" type="date" name="target" value="${esc(v.target)}" ${dis}></label>
        <div class="field"><span>Stato</span>${seg('pstatus', Object.entries(PSTATUS), v.status, !can)}</div>
        <label class="field"><span>Descrizione</span><textarea class="inp" name="desc" maxlength="4000" rows="2" ${dis} placeholder="A cosa serve, link utili…">${esc(v.desc)}</textarea></label>`}
        ${kids.length ? tgl('subs', 'Mostra i task dei sottoprogetti', `Kanban, Elenco e Gantt di ${esc(p.name)} includono ${esc(kids.map((k) => k.name).join(', '))}`, v.subs) : ''}
        ${tgl('fav', 'Preferito', "In cima alla barra e all'elenco dei progetti", v.fav)}
        <div class="pFoot">${isNew ? `<button type="button" class="btn sm" data-ptpls="1">${ic('copy')}Da un modello</button>`
          : `${can ? `<button type="button" class="btn sm" data-parch="1">${ic('archive')}Archivia</button>` : ''}${S.owns(p) ? `<button type="button" class="btn sm danger" data-pdel="1">${ic('trash')}Elimina…</button>` : ''}`}
          <span class="grow"></span><button class="btn primary" type="submit">${isNew ? 'Crea progetto' : 'Salva'}</button></div>
      </form>`;
      $('#pForm', body).onsubmit = submit;
    };
    const submit = (e) => {
      e.preventDefault();
      grab();
      const name = v.name.trim();
      if (can && !name) { $('#pForm', body).name.focus(); return; }
      if (isNew) {
        const np = S.saveProject({ name, color: v.color, parent_id: v.parent || null, view: v.view });
        if (v.fav || v.parent) S.setPrefs((pf) => {
          if (v.fav) pf.fav.push(np.id);
          if (v.parent) pf.closed = pf.closed.filter((x) => x !== v.parent);
        });
        side.close();
        toast(`Creato «${name}»`);
        go('progetto', { project: np.id });
        return;
      }
      const patch = {};
      if (can) {
        if (name !== p.name) patch.name = name;
        if (v.color !== String(p.color).toLowerCase()) patch.color = v.color;
        if ((v.parent || null) !== (p.parent_id || null)) patch.parent_id = v.parent || null;
        if (v.desc.trim() !== (p.description || '')) patch.description = v.desc.trim() || null;
        if ((v.status || null) !== (p.status || null)) patch.status = v.status || null;
        if ((v.target || null) !== (p.target_date || null)) patch.target_date = v.target || null;
        if (Object.keys(patch).length) S.saveProject({ id: p.id, ...patch });
      }
      if (v.view !== S.projectView(p.id)) S.setProjectView(p.id, v.view);
      S.setPrefs((pf) => {
        const f = pf.fav.includes(p.id);
        if (v.fav && !f) pf.fav.push(p.id);
        if (!v.fav && f) pf.fav = pf.fav.filter((x) => x !== p.id);
        pf.nosubs = pf.nosubs.filter((x) => x !== p.id);
        if (!v.subs) pf.nosubs.push(p.id);
      });
      side.close();
      if (patch.status === 'done') toast(`«${name}» concluso: archiviarlo?`, 'Archivia', () => archiveWithUndo(p.id));
      else toast('Salvato');
    };
    body.onchange = (e) => { if (e.target.matches('[data-swother]')) { grab(); v.color = e.target.value.toLowerCase(); draw(); } };
    body.onclick = (e) => {
      const b = e.target.closest('[data-sw],[data-pview],[data-pstatus],[data-ptgl],[data-ptab],[data-ptpls],[data-parch],[data-pdel]');
      if (!b || b.disabled) return;
      const d = b.dataset;
      if (d.ptab) return d.ptab === 'general' ? null : openProjectSettings(p.id, d.ptab);
      if (d.ptpls) return openTemplates(() => openProjectForm(null, { parent }));
      if (d.parch) { side.close(); return archiveWithUndo(p.id); }
      if (d.pdel) return openDeleteProject(p.id);
      grab();
      if (d.sw) v.color = d.sw;
      if (d.pview) v.view = d.pview;
      if (d.pstatus) v.status = v.status === d.pstatus ? '' : d.pstatus;
      if (d.ptgl) v[d.ptgl] = !v[d.ptgl];
      draw();
      // Il foglio si ridisegna: chi usa la tastiera resta sul pulsante appena premuto.
      const [k, val] = Object.entries(d)[0];
      $(`[data-${k}="${val}"]`, body)?.focus();
    };
    draw();
    if (!side.open) side.showModal();
    if (isNew) $('#pForm [name=name]', body).focus();
  }

  function toggleFav(pid) {
    const p = S.project(pid);
    if (!p) return;
    togglePref('fav', pid);
    toast(isFav(pid) ? `«${p.name}» nei preferiti` : `«${p.name}» tolto dai preferiti`);
  }
  function archiveWithUndo(pid) {
    const p = S.project(pid);
    if (!p || !S.manages(p)) return;
    const fam = S.family(pid);
    S.archiveProject(pid, true);
    if (ui.tab === 'progetto' && fam.includes(ui.project)) go('progetti');
    toast(`Archiviato «${p.name}»`, 'Annulla', () => S.archiveProject(pid, false));
  }
  function duplicate(pid) {
    const np = S.duplicateProject(pid);
    if (np) toast(`Creato «${np.name}»`, 'Apri', () => go('progetto', { project: np.id }));
  }
  // Da dove una persona vede un progetto, se non è stata aggiunta di persona. people: quelle
  // di «Condividi»; un server vecchio non le manda.
  const accessFrom = (x) => (x.team ? `dal team ${x.team}` : x.parent ? `dal progetto ${x.parent}` : 'da un progetto padre');
  const otherAccess = (people, id) => (people?.find((u) => u.id === id)?.from || []).filter((x) => !x.direct).map(accessFrom).join(' e ');
  async function leaveProject(pid, people) {
    const p = S.project(pid), me = S.me() || ui.user?.id, still = otherAccess(people, me);
    if (!p || !me || !confirm(`Lasciare il progetto «${p.name}»? ${still ? `Lo vedrai ancora ${still}.` : 'Non vedrai più i suoi task.'}`)) return;
    try {
      const r = await S.api(`/api/projects/${encodeURIComponent(pid)}/members/${me}`, { method: 'DELETE' });
      await S.sync();
      if (!r.left) {
        toast(`Non sei più aggiunto di persona, ma vedi ancora il progetto ${otherAccess(r.people, me) || 'da un team o da un progetto padre'}`);
        return openShare(pid);
      }
      if (side.open) side.close();
      if (ui.tab === 'progetto' && ui.project === pid) go('progetti');
      toast('Hai lasciato il progetto');
    } catch (err) { toast(err.message); }
  }

  // Elimina: nel cestino con task, sezioni e sottoprogetti (si recupera per
  // 30 giorni). Un progetto non si toglie lasciando i task: vedi docs/adr/0003.
  function openDeleteProject(pid) {
    const p = S.project(pid);
    if (!p || !S.owns(p)) return;
    // Nel cestino ci vanno solo i miei: i sottoprogetti di altri restano.
    const fam = new Set(S.doomed(pid));
    const nT = S.allTasks().filter((t) => fam.has(t.project_id) && !t.parent_id).length;
    const nK = fam.size - 1;
    const what = [`${nT} task`, nK ? `${nK} ${nK === 1 ? 'sottoprogetto' : 'sottoprogetti'}` : ''].filter(Boolean).join(' e ');
    const body = $('#sideBody');
    body.oninput = null; body.onchange = null;
    body.innerHTML = head(`Eliminare «${esc(p.name)}»?`) + `<div class="setList delChoice">
      <button type="button" class="delOpt danger" data-dch="trash">${ic('trash')}<span><b>Sposta nel cestino</b><small>Il progetto con ${esc(what)}. Si recupera dal cestino per ${S.TRASH_DAYS} giorni, poi sparisce.</small></span></button>
      <div class="btns"><button type="button" class="btn grow" data-side-close>Annulla</button></div></div>`;
    body.onclick = (e) => {
      const b = e.target.closest('[data-dch]');
      if (!b) return;
      side.close();
      // Si legge adesso: a pannello aperto un sync può cambiare l'id.
      const id = p.id;
      if (ui.tab === 'progetto' && S.family(id).includes(ui.project)) go('progetti');
      S.trashProject(id, true);
      toast(`Nel cestino: «${p.name}»`, 'Annulla', () => S.trashProject(id, false));
    };
    if (!side.open) side.showModal();
  }

  // Modifiche di un altro account mai arrivate al server: vero se si eliminano.
  // Chiudendo senza scegliere si rientra con l'altro account, che non perde niente.
  const dropOthers = () => new Promise((resolve) => {
    const body = $('#sideBody');
    let drop = false;
    body.oninput = null; body.onchange = null;
    body.innerHTML = head('Modifiche di un altro account') + `<div class="setList delChoice">
      <p class="hint">In questo browser ci sono modifiche di un altro account mai arrivate al server.</p>
      <button type="button" class="delOpt" data-side-close>${ic('left')}<span><b>Rientra con l'altro account</b><small>Esci da questo account. Le modifiche partono quando l'altro account rientra.</small></span></button>
      <button type="button" class="delOpt danger" data-drop>${ic('trash')}<span><b>Elimina le modifiche</b><small>Continui con il tuo account. Le modifiche dell'altro non si recuperano.</small></span></button></div>`;
    body.onclick = (e) => { if (e.target.closest('[data-drop]')) { drop = true; side.close(); } };
    side.addEventListener('close', () => resolve(drop), { once: true });
    if (!side.open) side.showModal();
  });

  // Archiviati e cestino: un elenco con Ripristina. Si mostrano solo i
  // progetti in cima (i sottoprogetti seguono la madre).
  function openArchive() {
    const body = $('#sideBody');
    body.oninput = null; body.onchange = null;
    const draw = () => {
      const list = S.archivedRoots();
      body.innerHTML = head('Progetti archiviati') + `<div class="setList">
        <p class="hint">Nascosti da barra, elenchi, ricerca e promemoria, con i loro task. Ripristinati tornano come prima.</p>
        ${list.map((p) => { const fam = new Set(S.family(p.id)); const n = S.allTasks().filter((t) => fam.has(t.project_id) && !t.parent_id && t.status !== 'done').length;
          return `<div class="setRow"><i class="pdot big" style="background:${esc(p.color)}"></i><div class="txt"><b>${esc(p.name)}</b><small>Archiviato ${esc(relDate(M.ymd(new Date(p.archived_at))).toLowerCase())} · ${n} task aperti${fam.size > 1 ? ` · ${fam.size - 1} sottoprogetti` : ''}</small></div>
          ${S.manages(p) ? `<button class="btn sm" data-unarch="${esc(p.id)}">Ripristina</button>` : ''}${S.owns(p) ? `<button class="iconBtn" data-adel="${esc(p.id)}" aria-label="Elimina ${esc(p.name)}">${ic('trash')}</button>` : ''}</div>`; }).join('') || '<p class="hint">Nessun progetto archiviato.</p>'}</div>`;
    };
    body.onclick = (e) => {
      const u = e.target.closest('[data-unarch]'), d = e.target.closest('[data-adel]');
      if (u) { const p = S.project(u.dataset.unarch); S.archiveProject(p.id, false); toast(`Ripristinato «${p.name}»`, 'Apri', () => go('progetto', { project: p.id })); draw(); }
      if (d) openDeleteProject(d.dataset.adel);
    };
    draw();
    if (!side.open) side.showModal();
  }
  function openTrash() {
    const body = $('#sideBody');
    body.oninput = null; body.onchange = null;
    let sure = null;
    const draw = () => {
      const list = S.trashedRoots();
      body.innerHTML = head('Cestino') + `<div class="setList">
        <p class="hint">I progetti eliminati restano qui ${S.TRASH_DAYS} giorni con i loro task, poi spariscono per sempre.</p>
        ${list.map((p) => { const left = Math.max(0, S.TRASH_DAYS - Math.floor((Date.now() - p.trashed_at) / 86400000)); const fam = new Set(S.doomed(p.id)); const n = S.allTasks().filter((t) => fam.has(t.project_id) && !t.parent_id).length;
          return `<div class="setRow"><i class="pdot big" style="background:${esc(p.color)}"></i><div class="txt"><b>${esc(p.name)}</b><small>${n} task · sparisce ${left <= 1 ? 'domani' : `tra ${left} giorni`}</small></div>
          <button class="btn sm" data-untrash="${esc(p.id)}">Ripristina</button><button class="btn sm ${sure === p.id ? 'dangerFill' : 'danger'}" data-tkill="${esc(p.id)}">${sure === p.id ? 'Conferma' : 'Elimina ora'}</button></div>`; }).join('') || '<p class="hint">Il cestino è vuoto.</p>'}</div>`;
    };
    body.onclick = (e) => {
      const u = e.target.closest('[data-untrash]'), k = e.target.closest('[data-tkill]');
      if (u) { const p = S.project(u.dataset.untrash); S.trashProject(p.id, false); toast(`Ripristinato «${p.name}»`, 'Apri', () => go('progetto', { project: p.id })); sure = null; draw(); }
      if (k) {
        if (sure !== k.dataset.tkill) { sure = k.dataset.tkill; return draw(); }
        const p = S.project(sure);
        S.destroyProject(sure); sure = null;
        toast(`Eliminato per sempre «${p.name}»`);
        draw();
      }
    };
    draw();
    if (!side.open) side.showModal();
  }

  // Le voci del menu di un progetto (PC: tasto destro o ☰; telefono: foglio).
  function tidy(items) {
    const out = [];
    for (const it of items) if (!it.sep || (out.length && !out[out.length - 1].sep)) out.push(it);
    while (out.length && out[out.length - 1].sep) out.pop();
    return out;
  }
  function projectItems(pid) {
    const p = S.project(pid);
    if (!p || M.isInbox(p)) return null;
    const m = S.manages(p), own = S.owns(p), fav = isFav(pid);
    return tidy([
      { key: 'edit', label: m ? 'Modifica progetto…' : 'Impostazioni progetto…', icon: 'edit', run: () => openProjectSettings(p.id) },
      ...(canWriteP(p) && depthOf(pid) < 4 ? [{ key: 'sub', label: 'Nuovo sottoprogetto', icon: 'sub', run: () => openProjectForm(null, { parent: p.id }) }] : []),
      { key: 'fav', label: fav ? 'Togli dai preferiti' : 'Aggiungi ai preferiti', icon: fav ? 'starF' : 'star', run: () => toggleFav(p.id) },
      ...(hasKids(pid) ? [{ key: 'subs', label: 'Con i task dei sottoprogetti', icon: 'subs', checked: withSubs(pid), run: () => togglePref('nosubs', p.id) }] : []),
      ...(S.hasServer() ? [{ key: 'share', label: m ? 'Condividi…' : 'Persone…', icon: 'people', run: () => openProjectSettings(p.id, 'people') }] : []),
      { sep: 1 },
      { key: 'dup', label: 'Duplica', icon: 'copy', run: () => duplicate(p.id) },
      { key: 'tpl', label: 'Salva come modello…', icon: 'tpl', run: () => saveAsTemplate(p.id) },
      { sep: 1 },
      ...(m ? [{ key: 'arch', label: 'Archivia', icon: 'archive', run: () => archiveWithUndo(p.id) }] : []),
      // «Lascia» sta in Persone: solo il server sa se sono stato aggiunto di persona.
      ...(own ? [{ key: 'del', label: 'Elimina…', icon: 'trash', danger: true, run: () => openDeleteProject(p.id) }] : []),
    ]);
  }
  // Dal ☰: sul PC il menu sotto il pulsante, al tocco il foglio dal basso.
  function projectMenuFrom(el, pid, e) {
    if (!S.project(pid)) return;
    if (e?.pointerType === 'touch' || !finePointer.matches) return openProjectSheet(pid);
    const r = el.getBoundingClientRect();
    openCtx(projectItems(pid), r.left, r.bottom + 4, { anchor: el.closest('.prow, .railItem') || el });
  }
  function openProjectSheet(pid) {
    const p = S.project(pid);
    if (!p || M.isInbox(p)) return;
    const items = projectItems(pid);
    const quick = items.filter((it) => ['fav', 'share', 'sub'].includes(it.key));
    const rest = items.filter((it) => !['fav', 'share', 'sub'].includes(it.key) && !it.sep);
    rest.splice(1, 0, { key: 'reo', label: 'Riordina i progetti', icon: 'grip', run: () => go('progetti', { reorder: true }) });
    const st = projStats(pid);
    const nK = S.projects().filter((x) => x.parent_id === pid).length;
    const body = $('#sideBody');
    body.oninput = null; body.onchange = null;
    body.innerHTML = head(projKick(p, `${st.open} aperti${nK ? ` · ${nK} ${nK === 1 ? 'sottoprogetto' : 'sottoprogetti'}` : ''}`) + esc(p.name)) + `
      ${quick.length ? `<div class="pQuick">${quick.map((it) => `<button type="button" data-pq="${it.key}" ${it.key === 'fav' ? `aria-pressed="${isFav(pid)}"` : ''}>${ic(it.icon)}<span>${it.key === 'fav' ? 'Preferito' : it.key === 'share' ? (S.manages(p) ? 'Condividi' : 'Persone') : 'Sottoprogetto'}</span></button>`).join('')}</div>` : ''}
      <div class="pActs">${rest.map((it) => `<button type="button" class="pAct ${it.danger ? 'danger' : ''}" data-pa="${it.key}">${ic(it.icon)}<span>${esc(it.label.replace('…', ''))}</span>${it.checked != null ? `<span class="switch ${it.checked ? 'on' : ''}" aria-hidden="true"></span>` : it.key === 'arch' && nK ? '<small>con i sottoprogetti</small>' : ''}</button>`).join('')}</div>`;
    body.onclick = (e) => {
      const b = e.target.closest('[data-pq],[data-pa]');
      if (!b) return;
      const key = b.dataset.pq || b.dataset.pa;
      const it = items.find((x) => x.key === key) || rest.find((x) => x.key === key);
      if (!it) return;
      if (key === 'fav' || key === 'subs') { it.run(); return openProjectSheet(p.id); }
      if (!['edit', 'share', 'sub', 'del', 'tpl'].includes(key)) side.close();
      it.run();
    };
    if (!side.open) side.showModal();
  }

  // Ordine e madre: trascinando sopra la metà alta o bassa di un progetto lo
  // si mette prima o dopo, al centro dentro (al massimo 5 livelli).
  function moveProject(id, target, zone) {
    const p = S.project(id), q = S.project(target);
    if (!p || !q || id === target || S.family(id).includes(target)) return;
    if (!S.manages(p)) return toast('Lo sposta solo chi gestisce il progetto');
    const parent = zone === 'inside' ? q.id : q.parent_id || null;
    if (parent && readOnly(parent)) return toast('Progetto condiviso in sola lettura');
    if (parent && depthOf(parent) + 1 + heightOf(id) > 4) return toast('Al massimo 5 livelli di sottoprogetti');
    let sibs = S.projects().filter((x) => (x.parent_id || null) === parent && x.id !== id);
    let pos;
    if (zone === 'inside') pos = (sibs.length ? sibs[sibs.length - 1].position : 0) + 1;
    else {
      // Posizioni uguali (progetti vecchi): si rinumerano i fratelli.
      if (sibs.some((x, i) => i && x.position <= sibs[i - 1].position)) {
        sibs.forEach((x, i) => { if (x.position !== i + 1) S.saveProject({ id: x.id, position: i + 1 }); });
        sibs = S.projects().filter((x) => (x.parent_id || null) === parent && x.id !== id);
      }
      const i = sibs.findIndex((x) => x.id === q.id);
      const a = zone === 'before' ? sibs[i - 1] : sibs[i], b = zone === 'before' ? sibs[i] : sibs[i + 1];
      pos = a && b ? (a.position + b.position) / 2 : a ? a.position + 1 : b ? b.position - 1 : 1;
    }
    const prev = { id, parent_id: p.parent_id || null, position: p.position };
    S.saveProject({ id, parent_id: parent, position: pos });
    if (zone === 'inside' && isClosed(q.id)) togglePref('closed', q.id, false);
    buzz(12);
    toast(zone === 'inside' ? `«${p.name}» dentro ${q.name}` : (p.parent_id || null) !== parent ? `«${p.name}» ${parent ? 'in ' + S.project(parent).name : 'in cima'}` : `Spostato «${p.name}»`, 'Annulla', () => S.saveProject(prev));
  }
  const pd = { el: null, id: null, on: false, x: 0, y: 0, ghost: null, over: null, zone: null };
  document.addEventListener('pointerdown', (e) => {
    const h = e.target.closest('[data-pdrag]');
    if (!h || !e.isPrimary || e.button > 0 || e.target.closest('[data-pmore], [data-ptw]')) return;
    const grip = h.classList.contains('pgrip');
    if (!grip && e.pointerType !== 'mouse') return;
    Object.assign(pd, { el: grip ? h.closest('[data-preo]') : h, id: h.dataset.pdrag, on: false, x: e.clientX, y: e.clientY });
    if (grip) e.preventDefault();
  });
  function pdClear() { $$('.dropBefore, .dropAfter, .dropIn').forEach((x) => x.classList.remove('dropBefore', 'dropAfter', 'dropIn')); }
  document.addEventListener('pointermove', (e) => {
    if (pd.el && e.isPrimary) pdMove(e.clientX, e.clientY);
  });
  function pdMove(x, y) {
    if (!pd.on) {
      if (Math.hypot(x - pd.x, y - pd.y) < 6) return;
      pd.on = true;
      const r = pd.el.getBoundingClientRect();
      const g = pd.el.cloneNode(true);
      g.classList.add('dragGhost', 'pGhost');
      g.removeAttribute('data-preo');
      const w = Math.min(r.width, 360 * zoom());
      g.style.width = w / zoom() + 'px';
      // Il fantasma resta sotto il dito nel punto in cui lo si è preso.
      pd.dx = Math.min(Math.max(0, pd.x - r.left - (r.width - w)), w);
      pd.dy = pd.y - r.top;
      document.body.appendChild(g);
      document.body.classList.add('pDragging');
      pd.ghost = g;
      pd.el.classList.add('dragging');
      closeCtx();
      buzz(15);
    }
    pd.ghost.style.left = (x - pd.dx) / zoom() + 'px';
    pd.ghost.style.top = (y - pd.dy) / zoom() + 'px';
    const under = document.elementFromPoint(x, y)?.closest('[data-preo]');
    pdClear();
    pd.over = null; pd.zone = null;
    if (under && under !== pd.el && !S.family(pd.id).includes(under.dataset.preo)) {
      const r = under.getBoundingClientRect(), f = (y - r.top) / r.height;
      pd.zone = f < 0.28 ? 'before' : f > 0.72 ? 'after' : 'inside';
      pd.over = under;
      under.classList.add({ before: 'dropBefore', after: 'dropAfter', inside: 'dropIn' }[pd.zone]);
    }
    const box = pd.el.closest('#rail') || $('#main');
    const br = box.getBoundingClientRect();
    scorriAlBordo([box.id === 'rail' ? [box, 0, spinta('y', y, br.top, br.bottom, 40)] : passoMain(y)], () => { if (pd.on) pdMove(x, y); });
  }
  document.addEventListener('touchmove', (e) => { if (pd.on) e.preventDefault(); }, { passive: false });
  function pdEnd() {
    if (pd.on) scorriAlBordo();
    pd.ghost?.remove();
    pd.el?.classList.remove('dragging');
    document.body.classList.remove('pDragging');
    pdClear();
    const r = { on: pd.on, id: pd.id, over: pd.over, zone: pd.zone };
    Object.assign(pd, { el: null, on: false, ghost: null, over: null, zone: null });
    if (renderLater) render();
    return r;
  }
  document.addEventListener('pointerup', (e) => {
    if (!pd.el || !e.isPrimary) return;
    const r = pdEnd();
    if (!r.on) return;
    drag.justDropped = true;
    setTimeout(() => { drag.justDropped = false; }, 80);
    if (r.over && r.zone) moveProject(r.id, r.over.dataset.preo, r.zone);
  });
  document.addEventListener('pointercancel', (e) => { if (pd.el && e.isPrimary) pdEnd(); });

  // Telefono: pressione lunga su un progetto dell'elenco = il suo menu.
  let lp = null;
  document.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) { if (lp) { clearTimeout(lp.t); lp = null; } return; }
    const row = e.target.closest('.prow[data-prow], .navItem[data-proj]');
    if (!row || e.pointerType === 'mouse' || ui.reorder || row.dataset.prow === 'none' || e.target.closest('[data-pmore], [data-ptw], [data-pdrag]')) return;
    const id = row.dataset.prow || row.dataset.proj;
    lp = { x: e.clientX, y: e.clientY, t: setTimeout(() => {
      lp = null;
      buzz(15);
      drag.justDropped = true;
      setTimeout(() => { drag.justDropped = false; }, 500);
      openProjectSheet(id);
    }, 450) };
  });
  document.addEventListener('pointermove', (e) => { if (lp && Math.hypot(e.clientX - lp.x, e.clientY - lp.y) > 10) { clearTimeout(lp.t); lp = null; } });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { if (lp) { clearTimeout(lp.t); lp = null; } });

  // ── Menu contestuale (PC) ───────────────────────────────────
  // Tasto destro (o il tasto Menu) su un progetto, un task, una colonna, un
  // evento, una sveglia o un giorno: le sue azioni accanto al puntatore.
  // Voci: { label, icon, dot, hint, checked, danger, run, sub, sep }. La voce
  // sotto il puntatore o scelta con le frecce è piena, come in Auror.
  // Maiusc + tasto destro apre il menu del browser.
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  // L'ora si sceglie con l'orologio nell'app e con il dito, con i campi con il mouse, a ogni larghezza.
  const pickTime = (options) => window.RaptorSelettoreOra[S.isApp || !finePointer.matches ? 'open' : 'openFields'](options);
  let ctxEl = null, ctxSub = null;
  function closeCtx() {
    ctxSub?.remove(); ctxSub = null;
    ctxEl?.remove(); ctxEl = null;
    $$('.ctxOn').forEach((x) => x.classList.remove('ctxOn'));
  }
  const ctxHtml = (items) => items.map((it, i) => (it.sep ? '<hr>' : `<button type="button" role="${it.checked != null ? 'menuitemcheckbox' : 'menuitem'}" ${it.checked != null ? `aria-checked="${!!it.checked}"` : ''} data-ci="${i}" class="${it.danger ? 'danger' : ''}" style="--d:${it.indent || 0}" ${it.disabled ? 'disabled' : ''}>`
    + `${it.dot ? `<i class="pdot" style="background:${esc(it.dot)}"></i>` : it.icon ? ic(it.icon) : '<i class="ctxSp"></i>'}<span>${esc(it.label)}</span>`
    + `${it.checked ? ic('check', 'ctxChk') : ''}${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : ''}${it.sub ? ic('right', 'ctxArr') : ''}</button>`)).join('');
  function placeCtx(el, x, y, flipX = null) {
    const z = zoom(), w = el.offsetWidth, h = el.offsetHeight, vw = innerWidth / z, vh = innerHeight / z;
    let l = x / z, t = y / z;
    if (l + w > vw - 8) l = flipX != null ? flipX / z - w : vw - w - 8;
    if (t + h > vh - 8) t = Math.max(8, vh - h - 8);
    el.style.left = Math.max(8, l) + 'px';
    el.style.top = Math.max(8, t) + 'px';
  }
  function wireCtx(el, items, root) {
    el._items = items;
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-ci]');
      if (!b || b.disabled) return;
      const it = items[b.dataset.ci];
      if (it.sub) { openSubCtx(b, it.sub); ctxSub?.querySelector('button:not([disabled])')?.focus(); return; }
      closeCtx();
      it.run?.();
    });
    el.addEventListener('pointerover', (e) => {
      const b = e.target.closest('[data-ci]');
      if (!b || b.disabled) return;
      b.focus({ preventScroll: true });
      if (!root) return;
      const it = items[b.dataset.ci];
      if (it.sub) { if (ctxSub?._from !== b) openSubCtx(b, it.sub); } else if (ctxSub) { ctxSub.remove(); ctxSub = null; }
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
  }
  function openSubCtx(btn, items) {
    ctxSub?.remove();
    const el = document.createElement('div');
    el.className = 'ctx sub';
    el.setAttribute('role', 'menu');
    el.innerHTML = ctxHtml(items);
    document.body.appendChild(el);
    ctxSub = el; el._from = btn;
    const r = btn.getBoundingClientRect();
    placeCtx(el, r.right + 2, r.top - 6, r.left - 2);
    wireCtx(el, items, false);
  }
  function openCtx(items, x, y, { anchor = null, keyboard = false } = {}) {
    closeCtx();
    if (!items?.length) return;
    const el = document.createElement('div');
    el.className = 'ctx';
    el.setAttribute('role', 'menu');
    el.tabIndex = -1;
    el.innerHTML = ctxHtml(items);
    document.body.appendChild(el);
    ctxEl = el;
    placeCtx(el, x, y);
    wireCtx(el, items, true);
    anchor?.classList.add('ctxOn');
    (keyboard ? el.querySelector('button:not([disabled])') : el)?.focus({ preventScroll: true });
  }
  document.addEventListener('pointerdown', (e) => { if (ctxEl && !e.target.closest('.ctx')) closeCtx(); }, true);
  document.addEventListener('wheel', (e) => { if (ctxEl && !e.target.closest('.ctx')) closeCtx(); }, { passive: true });
  window.addEventListener('resize', () => closeCtx());
  window.addEventListener('blur', () => closeCtx());
  document.addEventListener('keydown', (e) => {
    if (!ctxEl) return;
    e.stopPropagation();
    const cur = ctxSub && ctxSub.contains(document.activeElement) ? ctxSub : ctxEl;
    const btns = [...cur.querySelectorAll('button:not([disabled])')];
    const i = btns.indexOf(document.activeElement);
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      if (cur === ctxSub) { const from = ctxSub._from; ctxSub.remove(); ctxSub = null; from.focus(); } else closeCtx();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = btns.length, down = e.key === 'ArrowDown';
      btns[i < 0 ? (down ? 0 : n - 1) : (i + (down ? 1 : -1) + n) % n]?.focus();
    } else if (e.key === 'ArrowRight') {
      const it = cur._items?.[document.activeElement?.dataset?.ci];
      if (it?.sub && cur === ctxEl) { e.preventDefault(); openSubCtx(document.activeElement, it.sub); ctxSub.querySelector('button:not([disabled])')?.focus(); }
    } else if (e.key === 'ArrowLeft' && cur === ctxSub) {
      e.preventDefault(); const from = ctxSub._from; ctxSub.remove(); ctxSub = null; from.focus();
    }
  }, true);

  // Le voci per ogni cosa che si può cliccare col destro.
  function taskItems(t) {
    if (!t) return null;
    const items = [{ label: 'Apri', icon: 'notes', run: () => openTask(S.task(t.id)) }];
    if (readOnly(t.project_id)) return items;
    const pr = [[1, 'Alta'], [2, 'Media'], [3, 'Bassa'], [0, 'Nessuna']].map(([n, l]) => ({ label: l, icon: 'flag', checked: (t.priority || 0) === n, run: () => setFields(t, { priority: n }, `Priorità ${l.toLowerCase()}: ${t.title}`) }));
    const box = S.inbox(), nowhere = box ? box.name : noProjectName('Senza progetto');
    const move = [{ label: nowhere, icon: 'inbox', checked: (t.project_id || null) === (box?.id || null), run: () => setFields(t, { project_id: box?.id || null }, `${nowhere}: ${t.title}`) },
      ...projTree().filter((x) => !readOnly(x.p.id)).map((x) => ({ label: x.p.name, dot: x.p.color, indent: x.depth, checked: x.p.id === t.project_id, run: () => setFields(t, { project_id: x.p.id }, `In ${x.p.name}: ${t.title}`) }))];
    return tidy([...items,
      { label: t.status === 'done' ? 'Segna da fare' : 'Segna come fatto', icon: 'check', run: () => toggle(t.id) },
      { sep: 1 },
      ...(t.status === 'done' ? [] : [
        ...(t.due_date === M.today() ? [] : [{ label: 'Per oggi', icon: 'sun', run: () => quickDate(t.id, 'today') }]),
        { label: 'Rimanda a domani', icon: 'later', run: () => quickDate(t.id, 'tomorrow') },
        { label: 'Rimanda a lunedì', icon: 'later', run: () => setFields(t, { due_date: nextMonday() }, `Rimandato a lunedì: ${t.title}`) },
        ...(t.due_date ? [{ label: 'Togli la data', icon: 'cal', run: () => setFields(t, { due_date: null, due_time: null }, `Senza data: ${t.title}`) }] : []),
        { sep: 1 },
        { label: 'Priorità', icon: 'flag', sub: pr }]),
      ...(isSub(t) ? [] : [{ label: 'Sposta in', icon: 'folder', sub: move }]),
      { sep: 1 },
      { label: 'Seleziona', icon: 'subs', run: () => pick(t.id, true) },
      { label: 'Elimina', icon: 'trash', danger: true, run: () => deleteWithUndo(t.id) }]);
  }
  function eventItems(ev, day) {
    if (!ev) return null;
    const items = [{ label: 'Apri', icon: 'cal', run: () => openEvent(S.event(ev.id), {}, day) }];
    if (ev.project_id && readOnly(ev.project_id)) return items;
    const del = () => { S.deleteEvent(ev.id); toast(`Evento eliminato: ${ev.title || 'Evento'}`, 'Annulla', () => S.saveEvent({ id: ev.id, deleted: 0 })); };
    // Di un calendario in sola lettura non si toglie niente; di una riunione di altri, tutta.
    const lock = S.eventLock(ev);
    if (lock === 'readonly') return items;
    if (M.isRepeat(ev.repeat) && day && !lock) {
      const skip = () => { const old = ev.skip || null; S.saveEvent({ id: ev.id, skip: M.addSkip(old, day) }); toast(`Tolto ${relDate(day).toLowerCase()}: ${ev.title || 'Evento'}`, 'Annulla', () => S.saveEvent({ id: ev.id, skip: old })); };
      return [...items, { sep: 1 }, { label: `Togli solo ${relDate(day).toLowerCase()}`, icon: 'close', run: skip }, { label: 'Elimina tutta la serie', icon: 'trash', danger: true, run: del }];
    }
    return [...items, { sep: 1 }, { label: 'Elimina', icon: 'trash', danger: true, run: del }];
  }
  function alarmItems(a, day) {
    if (!a) return null;
    return [
      { label: 'Modifica', icon: 'alarm', run: () => openAlarm(S.alarm(a.id), {}, day) },
      { label: a.enabled ? 'Spegni' : 'Accendi', icon: 'bell', run: () => { S.saveAlarm({ id: a.id, enabled: !a.enabled }); toast(`Sveglia delle ${a.time} ${a.enabled ? 'spenta' : 'accesa'}`); } },
      ...(a.days && day && day >= M.today() ? [{ label: `Salta ${relDate(day).toLowerCase()}`, icon: 'later', run: () => { const old = a.skip || null; S.saveAlarm({ id: a.id, skip: M.addSkip(old, day) }); toast(`Sveglia delle ${a.time} tolta ${relDate(day).toLowerCase()}`, 'Annulla', () => S.saveAlarm({ id: a.id, skip: old })); } }] : []),
      { sep: 1 },
      { label: 'Elimina', icon: 'trash', danger: true, run: () => { S.deleteAlarm(a.id); toast(`Sveglia delle ${a.time} eliminata`, 'Annulla', () => S.saveAlarm({ id: a.id, deleted: 0 })); } },
    ];
  }
  // Colonna del Kanban o intestazione di una sezione nell'Elenco (NO_SEC: «Senza sezione»).
  function columnItems(cid) {
    const p = S.project(ui.project);
    if (!p || readOnly(p.id)) return null;
    const c = cid === NO_SEC ? null : secOf(p.id, cid);
    if (cid !== NO_SEC && !c) return null;
    return tidy([
      { label: c ? `Nuovo task in «${c.name}»` : 'Nuovo task', icon: 'plus', run: () => openTask(null, { status: (c && c.config.rules.status !== 'done' && c.config.rules.status) || 'todo', section: c ? c.id : null }) },
      { sep: 1 },
      ...(c ? sectionItems(p.id, c.id) : [{ label: 'Aggiungi sezione', icon: 'plus', run: () => addColumn(p.id) }]),
      { sep: 1 },
      ...(projectItems(p.id) || []).filter((it) => ['edit', 'fav', 'share'].includes(it.key)),
    ]);
  }
  function dayItems(day) {
    const d = M.parseYmd(day);
    return [
      { label: 'Nuovo task', icon: 'plus', run: () => openTask(null, { due_date: day }) },
      { label: 'Nuovo evento', icon: 'cal', run: () => openEvent(null, { start_date: day, end_date: day }) },
      { sep: 1 },
      { label: `Vai a ${longDate(day)}`, icon: 'right', run: () => go('prossimi', { sel: day, month: { y: d.getFullYear(), m: d.getMonth() } }) },
    ];
  }
  const generalItems = () => [
    { label: 'Nuovo task', icon: 'plus', hint: 'N', run: () => openTask(null, composeDefaults()) },
    { label: 'Nuovo evento', icon: 'cal', hint: 'E', run: () => openEvent(null, { start_date: composeDefaults().due_date || M.today() }) },
    { label: 'Nuova sveglia', icon: 'alarm', run: () => openAlarm(null) },
    { label: 'Nuovo progetto', icon: 'folder', run: () => openProjectForm(null) },
    { sep: 1 },
    { label: 'Cerca', icon: 'search', hint: '/', run: () => toggleSearch() },
    { label: 'Barra comandi', icon: 'bolt', hint: 'Ctrl K', run: openCmd },
  ];
  function ctxFor(el) {
    const q = (s) => el.closest(s);
    let x;
    if ((x = q('[data-pmore], .prow[data-prow], .railItem.proj[data-proj], [data-proj]'))) {
      const id = x.dataset.pmore || x.dataset.prow || x.dataset.proj;
      if (id && id !== 'none') return { items: projectItems(id), anchor: x.closest('.prow, .railItem') || x };
    }
    if ((x = q('[data-gbar], [data-gname], [data-open], [data-toggle], [data-drag]'))) {
      const t = S.task(x.dataset.gbar || x.dataset.gname || x.dataset.open || x.dataset.toggle || x.dataset.drag);
      return { items: taskItems(t), anchor: x.closest('.row, .card') || x };
    }
    if ((x = q('[data-open-ev]'))) return { items: eventItems(S.event(x.dataset.openEv), x.dataset.evDay || null), anchor: x };
    if ((x = q('[data-open-alarm]'))) return { items: alarmItems(S.alarm(x.dataset.openAlarm), x.dataset.alDay || null), anchor: x };
    if (ui.tab === 'progetto' && (x = q('.psec > .secHead'))) return { items: columnItems(x.closest('.psec').dataset.sec), anchor: x };
    if (ui.tab === 'progetto' && (x = q('.board .col[data-drop]'))) return { items: columnItems(x.dataset.drop.split(':')[1]), anchor: x };
    if ((x = q('[data-new-date], [data-goday], [data-day], [data-drop^="date:2"]'))) {
      const day = x.dataset.newDate || x.dataset.goday || x.dataset.day || x.dataset.drop.slice(5);
      if (/^\d{4}-\d\d-\d\d$/.test(day)) return { items: dayItems(day), anchor: x.closest('.cpCell') || x };
    }
    if (ui.tab === 'progetto' && S.project(ui.project) && q('#deskHead .dsBrand, #deskPageAct, .top')) return { items: projectItems(ui.project) };
    if (q('.app')) return { items: generalItems() };
    return null;
  }
  document.addEventListener('contextmenu', (e) => {
    if (e.shiftKey || e.pointerType === 'touch' || e.pointerType === 'pen') return;
    if (e.target.closest('.ctx')) return e.preventDefault();
    if (e.target.closest('input, textarea, select, [contenteditable], a[href], dialog, #intro') || modalOpen() || pd.on || drag.active) return;
    const m = ctxFor(e.target);
    if (!m || !m.items?.length) return;
    e.preventDefault();
    let x = e.clientX, y = e.clientY;
    const kb = !x && !y;
    if (kb) { const r = (m.anchor || e.target).getBoundingClientRect(); x = r.left + 8; y = r.bottom; }
    openCtx(m.items, x, y, { anchor: m.anchor, keyboard: kb });
  });


  // Chiavi API personali: il token si vede una volta sola; «lettura» fa solo
  // GET. Valgono solo per /api/v1 e con gli stessi permessi dell'utente.
  async function openApiKeys() {
    const body = $('#sideBody');
    body.oninput = null; body.onchange = null;
    const when = (ms) => (ms ? relDate(M.ymd(new Date(ms))).toLowerCase() : 'mai');
    const draw = async (keys, token) => {
      if (!keys) { try { keys = (await S.api('/api/keys')).keys; } catch (err) { if (here()) body.innerHTML = head('Chiavi API', openIntegrations) + `<p class="hint warn">${esc(err.message)}</p>`; return; } }
      if (!here()) return;
      const url = (S.server()?.url || location.origin) + '/api/v1';
      body.innerHTML = head('Chiavi API', openIntegrations) + `<div class="setList">
        ${token ? `<p class="hint">Chiave creata. Copiala ora: non si potrà rivedere.</p><div class="projRow"><input class="inp" readonly id="keyTok" value="${esc(token)}"><button type="button" class="btn sm" data-kcopy="1">Copia</button></div>` : ''}
        ${keys.map((k) => `<div class="setRow"><div class="txt"><b>${esc(k.name)}</b><small>${k.scope === 'write' ? 'Lettura e scrittura' : 'Sola lettura'} · usata ${esc(when(k.last_used))}${k.expires_at ? ' · scade ' + esc(when(k.expires_at)) : ''}</small></div><button class="btn sm danger" data-kdel="${k.id}">Revoca</button></div>`).join('') || '<p class="hint">Nessuna chiave.</p>'}
        <form class="setList" id="keyForm">
          <label class="field"><span>Nome (a cosa serve)</span><input class="inp" name="name" maxlength="80" required placeholder="Es. Script di backup"></label>
          <div class="grid2"><label class="field"><span>Permesso</span><select class="inp" name="scope"><option value="read">Sola lettura</option><option value="write">Lettura e scrittura</option></select></label>
          <label class="field"><span>Scade dopo</span><select class="inp" name="days"><option value="30">30 giorni</option><option value="90" selected>90 giorni</option><option value="365">Un anno</option><option value="0">Mai</option></select></label></div>
          <button class="btn primary sm" type="submit">Crea chiave</button></form>
        <details class="apiDoc"><summary>Come si usa</summary><pre>curl -H "Authorization: Bearer rk_…" ${esc(url)}/tasks?assignee=me

GET    /me  /projects  /labels
POST   /projects       {"name": "Trasloco", "color": "#2f6f9f", "parent_id": null, "view": "list"}
                       view: list, kanban, gantt o calendar; se manca è list
PATCH  /projects/:id   {"view": "kanban"}: la vista è la stessa per tutti
GET    /tasks?project_id=&amp;section_id=&amp;status=&amp;label=&amp;assignee=me&amp;due_before=&amp;updated_since=
                       section_id=none: i task senza sezione
                       filter=: la stessa sintassi dei filtri salvati
                       updated_since: non riporta un assegnato tolto perché uscito dal progetto
GET    /tasks/:id
POST   /tasks          {"text": "domani alle 9 chiama Mario #progetto /sezione %etichetta"}
                       oppure {"title": "…", "due_date": "2026-12-31", "section_id": "…", …}
                       senza "position" entra per data, ora e priorità
PATCH  /tasks/:id      {"priority": 1, "labels": ["urgente"], "section_id": null}
                       {"position": 2.5}: l'ordine nel progetto (più piccolo prima)
                       {"remind": "notify", "remind_offset": 30}: il tuo promemoria (none, notify, alarm)
GET    /sections?project_id=&amp;include_archived=1    GET /sections/:id
POST   /sections       {"project_id": "…", "name": "Da leggere", "collapsed": false}
PATCH  /sections/:id   {"name": "…", "position": 2, "project_id": "…", "config": {…}}
POST   /sections/:id/archive    POST /sections/:id/unarchive
DELETE /sections/:id   elimina anche i suoi task
                       collapsed: compressa per te soltanto
POST   /tasks/:id/done
DELETE /tasks/:id
GET    /tasks/:id/comments    POST {"body": "…"}</pre></details>
        <button class="btn" data-back="1">Indietro</button></div>`;
      $('#keyForm', body).addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const f = e.target;
        try { const r = await S.api('/api/keys', { body: { name: f.name.value.trim(), scope: f.scope.value, days: Number(f.days.value) } }); await draw(r.keys, r.token); $('#keyTok', body)?.select(); } catch (err) { toast(err.message); }
      }));
    };
    body.onclick = async (e) => {
      if (e.target.closest('[data-back]')) return sideBack();
      if (e.target.closest('[data-kcopy]')) return copyField($('#keyTok', body), 'Chiave copiata');
      const d = e.target.closest('[data-kdel]');
      if (d && confirm('Revocare la chiave? Gli script che la usano smettono subito di funzionare.')) { try { await draw((await S.api(`/api/keys/${d.dataset.kdel}`, { method: 'DELETE' })).keys); } catch (err) { toast(err.message); } }
    };
    const here = sideHere();
    body.innerHTML = head('Chiavi API', openIntegrations) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }

  // Modelli di progetto: quelli pronti, i miei e quelli che altri hanno reso
  // visibili a tutti. Si sceglie nome, giorno di partenza e (facoltativo) dove
  // metterlo; le date dei task si spostano di conseguenza.
  const T = window.RaptorTemplates;
  async function openTemplates(back = null) {
    const body = $('#sideBody');
    body.oninput = null;
    let saved = [], pick = null, err = '', from = S.link();
    const all = () => [...T.BUILTIN.map((t) => ({ key: 'b:' + t.id, data: T.clean(t), kind: 'Pronto' })),
      ...S.localTemplates().map((t) => ({ key: 'l:' + t.id, id: t.id, data: t.data, mine: true, local: true, kind: 'Solo su questo telefono' + (t.error ? ' · ' + t.error : '') })),
      ...saved.map((t) => ({ key: 's:' + t.id, id: t.id, data: t.data, mine: t.mine, kind: t.mine ? (t.shared ? 'Tuo, visibile a tutti' : 'Tuo') : `Di ${t.by || 'un collega'}` }))];
    const draw = () => {
      const sel = all().find((x) => x.key === pick);
      // Dal modello scelto si torna all'elenco dei modelli.
      const projects = projTree(), chosen = $('#tplSource', body)?.project.value;
      const source = projects.length ? `<form id="tplSource">
          <label class="field"><span>Progetto da salvare come modello</span><select class="inp" name="project" required>${projects.map(({ p, path }) => `<option value="${esc(p.id)}" ${p.id === chosen ? 'selected' : ''}>${esc(path)}</option>`).join('')}</select></label>
          <div class="btns"><button class="btn primary" type="submit">Crea un modello</button></div>
        </form>` : '<p class="hint">Per creare un modello, crea prima un progetto.</p>';
      body.innerHTML = head(sel ? 'Nuovo da un modello' : 'Modelli', sel ? () => { pick = null; draw(); } : back) + `<div class="setList">
        ${err ? `<p class="hint warn">${esc(err)}</p>` : ''}
        ${sel ? '' : source}
        ${sel ? `<form class="tplForm" id="tplForm">
          <div class="tplHead"><i class="pdot big" style="background:${esc(sel.data.color)}"></i><b>${esc(sel.data.name)}</b></div>
          <p class="hint">${sel.data.tasks.length} task${sel.data.sections.length ? `, ${sel.data.sections.length} sezioni` : ''}. ${sel.data.tasks.slice(0, 4).map((x) => esc(x.title)).join(' · ')}${sel.data.tasks.length > 4 ? '…' : ''}</p>
          <label class="field"><span>Nome del progetto</span><input class="inp" name="name" maxlength="120" value="${esc(sel.data.name)}" required></label>
          <label class="field"><span>Si parte il</span><input class="inp" name="start" type="date" value="${M.today()}" required></label>
          <label class="field"><span>Dentro a</span><select class="inp" name="parent"><option value="">In cima</option>${projects.filter((x) => x.depth < 4 && !readOnly(x.p.id)).map((x) => `<option value="${esc(x.p.id)}">${esc(x.path)}</option>`).join('')}</select></label>
          <div class="btns"><button type="button" class="btn" data-tback="1">Indietro</button><button class="btn primary" type="submit">Crea il progetto</button></div>
        </form>` : all().map((x) => `<div class="setRow tplRow"><button type="button" class="txt grow" data-tpick="${esc(x.key)}"><b><i class="pdot" style="background:${esc(x.data.color)}"></i>${esc(x.data.name)}</b><small>${esc(x.kind)} · ${x.data.tasks.length} task${x.data.description ? ' · ' + esc(x.data.description) : ''}</small></button>
          ${x.mine ? `<button class="iconBtn" data-tdel="${esc(x.id)}" ${x.local ? 'data-template-local' : ''} aria-label="Elimina il modello ${esc(x.data.name)}">${ic('close')}</button>` : ''}</div>`).join('')}
        ${sel ? '' : `<button class="btn" data-back="1">${back ? 'Indietro' : 'Chiudi'}</button>`}
      </div>`;
      $('#tplSource', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const button = e.submitter || $('button', e.target);
        button.disabled = true;
        try {
          if (await saveAsTemplate(e.target.project.value) && here()) await refresh();
        } finally { button.disabled = false; }
      });
      $('#tplForm', body)?.addEventListener('submit', (e) => {
        e.preventDefault();
        const f = e.target;
        const r = T.instantiate(sel.data, { name: f.name.value, start: f.start.value || M.today(), uuid: M.uuid, parentId: f.parent.value || null });
        if (!r) return toast('Modello non valido');
        const p = S.saveProject(r.project);
        for (const x of r.sections) S.saveSection(x);
        for (const t of r.tasks) S.saveTask(t);
        side.close();
        toast(`Creato «${p.name}» con ${r.tasks.filter((t) => !t.parent_id).length} task`);
        go('progetto', { project: p.id });
      });
    };
    body.onchange = null;
    body.onclick = async (e) => {
      if (e.target.closest('[data-back], [data-tback]')) return sideBack();
      const pk = e.target.closest('[data-tpick]');
      if (pk) { pick = pk.dataset.tpick; return draw(); }
      const dl = e.target.closest('[data-tdel]');
      if (dl && confirm('Eliminare questo modello? I progetti già creati restano.')) {
        dl.disabled = true;
        try {
          if (dl.hasAttribute('data-template-local')) await S.deleteLocalTemplate(dl.dataset.tdel);
          else {
            await S.api(`/api/templates/${encodeURIComponent(dl.dataset.tdel)}`, { method: 'DELETE' });
            await S.sendTemplates(true);
          }
          if (here()) await refresh();
        } catch (e) { toast(e.message); dl.disabled = false; }
      }
    };
    const here = sideHere();
    let request = 0;
    async function refresh() {
      const reading = S.link(), id = ++request;
      let list = [], error = '';
      if (S.hasServer()) {
        try { list = (await S.api('/api/templates')).templates; } catch (e) { error = e.message; }
      }
      if (!here() || reading !== S.link() || id !== request) return;
      saved = list; err = error;
      if (!pick) draw();
    }
    draw();
    if (!side.open) side.showModal();
    let local = JSON.stringify(S.localTemplates());
    const off = S.onChange(() => {
      if (!here()) { off(); return; }
      const next = JSON.stringify(S.localTemplates());
      if (from === S.link() && local === next) return;
      local = next;
      if (from !== S.link()) { from = S.link(); saved = []; err = ''; pick = null; draw(); }
      refresh();
    });
    side.addEventListener('close', off, { once: true });
    await S.sendTemplates(true);
    if (here()) await refresh();
  }
  async function saveAsTemplate(pid) {
    const p = S.project(pid);
    if (!p) return false;
    const name = prompt('Nome del modello', p.name);
    if (!name || !name.trim()) return false;
    const from = S.link(), connected = S.hasServer();
    const shared = connected && confirm('Renderlo visibile a tutti gli utenti di questo Raptor?\n\nOK: a tutti · Annulla: solo a te');
    const fam = S.tasks().filter((t) => t.project_id === pid);
    const data = T.fromProject(p, fam, M.today(), name.trim(), S.sections(pid));
    try {
      if (connected) {
        await S.syncAll();
        if (S.link() !== from) throw new Error('Il server è stato scollegato');
        await S.api('/api/templates', { body: { data, shared } });
      } else S.saveLocalTemplate(data);
      toast(`Modello «${data.name}» salvato: ${data.tasks.length} task`);
      return true;
    } catch (err) { toast(err.message); return false; }
  }

  // Condividi un progetto (come Vikunja): con persone o team dello stesso
  // server, ognuno con sola lettura, lettura e scrittura o admin. Il
  // proprietario e gli admin gestiscono; chi è stato aggiunto di persona può
  // lasciarlo. Di ognuno si dice da dove viene il permesso che vale.
  const HOOK_EV = { 'task.created': 'Task creato', 'task.updated': 'Task modificato', 'task.done': 'Task fatto', 'task.deleted': 'Task eliminato', 'comment.created': 'Nuovo commento' };
  async function openShare(pid, tab = 'people') {
    const body = $('#sideBody');
    const p = S.project(pid);
    if (!p) return;
    body.onchange = null; body.oninput = null;
    let enc, info;
    const draw = async () => {
      let users = [], teams = [], links = [], hooks = [];
      try {
        // Prima dell'invio l'id può ancora cambiare; dopo, il progetto è sul server.
        await S.syncAll();
        enc = encodeURIComponent(p.id);
        info = await S.api(`/api/projects/${enc}/members`);
        if (!info.canManage && tab !== 'people') tab = 'people';
        if (info.canManage) {
          if (tab === 'people') [users, teams] = await Promise.all([S.api('/api/users').then((r) => r.users), S.api('/api/teams').then((r) => r.teams)]);
          if (tab === 'links') links = (await S.api(`/api/projects/${enc}/links`)).links;
          if (tab === 'hooks') hooks = (await S.api(`/api/projects/${enc}/webhooks`)).webhooks;
        }
      } catch (err) { if (here()) body.innerHTML = projSheetHead(p, tab) + `<p class="hint warn">${esc(err.message)}</p>`; return; }
      if (!here()) return;
      const inside = new Set([info.owner.id, ...info.members.map((m) => m.id)]);
      const tIn = new Set(info.teams.map((t) => t.id));
      const name = (u) => esc(u.display_name || u.username);
      const me = S.me() || ui.user?.id;
      const via = (info.people || []).filter((u) => !inside.has(u.id)), mine = info.people?.find((u) => u.id === me)?.from || [];
      // Il permesso che vale è il primo; con di persona non c'è altro da dire.
      const rights = (x) => esc(ROLE_LABEL[x.role] + (x.direct ? '' : ' ' + accessFrom(x)));
      const memberRight = (m) => {
        const top = info.people?.find((u) => u.id === m.id)?.from[0] || { role: m.role, direct: 1 };
        return !info.canManage ? ' · ' + rights(top) : top.direct ? '' : ' · vale ' + rights(top);
      };
      const people = () => `<p class="hint spieg">Sola lettura: vede task ed eventi. Lettura e scrittura: li aggiunge, modifica e assegna. Admin: in più gestisce chi è nel progetto, lo rinomina e lo archivia.</p>
        <div class="setRow"><div class="txt"><b>${name(info.owner)}</b><small>${esc(info.owner.username)} · proprietario</small></div></div>
        ${info.members.map((m) => `<div class="setRow shareRow"><div class="txt"><b>${name(m)}</b><small>${esc(m.username)}${memberRight(m)}</small></div>
          ${info.canManage ? roleSelect(m.role, `data-mrole="${m.id}" aria-label="Permesso di ${name(m)}"`) : ''}
          ${info.canManage ? `<button class="btn sm danger" data-unshare="${m.id}">${m.id === me ? 'Lascia' : 'Togli'}</button>` : m.id === me ? `<button class="btn sm danger" data-unshare="${m.id}">Lascia</button>` : ''}</div>`).join('')}
        ${info.teams.map((t) => `<div class="setRow shareRow"><div class="txt"><b>${ic('people')} ${esc(t.name)}</b><small>Team · ${t.size} ${t.size === 1 ? 'persona' : 'persone'}${info.canManage ? '' : ' · ' + esc(ROLE_LABEL[t.role])}</small></div>
          ${info.canManage ? roleSelect(t.role, `data-trole="${t.id}" aria-label="Permesso del team ${esc(t.name)}"`) + `<button class="btn sm danger" data-unteam="${t.id}">Togli</button>` : ''}</div>`).join('')}
        ${via.map((u) => `<div class="setRow shareRow"><div class="txt"><b>${esc(u.name)}</b><small>${esc(u.username)} · ${rights(u.from[0])}</small></div></div>`).join('')}
        ${mine.length && !mine.some((x) => x.direct || x.role === 'owner') ? `<p class="hint">Vedi questo progetto ${esc(otherAccess(info.people, me))}: per lasciarlo devi uscire da lì.</p>` : ''}
        ${info.canManage ? `<form class="projRow shareRow" id="shareForm"><label class="sr" for="shareUser">Persona o team</label>
          <select class="inp" id="shareUser" required><option value="">Aggiungi una persona o un team…</option>
            ${users.filter((u) => !inside.has(u.id)).map((u) => `<option value="u:${esc(u.username)}">${name(u)} (${esc(u.username)})</option>`).join('')}
            ${teams.filter((t) => !tIn.has(t.id)).map((t) => `<option value="t:${t.id}">Team ${esc(t.name)} (${t.size})</option>`).join('')}</select>
          ${roleSelect('write', 'id="shareRole" aria-label="Permesso"')}
          <button class="btn primary sm" type="submit">Aggiungi</button></form>` : ''}`;
      const linksHtml = () => `<p class="hint spieg">Per chi non ha un utente (cliente, fornitore): vede i task e gli eventi del progetto; con «lettura e scrittura» aggiunge task, li segna fatti e commenta. Chi apre il link compare col suo nome nello storico.</p>
          ${links.map((l) => `<div class="setRow shareRow"><div class="txt"><b>${esc(l.name)}</b><small>${l.role === 'write' ? 'Lettura e scrittura' : 'Sola lettura'}${l.password ? ' · con password' : ''}${l.expires_at ? ' · scade ' + esc(relDate(M.ymd(new Date(l.expires_at))).toLowerCase()) : ''}${l.created_by ? ' · di ' + esc(l.created_by) : ''}</small></div>
            <button class="btn sm danger" data-unlink="${esc(l.id)}">Revoca</button></div>`).join('')}
          <form class="setList" id="linkForm">
            <div class="grid2"><label class="field"><span>Nome (es. Cliente Rossi)</span><input class="inp" name="name" maxlength="60" required></label>
            <label class="field"><span>Permesso</span><select class="inp" name="role"><option value="read">Sola lettura</option><option value="write">Lettura e scrittura</option></select></label></div>
            <div class="grid2"><label class="field"><span>Password (facoltativa, min 8)</span><input class="inp" name="password" type="password" minlength="8" autocomplete="new-password"></label>
            <label class="field"><span>Scade dopo</span><select class="inp" name="days"><option value="0">Mai</option><option value="7">7 giorni</option><option value="30" selected>30 giorni</option><option value="90">90 giorni</option></select></label></div>
            <button class="btn sm" type="submit">Crea link</button><div id="linkOut"></div></form>`;
      const hooksHtml = () => `<p class="hint spieg">Raptor chiama un indirizzo (n8n, Zapier, un tuo script) quando succede qualcosa in questo progetto o nei sottoprogetti. Ogni chiamata è firmata: intestazione X-Raptor-Signature, HMAC-SHA256 del corpo con il segreto.</p>
          ${hooks.map((h) => `<div class="setRow shareRow"><div class="txt"><b class="hookUrl">${esc(h.url)}</b><small>${h.events.map((x) => esc(HOOK_EV[x] || x)).join(', ')}${h.last_status ? ' · ultima: ' + esc(h.last_status) : ''}${!h.active ? ' · <span class="warn">spento' + (h.failures >= 10 ? ' dopo 10 errori' : '') + '</span>' : ''}</small></div>
            <button class="btn sm" data-hping="${h.id}">Prova</button><button class="btn sm" data-hon="${h.id}" data-v="${h.active ? 0 : 1}">${h.active ? 'Spegni' : 'Accendi'}</button><button class="btn sm danger" data-hdel="${h.id}">Togli</button></div>`).join('')}
          <form class="setList" id="hookForm">
            <label class="field"><span>Indirizzo</span><input class="inp" name="url" type="url" maxlength="500" placeholder="https://…" required></label>
            <div class="chips wrap">${Object.entries(HOOK_EV).map(([k, l]) => `<label class="chkRow inline"><input type="checkbox" name="ev" value="${k}" ${k === 'task.created' || k === 'task.done' ? 'checked' : ''}> ${l}</label>`).join('')}</div>
            <button class="btn sm" type="submit">Aggiungi webhook</button><div id="hookOut"></div></form>`;
      body.innerHTML = projSheetHead(p, tab) + `<div class="setList">${tab === 'links' ? linksHtml() : tab === 'hooks' ? hooksHtml() : people()}</div>`;
      $('#hookForm', body)?.addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          const r = await S.api(`/api/projects/${enc}/webhooks`, { body: { url: f.url.value.trim(), events: [...f.querySelectorAll('[name=ev]:checked')].map((x) => x.value) } });
          await draw();
          if (!here()) return;
          $('#hookOut', body).innerHTML = `<p class="hint">Segreto per verificare la firma. Copialo ora: non si potrà rivedere.</p><input class="inp" readonly id="hookSecret" value="${esc(r.secret)}">`;
          $('#hookSecret', body).select();
        } catch (err) { toast(err.message); }
      }));
      $('#linkForm', body)?.addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          const r = await S.api(`/api/projects/${enc}/links`, { body: { name: f.name.value.trim(), role: f.role.value, password: f.password.value, days: Number(f.days.value) } });
          await draw();
          if (!here()) return;
          $('#linkOut', body).innerHTML = `<p class="hint">Link creato. Copialo ora: per sicurezza non si potrà rivedere.</p><input class="inp" readonly id="linkUrl" value="${esc(r.url)}"><button type="button" class="btn sm" data-copylink="1">Copia</button>`;
          $('#linkUrl', body).select();
        } catch (err) { toast(err.message); }
      }));
      $('#shareForm', body)?.addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const v = $('#shareUser', body).value, role = $('#shareRole', body).value;
        if (!v) return;
        try {
          if (v.startsWith('t:')) await S.api(`/api/projects/${enc}/teams`, { body: { teamId: Number(v.slice(2)), role } });
          else await S.api(`/api/projects/${enc}/members`, { body: { username: v.slice(2), role } });
          toast('Progetto condiviso'); await draw();
        } catch (err) { toast(err.message); }
      }));
    };
    // Un permesso cambiato può far valere quello di un team o del padre: si riscrive, tenendo il fuoco.
    const redraw = async (sel) => { await draw(); if (here()) $(sel, body)?.focus(); };
    body.onchange = async (e) => {
      const m = e.target.closest('[data-mrole]'), t = e.target.closest('[data-trole]');
      try {
        if (m) { await S.api(`/api/projects/${enc}/members/${m.dataset.mrole}`, { method: 'PATCH', body: { role: m.value } }); toast('Permesso cambiato'); await redraw(`[data-mrole="${m.dataset.mrole}"]`); }
        if (t) { await S.api(`/api/projects/${enc}/teams`, { body: { teamId: Number(t.dataset.trole), role: t.value } }); toast('Permesso cambiato'); await redraw(`[data-trole="${t.dataset.trole}"]`); }
      } catch (err) { toast(err.message); await draw(); }
    };
    body.onclick = async (e) => {
      const pt = e.target.closest('[data-ptab]');
      if (pt) { if (pt.dataset.ptab === 'general') return openProjectForm(p.id); tab = pt.dataset.ptab; return draw(); }
      if (e.target.closest('[data-copylink]')) return copyField($('#linkUrl', body), 'Link copiato');
      const hp = e.target.closest('[data-hping]'), ho = e.target.closest('[data-hon]'), hd = e.target.closest('[data-hdel]');
      try {
        if (hp) { const r = await S.api(`/api/projects/${enc}/webhooks/${hp.dataset.hping}/ping`, { body: {} }); toast(r.ok ? `Risposto: ${r.status}` : `Non riuscito: ${r.status}`); await draw(); return; }
        if (ho) { await S.api(`/api/projects/${enc}/webhooks/${ho.dataset.hon}`, { method: 'PATCH', body: { active: ho.dataset.v === '1' } }); await draw(); return; }
        if (hd) { if (confirm('Togliere il webhook?')) { await S.api(`/api/projects/${enc}/webhooks/${hd.dataset.hdel}`, { method: 'DELETE' }); await draw(); } return; }
      } catch (err) { toast(err.message); return; }
      const ul = e.target.closest('[data-unlink]');
      if (ul) { if (confirm('Revocare il link? Chi lo usa non vedrà più il progetto.')) { try { await S.api(`/api/projects/${enc}/links/${ul.dataset.unlink}`, { method: 'DELETE' }); await draw(); } catch (err) { toast(err.message); } } return; }
      const tm = e.target.closest('[data-unteam]');
      if (tm) { try { await S.api(`/api/projects/${enc}/teams/${tm.dataset.unteam}`, { method: 'DELETE' }); await draw(); } catch (err) { toast(err.message); } return; }
      const u = e.target.closest('[data-unshare]');
      if (!u) return;
      if (Number(u.dataset.unshare) === (S.me() || ui.user?.id)) return leaveProject(p.id, info.people);
      try { await S.api(`/api/projects/${enc}/members/${u.dataset.unshare}`, { method: 'DELETE' }); await draw(); } catch (err) { toast(err.message); }
    };
    const here = sideHere();
    body.innerHTML = projSheetHead(p, tab) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }

  // Notifiche via email (indirizzo confermato con un link) e calendari:
  // cosa mandare per mail, e se il link .ics e i calendari esterni mostrano
  // anche i task assegnati a te e gli eventi dei progetti condivisi.
  async function openNotifyMail() {
    const body = $('#sideBody');
    body.onchange = null; body.oninput = null;
    const draw = async (p) => {
      if (!p) { try { p = await S.api('/api/me/notify'); } catch (err) { if (here()) body.innerHTML = head('Notifiche via email e calendari', openNotices) + `<p class="hint warn">${esc(err.message)}</p>`; return; } }
      if (!here()) return;
      const chk = (k, l, d) => `<label class="chkRow"><input type="checkbox" data-pref="${k}" ${p[k] ? 'checked' : ''} ${p.email ? '' : 'disabled'}> <span><b>${l}</b><br><small>${d}</small></span></label>`;
      body.innerHTML = head('Notifiche via email e calendari', openNotices) + `<div class="setList">
        ${!p.smtp ? `<p class="hint warn">La mail non è configurata sul server. ${ui.user?.isAdmin ? 'Compila SMTP_HOST e SMTP_FROM nel file .env e riavvia.' : "Chiedi all'amministratore."}</p>` : ''}
        ${p.email ? `<div class="setRow"><div class="txt"><b>${esc(p.email)}</b><small>Indirizzo confermato</small></div><button class="btn sm" data-mailoff="1">Togli</button></div>` : ''}
        ${p.pending ? `<p class="hint">Ti ho mandato un link di conferma a <b>${esc(p.pending)}</b> (vale 24 ore).</p>` : ''}
        ${p.smtp ? `<form class="projRow" id="mailForm"><label class="sr" for="mailAddr">Indirizzo</label><input class="inp" id="mailAddr" type="email" maxlength="200" placeholder="${p.email ? 'Cambia indirizzo' : 'Il tuo indirizzo email'}" required autocomplete="email"><button class="btn primary sm" type="submit">Conferma</button></form>` : ''}
        <b>Mandami una mail quando</b>
        ${chk('assign', 'Mi assegnano un task', 'Chi e quale task.')}
        ${chk('comment', 'Commentano un mio task', 'I task che ho creato o che mi sono assegnati.')}
        ${chk('mention', 'Mi citano con @nome', 'In un commento, anche su task non miei.')}
        ${chk('reminder', 'Scatta un promemoria', 'Oltre alla notifica sul telefono o nel browser.')}
        <b>Ogni mattina</b>
        ${chk('digest', 'Riepilogo della giornata', 'Una mail con i task in ritardo, quelli di oggi (anche assegnati a te) e gli eventi. Se non c\'è nulla, non arriva.')}
        <h3 class="setGroup">Calendari</h3>
        <label class="chkRow"><input type="checkbox" data-pref="calShared" ${p.calShared ? 'checked' : ''}> <span><b>Mostra anche quelli degli altri</b><br><small>Nel link .ics e nei calendari collegati (Outlook, Google, CalDAV): i task assegnati a te e gli eventi dei progetti condivisi. Lì restano in sola lettura: si modificano in Raptor.</small></span></label>
        <button class="btn" data-back="1">Indietro</button></div>`;
      $('#mailForm', body)?.addEventListener('submit', once(async (e) => {
        e.preventDefault();
        try { draw(await S.api('/api/me/email', { body: { email: $('#mailAddr', body).value.trim() } })); toast('Link di conferma inviato'); } catch (err) { toast(err.message); }
      }));
    };
    body.onchange = async (e) => {
      const k = e.target.dataset?.pref;
      if (!k) return;
      try { await draw(await S.api('/api/me/notify', { method: 'PUT', body: { [k]: e.target.checked } })); } catch (err) { toast(err.message); }
    };
    body.onclick = async (e) => {
      if (e.target.closest('[data-back]')) return sideBack();
      if (e.target.closest('[data-mailoff]')) { try { await draw(await S.api('/api/me/email', { method: 'DELETE' })); } catch (err) { toast(err.message); } }
    };
    const here = sideHere();
    body.innerHTML = head('Notifiche via email e calendari', openNotices) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }

  // Profilo: nome visualizzato, nome e cognome. L'email si cambia da
  // «Notifiche via email» (serve la conferma), lo username lo cambia l'admin.
  async function openProfile() {
    const body = $('#sideBody');
    body.onchange = null; body.oninput = null; body.onclick = null;
    const u = ui.user;
    body.innerHTML = head('Profilo', openAccount) + `<form class="setList" id="profForm">
      <div class="grid2"><label class="field"><span>Nome</span><input class="inp" name="firstName" maxlength="100" autocomplete="given-name" value="${esc(u.firstName || '')}"></label>
      <label class="field"><span>Cognome</span><input class="inp" name="lastName" maxlength="100" autocomplete="family-name" value="${esc(u.lastName || '')}"></label></div>
      <label class="field"><span>Nome visualizzato</span><input class="inp" name="displayName" maxlength="100" autocomplete="nickname" value="${esc(u.displayName || '')}" placeholder="Vuoto: Nome Cognome"></label>
      <p class="hint">Utente <b>${esc(u.username)}</b>${u.email ? ` · ${esc(u.email)}` : ''}. Lo username lo cambia l'amministratore, l'email si imposta da Impostazioni › Notifiche › Notifiche via email e calendari.</p>
      <button class="btn primary" type="submit">Salva</button></form>`;
    $('#profForm', body).addEventListener('submit', once(async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        const r = await S.api('/api/me/profile', { method: 'PUT', body: { firstName: f.firstName.value, lastName: f.lastName.value, displayName: f.displayName.value } });
        ui.user = r.user; toast('Profilo salvato'); if (f.isConnected && side.open) openAccount();
      } catch (err) { toast(err.message); }
    }));
    const side = $('#sideSheet');
    if (side && !side.open) side.showModal();
  }

  // Team (come Vikunja): chiunque ne crea uno e ne è admin; gli admin del
  // team aggiungono persone. Un progetto condiviso col team lo vedono tutti
  // i membri, anche quelli che entrano dopo.
  async function openTeams() {
    const body = $('#sideBody');
    body.onchange = null; body.oninput = null;
    const draw = async () => {
      let teams;
      try { teams = (await S.api('/api/teams')).teams; } catch (err) { if (here()) body.innerHTML = head('Team', openOrganize) + `<p class="hint warn">${esc(err.message)}</p>`; return; }
      if (!here()) return;
      body.innerHTML = head('Team', openOrganize) + `<div class="setList">
        <p class="hint spieg">Un team raggruppa persone: condividi un progetto col team invece che con una persona alla volta.</p>
        ${teams.map((t) => `<div class="setRow"><div class="txt"><b>${esc(t.name)}</b><small>${t.size} ${t.size === 1 ? 'persona' : 'persone'}${t.admin ? ' · sei admin' : t.member ? '' : ' · non ne fai parte'}${t.description ? ' · ' + esc(t.description) : ''}</small></div>
          <button class="btn sm" data-team="${t.id}">Apri</button></div>`).join('') || '<p class="hint">Nessun team per ora.</p>'}
        <form class="projRow" id="newTeam"><label class="sr" for="nt">Nuovo team</label><input class="inp" id="nt" placeholder="Nome del nuovo team" maxlength="80" required><button class="btn primary sm" type="submit">Crea</button></form>
        <button class="btn" data-back="1">Indietro</button></div>`;
      $('#newTeam', body).addEventListener('submit', once(async (e) => {
        e.preventDefault();
        try { const r = await S.api('/api/teams', { body: { name: $('#nt', body).value } }); if (here()) openTeam(r.team.id); } catch (err) { toast(err.message); }
      }));
    };
    body.onclick = (e) => {
      if (e.target.closest('[data-back]')) return sideBack();
      const t = e.target.closest('[data-team]');
      if (t) openTeam(Number(t.dataset.team));
    };
    const here = sideHere();
    body.innerHTML = head('Team', openOrganize) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }
  async function openTeam(id) {
    const body = $('#sideBody');
    body.onchange = null; body.oninput = null;
    let info;
    const draw = async () => {
      let users = [];
      try {
        info = await S.api(`/api/teams/${id}`);
        if (info.team.admin) users = (await S.api('/api/users')).users;
      } catch (err) { if (here()) body.innerHTML = head('Team', openTeams) + `<p class="hint warn">${esc(err.message)}</p>`; return; }
      const t = info.team, adm = t.admin;
      const inside = new Set(info.members.map((m) => m.id));
      const me = S.me() || ui.user?.id;
      const name = (u) => esc(u.display_name || u.username);
      if (!here()) return;
      body.innerHTML = head(esc(t.name), openTeams) + `<div class="setList">
        ${adm ? `<form class="setList" id="teamEdit"><label class="field"><span>Nome</span><input class="inp" name="name" maxlength="80" required value="${esc(t.name)}"></label>
          <label class="field"><span>Descrizione</span><input class="inp" name="description" maxlength="500" value="${esc(t.description || '')}"></label>
          <button class="btn sm" type="submit">Salva</button></form>` : t.description ? `<p class="hint">${esc(t.description)}</p>` : ''}
        <b>Persone · ${info.members.length}</b>
        ${info.members.map((m) => `<div class="setRow shareRow"><div class="txt"><b>${name(m)}${m.id === me ? ' (tu)' : ''}</b><small>${esc(m.username)}${m.is_admin ? ' · admin del team' : ''}</small></div>
          ${adm ? `<button class="btn sm" data-tadmin="${m.id}" data-on="${m.is_admin ? 0 : 1}">${m.is_admin ? 'Togli admin' : 'Rendi admin'}</button>` : ''}
          ${adm || m.id === me ? `<button class="btn sm danger" data-tout="${m.id}">${m.id === me ? 'Esci' : 'Togli'}</button>` : ''}</div>`).join('')}
        ${adm ? `<form class="projRow" id="teamAdd"><label class="sr" for="tu">Persona</label><select class="inp" id="tu" required><option value="">Aggiungi una persona…</option>
          ${users.filter((u) => !inside.has(u.id)).map((u) => `<option value="${esc(u.username)}">${name(u)} (${esc(u.username)})</option>`).join('')}</select>
          <button class="btn primary sm" type="submit">Aggiungi</button></form>` : ''}
        <div class="btns"><button class="btn" data-back="1">Indietro</button>${adm ? '<button class="btn danger" data-tdel="1">Elimina team</button>' : ''}</div></div>`;
      $('#teamAdd', body)?.addEventListener('submit', once(async (e) => {
        e.preventDefault();
        try { await S.api(`/api/teams/${id}/members`, { body: { username: $('#tu', body).value } }); await draw(); } catch (err) { toast(err.message); }
      }));
      $('#teamEdit', body)?.addEventListener('submit', async (e) => {
        e.preventDefault();
        try { await S.api(`/api/teams/${id}`, { method: 'PUT', body: { name: e.target.name.value, description: e.target.description.value } }); toast('Team salvato'); await draw(); } catch (err) { toast(err.message); }
      });
    };
    body.onclick = async (e) => {
      if (e.target.closest('[data-back]')) return sideBack();
      const ad = e.target.closest('[data-tadmin]'), out = e.target.closest('[data-tout]'), del = e.target.closest('[data-tdel]');
      try {
        if (ad) { await S.api(`/api/teams/${id}/members/${ad.dataset.tadmin}`, { method: 'PATCH', body: { admin: ad.dataset.on === '1' } }); await draw(); }
        if (out) {
          const self = Number(out.dataset.tout) === (S.me() || ui.user?.id);
          if (self && !confirm(`Uscire dal team «${info.team.name}»? Perdi i progetti condivisi col team.`)) return;
          const r = await S.api(`/api/teams/${id}/members/${out.dataset.tout}`, { method: 'DELETE' });
          await S.sync();
          if (r.left) { if (here()) openTeams(); return; }
          await draw();
        }
        if (del && confirm(`Eliminare il team «${info.team.name}»? Chi era nel team perde i progetti condivisi col team.`)) {
          await S.api(`/api/teams/${id}`, { method: 'DELETE' }); await S.sync(); toast('Team eliminato'); if (here()) openTeams();
        }
      } catch (err) { toast(err.message); }
    };
    const here = sideHere();
    body.innerHTML = head('Team', openTeams) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }

  // Task via email: indirizzo di Raptor e mittenti autorizzati.
  async function openMail() {
    const body = $('#sideBody');
    body.onchange = null;
    const draw = async () => {
      let st;
      try { st = await S.api('/api/mail'); } catch (err) { if (here()) body.innerHTML = head('Task via email', openIntegrations) + `<p class="hint warn">${esc(err.message)}</p>`; return; }
      if (!here()) return;
      body.innerHTML = head('Task via email', openIntegrations) + `<div class="setList">
        ${st.enabled ? `<p class="hint">Scrivi o inoltra a <b>${esc(st.address)}</b> da uno degli indirizzi qui sotto. L'oggetto si legge come la barra: «domani alle 9 chiama Mario #lavoro p1». Il testo va nelle note, gli allegati restano sul task.</p>`
          : `<p class="hint warn">Non ancora attivo su questo server. ${ui.user?.isAdmin ? "Compila MAIL_IMAP_HOST, MAIL_IMAP_USER e MAIL_IMAP_PASS nel file .env (vedi .env.example) e riavvia." : "Chiedi all'amministratore di attivarlo."}</p>`}
        ${st.error ? `<p class="hint warn">Errore IMAP: ${esc(st.error)}</p>` : ''}
        <b>I tuoi indirizzi</b>
        ${st.senders.map((a) => `<div class="setRow"><div class="txt"><b>${esc(a)}</b></div><button class="btn sm danger" data-unsend="${esc(a)}">Togli</button></div>`).join('') || '<p class="hint">Nessun indirizzo confermato: le mail non verranno accettate.</p>'}
        ${(st.pending || []).map((a) => `<div class="setRow"><div class="txt"><b>${esc(a)}</b><small>In attesa di conferma: apri il link nella mail che hai ricevuto</small></div><button class="btn sm danger" data-unsend="${esc(a)}">Togli</button></div>`).join('')}
        <form class="projRow" id="mailForm"><label class="sr" for="mailAddr">Indirizzo</label><input class="inp" id="mailAddr" type="email" placeholder="nome@azienda.it" required><button class="btn primary sm" type="submit">Aggiungi</button></form>
      </div>`;
      $('#mailForm', body).addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const addr = $('#mailAddr', body).value.trim().toLowerCase();
        try { const r = await S.api('/api/mail/senders', { body: { address: addr } }); if (r.pending?.includes(addr)) toast('Link di conferma inviato'); await draw(); } catch (err) { toast(err.message); }
      }));
    };
    body.onclick = async (e) => {
      const u = e.target.closest('[data-unsend]');
      if (u) { await S.api('/api/mail/senders/' + encodeURIComponent(u.dataset.unsend), { method: 'DELETE' }).catch((err) => toast(err.message)); draw(); }
    };
    const here = sideHere();
    body.innerHTML = head('Task via email', openIntegrations) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }

  // ── Notifiche web push ──────────────────────────────────────
  const pushState = { supported: !S.isApp && 'serviceWorker' in navigator && 'PushManager' in window, subscribed: false };
  async function refreshPush() {
    if (!pushState.supported) return;
    try {
      // Non ready: senza un service worker registrato non risponde mai.
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg) { pushState.subscribed = false; return; }
      const sub = await reg.pushManager.getSubscription();
      pushState.subscribed = !!sub && Notification.permission === 'granted';
      // Il server può averla dimenticata (password cambiata) mentre il browser no.
      // Se rifiuta l'iscrizione (400) le notifiche qui non arrivano: si vede spento.
      if (pushState.subscribed) await sendPushSub(sub).catch((err) => { if (err.status === 400) pushState.subscribed = false; });
    } catch { pushState.subscribed = false; }
  }
  const sendPushSub = (sub) => S.api('/api/push/subscribe', { body: { subscription: sub.toJSON(), label: navigator.userAgent.slice(0, 120) } });
  function b64ToBytes(s) {
    const pad = '='.repeat((4 - (s.length % 4)) % 4);
    const raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }
  async function enablePush() {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') throw new Error('Permesso per le notifiche negato dal browser');
    if (!await navigator.serviceWorker.getRegistration()) throw new Error('Le notifiche non sono pronte in questo browser: ricarica la pagina e riprova');
    const reg = await navigator.serviceWorker.ready;
    const { key } = await S.api('/api/push/key');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(key) });
    await sendPushSub(sub);
    pushState.subscribed = true;
  }
  // Uscendo, il server smette di mandare qui le notifiche di chi esce. Il
  // browser resta iscritto: al prossimo accesso refreshPush lo ridice.
  async function forgetPush() {
    const reg = pushState.supported && await navigator.serviceWorker.getRegistration();
    const sub = reg && await reg.pushManager.getSubscription();
    if (sub) await S.api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint } });
  }
  async function disablePush() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await S.api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint } }).catch(() => {}); await sub.unsubscribe(); }
    pushState.subscribed = false;
  }

  // ── App Android: permessi ───────────────────────────────────
  function nativeStatus() {
    try { return JSON.parse(S.native?.status?.() || 'null'); } catch { return null; }
  }
  // Una schermata per permesso: a cosa serve e, se Android non ha una richiesta
  // sua, che cosa toccare nella pagina delle impostazioni che si apre.
  const PERMESSI = {
    notifications: { dato: 'notifications', chiedi: 'askNotifications', titolo: 'Attiva le notifiche', testo: "Raptor ti avvisa all'orario dei task, anche ad app chiusa. Senza questo permesso i promemoria restano muti.",
      passi: 'Nella pagina che si apre attiva le notifiche di Raptor, poi torna qui.', ok: 'Notifiche attive' },
    exact: { dato: 'exactAlarms', titolo: "Avvisi all'orario esatto", testo: 'Senza questo permesso Android può far partire promemoria e sveglie in ritardo.',
      passi: "Nella pagina che si apre attiva l'interruttore di Raptor, poi torna qui.", ok: 'Avvisi esatti attivi' },
    fullscreen: { dato: 'fullScreen', titolo: 'Sveglia a schermo intero', testo: 'Così la sveglia compare a tutto schermo anche a telefono bloccato. Senza, arriva solo come notifica.',
      passi: "Nella pagina che si apre attiva l'interruttore di Raptor, poi torna qui.", ok: 'Sveglia a schermo intero attiva' },
    localNetwork: { dato: 'localNetwork', chiedi: 'askLocalNetwork', titolo: 'Consenti la rete locale', testo: 'Da Android 17 Raptor ha bisogno di questo permesso per raggiungere un server nella tua stessa rete, in casa o in ufficio. Senza, i task restano sul telefono e non si sincronizzano.',
      passi: 'Nella pagina che si apre tocca Autorizzazioni › Dispositivi nelle vicinanze, consenti, poi torna qui.', ok: 'Rete locale consentita' },
  };
  // Chi può aprire la richiesta di Android, invece della pagina delle impostazioni.
  const permRichiesta = (k) => !!PERMESSI[k].chiedi && !!nativeStatus()?.[PERMESSI[k].chiedi];
  const permDlg = document.createElement('dialog');
  permDlg.className = 'tips perm';
  permDlg.setAttribute('aria-labelledby', 'permTitolo');
  document.body.appendChild(permDlg);
  // k: il permesso mostrato; catena: quelli da chiedere dopo; provato: già chiesto da questa schermata.
  // permDiretta: quando è partita una richiesta di sistema senza la schermata.
  let perm = null, permVisti = false, permDiretta = 0;
  const permManca = (st, chiavi) => chiavi.filter((k) => !st[PERMESSI[k].dato]);
  const chiediNotifiche = () => { permDiretta = Date.now(); S.native.requestNotifications(); };
  function permDisegna() {
    const p = PERMESSI[perm.k], richiesta = permRichiesta(perm.k);
    permDlg.innerHTML = `<h2 id="permTitolo">${p.titolo}</h2><p>${p.testo}</p>${richiesta ? '' : `<p>${p.passi}</p>`}
      ${perm.provato ? '<p class="hint warn" role="status">Il permesso non è ancora attivo.</p>' : ''}
      <div class="tipBtns"><button type="button" class="btn" data-perm="no">Non ora</button><button type="button" class="btn primary" data-perm="si" autofocus>${richiesta ? 'Consenti' : 'Apri impostazioni'}</button></div>`;
  }
  function openPerm(chiavi) {
    if (chiavi[0] !== 'localNetwork') permVisti = true;
    perm = { k: chiavi[0], catena: chiavi.slice(1), provato: false };
    permDisegna();
    if (!permDlg.open) permDlg.showModal(); else $('[data-perm="si"]', permDlg).focus();
  }
  permDlg.addEventListener('click', (e) => {
    const b = e.target.closest('[data-perm]');
    if (!b) return;
    if (b.dataset.perm === 'no') return permDlg.close();
    perm.provato = true;
    if (perm.k === 'notifications') S.native.requestNotifications(); else if (perm.k === 'localNetwork') S.native.requestLocalNetwork(); else S.native.openSettings(perm.k);
  });
  // Di ritorno dalla richiesta o dalle impostazioni: il permesso dopo, la conferma, o che manca ancora.
  function permTornato() {
    const st = nativeStatus();
    if (!st) return;
    // Risposta immediata: Android non ha mostrato niente, e si passa dalle impostazioni.
    const muta = permDiretta && Date.now() - permDiretta < 1000 && !st.notifications && !st.askNotifications;
    permDiretta = 0;
    if (muta && !permDlg.open) return openPerm(['notifications']);
    if (!permDlg.open || !perm.provato) return;
    if (!st[PERMESSI[perm.k].dato]) { permDisegna(); return $('[data-perm="si"]', permDlg).focus(); }
    const ok = PERMESSI[perm.k].ok, altri = permManca(st, perm.catena);
    if (altri.length) return openPerm(altri);
    permDlg.close();
    toast(ok);
  }
  // diSerie: promemoria messo da Raptor, non scelto: si chiede una volta per avvio, non a ogni task.
  function ensureNativePermissions(alarm, diSerie = false) {
    const st = nativeStatus();
    if (!st || (diSerie && permVisti)) return;
    const mancano = permManca(st, ['notifications', 'exact', ...(alarm ? ['fullscreen'] : [])]);
    if (!mancano.length) return;
    // Una sola cosa da chiedere e Android ha la sua richiesta: basta quella.
    if (mancano.length === 1 && mancano[0] === 'notifications' && st.askNotifications) { permVisti = true; chiediNotifiche(); } else openPerm(mancano);
  }

  // ── Rete locale (Android 17, #274) ──────────────────────────
  // Il permesso mancante non ferma mai un tentativo: con una VPN non serve, e un nome pubblico può
  // portare a un server nella stessa rete. Un'app vecchia non dice nulla, e vale come consentito.
  const reteNegata = () => S.isApp && nativeStatus()?.localNetwork === false;
  const chiediRete = () => new Promise((fatto) => {
    permDlg.addEventListener('close', () => {
      fatto();
      // Rifiutato: non si insiste con la schermata, restano l'avviso breve e le Impostazioni.
      if (reteNegata()) save('raptor.rete', 'no'); else localStorage.removeItem('raptor.rete');
    }, { once: true });
    openPerm(['localNetwork']);
  });
  // Un giro già in corso può essere ancora appeso a una connessione di prima del permesso: si riprova.
  const reteSync = async () => { await S.sync(); if (S.status().network) await S.sync(); };
  let reteMancava = false, reteDetta = false;
  const avvio = Date.now();
  // A ogni cambiamento del sync: se il server non si raggiunge si dice una volta per avvio che può essere il permesso.
  function reteControlla() {
    if (!S.isApp || !S.hasServer()) return;
    if (!reteNegata()) {
      if (reteMancava) { reteMancava = false; reteDetta = false; reteSync(); }
      return;
    }
    reteMancava = true;
    const st = S.status(), locale = S.localAddress(S.server().url);
    // Senza permesso la rete non rifiuta, tace: per un indirizzo di certo locale non si aspettano i 20 secondi.
    const tace = locale && !st.error && st.lastSync < avvio && Date.now() - avvio > 5000;
    if (reteDetta || !navigator.onLine || !(st.network || tace) || document.querySelector('dialog[open]')) return;
    reteDetta = true;
    if (locale && localStorage.getItem('raptor.rete') !== 'no') chiediRete();
    else toast('Server non raggiungibile: se è nella tua rete, serve un permesso', 'Consenti', chiediRete);
  }

  const permessiAvviso = (remind, diSerie) => { if (remind !== 'none' && S.isApp) ensureNativePermissions(remind === 'alarm', diSerie); };

  // ── Impostazioni ────────────────────────────────────────────
  // Barra di navigazione dell'app (#94, T12 #80): pagina delle Impostazioni
  // (sezione Aspetto) con la posizione del + e i pulsanti. Ogni modifica si
  // salva subito in raptor.navbar, solo su questo dispositivo, e si rilegge con
  // RaptorBarra: barra e pagina mostrano sempre la configurazione valida.
  const NAV_IC = { oggi: 'sun', prossimi: 'cal', sveglie: 'alarm', inarrivo: 'inbox', cerca: 'search', filtri: 'tag', naviga: 'browse' };
  const PIU_NOMI = { sinistra: 'Sinistra', centro: 'Centro', destra: 'Destra' };
  function openNavbar() {
    const body = $('#sideBody');
    body.oninput = null;
    // menu: pulsante col menu ☰ aperto; adding: elenco di «Aggiungi» aperto;
    // fuoco: selettore da rimettere a fuoco dopo il ridisegno.
    let menu = null, adding = false, fuoco = null;
    // Si salva sempre con Naviga in fondo, come la barra mostrata.
    const salva = (b, f) => {
      save('raptor.navbar', JSON.stringify({ pulsanti: [...b.pulsanti.filter((p) => p !== 'naviga'), 'naviga'], piu: b.piu }));
      navbar = RB.barra(localStorage.getItem('raptor.navbar'));
      menu = null; adding = false; fuoco = f;
      render();
      draw();
    };
    const sposta = (p, d) => {
      const l = navbar.pulsanti.filter((x) => x !== 'naviga'), i = l.indexOf(p);
      l.splice(i, 1); l.splice(i + d, 0, p);
      salva({ ...navbar, pulsanti: l }, `[data-nbmenu="${p}"]`);
    };
    const draw = () => {
      const scelti = navbar.pulsanti.filter((p) => p !== 'naviga');
      const item = (p, i) => {
        const nome = RB.NOMI[p];
        const voci = p === menu ? [
          i > 0 ? `<button type="button" class="btn sm" data-nbsu="${p}">Sposta su</button>` : '',
          i < scelti.length - 1 ? `<button type="button" class="btn sm" data-nbgiu="${p}">Sposta giù</button>` : '',
          RB.puoTogliere(navbar, p) ? `<button type="button" class="btn sm danger" data-nbvia="${p}">Togli</button>` : `<small class="hint">Servono almeno ${RB.MIN} pulsanti: non se ne possono togliere altri.</small>`,
        ].join('') : '';
        return `<div class="nbItem" data-nb="${p}">${p === 'naviga' ? '<span class="nbGrip"></span>' : `<span class="nbGrip" data-grip="${p}" aria-hidden="true">${ic('grip')}</span>`}${ic(NAV_IC[p])}<span class="grow">${esc(nome)}</span>${p === 'naviga' ? '' : `<button type="button" class="iconBtn" data-nbmenu="${p}" aria-expanded="${p === menu}" aria-label="Menu per ${esc(nome)}">${ic('menu')}</button>`}</div>${voci ? `<div class="nbMenu" role="group" aria-label="Azioni per ${esc(nome)}">${voci}</div>` : ''}`;
      };
      body.innerHTML = head('Barra di navigazione', openAppearance) + `<div class="setList nbPage">
        <h3 class="setGroup" id="nbPosT">Posizione del pulsante di aggiunta</h3>
        <div class="nbPos" role="radiogroup" aria-labelledby="nbPosT">${RB.POSIZIONI.map((v) => `<label class="nbOpt"><span class="nbMini" data-piu="${v}" aria-hidden="true"><b>+</b></span><span class="nbRadio"><input type="radio" name="nbPiu" value="${v}"${navbar.piu === v ? ' checked' : ''}>${PIU_NOMI[v]}</span></label>`).join('')}</div>
        <h3 class="setGroup">Pulsanti</h3>
        <div class="navGroup nbList" id="nbList">${navbar.pulsanti.map(item).join('')}</div>
        ${RB.puoAggiungere(navbar) ? `<button type="button" class="btn sm nbAdd" data-nbadd aria-expanded="${adding}">${ic('plus')}Aggiungi</button>
          ${adding ? `<div class="navGroup" role="group" aria-label="Pulsanti da aggiungere">${RB.mancanti(navbar).map((p) => `<button type="button" class="navItem" data-nbput="${p}">${ic(NAV_IC[p])}<span class="grow">${esc(RB.NOMI[p])}</span></button>`).join('')}</div>` : ''}` : ''}
      </div>`;
      $('#nbList', body).addEventListener('pointerdown', trascina);
      if (fuoco) { const el = $(fuoco, body); fuoco = null; if (el) setTimeout(() => el.focus()); }
    };
    // Riordino col dito sulla maniglia (pointer events, anche nella WebView):
    // la riga segue il dito, le altre le fanno posto; al rilascio si salva.
    // Naviga resta in fondo e non si trascina.
    function trascina(e) {
      const g = e.target.closest('[data-grip]');
      if (!g || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      const righe = $$('#nbList .nbItem', body).filter((el) => el.dataset.nb !== 'naviga');
      const riga = g.closest('.nbItem'), da = righe.indexOf(riga);
      const box = righe.map((el) => el.getBoundingClientRect());
      const h = box[da].height, y0 = e.clientY;
      let a = da;
      g.setPointerCapture(e.pointerId);
      riga.classList.add('trascina');
      const muovi = (ev) => {
        const dy = Math.max(box[0].top - box[da].top, Math.min(box[box.length - 1].top - box[da].top, ev.clientY - y0));
        // Il posto nuovo lo decide il dito: le righe con la metà sopra di lui.
        a = box.filter((b, j) => j !== da && b.top + b.height / 2 < ev.clientY).length;
        riga.style.transform = `translateY(${dy / zoom()}px)`;
        righe.forEach((el, j) => { if (j !== da) el.style.transform = da < j && j <= a ? `translateY(${-h / zoom()}px)` : a <= j && j < da ? `translateY(${h / zoom()}px)` : ''; });
      };
      const fine = (ev) => {
        g.removeEventListener('pointermove', muovi);
        g.removeEventListener('pointerup', fine);
        g.removeEventListener('pointercancel', fine);
        const p = riga.dataset.nb;
        if (ev.type === 'pointerup' && a !== da) {
          const l = righe.map((el) => el.dataset.nb);
          l.splice(da, 1); l.splice(a, 0, p);
          salva({ ...navbar, pulsanti: l }, `[data-nbmenu="${p}"]`);
        } else draw();
      };
      g.addEventListener('pointermove', muovi);
      g.addEventListener('pointerup', fine);
      g.addEventListener('pointercancel', fine);
    }
    body.onchange = (e) => {
      if (e.target.name === 'nbPiu') salva({ ...navbar, piu: e.target.value }, `input[name="nbPiu"][value="${e.target.value}"]`);
    };
    body.onclick = (e) => {
      const b = e.target.closest('[data-nbmenu],[data-nbsu],[data-nbgiu],[data-nbvia],[data-nbadd],[data-nbput]');
      if (!b) return;
      const d = b.dataset;
      if (d.nbmenu) { menu = menu === d.nbmenu ? null : d.nbmenu; fuoco = `[data-nbmenu="${d.nbmenu}"]`; return draw(); }
      if (d.nbsu) return sposta(d.nbsu, -1);
      if (d.nbgiu) return sposta(d.nbgiu, 1);
      if (d.nbvia) return salva({ ...navbar, pulsanti: navbar.pulsanti.filter((p) => p !== d.nbvia) }, '#nbList [data-nbmenu], [data-nbadd]');
      if (d.nbadd !== undefined) { adding = !adding; fuoco = adding ? '[data-nbput]' : '[data-nbadd]'; return draw(); }
      if (d.nbput) return salva({ ...navbar, pulsanti: [...navbar.pulsanti.filter((p) => p !== 'naviga'), d.nbput] }, `[data-nbmenu="${d.nbput}"]`);
    };
    draw();
    if (!side.open) side.showModal();
  }
  function updateStatus() {
    const version = S.native?.availableUpdateVersion?.() || '';
    // Il pallino sta sul menu ☰ e sul pulsante Naviga: impostazioni da
    // controllare o, più grande, un aggiornamento pronto.
    const att = needsAttention();
    for (const dot of [$('#settingsDot'), $('#navDot')]) if (dot) {
      dot.hidden = !version && !att;
      dot.classList.toggle('updateDot', !!version);
      const sr = $('.sr', dot);
      if (sr) sr.textContent = version ? ', aggiornamento disponibile' : ', Impostazioni da controllare';
    }
    const banner = $('#updateBanner');
    if (banner) {
      banner.hidden = !version;
      $('.updateVersion', banner).textContent = version ? `Raptor ${version} è disponibile` : '';
    }
  }
  window.raptorUpdateStatus = updateStatus;

  function settingText(title, value = '', warning = false) {
    return `<span class="txt"><b>${esc(title)}</b>${value ? `<small${warning ? ' class="warn"' : ''}>${esc(value)}</small>` : ''}</span>`;
  }
  function settingRow(title, value, actions = '', { stacked = false, warning = false } = {}) {
    return `<div class="setRow${stacked ? ' setStack' : ''}">${settingText(title, value, warning)}${actions ? `<div class="setActions">${actions}</div>` : ''}</div>`;
  }
  const settingPage = (title, action, value, icon) => `<button type="button" class="setRow setLink${icon ? ' setLinkIcon' : ''}" data-s="${action}">${icon ? ic(icon) : ''}${settingText(title, value)}<span aria-hidden="true">›</span></button>`;
  const settingAction = (action, label, style = '') => `<button type="button" class="btn sm ${style}" data-s="${esc(action)}">${label}</button>`;
  const settingExplain = (title, text) => `<button type="button" class="spiegBtn" data-setting-help="${esc(text)}" data-title="${esc(title)}" aria-label="Spiegazione: ${esc(title)}">?</button>`;
  const settingSwitch = (title, action, checked, value) => `<button type="button" class="setRow setLink" role="switch" aria-label="${esc(title)}" aria-checked="${checked}" data-s="${action}">${settingText(title, value)}<span class="switch" aria-hidden="true"></span></button>`;

  let serverVersion;
  function openSettings() { openSettingGroup(); }
  const openAccount = () => openSettingGroup('Account');
  const openNotices = () => openSettingGroup('Notifiche');
  const openAppearance = () => openSettingGroup('Aspetto');
  const openOrganize = () => openSettingGroup('Organizza');
  const openIntegrations = () => openSettingGroup('Integrazioni');
  const openData = () => openSettingGroup('I tuoi dati');
  const openSystem = () => openSettingGroup('Sistema');

  function openSettingGroup(group) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    const theme = localStorage.getItem('raptor.theme') || 'auto';
    if (!side.open) sidePath = true;
    let html = head(group || 'Impostazioni', group ? openSettings : null) + '<div class="setList settings">';
    const canUpdate = S.native?.canUpdate?.();
    const hasServer = S.hasServer();

    if (!group && canUpdate && S.native.availableUpdateVersion) html += `<button id="updateBanner" class="updateBanner" data-s="openUpdateDetails" hidden>
      <span class="updateBannerIcon" aria-hidden="true">${ic('clock')}</span><span class="txt"><b>Aggiornamento disponibile</b><small class="updateVersion"></small></span><span aria-hidden="true">›</span></button>`;

    let account = '';
    if (S.isApp) {
      const srv = S.server();
      if (srv) {
        const st = S.status();
        account += settingRow('Server', srv.url, settingAction('unlink', 'Scollega', 'danger'));
        account += settingRow('Sincronizzazione', st.error ? 'Errore: ' + st.error :
          st.lastSync ? 'Ultima: ' + new Date(st.lastSync).toLocaleString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Mai',
        settingAction('syncNow', 'Sincronizza'), { warning: !!st.error });
        if (st.network && reteNegata()) account += settingRow('Rete locale', 'Non consentita: serve se il server è nella tua stessa rete', settingAction('perm-localNetwork', 'Consenti', 'primary'));
      } else {
        const title = "Codice dell'app (accesso SSO)";
        account += settingRow('Server', 'Senza server i task restano sul telefono') + `
          <form class="setList" id="linkForm">
            <label class="field"><span>Indirizzo del server</span><input class="inp" name="url" type="url" placeholder="https://raptor.azienda.local:8443" required></label>
            <div class="grid2"><label class="field"><span>Utente</span><input class="inp" name="user" autocomplete="username"></label>
            <label class="field"><span>Password</span><input class="inp" name="pass" type="password" autocomplete="current-password"></label></div>
            <div class="setField"><label for="linkToken">${title}</label>${settingExplain(title, "Il codice si crea dal browser: Impostazioni › Integrazioni › Collega l'app Android.")}</div>
            <input id="linkToken" class="inp" name="token" autocomplete="off">
            <p class="hint warn" id="linkErr" hidden></p>
            <button class="btn primary" type="submit">Collega</button>
          </form>`;
      }
    }
    if (hasServer && ui.user) {
      account += settingPage('Profilo', 'profile', ui.user.displayName);
      if (!S.isApp) account += settingRow('Accesso', ui.user.username + ' · ' + (ui.user.source === 'oidc' ? 'SSO' : 'account locale'), settingAction('logout', 'Esci'));
    }

    let notices = '';
    if (S.isApp) {
      const st = nativeStatus() || {};
      const permission = (ok, title, allowed, denied, key) =>
        settingRow(title, ok ? allowed : denied, ok ? '' : settingAction('perm-' + key, 'Consenti', 'primary'));
      notices += permission(st.notifications, 'Notifiche', 'Consentite', 'Non consentite: nessun avviso', 'notifications');
      notices += permission(st.exactAlarms, 'Sveglie e promemoria esatti', 'Consentiti', 'Non consentiti: possono tardare', 'exact');
      notices += permission(st.fullScreen, 'Sveglia a schermo intero', 'Consentita', 'Non consentita: solo una notifica', 'fullscreen');
      notices += permission(st.backgroundLocation, 'Promemoria per luogo', 'Posizione consentita',
        st.location ? 'Posizione solo ad app aperta' : 'Posizione non consentita', 'location');
      notices += settingRow('Prova', 'Arriva dopo 10 secondi', settingAction('testNotify', 'Notifica') + settingAction('testAlarm', 'Sveglia'), { stacked: true });
    } else {
      const title = 'Notifiche su questo browser';
      if (!pushState.supported) notices += settingRow(title, 'Non disponibili in questo browser',
        settingExplain(title, 'Servono un browser con le notifiche push e una pagina in HTTPS con un certificato valido.'));
      else if (Notification.permission === 'denied') notices += settingRow(title, 'Bloccate nelle impostazioni del browser', '', { warning: true });
      else {
        notices += settingSwitch(title, 'push', pushState.subscribed, pushState.subscribed ? 'Attive anche a pagina chiusa' : 'Solo a pagina aperta');
        if (pushState.subscribed) notices += settingRow('Prova', '', settingAction('pushTest', 'Notifica'));
      }
    }
    if (hasServer) notices += settingPage('Notifiche via email e calendari', 'notifyMail');

    let appearance = settingRow('Tema', '', `<div class="seg" role="group" aria-label="Tema" id="themeSeg">
      ${[['auto', 'Automatico'], ['light', 'Chiaro'], ['dark', 'Scuro']].map(([v, l]) => `<button data-theme-v="${v}" aria-pressed="${theme === v}">${l}</button>`).join('')}</div>`, { stacked: true });
    if (appNav()) appearance += settingPage('Barra di navigazione', 'navbar');
    appearance += settingSwitch("Raptor all'apertura", 'intro', localStorage.getItem('raptor.intro') !== 'off');
    const zv = localStorage.getItem('raptor.zoom') || '1';
    appearance += settingRow('Dimensione del testo', '', `<div class="seg" role="group" aria-label="Dimensione del testo" id="zoomSeg">
      ${[['0.9', 'Piccolo'], ['1', 'Normale'], ['1.12', 'Grande'], ['1.25', 'Più grande']].map(([v, l]) => `<button data-zoom-v="${v}" aria-pressed="${zv === v}">${l}</button>`).join('')}</div>`, { stacked: true });
    if (S.native?.vibrate || 'vibrate' in navigator) appearance += settingSwitch('Vibrazione', 'haptics', localStorage.getItem('raptor.haptics') !== 'off', 'Swipe, trascinamento e selezione');
    appearance += settingPage('Gesti e scorciatoie', 'tips');

    let organize = hasServer ? settingPage('Team', 'teams') : '';
    if (!appNav()) {
      if (shared()) organize += settingPage('Carico di lavoro', 'workload');
      organize += settingPage('La tua settimana', 'stats') + settingPage('Scrivi in blocco', 'bulk') + settingPage('Registro attività', 'activity');
    }
    if (!S.isApp) organize += settingPage('Scorciatoie da tastiera', 'keys');

    let integrations = '';
    if (!S.isApp || hasServer) {
      const title = 'Link calendario (sola lettura)';
      integrations += `<div id="calLink">${settingRow(title, 'Un attimo…', settingExplain(title, "Un indirizzo .ics da aggiungere in un'altra app come calendario da Internet. Contiene i task con una data e gli eventi.") + '<span id="calBtns"></span>', { stacked: true })}</div><div id="calOut"></div>`;
    }
    if (hasServer) integrations += '<div id="calProviders"></div>' + settingPage('Chiavi API', 'apiKeys') + settingPage('Task via email', 'mail');
    integrations += settingPage('Importa da Todoist', 'import');
    if (!S.isApp && ui.user) {
      const title = "Collega l'app Android";
      integrations += settingRow(title, 'Il codice serve solo con SSO',
        settingExplain(title, "Nell'app: Impostazioni › Account › Server. Con un account locale bastano utente e password. Con SSO crea qui un codice e incollalo nell'app.") + settingAction('newDevice', 'Crea codice'),
        { stacked: true }) + '<div id="deviceOut"></div><div id="devices"></div>';
    }

    const c = copyState();
    const data =
      settingPage('Esporta i miei dati', 'export', c.at ? 'Ultima copia: ' + new Date(c.at).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' }) : 'Nessuna copia da questo dispositivo') +
      settingPage('Ripristina da una copia', 'restore', 'Non elimina nulla');

    let system = '';
    const version = S.isApp ? S.native?.appVersion?.() : serverVersion;
    if (version) system += settingRow('Versione', version, canUpdate && S.native.checkUpdate ? settingAction('checkUpdate', 'Controlla aggiornamenti') : '', { stacked: true });
    const releases = 'https://github.com/ranzaWARE/raptor/releases';
    system += `<a class="setRow setLink" href="${releases + (S.isApp ? '?q=android-v&amp;expanded=true' : '/latest')}"${S.isApp ? '' : ' target="_blank" rel="noopener"'}>${settingText('Novità')}<span aria-hidden="true">↗</span></a>`;
    if (canUpdate && S.native.automaticUpdates) system += settingSwitch('Aggiornamenti automatici', 'autoUpdate', S.native.automaticUpdates(), "All'apertura dell'app");
    if (!appNav()) system += settingPage('Guida', 'guide');
    if (!S.isApp && ui.user?.isAdmin) system += settingPage('Utenti', 'users') + settingPage('Statistiche e log', 'usage');
    const syncError = hasServer && S.status().error;
    const accountValue = !hasServer ? '' : syncError ? 'Errore: ' + syncError : ui.user?.displayName || ui.user?.username || S.server()?.url || '';
    const groups = [
      ['Account', account, openAccount, accountValue, 'person'],
      ['Notifiche', notices, openNotices, needsAttention() ? 'Da controllare' : '', 'bell'],
      ['Aspetto', appearance, openAppearance, '', 'sun'],
      ['Organizza', organize, openOrganize, '', 'folder'],
      ['Integrazioni', integrations, openIntegrations, '', 'link'],
      ['I tuoi dati', data, openData, '', 'archive'],
      ['Sistema', system, openSystem, version, 'cog'],
    ];
    html += (group ? groups.find(([title]) => title === group)[1] :
      groups.map(([title, rows, , value, icon], i) => rows ? settingPage(title, 'group-' + i, value, icon) : '').join('')) + '</div>';

    body.innerHTML = html;
    updateStatus();
    if (!side.open) side.showModal();

    const calendar = $('#calLink', body);
    body.onclick = async (e) => {
      const help = e.target.closest('[data-setting-help]');
      if (help) {
        $('#spiegTitle').textContent = help.dataset.title;
        spiegBody.innerHTML = `<p>${esc(help.dataset.settingHelp)}</p>`;
        spiegSheet.showModal();
        return;
      }
      const tb = e.target.closest('[data-theme-v]');
      if (tb) { setTheme(tb.dataset.themeV); setSeg2($('#themeSeg', body), tb.dataset.themeV); return; }
      const zb = e.target.closest('[data-zoom-v]');
      if (zb) { setZoom(zb.dataset.zoomV); for (const x of $$('[data-zoom-v]', body)) x.setAttribute('aria-pressed', String(x === zb)); return; }
      const rd = e.target.closest('[data-revoke]');
      const here = sideHere();
      if (rd) { try { await S.api('/api/devices/' + rd.dataset.revoke, { method: 'DELETE' }); if (here()) loadDevices(); } catch (err) { toast(err.message); } return; }
      const b = e.target.closest('[data-s]');
      if (!b) return;
      const s = b.dataset.s;
      if (s.startsWith('group-')) return groups[Number(s.slice(6))][2]();
      try {
        const checked = b.getAttribute('aria-checked') === 'true';
        if (s === 'intro' || s === 'haptics' || s === 'autoUpdate') {
          if (s === 'autoUpdate') S.native.setAutomaticUpdates(!checked);
          else localStorage.setItem('raptor.' + s, checked ? 'off' : 'on');
          b.setAttribute('aria-checked', String(!checked));
          if (s === 'haptics') buzz(15);
          return;
        }
        if (s === 'logout') {
          // Prima le ultime modifiche vanno al server: uscendo i dati locali spariscono.
          try { await S.syncAll(); } catch { /* si chiede qui sotto */ }
          if ((S.status().error || S.pending() || S.unsent()) && !confirm('Alcune modifiche non sono arrivate al server e andranno perse. Uscire lo stesso?')) return;
          await forgetPush().catch(() => {});
          await S.api('/api/logout', { body: {}, anyUser: true });
          S.resetLocal();
          for (const k of ['raptor.saved', 'raptor.places', 'raptor.pomo', 'raptor.owner', 'raptor.copy']) localStorage.removeItem(k);
          location.href = '/login.html';
        }
        if (s === 'syncNow') {
          await S.sync();
          if (here()) {
            openAccount();
            if (document.activeElement === document.body) ($('[data-s="syncNow"]', body) || $('#sideSheetTitle')).focus();
          }
        }
        if (s === 'tips') openTips('Gesti e scorciatoie');
        if (s === 'unlink' && confirm('Scollegare il server? I task restano sul telefono; modelli, commenti e allegati restano sul server.')) {
          // Il server dimentica questo telefono; se non risponde si può revocare dal browser.
          const revocation = S.api('/api/logout', { body: {}, timeout: 8000 }).then(() => true, (e) => e.status === 401);
          S.setServer(null); openAccount();
          if (document.activeElement === document.body) $('#sideSheetTitle').focus();
          if (!await revocation) toast('Server non raggiunto: revoca questo telefono da Impostazioni › Integrazioni › Collega l’app Android, nel browser');
        }
        if (s === 'push') {
          b.disabled = true;
          try {
            if (checked) await disablePush(); else await enablePush();
          } finally {
            b.disabled = false;
            if (here()) {
              openNotices();
              const next = $('[data-s="push"]', body);
              (next || $('[data-side-close]', body)).focus();
            }
          }
        }
        if (s === 'pushTest') { const r = await S.api('/api/push/test', { body: {} }); toast(r.sent ? 'Notifica di prova inviata' : 'Nessun browser iscritto'); }
        if (s.startsWith('perm-')) { const k = s.slice(5); k === 'notifications' ? chiediNotifiche() : k === 'location' ? S.native.requestLocation() : k === 'localNetwork' ? chiediRete().then(async () => { if (!reteNegata()) await reteSync(); if (here()) openAccount(); }) : openPerm([k]); }
        if (s === 'checkUpdate') S.native.checkUpdate();
        if (s === 'openUpdateDetails') S.native.openUpdateDetails();
        if (s === 'testNotify' || s === 'testAlarm') { S.native.test(s === 'testAlarm'); toast('Arriva tra 10 secondi'); }
        if (s === 'newDevice') {
          const r = await S.api('/api/devices', { body: { name: 'Android' } });
          if (!here()) return;
          $('#deviceOut', body).innerHTML = `<p class="hint">Indirizzo del server: <b>${esc(location.origin)}</b><br>Codice da incollare nell'app (si vede solo ora):</p><div class="token">${esc(r.token)}</div>`;
          loadDevices();
        }
        if (s === 'navbar') openNavbar();
        if (s === 'stats') openStats(openOrganize);
        if (s === 'bulk') openBulk({ back: openOrganize });
        if (s === 'activity') openActivity('', openOrganize);
        if (s === 'workload') openWorkload(null, openOrganize);
        if (s === 'apiKeys') openApiKeys();
        if (s === 'import') openImport();
        if (s === 'export') openExport(openData);
        if (s === 'restore') openRestore();
        if (s === 'mail') openMail();
        if (s === 'keys') openKeys(openOrganize);
        if (s === 'guide') openGuide();
        if (s === 'calNew') {
          const r = await S.api('/api/calendar', { body: {} });
          if (!here()) return;
          $('#calOut', body).innerHTML = `<div class="token cal">${esc(r.url)}</div>`;
          navigator.clipboard?.writeText(r.url).then(() => toast('Link copiato')).catch(() => {});
          paintCalendarLink(calendar, true);
        }
        if (s === 'calOff') {
          await S.api('/api/calendar', { method: 'DELETE' });
          if (!here()) return;
          $('#calOut', body).innerHTML = '';
          paintCalendarLink(calendar, false);
          toast('Link del calendario disattivato');
        }
        if (s.startsWith('cal:')) {
          const [, act, id] = s.split(':');
          if (act === 'on') location.href = '/auth/cal/' + id;
          if (act === 'form') { const f = $('#calForm-' + id, body); f.hidden = !f.hidden; if (!f.hidden) f.querySelector('input').focus(); }
          if (act === 'sync') {
            b.disabled = true;
            b.textContent = 'Sincronizzo…';
            try {
              await S.api(`/api/calendars/${id}/sync`, { body: {} });
              await S.sync();
              if (here()) loadCalendars(body);
            } finally {
              b.disabled = false;
              b.textContent = 'Sincronizza';
            }
          }
          if (act === 'pick') await pickCalendars(body, id);
          if (act === 'setup') { const f = $('#calSetup-' + id, body); f.hidden = !f.hidden; b.setAttribute('aria-expanded', String(!f.hidden)); }
          if (act === 'copy') await copyField($(`#calSetup-${id} [name=redirect]`, body), 'Indirizzo copiato');
          if (act === 'unset' && confirm('Spegnere questo servizio per tutti? Nessuno potrà più collegarlo o sincronizzarlo. Chi è già collegato tiene gli eventi che ha, e riprende da lì se lo riattivi.')) { await S.api('/api/admin/calendars/' + id, { method: 'DELETE' }); await S.sync(); if (here()) loadCalendars(body, id); toast('Servizio spento'); }
          // off: tutto l'account (o un abbonamento); drop: uno solo dei suoi calendari.
          if ((act === 'off' || act === 'drop') && confirm(act === 'drop' ? 'Togliere questo calendario? Gli eventi arrivati da lì spariscono da Raptor e restano nel tuo account; quelli creati in Raptor restano anche qui.' : id.startsWith('ics') ? 'Togliere questo abbonamento? I suoi eventi spariscono da Raptor.' : 'Scollegare questo account, con tutti i suoi calendari? I loro eventi spariscono da Raptor; quelli creati in Raptor restano anche lì.')) { await S.api('/api/calendars/' + encodeURIComponent(id), { method: 'DELETE' }); await S.sync(); if (here()) loadCalendars(body); toast(act === 'drop' || id.startsWith('ics') ? 'Calendario tolto' : 'Account scollegato'); }
        }
        if (s === 'users') openUsers();
        if (s === 'usage') openUsage();
        if (s === 'teams') openTeams();
        if (s === 'notifyMail') openNotifyMail();
        if (s === 'profile') openProfile();
      } catch (err) { toast(err.message); }
    };
    const here = sideHere();
    if (calendar) S.api('/api/calendar').then((r) => {
      if (here()) paintCalendarLink(calendar, r.active);
    }).catch((err) => {
      if (!here()) return;
      const status = $('small', calendar);
      status.textContent = err.message;
      status.className = 'warn';
    });
    if ($('#calProviders', body)) loadCalendars(body);
    if ($('#devices', body)) loadDevices();
    const lf = $('#linkForm', body);
    if (lf) lf.addEventListener('submit', (e) => { e.preventDefault(); linkServer(lf); });
    // La pagina delle notifiche non aspetta la rete.
    if (group === 'Notifiche') {
      const was = pushState.subscribed;
      refreshPush().then(() => { if (pushState.subscribed !== was && here()) openNotices(); });
    }
  }
  function paintCalendarLink(row, active) {
    const status = $('small', row);
    status.textContent = active ? 'Attivo · Un nuovo link annulla questo' : 'Non attivo';
    status.className = active ? 'warn' : '';
    $('#calBtns', row).innerHTML = settingAction('calNew', active ? 'Nuovo link' : 'Crea link') +
      (active ? settingAction('calOff', 'Disattiva', 'danger') : '');
  }

  // Attivare un servizio per tutto il server: lo fa un amministratore, dal browser (ADR 0021).
  function calSetupHtml(s) {
    const link = (url, l) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${l}</a>`;
    const redirect = `<div class="calCopy"><input class="inp" name="redirect" readonly value="${esc(s.redirect || '')}" aria-label="Indirizzo di ritorno"><button type="button" class="btn sm" data-s="cal:copy:${s.id}">Copia</button></div>
      ${s.problem ? `<p class="hint warn">${esc(s.problem)}</p>` : s.fixed ? '' : '<p class="hint">È l’indirizzo con cui stai aprendo Raptor adesso: vale per chi lo apre allo stesso modo.</p>'}`;
    const steps = s.id === 'google' ? [
      `In ${link('https://console.cloud.google.com/', 'Google Cloud')} crea un progetto e attiva «Google Calendar API».`,
      'Nella schermata di consenso scegli «Internal» se hai Google Workspace. Altrimenti «External», e poi pubblica l’app: lasciata in «Testing», il collegamento scade dopo 7 giorni. Chi si collega vedrà l’avviso di app non verificata, e possono farlo al massimo 100 persone. Aggiungi gli ambiti <code>calendar.events</code> e <code>calendar.calendarlist.readonly</code>.',
      `Crea un «OAuth client ID» di tipo «Web application», con questo «Authorized redirect URI»:${redirect}`,
      'Copia subito qui sotto Client ID e Client secret: il secondo dopo non si vede più.',
    ] : [
      `Nel ${link('https://portal.azure.com/', 'portale di Azure')} apri «App registrations» e crea una registrazione, con questo «Redirect URI» di tipo «Web»:${redirect}`,
      'In «API permissions» aggiungi i permessi delegati di Microsoft Graph <code>Calendars.ReadWrite</code>, <code>User.Read</code>, <code>offline_access</code>, <code>openid</code> ed <code>email</code>, poi «Grant admin consent».',
      'In «Certificates & secrets» crea un «Client secret» e copia subito la colonna «Value»: dopo non si vede più.',
      'Copia qui sotto le tre chiavi. Le prime due sono in «Overview».',
    ];
    const field = (name, label, value) => `<label class="field"><span>${label}</span><input class="inp" name="${name}" required maxlength="500" autocomplete="off" autocapitalize="off" spellcheck="false" value="${esc(value || '')}"></label>`;
    const on = s.source === 'settings';
    return `<form class="calSetup" id="calSetup-${s.id}" hidden>
      ${s.broken ? '<p class="hint warn">Le chiavi salvate non si leggono più, per esempio dopo un ripristino del server: riscrivile.</p>' : ''}${s.missing?.length ? `<p class="hint warn">Nel file .env del server c’è solo una parte delle chiavi. Manca: ${esc(s.missing.join(', '))}. Completale lì, oppure scrivile tutte qui.</p>` : ''}
      ${s.kind === 'oauth' ? `<ol>${steps.map((x) => `<li>${x}</li>`).join('')}</ol>
        ${s.id === 'outlook' ? field('tenant', 'Directory (tenant) ID', s.tenant) : ''}${field('clientId', s.id === 'outlook' ? 'Application (client) ID' : 'Client ID', s.clientId)}
        <label class="field"><span>Client secret</span><input class="inp" type="password" name="secret" ${on ? 'placeholder="Vuoto: resta quello salvato"' : 'required'} maxlength="500" autocomplete="new-password"></label>
        ${on ? '<p class="hint">Se cambi Client ID, chi è già collegato dovrà ricollegarsi.</p>' : ''}`
      : '<p class="hint">Ognuno potrà collegare il suo calendario con indirizzo, utente e password, e il server si collegherà a quegli indirizzi. Per quelli nella rete interna serve anche <code>CALDAV_ALLOW_PRIVATE=true</code> nel file <code>.env</code>.</p>'}
      <p class="hint" data-setup-msg role="status" hidden></p>
      <div class="btns">${on ? `<button type="button" class="btn sm danger" data-s="cal:unset:${s.id}">Spegni</button>` : ''}${s.kind === 'oauth' || !on ? `<button class="btn sm primary">${on ? 'Salva' : 'Attiva'}</button>` : ''}</div></form>`;
  }
  async function saveCalSetup(e, body) {
    e.preventDefault();
    const here = sideHere(), f = e.target, id = f.id.slice(9), msg = f.querySelector('[data-setup-msg]'), btn = f.querySelector('.btn.primary');
    btn.disabled = true; msg.hidden = false; msg.className = 'hint'; msg.textContent = f.secret ? 'Controllo le chiavi…' : 'Attivo…';
    try {
      const { redirect, ...keys } = Object.fromEntries(new FormData(f));
      await S.api('/api/admin/calendars/' + id, { method: 'PUT', body: keys, timeout: 30000 });
      toast('Attivo: ora ognuno può collegare il suo calendario');
      if (here()) loadCalendars(body, id);
    } catch (err) { msg.className = 'hint warn'; msg.textContent = err.message; btn.disabled = false; }
  }
  // Calendari esterni (Outlook, Google, CalDAV): solo quelli attivi sul server.
  // Outlook e Google si collegano dal browser (accesso al servizio), CalDAV con utente e password.
  // Di un account si scelgono i calendari; quelli .ics si seguono in sola lettura (ADR 0020).
  // saved: il servizio appena configurato. Quello che si stava scrivendo per un altro resta.
  async function loadCalendars(body, saved = null) {
    const box = $('#calProviders', body);
    if (!box || !side.open) return;
    const here = sideHere();
    let r;
    try { r = await S.api('/api/calendars'); } catch { return; }
    if (!here()) return;
    const drafts = $$('.calSetup', box).filter((f) => !f.hidden && f.id !== 'calSetup-' + saved).map((f) => [f.id, [...new FormData(f)].filter(([k]) => k !== 'redirect')]);
    const list = r.calendars || [];
    const calRow = (c) => `<div class="setRow calRow"><input type="color" class="calDot" data-cal-color="${esc(c.id)}" value="${esc(c.color || EV_COLOR)}" aria-label="Colore di ${esc(calName(c))}">
      <label class="chkRow"><input type="checkbox" data-cal-on="${esc(c.id)}" ${c.hidden ? '' : 'checked'}><span>${esc(calName(c))}<small>${c.readonly ? 'Sola lettura' : ''}</small></span></label>
      ${c.main ? '' : `<button class="btn sm" data-s="cal:${c.service === 'ics' ? 'off' : 'drop'}:${esc(c.id)}">Togli</button>`}</div>${!c.main && (c.error || c.warning) ? `<p class="hint warn">${esc([c.error, c.warning].filter(Boolean).join(' '))}</p>` : ''}`;
    // Un amministratore, dal browser, vede anche i servizi ancora da attivare. Gli altri, se
    // non c'è niente di attivo, sanno a chi chiederlo. Un server più vecchio non manda setup.
    const setup = S.isApp ? [] : r.setup || [], active = r.providers || [];
    const configure = (id) => `<button type="button" class="btn sm" data-s="cal:setup:${id}" aria-expanded="false">Configura</button>`;
    const off = (s) => settingRow(s.label, 'Non attivo su questo server', configure(s.id)) + calSetupHtml(s);
    const noneTitle = 'Outlook, Google e CalDAV';
    const none = active.length || setup.length || !('setup' in r) ? '' : settingRow(noneTitle, 'Non attivi su questo server',
      settingExplain(noneTitle, r.setup ? 'Si configurano da qui, aprendo Raptor nel browser.' : 'Li attiva l’amministratore del server.'));
    box.innerHTML = none + (setup.length ? setup.map((s) => active.find((p) => p.id === s.id) || { todo: s }) : active).map((p) => {
      if (p.todo) return off(p.todo);
      const conf = setup.find((s) => s.id === p.id && s.source !== 'env');
      const when = p.lastSync ? new Date(p.lastSync).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' }) : null;
      const inBrowser = S.isApp && p.kind !== 'password';
      const link = (label) => settingAction('cal:' + (p.kind === 'password' ? 'form:' : 'on:') + p.id, label, 'primary');
      const warnings = [p.error, p.warning, p.stopped && inBrowser && 'Si ricollega dal browser.'].filter(Boolean).join('\n').replace(/([^.!?])\n/g, '$1. ').replace(/\n/g, ' ');
      const txt = p.connected ? warnings || (p.account || 'Collegato') + (when ? ' · aggiornato alle ' + when : '')
        : inBrowser ? 'Si collega dal browser' : 'Non collegato';
      // Accesso rifiutato: ricollegando lo stesso account gli eventi restano.
      const btns = !p.connected ? (inBrowser ? '' : link('Collega'))
        : (p.stopped ? (inBrowser ? '' : link('Ricollega')) : p.off ? ''
          : (r.calendars ? settingAction('cal:pick:' + p.id, 'Calendari…') : '') + settingAction('cal:sync:' + p.id, 'Sincronizza'))
          + settingAction('cal:off:' + p.id, 'Scollega', 'danger');
      const form = p.kind === 'password' && (!p.connected || p.stopped) ? `<form class="calForm" id="calForm-${p.id}" hidden>
        <input class="inp" name="url" type="url" required placeholder="Indirizzo (es. https://caldav.icloud.com)" autocomplete="url">
        <input class="inp" name="username" required placeholder="Utente o email" autocomplete="username">
        <input class="inp" name="password" type="password" required placeholder="Password (per iCloud: specifica per app)" autocomplete="current-password">
        <input class="inp" name="calendar" placeholder="Nome del calendario (vuoto = il primo)">
        <div class="btns"><button class="btn sm primary">Collega</button></div><p class="hint" hidden></p></form>` : '';
      return `${settingRow(p.label, txt, btns + (conf ? configure(p.id) : ''), { stacked: p.connected, warning: !!(p.connected && warnings) })}${form}${conf ? calSetupHtml(conf) : ''}
        ${p.connected ? `<div class="calList">${list.filter((c) => c.service === p.id).map(calRow).join('')}</div><form class="calPick" id="calPick-${p.id}" hidden></form>` : ''}`;
    }).join('')
      + (r.subscribe ? `${settingRow('Abbonamenti (.ics)', 'Sola lettura', settingExplain('Abbonamenti (.ics)', 'Un calendario pubblicato, da seguire in sola lettura: festività, turni, squadra.') + settingAction('cal:form:ics', 'Aggiungi', 'primary'))}
        <form class="calForm" id="calForm-ics" hidden>
          <input class="inp" name="url" inputmode="url" required placeholder="Indirizzo (https:// o webcal://)" aria-label="Indirizzo del calendario">
          <input class="inp" name="name" maxlength="100" placeholder="Nome (vuoto = quello del calendario)" aria-label="Nome del calendario">
          <div class="btns"><button class="btn sm primary">Aggiungi</button></div><p class="hint" hidden></p></form>
        <div class="calList">${list.filter((c) => c.service === 'ics').map(calRow).join('')}</div>
        ${settingRow('Importa un file .ics', 'Senza gli invitati', `${settingExplain('Importa un file .ics', 'Gli eventi del file diventano tuoi. Gli invitati non si importano, così non partono inviti.')}${list.some((c) => !c.readonly) ? `<select class="inp" id="icsTo" aria-label="Calendario in cui importare"><option value="">${list.some((c) => c.main && !c.readonly && c.service !== 'ics') ? 'Raptor e principali' : 'Raptor'}</option>${list.filter((c) => !c.readonly).map((c) => `<option value="${esc(c.id)}">${esc(calName(c))}</option>`).join('')}</select>` : ''}
          <label class="btn sm fileBtn"><input type="file" id="icsFile" ${S.isApp ? '' : 'accept=".ics,text/calendar"'} class="sr">Scegli il file</label>`, { stacked: true })}<p class="hint" id="icsMsg" role="status" hidden></p>` : '');
    for (const [id, values] of drafts) {
      const f = document.getElementById(id);
      if (!f) continue;
      f.hidden = false;
      $(`[data-s="cal:setup:${id.slice(9)}"]`, box)?.setAttribute('aria-expanded', 'true');
      for (const [k, v] of values) if (f[k]) f[k].value = v;
    }
    for (const f of $$('.calSetup', box)) f.addEventListener('submit', (e) => saveCalSetup(e, body));
    for (const f of $$('.calForm', box)) f.addEventListener('submit', async (e) => {
      e.preventDefault();
      const here = sideHere(), id = f.id.slice(8), msg = f.querySelector('.hint'), btn = f.querySelector('button');
      btn.disabled = true; msg.hidden = false; msg.className = 'hint'; msg.textContent = id === 'ics' ? 'Leggo il calendario…' : 'Collego…';
      try {
        await S.api('/api/calendars/' + id, { body: Object.fromEntries(new FormData(f)), timeout: 60000 });
        toast('Calendario collegato: gli eventi arrivano tra poco');
        calSettled(body, here);
      } catch (err) { msg.className = 'hint warn'; msg.textContent = err.message; btn.disabled = false; }
    });
    const file = $('#icsFile', box);
    if (file) file.onchange = async () => {
      const msg = $('#icsMsg', box), src = file.files[0], to = $('#icsTo', box)?.value || '';
      if (!src) return;
      msg.hidden = false; msg.className = 'hint'; msg.textContent = `Importo «${src.name}»…`;
      try {
        const n = await S.api('/api/calendars/import' + (to ? '?calendar=' + encodeURIComponent(to) : ''), { text: await src.text(), timeout: 60000 });
        const many = (x, one, more) => (x === 1 ? `1 ${one}` : `${x} ${more}`);
        msg.textContent = [n.added ? many(n.added, 'evento importato', 'eventi importati') : 'Nessun evento nuovo', n.skipped && many(n.skipped, 'c’era già', 'c’erano già'), n.failed && many(n.failed, 'non si è potuto leggere', 'non si sono potuti leggere'),
          n.single && `${many(n.single, 'serie ha', 'serie hanno')} una ripetizione che Raptor non conosce: ci sono le volte fino a poco più di un anno`].filter(Boolean).join(' · ') + '.';
        S.sync().catch(() => {});
      } catch (err) { msg.className = 'hint warn'; msg.textContent = err.message; }
      file.value = '';
    };
  }
  // Collegato, tolto o scelto: il pannello si aggiorna, e gli eventi arrivano al sync.
  async function calSettled(body, here) {
    if (here()) await loadCalendars(body);
    await S.sync().catch(() => {});
    setTimeout(() => S.sync().catch(() => {}), 6000);
  }
  // I calendari di un account: quali seguire oltre al principale. Al posto dell'elenco.
  async function pickCalendars(body, id) {
    const f = $('#calPick-' + id, body);
    const list = f.previousElementSibling;
    if (!f.hidden) { f.hidden = true; list.hidden = false; return; }
    f.hidden = false; list.hidden = true;
    f.innerHTML = '<p class="hint">Chiedo l’elenco…</p>';
    try {
      const { calendars } = await S.api(`/api/calendars/${id}/available`, { timeout: 60000 });
      f.innerHTML = calendars.map((c) => `<label class="chkRow"><input type="checkbox" name="cal" value="${esc(c.id)}" ${c.linked ? 'checked' : ''} ${c.main ? 'disabled' : ''}><span>${esc(c.name)}<small>${c.main ? 'Principale: sempre collegato' : c.readonly ? 'Sola lettura' : ''}</small></span></label>`).join('')
        + '<div class="btns"><button class="btn sm primary">Salva</button></div><p class="hint" hidden></p>';
    } catch (err) { f.innerHTML = `<p class="hint warn">${esc(err.message)}</p>`; return; }
    f.onsubmit = async (e) => {
      e.preventDefault();
      const here = sideHere(), btn = f.querySelector('button'), msg = f.querySelector('.hint'), off = $$('[name="cal"]:not(:checked)', f).filter((x) => x.defaultChecked).length;
      if (off && !confirm(`Togliere ${off === 1 ? 'un calendario' : off + ' calendari'}? Gli eventi arrivati da lì spariscono da Raptor e restano nel tuo account.`)) return;
      btn.disabled = true;
      try {
        await S.api(`/api/calendars/${id}/available`, { method: 'PUT', body: { ids: $$('[name="cal"]:checked:not(:disabled)', f).map((x) => x.value) }, timeout: 60000 });
        calSettled(body, here);
      } catch (err) { btn.disabled = false; msg.hidden = false; msg.className = 'hint warn'; msg.textContent = err.message; }
    };
  }
  document.addEventListener('change', (e) => {
    const { calOn, calColor } = e.target.dataset || {};
    if (calOn) setCalOn(calOn, e.target.checked, e.target);
    if (calColor) S.setCalendar(calColor, { color: e.target.value }).catch((err) => toast(`Non cambiato: ${err.message}`));
  });
  function setSeg2(el, v) { for (const b of $$('button', el)) b.setAttribute('aria-pressed', String(b.dataset.themeV === v)); }
  const systemDark = () => (S.native?.isNight ? !!S.native.isNight() : matchMedia('(prefers-color-scheme: dark)').matches);
  window.raptorNight = () => { if ((localStorage.getItem('raptor.theme') || 'auto') === 'auto') setTheme('auto'); };
  function setZoom(v) {
    localStorage.setItem('raptor.zoom', v);
    document.documentElement.style.zoom = v === '1' ? '' : v;
    document.documentElement.style.setProperty('--zoom', v);
  }
  function setTheme(v) {
    localStorage.setItem('raptor.theme', v);
    const t = v === 'auto' ? (systemDark() ? 'dark' : 'light') : v;
    document.documentElement.dataset.theme = t;
    S.native?.setTheme?.(v);
  }

  async function loadDevices() {
    const el = $('#devices');
    if (!el) return;
    const here = sideHere();
    try {
      const { devices } = await S.api('/api/devices');
      if (!here()) return;
      el.innerHTML = devices.map((d) => settingRow(d.name,
        d.last_seen ? 'Ultimo accesso ' + new Date(d.last_seen).toLocaleDateString('it-IT') : 'Mai usato',
        `<button type="button" class="btn sm danger" data-revoke="${esc(d.id)}">Revoca</button>`)).join('');
    } catch { if (here()) el.innerHTML = ''; }
  }

  async function linkServer(f) {
    const here = sideHere(), err = $('#linkErr', f);
    err.hidden = true;
    const url = f.url.value.trim().replace(/\/+$/, '');
    let chiesta = false;
    // Senza il permesso di rete locale la connessione resta appesa. Ma chi sta
    // controllando l'impronta del certificato ha tutto il tempo.
    const chiama = async (path, opts) => {
      const ctrl = new AbortController();
      let secondi = 0;
      const timer = setInterval(() => { secondi = nativeStatus()?.askingCertificate ? 0 : secondi + 1; if (secondi >= 20) ctrl.abort(); }, 1000);
      try { return await fetch(url + path, { ...opts, signal: ctrl.signal }); }
      catch (e) { throw Object.assign(e, { rete: true }); } finally { clearInterval(timer); }
    };
    try {
      if (!/^https?:\/\//.test(url)) throw new Error("L'indirizzo deve iniziare con https://");
      if (reteNegata() && S.localAddress(url)) { chiesta = true; await chiediRete(); }
      let token = f.token.value.trim();
      let user = null;
      if (!token) {
        const res = await chiama('/api/devices/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: f.user.value.trim(), password: f.pass.value, name: S.native?.deviceName?.() || 'Android' }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'Accesso non riuscito');
        token = j.token; user = j.user;
      } else {
        const res = await chiama('/api/me', { headers: { Authorization: 'Bearer ' + token } });
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error || 'Codice non valido');
        user = j.user;
      }
      S.setServer({ url, token, user: user.username });
      ui.user = user;
      await S.sync();
      toast('Server collegato');
      if (here()) openAccount();
    } catch (e) {
      const negata = e.rete && reteNegata();
      err.textContent = !e.rete ? e.message : 'Server non raggiungibile (indirizzo, rete o certificato)' + (negata ? '. Se è nella tua stessa rete, consenti a Raptor la rete locale e riprova' : '');
      err.hidden = false;
      if (negata && !chiesta && here()) chiediRete();
    }
  }

  // ── Statistiche e log (amministratori) ──────────────────────
  // Come va il periodo di prova: chi usa Raptor e quanto, tempi ed errori del
  // server, e se la configurazione attuale basta. Tutto si scarica in un .zip
  // di CSV per Excel, anche anonimizzato.
  async function openUsage(range = {}) {
    const body = $('#sideBody');
    body.onchange = null;
    body.onclick = (e) => {
      const d = e.target.closest('[data-u-days]');
      if (d) return openUsage({ from: M.addDays(M.today(), 1 - Number(d.dataset.uDays)), to: M.today() });
      const l = e.target.closest('[data-u-log]');
      if (l) return openServerLog(l.dataset.uLog, range);
    };
    const here = sideHere();
    if (!body.querySelector('.usage')) body.innerHTML = head('Statistiche e log', openSystem) + '<p class="hint">Carico le statistiche…</p>';
    if (!side.open) side.showModal();
    let s;
    try { s = await S.api('/api/admin/usage?' + new URLSearchParams(range)); } catch (e) { if (here()) body.innerHTML = head('Statistiche e log', openSystem) + `<p class="hint warn">${esc(e.message)}</p>`; return; }
    if (!here()) return;
    const n = (x) => (x == null ? '–' : Number(x).toLocaleString('it-IT'));
    const ms = (x) => (x == null ? '–' : `${n(x)} ms`);
    const dd = (d) => (d ? cap(longDate(d)) : '–');
    const mb = (x) => (x < 1 ? 'meno di 1 MB' : `${(x < 10 ? Number(x.toFixed(1)) : Math.round(x)).toLocaleString('it-IT')} MB`);
    const lv = ['', 'warn', 'bad'][s.capacity.level];
    const maxA = Math.max(1, ...s.days.map((d) => d.active));
    const o = s.overview, h = s.health, sv = s.server, t = s.totals;
    const users = s.users.filter((u) => u.requests || u.created || u.done);
    const idle = s.users.filter((u) => !u.requests && !u.created && !u.done && u.active !== false);
    const q = (x) => esc(new URLSearchParams(x).toString());
    body.innerHTML = head('Statistiche e log', openSystem) + `<div class="stats usage">
      <form class="usagePeriod" id="usagePeriod">
        <label class="field"><span>Dal</span><input class="inp" type="date" name="from" value="${esc(s.from)}"></label>
        <label class="field"><span>Al</span><input class="inp" type="date" name="to" value="${esc(s.to)}"></label>
        <button class="btn sm" type="button" data-u-days="7">7 giorni</button><button class="btn sm" type="button" data-u-days="30">30 giorni</button>
      </form>
      <div class="usageCap ${lv}">Configurazione attuale: <span class="lvl">${esc(s.capacity.label)}</span><ul>${s.capacity.reasons.map((r) => `<li>${esc(r.text)}</li>`).join('')}</ul></div>
      <div class="statGrid">
        <div><b>${n(o.active_users)}</b><small>persone attive su ${n(t.users_active)}</small></div>
        <div><b>${n(o.created)}</b><small>task creati</small></div>
        <div><b>${n(o.done)}</b><small>task fatti</small></div>
        <div><b>${n(o.requests)}</b><small>richieste al server</small></div>
        <div><b>${o.sync_p95 == null ? '–' : '≤ ' + n(o.sync_p95)}</b><small>ms per il 95% dei sync</small></div>
        <div><b>${n(o.e5)}</b><small>errori del server</small></div>
      </div>
      <b>Persone attive al giorno</b>
      <div class="bars" style="--n:${s.days.length}" role="img" aria-label="Persone attive per giorno">${s.days.map((d) => `<div class="b" title="${esc(dd(d.day))}: ${d.active} attive, ${n(d.requests)} richieste, ${d.created} task creati, ${d.done} fatti${d.e5 ? `, ${d.e5} errori` : ''}"><span>${s.days.length <= 31 && d.active ? d.active : ''}</span><i style="height:${Math.round(d.active / maxA * 80)}%"></i><span>${s.days.length <= 14 ? Number(d.day.slice(8)) : ''}</span></div>`).join('')}</div>
      <b>Persone</b>
      <div class="usageScroll"><table class="usageTable"><thead><tr><th>Persona</th><th>Giorni</th><th>Richieste</th><th>App</th><th>Creati</th><th>Fatti</th><th>Commenti</th><th>Ultimo giorno</th></tr></thead><tbody>
        ${users.map((u) => `<tr><td>${esc(u.name)}</td><td>${n(u.days)}</td><td>${n(u.requests)}</td><td>${u.requests ? Math.round((u.android / u.requests) * 100) + '%' : '–'}</td><td>${n(u.created)}</td><td>${n(u.done)}</td><td>${n(u.comments)}</td><td>${u.last_day ? esc(u.last_day.slice(8) + '/' + u.last_day.slice(5, 7)) : '–'}</td></tr>`).join('') || '<tr><td colspan="8">Nessuno nel periodo</td></tr>'}
      </tbody></table></div>
      ${idle.length ? `<p class="hint">Mai entrati nel periodo: ${idle.map((u) => esc(u.name)).join(', ')}.</p>` : ''}
      <b>Server</b>
      <div class="statGrid">
        <div><b>${mb(sv.db_mb)}</b><small>database${sv.wal_mb >= 1 ? ` (+${mb(sv.wal_mb)} in scrittura)` : ''}</small></div>
        <div><b>${h.cpu_p95 == null ? '–' : n(Math.round(h.cpu_p95)) + '%'}</b><small>CPU nei momenti di punta</small></div>
        <div><b>${h.loop_p99_p95 == null ? '–' : ms(Math.round(h.loop_p99_p95))}</b><small>attesa massima tipica</small></div>
        <div><b>${h.req_min_max == null ? '–' : n(Math.round(h.req_min_max))}</b><small>richieste al minuto, picco</small></div>
        <div><b>${h.users_max == null ? '–' : n(h.users_max)}</b><small>persone insieme, picco (5 min)</small></div>
        <div><b>${n(sv.max_visible_tasks)}</b><small>task visti da chi ne vede di più</small></div>
      </div>
      <p class="hint">${n(t.tasks)} task (${n(t.tasks_open)} aperti), ${n(t.projects)} progetti, ${n(t.events)} eventi, ${n(t.comments)} commenti, ${n(t.attachments)} allegati, ${n(t.devices)} app collegate. Memoria ${mb(sv.rss_mb)}, acceso da ${sv.uptime_h < 1 ? "meno di un'ora" : sv.uptime_h < 48 ? n(Math.round(sv.uptime_h)) + ' ore' : n(Math.round(sv.uptime_h / 24)) + ' giorni'}, Node ${esc(sv.node)}.</p>
      <b>Richieste più frequenti</b>
      <div class="usageScroll"><table class="usageTable"><thead><tr><th>Percorso</th><th>Richieste</th><th>Media</th><th>95%</th><th>Errori</th></tr></thead><tbody>
        ${s.routes.slice(0, 10).map((r) => `<tr><td>${esc(r.route)}</td><td>${n(r.n)}</td><td>${ms(r.avg)}</td><td>${r.p95 == null ? '–' : '≤ ' + ms(r.p95)}</td><td>${r.e5 ? `<span class="warn">${n(r.e5)}</span>` : 0}${r.e4 ? ` · ${n(r.e4)} rifiutate` : ''}</td></tr>`).join('') || '<tr><td colspan="5">Nessuna</td></tr>'}
      </tbody></table></div>
      <b>Ultimi errori del server</b>
      ${s.errors.length ? `<div class="usageLog">${s.errors.map((e) => `<div class="error">${esc(new Date(e.at).toLocaleString('it-IT'))}  ${esc(e.message)}</div>`).join('')}</div>` : '<p class="hint">Nessun errore nel periodo.</p>'}
      <div class="btns"><button class="btn sm" data-u-log="">Log del server</button><button class="btn sm" data-u-log="error">Solo errori</button></div>
      <b>Esporta per l'analisi</b>
      <p class="hint">Un .zip con riepilogo e CSV per Excel: giorni, persone, richieste, tempi, stato del server ogni 5 minuti, log, registro attività (solo i campi cambiati). Anonimizzato: persone come «utente N», senza titoli né email.</p>
      <label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" id="usageAnon"> Anonimizza</label>
      <div class="btns"><a class="btn primary" id="usageZip" href="/api/admin/usage/export?${q({ from: s.from, to: s.to })}" download>Scarica .zip</a></div>
      <p class="hint">Si registrano solo i conteggi e i tempi delle richieste, mai il contenuto né gli indirizzi IP. Statistiche e stato del server restano 400 giorni, il log 180.</p>
    </div>`;
    const zipA = $('#usageZip', body);
    $('#usageAnon', body).addEventListener('change', (e) => { zipA.href = '/api/admin/usage/export?' + new URLSearchParams({ from: s.from, to: s.to, ...(e.target.checked ? { anon: 1 } : {}) }); });
    // Il periodo cambia appena si sceglie una data.
    const per = $('#usagePeriod', body);
    per.addEventListener('submit', (e) => e.preventDefault());
    per.addEventListener('change', () => { if (per.from.value && per.to.value) openUsage({ from: per.from.value, to: per.to.value }); });
  }
  async function openServerLog(level = '', back = {}) {
    const body = $('#sideBody');
    body.onchange = null;
    body.onclick = (e) => {
      if (e.target.closest('[data-u-back]')) return openUsage(back);
      const b = e.target.closest('[data-u-lv]');
      if (b) openServerLog(b.dataset.uLv, back);
    };
    const here = sideHere();
    let r;
    try { r = await S.api('/api/admin/log?' + new URLSearchParams({ limit: 500, ...(level ? { level } : {}) })); } catch (e) { toast(e.message); return; }
    if (!here()) return;
    body.innerHTML = head(level === 'error' ? 'Errori del server' : 'Log del server', () => openUsage(back)) + `<div class="stats">
      <p class="hint">${r.entries.length === 1 ? "L'ultima riga" : `Le ultime ${r.entries.length} righe, le più recenti in alto`}. Le stesse di «docker logs raptor», tenute 180 giorni.</p>
      <div class="usageLog">${r.entries.map((x) => `<div class="${x.level}">${esc(new Date(x.at).toLocaleString('it-IT'))}  ${esc(x.message)}</div>`).join('') || 'Vuoto'}</div>
      <div class="btns"><button class="btn sm" data-u-back="1">Statistiche</button>${level ? '<button class="btn sm" data-u-lv="">Tutto</button>' : '<button class="btn sm" data-u-lv="error">Solo errori</button>'}</div></div>`;
  }

  async function openUsers() {
    const body = $('#sideBody');
    let users = [];
    // Modifica di un utente: si apre al posto dell'elenco, Annulla ci torna.
    const editUser = (u) => {
      if (!u) return;
      const sso = u.source !== 'local';
      body.innerHTML = head('Modifica utente', draw) + `<form class="setList" id="editUser">
        <label class="field"><span>Utente (per l'accesso)</span><input class="inp" name="username" required value="${esc(u.username)}" ${sso ? 'readonly' : ''}></label>
        ${sso ? '<p class="hint">Account SSO: lo username lo decide il provider.</p>' : ''}
        <div class="grid2"><label class="field"><span>Nome</span><input class="inp" name="firstName" maxlength="100" value="${esc(u.first_name || '')}"></label>
        <label class="field"><span>Cognome</span><input class="inp" name="lastName" maxlength="100" value="${esc(u.last_name || '')}"></label></div>
        <label class="field"><span>Nome visualizzato</span><input class="inp" name="displayName" maxlength="100" value="${esc(u.display_name || '')}" placeholder="Vuoto: Nome Cognome"></label>
        <label class="field"><span>Email</span><input class="inp" name="email" type="email" maxlength="200" autocomplete="off" value="${esc(u.email || '')}"></label>
        <p class="hint">L'email inserita qui vale già come confermata.${u.email_pending ? ` In attesa di conferma: ${esc(u.email_pending)}.` : ''}</p>
        <div class="btns"><button class="btn primary" type="submit">Salva</button><button class="btn" type="button" data-ueback="1">Annulla</button></div></form>`;
      $('#editUser', body).addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          const r = await S.api(`/api/admin/users/${u.id}`, { method: 'PUT', body: { username: f.username.value.trim(), firstName: f.firstName.value, lastName: f.lastName.value, displayName: f.displayName.value, email: f.email.value.trim() } });
          if (u.id === ui.user.id) ui.user = r.user;
          toast('Utente aggiornato'); if (here() && f.isConnected) draw();
        } catch (err) { toast(err.message); }
      }));
    };
    const draw = async () => {
      let lu, inv;
      try { [lu, inv] = await Promise.all([S.api('/api/admin/users'), S.api('/api/admin/invites')]); }
      catch (err) { if (here()) body.innerHTML = head('Utenti', openSystem) + `<p class="hint warn">${esc(err.message)}</p>`; return; }
      if (!here()) return;
      users = lu.users;
      body.innerHTML = head('Utenti', openSystem) + `<div class="setList">
        ${users.map((u) => `<div class="setRow"><div class="txt"><b>${esc(u.display_name || u.username)}${u.is_admin ? ' · admin' : ''}</b><small>${esc(u.username)}${u.first_name || u.last_name ? ' · ' + esc([u.first_name, u.last_name].filter(Boolean).join(' ')) : ''}${u.email ? ' · ' + esc(u.email) : ''} · ${u.source === 'oidc' ? 'SSO' : 'locale'}${u.is_active ? '' : ' · disattivato'}</small></div>
          <div class="btns"><button class="btn sm" data-uedit="${u.id}">Modifica</button>${u.source === 'local' ? `<button class="btn sm" data-pw="${u.id}">Password</button>` : ''}${u.id !== ui.user.id ? `<button class="btn sm" data-active="${u.id}" data-on="${u.is_active ? 0 : 1}">${u.is_active ? 'Disattiva' : 'Riattiva'}</button><button class="btn sm danger" data-udel="${u.id}" data-name="${esc(u.display_name || u.username)}">Elimina</button>` : ''}</div></div>`).join('')}
        <form class="setList" id="newInvite"><b>Invita</b>
          <p class="hint">Un link valido 7 giorni: la persona sceglie nome utente e password. ${inv.smtp ? "Con l'indirizzo la mail parte da sola." : 'Copia il link e mandalo tu (per la mail automatica compila SMTP_HOST e SMTP_FROM nel file .env).'}</p>
          <label class="field"><span>Email (facoltativa)</span><input class="inp" name="email" type="email" maxlength="200" autocomplete="off"></label>
          <label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" name="isAdmin"> Amministratore</label>
          <button class="btn primary" type="submit">Crea invito</button><div id="inviteOut"></div></form>
        ${inv.invites.length ? `<b>Inviti in attesa</b>${inv.invites.map((i) => `<div class="setRow"><div class="txt"><b>${esc(i.email || 'Senza email')}${i.is_admin ? ' · admin' : ''}</b><small>Scade ${esc(relDate(M.ymd(new Date(i.expires_at))).toLowerCase())}</small></div><button class="btn sm danger" data-invdel="${esc(i.id)}">Revoca</button></div>`).join('')}` : ''}
        <form class="setList" id="newUser"><b>Nuovo utente</b>
          <div class="grid2"><label class="field"><span>Utente</span><input class="inp" name="username" required></label><label class="field"><span>Nome visualizzato</span><input class="inp" name="displayName" placeholder="Vuoto: Nome Cognome"></label></div>
          <div class="grid2"><label class="field"><span>Nome</span><input class="inp" name="firstName" maxlength="100"></label><label class="field"><span>Cognome</span><input class="inp" name="lastName" maxlength="100"></label></div>
          <label class="field"><span>Email (facoltativa)</span><input class="inp" name="email" type="email" maxlength="200" autocomplete="off"></label>
          <label class="field"><span>Password (almeno 8 caratteri)</span><input class="inp" name="password" type="password" minlength="8" required autocomplete="new-password"></label>
          <label style="display:flex;gap:8px;align-items:center;min-height:44px"><input type="checkbox" name="isAdmin"> Amministratore</label>
          <button class="btn primary" type="submit">Crea utente</button></form></div>`;
      $('#newUser', body).addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const f = e.target;
        try { await S.api('/api/admin/users', { body: { username: f.username.value, displayName: f.displayName.value, firstName: f.firstName.value, lastName: f.lastName.value, email: f.email.value.trim(), password: f.password.value, isAdmin: f.isAdmin.checked } }); toast('Utente creato'); draw(); } catch (err) { toast(err.message); }
      }));
      $('#newInvite', body).addEventListener('submit', once(async (e) => {
        e.preventDefault();
        const f = e.target;
        try {
          const r = await S.api('/api/admin/invites', { body: { email: f.email.value.trim(), isAdmin: f.isAdmin.checked } });
          await draw();
          if (!here()) return;
          $('#inviteOut', body).innerHTML = `<p class="hint">${r.sent ? 'Mail inviata. ' : r.error ? `Mail non partita (${esc(r.error)}). ` : ''}Link dell'invito:</p><input class="inp" readonly value="${esc(r.url)}" id="invUrl"><button type="button" class="btn sm" data-copyinv="1">Copia</button>`;
          $('#invUrl', body).select();
        } catch (err) { toast(err.message); }
      }));
    };
    body.onclick = async (e) => {
      const pw = e.target.closest('[data-pw]');
      const ac = e.target.closest('[data-active]');
      const del = e.target.closest('[data-udel]');
      const inv = e.target.closest('[data-invdel]');
      const ed = e.target.closest('[data-uedit]');
      try {
        if (ed) editUser(users.find((x) => x.id === Number(ed.dataset.uedit)));
        if (e.target.closest('[data-ueback]')) draw();
        if (e.target.closest('[data-copyinv]')) return await copyField($('#invUrl', body), 'Link copiato');
        if (pw) { const p = prompt('Nuova password (almeno 8 caratteri). Browser, app, chiavi API e link del calendario di questo account smettono di funzionare.'); if (p) { await S.api(`/api/admin/users/${pw.dataset.pw}/password`, { body: { password: p } }); toast('Password cambiata, accessi chiusi'); } }
        if (ac) { await S.api(`/api/admin/users/${ac.dataset.active}/active`, { body: { active: ac.dataset.on === '1' } }); draw(); }
        if (inv) { await S.api(`/api/admin/invites/${inv.dataset.invdel}`, { method: 'DELETE' }); draw(); }
        if (del && confirm(`Eliminare ${del.dataset.name}? I suoi task e progetti personali spariscono per sempre. I progetti che condivideva passano a un altro membro. Se vuoi solo bloccarlo, usa Disattiva.`)) {
          await S.api(`/api/admin/users/${del.dataset.udel}`, { method: 'DELETE' }); toast('Utente eliminato'); draw();
        }
      } catch (err) { toast(err.message); }
    };
    body.onchange = null;
    const here = sideHere();
    body.innerHTML = head('Utenti', openSystem) + '<p class="hint">Un attimo…</p>';
    if (!side.open) side.showModal();
    await draw();
  }

  // ── Pomodoro ────────────────────────────────────────────────
  // 25 minuti di lavoro su un task, poi 5 di pausa. Il tempo lavorato si
  // somma al task (time_spent, in secondi) e finisce nelle statistiche.
  // Lo stato sta nel dispositivo: sopravvive a una ricarica della pagina.
  const POMO_WORK = 25 * 60000, POMO_BREAK = 5 * 60000;
  const pomoGet = () => { try { return JSON.parse(localStorage.getItem('raptor.pomo') || 'null'); } catch { return null; } };
  const pomoStore = (st) => { if (st) localStorage.setItem('raptor.pomo', JSON.stringify(st)); else localStorage.removeItem('raptor.pomo'); };
  function pomoSet(st) {
    pomoStore(st);
    S.scheduleNative();
    pomoTick();
    if (sheet.open) paintPomoField();
  }
  const pomoLeft = (st) => (st.paused != null ? st.paused : st.end - Date.now());
  function pomoCredit(id, ms) {
    const t = S.task(id);
    const sec = Math.round(ms / 1000);
    if (t && sec >= 30) S.saveTask({ id, time_spent: (t.time_spent || 0) + sec });
  }
  function pomoStart(t) {
    const cur = pomoGet();
    if (cur && cur.phase === 'work') pomoCredit(cur.id, POMO_WORK - pomoLeft(cur));
    pomoSet({ id: t.id, title: t.title, phase: 'work', end: Date.now() + POMO_WORK, paused: null });
    if (S.isApp) ensureNativePermissions(false);
    else if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => {});
  }
  function pomoStop() {
    const st = pomoGet();
    if (!st) return;
    if (st.phase === 'work') {
      const ms = POMO_WORK - pomoLeft(st);
      pomoCredit(st.id, ms);
      if (ms >= 60000) toast(`Registrati ${spent(ms / 1000)} su «${st.title}»`);
    }
    pomoSet(null);
  }
  function pomoNotify(title, body) {
    beep();
    if (S.isApp) return; // sul telefono la notifica arriva dall'app (setReminders)
    if ('Notification' in window && Notification.permission === 'granted') navigator.serviceWorker?.ready.then((r) => r.showNotification(title, { body, tag: 'pomodoro' })).catch(() => {});
    toast(title + (body ? ': ' + body : ''));
  }
  function pomoTick() {
    const bar = $('#pomoBar');
    let st = pomoGet();
    if (st && st.paused == null && st.end <= Date.now()) {
      if (st.phase === 'work') {
        pomoCredit(st.id, POMO_WORK);
        roar();
        const end = st.end + POMO_BREAK;
        st = end > Date.now() ? { ...st, phase: 'break', end } : null;
        if (st) pomoNotify('Pomodoro finito', `25 min su «${st.title}». Pausa di 5 minuti.`);
      } else {
        st = null;
        pomoNotify('Pausa finita', 'Pronto per un altro pomodoro?');
      }
      pomoStore(st);
      S.scheduleNative();
      if (sheet.open) paintPomoField();
    }
    if (!st && bar.hidden) return;   // niente pomodoro: niente da aggiornare
    bar.hidden = !st;
    document.body.classList.toggle('pomoOn', !!st);
    if (!st) return;
    const left = Math.max(0, pomoLeft(st));
    const clock = `${pad(Math.floor(left / 60000))}:${pad(Math.floor(left / 1000) % 60)}`;
    bar.classList.toggle('break', st.phase === 'break');
    const html = `<span class="clock">${clock}</span><span class="what">${st.phase === 'break' ? 'Pausa' : esc(st.title)}</span>
      ${st.phase === 'work' ? `<button data-pomo="${st.paused != null ? 'resume' : 'pause'}">${st.paused != null ? 'Riprendi' : 'Pausa'}</button>` : ''}
      <button data-pomo="stop">${st.phase === 'break' ? 'Salta' : 'Ferma'}</button>`;
    if (bar.dataset.h !== html) { bar.innerHTML = html; bar.dataset.h = html; }
  }
  $('#pomoBar').addEventListener('click', (e) => {
    const a = e.target.closest('[data-pomo]')?.dataset.pomo;
    const st = pomoGet();
    if (!a || !st) return;
    if (a === 'pause') pomoSet({ ...st, paused: pomoLeft(st) });
    if (a === 'resume') pomoSet({ ...st, end: Date.now() + st.paused, paused: null });
    if (a === 'stop') pomoStop();
  });
  function paintPomoField() {
    if (!editing) return;
    const t = S.task(editing.id) || editing;
    const st = pomoGet();
    const mine = st && st.id === t.id && st.phase === 'work';
    $('#fSpent').textContent = t.time_spent >= 60 ? `Tempo lavorato: ${spent(t.time_spent)}` : 'Nessun pomodoro ancora.';
    $('#fPomo').textContent = mine ? 'Ferma' : 'Avvia 25 min';
    $('#fPomo').classList.toggle('primary', !mine);
  }
  $('#fPomo').addEventListener('click', () => {
    if (!editing) return;
    const st = pomoGet();
    if (st && st.id === editing.id && st.phase === 'work') return pomoStop();
    keepForm();
    pomoStart(S.task(editing.id) || editing);
    sheet.close();
  });

  // ── Promemoria per luogo ────────────────────────────────────
  // I luoghi salvati (Casa, Ufficio…) stanno sul dispositivo. L'avviso parte
  // dall'app Android; nel browser il luogo resta come informazione.
  const savedPlaces = () => { try { return JSON.parse(localStorage.getItem('raptor.places') || '[]'); } catch { return []; } };
  const setSavedPlaces = (l) => localStorage.setItem('raptor.places', JSON.stringify(l.slice(0, 30)));
  function paintPlace() {
    const list = savedPlaces();
    const cur = fPlace;
    const chips = list.map((p, i) => `<button type="button" class="chip" data-place="${i}" aria-pressed="${!!cur && cur.name === p.name && Number.isFinite(cur.lat)}">${ic('pin')}${esc(p.name)}</button>`);
    if (cur && !Number.isFinite(cur.lat)) chips.unshift(`<button type="button" class="chip" aria-pressed="true" disabled>${ic('pin')}${esc(cur.name)}?</button>`);
    chips.push(`<button type="button" class="chip" data-place="here">+ Qui</button>`);
    if (cur) chips.push(`<button type="button" class="chip" data-place="none">Nessuno</button>`);
    $('#fPlaces').innerHTML = chips.join('');
    $('#fPlaceOn').hidden = !cur;
    setSeg($('#fPlaceOn'), cur ? cur.on || 'arrive' : '');
    const h = $('#fPlaceHint');
    h.classList.remove('warn');
    h.hidden = !cur;
    if (!cur) return;
    if (!Number.isFinite(cur.lat)) { h.textContent = `Non conosco ancora «${cur.name}»: quando sei lì tocca + Qui, oppure scegli un luogo salvato.`; h.classList.add('warn'); }
    else if (!S.isApp) h.textContent = "L'avviso per luogo arriva sull'app Android (con la posizione consentita).";
    else { const st = nativeStatus() || {}; h.textContent = st.backgroundLocation ? `Avviso entro ${cur.radius || 200} m, anche ad app chiusa.` : 'Serve la posizione «sempre consentita» per avvisarti ad app chiusa.'; if (!st.backgroundLocation) h.classList.add('warn'); }
  }
  let locateCb = null;
  window.raptorLocated = (lat, lng) => { const cb = locateCb; locateCb = null; if (cb) cb(lat == null ? null : { lat, lng }); };
  function locateHere() {
    return new Promise((resolve) => {
      if (S.isApp && S.native?.locate) {
        const st = nativeStatus() || {};
        if (!st.location) { S.native.requestLocation(); return resolve(null); }
        if (locateCb) locateCb(null);
        locateCb = resolve; S.native.locate(); return;
      }
      if (!navigator.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition((p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude }), () => resolve(null), { enableHighAccuracy: true, timeout: 15000 });
    });
  }
  $('#fPlaces').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-place]');
    if (!b) return;
    byHand.add('place');
    const k = b.dataset.place;
    if (k === 'none') fPlace = null;
    else if (k === 'here') {
      toast('Cerco la posizione…');
      const di = editing, pos = await locateHere();
      if (editing !== di || !sheet.open) return; // intanto si è aperto altro
      if (!pos) return toast(S.isApp ? 'Consenti la posizione e riprova' : 'Posizione non disponibile (serve HTTPS e il permesso)');
      const name = (fPlace && !Number.isFinite(fPlace.lat) ? fPlace.name : '') || (prompt('Nome del luogo (es. Casa, Ufficio)') || '').trim();
      if (!name) return;
      const l = savedPlaces().filter((p) => p.name.toLowerCase() !== name.toLowerCase());
      l.unshift({ name, lat: pos.lat, lng: pos.lng, radius: 200 });
      setSavedPlaces(l);
      fPlace = { name, lat: pos.lat, lng: pos.lng, radius: 200, on: fPlace?.on || 'arrive' };
      toast(`Luogo «${name}» salvato`);
    } else {
      const p = savedPlaces()[Number(k)];
      if (p) fPlace = { ...p, on: fPlace?.on || 'arrive' };
    }
    paintPlace();
    if (!editing) liveParse();
  });
  $('#fPlaceOn').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b && fPlace) { byHand.add('place'); fPlace = { ...fPlace, on: b.dataset.v }; paintPlace(); } });

  // ── Dettatura ───────────────────────────────────────────────
  // App Android: riconoscimento vocale di sistema. Browser: Web Speech API
  // (Chrome ed Edge). Il testo passa poi dallo stesso «scrivi come parli».
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const voiceOk = () => !!(S.native?.listen || SR);
  let rec = null;
  let voiceTarget = 'sheet';
  function voiceText(text) {
    $('#fMic').classList.remove('on');
    $('#qMic').classList.remove('on');
    if (!text) return;
    const inp = voiceTarget === 'quick' ? $('#quick') : $('#fTitle');
    inp.value = (inp.value.trim() ? inp.value.trim() + ' ' : '') + text;
    if (voiceTarget === 'quick') paintQuick(); else liveParse();
    inp.focus();
  }
  window.raptorVoice = (text) => { if (text === null) toast('Riconoscimento vocale non disponibile'); voiceText(text); };
  $('#qMic').hidden = !voiceOk();
  $('#qMic').addEventListener('click', () => startVoice('quick'));
  $('#fMic').addEventListener('click', () => startVoice('sheet'));
  function startVoice(target) {
    voiceTarget = target;
    const btn = target === 'quick' ? $('#qMic') : $('#fMic');
    if (S.native?.listen) { btn.classList.add('on'); return S.native.listen(); }
    if (!SR) return;
    if (rec) { rec.stop(); return; }
    rec = new SR();
    rec.lang = 'it-IT'; rec.interimResults = false; rec.maxAlternatives = 1;
    rec.onresult = (e) => voiceText(e.results[0][0].transcript);
    rec.onerror = (e) => { if (e.error !== 'aborted' && e.error !== 'no-speech') toast('Dettatura: ' + (e.error === 'not-allowed' ? 'microfono non consentito' : e.error)); };
    rec.onend = () => { rec = null; btn.classList.remove('on'); };
    btn.classList.add('on');
    rec.start();
  }
  // Comandi dei widget Android, al primo avvio o ad app già aperta.
  let widgetReady = false;
  let widgetDopo = null; // task o evento visto nel widget ma non ancora arrivato qui: si apre dopo il sync
  // Come Indietro, finché non resta la pagina. Un task nuovo o in modifica fuori dal Foglio non si
  // perde: resta aperto lui. Il Foglio si può tenere, perché openTask lo salva prima di cambiare task.
  const bozzaAggiunta = () => qa.open && !!($('#quick').value + $('#qaNotes').value).trim();
  function chiudiFogli(foglio = false) {
    for (let i = 0; i < 9; i++) {
      const alto = [...document.querySelectorAll('dialog[open]')].pop();
      if (!alto || (foglio && alto === sheet && fg.on)) return true;
      if ((sheet.open && !fg.on) || (alto === qa && bozzaAggiunta())) return false;
      window.raptorBack();
    }
    return false;
  }
  function apriDalWidget(command, id) {
    const task = command === 'task', x = task ? S.task(id) : S.event(id);
    if (!x) return false;
    // Dopo i «close» dei fogli appena chiusi.
    if (!x.deleted && chiudiFogli(task)) setTimeout(() => (task ? openTask : openEvent)(x), 50);
    return true;
  }
  S.onChange(() => {
    const w = widgetDopo;
    // Senza rete il sync può arrivare quando si sta già facendo altro.
    if (w && Date.now() - w.at > 15000) widgetDopo = null;
    if (!widgetDopo || (!apriDalWidget(w.command, w.value) && S.status().lastSync === w.sync)) return;
    widgetDopo = null;
  });
  window.raptorWidget = () => {
    if (!widgetReady) return false;
    const raw = S.native?.takeWidgetCommand?.();
    if (!raw) return false;
    const { command, value } = JSON.parse(raw);
    widgetDopo = null;
    if (command === 'today' && chiudiFogli()) go('oggi', { sel: null });
    if (command === 'inbox' && chiudiFogli()) go('progetto', { project: inboxKey() });
    if ((command === 'task' || command === 'event') && !apriDalWidget(command, value) && S.hasServer()) widgetDopo = { command, value, at: Date.now(), sync: S.status().lastSync };
    if (command === 'add' || command === 'voice') {
      const defaults = {};
      if (value === 'today') defaults.due_date = M.today();
      if (value.startsWith('project:')) {
        const p = S.project(value.slice(8));
        if (p && !p.deleted && !readOnly(p.id)) defaults.project_id = p.id;
      }
      if (value.startsWith('label:')) {
        const name = allLabels().find((l) => l.toLowerCase() === value.slice(6));
        if (name) defaults.labels = [name];
      }
      if (appNav()) {
        if (!sheet.open && !bozzaAggiunta()) apriAggiunta(defaults);
        if (command === 'voice' && qa.open) startVoice('quick');
      } else {
        if (!sheet.open) openTask(null, defaults);
        if (command === 'voice' && sheet.open) startVoice('sheet');
      }
    }
    return true;
  };

  // ── Allegati (solo con il server) ───────────────────────────
  const blobUrls = [];
  const kb = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
  // ── Commenti e storico (sul server, come gli allegati) ──────
  let talkTab = 'comments', talkErr = false;
  const when = (ms) => { const d = new Date(ms); return `${relDate(M.ymd(d))} ${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const ACT_FIELD = { title: 'titolo', notes: 'note', status: 'stato', due_date: 'data', due_time: 'ora', start_date: 'inizio', deadline: 'scadenza', priority: 'priorità',
    assignees: 'assegnati', project_id: 'progetto', parent_id: 'task padre', repeat: 'ripetizione', repeat_from: 'ripetizione dal completamento', repeat_step: 'passo dei giorni feriali', remind: 'avviso', section_id: 'sezione', deps: 'dipendenze', place: 'luogo' };
  const ACT_DO = { created: 'ha creato il task', completed: 'l\'ha segnato fatto', reopened: 'l\'ha riaperto', deleted: 'l\'ha eliminato', restored: 'l\'ha ripristinato', commented: 'ha commentato' };
  function actValue(f, v) {
    if (v == null) return f === 'project_id' ? noProjectName('nessuno') : 'nessuno';
    if (f === 'status') return STATUS[v] || v;
    if (f === 'priority') return M.PRIORITY_LABEL[v] || 'nessuna';
    if (f === 'due_date' || f === 'deadline') return relDate(v).toLowerCase();
    return v;
  }
  async function paintTalk() {
    const box = $('#fTalk');
    if (!editing || $('#fTalkBox').hidden) { box.innerHTML = ''; return; }
    for (const b of $$('[data-talk]', $('#fTalkSeg'))) b.setAttribute('aria-pressed', String(b.dataset.talk === talkTab));
    $('#fCommentAdd').hidden = talkTab !== 'comments' || readOnly(editing.project_id);
    const id = editing.id, tab = talkTab;
    // Quelli di un altro task non restano a video, coi loro pulsanti, mentre si aspetta.
    if (box.dataset.di !== id + tab) { box.innerHTML = ''; box.dataset.di = id + tab; }
    const altro = () => !editing || editing.id !== id || talkTab !== tab;
    talkErr = false;
    try {
      if (talkTab === 'comments') {
        const { comments } = await S.api(`/api/tasks/${encodeURIComponent(id)}/comments`);
        if (altro()) return;
        const me = S.me() || ui.user?.id;
        const role = S.project(editing.project_id)?.role;
        const manage = !editing.project_id || role === 'owner' || role === 'admin';
        box.innerHTML = comments.map((c) => `<div class="cmt"><div class="hd"><b>${esc(c.author)}</b><span>${esc(when(c.created_at))}${c.updated_at > c.created_at + 1000 ? ' · modificato' : ''}</span><span class="sp"></span>
          ${c.user_id === me && !readOnly(editing.project_id) ? `<button type="button" data-cedit="${esc(c.id)}">Modifica</button>` : ''}${c.user_id === me || manage ? `<button type="button" data-cdrop="${esc(c.id)}">Elimina</button>` : ''}</div>
          <div class="bd">${mentionHtml(c.body, editing.project_id)}</div></div>`).join('') || '<p class="hint">Nessun commento.</p>';
        box._comments = comments;
      } else {
        const { activity } = await S.api(`/api/tasks/${encodeURIComponent(id)}/activity`);
        if (altro()) return;
        box.innerHTML = activity.map((a) => `<div class="act"><small>${esc(when(a.at))}</small><span><b>${esc(a.who)}</b> ${a.action === 'edited'
          ? 'ha cambiato ' + (a.detail || []).map((d) => esc(ACT_FIELD[d.f] || d.f) + ('v' in d ? ` (${esc(actValue(d.f, d.v))})` : '')).join(', ')
          : esc(ACT_DO[a.action] || a.action)}</span></div>`).join('') || '<p class="hint">Lo storico parte quando il progetto è condiviso.</p>';
      }
    } catch (err) {
      if (altro()) return;
      talkErr = true;
      box.innerHTML = `<p class="hint warn">${esc(err.message)}</p>`;
    }
  }
  // Il server è tornato mentre la scheda è aperta: commenti e allegati si rileggono.
  S.onChange(() => {
    const st = S.status();
    if (!talkErr || !sheet.open || !st.online || st.error) return;
    paintTalk();
    paintFiles();
  });
  $('#fTalkSeg').addEventListener('click', (e) => { const b = e.target.closest('[data-talk]'); if (b) { talkTab = b.dataset.talk; paintTalk(); } });
  // @nome nei commenti: evidenziato, e un elenco mentre si scrive.
  const talkPeople = (pid) => { const l = people(pid); return l.length ? l : [S.me() && { id: S.me(), name: ui.user?.displayName || ui.user?.username || '', username: ui.user?.username || '' }].filter(Boolean); };
  function mentionHtml(text, pid) {
    const who = talkPeople(pid);
    return esc(text).replace(/(^|[^\p{L}\p{N}._%+-])@([\p{L}\p{N}._-]{2,40})/gu, (m, pre, k) => (P.findPerson(k.replace(/[._-]+$/, ''), who) ? `${pre}<b class="ment">@${k}</b>` : m));
  }
  function mentionAt() {
    const ta = $('#fComment');
    const m = ta.value.slice(0, ta.selectionStart).match(/(?:^|\s)@([\p{L}\p{N}._-]{0,40})$/u);
    return m ? { key: m[1], from: ta.selectionStart - m[1].length } : null;
  }
  function paintMention() {
    const box = $('#fMention'), at = editing && mentionAt();
    const k = at ? at.key.toLowerCase() : '';
    const hits = at ? talkPeople(editing.project_id).filter((p) => !k || (p.username || '').toLowerCase().startsWith(k) || p.name.toLowerCase().split(/\s+/).some((w) => w.startsWith(k))).slice(0, 6) : [];
    box.hidden = !hits.length;
    box.innerHTML = hits.map((p) => `<button type="button" class="chip" data-ment="${esc(p.username)}"><span class="av">${esc(initials(p.name))}</span>${esc(p.name)}</button>`).join('');
  }
  $('#fComment').addEventListener('input', paintMention);
  $('#fMention').addEventListener('mousedown', (e) => e.preventDefault());
  $('#fMention').addEventListener('click', (e) => {
    const b = e.target.closest('[data-ment]'), at = mentionAt();
    if (!b || !at) return;
    const ta = $('#fComment'), end = ta.selectionStart, ins = b.dataset.ment + ' ';
    ta.value = ta.value.slice(0, at.from) + ins + ta.value.slice(end);
    ta.selectionStart = ta.selectionEnd = at.from + ins.length;
    ta.focus(); paintMention();
  });
  let sendingComment = false;
  async function sendComment() {
    const body = $('#fComment').value.trim();
    if (!body || !editing || sendingComment) return;
    sendingComment = true;
    // Durante l'attesa si può aprire un altro task: il commento resta di questo,
    // anche se il sync gli ha cambiato id.
    let id = editing.id;
    try {
      const { moved } = await S.syncAll();
      id = moved[id] || id;
      await S.api(`/api/tasks/${encodeURIComponent(id)}/comments`, { body: { body } });
      // Quello scritto nel frattempo non si cancella.
      if (editing?.id === id && $('#fComment').value.trim() === body) $('#fComment').value = '';
      paintMention();
      paintTalk();
    } catch (err) { toast(err.message); }
    sendingComment = false;
  }
  $('#fCommentSend').addEventListener('click', sendComment);
  $('#fComment').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendComment(); } });
  $('#fTalk').addEventListener('click', async (e) => {
    const ed = e.target.closest('[data-cedit]'), dr = e.target.closest('[data-cdrop]');
    try {
      if (ed) {
        const c = ($('#fTalk')._comments || []).find((x) => x.id === ed.dataset.cedit);
        const v = c && prompt('Modifica il commento', c.body);
        if (v && v.trim() && v !== c.body) { await S.api(`/api/comments/${encodeURIComponent(c.id)}`, { method: 'PATCH', body: { body: v } }); paintTalk(); }
      }
      if (dr && confirm('Eliminare il commento?')) { await S.api(`/api/comments/${encodeURIComponent(dr.dataset.cdrop)}`, { method: 'DELETE' }); paintTalk(); }
    } catch (err) { toast(err.message); }
  });

  async function paintFiles() {
    const box = $('#fFiles');
    while (blobUrls.length) URL.revokeObjectURL(blobUrls.pop());
    box.innerHTML = '';
    if (!editing || $('#fFilesBox').hidden) return;
    const id = editing.id;
    let list = [];
    try { ({ attachments: list } = await S.api(`/api/tasks/${encodeURIComponent(id)}/attachments`)); } catch { list = []; }
    if (!editing || editing.id !== id) return;
    $('#lblFiles').textContent = list.length ? `Allegati · ${list.length}` : 'Allegati';
    // Nel Foglio la riga Allegati compare (o torna chip) quando arriva l'elenco.
    if (fg.on && !fg.aperti.has('allegati') && !!$('[data-fgv="allegati"]', sheet) !== list.length > 0) setTimeout(fgDisegna);
    box.innerHTML = list.map((a) => `<div class="file" data-file="${esc(a.id)}">
      ${/^image\//.test(a.mime) ? `<img class="thumb" alt="" data-thumb="${esc(a.id)}">` : `<span class="thumb ext">${esc((a.name.split('.').pop() || '').slice(0, 4).toUpperCase())}</span>`}
      <button type="button" class="fname" data-fopen="${esc(a.id)}"><b>${esc(a.name)}</b><small>${kb(a.size)}</small></button>
      <button type="button" class="iconBtn" data-fdel="${esc(a.id)}" aria-label="Elimina ${esc(a.name)}">${ic('close')}</button></div>`).join('');
    for (const a of list.filter((x) => /^image\//.test(x.mime))) {
      S.fetchRaw('/api/attachments/' + a.id).then((r) => r.blob()).then((b) => {
        const u = URL.createObjectURL(b); blobUrls.push(u);
        const img = box.querySelector(`[data-thumb="${CSS.escape(a.id)}"]`);
        if (img) img.src = u;
      }).catch(() => {});
    }
    box._list = list;
  }
  $('#fFileIn').addEventListener('change', async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!editing || !files.length) return;
    let id = editing.id;
    try {
      keepForm();
      const { moved } = await S.syncAll();
      id = moved[id] || id;
      let n = 0;
      for (const f of files) {
        if (f.size > 25 * 1048576) { toast(`${f.name}: troppo grande (max 25 MB)`); continue; }
        await S.fetchRaw(`/api/tasks/${encodeURIComponent(id)}/attachments`, { method: 'POST', body: f,
          headers: { 'Content-Type': 'application/octet-stream', 'X-Mime': f.type || 'application/octet-stream', 'X-Filename': encodeURIComponent(f.name) } });
        n++;
      }
      if (n) toast(n === 1 ? 'File allegato' : `${n} file allegati`);
    } catch (err) { toast(err.message); }
    paintFiles();
  });
  $('#fFiles').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-fdel]');
    if (del) {
      const a = ($('#fFiles')._list || []).find((x) => x.id === del.dataset.fdel);
      if (a && confirm(`Eliminare «${a.name}»?`)) { await S.api('/api/attachments/' + a.id, { method: 'DELETE' }).catch((err) => toast(err.message)); paintFiles(); }
      return;
    }
    const op = e.target.closest('[data-fopen]');
    if (!op) return;
    const a = ($('#fFiles')._list || []).find((x) => x.id === op.dataset.fopen);
    if (!a) return;
    if (!S.isApp) return window.open('/api/attachments/' + encodeURIComponent(a.id), '_blank', 'noopener');
    // Nell'app: le immagini si aprono qui; gli altri file dal browser.
    if (!/^image\//.test(a.mime)) return toast('Apri questo file dal browser');
    try {
      const u = URL.createObjectURL(await (await S.fetchRaw('/api/attachments/' + a.id)).blob());
      const el = document.createElement('div');
      el.className = 'viewer';
      el.innerHTML = `<img src="${u}" alt="${esc(a.name)}"><button class="btn">Chiudi</button>`;
      el.addEventListener('click', () => { URL.revokeObjectURL(u); el.remove(); });
      document.body.appendChild(el);
    } catch (err) { toast(err.message); }
  });

  // ── Import da Todoist ───────────────────────────────────────
  // Da file CSV (Todoist › progetto › Esporta come CSV, uno per progetto) o,
  // con il server, dall'API con il token personale. Lo salva S.importTodoist.
  function openImport() {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null;
    const api = S.hasServer();
    body.innerHTML = head('Importa da Todoist', openIntegrations) + `<div class="setList copia">
      <div class="setRow"><div class="txt"><b>Da file CSV</b><small>In Todoist apri un progetto › ⋯ › Esporta come modello › File CSV. Puoi scegliere più file: ognuno diventa un progetto.</small></div>
        <label class="btn sm primary fileBtn"><input type="file" id="impCsv" accept=".csv,text/csv" multiple class="sr">Scegli file</label></div>
      ${api ? `<div class="setRow"><div class="txt"><b>Tutto, dall'account</b><small>Todoist › Impostazioni › Integrazioni › Sviluppatore › Token API. Il token serve solo ora e non viene salvato.</small></div></div><form class="setList" id="impApi">
        <label class="sr" for="impTok">Token API di Todoist</label><input class="inp" id="impTok" placeholder="Token API di Todoist" autocomplete="off" required>
        <button class="btn primary" type="submit">Importa tutto</button></form>` : ''}
      <p class="hint" id="impOut" hidden></p>
      <p class="hint">Raptor non è creato, affiliato né supportato da Todoist.</p></div>`;
    const out = (msg) => { const o = $('#impOut', body); o.hidden = false; o.textContent = msg; };
    const done = (r) => { out(`Importati ${r.n} task in ${r.projects} ${r.projects === 1 ? 'progetto' : 'progetti'}${r.sections ? ` e ${r.sections} ${r.sections === 1 ? 'sezione' : 'sezioni'}` : ''}.${r.skipped ? ` ${r.skipped} c'erano già.` : ''}`); toast(`Importati ${r.n} task`); };
    $('#impCsv', body).addEventListener('change', async (e) => {
      const tot = { n: 0, skipped: 0, projects: 0, sections: 0 };
      try {
        for (const f of e.target.files) {
          const r = S.importTodoist(RaptorImport.fromCsv(await f.text(), f.name.replace(/\.csv$/i, '').replace(/[_]+/g, ' '), { parse: (x, o) => RaptorParse.parse(x, o) }));
          tot.n += r.n; tot.skipped += r.skipped; tot.projects += r.projects; tot.sections += r.sections;
        }
        done(tot);
      } catch (err) { out(err.message); }
      e.target.value = '';
    });
    $('#impApi', body)?.addEventListener('submit', once(async (e) => {
      e.preventDefault();
      out('Leggo i task da Todoist…');
      try { done(S.importTodoist(RaptorImport.fromApi(await S.api('/api/import/todoist', { body: { token: $('#impTok', body).value } })))); } catch (err) { out(err.message); }
    }));
    if (!side.open) side.showModal();
  }

  // ── Copia dei propri dati ───────────────────────────────────
  // Esporta tutto in un file .zip e lo rilegge (backup.js fa il lavoro).
  // raptor.copy, sul dispositivo: at = ultima copia fatta da qui, later =
  // fino a quando non ripetere l'invito.
  const Backup = window.RaptorBackup;
  function copyState() { try { return JSON.parse(localStorage.getItem('raptor.copy') || '{}') || {}; } catch { return {}; } }
  // A memoria piena non si salva: la copia appena fatta è riuscita lo stesso.
  const setCopyState = (x) => { try { localStorage.setItem('raptor.copy', JSON.stringify({ ...copyState(), ...x })); } catch (e) { console.warn('setCopyState', e); } };
  // In Oggi si invita a fare una copia, finché da questo dispositivo non c'è.
  function copyHtml() {
    const c = copyState();
    if ((c.at && c.complete !== false) || (c.later || 0) > Date.now() || !S.allTasks().length) return '';
    return `<section class="copyCard" aria-label="Copia dei dati"><div class="txt"><b>Fai una copia dei tuoi dati</b><small>Scarica un file con task, promemoria personali, progetti, sezioni, eventi e sveglie.</small></div>
      <div class="btns"><button class="btn sm" data-act="copyLater">Più tardi</button><button class="btn sm primary" data-act="copyNow">Esporta</button></div></section>`;
  }
  // Salva il file dove sceglie l'utente. Nell'app lo scrive Android, a pezzi:
  // la WebView non sa scaricare un file creato dalla pagina. false: annullato.
  async function saveFile(name, blob) {
    if (!S.native?.saveStart) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      return true;
    }
    const chosen = await new Promise((resolve) => { window.raptorSave = resolve; S.native.saveStart(name, blob.type); });
    delete window.raptorSave;
    if (chosen === 'error') throw new Error('Non riesco a scrivere in quella posizione: scegline un\'altra');
    if (chosen !== 'ok') return false;
    let ok = true;
    try {
      const STEP = 3 << 18; // multiplo di 3: ogni pezzo è un base64 intero
      for (let at = 0; ok && at < blob.size; at += STEP) {
        const part = blob.slice(at, at + STEP);
        const b64 = await new Promise((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
          r.onerror = () => reject(r.error);
          r.readAsDataURL(part);
        });
        ok = S.native.saveChunk(b64);
      }
    } catch (e) { ok = false; console.warn('saveFile', e); }
    if (!S.native.saveEnd(ok)) throw new Error('Il file non è stato salvato: controlla lo spazio libero');
    return true;
  }
  // Una copia o un ripristino alla volta, anche se si chiude e riapre il pannello.
  let copyBusy = false;
  const many = (n, one, more) => `${n.toLocaleString('it-IT')} ${n === 1 ? one : more}`;
  // Cosa è cambiato, collegando un server, nei dati che erano sul telefono. Si dice
  // una volta, a invio finito, e fuori dal giro degli ascoltatori: alert() blocca.
  function sayLost() {
    const lost = !S.pending() && S.takeLost();
    if (!lost) return;
    const text = [
      lost.deleted && many(lost.deleted, 'elemento della copia era stato eliminato sul server: resta eliminato.', 'elementi della copia erano stati eliminati sul server: restano eliminati.'),
      lost.hidden && many(lost.hidden, 'elemento di un progetto condiviso non è più accessibile con questo account: l\'ho tolto dal telefono.', 'elementi di progetti condivisi non sono più accessibili con questo account: li ho tolti dal telefono.'),
      lost.copies && many(lost.copies, 'elemento è stato salvato come copia nuova: sul server l\'originale è di un\'altra persona o sta in un altro posto.', 'elementi sono stati salvati come copie nuove: sul server gli originali sono di un\'altra persona o stanno in un altro posto.'),
      lost.denied && many(lost.denied, 'modifica non è stata salvata: non hai il permesso di scrivere in quel progetto. L\'elemento è tornato com\'è sul server.', 'modifiche non sono state salvate: non hai il permesso di scrivere in quei progetti. Gli elementi sono tornati come sono sul server.'),
      lost.limit && many(lost.limit, `promemoria non è stato salvato: una persona può averne al massimo ${M.MAX_REMINDERS}. Il task c'è lo stesso.`, `promemoria non sono stati salvati: una persona può averne al massimo ${M.MAX_REMINDERS}. I task ci sono lo stesso.`),
    ].filter(Boolean).join('\n');
    setTimeout(() => alert(text), 0);
  }
  const keptText = (n) => many(n, 'elemento più recente resta solo su questo dispositivo: non hai il permesso di salvarlo sul server.', 'elementi più recenti restano solo su questo dispositivo: non hai il permesso di salvarli sul server.');
  const savedDetails = (p) => [
    p.localCounts.places && many(p.localCounts.places, 'luogo salvato', 'luoghi salvati'),
    p.prefs && 'preferenze dei progetti',
    p.personal && 'ordine a mano e parti compresse',
  ];
  // Mentre lavora si può solo chiudere: Indietro diventa «Chiudi», resta in vista e
  // prende il fuoco, che andrebbe perso con il pulsante appena spento.
  function copyWait(body, back, on) {
    if (!back.isConnected) return; // intanto si è passati ad altro
    for (const x of $$('button, input', body)) if (x !== back && !x.matches('[data-side-close], [data-side-back]')) x.disabled = on;
    const prev = $('#resPrev', body);
    if (prev) prev.hidden = on;
    back.textContent = on || !sideParent ? 'Chiudi' : 'Indietro';
    if (on) back.focus();
  }
  function openExport(backTo = null) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    const srv = S.hasServer();
    body.innerHTML = head('Esporta i miei dati', backTo) + `<div class="setList copia">
      <p>Un file .zip con tutto quello che vedi in Raptor: task (anche fatti), progetti e sezioni, eventi, sveglie, modelli${srv ? ', commenti, allegati e i progetti che altri condividono con te' : ''}.</p>
      <p class="hint">Nel file non ci sono password, chiavi o collegamenti ad altri servizi, ma i tuoi dati sono leggibili da chi lo apre: conservalo in un posto sicuro.</p>
      <div class="btns"><button type="button" class="btn" data-exp="back">${backTo ? 'Indietro' : 'Chiudi'}</button><button type="button" class="btn primary" data-exp="all">Esporta</button></div>
      <p class="hint" id="expOut" role="status" hidden></p>
      <div class="btns" id="expLess" hidden><button type="button" class="btn sm" data-exp="less">Esporta i dati di questo dispositivo</button></div></div>`;
    const back = $('[data-exp="back"]', body);
    let working = false;
    const out = (msg, warn = false) => { const o = $('#expOut', body); if (!o) return; o.hidden = false; o.className = warn ? 'hint warn' : 'hint'; o.textContent = msg; };
    body.onclick = async (e) => {
      const b = e.target.closest('[data-exp]');
      if (!b) return;
      if (b.dataset.exp === 'back') return working ? side.close() : sideBack();
      if (copyBusy) return out('Un\'altra copia o un ripristino è ancora in corso: aspetta che finisca.', true);
      copyBusy = working = true;
      copyWait(body, back, true);
      try {
        const parse = (k) => { try { return JSON.parse(localStorage.getItem(k) || '[]'); } catch { return []; } };
        const r = await Backup.exportAll(S, { extras: b.dataset.exp === 'all', version: S.native?.appVersion?.() || '', onStep: out, local: { places: parse('raptor.places') } });
        out('Salvo il file…');
        if (await saveFile(r.name, r.blob)) {
          setCopyState({ at: Date.now(), complete: r.complete });
          const c = r.counts;
          out(`Esportati ${many(c.tasks, 'task', 'task')}, ${many(c.projects, 'progetto', 'progetti')}${c.sections ? `, ${many(c.sections, 'sezione', 'sezioni')}` : ''}, ${many(c.events, 'evento', 'eventi')}, ${many(c.alarms, 'sveglia', 'sveglie')}, ${many(c.filters, 'filtro', 'filtri')}${srv && b.dataset.exp === 'all' ? `, ${many(c.comments, 'commento', 'commenti')}, ${many(c.attachments, 'allegato', 'allegati')}` : ''} e ${many(c.templates, 'modello', 'modelli')}${srv && b.dataset.exp !== 'all' ? ', senza commenti, allegati e modelli del server,' : ''} in ${r.name}.${r.missing.length ? ` Questi allegati sono mancanti o incompleti: ${r.missing.join(', ')}.` : ''}`, !r.complete);
          render();
        } else out('Esportazione annullata: nessun file salvato.');
      } catch (err) {
        out(err.status === 404 ? 'Il server è di una versione precedente e non sa dare commenti, allegati e modelli.' : err.message, true);
        // 409: il server è più nuovo di quest'app, e una copia ridotta perderebbe dei dati.
        if (srv && err.status !== 409 && $('#expLess', body)) $('#expLess', body).hidden = false;
        if (!side.open || !$('#expOut', body)) toast('Esportazione non riuscita');
      }
      copyBusy = working = false;
      copyWait(body, back, false);
    };
    if (!side.open) side.showModal();
  }
  function openRestore() {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    // Nell'app il selettore di Android oscura gli .zip che altre app hanno
    // salvato con un altro tipo: si può scegliere qualsiasi file.
    body.innerHTML = head('Ripristina da una copia', openData) + `<div class="setList copia">
      <div class="setRow"><div class="txt"><b>File della copia</b><small>Il file raptor-….zip esportato da Raptor.</small></div>
        <label class="btn sm primary fileBtn"><input type="file" id="resFile" ${S.isApp ? '' : 'accept=".zip,application/zip"'} class="sr">Scegli file</label></div>
      <p class="hint" id="resOut" role="status" hidden></p><div class="setList" id="resPrev"></div>
      <div class="btns"><button type="button" class="btn" data-res="back">Indietro</button></div></div>`;
    const out = (msg, warn = false) => { const o = $('#resOut', body); if (!o) return; o.hidden = !msg; o.className = warn ? 'hint warn' : 'hint'; o.textContent = msg; };
    let doc = null, chk = null, working = false;
    const back = $('[data-res="back"]', body);
    const LINES = [['projects', 'Progetti'], ['sections', 'Sezioni'], ['tasks', 'Task'], ['reminders', 'Promemoria'], ['events', 'Eventi'], ['alarms', 'Sveglie'], ['filters', 'Filtri']];
    const overwrite = () => !!$('#resOver', body)?.checked;
    // Una copia parziale: gli allegati che mancano, se il file li elenca.
    const partial = ({ missing: m }) => (m.length
      ? `Questa copia è parziale: ${m.length === 1 ? 'manca un allegato' : `mancano ${m.length.toLocaleString('it-IT')} allegati`} (${m.slice(0, 5).map((a) => esc(a.name || 'senza nome')).join(', ')}${m.length > 5 ? ` e altri ${(m.length - 5).toLocaleString('it-IT')}` : ''}).`
      : 'Questa copia è parziale. Possono mancare commenti, allegati, modelli o altri dati del server.');
    function draw(over) {
      const p = chk.preview(over);
      const tot = (k) => LINES.reduce((n, [x]) => n + p.stats[x][k], 0);
      const line = (label, s) => `<div class="setRow"><div class="txt"><b>${label}</b><small>${[s.add && `${s.add.toLocaleString('it-IT')} da aggiungere`, s.change && `${many(s.change, 'diverso', 'diversi')}, ${over ? (s.change === 1 ? 'torna' : 'tornano') + ' come nella copia' : s.change === 1 ? "resta com'è" : 'restano come sono'}`,
        s.same && `${many(s.same, 'uguale', 'uguali')}`, s.locked && `${s.locked.toLocaleString('it-IT')} in sola lettura, non si toccano`].filter(Boolean).join(' · ') || 'Nessuno nella copia'}</small></div></div>`;
      const extra = [
        p.comments.length && many(p.comments.length, 'commento', 'commenti'),
        p.attachments.length && many(p.attachments.length, 'allegato', 'allegati'),
        p.templates.length && many(p.templates.length, 'modello', 'modelli'),
        ...savedDetails(p),
      ].filter(Boolean);
      const todo = tot('add') + extra.length + p.resent + (over ? tot('change') : 0);
      $('#resPrev', body).innerHTML = `${LINES.map(([k, l]) => line(l, p.stats[k])).join('')}
        ${extra.length ? `<div class="setRow"><div class="txt"><b>Altri dati da ripristinare</b><small>${extra.join(' · ')}</small></div></div>` : ''}
        ${p.resent ? `<p class="hint">${many(p.resent, 'elemento qui è più recente che sul server: lo rimando.', 'elementi qui sono più recenti che sul server: li rimando.')}</p>` : ''}
        ${p.kept ? `<p class="hint warn">${keptText(p.kept)}</p>` : ''}
        ${p.left ? `<p class="hint warn">Nella copia ci sono anche commenti o allegati (${p.left}): hanno bisogno di un server. Se ne colleghi uno, ripeti il ripristino con lo stesso file.</p>` : ''}
        ${doc.format === 1 ? '<p class="hint">È una copia di una versione precedente: le colonne del Kanban diventano sezioni e i task senza progetto vanno in In arrivo.</p>' : ''}
        ${doc.complete ? '' : `<p class="hint warn">${partial(doc)}</p>`}
        ${over || tot('change') || p.prefsOverwrite ? `<label class="chkRow"><input type="checkbox" id="resOver" ${over ? 'checked' : ''}> Riporta anche gli elementi diversi a com'erano nella copia. Le modifiche fatte dopo si perdono${p.others ? ', anche quelle degli altri nei progetti condivisi' : ''}.</label>` : ''}
        <p class="hint">Quello che non è nella copia resta dov'è: il ripristino non elimina nulla. Gli elementi eliminati dopo la copia tornano.</p>
        <div class="btns"><button type="button" class="btn primary" data-res="go" ${todo ? '' : 'disabled'}>${todo ? 'Ripristina' : 'Niente da ripristinare'}</button></div>`;
    }
    body.onchange = async (e) => {
      if (e.target.id === 'resOver') { draw(e.target.checked); return $('#resOver', body)?.focus(); }
      if (e.target.id !== 'resFile') return;
      if (copyBusy) return out('Un\'altra copia o un ripristino è ancora in corso: aspetta che finisca.', true);
      const f = e.target.files[0];
      if (!f) return;
      copyBusy = true;
      $('#resPrev', body).innerHTML = '';
      try {
        out('Controllo il file…');
        doc = await Backup.read(f);
        chk = await Backup.check(S, doc, { storage: localStorage });
        if (!body.contains(e.target)) return;
        const when = doc.date ? `di ${longDate(doc.date)} ${doc.date.slice(0, 4)}${doc.time ? ', ore ' + doc.time : ''}` : '';
        out(`Copia ${when}${doc.user ? `, di ${doc.user.name || doc.user.username}` : ''}. Ecco cosa cambia:`);
        draw(false);
      } catch (err) { out(err.message, true); }
      finally { copyBusy = false; e.target.value = ''; }
    };
    body.onclick = async (e) => {
      const b = e.target.closest('[data-res]');
      if (!b) return;
      if (b.dataset.res === 'back') return working ? side.close() : sideBack();
      if (copyBusy) return;
      copyBusy = working = true;
      const over = overwrite();
      copyWait(body, back, true);
      try {
        const r = await Backup.restore(S, doc, { overwrite: over, onStep: out, storage: localStorage, previewIds: chk.here.ids });
        const sum = (k) => LINES.reduce((n, [x]) => n + r.stats[x][k], 0);
        const done = [
          sum('add') && many(sum('add'), 'elemento aggiunto', 'elementi aggiunti'),
          over && sum('change') && `${many(sum('change'), 'riportato', 'riportati')} alla copia`,
          r.comments && many(r.comments, 'commento', 'commenti'),
          r.attachments && many(r.attachments, 'allegato', 'allegati'),
          r.templates && many(r.templates, 'modello', 'modelli'),
          ...savedDetails(r),
        ].filter(Boolean);
        const more = [
          r.copied && many(r.copied, 'elemento è stato salvato come copia nuova: sul server l\'originale è di un\'altra persona.', 'elementi sono stati salvati come copie nuove: sul server gli originali sono di un\'altra persona.'),
          r.resent && many(r.resent, 'elemento più recente è stato rimandato al server.', 'elementi più recenti sono stati rimandati al server.'),
          r.kept && keptText(r.kept),
          r.trashed && many(r.trashed, 'task aggiunto sta in un progetto nel cestino: per vederlo ripristina il progetto.', 'task aggiunti stanno in un progetto nel cestino: per vederli ripristina il progetto.'),
          r.edited && many(r.edited, 'commento modificato dopo la copia è rimasto com\'è.', 'commenti modificati dopo la copia sono rimasti come sono.'),
          r.localSkipped.places && many(r.localSkipped.places, 'luogo non aggiunto: ce n\'è già uno con lo stesso nome, o sono già 30.', 'luoghi non aggiunti: ce ne sono già con lo stesso nome, o sono già 30.'),
        ].filter(Boolean);
        const title = r.failed.length ? 'Ripristino parziale' : 'Ripristino finito';
        const prev = $('#resPrev', body);
        if (prev) prev.innerHTML = '';
        out(`${title}${done.length ? ' · ' + done.join(', ') : ''}.${more.map((x) => ' ' + x).join('')}${r.failed.length ? ' Non riusciti: ' + r.failed.join('; ') : ''}`, !!r.failed.length);
        toast(title);
        render();
      } catch (err) {
        out(`${err.message}.${err.unchanged ? '' : ' Il ripristino non è completo: ripetilo con lo stesso file, quello che c\'è già non si raddoppia.'}`, true);
        // Il messaggio non si vede: pannello chiuso, o passato ad altro.
        if (!side.open || !$('#resOut', body)) toast('Ripristino non riuscito');
      }
      copyBusy = working = false;
      copyWait(body, back, false);
    };
    if (!side.open) side.showModal();
  }

  // ── Registro delle attività ─────────────────────────────────
  // Tutto quello che è stato creato, modificato, completato o eliminato, dal
  // più recente. Con il server lo tiene lui (tutti i dispositivi, email,
  // notifiche); senza, il telefono. Si scarica come CSV o testo.
  const A = window.RaptorActivity;
  const actCtx = {
    project: (id) => S.project(id)?.name || (id ? 'progetto eliminato' : noProjectName('nessuno')),
    // Un progetto vuoto nel registro: nell'app «In arrivo», fuori «—» (activity.js).
    noProject: () => noProjectName(null),
    task: (id) => S.task(id)?.title || 'task eliminato',
  };
  const ACT_KINDS = [['', 'Tutto'], ['tasks', 'Task'], ['projects', 'Progetti'], ['events', 'Eventi'], ['alarms', 'Sveglie'], ['filters', 'Filtri']];
  function saveText(name, text, mime) {
    if (S.native?.shareText) { S.native.shareText(name, text.length > 400000 ? text.slice(0, 400000) : text); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: mime }));
    a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  function openActivity(kind = '', back = null) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    let list = [], done = false, busy = false;
    body.innerHTML = head('Registro attività', back) + `<div class="setList">
      <p class="hint spieg">Task, progetti, eventi e sveglie creati, modificati, completati o eliminati${S.hasServer() ? ', da tutti i dispositivi' : ' su questo telefono'}. Si tiene un anno.</p>
      <div class="seg" role="group" aria-label="Mostra" id="actSeg">${ACT_KINDS.map(([k, l]) => `<button type="button" data-act-kind="${k}" aria-pressed="${k === kind}">${l}</button>`).join('')}</div>
      <div class="btns"><button type="button" class="btn sm" data-act-exp="csv">${S.native?.shareText ? 'Condividi CSV' : 'Scarica CSV'}</button><button type="button" class="btn sm" data-act-exp="txt">${S.native?.shareText ? 'Condividi testo' : 'Scarica testo'}</button></div>
      <div class="actList" id="actList" aria-live="polite"></div>
      <button type="button" class="btn sm" id="actMore" hidden>Carica le precedenti</button></div>`;
    const out = $('#actList', body), next = $('#actMore', body);
    const dayLabel = (ms) => { const d = M.ymd(new Date(ms)); return d === M.today() ? 'Oggi' : d === M.addDays(M.today(), -1) ? 'Ieri' : cap(longDate(d)); };
    const draw = () => {
      if (!list.length) { out.innerHTML = `<p class="hint">${busy ? 'Carico…' : 'Ancora niente da mostrare.'}</p>`; return; }
      let day = '';
      out.innerHTML = list.map((e) => {
        const dl = dayLabel(e.at);
        const h = dl !== day ? `<h3 class="setGroup">${esc((day = dl))}</h3>` : '';
        const live = e.kind === 'tasks' && S.task(e.item_id) && !S.task(e.item_id).deleted;
        const ch = (e.changes || []).map((c) => esc(A.changeText(c, actCtx))).join('<br>');
        const t = new Date(e.at);
        return h + `<div class="actItem act-${esc(e.action)}"><span class="actTime">${pad(t.getHours())}:${pad(t.getMinutes())}</span>
          <div class="txt"><span><i class="actTag">${esc(A.ACTION_LABEL[e.action] || e.action)}</i> <small>${esc((A.KIND_LABEL[e.kind] || e.kind).toLowerCase())}</small></span>
          ${live ? `<button type="button" class="actTitle" data-act-open="${esc(e.item_id)}">${esc(e.title || 'Senza titolo')}</button>` : `<b class="actTitle">${esc(e.title || 'Senza titolo')}</b>`}
          ${ch ? `<small>${ch}</small>` : ''}${e.source || e.who ? `<small class="actSrc">${esc([e.who, e.source].filter(Boolean).join(' · '))}</small>` : ''}</div></div>`;
      }).join('');
    };
    const more = async () => {
      if (busy || done) return;
      busy = true; draw();
      try {
        const got = await S.activity({ before: list.length ? list[list.length - 1].id : null, limit: 100, kind: kind || null });
        list.push(...got);
        done = got.length < 100;
      } catch (err) { toast(err.message); done = true; }
      busy = false;
      draw();
      next.hidden = done;
    };
    body.onclick = async (e) => {
      const k = e.target.closest('[data-act-kind]');
      if (k) return openActivity(k.dataset.actKind, back);
      const o = e.target.closest('[data-act-open]');
      if (o) { side.close(); return openTask(S.task(o.dataset.actOpen)); }
      if (e.target.closest('#actMore')) return more();
      const x = e.target.closest('[data-act-exp]');
      if (!x) return;
      x.disabled = true;
      try {
        const all = [];
        for (let i = 0; i < 20; i++) {
          const got = await S.activity({ before: all.length ? all[all.length - 1].id : null, limit: 5000, kind: kind || null });
          all.push(...got);
          if (got.length < 5000) break;
        }
        if (!all.length) { toast('Registro vuoto'); return; }
        const name = `raptor-attivita-${M.today()}`;
        if (x.dataset.actExp === 'csv') saveText(name + '.csv', A.toCsv(all, actCtx), 'text/csv;charset=utf-8');
        else saveText(name + '.txt', A.toText(all, actCtx), 'text/plain;charset=utf-8');
      } catch (err) { toast(err.message); } finally { x.disabled = false; }
    };
    if (!side.open) side.showModal();
    more();
  }

  // ── Scrivi in blocco ────────────────────────────────────────
  // Un task per riga, come nella barra in basso: si aggiungono tanti task in
  // una volta o si modificano quelli esistenti come testo (vedi bulk.js).
  const BK = window.RaptorBulk;
  // L'agenda di Prossimi carica i giorni scorrendo: lì contano tutti i task futuri, non solo quelli a schermo.
  function visibleTasks() {
    // Chiudendo la ricerca con T a schermo ci sono ancora i risultati: valgono quelli.
    if (agendaOn() && $('#main .agenda')) return taskFuturiAgenda(M.today()).sort(byDue);
    return [...new Set($$('#main [data-open]').map((el) => el.dataset.open))].map((id) => S.task(id)).filter((t) => t && !t.deleted);
  }
  // «Modifica come testo» e «Seleziona più task»: dalla Barra comandi e dal ☰ delle liste dell'app (#93).
  function editAsText() { openBulk({ tasks: visibleTasks() }); }
  function selectMore() {
    if (!$('#main [data-open]')) return toast('Nessun task qui');
    if (!selOn()) buzz(15);
    selAperta = true;
    paintSel();
  }
  const withChildren = (list) => { const out = [...list]; for (const t of list) for (const c of S.descendants(t.id)) if (!out.includes(c)) out.push(c); return out; };
  function openBulk(opts = {}) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    let editSet = withChildren((opts.tasks || []).filter((t) => t && !t.deleted));
    let plan = null, timer = null;
    const reminderBase = new Map();
    const capture = (list) => { for (const t of list) if (!reminderBase.has(t.id)) reminderBase.set(t.id, S.myReminders(t.id)); };
    capture(editSet);
    const reminders = (id) => reminderBase.get(id);
    const original = new Set();
    const fmt = (list) => {
      const text = BK.format(list, { projects: S.projects(), reminders });
      for (const line of text.trimEnd().split('\n')) original.add(line.trim());
      return text;
    };
    const start = (editSet.length ? fmt(editSet) : '') + (opts.text ? opts.text.replace(/\r\n?/g, '\n').replace(/\n*$/, '\n') : '');
    body.innerHTML = head(editSet.length ? `Modifica ${editSet.length === 1 ? '1 task' : editSet.length + ' task'} come testo` : 'Scrivi in blocco', opts.back) + `<div class="setList">
      <p class="hint">Un task per riga, come nella barra: «venerdì alle 10 chiama Mario #lavoro p1». Righe rientrate: sottotask. <b>[x]</b> fatto, <b>[~]</b> in corso.
      Nelle righe con <b>{id}</b> il titolo è a sinistra di «|». A destra puoi cambiare anche i tuoi anticipi. Per gli istanti precisi apri il task.</p>
      <label class="sr" for="bkText">Task, uno per riga</label>
      <textarea class="inp bkText" id="bkText" spellcheck="false" autocapitalize="sentences" placeholder="Comprare toner domani #ufficio&#10;Rinnovo licenze 2027-01-15 p1&#10;Riunione fornitori venerdì alle 10&#10;  Preparare listino">${esc(start)}</textarea>
      <div class="btns"><button type="button" class="btn sm" data-bk="view">+ Task di questa vista</button></div>
      <label class="bkDel" id="bkDelBox" hidden><input type="checkbox" id="bkDel"> <span id="bkDelTxt"></span></label>
      <div class="bkPrev" id="bkPrev" aria-live="polite"></div>
      <div class="btns"><button type="button" class="btn primary grow" id="bkApply" disabled>Applica</button></div></div>`;
    side.classList.add('wide');
    const ta = $('#bkText', body);
    const summary = (f, written) => {
      const p = f.project_id ? S.project(f.project_id)?.name : f.project_name ? f.project_name + ' (nuovo)' : '';
      return [f.status && f.status !== 'todo' ? STATUS[f.status].toLowerCase() : '', f.due_date ? relDate(f.due_date).toLowerCase() + (f.due_time ? ' ' + f.due_time : '') : '',
        M.durationLabel(f), f.deadline ? 'entro ' + relDate(f.deadline).toLowerCase() : '',
        f.repeat && f.repeat !== 'none' ? M.repeatLabel(f.repeat, f).toLowerCase() : '', written.length ? descriviAvvisi(written, { ...f, due_date: f.due_date || M.today() }) : '',
        f.priority ? 'priorità ' + ['', 'alta', 'media', 'bassa'][f.priority] : '', p ? '#' + p : ''].filter(Boolean).join(' · ');
    };
    const change = (c) => (c.isNew ? `progetto: ${actCtx.project(c.from)} → ${c.to} (nuovo)` : A.changeText(c, actCtx));
    const paint = () => {
      plan = BK.plan(ta.value, { tasks: editSet, projects: S.projects(), sections: S.allSections(), project_id: composeDefaults().project_id || S.inbox()?.id || null, parse: P.parse, labels: allLabels(), peopleForProject: people, me: S.me(), reminders, original });
      const c = plan.counts;
      const del = $('#bkDel', body).checked;
      $('#bkDelBox', body).hidden = !plan.removed.length;
      $('#bkDelTxt', body).textContent = `Elimina ${plan.removed.length === 1 ? 'il task' : 'i ' + plan.removed.length + ' task'} di cui hai tolto la riga`;
      const n = c.new + c.edit + (del ? plan.removed.length : 0);
      const btn = $('#bkApply', body);
      btn.disabled = !n || c.error > 0;
      btn.textContent = c.error ? `${c.error === 1 ? '1 riga da correggere' : c.error + ' righe da correggere'}` : n ? 'Applica: ' + [c.new && `${c.new} ${c.new === 1 ? 'nuovo' : 'nuovi'}`, c.edit && `${c.edit} ${c.edit === 1 ? 'modificato' : 'modificati'}`, del && plan.removed.length && `${plan.removed.length} da eliminare`].filter(Boolean).join(', ') : 'Niente da cambiare';
      const rows = plan.items.filter((i) => i.type !== 'same').slice(0, 300).map((i) => {
        const what = i.type === 'error' ? esc(i.error) : i.type === 'new' ? esc(summary(i.fields, i.written) || 'senza data') : [
          ...i.changes.map((x) => change(x)),
          ...(i.reminderChanges?.remove.map((r) => 'Togli ' + BK.reminderText(r)) || []),
          ...(i.reminderChanges?.add.map((r) => 'Aggiungi ' + BK.reminderText(r)) || []),
        ].map(esc).join('<br>');
        const title = i.type === 'error' ? i.text.trim() : i.type === 'new' ? i.fields.title : i.task.title;
        return `<div class="bkRow bk-${i.type}"><span class="bkN">${i.n}</span><div class="txt"><span><i class="actTag">${{ new: i.parent ? 'Nuovo sottotask' : 'Nuovo', edit: 'Modifica', error: 'Da correggere' }[i.type]}</i> <b>${esc(title)}</b></span><small>${what}</small></div></div>`;
      });
      if (del) for (const t of plan.removed) rows.push(`<div class="bkRow bk-del"><span class="bkN">–</span><div class="txt"><span><i class="actTag">Elimina</i> <b>${esc(t.title)}</b></span></div></div>`);
      $('#bkPrev', body).innerHTML = rows.join('');
    };
    body.oninput = (e) => { if (e.target === ta) { clearTimeout(timer); timer = setTimeout(paint, 180); } };
    body.onchange = (e) => { if (e.target.id === 'bkDel') paint(); };
    body.onclick = (e) => {
      const b = e.target.closest('[data-bk]');
      if (b?.dataset.bk === 'view') {
        const known = new Set(editSet.map((t) => t.id));
        const add = withChildren(visibleTasks()).filter((t) => !known.has(t.id));
        if (!add.length) return toast('Nessun altro task in questa vista');
        editSet = [...editSet, ...add];
        capture(add);
        ta.value = ta.value.replace(/\n*$/, ta.value.trim() ? '\n' : '') + fmt(add);
        return paint();
      }
      // Il piano si rifà poco dopo l'ultimo tasto: qui serve quello del testo di adesso.
      if (e.target.closest('#bkApply')) { clearTimeout(timer); paint(); applyBulk(plan, $('#bkDel', body).checked); }
    };
    if (!side.open) side.showModal();
    paint();
    if (!opts.back) ta.focus();
  }
  side.addEventListener('close', () => side.classList.remove('wide'));
  function applyBulk(plan, del) {
    if (!plan || plan.counts.error) return;
    const d = composeDefaults();
    // Progetti nuovi: uno per nome, anche se compare in più righe.
    const made = new Map();
    const projectFor = (name) => {
      const k = name.toLowerCase();
      if (!made.has(k)) {
        made.set(k, S.saveProject({ name, color: freeColor() }).id);
      }
      return made.get(k);
    };
    // Annulla: i task nuovi si eliminano, quelli toccati tornano com'erano.
    const touched = new Set();
    for (const i of plan.items) if (i.type === 'edit') touched.add(i.id);
    if (del) for (const t of plan.removed) { touched.add(t.id); for (const c of S.descendants(t.id)) touched.add(c.id); }
    const snap = [...touched].map((id) => ({ ...S.task(id) }));
    const created = [], removedReminders = [], addedReminders = [];
    const idOf = new Map();
    let n = 0, edited = 0, closed = 0;
    for (const i of plan.items) {
      const f = i.fields;
      if (i.type === 'new') {
        const parent = i.parent ? (i.parent.type === 'new' ? idOf.get(i.parent) : i.parent.id) : null;
        const pt = parent ? S.task(parent) : null;
        let due = f.due_date || null;
        if (i.written.some((r) => !r.at) && !due) due = M.today();
        const project_id = pt ? pt.project_id : f.project_id || (f.project_name ? projectFor(f.project_name) : d.project_id || S.inbox()?.id || null);
        const allowed = people(project_id).map((p) => p.id);
        const fields = {
          title: f.title, status: f.status || 'todo', parent_id: parent || null, project_id,
          due_date: due, due_time: due ? f.due_time || null : null, deadline: f.deadline || null, ...M.settleDuration(f), ...M.settleRepeat(f), priority: f.priority || 0,
          labels: f.labels || [], assignees: (f.assignees || []).filter((id) => allowed.includes(id)),
          // Posizione esplicita: i task scritti come testo vanno in fondo, nell'ordine del testo, come in Todoist.
          position: Date.now() + n, ...(!parent && f.section_id ? { section_id: f.section_id } : {}),
        };
        const saved = S.saveTask(fields, { ...scelti(fields, i.explicitPriority, false), written: i.written });
        idOf.set(i, saved.id); created.push(saved.id); n++;
      } else if (i.type === 'edit') {
        const patch = { id: i.id };
        let finish = false;
        for (const c of i.changes) {
          if (c.f === 'status' && c.to === 'done') { finish = true; continue; }
          patch[c.f] = c.isNew ? projectFor(c.to) : c.to;
        }
        if ('due_date' in patch && !patch.due_date) patch.due_time = null;
        if (patch.assignees) {
          const allowed = people(patch.project_id ?? i.task.project_id).map((p) => p.id);
          patch.assignees = patch.assignees.filter((id) => allowed.includes(id));
        }
        if (Object.keys(patch).length > 1) {
          const { entry } = S.enterTask(patch);
          if (entry?.remindersAdded) addedReminders.push(...entry.remindersAdded);
          if (entry?.remindersRemoved) removedReminders.push(...entry.remindersRemoved);
        }
        if (i.reminderChanges) {
          for (const old of i.reminderChanges.remove) {
            const row = S.myReminders(i.id).find((r) => r.id === old.id);
            if (row && M.sameReminder(row, old) && S.deleteReminder(row.id)) removedReminders.push(row);
          }
          for (const r of i.reminderChanges.add) {
            if (S.myReminders(i.id).some((row) => M.sameReminder(row, r))) continue;
            const saved = S.saveReminder({ ...r, task_id: i.id });
            if (saved) addedReminders.push(saved);
          }
        }
        // Segnato fatto: come la spunta, così un ricorrente passa alla data dopo.
        if (finish) { S.toggleDone(i.id); closed++; }
        edited++;
      }
    }
    let removed = 0;
    if (del) for (const t of plan.removed) if (S.task(t.id) && !S.task(t.id).deleted) { S.deleteTask(t.id); removed++; }
    side.close();
    if (closed) roar();
    buzz(12);
    const msg = [n && `${n} ${n === 1 ? 'aggiunto' : 'aggiunti'}`, edited && `${edited} ${edited === 1 ? 'modificato' : 'modificati'}`, removed && `${removed} ${removed === 1 ? 'eliminato' : 'eliminati'}`].filter(Boolean).join(', ');
    const undo = () => {
      for (const id of created) S.deleteTask(id);
      for (const t of snap) {
        const { remind, remind_offset, remind_at, reminded_at, ...fields } = t;
        S.saveTask(fields, { sameSection: true });
      }
      annullaPromemoria(addedReminders, removedReminders);
    };
    toast(msg ? cap(msg) : 'Niente da cambiare', msg ? 'Annulla' : null, undo);
    const avvisi = [...created.flatMap((id) => S.myReminders(id)), ...addedReminders];
    permessiAvviso(tipoAvviso(avvisi), !addedReminders.length && !plan.items.some((i) => i.written?.length));
  }

  // ── Statistiche della settimana ─────────────────────────────
  // Task chiusi negli ultimi 7 giorni, confronto con i 7 prima, giorni di
  // fila con almeno un task fatto, tempo dei pomodori. Raptor festeggia se
  // stai facendo meglio della settimana scorsa.
  // Carico di lavoro: per ogni persona dei progetti condivisi, i task aperti
  // assegnati (in ritardo, oggi, entro 7 giorni, più avanti o senza data).
  // Solo i task che vedo io; un progetto (con i sottoprogetti) per filtrare.
  function openWorkload(pid = null, back = null) {
    const body = $('#sideBody');
    body.onchange = null; body.oninput = null;
    let open = null;
    const draw = () => {
      const fam = pid ? projFamily(pid) : null;
      const who = pid ? [...new Map([...fam].flatMap((id) => people(id)).map((x) => [x.id, x])).values()] : allPeople();
      const t0 = M.today(), wk = M.addDays(t0, 7);
      const todo = S.tasks().filter((t) => t.status !== 'done' && (t.assignees || []).length && (!fam || fam.has(t.project_id)));
      const bucket = (t) => (isLate(t) ? 'late' : t.due_date === t0 ? 'today' : t.due_date && t.due_date <= wk ? 'week' : 'later');
      const rows = who.map((p) => {
        const mine = todo.filter((t) => t.assignees.includes(p.id)).sort((a, b) => (a.due_date || '9').localeCompare(b.due_date || '9'));
        const n = { late: 0, today: 0, week: 0, later: 0 };
        for (const t of mine) n[bucket(t)]++;
        return { p, mine, n };
      }).sort((a, b) => b.mine.length - a.mine.length || a.p.name.localeCompare(b.p.name));
      const max = Math.max(1, ...rows.map((r) => r.mine.length));
      const seg = (r, k) => (r.n[k] ? `<i class="wl-${k}" style="flex:${r.n[k]}"></i>` : '');
      const fams = S.projects().filter((p) => p.people?.length > 1 && !(p.parent_id && S.project(p.parent_id)?.people?.length > 1));
      body.innerHTML = head('Carico di lavoro', back) + `<div class="setList">
        <label class="sr" for="wlProj">Progetto</label><select class="inp" id="wlProj"><option value="">Tutti i progetti condivisi</option>${fams.map((p) => `<option value="${esc(p.id)}" ${p.id === pid ? 'selected' : ''}>${esc(projPath(p.id))}</option>`).join('')}</select>
        <div class="wlLegend"><span><i class="wl-late"></i>In ritardo</span><span><i class="wl-today"></i>Oggi</span><span><i class="wl-week"></i>7 giorni</span><span><i class="wl-later"></i>Più avanti</span></div>
        ${rows.map((r) => `<div class="wlRow"><button type="button" class="wlHead" data-wl="${r.p.id}" aria-expanded="${open === r.p.id}"><span class="av">${esc(initials(r.p.name))}</span><span class="wlName">${esc(r.p.name)}${r.p.id === S.me() ? ' (tu)' : ''}</span><b>${r.mine.length}</b></button>
          <div class="wlBar" style="width:${Math.round((r.mine.length / max) * 100)}%">${seg(r, 'late')}${seg(r, 'today')}${seg(r, 'week')}${seg(r, 'later')}</div>
          ${open === r.p.id ? `<div class="wlList">${r.mine.map((t) => `<button type="button" class="wlTask" data-wlopen="${esc(t.id)}"><span>${esc(t.title || 'Senza titolo')}</span><small class="${isLate(t) ? 'late' : ''}">${t.due_date ? esc(relDate(t.due_date)) : 'Senza data'} · ${esc(projPath(t.project_id))}</small></button>`).join('') || '<p class="hint">Niente di aperto.</p>'}</div>` : ''}</div>`).join('')
          || '<p class="hint">Nessun progetto condiviso: il carico di lavoro serve quando si lavora in più persone.</p>'}
        <button class="btn" data-back="1">${back ? 'Indietro' : 'Chiudi'}</button></div>`;
    };
    body.onchange = (e) => { if (e.target.id === 'wlProj') { pid = e.target.value || null; open = null; draw(); } };
    body.onclick = (e) => {
      if (e.target.closest('[data-back]')) return sideBack();
      const h = e.target.closest('[data-wl]');
      if (h) { const id = Number(h.dataset.wl); open = open === id ? null : id; return draw(); }
      const o = e.target.closest('[data-wlopen]');
      if (o) { const t = S.task(o.dataset.wlopen); side.close(); if (t) openTask(t); }
    };
    draw();
    if (!side.open) side.showModal();
  }

  function openStats(back = null) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null;
    const t0 = M.today();
    const doneOn = (d) => S.tasks().filter((t) => t.completed_at && M.ymd(new Date(t.completed_at)) === d);
    const days = [...Array(7)].map((_, i) => M.addDays(t0, i - 6));
    const counts = days.map((d) => doneOn(d).length);
    const week = counts.reduce((a, b) => a + b, 0);
    let prev = 0;
    for (let i = 7; i < 14; i++) prev += doneOn(M.addDays(t0, -i)).length;
    let streak = 0;
    for (let i = doneOn(t0).length ? 0 : 1; i < 366 && doneOn(M.addDays(t0, -i)).length; i++) streak++;
    const from = M.parseYmd(days[0]).getTime();
    const weekTasks = S.tasks().filter((t) => t.completed_at && t.completed_at >= from);
    const time = S.tasks().filter((t) => (t.completed_at && t.completed_at >= from) || (t.status !== 'done' && t.updated_at >= from)).reduce((a, t) => a + (t.time_spent || 0), 0);
    const perProj = new Map();
    for (const t of weekTasks) { const k = t.project_id && S.project(t.project_id) ? t.project_id : 'none'; perProj.set(k, (perProj.get(k) || 0) + 1); }
    const max = Math.max(1, ...counts);
    const better = week > 0 && week >= prev;
    const pose = better ? 'ruggisce' : week ? 'aspetta' : 'dorme';
    const msg = !week ? 'Ancora niente questa settimana. Raptor aspetta.'
      : better ? (prev ? `Meglio della settimana scorsa (${prev}). Raptor ruggisce!` : 'Ottimo inizio. Raptor ruggisce!')
      : `La settimana scorsa: ${prev}. Ce la puoi fare.`;
    body.innerHTML = head('La tua settimana', back) + `<div class="stats">
      <div class="statHero">${rap(pose)}<div><span class="big">${week}</span><small>task fatti negli ultimi 7 giorni</small><small>${esc(msg)}</small></div></div>
      <div class="bars" role="img" aria-label="Task fatti per giorno">${days.map((d, i) => `<div class="b ${d === t0 ? 'today' : ''}"><span>${counts[i] || ''}</span><i style="height:${Math.round(counts[i] / max * 80)}%"></i><span>${GIORNI_B[M.parseYmd(d).getDay()]}</span></div>`).join('')}</div>
      <div class="statGrid">
        <div><b>${streak}</b><small>${streak === 1 ? 'giorno' : 'giorni'} di fila</small></div>
        <div><b>${time >= 60 ? esc(spent(time)) : '–'}</b><small>pomodori</small></div>
        <div><b>${open().filter(isLate).length}</b><small>in ritardo</small></div>
      </div>
      ${perProj.size ? `<div class="setList">${[...perProj].sort((a, b) => b[1] - a[1]).map(([id, n]) => {
        const p = S.project(id);
        return `<div class="projStat"><i class="pdot" style="background:${esc(p ? p.color : NO_PROJECT)}"></i><span class="grow">${esc(p ? p.name : noProjectName('Senza progetto'))}</span><b>${n}</b></div>`;
      }).join('')}</div>` : ''}
      <p class="hint">Contano i task segnati come fatti; i ricorrenti ripartono e non restano tra i fatti.</p>
    </div>`;
    if (!side.open) side.showModal();
  }

  // ── Conflitti di sincronizzazione ───────────────────────────
  // Stesso campo cambiato su due dispositivi: il server tiene il più recente,
  // qui si vede cosa è rimasto e si può scegliere l'altro valore.
  function conflictBarHtml() {
    const n = S.conflicts().length;
    return n ? `<button class="conflictBar" data-act="conflicts">${ic('alert')}<span>${n === 1 ? '1 modifica in conflitto' : `${n} modifiche in conflitto`}: cambiata qui e su un altro dispositivo</span><b>Rivedi</b></button>` : '';
  }
  // Nomi e valori dei campi sono quelli del Registro (activity.js). È testo
  // semplice, scritto anche da altre persone: l'escape lo fa chi lo disegna.
  const CF_LABEL = { labels: 'etichette', assignees: 'assegnati', deleted: 'eliminazione', description: 'descrizione', target_date: 'obiettivo', view: 'vista', query: 'filtro', config: 'regole', offset_min: 'quando avvisa', type: 'tipo di avviso' };
  const cfRow = (c) => ({ tasks: S.task, projects: S.project, sections: S.section, events: S.event, alarms: S.alarm, filters: S.filter,
    reminders: (id) => S.task(S.snapshot().reminders[id]?.task_id) }[c.kind]?.(c.id));
  function conflictVal(c, v) {
    if (c.kind === 'projects' && c.field === 'parent_id') return v ? S.project(v)?.name || 'Progetto eliminato' : '—';
    if (c.field === 'config') {
      const config = M.cleanSectionConfig(v);
      return [config.limit && `limite ${config.limit}`, ...M.describeRules({ config }, peopleNames(cfRow(c)?.project_id))].filter(Boolean).join(', ') || 'nessuna regola';
    }
    if (c.field === 'project_id') return S.project(v)?.name || noProjectName(v ? 'Nessun progetto' : '—');
    if (v === null || v === undefined || v === '') return '—';
    if (c.field === 'deleted') return v ? 'Cancellato' : 'Presente';
    if (c.field === 'status') return (c.kind === 'projects' ? PSTATUS : STATUS)[v] || String(v);
    if (c.field === 'duration') return M.durationLabel(M.settleDuration(v)) || '—';
    if (c.field === 'type') return v === 'alarm' ? 'Sveglia' : 'Notifica';
    if (c.field === 'offset_min') return v.at ? cap(longDate(v.at.slice(0, 10))) + ' alle ' + v.at.slice(11) : v.offset_min ? cap(qaPrima(v.offset_min).trim()) : 'All\'orario del task';
    if (c.field === 'assignees' || c.field === 'labels') {
      const l = Array.isArray(v) ? v : [], names = c.field === 'assignees' ? peopleNames(cfRow(c)?.project_id) : {};
      return l.map((x) => names[x] || (c.field === 'labels' ? x : '?')).join(', ') || '—';
    }
    if (['title', 'name', 'label', 'location', 'notes', 'description', 'query'].includes(c.field)) return String(v); // come è stato scritto
    if (typeof v === 'object' && !['deps', 'place'].includes(c.field)) return 'modificate';
    return cap(window.RaptorActivity.value(c.field, v, actCtx));
  }
  const cfHtml = (c, v) => (c.field === 'color' && v ? `<i class="pdot" style="background:${esc(v)}"></i>` : '') + esc(conflictVal(c, v));
  function openConflicts() {
    const list = S.conflicts();
    if (!list.length) { if (side.open) side.close(); return; }
    const body = $('#sideBody');
    body.onchange = null;
    body.innerHTML = head('Modifiche in conflitto') + `<p class="hint">Lo stesso campo è stato cambiato qui e su un altro dispositivo prima che si sincronizzassero. È rimasta la modifica più recente: puoi tenerla o mettere l'altra.</p>
      <div class="cfList">${list.map((c, i) => {
        const row = cfRow(c);
        const kept = c.kept === 'mine' ? c.mine : c.theirs, other = c.kept === 'mine' ? c.theirs : c.mine;
        const where = (k) => (k === 'mine' ? 'questo dispositivo' : 'altro dispositivo');
        return `<div class="cfItem"><div class="cfHead"><b>${esc(row?.title || row?.name || row?.label || row?.time || 'Senza titolo')}</b><span>${esc(cap((c.kind === 'projects' && c.field === 'parent_id' && 'progetto che lo contiene') || CF_LABEL[c.field] || window.RaptorActivity.LABEL[c.field] || c.field))}</span></div>
          <div class="cfVals"><div class="cfVal on"><small>Rimasta · ${where(c.kept)}</small><span>${cfHtml(c, kept)}</span></div>
          <div class="cfVal"><small>Altra · ${where(c.kept === 'mine' ? 'theirs' : 'mine')}</small><span>${cfHtml(c, other)}</span></div></div>
          <div class="cfAct"><button class="btn sm" data-cf="${i}" data-use="0">Tieni questa</button><button class="btn sm" data-cf="${i}" data-use="1">Metti l'altra</button></div></div>`;
      }).join('')}</div>`;
    body.onclick = (e) => {
      const b = e.target.closest('[data-cf]');
      if (!b) return;
      S.resolveConflict(list[+b.dataset.cf], b.dataset.use === '1');
      openConflicts();
    };
    if (!side.open) side.showModal();
  }

  // Guida (docs/make-guide.py → guida.html): nuova scheda nel browser, stessa vista nell'app.
  function openGuide() {
    if (S.isApp) location.href = 'guida.html';
    else window.open('guida.html', '_blank', 'noopener');
  }

  // ── Scorciatoie da tastiera (web) ───────────────────────────
  const KEYS = [['Ctrl K', 'Barra comandi: cerca, crea, sposta'], ['Ctrl clic', 'Seleziona più task'], ['Ctrl ]', 'Rientra sotto il task sopra (progetto, In arrivo)'], ['Ctrl [', 'Esce di un livello'], ['N', 'Nuovo task'], ['E', 'Nuovo evento'], ['A', 'Sveglie'], ['/', 'Cerca'], ['1 2 3', 'Oggi, Prossimi, Progetti'], ['S', 'Statistiche della settimana'], ['T', 'Modifica come testo i task della vista'],
    ['P', 'Ferma o riprendi il pomodoro'], ['G', 'Vai a oggi nel calendario'], ['Esc', 'Chiudi pannello o ricerca'], ['Ctrl Invio', 'Salva il task'], ['?', 'Questo aiuto']];
  function openKeys(back = null) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null;
    body.innerHTML = head('Scorciatoie da tastiera', back) + `<div class="keys">${KEYS.map(([k, l]) => `<span>${k.split(' ').map((x) => `<kbd>${esc(x)}</kbd>`).join(' ')}</span><span>${esc(l)}</span>`).join('')}</div>`;
    if (!side.open) side.showModal();
  }
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); if (cmdk.open) cmdk.close(); else openCmd(); return; }
    if (e.key === 'Escape' && selOn() && !modalOpen()) { e.preventDefault(); clearSel(); return; }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && sheet.open) {
      e.preventDefault();
      const dialogo = e.target.closest?.('dialog[open]');
      if (dialogo && dialogo !== sheet) {
        const moduli = $$('form', dialogo);
        const modulo = e.target.closest('form') || (moduli.length === 1 ? moduli[0] : null);
        modulo?.requestSubmit();
      } else if ($$('dialog[open]').length === 1) form.requestSubmit();
      return;
    }
    const el = e.target;
    const typing = el.closest && (el.closest('input,textarea,select,[contenteditable]'));
    // Ctrl+] rientra sotto il task sopra, Ctrl+[ esce (A3): in progetto e In
    // arrivo, sul task della riga col fuoco o sull'unico selezionato.
    if ((e.key === ']' || e.key === '[') && (e.ctrlKey || e.metaKey) && !typing && !modalOpen() && levelOn()) {
      const id = (el.closest && el.closest('#main .row')?.querySelector('[data-open]')?.dataset.open) || (sel.size === 1 ? [...sel][0] : null);
      if (id) { e.preventDefault(); levelKey(id, e.key === ']' ? 1 : -1); }
      return;
    }
    if (e.key === 'Escape' && !modalOpen() && $('#searchBox').classList.contains('on')) return toggleSearch();
    if (typing || e.ctrlKey || e.metaKey || e.altKey || modalOpen() || document.querySelector('.alarmOverlay')) return;
    const k = e.key.toLowerCase();
    const act = {
      n: newItem,
      '+': () => openTask(null, composeDefaults()),
      e: () => openEvent(null, { start_date: composeDefaults().due_date || M.today() }),
      a: showAlarms,
      '/': () => toggleSearch(),
      f: () => toggleSearch(),
      1: () => go('oggi', { sel: null }), 2: () => go('prossimi'), 3: () => (appNav() ? go('naviga') : go('progetti', { sel: null })),
      s: openStats, '?': openKeys,
      t: () => (selOn() && !sel.size ? toast('Nessun task selezionato') : openBulk({ tasks: sel.size ? [...sel].map((id) => S.task(id)) : visibleTasks() })),
      g: () => { const d = new Date(); go('prossimi', { cal: 'month', sel: M.today(), month: { y: d.getFullYear(), m: d.getMonth() } }); },
      p: () => { const st = pomoGet(); if (!st) return toast('Avvia un pomodoro da un task'); pomoSet(st.paused != null ? { ...st, end: Date.now() + st.paused, paused: null } : { ...st, paused: pomoLeft(st) }); },
    }[k];
    if (!act) return;
    e.preventDefault();
    if (ui.q && k !== '/' && k !== 'f') closeSearch();
    act();
  });

  // ── Rimanda / fai oggi con un tocco ─────────────────────────
  function quickDate(id, k) {
    const t = S.task(id);
    if (!t) return;
    const prev = { id, due_date: t.due_date, due_time: t.due_time };
    S.saveTask({ id, due_date: k === 'today' ? M.today() : M.addDays(M.today(), 1) });
    buzz(8);
    toast(k === 'today' ? `Per oggi: ${t.title}` : `Rimandato a domani: ${t.title}`, 'Annulla', () => S.saveTask(prev));
  }
  function setFields(t, fields, msg) {
    const prev = { id: t.id };
    for (const k of Object.keys(fields)) prev[k] = t[k] ?? null;
    S.saveTask({ id: t.id, ...fields });
    toast(msg, 'Annulla', () => S.saveTask(prev));
  }

  // ── Selezione multipla ──────────────────────────────────────
  // Si entra tenendo premuto un task (senza trascinarlo), con Ctrl/⌘+clic o
  // dalla barra comandi. Le azioni valgono per tutti i selezionati, con Annulla.
  // selAperta: da «Seleziona più task», resta anche senza niente di selezionato.
  const sel = new Set();
  let selAperta = false;
  const selOn = () => selAperta || sel.size > 0;
  const SEL_ACTS = [['done', 'check', 'Fatto'], ['today', 'sun', 'Oggi'], ['tomorrow', 'later', 'Domani'], ['date', 'cal', 'Data'],
    ['project', 'folder', 'Progetto'], ['prio', 'flag', 'Priorità'], ['text', 'notes', 'Testo'], ['delete', 'trash', 'Elimina']];
  $('#selBar').innerHTML = `<div class="selTop"><button type="button" class="iconBtn" data-sel="close" aria-label="Esci dalla selezione">${ic('close')}</button><b id="selN" aria-live="polite"></b><button type="button" class="selAll" data-sel="all">Tutti</button></div>
    <div class="selActs">${SEL_ACTS.map(([k, i, l]) => `<button type="button" data-sel="${k}" class="${k === 'delete' ? 'danger' : ''}">${ic(i)}<span>${l}</span></button>`).join('')}</div>`;
  function pick(id, on) {
    if (!S.task(id)) return;
    const was = selOn();
    if (on === undefined ? sel.has(id) : !on) sel.delete(id); else sel.add(id);
    if (!was && sel.size) buzz(15);
    paintSel();
  }
  function clearSel() { sel.clear(); selAperta = false; paintSel(); }
  function paintSel() {
    for (const id of [...sel]) { const t = S.task(id); if (!t || t.deleted) sel.delete(id); }
    document.body.classList.toggle('selecting', selOn());
    for (const el of $$('#main [data-open]')) (el.closest('.row, .card, .hero') || el).classList.toggle('picked', sel.has(el.dataset.open));
    $('#selBar').hidden = !selOn();
    for (const b of $$('.selActs button')) b.disabled = !sel.size;
    $('#selN').textContent = !sel.size ? 'Tocca i task da selezionare' : sel.size === 1 ? '1 selezionato' : `${sel.size} selezionati`;
  }
  // Prima dell'azione si fotografano i task (e i sottotask): Annulla li rimette.
  function bulk(label, fn) {
    const list = [...sel].map((id) => S.task(id)).filter((t) => t && !t.deleted);
    if (!list.length) return;
    const ids = new Set(list.map((t) => t.id));
    for (const t of list) for (const k of S.descendants(t.id)) ids.add(k.id);
    const snap = [...ids].map((id) => ({ ...S.task(id) }));
    for (const t of list) fn(t);
    clearSel();
    buzz(12);
    toast(`${list.length} task: ${label}`, 'Annulla', () => { for (const t of snap) S.saveTask(t); });
  }
  function pickSheet(title, opts, onDate) {
    const body = $('#sideBody');
    body.oninput = null;
    body.onchange = onDate ? (e) => { if (e.target.id === 'pkDate' && e.target.value) { side.close(); onDate(e.target.value); } } : null;
    body.innerHTML = head(title) + `<div class="pickList">${opts.map((o, i) => `<button type="button" class="btn" data-pk="${i}">${o.dot ? `<i class="pdot big" style="background:${esc(o.dot)}"></i>` : ''}<span>${esc(o.label)}</span>${o.sub ? `<small>${esc(o.sub)}</small>` : ''}</button>`).join('')}</div>
      ${onDate ? '<label class="field pickDate"><span>Un altro giorno</span><input class="inp" type="date" id="pkDate"></label>' : ''}`;
    body.onclick = (e) => { const b = e.target.closest('[data-pk]'); if (b) { side.close(); opts[Number(b.dataset.pk)].run(); } };
    if (!side.open) side.showModal();
  }
  const dateLabel = (d) => (d ? relDate(d).toLowerCase() : 'senza data');
  const dateOpts = (fn) => [[M.today(), 'Oggi'], [M.addDays(M.today(), 1), 'Domani'], [nextMonday(), 'Lunedì'], [M.addDays(M.today(), 7), 'Tra una settimana'], [null, 'Senza data']]
    .map(([d, l]) => ({ label: l, sub: d ? cap(longDate(d)) : 'Toglie la data', run: () => fn(d) }));
  const projOpts = (fn) => [...(S.inbox() ? [] : [{ id: null, name: noProjectName('Nessun progetto'), color: NO_PROJECT }]), ...S.projects()].map((p) => ({ label: p.name, dot: p.color, run: () => fn(p) }));
  const prioOpts = (fn) => [[1, 'Alta'], [2, 'Media'], [3, 'Bassa'], [0, 'Nessuna']].map(([n, l]) => ({ label: l, dot: n ? M.PRIORITY_COLOR?.[n] : null, run: () => fn(n, l) }));
  const setDue = (t, d) => S.saveTask({ id: t.id, due_date: d, due_time: d ? t.due_time : null });
  $('#selBar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sel]');
    if (!b) return;
    const k = b.dataset.sel;
    if (k === 'close') return clearSel();
    if (k === 'all') { for (const el of $$('#main [data-open]')) sel.add(el.dataset.open); return paintSel(); }
    if (k === 'done') { roar(); return bulk('fatti', (t) => { if (t.status !== 'done') S.toggleDone(t.id); }); }
    if (k === 'today') return bulk('per oggi', (t) => setDue(t, M.today()));
    if (k === 'tomorrow') return bulk('a domani', (t) => setDue(t, M.addDays(M.today(), 1)));
    if (k === 'date') return pickSheet('Data', dateOpts((d) => bulk(dateLabel(d), (t) => setDue(t, d))), (d) => bulk(dateLabel(d), (t) => setDue(t, d)));
    if (k === 'project') return pickSheet('Sposta in', projOpts((p) => bulk(M.isInbox(p) || (!p.id && appNav()) ? 'spostati in In arrivo' : `in ${p.name}`, (t) => S.saveTask({ id: t.id, project_id: p.id }))));
    if (k === 'prio') return pickSheet('Priorità', prioOpts((n, l) => bulk(`priorità ${l.toLowerCase()}`, (t) => S.saveTask({ id: t.id, priority: n }))));
    if (k === 'delete') return bulk('eliminati', (t) => S.deleteTask(t.id));
    if (k === 'text') { const list = [...sel].map((id) => S.task(id)); clearSel(); return openBulk({ tasks: list }); }
  });

  // ── Barra comandi (Ctrl+K o il tasto >_) ────────────────────
  // Cerca task e comandi; se non trova, crea il task scritto. Invio o Tab su
  // un task mostrano cosa farne: aprirlo, chiuderlo, cambiare data o progetto.
  const cmdk = document.createElement('dialog');
  cmdk.className = 'cmdk';
  cmdk.setAttribute('aria-label', 'Barra comandi');
  cmdk.innerHTML = `<div class="cmdIn">${ic('search')}<label class="sr" for="cmdQ">Cerca o scrivi</label><input id="cmdQ" autocomplete="off" enterkeyhint="go" spellcheck="false"><button type="button" class="cmdEsc" data-cmd-close aria-label="Chiudi">Esc</button></div>
    <div class="cmdCtx" id="cmdCtx" hidden></div><div class="cmdList" id="cmdList" role="listbox" aria-label="Risultati"></div>
    <div class="cmdFoot"><kbd>↑</kbd><kbd>↓</kbd> scegli · <kbd>Invio</kbd> esegui · <kbd>Tab</kbd> azioni sul task · <kbd>Esc</kbd> chiudi</div>`;
  document.body.appendChild(cmdk);
  const cq = $('#cmdQ');
  let cmdTask = null, cmdItems = [], cmdAt = 0;
  function openCmd() {
    if (appNav()) return;
    if (sheet.open && sheet.matches(':modal')) return;
    cmdTask = null; cq.value = ''; cmdAt = 0;
    paintCmd();
    if (!cmdk.open) cmdk.showModal();
    cq.focus();
  }
  function cmdCommands() {
    return [
      { label: 'Nuovo task', hint: 'N', icon: 'plus', run: () => openTask(null, composeDefaults()) },
      { label: 'Nuovo evento', hint: 'E', icon: 'cal', run: () => openEvent(null, { start_date: composeDefaults().due_date || M.today() }) },
      { label: 'Nuova sveglia', icon: 'alarm', run: () => openAlarm(null) },
      { label: 'Sveglie', icon: 'alarm', run: showAlarms },
      { label: 'Vai a Oggi', hint: '1', icon: 'sun', run: () => go('oggi', { sel: null }) },
      { label: 'Vai a Prossimi', hint: '2', icon: 'cal', run: () => go('prossimi') },
      { label: 'Vai a Progetti', hint: '3', icon: 'folder', run: () => go('progetti', { sel: null }) },
      ...S.projects().map((p) => ({ label: `Apri ${p.name}`, dot: p.color, run: () => go('progetto', { project: p.id }) })),
      { label: 'Nuovo progetto', icon: 'folder', run: () => openProjectForm(null) },
      ...projectCmds(),
      { label: 'Progetti archiviati', icon: 'archive', run: () => openArchive() },
      { label: 'Cestino dei progetti', icon: 'trash', run: () => openTrash() },
      { label: 'Riordina i progetti', icon: 'grip', run: () => go('progetti', { reorder: true }) },
      ...(hourChoice() ? [{ label: hourOn() ? `Chiudi il calendario a ore: torna a ${hourBack()}` : 'Calendario a ore', icon: 'cal', run: hourToggle }] : []),
      { label: 'Seleziona più task', icon: 'subs', run: selectMore },
      { label: 'Cerca nei task', hint: '/', icon: 'search', run: () => toggleSearch() },
      { label: 'La tua settimana', hint: 'S', icon: 'chart', run: openStats },
      { label: 'Scrivi in blocco: più task, uno per riga', icon: 'notes', run: () => openBulk() },
      { label: 'Modifica come testo i task di questa vista', hint: 'T', icon: 'notes', run: editAsText },
      { label: 'Registro attività', icon: 'clock', run: () => openActivity() },
      ...(shared() ? [{ label: 'Carico di lavoro', icon: 'chart', run: () => openWorkload(ui.tab === 'progetto' ? ui.project : null) }] : []),
      { label: 'Impostazioni', icon: 'cog', run: openSettings },
      { label: 'Tema scuro', icon: 'moon', run: () => setTheme('dark') },
      { label: 'Tema chiaro', icon: 'sun', run: () => setTheme('light') },
      { label: 'Tema automatico', icon: 'moon', run: () => setTheme('auto') },
      { label: 'Gesti e scorciatoie', icon: 'hand', run: () => openTips() },
      { label: 'Guida', icon: 'notes', run: openGuide },
      ...(S.hasServer() ? [{ label: 'Sincronizza ora', icon: 'repeat', run: () => S.sync().then(() => toast('Sincronizzato')).catch((e) => toast(e.message)) }] : []),
    ].map((c) => ({ ...c, group: 'Comandi' }));
  }
  // Nel progetto aperto: le stesse voci del suo menu, col nome davanti.
  function projectCmds() {
    const p = ui.tab === 'progetto' && S.project(ui.project);
    if (!p) return [];
    return (projectItems(p.id) || []).filter((it) => !it.sep).map((it) => ({ label: `${p.name}: ${it.label.replace('…', '')}`, icon: it.icon, danger: it.danger, run: it.run }));
  }
  function taskActions(t) {
    const pr = (n, l) => ({ label: `Priorità ${l}`, icon: 'flag', run: () => setFields(t, { priority: n }, `Priorità ${l}: ${t.title}`) });
    return [
      { label: 'Apri', icon: 'notes', run: () => openTask(S.task(t.id)) },
      { label: t.status === 'done' ? 'Segna da fare' : 'Segna come fatto', icon: 'check', run: () => toggle(t.id) },
      { label: 'Per oggi', icon: 'sun', run: () => quickDate(t.id, 'today') },
      { label: 'Rimanda a domani', icon: 'later', run: () => quickDate(t.id, 'tomorrow') },
      { label: 'Rimanda a lunedì', icon: 'later', run: () => setFields(t, { due_date: nextMonday() }, `Rimandato a lunedì: ${t.title}`) },
      { label: 'Togli la data', icon: 'cal', run: () => setFields(t, { due_date: null, due_time: null }, `Senza data: ${t.title}`) },
      pr(1, 'alta'), pr(2, 'media'), pr(3, 'bassa'), { ...pr(0, 'nessuna'), label: 'Nessuna priorità' },
      ...[...(S.inbox() ? [] : [{ id: null, name: 'Nessun progetto', color: NO_PROJECT }]), ...S.projects()].filter((p) => (p.id || null) !== (t.project_id || null))
        .map((p) => ({ label: `Sposta in ${p.name}`, dot: p.color, run: () => setFields(t, { project_id: p.id }, `${p.id ? 'In ' + p.name : 'In Nessun progetto'}: ${t.title}`) })),
      ...levelMenuItems(t),
      { label: 'Seleziona', icon: 'subs', run: () => pick(t.id, true) },
      { label: 'Elimina', icon: 'trash', danger: true, run: () => deleteWithUndo(t.id) },
    ].map((c) => ({ ...c, group: 'Azioni' }));
  }
  function paintCmd() {
    const q = cq.value.trim(), f = fold(q);
    let items;
    if (cmdTask) {
      const t = S.task(cmdTask) || {};
      $('#cmdCtx').hidden = false;
      $('#cmdCtx').innerHTML = `<button type="button" data-cmd-back aria-label="Indietro">${ic('left')}</button><span>${esc(t.title || 'Senza titolo')}</span>`;
      cq.placeholder = 'Cosa ne faccio?';
      items = taskActions(t).filter((a) => !f || fold(a.label).includes(f));
    } else {
      $('#cmdCtx').hidden = true;
      cq.placeholder = 'Cerca un task o un comando, oppure scrivi un task nuovo';
      const pool = q ? hitsFor(compiledFilter(q).predicate)
        : [...today().late, ...today().todayAll];
      const tasks = pool.slice(0, q ? 7 : 5).map((t) => {
        const p = S.project(t.project_id);
        const sub = [p ? p.name : '', t.due_date ? relDate(t.due_date) + (t.due_time ? ' ' + t.due_time : '') : '', t.status === 'done' ? 'fatto' : ''].filter(Boolean).join(' · ');
        return { label: t.title || 'Senza titolo', sub, icon: t.status === 'done' ? 'check' : 'notes', task: t.id, group: q ? 'Task' : 'Oggi' };
      });
      const cmds = cmdCommands().filter((c) => !f || fold(c.label).includes(f)).slice(0, q ? 6 : 8);
      const create = q ? [{ label: `Crea «${q}»`, sub: 'Nuovo task: data, ora, #progetto e priorità (p1, p2, p3) si leggono dal testo', icon: 'plus', group: 'Nuovo', run: () => { $('#quick').value = q; quickSave(); } }] : [];
      items = tasks.length || cmds.length ? [...tasks, ...cmds, ...create] : create;
    }
    cmdItems = items;
    cmdAt = Math.max(0, Math.min(cmdAt, items.length - 1));
    let grp = '';
    $('#cmdList').innerHTML = items.map((it, i) => {
      const head = it.group !== grp ? `<div class="cmdGrp">${esc((grp = it.group))}</div>` : '';
      return head + `<button type="button" class="cmdItem ${i === cmdAt ? 'on' : ''} ${it.danger ? 'danger' : ''}" data-ci="${i}" role="option" aria-selected="${i === cmdAt}">
        ${it.dot ? `<i class="pdot" style="background:${esc(it.dot)}"></i>` : ic(it.icon || 'right')}<span class="cl">${esc(it.label)}${it.sub ? `<small>${esc(it.sub)}</small>` : ''}</span>${it.hint ? `<kbd>${esc(it.hint)}</kbd>` : it.task ? ic('right', 'go') : ''}</button>`;
    }).join('') || '<p class="cmdNone">Scrivi per cercare o creare un task</p>';
    $('#cmdList .on')?.scrollIntoView({ block: 'nearest' });
  }
  function runCmd(i) {
    const it = cmdItems[i];
    if (!it) return;
    if (it.task) return enterTask(it.task);
    cmdk.close();
    it.run();
  }
  function enterTask(id) { cmdTask = id; cmdAt = 0; cq.value = ''; paintCmd(); cq.focus(); }
  cq.addEventListener('input', () => { cmdAt = 0; paintCmd(); });
  cmdk.addEventListener('keydown', (e) => {
    const n = cmdItems.length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && n) { e.preventDefault(); cmdAt = (cmdAt + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; paintCmd(); }
    else if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); runCmd(cmdAt); }
    else if (e.key === 'Tab' && cmdItems[cmdAt]?.task) { e.preventDefault(); enterTask(cmdItems[cmdAt].task); }
    else if ((e.key === 'Escape' || (e.key === 'Backspace' && !cq.value)) && cmdTask) { e.preventDefault(); cmdTask = null; cq.value = ''; paintCmd(); }
  });
  cmdk.addEventListener('click', (e) => {
    if (e.target === cmdk || e.target.closest('[data-cmd-close]')) return cmdk.close();
    if (e.target.closest('[data-cmd-back]')) { cmdTask = null; paintCmd(); return cq.focus(); }
    const b = e.target.closest('[data-ci]');
    if (b) runCmd(Number(b.dataset.ci));
  });

  // ── Guida breve ai gesti (primo avvio, poi dalle impostazioni) ─
  const TIPS = [
    { demo: 'r', title: 'Scorri a destra', text: 'Il task è fatto. Se ti sbagli, tocca Annulla nel messaggio in basso.' },
    { demo: 'l', title: 'Scorri a sinistra', text: 'Lo rimandi: tra un\'ora, in serata, domani o lunedì.' },
    { demo: 'hold', title: 'Tieni premuto', text: 'Selezioni più task e li chiudi o sposti insieme. Se invece trascini, lo metti nell\'ordine che vuoi, su un altro giorno o in un\'altra colonna del Kanban.' },
    { demo: 'type', title: 'Scrivi come parli', text: 'Data, ora, #progetto e priorità (p1, p2, p3) li capisce da solo.' },
    { demo: 'cmd', title: 'Barra comandi', get text() { return `Ctrl+K oppure ${desk() ? 'il tasto in alto' : 'il menu ☰'}: cerchi, crei e sposti i task al volo.`; } },
  ];
  const tipsDlg = document.createElement('dialog');
  tipsDlg.className = 'tips';
  tipsDlg.setAttribute('aria-label', 'Come si usa Raptor');
  document.body.appendChild(tipsDlg);
  function tipDemo(k) {
    const row = (txt) => `<div class="dCard"><span class="dChk"></span>${txt}</div>`;
    if (k === 'r') return `<div class="dRow"><div class="dBg ok">${ic('check')}<b>Fatto</b></div>${row('Chiama fornitore')}</div>`;
    if (k === 'l') return `<div class="dRow"><div class="dBg later"><b>Rimanda</b>${ic('clock')}</div>${row('Manda il preventivo')}</div>`;
    if (k === 'hold') return `<div class="dRow">${row('Ordina toner')}<span class="dFinger"></span></div><div class="dRow">${row('Rinnova licenze')}</div>`;
    if (k === 'type') return `<div class="dType"><span class="dTxt">domani alle 9 chiama Rossi #lavoro p1</span></div><div class="dChips"><span>${ic('cal')}Domani 09:00</span><span>${ic('folder')}Lavoro</span><span>${ic('flag')}Alta</span></div>`;
    return `<div class="dCmd"><div class="dCmdIn">${ic('search')}rimanda</div><div class="dCmdOn">${ic('later')}Rimanda a domani</div><div>${ic('later')}Rimanda a lunedì</div></div>`;
  }
  function openTips(title) {
    localStorage.setItem('raptor.tips', '2');
    // Con il solo mouse gli swipe non ci sono: niente consigli sugli swipe,
    // e la selezione multipla si fa con Ctrl+clic.
    const touch = S.isApp || navigator.maxTouchPoints > 0 || matchMedia('(pointer: coarse)').matches;
    const list = S.isApp ? TIPS.filter((x) => x.demo !== 'cmd') : touch ? TIPS : TIPS.filter((x) => x.demo !== 'r' && x.demo !== 'l')
      .map((x) => (x.demo === 'hold' ? { ...x, title: 'Ctrl+clic', text: 'Selezioni più task e li chiudi o sposti insieme. Trascinando un task lo metti nell\'ordine che vuoi, su un altro giorno o in un\'altra colonna del Kanban.' } : x));
    let i = 0;
    const draw = () => {
      const t = list[i], last = i === list.length - 1;
      tipsDlg.innerHTML = `${title ? `<h2>${esc(title)}</h2>` : ''}<div class="tipDemo d-${t.demo}" aria-hidden="true">${tipDemo(t.demo)}</div>
        ${title ? `<h3>${t.title}</h3>` : `<h2>${t.title}</h2>`}<p>${t.text}</p>
        <div class="tipDots" aria-hidden="true">${list.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('')}</div>
        <div class="tipBtns"><button type="button" class="btn" data-tip="${i ? 'prev' : 'skip'}">${i ? 'Indietro' : 'Salta'}</button><button type="button" class="btn primary" data-tip="next">${last ? 'Inizia' : 'Avanti'}</button></div>`;
    };
    tipsDlg.onclick = (e) => {
      const b = e.target.closest('[data-tip]');
      if (!b) return;
      if (b.dataset.tip === 'skip' || (b.dataset.tip === 'next' && i === list.length - 1)) return tipsDlg.close();
      i += b.dataset.tip === 'next' ? 1 : -1;
      draw();
    };
    draw();
    if (!tipsDlg.open) tipsDlg.showModal();
  }

  // ── Toast ───────────────────────────────────────────────────
  let toastTimer = null;
  // roars: nell'app un task chiuso fa ruggire un Raptor piccolo nello snackbar; il
  // fondo dello snackbar è scuro in ogni tema, quindi sempre la GIF per il tema scuro.
  function toast(msg, action, fn, roars) {
    if (action === 'Annulla') fn = remAnnulla(fn);
    document.querySelector('.toast')?.remove();
    const el = document.createElement('div');
    el.className = 'toast';
    el.setAttribute('role', 'status');
    el.innerHTML = `${roars && appNav() ? '<img class="px tRap" src="img/raptor/raptor-ruggisce-scuro-piccolo.gif" alt="" aria-hidden="true">' : ''}<span>${esc(msg)}</span>${action ? `<button>${esc(action)}</button>` : ''}`;
    if (action) el.querySelector('button').addEventListener('click', () => { el.remove(); fn(); });
    // Con #sideSheet aperto (Impostazioni o menu chip), Aggiunta rapida o Foglio del task
    // il resto della pagina è inerte: lo snackbar sta nel dialog in cima al top layer.
    (side.open ? side : qa.open ? qa : fg.on && sheet.open ? sheet : document.body).appendChild(el);
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.remove(), action ? 5000 : 2500);
  }

  // ── Eventi del calendario ───────────────────────────────────
  // Un evento non si spunta: sta nel calendario con inizio, fine e luogo.
  const EV_COLOR = '#0f766e';
  const evColor = (e) => e.color || S.calendar(e.calendar)?.color || EV_COLOR;
  // Come si disegna: rifiutato, ancora da confermare (o forse), libero.
  const evState = (e) => { const r = M.selfOf(e)?.response; return r === 'declined' ? 'evDeclined' : M.isGuest(e) && r && r !== 'accepted' ? 'evMaybe' : e.busy === 0 ? 'evFree' : ''; };
  // Prima quelli di tutto il giorno (o già iniziati ieri), poi per orario.
  const evKey = ({ e, o }) => (e.start_time && o.first ? e.start_time : '');
  const byEvent = (a, b) => evKey(a).localeCompare(evKey(b)) || (a.e.title || '').localeCompare(b.e.title || '');
  // Cache per giorno: il calendario chiede gli stessi giorni più volte a ogni
  // ridisegno. Si svuota a ogni render.
  let evCache = new Map();
  function eventsOn(day) {
    if (evCache.has(day)) return evCache.get(day);
    const out = [];
    for (const e of S.events()) { const o = M.occursOn(e, day); if (o) out.push({ e, o }); }
    out.sort(byEvent);
    evCache.set(day, out);
    return out;
  }
  // Nell'agenda si espande ogni evento una volta per tutto l'intervallo.
  function eventsByDay(eventi, from, to) {
    const days = new Map();
    for (const e of eventi) {
      for (const o of M.eventDays(e, from, to, { primaPerGiorno: true })) {
        if (!days.has(o.date)) days.set(o.date, []);
        days.get(o.date).push({ e, o });
      }
    }
    for (const group of days.values()) group.sort(byEvent);
    return days;
  }
  function evWhen(e, o) {
    const multi = M.evEnd(e) !== e.start_date;
    if (!e.start_time) return multi ? `Tutto il giorno${o.last ? ' · ultimo giorno' : ''}` : 'Tutto il giorno';
    if (multi) return o.first ? `Dalle ${e.start_time}` : o.last ? (e.end_time ? `Fino alle ${e.end_time}` : 'Ultimo giorno') : 'Tutto il giorno';
    return e.start_time + (e.end_time ? '–' + e.end_time : '');
  }
  const evNow = (e, o) => { const sp = M.eventSpan(e, o.start); const n = Date.now(); return n >= sp.start && n < sp.end; };
  // dated: fuori dalle liste per giorno serve anche la data.
  function eventRowHtml({ e, o, dated = false }) {
    const parts = [`<span class="tm">${esc(dated ? `${cap(relDate(o.start))}, ${evWhen(e, o).toLowerCase()}` : evWhen(e, o))}</span>`];
    if (e.location) parts.push(`<span class="loc">${ic('pin')}${esc(e.location)}</span>`);
    if (M.isRepeat(e.repeat)) parts.push(`<span title="${esc(M.repeatLabel(e.repeat))}">${ic('repeat')}<span class="sr">${esc(M.repeatLabel(e.repeat))}</span></span>`);
    if (e.remind === 'alarm') parts.push(`<span class="al">${ic('alarm')}<span class="sr">Sveglia</span></span>`);
    if (e.remind === 'notify') parts.push(`<span class="nt">${ic('bell')}<span class="sr">Notifica</span></span>`);
    const reply = M.isGuest(e) ? { needsAction: 'Da confermare', tentative: 'Forse', declined: 'Rifiutato' }[M.selfOf(e)?.response] : '';
    if (reply) parts.push(`<span>${reply}</span>`);
    const now = !!e.start_time && o.date === M.today() && evNow(e, o);
    // Da dieci minuti prima si entra in riunione dalla riga.
    const sp = M.eventSpan(e, o.start), url = Date.now() > sp.start - 600000 && Date.now() < sp.end && !M.declined(e) && M.meetingUrl(e);
    return `<div class="row evRow ${now ? 'now' : ''} ${evState(e)}" style="--c:${esc(evColor(e))}">
      <span class="evMark ${inkOn(evColor(e))}" aria-hidden="true">${ic('cal')}</span>
      <button class="open" data-open-ev="${esc(e.id)}" data-ev-day="${esc(o.start)}"><span class="ttl">${esc(e.title || 'Evento')}${now ? '<span class="nowPill">Adesso</span>' : ''}</span><span class="meta">${parts.join('')}</span></button>
      ${url ? `<a class="btn sm evJoin" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Entra</a>` : ''}
    </div>`;
  }
  const eventsSection = (label, list, cls = '') => list.length ? `<section><h2 class="secTitle ${cls}"><i class="ev"></i>${label}</h2>
    <div class="rows">${list.map(eventRowHtml).join('')}</div></section>` : '';

  // L'ora di Eventi e Sveglie: un valore nascosto nel modulo e il pulsante che apre il selettore.
  // Con clear c'è la ✕ che la toglie; senza, l'ora è obbligatoria.
  const timeField = (name, value, label, clear) => `<div class="timeField"><input type="hidden" name="${name}" value="${esc(value || '')}"><button type="button" class="inp" data-time-of="${name}" data-label="${label}" aria-haspopup="dialog"></button>${clear ? `<button type="button" class="iconBtn" data-time-off="${name}" aria-label="Togli l'${label.toLowerCase()}">×</button>` : ''}</div>`;
  function paintTimes(f) {
    for (const b of $$('[data-time-of]', f)) {
      const { value } = f[b.dataset.timeOf], off = b.nextElementSibling;
      b.textContent = value || '--:--';
      b.setAttribute('aria-label', b.dataset.label + ': ' + (value || 'nessuna'));
      if (off) off.hidden = !value || b.disabled;
    }
  }
  // Il clic sul pulsante o sulla ✕: il cambio arriva al modulo come da un campo normale.
  function clickTime(e, f) {
    const pick = e.target.closest('[data-time-of]'), off = e.target.closest('[data-time-off]');
    if (!pick && !off) return false;
    const inp = f[pick ? pick.dataset.timeOf : off.dataset.timeOff];
    const set = (value) => {
      if (value === inp.value) return;
      inp.value = value;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      paintTimes(f);
    };
    if (pick) pickTime({ time: inp.value, required: !pick.nextElementSibling, onConfirm: set });
    else { set(''); off.previousElementSibling.focus(); }
    return true;
  }

  const evForm = { remind: 'none', offset: 0, color: null, people: [] };
  const REPLIES = [['accepted', 'Sì'], ['tentative', 'Forse'], ['declined', 'No']];
  const REPLY_TEXT = { accepted: 'ha accettato', tentative: 'forse', declined: 'ha rifiutato', needsAction: 'non ha risposto' };
  // Riunione di un altro: il calendario, il link e la risposta stanno in cima.
  function evTopHtml(ev, lock) {
    const c = S.calendar(ev.calendar), boss = M.attendeesOf(ev).find((a) => a.organizer && !a.self), url = M.meetingUrl(ev), mine = M.selfOf(ev)?.response;
    const why = ev.others && lock ? 'Arriva dal calendario di chi l’ha messo nel progetto: puoi cambiare colore, progetto e promemoria.'
      : lock === 'readonly' ? `${c ? `«${calName(c)}»` : 'Questo calendario'} è in sola lettura: puoi cambiare colore, progetto e promemoria.`
      : lock === 'guest' ? `La riunione è di ${boss?.name || boss?.email}: qui rispondi, e cambi colore, progetto e promemoria.` : '';
    return (why ? `<p class="hint roNote">${esc(why)}</p>` : '')
      + (url ? `<a class="btn primary evJoin" href="${esc(url)}" target="_blank" rel="noopener noreferrer">Entra nella riunione</a>` : '')
      + (lock === 'guest' && mine && c?.invites ? `<div class="field evReply"><span class="lbl" id="lblReply">Ci sarai?</span><div class="seg" role="group" aria-labelledby="lblReply">${REPLIES.map(([v, l]) => `<button type="button" data-reply="${v}" aria-pressed="${v === mine}">${l}</button>`).join('')}</div>
        ${c.invites === 1 ? '<p class="hint">Questo calendario non spedisce le risposte: resta scritta lì, ma chi ti ha invitato non riceve un avviso.</p>' : ''}</div>` : '');
  }
  async function evReply(ev, b, response, all) {
    const box = b?.closest('.seg'), here = sideHere();
    if (box) for (const x of $$('button', box)) x.disabled = true;
    try {
      const r = await S.rsvp(ev.id, response, all);
      const said = REPLIES.find(([v]) => v === response)[1].toLowerCase();
      if (here()) side.close();
      const sent = S.calendar(ev.calendar)?.invites === 1 ? 'Risposta segnata' : 'Risposta inviata';
      toast(`${sent}${all ? ' per tutta la serie' : ''}: ${said}`, r.series ? 'Tutta la serie' : null, () => evReply(ev, null, response, true));
    } catch (e) {
      if (box) for (const x of $$('button', box)) x.disabled = false;
      toast(e.network ? 'Per rispondere serve la rete' : e.message);
    }
  }
  // occ: la volta della serie da cui lo si è aperto. Il modulo mostra il suo giorno.
  function openEvent(ev, defaults = {}, occ = null) {
    const series = !!ev && M.isRepeat(ev.repeat);
    if (series && !occ) occ = M.eventStarts(ev, M.today(), M.addDays(M.today(), 800), 1)[0] || null;
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null; body.onkeydown = null;
    const lastCal = S.calendar(localStorage.getItem('raptor.cal.new'));
    const v = ev || { title: '', project_id: composeDefaults().project_id, start_date: M.today(), start_time: null, end_date: null, end_time: null, location: '', repeat: 'none', remind: 'none', remind_offset: 0, color: null, notes: '',
      busy: 1, attendees: [], calendar: lastCal && !lastCal.readonly && !lastCal.hidden ? lastCal.id : null, ...defaults };
    Object.assign(evForm, { remind: v.remind || 'none', offset: v.remind_offset || 0, color: v.color || null, people: M.guestsOf(v).map((a) => ({ ...a })) });
    const allDay = !v.start_time && !defaults.timed;
    // Un evento in un progetto condiviso lo vedono tutti quelli del progetto.
    const evRo = !!ev && readOnly(ev.project_id), lock = ev ? S.eventLock(ev) : null;
    const evProjects = S.projects().filter((p) => !readOnly(p.id) || p.id === v.project_id);
    // Un evento arrivato da un calendario ne ha sempre uno: si sposta in un altro, non si toglie.
    // Dell'evento di un altro non si sa né in quale sta né chi è invitato.
    const others = !!ev?.others, linked = S.calendar(v.calendar), born = !!ev && !!ev.calendar && M.EXTERNAL_ID.test(ev.id);
    const every = others ? [] : S.calendars().filter((c) => !c.readonly || c.id === v.calendar);
    // Una riunione già spedita si sposta solo dove il servizio la sa spostare.
    const fits = (id) => !ev || !linked || M.canMoveTo(ev, id), cals = every.filter((c) => fits(c.id));
    const noCal = !born && fits(null) ? `<option value="">${S.calendars().some((c) => M.isMainCalendar(c.id) && !c.readonly) ? 'Raptor e calendari principali' : 'Raptor'}</option>` : '';
    const gone = v.calendar && !linked ? `<option value="${esc(v.calendar)}" selected>Calendario non collegato</option>` : '';
    const canInvite = cals.some((c) => c.invites === 2), from = (series && occ) || v.start_date || M.today();
    const upTo = M.addDays(from, M.daysBetween(v.start_date || from, v.end_date ? M.evEnd(v) : v.start_date || from));
    body.innerHTML = head(ev ? 'Evento' : 'Nuovo evento') + `${evRo ? '<p class="hint roNote">Progetto condiviso in sola lettura: puoi guardare, non modificare.</p>' : ''}${ev ? evTopHtml(ev, lock) : ''}<form class="setList evForm ${allDay ? 'allDay' : ''}" id="evForm" novalidate>
      <label class="sr" for="evTitle">Titolo</label>
      <input class="inp title" id="evTitle" name="title" placeholder="Es. Dentista, Riunione con Rossi" maxlength="500" autocomplete="off" value="${esc(v.title)}">
      <label class="chkRow"><input type="checkbox" name="allDay" ${allDay ? 'checked' : ''}> Tutto il giorno</label>
      <div class="evGrid">
        <label class="field"><span>Inizio</span><input class="inp" type="date" name="start_date" value="${esc(from)}" required></label>
        <div class="field evT"><span aria-hidden="true">Ora</span>${timeField('start_time', v.start_time, 'Ora di inizio', true)}</div>
        <label class="field"><span>Fine</span><input class="inp" type="date" name="end_date" value="${esc(upTo)}"></label>
        <div class="field evT"><span aria-hidden="true">Ora</span>${timeField('end_time', v.end_time, 'Ora di fine', true)}</div>
      </div>
      ${cals.length ? `<label class="field"><span>Calendario</span><select class="inp" name="calendar">${noCal}${gone}${cals.map((c) => `<option value="${esc(c.id)}" ${c.id === v.calendar ? 'selected' : ''}>${esc(calName(c))}${c.hidden ? ' (nascosto)' : ''}</option>`).join('')}</select></label>${every.length > cals.length ? '<p class="hint">Con gli invitati passa solo fra i calendari dello stesso account: altrove la riunione andrebbe annullata e rifatta.</p>' : ''}` : ''}
      ${evProjects.length ? `<label class="field"><span>Progetto</span><select class="inp" name="project_id"><option value="">Nessun progetto</option>${evProjects.map((p) => `<option value="${esc(p.id)}" ${p.id === v.project_id ? 'selected' : ''}>${esc(p.name)}${p.people?.length > 1 ? ' · ' + p.people.length + ' persone' : ''}</option>`).join('')}</select></label>` : ''}
      <label class="field"><span>Luogo</span><input class="inp" name="location" maxlength="300" placeholder="Indirizzo, sala, link della call" value="${esc(v.location || '')}"></label>
      ${!others && (canInvite || M.attendeesOf(v).length) ? `<div class="field evPeople"><span class="lbl" id="lblPeople">Invitati</span><ul class="evGuests" aria-labelledby="lblPeople"></ul>
        ${lock || !canInvite ? '' : '<div class="evAdd"><input class="inp" type="email" name="guest" placeholder="nome@esempio.it" autocomplete="off" aria-label="Email da invitare"><button type="button" class="btn" data-guest-add>Aggiungi</button></div>'}
        <p class="hint" id="evInvite" hidden></p></div>` : ''}
      <div class="dateRepeat" data-event-repeat></div>
      <div class="field"><span class="lbl" id="lblEvRemind">Promemoria</span>
        <div class="seg" role="group" aria-labelledby="lblEvRemind" id="evRemind">
          <button type="button" data-v="none">Nessuno</button><button type="button" data-v="notify">${ic('bell')}Notifica</button><button type="button" data-v="alarm">${ic('alarm')}Sveglia</button>
        </div>
        <div class="offs" id="evOffs"></div>
      </div>
      ${cals.length ? `<label class="chkRow"><input type="checkbox" name="free" ${v.busy === 0 ? 'checked' : ''}> Segnami come libero: chi guarda il calendario può fissare altro</label>` : ''}
      <div class="field"><span class="lbl">Colore</span><div class="swatches" id="evColors"></div></div>
      <label class="field"><span>Note</span><textarea class="inp" name="notes" maxlength="20000">${esc(v.notes || '')}</textarea></label>
      <p class="hint warn" id="evErr" hidden></p>
      <div class="btns" id="evBtns"></div>
    </form>`;
    const f = $('#evForm', body), foot = $('#evBtns', body);
    const start = M.settleRepeat(v, v.start_date);
    let repeat = start, repeatStart = f.start_date.value, chosen = false; // chosen: la ripetizione l'ha scelta la persona
    // Com'erano i campi appena aperti: quello che il campo ha normalizzato (gli a capo) non è una modifica.
    const shown = { title: f.title.value, location: f.location.value, notes: f.notes.value };
    const updateRepeat = SD.mountRepeat($('[data-event-repeat]', f), {
      getDate: () => f.start_date.value, getRepeat: () => repeat,
      onRepeat: (next) => {
        repeat = M.settleRepeat(next);
        // Riscelta la stessa: resta la serie di prima, con i suoi giorni saltati.
        // Se spostandosi non reggeva, vale come scelta anche quella proposta.
        const to = f.start_date.value || from, auto = M.moveEventRepeat(start, from, to);
        chosen = ['repeat', 'repeat_step'].some((k) => (repeat[k] || null) !== (auto[k] || null)) || (series && !M.shiftSeries(v, from, to));
        settle();
      },
      event: true, disabled: evRo || !!lock,
    });
    const footer = () => { foot.classList.remove('ask'); foot.innerHTML = `${ev && lock !== 'readonly' ? '<button type="button" class="btn danger" data-ev-del>Elimina</button>' : ''}<button type="submit" class="btn primary grow">Salva</button>`; };
    footer();
    // Cambiato qualcosa dopo la domanda («solo questa, da qui in poi…»): si richiede.
    const settle = () => { if (foot.classList.contains('ask')) footer(); };
    body.oninput = settle;
    if (evRo) for (const el of f.elements) el.disabled = true;
    // Bloccato: restano i campi propri (LOCK_FIELDS in model.js).
    else if (lock) for (const el of [f.title, f.allDay, f.start_date, f.end_date, f.calendar, f.location, f.notes, ...(lock === 'readonly' ? [f.free] : []), ...$$('[data-time-of]', f)]) if (el) el.disabled = true;
    paintTimes(f);
    const paint = () => {
      setSeg($('#evRemind', body), evForm.remind);
      const offs = $('#evOffs', body);
      offs.hidden = evForm.remind === 'none';
      offs.innerHTML = M.OFFSETS.map(([o, l]) => `<button type="button" class="chip" data-ev-off="${o}" aria-pressed="${o === evForm.offset}">${o ? l : "All'orario dell'evento"}</button>`).join('');
      const own = S.calendar(f.calendar?.value)?.color || EV_COLOR;
      $('#evColors', body).innerHTML = [null, ...SWATCHES.filter((c) => c !== EV_COLOR)].map((c) => `<button type="button" class="swb" data-ev-color="${c || ''}" style="background:${esc(c || own)}" aria-pressed="${(c || null) === evForm.color}" aria-label="${c ? SWATCH_NAMES[SWATCHES.indexOf(c)] : 'Colore predefinito'}">${(c || null) === evForm.color ? ic('check') : ''}</button>`).join('');
      const list = $('.evGuests', body);
      if (!list) return;
      const fixed = M.attendeesOf(v).filter((a) => (a.organizer || a.self) && (lock || evForm.people.length));
      list.innerHTML = [...fixed, ...evForm.people].map((a) => `<li><span class="who"><b>${esc(a.name || a.email)}</b><small>${esc([a.name ? a.email : '', a.organizer ? 'organizza' : REPLY_TEXT[a.response] || '', a.self ? 'tu' : '', a.optional ? 'facoltativo' : ''].filter(Boolean).join(' · '))}</small></span>${lock || a.organizer || a.self ? '' : `<button type="button" class="iconBtn" data-guest-off="${esc(a.email)}" aria-label="Togli ${esc(a.name || a.email)}">${ic('close')}</button>`}</li>`).join('');
      const c = S.calendar(f.calendar?.value), say = $('#evInvite', body);
      say.hidden = !!lock || !evForm.people.length;
      say.className = c?.invites === 2 ? 'hint' : 'hint warn';
      say.textContent = c?.invites === 2 ? `Gli inviti, e gli avvisi se cambi qualcosa, li spedisce «${calName(c)}».` : `Da «${c ? calName(c) : 'Raptor'}» non partono inviti: scegli un altro calendario.`;
    };
    paint();
    const fail = (text) => { const err = $('#evErr', body); err.hidden = false; err.textContent = text; err.scrollIntoView({ block: 'nearest' }); };
    // Quello scritto nella casella degli invitati. Falso se non è un indirizzo.
    const addGuest = () => {
      const email = f.guest?.value.trim();
      if (!email) return true;
      if (!M.ATTENDEE_EMAIL.test(email)) { fail(`«${email}» non è un indirizzo email.`); f.guest.focus(); return false; }
      if (!M.attendeesOf({ attendees: [...evForm.people, ...M.attendeesOf(v).filter((a) => a.self || a.organizer)] }).some((a) => a.email.toLowerCase() === email.toLowerCase())) evForm.people.push({ email, response: 'needsAction' });
      f.guest.value = '';
      // Senza un calendario che spedisce inviti non partirebbe niente: si propone il primo.
      if (S.calendar(f.calendar.value)?.invites !== 2 && !born) f.calendar.value = (cals.find((c) => c.invites === 2 && c.id === localStorage.getItem('raptor.cal.new')) || cals.find((c) => c.invites === 2)).id;
      $('#evErr', body).hidden = true;
      paint();
      return true;
    };
    body.onkeydown = (e) => { if (e.key === 'Enter' && e.target === f.guest) { e.preventDefault(); addGuest(); } };
    const ask = (html) => { foot.classList.add('ask'); foot.innerHTML = html + '<button type="button" class="btn" data-ev-del="no">Annulla</button>'; foot.querySelector('button').focus(); };
    // Quali volte: di serie tutte e tre le scelte. «Da qui in poi» dalla prima volta è tutta la serie.
    const WHICH = (attr, cls, can = ['one', 'next', 'all']) => [['one', `Solo ${esc(relDate(occ).toLowerCase())}`], ['next', 'Da qui in poi'], ['all', 'Tutta la serie']]
      .filter(([k]) => can.includes(k) && (k !== 'next' || occ > ev.start_date)).map(([k, l]) => `<button type="button" class="btn ${cls}" ${attr}="${k}">${l}</button>`).join('');
    body.onclick = (e) => {
      if (clickTime(e, f)) return;
      const r = e.target.closest('#evRemind button');
      if (r) { evForm.remind = r.dataset.v; settle(); paint(); return; }
      const o = e.target.closest('[data-ev-off]');
      if (o) { evForm.offset = Number(o.dataset.evOff); settle(); paint(); return; }
      const c = e.target.closest('[data-ev-color]');
      if (c) { evForm.color = c.dataset.evColor || null; settle(); paint(); return; }
      const reply = e.target.closest('[data-reply]');
      if (reply) return void evReply(ev, reply, reply.dataset.reply, false);
      if (e.target.closest('[data-guest-add], [data-guest-off]')) settle();
      if (e.target.closest('[data-guest-add]')) { addGuest(); f.guest.focus(); return; }
      const off = e.target.closest('[data-guest-off]');
      if (off) { evForm.people = evForm.people.filter((a) => a.email !== off.dataset.guestOff); paint(); f.guest?.focus(); return; }
      const which = e.target.closest('[data-ev-save]');
      if (which) return commit(which.dataset.evSave);
      const del = e.target.closest('[data-ev-del]');
      if (!del) return;
      if (del.dataset.evDel === 'no') return footer();
      const id = ev.id, now = S.event(id);
      if (intoccabile(now)) return;
      // Serie: prima si chiede se togliere solo questa volta, le prossime o tutte.
      if (series && occ && !lock && !del.dataset.evDel) return ask(WHICH('data-ev-del', 'danger'));
      side.close();
      const name = ev.title || 'Evento';
      if (del.dataset.evDel === 'one' || del.dataset.evDel === 'next') {
        const { repeat: was, repeat_step, repeat_text, skip } = now, one = del.dataset.evDel === 'one';
        S.saveEvent({ id, ...(one ? { skip: M.addSkip(skip, occ) } : M.splitSeries(now, occ).before) });
        toast(`${one ? 'Tolto' : 'Finisce prima di'} ${relDate(occ).toLowerCase()}: ${name}`, 'Annulla', () => S.saveEvent({ id, repeat: was, repeat_step, repeat_text, skip }));
        return;
      }
      S.deleteEvent(id);
      toast(`Evento eliminato: ${name}`, 'Annulla', () => S.saveEvent({ id, deleted: 0 }));
    };
    body.onchange = (e) => {
      const n = e.target.name;
      settle();
      if (n === 'calendar') paint();
      if (n === 'allDay') { f.classList.toggle('allDay', e.target.checked); if (!e.target.checked && !f.start_time.value) { f.start_time.value = nextHour(); f.end_time.value = addHour(f.start_time.value); paintTimes(f); } }
      if (n === 'start_date') {
        if (!f.end_date.value || f.end_date.value < f.start_date.value) f.end_date.value = f.start_date.value;
        if (f.start_date.value) {
          repeat = M.moveEventRepeat(repeat, repeatStart, f.start_date.value);
          repeatStart = f.start_date.value;
        }
        updateRepeat();
      }
      if (n === 'start_time' && f.start_time.value && (!f.end_time.value || (f.end_date.value <= f.start_date.value && f.end_time.value <= f.start_time.value))) f.end_time.value = addHour(f.start_time.value);
    };
    // I campi del modulo; le date sono quelle della volta mostrata.
    const read = () => {
      const all = f.allDay.checked, end = f.end_date.value && f.end_date.value > f.start_date.value ? f.end_date.value : null;
      const text = (k) => (f[k].value === shown[k] ? v[k] || '' : k === 'notes' ? f[k].value : f[k].value.trim());
      return { title: text('title'), start_date: f.start_date.value, end_date: end, start_time: all ? null : f.start_time.value || null, end_time: all ? null : f.end_time.value || null,
        location: text('location'), notes: text('notes'), remind: evForm.remind, remind_offset: evForm.remind === 'none' ? 0 : evForm.offset, color: evForm.color, project_id: f.project_id ? f.project_id.value || null : v.project_id || null,
        calendar: f.calendar ? f.calendar.value || null : v.calendar || null, busy: f.free?.checked ? 0 : f.free ? 1 : v.busy ?? 1,
        attendees: evForm.people.length ? [...M.attendeesOf(v).filter((a) => a.organizer || a.self), ...evForm.people] : lock ? v.attendees : [] };
    };
    const rule = () => ({ repeat: repeat.repeat, repeat_step: repeat.repeat_step, repeat_text: repeat.repeat_text });
    // La serie com'è adesso spostata al giorno del modulo; null se la sua regola non si sposta così.
    const moved = (row) => M.shiftSeries(row, occ, f.start_date.value);
    const onwards = (now) => ({ ...now, start_date: occ, ...M.splitSeries(now, occ).after });
    // which: di una serie, solo questa volta, da qui in poi, o tutta.
    function commit(which) {
      const now = ev && S.event(ev.id);
      // Il modulo resta aperto: quello che si è scritto si può ancora copiare.
      if (ev && intoccabile(now)) return;
      const all = read(), g = lock ? Object.fromEntries(M.LOCK_FIELDS[lock].filter((k) => k in all).map((k) => [k, all[k]])) : all;
      let saved, undo = null;
      if (which === 'one' || which === 'next') {
        const { id, created_at, updated_at, deleted, ...copy } = now, { repeat: was, repeat_step, repeat_text, skip } = now;
        S.saveEvent({ id, ...(which === 'one' ? { skip: M.addSkip(skip, occ) } : M.splitSeries(now, occ).before) });
        // «Da qui in poi» con la ripetizione di prima: la fine e i giorni saltati restano.
        saved = S.saveEvent({ ...copy, ...g, ...(which === 'one' ? { repeat: 'none', repeat_step: null, repeat_text: null, skip: null } : chosen ? { ...rule(), skip: null } : moved(onwards(now)) || { ...rule(), skip: null }) });
        const born = saved.id;
        undo = () => { S.deleteEvent(born); S.saveEvent({ id, repeat: was, repeat_step, repeat_text, skip }); };
      } else {
        let whole = lock ? {} : rule();
        // Tutta la serie: si sposta di quanto si è spostata questa volta. Se smette di
        // ripetersi, l'evento che resta è quello mostrato.
        if (series && occ && !lock && M.isRepeat(repeat.repeat)) {
          const shift = M.daysBetween(occ, g.start_date), first = M.addDays(now.start_date, shift);
          whole = { start_date: first, ...(!chosen && moved(now)) || { ...rule(), ...(shift && now.skip && { skip: now.skip.split(',').map((d) => M.addDays(d, shift)).join(',') }) } };
          whole.end_date = g.end_date && M.addDays(whole.start_date, M.daysBetween(g.start_date, g.end_date));
        }
        saved = S.saveEvent({ ...(ev ? { id: ev.id } : {}), ...g, ...whole });
        if (series) undo = () => S.saveEvent({ id: ev.id, ...Object.fromEntries(Object.keys({ ...g, ...whole }).map((k) => [k, now[k] ?? null])) });
      }
      if (!ev && f.calendar) localStorage.setItem('raptor.cal.new', saved.calendar || '');
      side.close();
      if (saved.remind !== 'none' && S.isApp) ensureNativePermissions(saved.remind === 'alarm');
      toast(`${ev ? 'Evento salvato' : 'Evento aggiunto'}: ${relDate(all.start_date).toLowerCase()}${saved.start_time ? ' ' + saved.start_time : ''}`, undo ? 'Annulla' : null, undo);
    }
    f.onsubmit = (e) => {
      e.preventDefault();
      if (!f.title.value.trim()) { f.title.focus(); return; }
      if (!f.start_date.value) return fail('Manca la data di inizio.');
      if (!addGuest()) return;
      const g = read();
      if (g.start_time && g.end_time && !g.end_date && g.end_time < g.start_time) return fail('La fine viene prima dell\'inizio.');
      const had = new Set(M.guestsOf(ev).map((a) => a.email.toLowerCase()));
      if (!lock && !others && (evForm.people.some((a) => !had.has(a.email.toLowerCase())) || (evForm.people.length && ev?.calendar !== g.calendar)) && S.calendar(g.calendar)?.invites !== 2) return fail('Per invitare serve un calendario che spedisce gli inviti: sceglilo in «Calendario».');
      // Serie: si chiede che cosa cambiare, se è cambiato qualcosa che non vale solo in Raptor per tutte.
      const same = (k, a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null) || (!a && !b && k !== 'busy');
      const before = { ...v, start_date: from, end_date: upTo > from ? upTo : null };
      const newRule = chosen && ['repeat', 'repeat_step'].some((k) => (repeat[k] || null) !== (start[k] || null));
      if (!series || !occ || lock || !(newRule || Object.keys(g).some((k) => !same(k, k === 'attendees' ? evForm.people.map((a) => a.email) : g[k], k === 'attendees' ? M.guestsOf(v).map((a) => a.email) : before[k])))) return commit('all');
      // Una ripetizione nuova non può valere per una volta sola.
      if (newRule) return ask(WHICH('data-ev-save', 'primary', ['next', 'all']));
      const now = S.event(ev.id) || ev, can = ['one', ...(moved(onwards(now)) ? ['next'] : []), ...(moved(now) ? ['all'] : [])];
      ask((can.length < 3 ? '<p class="hint">Questa ripetizione non si sposta di giorno: per cambiare anche le altre volte, scegli la nuova in «Ripeti».</p>' : '') + WHICH('data-ev-save', 'primary', can));
    };
    if (!side.open) side.showModal();
    if (!ev) setTimeout(() => f.title.focus(), 50);
  }
  const nextHour = () => pad((new Date().getHours() + 1) % 24) + ':00';
  // Quando finisce un evento con quell'inizio: dopo i minuti detti, o un'ora.
  const evFine = (day, time, minutes) => {
    if (!time) return { end_date: day, end_time: null };
    const { end_date, end_time } = RC.eventPatch({ start_time: time }, day, RC.minutes(time), minutes || 60);
    return { end_date, end_time };
  };
  const addHour = (hm) => { const [h, m] = hm.split(':').map(Number); return pad(Math.min(23, h + 1)) + ':' + pad(h + 1 > 23 ? 59 : m); };

  // ── Sveglie ─────────────────────────────────────────────────
  // Suonano a schermo intero nell'app Android, anche ad app chiusa; nel
  // browser solo a pagina aperta o con le notifiche push attive.
  function inLabel(at) {
    const min = Math.round((at - Date.now()) / 60000);
    if (min < 60) return `tra ${Math.max(1, min)} min`;
    if (min < 24 * 60) return `tra ${Math.floor(min / 60)} h${min % 60 ? ' ' + (min % 60) + ' min' : ''}`;
    const d = new Date(at), s = M.ymd(d);
    return `${s === M.addDays(M.today(), 1) ? 'domani' : longDate(s)} alle ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  function nextAlarmOverall() {
    let best = null;
    for (const a of S.alarms()) { const at = M.nextAlarm(a); if (at && (!best || at < best.at)) best = { a, at }; }
    return best;
  }
  function nextAlarmHtml() {
    const n = nextAlarmOverall();
    if (!n) return '';
    return `<button class="nextAlarm" data-act="alarms">${ic('alarm')}<span>Sveglia <b>${esc(n.a.time)}</b> ${esc(inLabel(n.at))}${n.a.label ? ' · ' + esc(n.a.label) : ''}</span></button>`;
  }
  const alarmOn = (a) => !!M.nextAlarm(a);
  // Righe delle sveglie: le stesse nella scheda Sveglie (telefono) e nel
  // pannello laterale (PC).
  function alarmRowsHtml() {
    const list = S.alarms();
    return `${list.map((a) => { const at = M.nextAlarm(a); return `<div class="alRow ${at ? '' : 'off'}">
          <button class="alOpen" data-al-open="${esc(a.id)}"><span class="alTime">${esc(a.time)}</span><span class="alTxt"><b>${esc(a.label || 'Sveglia')}</b><small>${esc(M.daysLabel(a.days))}${at ? ' · ' + esc(inLabel(at)) : ' · spenta'}${a.skip ? ' · salta ' + esc(M.skipList(a.skip).map(longDate).join(', ')) : ''}</small></span></button>
          <label class="aurorSwitch"><input type="checkbox" data-al-on="${esc(a.id)}" ${at ? 'checked' : ''} aria-label="Sveglia delle ${esc(a.time)} ${at ? 'attiva' : 'spenta'}"><span class="track"><span class="thumb"></span></span></label>
        </div>`; }).join('') || `<div class="empty">${rap('dorme')}<b>Nessuna sveglia</b>Aggiungine una: suona a schermo intero anche a telefono bloccato.</div>`}`;
  }
  const alarmHint = () => (S.isApp ? 'Le sveglie suonano dal telefono anche ad app chiusa, senza rete e in modalità silenziosa.' : "Le sveglie suonano solo sul telefono, nell'app Android collegata a questo server. Da qui le prepari e le cambi.");
  function alarmsKick() {
    const n = nextAlarmOverall();
    return n ? `Prossima ${inLabel(n.at)}` : 'Nessuna sveglia accesa';
  }
  function renderSveglie() {
    return `<div class="setList alPage">${alarmRowsHtml()}<p class="hint">${esc(alarmHint())}</p></div>`;
  }
  // Il + (header sul PC, in basso a destra sul telefono): un task nuovo nella
  // vista in cui sei, o una sveglia nuova nella scheda Sveglie.
  // Nell'app sotto i 1280px il + apre l'Aggiunta rapida (#96).
  function newItem() {
    if (ui.tab === 'sveglie' && !desk()) return openAlarm(null);
    if (piu.ingoia) { piu.ingoia = false; return; }
    if (appNav()) return apriAggiunta(composeDefaults());
    openTask(null, composeDefaults());
  }
  // Telefono: la scheda Sveglie. PC: il pannello laterale.
  function showAlarms() {
    if (desk()) return openAlarms();
    if (side.open) side.close();
    go('sveglie');
  }
  // Scheda Sveglie: apri, accendi e spegni come nel pannello.
  $('#main').addEventListener('click', (e) => {
    const o = e.target.closest('[data-al-open]');
    if (o) openAlarm(S.alarm(o.dataset.alOpen));
  });
  $('#main').addEventListener('change', (e) => {
    const c = e.target.closest('[data-al-on]');
    if (!c) return;
    const a = S.saveAlarm({ id: c.dataset.alOn, enabled: c.checked ? 1 : 0 });
    const at = M.nextAlarm(a);
    if (at) { toast(`Sveglia ${inLabel(at)}`); if (S.isApp) ensureNativePermissions(true); }
    render();
  });
  function backToAlarms() {
    if (!desk() && ui.tab === 'sveglie') { if (side.open) side.close(); return render(); }
    openAlarms();
  }
  function openAlarms() {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    const draw = () => {
      body.innerHTML = head('Sveglie') + `<div class="setList">
        ${alarmRowsHtml()}
        <button class="btn primary" data-al-new>+ Nuova sveglia</button>
        <p class="hint">${esc(alarmHint())}</p>
      </div>`;
    };
    draw();
    body.onclick = (e) => {
      const o = e.target.closest('[data-al-open]');
      if (o) return openAlarm(S.alarm(o.dataset.alOpen));
      if (e.target.closest('[data-al-new]')) return openAlarm(null);
    };
    body.onchange = (e) => {
      const c = e.target.closest('[data-al-on]');
      if (!c) return;
      const a = S.saveAlarm({ id: c.dataset.alOn, enabled: c.checked ? 1 : 0 });
      const at = M.nextAlarm(a);
      if (at) { toast(`Sveglia ${inLabel(at)}`); if (S.isApp) ensureNativePermissions(true); }
      draw();
    };
    if (!side.open) side.showModal();
  }
  // occ: il giorno da cui la si è aperta nel calendario (per «elimina solo questo»).
  function openAlarm(al, defaults = {}, occ = null) {
    const body = $('#sideBody');
    body.onchange = null; body.onclick = null; body.oninput = null;
    const v = al || { time: defaults.time || '07:00', label: defaults.label || '', days: defaults.days || '', snooze: 10, skip: null };
    let days = v.days || '';
    let skip = M.skipList(v.skip);
    if (al && al.days && !occ) { const n = M.nextAlarm(al); occ = n ? M.ymd(new Date(n)) : null; }
    body.innerHTML = head(al ? 'Sveglia' : 'Nuova sveglia') + `<form class="setList alForm" id="alForm" novalidate>
      <div class="alBig">${timeField('time', v.time, 'Ora')}</div>
      <label class="field"><span>Nome</span><input class="inp" name="label" maxlength="200" placeholder="Sveglia" value="${esc(v.label || '')}"></label>
      <div class="field"><span class="lbl" id="lblAlDays">Ripeti</span>
        <div class="days" role="group" aria-labelledby="lblAlDays" id="alDays"></div>
        <div class="offs" id="alPresets">
          <button type="button" class="chip" data-al-days="">Una volta</button><button type="button" class="chip" data-al-days="12345">Feriali</button><button type="button" class="chip" data-al-days="1234567">Ogni giorno</button><button type="button" class="chip" data-al-days="67">Fine settimana</button>
        </div>
      </div>
      <label class="field"><span>Posticipa di</span><select class="inp" name="snooze">${[5, 10, 15, 20, 30].map((m) => `<option value="${m}" ${m === (v.snooze || 10) ? 'selected' : ''}>${m} minuti</option>`).join('')}</select></label>
      <div id="alSkip"></div>
      <p class="hint" id="alHint"></p>
      <div class="btns" id="alBtns">${al ? '<button type="button" class="btn danger" data-al-del>Elimina</button>' : ''}<button type="submit" class="btn primary grow">Salva</button></div>
    </form>`;
    const f = $('#alForm', body);
    const draft = () => ({ ...v, time: f.time.value, days, skip: skip.join(','), enabled: 1, date: days ? null : M.onceDate(f.time.value) });
    const paint = () => {
      $('#alDays', body).innerHTML = [1, 2, 3, 4, 5, 6, 7].map((n) => `<button type="button" data-al-day="${n}" aria-pressed="${days.includes(String(n))}" aria-label="${['', 'lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'][n]}">${M.DOW_SHORT[n]}</button>`).join('');
      for (const b of $$('[data-al-days]', body)) b.setAttribute('aria-pressed', String(b.dataset.alDays === days));
      if (!days) skip = [];
      const next = M.nextAlarm(draft());
      const nextS = next && M.ymd(new Date(next));
      $('#alSkip', body).innerHTML = al && days ? skip.map((d) => `<button type="button" class="btn sm" data-al-unskip="${d}">Non saltare ${esc(longDate(d))}</button>`).join('')
        + (next ? `<button type="button" class="btn sm" data-al-skip="${nextS}">Salta la prossima (${esc(longDate(nextS))})</button>` : '') : '';
      const at = M.nextAlarm(draft());
      $('#alHint', body).textContent = at ? `Suona ${inLabel(at)}.` : '';
    };
    paint();
    paintTimes(f);
    body.onclick = (e) => {
      if (clickTime(e, f)) return;
      const d = e.target.closest('[data-al-day]');
      if (d) { const n = d.dataset.alDay; days = days.includes(n) ? days.replace(n, '') : [...days + n].sort().join(''); paint(); return; }
      const p = e.target.closest('[data-al-days]');
      if (p) { days = p.dataset.alDays; paint(); return; }
      const sk = e.target.closest('[data-al-skip]');
      if (sk) { skip = [...skip, sk.dataset.alSkip].sort(); paint(); return; }
      const us = e.target.closest('[data-al-unskip]');
      if (us) { skip = skip.filter((d) => d !== us.dataset.alUnskip); paint(); return; }
      const del = e.target.closest('[data-al-del]');
      if (!del) return;
      const id = al.id;
      // Sveglia che si ripete: prima si chiede se togliere solo quel giorno o tutta la serie.
      if (al.days && occ && !del.dataset.alDel) {
        $('#alBtns', body).innerHTML = `<button type="button" class="btn danger" data-al-del="one">Solo ${esc(relDate(occ).toLowerCase())}</button><button type="button" class="btn danger" data-al-del="all">Tutta la serie</button><button type="button" class="btn" data-al-del="no">Annulla</button>`;
        return;
      }
      if (del.dataset.alDel === 'no') return openAlarm(S.alarm(id), {}, occ);
      if (del.dataset.alDel === 'one') {
        const old = al.skip || null;
        S.saveAlarm({ id, skip: M.addSkip(old, occ) });
        side.close();
        toast(`Sveglia delle ${al.time} tolta ${relDate(occ).toLowerCase()}`, 'Annulla', () => S.saveAlarm({ id, skip: old }));
        return;
      }
      S.deleteAlarm(id);
      toast(`Sveglia delle ${al.time} eliminata`, 'Annulla', () => S.saveAlarm({ id, deleted: 0 }));
      backToAlarms();
    };
    body.onchange = (e) => { if (e.target.name === 'time') paint(); };
    f.onsubmit = (e) => {
      e.preventDefault();
      const saved = S.saveAlarm({ ...(al ? { id: al.id } : {}), time: f.time.value, label: f.label.value.trim(), days, skip: skip.join(','), snooze: Number(f.snooze.value) || 10, enabled: 1, date: null });
      const at = M.nextAlarm(saved);
      if (S.isApp) ensureNativePermissions(true);
      if (at) toast(`Sveglia ${inLabel(at)}`);
      backToAlarms();
    };
    if (!side.open) side.showModal();
  }

  // Un task nuovo che inizia con «sveglia», «evento» o «appuntamento» diventa quello.
  function otherKind(text) {
    if (editing) return null;
    const m = /^\s*(sveglia|evento|appuntamento)\b/i.exec(text || '');
    return m ? (m[1].toLowerCase() === 'sveglia' ? 'alarm' : 'event') : null;
  }
  // Il titolo che avrà la sveglia o l'evento (senza «sveglia»/«evento» e senza «dalle 10 alle 12»).
  function otherTitle(text) {
    let start;
    const rest = String(text || '').replace(/^\s*(sveglia|evento|appuntamento)\b[\s:,-]*/i, '')
      .replace(/\b(?:dalle|dall['’])\s*(\d{1,2})(?:[:.](\d{2}))?\s*(?:alle|all['’]|a|-)\s*\d{1,2}(?:[:.]\d{2})?/i, (_, h, m) => { start = pad(+h) + ':' + (m || '00'); return ' '; });
    return (P.parse(rest, { singleReminder: true, projects: [], ignore: [], due_time: start }).title || '').trim();
  }
  // Dalla barra veloce: «sveglia alle 7 giorni feriali», «evento venerdì
  // dalle 10 alle 12 riunione». Restituisce true se l'ha gestita.
  function quickOther(text) {
    const m = /^\s*(sveglia|evento|appuntamento)\b[\s:,-]*/i.exec(text);
    if (!m) return false;
    const kind = m[1].toLowerCase() === 'sveglia' ? 'alarm' : 'event';
    const notes = qa.open ? $('#qaNotes').value.trim() : '';
    let rest = text.slice(m[0].length);
    let range = null;
    if (kind === 'event') {
      const r = /\b(?:dalle|dall['’])\s*(\d{1,2})(?:[:.](\d{2}))?\s*(?:alle|all['’]|a|-)\s*(\d{1,2})(?:[:.](\d{2}))?/i.exec(rest);
      if (r && +r[1] < 24 && +r[3] < 24) { range = [pad(+r[1]) + ':' + (r[2] || '00'), pad(+r[3]) + ':' + (r[4] || '00')]; rest = (rest.slice(0, r.index) + rest.slice(r.index + r[0].length)).replace(/\s{2,}/g, ' '); }
    }
    const scelte = qContesto(), chip = kind === 'event' ? scelte.dataDalChip && scelte : scelte.oraDalChip && scelte;
    const r = P.parse(rest, { singleReminder: true, projects: [], ignore: [], due_date: chip?.due_date, due_time: chip?.due_time, chip: true, chipTime: chip?.oraDalChip, ...(range && { decided: { due_time: range[0] } }) });
    const title = (r.title || '').trim();
    if (kind === 'alarm') {
      const { due, ora } = qaGiorno(r, chip || {});
      if (!ora) { toast('Scrivi anche l\'ora: «sveglia alle 7»'); return true; }
      const dow = due ? M.isoDow(M.parseYmd(due)) : null;
      const rule = M.readRule(r.repeat);
      const days = !rule || rule.n > 1 || !['DAILY', 'WEEKLY'].includes(rule.freq) ? '' : rule.freq === 'DAILY' ? '1234567' : rule.days.map((x) => M.DAYS.indexOf(x.d) + 1).join('') || String(dow || '');
      const a = S.saveAlarm({ time: ora, label: title, days, enabled: 1, date: !days && due && due !== M.onceDate(ora) && due > M.today() ? due : null });
      const at = M.nextAlarm(a);
      if (S.isApp) ensureNativePermissions(true);
      toast(`Sveglia ${at ? inLabel(at) : a.time}${days ? ' · ' + M.daysLabel(days).toLowerCase() : ''}`, 'Apri', () => openAlarm(S.alarm(a.id)));
    } else {
      const s = qContesto(), g = qaGiorno(r, s), day = g.due || M.today(), start = range ? range[0] : g.ora;
      const length = range ? M.minutesBetween(RC.minutes(range[0]), RC.minutes(range[1])) : r.duration || (s.duration_unit === 'minute' && s.duration);
      const e = S.saveEvent({ title: title || 'Evento', start_date: day, start_time: start || null, project_id: s.project_id || null,
        ...evFine(day, start, length), repeat: r.repeat, repeat_step: r.repeat_step, repeat_text: r.repeat_from ? null : r.repeat_text, remind: r.remind, remind_offset: M.remindOffset(r, day, start || null) ?? 0, notes });
      $('#qaNotes').value = '';
      toast(`Evento ${relDate(e.start_date).toLowerCase()}${e.start_time ? ' ' + e.start_time : ''}: ${e.title}`, 'Apri', () => openEvent(S.event(e.id)));
    }
    $('#quick').value = ''; paintQuick();
    // La sveglia non ha una descrizione: quella scritta resta in vista, così non finisce di nascosto sul task dopo.
    if (qa.open) { qaScelte = { ...qaInizio }; paintQuick(); qaStato(kind === 'alarm' && notes ? 'tutto' : 'meta'); }
    return true;
  }

  // ── Promemoria nel browser a pagina aperta ──────────────────
  // Con le notifiche push attive ci pensa il server (e il service worker
  // avvisa la pagina per la sveglia). Senza, la pagina aperta controlla da
  // sola i promemoria scaduti.
  let lastCheck = Date.now();
  function localReminders() {
    if (S.isApp) return;
    const now = Date.now();
    const due = S.alerts(lastCheck, now);
    const evs = S.events().map((e) => ({ e, r: M.eventReminders(e, lastCheck, 2, 1)[0] })).filter((x) => x.r && x.r.at <= now);
    lastCheck = now;
    if (pushState.subscribed) return;
    for (const { e, r } of evs) {
      const x = eventAlarm(e, r.start);
      if (e.remind === 'alarm') showAlarm(x);
      else if ('Notification' in window && Notification.permission === 'granted') navigator.serviceWorker?.ready.then((reg) => reg.showNotification(x.title, { body: x.body, tag: 'event-' + e.id })).catch(() => toast(`${x.title}: ${x.body}`));
      else toast(`${x.title}: ${x.body}`);
    }
    for (const { task: t, type, reminders: rows } of due) {
      const reminders = rows.map((r) => r.id);
      if (type === 'alarm') showAlarm({ ...t, reminders });
      else if ('Notification' in window && Notification.permission === 'granted') navigator.serviceWorker?.ready.then((r) => r.showNotification(t.title, { body: S.describe(t), tag: `task-${t.id}-${reminders[0]}`, data: { taskId: t.id, reminders, keep: M.staysAfterDone(t, rows) } })).catch(() => toast(`Promemoria: ${t.title}`));
      else toast(`Promemoria: ${t.title}`);
    }
  }

  let alarmAudio = null;
  function beep() {
    try {
      const ctx = alarmAudio || (alarmAudio = new (window.AudioContext || window.webkitAudioContext)());
      const t0 = ctx.currentTime;
      for (let i = 0; i < 3; i++) {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; o.connect(g); g.connect(ctx.destination);
        g.gain.setValueAtTime(0.0001, t0 + i * 0.3);
        g.gain.exponentialRampToValueAtTime(0.3, t0 + i * 0.3 + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + i * 0.3 + 0.2);
        o.start(t0 + i * 0.3); o.stop(t0 + i * 0.3 + 0.22);
      }
    } catch {}
  }
  const eventAlarm = (e, start) => ({ kind: 'event', id: e.id, title: e.title || 'Evento', body: S.describeEvent(e, start), snooze: 10 });
  // Schermata della sveglia nel browser. Task: fatto, posticipa, spegni; reminders sono gli
  // id dei promemoria che suonano, gli unici che «Posticipa» sposta.
  // Evento (kind 'event'): niente «fatto», posticipa qui nella pagina o Ok.
  // Un'altra sveglia mentre la prima è a schermo: aspetta il suo turno.
  const alarmQueue = [];
  let alarmNow = null;
  const alarmKey = (t) => `${t.kind || 'task'}:${t.id}:${t.reminders?.[0] || ''}`;
  function showAlarm(t) {
    if (!t) return;
    const shown = document.querySelector('.alarmOverlay');
    if (shown) {
      if (shown.dataset.key !== alarmKey(t) && !alarmQueue.some((x) => alarmKey(x) === alarmKey(t))) alarmQueue.push(t);
      return;
    }
    alarmNow = t;
    const ev = t.kind === 'event';
    const snooze = t.snooze || 10;
    const el = document.createElement('div');
    el.className = 'alarmOverlay';
    el.dataset.key = alarmKey(t);
    el.setAttribute('role', 'alertdialog');
    el.setAttribute('aria-label', ev ? 'Evento' : 'Sveglia');
    el.innerHTML = `${ev ? '<div class="k">Evento</div>' : ''}<div class="t">${new Date().toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</div><h2>${esc(t.title)}</h2><p>${esc(ev ? t.body || '' : S.describe(t))}</p>
      <div class="btns">${ev ? '' : '<button class="btn primary" data-a="done">Segna come fatto</button>'}<button class="btn ${ev ? 'primary' : ''}" data-a="snooze">Posticipa ${snooze} min</button><button class="btn" data-a="off">${ev ? 'Ok' : 'Spegni'}</button></div>`;
    document.body.appendChild(el);
    beep();
    const iv = setInterval(beep, 1500);
    const stop = setTimeout(() => close(), 5 * 60 * 1000);
    function close() { clearInterval(iv); clearTimeout(stop); el.remove(); alarmNow = null; showAlarm(alarmQueue.shift()); }
    el.addEventListener('click', (e) => {
      const a = e.target.closest('[data-a]')?.dataset.a;
      if (!a) return;
      if (ev) { if (a === 'snooze') setTimeout(() => showAlarm(t), snooze * 60000); }
      else {
        const cur = S.task(t.id);
        if (a === 'done' && cur) {
          // «Fatto» spegne anche le altre in attesa dello stesso task, tranne l'istante preciso di un ricorrente.
          const keep = S.myReminders(t.id).filter((r) => M.staysAfterDone(cur, [r])).map((r) => r.id);
          for (let i = alarmQueue.length; i--;) if (!alarmQueue[i].kind && alarmQueue[i].id === t.id && !alarmQueue[i].reminders?.some((id) => keep.includes(id))) alarmQueue.splice(i, 1);
          S.toggleDone(t.id);
        }
        if (a === 'snooze' && cur) S.snooze(t.id, 10, t.reminders);
      }
      close();
    });
  }
  // Messaggi dal service worker (sveglia arrivata via push, azioni)
  navigator.serviceWorker?.addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type === 'alarm' && m.eventId) { const e = S.event(m.eventId); showAlarm(e ? eventAlarm(e) : { kind: 'event', id: m.eventId, title: m.title, body: m.body, snooze: 10 }); }
    else if (m.type === 'alarm') { S.sync().then(() => showAlarm({ ...(S.task(m.taskId) || { id: m.taskId, title: m.title }), reminders: m.reminders })); }
    if (m.type === 'sync') S.sync();
  });

  // ── Id cambiati dal sync ────────────────────────────────────
  // Una riga mai arrivata sul server può prendere un id nuovo (moveIds in
  // store.js). Qui lo prende tutto quello che ne tiene uno fuori dai dati: un
  // salvataggio con l'id di prima finirebbe su un'altra riga. moved: { vecchio: nuovo }.
  function followIds(moved) {
    const at = (id) => (Object.prototype.hasOwnProperty.call(moved, id) ? moved[id] : id);
    const follow = (o) => { if (o) for (const k of ['id', 'project_id', 'section_id', 'parent_id', 'project_parent_id', 'project']) if (o[k]) o[k] = at(o[k]); };
    for (const o of [alarmNow, ...alarmQueue]) if (o?.reminders) o.reminders = o.reminders.map(at);
    // Task aperto e Foglio; base e parsed: il progetto di un task nuovo.
    for (const o of [editing, fg.ist, base, parsed]) follow(o);
    fRem = new Map([...fRem].map(([id, r]) => [at(id), r]));
    // Commenti e allegati mostrati possono essere della riga che ha quell'id.
    if (editing && Object.values(moved).includes(editing.id)) { $('#fTalk').innerHTML = ''; $('#fFiles').innerHTML = ''; }
    // Aggiunta rapida, gesti in corso, sveglie a schermo.
    for (const o of [qaScelte, qaInizio, qaScelte.progMenu, drag, gd, sw, pd, alarmNow, ...alarmQueue]) follow(o);
    if (alarmNow) $('.alarmOverlay').dataset.key = alarmKey(alarmNow);
    if (lp) { clearTimeout(lp.t); lp = null; }
    const picked = [...sel];
    sel.clear();
    for (const id of picked) sel.add(at(id));
    cmdTask = at(cmdTask);
    if (at(ui.project) !== ui.project) { ui.project = at(ui.project); save('raptor.openProject', ui.project); }
    const pomo = pomoGet();
    if (pomo && at(pomo.id) !== pomo.id) pomoStore({ ...pomo, id: at(pomo.id) });
    // I pannelli aperti, e la pagina se un gesto ne rimanda il ridisegno.
    for (const el of document.body.querySelectorAll('*')) for (const a of [...el.attributes]) {
      const pre = a.value.startsWith('proj:') ? 'proj:' : '', id = a.value.slice(pre.length);
      if (at(id) !== id) el.setAttribute(a.name, pre + at(id));
    }
    // «Modifica come testo»: ogni riga finisce con l'inizio del suo id tra graffe.
    const text = side.open && $('#bkText');
    if (text) {
      text.value = text.value.replace(/\{([A-Za-z0-9_-]{4,64})\}(?=\s*$)/gm, (all, k) => {
        const old = Object.keys(moved).filter((id) => id.startsWith(k));
        return old.length === 1 ? `{${moved[old[0]]}}` : all;
      });
      $('#bkDel').dispatchEvent(new Event('change', { bubbles: true }));
    }
    // Menu e Snackbar con un'azione hanno l'id chiuso dentro, e durano poco.
    closeCtx();
    for (const el of $$('.toast')) if ($('button', el)) el.remove();
    if (cmdk.open) paintCmd();
  }
  S.onMove(followIds);

  // ── Avvio ───────────────────────────────────────────────────
  window.addEventListener('raptor-storage-full', () => toast(S.hasServer() ? 'Spazio del browser pieno: le modifiche si salvano sul server ma non qui' : 'Spazio pieno su questo telefono: le ultime modifiche non sono salvate'));
  async function boot() {
    let startSync = () => S.start();
    if (!S.isApp) {
      const whoami = async () => {
        const { user, version } = await S.api('/api/me', { anyUser: true });
        const before = localStorage.getItem('raptor.owner');
        // Sessione scaduta con modifiche in coda, ed entra un altro: non partono con il suo account.
        if (before && before !== String(user.id) && S.unsent() && !await dropOthers()) {
          await S.api('/api/logout', { body: {}, anyUser: true });
          location.href = '/login.html';
          throw new Error('Rientra con l\'account di prima');
        }
        ui.user = user;
        serverVersion = typeof version === 'string' ? version : undefined;
        if (localStorage.getItem('raptor.owner') !== String(user.id)) { S.resetLocal(); for (const k of ['raptor.saved', 'raptor.places', 'raptor.pomo', 'raptor.copy']) localStorage.removeItem(k); localStorage.setItem('raptor.owner', String(user.id)); }
        S.setOwner(String(user.id));
      };
      try { await whoami(); } catch (e) {
        // Server non raggiungibile ma su questo browser c'è già un accesso: si
        // apre con i dati locali. La sincronizzazione parte solo quando il
        // server conferma chi è l'utente.
        if (!e.network || !localStorage.getItem('raptor.owner')) return;
        startSync = () => {
          let asking = false;
          const retry = async () => {
            if (asking) return;
            asking = true;
            try {
              await whoami();
              clearInterval(timer);
              window.removeEventListener('online', retry);
              S.start();
              render();
            } catch { /* ancora irraggiungibile */ }
            asking = false;
          };
          const timer = setInterval(retry, 30000);
          window.addEventListener('online', retry);
        };
      }
      if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').then(refreshPush).then(render).catch(() => {});
    }
    // Nell'app: chi sono sul server collegato (per il saluto col nome e il
    // profilo). Senza rete resta lo username salvato al collegamento.
    if (S.isApp && S.hasServer()) S.api('/api/me').then(({ user }) => { if (user) ui.user = user; }).catch(() => {});
    const cal = new URLSearchParams(location.search).get('calendar');
    if (cal) {
      history.replaceState(null, '', location.pathname);
      openIntegrations();
      setTimeout(() => toast(cal === 'ok' ? 'Calendario collegato: gli eventi arrivano tra poco' : cal === 'off' ? 'Questo calendario non è attivo sul server' : 'Collegamento del calendario non riuscito'), 800);
    }
    S.onChange(render);
    S.onChange(schedulePull);
    S.onChange(sayLost);
    S.onChange(reteControlla);
    if (S.isApp) setTimeout(reteControlla, 5500);
    S.onChange(() => {
      const n = S.takeTemplateNotice();
      if (n) setTimeout(() => alert(many(n, 'modello è rimasto sul telefono', 'modelli sono rimasti sul telefono')), 0);
    });
    sayLost();
    schedulePull();
    startSync();
    render();
    widgetReady = true;
    if (!window.raptorWidget() && !cal && introOn()) playIntro();
    const quandoLibero = (fn, ms) => setTimeout(function wait(n = 0) {
      if (!$('#intro').hidden || document.querySelector('dialog[open]')) { if (n < 20) setTimeout(() => wait(n + 1), 600); return; }
      fn();
    }, ms);
    const consigli = (ms) => { if (localStorage.getItem('raptor.tips') !== '2') quandoLibero(openTips, ms); };
    // Al primo avvio dell'app, prima dei consigli: a cosa servono le notifiche, poi la richiesta. Una volta sola.
    if (S.isApp && localStorage.getItem('raptor.permessi') !== '1' && nativeStatus()?.notifications === false) quandoLibero(() => {
      localStorage.setItem('raptor.permessi', '1');
      const mancano = permManca(nativeStatus() || {}, ['notifications', 'exact']);
      // Intanto un promemoria può averlo già chiesto.
      if (!mancano.length || permVisti) return consigli(400);
      permDlg.addEventListener('close', () => consigli(400), { once: true });
      openPerm(mancano);
    }, introOn() ? 4000 : 1200);
    else consigli(introOn() ? 4000 : 1200);
    setInterval(localReminders, 15000);
    setInterval(pomoTick, 1000);
    pomoTick();
    // A mezzanotte "oggi" cambia
    // e i conti alla rovescia vanno aggiornati. A scheda nascosta non si
    // ridisegna: lo si fa appena torna visibile.
    const minuteTick = () => { if (!document.hidden && !document.querySelector('dialog[open]')) render(); };
    setInterval(minuteTick, 60000);
    document.addEventListener('visibilitychange', minuteTick);
    window.raptorShowAlarm = (id) => showAlarm(S.task(id));
    window.raptorRender = () => {
      render();
      permTornato();
      reteControlla();
      if (side.open && (sideTitle === 'Impostazioni' || sideParent === openSettings && sideTitle === 'Notifiche')) {
        const top = side.scrollTop;
        openSettingGroup(sideParent ? sideTitle : undefined);
        side.scrollTop = top;
      }
    };
    // Tasto indietro di Android: chiude prima pannelli e ricerca
    window.raptorBack = () => {
      presa.on = presa.giu = false;
      if (ctxEl) { closeCtx(); return true; }
      const open = [...document.querySelectorAll('dialog[open]')].pop();
      if (open === side && (sidePath || sideParent)) { sideBack(); return true; }
      if (open === qa) { qaChiudi(true); return true; }
      if (open) { open.close(); return true; }
      if (selOn()) { clearSel(); return true; }
      if ($('#searchBox').classList.contains('on')) { toggleSearch(); return true; }
      if (['progetto', 'filtri', 'filtro'].includes(ui.tab) || ui.reorder) { go(parentTab()); return true; }
      if (ui.tab === 'prossimi' && appNav() && calApp.exp) { calToggleApp(); return true; }
      if (ui.tab !== 'oggi') { go('oggi'); return true; }
      return false;
    };
    if (S.isApp) setTheme(localStorage.getItem('raptor.theme') || 'auto');
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if ((localStorage.getItem('raptor.theme') || 'auto') === 'auto') setTheme('auto'); });
  }
  boot();
})();
