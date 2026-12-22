-- PROPOSAL for review. Not a migration: no number, not in the migration directory, loaded only into a
-- disposable bookingOwnerWorld by bookingMaterialChangePolicy.db.test.ts.
--
-- The link from the agreed prices (bookingMaterialChangeProposal.sql) to what Finance says about their
-- payment. It is installed after Finance's own change, because it reads Finance's answer:
--   public.rab_finance_obligation(p_booking uuid) RETURNS jsonb, or null when there is no answer, with
--   change         the booking-side decision that set the price last (rab_material_changes.id)
--   service_minor  what is still to pay of the service price; 0 when nothing is
--   refund_minor   what goes back
--   held           a reason, when Finance cannot answer yet
-- It stores nothing and works out no amount. Finance owns what is outstanding; taking the money is the
-- capture owner's. This file only repeats Finance's answer next to the agreed price, and refuses the
-- start of a service while that answer leaves a payment open (owner, 2026-12-22).
--
-- It also reads the capture owner's rule for an attempt that can still be captured:
--   public.rab_attempt_may_still_be_taken(public.rent_buddy_booking_payments) RETURNS boolean
-- (bookingCaptureOutcomeProposal.sql), so it is installed after that file as well. Finance's answer
-- says what is owed, not what can still arrive: after a higher price was accepted and its payment
-- begun, a lower price can leave nothing owed while that payment can still be captured.
--
-- The payment status of a price decision, derived:
--   superseded  a later decision set another price
--   cancelled   the booking is cancelled, by whomever: nothing more is asked for it
--   pending     Finance: something is outstanding
--   refund_due  Finance: nothing is outstanding and money goes back
--   settled     Finance: nothing is outstanding and nothing goes back
--   unknown     Finance has no answer, holds it, or answered for another decision than the last one
DO $requires$
BEGIN
 IF to_regclass('public.rab_material_changes') IS NULL OR to_regprocedure('public.rab_material_change_start_block(uuid)') IS NULL
    OR to_regprocedure('public.rab_finance_obligation(uuid)') IS NULL
    OR to_regprocedure('public.rab_attempt_may_still_be_taken(public.rent_buddy_booking_payments)') IS NULL THEN
  RAISE EXCEPTION 'material_change_finance_link_requires'
   USING DETAIL='Install the agreed-price records, Finance''s rab_finance_obligation(uuid) and the capture rule rab_attempt_may_still_be_taken first.';
 END IF;
END $requires$;

CREATE VIEW public.rab_material_change_payment_state WITH (security_invoker=true) AS
 SELECT c.id AS change_id,c.seq,c.booking_id,c.revised_minor,
   CASE WHEN nx.id IS NOT NULL THEN 'superseded'
        WHEN b.status::text LIKE 'cancelled%' THEN 'cancelled'
        WHEN NOT valid.ok THEN 'unknown'
        WHEN (f.answer->>'service_minor')::bigint>0 THEN 'pending'
        WHEN (f.answer->>'refund_minor')::bigint>0 THEN 'refund_due' ELSE 'settled' END AS payment_status,
   CASE WHEN valid.ok THEN (f.answer->>'service_minor')::bigint END AS finance_outstanding_minor,
   CASE WHEN valid.ok THEN (f.answer->>'refund_minor')::bigint END AS finance_refund_minor,
   CASE WHEN nx.id IS NULL THEN f.answer->>'obligation' END AS finance_obligation,
   CASE WHEN nx.id IS NULL THEN f.answer->>'held' END AS finance_held
 FROM public.rab_material_changes c
 JOIN public.rent_buddy_bookings b ON b.id=c.booking_id
 LEFT JOIN LATERAL (SELECT m.id FROM public.rab_material_changes m WHERE m.booking_id=c.booking_id AND m.outcome IN ('accepted','applied')
    AND m.revised_minor<>m.original_minor AND m.seq>c.seq ORDER BY m.seq LIMIT 1) nx ON true
 LEFT JOIN LATERAL (SELECT public.rab_finance_obligation(c.booking_id) AS answer WHERE nx.id IS NULL) f ON true
 -- Missing, stale or malformed amounts cannot prove the traveller owes zero.
 CROSS JOIN LATERAL (SELECT coalesce(nx.id IS NULL AND f.answer->>'held' IS NULL
   AND f.answer->>'change'=c.id::text
   AND jsonb_typeof(f.answer->'service_minor')='number'
   AND jsonb_typeof(f.answer->'refund_minor')='number'
   AND (f.answer->>'service_minor') ~ '^[0-9]+$'
   AND (f.answer->>'refund_minor') ~ '^[0-9]+$'
   AND f.answer->'service_minor' <= to_jsonb(9223372036854775807::bigint)
   AND f.answer->'refund_minor' <= to_jsonb(9223372036854775807::bigint),false) AS ok) valid
 WHERE c.outcome IN ('accepted','applied') AND c.revised_minor<>c.original_minor;
REVOKE ALL ON public.rab_material_change_payment_state FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_material_change_payment_state TO service_role;

-- Why a service cannot start, or empty. As before: a change waits for its answer. Added: the traveller
-- accepted a higher price, and Finance's answer for the last price decision says that something is
-- outstanding (payment_unresolved), or there is no usable answer (finance_answer_required), or a
-- payment of the booking can still be captured whatever Finance says is owed (payment_unresolved).
-- All of this is asked only for a booking with an accepted higher price; without one no further
-- payment can follow from these records, and a booking with no record is never asked about.
CREATE OR REPLACE FUNCTION public.rab_material_change_start_block(p_booking uuid) RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $block$
DECLARE last uuid; current_status text;
BEGIN
 -- A request of the traveller's own that has run out holds nothing: the original booking stands.
 IF EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='open'
   AND NOT (m.initiator='traveller' AND m.deadline<=clock_timestamp())) THEN RETURN 'reconfirmation_open'; END IF;
 IF NOT EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='accepted' AND m.revised_minor>m.original_minor) THEN RETURN NULL; END IF;
 SELECT m.id INTO last FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome IN ('accepted','applied')
   AND m.revised_minor<>m.original_minor ORDER BY m.seq DESC LIMIT 1;
 IF EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=p_booking AND public.rab_attempt_may_still_be_taken(p))
 THEN RETURN 'payment_unresolved'; END IF;
 SELECT payment_status INTO current_status FROM public.rab_material_change_payment_state WHERE change_id=last;
 IF current_status='pending' THEN RETURN 'payment_unresolved'; END IF;
 IF current_status IS NULL OR current_status NOT IN ('settled','refund_due') THEN RETURN 'finance_answer_required'; END IF;
 RETURN NULL;
END $block$;
