// Modelli di progetto: sezioni, task con sottotask, etichette e
// date relative al giorno di partenza. Alcuni pronti, gli altri si salvano da
// un progetto esistente (sul telefono o sul server, per sé o per tutti).
// Condiviso da app e server: il server pulisce i modelli con clean().
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel, node ? require('./board.js') : root.RaptorBoard);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorTemplates = m;
})(typeof self !== 'undefined' ? self : this, function (M, B) {
  const MAX_TASKS = 300, MAX_TEMPLATES = 100, MAX_SIZE = 300000;
  const str = (v, n) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').trim().slice(0, n);
  const ymdOk = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s);
  const color = (c) => (/^#[0-9a-f]{6}$/i.test(c || '') ? c : '#2f6f9f');

  const secId = (v) => (typeof v === 'string' && /^[a-z0-9]{1,16}$/i.test(v) ? v : null);

  // Un modello valido o null. view: la vista del progetto, assente = Elenco;
  // sections: { id, name, config } (fino a 20);
  // tasks: { title, notes, day (giorni dalla partenza, o null), time, priority,
  // labels, section (id di una sezione del modello), subs: [titoli] }. Il
  // vecchio formato (board.cols e task.col) si converte in sezioni, in Kanban.
  function cleanSections(t) {
    const src = Array.isArray(t.sections) ? t.sections : B && B.clean(t.board) ? B.clean(t.board).cols.map((c) => ({ id: c.id, name: c.name, config: { limit: c.limit, pull: c.pull, rules: { ...c.rules, status: c.status } } })) : [];
    const seen = new Set(), out = [];
    for (const x of src.slice(0, M.SECTION_MAX)) {
      if (!x || typeof x !== 'object') continue;
      let id = secId(x.id) || 's' + out.length;
      for (let i = out.length; seen.has(id); i++) id = 's' + i;
      seen.add(id);
      const config = M.cleanSectionConfig(x.config);
      // Le regole «assegna a» valgono per le persone di un progetto: nel modello no.
      delete config.rules.assign;
      out.push({ id, name: M.sectionName(x.name) || 'Sezione', config });
    }
    return out;
  }
  function clean(t) {
    if (typeof t === 'string') { try { t = JSON.parse(t); } catch { return null; } }
    if (!t || typeof t !== 'object') return null;
    const name = str(t.name, 80);
    if (!name) return null;
    const sections = cleanSections(t);
    const tasks = (Array.isArray(t.tasks) ? t.tasks : []).slice(0, MAX_TASKS).map((x) => {
      if (!x || typeof x !== 'object') return null;
      const title = str(x.title, 500);
      if (!title) return null;
      const day = Number.isInteger(x.day) && Math.abs(x.day) <= 3650 ? x.day : null;
      const labels = (Array.isArray(x.labels) ? x.labels : []).map((l) => str(l, 40)).filter(Boolean).slice(0, 20);
      return { title, notes: str(x.notes, 5000), day, time: day !== null && /^([01]\d|2[0-3]):[0-5]\d$/.test(x.time || '') ? x.time : null,
        priority: [0, 1, 2, 3].includes(x.priority) ? x.priority : 0, labels, section: secId(x.section ?? x.col),
        subs: (Array.isArray(x.subs) ? x.subs : []).map((s) => str(s, 500)).filter(Boolean).slice(0, 50) };
    }).filter(Boolean);
    for (const x of tasks) if (!sections.some((c) => c.id === x.section)) x.section = null;
    const view = M.isProjectView(t.view) ? t.view : !Array.isArray(t.sections) && sections.length ? 'kanban' : null;
    return { name, description: str(t.description, 300), color: color(t.color), ...(view && { view }), sections, tasks };
  }

  // Identità di contenuto, anche per i modelli salvati con le vecchie colonne.
  // Un secondo giro toglie gli spazi che il primo può aver lasciato tagliando un testo.
  const key = (data) => JSON.stringify(clean(clean(data)));
  function missing(list, known = []) {
    const seen = new Set(known);
    return list.filter((data) => {
      const k = key(data);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  const fits = (data) => JSON.stringify(data).length <= MAX_SIZE;
  function checked(data) {
    const t = clean(data);
    if (!t) throw new Error('Modello non valido');
    if (!fits(t)) throw new Error('Modello troppo grande');
    return t;
  }

  // Dal progetto al modello: i task aperti (con i sottotask), le date come
  // giorni dalla prima data del progetto (o da oggi se non ce ne sono).
  // sections: le sezioni vive del progetto.
  function fromProject(project, tasks, today, name, sections = []) {
    const top = tasks.filter((t) => !t.parent_id && t.status !== 'done' && !t.deleted);
    const dates = top.map((t) => t.due_date).filter(ymdOk).sort();
    const start = dates[0] || today;
    const secs = M.activeSections(sections, project.id), sid = new Map(secs.map((c, i) => [c.id, 's' + i]));
    const utc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
    const diff = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
    return clean({
      name: name || project.name, color: project.color, view: project.view, sections: secs.map((c) => ({ id: sid.get(c.id), name: c.name, config: c.config })),
      tasks: top.sort((a, b) => (a.due_date || '9').localeCompare(b.due_date || '9') || (a.position || 0) - (b.position || 0)).map((t) => ({
        title: t.title, notes: t.notes, day: ymdOk(t.due_date) ? diff(start, t.due_date) : null, time: t.due_time, priority: t.priority,
        labels: t.labels, section: sid.get(t.section_id) || null, subs: tasks.filter((k) => k.parent_id === t.id && !k.deleted).sort((a, b) => (a.position || 0) - (b.position || 0)).map((k) => k.title),
      })),
    });
  }

  // Dal modello alle righe da salvare: il progetto, le sezioni e i task (sottotask con parent_id).
  function instantiate(tpl, { name, start, uuid, parentId = null }) {
    const t = clean(tpl);
    if (!t) return null;
    const add = (d, n) => { const [y, m, g] = d.split('-').map(Number); const x = new Date(Date.UTC(y, m - 1, g + n)); return x.toISOString().slice(0, 10); };
    const project = { id: uuid(), name: str(name, 120) || t.name, color: t.color, parent_id: parentId, view: M.projectView(t) };
    const sections = t.sections.map((c, i) => ({ id: uuid(), project_id: project.id, name: c.name, position: i + 1, archived: 0, deleted: 0, config: c.config, tpl: c.id }));
    const rows = [];
    let pos = Date.now();
    for (const x of t.tasks) {
      const sec = x.section ? sections.find((c) => c.tpl === x.section) : null;
      const st = sec && sec.config.rules.status;
      const task = { id: uuid(), project_id: project.id, title: x.title, notes: x.notes, due_date: x.day === null ? null : add(start, x.day), due_time: x.day === null ? null : x.time,
        priority: x.priority, labels: x.labels, section_id: sec ? sec.id : null, status: st && st !== 'done' ? st : 'todo', position: pos++ };
      rows.push(task);
      for (const s of x.subs) rows.push({ id: uuid(), project_id: project.id, parent_id: task.id, title: s, status: 'todo', position: pos++ });
    }
    return { project, sections: sections.map(({ tpl, ...c }) => c), tasks: rows };
  }

  const col = (id, name, status) => ({ id, name, config: { limit: 0, pull: '', rules: { status } } });
  const BUILTIN = [
    { id: 'evento', name: 'Organizzare un evento', description: 'Data, luogo, invitati, fornitori e ringraziamenti.', color: '#b35c9e',
      tasks: [
        { title: 'Scegliere data e luogo', day: 0, priority: 1, subs: ['Tre date possibili', 'Sopralluogo', 'Conferma e acconto'] },
        { title: 'Lista degli invitati', day: 2 },
        { title: 'Mandare gli inviti', day: 7, subs: ['Testo dell\'invito', 'Invio', 'Raccogliere le conferme'] },
        { title: 'Catering e allestimento', day: 10, labels: ['fornitori'] },
        { title: 'Promemoria agli invitati', day: 25 },
        { title: 'Giorno dell\'evento', day: 30, priority: 1 },
        { title: 'Ringraziamenti e foto', day: 32 },
      ] },
    { id: 'trasloco', name: 'Trasloco', description: 'Dai preventivi alle utenze della casa nuova.', color: '#c77d2e',
      tasks: [
        { title: 'Preventivi per il trasloco', day: 0, subs: ['Chiedere tre preventivi', 'Scegliere e confermare'] },
        { title: 'Disdire o trasferire le utenze', day: 7, labels: ['burocrazia'], subs: ['Luce', 'Gas', 'Acqua', 'Internet'] },
        { title: 'Scatoloni e imballaggio', day: 14, subs: ['Comprare scatoloni', 'Una stanza al giorno', 'Etichettare'] },
        { title: 'Cambio di residenza', day: 21, labels: ['burocrazia'] },
        { title: 'Giorno del trasloco', day: 28, priority: 1 },
        { title: 'Aggiornare l\'indirizzo ovunque', day: 30, labels: ['burocrazia'] },
      ] },
    { id: 'sprint', name: 'Sprint di sviluppo', description: 'Due settimane: pianificazione, lavoro, revisione e retrospettiva.', color: '#2f6f9f', view: 'kanban',
      sections: [col('todo', 'Da fare', 'todo'), col('doing', 'In corso', 'doing'), col('rev', 'Revisione', 'doing'), col('done', 'Fatto', 'done')],
      tasks: [
        { title: 'Pianificazione dello sprint', day: 0, time: '10:00', priority: 1, subs: ['Rivedere il backlog', 'Stimare', 'Obiettivo dello sprint'] },
        { title: 'Aggiornare la documentazione', day: 9, labels: ['docs'] },
        { title: 'Demo', day: 13, time: '15:00' },
        { title: 'Retrospettiva', day: 13, time: '16:00', subs: ['Cosa è andato bene', 'Cosa migliorare', 'Un\'azione concreta'] },
      ] },
    { id: 'inserimento', name: 'Inserimento di una persona', description: 'Accessi, postazione, presentazioni e il punto dopo un mese.', color: '#3f8f6b',
      tasks: [
        { title: 'Account e accessi', day: -3, priority: 1, subs: ['Email', 'Accesso alle cartelle condivise', 'Raptor'] },
        { title: 'Preparare la postazione', day: -1 },
        { title: 'Primo giorno: presentazioni', day: 0, time: '09:00' },
        { title: 'Formazione sugli strumenti', day: 2 },
        { title: 'Punto dopo una settimana', day: 7 },
        { title: 'Punto dopo un mese', day: 30 },
      ] },
    { id: 'lancio', name: 'Lancio di un prodotto', description: 'Preparazione, comunicazione, giorno del lancio e verifica.', color: '#d64545', view: 'kanban',
      sections: [col('idea', 'Idee', 'todo'), col('todo', 'Da fare', 'todo'), col('doing', 'In corso', 'doing'), col('done', 'Fatto', 'done')],
      tasks: [
        { title: 'Obiettivi e pubblico', day: 0, priority: 1 },
        { title: 'Pagina del prodotto', day: 7, labels: ['comunicazione'] },
        { title: 'Materiale per la stampa e i social', day: 14, labels: ['comunicazione'], subs: ['Testi', 'Immagini', 'Calendario dei post'] },
        { title: 'Prova generale', day: 20 },
        { title: 'Giorno del lancio', day: 21, priority: 1 },
        { title: 'Numeri dopo una settimana', day: 28 },
      ] },
  ];

  return { clean, key, missing, checked, fits, MAX_TEMPLATES, fromProject, instantiate, BUILTIN };
});
