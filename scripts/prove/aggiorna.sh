#!/usr/bin/env bash
# Prova aggiorna.sh con Docker vero, in una cartella e un progetto compose usa
# e getta: release nuova, build rotta, avvio rotto, migrazione che fallisce.
#   scripts/prove/aggiorna.sh <immagine di Raptor già costruita>
set -euo pipefail
IMG=${1:?Uso: $0 <immagine di Raptor già costruita>}
RADICE=$(cd "$(dirname "$0")/../.." && pwd)
T=$(mktemp -d)
export COMPOSE_PROJECT_NAME=raptor-prova-agg-$$ RAPTOR_API=file://$T/api RAPTOR_ATTESA=90
IMMAGINE=$COMPOSE_PROJECT_NAME
export GIT_AUTHOR_NAME=prova GIT_AUTHOR_EMAIL=prova@localhost GIT_COMMITTER_NAME=prova GIT_COMMITTER_EMAIL=prova@localhost
pulisci() {
  (cd "$T/server" 2>/dev/null && docker compose down -v --remove-orphans >/dev/null 2>&1) || true
  docker image rm -f "$IMMAGINE:local" "$IMMAGINE:precedente" >/dev/null 2>&1 || true
  docker run --rm -v "$T:/t" --entrypoint sh "$IMG" -c 'rm -rf /t/server/certs /t/server/ca /t/server/backups' >/dev/null 2>&1 || true
  rm -rf "$T"
}
trap pulisci EXIT
# Un «docker» che, se c'è $T/rompi, non riavvia la versione di prima.
mkdir "$T/bin"; VERO=$(command -v docker)
printf '#!/bin/sh\nif [ -e "%s/rompi" ] && [ -e .aggiorna-scartata ] && [ "$*" = "compose up -d --no-build" ]; then echo porta occupata >&2; exit 1; fi\nexec %s "$@"\n' "$T" "$VERO" >"$T/bin/docker"
chmod +x "$T/bin/docker"; PATH=$T/bin:$PATH
errori=0
vale() { if [ "$2" = "$3" ]; then echo "  ok  $1"; else echo "  NO  $1: «$2» invece di «$3»"; errori=$((errori + 1)); fi; }

