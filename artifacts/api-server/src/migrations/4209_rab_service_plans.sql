BEGIN;

-- A plan binds separately quoted appointments. A prior assignment keeps its
-- booking, payment and receipt identities throughout a transfer.
CREATE TABLE public.rab_service_plans (
  id uuid PRIMARY KEY, traveler uuid NOT NULL, kind text NOT NULL CHECK(kind IN ('series','handoff')),
  anchor uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
  state text NOT NULL DEFAULT 'review' CHECK(state IN ('review','reserved','applied','void')),
  outgoing_minor bigint CHECK(outgoing_minor>=0), outgoing_agreed boolean NOT NULL DEFAULT false, incoming_quote integer, incoming_token text,
  initial_occurrences uuid[] NOT NULL, selection uuid[], reviewed_token text, reviewed_total bigint, decision jsonb,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), transferred_at timestamptz
);
CREATE UNIQUE INDEX rab_one_pending_handoff ON public.rab_service_plans(anchor)
  WHERE kind='handoff' AND state IN ('review','reserved');
CREATE TABLE public.rab_service_members (
  plan_id uuid REFERENCES public.rab_service_plans(id), booking_id uuid REFERENCES public.rent_buddy_bookings(id),
  role text NOT NULL CHECK(role IN ('date','outgoing','incoming')), PRIMARY KEY(plan_id,booking_id)
);
CREATE UNIQUE INDEX rab_one_series_per_offer ON public.rab_service_members(booking_id) WHERE role='date';
CREATE UNIQUE INDEX rab_one_incoming_plan ON public.rab_service_members(booking_id) WHERE role='incoming';
CREATE INDEX rab_member_booking ON public.rab_service_members(booking_id);
CREATE TABLE public.rab_served_segments (
  booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id), buddy_id uuid NOT NULL,
  began_at timestamptz NOT NULL, ended_at timestamptz NOT NULL CHECK(ended_at>=began_at),
  agreed_minor bigint CHECK(agreed_minor>=0), currency text NOT NULL CHECK(currency='USD'),
  reason text NOT NULL CHECK(reason IN ('handoff','session_ended','early_exit'))
);
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_settlement_hold boolean NOT NULL DEFAULT false;
ALTER TABLE public.rab_service_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_service_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_served_segments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_service_plans,public.rab_service_members,public.rab_served_segments FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.rab_service_plans TO service_role;
GRANT SELECT,INSERT ON public.rab_service_members,public.rab_served_segments TO service_role;

-- Only the participants' booking links enter the notice queue. Terms and meetup
-- credentials remain behind the authenticated booking view.
CREATE FUNCTION public.rab_handoff_notice(p_id uuid,p_stage text) RETURNS void LANGUAGE sql SET search_path=pg_catalog,public AS $$
  INSERT INTO public.rab_appointment_notices(offer_id,quote_version,generation,action,recipient)
    SELECT b.id,b.rab_quote_version,b.rab_generation,'handoff/'||p.id||'/'||p_stage,
      CASE WHEN p_stage='ready' THEN p.traveler ELSE bp.user_id END
    FROM public.rab_service_plans p JOIN public.rab_service_members m ON m.plan_id=p.id
    JOIN public.rent_buddy_bookings b ON b.id=m.booking_id JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id
    WHERE p.kind='handoff' AND p.id=p_id AND
      (p_stage='review' OR p_stage='ready' AND m.role='incoming' AND p.outgoing_agreed AND p.incoming_quote=b.rab_accepted_version)
    ON CONFLICT DO NOTHING
