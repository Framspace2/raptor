// Promemoria personali (#251, #263; ADR 0019): una prova per ogni riga della tabella «Regole».
const { test } = require('node:test');
const assert = require('node:assert/strict');
process.env.TZ = 'Europe/Rome';
const M = require('../public/js/model.js');

const now = new Date(2026, 11, 10, 14, 0).getTime();
const ms = (s) => new Date(s).getTime();
const task = (x = {}) => ({ id: 'task-0001', due_date: '2026-12-11', due_time: '15:00', repeat: 'none', status: 'todo', ...x });
const r = (x = {}) => ({ id: 'prom-0001', type: 'notify', offset_min: null, at: null, notified_at: null, snoozed_to: null, ...x });
const anticipo = (min, x) => r({ offset_min: min, ...x });
const preciso = (at, x) => r({ at, ...x });
const quando = (t, list) => list.map((x) => M.reminderSlot(t, x)).sort();

test('due avvisi: quello scritto si aggiunge all’Avviso di serie', () => {
  const t = task();
  assert.deepEqual(quando(t, M.newReminders(t, 7, [{ type: 'notify', offset_min: 30 }], now)), ['2026-12-11T14:30', '2026-12-11T15:00']);
  assert.deepEqual(quando(t, M.newReminders(t, 7, [{ type: 'notify', at: '2026-12-10T14:30' }], now)), ['2026-12-10T14:30', '2026-12-11T15:00']);
  const [serie] = M.newReminders(t, 7, [], now);
  assert.deepEqual({ ...serie, id: 0 }, { id: 0, task_id: 'task-0001', user_id: 7, created_by: 7, type: 'notify', offset_min: 0, at: null, notified_at: null, snoozed_to: null, deleted: 0 });
});

test('ricorrente con un istante preciso: quello una volta sola, l’altro ogni giorno', () => {
  const t = task({ due_date: '2026-12-10', due_time: '23:40', repeat: 'FREQ=DAILY' });
  const list = M.newReminders(t, 7, [{ type: 'notify', at: '2026-12-10T14:30' }], now);
  assert.deepEqual(quando(t, list), ['2026-12-10T14:30', '2026-12-10T23:40']);
  // Spuntato prima dell'istante preciso: quello suona lo stesso, l'altro il giorno dopo.
  const next = { ...t, ...M.nextAfterDone(t, now) };
  assert.deepEqual(list.map((x) => M.reminderAt(next, x)).sort(), [ms('2026-12-10T14:30'), ms('2026-12-11T23:40')]);
  const [once] = list, spent = { ...once, ...M.reminderFired(next, once) };
  assert.equal(M.reminderAt({ ...next, ...M.nextAfterDone(next, now) }, spent), null, 'una volta sola');
});

test('il ricorrente avanza o il task si sposta: l’anticipo torna da avvisare, l’istante preciso resta', () => {
  const t = task({ repeat: 'FREQ=DAILY' }), a = anticipo(30), p = preciso('2026-12-11T09:00');
  const fired = [a, p].map((x) => ({ ...x, ...M.reminderFired(t, x) }));
  assert.deepEqual(fired.map((x) => x.notified_at), ['2026-12-11T14:30', '2026-12-11T09:00']);
  assert.deepEqual(fired.map((x) => M.reminderAt(t, x)), [null, null]);
  for (const next of [{ ...t, ...M.nextAfterDone(t, now) }, { ...t, due_date: '2026-12-12' }]) {
    assert.deepEqual(fired.map((x) => M.reminderAt(next, x)), [ms('2026-12-12T14:30'), null]);
  }
  assert.equal(M.reminderAt({ ...t, due_time: '18:00' }, fired[0]), ms('2026-12-11T17:30'));
});

test('ora tolta: gli anticipi si eliminano, l’istante preciso no; ora messa: l’avviso delle 9:00 la segue', () => {
  const list = [anticipo(0), anticipo(30), preciso('2026-12-11T09:00')], senza = task({ due_time: null });
  assert.deepEqual(M.lostReminders(task(), senza, list), list.slice(0, 2));
  assert.deepEqual(M.lostReminders(task(), task({ due_date: null }), list), list.slice(0, 2));
  assert.deepEqual(M.lostReminders(senza, task(), list), []);
  assert.deepEqual(M.lostReminders(senza, task({ due_time: null, due_date: '2026-12-20' }), list), []);
  assert.equal(M.reminderSlot(senza, anticipo(0)), '2026-12-11T09:00');
  assert.equal(M.reminderSlot(task(), anticipo(0)), '2026-12-11T15:00');
  assert.equal(M.reminderAt(task({ due_date: null, due_time: null }), anticipo(0)), null);
});

test('task chiuso o eliminato: non avvisa; riaperto ritrova i suoi promemoria', () => {
  for (const x of [anticipo(30), preciso('2026-12-11T09:00')]) {
    assert.equal(M.reminderAt(task({ status: 'done' }), x), null);
    assert.equal(M.reminderAt(task({ deleted: 1 }), x), null);
    assert.ok(M.reminderAt(task(), x));
  }
});

