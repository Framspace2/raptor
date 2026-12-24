// Calendario in sola lettura (iCalendar) per Outlook, Google e telefono:
// ogni utente può creare un link segreto /cal/<codice>.ics da aggiungere come
// "calendario da Internet". Contiene i task aperti con una data e gli eventi.
const M = require('./public/js/model.js');
const { TZ } = require('./calsync/common');
const { vtimezone } = require('./vtimezone');

const esc = (s) => String(s || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const stamp = (ms) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const day = (s) => s.replace(/-/g, '');
// Ora locale di un istante, senza Z: vale con il TZID accanto.
const local = (ms) => { const d = new Date(ms); return `${day(M.ymd(d))}T${d.toTimeString().slice(0, 8).replace(/:/g, '')}`; };

// Righe lunghe più di 75 byte: si spezzano (RFC 5545).
function fold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > (out.length ? 74 : 75)) { out.push(cur); cur = ''; }
    cur += ch;
  }
  out.push(cur);
  return out.join('\r\n ');
}

// Con un passo dei giorni feriali (repeat_step) la RRULE non basta: si elencano
// le volte (RDATE) per un anno e mezzo (C6, #110). Un anno coprirebbe appena la
// vista annuale degli altri calendari; chi è iscritto rilegge comunque il file.
const RDATE_DAYS = 550;
// Righe della ricorrenza di row, che parte da start (YYYY-MM-DD). at(date): il
// valore di una volta nel formato dell'inizio; kind: ';VALUE=DATE', ';TZID=…' o ''.
function rules(row, start, at, kind) {
  const repeat = M.upgradeRepeat(row.repeat, start), rule = M.readRule(repeat) && M.pinned(M.readRule(repeat), start), step = M.stepOf({ ...row, repeat });
  if (!rule) return [];
  const out = [];
  if (step > 1) {
    const limit = M.addDays(start > M.today() ? start : M.today(), RDATE_DAYS), list = [];
    for (let d = M.nextDue(start, repeat, step); d && d <= limit; d = M.nextDue(d, repeat, step)) list.push(at(d));
    if (list.length) out.push(`RDATE${kind}:${list.join(',')}`);
  } else {
    // Con un'ora d'inizio la fine dev'essere un istante in UTC (RFC 5545): l'ultimo del giorno.
    out.push('RRULE:' + rule.body + (rule.until ? `;UNTIL=${kind === ';VALUE=DATE' ? day(rule.until) : stamp(M.parseYmd(M.addDays(rule.until, 1)).getTime() - 1000)}` : ''));
  }
  if (row.repeat_from === 'completion') out.push('X-RAPTOR-REPEAT-FROM:COMPLETION');
  return out;
}

