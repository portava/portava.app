# Claude handoff for the remaining Payments failures

December 16, 2026 · Local Payments revision `2617f74b0` · Integration comparison `3018e0c44`

Continue on `claude/payments-funding-snapshot`. Keep the 34 passing funding tests and the new-worker chargeback fix. The combined replay ran six groups. The controls passed and five groups failed across the three tasks below. [Raw results with source hashes](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-picks/picks-combined-finance.log).

## Reproduce all three

Use Node 24 with the existing dependencies. This [local runner](verify-claude-payments.sh) runs every group even after a failure. Exit 1 means at least one group failed. The old handler is loaded from the separate integration checkout. Keep the two checkouts separate.

```sh
cd /Users/areyouok/build/rumazi-payments-snapshot/artifacts/api-server
sh /Users/areyouok/build/rumazi-pr832/docs/qualification/verify-claude-payments.sh
```

| Work in priority order | What the latest commit did | Acceptance |
| --- | --- | --- |
| [Verify optional visit receipts](claude-optional-receipts.md) | Fourteen altered receipts each received 60 units of credit. Six failed the original checks, five the identity checks and three the linked-booking checks. | Keep the original obligation counted. Withhold credit on conflicting terms or report an incomplete comparison. Retain valid credit exactly once. Check native and payment-instruction records. |
| [Keep settled Buddy disputes final](claude-booking-dispute-order.md) | A late opening changed both a won and a lost dispute back to disputed. Normal order passed. | After duplicates, retries and restart, won stays succeeded with no chargeback. Lost stays reversed with one chargeback. |
| [Recover earlier Trail losses](claude-trail-dispute-upgrade.md) | A new worker handled the loss once, including the retry after recorder upgrade. When the earlier worker acknowledged first, neither recorder order led to a ledger attempt on redelivery. | Reconcile stored losses without waiting for another delivery. Prove one balanced, durable posting after retries, competing workers and a lost reply. Preserve original receipts. Do not add automatic recovery from a Buddy. |

If recovery runs separately from webhook processing, keep the strict redelivery check as a pre-recovery control. Add a test invoking the recovery path and report its final balances and counts separately. A fake journal call alone cannot establish a durable posting.

The integrated checkout already has a different checksum for 4320. Rehearse both starting states locally and preserve the original migration history. Check both branches for a free forward migration number. Codex uses 4345 for Compass. There is no live migration approval in this handoff.

Return separate local commits, commands, logs, migration and rollback evidence, plus any remaining failure. Leave integration to Codex. Keep live rescue off, ranking in shadow mode and all RAB release gates open.

After the dispute changes, rehearse the [committed rollback and recovery of 4344](claude-4344-recovery.md) on disposable local data. Keep the six original groups and the new recovery result separate.
