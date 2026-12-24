#!/usr/bin/env bash
# Prova che un'immagine di Raptor parta: da zero, e sopra i dati dell'ultima
# release pubblicata (le migrazioni girano su un DB vero, con un utente).
# Uso: avvio-di-prova.sh <immagine> [immagine di prima]
set -euo pipefail
NUOVA=$1
PRIMA=${2:-ghcr.io/ranzaware/raptor:latest}
N=raptor-avvio-$$
pulisci() { docker rm -f "$N" >/dev/null 2>&1 || true; docker volume rm -f "$N" >/dev/null 2>&1 || true; }
trap pulisci EXIT

avvia() {
  docker rm -f "$N" >/dev/null 2>&1 || true
  docker run -d --name "$N" -v "$N:/app/data" -e ALLOW_HTTP=true -e SESSION_SECRET=ci-0123456789abcdef0123456789abcdef "$1" >/dev/null
  for _ in $(seq 1 60); do
    if docker exec "$N" wget -qO- http://127.0.0.1:3000/healthz >/dev/null 2>&1 &&
       docker exec "$N" wget -qO- --no-check-certificate https://127.0.0.1:3443/api/auth/config >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  docker logs "$N"
  echo "::error::$1 non parte"
  return 1
}
schema() { docker exec "$N" node -e "const D=require('better-sqlite3');console.log(new D(process.env.DB_PATH,{readonly:true}).pragma('user_version',{simple:true}))"; }

echo "Da zero"; avvia "$NUOVA"
pulisci
echo "Sopra i dati di $PRIMA"; avvia "$PRIMA"
docker exec "$N" wget -qO- --header 'Content-Type: application/json' --post-data '{"username":"prova","password":"password1"}' http://127.0.0.1:3000/api/setup >/dev/null
da=$(schema)
avvia "$NUOVA"
a=$(schema)
# Se l'utente c'è ancora, il primo accesso è già stato fatto e /api/setup rifiuta.
if docker exec "$N" wget -qO- --header 'Content-Type: application/json' --post-data '{"username":"altro","password":"password1"}' http://127.0.0.1:3000/api/setup >/dev/null 2>&1; then
  echo "::error::dopo l'aggiornamento gli utenti sono spariti"; exit 1
fi
if [ "$da" != "$a" ] && ! docker exec "$N" test -s "/app/data/raptor.db.schema-$da"; then
  echo "::error::manca la copia del DB allo schema $da"; exit 1
fi
echo "Avviata: schema $da → $a"
