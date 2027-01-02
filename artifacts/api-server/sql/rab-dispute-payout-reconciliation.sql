-- What is still unresolved about disputes and Buddy payouts and refunds, and whether the journal agrees with itself per
-- currency. It does not look at trail refunds, or at anything only the provider knows.
--
-- It needs 4344, 4347 and 4393 in place. With one of them rolled back it stops at once and prints nothing.
--
-- READ ONLY. It runs in one read-only snapshot, writes nothing, calls no provider and creates nothing. Run it as the
-- database owner: the functions it reads (4344, 4347, 4393) are closed to every API role. It names rows and provider
-- references, never people.
--
--   psql "$DATABASE" -X -v ON_ERROR_STOP=1 -f artifacts/api-server/sql/rab-dispute-payout-reconciliation.sql
--
-- FIRST RESULT: one row per fact that does not agree, or that nobody finished. Nothing here is decided or corrected.
-- A posting that was reversed does not count as booked, until its reversal is itself reversed.
--   buddy_dispute   the findings of 4344's rab_dispute_findings(), by their own names. Those count a chargeback as not
--                   booked once anybody has reversed it, also when that reversal was itself reversed.
--                   Finance settles a contradiction with settle-dispute, and `unreadable` (4393) as well.
--   buddy_loss      the findings of 4393's rab_loss_findings(): who bears a loss, and what is still to be done about it
--     loss_share_not_booked         Portava's share is not in the books: a loss accepted before 4393, or a provider fee reported
--                                   since. The next event of that dispute books it, and so does settle-dispute.
--     loss_fee_not_returned         Portava's share is booked, and its fee is not back with the Buddy at the provider yet. Not listed
--                                   while another report contradicts the loss. Look at the provider first what went back already.
--     loss_cover_not_funded         no fee is left to cover this much of Portava's share. Finance funds the Buddy's balance. Nothing
--                                   records that here and the line stays, so look at the provider first whether it was done.
--     refund_fee_not_returned       money went back on this charge and this much of Portava's fee did not go with it, usually
--                                   because the refund was made by hand. The Buddy pays for it until the fee is returned.
--     journal_differs_from_payment  what is booked for this payment is not what its row says (by this much)
--     paid_twice                    two payouts paid this charge, and the Buddy still owes this much of it. Later earnings
--                                   cover it, or Finance writes it off with write-off-debt and this charge's id.
--     write_off_exceeds_debt        more is written off for this party than the charges it was for still take, or a write-off for
--                                   a second payment outlived one of the two payouts. Take the rest back with write-off-debt.
--   trail_dispute   a lost fare dispute that is not booked: `owed` (the recovery books it), `owed_by_erased_account`
--                   (it cannot: the payer's account is gone. Finance writes it off with write-off-fare-loss),
--                   `booked_against_erased_account` (booked before the account was erased, and never repaid: the same
--                   command), `loss_booked_then_reversed`, or held, by 4347's reasons. One written off is not listed.
--   payout_outcome_unknown      asked for, and no answer was recorded. It may have left. The provider's event settles it,
--                               or an administrator settles it from the provider's records with reconcile-payout after 23 hours.
--                               A held payout is listed too when an older worker may have sent it (4394). Never resend.
--   payout_closed_without_proof closed by an older worker without the provider's reference, or on an administrator's word, or
--                               the provider has reported a payout for it since. It may have been paid, so its Buddy gets no
--                               other payout until reconcile-payout settles it (4394).
--   payout_no_final_report      asked for, and nothing heard for over 7 days. Look it up at the provider.
--   payout_paid_not_booked      the provider paid it and the journal has no payout. Run settlement again.
--   payout_ended_not_reversed   booked as paid, later reported failed, returned or canceled, and not booked back
--   payout_booked_not_paid      booked as paid, and the row does not say so
--   payout_paid_after_return    the row says paid, and the last thing booked for it is its return. When the provider proved
--                               that it paid, reconcile-payout books it again, once.
--   payout_return_not_owed      a return is booked and the payout is not: the payee was credited twice, usually because
--                               the booking was also reversed by hand
--   charge_in_ended_payout      a charge still tied to a payout that ended, or whose plan was taken back, so no plan will
--                               pick it up. Run the payout that the charge's payout_id names: it sends nothing, and lets the charge go.
--   charge_not_in_its_payout    a live or paid payout lists this charge, and the charge is not tied to it. If the payout
--                               is still planned, plan the same month again: that ties it. If it stays listed here, run the
--                               payout: it sends nothing, takes the plan back and lets its other charges go.
--   charge_not_listed           a charge is tied to a planned or held payout that does not list it. Run that payout, as above.
--   unsent_payout_changed       a planned or held payout whose charges no longer add up to it (a dispute, or a refund since).
--                               Run a planned one: it is recalculated, or taken back so that the next plan pays what is left
--   payouts_exceed_payable      the payouts not yet booked, or booked back, add up to more than the payee is owed (by this much). The journal
--                               does not cover them, and one that was not sent yet is refused until it does (4394).
--   payee_owes_platform         the payee's balance is below zero (by this much). The Buddy owes it against future earnings,
--                               unless Finance writes it off with write-off-debt.
--   payment_end_not_confirmed   an attempt to pay that was over here, and the provider has not said that it ended: the payer's
--                               card form can still complete it. Cancelling the booking again, a new checkout of it, or
--                               cancelling it at the provider ends it.
--   cancelled_booking_paid      a cancelled, declined or expired booking still holds this much, and no refund that stands asks for it. The payment
--                               may have gone through after the cancellation, only a part went back, or the refund was refused. Support
--                               decides what goes back. A refund that support decided or Finance gave up since the cancellation settles it.
--   booking_paid_twice          more than one payment of a booking that stands holds the traveller's money, usually because an
--                               earlier attempt went through late. One of them is too many, by this much: a booking is paid
--                               once. `record` is the booking, and the payments are named beside it. Support gives one back.
--                               None of them enters a payout until Finance has decided about it (bookingPaidTwice in payouts.ts).
--   second_payment_unresolved   the booking holds the traveller's money by another payment, and this one took this much as well. It
--                               is gone: by a refund recorded here, by hand, or by a lost dispute. That alone settles nothing. The
--                               other payment stays out of payouts until Finance has decided. Nothing here can record that
--                               decision yet, so the line stays.
--   refund_not_sent             a refund recorded over an hour ago that no worker has sent
--   refund_outcome_unknown      a refund recorded over an hour ago that was sent, and no answer was recorded. It may have left.
--   refund_no_final_report      a refund the provider took, and nothing heard for over 7 days
--   refund_not_booked           this much of the refunds that were made is not in the payment's own total, or the provider
--                               stated that much more than it beside one of them, and the charge was not read since. Its payout
--                               waits until then (refundHold in payouts.ts is the same rule). `record` is the payment, and the refunds
--                               that were made are named beside it. Run reconcile-refund on the last of them again, or have the
--                               provider send the charge's last event again.
--   refund_failed_not_repeated  a refund failed, and the traveller is still owed this much of it. It is kept out of payouts
--                               until it is asked for again (repeat-refund) or Finance gives it up (give-up-refund).
--                               It is listed again after it was given up when money given back by hand had covered it and
--                               that came back. repeat-refund does not send it then: support makes a new refund, and
--                               Finance gives this one up once more. The refund of a reviewed settlement cannot be given up
--                               while that is open. Ask for it again, or make it by hand at the provider, which settles the
--                               review. One that can never reach the traveller that way stays listed, and its charge stays
--                               out of payouts, until the owner decides who bears it.
--   refund_failed_still_counted a refund failed, and the provider's total for the charge counts money as returned that no
--                               other refund that was made here explains: it still counts the failed one, or money was given
--                               back by hand, in its place or for something else. When another refund of the charge is on its
--                               way, wait until that has ended. Look up whether the traveller has this refund. If so, or
--                               once they do, give-up-refund with 0 clears the line. Its charge waits for that before it is
--                               paid out. When it was paid out already, up to this much of what else the Buddy is owed waits.
--                               One that was asked again since cannot be given up, and its line stays while the provider's
--                               total does. When the provider still counts the failed one, the Buddy was paid that much
--                               less: settle it with the provider. When the money was given by hand for something else,
--                               nothing has to be settled.
--   event_not_processed         a provider event that arrived over an hour ago and was never finished. Only another delivery
--                               of it clears the line: have the provider send it again. When it no longer can, compare
--                               the event with what it was about, and leave the line.
--   payee_balance_unexplained   this much is booked on a payee's account, and no payment, payout or write-off of theirs explains
--                               it. What they owe by their payments is not what they owe by the journal: write-off-debt answers
--                               journal_differs, or the next payout is refused. Find the booking, and reverse it if it is wrong.
--   balance_differs             an account whose stored balance is not the sum of its entries
--   currency_unbalanced         a currency whose entries do not add up to zero
-- SECOND RESULT: what is waiting for somebody else, or has to be looked up once. It does not have to be empty.
--   dispute_open                the issuer has not closed it, as far as the provider has said; `since` is its last word
--   event_matched_nothing       a dispute or payout event that named no row here. Look it up at the provider. It stays
--                               listed. The platform's own payouts to its bank are left out.
-- THIRD RESULT: the journal per currency and account type: entries, and the stored balances beside them.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;

WITH RECURSIVE chain AS (
  SELECT t.scope, t.idempotency_key AS key, t.id, 0 AS reversals FROM public.payment_transactions t
   WHERE (t.scope = 'rab_payments' AND t.idempotency_key LIKE 'rabpayout:%') OR (t.scope = 'trail_fare' AND t.kind = 'chargeback')
  UNION ALL
  SELECT c.scope, c.key, t.id, c.reversals + 1 FROM chain c JOIN public.payment_transactions t ON t.reverses_transaction_id = c.id
), booked AS MATERIALIZED (
  SELECT c.scope, c.key FROM chain c GROUP BY 1, 2 HAVING max(c.reversals) % 2 = 0
), payouts AS MATERIALIZED (
  -- How often its payment and its return stand. One that is paid again after its return is booked under a new key (payoutKey).
  SELECT o.*, coalesce(b.paid, 0) AS paid, coalesce(b.returned, 0) AS returned FROM public.rent_buddy_monthly_payouts o
    LEFT JOIN (SELECT split_part(key, ':', 2) AS id, count(*) FILTER (WHERE split_part(key, ':', 3) = 'paid') AS paid, count(*) FILTER (WHERE split_part(key, ':', 3) = 'returned') AS returned
                 FROM booked WHERE scope = 'rab_payments' GROUP BY 1) b ON b.id = o.id::text
), payable AS MATERIALIZED (
  SELECT a.owner_id AS party, a.currency::text AS currency, coalesce(sum(e.amount_minor), 0)::bigint AS minor
    FROM public.payment_accounts a LEFT JOIN public.payment_ledger_entries e ON e.account_id = a.id
   WHERE a.account_type = 'user_payable' GROUP BY 1, 2
), books AS MATERIALIZED (
  SELECT p.recipient_party_id AS party, p.currency, k.payable_booked FROM public.rab_payment_books() k JOIN public.rent_buddy_booking_payments p ON p.id = k.payment_id
)
SELECT 'buddy_dispute' AS area, f.finding, f.payment_id::text AS record, f.dispute_ref AS provider_ref, p.currency,
       coalesce(p.disputes -> f.dispute_ref -> 'accepted' ->> 'amountMinor', p.disputes -> f.dispute_ref -> 'reconcile' ->> 'amountMinor')::bigint AS minor, p.updated_at AS since
  FROM public.rab_dispute_findings() f LEFT JOIN public.rent_buddy_booking_payments p ON p.id = f.payment_id
UNION ALL
SELECT 'buddy_loss', f.finding, f.record::text, (SELECT string_agg(d.key, ',' ORDER BY d.key) FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL jsonb_each(p.disputes) d
         WHERE p.id = f.record AND d.value #>> '{accepted,state}' = 'lost'), f.currency, f.minor, NULL FROM public.rab_loss_findings() f
UNION ALL
SELECT 'trail_dispute', l.finding, l.instruction::text, l.dispute, l.currency, l.amount_minor, l.at
  FROM (SELECT l.*, CASE WHEN l.status = 'owed' AND NOT EXISTS (SELECT FROM public.profiles u WHERE u.id = l.payer) THEN 'owed_by_erased_account'
         WHEN l.status = 'posted' AND NOT EXISTS (SELECT FROM booked b WHERE b.scope = 'trail_fare' AND b.key = l.journal_key) THEN 'loss_booked_then_reversed'
         WHEN l.status = 'posted' AND NOT EXISTS (SELECT FROM public.profiles u WHERE u.id = l.payer)
          AND NOT EXISTS (SELECT FROM public.rab_finance_decisions w WHERE w.fare_key = l.journal_key) THEN 'booked_against_erased_account'
         ELSE l.status END AS finding FROM public.trail_fare_losses(NULL) l) l
 WHERE l.finding NOT IN ('posted', 'written_off')
UNION ALL
SELECT 'payout', x.finding, o.id::text, o.payout_ref, o.currency, o.amount_minor, o.updated_at
  FROM payouts o CROSS JOIN LATERAL (VALUES
    ('payout_outcome_unknown', o.state IN ('planned','held') AND o.payout_ref IS NULL AND o.failure_code = 'no_answer_recorded'),
    ('payout_closed_without_proof', to_jsonb(o)->>'proof_needed' IS NOT NULL), -- 4394's column, which may not be there yet
    ('payout_no_final_report', o.state IN ('requested', 'pending', 'in_transit') AND o.updated_at < now() - interval '7 days'),
    ('payout_paid_not_booked', o.state = 'paid' AND o.paid = 0),
    ('payout_ended_not_reversed', o.state IN ('failed', 'returned', 'canceled') AND o.paid > o.returned),
    ('payout_booked_not_paid', o.state NOT IN ('paid', 'failed', 'returned', 'canceled') AND o.paid > o.returned),
    ('payout_paid_after_return', o.state = 'paid' AND o.returned > 0 AND o.paid <= o.returned),
    ('payout_return_not_owed', o.returned > o.paid),
    -- Compare the planned cash amount after the recorded adjustment, every loss and what disputes hold now (4393).
    ('unsent_payout_changed', o.state IN ('planned', 'held') AND o.amount_minor IS DISTINCT FROM o.adjustment_minor +
       (SELECT coalesce(sum(greatest(0, c.net_minor) - c.held_minor), 0)
       FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL public.rab_charge_position(p) c
       WHERE p.id = ANY (o.booking_payment_ids) AND p.payout_id = o.id
         AND p.state IN ('succeeded','partially_refunded','disputed','reversed')))) AS x(finding, found)
 WHERE x.found
UNION ALL
SELECT 'payout', 'charge_in_ended_payout', p.id::text, o.payout_ref, p.currency, p.amount_captured_minor - p.amount_refunded_minor, p.updated_at
  FROM public.rent_buddy_booking_payments p JOIN payouts o ON o.id = p.payout_id WHERE o.state IN ('failed', 'returned', 'canceled', 'carried_forward')
UNION ALL
SELECT 'payout', 'charge_not_in_its_payout', p.id::text, o.payout_ref, p.currency, p.amount_captured_minor - p.amount_refunded_minor, p.updated_at
  FROM payouts o JOIN public.rent_buddy_booking_payments p ON p.id = ANY (o.booking_payment_ids)
 WHERE o.state IN ('planned', 'held', 'requested', 'pending', 'in_transit', 'paid') AND p.payout_id IS DISTINCT FROM o.id
UNION ALL
SELECT 'payout', 'charge_not_listed', p.id::text, o.payout_ref, p.currency, p.amount_captured_minor - p.amount_refunded_minor, p.updated_at
  FROM public.rent_buddy_booking_payments p JOIN payouts o ON o.id = p.payout_id WHERE o.state IN ('planned', 'held') AND NOT (p.id = ANY (o.booking_payment_ids))
UNION ALL
SELECT 'payout', 'payouts_exceed_payable', o.recipient_party_id::text, NULL, o.currency, sum(o.amount_minor)::bigint - coalesce(b.minor, 0), min(o.created_at)
  FROM payouts o LEFT JOIN payable b ON b.party = o.recipient_party_id AND b.currency = o.currency
 WHERE o.state IN ('planned', 'held', 'requested', 'pending', 'in_transit', 'paid') AND o.paid <= o.returned
 GROUP BY o.recipient_party_id, o.currency, b.minor HAVING sum(o.amount_minor) > coalesce(b.minor, 0)
UNION ALL
SELECT 'payout', 'payee_owes_platform', b.party::text, NULL, b.currency, -b.minor, NULL FROM payable b WHERE b.minor < 0
UNION ALL
SELECT 'payment', x.finding, p.id::text, p.intent_ref, p.currency, x.minor, p.updated_at
  FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_bookings b ON b.id = p.booking_id CROSS JOIN LATERAL (SELECT
    CASE WHEN (b.status::text LIKE 'cancelled%' OR b.status::text IN ('declined', 'expired')) AND p.state IN ('succeeded', 'partially_refunded')
       AND NOT EXISTS (SELECT FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id = p.id AND f.state <> 'refused'
         AND (f.reason = 'support_decision' OR f.not_repeated_by IS NOT NULL) AND f.created_at >= coalesce(b.cancelled_at, 'infinity'))
      THEN p.amount_captured_minor - p.amount_refunded_minor - (SELECT o.owed_minor FROM public.rab_refund_position(p) o)
       - (SELECT coalesce(sum(f.paid_outside_minor), 0) FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id = p.id)
       -- What the traveller has twice is given back already. Asked for by its name: that rule is not installed everywhere yet.
       - CASE WHEN to_regprocedure('public.rab_twice_standing(uuid)') IS NULL THEN 0
          ELSE substring(query_to_xml(format('SELECT public.rab_twice_standing(%L) AS minor', p.id), false, true, '')::text FROM '<minor>([0-9]+)</minor>')::bigint END ELSE 0 END AS minor) c CROSS JOIN LATERAL (VALUES
    ('payment_end_not_confirmed', p.provider_cancel_owed, p.amount_minor),
    ('cancelled_booking_paid', c.minor > 0, c.minor::bigint)) AS x(finding, found, minor)
 WHERE x.found
UNION ALL
SELECT 'payment', 'booking_paid_twice', b.id::text, string_agg(p.intent_ref, ',' ORDER BY p.attempt_no), p.currency,
       (sum(p.amount_captured_minor - p.amount_refunded_minor) - max(p.amount_captured_minor - p.amount_refunded_minor))::bigint, max(p.updated_at)
  FROM public.rent_buddy_booking_payments p JOIN public.rent_buddy_bookings b ON b.id = p.booking_id
 WHERE p.state IN ('succeeded', 'partially_refunded', 'disputed') AND p.amount_captured_minor > p.amount_refunded_minor AND NOT (b.status::text LIKE 'cancelled%' OR b.status::text IN ('declined', 'expired'))
 GROUP BY b.id, p.currency HAVING count(*) > 1
UNION ALL
SELECT 'payment', 'second_payment_unresolved', o.id::text, o.intent_ref, o.currency, o.amount_captured_minor::bigint, o.updated_at
  FROM public.rent_buddy_booking_payments o JOIN public.rent_buddy_bookings b ON b.id = o.booking_id
 WHERE o.amount_captured_minor > 0 AND NOT (o.state IN ('succeeded', 'partially_refunded', 'disputed') AND o.amount_captured_minor > o.amount_refunded_minor)
   AND NOT (b.status::text LIKE 'cancelled%' OR b.status::text IN ('declined', 'expired'))
   AND EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id = o.booking_id AND p.id <> o.id
     AND p.state IN ('succeeded', 'partially_refunded', 'disputed') AND p.amount_captured_minor > p.amount_refunded_minor)
UNION ALL
SELECT 'refund', x.finding, f.id::text, f.refund_ref, f.currency, f.amount_minor, x.since
  FROM public.rent_buddy_payment_refunds f CROSS JOIN LATERAL (VALUES
    -- Asking again writes updated_at, and the rescue sweep asks every few minutes: these two are as old as the refund.
    ('refund_not_sent', f.state = 'requested' AND f.created_at < now() - interval '1 hour', f.created_at),
    ('refund_outcome_unknown', f.state = 'pending' AND f.refund_ref IS NULL AND f.created_at < now() - interval '1 hour', f.created_at),
    ('refund_no_final_report', f.state = 'pending' AND f.refund_ref IS NOT NULL AND f.updated_at < now() - interval '7 days', f.updated_at)) AS x(finding, found, since)
 WHERE x.found
UNION ALL
SELECT 'refund', 'refund_not_booked', p.id::text, x.refunds, p.currency, x.minor, x.since
  FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL (
    SELECT greatest(sum(coalesce(f.amount_minor, p.amount_captured_minor)), max((f.last_snapshot ->> 'chargeRefundedMinor')::bigint)
             FILTER (WHERE NOT coalesce((p.last_snapshot ->> 'updatedAt')::timestamptz > coalesce(f.last_snapshot ->> 'chargeReadAt', f.last_snapshot ->> 'updatedAt')::timestamptz, false)))::bigint - p.amount_refunded_minor AS minor, min(f.updated_at) AS since,
           string_agg(f.id::text, ',' ORDER BY f.created_at, f.id) AS refunds
      FROM public.rent_buddy_payment_refunds f WHERE f.booking_payment_id = p.id AND f.state = 'succeeded') x
 WHERE x.minor > 0
UNION ALL
SELECT 'refund', CASE WHEN o.owed > 0 THEN 'refund_failed_not_repeated' ELSE 'refund_failed_still_counted' END, f.id::text, f.refund_ref, f.currency,
       CASE WHEN o.owed > 0 THEN o.owed ELSE f.amount_minor END, f.updated_at
  FROM public.rent_buddy_payment_refunds f JOIN public.rent_buddy_booking_payments p ON p.id = f.booking_payment_id
  CROSS JOIN LATERAL (SELECT l.last, x.unexplained_minor AS unexplained,
      -- What rab_close_failed_refund (4393) has to be told is owed for it.
      CASE WHEN NOT l.last THEN 0 WHEN f.not_repeated_by IS NULL THEN least(coalesce(f.amount_minor, p.amount_captured_minor), x.open_minor) ELSE least(f.given_up_by_hand_minor, x.again_minor) END AS owed
    FROM public.rab_refund_position(p) x CROSS JOIN LATERAL (SELECT EXISTS (SELECT FROM public.rab_refund_attempts(p.id) a WHERE a.id = f.id) AS last) l) o
 WHERE f.state IN ('failed', 'canceled')
   AND (o.owed > 0 OR f.not_repeated_by IS NULL AND CASE WHEN o.last THEN o.unexplained > 0 ELSE f.refund_ref IS NOT NULL AND o.unexplained >= f.amount_minor END)
UNION ALL
SELECT 'event', 'event_not_processed', e.event_type, e.provider_event_id, NULL, NULL, e.received_at
  FROM public.payment_webhook_events e WHERE e.processed_at IS NULL AND e.received_at < now() - interval '1 hour'
UNION ALL
SELECT 'journal', 'payee_balance_unexplained', x.party::text, NULL, x.currency, x.minor, NULL
  FROM (SELECT b.party, b.currency, b.minor
      -- What is booked for their payments, as journal_differs_from_payment compares it, for their payouts, and by Finance.
      - coalesce((SELECT sum(k.payable_booked) FROM books k WHERE k.party = b.party AND k.currency = b.currency), 0)
      - coalesce((SELECT sum(e.amount_minor) FROM chain c JOIN public.payment_ledger_entries e ON e.transaction_id = c.id JOIN public.payment_accounts a ON a.id = e.account_id
                   WHERE c.scope = 'rab_payments' AND a.account_type = 'user_payable' AND a.owner_id = b.party AND a.currency::text = b.currency), 0)
      - coalesce((SELECT sum(d.amount_minor) FROM public.rab_finance_decisions d WHERE d.party_id = b.party AND d.currency = b.currency), 0) AS minor FROM payable b) x
 WHERE x.minor <> 0
UNION ALL
SELECT 'journal', 'balance_differs', a.id::text, a.account_type, a.currency::text, coalesce(b.balance_minor, 0) - coalesce(e.minor, 0), b.updated_at
  FROM public.payment_accounts a LEFT JOIN public.payment_account_balances b ON b.account_id = a.id
  LEFT JOIN (SELECT account_id, sum(amount_minor)::bigint AS minor, count(*) AS n FROM public.payment_ledger_entries GROUP BY 1) e ON e.account_id = a.id
 WHERE (coalesce(b.balance_minor, 0), coalesce(b.entry_count, 0)) IS DISTINCT FROM (coalesce(e.minor, 0), coalesce(e.n, 0))
UNION ALL
SELECT 'journal', 'currency_unbalanced', NULL, NULL, e.currency::text, sum(e.amount_minor)::bigint, NULL FROM public.payment_ledger_entries e GROUP BY e.currency HAVING sum(e.amount_minor) <> 0
ORDER BY 1, 2, 3, 4, 5;

SELECT 'buddy_dispute' AS area, 'dispute_open' AS finding, p.id::text AS record, d.key AS provider_ref, p.currency, (d.value #>> '{accepted,amountMinor}')::bigint AS minor, (d.value #>> '{accepted,updatedAt}')::timestamptz AS since
  FROM public.rent_buddy_booking_payments p CROSS JOIN LATERAL jsonb_each(p.disputes) d WHERE d.value #>> '{accepted,state}' NOT IN ('won', 'lost')
UNION ALL
SELECT 'trail_dispute', 'dispute_open', d.instruction::text, d.dispute, min(d.currency), max(d.amount_minor), max(d.provider_time)
  FROM public.trail_fare_disputes d GROUP BY d.instruction, d.dispute HAVING NOT bool_or(d.state IN ('won', 'lost'))
UNION ALL
SELECT 'event', 'event_matched_nothing', e.event_type, e.provider_event_id, NULL, NULL, e.received_at
  FROM public.payment_webhook_events e WHERE e.outcome = 'ignored' AND e.event_type ~ '(dispute|payout)' AND NOT (e.endpoint = 'platform' AND e.event_type LIKE 'payout%')
ORDER BY 1, 2, 3, 4;

SELECT a.currency::text AS currency, a.account_type, count(DISTINCT a.id) AS accounts, coalesce(sum(e.minor), 0)::bigint AS entries_minor, coalesce(sum(b.balance_minor), 0)::bigint AS balances_minor
  FROM public.payment_accounts a LEFT JOIN public.payment_account_balances b ON b.account_id = a.id
  LEFT JOIN (SELECT account_id, sum(amount_minor)::bigint AS minor FROM public.payment_ledger_entries GROUP BY 1) e ON e.account_id = a.id
 GROUP BY 1, 2 ORDER BY 1, 2;

COMMIT;
