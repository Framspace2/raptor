// Import da Todoist: file CSV (esportazione di un progetto) o API.
// Converte in progetti e task di Raptor; chi chiama li salva.
// Condiviso da browser, app Android e test (Node).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel, node ? require('./ricorrenza.js') : root.RaptorRicorrenza);
  if (node) module.exports = m;
  else root.RaptorImport = m;
})(typeof self !== 'undefined' ? self : this, function (M, R) {
  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const COLORS = {
    berry_red: '#b8256f', red: '#db4035', orange: '#ff9933', yellow: '#fad000', olive_green: '#afb83b', lime_green: '#7ecc49',
    green: '#299438', mint_green: '#6accbc', teal: '#158fad', sky_blue: '#14aaf5', light_blue: '#96c3eb', blue: '#4073ff',
    grape: '#884dff', violet: '#af38eb', lavender: '#eb96eb', magenta: '#e05194', salmon: '#ff8d85', charcoal: '#808080',
    grey: '#b8b8b8', taupe: '#ccac93',
  };
  // Todoist: 4 = urgente (p1) … 1 = normale
  const prio = (p) => ({ 4: 1, 3: 2, 2: 3 }[Number(p)] || 0);
  // Nel CSV invece il numero è quello che si vede: 1 = p1 … 4 = nessuna.
  const prioCsv = (p) => (/^[123]$/.test(p) ? Number(p) : 0);
  // Nel CSV le etichette stanno in fondo al titolo: «Latte @spesa %urgente».
  function splitLabels(content) {
    const m = /^(.*?\S)((?:\s+[@%][^\s@%]+)+)$/s.exec(content);
    return m ? { title: m[1], labels: [...new Set(m[2].trim().split(/\s+/).map((x) => x.slice(1)))] } : { title: content, labels: [] };
  }

  // L'inglese di due.string e della colonna DATE passa per la stessa grammatica
  // della Data dei task. Si traducono solo parole di ricorrenza, senza
  // indovinare una serie troncando quello che avanza.
  const EN_DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], EN_M = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const EN_FULL_DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const EN_FULL_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const EN_MONTH_FIRST = new RegExp('\\b(' + [...new Set([...EN_FULL_MONTHS, ...EN_M])].join('|') + ')\\.? (\\d{1,2})(?:st|nd|rd|th)?\\b', 'g');
  const WORDS = {
    every: 'ogni', day: 'giorno', days: 'giorni', week: 'settimana', weeks: 'settimane', month: 'mese', months: 'mesi', year: 'anno', years: 'anni',
    daily: 'giornalmente', weekly: 'settimanalmente', monthly: 'mensilmente', yearly: 'annualmente',
    weekday: 'giorni feriali', weekdays: 'giorni feriali', workday: 'giorni feriali', workdays: 'giorni feriali',
    weekend: 'fine settimana', weekends: 'fine settimana', first: 'primo', second: 'secondo', third: 'terzo', fourth: 'quarto', last: 'ultimo',
    today: 'oggi', tomorrow: 'domani', and: 'e', of: 'di', from: 'dal', starting: 'dal', until: 'fino al', ending: 'fino al', to: 'al',
  };
  EN_DAYS.forEach((v, i) => { WORDS[v] = WORDS[EN_FULL_DAYS[i]] = WORDS[EN_FULL_DAYS[i] + 's'] = M.DAY_IT[i]; });
  EN_M.forEach((v, i) => { WORDS[v] = WORDS[EN_FULL_MONTHS[i]] = M.MONTH_IT[i]; });
  const EN_RECURRING = /^(?:every|daily|weekly|monthly|yearly|weekdays?|workdays?)\b/i;
  const IT_RECURRING = /^(?:ogni|giorni feriali|nei giorni feriali|tutti|tutte|giornalmente|quotidianamente|settimanalmente|mensilmente|annualmente)\b/i;

  function english(text) {
    return text.toLowerCase().replace(/\bstart(?:s|ing)?\s+on\s+/g, 'starting ')
      .replace(/\b(?:ends?|ending)\s+on\s+/g, 'until ')
      .replace(/\b(last day of (?:the )?month|last day of every month)\b/g, 'ultimo giorno')
      .replace(/\b(weeks?|months?|years?) on (?:the )?/g, '$1 ')
      .replace(/\b(of|until|from|starting|ending) the\b/g, '$1')
      .replace(EN_MONTH_FIRST, '$2 $1')
      .replace(/^(every\s+)(\d{1,2})(?:st|nd|rd|th)(?: of (?:the )?month)?(?= *(?:(?:from|until|starting|ending)\b|$))/g, '$1$2 del mese')
      .replace(/\b(1st|2nd|3rd|4th)(?= [a-z]+day\b)/g, (v) => ['primo', 'secondo', 'terzo', 'quarto'][Number(v[0]) - 1])
      .replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, '$1')
      .replace(/\b[a-z]+\b/g, (word) => Object.prototype.hasOwnProperty.call(WORDS, word) ? WORDS[word] : word)
      .replace(/^ogni ((?:primo|secondo|terzo|quarto|ultimo) [^ ]+) di mese(?= |$)/, 'ogni $1 del mese');
  }

  // L'ora dentro la frase («every day at 9am», «ogni lunedì alle 9») non fa parte
  // della ricorrenza: si legge a parte e si toglie. Senza «at» o «alle» serve
  // una forma che sia per forza un'ora (18:30, 8am).
  const TIME = /\s+(?:(?:at|@|alle|all[’']|ore)\s*(\d{1,2})(?:[:.](\d{2}))?\s*([ap]m)?|(\d{1,2})(?::(\d{2})\s*([ap]m)?|\s*([ap]m)))(?![\w:])/i;
  const PARTS = { morning: '09:00', mattina: '09:00', afternoon: '12:00', pomeriggio: '12:00', evening: '19:00', sera: '19:00', night: '22:00', notte: '22:00' };
  function splitTime(text) {
    const m = TIME.exec(text);
    if (m) {
      let h = Number(m[1] ?? m[4]);
      const min = Number(m[2] ?? m[5] ?? 0), ap = (m[3] || m[6] || m[7] || '').toLowerCase();
      if (ap && (h < 1 || h > 12)) return { text, time: null };
      if (ap) h = (h % 12) + (ap === 'pm' ? 12 : 0);
      if (h > 23 || min > 59) return { text, time: null };
      return { text: (text.slice(0, m.index) + text.slice(m.index + m[0].length)).trim(), time: `${pad(h)}:${pad(min)}` };
    }
    const p = /^(every|ogni)\s+(morning|afternoon|evening|night|mattina|pomeriggio|sera|notte)(?=\s|$)/i.exec(text);
    if (p) return { text: `${p[1]} ${/^e/i.test(p[1]) ? 'day' : 'giorno'}${text.slice(p[0].length)}`, time: PARTS[p[2].toLowerCase()] };
    return { text, time: null };
  }

  function recurringDate(text, due, now, declared = false) {
    const full = String(text || '').trim();
    if (!full) return null;
    const { text: plain, time } = splitTime(full);
    // La fine della serie nell'esportazione italiana: «ogni giorno finale 20 gen 2027».
    const original = IT_RECURRING.test(plain) ? plain.replace(/\sfinale\s+(?=\d)/i, ' fino al ') : plain;
    const translated = EN_RECURRING.test(original) ? english(original) : original;
    const date = due || M.ymd(now);
    // «per 3 settimane» si conta dall'inizio della serie, che qui non si sa: resta nelle note.
    const found = /\sper\s+\S+\s+(?:giorn|settiman|mes|ann)/i.test(translated) ? null : R.read(translated, date);
    if (found) return { ...M.settleRepeat({ ...found, repeat_text: original }), due_date: due || found.date, time };
    return declared || EN_RECURRING.test(original) || IT_RECURRING.test(original) ? { repeat: 'none', unsupported: full } : null;
  }

  function importFields(notes, dates, recurrence, lost = '') {
    const { unsupported, time, ...rule } = recurrence || { repeat: 'none' };
    return { ...dates, ...rule, notes: [notes, unsupported && 'Ricorrenza originale: ' + unsupported, lost && 'Data originale: ' + lost].filter(Boolean).join('\n\n') };
  }

  // Data Todoist dell'API: "2026-12-15", "2026-12-15T09:00:00" o con Z (UTC).
  const importedDuration = (amount, unit) => M.settleDuration({ duration: Number(amount), duration_unit: unit });
  function dueFromApi(due) {
    if (!due || !due.date) return { due_date: null, due_time: null };
    const s = due.datetime || due.date;
    const m = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(s);
    if (!m) return { due_date: null, due_time: null };
    if (/Z$|[+-]\d{2}:\d{2}$/.test(s)) { const d = new Date(s); return { due_date: ymd(d), due_time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; }
    return { due_date: m[1], due_time: m[2] ? `${m[2]}:${m[3]}` : null };
  }

  // L'Inbox di Todoist non diventa un progetto: i suoi task (project null) entrano
  // nell'In arrivo di Raptor, chi salva li mette lì (E1, #81).
  const INBOX_NAMES = /^(inbox|posta in arrivo|in arrivo)$/i;

  // Dall'API è l'Inbox il progetto col segno (inbox_project, o is_inbox_project
  // della v2). Solo se i dati non portano il segno, per nome; un progetto
  // ordinario «Inbox» col segno falso resta ordinario.
  const isInboxApi = (p) => !!(p.inbox_project || p.is_inbox_project) || (p.inbox_project === undefined && p.is_inbox_project === undefined && p.name === 'Inbox');

  function fromApi({ projects = [], tasks = [], sections = [] }, { now = new Date() } = {}) {
    const inboxIds = new Set(projects.filter(isInboxApi).map((p) => String(p.id)));
    const kept = projects.filter((p) => !p.is_deleted && !p.is_archived && !isInboxApi(p));
    const keptIds = new Set(kept.map((p) => String(p.id)));
    // Sezioni (B3): nell'ordine di Todoist, solo dei progetti che si importano (o
    // dell'Inbox); collapsed è la compressione di chi importa (B4: è per utente).
    const secs = sections.filter((x) => !x.is_deleted && x.name && x.project_id != null && (keptIds.has(String(x.project_id)) || inboxIds.has(String(x.project_id))))
      .sort((a, b) => (Number(a.section_order ?? a.order) || 0) - (Number(b.section_order ?? b.order) || 0))
      .map((x) => ({ key: String(x.id), project: inboxIds.has(String(x.project_id)) ? null : String(x.project_id), name: String(x.name).slice(0, M.SECTION_NAME_MAX),
        archived: !!(x.is_archived || x.archived_at), collapsed: !!x.is_collapsed }));
    const secOf = new Map(secs.map((x) => [x.key, x]));
    return {
      sections: secs,
      projects: kept
        .map((p) => ({ key: String(p.id), name: String(p.name || 'Todoist').slice(0, 120), color: COLORS[p.color] || '#2f6f9f' })),
      // In ordine di livello (M.byLevel): chi salva trova sempre il padre già
      // creato; oltre L4 ci si aggancia all'antenato L3.
      // Ordine manuale (F1): order è il posto del task nell'ordine di Todoist
      // (child_order dell'API v1, order della REST v2), che vale fra fratelli;
      // chi salva ne fa la posizione e apre il progetto in Manuale.
      tasks: M.byLevel(tasks.filter((t) => !t.is_deleted && !t.checked)
        .map((t, i) => ({ t, i, o: Number.isFinite(Number(t.child_order ?? t.order)) ? Number(t.child_order ?? t.order) : Number.MAX_VALUE })).sort((a, b) => a.o - b.o || a.i - b.i)
        .map(({ t }, order) => {
          const due = dueFromApi(t.due);
          const recurrence = t.due?.is_recurring ? recurringDate(t.due.string, due.due_date, now, true) : null;
          return {
            id: String(t.id), order, parent_id: t.parent_id ? String(t.parent_id) : null, project: t.project_id && !inboxIds.has(String(t.project_id)) ? String(t.project_id) : null,
            title: String(t.content || '').slice(0, 500), priority: prio(t.priority), ...importFields(String(t.description || ''), due, recurrence),
            ...importedDuration(t.duration?.amount, t.duration?.unit), deadline: dueFromApi(t.deadline).due_date,
            labels: t.labels || [], section: t.section_id && !t.parent_id ? String(t.section_id) : null,
          };
        })).map(({ id, parent_id, section, ...t }) => ({ key: id, parent: parent_id, ...t, section: section && secOf.has(section) && secOf.get(section).project === t.project ? section : null })),
    };
  }

  // CSV con virgolette (RFC 4180)
  function csvRows(text) {
    const rows = [];
    let row = [], cell = '', q = false;
    text = String(text).replace(/^﻿/, '');
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) {
        if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (c === '"') q = false;
        else cell += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); cell = '';
        if (row.some((x) => x !== '')) rows.push(row);
        row = [];
      } else cell += c;
    }
    row.push(cell);
    if (row.some((x) => x !== '')) rows.push(row);
    return rows;
  }

  // Data scritta a parole nel CSV: inglese («Dec 15», «tomorrow 3pm»);
  // l'italiano lo capisce il parser di Raptor (opts.parse).
  function dateFromText(s, lang, now, parse) {
    s = String(s || '').trim();
    if (!s) return { due_date: null, due_time: null };
    // I giorni già passati («5 days ago», «ieri») li scrive solo l'esportazione:
    // il parser dei task non li conosce.
    const ago = /^(?:(yesterday|ieri)|(\d{1,4})\s+(?:days?\s+ago|giorn[oi]\s+fa))(?=\s|$)/i.exec(s);
    if (ago) return { due_date: M.addDays(ymd(now), -(ago[1] ? 1 : Number(ago[2]))), due_time: splitTime(s).time };
    if (lang && lang !== 'en' && parse) { const r = parse(s, { now }); return { due_date: r.due_date, due_time: r.due_time }; }
    const f = s.toLowerCase();
    let d = null;
    const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(f);
    const md = new RegExp(`(?:(\\d{1,2})\\s+)?\\b(${EN_M.join('|')})[a-z]*\\.?(?:\\s+(\\d{1,2}))?(?:,?\\s+(\\d{4}))?`).exec(f);
    const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    // Un giorno che non esiste (31 febbraio) non diventa un altro.
    const day = (y, m, n) => { const x = new Date(y, m, n); return x.getMonth() === m && x.getDate() === n ? x : null; };
    if (iso) d = day(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]));
    else if (/\btoday\b/.test(f)) d = base;
    else if (/\btomorrow\b/.test(f)) { d = new Date(base); d.setDate(d.getDate() + 1); }
    else if (md && (md[1] || md[3])) {
      const of = (y) => day(y, EN_M.indexOf(md[2]), Number(md[1] || md[3]));
      // Senza l'anno è il prossimo; il 29 febbraio può essere lontano otto anni.
      if (md[4]) d = of(Number(md[4]));
      else for (let y = now.getFullYear(); (!d || d < base) && y <= now.getFullYear() + 8; y++) d = of(y);
    }
    let time = null;
    const t = /(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b|\b(\d{1,2}):(\d{2})\b/.exec(f);
    if (t) {
      let h = Number(t[1] || t[4]); const mi = Number(t[2] || t[5] || 0);
      if (t[3] === 'pm' && h < 12) h += 12;
      if (t[3] === 'am' && h === 12) h = 0;
      if (h < 24 && mi < 60) time = `${pad(h)}:${pad(mi)}`;
    }
    // Solo l'ora: è oggi. Con altro testo accanto il giorno c'è, ma non si è capito.
    if (!d && time && !f.replace(t[0], '').replace(/\bat\b|[\s,@]/g, '')) d = base;
    return { due_date: d && !isNaN(d) ? ymd(d) : null, due_time: d ? time : null };
  }

  function fromCsv(text, projectName, { now = new Date(), parse = null } = {}) {
    const rows = csvRows(text);
    const head = (rows.shift() || []).map((h) => h.trim().toUpperCase());
    const col = (r, name) => { const i = head.indexOf(name); return i < 0 ? '' : (r[i] || '').trim(); };
    if (!head.includes('CONTENT')) throw new Error('Non sembra un CSV esportato da Todoist (manca la colonna CONTENT)');
    // Il CSV non porta il segno: l'Inbox si riconosce solo dal nome del file/progetto.
    const inbox = INBOX_NAMES.test(String(projectName || '').trim());
    const pkey = inbox ? null : 'csv:' + projectName;
    const tasks = [];
    const sections = [];
    const stack = [];
    let n = 0, section = null, view = null;
    for (const r of rows) {
      const type = col(r, 'TYPE').toLowerCase() || 'task';
      const content = col(r, 'CONTENT');
      // Sezioni nell'ordine del file: le radici che seguono ci entrano. IS_COLLAPSED
      // è la compressione di chi importa (per utente). Una sezione senza nome non si
      // crea, e le radici che la seguono restano senza sezione.
      if (type === 'section') {
        const name = content.slice(0, M.SECTION_NAME_MAX);
        section = name ? `${pkey || 'csv:inbox'}:s${sections.length}` : null;
        if (name) sections.push({ key: section, project: pkey, name, archived: false, collapsed: col(r, 'IS_COLLAPSED').toUpperCase() === 'TRUE' });
        continue;
      }
      if (type === 'meta') { const v = /^view_style\s*[=:]\s*(\w+)/i.exec(content) || (/^view_style$/i.test(content) && [null, col(r, 'DESCRIPTION')]); if (v) view = String(v[1]).toLowerCase(); continue; }
      if (type === 'note' && tasks.length) { tasks[tasks.length - 1].notes += (tasks[tasks.length - 1].notes ? '\n\n' : '') + content; continue; }
      if (type !== 'task' || !content) continue;
      // INDENT 1 è la radice, 5 è L4 (A2): oltre si resta a L4; un salto si
      // aggancia all'antenato più profondo che c'è.
      const indent = Math.min(1 + M.MAX_LEVEL, Math.max(1, Number(col(r, 'INDENT')) || 1));
      const key = `${pkey || 'csv:inbox'}:${n++}`;
      stack.length = indent - 1;
      const parent = stack.filter(Boolean).pop() || null;
      stack[indent - 1] = key;
      const { title, labels } = splitLabels(content);
      const date = col(r, 'DATE');
      const recurrence = recurringDate(date, null, now);
      const due = recurrence?.due_date ? { due_date: recurrence.due_date, due_time: recurrence.time } : dateFromText(date, col(r, 'DATE_LANG'), now, parse);
      // order: il posto nel file, che chi salva conserva come ordine manuale (F1).
      tasks.push({
        key, order: tasks.length, parent, project: pkey, section: !parent ? section : null, title: title.slice(0, 500), labels, priority: prioCsv(col(r, 'PRIORITY')),
        // Una data che non si sa leggere resta scritta nelle note.
        ...importFields(col(r, 'DESCRIPTION'), due, recurrence, !due.due_date && !recurrence ? date : ''),
        ...importedDuration(col(r, 'DURATION'), col(r, 'DURATION_UNIT').toLowerCase()),
        deadline: dateFromText(col(r, 'DEADLINE'), col(r, 'DEADLINE_LANG'), now, parse).due_date,
      });
    }
    // view_style=board: chi salva passa il progetto alla vista Kanban se ha la vista per progetto.
    return { projects: inbox ? [] : [{ key: pkey, name: String(projectName || 'Todoist').slice(0, 120), color: '#2f6f9f', ...(view === 'board' ? { view: 'kanban' } : {}) }], sections, tasks };
  }

  return { fromApi, fromCsv };
});
