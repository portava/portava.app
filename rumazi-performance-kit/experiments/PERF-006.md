# PERF-006 — the candidate load stops waiting for reads it does not need

Status: **ACCEPTED BY THE OWNER WITH A DEVIATION (2026-12-26): one clause of the frozen rule is not met; see the end.** Everything down to "Rollback" was committed in `f83c286620`, before any product code for it changed, and has not been edited since except this line.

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

---

## Result (2026-12-26)

| Rule | Result | Met |
|---|---|---|
| 1. Depth 5 / 20 / 40 items | 25 / 31 / 37 → 21 / 27 / 33; threads off 23 → 19 | yes |
| 2. Benchmark otherwise identical | only depth and the round trace differ; three ledgers identical | yes |
| 3. Same result in every combination | seven kinds of page × 729 combinations equal; reviewer: 2,500 further random pages equal | yes |
| 4. Same queries; one more only when the followed read fails | yes | yes |
| 5. **At most 4 reads in flight in the lookups** | **5 to 6 on small pages, up to 19 with 150 places** | **no** |
| 5b. Widest round of the benchmark page | 7, unchanged | yes |
| 6. Nothing left running after a successful return | one exception, the same as before: another position chunk after one chunk throws | yes, as before |

**About the missed clause.** It was written without looking inside the gem-position lookup, which issues several reads at once by itself. The old loader broke the same limit: 11 in flight at 100 places, 16 at 150. What is true instead: **at most 3 more than before, whatever the page.** The clause is not reworded; that is for the owner.

| Distinct places | Before | Now | Now, if the three plain lookups are slow |
|---|---|---|---|
| 1 | 2 | 4 | 5 |
| 20 | 3 | 4 | 6 |
| 100 | 11 | 11 | 14 |
| 150 | 16 | 16 | 19 |

Latency (LOCAL-DB, eight interleaved rounds, 160 samples a version, all runs 16 of 16; `evidence/PERF-006/local-db/`):

| Condition | Before p50 / p95 ms | Now | p50 ratio [95%] |
|---|---|---|---|
| Loopback | 51.1 / 59.5 | 44.1 / 51.6 | 0.86 [0.85, 0.88] |
| 10 ms added per database answer (chosen) | 437.9 / 494.1 | 408.3 / 437.9 | 0.93 [0.88, 0.97] |

Faster in all 16 round-by-round comparisons. "Before" is the integrated code (PERF-001, 003, 004).

## Independent review

No blocker; the result could not be made to differ from the old loader's.

1. **Major: the comparison test was weak.** One fixture author had no profile, so four of five page types compared only degraded pages. Fixed: every all-answered page must now be healthy, and the missing profile has pages of its own. The three mutants this let through now fail.
2. **Major: clause 5**, above.
3. Minor: two untested behaviours (a failure is reported without waiting; the outside query keeps its snapshot). Cases added.
4. Nit: the depth ratchet left slack. Now 27, the recorded value.

All 17 mutants fail (`evidence/PERF-006/mutants.txt`). One census document quoted a changed line; the quote was updated, and the reviewer confirmed its sentence is still true.

## Owner's acceptance (2026-12-26)

The owner accepted this change with the deviation above and it was merged into `claude/perf-program-20261226`. The frozen rule still reads as it did; it was not met, and was waived.
