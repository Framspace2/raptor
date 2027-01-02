# Indice degli ADR

Una riga per ADR: il titolo e quando leggerlo. Che cosa è stato deciso sta solo nell'ADR. (Perché: un riassunto qui andrebbe riscritto a ogni modifica dell'ADR.) Quando serve un ADR nuovo lo dice [l'ultima sezione](#quando-serve-un-adr).

| ADR | Leggilo prima di cambiare |
|---|---|
| [0001 · Sottotask fino a 4 livelli](0001-sottotask-a-quattro-livelli.md) | i livelli dei sottotask, o che cosa succede ai figli quando si chiude, si sposta o si elimina un task |
| [0002 · In arrivo come progetto vero](0002-in-arrivo-come-progetto.md) | le regole di In arrivo, o i task senza progetto |
| [0003 · Sezioni e colonne Kanban come un'unica entità](0003-sezioni-e-colonne-kanban.md) | sezioni, colonne Kanban, vista salvata del progetto o eliminazione di un progetto |
| [0004 · Ordine manuale dei Task](0004-ordine-manuale.md) | l'ordine dei task o il punto in cui entra un task nuovo |
| [0005 · Copia dei propri dati: formato del file e ripristino](0005-backup-utente.md) | un campo salvato che deve entrare nella copia, il ripristino, come il sync tratta le righe nuove, o l'ordine in cui invia le modifiche e le eliminazioni a cascata |
| [0006 · Ricorrenze dei task e degli eventi](0006-ricorrenze.md) | come si salvano, si leggono o si calcolano le ripetizioni |
| [0007 · Sintassi del testo di un task](0007-sintassi-inserimento-rapido.md) | simboli e date riconosciuti nella barra, nel titolo di un task aperto, in Scrivi in blocco, nel `text` dell'API e nelle mail, o il promemoria di un task nuovo |
| [0008 · Dati della durata dei task](0008-dati-della-durata.md) | la durata dei task |
| [0009 · Filtri personali e attribuzione dei task](0009-filtri-personali.md) | ricerca, filtri salvati, creatore di un task o chi lo ha assegnato |
| [0010 · Aggiornamento automatico del server](0010-aggiornamento-del-server.md) | `aggiorna.sh`, `installa.sh` o la pubblicazione dell'immagine |
| [0011 · Copia del database prima delle migrazioni](0011-copia-prima-delle-migrazioni.md) | `migrate()` o una voce nuova di `MIGRATIONS` |
| [0012 · Chi lascia un progetto lascia lì quello che ha creato](0012-chi-lascia-un-progetto.md) | permessi e condivisione dei progetti |
| [0013 · CalDAV in rete privata solo col consenso di chi gestisce il server](0013-caldav-in-rete-privata.md) | gli indirizzi che il server può chiamare per CalDAV |
| [0014 · Le copie nei calendari esterni portano l'id dell'evento di Raptor](0014-copie-marcate-nei-calendari.md) | come si creano o si riabbinano gli eventi nei calendari collegati |
| [0015 · Come si riconosce un utente SSO](0015-identita-sso.md) | l'accesso con un provider esterno |
| [0016 · Eliminare un utente non cancella i progetti che vedono altri](0016-eredita-dei-progetti.md) | l'eliminazione di un utente o chi eredita i suoi progetti |
| [0017 · Se il server rifiuta di eliminare un progetto, ne riporta i contenuti](0017-eliminazioni-rifiutate.md) | chi può eliminare un progetto, o che cosa torna quando il server rifiuta |
| [0018 · Modifiche senza esito nel sync](0018-modifiche-senza-esito-nel-sync.md) | `/api/sync`, la coda delle modifiche, più schede aperte, il cambio di utente o il ritorno del server a un Backup |
| [0019 · Promemoria personali in una tabella propria](0019-promemoria-personali.md) | i promemoria dei task: dati, permessi, sync, o quando avvisano |
| [0020 · Più calendari per account, inviti e abbonamenti](0020-piu-calendari-e-inviti.md) | i calendari collegati, a quale va un evento, partecipanti e risposte, gli abbonamenti e i file `.ics` |
| [0021 · Chiavi dei calendari anche dalle Impostazioni](0021-chiavi-dei-calendari-dalle-impostazioni.md) | come si attivano Google, Outlook e CalDAV sul server, o dove stanno le loro chiavi |
| [0022 · Widget Android: elenchi pronti e completamento ad app chiusa](0022-widget-android.md) | i widget Android, `widgetData`, `/api/widget` o la coda delle azioni fatte ad app chiusa |

## Quando serve un ADR
Una scelta architetturalmente significativa nel senso di Michael Nygard (tocca struttura, caratteristiche non funzionali, dipendenze, interfacce o tecniche di costruzione) e costosa da annullare va in un ADR: un file per decisione in `docs/adr/`, numerato da 0001, con le sezioni Stato, Contesto, Decisione, Conseguenze, scritto insieme alla modifica. L'issue rimanda all'ADR invece di ripeterne il contenuto. Ogni ADR nuovo ha la sua riga nella tabella qui sopra: titolo e quando leggerlo, senza riassunto.

In Raptor di solito lo è una scelta che:
- cambia forma o significato dei dati già salvati: tabelle e colonne del DB quando una migrazione trasforma o elimina dati, le chiavi `raptor.*` in localStorage, l'origine della WebView;
- cambia un'interfaccia usata da una versione diversa: gli endpoint chiamati da `backend/public/js/store.js` o dal codice nativo Android (`/api/sync` e gli altri), l'API pubblica `/api/v1`;
- cambia un contratto con terzi: firma e payload dei webhook, URL `.ics`, formati di import ed export;
- cambia come server e app si aggiornano o si identificano: `aggiorna.sh`, tag `v*`/`android-v*`, `Updater.kt`, `applicationId`, `minSdk`, firma dell'APK;
- aggiunge una dipendenza di runtime difficile da togliere (`dependencies` in `backend/package.json`, `implementation` in Gradle).

Un indice, una colonna aggiunta, un ritocco dell'interfaccia o una dipendenza solo di sviluppo non chiedono un ADR. (Perché: server e app si aggiornano da soli in momenti diversi, quindi un APK vecchio parla con un server nuovo e viceversa, e i dati già salvati non si riscrivono a posteriori.)
