// Dati di esempio per le schermate della guida: tre persone, progetti con
// sottoprogetti, etichette, assegnati, dipendenze, eventi e sveglie.
// Le date sono relative a oggi, così le schermate restano sempre «attuali».
// Uso: BASE=http://localhost:3300 node docs/screenshots/dati.js
const BASE = process.env.BASE || 'http://localhost:3300';
const PASS = 'password-della-guida';

const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return ymd(d); };
let seq = 0;
const id = (p) => `${p}-guida-${String(++seq).padStart(4, '0')}`;

function client() {
  let cookie = '';
  return async (p, body, method) => {
    const res = await fetch(BASE + p, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined, redirect: 'manual',
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const j = await res.json().catch(() => null);
    if (res.status >= 400) throw new Error(`${p}: ${res.status} ${JSON.stringify(j)}`);
    return j;
  };
}

(async () => {
  const anna = client();
  await anna('/api/setup', { username: 'anna', password: PASS, displayName: 'Anna Rossi' });
  const users = {};
  for (const [u, n] of [['luca', 'Luca Bianchi'], ['sara', 'Sara Conti']]) {
    const r = await anna('/api/admin/users', { username: u, password: PASS, displayName: n });
    users[u] = r.user?.id ?? r.id ?? (r.users || []).find((x) => x.username === u)?.id;
  }
  const me = (await anna('/api/me')).user.id;
  const now = Date.now();

  const P = {};
  const proj = (key, name, color, parent) => { P[key] = { id: id('p'), name, color, parent_id: parent ? P[parent].id : null, position: seq, updated_at: now }; };
  proj('casa', 'Casa', '#5b8c5a');
  proj('bagno', 'Bagno', '#0f766e', 'casa');
  proj('sito', 'Sito web', '#2f6f9f');
  proj('ufficio', 'Trasloco ufficio', '#d98c00');
  proj('pers', 'Personale', '#6b4f9c');

  // Le sezioni di Sito web: le colonne del Kanban.
  const S = {};
  for (const [key, name] of [['fare', 'Da fare'], ['corso', 'In corso'], ['rivedere', 'Da rivedere']]) {
    S[key] = { id: id('s'), project_id: P.sito.id, name, position: seq, created_at: now, updated_at: now };
  }

  const T = [];
  const task = (title, o = {}) => { const t = { id: id('t'), title, project_id: o.p ? P[o.p].id : null, status: o.status || 'todo', position: seq,
    due_date: o.due ?? null, due_time: o.time || null, start_date: o.start || null, priority: o.pri || 0, labels: o.labels || null,
    assignees: o.who ? o.who.map((w) => (w === 'io' ? me : users[w])) : null, parent_id: o.parent || null, notes: o.notes || '',
    repeat: o.repeat || 'none', remind: o.remind || 'none', remind_offset: o.offset || 0, deps: o.deps || null, section_id: o.sez ? S[o.sez].id : null,
    completed_at: o.status === 'done' ? now - 3600e3 : null, created_at: now - 86400e3 * 3, updated_at: now }; T.push(t); return t; };

  // Oggi e ritardi
  task('Chiamare l\'idraulico per il preventivo', { p: 'bagno', due: day(0), time: '09:30', pri: 1, remind: 'notify', offset: 10, labels: ['telefono'] });
  const pres = task('Preparare la presentazione del lunedì', { p: 'sito', due: day(0), time: '11:00', pri: 2, who: ['io'], sez: 'corso', labels: ['urgente'], remind: 'notify', offset: 30 });
  task('Raccogliere le foto dei prodotti', { parent: pres.id, p: 'sito', status: 'done' });
  task('Scrivere i testi delle slide', { parent: pres.id, p: 'sito' });
  task('Provare la demo', { parent: pres.id, p: 'sito' });
  task('Pagare la bolletta della luce', { p: 'pers', due: day(-2), pri: 1, labels: ['soldi'] });
  task('Palestra', { p: 'pers', due: day(0), time: '18:30', repeat: 'weekly' });
  task('Comprare il latte', { due: day(0) });
  task('Rispondere alle mail', { due: day(0), time: '16:00', repeat: 'weekdays', status: 'done' });

  // Prossimi
  task('Scegliere le piastrelle', { p: 'bagno', due: day(2), labels: ['negozio'], who: ['luca'] });
  task('Revisione dell\'auto', { p: 'pers', due: day(5), time: '08:00', remind: 'alarm' });
  task('Compleanno di Giulia', { p: 'pers', due: day(9), repeat: 'yearly', labels: ['regalo'] });

  // Sito web: Kanban, assegnati, dipendenze, Gantt
  const a = task('Bozza della home page', { p: 'sito', start: day(-3), due: day(1), who: ['sara'], sez: 'corso', status: 'doing', labels: ['grafica'] });
  const b = task('Testi delle pagine prodotto', { p: 'sito', start: day(1), due: day(4), who: ['luca'], deps: [a.id], sez: 'fare', labels: ['testi'] });
  const c = task('Revisione e pubblicazione', { p: 'sito', start: day(5), due: day(7), who: ['io'], deps: [b.id], sez: 'rivedere', pri: 1 });
  task('Comprare il dominio', { p: 'sito', sez: 'rivedere', status: 'done', who: ['io'] });
  task('Modulo contatti', { p: 'sito', sez: 'fare', start: day(2), due: day(5), who: ['sara'], labels: ['sviluppo'] });
  task('Foto del team', { p: 'sito', sez: 'fare', due: day(6), who: ['luca'] });
  void c;

  // Trasloco ufficio
  task('Prenotare il furgone', { p: 'ufficio', due: day(3), who: ['luca'], pri: 2 });
  task('Etichettare gli scatoloni', { p: 'ufficio', due: day(4), labels: ['magazzino'] });
  task('Spostare la connessione internet', { p: 'ufficio', due: day(8), who: ['sara'], pri: 1 });
  task('Ordinare le scrivanie', { p: 'ufficio', status: 'done' });

  // Casa
  task('Tagliare l\'erba', { p: 'casa', due: day(6) });
  task('Smontare il vecchio lavandino', { p: 'bagno', due: day(4), labels: ['fai-da-te'] });

  const E = [
    { id: id('e'), title: 'Riunione settimanale', start_date: day(0), start_time: '14:00', end_date: day(0), end_time: '15:00', location: 'Sala grande', color: '#2f6f9f', repeat: 'weekly', created_at: now, updated_at: now },
    { id: id('e'), title: 'Dentista', start_date: day(3), start_time: '17:00', end_date: day(3), end_time: '17:45', color: '#c0392b', created_at: now, updated_at: now },
  ];
  // La settimana dopo, per il calendario a ore: cade negli stessi giorni quando si fanno le schermate.
  const lun = (8 - new Date().getDay()) % 7 || 7;
  for (const [title, g, da, al, color] of [['Consegna delle bozze', 0, '10:00', '11:00', '#2f6f9f'], ['Intervista al cliente', 1, '09:00', '10:30', '#d98c00'], ['Chiamata con la tipografia', 2, '11:30', '12:15', '#6b4f9c'], ['Prova della demo', 3, '15:00', '16:30', '#0f766e'], ['Pubblicazione', 4, '09:30', '10:30', '#c0392b']]) {
    E.push({ id: id('e'), title, project_id: P.sito.id, start_date: day(lun + g), start_time: da, end_date: day(lun + g), end_time: al, color, created_at: now, updated_at: now });
  }
  const A = [
    { id: id('a'), label: 'Sveglia', time: '06:45', days: '12345', enabled: 1, created_at: now, updated_at: now },
    { id: id('a'), label: 'Weekend', time: '08:30', days: '67', enabled: 0, created_at: now, updated_at: now },
  ];

  await anna('/api/sync', { since: 0, projects: Object.values(P), sections: Object.values(S), tasks: [], events: E, alarms: A });
  for (const k of ['sito', 'ufficio']) {
    await anna(`/api/projects/${P[k].id}/members`, { username: 'luca', role: 'write' });
    await anna(`/api/projects/${P[k].id}/members`, { username: 'sara', role: 'write' });
  }
  // order: 1 dice al server che conosciamo sezioni e posizioni.
  await anna('/api/sync', { since: 0, order: 1, rrule: 1, tasks: T });
  console.log(JSON.stringify({ projects: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, v.id])), pres: pres.id, gantt: a.id }));
})().catch((e) => { console.error(e); process.exit(1); });
