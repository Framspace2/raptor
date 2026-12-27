#!/usr/bin/env bash
# Prepara una release: versione, tag e note.
# Uso: prossima-versione.sh <prefisso tag> <versione base> <percorsi...>
#
# Con VERSIONE impostata (avvio manuale o tag spinto) usa quella, ma si ferma se
# il tag non c'è ancora e l'ultima release è già più avanti. Altrimenti:
# la minore successiva se tra le modifiche c'è un «feat» o un «!»
# (1.1.4 → 1.2.0), se no la patch (1.1.4 → 1.1.5). La versione base vince se è
# più alta: si alza a mano solo per una maggiore o per un numero preciso.
# In automatico non pubblica se dall'ultima release non è cambiato niente
# nei percorsi, o se l'ultima release contiene già questo commit (job vecchio
# rilanciato dopo che main è andato avanti).
# Le note sono docs/note-di-versione/<tag>.md se c'è, se no i titoli delle
# modifiche ai percorsi, divisi per tipo («tipo(area): …»; quelli senza tipo
# vanno in «Altre modifiche»), seguiti da NOTE_EXTRA.
# Scrive V, TAG e PUBBLICA (si/no) in $GITHUB_ENV, le note in $RUNNER_TEMP/note.md.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
pre="$1"; base="$2"; shift 2
git fetch -q --tags --force origin

# Solo x.y.z: un tag scritto in un altro modo non deve decidere la versione dopo.
ultimo() { git tag -l "$pre[0-9]*" --sort=-v:refname | grep -xE "$pre[0-9]+\.[0-9]+\.[0-9]+" | grep -vxF "${1:-}" | head -1 || true; }

# Divide per tipo le modifiche ai percorsi uscite dopo $prec. Di un merge conta
# il titolo della PR, cioè la prima riga del corpo.
incompatibili=''; novita=''; correzioni=''; altre=''
leggi_modifiche() {
  local h t n limite=()
  [ -n "$prec" ] || limite=(-n 40)
  while read -r h; do
    t=$(git log -1 --format=%s "$h"); n=''
    if [ "$(git rev-list --parents -n1 "$h" | wc -w)" -gt 2 ]; then
      n=$(grep -oE '#[0-9]+' <<<"$t" | head -1 || true)
      t=$(git log -1 --format=%b "$h" | awk 'NF && !f { print; f = 1 }')
      t="${t:-$(git log -1 --format=%s "$h")}"
    fi
    n="- $t${n:+ ($n)}"$'\n'
    if [[ $t =~ ^[a-z]+(\([^\)]*\))?!:\  ]]; then incompatibili+=$n
    elif [[ $t =~ ^feat(\([^\)]*\))?:\  ]]; then novita+=$n
    elif [[ $t =~ ^fix(\([^\)]*\))?:\  ]]; then correzioni+=$n
    else altre+=$n; fi
  done < <(git log --first-parent "${limite[@]}" --format=%H "${prec:+$prec..}HEAD" -- "$@")
}

pubblica=si
if [ -n "${VERSIONE:-}" ]; then
  V="${VERSIONE#"$pre"}"; tag="$pre$V"
  if [[ ! $V =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
    echo "::error::Versione «$V» non valida: servono tre numeri, per esempio 1.2.0"; exit 1
  fi
  if git rev-parse -q --verify "refs/tags/$tag" >/dev/null &&
     [ "$(git rev-list -n1 "$tag")" != "$(git rev-parse HEAD)" ]; then
    echo "::error::Il tag $tag esiste già su un altro commit"; exit 1
  fi
  prec=$(ultimo "$tag")
  # Con il tag già su questo commit è il rilancio della stessa release.
  if [ -n "$prec" ] && ! git rev-parse -q --verify "refs/tags/$tag" >/dev/null &&
     [ "$(git rev-list -n1 "$prec")" != "$(git rev-parse HEAD)" ] && git merge-base --is-ancestor HEAD "$prec"; then
    echo "::error::Questo commit è già in $prec: $tag pubblicherebbe codice più vecchio. Non rilanciare questo job: avvia di nuovo il workflow da main con la versione $V."; exit 1
  fi
  leggi_modifiche "$@"
else
  prec=$(ultimo)
  leggi_modifiche "$@"
  V="$base"
  if [ -n "$prec" ]; then
    IFS=. read -r a b c <<<"${prec#"$pre"}"
    if [ -n "$incompatibili$novita" ]; then V="$a.$((b + 1)).0"; else V="$a.$b.$((${c:-0} + 1))"; fi
    V=$(printf '%s\n%s\n' "$base" "$V" | sort -V | tail -1)
  fi
  tag="$pre$V"
  if [ -n "$prec" ] && git diff --quiet "$prec" HEAD -- "$@"; then
    pubblica=no
    echo "Nessuna modifica da $prec: niente release."
  elif [ -n "$prec" ] && git merge-base --is-ancestor HEAD "$prec"; then
    pubblica=no
    echo "Questo commit è già in $prec: niente release."
  fi
fi

note="${RUNNER_TEMP:-/tmp}/note.md"
sezione() { if [ -n "$2" ]; then printf '\n### %s\n%s' "$1" "$2"; fi; }
if [ -f "docs/note-di-versione/$tag.md" ]; then
  cp "docs/note-di-versione/$tag.md" "$note"
else
  {
    echo "## Cosa cambia"
    sezione "Modifiche incompatibili" "$incompatibili"
    sezione "Novità" "$novita"
    sezione "Correzioni" "$correzioni"
    sezione "Altre modifiche" "$altre"
    if [ -n "${NOTE_EXTRA:-}" ]; then printf '\n%s\n' "$NOTE_EXTRA"; fi
    if [ -n "$prec" ] && [ -n "${GITHUB_REPOSITORY:-}" ]; then
      printf '\n**Elenco completo**: https://github.com/%s/compare/%s...%s\n' "$GITHUB_REPOSITORY" "$prec" "$tag"
    fi
  } >"$note"
fi

echo "Versione $V (tag $tag, precedente ${prec:-nessuno}, pubblica: $pubblica)"
cat "$note"
{ echo "V=$V"; echo "TAG=$tag"; echo "PUBBLICA=$pubblica"; } >>"${GITHUB_ENV:-/dev/null}"
