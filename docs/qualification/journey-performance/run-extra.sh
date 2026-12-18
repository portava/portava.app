#!/bin/sh
# Remaining measurements, strictly sequential, alternating version order per round.
set -u
LAB=$1
LOG=$LAB/out/logs/extra.log
mkdir -p "$LAB/out/raw" "$LAB/out/logs/screens" "$LAB/out/logs/cases" "$LAB/out/logs/trail"
order() { if [ $(($1 % 2)) -eq 1 ]; then echo "historical current"; else echo "current historical"; fi; }
note() { printf '%s %s load=%s\n' "$(date -u +%FT%TZ)" "$*" "$(sysctl -n vm.loadavg)" >> "$LOG"; }

# 1. Trail 64-route visibility fixture (+63/65/128/129 page boundaries), fresh process per round
for r in 1 2 3 4 5; do for v in $(order $r); do
  note trail round=$r version=$v
  rev=$(cat "$LAB/snapshots/$v/REVISION")
  ( cd "$LAB/work/$v/artifacts/api-server" && TMPDIR="$LAB/tmp/$v" SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy \
    NODE_ENV=test LOG_LEVEL=silent TZ=UTC taskpolicy -c utility node --import tsx/esm "$LAB/bench/profile-trail.mjs" \
    --out "$LAB/out/raw/trail.ndjson" --meta "{\"version\":\"$v\",\"round\":$r,\"revision\":\"$rev\"}" --samples 8 \
    > "$LAB/out/logs/trail/trail-$v-r0$r.log" 2>&1; echo "$?" > "$LAB/out/logs/trail/trail-$v-r0$r.exit" )
done; done

# 2. Extra fixtures: badges + ten-result Buddy list (plain), Discovery cold/warm + paging and the two delayed controls (probe)
for r in 1 2 3; do for v in $(order $r); do
  note cases round=$r version=$v
  python3 "$LAB/bench/run_cases.py" --lab "$LAB" --version $v --group plain --round $r --samples 14 --out "$LAB/out/raw/cases-plain.ndjson" --log-dir "$LAB/out/logs/cases" || note FAILED cases plain $v $r
  python3 "$LAB/bench/run_cases.py" --lab "$LAB" --version $v --group probe --round $r --samples 11 --out "$LAB/out/raw/cases-probe.ndjson" --log-dir "$LAB/out/logs/cases" || note FAILED cases probe $v $r
done; done

# 3. One journey per fresh Jest process: true first-render cost and the JIT warm-up curve (4 warm-up + 8 steady)
for r in 1 2 3 4 5; do for j in Discovery "Buddy search" "Trail details" Trips Booking "Payer approval"; do for v in $(order $r); do
  note isolated round=$r version=$v journey="$j"
  python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 12 \
    --journeys "$j" --tag-suffix="-$(echo "$j" | tr ' ' '_')" --out "$LAB/out/raw/screens-probe-isolated.ndjson" --log-dir "$LAB/out/logs/screens" || note FAILED isolated $v $r "$j"
done; done; done

# 4. JIT control: optimising tiers off (ignition + sparkplug only). If the early-sample slowness is JIT warm-up it persists here.
for r in 1 2; do for v in $(order $r); do
  note noopt round=$r version=$v
  python3 "$LAB/bench/profile_screens.py" --lab "$LAB" --version $v --mode probe --suite frozen --round $r --samples 12 \
    --journeys "Trips,Booking" --node-flags=--max-opt=1 --tag-suffix=-maxopt1 --out "$LAB/out/raw/screens-probe-maxopt1.ndjson" --log-dir "$LAB/out/logs/screens" || note FAILED noopt $v $r
done; done
note done
