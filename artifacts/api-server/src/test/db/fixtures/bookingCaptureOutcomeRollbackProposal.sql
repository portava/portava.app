-- PROPOSAL for review. Rolls back fixtures/bookingCaptureOutcomeProposal.sql and nothing else: a
-- one-capture-per-booking change, where installed, and its duplicate reports stay.
--
-- It holds no state of its own, so there is nothing to refuse and nothing to preserve: no attempt,
-- capture, refund or report is written, changed or removed. After it, a second attempt can again be
-- opened while an earlier one is open, as before the proposal; the checkout service still refuses that.
-- No worker has to be paused: the trigger is dropped under the lock every attempt's insert waits for.
DROP TRIGGER rab_one_open_attempt ON public.rent_buddy_booking_payments;
DROP FUNCTION public.rab_one_open_attempt();
DROP FUNCTION public.rab_attempt_may_still_be_taken(public.rent_buddy_booking_payments);
