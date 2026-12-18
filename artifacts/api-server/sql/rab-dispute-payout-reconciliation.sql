-- What is still unresolved about lost disputes and payouts, and whether the journal agrees with itself per currency.
--
-- READ ONLY. It runs in one read-only snapshot, writes nothing, calls no provider and creates nothing. Run it as the
-- database owner: the functions it reads (4344, 4347) are closed to every API role. It names rows and provider
-- references, never people.
--
--   psql "$DATABASE" -X -v ON_ERROR_STOP=1 -f artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql
--
-- FIRST RESULT: one row per unresolved fact. No rows means nothing is open. Nothing here is decided or corrected.
--   buddy_dispute   the findings of 4344's rab_dispute_findings(), by their own names
--   trail_dispute   a lost fare dispute that is not booked: `owed` (the recovery books it) or held, by 4347's reasons
--   payout_outcome_unknown      asked for, and no answer was recorded. It may have left. The provider's event settles it,
--                               or the same request again within a day of the first; after that only the provider knows.
--   payout_paid_not_booked      the provider paid it and the journal has no payout. Usually a lost dispute took the money
--                               back first and the journal will not take the payee below zero (3822).
--   payout_ended_not_reversed   booked as paid, later reported failed, returned or canceled, and not booked back
--   payout_booked_not_paid      booked as paid, and the row does not say so
--   payout_paid_after_return    the row says paid, and its return is booked
--   charge_in_ended_payout      a charge still tied to a payout that ended, so no plan will pick it up
--   unsent_payout_changed       a planned or held payout with a disputed or reversed charge in it: it will not be sent as
--                               it stands, and its other charges wait with it
--   payouts_exceed_payable      the payouts not yet booked add up to more than the payee is owed (by this much)
--   payee_owes_platform         the payee's balance is below zero (by this much). Who carries it is not decided.
--   event_not_processed         a provider event that arrived over an hour ago and was never finished
--   event_matched_nothing       a dispute or payout event that named no row here. Look it up at the provider.
--   balance_differs             an account whose stored balance is not the sum of its entries
--   currency_unbalanced         a currency whose entries do not add up to zero
-- SECOND RESULT: the journal per currency and account type: entries, and the stored balances beside them.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH booked AS MATERIALIZED (
  SELECT t.idempotency_key AS key FROM public.payment_transactions t WHERE t.scope = 'rab_payments' AND t.idempotency_key LIKE 'rabpayout:%'
), payouts AS MATERIALIZED (
  SELECT o.*, EXISTS (SELECT FROM booked b WHERE b.key = 'rabpayout:' || o.id || ':paid') AS paid_booked,
         EXISTS (SELECT FROM booked b WHERE b.key = 'rabpayout:' || o.id || ':returned') AS return_booked
    FROM public.rent_buddy_monthly_payouts o
), payable AS MATERIALIZED (
  SELECT a.owner_id AS party, a.currency::text AS currency, coalesce(sum(e.amount_minor), 0)::bigint AS minor
    FROM public.payment_accounts a LEFT JOIN public.payment_ledger_entries e ON e.account_id = a.id
   WHERE a.account_type = 'user_payable' GROUP BY 1, 2
)
SELECT 'buddy_dispute' AS area, f.finding, f.payment_id::text AS record, f.dispute_ref AS provider_ref, p.currency,
       coalesce(p.disputes -> f.dispute_ref -> 'accepted' ->> 'amountMinor', p.disputes -> f.dispute_ref -> 'reconcile' ->> 'amountMinor')::bigint AS minor, p.updated_at AS since
  FROM public.rab_dispute_findings() f LEFT JOIN public.rent_buddy_booking_payments p ON p.id = f.payment_id
