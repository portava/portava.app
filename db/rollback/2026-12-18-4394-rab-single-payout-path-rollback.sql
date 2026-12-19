-- Undo 4394. Deploy the API without the payout command first: until then a run of it answers 503 and changes nothing.
-- Refused once it has been used: when a payout has been settled, when payouts were ever enabled, or while any payout is
-- marked as possibly sent, needs proof or carries PR 827's clock. 4386 alone would let each of those be sent again or
-- declared paid.
-- PR 827's claim function is taken from the API for good, also when 4082 was applied after 4394 and granted it again.
-- The charges that a plan had before it was taken back are forgotten, and what each payout counted as refunded.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.rent_buddy_monthly_payouts,public.rab_payout_reconciliations,public.rab_payout_switch IN ACCESS EXCLUSIVE MODE;
DO $rollback$
DECLARE definition text:=pg_get_functiondef('public.payment_post_transaction(jsonb)'::regprocedure); again text:='v_key ~ (''^rabpayout:''||rab_confirmed_payout.id::text||'':paid(:[0-9]{1,3})?$'')';
BEGIN
 IF EXISTS(SELECT FROM public.rab_payout_reconciliations) THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4394): a settled payout is on record.'; END IF;
 IF EXISTS(SELECT FROM public.rab_payout_switch) THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4394): payouts have been enabled.'; END IF;
 IF EXISTS(SELECT FROM public.rent_buddy_monthly_payouts p
     WHERE p.failure_code='no_answer_recorded' OR p.proof_needed IS NOT NULL OR to_jsonb(p)->>'first_dispatch_attempted_at' IS NOT NULL)
   THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4394): a payout may have been sent.'; END IF;
 -- 4386's exception in the journal, for its one key.
 IF array_length(string_to_array(definition,again),1)<>2 THEN RAISE EXCEPTION 'ROLLBACK REFUSED (4394): payment_post_transaction is not the function 4394 left.'; END IF;
 EXECUTE replace(definition,again,'v_key=''rabpayout:''||rab_confirmed_payout.id::text||'':paid''');
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4394_rab_single_payout_path.sql';
 END IF;
 IF to_regprocedure('public.claim_rent_buddy_payout_dispatch(uuid,timestamp with time zone)') IS NOT NULL THEN
  REVOKE ALL ON FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
 END IF;
END $rollback$;
DROP TRIGGER zz_rab_payout_clock_fence ON public.rent_buddy_monthly_payouts;
DROP TRIGGER rab_payout_api_guard ON public.rent_buddy_monthly_payouts;
DROP TRIGGER rab_charge_released ON public.rent_buddy_booking_payments;
-- As 4386 made it.
CREATE OR REPLACE FUNCTION public.rab_dispatch_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF NEW.resolution IS NOT NULL AND OLD.resolution IS NULL AND
    (OLD.state <> 'planned' OR OLD.failure_code IS DISTINCT FROM 'no_answer_recorded' OR OLD.payout_ref IS NOT NULL
     OR NEW.state NOT IN ('paid','failed') OR NEW.resolution->>'outcome' IS DISTINCT FROM NEW.state
     OR NEW.payout_ref IS NULL OR NEW.resolution->>'reference' IS DISTINCT FROM NEW.payout_ref
     OR coalesce(length(trim(NEW.resolution->>'reason')),0) NOT BETWEEN 5 AND 2000
     OR coalesce(length(NEW.resolution->>'actor'),0)=0 OR NEW.resolution->>'at' IS NULL) THEN
   RAISE EXCEPTION 'invalid payout resolution';
 END IF;
 IF OLD.resolution IS NOT NULL AND NEW.resolution IS DISTINCT FROM OLD.resolution THEN
   RAISE EXCEPTION 'payout resolution is immutable';
 END IF;
 IF NEW.failure_code='no_answer_recorded' AND OLD.failure_code IS DISTINCT FROM NEW.failure_code THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(NEW.recipient_party_id::text||NEW.currency,0));
   IF NEW.adjustment_minor <> public.rab_payout_balance(NEW.recipient_party_id,NEW.currency,NEW.id) THEN
     RAISE EXCEPTION 'payout balance changed';
   END IF;
 END IF;
 RETURN NEW;
END $$;
DROP FUNCTION public.rab_reconcile_payout(uuid,uuid,text,timestamptz,jsonb,jsonb),public.zz_rab_payout_clock_fence(),public.rab_charge_released(),
 public.rab_payout_api_guard(),public.rab_payout_reported(uuid),public.rab_refund_fees_owed(uuid,text),public.rab_enable_payouts(text,text,uuid[]),public.rab_disable_payouts(text,text),public.rab_payout_findings(),public.rab_payouts_enabled();
DROP TABLE public.rab_payout_reconciliations,public.rab_payout_switch;
ALTER TABLE public.rent_buddy_monthly_payouts DROP COLUMN proof_needed,DROP COLUMN asked_at,DROP COLUMN carried_payment_ids,DROP COLUMN refunds_counted,DROP COLUMN settled;
COMMIT;
