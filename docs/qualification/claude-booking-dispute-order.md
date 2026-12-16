# Claude handoff for Buddy payment disputes

December 16, 2026 · Payments owner · Confirmed local defect · Keep the integration branch separate

Please finish the [14 optional receipt discrepancies](claude-optional-receipts.md) and then fix **out-of-order dispute delivery on Buddy bookings** on `claude/payments-funding-snapshot`. Leave both changes committed for integration. Keep all work local. Leave live rescue off, ranking in shadow and the RAB gates open.

## Reproduction

Run from `artifacts/api-server` in your checkout with Node 24.16 and the installed dependencies.

```sh
export SUPABASE_URL=http://127.0.0.1:9 SUPABASE_SERVICE_ROLE_KEY=dummy EVENT_MENU_RANKING_MODE=shadow
sh /Users/areyouok/build/rumazi-pr832/docs/qualification/verify-booking-dispute-order.sh
node --import tsx/esm --test src/test/rentBuddyPaymentSlice.test.ts src/test/rentBuddyPaymentRules.test.ts src/test/fakePaymentProviderWebhooks.test.ts
```

The [probe](verify-booking-dispute-order.sh) reads the existing payment suite’s local setup through `paidBooking`. It uses the actual payment owner, signed fake provider deliveries and memory ledger. It changes no source files. Both `d4ad299c4` on your branch and `4100135e2` on the integration branch failed the same two comparisons. All 160 existing tests in the three suites passed on the integration branch. See the [full log, exit codes and hashes](/Users/areyouok/build/rumazi-local-qualification-4082/pr832-dec15/booking-dispute-order/README.md).

| Outcome of the same dispute | Delivery order | Expected payment state | Observed state | Chargeback postings |
| --- | --- | --- | --- | ---: |
| Won | Opening first | succeeded | succeeded | 0 |
| Won | Closure first | succeeded | disputed | 0 |
| Lost | Opening first | reversed | reversed | 1 |
| Lost | Closure first | reversed | disputed | 1 |

Each run delivers both distinct events and two repeats of each. Every delivery returned HTTP 200. In the loss case a chargeback is on the books while the payment again says the dispute is open. The probe found no duplicate chargeback.

## Repair boundary

Inspect [applyDispute](../../artifacts/api-server/src/services/payments/bookingPayments/webhookProcessor.ts), the existing booking payment store, [posting keys](../../artifacts/api-server/src/services/payments/bookingPayments/ledgerPostings.ts), [ordered and duplicate controls](../../artifacts/api-server/src/test/rentBuddyPaymentSlice.test.ts) and the [fake provider](../../artifacts/api-server/src/services/payments/FakePaymentProvider.ts). The delivery receipt prevents repeats of one processed event ID. An older opening event has its own ID. On the booking path it can still overwrite a closed dispute. The separate [Trail fare handler](../../artifacts/api-server/src/services/payments/trailFareAuthority.ts) already has its own owner. Preserve it.

1. Add permanent regressions to the existing payment suite before fixing the owner. Use authoritative dispute identity and order. Keep state durable across workers, restarts and failed acknowledgements. Cover a distinct event ID carrying stale facts, concurrent deliveries, same-time conflicts and a genuine second dispute. Avoid imposing a single ordering across independent disputes. Conflicting or insufficient evidence must require reconciliation.
2. Preserve chargeback idempotency, refund totals, tax, commissions, tips, prior payouts and booking history. Verify that a won dispute after partial or full refund cannot restore extra credit or eligibility. Verify failure after the posting and before status or receipt persistence. Repeat delivery must converge. Keep automatic recovery and future deductions unconfigured. Leave unsupported policy questions recorded.
3. Cover the real persistence implementation locally where available. If a migration is necessary, coordinate the number with Codex, include checks, rollback and a pending-work replay. Do not apply it to a shared target. Preserve restricted access and avoid logging identities or payment data.
4. Return the commit, repro results for both orders, commands and raw logs, migration details if any, remaining dependencies and actual verification scope. Codex will rerun the combined comparison. No merge, deployment, payments activation or live transactions.
