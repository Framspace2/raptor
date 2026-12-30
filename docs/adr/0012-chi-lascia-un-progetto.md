# 0012 · Chi lascia un progetto lascia lì quello che ha creato

## Stato
Accettata, dicembre 2026. Issue #160. Aggiornata per i promemoria personali (#256, ADR 0019), per gli assegnati (#208, #245, #285) e per gli spostamenti nello stesso invio (#284).

## Contesto
Ogni task ed evento ha un creatore (`user_id`), che manteneva lettura e scrittura anche dopo essere stato tolto dal progetto: leggeva i commenti e gli allegati nuovi, li aggiungeva, e riscriveva il task via `/api/sync`. Era voluto («il mio task resta mio»), ma il task intanto era lavoro comune, e chi toglie una persona si aspetta che non veda più niente.

## Decisione
- **Dentro un progetto contano solo i permessi del progetto**, anche per chi ha creato la riga: lettura per vedere, scrittura per modificare. Fuori da un progetto, o se il progetto non esiste più, la riga è di chi l'ha creata.
- **Quando una persona perde l'accesso** (tolta dal progetto o dal team, condivisione col team tolta, sottoprogetto spostato fuori dalla madre da cui lo vedeva) i suoi task, eventi e allegati passano al proprietario del progetto, come già succede quando un utente viene eliminato. Sync, API, link `.ics` e calendari collegati guardano il creatore, quindi seguono da soli.
- **I promemoria di chi esce si eliminano**, su ogni task che non vede più. Su ognuno di quei task il proprietario del progetto ne riceve uno, se non ne ha già. Si sceglie prima fra quelli che devono ancora suonare, poi il primo in anticipo o all'ora, o un istante preciso se non c'è altro. Quelli che chi esce aveva messo ad altri restano a loro; lui non vede più nessun promemoria del progetto. Vale anche quando l'account viene eliminato. Se invece è il task a spostarsi dove una persona non lo vede, lei perde i suoi e nessuno li eredita, a meno che il task passi a un altro.
- **Il proprietario della madre non è «tolto».** Se un sottoprogetto di un altro esce dalla sua madre, o la madre viene eliminata, lui smette di vederlo ma si riprende i propri task ed eventi, senza progetto né assegnati. Altrimenti chi scrive potrebbe portarglieli via spostando un sottoprogetto. Eliminare la madre porta via i sottoprogetti di chi ne è proprietario e i task di tutti lì dentro (ADR 0003), non i sottoprogetti di un'altra persona: salgono in cima e restano suoi.
- **Chi esce non resta fra gli assegnati** dei task del progetto, né nelle regole «assegna a» delle sue sezioni. Conta se vede ancora il progetto, da qualunque parte: con un altro accesso, o con il permesso sceso a Sola lettura, non cambia niente. Un utente disattivato resta. Il task cambia revisione ma non `updated_at`: arriva a tutti, anche alle app già installate, e una modifica fatta intanto senza rete vale ancora e non dà un conflitto.
- **In un invio conta chi vedeva il progetto prima e chi lo vede alla fine**, non i passaggi in mezzo. Con due spostamenti un progetto può uscire dalla madre e rientrare sotto un'altra: chi lo vede ancora non ha perso l'accesso, quindi non cede e non si riprende niente, in qualunque ordine arrivino gli spostamenti.
- **Due modifiche agli assegnati di un task si uniscono persona per persona:** valgono le aggiunte e le rimozioni di tutti, senza un conflitto da risolvere. Solo se insieme superano il massimo di 20 persone resta il conflitto. Così chi esce e rientra non torna assegnato perché un altro, senza rete, ha aggiunto una persona. Se due persone sostituiscono l'assegnato con due nomi diversi, restano tutti e due.
- **«Lascia» toglie solo l'accesso dato di persona.** Chi vede il progetto da un team o da un progetto padre riceve un rifiuto (409) che lo spiega, così anche le app già installate non dicono «Hai lasciato il progetto». Se dopo resta un altro accesso, l'app lo dice.
- **I suoi dispositivi li ricevono come cancellati** al prossimo sync, con lo stesso meccanismo degli altri task del progetto (`gone`). Non serve un'app aggiornata.
- **Chi era già uscito** si sistema all'avvio del server (`repairLeft`, e `repairAssigned` per gli assegnati): ripetibile, non è una voce di `MIGRATIONS`.

## Scartate
- **Solo un controllo in più sui permessi, senza cambiare creatore:** ogni query su `user_id` (sync, `.ics`, API) avrebbe dovuto ripeterlo, e una dimenticata riaprirebbe il problema.
- **Lasciare una copia personale a chi esce:** due versioni dello stesso task che divergono, e i contenuti del progetto restano fuori.

## Conseguenze
- Le vecchie assegnazioni non tornano a chi rientra. Due eccezioni: se un dispositivo ha assegnato una persona e non ha ricevuto la risposta del server, la sua modifica successiva può riassegnarla, perché il server non distingue un'assegnazione mai arrivata da una arrivata e poi tolta (ADR 0018); e la regola «assegna a» di una sezione resta un valore unico, quindi può tornare com'era, ma con un conflitto. I valori di prima si conservano solo per chi era già uscito all'aggiornamento, in `settings` (`assegnati-usciti:<data>`).
- Uno script che legge l'API con `updated_since` non riceve i task a cui è stato tolto solo un assegnato uscito, perché `updated_at` non cambia. Per averli li rilegge tutti.
- Chi rientra nel progetto rivede tutto, ma il creatore resta il proprietario: nel proprio calendario ritrova quegli eventi solo con «anche dai progetti condivisi» acceso.
- Se il progetto viene poi eliminato, quei task tornano al proprietario e non a chi li aveva creati.
- Le modifiche fatte senza rete a righe del progetto da chi nel frattempo è stato tolto vengono rifiutate e si perdono, e il dispositivo lo dice (ADR 0018); un task nuovo resta suo, senza progetto.
- Chi è tolto dalla madre vede ancora i sottoprogetti di cui è proprietario, con i task che altri vi aggiungono.
- Chi è uscito rilegge nel proprio registro le voci di prima, finché non scadono (un anno).
- Gli allegati che passano al proprietario contano nella sua quota e possono superarla: restano, ma finché non libera spazio non ne carica altri.
- Il proprietario può ricevere un avviso che aveva scelto di non avere: dai dati non si distingue da un avviso che andrebbe perso.
- Commenti e registro delle attività tengono il nome di chi li ha scritti.
- Il primo avvio toglie questi task dai dispositivi di chi era già uscito da un progetto. Dai dati non si capisce se una persona era stata tolta o se era il proprietario di una madre da cui il sottoprogetto è uscito: vale per tutti la regola di chi è tolto. Il log dice quante righe passano di mano, e l'elenco resta in `settings` (`uscite:<data>`) per rimediare a mano.
