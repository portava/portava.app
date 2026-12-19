BEGIN;
-- One dated stop can contain independent activities. Retire only unsubmitted
-- competing reviews with a shared traveler and overlapping service time.
-- Keep the original stop, membership decisions, native operation and receipt.
-- A new link gets a new scope digest. Replaying an old request cannot grant
-- consent after an ancestor release, even with identical meeting details.
LOCK TABLE public.roam_occurrences, public.roam_parties, public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
-- The admission owner writes the release and retires competing grants in
-- the same transaction. A racing submit holds the link lock and either sees
-- the prior party conflict or the retired link. A replay performs no write.
CREATE FUNCTION public.roam_retire_competing_reviews(released uuid, outing uuid, booker_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE source_stop uuid;
BEGIN
 SELECT stop_id INTO source_stop FROM public.roam_trip_links
   WHERE id=$1 AND outing_id=$2 AND booker=$3 AND receipt IS NOT NULL;
 IF source_stop IS NULL THEN RETURN; END IF;
 -- Lock before taking the UPDATE snapshot. Otherwise a competing proposal
 -- can appear between the last row inspected and the cancellation commit.
 -- Initial backfill already owns all three tables. Do not accumulate
 -- per-stop locks for the full historical catalog during migration.
 IF pg_trigger_depth()>0 THEN
   PERFORM pg_advisory_xact_lock(hashtextextended(source_stop::text,4330));
 END IF;
 UPDATE public.roam_trip_links candidate SET retired_by_request=prior.id
   FROM public.roam_trip_links prior JOIN public.roam_occurrences original ON original.id=prior.outing_id,
        public.roam_occurrences alternate
  WHERE prior.id=$1 AND prior.outing_id=$2 AND prior.booker=$3 AND prior.receipt IS NOT NULL
    AND candidate.stop_id=prior.stop_id AND candidate.id<>prior.id AND candidate.people && prior.people
    AND candidate.receipt IS NULL AND candidate.retired_by_request IS NULL
    AND alternate.id=candidate.outing_id AND alternate.starts_at<original.ends_at AND original.starts_at<alternate.ends_at;
END $$;
REVOKE ALL ON FUNCTION public.roam_retire_competing_reviews(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

-- A closed receipt is still readable, but cannot acquire new grants.
-- Reuse the owner's expiry and party state after taking the occurrence lock.
CREATE OR REPLACE FUNCTION public.roam_review_open(l public.roam_trip_links, o public.roam_occurrences)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT l.receipt IS NULL OR EXISTS (
   SELECT FROM public.roam_parties p
   WHERE p.outing_id=o.id AND p.booker_id=l.booker AND p.request_id=l.id
     AND public.roam_party_view(p,o,clock_timestamp())->>'state'
       IN ('pending','approved','reconfirm','checked_in','waitlisted','held'))
$$;
REVOKE ALL ON FUNCTION public.roam_review_open(public.roam_trip_links,public.roam_occurrences) FROM PUBLIC,anon,authenticated,service_role;

DO $coordinator$
DECLARE
  owner_oid oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
  body text:=pg_get_functiondef(owner_oid);
  anchor text:='reviewed:=jsonb_build_object(';
  protection text:=$guard$IF op IN ('proposal','delegate','reserve') AND NOT public.roam_review_open(l,o) THEN
  RETURN '{"error":"review_selection_again"}';
 END IF;
 $guard$;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid)
       IS DISTINCT FROM '06971ea894c434ae6991b7971012656b61e6203feb2622dc1f991b750f0eb253'
     OR length(body)-length(replace(body,anchor,''))<>length(anchor) THEN
    RAISE EXCEPTION '4330 requires the verified 4323 coordinator';
  END IF;
  EXECUTE replace(body,anchor,protection||anchor);
END $coordinator$;

DO $install$
DECLARE
  scope_def text:=pg_get_functiondef('public.roam_trip_scope(public.roam_trip_links)'::regprocedure);
  panel_def text:=pg_get_functiondef('public.roam_trip_panel(uuid,uuid)'::regprocedure);
  action_def text:=pg_get_functiondef('public.roam_trip_action(uuid,uuid,text,jsonb)'::regprocedure);
  insert_anchor text:='INSERT INTO public.roam_trip_links(id,stop_id,stop_version,outing_id,checkpoint,booker,people)';
  consent_anchor text:=$old$IF op='consent' THEN$old$;
  scope_anchor text:='AND s.id=link.stop_id';
  panel_anchor text:=$old$ARRAY[actor],'{}',NULL)::public.roam_trip_links$old$;
