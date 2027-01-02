# Settle an unconfirmed Buddy payout, and turn payouts on

Use this for a payout that nobody can say the end of. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists two kinds:

- `payout_outcome_unknown`: it may have been sent, and no answer was recorded. Nobody sends it again, and its charges stay in it.
- `payout_closed_without_proof`: it was closed here, and nothing proves that the money did not leave. Its charges may be in another payout by now, so its Buddy gets no other payout until this one is settled.

`SELECT * FROM public.rab_payout_findings()` says which kind the second one is:

- `closed_without_reference`: an older server closed it without Stripe's reference. A refusal that such a server wrote counts as an answer only for 23 hours, and only when Stripe looked at the payout and turned it down (`insufficient_balance`, `recipient_not_eligible`, `payout_rejected`). `idempotency_conflict`, `invalid_request` and `provider_error` can be the answer to a second request, so they prove nothing about the first.
- `closed_on_a_statement`: an administrator said how it ended, or typed its reference.
- `reported_after_it_was_closed`: Stripe reported a payout for it after it was closed, also one with another amount or reference than is recorded here.

It also works for a payout whose event never came.

Any signed-in administrator can run it. You decide that a payout is settled. You do not decide how. The server reads Stripe, and the database works the outcome out from that reading. There is no option to say that a payout was paid. The command sends nothing to Stripe and cannot pay anybody twice.

## Before the first use

1. Stop every older payout worker, and PR 827's server. The database cannot stop a server from before release's worker, because it sends without writing first. The owner then replaces the Stripe key.
2. Apply migrations 4386, 4392, 4393 and 4394, in that order. 4394 turns payouts off. It marks every payout that was planned or held as possibly sent, because an older server may have sent it. It asks for proof of every payout that was closed without any.

## Run it

Set `RAB_API_URL` to the API base including `/api` and `RAB_ADMIN_TOKEN` to your own bearer token. From the API server directory:

```sh
src/scripts/reconcile-payout <payout-uuid> --reason "No answer on 3 May, case 123"
```

The reason is 5 to 2,000 characters and is kept for good, so leave personal details out of it.

It does not settle a marked payout in the first 23 hours after the mark. A worker may still be sending it then.

| Outcome | Meaning | Exit |
| --- | --- | --- |
| `paid` | Stripe paid it out. It is recorded and booked. | 0 |
| `failed`, `canceled` | Stripe has it and it did not arrive. Its charges are free for a later month. | 0 |
| `not_sent` | Stripe never had it, and nobody can send it any more. It is canceled, and its charges are free for a later month, under a new key. If it was booked as paid, that is reversed. | 0 |
| `pending`, `in_transit` | Stripe has it and it is on its way. Its event settles it. Run this again if none comes. | 1 |

Stripe can have more than one payout with our reference, when an older server asked again after a day. The one that did not fail and was not canceled settles the record. The others moved no money, and all of them stay in the evidence. Their events do not fit the record, and stay in the report as `event_not_processed`. Stripe repeats them for some days, and one that arrives late can make a payout that you settled as `failed` or `canceled` need proof again. Run the command again then.

A payout that was closed here and that Stripe did pay is recorded as paid. If its money had been booked back, it is booked as paid again under a key of its own (`:paid:2`), and so is a second return. The report says `payout_paid_after_return` until that is done.

