-- PROPOSAL, not a migration. Takes back the word of trip_decisions_route_chain.sql.
--
-- It refuses while a record of that kind is kept: the old list has no word for it. Such records are kept for 90 days. Whoever
-- wants to go back earlier has to decide to remove them; this file does not do it silently.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trip_decisions IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.trip_decisions WHERE decision_type = 'route_chain') THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (trip_decisions_route_chain): records of this kind are kept, and the old list has no word for them'; END IF;
END $guard$;
ALTER TABLE public.trip_decisions
  DROP CONSTRAINT trip_decisions_type_known,
  ADD CONSTRAINT trip_decisions_type_known CHECK (decision_type IN (
    'freedom_windows', 'trip_health', 'today_projection', 'opportunities', 'meeting_point', 'disruption', 'experience',
    'pulse_projection', 'opportunity_portfolio', 'opportunity_projection'));
COMMIT;
