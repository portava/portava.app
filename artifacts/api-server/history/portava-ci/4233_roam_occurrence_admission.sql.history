-- One dated Roam outing in a Shared Moment. Existing Moments, Events and Meetups
-- are never converted to occurrences. All admission writes use the occurrence lock.
BEGIN;
CREATE TABLE public.roam_occurrences (
  id uuid PRIMARY KEY,
  moment_id uuid NOT NULL REFERENCES public.shared_moments(id) ON DELETE CASCADE,
  host_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  cohosts uuid[] NOT NULL,
  creation_terms jsonb NOT NULL,
  hold_seconds integer NOT NULL CHECK (hold_seconds>0), reconfirm_seconds integer NOT NULL CHECK (reconfirm_seconds>0),
  meeting text NOT NULL CHECK (length(meeting) BETWEEN 1 AND 240),
  capacity integer NOT NULL CHECK (capacity > 0),
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  request_until timestamptz NOT NULL, decision_until timestamptz NOT NULL, meet_until timestamptz NOT NULL,
  checkpoint integer NOT NULL DEFAULT 1 CHECK (checkpoint > 0),
  started boolean NOT NULL DEFAULT false, allow_late boolean NOT NULL, waitlist_enabled boolean NOT NULL,
  active boolean NOT NULL DEFAULT true, admissions_open boolean NOT NULL DEFAULT true,
  CHECK (starts_at < ends_at AND request_until <= decision_until AND decision_until <= ends_at AND meet_until <= ends_at)
);
CREATE INDEX roam_occurrences_moment ON public.roam_occurrences(moment_id, starts_at, id);
CREATE TABLE public.roam_parties (
  outing_id uuid NOT NULL REFERENCES public.roam_occurrences(id) ON DELETE CASCADE,
  booker_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_id uuid NOT NULL, party integer NOT NULL CHECK (party > 0),
  state text NOT NULL CHECK (state IN ('pending','approved','checked_in','waitlisted','held','reconfirm','withdrawn','closed')),
  checkpoint integer NOT NULL, deadline timestamptz NOT NULL,
  PRIMARY KEY (outing_id, booker_id)
);
CREATE TABLE public.roam_admission_receipts (
  outing_id uuid NOT NULL REFERENCES public.roam_occurrences(id) ON DELETE CASCADE,
  actor_id uuid NOT NULL, action_key uuid NOT NULL,
  command jsonb NOT NULL, outcome jsonb NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (outing_id, actor_id, action_key)
);
ALTER TABLE public.roam_occurrences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.roam_admission_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.roam_occurrences,public.roam_parties,public.roam_admission_receipts FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.roam_moment_access(p_moment uuid, p_viewer uuid, p_host uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.shared_moments m
    JOIN public.shared_moment_memberships v ON v.moment_id=m.id AND v.user_id=p_viewer AND v.status='accepted'
    WHERE m.id=p_moment AND m.status='active' AND NOT authz.is_blocked(p_viewer,m.owner_id)
      AND NOT authz.is_blocked(p_viewer,p_host)
  )
$$;

