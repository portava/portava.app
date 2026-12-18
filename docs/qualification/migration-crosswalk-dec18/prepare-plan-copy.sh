#!/usr/bin/env bash
# Give the plan-only differ its own cluster. The original databases, especially
# the one used by the rollback rehearsal, must retain every CHECK even on error.
set -euo pipefail
# The PG* variables can send psql to another server whatever the URL says.
for v in "${!PG@}"; do unset "$v"; done
source_port=$1
case "$source_port" in 54331|54333|54334|54335) ;; *) exit 2 ;; esac
port=$((source_port + 40))
data="$RUNNER_TEMP/plan-$port"
here=$(cd "$(dirname "$0")" && pwd)
mkdir -p "$OUT/pg-schema-diff"
mkdir -m 700 "$data"
pg_basebackup -h 127.0.0.1 -p "$source_port" -U postgres -D "$data" -X stream -c fast
pg_ctl -D "$data" -l "$data/plan.log" -w start -o "-h 127.0.0.1 -p $port -k $data -c shared_preload_libraries=pg_cron -c cron.database_name=crosswalk -c cron.launch_active_jobs=off -c max_locks_per_transaction=1024"
db="postgresql://postgres@127.0.0.1:$port/crosswalk?sslmode=disable"
test "$(psql -XAt "$db" -c 'SHOW data_directory')" = "$(cd "$data" && pwd -P)"
for verb in drop add; do
  psql -X -At -v ON_ERROR_STOP=1 "$db" -v verb="$verb" -f "$here/function-checks.sql" > "$OUT/pg-schema-diff/$port-$verb.sql"
done
psql -X -q -v ON_ERROR_STOP=1 -1 "$db" -f "$OUT/pg-schema-diff/$port-drop.sql"
