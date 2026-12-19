-- Restores public.rab_party_segment_balances as it was before rab_lost_dispute_receipt.sql. Only what a receipt reads
-- changes, so no stored state stops it. It refuses to replace a definition other than that file's or the one it restores.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF coalesce((SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=to_regprocedure('public.rab_party_segment_balances(uuid)')),'')
    <> ALL (ARRAY['4c265b9343c7a2d3dedba7f7c22118443175bf4a4d519eff01b206d2c42dc47b','c04723f6bec3b6c11e565485255f7709b15f50ad9c4f73226ff570c15b117623']) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (rab_lost_dispute_receipt): rab_party_segment_balances was redefined since'; END IF;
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
  SELECT coalesce(sum(amount_captured_minor-amount_refunded_minor),0) net,
    coalesce(bool_or(state IN ('disputed','reversed')),false) disputed,
    coalesce(bool_or(state NOT IN ('succeeded','partially_refunded','refunded','failed','canceled') OR provider_cancel_owed),false) uncertain
    INTO card FROM public.rent_buddy_booking_payments WHERE booking_id=p_booking;
  SELECT EXISTS(SELECT FROM public.rent_buddy_payment_refunds r JOIN public.rent_buddy_booking_payments p ON p.id=r.booking_payment_id
    WHERE p.booking_id=p_booking AND r.state IN ('requested','pending')) INTO pending;
  IF statement IS NULL THEN statement:=jsonb_build_object('state','cash_reports_open','dueMinor',s.agreed_minor,'cashNetMinor',0,'currency',s.currency); END IF;
  RETURN (statement-'reference')||jsonb_build_object('currentCardNetMinor',card.net,'currentPaymentState',CASE
    WHEN card.disputed THEN 'issuer_dispute' WHEN card.uncertain THEN 'payment_pending' WHEN pending THEN 'refund_pending'
    WHEN statement->>'state'='reconciled' AND (statement->>'cardNetMinor')::bigint<>card.net THEN 'payment_changed'
    ELSE 'current' END);
END $function$;
COMMIT;
