#!/usr/bin/env bash
# run-suites.sh <arm>[+<proposal letters>] <release|pr827> [shards]
# Builds one replayed database, clones the stopped cluster once per shard and runs
# that tree's database suites against the clones. Suites stay serial within a
# shard, as scripts/local-db/run-tests.sh requires. Each file gets a fresh copy of
# the replayed database: some suites restore the schema from a dump, which changes
# the order of its foreign keys and with it the result of suites that run later.
# Every arm uses the same split, so arms can be compared test by test.
# "shared-ci+d" applies proposals/d-*.sql to this disposable database first.
# Writes $OUT/suites/<tree>/<arm>/.
# SUITES_PORT moves the servers' ports (this one and one more per shard) and SUITES_LIMIT
# replaces the time limit of every file, for a computer that is slower or shared.
set -Eeuo pipefail
# Exit 3 means "only listed failures", and psql also ends 3 on an SQL error. Whatever stops
# this script before the suites are judged must end 1 and say so.
trap 'echo "::error::run-suites.sh stopped at line $LINENO before the suites were judged" >&2; exit 1' ERR
# The PG* variables can send psql to another server whatever the URL says.
for v in "${!PG@}"; do unset "$v"; done
arm=$1; tree=$2; shards=${3:-4}
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../../.." && pwd)
[ "$tree" = release ] && api="$root/artifacts/api-server" || api="$root/pr827/artifacts/api-server"
suites_of() { (cd "$1/artifacts/api-server/src/test/db" && ls | grep 'db\.test\.ts$' | sort); }
only827=$(comm -23 <(suites_of "$root/pr827") <(suites_of "$root"))
if [ -z "$only827" ]; then
  echo "::error::PR 827's suites are already in this tree. These jobs compare the two trees before they are merged; see README.md, 'Run it again'"; exit 1
fi
out="$OUT/suites/$tree/$arm"; mkdir -p "$out"
work=$(mktemp -d "${RUNNER_TEMP:-/tmp}/suites.XXXXXX")
opts="-c shared_preload_libraries=pg_cron -c cron.launch_active_jobs=off -c max_locks_per_transaction=1024 -c fsync=off -c synchronous_commit=off -c full_page_writes=off"
# The cron launcher stays connected to its database. Several suites copy portava_local
# with CREATE DATABASE ... TEMPLATE, which that connection blocks, so it moves to
# "postgres" once the migrations have run (as scripts/local-db/prepare-ci-template.sh does).
start() {
  mkdir -p "$1.sock"
  pg_ctl -D "$1" -l "$1.log" -w start -o "-h 127.0.0.1 -p $2 -k $1.sock -c cron.database_name=$3 $opts" >/dev/null || {
    echo "::error::the server on port $2 did not start: $(tail -n 5 "$1.log" | tr '\n' ' ')"; return 1
  }
}
# A file that never ends would take every file behind it along.
# The limit comes from outside, because --test-timeout fails the test and leaves its process running.
file_limit=${SUITES_LIMIT:-20m}
port=${SUITES_PORT:-54340}
# macOS has no timeout(1). This does what the one call below needs: end the whole process group
# after <minutes>m, kill it 30 seconds later, and exit 124. Its cp makes copies that share their blocks.
copy=(cp -a)
if [ "$(uname)" = Darwin ]; then
  copy=(cp -cRp)
  command -v timeout >/dev/null || timeout() {
    perl -e 'my (undef, $grace, $limit, @command) = @ARGV; $limit =~ s/^(\d+)m$/$1*60/e or die "a limit in minutes\n";
      my $pid = fork // die "fork: $!\n"; if (!$pid) { setpgrp; exec @command or exit 127 }
      my $cut = 0; $SIG{ALRM} = sub { kill(($cut++ ? "KILL" : "TERM"), -$pid); alarm $grace };
      alarm $limit; 1 until waitpid($pid, 0) == $pid;
      exit($cut ? 124 : $? & 127 ? 128 + ($? & 127) : $? >> 8)' -- "$@"
  }
fi

initdb -U postgres -D "$work/base" --auth=trust --locale=C.UTF-8 -E UTF8 >/dev/null
start "$work/base" "$port" portava_local
export LOCAL_DB_URL="postgresql://postgres@127.0.0.1:$port/portava_local"
LOCAL_DB_TO=4044 LOCAL_DB_WORK="$work/up" bash "$root/artifacts/api-server/scripts/local-db/up.sh" | tail -n 1
CROSSWALK_FIXTURE=off node "$here/replay.mjs" "${arm%%+*}" --pr827 "$root/pr827/artifacts/api-server/src/migrations" --out "$work/replay" --must-complete
psql -X -q -v ON_ERROR_STOP=1 "$LOCAL_DB_URL" -c 'DROP EVENT TRIGGER crosswalk_ddl' -c 'DROP EVENT TRIGGER crosswalk_drop' -c 'DROP SCHEMA crosswalk CASCADE'
# The suites are written for up.sh, which records no receipts. The replay's own receipts
# would fail a suite that checks it left none behind, even on a clean release.
psql -X -q -v ON_ERROR_STOP=1 "$LOCAL_DB_URL" -c "DELETE FROM public.schema_migration_ledger WHERE notes LIKE 'disposable %replay%' OR notes LIKE 'ORDER_OVERRIDES.json skip%'"
if [[ ${CROSSWALK_CANDIDATE:-no} == yes ]]; then
  case "$arm" in
    release|merged|pr827) ;;
    shared-ci|pr827-first)
      psql -X -q -v ON_ERROR_STOP=1 "$LOCAL_DB_URL" -f "$here/candidate-state.sql" ;;
    *) echo "::error::Not an approved migration history: $arm" >&2; exit 1 ;;
  esac
