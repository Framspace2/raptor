// Barra di navigazione personalizzabile dell'app Android (#94, T12 #80):
// dal valore grezzo di localStorage «raptor.navbar» (stringa o null) una
// barra sempre valida, { pulsanti, piu }.
//   - pulsanti ammessi: oggi, prossimi, sveglie, inarrivo, cerca, filtri,
//     ognuno una volta (si tiene il primo); gli sconosciuti si scartano;
//   - naviga c'è sempre, in fondo, ovunque fosse scritta;
//   - da MIN a MAX pulsanti, naviga compresa: oltre MAX si tengono i primi;
//   - piu: 'sinistra' | 'centro' | 'destra'; altro → 'destra';
//   - chiave assente, illeggibile o con meno di MIN pulsanti validi → la
//     barra di serie, + a destra compreso.
// Pura, senza DOM: la usano app.js e i test (Node).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorBarra = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const NOMI = { oggi: 'Oggi', prossimi: 'Prossimi', sveglie: 'Sveglie', inarrivo: 'In arrivo', cerca: 'Cerca', filtri: 'Filtri ed etichette', naviga: 'Naviga' };
  const SCELTI = ['oggi', 'prossimi', 'sveglie', 'inarrivo', 'cerca', 'filtri'];
  const POSIZIONI = ['sinistra', 'centro', 'destra'];
  const MIN = 3, MAX = 5;
  const diSerie = () => ({ pulsanti: ['oggi', 'prossimi', 'sveglie', 'naviga'], piu: 'destra' });

  function barra(grezzo) {
    let v;
    try { v = typeof grezzo === 'string' ? JSON.parse(grezzo) : null; } catch { v = null; }
    if (!v || typeof v !== 'object' || !Array.isArray(v.pulsanti)) return diSerie();
    const pulsanti = [];
    for (const p of v.pulsanti) if (SCELTI.includes(p) && !pulsanti.includes(p)) pulsanti.push(p);
    if (pulsanti.length + 1 < MIN) return diSerie();
    return { pulsanti: [...pulsanti.slice(0, MAX - 1), 'naviga'], piu: POSIZIONI.includes(v.piu) ? v.piu : 'destra' };
  }

  // Il menu ⋯ toglie un pulsante solo se non è naviga e la barra ne ha più di MIN.
  const puoTogliere = (b, p) => p !== 'naviga' && b.pulsanti.length > MIN;
  // «Aggiungi» c'è sotto MAX pulsanti e propone quelli che mancano.
  const puoAggiungere = (b) => b.pulsanti.length < MAX;
  const mancanti = (b) => SCELTI.filter((p) => !b.pulsanti.includes(p));

  return { barra, puoTogliere, puoAggiungere, mancanti, diSerie, NOMI, SCELTI, POSIZIONI, MIN, MAX };
});
