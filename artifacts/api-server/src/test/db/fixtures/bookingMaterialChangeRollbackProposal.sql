-- PROPOSAL for review. Rolls back fixtures/bookingMaterialChangeProposal.sql.
--
-- It refuses once a change has been recorded. A decided record is what a refund was, or still has to
-- be, worked out from, and an open one holds a traveller's deadline: dropping either would lose the
-- reason a booking was cancelled. Nothing is changed when it refuses. To take the feature out of use
-- while records exist, revoke EXECUTE on rab_material_change_open from service_role, and on nothing
-- else: no new change can then be recorded, and the records stay readable. Keep
-- rab_material_change_answer executable and the sweep rab_material_change_expire_due running until
-- no change is open. An open change that can neither be answered nor run out holds the start of its
-- booking for good, and an imposed change that ran out would never give its full basis.
-- The refusals stay on after that: a price cannot be written onto an agreed booking in place and a
-- priced add-on is refused, and no price can be recorded any more. Lifting them means dropping the
-- price rule and the add-on rule, which lets the booking's price differ from these records again.
--
-- It touches no booking, payment, refund, journal or report row, and it restores no booking that a
-- declined or expired change cancelled. Pause the expiry sweep before running it. With it the rule
-- that a service cannot start while a change is open goes too.
--
-- Order: roll back bookingMaterialChangeFinanceLinkProposal.sql first where it is installed. This
-- file refuses while that link's view exists.
--
-- It is its own transaction, so a refusal stops everything also when the file is fed to plain psql.
-- It waits at most ten seconds for its locks. A lock timeout or a deadlock means nothing was changed:
-- run it again.
BEGIN;
SET LOCAL lock_timeout='10s';
LOCK TABLE public.rab_material_change_cancel_notices,public.rab_material_changes,public.rab_material_change_steps,public.rab_material_change_no_show_notes IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
 IF to_regclass('public.rab_material_change_payment_state') IS NOT NULL THEN RAISE EXCEPTION 'material_change_rollback_refused'
   USING DETAIL='The Finance link is installed. Roll it back first.'; END IF;
 IF EXISTS (SELECT FROM public.rab_material_change_cancel_notices) THEN RAISE EXCEPTION 'material_change_rollback_refused'
   USING DETAIL='Drain pending traveler cancellation notices first.'; END IF;
 IF EXISTS (SELECT FROM public.rab_material_changes) OR EXISTS (SELECT FROM public.rab_material_change_steps)
    OR EXISTS (SELECT FROM public.rab_material_change_no_show_notes)
 THEN RAISE EXCEPTION 'material_change_rollback_refused'
   USING DETAIL='Recorded changes exist. They are the basis of refunds and of cancellation causes.'; END IF;
END $guard$;
DROP TRIGGER zz_rab_material_change_addon_gate ON public.rent_buddy_booking_addons;
DROP FUNCTION public.rab_material_change_addon_gate();
DROP TRIGGER zz_rab_material_change_price_gate ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_material_change_price_gate();
DROP TRIGGER zz_rab_material_change_no_show_report_gate ON public.rent_buddy_safety_events;
DROP FUNCTION public.rab_material_change_no_show_report_gate();
DROP TRIGGER zz_rab_material_change_terms_gate ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_material_change_terms_gate();
DROP TRIGGER zz_rab_material_change_no_show_gate ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_material_change_no_show_gate();
DROP TRIGGER zz_rab_material_change_start_gate ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_material_change_start_gate();
DROP FUNCTION public.rab_material_change_start_block(uuid);
DROP TRIGGER zz_rab_material_change_on_cancel ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_material_change_on_cancel();
DROP FUNCTION public.rab_material_change_cancel_booking(uuid,uuid,uuid,integer,boolean,text,boolean);
DROP FUNCTION public.rab_material_change_claim_cancel(uuid);
DROP FUNCTION public.rab_material_change_finish_cancel(uuid,uuid);
DROP FUNCTION public.rab_material_change_stuck_cancel(integer);
DROP TABLE public.rab_material_change_cancel_notices;
DROP FUNCTION public.rab_material_change_cancel_preview(uuid,uuid);
DROP FUNCTION public.rab_material_change_cancellation_check(uuid,uuid,integer,boolean);
DROP FUNCTION public.rab_material_change_kept_basis(uuid,timestamptz);
DROP FUNCTION public.rab_material_change_reserved_refusal(uuid,bigint);
DROP VIEW public.rab_material_change_price_state;
DROP VIEW public.rab_material_change_refund_basis;
DROP FUNCTION public.rab_material_change_expire_due(integer);
DROP FUNCTION public.rab_material_change_answer(uuid,uuid,text,uuid,integer);
DROP FUNCTION public.rab_material_change_open(uuid,text,bigint,boolean,integer,text,text,uuid,timestamptz);
DROP FUNCTION public.rab_material_change_price_in_force(uuid);
DROP FUNCTION public.rab_material_change_close(uuid,text,uuid);
DROP FUNCTION public.rab_material_change_state(uuid);
DROP FUNCTION public.rab_material_change_delivery(text,timestamptz,timestamptz);
DROP TABLE public.rab_material_change_no_show_notes;
DROP TABLE public.rab_material_change_steps;
DROP TABLE public.rab_material_changes;
DROP FUNCTION public.rab_material_change_fixed();
COMMIT;
