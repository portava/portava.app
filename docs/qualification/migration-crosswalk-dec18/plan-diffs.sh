#!/usr/bin/env bash
# Run only on the disposable crosswalk clusters. Each plan needs the release
# copy and one comparison copy. Never send a generated plan to PostgreSQL.
set -euo pipefail
for v in "${!PG@}"; do unset "$v"; done
here=$(cd "$(dirname "$0")" && pwd)
: "${OUT:?}" "${RUNNER_TEMP:?}"
plans="$OUT/pg-schema-diff"
mkdir -p "$plans"
dsn() { echo "postgresql://postgres@127.0.0.1:$1/crosswalk?sslmode=disable"; }

# Only register a new directory. A previous run's cluster is never ours to stop.
owned=()
stop_copy() {
  local data="$RUNNER_TEMP/plan-$1"
  if [ -f "$data/postmaster.pid" ]; then pg_ctl -D "$data" -w stop -m fast; fi
}
stop_copies() {
  local port
  for port in "${owned[@]}"; do stop_copy "$port" || echo "::error::failed to stop copy $port"; done
}
trap stop_copies EXIT
prepare() {
  local port=$(($1 + 40))
  test ! -e "$RUNNER_TEMP/plan-$port"
  owned+=("$port")
  bash "$here/prepare-plan-copy.sh" "$1"
}
verify_copy() {
  local port=$1 check_port
  psql -X -q -v ON_ERROR_STOP=1 -1 "$(dsn "$port")" -f "$plans/$port-add.sql"
  for check_port in "$port" "$((port - 40))"; do
    psql -X -At -v ON_ERROR_STOP=1 "$(dsn "$check_port")" -v verb=add -f "$here/function-checks.sql" |
      cmp - "$plans/$port-add.sql"
  done
  stop_copy "$port"
}

prepare 54331
rc=0
for arm in pr827-first:54333 shared-ci:54334 release-first:54335; do
  source_port=${arm#*:}
  port=$((source_port + 40))
  name=${arm%%:*}
  prepare "$source_port"
  if ! pg-schema-diff plan --from-dsn "$(dsn "$port")" --to-dsn "$(dsn 54371)" --disable-plan-validation \
      --exclude-schema crosswalk --exclude-schema cron --output-format sql \
      > "$plans/$name-to-release.sql" 2> "$plans/$name-to-release.err" ||
      [ ! -s "$plans/$name-to-release.sql" ]; then
    echo "::error::missing or failed plan for $name"
    head -c 1500 "$plans/$name-to-release.err"
    rc=1
  fi
  verify_copy "$port"
done
verify_copy 54371
wc -l "$plans"/*
exit "$rc"
