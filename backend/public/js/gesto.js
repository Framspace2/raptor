// Gesto dei fogli dal basso (#91, regole di T9 #47), nell'app Android, nel
// browser del telefono e nella PWA (#104): da un
// trascinamento verticale decide se il foglio va a metà schermo, a tutto
// schermo, si chiude, o se il gesto è dello scorrimento del contenuto.
//   - su (dalla maniglia o dal contenuto) porta a tutto schermo;
//   - giù dalla maniglia chiude sempre;
//   - giù dal contenuto chiude, o torna a metà da tutto schermo, solo se il
//     contenuto è in cima; altrimenti scorre.
// Un foglio senza la metà schermo è sempre «tutto» e tirato giù si chiude.
// Pura, senza DOM: la usano app.js e i test (Node).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorGesto = m;
})(typeof self !== 'undefined' ? self : this, function () {
  // Distanze in px CSS, velocità in px/ms.
  // Sotto PRESA il dito non ha ancora scelto una direzione: chi aggancia il
  // gesto aspetta di superarla prima di chiedere l'esito.
  const PRESA = 8;
  // Al rilascio il foglio cambia stato se è stato trascinato almeno SOGLIA,
  // circa un quarto della metà schermo di un telefono: meno torna com'era.
  const SOGLIA = 80;
  // Uno scatto veloce nella stessa direzione vale anche se corto, ma non
  // sotto SCATTO, perché un tocco un po' mosso non chiuda il foglio.
  const VELOCE = 0.5;
  const SCATTO = 24;
  // Dito fermo da più di PAUSA ms prima del rilascio: la velocità dell'ultimo
  // movimento è vecchia e non vale come scatto.
  const PAUSA = 100;

  // Velocità da usare al rilascio, a ms dall'ultimo movimento del dito.
  function velocita(vy, ms) {
    return ms > PAUSA ? 0 : vy;
  }

  // stato: 'meta' | 'tutto' (com'è il foglio all'inizio del gesto)
  // origine: 'maniglia' | 'contenuto'
  // dy: spostamento verticale dall'inizio, positivo verso il basso (≠ 0)
  // vy: velocità verticale al rilascio, stesso verso di dy (0 se non si sa)
  // scrollTop: scorrimento del contenuto all'inizio del gesto
  // meta: se il foglio ha la metà schermo
  // scorrevole: se il foglio ha contenuto che scorre verso l'alto
  // Esito: 'scorri' (il gesto è del contenuto), oppure 'meta', 'tutto',
  // 'chiudi'. Un esito uguale a stato vuol dire che il foglio torna com'era.
  function esito({ stato, origine, dy, vy = 0, scrollTop = 0, meta = false, scorrevole = true }) {
    const giu = dy > 0;
    if (origine === 'contenuto') {
      // Giù col contenuto scorso: si torna su nel contenuto.
      if (giu && scrollTop > 0) return 'scorri';
      // Su quando il foglio è già alto quanto può: il contenuto scorre se c'è,
      // altrimenti il gesto resta sul foglio e non sposta la schermata dietro.
      if (!giu && (stato === 'tutto' || !meta)) return scorrevole ? 'scorri' : stato;
    }
    const d = Math.abs(dy);
    const lungo = d >= SOGLIA || (d >= SCATTO && Math.abs(vy) >= VELOCE && Math.sign(vy) === Math.sign(dy));
    if (!lungo) return stato;
    if (!giu) return meta ? 'tutto' : stato;
    if (origine === 'maniglia' || !meta || stato === 'meta') return 'chiudi';
    return 'meta';
  }

  // Decide se un tocco appena mosso va agganciato dal foglio.
  // dx, dy: spostamento dall'inizio
  // campo: se parte da un campo editabile
  // rigaSingola: se il campo è un <input> su una sola riga
  // Esito: 'presto' (sotto PRESA), 'no' (orizzontale o campo multilinea), 'si'.
  function prendi({ dx = 0, dy = 0, campo = false, rigaSingola = false }) {
    if (Math.abs(dx) < PRESA && Math.abs(dy) < PRESA) return 'presto';
    if (Math.abs(dx) > Math.abs(dy)) return 'no';
    if (campo && !rigaSingola) return 'no';
    return 'si';
  }

  // Tira giù per sincronizzare (#93, T6 #44): una lista o Naviga trascinata
  // verso il basso di almeno TIRA px, partendo col contenuto in cima.
  const TIRA = 70;
  // scrollTop: scorrimento del contenuto all'inizio del gesto
  // dx, dy: spostamento dall'inizio, dy positivo verso il basso
  // Esito: 'presto' (il dito non ha ancora scelto una direzione), 'no' (il
  // gesto non è un tira giù: scorrimento, swipe orizzontale, verso l'alto),
  // 'tira' (sotto la soglia), 'sincronizza' (oltre la soglia).
  function tiraGiu({ scrollTop = 0, dx = 0, dy = 0 }) {
    if (scrollTop > 0) return 'no';
    if (Math.abs(dx) < PRESA && Math.abs(dy) < PRESA) return 'presto';
    if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) return 'no';
    return dy >= TIRA ? 'sincronizza' : 'tira';
  }

  // Trascinando vicino a un bordo il contenitore scorre da solo. Chi prende
  // qualcosa che sta già lì non chiede di scorrere: su ogni asse si comincia
  // solo quando il dito esce dalla fascia, o fa almeno USCITA px verso il bordo.
  const USCITA = 16;
  // p: dove sta il dito; da: dove ha preso; a, b: gli estremi del contenitore
  // libero: true se in questo trascinamento lo scorrimento è già permesso
  // Torna { v, libero }: v in px/ms, 0 lontano dai bordi, negativa verso a.
  function spinta({ p, da, a, b, largo = 56, libero = false }) {
    const f = p < a + largo ? p - a - largo : p > b - largo ? p - b + largo : 0;
    if (!libero && f && (p - da) * Math.sign(f) < USCITA) return { v: 0, libero: false };
    return { v: Math.max(-1, Math.min(1, f / largo)) * 0.7, libero: true };
  }

  return { esito, prendi, velocita, tiraGiu, spinta, USCITA, PRESA, SOGLIA, VELOCE, SCATTO, PAUSA, TIRA };
});
