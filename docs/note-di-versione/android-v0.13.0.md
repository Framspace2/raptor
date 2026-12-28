Quattro widget per la schermata Home: l'Elenco dei task si scorre, mostra la vista che scegli e completa i task anche ad app chiusa. Nei progetti condivisi si vede da dove viene il permesso di ognuno. Per aggiornare tocca «Aggiorna» quando Raptor ti avvisa.

## Da sapere prima di aggiornare
- **Widget già sulla Home:** «Raptor · Oggi» resta al suo posto e diventa l'Elenco dei task con la vista Oggi. Segue il tema del telefono invece di essere sempre scuro. Apri l'app una volta per riempirlo.
- **Con un server:** per aggiornare il widget e inviare i completamenti ad app chiusa serve il server 0.13.0. Con uno precedente i completamenti partono quando riapri l'app.

## Cosa cambia

### Novità
- feat(android): il widget Elenco dei task mostra Oggi, Prossimi, In arrivo, un progetto, un'etichetta o un filtro salvato. Puoi metterne più di uno, ognuno con la sua vista
- feat(android): dal widget si completa un task col cerchio, anche senza rete e ad app chiusa, si apre toccando il testo e se ne aggiunge uno con + o con il microfono. Il task nuovo prende la data di oggi, il progetto o l'etichetta della vista
- feat(android): ogni Elenco dei task ha le sue impostazioni: aspetto chiaro, scuro o automatico, dimensione del testo, opacità, modalità compatta e icona
- feat(android): altri tre widget: Azioni rapide, Aggiungi task e Dettatura
- feat(android): a mezzanotte il widget passa al giorno nuovo senza aprire l'app, per 7 giorni. Con un server controlla le modifiche fatte altrove circa ogni 15 minuti; Android può ritardare
- feat(web): in «Condividi» e «Persone» si legge se il permesso di una persona viene da un team o da un progetto padre
- feat(web): lasciando un progetto che vedi anche da un team o da un progetto padre, Raptor ti dice che continuerai a vederlo

### Comportamenti diversi
- Se nell'app sono rimaste modifiche da inviare, il widget non si aggiorna e i suoi completamenti aspettano che la riapri.
- Se un altro sposta un task prima che arrivi il completamento fatto dal widget, il completamento non vale e il task torna con la data nuova.
- «Lascia» sta solo in menu del progetto › Persone, e compare solo a chi è stato aggiunto di persona.
- Con un server 0.13.0, chi non vede più un progetto non resta fra gli assegnati dei suoi task.

Scarica `raptor.apk` qui sotto e installalo sul telefono: Raptor ti avviserà quando sarà disponibile un aggiornamento.

**Elenco completo**: https://github.com/ranzaWARE/raptor/compare/android-v0.12.0...android-v0.13.0
