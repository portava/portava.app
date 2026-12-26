-- Rollback of 4374: restores the exact definitions of 4209, 4215, 4218 and 4372 and 4306's trigger name.
-- Deploy the previous API first (the current one requires 4374 for these answers), then run this
-- before any rollback of 4373 or 4372. Existing booking decisions stay intact.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('public.rab_plan_accept(uuid,uuid,text,jsonb)','ee1807c4b150b0ad1e27bef7c16a792c3814dc03377593da3dd60cc8854e68a9'),
    ('public.rab_plan_confirm_selection(uuid,uuid,text,uuid[],bigint,jsonb,boolean)','40bbf4973822ecd58a023ec7041def604779b9c3734d807c94823c08edf2c658'),
    ('public.rab_accept_team_role(uuid,uuid,uuid,text)','d46d80e5bed2c85d5b91125a0da606683fbc6118f32799b65e21ddb87159117f'),
    ('public.rab_owner_action(uuid,uuid,uuid,text,jsonb)','84718eda1c7691557192d2aee3d1b7af75eec4bd7dbd5cf6b87f4fb15365c596'),
    ('public.rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)','a49c206e66838b7d5572a9bd74ead58371c8c4415973c0088c1e862363e6e2b9')) v(owner,body) LOOP
    IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=to_regprocedure(item.owner)) IS DISTINCT FROM item.body THEN
      RAISE EXCEPTION 'Unexpected installed definition for %',item.owner;
    END IF;
  END LOOP;
  IF NOT EXISTS(SELECT FROM pg_trigger WHERE tgrelid='public.rent_buddy_bookings'::regclass AND tgname='rab_use_cash_response' AND tgfoid='public.rab_apply_cash_response()'::regprocedure) THEN
    RAISE EXCEPTION 'Unexpected cash response trigger';
  END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION public.rab_plan_accept(p_actor uuid,p_id uuid,p_token text,p_proof jsonb) RETURNS jsonb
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

CREATE OR REPLACE FUNCTION public.rab_plan_confirm_selection(p_actor uuid,p_id uuid,p_token text,p_keep uuid[],p_total bigint,p_proofs jsonb,p_partial boolean)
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

CREATE OR REPLACE FUNCTION public.rab_accept_team_role(p_actor uuid,p_plan uuid,p_booking uuid,p_token text) RETURNS void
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

