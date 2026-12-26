# PERF-004 — write the Wall's scored-candidate analytics in batches

Status: PLANNED (this section is committed before any product code for it changes)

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
