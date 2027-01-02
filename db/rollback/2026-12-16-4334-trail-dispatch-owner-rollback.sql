BEGIN;
-- Drain workers before rollback. Leave job IDs, reservations and published receipts intact.
DO $patch$
DECLARE owner_oid oid; body text; source text; target text;
BEGIN
 IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
 THEN RAISE EXCEPTION 'Pause the Roam owner before rollback'; END IF;
 owner_oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
 body:=pg_get_functiondef(owner_oid);
 source:=$old$EXCEPTION WHEN SQLSTATE 'R4334' THEN
 RETURN '{"error":"review_selection_again"}';
 WHEN SQLSTATE 'R4323' THEN$old$;
 target:=$new$EXCEPTION WHEN SQLSTATE 'R4323' THEN$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_coordinate definition';
 END IF;
 body:=replace(body,source,target);
 source:=$old$IF op IN ('reserve','execute') AND public.trail_dispatch_current(actor,l.id,key,(args->>'claim')::uuid,op) IS DISTINCT FROM true
 THEN RAISE SQLSTATE 'R4334'; END IF;
 -- reserve and execute can wait again$old$;
 target:=$new$-- reserve and execute can wait again$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_coordinate definition';
 END IF;
 body:=replace(body,source,target);
 source:=$old$public.roam_trip_action(l.booker,l.id,'submit',args)$old$;
 target:=$new$public.roam_trip_action(l.booker,l.id,'submit','{}')$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_coordinate definition';
 END IF;
 body:=replace(body,source,target);
 EXECUTE body;
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid AND prosecdef)
    IS DISTINCT FROM '16c2d8eb8ed7586c3673ea7845f0fb9061fe2e79dfed2f93da5e2447739a99bf' THEN RAISE EXCEPTION 'Unexpected roam_coordinate body'; END IF;
 owner_oid:='public.roam_trip_action(uuid,uuid,text,jsonb)'::regprocedure;
 body:=pg_get_functiondef(owner_oid);
 source:=$old$UPDATE public.roam_trip_links SET receipt=result WHERE id=l.id RETURNING * INTO l;
   -- A direct service RPC must also prove current authority. Validate after
   -- the calendar wait and abort the entire admission on any stale claim.
   IF terms ? 'claim' AND NOT EXISTS(
    SELECT FROM public.roam_core_jobs j WHERE j.link=l.id AND j.operation=(terms->>'operation')::uuid
    AND public.roam_coordinate(j.principal,l.id,'review','{}')->>'review'=j.review
    AND public.trail_dispatch_current(j.principal,l.id,j.operation,(terms->>'claim')::uuid,'execute')
   ) THEN RAISE SQLSTATE 'R4334'; END IF;$old$;
 target:=$new$UPDATE public.roam_trip_links SET receipt=result WHERE id=l.id RETURNING * INTO l;$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_trip_action definition';
 END IF;
 body:=replace(body,source,target);
 source:=$old$IF l.receipt IS NULL THEN
   PERFORM 1 FROM public.roam_core_jobs WHERE link=l.id FOR SHARE;
   IF EXISTS(SELECT FROM public.roam_core_jobs j JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
      WHERE j.link=l.id AND (m.lease IS NULL OR m.lease::text IS DISTINCT FROM terms->>'claim'
        OR j.review IS DISTINCT FROM terms->>'review'
        OR NOT EXISTS(SELECT FROM public.roam_coord_operations z
          WHERE z.operation=m.roam AND z.link=l.id AND z.principal=m.principal AND z.review=j.review AND z.state='reserved')
        OR m.roam::text IS DISTINCT FROM terms->>'operation')) THEN RETURN '{"error":"review_selection_again"}'; END IF;$old$;
 target:=$new$IF l.receipt IS NULL THEN$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected roam_trip_action definition';
 END IF;
 body:=replace(body,source,target);
 EXECUTE body;
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid AND prosecdef)
    IS DISTINCT FROM 'cd7274bdea72096022ebbf8d73cf91715a0bfe56be85627fe47eeaf4c7427a30' THEN RAISE EXCEPTION 'Unexpected roam_trip_action body'; END IF;
END $patch$;
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4334_trail_dispatch_owner.sql';
COMMIT;
