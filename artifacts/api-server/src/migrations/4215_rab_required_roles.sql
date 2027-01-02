BEGIN;
ALTER TABLE public.rab_service_plans DROP CONSTRAINT rab_service_plans_kind_check,
  ADD CONSTRAINT rab_service_plans_kind_check CHECK(kind IN ('series','team','handoff'));
CREATE TABLE public.rab_plan_positions (
  plan_id uuid NOT NULL, booking_id uuid NOT NULL, origin uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
  role_label text NOT NULL CHECK(length(trim(role_label)) BETWEEN 1 AND 80), essential boolean NOT NULL, accepted_quote integer,
  PRIMARY KEY(plan_id,booking_id), FOREIGN KEY(plan_id,booking_id) REFERENCES public.rab_service_members(plan_id,booking_id)
);
ALTER TABLE public.rab_plan_positions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_plan_positions FROM PUBLIC,anon,authenticated,service_role;
GRANT UPDATE(accepted_quote) ON public.rab_plan_positions TO service_role;
GRANT SELECT,INSERT ON public.rab_plan_positions TO service_role;


CREATE FUNCTION public.rab_plan_create_roles(p_actor uuid,p_id uuid,p_kind text,p_anchor uuid,p_others uuid[],p_retained bigint,p_roles jsonb)
RETURNS uuid LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE ids uuid[]:=array_prepend(p_anchor,p_others); a public.rent_buddy_bookings; b public.rent_buddy_bookings;
  existing public.rab_service_plans; finish timestamptz;
BEGIN
  IF p_id IS NULL OR p_kind IS NULL OR p_kind NOT IN ('series','team','handoff') OR cardinality(ids) NOT BETWEEN 2 AND 32
    OR (SELECT count(DISTINCT x) FROM unnest(ids) x)<>cardinality(ids) THEN RAISE EXCEPTION 'invalid_plan'; END IF;
  IF p_kind='team' OR p_roles IS NOT NULL THEN
    IF p_kind='handoff' OR jsonb_typeof(p_roles) IS DISTINCT FROM 'object' OR
      (SELECT count(*) FROM jsonb_object_keys(p_roles))<>cardinality(ids) OR EXISTS(SELECT FROM unnest(ids) x
      WHERE jsonb_typeof(p_roles->x::text->'name') IS DISTINCT FROM 'string' OR length(trim(p_roles->x::text->>'name')) NOT BETWEEN 1 AND 80
      OR jsonb_typeof(p_roles->x::text->'essential') IS DISTINCT FROM 'boolean') THEN RAISE EXCEPTION 'invalid_roles'; END IF;
  END IF;
  PERFORM 1 FROM public.rent_buddy_bookings WHERE id=ANY(ids) ORDER BY id FOR UPDATE NOWAIT;
  SELECT * INTO existing FROM public.rab_service_plans WHERE id=p_id FOR UPDATE;
  IF FOUND THEN
    IF (existing.traveler,existing.kind,existing.anchor,existing.outgoing_minor) IS DISTINCT FROM (p_actor,p_kind,p_anchor,p_retained)
      OR existing.initial_occurrences <>
         (SELECT array_agg(x ORDER BY x) FROM unnest(ids) x) THEN RAISE EXCEPTION 'plan_key_conflict'; END IF;
    IF p_roles IS DISTINCT FROM (SELECT jsonb_object_agg(booking_id::text,jsonb_build_object('name',role_label,'essential',essential))
      FROM public.rab_plan_positions WHERE plan_id=p_id AND origin=booking_id) THEN RAISE EXCEPTION 'plan_key_conflict'; END IF;
    RETURN p_id;
  END IF;
  IF (SELECT count(*) FROM public.rent_buddy_bookings WHERE id=ANY(ids) AND traveler_id=p_actor AND rab_terms_digest IS NOT NULL)<>cardinality(ids)
    THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  SELECT * INTO STRICT a FROM public.rent_buddy_bookings WHERE id=p_anchor;
  IF EXISTS(SELECT FROM public.rent_buddy_bookings q WHERE q.id=ANY(ids) AND (q.trip_id,q.city,q.country_code,q.group_size)
      IS DISTINCT FROM (a.trip_id,a.city,a.country_code,a.group_size)) THEN RAISE EXCEPTION 'plan_scope_changed'; END IF;
  IF p_kind IN ('series','team') THEN
    IF p_retained IS NOT NULL OR (p_kind='series' AND (SELECT count(DISTINCT booking_date) FROM public.rent_buddy_bookings WHERE id=ANY(ids))<2) OR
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
  INSERT INTO public.rab_service_members SELECT p_id,x,CASE WHEN p_kind<>'handoff' THEN 'date' WHEN x=p_anchor THEN 'outgoing' ELSE 'incoming' END FROM unnest(ids) x;
  IF p_kind='handoff' THEN PERFORM public.rab_handoff_notice(p_id,'review'); END IF;
  INSERT INTO public.rab_plan_positions(plan_id,booking_id,origin,role_label,essential)
    SELECT p_id,x,x,trim(p_roles->x::text->>'name'),(p_roles->x::text->>'essential')::boolean FROM unnest(ids) x WHERE p_roles IS NOT NULL;
  IF p_kind='team' AND EXISTS(SELECT FROM public.rab_plan_positions first_role JOIN public.rab_plan_positions other_role
      ON first_role.plan_id=other_role.plan_id AND first_role.booking_id<other_role.booking_id AND lower(first_role.role_label)=lower(other_role.role_label)
      JOIN public.rent_buddy_bookings x ON x.id=first_role.booking_id JOIN public.rent_buddy_bookings y ON y.id=other_role.booking_id
      WHERE first_role.plan_id=p_id AND tstzrange(x.rab_starts_at,x.rab_starts_at+x.duration_h*interval '1 hour','[)') &&
        tstzrange(y.rab_starts_at,y.rab_starts_at+y.duration_h*interval '1 hour','[)')) THEN RAISE EXCEPTION 'duplicate_team_role'; END IF;
  RETURN p_id;
