#!/bin/sh
# Rigenera backend/public/js/ical.js dal sorgente di ical.js (MPL-2.0).
# Uso: scripts/ical-js.sh [commit]
# Serve finché non esce una versione successiva alla 2.2.1 con le correzioni
# delle ricorrenze (C5, #109): allora si mette qui il suo tag.
set -eu
COMMIT=${1:-e6b2e61930}
OUT=$(cd "$(dirname "$0")/.." && pwd)/backend/public/js/ical.js
W=$(mktemp -d)
trap 'rm -rf "$W"' EXIT
git clone -q --filter=blob:none https://github.com/kewisch/ical.js "$W/src"
git -C "$W/src" checkout -q "$COMMIT"
mkdir "$W/b" && cd "$W/b"
npm init -y >/dev/null
npm i --silent --ignore-scripts esbuild@0.25.12
npx esbuild "$W/src/lib/ical/module.js" --bundle --minify --format=iife --global-name=lib --legal-comments=none --log-level=error --target=chrome74 --outfile="$W/lib.js"
{
  printf '%s\n' "// ical.js, commit $COMMIT, https://github.com/kewisch/ical.js - licenza MPL-2.0" \
    "// (https://mozilla.org/MPL/2.0/). File generato da scripts/ical-js.sh: non si modifica a mano." \
    "(function (root, factory) {" \
    "  const m = factory();" \
    "  if (typeof module === 'object' && module.exports) module.exports = m;" \
    "  else root.ICAL = m;" \
    "})(typeof self !== 'undefined' ? self : this, function () {"
  cat "$W/lib.js"
  printf '%s\n' "return lib.default;" "});"
} > "$OUT"
wc -c "$OUT"
