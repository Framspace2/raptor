# 0009 — Filtri personali e attribuzione dei task

## Stato

Accettata, dicembre 2026. Vessel G della mappa #66, decisioni di [G2](https://github.com/ranzaWARE/raptor/issues/113).

## Contesto

Le ricerche salvate stavano solo sul dispositivo (`raptor.saved`) e la ricerca aveva una sintassi sua, diversa dalla scrittura veloce. Il contesto completo è in [G1](https://github.com/ranzaWARE/raptor/issues/111).

## Decisione

### Query

La stessa grammatica convalida i filtri salvati sul client e sul server.
Parentesi e negazione precedono la congiunzione, che precede la disgiunzione. La virgola separa i risultati in gruppi. Le parole senza operatore esplicito sono testo in titolo e note. Nella barra una query illeggibile cerca il testo letterale. Il salvataggio segnala la sintassi non valida e rende esplicito il testo puro con `cerca:`.

Le ricerche di solo testo mostrano i task da fare; i completati si aprono con «Cerca nei completati». Una lista di filtro li esclude per impostazione iniziale. Il gruppo con `fatti` o `mostra tutto` li ammette. Le priorità esistenti di Raptor sono 1–3 e 0 per il valore predefinito. `p4` e `nessuna priorità` corrispondono entrambe al valore predefinito. Le date relative usano il calendario locale. Con mese e giorno senza anno si usa l’anno corrente. I filtri rapidi combinano i criteri con `&`. La Bacheca ha una colonna per ogni parte della query divisa da virgole, e il Calendario mostra i task che corrispondono alla query.

### Dati e convivenza

Lo schema 11 aggiunge `filters` con nome, query, colore, descrizione, preferito, posizione, timestamp e tombstone. Il server lega ogni filtro all’account autenticato. `GET` e `POST /api/v1/filters` leggono la raccolta e creano un filtro. `GET`, `PATCH` e `DELETE /api/v1/filters/:id` operano sul singolo filtro dello stesso account. La sincronizzazione usa revisione e unione come gli altri dati personali. I client vecchi ignorano la nuova raccolta e le loro scritture lasciano intatti i filtri. Un client nuovo conserva in locale i filtri in coda finché il server non dichiara il supporto. Sul dispositivo righe, modifiche e basi di merge appartengono alla coppia indirizzo del server e account verificato. Una riconnessione allo stesso account ritrova anche le modifiche in attesa. I filtri creati senza account vengono adottati dal primo account autenticato dopo la creazione.

`created_by` è l’utente che ha creato il task, inizializzato dal proprietario per le righe precedenti. `assigned_by` è chi ha aggiunto un destinatario per ultimo e resta vuoto sulle assegnazioni precedenti alla migrazione. Si azzera quando non ci sono più assegnati. Il server determina entrambi i valori e il sync invia anche i nomi per la ricerca. Spostare un task nell’In arrivo di un altro utente cambia il proprietario e conserva il creatore.

All’avvio si cancella `raptor.saved`. Le copie precedenti restano leggibili e le vecchie ricerche vengono ignorate. Il formato 5 include i filtri personali per ripristinarli con gli stessi permessi e le protezioni del sync. Sul server l’attribuzione resta legata alla storia del task. Un task ripristinato come nuovo ha per creatore chi lo ripristina. L’importazione da Todoist riguarda i task e gli altri dati già supportati.

## Conseguenze

- Chi usava la sintassi di ricerca precedente deve imparare quella nuova: le parole vecchie diventano testo cercato alla lettera.
- Le ricerche salvate sui dispositivi non si convertono.
