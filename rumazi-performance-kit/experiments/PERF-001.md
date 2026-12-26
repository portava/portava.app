# PERF-001 — skip context-thread gathering for a saturated window

Status: **KEPT** (2026-12-26). Everything down to "Rollback" was committed before any product code changed and has not been edited since, except this line; the results, the review and the decision follow it.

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

---

## Result

Candidate commit `f79f234e18`, plus the review follow-up after it (tests, one comment; no behaviour change). Evidence: `rumazi-performance-kit/evidence/PERF-001/`.

### Primary metric — STRUCTURAL (in-memory fake, seeded 150-post corpus, exact counts)

| 20-item For You page | Baseline `3ca1c42592` | Candidate | Predicted |
|---|---|---|---|
| **Serialized depth, flag cache warm** | **47** | **35** (−25.5%) | 35 |
| Depth with the context-thread stage off | 27 | 27 | 27 |
| Depth by page size 5 / 20 / 40 | 32 / 47 / 67 | 29 / 35 / 41 | |
| Depth, flags uncached (existing guard) | 96 | 60 | |
| Reads, flag cache warm | 122 | 74 | −48 |
| Reads, flags uncached | 203 | 119 | 155 |
| Writes | 150 | 150 | 150 |
| Calls issued after the response | 0 | 0 | 0 |
| Items carrying a thread | 8 of 20 | the same 8, same kinds and labels | same |
| `itemsSha256` | `f90166b3…0b85e` | identical | identical |

Four candidate runs and three baseline runs; the ledgers within each set are byte-identical. The frozen rule asked for 47 → 44 or fewer with the page unchanged; the result is 47 → 35.

Two things in that table need saying plainly.

- **The uncached read prediction was wrong, in the conservative direction.** I predicted 203 → 155 and measured 203 → 119. Each skipped gather also saves three `feature_flags` reads when flags are not cached (81 → 45 on the page), which I had not counted: 12 × 3 = 36. With the flag cache warm, as in a running production process, the prediction of −48 reads holds exactly.
- **"The page is unchanged" means the `items` array.** `itemsSha256` covers `items` with the per-request `ranking.session` id masked. It does not cover `liveForYou`, `nextCursor` or `mode`. Nothing in this change can reach those fields (the stage only annotates items, and nothing after it reads the database), and the reviewer's 3,000-page differential found no difference in the stage's output, but the fingerprint itself is narrower than "byte-identical page". The benchmark's fingerprint is widened in a separate harness commit.

### Confirmation — LOCAL-DB (real PostgreSQL 17 + PostgREST on loopback, the repository's W146 harness)

Three runs per arm, interleaved baseline / candidate so drift in host load falls on both. 20 measured requests per run after 5 warm-up. Details and raw output: `rumazi-performance-kit/evidence/LOCAL-DB/`.

| First page, 150-post corpus | Baseline | Candidate |
|---|---|---|
| HTTP calls to the database edge, harness as committed (flags uncached) | 392 | 308 (−84 = 12 gathers × 7) |
| HTTP calls, flag cache on as in production | 275 | 227 (−48 = 12 gathers × 4) |
| p50 per run, harness as committed | 159 / 179 / 165 ms | 136 / 117 / 134 ms |
| p50 per run, flag cache on | 133 / 120 / 143 ms | 110 / 95 / 109 ms |

The call counts are exact and match the structural prediction. The candidate's p50 is lower than the baseline's in all six interleaved pairs. That is a loopback figure on a machine whose load average was 18–30 during the runs: it has no network, TLS, pooler or production data volume, and it is not a production latency.

### Where the saving does and does not apply

The structural corpus is the most favourable case: every post has a place and the Compass bridge is on, so every item is eligible and 12 of 20 are skipped. The saving needs at least three placed items inside six consecutive positions, the first two of which earn a thread. The independent reviewer measured the other cases:

