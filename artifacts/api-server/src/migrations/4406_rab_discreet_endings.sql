-- 4406_rab_discreet_endings.sql (provisional number)
-- Nobody may read from the way a Buddy session ended that the other person used the safety exit.
--
-- 1. THE NOTICE WAITS. Every ending of a session, and every later closing of a booking that waited
--    for the traveller, writes one row in rab_ending_notices, in the transaction of the ending. The
--    server (src/lib/rentBuddyEndingNotices.ts) sends from that row when it is 15 minutes old: the
--    notice, the stamp notices, the chat message, the card and the archiving. The row says which
--    status the booking reached. It does not say how, and no ending has a path of its own. The row
--    is deleted when it has been handled. One that keeps failing is tried after 2, 4, 8 … minutes, at
--    last every 6 hours, and the health page counts it. "told" says that the notices are out and only
--    the chat is left. A handoff is excluded: it has never sent any of these.
--
-- 2. SERVICE PLANS. rab_plan_end_segment() held the money and took the Buddy out of the chat because
--    of the safety flag alone. After the full booked time only a safety exit did that, so both were a
--    sign. Now the visible state follows from facts that ordinary endings have too: the session ended
--    before the booked time, or it is in dispute. A safety exit after the full booked time looks like
--    an ordinary ending, and its money is held in rab_internal_holds, which no person of the booking
--    can read.
--      * While that hold is open no payment of the booking can be put into a payout (trigger below),
--        whichever server is running. Finance has the case in its queue.
--      * Finance keeps the full amount: the hold ends and nothing the two people can read changes.
--      * Finance decides another amount: the case becomes the visible review that exists today.
--      * The date of the next update that Finance sets is shown to the two people only when there is
--        something they can see at that moment (a cash report, a bank dispute, a review), or the hold
--        is over. A date set earlier stays with Finance, whatever happens later (shown_update).
--    No amount is changed by this file.
--
-- ORDER OF RELEASE. This file first, then the server, on the same day. The old server still sends at
-- once; what it ended in its last 15 minutes is sent a second time by the new one at most in the chat
-- (the notice itself is recognised as a duplicate). A new server without this file refuses to read the
-- two tables and sends nothing about an ending.
--
-- EXISTING ROWS are not changed. Endings under review today stay under review.
-- Safe to run again. Rollback: db/rollback/2026-12-19-4406-rab-discreet-endings-rollback.sql, which
-- turns open internal holds into visible ones, so that no money becomes free.
BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE IF NOT EXISTS public.rab_ending_notices(
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE CASCADE,
  ended_status text NOT NULL CHECK(ended_status IN ('completed','completed_pending_traveler_confirmation')),
  from_session boolean NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now()+interval '15 minutes',
  lease uuid,
  attempts smallint NOT NULL DEFAULT 0,
  told boolean NOT NULL DEFAULT false,
  UNIQUE(booking_id,from_session)
);
CREATE INDEX IF NOT EXISTS rab_ending_notices_due ON public.rab_ending_notices(available_at,id);
COMMENT ON TABLE public.rab_ending_notices IS
  'What the two people of a Buddy booking are told 15 minutes after it ended, the same for every ending. One row for each ending, deleted when handled.';

-- released_by and reference are the administrator's decision, as in rab_segment_decisions.
CREATE TABLE IF NOT EXISTS public.rab_internal_holds(
  booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id),
  opened_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  released_by uuid,
  reference text CHECK(length(trim(reference)) BETWEEN 1 AND 500),
  outcome text CHECK(outcome IN ('released','opened')),
  shown_update timestamptz,
  CHECK((released_at IS NULL)=(outcome IS NULL) AND (released_at IS NULL)=(released_by IS NULL) AND (released_at IS NULL)=(reference IS NULL))
);
COMMENT ON TABLE public.rab_internal_holds IS
  'Money that Finance must look at before it is paid out, while the two people of the booking see an ordinary ending. For administrators only: never join it into anything a person of the booking can read.';
COMMENT ON COLUMN public.rab_internal_holds.shown_update IS
  'The date of the next update as the two people may read it. Empty until Finance sets one while there is something they can see.';

