---
documentLanguage: it
---

# Glossario

Un termine per voce: definizione, confine, un'ambiguità risolta. Si scrive qui nel momento in cui un termine si fissa. Il vocabolario di questo file vale per spec, issue, testi dell'interfaccia e nomi nel codice. Una voce solo se Raptor fissa un confine o un nome diverso dall'uso comune.

## Task
- Definizione: cosa da fare, che si segna fatta; può avere data, ora, progetto, priorità, sottotask, dipendenze e un promemoria.
- Confine: è da spuntare, non è un Evento (non si spunta) né una Sveglia (non ha titolo da completare).
- Evita: «attività», «todo», «compito» come nome dell'entità. Restano come sono il valore di stato `status: 'todo'` e il «Registro attività» (il log delle modifiche, non un Task).
- Ambiguità risolta: un sottotask è un Task con `parent_id`; i cicli su `parent_id` sono vietati dal server.

## Evento
- Definizione: appuntamento del calendario con inizio e fine (o tutto il giorno), luogo, colore, ripetizione e promemoria.
- Confine: compare in Oggi, Prossimi e nel calendario, ma non si segna fatto; non è un Task con un orario.
- Evita: «appuntamento» come nome di entità nel codice.
- Ambiguità risolta: un Evento si può condividere con un progetto condiviso; una Sveglia resta sempre personale.

## Sveglia
- Definizione: allarme a un'ora, con nome e giorni, senza Task collegato; suona a schermo intero solo nell'app Android.
- Confine: è un oggetto a sé; «sveglia» come tipo di promemoria di un Task è un'altra cosa (il promemoria del Task suona come sveglia).
- Evita: «allarme» nei testi dell'interfaccia.
- Ambiguità risolta: dal browser le Sveglie si creano e si modificano, ma non suonano.

