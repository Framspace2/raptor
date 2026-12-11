# Confronto delle superfici

Fotografa le nove schermate del criterio d'arrivo della spec #89 (Oggi, Prossimi, Sveglie, Progetti, dentro un progetto, aggiunta, dettaglio, Ricerca, Impostazioni) sulle quattro superfici, e confronta due serie pixel per pixel. Serve a provare che una modifica pensata per l'app Android non cambia il PC né il browser del telefono. Non fa parte di `npm test`.

| Superficie | Finestra | Ponte nativo |
|---|---|---|
| `pc-1280` | 1280×800 | no |
| `pc-800` | 800×800 | no |
| `telefono` | 412×915, touch | no |
| `app` | 412×915, touch | `RaptorNative` simulato |

## Preparazione (una volta)
    cd scripts/superfici && npm install      # solo playwright-core; usa Chrome di sistema

Servono anche `python3` (serve `backend/public` sulla porta 8137) e `/usr/bin/google-chrome`. Altro Chrome: `CHROME=/percorso`; altra porta: `PORTA=8140`.

## Uso
    node superfici.js scatta ../../tmp/superfici/prima      # prima della modifica
    node superfici.js scatta ../../tmp/superfici/dopo       # dopo
    node superfici.js confronta ../../tmp/superfici/prima ../../tmp/superfici/dopo

`confronta` elenca le schermate diverse, con la percentuale di pixel diversi e il riquadro che li contiene, ed esce con codice 1 se ce n'è almeno una fuori dall'app (le differenze in `app--*` sono attese). Le schermate restano in `tmp/`, fuori da git.

## Perché due serie dello stesso codice sono identiche
- Dati di prova creati dallo script con lo store dell'app, con identificativi fissi; mai task veri. Nel browser le chiamate `/api/*` le risponde un server finto dentro lo script.
- Data e ora fisse (lunedì 14 dicembre 2026, ore 10, Europe/Rome) con l'orologio di Playwright; lingua it-IT, tema chiaro.
- Animazioni CSS ferme, GIF della mascotte ridotte al primo fotogramma, Chrome senza GPU e con profilo colore sRGB.
- Ogni schermata parte da una pagina appena caricata.

Se due `scatta` consecutivi sullo stesso codice danno schermate diverse, il confronto non vale: cerca cosa cambia da solo (orari, animazioni, dati) e fermalo nello script.
