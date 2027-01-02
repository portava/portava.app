#!/usr/bin/env bash
# roundtrip.sh <server url> <evidence dir> [template, default portava_local]
# From a database that never had 4385: install, refuse a repeat, roll
# back, refuse a repeat, and compare the whole schema with the one before. Leaves
# fence_before (never had it) and fence_after (has it) for the suites. Throwaway
# servers only: it creates databases and refuses a server that already has them.
# 4395 and the order of the two rollbacks: roundtrip-4395.sh.
set -euo pipefail
PG=${1:?server url}; OUT=${2:?evidence directory}; TEMPLATE=${3:-portava_local}
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
INSTALL=$ROOT/artifacts/api-server/src/migrations/4385_trail_capture_withdrawal_fence.sql
ROLLBACK=$ROOT/db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql
PREFLIGHT=$ROOT/docs/qualification/rc-capture-withdrawal/preflight.sql
case "$PG" in postgresql://postgres@127.0.0.1:*) ;; *) echo "roundtrip: only a local throwaway server" >&2; exit 2 ;; esac
mkdir -p "$OUT"
LOG=$OUT/roundtrip.log; : > "$LOG"
sql() { psql -Xq -v ON_ERROR_STOP=1 "$PG/$1" "${@:2}"; }
accepted() { sql "$1" -f "$2" >> "$LOG" 2>&1 || { echo "::error::$3 failed"; tail -5 "$LOG"; exit 1; }; echo "ok        $3" | tee -a "$LOG"; }
refused() {
  if sql "$1" -f "$2" > "$OUT/refusal.tmp" 2>&1; then echo "::error::$3 was accepted"; exit 1; fi
  grep -q "$4" "$OUT/refusal.tmp" || { echo "::error::$3: not the expected refusal"; cat "$OUT/refusal.tmp"; exit 1; }
  echo "refused   $3: $(grep -m1 -o 'ERROR.*' "$OUT/refusal.tmp")" | tee -a "$LOG"; rm "$OUT/refusal.tmp"
}
# Object ids, owners' passwords and pg_dump's own random markers are not part of the schema.
dump() { pg_dump --schema-only "$PG/$1" | grep -vE '^.(un)?restrict ' > "$2"; }

for name in fence_before fence_after fence_roundtrip; do sql postgres -c "CREATE DATABASE $name TEMPLATE $TEMPLATE"; done
sql fence_before -At -f "$PREFLIGHT" | tee "$OUT/preflight.txt"
accepted fence_after "$INSTALL" "install"
accepted fence_after "$PREFLIGHT" "installed preflight"
sql fence_roundtrip -c 'ALTER FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) RENAME TO fixture_missing'
refused fence_roundtrip "$PREFLIGHT" "missing payment owner" "PRECONDITION FAILED"
sql fence_roundtrip -c 'ALTER FUNCTION public.fixture_missing(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_internal'
# 4385 leaves this function intact. Its security mode and body must match what 4395 extends.
sql fence_roundtrip -c 'ALTER FUNCTION public.trail_fare_credit(uuid,uuid,uuid,jsonb) SECURITY INVOKER'
refused fence_roundtrip "$PREFLIGHT" "unverified refund function before 4385" "PRECONDITION FAILED (4385): public.trail_fare_credit"
sql fence_roundtrip -c 'ALTER FUNCTION public.trail_fare_credit(uuid,uuid,uuid,jsonb) SECURITY DEFINER'
accepted fence_roundtrip "$PREFLIGHT" "refund function restored before 4385"
accepted fence_roundtrip "$INSTALL" "install (round trip)"
sql fence_roundtrip -c 'REVOKE EXECUTE ON FUNCTION public.trail_fare_capture_pending(uuid,uuid,uuid,uuid) FROM service_role'
refused fence_roundtrip "$PREFLIGHT" "missing service execution grant" "wrong access"
sql fence_roundtrip -c 'GRANT EXECUTE ON FUNCTION public.trail_fare_capture_pending(uuid,uuid,uuid,uuid) TO service_role'
accepted fence_roundtrip "$PREFLIGHT" "repaired preflight"
refused  fence_roundtrip "$INSTALL" "install again" "already installed"
accepted fence_roundtrip "$ROLLBACK" "roll back"
refused  fence_roundtrip "$ROLLBACK" "roll back again" "unexpected installed definition"
accepted fence_roundtrip "$INSTALL" "install after a rollback"
accepted fence_roundtrip "$ROLLBACK" "roll back once more"
dump fence_before "$OUT/schema-before.sql"; dump fence_after "$OUT/schema-after.sql"; dump fence_roundtrip "$OUT/schema-rolled-back.sql"
diff "$OUT/schema-before.sql" "$OUT/schema-rolled-back.sql" > "$OUT/left-by-rollback.diff" || true
diff -U2 "$OUT/schema-before.sql" "$OUT/schema-after.sql" > "$OUT/installed.diff" || true
# Everything the rollback leaves: the kept column and its comment.
left=$(grep -E '^[<>]' "$OUT/left-by-rollback.diff" | grep -vE '^> *$|^> --' || true)
expected=$(printf '%s\n' ">     capture_claimed_at timestamp with time zone," \
  "> COMMENT ON COLUMN public.trail_fare_instructions.capture_claimed_at IS 'When a capture was first claimed, before the processor was asked. Never cleared. See trail_fare_capture_pending.';")
if [ "$left" != "$expected" ]; then echo "::error::the rollback leaves something else behind"; cat "$OUT/left-by-rollback.diff"; exit 1; fi
echo "same      the whole schema after a rollback, except the kept column" | tee -a "$LOG"
rm "$OUT/schema-before.sql" "$OUT/schema-after.sql" "$OUT/schema-rolled-back.sql"
