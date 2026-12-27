# PERF-005 — callers that miss together wait for one read

Status: PLANNED (this section is committed before any product code for it changes)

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
