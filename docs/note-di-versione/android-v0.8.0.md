I promemoria diventano personali e possono essere più d'uno per task, anche senza server. L'ora si sceglie con un orologio nuovo. Per aggiornare tocca «Aggiorna» quando Raptor ti avvisa: i promemoria che hai già restano e suonano anche prima di riaprire l'app.

## Da sapere prima di aggiornare
- **Server:** l'app funziona anche con un server non ancora aggiornato. I promemoria in più suonano sul telefono e arrivano al server quando si aggiorna.
- **Task assegnati:** chi viene assegnato non riceve più un promemoria automatico. Quelli che ricevevi già restano.
- **Copia dei tuoi dati:** una copia fatta con questa versione si ripristina solo dalla 0.8.0 in poi. Le copie di prima si leggono ancora.

## Cosa cambia

### Novità
- feat: ogni task può avere quanti promemoria vuoi, come notifica o sveglia: all'ora, in anticipo o a una data e un'ora precise
- feat: i promemoria sono personali. In un progetto condiviso ognuno riceve i suoi, anche in sola lettura, e tutti vedono di chi sono
- feat: più promemoria anche scrivendo: «domani alle 15 riunione !1 giorno prima !30m prima!». Si aggiungono alla notifica all'ora del task
- feat: l'ora e la durata di task, eventi e sveglie si scelgono con l'orologio di Raptor, o si scrivono dalla tastiera
- feat(android): ogni promemoria di un task suona per conto suo, e «Tra 10 min» sposta solo quello

### Correzioni
- fix(android): scegliendo un allegato si chiede il permesso delle notifiche, se il task ha un promemoria
- fix(android): le barre di sistema seguono il tema anche con la guida aperta
- fix(android): «Fatto» su un task in sola lettura non toglie gli avvisi
- fix(web): «ogni lunedì da Mario» lascia «da Mario» nel titolo

### Comportamenti diversi
- `!30m` accanto a una data o a un'ora avvisa una volta sola fra 30 minuti, anche su un task ripetuto. Prima diventava un anticipo, e su un task ripetuto restava nel titolo.
- Togliendo l'ora a un task si tolgono i promemoria che la seguono. Quelli a una data e un'ora precise restano.

Scarica `raptor.apk` qui sotto e installalo sul telefono: Raptor ti avviserà quando sarà disponibile un aggiornamento.

**Elenco completo**: https://github.com/ranzaWARE/raptor/compare/android-v0.7.0...android-v0.8.0
