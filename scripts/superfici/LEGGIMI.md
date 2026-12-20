# Confronto delle superfici

Fotografa le nove schermate del criterio d'arrivo della spec #89 sulle cinque superfici (PC a 1280 e 800 px, browser mobile, app < 1280 px e app ≥ 1280 px) e le confronta pixel per pixel per provare che le modifiche dell'app Android non alterino il PC né il browser del telefono. Non fa parte di `npm test`.

## Preparazione (una volta)

Esegui dalla root del repository:

```bash
npm --prefix scripts/superfici install
```

Richiede `python3` e `/usr/bin/google-chrome` (override con `CHROME=/percorso`, `PORTA=8140`, `PUBLIC=/percorso`). Il comando è pronto quando `node scripts/superfici/superfici.js` può avviare `playwright-core`.

## Uso (dalla root del repository)

1. Estrai la versione di riferimento «prima» in una cartella temporanea pulita:
   ```bash
   rm -rf /tmp/prima && mkdir -p /tmp/prima && git archive <commit> backend/public | tar -x -C /tmp/prima
   ```
   Il passo è completo quando esiste `/tmp/prima/backend/public/index.html`.
2. Scatta la serie «prima»:
   ```bash
   PUBLIC=/tmp/prima/backend/public node scripts/superfici/superfici.js scatta tmp/superfici/prima
   ```
   Il passo è completo quando esce con codice `0` (54 schermate salvate).
3. Scatta la serie «dopo» sul codice corrente:
   ```bash
   node scripts/superfici/superfici.js scatta tmp/superfici/dopo
   ```
   Il passo è completo quando esce con codice `0` senza errori di pagina o classe `app` fuori posto.
4. Confronta le due serie:
   ```bash
   node scripts/superfici/superfici.js confronta tmp/superfici/prima tmp/superfici/dopo
   ```
   Il passo è completo quando esce con codice `0`: le eventuali differenze devono comparire solo su `app--*` (`0` su `pc-1280`, `pc-800`, `telefono` e `app-1280`).

## Codici d'uscita

- `scatta`: `0` se tutte le schermate riescono, `<html>` ha `app` solo su `app` e `app-1280`, nessuna coppia consecutiva è identica e la console è senza errori; `1` se una schermata o un controllo fallisce (le schermate riuscite restano); `2` se mancano prerequisiti di avvio (`PUBLIC`, `python3`, Chrome o porta occupata).
- `confronta`: `0` se fuori dall'app (`pc-1280`, `pc-800`, `telefono`, `app-1280`) non ci sono differenze; `1` se cambia almeno una schermata fuori dall'app.

## Riferimento

- **Superfici, azioni e segnali delle 9 schermate:** la definizione autorevole sta in `scripts/superfici/superfici.js` (`SUPERFICI` e `SCHERMATE`).
- **Come resta deterministico il confronto:** dati fissi creati via `window.RaptorStore`, `/api/*` simulato in locale, orologio Playwright bloccato (`2026-12-14T10:00` Europe/Rome), animazioni CSS ferme, GIF al primo fotogramma (fallisce se un'immagine non si decodifica), service worker finto e sRGB senza GPU.
