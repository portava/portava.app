-- Proposal only. Run after preflight and the Payments claim change within one transaction.
-- The decision concerns the entire approved share. Resolve every matching
-- instruction from the reviewed version, never from a caller-supplied line.
-- A void request alone is not a processor outcome.
CREATE FUNCTION public.trail_review_capture_pending(actor uuid,target uuid,request_id uuid,version_id uuid,quote_id uuid)
RETURNS boolean LANGUAGE sql VOLATILE STRICT SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT EXISTS (
  SELECT FROM public.trail_fare_instructions i
  WHERE i.payer=$1 AND i.trip_id=$2 AND i.request_id=$3 AND i.version_id=$4 AND i.quote_id=$5
    AND i.capture_claimed_at IS NOT NULL
    AND NOT EXISTS (SELECT FROM public.trail_fare_observations o WHERE o.instruction=i.id
      AND (o.captured>0 OR o.state='canceled'))
 );
$$;
REVOKE ALL ON FUNCTION public.trail_review_capture_pending(uuid,uuid,uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_review_capture_pending(uuid,uuid,uuid,uuid,uuid) TO service_role;

-- Patch the owner used by both the public review and the internal decision
-- path. Preserve its checks and grants. Take the trip lock before the request
-- row, in the same order as trail_claim_funded_fare.
DO $patch$
DECLARE
 owner_id regprocedure:='public.trail_review_action_4097(uuid,uuid,uuid,uuid,text,jsonb)'::regprocedure;
 body text;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_id AND NOT prosecdef)
    IS DISTINCT FROM '01d52722e01f278b704f76d50ce373e827ff05e36d5c1bdab471d96a7e31ec24' THEN
  RAISE EXCEPTION 'Unexpected Trail review owner';
 END IF;
 body:=pg_get_functiondef(owner_id);
 body:=replace(body,$old$ SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id$old$,$new$ IF op IN ('withdraw_payment','decline_payment') THEN
  PERFORM pg_advisory_xact_lock(hashtextextended(target::text,4104));
 END IF;
 SELECT * INTO r FROM public.trail_itinerary_requests WHERE id=request_id$new$);
 body:=replace(body,$old$ IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'$old$,$new$ IF op IN ('withdraw_payment','decline_payment') AND
    public.trail_review_capture_pending(actor,target,r.id,v.id,q.id) THEN
   RETURN '{"error":"capture_started"}';
  END IF;
  IF op IN ('approve','approve_payment') AND (r.binding->>'currency' IS DISTINCT FROM p->>'currency'$new$);
 EXECUTE body;
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_id AND NOT prosecdef)
    IS DISTINCT FROM '35bca4eb1f949bcc46c4d2fcb566e8a4ac520aa163ac8aef86ba074f3329ec52' THEN
  RAISE EXCEPTION 'Trail review patch did not match';
 END IF;
END $patch$;
