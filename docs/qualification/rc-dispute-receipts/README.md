# Lost disputes and payout receipts

Roadmap 78, the dispute part. Branch `claude/rc-dispute-receipts`, from `e124fac18b028d71a3de2d4c861ae5f88a12c94d`, merged up to `94468d1136ae7b6bc1b85fd16e913525513d7404`.

**The release branch has an older version of this.** It contains `01b7a9b72`, where a refusal of the second request records the payout as failed and lets its charges go, although the first request may have paid. Two P11 cases reproduce that on its code at `f65e455f8`, and `payouts.ts` is the same at `94468d113`. Do not start payout runs from it without the rest of this branch.

Synthetic people and throwaway PostgreSQL databases only. Nothing here was deployed, and no real charge, message or shared database was touched. Payments are in test mode by constraint (`livemode = false`), and the Buddy gates stay as they were.

## Read first: this payout worker and the one in PR 827 must not run on one database

[portava/portava.app#827](https://github.com/portava/portava.app/pull/827) (open, against `main`) adds migration 4082 and its own clock for the same question: how long ago was the provider first asked for this payout? It keeps it in `first_dispatch_attempted_at`. This branch has no migration, so it keeps it in the row it has: `failure_code = 'no_answer_recorded'`, with `updated_at` as the time.

With 4082 applied to a throwaway copy, neither worker sees the other's clock:

| State | What happens |
|---|---|
| This worker asked 30 hours ago | 4082 answers `first`, so its worker could send the payout again |
| 4082's worker asked 30 hours ago | The row has no marker, so this worker could send the payout again |
| Both marks on one row | Each 4082 claim restarts this worker's window |

These rows were measured on the version of this branch at `01b7a9b72`. The mark has the same meaning now.

When the two lines meet, keep one clock. `first_dispatch_attempted_at` is the better one because nothing can move it. For rows that carry both, the earlier time wins. Both workers then use the same 23 hours.

Task 6's proposal F (`docs/qualification/migration-crosswalk-dec18/proposals/f-one-payout-clock.sql`, not applied) lets each mark set the other. One thing to settle first, from reading it: this worker takes its mark back when the first request was turned away before it was taken. F keeps its own clock then, so a payout nobody sent could no longer be sent 23 hours after that.

## Before this ships

The previous worker wrote the time of the last request, not the first. So a payout it left marked may be older than it looks.

1. Stop payout runs.
2. Run the report below. Look up every `payout_outcome_unknown` at the provider, by the payout's id in the request's metadata.
3. Have the provider send its event again for each one it did make. Only then start payout runs with this worker.

## What was wrong

| Case | What the base does | Now |
|---|---|---|
| A dispute is lost while the payout is on its way, and `paid` arrives second | The journal refuses the payout, nothing is recorded, and the event is retried until the provider gives up. The row says `in_transit` for good. | The row says `paid`. The missing booking is named `payout_paid_not_booked`, and any later delivery or run books it once the journal takes it. |
| The provider says `paid`, then `failed` (Stripe does this when a bank sends money back) | The charges are let go, but the journal still says the Buddy was paid. Their next payout is refused by the journal. | The booking is reversed once, then the charges are let go. |
| `failed` is handled by a second worker while the first is still booking `paid` | The booking stays, for a payout that failed. | The first worker sees it and reverses its own booking. |
| The worker stops after recording a failed payout, before letting its charges go | Every later delivery is `stale`. The charges are never paid out. | The next delivery, or running the payout again, lets them go. |
| A second report about a failed payout arrives after its charges were planned again | The charges are taken out of the new payout, and could be paid a third time. | Only charges still in the failed payout are let go. |
| The answer to a payout request was lost, and it is run again more than a day later | The provider may have forgotten the request. It pays twice, or refuses, and the refusal is recorded as the outcome. | It is not asked again. The result is `outcome_unknown`. Asking again in between does not restart the day. |
| Asked a second time, the request is refused or declined | The payout is recorded as failed and its charges are let go, although the first request may have paid. | It stays `payout_outcome_unknown` and keeps its charges, whatever the refusal says. Only the provider's record settles it. |
| The first request is turned away before it is taken: a rate limit, or a market that is off | The mark stays, so the charges can be neither refunded nor held back. | The mark is taken back, unless another worker has asked since. |
| Finance reverses a payout's booking by hand | Nobody looks, and the next report can book the same money back twice. | A reversed posting does not count, and one whose reversal was reversed does. If the two postings do not cancel out, the payout is named and left to a person. |
| `paid` arrives after the payout was recorded failed and its charges were planned again | The old row turns `paid` beside the new payout. | Refused and kept as an unprocessed event, for a person to reconcile. |

Stripe's own pages for the two provider facts used here: [payouts](https://docs.stripe.com/api/payouts/object) ("Some payouts that fail might initially show as `paid`, then change to `failed`") and [idempotent requests](https://docs.stripe.com/api/idempotent_requests) (keys can be removed once they are at least 24 hours old).

## Which record is authoritative

| Question | Authoritative | Not evidence of it |
|---|---|---|
| Did the service happen, or did the carrier confirm? | The booking row (`rent_buddy_bookings`), or `trail_fare_bookings` with the carrier's receipt. A dispute, a loss and a payout change neither. | The payment's state |
| What was taken from the payer? | `amount_captured_minor` and `amount_refunded_minor` on the payment, and the journal's `capture` and `refund` entries | The booking's `payment_status`, which is a projection |
| What did the issuer decide? | Buddy: `disputes.<ref>.accepted` (4344). Trail: the closed rows of `trail_fare_disputes` (4320). | The payment's state alone. `payment_webhook_events` holds ids and outcomes, not content. |
| Was the loss booked? | One `chargeback` transaction: `rabpay:<payment>:dispute:<ref>:lost`, or the fare's key in scope `trail_fare`, and no reversal of it | `reversed` on the payment |
| Was the payout asked for? | `requested` or later. A `planned` row with `no_answer_recorded` was first asked for at `updated_at`, and nobody knows the answer. | A `planned` row alone |
| Did the payout arrive? | The provider's signed event, kept in the payout's `last_snapshot` with its `payout_ref` | `requested` |
| Was the payout booked? | `rabpayout:<payout>:paid`, with no `rabpayout:<payout>:returned` and no reversal that still stands | `paid` on the payout row |
| What is somebody owed? | The sum of their journal entries in that currency. `payment_account_balances` must equal it. | An earnings estimate |

## The history of a loss after a confirmed service

Ana pays USD 44.00: 40.00 service and 4.00 tax. Commission is 4.00, so 36.00 is the Buddy's.

| Step | Buddy payable | Booking | Payment | Payout |
|---|---|---|---|---|
| Captured | +36.00 | confirmed | `succeeded` | |
| Completed, dispute window over, planned | 36.00 | completed | `succeeded` | `planned` |
| Payout paid | −36.00 → 0 | completed | `succeeded` | `paid` |
| Dispute opened | 0 | completed | `disputed` | `paid` |
| Dispute lost | −44.00 → −44.00 | completed | `reversed` | `paid` |

If the loss is booked first, the Buddy stands at −8.00 and the journal refuses the 36.00 payout: 3822 lets only a chargeback take a payee below zero. The provider has still paid it. That is the state now recorded as `paid` and not booked.

For a trail fare the loss debits the payer's receivable instead, and no payee is involved. The instruction, the booking and the carrier's record stay as they were, row for row (`trailPaidReconciliation` D4).

## What is proven, and where

`rabPayoutReceipts.db.test.ts` runs each step in a separate worker process and kills it inside a step. `rabLostDisputeReconciliation.db.test.ts` runs on its own copy of the database. Amounts are read from the journal, because the fake provider reports disputes without moving a balance.

| Asked for | Cases |
|---|---|
| Duplicate and out-of-order callbacks | P1, P4, P6, P7, P8, P9, P13, L1 |
| Lost acknowledgement after commit | P9 (loss), P2 (payout event), P10 (payout request) |
| Simultaneous reconciliation | P12 (eight deliveries beside two payout runs), P14 (`paid` against `failed`) and D4 (a trail loss heard twice), each held at a lock until the workers are inside together; L1 (deliveries in separate processes while two replays keep running) |
| Restart during payout | P2, P3, P5, P10, P11, P15 |
| Money posted once, balanced per currency | L1 (USD, EUR, JPY), L2, P16, and every case above by reading the journal |
| Unresolved when evidence is missing | P7, P10, P11, P13, L3, L4 |
| Rollback on populated data, and refusals | L5, L6, E6, E5 |

The payout clock has its own cases in `rentBuddyPaymentSlice.test.ts`: asked at hours 0 and 20 and run at hour 30, stopped before sending, turned away by a rate limit or a closed market, refused in five ways when asked again, refused while another worker's request was taken, and two runs at once. The age check after the mark, and its two cases, are Codex's from `d31ff218a`.

## Results

`$SUITES` is the list under "For Codex". Each suite ran on its own clone of a database with all migrations replayed.

```bash
LOCAL_DB_URL=<throwaway database> node --import tsx/esm --test --test-concurrency=1 $SUITES
```

The same suites and fixtures also ran over the service code and rollback scripts of `6b60c992b`, which has none of this work, and of `f65e455f8`, which has the first part of it.

| Suite | `6b60c992b` | `f65e455f8` | This branch |
|---|---|---|---|
| `rabPayoutReceipts` (new) | 18 of 27 fail: P2 to P8, P10, P11 (three), P12, P13, P14, P15 (two) and P16 (two) | 4 fail: P11 (two), P16 (two) | 27 pass |
| `rabLostDisputeReconciliation` (new) | L5 and L6 fail: the rollbacks refuse nothing | L5 and L6 fail: the older scripts also refuse over a loss reversed by hand or owed by an erased account, and nothing could clear that | 6 pass |
| `rabPaymentDisputeEvidence` | E6 fails | 9 pass | 9 pass |
| `rentBuddyPaymentSlice` | 14 of 208 fail | 10 fail | 208 pass, and the 3 that came with the last merge |
| `rentBuddyPaymentLedgerBinding` | 1 of 13 fails | 1 fails | 13 pass |

| Suite | This branch |
|---|---|
| `trailPaidReconciliation`, `paidDayViews` | 8 and 11 pass. Their new cases, D4 and E5, record what already held and test the proposal, so they pass on the old code too. |
| `rabPaymentDisputeRecovery`, `trailFareChargebackRecovery`, `trailFareRollbackReceipt`, `trailFareDisputes` | 10, 11, 4 and 6 pass |
| `rabRefundPayoutClaims` | 14 pass |
| `rentBuddyDepositZero`, `rentBuddyPaymentRoutes`, `trailFundingSnapshot`, `fakePaymentProvider`, `fakePaymentProviderWebhooks` | 13, 15, 56, 56 and 23 pass |
| `eventFailedReads` | 216 pass. Two earlier runs on an overloaded computer lost a local HTTP connection in one case. |

These are local runs. The pull request links the GitHub Actions runs, which are the ones to rely on.

## Unresolved results

`artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql` is read only and is run by the database owner. It prints three results, and its header explains each name:

1. what is unresolved about disputes, payouts, Buddy refunds and events, with the record, the provider's reference and the amount
2. what is only waiting or to be looked up: open disputes, and events that matched nothing
3. the journal per currency and account type, entries beside stored balances

`POST /admin/rent-a-buddy/payouts/execute` answers with an `unresolved` field when it knows something is open: `payout_outcome_unknown`, `payout_paid_not_booked` or `payout_not_settled`. Running an ended payout again finishes what can be finished.

## Rollback

**The code.** There is no migration, so the code goes back by reverting the merge. First run the report. Do not revert while it lists any of these:

- `payout_outcome_unknown`: the previous worker has no time limit and would send the request again. Look each one up at the provider first.
- `payout_paid_not_booked`, `payout_ended_not_reversed` or `charge_in_ended_payout`: the previous worker answers `stale` to those deliveries, and nothing would finish them.

**4347**, then **4344**, each only if its previous worker must run again:

1. Run the report once, before the first script, and settle what it lists. It needs both migrations, so it stops working after the first script. An `event_not_processed` line whose payout or dispute is settled does not stand in the way.
2. For 4347, run `recoverTrailChargebacks.ts` until nothing is owed. That command reaches only the CI project today.
3. Run the script in `db/rollback`. It is one transaction, and can be run twice. Between the two, `SELECT * FROM public.rab_dispute_findings()` still lists the Buddy losses.
4. To come back, apply the same migration files again, both of them, then run the report.

| Script | Refuses, changing nothing | Runs, with a warning that counts them |
|---|---|---|
| 4344 | an accepted loss that was never booked | held contradictions, and a loss that was booked and then reversed |
| 4347 | a loss still owed by a payer who has an account; a recorder that is neither 4347's nor 4320's | held losses, a loss that was booked and then reversed, and a loss owed by an erased account |
| Receipt proposal, both ways | any definition other than the two it knows | |

A loss owed by an erased account cannot be booked by the recovery, now or later. Refusing over it would block the rollback for good.

## The receipt proposal

`rab_lost_dispute_receipt.sql` is still a proposal with no number. Codex assigns one; it has to come after 4344. It now says `returned_by_issuer` only when every loss is booked and nothing is open or contradicted. Otherwise the receipt keeps saying `issuer_dispute`. A chargeback that was reversed no longer counts.

## For the owner to decide

1. **Who carries a loss** that lands while a payout is on its way, or after it was paid. Until then the Buddy's balance is below zero and the payout is not booked.
2. **Whether later payouts are reduced** by what a Buddy already owes. Today they are planned and sent in full, and the journal refuses to book them. The report shows this as `payouts_exceed_payable`.
3. **Whether one disputed charge should hold the whole month.** Today every charge planned with it waits.
4. **Whether a held contradiction, or a loss owed by an erased account, should stop 4344 or 4347 from being rolled back**, and who settles one. The existing recovery tests require that a contradiction does not.
5. **What settles `payout_outcome_unknown`** when the provider's event never comes. Somebody has to look the payout up at the provider, and there is no command for recording the answer. This also covers payouts that were never made: a first request that got lost and a second that was declined, or two runs at once that were both turned away. Their charges wait too, because nothing here can tell them from a payout that left.

Separately, and not touched here: whether a trip may still depart on a fare whose charge was lost.

## For Codex

- **Suites to register.** New: `rabPayoutReceipts.db.test.ts` and `rabLostDisputeReconciliation.db.test.ts`. `REQUIRED_DB_SUITES` and its pins are unchanged.
- **Census acknowledgement.** `check:census-freshness` is red until Codex accepts `paidDayViews.db.test.ts`, `trailPaidReconciliation.db.test.ts`, the two new suites, and the receipt proposal with its rollback.
- **Already red on the target branch.** `check:citation-targets` (130 against a ceiling of 126) and `check:citation-symbols` (32 against 29) give the same counts with and without this change.
- **`d31ff218a`.** Its age check and its two tests are in this branch. `payouts.ts` was merged by keeping this branch's side.
- **Trail disputes.** A dispute for an amount that does not fit its fare is refused and retried, and nothing is stored. A lost dispute cannot be booked once the payer's account is erased. Both need a migration to 4320 or 4347.
- **Trail refunds.** A refund can be sent after a loss is recorded, because the credit path (4285) does not look at disputes.

## Still to check outside this branch

- Stripe test mode: a payout that goes `paid` then `failed`, and a dispute closed as lost on a connected account, through the real webhook endpoint.
- The report and both rollback scripts on a copy of the hosted database, as its owner.
- No device check is needed: no app screen changed.
