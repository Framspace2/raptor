#!/usr/bin/env bash
# Installa o aggiorna Raptor con Docker Compose.
set -euo pipefail
cd "$(dirname "$0")"
command -v docker >/dev/null || { echo "Serve Docker: https://docs.docker.com/engine/install/"; exit 1; }
docker compose version >/dev/null 2>&1 || { echo "Serve il plugin Docker Compose"; exit 1; }

if [ ! -f .env ]; then
  cp .env.example .env
  secret=$(openssl rand -hex 32 2>/dev/null || head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')
  ip=$(hostname -I 2>/dev/null | awk '{print $1}')
  read -r -p "IP del server nella LAN [${ip:-127.0.0.1}]: " in_ip
  read -r -p "Nome DNS del server (facoltativo): " in_name
  sed -i "s|^SESSION_SECRET=.*|SESSION_SECRET=${secret}|" .env
  sed -i "s|^SERVER_IP=.*|SERVER_IP=${in_ip:-${ip:-127.0.0.1}}|" .env
  sed -i "s|^SERVER_NAME=.*|SERVER_NAME=${in_name}|" .env
  echo "Creato .env"
fi
mkdir -p certs ca backups
# La versione finisce in un'etichetta dell'immagine: aggiorna.sh ci legge cosa gira davvero.
RAPTOR_VERSIONE=${RAPTOR_VERSIONE:-$(git -c safe.directory="$PWD" describe --tags --match 'v[0-9]*' HEAD 2>/dev/null || true)}
export RAPTOR_VERSIONE
if [ -n "${RAPTOR_COSTRUITA:-}" ]; then
  docker compose up -d --no-build
else
  if [ -z "${RAPTOR_DA_AGGIORNA:-}" ]; then
    # Contiene quello che serve per rimettere il database di prima: non si scavalca.
    if [ -e .aggiorna-in-corso ]; then
      echo "C'è un aggiornamento rimasto a metà: lancia prima ./aggiorna.sh, che lo completa o torna indietro." >&2
      exit 1
    fi
    rm -f .aggiorna-scartata # a mano si ritenta anche una release saltata
  fi
  docker compose up -d --build
fi

# Si leggono solo le voci che servono: .env non è uno script (BACKUP_CRON ha spazi).
leggi() { sed -n "s/^$1=//p" .env | tail -1 | sed 's/^"\(.*\)"$/\1/'; }

# Aggiornamenti automatici: ogni ora aggiorna.sh guarda se è uscita una release.
if [ -z "${RAPTOR_DA_AGGIORNA:-}" ]; then
  if [ "$(leggi AGGIORNAMENTI_AUTOMATICI)" = false ]; then
    ./aggiorna.sh --disattiva >/dev/null 2>&1 || true
  else
    ./aggiorna.sh --attiva || true
  fi
fi
host=$(leggi SERVER_NAME); host=${host:-$(leggi SERVER_IP)}
porta=$(leggi RAPTOR_HTTPS_PORT)
echo
echo "Raptor è avviato: https://${host}:${porta:-8443}"
echo "Al primo accesso crei l'account amministratore."
