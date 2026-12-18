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
# The release copy also serves as a template. Keep the disabled cron
# launcher off that database so PostgreSQL can clone it for the event checks.
cron_db=crosswalk
if [ "$source_port" = 54331 ]; then cron_db=postgres; fi
pg_ctl -D "$data" -l "$data/plan.log" -w start -o "-h 127.0.0.1 -p $port -k $data -c shared_preload_libraries=pg_cron -c cron.database_name=$cron_db -c cron.launch_active_jobs=off -c max_locks_per_transaction=1024" || {
  echo "::error::the copy of $source_port did not start: $(tail -n 5 "$data/plan.log" | tr '\n' ' ')"; df -h "$data"; exit 1
}
db="postgresql://postgres@127.0.0.1:$port/crosswalk?sslmode=disable"
test "$(psql -XAt "$db" -c 'SHOW data_directory')" = "$(cd "$data" && pwd -P)"
if [ "$source_port" = 54331 ]; then
  LOCAL_DB_URL="${db%%\?*}" node "$here/event-roundtrip.mjs"
fi
for verb in drop add; do
  psql -X -At -v ON_ERROR_STOP=1 "$db" -v verb="$verb" -f "$here/function-checks.sql" > "$OUT/pg-schema-diff/$port-$verb.sql"
done
psql -X -q -v ON_ERROR_STOP=1 -1 "$db" -f "$OUT/pg-schema-diff/$port-drop.sql"
