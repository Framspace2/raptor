# Raptor per Android

L'interfaccia è `backend/public`, copiata nell'APK in fase di build: l'app funziona senza rete e senza server, con i task nel WebView (localStorage). I promemoria sono nativi:

- `Reminders.kt` programma i promemoria con AlarmManager (esatti; la sveglia con `setAlarmClock`) e li riprogramma dopo un riavvio, anche prima che il telefono venga sbloccato: per questo l'elenco sta nello storage «device protected», che si legge senza PIN
- al cambio di fuso un promemoria «alle 9» resta alle 9 locali; quelli passati a telefono spento nelle ultime 24 ore si mostrano alla riaccensione
- `Rules.kt` ha le regole delle sveglie che servono a interfaccia chiusa, le stesse di `model.js`: i casi comuni sono in `backend/tests/casi-sveglie.json`, provati dai test di tutti e due (`./gradlew testDebugUnitTest`)
- `AlarmSync.kt` chiede le sveglie al server ogni 15 minuti; quelle cambiate sul telefono e non ancora inviate non si toccano
- notifica normale sul canale "Promemoria", sveglia sul canale "Sveglie" (volume sveglia, ripetuta finché non la spegni) con `AlarmActivity` a schermo intero
- i pulsanti Fatto / Posticipa funzionano ad app chiusa: l'azione viene applicata ai task alla prossima apertura
- `Updater.kt` controlla le release `android-v*` all’apertura (al massimo ogni 6 ore) e mostra le novità delle versioni disponibili. «Più tardi» chiude il popup per quella versione. Il banner in Impostazioni riapre il dettaglio, e «Controlla aggiornamenti» rimane disponibile anche con il controllo automatico disattivato. Lo scaricamento di `raptor.apk` parte dopo «Aggiorna». Solo nell’APK di release firmato.

## Firma della release

Le pull request compilano solo la debug, senza segreti. Su `main` la CI pubblica nella release solo `raptor.apk` firmato, dopo i test; `raptor-debug.apk` resta tra i file della run. Senza segreti non si pubblica niente. Per l'APK firmato:

```bash
keytool -genkeypair -v -keystore raptor.jks -alias raptor -keyalg RSA -keysize 4096 -validity 36500
base64 -w0 raptor.jks
```

e nei segreti del repository (Settings › Secrets › Actions): `RAPTOR_KEYSTORE_BASE64`, `RAPTOR_KEYSTORE_PASSWORD`, `RAPTOR_KEY_ALIAS`, `RAPTOR_KEY_PASSWORD`. Conserva il keystore: senza, gli aggiornamenti non si installano sopra la versione precedente.
