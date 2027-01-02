-- CB154, provisional 4415. Rehearsal clone only. Requires the mixed chain through 4391.
-- The public action already checks proposal shape, actor, scope and the stop's
-- release lock. Replace its single insert, leaving every other action intact.
BEGIN;
LOCK TABLE public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
-- True: another session held a row this needed, or took the place first. Nothing
-- was changed and the same request can be repeated. False: the caller reads the
-- review back, and answers not_found when there is none.
CREATE FUNCTION public.roam_insert_trip_review(candidate public.roam_trip_links)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $body$
DECLARE prior public.roam_trip_links; replaced boolean := false;
BEGIN
  -- Preserve the action's existing replay and identity-conflict checks.
  IF EXISTS (SELECT FROM public.roam_trip_links WHERE id=candidate.id) THEN RETURN false; END IF;
  FOR prior IN SELECT k.* FROM public.roam_trip_links k
    WHERE k.stop_id=candidate.stop_id AND k.stop_version=candidate.stop_version
      AND k.outing_id=candidate.outing_id AND k.checkpoint=candidate.checkpoint
      AND k.booker=candidate.booker AND k.retired_by_request IS NULL AND k.receipt IS NULL
    ORDER BY k.id FOR UPDATE NOWAIT
  LOOP
    IF prior.id=candidate.id OR public.roam_trip_scope(prior) IS NOT FALSE THEN RETURN false; END IF;
    -- Registration of a mixed recovery also locks its job. Never detach a
    -- submitted operation, a native admission, or either side of a pair.
    PERFORM 1 FROM public.roam_core_jobs WHERE link=prior.id ORDER BY operation FOR UPDATE NOWAIT;
    PERFORM 1 FROM public.roam_coord_operations WHERE link=prior.id ORDER BY principal,operation FOR UPDATE NOWAIT;
    IF EXISTS (SELECT FROM public.roam_core_jobs j WHERE j.link=prior.id AND
         (j.state='submitted' OR j.receipt IS NOT NULL OR EXISTS (
            SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=j.operation)))
       OR EXISTS (SELECT FROM public.roam_coord_operations c WHERE c.link=prior.id AND
         (c.state='submitted' OR c.receipt IS NOT NULL OR EXISTS (
            SELECT FROM public.trail_mixed_recoveries m WHERE m.roam=c.operation)))
       OR EXISTS (SELECT FROM public.roam_parties p WHERE p.request_id=prior.id)
       OR EXISTS (SELECT FROM public.roam_admission_receipts a WHERE a.outing_id=prior.outing_id
          AND a.actor_id=prior.booker AND a.action_key=prior.id)
       OR EXISTS (SELECT FROM public.roam_review_endings e WHERE e.review=prior.id)
    THEN RETURN false; END IF;
    -- Follow the owner's link, stop, outing order. Check both parties again.
    PERFORM 1 FROM public.trip_plan_items WHERE id=candidate.stop_id FOR SHARE NOWAIT;
    PERFORM 1 FROM public.roam_occurrences WHERE id=candidate.outing_id AND checkpoint=candidate.checkpoint
      AND active AND published AND admissions_open AND clock_timestamp()<least(request_until,meet_until,ends_at)
      FOR UPDATE NOWAIT;
    IF NOT FOUND OR public.roam_trip_scope(candidate) IS NOT TRUE
       OR public.roam_trip_scope(prior) IS NOT FALSE THEN RETURN false; END IF;
    PERFORM public.roam_fence_delegation(prior.id);
    UPDATE public.roam_core_jobs SET state='fenced',lease=NULL WHERE link=prior.id AND state='queued';
    UPDATE public.roam_trip_links SET retired_by_request=candidate.id WHERE id=prior.id;
    replaced:=true;
  END LOOP;
  INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
  VALUES(candidate.id,candidate.stop_id,candidate.stop_version,candidate.outing_id,candidate.checkpoint,candidate.booker,candidate.people)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND AND replaced THEN RAISE SQLSTATE 'R4415'; END IF;
  RETURN false;
EXCEPTION WHEN SQLSTATE 'R4415' OR lock_not_available THEN
  -- An insert race must also roll back the old delegation and retirement.
  RETURN true;
END $body$;
REVOKE ALL ON FUNCTION public.roam_insert_trip_review(public.roam_trip_links) FROM PUBLIC,anon,authenticated,service_role;
DO $install$
DECLARE original text:=pg_get_functiondef('public.roam_trip_action(uuid,uuid,text,jsonb)'::regprocedure);
  anchor text:=$old$INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)
  VALUES(l.id,l.stop_id,l.stop_version,l.outing_id,l.checkpoint,l.booker,l.people) ON CONFLICT DO NOTHING;$old$;
BEGIN
  IF position('roam_store_review_endings' in original)=0 OR to_regclass('public.trail_mixed_recoveries') IS NULL
    OR length(original)-length(replace(original,anchor,''))<>length(anchor)
    THEN RAISE EXCEPTION 'CB154 needs the reviewed Roam proposal owner'; END IF;
  EXECUTE replace(original,anchor,$new$IF public.roam_insert_trip_review(l) THEN RETURN '{"error":"review_selection_again"}'; END IF;$new$);
END $install$;
COMMIT;
