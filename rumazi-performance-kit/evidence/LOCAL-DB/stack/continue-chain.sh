#!/bin/bash
# Continue the repository's migration replay past the file that needs pg_cron,
# which this machine's PostgreSQL does not ship. Every file that fails is
# recorded with its first error; nothing is hidden. Throwaway database only.
set -uo pipefail
API=$1; URL=$2; OUT=$3; FROM=${4:-4026}
export LC_ALL=C
ORDER=$(node "$API/scripts/local-db/resolve-order.mjs" "$API/src/migrations" 2>/dev/null)
ok=0; bad=0; : > "$OUT/chain-failed.tsv"
for b in $ORDER; do
  [[ "$b" < "$FROM" ]] && continue
  if psql -X -q -v ON_ERROR_STOP=1 "$URL" -f "$API/src/migrations/$b" > "$OUT/last.out" 2>&1; then ok=$((ok+1));
  else bad=$((bad+1)); printf '%s\t%s\n' "$b" "$(grep -m1 'ERROR' "$OUT/last.out" | sed 's/^psql:[^:]*:[0-9]*: //' | cut -c1-200)" >> "$OUT/chain-failed.tsv"; fi
done
echo "continued from $FROM: applied=$ok failed=$bad"