$$;
REVOKE ALL ON FUNCTION public.rab_handoff_notice(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_handoff_notice(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.rab_claim_appointment_notices(p_offer uuid) RETURNS TABLE(
  id uuid,offer_id uuid,action text,recipient uuid,lease uuid,current boolean)
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  WITH pending AS (
    SELECT n.id FROM public.rab_appointment_notices n WHERE n.processed_at IS NULL AND n.available_at<=now()
      AND (p_offer IS NULL OR n.offer_id=p_offer) ORDER BY n.available_at,n.id LIMIT 50 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.rab_appointment_notices n SET lease=gen_random_uuid(),available_at=now()+interval '2 minutes'
    FROM pending WHERE pending.id=n.id RETURNING n.*
  )
  SELECT n.id,n.offer_id,CASE WHEN n.action LIKE 'handoff/%' THEN 'handoff_review' ELSE n.action END,n.recipient,n.lease,
    CASE WHEN n.action LIKE 'handoff/%' THEN EXISTS(
      SELECT FROM public.rab_service_plans p JOIN public.rab_service_members m ON m.plan_id=p.id
      JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id WHERE p.id::text=split_part(n.action,'/',2)
        AND m.booking_id=b.id AND p.state='review' AND
        (split_part(n.action,'/',3)='review' AND n.recipient=bp.user_id AND
          (m.role='outgoing' AND NOT p.outgoing_agreed OR m.role='incoming' AND b.rab_accepted_version IS NULL)
         OR split_part(n.action,'/',3)='ready' AND n.recipient=p.traveler AND p.outgoing_agreed AND m.role='incoming' AND p.incoming_quote=b.rab_accepted_version))
    WHEN n.action='accept' THEN b.status='requested' AND b.rab_accepted_version=n.quote_version AND NOT b.rab_quote_retired
      WHEN n.action='confirm' THEN b.status IN ('scheduled','confirmed') AND b.rab_generation=n.generation
      WHEN n.action='release' THEN b.status='cancelled_by_buddy' ELSE b.status='declined' END
      AND NOT EXISTS(SELECT FROM public.rent_buddy_bookings newer WHERE newer.rab_supersedes=b.id)
  FROM claimed n JOIN public.rent_buddy_bookings b ON b.id=n.offer_id;
$$;

CREATE FUNCTION public.rab_plan_create(p_actor uuid,p_id uuid,p_kind text,p_anchor uuid,p_others uuid[],p_retained bigint)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE ids uuid[]:=array_prepend(p_anchor,p_others); a public.rent_buddy_bookings; b public.rent_buddy_bookings;
  existing public.rab_service_plans; finish timestamptz;
BEGIN
  IF p_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('series','handoff') OR cardinality(ids) NOT BETWEEN 2 AND 32
    OR (SELECT count(DISTINCT x) FROM unnest(ids) x)<>cardinality(ids) THEN RAISE EXCEPTION 'invalid_plan'; END IF;
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id=ANY(ids) ORDER BY id FOR UPDATE NOWAIT;
  SELECT * INTO existing FROM public.rab_service_plans WHERE id=p_id FOR UPDATE;
  IF FOUND THEN
    IF (existing.traveler,existing.kind,existing.anchor,existing.outgoing_minor) IS DISTINCT FROM (p_actor,p_kind,p_anchor,p_retained)
      OR existing.initial_occurrences <>
         (SELECT array_agg(x ORDER BY x) FROM unnest(ids) x) THEN RAISE EXCEPTION 'plan_key_conflict'; END IF;
    RETURN p_id;
  END IF;
  IF (SELECT count(*) FROM public.rent_buddy_bookings WHERE id=ANY(ids) AND traveler_id=p_actor AND rab_terms_digest IS NOT NULL)<>cardinality(ids)
    THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  SELECT * INTO STRICT a FROM public.rent_buddy_bookings WHERE id=p_anchor;
  IF EXISTS(SELECT FROM public.rent_buddy_bookings q WHERE q.id=ANY(ids) AND (q.trip_id,q.city,q.country_code,q.group_size)
      IS DISTINCT FROM (a.trip_id,a.city,a.country_code,a.group_size)) THEN RAISE EXCEPTION 'plan_scope_changed'; END IF;
  IF p_kind='series' THEN
    IF p_retained IS NOT NULL OR (SELECT count(DISTINCT booking_date) FROM public.rent_buddy_bookings WHERE id=ANY(ids))<2 OR
      (SELECT count(DISTINCT rab_request_id) FROM public.rent_buddy_bookings WHERE id=ANY(ids))<>cardinality(ids) OR
      EXISTS(SELECT FROM public.rab_service_members WHERE booking_id=ANY(ids) AND role='incoming') OR
      EXISTS(SELECT FROM public.rent_buddy_bookings q JOIN public.rent_buddy_bookings member ON q.rab_request_id=member.rab_request_id
        WHERE member.id=ANY(ids) AND q.id<>member.id AND q.rab_quote_version>=member.rab_quote_version AND q.status IN ('requested','scheduled','confirmed','in_progress'))
      THEN RAISE EXCEPTION 'invalid_plan'; END IF;
  ELSE
    SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_others[1];
    SELECT least(a.rab_starts_at+a.duration_h*interval '1 hour',m.verified_at+make_interval(secs=>m.seconds))
      INTO finish FROM (SELECT 1) x LEFT JOIN public.rab_rescue_meetups m ON m.offer_id=a.id AND m.verified_at IS NOT NULL;
    IF cardinality(ids)<>2 OR p_retained IS NULL OR p_retained NOT BETWEEN 0 AND a.reviewed_total_minor OR
      a.status<>'in_progress' OR NOT EXISTS(SELECT FROM public.rab_rescue_meetups origin
        WHERE origin.offer_id=a.id AND origin.verified_at=a.started_at AND origin.generation=a.rab_generation) OR a.rab_quote_retired OR a.buddy_id=b.buddy_id OR
      b.status<>'requested' OR b.rab_accepted_version IS NOT NULL OR b.rab_quote_retired OR b.rab_request_id<>b.id OR
      b.rab_starts_at<=public.rab_rescue_now() OR b.expires_at<=public.rab_rescue_now() OR b.rab_starts_at+b.duration_h*interval '1 hour'>finish OR
      EXISTS(SELECT FROM public.rab_service_members WHERE role='date' AND booking_id=b.id) OR
      NOT EXISTS(SELECT FROM public.rab_inventory_batches orig JOIN public.rab_inventory_batches rem ON rem.viewer_id=orig.viewer_id
        WHERE orig.viewer_id=p_actor AND orig.terms_digest=a.rab_terms_digest AND rem.terms_digest=b.rab_terms_digest
        AND orig.terms-'start'-'end'-'place_id'=rem.terms-'start'-'end'-'place_id')
      THEN RAISE EXCEPTION 'handoff_terms_changed'; END IF;
  END IF;
  INSERT INTO public.rab_service_plans(id,traveler,kind,anchor,outgoing_minor,initial_occurrences) VALUES(p_id,p_actor,p_kind,p_anchor,p_retained,ARRAY(SELECT x FROM unnest(ids) x ORDER BY x));
  INSERT INTO public.rab_service_members SELECT p_id,x,CASE WHEN p_kind='series' THEN 'date' WHEN x=p_anchor THEN 'outgoing' ELSE 'incoming' END FROM unnest(ids) x;
  IF p_kind='handoff' THEN PERFORM public.rab_handoff_notice(p_id,'review'); END IF;
  RETURN p_id;
END $$;

-- Reissues and late replacement offers stay in their occurrence's consent scope.
-- The original booking remains visible until the traveler chooses a replacement.
CREATE FUNCTION public.rab_attach_plan_successor() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE previous uuid:=coalesce(NEW.rab_supersedes,NEW.rab_rescue_of); plan_id_to_review uuid;
BEGIN
  IF EXISTS(SELECT FROM public.rab_service_members m WHERE m.booking_id=previous AND m.role='incoming') THEN
    RAISE EXCEPTION 'new_handoff_review_required';
  END IF;
  SELECT p.id INTO plan_id_to_review FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id
    WHERE m.booking_id=previous AND m.role='date' AND p.state<>'void' FOR UPDATE OF p;
  IF FOUND THEN
    INSERT INTO public.rab_service_members VALUES(plan_id_to_review,NEW.id,'date');
    UPDATE public.rab_service_plans SET state='review' WHERE id=plan_id_to_review;
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER rab_attach_plan_successor AFTER INSERT ON public.rent_buddy_bookings FOR EACH ROW
  WHEN (NEW.rab_supersedes IS NOT NULL OR NEW.rab_rescue_of IS NOT NULL) EXECUTE FUNCTION public.rab_attach_plan_successor();
REVOKE ALL ON FUNCTION public.rab_attach_plan_successor() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_attach_plan_successor() TO service_role;

CREATE TABLE public.rab_plan_receipts (
  plan_id uuid NOT NULL REFERENCES public.rab_service_plans(id), token text NOT NULL,
  selection uuid[] NOT NULL, total bigint NOT NULL, receipt jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(plan_id,token)
);
ALTER TABLE public.rab_plan_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_plan_receipts FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT ON public.rab_plan_receipts TO service_role;

CREATE FUNCTION public.rab_plan_view(p_actor uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public SET timezone='UTC' AS $$
DECLARE p public.rab_service_plans; rows jsonb; token text; seen boolean; stamp timestamptz:=public.rab_rescue_now();
BEGIN
  SELECT * INTO p FROM public.rab_service_plans WHERE id=p_id;
  IF NOT FOUND OR p_actor IS NULL THEN RETURN NULL; END IF;
  seen:=p_actor=p.traveler;
  IF NOT seen AND (p.kind<>'handoff' OR NOT EXISTS(SELECT FROM public.rab_service_members m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id
    JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id WHERE m.plan_id=p_id AND bp.user_id=p_actor)) THEN RETURN NULL; END IF;
  SELECT jsonb_agg(jsonb_build_object('id',b.id,'role',m.role,'buddyId',b.buddy_id,'buddy',bp.display_name,'service',b.category,
      'replaces',coalesce(b.rab_rescue_of,b.rab_supersedes),'date',b.booking_date,'zone',b.rab_zone,'start',b.rab_starts_at,'end',b.rab_starts_at+b.duration_h*interval '1 hour','place',b.rab_meeting_label,
      'price',b.reviewed_total_minor,'status',b.status,'quote',b.rab_quote_version,'generation',b.rab_generation,
      'ready',b.status='requested' AND NOT b.rab_quote_retired AND b.rab_accepted_version IS NOT DISTINCT FROM b.rab_quote_version AND b.expires_at>stamp AND b.rab_starts_at>=stamp,
      'failed',b.status IN ('cancelled','cancelled_by_buddy','cancelled_by_traveler','declined','expired') OR b.status='requested' AND
        (b.rab_quote_retired OR b.expires_at<=stamp OR b.rab_starts_at<stamp),
      'mine',bp.user_id=p_actor,'servedFrom',coalesce(s.began_at,b.started_at),'servedUntil',coalesce(s.ended_at,CASE WHEN b.started_at IS NOT NULL THEN b.completed_at END),
      'agreedMinor',CASE WHEN s.booking_id IS NOT NULL THEN s.agreed_minor WHEN b.started_at IS NOT NULL AND b.completed_at>=b.started_at+make_interval(secs=>coalesce(meet.seconds,b.duration_h*3600))
        AND b.safety_status IS DISTINCT FROM 'emergency' AND b.status<>'disputed' AND NOT b.rab_settlement_hold THEN b.reviewed_total_minor END,'financeHold',b.rab_settlement_hold)
      ORDER BY b.rab_starts_at,b.id) INTO rows FROM public.rab_service_members m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id
      JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id LEFT JOIN public.rab_served_segments s ON s.booking_id=b.id LEFT JOIN public.rab_rescue_meetups meet ON meet.offer_id=b.id AND meet.verified_at=b.started_at WHERE m.plan_id=p.id AND (seen OR p.state IN ('review','reserved') OR bp.user_id=p_actor);
  -- A calendar conflict or lost source head is an unavailable occurrence,
  -- including when its original acceptance receipt still exists.
  SELECT coalesce(jsonb_agg(CASE WHEN r->>'status'='requested' AND NOT (r->>'failed')::boolean AND NOT EXISTS (
      SELECT FROM public.rent_buddy_bookings q CROSS JOIN LATERAL public.rab_read_inventory(q.traveler_id,q.rab_terms_digest) inv
      CROSS JOIN LATERAL jsonb_array_elements(inv->'candidates') c
      WHERE q.id=(r->>'id')::uuid AND c->>'id'=q.buddy_id::text AND (inv->>'sourceVersion')::bigint=q.rab_source_version
        AND (c->>'provider_version')::bigint=q.rab_provider_version AND (inv->>'expiresAt')::bigint>extract(epoch FROM stamp)
        AND (c->>'provider_expires')::bigint>extract(epoch FROM stamp))
    THEN r||jsonb_build_object('failed',true,'ready',false,'reason','schedule_or_inventory_changed') ELSE r END ORDER BY ord),'[]') INTO rows
    FROM jsonb_array_elements(rows) WITH ORDINALITY AS items(r,ord);
  token:=encode(sha256(convert_to((rows::text || p.outgoing_agreed::text || coalesce(p.outgoing_minor::text,'') || p.state),'UTF8')),'hex');
  RETURN jsonb_build_object('id',p.id,'kind',p.kind,'state',p.state,'traveler',seen,'token',token,'occurrences',rows,'outgoingMinor',p.outgoing_minor,
    'originalMinor',CASE WHEN seen OR p.state IN ('review','reserved') THEN (SELECT sum(b.reviewed_total_minor) FROM public.rent_buddy_bookings b
      WHERE b.id=ANY(p.initial_occurrences) AND (p.kind='series' OR b.id=p.anchor)) END,
    'outgoingAgreed',p.outgoing_agreed,'history',CASE WHEN seen THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'selected',selection,'totalMinor',total,'pendingSettlement',receipt->'pendingSettlement','recordedAt',recorded_at) ORDER BY recorded_at,history.token),'[]') FROM public.rab_plan_receipts history WHERE history.plan_id=p.id) END,'decision',CASE WHEN seen THEN p.decision END,'transferredAt',p.transferred_at);
