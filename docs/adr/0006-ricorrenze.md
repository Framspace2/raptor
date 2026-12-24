# 0006 · Ricorrenze dei task e degli eventi

## Stato

Accettata, dicembre 2026. Vessel C della mappa #66, issue #64 e #20, spec #137. Decisioni C2–C6 nelle issue #74, #73, #108, #109 e #110.

## Contesto

I task e gli eventi salvavano un insieme di ricorrenze predefinite, come `weekly` o `every:2:week`. Quel formato non esprime giorni scelti, limiti di fine o intervalli dal completamento. Browser, app Android senza server e server devono leggere e calcolare le stesse serie. L'app e il server possono aggiornarsi in momenti diversi. Le copie già esportate devono restare leggibili.

## Decisione

- `repeat` contiene una RRULE (RFC 5545) senza prefisso `RRULE:`, oppure `none`. La migrazione 9 aggiunge a task ed eventi `repeat_step` e `repeat_text` e ai soli task `repeat_from`. Converte le righe vecchie, anche eliminate, usando come riferimento Data o Inizio e incrementando la revisione di sync senza cambiare `updated_at`. Aggiorna anche le istantanee dei calendari collegati. Lo store converte le righe correnti e le basi di merge in `raptor.data.v1`.
- Il modello condiviso valida le regole e usa `ical.js` per calcolarle. Il server usa la libreria installata. Browser e WebView usano lo stesso bundle incluso negli asset. Le regole al singolare fissano il giorno, ad esempio `FREQ=WEEKLY;BYDAY=WE` per una serie settimanale di mercoledì. Se quel giorno manca in un mese, la serie usa l'ultimo giorno di quel mese. Il 29 febbraio annuale è `BYMONTH=2;BYMONTHDAY=-1`. Le settimane alterne si contano dalla prima data utile.
- Il solo valore speciale di `repeat_from` è `completion` e vale per gli intervalli dei task («ogni!»). Il modello separa il modo di contare dalla RRULE. I giorni feriali sono lunedì–venerdì. Con un passo maggiore di uno, `repeat` contiene `FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR` e `repeat_step` conserva il passo. `UNTIL` comprende il giorno indicato.
- Nel dettaglio del task la Data apre testo, scelte rapide, mese, ora e «Ripeti». Il testo riconosciuto come ricorrenza cambia la serie. Calendario, scelte rapide e testo con una data singola spostano la prossima volta. Per il dettaglio dell'evento restano Inizio, Fine e «Ripeti», senza testo libero né opzione Completamento. Il menu e «Personalizza» generano la stessa rappresentazione del testo. La frase scritta o generata si conserva in `repeat_text`. Quando la regola cambia senza una frase nuova, l'interfaccia ricava il testo dalla nuova regola.
- L'API v1 accetta solo regole calcolabili dal modello e risponde con 400 per valori o metadati incompatibili. L'import da Todoist parte da `due.string` o dalla frase della colonna Data nel CSV. Le forme di C3 e C6 entrano nella rappresentazione condivisa, le altre conservano il testo originale nelle note. La riga importata conserva la prossima data indicata dalla fonte.
- Il calendario sottoscritto `.ics` esporta `RRULE` e, per i task dal completamento, `X-RAPTOR-REPEAT-FROM:COMPLETION`. Per i feriali con passo maggiore di uno esporta le singole date future come `RDATE` entro 550 giorni da oggi o dall'inizio se successivo, rispettando la fine inclusa. Un client esterno può leggere le date future, mentre il completamento resta gestito da Raptor.
- La Copia passa al formato 3, con i campi delle ricorrenze nei task e negli eventi. In lettura converte i formati 1 e 2 usando le stesse regole dei dati locali e della migrazione del server.

## Conseguenze

- Il sync annuncia la compatibilità con `rrule: 1`. Il server preserva le regole esistenti in presenza di scritture da app che non annunciano tale capacità. L'app trattiene i ricorrenti, i loro discendenti non ancora sincronizzati e le eliminazioni di progetti in conflitto con quella coda finché il server non si aggiorna. I dati locali restano utilizzabili.
- Il formato della Copia è separato dalla versione dello schema. Un lettore fermo ai formati 1 o 2 rifiuta il formato 3 e chiede l'aggiornamento. Il rilascio del backup iniziale resta indipendente dalle migrazioni successive.
- L'inserimento rapido esteso è del vessel D. Il calcolo delle ricorrenze esclude le forme non decise in C3, fra cui le serie a orari multipli e i giorni lavorativi di un mese.
- Sono scartati i valori proprietari in `repeat` e le RRULE non standard per il passo feriale. Conservare il passo a parte permette il calcolo locale senza pubblicare nei calendari esterni una regola giornaliera errata.
