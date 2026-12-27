# PERF-004 — write the Wall's scored-candidate analytics in batches

Status: **KEPT (2026-12-26).** Everything down to "Rollback" was committed in `7f6a3d8f34`, before any product code for it changed, and has not been edited since except this line. The results follow it.

## Why now: what the traces show

The backlog allows this experiment "if traces justify it". They do, on call count:

| One 20-item For You first page | Calls | Of which single-row `rank_events` inserts |
|---|---|---|
| STRUCTURAL, flag cache warm (after PERF-001 and PERF-003) | 224 | 150 (67%) |
| LOCAL-DB, real PostgREST, flag cache on | 227 HTTP requests | 150–151 |

Each insert carries one row: the fact that one candidate was scored. `DiscoveryRankingService.rankItems` issues it inside the scoring loop, un-awaited, once per candidate in the pool (150 on this corpus), not per item served (20).

Production holds 262,671 `rank_events` rows against 15 posts and 13 profiles.

The ranker already has the remedy. `RankItemsOptions.batchScoredAnalytics` groups the same rows into inserts of up to 128, and on a constraint rejection splits the batch to isolate the refused row. `WallRankingService.rankForYou` passes it only when `fullSlate` is set, which only the Roam catalog path does (`routes/wall.ts:1325`). The ordinary For You path (`routes/wall.ts:1427`) does not, so it sends one request per candidate.

## User outcome and primary metric

Journey: Wall, For You, first page. Same start and finish as PERF-001.

Primary metric: **database write statements issued for one 20-item first page**, counted by `wallPerformance.test.ts` (the `writes` figure). Exact, STRUCTURAL.

Minimum meaningful effect, frozen now: write statements fall by at least 90% (150 → 15 or fewer; expected 150 → 2), **and**

- the rows written are the same rows: the same number, and the same multiset of (`event_type`, `item_id`, `content_type`, `surface`, `user_id`, `session_id`, `outcome`);
- the page (`items` fingerprint, thread list) is identical;
- serialized read depth does not rise.

A lower statement count that changes which rows are written does not pass.

Secondary, reported but not part of the keep rule: LOCAL-DB HTTP requests per page (expected 227 → 79), and LOCAL-DB latency. A latency improvement is claimed only if the 95% interval of the candidate-to-baseline ratio of pooled p50, resampled by round, lies wholly below 1. Otherwise the result is recorded as "no latency change demonstrated", whatever the point estimate. I expect an effect, because 150 concurrent requests share PostgREST's connection pool with the reads the response is still waiting for, but I have not measured it and the structural model cannot see it (it assumes unbounded concurrency and does not hold writes).

## What must stay true

- The response never waits for these writes, and never fails because of them (they are fire-and-forget today and stay so).
- One refused row (a check or type rejection, SQLSTATE class 22 or 23) must not lose the others: every acceptable row still lands.
- `served_at`, `user_id`, `session_id`, `surface` and `outcome` keep their meaning. No column is added or dropped.
- Other analytics events of the same loop (ineligible, activity boost, fatigue penalty, debug samples) are untouched.
- Ranking output is identical.

## Known differences, stated before the result

1. **`served_at` granularity.** Today each row takes its own timestamp inside a synchronous loop, so 150 rows carry one or two distinct millisecond values. Batched, the rows of one statement share exactly one. Anything that relied on per-row distinct `served_at` within one request would notice; the review must look for such a reader.
2. **Blast radius of a transport failure.** If a request fails for a reason other than a data rejection (network, timeout, 5xx), today one row is lost and logged; batched, up to 128 rows of that page are lost and logged once. The rows are analytics with no retry today, and the Roam catalog path already accepts this. It is a real change in failure shape and is called out for the owner's judgment rather than decided silently.
3. **Statement size.** One request body carries up to 128 rows of eight short fields (about 25 kB). Far below PostgREST's limits.

## Scope

Owned: the one option at `WallRankingService.ts:356`; a new test file for the batching option on the Wall surface (the option currently has no test of its own); ratchets appended to `wallPerformance.test.ts`. No schema, flag, response or client change. `DiscoveryRankingService.ts` is not edited.

## Frozen protocol

1. Row equivalence: for the benchmark corpus and for pools of 1, 127, 128, 129 and 300 candidates, the rows written with batching must equal the rows written without it, as a multiset of the seven fields above. Statement count must be `ceil(n / 128)`.
2. Rejection: with one row made unacceptable (class 23), every other row must land and the refused row must be logged; with a transport failure, the loss is at most one statement's rows and is logged.
3. Ranking output and page content identical; structural benchmark three times, ledgers identical to each other.
4. LOCAL-DB: the harness's own case that the page's ranking analytics land in the real schema must pass, and the number of `rank_events` rows per page must be unchanged. Latency sampled with baseline and candidate interleaved, reported with intervals.
5. Existing ranking-analytics and Wall suites, citation checks and type check pass.

