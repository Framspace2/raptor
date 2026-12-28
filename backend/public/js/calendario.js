// Calendario espandibile di Prossimi nell'app Android (#103):
// striscia settimanale L–D scorrevole e griglia continua a 5 settimane tra i mesi.
// Pura, senza DOM: la usano app.js e i test (Node), riusando gli helper locali di model.js.
(function (root, factory) {
  const m = factory(typeof module === 'object' && module.exports ? require('./model.js') : root.RaptorModel);
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorCalendario = m;
})(typeof self !== 'undefined' ? self : this, function (M) {
  const MESI = [
    'Gennaio', 'Febbraio', 'Marzo', 'Aprile', 'Maggio', 'Giugno',
    'Luglio', 'Agosto', 'Settembre', 'Ottobre', 'Novembre', 'Dicembre',
  ];

  // Costanti del gesto verticale sulla maniglia (.calGrab) in px CSS e px/ms.
  const SOGLIA = 44;
  const SCATTO = 20;
  const VELOCE = 0.45;
  const PRESA = 8;
  const RIGHE_GRIGLIA = 5;

  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');

  // Lunedì YYYY-MM-DD della settimana ISO (L–D) che contiene ymdStr.
  function lunediDi(ymdStr) {
    const d = M.parseYmd(ymdStr);
    return M.addDays(ymdStr, -(M.isoDow(d) - 1));
  }

  // Costruisce una settimana L–D a partire dal suo lunedì.
  function settimanaDi(lunediStr) {
    const giorni = [];
    for (let i = 0; i < 7; i++) {
      const ymdStr = i === 0 ? lunediStr : M.addDays(lunediStr, i);
      const d = M.parseYmd(ymdStr);
      const giorno = d.getDate();
      const mese = d.getMonth();
      const anno = d.getFullYear();
      const primoDelMese = giorno === 1;
      giorni.push({
        ymd: ymdStr,
        giorno,
        mese,
        anno,
        primoDelMese,
        meseBreve: primoDelMese ? cap(M.MESI_B[mese]) : '',
        meseAlt: ((anno * 12 + mese) % 2) === 1,
        weekend: i === 5 || i === 6,
      });
    }
    return { lunedi: lunediStr, giorni };
  }

  // Finestra di settimane consecutive attorno al lunedì di centroYmd.
  function finestraSettimane(centroYmd, prima = 12, dopo = 12) {
    const centro = lunediDi(centroYmd);
    const settimane = [];
    for (let i = -prima; i <= dopo; i++) {
      settimane.push(settimanaDi(i === 0 ? centro : M.addDays(centro, i * 7)));
    }
    const da = settimane[0].giorni[0].ymd;
    const a = settimane[settimane.length - 1].giorni[6].ymd;
    return { centro, da, a, settimane, indiceCentro: prima };
  }

  // Mese e anno per la striscia settimanale: se sel cade nella settimana vale il suo mese,
  // altrimenti decide il giovedì (mese maggioritario della settimana ISO).
  function meseSettimana(lunediStr, sel = null) {
    const fine = M.addDays(lunediStr, 6);
    const rif = sel && sel >= lunediStr && sel <= fine ? sel : M.addDays(lunediStr, 3);
    const d = M.parseYmd(rif);
    const anno = d.getFullYear();
    const mese = d.getMonth();
    return { anno, mese, testo: `${MESI[mese]} ${anno}` };
  }

  // Mese e anno per la griglia espansa di `visibili` righe: usa la settimana centrale visibile.
  function meseGriglia(settimane, indiceAlto, visibili = RIGHE_GRIGLIA) {
    if (!settimane.length) return { anno: 0, mese: 0, testo: '' };
    const i = Math.min(settimane.length - 1, Math.max(0, indiceAlto + Math.floor(visibili / 2)));
    return meseSettimana(settimane[i].lunedi, null);
  }

  // Indice della prima riga da mostrare all'apertura della griglia, così il mese corrente
  // della settimana in vista appare ordinato dall'inizio quando rientra nelle `visibili` righe.
  function indiceInizioMese(settimane, lunediVista, visibili = RIGHE_GRIGLIA) {
    if (!settimane.length) return 0;
    const maxIdx = Math.max(0, settimane.length - visibili);
    let idxVista = settimane.findIndex((s) => s.lunedi === lunediVista);
    if (idxVista < 0) idxVista = Math.floor(settimane.length / 2);

    const { anno, mese } = meseSettimana(settimane[idxVista].lunedi, null);
    const primoGiorno = M.ymd(new Date(anno, mese, 1));
    const lunediPrimo = lunediDi(primoGiorno);
    const idxPrimo = settimane.findIndex((s) => s.lunedi === lunediPrimo);

    if (idxPrimo >= 0 && idxVista >= idxPrimo && idxVista <= idxPrimo + visibili - 1) {
      return Math.min(idxPrimo, maxIdx);
    }
    return Math.max(0, Math.min(idxVista - 1, maxIdx));
  }

  // Settimana da mostrare chiudendo la griglia, fra le righe visibili: quella del giorno
  // toccato nel mese, se no quella da cui si era aperta, se no quella del giorno già
  // scelto; se si è scorso altrove, la riga centrale. apertura: { lunedi, sel }.
  function settimanaAllaChiusura({ settimane, indiceAlto, sel = null, apertura = null, visibili = RIGHE_GRIGLIA }) {
    const righe = settimane.slice(indiceAlto, indiceAlto + visibili).map((s) => s.lunedi);
    const scelta = sel && lunediDi(sel), partenza = apertura && apertura.lunedi;
    const toccato = apertura && sel !== apertura.sel ? scelta : null;
    return [toccato, partenza, scelta].find((l) => l && righe.includes(l)) || righe[Math.min(2, righe.length - 1)] || null;
  }

  // Visibilità dell'icona «Torna a oggi» accanto all'intestazione del mese.
  function mostraTornaOggi({ settimanaVista, oggi, sel = null, espanso = false, visibili = RIGHE_GRIGLIA }) {
    const settOggi = lunediDi(oggi);
    const altroSel = sel != null && sel !== oggi;
    if (!espanso) return settimanaVista !== settOggi || altroSel;
    const settFine = M.addDays(settimanaVista, (visibili - 1) * 7);
    return settOggi < settimanaVista || settOggi > settFine || altroSel;
  }

  // Esito del gesto verticale sulla maniglia: true = espanso, false = compatto.
  function esitoManiglia({ espanso, dy, vy = 0 }) {
    if (!espanso) return dy >= SOGLIA || (dy >= SCATTO && vy >= VELOCE);
    return !(-dy >= SOGLIA || (-dy >= SCATTO && vy <= -VELOCE));
  }

  // Altezza del calendario e scorrimento della griglia durante il trascinamento verticale.
  // In apertura (espanso: false) interpola tra la riga della settimana in vista (idxVista)
  // e l'inizio del mese (idxAlto) così la settimana di partenza resta sempre visibile.
  function statoTrascinamento({ espanso, dy, rowH, idxVista = 0, idxAlto = 0, visibili = RIGHE_GRIGLIA }) {
    const minH = rowH;
    const maxH = rowH * visibili;
    const maxDelta = maxH - minH;
    if (!espanso) {
      const h = Math.max(minH, Math.min(maxH, minH + Math.max(0, dy)));
      const p = maxDelta > 0 ? (h - minH) / maxDelta : 1;
      const scrollTop = (idxVista + (idxAlto - idxVista) * p) * rowH;
      return { h, scrollTop };
    }
    const h = Math.max(minH, Math.min(maxH, maxH + Math.min(0, dy)));
    return { h, scrollTop: null };
  }

  // True quando lo scorrimento si è avvicinato a un estremo della finestra.
  function serveRicentrare(indice, totale, margine = 3) {
    return indice < margine || indice >= totale - margine;
  }

  const minutes = (time) => {
    const [hour, minute] = time.split(':').map(Number);
    return hour * 60 + minute;
  };
  const timeAt = (minute) => {
    const m = ((minute % 1440) + 1440) % 1440;
    return [Math.floor(m / 60), m % 60].map((n) => String(n).padStart(2, '0')).join(':');
  };
  const slot = (ratio) => Math.max(0, Math.min(1425, Math.round(ratio * 96) * 15));

  const canDropTask = (task, minute) => minute === null || task?.duration_unit !== 'day';

  function taskSpan(t) {
    if (!t.due_time || t.duration_unit === 'day') return null;
    const start = minutes(t.due_time);
    return { start, end: start + (t.duration || 15) };
  }

  function eventSpan(e, occurrence, day) {
    if (!e.start_time) return null;
    const first = minutes(e.start_time);
    const length = eventLength(e);
    const offset = M.daysBetween(occurrence, day) * 1440;
    return { start: Math.max(0, first - offset), end: Math.min(1440, first + length - offset) };
  }

  function eventLength(e) {
    if (!e.start_time) return (M.daysBetween(e.start_date, M.evEnd(e)) + 1) * 1440;
    if (!e.end_time) return 60;
    return Math.max(1, M.daysBetween(e.start_date, M.evEnd(e)) * 1440 + minutes(e.end_time) - minutes(e.start_time));
  }
  function eventPatch(e, day, minute, length = eventLength(e)) {
    if (minute === null) {
      const days = e.start_time ? Math.ceil(length / 1440) : M.daysBetween(e.start_date, M.evEnd(e)) + 1;
      return { start_date: day, start_time: null, end_date: M.addDays(day, days - 1), end_time: null };
    }
    const end = minute + (e.start_time ? length : 30);
    return { start_date: day, start_time: timeAt(minute), end_date: M.addDays(day, Math.floor(end / 1440)), end_time: timeAt(end) };
  }

  // Dove comincia ciò che si trascina dal pezzo del giorno origin: quello dopo la
  // mezzanotte non è l'inizio, e si sposta di quanto si è mosso il dito.
  function dropStart(start, occ, origin, day, minute) {
    const shift = M.daysBetween(occ, origin);
    if (minute === null || !start || shift <= 0) return { day: M.addDays(day, -shift), minute };
    const total = minutes(start) + minute + M.daysBetween(origin, day) * 1440, days = Math.floor(total / 1440);
    return { day: M.addDays(occ, days), minute: total - days * 1440 };
  }

  function overlap(blocks) {
    const sorted = [...blocks].sort((a, b) => a.start - b.start || b.end - a.end);
    const out = [];
    let cluster = [], ends = [], until = 0;
    const finish = () => {
      for (const block of cluster) block.lanes = ends.length;
      cluster = []; ends = []; until = 0;
    };
    for (const source of sorted) {
      if (source.start >= until) finish();
      const block = { ...source };
      block.lane = ends.findIndex((end) => end <= block.start);
      if (block.lane < 0) block.lane = ends.length;
      ends[block.lane] = block.end;
      until = Math.max(until, block.end);
      cluster.push(block);
      out.push(block);
    }
    finish();
    return out;
  }

  // Per i task il modello conserva la prossima volta, non una lista di eccezioni.
  // Una volta futura estratta lascia un tratto prima e uno dopo, con il passo
  // ancorato alle date originali. Se è la prima volta, il ramo originale
  // riprende dalla prossima data e si crea una copia per la volta spostata.
  function splitTask(task, occurrence) {
    const { due_date, repeat } = task;
    const later = M.nextDue(due_date, repeat, M.stepOf(task), occurrence);
    const baseRule = M.settleRepeat(task).repeat.replace(/;UNTIL=\d{8}/, '');
    const before = M.addDays(occurrence, -1).replace(/-/g, '');
    return {
      series: due_date < occurrence ? { repeat: baseRule + ';UNTIL=' + before, repeat_text: null } : null,
      tail: later ? { due_date: later } : null,
    };
  }

  return {
    MESI, minutes, timeAt, slot, canDropTask, taskSpan, eventSpan, eventLength, eventPatch, dropStart, overlap, splitTask,
    SOGLIA,
    SCATTO,
    VELOCE,
    PRESA,
    RIGHE_GRIGLIA,
    lunediDi,
    settimanaDi,
    finestraSettimane,
    meseSettimana,
    meseGriglia,
    indiceInizioMese,
    settimanaAllaChiusura,
    mostraTornaOggi,
    esitoManiglia,
    statoTrascinamento,
    serveRicentrare,
  };
});
