-- Read only. Run before installing 4385, and again before rolling it back:
--   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f preflight.sql
-- Exit 0: nothing stands in the way right now. Otherwise it lists every payment
-- that does, by instruction only (no names, no card data), and exits 3.
-- It is a look, not a lock: the migration and the rollback check again themselves.
\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;

\echo 'state of the fence'
SELECT CASE
  WHEN to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NOT NULL THEN '4385 is installed'
  WHEN (SELECT count(*) FROM (VALUES
     ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', '6c604d9815e3d2c6f7ebf60b5cf71da3edbff79fca9ccc0bc5e1fdd40777c9df'),
     ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', '01d52722e01f278b704f76d50ce373e827ff05e36d5c1bdab471d96a7e31ec24')) v(owner, body)
    JOIN pg_proc ON pg_proc.oid = to_regprocedure(v.owner) AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = v.body) = 2 THEN '4385 can be installed'
  ELSE 'STOP: a definition 4385 extends is not the one it was written for' END AS fence;

-- Claimed, at the processor, and no outcome on record. Before 4385 a hold and a
-- capture look the same here, so both are listed. `mark` is null until 4385.
\echo 'payments with no outcome on record: capture or release each one, and read it back'
SELECT g.id AS instruction, l.intent AS processor_intent, g.claimed_at,
  to_jsonb(g)->>'capture_claimed_at' AS mark,
  (SELECT o.state FROM public.trail_fare_observations o WHERE o.instruction = g.id ORDER BY o.provider_time DESC, o.state_rank DESC LIMIT 1) AS last_seen,
  g.withdrawn_at IS NOT NULL AS withdrawal_recorded
 FROM public.trail_fare_instructions g JOIN public.trail_fare_intent_links l ON l.instruction = g.id
 WHERE g.claimed_at IS NOT NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
   WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'))
 ORDER BY g.claimed_at;

\echo 'sessions that are using the payment tables now'
SELECT pid, state, now() - xact_start AS open_for FROM pg_stat_activity
 WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL
 AND pid IN (SELECT pid FROM pg_locks WHERE relation IN ('public.trail_fare_instructions'::regclass, 'public.trail_fare_observations'::regclass));

DO $$
DECLARE open_claims bigint;
BEGIN
 SELECT count(*) INTO open_claims FROM public.trail_fare_instructions g JOIN public.trail_fare_intent_links l ON l.instruction = g.id
  WHERE g.claimed_at IS NOT NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
    WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'))
  -- Once 4385 is there, only a marked claim can be a capture.
  AND (to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NULL OR to_jsonb(g)->>'capture_claimed_at' IS NOT NULL);
 IF open_claims > 0 THEN RAISE EXCEPTION 'Not ready: % payment(s) may have a capture on its way', open_claims; END IF;
END $$;
\echo 'ready'
ROLLBACK;
