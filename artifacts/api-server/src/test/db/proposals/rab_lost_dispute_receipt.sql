-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns a number and a place after 4344, which adds
-- `disputes`, and after whichever migration last defined public.rab_party_segment_balances. Nothing applies this file
-- except paidDayViews.db.test.ts.
--
-- After a lost dispute the service receipt kept showing the captured amount as the "Current card balance" and the
-- payment as still in dispute. Only what the two people on the booking read changes: no money, no settlement state,
-- and no Finance decision depends on either field.
--
-- The balance leaves out what the journal says the issuer took back. `returned_by_issuer` is said only when that is
-- settled: a loss that is not booked yet, a dispute still open, or reports that contradict each other keep reading
-- `issuer_dispute`. A chargeback that a reversal has corrected counts as no return.
--
-- It refuses to replace a definition other than 4231's or its own.
-- Rollback: rab_lost_dispute_receipt.rollback.sql restores the function exactly.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM information_schema.columns WHERE table_schema='public' AND table_name='rent_buddy_booking_payments' AND column_name='disputes') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (rab_lost_dispute_receipt): 4344 is not applied'; END IF;
  IF coalesce((SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=to_regprocedure('public.rab_party_segment_balances(uuid)')),'')
    <> ALL (ARRAY['4c265b9343c7a2d3dedba7f7c22118443175bf4a4d519eff01b206d2c42dc47b','c04723f6bec3b6c11e565485255f7709b15f50ad9c4f73226ff570c15b117623']) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (rab_lost_dispute_receipt): rab_party_segment_balances is not the definition this replaces'; END IF;
END $guard$;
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
  -- A lost dispute took the payer's money back through the issuer. The journal holds that movement; the payment row does
  -- not. `returned`: every dispute on the booking's charges is closed, none is held for a person, and each loss is booked.
  WITH paid AS (SELECT * FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking), booked AS (
    SELECT p.id,t.idempotency_key,t.original_amount_minor minor FROM paid p JOIN public.payment_transactions t ON t.cause_kind='booking'
      AND t.cause_id=p_booking::text AND t.scope='rab_payments' AND t.kind='chargeback' AND t.currency=p.currency AND starts_with(t.idempotency_key,'rabpay:'||p.id::text||':dispute:')
    WHERE NOT EXISTS(SELECT FROM public.payment_transactions r WHERE r.reverses_transaction_id=t.id)), told AS (
    SELECT p.id,d.key ref,d.value->'accepted' accepted,d.value->'reconcile' held FROM paid p CROSS JOIN LATERAL jsonb_each(p.disputes) d)
  SELECT coalesce(sum(amount_captured_minor-amount_refunded_minor),0)-coalesce((SELECT sum(minor) FROM booked),0) net,
    coalesce(bool_or(state='reversed') AND NOT bool_or(state='disputed')
      AND bool_and(state<>'reversed' OR EXISTS(SELECT FROM told WHERE told.id=paid.id AND accepted->>'state'='lost')),false)
      AND NOT EXISTS(SELECT FROM told WHERE held<>'null' OR accepted='null' OR accepted->>'state' NOT IN ('won','lost')
        OR (accepted->>'state'='lost' AND (accepted->>'amountMinor')::bigint>0 AND NOT EXISTS(SELECT FROM booked WHERE booked.id=told.id
          AND idempotency_key='rabpay:'||told.id::text||':dispute:'||ref||':lost' AND minor=(accepted->>'amountMinor')::bigint))) returned,
    coalesce(bool_or(state IN ('disputed','reversed')),false) disputed,
    coalesce(bool_or(state NOT IN ('succeeded','partially_refunded','refunded','failed','canceled') OR provider_cancel_owed),false) uncertain
    INTO card FROM paid;
  SELECT EXISTS(SELECT FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id
    WHERE p.booking_id=p_booking AND r.state IN ('requested','pending')) INTO pending;
  IF statement IS NULL THEN statement:=jsonb_build_object('state','cash_reports_open','dueMinor',s.agreed_minor,'cashNetMinor',0,'currency',s.currency); END IF;
  RETURN (statement-'reference')||jsonb_build_object('currentCardNetMinor',card.net,'currentPaymentState',CASE
    WHEN card.returned THEN 'returned_by_issuer' WHEN card.disputed THEN 'issuer_dispute' WHEN card.uncertain THEN 'payment_pending' WHEN pending THEN 'refund_pending'
    WHEN statement->>'state'='reconciled' AND (statement->>'cardNetMinor')::bigint<>card.net THEN 'payment_changed'
    ELSE 'current' END);
END $function$;
COMMIT;
