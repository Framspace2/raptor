# ADR 0015 · Come si riconosce un utente SSO

## Stato

Accettata, dicembre 2026.

## Contesto

Prima si usava lo username: chi poteva cambiarlo nel provider entrava
nell'account di un collega, e due nomi che ripuliti coincidono («mario rossi»,
«mario_rossi») finivano nello stesso.

## Decisione

Un utente che entra con l'SSO si riconosce dalla coppia emittente (`iss`) e
`sub` dell'id_token, salvata in `users.oidc_iss` e `users.oidc_sub`
(migrazione 12, con indice unico).

- Coppia nota: si entra in quell'account, qualunque nome mandi il provider.
  Lo username in Raptor non cambia.
- Coppia nuova, e un account SSO con quel nome non è ancora collegato a questo
  emittente: si collega ora, una volta sola. Serve agli account creati prima
  della migrazione e a chi cambia provider (`OIDC_ISSUER`). Non si collega se
  il nome viene da un'email con `email_verified: false`.
- Coppia nuova, e l'account con quel nome è già collegato a un altro `sub`: si
  crea un account nuovo con un numero in coda (`mario-2`), se
  `OIDC_AUTO_CREATE` lo permette.
- Un account locale con lo stesso nome non si eredita: l'accesso è rifiutato.
- L'emittente salvato è sempre `OIDC_ISSUER`, anche se il token porta
  `OIDC_INTERNAL_URL`.

## Conseguenze

- Fino al primo accesso dopo l'aggiornamento un account già esistente si
  prende ancora per nome. È il prezzo per non chiedere all'amministratore di
  collegare gli utenti a mano; la finestra si chiude da sola, un account alla
  volta. Lo stesso vale dopo un cambio di `OIDC_ISSUER`.
- Se nel provider un utente si elimina e si ricrea, ha un `sub` nuovo: in
  Raptor riceve un account nuovo e i dati restano nel precedente.
- Le sessioni, i dispositivi e le chiavi API già attivi non cambiano.
- Un server precedente non apre un database già alla migrazione 12: per tornare
  indietro serve la copia fatta prima, come per ogni altra migrazione.