function build(tasks, projects, { name = 'Raptor', now = Date.now(), events = [] } = {}) {
  const proj = new Map(projects.map((p) => [p.id, p]));
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//ranzaWARE//Raptor//IT', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, 'X-PUBLISHED-TTL:PT15M', 'REFRESH-INTERVAL;VALUE=DURATION:PT15M'];
  // Una ricorrenza con l'ora si scrive nel fuso del server: in UTC si
  // sposterebbe di un'ora con l'ora legale. Le volte singole restano in UTC.
  const tz = vtimezone();
  if (tz && [...tasks, ...events].some((x) => M.isRepeat(x.repeat) && (x.due_time || x.start_time))) L.push(...tz);
  const clock = (repeats) => (tz && repeats ? { kind: `;TZID=${TZ}`, at: local } : { kind: '', at: stamp });
  for (const t of tasks) {
    if (t.deleted || t.status === 'done' || !t.due_date) continue;
    const p = proj.get(t.project_id);
    L.push('BEGIN:VEVENT', `UID:${t.id}@raptor`, `DTSTAMP:${stamp(t.updated_at || now)}`);
    const time = clock(M.isRepeat(t.repeat));
    const { duration, duration_unit } = M.settleDuration(t);
    if (t.due_time) {
      const [y, mo, d] = t.due_date.split('-').map(Number);
      const [h, mi] = t.due_time.split(':').map(Number);
      const start = new Date(y, mo - 1, d, h, mi).getTime();
      const minutes = duration ? duration * (duration_unit === 'day' ? 1440 : 1) : 30;
      const end = Math.min(start + minutes * 60000, Date.UTC(9999, 11, 31, 23, 59, 59), new Date(9999, 11, 31, 23, 59, 59).getTime());
      L.push(`DTSTART${time.kind}:${time.at(start)}`, `DTEND${time.kind}:${time.at(end)}`);
    } else {
      // Con una data di inizio (Gantt) l'evento copre tutti i giorni del task.
      const from = t.start_date && t.start_date < t.due_date && !M.isRepeat(t.repeat) ? t.start_date : t.due_date;
      L.push(`DTSTART;VALUE=DATE:${day(from)}`, `DTEND;VALUE=DATE:${day(M.addDays(t.due_date, 1))}`, 'TRANSP:TRANSPARENT');
    }
    const prio = { 1: '!1 ', 2: '!2 ', 3: '' }[t.priority] || '';
    L.push(`SUMMARY:${esc(prio + (t.title || 'Senza titolo'))}`);
    const desc = [p ? '#' + p.name : '', t.notes || ''].filter(Boolean).join('\n\n');
    if (desc) L.push(`DESCRIPTION:${esc(desc)}`);
    if (p) L.push(`CATEGORIES:${esc(p.name)}`);
    const at = (d) => { const [y, mo, g] = d.split('-').map(Number), [h, mi] = (t.due_time || '00:00').split(':').map(Number); return t.due_time ? time.at(new Date(y, mo - 1, g, h, mi).getTime()) : day(d); };
    L.push(...rules(t, t.due_date, at, t.due_time ? time.kind : ';VALUE=DATE'));
    L.push('END:VEVENT');
  }
  // Eventi del calendario: inizio e fine veri, luogo, promemoria.
  for (const e of events) {
    if (e.deleted || !e.start_date) continue;
    L.push('BEGIN:VEVENT', `UID:ev-${e.id}@raptor`, `DTSTAMP:${stamp(e.updated_at || now)}`);
    const end = M.evEnd(e), time = clock(M.isRepeat(e.repeat));
    if (e.start_time) {
      const sp = M.eventSpan(e, e.start_date);
      L.push(`DTSTART${time.kind}:${time.at(sp.start)}`, `DTEND${time.kind}:${time.at(sp.end)}`);
    } else {
      L.push(`DTSTART;VALUE=DATE:${day(e.start_date)}`, `DTEND;VALUE=DATE:${day(M.addDays(end, 1))}`, 'TRANSP:TRANSPARENT');
    }
    L.push(`SUMMARY:${esc(e.title || 'Evento')}`);
    if (e.location) L.push(`LOCATION:${esc(e.location)}`);
    if (e.notes) L.push(`DESCRIPTION:${esc(e.notes)}`);
    const rr = rules(e, e.start_date, (d) => (e.start_time ? time.at(M.eventSpan(e, d).start) : day(d)), e.start_time ? time.kind : ';VALUE=DATE');
    L.push(...rr);
    // Giorni saltati della serie.
    if (rr.length && e.skip) for (const d of String(e.skip).split(',')) L.push(e.start_time ? `EXDATE${time.kind}:${time.at(M.eventSpan(e, d).start)}` : `EXDATE;VALUE=DATE:${day(d)}`);
    if (e.remind && e.remind !== 'none') {
      L.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${esc(e.title || 'Evento')}`, `TRIGGER:-PT${Number(e.remind_offset) || 0}M`, 'END:VALARM');
    }
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(fold).join('\r\n') + '\r\n';
}

module.exports = { build };
