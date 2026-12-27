#!/bin/bash
# Second LOCAL-DB series. Versions interleaved and rotated within a round; both
# conditions in every round, their order alternating. $1 first round, $2 last.
D=$(cd "$(dirname "$0")" && pwd); W=${W:?worktrees directory}
arms=(baseline:perf-000-baseline perf004:perf-004 now:perf-program-20261226)
for r in $(seq $1 $2); do
  for c in 0 1; do
    if [ $(( (r + c) % 2 )) = 0 ]; then port=4000; cond=loopback; else port=4001; cond=delay10; fi
    for k in 0 1 2; do a=${arms[$(( (k + r) % 3 ))]}
      PROXY_PORT=$port bash "$D/run-samples.sh" "${a%%:*}.$cond" "$W/${a##*:}/artifacts/api-server" "$D/raw4" "$r"; done; done; done
