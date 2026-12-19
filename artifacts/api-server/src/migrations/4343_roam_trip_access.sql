BEGIN;
-- Keep Trips as the owner of membership. A retained record permits history,
-- not a new live party or a new trip audience. No new grants on Trips data.
LOCK TABLE public.trip_members, public.roam_trip_links IN SHARE ROW EXCLUSIVE MODE;
DO $install$
DECLARE
  change record;
  body text;
  anchor text:=$old$IF op='proposal' THEN$old$;
  owner_oid oid:='public.roam_coordinate(uuid,uuid,text,jsonb)'::regprocedure;
BEGIN
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
      WHERE oid='public.trip_reservation_participant(uuid,uuid)'::regprocedure)
     IS DISTINCT FROM '1a42bb5317901b98779d68b21c0dfff909773bb752862885555a07d3efd1528d'
    THEN RAISE EXCEPTION '4343 requires Trips participant verification from 4304'; END IF;

  -- 4330 alone and 4330 plus the mixed dispatch owner have the same review boundary.
  body:=pg_get_functiondef(owner_oid);
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=owner_oid AND prosecdef)
     NOT IN ('16c2d8eb8ed7586c3673ea7845f0fb9061fe2e79dfed2f93da5e2447739a99bf',
             '401ab5da1d7cd4a25397719bc8c5f7ba3bea56935fa2b21af268e6e3c13159a6')
    OR length(body)-length(replace(body,anchor,''))<>length(anchor)
    THEN RAISE EXCEPTION '4343 unexpected Roam coordinator'; END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.roam_trip_links'::regclass
             AND attname='roster_revision' AND NOT attisdropped) THEN
    IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
       OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_members'::regclass
                      AND tgname='roam_revoke_member' AND tgenabled='O')
       OR position('trip_reservation_participant' in pg_get_functiondef('public.roam_trip_scope(public.roam_trip_links)'::regprocedure))=0
      THEN RAISE EXCEPTION '4343 incomplete protection or unpaused owner'; END IF;
  ELSE
    ALTER TABLE public.roam_trip_links ADD COLUMN roster_revision uuid;
    -- Preserve visibility, stop version, location, party, expiry and other
    -- independent checks in the installed owners. Fail on an ambiguous anchor.
    FOR change IN SELECT * FROM (VALUES
      -- Wait for the actual seat row before sampling time and authority.
      -- A Trips action locks its link before the outing, so never wait in
      -- the reverse order here. A concurrent change requires a fresh review.
      ('roam_admission_command(uuid,uuid,uuid,jsonb)','t := clock_timestamp();',
       $a$IF op IN ('approve','offer','take_offer','resize','accept_move','checkin') THEN
    PERFORM 1 FROM public.roam_parties p
      WHERE p.outing_id=p_outing AND p.booker_id=subject FOR UPDATE;
    BEGIN
      PERFORM 1 FROM public.roam_parties p JOIN public.roam_trip_links l
        ON l.id=p.request_id AND l.outing_id=p.outing_id AND l.booker=p.booker_id
        WHERE p.outing_id=p_outing AND p.booker_id=subject FOR SHARE OF l NOWAIT;
    EXCEPTION WHEN lock_not_available THEN RETURN '{"error":"party_review_required"}';
    END;
  END IF;
  t := clock_timestamp();$a$),
      ('roam_trip_scope(public.roam_trip_links)',
       $a$(person<>t.owner_id AND NOT EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=person AND m.status='accepted'))$a$,
       'NOT public.trip_reservation_participant(person,t.id)'),
      ('roam_trip_panel(uuid,uuid)','ARRAY[actor],''{}'',NULL,NULL)::public.roam_trip_links',
       'ARRAY[actor],''{}'',NULL,NULL,NULL)::public.roam_trip_links'),
      ('roam_trip_panel(uuid,uuid)',
       $a$(owner_id=actor OR EXISTS(SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=actor AND m.status='accepted'))$a$,
       'public.trip_reservation_participant(actor,t.id)'),
      ('roam_watch_trips(uuid)',
       $a$(owner_id=actor OR EXISTS(SELECT FROM public.trip_members WHERE trip_id=t.id AND user_id=actor AND status='accepted'))$a$,
       'public.trip_reservation_participant(actor,t.id)'),
      ('roam_watch_trip_choice(uuid,text,text,text,uuid)',
       $a$(owner_id=actor OR EXISTS(SELECT FROM public.trip_members WHERE trip_id=t.id AND user_id=actor AND status='accepted'))$a$,
       'public.trip_reservation_participant(actor,t.id)'),
      ('roam_activity_rows(uuid,text,integer,uuid[])',
       $a$(t.owner_id=actor OR EXISTS(
           SELECT FROM public.trip_members m WHERE m.trip_id=t.id AND m.user_id=actor AND m.status='accepted'))$a$,
       'public.trip_reservation_participant(actor,t.id)'),
      -- These two set reads are invoker rights. Keep them bounded to
      -- membership joins, without granting access to the private predicate.
      ('roam_viewer_trips(uuid)', $a$AND role IN('owner','co_host','member','viewer')$a$,
       $a$AND role IN('owner','co_host','member','viewer') AND permissions->>'access' IS DISTINCT FROM 'retained_record_only'$a$),
      ('roam_people_peers(uuid)', $a$a.status='accepted' AND p.status='accepted'),$a$,
       $a$a.status='accepted' AND p.status='accepted' AND a.role IN('owner','co_host','member','viewer')
           AND p.role IN('owner','co_host','member','viewer')
           AND a.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
           AND p.permissions->>'access' IS DISTINCT FROM 'retained_record_only'),$a$)
    ) AS edits(signature,prior,replacement) LOOP
      body:=pg_get_functiondef(('public.'||change.signature)::regprocedure);
      IF length(body)-length(replace(body,change.prior,''))<>length(change.prior)
        THEN RAISE EXCEPTION '4343 unexpected %',change.signature; END IF;
      EXECUTE replace(body,change.prior,change.replacement);
    END LOOP;
  END IF;
  -- An unchanged link keeps its digest. A restored member must consent
  -- again and the booker must see a fresh scope before delegating.
  EXECUTE replace(pg_get_functiondef(owner_oid),anchor,$new$IF l.roster_revision IS NOT NULL THEN
  scope_review:=encode(sha256(convert_to(scope_review||l.roster_revision::text,'UTF8')),'hex');
 END IF;
 $new$||anchor);