CREATE OR REPLACE FUNCTION public.rab_owner_action(p_issuer uuid,p_booking uuid,p_id uuid,p_action text,p_proof jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; op public.rab_owner_operations; view jsonb; result jsonb;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  view:=public.rab_owner_review(p_issuer,p_booking);
  SELECT * INTO op FROM public.rab_owner_operations WHERE id=p_id AND booking_id=p_booking AND issuer=p_issuer FOR UPDATE;
  -- An unobserved reservation could still arrive; an empty read is never definitive absence.
  IF NOT FOUND THEN
    IF p_action='fence' THEN
      INSERT INTO public.rab_owner_absences(issuer,booking_id,operation) VALUES(p_issuer,p_booking,p_id) ON CONFLICT DO NOTHING;
    END IF;
    RETURN jsonb_build_object('operation',p_id,'state',CASE WHEN EXISTS(SELECT FROM public.rab_owner_absences
      WHERE issuer=p_issuer AND booking_id=p_booking AND operation=p_id) THEN 'no_effect' ELSE 'unknown' END);
  END IF;
  IF p_action='fence' AND op.state='held' THEN
    UPDATE public.rab_owner_operations SET state='no_effect' WHERE id=p_id RETURNING * INTO op;
  ELSIF p_action='execute' AND op.state='held' THEN
    IF op.review IS DISTINCT FROM view->>'review' OR view->>'accepted' IS DISTINCT FROM 'true' OR b.status<>'requested'
      OR op.valid_until<=public.rab_rescue_now() THEN RAISE EXCEPTION 'fresh_payer_approval_required'; END IF;
    UPDATE public.rab_owner_operations SET state='executing' WHERE id=p_id;
    result:=public.rab_quote_action(op.payer,b.id,op.buddy,op.quote,op.generation,'confirm','coord/'||op.id,
      (p_proof->>'version')::bigint,(p_proof->>'validUntil')::bigint,(p_proof->>'provider')::bigint,p_proof->'party');
    UPDATE public.rab_owner_operations SET state='confirmed',receipt=result->'receipt' WHERE id=p_id RETURNING * INTO op;
    view:=public.rab_owner_review(p_issuer,p_booking);
  ELSIF p_action NOT IN ('read','execute','fence') THEN RAISE EXCEPTION 'invalid_action'; END IF;
  RETURN jsonb_build_object('operation',op.id,'effect',op.effect,'state',op.state,'receipt',op.receipt,
    'currentStatus',view->>'status','currentGeneration',view->'terms'->'generation','currentlyActive',view->'active');
END $$;

CREATE OR REPLACE FUNCTION public.rab_answer_open_request(
  p_actor uuid, p_booking uuid, p_buddy uuid, p_traveler uuid, p_action text, p_decline_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  b public.rent_buddy_bookings;
  profile public.rent_buddy_profiles;
  closes timestamptz;
  at_write timestamptz;
  decided timestamptz;
BEGIN
  IF p_action IS NULL OR p_action NOT IN ('accept','decline') OR p_actor IS NULL OR p_booking IS NULL OR p_buddy IS NULL THEN
    RETURN jsonb_build_object('outcome','invalid');
  END IF;
  -- The quoted owner's lock order: the Buddy profile, then the booking.
  SELECT * INTO profile FROM public.rent_buddy_profiles WHERE id = p_buddy FOR SHARE;
  IF NOT FOUND OR profile.user_id IS DISTINCT FROM p_actor THEN
    RETURN jsonb_build_object('outcome','not_found');
  END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR UPDATE;
  IF NOT FOUND OR b.buddy_id IS DISTINCT FROM p_buddy THEN
    RETURN jsonb_build_object('outcome','not_found');
  END IF;
  IF p_action = 'accept' AND (profile.status IS DISTINCT FROM 'active' OR profile.admin_status IS DISTINCT FROM 'active') THEN
    RETURN jsonb_build_object('outcome','forbidden','status',b.status);
  END IF;
  IF b.traveler_id IS DISTINCT FROM p_traveler THEN
    RETURN jsonb_build_object('outcome','party_changed','status',b.status);
  END IF;
  IF b.rab_quote_version IS NOT NULL THEN
    RETURN jsonb_build_object('outcome','quote_owned','status',b.status);
  END IF;
  IF b.status::text NOT IN ('pending','requested') THEN
    RETURN jsonb_build_object('outcome','invalid_transition','status',b.status);
  END IF;
  closes := public.rab_answer_window_closes_at(b.expires_at, b.rab_starts_at, b.booking_date);
  at_write := clock_timestamp();
  IF b.rab_quote_retired IS TRUE OR NOT public.rab_answer_window_open(closes, at_write) THEN
    RETURN jsonb_build_object('outcome','request_expired','status',b.status,'closesAt',closes,'checkedAt',at_write);
  END IF;
  BEGIN
    IF p_action = 'accept' THEN
      UPDATE public.rent_buddy_bookings SET status = 'scheduled', confirmed_at = at_write, updated_at = at_write WHERE id = p_booking;
    ELSE
      UPDATE public.rent_buddy_bookings SET status = 'declined', decline_reason = p_decline_reason, updated_at = at_write WHERE id = p_booking;
    END IF;
    -- After the write and every wait it met: the decision instant.
    decided := clock_timestamp();
    IF NOT public.rab_answer_window_open(closes, decided) THEN
      RAISE EXCEPTION USING ERRCODE = 'RB005', MESSAGE = 'rab_answer_after_close';
    END IF;
  EXCEPTION WHEN SQLSTATE 'RB005' THEN
    RETURN jsonb_build_object('outcome','request_expired','status',b.status,'closesAt',closes,'checkedAt',clock_timestamp());
  END;
  RETURN jsonb_build_object('outcome','ok','fromStatus',b.status,'closesAt',closes,'decidedAt',decided);
END
$$;
ALTER TRIGGER rab_use_cash_response ON public.rent_buddy_bookings RENAME TO rab_apply_cash_response;
NOTIFY pgrst, 'reload schema';
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4374_rab_outer_write_deadline.sql';
COMMIT;
