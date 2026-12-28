# 0021 · Chiavi dei calendari anche dalle Impostazioni

## Stato
Accettata, dicembre 2026.

## Contesto
Google, Outlook e CalDAV si attivavano solo dal file `.env`, e finché non lo erano Raptor non li nominava: chi amministra dal browser vedeva solo il link in sola lettura e non sapeva che cosa mancasse. Per attivarli serviva un accesso al server e un riavvio.

## Decisione
- **Un amministratore attiva i servizi da Impostazioni › Integrazioni**, senza riavvio: `PUT` e `DELETE /api/admin/calendars/:servizio`. L'indirizzo di ritorno da registrare lo dà il server, lo stesso che userà al collegamento.
- **Le chiavi stanno in `settings`** (`calendari:google`, `calendari:outlook`, `calendari:caldav`), cifrate con `calendari.key` come le credenziali degli utenti. Il segreto non torna mai al browser: vuoto nel modulo vuol dire «quello salvato».
- **Il `.env` vince**, se le chiavi di un servizio ci sono tutte, e dalle Impostazioni quel servizio non si tocca. Chi ha già configurato il server non deve fare niente. Le chiavi non si mescolano mai fra i due posti.
- **Le chiavi si provano prima di salvarle.** A Google si manda un codice finto: guarda prima il client. A Microsoft si chiede un token dell'applicazione, che si butta. Un errore che parla delle chiavi le rifiuta; un guasto, un limite o la pagina di un proxy non dicono niente, e non si salva. Con un tenant generico di Microsoft (`common`) la prova non è possibile e si salva senza.
- **La rete interna resta nel `.env`** (`CALDAV_ALLOW_PRIVATE`, `CALDAV_ALLOW_HTTP`): il consenso è di chi gestisce il server, non di chi amministra gli utenti (ADR 0013).
- **Spegnere un servizio non scollega nessuno:** collegamenti ed eventi restano fermi, come togliendo le chiavi dal `.env`, e riprendono se si riattiva. Intanto chi era collegato lo legge nel pannello, e da quei calendari non partono né inviti né risposte.

## Scartate
- **Scrivere nel `.env` dal server:** il container non lo vede, e servirebbe comunque un riavvio.
- **Chiavi uguali per tutti distribuite con Raptor:** gli indirizzi di ritorno di ogni server andrebbero registrati uno per uno, e il segreto sarebbe pubblico.

## Conseguenze
- `CALDAV_ENABLED=false` è il valore di serie del `docker-compose.yml`, quindi non si distingue da una scelta: un amministratore può accendere CalDAV lo stesso.
- Un backup del database senza `calendari.key` perde anche queste chiavi: il servizio risulta spento e il pannello dice di riscriverle.
- Cambiando Client ID chi è già collegato deve ricollegarsi: il suo permesso era per quello di prima. Il pannello gli mostra «Ricollega», che tiene i suoi eventi.