END $$;

CREATE FUNCTION public.rab_plan_outgoing_agree(p_actor uuid,p_id uuid,p_token text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rab_service_plans;
BEGIN
  SELECT * INTO p FROM public.rab_service_plans WHERE id=p_id FOR UPDATE;
  IF p.kind IS DISTINCT FROM 'handoff' OR p.state<>'review' OR NOT EXISTS(SELECT FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id
    WHERE b.id=p.anchor AND b.status='in_progress' AND bp.user_id=p_actor) THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  IF p.outgoing_agreed THEN RETURN; END IF;
  IF public.rab_plan_view(p_actor,p_id)->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'plan_changed'; END IF;
  UPDATE public.rab_service_plans SET outgoing_agreed=true WHERE id=p_id;
  PERFORM public.rab_handoff_notice(p_id,'ready');
END $$;

-- The same quote authority still records each acceptance and confirmation.
-- The row guard requires collective consent before confirming a grouped offer.
CREATE FUNCTION public.rab_plan_accept(p_actor uuid,p_id uuid,p_token text,p_proof jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; p public.rab_service_plans; previous jsonb;
BEGIN
  SELECT bk.* INTO b FROM public.rab_service_members m JOIN public.rent_buddy_bookings bk ON bk.id=m.booking_id JOIN public.rent_buddy_profiles bp ON bp.id=bk.buddy_id
    WHERE m.plan_id=p_id AND m.role='incoming' AND bp.user_id=p_actor FOR UPDATE OF bk;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  SELECT * INTO STRICT p FROM public.rab_service_plans WHERE id=p_id FOR UPDATE;
  IF p.incoming_token=p_token THEN
    SELECT receipt INTO STRICT previous FROM public.rab_action_receipts WHERE booking_id=b.id AND actor_id=p_actor
      AND action_key='handoff/'||p.id||'/'||p.incoming_quote;
    RETURN jsonb_build_object('receipt',previous,'replayed',true);
  END IF;
  IF p.state<>'review' OR public.rab_plan_view(p_actor,p_id)->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'plan_changed'; END IF;
  UPDATE public.rab_service_plans SET incoming_token=p_token,incoming_quote=b.rab_quote_version WHERE id=p_id;
  previous:=public.rab_quote_action(p_actor,b.id,b.buddy_id,b.rab_quote_version,b.rab_generation,'accept','handoff/'||p.id||'/'||b.rab_quote_version,
    (p_proof->>'version')::bigint,(p_proof->>'validUntil')::bigint,(p_proof->>'provider')::bigint,p_proof->'party');
  PERFORM public.rab_handoff_notice(p_id,'ready');
  RETURN previous;
END $$;
REVOKE ALL ON FUNCTION public.rab_plan_accept(uuid,uuid,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_accept(uuid,uuid,text,jsonb) TO service_role;
CREATE FUNCTION public.rab_plan_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.rab_quote_version IS NULL OR OLD.status<>'requested' THEN RETURN NEW; END IF;
  IF NEW.rab_accepted_version IS NOT NULL AND NEW.rab_accepted_version IS DISTINCT FROM OLD.rab_accepted_version AND EXISTS(
    SELECT FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id WHERE m.booking_id=NEW.id AND m.role='incoming'
      AND (p.state<>'review' OR p.incoming_quote IS DISTINCT FROM NEW.rab_quote_version)) THEN RAISE EXCEPTION 'handoff_review_required'; END IF;
  IF NEW.status NOT IN ('scheduled','confirmed') THEN RETURN NEW; END IF;
  IF EXISTS(SELECT FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id WHERE
    m.booking_id=NEW.id AND m.role<>'outgoing' AND (p.state NOT IN ('reserved','applied') OR NOT (NEW.id=ANY(p.selection)))) THEN RAISE EXCEPTION 'plan_consent_required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_plan_guard BEFORE UPDATE OF status,rab_accepted_version ON public.rent_buddy_bookings FOR EACH ROW EXECUTE FUNCTION public.rab_plan_guard();

CREATE FUNCTION public.rab_plan_confirm(p_actor uuid,p_id uuid,p_token text,p_keep uuid[],p_total bigint,p_proofs jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rab_service_plans; b public.rent_buddy_bookings; m record; keep uuid[]; amount bigint:=0; proof jsonb; view jsonb; result jsonb;
BEGIN
  SELECT array_agg(x ORDER BY x) INTO keep FROM unnest(p_keep) x;
  IF keep IS NULL OR cardinality(keep)<>(SELECT count(DISTINCT x) FROM unnest(keep) x) THEN RAISE EXCEPTION 'invalid_selection'; END IF;
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id IN (SELECT booking_id FROM public.rab_service_members WHERE plan_id=p_id) ORDER BY id FOR UPDATE NOWAIT;
  SELECT * INTO p FROM public.rab_service_plans WHERE id=p_id AND traveler=p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  SELECT receipt INTO result FROM public.rab_plan_receipts WHERE plan_id=p_id AND token=p_token AND selection=keep AND total=p_total;
  IF FOUND THEN RETURN result; END IF;
  view:=public.rab_plan_view(p_actor,p_id);
  IF (p.state<>'review' AND NOT (p.kind='series' AND p.state='applied' AND EXISTS(SELECT FROM jsonb_array_elements(view->'occurrences') r WHERE (r->>'id')::uuid=ANY(p.selection) AND (r->>'failed')::boolean))) OR view->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'plan_changed'; END IF;
  IF EXISTS(SELECT FROM unnest(keep) x WHERE NOT EXISTS(SELECT FROM public.rab_service_members WHERE plan_id=p_id AND booking_id=x AND role<>'outgoing'))
    THEN RAISE EXCEPTION 'invalid_selection'; END IF;
  IF p.kind='handoff' THEN
    IF NOT p.outgoing_agreed OR NOT EXISTS(SELECT FROM public.rab_service_members mm JOIN public.rent_buddy_bookings bb ON bb.id=mm.booking_id WHERE mm.plan_id=p_id AND mm.role='incoming' AND p.incoming_quote=bb.rab_accepted_version AND bb.rab_quote_version=p.incoming_quote) OR NOT EXISTS(SELECT FROM public.rent_buddy_bookings WHERE id=p.anchor AND status='in_progress') THEN RAISE EXCEPTION 'outgoing_consent_required'; END IF;
    amount:=p.outgoing_minor;
  END IF;
  FOR m IN SELECT value AS row FROM jsonb_array_elements(view->'occurrences') LOOP
    IF m.row->>'role'='outgoing' THEN CONTINUE; END IF;
    IF (m.row->>'id')::uuid=ANY(keep) THEN
      IF m.row->>'servedUntil' IS NULL AND NOT (m.row->>'ready')::boolean AND m.row->>'status' NOT IN ('scheduled','confirmed','in_progress','completed','completed_pending_traveler_confirmation')
        THEN RAISE EXCEPTION 'occurrence_unavailable'; END IF;
      amount:=amount+CASE WHEN m.row->>'servedUntil' IS NOT NULL THEN coalesce((m.row->>'agreedMinor')::bigint,0)
        ELSE (m.row->>'price')::bigint END;
    ELSIF m.row->>'servedUntil' IS NOT NULL OR NOT (m.row->>'failed')::boolean AND m.row->>'status'<>'requested' AND NOT EXISTS(
      SELECT FROM public.rent_buddy_bookings chosen WHERE chosen.id=ANY(keep) AND chosen.rab_rescue_of=(m.row->>'id')::uuid AND chosen.status='requested')
      THEN RAISE EXCEPTION 'committed_occurrence_required';
    END IF;
  END LOOP;
  IF p.kind='series' AND EXISTS(SELECT FROM public.rent_buddy_bookings a JOIN public.rent_buddy_bookings other ON a.id<other.id
    WHERE a.id=ANY(keep) AND other.id=ANY(keep) AND tstzrange(coalesce(a.started_at,a.rab_starts_at),coalesce(a.rab_assignment_ended_at,a.rab_starts_at+a.duration_h*interval '1 hour'),'[)') &&
      tstzrange(coalesce(other.started_at,other.rab_starts_at),coalesce(other.rab_assignment_ended_at,other.rab_starts_at+other.duration_h*interval '1 hour'),'[)')) THEN RAISE EXCEPTION 'schedule_conflict'; END IF;
  IF amount IS DISTINCT FROM p_total THEN RAISE EXCEPTION 'plan_price_changed'; END IF;
  result:=jsonb_build_object('planId',p_id,'selected',keep,'totalMinor',amount,'currency','USD','reviewed',view->'occurrences','outgoingMinor',p.outgoing_minor,
    'pendingSettlement',(SELECT coalesce(jsonb_agg(r->'id'),'[]') FROM jsonb_array_elements(view->'occurrences') r
      WHERE (r->>'id')::uuid=ANY(keep) AND r->>'servedUntil' IS NOT NULL AND r->>'agreedMinor' IS NULL));
  UPDATE public.rab_service_plans SET selection=keep,reviewed_token=p_token,reviewed_total=amount,decision=result,
    state=CASE WHEN kind='handoff' THEN 'reserved' ELSE 'applied' END WHERE id=p_id;
  FOR b IN SELECT bk.* FROM public.rab_service_members mm JOIN public.rent_buddy_bookings bk ON bk.id=mm.booking_id
    WHERE mm.plan_id=p_id AND mm.role<>'outgoing' AND bk.status='requested' ORDER BY bk.id LOOP
    IF b.id=ANY(keep) THEN
      proof:=p_proofs->b.id::text;
      IF proof IS NULL THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
      PERFORM public.rab_quote_action(p_actor,b.id,b.buddy_id,b.rab_quote_version,b.rab_generation,'confirm',
        'plan/'||p.id||'/'||b.id,(proof->>'version')::bigint,(proof->>'validUntil')::bigint,(proof->>'provider')::bigint,proof->'party');
      IF p.kind='handoff' THEN UPDATE public.rent_buddy_bookings SET rab_settlement_hold=true WHERE id=b.id; END IF;
    ELSE
      UPDATE public.rent_buddy_bookings SET status='cancelled_by_traveler',rab_quote_retired=true,rab_accepted_version=NULL,cancelled_at=public.rab_rescue_now() WHERE id=b.id;
    END IF;
  END LOOP;
  INSERT INTO public.rab_plan_receipts(plan_id,token,selection,total,receipt) VALUES(p_id,p_token,keep,amount,result);
  RETURN result;
END $$;

ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_handoff_started_at timestamptz, ADD COLUMN rab_assignment_ended_at timestamptz;
CREATE FUNCTION public.rab_handoff_reserved(p_booking uuid) RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS (SELECT FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id
    WHERE m.booking_id=p_booking AND m.role='incoming' AND p.state='reserved')
$$;
CREATE OR REPLACE FUNCTION public.rab_guard_rescue_start() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.rab_quote_version IS NULL THEN RETURN NEW; END IF;
  IF (EXISTS(SELECT FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id
        WHERE m.booking_id=NEW.id AND p.state<>'void') OR NEW.rab_rescue_of IS NOT NULL OR EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=NEW.id)
    OR EXISTS(SELECT FROM public.rab_rescue_policy_at(NEW.city,NEW.category,NEW.rab_starts_at))) AND NOT EXISTS (
      SELECT FROM public.rab_rescue_meetups WHERE offer_id=NEW.id AND generation=NEW.rab_generation AND verified_at=NEW.started_at)
    THEN RAISE EXCEPTION 'meetup_review_required'; END IF;
  RETURN NEW;
END $$;
CREATE FUNCTION public.rab_handoff_start() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rab_service_plans; a public.rent_buddy_bookings; stamp timestamptz:=NEW.started_at;
BEGIN
  IF NEW.rab_quote_version IS NULL THEN RETURN NEW; END IF;
  SELECT plan.* INTO p FROM public.rab_service_members m JOIN public.rab_service_plans plan ON plan.id=m.plan_id
    WHERE m.booking_id=NEW.id AND m.role='incoming';
  IF NOT FOUND THEN RETURN NEW; END IF;
  SELECT * INTO STRICT a FROM public.rent_buddy_bookings WHERE id=p.anchor FOR UPDATE NOWAIT;
  SELECT * INTO STRICT p FROM public.rab_service_plans WHERE id=p.id FOR UPDATE;
  IF p.state<>'reserved' OR NOT EXISTS(SELECT FROM public.rab_rescue_meetups WHERE offer_id=NEW.id AND generation=NEW.rab_generation
    AND verified_at=stamp) THEN RAISE EXCEPTION 'handoff_meetup_required'; END IF;
  IF a.status<>'in_progress' OR NOT EXISTS(SELECT FROM public.rab_rescue_meetups origin
        WHERE origin.offer_id=a.id AND origin.verified_at=a.started_at AND origin.generation=a.rab_generation) OR stamp<a.started_at OR stamp<NEW.rab_starts_at
    OR stamp>=NEW.rab_starts_at+NEW.duration_h*interval '1 hour' THEN RAISE EXCEPTION 'handoff_terms_changed'; END IF;
  INSERT INTO public.rab_served_segments VALUES(a.id,a.buddy_id,a.started_at,stamp,p.outgoing_minor,'USD','handoff');
  UPDATE public.rab_service_plans SET state='applied',transferred_at=stamp WHERE id=p.id;
  -- Historical full-price receipts remain intact. Finance reconciles the agreed
  -- delivered amount and existing captures before settling the outgoing portion.
  UPDATE public.rent_buddy_bookings SET status='completed',completed_at=stamp,rab_assignment_ended_at=stamp,rab_settlement_hold=true,updated_at=stamp WHERE id=a.id;
  UPDATE public.message_thread_members SET left_at=stamp WHERE thread_id=a.telegraph_thread_id AND user_id=(
    SELECT user_id FROM public.rent_buddy_profiles WHERE id=a.buddy_id) AND left_at IS NULL;
  UPDATE public.rab_trip_projections SET pending=true,retry_at=now() WHERE offer_id IN (a.id,NEW.id);
  -- When this service date belongs to a series, the two served portions appear
  -- in the same itinerary. Future changes must retain both agreed amounts.
  INSERT INTO public.rab_service_members(plan_id,booking_id,role)
    SELECT plan_id,NEW.id,'date' FROM public.rab_service_members WHERE booking_id=a.id AND role='date';
  UPDATE public.rab_service_plans SET state='review' WHERE state='applied' AND id IN
    (SELECT plan_id FROM public.rab_service_members WHERE booking_id=NEW.id AND role='date');
  NEW.rab_handoff_started_at:=stamp; NEW.rab_settlement_hold:=false;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_handoff_start BEFORE UPDATE OF status ON public.rent_buddy_bookings FOR EACH ROW
  WHEN (NEW.status='in_progress' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION public.rab_handoff_start();

CREATE FUNCTION public.rab_plan_end_segment() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rab_service_plans; stamp timestamptz:=public.rab_rescue_now();
  finish timestamptz; served_seconds integer; review_settlement boolean;
BEGIN
  IF OLD.rab_quote_version IS NULL OR NEW.status=OLD.status THEN RETURN NULL; END IF;
  IF OLD.status='in_progress' AND OLD.started_at IS NOT NULL AND NEW.status IN ('completed','completed_pending_traveler_confirmation','disputed')
    AND EXISTS(SELECT FROM public.rab_service_members WHERE booking_id=NEW.id) THEN
    finish:=greatest(OLD.started_at,coalesce(NEW.completed_at,stamp));
    SELECT seconds INTO served_seconds FROM public.rab_rescue_meetups WHERE offer_id=OLD.id AND verified_at=OLD.started_at;
    review_settlement:=NEW.safety_status IS NOT DISTINCT FROM 'emergency' OR NEW.status='disputed' OR
      (NEW.rab_assignment_ended_at IS NULL AND finish<OLD.started_at+make_interval(secs=>coalesce(served_seconds,OLD.duration_h*3600)));
    INSERT INTO public.rab_served_segments VALUES(OLD.id,OLD.buddy_id,OLD.started_at,finish,
      CASE WHEN NOT review_settlement THEN NEW.reviewed_total_minor END,'USD',
      CASE WHEN review_settlement THEN 'early_exit' ELSE 'session_ended' END)
      ON CONFLICT (booking_id) DO NOTHING;
    IF review_settlement THEN
      UPDATE public.rab_service_plans SET state='review' WHERE state='applied' AND id IN
        (SELECT plan_id FROM public.rab_service_members WHERE booking_id=NEW.id AND role='date');
    END IF;
    IF review_settlement OR NEW.rab_handoff_started_at IS NOT NULL OR NEW.rab_assignment_ended_at IS NOT NULL THEN
      UPDATE public.rent_buddy_bookings SET rab_assignment_ended_at=finish,rab_settlement_hold=rab_settlement_hold OR review_settlement WHERE id=OLD.id;
      UPDATE public.message_thread_members SET left_at=finish WHERE thread_id=OLD.telegraph_thread_id
        AND user_id=(SELECT user_id FROM public.rent_buddy_profiles WHERE id=OLD.buddy_id) AND left_at IS NULL;
      UPDATE public.rab_trip_projections SET pending=true,retry_at=now() WHERE offer_id=NEW.id;
    END IF;
  END IF;
  FOR p IN SELECT plan.* FROM public.rab_service_members m JOIN public.rab_service_plans plan ON plan.id=m.plan_id
    WHERE m.booking_id=NEW.id AND plan.kind='handoff' AND plan.state IN ('review','reserved') AND
    ((m.role='outgoing' AND OLD.status='in_progress' AND NEW.status<>'in_progress') OR
     (m.role='incoming' AND NEW.status IN ('declined','expired','cancelled','cancelled_by_buddy','cancelled_by_traveler','disputed')))
    FOR UPDATE OF plan LOOP
    UPDATE public.rab_service_plans SET state='void' WHERE id=p.id;
    UPDATE public.rent_buddy_bookings bk SET status='cancelled',rab_settlement_hold=false,cancelled_at=stamp,rab_quote_retired=true,rab_accepted_version=NULL
      FROM public.rab_service_members m WHERE m.plan_id=p.id AND m.role='incoming' AND bk.id=m.booking_id AND bk.id<>NEW.id
        AND bk.status IN ('requested','scheduled','confirmed') AND bk.started_at IS NULL;
  END LOOP;
  RETURN NULL;
END $$;
CREATE TRIGGER rab_plan_end_segment AFTER UPDATE OF status ON public.rent_buddy_bookings FOR EACH ROW EXECUTE FUNCTION public.rab_plan_end_segment();

CREATE FUNCTION public.rab_plan_payment_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.rent_buddy_bookings WHERE id=NEW.booking_id AND rab_settlement_hold FOR SHARE)
    THEN RAISE EXCEPTION 'segment_payment_review_required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_plan_payment_guard BEFORE INSERT ON public.rent_buddy_booking_payments FOR EACH ROW EXECUTE FUNCTION public.rab_plan_payment_guard();

CREATE FUNCTION public.rab_plan_list(p_actor uuid,p_booking uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT coalesce(jsonb_agg(v ORDER BY created_at,id),'[]') FROM (
    SELECT p.id,p.created_at,public.rab_plan_view(p_actor,p.id) v FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id
    JOIN public.rent_buddy_bookings b ON b.id=m.booking_id JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id
    WHERE m.booking_id=p_booking AND p_actor IN (b.traveler_id,bp.user_id)
  ) plans WHERE v IS NOT NULL
$$;
CREATE OR REPLACE FUNCTION public.rab_meetup_terms(p_actor uuid,p_offer uuid,p_generation integer,p_revision integer,p_seconds integer,p_total bigint,p_code text)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; m public.rab_rescue_meetups;
  owner_id uuid; stamp timestamptz; expires timestamptz; code text;
BEGIN
  SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
    WHERE bk.id=p_offer AND ((p_code IS NULL AND bk.traveler_id=p_actor) OR (p_code IS NOT NULL AND p.user_id=p_actor)) FOR UPDATE OF bk;
  IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  SELECT * INTO m FROM public.rab_rescue_meetups WHERE offer_id=b.id FOR UPDATE;
  IF m.verified_at IS NOT NULL AND p_code IS NOT NULL AND (p_generation,p_revision,p_seconds,p_total)
    IS NOT DISTINCT FROM (m.generation,m.case_revision,m.seconds,m.total_minor) AND m.code_hash=sha256(convert_to(p_code,'UTF8')) THEN
    RETURN jsonb_build_object('verifiedAt',m.verified_at,'seconds',m.seconds); END IF;
  IF b.rab_quote_version IS NULL OR b.status NOT IN ('scheduled','confirmed') OR b.started_at IS NOT NULL OR b.rab_quote_retired
    OR (b.rab_terms_digest IS NULL AND c.offer_id IS NULL AND b.rab_rescue_of IS NULL AND NOT public.rab_handoff_reserved(b.id) AND NOT EXISTS(SELECT FROM public.rab_rescue_policy_at(b.city,b.category,b.rab_starts_at)))
    OR (c.offer_id IS NOT NULL AND (c.outcome<>'waiting' OR c.withdrawn)) OR
    (b.rab_generation,coalesce(c.revision,0),b.reviewed_total_minor) IS DISTINCT FROM (p_generation,p_revision,p_total)
    OR p_seconds IS NULL OR p_seconds<=0 OR p_seconds>b.duration_h*3600 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  PERFORM public.rab_assert_party_fence(b.traveler_id,b.buddy_id,b.rab_party_fence);
  PERFORM 1 FROM public.rab_provider_evidence WHERE buddy_id=b.buddy_id AND source_version=b.rab_provider_version
    AND expires_at>extract(epoch FROM public.rab_rescue_now()) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
  PERFORM 1 FROM public.rab_inventory_batches WHERE viewer_id=b.traveler_id AND terms_digest=b.rab_terms_digest
    AND source_version=b.rab_source_version AND expires_at>extract(epoch FROM public.rab_rescue_now()) AND public.rab_criteria_approved(terms) FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
  stamp:=public.rab_rescue_now();
  expires:=least(stamp+interval '3 minutes',c.cutoff,least(c.hard_return_at,b.rab_starts_at+b.duration_h*interval '1 hour')-make_interval(secs=>p_seconds)+interval '1 microsecond');
  IF (p_code IS NOT NULL AND stamp<b.rab_starts_at) OR stamp<b.rab_starts_at-interval '3 minutes' OR stamp>=expires THEN RAISE EXCEPTION 'duration_no_longer_fits'; END IF;
  IF p_code IS NULL THEN
    code:=upper(substr(replace(gen_random_uuid()::text,'-',''),1,12));
    INSERT INTO public.rab_rescue_meetups(offer_id,generation,case_revision,seconds,total_minor,code_hash,expires_at)
      VALUES(b.id,p_generation,p_revision,p_seconds,p_total,sha256(convert_to(code,'UTF8')),expires)
      ON CONFLICT(offer_id) DO UPDATE SET generation=excluded.generation,case_revision=excluded.case_revision,
        seconds=excluded.seconds,total_minor=excluded.total_minor,code_hash=excluded.code_hash,expires_at=excluded.expires_at,failures=0;
    RETURN jsonb_build_object('code',code,'expiresAt',expires);
  END IF;
  IF m.offer_id IS NULL OR m.expires_at<=stamp OR m.failures>=5 OR
    (m.generation,m.case_revision,m.seconds,m.total_minor) IS DISTINCT FROM (p_generation,p_revision,p_seconds,p_total)
    THEN RAISE EXCEPTION 'meetup_review_required'; END IF;
  IF m.code_hash<>sha256(convert_to(p_code,'UTF8')) THEN
    UPDATE public.rab_rescue_meetups SET failures=failures+1 WHERE offer_id=b.id;
    RETURN jsonb_build_object('error','invalid_meetup_code');
  END IF;
  UPDATE public.rab_rescue_meetups SET verified_at=stamp WHERE offer_id=b.id;
  UPDATE public.rab_late_rescues SET outcome='met',closed_at=stamp WHERE offer_id=b.id;
  UPDATE public.rent_buddy_bookings SET status='in_progress',started_at=stamp WHERE id=b.id;
  INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
    VALUES(b.id,p_actor,'verified_meetup',b.status,'in_progress',jsonb_build_object('seconds',p_seconds,'totalMinor',p_total,'generation',p_generation));
  RETURN jsonb_build_object('verifiedAt',stamp,'seconds',p_seconds);
END $$;

CREATE OR REPLACE FUNCTION public.rab_meetup_summary(p_actor uuid,p_offer uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT jsonb_build_object('available',b.rab_terms_digest IS NOT NULL OR public.rab_handoff_reserved(b.id) OR b.rab_rescue_of IS NOT NULL OR c.offer_id IS NOT NULL OR policy.version IS NOT NULL,
    'seconds',CASE WHEN m.verified_at IS NOT NULL OR (m.expires_at>public.rab_rescue_now() AND m.case_revision=coalesce(c.revision,0) AND m.failures<5) THEN m.seconds END,
    'totalMinor',b.reviewed_total_minor,'expiresAt',m.expires_at,'verifiedAt',m.verified_at)
  FROM public.rent_buddy_bookings b JOIN public.rent_buddy_profiles p ON p.id=b.buddy_id
  LEFT JOIN LATERAL public.rab_rescue_policy_at(b.city,b.category,b.rab_starts_at) policy ON true
  LEFT JOIN public.rab_late_rescues c ON c.offer_id=b.id
  LEFT JOIN public.rab_rescue_meetups m ON m.offer_id=b.id AND m.generation=b.rab_generation
  WHERE b.id=p_offer AND b.rab_quote_version IS NOT NULL AND (b.traveler_id=p_actor OR p.user_id=p_actor);
$$;

CREATE FUNCTION public.rab_plan_discard(p_actor uuid,p_id uuid,p_token text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rab_service_plans;
BEGIN
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id IN (SELECT booking_id FROM public.rab_service_members WHERE plan_id=p_id) ORDER BY id FOR UPDATE NOWAIT;
  SELECT * INTO p FROM public.rab_service_plans WHERE id=p_id AND traveler=p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  IF p.state='void' THEN RETURN; END IF;
  IF p.state NOT IN ('review','reserved') OR public.rab_plan_view(p_actor,p_id)->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'plan_changed'; END IF;
  UPDATE public.rab_service_plans SET state='void' WHERE id=p.id;
  UPDATE public.rent_buddy_bookings bk SET status='cancelled_by_traveler',cancelled_at=public.rab_rescue_now(),rab_settlement_hold=false,rab_quote_retired=true,rab_accepted_version=NULL
    FROM public.rab_service_members m WHERE m.plan_id=p.id AND m.role<>'outgoing' AND m.booking_id=bk.id
      AND (bk.status='requested' OR m.role='incoming' AND bk.status IN ('scheduled','confirmed')) AND bk.started_at IS NULL;
END $$;
CREATE FUNCTION public.rab_expire_service_plans() RETURNS integer LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE item record; n integer:=0;
BEGIN
  FOR item IN SELECT p.id,b.id AS booking FROM public.rab_service_plans p JOIN public.rab_service_members m ON m.plan_id=p.id AND m.role='incoming'
    JOIN public.rent_buddy_bookings b ON b.id=m.booking_id WHERE p.state IN ('review','reserved') AND b.started_at IS NULL
      AND (p.state='reserved' AND b.rab_starts_at+b.duration_h*interval '1 hour'<=public.rab_rescue_now()
        OR p.state='review' AND least(b.rab_starts_at,b.expires_at)<=public.rab_rescue_now())
    ORDER BY b.id LIMIT 50 FOR UPDATE OF b,p SKIP LOCKED LOOP
    UPDATE public.rab_service_plans SET state='void' WHERE id=item.id;
    UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=public.rab_rescue_now(),rab_settlement_hold=false,rab_quote_retired=true,rab_accepted_version=NULL
      WHERE id=item.booking AND status IN ('requested','scheduled','confirmed');
    n:=n+1;
  END LOOP;
  RETURN n;
END $$;
REVOKE ALL ON FUNCTION public.rab_plan_discard(uuid,uuid,text),public.rab_expire_service_plans() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_discard(uuid,uuid,text),public.rab_expire_service_plans() TO service_role;
CREATE FUNCTION public.rab_plan_money_fields() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='UPDATE' AND OLD.rab_settlement_hold AND (NEW.cash_balance_confirmed_by_buddy,NEW.cash_balance_confirmed_by_traveler)
    IS DISTINCT FROM (OLD.cash_balance_confirmed_by_buddy,OLD.cash_balance_confirmed_by_traveler) THEN RAISE EXCEPTION 'segment_payment_review_required'; END IF;
  IF current_user IN ('anon','authenticated') AND (NEW.rab_settlement_hold OR NEW.rab_handoff_started_at IS NOT NULL OR NEW.rab_assignment_ended_at IS NOT NULL OR
    TG_OP='UPDATE' AND (OLD.rab_settlement_hold OR OLD.rab_handoff_started_at IS NOT NULL OR OLD.rab_assignment_ended_at IS NOT NULL)) THEN RAISE EXCEPTION 'server_booking_required'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rab_plan_money_fields BEFORE INSERT OR UPDATE OF rab_settlement_hold,rab_handoff_started_at,rab_assignment_ended_at,cash_balance_confirmed_by_buddy,cash_balance_confirmed_by_traveler ON public.rent_buddy_bookings FOR EACH ROW EXECUTE FUNCTION public.rab_plan_money_fields();
REVOKE ALL ON FUNCTION public.rab_plan_create(uuid,uuid,text,uuid,uuid[],bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_create(uuid,uuid,text,uuid,uuid[],bigint) TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_view(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_view(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_confirm(uuid,uuid,text,uuid[],bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_confirm(uuid,uuid,text,uuid[],bigint,jsonb) TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_outgoing_agree(uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_outgoing_agree(uuid,uuid,text) TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_list(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_list(uuid,uuid) TO service_role;
REVOKE ALL ON FUNCTION public.rab_handoff_reserved(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_handoff_reserved(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.rab_handoff_start() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_handoff_start() TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_end_segment() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_end_segment() TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_guard() TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_payment_guard() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_payment_guard() TO service_role;
REVOKE ALL ON FUNCTION public.rab_plan_money_fields() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_money_fields() TO service_role;
CREATE OR REPLACE FUNCTION public.rab_repair_trip_projection(p_request uuid DEFAULT NULL) RETURNS text
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE link public.rab_trip_projections; b public.rent_buddy_bookings; kind text; payload jsonb; outcome jsonb; verified_end timestamptz;
BEGIN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='trip_kernel_enabled' AND enabled) THEN RETURN 'owner_disabled'; END IF;
  SELECT * INTO link FROM public.rab_trip_projections WHERE pending AND retry_at<=now()
    AND (p_request IS NULL OR request_id=p_request) ORDER BY retry_at,request_id LIMIT 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN 'idle'; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=link.offer_id;
  IF b.rab_handoff_started_at IS NOT NULL THEN
    SELECT verified_at+make_interval(secs=>seconds) INTO verified_end FROM public.rab_rescue_meetups WHERE offer_id=b.id;
  END IF;
  IF link.plan_item_id IS NULL AND NOT link.active THEN
    UPDATE public.rab_trip_projections SET pending=false WHERE request_id=link.request_id;
    RETURN 'released_before_projection';
  END IF;
  IF link.plan_item_id IS NULL THEN
    kind:='ADD_PLAN';
    payload:=jsonb_build_object('title','Buddy appointment','category','activity','status','confirmed',
      'source_type','rent_buddy','source_id',link.request_id,'privacy_scope','private','visibility','members',
      'location_is_private',true,'day_date',b.booking_date,'starts_at',CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN b.started_at ELSE coalesce(b.rab_handoff_started_at,b.rab_starts_at) END,
      'ends_at',coalesce(b.rab_assignment_ended_at,verified_end,b.rab_starts_at+b.duration_h*interval '1 hour'),'lock_type','fixed');
  ELSE
    kind:='UPDATE_PLAN';
    payload:=jsonb_build_object('item_id',link.plan_item_id,'patch',jsonb_build_object(
      'title',CASE WHEN link.active THEN 'Buddy appointment' WHEN b.status='cancelled_by_buddy' THEN 'Buddy replacement needed' ELSE 'Buddy appointment cancelled' END,
      'status',CASE WHEN link.active THEN 'confirmed' WHEN b.status='cancelled_by_buddy' THEN 'tentative' ELSE 'cancelled' END,
      'day_date',CASE WHEN link.active THEN b.booking_date END,'starts_at',CASE WHEN link.active THEN CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN b.started_at ELSE coalesce(b.rab_handoff_started_at,b.rab_starts_at) END END,
      'ends_at',CASE WHEN link.active THEN coalesce(b.rab_assignment_ended_at,verified_end,b.rab_starts_at+b.duration_h*interval '1 hour') END,
      'lock_type',CASE WHEN link.active THEN 'fixed' ELSE 'flexible' END));
  END IF;
  BEGIN
    outcome:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'type',kind,'trip_id',link.trip_id,
      'actor_role','user','actor_user_id',b.traveler_id,'idempotency_key','rab/'||link.request_id||'/'||link.generation||'/'||link.active||CASE WHEN b.rab_assignment_ended_at IS NOT NULL THEN '/segment-end' WHEN b.rab_handoff_started_at IS NOT NULL THEN '/segment-start' ELSE '' END,
      'payload',payload));
    IF NOT coalesce((outcome->>'ok')::boolean,false) OR nullif(outcome->'result'->>'id','') IS NULL THEN
      RAISE EXCEPTION 'Trip owner refused projection: %',coalesce(outcome->>'reason','missing receipt');
    END IF;
    UPDATE public.rab_trip_projections SET plan_item_id=(outcome->'result'->>'id')::uuid,pending=false,last_error=NULL
      WHERE request_id=link.request_id;
  EXCEPTION WHEN OTHERS THEN
    UPDATE public.rab_trip_projections SET last_error=SQLSTATE,retry_at=now()+interval '1 minute' WHERE request_id=link.request_id;
    RETURN 'retry';
  END;
  RETURN 'applied';
END;
$$;
COMMIT;
