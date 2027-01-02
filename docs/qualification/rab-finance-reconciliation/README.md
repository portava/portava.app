# Finance reconciliation for Buddy refunds, disputes and payouts

**December 21 update.** [PR 832](https://github.com/portava/portava.app/pull/832) incorporates the later dispute hold and recovery changes at `c121a3fcb`. The branch and test results below describe the earlier handoff. See the [integration record](../dec21-integration.md#recovery-of-unfinished-claude-work) for the combined behavior. After a rollback of 4344, its recovery requires the `$lost$` block of 4393 to restore the unreadable report checks. Verify this in the disposable recovery suite before rollout.

This carries out the owner's decisions of 2026-12-18 on lost disputes, unconfirmed refunds and stuck payouts. It continues [the dispute and payout receipts](../rc-dispute-receipts/README.md) (roadmap 78).

| | |
|---|---|
| Branch | `claude/finance-attempts` |
| Base | `cd57ccb81` on `rumazi/master-v2-upgrade`, merged in |
| Migrations | 4392, 4393, 4394. They need 4344, 4347 and 4386. They can be installed before or after 4395 to 4406: the schema is the same |
| Pull request | None yet. Opening one, also as a draft, starts `live-db.yml`, which writes to the shared test project |

Synthetic people and throwaway PostgreSQL databases only. Nothing was deployed, and no live or shared database, real charge or message was touched. Payments are in test mode by constraint (`livemode = false`). **Nothing here was run against Stripe**, not even its test mode: see [Still to check](#still-to-check).

## What was decided, and what does it now

| Decision | What does it |
|---|---|
| A Buddy bears a lost dispute only in proportion to what they earned, and never more. Portava absorbs its commission share | `rab_loss_share` (4393) and the same rule in [lossShare.ts](../../../artifacts/api-server/src/services/payments/bookingPayments/lossShare.ts). Portava's fee goes back to the Buddy's Stripe account once, and the journal books the split |
| Only the disputed amount is held | Payout plans leave out the disputed amount, and pay the rest |
| Finance settles contradictions and the losses of deleted accounts by hand, with the history kept and every write-off audited | [settle-dispute, write-off-debt, write-off-fare-loss](../../../artifacts/api-server/src/scripts/finance-disputes.md). One row per decision in `rab_finance_decisions`, which nobody can change or delete. A write-off names one charge. Each payout notes how much of its amount was which charge's (`settled`, 4394), so the list says which charge a debt is from, and no more can be written off for a charge than was paid out for it |
| Release's payout worker and its 23 hours stay. PR 827's path is off. Ambiguous payouts are settled before payouts are enabled. Nothing that may have been paid is sent again | 4394: PR 827's claim is refused, payouts start switched off, and `rab_enable_payouts` refuses while `rab_payout_findings` lists anything. [reconcile-payout](../../../artifacts/api-server/src/scripts/reconcile-payout.md) settles one from Stripe's own records |
| Money that was refunded by hand after the Buddy was paid comes off their future payouts, like a lost dispute | `rab_may_owe` (4393) lets the Buddy's account go below zero by it, less Portava's part of the fee. `rab_refund_fees_owed` (4394) says how much of the fee goes back, and it goes back once the payout is known to have arrived. Of 11.00 on a charge of 44.00 with a fee of 8.00 the Buddy owes 9.00 and Portava returns 2.00 |
| A Finance-only refund reconciliation command | [reconcile-refund](../../../artifacts/api-server/src/scripts/reconcile-refund.md) and 4392 |

For the refund command, each safeguard and where it is enforced:

| Safeguard | Where |
|---|---|
| Checked directly against Stripe | The server reads the charge and all its refunds (`findRefund`). The operator cannot state an outcome, only name a refund that was made by hand |
| Payment, amount, currency and account match | `rab_reconcile_refund` compares each with the record, inside the transaction that writes |
| Operator, time, reason and evidence are kept | `rab_refund_reconciliations`, with Stripe's request ids. The time is the database's |
| No second refund, no second booking | One key per request. A refund is sent only by the server that marked it as sent. Journal keys are unique per charge and amount |
| Pending or unclear stays blocked | The charge stays out of every payout until the refund is settled |
| No success without evidence | The database works the outcome out from the reading |
| The double press | The refund is recorded under a unique key before anything is sent, and only one press may send it. The other finds it in progress |

## Before and after

The old code is the release before this branch (`03b549b62`). Each "before" was seen in a test, except the refund by hand after a payout, which was read in the code.

| What happens | Before | Now |
|---|---|---|
| A 44.00 charge of which the Buddy earned 36.00 is lost | The Buddy owes 44.00 and ends 8.00 below zero | The Buddy bears 36.00 and Portava 8.00 |
| A refund is pressed again while the first press waits for its answer | Both are sent under one key. If Stripe refuses, neither answer can close the refund, and its charge stays out of payouts for good | The second press sends nothing and says that the refund is in progress. The first answer closes it |
| The answer to a refund is lost, and somebody refunds by hand | A later press refunds again. 22.00 goes back instead of 11.00 | The later press is refused. Finance names the refund made by hand |
| A refund fails at the bank days later | The charge stays booked as refunded, its failure is ignored and the money is paid out or lost from view | The totals go back, the charge is held, and it is sent again once or given up on record. It is not sent again when another refund of the charge was made since: that one may have taken its place |
| A booking with two payment attempts is cancelled | The traveller is told that nothing was charged while the second attempt can still be taken | Every open attempt is ended first. Otherwise the answer says it is not over, and a late charge is refunded |
| A payment fails here, is still open at Stripe, and a replacement is confirmed | Both can be charged | The failed attempt is ended at Stripe first. Until that is certain, the replacement is refused |
| A refund lands after a payout was planned | The whole payout can never be sent, and its other charges wait with it | The plan is taken back, and the next one pays what is left |
| 11.00 is refunded by hand after the Buddy was paid for the charge | The event is refused for as long as the Buddy's balance here cannot cover it. Until then the charge says that nothing was refunded, and nobody owes anything | The charge says what Stripe says. 9.00 comes off the Buddy's next payouts, and Portava returns 2.00 |
| Two disputes or refunds on one charge, and the first is written off | (no write-off existed) | A write-off covers only the losses and refunds it was made for, and never becomes money to pay out |
| Two dispute reports contradict each other | Held for ever | Held until Finance settles it from Stripe's closing answer |
| The answer to a payout is lost | An administrator types in how it ended | Any administrator can settle it after 23 hours. The outcome is read from Stripe |
| An older server or PR 827's server is running too | It can send the same payout again | The database refuses its claim. A server from before release's worker writes nothing first, so it still has to be stopped |
| Stripe sends a dispute with an unreadable status, amount or currency | The event could be discarded and the charge paid out | Preserve the usable fields and hold the full charge until Finance checks the final Stripe result. If only the payment reference is missing, retrieve it from the charge. |
| The event names a different account from the one on the payment | The server accepted the event | Refuse the event, leave the payment unchanged and report `event_not_processed`. |

## Results

All local, on the merged code (`a1f7866a8`), on PostgreSQL 17 with the release's migrations replayed up to 4406 and 4392 to 4394 among them.

| What ran | Result |
|---|---|
| 61 database suites that touch payments, refunds, payouts, disputes or Buddy bookings | 1,583 of 1,585 cases pass. `WH` in `rentBuddyBookingsWriteBoundary` accepts only the hosted CI database. "The safety exit files the chat away" in `rentBuddyBookingChat` fails on `cd57ccb81` as well: see [For Codex](#for-codex) |
| 35 suites without a database | All 1,844 cases pass |
| Type check of the API server | No errors |
| Rollback of 4394, 4393 and 4392 | Gives exactly release's schema, also when they were installed after 4395 to 4406. Either order of installing gives the same schema |
| 66 repository checks | 47 pass. The other 19 fail on `cd57ccb81` as well. This branch adds something to one of them, `census-freshness`: see [For Codex](#for-codex) |
| The new refund cases against the code from before the last review | 16 of 17 fail there, as they should. The other one was right before as well |

**GitHub's run of an earlier commit (`e5c605bc0`) failed, and showed three faults of this branch.** They are repaired since:

- PostgreSQL overrates the nested functions of 4392 to 4394 a thousandfold. A server with JIT compiled a read of 6 ms for up to 2 seconds a call. Release's own `rabPayoutReceipts` took 630 seconds there instead of 18, and three of the four database jobs ran into their limit of 40 minutes. The functions now switch JIT off, and a case in `rabSinglePayoutPath` keeps it so.
- `check:flag-schema-prerequisites` did not know `rent_buddy_bookings.rab_request_id`, which the replacement path reads.
- `stampNonRepeatableOnce`, a suite of release, left rows without their parents. The new suites moved it in front of two that refuse such a database. It now deletes them.

**Not run here:** six database suites that accept only the hosted CI database (`accountDeletionInterruption`, `creatorLedgerErasurePolicy`, `layoverBuddySpecialist`, `layoverPressedRollout`, `layoverProductionPress20261023`, `rabOfferDevices`), `notificationCutover`, which needs a PostgREST server, four Buddy suites for the hosted database, and the checks that need CI's credentials.

Run one database suite, with `LOCAL_DB_URL` naming a throwaway database that has these migrations:

```sh
cd artifacts/api-server
node --import tsx/esm --test src/test/db/rabRefundReconciliation.db.test.ts
```

## Order of work before this ships

1. Stop every older payout worker and API process, and let what they started finish.
2. Apply 4386, 4392, 4393 and 4394, in that order. The code needs all of them, and 4394 switches payouts off.
3. If a PR 827 server used this database, keep the old and new workers stopped. Check outstanding refunds against the provider before restarting. A previous worker may have submitted a request without saving the reply. A new worker can retry it. Use [reconcile-refund](../../../artifacts/api-server/src/scripts/reconcile-refund.md) to record confirmed outcomes and leave uncertain cases for Finance.

   ```sql
   SELECT id, booking_payment_id, idempotency_key, created_at
   FROM public.rent_buddy_payment_refunds
   WHERE state = 'requested' AND refund_ref IS NULL;
   ```

4. Compare the books as [finance-disputes](../../../artifacts/api-server/src/scripts/finance-disputes.md) describes, before the new servers start.
5. The database owner adds the Finance operators. The list starts empty.
6. Start the new servers. Run the [owner report](../../../artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql) and settle what it lists.
7. Compare each Stripe account, settle everything in `rab_payout_findings()`, and only then call `rab_enable_payouts`.

## Rollback

Put the older code back first, then run the scripts in `db/rollback/` for 4394, 4393 and 4392, in that order. Each one gives back exactly the schema that was there before: this was compared function by function, with grants, constraints and triggers. Each refuses once it would lose a decision:

- 4394 once a payout was settled or payouts were ever enabled, or while a payout may have been sent.
- 4393 while 4394 is installed, after a Finance decision or a shared loss, or while an unreadable dispute is held.
- 4392 once Finance settled a refund.

## Known limits

Before payments are enabled:

- The code needs 4392, 4393 and 4394. Without them every Buddy payment, refund and payout is refused.
- 4394 marks every payout that was planned or held as possibly sent. Each one has to be settled once.
- A payment attempt that failed under an older server carries no mark that it may still be open at Stripe. Look those up first.
- A plan that an older server sent and took back before 4394 kept no list of its charges. If Stripe turns out to have paid it, the Buddy owes the amount and no charge can be named for it. Later earnings recover it.

Refunds:

- A refund made by hand in Stripe between the server's look and its own send can still pay twice. Stripe offers no way to prevent that, so the guides tell staff not to refund by hand while one is open here. The same holds for paying the traveller outside Stripe while a refund of the charge is on its way.
- A refund made by hand for a charge that was **not** paid out yet keeps Portava's part of the fee until Finance returns it. The report lists it as `refund_fee_not_returned`. The same holds for what was refunded by hand before the payout when more is refunded after it, and for charges that were paid out before 4394.
- When a refund made by hand fails after Portava returned its part of the fee, Stripe cannot take that part back. It counts towards the next refund or loss of that charge.
- A refund that fails at Stripe in the moment our next refund of the same charge is sent can bring a little too much of Portava's fee back. It cannot be taken back, and counts towards the next refund or loss of that charge.
- Two refunds that support decides within five minutes of each other, where the first one fails: the first is not sent again by itself, because the second may have been made in its place. Support makes a new request if both were meant.
- A refund that was given up and is owed again has to be given up once more with `--after` and the decision on record. Without it the command records nothing and says so.
- The refund of a reviewed settlement that can never reach the traveller has no end: see question 9 below.
- A wrong figure for what was paid outside Stripe cannot be corrected in the record. The guide says how to put it right with a new refund.

Payments and payouts:

- A payment whose creation was never answered has no Stripe reference here. Cancelling within a minute of it answers that the payment may still go through. After that the next cancellation or checkout asks Stripe for it again and ends it, and for a cancelled booking the server does so by itself. Nobody was given what it takes to pay it. Until then the report lists it as `payment_end_not_confirmed`, once a cancellation was asked for.
- The cancellation that Stripe did not confirm is tried again when somebody opens checkout or cancels again. For a cancelled booking the server also tries by itself. The report lists it as `payment_end_not_confirmed`.
- A payout from before 4394 has no note of what it settled for each charge. The list then goes by what its charges had earned, which can name the wrong one of two charges. Nothing is written off by itself.
- Two refunds by hand of one charge, the first written off, and then one of them fails: the totals do not say which, and the one written off is taken to be the one that stands.
- A payout without charges of its own that was paid twice names no charge, so it cannot be written off. Later earnings recover it.
- Money that Finance writes off is still missing from the Buddy's balance at Stripe, and Stripe refuses their payout until Finance adds it there.

Disputes:

- A settlement that contradicts nothing records no decision. An older event that contradicts it later holds the dispute again, and the command has to be run once more.
- Finance cannot overrule Stripe's record of a dispute.

A later readable event alone cannot clear the hold on an unreadable Buddy dispute. If Stripe closes it with an unknown status, `settle-dispute` refuses to close the case until the server supports that status. An unreadable Trail dispute remains in `event_not_processed` without an automatic hold. Check failed deliveries in Stripe as well. The server can reject an event before recording it when both references are absent or the charge cannot be read.

### Events marked ignored

The server finishes these events without retrying them. Check the following records when reconciling payments.

| Event | Follow-up |
| --- | --- |
| Platform charge, refund, dispute or payout, or charge without an intent | Buddy charges use the connected account and a payment intent. Check the originating system. |
| Unmatched charge, refund or payout | No local record awaits the event. Check `event_matched_nothing` for unmatched payouts and disputes. |
| Unknown refund status | The refund stays open and blocks payout. Check `refund_outcome_unknown` after one hour or `refund_no_final_report` after a week for an accepted refund. Charge totals determine the amount booked. |
| Unknown payout status | The charges remain assigned. Do not resend. Check `event_matched_nothing` immediately and `payout_no_final_report` after one week. |
| Unreadable account | The last known state remains in effect. Stripe enforces account eligibility at payout. |
| Fee refund without a charge reference | The next charge event refreshes the fee. Check `refund_fee_not_returned` and `loss_fee_not_returned` until then. |

## For the owner to decide

Each of these works one way now, chosen so that money stays put when in doubt.

1. **Writing off what a Buddy never earns back.** Decided: the company absorbs it. Open: when, and who says so. Until then the debt stays in the report as `payee_owes_platform`, and Finance can write it off one charge at a time.
2. **A refund by hand for a charge that was not paid out yet.** The Buddy bears Portava's part of the fee until Finance returns it. Should it go back by itself, as it does after a payout?
3. **Stripe's processing fee.** The Buddy's earnings are counted after it, and a full refund by hand can leave them owing it. Stripe's separate dispute fee is not charged to the Buddy.
4. **A refund first, then the whole charge is disputed.** Portava bears what is left beyond the Buddy's remaining earnings.
5. **Tax.** A lost dispute does not lower the tax that is owed.
6. **The full disputed amount is held**, also the part above what the Buddy earned from that charge. Stripe takes all of it from their balance when the dispute opens. In the example 44.00 waits, 8.00 of it from other earnings. An inquiry that has not become a dispute is held the same way.
7. **Who may send a failed refund again, and who may give it up.** Any administrator may send it again. Only Finance may give it up.
8. **Portava's share above its fee.** Finance has to move that money to the Buddy at Stripe. The report's line for it cannot be cleared.
9. **A reviewed settlement whose refund can never arrive**, for example because the card and the bank account are closed. The review stays open and the charge stays held. May Finance close it after paying the traveller another way, and who bears the money?
10. **Stripe paid out another amount than is recorded here.** No command settles it, and the Buddy gets no other payout. Should Finance get an audited way to settle it at the amount Stripe paid?
11. **Stripe reports a second payout for a record whose first is still on its way.** The report lists it. Should the Buddy's next payouts wait as well?
12. **Contradictory reports about a trail fare** stay held, and no command settles them. **A dispute in another currency, or losses above the charge,** stay refused and held.
13. **Payouts and broken books.** Payouts stay off while a charge's books disagree or a dispute is not settled, unless the owner sets that record aside by its id. No payout is more than the journal owes the Buddy.

Decided since, and in release through `claude/buddy-payment-outcome-r2`: a refund request, and a cancellation by anybody, ends every payment attempt that is still open at Stripe, and stays pending until Stripe confirms it. A payment that was taken after all goes to the refund rules. That code and this branch end payments through the same `endBookingAttempts`. What the rules refuse stays in the report as `cancelled_booking_paid`.

## Recovery and verification

- After recovering 4344, reapply the `$lost$` block from 4393 as directed by the 4344 rollback header. It preserves holds for unreadable disputes. The `rabPaymentDisputeRecovery` suite rehearses this step.
- Rollback of 4386 refuses while 4394 or 4393 is installed. Remove dependent migrations in reverse order after checking the conditions above.
- The local database runner and CI registry require all nine additional Finance suites. The [shared-ci replay](https://github.com/portava/portava.app/actions/runs/50948325391/job/157281235056) at `f756bed59` passed their 599 tests and 97 Trail cancellation tests. These predate the revised shared payment rules. Use `reconcile-payout` for provider verification. The retired `resolve-payout` route returns HTTP 410.
- 4392 replaces 4204's `rab_check_replacement_finance` to count failed attempts that may still be open at Stripe.

## Still to check

- GitHub's run of this branch, the database job above all.
- Stripe test mode. [smoke-stripe-refunds.ts](../../../artifacts/api-server/src/test/smoke-stripe-refunds.ts) compares the rules above with what Stripe does: double presses, rounding of the fee, a refund that fails later, a lost and a won dispute, and a payout found by our reference. It needs a test key and a connected test account, and refuses a live key.
- The real webhook endpoint, with a dispute that is lost and a payout that fails after it was paid.
- The report, `rab_payout_findings()` and the rollback scripts on a copy of the hosted database, as its owner.
- No device check is needed. No app screen changed.