END $$;

CREATE OR REPLACE FUNCTION public.rab_attach_plan_successor() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE previous uuid:=coalesce(NEW.rab_supersedes,NEW.rab_rescue_of); plan_id_to_review uuid;
BEGIN
  IF EXISTS(SELECT FROM public.rab_service_members m WHERE m.booking_id=previous AND m.role='incoming') THEN
    RAISE EXCEPTION 'new_handoff_review_required';
  END IF;
  SELECT p.id INTO plan_id_to_review FROM public.rab_service_members m JOIN public.rab_service_plans p ON p.id=m.plan_id
    WHERE m.booking_id=previous AND m.role='date' AND p.state<>'void' FOR UPDATE OF p;
  IF FOUND THEN
    INSERT INTO public.rab_service_members VALUES(plan_id_to_review,NEW.id,'date');
    INSERT INTO public.rab_plan_positions SELECT plan_id,NEW.id,origin,role_label,essential FROM public.rab_plan_positions
      WHERE plan_id=plan_id_to_review AND booking_id=previous;
    UPDATE public.rab_service_plans SET state='review' WHERE id=plan_id_to_review;
  END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION public.rab_plan_view(p_actor uuid,p_id uuid) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public SET timezone='UTC' AS $$
DECLARE p public.rab_service_plans; rows jsonb; token text; seen boolean; stamp timestamptz:=public.rab_rescue_now();
BEGIN
  SELECT * INTO p FROM public.rab_service_plans WHERE id=p_id;
  IF NOT FOUND OR p_actor IS NULL THEN RETURN NULL; END IF;
  seen:=p_actor=p.traveler;
  IF NOT seen AND (p.kind NOT IN ('team','handoff') OR NOT EXISTS(SELECT FROM public.rab_service_members m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id
    JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id WHERE m.plan_id=p_id AND bp.user_id=p_actor)) THEN RETURN NULL; END IF;
  SELECT jsonb_agg(jsonb_build_object('id',b.id,'role',m.role,'buddyId',b.buddy_id,'buddy',bp.display_name,'service',b.category,
      'replaces',coalesce(b.rab_rescue_of,b.rab_supersedes),'date',b.booking_date,'zone',b.rab_zone,'start',b.rab_starts_at,'end',b.rab_starts_at+b.duration_h*interval '1 hour','place',b.rab_meeting_label,
      'price',b.reviewed_total_minor,'status',b.status,'quote',b.rab_quote_version,'generation',b.rab_generation,
      'ready',b.status='requested' AND NOT b.rab_quote_retired AND b.rab_accepted_version IS NOT DISTINCT FROM b.rab_quote_version AND b.expires_at>stamp AND b.rab_starts_at>=stamp,
      'failed',b.status IN ('cancelled','cancelled_by_buddy','cancelled_by_traveler','declined','expired') OR b.status='requested' AND
        (b.rab_quote_retired OR b.expires_at<=stamp OR b.rab_starts_at<stamp),
      'mine',bp.user_id=p_actor,'servedFrom',coalesce(s.began_at,b.started_at),'servedUntil',coalesce(s.ended_at,CASE WHEN b.started_at IS NOT NULL THEN b.completed_at END),
      'agreedMinor',CASE WHEN s.booking_id IS NOT NULL THEN coalesce(s.agreed_minor,fd.due_minor) WHEN b.started_at IS NOT NULL AND b.completed_at>=b.started_at+make_interval(secs=>coalesce(meet.seconds,b.duration_h*3600))
        AND b.safety_status IS DISTINCT FROM 'emergency' AND b.status<>'disputed' AND NOT b.rab_settlement_hold THEN b.reviewed_total_minor END,'financeHold',b.rab_settlement_hold)
      ORDER BY b.rab_starts_at,b.id) INTO rows FROM public.rab_service_members m JOIN public.rent_buddy_bookings b ON b.id=m.booking_id
      JOIN public.rent_buddy_profiles bp ON bp.id=b.buddy_id LEFT JOIN public.rab_served_segments s ON s.booking_id=b.id LEFT JOIN public.rab_segment_decisions fd ON fd.booking_id=b.id LEFT JOIN public.rab_rescue_meetups meet ON meet.offer_id=b.id AND meet.verified_at=b.started_at WHERE m.plan_id=p.id AND (seen OR p.kind='handoff' AND p.state IN ('review','reserved') OR bp.user_id=p_actor);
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
  SELECT jsonb_agg(CASE WHEN pos.origin IS NULL THEN r ELSE r||jsonb_build_object('origin',pos.origin,'teamRole',pos.role_label,
    'essential',pos.essential,'roleAccepted',p.kind<>'team' OR pos.accepted_quote=(r->>'quote')::integer) END ORDER BY ord) INTO rows FROM jsonb_array_elements(rows) WITH ORDINALITY AS x(r,ord)
    LEFT JOIN public.rab_plan_positions pos ON pos.plan_id=p_id AND pos.booking_id=(r->>'id')::uuid;
  token:=encode(sha256(convert_to((rows::text || p.outgoing_agreed::text || coalesce(p.outgoing_minor::text,'') || p.state),'UTF8')),'hex');
  RETURN jsonb_build_object('id',p.id,'kind',p.kind,'state',p.state,'traveler',seen,'token',token,'occurrences',rows,'outgoingMinor',p.outgoing_minor,
    'originalMinor',CASE WHEN seen OR p.kind='handoff' AND p.state IN ('review','reserved') THEN (SELECT sum(b.reviewed_total_minor) FROM public.rent_buddy_bookings b
      WHERE b.id=ANY(p.initial_occurrences) AND (p.kind<>'handoff' OR b.id=p.anchor)) END,
    'outgoingAgreed',p.outgoing_agreed,'history',CASE WHEN seen THEN (SELECT coalesce(jsonb_agg(jsonb_build_object(
      'selected',selection,'totalMinor',total,'pendingSettlement',receipt->'pendingSettlement','recordedAt',recorded_at) ORDER BY recorded_at,history.token),'[]') FROM public.rab_plan_receipts history WHERE history.plan_id=p.id) END,'decision',CASE WHEN seen THEN p.decision END,'transferredAt',p.transferred_at);
