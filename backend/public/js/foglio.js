// Salvataggio alla chiusura del Foglio del task nell'app Android (#97,
// punto E della spec #89, T9 #47): il foglio non ha Salva.
//   - modifiche: i valori del modulo all'apertura (istantanea) e quelli alla
//     chiusura → solo i campi cambiati, con l'id del task, oppure null se
//     non è cambiato niente (allora non si salva e non compare lo snackbar);
//   - daSalvare: le stesse modifiche, con data e avviso messi d'accordo;
//   - ripristino: il task com'era all'apertura e le modifiche salvate → i
//     valori da rimettere per Annulla, solo per quei campi.
// Vuoto, null e assente valgono uguale; liste e oggetti si confrontano per
// contenuto (le chiavi di un oggetto in qualsiasi ordine).
// Pura, senza DOM: la usano app.js e i test (Node).
(function (root, factory) {
  const m = factory();
  if (typeof module === 'object' && module.exports) module.exports = m;
  else root.RaptorFoglio = m;
})(typeof self !== 'undefined' ? self : this, function () {
  const norma = (v) => {
    if (v === undefined || v === '') return null;
    if (Array.isArray(v)) return v.map(norma);
    if (v && typeof v === 'object') return Object.keys(v).sort().map((k) => [k, norma(v[k])]);
    return v;
  };
  const uguali = (a, b) => JSON.stringify(norma(a)) === JSON.stringify(norma(b));

  function modifiche(istantanea, modulo) {
    if (!istantanea || !modulo) return null;
    const out = {};
    for (const k of Object.keys(modulo)) if (k !== 'id' && !uguali(istantanea[k], modulo[k])) out[k] = modulo[k];
    return Object.keys(out).length ? { id: modulo.id ?? istantanea.id, ...out } : null;
  }

  // Data, ora e inizio dipendono l'uno dall'altro: cambiato uno, o un promemoria che vuole
  // un giorno (avviso: i promemoria non sono campi del modulo), valgono come
  // li corregge «sistema» (M.settleWhen). Se non se ne tocca nessuno restano com'erano,
  // anche se non in regola: chi cambia il titolo non deve cambiare la data.
  const QUANDO = ['due_date', 'due_time', 'start_date'];
  function daSalvare(istantanea, modulo, sistema, avviso = false) {
    const m = modifiche(istantanea, modulo);
    if (!modulo || !avviso && (!m || !QUANDO.some((k) => k in m))) return m;
    const giusto = sistema(modulo);
    // «Rimanda» può lasciare l'inizio dopo la data: si toglie solo se è cambiato lui o la data.
    if (!(m && 'start_date' in m) && uguali(giusto.due_date, istantanea.due_date)) giusto.start_date = modulo.start_date;
    return modifiche(istantanea, giusto);
  }

  function ripristino(prima, mod) {
    const out = { id: mod.id };
    for (const k of Object.keys(mod)) if (k !== 'id') out[k] = prima[k] === undefined ? null : prima[k];
    return out;
  }

  return { modifiche, daSalvare, ripristino };
});
