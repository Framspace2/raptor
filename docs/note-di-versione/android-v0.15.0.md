L'app è pronta per Android 17. Se hai Android 17 e un server nella tua stessa rete, dopo l'aggiornamento apri Raptor e consenti la rete locale. Per aggiornare tocca «Aggiorna» quando Raptor ti avvisa.

## Da sapere prima di aggiornare
- **Android 17 con un server in casa o in ufficio:** da questa versione Android blocca la rete locale finché non la consenti. Finché non apri Raptor e accetti, i task non si sincronizzano e ad app chiusa non arrivano le sveglie e le modifiche ai widget fatte altrove. I promemoria e le sveglie già sul telefono suonano lo stesso.
- **Android 16 o precedente, o app senza server:** non cambia niente.
- **Android 17 con un server raggiunto da Internet o con una VPN:** non devi fare niente. Se il server non risponde, Raptor può dirti che forse manca il permesso.

## Cosa cambia

### Modifiche incompatibili
- feat(android)!: con Android 17 l'app chiede il permesso per la rete locale quando serve a raggiungere il server. Se dici di no, lo ritrovi in Impostazioni › Account quando la sincronizzazione non riesce

### Correzioni
- fix(android): se il server non risponde mentre lo colleghi, dopo 20 secondi compare un errore. Prima l'attesa poteva durare minuti

Scarica `raptor.apk` qui sotto e installalo sul telefono: Raptor ti avviserà quando sarà disponibile un aggiornamento.

**Elenco completo**: https://github.com/ranzaWARE/raptor/compare/android-v0.14.0...android-v0.15.0
