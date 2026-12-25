Scrivere un task è più veloce e le ripetizioni sono più ricche. Arrivano la durata, il calendario a ore e i filtri personali.

## Cosa cambia

### Modifiche incompatibili
- feat!: nella scrittura veloce cambiano alcuni simboli. I task già salvati restano come sono; cambia solo come si scrivono quelli nuovi

  | Prima | Ora |
  |---|---|
  | `*etichetta` | `%etichetta` |
  | `@persona` | `+persona` |
  | `!1`, `!2`, `!3` | `p1`, `p2`, `p3` |
  | `avvisami 30 min prima` | `!30m prima` |
  | `#casa#bagno` | `#bagno` |

  Non si riconoscono più «avvisami» senza anticipo, «urgente», i luoghi («quando arrivo a casa») e `mar` per martedì (ora `mart`): restano nel titolo.
- feat!: cambia anche la ricerca: `%etichetta` al posto di `*etichetta`, `p1` di `!1`, `assegnata a: nome` di `@nome`, `scaduta` di `ritardo`, `7 giorni` di `settimana`, `nessuna data` di `senza data`. `##casa` comprende i sottoprogetti, `#casa` no. Più criteri si uniscono con `&`

### Novità
- feat: ripetizioni con più giorni della settimana, «il secondo martedì del mese», una fine, e «ogni!» per contare dal completamento
- feat: con un server aggiornato, le ripetizioni estese si sincronizzano anche con Google, Outlook e CalDAV
- feat: «ogni mese», «ogni settimana» e «ogni anno» seguono la data del task: se lo sposti, si riparte dal giorno nuovo. Per un giorno fisso scrivi «ogni 25» o «ogni 31», che dopo un mese corto torna al 31
- feat: «ogni giorno per 2 settimane» finisce da sola, e «!30m» accanto a una data avvisa fra 30 minuti
- feat(web): cercando un testo, i completati si aprono con «Cerca nei completati»
- feat: data, ora e ripetizione in un solo selettore
- feat: scrittura veloce con %etichetta, +persona, /sezione, p1–p4, «!» per i promemoria, {scadenza} e durata
- feat(web): nell’Aggiunta rapida puoi scrivere la Descrizione di un task o di un evento
- feat: durata dei task e calendario a ore, dove task ed eventi si spostano e si ridimensionano
- feat: la vista (Elenco, Kanban, Gantt o Calendario) si salva sul progetto ed è la stessa per tutti e su ogni dispositivo. I progetti nuovi partono da Elenco. Quelli che hai già tengono la vista in cui li vedeva il proprietario; se non c'è, quelli con colonne proprie restano in Kanban e gli altri si aprono in Elenco, o nell'ultima vista usata sul dispositivo
- feat: filtri personali in Elenco, Bacheca e Calendario. Prendono il posto delle ricerche salvate sul telefono, che si tolgono

### Correzioni
- fix: un task ripetuto e scaduto, quando lo completi, passa a un giorno dopo oggi e non ricompare subito
- fix: «ogni 29», «ogni 30» e «ogni 31» tornano al loro giorno dopo un mese corto. «Ogni 29 febbraio», negli altri anni, cade il 28 e non il 1° marzo
- fix: «ogni 3 giorni» o «ogni settimana», completati in ritardo, ripartono dal giorno in cui li completi
- fix: «1/2 kg» e «2-3 mele» non diventano date, e il # dentro un indirizzo non crea un progetto

Se il tuo server è ancora alla versione di prima, ripetizioni nuove, task con una durata, filtri e viste dei progetti restano sul telefono e partono quando si aggiorna.

Scarica `raptor.apk` qui sotto e installalo sul telefono: Raptor ti avviserà quando sarà disponibile un aggiornamento.

**Elenco completo**: https://github.com/ranzaWARE/raptor/compare/android-v0.5.0...android-v0.6.0
