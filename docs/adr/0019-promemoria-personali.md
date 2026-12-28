# 0019 · Promemoria personali in una tabella propria

## Stato
Accettata, dicembre 2026. Regole in [#251](https://github.com/ranzaWARE/raptor/issues/251), spec [#258](https://github.com/ranzaWARE/raptor/issues/258).

## Contesto
Un task aveva un solo promemoria, nei suoi campi `remind`, `remind_offset`, `remind_at` e `reminded_at`. In un progetto condiviso era comune a tutti: avvisava l'autore e gli assegnati, con una regola sul server e una nell'app che non davano sempre le stesse persone (#256). Servono più promemoria per task, ognuno di una persona. Server e app si aggiornano in momenti diversi.

## Decisione

### Dati
- **Lo schema 14 aggiunge `reminders`, una riga per avviso:** task, persona che lo riceve (`user_id`), chi l'ha messo (`created_by`), tipo (`notify` o `alarm`), e **o** l'anticipo in minuti (`offset_min`, 0 = all'ora) **o** un istante preciso come ora locale `YYYY-MM-DDTHH:MM` (`at`). Un vincolo del database vieta di averli tutti e due o nessuno.
- Nell'ora ripetuta al ritorno all'ora solare, un valore `at` identifica la prima occorrenza dell'ora locale.
- **«Già avvisato» è l'ora prevista per cui ha avvisato** (`notified_at`, ora locale), non un sì o un no. Quando il task si sposta o il ricorrente avanza, l'ora prevista degli anticipi cambia e l'avviso torna da dare senza riscrivere nessun promemoria: vale anche se a spostare il task è un'app che non li conosce.
- **Il posticipo è un istante in millisecondi** (`snoozed_to`): «fra 10 minuti» è lo stesso momento in ogni fuso. Vale finché l'ora prevista è quella già avvisata.
- **Le regole stanno in `model.js`** (`reminderSlot`, `reminderAt`, `lostReminders`, `newReminders`…).
- **L'Avviso di serie va solo a chi crea il task**, o a chi ne scrive l'ora nel titolo quando non ha promemoria (ADR 0007). Chi viene assegnato non riceve niente da solo, e cambiare assegnatario non tocca i promemoria. Sui task già salvati chi era avvisato continua a esserlo, grazie alla migrazione.
- **Due promemoria che cadono allo stesso istante restano due righe, ma suonano una volta sola** (`reminderAlerts`): l'avviso è una sveglia se lo è uno dei due, e tutti e due risultano avvisati. Non si fondono perché poi si separano: l'istante preciso vale una volta, l'anticipo segue il task, e il tipo è di ognuno. Su un task nuovo si tolgono solo i doppioni identici.
- **Togliendo l'ora il server elimina gli anticipi di tutti**, perché chi la toglie non può scrivere quelli degli altri. Il ripristino di una copia no: non elimina niente (ADR 0005), e un anticipo rimasto su un task senza ora avvisa alle 9:00.
- **Un task chiuso o eliminato tiene le sue righe:** non avvisano, e tornano con lui. Si cancellano quando il task sparisce dal database.
- **700 promemoria per persona**, contando quelli sui task da fare, anche se li ha messi un altro: il limite è di chi li riceve. Si rifiutano solo le righe nuove, e nello stesso invio eliminazioni e modifiche vengono prima. Quella che un telefono ha convertito dai campi vecchi passa sempre, una volta per task e solo se la manda la persona stessa, come nella migrazione. Il server non distingue un task convertito da uno appena creato, quindi a quota 700 il limite può essere superato creando task nuovi: è accettato.

### Permessi
- Un promemoria lo vedono tutti quelli che vedono il task, con chi lo riceve. Lo cambiano e lo tolgono solo chi lo riceve e chi l'ha messo, finché vedono il task. Per i propri basta la lettura; per avvisare un altro serve poter scrivere nel progetto, e l'altro deve vedere il task.
- Persona, autore e task di una riga non cambiano dopo la creazione. L'autore lo decide il server.
- Chi non vede più il task perde i suoi promemoria; chi ne prende il posto è nell'ADR 0012. Quelli che aveva messo ad altri restano a loro.

### Migrazione
- Una riga per ogni persona che oggi viene avvisata e vede ancora il task: l'unione delle due regole, server e app. Un task senza autore avvisa il proprietario del progetto. Valgono anche i task chiusi o eliminati, gli avvisi già partiti e i posticipi.
- L'id si ricava da task e persona (`reminderId`), non dal valore: chi converte lo stesso task da un'altra parte ottiene la stessa riga. `updated_at` è 1, quindi prevale qualunque modifica vera.
- I campi vecchi dei task restano nel database com'erano e non si scrivono né si leggono più.

### Registro
- **Un promemoria aggiunto, cambiato o tolto è una voce del suo task, ma la legge solo chi lo riceve,** anche se l'ha messo un altro. Non ne danno «già avvisato», «Posticipa», i promemoria nati con il task e, con il server, gli anticipi eliminati togliendo l'ora: lo dice già il cambio dell'ora.
- Il valore è salvato come testo nel campo `remind`, così lo leggono anche le app di prima.

### Sync
- **L'app annuncia che conosce i promemoria mandando `reminders`** in `POST /api/sync`, anche vuoto (`?reminders=1` in lettura). Solo allora il server lo mette nella risposta, e averlo dice che il server li conosce.
- **Si applicano dopo i task**, quando è deciso chi vede ogni task.
- Si uniscono campo per campo come le altre righe; anticipo e istante preciso insieme, «già avvisato» e posticipo insieme.
- Una riga rifiutata è in `denied` (ADR 0018); se il motivo è il massimo per persona porta `limit`. Il task si salva lo stesso.
- Per un task eliminato non arriva una riga per ogni promemoria: il dispositivo ignora quelli di un task che non ha.
- **Un task cambiato rimanda anche i suoi promemoria.** Così li riceve chi lo vede da adesso (nuovo membro, task spostato nel progetto, task che torna) senza segnare ogni riga.
- **Chi non vede più il task** riceve per ogni promemoria solo l'id e che non c'è più (con `updated_at`, come le altre righe di `gone`), mai i valori.

### Chi non conosce la tabella
- **La tabella è l'unica fonte.** Un'app che non manda `reminders` (prima della 0.8.0) e l'API v1 (`remind` e `remind_offset`) usano i quattro campi vecchi del task, che il server calcola a ogni lettura per la persona che legge (`legacyFields`): il suo primo promemoria in anticipo o all'ora. Un istante preciso lì non ci sta, quindi non si vede e non si tocca.
- **Di ciò che manda conta solo la differenza** rispetto alla versione da cui è partita (`legacyChange`): cambia o toglie quel promemoria, riconosciuto da tipo e anticipo, oppure ne aggiunge uno. Un'ora solo ricalcolata non è una modifica: quella app lo fa a ogni salvataggio. Se intanto il promemoria è cambiato altrove, un valore nuovo si aggiunge e un «Nessuno» non toglie niente: meglio un avviso in più che uno perso. Se il valore nuovo ce l'ha già un altro promemoria, quello cambiato si toglie.
- **Un posticipo rimasto in coda** non prende il posto di uno più avanti che l'app non conosceva, e uno già passato non prende il posto di nessun avviso futuro.
- **Non è una modifica del task:** non ne cambia la revisione e non dà conflitti. A quell'app il server rimanda il task quando cambia un suo promemoria, e dopo ogni invio.
- Un promemoria nato così ha l'id ricavato da task e persona, come nella migrazione: quando l'app si aggiorna ritrova la stessa riga.

### API v1
- Le risposte dei Task espongono `remind` (`none`, `notify` o `alarm`) e `remind_offset` in minuti. Sono la vista del primo anticipo del chiamante, compreso quello all’ora. `PATCH /api/v1/tasks/:id` può modificare quella riga o toglierla con `remind: "none"`. Gli altri promemoria restano.
- `GET /api/v1/tasks?filter=promemoria` trova i Task con almeno un promemoria del chiamante, compresi quelli a istante preciso.
- Se una scrittura raggiunge il limite di 700 promemoria e tenta di aggiungerne ancora, risponde con HTTP 400. La richiesta viene annullata per intero.

### Nell'app
- **I promemoria del dispositivo sono l'unica fonte anche lì.** I quattro campi vecchi del task sono una vista del primo promemoria della persona: la porta il task a un server che non conosce la tabella, e chi la cambia cambia quel promemoria.
- **I dati già salvati si convertono all'apertura,** con lo stesso id del server. Senza account la persona nell'id è 0; al primo collegamento l'id si ricalcola con quella vera, quindi non nascono doppioni.
- **«Annulla» dopo aver tolto l'ora rimette tutti gli anticipi.** Quelli degli altri li ha eliminati il server e non si possono riscrivere: ne nasce uno uguale per la stessa persona, messo da chi annulla.
- **Con un server che non conosce la tabella** i promemoria avvisano e restano in coda. Aggiornato il server, l'app rilegge tutto da zero e solo dopo li manda. La sua migrazione fa una riga sola per persona e task, con l'id ricavato e il valore che il task porta nei campi vecchi. L'app dà lo stesso id al promemoria con quel valore, ogni volta che il server riceve o manda il task, e tiene gli altri in coda come nuovi: così due telefoni e il server parlano della stessa riga. Un promemoria può quindi cambiare id finché il server non si aggiorna.
- **Un server che li conosceva già** ha la precedenza sui convertiti mai toccati: se ha il task e non quel promemoria, era stato tolto. Non vale per i dati di una copia o di un altro account, che lì non sono mai arrivati.
- **Un'ora tolta con un'app precedente e non ancora inviata** segue la regola di qui: all'invio l'anticipo si elimina, anche se quell'app avrebbe avvisato alle 9:00.
- **Collegando un altro server o account** i propri promemoria restano, senza persona finché non si sa chi si è; quelli degli altri si tolgono.
- **`notified_at` non fa tacere il dispositivo:** può averlo scritto il server, che ha avvisato altrove. Lì serve solo a riconoscere un posticipo.
- **Sul telefono ogni avviso ha l'id di un suo promemoria e porta quello del task** (`task`, `reminders`), quindi due avvisi dello stesso task non si sostituiscono. Nelle versioni precedenti l'id era quello del task. Un avviso in attesa si riconosce dal task e dall'istante, e solo dopo dall'id, che un sync può cambiare: così suona una volta sola, anche dopo l'aggiornamento.
- **«Fatto» e «Posticipa» valgono subito anche ad app chiusa:** il telefono spegne gli altri avvisi del task, tranne quelli segnati `stays` (istante preciso di un ricorrente, e tutti in un progetto in sola lettura, dove «Fatto» non chiude il task), e tiene l'azione per quando si apre l'app. Un posticipo da una notifica vecchia non prende il posto della volta nuova già programmata.

### Invio e azioni
- **Il server avvisa ogni persona dei suoi promemoria**, per notifica e per mail, e li segna come già avvisati senza cambiarne la revisione: un telefono rimasto spento deve ancora suonare. Un avviso in ritardo di più di un giorno non parte.
- **Ogni notifica porta gli id dei promemoria che suonano** (`reminders`) e un tag suo: due avvisi dello stesso task non si sostituiscono.
- **«Posticipa» sposta solo quelli** (`POST /api/tasks/:id/snooze` con `reminders`), e basta vedere il task. Senza id, da una notifica di prima, vale l'ultimo che ha suonato. Se il task nel frattempo si è spostato nasce un promemoria a un istante preciso: posticipare l'anticipo gli farebbe saltare la volta nuova. È una sveglia se lo era quello che ha suonato.
- **«Fatto» non tocca i promemoria:** chiuso il task non avvisano, avanzato il ricorrente gli anticipi valgono per la volta dopo e l'istante preciso resta. Nel browser chiude gli altri avvisi del task già a schermo, non i commenti né l'istante preciso di un ricorrente.

## Scartate
- **Tenere aggiornati i campi vecchi accanto alla tabella:** sono comuni a tutto il progetto, mentre il valore è diverso per ogni persona.
- **Far vedere un promemoria solo a chi lo riceve e a chi l'ha messo:** nel pannello del task non si saprebbe chi è già avvisato.
- **Un elenco dentro il task:** la riga del task è comune a tutto il progetto, e due dispositivi che ne aggiungono uno ciascuno andrebbero in conflitto sull'intero elenco.
- **Un segno «già avvisato» sì o no:** andrebbe azzerato a ogni spostamento, anche da chi non conosce i promemoria o non può scrivere quelli degli altri.
- **Eliminare i promemoria insieme al task:** annullando l'eliminazione non tornerebbero.
- **Un id a caso nella migrazione:** al primo collegamento di un telefono che ha già convertito gli stessi task ogni avviso si raddoppierebbe.

## Conseguenze
- Un'app che si aggiorna quando il server ha già la tabella deve rileggere da zero: le righe della migrazione hanno una revisione che può aver già superato.
- Un task riportato all'ora per cui aveva già avvisato non avvisa di nuovo.
- Due dispositivi in fusi diversi confrontano la stessa ora locale, quindi concordano su «già avvisato», ma avvisano ognuno alla propria ora.
- Riaprendo molti task si possono superare i 700: nessuno si perde, ma non se ne aggiungono finché non si scende.
- Chi scrive in un progetto può riempire il limite di un'altra persona: lei può toglierli.
- Un'app che scrive un task riceve indietro anche i suoi promemoria, pure se non sono cambiati.
- Chi esce da un progetto e rientra non ritrova i suoi promemoria.
- Un'app precedente fa suonare sul telefono solo i task di chi li ha creati o ci è assegnato: chi si mette un promemoria sul task di un altro lo riceve dal browser e per mail, sul telefono dopo l'aggiornamento.
- Se un promemoria è già stato avvisato dal server, sul dispositivo arriva come tale solo insieme a un'altra modifica: chi programma gli avvisi non può contare di saperlo subito.
- Spostando una sola volta di una serie, un'app precedente crea per il resto della serie un task nuovo con il solo promemoria che vede: gli altri, compreso l'istante preciso, restano sulla volta spostata.
- Un'app precedente che porta un promemoria al valore di un altro e poi lo rimette com'era ne lascia uno solo: vede un promemoria alla volta e non sa che i due si erano uniti.
- A quota 700, un promemoria tolto e rimesso da un'app precedente torna a «Nessuno» senza spiegazione: quell'app non legge i rifiuti dei promemoria.