# Il «repository»: file veri, ma l'immagine parte da quella già costruita.
R=$T/github.com/prova/raptor; mkdir -p "$R/backend" "$T/api/repos/prova/raptor/releases"
git init -q -b main "$R"
cp "$RADICE"/{aggiorna.sh,installa.sh,docker-compose.yml,.env.example,.gitignore} "$R/"
sed -i "s/raptor:local/$IMMAGINE:local/g; s/raptor:precedente/$IMMAGINE:precedente/g" "$R/aggiorna.sh" "$R/docker-compose.yml"
sed -i "s/container_name: raptor/container_name: $IMMAGINE/" "$R/docker-compose.yml"
sed -i '/_PORT:-.*:3[04]/d; /^    ports:/d' "$R/docker-compose.yml"
printf 'FROM %s\nHEALTHCHECK --interval=2s --timeout=5s --start-period=5s --retries=30 CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1\nCOPY db.js /app/db.js\n' "$IMG" >"$R/backend/Dockerfile"
cp "$RADICE/backend/db.js" "$R/backend/db.js"
release() { git -C "$R" add -A; git -C "$R" commit -qm "$1" --allow-empty; git -C "$R" tag "$1"; [ "${2:-}" = solo-tag ] || printf '{\n  "tag_name": "%s",\n  "name": "x"\n}\n' "$1" >"$T/api/repos/prova/raptor/releases/latest"; }
# Aggiunge voci in fondo a MIGRATIONS.
migra() { sed -i "s|^\];\$|  $1,\n];|" "$R/backend/db.js"; }
release v0.1.0
git clone -q "$R" "$T/server"; cd "$T/server"
sed 's/^SESSION_SECRET=.*/SESSION_SECRET=prova-0123456789abcdef0123456789abcdef/; s/^AGGIORNAMENTI_AUTOMATICI=.*/AGGIORNAMENTI_AUTOMATICI=false/; s/^ALLOW_HTTP=.*/ALLOW_HTTP=true/' .env.example >.env
c() { docker compose ps -aq raptor; }
gira() { docker inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$(c)"; }
dentro() { docker compose exec -T raptor node -e "const D=require('better-sqlite3');const d=new D(process.env.DB_PATH);$1"; }
utenti() { dentro "console.log(d.prepare('SELECT count(*) n FROM users').get().n)"; }
schema() { dentro "console.log(d.pragma('user_version',{simple:true}))"; }
utente() { dentro "d.prepare('INSERT INTO users (username, created_at) VALUES (?, 0)').run('$1')"; }
sano() { for _ in $(seq 60); do [ "$(docker inspect -f '{{.State.Health.Status}}' "$(c)")" = healthy ] && return; sleep 1; done; echo "non parte"; docker compose logs; exit 1; }
giro() { ESITO=0; ./aggiorna.sh >"$T/log" 2>&1 || ESITO=$?; }

echo "Installazione"; ./installa.sh >"$T/log" 2>&1 || { cat "$T/log"; exit 1; }; sano; utente anna
BASE=$(schema); vale "versione che gira" "$(gira)" v0.1.0
echo "Niente di nuovo"; P=$(c); giro; vale "esito" "$ESITO" 0; vale "stesso container" "$(c)" "$P"
echo "Tag senza release"; release v0.1.1 solo-tag; giro; vale "resta" "$(gira)" v0.1.0
echo "GitHub non risponde"; mv "$T/api" "$T/api-spenta"; giro; vale "esito" "$ESITO" 0; vale "resta" "$(gira)" v0.1.0; mv "$T/api-spenta" "$T/api"
echo "Release nuova"; release v0.1.2; giro; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.2; vale "utenti" "$(utenti)" 1
echo "Build rotta, poi riparata"; cp "$R/backend/Dockerfile" "$T/D"; echo 'RUN test -e /non-ancora' >>"$R/backend/Dockerfile"; release v0.1.3
giro; vale "esito" "$ESITO" 1; vale "gira ancora" "$(gira)" v0.1.2; vale "codice" "$(git describe --tags)" v0.1.2
giro; vale "ritenta" "$(grep -c 'Build di v0.1.3 non riuscita' "$T/log")" 1
cp "$T/D" "$R/backend/Dockerfile"
echo "Avvio rotto senza migrazioni: il DB non si tocca"; dentro "d.prepare('VACUUM INTO ?').run('/app/data/raptor.db.schema-$BASE')"; utente bruno
cp "$R/backend/db.js" "$T/db.js"; echo 'throw new Error("rotto");' >>"$R/backend/db.js"; release v0.1.4
giro; vale "esito" "$ESITO" 1; sano; vale "versione" "$(gira)" v0.1.2; vale "utenti" "$(utenti)" 2
P=$(c); giro; vale "scartata, non ritenta" "$ESITO $(c)" "0 $P"
echo "Migrazione che fallisce dopo una riuscita"; cp "$T/db.js" "$R/backend/db.js"; migra "'CREATE TABLE prova_uno (x)'"; migra "'QUESTO NON È SQL'"; release v0.1.5
giro; vale "esito" "$ESITO" 1; sano; vale "versione" "$(gira)" v0.1.2; vale "schema" "$(schema)" "$BASE"; vale "utenti" "$(utenti)" 2
vale "database mai toccato" "$(docker compose exec -T raptor sh -c 'ls /app/data/ | grep -c scartato-v0.1.5 || true')" 0
echo "Migrazione riuscita, poi l'avvio si rompe: torna la copia, con le scritture nuove"; utente carla
cp "$T/db.js" "$R/backend/db.js"; migra "'CREATE TABLE prova_uno (x)'"; echo 'throw new Error("rotto");' >>"$R/backend/db.js"; release v0.1.6
giro; vale "esito" "$ESITO" 1; sano; vale "versione" "$(gira)" v0.1.2; vale "schema" "$(schema)" "$BASE"; vale "utenti" "$(utenti)" 3
vale "database tolto, tenuto da parte" "$(docker compose exec -T raptor sh -c 'ls /app/data/raptor.db.scartato-v0.1.6')" /app/data/raptor.db.scartato-v0.1.6
echo "Migrazione buona"; cp "$T/db.js" "$R/backend/db.js"; migra "'CREATE TABLE prova_uno (x)'"; release v0.1.7; giro; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.7; vale "schema" "$(schema)" $((BASE + 1)); vale "utenti" "$(utenti)" 3
PRIMA=v0.1.7; cp "$R/backend/db.js" "$T/db.js"
echo "Immagine che non apre il database"; echo 'RUN rm -rf /app/node_modules/better-sqlite3/prebuilds' >>"$R/backend/Dockerfile"; release v0.1.8
giro; vale "esito" "$ESITO" 1; sano; vale "versione" "$(gira)" $PRIMA; vale "utenti" "$(utenti)" 3
cp "$T/D" "$R/backend/Dockerfile"
echo "Ritorno non riuscito: lo dice, e al giro dopo riprende"; echo 'throw new Error("rotto");' >>"$R/backend/db.js"; release v0.1.9; touch "$T/rompi"
giro; vale "esito" "$ESITO" 1; vale "non dice che è tornato" "$(grep -c 'è tornato' "$T/log")" 0
giro; vale "ripete l'errore" "$ESITO $(grep -c 'non si avvia' "$T/log")" "1 1"
rm "$T/rompi"; giro; sano; vale "versione" "$(gira)" $PRIMA; vale "niente in sospeso" "$(ls .aggiorna-in-corso 2>/dev/null)" ""
echo "Interrotto mentre la versione nuova non risponde"; cp "$T/db.js" "$R/backend/db.js"; echo 'for (;;);' >>"$R/backend/db.js"; release v0.1.10
./aggiorna.sh >"$T/log" 2>&1 & A=$!
for _ in $(seq 40); do [ "$(gira 2>/dev/null)" = v0.1.10 ] && break; sleep 1; done
sleep 2; kill -9 $A; wait $A 2>/dev/null || true; sleep 4
RAPTOR_ATTESA=6 giro; vale "esito" "$ESITO" 1; giro; sano; vale "versione" "$(gira)" $PRIMA; vale "codice" "$(git describe --tags)" $PRIMA; vale "utenti" "$(utenti)" 3
echo "Interrotto prima della build"; cp "$T/db.js" "$R/backend/db.js"; release v0.1.11; git fetch -q --tags
echo "$(git rev-parse HEAD) $((BASE + 1)) v0.1.11 v0.1.11" >.aggiorna-in-corso; git merge -q --ff-only v0.1.11
giro; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.11; vale "niente in sospeso" "$(ls .aggiorna-in-corso 2>/dev/null)" ""
echo "Interrotto tra build e avvio, con un'immagine rotta"
docker tag "$IMMAGINE:local" "$IMMAGINE:precedente"
echo "$(git rev-parse HEAD) $((BASE + 1)) v0.1.12 v0.1.12" >.aggiorna-in-corso
printf 'FROM %s\nRUN rm -rf /app/node_modules/better-sqlite3/prebuilds\n' "$IMG" | docker build -q -t "$IMMAGINE:local" - >/dev/null
release v0.1.12; giro; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.12; vale "utenti" "$(utenti)" 3
echo "Interrotto prima della build, container fermo"; release v0.1.13; docker compose stop >/dev/null 2>&1
echo "$(git rev-parse HEAD) $((BASE + 1)) v0.1.13 v0.1.13" >.aggiorna-in-corso
E2=0; ./installa.sh >"$T/log" 2>&1 || E2=$?; vale "installa.sh non scavalca" "$E2" 1
giro; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.13; vale "non scartata" "$(cat .aggiorna-scartata 2>/dev/null)" ""
echo "Interrotto dopo la migrazione, poi container tolto a mano: la versione nuova si tiene"
P=$(git rev-parse HEAD); S0=$(schema); migra "'CREATE TABLE prova_due (x)'"; release v0.1.13-1; giro; vale "schema" "$(schema)" $((S0 + 1))
echo "$P $S0 v0.1.13-1 v0.1.13-1" >.aggiorna-in-corso; docker compose down >/dev/null 2>&1; mv "$T/api" "$T/api-spenta"
giro; mv "$T/api-spenta" "$T/api"; sano; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.13-1; vale "schema" "$(schema)" $((S0 + 1)); vale "utenti" "$(utenti)" 3
vale "niente in sospeso" "$(ls .aggiorna-in-corso .aggiorna-scartata 2>/dev/null)" ""
echo "Healthcheck disattivato"; printf 'services:\n  raptor:\n    healthcheck:\n      disable: true\n' >docker-compose.override.yml
release v0.1.14; giro; vale "esito" "$ESITO" 0; vale "versione" "$(gira)" v0.1.14
[ "$errori" = 0 ] || { echo "$errori controlli non passati. Ultimo registro:"; cat "$T/log"; exit 1; }
echo "Tutto a posto."
