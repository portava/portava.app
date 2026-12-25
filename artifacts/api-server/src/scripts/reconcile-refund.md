# Settle an unconfirmed Buddy refund

Use this for a refund that was sent and never answered. It keeps its charge out of every payout until somebody knows what happened. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists these as `refund_outcome_unknown` and `refund_not_sent`, and as `refund_no_final_report` when Stripe took it more than a week ago and never said how it ended.

You decide that a refund is settled. You do not decide how. The server reads Stripe, and the database works the outcome out from that reading. There is no option to say that a refund succeeded. The command never sends a refund, so it cannot refund anybody twice. It can ask Stripe to give part of Portava's fee back, never more than is due. With `--reference` that is the part that belongs to the refund, because one made by hand does not return it by itself. With or without `--reference` it is also what is still due when the same charge lost a dispute.

## Before the first use

1. Apply migrations 4386, 4392, 4393 and 4394, in that order, and let the older API workers finish before new ones start.
2. The database owner adds each Finance operator. No API role can do this, and the list starts empty.

```sql
INSERT INTO public.rab_finance_operators (user_id, granted_by) VALUES ('<user id of the operator>', '<who decided this>');
```

3. Stripe has to send the API these events from the Buddies' accounts, or a refund that fails later is not noticed: `refund.created`, `refund.updated`, `refund.failed`, `charge.refunded` and `charge.refund.updated`. `application_fee.refunded` comes from the platform's own account.
4. [The traveller has it twice](#the-traveller-has-it-twice) needs more than that, and it is not ready: leave that section out until all of this is there.
   - The six drafts for booking payments in `src/test/db/fixtures`. They have no migration numbers yet and are installed nowhere. They go in after the migrations above, together or not at all, and in this order: `bookingMaterialChangeProposal.sql`, `bookingCaptureOutcomeProposal.sql`, `rabDuplicateDecisionsProposal.sql`, `rabChangeFinanceProposal.sql`, `bookingSupplementaryCaptureProposal.sql`, `bookingMaterialChangeFinanceLinkProposal.sql`. The third and the fourth are Finance's. Each has a rollback beside it, and the rollbacks run in the opposite order.
   - API servers that read the bank transfers which Finance confirmed (`transfers` in `deps.ts`). Start them before the drafts go in, or keep payouts off in between: an older server plans payouts that the database then refuses, and the Buddy's other bookings wait with them.
   - Commands to confirm a bank transfer, to take a confirmation back, to settle a refund that was made after all, and to open a refund again. There are none yet.

An operator also needs an administrator's sign-in. Set `revoked_at` to take the permission away. Past decisions stay.

## Run it

Set `RAB_API_URL` to the API base including `/api` and `RAB_ADMIN_TOKEN` to your own bearer token. From the API server directory run one of these.

```sh
src/scripts/reconcile-refund <refund-uuid> --reason "No answer on 3 May, case 123"
src/scripts/reconcile-refund <refund-uuid> --reason "Refunded by hand in the dashboard, case 124" --reference <stripe refund id>
```

Give `--reference` only for a refund somebody made by hand in Stripe in place of this one. It must be on the same charge, for the same amount, and made after this one was asked for. While Stripe shows such a refund, this one is not sent again by itself.

Do not refund a charge by hand while the API still has a refund of it open. The API looks at Stripe before it sends. A refund made by hand between that look and the sending is not seen, and both are paid.

## What you get

| Outcome | Meaning | Exit |
| --- | --- | --- |
| `made` | Stripe made the refund. It is recorded and booked. | 0 |
| `failed` | Stripe tried and the refund failed. The traveller is still owed it: see [A refund that failed](#a-refund-that-failed). | 0 |
| `not_made` | Stripe has no such refund and can no longer make it. The traveller is still owed it: see [A refund that failed](#a-refund-that-failed). | 0 |
| `pending` | Stripe has not finished. It stays blocked. Run this again later. | 1 |

Anything else changes nothing and exits with 1. The message says why:

- `window_open`: it was first sent less than 24 hours ago, so Stripe could still make it.
- `unexplained_refund`: Stripe shows a refund on this charge, made after this one was asked for and for the same amount, that no record explains. If it replaced this one, name it with `--reference`. One for another amount does not stop this command: the answer is then `not_made`, and the next section says what to do with what was given back.
- `totals_disagree`, `list_incomplete`, `two_refunds_for_one_request`: Stripe's own records do not settle it yet.
- `in_flight`: it was sent a moment ago. Wait a few minutes.
- `reference_does_not_match`: the refund you named failed, or was made before this one was asked for.
- `evidence_does_not_match`, `amount_differs`: the account, payment, currency or amount is not the one on record.
- `recorded_not_booked`: the refund is settled and the books are not up to date. Run the same command again to finish. The report lists it as `refund_not_booked` until then, with the ids of the refunds that were made on that charge.
- `fee_not_returned`: the hand-made refund is settled, and Portava's part of the fee has not gone back yet. Run the same command again to finish.

Exit 2 means wrong arguments or settings. Running it again is always safe: a settled refund answers the same and adds nothing.

## A refund that failed

A bank can turn a refund down days after Stripe took it. The money goes back to the Buddy's balance at Stripe, and the traveller is still owed it. The report lists it as `refund_failed_not_repeated`. Its whole charge is kept out of payouts until you do one of these.

Send it again. Any administrator can, also when the Buddy's payout has already left. Running it twice sends one refund.

```sh
src/scripts/repeat-refund <refund-uuid>
```

`prior_payout_review` means the payout has left and the money that came back is no longer on the Buddy's account. Nothing is sent, and Finance decides who covers it.

`refunded_by_hand` means money went back on this charge by hand since this refund was first asked for. It may have been given in place of this one, so nothing is sent. Give this refund up with what is still owed. If the traveller should get the rest, make a new refund for exactly that. When the Buddy's payout has already left, do it the other way round: give the rest back by hand at Stripe first, and then give this refund up with what the report still shows. Once it is given up, the money is the Buddy's again and a new refund answers `prior_payout_review`.

`refunded_anew` means another refund of this charge was made or asked for after this one had failed, or less than five minutes before that. It may have been made in its place, so nothing is sent. Give this refund up with what the report still shows. If the traveller should still get more, make a new refund for exactly that. When support makes a refund while an older one is failed and undecided, the answer names the older one in `undecidedFailedRefundIds`.

`amount_exceeds_refundable` means less is left on this charge than the refund was for, and `leftMinor` says how much. What the traveller was paid outside Stripe counts as gone. Nothing is sent.

### Give it up

Only a Finance operator can. Use it when the traveller was paid another way, or is owed nothing.

```sh
src/scripts/give-up-refund <refund-uuid> --owed 1100 --paid-outside 1100 --reason "Paid by bank transfer, case 125"
```

- `--owed` is the amount from the report. It is 0 when the report shows `refund_failed_still_counted`.
- `--paid-outside` is how much of that the traveller was paid outside Stripe, for example by bank transfer or in cash. You have to state it every time. Write 0 when nothing was: a new refund through this platform took its place, or the traveller is owed nothing. The one exception is a refund that the report lists as `failed_refund_had_twice`: see [The traveller has it twice](#the-traveller-has-it-twice).

Pay the traveller first, and then give the refund up with the amount you paid. No refund of this charge sends that amount again: not a cancellation, not a worker, not support. Wait while another refund of the same charge is still on its way. Stripe may count it already, so the figures are final only when it has ended, and what you pay outside Stripe would reach the traveller besides.

With `--paid-outside 0` the money counts as not returned. A later cancellation gives back everything that is left on the charge, with this amount in it. When what you gave up was a refund of everything, every later request for everything answers `refund_given_up`. Support can still decide a new refund, for an amount, under a new request.

The Buddy has the money again, unless another undecided refund of the same charge asks for it. `rab_finance_decisions` keeps who decided, when, why, and how the refund stood. A decision cannot be changed. Running the same command again answers with the decision on record and records nothing. It exits with 1 when the refund is owed again since: see [Given up, and listed again](#given-up-and-listed-again). With another amount it is refused as `already_given_up`, and the refusal says what is on record.

A wrong figure is put right with a new refund, and not here:

- Too little was stated as paid outside. Nothing has to be done while no more refunds are made on the charge. Tell support before they make one.
- Too much was stated as paid outside. Support decides a new refund for what the traveller should still get. It answers `amount_exceeds_refundable` when the wrong figure takes up what is left on the charge. Then refund that amount by hand at Stripe.

`settlement_open` means this refund carries out a reviewed settlement that is not finished. It cannot be given up, because only money that goes back on the charge settles the review. Send it again, or refund the same amount by hand at Stripe and settle the review again. When the review still waits after that, the report shows `refund_fee_not_returned` for the charge: return that much of Portava's fee at Stripe too, and settle once more. Then this refund can be given up with 0. A refund of everything that support asked for on an older server is treated the same while the booking's review is open, because its record does not say whether it belongs to the review. A refund that can never reach the traveller through Stripe has no end here: it stays listed, the Buddy's charge stays out of payouts, and the owner decides who bears it.

### The traveller has it twice

This needs the drafts, the servers and the commands under point 4 of [Before the first use](#before-the-first-use).

A refund can fail, be paid by bank transfer, and then go through at Stripe after all. Finance then records how much of it the traveller has twice. That much counts as given back already: a later refund sends only what is missing beside it. Three things can follow:

- **`failed_refund_had_twice`**: the refund failed again after that. The traveller has the money once now, by the transfer. `repeat-refund` and support's own request for it answer `refund_had_twice`, and nothing is sent. Give the refund up, with the listed amount as `--paid-outside`. With less it is refused as `had_twice`, and `hadMinor` names that amount: without it nothing would say any more that the traveller has the money, and a later refund would send it again. If the money came back since, give the refund up with that amount all the same, and then open it again. If the transfer turns out to belong to another refund, confirm it there first. This refund can be given up with 0 after that.
- **`already_has_money`**: support asked for another amount on the same payment while such a refund waits. Nothing was recorded or sent. `refundIds` names the refunds, `hadMinor` is what the traveller already has, and `leftMinor` is what can still be refunded. If the traveller should get the new amount as well, refund it once more in the app: the refund screen shows the figure with the payment, names it in its question, and sends it along. A request that is made another way states it as `alreadyHasMinor`. Otherwise give the refund up as above.
- **`full_refund_incomplete`**: a refund of everything was sent smaller, because the traveller had a part twice, and that part is gone since. The traveller returned it, or the transfer counts for another refund. The charge is kept out of payouts until support makes a new refund for the listed amount, under a new request.

When a confirmed transfer is taken back, the answer has a list `countsFor`. It names each earlier refund for which that transfer counts again, `amountMinor` as its part of what the traveller has twice there, `settledBy`, the decision on record, and `failed`, whether that refund has failed again since. Find out why the transfer was taken back:

- It had only been confirmed for the wrong refund, and belongs to the one in the list. Nothing is left to do.
- The bank sent the money back, or it belongs to neither. Then the traveller does not have it. Settle each refund in the list again, with what the traveller still has twice without this transfer, 0 when that is nothing. Otherwise a later refund sends that much too little. Do not subtract `amountMinor` to get that figure: it can be too high when the traveller had returned money before, and a later refund would then send too much.

A refund in the list with `failed: true` cannot be settled again: that answers `refund_not_made`. The report lists it as `failed_refund_had_twice`. Give it up with the listed amount as `--paid-outside`. When the traveller has nothing of that amount left, open it again after that. When another transfer still stands for a part, confirm that one again, pay the rest by a new transfer, and confirm the new one.

When another transfer turns out to have arrived, settle the refund again with all that the traveller has twice now, and name the reference of that transfer. Without the reference, the amount counts for the transfers that are on record already, and the new one could be used for another refund as well. Do the same when a transfer on record turns out to have brought more than was entered. When the traveller had not returned the money after all, settle the refund again without a reference. Put one thing right at a time: first such a return, counting each transfer only with its amount on record, and then each transfer, with its own reference. The whole difference is recorded for the transfer you name.

### Given up, and listed again

Money given back by hand may have covered a refund when you gave it up. When that money comes back as well, the traveller is owed it again. The report lists the same refund once more as `refund_failed_not_repeated`, and its charge is kept out of payouts again. `repeat-refund` still answers `refund_given_up`. Let support make a new refund under a new request, or pay the traveller outside Stripe. Then give this one up again, with what the report shows and how much of it was paid outside. Add `--after` with the id of the decision on record, so that a command that was only run twice decides nothing:

```sh
src/scripts/give-up-refund <refund-uuid> --owed 1100 --paid-outside 1100 --reason "Paid by bank transfer, case 126" --after <decision-uuid>
```

The refusal `already_given_up` and the answer to the same command name that id as `decisionId`.

### What the sweep does

The sweep that closes late bookings never asks again for a refund that failed. It waits for one of the two decisions above. After that it gives back what is left on the charge, without what was paid outside Stripe. It asks for nothing once a refund of everything was given up.

### `refund_failed_still_counted`

The refund failed, and Stripe's total for the charge counts money as returned that no refund that was made here explains. Stripe may still count the failed one, or somebody gave money back by hand, in its place or for something else. Another refund of the charge may also be on its way: wait until that has ended. Nothing is owed by the figures, and the charge stays out of payouts all the same. Once it was paid out, up to that much of what else the Buddy is owed waits too.

Find out in Stripe what the traveller really got. Then give the refund up with `--owed 0 --paid-outside 0`, or send it again. When it was sent again, the line stays as long as Stripe's total does. If Stripe still counts the failed one, the Buddy was paid that much less: settle it with Stripe. If the money was given by hand for something else, nothing has to be settled.

## What is kept

Each decision is one row in `rab_refund_reconciliations`: operator, database time, reason, outcome, the refund before it, and everything Stripe answered with Stripe's request ids. Nobody can change or delete a row. The 4392 rollback refuses to run while there is one.
