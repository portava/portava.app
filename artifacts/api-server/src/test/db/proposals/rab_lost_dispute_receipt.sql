-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns a number and a place after the migration
-- that last defined public.rab_party_segment_balances. Nothing applies this file except paidDayViews.db.test.ts.
--
-- After a lost dispute the service receipt kept showing the captured amount as the "Current card balance" and the
-- payment as still in dispute. Only what the two people on the booking read changes: no money, no settlement state,
-- and no Finance decision depends on either field.
--
-- Rollback: rab_lost_dispute_receipt.rollback.sql restores the function exactly.
CREATE OR REPLACE FUNCTION public.rab_party_segment_balances(p_booking uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE statement jsonb:=public.rab_segment_statement(p_booking); b public.rent_buddy_bookings; s public.rab_served_segments; card record; pending boolean;
BEGIN
  SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking;
  IF statement IS NULL AND b.payment_mode<>'deposit_plus_cash' THEN RETURN NULL; END IF;
  -- A lost dispute took the payer's money back through the issuer. The journal holds that movement; the payment row does not.
  SELECT coalesce(sum(amount_captured_minor-amount_refunded_minor),0)-coalesce((SELECT sum(e.amount_minor)
      FROM public.rent_buddy_booking_payments lost
      JOIN public.payment_transactions t ON t.scope='rab_payments' AND t.kind='chargeback' AND t.currency=lost.currency
        AND t.cause_kind='booking' AND t.cause_id=p_booking::text AND starts_with(t.idempotency_key,'rabpay:'||lost.id::text||':dispute:')
      JOIN public.payment_ledger_entries e ON e.transaction_id=t.id
      JOIN public.payment_accounts a ON a.id=e.account_id AND a.account_type='processor_clearing'
      WHERE lost.booking_id=p_booking AND lost.state='reversed'),0) net,
    coalesce(bool_or(state='reversed'),false) reversed,
    coalesce(bool_or(state IN ('disputed','reversed')),false) disputed,
    coalesce(bool_or(state NOT IN ('succeeded','partially_refunded','refunded','failed','canceled') OR provider_cancel_owed),false) uncertain
    INTO card FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking;
  SELECT EXISTS(SELECT FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id
    WHERE p.booking_id=p_booking AND r.state IN ('requested','pending')) INTO pending;
  IF statement IS NULL THEN statement:=jsonb_build_object('state','cash_reports_open','dueMinor',s.agreed_minor,'cashNetMinor',0,'currency',s.currency); END IF;
  RETURN (statement-'reference')||jsonb_build_object('currentCardNetMinor',card.net,'currentPaymentState',CASE
    WHEN card.reversed THEN 'returned_by_issuer' WHEN card.disputed THEN 'issuer_dispute' WHEN card.uncertain THEN 'payment_pending' WHEN pending THEN 'refund_pending'
    WHEN statement->>'state'='reconciled' AND (statement->>'cardNetMinor')::bigint<>card.net THEN 'payment_changed'
    ELSE 'current' END);
END $function$;