Decision rule: KEEP if 1–5 pass and the primary metric meets the frozen effect. REVERT otherwise. Difference 2 above is reported to the owner either way.

## Rollback

One line; `git revert` restores per-candidate inserts. No data migration: rows written either way have the same shape.

---

## Result

Candidate commit `c6f3ffa929` (one line of product code, `WallRankingService.ts:356`). Evidence: `rumazi-performance-kit/evidence/PERF-004/` and `rumazi-performance-kit/evidence/LOCAL-DB/`.

### Primary metric — STRUCTURAL (in-memory fake, 150-candidate corpus, exact counts)

| One 20-item For You first page | Baseline (`9ab87ed60e` = PERF-001 + PERF-003) | Candidate | Frozen rule |
|---|---|---|---|
| **Write statements** | **150** | **2** (−98.7%) | 15 or fewer |
| `rank_events` rows written | 150 | 150 | unchanged |
| Hash of those rows (without clock reading and session id) | `39edf98a…e335` | identical | identical |
| Rows by event type; distinct items; distinct sessions; columns | 150 scored; 150; 1; 8 columns | identical | identical |
| Largest statement | 1 row | 128 rows | |
| Calls, flag cache warm | 224 = 74 reads + 150 writes | 76 = 74 + 2 | |
| Calls, flags uncached | 269 = 119 + 150 | 121 = 119 + 2 | |
| Reads by table | — | identical | |
| Serialized read depth, page size 5 / 20 / 40 | 25 / 31 / 37 | 25 / 31 / 37 | must not rise |
| Page: `items` hash, response outside `items`, thread list | — | identical | identical |

Three runs each side, ledgers byte-identical within a side. The only round of the trace that differs is the one that issues the analytics: `rank_events×150` became `rank_events×2`.

`served_at`: per-candidate writes carried 2 or 3 distinct millisecond values across the 150 rows of one page; batched rows carry 1 or 2 (one per statement). This is difference 1 on the card, as predicted.

### Secondary — LOCAL-DB (real PostgreSQL 17 and PostgREST 16 on loopback)

Six interleaved rounds, 120 measured requests a version, with all four versions in each round (`evidence/LOCAL-DB/README.md`).

| | PERF-003 (baseline for this change) | PERF-004 |
|---|---|---|
| HTTP requests to the database per page | 227 | 79 |
| `rank_events` rows landed by one page (exact count, real table) | 150 | 150 |
| p50 | 158.8 ms | 76.3 ms |
| p95 | 206.4 ms | 91.3 ms |
| Harness cases, including "the analytics land under the `wall` label" | 16 of 16 | 16 of 16 |

| Ratio, candidate ÷ baseline | Point | 95% interval by round |
|---|---|---|
| p50 | 0.48 | 0.44 to 0.56 |
| p95 | 0.44 | 0.43 to 0.50 |

The candidate's p50 was lower in 6 of 6 rounds. The card's condition for a latency claim (the interval of the p50 ratio wholly below 1) is met **for this stack**.

What that claim is and is not:

- It is the latency of the API's work against a real database with no network in between and a PostgREST connection pool of 30. A likely contributor is contention: unbatched inserts briefly fill most of the pool while reads remain. Queueing was not measured and per-request CPU was not separated. Neither the direction nor the size was tested in production.
- **Its size is not stable.** Two later reviewer rounds, on a slower host with a sampler running, gave p50 ratios of 0.85 and 1.02. Over all eight rounds: 0.47 [0.44, 0.83], faster in 7 of 8.
- It is for a full 150-candidate window. The saving is `pool − ceil(pool / 128)` statements a page.
- **In production today it is close to nothing.** Production's `rank_events` holds 21 Wall scored rows in all, and the catalogue is 15 posts (`evidence/PERF-004/production-rank-events.md`).
- Device, staging and production latency: **NOT_RUN**.

## Found while implementing (not predicted on the card)