END $install$;

CREATE OR REPLACE FUNCTION public.roam_forget_member_consent(target uuid,person uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE item record;
BEGIN
  -- Use the same link lock and undelegation as the booking owner. Never
  -- synthesize a withdrawal, remove a seat or overwrite a native receipt.
  FOR item IN SELECT l.id,l.booker FROM public.trip_plan_items s
    JOIN public.roam_trip_links l ON l.stop_id=s.id
    JOIN public.roam_occurrences o ON o.id=l.outing_id
    WHERE s.trip_id=target AND person=ANY(l.people) AND l.retired_by_request IS NULL
      AND o.active AND o.ends_at>clock_timestamp() AND public.roam_review_open(l,o)
    ORDER BY l.id FOR UPDATE OF l
  LOOP
    UPDATE public.roam_trip_links SET consented=array_remove(consented,person),
      roster_revision=gen_random_uuid() WHERE id=item.id;
    PERFORM public.roam_coordinate(item.booker,item.id,'undelegate','{}');
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.roam_forget_member_consent(uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.roam_revoke_member() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='DELETE' OR (TG_OP='UPDATE' AND (OLD.trip_id,OLD.user_id) IS DISTINCT FROM (NEW.trip_id,NEW.user_id)) THEN
   PERFORM public.roam_forget_member_consent(OLD.trip_id,OLD.user_id);
 END IF;
 IF TG_OP<>'DELETE' AND NOT public.trip_reservation_participant(NEW.user_id,NEW.trip_id) THEN
   PERFORM public.roam_forget_member_consent(NEW.trip_id,NEW.user_id);
 END IF;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.roam_revoke_member() FROM PUBLIC,anon,authenticated,service_role;
CREATE OR REPLACE TRIGGER roam_revoke_member AFTER INSERT OR DELETE OR UPDATE OF trip_id,user_id,status,role,permissions
 ON public.trip_members FOR EACH ROW EXECUTE FUNCTION public.roam_revoke_member();

-- Apply to currently inaccessible parties too, including a missing member
-- row. Leave unaffected queued operations and completed history untouched.
SELECT public.roam_forget_member_consent(affected.trip_id,affected.person)
FROM (SELECT DISTINCT s.trip_id,person FROM public.roam_trip_links l
 JOIN public.trip_plan_items s ON s.id=l.stop_id JOIN public.roam_occurrences o ON o.id=l.outing_id
 CROSS JOIN LATERAL unnest(l.people) person
 WHERE l.retired_by_request IS NULL AND o.active AND o.ends_at>clock_timestamp()
   AND (person=ANY(l.consented) OR EXISTS(SELECT FROM public.roam_delegations WHERE link=l.id))
   AND NOT public.trip_reservation_participant(person,s.trip_id)) affected;
COMMIT;
