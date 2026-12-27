#!/usr/bin/env bash
# Aggiornamenti automatici di Raptor.
#
#   ./aggiorna.sh               se è uscita una release nuova (tag v*), la scarica e riavvia Raptor
#   ./aggiorna.sh --attiva      controlla ogni ora (timer systemd da root, se no cron)
#   ./aggiorna.sh --disattiva   toglie il controllo automatico
#
# Si passa solo da una release pubblicata su GitHub all'altra: escono dopo che i
# test sono passati, un tag spinto a mano non basta. Se la versione nuova non
# parte tornano codice, immagine e database di prima, e quella release si salta
# finché non ne esce un'altra (docs/adr/0010-aggiornamento-del-server.md).
# ./installa.sh lo attiva da solo, salvo AGGIORNAMENTI_AUTOMATICI=false in .env.
set -euo pipefail
PATH=$PATH:/usr/sbin:/sbin # il cron di root non li ha, e runuser sta lì

main() {
  cd "$(dirname "$(readlink -f "$0")")"
  DIR=$PWD
  NOME=raptor-aggiorna
  UNIT=/etc/systemd/system/$NOME
  # Da root, git gira come il proprietario della cartella: i file restano suoi.
  PROPRIETARIO=$(stat -c %U "$DIR")
  case "${1:-}" in
    --attiva) attiva ;;
    --disattiva) disattiva ;;
    "") aggiorna ;;
    *) echo "Uso: $0 [--attiva|--disattiva]" >&2; return 2 ;;
  esac
}

git() {
  if [ "$(id -u)" = 0 ] && [ "$PROPRIETARIO" != root ] && command -v runuser >/dev/null; then
    runuser -u "$PROPRIETARIO" -- git -c safe.directory="$DIR" "$@"
  else
    command git -c safe.directory="$DIR" "$@"
  fi
}

# Ultima release del server pubblicata (quelle Android non sono mai «latest»).
# Vuoto se GitHub non risponde: si riprova al giro dopo, senza ripiegare sui tag.
ultima_release() {
  local repo url
  repo=$(git remote get-url origin | sed -nE 's#^.*github\.com[:/]([^/]+/[^/]+)$#\1#p' | sed 's/\.git$//')
  [ -n "$repo" ] || { echo "origin non è un repository GitHub: aggiorna a mano." >&2; return 1; }
  url="${RAPTOR_API:-https://api.github.com}/repos/$repo/releases/latest"
  { if command -v curl >/dev/null; then curl -fsSL -m 30 "$url"; else wget -qO- -T 30 "$url"; fi; } |
    sed -nE 's/.*"tag_name": *"(v[0-9][0-9A-Za-z.-]*)".*/\1/p' | head -1
}
# Il container di Raptor, senza quelli lasciati da «docker compose run».
contenitore() {
  local id
  for id in $(docker compose ps -aq raptor 2>/dev/null || true); do
    [ "$(docker inspect -f '{{index .Config.Labels "com.docker.compose.oneoff"}}' "$id" 2>/dev/null)" = True ] || { echo "$id"; return 0; }
  done
}
ispeziona() { docker inspect -f "$1" "$(contenitore)" 2>/dev/null || true; }
in_esecuzione() { ispeziona '{{index .Config.Labels "org.opencontainers.image.version"}}'; }
# Node sul volume dei dati, con l'immagine raptor:local, anche a container fermo.
sul_volume() { docker compose run --rm --no-deps -T --entrypoint node raptor -e "const fs = require('fs'), D = require('better-sqlite3'), F = process.env.DB_PATH; $1"; }
schema() { sul_volume "const d = new D(F, { readonly: true }); console.log('schema=' + d.pragma('user_version', { simple: true }))" 2>/dev/null | sed -n 's/^schema=//p'; }
# Scrive $2 nel file $1, che resta del proprietario della cartella.
scrivi() { rm -f "$1" && printf '%s\n' "$2" >"$1" && del_proprietario "$1"; }
del_proprietario() { [ "$(id -u)" != 0 ] || chown -h "$PROPRIETARIO" "$1"; }

# Aspetta che Raptor risponda. Una migrazione lunga non è un guasto: si smette
# prima solo se il container continua a ripartire, o se per cinque controlli di
# fila è fermo o non si vede (uno solo può essere Docker che si riavvia).
in_salute() {
  local fine=$((SECONDS + ${RAPTOR_ATTESA:-900})) vuoti=0
  while [ "$SECONDS" -lt "$fine" ]; do
    case "$(ispeziona '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}senza{{end}} {{.RestartCount}}')" in
      "running healthy "*) return 0 ;;
      *" "[3-9] | *" "[1-9][0-9]*) return 1 ;;
      "" | exited* | dead*) vuoti=$((vuoti + 1)); [ "$vuoti" -lt 5 ] || return 1 ;;
      "running senza "*) # healthcheck tolto da chi gestisce il server
        vuoti=0
        docker compose exec -T raptor wget -qO- http://127.0.0.1:3000/healthz >/dev/null 2>&1 && return 0 ;;
      *) vuoti=0 ;;
    esac
    sleep 3
  done
  return 1
}

