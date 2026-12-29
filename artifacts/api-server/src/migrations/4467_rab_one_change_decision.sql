-- A change request of a Buddy booking gets one answer, and the booking changes in the same transaction or not at all.
-- Tested by src/test/db/rabOneChangeDecision.db.test.ts. Applied nowhere. Install before the API that calls it: without
-- these functions that API answers 503 to a raised or answered change, and changes nothing.
--
-- The API read the pending request, updated the booking and then wrote the answer by the id of the request alone:
--   1  Two answers at once both got 200. The later one won the request, whatever the booking had by then.
--   2  A failure between the two writes left new terms on the booking and the request still open.
--   3  expires_at was never read. A request from days ago was listed as pending, could be accepted and blocked a new one.
--   4  Two requests raised at once were both filed, because nothing but a read before the insert forbade it.
--   5  A new price changed the total alone. What was due in cash or in the app stayed at the old price.
--
-- rab_decide_booking_change   the only writer of an answer. It locks the Buddy's profile, the booking and the request, in
--   this order, which is the one of rab_answer_open_request (4372). Then it looks at the clock and checks who answers, that
--   the request is still open, and for an acceptance that the booking may change, still has the value that the request
--   recorded, and is not moved to a day that the Buddy has blocked. It looks at the blocked days and the clock again after
--   its last write: an answer that waited past the deadline, or while the Buddy blocked the day, is rolled back and refused.
--   A request is open strictly before expires_at. The history gets its line of the answer in the same transaction.
--   A waiting booking has the close of 4372 as well: its own deadline or the end of its day, whichever is earlier. An offer
--   that was taken back is not changed either. Otherwise a new date would open a booking again that is over.
--   Other writers take these locks in other orders (rab_set_turnover, rab_attach_booking_addons), and no one order suits all
--   of them. Of two that wait for each other PostgreSQL ends one, with nothing written, and the API asks once more.
--   A layover booking still goes through layover_buddy_accept_change (3894), inside the same transaction.
-- rab_raise_booking_change    files a request, one open request for each booking and field. It looks at the clock again after
--   that: a waiting booking that closed in the meantime takes none. An open request that nobody can accept any more, because
--   the booking has another value by now or cannot have the one that is asked for, is closed and does not stand in the way.
-- rab_suggest_booking_changes 4372's text, with these differences: suggestions for one booking now wait for each other, a
--   newer suggestion takes the place of an open one for the same field, whoever made that one, and the present value is
--   the one of the locked booking. The one that the API read could be old, and such a suggestion could never be accepted.
-- rab_change_refusal          what all three ask about the new value: a day that is over everywhere, 24:00 and a package that
--   this Buddy does not offer now (the rule of a new booking) are no terms, and a package that was bought with the booking (4222) is not exchanged.
--   A price that is paid, or is being paid, is not changed either.
-- rab_change_is_current       whether the booking still has the value that a request recorded.
-- Each of the three writes its line of the history itself. A reply that is lost takes none with it, and the API reads
-- afterwards what was filed.
--
-- `expired` stands for a request past its deadline, one that a newer suggestion replaced, and one that a new
-- request found and nobody could accept any more.
--
-- A request does not record the present meeting place, because an account deletion would not find it there (current_value
-- stays {}). One open request for each field is what keeps an old place from coming back.
--
-- A database may also carry an earlier function for approving a change, rb_approve_booking_change. Nothing here calls it, it
-- shares no name with these and it is left as it is.
--
-- Rows: open requests past their deadline become `expired`. Of several open ones for one field the newest stays open. Bookings are not touched: one whose price was changed before this file keeps the amounts of point 5.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4467-rab-one-change-decision-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE
  known record;
  installed text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass('public.rent_buddy_bookings') AND tgname='layover_buddy_booking_guard' AND tgdeferrable) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4467): install 3894 first';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.rent_buddy_bookings'::regclass AND attname='rab_experience_receipt' AND NOT attisdropped) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4467): install 4222 first';
  END IF;
  IF to_regclass('public.rent_buddy_booking_payments') IS NULL THEN RAISE EXCEPTION 'PRECONDITION FAILED (4467): install 3931 first'; END IF;
  -- Nothing is replaced or built on that is not the text this file was written for. Its own four functions may be missing, be
  -- there from an earlier run, or be the two texts of this file before point 5.
  FOR known IN SELECT * FROM (VALUES
      ('public.rab_suggest_booking_changes(uuid,uuid,uuid,uuid,integer,jsonb,text)',ARRAY['5f6ca324ca8688737e509c1c5f0571b0','02d5db4803d51bf2e4117eb044cd18bc']),
      ('public.layover_buddy_accept_change(uuid,uuid,uuid,text,timestamptz,timestamptz,jsonb)',ARRAY['ae60d035a9ca7b97878d8d76d12e4297']),
      ('public.rab_answer_window_closes_at(timestamptz,timestamptz,date)',ARRAY['9a109ea7b21d0c36f61df5121b550c45']),
      ('public.rab_answer_window_open(timestamptz,timestamptz)',ARRAY['cd3488b9940c5e815603fe4518cf2acf']),
      ('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)',ARRAY[NULL,'fa061dafd6b8f5b93b35970bfa2e093b','42ae21a21e1271e84024e26d80fe18cf']),
      ('public.rab_raise_booking_change(uuid,uuid,text,jsonb,text)',ARRAY[NULL,'ea106807f35c4c2d6a287ad69e350bbd']),
      ('public.rab_change_is_current(public.rent_buddy_bookings,text,jsonb)',ARRAY[NULL,'944f9899f38e6075c39b7f951cc1776e']),
      ('public.rab_change_refusal(public.rent_buddy_bookings,text,jsonb,timestamptz)',ARRAY[NULL,'3e765bb601edde29dc44254f3d6ed996','03499aebd912e01307d008490bc63591'])) v(name,texts) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF array_position(known.texts,installed) IS NULL THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4467): % is not a text this file knows (found %)',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;