CREATE FUNCTION public.roam_create_occurrence(p_moment uuid, p_actor uuid, p_id uuid, p_terms jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE m public.shared_moments; o public.roam_occurrences; hosts uuid[];
BEGIN
  SELECT * INTO m FROM public.shared_moments WHERE id=p_moment FOR UPDATE;
  IF NOT FOUND OR NOT public.roam_moment_access(p_moment,p_actor,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;
  IF NOT EXISTS (SELECT FROM public.shared_moment_memberships WHERE moment_id=p_moment AND user_id=p_actor AND role IN ('owner','manager') AND status='accepted')
    THEN RETURN '{"error":"forbidden"}'; END IF;
  SELECT * INTO o FROM public.roam_occurrences WHERE id=p_id;
  IF FOUND THEN
    IF o.moment_id=p_moment AND o.host_id=p_actor AND o.creation_terms=p_terms
      THEN RETURN jsonb_build_object('outingId',p_id,'outcome','created'); END IF;
    RETURN '{"error":"identity_conflict"}';
  END IF;
  hosts := ARRAY(SELECT jsonb_array_elements_text(p_terms->'cohosts')::uuid);
  IF EXISTS (SELECT FROM unnest(hosts) h WHERE h=p_actor OR NOT public.roam_moment_access(p_moment,h,p_actor))
    THEN RETURN '{"error":"invalid_cohost"}'; END IF;
  IF (p_terms->>'endsAt')::timestamptz <= clock_timestamp() THEN RETURN '{"error":"ended"}'; END IF;
  INSERT INTO public.roam_occurrences(id,moment_id,host_id,cohosts,creation_terms,allow_late,waitlist_enabled,hold_seconds,reconfirm_seconds,meeting,capacity,starts_at,ends_at,request_until,decision_until,meet_until)
  VALUES(p_id,p_moment,p_actor,hosts,p_terms,(p_terms->>'allowLate')::boolean,(p_terms->>'waitlistEnabled')::boolean,(p_terms->>'holdSeconds')::int,(p_terms->>'reconfirmSeconds')::int,p_terms->>'meeting',(p_terms->>'capacity')::int,(p_terms->>'startsAt')::timestamptz,
    (p_terms->>'endsAt')::timestamptz,(p_terms->>'requestUntil')::timestamptz,(p_terms->>'decisionUntil')::timestamptz,(p_terms->>'meetUntil')::timestamptz)
  ON CONFLICT DO NOTHING;
  IF NOT FOUND THEN RETURN '{"error":"identity_conflict"}'; END IF;
  RETURN jsonb_build_object('outingId',p_id,'outcome','created');
END $$;

CREATE FUNCTION public.roam_seats_used(p_outing uuid, p_now timestamptz) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT coalesce(sum(party),0) FROM public.roam_parties WHERE outing_id=p_outing AND
    (state IN ('approved','checked_in') OR (state IN ('held','reconfirm') AND deadline>p_now))
$$;

CREATE FUNCTION public.roam_party_view(p public.roam_parties, o public.roam_occurrences, t timestamptz)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public AS $$
  SELECT jsonb_build_object('requestId',p.request_id,'party',p.party,'checkpoint',p.checkpoint,'deadline',p.deadline,'state',
    CASE WHEN NOT o.active OR t>=o.ends_at THEN 'ended'
         WHEN p.state IN ('pending','held','waitlisted','reconfirm') AND t>=p.deadline THEN 'expired'
         ELSE p.state END)
$$;

CREATE FUNCTION public.roam_moment_outings(p_moment uuid,p_actor uuid,p_only uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE t timestamptz := statement_timestamp(); result jsonb; eligible jsonb;
BEGIN
  IF NOT public.roam_moment_access(p_moment,p_actor,p_actor) THEN RETURN '{"error":"not_found"}'; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.id,'meeting',o.meeting,'startsAt',o.starts_at,'endsAt',o.ends_at,
    'checkpoint',o.checkpoint,'capacity',o.capacity,'remaining',CASE WHEN o.active AND t<o.ends_at THEN o.capacity-public.roam_seats_used(o.id,t) ELSE 0 END,
    'approvers',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',p.id,'handle',p.handle,'role',
      CASE WHEN p.id=o.host_id THEN 'host' ELSE 'cohost' END) ORDER BY (p.id=o.host_id) DESC,p.id),'[]'::jsonb)
      FROM public.profiles p WHERE (p.id=o.host_id OR p.id=ANY(o.cohosts)) AND public.roam_moment_access(o.moment_id,p.id,o.host_id)
      AND NOT authz.is_blocked(p_actor,p.id)),
    'hostId',o.host_id,'cohosts',CASE WHEN p_actor=o.host_id THEN o.cohosts END,'holdSeconds',o.hold_seconds,'reconfirmSeconds',o.reconfirm_seconds,'myRole',CASE WHEN p_actor=o.host_id THEN 'host' WHEN p_actor=ANY(o.cohosts) THEN 'cohost' ELSE 'guest' END,
    'host',p_actor=o.host_id OR p_actor=ANY(o.cohosts),'active',o.active AND t<o.ends_at,'open',o.admissions_open,
    'started',o.started AND t>=o.starts_at,'allowLate',o.allow_late,'waitlistEnabled',o.waitlist_enabled,
    'canRequest',o.active AND o.admissions_open AND (NOT o.started OR t<o.starts_at OR o.allow_late) AND t<least(o.ends_at,o.request_until,o.meet_until),
    'requestUntil',o.request_until,'decisionUntil',o.decision_until,'meetUntil',o.meet_until,
    'mine',CASE WHEN mine.booker_id IS NOT NULL THEN public.roam_party_view(mine,o,t) END,
    'queue',CASE WHEN p_actor=o.host_id OR p_actor=ANY(o.cohosts) THEN (
      SELECT coalesce(jsonb_agg(public.roam_party_view(q,o,t) || jsonb_build_object('bookerId',q.booker_id,'bookerHandle',profiles.handle)
        ORDER BY q.booker_id),'[]'::jsonb) FROM public.roam_parties q JOIN public.profiles ON profiles.id=q.booker_id WHERE q.outing_id=o.id AND q.state IN ('pending','waitlisted')
        AND o.active AND t<least(q.deadline,o.ends_at) AND public.roam_moment_access(o.moment_id,q.booker_id,o.host_id)
        AND NOT authz.is_blocked(p_actor,q.booker_id)) END) ORDER BY o.starts_at,o.id),'[]'::jsonb)
    INTO result FROM public.roam_occurrences o LEFT JOIN public.roam_parties mine ON mine.outing_id=o.id AND mine.booker_id=p_actor
    WHERE o.moment_id=p_moment AND (p_only IS NULL OR o.id=p_only) AND public.roam_moment_access(p_moment,p_actor,o.host_id);
  IF p_only IS NULL AND EXISTS (SELECT FROM public.shared_moment_memberships WHERE moment_id=p_moment AND user_id=p_actor AND role IN ('owner','manager') AND status='accepted') THEN
    SELECT jsonb_agg(jsonb_build_object('id',p.id,'handle',p.handle) ORDER BY p.handle,p.id) INTO eligible
      FROM public.shared_moment_memberships m JOIN public.profiles p ON p.id=m.user_id
      WHERE m.moment_id=p_moment AND m.status='accepted' AND m.user_id<>p_actor AND public.roam_moment_access(p_moment,m.user_id,p_actor);
  END IF;
  RETURN jsonb_build_object('outings',result,'eligibleCohosts',coalesce(eligible,'[]'::jsonb));
