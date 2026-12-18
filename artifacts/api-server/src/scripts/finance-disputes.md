# Lost and contradictory disputes

Three commands for a Finance operator. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists what they are for.

| Report line | Command |
| --- | --- |
| `buddy_dispute` with a contradiction | `settle-dispute` |
| `loss_share_not_booked`, `loss_not_booked` | `settle-dispute` |
| `payee_owes_platform`, `write_off_exceeds_debt` | `write-off-debt` |
| `owed_by_erased_account` | `write-off-fare-loss` |

Most losses need none of this. A lost dispute is booked by itself: the Buddy bears their part of what they earned from the charge, and Portava gives its fee back for the rest. While a dispute is open, only the disputed amount is held.

## Before the first use

1. Apply migration 4393 and drain older API workers.
2. Add each Finance operator as in [reconcile-refund.md](reconcile-refund.md). The same list is used here.
3. Set `RAB_API_URL` to the API base including `/api` and `RAB_ADMIN_TOKEN` to your own bearer token. Run the commands from the API server directory.

Amounts are in minor units: 3600 is USD 36.00 and JPY 3600.

## Settle a dispute

Use it when the provider's reports contradict each other, or when a report never came.

```sh
src/scripts/settle-dispute <payment-uuid> <stripe dispute id> --reason "Reported won, then lost. Case 130"
```

You decide that it is settled, not how. The server reads the dispute from Stripe and the database works out the rest. There is no option to state the outcome.

- `won`: anything booked as lost is reversed. The history stays.
- `lost`: the Buddy's part and Portava's part are booked.
- Not closed yet: nothing changes, the amount stays held, and the exit is 1.

`fee_given_up` means Portava already gave a fee back for a loss that turns out to be won. That money cannot be fetched back. The answer names the amount. If you accept it, run the command again with `--accept-fee-loss <that amount>`. It is recorded as the cost of the decision.

`decisionId` is empty when nothing contradicted the provider's answer. It was then taken in as its event would have been.

## Write a Buddy's debt off

Look first. This changes nothing.

```sh
src/scripts/write-off-debt <party-uuid> USD
```

Then name the amount to give up and the `debtMinor` you were shown. A debt that has changed since is shown again and nothing is written off.

```sh
src/scripts/write-off-debt <party-uuid> USD --amount 3600 --seen 3600 --reason "Account erased. Case 131"
```

A write-off covers a debt. It never becomes money to pay out. When the debt goes away later, because a payout came back or a dispute was won, the report says `write_off_exceeds_debt`. Take that part back with the `unusedWriteOffMinor` you were shown:

```sh
src/scripts/write-off-debt <party-uuid> USD --take-back 3600 --reason "Payout was returned. Case 131"
```

## Write an erased payer's lost fare off

Only when the payer's account is gone, so the loss can never be booked against it. Every other loss is refused.

```sh
src/scripts/write-off-fare-loss <fare-uuid> <stripe dispute id> --amount 6000 --reason "Account erased. Case 132"
```

Contradictory reports about a trail fare stay held. There is no command for them yet.

## Portava's share that no fee covers

`loss_cover_not_funded` means Portava bears more than the fee it collected on that charge. Nothing sends that difference by itself: Finance adds it to the Buddy's balance at Stripe. The report cannot see that it was sent, so the line stays. Put the payment id in the description of the transfer, and look for that id at Stripe before sending anything, so that it is sent once.

## Exit codes and records

Exit 0 is done, 1 is not done with the reason, 2 is wrong arguments or settings. Running a command again is safe: nothing is recorded twice.

Each decision is one row in `rab_finance_decisions`: operator, database time, reason, what it rested on and how things stood before. Nobody can change or delete a row. The 4393 rollback refuses to run while there is one.
