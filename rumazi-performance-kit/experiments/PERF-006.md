# PERF-006 — the candidate load stops waiting for reads it does not need

Status: PLANNED (committed before any product code for it changes)

## Why now

After PERF-001, 003 and 004 a warm 20-item For You page takes 31 sequential read steps (STRUCTURAL, `evidence/PERF-004/wall-structural.candidate.ledger.run1.json`). `loadCandidates` (`routes/wall.ts`) owns six of them, one read each: followed posts, outside posts, authors, places, permitted gems, gem positions. PERF-002 A, which addresses the larger context stage, is held for the owner. These six are the largest remaining run that contains no block, mute, hide or visibility gate.

## Hypothesis

Only one of the five waits is needed. The outside-posts query takes nothing from the followed posts; its rows are filtered afterwards in memory. The four lookups take only the ids of the posts. So six steps can be two: both post queries, then all four lookups.

## Frozen rules

KEEP if all hold, against the integrated commit:

1. Warm depth 5 / 20 / 40 items: 25 / 31 / 37 → 21 / 27 / 33, exactly four fewer each; with threads off 23 → 19.
2. Benchmark reads, writes, calls by table, page hash, response outside items and analytics rows: identical, warm, cold and uncached.
3. `loadCandidates` returns a deep-equal result to the sequential loader (kept in the test as an oracle) in every combination of each of its six reads succeeding, answering an error, or throwing, in For You with and without discovery, in Following, and for a wanted-ids page. Order of candidates included.
4. When no post read fails: the same multiset of queries. When the followed-posts read fails: at most one more query than before, the outside-posts one, and its answer is not used.
5. Reads in flight inside `loadCandidates`: at most 4 in the lookups; in the post stage, the number of followed-author chunks plus one. The widest round of the whole page in the benchmark trace does not grow (7 today).
6. Nothing it started is left unanswered when it returns successfully.

Latency is claimed only from interleaved LOCAL-DB rounds with the p50 interval wholly below 1. Depth alone can earn KEEP; a p50 interval wholly above 1 in either condition is a REVERT.

## What must stay true

- An author read that fails still drops every candidate and still marks the spine failed, so an outage is never "you're all caught up".
- A place or permitted-gem read that fails still costs only the place or the explanation. A gem-position read that fails still withholds the place (fails closed).
- A post found by both queries is still the followed copy, never "outside".
- Neither query sees the other's rows; both already run as separate statements with no shared snapshot, so no consistency is lost.
- `routes/wall.ts` keeps its line numbers: census documents cite it by line.

## Known differences, stated before the result

1. Rule 4: one wasted read when the followed-posts read fails.
2. When both post reads fail, the error logged is the first to arrive. Today it is always the followed one.
3. Four connections are asked for at once where one was, for a shorter time.

## Protocol

Oracle and combination test; mutants (each lookup or post read made serial, one not awaited, error swallowed, outside rows before followed rows); benchmark three times; every suite that touches the Wall; type and citation checks; LOCAL-DB, eight interleaved rounds, both conditions; independent review; full API suite before integration.

## Rollback

One commit in one function. `git revert`.
