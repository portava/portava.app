BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES ('roam_public_live_plans_enabled',false) ON CONFLICT(flag) DO NOTHING;
ALTER TABLE public.roam_occurrences ALTER COLUMN moment_id DROP NOT NULL;
ALTER TABLE public.roam_occurrences ADD COLUMN source_post uuid,
 ADD COLUMN venue uuid, ADD COLUMN activity jsonb,
 ADD COLUMN zone text, ADD COLUMN published boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT roam_source_kind CHECK ((moment_id IS NOT NULL AND source_post IS NULL AND venue IS NULL AND NOT published)
 OR (moment_id IS NULL AND source_post IS NOT NULL AND venue IS NOT NULL AND activity IS NOT NULL AND zone IS NOT NULL));
CREATE INDEX roam_public_venue_dates ON public.roam_occurrences(venue,starts_at) WHERE published;
CREATE INDEX roam_public_host ON public.roam_occurrences(host_id,id) WHERE moment_id IS NULL;

-- Logical source IDs allow Media and Places to delete their own records. A missing source fails the live join.
-- Only original, unrestricted public roots can authorize public discovery.
-- The source title, media, coordinates and private Moment fields are never copied to cards.
CREATE FUNCTION public.roam_public_source(post_key uuid,place_key uuid,host_key uuid,viewer uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.posts s JOIN public.profiles h ON h.id=s.author_id
 JOIN public.places v ON v.id=place_key
 WHERE EXISTS (SELECT FROM public.feature_flags WHERE flag='roam_public_live_plans_enabled' AND enabled)
 AND s.location_privacy_mode='none'
 AND NOT EXISTS(SELECT FROM public.hidden_gems g WHERE g.canonical_place_id=place_key::text AND g.sensitivity_level IS DISTINCT FROM 'public')
 AND NOT EXISTS(SELECT FROM public.post_media pm WHERE pm.post_id=s.id AND pm.moderation_status IS DISTINCT FROM 'approved')
 AND s.id=post_key AND s.author_id=host_key AND s.canonical_place_id=place_key
 AND s.trip_id IS NULL AND s.post_reference_id IS NULL AND s.status='active' AND s.post_status='published'
 AND s.visibility='public' AND s.deleted_at IS NULL AND s.tombstoned_at IS NULL
 AND (s.publish_at IS NULL OR s.publish_at<=statement_timestamp()) AND NOT coalesce(s.sharing_disabled,true)
 AND s.geo_restriction IS NULL AND NOT coalesce(s.age_restriction_enabled,false)
 AND NOT coalesce(h.is_private,true) AND h.account_status='active'
 AND NOT EXISTS(SELECT FROM public.user_account_states WHERE user_id IN (host_key,viewer)
 AND state IN ('suspended','banned') AND (expires_at IS NULL OR expires_at>statement_timestamp()))
 AND NOT authz.is_blocked(host_key,viewer) AND v.status='active' AND v.merged_into_place_id IS NULL
 AND nullif(btrim(v.city),'') IS NOT NULL AND public.canonical_place_is_visible(v.id))
$$;

