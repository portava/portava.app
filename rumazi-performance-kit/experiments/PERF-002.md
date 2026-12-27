# PERF-002 — gather context facts for several items at once, and read the viewer's trips once

Status: **A ACCEPTED BY THE OWNER WITH A DEVIATION (2026-12-26): one clause of the frozen rule is not met; see the end. B not attempted.** Everything down to "Rollback" was committed in `1c5f108f13`, before any product code for it changed, and has not been edited since except this line. The first attempt and the re-run follow it.

## Why this is next: what the trace shows after PERF-001, PERF-003 and PERF-004

One warm 20-item For You first page now waits on 31 serialized rounds of reads (STRUCTURAL, `wallPerformance.test.ts`, round trace in `evidence/PERF-004/wall-structural.candidate.ledger.run1.json`):

| Stage | Rounds | Reads |
|---|---:|---:|
| Viewer context, second-degree follows, stored intent | 3 | 7 |
| Candidate load | 6 | 6 |
| Supplementary families | 1 | 7 |
| Gates and ranking | 13 | 22 |
| **Context threads** | **8** | **32** |

The context-thread stage is the largest by reads (32 of 74, 43%) and the second largest by depth. Its eight rounds are eight items, each gathered alone, one after another: `attachContextThreads` awaits one item's facts before it looks at the next (`WallProjectionService.ts`, the `for` loop).

Within each of those rounds, one of the four reads is the same query every time: the viewer's own trips (`ContextThreadService.ts`, `readTripRelevanceCandidate`), issued once per gathered item. Eight identical reads a page.

## Hypotheses

**A. Gather together the items that are certain to be gathered.** The loop must stay ordered, because whether an item may carry a thread depends on how many of the items before it earned one. But for a run of consecutive items it can be known in advance that every one of them will be gathered whatever the others earn: count each not-yet-decided earlier item in an item's window as if it earned a thread, and the item is still under the cap. Those items can be gathered in one round. Nothing is gathered that the ordered loop would not have gathered, so no read is added.

On the benchmark page the threads fall at positions 0, 1, 6, 7, 12, 13, 18, 19 with a cap of 2 per window of 6. Each pair can be gathered together: expected stage depth 8 → 4, page depth 31 → 27.

**B. Read the viewer's trips once per page.** The read's inputs are the viewer and the clock, not the item. Expected reads 74 → 67 on the benchmark page. Request-scoped only: no cache that outlives the page.

A and B are separate changes with separate commits and are judged separately. B is attempted only after A is decided.

## Primary metrics and frozen rules

**A.** Serialized read depth of the warm 20-item page. KEEP if it falls 31 → 28 or fewer (expected 27), **and**:

- the reads issued are the same multiset, table by table, as the ordered loop issues, for the benchmark page and for every page of a seeded differential run (below);
- the items returned are identical: same threads on the same items, and items without a thread are the same objects;
- writes, the page hash, the response outside `items` and the analytics rows are unchanged in the benchmark ledger.

**B.** Reads for the warm 20-item page. KEEP if they fall 74 → 68 or fewer (expected 67), with depth not higher than after A, the page identical, and the trip-relevance thread identical in a differential run that includes viewers with no trips, one trip, several trips, and a trips read that fails.

A latency improvement is claimed for either only if, on the LOCAL-DB harness with baseline and candidate interleaved, the 95% interval by round of the p50 ratio lies wholly below 1. Otherwise: "no latency change demonstrated".

## What must stay true

- The cap and the window are enforced exactly as now. An item that the ordered loop would leave without a thread gets none.
- Location withholding, the live-strip suppression, viewer authorisation of every candidate fact, and the §9 gate are untouched: the gather function and the selector are not edited by A.
- A failing gather for one item still costs only that item its thread, and never the page.
- B must not let one viewer's trips reach another viewer's page, and must not serve trips older than the request.
- No increase in the most reads in flight at once beyond what a page already issues in its widest round (7 held reads today). A raises the context stage's width from 4 to at most `cap × 4`.

