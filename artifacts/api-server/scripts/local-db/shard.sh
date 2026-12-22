#!/usr/bin/env bash
# shard.sh k/n — read a file list on stdin, print the k-th of n shares of it.
# Line i goes to share ((i-1) mod n)+1, so the n shares together are the whole
# list and no line is in two of them. Anything but 1 <= k <= n <= 99 is refused,
# and so is an empty share: a job that selects nothing must not look like a pass.
set -euo pipefail
[[ "${1:-}" =~ ^([1-9][0-9]?)/([1-9][0-9]?)$ ]] || { echo "::error::shard.sh: expected k/n, got '${1:-}'" >&2; exit 2; }
k=${BASH_REMATCH[1]}; n=${BASH_REMATCH[2]}
[ "$k" -le "$n" ] || { echo "::error::shard.sh: share $k of $n does not exist" >&2; exit 2; }
awk -v k="$k" -v n="$n" '(NR - 1) % n == k - 1 { print; c++ } END { exit c ? 0 : 3 }'
