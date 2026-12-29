#!/bin/bash
# Isolated window parity test. Run with PostgreSQL 17 binaries on PATH.
set -euo pipefail
unset PGHOSTADDR PGSERVICE PGSERVICEFILE PGOPTIONS
base=$(cd "$(dirname "$0")" && pwd)
migration="${1:-$base/../qualification/app-links/4470_optimize_discovery_context_and_window_joins.sql}"
tmp=$(mktemp -d /tmp/rumazi-ticks.XXXXXXXX)
export PGHOST="$tmp" PGPORT=57184 PGDATABASE=postgres PGUSER="$(id -un)"
initdb -D "$tmp/data" --encoding=UTF8 --locale=C --auth-local=trust --auth-host=reject > "$tmp/init.log"
cleanup() {
  if pg_ctl -D "$tmp/data" -w stop -m fast >/dev/null; then
    case "$tmp" in /tmp/rumazi-ticks.????????) find "$tmp" -depth -delete;; esac
  fi
}
pg_ctl -D "$tmp/data" -o "-h '' -k $tmp -p 57184 -c shared_buffers=16MB -c max_connections=10" -l "$tmp/log" -w start >/dev/null
trap cleanup EXIT
db() { psql -X -qAt -v ON_ERROR_STOP=1 "$@"; }
test "$(db -c 'SHOW data_directory')" = "$(cd "$tmp/data" && pwd -P)" || test "$(db -c 'SHOW data_directory')" = "$tmp/data"
db <<'SQL'
CREATE TABLE public.protected_zones(active boolean);
CREATE TABLE public.places(id uuid PRIMARY KEY, status text, moderation_status text NOT NULL, merged_into_place_id uuid, city text,neighborhood text,latitude float8,longitude float8,created_at timestamptz,primary_category text);
CREATE TABLE public.discovery_places(id uuid PRIMARY KEY,submitted_by uuid,canonical_location_id uuid,osm_id text,city text,neighborhood text,lat float8,lng float8,created_at timestamptz,category text,place_type text);
CREATE TABLE public.rank_events(item_id text,user_id uuid,surface text,outcome text,served_at timestamptz,outcome_at timestamptz);
CREATE FUNCTION public.discovery_trend_position_is_clear(float8,float8) RETURNS boolean LANGUAGE sql AS $$ SELECT $1>0 $$;
CREATE FUNCTION public.discovery_place_is_visible(uuid,uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT $3 <> 'blocked' $$;
SQL
src="$base/../src/migrations"
sed -n '/^CREATE FUNCTION public.canonical_place_is_visible(/,/^\$fn\$;/p; /^CREATE OR REPLACE FUNCTION public.discovery_trend_place_context_canonical(/,/^\$function\$;/p' "$src/4009_canonical_place_governance.sql" | db
sed -n '/^CREATE OR REPLACE FUNCTION public.discovery_trend_windows_v2_canonical(/,/^\$function\$;/p' "$src/3920_discovery_trend_canonical_place_context.sql" | db
db <<'SQL'
INSERT INTO places
SELECT md5(i::text)::uuid,CASE WHEN i=10 THEN 'retired' ELSE 'active' END,
 CASE WHEN i=9 THEN 'withheld' ELSE 'visible' END,CASE WHEN i=8 THEN md5('9')::uuid END,
 'Cebu', CASE WHEN i%3<>0 THEN 'Old Town' END, CASE WHEN i=7 THEN -1 ELSE 1 END, 125, '2025-01-01','museum'
 FROM generate_series(1,10) i;
INSERT INTO discovery_places(id,osm_id,lat,lng,city,neighborhood) VALUES
  (md5('6')::uuid,'blocked',1,125,'Cebu','Old Town'),
  (md5('11')::uuid,'permitted',2,125,'Cebu','Old Town');
INSERT INTO rank_events SELECT 'db/'||md5(k::text)::uuid::text, md5((i%6)::text)::uuid, 'discovery',
 (ARRAY['analytics','impression','save','dismiss','trip','view'])[i%6+1],
 '2026-12-29'::timestamptz-i*interval '9h','2026-12-29'::timestamptz-i*interval '9h'+interval '3s'
 FROM generate_series(1,11) k,generate_series(0,62) i;
CREATE VIEW results AS SELECT level,r.* FROM (VALUES('place'),('area')) s(level)
 CROSS JOIN LATERAL discovery_trend_windows_v2_canonical('2026-12-29',level) r;
CREATE TABLE prior AS TABLE results;
CREATE TABLE ctx AS SELECT * FROM discovery_trend_place_context_canonical();
INSERT INTO protected_zones VALUES(true);
CREATE TABLE guarded AS TABLE results;
CREATE TABLE guarded_ctx AS SELECT * FROM discovery_trend_place_context_canonical();
SQL
db -1 -f "$migration"
db -1 -f "$migration"
db <<'SQL'
DO $test$
BEGIN
 IF (SELECT count(*) FROM guarded_ctx)<>6 OR (SELECT count(*) FROM ctx)<>7 OR
    (SELECT count(*) FROM prior) <= (SELECT count(*) FROM guarded)
    THEN RAISE EXCEPTION 'bad fixture'; END IF;
 IF EXISTS((TABLE guarded EXCEPT ALL TABLE results) UNION ALL (TABLE results EXCEPT ALL TABLE guarded))
    OR EXISTS((TABLE guarded_ctx EXCEPT ALL SELECT * FROM discovery_trend_place_context_canonical())
         UNION ALL (SELECT * FROM discovery_trend_place_context_canonical() EXCEPT ALL TABLE guarded_ctx))
    THEN RAISE EXCEPTION 'protected context or window output changed'; END IF;
 UPDATE protected_zones SET active=false;
 IF EXISTS((TABLE prior EXCEPT ALL TABLE results) UNION ALL (TABLE results EXCEPT ALL TABLE prior))
    OR EXISTS((TABLE ctx EXCEPT ALL SELECT * FROM discovery_trend_place_context_canonical())
         UNION ALL (SELECT * FROM discovery_trend_place_context_canonical() EXCEPT ALL TABLE ctx))
    THEN RAISE EXCEPTION 'unprotected context or window output changed'; END IF;
END $test$;
CREATE OR REPLACE FUNCTION public.canonical_place_is_visible(p_id uuid) RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
DO $test$ BEGIN
 IF (SELECT count(*) FROM discovery_trend_place_context_canonical()) <> 1 THEN
   RAISE EXCEPTION 'changed visibility function ignored';
 END IF;
END $test$;
SQL
echo 'PASS canonical context and window parity, protected locations, withheld places, changed visibility policy and repeated migration'
