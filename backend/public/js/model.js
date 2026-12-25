// Regole sui task condivise da browser, app Android e server (Node).
// Le date sono stringhe locali YYYY-MM-DD e HH:MM: il promemoria si calcola
// nel fuso del dispositivo (sul server: TZ del container).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorModel = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const DEFAULT_TIME = '09:00'; // promemoria di un task senza orario

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
  const today = () => ymd(new Date());
  const nowHm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // Id di un evento nato in un calendario esterno (eventIdFor in calsync/engine.js).
  const EXTERNAL_ID = /^[a-z]{2}-[A-Za-z0-9_-]{40}$/;

  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  function computeRemindAt(t) {
    if (!t.remind || t.remind === 'none' || !t.due_date) return null;
    const [hh, mm] = (t.due_time || DEFAULT_TIME).split(':').map(Number);
    const d = parseYmd(t.due_date);
    d.setHours(hh, mm, 0, 0);
    return d.getTime() - (Number(t.remind_offset) || 0) * 60000;
  }

  // Ora locale «2026-12-10T09:00» di un istante.
  const stamp = (at) => { const d = new Date(at); return `${ymd(d)}T${d.toTimeString().slice(0, 5)}`; };
  // Quando suona il promemoria di un task su questo dispositivo. remind_at è
  // calcolato nel fuso di chi ha scritto il task: se è l'ora del task vista da
  // un altro fuso (differenza a quarti d'ora interi, al più 26 ore) vale la
  // stessa ora qui, e local la dice. Se no è un posticipo: conta l'istante.
  function remindHere(t) {
    const at = computeRemindAt(t);
    const diff = Math.abs(at - t.remind_at);
    return at != null && diff % 900000 === 0 && diff <= 26 * 3600000 ? { at, local: stamp(at) } : { at: t.remind_at, local: '' };
  }

  // Ripetizione «ogni N»: every:N:day|week|month|year (es. every:2:week).
  const EVERY = /^every:(\d{1,3}):(day|week|month|year)$/;
  const parseEvery = (r) => { const m = EVERY.exec(r || ''); return m && Number(m[1]) > 0 ? { n: Number(m[1]), unit: m[2] } : null; };
  const isRepeat = (r) => !!r && r !== 'none' && (r in REPEAT_LABEL || !!parseEvery(r));
  function addMonths(d, n) {
    const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }

  function nextDue(date, repeat) {
    const d = parseYmd(date);
    const ev = parseEvery(repeat);
    if (ev) {
      if (ev.unit === 'day') d.setDate(d.getDate() + ev.n);
      else if (ev.unit === 'week') d.setDate(d.getDate() + 7 * ev.n);
      else if (ev.unit === 'month') addMonths(d, ev.n);
      else d.setFullYear(d.getFullYear() + ev.n);
      return ymd(d);
    }
    switch (repeat) {
      case 'daily': d.setDate(d.getDate() + 1); break;
      case 'weekdays': do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6); break;
      case 'weekly': d.setDate(d.getDate() + 7); break;
      case 'monthly': addMonths(d, 1); break;
      case 'yearly': d.setFullYear(d.getFullYear() + 1); break;
      default: return null;
    }
    return ymd(d);
  }

  // Cosa cambia quando si segna fatto: un task ricorrente passa alla
  // prossima scadenza (non prima di oggi) e resta da fare.
  function nextAfterDone(t, now = Date.now()) {
    if (!isRepeat(t.repeat)) return { status: 'done', completed_at: now, last_done_at: now };
    let due = t.due_date || today();
    const min = today();
    do { due = nextDue(due, t.repeat); } while (due && due < min);
    const next = { ...t, due_date: due };
    return { due_date: due, status: 'todo', completed_at: null, last_done_at: now, remind_at: computeRemindAt(next), reminded_at: null };
  }

  // Discendenti quando si segna fatto il task padre (si passano tutti, a ogni
  // livello: descendants): se si chiude, si chiudono anche loro, i ricorrenti
  // senza avanzare; se è ricorrente e passa alla prossima volta, ripartono da fare.
  function childrenAfterDone(parent, children, now = Date.now()) {
    const again = isRepeat(parent.repeat);
    return children
      .filter((c) => (again ? c.status === 'done' : c.status !== 'done'))
      .map((c) => (again ? { id: c.id, status: 'todo', completed_at: null } : { id: c.id, status: 'done', completed_at: now }));
  }

  // ── Sottotask a più livelli (A2, #68) ───────────────────────
  // Fino a 4 livelli sotto la radice: R (0) → L1 → L2 → L3 → L4. Niente giri.
  // get(id): il task con quell'id o null. Un padre assente o cancellato vale
  // come nessun padre, come nell'app.
  const MAX_LEVEL = 4;
  function ancestors(t, get) {
    const out = [], seen = new Set([t.id]);
    for (let p = t.parent_id && get(t.parent_id); p && !p.deleted && !seen.has(p.id); p = p.parent_id && get(p.parent_id)) { seen.add(p.id); out.push(p); }
    return out;
  }
  const level = (t, get) => ancestors(t, get).length;
  function childIndex(tasks) {
    const kids = new Map();
    for (const t of tasks) if (t.parent_id) { if (!kids.has(t.parent_id)) kids.set(t.parent_id, []); kids.get(t.parent_id).push(t); }
    for (const list of kids.values()) list.sort((a, b) => (a.position || 0) - (b.position || 0));
    return kids;
  }
  // I discendenti di id a ogni livello, il padre prima dei figli: { t, d, l3 }
  // con d il livello sotto id e l3 l'id dell'antenato al livello 3 sul ramo.
  // Un task cancellato e quello che sta sotto non contano: per l'app i suoi
  // figli sono radici. Senza ricorsione: una catena lunga (dati vecchi) non
  // esaurisce lo stack.
  function walk(id, kids) {
    const out = [], seen = new Set([id]);
    const stack = [...(kids.get(id) || [])].reverse().map((t) => ({ t, d: 1, l3: null }));
    while (stack.length) {
      const n = stack.pop();
      if (seen.has(n.t.id) || n.t.deleted) continue;
      seen.add(n.t.id);
      out.push(n);
      const l3 = n.d === 3 ? n.t.id : n.l3;
      for (const c of [...(kids.get(n.t.id) || [])].reverse()) stack.push({ t: c, d: n.d + 1, l3 });
    }
    return out;
  }
  const descendants = (id, tasks) => walk(id, childIndex(tasks)).map((n) => n.t);
  // Si può mettere id sotto parentId? No se fa un giro o se id (o, con
  // withSubtree, un suo discendente) finirebbe oltre L4.
  function canNest(id, parentId, tasks, withSubtree = true) {
    if (!parentId) return true;
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const p = byId.get(parentId);
    if (!p) return true;
    const up = [p, ...ancestors(p, (x) => byId.get(x) || null)];
    if (up.some((a) => a.id === id)) return false;
    const below = withSubtree ? Math.max(0, ...walk(id, childIndex(tasks)).map((n) => n.d)) : 0;
    return up.length + below <= MAX_LEVEL;
  }
  // Riaprire un task riapre anche gli antenati chiusi, non fratelli né discendenti.
  const reopenAncestors = (t, get) => ancestors(t, get).filter((a) => a.status === 'done').map((a) => ({ id: a.id, status: 'todo', completed_at: null }));
  // Il sottotask sta nel progetto della radice: segue il padre, ma se gli si
  // cambia progetto (diverso da quello del padre) si stacca e diventa radice.
  function settleProject(t, prev, parent) {
    if (!parent) return {};
    const pid = t.project_id ?? null;
    if (prev && (prev.parent_id ?? null) === (t.parent_id ?? null) && pid !== (prev.project_id ?? null) && pid !== (parent.project_id ?? null)) return { parent_id: null };
    return { project_id: parent.project_id ?? null };
  }
  // Correzioni per l'albero di root (rows: root e i suoi discendenti): chi sta
  // oltre L4 va sotto l'antenato L3, e tutti prendono il progetto della radice.
  function treeFixes(root, rows, kids = childIndex(rows)) {
    const out = [];
    for (const { t, d, l3 } of walk(root.id, kids)) {
      const f = { id: t.id };
      if (d > MAX_LEVEL && t.parent_id !== l3) f.parent_id = l3;
      if ((t.project_id ?? null) !== (root.project_id ?? null)) f.project_id = root.project_id ?? null;
      if (Object.keys(f).length > 1) out.push(f);
    }
    return out;
  }
  // Dati salvati prima del limite: i giri si spezzano (perde il padre chi
  // chiude il giro) e le catene oltre L4 si appiattiscono. Nessun task si
  // elimina. Torna [{ id, parent_id }] da scrivere.
  function repairTree(rows) {
    const byId = new Map(rows.map((r) => [r.id, { ...r }]));
    const fixes = new Map(), state = new Map();
    for (const r of byId.values()) {
      const path = [];
      let cur = r;
      while (cur && !state.has(cur.id)) { state.set(cur.id, 1); path.push(cur); cur = byId.get(cur.parent_id); }
      if (cur && state.get(cur.id) === 1) { const last = path[path.length - 1]; last.parent_id = null; fixes.set(last.id, null); }
      for (const n of path) state.set(n.id, 2);
    }
    const all = [...byId.values()], kids = childIndex(all);
    for (const root of all.filter((r) => !r.deleted && (!byId.get(r.parent_id) || byId.get(r.parent_id).deleted))) {
      for (const f of treeFixes({ id: root.id }, all, kids)) if ('parent_id' in f) fixes.set(f.id, f.parent_id);
    }
    return [...fixes].map(([id, parent_id]) => ({ id, parent_id }));
  }
  // «Esplodi» su par (A2 §8): i figli diretti kids salgono di un livello, al
  // posto di par, con i loro sottoalberi; quello che a loro manca (data,
  // priorità, assegnati, sezione) lo prendono da par. Torna { patches, undo }:
  // i campi da salvare e quelli che rimettono tutto com'era.
  function explodePatch(par, kids) {
    const first = kids[0]?.position || 0;
    const patches = kids.map((k) => {
      const f = { id: k.id, parent_id: par.parent_id || null, position: par.position + (k.position - first) / 1e6 };
      if (!k.due_date && par.due_date) { f.due_date = par.due_date; f.due_time = par.due_time || null; }
      if (!k.priority && par.priority) f.priority = par.priority;
      if (!(k.assignees || []).length && (par.assignees || []).length) f.assignees = par.assignees;
      // Una radice che esplode lascia la sua sezione ai figli che diventano radici.
      if (!par.parent_id && par.section_id) f.section_id = par.section_id;
      return f;
    });
    const undo = kids.map((k) => ({ id: k.id, parent_id: k.parent_id ?? null, position: k.position, due_date: k.due_date ?? null, due_time: k.due_time ?? null,
      priority: k.priority ?? 0, assignees: k.assignees || [], section_id: k.section_id || null }));
    return { patches, undo };
  }
  // Righe riparate in ordine di livello (radici prima): chi crea un albero
  // riga per riga (import) trova sempre il padre già creato.
  function byLevel(rows) {
    const fix = new Map(repairTree(rows).map((f) => [f.id, f.parent_id]));
    const fixed = rows.map((r) => (fix.has(r.id) ? { ...r, parent_id: fix.get(r.id) } : r));
    const byId = new Map(fixed.map((r) => [r.id, r]));
    return fixed.map((r) => [r, level(r, (x) => byId.get(x) || null)]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  }

  // ── Rientro e uscita (A3, #105; ticket #119) ────────────────
  // Spostamenti di livello: tornano { id, parent_id, position } da salvare, o
  // null se non cambia niente o se la regola lo vieta. Mai appiattimento a L4:
  // il sottoalbero del task conta sempre. L'ordine automatico delle radici non
  // cambia; position decide solo fra fratelli (e a pari data fra le radici).
  const getterOf = (tasks) => { const byId = new Map(tasks.map((t) => [t.id, t])); return (x) => byId.get(x) || null; };
  // Padre vivo di t, come per level: assente o cancellato vale come nessuno.
  const liveParent = (t, get) => { const p = t && t.parent_id ? get(t.parent_id) : null; return p && !p.deleted ? p : null; };
  // Quanti livelli scende il ramo sotto id (0 senza figli).
  const branchDepth = (id, tasks) => Math.max(0, ...walk(id, childIndex(tasks)).map((n) => n.d));
  // Fratelli in ordine di posizione: figli di parentId o, senza padre, radici
  // dello stesso progetto.
  function siblings(parentId, projectId, tasks, get) {
    return tasks.filter((t) => !t.deleted && (parentId ? t.parent_id === parentId : !liveParent(t, get) && (t.project_id ?? null) === (projectId ?? null)))
      .sort((a, b) => (a.position || 0) - (b.position || 0));
  }
  // Posizione subito dopo afterId (in testa se null) fra i fratelli, senza id.
  function positionAfter(parentId, afterId, tasks, { id = null, projectId = null } = {}) {
    const get = getterOf(tasks);
    const sib = siblings(parentId, projectId, tasks, get).filter((t) => t.id !== id);
    const i = afterId ? sib.findIndex((t) => t.id === afterId) : -1;
    const prev = i >= 0 ? sib[i] : null, next = sib[i + 1] || null;
    const pos = (x) => x.position || 0;
    if (prev && next) return (pos(prev) + pos(next)) / 2;
    if (prev) return pos(prev) + 1;
    if (next) return pos(next) - 1;
    return null;
  }
  // id sotto parentId (null: radice del suo progetto), subito dopo afterId.
  function moveTo(id, parentId, afterId, tasks) {
    const get = getterOf(tasks), t = get(id);
    if (!t || (parentId && !canNest(id, parentId, tasks))) return null;
    const projectId = parentId ? get(parentId)?.project_id ?? null : t.project_id ?? null;
    const sib = siblings(parentId, projectId, tasks, get);
    const same = (liveParent(t, get)?.id ?? null) === (parentId || null);
    // Già lì (stesso padre, subito dopo afterId): non si tocca niente.
    if (same) { const i = sib.findIndex((x) => x.id === id), prev = sib[i - 1]; if ((prev?.id ?? null) === (afterId || null)) return null; }
    const position = positionAfter(parentId, afterId, tasks, { id, projectId });
    return { id, parent_id: parentId || null, position: position ?? t.position };
  }
  // «Porta su di un livello» e Ctrl+[: chi esce va subito dopo il ramo
  // dell'ex padre, fra i fratelli di quello.
  function outdentPatch(id, tasks) {
    const get = getterOf(tasks), p = liveParent(get(id), get);
    return p ? moveTo(id, liveParent(p, get)?.id ?? null, p.id, tasks) : null;
  }
  // Ctrl+] e «Sposta sotto un task…»: id diventa l'ultimo figlio di parentId.
  function nestPatch(id, parentId, tasks) {
    const get = getterOf(tasks);
    const last = siblings(parentId, null, tasks, get).filter((t) => t.id !== id).pop();
    return moveTo(id, parentId, last ? last.id : null, tasks);
  }
  // Padri offerti da «Sposta sotto un task…»: task aperti dello stesso
  // progetto (un completato sparisce dall'albero, A3) sotto cui id e il suo
  // ramo restano entro L4 (come canNest), escluso il padre attuale; in ordine
  // d'albero, con il livello. Indice dei figli, ramo di id e profondità si
  // calcolano una volta: lineare nei task.
  function nestTargets(id, tasks) {
    const get = getterOf(tasks), t = get(id);
    if (!t) return [];
    const pid = t.project_id ?? null, cur = liveParent(t, get)?.id ?? null;
    const mine = walk(id, childIndex(tasks));
    const branch = new Set([id, ...mine.map((n) => n.t.id)]);
    const room = MAX_LEVEL - 1 - Math.max(0, ...mine.map((n) => n.d));
    const live = tasks.filter((x) => !x.deleted && x.status !== 'done' && (x.project_id ?? null) === pid);
    const kids = childIndex(live), out = [];
    for (const r of live.filter((x) => !liveParent(x, get)).sort((a, b) => (a.position || 0) - (b.position || 0))) {
      for (const n of [{ t: r, d: 0 }, ...walk(r.id, kids)]) if (n.t.id !== cur && !branch.has(n.t.id) && n.d <= room) out.push({ t: n.t, lvl: n.d });
    }
    return out;
  }
  // Sezione «Fatti» (A3): i task completati, sottotask compresi, i più
  // recenti prima, al massimo max.
  const doneList = (tasks, max = 50) => tasks.filter((t) => t.status === 'done').sort((a, b) => (b.completed_at || 0) - (a.completed_at || 0)).slice(0, max);
  // Linea del trascinamento fra la riga sopra (aboveId) e quella sotto
  // (belowId), senza il task trascinato id e il suo ramo (null per il +):
  // { min, max } dei livelli possibili, o null se lì non può stare. Più a
  // destra di un livello sotto la riga sopra no; più a sinistra della riga
  // sotto no (spezzerebbe il suo ramo); il ramo di id deve restare entro L4.
  function lineLevels(id, aboveId, belowId, tasks) {
    const get = getterOf(tasks), above = aboveId ? get(aboveId) : null, below = belowId ? get(belowId) : null;
    const max = Math.min(above ? level(above, get) + 1 : 0, MAX_LEVEL - (id ? branchDepth(id, tasks) : 0));
    const min = below ? level(below, get) : 0;
    return min <= max ? { min, max } : null;
  }
  // Dove va chi è lasciato sotto aboveId al livello lvl: { parent_id, after },
  // con after il fratello che lo precede (null: primo figlio).
  function lineSpot(aboveId, lvl, tasks) {
    const get = getterOf(tasks), above = aboveId ? get(aboveId) : null;
    if (!above) return { parent_id: null, after: null };
    const chain = [above, ...ancestors(above, get)], la = chain.length - 1;   // chain[k] sta a livello la - k
    if (lvl > la) return { parent_id: above.id, after: null };
    return { parent_id: lvl > 0 ? chain[la - lvl + 1].id : null, after: chain[la - lvl].id };
  }
  const dropPatch = (id, aboveId, lvl, tasks) => { const s = lineSpot(aboveId, lvl, tasks); return moveTo(id, s.parent_id, s.after, tasks); };


  // ── Eventi del calendario ───────────────────────────────────
  // Un evento non si spunta: ha un inizio (start_date, start_time) e una fine
  // (end_date, end_time). Senza orario dura tutto il giorno. Può ripetersi come
  // i task; un evento di più giorni si ripete intero.
  const evEnd = (e) => (e.end_date && e.end_date >= e.start_date ? e.end_date : e.start_date);
  const daysBetween = (a, b) => Math.round((parseYmd(b) - parseYmd(a)) / 86400000);
  // Date di inizio delle volte in cui l'evento accade, da from a to compresi.
  function eventStarts(e, from, to, max = 400) {
    if (!e || !e.start_date) return [];
    const out = [];
    if (!isRepeat(e.repeat)) { if (e.start_date >= from && e.start_date <= to) out.push(e.start_date); return out; }
    let d = e.start_date, n = 0;
    const skip = e.skip ? String(e.skip).split(',') : [];
    // Ripetizione giornaliera o «ogni N giorni»: si salta subito vicino a from.
    const ev = parseEvery(e.repeat);
    const step = e.repeat === 'daily' ? 1 : ev && ev.unit === 'day' ? ev.n : ev && ev.unit === 'week' ? 7 * ev.n : e.repeat === 'weekly' ? 7 : 0;
    if (step && d < from) d = addDays(d, Math.floor(daysBetween(d, from) / step) * step);
    while (d && d <= to && n++ < 5000) {
      if (d >= from && !skip.includes(d)) { out.push(d); if (out.length >= max) break; }
      d = nextDue(d, e.repeat);
    }
    return out;
  }
  // Giorni in cui l'evento è in calendario (anche quelli in mezzo a un evento lungo).
  function eventDays(e, from, to) {
    const len = daysBetween(e.start_date, evEnd(e));
    const days = [];
    for (const s of eventStarts(e, daysBetween(e.start_date, from) <= len ? e.start_date : addDays(from, -len), to)) {
      for (let i = Math.max(0, daysBetween(s, from)), end = Math.min(len, daysBetween(s, to)); i <= end; i++) days.push({ date: addDays(s, i), start: s, first: i === 0, last: i === len });
    }
    return days;
  }
  const occursOn = (e, day) => eventDays(e, day, day)[0] || null;
  // Inizio e fine (ms) della volta che parte il giorno s.
  function eventSpan(e, s) {
    const [h1, m1] = (e.start_time || '00:00').split(':').map(Number);
    const a = parseYmd(s); a.setHours(h1, m1, 0, 0);
    const endDay = addDays(s, daysBetween(e.start_date, evEnd(e)));
    const b = parseYmd(endDay);
    if (e.start_time && e.end_time) { const [h2, m2] = e.end_time.split(':').map(Number); b.setHours(h2, m2, 0, 0); }
    else if (e.start_time) { b.setTime(a.getTime() + 60 * 60000); }
    else b.setDate(b.getDate() + 1);
    return { start: a.getTime(), end: Math.max(b.getTime(), a.getTime()) };
  }
  // Promemoria delle prossime volte dopo «after» (ms), fino a «days» giorni.
  function eventReminders(e, after = Date.now(), days = 30, max = 20) {
    if (!e || !e.remind || e.remind === 'none' || e.deleted) return [];
    const off = (Number(e.remind_offset) || 0) * 60000;
    const from = ymd(new Date(after)), to = ymd(new Date(after + (days + 31) * 86400000));
    const out = [];
    for (const s of eventStarts(e, addDays(from, -1), to)) {
      const [hh, mm] = (e.start_time || DEFAULT_TIME).split(':').map(Number);
      const d = parseYmd(s); d.setHours(hh, mm, 0, 0);
      const at = d.getTime() - off;
      if (at > after && at <= after + days * 86400000) out.push({ start: s, at });
      if (out.length >= max) break;
    }
    return out;
  }

  // ── Sveglie ─────────────────────────────────────────────────
  // time HH:MM; days: i giorni della settimana come cifre (1 lunedì … 7
  // domenica, es. «12345»); vuoto = una volta sola, il giorno «date».
  // skip: giorni da saltare, «2026-12-10,2026-12-17».
  const skipList = (s) => String(s || '').split(',').filter(Boolean);
  const isoDow = (d) => ((d.getDay() + 6) % 7) + 1;
  function nextAlarm(a, after = Date.now()) {
    if (!a || a.deleted || !a.enabled || !/^\d\d:\d\d$/.test(a.time || '')) return null;
    const [hh, mm] = a.time.split(':').map(Number);
    const days = String(a.days || '');
    if (!days) {
      if (!a.date) return null;
      const d = parseYmd(a.date); d.setHours(hh, mm, 0, 0);
      return d.getTime() > after ? d.getTime() : null;
    }
    const d = new Date(after); d.setHours(hh, mm, 0, 0);
    if (d.getTime() <= after) { d.setDate(d.getDate() + 1); d.setHours(hh, mm, 0, 0); }
    const skip = skipList(a.skip);
    for (let i = 0; i < 60; i++) {
      if (days.includes(String(isoDow(d))) && !skip.includes(ymd(d))) return d.getTime();
      d.setDate(d.getDate() + 1); d.setHours(hh, mm, 0, 0);
    }
    return null;
  }
  // Una sveglia «una volta» senza data suona la prossima volta che arriva quell'ora.
  function onceDate(time, now = new Date()) {
    const [hh, mm] = time.split(':').map(Number);
    const d = new Date(now); d.setHours(hh, mm, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return ymd(d);
  }
  const DOW_SHORT = ['', 'L', 'M', 'M', 'G', 'V', 'S', 'D'];
  const DOW_NAME = ['', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab', 'dom'];
  function daysLabel(days) {
    const s = [...new Set(String(days || ''))].filter((c) => c >= '1' && c <= '7').sort().join('');
    if (!s) return 'Una volta';
    if (s === '1234567') return 'Ogni giorno';
    if (s === '12345') return 'Giorni feriali';
    if (s === '67') return 'Fine settimana';
    return [...s].map((c) => DOW_NAME[c]).join(' ');
  }

  // Testo della notifica; nell'app è anche in Rules.kt (casi comuni: tests/casi-sveglie.json).
  const alarmBody = (a) => `Sveglia delle ${a.time} · ${daysLabel(a.days).toLowerCase()}`;

  const REPEAT_LABEL = { none: 'Non si ripete', daily: 'Ogni giorno', weekdays: 'Giorni feriali', weekly: 'Ogni settimana', monthly: 'Ogni mese', yearly: 'Ogni anno' };
  const UNIT_LABEL = { day: ['giorno', 'giorni'], week: ['settimana', 'settimane'], month: ['mese', 'mesi'], year: ['anno', 'anni'] };
  function repeatLabel(r) {
    const ev = parseEvery(r);
    if (!ev) return REPEAT_LABEL[r] || REPEAT_LABEL.none;
    const [one, many] = UNIT_LABEL[ev.unit];
    return ev.n === 1 ? `Ogni ${one}` : `Ogni ${ev.n} ${many}`;
  }
  // Priorità: 0 nessuna, 1 alta, 2 media, 3 bassa (come !1 !2 !3 o p1 p2 p3).
  const PRIORITY_LABEL = { 0: 'Nessuna', 1: 'Alta', 2: 'Media', 3: 'Bassa' };
  const PRIORITY_COLOR = { 1: '#d64545', 2: '#d98c00', 3: '#2f6f9f' };
  const OFFSETS = [[0, "All'ora"], [10, '10 min prima'], [30, '30 min prima'], [60, '1 ora prima'], [1440, '1 giorno prima']];

  // ── Data di un task ─────────────────────────────────────────
  const GIORNI_B = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
  const MESI_B = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
  // «Oggi», «Domani», «Ieri», nei prossimi giorni «mer 16», poi «3 gen»
  // (con l'anno se non è quello di oggi).
  function relDate(s, oggi = today()) {
    if (s === oggi) return 'Oggi';
    if (s === addDays(oggi, 1)) return 'Domani';
    if (s === addDays(oggi, -1)) return 'Ieri';
    const d = parseYmd(s);
    const diff = daysBetween(oggi, s);
    if (diff > 1 && diff < 7) return GIORNI_B[d.getDay()] + ' ' + d.getDate();
    return `${d.getDate()} ${MESI_B[d.getMonth()]}${d.getFullYear() !== parseYmd(oggi).getFullYear() ? ' ' + d.getFullYear() : ''}`;
  }
  // In ritardo: scaduto ieri o prima, oppure oggi con l'ora già passata.
  const isLate = (t, oggi = today(), ora = nowHm()) => t.status !== 'done' && !!t.due_date &&
    (t.due_date < oggi || (t.due_date === oggi && !!t.due_time && t.due_time < ora));
  // Widget «Oggi» dell'app: ritardi, task ed eventi di oggi e dei giorni dopo,
  // già in ordine. I giorni dopo servono se l'app resta chiusa oltre mezzanotte.
  function widgetDays(tasks, events, now = Date.now(), n = 7) {
    const t0 = ymd(new Date(now));
    const last = addDays(t0, n - 1);
    const open = tasks.filter((t) => t.status !== 'done' && t.due_date && t.due_date <= last);
    return Array.from({ length: n }, (_, k) => {
      const day = addDays(t0, k);
      const hm = k ? '00:00' : new Date(now).toTimeString().slice(0, 5);
      const late = (t) => isLate(t, day, hm);
      const items = open.filter((t) => t.due_date <= day)
        .sort((a, b) => (late(b) - late(a)) || (a.due_time || '99').localeCompare(b.due_time || '99') || (a.priority || 9) - (b.priority || 9));
      const rows = items.map((t) => ({ title: t.title || 'Senza titolo', time: t.due_date < day ? '' : t.due_time || '', late: late(t) }));
      // Gli eventi del giorno non ancora finiti, al loro orario.
      for (const e of events) {
        const o = occursOn(e, day);
        if (!o || eventSpan(e, o.start).end < now) continue;
        const time = o.first && e.start_time ? e.start_time : '';
        const i = time ? rows.findIndex((r) => !r.late && (!r.time || r.time > time)) : rows.findIndex((r) => !r.late);
        rows.splice(i < 0 ? rows.length : i, 0, { title: '◷ ' + (e.title || 'Evento'), time, late: false });
      }
      return { date: day, count: items.length, items: rows.slice(0, 5) };
    });
  }
  // Data e ora nella riga del task dell'app (variante B di T7, #45).
  // tono: «late» in ritardo (rosso), «today» oggi (verde), «tomorrow» domani
  // (arancione), «» altrimenti e per i task fatti. giorno: il giorno che la
  // vista mostra già (Oggi in Oggi, il giorno del gruppo in Prossimi): per un
  // task di quel giorno resta solo l'ora, e senza ora non c'è niente da dire.
  // null se non c'è niente da mostrare.
  function dataRiga(t, { giorno = null, oggi = today(), ora = nowHm() } = {}) {
    if (!t.due_date) return null;
    const tono = isLate(t, oggi, ora) ? 'late' : t.status === 'done' ? ''
      : t.due_date === oggi ? 'today' : t.due_date === addDays(oggi, 1) ? 'tomorrow' : '';
    const soloOra = t.due_date === giorno;
    const testo = soloOra ? t.due_time || '' : relDate(t.due_date, oggi) + (t.due_time ? ' ' + t.due_time : '');
    return testo ? { testo, tono, soloOra } : null;
  }
  // ── Sezioni (B2/B3, #125; ticket #126) ──────────────────────
  // Sezioni della vista Elenco e colonne del Kanban sono la stessa cosa: righe
  // { id, project_id, name, position, archived, deleted, created_at,
  // config: { limit, pull, rules } }. Solo i task radice hanno section_id; un
  // progetto nuovo ha 0 sezioni e i task senza sezione (section_id null) sono
  // «Senza sezione». Le regole d'ingresso (config.rules) stanno solo qui.
  const SECTION_MAX = 20, SECTION_NAME_MAX = 120, SECTION_GAP = 1e-6;
  const S_STATUS = ['todo', 'doing', 'done'], S_DUE = ['today', 'tomorrow', '+3', '+7', 'none'], S_REMIND = ['none', 'notify', 'alarm'], S_PULL = ['late', 'today'];
  const cleanText = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const foldTitle = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

  // Nome valido (spazi agli estremi e caratteri di controllo tolti, al massimo
  // 120 caratteri) o '' se vuoto. Nomi uguali sono ammessi: conta l'id.
  const sectionName = (v) => cleanText(v, SECTION_NAME_MAX);
  // Regole «quando un task entra qui»: status, due, priority, remind, assign,
  // labels, subs, subsDone. Quel che non è valido si scarta.
  function cleanRules(r) {
    const out = {};
    if (!r || typeof r !== 'object') return out;
    if (S_STATUS.includes(r.status)) out.status = r.status;
    if (S_DUE.includes(r.due)) out.due = r.due;
    if ([0, 1, 2, 3].includes(r.priority)) out.priority = r.priority;
    if (S_REMIND.includes(r.remind)) out.remind = r.remind;
    if (r.subsDone === true) out.subsDone = true;
    const subs = (Array.isArray(r.subs) ? r.subs : []).map((x) => cleanText(x, 200)).filter(Boolean).slice(0, 20);
    if (subs.length) out.subs = subs;
    if (r.assign && typeof r.assign === 'object' && Array.isArray(r.assign.to)) {
      const to = [...new Set(r.assign.to.map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 20);
      const add = r.assign.add === true;
      if (to.length || !add) out.assign = { to, add };
    }
    if (r.labels && typeof r.labels === 'object') {
      const list = (v) => (Array.isArray(v) ? v : []).map((x) => (typeof x === 'string' ? x.replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40) : '')).filter(Boolean)
        .filter((x, k, a) => a.findIndex((y) => y.toLowerCase() === x.toLowerCase()) === k).slice(0, 10);
      const add = list(r.labels.add), remove = list(r.labels.remove).filter((x) => !add.some((y) => y.toLowerCase() === x.toLowerCase()));
      if (add.length || remove.length) out.labels = { add, remove };
    }
    return out;
  }
  // config della sezione: limit 0..99, pull '' | late | today, rules.
  const cleanSectionConfig = (c) => {
    c = c && typeof c === 'object' ? c : {};
    return { limit: Math.max(0, Math.min(99, Math.round(Number(c.limit)) || 0)), pull: S_PULL.includes(c.pull) ? c.pull : '', rules: cleanRules(c.rules) };
  };
  // position ASC, created_at ASC, id ASC: ordine uguale ovunque.
  const sortSections = (list) => [...list].sort((a, b) => (a.position || 0) - (b.position || 0) || (a.created_at || 0) - (b.created_at || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Le sezioni vive (né eliminate né archiviate) di un progetto, in ordine.
  const activeSections = (sections, projectId) => sortSections(sections.filter((s) => !s.deleted && !s.archived && (s.project_id ?? null) === (projectId ?? null)));
  const canAddSection = (sections, projectId) => activeSections(sections, projectId).length < SECTION_MAX;
  // Dove mettere una sezione nell'ordine: list = le sezioni del progetto in
  // ordine, senza quella che si sposta; index = quante ne precedono. Torna
  // { position, renumber }: in coda max + 1, tra due vicine la media; se il
  // passo scende sotto 1e-6 si rinumera tutto da 1 (renumber: [{ id, position }]).
  function sectionSlot(list, index, id = null) {
    const at = Math.max(0, Math.min(list.length, index));
    const prev = list[at - 1], next = list[at];
    if (!prev && !next) return { position: 1, renumber: null };
    if (!next) return { position: prev.position + 1, renumber: null };
    if (!prev) return { position: next.position - 1, renumber: null };
    // La media deve stare davvero fra le due: con valori grandi (l'ora di creazione dei task) due vicine possono non avere numeri in mezzo.
    const mid = (prev.position + next.position) / 2;
    if (next.position - prev.position >= SECTION_GAP && mid > prev.position && mid < next.position) return { position: mid, renumber: null };
    const order = [...list.slice(0, at), { id }, ...list.slice(at)];
    const renumber = order.map((s, i) => ({ id: s.id, position: i + 1 })).filter((s) => s.id !== id);
    return { position: at + 1, renumber };
  }
  // section_id che un task può avere: i sottotask non ne hanno; una sezione
  // eliminata, assente o di un altro progetto vale come nessuna. get(id) dà la sezione.
  function settleSection(t, isSub, get) {
    if (isSub || !t.section_id) return null;
    const s = get(t.section_id);
    return s && !s.deleted && (s.project_id ?? null) === (t.project_id ?? null) ? s.id : null;
  }
  // Vista Elenco del progetto a sezioni (B4): prima il gruppo senza intestazione
  // (task senza sezione o con una sezione che qui non c'è), poi le sezioni nel
  // loro ordine, anche vuote. open e done già in ordine; ogni task va nel gruppo
  // di sectionOf(t) (per un sottotask fatto, la sezione della sua radice); i fatti
  // di una sezione assente non compaiono.
  // Torna [{ section: null | sezione, open: [], done: [] }].
  function listGroups(sections, open, done, sectionOf = (t) => t.section_id) {
    const out = [{ section: null, open: [], done: [] }, ...sections.map((s) => ({ section: s, open: [], done: [] }))];
    const at = new Map(sections.map((s, i) => [s.id, i + 1]));
    for (const t of open) out[at.get(sectionOf(t)) || 0].open.push(t);
    // Un fatto di una sezione che qui non c'è (archiviata, o di un altro progetto) non si mostra.
    for (const t of done) { const s = sectionOf(t); if (!s || at.has(s)) out[at.get(s) || 0].done.push(t); }
    return out;
  }
  // Posizione per un task che entra in fondo a una sezione (sectionId null: senza
  // sezione) del progetto: dopo l'ultima radice che c'è già.
  function sectionEnd(tasks, projectId, sectionId) {
    let max = 0;
    for (const t of tasks) if (!t.parent_id && !t.deleted && (t.project_id ?? null) === (projectId ?? null) && (t.section_id || null) === (sectionId || null)) max = Math.max(max, t.position || 0);
    return max + 1;
  }

  // Cosa cambia in un task che entra in una sezione con queste regole (lo stato è a parte).
  function entryPatch(t, r, today) {
    const p = {};
    if (r.due === 'none') { p.due_date = null; p.due_time = null; }
    else if (r.due) p.due_date = r.due === 'today' ? today : addDays(today, r.due === 'tomorrow' ? 1 : Number(r.due));
    if (r.priority !== undefined) p.priority = r.priority;
    if (r.remind) {
      p.remind = r.remind;
      if (r.remind === 'none') p.remind_offset = 0;
      else if (!('due_date' in p ? p.due_date : t.due_date)) p.due_date = today;
    }
    for (const k of Object.keys(p)) if (p[k] === t[k] || (p[k] == null && t[k] == null)) delete p[k];
    if (r.assign) {
      const had = Array.isArray(t.assignees) ? t.assignees : [];
      const next = r.assign.add ? [...new Set([...had, ...r.assign.to])] : [...r.assign.to];
      if (JSON.stringify([...next].sort()) !== JSON.stringify([...had].sort())) p.assignees = next;
    }
    if (r.labels) {
      const had = Array.isArray(t.labels) ? t.labels : [];
      const low = (a) => a.map((x) => x.toLowerCase());
      const gone = low(r.labels.remove);
      const next = had.filter((x) => !gone.includes(x.toLowerCase()));
      for (const l of r.labels.add) if (!low(next).includes(l.toLowerCase())) next.push(l);
      if (JSON.stringify(next) !== JSON.stringify(had)) p.labels = next;
    }
    return p;
  }
  // Un task radice entra nella sezione (spostato, creato lì, raccolto, API):
  // { patch, done, close, subs }. patch: i campi del task (status solo todo o
  // doing); done: la regola è «fatto» e il task non lo è, e chi chiama lo
  // completa (nextAfterDone: un ricorrente avanza); close: [{ id, status,
  // completed_at }] dei discendenti da chiudere (rules.subsDone); subs: i
  // titoli dei sottotask da creare perché mancano (rules.subs). explicit:
  // campi che chi crea ha già scritto, che prevalgono sulla regola. Senza
  // sezione (null) non cambia niente.
  function enterSection(t, section, today, { descendants = [], children = [], explicit = [], now = Date.now() } = {}) {
    const out = { patch: {}, done: false, close: [], subs: [] };
    if (!section) return out;
    const r = (section.config && section.config.rules) || {};
    const p = entryPatch(t, r, today);
    if (r.status && t.status !== r.status && !explicit.includes('status')) {
      if (r.status === 'done') out.done = true;
      else { p.status = r.status; p.completed_at = null; }
    }
    for (const k of explicit) delete p[k];
    out.patch = p;
    if (r.subsDone) out.close = descendants.filter((k) => k.status !== 'done').map((k) => ({ id: k.id, status: 'done', completed_at: now }));
    if (r.subs) {
      const have = new Set(children.map((k) => foldTitle(k.title)));
      for (const title of r.subs) { if (have.has(foldTitle(title))) continue; have.add(foldTitle(title)); out.subs.push(title); }
    }
    return out;
  }
  // Campi scritti davvero da chi crea il task (non vuoti): prevalgono sulle
  // regole della sezione. Lo stato «todo» è quello di partenza, non una scelta.
  const EXPLICIT_FIELDS = ['status', 'due_date', 'due_time', 'priority', 'remind', 'assignees', 'labels'];
  function explicitFields(f) {
    const out = EXPLICIT_FIELDS.filter((k) => f[k] && f[k] !== 'none' && f[k] !== 'todo' && !(Array.isArray(f[k]) && !f[k].length));
    if (out.includes('due_date') && !out.includes('due_time')) out.push('due_time');
    return out;
  }
  // Una sezione cambia la regola di stato: la radice t porta lo stato nuovo e,
  // se si chiude, anche i suoi discendenti. Restituisce le modifiche [{ id, ... }].
  function alignStatus(t, status, descendants = [], now = Date.now()) {
    if (t.status === status) return [];
    if (status !== 'done') return [{ id: t.id, status, completed_at: null }];
    return [{ id: t.id, ...nextAfterDone(t, now) }, ...childrenAfterDone(t, descendants, now)];
  }
  // «Raccogli qui da sola»: vale per i task non fatti con una scadenza.
  function pulls(section, t, today) {
    const c = section.config || {};
    if (!c.pull || t.status === 'done' || (c.rules || {}).status === 'done' || !t.due_date) return false;
    return c.pull === 'late' ? t.due_date < today : t.due_date <= today;
  }
  // La sezione che deve prendersi il task (sezioni attive del progetto in ordine), se quella dove sta non lo tiene già.
  function pullTarget(t, sections, today) {
    const cur = sections.find((s) => s.id === t.section_id) || null;
    if (cur && pulls(cur, t, today)) return null;
    const s = sections.find((x) => pulls(x, t, today));
    return s && s !== cur ? s : null;
  }
  // Le regole della sezione in parole, per l'intestazione e i messaggi.
  const DUE_LABEL = { today: 'data oggi', tomorrow: 'data domani', '+3': 'data tra 3 giorni', '+7': 'data tra una settimana', none: 'senza data' };
  const PRIO_LABEL = { 0: 'senza priorità', 1: 'priorità alta', 2: 'priorità media', 3: 'priorità bassa' };
  const REMIND_LABEL = { none: 'senza avviso', notify: 'notifica', alarm: 'sveglia' };
  const STATUS_LABEL = { todo: 'da fare', doing: 'in corso', done: 'fatto' };
  // names: id utente → nome, per «assegna a Luca».
  function describeRules(section, names = {}) {
    const c = section.config || {}, r = c.rules || {}, out = [];
    if (r.status) out.push('stato ' + STATUS_LABEL[r.status]);
    if (r.assign) {
      const who = r.assign.to.map((id) => names[id]).filter(Boolean);
      if (!r.assign.to.length) out.push('togli gli assegnati');
      else out.push((r.assign.add ? 'aggiungi ' : 'assegna a ') + (who.length ? who.join(', ') : r.assign.to.length + (r.assign.to.length === 1 ? ' persona' : ' persone')));
    }
    if (r.labels) {
      if (r.labels.add.length) out.push('etichetta ' + r.labels.add.map((x) => '*' + x).join(' '));
      if (r.labels.remove.length) out.push('togli ' + r.labels.remove.map((x) => '*' + x).join(' '));
    }
    if (r.due) out.push(DUE_LABEL[r.due]);
    if (r.priority !== undefined) out.push(PRIO_LABEL[r.priority]);
    if (r.remind) out.push(REMIND_LABEL[r.remind]);
    if (r.subsDone) out.push('sottotask fatti');
    if (r.subs) out.push(r.subs.length === 1 ? '1 sottotask' : `${r.subs.length} sottotask`);
    if (c.pull) out.push(c.pull === 'late' ? 'raccoglie i task in ritardo' : 'raccoglie i task di oggi');
    return out;
  }

  // ── Dalle colonne alle sezioni (B2 sez. 4) ──────────────────
  // La colonna di un task nel vecchio board (null: nessuna lo mostra). Serve
  // solo alla migrazione di dati salvati prima delle sezioni.
  function legacyColOf(t, list) {
    const c = t.col && list.find((x) => x.id === t.col);
    if (c && c.status === t.status) return c;
    return list.find((x) => x.id === t.status && x.status === t.status) || list.find((x) => x.status === t.status) ||
      (t.status !== 'done' ? list.find((x) => x.status !== 'done') : null) || null;
  }
  // Il board è quello di serie (3 colonne vuote) o assente: non serve nessuna sezione.
  function isDefaultBoard(b) {
    const d = [['todo', 'Da fare'], ['doing', 'In corso'], ['done', 'Fatto']];
    return !b || !Array.isArray(b.cols) || (b.cols.length === d.length && b.cols.every((c, i) => c.id === d[i][0] && c.name === d[i][1] && c.status === d[i][0]
      && !(c.limit > 0) && !c.pull && !(c.rules && Object.keys(c.rules).length)));
  }
  // Righe di sections e section_id dei task radice per un progetto col suo
  // board (oggetto già letto). tasks: i task del progetto. Torna
  // { sections: [{ name, position, config }], assign: Map(id task → indice sezione) }.
  // La colonna eliminata porta alla prima col stesso stato; senza sezione trovata, null.
  function sectionsFromBoard(board, tasks) {
    if (isDefaultBoard(board)) return { sections: [], assign: new Map() };
    const cols = board.cols;
    const sections = cols.map((c, i) => ({ name: sectionName(c.name) || 'Sezione', position: i + 1,
      config: cleanSectionConfig({ limit: c.limit, pull: c.pull, rules: { ...(c.rules || {}), status: c.status } }) }));
    const assign = new Map(), live = new Set(tasks.filter((t) => !t.deleted).map((t) => t.id));
    for (const t of tasks) {
      if (t.deleted || live.has(t.parent_id)) continue;
      const c = legacyColOf(t, cols);
      if (c) assign.set(t.id, cols.indexOf(c));
    }
    return { sections, assign };
  }

  // L'id di una sezione nata da una colonna si ricava da progetto e colonna: chi converte
  // le stesse colonne (la migrazione 6 del server, l'app senza server, una copia vecchia)
  // ottiene le stesse sezioni, in qualunque ordine si aggiornino (ADR 0003). Un progetto
  // con l'id lungo si accorcia col suo CRC32, per restare nei 64 caratteri di un id.
  const crc32 = (s) => {
    let c = 0xffffffff;
    for (const b of new TextEncoder().encode(s)) { c ^= b; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; }
    return (c ^ 0xffffffff) >>> 0;
  };
  const colPrefix = (pid) => (pid.length <= 47 ? pid : pid.slice(0, 38) + '-' + crc32(pid).toString(16).padStart(8, '0')) + '_';
  const colSectionId = (pid, cid) => colPrefix(pid) + cid;
  // Gli id per tutte le colonne di un progetto. Una colonna con l'id non valido, ripetuto
  // o già preso (taken) ne ha uno a caso, come nella migrazione 6.
  function colSectionIds(pid, cols, taken = () => false) {
    const used = new Set();
    return cols.map((c) => {
      const id = typeof c.id === 'string' && /^[a-z0-9]{1,16}$/i.test(c.id) ? colSectionId(pid, c.id) : null;
      if (!id || used.has(id) || taken(id)) return uuid();
      used.add(id);
      return id;
    });
  }

  // ── Ordine manuale (F1, #83; spec #131) ─────────────────────
  // Due ordini: quello del progetto (tasks.position, comune a chi lo vede:
  // radici di una sezione o «Senza sezione», figli di un padre) e quello
  // personale di Oggi e Prossimi. Per ogni vista la scelta Automatico/Manuale
  // è personale. Chiavi delle viste: «project:<id>» (anche In arrivo),
  // «task:<id>» (i sottotask di quel padre), «today», «upcoming».
  const SORT_MODES = ['auto', 'manual'];
  const ORDER_SCOPES = ['today', 'upcoming'];
  const VIEW_KEY = /^(today|upcoming|(project|task):[A-Za-z0-9_-]{8,64})$/;
  const isViewKey = (k) => typeof k === 'string' && VIEW_KEY.test(k);
  const cmpStr = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  // Ordine automatico: data, ora, priorità (senza data, ora o priorità in fondo). 0 se pari.
  const autoCmp = (a, b) => cmpStr(a.due_date || '9999', b.due_date || '9999') || cmpStr(a.due_time || '99', b.due_time || '99') || (a.priority || 9) - (b.priority || 9);
  // Automatico: autoCmp, a pari merito la posizione. Manuale: la posizione vince su ora e priorità.
  const pos0 = (t) => t.position || 0;
  const byAuto = (a, b) => autoCmp(a, b) || pos0(a) - pos0(b) || cmpStr(a.id, b.id);
  const byManual = (a, b) => pos0(a) - pos0(b) || autoCmp(a, b) || cmpStr(a.id, b.id);
  const sortTasks = (list, mode = 'auto') => [...list].sort(mode === 'manual' ? byManual : byAuto);
  // Regola d'inserimento del task non piazzato a mano: subito prima del primo
  // task che nell'ordine automatico verrebbe dopo di lui; gli altri non si
  // muovono. list: la lista in ordine manuale, senza t. Torna l'indice.
  const insertIndex = (list, t) => { const i = list.findIndex((x) => autoCmp(x, t) > 0); return i < 0 ? list.length : i; };
  // Un gruppo di fratelli è stato ordinato a mano? Lo dice la grandezza delle
  // posizioni: chi nasce prende l'ora di creazione (millisecondi, oltre 1e12) e
  // la regola d'inserimento resta su quella scala; trascinare (e importare)
  // rinumera il gruppo da 1. Basta una posizione piccola: nel dubbio l'ordine si
  // preserva. 0 vuol dire senza posizione e non conta. Limiti: risulta ordinato
  // a mano anche un gruppo in cui è finito un task con una posizione piccola per
  // altra via (API v1, rientro e uscita accanto a un'altra sezione, posizioni
  // date dalla regola prima di questo criterio); non lo risulta uno ordinato via
  // API v1 con posizioni grandi come l'ora di creazione.
  const CREATED_MIN = 1e11;
  const handOrdered = (list) => list.some((t) => pos0(t) !== 0 && pos0(t) < CREATED_MIN);
  // Da dove numerare un gruppo mai ordinato a mano perché resti riconoscibile.
  const createdFrom = (list) => Math.min(Date.now(), ...list.map(pos0).filter((p) => p >= CREATED_MIN));
  // { position, renumber } per t nella lista (ordinata per position, senza t), come
  // sectionSlot; un gruppo mai ordinato a mano resta sulla scala dell'ora di creazione.
  function insertSlot(list, t) {
    const at = insertIndex(list, t), slot = sectionSlot(list, at, t.id);
    if (handOrdered(list) || (!slot.renumber && slot.position >= CREATED_MIN)) return slot;
    const from = createdFrom(list);
    return { position: from + at, renumber: list.length ? list.map((x, i) => ({ id: x.id, position: from + i + (i >= at ? 1 : 0) })) : null };
  }
  // Ordine manuale con task non piazzati: pos(t) è la posizione o null. I
  // piazzati in ordine di posizione, poi ognuno degli altri (nell'ordine
  // automatico) entra con la regola d'inserimento. Serve all'ordine personale
  // di Oggi e Prossimi, dove un task arrivato da fuori non ha posizione.
  function manualOrder(list, pos) {
    const out = list.filter((t) => pos(t) != null).sort((a, b) => pos(a) - pos(b) || autoCmp(a, b) || cmpStr(a.id, b.id));
    for (const t of sortTasks(list.filter((t) => pos(t) == null))) out.splice(insertIndex(out, t), 0, t);
    return out;
  }
  // Il task perde il posto nel progetto (va ripiazzato con la regola)? Sì se è
  // nuovo, rimandato (cambia la data, anche per una ricorrenza spuntata),
  // cambia progetto, sezione o padre, o viene riaperto. Ora e priorità no.
  const needsPlace = (prev, t) => !prev || ['due_date', 'project_id', 'section_id', 'parent_id'].some((k) => (prev[k] ?? null) !== (t[k] ?? null)) ||
    (prev.status === 'done' && t.status !== 'done');
  // Si trascina a mano? Gli In ritardo di Oggi no (si possono solo portare su un giorno).
  const reorderable = (t, key, oggi = today(), ora = nowHm()) => !(key === 'today' && isLate(t, oggi, ora));
  // Ordine effettivo della vista con la scelta mode: i sottotask («task:<id>»)
  // restano per posizione anche in Automatico, come prima dell'ordine manuale
  // (la linea del livello e il + «dopo» di A3 piazzano per posizione).
  const viewOrder = (key, mode) => (mode === 'manual' || String(key).startsWith('task:') ? 'manual' : 'auto');
  // a e b sono fratelli nell'ordine del progetto? Figli dello stesso padre, o
  // radici dello stesso progetto e della stessa sezione. parentOf(t) torna il
  // padre vivo o null: un orfano (padre mancante o eliminato) vale come radice,
  // come lo mostra la lista. Lo usano store.js e db.js.
  function sameSiblings(a, b, parentOf) {
    const pa = parentOf(a), pb = parentOf(b);
    if (pa || pb) return !!pa && !!pb && pa.id === pb.id;
    return (a.project_id ?? null) === (b.project_id ?? null) && (a.section_id || null) === (b.section_id || null);
  }
  // Posizioni per i non piazzati di una lista già in ordine manuale (pos(t):
  // posizione o null): ognuno fra le posizioni delle vicine, così poi non si
  // sposta più quando cambiano ora o priorità. Senza numeri in mezzo si
  // rinumera tutta la lista da 1. Torna [{ id, position }] da salvare.
  function fillPositions(list, pos) {
    const p = list.map(pos), out = [];
    for (let i = 0; i < list.length; i++) {
      if (p[i] != null) continue;
      const prev = i ? p[i - 1] : null, j = p.findIndex((x, k) => k > i && x != null), next = j < 0 ? null : p[j];
      const v = prev == null && next == null ? i + 1 : prev == null ? next - 1 : next == null ? prev + 1 : (prev + next) / 2;
      if (prev != null && next != null && !(v > prev && v < next)) return list.map((t, k) => ({ id: t.id, position: k + 1 }));
      p[i] = v;
      out.push({ id: list[i].id, position: v });
    }
    return out;
  }

  // ── In arrivo (E1, #81; spec #120) ──────────────────────────
  // Il progetto dei task senza un progetto scelto: uno per utente, segnato da
  // inbox_project. Come un progetto ha sezioni, viste, ordine, .ics e webhook;
  // non si rinomina, elimina, archivia né condivide, non ha madre né
  // sottoprogetti e non ha persone assegnate. Contiene Task, non Eventi.
  const isInbox = (p) => !!p && !!p.inbox_project;
  const INBOX_NO = new Set(['rename', 'delete', 'archive', 'share', 'parent', 'assign']);
  // L'azione (rename, delete, archive, share, parent, assign) è ammessa su p?
  const projectAllows = (p, action) => !(isInbox(p) && INBOX_NO.has(action));
  // Nome e colore di In arrivo, e i campi che di In arrivo non si cambiano
  // (nome, madre, archiviazione, eliminazione, segno): una volta sola per client e server.
  const INBOX_NAME = 'In arrivo', INBOX_COLOR = '#808080';
  const INBOX_LOCKED = ['name', 'parent_id', 'archived', 'archived_at', 'trashed_at', 'deleted', 'inbox_project'];
  // Il + dell'Aggiunta rapida lasciato su un task: il task nuovo diventa suo
  // sottotask, ma un task a L4 non ne riceve (A2, #68). get(id): il task con
  // quell'id (S.task); un orfano vale come principale. Un task fatto può fare
  // da padre, come nel pannello del task. Restituisce l'id del padre o null.
  const padreDelPiu = (t, get) => (t && !t.deleted && level(t, get) < MAX_LEVEL ? t.id : null);

  return { DEFAULT_TIME, EXTERNAL_ID, uuid, remindHere, stamp, alarmBody, widgetDays, parseEvery, isRepeat, repeatLabel, PRIORITY_LABEL, PRIORITY_COLOR, ymd, parseYmd, addDays, today, nowHm, relDate, isLate, dataRiga, padreDelPiu, GIORNI_B, MESI_B, computeRemindAt, nextDue, nextAfterDone, childrenAfterDone,
    isInbox, projectAllows, INBOX_NAME, INBOX_COLOR, INBOX_LOCKED, MAX_LEVEL, ancestors, level, descendants, canNest, reopenAncestors, settleProject, treeFixes, repairTree, childIndex, byLevel, explodePatch,
    SECTION_MAX, SECTION_NAME_MAX, sectionName, cleanRules, cleanSectionConfig, sortSections, activeSections, canAddSection, sectionSlot, settleSection, listGroups, sectionEnd, entryPatch, enterSection, pulls, pullTarget, describeRules, explicitFields, alignStatus, legacyColOf, isDefaultBoard, sectionsFromBoard, colPrefix, colSectionId, colSectionIds,
    branchDepth, positionAfter, moveTo, outdentPatch, nestPatch, nestTargets, doneList, lineLevels, lineSpot, dropPatch,
    SORT_MODES, ORDER_SCOPES, isViewKey, autoCmp, byAuto, sortTasks, insertIndex, handOrdered, createdFrom, insertSlot, manualOrder, needsPlace, reorderable, viewOrder, sameSiblings, fillPositions,
    eventStarts, eventDays, occursOn, eventSpan, eventReminders, evEnd, nextAlarm, skipList, onceDate, daysLabel, isoDow, DOW_SHORT, REPEAT_LABEL, OFFSETS };
});
