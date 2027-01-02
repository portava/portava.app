#!/usr/bin/env bash
# Run against an already prepared, disposable copy of the current schema.
# Only the loopback test harness is copied. Each server loads its own routes.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
base=9cb623a50e2b8a7e01a7134c730f1c721cf6a599
patch="$root/docs/qualification/trip-invitations/9cb623a50e.patch"
api=artifacts/api-server
[[ ${LOCAL_DB_URL:-} =~ ^postgresql://postgres@127\.0\.0\.1:[0-9]+/portava_local$ ]]
[[ -x ${TRIPS_LOCAL_POSTGREST:-} ]]
[[ "$(psql -XAt "$LOCAL_DB_URL" -c 'select system_identifier from pg_control_system()')" = "${PORTAVA_TEST_CLUSTER_ID:?}" ]]
unset DATABASE_URL SUPABASE_ANON_KEY SENTRY_DSN
export NODE_ENV=test CI=true EXPO_NO_DOTENV=1 EVENT_MENU_RANKING_MODE=shadow
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy
peer=$(mktemp -d "${TMPDIR:-/tmp}/invitation-peer.XXXXXXXX")
trap 'rm -rf -- "$peer"' EXIT
git archive "$base" "$api/src" "$api/package.json" "$api/tsconfig.json" tsconfig.base.json \
  ":!$api/src/test" ":!$api/src/migrations" | tar -xf - -C "$peer"
(cd "$peer" && git apply --check "$patch" && git apply "$patch")
ln -s "$root/$api/node_modules" "$peer/$api/node_modules"
mkdir -p "$peer/$api/src/test/"{db,helpers}
cp "$api/src/test/db/tripInvitationApiProcess.ts" "$peer/$api/src/test/db/"
cp "$api/src/test/helpers/"{liveWallCorpus,benchmark}.ts "$peer/$api/src/test/helpers/"
export TRIP_INVITATION_PEER_WORKER="$peer/$api/src/test/db/tripInvitationApiProcess.ts"
cd "$api"
for writes in 0 1; do
  echo "Previous revision $base with the invitation patch, peer writes $writes"
  TRIP_INVITATION_PEER_WRITES=$writes node --import tsx/esm --test --test-concurrency=1 \
    --test-reporter=tap src/test/db/tripContinuity.http.db.test.ts
done
