# Raptor — Shipyard per agenti e persone

## Convenzioni del progetto
- Tutto in italiano: testi dell'interfaccia, commenti, messaggi di commit, README. (Perché: è la lingua del prodotto e della storia del repo.)
- Titoli di commit e PR: `tipo(area): cosa cambia`, su una riga, minuscolo e senza punto finale, per esempio `fix(android): la sveglia suona anche dopo un riavvio`. Se serve, una riga vuota e un corpo che spiega il perché.
  - Tipi: `feat` funzione nuova, `fix` correzione, `perf`, `refactor`, `docs`, `test`, `chore` tutto il resto.
  - Aree: `server`, `web` (`backend/public/`), `android`, `sync`, `ci`. Se la modifica ne tocca più d'una, la principale; se non ce n'è una, `tipo: cosa cambia`.
  - `!` prima dei due punti (`feat(server)!: …`) se chi usa o gestisce Raptor deve fare qualcosa per aggiornare; il corpo dice che cosa.
  - Il `(#N)` in fondo al titolo lo aggiunge GitHub con lo squash ed è il numero della PR. Non scrivere mai il numero di un'issue subito dopo il tipo (`fix: #12`): GitHub la chiuderebbe. Il tipo `fix` da solo non chiude niente.
- Rami: `tipo/descrizione-breve`, con gli stessi tipi dei commit, per esempio `fix/sveglia-dopo-riavvio`. Niente prefissi che indicano chi o che cosa ha scritto il codice (`ai/`, `claude/`, `codex/`). (Perché: il nome dice che cosa cambia, non con quale strumento.)

