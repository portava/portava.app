#!/bin/sh
# Run from any directory. No inherited PG settings, credentials, network listener or shared data.
set -eu
here=$(CDPATH= cd "$(dirname "$0")" && pwd -P)
cd "$here/../../../artifacts/api-server"
exec env -i PATH="/opt/homebrew/opt/postgresql@17/bin:$(dirname "$(command -v node)"):/usr/bin:/bin" \
 LC_ALL=C TZ=UTC NODE_ENV=test TSX_DISABLE_CACHE=1 EVENT_MENU_RANKING_MODE=shadow LOG_LEVEL=silent /bin/sh -eu -c '
  here=$1
  umask 077
  scratch=$(mktemp -d /private/tmp/rumazi-deletion.XXXXXXXX)
  export HOME="$scratch" TMPDIR="$scratch"
  cleanup() {
    if test -f "$scratch/db/postmaster.pid"; then
      pg_ctl -D "$scratch/db" -m fast -w stop >/dev/null || { echo "Check scratch $scratch" >&2; return 1; }
    fi
    case "$scratch" in /private/tmp/rumazi-deletion.????????) rm -rf -- "$scratch";; esac
  }
  trap cleanup EXIT
  trap "exit 1" HUP INT TERM
  pg_ctl --version | grep -q " 17\."
  initdb -D "$scratch/db" -U postgres --no-locale --encoding=UTF8 --auth-host=reject --auth-local=trust --no-sync --wal-segsize=1 >/dev/null
  pg_ctl -D "$scratch/db" -l "$scratch/server.log" -o "-c listen_addresses= -k $scratch -F -c max_wal_senders=0 -c wal_level=minimal -c max_connections=12" -w start >/dev/null
  node --import tsx/esm "$here/replay.mjs" "$scratch"
' sh "$here"
