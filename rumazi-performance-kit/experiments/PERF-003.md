# PERF-003 — overlap the independent reads that open a Wall request

Status: PLANNED (this section was written before any product code for it changed)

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
