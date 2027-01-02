# Lost and contradictory disputes

Three commands for a Finance operator. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists what they are for.

| Report line | Command |
| --- | --- |
| `buddy_dispute` with a contradiction, or `unreadable` | `settle-dispute` |
| `loss_share_not_booked`, `loss_not_booked` | `settle-dispute` |
| `payee_owes_platform`, `write_off_exceeds_debt`, `paid_twice` | `write-off-debt` |
| `owed_by_erased_account`, `booked_against_erased_account` | `write-off-fare-loss` |
| `loss_fee_not_returned`, `refund_fee_not_returned`, `loss_cover_not_funded`, `journal_differs_from_payment`, `payee_balance_unexplained`, `disputed_unexplained`, `reversed_unexplained`, `booking_without_loss`, `booking_without_payment` | none: see [Lines without a command](#lines-without-a-command) |

Most losses need none of this. A lost dispute is booked by itself: the Buddy bears their part of what they earned from the charge, and Portava gives its fee back for the rest. While a dispute is open, only the disputed amount is held, unless its report could not be read. All of it is, also the part that is more than the Buddy earned from that charge, because Stripe takes the whole amount from their balance when the dispute opens.

A refund that somebody makes by hand at Stripe after the Buddy was paid for the charge is treated the same way. Of 11.00 refunded on a charge of 44.00 with a fee of 8.00, 9.00 come off the Buddy's next payouts and Portava gives 2.00 of its fee back by itself. When the Buddy earns nothing more, the rest stays in the report as `payee_owes_platform`. Nothing is written off until you decide it.

## Before the first use

1. Apply migrations 4386, 4392 and 4393, in that order. Stop new traffic to the API workers from before it and let them finish.
2. Check that the books agree. Start the new workers only when this returns no row. Let an old worker take the provider's event for a listed payment again first, because a new worker would book it a second time.

   ```sql
   SELECT * FROM public.rab_payment_books() WHERE (payable_minor, clearing_minor) IS DISTINCT FROM (payable_booked, clearing_booked);
   ```
3. Add each Finance operator as in [reconcile-refund.md](reconcile-refund.md). The same list is used here.
4. Set `RAB_API_URL` to the API base including `/api` and `RAB_ADMIN_TOKEN` to your own bearer token. Run the commands from the API server directory.

Amounts are in minor units: 3600 is USD 36.00 and JPY 3600.

## Settle a dispute

Use it when the provider's reports contradict each other, or when a report never came.

```sh
src/scripts/settle-dispute <payment-uuid> <stripe dispute id> --reason "Reported won, then lost. Case 130"
```

You decide that it is settled, not how. The server reads the dispute from Stripe and the database works out the rest. There is no option to state the outcome.

- `won`: anything booked as lost is reversed. The history stays.
- `lost`: the Buddy's part and Portava's part are booked. If it was booked for another amount before, that booking is reversed and the provider's amount is booked.
- Not closed yet: nothing changes, the amount stays held, and the exit is 1.

`fee_given_up` means Portava already gave a fee back for a loss that turns out to be won or smaller. That money cannot be fetched back. The answer names the amount. If you accept it, run the command again with `--accept-fee-loss <that amount>`. It is recorded as the cost of the decision.

The line `unreadable` means that Stripe sent a report this server could not read in full, for example with a status that is new. All of its charge is held, not only the disputed amount, because the amount or the outcome is not certain. A later report does not release it. Once Stripe has closed the dispute, settle it with this command. If the answer is that the dispute could not be read, or says something this server does not know, nothing was changed: the server has to learn it first.

`decisionId` is empty when nothing contradicted the provider's answer. It was then taken in as its event would have been. Run again on a settled dispute, the command names the decision that settled it.

Two refusals stay refusals, and the amount stays held. A dispute in another currency than the charge (`evidence_does_not_match`) and losses above what was captured (`exceeds_charge`) need a decision this command cannot record.

Reports can come late. One from before Stripe was read is ignored when a decision settled the dispute. When nothing contradicted Stripe's answer there was no decision, and such a report holds the amount again. Run the command once more then.

`balance_too_low` means the Buddy's account in the journal cannot take the booking. Nothing was changed. Compare the account with the report first.

`state_unexplained` means Stripe closed this dispute, and the charge is still held here although no dispute explains it. Nothing was settled: see `reversed_unexplained` below.

## Write a Buddy's debt off

Look first. This changes nothing.

```sh
src/scripts/write-off-debt <party-uuid> USD
```

`charges` lists the charges that left the debt, and how much each one left: by a loss, by a refund after its payout, or because two payouts paid it. Name one of them, the amount to give up, and the `debtMinor` you were shown. A debt that has changed since is shown again and nothing is written off. A debt from several charges takes one command per charge. Later earnings pay the oldest loss first, so a charge that they made good is not listed any more.

While a dispute is open, its amount counts in `debtMinor`, and no charge is listed for it. It is not owed before the dispute is lost, so nothing can be written off for it.

```sh
src/scripts/write-off-debt <party-uuid> USD --payment <payment-uuid> --amount 3600 --seen 3600 --reason "Account erased. Case 131"
```

A write-off covers what that one charge left, from the losses and refunds it had then. It never becomes money to pay out, and it never covers a later loss or refund, or a debt from another charge. When two refunds by hand were made and one of them fails, Stripe's total does not say which: the one you wrote off is taken to be the one that stands. A write-off for a charge that two payouts paid covers that only while both payouts stand.

A refund that this platform sent, and that stood when you wrote the debt off, stays covered when it fails and the traveller gets the money after all: Stripe makes it later, somebody makes it by hand at Stripe in its place, or you confirm a bank transfer for it. Leave the write-off as it is. While the refund is open, its amount is held, so a payout in that time can be smaller. The Buddy gets that part with a later payout. When it was made by hand, give the failed refund up with `--owed 0 --paid-outside 0`, as [reconcile-refund.md](reconcile-refund.md) says. As long as you have not given the failed refund up, nothing of the write-off can be taken back for it, because Stripe can still make it. When you give it up and nobody pays the traveller, or money that was given by hand before covers it already, the report shows `write_off_exceeds_debt` for its part.

When the charge has more for the Buddy again, because its dispute was won or became smaller, that comes off what was written off first. Only what is left after that is the Buddy's. `settle-dispute` takes that part of the write-off back by itself.

When the debt goes away in another way, above all because a payout came back, the report says `write_off_exceeds_debt`. Take that part back with the `unusedWriteOffMinor` you were shown:

```sh
src/scripts/write-off-debt <party-uuid> USD --take-back 3600 --reason "Payout was returned. Case 131"
```

What was taken back stays taken back. When a dispute that was settled as won is lost again, look at the debt again. The Buddy then owes their part of that loss, also the part that had been written off before. If it is still to be forgiven, write it off again: that is a new decision.

A write-off changes the records here and sends nothing. The amount is still missing from the Buddy's balance at Stripe, because the lost dispute, the refund or the second payout took it there. Finance adds it to that balance before the Buddy's next payout. Until then Stripe refuses the payout with `insufficient_balance`, every month, although it is planned in full here. No record here says whether the money was added, so look in Stripe for an earlier transfer first.

## Write an erased payer's lost fare off

Only when the payer's account is gone. The loss can then never be booked against it, or was booked before and is never repaid. Every other loss is refused.

```sh
src/scripts/write-off-fare-loss <fare-uuid> <stripe dispute id> --amount 6000 --reason "Account erased. Case 132"
```

Contradictory reports about a trail fare stay held. There is no command for them yet.

## Lines without a command

- `loss_fee_not_returned`: Stripe refused to give Portava's fee back for a lost dispute. Open the application fee of that charge in Stripe and look at what went back already: an event that could not be booked yet leaves the line standing although Stripe has returned the fee. Return only what is missing. Stripe's event books it here. While another report contradicts the loss the line is not shown. Settle the dispute first, because a fee that went back cannot be fetched again.
- `refund_fee_not_returned`: money went back on a charge and Portava's part of the fee did not, usually because somebody refunded it by hand. Return it the same way. Until then the Buddy pays for it. One case ends by itself: the charge is in a payout that is still on its way. Once Stripe says that it arrived, Portava gives the fee back. Wait for that.
- `loss_cover_not_funded`: Portava bears more than the fee it collected on that charge. Nothing sends the difference by itself. Finance adds it to the Buddy's balance at Stripe. No record of that is kept here and the line stays, so look in Stripe for an earlier transfer first.
- `journal_differs_from_payment`: the journal and the payment say different things. Do not pay this Buddy until it is explained. Compare the payment's entries with the charge in Stripe. If an event never arrived, have Stripe send it again. If something was booked twice, reverse the extra transaction in the journal.
- `payee_balance_unexplained`: something is booked on this Buddy's account in the journal that is no payment, payout or write-off of theirs. The amount is what it added, and below zero what it took. Their debt by the payments is then not their debt by the journal, so `write-off-debt` answers `journal_differs`, or a payout is refused with `journal_does_not_cover_payout`. Find the transaction among the entries of that account. If it is wrong, reverse it in the journal. A reversal that takes more from the account than it has is refused until the Buddy has earned that much.
- `disputed_unexplained`, `reversed_unexplained`: the charge is held, and no dispute on record says why. An older server left it like that. Look the charge up in Stripe. If a dispute is missing here, `settle-dispute` with its id takes it in.
- `booking_without_loss`, `booking_without_payment`: the journal has a chargeback that no accepted loss, or no payment, explains. Find out where it came from. If it is wrong, reverse it in the journal.

The last four keep payouts off until the owner sets them aside: see [reconcile-payout.md](reconcile-payout.md#turn-payouts-on). What the charge holds stays held.

## Exit codes and records

Exit 0 is done, 1 is not done with the reason, 2 is wrong arguments or settings. Running a command again is safe: nothing is recorded twice.

Each decision is one row in `rab_finance_decisions`: operator, database time, reason, what it rested on and how things stood before. Nobody can change or delete a row. The 4393 rollback refuses to run while there is one.
