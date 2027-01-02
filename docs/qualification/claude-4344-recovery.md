# Claude follow-up · Reapply 4344 after a committed rollback

December 16, 2026 · Payments and Buddy disputes · Local disposable PostgreSQL only

Continue in the existing Payments checkout on `claude/payments-funding-snapshot`. This extends the [six existing check groups](claude-payments-recheck.md). Preserve E1–E6 and the existing payment, receipt and ledger owners. Leave integration to Codex. No shared or live migration, provider action, Buddy recovery, gate change or branch merge.

## What needs proving

At inspection the working files were uncommitted on top of `2617f74b0`. Check the latest files before changing anything. This is a source review. The full sequence below has no recorded execution result yet.

* In `artifacts/api-server/src/test/db/rabPaymentDisputeEvidence.db.test.ts`, E6 runs the rollback body inside a transaction and explicitly undoes it. That checks removal and restoration, without a committed interval for the old worker.
* The rollback in `db/rollback/2026-12-16-4344-rab-payment-dispute-evidence-rollback.sql` deliberately keeps the evidence column. Preserve it.
* In `artifacts/api-server/src/migrations/4344_rab_payment_dispute_evidence.sql`, the original migration adds `disputes` unconditionally. It adds the constraints before running the replay. A blind rerun can fail on the retained column. Reinstalling only the constraints can fail on a state the older worker changed while they were absent. The current replay skips a loss reference already present in the evidence.

## Acceptance

1. In an isolated local copy, apply the original chain and seed a won dispute, a posted loss and an unresolved dispute. Capture payment IDs, accepted evidence, receipt IDs, journal keys, entry counts and balances. Use synthetic records only.
2. Execute the rollback through its own commit, reconnect and verify that earlier evidence and journal entries survived. Run the genuine older worker during this interval. Deliver a stale opening after closure, a duplicate loss, a new loss and a conflicting report. Simulate a lost acknowledgement and restart.
3. Supply and test a reproducible forward recovery procedure for this retained-column state. Preserve migration history. Check column shape, grants and ownership before reuse. Fail safely on incompatible definitions. Restore the functions and grants, reconcile only provable facts, quarantine contradictions for review and validate both constraints. Exercise the no-drift and changed-state paths separately. An unresolved inconsistency must be visible and must prevent an unsafe rollout.
4. Run recovery again, then race two workers on a duplicate. Prove that each established loss has exactly one balanced journal transaction and an established win has no chargeback. Verify that previously accepted facts, original payments, payouts and receipts survive. Confirm that an ambiguous record stays unresolved, with no new deduction or payout reversal. Repeat the access checks with client, service and replay-owner roles.
5. Return a separate local commit, exact commands, dependency versions, checksums, sanitized logs and the before/after totals. Include the [combined runner](verify-claude-payments.sh) results and any remaining failures. Separate the original rollback check from this committed recovery rehearsal. Keep live rescue off, ranking in shadow mode and all RAB gates open.

## Reviewed working files

| File | SHA-256 |
| --- | --- |
| Migration | `8959f40578442beabcd75a5ed0f399b6a1a979983c19da60250f855e8dfd5745` |
| Database tests | `4ee747538bc81ee962402779e4803a7bae579bdce041c610b17e2677e98e39c4` |
| Rollback | `1af9fe59df0df9164b4a5d6a6de6745c568c6f43f588de5fb74dbb9c79cf8690` |
