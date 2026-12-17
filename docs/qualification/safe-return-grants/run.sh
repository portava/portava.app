#!/bin/sh
# Run from any directory. No inherited PG settings, credentials, network listener or shared data.
set -eu
case "${1:-}" in current|proposed|reviewed) ;; *) echo "usage: $0 current|proposed|reviewed original-lab-dir" >&2; exit 2;; esac
here=$(CDPATH= cd "$(dirname "$0")" && pwd -P)
lab=$(CDPATH= cd "$2" && pwd -P)
cd "$here/../../../artifacts/api-server"
cmp src/migrations/0167_safety_ddl_reconcile.sql "$lab/snapshot/artifacts/api-server/src/migrations/0167_safety_ddl_reconcile.sql"
exec env -i PATH="/opt/homebrew/opt/postgresql@17/bin:$(dirname "$(command -v node)"):/usr/bin:/bin" \
 LC_ALL=C TZ=UTC NODE_ENV=test EVENT_MENU_RANKING_MODE=shadow LOG_LEVEL=silent /bin/sh -eu -c '
  mode=$1
  here=$2
  lab=$3
  umask 077
  scratch=$(mktemp -d /private/tmp/rumazi-grants.XXXXXXXX)
  export HOME="$scratch" TMPDIR="$scratch"
  cleanup() {
    if test -f "$scratch/db/postmaster.pid"; then
      pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null || { echo "Check scratch $scratch" >&2; return 1; }
    fi
    case "$scratch" in /private/tmp/rumazi-grants.????????) rm -rf -- "$scratch";; esac
  }
  trap cleanup EXIT
  trap "exit 1" HUP INT TERM
  pg_ctl --version | grep -q " 17\."
  initdb -D "$scratch/db" -U postgres --no-locale --encoding=UTF8 --auth-host=reject --auth-local=trust --no-sync >/dev/null
  pg_ctl -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses= -k $scratch -F -c max_wal_senders=0 -c wal_level=minimal -c max_connections=12" -w start >/dev/null
  node --import tsx/esm "$here/replay.mjs" "$mode" "$lab" "$scratch"
' sh "$1" "$here" "$lab"
