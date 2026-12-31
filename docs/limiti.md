# Limiti della configurazione attuale

Raptor gira in un solo processo Node con un database SQLite (un file, `data/raptor.db`).
Qui i numeri misurati con i test di carico (`scripts/carico`), e quando conviene pensare a qualcosa di più grande.

Misure dell'11 dicembre 2026, su un server cloud con 4 vCPU e Node 22. Raptor usa un core: gli altri restano liberi.

## Come si misura

```bash
cd backend && npm ci --ignore-scripts
DB_PATH=/tmp/prova/raptor.db node ../scripts/carico/seed.js 100 400 40 300   # utenti, task personali, progetti condivisi, task per progetto
node ../scripts/carico/carico.js /tmp/prova 10 1,4,16,64                     # secondi per livello, utenti attivi insieme
```

`seed.js` crea gli utenti, un team con tutti, progetti condivisi col team o con 3-6 persone, task (con assegnati, date, promemoria) ed eventi.
`carico.js` avvia un server vero su quel DB, collega tutti gli utenti e misura:

- il primo sync di un dispositivo nuovo (scarica tutto quello che l'utente vede);
- tutti che aprono l'app insieme su un dispositivo nuovo, e quanto aspetta intanto chi lavora già;
- N utenti attivi insieme che mandano richieste senza pause: 70% sync, 15% modifiche a task (anche condivisi), 8% task nuovi, 4% commenti, 3% registro attività;
- la coerenza: sei persone cambiano campi diversi dello stesso task nello stesso istante, dieci lo stesso campo; poi ognuno confronta quello che ha ricevuto coi sync normali con un sync completo.

## Risultati

| | Piccolo | Medio | Grande |
|---|---|---|---|
| Utenti | 30 | 100 | 300 |
| Task in tutto | 13.000 | 52.000 | 190.000 |
| Task visti da ogni utente | 2.700 | 7.000 | 21.000 |
| Database | 9,5 MB | 28 MB | 98 MB |
| Primo sync di un dispositivo | 60 ms, 1,6 MB (0,1 MB compresso) | 170 ms, 4,2 MB (0,24 MB) | 590 ms, 13 MB (0,7 MB) |
| Tutti aprono insieme un dispositivo nuovo | 1,5 s | 13,5 s | 166 s |
| Memoria del server, picco | 240 MB | 280 MB | 510 MB |
| Richieste al secondo, massimo | 550 | 440 | 220-275 |
| Tempo di risposta con 4 utenti attivi senza pause (mediana / 95%) | 8 / 15 ms | 11 / 20 ms | 17 / 28 ms |
| Tempo di risposta con 16 utenti attivi senza pause | 29 / 49 ms | 36 / 53 ms | 57 / 86 ms |
| Coerenza (nessun campo perso, stessi dati per tutti) | ok | ok | ok |

Errori del server in tutte le prove: zero.

## Quanto chiede un utente

L'app sincronizza una volta al minuto quando è aperta e in primo piano, più una volta dopo ogni modifica (raggruppate in 0,7 s); l'app Android in background chiede le sveglie ogni 15 minuti.
Un utente che lavora tutto il giorno con Raptor aperto fa quindi 1-3 richieste al minuto.

100 persone attive nello stesso momento fanno 2-5 richieste al secondo: l'1-2% di quello che il server regge con 100 utenti.

## Conclusione

Per un'azienda di decine di persone la configurazione attuale ha un margine di circa cento volte.
SQLite non è il collo di bottiglia: una scrittura costa pochi microsecondi, e con un solo processo non c'è concorrenza tra connessioni.
I limiti veri, nell'ordine in cui arrivano:

1. **Il primo sync di chi vede tantissimi task.** Costa circa 20 µs per task visibile e in quel tempo il server non risponde agli altri. Con 20.000 task visibili sono 0,6 s. Quando tutti aprono insieme un dispositivo nuovo (il primo giorno, dopo un ripristino) i primi sync ora si mettono in fila, due alla volta: chi lavora già aspetta al massimo un secondo invece di decine, e la memoria resta sotto i 600 MB (prima della fila: 3,5 GB con 300 utenti). La cura, se servisse, è un primo sync a pagine, non un altro database.
2. **Un core.** Node usa un core: a 200-500 richieste al secondo è pieno. Corrisponde a qualche migliaio di persone attive insieme.
3. **Alta affidabilità.** SQLite è un file usato da un processo: non si possono avere due copie di Raptor attive insieme (due repliche, failover automatico). Se serve che Raptor resti in piedi anche quando cade il server, allora sì serve PostgreSQL. È il motivo più probabile per cambiare, prima dei numeri.
4. **Dimensione del DB.** Il backup notturno (`VACUUM INTO` più controllo di integrità) impiega circa 1 s ogni 100 MB. Gli allegati sono file a parte e non pesano sul DB. Fino a qualche GB va bene.

## Quando guardare

Impostazioni › Sistema › Statistiche e log (solo amministratori) mostra questi indicatori sul server vero e dice «Basta così», «Da tenere d'occhio» o «Da potenziare». Le soglie:

| Indicatore | Da tenere d'occhio | Da potenziare |
|---|---|---|
| CPU nei momenti di punta (95° percentile dei campioni di 5 minuti) | oltre 40% di un core | oltre 70% |
| Attesa massima tipica (ritardo del ciclo degli eventi) | oltre 100 ms | oltre 250 ms |
| 95% dei sync | oltre 250 ms | oltre 500 ms |
| Task visti dall'utente che ne vede di più | oltre 20.000 | oltre 50.000 |
| Database | oltre 1 GB | oltre 4 GB |
| Richieste al minuto, picco | oltre 6.000 | |

Dopo il periodo di prova: «Scarica .zip» nella stessa pagina dà i CSV (giorni, persone, richieste, tempi, stato del server ogni 5 minuti, log, registro attività) da confrontare con questi numeri.
