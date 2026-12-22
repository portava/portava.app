#!/usr/bin/env bash
# run-arm.sh <arm> <port>: new cluster, shared history through 4043, then one replay.
# PostgreSQL's bin directory must be on PATH. Writes to $OUT/<arm>.
set -euo pipefail
# The PG* variables can send psql to another server whatever the URL says.
for v in "${!PG@}"; do unset "$v"; done
arm=$1; port=$2
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
work=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/crosswalk-$arm.XXXXXX")
initdb -U postgres -D "$work/data" --auth=trust --locale=C.UTF-8 -E UTF8 >/dev/null
pg_ctl -D "$work/data" -l "$work/pg.log" -w start -o "-h 127.0.0.1 -p $port -k $work -c shared_preload_libraries=pg_cron -c cron.database_name=crosswalk -c cron.launch_active_jobs=off -c max_locks_per_transaction=1024 -c fsync=off -c synchronous_commit=off -c full_page_writes=off" >/dev/null
export LOCAL_DB_URL="postgresql://postgres@127.0.0.1:$port/crosswalk" LOCAL_DB_TO=4044 LOCAL_DB_WORK="$work/up"
bash "$root/artifacts/api-server/scripts/local-db/up.sh"
node "$here/replay.mjs" "$arm" --pr827 "$root/pr827/artifacts/api-server/src/migrations" --out "$OUT"
