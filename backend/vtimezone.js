// VTIMEZONE del fuso del processo (TZ), per i file iCalendar: con quello una
// serie «alle 9» resta alle 9 anche dopo il cambio dell'ora. Lo usano il
// calendario .ics e CalDAV.
const { TZ } = require('./calsync/common');

const pad = (n) => String(n).padStart(2, '0');
const DOW = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const offset = (ms) => -new Date(ms).getTimezoneOffset();
const off = (min) => `${min < 0 ? '-' : '+'}${pad(Math.floor(Math.abs(min) / 60))}${pad(Math.abs(min) % 60)}`;
// Ora di parete «YYYYMMDDTHHMMSS» di un Date letto in UTC.
const wall = (d) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}00`;

// Cambi dell'ora di un anno: quando (nell'ora di prima), da che scarto a quale.
function changes(year) {
  const out = [], H = 3600000;
  for (let t = Date.UTC(year, 0, 1), end = Date.UTC(year + 1, 0, 1); t < end; t += 24 * H) {
    const from = offset(t), to = offset(t + 24 * H);
    if (from === to) continue;
    let a = t, b = t + 24 * H;
    while (b - a > 60000) { const m = a + Math.floor((b - a) / 120000) * 60000; if (offset(m) === from) a = m; else b = m; }
    out.push({ at: new Date(b + from * 60000), from, to });
  }
  return out;
}
const daysIn = (d) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
// La regola comune a tutti gli anni («ultima domenica di marzo»), o null.
function ruleOf(list) {
  const [f] = list, same = (g) => list.every((c) => g(c) === g(f));
  if (!same((c) => `${c.at.getUTCMonth()} ${c.at.getUTCDay()} ${wall(c.at).slice(8)} ${c.from} ${c.to}`)) return null;
  const last = list.every((c) => c.at.getUTCDate() + 7 > daysIn(c.at)), nth = (c) => Math.ceil(c.at.getUTCDate() / 7);
  if (!last && !same(nth)) return null;
  return { month: f.at.getUTCMonth(), dow: f.at.getUTCDay(), n: last ? -1 : nth(f) };
}
function first1970({ month, dow, n }, at) {
  const d = new Date(Date.UTC(1970, month, 1, at.getUTCHours(), at.getUTCMinutes()));
  d.setUTCDate(1 + ((dow - d.getUTCDay() + 7) % 7) + (n > 0 ? (n - 1) * 7 : 0));
  if (n < 0) while (d.getUTCDate() + 7 <= daysIn(d)) d.setUTCDate(d.getUTCDate() + 7);
  return d;
}

let cache = null;
/** Righe del VTIMEZONE, o null se il fuso è UTC (gli orari si scrivono con la Z). */
function vtimezone(now = new Date()) {
  if (/^(Etc\/)?(UTC|GMT|Zulu|Universal)$/i.test(TZ)) return null;
  const year = now.getFullYear();
  if (cache?.year === year) return cache.lines;
  const part = (c, start, rule) => {
    const kind = c.to > c.from ? 'DAYLIGHT' : 'STANDARD';
    return [`BEGIN:${kind}`, `TZOFFSETFROM:${off(c.from)}`, `TZOFFSETTO:${off(c.to)}`, `DTSTART:${wall(start)}`,
      ...(rule ? [`RRULE:FREQ=YEARLY;BYMONTH=${rule.month + 1};BYDAY=${rule.n}${DOW[rule.dow]}`] : []), `END:${kind}`];
  };
  const years = Array.from({ length: 12 }, (_, i) => changes(year - 1 + i));
  const count = years[1].length;
  const rules = count && years.every((y) => y.length === count) ? years[1].map((_, i) => ruleOf(years.map((y) => y[i]))) : [];
  let body;
  if (years.every((y) => !y.length)) { const o = offset(now.getTime()); body = part({ from: o, to: o }, new Date(0), null); }
  else if (rules.length && rules.every(Boolean)) body = years[1].flatMap((c, i) => part(c, first1970(rules[i], c.at), rules[i]));
  else {
    // Senza una regola annuale (es. il Marocco) si elencano i cambi, uno per uno.
    const all = years.flat(), before = all[0].from;
    body = [...part({ from: before, to: before }, new Date(0), null), ...all.flatMap((c) => part(c, c.at, null))];
  }
  cache = { year, lines: ['BEGIN:VTIMEZONE', `TZID:${TZ}`, ...body, 'END:VTIMEZONE'] };
  return cache.lines;
}
module.exports = { vtimezone };
