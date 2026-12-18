-- RAB-05 · The Buddy answer window is decided at the write, by PostgreSQL's clock.
--
-- MIGRATION NUMBER: UNASSIGNED. Codex owns migration numbering. Install this file as
-- artifacts/api-server/src/migrations/<NNNN>_rab_answer_write_deadline.sql only after
-- Codex assigns <NNNN> against the final combined tree (see the delivery README).
-- Rollback: rab_answer_write_deadline.rollback.sql (drops exactly what this creates).
--
-- WHY. POST /rent-a-buddy/bookings/:id/accept, /decline and /suggest checked the
-- answer window with a JavaScript timestamp taken before they sent the write. A write
-- that then waited in PostgreSQL (a lock on rent_buddy_bookings, or on
-- buddy_booking_change_requests for a suggestion) committed after the deadline:
-- Accept returned 200 and scheduled the booking, Decline returned 200 and declined
-- it, and Suggest returned 201 and stored a proposal (claude-r5-final-review,
-- answer-boundary.log). Suggest also wrote one row per changed field in separate
-- statements, so a multi-field suggestion was not atomic.
--
-- WHAT. Two owners, used only by those three routes for UNQUOTED requests. Quoted
-- (exact-appointment) rows keep their existing owner, rab_quote_action, untouched.
-- Each owner:
--   1. locks the rows it decides on (the booking FOR UPDATE for an answer, FOR SHARE
--      for a suggestion), so the sweeper's expiry and every other status writer
--      serialize with it;
--   2. rechecks, under that lock, the actor, the Buddy, the traveller, the quote
--      revision, the status and the window (rab_answer_window_closes_at);
--   3. performs the write inside a sub-block; and
--   4. reads clock_timestamp() AGAIN AFTER the write. If the window closed while the
--      write waited, the sub-block raises RB005, which rolls back the write and every
--      trigger effect, and the owner returns {"outcome":"request_expired"}.
-- The request then stays waiting. The sweeper (lib/rentBuddyRequestSweeper.ts) stays
-- the only writer of `expired`, its request_expired event and the traveller's notice.
--
-- The window is lib/rentBuddyAnswerWindow.ts, unchanged: half-open, closing at the
-- earlier of expires_at and the service limit (rab_starts_at, else the midnight after
-- booking_date at UTC-12). An answer is possible strictly before the close: at the
-- close itself it is refused. A row with neither a deadline nor a service time has no
-- close. A confirmed or scheduled booking has no answer window: a suggestion on it is
-- unchanged here. Rescue cutoffs (rab_guard_late_rescue, rab_rescue_now) are not
-- touched.
BEGIN;

-- The close, as lib/rentBuddyAnswerWindow.ts answerWindowClosesAtMs computes it.
CREATE OR REPLACE FUNCTION public.rab_answer_window_closes_at(
  p_expires_at timestamptz, p_starts_at timestamptz, p_service_date date)
RETURNS timestamptz LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT least(p_expires_at,
    coalesce(p_starts_at, ((p_service_date + 1)::timestamp AT TIME ZONE 'UTC') + interval '12 hours'))
$$;
COMMENT ON FUNCTION public.rab_answer_window_closes_at(timestamptz, timestamptz, date) IS
  'RAB-05: the Buddy answer window closes at the earlier of the deadline and the service limit (rab_starts_at, else the midnight after the service date at UTC-12). NULL means no close.';

-- Half-open: open strictly before the close.
CREATE OR REPLACE FUNCTION public.rab_answer_window_open(p_closes_at timestamptz, p_at timestamptz)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
  SELECT p_closes_at IS NULL OR p_at < p_closes_at
$$;
COMMENT ON FUNCTION public.rab_answer_window_open(timestamptz, timestamptz) IS
  'RAB-05: true strictly before the close; false at the close itself and after it.';

-- Accept or decline an unquoted waiting request.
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
COMMENT ON FUNCTION public.rab_answer_open_request(uuid, uuid, uuid, uuid, text, text) IS
  'RAB-05: the write owner of Accept/Decline for an unquoted waiting Buddy request. Rechecks actor, Buddy, traveller, quote, status and window under the booking lock and again by clock_timestamp() after the write; a late write is rolled back and reported as request_expired.';

-- Suggest changes to an unquoted or quoted booking, all fields in one statement.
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
BEGIN
  IF p_actor IS NULL OR p_booking IS NULL OR jsonb_typeof(p_changes) IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('outcome','invalid');
  END IF;
  -- FOR SHARE: the sweeper's expiry and Accept/Decline (which update the booking) wait
  -- for this decision; concurrent suggestions do not wait for each other.
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR SHARE;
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
  BEGIN
    INSERT INTO public.buddy_booking_change_requests (booking_id, requested_by, change_field, current_value, proposed_value, reason)
    SELECT p_booking, p_actor, e.c->>'field', coalesce(e.c->'current','{}'::jsonb), coalesce(e.c->'proposed','{}'::jsonb), p_reason
      FROM jsonb_array_elements(p_changes) WITH ORDINALITY AS e(c, n)
     ORDER BY e.n;
    GET DIAGNOSTICS stored = ROW_COUNT;
    decided := clock_timestamp();
    IF awaiting AND NOT public.rab_answer_window_open(closes, decided) THEN
      RAISE EXCEPTION USING ERRCODE = 'RB005', MESSAGE = 'rab_answer_after_close';
    END IF;
  EXCEPTION WHEN SQLSTATE 'RB005' THEN
    RETURN jsonb_build_object('outcome','request_expired','status',b.status,'closesAt',closes,'checkedAt',clock_timestamp());
  END;
  RETURN jsonb_build_object('outcome','ok','status',b.status,'stored',stored,'closesAt',closes,'decidedAt',decided);
END
$$;
COMMENT ON FUNCTION public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text) IS
  'RAB-05: the write owner of Suggest. One INSERT for every changed field; for a waiting request the window is rechecked under the booking lock and again by clock_timestamp() after the insert, and a late insert is rolled back and reported as request_expired.';

REVOKE ALL ON FUNCTION public.rab_answer_window_closes_at(timestamptz, timestamptz, date) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rab_answer_window_open(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rab_answer_open_request(uuid, uuid, uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rab_answer_window_closes_at(timestamptz, timestamptz, date) TO service_role;
GRANT EXECUTE ON FUNCTION public.rab_answer_window_open(timestamptz, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION public.rab_answer_open_request(uuid, uuid, uuid, uuid, text, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
