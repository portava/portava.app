BEGIN;
-- Replace only an unsubmitted standalone party. The original review and
-- decisions remain in place. 4330 already excludes retired links from
-- dispatch, consent and display, including on rollback of this new command.
DO $check$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.roam_trip_links'::regclass
                 AND attname='roster_revision' AND NOT attisdropped)
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass
                   AND tgname='roam_revoke_member' AND tgenabled='O')
     OR position('link.retired_by_request IS NULL' in pg_get_functiondef('public.roam_trip_scope(public.roam_trip_links)'::regprocedure))=0
     OR position('trip_reservation_participant' in pg_get_functiondef('public.roam_trip_scope(public.roam_trip_links)'::regprocedure))=0
     OR to_regclass('public.roam_current_trip_review') IS NULL THEN
    RAISE EXCEPTION '4346 requires active Roam party review and membership protections';
  END IF;
END $check$;

CREATE FUNCTION public.roam_replace_trip_draft(actor uuid, link_key uuid, terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE
  prior public.roam_trip_links;
  selected uuid[];
  answer jsonb;
  job record;
BEGIN
  SELECT * INTO prior FROM public.roam_trip_links
    WHERE id=(terms->>'previous')::uuid AND booker=actor FOR UPDATE;
  IF NOT FOUND THEN RETURN '{"error":"not_found"}'; END IF;
  IF link_key IS NULL OR link_key=prior.id OR prior.receipt IS NOT NULL
     OR prior.stop_id IS NULL OR prior.stop_id IS DISTINCT FROM (terms->>'stop')::uuid
     OR prior.stop_version IS DISTINCT FROM (terms->>'version')::bigint
     OR prior.outing_id IS DISTINCT FROM (terms->>'outing')::uuid
     OR prior.checkpoint IS DISTINCT FROM (terms->>'checkpoint')::integer
     OR jsonb_typeof(terms->'people') IS DISTINCT FROM 'array'
    THEN RETURN '{"error":"review_selection_again"}'; END IF;
  SELECT array_agg(DISTINCT x::uuid ORDER BY x::uuid) INTO selected
    FROM jsonb_array_elements_text(terms->'people') x;
  IF NOT coalesce(actor=ANY(selected),false) OR cardinality(selected)>256
     OR cardinality(selected)<>jsonb_array_length(terms->'people') OR array_position(selected,NULL) IS NOT NULL
     OR prior.people=selected THEN RETURN '{"error":"invalid_party"}'; END IF;

  -- A retried command can read its exact successor. It must not recreate
  -- one that has since been withdrawn, retired, moved or deleted.
  IF prior.retired_by_request IS NOT NULL THEN
    IF prior.retired_by_request=link_key AND EXISTS (
      SELECT FROM public.roam_trip_links next_link WHERE next_link.id=link_key AND next_link.booker=actor
        AND next_link.stop_id=prior.stop_id AND next_link.stop_version=prior.stop_version
        AND next_link.outing_id=prior.outing_id AND next_link.checkpoint=prior.checkpoint AND next_link.people=selected
    ) THEN RETURN public.roam_trip_action(actor,link_key,'read','{}'); END IF;
    RETURN '{"error":"review_selection_again"}';
  END IF;
  IF NOT public.roam_trip_scope(prior) OR NOT EXISTS (
    SELECT FROM public.roam_occurrences WHERE id=prior.outing_id AND checkpoint=prior.checkpoint
      AND active AND published AND admissions_open AND clock_timestamp()<least(request_until,meet_until,ends_at)
  ) THEN RETURN '{"error":"review_selection_again"}'; END IF;

  -- Mixed registration takes the same job lock. Never detach an operation
  -- that can carry a reviewed fare, a payment decision or partner receipts.
  FOR job IN SELECT operation,state FROM public.roam_core_jobs WHERE link=prior.id FOR UPDATE NOWAIT LOOP
    IF job.state='submitted' THEN RETURN '{"error":"review_selection_again"}'; END IF;
    IF to_regclass('public.trail_mixed_recoveries') IS NOT NULL THEN
      IF EXISTS (SELECT FROM public.trail_mixed_recoveries WHERE roam=job.operation) THEN
        RETURN '{"error":"review_selection_again"}';
      END IF;
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM public.roam_coord_operations WHERE link=prior.id AND state='submitted')
     OR EXISTS (SELECT FROM public.roam_parties WHERE request_id=prior.id AND outing_id=prior.outing_id)
     OR EXISTS (SELECT FROM public.roam_admission_receipts WHERE outing_id=prior.outing_id AND actor_id=actor AND action_key=prior.id)
     OR EXISTS (SELECT FROM public.roam_trip_links WHERE id=link_key)
    THEN RETURN '{"error":"review_selection_again"}'; END IF;

  -- Link lock is held across the fence and the new owner's eligibility
  -- check. Roll back both writes even when the owner returns a JSON refusal.
  IF public.roam_coordinate(actor,prior.id,'undelegate','{}') IS DISTINCT FROM '{"delegated":false}'::jsonb
    THEN RAISE SQLSTATE 'R4346'; END IF;
  UPDATE public.roam_trip_links SET retired_by_request=link_key WHERE id=prior.id;
  answer:=public.roam_trip_action(actor,link_key,'propose',terms-'previous');
  IF answer?'error' OR answer->>'id' IS DISTINCT FROM link_key::text
     OR answer->>'consentCount' IS DISTINCT FROM '0' OR answer->>'receipt' IS NOT NULL
     OR NOT EXISTS (
       SELECT FROM public.roam_occurrences WHERE id=prior.outing_id AND checkpoint=prior.checkpoint
         AND active AND published AND admissions_open AND clock_timestamp()<least(request_until,meet_until,ends_at)
     )
    THEN RAISE SQLSTATE 'R4346'; END IF;
  RETURN answer;
EXCEPTION WHEN SQLSTATE 'R4346' OR lock_not_available OR unique_violation THEN
  RETURN '{"error":"review_selection_again"}';
END $$;
REVOKE ALL ON FUNCTION public.roam_replace_trip_draft(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_replace_trip_draft(uuid,uuid,jsonb) TO service_role;
COMMIT;
