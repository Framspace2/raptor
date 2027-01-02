<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/raptor-dark.gif">
    <img src="docs/img/raptor-light.gif" width="295" alt="Raptor, il velociraptor in pixel art, corre, frena e ruggisce">
  </picture>
</p>

<h1 align="center">Raptor</h1>

<p align="center"><b>I tuoi task sul tuo server.<br>Oggi, Prossimi e Progetti: cosa fare adesso, cosa arriva, a che punto sei. Promemoria con notifica o sveglia.</b></p>

<p align="center">
  <img alt="Docker Compose" src="https://img.shields.io/badge/installazione-docker%20compose-2496ed?logo=docker&logoColor=white">
  <img alt="Client" src="https://img.shields.io/badge/client-browser%20e%20Android-555555">
  <img alt="Self-hosted" src="https://img.shields.io/badge/dati-sul%20tuo%20server-34c759">
  <a href="LICENSE"><img alt="Licenza MIT" src="https://img.shields.io/badge/licenza-MIT-0a6cdf"></a>
</p>

Raptor è un gestore di task self-hosted, alternativa a Todoist.
Tre schede rispondono a tre domande: **Oggi** (cosa faccio adesso), **Prossimi** (cosa arriva, con settimana o calendario del mese) e **Progetti** (a che punto sono, con il Kanban dentro ogni progetto). Nell'app Android i progetti stanno in **Naviga**.
Si scrive tutto in una riga, come si parla, dal **+** o con <kbd>N</kbd>: Invio e il task c'è. Sul telefono uno swipe a destra lo segna fatto, a sinistra lo rimanda; sul PC il task si apre a destra accanto all'elenco. Raptor, la mascotte, ti saluta all'apertura, ruggisce quando chiudi un task e dorme quando hai finito la giornata.
Ogni task può avere quanti **promemoria** vuoi: una notifica sul telefono e nel browser, oppure una **sveglia** a schermo intero che suona anche con il telefono in silenzioso. Sono personali: in un progetto condiviso ognuno riceve i suoi. Un task nuovo con un'ora ha già la notifica a quell'ora; se non la vuoi, toglila con la ✕.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/img/mockup-scuro.webp">
    <img src="docs/img/mockup-chiaro.webp" width="900" alt="Raptor sul PC e sul telefono: la scheda Oggi con agenda, ritardi e calendario del mese">
  </picture>
</p>

## ✨ Cosa sa fare

