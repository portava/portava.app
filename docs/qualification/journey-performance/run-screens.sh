#!/bin/sh
# Alternating six-journey schedule. Round 0 primes caches and is excluded from statistics (raw kept).
# usage: run-screens.sh LAB MODE SUITE FIRST_ROUND LAST_ROUND [SAMPLES]
set -u
LAB=$1; MODE=$2; SUITE=$3; FIRST=$4; LAST=$5; SAMPLES=${6:-8}
OUT=$LAB/out/raw/screens-$MODE-$SUITE.ndjson
mkdir -p "$LAB/out/raw" "$LAB/out/logs/screens"
for r in $(seq "$FIRST" "$LAST"); do
  if [ $((r % 2)) -eq 1 ]; then order="historical current"; else order="current historical"; fi
  for v in $order; do
    printf '%s round=%s version=%s mode=%s suite=%s load=%s\n' "$(date -u +%FT%TZ)" "$r" "$v" "$MODE" "$SUITE" "$(sysctl -n vm.loadavg)" >> "$LAB/out/logs/screens/schedule.log"
    python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version "$v" --mode "$MODE" --suite "$SUITE" \
      --round "$r" --samples "$SAMPLES" --out "$OUT" --log-dir "$LAB/out/logs/screens" || echo "FAILED $v $r" >> "$LAB/out/logs/screens/schedule.log"
  done
done
echo "done $MODE $SUITE $FIRST-$LAST" >> "$LAB/out/logs/screens/schedule.log"
