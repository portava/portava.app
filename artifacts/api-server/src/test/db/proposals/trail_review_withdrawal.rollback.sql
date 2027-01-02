-- Proposal only. Run after preflight and before reverting Payments within one transaction.
-- Patch the owner used by both the public review and the internal decision
-- path. Preserve its checks and grants. Take the trip lock before the request
-- row, in the same order as trail_claim_funded_fare.
DO $patch$
DECLARE
 owner_id regprocedure:='public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure;
 body text;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_id AND NOT prosecdef)
    IS DISTINCT FROM '35bca4eb1f949bcc46c4d2fcb566e8a4ac520aa163ac8aef86ba074f3329ec52' THEN
  RAISE EXCEPTION 'Unexpected Trail review owner';
 END IF;
 body:=pg_get_functiondef(owner_id);
 body:=replace(body,$old$ IF op IN ('withdraw_payment','decline_payment') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 END IF;
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id$old$,$new$ SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id$new$);
 body:=replace(body,$old$ IF op IN ('withdraw_payment','decline_payment') AND
    public.trail_review_capture_pending(actor,target,r.id,v.id,q.id) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'$old$,$new$ IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'$new$);
 EXECUTE body;
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_id AND NOT prosecdef)
    IS DISTINCT FROM '01d52722e01f278b704f76d50ce373e827ff05e36d5c1bdab471d96a7e31ec24' THEN
  RAISE EXCEPTION 'Trail review patch did not match';
 END IF;
END $patch$;
DROP FUNCTION public.trail_review_capture_pending(uuid,uuid,uuid,uuid,uuid);
