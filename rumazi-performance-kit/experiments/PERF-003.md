# PERF-003 — overlap the independent reads that open a Wall request

Status: **KEPT** (2026-12-26). Everything down to "Rollback" was written before any product code for it changed and has not been edited since, except this line; the results, the review and the decision follow it.

## User outcome and primary metric

Journey: Wall, For You, first page (`GET /api/wall?mode=for_you`, default limit 20). Same start and finish as PERF-001.

Primary metric: **serialized database round trips with the flag-row cache warm**, 20-item page, counted by `wallPerformance.test.ts`.

Companion metrics, each with its own rule:

- reads and writes for the page must not change at all (this experiment reorders work; it removes none);
- page content (`itemsSha256`, thread list) must be identical;
- the widest round (most calls in flight at once for one request) must not exceed the widest round the page already has.

Evidence class: STRUCTURAL (in-memory fake). A real-database or load result stays NOT_RUN until a target exists.

Minimum meaningful effect, frozen now: warm depth of the 20-item page falls by at least 5% from the PERF-001 level (35 → 33 or fewer), with reads, writes and page content unchanged.

## Baseline and evidence

Baseline: the program branch with PERF-001 merged. Round trace of the opening of the request, flag cache warm (unchanged by PERF-001):

| Round | Waits on | Issued by |
|---|---|---|
| 1 | `user_follows` | `loadViewerContext` — the follow graph |
| 2 | `trip_members` | `loadViewerContext` — trip membership |
| 3 | `profiles` | `loadViewerContext` — current city, home city, interests |
| 4 | `trips` | `loadViewerContext` — upcoming trip cities |
| 5 | `user_follows` | `loadViewerContext` — second-degree follows (needs round 1's result) |
| 6 | `compass_user_preferences` | `askedBy`, awaited after `loadViewerContext` returns |
| 7 | `wall_session_intents` | stored session intent |

## Hypothesis and expected ceiling

Rounds 1–4 take nothing from one another: each reads a different table by the viewer's id and writes a different field of the context. The function's own comment says so ("Each read below is independent"). Round 5 needs the follow set from round 1 and nothing else. Round 6 needs only the viewer's id.

Intervention (3a): start the four independent reads together and wait for all of them; then the second-degree read as now. Start `askedBy` alongside `loadViewerContext`.

Expected: rounds 1–6 become two rounds. Depth 35 → 31 (−11%). Ceiling for this stage: 6 → 2. Nothing is saved in reads.

Not in 3a, listed so they are not forgotten: the stored-intent read (round 7) and the four supplementary content families, which start only after the main candidate load although their inputs do not depend on it.

## What must stay true

- `followGraphKnown` is false exactly when the follow-graph read errors or throws; a partial graph is still used.
- A failed trip-membership read withholds trip-only posts (empty `viewerTripIds`), as now.
- The second-degree read uses the completed follow set, never an empty or partial-in-progress one, whatever order the four reads resolve in.
- One read failing or throwing does not stop or change any other; every warning is still logged.
- `currentCountry` stays null. No select list changes.

## Scope and dependencies

Owned: `artifacts/api-server/src/routes/wall.ts` — `loadViewerContext` and the one line that awaits it in the `/wall` handler. The census cites this file by line, so the change keeps every line where it is. One new test file. No schema, flag or response change.

## Frozen protocol

1. Equivalence: for every combination of the four reads succeeding, answering `{ error }`, or throwing, the context returned must deep-equal the one built by an oracle that awaits them one after another (the function as it stands now).
2. Ordering: with the follow-graph read made to resolve last, the second-degree read must still be issued with the full follow set.
3. Structural benchmark three times at the candidate; ledgers identical to each other; `itemsSha256`, thread list, reads and writes equal to the PERF-001 ledger; depth as predicted.
4. Existing Wall suites, citation checks and the type check pass.

Decision rule: KEEP if 1–4 pass and the primary metric meets the frozen effect; REVERT otherwise.

## Rollback

One commit; `git revert` restores the sequential reads.

---

## Result

Candidate commit `0190013caa`, plus the review follow-up `1fd242b983` (tests and evidence wording only). Evidence: `rumazi-performance-kit/evidence/PERF-003/`.

### Primary metric — STRUCTURAL (in-memory fake, seeded 150-post corpus, exact counts)

| 20-item For You page | Baseline (PERF-001, `f79f234e18`) | Candidate | Predicted |
|---|---|---|---|
| **Serialized depth, flag cache warm** | **35** | **31** (−11.4%) | 31 |
| Depth by page size 5 / 20 / 40 | 29 / 35 / 41 | 25 / 31 / 37 | |
| Depth with the context-thread stage off | 27 | 23 | |
| Depth, flags uncached (existing guard) | 60 | 56 | |
| Reads, flag cache warm | 74 | 74 | unchanged |
| Reads, flags uncached | 119 | 119 | unchanged |
| Writes | 150 | 150 | unchanged |
| Calls by table | — | identical | identical |
| Items carrying a thread; `itemsSha256` | 8 of 20; `f90166b3…0b85e` | identical | identical |
| Most reads held together in one round | 7 | 7 | must not grow |
| Reads held together in the opening round | 1 | 5 | |

Three candidate runs, ledgers byte-identical. The frozen rule asked for 35 → 33 or fewer with reads, writes and page content unchanged; the result is 35 → 31.

The opening of the request, before and after:

| Round | Before | After |
|---|---|---|
| 1 | `user_follows` | `user_follows` `trip_members` `profiles` `trips` `compass_user_preferences` |
| 2 | `trip_members` | `user_follows` (second-degree) |
| 3 | `profiles` | `wall_session_intents` |
| 4 | `trips` | |
| 5 | `user_follows` (second-degree) | |
| 6 | `compass_user_preferences` | |
| 7 | `wall_session_intents` | |

Not used: the benchmark's "modelled at 4 ms per round trip" line. It adds measured CPU time, which moved between about 3 ms and 27 ms across these runs with the host's load, so it is not comparable between them.

The same overlap now happens inside the loader for its three other callers (`GET /wall/live`, `POST /wall/session-intent`, the revalidate route). The benchmark measures only `GET /wall`; nothing is claimed for the others.

### Confirmation — LOCAL-DB

Twelve interleaved rounds against a real PostgreSQL and PostgREST on loopback, 240 measured requests a version (`rumazi-performance-kit/evidence/LOCAL-DB/`).

| | PERF-001 | PERF-001 + PERF-003 |
|---|---|---|
| HTTP requests to the database per page | 227 | 227 |
| p50 ratio, candidate ÷ baseline (95% interval by round) | | 0.97 (0.85 to 1.14) |
| p95 ratio | | 1.19 (0.78 to 1.71) |
| Rounds in which the candidate's p50 was lower | | 8 of 12 |

The request count is unchanged, as predicted: the change reorders reads and removes none.

**No latency change is demonstrated.** Both intervals span 1. That is what loopback should show: a round trip there costs well under a millisecond of network, so removing four of them is below this harness's noise on a shared machine. Whether the four round trips are worth milliseconds in production depends on the distance between the API and its database, which was not measured. A latency claim for this change needs a stack with real network latency (staging or a device): **NOT_RUN**.

## Checks

| Check | Result |
|---|---|
| The context equals the sequential loader's, and a context stated from the contract, in all 81 combinations of the four reads succeeding, being refused, or throwing; same reads issued | pass |
| The second-degree read is seeded by the complete follow graph, whichever read answers last, including a graph of two pages | pass |
| The loader does not return while any one of its four reads is unanswered (each held in turn; and with nobody followed) | pass |
| All four reads are in flight before any is answered; a read that throws does not stop the others | pass |
| The same test at the sequential loader | 89 of 91 pass; the two in-flight cases fail |
| Seven mutants (each read dropped from the join; only the follow graph awaited; `Promise.race`; handler awaiting in turn) | each fails at least one case |
| Structural benchmark with the lowered ratchet and the opening-round assertion; with the sequential loader restored; with the handler awaiting in turn | 9 of 9 pass; 1 fails; 1 fails |
| Wall-related registered suites, 60 files, on PERF-001 + PERF-003 | 1,017 pass, 0 fail |
| `tsc --noEmit` (product sources); the new test file compiled with the test settings | pass; pass |
| `check:doc-citations`, `citation-targets` (116/116), `citation-symbols`, `test-registration`, `test-runner-flags`, `census-integrity` | pass |

No line of `routes/wall.ts` moved (2,099 before and after; every hunk replaces a line with a line).

## Independent review

A separate reviewer, briefed to refute the change, found **no product defect**.

Held: behaviour is unchanged for every outcome of the reads, including asynchronous rejections and a failing second-degree read that it probed itself; the handler change cannot leave an unhandled rejection and returns the same error envelope; no other caller, cache, rate limit or test fake depended on the old order; the benchmark cannot invent an overlap, because sequential code cannot reach a second read while the first is held; no cited line changed meaning; no select list, filter or gate changed.

Found, and what was done:

| Finding | Action |
|---|---|
| **Four wrong versions passed the test**: dropping trip membership, location or upcoming trips from the join, or waiting for the follow graph alone. Each can return a context before a read answers, withholding trip-only posts from a member or losing the viewer's city | Fixed in the test: un-held reads now answer on a later turn of the event loop, and each of the four reads is held in turn while the loader is asserted not to have returned. All four now fail |
| The commit message attached the uncached read count (119) to the warm page | Stated correctly here: warm reads are 74, also unchanged |
| "Widest round 153 calls in flight" counted 150 inserts the fake never holds | Reworded: 153 calls are issued in that round; the most reads held together is 7, before and after |
| The fake does not hold writes, so depth is a read depth; a chain of awaited writes would be invisible | Recorded as a limit of the harness. Does not affect this change, which reorders reads only |
| The ledgers were written before two later test-only edits, and the baseline ledger headers name the pre-commit tree | Recorded in `comparison.json`; the integrated run on the program branch repeats the ledgers on the final bytes |
| No type-check output in the evidence folder | Added (`candidate.typecheck.txt`) |
| Three other callers get the overlap too | Stated above |

Differences that remain, none visible over HTTP: if one of the two opening promises rejects, the other's reads have already been issued and run to completion after the error response.

## Decision

**KEEP.** Protocol items 1–4 pass and the primary metric meets the frozen effect (35 → 31 against a threshold of 33). The threshold was not changed after the result.

The decision rests on the structural count the card froze, and on the change being behaviour-preserving and reviewed. It does not rest on a measured latency gain, because none was resolved. It is recorded on the scorecard as a depth reduction with latency unconfirmed.

What this leaves in the opening of the request: the stored-intent read (round 3) and the supplementary content families, as listed in the hypothesis section.
