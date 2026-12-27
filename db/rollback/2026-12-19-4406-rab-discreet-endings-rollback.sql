-- Rollback of 4406_rab_discreet_endings.sql.
-- Put the OLD server back first: the new one needs both tables and would send nothing about an ending.
-- What is waiting in rab_ending_notices is lost. Nothing is sent about those endings; the bookings are right.
-- Money that is held internally stays held: it becomes the visible review it was before 4406. From then on the
-- two people of such a booking can see a difference again, and every date of the next update that Finance set on
-- an internal hold, an ended one too. Decide the open cases first, and clear or move those dates, to avoid that:
--   SELECT booking_id, opened_at FROM public.rab_internal_holds WHERE released_at IS NULL;
BEGIN;
SET LOCAL lock_timeout='3s';
-- 4419 narrowed the trigger rab_show_followup. Installing 4406 again would widen it, and 4419 would then stop every
-- account deletion because its own check fails.
DO $order$ BEGIN
 IF to_regprocedure('public.account_booking_records_ready()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4419 before 4406'; END IF;
END $order$;
DROP TRIGGER IF EXISTS rab_queue_ending_notice ON public.rent_buddy_bookings;
DROP TRIGGER IF EXISTS rab_guard_internal_hold ON public.rent_buddy_booking_payments;
DROP TRIGGER IF EXISTS rab_show_followup ON public.rab_finance_followups;

UPDATE public.rab_served_segments s SET agreed_minor=NULL,reason='early_exit' FROM public.rab_internal_holds h
  WHERE h.booking_id=s.booking_id AND h.released_at IS NULL AND NOT EXISTS(SELECT FROM public.rab_segment_decisions d WHERE d.booking_id=s.booking_id);
UPDATE public.rent_buddy_bookings b SET rab_settlement_hold=true FROM public.rab_internal_holds h
  WHERE h.booking_id=b.id AND h.released_at IS NULL AND NOT b.rab_settlement_hold;

CREATE OR REPLACE FUNCTION public.rab_plan_end_segment()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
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
END $function$;

CREATE OR REPLACE FUNCTION public.rab_plan_view_before_settlement(p_actor uuid, p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
 SET "TimeZone" TO 'UTC'
AS $function$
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
END $function$;

CREATE OR REPLACE FUNCTION public.rab_decide_segment(p_admin uuid, p_booking uuid, p_due bigint, p_reference text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE b public.rent_buddy_bookings; s public.rab_served_segments; d public.rab_segment_decisions; statement jsonb;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking;
  IF NOT FOUND OR p_admin IS NULL OR p_due IS NULL OR p_due NOT BETWEEN 0 AND b.reviewed_total_minor OR
    (s.agreed_minor IS NOT NULL AND s.agreed_minor<>p_due) THEN RAISE EXCEPTION 'segment_terms_changed'; END IF;
  SELECT * INTO d FROM public.rab_segment_decisions WHERE booking_id=p_booking;
  IF FOUND THEN
    IF (d.due_minor,d.reference) IS DISTINCT FROM (p_due,p_reference) THEN RAISE EXCEPTION 'decision_conflict'; END IF;
  ELSE
    IF NOT b.rab_settlement_hold THEN RAISE EXCEPTION 'segment_not_under_review'; END IF;
    INSERT INTO public.rab_segment_decisions(booking_id,decided_by,reference,due_minor,currency) VALUES(p_booking,p_admin,p_reference,p_due,s.currency);
  END IF;
  statement:=public.rab_segment_statement(p_booking);
  IF statement->>'state'='balanced' THEN
    statement:=statement||jsonb_build_object('state','reconciled','reconciledAt',now());
    INSERT INTO public.rab_segment_settlements VALUES(p_booking,now(),statement);
    UPDATE public.rent_buddy_bookings SET rab_settlement_hold=false WHERE id=p_booking;
  END IF;
  RETURN statement;
END $function$;

CREATE OR REPLACE FUNCTION public.rab_finance_queue()
 RETURNS SETOF jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT jsonb_build_object('id',b.id,'booking_date',b.booking_date,'reviewed_total_minor',b.reviewed_total_minor,'rab_served_segments',jsonb_build_object('agreed_minor',s.agreed_minor,'currency',s.currency,'began_at',s.began_at,'ended_at',s.ended_at))
 FROM public.rent_buddy_bookings b JOIN public.rab_served_segments s ON s.booking_id=b.id LEFT JOIN public.rab_finance_followups f ON f.booking_id=b.id
 WHERE b.rab_settlement_hold OR EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=b.id AND p.state IN ('disputed','reversed')) OR
   EXISTS(SELECT FROM public.rab_segment_settlements settled WHERE settled.booking_id=b.id AND public.rab_party_segment_balances(b.id)->>'currentPaymentState'<>'current')
 ORDER BY f.next_update NULLS FIRST,b.booking_date,b.id LIMIT 100;
$function$;

CREATE OR REPLACE FUNCTION public.rab_party_segment_status(p_booking uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT public.rab_party_segment_balances(p_booking)||jsonb_build_object('nextUpdate',(SELECT next_update FROM public.rab_finance_followups WHERE booking_id=p_booking),
 'confirmedCorrectionCount',(SELECT count(*) FROM public.rab_finance_corrective_links WHERE booking_id=p_booking));
$function$;

DROP FUNCTION IF EXISTS public.rab_queue_ending_notice();
DROP FUNCTION IF EXISTS public.rab_claim_ending_notices();
DROP FUNCTION IF EXISTS public.rab_guard_internal_hold();
DROP FUNCTION IF EXISTS public.rab_open_held_segment(uuid);
DROP FUNCTION IF EXISTS public.rab_show_followup();
DROP FUNCTION IF EXISTS public.rab_case_is_visible(uuid);
DROP TABLE IF EXISTS public.rab_ending_notices;
DROP TABLE IF EXISTS public.rab_internal_holds;
-- Clear only this receipt in the same transaction so a later replay can reinstall it.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4406_rab_discreet_endings.sql';
  END IF;
END $$;
COMMIT;
