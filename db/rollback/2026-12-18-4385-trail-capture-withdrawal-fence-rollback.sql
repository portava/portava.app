-- Rollback of 4385: restores the exact definitions 4281 and 4305 left, and their grants.
--
-- What comes back is the defect: for every capture claimed from then on a withdrawal can
-- be confirmed and the money still be taken. Keep the payment workers stopped until it is
-- decided what runs next. Drain first, exactly as for the installation
-- (docs/qualification/rc-capture-withdrawal/DRAIN.md).
--
-- Refused while a claimed capture has no outcome on record. Every row is kept, and so are
-- the marks: they record claims that were made, and 4385 reads them again if it returns.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trail_fare_instructions IN ACCESS EXCLUSIVE MODE NOWAIT;

DO $guard$
DECLARE claims bigint; item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb)', '1e7885b0fadceb9a20196c286fd9ecc998336a978d8dd65d1891619239973dfe'),
    ('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)', 'e68b7bd8586e8a9a59d5227da56bd184f76c3e0829e2b120ce308ae71dd7b910'),
    ('public.trail_fare_capture_pending(uuid,uuid,uuid,uuid)', '3d39bff6fe0bad9a5d49085a5193b01a2f9939692e521a23be1010ace83c879b'),
    ('public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)', '33bc17d2cf2b0c86ec745fd5387e58d7b1337ba6afdcb173d69ac5035a822695')
  ) AS v(owner, body) LOOP
    IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = to_regprocedure(item.owner)) IS DISTINCT FROM item.body THEN
      RAISE EXCEPTION '4385 rollback: unexpected installed definition for %', item.owner;
    END IF;
  END LOOP;
  SELECT count(*) INTO claims FROM public.trail_fare_instructions g
   WHERE public.trail_fare_capture_pending(g.payer, g.trip_id, g.request_id, g.id);
  IF claims > 0 THEN
    RAISE EXCEPTION '4385 rollback: Unresolved Trail fare claims: % capture(s) have no outcome on record', claims
      USING HINT = 'Stop the payment workers, then capture or release each claimed payment and read it back.';
  END IF;
END $guard$;

DO $patch$
DECLARE owner_id oid; body text; change record;
BEGIN
 SELECT oid INTO STRICT owner_id FROM pg_proc WHERE proname = 'trail_review_action_4097' AND pronamespace = 'public'::regnamespace;
 body:=pg_get_functiondef(owner_id);
 FOR change IN SELECT * FROM (VALUES
  ($new$ IF op IN ('withdraw','withdraw_payment','decline_payment') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 END IF;
$new$),
  ($new$  IF public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN jsonb_build_object('withdrawn',false,'constraints_withdrawn',true,'payment','capture_started','revision',mine.revision+1);
  END IF;
$new$),
  ($new$  IF op IN ('withdraw_payment','decline_payment') AND public.trail_fare_capture_pending(actor,target,r.id,NULL) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
$new$)
 ) AS v(added) LOOP
  IF length(body)-length(replace(body,change.added,''))<>length(change.added) THEN
   RAISE EXCEPTION '4385 rollback: the Trail review owner does not read as expected';
  END IF;
  body:=replace(body,change.added,'');
 END LOOP;
 EXECUTE body;
END $patch$;

DROP FUNCTION public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb);
ALTER FUNCTION public.trail_fare_instruction_unfenced(uuid,uuid,uuid,text,jsonb) RENAME TO trail_fare_instruction_internal;
DO $rename$ BEGIN
 EXECUTE replace(pg_get_functiondef('public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'::regprocedure),
  'trail_fare_instruction_unfenced.', 'trail_fare_instruction_internal.');
END $rename$;
DROP FUNCTION public.trail_fare_capture_pending(uuid,uuid,uuid,uuid);

DO $restored$
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_fare_instruction_internal(uuid,uuid,uuid,text,jsonb)'::regprocedure AND prosecdef)
      IS DISTINCT FROM '6c604d9815e3d2c6f7ebf60b5cf71da3edbff79fca9ccc0bc5e1fdd40777c9df'
   OR (SELECT encode(sha256(convert_to(prosrc, 'UTF8')), 'hex') FROM pg_proc WHERE oid = 'public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure AND NOT prosecdef)
      IS DISTINCT FROM '01d52722e01f278b704f76d50ce373e827ff05e36d5c1bdab471d96a7e31ec24' THEN
    RAISE EXCEPTION '4385 rollback: the earlier definitions were not restored exactly';
  END IF;
END $restored$;

DELETE FROM public.schema_migration_ledger WHERE filename='4385_trail_capture_withdrawal_fence.sql';
COMMIT;
