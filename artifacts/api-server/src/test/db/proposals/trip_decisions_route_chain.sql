-- PROPOSAL, not a migration. Unnumbered; the integration owner assigns the number. Only tripDecisionRouteChain.db.test.ts
-- applies this file, in a throwaway copy.
--
-- The server records why it proposed something for a trip, so that it can be explained later. One kind of record,
-- 'route_chain' (how the stops of a trip follow each other), is refused by the table: its list of kinds has no such word.
-- The explanation then lives only in the memory of one server process and is gone after a restart.
--
-- What the list is based on: the ten words of migration 2788_trip_decisions_ledger_vocabulary.sql, the last one that
-- changed this rule, plus 'route_chain' from TRIP_DECISION_TYPES in src/domain/trips/services/TripDecisionLedger.ts, the
-- only word of the server that was missing. No word is taken away. If the rule in the database is not the one of 2788, this
-- file stops and changes nothing: somebody has changed it since, and the list has to be made again.
--
-- It changes no row. Older servers and apps: nothing changes for them, no app reads the list.
--
-- Rollback: trip_decisions_route_chain.rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trip_decisions IN ACCESS EXCLUSIVE MODE;

DO $guard$
DECLARE known text[];
BEGIN
  SELECT array_agg(m[1] ORDER BY m[1]) INTO known
    FROM pg_constraint c CROSS JOIN LATERAL regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''', 'g') AS m
   WHERE c.conname = 'trip_decisions_type_known' AND c.conrelid = 'public.trip_decisions'::regclass;
  IF known IS DISTINCT FROM (SELECT array_agg(w ORDER BY w) FROM unnest(ARRAY[
       'freedom_windows', 'trip_health', 'today_projection', 'opportunities', 'meeting_point', 'disruption', 'experience',
       'pulse_projection', 'opportunity_portfolio', 'opportunity_projection']) AS w) THEN
    RAISE EXCEPTION 'REFUSED (trip_decisions_route_chain): the list of kinds is not the one of 2788, but %', known; END IF;
END $guard$;

ALTER TABLE public.trip_decisions
  DROP CONSTRAINT trip_decisions_type_known,
  ADD CONSTRAINT trip_decisions_type_known CHECK (decision_type IN (
    'freedom_windows', 'trip_health', 'today_projection', 'opportunities', 'meeting_point', 'disruption', 'experience',
    'pulse_projection', 'opportunity_portfolio', 'opportunity_projection', 'route_chain'));

COMMIT;
