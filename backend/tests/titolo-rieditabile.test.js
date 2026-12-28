// Titolo di un task che c'è già e campo dei sottotask (#51, #23; decisione #238, ADR 0007):
// una prova per ogni riga delle due tabelle, senza interfaccia. Sabato 26 dicembre 2026.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../public/js/parse.js');
const M = require('../public/js/model.js');
const Ricorrenza = require('../public/js/ricorrenza.js');

const now = new Date(2026, 11, 26, 12, 0);
const base = { now, projects: [{ id: 'L', name: 'Lavoro' }], newProjects: true, labels: ['casa', 'ufficio'], people: [{ id: 7, name: 'Anna', username: 'anna' }, { id: 8, name: 'Luca', username: 'luca' }] };
const serie = (frase) => { const { date, ...r } = Ricorrenza.read(frase, '2026-12-26'); return M.settleRepeat(r); };
const task = (x) => ({ title: '', due_date: null, due_time: null, ...M.settleRepeat({ repeat: 'none' }), ...M.settleDuration({}), deadline: null, project_id: 'C', priority: 0, labels: [], assignees: [], ...x });

// Come liveParse() nell'interfaccia. tenute: parole toccate per lasciarle nel titolo.
function modifica(t, testo, tenute = []) {
  const o = { ...base, task: true, due_date: t.due_date, due_time: t.due_time, repeat: t.repeat };
  const r = P.parseEdit(testo, t.title, { ...o, ignore: tenute });
  return { r, title: r.tokens.length ? r.title : testo, dopo: M.applyText(t, r) };
}
function prova(t, testo, atteso, tenute) {
  const { title, dopo, r } = modifica(t, testo, tenute), { title: titolo, ...campi } = atteso, { title: _, ...prima } = t;
  assert.equal(title, titolo, testo);
  assert.deepEqual(dopo, { ...prima, ...campi }, testo);
  return r;
}
const NO = M.settleRepeat({ repeat: 'none' });

test('data, ora, progetto, priorità ed etichetta escono dal titolo', () => {
  const t = task({ title: 'Chiama Mario' });
  const r = prova(t, 'Chiama Mario domani alle 9 #Lavoro p1 %ufficio', { title: 'Chiama Mario', due_date: '2026-12-27', due_time: '09:00', project_id: 'L', priority: 1, labels: ['ufficio'] });
  // Il task non ha promemoria e si scrive un'ora: nasce la notifica all'ora.
  assert.deepEqual(M.newReminders(M.applyText(t, r), 7, r.reminders, +now).map((x) => [x.type, x.offset_min]), [['notify', 0]]);
});
test('la sola ora lascia la data e toglie la ricorrenza', () => {
  const r = prova(task({ title: 'Riunione', due_date: '2026-12-28', ...serie('ogni lunedì') }), 'Riunione alle 18', { title: 'Riunione', due_time: '18:00', ...NO });
  assert.equal(r.tokens[0].label, 'lun 28 dic 18:00');
});
test('un giorno toglie ora e ricorrenza', () => {
  prova(task({ title: 'Riunione', due_date: '2026-12-28', due_time: '08:00', ...serie('ogni lunedì') }), 'Riunione giovedì', { title: 'Riunione', due_date: '2026-12-31', due_time: null, ...NO });
});
test('una ricorrenza prende il posto di quella di prima, senza la sua ora', () => {
  prova(task({ title: 'Riunione', due_date: '2026-12-28', due_time: '08:00', ...serie('ogni lunedì') }), 'Riunione ogni martedì', { title: 'Riunione', due_date: '2026-12-29', due_time: null, ...serie('ogni martedì') });
});
test('le etichette scritte si aggiungono', () => {
  prova(task({ title: 'Report', due_date: '2026-12-27', due_time: '10:00', labels: ['casa'] }), 'Report ogni mese %ufficio', { title: 'Report', due_date: '2026-12-26', due_time: null, ...serie('ogni mese'), labels: ['casa', 'ufficio'] });
});
test('una parola toccata resta nel titolo', () => {
  prova(task({ title: 'Pulire' }), 'Pulire sabato', { title: 'Pulire sabato' }, ['sabato']);
});
test('le parole già nel titolo non si rileggono', () => {
  const t = task({ title: 'Pulire sabato' });
  prova(t, 'Pulire sabato casa', { title: 'Pulire sabato casa' });
  prova(t, 'Pulire sabato casa domani', { title: 'Pulire sabato casa', due_date: '2026-12-27' });
  for (const title of ['Pulire sabato domenica alle 9 e alle 10 p1 p2', 'Avviso !30m prima', 'Festa «domani»', 'Spesa #Nuovo %x %x']) prova(task({ title }), title, { title });
});
test('solo una data: il titolo è vuoto e non si salva', () => {
  const { r } = modifica(task({ title: 'Riunione', due_date: '2026-12-27', due_time: '10:00' }), 'venerdì alle 18');
  assert.equal(r.title, '');
  assert.ok(r.tokens.length);
});
test('senza parole capite cambia solo il titolo', () => {
  prova(task({ title: 'Riunione', due_date: '2026-12-27', due_time: '10:00', priority: 2, ...serie('ogni giorno'), duration: 30, duration_unit: 'minute', deadline: '2026-12-30', assignees: [8] }), 'Riunione con Anna', { title: 'Riunione con Anna' });
});
test('p4 toglie la priorità', () => {
  prova(task({ title: 'Preventivo', priority: 1 }), 'Preventivo p4', { title: 'Preventivo', priority: 0 });
});
test('persone, durata e scadenza scritte', () => {
  prova(task({ title: 'Demo', due_date: '2026-12-27', due_time: '10:00', deadline: '2026-12-30', duration: 30, duration_unit: 'minute', assignees: [8] }), 'Demo +anna {31/12} per 45 minuti', { title: 'Demo', deadline: '2026-12-31', duration: 45, assignees: [8, 7] });
});
test('un avviso scritto segue l\'ora del task e non tocca la serie', () => {
  const t = task({ title: 'Demo', due_date: '2026-12-28', due_time: '15:00', ...serie('ogni lunedì') });
  assert.deepEqual(prova(t, 'Demo !14:00', { title: 'Demo' }).reminders, [{ type: 'notify', offset_min: 60 }]);
  assert.deepEqual(prova(t, 'Demo !30m prima', { title: 'Demo' }).reminders, [{ type: 'notify', offset_min: 30 }]);
  prova({ ...t, due_time: null }, 'Demo !14:00', { title: 'Demo', due_time: '14:00' });
  assert.deepEqual(prova(t, 'Demo giovedì alle 16 !15:00', { title: 'Demo', due_date: '2026-12-31', due_time: '16:00', ...NO }).reminders, [{ type: 'notify', offset_min: 60 }]);
});

