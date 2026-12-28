---
documentLanguage: it
---

# Glossario

Un termine per voce: definizione, confine, un'ambiguità risolta. Si scrive qui nel momento in cui un termine si fissa. Il vocabolario di questo file vale per spec, issue, testi dell'interfaccia e nomi nel codice. Una voce solo se Raptor fissa un confine o un nome diverso dall'uso comune.

## Task
- Definizione: cosa da fare, che si segna fatta; può avere data, ora, progetto, priorità, sottotask, dipendenze e promemoria.
- Confine: è da spuntare, non è un Evento (non si spunta) né una Sveglia (non ha titolo da completare).
- Evita: «attività», «todo», «compito» come nome dell'entità. Restano come sono il valore di stato `status: 'todo'` e il «Registro attività» (il log delle modifiche, non un Task).
- Ambiguità risolta: un sottotask è un Task con `parent_id`, fino a 4 livelli sotto la radice (A2, #68); cicli e quinto livello non sono ammessi.

## Evento
- Definizione: appuntamento del calendario con inizio e fine (o tutto il giorno), luogo, colore, ripetizione e promemoria. Può stare in un Calendario collegato e avere Invitati.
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
- Confine: è un progetto vero (deciso in T6, #44; E1, #81), non un filtro: una riga in `projects` per utente, col segno `inbox_project` e id casuale; non si rinomina, elimina, archivia o condivide, non ha madre né sottoprogetti né persone assegnate; contiene Task, non Eventi. Nell'inserimento rapido `#In arrivo` (anche `#In_arrivo`, `#inarrivo`) lo indica; senza `#` il Task va lì.
- Evita: «Senza progetto», «Inbox», «Posta in arrivo» nei testi dell'interfaccia.
- Ambiguità risolta: chi sposta lì un Task altrui lo mette nel proprio In arrivo; un `project_id` vuoto che arriva da un'app o un server vecchi vale «In arrivo di chi invia». Un progetto ordinario chiamato «Inbox» resta ordinario.

## Sezione
- Definizione: suddivisione nominata e ordinata di un progetto (`sections`, `tasks.section_id`), mostrata come gruppo nella vista Elenco e come colonna nella vista Kanban, con limite di Task, regole d'ingresso e raccolta automatica facoltativi.
- Confine: vive dentro un singolo progetto (un progetto nuovo nasce con zero sezioni; al massimo 20 sezioni attive per progetto; i Task con `section_id` vuoto sono «Senza sezione», e solo i Task radice hanno `section_id` mentre i sottotask seguono la radice); di serie non impone uno stato al Task (spuntare un Task lo completa restando nella sua sezione; archiviare una sezione ne completa i Task senza avanzare i ricorrenti, eliminarla li elimina in cascata). Non è un sottoprogetto (`projects.parent_id`) né un raggruppamento per data. «Comprimere» una Sezione la nasconde solo a chi lo fa (sincronizzato sui suoi dispositivi), come per i Sottotask (B4, #107).
- Evita: «colonna» come nome dell'entità nei dati, nelle API o nei testi generali (`board` e `col` restano solo per migrazione e compatibilità passiva; «colonna» si usa solo per l'aspetto visivo nella vista Kanban).
- Ambiguità risolta: sezioni della vista Elenco e colonne della vista Kanban sono la stessa entità (deciso in B2, #70); migrano in sezioni solo i progetti con `board` personalizzato. Eliminare un progetto elimina anche le sue sezioni e i suoi Task (ADR 0003).

## Senza sezione
- Definizione: i Task radice di un progetto con `section_id` vuoto; nell'Elenco stanno in cima senza intestazione, nel Kanban nella colonna iniziale «Senza sezione».
- Confine: non è una Sezione (non si rinomina, comprime, archivia o elimina) e non è «In arrivo» (che è un progetto); i sottotask non hanno sezione propria e seguono la radice.
- Evita: «Nessuna sezione», «Generale» nei testi dell'interfaccia.
- Ambiguità risolta: una sezione eliminata o spostata altrove non fa sparire i Task attivi concorrenti: tornano qui (B3, #71).

## Sezioni archiviate
- Definizione: Sezioni con `archived = 1`, fuori dalle viste attive, dal menu `/` e dalla raccolta automatica, ripristinabili dall'Elenco.
- Confine: archiviare completa i Task della sezione senza far avanzare i ricorrenti; ripristinare non li riapre; non contano nel limite di 20 sezioni attive.
- Evita: «chiudere una sezione», «nascondere» per archiviare.
- Ambiguità risolta: «comprimere» è personale, «archiviare» è comune a tutto il progetto (B3, #71; B4, #107).

## Vista del progetto
- Definizione: come si apre un progetto: Elenco, Kanban, Gantt o Calendario (`projects.view`: `list`, `kanban`, `gantt`, `calendar`). Un progetto nuovo parte da Elenco.
- Confine: è del progetto e comune a chi lo vede; la cambia chi può scrivere. Con la sola lettura si cambia solo per sé, sul dispositivo, senza scrivere sul progetto. Non è l'Ordinamento, che è di ognuno.
- Evita: «si apre in», «vista iniziale», «bacheca» per il Kanban di un progetto nei testi dell'interfaccia (la Bacheca dei Filtri resta).
- Ambiguità risolta: vuota vale Elenco (#106). `raptor.projView` e `views` nelle preferenze dei progetti sono di prima: danno solo il valore di partenza.

## Naviga
- Definizione: scheda della barra in basso dell'app Android che raccoglie Cerca, In arrivo, Sveglie, Filtri ed etichette, Report, i progetti, Modelli e Guida, con l'ingranaggio delle Impostazioni.
- Confine: esiste solo nell'app sotto i 1280px (T5, #43); sul PC la stessa funzione la fanno la barra laterale e l'intestazione.
- Evita: «Menu», «Altro», «Sfoglia» come nome della scheda.
- Ambiguità risolta: decisa in T6 (#44), come «Naviga» di Todoist.

## Menu
- Definizione: l'elenco di azioni che si apre da ☰: di una vista, di un progetto, di una sezione o di un Task. ☰ è il simbolo dei menu su PC, browser e app; fa eccezione il menu [+] dell'Aggiunta rapida, che aggiunge dettagli al Task che si sta scrivendo.
- Confine: quello accanto al titolo, sotto i 1280px, ha le azioni della vista aperta; nel browser anche la Barra comandi e le Impostazioni, che nell'app stanno in Naviga. Restano sempre visibili, fuori dal Menu, la ricerca e i selettori di vista. Un pulsante che fa una cosa sola non è un Menu e ha la sua icona (la matita modifica).
- Evita: ⋯ come simbolo; «Altro», «Altre azioni», «Opzioni» come nome.

## Barra di navigazione
- Definizione: la barra in basso dell'app Android con i pulsanti delle schede: da 3 a 5, scelti tra Oggi, Prossimi, Sveglie, In arrivo, Cerca e Filtri ed etichette, più Naviga sempre presente. Sopra la barra galleggia il + dell'Aggiunta rapida, a sinistra, al centro o a destra.
- Confine: esiste solo nell'app sotto i 1280px (T5, #43); la scelta resta sul dispositivo (`raptor.navbar`) e non segue l'account. Non è la Barra comandi, né la barra di scrittura veloce (`#composer`), né la barra di avanzamento di Oggi.
- Evita: «tab bar», «menu in basso» nei testi dell'interfaccia.
- Ambiguità risolta: decisa in T12 (#80), come la «Barra di navigazione» di Todoist; di serie Oggi · Prossimi · Sveglie · Naviga (T6, #44) con il + a destra.

## Promemoria
- Definizione: un avviso di un Task per una persona, come notifica o come sveglia. Ha un anticipo sull'ora del Task (anche zero, «all'ora») oppure un istante preciso. Un Task può averne quanti si vuole.
- Confine: è personale: avvisa una persona sola. In un progetto condiviso lo vedono tutti i membri, con chi lo riceve; lo cambiano e lo tolgono solo chi lo riceve e chi l'ha messo. L'anticipo segue il Task quando si sposta o si ripete e si elimina togliendo l'ora; l'istante preciso resta dov'è. Senza ora l'avviso è alle 9:00. Più Promemoria di una persona che cadono allo stesso istante suonano una volta sola, come sveglia se uno lo è. Quello di un Evento è un campo dell'Evento, uno solo.
- Evita: «reminder», «allarme» nei testi dell'interfaccia.
- Ambiguità risolta: decisa nella #251 e nella #258 (ADR 0019).

## Avviso di serie
- Definizione: il Promemoria all'orario del Task che Raptor mette da solo a un Task nuovo con un'ora, se chi lo crea non sceglie «Nessuno», e a un Task senza promemoria quando si scrive un'ora nel suo titolo. Lo riceve solo chi crea il Task o ne scrive l'ora. I promemoria scritti si aggiungono; si toglie solo un doppione identico. Se però la regola della Sezione decide l'avviso all'ora, un promemoria scritto per quell'ora ne prende il posto.
- Confine: vale solo per i Task, non per gli Eventi né per i Task importati; su un Task già esistente non nasce scegliendo l'ora dal selettore, né se ha già un promemoria di chiunque; non per chi viene assegnato, nemmeno cambiando assegnatario; non per un'ora già passata, salvo che il Task si ripeta. La regola della Sezione può cambiare o togliere l’avviso all’ora e, durante uno spostamento, vale per chi lo fa. Una copia di un Task riceve solo questo. Una volta salvato è un Promemoria come gli altri.
- Evita: «promemoria automatico», «avviso predefinito». Nei testi dell'interfaccia si dice «notifica» o «promemoria».
- Ambiguità risolta: decisa nella #223, corretta nella #251, nella #258 e nella #238 (ora scritta nel titolo).

## Aggiunta rapida
- Definizione: il foglio che il + apre nell'app Android per scrivere un Task in una riga: parole capite colorate nel testo, chip Data, Promemoria, Priorità e Progetto, menu [+]; tirato su mostra la Descrizione; resta aperto dopo l'invio. Dal Foglio del task, «Aggiungi sottotask» lo apre con il padre già scelto.
- Confine: esiste solo nell'app sotto i 1280px (deciso in T8, #46, sulle superfici di T5, #43); non è il pannello «Nuovo task» con tutti i campi, che si apre da «Tutti i dettagli», né la barra di scrittura veloce (`#composer`), oggi nascosta ovunque, che il foglio riusa nel codice.
- Evita: «Quick Add», «Inserimento veloce» nei testi dell'interfaccia.
- Ambiguità risolta: decisa in T8 (#46), come l'Aggiunta rapida di Todoist; Evento, Sveglia e Scrivi in blocco stanno nel suo menu [+].

## Foglio del task
- Definizione: il foglio che si apre toccando un Task nell'app Android per vederlo e modificarlo: parte a metà schermo, si tira su a tutto schermo e giù per chiudere; in alto il progetto e ☰, poi la spunta col titolo, una riga per ogni attributo impostato, chip per quelli vuoti, sottotask e commenti. Si salva chiudendo.
- Confine: esiste solo nell'app sotto i 1280px (deciso in T9, #47, sulle superfici di T5, #43); non è l'Aggiunta rapida (per creare) né il pannello con tutti i campi e Salva, che resta sul PC e fuori dall'app.
- Evita: «dettaglio» e «pannello» come nome di questo foglio nei testi dell'interfaccia.
- Ambiguità risolta: chiuderlo in qualsiasi modo (swipe, Indietro, tocco fuori) salva le modifiche, come in Todoist; Rimanda ed Elimina stanno nel menu ☰.

## Spiegazione
- Definizione: testo che dice come funziona una cosa (es. i ruoli in Condividi, la firma dei webhook); nelle Impostazioni sta dietro «?» sia nell’app sia nel browser. Nelle altre pagine dell’app Android sotto i 1280px «?» apre un foglio dal basso.
- Confine: non è un avviso né un messaggio di stato (errori, «Copialo ora: non si potrà rivedere», «Un attimo…», liste vuote), che dice cosa succede ora e resta sempre visibile; sotto il nome di una riga delle Impostazioni c’è un valore o uno stato, su una riga. Errori e avvisi possono andare a capo.
- Evita: «tooltip» nei testi dell'interfaccia: sul touch non c'è il passaggio del mouse.
- Ambiguità risolta: decisa in T11 (#49); la dichiarazione «Raptor non è creato, affiliato né supportato da Todoist» non è una Spiegazione e resta visibile.

## Snackbar
- Definizione: messaggio breve in basso che sparisce da solo dopo pochi secondi, con al massimo un'azione (Annulla, Apri, Mostra); nel codice è la funzione `toast()` con la classe `.toast`.
- Confine: non è una notifica di sistema (quella di un promemoria), né un avviso che resta visibile, né una Spiegazione; con l'Aggiunta rapida aperta compare sopra il foglio, e col Foglio del task aperto compare dentro di lui quando da lì si passa a un altro task.
- Evita: «toast», «popup», «notifica» per questo messaggio in spec, issue e testi; `toast` resta solo come nome nel codice.
- Ambiguità risolta: «snackbar» come in Material e in Todoist per Android (revisione di #96).

## Ricorrenza
- Definizione: regola con cui un Task o un Evento si ripete; un Task conta la volta successiva dalla data prevista («ogni») o dal giorno in cui lo si spunta («ogni!», «dal completamento»).
- Confine: «ogni!» vale solo per i Task e solo con un intervallo di giorni, giorni feriali, settimane, mesi o anni; i giorni feriali sono lunedì–venerdì, festività comprese; i giorni di una Sveglia non sono una Ricorrenza.
- Evita: «ripetizione dinamica» e «ricorrenza relativa» per «dal completamento».
- Ambiguità risolta: forme accettate decise in C3 (#73); a settimane alterne la serie parte dal primo giorno utile, non dal secondo come in Todoist.

## Ordinamento
- Definizione: scelta per vista di come si ordinano i Task: «Automatico» (data, ora, priorità) o «Manuale» (il posto in cui li hai trascinati).
- Confine: vale in progetto, sottotask, In arrivo, Oggi e Prossimi, non in Cerca e filtri; non è il filtro né il raggruppamento di una vista.
- Evita: «Intelligente», «Personalizzato», «Smart» nei testi dell'interfaccia.
- Ambiguità risolta: in Manuale il trascinamento vince su ora e priorità (deciso in F1, #83).

## Sottotask
- Definizione: Task figlio di un altro Task, fino a 4 livelli sotto quello in cima; l'albero si comprime o si espande con il chevron.
- Confine: «comprimere» nasconde i figli solo a chi lo fa (sincronizzato sui suoi dispositivi) e non completa nulla; «completare» vale per tutti.
- Evita: «chiudere» per comprimere (si confonde con completare).
- Ambiguità risolta: comprimere è personale, completare è comune (A3, #105).

## Durata
- Definizione: quanto tempo prende un Task, in minuti o in giorni (`duration` + `duration_unit`), indipendente da data e ora.
- Confine: non è il tempo misurato col Pomodoro (`time_spent`), né l'intervallo `start_date`–scadenza del Gantt, né la fine di un Evento.
- Evita: «stima», «time blocking» nei testi dell'interfaccia.
- Ambiguità risolta: due campi e sintassi come in Todoist (D3, #77).

## Scadenza
- Definizione: la data entro cui un Task va fatto (`deadline`), scritta `{data}` nell'inserimento rapido.
- Confine: non è la data del Task (`due_date`, il giorno in cui lo si fa); è una data singola, senza ora né Ricorrenza.
- Evita: «deadline» nei testi dell'interfaccia; «scadenza» per la data del Task.
- Ambiguità risolta: un ricorrente spuntato avanza la data e tiene la Scadenza (D3, #77).

## Calendario
- Definizione: il modo di vedere una pagina (Oggi, Prossimi, un progetto, In arrivo) come giorni con le ore, dove Task ed Eventi si trascinano e si allungano.
- Confine: non è il mese a destra su PC largo, né un Calendario collegato, né il link `.ics`.
- Evita: «griglia» e «time blocking» nei testi dell'interfaccia.
- Ambiguità risolta: convive col mese a destra, che resta visibile (D4, #112).

## Calendario collegato
- Definizione: un calendario di Google, Outlook o CalDAV i cui Eventi stanno anche in Raptor, in tutte e due le direzioni. Il primo di ogni account è il *Calendario principale*; gli altri si scelgono da Impostazioni › Integrazioni (ADR 0020).
- Confine: è personale: in un progetto condiviso gli altri vedono l'Evento, non da quale calendario viene né chi è invitato. Nasconderlo lo toglie dalla vista e dagli avvisi, scollegarlo toglie i suoi Eventi da Raptor.
- Evita: «calendario esterno» nei testi dell'interfaccia; «account» per dire un calendario solo.
- Ambiguità risolta: un Evento nato in Raptor senza un calendario scelto va in tutti i Calendari principali. Con degli Invitati ne ha sempre uno, e si sposta solo fra i calendari dello stesso account.

## Abbonamento
- Definizione: un calendario `.ics` pubblicato da altri, seguito in sola lettura (festività, turni).
- Confine: non è il «Link calendario», che è l'indirizzo `.ics` dei propri task da dare ad altri programmi; non è l'importazione di un file, che crea Eventi propri una volta sola.
- Evita: «feed» e «sottoscrizione» nei testi dell'interfaccia.

## Invitato
- Definizione: una persona chiamata a un Evento con la sua email. Può accettare, rispondere forse o rifiutare.
- Confine: gli inviti e le risposte li spedisce il Calendario collegato, mai Raptor; non è un membro del progetto né un assegnato, che valgono per i Task.
- Evita: «partecipante» nei testi dell'interfaccia.
- Ambiguità risolta: la riunione di un altro è bloccata: di proprio restano risposta, colore, progetto, promemoria e «Segnami come libero».

## Filtro
- Definizione: una query nel linguaggio dei filtri (`scaduta & %casa`), usata nella barra di ricerca o salvata con un nome.
- Confine: il Filtro salvato è dell'account e sincronizzato; una parola libera nella barra cerca il testo, non è un Filtro.
- Evita: «ricerca salvata» nei testi dell'interfaccia.
- Ambiguità risolta: le etichette si scrivono solo con `%`; `@` cita una persona nei commenti (G2, #113).

## Copia
- Definizione: il file `.zip` con i dati che una persona vede (Task, progetti, Sezioni, Eventi, Sveglie, Modelli propri, commenti, allegati), fatto da Impostazioni › Esporta i miei dati; da lì si ripristina («Ripristina da una copia»).
- Confine: è di una persona e non contiene password, chiavi, link o condivisioni; non è il Backup del server, né l'import da Todoist, né il duplicato di un Task o di un progetto.
- Evita: «backup» ed «export» per questo file nei testi dell'interfaccia; «(dal backup)» dopo il nome di chi ha scritto un commento ripristinato resta com'è.
- Ambiguità risolta: ripristinare una Copia aggiunge quello che manca e non elimina nulla; gli elementi diversi tornano come nella Copia solo se lo si sceglie (ADR 0005, #135).

## Modello
- Definizione: un progetto da riusare, con sezioni, task aperti, sottotask, etichette e date relative al giorno di partenza.
- Confine: creare un progetto da un Modello mette in uso una copia. Eliminare il Modello lascia i progetti già creati.
- Ambiguità risolta: senza server resta sul telefono. Dopo l’invio appartiene all’account ed è privato, salvo scelta di renderlo visibile a tutti al salvataggio sul server.

## Backup
- Definizione: la copia notturna di tutto il server, database e allegati, in `backups/` (`backend/backup.js`), che gestisce chi amministra il server.
- Confine: contiene i dati di tutti e si ripristina da terminale, sostituendo il database; non è la Copia di una persona.
- Evita: «copia dei dati» per il Backup del server.
- Ambiguità risolta: `/api/backup`, `user-backup.js` e `public/js/backup.js` riguardano la Copia, non il Backup (ADR 0005, #135).

## Riga
- Definizione: un task, un progetto o una voce con un valore, un «›» o un interruttore, dentro la pagina; è alta almeno 52 px e cresce se il testo va a capo.
- Confine: non è una Voce di menu, che sta in un elenco che si apre e si chiude o nella barra laterale; la misura è `--h-row` in `tokens.css`.
- Evita: «riga compatta» e altre varianti: la misura è una sola.
- Ambiguità risolta: decisa nella #242, come le altre forme base elencate nella #225.

## Voce di menu
- Definizione: una riga di un elenco che si apre e si chiude (menu ☰, menu [+], Barra comandi) o della barra laterale sul PC; alta 44 px col dito e 36 sul PC (`--h-menu`).
- Confine: non è una Riga, che sta nella pagina e mostra un contenuto.
- Evita: «opzione» come nome di questa forma.
- Ambiguità risolta: decisa nella #242.

## Distintivo
- Definizione: un'etichettina che dice uno stato, per esempio «2 in ritardo» o «Creato», alta 20 px (`--h-badge`).
- Confine: non si tocca; se si tocca è un Chip. Non è un'Etichetta, che la persona assegna a un Task.
- Evita: «badge», «pillola».
- Ambiguità risolta: decisa nella #242.

## Riquadro
- Definizione: la superficie con angoli da 10 px che raccoglie righe o testo nella pagina, o contiene un menu.
- Confine: non è un Foglio, che si apre sopra la pagina e ha angoli da 20 px.
- Evita: «card» nei testi dell'interfaccia.
- Ambiguità risolta: decisa nella #242.