UNION ALL
SELECT 'trail_dispute', l.status, l.instruction::text, l.dispute, l.currency, l.amount_minor, l.at FROM public.trail_fare_losses(NULL) l WHERE l.status <> 'posted'
UNION ALL
SELECT 'payout', x.finding, o.id::text, o.payout_ref, o.currency, o.amount_minor, o.updated_at
  FROM payouts o CROSS JOIN LATERAL (VALUES
    ('payout_outcome_unknown', o.state = 'planned' AND o.payout_ref IS NULL AND o.failure_code = 'no_answer_recorded'),
    ('payout_paid_not_booked', o.state = 'paid' AND NOT o.paid_booked),
    ('payout_ended_not_reversed', o.state IN ('failed', 'returned', 'canceled') AND o.paid_booked AND NOT o.return_booked),
    ('payout_booked_not_paid', o.state NOT IN ('paid', 'failed', 'returned', 'canceled') AND o.paid_booked),
    ('payout_paid_after_return', o.state = 'paid' AND o.return_booked),
    ('unsent_payout_changed', o.state IN ('planned', 'held') AND EXISTS (SELECT FROM public.rent_buddy_booking_payments p
       WHERE p.id = ANY (o.booking_payment_ids) AND p.state IN ('disputed', 'reversed')))) AS x(finding, found)
 WHERE x.found
UNION ALL
SELECT 'payout', 'charge_in_ended_payout', p.id::text, o.payout_ref, p.currency, p.amount_captured_minor - p.amount_refunded_minor, p.updated_at
  FROM public.rent_buddy_booking_payments p JOIN payouts o ON o.id = p.payout_id WHERE o.state IN ('failed', 'returned', 'canceled')
UNION ALL
SELECT 'payout', 'payouts_exceed_payable', o.recipient_party_id::text, NULL, o.currency, sum(o.amount_minor)::bigint - coalesce(b.minor, 0), min(o.created_at)
  FROM payouts o LEFT JOIN payable b ON b.party = o.recipient_party_id AND b.currency = o.currency
 WHERE o.state IN ('planned', 'held', 'requested', 'pending', 'in_transit', 'paid') AND NOT o.paid_booked
 GROUP BY o.recipient_party_id, o.currency, b.minor HAVING sum(o.amount_minor) > coalesce(b.minor, 0)
UNION ALL
SELECT 'payout', 'payee_owes_platform', b.party::text, NULL, b.currency, -b.minor, NULL FROM payable b WHERE b.minor < 0
UNION ALL
SELECT 'event', CASE WHEN e.processed_at IS NULL THEN 'event_not_processed' ELSE 'event_matched_nothing' END, e.event_type, e.provider_event_id, NULL, NULL, e.received_at
  FROM public.payment_webhook_events e
 WHERE (e.processed_at IS NULL AND e.received_at < now() - interval '1 hour') OR (e.outcome = 'ignored' AND e.event_type ~ '(dispute|payout)')
UNION ALL
SELECT 'journal', 'balance_differs', a.id::text, a.account_type, a.currency::text, coalesce(b.balance_minor, 0) - coalesce(e.minor, 0), b.updated_at
  FROM public.payment_accounts a LEFT JOIN public.payment_account_balances b ON b.account_id = a.id
  LEFT JOIN (SELECT account_id, sum(amount_minor)::bigint AS minor, count(*) AS n FROM public.payment_ledger_entries GROUP BY 1) e ON e.account_id = a.id
 WHERE (coalesce(b.balance_minor, 0), coalesce(b.entry_count, 0)) IS DISTINCT FROM (coalesce(e.minor, 0), coalesce(e.n, 0))
UNION ALL
SELECT 'journal', 'currency_unbalanced', NULL, NULL, e.currency::text, sum(e.amount_minor)::bigint, NULL FROM public.payment_ledger_entries e GROUP BY e.currency HAVING sum(e.amount_minor) <> 0
ORDER BY 1, 2, 3, 4;

SELECT a.currency::text AS currency, a.account_type, count(DISTINCT a.id) AS accounts, coalesce(sum(e.minor), 0)::bigint AS entries_minor, coalesce(sum(b.balance_minor), 0)::bigint AS balances_minor
  FROM public.payment_accounts a LEFT JOIN public.payment_account_balances b ON b.account_id = a.id
  LEFT JOIN (SELECT account_id, sum(amount_minor)::bigint AS minor FROM public.payment_ledger_entries GROUP BY 1) e ON e.account_id = a.id
 GROUP BY 1, 2 ORDER BY 1, 2;

COMMIT;
