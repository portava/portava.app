# Lost disputes and payout receipts

Roadmap 78, the dispute part. Branch `claude/rc-dispute-receipts`, from `e124fac18b028d71a3de2d4c861ae5f88a12c94d`.

Synthetic people and throwaway PostgreSQL databases only. Nothing here was deployed, and no real charge, message or shared database was touched. Payments are in test mode by constraint (`livemode = false`), and the Buddy gates stay as they were.

## What was wrong

| Case | What the base does | Now |
|---|---|---|
| A dispute is lost while the payout is on its way, and `paid` arrives second | The journal refuses the payout, nothing is recorded, and the event is retried until the provider gives up. The row says `in_transit` for good. | The row says `paid`. The missing booking is named `payout_paid_not_booked`, and any later delivery or run books it once the journal takes it. |
| The provider says `paid`, then `failed` (Stripe does this when a bank sends money back) | The charges are let go, but the journal still says the Buddy was paid. Their next payout is refused by the journal. | The booking is reversed once, then the charges are let go. |
| The worker stops after recording a failed payout, before letting its charges go | Every later delivery is `stale`. The charges are never paid out. | The next delivery, or running the payout again, lets them go. |
| A second report about a failed payout arrives after its charges were planned again | The charges are taken out of the new payout, and could be paid a third time. | Only charges still in the failed payout are let go. |
| The answer to a payout request was lost, and it is run again more than a day later | The provider may have forgotten the request. It pays twice, or refuses, and the refusal is recorded as the outcome. | It is not asked again. The result is `outcome_unknown`. |
| `paid` arrives after the payout was recorded failed and its charges were planned again | The old row turns `paid` beside the new payout. | Refused and kept as an unprocessed event, for a person to reconcile. |

Stripe's own pages for the two provider facts used here: [payouts](https://docs.stripe.com/api/payouts/object) ("Some payouts that fail might initially show as `paid`, then change to `failed`") and [idempotent requests](https://docs.stripe.com/api/idempotent_requests) (keys can be removed once they are at least 24 hours old).

## Which record is authoritative

| Question | Authoritative | Not evidence of it |
|---|---|---|
| Did the service happen, or did the carrier confirm? | The booking row (`rent_buddy_bookings`), or `trail_fare_bookings` with the carrier's receipt. A dispute, a loss and a payout change neither. | The payment's state |
| What was taken from the payer? | `amount_captured_minor` and `amount_refunded_minor` on the payment, and the journal's `capture` and `refund` entries | The booking's `payment_status`, which is a projection |
| What did the issuer decide? | Buddy: `disputes.<ref>.accepted` (4344). Trail: the closed rows of `trail_fare_disputes` (4320). | The payment's state alone. `payment_webhook_events` holds ids and outcomes, not content. |
| Was the loss booked? | One `chargeback` transaction: `rabpay:<payment>:dispute:<ref>:lost`, or the fare's key in scope `trail_fare`, and no reversal of it | `reversed` on the payment |
| Did the payout leave? | The provider's signed event, kept in the payout's `last_snapshot` with its `payout_ref` | `requested`; a `planned` row with `no_answer_recorded` means nobody knows |
| Was the payout booked? | `rabpayout:<payout>:paid`, with no `rabpayout:<payout>:returned` | `paid` on the payout row |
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

`rabPayoutReceipts.db.test.ts` runs each step in a separate worker process and kills it inside a step. `rabLostDisputeReconciliation.db.test.ts` runs on its own copy of the database.

| Asked for | Cases |
|---|---|
| Duplicate and out-of-order callbacks | P1, P4, P6, P7, P8, P9, P13, L1 |
| Lost acknowledgement after commit | P9 (loss), P10 (payout) |
| Simultaneous reconciliation | L1 (nine deliveries in separate processes beside two replays), P12 (eight deliveries beside two payout runs), D4 |
| Restart during payout | P2, P3, P5, P10, P11 |
| Money posted once, balanced per currency | L1 (USD, EUR, JPY), L2, and every case above by reading the journal |
| Unresolved when evidence is missing | P7, P10, P11, P13, L3, L4 |
| Rollback on populated data, and refusals | L5, L6, E6, E5 |

## Unresolved results

`artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql` lists every one. It is read only and is run by the database owner. Its header explains each name.

`POST /admin/rent-a-buddy/payouts/execute` answers with an `unresolved` field when it knows something is open: `payout_outcome_unknown`, `payout_paid_not_booked` or `payout_not_settled`. Running an ended payout again finishes what can be finished.

## Rollback

**The code.** No migration is needed, so the code goes back by reverting the commit. First run the report. Do not revert while it lists `payout_paid_not_booked`, `payout_ended_not_reversed` or `charge_in_ended_payout`: the previous worker answers `stale` to those deliveries and nothing would finish them.

**4347**, then **4344**, each only if its previous worker must run again:

1. Run the report and settle what it lists.
2. For 4347, run `recoverTrailChargebacks.ts` until nothing is owed.
3. Run the script in `db/rollback`. It is one transaction, and can be run twice.
4. To come back, apply the same migration file again, then run the report.

| Script | Refuses, changing nothing | Runs, with a warning |
|---|---|---|
| 4344 | an accepted loss that is not booked | held contradictions and other findings |
| 4347 | a loss still owed; a recorder that is neither 4347's nor 4320's | held losses |
| Receipt proposal, both ways | any definition other than the two it knows | |

Whether a held contradiction should also stop a rollback is question 4 below. The existing recovery tests require that it does not.

## The receipt proposal

`rab_lost_dispute_receipt.sql` is still a proposal with no number. Codex assigns one; it has to come after 4344. It now says `returned_by_issuer` only when every loss is booked and nothing is open or contradicted. Otherwise the receipt keeps saying `issuer_dispute`. A chargeback that was reversed no longer counts.

## For the owner to decide

1. **Who carries a loss** that lands while a payout is on its way, or after it was paid. Until then the Buddy's balance is below zero and the payout is not booked.
2. **Whether later payouts are reduced** by what a Buddy already owes. Today they are planned and sent in full, and the journal refuses to book them. The report shows this as `payouts_exceed_payable`.
3. **Whether one disputed charge should hold the whole month.** Today every charge planned with it waits.
4. **Whether a held contradiction should stop 4344 or 4347 from being rolled back**, and who settles one.
5. **What settles `outcome_unknown`** when the provider's event never comes: somebody has to look the payout up at the provider. There is no command for recording the answer.

Separately, and not touched here: whether a trip may still depart on a fare whose charge was lost.

## Left for others

- A payout that was stopped just before it was sent keeps its marker, so it reads as possibly sent. An existing test requires this.
- A Trail dispute for an amount that does not fit its fare is refused and retried, and nothing is stored. A lost dispute cannot be booked once the payer's account is erased. Both need a migration to 4320 or 4347.
- A Trail refund can be sent after a loss is recorded, because the credit path (4285) does not look at disputes.
- A dispute or payout event that names no row here is acknowledged as `ignored`. The report lists it by event id.

## Still to check outside this branch

- Stripe test mode: a payout that goes `paid` then `failed`, and a dispute closed as lost on a connected account, through the real webhook endpoint.
- The report and both rollback scripts on a copy of the hosted database, as its owner.
- No device check is needed: no app screen changed.