| Case | Depth at 20 items | Depth at 40 items |
|---|---|---|
| The benchmark corpus (Compass bridge on) | 47 → 35 | 67 → 41 |
| Compass bridge off, viewer in a city the corpus covers | 47 → 35 | 67 → 55 |
| Compass bridge off, no item earns a thread | 47 → 47 | — |

**Production today is the last row.** It holds 15 published posts, one with a place, so no window can fill and this change saves nothing there yet. It removes a cost that appears as pages fill with placed posts; it is not a present-day production improvement and is not claimed as one.

## Checks

| Check | Result |
|---|---|
| Equivalence with the every-item loop: 14 hand-written scenarios and the flag-off case | pass |
| 400 seeded random pages (all eight thread kinds, 104 cluster threads): same page, same object identity, no write, no read the every-item loop did not issue | pass |
| Selector invariant: a saturated window yields no thread for any kind or policy | pass |
| Avoided work, by place and by exact count per table | pass |
| The same test at the baseline loop | 4 of 22 fail (the avoided-work cases) |
| Mutant: skip one slot early | 16 of 22 fail |
| Mutant: still reads the viewer's trips for a saturated item | 3 of 22 fail |
| Structural benchmark with ratchets; with the old loop restored | 9 of 9 pass; 2 fail |
| Full api-server `test` list, run directly | 53,294 pass, 0 fail |
| api-server `pretest` step | 3 failures in `mediaImageVariantsBuild.test.ts`, identical at the unchanged baseline (nested-worktree environment; see `evidence/PERF-000/baseline-inventory.md` §6) |
| `tsc --noEmit` (product sources); the new test file compiled on its own with the test settings | pass; pass |
| `check:doc-citations`, `citation-targets` (116/116), `citation-symbols`, `test-registration`, `test-runner-flags`, `census-integrity` | pass |

`typecheck:tests` exits 0 here but reports "0 diagnostics across 0 files", so it checked nothing in this setup; the new file was compiled directly instead.

## Independent review

A separate reviewer, briefed to refute the change, examined semantics, side effects, callers, tests, the measurement and the repository rules.

Held: a saturated window can yield no thread through any path, including the §21 cluster candidate; the gather only reads; the only production caller reads nothing from the database after the stage; the benchmark numbers, which the reviewer reproduced with its own in-process transport and its own copy of the old loop; the citation rules. Its 3,000-page differential found identical output and no write.

Found, and what was done:

| Finding | Action |
|---|---|
| The saving is zero in production today | Stated above and in the scorecard; no production claim is made |
| "Byte-identical page" overstates a fingerprint of `items` only | Wording corrected here; fingerprint widened in a separate harness commit |
| The avoided-work test saw only reads that name a place; a loop that still read the viewer's trips for saturated items would pass | Exact per-table count added; that mutant now fails 3 cases |
| Hand-written scenarios earn only three of the eight thread kinds, and never a cluster thread | The reviewer's seeded generator is now a test in the repository (400 pages, every kind) |
| One assertion required a pre-annotated item to come back as the same object, which is not an invariant | Replaced by comparing object identity with the every-item loop; open-window and full-window pre-annotated scenarios added |
| The benchmark corpus never exercises live-label reads, Rent-a-Buddy or strip dedup | Pre-existing limit of the corpus, recorded; depth per skipped item is unaffected, reads per skipped item are under-counted |
| Evidence gaps: no captured check output, card still PLANNED, read-count gap unexplained | Captured (`candidate.check_*.txt`, `candidate.typecheck.txt`), and written above |
| A code comment said "up to four round trips per item" | Corrected: four or more reads, in one to three round trips |

Observable difference that remains, accepted on the card in advance: warnings that a failed read for a saturated item used to log are no longer logged, because the read is no longer made.

## Decision

**KEEP.** Protocol items 1–4 pass and the primary metric meets the frozen effect (47 → 35 against a threshold of 44). The threshold was not changed after the result.

Follow-ups this leaves: the remaining eight rounds of the stage (PERF-002), and the corpus limit in the review table.