## Known differences, stated before the result

1. **Width.** With the default cap of 2, up to 8 context reads are in flight together where there were 4. That is above today's widest round (7). It is a real change in peak concurrency per page and is reported, not hidden; the rule above is therefore that it does not exceed `cap × 4`, and the owner is told the page's widest round becomes 8.
2. **Failure timing.** If an item's gather throws, its neighbour's reads have already been issued. They would have been issued anyway.
3. **Log order** of warnings from two items gathered together is no longer fixed.

## Frozen protocol

1. Differential test against an in-test ordered oracle: at least 400 seeded random pages (all eight thread kinds, cluster threads, caps 0 to 3, windows 2 to 8, pre-annotated items, the stage flag off, gathers that throw). Same items, same object identity, same reads by table, no write.
2. The run-forming rule proved on its own: for every position, an item placed in a run is unsaturated under every combination of outcomes of the earlier items in that run (exhaustive for runs up to the largest the cap allows).
3. Structural benchmark three times; ledgers identical to each other; compared with the PERF-004 candidate ledger.
4. Mutants: a run one item too long; a run that ignores pre-annotated items; results pushed out of order; cap read as window.
5. Existing context-thread and Wall suites, citation checks and type check.
6. LOCAL-DB, interleaved, intervals by round.
7. Independent review.

## Scope

A: `attachContextThreads` in `WallProjectionService.ts` only. B: `ContextThreadService.ts` (`readTripRelevanceCandidate` and the viewer context type) and the same loop. New test files; ratchets appended to `wallPerformance.test.ts`. No schema, flag, response or client change.

## Rollback

Each is one commit; `git revert` restores the ordered, per-item behaviour. No data is written differently.

---

## Result of A

Attempted on `733c32b265`. The change is not in the tree; it is kept as `rumazi-performance-kit/evidence/PERF-002/attempt-A.not-kept.patch`.

### What it delivered (STRUCTURAL, exact counts, one run)

| Warm For You first page | Before (PERF-004) | With A |
|---|---|---|
| Serialized read depth, 20 items | 31 | 27 |
| Depth by page size 5 / 20 / 40 | 25 / 31 / 37 | 24 / 27 / 30 |
| Rounds owned by the context-thread stage | 8 | 4 |
| Reads warm / uncached; writes | 74 / 119; 2 | unchanged |
| Page hash, response outside items, analytics rows, threads | — | identical |
| Reads held together in a context round | 4 | 8 |

The depth prediction was right, and the benchmark page is byte-identical.

### Why it is not kept

The frozen rule required the reads to be the same multiset as the ordered loop issues, on every page of a seeded differential run. They are not.

The existing differential test (`wallContextThreadSaturation.test.ts`, 400 seeded pages) fails at seed 4, and a counting copy of it shows the extent: **149 of 400 pages issue one read the ordered loop does not**, always the same one: `intel_live_promoted_scopes`.

The cause is not in the loop. `lib/liveClaimRead.ts` keeps the promoted-scope list in a 30-second module-level cache, and a miss is not shared: two callers that miss at the same moment each read the table. The ordered loop never has two callers at the same moment, so the first item's read fills the cache for the second. Gathering two items together makes both miss.

The hypothesis on this card said "nothing is gathered that the ordered loop would not have gathered, so no read is added". The first half is true and the conclusion does not follow from it: the same gathers can cost more reads when they overlap, because a cache between them is filled by one and read by the next.

How much this would cost in production is small: one extra read when two items of a run both reach the live-label reader while that cache is cold, which is at most once per 30 seconds per server process. The flag-row cache (`lib/hotPathCache.ts`) has the same property (the benchmark already records that eight pages started together on an empty cache issue 160 flag reads, none shared), so the same would apply to a cold flag row. The differential run cannot see that one, because its client is not opted into the flag cache.

