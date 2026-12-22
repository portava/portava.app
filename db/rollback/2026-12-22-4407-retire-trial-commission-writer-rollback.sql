-- Rollback of 4407_retire_trial_commission_writer.sql. Only use under the
-- original 4079 owner during maintenance. Keep the trial disabled. Reconcile
-- the migration receipt before resuming the planner. Never overwrite a replacement.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.feature_flags, public.rent_buddy_bookings,
  public.rent_buddy_commission_proofs, public.rent_buddy_commission_event_bindings,
  public.rent_buddy_commission_entries IN SHARE ROW EXCLUSIVE MODE;

DO $guard$
BEGIN
  IF (SELECT enabled FROM public.feature_flags WHERE flag='rab_verified_booking_commission') IS DISTINCT FROM false THEN
    RAISE EXCEPTION '4407 requires an explicitly disabled trial';
  END IF;
  IF EXISTS (SELECT FROM public.rent_buddy_bookings WHERE hold_booking_commission IS DISTINCT FROM false)
    OR EXISTS (SELECT FROM public.rent_buddy_commission_proofs)
    OR EXISTS (SELECT FROM public.rent_buddy_commission_event_bindings)
    OR EXISTS (SELECT FROM public.rent_buddy_commission_entries) THEN
    RAISE EXCEPTION '4407 requires manual reconciliation of existing trial activity';
  END IF;
END $guard$;
CREATE FUNCTION public.record_verified_booking_commission(p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE pay public.rent_buddy_booking_payments%ROWTYPE; b public.rent_buddy_bookings%ROWTYPE;
  receipt public.payment_webhook_events%ROWTYPE; prior public.rent_buddy_commission_proofs%ROWTYPE;
  amount bigint := (p->>'amount')::bigint; k text := p->>'kind'; ref text := p->>'reference';
BEGIN
  SELECT * INTO STRICT pay FROM public.rent_buddy_booking_payments WHERE id=(p->>'payment')::uuid;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=pay.booking_id FOR NO KEY UPDATE;
  IF NOT b.hold_booking_commission THEN RETURN; END IF;
  SELECT * INTO STRICT receipt FROM public.payment_webhook_events WHERE provider=p->>'provider' AND provider_event_id=p->>'event';
  IF receipt.endpoint<>'connect' OR pay.livemode OR pay.provider IS DISTINCT FROM p->>'provider'
     OR pay.intent_ref IS DISTINCT FROM p->>'intent' OR pay.recipient_ref IS DISTINCT FROM p->>'recipient' OR pay.currency IS DISTINCT FROM p->>'currency'
     OR ref IS NULL OR length(ref) NOT BETWEEN 1 AND 255 OR amount IS NULL OR (k='dispute' AND amount<>0) OR (k<>'dispute' AND amount NOT BETWEEN 1 AND pay.amount_minor)
     OR pay.commission_rule_version IS DISTINCT FROM 'rab-booking/'||(to_jsonb(b)->'booking_rate_terms'->>'version')
     OR pay.commission_bps IS DISTINCT FROM (to_jsonb(b)->'booking_rate_terms'->>'buddyCommissionBps')::integer
     OR pay.platform_payer_fee_minor<>0 OR pay.payer_fee_minor<>0
     OR pay.commission_minor<>trunc(pay.service_minor::numeric*pay.commission_bps/10000)
     OR k IS NULL OR k NOT IN ('capture','refund','dispute') THEN
    RAISE EXCEPTION 'Verified commission fact does not match booked terms' USING ERRCODE='23514';
  END IF;
  IF (k='capture' AND receipt.event_type NOT IN ('payment_intent.succeeded','charge.succeeded','charge.captured'))
     OR (k='refund' AND receipt.event_type NOT IN ('refund.created','refund.updated','refund.succeeded','charge.refund.updated'))
     OR (k='dispute' AND receipt.event_type NOT LIKE 'charge.dispute.%' AND receipt.event_type NOT LIKE 'dispute.%') THEN
    RAISE EXCEPTION 'Webhook type does not attest this financial fact' USING ERRCODE='23514';
  END IF;
  IF k='capture' AND (ref IS DISTINCT FROM pay.intent_ref OR amount<>pay.amount_minor OR
      (p->>'fee')::bigint IS DISTINCT FROM pay.commission_minor+pay.platform_tax_minor) THEN
    RAISE EXCEPTION 'Verified gross capture and collected commission differ' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.rent_buddy_commission_proofs(booking_id,payment_id,provider,event_id,kind,reference,currency,amount_minor,occurred_at,booked_commission_minor,collected_fee_minor,rate_version)
    VALUES(b.id,pay.id,pay.provider,receipt.provider_event_id,k,ref,pay.currency,amount,receipt.occurred_at,
      CASE WHEN k='capture' THEN pay.commission_minor END,CASE WHEN k='capture' THEN (p->>'fee')::bigint END,
      CASE WHEN k='capture' THEN pay.commission_rule_version END) ON CONFLICT DO NOTHING;
  SELECT * INTO prior FROM public.rent_buddy_commission_proofs WHERE provider=pay.provider AND kind=k AND reference=ref;
  IF NOT FOUND OR prior.payment_id<>pay.id OR prior.amount_minor<>amount OR prior.currency<>pay.currency OR EXISTS(
    SELECT FROM public.rent_buddy_commission_proofs WHERE provider=pay.provider AND event_id=receipt.provider_event_id AND seq<>prior.seq)
  THEN RAISE EXCEPTION 'Conflicting verified commission proof' USING ERRCODE='23514'; END IF;
  INSERT INTO public.rent_buddy_commission_event_bindings(provider,event_id,proof_id)
    VALUES(pay.provider,receipt.provider_event_id,prior.seq) ON CONFLICT DO NOTHING;
  IF NOT EXISTS(SELECT FROM public.rent_buddy_commission_event_bindings
    WHERE provider=pay.provider AND event_id=receipt.provider_event_id AND proof_id=prior.seq) THEN
    RAISE EXCEPTION 'Verified event already identifies a different financial fact' USING ERRCODE='23514';
  END IF;
  PERFORM public.reconcile_verified_booking_commission(b.id);
END $$;

REVOKE ALL ON FUNCTION public.record_verified_booking_commission(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.record_verified_booking_commission(jsonb) TO service_role;
-- Clear only this receipt in the same transaction so a later replay can reinstall it.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4407_retire_trial_commission_writer.sql';
  END IF;
END $$;
COMMIT;
