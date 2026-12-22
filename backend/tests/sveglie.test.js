// Regole che valgono anche nell'app Android a interfaccia chiusa: sveglie,
// promemoria al cambio di fuso, widget «Oggi».
process.env.TZ = 'Europe/Rome';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/model.js');
const casi = require('./casi-sveglie.json');

const ms = (s) => new Date(s).getTime();

test('sveglie: i casi comuni con Rules.kt', () => {
  for (const c of casi.next) {
    const at = M.nextAlarm({ enabled: 1, time: c.time, days: c.days, date: c.date, skip: c.skip }, ms(c.after));
    assert.equal(at && M.stamp(at), c.next, c.caso);
  }
  for (const c of casi.body) assert.equal(M.alarmBody(c), c.body);
});

test('promemoria: l\'ora del task vale nel fuso di chi lo legge, il posticipo resta un istante', () => {
  const t = { due_date: '2026-12-10', due_time: '09:00', remind: 'notify', remind_offset: 10 };
  const qui = ms('2026-12-10T08:50');
  assert.deepEqual(M.remindHere({ ...t, remind_at: qui }), { at: qui, local: '2026-12-10T08:50' });
  // Scritto a New York o a Kathmandu (+5:45): alle 8:50 di qui.
  for (const h of [6, -4.75]) assert.equal(M.remindHere({ ...t, remind_at: qui + h * 3600000 }).at, qui);
  const dopo = qui + 1234567;
  assert.deepEqual(M.remindHere({ ...t, remind_at: dopo }), { at: dopo, local: '' });
  const lontano = qui + 48 * 3600000;
  assert.deepEqual(M.remindHere({ ...t, remind_at: lontano }), { at: lontano, local: '' });
  assert.deepEqual(M.remindHere({ remind: 'notify', remind_at: dopo }), { at: dopo, local: '' });
});

test('widget: i giorni dopo sono già pronti, «in ritardo» come nell\'app', () => {
  const now = ms('2026-12-10T10:00');
  const tasks = [
    { title: 'ieri', due_date: '2026-12-09', status: 'todo' },
    { title: 'presto', due_date: '2026-12-10', due_time: '08:00', status: 'todo' },
    { title: 'tardi', due_date: '2026-12-10', due_time: '18:00', status: 'todo' },
    { title: 'fatto', due_date: '2026-12-10', status: 'done' },
    { title: 'domani', due_date: '2026-12-11', due_time: '08:00', status: 'todo' },
  ];
  const events = [
    { title: 'finito', start_date: '2026-12-10', start_time: '08:00', end_time: '09:00' },
    { title: 'riunione', start_date: '2026-12-11', start_time: '07:00' },
  ];
  const days = M.widgetDays(tasks, events, now);
  assert.deepEqual(days.map((d) => d.date), ['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16']);
  assert.equal(days[0].count, 3);
  assert.deepEqual(days[0].items.filter((r) => r.late).map((r) => r.title).sort(), ['ieri', 'presto']);
  assert.deepEqual(days[0].items.at(-1), { title: 'tardi', time: '18:00', late: false });
  assert.equal(days[1].count, 4);
  assert.deepEqual(days[1].items.slice(-2).map((r) => [r.title, r.late]), [['◷ riunione', false], ['domani', false]]);
});