test('le parole di prima restano testo anche quando il resto cambia', () => {
  for (const [title, testo] of [
    ['Cena domani sera', 'Cena domani'],
    ['Chiamare venerdì prossimo', 'Chiamare venerdì'],
    ['Riunione dalle 9 alle 10', 'Riunione alle 10'],
    ['Report lun domani', 'Report lun'],
    ['Pulire Sabato', 'Sabato pulire'],
  ]) prova(task({ title }), testo, { title: testo });
  // Con un altro progetto o un'altra ora le stesse parole diventano pezzi: erano già lì.
  prova(task({ title: 'Regalo +anna' }), 'Regalo +anna #Lavoro', { title: 'Regalo +anna', project_id: 'L' });
  const t = task({ title: 'Demo !14:00', due_date: '2026-12-28', due_time: '13:00' });
  const r = P.parseEdit(t.title, t.title, { ...base, due_date: t.due_date, due_time: '15:00', decided: { due_time: '15:00' } });
  assert.deepEqual([r.tokens, r.reminders], [[], []]);
});
test('una parola di prima scritta di nuovo, o cambiata, conta', () => {
  prova(task({ title: 'Pulire sabato' }), 'Pulire sabato casa sabato', { title: 'Pulire sabato casa', due_date: '2026-12-26' });
  prova(task({ title: 'Riunione alle 10:30' }), 'Riunione alle 10', { title: 'Riunione', due_date: '2026-12-27', due_time: '10:00' });
});
test('del titolo si ripulisce solo dove è uscita una parola', () => {
  for (const [title, testo] of [['iPhone da riparare', 'iPhone da riparare domani'], ['Di corsa al parco', 'Di corsa al parco domani'], ['iPhone, custodia', 'iPhone, domani, custodia']]) prova(task({ title }), testo, { title, due_date: '2026-12-27' });
  prova(task({ title: 'Che cosa comprare' }), 'Che cosa comprare p1', { title: 'Che cosa comprare', priority: 1 });
  prova(task({ title: 'chiama Mario' }), 'domani chiama Mario', { title: 'Chiama Mario', due_date: '2026-12-27' });
  prova(task({ title: 'Chiama Mario' }), 'Chiama Mario per domani', { title: 'Chiama Mario', due_date: '2026-12-27' });
});
test('«ogni sera» mostra il giorno da cui parte, non quello di prima', () => {
  const r = prova(task({ title: 'Diario', due_date: '2026-12-30' }), 'Diario ogni sera alle 18', { title: 'Diario', due_date: '2026-12-26', due_time: '18:00', ...M.settleRepeat({ repeat: 'FREQ=DAILY', repeat_text: 'ogni sera' }) });
  assert.match(r.tokens.find((x) => x.kind === 'time').label, /^Oggi/);
});
test("l'Avviso di serie di un task che c'è già", () => {
  const t = task({ title: 'Demo', id: 'x', due_date: '2026-12-28', due_time: '15:00' });
  const avvisi = (testo, altri = [], regola, campi = {}) => M.titleReminders({ ...t, ...campi }, P.parseEdit(testo, t.title, { ...base, due_date: t.due_date }), altri, 7, +now, regola).map((x) => [x.type, x.offset_min]);
  assert.deepEqual(avvisi('Demo alle 15'), [['notify', 0]]);
  assert.deepEqual(avvisi('Demo con Anna'), []);
  assert.deepEqual(avvisi('Demo alle 15', [{ id: 'r', user_id: 8 }]), []);
  // Ora tolta dal selettore: niente avviso. Cambiata dal selettore: resta.
  assert.deepEqual(avvisi('Demo alle 15', [], undefined, { due_time: null }), []);
  assert.deepEqual(avvisi('Demo alle 15', [], undefined, { due_time: '16:00' }), [['notify', 0]]);
  // Regola della Sezione: vale, ma un promemoria scritto per quell'ora ne prende il posto.
  assert.deepEqual(avvisi('Demo alle 15', [], 'alarm'), [['alarm', 0]]);
  assert.deepEqual(avvisi('Demo alle 15 !15:00', [], 'alarm'), []);
  assert.deepEqual(avvisi('Demo alle 15 !14:00', [], 'alarm'), [['alarm', 0]]);
});
test('entrando in una Sezione prevale tutto ciò che si è cambiato, anche svuotato', () => {
  assert.deepEqual(M.changedFields({ id: 'x', section_id: 's', due_date: null }, ['priority']), ['id', 'section_id', 'due_date', 'priority', 'due_time']);
  assert.deepEqual(M.changedFields({ labels: [] }), ['labels']);
  const t = task({ id: 'x', section_id: 's', status: 'todo', priority: 0 }), s = { id: 's', config: { rules: { priority: 2, remind: 'alarm' } } };
  assert.deepEqual(M.enterSection(t, s, '2026-12-26', { explicit: M.changedFields({ section_id: 's' }, ['priority', 'remind', 'remind_offset']) }).patch, {});
});

