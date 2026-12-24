# 0014 · Le copie nei calendari esterni portano l'id dell'evento di Raptor

## Stato
Accettata, dicembre 2026. Issue #154 e #175.

## Contesto
Raptor sapeva quali eventi esterni erano sue copie solo dalla tabella `cal_map`. Scollegando un calendario la tabella si svuota ma le copie restano fuori: al ricollegamento venivano ricreate tutte, e quelle vecchie rientravano in Raptor come eventi nuovi. Lo stesso succedeva, una alla volta, quando un servizio creava l'evento ma la risposta andava persa.

## Decisione
- **Ogni copia porta scritto da quale evento viene**, come «utente:evento»: in Google una proprietà privata (`extendedProperties.private.raptor`), in Outlook una proprietà estesa (`RaptorEvent`). In CalDAV bastano l'UID e il nome del file, che già venivano dall'id.
- **Prima di creare si cerca.** Se la copia c'è la si riabbina, e vale la versione più recente. Se il servizio rifiuta la ricerca si crea lo stesso.
- **Una creazione non si ripete da sola** dopo un 503, un 504 o un timeout: ci pensa il giro dopo, che cerca.
- **Le copie già abbinate ricevono il segno una volta sola**, al primo giro dopo l'aggiornamento. Se fuori sono cambiate, la modifica si legge come sempre.
- **La copia di un evento eliminato in Raptor** mentre il calendario era scollegato non rientra come evento nuovo. Resta nel calendario esterno: Raptor non elimina quello che non ha più abbinato.

## Scartate
- **Id deciso da Raptor (Google) e `transactionId` (Outlook):** in Google l'id di un evento eliminato non si può riusare, e nessuno dei due riconosce le copie create prima.
- **Tenere `cal_map` dopo lo scollegamento:** l'utente può ricollegare un altro account, o il server può essere ripristinato da una copia vecchia.
- **Riconoscere le copie da titolo e ora:** due eventi uguali sono normali.

## Conseguenze
- Una richiesta in più per ogni evento creato, e una per ogni copia già esistente al primo giro.
- Le copie rimaste fuori da uno scollegamento fatto prima di questa versione non hanno il segno: al ricollegamento si duplicano ancora, e vanno tolte a mano. Con CalDAV si riconoscono.
- Outlook non dà il segno insieme alle novità: lì la copia di un evento eliminato in Raptor durante lo scollegamento rientra come evento nuovo.
- Se due utenti di Raptor usano lo stesso calendario, ognuno riconosce solo le proprie copie; quelle dell'altro sono eventi esterni, come prima. In CalDAV il segno non dice di chi è la copia: per un evento condiviso la riconosce chi si collega per primo.
- In Google la serie che nasce da «questo e i successivi» eredita il segno: si riconosce dall'id («…_R2027…») e resta un evento esterno.
- Una volta spostata fuori da una serie, tornata nel calendario dopo archivio e ripristino del progetto, non passa a un altro calendario collegato in seguito: ha l'id di un evento nato fuori, e vale il limite scritto nell'ADR 0005.
- In Outlook la ricerca vale per tutta la casella, quindi si controlla anche in quale calendario sta la copia trovata.
