# Confronto delle superfici

Fotografa le nove schermate del criterio d'arrivo della spec #89 (Oggi, Prossimi, Sveglie, Progetti, dentro un progetto, aggiunta, dettaglio, Ricerca, Impostazioni) sulle cinque superfici, e confronta due serie pixel per pixel. Serve a provare che una modifica pensata per l'app Android non cambia il PC né il browser del telefono. Non fa parte di `npm test`.

| Superficie | Finestra | Ponte nativo | Sveglie |
|---|---|---|---|
| `pc-1280` | 1280×800 | no | pannello laterale |
| `pc-800` | 800×800 | no | scheda |
| `telefono` | 412×915, touch | no | scheda |
| `app` | 412×915, touch | `RaptorNative` simulato | scheda |
| `app-1280` | 1280×800, touch | `RaptorNative` simulato | pannello laterale |

`app-1280` è l'app su uno schermo largo: deve tenere il layout del PC, quindi `confronta` la tratta come fuori dall'app.

## Le schermate
Ogni schermata parte da una pagina appena caricata, fa un'azione e aspetta il suo segnale (al massimo 5 s), poi che la pagina non abbia richieste in volo:

| Schermata | Azione | Segnale |
|---|---|---|
| `01-oggi` | scheda Oggi | titolo della vista «Oggi» |
| `02-prossimi` | scheda Prossimi | titolo «Prossimi» |
| `03-sveglie` | in Oggi, tocco su «Sveglia 07:00» (`data-act="alarms"`) | sotto 1280px titolo «Sveglie» (la scheda); da 1280px in su `#sideSheet` aperto col titolo «Sveglie» (da lì non c'è la scheda) |
| `04-progetti` | scheda Progetti; nella superficie `app` scheda Naviga | titolo «Progetti»; in `app` titolo «Naviga» |
| `05-progetto` | il progetto Casa (in `app` da Naviga, «I miei progetti») | titolo «Casa» |
| `06-aggiunta` | il + (`data-act="newTask"`) | `#taskSheet` aperto con `.isNew`; nella superficie `app` `#qaSheet` aperto col campo `#quick` dentro (l'Aggiunta rapida, #96) |
| `07-dettaglio` | tocco su «Rinnovare l'assicurazione auto» | `#taskSheet` aperto con `.isEdit` |
| `08-ricerca` | lente, «bolletta» | nei risultati la bolletta e non il pane |
| `09-impostazioni` | `data-act="settings"` | `#sideSheet` aperto col titolo «Impostazioni» |

Nell'app sotto i 1280px Progetti non è più nella barra (#92): solo per la superficie `app` le schermate 04 e 05 passano da Naviga; le altre superfici fanno le stesse azioni di prima.

Nell'app sotto i 1280px il + apre l'Aggiunta rapida (#96) invece del pannello del task: solo per la superficie `app` la schermata 06 aspetta `#qaSheet`; l'azione è la stessa per tutte.

Nell'app sotto i 1280px il tocco su un task apre il Foglio del task (#97), con la stessa classe `.isEdit`: parte a metà schermo e lì il contenuto non scorre, quindi per la superficie `app` la schermata 07 non ha la `-fondo`.

Per Prossimi, dettaglio e Impostazioni lo script porta in fondo il contenitore che scorre e scatta una seconda schermata `-fondo`; se non c'è niente da scorrere lo scrive e non la scatta (con questi dati Prossimi sta tutto in una schermata).

Il service worker vero è bloccato e lo script ne mette uno finto, senza iscrizione alle notifiche push: con quello vero bloccato `navigator.serviceWorker.ready` non si risolverebbe e il foglio Impostazioni non si aprirebbe.

## Preparazione (una volta)
    cd scripts/superfici && npm install      # solo playwright-core; usa Chrome di sistema

Servono anche `python3` (serve `backend/public` sulla porta 8137) e `/usr/bin/google-chrome`. Altro Chrome: `CHROME=/percorso`; altra porta: `PORTA=8140`; altra cartella da servire: `PUBLIC=/percorso` (una cartella come `backend/public`).

## Uso
La serie «prima» si scatta dal codice prima della modifica, estratto da git in una cartella a parte:

    rm -rf /tmp/prima && mkdir -p /tmp/prima && git archive <commit> backend/public | tar -x -C /tmp/prima
    PUBLIC=/tmp/prima/backend/public node superfici.js scatta ../../tmp/superfici/prima
    node superfici.js scatta ../../tmp/superfici/dopo       # il codice di adesso
    node superfici.js confronta ../../tmp/superfici/prima ../../tmp/superfici/dopo

`scatta` esce con codice 1 se una schermata fallisce (azione con selettore assente, attesa scaduta o segnale mancante), se `<html>` non ha la classe `app` solo nelle superfici `app` e `app-1280`, se due schermate della stessa superficie sono identiche o se la pagina scrive errori (`pageerror`, `console.error`); le schermate riuscite restano comunque. Esce con 2 se non parte o non riesce a usare il browser (argomenti errati, python3 assente, porta già occupata, cartella senza `index.html`, Chrome non avviabile).

`confronta` elenca le schermate diverse, con la percentuale di pixel diversi e il riquadro che li contiene, ed esce con codice 1 se ce n'è almeno una fuori dall'app (le differenze in `app--*` sono attese, quelle in `app-1280--*` no). Le schermate restano in `tmp/`, fuori da git.

## Perché due serie dello stesso codice sono identiche
- Dati di prova creati dallo script con lo store dell'app, con identificativi fissi; mai task veri. Nel browser le chiamate `/api/*` le risponde un server finto dentro lo script.
- Data e ora fisse (lunedì 14 dicembre 2026, ore 10, Europe/Rome) con l'orologio di Playwright; lingua it-IT, tema chiaro.
- Animazioni CSS ferme, GIF della mascotte ridotte al primo fotogramma, Chrome senza GPU e con profilo colore sRGB.
- Ogni schermata parte da una pagina appena caricata e si scatta quando è arrivato il suo segnale, non dopo un tempo fisso.

Se due `scatta` consecutivi sullo stesso codice danno schermate diverse, il confronto non vale: cerca cosa cambia da solo (orari, animazioni, dati) e fermalo nello script.
