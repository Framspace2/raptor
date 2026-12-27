# 0020 · Più calendari per account, inviti e abbonamenti

## Stato
Accettata, dicembre 2026.

## Contesto
Un collegamento (`cal_links`) valeva un servizio e un calendario solo, scelto per tutti nel `.env` (Google, Outlook) o al collegamento (CalDAV). Gli eventi nati in Raptor andavano in tutti i calendari collegati, quelli arrivati da fuori non dicevano da dove. Partecipanti, risposta, libero/occupato e link della riunione si perdevano: chi usa un calendario per lavoro doveva tenerne aperto un altro.

Le chiavi di `cal_map` e gli id degli eventi esterni vengono dal nome del servizio: cambiarli avrebbe voluto dire ricollegare tutti o duplicare gli eventi.

## Decisione
- **Un collegamento è un calendario.** La chiave resta `cal_links.provider`. Il primo calendario di un servizio tiene il nome di prima (`google`, `outlook`, `caldav`) e si chiama *principale*; gli altri sono `servizio~impronta`, con l'impronta ricavata dall'id del calendario. Ricollegando lo stesso calendario si ritrova la stessa chiave, quindi gli stessi eventi.
- **Le credenziali stanno nel principale.** Gli altri calendari del servizio hanno `secret` vuoto e usano le sue. I giri dello stesso account vanno uno alla volta: il rinnovo del token cambia il segreto, e due giri insieme si annullerebbero.
- **`events.calendar` dice in quale calendario sta un evento.** Vuoto: l'evento è di Raptor e va nei calendari principali, come prima. Con una chiave va solo in quello. È di chi possiede l'evento: agli altri di un progetto condiviso non si manda, e nemmeno gli invitati, che sono indirizzi di persone estranee al progetto. Se il calendario viene scollegato la chiave resta, e l'evento nato in Raptor resta solo in Raptor finché non lo si ricollega.
- **Spostare un evento fra calendari** dello stesso account Google o CalDAV lo fa il servizio (`events.move`, WebDAV `MOVE`), senza avvisi: restano risposte, link della riunione e volte modificate. Negli altri casi si fa in due tempi: prima si crea nel nuovo, poi si toglie dal vecchio. Se il nuovo lo rifiuta, `calendar` torna a dire quello di prima. Una riunione con invitati già spedita in due tempi non si sposta (`Model.canMoveTo`): sarebbe annullata e rifatta, con due mail a tutti. Una copia spostata di calendario dall'altra parte entra come evento di quel calendario: perde colore e progetto dati in Raptor, ma non si perde.
- **Campi nuovi degli eventi:** `busy` (occupato o libero), `attendees` (JSON: email, nome, risposta, facoltativo, organizzatore, sé stessi), `meeting_url`. Un'app che non li conosce non li manda, e il server tiene i suoi. Le risposte, l'organizzatore e chi è «sé stessi» li scrive solo la sincronizzazione: da un dispositivo si aggiungono o si tolgono persone.
- **Un evento di un altro, o di un calendario in sola lettura, è bloccato** dal server (`Model.eventLock`): restano propri il colore, il progetto e il promemoria, e per un invito anche libero/occupato e l'eliminazione. Il calendario resta l'originale. In un progetto condiviso il blocco vale per tutti (`locked` nel sync): gli altri membri non cambiano né eliminano una riunione che nemmeno il proprietario può cambiare.
- **Gli inviti li spedisce il servizio**, mai Raptor. Un evento con invitati deve avere un calendario preciso (`calendar`), altrimenti partirebbero doppi. Google con `sendUpdates=all`, Outlook da sé, CalDAV solo se il server annuncia `calendar-auto-schedule` (RFC 6638). Raptor toglie solo gli invitati che sapeva: chi è stato aggiunto dall'altra parte resta. La risposta a un invito passa da `POST /api/events/:id/rsvp` e chiede la rete: non si mette in coda, perché chi risponde deve sapere se è partita.
- **Una riunione si annulla solo eliminandola.** Archiviare il suo progetto, lasciarlo, metterlo nel cestino (anche quando poi si svuota da solo) o collegare un altro account non toglie niente dal calendario e non fa ripartire inviti. Un limite di inviti del servizio è passeggero: l'evento resta com'è in Raptor, con l'avviso, e si riprova. Con un altro account la riunione resta in Raptor senza calendario, e lo si dice: per invitare di nuovo si sceglie il calendario nell'evento.
- **Un evento rifiutato non avvisa**, e nemmeno quelli di un calendario nascosto. La regola è in `Model.eventReminders`, prima dell'elenco che riceve Android: `Rules.kt` non cambia.
- **Abbonamenti `.ics`:** un servizio in più (`ics~impronta`), in sola lettura, con le regole di rete dell'ADR 0013. Attivo di serie; `ICS_ENABLED=false` lo spegne. L'indirizzo può contenere un segreto, quindi si conserva cifrato. Un file ha un massimo di 5 MB, 5000 eventi (10000 contando una per una le volte delle serie che Raptor non sa ripetere) e tre secondi di calcolo in tutto, anche importandolo: una sola regola di ripetizione può costare quanto si vuole. Oltre, si dice e resta quello che c'era.
- **Importare un file `.ics`** crea eventi di Raptor, senza invitati (altrimenti partirebbero inviti). L'id viene dall'UID: rifarlo non duplica.
- **Il sync annuncia `calendars`**, l'elenco dei calendari della persona (nome, colore, nascosto, sola lettura, inviti), intero a ogni risposta. Senza server l'elenco non c'è e tutto resta com'era.
- **Dopo l'aggiornamento** ogni collegamento rilegge tutto una volta e riempie solo i campi nuovi. Finché un abbinamento non ha quei campi non li si manda: cancellerebbero quelli di fuori.

## Scartate
- **Una tabella degli account:** più pulita, ma obbligava a trasformare `cal_links` e `cal_map` e gli id degli eventi già salvati.
- **Mandare le risposte agli inviti con il sync:** una risposta persa o rifiutata non si vedrebbe.
- **Spedire gli inviti dalla posta di Raptor (iMIP):** arriverebbero doppi con i servizi che lo fanno già, e le risposte non tornerebbero.

## Conseguenze
- Un account solo per servizio. Un secondo account Google si può leggere abbonandosi al suo indirizzo `.ics`.
- Un server CalDAV senza `calendar-auto-schedule` (per esempio Radicale) non spedisce niente: lì non si invita, e la risposta resta scritta solo nel calendario.
- La stessa riunione in due calendari collegati compare due volte, come nei servizi che non le uniscono.
- Le date restano locali (principi di architettura): il fuso di partenza si converte ma non si conserva.
- La documentazione di Google non dice se il permesso `calendar.events` copra i calendari non principali, e quella di Microsoft descrive le novità (`delta`) solo per il calendario predefinito. Se Outlook le rifiuta si rilegge la finestra intera.
- La Copia dei propri dati (ADR 0005) tiene chi è invitato, non le risposte (tornano dal calendario) né il calendario: un evento ripristinato rinasce senza, altrimenti ripartirebbero gli inviti. Di un evento bloccato si ripristinano solo i campi propri.
