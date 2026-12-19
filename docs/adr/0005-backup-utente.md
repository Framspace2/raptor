# 0005 · Copia dei propri dati: formato del file e ripristino

## Stato
Accettata, dicembre 2026. Issue #135. I numeri 0001–0004 sono di decisioni che arrivano con l'aggiornamento successivo.

## Contesto
Chi gestisce il server ha la copia notturna del database (`backend/backup.js`). Chi usa Raptor non può scaricare i propri dati, e nell'app Android senza server i dati stanno solo sul telefono. Le versioni che seguono cambiano la forma dei dati con migrazioni che non tornano indietro.

Il file di una copia si rilegge mesi dopo, su un altro server, su un telefono o con una versione più nuova: il suo formato è un contratto con il futuro.

## Decisione
- **Un file `.zip`** (`raptor-AAAA-MM-GG-HHMM.zip`): `raptor.json` con tutto quello che si ripristina, `registro.json` con il registro delle attività e lo storico dei task, `allegati/<id>/<nome>` con i file. Niente CSV: perde relazioni e campi. Lo zip si scrive senza comprimere, così basta la WebView più vecchia; si leggono anche gli archivi ricompressi.
- **Versione del formato** nel campo `format`, oggi `1`, separata dallo schema del database. Un file con un numero più alto di quello conosciuto si rifiuta. Chi cambia la forma dei dati in modo che un lettore vecchio sbagli alza il numero e converte i formati precedenti in lettura.
- **I campi** stanno in `SCHEMA` (`backend/public/js/backup.js`), usato per scrivere e per rileggere. Un test fallisce se una tabella ha una colonna che manca lì.
- **Contenuto:** ciò che l'utente vede, anche nei progetti condivisi da altri, archiviati o nel cestino: progetti, task, eventi, sveglie, commenti, allegati, preferenze dei progetti, modelli propri, ricerche e luoghi salvati. Restano fuori password, chiavi API, webhook, link pubblici, link del calendario, credenziali dei calendari collegati, condivisioni e impostazioni del dispositivo. Il file porta nome e nome utente delle persone dei progetti condivisi, non l'email.
- **Lo fa il dispositivo**, non il server: un solo codice vale per browser, app con server e app senza server. Il server dà solo quello che sta lì (`GET /api/backup`) e dice cosa c'è già (`POST /api/backup/check`). Le righe tornano con `/api/sync`, quindi con gli stessi permessi e la stessa pulizia di ogni altra modifica; commenti e allegati con `POST /api/backup/comments` e `POST /api/backup/attachments/:id`, che conservano id e data.
- **Coerenza dell’esportazione.** Il dispositivo congela le righe dopo il sync. Se il server restituisce commenti e allegati a una revisione diversa, il dispositivo riallinea i dati prima di preparare il file. Se un file diventa indisponibile durante lo scaricamento, la copia risulta parziale.
- **Ripristino.** Il file si controlla tutto (CRC compresi) prima di scrivere, e anche appena esportato. L'anteprima conta cosa si aggiunge, cosa è diverso e cosa non si tocca. Di serie si aggiunge solo quello che manca; gli elementi diversi tornano come nella copia solo se lo si sceglie. Non si elimina mai nulla: un progetto oggi in uso non torna nel cestino, anche se nella copia c'era. Alla fine si richiede al server cosa manca e si elencano le righe rifiutate.
- **Niente doppioni.** Gli id restano quelli originali. Se un id sul server è di qualcun altro e chi ripristina non lo vede, se ne ricava uno nuovo, sempre uguale per la stessa persona (SHA-256 di utente e id); se esiste già, si usa sempre quello.
- **Progetti condivisi.** Un progetto che esiste ancora in sola lettura non si tocca. Uno che non c'è più, o che non si vede più, diventa di chi ripristina.
- **Permessi durante il ripristino.** I permessi si controllano di nuovo al momento della scrittura. Il server segnala le righe rifiutate e lascia i task e gli eventi fuori da progetti diventati inaccessibili, senza spostarli altrove.
- **Persone.** Gli assegnati si ritrovano per nome utente e solo se vedono il progetto. I commenti di altri tornano con «(dal backup)» dopo il nome e senza autore collegato, perché il file si può modificare. Il ripristino non manda avvisi di assegnazione o di commento.
- **Allegati.** Se sul server manca un file o la sua dimensione è diversa da quella registrata, la copia che lo omette risulta parziale. Una copia integra può riparare il file conservando i metadati sul server.
- **Avviso.** In Oggi una scheda invita a esportare finché su quel dispositivo non si è fatta una copia; «Più tardi» la nasconde per tre giorni.

## Scartate
- **File creato dal server:** non copre l'app senza server e duplica la logica.
- **JSON unico con gli allegati in base64:** un terzo più grande e tutto in memoria.
- **Ripristino in un'unica operazione sul server:** servirebbe una seconda strada, oltre al sync, per scrivere task con permessi e regole.

## Conseguenze
- Le versioni future devono leggere il formato 1: `projects.board` e `tasks.col` (colonne del Kanban), task con `project_id` vuoto e sottotask a un livello. La versione che introduce sezioni e In arrivo li converte in lettura.
- Il ripristino non è una transazione sola. Se si interrompe a metà si ripete con lo stesso file.
- App nuova con server vecchio: si esporta senza commenti e allegati, dopo conferma, e il file lo dichiara (`complete: false`); il ripristino chiede di aggiornare il server. App vecchia con server nuovo: non cambia nulla.
- App senza server: allegati, commenti e modelli non hanno dove stare. L'anteprima lo dice; dopo aver collegato un server si ripete il ripristino.
- Il registro delle attività si esporta ma non si ripristina: racconta cosa è successo in quell'account.
- Un progetto eliminato e poi ripristinato dal proprietario torna condiviso con chi lo era, perché il server conserva le condivisioni.
- I webhook dei progetti scattano anche per i task ripristinati: sono modifiche vere.
- App senza server: i dati stanno nei circa 5 MB di `localStorage`. Se la copia non ci sta, il ripristino si annulla per intero.
- Limite di 4 GB per file (niente zip64).
- Il file non è cifrato: l'interfaccia lo dice prima di esportare.
