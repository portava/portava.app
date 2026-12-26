# PERF-001 — skip context-thread gathering for a saturated window

Status: PLANNED (this section was committed before any product code changed)

## User outcome and primary metric

Journey: Wall, For You, first page (`GET /api/wall?mode=for_you`, default limit 20). Start: the request reaches the router. Finish: the response with a full, correct first page.

Primary metric: **serialized database round trips the page waits on, with the flag-row cache warm** (the "depth" counted by `wallPerformance.test.ts`, case "serialized depth with the flag cache warm"). It is an exact count, not a latency, and repeats to the integer on this machine at load average ~20.

Companion metrics: database reads and writes for the same page; the page's content (`itemsSha256` and the list of thread positions, kinds and labels).

Evidence class: STRUCTURAL (in-memory fake client, 150-post seeded corpus). No real database, network or device is involved. A real-database latency row stays NOT_RUN until the local PostgREST arm or a staging target exists.

Minimum meaningful effect, frozen now: the warm depth of the 20-item page falls by at least 5% (47 → 44 or fewer) **and** the page content is unchanged. A lower read count on its own does not pass.

## Baseline and evidence

Baseline commit `3ca1c42592` (release candidate `1f98dfd5fc` plus the PERF-000 harness). Raw output and ledgers: `rumazi-performance-kit/evidence/PERF-000/`. Three runs, identical ledgers.

| 20-item For You page | Baseline |
|---|---|
| Depth, flag cache warm | 47 rounds |
| of which the context-thread stage | 20 rounds (27 with the stage off) |
| Depth, flags uncached (existing guard) | 96 rounds |
| Calls, flags uncached | 353 = 203 reads + 150 writes |
| Items carrying a thread | 8 of 20, at positions 0, 1, 6, 7, 12, 13, 18, 19 |

Round trace (rounds 28–47): each feed item waits on one round of four reads (`trips`, `posts`, `hidden_gems`, `passport_memories`), one item after another.

## Hypothesis and expected ceiling

`attachContextThreads` (WallProjectionService.ts) computes `windowSaturated` for each item and then still awaits `gatherContextThread`. When the window is saturated, `selectContextThread` sets `visualOverload` on every candidate and the §9 gate refuses all of them, so the item can carry no thread whatever was read. The eight readers and their helpers (`readLiveClaimEnvelopes`, `keepFor`, `deriveGemProjection`, `onlySuggestable`, `isRentBuddyMasterEnabled`) were read for this card: none writes, counts or caches anything a later step depends on.

Intervention: when `windowSaturated` is true, push the item unchanged and do not gather.

Expected on this corpus: 12 of the 20 items are saturated, so 12 rounds and 48 reads go. Depth 47 → 35 (−25.5%), reads 203 → 155.

Ceiling: with the default window (2 threads per 6 items), at most 4 of every 6 consecutive thread-eligible items are saturated, so at most two thirds of the stage. Floor: a page on which few items earn a thread saturates rarely and saves close to nothing. Which case production is in depends on `wall_compass_handoff_enabled`: with it on, every item with a place and a city earns at least a Compass thread, which is the dense case.

Known behaviour differences, accepted in advance: a read that would have failed for a saturated item is no longer attempted, so its warning is no longer logged.

## Scope and dependencies

Owned files: `artifacts/api-server/src/services/wall/WallProjectionService.ts` (the attach loop only, lines after 537, below every cited line), a new unit test, and new ratchets appended to `wallPerformance.test.ts`. No schema, flag, client or API-shape change. No other experiment touches these lines.

## Frozen protocol

1. Equivalence: for each scenario below, the output of `attachContextThreads` must deep-equal an oracle that gathers for every item (the loop as it stands at the baseline). Scenarios: cap 0, 1, 2 and 3; window sizes 2 and 6; items with and without a place; an item that arrives already annotated; a window that reopens; a reader that fails; the flag off.
2. The avoided work is asserted directly: no read is issued for an item whose window is saturated, and reads are still issued for the others.
3. The structural benchmark is rerun three times at the candidate commit with the same command and corpus; ledgers must be identical to each other, and `itemsSha256` and the thread list must equal the baseline's.
4. Existing suites for the Wall route, projection and context threads, the citation checks and the type check must pass.

Decision rule: KEEP if 1–4 pass and the primary metric meets the frozen effect. REVERT otherwise.

## Rollback

One commit; `git revert` restores the previous loop. Nothing is persisted.
