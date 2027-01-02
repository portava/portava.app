-- PROPOSAL for review. Rolls back fixtures/bookingCaptureOutcomeProposal.sql and nothing else: a
-- one-capture-per-booking change, where installed, and its duplicate reports stay.
--
-- It refuses while the supplementary part stands, which replaced this rule's body and builds on it: roll that back first.
-- It holds no state of its own, so there is nothing else to refuse and nothing to preserve: no attempt,
-- capture, refund or report is written, changed or removed. After it, a second attempt can again be
-- opened while an earlier one is open, as before the proposal; the checkout service still refuses that.
-- No worker has to be paused: the trigger is dropped under the lock every attempt's insert waits for.
BEGIN;
DO $refuse$
BEGIN
 IF to_regclass('public.rab_supplementary_charges') IS NOT NULL THEN RAISE EXCEPTION 'supplementary_capture_present'
  USING HINT='Roll back bookingSupplementaryCaptureRollbackProposal.sql first.'; END IF;
 IF to_regclass('public.rab_material_change_payment_state') IS NOT NULL THEN RAISE EXCEPTION 'material_change_finance_link_present'
  USING HINT='Roll back bookingMaterialChangeFinanceLinkRollbackProposal.sql first.'; END IF;
END $refuse$;
DROP TRIGGER rab_one_open_attempt ON public.rent_buddy_booking_payments;
DROP FUNCTION public.rab_one_open_attempt();
DROP FUNCTION public.rab_attempt_may_still_be_taken(public.rent_buddy_booking_payments);
COMMIT;