fermo() { echo "$1: Raptor può restare fermo, serve un controllo a mano (anche lo spazio libero). Riprovo al prossimo giro, o subito con ./aggiorna.sh." >&2; return 1; }

# Torna a com'era: $1 commit, $2 schema del DB, $3 release da saltare.
# Chi la chiama la usa in una condizione, dove «set -e» non vale: ogni passo si
# controlla qui. $IN_CORSO si toglie solo alla fine, così un giro dopo riprende.
torna_indietro() {
  local ora
  echo "$3 non parte: torno alla versione di prima." >&2
  scrivi "$SCARTATA" "$3" || { fermo "Non riesco a scrivere $SCARTATA"; return 1; }
  docker compose logs --tail 30 raptor >&2 || true
  docker compose stop raptor || { fermo "Il container non si ferma"; return 1; }
  # Prima codice e immagine: quella nuova può non saper nemmeno aprire il database.
  git reset -q --keep "$1" || { fermo "Il codice non torna a $1"; return 1; }
  docker tag raptor:precedente raptor:local || { fermo "Manca l'immagine di prima"; return 1; }
  ora=$(schema)
  [ -n "$ora" ] || { fermo "Non riesco a leggere il database"; return 1; }
  # Il DB si tocca solo se lo schema è cambiato in questo tentativo: allora la
  # copia dello schema di partenza l'ha appena fatta il server (db.js). Quello
  # che si toglie resta accanto: può contenere scritture arrivate nel frattempo.
  if [ "$ora" != "$2" ]; then
    echo "Rimetto la copia del database allo schema $2; quello di $3 resta nel volume come raptor.db.scartato-$3." >&2
    sul_volume "
      const da = F + '.schema-$2', via = F + '.scartato-$3', tmp = F + '.torna';
      const d = new D(F); d.pragma('wal_checkpoint(TRUNCATE)'); d.close();
      fs.copyFileSync(da, tmp);
      const c = new D(tmp, { readonly: true }), ok = c.pragma('integrity_check', { simple: true }); c.close();
      if (ok !== 'ok') throw new Error('copia non integra: ' + ok);
      const h = fs.openSync(tmp, 'r+'); fs.fsyncSync(h); fs.closeSync(h);
      fs.rmSync(via, { force: true });
      try { fs.linkSync(F, via); } catch { fs.copyFileSync(F, via); }
      for (const x of ['-wal', '-shm']) fs.rmSync(F + x, { force: true });
      fs.renameSync(tmp, F);" || { fermo "Copia del database non rimessa"; return 1; }
  fi
  docker compose up -d --no-build || { fermo "La versione di prima non si avvia"; return 1; }
  in_salute || { fermo "La versione di prima non risponde"; return 1; }
  rm -f "$IN_CORSO"
  echo "Raptor è tornato alla versione di prima; $3 non si ritenta." >&2
}

# Un giro interrotto a metà (riavvio del server, processo ucciso) o un ritorno
# indietro non riuscito: si finisce quello prima di guardare le release.
riprendi() {
  local prima schema_prima versione ultima ora
  read -r prima schema_prima versione ultima <"$IN_CORSO" || true
  [ -n "$ultima" ] || { rm -f "$IN_CORSO"; return 0; }
  echo "Riprendo l'aggiornamento a $versione rimasto a metà."
  if [ "$(cat "$SCARTATA" 2>/dev/null || true)" != "$ultima" ]; then
    # Il container può essere stato tolto o rifatto a mano: se lo schema del
    # database è cambiato, la versione nuova era partita lo stesso.
    ora=$(schema) || true
    if [ "$(in_esecuzione)" != "$versione" ] && [ "${ora:-$schema_prima}" = "$schema_prima" ]; then
      # La versione nuova non è mai partita: tutto come prima e si ricomincia.
      git reset -q --keep "$prima"
      docker tag raptor:precedente raptor:local
      rm -f "$IN_CORSO"
      return 0
    fi
    # Era partita: se risponde, anche riavviandola, va tenuta.
    if docker compose up -d --no-build && in_salute; then
      rm -f "$IN_CORSO"
      return 0
    fi
  fi
  torna_indietro "$prima" "$schema_prima" "$ultima" || true
  return 1
}

