-- Read only. Run before installing 4385, and again before rolling back 4395 or 4385:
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
 -- 4395 replaces two of 4385's definitions, and the limit of a refund in 4285.
 later boolean := to_regprocedure('public.trail_fare_due_releases(integer,uuid)') IS NOT NULL;
BEGIN
 IF to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NULL THEN
  IF later OR to_regprocedure('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'STOP: partial installation of 4385';
  END IF;
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, '6c604d9815e3d2c6f7ebf60b5cf71da3edbff79fca9ccc0bc5e1fdd40777c9df'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, '01d52722e01f278b704f76d50ce373e827ff05e36d5c1bdab471d96a7e31ec24'),
    ('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', true, '7b5eb9e3cbbc25e70a3bea75d668e16fb61a1daea45490cb757583a6b5060844')
  ) AS v(owner, definer, body) LOOP
    IF NOT EXISTS (SELECT FROM pg_proc WHERE oid = to_regprocedure(item.owner) AND prosecdef = item.definer
        AND encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') = item.body) THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4385): % is not the definition this file extends', item.owner;
    END IF;
  END LOOP;
 ELSE
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', true, false, '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', true, false,
      CASE WHEN later THEN '906b94b411889bbf4e834bb08e25a0f9063c6539f8b8a5fbf0b2a780c94390fa' ELSE 'e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910' END),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', true, true, '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_fare_credit(uuid,uuid,uuid,jsonb)', true, true,
      CASE WHEN later THEN 'b8cfd9f4d4b2730ab0ad9c82b5673b70ff443db49636d861664d269322c39eab' ELSE '7b5eb9e3cbbc25e70a3bea75d668e16fb61a1daea45490cb757583a6b5060844' END),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', false, true,
      CASE WHEN later THEN 'a314e4d7b804fbbe5e934effce3b7807601aa307f46b34b8a77046f666387b30' ELSE '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695' END)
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
  THEN '4385 definitions match the installation prerequisites'
  WHEN to_regprocedure('public.trail_fare_due_releases(integer,uuid)') IS NULL THEN '4385 is installed'
  ELSE '4385 and 4395 are installed: 4395 has to be rolled back first' END AS fence;

-- Claimed, at the processor, and no outcome on record. Before 4385 a hold and a
-- capture look the same here, so both are listed. `mark` is null until 4385.
-- With 4395, also a payment whose permission ended and that the processor never confirmed creating:
-- `processor_intent` is null until the sweep has created it under the same key, or its webhook came.
\echo 'payments with no outcome on record: capture or release each one, and read it back'
SELECT g.id AS instruction, l.intent AS processor_intent, g.claimed_at,
  to_jsonb(g)->>'capture_claimed_at' AS mark,
  (SELECT o.state FROM public.trail_fare_observations o WHERE o.instruction = g.id ORDER BY o.provider_time DESC, o.state_rank DESC LIMIT 1) AS last_seen,
  g.withdrawn_at IS NOT NULL AS withdrawal_recorded
 FROM public.trail_fare_instructions g LEFT JOIN public.trail_fare_intent_links l ON l.instruction = g.id
 WHERE g.claimed_at IS NOT NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
   WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'))
  AND (l.instruction IS NOT NULL OR (g.withdrawn_at IS NOT NULL AND to_regprocedure('public.trail_fare_due_releases(integer,uuid)') IS NOT NULL))
 ORDER BY g.claimed_at;

\echo 'sessions that are using the payment tables now'
SELECT pid, state, now() - xact_start AS open_for FROM pg_stat_activity
 WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL
 AND pid IN (SELECT pid FROM pg_locks WHERE relation IN ('public.trail_fare_instructions'::regclass, 'public.trail_fare_observations'::regclass));

