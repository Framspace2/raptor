# 0011 · Copia del database prima delle migrazioni

## Stato
Accettata, dicembre 2026. Issue #173.

## Contesto
Le voci di `MIGRATIONS` trasformano o eliminano dati e non hanno il passo inverso. Un aggiornamento ne può eseguire molte insieme: se ognuna fosse una transazione a sé e la terza fallisse, le prime due resterebbero, e il database sarebbe a metà strada: la versione vecchia lo rifiuta e la nuova si ferma sempre allo stesso punto. Anche quando riescono tutte, la versione nuova può non funzionare. Il backup notturno può essere vecchio di un giorno, o mancare.

I server si aggiornano in due modi: con `aggiorna.sh`, o cambiando immagine con WUD, Watchtower o Portainer, dove nessuno script nostro gira prima.

## Decisione
- **Le voci da eseguire girano in una sola transazione per aggiornamento.** Se una fallisce il database torna allo schema di partenza e la versione di prima lo apre ancora, anche dove nessuno script nostro rimette la copia. L'errore nel log dice a quale voce si è fermato.
- **La copia la fa il server**, in `migrate()`, prima della prima voce da eseguire: è l'unico punto da cui passano tutti gli aggiornamenti.
- **File:** `<database>.schema-<N>` accanto al database, con `N` lo schema di partenza. `VACUUM INTO` su un file `.tmp`, controllo di integrità, `fsync`, poi rinomina: un file con il nome definitivo è sempre intero.
- **Se la copia non riesce non si migra** e il server non parte, con il motivo nel log.
- **Si rifà a ogni avvio che deve migrare**, così contiene le ultime scritture prima del tentativo.
- **Un database appena creato non si copia** (schema 0 e nessun utente).

## Scartate
- **Copia in `aggiorna.sh`:** non copre chi cambia immagine da solo.
- **Solo la transazione unica, senza copia:** resta il caso di una migrazione che riesce con una versione che poi non funziona.
- **Migrazioni con il passo inverso:** quelle che eliminano colonne non possono riavere i dati.

## Conseguenze
- Una voce di `MIGRATIONS` non può usare `VACUUM` né cambiare `PRAGMA foreign_keys`: dentro una transazione non hanno effetto o danno errore.
- Durante l'aggiornamento serve spazio libero pari al database, e l'avvio dura di più.
- Le copie restano nel volume, una per schema di partenza: si cancellano a mano. Contengono tutti i dati, come il database.
- La copia non comprende gli allegati, che le migrazioni non toccano.
