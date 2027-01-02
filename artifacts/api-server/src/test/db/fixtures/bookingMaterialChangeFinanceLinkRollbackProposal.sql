-- PROPOSAL for review. Rolls back fixtures/bookingMaterialChangeFinanceLinkProposal.sql.
--
-- It stores nothing, so nothing is lost: the view goes, and the start rule is again only that a change
-- must not wait for its answer. After it a service can start although Finance reports a payment as
-- outstanding, so run it only together with whatever else then holds such a start, or knowingly.
-- Run it before the rollback of bookingMaterialChangeProposal.sql and before Finance's own rollback.
-- It is its own transaction and waits at most ten seconds for its locks; after a timeout, run it again.
BEGIN;
SET LOCAL lock_timeout='10s';
DROP VIEW public.rab_material_change_payment_state;
CREATE OR REPLACE FUNCTION public.rab_material_change_start_block(p_booking uuid) RETURNS text
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public AS $block$
 SELECT CASE WHEN EXISTS (SELECT FROM public.rab_material_changes m WHERE m.booking_id=p_booking AND m.outcome='open'
   AND NOT (m.initiator='traveller' AND m.deadline<=clock_timestamp())) THEN 'reconfirmation_open' END
$block$;
COMMIT;
