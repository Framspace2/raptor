// Issue #168, #169, #174, #183, #184, #202, #203.
process.env.TZ = 'Europe/Rome';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('path');
const P = require('../public/js/parse.js');
const I = require('../public/js/importer.js');
const M = require('../public/js/model.js');
const now = new Date(2026, 11, 22, 10);
const leggi = (s) => { const r = P.parse(s, { now, projects: [], newProjects: true }); return [r.title, r.due_date, r.due_time, r.project_name]; };

test('quantità e intervalli non sono date; le date con la barra restano (#168)', () => {
  for (const s of ['comprare 1/2 kg di farina', '1/2 kg di farina', 'comprare 2-3 mele', 'leggere capitoli 3-4', '2/3 del lavoro', 'mescolare 3/4 di tazza']) assert.deepEqual(leggi(s), [s, null, null, null], s);
  for (const [s, title, date, time = null] of [['pagare entro 3/4', 'Pagare', '2027-04-03'], ['bolletta 15/1', 'Bolletta', '2027-01-15'], ['15/1 bolletta', 'Bolletta', '2027-01-15'],
    ['il 3/4 dentista', 'Dentista', '2027-04-03'], ['dentista 3-4-2027', 'Dentista', '2027-04-03'], ['dentista 3/4 alle 9', 'Dentista', '2027-04-03', '09:00'],
    ['cena 3/4 di sera', 'Cena', '2027-04-03', '19:00'], ['riunione 3/4 p1', 'Riunione', '2027-04-03']]) assert.deepEqual(leggi(s).slice(0, 3), [title, date, time], s);
});

test('una data vera non diventa un altro giorno (#168)', () => {
  for (const [s, date, time = null] of [['il 3-4 dentista', '2027-04-03'], ['entro il 3-4 pagare', '2027-04-03'], ['dentista alle 9 12/5 da Rossi', '2027-05-12', '09:00'],
    ['dentista 9:30 12/5 Milano', '2027-05-12', '09:30'], ['dentista 9:30 3/4 Milano', '2027-04-03', '09:30'], ['consegna 15/3 h 10', '2027-03-15'], ['esame 12/5 h9', '2027-05-12'], ['Volo 3/4 - 10/4', '2027-04-03'],
    ['riunione 3/4 e 5/4', '2027-04-03'], ['cena 24/12 da Luca', '2026-12-24'], ['Riunione 3/4 con Mario', '2027-04-03'], ['scadenza 3/4 bolletta', '2027-04-03'],
    ['x 12/5 per 2 ore', '2027-05-12'], ['compleanno Luca 12/5 @casa', '2027-05-12'], ['cena 5/8 Milano', '2027-08-05']]) {
    const r = leggi(s); assert.equal(r[1], date, s); if (time) assert.equal(r[2], time, s);
  }
  for (const s of ['correre per 3/4 d\'ora', 'comprare 1/2 cipolla', 'per 2-3 persone']) assert.equal(leggi(s)[1], null, s);
});

test('il # di un indirizzo non crea un progetto (#169)', () => {
  for (const s of ['leggi https://example.com/#sezione', 'vedi https://example.com/a?b=1&c=#x', 'vedi example.com/a?b=#x', 'leggi https://example.com/2027/3/4']) assert.deepEqual(leggi(s), [s, null, null, null], s);
  assert.deepEqual(leggi('leggi https://example.com/#sezione #Casa'), ['Leggi https://example.com/#sezione', null, null, 'Casa']);
});