END $$;

CREATE FUNCTION public.roam_command_access(o public.roam_occurrences,p_actor uuid,op text,subject uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE host_action boolean := op IN ('approve','offer');
        root_action boolean := op IN ('pause','open','end','move','revoke_cohost','start','enable_waitlist','disable_waitlist');
BEGIN
  IF host_action OR root_action THEN
    IF (op='revoke_cohost' AND p_actor<>o.host_id) OR NOT (p_actor=o.host_id OR p_actor=ANY(o.cohosts)) THEN RETURN '{"error":"forbidden"}'; END IF;
  ELSIF op NOT IN ('request','waitlist','resize','accept_move','take_offer','withdraw','checkin') OR subject<>p_actor THEN
    RETURN '{"error":"forbidden"}';
  END IF;
  IF host_action AND (NOT public.roam_moment_access(o.moment_id,subject,o.host_id) OR authz.is_blocked(p_actor,subject))
    THEN RETURN '{"error":"not_found"}'; END IF;
  RETURN NULL;
END $$;

CREATE FUNCTION public.roam_read_admission(p_outing uuid,p_actor uuid,p_key uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE o public.roam_occurrences; receipt public.roam_admission_receipts; denial jsonb;
BEGIN
  SELECT * INTO o FROM public.roam_occurrences WHERE id=p_outing;
  IF NOT FOUND OR NOT public.roam_moment_access(o.moment_id,p_actor,o.host_id) THEN RETURN '{"error":"not_found"}'; END IF;
  IF p_key IS NULL THEN
    RETURN (public.roam_moment_outings(o.moment_id,p_actor,p_outing)->'outings')->0;
  END IF;
  SELECT * INTO receipt FROM public.roam_admission_receipts WHERE outing_id=p_outing AND actor_id=p_actor AND action_key=p_key;
  IF NOT FOUND THEN RETURN '{"receipt":null}'; END IF;
  denial := public.roam_command_access(o,p_actor,receipt.command->>'action',coalesce((receipt.command->>'bookerId')::uuid,p_actor));
  IF denial IS NOT NULL THEN RETURN denial; END IF;
  RETURN jsonb_build_object('receipt',receipt.outcome);
END $$;

CREATE FUNCTION public.roam_admission_command(p_outing uuid,p_actor uuid,p_key uuid,p_command jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE
  o public.roam_occurrences; entry public.roam_parties; receipt public.roam_admission_receipts;
  op text := p_command->>'action'; subject uuid := coalesce((p_command->>'bookerId')::uuid,p_actor);
  rev integer := (p_command->>'checkpoint')::integer; qty integer := (p_command->>'party')::integer;
  req uuid := (p_command->>'requestId')::uuid; t timestamptz; due timestamptz; newmeet timestamptz;
  joining_open boolean; denial jsonb; root_action boolean; guest_free bigint; answer text; result jsonb;
BEGIN
  SELECT * INTO o FROM public.roam_occurrences WHERE id=p_outing FOR UPDATE;
  IF NOT FOUND OR NOT public.roam_moment_access(o.moment_id,p_actor,o.host_id) THEN RETURN '{"error":"not_found"}'; END IF;
  t := clock_timestamp();
  joining_open := o.admissions_open AND (NOT o.started OR t<o.starts_at OR o.allow_late);
  root_action := op IN ('pause','open','end','move','revoke_cohost','start','enable_waitlist','disable_waitlist');
  denial := public.roam_command_access(o,p_actor,op,subject);
  IF denial IS NOT NULL THEN RETURN denial; END IF;
  SELECT * INTO receipt FROM public.roam_admission_receipts WHERE outing_id=p_outing AND actor_id=p_actor AND action_key=p_key;
  IF FOUND THEN
    IF receipt.command<>p_command THEN RETURN '{"error":"key_conflict"}'; END IF;
    RETURN receipt.outcome;
  END IF;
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
    IF op='move' THEN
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
  result:=jsonb_build_object('outingId',p_outing,'actionKey',p_key,'action',op,'outcome',answer,'checkpoint',rev);
  IF NOT root_action THEN
    SELECT * INTO entry FROM public.roam_parties WHERE outing_id=p_outing AND booker_id=subject;
    result := result || jsonb_build_object('bookerId',subject,'requestId',entry.request_id,'party',entry.party);
  END IF;
  INSERT INTO public.roam_admission_receipts VALUES(p_outing,p_actor,p_key,p_command,result,t);
  RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.roam_command_access(public.roam_occurrences,uuid,text,uuid),public.roam_moment_access(uuid,uuid,uuid),public.roam_seats_used(uuid,timestamptz),
 public.roam_party_view(public.roam_parties,public.roam_occurrences,timestamptz),
 public.roam_create_occurrence(uuid,uuid,uuid,jsonb),public.roam_moment_outings(uuid,uuid,uuid),public.roam_read_admission(uuid,uuid,uuid),
 public.roam_admission_command(uuid,uuid,uuid,jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.roam_create_occurrence(uuid,uuid,uuid,jsonb),public.roam_moment_outings(uuid,uuid,uuid),public.roam_read_admission(uuid,uuid,uuid),
 public.roam_admission_command(uuid,uuid,uuid,jsonb) TO service_role;
COMMIT;
