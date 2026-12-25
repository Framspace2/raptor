# 0017 · Se il server rifiuta di eliminare un progetto, ne riporta i contenuti

## Stato
Accettata, dicembre 2026. Issue #208.

## Contesto
Un progetto lo elimina solo il suo proprietario. Ma chi possiede la madre ha il permesso `owner` anche sui sottoprogetti creati da altri, e le app fino alla 0.3 lo prendevano per la proprietà: offrivano «Elimina», e con la madre eliminavano anche i sottoprogetti altrui. L'app manda anche i task e gli eventi eliminati: dalla 0.2 in una richiesta prima del progetto, nella 0.1 nella stessa. Il server li accettava, perché chi scrive può eliminarli, e rifiutava il progetto: il progetto dell'altro restava, vuoto. Le app si aggiornano quando vuole chi le usa, quindi correggerle non basta.

## Decisione
- **Quando rifiuta di eliminare un progetto, il server riporta in vita i task e gli eventi eliminati insieme al progetto.** Sono quelli che, in quel progetto, sono stati eliminati dalla stessa persona (lo dice `activity_log`) non più di 2 secondi prima del progetto, secondo l'ora della modifica, e la cui eliminazione è arrivata al server da meno di un giorno. Se l'orologio del dispositivo è avanti di oltre 5 minuti conta solo il giorno.
- **Vale per ogni rifiuto**, anche quando chi elimina ha appena perso l'accesso: eliminando la madre, il sottoprogetto ne è già uscito quando arriva la sua eliminazione.
- **Nessun limite dall'altra parte:** un task che un altro ha modificato dopo l'eliminazione ha un'ora più recente, ed è proprio quello da non perdere. Nel dubbio si riporta.
- **Il progetto torna a chi l'ha mandato** con i valori del server. Lo stesso per ogni proprietà di un progetto che chi scrive non può cambiare: prima il rifiuto era silenzioso e il dispositivo restava diverso dal server.
- **L'app nuova distingue permesso e proprietà:** un progetto con `owner` è di un altro anche se `role` è `owner`. Si gestisce, ma non si mette nel cestino né si elimina. La forma di `/api/sync` non cambia; che la riga è stata rifiutata lo dice `denied`, un campo facoltativo dell'ADR 0018.

## Scartate
- **Non mandare più `role: owner` sui sottoprogetti altrui:** le app già installate perderebbero la gestione di quei progetti, e «Riporta» ne dipende.
- **Rifiutare l'eliminazione dei singoli task:** quando arrivano, il server non sa ancora che seguirà il progetto, e chi scrive può eliminarli.

## Conseguenze
- Un task eliminato di proposito meno di 2 secondi prima del progetto torna: si elimina di nuovo.
- Le dipendenze tolte da altri task e i webhook già partiti non tornano indietro.
- Eliminando la madre da un'app vecchia, i task che quella persona aveva nel sottoprogetto restano lì e passano al suo proprietario; dall'app nuova se li riprende (ADR 0012).
- «Elimina solo il progetto», da un'app vecchia, toglie i task dal sottoprogetto altrui invece di eliminarli. Nell'In arrivo di chi elimina vanno solo i suoi; quelli degli altri restano dove sono, con sezione e assegnati, e tornano al dispositivo. Lo stesso se da un'app vecchia si toglie il progetto a un singolo task. Un sottotask altrui sotto un task di chi scrive si stacca e resta nel progetto; un sottotask di chi scrive sotto un task altrui resta con lui.
- Il ripristino compare nel registro delle attività e nello storico del task a nome di chi aveva eliminato.
- Il giorno si conta dall'arrivo al server, quindi una coda rimasta senza rete per settimane vale lo stesso. Se però la rete cade per più di un giorno proprio fra i task e il progetto, i contenuti non tornano. Lo stesso con un orologio avanti di oltre 5 minuti, se fra le due richieste passa circa quanto l'anticipo.
- Il limite di un giorno serve anche contro chi è stato tolto dal progetto: con una richiesta costruita apposta potrebbe riportarvi solo quello che ha eliminato da poco.
- Dalla 0.1, eliminando la madre, chi elimina si riprende i propri task del sottoprogetto. Restano anche quelli di altri che aveva eliminato di proposito nella stessa coda senza rete.
- Su un telefono scollegato dal server un progetto di altri rimasto in memoria non si elimina, nemmeno insieme alla madre.
