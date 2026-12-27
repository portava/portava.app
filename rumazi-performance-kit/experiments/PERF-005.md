# PERF-005 — callers that miss together wait for one read

Status: ACCEPTED BY THE OWNER WITH A DEVIATION (2026-12-26): one clause of the frozen rule is not met; see the end. The plan below is unchanged since it was committed before any product code.

## Why now

1. **Measured contention.** Eight first pages started together on an empty flag cache issue 160 flag reads, 20 a page, none shared (STRUCTURAL, `flagCache.concurrentMiss` in `evidence/PERF-004/wall-structural.candidate.ledger.run1.json`). One page alone issues 20 cold and 1 warm.
2. **It blocks PERF-002 A.** Gathering two context items at once made both miss the promoted-scope list, one extra read on 149 of 400 seeded pages, so A failed its frozen rule.

This is not the largest stage of a warm page (that is still the context-thread stage). It is next because it is the measured blocker of the change that addresses that stage.

## Hypothesis

`readFlagRowRemembering` (`lib/featureFlags.ts`) and `loadPromotedScopes` (`lib/liveClaimRead.ts`) each remember a successful read, but two callers that miss at the same moment both read. If the second waits for the read in flight and then looks in the memory again, simultaneous misses cost one read.

**No answer is handed from one caller to another.** A waiter only waits, then runs the ordinary path. If the read in flight failed, threw, or was overtaken by an invalidation, nothing was remembered, so the waiter makes its own read, as today.

## Primary metrics and frozen rules

KEEP if all of these hold:

- Flag reads for eight cold pages started together: 160 → 30 or fewer (expected 27: 19 shared rows, plus one ranking-flag query a page that does not go through this cache).
- N simultaneous callers of the promoted-scope reader on an empty cache: N reads → 1.
- One page alone, cold and warm: reads, writes, depth, page hash, envelope and analytics rows identical to the PERF-004 candidate ledger.
- Every failure case below passes.

Latency: no claim unless measured on LOCAL-DB, interleaved, with the 95% interval of the p50 ratio wholly below 1.

## What must stay true

- The 15 s and 30 s bounds are not extended. A failed or thrown read is never remembered and never becomes another caller's answer. A kill switch still ENGAGES on its own failed read.
- A caller that asks after a flag write on this instance never waits for, or is answered from, a read begun before that write.
- Only clients that are remembered today take part. Every other client reads through on the same tick as before.
- Verified tokens and account state are **not** touched. They decide admission and get no shared wait here.
- Each caller gets its own copy of a row.
- A hung read costs a waiter at most 250 ms before it makes its own, and later callers stop waiting for that read. Memory held is one entry per read in flight.

## Known differences, stated before the result

1. When the shared read fails, a waiter's own read starts after that failure (at most 250 ms late), where today it would already have started.
2. When a read takes longer than 250 ms, waiters read for themselves: today's load, 250 ms later.
3. Extra promise ticks for remembered clients that miss.

## Frozen protocol

1. Unit cases for both readers: simultaneous misses; error; throw; hang; invalidation mid-flight; copy isolation; unremembered client.
2. Mutants: no wait; unbounded wait; settle before storing; waiter not re-reading after a failure; generation ignored.
3. Structural benchmark three times, ledgers identical apart from `concurrentMiss`; a ratchet on that figure.
4. Existing flag, auth-cache, live-claim, context-thread and Wall suites; type check; citation and registration checks.
5. Independent review.

## Scope and rollback

`lib/sharedMiss.ts` (new), the two readers, tests, one ratchet. No schema, flag, response or client change. One commit; `git revert` restores a read per caller.

## Result (2026-12-26)

| Frozen clause | Result | Met |
|---|---|---|
| Eight cold pages together: 160 flag reads → 30 or fewer | **24** (expected 27) | yes |
| N simultaneous promoted-scope callers: N reads → 1 | 10 → 1 | yes |
| One page alone, warm: identical to PERF-004 | identical | yes |
| One page alone, cold: **reads** identical | 20 → **17** flag reads; 94 → 91 reads | **no** |
| One page alone, cold: writes, depth, page hash, envelope, analytics rows identical | identical | yes |
| Every failure case passes | 22 of 22 | yes |

**The miss is in the favourable direction and is still a miss.** The plan assumed that one page never asks for the same row twice at once. It does: a second concurrent `readLiveClaims` in `LiveForYouService`'s `Promise.all` asked for `intel_live_label_crowd`, `intel_claim_projection_crowd` and `intel_capture_quick_signal` while an identical read was in flight. The reviewer traced those three. They are true duplicates, and the page is byte-identical without them.

The rule is not reworded. PERF-002 A was turned down on one extra read under the same kind of clause, so this is not waved through on fewer. The change is kept on its own branch, not integrated, until the owner accepts the deviation or asks for a new card.

## Independent review

No blocker, and the safety claims could not be refuted: no failed read is shared, every simulated failure still engaged its kill switch, no deadlock, no unhandled rejection. What it found:

1. **Major, a cost this card understated: the 250 ms is per read, not per request.** "At most 250 ms late" above holds for one flag. A request that asks for several flags in turn can pay it for each, when the database is failing or slower than 250 ms. In the reviewer's simulation (fake timers, not a benchmark) 60 staggered callers asking five kill switches in turn, each read failing after 600 ms, went from a median 3,004 to 4,256 ms, with no reads saved. Fifty simultaneous callers of one switch with 200 ms errors went from 201 to 402 ms. **Not fixed; part of what the owner is asked to accept.** A follow-up could stop waiting on a key for a short time after a failure or timeout.
2. The missed clause above.
3. The benchmark comment said 27 where the ledger says 24 (16 rows read once, 8 uncached ranking queries). Corrected, and the ratchet tightened from 30 to 24. The frozen rule stays 30.
4. "Only clients that are remembered today take part" is true of flag rows and **false of the promoted-scope list**. That memory was never keyed by client; simultaneous callers of any client now share the read as later callers already shared its result.
5. A caller that asks after a flag write has committed elsewhere, but before this instance is told, can be answered from a read already in flight. Its own read would have seen the write. This is inside the documented 15 s window.
6. Six of its mutants survived. Six tests or assertions were added; all six now fail (`evidence/PERF-005/mutants.txt`).

Not covered by the reviewer, run here in the real worktree: `authHotPathCache` (admin PATCH invalidation included), live-claim and context suites, 129 of 129; 231 related suites, 5,488 tests, no failure. Not run: the full API suite.

## Owner's acceptance (2026-12-26)

The owner accepted this change with the deviation above and it was merged into `claude/perf-program-20261226`. The frozen rule still reads as it did; it was not met, and was waived.