END $$;

CREATE FUNCTION public.rab_plan_confirm_selection(p_actor uuid,p_id uuid,p_token text,p_keep uuid[],p_total bigint,p_proofs jsonb,p_partial boolean)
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
  IF (p.state<>'review' AND NOT (p.kind<>'handoff' AND p.state='applied' AND EXISTS(SELECT FROM jsonb_array_elements(view->'occurrences') r WHERE (r->>'id')::uuid=ANY(p.selection) AND (r->>'failed')::boolean))) OR view->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'plan_changed'; END IF;
  IF EXISTS(SELECT FROM unnest(keep) x WHERE NOT EXISTS(SELECT FROM public.rab_service_members WHERE plan_id=p_id AND booking_id=x AND role<>'outgoing'))
    THEN RAISE EXCEPTION 'invalid_selection'; END IF;
  IF EXISTS(SELECT FROM public.rab_plan_positions pos WHERE pos.plan_id=p_id AND pos.essential AND NOT EXISTS(
    SELECT FROM public.rab_plan_positions k WHERE k.plan_id=p_id AND k.origin=pos.origin AND k.booking_id=ANY(keep)))
    AND p_partial IS DISTINCT FROM true THEN RAISE EXCEPTION 'required_role_missing'; END IF;
  IF p.kind='team' AND EXISTS(SELECT FROM public.rab_plan_positions pos JOIN public.rent_buddy_bookings other_booking ON other_booking.id=pos.booking_id
    WHERE pos.plan_id=p_id AND other_booking.id=ANY(keep) AND other_booking.status='requested' AND pos.accepted_quote IS DISTINCT FROM other_booking.rab_quote_version)
    THEN RAISE EXCEPTION 'team_role_acceptance_required'; END IF;
  IF p.kind='team' AND EXISTS(SELECT FROM public.rent_buddy_bookings a JOIN public.rent_buddy_bookings other_booking ON a.id<other_booking.id
    JOIN public.rab_plan_positions x ON x.plan_id=p_id AND x.booking_id=a.id
    JOIN public.rab_plan_positions y ON y.plan_id=p_id AND y.booking_id=other_booking.id
    WHERE a.id=ANY(keep) AND other_booking.id=ANY(keep) AND tstzrange(a.rab_starts_at,a.rab_starts_at+a.duration_h*interval '1 hour','[)') &&
      tstzrange(other_booking.rab_starts_at,other_booking.rab_starts_at+other_booking.duration_h*interval '1 hour','[)') AND
      (a.buddy_id=other_booking.buddy_id OR lower(x.role_label)=lower(y.role_label) OR a.rab_meeting_label IS DISTINCT FROM other_booking.rab_meeting_label))
    THEN RAISE EXCEPTION 'team_conflict'; END IF;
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
  IF EXISTS(SELECT FROM public.rab_plan_positions WHERE plan_id=p_id) THEN
    result:=result||jsonb_build_object('partialConsent',p_partial,'omittedRequired',(SELECT coalesce(jsonb_agg(pos.origin ORDER BY pos.origin),'[]')
      FROM public.rab_plan_positions pos WHERE pos.plan_id=p_id AND pos.origin=pos.booking_id AND pos.essential AND NOT EXISTS(
        SELECT FROM public.rab_plan_positions k WHERE k.plan_id=p_id AND k.origin=pos.origin AND k.booking_id=ANY(keep))));
  END IF;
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