aggiorna() {
  local ultima prima versione schema_prima immagine
  SCARTATA=$DIR/.aggiorna-scartata
  IN_CORSO=$DIR/.aggiorna-in-corso
  [ ! -L "$DIR/.aggiorna.lock" ] || { echo ".aggiorna.lock è un collegamento: toglilo." >&2; return 1; }
  exec 9>>"$DIR/.aggiorna.lock"
  del_proprietario "$DIR/.aggiorna.lock"
  flock -n 9 || { echo "Aggiornamento già in corso"; return 0; }
  if [ -e "$IN_CORSO" ]; then riprendi; fi
  ultima=$(ultima_release) || true
  [ -n "$ultima" ] || { echo "Nessuna release letta da GitHub: riprovo al prossimo giro." >&2; return 0; }
  [ "$(cat "$SCARTATA" 2>/dev/null || true)" != "$ultima" ] || return 0
  git fetch -q --tags --force origin
  git rev-parse -q --verify "refs/tags/$ultima" >/dev/null || { echo "Manca il tag $ultima" >&2; return 1; }
  if git merge-base --is-ancestor "$ultima" HEAD; then
    # Il codice c'è: è anche quello che gira? Senza etichetta (immagini vecchie)
    # si ricostruisce una volta. Senza container è spento apposta.
    [ -n "$(contenitore)" ] || return 0
    versione=$(git describe --tags --match 'v[0-9]*' HEAD)
    [ "$(in_esecuzione)" != "$versione" ] || return 0
  else
    versione=$ultima
  fi
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    echo "Ci sono modifiche locali ai file di Raptor: aggiornamento a $ultima saltato." >&2
    return 1
  fi
  echo "$(date '+%F %T') Aggiorno Raptor a $versione"
  immagine=$(ispeziona '{{.Image}}')
  docker tag "${immagine:-raptor:local}" raptor:precedente || { echo "Manca l'immagine di Raptor: lancia ./installa.sh." >&2; return 1; }
  docker tag raptor:precedente raptor:local # può essere rimasta una build mai avviata
  schema_prima=$(schema) || true
  [ -n "$schema_prima" ] || { echo "Non riesco a leggere il database: aggiornamento saltato." >&2; return 1; }
  prima=$(git rev-parse HEAD)
  scrivi "$IN_CORSO" "$prima $schema_prima $versione $ultima"
  if ! git merge -q --ff-only "$ultima"; then
    rm -f "$IN_CORSO"
    echo "La cartella non segue main di GitHub: aggiorna a mano (git pull e ./installa.sh)." >&2
    return 1
  fi
  export RAPTOR_VERSIONE=$versione
  # Fin qui gira ancora la versione di prima: se la build fallisce si ritenta.
  docker pull -q "$(sed -n 's/^FROM //p' backend/Dockerfile | head -1)" >/dev/null 2>&1 || true # le correzioni di Node e Alpine
  if ! docker compose build; then
    git reset -q --keep "$prima"
    rm -f "$IN_CORSO"
    echo "Build di $versione non riuscita: riprovo al prossimo giro." >&2
    return 1
  fi
  if ! RAPTOR_DA_AGGIORNA=1 RAPTOR_COSTRUITA=1 ./installa.sh || ! in_salute; then
    torna_indietro "$prima" "$schema_prima" "$ultima" || true
    return 1
  fi
  rm -f "$SCARTATA" "$IN_CORSO"
  echo "Raptor $versione è avviato."
}

attiva() {
  if [ "$(id -u)" = 0 ] && [ -d /run/systemd/system ]; then
    cat >"$UNIT.service" <<EOF
[Unit]
Description=Raptor: aggiornamento all'ultima release
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
ExecStart="$DIR/aggiorna.sh"
EOF
    cat >"$UNIT.timer" <<EOF
[Unit]
Description=Raptor: controllo delle release ogni ora

[Timer]
OnCalendar=hourly
RandomizedDelaySec=10min
Persistent=true

[Install]
WantedBy=timers.target
EOF
    systemctl daemon-reload
    systemctl enable --now "$NOME.timer" >/dev/null 2>&1
    echo "Aggiornamenti automatici attivi: ogni ora (journalctl -u $NOME)."
  elif command -v crontab >/dev/null; then
    if ! crontab -l 2>/dev/null | grep -q "# $NOME\$"; then
      { crontab -l 2>/dev/null || true; echo "$((RANDOM % 60)) * * * * \"$DIR/aggiorna.sh\" >>\"$DIR/aggiorna.log\" 2>&1 # $NOME"; } | crontab -
    fi
    echo "Aggiornamenti automatici attivi: ogni ora (log in aggiorna.log)."
  else
    echo "Aggiornamenti automatici non attivati: serve cron, oppure: sudo ./aggiorna.sh --attiva" >&2
    return 1
  fi
}

disattiva() {
  if [ -f "$UNIT.timer" ]; then
    systemctl disable --now "$NOME.timer" >/dev/null 2>&1 || true
    rm -f "$UNIT.timer" "$UNIT.service"
    systemctl daemon-reload
  fi
  if command -v crontab >/dev/null && crontab -l 2>/dev/null | grep -q "# $NOME\$"; then
    { crontab -l | grep -v "# $NOME\$" || true; } | crontab -
  fi
  echo "Aggiornamenti automatici disattivati."
}

main "$@"
exit