## Quando il lavoro è finito
1. Se il container di sviluppo non è acceso o sono cambiate le dipendenze, avvialo con `docker compose -f compose.dev.yml up -d --build -V`.
2. `docker compose -f compose.dev.yml exec -T raptor npm test` passa. (Perché: il container ha lo stesso Node 24 della produzione e `TZ=Europe/Rome`, che serve ai test sulle date; anche la CI prova su Node 24.)
3. Se la modifica tocca `backend/public/` o `android/`, scrivi nel resoconto (e nella PR, se c'è) se l'hai provata nell'app Android e con quale risultato, oppure «non provato nell'app Android». (Perché: quella interfaccia gira anche nella WebView dell'app senza server e nessun controllo automatico la prova lì; vedi i principi sotto. Per provarla: README › Sviluppo.)

## Principi di architettura
- `backend/public/` è anche l'interfaccia dell'app Android, copiata nell'APK al build. Ogni modifica lì deve funzionare sia servita dal server sia dentro la WebView senza server. (Perché: l'app parte senza server e sincronizza solo se se ne collega uno.)
- Le regole sui task stanno in `backend/public/js/model.js`, condiviso da browser, app e server Node. Una regola sui task si scrive lì una volta, non duplicata in `server.js` o `app.js`. (Perché: tre copie divergono.)
- Date e ore restano stringhe locali `YYYY-MM-DD`/`HH:MM`; si usano gli helper di `model.js` invece di `Date` in UTC. (Perché: un promemoria «alle 9» è alle 9 nel fuso di chi lo legge; sul server vale il `TZ` del processo.)
- Ogni cambio di schema del DB è una voce nuova in fondo a `MIGRATIONS` in `backend/db.js`; le voci già presenti non si modificano. (Perché: `PRAGMA user_version` registra quante voci un DB installato ha già eseguito, quindi una voce modificata non riparte mai su quei server.)

## Decisioni architetturali
Una scelta architetturalmente significativa nel senso di Michael Nygard (tocca struttura, caratteristiche non funzionali, dipendenze, interfacce o tecniche di costruzione) e costosa da annullare va in un ADR: un file per decisione, numerato da 0001, con le sezioni Stato, Contesto, Decisione, Conseguenze, scritto insieme alla modifica. L'issue rimanda all'ADR invece di ripeterne il contenuto. Ogni ADR ha la sua voce nell'indice qui sotto.

In Raptor di solito lo è una scelta che:
- cambia forma o significato dei dati già salvati: tabelle e colonne del DB quando una migrazione trasforma o elimina dati, le chiavi `raptor.*` in localStorage, l'origine della WebView;
- cambia un'interfaccia usata da una versione diversa: gli endpoint chiamati da `backend/public/js/store.js` o dal codice nativo Android (`/api/sync` e gli altri), l'API pubblica `/api/v1`;
- cambia un contratto con terzi: firma e payload dei webhook, URL `.ics`, formati di import ed export;
- cambia come server e app si aggiornano o si identificano: `aggiorna.sh`, tag `v*`/`android-v*`, `Updater.kt`, `applicationId`, `minSdk`, firma dell'APK;
- aggiunge una dipendenza di runtime difficile da togliere (`dependencies` in `backend/package.json`, `implementation` in Gradle).

Un indice, una colonna aggiunta, un ritocco dell'interfaccia o una dipendenza solo di sviluppo non chiedono un ADR. (Perché: server e app si aggiornano da soli in momenti diversi, quindi un APK vecchio parla con un server nuovo e viceversa, e i dati già salvati non si riscrivono a posteriori.)

Indice (`docs/adr/`):
- [0001 · Sottotask fino a 4 livelli](docs/adr/0001-sottotask-a-quattro-livelli.md): limite, cascate, riparazione dei dati salvati, `DELETE /api/v1` a cascata, convivenza con APK e server vecchi, stato «compresso» per utente.
- [0002 · In arrivo come progetto vero](docs/adr/0002-in-arrivo-come-progetto.md): una riga `inbox_project` per utente, regole, migrazione 5, convivenza con APK e server vecchi, API v1, import da Todoist.
- [0003 · Sezioni e colonne Kanban come un'unica entità](docs/adr/0003-sezioni-e-colonne-kanban.md): tabella `sections` e `tasks.section_id`, migrazione 6 da `board`/`col`, taglio netto, sync, API v1 e webhook con `section_id`, eliminazione a cascata di sezione e progetto, compressione per utente (migrazione 7), vista salvata sul progetto (`projects.view`, migrazione 13, `views: 1` nel sync), convivenza con APK e server vecchi.
- [0004 · Ordine manuale dei Task](docs/adr/0004-ordine-manuale.md): `tasks.position` per il progetto, migrazione 8 (`task_order`, `view_sort`) per l'ordine personale e la scelta per vista, regola d'inserimento, annuncio `order: 1` nel sync, `position` in API v1, import in Manuale, convivenza con APK e server vecchi.
- [0005 · Copia dei propri dati](docs/adr/0005-backup-utente.md): file `.zip` e `format` (oggi 5), lettura dei formati da 1 a 4, `SCHEMA`, anteprima, ripristino, `/api/backup`, righe nuove in `/api/sync` (`_base: null`, `taken`), convivenza con APK e server vecchi.
- [0006 · Ricorrenze dei task e degli eventi](docs/adr/0006-ricorrenze.md): RRULE, completamento, passo dei feriali e frase, migrazione 9, sync e API v1, import, .ics e formato 3 della Copia.
- [0007 · Sintassi della creazione da testo](docs/adr/0007-sintassi-inserimento-rapido.md): simboli, date, campo text di API v1 e oggetto delle mail.
- [0008 · Dati della durata](docs/adr/0008-dati-della-durata.md): `duration` e `duration_unit`, migrazione 10, sync con APK e server vecchi (l'app trattiene i task con durata), API v1, formato 4 della Copia.
- [0009 · Filtri personali](docs/adr/0009-filtri-personali.md): filtri per utente, migrazione 11, sync e account, ritiro di `raptor.saved`, formato 5 della Copia.
- [0010 · Aggiornamento automatico del server](docs/adr/0010-aggiornamento-del-server.md): `aggiorna.sh` segue le release, etichetta di versione dell'immagine, nuovo tentativo, ritorno alla versione di prima, release saltate, lock.
- [0011 · Copia del database prima delle migrazioni](docs/adr/0011-copia-prima-delle-migrazioni.md): `<database>.schema-<N>` fatta da `migrate()`, quando si rifà, cosa succede se non riesce.
- [0012 · Chi lascia un progetto lascia lì quello che ha creato](docs/adr/0012-chi-lascia-un-progetto.md): permessi su task ed eventi di un progetto, passaggio al proprietario, sync e riparazione all'avvio.
- [0013 · CalDAV in rete privata solo col consenso di chi gestisce il server](docs/adr/0013-caldav-in-rete-privata.md): `CALDAV_ALLOW_PRIVATE`, controllo di ogni indirizzo e rimando, cosa succede ai collegamenti esistenti.
- [0014 · Le copie nei calendari esterni portano l'id dell'evento di Raptor](docs/adr/0014-copie-marcate-nei-calendari.md): come si riconoscono dopo un ricollegamento o una risposta persa, cosa succede alle copie già esistenti.
- [0015 · Come si riconosce un utente SSO](docs/adr/0015-identita-sso.md): `iss` e `sub` invece del nome, migrazione 12, aggancio una tantum degli account esistenti.
- [0016 · Eliminare un utente non cancella i progetti che vedono altri](docs/adr/0016-eredita-dei-progetti.md): chi eredita progetti e sottoprogetti, righe rimaste senza progetto riparate all'avvio.
- [0017 · Se il server rifiuta di eliminare un progetto, ne riporta i contenuti](docs/adr/0017-eliminazioni-rifiutate.md): che cosa torna quando un'app elimina il progetto di un altro, con quali limiti.
- [0018 · Modifiche senza esito nel sync](docs/adr/0018-modifiche-senza-esito-nel-sync.md): `tries` e `_sent` dopo una risposta persa, `deleting` e `denied` in `/api/sync`, più schede e `X-Raptor-User`, server riportato a un Backup (`told_rev`, `restored:<utente>`, `seen`).

## Standard
- [Dati e sync](docs/standards/data.md): leggilo prima di cambiare `sync()`, i lotti o una cancellazione a cascata.

## Lavoro su GitHub
- Prima di aprire un ramo o scrivere codice per l'issue N, leggi con `gh issue view N` l'assegnatario e la riga «Sviluppatore:» nel corpo. Se una delle due indica una persona diversa da te (`gh api user -q .login`), chiedi prima di iniziare. Se l'issue è libera, assegnala a te con `gh issue edit N --add-assignee @me`. (Perché: un'issue aperta e non assegnata è libera, come fissa la mappa #66, e due persone non lavorano sulla stessa issue senza saperlo.)
- Un agente non fa il merge di una PR e non pusha su `main` di sua iniziativa: lascia il lavoro pronto e scrivi nel resoconto chi lo unirà. Il merge spetta a chi è assegnato alla PR o, se non è assegnata, al proprietario del repo (ranzaWARE); l'agente lo fa solo se quella persona lo chiede nella sessione. (Perché: ogni modifica al server o all'app che arriva su `main` pubblica da sola la release, `main` non ha protezioni su GitHub, e chi la unisce ne risponde.)
- La versione la decide il titolo della PR: con `feat` o `!` esce la minore successiva (0.2.4 → 0.3.0), altrimenti la patch. Una funzione visibile a chi usa Raptor è quindi sempre `feat`. La versione base si alza a mano solo per una maggiore o per un numero preciso. Server: `version` in `backend/package.json` e nei due punti in testa a `backend/package-lock.json`. App: il valore di riserva di `versionName` in `android/app/build.gradle.kts`. (Perché: `.github/scripts/prossima-versione.sh` legge i titoli e usa la base solo se è più alta; una funzione nuova intitolata `fix` uscirebbe come una correzione.)
- Le note di una release curata stanno in `docs/note-di-versione/<tag>.md` (`v0.3.0.md` per il server, `android-v0.3.0.md` per l'app), nella PR che la pubblica e con questo formato. Le sezioni vuote si tolgono. (Perché: `prossima-versione.sh` usa quel file se esiste; altrimenti divide da solo i titoli nelle stesse sezioni, senza introduzione né autori, e mette in «Altre modifiche» quelli senza `feat`, `fix` o `!`.)

  ```markdown
  Due o tre frasi per chi usa Raptor: che cosa porta la versione e che cosa bisogna fare per aggiornare.

  ## Cosa cambia

  ### Modifiche incompatibili
  - feat(server)!: cosa cambia di @autore in #N

  ### Novità
  - feat(web): cosa cambia di @autore in #N

  ### Correzioni
  - fix(android): cosa cambia di @autore in #N

  **Elenco completo**: https://github.com/ranzaWARE/raptor/compare/<tag precedente>...<tag>
  ```

  Ogni voce è il titolo della PR, con il suo autore e il suo numero. `refactor`, `test` e `chore` senza effetti per chi usa Raptor restano fuori: li copre l'elenco completo.
- Un'issue con un punto esplicito da verificare nell'app Todoist si chiude solo con una di queste prove, scritta nell'issue:
  1. conferma esplicita dello sviluppatore dell'issue che la verifica è stata fatta;
  2. verifica fatta dall'agente stesso: passi seguiti nell'app Todoist (ad esempio sull'emulatore di #40) e risultato osservato; pagine d'aiuto e memoria non contano;
  3. la ragione per cui Raptor si scosta da Todoist, confermata esplicitamente dallo sviluppatore dell'issue.

  Finché manca, scrivi «Refs #N» invece di parole di chiusura (close, fix, resolve e varianti) nel titolo o nel corpo della PR e nei messaggi di commit, e lascia l'issue aperta. (Perché: GitHub chiude l'issue da solo quando quelle parole arrivano su `main`; il comportamento di Todoist è il criterio di accettazione, e una supposizione su di esso non lo è.)

## Guida per gli agenti
- Prima di scrivere spec, issue, testi dell'interfaccia o nuovi simboli di dominio, leggi `GLOSSARY.md`: nei conflitti di termini prevale il glossario, e ogni nuovo termine con un confine specifico di Raptor si registra lì appena si fissa. (Perché: evita che UI, codice e ticket usino sinonimi diversi per la stessa cosa.)
- La consegna segue il flusso canonico plan → execute → review → verify; eventuali pipeline governate esterne sono solo opt-in su richiesta esplicita. (Perché: separa progettazione, modifica, revisione indipendente e verifica finale senza sovrapporre i ruoli.)
- Quando una superficie rinviata compare per la prima volta (standard, decisioni, conoscenza di business, skill di progetto, design system), riceve qui una sezione di indice nel momento in cui viene creata, non prima; le skill locali (fuori da git) non vanno indicizzate. (Perché: l'indice serve a chi clona il repo, che le skill locali non le ha.)