fi
if [[ $arm == *+* ]]; then
  letters=${arm#*+}
  for ((i = 0; i < ${#letters}; i++)); do psql -X -q -v ON_ERROR_STOP=1 -1 "$LOCAL_DB_URL" -f "$here"/proposals/"${letters:i:1}"-*.sql; done
fi
pg_ctl -D "$work/base" -m fast -w stop >/dev/null

# Only a completed mixed replay supplies additional SQL to the release planner.
unset CROSSWALK_PR827_MIGRATIONS CROSSWALK_RELEASE_ONLY
if [[ "$tree" == release && "${arm%%+*}" == release ]]; then
  export CROSSWALK_RELEASE_ONLY="$root/pr827/artifacts/api-server/src/migrations"
fi
if [[ "$tree" == release && "${arm%%+*}" != release ]]; then
  export CROSSWALK_PR827_MIGRATIONS="$root/pr827/artifacts/api-server/src/migrations"
fi
first=postconditionAmendments.db.test.ts
if [ "$tree" = release ]; then
  listed=$(cd "$api/src/test/db" && ls ./*.db.test.ts | sed 's#^\./##' | grep -vxF "$first")
else
  # Only the suites the release tree does not have: the shared ones run above.
  listed=$only827
  first=''
fi
files=(); while IFS= read -r file; do files+=("$file"); done <<< "$listed" # bash 3.2 has no mapfile
# roamRolloutWindow restarts its own server with these.
PORTAVA_TEST_POSTGRES_BIN=$(dirname "$(command -v pg_ctl)"); export PORTAVA_TEST_POSTGRES_BIN
echo "$tree suites on $arm: $(( ${#files[@]} + $([ -n "$first" ] && echo 1 || echo 0) )) files, $shards shards"

[[ "$shards" =~ ^[1-9][0-9]*$ && ${#files[@]} -gt 0 ]] || { echo "::error::nothing to run: ${#files[@]} files in $shards shards"; exit 1; }
# Capture the expected files before launching any workers. A missing shard can
# otherwise disappear from all three histories without changing their totals.
printf '%s\n' "${files[@]}" > "$out/expected-files.txt"
if [ -n "$first" ]; then printf '%s\n' "$first" >> "$out/expected-files.txt"; fi
pids=()
for ((s = 0; s < shards; s++)); do
  (
    "${copy[@]}" "$work/base" "$work/s$s"; rm -f "$work/s$s/postmaster.pid"
    start "$work/s$s" $((port + 1 + s)) postgres
    export LOCAL_DB_URL="postgresql://postgres@127.0.0.1:$((port + 1 + s))/portava_local"
    PORTAVA_TEST_CLUSTER_ID=$(psql -X -At "$LOCAL_DB_URL" -c 'SELECT system_identifier FROM pg_control_system()'); export PORTAVA_TEST_CLUSTER_ID
    export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy LOCAL_DB_WORK="$work/t$s" TMPDIR="$work/t$s"
    mkdir -p "$TMPDIR"; cd "$api"
    admin() { psql -X -q -v ON_ERROR_STOP=1 "${LOCAL_DB_URL%/*}/postgres" "$@"; }
    admin -c 'ALTER DATABASE portava_local RENAME TO crosswalk_base'
    status=0
    run() {
      # A copy does not take the database's own settings along; up.sh sets this one.
      admin -c 'DROP DATABASE IF EXISTS portava_local WITH (FORCE)' -c 'CREATE DATABASE portava_local TEMPLATE crosswalk_base STRATEGY FILE_COPY' \
        -c 'ALTER DATABASE portava_local SET search_path = "$user", public, extensions'
      # Keep collecting other files, but propagate the exit and missing output.
      local code=0 to="$out/${1%.db.test.ts}"
      # The 25 generated K17 schedules exceeded 20 minutes on all three
      # release histories in run 50968911565. Keep every schedule and the job cap.
      # The 402 cases of rabDuplicateDecisions needed about 40 minutes on a shared computer.
      local limit="$file_limit"
      if [[ "$1" == trailPaymentCancellation.db.test.ts || "$1" == rabDuplicateDecisions.db.test.ts ]]; then limit=${SUITES_LIMIT:-45m}; fi
      timeout -k 30 "$limit" node --import tsx/esm --test --test-reporter="$here/suite-reporter.mjs" --test-reporter-destination="$to.jsonl" "src/test/db/$1" || code=$?
      echo "$code" > "$to.exit"
      [[ "$code" == 0 && -s "$to.jsonl" ]] || status=1
    }
    if [ "$s" = 0 ] && [ -n "$first" ]; then run "$first"; fi
    for ((i = s; i < ${#files[@]}; i += shards)); do run "${files[$i]}"; done
    exit "$status"
  ) > "$out/shard-$s.log" 2>&1 & pids+=($!)
done
shards_failed=0; for p in "${pids[@]}"; do wait "$p" || shards_failed=1; done
# 0: all passed. 3: only failures that known-suite-failures.csv explains. 1: anything else.
rc=0; node "$here/check-suites.mjs" --dir "$out" --tree "$tree" --order "$arm" --required "$root/artifacts/api-server/scripts/local-db/run-tests.sh" || rc=$?
if [ "$rc" = 0 ] && [ "$shards_failed" = 1 ]; then echo "::error::a shard failed, but no failed test was reported"; rc=1; fi
exit "$rc"
