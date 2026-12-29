#!/bin/bash
# Isolated dispatcher test. Run with PostgreSQL 17 binaries on PATH.
set -euo pipefail
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
base=$(cd "$(dirname "$0")" && pwd)
migration="${1:-$base/../qualification/app-links/4468_coalesce_canonical_discovery_ticks.sql}"
tmp=$(mktemp -d /tmp/rumazi-ticks.XXXXXXXX)
export PGHOST="$tmp" PGPORT=57183 PGDATABASE=postgres PGUSER="$(id -un)"
initdb -D "$tmp/data" --encoding=UTF8 --locale=C --auth-local=trust --auth-host=reject > "$tmp/init.log"
cleanup() {
  if pg_ctl -D "$tmp/data" -w stop -m fast >/dev/null; then
    case "$tmp" in /tmp/rumazi-ticks.????????) find "$tmp" -depth -delete;; esac
  fi
}
pg_ctl -D "$tmp/data" -o "-h '' -k $tmp -p 57183 -c shared_buffers=16MB -c max_connections=10" -l "$tmp/log" -w start >/dev/null
trap cleanup EXIT
db() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
test "$(db -c 'SHOW data_directory')" = "$(cd "$tmp/data" && pwd -P)" || test "$(db -c 'SHOW data_directory')" = "$tmp/data"
db <<'SQL'
CREATE ROLE service_role;
CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE TABLE public.feature_flags(flag text PRIMARY KEY, enabled boolean);
INSERT INTO public.feature_flags VALUES
 ('discovery_trend_canonical_place_context_enabled',true),
 ('discovery_trend_normalised_enabled',true),
 ('discovery_trend_post_convergence_enabled',true);
CREATE TABLE public.memories(id integer);
CREATE TABLE public.protected_zones(active boolean);
CREATE TABLE public.place_momentum(computed_at timestamptz, model_version text, feature_version text, source_surface text);
CREATE FUNCTION public.rebuild_place_momentum(timestamptz) RETURNS integer LANGUAGE sql AS $$SELECT -1$$;
CREATE FUNCTION public.rebuild_place_momentum_v2_canonical(timestamptz) RETURNS integer LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO public.place_momentum VALUES ($1,'discovery-trend-state-v2','discovery-exposure-activity-v3+post-after-visit-v1','discovery');
  RETURN 1;
END $$;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
GRANT INSERT ON public.place_momentum TO service_role;
SQL
db --single-transaction -f "$migration"
db --single-transaction -f "$migration"
test "$(db -c "SELECT has_function_privilege('anon','public.rebuild_place_momentum_canonical(timestamptz)','EXECUTE'),has_function_privilege('authenticated','public.rebuild_place_momentum_canonical(timestamptz)','EXECUTE')")" = 'f|f'
echo 'PASS repeated migration and restricted grants'
# Do not straddle the end of a real bucket when exercising two sessions.
remain=$(db -c "SELECT 300 - floor(extract(epoch FROM now()))::integer % 300")
if (( remain < 8 )); then sleep "$remain"; fi
rpc="SET ROLE service_role; SET request.method='POST';"
run="SELECT public.rebuild_place_momentum_canonical(date_bin('5 minutes',statement_timestamp(),timestamptz 'epoch'));"
tick() { db -c "$rpc $run"; }
for ending in COMMIT ROLLBACK; do
  db -c 'TRUNCATE public.place_momentum'
  db -c "BEGIN; $rpc $run SELECT pg_sleep(1); $ending;" > "$tmp/$ending" &
  owner=$!
  # Wait for the first transaction to take its lock before racing it.
  for attempt in {1..25}; do
    if [[ "$(db -c "SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted")" = 1 ]]; then break; fi
    sleep 0.02
  done
  kill -0 "$owner"
  second=$(tick)
  wait "$owner"
  if [[ "$ending" = COMMIT ]]; then test "$second" = 0; else test "$second" = 1; fi
  test "$(db -c 'SELECT count(*) FROM public.place_momentum')" = 1
  echo "PASS concurrent workers after $ending"
done
test "$(tick)" = 0
test "$(db -c "$rpc SELECT public.rebuild_place_momentum_canonical('2010-01-01T12:00Z');")" = 1
test "$(db -c "SET ROLE service_role; $run")" = 1
echo 'PASS duplicate, historical, direct rebuild'
db -c 'INSERT INTO public.protected_zones VALUES (true)'
test "$(tick)" = 1
db -c "TRUNCATE public.protected_zones; UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_trend_post_convergence_enabled'"
test "$(tick)" = 1
db -c "UPDATE public.feature_flags SET enabled=false WHERE flag='discovery_trend_normalised_enabled'"
test "$(tick)" = -1
db -c 'TRUNCATE public.feature_flags'
test "$(tick)" = -1
echo 'PASS protected zone, feature change, disabled model and absent flags'
