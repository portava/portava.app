-- Rollback of bookingSupplementaryCaptureProposal.sql. For review; not registered.
-- It refuses once this file has recorded something that nothing else holds: an authorized further charge, a replacement, or a
-- second capture that it named when it landed, or a first payment that landed after its price was replaced. It also waits for
-- an attempt that can still be taken, if it was cleared or if its price was replaced: nothing would show later that it was late. Which of two captures came first cannot be worked out again afterwards.
-- Payments from before the installation were named from what is stored, so naming them again gives the same answer.
BEGIN;
SET LOCAL lock_timeout='5s';
LOCK TABLE public.rent_buddy_booking_payments,public.rab_supplementary_charges,public.rab_payment_replacements IN ACCESS EXCLUSIVE MODE;
DO $check$
BEGIN
 IF EXISTS (SELECT FROM public.rab_supplementary_charges) OR EXISTS (SELECT FROM public.rab_payment_replacements)
   OR EXISTS (SELECT FROM public.rent_buddy_booking_payments WHERE capture_class<>'original' AND capture_recorded_at IS NOT NULL)
   OR EXISTS (SELECT FROM public.rab_payment_classes WHERE revision_superseded_at_capture)
   OR EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.capture_cleared_at IS NOT NULL AND public.rab_attempt_may_still_be_taken(p))
   OR EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.supplementary_charge_id IS NULL AND public.rab_attempt_may_still_be_taken(p)
     AND (p.service_minor IS DISTINCT FROM public.rab_first_price(p.booking_id) OR EXISTS (
       SELECT FROM public.rent_buddy_bookings b WHERE b.id=p.booking_id AND b.payment_mode::text IS DISTINCT FROM 'full_in_app'))) THEN RAISE EXCEPTION 'capture_records_in_use'
  USING HINT='To stop new further charges, revoke EXECUTE on rab_authorize_supplement, rab_clear_supplement_capture and rab_clear_first_capture from service_role.'; END IF;
END $check$;
DROP VIEW public.rab_payment_classes;
DROP TRIGGER rab_revision_ends_attempts ON public.rab_material_changes;
DROP TRIGGER rab_price_write_ends_attempts ON public.rent_buddy_bookings;
DROP TRIGGER rab_payout_capture_guard ON public.rent_buddy_monthly_payouts;
DROP TRIGGER zz_rab_classify_capture ON public.rent_buddy_booking_payments;
DROP TRIGGER rab_repriced_charge ON public.rent_buddy_booking_payments;
DROP TRIGGER rab_clearance_guard ON public.rent_buddy_booking_payments;
DROP TRIGGER rab_coordinated_charge ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_coordinated_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_coordinated_charge();
DROP TRIGGER rab_check_appointment_charge ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_check_appointment_charge BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_appointment_charge();
DROP TRIGGER rab_designated_payment ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_designated_payment BEFORE INSERT ON public.rent_buddy_booking_payments
 FOR EACH ROW EXECUTE FUNCTION public.rab_check_designated_payment();
-- The open-attempt rule as bookingCaptureOutcomeProposal.sql has it.
CREATE OR REPLACE FUNCTION public.rab_one_open_attempt() RETURNS trigger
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
DROP FUNCTION public.rab_first_attempt_outdated(public.rent_buddy_booking_payments),public.rab_record_replacement(uuid),public.rab_clear_supplement_capture(uuid,uuid),
 public.rab_authorize_supplement(uuid,uuid,uuid,uuid,bigint,bigint,text),public.rab_supplement_due(uuid,uuid,uuid),public.rab_supplement_problem(uuid,uuid,uuid,uuid),public.rab_end_supplement_attempt(uuid),public.rab_counted_payment(uuid),public.rab_replacement_stands(uuid),public.rab_reserved_price_refusal(uuid,bigint,text),public.rab_attempts_to_end(uuid,integer),public.rab_supplement_recheck(uuid),public.rab_clear_first_capture(uuid,uuid),public.rab_check_repriced_charge(),public.rab_decided_price(uuid),public.rab_first_price(uuid),public.rab_price_write_ends_attempts(),public.rab_replacement_undone(uuid),public.rab_payment_payout_refusal(uuid),public.rab_replacements_gone(uuid),public.rab_payment_quiet(uuid),public.rab_payout_capture_guard(),public.rab_payment_returned(uuid),public.rab_classify_capture(),public.rab_revision_ends_attempts();
DROP INDEX public.rbbp_one_original,public.rbbp_one_supplementary;
ALTER TABLE public.rent_buddy_booking_payments DROP CONSTRAINT rbbp_supplement_class,DROP CONSTRAINT rbbp_capture_class,
 DROP CONSTRAINT rbbp_supplement_of_booking,DROP COLUMN capture_recorded_at,DROP COLUMN capture_cleared_at,DROP COLUMN capture_class,DROP COLUMN supplementary_charge_id;
DROP TABLE public.rab_payment_replacements,public.rab_supplementary_charges;
DROP FUNCTION public.rab_clearance_guard(),public.rab_supplement_fixed(),public.rab_payment_was_captured(bigint,text);
COMMIT;