ALTER TABLE public.rab_ending_notices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_internal_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_ending_notices,public.rab_internal_holds FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,DELETE ON public.rab_ending_notices TO service_role;
GRANT UPDATE(available_at,lease,attempts,told) ON public.rab_ending_notices TO service_role;
GRANT SELECT,INSERT ON public.rab_internal_holds TO service_role;
GRANT UPDATE(released_at,released_by,reference,outcome) ON public.rab_internal_holds TO service_role;

CREATE OR REPLACE FUNCTION public.rab_queue_ending_notice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status IN ('completed','completed_pending_traveler_confirmation')
    AND OLD.status IN ('in_progress','completed_pending_traveler_confirmation') AND NEW.status<>OLD.status
    AND NOT (OLD.status='in_progress' AND NEW.rab_assignment_ended_at IS NOT NULL) THEN
    INSERT INTO public.rab_ending_notices(booking_id,ended_status,from_session) VALUES(NEW.id,NEW.status::text,OLD.status='in_progress')
      ON CONFLICT (booking_id,from_session) DO UPDATE SET ended_status=excluded.ended_status,available_at=excluded.available_at,lease=NULL,attempts=0,told=false;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS rab_queue_ending_notice ON public.rent_buddy_bookings;
CREATE TRIGGER rab_queue_ending_notice AFTER UPDATE OF status ON public.rent_buddy_bookings
  FOR EACH ROW EXECUTE FUNCTION public.rab_queue_ending_notice();

-- One page of what is due. Two servers never hold the same row; one that stops half-way gives it back after two
-- minutes, and each further attempt waits twice as long, at most 6 hours.
CREATE OR REPLACE FUNCTION public.rab_claim_ending_notices() RETURNS TABLE(id uuid,booking_id uuid,ended_status text,from_session boolean,lease uuid,told boolean,attempts smallint)
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  UPDATE public.rab_ending_notices n SET lease=gen_random_uuid(),attempts=least(n.attempts+1,30000),
    available_at=now()+least(interval '2 minutes'*power(2,least(n.attempts,12)),interval '6 hours')
  FROM (SELECT due.id FROM public.rab_ending_notices due WHERE due.available_at<=now()
    ORDER BY due.available_at,due.id LIMIT 20 FOR UPDATE SKIP LOCKED) page
  WHERE page.id=n.id RETURNING n.id,n.booking_id,n.ended_status,n.from_session,n.lease,n.told,n.attempts;
$$;

-- A payment under an internal hold cannot be put into a payout.
CREATE OR REPLACE FUNCTION public.rab_guard_internal_hold() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.payout_id IS NOT NULL AND NEW.payout_id IS DISTINCT FROM OLD.payout_id
    AND EXISTS(SELECT FROM public.rab_internal_holds h WHERE h.booking_id=NEW.booking_id AND h.released_at IS NULL)
    THEN RAISE EXCEPTION 'segment_payment_review_required'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS rab_guard_internal_hold ON public.rent_buddy_booking_payments;
CREATE TRIGGER rab_guard_internal_hold BEFORE UPDATE OF payout_id ON public.rent_buddy_booking_payments
  FOR EACH ROW EXECUTE FUNCTION public.rab_guard_internal_hold();

-- Is there a case that the two people can see? The same question for the Finance list and for the date.
CREATE OR REPLACE FUNCTION public.rab_case_is_visible(p_booking uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
  SELECT EXISTS(SELECT FROM public.rent_buddy_bookings b WHERE b.id=p_booking AND b.rab_settlement_hold)
    OR EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=p_booking AND p.state IN ('disputed','reversed'))
    OR EXISTS(SELECT FROM public.rab_segment_settlements settled WHERE settled.booking_id=p_booking AND public.rab_party_segment_balances(p_booking)->>'currentPaymentState'<>'current');
$$;

-- A date that Finance sets becomes the date the two people read only while they can see a case, or after the hold.
CREATE OR REPLACE FUNCTION public.rab_show_followup() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.rab_internal_holds h SET shown_update=NEW.next_update WHERE h.booking_id=NEW.booking_id
    AND (h.released_at IS NOT NULL OR public.rab_case_is_visible(NEW.booking_id));
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS rab_show_followup ON public.rab_finance_followups;
CREATE TRIGGER rab_show_followup AFTER INSERT OR UPDATE ON public.rab_finance_followups
  FOR EACH ROW EXECUTE FUNCTION public.rab_show_followup();

