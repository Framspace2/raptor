#!/bin/sh
# Rigenera le schermate della guida e del mockup, poi la guida stessa.
# Servono: node con le dipendenze di backend/, Playwright con Chromium,
# python3 con Pillow. CANALE=chrome usa il Chrome del sistema.
#   sh docs/screenshots/make.sh
set -e
HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/../.." && pwd)
WORK=$(mktemp -d)
PORT=3300
export LANG=it_IT.UTF-8 LANGUAGE=it   # date e ore in italiano nei campi del browser

( cd "$ROOT/backend" && DB_PATH="$WORK/data/raptor.db" CERT_PATH=/nessuno KEY_PATH=/nessuno PORT=$PORT TZ=Europe/Rome \
  SESSION_SECRET=schermate-della-guida-0123456789 BACKUP_DIR="$WORK/backups" node server.js > "$WORK/server.log" 2>&1 ) & SPID=$!
trap 'kill $SPID 2>/dev/null; pkill -P $SPID 2>/dev/null; rm -rf "$WORK"' EXIT
sleep 2

BASE="http://localhost:$PORT" node "$HERE/dati.js" > "$WORK/ids.json"
WORK="$WORK" BASE="http://localhost:$PORT" node "$HERE/schermate.js"
python3 "$HERE/converti.py" "$WORK"
python3 "$ROOT/docs/make-guide.py"