Its charges come back to it, also when its plan had been taken back before anybody knew that it was sent. If they went into another payout as well, the Buddy then owes them, and the next plans recover that. The report lists them as `paid_twice`. Finance can write that off with [write-off-debt](finance-disputes.md#write-a-buddys-debt-off).

In two cases nobody can say which charge was paid twice. `write-off-debt` then shows the debt with no charge, and refuses every charge with `not_this_charge`. Later earnings still recover the debt.

- The plan was taken back before migration 4394. Until then nothing kept the charges that it gave up.
- The payout had no charges. It only released money that a dispute had held.

**Not settled** means that nothing was changed. It exits with 1 and says why:

- `too_early`: it was marked less than 23 hours ago.
- `window_open`: Stripe has no such payout, and it was marked or closed less than 24 hours ago.
- `unexplained_payout`: Stripe has a payout of the same amount, or the one recorded here, with no reference of ours. It may be this one. Find out what it was for.
- `two_payouts_for_one_record`: Stripe has two that did not fail. The Buddy may have been paid twice. Settle that with Stripe first.
- `sent_more_than_once`: Stripe has several, all of them failed or were canceled, and this one was written less than 24 hours ago. Another could still arrive.
- `list_incomplete`, `old_reading`: Stripe's list was not read to its end, or too long ago.
- `recorded_payout_not_found`, `recorded_payout_not_labelled`: the payout recorded here is not in Stripe's list, or is there without our reference.
- `evidence_does_not_match`: the account is not the one on record, or the reading is not usable.
- `amount_differs`: Stripe paid out another amount or currency than is on record, or is about to. An older server may have sent the payout before it was recalculated. No command settles this, and the Buddy stays blocked, unless that payout fails. Take what Stripe shows to the Payments owner.
- `other_payout_recorded`, `belongs_to_another_payout`: Stripe's payout and the records name different payouts, and Stripe gave both references. A reference that somebody typed gives way to Stripe's. If it was typed on another payout, it is taken off that one, which still has to be settled itself. So two payouts with each other's reference can be settled one after the other.
- `provider_disagrees`: Stripe says something else than is recorded here, and both states are printed. If the payout is on its way at Stripe, run this again when it has arrived. Otherwise look into it at Stripe before the Buddy's next payout.
- `account_not_readable`: Stripe does not let us read this account, usually because it has left the platform.
- `provider_unavailable`, `degraded_unavailable`: Stripe or the database could not be read. Try again.
- `nothing_was_sent`, `already_closed`: Stripe has no such payout, and nobody thinks that it was sent.
- `payout_changed`: it changed while Stripe was read. Run it again.
- `already_decided`: it was settled this way before, and it has changed since. Or it was settled as not sent, Stripe has reported a payout for it since, and Stripe's list has none. Look at its history, and ask Stripe.
- `other_provider`, `not_found`, `not_an_administrator`, `invalid_request`: another payment provider, payout, person or reason is needed.

**Not finished** also exits with 1. Run the same command again to finish:

- `recorded_not_booked`: the payout is settled, and the books are not up to date. The outcome is printed.
- `outcome_unknown`: the database did not answer, so it may have been settled.

Exit 2 means wrong arguments or settings. Running it again is always safe: a settled payout answers the same and adds nothing.

## Compare a whole account

```sh
src/scripts/reconcile-payout --compare <stripe account id>
```

It reads every payout of the account and changes nothing. It lists payouts that were made twice, that name a record we do not have, or whose state, amount or reference is not the one recorded. That includes payouts closed here as failed or canceled that Stripe did make, and references recorded here that Stripe does not link to our record (`reference_not_ours`). One that failed or was canceled never counts as `paid_twice`. It is listed as `other_reference` when the record names the one that did not fail, and then there is nothing to do. `not_ours` is a payout without our reference: one the Buddy or Stripe made. Exit 0 means there is nothing else to look at.

## Turn payouts on

Only the database owner can do this. Compare each account first, then settle everything this lists:

```sql
SELECT * FROM public.rab_payout_findings();
SELECT public.rab_enable_payouts('<who decided this>', '<why>');
```

It also lists charges, because a payout with one of them could be too much:

- `loss_share_not_booked`: Portava's share of a loss is not booked yet. Run [settle-dispute](finance-disputes.md) on that charge's dispute.
- `journal_differs_from_payment`: the journal does not say the same about a charge as its row. Find out which is right before you go on.
- every charge whose dispute is not settled, with the reason. [finance-disputes.md](finance-disputes.md) says what to do with each.

Payouts stay off while anything is listed there. Until then every worker answers `payouts_not_enabled` and sends nothing. `SELECT public.rab_disable_payouts('<who>', '<why>')` turns them off again. A payout already sent is not called back.

Some of these cannot be settled: the account has left the platform, or nobody can explain a payout of the same amount. So that one of them does not stop every Buddy, the owner can set it aside by its id:

```sql
SELECT public.rab_enable_payouts('<who decided this>', '<why, and why each of these can wait>', ARRAY['<record>']::uuid[]);
```

This settles nothing. It stays listed, and the switch keeps who set it aside and why. A payout stays blocked, and so does what a disputed charge holds. Any other charge does not block its Buddy's payouts, but none of them can be more than the journal owes that Buddy. The call is refused unless it names every record that is still listed, and no other.

A worker can also answer, and send nothing:

- `earlier_payout_not_settled`: this Buddy has a payout that was closed without proof. Settle that one first.
- `server_clock_is_slow`: the server's clock is more than 10 minutes behind the database's. Correct the clock.
- `journal_does_not_cover_payout`: the journal owes this Buddy less than the payout. The owner report lists it as `payouts_exceed_payable`. Find what is missing in the books first.

## Chargebacks and what a Buddy owes

This command does not change the amount of any payout. A chargeback already debits the Buddy's payable account. Each plan combines the earnings that can be paid with the signed adjustment for that Buddy and currency: a negative one recovers a loss, a positive one releases earnings that were held. Zero and below-minimum balances roll forward. A payout that was returned stops counting as paid, and its chargeback stays in the journal.

## What is kept, and taking it back

Each settlement is one row in `rab_payout_reconciliations`: administrator, database time, reason, outcome, the payout before it, and what Stripe answered with Stripe's request ids. Each switch is one row in `rab_payout_switch`. Nobody can change or delete a row.

Roll back in this order: 4394, 4393, 4392, 4386, then 4347 and 4344.

- 4394 refuses once a payout has been settled, once payouts were ever enabled, or while any payout may have been sent or needs proof. It takes PR 827's claim away from the API.
- 4386 refuses while there is a payout it calculated, an unanswered request or a recorded resolution.
- Before 4347 or 4344, settle contradictory reports and outstanding losses, including those of erased payers.