test('posticipa: sposta solo quello che ha suonato, e una volta sola', () => {
  const t = task(), until = ms('2026-12-11T14:40') + 1234, altro = anticipo(0);
  const x = { ...anticipo(30), ...M.reminderSnoozed(t, anticipo(30), until) };
  assert.deepEqual([M.reminderAt(t, x), M.reminderAt(t, altro)], [until, ms('2026-12-11T15:00')]);
  assert.equal(M.reminderAt(t, { ...x, ...M.reminderFired(t, x) }), null);
  // Spostato il task, il posticipo non vale più.
  assert.equal(M.reminderAt({ ...t, due_date: '2026-12-12' }, x), ms('2026-12-12T14:30'));
  // Anche senza data: chi posticipa un task che non ne ha.
  assert.equal(M.reminderAt(task({ due_date: null, due_time: null }), { ...altro, snoozed_to: until }), until);
});

test('Avviso di serie: non per un’ora passata; una serie già cominciata nasce avvisata', () => {
  assert.deepEqual(M.newReminders(task({ due_date: '2026-12-10', due_time: '10:00' }), 7, [], now), []);
  assert.deepEqual(M.newReminders(task({ due_time: null }), 7, [], now), []);
  const t = task({ due_date: '2026-12-10', due_time: '10:00', repeat: 'FREQ=DAILY' }), [x] = M.newReminders(t, 7, [], now);
  assert.equal(x.notified_at, '2026-12-10T10:00');
  assert.equal(M.reminderAt({ ...t, ...M.nextAfterDone(t, now) }, x), ms('2026-12-11T10:00'));
});

test('task nuovo: si tolgono solo i doppioni identici', () => {
  const forma = (t, written) => M.newReminders(t, 7, written, now).map((x) => [x.type, x.offset_min, x.at]), at = '2026-12-11T15:00';
  for (const t of [task(), task({ repeat: 'FREQ=DAILY' })]) {
    assert.deepEqual(forma(t, [{ type: 'notify', offset_min: 0 }, { type: 'notify', at }, { type: 'notify', at }]), [['notify', 0, null], ['notify', null, at]]);
    assert.deepEqual(forma(t, [{ type: 'alarm', at }, { type: 'alarm', offset_min: 0 }]), [['alarm', null, at], ['alarm', 0, null], ['notify', 0, null]]);
  }
});

const avvisi = (t, list, until) => M.reminderAlerts(t, list, until).map((g) => [g.at, g.type, g.reminders.map((x) => x.id)]);
// Salva quello che è suonato, come farà chi avvisa.
const salva = (list, gruppi) => list.map((x) => gruppi.flatMap((g) => g.reminders).find((y) => y.id === x.id) || x);

test('avvisi: uno per istante, solo quelli fino al momento chiesto', () => {
  const t = task(), list = [anticipo(0, { id: 'b' }), anticipo(30, { id: 'a' }), preciso('2026-12-11T15:00', { id: 'c' })];
  assert.deepEqual(avvisi(t, list, ms('2026-12-11T14:29')), []);
  assert.deepEqual(avvisi(t, list, ms('2026-12-11T14:30')), [[ms('2026-12-11T14:30'), 'notify', ['a']]]);
  assert.deepEqual(avvisi(t, list), [[ms('2026-12-11T14:30'), 'notify', ['a']], [ms('2026-12-11T15:00'), 'notify', ['b', 'c']]]);
  assert.deepEqual(avvisi(t, salva(list, M.reminderAlerts(t, list))), [], 'tutti avvisati');
  assert.deepEqual(avvisi({ ...t, status: 'done' }, list), []);
});

test('avvisi: ricorrente con una sveglia una volta sola alla stessa ora', () => {
  const t = task({ repeat: 'FREQ=DAILY' }), prima = ms('2026-12-11T15:00');
  const list = [anticipo(0, { id: 'serie' }), preciso('2026-12-11T15:00', { id: 'una', type: 'alarm' })];
  assert.deepEqual(avvisi(t, list), [[prima, 'alarm', ['serie', 'una']]]);
  const dopo = salva(list, M.reminderAlerts(t, list, prima)), next = { ...t, ...M.nextAfterDone(t, prima) };
  assert.deepEqual(avvisi(next, dopo), [[ms('2026-12-12T15:00'), 'notify', ['serie']]]);
  // Tolta prima che suoni, resta la notifica di quella volta.
  assert.deepEqual(avvisi(t, [list[0], { ...list[1], deleted: 1 }]), [[prima, 'notify', ['serie']]]);
});

test('avvisi: coincidono anche per uno aggiunto dopo o per il task spostato', () => {
  const t = task(), serie = anticipo(0, { id: 'serie' }), una = preciso('2026-12-11T17:00', { id: 'una', type: 'alarm' });
  assert.equal(avvisi(t, [serie, una]).length, 2);
  assert.deepEqual(avvisi({ ...t, due_time: '17:00' }, [serie, una]), [[ms('2026-12-11T17:00'), 'alarm', ['serie', 'una']]]);
  assert.deepEqual(avvisi(t, [serie, anticipo(0, { id: 'dopo', type: 'alarm' })]), [[ms('2026-12-11T15:00'), 'alarm', ['serie', 'dopo']]]);
});