CREATE FUNCTION public.roam_can_view(o public.roam_occurrences,viewer uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN o.moment_id IS NOT NULL THEN public.roam_moment_access(o.moment_id,viewer,o.host_id)
 ELSE viewer=o.host_id OR (o.published AND public.roam_public_source(o.source_post,o.venue,o.host_id,viewer)) END
$$;

CREATE TABLE public.roam_reviewed_cards (
 token uuid PRIMARY KEY DEFAULT gen_random_uuid(), outing_id uuid NOT NULL REFERENCES public.roam_occurrences ON DELETE CASCADE,
 viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE, party integer NOT NULL CHECK(party>0),
 checkpoint integer NOT NULL, venue uuid NOT NULL, city text NOT NULL, expires_at timestamptz NOT NULL,
 lane text NOT NULL CHECK(lane IN ('city','trip','final','assisted')), grant_id uuid, used_key uuid
);
ALTER TABLE public.roam_reviewed_cards ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_reviewed_cards FROM PUBLIC,anon,authenticated,service_role;
CREATE INDEX roam_cards_expiry ON public.roam_reviewed_cards(expires_at);
CREATE INDEX roam_cards_used ON public.roam_reviewed_cards(outing_id,viewer,used_key) WHERE used_key IS NOT NULL;
CREATE INDEX roam_guest_memberships ON public.roam_parties(booker_id,outing_id);

CREATE FUNCTION public.roam_publish_plan(actor uuid, outing uuid, post_key uuid, place_key uuid, terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE o public.roam_occurrences;
BEGIN
 IF NOT public.roam_public_source(post_key,place_key,actor,actor) THEN RETURN '{"error":"not_found"}'; END IF;
 SELECT * INTO o FROM public.roam_occurrences WHERE id=outing;
 IF FOUND THEN
   IF o.host_id=actor AND o.source_post=post_key AND o.venue=place_key AND o.creation_terms=terms THEN RETURN jsonb_build_object('outingId',outing,'outcome','published'); END IF;
   RETURN '{"error":"identity_conflict"}';
 END IF;
 IF (terms->>'endsAt')::timestamptz<=clock_timestamp() OR NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=terms->>'zone')
   OR jsonb_array_length(terms->'cohosts')<>0 THEN RETURN '{"error":"invalid_public_terms"}'; END IF;
 INSERT INTO public.roam_occurrences(id,host_id,cohosts,creation_terms,source_post,venue,activity,zone,published,
 allow_late,waitlist_enabled,hold_seconds,reconfirm_seconds,meeting,capacity,starts_at,ends_at,request_until,decision_until,meet_until)
 VALUES(outing,actor,'{}',terms,post_key,place_key,terms->'activity',terms->>'zone',true,
 (terms->>'allowLate')::boolean,(terms->>'waitlistEnabled')::boolean,(terms->>'holdSeconds')::int,(terms->>'reconfirmSeconds')::int,
 terms->>'meeting',(terms->>'capacity')::int,(terms->>'startsAt')::timestamptz,(terms->>'endsAt')::timestamptz,
 (terms->>'requestUntil')::timestamptz,(terms->>'decisionUntil')::timestamptz,(terms->>'meetUntil')::timestamptz)
 ON CONFLICT DO NOTHING;
 IF NOT FOUND AND NOT EXISTS(SELECT FROM public.roam_occurrences prior WHERE prior.id=outing AND prior.host_id=actor AND prior.source_post=post_key AND prior.venue=place_key AND prior.creation_terms=terms)
 THEN RETURN '{"error":"identity_conflict"}'; END IF;
 RETURN jsonb_build_object('outingId',outing,'outcome','published');
END $$;

CREATE FUNCTION public.roam_panel_window(o public.roam_occurrences,t timestamptz)
RETURNS TABLE(grant_id uuid,request_until timestamptz,meet_until timestamptz,remaining bigint)
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT NULL::uuid,o.request_until,o.meet_until,o.capacity-public.roam_seats_used(o.id,t)
$$;
CREATE FUNCTION public.roam_personal_window(o public.roam_occurrences,viewer uuid,request_key uuid)
RETURNS public.roam_occurrences LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$ SELECT o $$;
REVOKE ALL ON FUNCTION public.roam_panel_window(public.roam_occurrences,timestamptz),public.roam_personal_window(public.roam_occurrences,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;
CREATE FUNCTION public.roam_city_panel(actor uuid,city_key text,qty integer,place_key uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t timestamptz:=clock_timestamp(); cards jsonb;
BEGIN
 IF qty IS NULL OR qty<1 OR nullif(btrim(city_key),'') IS NULL THEN RETURN '{"error":"invalid_selection"}'; END IF;
 DELETE FROM public.roam_reviewed_cards WHERE token IN (SELECT token FROM public.roam_reviewed_cards WHERE expires_at<=t AND used_key IS NULL ORDER BY expires_at LIMIT 64 FOR UPDATE SKIP LOCKED);
 WITH eligible AS (
 SELECT o.id,o.checkpoint,o.venue,v.city,v.name,w.remaining,w.grant_id,o.starts_at,o.ends_at,o.meeting,w.meet_until,w.request_until,o.activity
 FROM public.roam_occurrences o JOIN public.places v ON v.id=o.venue
 CROSS JOIN LATERAL public.roam_panel_window(o,t) w
 WHERE lower(v.city)=lower(btrim(city_key)) AND (place_key IS NULL OR v.id=place_key) AND o.published AND public.roam_can_view(o,actor)
 AND o.host_id<>actor AND o.started AND o.active AND o.admissions_open AND o.allow_late
 AND o.starts_at<=t AND t<least(w.request_until,w.meet_until,o.ends_at)
 AND qty<=w.remaining
 AND NOT EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor AND
 (p.state IN ('approved','checked_in') OR (p.state IN ('pending','held','reconfirm','waitlisted') AND p.deadline>t)))
 ORDER BY o.id LIMIT 2
 ), issued AS (
 INSERT INTO public.roam_reviewed_cards(outing_id,viewer,party,checkpoint,venue,city,expires_at,lane,grant_id)
 SELECT id,actor,qty,checkpoint,venue,city,least(request_until,meet_until),CASE WHEN grant_id IS NULL THEN 'city' ELSE 'final' END,grant_id FROM eligible
 RETURNING token,outing_id)
 SELECT coalesce(jsonb_agg(jsonb_build_object('id',e.id,'card',i.token,'party',qty,'checkpoint',e.checkpoint,'meeting',e.meeting,
 'meetUntil',e.meet_until,'requestUntil',e.request_until,'venue',e.venue,'place',e.name,'city',e.city,'remaining',e.remaining,'startsAt',e.starts_at,'endsAt',e.ends_at,'activity',e.activity) ORDER BY e.id),'[]')
 INTO cards FROM eligible e JOIN issued i ON i.outing_id=e.id;
 RETURN jsonb_build_object('cards',cards);
END $$;

CREATE FUNCTION public.roam_consume_review(o public.roam_occurrences,actor uuid,cmd jsonb,action_key uuid,t timestamptz) RETURNS boolean
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 UPDATE public.roam_reviewed_cards c SET used_key=action_key FROM public.places v WHERE c.token=(cmd->>'card')::uuid
 AND c.outing_id=o.id AND c.viewer=actor AND c.party=(cmd->>'party')::int AND c.checkpoint=o.checkpoint
 AND c.venue=o.venue AND v.id=o.venue AND c.city=v.city AND c.expires_at>t AND c.used_key IS NULL
 AND (c.lane IN ('trip','assisted') OR (c.lane IN ('city','final') AND o.started AND o.starts_at<=t));
 RETURN FOUND;
END $$;
CREATE OR REPLACE FUNCTION public.roam_moment_outings(p_moment uuid,p_actor uuid,p_only uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t timestamptz := statement_timestamp(); result jsonb; eligible jsonb;
BEGIN
  IF NOT (public.roam_moment_access(p_moment,p_actor,p_actor) OR (p_moment IS NULL AND p_only IS NOT NULL AND EXISTS(
    SELECT FROM public.roam_occurrences o WHERE o.id=p_only AND o.moment_id IS NULL AND public.roam_can_view(o,p_actor)))) THEN RETURN '{"error":"not_found"}'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'meeting',o.meeting,'startsAt',o.starts_at,'endsAt',o.ends_at,
    'checkpoint',o.checkpoint,'capacity',o.capacity,'remaining',CASE WHEN o.active AND t<o.ends_at THEN o.capacity-public.roam_seats_used(o.id,t) ELSE 0 END,
    'approvers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'handle',p.handle,'role',
      CASE WHEN p.id=o.host_id THEN 'host' ELSE 'cohost' END) ORDER BY (p.id=o.host_id) DESC,p.id),'[]'::jsonb)
      FROM public.profiles p WHERE (p.id=o.host_id OR p.id=ANY(o.cohosts)) AND public.roam_can_view(o,p.id)
      AND NOT authz.is_blocked(p_actor,p.id)),
    'published',o.published,'hostId',o.host_id,'cohosts',CASE WHEN p_actor=o.host_id THEN o.cohosts END,'holdSeconds',o.hold_seconds,'reconfirmSeconds',o.reconfirm_seconds,'myRole',CASE WHEN p_actor=o.host_id THEN 'host' WHEN p_actor=ANY(o.cohosts) THEN 'cohost' ELSE 'guest' END,
    'host',p_actor=o.host_id OR p_actor=ANY(o.cohosts),'active',o.active AND t<o.ends_at,'open',o.admissions_open,
    'started',o.started AND t>=o.starts_at,'allowLate',o.allow_late,'waitlistEnabled',o.waitlist_enabled,
    'canRequest',o.active AND o.admissions_open AND (NOT o.started OR t<o.starts_at OR o.allow_late) AND t<least(o.ends_at,o.request_until,o.meet_until),
    'requestUntil',o.request_until,'decisionUntil',o.decision_until,'meetUntil',o.meet_until,
    'mine',CASE WHEN mine.booker_id IS NOT NULL THEN public.roam_party_view(mine,o,t) END,
    'queue',CASE WHEN p_actor=o.host_id OR p_actor=ANY(o.cohosts) THEN (
      SELECT coalesce(jsonb_agg(public.roam_party_view(q,o,t) || jsonb_build_object('bookerId',q.booker_id,'bookerHandle',profiles.handle)
        ORDER BY q.booker_id),'[]'::jsonb) FROM public.roam_parties q JOIN public.profiles ON profiles.id=q.booker_id WHERE q.outing_id=o.id AND q.state IN ('pending','waitlisted')
        AND o.active AND t<least(q.deadline,o.ends_at) AND public.roam_can_view(o,q.booker_id)
        AND NOT authz.is_blocked(p_actor,q.booker_id)) END) ORDER BY o.starts_at,o.id),'[]'::jsonb)
    INTO result FROM public.roam_occurrences raw CROSS JOIN LATERAL public.roam_personal_window(raw,p_actor,NULL) o LEFT JOIN public.roam_parties mine ON mine.outing_id=o.id AND mine.booker_id=p_actor
    WHERE o.moment_id IS NOT DISTINCT FROM p_moment AND (p_only IS NULL OR o.id=p_only) AND public.roam_can_view(o,p_actor);
  IF p_only IS NULL AND EXISTS (SELECT FROM public.shared_moment_memberships WHERE moment_id=p_moment AND user_id=p_actor AND role IN ('owner','manager') AND status='accepted') THEN
    SELECT jsonb_agg(jsonb_build_object('id',p.id,'handle',p.handle) ORDER BY p.handle,p.id) INTO eligible
      FROM public.shared_moment_memberships m JOIN public.profiles p ON p.id=m.user_id
      WHERE m.moment_id=p_moment AND m.status='accepted' AND m.user_id<>p_actor AND public.roam_moment_access(p_moment,m.user_id,p_actor);
  END IF;
  RETURN jsonb_build_object('outings',result,'eligibleCohosts',coalesce(eligible,'[]'::jsonb));
