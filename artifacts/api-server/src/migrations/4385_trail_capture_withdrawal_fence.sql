-- 4385. A confirmed withdrawal of a Trail payment cannot be followed by its capture.
-- (PROVISIONAL NUMBER: Codex owns numbering. One contract for Trips and Payments.)
--
-- The defect. A worker claims a capture (trail_claim_fare_capture), then asks the
-- processor. Claiming left nothing to tell a claimed capture from a placed hold,
-- so while that request was on its way every withdrawal was still confirmed:
-- the fare's own (trail_fare_instruction 'withdraw'), the review's
-- ('withdraw_payment', 'decline_payment') and the whole review's ('withdraw').
-- The capture then landed on a payment its payer had been told was withdrawn.
--
-- The contract.
--   * Payments marks the claim: trail_fare_instructions.capture_claimed_at is set
--     in the claim's own transaction, before the processor is asked, and never
--     cleared. No mark, no capture: a claim after a withdrawal is refused as before.
--   * The capture is SETTLED when an observation of that instruction says
--     captured>0 or state='canceled', and at no other time. A lost reply, a dead
--     worker and a release that was only asked for settle nothing.
--   * trail_fare_capture_pending is the one definition of "claimed and not
--     settled". Every door that confirms a payment withdrawal asks it, under the
--     trip lock (4104) the claim holds, taken before the request row as the claim does.
--   * While a capture is pending:
--       fare 'withdraw'                      -> {"error":"capture_started"}, nothing written
--       review withdraw_payment/decline_...  -> {"error":"capture_started"}, nothing written
--       review 'withdraw' (facts + approval) -> the facts and the approval go, as today;
--         the answer is {"withdrawn":false,"constraints_withdrawn":true,
--         "payment":"capture_started"}: it does not confirm the payment.
--     Any earlier version or quote of the same request counts: its money is the same.
--   * Once settled, every door answers as it did. A withdrawal after a capture ends
--     the permission; it returns no money.
--   * The way out while pending: capture again (same processor key), or the carrier's
--     release, which cancels the payment at the processor. history/page rows carry
--     "capture_pending" so the state is visible.
--
-- Dispatchers. A claim says what it is for: p.purpose 'capture' or 'hold' (placing a
-- hold uses the same claim). A worker from before this file sends no purpose; its claim
-- is marked when that payment has been seen held, which every capture needs. That can
-- mark a repeated hold too, and never misses a capture.
--
-- Unchanged: every signature, owner, grant and SECURITY setting; the budget snapshot the
-- claim compares; attendance withdrawal, sharing, allocation and requotes, which confirm
-- nothing about a payment; disputes, refunds, the journal and payouts.
--
-- Apply after 4384, DRAINED: docs/qualification/rc-capture-withdrawal/DRAIN.md. The
-- version before this cannot show which holds have a capture on its way, so the file
-- refuses while any claimed payment at the processor has no outcome on record.
-- Rollback: db/rollback/2026-12-18-4385-trail-capture-withdrawal-fence-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- A claim in progress holds a row lock here. Never queue in front of the payments: fail and try again.
LOCK TABLE public.trail_fare_instructions IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $pre$
DECLARE open_claims bigint; item record;
BEGIN
  IF to_regprocedure('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)') IS NOT NULL
     OR to_regprocedure('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4385): the withdrawal fence is already installed';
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
  -- A capture is claimed only for a payment that is linked at the processor.
  SELECT count(*) INTO open_claims FROM public.trail_fare_instructions g
   JOIN public.trail_fare_intent_links l ON l.instruction = g.id
   WHERE g.claimed_at IS NOT NULL AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
     WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled'));
  IF open_claims > 0 THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4385): Unresolved Trail fare claims: % payment(s) may have a capture on its way', open_claims
      USING HINT = 'Stop the payment workers, then capture or release each held payment and read it back.';
  END IF;
END $pre$;

ALTER TABLE public.trail_fare_instructions ADD COLUMN IF NOT EXISTS capture_claimed_at timestamptz;
COMMENT ON COLUMN public.trail_fare_instructions.capture_claimed_at IS
  'When a capture was first claimed, before the processor was asked. Never cleared. See trail_fare_capture_pending.';

