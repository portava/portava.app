# Settle an unconfirmed Buddy payout, and turn payouts on

Use this for a payout that was sent and never answered. Nobody sends it again, and its charges stay in it until somebody knows what happened. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists these as `payout_outcome_unknown`.

You decide that a payout is settled. You do not decide how. The server reads Stripe, and the database works the outcome out from that reading. There is no option to say that a payout was paid. The command sends nothing to Stripe and cannot pay anybody twice.

## Before the first use

1. Stop every older payout worker, and PR 827's server. The database cannot stop a server from before release's worker, because it sends without writing first. The owner then replaces the Stripe key.
2. Apply migrations 4386, 4392 and 4394, in that order. 4394 turns payouts off. It marks every payout that was planned or held as possibly sent, because an older server may have sent it.
3. The database owner adds each Finance operator, as [reconcile-refund](reconcile-refund.md) describes. An operator also needs an administrator's sign-in.

## Run it

Set `RAB_API_URL` to the API base including `/api` and `RAB_ADMIN_TOKEN` to your own bearer token. From the API server directory:

```sh
src/scripts/reconcile-payout <payout-uuid> --reason "No answer on 3 May, case 123"
```

The reason is 5 to 2,000 characters and is kept for good, so leave personal details out of it.

It settles nothing in the first 23 hours after the payout was marked. A worker may still be sending it then.

| Outcome | Meaning | Exit |
| --- | --- | --- |
| `paid` | Stripe paid it out. It is recorded and booked. | 0 |
| `failed`, `canceled` | Stripe has it and it did not arrive. Its charges are free for a later month. | 0 |
| `not_sent` | Stripe never had it, and nobody can send it any more. It is canceled, and its charges are free for a later month, under a new key. | 0 |
| `pending`, `in_transit` | Stripe has it and it is on its way. Its event settles it. Run this again if none comes. | 1 |

Anything else exits with 1 and, except for the last one here, changes nothing. The message says why:

- `too_early`: it was marked less than 23 hours ago.
- `window_open`: Stripe has no such payout, and it was marked less than 24 hours ago.
- `unexplained_payout`: Stripe has a payout of the same amount with no reference of ours. It may be this one. Find out what it was for.
- `two_payouts_for_one_record`: Stripe has two. The Buddy may have been paid twice. Settle that with Stripe first.
- `list_incomplete`, `recorded_payout_not_found`: Stripe's list does not settle it.
- `evidence_does_not_match`, `amount_differs`: the account, the amount or the currency is not the one on record.
- `found_after_it_was_closed`: Stripe has a payout that is closed here as not paid. Its charges may be in another payout. Take this to Finance before the next payouts.
- `recorded_not_booked`: the payout is settled and the books are not up to date. Run the same command again to finish.

Exit 2 means wrong arguments or settings. Running it again is always safe: a settled payout answers the same and adds nothing.

## Compare a whole account

```sh
src/scripts/reconcile-payout --compare <stripe account id>
```

It reads every payout of the account and changes nothing. It lists payouts that were made twice, that name a record we do not have, or whose state, amount or reference is not the one recorded. That includes payouts closed here as failed or canceled that Stripe did make. `not_ours` is a payout without our reference: one the Buddy or Stripe made. Exit 0 means there is nothing else to look at.

## Turn payouts on

Only the database owner can do this. Compare each account first, then settle everything this lists:

```sql
SELECT * FROM public.rab_payout_findings();
SELECT public.rab_enable_payouts('<who decided this>', '<why>');
```

It refuses while any payout may have been sent and nobody has settled it, and while any dispute is not settled. Until then every worker answers `payouts_not_enabled` and sends nothing. `SELECT public.rab_disable_payouts('<who>', '<why>')` turns them off again. A payout already sent is not called back.

## Chargebacks and what a Buddy owes

This command does not change the amount of any payout. A chargeback already debits the Buddy's payable account. Each plan combines the earnings that can be paid with the signed adjustment for that Buddy and currency: a negative one recovers a loss, a positive one releases earnings that were held. Zero and below-minimum balances roll forward. A payout that was returned stops counting as paid, and its chargeback stays in the journal.

## What is kept, and taking it back

Each decision is one row in `rab_payout_reconciliations`: operator, database time, reason, outcome, the payout before it, and what Stripe answered with Stripe's request ids. Each switch is one row in `rab_payout_switch`. Nobody can change or delete a row.

Roll back in this order: 4394, 4392, 4386, then 4347 and 4344.

- 4394 refuses once Finance has settled a payout, once payouts were ever enabled, or while any payout may have been sent. It does not give PR 827's claim back to the API.
- 4386 refuses while there is a payout it calculated, an unanswered request or a recorded resolution.
- Before 4347 or 4344, settle contradictory reports and outstanding losses, including those of erased payers.
