BEGIN;
-- A submitted Roam request does not allocate capacity. Check the same review
-- again when granting seats, after the outing, calendar, party and link locks.
-- The worker lease may rotate normally while a host decides. Retain the lease
-- that was hashed at dispatch only as evidence, never as current authority.
ALTER TABLE public.trail_mixed_recoveries ADD COLUMN IF NOT EXISTS roam_dispatch_claim uuid;
UPDATE public.trail_mixed_recoveries SET roam_dispatch_claim=lease
 WHERE roam_dispatch_digest IS NOT NULL AND roam_dispatch_claim IS NULL;
-- An older request with a rotated lease cannot prove the original digest.
-- It remains withdrawable and readable. Do not re-sign it with current terms.
CREATE FUNCTION public.trail_save_dispatch_claim() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 NEW.roam_dispatch_claim:=CASE WHEN NEW.roam_dispatch_digest IS NOT NULL THEN NEW.lease END;
 RETURN NEW;
END; $$;
CREATE TRIGGER trail_save_dispatch_claim BEFORE UPDATE OF roam_dispatch_digest ON public.trail_mixed_recoveries
 FOR EACH ROW EXECUTE FUNCTION public.trail_save_dispatch_claim();

CREATE FUNCTION public.trail_host_admission_current(entry public.roam_parties) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE x public.trail_mixed_recoveries; plan jsonb; facts jsonb; prior jsonb; cutoff numeric;
BEGIN
 -- Registration locks the same job first. A competing owner may already be
 -- waiting for the outing. Refuse a busy or ambiguous pairing without a write.
 PERFORM 1 FROM public.roam_core_jobs WHERE link=entry.request_id ORDER BY operation FOR SHARE NOWAIT;
 IF NOT FOUND THEN RETURN true; END IF;
 BEGIN
  SELECT m.* INTO STRICT x FROM public.trail_mixed_recoveries m
   JOIN public.roam_core_jobs j ON j.operation=m.roam WHERE j.link=entry.request_id FOR SHARE OF m NOWAIT;
 EXCEPTION WHEN no_data_found THEN RETURN true;
 END;
 IF x.status NOT IN ('pending','partial') OR x.roam_dispatch_digest IS NULL OR x.roam_dispatch_claim IS NULL
    OR NOT pg_try_advisory_xact_lock(hashtextextended(x.trip::text,4104)) THEN RETURN false; END IF;

 PERFORM 1 FROM public.trail_itinerary_requests WHERE id=x.request FOR SHARE NOWAIT;
 PERFORM 1 FROM public.trail_itinerary_contributions WHERE version=x.version ORDER BY person FOR SHARE NOWAIT;
 PERFORM 1 FROM public.trail_party_funding WHERE trip=x.trip AND version=x.version AND generation=x.generation
   ORDER BY payer,currency FOR SHARE NOWAIT;
 PERFORM 1 FROM public.rab_owner_operations a JOIN public.rent_buddy_bookings b ON b.id=a.booking_id
   WHERE a.id=x.rab FOR SHARE OF a,b NOWAIT;
 -- A queued job can have lost its reply. Require the owner's actual request
 -- receipt even then, and compare any published receipt to the same proof.
 PERFORM 1 FROM public.roam_core_jobs j JOIN public.roam_trip_links l ON l.id=j.link
   JOIN public.roam_coord_operations z ON z.operation=j.operation AND z.link=l.id AND z.principal=j.principal AND z.review=j.review
   WHERE j.operation=x.roam AND j.principal=x.principal AND l.id=entry.request_id AND l.outing_id=entry.outing_id
     AND l.booker=entry.booker_id AND l.checkpoint=entry.checkpoint
     AND entry.party=cardinality(l.people) AND l.people<@l.consented AND public.roam_trip_scope(l)
     AND z.state='submitted' AND public.roam_request_recorded(l.id,z.receipt)
     AND z.receipt @> jsonb_build_object('requestId',l.id,'party',entry.party)
     AND ((j.state='queued' AND j.receipt IS NULL) OR (j.state='submitted' AND j.receipt=z.receipt))
   FOR SHARE OF z NOWAIT;
 IF NOT FOUND THEN RETURN false; END IF;

 plan:=public.trail_reviewed_job(x.organizer,x.trip,x.request,x.version);
 facts:=public.trail_mixed_native(x);
 IF plan IS NULL OR plan->'generation' IS DISTINCT FROM to_jsonb(x.generation)
    OR public.trail_replacement_approved(x) IS DISTINCT FROM true
    OR public.trail_mixed_matches(x,plan,facts) IS DISTINCT FROM true
    OR facts->'assigned' IS DISTINCT FROM 'true'::jsonb OR facts->>'link' IS DISTINCT FROM entry.request_id::text
    OR jsonb_typeof(facts->'rabReceipt') IS DISTINCT FROM 'object' OR facts->'rabReceipt'='{}'::jsonb THEN RETURN false; END IF;
 IF x.previous IS NOT NULL THEN
  SELECT public.trail_mixed_native(s) INTO prior FROM public.trail_mixed_recoveries s WHERE s.id=x.previous FOR SHARE NOWAIT;
  IF (prior @> '{"rabReleased":true,"roamReleased":true}') IS DISTINCT FROM true THEN RETURN false; END IF;
 END IF;
 -- Compare the complete original plan, funding, contribution revisions and
 -- preceding confirmation. Only this local copy uses the historical lease.
 x.lease:=x.roam_dispatch_claim;
 IF x.roam_dispatch_digest IS DISTINCT FROM public.trail_dispatch_digest(x,'execute',plan,facts->'rabReceipt')
    THEN RETURN false; END IF;
 SELECT least((plan#>>'{binding,until}')::numeric,(plan#>>'{binding,deadline}')::numeric,
   (SELECT min((s->>'until')::numeric) FROM jsonb_array_elements(plan#>'{binding,stops}') s),
   (SELECT min((l->>'until')::numeric) FROM jsonb_array_elements(plan->'legs') l),
   (SELECT min((w->>'until')::numeric) FROM jsonb_array_elements(plan->'people') p,
      LATERAL jsonb_array_elements(p#>'{calendar,private_walks}') w),
   (SELECT min(valid_until) FROM public.trail_party_funding WHERE trip=x.trip AND version=x.version
     AND generation=x.generation AND closed_at IS NULL)) INTO cutoff;
 RETURN cutoff IS NOT NULL AND cutoff>extract(epoch FROM clock_timestamp());
EXCEPTION WHEN lock_not_available OR too_many_rows THEN RETURN false;
END; $$;
REVOKE ALL ON FUNCTION public.trail_save_dispatch_claim(),public.trail_host_admission_current(public.roam_parties)
 FROM PUBLIC,anon,authenticated,service_role;

DO $patch$
DECLARE owner_oid oid:='public.roam_admission_command(uuid,uuid,uuid,jsonb)'::regprocedure;
 body text:=pg_get_functiondef(owner_oid);
 source text:=$old$    answer:=CASE WHEN op='offer' THEN 'held' ELSE 'approved' END;$old$;
 target text:=$new$    IF public.trail_host_admission_current(entry) IS DISTINCT FROM true THEN RETURN '{"error":"party_review_required"}'; END IF;
    IF clock_timestamp()>=least(due,entry.deadline) THEN RETURN '{"error":"party_review_required"}'; END IF;
    answer:=CASE WHEN op='offer' THEN 'held' ELSE 'approved' END;$new$;
BEGIN
 IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid AND prosecdef)
     IS DISTINCT FROM '53d5a84fca9c414b3c8db6b8e453be49055937d023c313f1c4915f257b1320eb'
    OR length(body)-length(replace(body,source,''))<>length(source)
    THEN RAISE EXCEPTION 'Unexpected Roam admission owner before 4348'; END IF;
 EXECUTE replace(body,source,target);
END $patch$;
COMMIT;
