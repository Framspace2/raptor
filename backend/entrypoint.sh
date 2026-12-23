#!/bin/sh
set -e

# Certificato HTTPS: se in ./certs ci sono già server.crt e server.key (ad
# esempio della CA aziendale) si usano quelli, altrimenti self-signed.
mkdir -p /app/certs
if [ ! -f /app/certs/server.crt ] || [ ! -f /app/certs/server.key ]; then
  SAN="IP:${SERVER_IP:-127.0.0.1},DNS:localhost"
  [ -n "$SERVER_NAME" ] && SAN="DNS:${SERVER_NAME},${SAN}"
  echo "Genero un certificato self-signed per ${SAN}"
  openssl req -x509 -nodes -days 3650 -newkey rsa:2048 \
    -keyout /app/certs/server.key -out /app/certs/server.crt \
    -subj "/CN=${SERVER_NAME:-raptor}/O=Raptor" -addext "subjectAltName=${SAN}" 2>/dev/null
fi

# CA aggiuntive (es. provider SSO con certificato interno) da ./ca
if [ -z "$NODE_EXTRA_CA_CERTS" ] && ls /app/ca/*.crt /app/ca/*.pem >/dev/null 2>&1; then
  cat /app/ca/*.crt /app/ca/*.pem 2>/dev/null > /tmp/extra-ca.pem
  export NODE_EXTRA_CA_CERTS=/tmp/extra-ca.pem
fi

# Backup del DB ogni notte (crond non passa l'ambiente: va nella riga)
BACKUP_CRON="${BACKUP_CRON:-0 2 * * *}"
mkdir -p /app/backups
echo "$BACKUP_CRON DB_PATH=${DB_PATH} BACKUP_DIR=/app/backups BACKUP_KEEP=${BACKUP_KEEP:-30} node /app/backup.js >> /app/backups/backup.log 2>&1" | crontab -
crond -b 2>/dev/null || true

exec node "$@" server.js
