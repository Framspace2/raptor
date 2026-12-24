# 0005 · Copia dei propri dati: formato del file e ripristino

## Stato
Accettata, dicembre 2026. Issue #135. I numeri 0001–0004 sono di decisioni che arrivano con l'aggiornamento successivo.

## Contesto
Chi gestisce il server ha il Backup, la copia notturna del database (`backend/backup.js`). Chi usa Raptor non può scaricare i propri dati, e nell'app Android senza server i dati stanno solo sul telefono. Le versioni che seguono cambiano la forma dei dati con migrazioni che non tornano indietro.

Il file di una copia si rilegge mesi dopo, su un altro server, su un telefono o con una versione più nuova: il suo formato è un contratto con il futuro.

## Decisione
- **Un file `.zip`** (`raptor-AAAA-MM-GG-HHMM.zip`): `raptor.json` con tutto quello che si ripristina, `registro.json` con il registro delle attività e lo storico dei task, `allegati/<id>/<nome>` con i file. Niente CSV: perde relazioni e campi. Lo zip si scrive senza comprimere, così basta la WebView più vecchia; si leggono anche gli archivi ricompressi.
- **Versione del formato** nel campo `format`, oggi `1`, separata dallo schema del database. Un file con un numero più alto di quello conosciuto si rifiuta. Chi cambia la forma dei dati in modo che un lettore vecchio sbagli alza il numero e converte i formati precedenti in lettura.
- **I campi** stanno in `SCHEMA` (`backend/public/js/backup.js`), usato per scrivere e per rileggere. Un test fallisce se una tabella ha una colonna che manca lì. I testi restano interi fino a 500.000 caratteri: i limiti di lunghezza sono del server, e valgono quando si ripristina con un server collegato.
- **Di chi era ogni progetto.** Su ogni progetto il file scrive `role`, il permesso di chi esporta, e, se il progetto è di un'altra persona, `owner`, il nome utente del proprietario. Servono a riconoscere le righe al ripristino, non sono campi da ripristinare. Senza `owner`, e con `role` assente o `owner`, il progetto era dell'autore della copia.
- **Contenuto:** ciò che l'utente vede, anche nei progetti condivisi da altri, archiviati o nel cestino: progetti, task, eventi, sveglie, commenti, allegati, preferenze dei progetti, modelli propri, ricerche e luoghi salvati. Restano fuori password, chiavi API, webhook, link pubblici, link del calendario, credenziali dei calendari collegati, condivisioni e impostazioni del dispositivo. Il file porta nome e nome utente delle persone dei progetti condivisi, non l'email. `version` dice quale Raptor l'ha fatto: quella dell'app, o dal browser quella che il server dà con `GET /api/backup`; può essere vuota. Se qualche allegato non si è potuto leggere, `missing` elenca quali (`id`, `task_id`, `name`); se non ne manca nessuno il campo non c'è. Ricerche e luoghi stanno sul dispositivo: quando nello stesso browser entra un'altra persona si tolgono, insieme al Pomodoro in corso, e non finiscono nella sua copia.
- **Lo fa il dispositivo**, non il server: un solo codice vale per browser, app con server e app senza server. Il server dà solo quello che sta lì (`GET /api/backup`) e dice cosa c'è già (`POST /api/backup/check`). Le righe tornano con `/api/sync`, quindi con gli stessi permessi e la stessa pulizia di ogni altra modifica; commenti e allegati con `POST /api/backup/comments` e `POST /api/backup/attachments/:id`, che conservano id e data.
- **Coerenza dell’esportazione.** Dopo il sync il dispositivo rilegge tutto dal server in una vista a parte, senza toccare i propri dati, e di ogni riga tiene la versione più recente fra le due. Poi chiede commenti e allegati con `GET /api/backup?seen=<revisione>`: la risposta dice in `changed` se per quell'utente è cambiato altro, e in quel caso si ricomincia; al terzo tentativo l'esportazione dà errore. Commenti, allegati e storico dei task che non sono nel file si tolgono. Se un file diventa indisponibile durante lo scaricamento, la copia risulta parziale.
- **Ripristino.** Il file si controlla tutto (CRC compresi) prima di scrivere, e anche appena esportato. Se il contenuto dichiarato supera sia 256 MB sia 20 volte il file, non si apre; mentre si espande ci si ferma appena i byte veri superano quelli dichiarati. Con un server collegato il confronto si fa con la sua vista, non con la memoria del dispositivo. L'anteprima conta cosa si aggiunge, cosa è diverso e cosa non si tocca. Di serie si aggiunge solo quello che manca; gli elementi diversi tornano come nella copia solo se lo si sceglie. Quello che l'utente cambia mentre il ripristino è in corso resta come l'ha scritto. Non si elimina mai nulla: un progetto oggi in uso non torna nel cestino, anche se nella copia c'era. Alla fine si richiede al server cosa manca e si elencano le righe rifiutate.
- **Il lavoro più recente si rimanda.** Se il server è stato riportato a un suo Backup, il dispositivo può avere righe più recenti. Il ripristino le rimanda come modifiche normali e l'esito le conta. Vale per una riga non più toccata dopo il ritorno al Backup: per le altre, vedi i limiti. Non rimanda quelle di un progetto in sola lettura, di un progetto altrui che non c'è più, o di uno che era proprio e ora è di un'altra persona: restano sul dispositivo, e l'esito lo dice; se sul server mancano e la copia ne ha una versione, tornano dove le mette la copia.
- **Nel dubbio un doppione.** Gli id restano quelli originali, e un id già usato da altri non riceve dati. Se un id sul server è di un'altra persona se ne usa uno nuovo, salvo che la riga sia ancora di chi era nella copia e chi ripristina la veda. Ripetendo il ripristino si ritrova lo stesso id nuovo; se l'originale manca o è eliminato ma l'elemento era già tornato con un id nuovo, vale quello. L'id di un evento nato in un calendario esterno conserva il prefisso (`EXTERNAL_ID` in `model.js`).
- **Chi decide gli id.** Prima di scrivere, `POST /api/backup/check`: riceve gli id della copia, con il proprietario di ogni progetto e il progetto di ogni task ed evento, e risponde con gli id da usare (`ids`, `null` se non c'è posto) e con quello che manca (`absent`). Non scrive nulla, e gli id non cambiano per effetto del ripristino: si può rifare in ogni momento. Oltre 100.000 elementi di un tipo risponde 413.
- **Righe nuove in `/api/sync`.** Vale per ogni sync, non solo per il ripristino. `_base: null` dice che per chi la manda la riga è nuova. Se quell'id è di un'altra persona il server non scrive nulla di tutta la richiesta e risponde solo `taken`, con gli id da usare; il dispositivo li cambia, anche nei riferimenti, e rimanda tutto.
- **`restore` in `/api/sync`** vale per una richiesta intera, che contiene solo righe della copia non più toccate dall'utente. I permessi si controllano di nuovo alla scrittura: task ed eventi di progetti diventati inaccessibili si rifiutano, non si spostano altrove. Le righe rifiutate tornano in `rejected` e gli avvisi di assegnazione non partono.
- **Progetti condivisi.** Un progetto che esiste ancora in sola lettura non si tocca. Uno che sul server non c'è più torna come proprio. Uno che non si vede più, o che è passato a un'altra persona, torna come copia nuova, e l'esito conta le copie. Un sottoprogetto non torna sotto una madre in sola lettura, se il server non ce l'ha già lì: resta dov'è, o torna senza madre.
- **Quello che non si vede resta dov'è.** Se un progetto sta sotto una madre che chi ripristina non vede, la madre resta. Un task o un evento resta in un progetto che non si vede solo se stava lì anche nella copia; altrimenti torna dove dice la copia. Le dipendenze che non si vedono si conservano.
- **Persone.** Gli assegnati si ritrovano per nome utente e solo se vedono il progetto. L'autore dei commenti ripristinati lo stabilisce il server, perché il file si può modificare: tutti tornano con «(dal backup)» dopo il nome. Quelli che il file dice di chi ripristina si collegano a lui, col nome che ha sul server; gli altri restano senza autore collegato. Per gli elementi della copia non partono avvisi di assegnazione o di commento, e un promemoria già passato torna come già inviato.
- **Chi vince al collegamento.** Una copia ripristinata senza server non sa cosa è cambiato altrove. Una riga che sul dispositivo non c'era arriva intera se sul server manca. Se c'è già parte con sé stessa come `_base`: passa solo ciò che si è modificato dopo il ripristino, il lavoro più recente resta, e un elemento eliminato resta eliminato, con un avviso. Una riga che c'era già vale come una modifica fatta al momento del ripristino. Le preferenze dei progetti portano la data della copia.
- **Cambiare server o account.** Prima del primo invio il dispositivo chiede a `/check` (con `link: 1`) quali id può usare, e rifà la domanda finché la coda non è vuota, anche se la rete cade o l'app si chiude. Con `link` la risposta aggiunge i campi che servono solo al collegamento (vedi `check` in `user-backup.js`). Le proprie righe il cui id è di un'altra persona diventano copie nuove; i progetti condivisi che l'account collegato non vede si tolgono dal dispositivo, con le righe che sul server sono di altri; le proprie mai inviate restano, senza progetto. Un avviso dà i numeri. Tornando allo stesso server con lo stesso account, gli id arrivati da lì restano. Un server nuovo e vuoto riceve anche i progetti condivisi, che diventano di chi si collega. Un errore diverso da 404 ferma l'invio, e si riprova.
- **Stato sul dispositivo.** In `raptor.data.v1`: `dirty` vale 1 per una modifica e 2 per una riga della copia; `base` vale `null` per una riga nuova, 1 quando la base è la riga stessa e 2 quando lo è per il server da cui ci si è scollegati; `_copy` dentro una base dice che viene da una copia, `_off` che vale solo per quel server. `again` è il punto da cui rileggere, `lost` i numeri dell'avviso, `home` server, persona e progetti condivisi dell'ultimo collegamento finito. Su un progetto, `theirs` dice che nella copia era di un altro e `was` che era proprio e ora è di un altro (si perde 30 giorni dopo la fine dell'accesso). In `raptor.server`, `linking` dice che il collegamento non è finito.
- **Eventi dei calendari esterni.** Un evento nato in un calendario esterno e tornato da una copia non si invia di nuovo al calendario di chi l'ha: là c'è già.
- **Allegati.** Se sul server manca un file o la sua dimensione è diversa da quella registrata, la copia che lo omette risulta parziale. Una copia integra può riparare il file conservando i metadati sul server.
- **Avviso.** In Oggi una scheda invita a esportare finché su quel dispositivo non si è fatta una copia completa; «Più tardi» la nasconde per tre giorni.

## Scartate
- **File creato dal server:** non copre l'app senza server e duplica la logica.
- **JSON unico con gli allegati in base64:** un terzo più grande e tutto in memoria.
- **Ripristino in un'unica operazione sul server:** servirebbe una seconda strada, oltre al sync, per scrivere task con permessi e regole.

## Conseguenze
- Le versioni future devono leggere il formato 1: `projects.board` e `tasks.col` (colonne del Kanban), task con `project_id` vuoto e sottotask a un livello. La versione che introduce sezioni e In arrivo li converte in lettura.
- Il ripristino non è una transazione sola. Se si interrompe a metà si ripete con lo stesso file. Se a metà si scollega il server o si cambia account, si ferma con un errore.
- App nuova con server vecchio: si esporta senza commenti, allegati e modelli, dopo conferma, e il file lo dichiara (`complete: false`); il ripristino chiede di aggiornare il server. Al collegamento alcuni elementi possono non arrivare: conviene aggiornare prima il server.
- App vecchia con server nuovo: una sola differenza dovuta alla copia. Se sposta un progetto dove non è ammesso, il server le rimanda la riga rimasta al suo posto.
- App senza server: allegati, commenti e modelli non hanno dove stare. L'anteprima lo dice; dopo aver collegato un server si ripete il ripristino.
- Il registro delle attività si esporta ma non si ripristina: racconta cosa è successo in quell'account.
- Un progetto eliminato e poi ripristinato dal proprietario torna condiviso con chi lo era, perché il server conserva le condivisioni.
- I webhook dei progetti scattano anche per i task ripristinati: sono modifiche vere.
- App senza server: i dati stanno nei circa 5 MB di `localStorage`. Se la copia non ci sta, il ripristino si annulla per intero.
- Limite di 4 GB per file (niente zip64).
- Il file non è cifrato: l'interfaccia lo dice prima di esportare.

Limiti del ripristino:
- Un commento che c'è già non si tocca: se è stato modificato dopo la copia, resta com'è ora, e l'esito lo conta (`edited` nella risposta di `/check`).
- Le persone si riconoscono dal nome utente. Chi l'ha cambiato non si riconosce, e i suoi progetti si duplicano: un nome dismesso non va riassegnato. Se il file non dice di chi era un progetto altrui, nasce una copia.
- Un elemento resta di chi l'ha creato sul server, anche dopo averlo riportato alla copia.
- Se durante l'invio il dispositivo deve creare un id casuale, ripetendo il ripristino quella riga può raddoppiare.
- Un task che dipende da uno che ha cambiato id può tornare alla copia solo al secondo ripristino.
- Un sottotask che torna segue il padre nel progetto dove sta ora, anche se è condiviso.
- Un elemento in sola lettura che manca solo sul dispositivo non vi torna.
- Il controllo di una copia molto grande può rallentare il server per alcuni secondi. Se il server chiede di rallentare durante il primo controllo, il ripristino si ferma prima di scrivere: basta riprovare.
- Se si cambia account dopo l'ultimo invio, l'esito può essere impreciso, ma nel nuovo account non si scrive nulla.

Limiti dopo che il server è tornato a un Backup:
- Tornano anche proprietari e condivisioni di allora: chi era stato tolto da un progetto lo vede di nuovo, compreso ciò che i dispositivi vi rimandano. Prima di ripristinare conviene ricontrollarli.
- Un elemento modificato di nuovo prima del ripristino porta con sé anche gli altri campi più recenti del dispositivo (ADR 0018), salvo che un altro l'abbia già riscritto dopo il ritorno. Gli elementi non più toccati restano com'erano nel Backup finché non si ripristina: prima si esporta e si ripristina, poi si modifica.
- Le eliminazioni fatte dopo quel Backup non si rimandano. Le preferenze dei progetti nemmeno: le più recenti restano sul dispositivo finché non si cambiano di nuovo.
- Un elemento di un collega rimandato da qui risulta creato da chi lo rimanda, e gli avvisi di assegnazione possono ripetersi.
- Un elemento rimasto solo sul dispositivo e tornato con la copia ha i testi più recenti, ma progetto, padre, dipendenze e assegnati della copia. Un progetto ha le colonne della copia, e l'esito lo dice.
- Se un altro dispositivo ha già ripristinato con id nuovi, le versioni più recenti di questo restano qui, doppie, e l'esito le conta.
- Ricollegandosi, un proprio task di un progetto condiviso può restare solo sul dispositivo.

Limiti del collegamento:
- Il server ricorda le eliminazioni per 180 giorni: un elemento eliminato da più tempo può tornare da una copia ripristinata senza server, o da un dispositivo rimasto spento.
- Dopo «Scollega» il dispositivo ricorda com'erano le righe sul server lasciato (`base` 2), e tornando lì con lo stesso account le modifiche si uniscono campo per campo, come senza rete. Con un altro server o un altro account quella base non conta: per ogni riga che c'è già vale la versione più recente, intera. Lo stesso vale per un dispositivo scollegato prima di questa versione, e dopo un collegamento mai finito: una nota scritta lì si perde se un'altra persona cambia lo stesso task più tardi, e viceversa.
- Una copia ripristinata senza server, collegata a un server nuovo che prende i progetti e poi cade, e infine riportata al proprio server: progetti e task di altri diventano copie proprie, contate dall'avviso, e i propri progetti tornano al nome della copia, senza avviso.
- Collegarsi a un altro account o a un altro server, o tornare al primo, può creare doppioni, anche di un progetto condiviso fra i due account. Le modifiche non inviate nei progetti condivisi che il nuovo account non vede si perdono, e l'avviso conta gli elementi tolti.
- Ripristinare di nuovo da scollegati la stessa copia, dopo averla portata su un altro account, la raddoppia: non si distingue da una copia che contiene davvero entrambi gli elementi.
- Lo stesso server con un indirizzo diverso conta come un altro, e un dispositivo già scollegato quando si aggiorna l'app non ha `home`: in tutti e due i casi, nel dubbio, un doppione.
- Un task altrui spostato da scollegati in un progetto che il suo autore non vede si toglie dal dispositivo, con le modifiche non inviate, o diventa una copia; l'avviso lo conta.
- Un progetto modificato mentre il dispositivo rilegge tutto fa ripartire la lettura, senza perdere dati.
- Chi porta fuori da un progetto condiviso un sottoprogetto, e così ne perde l'accesso, perde anche le modifiche ancora in coda ai task e agli eventi di altri che stanno lì dentro; le proprie righe restano.

Limiti dei calendari esterni:
- Un evento nato in un calendario esterno e ripristinato non parte nemmeno verso un altro calendario; se era stato eliminato, torna in Raptor ma non nel calendario.
- Cambiando server, in Raptor lo stesso evento può comparire due volte.

Limiti a memoria del dispositivo piena:
- L'esportazione riesce, ma la data dell'ultima copia resta quella di prima e l'invito in Oggi non sparisce.
- L'avviso del collegamento può ripetersi alla riapertura dell'app.
