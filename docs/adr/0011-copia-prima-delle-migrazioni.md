# 0011 · Copia del database prima delle migrazioni

## Stato
Accettata, dicembre 2026. Issue #173.

## Contesto
Le voci di `MIGRATIONS` trasformano o eliminano dati e non hanno il passo inverso. Ognuna è una transazione, ma se la terza fallisce le prime due restano: il database è a metà strada: la versione vecchia lo rifiuta e la nuova si ferma sempre allo stesso punto. Il backup notturno può essere vecchio di un giorno, o mancare.

I server si aggiornano in due modi: con `aggiorna.sh`, o cambiando immagine con WUD, Watchtower o Portainer, dove nessuno script nostro gira prima.

## Decisione
- **La copia la fa il server**, in `migrate()`, prima della prima voce da eseguire: è l'unico punto da cui passano tutti gli aggiornamenti.
- **File:** `<database>.schema-<N>` accanto al database, con `N` lo schema di partenza. `VACUUM INTO` su un file `.tmp`, controllo di integrità, poi rinomina: un file con il nome definitivo è sempre intero.
- **Se la copia non riesce non si migra** e il server non parte, con il motivo nel log.
- **Si rifà a ogni avvio che deve migrare**, così contiene le ultime scritture prima del tentativo. Dopo una migrazione riuscita solo in parte lo schema di partenza è un altro, quindi la copia iniziale non viene sovrascritta.
- **Un database appena creato non si copia** (schema 0 e nessun utente).

## Scartate
- **Copia in `aggiorna.sh`:** non copre chi cambia immagine da solo.
- **Tutte le migrazioni in una sola transazione:** resta il caso di una migrazione che riesce con una versione che poi non funziona.
- **Migrazioni con il passo inverso:** quelle che eliminano colonne non possono riavere i dati.

## Conseguenze
- Durante l'aggiornamento serve spazio libero pari al database, e l'avvio dura di più.
- Le copie restano nel volume, una per schema di partenza: si cancellano a mano. Contengono tutti i dati, come il database.
- La copia non comprende gli allegati, che le migrazioni non toccano.