-- Finance decides an amount other than the agreed one. The server may not change a served segment, so this
-- does exactly that one change, and only for a booking that had an internal hold.
CREATE OR REPLACE FUNCTION public.rab_open_held_segment(p_booking uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS(SELECT FROM public.rab_internal_holds WHERE booking_id=p_booking AND outcome='opened')
    AND NOT EXISTS(SELECT FROM public.rab_segment_decisions WHERE booking_id=p_booking) THEN
    UPDATE public.rab_served_segments SET agreed_minor=NULL,reason='early_exit' WHERE booking_id=p_booking;
  END IF;
  UPDATE public.rent_buddy_bookings SET rab_settlement_hold=true WHERE id=p_booking AND NOT rab_settlement_hold
    AND EXISTS(SELECT FROM public.rab_internal_holds WHERE booking_id=p_booking);
END $$;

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
    -- Only facts that ordinary endings have too. Everything below can be seen by both people.
    review_settlement:=NEW.status='disputed' OR
      (NEW.rab_assignment_ended_at IS NULL AND finish<OLD.started_at+make_interval(secs=>coalesce(served_seconds,OLD.duration_h*3600)));
    INSERT INTO public.rab_served_segments VALUES(OLD.id,OLD.buddy_id,OLD.started_at,finish,
      CASE WHEN NOT review_settlement THEN NEW.reviewed_total_minor END,'USD',
      CASE WHEN review_settlement THEN 'early_exit' ELSE 'session_ended' END)
      ON CONFLICT (booking_id) DO NOTHING;
    -- The safety exit alone holds the money where only administrators see it.
    IF NEW.safety_status IS NOT DISTINCT FROM 'emergency' AND NOT review_settlement THEN
      INSERT INTO public.rab_internal_holds(booking_id) VALUES(OLD.id) ON CONFLICT (booking_id) DO NOTHING;
    END IF;
    IF review_settlement THEN
      UPDATE public.rab_service_plans SET state='review' WHERE state='applied' AND id IN
        (SELECT plan_id FROM public.rab_service_members WHERE booking_id=NEW.id AND role='date');
    END IF;
    IF review_settlement OR NEW.rab_handoff_started_at IS NOT NULL OR NEW.rab_assignment_ended_at IS NOT NULL THEN
      UPDATE public.rent_buddy_bookings SET rab_assignment_ended_at=finish,rab_settlement_hold=rab_settlement_hold OR review_settlement WHERE id=OLD.id;
      UPDATE public.message_thread_members SET left_at=finish WHERE thread_id=OLD.telegraph_thread_id
        AND user_id=(SELECT user_id FROM public.rent_buddy_profiles WHERE id=OLD.buddy_id) AND left_at IS NULL;
      UPDATE public.rab_trip_projections SET pending=true,
        retry_at=now()+CASE WHEN NEW.status='disputed' THEN interval '0' ELSE interval '15 minutes' END WHERE offer_id=NEW.id;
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
        AND b.status<>'disputed' AND NOT b.rab_settlement_hold THEN b.reviewed_total_minor END,'financeHold',b.rab_settlement_hold)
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
DECLARE b public.rent_buddy_bookings; s public.rab_served_segments; d public.rab_segment_decisions; h public.rab_internal_holds; statement jsonb;
BEGIN
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT * INTO s FROM public.rab_served_segments WHERE booking_id=p_booking;
  IF NOT FOUND OR p_admin IS NULL OR p_due IS NULL OR p_due NOT BETWEEN 0 AND b.reviewed_total_minor THEN RAISE EXCEPTION 'segment_terms_changed'; END IF;
  SELECT * INTO h FROM public.rab_internal_holds WHERE booking_id=p_booking FOR UPDATE;
  IF FOUND AND NOT b.rab_settlement_hold AND (h.released_at IS NULL OR h.outcome='released' AND (h.released_by,h.reference)=(p_admin,p_reference)) AND p_due=s.agreed_minor
    AND NOT EXISTS(SELECT FROM public.rab_segment_correction_terms WHERE booking_id=p_booking AND (tax_credit_minor<>0 OR commission_credit_minor<>0)) THEN
    -- Nothing changes for either person, so nothing is written where they can read it.
    UPDATE public.rab_internal_holds SET released_at=now(),released_by=p_admin,reference=p_reference,outcome='released'
      WHERE booking_id=p_booking AND released_at IS NULL;
    RETURN jsonb_build_object('bookingId',p_booking,'state','released','currency',s.currency,'originalMinor',b.reviewed_total_minor,
      'agreedMinor',s.agreed_minor,'dueMinor',p_due,'refundDueMinor',NULL);
  END IF;
  IF h.booking_id IS NOT NULL AND h.released_at IS NULL THEN
    UPDATE public.rab_internal_holds SET released_at=now(),released_by=p_admin,reference=p_reference,
      outcome=CASE WHEN p_due=s.agreed_minor THEN 'released' ELSE 'opened' END WHERE booking_id=p_booking;
    -- Another amount is a case both people take part in, as after any ending under review.
    PERFORM public.rab_open_held_segment(p_booking);
    SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking;
    SELECT * INTO STRICT s FROM public.rab_served_segments WHERE booking_id=p_booking;
  END IF;
  IF s.agreed_minor IS NOT NULL AND s.agreed_minor<>p_due THEN RAISE EXCEPTION 'segment_terms_changed'; END IF;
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
 SELECT jsonb_build_object('id',b.id,'booking_date',b.booking_date,'reviewed_total_minor',b.reviewed_total_minor,'rab_served_segments',jsonb_build_object('agreed_minor',s.agreed_minor,'currency',s.currency,'began_at',s.began_at,'ended_at',s.ended_at),
   'internal_hold',h.booking_id IS NOT NULL)
 FROM public.rent_buddy_bookings b JOIN public.rab_served_segments s ON s.booking_id=b.id LEFT JOIN public.rab_finance_followups f ON f.booking_id=b.id
   LEFT JOIN public.rab_internal_holds h ON h.booking_id=b.id AND h.released_at IS NULL
 WHERE h.booking_id IS NOT NULL OR public.rab_case_is_visible(b.id)
 -- The server shows 100. It leaves out the bookings of the person who asks, so it needs some more.
 ORDER BY f.next_update NULLS FIRST,b.booking_date,b.id LIMIT 250;