LOCK TABLE public.buddy_booking_change_requests IN SHARE ROW EXCLUSIVE MODE;

-- Whether the booking still has the value that a request recorded. A meeting place is not recorded.
CREATE OR REPLACE FUNCTION public.rab_change_is_current(b public.rent_buddy_bookings, p_field text, p_recorded jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
BEGIN
  RETURN CASE p_field
    WHEN 'date' THEN p_recorded ? 'date' AND (p_recorded->>'date')::date IS NOT DISTINCT FROM b.booking_date
    WHEN 'start_time' THEN p_recorded ? 'start_time' AND (p_recorded->>'start_time')::time IS NOT DISTINCT FROM b.start_time
    WHEN 'duration_h' THEN p_recorded ? 'duration_h' AND (p_recorded->>'duration_h')::numeric IS NOT DISTINCT FROM b.duration_h
    WHEN 'service' THEN p_recorded ? 'service_id' AND (p_recorded->>'service_id')::uuid IS NOT DISTINCT FROM b.package_id
    WHEN 'price_usd' THEN p_recorded ? 'price_usd' AND (p_recorded->>'price_usd')::numeric IS NOT DISTINCT FROM b.total_usd
    ELSE p_field = 'meeting_place' END;
EXCEPTION WHEN data_exception THEN RETURN false;
END
$$;

-- Why the booking cannot get a proposed value, or NULL when it can.
CREATE OR REPLACE FUNCTION public.rab_change_refusal(b public.rent_buddy_bookings, p_field text, p_proposed jsonb, p_at timestamptz)
RETURNS text LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public AS $$
DECLARE
  usable boolean := false;
  package uuid;
BEGIN
  CASE p_field
    WHEN 'date' THEN
      IF p_proposed->>'date' ~ '^\d{4}-\d{2}-\d{2}$' THEN
        IF NOT public.rab_answer_window_open(public.rab_answer_window_closes_at(NULL, NULL, (p_proposed->>'date')::date), p_at) THEN RETURN 'day_over'; END IF;
        usable := true;
      END IF;
    WHEN 'start_time' THEN
      -- PostgreSQL also has the time 24:00, and rounds 23:59:60 or 23:59:59.9999999 up to it. The day has no such start.
      IF p_proposed->>'start_time' ~ '^\d{1,2}:\d{2}' THEN usable := (p_proposed->>'start_time')::time < '24:00'::time; END IF;
    WHEN 'duration_h' THEN
      usable := round((p_proposed->>'duration_h')::numeric, 1) > 0 AND round((p_proposed->>'duration_h')::numeric, 1) < 1000;
    WHEN 'service' THEN
      package := (p_proposed->>'service_id')::uuid;
      -- What was bought with the booking stays on it (rab_save_experience_receipt, 4222).
      IF b.rab_experience_receipt IS NOT NULL AND package IS DISTINCT FROM b.package_id THEN RETURN 'service_fixed'; END IF;
      IF package IS NOT NULL AND NOT EXISTS (SELECT FROM public.rent_buddy_packages WHERE id = package AND buddy_id = b.buddy_id AND is_active AND admin_review_status = 'approved') THEN RETURN 'service_not_offered'; END IF;
      usable := package IS NOT NULL;
    WHEN 'price_usd' THEN
      -- A price that is paid stays, and so does one that is being paid: cash that one of the two confirmed, or a payment that is not given up (4412).
      IF b.cash_balance_confirmed_by_buddy OR b.cash_balance_confirmed_by_traveler OR b.payment_status::text IN ('authorized','captured','partial','refunded')
         OR EXISTS (SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id = b.id AND (p.amount_captured_minor > 0 OR p.provider_cancel_owed
           OR p.state NOT IN ('canceled','failed') OR (p.intent_ref IS NOT NULL AND p.state <> 'canceled' AND p.intent_state IS DISTINCT FROM 'canceled'))) THEN RETURN 'price_settled'; END IF;
      usable := round((p_proposed->>'price_usd')::numeric, 2) >= 0 AND round((p_proposed->>'price_usd')::numeric, 2) < 100000000;
    WHEN 'meeting_place' THEN
      usable := jsonb_typeof(p_proposed->'meeting_place') = 'string' AND btrim(regexp_replace(p_proposed->>'meeting_place', '\s+', ' ', 'g')) <> '';
    ELSE usable := false;
  END CASE;
  RETURN CASE WHEN usable IS NOT TRUE THEN 'unusable' END;
EXCEPTION WHEN data_exception THEN RETURN 'unusable';
END
$$;

CREATE OR REPLACE FUNCTION public.rab_decide_booking_change(
  p_actor uuid, p_booking uuid, p_request uuid, p_decision text, p_note text DEFAULT NULL, p_layover jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  accepting boolean := p_decision = 'accept';
  buddy uuid;
  buddy_user uuid;
  b public.rent_buddy_bookings;
  c public.buddy_booking_change_requests;
  booking_closes timestamptz;
  at_write timestamptz;
  refusal text;
  new_date date;
  new_start time;
  new_hours numeric;
  new_package uuid;
  new_price numeric;
  new_place text;
  blocked text;
BEGIN
  IF p_actor IS NULL OR p_booking IS NULL OR p_request IS NULL OR p_decision IS NULL OR p_decision NOT IN ('accept','decline') THEN
    RETURN jsonb_build_object('outcome','invalid');
  END IF;
  SELECT buddy_id INTO buddy FROM public.rent_buddy_bookings WHERE id = p_booking;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  -- The guard of a layover booking locks the profile for itself after the booking, so that path takes it first.
  IF p_layover IS NULL THEN
    SELECT user_id INTO buddy_user FROM public.rent_buddy_profiles WHERE id = buddy FOR SHARE;
  ELSE
    SELECT user_id INTO buddy_user FROM public.rent_buddy_profiles WHERE id = buddy FOR UPDATE;
  END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  SELECT * INTO c FROM public.buddy_booking_change_requests WHERE id = p_request AND booking_id = p_booking FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  -- After every lock: the instant that decides.
  at_write := clock_timestamp();
  IF b.buddy_id IS DISTINCT FROM buddy THEN RETURN jsonb_build_object('outcome','stale'); END IF;
  IF p_actor IS DISTINCT FROM b.traveler_id AND p_actor IS DISTINCT FROM buddy_user THEN
    RETURN jsonb_build_object('outcome','forbidden');
  END IF;
  IF c.requested_by = p_actor THEN RETURN jsonb_build_object('outcome','own_request'); END IF;
  IF c.status IN ('approved','declined') THEN
    RETURN jsonb_build_object('outcome','decided','status',c.status);
  END IF;
  IF c.expires_at <= at_write THEN
    UPDATE public.buddy_booking_change_requests SET status = 'expired' WHERE id = c.id AND status = 'pending';
    RETURN jsonb_build_object('outcome','expired');
  END IF;
  IF c.status <> 'pending' THEN RETURN jsonb_build_object('outcome','stale'); END IF;

  IF accepting THEN
    IF b.status::text NOT IN ('pending','requested','confirmed','scheduled') THEN
      RETURN jsonb_build_object('outcome','invalid_transition','status',b.status);
    END IF;
    IF b.status::text IN ('pending','requested') THEN
      booking_closes := public.rab_answer_window_closes_at(b.expires_at, b.rab_starts_at, b.booking_date);
      IF b.rab_quote_retired IS TRUE OR NOT public.rab_answer_window_open(booking_closes, at_write) THEN
        RETURN jsonb_build_object('outcome','request_expired');
      END IF;
    END IF;
    -- The other of the two people asked for it, and both are still on the booking.
    IF c.requested_by IS NULL OR c.requested_by IS DISTINCT FROM (CASE WHEN p_actor = b.traveler_id THEN buddy_user ELSE b.traveler_id END) THEN
      RETURN jsonb_build_object('outcome','stale');
    END IF;
    IF NOT public.rab_change_is_current(b, c.change_field, c.current_value) THEN RETURN jsonb_build_object('outcome','stale'); END IF;
    refusal := public.rab_change_refusal(b, c.change_field, c.proposed_value, at_write);
    IF refusal IS NOT NULL THEN RETURN jsonb_build_object('outcome',refusal); END IF;
    CASE c.change_field
      WHEN 'date' THEN new_date := (c.proposed_value->>'date')::date;
      WHEN 'start_time' THEN new_start := (c.proposed_value->>'start_time')::time;
      WHEN 'duration_h' THEN new_hours := round((c.proposed_value->>'duration_h')::numeric, 1);
      WHEN 'service' THEN new_package := (c.proposed_value->>'service_id')::uuid;
      WHEN 'price_usd' THEN new_price := round((c.proposed_value->>'price_usd')::numeric, 2);
      ELSE new_place := btrim(regexp_replace(c.proposed_value->>'meeting_place', '\s+', ' ', 'g'));
    END CASE;
    IF new_date IS NOT NULL THEN
      SELECT e.exception_type::text INTO blocked FROM public.buddy_availability_exceptions e
       WHERE e.buddy_id = b.buddy_id AND e.exception_date <= new_date AND coalesce(e.end_date, e.exception_date) >= new_date LIMIT 1;
      IF FOUND THEN RETURN jsonb_build_object('outcome','buddy_unavailable','exceptionType',blocked); END IF;
    END IF;
    IF b.category = 'layover' AND c.change_field <> 'meeting_place' THEN
      IF p_layover IS NULL THEN RETURN jsonb_build_object('outcome','layover_not_certified'); END IF;
      -- The API certified the new time on top of these terms.
      IF (p_layover->>'date')::date IS DISTINCT FROM b.booking_date OR (p_layover->>'startTime')::time IS DISTINCT FROM b.start_time
         OR (p_layover->>'hours')::numeric IS DISTINCT FROM b.duration_h THEN
        RETURN jsonb_build_object('outcome','stale');
      END IF;
    END IF;
  END IF;

  BEGIN
    -- One statement for each field: some triggers fire on the columns that are named.
    IF NOT accepting THEN NULL;
    ELSIF b.category = 'layover' AND c.change_field <> 'meeting_place' THEN
      PERFORM public.layover_buddy_accept_change(b.id, c.id, p_actor, p_note,
        (p_layover->>'earliestStartsAt')::timestamptz, (p_layover->>'endsBy')::timestamptz, p_layover->'certification');
    ELSIF new_date IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET booking_date = new_date, updated_at = at_write WHERE id = b.id;
    ELSIF new_start IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET start_time = new_start, updated_at = at_write WHERE id = b.id;
    ELSIF new_hours IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET duration_h = new_hours, updated_at = at_write WHERE id = b.id;
    ELSIF new_package IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET package_id = new_package, updated_at = at_write WHERE id = b.id;
    -- The whole price is due in one place, as splitBookingPayment (PricingService.ts) has it for a new booking.
    ELSIF new_price IS NOT NULL THEN UPDATE public.rent_buddy_bookings SET total_usd = new_price, updated_at = at_write,
        deposit_usd = CASE WHEN b.payment_mode::text = 'full_in_app' THEN new_price ELSE 0 END,
        cash_balance_usd = CASE WHEN b.payment_mode::text = 'full_in_app' THEN 0 ELSE new_price END WHERE id = b.id;
    -- Where lib/rentBuddyMeetingPlace.ts placeChange writes it: a layover booking has it in the first line of its notes.
    ELSIF b.category = 'layover' AND starts_with(b.notes, 'Public meeting place: ') THEN
      UPDATE public.rent_buddy_bookings SET updated_at = at_write, notes = 'Public meeting place: ' || new_place || E'\n' ||
        CASE WHEN position(E'\n' IN b.notes) > 0 THEN substr(b.notes, position(E'\n' IN b.notes) + 1) ELSE '' END WHERE id = b.id;
    ELSE UPDATE public.rent_buddy_bookings SET rab_meeting_label = new_place, updated_at = at_write WHERE id = b.id;
    END IF;
    UPDATE public.buddy_booking_change_requests
       SET status = CASE WHEN accepting THEN 'approved' ELSE 'declined' END::public.rent_buddy_change_request_status,
           responded_by = p_actor, response_note = p_note, responded_at = at_write WHERE id = c.id;
    -- Here, not in the API: a reply that is lost on its way to the API takes no line of the history with it.
    INSERT INTO public.buddy_booking_events (booking_id, actor_user_id, event, from_status, to_status, metadata, created_at)
    VALUES (b.id, p_actor, CASE WHEN accepting THEN 'change_request_approved' ELSE 'change_request_declined' END, b.status, b.status,
      jsonb_build_object('change_request_id', c.id, 'change_field', c.change_field, 'decision', p_decision, 'response_note', p_note), at_write);
    -- 3894's deferred guard locks and checks a layover booking. Run it here, not at COMMIT, so its wait is counted.
    SET CONSTRAINTS public.layover_buddy_booking_guard IMMEDIATE;
    -- After the last write and every wait it met.
    IF new_date IS NOT NULL THEN
      SELECT e.exception_type::text INTO blocked FROM public.buddy_availability_exceptions e
       WHERE e.buddy_id = b.buddy_id AND e.exception_date <= new_date AND coalesce(e.end_date, e.exception_date) >= new_date LIMIT 1;
    END IF;
    at_write := clock_timestamp();
    IF c.expires_at <= at_write OR NOT public.rab_answer_window_open(booking_closes, at_write) THEN
      RAISE EXCEPTION USING ERRCODE = 'RB005', MESSAGE = 'rab_answer_after_close';
    END IF;
    IF blocked IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE = 'RB006', MESSAGE = 'rab_day_blocked_meanwhile'; END IF;
    IF new_date IS NOT NULL AND NOT public.rab_answer_window_open(public.rab_answer_window_closes_at(NULL, NULL, new_date), at_write) THEN
      RAISE EXCEPTION USING ERRCODE = 'RB007', MESSAGE = 'rab_day_over_meanwhile';
    END IF;
    SET CONSTRAINTS public.layover_buddy_booking_guard DEFERRED;
  EXCEPTION WHEN SQLSTATE 'RB005' THEN
    IF c.expires_at > at_write THEN RETURN jsonb_build_object('outcome','request_expired'); END IF;
    UPDATE public.buddy_booking_change_requests SET status = 'expired' WHERE id = c.id;
    RETURN jsonb_build_object('outcome','expired');
  WHEN SQLSTATE 'RB006' THEN RETURN jsonb_build_object('outcome','buddy_unavailable','exceptionType',blocked);
  WHEN SQLSTATE 'RB007' THEN RETURN jsonb_build_object('outcome','day_over');
  END;
  RETURN jsonb_build_object('outcome','ok','status',CASE WHEN accepting THEN 'approved' ELSE 'declined' END,'field',c.change_field,
    'requestedBy',c.requested_by,'bookingStatus',b.status,'decidedAt',at_write);
END
$$;
COMMENT ON FUNCTION public.rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb) IS
  'The one writer of an answer to a change request. Changes the booking and records the answer in one transaction, under the locks of profile, booking and request, and by clock_timestamp() after them. Every refusal changes no terms.';

CREATE OR REPLACE FUNCTION public.rab_raise_booking_change(
  p_actor uuid, p_booking uuid, p_field text, p_proposed jsonb, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  b public.rent_buddy_bookings;
  c public.buddy_booking_change_requests;
  booking_closes timestamptz;
  at_write timestamptz;
  refusal text;
BEGIN
  IF p_actor IS NULL OR p_booking IS NULL OR p_proposed IS NULL OR p_field IS NULL
     OR p_field NOT IN ('date','start_time','duration_h','service','price_usd') THEN
    RETURN jsonb_build_object('outcome','invalid');
  END IF;
  -- Requests for one booking wait for each other here.
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  at_write := clock_timestamp();
  IF p_actor IS DISTINCT FROM b.traveler_id
     AND NOT EXISTS (SELECT FROM public.rent_buddy_profiles WHERE id = b.buddy_id AND user_id = p_actor) THEN
    RETURN jsonb_build_object('outcome','forbidden');
  END IF;
  IF b.status::text NOT IN ('pending','requested','confirmed','scheduled') THEN
    RETURN jsonb_build_object('outcome','invalid_transition','status',b.status);
  END IF;
  IF b.status::text IN ('pending','requested') THEN
    booking_closes := public.rab_answer_window_closes_at(b.expires_at, b.rab_starts_at, b.booking_date);
    IF b.rab_quote_retired IS TRUE OR NOT public.rab_answer_window_open(booking_closes, at_write) THEN
      RETURN jsonb_build_object('outcome','request_expired');
    END IF;
  END IF;
  refusal := public.rab_change_refusal(b, p_field, p_proposed, at_write);
  IF refusal IS NOT NULL THEN RETURN jsonb_build_object('outcome',refusal); END IF;
  -- Past its deadline, about a value that the booking does not have any more, or for one that it cannot have: nobody can accept it.
  UPDATE public.buddy_booking_change_requests SET status = 'expired'
   WHERE booking_id = b.id AND change_field = p_field AND status = 'pending'
     AND (expires_at <= at_write OR NOT public.rab_change_is_current(b, change_field, current_value)
       OR public.rab_change_refusal(b, change_field, proposed_value, at_write) IS NOT NULL);
  IF EXISTS (SELECT FROM public.buddy_booking_change_requests WHERE booking_id = b.id AND change_field = p_field AND status = 'pending') THEN
    RETURN jsonb_build_object('outcome','open_request');
  END IF;
  BEGIN
    INSERT INTO public.buddy_booking_change_requests (booking_id, requested_by, change_field, current_value, proposed_value, reason)
    VALUES (b.id, p_actor, p_field, CASE p_field
        WHEN 'date' THEN jsonb_build_object('date', b.booking_date)
        WHEN 'start_time' THEN jsonb_build_object('start_time', b.start_time)
        WHEN 'duration_h' THEN jsonb_build_object('duration_h', b.duration_h)
        WHEN 'service' THEN jsonb_build_object('service_id', b.package_id)
        ELSE jsonb_build_object('price_usd', b.total_usd) END, p_proposed, p_reason)
    RETURNING * INTO c;
    INSERT INTO public.buddy_booking_events (booking_id, actor_user_id, event, from_status, to_status, metadata, created_at)
    VALUES (b.id, p_actor, 'change_request_raised', b.status, b.status,
      jsonb_build_object('change_field', p_field, 'proposed_value', p_proposed, 'change_request_id', c.id), at_write);
    IF NOT public.rab_answer_window_open(booking_closes, clock_timestamp()) THEN
      RAISE EXCEPTION USING ERRCODE = 'RB005', MESSAGE = 'rab_answer_after_close';
    END IF;
  EXCEPTION WHEN SQLSTATE 'RB005' THEN RETURN jsonb_build_object('outcome','request_expired');
  END;
  RETURN jsonb_build_object('outcome','ok','status',b.status,'request',to_jsonb(c));
END
$$;
COMMENT ON FUNCTION public.rab_raise_booking_change(uuid, uuid, text, jsonb, text) IS
  'Files a change request under the booking lock: one open request for each booking and field, with the present value as the booking has it.';

CREATE OR REPLACE FUNCTION public.rab_suggest_booking_changes(
  p_actor uuid, p_booking uuid, p_buddy uuid, p_traveler uuid, p_quote integer, p_changes jsonb, p_reason text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE
  b public.rent_buddy_bookings;
  buddy_user uuid;
  awaiting boolean;
  closes timestamptz;
  at_write timestamptz;
  decided timestamptz;
  stored integer;
  refusal text;
  asked jsonb;
BEGIN
  IF p_actor IS NULL OR p_booking IS NULL OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('outcome','invalid');
  END IF;
  -- The sweeper's expiry, Accept/Decline, the answer to a change and another suggestion wait for this decision.
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome','not_found'); END IF;
  SELECT user_id INTO buddy_user FROM public.rent_buddy_profiles WHERE id = b.buddy_id;
  IF b.buddy_id IS DISTINCT FROM p_buddy OR b.traveler_id IS DISTINCT FROM p_traveler
     OR (p_actor IS DISTINCT FROM b.traveler_id AND p_actor IS DISTINCT FROM buddy_user) THEN
    RETURN jsonb_build_object('outcome','party_changed','status',b.status);
  END IF;
  IF b.rab_quote_version IS DISTINCT FROM p_quote THEN
    RETURN jsonb_build_object('outcome','quote_changed','status',b.status);
  END IF;
  awaiting := b.status::text IN ('pending','requested');
  IF awaiting THEN
    closes := public.rab_answer_window_closes_at(b.expires_at, b.rab_starts_at, b.booking_date);
    at_write := clock_timestamp();
    IF b.rab_quote_retired IS TRUE OR NOT public.rab_answer_window_open(closes, at_write) THEN
      RETURN jsonb_build_object('outcome','request_expired','status',b.status,'closesAt',closes,'checkedAt',at_write);
    END IF;
  ELSIF b.status::text NOT IN ('confirmed','scheduled') THEN
    RETURN jsonb_build_object('outcome','invalid_transition','status',b.status);
  END IF;
  at_write := clock_timestamp();
  SELECT r.why INTO refusal FROM jsonb_array_elements(p_changes) AS e(c)
    CROSS JOIN LATERAL (SELECT public.rab_change_refusal(b, e.c->>'field', e.c->'proposed', at_write) AS why) r WHERE r.why IS NOT NULL LIMIT 1;
  IF refusal IS NOT NULL THEN RETURN jsonb_build_object('outcome',refusal,'status',b.status); END IF;
  BEGIN
    -- The newest suggestion for a field is the one that can be answered.
    UPDATE public.buddy_booking_change_requests SET status = 'expired'
     WHERE booking_id = p_booking AND status = 'pending' AND change_field IN (SELECT e.c->>'field' FROM jsonb_array_elements(p_changes) AS e(c));
    INSERT INTO public.buddy_booking_change_requests (booking_id, requested_by, change_field, current_value, proposed_value, reason)
    SELECT p_booking, p_actor, e.c->>'field', CASE e.c->>'field'
        WHEN 'date' THEN jsonb_build_object('date', b.booking_date)
        WHEN 'start_time' THEN jsonb_build_object('start_time', b.start_time)
        WHEN 'duration_h' THEN jsonb_build_object('duration_h', b.duration_h)
        ELSE '{}'::jsonb END, coalesce(e.c->'proposed','{}'::jsonb), p_reason
      FROM jsonb_array_elements(p_changes) WITH ORDINALITY AS e(c, n)
     ORDER BY e.n;
    GET DIAGNOSTICS stored = ROW_COUNT;
    -- A suggested place is not repeated here: it goes with its request when one of the two leaves.
    SELECT coalesce(jsonb_object_agg(e.c->>'field', e.c->'proposed'->(e.c->>'field')), '{}'::jsonb) INTO asked FROM jsonb_array_elements(p_changes) AS e(c);
    INSERT INTO public.buddy_booking_events (booking_id, actor_user_id, event, from_status, to_status, metadata, created_at)
    VALUES (b.id, p_actor, 'changes_suggested', b.status, b.status, jsonb_build_object('proposed_date', asked->'date',
      'proposed_time', asked->'start_time', 'proposed_duration_h', asked->'duration_h', 'message', p_reason), at_write);
    decided := clock_timestamp();
    IF awaiting AND NOT public.rab_answer_window_open(closes, decided) THEN
      RAISE EXCEPTION USING ERRCODE = 'RB005', MESSAGE = 'rab_answer_after_close';
    END IF;
  EXCEPTION WHEN SQLSTATE 'RB005' THEN
    RETURN jsonb_build_object('outcome','request_expired','status',b.status,'closesAt',closes,'checkedAt',clock_timestamp());
  END;
  RETURN jsonb_build_object('outcome','ok','status',b.status,'stored',stored,'recorded',true,'closesAt',closes,'decidedAt',decided);
END
$$;

REVOKE ALL ON FUNCTION public.rab_change_is_current(public.rent_buddy_bookings, text, jsonb),
  public.rab_change_refusal(public.rent_buddy_bookings, text, jsonb, timestamptz),
  public.rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb),
  public.rab_raise_booking_change(uuid, uuid, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rab_change_is_current(public.rent_buddy_bookings, text, jsonb),
  public.rab_change_refusal(public.rent_buddy_bookings, text, jsonb, timestamptz),
  public.rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb),
  public.rab_raise_booking_change(uuid, uuid, text, jsonb, text) TO service_role;

DO $rows$
DECLARE late integer; doubled integer;
BEGIN
  UPDATE public.buddy_booking_change_requests SET status = 'expired' WHERE status = 'pending' AND expires_at <= clock_timestamp();
  GET DIAGNOSTICS late = ROW_COUNT;
  UPDATE public.buddy_booking_change_requests c SET status = 'expired' FROM (
    SELECT id, row_number() OVER (PARTITION BY booking_id, change_field ORDER BY created_at DESC, id DESC) AS place
      FROM public.buddy_booking_change_requests WHERE status = 'pending') o WHERE c.id = o.id AND o.place > 1;
  GET DIAGNOSTICS doubled = ROW_COUNT;
  RAISE NOTICE '4467: % open request(s) past their deadline and % older one(s) for the same field closed', late, doubled;
END
$rows$;
CREATE UNIQUE INDEX IF NOT EXISTS buddy_booking_change_requests_one_open
  ON public.buddy_booking_change_requests (booking_id, change_field) WHERE status = 'pending';

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_suggest_booking_changes(uuid,uuid,uuid,uuid,integer,jsonb,text)'::regprocedure)<>'02d5db4803d51bf2e4117eb044cd18bc'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)'::regprocedure)<>'42ae21a21e1271e84024e26d80fe18cf'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_raise_booking_change(uuid,uuid,text,jsonb,text)'::regprocedure)<>'ea106807f35c4c2d6a287ad69e350bbd'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_change_is_current(public.rent_buddy_bookings,text,jsonb)'::regprocedure)<>'944f9899f38e6075c39b7f951cc1776e'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_change_refusal(public.rent_buddy_bookings,text,jsonb,timestamptz)'::regprocedure)<>'03499aebd912e01307d008490bc63591' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4467): a function was not written as expected';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('rab_decide_booking_change','rab_raise_booking_change','rab_suggest_booking_changes','rab_change_is_current','rab_change_refusal')
         AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid))
     OR NOT has_function_privilege('service_role','public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)','EXECUTE')
     OR NOT has_function_privilege('service_role','public.rab_raise_booking_change(uuid,uuid,text,jsonb,text)','EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4467): the server, and only the server, may run the change functions';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_index WHERE indexrelid='public.buddy_booking_change_requests_one_open'::regclass AND indisunique AND indisvalid
       AND pg_get_indexdef(indexrelid) LIKE '%(booking_id, change_field) WHERE (status = ''pending''%') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4467): one open request for each booking and field is not enforced';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
