#!/usr/bin/env bash
# Only for the disposable GitHub services. pg_cron keeps its launcher connected
# even with job execution off. Keep the extension and its real registration,
# but move the launcher off the database copied by CREATE DATABASE TEMPLATE.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == true && "${PORTAVA_TEST_CLUSTER_ID:-}" =~ ^[0-9]+$ ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
container=
case "${LOCAL_DB_URL:-}" in
  postgresql://postgres:postgres@localhost:5432/portava_local)
    container=${PORTAVA_FIXTURE_CONTAINER:?missing disposable service container}
    [[ "$container" =~ ^[0-9a-f]{12,64}$ ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
    ;;
  postgresql://postgres@127.0.0.1:54329/portava_local)
    data="${RUNNER_TEMP:?}/roam-pg"
    [[ -s "$data/postmaster.pid" && "$(cat "$data/PG_VERSION")" == 16 ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
    ;;
  *) echo 'Expected the disposable CI template' >&2; exit 1 ;;
esac
admin=${LOCAL_DB_URL%/*}/postgres
sql() { psql -XAtq -v ON_ERROR_STOP=1 "$admin" -c "$1"; }
identity='SELECT system_identifier FROM pg_control_system()'
[[ "$(sql "$identity")" == "$PORTAVA_TEST_CLUSTER_ID" ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
[[ "$(sql 'SHOW cron.database_name')" == portava_local ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
[[ "$(sql 'SHOW cron.launch_active_jobs')" == off ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
sql "SELECT backend_type, count(*) FROM pg_stat_activity WHERE datname='portava_local' GROUP BY backend_type"
if [[ -n "${container:-}" ]]; then
  [[ "$(docker exec "$container" psql -XAt -U postgres -c "$identity")" == "$PORTAVA_TEST_CLUSTER_ID" ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
  docker exec "$container" psql -X -U postgres -v ON_ERROR_STOP=1 -c "ALTER SYSTEM SET cron.database_name = 'postgres'"
  docker restart "$container"
else
  pg_ctl -D "$data" -w restart -l "$RUNNER_TEMP/pg.log" -o "-h 127.0.0.1 -p 54329 -k $RUNNER_TEMP -c shared_preload_libraries=pg_cron -c cron.database_name=postgres -c cron.launch_active_jobs=off -c max_locks_per_transaction=1024"
fi
for attempt in {1..30}; do
  if pg_isready -q -d "$admin"; then break; fi
  sleep 1
done
[[ "$(sql "$identity")" == "$PORTAVA_TEST_CLUSTER_ID" ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
[[ "$(sql 'SHOW cron.database_name')" == postgres ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
[[ "$(sql 'SHOW cron.launch_active_jobs')" == off ]] || { echo "Unexpected CI fixture state at line $LINENO" >&2; exit 1; }
# Refuse an unusable template immediately instead of spending eight minutes
# retrying the same setup error in each refund case.
sql 'CREATE DATABASE portava_clone_probe TEMPLATE portava_local'
sql 'DROP DATABASE portava_clone_probe'
