---
paths:
  - "backend/public/js/store.js"
  - "backend/server.js"
  - "backend/db.js"
---

# Dati e sync

## Un progetto eliminato parte per ultimo e da solo
In `sync()` (`backend/public/js/store.js`) le righe con `deleted: 1` di `projects` vanno in una richiesta che non contiene altre righe, dopo che tutte le altre modifiche in coda sono partite. Lo stesso vale per ogni nuova eliminazione a cascata del server.

Perché: il server elimina con il progetto i Task che vi trova ancora. Se uno spostamento in coda arriva dopo l'eliminazione, il Task spostato è già cancellato e non torna.

Si controlla così: un test mette in coda, senza rete, lo spostamento di un Task e l'eliminazione del progetto da cui esce, poi sincronizza; il Task deve essere vivo nel progetto nuovo. L'esempio è «progetto eliminato con modifiche in coda» in `backend/tests/backup-utente.test.js`.

Chi aggiunge una cascata o cambia i lotti scrive prima quel test per la nuova riga.