<table>
  <tr><td width="30%">🗂️ <b>Oggi, Prossimi, Progetti</b></td><td>Oggi mette in evidenza il prossimo task con l'ora e quanto manca, poi il resto della giornata e quelli in ritardo (da spostare a oggi con un tocco). Prossimi mostra tutti i giorni da domani e ne aggiunge altri man mano che scorri. Dal calendario puoi aprire un giorno solo. I task senza data si trovano in Oggi, nei progetti e in In arrivo. Progetti mostra quanto resta in ogni progetto; dentro, elenco a sezioni oppure Kanban con una colonna per sezione. Si trascinano i task tra le sezioni e da un giorno all'altro (col dito: pressione lunga). Ogni vista ha «Ordinamento: Automatico / Manuale»: di serie data, ora e priorità; trascinando un task lo metti dove vuoi e la vista passa a Manuale, sincronizzata sui tuoi dispositivi (l'ordine di un progetto condiviso è lo stesso per tutti). Anche il + si trascina nel punto della lista dove deve nascere il task.</td></tr>
  <tr><td>⚡ <b>Sezioni e regole</b></td><td>Le sezioni di un progetto sono i gruppi dell'elenco e le colonne del Kanban: un progetto nuovo non ne ha, se ne aggiungono fino a 20, si rinominano, si trascinano per cambiare l'ordine, si archiviano, si spostano in un altro progetto e si eliminano con i loro task (con Annulla). Comprimere una sezione nell'elenco vale solo per te. Ogni sezione può avere un limite di task e, come Butler di Trello, regole che scattano quando un task ci entra: stato, scadenza (oggi, domani, tra 3 giorni, tra una settimana, togli), priorità, avviso, sottotask da aggiungere, sottotask da segnare fatti. Nei progetti condivisi una sezione può anche assegnare il task a qualcuno, aggiungerlo agli assegnati o toglierli tutti. Una sezione può anche raccogliere da sola i task in ritardo o in scadenza oggi. Nei progetti condivisi anche i membri con permesso di scrittura possono cambiare le sezioni.</td></tr>
  <tr><td>🔗 <b>Dipendenze e Gantt</b></td><td>Nel task, «Dipende da»: i task che vanno fatti prima. Finché sono aperti il task resta bloccato (lucchetto e «Dopo …»); chiudendo l'ultimo, Raptor dice chi può partire. Ogni progetto ha la vista <b>Gantt</b>: barre dall'inizio alla scadenza, frecce tra i task collegati (rosse se uno comincia prima che l'altro finisca). Si trascina una barra per spostarla, un bordo per cambiare la durata, il pallino su un altro task per collegarli; un clic su un giorno pianifica un task senza data. Spostando un task più avanti, quelli che ne dipendono lo seguono, con Annulla.</td></tr>
  <tr><td>⏭️ <b>Rimanda</b></td><td>Aprendo un task: +1 ora, Sera, Domani o Lunedì con un tocco, oppure Segna come fatto.</td></tr>
  <tr><td>☑️ <b>Sottotask</b></td><td>Aprendo un task si aggiungono i sottotask, anche con la data («domani alle 10 test permessi»). Nelle liste il task mostra quanti sono fatti (2/5); un sottotask con la data compare anche in Oggi e Prossimi. Segnando fatto il task si chiudono anche i sottotask; se è ricorrente, ripartono da fare.</td></tr>
  <tr><td>✍️ <b>Scrivi come parli</b></td><td>«domani alle 9 chiama Mario #lavoro !30m prima» diventa il task «Chiama Mario» con data, ora, progetto e due notifiche, alle 8:30 e alle 9:00. Puoi scrivere più promemoria. Con una data o un’ora <code>!30m</code> avvisa una volta fra 30 minuti, anche su un ricorrente. Da solo fissa l’ora del task. Il <code>!</code> finale sceglie la sveglia. Capisce oggi/domani/dopodomani, i giorni della settimana, «15/12», «3 gennaio», «tra 2 ore», «settimana prossima», «domani sera», «nel pomeriggio», «alle diciotto», «dalle 10 alle 12», «ogni lunedì», «ogni 2 settimane», «giorni feriali», «domani 9», <code>#progetto</code> (se non c'è lo crea), <code>%etichetta</code>, <code>+persona</code>, <code>/sezione</code>, <code>{scadenza}</code> e «per 45 min». Le ore sono sempre a 24 ore: «alle 9 di sera» vale 09:00, per la sera si scrive «alle 21». Tocca un pezzo riconosciuto per lasciarlo nel titolo; un titolo tra virgolette resta com'è.</td></tr>
  <tr><td>📝 <b>Scrivi in blocco</b></td><td>Tanti task in una volta, uno per riga, scritti come nella barra (date abbreviate, ISO, <code>#progetto</code>, <code>p1</code>…); le righe rientrate sono sottotask. Nel browser si apre da Impostazioni › Organizza › Scrivi in blocco, dalla barra comandi o con <kbd>T</kbd>; nell'app dal menu [+] dell'Aggiunta rapida; ovunque con «Testo» nella selezione multipla o incollando più righe nella barra. Con <kbd>T</kbd>, con «Testo» o, sul telefono, con ☰ › Modifica come testo i task esistenti diventano righe da modificare: <code>[x] Titolo | 2026-12-11 alle 09:00 #lavoro p1 {id}</code>. Prima di applicare mostra cosa cambia. Gli anticipi propri compaiono come <code>!0m prima !30m prima!</code>. Gli istanti precisi già salvati si modificano dal pannello del task. Puoi annullare l’applicazione.</td></tr>
  <tr><td>📜 <b>Registro attività</b></td><td>Nel browser Impostazioni › Organizza › Registro attività, nell'app Naviga › Report › Registro attività, e sul telefono dal menu ☰ di Oggi, Prossimi e dei progetti: ogni task, progetto, evento e sveglia creato, modificato (con il prima e il dopo), completato o eliminato, con l'ora e da dove (browser, telefono, email, notifica, calendario). Filtri per tipo, esportazione in CSV (Excel) o testo. Il server lo tiene un anno; l'app senza server lo tiene sul telefono.</td></tr>
  <tr><td>🗓️ <b>Eventi del calendario</b></td><td>Appuntamenti che non sono task: inizio e fine, tutto il giorno o più giorni, luogo, colore, ripetizione e promemoria. Non si spuntano: stanno in Oggi («Agenda di oggi»), in Prossimi e nel calendario del mese. Si creano dal pannello Nuovo (Task · Evento · Sveglia), con <kbd>E</kbd>, o scrivendo «evento venerdì dalle 10 alle 12 audit». Di una serie si cambia una volta sola, da lì in poi o tutta.</td></tr>
  <tr><td>⏰ <b>Sveglie</b></td><td>Sveglie vere, senza task: ora, nome, giorni (feriali, ogni giorno, solo alcuni) o una volta sola, «salta la prossima», posticipa di 5–30 minuti. Sull'app Android suonano a schermo intero anche ad app chiusa, senza rete e in silenzioso, e la volta successiva si programma da sola. Suonano solo sul telefono; dal browser si preparano e si cambiano (<kbd>A</kbd>) o scrivendo «sveglia alle 6:45 giorni feriali».</td></tr>
  <tr><td>⏰ <b>Notifica o sveglia</b></td><td>All'orario del task, 10 o 30 minuti prima, un'ora o un giorno prima. Dalla notifica: Fatto o Tra 10 minuti. La sveglia sull'app Android è a schermo intero, anche a telefono bloccato.</td></tr>
  <tr><td>🔁 <b>Ricorrenze</b></td><td>Ogni giorno, giorni feriali, ogni settimana, mese o anno, oppure ogni N giorni, settimane, mesi o anni. Anche più giorni della settimana, «il secondo martedì del mese», una fine («fino al 31 gennaio») e «ogni!» per contare dal completamento. Segnando fatto il task passa alla prossima data.</td></tr>
  <tr><td>🎨 <b>Progetti e sottoprogetti</b></td><td>Raggruppano e colorano i task. Un progetto può stare dentro un altro, fino a 5 livelli: «#bagno» nella barra sceglie il progetto per nome, e chi vede la madre vede anche i figli (come Vikunja). Nella ricerca <code>##casa</code> trova anche i task dei sottoprogetti. Nella madre si sceglie se vedere anche i task dei figli; la freccia chiude e apre i sottoprogetti. Ordine e madre si cambiano trascinando nella barra dei progetti (sul telefono: Riordina).</td></tr>
  <tr><td>🗃️ <b>Gestione dei progetti</b></td><td>Ogni progetto ha il suo menu (☰, tasto destro sul PC, pressione lunga sul telefono): modifica, nuovo sottoprogetto, preferito, condividi, duplica con sottoprogetti e sezioni, salva come modello, archivia, elimina. Stato (pianificato, in corso, in pausa, concluso), obiettivo con i giorni che mancano e descrizione. I preferiti stanno in cima. Archiviati e cestino nascondono il progetto con i suoi task da elenchi, calendari e promemoria; dal cestino si recupera per 30 giorni, poi sparisce. La vista (Elenco, Kanban, Gantt o Calendario) si sceglie creando il progetto, che parte da Elenco, o dalla sua intestazione: resta salvata sul progetto ed è la stessa per tutti; chi ha la sola lettura la cambia solo per sé, su quel dispositivo. Preferiti e sottoprogetti chiusi sono di ognuno e seguono su tutti i dispositivi.</td></tr>
  <tr><td>🖱️ <b>Menu contestuale</b></td><td>Sul PC il tasto destro (o il tasto Menu) apre le azioni di quello che c'è sotto: progetto, task (fatto, rimanda, priorità, sposta), colonna, evento, sveglia, giorno del calendario. Si usa anche con le frecce; Maiusc + tasto destro apre il menu del browser.</td></tr>
  <tr><td>📋 <b>Modelli di progetto</b></td><td>Progetti › Da un modello: cinque pronti (evento, trasloco, sprint, inserimento di una persona, lancio di un prodotto) con sezioni, task, sottotask ed etichette; si sceglie il giorno di partenza e le date si spostano. Un progetto qualsiasi si salva come modello, per sé o per tutti.</td></tr>
  <tr><td>🏷️ <b>Etichette</b></td><td>«%urgente» nella frase, o nel task. Chi vede il task vede le sue etichette e le ritrova come suggerimenti. Nella ricerca <code>%urgente</code> (o <code>!%urgente</code> per escluderle), nelle colonne del Kanban regole per metterle o toglierle.</td></tr>
  <tr><td>🚩 <b>Priorità</b></td><td><code>p1</code>, <code>p2</code>, <code>p3</code> e <code>p4</code> nella frase: alta, media, bassa e senza priorità. A parità di ora i task più importanti stanno sopra.</td></tr>
  <tr><td>🔎 <b>Ricerca e filtri</b></td><td>Dalla lente: parole, <code>#progetto</code>, <code>%etichetta</code>, <code>assegnata a: nome</code>, <code>p1</code>, <code>scaduta</code>, <code>oggi</code>, <code>7 giorni</code>, <code>nessuna data</code>, <code>in corso</code>, <code>ricorrente</code>, <code>fatti</code>, da unire con <code>&amp;</code>, <code>|</code>, <code>!</code> e parentesi. Filtri rapidi con un tocco e filtri personali salvati.</td></tr>
  <tr><td>📎 <b>Allegati</b></td><td>Foto e file sui task (fino a 25 MB, <code>MAX_ATTACHMENT_MB</code>; 5 GB per utente, <code>ATTACHMENTS_QUOTA_MB</code>), salvati sul server in <code>data/attachments</code>.</td></tr>
  <tr><td>👥 <b>Progetti condivisi</b></td><td>Come Vikunja. Menu del progetto › Condividi: aggiungi una persona o un team dello stesso server con <i>sola lettura</i>, <i>lettura e scrittura</i> o <i>admin</i> (gestisce anche chi è nel progetto, lo rinomina e lo archivia). Vale il permesso più alto, e si vede se viene da un team o dal progetto padre. Chi è stato aggiunto di persona può lasciare il progetto da lì.</td></tr>
  <tr><td>🧑‍🤝‍🧑 <b>Team</b></td><td>Impostazioni › Organizza › Team: chiunque crea un team e ne è admin; gli admin aggiungono persone. Un progetto condiviso col team lo vedono anche quelli che entrano dopo; chi esce lo perde, se non lo vede anche da un'altra parte.</td></tr>
  <tr><td>🙋 <b>Task assegnati</b></td><td>Nei progetti condivisi il task si assegna a una o più persone del progetto, che ricevono una notifica; chi vuole un promemoria se lo aggiunge. Chi non vede più il progetto non resta fra gli assegnati. Nella ricerca: <code>assegnata a: me</code>, <code>assegnata a: nome</code>, <code>assegnata</code>.</td></tr>
  <tr><td>+ <b>Assegna scrivendo</b></td><td>Nella barra o nel titolo: «domani verifica preventivo +luca #cantiere». Vale il nome utente, il nome o il nome completo; <code>+io</code> sei tu. Un indirizzo email resta nel titolo.</td></tr>
  <tr><td>💬 <b>Commenti e storico</b></td><td>Nel task, sotto gli allegati: commenti (chi li riceve: chi ha creato il task e chi ci è assegnato) e lo storico di chi ha cambiato cosa nei progetti condivisi. Con <code>@nome</code> nel commento si cita una persona del progetto, che riceve un avviso anche se il task non è suo.</td></tr>
  <tr><td>⚖️ <b>Carico di lavoro</b></td><td>Da un progetto condiviso, con le iniziali in testa sul PC o dal menu ☰ sul telefono (o da Impostazioni › Organizza › Carico di lavoro; nell'app Naviga › Report › Carico di lavoro): quanti task aperti ha ognuno, divisi in ritardo, oggi, entro 7 giorni e più avanti, con l'elenco.</td></tr>
  <tr><td>🏊 <b>Kanban a corsie</b></td><td>Nei progetti condivisi, «Corsie»: una riga per persona (più «Nessuno»). Trascinando un task nella corsia di un altro glielo passi.</td></tr>
  <tr><td>🔗 <b>Link senza account</b></td><td>Menu del progetto › Condividi › Link: per clienti e fornitori, in sola lettura o con scrittura (aggiunge task, li segna fatti, commenta), con password e scadenza facoltative. Si vede una volta sola e si revoca quando vuoi; smette di funzionare se chi l'ha creato perde il permesso admin.</td></tr>
  <tr><td>📨 <b>Notifiche via email</b></td><td>Impostazioni › Notifiche › Notifiche via email e calendari: indirizzo confermato con un link, poi scegli cosa ricevere (task assegnati, commenti, menzioni, promemoria) e il riepilogo del mattino con ritardi, task ed eventi del giorno (dopo <code>DIGEST_HOUR</code>, alle 7 se non specificato). Serve <code>SMTP_*</code> in <code>.env</code>. Lì c'è anche l'interruttore per vedere nel link .ics e nei calendari collegati i task assegnati a te e gli eventi dei progetti condivisi (in sola lettura).</td></tr>
  <tr><td>🧨 <b>Esplodi un task</b></td><td>Nel task con sottotask: «Rendi i sottotask task singoli». Prendono dal padre data, priorità, assegnati e sezione se non li hanno; il padre lo tieni o lo elimini.</td></tr>
  <tr><td>📅 <b>Eventi condivisi</b></td><td>Nell'evento, «Condividi con» un progetto condiviso: lo vedono tutti quelli del progetto. Le sveglie restano personali.</td></tr>
  <tr><td>✉️ <b>Task via email</b></td><td>Una casella dedicata letta via IMAP (<code>MAIL_IMAP_*</code> in <code>.env</code>). Dai tuoi indirizzi registrati scrivi o inoltra: l'oggetto diventa il task («domani alle 9 chiama Mario #lavoro !30m prima»), con gli stessi promemoria della barra. Il testo diventa la nota, gli allegati restano sul task. Se il server può spedire mail (<code>SMTP_*</code> e <code>PUBLIC_URL</code>), ogni indirizzo vale dopo la conferma da un link.</td></tr>
  <tr><td>🔑 <b>Chiavi API</b></td><td>Impostazioni › Integrazioni › Chiavi API: chiavi personali in sola lettura o in scrittura, con scadenza, per script e automazioni su <code>/api/v1</code> (task, progetti con la loro vista, etichette, commenti; nuovi task anche scritti come nella barra). Valgono solo lì, con gli stessi permessi dell'utente, e si vedono una volta sola. L’API espone il primo anticipo personale in <code>remind</code> e <code>remind_offset</code>. Il campo <code>text</code> crea gli avvisi scritti più l’Avviso di serie.</td></tr>
  <tr><td>🪝 <b>Webhook</b></td><td>Menu del progetto › Condividi › Webhook, per chi gestisce il progetto: Raptor chiama un indirizzo (n8n, Zapier, un tuo script) quando un task è creato, modificato, fatto, eliminato o commentato. Ogni chiamata è firmata (<code>X-Raptor-Signature</code>, HMAC-SHA256 del corpo); gli indirizzi interni (localhost, metadati del cloud) sono vietati, le reti private solo con <code>WEBHOOK_ALLOW_PRIVATE=true</code>. Dopo 10 errori di fila il webhook si spegne. Le chiamate non finite quando il server si ferma ripartono al riavvio: se una arriva due volte, <code>X-Raptor-Delivery</code> è lo stesso.</td></tr>
  <tr><td>📥 <b>Import da Todoist</b></td><td>Impostazioni › Integrazioni › Importa da Todoist: file CSV esportati dai progetti oppure tutto l'account con il token API. Priorità, date, ricorrenze, sottotask e note compresi.</td></tr>
  <tr><td>📍 <b>Promemoria per luogo</b></td><td>Nel task, «Luogo»: l'app Android avvisa entrando o uscendo dal luogo (posizione «sempre consentita»). I luoghi si salvano con + Qui.</td></tr>
  <tr><td>🎙️ <b>Dettatura</b></td><td>Il microfono accanto al titolo: parli e Raptor capisce come se avessi scritto. Nell'app usa il riconoscimento vocale del telefono, nel browser quello di Chrome ed Edge.</td></tr>
  <tr><td>🧩 <b>Widget Android</b></td><td>Quattro, sulla schermata Home. <b>Elenco dei task</b> mostra Oggi, Prossimi, In arrivo, un progetto, un'etichetta o un filtro: si scorre, si completa, si apre e si aggiunge, anche ad app chiusa e senza rete. Aspetto, testo, opacità e modalità compatta si scelgono per ogni widget. Poi <b>Azioni rapide</b>, <b>Aggiungi task</b> e <b>Dettatura</b>.</td></tr>
  <tr><td>🍅 <b>Pomodoro</b></td><td>Da un task: 25 minuti di lavoro e 5 di pausa, con il conto alla rovescia in basso. Il tempo lavorato resta sul task.</td></tr>
  <tr><td>📊 <b>La tua settimana</b></td><td>Task fatti giorno per giorno, giorni di fila, tempo dei pomodori, progetti. Se fai meglio della settimana scorsa Raptor ruggisce.</td></tr>
  <tr><td>📅 <b>Calendario Outlook e Google</b></td><td>Impostazioni › Integrazioni › Link calendario: un link segreto <code>.ics</code> da aggiungere come calendario da Internet, con i task aperti che hanno una data e gli eventi (ricorrenze e promemoria compresi).</td></tr>
  <tr><td>🔁 <b>Outlook, Google, CalDAV in tutte e due le direzioni</b></td><td>Impostazioni › Integrazioni: collega Outlook (Microsoft 365), Google Calendar o un calendario CalDAV (iCloud, Nextcloud…). Di ogni account si scelgono i calendari da seguire, ognuno col suo colore, e si nascondono con un clic. Gli eventi esterni compaiono in Raptor, quelli creati o modificati in Raptor finiscono nel calendario scelto. Si invitano persone, si risponde agli inviti e si entra nella riunione dall'evento: gli inviti li spedisce il calendario collegato. Ogni connettore è facoltativo: un amministratore lo attiva dallo stesso posto con <b>Configura</b>, che dice che cosa fare da Google e da Microsoft, oppure dal <code>.env</code> (sezione Calendari esterni). Un CalDAV nella rete interna vuole anche <code>CALDAV_ALLOW_PRIVATE=true</code> nel <code>.env</code>.</td></tr>
  <tr><td>📥 <b>Calendari .ics</b></td><td>Impostazioni › Integrazioni: si segue in sola lettura un calendario pubblicato (festività, turni, squadra), oppure si importa un file <code>.ics</code> e i suoi eventi diventano propri. Chi gestisce il server può spegnere gli abbonamenti con <code>ICS_ENABLED=false</code>.</td></tr>
  <tr><td>⌨️ <b>Scorciatoie</b></td><td>Nel browser: <kbd>N</kbd> nuovo task, <kbd>/</kbd> cerca, <kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> schede, <kbd>S</kbd> statistiche, <kbd>P</kbd> pausa del pomodoro, <kbd>Ctrl</kbd>+<kbd>Invio</kbd> salva, <kbd>?</kbd> aiuto.</td></tr>
  <tr><td>📱 <b>App Android offline</b></td><td>Funziona anche senza rete e senza server: i task stanno sul telefono e i promemoria partono dal telefono. Se colleghi il server si sincronizzano con il browser e gli altri dispositivi.</td></tr>
  <tr><td>🔐 <b>Accesso</b></td><td>Account locali e SSO con qualsiasi provider OIDC (Keycloak, Authentik, Entra ID, Google…), senza installarne uno.</td></tr>
  <tr><td>📈 <b>Statistiche e log</b></td><td>Per l'amministratore, Impostazioni › Sistema › Statistiche e log: chi usa Raptor e quanto (giorni, richieste da browser e app, task creati e fatti, commenti), tempi di risposta, errori, stato del server ogni 5 minuti (CPU, memoria, attese, richieste al minuto) e il log del server. Dice anche se la configurazione attuale basta o va potenziata. Tutto si scarica in un .zip di CSV per Excel, anche anonimizzato. Solo conteggi e tempi, mai il contenuto delle richieste né gli indirizzi IP.</td></tr>
  <tr><td>📦 <b>Copia dei tuoi dati</b></td><td>Impostazioni › I tuoi dati › Esporta i miei dati: un file .zip con task, promemoria personali, progetti, sezioni, eventi, sveglie e modelli, anche nell'app senza server. Con il server include anche commenti e allegati. Si ripristina dallo stesso file, vedendo prima cosa cambia e senza eliminare nulla. Esporta in formato 6 e legge i formati da 1 a 5.</td></tr>
  <tr><td>💾 <b>Backup ogni notte</b></td><td>Copia verificata del database e degli allegati in <code>./backups</code>; il ripristino è spiegato nella <a href="#-la-guida">guida</a>.</td></tr>
</table>

## 🚀 Installazione

Serve un server Linux (x64 o arm64) con Docker e il plugin Compose.

```bash
git clone https://github.com/ranzaWARE/raptor.git
cd raptor
./installa.sh
```

Lo script crea `.env` con un segreto casuale, chiede IP e nome del server, avvia il container e stampa l'indirizzo, ad esempio `https://192.168.1.20:8443`.
Al primo accesso crei l'account amministratore; gli altri utenti si aggiungono da Impostazioni › Sistema › Utenti (account creato da te o invito con un link valido 7 giorni, spedito anche via mail se c'è `SMTP_*` in `.env`) oppure entrano con l'SSO. Un utente eliminato perde i dati personali; i progetti che condivideva passano a un altro membro.

Si aggiorna da solo: ogni ora `aggiorna.sh` controlla le release e, se ne è uscita una nuova, la scarica e riavvia Raptor (timer systemd se installi da root, altrimenti cron). Se la versione nuova non parte, torna da solo a quella di prima. Per aggiornare a mano: `git pull && ./installa.sh`; per spegnere gli aggiornamenti automatici: `AGGIORNAMENTI_AUTOMATICI=false` in `.env` e di nuovo `./installa.sh`.

### Con l'immagine pronta (Portainer, Unraid, WUD)

A ogni release l'immagine è pubblicata su `ghcr.io/ranzaware/raptor` (`latest` e il numero di versione): basta un compose con `image: ghcr.io/ranzaware/raptor:latest` al posto di `build`, le stesse variabili di `.env.example` (almeno `SESSION_SECRET`) e un volume su `/app/data`. Gli aggiornamenti li fa il tuo strumento (WUD, Watchtower, Portainer); per tornare a una versione precedente vedi la guida, «Aggiornare». Dietro un reverse proxy che fa già HTTPS, puntalo alla porta `3000` e imposta `TRUST_PROXY=1`.

### Certificato e notifiche push

Le notifiche push del browser funzionano solo in HTTPS con un certificato **valido** per il browser.
Il certificato self-signed generato al primo avvio basta per usare Raptor, ma per le notifiche nel browser conviene:

- mettere in `./certs` un `server.crt` e `server.key` emessi dalla CA aziendale (già fidata sui PC), oppure
- pubblicare Raptor dietro un reverse proxy con un certificato Let's Encrypt (`TRUST_PROXY=1`).

L'app Android non ne ha bisogno: i suoi promemoria partono dal telefono.

### SSO (OIDC)

Nel file `.env` compila `OIDC_ISSUER`, `OIDC_CLIENT_ID` e `OIDC_CLIENT_SECRET`; sul provider registra come redirect `https://<server>:8443/auth/oidc/callback`. Il pulsante di accesso SSO compare da solo nella pagina di login.

## 📖 La guida

La **guida illustrata** è dentro Raptor. Nel browser: Impostazioni › Sistema › **Guida**, la barra comandi (<kbd>Ctrl</kbd>+<kbd>K</kbd> › Guida), il link nella pagina di accesso, oppure `https://<server>:8443/guida.html`. Nell'app Android sta in Naviga › **Guida** e si apre anche senza rete.
Ha due parti: **Usare Raptor**, dai primi passi ai problemi frequenti, e **Gestire un server**, con installazione, configurazione, **backup**, **ripristino** e aggiornamenti. Dove l'app e il browser si usano in modo diverso, ci sono i passi per tutti e due. È un file unico: si può salvare o stampare.

## 🖼️ Schermate

<table>
  <tr>
    <td width="50%"><img src="docs/img/kanban.webp" alt="Kanban di un progetto condiviso con tre colonne"><br><sub>Kanban di un progetto condiviso, con assegnati e dipendenze</sub></td>
    <td width="50%"><img src="docs/img/gantt.webp" alt="Gantt con frecce tra i task collegati"><br><sub>Gantt: barre, frecce tra i task collegati</sub></td>
  </tr>
  <tr>
    <td><img src="docs/img/barra.webp" alt="Nuovo task scritto in una riga con progetto, persona, etichetta e priorità riconosciuti"><br><sub>Anteprima di un task nella barra di inserimento</sub></td>
    <td><img src="docs/img/blocco.webp" alt="I task di un progetto modificati come testo"><br><sub>Scrivi in blocco: i task come testo, da modificare tutti insieme</sub></td>
  </tr>
  <tr>
    <td><img src="docs/img/condividi.webp" alt="Condivisione di un progetto con due persone e permessi"><br><sub>Progetti condivisi con permessi, team e link senza account</sub></td>
    <td><img src="docs/img/registro.webp" alt="Registro attività con le ultime modifiche"><br><sub>Registro attività, esportabile in CSV</sub></td>
  </tr>
</table>

<p align="center">
  <img src="docs/img/telefono-oggi.webp" width="250" alt="Oggi nell'app">
  <img src="docs/img/telefono-naviga.webp" width="250" alt="Naviga nell'app: ricerca, report e progetti">
  <img src="docs/img/telefono-sveglie.webp" width="250" alt="Sveglie nell'app">
</p>

## 📱 App Android

Scarica `raptor.apk` dalle [release `android-v*`](https://github.com/ranzaWARE/raptor/releases?q=android-v&expanded=true) e installalo. All'apertura controlla le release e, se trova una nuova versione, mostra le novità e ti permette di aggiornare o rimandare. Se rimandi, la versione resta disponibile in cima alle Impostazioni, e in Sistema puoi disattivare il controllo automatico. La prima volta Android chiede il permesso di installare app da Raptor.
L'app parte subito, senza server. Per sincronizzare: Impostazioni › Account › Server, indirizzo e utente/password (con l'SSO: crea un codice dal browser in Impostazioni › Integrazioni › Collega l'app Android e incollalo nell'app). Con Android 17, se il server è nella stessa rete del telefono, consenti la rete locale quando l'app lo chiede.

Al primo avvio l'app spiega a cosa servono le notifiche e chiede il permesso; se manca, lo richiede quando crei un promemoria. Da Impostazioni › Notifiche si controllano anche sveglie esatte e sveglia a schermo intero.

## 🛠️ Sviluppo

Serve solo Docker: il server gira nella stessa immagine della produzione, con il codice di `backend/` montato dentro.

```bash
docker compose -f compose.dev.yml up --build -V      # http://localhost:3000 e https://localhost:3443; -V rinnova node_modules dopo cambi di dipendenze
docker compose -f compose.dev.yml exec raptor npm test
docker compose -f compose.dev.yml exec raptor openssl x509 -noout -fingerprint -sha256 -in /app/certs/server.crt   # impronta da accettare nell'app
```

Salvando un file il server riparte da solo. In VS Code, F5 con «Attach (compose.dev.yml)» collega il debugger (porta 9229). Dall'emulatore Android il server è `https://10.0.2.2:3443`. DB e certificato di sviluppo stanno in `backend/data/` e `certs-dev/` (creati dal container, di root).

- `backend/` server Node (Express + SQLite), API e scheduler dei promemoria push
- `backend/public/` interfaccia web, la stessa copiata nell'app Android
- `android/` app Android (WebView + promemoria e sveglie native)

Per provare l'app servono JDK 21 e l'SDK Android. Da `android/`, con un emulatore acceso o un telefono collegato:

```bash
./gradlew testDebugUnitTest   # test delle regole native
./gradlew installDebug        # compila l'APK di debug e lo installa
```

L'APK di debug ha una firma diversa da quello delle release: se sul dispositivo c'è già Raptor va disinstallato prima, e i dati salvati solo lì si perdono.

Guida e schermate: `sh docs/screenshots/make.sh` avvia un server di prova con dati di esempio (`docs/screenshots/dati.js`), fotografa l'app vera con Playwright, crea le immagini e il mockup in `docs/img` e rigenera `backend/public/guida.html`. Per cambiare solo i testi della guida: `python3 docs/make-guide.py`.

Test di carico e di concorrenza: `scripts/carico/seed.js` popola un DB di prova (utenti, team, progetti condivisi, task, eventi), `scripts/carico/carico.js` avvia un server vero su quel DB e lo carica con utenti che sincronizzano, modificano, commentano in parallelo; stampa tempi, richieste al secondo, CPU e memoria, poi verifica che tutti vedano gli stessi dati. Risultati e limiti in `docs/limiti.md`.

Le release sono automatiche: ogni modifica su `main` pubblica la release del server (`v*`) e, se cambia l'app, l'APK (`android-v*`).

## ⚖️ Marchi

Raptor è un progetto indipendente: non è creato, affiliato né supportato da Todoist. Todoist e gli altri prodotti citati (Vikunja, Trello, Outlook, Google Calendar) sono marchi dei rispettivi titolari, nominati solo per descrivere import, integrazioni e confronti.