DO $$
DECLARE open_claims bigint; unreleased bigint; standing bigint; paused bigint; cases bigint; unanswered bigint; unfinished bigint; owing bigint; item record;
BEGIN
 SELECT count(*) INTO open_claims FROM public.trail_fare_instructions g JOIN public.trail_fare_intent_links l ON l.instruction = g.id
  WHERE g.claimed_at IS NOT NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
    WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'))
  -- Once 4385 is there, only a marked claim can be a capture.
  AND (to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NULL OR to_jsonb(g)->>'capture_claimed_at' IS NOT NULL);
 IF open_claims > 0 THEN RAISE EXCEPTION 'Not ready: % payment(s) may have a capture on its way', open_claims; END IF;
 -- The check of 4395's own rollback.
 IF to_regprocedure('public.trail_fare_due_releases(integer,uuid)') IS NOT NULL THEN
  SELECT count(*) INTO unreleased FROM public.trail_fare_instructions g
   WHERE g.claimed_at IS NOT NULL AND g.withdrawn_at IS NOT NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
    WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'));
  IF unreleased > 0 THEN RAISE EXCEPTION 'Not ready: % payment(s) whose permission ended have no outcome', unreleased; END IF;
  SELECT count(*) INTO paused FROM public.trail_fare_instructions g WHERE public.trail_fare_paused(g.id);
  IF paused > 0 THEN RAISE EXCEPTION 'Not ready: % withdrawal(s) are paused because somebody else was charged', paused; END IF;
  -- A process from before 4395 confirmed these withdrawals and left the permission standing. The sweep ends it.
  SELECT count(*) INTO standing FROM public.trail_fare_instructions g
   WHERE g.claimed_at IS NOT NULL AND g.withdrawn_at IS NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
    WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'))
   AND (SELECT d.action FROM public.trail_itinerary_decisions d JOIN public.trail_itinerary_versions v ON v.id = d.version
     JOIN public.trail_itinerary_quotes q ON q.id = v.quote
     WHERE q.request = g.request_id AND d.person = g.payer AND d.action IN ('approve','approve_payment','withdraw','withdraw_payment','decline_payment')
     ORDER BY d.decided_at DESC, d.revision DESC LIMIT 1) IN ('withdraw','withdraw_payment','decline_payment');
  IF standing > 0 THEN RAISE EXCEPTION 'Not ready: % payment(s) were withdrawn and their permission still stands', standing; END IF;
  -- What an operator has to settle: cancel the first, refund or close the second.
  SELECT count(*) INTO cases FROM public.trail_fare_instructions g WHERE public.trail_fare_open_case(g.id);
  IF cases > 0 THEN RAISE EXCEPTION 'Not ready: % payment(s) were taken and wait to be settled', cases; END IF;
  -- Nothing would send these again. Let the sweep finish, or close the case, which ends them, and then settle it at the processor.
  SELECT count(*) INTO unanswered FROM public.trail_fare_credit_requests c WHERE c.operation IS NULL AND c.no_effect_event IS NULL;
  IF unanswered > 0 THEN RAISE EXCEPTION 'Not ready: % refund(s) were asked for and may never have been sent', unanswered; END IF;
  -- If one of these failed, nobody would see that money still has to go back. Look at the processor: wait while it is pending there, and have the event sent again once it has ended.
  SELECT count(*) INTO unfinished FROM public.trail_fare_credit_requests c WHERE c.operation IS NOT NULL AND (c.no_effect_event IS NULL OR c.no_effect_event LIKE 'closed:%')
   AND NOT EXISTS (SELECT FROM public.trail_posted_fare_movements m WHERE m.instruction = c.instruction AND m.kind = 'refund' AND m.operation = c.operation AND m.minor = c.amount_minor);
  IF unfinished > 0 THEN RAISE EXCEPTION 'Not ready: the processor accepted % refund(s) and has not said how they ended', unfinished; END IF;
  -- What a payer can take and never asked for has to go back as well. The operators' list does not have it, so it is named here: its payer has to take it first.
  FOR item IN SELECT g.id, x.key, x.value->>'amount_minor' AS minor FROM public.trail_fare_instructions g CROSS JOIN LATERAL jsonb_each(g.held_credits) x
    WHERE x.value ? 'open' AND NOT EXISTS (SELECT FROM public.trail_fare_credit_requests c WHERE c.instruction = g.id AND c.credit = x.key) AND public.trail_fare_unclaimed(g.id) > 0 ORDER BY g.id, x.key LOOP
   RAISE NOTICE 'the payer of payment % has not asked for the credit % of % yet', item.id, item.key, item.minor;
  END LOOP;
  -- Also when their case was closed. The operators' list has them, and without 4395 there is no such list.
  SELECT count(*) INTO owing FROM public.trail_fare_instructions g WHERE public.trail_fare_settled(g.id) AND public.trail_fare_return_owed(g.id) > 0;
  FOR item IN SELECT g.id, public.trail_fare_return_owed(g.id) AS minor FROM public.trail_fare_instructions g WHERE public.trail_fare_settled(g.id) AND public.trail_fare_return_owed(g.id) > 0 ORDER BY g.id LOOP
   RAISE NOTICE 'payment %: % still has to go back', item.id, item.minor;
  END LOOP;
  IF owing > 0 THEN RAISE EXCEPTION 'Not ready: money of % payment(s) still has to go back', owing; END IF;
  -- 4411 and 4403 ask functions of 4395 before an account is deleted, and 4395's rollback drops them.
  -- 4411 is asked for by itself, in case 4403 was removed out of order.
  IF to_regprocedure('public.account_trail_payment_needs_operator(uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'Not ready: 4411 is installed and still needs trail_fare_open_case(uuid)'
      USING HINT = 'Roll back 4411 before 4403 and 4395.';
  END IF;
  IF to_regprocedure('public.account_trail_payment_open(uuid)') IS NOT NULL THEN
   RAISE EXCEPTION 'Not ready: 4403 is installed and has to be rolled back before 4395';
  END IF;
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
   RAISE EXCEPTION 'Not ready: 4440 is installed and has to be rolled back before 4395'
      USING HINT = 'Roll back 4441 before 4440, if it is installed.';
  END IF;
 END IF;
END $$;
\echo 'ready'
ROLLBACK;
