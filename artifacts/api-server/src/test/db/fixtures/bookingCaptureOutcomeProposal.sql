-- PROPOSAL for review by the payment owners. Not a migration: no number, not in the migration
-- directory, loaded only into a disposable bookingOwnerWorld by bookingCaptureOutcomeProposal.db.test.ts.
--
-- Where it sits: on its own. It needs nothing but the payment attempts table, and it neither needs nor
-- changes fixtures/bookingCaptureRehearsal.sql (one captured attempt per booking). It is tested alone
-- and together with that rehearsal, in either order of concern: this rule acts when an attempt is
-- opened, the rehearsal when money is captured.
--
-- What it adds: nothing in the database stops a second attempt from being opened while an earlier one
-- can still be captured by the provider. The second is then charged, the first lands late, and the
-- traveller has paid twice. The checkout service already refuses this
-- (services/payments/bookingPayments/checkout.ts resumes the open attempt, or answers
-- provider_cancel_owed); this is the same rule where no route can skip it.
--
-- The test for "can still be captured" is openAttempts.ts `mayStillBeTaken`, term for term.
--
-- It also refuses a new attempt for a booking that has been paid: an earlier attempt holds captured
-- money or is in one of checkout's paid states (checkout.ts PAID_STATES), also after a full refund.
-- Checkout answers already_paid or waits for reconciliation there. The error carries the name the
-- one-capture rehearsal uses for the same fact, so callers see one name whichever rule answers first.
--
-- It acts only on a new attempt that records no captured money. Money the provider took can always
-- be recorded: a late capture, refund or dispute of an attempt that exists is an UPDATE, and an
-- attempt inserted with captured money (a capture that happened outside) is not this rule's to
-- refuse. Whether a booking may hold two captures is the one-capture rule's question, not this one's.

CREATE FUNCTION public.rab_attempt_may_still_be_taken(p public.rent_buddy_booking_payments) RETURNS boolean
 LANGUAGE sql IMMUTABLE SET search_path=pg_catalog,public AS $taken$
 SELECT p.amount_captured_minor=0 AND (coalesce(p.provider_cancel_owed,false)
   OR (p.state<>'canceled' AND p.intent_state IS DISTINCT FROM 'canceled' AND (p.intent_ref IS NOT NULL OR p.state='creating')))
$taken$;
REVOKE ALL ON FUNCTION public.rab_attempt_may_still_be_taken(public.rent_buddy_booking_payments) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.rab_one_open_attempt() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $open$
BEGIN
 -- The booking's row orders two first attempts that arrive together.
 PERFORM FROM public.rent_buddy_bookings WHERE id=NEW.booking_id FOR UPDATE;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p
            WHERE p.booking_id=NEW.booking_id AND p.id<>NEW.id AND public.rab_attempt_may_still_be_taken(p))
 THEN RAISE EXCEPTION 'earlier_payment_outcome_required'
   USING HINT='An earlier attempt for this booking can still be captured. End it at the provider, or read its outcome, first.';
 END IF;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p
            WHERE p.booking_id=NEW.booking_id AND p.id<>NEW.id
              AND (p.amount_captured_minor>0 OR p.state IN ('succeeded','partially_refunded','refunded','disputed','reversed')))
 THEN RAISE EXCEPTION 'booking_already_captured'
   USING HINT='An earlier attempt for this booking was paid. A booking is paid for once.';
 END IF;
 RETURN NEW;
END $open$;
REVOKE ALL ON FUNCTION public.rab_one_open_attempt() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER rab_one_open_attempt BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW WHEN (NEW.amount_captured_minor=0) EXECUTE FUNCTION public.rab_one_open_attempt();
