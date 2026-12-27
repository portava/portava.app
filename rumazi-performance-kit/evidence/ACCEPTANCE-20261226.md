# Rumazi scoped performance acceptance report

Date/timezone: 2026-12-26, America/New_York
Implementation commit: branch `claude/perf-program-20261226` (product code as at `2e89b5db21`; later commits are records)
Compared baseline: `9db5b67b7f` (release-candidate line `1f98dfd5fc` plus the benchmark)
Report status: **INCOMPLETE**. One server request is measured in two local settings. No device, staging or production measurement exists.

## Scope and semantics

One journey: the first page of the Wall (`GET /api/wall?mode=for_you`, 20 items), from request to complete response. One user at a time, flag memory warm, a synthetic corpus where every post has a place.

Held constant and tested: page contents and order, pagination envelope, location withholding, blocks and mutes, viewer separation, freshness windows, and the analytics rows written (same 150 rows, same content hash).

No budget for this journey was agreed with an owner, so none is claimed as met.

## Evidence ledger

| Journey/cohort | Baseline p50/p95 | Candidate p50/p95 | p50 ratio [95%] | Attempts/errors/timeouts | Budget | Evidence | Verdict |
|---|---|---|---|---|---|---|---|
| Wall first page, real local PostgreSQL on loopback | 106 / 121 ms | 42 / 49 ms | 0.39 [0.37, 0.41] | 160 each / 0 / 0 | none agreed | [LOCAL-DB, third series](LOCAL-DB/README.md) | faster |
| Same, each database answer held 10 ms (a chosen stand-in for a network) | 740 / 772 ms | 382 / 400 ms | 0.52 [0.50, 0.54] | 160 each / 0 / 0 | none agreed | [LOCAL-DB, third series](LOCAL-DB/README.md) | faster |
| Wall on staging, production or a phone | NOT_RUN | NOT_RUN | — | — | — | [PERF-000](PERF-000/baseline-inventory.md) | NOT_RUN |
| Every other journey (launch, tabs, Discovery, Map, Trips, Telegraph, Passport, Compass, Safe Return) | NOT_RUN | NOT_RUN | — | — | — | [PERF-000](PERF-000/baseline-inventory.md) | NOT_RUN |

Load on the database, exact counts from the in-memory benchmark (not latency):

| Warm 20-item page | Baseline | Integrated |
|---|---|---|
| Sequential read steps | 47 | 23 |
| Database calls | 272 | 76 |
| of which write statements | 150 | 2 |

In production today the saving is close to nothing: the Wall has 15 posts there. It appears as pages fill with placed posts.

## Implemented and rejected experiments

| Experiment | What it does | Decision |
|---|---|---|
| PERF-001 | Skips gathering context for Wall items that cannot show any | KEPT, integrated |
| PERF-003 | Runs independent viewer checks side by side | KEPT for 4 fewer steps; no latency effect of its own was resolved |
| PERF-004 | Writes a page's analytics rows in 2 statements, not 150 | KEPT, integrated |
| PERF-005 | Callers that miss a flag together share one read | **ACCEPTED with a deviation**, integrated |
| PERF-002 A, first attempt | Gathers two context items at a time | REJECTED: one extra read on 149 of 400 test pages |
| PERF-002 A, on PERF-005 | The same, with misses shared | **ACCEPTED with a deviation**, integrated |
| PERF-006 | Reads posts, authors, places and gems side by side, not one by one | **ACCEPTED with a deviation**, integrated |
| PERF-002 B | Reads the viewer's trips once a page | Not attempted |

Each had an independent review. No review found a page-content or privacy defect.

**The accepted deviations.** Three changes each broke one line of the rule frozen before its result. No rule was changed. They were held, put to the owner, and accepted by the owner on 2026-12-26:

- PERF-005: a lone cold page was to issue identical reads. It issues 3 fewer, all true duplicates. Review also found that its 250 ms wait applies per flag read, so a request that asks for several flags in turn slows by up to that much for each while the database is failing or very slow. Eight cold pages together go from 160 flag reads to 24.
- PERF-002 A: at most 8 reads in flight per page. Review measured 13 to 14, which is what the owner was told; a test added on acceptance found the true peak is **16**, double the old 8. With both, the page takes 0.88 [0.84, 0.93] of the integrated time on loopback and 0.81 [0.79, 0.86] with the 10 ms delay.
- PERF-006: at most 4 lookups in flight. It adds up to 3 to what was there, which is 5 to 6 on small pages and up to 19 on one with 150 places. The clause was badly written: the old code already reached 16 there. The page takes 0.86 [0.85, 0.88] of the integrated time on loopback and 0.93 [0.88, 0.97] with the 10 ms delay.

**The three together** take 0.82 [0.77, 0.88] of the time without them on loopback and 0.75 [0.74, 0.77] with the 10 ms delay, for the same page and the same 76 database calls. They were reviewed separately, not as a combination.

Changed harness assertions: `rankEventsSurfaceContract.test.ts` accepted one row per insert and now accepts many, refusing the whole statement if the database's check would refuse any row of it. Benchmark ratchets were only lowered. Both still fail when the batching, the saturation skip or the parallel checks are undone (mutants are listed in each evidence folder).

## Remaining limits

Critical path now, 23 sequential steps for 20 items: 4 of context gathering, 2 of candidate load, and the rest in the viewer's opening reads, the supplementary loaders, the visibility gates and ranking. The gates are flat in page size and are the largest opportunity nobody has worked on. They carry blocks, mutes and hides, so they need their own card and review.

**The cost bought with this speed is more reads at once per page** (up to 16 in context gathering; up to 3 more than before in the candidate load). What that does to the connection pool with many users was not measured. Load-test before real traffic.

Missing evidence and what it needs:

| Measurement | Status | Needs |
|---|---|---|
| Phone launch, tab, scroll, map | BLOCKED | physical iPhone and Android, installed release build, test account, non-production backend |
| Staging latency | BLOCKED | a deployed non-production API and database |
| Production latency | NOT_RUN | traffic; there is no cohort yet |
| Behaviour with many users at once, connection-pool pressure | NOT_RUN | a load environment |
| Compass answer | BLOCKED | AI provider credentials, and first/last-token marks that do not exist |

The kit's `compare_runs.py` was not used for a verdict; the estimator is in [analyze.py](LOCAL-DB/second-series/analyze.py).

## Checks at the integrated commit

- Full API suite at `470548ec55`: **53,458 of 53,458 passed**. (The `pretest` step is not included: one of its files fails in any nested worktree, with or without these changes; see PERF-000, section 6.)
- An earlier full run had 2 failures, both caused by this program, neither in product code. `testTimerLoggerReady`: a PERF-004 test mocked timers without waiting for the logger, now fixed; it was missed because PERF-004 had been accepted on related suites alone. `guardReachability`: documents were being edited while the suite ran.
- Type check, and the doc-citation, citation-target, citation-symbol, test-registration, runner-flag and census checks: exit 0.
- Structural benchmark: 9 of 9, twice, ledgers identical to each other; page, response and analytics hashes identical to the baseline.

## Completion decision

For the listed commit and conditions, the Wall's first page needs about 40% of the time on loopback, about half with a 10 ms delay per database answer, and under a third of the database calls, with the same contents. This is a server-side result for one request on one machine. It is not a claim that the app is faster on a phone, that the Wall is optimal, or that any budget is met.

## Regression and reopening

The benchmark's ratchets on steps, calls and write statements run in the API test suite and fail if these gains are lost. Each change reverts on its own commit. Reopen on: real Wall traffic, staging access, a new per-item Wall feature. No owner or release alert is set.
