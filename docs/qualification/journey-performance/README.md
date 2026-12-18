# Six-journey local performance benchmark

Reusable, parameterised successor of the December 12 drivers (`performance-4140`). It compares two
revisions of the app on the six journeys (Discovery, Buddy search, Trail details, Trips, Booking, Payer
approval) with identical fixtures, in alternating order, and keeps every raw sample.

Nothing here touches a shared checkout. Each generated test is written into a private work tree, run
once and deleted (the drivers refuse to overwrite an existing file and refuse to start Jest without
explicit test paths).

## Set up a lab

Copy this directory to `LAB/bench`, then:

```
LAB/snapshots/{historical,current}/   git archive of each revision (travel-buddy-standalone, api-server src),
                                      a REVISION file, made read-only; keep a SHA-256 manifest
LAB/work/{historical,current}/        APFS clones of the snapshots (cp -cR) with node_modules symlinked
                                      to an existing install of the same lockfile, used read-only
LAB/work/<variant>/                   optional variant tree (clone of current + a change) with a REVISION file
LAB/tmp/                              created by the drivers: TMPDIR and Jest cache per version
LAB/out/{raw,logs,summary}/           created by the drivers
```

## Drivers

| File | What it measures |
| --- | --- |
| `profile_screens.py` | The six journey tests with the December 12 start and stop markers. `--mode plain`: the original method plus CPU time and load. `--mode probe`: a React Profiler around the renderer root records every commit, the first commit at which each stop condition held, mocked owner calls with issue and settle times, and duplicates. `--suite native` uses each tree's own tests; `--suite frozen` uses the current tests for both. `--journeys` selects journeys (one journey = a fresh process). `--node-flags=--max-opt=1` disables optimising tiers. `JOURNEY_COUNT_INTL=1` counts date formatters and `toLocaleString` calls (counts only). |
| `jest/perf-setup.js`, `jest/test-renderer-probe.js`, `jest/jest.probe.config.js` | Probe runtime. The Profiler adds no host element; stop conditions query the same container as Testing Library's `screen`. |
| `jest/net-guard.js`, `jest/jest.audit.config.js` | Records and refuses every real `fetch` and XHR (`JOURNEY_NET_OUT`). |
| `run_cases.py` + `cases/*.part` | Fixtures built from frozen test headers: 24 badge lookups over 512 bookmarks (freshness, absent IDs), ten Buddy results and paging, Discovery cold/warm first list and paging with the continuation contract, delayed-acknowledgement controls for booking and payer approval (only the state before acknowledgement counts as pending), Trip Detail owned reads on mount with a live owner. |
| `profile-trail.mjs` | The real `servableMembers` resolver on the 64-route fixture: 8 slots, 4 ms per read, ordered 32 visible results, 63/65/128/129 page boundaries, cold first call, and the split between fixture waiting and resolver work. Run with `node --import tsx/esm` from `work/<v>/artifacts/api-server`. |
| `intl-label.mjs`, `timer-calibration.mjs` | Cost per trip-time label (historical, current, variant) with an output equality sweep; timer lateness at the current load. |
| `run-screens.sh` | Six journeys, rounds FIRST..LAST, version order alternating per round. Round 0 primes caches. |
| `run-extra.sh` | Trail fixture and the extra fixtures. |
| `run-quiet.sh` | Timing that needs a quiet machine; waits before every invocation until the one-minute load average is below a gate (`MAXWAIT` seconds at most). `STEPS` selects and orders: `counts` (formatters built per Payer approval sample), `isolated` (one journey per fresh process, `ROUNDS` rounds), `jit` (default tiers vs `--max-opt=1`), `trail` (fixture-wait accounting), `tiers` (`--max-opt=0`, `--jitless`), `zonefmt` (current vs the `current-zonefmt` variant tree), `label` (cost per trip-time label). |
| `aggregate.py`, `report_tables.py`, `closure.py` | p50/p95 with bootstrap intervals and per-round paired differences; the extra tables; each journey's static import closure and which files on it changed. |

## Protocol

- One warm-up + seven samples per journey per invocation (December 12), five measured rounds: 35 samples
  per version before any p95. Report warm-up samples separately.
- Trips and Booking need about four warm-up samples before the engine settles; their first samples are
  2–3 times slower in every process. Do not read their p95 as product time.
- Compare versions only within one run. Never compare elapsed time with another day's run.

## Low priority and machine load

`nice` is refused inside the Claude Code sandbox, so the drivers use `taskpolicy -c utility`. That class is
starved when other work saturates the machine: at a load average above about 20 on 14 cores a 50 ms timer
fired 8–100 ms late and screen samples ran 10–50 times slower. Every sample records the load average;
discard timing taken above the gate, or run `run-quiet.sh`. Counts and behaviour remain valid at any load.

## Reproduce

```sh
LAB=/path/to/lab
sh $LAB/bench/run-screens.sh $LAB plain native 0 5 8
sh $LAB/bench/run-screens.sh $LAB plain frozen 0 5 8
sh $LAB/bench/run-screens.sh $LAB probe frozen 0 5 8
sh $LAB/bench/run-extra.sh $LAB
STEPS="isolated jit trail tiers zonefmt label" ROUNDS=5 MAXWAIT=14400 sh $LAB/bench/run-quiet.sh $LAB 12
python3 $LAB/bench/aggregate.py $LAB
python3 $LAB/bench/report_tables.py $LAB
python3 $LAB/bench/closure.py $LAB
```
