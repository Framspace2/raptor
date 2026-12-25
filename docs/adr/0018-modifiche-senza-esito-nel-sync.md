# 0018 · Modifiche senza esito nel sync

## Stato
Accettata, dicembre 2026. Issue #210 e #209.

## Contesto
Il dispositivo manda ogni riga modificata con `_base`, la versione da cui era partito, e il server unisce campo per campo (`merge3` in `backend/db.js`). Se la risposta si perde, il dispositivo non sa se il server ha salvato: teneva la base di prima, e una seconda modifica allo stesso campo sembrava in conflitto con la prima, fatta dallo stesso dispositivo. Poteva perdere quella più recente. Per una riga nuova andava peggio: la base è `null`, vinceva la riga con l'ora più alta, e il lavoro di un altro dispositivo spariva senza conflitto.

## Decisione
- **Il dispositivo ricorda le versioni partite senza esito** in `tries`, dentro `raptor.data.v1`: `{ tipo: { id: [versione, …] } }`. Di ogni versione tiene solo i campi diversi dalla base, tutti se la riga è nuova; `1` vuol dire «la riga com'è adesso» e si espande alla prima modifica, così un invio normale non raddoppia lo spazio. Si scrive prima di mandare, perché l'app può chiudersi mentre aspetta, e si toglie quando la risposta arriva.
- **Al massimo cinque versioni per riga:** la prima, partita quando la rete è caduta, e le ultime.
- **`_sent` in `/api/sync`:** accanto a `_base`, l'elenco di quelle versioni. Per il server un campo che vale come in `_base` o in una di quelle non l'ha cambiato un altro, quindi passa la modifica nuova, anche se riporta il valore di prima. Se vale altro, l'ha cambiato qualcuno: è un conflitto, e si dice. Di una riga nuova (`_base: null`) le versioni si confrontano intere, anche nei campi che alla creazione non c'erano; se sono tutte uguali alla riga mandata non dicono niente, e vale la più recente.
- **Più schede dello stesso browser** scrivono la stessa `raptor.data.v1`, ognuna per intero. `raptor.writer` dice quale l'ha scritta per ultima: se non è lei, una scheda prende dalla memoria la coda dell'altra prima di riscriverla, di mandare e di uscire. Le righe prese così, e quelle già in coda quando la scheda si apre, seguono l'altra scheda finché non si toccano qui.
- **Una sessione passata a un'altra persona:** il browser manda in `X-Raptor-User` di chi sono i dati della scheda. Se la sessione è di un altro il server risponde `409` con `other_user` e non scrive nulla. Chi entra trovando modifiche di un altro account mai arrivate sceglie fra «Rientra con l'altro account» ed «Elimina le modifiche»; chiudendo senza scegliere si rientra.
- **`deleting` in `/api/sync`:** gli id dei progetti che il dispositivo eliminerà nella richiesta dopo (partono per ultimi, così i task spostati altrove sono già arrivati). Il server non li conta nel limite dei livelli, se sono di chi li manda: altrimenti annulla lo spostamento del ramo che li conteneva.
- **`denied` nella risposta di `/api/sync`:** le righe che il server non ha scritto perché manca il permesso. È un campo facoltativo in più: le app vecchie lo ignorano, e con un server vecchio manca. Il dispositivo rimette la riga com'era e, se qui era davvero cambiata, lo dice una volta. Vale anche per le proprietà di un progetto che chi scrive non può cambiare, che tornano ai valori del server, e per un'eliminazione rifiutata, i cui contenuti tornano (ADR 0017); il posto fra i progetti torna senza avviso, perché riordinando i propri l'app può rinumerare anche quelli vicini. Il ripristino di una copia continua a usare `rejected` (ADR 0005).
- **Server riportato a un Backup.** Le revisioni (`rev`) seguono l'orologio. Il server tiene in `settings` l'ultima detta ai dispositivi (`told_rev`), scritta prima di rispondere e solo quando cambia. Fra quella e l'avvio il database non ne ha date (`boot_gaps`, gli ultimi 50 avvii): un dispositivo che ne ha vista una lì in mezzo l'ha ricevuta dopo il Backup. Da lì, su una riga del Backup non più riscritta, chi manda una modifica partita da una versione più recente porta la sua riga intera, invece di far tornare indietro gli altri campi. Se un dispositivo ricorda una revisione successiva all'ultimo avvio che il server da allora non ha mai detto (l'orologio era indietro), riceve le righe scritte dall'ultimo avvio (`knownSince`), non tutte: quelle del Backup coprirebbero le sue più recenti.
- **Il ritorno si segna per persona** (`restored:<utente>` in `settings`): la revisione la dichiara il dispositivo, quindi vale solo per le modifiche di chi la manda.
- **`seen` in `/api/sync`:** scollegandosi l'app conserva in `home.since` l'ultima revisione vista, e la dichiara se si ricollega allo stesso server con lo stesso account; a un altro non la manda mai. Le righe in coda solo per lo scollegamento partono senza `_base`: non sono modifiche, e vale la più recente.

## Scartate
- **Rimandare prima la versione vecchia, poi la nuova:** non cambia il protocollo, ma fa eseguire al server passi già annullati, come un'eliminazione con la sua cascata.
- **Un numero per ogni invio, ricordato dal server:** chiede una tabella in più e non dice niente alle app vecchie.
- **`rev` in ogni riga mandata ai dispositivi:** riconosce il ritorno al Backup anche riga per riga, ma cambia il protocollo, occupa memoria sul telefono e non serve alle app vecchie.

## Conseguenze
- App vecchia con server nuovo: senza `_sent` il server fa come prima. App nuova con server vecchio: `_sent` viene ignorato, come prima.
- Se un altro riporta apposta un campo al valore di partenza mentre l'invio è senza esito, vince la modifica rimandata: il server non può distinguere i due casi.
- Se una scheda manda una modifica presa da un'altra scheda viva, e quella cambia ancora lo stesso campo, può comparire un conflitto con sé stessi. Resta il valore più recente.
- Il conflitto trovato da un invio la cui risposta si perde può non comparire nell'elenco dei conflitti, se la modifica rimandata è già quella rimasta.
- Se due schede cambiano senza rete lo stesso elemento e una si chiude prima di mandare, resta la versione dell'altra.
- Con un server vecchio `X-Raptor-User` non viene letto: resta solo il controllo che fa il browser.
- Il ritorno a un Backup si riconosce dal primo sync di un dispositivo che aveva già visto revisioni successive; se l'orologio del server è tornato indietro, può non riconoscersi, e vale l'unione di sempre. Lo stesso con un Backup fatto da una versione che non teneva `told_rev`, o se l'app con cui ci si era scollegati non conservava `home.since`.
- Con l'orologio del server indietro dopo un ritorno, le righe scritte da altri possono ancora non arrivare se il server riparte di nuovo prima che il dispositivo sincronizzi: le revisioni dette si ricordano solo in memoria, e contano le righe scritte dall'ultimo avvio.
- Se il server risponde che l'id di una riga nuova è già di un altro (`taken`) mentre una seconda scheda ha in coda la stessa riga, può restarne più di una copia. Non si perde niente e la riga dell'altro non cambia.
- Se il server parte con l'orologio avanti e l'ora viene corretta dopo, può riconoscere un ritorno a un Backup che non c'è stato. Vale solo per le modifiche di chi ha visto quelle revisioni.
- Se si perde proprio la risposta che portava `denied`, l'avviso non compare; i dati tornano comunque quelli del server.