## In arrivo
- Definizione: il posto dei Task senza un progetto scelto, come l'Inbox di Todoist; sostituisce «Senza progetto».
- Confine: è un progetto (deciso in T6, #44), non un filtro; la forma nei dati la decide E1 (#81).
- Evita: «Senza progetto», «Inbox», «Posta in arrivo» nei testi dell'interfaccia.
- Ambiguità risolta: finché E1 non è consegnato, nei dati resta `project_id` vuoto.

## Naviga
- Definizione: scheda della barra in basso dell'app Android che raccoglie Cerca, In arrivo, Filtri ed etichette, Report, i progetti, Modelli e Guida, con l'ingranaggio delle Impostazioni.
- Confine: esiste solo nell'app sotto i 1280px (T5, #43); sul PC la stessa funzione la fanno la barra laterale e l'intestazione.
- Evita: «Menu», «Altro», «Sfoglia» come nome della scheda.
- Ambiguità risolta: decisa in T6 (#44), come «Naviga» di Todoist.

## Barra di navigazione
- Definizione: la barra in basso dell'app Android con i pulsanti delle schede: da 3 a 5, scelti tra Oggi, Prossimi, Sveglie, In arrivo, Cerca e Filtri ed etichette, più Naviga sempre presente. Sopra la barra galleggia il + dell'Aggiunta rapida, a sinistra, al centro o a destra.
- Confine: esiste solo nell'app sotto i 1280px (T5, #43); la scelta resta sul dispositivo (`raptor.navbar`) e non segue l'account. Non è la Barra comandi, né la barra di scrittura veloce (`#composer`), né la barra di avanzamento di Oggi.
- Evita: «tab bar», «menu in basso» nei testi dell'interfaccia.
- Ambiguità risolta: decisa in T12 (#80), come la «Barra di navigazione» di Todoist; di serie Oggi · Prossimi · Sveglie · Naviga (T6, #44) con il + a destra.

## Aggiunta rapida
- Definizione: il foglio che il + apre nell'app Android per scrivere un Task in una riga: parole capite colorate nel testo, chip Data, Promemoria, Priorità e Progetto, menu [+]; resta aperto dopo l'invio.
- Confine: esiste solo nell'app sotto i 1280px (deciso in T8, #46, sulle superfici di T5, #43); non è il pannello «Nuovo task» con tutti i campi, che si apre da «Tutti i dettagli», né la barra di scrittura veloce (`#composer`), oggi nascosta ovunque, che il foglio riusa nel codice.
- Evita: «Quick Add», «Inserimento veloce» nei testi dell'interfaccia.
- Ambiguità risolta: decisa in T8 (#46), come l'Aggiunta rapida di Todoist; Evento, Sveglia e Scrivi in blocco stanno nel suo menu [+].

## Foglio del task
- Definizione: il foglio che si apre toccando un Task nell'app Android per vederlo e modificarlo: parte a metà schermo, si tira su a tutto schermo e giù per chiudere; in alto il progetto e ⋯, poi la spunta col titolo, una riga per ogni attributo impostato, chip per quelli vuoti, sottotask e commenti. Si salva chiudendo.
- Confine: esiste solo nell'app sotto i 1280px (deciso in T9, #47, sulle superfici di T5, #43); non è l'Aggiunta rapida (per creare) né il pannello con tutti i campi e Salva, che resta sul PC e fuori dall'app.
- Evita: «dettaglio» e «pannello» come nome di questo foglio nei testi dell'interfaccia.
- Ambiguità risolta: chiuderlo in qualsiasi modo (swipe, Indietro, tocco fuori) salva le modifiche, come in Todoist; Rimanda ed Elimina stanno nel menu ⋯.

## Spiegazione
- Definizione: testo che dice come funziona una cosa (es. i ruoli in Condividi, la firma dei webhook); nell'app Android sotto i 1280px sta dietro un'icona «?» che apre un foglio dal basso.
- Confine: non è un avviso né un messaggio di stato (errori, «Copialo ora: non si potrà rivedere», «Un attimo…», liste vuote), che dice cosa succede ora e resta sempre visibile; non è la descrizione di una riga delle Impostazioni, che resta sotto il nome, al massimo una riga.
- Evita: «tooltip» nei testi dell'interfaccia: sul touch non c'è il passaggio del mouse.
- Ambiguità risolta: decisa in T11 (#49); la dichiarazione «Raptor non è creato, affiliato né supportato da Todoist» non è una Spiegazione e resta visibile.

## Snackbar
- Definizione: messaggio breve in basso che sparisce da solo dopo pochi secondi, con al massimo un'azione (Annulla, Apri, Mostra); nel codice è la funzione `toast()` con la classe `.toast`.
- Confine: non è una notifica di sistema (quella di un promemoria), né un avviso che resta visibile, né una Spiegazione; con l'Aggiunta rapida aperta compare sopra il foglio, e col Foglio del task aperto compare dentro di lui quando da lì si passa a un altro task.
- Evita: «toast», «popup», «notifica» per questo messaggio in spec, issue e testi; `toast` resta solo come nome nel codice.
- Ambiguità risolta: «snackbar» come in Material e in Todoist per Android (revisione di #96).

## Copia
- Definizione: il file `.zip` che una persona esporta con i propri dati e da cui li ripristina («Esporta i miei dati», «Ripristina da una copia»).
- Confine: non è il Backup, cioè la copia notturna di tutto il server fatta da `backend/backup.js`; non è nemmeno il duplicato di un Task o di un progetto.
- Evita: «backup» per il file di una persona nei testi dell'interfaccia. Nel codice restano `public/js/backup.js`, `user-backup.js` e `/api/backup`. Resta anche «(dal backup)» dopo il nome, nei commenti ripristinati.
- Ambiguità risolta: «Ripristina da una copia» aggiunge quello che manca e non elimina nulla; gli elementi diversi tornano come nella Copia solo se lo si sceglie.