-- A capture of this payer's fare on this request that was claimed and has no outcome on record.
-- instruction_id NULL asks about all of them, whichever version or quote they were claimed under.
CREATE FUNCTION public.trail_fare_capture_pending(payer_id uuid, target uuid, request uuid, instruction_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog AS $$
 SELECT EXISTS (SELECT FROM public.trail_fare_instructions g
  WHERE g.payer = $1 AND g.trip_id = $2 AND g.request_id = $3 AND ($4 IS NULL OR g.id = $4)
   AND g.capture_claimed_at IS NOT NULL
   AND NOT EXISTS (SELECT FROM public.trail_fare_observations o
     WHERE o.instruction = g.id AND (o.captured > 0 OR o.state = 'canceled')));
$$;
REVOKE ALL ON FUNCTION public.trail_fare_capture_pending(uuid,uuid,uuid,uuid) FROM PUBLIC, anon, authenticated;
-- The review runs as its caller, the service role.
GRANT EXECUTE ON FUNCTION public.trail_fare_capture_pending(uuid,uuid,uuid,uuid) TO service_role;

-- ── Payments: every claim and every fare withdrawal passes through this function,
-- also one that was already running in an older caller when this was installed.
ALTER FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_unfenced;
-- Its body names its own parameter by the function's name.
DO $rename$ BEGIN
 EXECUTE replace(pg_get_functiondef('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)'::regprocedure),
  'trail_fare_instruction_internal.', 'trail_fare_instruction_unfenced.');
END $rename$;
CREATE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE result jsonb;
BEGIN
 IF op='withdraw' THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
  -- Also after a release was asked for: that withdrew the permission, and the capture can still land.
  IF p->>'instruction' IS NOT NULL AND
    public.trail_fare_capture_pending(actor,target,request_id,(p->>'instruction')::uuid) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
 END IF;
 result:=public.trail_fare_instruction_unfenced(actor,target,request_id,op,p);
 IF op='claim' AND NOT result?'error' AND p->>'purpose' IS DISTINCT FROM 'hold' THEN
  UPDATE public.trail_fare_instructions g SET capture_claimed_at=statement_timestamp()
   WHERE g.id=(result->>'id')::uuid AND g.capture_claimed_at IS NULL
   AND (p->>'purpose'='capture' OR EXISTS(SELECT FROM public.trail_fare_observations o
     WHERE o.instruction=g.id AND o.state='requires_capture'));
 ELSIF op IN ('history','page','withdraw','request_void') AND result?'instructions' THEN
  SELECT jsonb_set(result,'{instructions}',coalesce(jsonb_agg(x.row||jsonb_build_object('capture_pending',
    public.trail_fare_capture_pending(actor,target,(x.row->>'request')::uuid,(x.row->>'id')::uuid)) ORDER BY x.ord),'[]'))
   INTO result FROM jsonb_array_elements(result->'instructions') WITH ORDINALITY x(row,ord);
 END IF;
 RETURN result;
END; $$;
REVOKE ALL ON FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb) FROM PUBLIC, anon, authenticated, service_role;

-- ── Trips: the owner behind every review decision. Three edits, its checks and grants kept.
DO $patch$
DECLARE owner_id oid; body text; change record;
BEGIN
 SELECT oid INTO STRICT owner_id FROM pg_proc WHERE proname = 'trail_review_action_4097' AND pronamespace = 'public'::regnamespace;
 body:=pg_get_functiondef(owner_id);
 FOR change IN SELECT * FROM (VALUES
  -- The trip lock before the request row, in the order trail_claim_funded_fare takes them.
  ($old$ SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id$old$,
   $new$ IF op IN ('withdraw','withdraw_payment','decline_payment') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 END IF;
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id$new$),
  -- The facts and the approval are the person's to take back at any moment. The payment is confirmed only when it cannot be taken.
  ($old$  RETURN jsonb_build_object('withdrawn',true,'revision',mine.revision+1);$old$,
   $new$  IF public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false,'constraints_withdrawn',true,'payment','capture_started','revision',mine.revision+1);
  END IF;
  RETURN jsonb_build_object('withdrawn',true,'revision',mine.revision+1);$new$),
  ($old$  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'$old$,
   $new$  IF op IN ('withdraw_payment','decline_payment') AND public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'$new$)
 ) AS v(source, replacement) LOOP
  IF length(body)-length(replace(body,change.source,''))<>length(change.source) THEN
   RAISE EXCEPTION '4385: the Trail review owner does not read as expected';
  END IF;
  body:=replace(body,change.source,change.replacement);
 END LOOP;
 EXECUTE body;
END $patch$;

DO $post$
DECLARE item record; role_name text;
BEGIN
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
END $post$;
COMMIT;
