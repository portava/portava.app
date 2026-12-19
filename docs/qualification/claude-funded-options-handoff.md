# Claude handoff · Payments evidence for optional Trail stops

December 16, 2026 · PR #832 · Starting point `7b2eca371`

**Priority** — Unblock the Trips comparison while continuing your existing RAB and Payments scope. Return a tested, server-only, read-only Payments interface and a synthetic example. Codex owns the reviewed visits, Trips wiring, comparison, consent and departure checks.

## Work in the existing owner

1. Inspect [trailFareAuthority.ts](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts), especially `personalFareExposure`, and its existing receipt, funding and reconciliation owners. Reuse equivalent work. If the interface is already available, provide the location, contract and test evidence.
2. For an authorized whole-Trail review, supply a consistent snapshot of current obligations for each payer and currency and the exact funded allocation lines eligible to be counted once. Identify separately which reserves and unrelated commitments are already reflected. Reviewed budgets and traveler reserves stay in Trips. Neither a missing balance nor an unknown processor outcome is a confirmed zero.
3. Match the [mounted fixture](../../artifacts/api-server/src/test/eventFailedReads.test.ts) under `app.locals.readTrailFundedOptions` and the [consumer](../../artifacts/api-server/runtime/trips-handoff/funded_options.py) in `reviewed_credits`. The server hook receives actor, device, item, version and evaluation time. Codex resolves the reviewed context and visits. The combined snapshot binds trip, request, surface, version, generation and quote. Use integer minor units, separate currencies, explicit completeness and freshness with `observed <= now < until`.
4. Supply `exposure[payer][currency]` and credit lines with `id, source_key, source_revision, source_receipt, quote, start, payer, currency, amount, receipt, line`. A line must match the reviewed cost of its allocation and already be included in exposure. The current comparison supports one whole credit per allocation. Return partial, uncertain, stale or ambiguous evidence as incomplete. Preserve pending and confirmed statuses and original receipts.
5. Test two payers, mixed currencies, unrelated holds, duplicate lines, exact and one-unit-short coverage, expired evidence, changed quote or payer, partial refunds, disputes and reconciliation after a lost acknowledgment. Demonstrate the read makes no financial writes and returns no other payer’s private data to clients or logs.

## Return to Codex

Provide a commit, the callable interface and required configuration, one synthetic input and output with independently calculated totals, exact local commands, results and any unsupported cases. Label provider and deployment evidence separately. Codex will wire [the existing reader](../../artifacts/api-server/src/lib/masterRanking/wholeTrail.ts) and rerun the same selection cases with both Pulse and Trips/Plan.

Keep your changes in Payments and its tests. Coordinate migration numbers before adding a migration. Telegraph uses 4339. Leave ranking in shadow mode, live rescue off and RAB release gates open. Existing owner decisions stand.