$function$;

CREATE OR REPLACE FUNCTION public.rab_party_segment_status(p_booking uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public'
AS $function$
 SELECT public.rab_party_segment_balances(p_booking)||jsonb_build_object('nextUpdate',(SELECT CASE WHEN h.booking_id IS NULL THEN f.next_update ELSE h.shown_update END
   FROM public.rab_finance_followups f LEFT JOIN public.rab_internal_holds h ON h.booking_id=f.booking_id WHERE f.booking_id=p_booking),
 'confirmedCorrectionCount',(SELECT count(*) FROM public.rab_finance_corrective_links WHERE booking_id=p_booking));
$function$;

REVOKE ALL ON FUNCTION public.rab_queue_ending_notice(),public.rab_claim_ending_notices(),public.rab_guard_internal_hold(),
  public.rab_case_is_visible(uuid),public.rab_show_followup(),public.rab_open_held_segment(uuid) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rab_claim_ending_notices(),public.rab_case_is_visible(uuid),public.rab_open_held_segment(uuid) TO service_role;

DO $post$
DECLARE bad text;
BEGIN
  SELECT string_agg(r||' '||p||' '||t,', ') INTO bad FROM unnest(ARRAY['anon','authenticated']) r,
    unnest(ARRAY['public.rab_ending_notices','public.rab_internal_holds']) t, unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) p
    WHERE has_table_privilege(r,t,p);
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4406): %',bad; END IF;
  SELECT string_agg(proname,', ') INTO bad FROM pg_proc WHERE pronamespace='public'::regnamespace
    AND proname IN ('rab_plan_view_before_settlement','rab_party_segment_status','rab_party_segment_balances','rab_segment_statement','rab_segment_statement_legacy')
    AND prosrc LIKE '%safety_status%';
  IF bad IS NOT NULL THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4406): % still reads the safety flag',bad; END IF;
END $post$;
COMMIT;