test('import: la ricorrenza con l\'ora tiene ripetizione e ora, da CSV e da API (#183)', () => {
  const casi = [['every day at 9am', 'FREQ=DAILY', '09:00'], ['every monday at 14:30', 'FREQ=WEEKLY;BYDAY=MO', '14:30'], ['ogni lunedì alle 9', 'FREQ=WEEKLY;BYDAY=MO', '09:00'],
    ['every 15th at 12am', 'FREQ=MONTHLY;BYMONTHDAY=15', '00:00'], ['every weekday 8am', 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR', '08:00'], ['every evening', 'FREQ=DAILY', '19:00'],
    ['every year on march 3', 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=3', null], ['ogni anno il 3 marzo', 'FREQ=YEARLY;BYMONTH=3;BYMONTHDAY=3', null], ['every 2 weeks', 'FREQ=WEEKLY;INTERVAL=2', null]];
  const csv = I.fromCsv('TYPE,CONTENT,DATE,DATE_LANG\n' + casi.map(([s]) => `task,T,${s},en`).join('\n'), 'P', { now }).tasks;
  casi.forEach(([s, repeat, time], i) => assert.deepEqual([csv[i].repeat, csv[i].due_time, csv[i].notes], [repeat, time, ''], s));
  const api = I.fromApi({ tasks: casi.map(([string], i) => ({ id: i, content: 'T', due: { string, date: '2026-12-28T09:15:00', is_recurring: true } })) }, { now }).tasks;
  casi.forEach(([s, repeat], i) => assert.deepEqual([api[i].repeat, api[i].due_date, api[i].due_time], [repeat, '2026-12-28', '09:15'], s));
  const no = I.fromCsv('TYPE,CONTENT,DATE,DATE_LANG\ntask,T,every full moon at 9pm,en', 'P', { now }).tasks[0];
  assert.deepEqual([no.repeat, no.notes], ['none', 'Ricorrenza originale: every full moon at 9pm']);
});

// Le ore locali di ogni volta, lette da ical.js come farebbe un altro calendario.
const prova = `
const ICAL = require('ical.js'), { build } = require('./ics');
const t = { id: 't', title: 'a;b', status: 'todo', due_date: '2026-02-02', due_time: '09:00', repeat: 'FREQ=WEEKLY;BYDAY=MO', updated_at: 1 };
const e = { id: 'e', title: 'E', start_date: '2026-02-02', start_time: '00:30', end_time: '01:30', repeat: 'FREQ=WEEKLY;BYDAY=MO', skip: '2026-04-06', updated_at: 1 };
const txt = build([t, { ...t, id: 'u', repeat: 'none' }], [], { events: [e] });
const cal = new ICAL.Component(ICAL.parse(txt));
const vtz = cal.getFirstSubcomponent('vtimezone');
if (vtz) ICAL.TimezoneService.register(new ICAL.Timezone(vtz));
const out = {};
for (const v of cal.getAllSubcomponents('vevent')) { const ev = new ICAL.Event(v), l = []; if (!ev.isRecurring()) continue; const it = ev.iterator(); for (let i = 0; i < 40; i++) { const d = it.next(); if (!d) break; l.push(d.toJSDate().getTime()); } out[ev.uid] = l.map((x) => new Date(x)).map((d) => d.toTimeString().slice(0, 5) + ' ' + (d.getMonth() + 1) + '/' + d.getDate()); }
console.log(JSON.stringify({ txt, out }));`;

test('.ics: una serie resta alla sua ora locale con l\'ora legale, in ogni fuso (#174, #184)', () => {
  for (const TZ of ['Europe/Rome', 'America/New_York', 'America/Santiago', 'UTC']) {
    const { txt, out } = JSON.parse(execFileSync(process.execPath, ['-e', prova], { cwd: path.join(__dirname, '..'), env: { ...process.env, TZ }, encoding: 'utf8' }));
    assert.deepEqual([...new Set(out['t@raptor'].map((x) => x.slice(0, 5)))], ['09:00'], TZ);
    assert.deepEqual([...new Set(out['ev-e@raptor'].map((x) => x.slice(0, 5)))], ['00:30'], TZ);
    assert.ok(!out['ev-e@raptor'].includes('00:30 4/6') && out['ev-e@raptor'].includes('00:30 4/13'), TZ + ': giorno saltato');
    assert.match(txt, /SUMMARY:a\\;b/);
    assert.equal(/BEGIN:VTIMEZONE/.test(txt), TZ !== 'UTC');
  }
});

test('CalDAV: anche fuori dall\'UE la serie porta il fuso (#202)', () => {
  const c = "const p=require('./calsync/caldav');console.log(JSON.stringify(p._internal.eventLines({title:'E',start_date:'2026-02-02',start_time:'09:00',end_time:'10:00',repeat:'FREQ=WEEKLY;BYDAY=MO',skip:'2026-04-06'},{series:true})))";
  const l = JSON.parse(execFileSync(process.execPath, ['-e', c], { cwd: path.join(__dirname, '..'), env: { ...process.env, TZ: 'America/New_York' }, encoding: 'utf8' }));
  assert.deepEqual([l.dtstart, l.exdate], [['DTSTART;TZID=America/New_York:20260202T090000'], ['EXDATE;TZID=America/New_York:20260406T090000']]);
});
