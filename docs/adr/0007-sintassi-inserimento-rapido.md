# 0007 · Sintassi della creazione da testo

## Stato

Accettata, dicembre 2026. Decisioni D2 (#76), D5 (#114), correzione di G2 (#113) per le etichette e B3 (#71) per le sezioni, nella mappa #66.

## Contesto

Inserimento rapido, Scrivi in blocco, il campo `text` dell'API v1 e gli oggetti delle mail condividono il parser. Un cambio di simboli modifica il significato dei testi usati da persone, script e automazioni. I valori già assegnati ai task vivono nei rispettivi campi.

## Decisione

- `#nome` sceglie un solo progetto. `/nome` sceglie una sezione attiva del progetto riconosciuto o di contesto. Un nome inesistente resta nel titolo, salvo la creazione esplicita dal menu dell'Aggiunta rapida. I sottotask seguono il progetto e la sezione della radice, senza avere una propria sezione.
- `+nome` assegna nel progetto e `%nome` aggiunge un'etichetta. `@` si usa per le citazioni nei commenti. `p1`, `p2`, `p3`, `p4` indicano priorità alta, media, bassa e assente. Una priorità scritta prevale sulla regola della sezione, anche quando è `p4`.
- Senza l'anno `24/12` è una data, ma non prima di una misura. Le frazioni comuni (`1/2`, `3/4`…) e `24/7` in mezzo a una frase lo sono solo accanto a un giorno, un'ora o un simbolo, o prima di «con», «da», «per». `3-4` vuole l'anno o «il». «1/2 kg» e «2-3 mele» restano testo. Un indirizzo (`https://…`) resta intero, anche con `#`. Fra virgolette vale solo una data o una ripetizione che le riempie (`"domani alle 9"`), se fuori non ce n'è un'altra, e le virgolette se ne vanno con lei; ogni altro testo citato resta com'è, simboli compresi.
- `!14:00` imposta la notifica all'ora, `!30m prima` l'anticipo, che vuole un'ora del task: senza, resta testo. `!30m` da solo è l'orario del task, fra 30 minuti. Se il task ha già data o ora è un avviso fra 30 minuti da adesso: si salva come anticipo in `remind_offset`, calcolato sulla data e l'ora definitive, e il task resta dov'è. Resta testo quando l'avviso cadrebbe dopo il task, quando mancano più di 30 giorni al task (il massimo di `remind_offset`) o quando il task si ripete, perché l'anticipo varrebbe per ogni volta. Un task ha un solo promemoria. Un `!` di chiusura sceglie la sveglia sul telefono. Le forme isolate `!!`, `!1`–`!3`, `*etichetta`, `@persona` e i percorsi a più `#` restano testo. Restano testo anche le vecchie parole di priorità, promemoria e luogo. Promemoria e luogo continuano a essere impostabili dai controlli. «Sveglia», «Evento» e «Appuntamento» iniziali continuano a scegliere il tipo dalla barra.
- Le date usano le abbreviazioni e le forme di D5. Per martedì si scrive `mart`; `mar` vale come mese dopo il numero. Un'abbreviazione seguita dal numero del giorno lascia il numero nel titolo. Un giorno della settimana senza «prossimo» può coincidere con oggi. «Ogni 31» è un giorno del mese solo in fondo alla frase o prima di un'ora, di una parte del giorno, di un simbolo o di un limite («per», «fino al», «dal»): «ogni 20 pagine» resta testo, e anche «ogni 27 paga l'affitto», che si scrive «paga l'affitto ogni 27» o «ogni 27 del mese paga l'affitto». Il giorno può anche venire prima: «il 15 di ogni mese», «l'ultimo giorno di ogni mese», «il primo lunedì di ogni 2 mesi». Più giorni («il 15 e il 30 di ogni mese») e un limite («dal 15 di ogni mese», «prima del 15 di ogni mese», «prima della fine di ogni mese») restano testo, tutta la frase. Senza articolo il numero è un giorno solo se non può essere un'ora o una quantità: «verso le 15 di ogni mese» e «€ 15 di ogni mese» sono «ogni mese». La grammatica delle ricorrenze e i metadati passano per il modello descritto nell'ADR 0006.

## Conseguenze

Il cambio vale dall'aggiornamento dell'app o, per API e posta, dall'aggiornamento del server. I dati dei task già salvati mantengono priorità, etichette, persone, promemoria e luoghi. Script, oggetti delle mail e testo di Scrivi in blocco salvato fuori da Raptor devono adottare la nuova sintassi. La ricerca e i filtri salvati seguono il vessel G.