Small is not none, and the rule was frozen before the result. It was not relaxed.

### What would make A pass

A miss that is shared: concurrent callers of `loadPromotedScopes`, and of the flag-row cache, await the one read in flight. That is the backlog's PERF-005. It has its own risks (a failed read must not be handed to every waiter as if it were a value, and nothing may be cached that is not cached today), so it needs its own card and review and is not smuggled into this one.

With PERF-005 in place, A can be re-run against this card unchanged.

## Decision

**A: NOT KEPT. Reverted before commit; nothing of it is in the product tree.** Order of work changes: PERF-005 (share cold misses) first, then A, then B.

Evidence: `rumazi-performance-kit/evidence/PERF-002/` — the patch, the differential output with the per-table count of extra reads, and the benchmark ledger taken with the patch applied.

What the benchmark could not see: its corpus never reaches the live-label reader, so reads were "unchanged" there. The frozen rule's differential run is what caught this; a benchmark-only rule would have passed it.

---

# Re-run of A on top of PERF-005 (2026-12-26)

The shelved patch, unmodified (`6608db461e`), with cold misses now shared. The card's rules were not touched.

| Frozen requirement | Result | Met |
|---|---|---|
| Serialized read depth falls | 5 / 20 / 40 items: 25 / 31 / 37 → **24 / 27 / 30** | yes |
| Same reads as the ordered loop, 400 seeded pages | identical (was 149 pages with one more) | yes, in the frozen run; see 2 below |
| Same page, response, analytics rows, threads | identical; reviewer: 3,000 further random pages, identical | yes |
| At most `cap × 4` = **8** reads in flight | reviewer measured **13 to 14** (7 to 8 before) | **no** |

Latency (LOCAL-DB second series, 8 interleaved rounds, against PERF-005): p50 ratio 0.90 [0.87, 0.95] on loopback and 0.83 [0.81, 0.92] with 10 ms added to each database answer. Both resolved.

## Independent review

Page output could not be refuted: same items gathered, same threads, privacy withholding still applied afterwards, no shared mutable state found. Two claims were false:

1. **Major. Reads in flight reach 13 to 14, not 8.** The card assumed one gather is at most four reads. It is not: a flag or snapshot read, the Buddy flag and profile, and three gem aggregates can overlap. At most two *gathers* run at once, which about doubles the old peak. The benchmark showed 8 because its corpus reaches four readers. This is load on the connection pool per page, and it was not measured under concurrent users.
2. **Major. "Exactly the same reads" holds only while a cold shared read settles within PERF-005's 250 ms.** Slower than that, on an eight-item page with cold memories: up to 5 extra flag reads and 1 extra promoted-scope read. The page is the same. The frozen differential could not see it because its client answers at once.
3. Minor. Isolation of a gather that throws was untested. A case was added; removing the `try/catch` now fails it.
4. Nit. The random generator uses window sizes 1, 2, 3, 6, 10, 0 and the default, not every size from 2 to 8 as the protocol says. The exhaustive rule test covers 2 to 8.

Checks here: saturation suite 25 of 25, benchmark 9 of 9 three times with identical ledgers, type check and citation checks exit 0. Not run: the wider related suites and the full API suite with A in place.

## Decision

**A: HELD on `claude/perf-002-a-after-005`, not integrated.** It breaks a limit frozen before the result, and it stands on PERF-005, which is held too. The limit is not reworded. Accepting it means accepting about 14 reads in flight per page where the card promised 8. If accepted, first add a test that counts reads in flight and run the full suite.

## Owner's acceptance (2026-12-26)

The owner accepted this change with the deviation above and it was merged into `claude/perf-program-20261226`. The frozen rule still reads as it did; it was not met, and was waived.

**Correction.** The deviation was put to the owner as 13 to 14 reads in flight. The test this card asked for on acceptance found **16**, exactly double the 8 of one gather, and no more over 6,000 random pages with random latencies. The owner was told after the merge. The test now fails above 16.
