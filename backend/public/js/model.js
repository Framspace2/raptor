// Regole sui task condivise da browser, app Android e server (Node).
// Le date sono stringhe locali YYYY-MM-DD e HH:MM: il promemoria si calcola
// nel fuso del dispositivo (sul server: TZ del container).
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./ical.js') : root.ICAL);
  if (node) module.exports = m;
  else root.RaptorModel = m;
})(typeof self !== 'undefined' ? self : this, function (ICAL) {
  const DEFAULT_TIME = '09:00'; // promemoria di un task senza orario

  const pad = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const parseYmd = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const addDays = (s, n) => { const d = parseYmd(s); d.setDate(d.getDate() + n); return ymd(d); };
  const today = () => ymd(new Date());
  const nowHm = (d = new Date()) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  // Id di un evento nato in un calendario esterno (eventIdFor in calsync/engine.js).
  const EXTERNAL_ID = /^[a-z]{2}-[A-Za-z0-9_-]{40}$/;

  // Un id che arriva da fuori. I nomi che ogni oggetto ha già («constructor»,
  // «__proto__») no: qui e nel client le righe stanno in oggetti con l'id per chiave,
  // e una riga con quel nome sembrerebbe esserci sempre.
  const isId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(v) && !(v in {});
  // Nomi di etichette puliti e senza doppioni (maiuscole a parte), al massimo max.
  // Ci si ferma lì: un elenco enorme non deve costare niente.
  function uniqueLabels(list, max) {
    const out = [], seen = new Set();
    for (const v of list) {
      if (out.length >= max) break;
      const x = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40) : '';
      if (x && !seen.has(x.toLowerCase())) { seen.add(x.toLowerCase()); out.push(x); }
    }
    return out;
  }
  function uuid() {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  const DURATION_FIELDS = ['duration', 'duration_unit'];
  const hasDurationFields = (row) => DURATION_FIELDS.some((key) => Object.prototype.hasOwnProperty.call(row, key));
  const validDuration = ({ duration, duration_unit }) => Number.isSafeInteger(duration) && duration > 0
    && (duration_unit === 'minute' || duration_unit === 'day');
  function settleDuration(row) {
    return validDuration(row) ? { duration: row.duration, duration_unit: row.duration_unit } : { duration: null, duration_unit: null };
  }
  function durationError(row) {
    if (!hasDurationFields(row) || validDuration(row)) return null;
    if (row.duration == null && row.duration_unit == null && (row.duration === null || row.duration_unit === null)) return null;
    return 'duration e duration_unit non validi: serve un intero positivo con unità minute o day, oppure null per cancellare la durata';
  }

  const MAX_QUICK_DURATION = 1440;
  // In giorni o da 24 ore in su: si legge come testo e cambia solo scegliendone un'altra (#258).
  const longDuration = (t) => validDuration(t) && (t.duration_unit === 'day' || t.duration >= 1440);
  function durationLabel(t) {
    if (!validDuration(t)) return '';
    return t.duration_unit === 'day' ? t.duration + (t.duration === 1 ? ' giorno' : ' giorni') : t.duration + ' min';
  }
  // La fine di un'ora HH:MM dopo dei minuti, e quanti giorni dopo cade.
  function endOf(time, minutes) {
    const [h, m] = time.split(':').map(Number), total = h * 60 + m + minutes;
    return { time: String(Math.floor(total / 60) % 24).padStart(2, '0') + ':' + String(total % 60).padStart(2, '0'), days: Math.floor(total / 1440) };
  }
  // I minuti fra due ore, in minuti dalla mezzanotte: una fine prima dell'inizio è il giorno dopo.
  const minutesBetween = (start, end) => (end - start + 1440) % 1440;
  function taskTimeLabel(t) {
    const time = t.due_time || '';
    if (!time || !validDuration(t)) return time;
    const end = endOf(time, t.duration_unit === 'minute' ? t.duration : 0), days = end.days + (t.duration_unit === 'day' ? t.duration : 0);
    return time + '–' + end.time + (days ? ' +' + days + ' g' : '');
  }

  // Anticipo di un avviso a un istante preciso («!30m»: remind_abs) sulla data e
  // l'ora definitive del task, o null se l'avviso verrebbe dopo il task.
  function remindOffset(r, due_date, due_time) {
    if (!r.remind_abs) return r.remind_offset || 0;
    const min = Math.round((computeRemindAt({ remind: r.remind, due_date, due_time }) - r.remind_abs) / 60000);
    return due_date && min >= 0 && min <= 43200 ? min : null;
  }
  function computeRemindAt(t) {
    if (!t.remind || t.remind === 'none' || !t.due_date) return null;
    const [hh, mm] = (t.due_time || DEFAULT_TIME).split(':').map(Number);
    const d = parseYmd(t.due_date);
    d.setHours(hh, mm, 0, 0);
    return d.getTime() - (Number(t.remind_offset) || 0) * 60000;
  }

  // Avviso di serie: un task nuovo con un'ora avvisa a quell'ora, se chi lo crea
  // non ha scelto altro («Nessuno» compreso). Non per un'ora già passata, a meno
  // che si ripeta: allora avvisa dalla volta dopo. Chi crea un task non lo conta fra i campi scritti
  // (explicitFields), così la regola della sezione prevale.
  const WHEN = /^\d{4}-\d\d-\d\d (?:[01]\d|2[0-3]):[0-5]\d$/;
  function defaultRemind(t, now = Date.now()) {
    return WHEN.test(`${t.due_date} ${t.due_time}`) && (isRepeat(t.repeat) || computeRemindAt({ due_date: t.due_date, due_time: t.due_time, remind: 'notify' }) > now) ? 'notify' : 'none';
  }
  // I campi da salvare: una prima volta già passata nasce come già avvisata, se no il server la manderebbe subito.
  function defaultRemindFields(t, now = Date.now()) {
    const remind = defaultRemind(t, now), at = computeRemindAt({ ...t, remind });
    return { remind, ...(at && at <= now ? { reminded_at: now } : {}) };
  }
  // In un progetto condiviso avvisa chi ha creato il task e chi ci è assegnato, come il server (push.js).
  // Se l'autore non è più nel progetto, il suo task è passato al proprietario; se il suo account non c'è
  // più, a chi ha il progetto (#256). me vuoto: app senza server. Serve solo a convertire i campi vecchi (ADR 0019).
  function remindsMe(t, me, project) {
    if (!me || t.created_by === me || (t.assignees || []).includes(me)) return true;
    if (!t.created_by) return !project || !project.role || (project.role === 'owner' && !project.owner);
    return !!project && project.role === 'owner' && !(project.people || []).some((p) => p.id === t.created_by);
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

  // ── Ricorrenza (vessel C: C2 #74, C4 #108, C5 #109, C6 #110) ─
  // repeat è una RRULE (RFC 5545) senza prefisso, oppure 'none'. Accanto:
  //   repeat_from  'completion' («ogni!»): si riparte dal giorno della spunta
  //   repeat_step  N ≥ 2: un giorno feriale ogni N (una RRULE non lo sa dire)
  //   repeat_text  la frase scritta da chi l'ha scelta
  // Le date le calcola ical.js. La serie parte dalla data prevista.
  const DAYS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];
  const WEEKDAYS = 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR';
  const FREQ = { DAILY: 'day', WEEKLY: 'week', MONTHLY: 'month', YEARLY: 'year' };
  const MAX_STEP = 999;

  // I valori di prima (daily, weekly, every:2:week…): arrivano ancora da app,
  // server e copie vecchi.
  const EVERY = /^every:(\d{1,3}):(day|week|month|year)$/;
  const LEGACY = { daily: [1, 'day'], weekly: [1, 'week'], monthly: [1, 'month'], yearly: [1, 'year'] };
  function legacyParts(r) {
    if (Object.prototype.hasOwnProperty.call(LEGACY, r)) return { n: LEGACY[r][0], unit: LEGACY[r][1] };
    const m = EVERY.exec(r || '');
    return m && Number(m[1]) > 0 ? { n: Number(m[1]), unit: m[2] } : null;
  }
  const isLegacyRepeat = (r) => r === 'weekdays' || !!legacyParts(r);
  const dowOf = (date) => isoDow(parseYmd(date)); // 1 lunedì … 7 domenica
  const compact = (date) => date.replace(/-/g, '');
  // La regola di «ogni N unità» a partire da date. Con N = 1 ricorda il giorno
  // (C4); con N ≥ 2 il conto segue la data. Un giorno che certi mesi non hanno
  // vale l'ultimo del mese, e la serie torna al giorno scritto (C3).
  function everyRule(n, unit, date = null) {
    const freq = Object.keys(FREQ).find((k) => FREQ[k] === unit), head = `FREQ=${freq}` + (n > 1 ? `;INTERVAL=${n}` : '');
    if (!date) return head;
    const [, m, d] = date.split('-').map(Number);
    if (unit === 'week' && n === 1) return `${head};BYDAY=${DAYS[dowOf(date) - 1]}`;
    if (unit === 'month' && d > 28) return `${head};${monthDay(d)}`;
    if (unit === 'month' && n === 1) return `${head};BYMONTHDAY=${d}`;
    if (unit === 'year' && m === 2 && d === 29) return `${head};BYMONTH=2;BYMONTHDAY=-1`;
    if (unit === 'year' && n === 1) return `${head};BYMONTH=${m};BYMONTHDAY=${d}`;
    return head;
  }
  // Il giorno d del mese, o l'ultimo se il mese è più corto.
  const monthDay = (d) => (d > 28 ? `BYMONTHDAY=${[28, 29, 30, 31].filter((x) => x <= d).join(',')};BYSETPOS=-1` : `BYMONTHDAY=${d}`);
  // Un valore di prima → RRULE. date: la data prevista del task o l'inizio dell'evento.
  // Un valore che non è di prima torna com'è.
  function upgradeRepeat(r, date = null) {
    if (r === 'weekdays') return WEEKDAYS;
    const old = legacyParts(r);
    return old ? everyRule(old.n, old.unit, date) : r;
  }

  // La regola letta, o null se Raptor non la calcola. Solo date intere: niente
  // COUNT, ore, settimane dell'anno. text è la forma che si salva.
  const rules = new Map();
  function readRule(r) {
    if (typeof r !== 'string' || !r || r === 'none' || r.length > 300) return null;
    if (!rules.has(r)) {
      if (rules.size > 1000) rules.clear();
      rules.set(r, parseRule(r));
    }
    return rules.get(r);
  }
  function parseRule(src) {
    const part = {};
    for (const x of src.toUpperCase().split(';')) {
      const m = /^(FREQ|INTERVAL|BYMONTH|BYMONTHDAY|BYDAY|BYSETPOS|UNTIL|WKST)=([A-Z0-9,+-]+)$/.exec(x);
      if (!m || part[m[1]]) return null;
      part[m[1]] = m[2];
    }
    if (!Object.prototype.hasOwnProperty.call(FREQ, part.FREQ || '')) return null;
    const ints = (v, min, max) => {
      const l = v ? v.split(',') : [];
      if (!l.every((x) => /^[+-]?\d{1,3}$/.test(x) && Number(x) !== 0 && Number(x) >= min && Number(x) <= max)) return null;
      return [...new Set(l.map(Number))].sort((a, b) => a - b);
    };
    const n = part.INTERVAL === undefined ? 1 : /^\d{1,3}$/.test(part.INTERVAL) ? Number(part.INTERVAL) : 0;
    const months = ints(part.BYMONTH, 1, 12), mdays = ints(part.BYMONTHDAY, -31, 31), pos = ints(part.BYSETPOS, -366, 366);
    const days = (part.BYDAY ? part.BYDAY.split(',') : []).map((x) => { const m = /^([+-]?\d)?(MO|TU|WE|TH|FR|SA|SU)$/.exec(x); return m && { n: m[1] === undefined ? 0 : Number(m[1]), d: m[2], bad: m[1] !== undefined && (Number(m[1]) === 0 || Math.abs(Number(m[1])) > 5) }; });
    if (n < 1 || !months || !mdays || !pos || days.some((x) => !x || x.bad)) return null;
    const f = part.FREQ;
    // Con più settimane e un filtro, WKST cambia le date della serie.
    if (part.WKST && (!DAYS.includes(part.WKST) || (part.WKST !== 'MO' && f === 'WEEKLY' && n > 1 && days.length))) return null;
    let until = null;
    if (part.UNTIL) {
      const m = /^(\d{4})(\d{2})(\d{2})$/.exec(part.UNTIL);
      until = m && `${m[1]}-${m[2]}-${m[3]}`;
      if (!until || ymd(parseYmd(until)) !== until) return null;
    }
    const uniq = [...new Map(days.map((x) => [`${x.n}${x.d}`, x])).values()].sort((a, b) => a.n - b.n || DAYS.indexOf(a.d) - DAYS.indexOf(b.d));
    const body = [`FREQ=${f}`, n > 1 && `INTERVAL=${n}`, months.length && `BYMONTH=${months}`, mdays.length && `BYMONTHDAY=${mdays}`,
      uniq.length && `BYDAY=${uniq.map((x) => (x.n || '') + x.d)}`, pos.length && `BYSETPOS=${pos}`].filter(Boolean).join(';');
    const rule = { freq: f, n, months, mdays, days: uniq, pos, until, body, text: body + (until ? `;UNTIL=${compact(until)}` : '') };
    rule.plain = !months.length && !mdays.length && !uniq.length && !pos.length;
    return supportedRule(rule) ? rule : null;
  }

  // I filtri ammessi lasciano una data in ogni periodo (ogni settimana per
  // DAILY con BYDAY). Niente ricerca di prova nell'iteratore:
  // una combinazione senza date richiederebbe una scansione senza limite utile.
  function supportedRule({ freq, n, months, mdays, days, pos, plain }) {
    if (plain) return true;
    const day = mdays[0];
    const fixedDay = (last) => mdays.length === 1 && (day === -1 || (day >= 1 && day <= last));
    const ordinal = days.length === 1 && (days[0].n === -1 || (days[0].n >= 1 && days[0].n <= 4));
    if (freq === 'DAILY' || freq === 'WEEKLY') {
      return (freq === 'WEEKLY' || n === 1) && !months.length && !mdays.length && !pos.length && days.every((d) => d.n === 0);
    }
    if (freq === 'MONTHLY') {
      if (months.length) return false;
      if (days.length) return ordinal && !mdays.length && !pos.length;
      if (!pos.length) return fixedDay(28);
      return String(pos) === '-1' && ['28,29', '28,29,30', '28,29,30,31'].includes(String(mdays));
    }
    const last = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][months[0] - 1];
    return months.length === 1 && !pos.length && (days.length ? ordinal && !mdays.length : fixedDay(last));
  }
  // La regola di un valore salvato, anche di prima. date: da dove parte la serie.
  const ruleOf = (r, date = null) => readRule(isLegacyRepeat(r) ? upgradeRepeat(r, date) : r);
  const isRepeat = (r) => !!ruleOf(r);
  // Il valore da salvare: 'none', la regola in forma ordinata, o null se non va (anche i valori di prima).
  const cleanRepeat = (r) => (r === undefined || r === null || r === '' || r === 'none' ? 'none' : readRule(r)?.text || null);
  const isWeekdays = (rule) => !!rule && rule.body === WEEKDAYS;
  // «Dal completamento» vale solo con un intervallo; il passo solo con i giorni feriali.
  const canFromDone = (r) => { const rule = ruleOf(r); return !!rule && (rule.plain || isWeekdays(rule)); };
  const canStep = (r) => isWeekdays(ruleOf(r));
  const stepOf = (t) => (Number.isInteger(t.repeat_step) && t.repeat_step > 1 && t.repeat_step <= MAX_STEP && canStep(t.repeat) ? t.repeat_step : 1);

  // Regola costruita dal menu Ripeti. Il giorno corrente è la base del modulo,
  // mentre un intervallo dal completamento non fissa giorni nella regola.
  function repeatChoice(date, { unit, n = 1, days = [], pattern = 'date', until = '', fromDone = false, previous = null }) {
    if (!Number.isInteger(n) || n < 1 || n > MAX_STEP || ![...Object.values(FREQ), 'weekday'].includes(unit)) return null;
    const [, m, d] = date.split('-').map(Number);
    const weekday = DAYS[dowOf(date) - 1], ordinal = Math.ceil(d / 7);
    let rule = unit === 'weekday' ? WEEKDAYS : everyRule(n, unit);
    if (!fromDone && unit === 'week') {
      const selected = DAYS.filter((day) => days.includes(day));
      rule += ';BYDAY=' + (selected.length ? selected.join(',') : weekday);
    }
    const saved = pattern === 'current' && !fromDone ? readRule(previous) : null;
    const keep = saved && FREQ[saved.freq] === unit;
    if (!fromDone && ['month', 'year'].includes(unit)) {
      if (keep) {
        const parts = saved.body.split(';').slice(1).filter((part) => !part.startsWith('INTERVAL='));
        if (parts.length) rule += ';' + parts.join(';');
      } else {
        if (unit === 'year') rule += ';BYMONTH=' + m;
        if (pattern === 'ordinal' && ordinal < 5) rule += `;BYDAY=${ordinal}${weekday}`;
        else if (pattern === 'last-weekday') rule += `;BYDAY=-1${weekday}`;
        else if (pattern === 'last-day' || (unit === 'year' && m === 2 && d === 29)) rule += ';BYMONTHDAY=-1';
        else rule += ';' + (unit === 'month' ? monthDay(d) : `BYMONTHDAY=${d}`);
      }
    }
    if (until) rule += ';UNTIL=' + compact(until);
    const repeat = cleanRepeat(rule);
    const step = unit === 'weekday' ? n : 1;
    const first = repeat && (keep && (!until || date <= until) ? date : firstDue(date, repeat, step));
    if (!first) return null;
    const fields = settleRepeat({ repeat, repeat_from: fromDone ? 'completion' : null, repeat_step: step });
    return { ...fields, repeat_text: repeatLabel(repeat, fields), date: first };
  }

  // I campi della ricorrenza come si salvano, da qualunque parte arrivi la riga:
  // i valori di prima si convertono (date: data prevista o inizio) e quello che
  // non va con la regola cade.
  const REPEAT_FIELDS = ['repeat', 'repeat_from', 'repeat_step', 'repeat_text'];
  function settleRepeat(row, date = null) {
    const repeat = cleanRepeat(isLegacyRepeat(row.repeat) ? upgradeRepeat(row.repeat, date) : row.repeat) || 'none';
    const step = stepOf({ repeat, repeat_step: Number(row.repeat_step) });
    const text = repeat !== 'none' && typeof row.repeat_text === 'string' ? row.repeat_text.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200) : '';
    return { repeat, repeat_from: row.repeat_from === 'completion' && canFromDone(repeat) ? 'completion' : null, repeat_step: step > 1 ? step : null, repeat_text: text || null };
  }
  // Le date scritte in un modulo vanno d'accordo: un avviso senza giorno (oggi) è per oggi,
  // un'ora vuole un giorno, un inizio uguale o dopo la data non serve.
  function settleWhen(f, oggi = false) {
    const due_date = f.due_date || (oggi ? today() : null);
    return { ...f, due_date, due_time: due_date ? f.due_time : null,
      start_date: f.start_date && due_date && f.start_date >= due_date ? null : f.start_date };
  }
  // Le parole scritte nel titolo di un task che c'è già (ADR 0007). r: quello che ne ha
  // capito parse. Un giorno o una ripetizione prendono il posto di data, ora e ricorrenza
  // insieme; un'ora da sola lascia la data e toglie la ricorrenza. Etichette e persone si
  // aggiungono. Senza parole capite i valori restano quelli di t.
  function applyText(t, r) {
    const has = (...kinds) => r.tokens.some((x) => kinds.includes(x.kind));
    const day = has('date', 'repeat'), series = isRepeat(r.repeat);
    const labels = [...(t.labels || [])];
    for (const l of r.labels) if (labels.length < 20 && !labels.some((x) => x.toLowerCase() === l.toLowerCase())) labels.push(l);
    return {
      due_date: (day || series ? r.due_date : t.due_date || r.due_date) || null,
      due_time: r.due_time || (day ? null : t.due_time) || null,
      ...settleRepeat(day || series || has('time', 'part') ? r : t),
      ...settleDuration(r.duration ? r : t),
      deadline: r.deadline || t.deadline || null,
      project_id: r.project_id || t.project_id || null,
      priority: has('priority') ? r.priority : t.priority || 0,
      labels, assignees: [...new Set([...(t.assignees || []), ...r.assignees])],
    };
  }
  const sameRule = (a, b) => ['repeat', 'repeat_from', 'repeat_step'].every((k) => (a[k] || null) === (b[k] || null));
  // Regola cambiata senza una frase nuova: quella di prima non la descrive più (C4).
  const dropPhrase = (prev, row) => (prev && row.repeat_text && row.repeat_text === prev.repeat_text && !sameRule(prev, row) ? { ...row, repeat_text: null } : row);

  // Spostare l'inizio di un evento sposta la serie. Rimangono fissi i giorni
  // scelti esplicitamente quando sono più d'uno e i vincoli come «giorni feriali».
  function moveEventRepeat(fields, from, to) {
    const rule = ruleOf(fields.repeat, from);
    if (!from || !to || from === to || !rule || rule.plain || isWeekdays(rule)) return fields;
    const unit = FREQ[rule.freq], old = parseYmd(from);
    const weekday = DAYS[dowOf(from) - 1];
    let pattern = 'date';
    if (rule.days.length) {
      if (rule.days.length !== 1 || rule.days[0].d !== weekday || unit === 'day') return fields;
      const { n } = rule.days[0];
      if (n === -1) pattern = 'last-weekday';
      else if (n > 0) pattern = 'ordinal';
    } else if (rule.mdays[0] === -1 && unit === 'month') pattern = 'last-day';
    const start = repeatChoice(from, { unit, n: rule.n, pattern });
    // Una regola che non corrispondeva all'inizio già prima resta com'era.
    if (!start || start.repeat !== rule.body) return fields;
    const next = repeatChoice(to, { unit, n: rule.n, pattern, until: rule.until });
    if (!next || next.repeat === fields.repeat) return fields;
    return settleRepeat({ ...fields, repeat: next.repeat, repeat_text: null });
  }
  // Perché una ricorrenza non si può salvare così com'è (API v1), o null.
  function repeatError(row) {
    const r = row.repeat ?? 'none';
    if (cleanRepeat(r) === null) return 'repeat non valida: serve una RRULE (RFC 5545) che Raptor sa calcolare, ad esempio FREQ=WEEKLY;BYDAY=MO, oppure none';
    if (row.repeat_from != null && row.repeat_from !== '' && !(row.repeat_from === 'completion' && canFromDone(r))) return 'repeat_from non valido: completion vale solo con un intervallo (FREQ e INTERVAL) o con i giorni feriali';
    if (row.repeat_step != null && row.repeat_step !== '' && !(Number.isInteger(row.repeat_step) && row.repeat_step >= 1 && row.repeat_step <= MAX_STEP && canStep(r))) return 'repeat_step non valido: un intero da 1 a 999 solo con i giorni feriali (FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR)';
    return row.repeat_text != null && typeof row.repeat_text !== 'string' ? 'repeat_text non valido: serve un testo' : null;
  }

  function addMonths(d, n) {
    const day = d.getDate();
    d.setDate(1); d.setMonth(d.getMonth() + n);
    d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()));
  }
  const within = (date, rule) => (rule.until && date > rule.until ? null : date);
  // L'n-esimo giorno feriale dopo date.
  function weekdayAfter(date, n) {
    let d = date;
    while (n > 0) { d = addDays(d, 1); if (dowOf(d) < 6) n--; }
    return d;
  }
  // Un inizio più vicino a target che dà le stesse date da target in poi.
  function nearStart(date, rule, target) {
    const step = rule.freq === 'WEEKLY' ? 7 * rule.n : rule.freq === 'DAILY' ? (rule.plain ? rule.n : 7) : 0;
    if (step) return addDays(date, Math.max(0, Math.floor(daysBetween(date, target) / step)) * step);
    if (rule.plain) return date;
    // Si parte dall'inizio del periodo, anche quando il primo giorno che
    // soddisfa la regola è prima di date. L'intervallo conta da quel periodo.
    const a = parseYmd(date), b = parseYmd(target), yearly = rule.freq === 'YEARLY';
    const startMonth = yearly ? rule.months[0] - 1 : a.getMonth();
    const gap = (b.getFullYear() - a.getFullYear()) * 12 + (yearly ? 0 : b.getMonth() - startMonth);
    const size = rule.n * (yearly ? 12 : 1);
    const months = Math.max(0, Math.floor(gap / size)) * size;
    return ymd(new Date(a.getFullYear(), startMonth + months, 1));
  }
  // «Ogni N mesi» o anni non dice il giorno: quando la data è al 29, 30 o 31 i
  // mesi più corti usano l'ultimo, invece di saltare.
  const pinned = (rule, date) => (!rule.plain || (rule.freq !== 'MONTHLY' && rule.freq !== 'YEARLY') ? rule
    : readRule(everyRule(rule.n, FREQ[rule.freq], date) + (rule.until ? `;UNTIL=${compact(rule.until)}` : '')));
  // Le date della serie che parte da date, dalla prima ≥ min in poi.
  function* dates(date, rule, min = date) {
    if (rule.until && min > rule.until) return;
    rule = pinned(rule, date);
    let text = rule.text;
    // L'iteratore giornaliero può emettere un DTSTART fuori da BYDAY.
    if (rule.freq === 'DAILY' && rule.days.length) text = text.replace('FREQ=DAILY', 'FREQ=WEEKLY');
    // Un anno con mese esplicito equivale a ogni 12*N mesi. L'iteratore
    // mensile mantiene l'anno di partenza anche con BYMONTHDAY negativo.
    if (rule.freq === 'YEARLY' && !rule.plain) {
      text = text.replace(/^FREQ=YEARLY(?:;INTERVAL=\d+)?;BYMONTH=\d+/, `FREQ=MONTHLY;INTERVAL=${12 * rule.n}`);
    }
    const it = ICAL.Recur.fromString(text).iterator(ICAL.Time.fromDateString(nearStart(date, rule, min)));
    for (let t = it.next(), i = 0; t && i < 20000; t = it.next(), i++) {
      const d = ymd(new Date(t.year, t.month - 1, t.day));
      if (d >= min) yield d;
    }
  }
  // La prima data della serie da date in poi (date compresa), o null.
  function firstDue(date, repeat, step = 1) {
    const rule = ruleOf(repeat, date);
    if (!rule) return null;
    if (step > 1 && isWeekdays(rule)) return within(dowOf(date) < 6 ? date : weekdayAfter(date, 1), rule);
    // Una serie nuova con giorni scelti prende il primo di quei giorni come
    // inizio. Le settimane da saltare si contano da quell'inizio.
    const first = rule.freq === 'WEEKLY' && rule.n > 1 && rule.days.length
      ? readRule(rule.text.replace(/;INTERVAL=\d+/, '')) : rule;
    return dates(date, first).next().value || null;
  }
  // La volta dopo date, o null se la serie è finita. after: la volta deve venire anche dopo quel giorno.
  function nextDue(date, repeat, step = 1, after = date) {
    const rule = ruleOf(repeat, date);
    if (!rule) return null;
    if (step > 1 && isWeekdays(rule)) {
      let d = date;
      do { d = weekdayAfter(d, step); } while (d <= after);
      return within(d, rule);
    }
    return dates(date, rule, addDays(after > date ? after : date, 1)).next().value || null;
  }
  // «Dal completamento»: l'intervallo si conta dal giorno della spunta.
  function dueFromDone(day, repeat, step = 1) {
    const rule = ruleOf(repeat);
    if (isWeekdays(rule)) return within(weekdayAfter(day, step), rule);
    const d = parseYmd(day);
    if (rule.freq === 'DAILY') d.setDate(d.getDate() + rule.n);
    else if (rule.freq === 'WEEKLY') d.setDate(d.getDate() + 7 * rule.n);
    else addMonths(d, rule.freq === 'MONTHLY' ? rule.n : 12 * rule.n);
    return within(ymd(d), rule);
  }

  // Cosa cambia quando si segna fatto: un task ricorrente passa alla volta
  // successiva e resta da fare. La volta successiva viene dopo la data prevista
  // e, se il task era scaduto, anche dopo oggi (#61). «Ogni settimana» o «ogni 3
  // giorni», senza un giorno scritto, da scaduti ripartono dal giorno della spunta.
  // Finita la serie è fatto.
  function nextAfterDone(t, now = Date.now(), day = ymd(new Date(now))) {
    const due = !isRepeat(t.repeat) ? null
      : (t.repeat_from === 'completion' && canFromDone(t.repeat)) || (t.due_date < day && ruleOf(t.repeat, t.due_date).plain) ? dueFromDone(day, t.repeat, stepOf(t))
        : nextDue(t.due_date || day, t.repeat, stepOf(t), day);
    if (!due) return { status: 'done', completed_at: now, last_done_at: now };
    const next = { ...t, due_date: due };
    return { due_date: due, status: 'todo', completed_at: null, last_done_at: now, remind_at: computeRemindAt(next), reminded_at: null };
  }

  // Discendenti quando si segna fatto il task padre (si passano tutti, a ogni
  // livello: descendants): se si chiude, si chiudono anche loro, i ricorrenti
  // senza avanzare; se passa alla volta successiva, ripartono da fare. parent è
  // il task com'era prima della spunta; chi ha solo quello di dopo dice again.
  function childrenAfterDone(parent, children, now = Date.now(), again = nextAfterDone(parent, now).status !== 'done') {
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
    const rule = ruleOf(e.repeat, e.start_date), step = stepOf(e);
    const skip = e.skip ? String(e.skip).split(',') : [];
    const add = (d) => { if (d >= from && d <= to && !(rule && skip.includes(d))) out.push(d); return out.length < max; };
    // L'inizio è sempre la prima volta, anche se la regola non lo prevede (RFC 5545).
    if (!add(e.start_date) || !rule) return out;
    if (step > 1) {
      let d = nextDue(e.start_date, e.repeat, step);
      // Dopo la prima volta si è sempre in un giorno feriale, e cinque passi sono «step»
      // settimane esatte: si salta vicino a from, senza passare da ogni volta di una serie antica.
      if (d && d < from) d = within(addDays(d, Math.floor(daysBetween(d, from) / (7 * step)) * 7 * step), rule);
      for (; d && d <= to; d = nextDue(d, e.repeat, step)) if (!add(d)) break;
      return out;
    }
    const next = addDays(e.start_date, 1);
    for (const d of dates(e.start_date, rule, from > next ? from : next)) if (d > to || !add(d)) break;
    return out;
  }
  // Giorni in cui l'evento è in calendario (anche quelli in mezzo a un evento lungo).
  function eventDays(e, from, to, { primaPerGiorno = false } = {}) {
    const len = daysBetween(e.start_date, evEnd(e));
    const days = [];
    const earliest = daysBetween(e.start_date, from) <= len ? e.start_date : addDays(from, -len);
    let da = from;
    for (const s of eventStarts(e, earliest, to, primaPerGiorno ? Infinity : undefined)) {
      for (let i = Math.max(0, daysBetween(s, da)), end = Math.min(len, daysBetween(s, to)); i <= end; i++) days.push({ date: addDays(s, i), start: s, first: i === 0, last: i === len });
      // L'agenda tiene la prima occorrenza per data, anche se la serie si sovrappone.
      if (primaPerGiorno && days.length) {
        const ultimo = days[days.length - 1].date;
        if (ultimo === to) break;
        da = addDays(ultimo, 1);
      }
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
  // La serie divisa in due nel giorno di una sua volta: before finisce il giorno
  // prima, after comincia da lì. Nessun calendario sa cambiare «da qui in poi» in
  // una serie sola. occ non è la prima volta.
  // Una serie spostata di quanti giorni passano da from (una sua volta) a to: la
  // regola, la fine e i giorni saltati la seguono. null se la regola non lo permette
  // («giorni feriali» di un giorno, «il 31» al 30): si sposta una volta sola.
  function shiftSeries(e, from, to) {
    const was = settleRepeat(e, e.start_date), shift = daysBetween(from, to), rule = ruleOf(was.repeat, e.start_date), skip = String(e.skip || '').split(',').filter(Boolean);
    const move = (d) => addDays(d, shift), out = { start_date: move(e.start_date), repeat: was.repeat, repeat_step: was.repeat_step, repeat_text: was.repeat_text, skip: skip.map(move).join(',') || null };
    if (!shift || !rule) return out;
    const week = FREQ[rule.freq] === 'week';
    let repeat = moveEventRepeat(was, from, to).repeat;
    if (isWeekdays(rule)) { if (shift % 7) return null; }
    else if (week && rule.days.length > 1) {
      const days = rule.days.map((x) => (((DAYS.indexOf(x.d) + shift) % 7) + 7) % 7);
      repeat = repeat.replace(/BYDAY=[^;]+/, 'BYDAY=' + days.sort((a, b) => a - b).map((i) => DAYS[i]).join(','));
    }
    repeat = cleanRepeat(repeat.replace(/UNTIL=[^;]+/, () => 'UNTIL=' + move(rule.until).replace(/-/g, '')));
    if (repeat !== was.repeat) Object.assign(out, { repeat, repeat_text: null });
    // Le volte nuove devono essere quelle di prima, spostate: a settimane esatte, a mesi
    // con qualche giorno di gioco («il secondo martedì» diventa «il secondo mercoledì»).
    const old = { ...e, ...was, skip: null }, now = { ...old, ...out, skip: null }, slack = FREQ[rule.freq] === 'month' || FREQ[rule.freq] === 'year' ? 7 : 0;
    const follows = (a) => {
      const x = eventStarts(old, a, addDays(a, 5000), 13), y = eventStarts(now, move(a), addDays(a, 5000 + shift), 13);
      return x.length === y.length && y[0] === move(x[0]) && x.every((d, i) => Math.abs(daysBetween(move(d), y[i])) <= slack);
    };
    if (!follows(e.start_date) || !follows(from)) return null;
    return slack && skip.some((d) => eventStarts(now, move(d), move(d), 1).length === 0) ? null : out;
  }
  function splitSeries(e, occ) {
    const rule = settleRepeat(e, e.start_date), skip = String(e.skip || '').split(',').filter(Boolean);
    return {
      before: { repeat: rule.repeat.replace(/;UNTIL=\d{8}/, '') + ';UNTIL=' + addDays(occ, -1).replace(/-/g, ''), repeat_step: rule.repeat_step, repeat_text: null, skip: skip.filter((d) => d < occ).join(',') || null },
      after: { repeat: rule.repeat, repeat_step: rule.repeat_step, repeat_text: rule.repeat_text, skip: skip.filter((d) => d >= occ).join(',') || null },
    };
  }
  // Eventi che contengono tutte le parole, con la volta da mostrare: la prossima, o
  // l'ultima se sono finiti. Prima i prossimi, poi i passati dal più recente.
  const plain = (v) => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  function findEvents(events, text, day = today()) {
    const words = plain(text).split(/\s+/).filter(Boolean), out = [];
    if (!words.length) return out;
    for (const e of events) {
      const hay = plain([e.title, e.location, e.notes, ...attendeesOf(e).map((a) => `${a.name || ''} ${a.email}`)].join(' '));
      if (!words.every((w) => hay.includes(w))) continue;
      const long = daysBetween(e.start_date, evEnd(e)), next = eventStarts(e, addDays(day, -long), addDays(day, 3660), 1)[0];
      const start = next || (isRepeat(e.repeat) ? eventStarts(e, e.start_date, day, 5000).slice(-1)[0] : null) || e.start_date;
      out.push({ e, start, past: !next });
    }
    return out.sort((a, b) => a.past - b.past || (a.past ? -1 : 1) * (a.start.localeCompare(b.start) || (a.e.start_time || '').localeCompare(b.e.start_time || '')));
  }
  // Promemoria delle prossime volte dopo «after» (ms), fino a «days» giorni.
  function eventReminders(e, after = Date.now(), days = 30, max = 20) {
    if (!e || !e.remind || e.remind === 'none' || e.deleted || declined(e)) return [];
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

  // ── Invitati e calendari degli eventi (ADR 0020) ────────────
  // attendees: [{ email, name, response, optional, organizer, self }]. «self» è chi
  // usa Raptor, «organizer» chi ha creato la riunione; li scrive solo il server.
  const RESPONSES = ['needsAction', 'accepted', 'tentative', 'declined'];
  const MAX_ATTENDEES = 200;
  const ATTENDEE_EMAIL = /^[^\s@<>"',;:]+@[^\s@<>"',;:]+$/;
  function cleanAttendees(v) {
    let list = v;
    if (typeof v === 'string') { try { list = JSON.parse(v); } catch { list = []; } }
    const out = [], seen = new Set();
    for (const a of Array.isArray(list) ? list : []) {
      const email = String(a?.email || '').trim().slice(0, 200), key = email.toLowerCase();
      if (!ATTENDEE_EMAIL.test(email) || seen.has(key)) continue;
      seen.add(key);
      const name = String(a.name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120);
      out.push({ email, ...(name && name.toLowerCase() !== key && { name }), response: RESPONSES.includes(a.response) ? a.response : 'needsAction',
        ...(a.optional && { optional: true }), ...(a.organizer && { organizer: true }), ...(a.self && { self: true }) });
      if (out.length >= MAX_ATTENDEES) break;
    }
    return out;
  }
  const attendeesOf = (e) => (Array.isArray(e?.attendees) ? e.attendees : cleanAttendees(e?.attendees));
  const selfOf = (e) => attendeesOf(e).find((a) => a.self) || null;
  const declined = (e) => selfOf(e)?.response === 'declined';
  // Una riunione di un altro: la cambia chi l'ha creata, qui si risponde.
  const isGuest = (e) => attendeesOf(e).some((a) => a.organizer && !a.self);
  // Gli altri, cioè chi riceve un invito quando l'evento è proprio.
  const guestsOf = (e) => attendeesOf(e).filter((a) => !a.self && !a.organizer);
  // Un dispositivo può solo aggiungere o togliere persone: quello che si sapeva
  // di chi resta (risposta, organizzatore, sé stessi) lo dice prev.
  function mergeAttendees(next, prev) {
    const had = new Map(attendeesOf({ attendees: prev }).map((a) => [a.email.toLowerCase(), a]));
    const asked = cleanAttendees(next);
    if (!asked.some((a) => !had.get(a.email.toLowerCase())?.self && !had.get(a.email.toLowerCase())?.organizer)) return [];
    const kept = [...had.values()].filter((a) => a.self || a.organizer);
    return [...kept, ...asked.filter((a) => !kept.some((k) => k.email.toLowerCase() === a.email.toLowerCase())).map((a) => {
      const old = had.get(a.email.toLowerCase());
      const { email, name = old?.name, optional } = a;
      return { email, ...(name && { name }), response: old?.response || 'needsAction', ...(optional && { optional: true }) };
    })].slice(0, MAX_ATTENDEES);
  }

  // Chiave di un calendario collegato: il servizio, o «servizio~impronta».
  const CALENDAR_KEY = /^[a-z]{2,20}(~[0-9a-f]{8})?$/;
  const calendarService = (key) => String(key || '').split('~')[0];
  const isMainCalendar = (key) => !String(key).includes('~');
  // Che cosa si può cambiare: tutto (null), o solo questi campi. calendar: il
  // calendario collegato dell'evento, o niente.
  const LOCK_FIELDS = { readonly: ['project_id', 'color', 'remind', 'remind_offset'], guest: ['project_id', 'color', 'remind', 'remind_offset', 'busy', 'deleted'] };
  // locked: lo dice il server a chi vede l'evento di un altro in un progetto condiviso.
  const eventLock = (e, calendar) => (e?.locked || calendar?.readonly ? 'readonly' : isGuest(e) ? 'guest' : null);
  // In quale calendario può passare una riunione che ha già i suoi invitati. Google e
  // CalDAV la spostano fra i calendari dello stesso account; altrove andrebbe annullata
  // e rifatta, con due mail a tutti.
  const canMoveTo = (e, key) => {
    const from = calendarService(e?.calendar);
    return !from || (key || null) === e.calendar || !guestsOf(e).length || (['google', 'caldav'].includes(from) && calendarService(key) === from);
  };

  // Il link per entrare in riunione: quello del calendario, o il primo che si
  // riconosce nel luogo o nelle note.
  const MEETING = /https:\/\/(?:[\w-]+\.)*(?:zoom\.us\/(?:j|my|w)\/|teams\.microsoft\.com\/(?:l\/meetup-join|meet)\/|teams\.live\.com\/meet\/|meet\.google\.com\/|webex\.com\/|whereby\.com\/|meet\.jit\.si\/)[^\s<>"')\]]*/i;
  const isWebUrl = (v) => typeof v === 'string' && v.length <= 2000 && /^https?:\/\/[^\s<>"]+$/i.test(v);
  const meetingUrl = (e) => (isWebUrl(e?.meeting_url) ? e.meeting_url : (MEETING.exec(`${e?.location || ''}\n${e?.notes || ''}`) || [''])[0].replace(/[.,;:!?]+$/, '') || null);

  // ── Sveglie ─────────────────────────────────────────────────
  // time HH:MM; days: i giorni della settimana come cifre (1 lunedì … 7
  // domenica, es. «12345»); vuoto = una volta sola, il giorno «date».
  // skip: giorni da saltare, «2026-12-10,2026-12-17».
  const skipList = (s) => String(s || '').split(',').filter(Boolean);
  const addSkip = (s, day) => [...new Set([...skipList(s), day])].sort().join(',');
  // La sveglia (accesa o no) è in calendario il giorno «day».
  const alarmOn = (a, day) => (a.days ? String(a.days).includes(String(isoDow(parseYmd(day)))) && !skipList(a.skip).includes(day) : (a.date || onceDate(a.time)) === day);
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

  const UNIT_LABEL = { day: ['giorno', 'giorni'], week: ['settimana', 'settimane'], month: ['mese', 'mesi'], year: ['anno', 'anni'] };
  const DAY_IT = ['lunedì', 'martedì', 'mercoledì', 'giovedì', 'venerdì', 'sabato', 'domenica'];
  const MONTH_IT = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
  const listIt = (l) => (l.length < 2 ? l.join('') : l.slice(0, -1).join(', ') + ' e ' + l[l.length - 1]);
  const elide = (d) => (d === 8 || d === 11 ? `l'${d}` : d === 1 ? 'il 1º' : `il ${d}`);
  // «il mercoledì», «la domenica», «il 3º mercoledì», «l'ultima domenica».
  function dayIt({ n, d }) {
    const i = DAYS.indexOf(d), f = i === 6;
    if (!n) return `${f ? 'la' : 'il'} ${DAY_IT[i]}`;
    if (n === -1) return `l'ultim${f ? 'a' : 'o'} ${DAY_IT[i]}`;
    return n > 0 ? `${f ? 'la' : 'il'} ${n}${f ? 'ª' : 'º'} ${DAY_IT[i]}` : null;
  }
  // La parte dopo «Ogni …»: i giorni di una regola, '' se non ne ha, null se non si sa dire.
  function daysIt(rule) {
    const { freq, months, mdays, days, pos } = rule, md = String(mdays);
    const of = freq === 'YEARLY' && months.length ? ' di ' + listIt(months.map((m) => MONTH_IT[m - 1])) : '';
    if (rule.plain) return pos.length || months.length ? null : '';
    if ((months.length && freq !== 'YEARLY') || (freq === 'YEARLY' && !months.length)) return null;
    if (days.length) return mdays.length || pos.length || (freq === 'YEARLY' && days.some((x) => !x.n)) || days.some((x) => !dayIt(x)) ? null : ' ' + listIt(days.map(dayIt)) + of;
    if (!mdays.length) return null;
    if (md === '-1' && !pos.length) return String(months) === '2' ? ' il 29 febbraio' : " l'ultimo giorno" + of;
    if (pos.length) return String(pos) === '-1' && ['28,29', '28,29,30', '28,29,30,31'].includes(md) && !of ? ` il ${mdays[mdays.length - 1]}` : null;
    if (mdays.some((d) => d < 0)) return null;
    return ' ' + listIt(mdays.map(elide)) + (of ? ' ' + listIt(months.map((m) => MONTH_IT[m - 1])) : '');
  }
  const dateIt = (s) => { const d = parseYmd(s); return `${d.getDate() === 1 ? '1º' : d.getDate()} ${MONTH_IT[d.getMonth()]} ${d.getFullYear()}`; };
  // La ricorrenza a parole. r: la regola; x: il task o l'evento, per la frase
  // scritta, il passo e «dal completamento».
  function repeatLabel(r, x = {}) {
    if (x.repeat_text && isRepeat(r)) return x.repeat_text;
    const old = legacyParts(r), rule = old ? null : readRule(r);
    const every = (n, unit) => (n === 1 ? `Ogni ${UNIT_LABEL[unit][0]}` : `Ogni ${n} ${UNIT_LABEL[unit][1]}`);
    if (old) return every(old.n, old.unit);
    if (!rule) return r === 'weekdays' ? 'Giorni feriali' : 'Non si ripete';
    const step = stepOf({ ...x, repeat: r });
    const days = daysIt(rule);
    const dailyDays = rule.freq === 'DAILY' && rule.days.length ? days.trim() : '';
    const base = isWeekdays(rule) ? (step > 1 ? `Ogni ${step} giorni feriali` : 'Giorni feriali')
      : dailyDays ? dailyDays[0].toUpperCase() + dailyDays.slice(1)
        : days === null ? 'Ricorrenza personalizzata' : every(rule.n, FREQ[rule.freq]) + days;
    return base + (x.repeat_from === 'completion' && canFromDone(r) ? ' dal completamento' : '') + (rule.until ? ` fino ${[8, 11].includes(Number(rule.until.slice(8))) ? "all'" : 'al '}${dateIt(rule.until)}` : '');
  }
  // Priorità: 0 nessuna, 1 alta, 2 media, 3 bassa (come !1 !2 !3 o p1 p2 p3).
  const PRIORITY_LABEL = { 0: 'Nessuna', 1: 'Alta', 2: 'Media', 3: 'Bassa' };
  const PRIORITY_COLOR = { 1: '#d64545', 2: '#d98c00', 3: '#2f6f9f' };
  const OFFSETS = [[0, "All'orario del task"], [10, '10 min prima'], [30, '30 min prima'], [60, '1 ora prima'], [1440, '1 giorno prima']];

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
  // Oggi nel widget dell'app: ritardi, task ed eventi di oggi e dei giorni dopo,
  // già in ordine. I giorni dopo servono se l'app resta chiusa oltre mezzanotte.
  const WIDGET_DAYS = 7;
  function widgetDays(tasks, events, now = Date.now()) {
    const t0 = ymd(new Date(now));
    const last = addDays(t0, WIDGET_DAYS - 1);
    const open = tasks.filter((t) => t.status !== 'done' && t.due_date && t.due_date <= last);
    return Array.from({ length: WIDGET_DAYS }, (_, k) => {
      const day = addDays(t0, k);
      const hm = k ? '00:00' : new Date(now).toTimeString().slice(0, 5);
      const late = (t) => isLate(t, day, hm);
      const items = open.filter((t) => t.due_date <= day)
        .sort((a, b) => (late(b) - late(a)) || (a.due_time || '99').localeCompare(b.due_time || '99') || (a.priority || 9) - (b.priority || 9));
      const rows = items.map((t) => ({ id: t.id, title: t.title || 'Senza titolo', time: t.due_date < day ? '' : t.due_time || '', late: late(t) }));
      // Gli eventi del giorno non ancora finiti, al loro orario.
      for (const e of events) {
        const o = occursOn(e, day);
        const end = o && eventSpan(e, o.start).end;
        if (!o || end < now) continue;
        const time = o.first && e.start_time ? e.start_time : '';
        const i = time ? rows.findIndex((r) => !r.late && (!r.time || r.time > time)) : rows.findIndex((r) => !r.late);
        rows.splice(i < 0 ? rows.length : i, 0, { id: e.id, event: true, title: '◷ ' + (e.title || 'Evento'), time, late: false, end: stamp(end) });
      }
      return { date: day, items: rows };
    });
  }
  // La volta di un task che si vede nel widget: il completamento vale solo per lei,
  // così lo stesso tocco mandato due volte non fa avanzare due volte un ricorrente.
  const widgetOccurrence = (t) => JSON.stringify([t.created_at || 0, t.due_date || '', t.due_time || '', t.last_done_at || 0]);
  const widgetMatches = (t, a) => !!t && !t.deleted && t.status !== 'done' && widgetOccurrence(t) === a.occurrence;

  // Tutto ciò che i widget Android possono mostrare (ADR 0022). Le viste portano solo gli
  // id e i dati di un task stanno una volta sola, in tasks. Il telefono sceglie la vista e
  // il giorno anche ad app chiusa, quindi ciò che cambia a mezzanotte è già pronto: dates
  // dice come si chiama ogni data in ognuno dei giorni, late fino a quando il task non è in
  // ritardo, next dove passa un ricorrente spuntato in ognuno dei giorni. Le ore sono locali.
  // manual(chiave): la vista di quel progetto è in ordine Manuale.
  function widgetData({ tasks, projects = [], sections = [], events = [], calendars = [], reminders = [], filters = [], me, manual = () => false, clean = false }, compile, now = new Date()) {
    const live = (x) => !x.deleted && !x.archived_at && !x.trashed_at;
    const shown = new Map(projects.filter(live).map((p) => [p.id, p]));
    const seen = (x) => live(x) && (!x.project_id || shown.has(x.project_id));
    const all = new Map(tasks.filter(seen).map((t) => [t.id, t]));
    const open = sortTasks([...all.values()].filter((t) => t.status !== 'done'));
    const mine = new Map();
    for (const r of reminders) if (!r.deleted && (r.user_id == null || r.user_id === me)) mine.set(r.task_id, [...(mine.get(r.task_id) || []), r]);
    const hidden = new Set(calendars.filter((c) => c.hidden).map((c) => c.id));
    const days = widgetDays(open, events.filter((e) => seen(e) && !hidden.has(e.calendar) && !declined(e)), +now);

    const info = {}, dates = {};
    const nameDate = (date) => { if (date && !dates[date]) dates[date] = days.map((d) => relDate(date, d.date)); };
    for (const t of open) {
      const p = shown.get(t.project_id);
      const next = isRepeat(t.repeat) ? days.map((d) => nextAfterDone(t, +now, d.date).due_date || '') : null;
      for (const date of [t.due_date, ...(next || [])]) nameDate(date);
      info[t.id] = { title: t.title || 'Senza titolo', updated: t.updated_at || 0,
        ...(p && { project: p.name, color: p.color }), ...(t.priority && { priority: PRIORITY_COLOR[t.priority] }),
        ...(t.due_date && { due: t.due_date, time: taskTimeLabel(t), late: `${t.due_date}T${t.due_time || '23:59'}` }),
        ...(mine.has(t.id) && { reminders: mine.get(t.id).length }),
        ...(t.parent_id && { parents: ancestors(t, (id) => all.get(id)).map((a) => a.id) }),
        ...(p?.role !== 'read' && { occurrence: widgetOccurrence(t) }), ...(next && { next }) };
    }

    const ids = (list) => list.map((t) => ({ id: t.id }));
    const views = { inbox: { name: INBOX_NAME, items: [] }, today: { name: 'Oggi' }, upcoming: { name: 'Prossimi' } };
    // Un progetto come nell'Elenco: prima i task senza sezione, poi le sezioni; i sottotask sotto il padre.
    const projectItems = (list, projectId) => {
      const own = new Set(list.map((t) => t.id)), kids = new Map();
      for (const t of sortTasks(list, projectId && manual('project:' + projectId) ? 'manual' : 'auto')) {
        const parent = own.has(t.parent_id) ? t.parent_id : null;
        if (!kids.has(parent)) kids.set(parent, []);
        kids.get(parent).push(t);
      }
      const branch = (t, depth) => [{ id: t.id, ...(depth && { depth }) }, ...(kids.get(t.id) || []).flatMap((c) => branch(c, depth + 1))];
      const roots = kids.get(null) || [], active = projectId ? activeSections(sections, projectId) : [];
      const inSection = new Set(active.map((s) => s.id));
      return [...roots.filter((t) => !inSection.has(t.section_id)).flatMap((t) => branch(t, 0)),
        ...active.flatMap((s) => [{ heading: s.name }, ...roots.filter((t) => t.section_id === s.id).flatMap((t) => branch(t, 0))])];
    };
    for (const p of [...shown.values()].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name))) {
      const items = projectItems(open.filter((t) => t.project_id === p.id), p.id);
      if (isInbox(p)) views.inbox.items.push(...items);
      else views['project:' + p.id] = { name: p.name, items };
    }
    views.inbox.items.push(...projectItems(open.filter((t) => !t.project_id)));
    for (const name of uniqueLabels([...all.values()].flatMap((t) => t.labels || [])).sort((a, b) => a.localeCompare(b))) {
      const key = name.toLowerCase();
      views['label:' + key] = { name, items: ids(open.filter((t) => (t.labels || []).some((l) => l.toLowerCase() === key))) };
    }
    const context = { projects: [...shown.values()], sections, me, reminders: (id) => mine.get(id) || [] };
    for (const f of filters.filter(live).sort((a, b) => a.position - b.position)) {
      views['filter:' + f.id] = { name: f.name, days: days.map((d, i) => ids(open.filter(compile(f.query, { ...context, now: i ? parseYmd(d.date) : now }).predicate))) };
    }
    return { version: 1, clean, tasks: info, dates, views,
      days: days.map((d) => ({ date: d.date, items: d.items.map((r) => (r.event ? r : { id: r.id })),
        upcoming: d.items.filter((r) => r.event || all.get(r.id).due_date === d.date).map((r) => (r.event ? r : { id: r.id })) })) };
  }

  // Data e ora nella riga del task dell'app (variante B di T7, #45).
  // tono: «late» in ritardo (rosso), «today» oggi (verde), «tomorrow» domani
  // (arancione), «» altrimenti e per i task fatti. giorno: il giorno che la
  // vista mostra già (Oggi in Oggi, il giorno del gruppo in Prossimi): per un
  // task di quel giorno resta solo l'ora, e senza ora non c'è niente da dire.
  // null se non c'è niente da mostrare.
  function dataRiga(t, { giorno = null, oggi = today(), ora = nowHm() } = {}) {
    if (!t.due_date) return durationLabel(t) ? { testo: durationLabel(t), tono: '', soloOra: false } : null;
    const tono = isLate(t, oggi, ora) ? 'late' : t.status === 'done' ? ''
      : t.due_date === oggi ? 'today' : t.due_date === addDays(oggi, 1) ? 'tomorrow' : '';
    const soloOra = t.due_date === giorno;
    const detail = taskTimeLabel(t) || durationLabel(t);
    const testo = soloOra ? detail : relDate(t.due_date, oggi) + (detail ? ' ' + detail : '');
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
      const list = (v) => uniqueLabels(Array.isArray(v) ? v : [], 10);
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
  function entryPatch(t, r, today, remind = r.remind) {
    const p = {};
    if (r.due === 'none') { p.due_date = null; p.due_time = null; }
    else if (r.due) p.due_date = r.due === 'today' ? today : addDays(today, r.due === 'tomorrow' ? 1 : Number(r.due));
    if (r.priority !== undefined) p.priority = r.priority;
    if (remind) {
      p.remind = remind;
      if (remind === 'none') p.remind_offset = 0;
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
    const p = entryPatch(t, r, today, sectionReminder(section, explicit));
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
  const sectionReminder = (section, explicit) => explicit.includes('remind') ? null : section?.config?.rules?.remind || null;
  // La regola della Sezione sostituisce l'Avviso di serie all'ingresso.
  function newRemind(t, section, now = Date.now()) {
    return sectionReminder(section, []) || defaultRemind(t, now);
  }
  function sectionReminderChanges(rows, type) {
    const current = rows.filter((r) => r.offset_min === 0 && !r.at);
    const keep = current.find((r) => r.type === type);
    return {
      remove: current.filter((r) => r !== keep),
      add: keep || type === 'none' ? [] : [{ type, offset_min: 0 }],
    };
  }
  // Campi scritti davvero da chi crea il task (non vuoti): prevalgono sulle
  // regole della sezione. Lo stato «todo» è quello di partenza, non una scelta.
  const EXPLICIT_FIELDS = ['status', 'due_date', 'due_time', 'priority', 'remind', 'assignees', 'labels'];
  function explicitFields(f) {
    const out = EXPLICIT_FIELDS.filter((k) => f[k] && f[k] !== 'none' && f[k] !== 'todo' && !(Array.isArray(f[k]) && !f[k].length));
    return conOra(out);
  }
  // Una data scelta senza ora vuol dire «senza ora».
  const conOra = (keys) => (keys.includes('due_date') && !keys.includes('due_time') ? [...keys, 'due_time'] : keys);
  // Lo stesso per una modifica: contano tutti i campi cambiati, anche svuotati.
  const changedFields = (patch, others = []) => conOra([...Object.keys(patch), ...others]);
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
      if (r.labels.add.length) out.push('etichetta ' + r.labels.add.map((x) => '%' + x).join(' '));
      if (r.labels.remove.length) out.push('togli ' + r.labels.remove.map((x) => '%' + x).join(' '));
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

  // ── Promemoria personali (#251; ADR 0019) ───────────────────
  // Una riga per avviso, della persona che lo riceve (user_id); created_by è chi l'ha
  // messo. Ha l'anticipo in minuti (offset_min) oppure un istante preciso come ora
  // locale (at), mai tutti e due. L'anticipo segue data e ora del task, l'istante no.
  //   notified_at  l'ora prevista per cui ha già avvisato. Se il task si sposta o il
  //                ricorrente avanza, l'ora prevista cambia e l'avviso torna da dare.
  //   snoozed_to   «Posticipa» (ms: è un istante, come in remindHere). Vale finché
  //                l'ora prevista è quella già avvisata.
  const MAX_REMINDERS = 700; // per persona, sui task da fare
  // Campi che valgono solo insieme: quando avvisa, e che cosa ha già fatto (merge3 in db.js).
  const REMINDER_WHEN = ['offset_min', 'at'], REMINDER_STATE = ['notified_at', 'snoozed_to'];
  const LOCAL_TIME = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d$/;
  const isLocalTime = (v) => typeof v === 'string' && LOCAL_TIME.test(v) && ymd(parseYmd(v.slice(0, 10))) === v.slice(0, 10);
  // L'id di un promemoria nato dai campi vecchi del task si ricava da task e persona,
  // non dal valore: chi converte lo stesso task ottiene la stessa riga.
  const reminderId = (taskId, person) => colPrefix(taskId) + 'r' + person;
  // L'istante (ms) di un anticipo, dalla data e dall'ora del task.
  const offsetAt = (t, r) => computeRemindAt({ due_date: t.due_date, due_time: t.due_time, remind: r.type, remind_offset: r.offset_min });
  // L'ora locale prevista, senza posticipo; null se il task non ha una data.
  function reminderSlot(t, r) {
    if (r.at) return r.at;
    const at = offsetAt(t, r);
    return at == null ? null : stamp(at);
  }
  // Quando deve ancora suonare (ms), o null. Un'ora già passata resta: decide chi avvisa.
  function reminderAt(t, r) {
    if (t.deleted || r.deleted || t.status === 'done') return null;
    const slot = reminderSlot(t, r);
    if (slot === (r.notified_at ?? null)) return r.snoozed_to ?? null;
    // Un anticipo non si rilegge dall'ora locale: nell'ora ripetuta di ottobre ce ne sono due.
    return r.at ? new Date(r.at).getTime() : offsetAt(t, r);
  }
  const reminderFired = (t, r) => ({ notified_at: reminderSlot(t, r), snoozed_to: null });
  const reminderSnoozed = (t, r, until) => ({ notified_at: reminderSlot(t, r), snoozed_to: until });
  // Tolta l'ora (o la data) a un task che l'aveva, i suoi anticipi si eliminano e non
  // tornano rimettendola. Senza ora fin dall'inizio avvisano alle 9:00.
  function lostReminders(prev, next, list) {
    const timed = (t) => !!(t.due_date && t.due_time);
    return timed(prev) && !timed(next) ? list.filter((r) => !r.at) : [];
  }
  // «Posticipa» quando nessuno di quelli che hanno suonato può più aspettare: ne nasce uno a
  // quell'istante, sveglia se lo era uno di loro. Al minuto, arrotondato in su per non avvisare prima.
  const snoozedNew = (rang, until) => ({ type: rang.some((r) => r.type === 'alarm') ? 'alarm' : 'notify', at: stamp(until + 59999) });
  // «Fatto» spegne gli altri avvisi del task, ma non l'istante preciso di un ricorrente.
  const staysAfterDone = (t, list) => isRepeat(t.repeat) && list.some((r) => !!r.at);
  // Quello che conta quando se ne può tenere uno solo: il primo in anticipo o all'ora.
  // Un istante preciso solo se non c'è altro. A parità quello con l'id ricavato: è quello che i
  // campi vecchi mostrano già.
  const derivedId = (r) => r.id === reminderId(r.task_id, r.user_id ?? 0);
  const firstReminder = (list) => [...list].sort((a, b) => !!a.at - !!b.at || (a.at ? cmpStr(a.at, b.at) : b.offset_min - a.offset_min) || derivedId(b) - derivedId(a) || cmpStr(a.id, b.id))[0] || null;
  // Quello che passa al proprietario quando una persona esce: prima fra quelli che devono
  // ancora suonare, anche se adesso il task è chiuso.
  function heirReminder(t, list) {
    const waiting = list.filter((r) => reminderAt({ ...t, status: 'todo', deleted: 0 }, r) != null);
    return firstReminder(waiting.length ? waiting : list);
  }
  const sameReminder = (a, b) => a.type === b.type && (a.at || null) === (b.at || null) && (a.offset_min ?? null) === (b.offset_min ?? null);
  const uniqueReminders = (list) => list.filter((r, i) => list.findIndex((x) => sameReminder(x, r)) === i);

  // I promemoria di un task nuovo, tutti di chi lo crea (me): quelli scritti
  // ([{ type, offset_min } o { type, at }]) più l'Avviso di serie. Chi viene assegnato non
  // riceve niente da solo. Una copia di un task non ne ha di scritti. Il tipo
  // dell'avviso all'ora si può cambiare o passare come «none».
  // Si tolgono solo i doppioni identici: due che cadono insieme suonano una volta sola
  // (reminderAlerts), ma restano due, perché poi possono separarsi.
  const standardReminder = (t, written, now, standard) => standard === undefined ? defaultRemind(t, now)
    : written.some((w) => w.offset_min === 0) ? 'none' : standard;
  function newReminders(t, me, written = [], now = Date.now(), standard) {
    const make = (w) => ({ id: uuid(), task_id: t.id, user_id: me, created_by: me, type: w.type, offset_min: w.at ? null : w.offset_min || 0, at: w.at || null, notified_at: null, snoozed_to: null, deleted: 0 });
    const out = written.map(make);
    const type = standardReminder(t, written, now, standard);
    if (type !== 'none') {
      const r = make({ type, offset_min: 0 });
      // Una prima volta già passata nasce come già avvisata (defaultRemindFields).
      out.push(reminderAt(t, r) <= now && defaultRemind(t, now) !== 'none' ? { ...r, ...reminderFired(t, r) } : r);
    }
    return uniqueReminders(out);
  }
  // L'Avviso di serie di un task che c'è già: nasce solo se nel suo titolo si scrive un'ora
  // (r: quello che ne ha capito parse) e nessuno vi ha un promemoria. Come in creazione, un
  // promemoria scritto per quell'ora prevale sulla regola della Sezione (standard).
  function titleReminders(t, r, existing, me, now = Date.now(), standard) {
    if (!r.due_time || !t.due_time || existing.length) return [];
    return newReminders(t, me, [], now, standard && standardReminder(t, r.reminders, now, standard));
  }
  // Gli avvisi da dare per un task fino a until (ms), dai promemoria di una persona: uno
  // per istante, in ordine. È una sveglia se lo è uno del gruppo. reminders sono le righe
  // da salvare quando l'avviso è dato: tutte quelle del gruppo risultano avvisate.
  function reminderAlerts(t, list, until = Infinity) {
    const groups = new Map();
    for (const r of list) {
      const at = reminderAt(t, r);
      if (at == null || at > until) continue;
      if (!groups.has(at)) groups.set(at, { at, type: 'notify', reminders: [] });
      const g = groups.get(at);
      if (r.type === 'alarm') g.type = 'alarm';
      g.reminders.push({ ...r, ...reminderFired(t, r) });
    }
    return [...groups.values()].sort((a, b) => a.at - b.at);
  }

  // ── Chi non conosce i promemoria personali (ADR 0019) ───────
  // Un'app di prima vede e cambia un solo promemoria, nei campi remind, remind_offset,
  // remind_at e reminded_at del task: di chi guarda, il primo in anticipo o all'ora. Un
  // istante preciso in quei campi non ci sta: non lo vede e non lo tocca.
  const LEGACY_REMIND = ['remind', 'remind_offset', 'remind_at', 'reminded_at'];
  const legacyReminder = (list) => firstReminder(list.filter((r) => !r.at));
  // I quattro campi da mostrarle. t: il task; list: i promemoria di chi guarda.
  function legacyFields(t, list) {
    const r = legacyReminder(list);
    if (!r) return { remind: 'none', remind_offset: 0, remind_at: null, reminded_at: null };
    const f = { remind: r.type, remind_offset: r.offset_min }, due = computeRemindAt({ due_date: t.due_date, due_time: t.due_time, ...f });
    const rang = reminderSlot(t, r) === (r.notified_at ?? null), snoozed = rang ? r.snoozed_to ?? null : null;
    return { ...f, remind_at: snoozed ?? due, reminded_at: rang && snoozed == null ? due : null };
  }
  // Il promemoria che dicono quei campi, con lo stato: la stessa regola della migrazione
  // del server (voce 14 in db.js). null se non ce n'è uno.
  function fromLegacy(t, now = Date.now()) {
    if (!t.remind || t.remind === 'none') return null;
    const r = { type: t.remind, offset_min: Math.max(0, t.remind_offset || 0), at: null };
    const due = computeRemindAt(t), at = t.remind_at ?? null, waiting = at != null && t.reminded_at == null;
    // Diverso dall'ora prevista è un posticipo, o la stessa ora vista da un altro fuso.
    const plain = waiting && !!remindHere(t).local && !(due <= now && at > now);
    return { ...r, notified_at: plain ? null : reminderSlot(t, r), snoozed_to: waiting && !plain ? at : null };
  }
  // Che cosa ha cambiato un'app di prima: il promemoria da scrivere, o null. row: il task
  // come lo manda. bases: le versioni da cui può essere partita; vuoto per un task nuovo.
  // list: i promemoria che la persona ha adesso su quel task. Si cambia solo quello che
  // l'app vedeva, riconosciuto da tipo e anticipo: se intanto non è più quello, un valore
  // nuovo si aggiunge e un «nessuno» non toglie niente. restored: riga di una copia.
  function legacyChange(row, bases, list, restored = false, now = Date.now()) {
    if (!bases.length) return fromLegacy(row, now);
    const key = (r) => `${r.type} ${r.offset_min}`, pair = (t) => (t.remind && t.remind !== 'none' ? `${t.remind} ${t.remind_offset || 0}` : '');
    const want = pair(row), changed = bases.some((b) => pair(b) !== want), other = (c) => bases.some((b) => (b[c] ?? null) !== (row[c] ?? null));
    const cur = bases.map((b) => legacyReminder(list.filter((r) => key(r) === pair(b)))).find(Boolean);
    if (!want) return changed && cur ? { ...cur, deleted: 1 } : null;
    if (!cur) return changed && !list.some((r) => key(r) === want) ? fromLegacy(row, now) : null;
    const next = changed ? { ...cur, type: row.remind, offset_min: row.remind_offset || 0 } : { ...cur }, at = row.remind_at;
    // Un'ora ricalcolata (nell'app basta salvare il task) non è una modifica: conta solo il
    // posticipo, se non è di prima dell'avviso già dato. Una copia riporta anche gli avvisi dati.
    const snoozed = at != null && other('remind_at') && !remindHere(row).local && !(restored && row.reminded_at >= at);
    // Un posticipo rimasto in coda non prende il posto di un avviso più avanti che l'app non
    // conosceva; uno già passato non prende il posto di nessun avviso futuro.
    // Si guarda anche snoozed_to da solo: nel task che l'app manda l'ora può essere quella di prima.
    const wait = reminderAt(row, cur), after = Math.max(at, now), later = (at <= now && wait > after) || (cur.snoozed_to > after && !bases.some((b) => b.remind_at === cur.snoozed_to));
    // Il valore nuovo c'è già in un altro promemoria: due uguali non servono.
    if (changed && !snoozed && list.some((r) => r.id !== cur.id && key(r) === want)) return { ...cur, deleted: 1 };
    if (snoozed) { if (!later && (at > now || wait != null)) Object.assign(next, reminderSnoozed(row, next, at)); }
    else if (row.reminded_at != null && other('reminded_at')) Object.assign(next, reminderFired(row, next));
    return ['type', 'offset_min', ...REMINDER_STATE].some((c) => next[c] !== cur[c]) ? next : null;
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
  // La vista con cui si apre un progetto (projects.view, #106): comune a chi lo
  // vede. Vuota vale Elenco: nessuno l'ha ancora scelta.
  const PROJECT_VIEWS = ['list', 'kanban', 'gantt', 'calendar'];
  const isProjectView = (v) => PROJECT_VIEWS.includes(v);
  const projectView = (p) => (isProjectView(p?.view) ? p.view : 'list');
  // Il + dell'Aggiunta rapida lasciato su un task: il task nuovo diventa suo
  // sottotask, ma un task a L4 non ne riceve (A2, #68). get(id): il task con
  // quell'id (S.task); un orfano vale come principale. Un task fatto può fare
  // da padre, come nel pannello del task. Restituisce l'id del padre o null.
  const padreDelPiu = (t, get) => (t && !t.deleted && level(t, get) < MAX_LEVEL ? t.id : null);

  return { RESPONSES, MAX_ATTENDEES, ATTENDEE_EMAIL, cleanAttendees, attendeesOf, selfOf, declined, isGuest, guestsOf, mergeAttendees, CALENDAR_KEY, calendarService, isMainCalendar, LOCK_FIELDS, eventLock, canMoveTo, isWebUrl, meetingUrl, splitSeries, shiftSeries, findEvents,
    DEFAULT_TIME, EXTERNAL_ID, MAX_QUICK_DURATION, longDuration, durationLabel, endOf, minutesBetween, taskTimeLabel, DURATION_FIELDS, hasDurationFields, settleDuration, durationError, uuid, remindHere, stamp, alarmBody, widgetDays, widgetData, widgetMatches, isLegacyRepeat, upgradeRepeat, everyRule, monthDay, pinned, readRule, cleanRepeat, isWeekdays, canFromDone, canStep, stepOf, repeatChoice, REPEAT_FIELDS, settleRepeat, dropPhrase, moveEventRepeat, repeatError, firstDue, isRepeat, repeatLabel, WEEKDAYS, FREQ, DAYS, DAY_IT, MONTH_IT, MAX_STEP, PRIORITY_LABEL, PRIORITY_COLOR, ymd, parseYmd, addDays, daysBetween, today, nowHm, relDate, isLate, dataRiga, padreDelPiu, GIORNI_B, MESI_B, computeRemindAt, defaultRemind, defaultRemindFields, remindsMe, remindOffset, nextDue, nextAfterDone, childrenAfterDone, isId, uniqueLabels, settleWhen,
    isInbox, projectAllows, INBOX_NAME, INBOX_COLOR, INBOX_LOCKED, PROJECT_VIEWS, isProjectView, projectView, MAX_LEVEL, ancestors, level, descendants, canNest, reopenAncestors, settleProject, treeFixes, repairTree, childIndex, byLevel, explodePatch,
    SECTION_MAX, SECTION_NAME_MAX, sectionName, cleanRules, cleanSectionConfig, sortSections, activeSections, canAddSection, sectionSlot, settleSection, listGroups, sectionEnd, entryPatch, enterSection, newRemind, sectionReminder, sectionReminderChanges, pullTarget, describeRules, explicitFields, changedFields, alignStatus, legacyColOf, isDefaultBoard, sectionsFromBoard, colPrefix, colSectionId, colSectionIds,
    branchDepth, positionAfter, moveTo, outdentPatch, nestPatch, nestTargets, doneList, lineLevels, lineSpot, dropPatch,
    SORT_MODES, ORDER_SCOPES, isViewKey, byAuto, sortTasks, insertIndex, handOrdered, createdFrom, insertSlot, manualOrder, needsPlace, reorderable, viewOrder, sameSiblings, fillPositions,
    applyText, MAX_REMINDERS, REMINDER_WHEN, REMINDER_STATE, isLocalTime, reminderId, reminderSlot, reminderAt, reminderFired, reminderSnoozed, lostReminders, snoozedNew, staysAfterDone, firstReminder, heirReminder, sameReminder, uniqueReminders, standardReminder, newReminders, titleReminders, reminderAlerts, LEGACY_REMIND, legacyFields, fromLegacy, legacyChange,
    eventStarts, eventDays, occursOn, eventSpan, eventReminders, evEnd, nextAlarm, skipList, onceDate, daysLabel, isoDow, DOW_SHORT, OFFSETS, addSkip, alarmOn };
});
