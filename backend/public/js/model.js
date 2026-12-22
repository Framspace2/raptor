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

  // Sottotask quando si segna fatto il task padre: se si chiude, si chiudono
  // anche loro; se è ricorrente e passa alla prossima volta, ripartono da fare.
  function childrenAfterDone(parent, children, now = Date.now()) {
    const again = isRepeat(parent.repeat);
    return children
      .filter((c) => (again ? c.status === 'done' : c.status !== 'done'))
      .map((c) => (again ? { id: c.id, status: 'todo', completed_at: null } : { id: c.id, status: 'done', completed_at: now }));
  }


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
  // Il + dell'Aggiunta rapida lasciato su un task: il task nuovo diventa suo
  // sottotask, ma un sottotask non ne riceve (un solo livello finché A2, #68,
  // non decide i livelli). padre: il padre di t come lo vede l'app (S.parent,
  // null se cancellato o assente), così un orfano vale come principale.
  // Un task fatto può fare da padre, come nel pannello del task.
  // Restituisce l'id del padre o null.
  const padreDelPiu = (t, padre) => (t && !t.deleted && !padre ? t.id : null);

  return { DEFAULT_TIME, EXTERNAL_ID, uuid, remindHere, stamp, alarmBody, widgetDays, parseEvery, isRepeat, repeatLabel, PRIORITY_LABEL, PRIORITY_COLOR, ymd, parseYmd, addDays, today, nowHm, relDate, isLate, dataRiga, padreDelPiu, GIORNI_B, MESI_B, computeRemindAt, nextDue, nextAfterDone, childrenAfterDone,
    eventStarts, eventDays, occursOn, eventSpan, eventReminders, evEnd, nextAlarm, skipList, onceDate, daysLabel, isoDow, DOW_SHORT, REPEAT_LABEL, OFFSETS };
});
