# Settle an unconfirmed Buddy refund

Use this for a refund that was sent and never answered. It keeps its charge out of every payout until somebody knows what happened. The owner report in [rab-dispute-payout-reconciliation.sql](../../sql/rab-dispute-payout-reconciliation.sql) lists these as `refund_outcome_unknown` and `refund_not_sent`.

You decide that a refund is settled. You do not decide how. The server reads Stripe, and the database works the outcome out from that reading. There is no option to say that a refund succeeded. The command sends nothing to Stripe and cannot refund anybody twice.

## Before the first use

1. Apply migration 4392 and drain older API workers.
2. The database owner adds each Finance operator. No API role can do this, and the list starts empty.

```sql
INSERT INTO public.rab_finance_operators (user_id, granted_by) VALUES ('<user id of the operator>', '<who decided this>');
```

An operator also needs an administrator's sign-in. Set `revoked_at` to take the permission away. Past decisions stay.

## Run it

Set `RAB_API_URL` to the API base including `/api` and `RAB_ADMIN_TOKEN` to your own bearer token. From the API server directory run one of these.

```sh
src/scripts/reconcile-refund <refund-uuid> --reason "No answer on 3 May, case 123"
src/scripts/reconcile-refund <refund-uuid> --reason "Refunded by hand in the dashboard, case 124" --reference <stripe refund id>
```

Give `--reference` only for a refund somebody made by hand in Stripe in place of this one. It must be on the same charge and for the same amount.

## What you get

| Outcome | Meaning | Exit |
| --- | --- | --- |
| `made` | Stripe made the refund. It is recorded and booked. | 0 |
| `failed` | Stripe tried and the refund failed. The traveller still needs their money: start a new refund. | 0 |
| `not_made` | Stripe has no such refund and can no longer make it. Start a new refund if one is still owed. | 0 |
| `pending` | Stripe has not finished. It stays blocked. Run this again later. | 1 |

Anything else changes nothing and exits with 1. The message says why:

- `window_open`: it was asked for less than 24 hours ago, so Stripe could still make it.
- `unexplained_refund`: Stripe shows a refund on this charge that no record explains. If it replaced this one, name it with `--reference`.
- `totals_disagree`, `list_incomplete`, `two_refunds_for_one_request`: Stripe's own records do not settle it yet.
- `evidence_does_not_match`, `amount_differs`: the account, payment, currency or amount is not the one on record.
- `recorded_not_booked`: the refund is settled and the books are not up to date. Run the same command again to finish.

Exit 2 means wrong arguments or settings. Running it again is always safe: a settled refund answers the same and adds nothing.

## What is kept

Each decision is one row in `rab_refund_reconciliations`: operator, database time, reason, outcome, the refund before it, and everything Stripe answered with Stripe's request ids. Nobody can change or delete a row. The 4392 rollback refuses to run while there is one.