// Il campo dei sottotask: come subParse() e addSub(), dove un titolo vuoto non crea niente.
const sotto = (testo, ignore = []) => P.parse(testo, { ...base, projects: [], newProjects: false, ignore });
test('sottotask: solo data e ora non hanno un titolo', () => {
  for (const testo of ['venerdì alle 18', 'Sabato', '10:30', 'Ogni lunedì']) {
    const r = sotto(testo);
    assert.equal(r.title, '', testo);
    assert.ok(r.tokens.length, testo);
  }
});
test('sottotask: le parole toccate diventano il nome', () => {
  for (const testo of ['venerdì alle 18', 'Sabato', '10:30', 'Ogni lunedì']) {
    const tenute = [];
    for (let r; (r = sotto(testo, tenute)).tokens.length;) tenute.push(r.tokens[0].text);
    const r = sotto(testo, tenute);
    assert.deepEqual([r.title, r.due_date, r.due_time, r.repeat], [testo, null, null, 'none']);
  }
});
test('sottotask: con un nome si crea; progetto e sezione restano testo', () => {
  const r = sotto('domani alle 9 chiama Mario');
  assert.deepEqual([r.title, r.due_date, r.due_time], ['Chiama Mario', '2026-12-27', '09:00']);
  assert.equal(sotto('chiama Mario #Lavoro /Fatture domani').title, 'Chiama Mario #Lavoro /Fatture');
});

test('Le parole ai bordi del titolo di prima restano, anche se sembrano di collegamento', () => {
  const titolo = (testo, prima) => P.parseEdit(testo, prima, { now }).title;
  for (const [testo, prima, atteso] of [
    ['Vitamina A p1', 'Vitamina A', 'Vitamina A'],
    ['Piano A domani', 'Piano A', 'Piano A'],
    ['domani E poi vediamo', 'E poi vediamo', 'E poi vediamo'],
    ['Orario: domani', 'Orario:', 'Orario:'],
    ['domani iPhone da riparare', 'iPhone da riparare', 'iPhone da riparare'],
    ['Comprare pane, domani', 'Comprare pane', 'Comprare pane'],
    ['Vitamina A, domani', 'Vitamina A', 'Vitamina A'],
    ['Chiama Mario: p1', 'Chiama Mario', 'Chiama Mario'],
    ["domani l'Aquila", 'Aquila', "L'Aquila"],
    ['Vitamina A per domani', 'Vitamina A', 'Vitamina A'],
    ['Chiama Mario entro il domani', 'Chiama Mario', 'Chiama Mario'],
  ]) assert.equal(titolo(testo, prima), atteso, testo);
});

test('Una data tra virgolette che era nel titolo resta testo anche davanti a una parte del giorno', () => {
  const r = P.parseEdit('Leggere «domani» di sera x', 'Leggere «domani» di sera', { now });
  assert.deepEqual([r.title, r.due_date || null, r.due_time || null, r.reminders.length], ['Leggere «domani» di sera x', null, null, 0]);
});