CREATE FUNCTION public.rab_accept_team_role(p_actor uuid,p_plan uuid,p_booking uuid,p_token text) RETURNS void
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; p public.rab_service_plans;
BEGIN
  SELECT q.* INTO b FROM public.rent_buddy_bookings q JOIN public.rent_buddy_profiles bp ON bp.id=q.buddy_id
    WHERE q.id=p_booking AND bp.user_id=p_actor FOR UPDATE OF q;
  SELECT * INTO p FROM public.rab_service_plans WHERE id=p_plan AND kind='team' FOR UPDATE;
  IF p.id IS NULL OR b.id IS NULL OR b.status<>'requested' OR b.rab_quote_retired OR b.expires_at<=public.rab_rescue_now()
    OR p.state<>'review' OR NOT EXISTS(SELECT FROM public.rab_plan_positions WHERE plan_id=p_plan AND booking_id=p_booking)
    THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  IF public.rab_plan_view(p_actor,p_plan)->>'token' IS DISTINCT FROM p_token THEN RAISE EXCEPTION 'plan_changed'; END IF;
  UPDATE public.rab_plan_positions SET accepted_quote=b.rab_quote_version WHERE plan_id=p_plan AND booking_id=p_booking;
END $$;
REVOKE ALL ON FUNCTION public.rab_accept_team_role(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_accept_team_role(uuid,uuid,uuid,text) TO service_role;
CREATE OR REPLACE FUNCTION public.rab_plan_confirm(p_actor uuid,p_id uuid,p_token text,p_keep uuid[],p_total bigint,p_proofs jsonb)
RETURNS jsonb LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT public.rab_plan_confirm_selection(p_actor,p_id,p_token,p_keep,p_total,p_proofs,false);
$$;
CREATE OR REPLACE FUNCTION public.rab_plan_create(p_actor uuid,p_id uuid,p_kind text,p_anchor uuid,p_others uuid[],p_retained bigint)
RETURNS uuid LANGUAGE sql SET search_path=pg_catalog,public AS $$
  SELECT public.rab_plan_create_roles(p_actor,p_id,p_kind,p_anchor,p_others,p_retained,NULL);
$$;
REVOKE ALL ON FUNCTION public.rab_plan_confirm_selection(uuid,uuid,text,uuid[],bigint,jsonb,boolean),
  public.rab_plan_create_roles(uuid,uuid,text,uuid,uuid[],bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_plan_confirm_selection(uuid,uuid,text,uuid[],bigint,jsonb,boolean),
  public.rab_plan_create_roles(uuid,uuid,text,uuid,uuid[],bigint,jsonb) TO service_role;
COMMIT;
