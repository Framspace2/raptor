# ADR 0008 · Dati della durata dei task

## Stato

Accettata, dicembre 2026. Vessel D della mappa #66, decisione D3 in #77.

## Contesto

I task avevano una data e un'ora, ma non quanto tempo richiedono. Server e app
si aggiornano in momenti diversi e devono conservare lo stesso dato.

## Decisione

D3 (#77) usa due campi per la durata stimata del task. `duration` è un
intero positivo rappresentabile esattamente in JavaScript e `duration_unit`
vale `minute` oppure `day`. Entrambi valgono `null` quando la durata non è
impostata. La migrazione 10 aggiunge le colonne con un vincolo sulla coppia.
I task precedenti ricevono due valori nulli senza modifiche alla revisione
di sync o alla data dell'ultimo aggiornamento.

La durata si salva anche senza data e ora. Modificare la durata lascia
invariati data prevista, ora, scadenza, ricorrenza e tempo tracciato.
Il modello condiviso da web, Android e server normalizza la coppia in
scrittura.

Le risposte dell'API v1 espongono entrambi i campi. Per impostare una durata
si inviano valore e unità insieme. In PATCH, ometterli conserva la coppia e
un valore esplicito `null` cancella entrambi i campi. Un campo nullo accanto
a uno valorizzato, un valore fuori dominio o una coppia incompleta che tenta
di impostare la durata restituiscono 400. La modifica segue i permessi
già applicati al task.

Nel sync una riga di un client vecchio che omette i due campi conserva
la durata sul server. L'unione a tre vie tratta la coppia come unico campo,
con la stessa precedenza temporale degli altri campi in conflitto.
La scelta nel pannello dei conflitti applica entrambi i valori.

Con un server che non conosce ancora la durata l'app trattiene in coda i task
che ne hanno una, come fa con i ricorrenti (ADR 0006): il server la ignorerebbe
e la riga tornerebbe senza. Partono quando il server annuncia `rrule: 1`, che
esce nella stessa versione.

La copia personale salva la coppia nel formato 4. Il lettore accetta ancora
i formati 1–3 e interpreta la durata assente come null. Il controllo del
formato sugli endpoint di backup chiede l'aggiornamento ai client che
scarterebbero i campi durante una copia o un ripristino.

### Sintassi e visualizzazione

Barra, Scrivi in blocco, `text` dell’API v1 e oggetto della posta leggono la
stessa sintassi. In un campo strutturato dell’API, una durata esplicita
prevale su quella ricavata da `text`.

| Input | Risultato |
| --- | --- |
| `chiamare Luca per 30 min` | 30 minuti, senza data |
| `studio per 2 ore` o `studio per 2h` | 120 minuti |
| `studio per 1h15m` | 75 minuti |
| `cena domani dalle 21 alle 22` | Domani alle 21:00, per 60 minuti |
| `call domani 9:30-10:00` | Domani alle 09:30, per 30 minuti |
| `tasse domani {20 dic}` | Domani, con scadenza il 20 dicembre |
| `x {venerdì}` o `x {tra 3 giorni}` | Solo la scadenza |
| `x {ogni lunedì}`, `x {20 dic alle 9}` o `x {bozza}` | Graffe e contenuto nel titolo |

Dalla sintassi condivisa e dal selettore Data si possono impostare al massimo
1440 minuti. Senza `per`, `1h15m` resta nel titolo, come `per 2 persone` o
`per 25 ore`. Se si scrivono sia un intervallo sia `per`, l’intervallo fissa
la durata e la frase con `per` resta nel titolo. Un termine precedente
all’inizio ricade il giorno dopo. Gli orari con inizio e fine uguali
restano testo. Togliere la data o l’ora preserva la durata.

Nell’app e sugli schermi touch la durata si sceglie nel selettore dell’ora,
con due rulli fino a 23 ore e 59 minuti (#236, #260). Con il mouse la si
scrive o la si sceglie in un elenco, accanto all’ora (#261). Cambiare l’Inizio
la conserva, cambiare la Fine la ricalcola. Una durata in giorni, o da
24 ore in su, lì si legge come testo e cambia solo scegliendone un’altra.
La ✕ accanto all’intervallo toglie l’ora e la durata; se la durata è di quelle
lunghe toglie solo l’ora, e la durata si toglie a parte.

Nelle liste e nel calendario, un task con ora e durata mostra l’intervallo,
con `+N g` quando la fine ricade in un giorno successivo. Senza ora
si mostra la durata, per esempio «75 min» o «3 giorni». Il feed `.ics`
usa la durata per il termine dei task con ora. Se manca, resta il valore
storico di 30 minuti; nella griglia del calendario il blocco occupa 15 minuti. I task senza ora restano eventi di giornata intera.
Quando si spunta un ricorrente, avanza la data programmata e la durata
e la scadenza rimangono quelle del task.

L’importazione Todoist legge `duration.amount`, `duration.unit` e
`deadline.date` dall’API. Dal CSV legge `DURATION`, `DURATION_UNIT`,
`DEADLINE` e `DEADLINE_LANG`. I CSV documentati usano minuti. Il
modello conserva anche l’unità `day` quando presente nei dati importati.
[Specifiche CSV di Todoist](https://www.todoist.com/help/account-and-billing/security/import-or-export-a-project-as-a-csv-file-in-todoist-YC8YvN)

## Conseguenze

- Finché il server non si aggiorna, un task con durata resta solo sul dispositivo dove è stato scritto. Se era già sul server, lì resta la versione di prima: modifiche e completamento aspettano, l'eliminazione no.
- I client che non conoscono il formato 4 della Copia devono aggiornarsi per leggerlo.
