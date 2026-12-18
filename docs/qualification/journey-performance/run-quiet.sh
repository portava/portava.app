#!/bin/sh
# Timing runs that need a quiet machine. Before every invocation, waits until the one-minute load
# average is below GATE (default 12) and records the wait; stops if the machine stays busy for
# MAXWAIT seconds (default 1800). Version order alternates per round.
#
#   STEPS="isolated jit trail" ROUNDS=5 MAXWAIT=14400 sh run-quiet.sh LAB 12
#
# Steps (run in the order given):
#   counts    Payer approval labels: date formatters built and toLocaleString calls per sample (counts only)
#   isolated  one journey per fresh Jest process, 4 warm-up + 8 steady samples, ROUNDS rounds
#   jit       Trips + Booking with default tiers and with optimising tiers off (--max-opt=1), 3 rounds
#   trail     Trail 64-route fixture with fixture-wait accounting, 5 rounds
#   tiers     Trips + Booking with Ignition only (--max-opt=0) and without any JIT (--jitless), 3 rounds
#   zonefmt   Payer approval, current vs the current-zonefmt variant tree, plain + probe, priming round + 5 rounds
#   label     cost per trip-time label (historical, current, variant)
set -u
LAB=$1; GATE=${2:-12}
STEPS=${STEPS:-counts isolated jit trail}
ROUNDS=${ROUNDS:-3}
MAXWAIT=${MAXWAIT:-1800}
LOG=$LAB/out/logs/quiet.log
RAW=$LAB/out/raw
mkdir -p "$LAB/out/logs/screens" "$LAB/out/logs/trail" "$LAB/out/logs/variant"
order() { if [ $(($1 % 2)) -eq 1 ]; then echo "$2 $3"; else echo "$3 $2"; fi; }
load1() { sysctl -n vm.loadavg | awk '{print $2}'; }
note() { printf '%s %s load=%s freeKB=%s\n' "$(date -u +%FT%TZ)" "$*" "$(sysctl -n vm.loadavg)" "$(df -k "$LAB" | awk 'NR==2{print $4}')" >> "$LOG"; }
gate() {
  free=$(df -k "$LAB" | awk 'NR==2{print $4}'); if [ "$free" -lt 153600 ]; then note STOPPED low-disk; exit 3; fi
  waited=0
  while [ "$(load1 | awk -v g="$GATE" '{print ($1 < g) ? 1 : 0}')" -eq 0 ]; do
    if [ $waited -ge "$MAXWAIT" ]; then note GATE-TIMEOUT after ${waited}s, stopping timing runs; exit 4; fi
    sleep 15; waited=$((waited + 15))
  done
  [ $waited -gt 0 ] && note gate-waited=${waited}s
  return 0
}

step_counts() {
  for v in historical current current-zonefmt; do
    note intl-count version=$v
    JOURNEY_COUNT_INTL=1 python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round 1 --samples 3 \
      --journeys "Payer approval" --tag-suffix=-intlcount --out "$RAW/intl-count.ndjson" --log-dir "$LAB/out/logs/variant" || note FAILED intl-count $v
  done
}

step_isolated() {
  r=1
  while [ $r -le "$ROUNDS" ]; do
    for j in Discovery "Buddy search" "Trail details" Trips Booking "Payer approval"; do for v in $(order $r historical current); do
      gate; note isolated-quiet round=$r version=$v journey="$j"
      python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 12 \
        --journeys "$j" --tag-suffix="-quiet-$(echo "$j" | tr ' ' '_')" --out "$RAW/screens-probe-isolated-quiet.ndjson" --log-dir "$LAB/out/logs/screens" || note FAILED isolated-quiet $v $r "$j"
    done; done
    r=$((r + 1))
  done
}

step_jit() {
  for r in 1 2 3; do for v in $(order $r historical current); do
    gate; note jit-default round=$r version=$v
    python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 12 \
      --journeys "Trips,Booking" --tag-suffix=-jitdefault --out "$RAW/screens-probe-jitdefault.ndjson" --log-dir "$LAB/out/logs/screens" || note FAILED jit-default $v $r
    gate; note jit-maxopt1 round=$r version=$v
    python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 12 \
      --journeys "Trips,Booking" --node-flags=--max-opt=1 --tag-suffix=-quiet-maxopt1 --out "$RAW/screens-probe-quiet-maxopt1.ndjson" --log-dir "$LAB/out/logs/screens" || note FAILED jit-maxopt1 $v $r
  done; done
}

step_trail() {
  for r in 1 2 3 4 5; do for v in $(order $r historical current); do
    gate; note trail-quiet round=$r version=$v
    rev=$(cat "$LAB/snapshots/$v/REVISION")
    ( cd "$LAB/work/$v/artifacts/api-server" && TMPDIR="$LAB/tmp/$v" SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
      NODE_ENV=test LOG_LEVEL=silent TZ=UTC taskpolicy -c utility node --import tsx/esm "$LAB/bench/profile-trail.mjs" \
      --out "$RAW/trail-quiet.ndjson" --meta "{\"version\":\"$v\",\"round\":$r,\"revision\":\"$rev\"}" --samples 8 \
      > "$LAB/out/logs/trail/trail-quiet-$v-r0$r.log" 2>&1; echo "$?" > "$LAB/out/logs/trail/trail-quiet-$v-r0$r.exit" )
  done; done
}

step_tiers() {
  for r in 1 2 3; do for v in $(order $r historical current); do
    for fl in --max-opt=0 --jitless; do
      gate; note tiers flag=$fl round=$r version=$v
      python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 12 \
        --journeys "Trips,Booking" --node-flags=$fl --tag-suffix="-quiet$(echo $fl | tr -d '=-')" --out "$RAW/screens-probe-quiet-tiers.ndjson" --log-dir "$LAB/out/logs/screens" || note FAILED tiers $fl $v $r
    done
  done; done
}

step_zonefmt() {
  for r in 0 1 2 3 4 5; do for v in $(order $r current current-zonefmt); do
    gate; note zonefmt-quiet round=$r version=$v
    python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode plain --suite frozen --round $r --samples 8 \
      --journeys "Payer approval" --tag-suffix=-zonefmt-quiet --out "$RAW/zonefmt-quiet-plain.ndjson" --log-dir "$LAB/out/logs/variant" || note FAILED zonefmt-quiet plain $v $r
    python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 8 \
      --journeys "Payer approval" --tag-suffix=-zonefmt-quiet --out "$RAW/zonefmt-quiet-probe.ndjson" --log-dir "$LAB/out/logs/variant" || note FAILED zonefmt-quiet probe $v $r
  done; done
}

step_label() {
  gate; note label
  taskpolicy -c utility node "$LAB/bench/intl-label.mjs" "$LAB" "$RAW/intl-label.ndjson" current-zonefmt >> "$LOG" 2>&1 || note FAILED label
}

note start gate=$GATE steps="$STEPS" rounds=$ROUNDS maxwait=$MAXWAIT
gate
taskpolicy -c utility node "$LAB/bench/timer-calibration.mjs" "$RAW/timer-calibration.ndjson" quiet-start >> "$LOG" 2>&1
for s in $STEPS; do
  case $s in
    counts) step_counts ;; isolated) step_isolated ;; jit) step_jit ;; trail) step_trail ;;
    tiers) step_tiers ;; zonefmt) step_zonefmt ;; label) step_label ;;
    *) note FAILED unknown step "$s" ;;
  esac
done
taskpolicy -c utility node "$LAB/bench/timer-calibration.mjs" "$RAW/timer-calibration.ndjson" quiet-end >> "$LOG" 2>&1
note done
