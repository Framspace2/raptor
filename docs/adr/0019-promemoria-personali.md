# 0019 · Promemoria personali in una tabella propria

## Stato
Accettata, dicembre 2026. Regole in [#251](https://github.com/ranzaWARE/raptor/issues/251), spec [#258](https://github.com/ranzaWARE/raptor/issues/258).

## Contesto
Un task aveva un solo promemoria, nei suoi campi `remind`, `remind_offset`, `remind_at` e `reminded_at`. In un progetto condiviso era comune a tutti: avvisava l'autore e gli assegnati, con una regola sul server e una nell'app che non davano sempre le stesse persone (#256). Servono più promemoria per task, ognuno di una persona. Server e app si aggiornano in momenti diversi.

## Decisione

### Dati
- **Lo schema 14 aggiunge `reminders`, una riga per avviso:** task, persona che lo riceve (`user_id`), chi l'ha messo (`created_by`), tipo (`notify` o `alarm`), e **o** l'anticipo in minuti (`offset_min`, 0 = all'ora) **o** un istante preciso come ora locale `YYYY-MM-DDTHH:MM` (`at`). Un vincolo del database vieta di averli tutti e due o nessuno.
- **«Già avvisato» è l'ora prevista per cui ha avvisato** (`notified_at`, ora locale), non un sì o un no. Quando il task si sposta o il ricorrente avanza, l'ora prevista degli anticipi cambia e l'avviso torna da dare senza riscrivere nessun promemoria: vale anche se a spostare il task è un'app che non li conosce.
- **Il posticipo è un istante in millisecondi** (`snoozed_to`): «fra 10 minuti» è lo stesso momento in ogni fuso. Vale finché l'ora prevista è quella già avvisata.
- **Le regole stanno in `model.js`** (`reminderSlot`, `reminderAt`, `lostReminders`, `newReminders`…).
- **L'Avviso di serie va solo a chi crea il task.** Chi viene assegnato non riceve niente da solo, e cambiare assegnatario non tocca i promemoria. Sui task già salvati chi era avvisato continua a esserlo, grazie alla migrazione.
- **Due promemoria che cadono allo stesso istante restano due righe, ma suonano una volta sola** (`reminderAlerts`): l'avviso è una sveglia se lo è uno dei due, e tutti e due risultano avvisati. Non si fondono perché poi si separano: l'istante preciso vale una volta, l'anticipo segue il task, e il tipo è di ognuno. Su un task nuovo si tolgono solo i doppioni identici.
- **Togliendo l'ora il server elimina gli anticipi di tutti**, perché chi la toglie non può scrivere quelli degli altri.
- **Un task chiuso o eliminato tiene le sue righe:** non avvisano, e tornano con lui. Si cancellano quando il task sparisce dal database.
- **700 promemoria per persona**, contando quelli sui task da fare, anche se li ha messi un altro: il limite è di chi li riceve. Si rifiutano solo le righe nuove, e nello stesso invio eliminazioni e modifiche vengono prima. Quella che un telefono ha convertito dai campi vecchi passa sempre, una volta per task e solo se la manda la persona stessa, come nella migrazione. Il server non distingue un task convertito da uno appena creato, quindi a quota 700 il limite può essere superato creando task nuovi: è accettato.

### Permessi
- Un promemoria lo vedono tutti quelli che vedono il task, con chi lo riceve. Lo cambiano e lo tolgono solo chi lo riceve e chi l'ha messo, finché vedono il task. Per i propri basta la lettura; per avvisare un altro serve poter scrivere nel progetto, e l'altro deve vedere il task.
- Persona, autore e task di una riga non cambiano dopo la creazione. L'autore lo decide il server.
- Chi non vede più il task perde i suoi promemoria; chi ne prende il posto è nell'ADR 0012. Quelli che aveva messo ad altri restano a loro.

### Migrazione
- Una riga per ogni persona che oggi viene avvisata e vede ancora il task: l'unione delle due regole, server e app. Un task senza autore avvisa il proprietario del progetto. Valgono anche i task chiusi o eliminati, gli avvisi già partiti e i posticipi.
- L'id si ricava da task e persona (`reminderId`), non dal valore: chi converte lo stesso task da un'altra parte ottiene la stessa riga. `updated_at` è 1, quindi prevale qualunque modifica vera.
- I campi vecchi dei task restano, per chi non conosce la tabella.

### Sync
- **L'app annuncia che conosce i promemoria mandando `reminders`** in `POST /api/sync`, anche vuoto (`?reminders=1` in lettura). Solo allora il server lo mette nella risposta, e averlo dice che il server li conosce.
- **Si applicano dopo i task**, quando è deciso chi vede ogni task.
- Si uniscono campo per campo come le altre righe; anticipo e istante preciso insieme, «già avvisato» e posticipo insieme.
- Una riga rifiutata è in `denied` (ADR 0018); se il motivo è il massimo per persona porta `limit`. Il task si salva lo stesso.
- Per un task eliminato non arriva una riga per ogni promemoria: il dispositivo ignora quelli di un task che non ha.
- **Un task cambiato rimanda anche i suoi promemoria.** Così li riceve chi lo vede da adesso (nuovo membro, task spostato nel progetto, task che torna) senza segnare ogni riga.
- **Chi non vede più il task** riceve per ogni promemoria solo l'id e che non c'è più (con `updated_at`, come le altre righe di `gone`), mai i valori.

## Scartate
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
