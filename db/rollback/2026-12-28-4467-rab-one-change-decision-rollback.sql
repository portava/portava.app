-- Rollback of artifacts/api-server/src/migrations/4467_rab_one_change_decision.sql.
--
-- It removes the two functions that raise and answer a change with the two that they ask, and the rule of one open request
-- for each field, and puts 4372's rab_suggest_booking_changes back. The API that belongs to 4467 then refuses to raise or
-- answer a change (503). An older API works again with the faults that 4467 describes: two answers at once are both taken,
-- and a request past its deadline can be accepted. Close Rent a Buddy for that time (rent_buddy_enabled off).
--
-- It refuses when one of the five functions is no longer a text of 4467: a later migration changed it, undo that one first.
-- Two of them have a second text, from before a new price also set what is due in cash and in the app.
--
-- Not undone: answers that were given, and requests that 4467 closed. Afterwards 4467 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regprocedure('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)') IS NULL THEN
    RAISE EXCEPTION '4467 is not installed';
  END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)',ARRAY['fa061dafd6b8f5b93b35970bfa2e093b','42ae21a21e1271e84024e26d80fe18cf']),
      ('public.rab_raise_booking_change(uuid,uuid,text,jsonb,text)',ARRAY['ea106807f35c4c2d6a287ad69e350bbd']),
      ('public.rab_change_is_current(public.rent_buddy_bookings,text,jsonb)',ARRAY['944f9899f38e6075c39b7f951cc1776e']),
      ('public.rab_change_refusal(public.rent_buddy_bookings,text,jsonb,timestamptz)',ARRAY['3e765bb601edde29dc44254f3d6ed996','03499aebd912e01307d008490bc63591']),
      ('public.rab_suggest_booking_changes(uuid,uuid,uuid,uuid,integer,jsonb,text)',ARRAY['02d5db4803d51bf2e4117eb044cd18bc'])) v(name,texts) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NULL OR installed<>ALL(known.texts) THEN
      RAISE EXCEPTION '% is not the text of 4467 (found %): undo what changed it later first',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;
DROP INDEX public.buddy_booking_change_requests_one_open;
DROP FUNCTION public.rab_decide_booking_change(uuid, uuid, uuid, text, text, jsonb);
DROP FUNCTION public.rab_raise_booking_change(uuid, uuid, text, jsonb, text);
DROP FUNCTION public.rab_change_is_current(public.rent_buddy_bookings, text, jsonb);
DROP FUNCTION public.rab_change_refusal(public.rent_buddy_bookings, text, jsonb, timestamptz);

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

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.rab_suggest_booking_changes(uuid,uuid,uuid,uuid,integer,jsonb,text)'::regprocedure)
     <>'5f6ca324ca8688737e509c1c5f0571b0' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4467 rollback): rab_suggest_booking_changes is not the text of 4372';
  END IF;
  -- Clear the receipt in the same transaction, so that the file can be installed again.
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4467_rab_one_change_decision.sql';
  END IF;
END
$post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
