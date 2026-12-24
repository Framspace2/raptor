# 0010 · Aggiornamento automatico del server

## Stato
Accettata, dicembre 2026. Issue #166, #173, #199. I numeri 0001–0009 sono di decisioni che arrivano con altri rami.

## Contesto
`aggiorna.sh` gira ogni ora sui server installati con `installa.sh`, senza nessuno davanti. Seguiva i tag `v*`: un tag spinto a mano, o creato prima della fine dei test, arrivava ovunque. Spostava il codice e poi ricostruiva: se la build falliva, al giro dopo il codice era già nuovo e non ritentava più. Se la versione nuova non partiva, Raptor restava giù.

Tornare indietro non è solo rimettere il codice: le migrazioni del database non si annullano, e una versione vecchia rifiuta uno schema più nuovo.

## Decisione
- **Si seguono le release, non i tag.** La versione da installare è `releases/latest` di GitHub, che esce dopo i test, l'avvio di prova dell'immagine e la sua pubblicazione su ghcr.io. Se GitHub non risponde il giro si salta: niente ripiego sui tag.
- **La release è l'ultimo passo della pubblicazione**, perché crea il tag: se un passo prima fallisce, il tag non c'è e basta rilanciare il job. Un job vecchio, rilanciato quando l'ultima release contiene già il suo commit, non deve riportare indietro `:latest`: in automatico non pubblica niente, con la versione indicata a mano si ferma con un errore. Se il tag di quella versione è già sullo stesso commit, il rilancio pubblica di nuovo la stessa release.
- **Conta la versione che gira**, non il codice nella cartella. `installa.sh` la scrive nell'etichetta `org.opencontainers.image.version` dell'immagine. Un'immagine senza etichetta si ricostruisce una volta. Chi fa `git pull` senza `./installa.sh` ha chiesto quel codice: al giro dopo si costruisce, anche se è più avanti dell'ultima release.
- **Build fallita:** il codice torna al commit di prima, il container non si è mai fermato, si ritenta al giro dopo.
- **Avvio fallito:** la versione nuova ha 15 minuti per rispondere (`RAPTOR_ATTESA`, in secondi), perché una migrazione lunga non è un guasto; si smette prima se il container riparte tre volte. Poi tornano codice e immagine di prima (`raptor:precedente`), per primi: l'immagine nuova può non saper aprire il database. Il ritorno è riuscito solo se la versione di prima risponde.
- **Il database si rimette solo se lo schema è cambiato in questo tentativo**, dalla copia che il server fa prima di migrare ([0011](0011-copia-prima-delle-migrazioni.md)). Se lo schema è lo stesso non si tocca, così non si perdono scritture. Mai dal backup notturno: è più vecchio. Il database tolto resta accanto, come `raptor.db.scartato-<release>`.
- **Una release che non parte si salta** (`.aggiorna-scartata`) finché non ne esce un'altra o qualcuno lancia `./installa.sh`.
- **Un giro interrotto si riprende.** `.aggiorna-in-corso` tiene commit, schema e versione di partenza dal primo passo all'ultimo; se c'è, il giro dopo tiene la versione nuova se risponde, torna indietro se era partita e non risponde, ricomincia se non era mai partita. Uno schema del database già cambiato vuol dire che era partita, anche se il container non c'è più. Finché c'è, `installa.sh` a mano si ferma e rimanda ad `aggiorna.sh`.
- **Se il database non si legge o la copia non si rimette**, Raptor può restare fermo: serve una persona. Ogni giro ripete il tentativo e il messaggio, ed esce con errore.
- **Il lock sta nella cartella di Raptor** (`.aggiorna.lock`), non in `/tmp`, dove un altro utente può crearlo per primo.

## Scartate
- **Scaricare l'immagine da ghcr.io invece di costruirla:** più semplice, ma cambia il modo di installare di tutti i server esistenti e taglia fuori chi ha modificato il Dockerfile.
- **Ripristinare sempre la copia del database:** perderebbe quello che si è scritto quando la causa non è una migrazione.
- **Ritentare la release che non parte:** un'interruzione ogni ora.

## Conseguenze
- Le regole valgono dall'aggiornamento successivo: il primo lo fa ancora lo script vecchio.
- Le scritture arrivate tra la migrazione e il ritorno indietro spariscono da Raptor. Di norma non ce ne sono, perché la versione nuova non rispondeva. Possono esserci se lo script si interrompe dopo un avvio riuscito e al giro dopo Raptor non risponde per un altro motivo; in quel caso stanno nel file `scartato`, da recuperare a mano.
- Se ghcr.io non accetta l'immagine, la release non esce per nessuno, nemmeno per chi usa `aggiorna.sh`, finché non si rilancia il job o `main` non va avanti.
- Se fallisce solo la creazione della release, `:latest` è già la versione nuova, provata ma non ancora annunciata. Il numero non è preso: il job rilanciato lo riusa e riscrive l'immagine. Se prima esce la release di un commit successivo, `:latest` passa a quella; se il suo numero è diverso, l'immagine col numero vecchio resta su ghcr.io senza release.
- Dopo più release fallite di fila si rilancia solo il job più recente, che contiene anche le modifiche precedenti. Il controllo sui job vecchi guarda le release uscite, non le immagini: rilanciarne uno vecchio può riportare indietro `:latest`.
- Anche un guasto passeggero all'avvio (porta occupata, spazio finito) fa saltare la release.
- Una correzione a una release rotta deve uscire con un numero nuovo.
- Serve un `origin` su GitHub: un mirror altrove si aggiorna a mano.
- Chi usa l'immagine pronta (WUD, Watchtower, Portainer) non ha il ritorno automatico: la guida spiega come farlo a mano.
- `scripts/prove/aggiorna.sh` prova questi casi con Docker vero, anche in CI.
