// Scrivi in blocco e registro delle attività: funzioni pure, senza server.
const { test } = require('node:test');
const assert = require('node:assert');
const B = require('../public/js/bulk.js');
const A = require('../public/js/activity.js');
const { parse } = require('../public/js/parse.js');

const now = new Date(2026, 11, 10, 10, 0);
const projects = [{ id: 'L', name: 'Lavoro' }, { id: 'R', name: 'R&D tecnico' }];
const base = { status: 'todo', due_date: null, due_time: null, project_id: null, parent_id: null, priority: 0, repeat: 'none', remind: 'none', remind_offset: 0 };
const tasks = [
  { ...base, id: 'aaaaaaaa-1111', title: 'Chiama Mario domani', due_date: '2026-12-11', due_time: '09:00', project_id: 'L', priority: 1, remind: 'notify', remind_offset: 30 },
  { ...base, id: 'aaaaaaaa-2222', title: 'Report | mensile', status: 'done', due_date: '2025-01-05', project_id: 'R', repeat: 'every:2:week', remind: 'alarm', remind_offset: 1440 },
  { ...base, id: 'bbbbbbbb-3333', title: 'Sottotask', parent_id: 'aaaaaaaa-1111', project_id: 'L' },
  { ...base, id: 'cccccccc-4444', title: 'Ogni giorno alle 7', status: 'doing', due_date: '2026-12-10', due_time: '07:05', repeat: 'weekdays', priority: 3, remind: 'notify', remind_offset: 120 },
  { ...base, id: 'dddddddd-5555', title: 'Annuale', due_date: '2027-03-01', repeat: 'yearly', remind: 'notify' },
];
const remindersOf = (list) => (id) => list.filter((t) => t.id === id && t.remind !== 'none').map((t) => ({ type: t.remind, offset_min: t.remind_offset }));
const plan = (text, list = tasks) => B.plan(text, { tasks: list, projects, parse, now, reminders: remindersOf(list) });