1. **If the database refuses every row, isolating them costs twice the statements.** The ranker answers a data rejection by halving the batch until the refused row stands alone. When all rows are refused (it has happened: the retired `explore` label, closed in W146), 150 candidates cost 298 statements one after another, where per-candidate writes cost 150 at once. Nothing lands either way and every row is still reported. The response does not wait for it. The test pins this as an upper bound that may only be lowered. A cheaper answer (stop halving when both halves of the first split are refused for the same constraint) is a change to `DiscoveryRankingService.ts`, outside this card's scope; it is listed as a follow-up.
2. **An existing test's fake database could not read a multi-row statement.** `rankEventsSurfaceContract.test.ts` took one row and read `row.surface`, so a batch looked like a row with no surface and was refused. The fake was repaired in its own commit (`322e4bac4b`): it refuses a statement whole if the CHECK refuses any row of it. It passes on both the batched and the per-candidate code, and still fails when the Wall is made to persist the retired label. No assertion was removed or loosened.
3. **One other caller still writes a row per candidate**: the Compass feed builder (`compass/CompassFeedBuilder.ts:537`). Not changed here.

## Checks

| Check | Result |
|---|---|
| Ranker, same input both ways, pools of 1, 2, 127, 128, 129, 150, 256, 300: identical ranking output; identical rows of every event type as a multiset; `ceil(scored / 128)` statements; other event types travel as before | pass |
| Wall: one row per distinct candidate on the `wall` surface for this viewer and session; a later page of the session costs two more statements | pass |
| The page is the same whether the rows are written, never answered, thrown, or not written at all; a write that never answers does not delay the ranking | pass |
| One refused row (23514, 22P02), and three across both batches: every other row lands exactly once; each refusal reported once | pass |
| A timed-out or throwing statement loses only its own rows, is logged once, and is not sent again | pass |
| The same test at the old code | 11 of 21 pass; the 10 failures are all statement counts |
| Nine mutants (revert; no final flush; unbounded batch; no split; replay on timeout; split drops a row; split repeats a half; rows lose the session; Wall persists the profile name) | each fails the test |
| Structural benchmark with the write-statement ratchet (4; recorded 2) and "every candidate has exactly one row" | 9 of 9 pass; 1 fails with the change reverted |
| Registered test files that mention ranking, the Wall, impressions, `rank_events` or `rankForYou`: 221 files | 4,203 pass, 0 fail |
| `pnpm run typecheck`; the three test files compiled with the test settings | pass; 0 diagnostics |
| `check:doc-citations`, `citation-targets`, `citation-symbols`, `test-registration`, `test-runner-flags`, `census-integrity` | pass |
| LOCAL-DB harness, six rounds | 16 of 16 each round |

Not run: the complete 2,468-file suite on this change (it was run in full on PERF-001; here the 221 related files were run).

No line of `WallRankingService.ts` moved (405 before and after).

## Independent review

Four reviewers with separate briefs (behaviour; downstream readers; tests; measurement), the last three restarted after the first attempt ran out of quota. No second checker re-verified their findings. A separate Codex review of `9fa2917c53` reproduced the structural result and also recommended keeping it. **No blocker.**

| Finding | Severity | Outcome |
|---|---|---|
| The "half the latency" size did not reproduce; the pool explanation was stated as fact | major (wording) | corrected above and in the LOCAL-DB README |
| Wrong versions passed the new test: batching only some pool sizes or only later pages, un-batching Roam, a split that loses a row at size 7 or drops the session, splitting on any class-2x code, a timer-bounded wait | minor | cases added; those mutants now fail |
| Nothing pinned `served_at` on re-sent rows | minor | case added; its mutant fails |
| A page or rows naming the wrong session left an identical ledger | minor | the benchmark now asserts one session across cursor, items and rows |
| The write ratchet (4) admitted smaller batches | minor | lowered to the recorded 2 |
| Every consumer of `rank_events` in the repository, including tie and cursor handling on `served_at` | — | none affected |

Differences the card did not state, for the owner:

- A refusal costs more log lines than stated: each refused statement, halves included, also logs an error-level audit line (298 against 150 when all 150 rows are refused), and the halves go out in sequence.
- If scoring throws part-way, the rows not yet flushed are not written; before, those already scored were. The page is the same.
- A candidate's scored row is now stamped after its own fatigue row, not before. Nothing reads that order.
- A statement of 128 rows is about 33 to 40 kB, not 25. The number of distinct `served_at` values without batching depends on load (up to 14 seen).
- The batching option did have ranker-level tests; what it lacked was one on the Wall.

## Decision

**KEPT.** On the frozen rule the result qualifies: protocol items 1–5 pass and write statements fell 98.7% against a threshold of 90%, with rows, page and read depth unchanged.

For the owner, whatever the decision (difference 2 on the card): one lost request now loses up to 128 of a page's analytics rows where it lost one. The rows have no retry either way.
