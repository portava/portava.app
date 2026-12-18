-- Read only. Run before installing 4385, and again before rolling it back:
--   psql -X -v ON_ERROR_STOP=1 "$DATABASE_URL" -f preflight.sql
-- Exit 0: nothing stands in the way right now. Otherwise it lists every payment
-- that does, by instruction only (no names, no card data), and exits 3.
-- It is a look, not a lock: the migration and the rollback check again themselves.
\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;

\echo 'state of the fence'
-- A printed STOP must never fall through to a successful exit. Match both
-- the pre-install definitions and the installed migration's postconditions.
DO $definitions$
DECLARE item record; role_name text;
BEGIN
 IF to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NULL THEN
  IF to_regprocedure('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: partial installation of 4385';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, '6c604d9815e3d2c6f7ebf60b5cf71da3edbff79fca9ccc0bc5e1fdd40777c9df'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, '01d52722e01f278b704f76d50ce373e827ff05e36d5c1bdab471d96a7e31ec24')
  ) AS v(owner, definer, body) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(item.owner) AND prosecdef = item.definer
        AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = item.body) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4385): % is not the definition this file extends', item.owner;
    END IF;
  END LOOP;
 ELSE
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', true, false, '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, false, 'e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910'),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', true, true, '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, true, '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695')
  ) AS v(owner, definer, service, body) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(item.owner) AND prosecdef = item.definer
        AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = item.body) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4385): % is not the reviewed definition', item.owner;
    END IF;
    FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role'] LOOP
      IF has_function_privilege(role_name, item.owner, 'EXECUTE') IS DISTINCT FROM (item.service AND role_name = 'service_role') THEN
        RAISE EXCEPTION 'POSTCONDITION FAILED (4385): % has the wrong access to %', role_name, item.owner;
      END IF;
    END LOOP;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid = 'public.trail_fare_instructions'::regclass
      AND attname = 'capture_claimed_at' AND atttypid = 'timestamptz'::regtype AND NOT attisdropped) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4385): the capture claim has no mark';
  END IF;
 END IF;
END $definitions$;
SELECT CASE WHEN to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NULL
  THEN '4385 definitions match the installation prerequisites' ELSE '4385 is installed' END AS fence;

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
