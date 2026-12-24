# 0016 · Eliminare un utente non cancella i progetti che vedono altri

## Stato
Accettata, dicembre 2026. Issue #208.

## Contesto
Eliminando un utente, i suoi progetti passavano a un altro membro. L'erede però si cercava solo fra chi era stato aggiunto proprio a quel progetto o a un suo team. Un sottoprogetto si vede anche attraverso la madre, senza essere condiviso a sua volta: lì l'erede non si trovava e il progetto spariva insieme all'utente. I task degli altri restavano con un progetto che non esisteva più, i sottoprogetti degli altri sotto una madre che non esisteva più. Inoltre poteva ereditare una persona disattivata anche quando ce n'erano di attive.

## Decisione
- **Eredita una delle persone che vedono il progetto**, da qualunque parte venga l'accesso: progetto, madre o team. Il progetto si elimina solo se non lo vede nessun altro, nemmeno una persona disattivata.
- **L'ordine:** prima gli attivi; poi il permesso più alto; a parità il proprietario della madre più vicina, poi chi è membro proprio di quel progetto; poi chi vi ha accesso da più tempo.
- **Prima le madri, poi i sottoprogetti.** Chi eredita la madre ha il permesso più alto anche sui sottoprogetti, quindi la famiglia resta insieme. Un sottoprogetto dentro il progetto di un altro va al proprietario della madre più vicina, se è attivo.
- **Se la madre sparisce**, i sottoprogetti che restano salgono in cima.
- **I dati già rovinati si riparano all'avvio** (`repairMissing`): dove il progetto non esiste più, i sottoprogetti salgono in cima, i task vanno nell'In arrivo di chi li ha creati, gli eventi restano senza progetto, le sezioni si eliminano, i task perdono gli assegnati, un sottotask si stacca dal padre se è di un'altra persona, e gli allegati seguono il task. I valori di prima restano in `settings`, alla voce `senza-progetto:<data>`.

## Scartate
- **Chiedere all'amministratore a chi passare ogni progetto:** dovrebbe scegliere per progetti che non vede e di cui non conosce il contenuto.
- **Dare tutto all'amministratore:** leggerebbe progetti a cui nessuno l'ha invitato.
- **Rifiutare l'eliminazione finché ci sono progetti condivisi:** chi se n'è andato non può più sistemarli.

## Conseguenze
- Può diventare proprietario anche chi aveva la sola lettura, se non c'è nessuno con un permesso più alto. Il log del server dice quale progetto è passato a chi, con gli id e senza titoli.
- Se restano solo persone disattivate, il progetto è di una di loro: per gestirlo va riattivata.
- La riparazione non ricrea i progetti spariti: nome, colonne e condivisioni sono persi, e le righe tornano visibili solo a chi le ha create.
- I link di condivisione creati dall'utente eliminato spariscono con lui, come prima.
