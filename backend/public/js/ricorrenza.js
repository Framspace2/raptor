// Le ricorrenze scritte a parole: «ogni lunedì e giovedì», «ogni! 4 settimane»,
// «ogni 15 del mese fino a marzo» → la regola da salvare (C3, #73). La frase
// deve essere riconosciuta per intero: altrimenti null, mai una parte.
// Condiviso da browser, app Android e test (Node). Le regole stanno in model.js.
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const m = factory(node ? require('./model.js') : root.RaptorModel);
  if (node) module.exports = m;
  else root.RaptorRicorrenza = m;
})(typeof self !== 'undefined' ? self : this, function (M) {
  const fold = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’`]/g, "'").replace(/[º°ª]/g, '').replace(/\s+/g, ' ').trim();
  const GIORNI = ['lunedi', 'martedi', 'mercoledi', 'giovedi', 'venerdi', 'sabat[oi]', 'domenic(?:a|he)'];
  // Abbreviati: «mar» è marzo, per martedì c'è «mart» (D5, #114).
  const AB = ['lun', 'mart', 'mer', 'giov?', 'ven', 'sab', 'dom'];
  const DOW = `(?:${GIORNI.join('|')}|(?:${AB.join('|')})\\b\\.?)`;
  const dow = (w) => ['lu', 'ma', 'me', 'gi', 've', 'sa', 'do'].indexOf(w.slice(0, 2));
  const MESE = `(?:${M.MONTH_IT.join('|')}|(?:gen|feb|mar|apr|mag|giu|lug|ago|sett?|ott|nov|dic)\\b\\.?)`;
  const month = (w) => M.MONTH_IT.findIndex((m) => m.startsWith(w.slice(0, 3))) + 1;
  const NUMERI = ['', 'un', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici'];
  const NUM = `(?:\\d{1,3}|${NUMERI.slice(2).join('|')})`;
  const num = (w) => (/^\d+$/.test(w) ? Number(w) : NUMERI.indexOf(w));
  const ORD = { primo: 1, prima: 1, secondo: 2, seconda: 2, terzo: 3, terza: 3, quarto: 4, quarta: 4, ultimo: -1, ultima: -1, 1: 1, 2: 2, 3: 3, 4: 4 };
  const ORDINALE = '(?:prim[oa]|second[oa]|terz[oa]|quart[oa]|ultim[oa]|[1-4])';
  const ART = "(?:(?:il|la|lo) |l'\\s?)?";
  const UNIT = { giorn: 'day', settiman: 'week', mes: 'month', ann: 'year' };
  const unitOf = (w) => UNIT[Object.keys(UNIT).find((k) => w.startsWith(k))];
  const full = (src, s) => new RegExp(`^(?:${src})$`).exec(s);

  const valid = (y, m, d) => { const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`; return d >= 1 && M.ymd(new Date(y, m - 1, d)) === s ? s : null; };
  const lastOf = (y, m) => new Date(y, m, 0).getDate();
  // Una data a parole, la prima che non viene prima di from. end: «marzo» vale
  // l'ultimo giorno invece del primo. near: mese e anno di «dal 20» in «dal 20 al 31 dicembre».
  function dateOf(s, from, { end = false, today = from } = {}) {
    const y = Number(from.slice(0, 4));
    if (s === 'oggi') return today;
    if (s === 'domani') return M.addDays(today, 1);
    if (s === 'dopodomani') return M.addDays(today, 2);
    const next = (make) => [make(y), make(y + 1), make(y + 2), make(y + 3), make(y + 4)].find((x) => x && x >= from) || null;
    let m = full('(\\d{4})-(\\d{2})-(\\d{2})', s);
    if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
    const year = (v) => (v.length === 2 ? 2000 + Number(v) : Number(v));
    if ((m = full('(\\d{1,2})[/.-](\\d{1,2})(?:[/.-](\\d{4}|\\d{2}))?', s))) return m[3] ? valid(year(m[3]), Number(m[2]), Number(m[1])) : next((v) => valid(v, Number(m[2]), Number(m[1])));
    if ((m = full(`(\\d{1,2}|primo) (${MESE})(?: (\\d{4}))?`, s))) { const d = m[1] === 'primo' ? 1 : Number(m[1]), k = month(m[2]); return m[3] ? valid(Number(m[3]), k, d) : next((v) => valid(v, k, d)); }
    if ((m = full(`(${MESE})(?: (\\d{4}))?`, s))) { const k = month(m[1]), at = (v) => valid(v, k, end ? lastOf(v, k) : 1); return m[2] ? at(Number(m[2])) : next(at); }
    if ((m = full(DOW, s))) for (let i = 0, d = from; i < 7; i++, d = M.addDays(d, 1)) if ((M.parseYmd(d).getDay() + 6) % 7 === dow(s)) return d;
    return null;
  }

  // «lunedì e giovedì», «lun, mer e ven», «lunedì, il giovedì» → [0, 3]
  function dayList(s) {
    const l = s.split(/\s*,\s*(?:e )?|\s+e\s+/).map((x) => full(`${ART}(${DOW})`, x.trim()));
    return l.every(Boolean) ? [...new Set(l.map((m) => dow(m[1])))].sort() : null;
  }
  // «lun-ven», «dal venerdì al lunedì»: tutti i giorni in mezzo.
  function daySpan(a, b) {
    const first = dow(a), length = (dow(b) - first + 7) % 7 + 1;
    return Array.from({ length }, (_, i) => (first + i) % 7);
  }
  const weekly = (days, n = 1) => `FREQ=WEEKLY${n > 1 ? `;INTERVAL=${n}` : ''};BYDAY=${days.map((i) => M.DAYS[i]).join(',')}`;
  const monthly = (n) => `FREQ=MONTHLY${n > 1 ? `;INTERVAL=${n}` : ''};`;
  const yearly = (n, m) => `FREQ=YEARLY${n > 1 ? `;INTERVAL=${n}` : ''};BYMONTH=${m};`;
  const yearDay = (n, m, d) => (d < 1 || d > lastOf(2024, m) ? null : yearly(n, m) + (m === 2 && d === 29 ? 'BYMONTHDAY=-1' : `BYMONTHDAY=${d}`));
  const nth = (ord, day) => `BYDAY=${ORD[ord]}${M.DAYS[dow(day)]}`;

  // I giorni dentro un mese: «15», «ultimo giorno», «terzo mercoledì».
  function inMonth(n, s) {
    let m;
    if ((m = full(`${ART}(?:giorno )?(\\d{1,2}|primo(?: giorno)?)`, s))) { const d = m[1].startsWith('primo') ? 1 : Number(m[1]); return d >= 1 && d <= 31 ? monthly(n) + M.monthDay(d) : null; }
    if (full("(?:(?:l'\\s?)?ultimo giorno|(?:a |alla |la )?fine)", s)) return monthly(n) + 'BYMONTHDAY=-1';
    if ((m = full(`${ART}(${ORDINALE}) (${DOW})`, s))) return monthly(n) + nth(m[1], m[2]);
    return null;
  }
  // …e dentro un anno: «15 gennaio», «primo lunedì di gennaio», «gennaio».
  function inYear(n, s) {
    let m;
    if ((m = full(`${ART}(\\d{1,2}|primo) (?:di )?(${MESE})`, s))) return yearDay(n, month(m[2]), m[1] === 'primo' ? 1 : Number(m[1]));
    if ((m = full(`${ART}(${ORDINALE}) (${DOW}) di (${MESE})`, s))) return yearly(n, month(m[3])) + nth(m[1], m[2]);
    // Il mese da solo si scrive intero: «ogni mar» resta testo (D5).
    return (m = full(`(?:a )?(${M.MONTH_IT.join('|')})`, s)) ? yearDay(n, month(m[1]), 1) : null;
  }

  // La parte dopo «ogni»: { repeat, step }.
  function core(s) {
    const rule = (repeat, step = null) => (repeat ? { repeat, step } : null);
    let m, days;
    if (full('giorn[oi] ferial[ei]', s)) return rule(M.WEEKDAYS);
    if ((m = full(`(${NUM}) giorni feriali`, s))) return num(m[1]) > 0 ? rule(M.WEEKDAYS, num(m[1]) > 1 ? num(m[1]) : null) : null;
    if (full('(?:fine settimana|weekend|week-end)', s)) return rule('FREQ=WEEKLY;BYDAY=SA');
    if ((m = full(`(?:(${NUM}) )?(giorn[oi]|settiman[ae]|mes[ei]|ann[oi])(?: (.+))?`, s))) {
      const n = m[1] ? num(m[1]) : 1, unit = unitOf(m[2]), rest = m[3];
      if (!(n > 0)) return null;
      if (!rest) return rule(M.everyRule(n, unit)); // senza un giorno scritto la serie segue la data
      if (unit === 'week') return (days = dayList(rest.replace(/^di /, ''))) ? rule(weekly(days, n)) : null;
      return unit === 'month' ? rule(inMonth(n, rest)) : unit === 'year' ? rule(inYear(n, rest)) : null;
    }
    if ((days = dayList(s))) return rule(weekly(days));
    if ((m = full(`(${DOW}) ?- ?(${DOW})`, s))) return rule(weekly(daySpan(m[1], m[2])));
    if ((m = full(`(${NUM}) (${DOW})`, s)) && num(m[1]) > 0) return rule(weekly([dow(m[2])], num(m[1])));
    if ((m = full('(.+?) (?:del|di ogni) mese', s))) return rule(inMonth(1, m[1]));
    if ((m = full('([12]?\\d|3[01])', s)) && Number(m[1])) return rule(inMonth(1, m[1])); // «ogni 31»
    if (full('(?:fine mese|ultimo giorno)', s)) return rule(inMonth(1, 'ultimo giorno'));
    if ((m = full(`(${ORDINALE.replace('|[1-4]', '')}) (${DOW})`, s))) return rule(inMonth(1, s));
    return rule(inYear(1, s));
  }

  function after(date, n, unit) {
    if (unit === 'day' || unit === 'week') return M.addDays(date, unit === 'week' ? 7 * n : n);
    const d = M.parseYmd(date), months = unit === 'month' ? n : 12 * n, last = lastOf(d.getFullYear(), d.getMonth() + 1 + months);
    return M.ymd(new Date(d.getFullYear(), d.getMonth() + months, Math.min(d.getDate(), last)));
  }

  // «… a partire dal 20/12», «… fino a marzo», «… dal 20 al 31 dicembre».
  function bounds(s, today) {
    // «… per 2 settimane»: la fine si conta dall'inizio della serie.
    const span = full(`(.+?) per (${NUM}|un[oa]?) (giorn[oi]|settiman[ae]|mes[ei]|ann[oi])`, s);
    if (span) {
      if (num(span[2]) === 0) return null;
      const b = bounds(span[1], today);
      return b && !b.end ? { ...b, end: after(b.start || today, /^un/.test(span[2]) ? 1 : num(span[2]), unitOf(span[3])) } : null;
    }
    const D = '([^ ](?:.*?[^ ])?)', AL = "(?:al |all'|alla |a |ad )", DAL = "(?:dal |dall'|da |dalla )";
    let m;
    if ((m = full(`(.+?) (?:a partire )?${DAL}${D} (?:fino )?${AL}${D}`, s))) {
      // «dal 20 al 31 dicembre», oppure «dal 20 al 5 gennaio» con inizio a dicembre.
      const tail = /^\d{1,2}$/.test(m[2]) && full(`(\\d{1,2}) (${MESE})(?: (\\d{4}))?`, m[3]);
      let startText = m[2];
      if (tail) {
        const previous = Number(m[2]) > Number(tail[1]), k = month(tail[2]);
        const startMonth = previous ? (k + 10) % 12 : k - 1;
        const startYear = tail[3] && Number(tail[3]) - (previous && k === 1 ? 1 : 0);
        startText = `${m[2]} ${M.MONTH_IT[startMonth]}${startYear ? ' ' + startYear : ''}`;
      }
      const start = dateOf(startText, today), end = start && dateOf(m[3], start, { end: true, today });
      if (start && end) return { head: m[1], start, end };
    }
    if ((m = full(`(.+?) fino ${AL}${D}`, s))) { const end = dateOf(m[2], today, { end: true }); return end && { head: m[1], end }; }
    if ((m = full(`(.+?) (?:a partire )?${DAL}${D}`, s))) { const start = dateOf(m[2], today); return start && { head: m[1], start }; }
    return { head: s };
  }

  // La frase intera → { repeat, repeat_from, repeat_step, repeat_text, date },
  // con date la prima volta da today in poi; null se non è una ricorrenza che
  // Raptor conosce.
  function read(text, today = M.today()) {
    const s = fold(text);
    const RANGE = `(?:ogni (?:giorno|settimana) )?(?:(?:dal|da) )?(${DOW})(?: al? |\\s?-\\s?)(${DOW})`;
    const range = full(RANGE, s);
    const make = (b, parts, done = false) => {
      if (!parts) return null;
      const repeat = M.cleanRepeat(parts.repeat + (b.end ? `;UNTIL=${b.end.replace(/-/g, '')}` : ''));
      if (!repeat || repeat === 'none' || (done && !M.canFromDone(repeat))) return null;
      const date = M.firstDue(b.start || today, repeat, parts.step || 1);
      return date && { repeat, repeat_from: done ? 'completion' : null, repeat_step: parts.step, repeat_text: String(text).trim().slice(0, 200), date };
    };
    if (range) {
      return make({}, { repeat: weekly(daySpan(range[1], range[2])), step: null });
    }
    if (full('(?:(?:nei|tutti i) )?giorni feriali', s)) return make({}, { repeat: M.WEEKDAYS, step: null });
    // «per 2 settimane» da solo è «ogni giorno per 2 settimane».
    const b = bounds(full(`per (?:${NUM}|un[oa]?) (?:giorn[oi]|settiman[ae]|mes[ei]|ann[oi])`, s) ? 'ogni giorno ' + s : s, today);
    if (!b) return null;
    let m;
    if (b.end && (m = full(RANGE, b.head))) return make(b, { repeat: weekly(daySpan(m[1], m[2])), step: null });
    // «ogni!»: solo intervalli; contano dal giorno della spunta, quindi niente giorno scritto.
    if ((m = full('ogni ?! ?(.+)', b.head))) {
      if ((m = full(`(?:(${NUM}) )?(giorn[oi]|settiman[ae]|mes[ei]|ann[oi])( ferial[ei])?`, m[1]))) {
        const n = m[1] ? num(m[1]) : 1;
        if (n < 1) return null;
        return make(b, m[3] ? (unitOf(m[2]) === 'day' ? { repeat: M.WEEKDAYS, step: n > 1 ? n : null } : null) : { repeat: M.everyRule(n, unitOf(m[2])), step: null }, true);
      }
      return null;
    }
    if ((m = full('ogni (.+)', b.head))) return make(b, core(m[1]));
    if ((m = full('(?:nei|tutti i) (giorni feriali)', b.head))) return make(b, core(m[1]));
    if (full('giorni feriali', b.head)) return make(b, core(b.head));
    if ((m = full('(?:tutti (?:i|gli)|tutte le) (giorni|settimane|mesi|anni)', b.head))) return make(b, core(m[1]));
    if ((m = full('(giornalmente|quotidianamente|settimanalmente|mensilmente|annualmente)', b.head))) return make(b, core({ g: 'giorno', q: 'giorno', s: 'settimana', m: 'mese', a: 'anno' }[m[1][0]]));
    // «il 15 di ogni mese», «l'ultimo giorno di ogni mese», «il primo lunedì di ogni 2 mesi».
    if ((m = full(`(?:(?:tutti i|tutte le) )?(.+) di ogni (?:(${NUM}) )?mes[ei]`, b.head))) {
      const n = m[2] ? num(m[2]) : 1;
      return make(b, n > 0 && { repeat: inMonth(n, m[1]) || '', step: null });
    }
    // «il lunedì», «tutti i martedì e i giovedì».
    if ((m = full('(?:il|la|tutti i|tutte le) (.+)', b.head))) {
      const days = dayList(m[1].replace(/(^|, | e )(?:i|le) /g, '$1'));
      if (days) return make(b, { repeat: weekly(days), step: null });
    }
    return null;
  }

  return { read };
});
