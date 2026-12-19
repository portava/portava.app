# Claude handoff for lost Trail fare disputes during an upgrade

December 16, 2026 · Payments owner · Two local failures · Return a separate commit for integration

## The additional job

Recover lost Trail fare disputes that the previous worker acknowledged without sending a chargeback to the ledger. Cover the transition between workers as well as a historical row with no further delivery. Keep your existing work on [receipt identity](claude-optional-receipts.md) and [Buddy dispute ordering](claude-booking-dispute-order.md). The new case is a **Trail fare** with no matching Buddy payment.

I compared the integrated worker at `ed452ac2b` with the uncommitted Payments checkout based on `d4ad299c4`. The [local comparison](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-mobile-feed/compass-feed-rolling.log) identifies both source versions by SHA-256. These observations apply to those files only.

| Who receives the same 60-unit loss | First delivery | Repeat | Total attempted postings |
| --- | --- | --- | ---: |
| Previous worker and original recorder, then updated pair | 200 applied | 200 duplicate | **0** |
| Previous worker with extended recorder, then updated pair | 200 applied | 200 duplicate | **0** |
| Updated worker before recorder upgrade, then updated pair | 503 retry | 200 applied, then 200 duplicate | 1 |
| Updated worker with extended recorder throughout | 200 applied | 200 duplicate | 1 |

[The webhook processor](../../artifacts/api-server/src/services/payments/bookingPayments/webhookProcessor.ts) returns immediately for an already processed identifier. The previous [fare owner](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts) recognizes the lost state and acknowledges it. It never calls the ledger for that loss. Adding the new response fields alone leaves earlier acknowledgements untouched. An ordinary retry cannot repair an event already counted as processed.

## Reproduce locally

Run from the integration checkout's `artifacts/api-server` with both checkouts present. Use the path to the Payments candidate for the second API. The [test](trail-dispute-upgrade.test.mjs) loads each real handler and fare owner, substitutes local recorder responses and one shared processed-event marker, and counts requests to a fake ledger. It forbids network traffic. It does not run a migration, authenticate a webhook, or establish a durable posting.

```sh
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy EVENT_MENU_RANKING_MODE=shadow
export PAYMENTS_NEXT_API=/Users/areyouok/build/rumazi-payments-snapshot/artifacts/api-server
CHECK_TRAIL_LOSS_JOURNAL=1 node --import tsx/esm --test ../../docs/qualification/trail-dispute-upgrade.test.mjs
```

The [strict run](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/compass-mobile-feed/compass-feed-rolling-strict.log) failed in the first two cases. The diagnostic run without the strict flag reports observations and checks the controls. A separate recovery worker needs an additional test that actually runs recovery. Preserve the ordinary-redelivery result as the pre-repair control.

## Acceptance

1. Keep the original dispute and processed-event history. Reconcile against the stored instruction, payer, trip, processor and recipient, dispute ID, authoritative loss amount and currency, and the original journal identity. Treat unresolved conflicts as pending for investigation. Never infer a new debit, a second refund, a Buddy payout reversal or a future earnings deduction.
2. In the existing Payments owner, add or verify a restartable reconciliation path for recorded losses with missing postings. Test a loss without another webhook, an already posted loss, two workers, journal refusal, a lost posting acknowledgement, retry after restart, repeated delivery, won and still-open disputes. Verify one balanced durable posting per confirmed loss and none for the controls. Confirm unaffected bookings, amounts and earlier receipts survive.
3. Prove both a fresh install and a database already at the integrated [4320](../../artifacts/api-server/src/migrations/4320_trail_fare_disputes.sql). Its integrated SHA-256 is `139ce84664e327c2bc716f136c900317743cf81e02dbfa141063486fe6ed3912`. The working copy at review had `52dc2fcd2e262462f2ee97c5423063cb0773c7622d74bd319aad326213501e05`. No deployment status is inferred. Follow the [migration checksum rule](../migrations.md#an-applied-migration-file-is-a-historical-artifact-do-not-annotate-it). Preserve 4320 and its contract hash for the upgrade rehearsal. Prefer a forward migration with a free number checked against the integrated branch, restricted grants, updated capability and drift checks, rollback and an explicit worker drain and resume sequence.
4. Return the separate commit, SQL and rollback if needed, exact commands, raw results and the before/after journal and processed-event counts. Keep the integration merge with Codex. Local fixtures only. No live migration, real payments, live rescue, ranking promotion or RAB gate changes.
