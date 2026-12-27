// Aiuti condivisi dai connettori: ore locali, ripetizioni RRULE ↔ Raptor.
// Le date di Raptor sono locali (YYYY-MM-DD, HH:MM) nel fuso TZ del server.
const M = require('../public/js/model.js');

// Finestra sincronizzata: da un mese fa a poco più di un anno avanti.
const PAST_DAYS = 30, FUTURE_DAYS = 400;
const TZ = process.env.TZ || 'Europe/Rome';
const pad = (n) => String(n).padStart(2, '0');
const localParts = (ms) => { const d = new Date(ms); return { date: M.ymd(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` }; };
const localStamp = (ms) => { const p = localParts(ms); return `${p.date}T${p.time}:00`; };
const localMs = (date, time = '00:00') => { const d = M.parseYmd(date); const [h, m] = time.split(':').map(Number); d.setHours(h, m, 0, 0); return d.getTime(); };

// ── Testo iCalendar (link .ics e CalDAV) ─────────────────────
const icalText = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r\n?|\n/g, '\\n');
const icalDay = (date) => date.replace(/-/g, '');
const icalUtc = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// Ora locale di un istante, senza Z: vale con il TZID accanto.
const icalLocal = (ms) => { const d = new Date(ms); return `${icalDay(M.ymd(d))}T${d.toTimeString().slice(0, 8).replace(/:/g, '')}`; };
// Righe lunghe più di 75 byte: si spezzano (RFC 5545), mai a metà di un carattere.
function icalFold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

// Inizio e fine in ms locali di un evento di Raptor (la prima volta).
function span(e) {
  if (e.start_time) return M.eventSpan(e, e.start_date);
  return { start: localMs(e.start_date), end: localMs(M.addDays(M.evEnd(e), 1)) };
}

// Campi di un evento (orari da ms): tutto il giorno se allDay.
function fieldsFromSpan(startMs, endMs, allDay) {
  if (allDay) {
    const sd = localParts(startMs).date;
    const last = M.addDays(localParts(endMs).date, -1);
    return { start_date: sd, start_time: null, end_date: last > sd ? last : null, end_time: null };
  }
  const a = localParts(startMs), b = localParts(Math.max(endMs, startMs));
  return { start_date: a.date, start_time: a.time, end_date: b.date !== a.date ? b.date : null, end_time: b.time };
}

// ── Ripetizioni ──────────────────────────────────────────────
// La stessa serie si scrive in più modi («ogni 2 settimane» o «ogni 2 settimane
// il venerdì», se parte di venerdì). Questa è la forma con i giorni scritti:
// si manda fuori così, e così si confrontano due regole. date: l'inizio.
function explicit(rule, date) {
  if (!rule) return null;
  const { n, freq } = rule, iv = n > 1 ? `;INTERVAL=${n}` : '', d = M.parseYmd(date);
  if (rule.plain && freq === 'WEEKLY') return `FREQ=WEEKLY${iv};BYDAY=${M.DAYS[M.isoDow(d) - 1]}`;
  if (rule.plain && freq === 'MONTHLY') return `FREQ=MONTHLY${iv};${M.monthDay(d.getDate())}`;
  if (rule.plain && freq === 'YEARLY') return `FREQ=YEARLY${iv};BYMONTH=${d.getMonth() + 1};BYMONTHDAY=${d.getMonth() === 1 && d.getDate() === 29 ? -1 : d.getDate()}`;
  if (freq === 'DAILY' && rule.days.length) return rule.body.replace('FREQ=DAILY', 'FREQ=WEEKLY');
  return rule.body;
}
// Il giorno 31 (o l'ultimo) e «l'ultimo del mese» sono le stesse date.
const seriesKey = (repeat, date) => {
  const rule = M.readRule(M.upgradeRepeat(repeat, date));
  return rule && explicit(rule, date).replace('BYMONTHDAY=28,29,30,31;BYSETPOS=-1', 'BYMONTHDAY=-1') + (rule.until ? `;UNTIL=${rule.until}` : '');
};
const sameSeries = (a, b, date) => !!seriesKey(a, date) && seriesKey(a, date) === seriesKey(b, date);

// La regola da scrivere fuori, letta (body con i giorni scritti, until), o null
// se nessun calendario la sa esprimere: un giorno feriale ogni N (C6, #110), e
// una serie che parte in un giorno fuori dalla sua regola, che la RFC 5545
// (§3.8.5.3) lascia indefinita. Per quest'ultima vedi outward.
function ruleFor(e) {
  const rule = M.readRule(M.upgradeRepeat(e.repeat, e.start_date));
  if (!rule || M.stepOf({ ...e, repeat: rule.text }) > 1 || M.firstDue(e.start_date, rule.text) !== e.start_date) return null;
  return M.readRule(explicit(rule, e.start_date) + (rule.until ? `;UNTIL=${rule.until.replace(/-/g, '')}` : ''));
}
// L'evento come si manda fuori. In Raptor l'inizio è sempre una volta, anche
// fuori dalla regola («giorni feriali» da sabato); là la serie parte dalla prima
// data della regola, e il primo giorno manca. null se non si sa scrivere.
function outward(e) {
  if (!M.isRepeat(e.repeat) || ruleFor(e)) return e;
  if (M.stepOf(e) > 1) return null;
  const first = M.eventStarts({ ...e, skip: null }, e.start_date, '9999-12-31', 2)[1];
  return first ? moveTo({ ...e, skip: String(e.skip || '').split(',').filter((d) => d >= first).join(',') || null }, first) : null;
}
// Lo stesso evento, con la stessa durata, da un altro giorno.
function moveTo(e, start_date) {
  const days = M.daysBetween(e.start_date, M.evEnd(e));
  return { ...e, start_date, end_date: days ? M.addDays(start_date, days) : null };
}
// Ripetizione di Raptor → RRULE (senza «RRULE:»), null se non si ripete o non
// si sa scrivere. Con un'ora la fine è un istante in UTC: l'ultimo del giorno.
function rruleOf(e) {
  const rule = ruleFor(e);
  if (!rule) return null;
  if (!rule.until) return rule.body;
  return `${rule.body};UNTIL=${e.start_time ? icalUtc(localMs(M.addDays(rule.until, 1)) - 1000) : icalDay(rule.until)}`;
}

// RRULE → ripetizione di Raptor, o null se Raptor non sa calcolare proprio
// quelle date (COUNT, «il 31» che salta i mesi corti, più regole insieme…): in
// quel caso le volte arrivano una per una. f: i campi dell'evento già letti.
// known: le regole con cui la serie è già abbinata. Le versioni di prima
// scrivevano e leggevano «il 31» come BYMONTHDAY=31, e mandavano anche un inizio
// fuori dalla regola: quelle serie restano serie.
function repeatFromRRule(rule, f, known = []) {
  if (!rule) return null;
  const { start_date: start, start_time: at = null } = f;
  const r = {};
  for (const part of String(rule).replace(/^RRULE:/i, '').split(';')) {
    const [k, v] = part.split('=');
    if (k) r[k.toUpperCase()] = (v || '').toUpperCase();
  }
  const d = M.parseYmd(start), n = Number(r.INTERVAL || 1), days = r.BYDAY ? r.BYDAY.split(',') : [];
  if (r.UNTIL) {
    r.UNTIL = untilDay(r.UNTIL, at);
    if (!r.UNTIL) return null;
  }
  // La settimana che comincia di domenica conta solo se la domenica è fra più giorni.
  if (r.WKST === 'SU' && (days.length < 2 || !days.includes('SU'))) delete r.WKST;
  if (/^([1-4]|-1)$/.test(r.BYSETPOS || '') && days.length === 1 && /^[A-Z]{2}$/.test(days[0]) && ['MONTHLY', 'YEARLY'].includes(r.FREQ)) {
    r.BYDAY = r.BYSETPOS + days[0]; delete r.BYSETPOS;
  }
  if (r.FREQ === 'YEARLY' && r.BYMONTH && !r.BYDAY && !r.BYMONTHDAY) r.BYMONTHDAY = String(d.getDate());
  const text = Object.entries(r).map(([k, v]) => `${k}=${v}`).join(';');
  const until = r.UNTIL ? `;UNTIL=${r.UNTIL}` : '';
  // Un giorno che certi mesi non hanno: fuori quei mesi si saltano, in Raptor no.
  const unit = { MONTHLY: 'month', YEARLY: 'year' }[r.FREQ];
  const short = !r.BYDAY && !r.BYSETPOS && Number(r.BYMONTHDAY || d.getDate()) === d.getDate()
    && (unit === 'month' ? d.getDate() > 28 && !r.BYMONTH : unit === 'year' && d.getMonth() === 1 && d.getDate() === 29);
  if (short) {
    const old = M.readRule(M.everyRule(n, unit, start) + until)?.text;
    return (old && known.find((k) => sameSeries(k, old, start))) || null;
  }
  const got = M.readRule(text);
  if (!got) return null;
  if (M.firstDue(start, got.text) !== start) return known.find((k) => sameSeries(k, got.text, start)) || null;
  const every = M.everyRule(got.n, M.FREQ[got.freq], start) + until;
  return sameSeries(every, got.text, start) ? every : got.text;
}
// UNTIL → ultimo giorno buono (YYYYMMDD), o null se non è del tipo dell'inizio
// (RFC 5545): che cosa voglia dire lì lo decide il servizio.
function untilDay(until, at) {
  if (!at) return /^\d{8}$/.test(until) ? until : null;
  const m = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(until);
  if (!m) return null;
  const ms = Date.UTC(m[1], m[2] - 1, m[3], m[4], m[5], m[6]), day = localParts(ms).date;
  return (localMs(day, at) <= ms ? day : M.addDays(day, -1)).replace(/-/g, '');
}

// Un fuso in cui una serie non si può leggere con le ore di qua: l'ora legale
// cambia in altri giorni (New York, UTC), o a quell'ora là è un altro giorno.
// Londra e Atene cambiano insieme a Roma: vanno bene. Un nome che non si conosce
// («W. Europe Standard Time») vale come il fuso del server. ms: l'inizio.
const clocks = new Map();
function otherClock(tz, ms) {
  if (!tz || tz === TZ || tz === 'floating') return false;
  if (!clocks.has(tz)) {
    let gap = 0; // differenza con le ore di qua, o null se cambia
    try {
      const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
      const at = (t) => {
        const p = Object.fromEntries(fmt.formatToParts(t).map((x) => [x.type, Number(x.value)])), d = new Date(t);
        return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
      };
      const from = Date.now();
      gap = at(from);
      for (let i = 1; i < 105 && gap !== null; i++) if (at(from + i * 7 * 86400000) !== gap) gap = null;
    } catch {}
    clocks.set(tz, gap);
  }
  const gap = clocks.get(tz), d = new Date(ms);
  if (gap === null) return true;
  const there = d.getHours() * 60 + d.getMinutes() + gap / 60000;
  return there < 0 || there >= 1440;
}

// Gli indirizzi che l'abbinamento sapeva invitati («a@x.it,b@x.it?», vedi people nel
// motore). Chi là non è fra questi l'ha aggiunto qualcun altro, o supera il massimo
// di Raptor: non lo si toglie.
const invited = (list) => new Set(String(list || '').split(',').filter(Boolean).map((x) => x.replace(/\?$/, '')));

// Colore di un calendario esterno (#rrggbb, anche con la trasparenza in fondo), o null.
const hexColor = (v) => (/^#[0-9a-f]{6}/i.exec(String(v || '').trim()) || [null])[0]?.toLowerCase() ?? null;

class HttpError extends Error {
  constructor(status, message, code) { super(message); this.status = status; this.code = code; }
}

module.exports = { icalText, icalDay, icalUtc, icalLocal, icalFold, PAST_DAYS, FUTURE_DAYS, TZ, pad, localStamp, localMs, span, fieldsFromSpan, seriesKey, sameSeries, ruleFor, outward, moveTo, rruleOf, repeatFromRRule, otherClock, invited, hexColor, HttpError };
