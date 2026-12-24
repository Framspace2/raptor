# 0013 · CalDAV in rete privata solo col consenso di chi gestisce il server

## Stato
Accettata, dicembre 2026. Issue #157.

## Contesto
Con `CALDAV_ENABLED=true` ogni utente scrive l'indirizzo del proprio calendario, e il server CalDAV risponde con altri indirizzi (home-set, collection, rimandi) che Raptor seguiva senza controllarli. Un utente, o un server ostile, poteva così far chiamare a Raptor la rete interna e leggerne gli errori. Però un Nextcloud o un NAS in LAN è un uso normale, e oggi funziona.

## Decisione
- **Ogni indirizzo si controlla al momento della connessione**, con lo stesso codice dei webhook (`backend/reti.js`): quello scritto dall'utente, quelli scoperti e ogni rimando. Vale l'IP risolto, anche quando un IPv4 è scritto dentro un IPv6.
- **Loopback, link-local e metadati del cloud sono sempre vietati. Le reti private, comprese le VPN su `100.64.0.0/10` come Tailscale, solo con `CALDAV_ALLOW_PRIVATE=true`**, spento di serie. È separato da `WEBHOOK_ALLOW_PRIVATE`: chi permette n8n non sta permettendo altro.
- **`https` vale per tutti gli indirizzi**, non solo per il primo, salvo `CALDAV_ALLOW_HTTP=true`.
- **I collegamenti esistenti verso la LAN si fermano** finché manca il consenso. Il calendario mostra un errore che nomina la variabile; collegamento, eventi e modifiche da inviare restano, e partono quando il consenso arriva.

## Scartate
- **Solo la stessa origine dell'indirizzo iniziale:** iCloud risponde da un host diverso da quello che l'utente scrive.
- **Consenso acceso di serie:** lascerebbe aperto il problema su tutti i server esistenti.
- **Riconoscere da soli chi ha già un calendario in LAN:** un collegamento ostile già fatto resterebbe valido.

## Conseguenze
- Chi ha un CalDAV in LAN deve aggiungere una riga al `.env` dopo l'aggiornamento: va nelle note di release.
- Un calendario sullo stesso server di Raptor va indicato con l'indirizzo della LAN, non con `localhost`.
- Con il consenso acceso gli utenti possono raggiungere la rete privata: è una scelta di chi gestisce il server.
- Le richieste CalDAV non passano più da `fetch` ma da `http`/`https` di Node, perché `fetch` non lascia controllare l'indirizzo risolto senza una dipendenza in più.
