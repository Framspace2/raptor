#!/bin/sh
set -e

# Certificato HTTPS: se in ./certs ci sono già server.crt e server.key (ad
# esempio della CA aziendale) si usano quelli, altrimenti self-signed.
CERTS=${CERTS:-/app/certs}
mkdir -p "$CERTS"
if [ -f "$CERTS/server.crt" ] && [ ! -f "$CERTS/server.key" ]; then
  # Può essere quello dell'azienda, con la chiave dimenticata: non si sovrascrive.
  echo "ERRORE: in ./certs c'è server.crt ma manca server.key. Aggiungi la chiave, oppure togli server.crt per crearne uno self-signed." >&2
  exit 1
fi
if [ ! -f "$CERTS/server.crt" ]; then
  if [ -f "$CERTS/server.key" ]; then
    echo "ERRORE: in ./certs c'è server.key ma manca server.crt. Aggiungi il certificato, oppure togli server.key per crearne uno self-signed." >&2
    exit 1
  fi
  # In SERVER_IP può esserci un nome: nel certificato va scritto come DNS.
  case "${SERVER_IP:=127.0.0.1}" in
    *:*) SAN="IP:$SERVER_IP" ;;
    *[!0-9.]*) SAN="DNS:$SERVER_IP" ;;
    *) SAN="IP:$SERVER_IP" ;;
  esac
  SAN="$SAN,DNS:localhost"
  [ -n "$SERVER_NAME" ] && SAN="DNS:${SERVER_NAME},${SAN}"
  echo "Genero un certificato self-signed per ${SAN}"
  # A parte e poi al suo posto: un avvio interrotto non lascia un file a metà.
  if ! ERRORE=$(openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
    -keyout "$CERTS/.server.key" -out "$CERTS/.server.crt" \
    -subj "/CN=${SERVER_NAME:-raptor}/O=Raptor" -addext "subjectAltName=${SAN}" 2>&1); then
    rm -f "$CERTS/.server.key" "$CERTS/.server.crt"
    echo "ERRORE: certificato non creato. Controlla SERVER_IP e SERVER_NAME in .env." >&2
    echo "$ERRORE" >&2
    exit 1
  fi
  mv "$CERTS/.server.key" "$CERTS/server.key"
  mv "$CERTS/.server.crt" "$CERTS/server.crt"
fi

# CA aggiuntive (es. provider SSO con certificato interno) da ./ca
if [ -z "$NODE_EXTRA_CA_CERTS" ] && ls /app/ca/*.crt /app/ca/*.pem >/dev/null 2>&1; then
  cat /app/ca/*.crt /app/ca/*.pem 2>/dev/null > /tmp/extra-ca.pem
  export NODE_EXTRA_CA_CERTS=/tmp/extra-ca.pem
fi

# Server e backup girano come «node», non come root (#190). I volumi di
# un'installazione precedente sono di root: si passano a node qui. Se la cartella
# non lo permette (per esempio un disco di rete) si resta root, avvisando:
# meglio che un server fermo o un backup che non si scrive.
mkdir -p /app/data /app/backups
CHI=$(id -un)
if [ "$(id -u)" = 0 ]; then
  find /app/data ! -user node -exec chown -h node:node {} + 2>/dev/null || true
  # La cartella dei backup può contenere altro (un NAS): solo i file di Raptor.
  su-exec node test -w /app/backups || chown node:node /app/backups 2>/dev/null || true
  for f in /app/backups/raptor-*.db /app/backups/backup.log /app/backups/attachments; do
    [ ! -e "$f" ] || find "$f" ! -user node -exec chown -h node:node {} + 2>/dev/null || true
  done
  # La chiave può essere quella dell'azienda, leggibile solo da root: sull'host
  # resta com'è, node ne usa una copia privata dentro il container.
  if [ -z "$CERT_PATH$KEY_PATH" ] && ! { su-exec node test -r /app/certs/server.crt && su-exec node test -r /app/certs/server.key; }; then
    # Senza il permesso di cambiare proprietario (cap_drop) la copia non riesce: si resta root.
    if install -d -o node -g node -m 700 /run/raptor 2>/dev/null \
      && install -o node -g node -m 600 /app/certs/server.crt /app/certs/server.key /run/raptor/ 2>/dev/null; then
      export CERT_PATH=/run/raptor/server.crt KEY_PATH=/run/raptor/server.key
    fi
  fi
  puo() { su-exec node test "$1" "$2"; }
  if puo -w /app/data && puo -w /app/backups && puo -r "${CERT_PATH:-/app/certs/server.crt}" && puo -r "${KEY_PATH:-/app/certs/server.key}" \
    && puo -w "$(dirname "$DB_PATH")" && { [ ! -e "$DB_PATH" ] || puo -w "$DB_PATH"; }; then
    CHI=node
  else
    echo "ATTENZIONE: dati, backup o certificato non accessibili all'utente node (uid $(id -u node)): Raptor gira come root." >&2
  fi
fi

# Backup del DB ogni notte (crond non passa l'ambiente: va nella riga)
BACKUP_CRON="${BACKUP_CRON:-0 2 * * *}"
if [ "$(id -u)" = 0 ]; then
  rm -f /var/spool/cron/crontabs/root /var/spool/cron/crontabs/node
  echo "$BACKUP_CRON DB_PATH=${DB_PATH} BACKUP_DIR=/app/backups BACKUP_KEEP=${BACKUP_KEEP:-30} node /app/backup.js >> /app/backups/backup.log 2>&1" | crontab -u "$CHI" -
  crond -b 2>/dev/null || true
fi

[ "$CHI" != node ] || [ "$(id -u)" != 0 ] || { export HOME=/home/node; exec su-exec node node "$@" server.js; }
exec node "$@" server.js
