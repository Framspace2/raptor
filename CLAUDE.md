# Raptor — Shipyard per agenti e persone

## Convenzioni del progetto
- Tutto in italiano: testi dell'interfaccia, commenti, messaggi di commit, README. (Perché: è la lingua del prodotto e della storia del repo.)
- Messaggi di commit: titolo di una riga, «Area: cosa cambia» o una frase descrittiva; se serve, una riga vuota e un corpo che spiega il perché. Il `(#N)` in fondo al titolo lo aggiunge GitHub con lo squash ed è il numero della PR, non chiude issue. (Perché: le note di release automatiche si costruiscono dai titoli dei commit e, per i merge, dalla prima riga del corpo.)

## Quando il lavoro è finito
1. Se il container di sviluppo non è acceso o sono cambiate le dipendenze, avvialo con `docker compose -f compose.dev.yml up -d --build -V`.
2. `docker compose -f compose.dev.yml exec -T raptor npm test` passa. (Perché: il container ha lo stesso Node 24 della produzione e `TZ=Europe/Rome`, che serve ai test sulle date; la CI usa ancora Node 20.)
3. Se la modifica tocca `backend/public/` o `android/`, scrivi nel resoconto (e nella PR, se c'è) se l'hai provata nell'app Android e con quale risultato, oppure «non provato nell'app Android». (Perché: quella interfaccia gira anche nella WebView dell'app senza server e nessun controllo automatico la prova lì; vedi i principi sotto. Per provarla: README › Sviluppo.)

## Principi di architettura
- `backend/public/` è anche l'interfaccia dell'app Android, copiata nell'APK al build. Ogni modifica lì deve funzionare sia servita dal server sia dentro la WebView senza server. (Perché: l'app parte senza server e sincronizza solo se se ne collega uno.)
- Le regole sui task stanno in `backend/public/js/model.js`, condiviso da browser, app e server Node. Una regola sui task si scrive lì una volta, non duplicata in `server.js` o `app.js`. (Perché: tre copie divergono.)
- Date e ore restano stringhe locali `YYYY-MM-DD`/`HH:MM`; si usano gli helper di `model.js` invece di `Date` in UTC. (Perché: un promemoria «alle 9» è alle 9 nel fuso di chi lo legge; sul server vale il `TZ` del processo.)
- Ogni cambio di schema del DB è una voce nuova in fondo a `MIGRATIONS` in `backend/db.js`; le voci già presenti non si modificano. (Perché: `PRAGMA user_version` registra quante voci un DB installato ha già eseguito, quindi una voce modificata non riparte mai su quei server.)

## Decisioni architetturali
Una scelta architetturalmente significativa nel senso di Michael Nygard (tocca struttura, caratteristiche non funzionali, dipendenze, interfacce o tecniche di costruzione) e costosa da annullare va in un ADR: un file per decisione, numerato da 0001, con le sezioni Stato, Contesto, Decisione, Conseguenze, scritto insieme alla modifica. L'issue rimanda all'ADR invece di ripeterne il contenuto. Il primo ADR crea la cartella delle decisioni (adr dentro docs) e aggiunge qui la sua voce d'indice.

In Raptor di solito lo è una scelta che:
- cambia forma o significato dei dati già salvati: tabelle e colonne del DB quando una migrazione trasforma o elimina dati, le chiavi `raptor.*` in localStorage, l'origine della WebView;
- cambia un'interfaccia usata da una versione diversa: gli endpoint chiamati da `backend/public/js/store.js` o dal codice nativo Android (`/api/sync` e gli altri), l'API pubblica `/api/v1`;
- cambia un contratto con terzi: firma e payload dei webhook, URL `.ics`, formati di import ed export;
- cambia come server e app si aggiornano o si identificano: `aggiorna.sh`, tag `v*`/`android-v*`, `Updater.kt`, `applicationId`, `minSdk`, firma dell'APK;
- aggiunge una dipendenza di runtime difficile da togliere (`dependencies` in `backend/package.json`, `implementation` in Gradle).

Un indice, una colonna aggiunta, un ritocco dell'interfaccia o una dipendenza solo di sviluppo non chiedono un ADR. (Perché: server e app si aggiornano da soli in momenti diversi, quindi un APK vecchio parla con un server nuovo e viceversa, e i dati già salvati non si riscrivono a posteriori.)

Indice:
- [0005 · Copia dei propri dati](docs/adr/0005-backup-utente.md): formato del file, ripristino, e righe nuove in `/api/sync` (`_base: null`, `taken`).

## Lavoro su GitHub
- Prima di aprire un ramo o scrivere codice per l'issue N, leggi con `gh issue view N` l'assegnatario e la riga «Sviluppatore:» nel corpo. Se una delle due indica una persona diversa da te (`gh api user -q .login`), chiedi prima di iniziare. Se l'issue è libera, assegnala a te con `gh issue edit N --add-assignee @me`. (Perché: un'issue aperta e non assegnata è libera, come fissa la mappa #66, e due persone non lavorano sulla stessa issue senza saperlo.)
- Un agente non fa il merge di una PR e non pusha su `main` di sua iniziativa: lascia il lavoro pronto e scrivi nel resoconto chi lo unirà. Il merge spetta a chi è assegnato alla PR o, se non è assegnata, al proprietario del repo (ranzaWARE); l'agente lo fa solo se quella persona lo chiede nella sessione. (Perché: ogni modifica al server o all'app che arriva su `main` pubblica da sola la release, `main` non ha protezioni su GitHub, e chi la unisce ne risponde.)
- Se una PR aggiunge una funzione visibile a chi usa Raptor, nella stessa PR alza la minore della versione base, oltre l'ultima pubblicata (0.1.44 → 0.2.0). Server: `version` in `backend/package.json` e nei due punti in testa a `backend/package-lock.json`. App: il valore di riserva di `versionName` in `android/app/build.gradle.kts`. Se la funzione sta in `backend/public/` si alzano entrambe. Correzioni e lavori interni non toccano la base. (Perché: `.github/scripts/prossima-versione.sh` pubblica la base solo se supera l'ultima release, altrimenti alza da solo la patch: senza questo passo una funzione nuova esce come una correzione.)
- Un'issue con un punto esplicito da verificare nell'app Todoist si chiude solo con una di queste prove, scritta nell'issue:
  1. conferma esplicita dello sviluppatore dell'issue che la verifica è stata fatta;
  2. verifica fatta dall'agente stesso: passi seguiti nell'app Todoist (ad esempio sull'emulatore di #40) e risultato osservato; pagine d'aiuto e memoria non contano;
  3. la ragione per cui Raptor si scosta da Todoist, confermata esplicitamente dallo sviluppatore dell'issue.

  Finché manca, scrivi «Refs #N» invece di parole di chiusura (close, fix, resolve e varianti) nel titolo o nel corpo della PR e nei messaggi di commit, e lascia l'issue aperta. (Perché: GitHub chiude l'issue da solo quando quelle parole arrivano su `main`; il comportamento di Todoist è il criterio di accettazione, e una supposizione su di esso non lo è.)

## Guida per gli agenti
- Prima di scrivere spec, issue, testi dell'interfaccia o nuovi simboli di dominio, leggi `GLOSSARY.md`: nei conflitti di termini prevale il glossario, e ogni nuovo termine con un confine specifico di Raptor si registra lì appena si fissa. (Perché: evita che UI, codice e ticket usino sinonimi diversi per la stessa cosa.)
- La consegna segue il flusso canonico plan → execute → review → verify; eventuali pipeline governate esterne sono solo opt-in su richiesta esplicita. (Perché: separa progettazione, modifica, revisione indipendente e verifica finale senza sovrapporre i ruoli.)
- Quando una superficie rinviata compare per la prima volta (standard, decisioni, conoscenza di business, skill di progetto, design system), riceve qui una sezione di indice nel momento in cui viene creata, non prima; le skill locali (fuori da git) non vanno indicizzate. (Perché: l'indice serve a chi clona il repo, che le skill locali non le ha.)
