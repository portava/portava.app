# Settle an unconfirmed Buddy refund

Use this for a refund that was sent and never answered. It keeps its charge out of every payout until somebody knows what happened. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists these as `refund_outcome_unknown` and `refund_not_sent`, and as `refund_no_final_report` when Stripe took it more than a week ago and never said how it ended.

You decide that a refund is settled. You do not decide how. The server reads Stripe, and the database works the outcome out from that reading. There is no option to say that a refund succeeded. The command never sends a refund, so it cannot refund anybody twice. With `--reference` it can ask Stripe to give Portava's part of the fee back, once, because a refund made by hand does not do that by itself.

## Before the first use

1. Apply migrations 4386, 4392, 4393 and 4394, in that order, and let the older API workers finish before new ones start.
2. The database owner adds each Finance operator. No API role can do this, and the list starts empty.

```sql
INSERT INTO public.rab_finance_operators (user_id, granted_by) VALUES ('<user id of the operator>', '<who decided this>');
```

3. Stripe has to send the API these events from the Buddies' accounts, or a refund that fails later is not noticed: `refund.created`, `refund.updated`, `refund.failed`, `charge.refunded` and `charge.refund.updated`. `application_fee.refunded` comes from the platform's own account.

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

`refunded_anew` means another refund of this charge was asked for after this one had failed. It may have been made in its place, so nothing is sent. Give this refund up with what the report still shows. If the traveller should still get more, make a new refund for exactly that. When support makes a refund while an older one is failed and undecided, the answer names the older one in `undecidedFailedRefundIds`.

Or give it up. Only a Finance operator can. Use it when the traveller was paid another way, for example by a new refund under another request, or is owed nothing. Name the amount from the report. The Buddy has the money again.

```sh
src/scripts/give-up-refund <refund-uuid> --owed 1100 --reason "Paid by bank transfer, case 125"
```

`rab_finance_decisions` keeps who decided, when, why, and how the refund stood. It cannot be undone. Support can still decide a new refund, for an amount, under a new request. No cancellation and no worker sends what was given up.

The sweep that closes late bookings never asks again for a refund that failed. It waits for one of the two decisions above.

`refund_failed_still_counted` means the refund failed and Stripe's total for the charge still counts it, or money went back some other way since. Nothing is owed by the figures, and the charge stays out of payouts all the same. Find out in Stripe what the traveller really got. Then give the refund up with `--owed 0`, or send it again.

## What is kept

Each decision is one row in `rab_refund_reconciliations`: operator, database time, reason, outcome, the refund before it, and everything Stripe answered with Stripe's request ids. Nobody can change or delete a row. The 4392 rollback refuses to run while there is one.
