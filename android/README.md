# Raptor per Android

L'interfaccia è `backend/public`, copiata nell'APK in fase di build: l'app funziona senza rete e senza server, con i task nel WebView (localStorage). I promemoria sono nativi:

- `Reminders.kt` programma i promemoria con AlarmManager (esatti; la sveglia con `setAlarmClock`) e li riprogramma dopo un riavvio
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