END $$;

CREATE OR REPLACE FUNCTION public.roam_command_access(o public.roam_occurrences,p_actor uuid,op text,subject uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE host_action boolean := op IN ('approve','offer');
        root_action boolean := op IN ('pause','open','end','move','unpublish','revoke_cohost','start','enable_waitlist','disable_waitlist');
BEGIN
  IF host_action OR root_action THEN
    IF (op='revoke_cohost' AND p_actor<>o.host_id) OR NOT (p_actor=o.host_id OR p_actor=ANY(o.cohosts)) THEN RETURN '{"error":"forbidden"}'; END IF;
  ELSIF op NOT IN ('request','waitlist','resize','accept_move','take_offer','withdraw','checkin') OR subject<>p_actor THEN
    RETURN '{"error":"forbidden"}';
  END IF;
  IF host_action AND (NOT public.roam_can_view(o,subject) OR authz.is_blocked(p_actor,subject))
    THEN RETURN '{"error":"not_found"}'; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.roam_read_admission(p_outing uuid,p_actor uuid,p_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE o public.roam_occurrences; receipt public.roam_admission_receipts; denial jsonb;
BEGIN
  SELECT * INTO o FROM public.roam_occurrences WHERE id=p_outing;
  IF NOT FOUND OR NOT public.roam_can_view(o,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;
  IF p_key IS NULL THEN
    RETURN (public.roam_moment_outings(o.moment_id,p_actor,p_outing)->'outings')->0;
  END IF;
  SELECT * INTO receipt FROM public.roam_admission_receipts WHERE outing_id=p_outing AND actor_id=p_actor AND action_key=p_key;
  IF NOT FOUND THEN RETURN '{"receipt":null}'; END IF;
  denial := public.roam_command_access(o,p_actor,receipt.command->>'action',coalesce((receipt.command->>'bookerId')::uuid,p_actor));
  IF denial IS NOT NULL THEN RETURN denial; END IF;
  RETURN jsonb_build_object('receipt',receipt.outcome);
END $$;

CREATE FUNCTION public.roam_transition_guard(o public.roam_occurrences,op text,subject uuid,cmd jsonb,action_key uuid) RETURNS jsonb
LANGUAGE sql SET search_path=pg_catalog,public AS $$ SELECT NULL::jsonb $$;
REVOKE ALL ON FUNCTION public.roam_transition_guard(public.roam_occurrences,text,uuid,jsonb,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.roam_admission_command(p_outing uuid,p_actor uuid,p_key uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  o public.roam_occurrences; entry public.roam_parties; receipt public.roam_admission_receipts;
  op text := p_command->>'action'; subject uuid := coalesce((p_command->>'bookerId')::uuid,p_actor);
  rev integer := (p_command->>'checkpoint')::integer; qty integer := (p_command->>'party')::integer;
  req uuid := (p_command->>'requestId')::uuid; t timestamptz; due timestamptz; newmeet timestamptz;
  joining_open boolean; denial jsonb; root_action boolean; guest_free bigint; answer text; result jsonb;
BEGIN
  SELECT * INTO o FROM public.roam_occurrences WHERE id=p_outing FOR UPDATE;
  IF NOT FOUND OR NOT public.roam_can_view(o,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;
  IF op IN ('request','waitlist','approve','offer','take_offer','resize','checkin','accept_move') THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(subject::text,4059)); END IF;
  t := clock_timestamp();
  joining_open := o.admissions_open AND (NOT o.started OR t<o.starts_at OR o.allow_late);
  root_action := op IN ('pause','open','end','move','unpublish','revoke_cohost','start','enable_waitlist','disable_waitlist');
  denial := public.roam_command_access(o,p_actor,op,subject);
  IF denial IS NOT NULL THEN RETURN denial; END IF;
  SELECT * INTO receipt FROM public.roam_admission_receipts WHERE outing_id=p_outing AND actor_id=p_actor AND action_key=p_key;
  IF FOUND THEN
    IF receipt.command<>p_command THEN RETURN '{"error":"key_conflict"}'; END IF;
    RETURN receipt.outcome;
  END IF;
  denial:=public.roam_transition_guard(o,op,subject,p_command,p_key);
  IF denial IS NOT NULL THEN RETURN denial; END IF;
  IF o.moment_id IS NULL AND op IN ('request','waitlist') AND NOT public.roam_consume_review(o,p_actor,p_command,p_key,t) THEN
    RETURN '{"error":"review_selection_again"}'; END IF;
  IF NOT root_action THEN o:=public.roam_personal_window(o,subject,CASE WHEN op IN ('request','waitlist') THEN p_key ELSE NULL END); END IF;
  SELECT * INTO entry FROM public.roam_parties WHERE outing_id=p_outing AND booker_id=subject;
  due := least(o.decision_until,o.meet_until,o.ends_at);
  guest_free := o.capacity-public.roam_seats_used(p_outing,t);
  IF NOT o.active OR t>=o.ends_at THEN answer:='ended';
  ELSIF NOT root_action AND (subject=o.host_id OR subject=ANY(o.cohosts)) THEN answer:='hosting';
  ELSIF op='withdraw' THEN
    IF entry.request_id IS DISTINCT FROM req THEN answer:='request_changed';
    ELSIF entry.state IN ('withdrawn','closed') OR (entry.state NOT IN ('approved','checked_in') AND entry.deadline<=t) THEN answer:='no_active_request';
    ELSE UPDATE public.roam_parties SET state='withdrawn' WHERE outing_id=p_outing AND booker_id=subject; answer:='withdrawn'; END IF;
  ELSIF rev IS DISTINCT FROM o.checkpoint THEN answer:='refresh_checkpoint';
  ELSIF root_action THEN
    IF op='unpublish' THEN
      IF o.moment_id IS NOT NULL OR p_actor<>o.host_id THEN RETURN '{"error":"forbidden"}'; END IF;
      IF EXISTS(SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND
        (p.state IN ('approved','checked_in') OR (p.state IN ('held','pending','waitlisted','reconfirm') AND p.deadline>t))) THEN answer:='active_parties';
      ELSE UPDATE public.roam_occurrences SET published=false WHERE id=o.id;
      answer:='unpublished'; END IF;
    ELSIF op='move' THEN
      newmeet:=(p_command->>'meetUntil')::timestamptz;
      IF newmeet<=t OR newmeet>o.ends_at THEN answer:='invalid_meeting_time';
      ELSE
        UPDATE public.roam_occurrences SET meeting=p_command->>'meeting', meet_until=newmeet, checkpoint=checkpoint+1 WHERE id=p_outing;
        UPDATE public.roam_parties SET state=CASE WHEN state='approved' THEN 'reconfirm' ELSE state END,
          deadline=CASE WHEN state='approved' THEN least(t+make_interval(secs=>o.reconfirm_seconds),newmeet) ELSE least(deadline,newmeet) END
          WHERE outing_id=p_outing AND state IN ('pending','approved','held','reconfirm','waitlisted');
        answer:='moved';
      END IF;
    ELSIF op='end' THEN
      UPDATE public.roam_occurrences SET active=false WHERE id=p_outing;
      UPDATE public.roam_parties SET state='closed' WHERE outing_id=p_outing AND state IN ('pending','approved','waitlisted','held','reconfirm');
      answer:='ended';
    ELSIF op='start' THEN
      IF t<o.starts_at OR o.started THEN answer:='unavailable';
      ELSE UPDATE public.roam_occurrences SET started=true WHERE id=p_outing; answer:='started'; END IF;
    ELSIF op IN ('enable_waitlist','disable_waitlist') THEN
      UPDATE public.roam_occurrences SET waitlist_enabled=(op='enable_waitlist') WHERE id=p_outing;
      answer:=CASE WHEN op='enable_waitlist' THEN 'waitlist_enabled' ELSE 'waitlist_disabled' END;
    ELSIF op='revoke_cohost' THEN
      UPDATE public.roam_occurrences SET cohosts=array_remove(cohosts,(p_command->>'cohostId')::uuid) WHERE id=p_outing;
      answer:='cohost_removed';
    ELSE UPDATE public.roam_occurrences SET admissions_open=(op='open') WHERE id=p_outing; answer:=CASE WHEN op='open' THEN 'open' ELSE 'paused' END; END IF;
  ELSIF op IN ('request','waitlist') THEN
    IF entry.state IN ('approved','checked_in') OR (entry.state IN ('pending','waitlisted','held','reconfirm') AND t<entry.deadline) THEN
      answer:=CASE WHEN entry.checkpoint<>rev THEN 'refresh_checkpoint' WHEN entry.party<>qty THEN 'party_mismatch' ELSE entry.state END;
    ELSIF NOT joining_open OR t>=least(o.request_until,o.meet_until) THEN answer:='joining_closed';
    ELSIF qty IS NULL OR qty<1 OR qty>o.capacity THEN answer:='party_unavailable';
    ELSIF qty>guest_free AND NOT o.waitlist_enabled THEN answer:='full';
    ELSIF op='request' AND qty>guest_free THEN answer:='waitlist';
    ELSIF op='waitlist' AND qty<=guest_free THEN answer:='request';
    ELSE
      answer:=CASE WHEN op='request' THEN 'pending' ELSE 'waitlisted' END;
      INSERT INTO public.roam_parties VALUES (p_outing,subject,p_key,qty,answer,rev,due)
      ON CONFLICT(outing_id,booker_id) DO UPDATE SET request_id=excluded.request_id, party=excluded.party,
        state=excluded.state, checkpoint=excluded.checkpoint,deadline=excluded.deadline;
    END IF;
  ELSIF entry.request_id IS NULL OR entry.request_id IS DISTINCT FROM req THEN answer:='request_changed';
  ELSIF op='accept_move' THEN
    IF entry.state NOT IN ('pending','waitlisted','held','reconfirm') OR t>=entry.deadline THEN answer:='no_active_change';
    ELSIF entry.checkpoint=rev THEN answer:='already_current';
    ELSE
      UPDATE public.roam_parties SET checkpoint=rev,state=CASE WHEN state='reconfirm' THEN 'approved' ELSE state END
        WHERE outing_id=p_outing AND booker_id=subject RETURNING state INTO answer;
    END IF;
  ELSIF entry.checkpoint<>rev THEN answer:='traveler_must_confirm_change';
  ELSIF op='checkin' THEN
    IF entry.state='checked_in' THEN answer:='checked_in';
    ELSIF NOT o.started OR t<o.starts_at OR t>=o.meet_until OR entry.state<>'approved' THEN answer:='unavailable';
    ELSE UPDATE public.roam_parties SET state='checked_in' WHERE outing_id=p_outing AND booker_id=subject; answer:='checked_in'; END IF;
  ELSIF op='resize' THEN
    IF entry.state<>'pending' OR t>=entry.deadline THEN answer:='no_pending_request';
    ELSIF entry.party IS DISTINCT FROM (p_command->>'expectedParty')::int THEN answer:='party_mismatch';
    ELSIF NOT joining_open OR t>=least(o.request_until,due,entry.deadline) THEN answer:='joining_closed';
    ELSIF qty IS NULL OR qty<1 OR qty>o.capacity THEN answer:='party_unavailable';
    ELSIF qty>guest_free THEN answer:='full';
    ELSE UPDATE public.roam_parties SET party=qty WHERE outing_id=p_outing AND booker_id=subject; answer:='pending'; END IF;
  ELSIF NOT joining_open OR t>=least(due,entry.deadline) THEN answer:='approval_closed';
  ELSIF entry.party IS DISTINCT FROM qty THEN answer:='party_mismatch';
  ELSIF (op='approve' AND entry.state<>'pending') OR (op='offer' AND entry.state<>'waitlisted') OR
        (op='take_offer' AND entry.state<>'held') THEN answer:='unavailable';
  ELSIF op<>'take_offer' AND entry.party>guest_free THEN answer:='full';
  ELSE
    answer:=CASE WHEN op='offer' THEN 'held' ELSE 'approved' END;
    UPDATE public.roam_parties SET state=answer,deadline=CASE WHEN op='offer' THEN least(due,deadline,t+make_interval(secs=>o.hold_seconds)) ELSE deadline END
      WHERE outing_id=p_outing AND booker_id=subject;
  END IF;
  result:=jsonb_build_object('outingId',p_outing,'actionKey',p_key,'action',op,'outcome',answer,'checkpoint',CASE WHEN answer='moved' THEN rev+1 ELSE rev END);
  IF NOT root_action THEN
    SELECT * INTO entry FROM public.roam_parties WHERE outing_id=p_outing AND booker_id=subject;
    result := result || jsonb_build_object('bookerId',subject,'requestId',entry.request_id,'party',entry.party);
  END IF;
  INSERT INTO public.roam_admission_receipts VALUES(p_outing,p_actor,p_key,p_command,result,t);
  RETURN result;
END $$;

REVOKE ALL ON FUNCTION public.roam_public_source(uuid,uuid,uuid,uuid),public.roam_can_view(public.roam_occurrences,uuid),
 public.roam_publish_plan(uuid,uuid,uuid,uuid,jsonb),public.roam_city_panel(uuid,text,integer,uuid),
 public.roam_consume_review(public.roam_occurrences,uuid,jsonb,uuid,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.roam_publish_plan(uuid,uuid,uuid,uuid,jsonb),public.roam_city_panel(uuid,text,integer,uuid) TO service_role;
CREATE FUNCTION public.roam_my_public_outings(actor uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT jsonb_build_object('outings',coalesce(jsonb_agg(public.roam_read_admission(o.id,actor) ORDER BY o.starts_at DESC,o.id),'[]')) FROM
 (SELECT o.* FROM public.roam_occurrences o WHERE o.moment_id IS NULL AND (o.host_id=actor OR EXISTS
 (SELECT FROM public.roam_parties p WHERE p.outing_id=o.id AND p.booker_id=actor)) AND public.roam_can_view(o,actor)
 ORDER BY o.starts_at DESC,o.id LIMIT 50) o
$$;
REVOKE ALL ON FUNCTION public.roam_my_public_outings(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.roam_my_public_outings(uuid) TO service_role;
COMMIT;
