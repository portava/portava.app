BEGIN;
-- The operation UUID identifies a dispatch attempt. The link UUID identifies
-- the actual request. Never accept the dispatcher's copy as its own proof.
-- Keep the original checkpoint, even after the party agrees to a meeting move.
CREATE FUNCTION public.roam_request_recorded(link_key uuid,proof jsonb)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(
   SELECT FROM public.roam_trip_links l
   JOIN public.roam_admission_receipts r
     ON r.outing_id=l.outing_id AND r.actor_id=l.booker AND r.action_key=l.id
   WHERE l.id=link_key AND l.receipt=proof AND r.outcome=proof
     AND r.command->>'action'='request' AND r.command->'party'=to_jsonb(cardinality(l.people))
     AND proof->>'action'='request' AND proof->>'actionKey'=l.id::text
     AND proof->>'outingId'=l.outing_id::text AND proof->>'bookerId'=l.booker::text
     AND proof->'checkpoint'=r.command->'checkpoint'
 );
$$;
REVOKE ALL ON FUNCTION public.roam_request_recorded(uuid,jsonb) FROM PUBLIC,anon,authenticated,service_role;
DO $patch$
DECLARE
 owner_oid oid:='public.roam_core_finish(uuid,uuid,text,jsonb)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$old$proof IS DISTINCT FROM native.receipt$old$;
 target text:=$new$proof IS DISTINCT FROM native.receipt
   OR NOT public.roam_request_recorded(job.link,proof)$new$;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
    IS DISTINCT FROM '3dbb5559b68c4be3936fa438338511c944396294a40a5b62af5845c6315319c0' THEN RAISE EXCEPTION 'Unexpected roam_core_finish body'; END IF;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_core_finish definition';
 END IF;
 EXECUTE replace(body,source,target);
END $patch$;
COMMIT;
