-- Rollback of 4395: restores the exact definitions 4385 left. Run it BEFORE 4385's rollback, which
-- refuses while 4395's definitions are installed.
--
-- What comes back: a capture that was claimed and never sent waits for the carrier again, and a
-- withdrawal in the review no longer ends the permission of a payment already sent to the processor.
--
-- Stop the payment workers first. Refused while a payment whose permission ended has no outcome on
-- record: nothing would release its hold once the list is gone. Let the sweep finish, or cancel each
-- one as an operator, and read it back. Payments the processor never confirmed creating are not on
-- that list, so they are refused too.
--
-- The columns are kept on purpose: they say who asked to cancel what, and 4395 reads them again if
-- it returns.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trail_fare_instructions IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $guard$
DECLARE held bigint; item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', '99e5e2e165a7db8c965eed2862b7bf0fd7ce6d500859e5db2d3c9f68e5bbd15f'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', 'f6bef3d8e3fc56ba9e41ac562378ad59efb2bed85dffba0c54aa11c49e62db55')
  ) AS v(owner, body) LOOP
    IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = to_regprocedure(item.owner)) IS DISTINCT FROM item.body THEN
      RAISE EXCEPTION '4395 rollback: unexpected installed definition for %', item.owner;
    END IF;
  END LOOP;
  SELECT count(*) INTO held FROM public.trail_fare_instructions g
   WHERE g.claimed_at IS NOT NULL AND g.withdrawn_at IS NOT NULL AND NOT public.trail_fare_settled(g.id);
  IF held > 0 THEN
    RAISE EXCEPTION '4395 rollback: Unreleased Trail fare holds: % payment(s) whose permission ended have no outcome on record', held
      USING HINT = 'Stop the payment workers, then release each one and read it back.';
  END IF;
END $guard$;

DO $patch$
DECLARE owner_id oid; body text; change record;
BEGIN
 SELECT oid INTO STRICT owner_id FROM pg_proc WHERE proname = 'trail_review_action_4097' AND pronamespace = 'public'::regnamespace;
 body:=pg_get_functiondef(owner_id);
 FOR change IN SELECT * FROM (VALUES
  ($new$  PERFORM public.trail_fare_end_permission(actor,target,r.id);
$new$),
  ($new$  IF op IN ('withdraw_payment','decline_payment') THEN PERFORM public.trail_fare_end_permission(actor,target,r.id); END IF;
$new$)
 ) AS v(added) LOOP
  IF length(body)-length(replace(body,change.added,''))<>length(change.added) THEN
   RAISE EXCEPTION '4395 rollback: the Trail review owner does not read as expected';
  END IF;
  body:=replace(body,change.added,'');
 END LOOP;
 EXECUTE body;
END $patch$;

CREATE OR REPLACE FUNCTION public.trail_fare_instruction_internal(actor uuid, target uuid, request_id uuid, op text, p jsonb)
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

DROP FUNCTION public.trail_fare_end_permission(uuid,uuid,uuid);
DROP FUNCTION public.trail_fare_due_releases(integer,uuid);
DROP FUNCTION public.trail_fare_open_payments(uuid);
DROP FUNCTION public.trail_fare_operator_cancel(uuid,uuid,text);
DROP FUNCTION public.trail_fare_pending_payers(uuid);
DROP FUNCTION public.trail_fare_settled(uuid);

DO $restored$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'::regprocedure AND prosecdef)
      IS DISTINCT FROM 'e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910'
   OR (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure AND NOT prosecdef)
      IS DISTINCT FROM '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695' THEN
    RAISE EXCEPTION '4395 rollback: the earlier definitions were not restored exactly';
  END IF;
END $restored$;

DELETE FROM public.schema_migration_ledger WHERE filename='4395_trail_payment_cancellation.sql';
COMMIT;