test('task duplicato: la copia riceve solo l’Avviso di serie', () => {
  const t = task(), originali = M.newReminders(t, 7, [{ type: 'alarm', offset_min: 60 }, { type: 'notify', at: '2026-12-11T09:00' }], now);
  assert.equal(originali.length, 3);
  const copia = M.newReminders({ ...t, id: 'task-copia' }, 8, [], now);
  assert.deepEqual(copia.map((x) => [x.task_id, x.user_id, x.type, x.offset_min, x.at]), [['task-copia', 8, 'notify', 0, null]]);
  assert.ok(!originali.some((x) => x.id === copia[0].id));
  assert.deepEqual(M.newReminders({ ...t, id: 'task-copia', due_time: null }, 8, [], now), []);
});

test('Avviso di serie solo a chi crea il task, anche se è assegnato ad altri', () => {
  assert.deepEqual(M.newReminders(task({ assignees: [8, 9] }), 7, [], now).map((x) => x.user_id), [7]);
});

test('chi eredita: prima fra quelli che devono ancora suonare', () => {
  const t = task(), suonato = anticipo(60, { id: 'a', notified_at: '2026-12-11T14:00' }), allora = anticipo(0, { id: 'b' });
  assert.equal(M.heirReminder(t, [suonato, allora]).id, 'b');
  assert.equal(M.heirReminder({ ...t, status: 'done' }, [suonato, allora]).id, 'b', 'anche da chiuso');
  assert.equal(M.heirReminder(t, [{ ...suonato, snoozed_to: 1 }, allora]).id, 'a', 'posticipato: suona ancora');
  assert.equal(M.heirReminder(t, [suonato]).id, 'a');
});

test('uno solo fra tanti: il primo in anticipo o all’ora, l’istante preciso se non c’è altro', () => {
  const list = [preciso('2026-12-01T09:00'), anticipo(0), anticipo(60), anticipo(30)];
  assert.equal(M.firstReminder(list).offset_min, 60);
  assert.equal(M.firstReminder([preciso('2026-12-03T09:00'), list[0]]).at, '2026-12-01T09:00');
  assert.equal(M.firstReminder([]), null);
});

test('id ricavato da task e persona: valido, diverso per ognuno, anche con un id lungo', () => {
  const lungo = 'a'.repeat(64), ids = [['task-0001', 1], ['task-0001', 11], ['task-0002', 1], [lungo, 1], [lungo.slice(1) + 'b', 1]].map((x) => M.reminderId(...x));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => /^[A-Za-z0-9_-]{8,64}$/.test(id)));
  assert.equal(M.reminderId('task-0001', 1), ids[0]);
});

test('istante locale valido', () => {
  assert.deepEqual(['2026-12-10T09:00', '2026-13-10T09:00', '2026-12-10T24:00', '2026-12-10 09:00', '2026-12-10T09:00Z', '2027-02-31T09:00', '2027-02-29T09:00', '2028-02-29T09:00', null].map(M.isLocalTime), [true, false, false, false, false, false, false, true, false]);
});

test('campi vecchi: come si leggono e come si mostrano, andata e ritorno', () => {
  const t = { due_date: '2027-01-10', due_time: '15:00', status: 'todo' }, now = new Date('2027-01-10T14:00').getTime(), alle = (hm) => new Date('2027-01-10T' + hm).getTime();
  const di = (x) => M.fromLegacy({ ...t, remind: 'notify', remind_offset: 30, reminded_at: null, ...x }, now);
  assert.equal(M.fromLegacy({ ...t, remind: 'none' }), null);
  // [remind_at, reminded_at] → [già avvisato, posticipo]
  const casi = [
    [alle('14:30'), null, null, null],
    [alle('14:30'), 5000, '2027-01-10T14:30', null],
    [alle('14:52') + 123, null, '2027-01-10T14:30', alle('14:52') + 123],
    [alle('14:30') + 6 * 3600000, null, null, null], // la stessa ora vista da un altro fuso
    [null, null, '2027-01-10T14:30', null],
  ];
  for (const [remind_at, reminded_at, notified_at, snoozed_to] of casi) {
    const r = di({ remind_at, reminded_at });
    assert.deepEqual(r, { type: 'notify', offset_min: 30, at: null, notified_at, snoozed_to });
    const f = M.legacyFields(t, [{ id: 'a', ...r }]);
    assert.deepEqual(f, { remind: 'notify', remind_offset: 30, remind_at: snoozed_to ?? alle('14:30'), reminded_at: notified_at && !snoozed_to ? alle('14:30') : null });
    assert.equal(M.legacyChange({ ...t, ...f }, [{ ...t, ...f }], [{ id: 'a', ...r }]), null, 'rimandato com’è non cambia niente');
  }
});
