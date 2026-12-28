# 0022 · Widget Android: elenchi pronti e completamento ad app chiusa

## Stato
Accettata, dicembre 2026. Regole in [#244](https://github.com/ranzaWARE/raptor/issues/244), lavoro in [#115](https://github.com/ranzaWARE/raptor/issues/115).

## Contesto
Il widget «Oggi» riceveva dalla pagina cinque righe già scritte e non si poteva toccare. L'Elenco dei task mostra una vista a scelta e completa i task anche con l'app chiusa, quando la pagina, e quindi `model.js`, non gira. Finora «Fatto» su una notifica restava in coda fino all'apertura dell'app, e ad app chiusa si scaricavano solo le sveglie. App e server si aggiornano in momenti diversi.

## Decisione

### Dati
- **Gli elenchi li prepara `widgetData` in `model.js`**, con le stesse regole dell'app, nella pagina o sul server. Kotlin (`WidgetRules.kt`) sceglie solo il giorno, l'ora e le spunte non ancora arrivate nei dati, e disegna.
- **Ci sono tutte le viste**, non solo quella mostrata, perché la vista si cambia anche ad app chiusa. Un task sta una volta sola in `tasks`; le viste portano gli id.
- **Ciò che cambia a mezzanotte è già pronto per 7 giorni:** le liste di Oggi e dei filtri, il nome di ogni data (`dates`), dove passa un ricorrente spuntato quel giorno (`next`). Dopo 7 giorni senza dati nuovi il widget chiede di aprire l'app.
- Date e ore sono locali, anche il momento da cui un task è in ritardo (`late`) e la fine di un evento.
- `version` è 1. L'app ignora una versione che non conosce.

### Server
- **`GET /api/widget?day=…&time=…`** dà gli elenchi di chi chiede, per il giorno e l'ora del telefono.
- **`POST /api/widget`** riceve una spunta: `task`, `occurrence`, `at` (quando si è toccato) e `day` (il giorno del telefono).
- **La spunta vale per una volta precisa.** `occurrence` nasce da creazione, data, ora e ultimo completamento del task. Se il task non è più a quella volta il server non cambia niente e risponde lo stesso `{ version: 1 }`: la spunta è già arrivata, o qualcuno ha spostato, chiuso o tolto il task. Così un ricorrente non avanza due volte se la risposta si perde.

### Coda sul telefono
- La spunta entra nella coda di «Fatto» delle notifiche (`Reminders.queueAction`) e spegne gli stessi avvisi. La riga sparisce subito, anche senza rete.
- **Una spunta del widget esce dalla coda solo quando la pagina lo dice** (`ackWidgetActions`), dopo averla salvata. Se intanto il server l'ha confermata, la pagina non la ripete: aspetta il sync e poi la toglie.
- **Con la pagina in secondo piano la spunta la manda il telefono**, come ad app chiusa: Android può fermare la pagina prima che torni la rete.
- Una volta che la pagina non conosce ancora, perché il widget l'ha scaricata ad app chiusa, si decide dopo il primo sync partito da quando la pagina l'ha vista: uno già in viaggio può portare ancora la volta di prima.
- La coda vale per un server e un account: cambiandoli si svuotano gli elenchi e le spunte in attesa (`scope`).

### Ad app chiusa
- Si usa il controllo delle sveglie che c'è già, circa ogni 15 minuti, e uno subito dopo una spunta: prima le spunte, poi gli elenchi.
- **Solo se la pagina non aveva modifiche da inviare (`clean`).** Il server non le conosce: un suo elenco le nasconderebbe, e una spunta su un task cambiato qui verrebbe scartata.
- Se la pagina riapre con dati di un sync più vecchio dell'ultimo scaricato, i suoi elenchi si ignorano fino al sync dopo, salvo che abbia modifiche sue.
- **Un server precedente risponde 404:** la spunta resta in coda fino all'apertura dell'app, come «Fatto» su una notifica.

### Componenti Android
- Il componente resta `TodayWidget`: chi ha già il widget sulla Home lo conserva, con la vista Oggi. Cambiargli nome lo toglierebbe dalla Home.
- **Da Android 12 le righe partono insieme al widget** (`RemoteCollectionItems`), fino a 300 kB; prima si usa `RemoteViewsService`. Con il servizio, su Android 17 `notifyAppWidgetViewDataChanged` può rimettere il titolo e i pulsanti di prima. Nessuna libreria nuova.

## Scartate
- **Riscrivere le regole in Kotlin:** ricorrenze, filtri e ordine avrebbero due copie, che divergono.
- **`POST /api/tasks/:id/done` per la spunta:** non dice quale volta si è toccata, quindi un secondo invio farebbe avanzare di nuovo un ricorrente.
- **Un registro sul server delle spunte già ricevute:** una tabella da svuotare, per sapere una cosa che lo stato del task dice già.
- **Un sync completo in Kotlin:** unioni, conflitti e id cambiati stanno in `store.js`.
- **Mandare solo la vista mostrata:** ad app chiusa e senza rete non si potrebbe cambiare vista.

## Conseguenze
- Se un altro sposta il task fra il disegno del widget e il tocco, la spunta non vale e il task torna con la data nuova.
- Con modifiche non inviate, per esempio scritte senza rete e chiudendo subito l'app, il widget non si aggiorna e le spunte non partono finché non si riapre l'app.
- Ogni telefono con il widget chiede tutti i suoi task al server circa ogni 15 minuti. La richiesta passa dalla stessa fila dei primi sync.
- I promemoria della volta dopo di un ricorrente spuntato ad app chiusa si programmano all'apertura dell'app, come già per le notifiche.
- Chi cambia la forma di `widgetData` alza `version`: un'app già installata non aggiornerà il widget ad app chiusa finché non si aggiorna.