test('bulk: il testo dei task si rilegge uguale (nessuna modifica)', () => {
  const text = B.format(tasks, { projects, reminders: remindersOf(tasks) });
  assert.match(text, /^\[ \] Chiama Mario domani \| 2026-12-11 alle 09:00 !30m prima p1 #Lavoro \{aaaaaaaa-111\}$/m);
  assert.match(text, /^ {2}\[ \] Sottotask \| \{bbbbbbbb\}$/m);
  const p = plan(text);
  assert.deepStrictEqual(p.counts, { new: 0, edit: 0, same: 5, error: 0 });
  assert.equal(p.removed.length, 0);
});

test('bulk: righe nuove, sottotask, stato e progetto', () => {
  const p = plan('Nuovo venerdì alle 10 #lavoro p2\n  sotto domani\n[x] Già fatto | 2026-12-01\n- Spesa #Casa\n\n// commento\n');
  assert.deepStrictEqual(p.counts, { new: 4, edit: 0, same: 0, error: 0 });
  const [a, b, c, d] = p.items;
  assert.deepStrictEqual([a.fields.title, a.fields.due_date, a.fields.due_time, a.fields.project_id, a.fields.priority], ['Nuovo', '2026-12-11', '10:00', 'L', 2]);
  assert.equal(b.parent, a);
  assert.equal(b.fields.due_date, '2026-12-11');
  assert.deepStrictEqual([c.fields.status, c.fields.title, c.fields.due_date], ['done', 'Già fatto', '2026-12-01']);
  assert.deepStrictEqual([d.fields.title, d.fields.project_id, d.fields.project_name], ['Spesa', null, 'Casa']);
});

test('bulk: «il 15 di ogni mese» tiene il giorno nella regola', () => {
  const p = plan('il 15 di ogni mese stipendio\nAffitto | il 31 di ogni mese\n');
  assert.deepStrictEqual(p.items.map(({ fields: f }) => [f.title, f.repeat, f.due_date]), [
    ['Stipendio', 'FREQ=MONTHLY;BYMONTHDAY=15', '2026-12-15'],
    ['Affitto', 'FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1', '2026-12-31'],
  ]);
});

test('bulk: modifiche, campi tolti, righe tolte, errori', () => {
  const text = B.format(tasks, { projects, reminders: remindersOf(tasks) })
    .replace(' p1 #Lavoro', '')                     // toglie priorità e progetto
    .replace('[x] Report', '[ ] Report')            // riapre
    .replace(/^ {2}.*\n/m, '')                      // toglie il sottotask
    .replace('[~] Ogni giorno alle 7 |', '[x] Ogni giorno alle 7 |');
  const p = plan(text + 'Riga | domani boh\n');
  const ch = (id) => Object.fromEntries(p.items.find((i) => i.id === id).changes.map((c) => [c.f, c.to]));
  assert.deepStrictEqual(ch('aaaaaaaa-1111'), { priority: 0, project_id: null });
  assert.deepStrictEqual(ch('aaaaaaaa-2222'), { status: 'todo' });
  assert.deepStrictEqual(ch('cccccccc-4444'), { status: 'done' });
  assert.deepStrictEqual(p.removed.map((t) => t.id), ['bbbbbbbb-3333']);
  const err = p.items.find((i) => i.type === 'error');
  assert.match(err.error, /boh/);
});

test('bulk: senza «|» una riga con id cambia solo quello che riconosce', () => {
  const p = plan('Chiama Mario lunedì p3 {aaaaaaaa-1111}\n');
  const it = p.items[0];
  assert.equal(it.type, 'edit');
  assert.deepStrictEqual(Object.fromEntries(it.changes.map((c) => [c.f, c.to])), { title: 'Chiama Mario', due_date: '2026-12-14', due_time: null, priority: 3 });
});

test('bulk: id sconosciuto o ripetuto è un errore', () => {
  const p = plan('A | {zzzzzzzz}\nB | {aaaaaaaa-1111}\nC | {aaaaaaaa-1111}\n');
  assert.deepStrictEqual(p.items.map((i) => i.type), ['error', 'edit', 'error']);
});

test('registro: azioni e campi cambiati', () => {
  const t = { id: 'x1234567', title: 'A', status: 'todo', due_date: '2026-12-10', position: 1, remind_at: 5, deleted: 0 };
  assert.equal(A.diff('tasks', null, t).action, 'created');
  assert.equal(A.diff('tasks', t, { ...t, position: 9, remind_at: 7 }), null);
  const d = A.diff('tasks', t, { ...t, due_date: '2026-12-11' });
  assert.deepStrictEqual([d.action, d.changes], ['updated', [{ f: 'due_date', from: '2026-12-10', to: '2026-12-11' }]]);
  assert.equal(A.diff('tasks', t, { ...t, status: 'done' }).action, 'done');
  assert.equal(A.diff('tasks', { ...t, status: 'done' }, t).action, 'reopened');
  assert.equal(A.diff('tasks', t, { ...t, due_date: '2026-12-11', last_done_at: 99 }).action, 'done');
  assert.equal(A.diff('tasks', t, { ...t, deleted: 1 }).action, 'deleted');
  assert.equal(A.diff('tasks', { ...t, deleted: 1 }, t).action, 'restored');
  assert.equal(A.diff('tasks', null, { ...t, deleted: 1 }), null);
  assert.equal(A.diff('tasks', t, { ...t, deps: '["y1234567"]' }).changes[0].f, 'deps');
  assert.equal(A.diff('tasks', { ...t, place: '{"a":1}' }, { ...t, place: '{"a":1}' }), null);
  const csv = A.toCsv([{ at: Date.now(), kind: 'tasks', action: 'updated', title: 'Tit; "x"', item_id: 'x', changes: d.changes }], {});
  assert.match(csv, /^﻿Quando;Tipo;Azione/);
  assert.match(csv, /"Tit; ""x"""/);
  assert.match(csv, /data: 10 dic 2026 → 11 dic 2026/);
});

test('registro: progetto vuoto, «In arrivo» solo se ctx lo chiede (#92)', () => {
  const c = { f: 'project_id', from: 'L', to: null };
  const progetto = (id) => (id === 'L' ? 'Lavoro' : 'altro');
  assert.equal(A.changeText(c, { project: progetto, noProject: () => 'In arrivo' }), 'progetto: Lavoro → In arrivo');
  assert.equal(A.changeText(c, { project: progetto }), 'progetto: Lavoro → —');
  assert.equal(A.changeText(c, { project: progetto, noProject: () => null }), 'progetto: Lavoro → —');
  assert.equal(A.value('project_id', '', { noProject: () => 'In arrivo' }), 'In arrivo');
  assert.equal(A.value('parent_id', null, { noProject: () => 'In arrivo' }), '—');
  const csv = A.toCsv([{ at: Date.now(), kind: 'tasks', action: 'updated', title: 'T', item_id: 'x', changes: [c] }], { project: progetto, noProject: () => 'In arrivo' });
  assert.match(csv, /progetto: Lavoro → In arrivo/);
});

test('bulk legge i simboli nuovi e conserva fase, frase e passo di una serie', () => {
  const text = 'Acqua ogni! 3 giorni feriali ancora da fare alle 9 #Lavoro %casa +luca p4 !30m prima!';
  const [item] = B.plan(text, { projects, parse, now, peopleForProject: () => [{ id: 7, name: 'Luca' }] }).items;
  assert.equal(item.explicitPriority, true);
  assert.deepStrictEqual([item.fields.title, item.fields.repeat_from, item.fields.repeat_step, item.fields.repeat_text, item.fields.labels, item.fields.assignees, item.written],
    ['Acqua ancora da fare', 'completion', 3, 'ogni! 3 giorni feriali', ['casa'], [7], [{ type: 'alarm', offset_min: 30 }]]);
});

test('bulk: «!30m prima» senza ora resta nel titolo, dopo «|» si rilegge', () => {
  const [nuovo] = plan('Bolletta !30m prima').items;
  assert.deepStrictEqual([nuovo.fields.title, nuovo.written], ['Bolletta !30m prima', []]);
  const t = { ...base, id: 'bb000002', title: 'Bolletta', due_date: '2026-12-12', remind: 'notify', remind_offset: 30 };
  assert.equal(plan(B.format([t], { projects, reminders: remindersOf([t]) }), [t]).counts.same, 1);
});

test('«!30m» su un task che ha già data e ora è un avviso, e non sposta il task', () => {
  const t = { ...base, id: 'bb000001', title: 'Dentista', due_date: '2026-12-12', due_time: '15:00' };
  const { items } = plan('[ ] Dentista !30m {bb000001}', [t]);
  const f = items[0].fields;
  assert.deepStrictEqual([items[0].type, f.title, items[0].reminderChanges.add, 'due_date' in f], ['edit', 'Dentista', [{ type: 'notify', at: '2026-12-10T10:30' }], false], JSON.stringify(items[0]));
});

test('bulk: «da» e un nome dopo la ripetizione (#252)', () => {
  const p = plan('Lezione ogni lunedì da Mario\nAffitto il 15 di ogni mese da Mario\nLezione ogni lunedì da domani\n');
  assert.deepStrictEqual(p.items.map(({ fields: f }) => [f.title, f.repeat]), [['Lezione da Mario', 'FREQ=WEEKLY;BYDAY=MO'],
    ['Affitto da Mario', 'FREQ=MONTHLY;BYMONTHDAY=15'], ['Lezione', 'FREQ=WEEKLY;BYDAY=MO']]);
});

test('registro: i promemoria sono voci del task, anche a pari timestamp', () => {
  const t = { id: 'x1234567', title: 'A', created_at: 1000 }, r = { task_id: t.id, type: 'notify', offset_min: 30, at: null, deleted: 0, updated_at: 1000 };
  const preciso = { ...r, type: 'alarm', offset_min: null, at: '2026-12-10T09:05' };
  const cambio = (a, b) => { const d = A.reminderDiff(a, b, t); return d && [d.kind, d.item_id, d.action, A.changeText(d.changes[0])]; };
  assert.deepEqual(cambio(null, r), ['tasks', t.id, 'updated', 'promemoria: — → notifica 30 min prima']);
  assert.deepEqual(cambio(r, preciso), ['tasks', t.id, 'updated', 'promemoria: notifica 30 min prima → sveglia il 10 dic 2026 alle 09:05']);
  assert.deepEqual(cambio(r, { ...r, deleted: 1 }), ['tasks', t.id, 'updated', 'promemoria: notifica 30 min prima → —']);
  assert.equal(cambio(r, { ...r, notified_at: '2026-12-10T09:00', snoozed_to: 5 }), null);
  assert.equal(A.reminderDiff(null, r, undefined), null);
});

test('bulk confronta solo gli anticipi propri rappresentati nella riga', () => {
  const t = { ...base, id: 'bb000003', title: 'Riunione', due_date: '2026-12-12', due_time: '15:00' };
  const existing = [
    { id: 'a', type: 'notify', offset_min: 0 },
    { id: 'b', type: 'alarm', offset_min: 30, snoozed_to: 123 },
    { id: 'c', type: 'notify', at: '2026-12-10T09:00' },
  ];
  const opts = { tasks: [t], now, parse, reminders: () => existing };
  const text = B.format([t], opts);
  assert.match(text, /!0m prima !30m prima!/);
  assert.equal(B.plan(text, opts).items[0].type, 'same');
  assert.equal(B.plan(text.replace('Riunione', 'Appuntamento'), opts).items[0].reminderChanges, undefined);
  const [changed] = B.plan(text.replace('!30m prima!', '!15m prima!'), opts).items;
  assert.deepStrictEqual(changed.reminderChanges, { remove: [existing[1]], add: [{ type: 'alarm', offset_min: 15 }] });
});
