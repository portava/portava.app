-- Rehearsal in a disposable bookingOwnerWorld only. No change to the hosted migration plan.
-- Existing duplicates must be reconciled first. Index creation deliberately fails on them.
CREATE UNIQUE INDEX rab_one_capture_per_booking
 ON public.rent_buddy_booking_payments (booking_id)
 WHERE amount_captured_minor > 0 OR state IN ('succeeded','partially_refunded','refunded','disputed','reversed');

CREATE TABLE public.rab_duplicate_capture_reports (
 booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
 original_payment_id uuid NOT NULL REFERENCES public.rent_buddy_booking_payments(id),
 provider text NOT NULL,
 recipient_ref text NOT NULL,
 intent_ref text NOT NULL,
 currency text NOT NULL,
 amount_minor bigint NOT NULL CHECK (amount_minor > 0),
 reported_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (booking_id,provider,recipient_ref,intent_ref)
);
ALTER TABLE public.rab_duplicate_capture_reports ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_duplicate_capture_reports FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_duplicate_capture_reports TO service_role;

CREATE FUNCTION public.rab_guard_booking_capture() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $guard$
DECLARE prior public.rent_buddy_booking_payments;
BEGIN
 IF TG_OP <> 'INSERT' AND (OLD.amount_captured_minor > 0 OR OLD.state IN ('succeeded','partially_refunded','refunded','disputed','reversed')) THEN
   IF TG_OP='DELETE' OR NEW.booking_id IS DISTINCT FROM OLD.booking_id OR NEW.id IS DISTINCT FROM OLD.id
      OR NEW.amount_captured_minor < OLD.amount_captured_minor
      OR (OLD.intent_ref IS NOT NULL AND NEW.intent_ref IS DISTINCT FROM OLD.intent_ref)
      OR (NEW.amount_captured_minor=0 AND NEW.state NOT IN ('succeeded','partially_refunded','refunded','disputed','reversed'))
   THEN RAISE EXCEPTION 'capture_history_required'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF NEW.amount_captured_minor=0 AND NEW.state NOT IN ('succeeded','partially_refunded','refunded','disputed','reversed')
 THEN RETURN NEW; END IF;
 -- Serialize distinct attempts even when two provider updates race. The unique index
 -- independently enforces the invariant if a caller holds an older snapshot.
 PERFORM FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 SELECT * INTO prior FROM public.rent_buddy_booking_payments p
 WHERE p.booking_id=NEW.booking_id AND p.id<>NEW.id AND
   (p.amount_captured_minor>0 OR p.state IN ('succeeded','partially_refunded','refunded','disputed','reversed'));
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NULLIF(btrim(NEW.intent_ref),'') IS NULL OR NEW.amount_captured_minor<=0
    OR (NEW.provider=prior.provider AND NEW.intent_ref=prior.intent_ref)
 THEN RAISE EXCEPTION 'booking_already_captured'; END IF;
 -- An external intent is evidence, not a second payable attempt. Return zero
 -- touched rows, which the store treats as a failed write. Raising here would
 -- undo the report. Replays must not overwrite the first report.
 INSERT INTO public.rab_duplicate_capture_reports
   (booking_id,original_payment_id,provider,recipient_ref,intent_ref,currency,amount_minor)
 VALUES (NEW.booking_id,prior.id,NEW.provider,NEW.recipient_ref,NEW.intent_ref,NEW.currency,NEW.amount_captured_minor)
 ON CONFLICT DO NOTHING;
 RETURN NULL;
END $guard$;
REVOKE ALL ON FUNCTION public.rab_guard_booking_capture() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_rab_guard_booking_capture BEFORE INSERT OR UPDATE OR DELETE ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_guard_booking_capture();

CREATE FUNCTION public.rab_hold_duplicate_capture() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $hold$
BEGIN
 IF TG_TABLE_NAME='rent_buddy_bookings' THEN
   IF NEW.rab_supersedes IS NOT NULL AND EXISTS (
     SELECT FROM public.rent_buddy_bookings b JOIN public.rab_duplicate_capture_reports r ON r.booking_id=b.id
     WHERE b.rab_request_id=NEW.rab_request_id)
   THEN RAISE EXCEPTION 'prior_payment_reconciliation_required'; END IF;
 ELSIF NEW.payout_id IS NOT NULL AND EXISTS (
    SELECT FROM public.rab_duplicate_capture_reports WHERE booking_id=NEW.booking_id)
 THEN RAISE EXCEPTION 'duplicate_capture_reconciliation_required'; END IF;
 RETURN NEW;
END $hold$;
REVOKE ALL ON FUNCTION public.rab_hold_duplicate_capture() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_hold_duplicate_replacement BEFORE INSERT ON public.rent_buddy_bookings
 FOR EACH ROW EXECUTE FUNCTION public.rab_hold_duplicate_capture();
CREATE TRIGGER rab_hold_duplicate_payout BEFORE UPDATE OF payout_id ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (OLD.payout_id IS DISTINCT FROM NEW.payout_id) EXECUTE FUNCTION public.rab_hold_duplicate_capture();
