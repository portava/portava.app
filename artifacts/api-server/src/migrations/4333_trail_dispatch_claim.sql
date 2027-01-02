BEGIN;
-- A mixed worker's approval is specific to this lease, the next native
-- action, the actual reviewed plan and the preceding owner's exact receipt.
-- Retain only a digest. Existing claims must reconcile and recheck before
-- issuing a new effect. No native operation or receipt is replaced.
ALTER TABLE public.trail_mixed_recoveries ADD COLUMN roam_dispatch_digest bytea;
CREATE FUNCTION public.trail_dispatch_digest(x public.trail_mixed_recoveries,phase text,plan jsonb,receipt jsonb)
RETURNS bytea LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT sha256(convert_to(jsonb_build_array(x.id,x.principal,x.roam,x.lease,phase,plan,receipt,
  (SELECT jsonb_agg(jsonb_build_array(c.person,c.revision) ORDER BY c.person)
     FROM public.trail_itinerary_contributions c WHERE c.version=x.version),
  (SELECT jsonb_agg(jsonb_build_array(f.payer,f.currency,f.planned,f.uncovered,f.valid_until) ORDER BY f.payer,f.currency)
     FROM public.trail_party_funding f WHERE f.trip=x.trip AND f.version=x.version AND f.generation=x.generation
      AND f.closed_at IS NULL))::text,'UTF8'));
$$;

-- Called inside the native owner after the operation and calendar locks.
-- A standalone Roam job carries no mixed claim. A different operation key
-- cannot bypass a registered mixed link.
CREATE FUNCTION public.trail_dispatch_current(worker uuid,link_key uuid,effect uuid,worker_claim uuid,phase text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; plan jsonb; facts jsonb; cutoff numeric;
BEGIN
 -- Serialize with mixed registration, which locks this job before pairing.
 PERFORM 1 FROM public.roam_core_jobs WHERE link=link_key FOR SHARE;
 SELECT m.* INTO x FROM public.roam_core_jobs j JOIN public.trail_mixed_recoveries m ON m.roam=j.operation
 WHERE j.link=link_key ORDER BY (m.roam=effect) DESC LIMIT 1 FOR UPDATE OF m;
 IF NOT FOUND THEN RETURN worker_claim IS NULL; END IF;
 IF x.roam IS DISTINCT FROM effect OR x.principal IS DISTINCT FROM worker OR worker_claim IS NULL
    OR x.lease IS DISTINCT FROM worker_claim OR x.due<=clock_timestamp() OR x.status NOT IN ('pending','partial')
    OR x.roam_dispatch_digest IS NULL OR phase IS NULL OR phase NOT IN ('reserve','execute') THEN RETURN false; END IF;
 -- Lock the same funding scope and contribution owners as a reviewed
 -- decision. A withdrawal completed during a native lock wait must win.
 PERFORM pg_advisory_xact_lock(hashtextextended(x.trip::text,4104));
 PERFORM 1 FROM public.trail_itinerary_requests WHERE id=x.request FOR SHARE;
 PERFORM 1 FROM public.trail_itinerary_contributions WHERE version=x.version ORDER BY person FOR SHARE;
 PERFORM 1 FROM public.trail_party_funding WHERE trip=x.trip AND version=x.version AND generation=x.generation ORDER BY payer FOR SHARE;
 plan:=public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version);
 IF plan IS NULL OR public.trail_mixed_permit(worker,x.id,worker_claim,plan) IS DISTINCT FROM true THEN RETURN false; END IF;
 facts:=public.trail_mixed_native(x);
 IF facts->'assigned' IS DISTINCT FROM 'true'::jsonb OR facts->>'link' IS DISTINCT FROM link_key::text OR
    x.roam_dispatch_digest IS DISTINCT FROM public.trail_dispatch_digest(x,phase,plan,facts->'rabReceipt') THEN RETURN false; END IF;
 -- Reviewed reads use statement time. Enforce exclusive expiry again with
 -- the wall clock after all waits, including a wait on a traveler's calendar.
 SELECT least((plan#>>'{binding,until}')::numeric,(plan#>>'{binding,deadline}')::numeric,
   (SELECT min((s->>'until')::numeric) FROM jsonb_array_elements(plan#>'{binding,stops}') s),
   (SELECT min((l->>'until')::numeric) FROM jsonb_array_elements(plan->'legs') l),
   (SELECT min((w->>'until')::numeric) FROM jsonb_array_elements(plan->'people') p,
      LATERAL jsonb_array_elements(p#>'{calendar,private_walks}') w),
   (SELECT min(valid_until) FROM public.trail_party_funding WHERE trip=x.trip AND version=x.version
     AND generation=x.generation AND closed_at IS NULL)) INTO cutoff;
 RETURN cutoff IS NOT NULL AND cutoff>extract(epoch FROM clock_timestamp()) AND x.due>clock_timestamp();
END $$;
REVOKE ALL ON FUNCTION public.trail_dispatch_current(uuid,uuid,uuid,uuid,text),
 public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb) FROM PUBLIC,anon,authenticated,service_role;
DO $patch$
DECLARE owner_oid oid; body text; source text; target text;
BEGIN
 owner_oid:='public.trail_mixed_effect_permit(uuid,uuid,uuid,jsonb,uuid,jsonb)'::regprocedure;
 body:=pg_get_functiondef(owner_oid);
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid AND prosecdef)
    IS DISTINCT FROM 'a8d02fe1bba7454ddfca20dc931d572b098d1a7695ddf018026bdd17ccabdc74' THEN RAISE EXCEPTION 'Unexpected trail_mixed_effect_permit body'; END IF;
 source:=$old$RETURN coalesce(facts->'assigned'='true' AND jsonb_typeof(rab_receipt)='object' AND rab_receipt<>'{}'::jsonb
   AND facts->'rabReceipt'=rab_receipt,false);$old$;
 target:=$new$IF NOT coalesce(facts->'assigned'='true' AND jsonb_typeof(rab_receipt)='object' AND rab_receipt<>'{}'::jsonb
   AND facts->'rabReceipt'=rab_receipt,false) THEN RETURN false; END IF;
 IF x.status NOT IN ('pending','partial') OR coalesce(facts->>'roamState','absent') NOT IN ('absent','reserved') THEN RETURN false; END IF;
 -- Compare as JSONB first. Hash the database representation, including
 -- numeric scales which can be lost during a JSON round trip.
 DECLARE approved_plan jsonb:=public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version);
 BEGIN
 IF approved_plan IS NULL OR approved_plan IS DISTINCT FROM plan THEN RETURN false; END IF;
 UPDATE public.trail_mixed_recoveries SET roam_dispatch_digest=public.trail_dispatch_digest(x,
   CASE WHEN facts->>'roamState'='reserved' THEN 'execute' ELSE 'reserve' END,
   approved_plan,facts->'rabReceipt')
 WHERE id=x.id AND lease=claim AND due>clock_timestamp();
 RETURN FOUND;
 END;$new$;
 IF length(body)-length(replace(body,source,''))<>length(source) THEN
  RAISE EXCEPTION 'Unexpected trail_mixed_effect_permit definition';
 END IF;
 body:=replace(body,source,target);
 EXECUTE body;
END $patch$;
COMMIT;