BEGIN
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.roam_trip_links'::regclass
             AND attname='retired_by_request' AND NOT attisdropped) THEN
    -- Reapply after a writer rollback. Never remove the read protection.
    IF position('link.retired_by_request IS NULL' in scope_def)=0
       OR position('hashtextextended(l.stop_id::text,4330)' in action_def)=0
       OR to_regclass('public.roam_current_trip_review') IS NULL THEN
      RAISE EXCEPTION '4330 incomplete retained review protection';
    END IF;
    IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
    THEN RAISE EXCEPTION '4330 keep the owner paused during reapplication'; END IF;
    RETURN;
  END IF;
  IF length(scope_def)-length(replace(scope_def,scope_anchor,''))<>length(scope_anchor)
     OR length(action_def)-length(replace(action_def,consent_anchor,''))<>length(consent_anchor)
     OR length(action_def)-length(replace(action_def,insert_anchor,''))<>length(insert_anchor)
     OR length(panel_def)-length(replace(panel_def,panel_anchor,''))<>length(panel_anchor) THEN
    RAISE EXCEPTION '4330 unexpected Trips review owner';
  END IF;
  ALTER TABLE public.roam_trip_links
    ADD COLUMN retired_by_request uuid CHECK (retired_by_request IS NULL OR (receipt IS NULL AND retired_by_request<>id)),
    DROP CONSTRAINT roam_trip_links_stop_id_stop_version_outing_id_booker_check_key;
  CREATE UNIQUE INDEX roam_current_trip_review ON public.roam_trip_links(stop_id,stop_version,outing_id,booker,checkpoint)
    WHERE retired_by_request IS NULL;
  -- Check the existing scope first. Refuse a review racing release rather
  -- than silently ordering its old proposal after a completed withdrawal.
  action_def:=replace(action_def,consent_anchor,consent_anchor||$filter$
  IF NOT public.roam_review_open(l,o) THEN RETURN '{"error":"review_selection_again"}'; END IF;$filter$);
  EXECUTE replace(action_def,insert_anchor,$review$IF NOT pg_try_advisory_xact_lock_shared(hashtextextended(l.stop_id::text,4330)) THEN
   RETURN '{"error":"review_selection_again"}';
  END IF;
  $review$||insert_anchor);
  EXECUTE replace(scope_def,scope_anchor,'AND link.retired_by_request IS NULL '||scope_anchor);
  EXECUTE replace(panel_def,panel_anchor,$new$ARRAY[actor],'{}',NULL,NULL)::public.roam_trip_links$new$);
-- Earlier approvals have no issue time. If the prior request has closed,
-- their order cannot be proved. Require a fresh review, only at first
-- installation. Never modify a submitted sibling or reattach old authority.
 PERFORM public.roam_retire_competing_reviews(p.request_id,p.outing_id,p.booker_id)
 FROM public.roam_parties p JOIN public.roam_occurrences o ON o.id=p.outing_id
 JOIN public.roam_trip_links l ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
 WHERE (p.state IN ('withdrawn','closed') OR (p.state='checked_in' AND NOT o.active))
   AND EXISTS (SELECT FROM public.roam_trip_links c WHERE c.stop_id=l.stop_id
       AND c.retired_by_request IS NULL AND c.receipt IS NULL AND c.people && l.people)
 ORDER BY p.request_id;
END $install$;

CREATE FUNCTION public.roam_release_review_authority() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_TABLE_NAME='roam_parties' THEN
   PERFORM public.roam_retire_competing_reviews(OLD.request_id,OLD.outing_id,OLD.booker_id);
 ELSE
   -- Ending an outing preserves the checked-in record for the recap.
   PERFORM public.roam_retire_competing_reviews(p.request_id,p.outing_id,p.booker_id)
     FROM public.roam_parties p WHERE p.outing_id=OLD.id AND p.state='checked_in';
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.roam_release_review_authority() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER roam_retire_alternates AFTER UPDATE OF state ON public.roam_parties
 FOR EACH ROW WHEN (NEW.state IN ('withdrawn','closed') AND OLD.state NOT IN ('withdrawn','closed'))
 EXECUTE FUNCTION public.roam_release_review_authority();
CREATE TRIGGER roam_retire_arrived_alternates AFTER UPDATE OF active ON public.roam_occurrences
 FOR EACH ROW WHEN (OLD.active AND NOT NEW.active) EXECUTE FUNCTION public.roam_release_review_authority();
COMMIT;
