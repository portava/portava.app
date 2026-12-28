-- Rollback of artifacts/api-server/src/migrations/4470_meetup_confirm_and_invite_link.sql.
--
-- The server may run on: without confirm_meetup_time it confirms with separate writes, as it does before 4470, and without
-- count_event_share_link_use it counts a use by comparing with what it read. Without seat_approved_guest and
-- queue_approved_guest it stores the place of an approved guest itself, and without leave_event it ends a place and then
-- records that. The faults come back with this: two confirmations at once can leave two confirmed times, an invite link
-- that was revoked while somebody was joining still lets them in, and a guest who leaves an event or its queue while an
-- approval is under way can be put back.
-- It refuses when a function is no longer the text of 4470: a later migration changed it, undo that one first.
--
-- Not undone: a second confirmed time that 4470 made a proposed one again. Which one that was is not recorded, and the
-- meetup starts at the time that kept the mark. Nothing else was stored. Afterwards 4470 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regprocedure('public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)') IS NULL THEN
    RAISE EXCEPTION '4470 is not installed';
  END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.claim_invite_link_slot_for_user(uuid,uuid)','d0fd8f01b1f51df3fc69d6b22601b5ec'),
      ('public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz)','e2fd1476a16ad62e57022e7834536074'),
      ('public.count_event_share_link_use(uuid)','f3c2a0ca95104c3f215969c2e2872fc8'),
      ('public.approved_place_ended(uuid,uuid,timestamptz)','d51375de7360f7435a3991f6e81c5dd3'),
      ('public.leave_event(uuid,uuid,boolean)','485dd5fc19d538eb5ff94e2f11bcec4a'),
      ('public.queue_approved_guest(uuid,uuid,timestamptz,uuid)','22257c876e49055e00e7460c4812d931'),
      ('public.seat_approved_guest(uuid,uuid,timestamptz,uuid)','12cc7ce5dd2aa6ce8eda1ebb525c8c45'),
      ('public.trip_members_link_still_open()','645467639b53991a2cd1506816fe778c')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION '% is not the text of 4470 (found %): undo what changed it later first',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;
DROP TRIGGER trip_members_open_link_guard ON public.trip_members;
DROP FUNCTION public.trip_members_link_still_open();
DROP FUNCTION public.confirm_meetup_time(uuid,uuid,timestamptz,timestamptz);
DROP FUNCTION public.count_event_share_link_use(uuid);
DROP FUNCTION public.seat_approved_guest(uuid,uuid,timestamptz,uuid);
DROP FUNCTION public.queue_approved_guest(uuid,uuid,timestamptz,uuid);
DROP FUNCTION public.leave_event(uuid,uuid,boolean);
DROP FUNCTION public.approved_place_ended(uuid,uuid,timestamptz);
DROP INDEX public.meetup_time_options_one_confirmed;

-- The text of 0115.
CREATE OR REPLACE FUNCTION public.claim_invite_link_slot_for_user(
  p_link_id uuid,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_trip_id       uuid;
  v_max_members   integer;
  v_member_count  bigint;
  v_updated_count integer;
BEGIN
  -- If an attempt row already exists this user previously claimed a slot that
  -- was never cleaned up (partial failure).  Signal the caller to retry the
  -- member insert without consuming another slot.
  IF EXISTS (
    SELECT 1 FROM trip_invite_link_attempts
    WHERE link_id = p_link_id AND user_id = p_user_id
  ) THEN
    RETURN 'already_attempted';
  END IF;

  -- Fast-path: if the trip already has max_members accepted members, skip the
  -- slot claim and INSERT attempt entirely.  This is a point-in-time read
  -- inside this transaction — it is an optimisation, not the atomic guard.
  -- The BEFORE INSERT trigger on trip_members is the authoritative gate.
  SELECT l.trip_id, t.max_members
  INTO   v_trip_id, v_max_members
  FROM   trip_invite_links l
  JOIN   trips t ON t.id = l.trip_id
  WHERE  l.id = p_link_id;

  IF NOT FOUND THEN
    -- Link deleted between handler's SELECT and here; treat as no slot.
    RETURN 'limit_reached';
  END IF;

  IF v_max_members IS NOT NULL THEN
    SELECT COUNT(*) INTO v_member_count
    FROM   trip_members
    WHERE  trip_id = v_trip_id
      AND  status  = 'accepted';

    IF v_member_count >= v_max_members THEN
      RETURN 'trip_full';
    END IF;
  END IF;

  -- Atomically increment use_count, gated on max_uses.
  UPDATE trip_invite_links
  SET    use_count = use_count + 1
  WHERE  id = p_link_id
    AND  (max_uses IS NULL OR use_count < max_uses);

  GET DIAGNOSTICS v_updated_count = ROW_COUNT;

  IF v_updated_count = 0 THEN
    RETURN 'limit_reached';
  END IF;

  -- Record the claim so a retry can detect the partial-failure state.
  INSERT INTO trip_invite_link_attempts (link_id, user_id)
  VALUES (p_link_id, p_user_id)
  ON CONFLICT DO NOTHING;

  RETURN 'claimed';
END;
$$;
REVOKE ALL ON FUNCTION public.claim_invite_link_slot_for_user(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_invite_link_slot_for_user(uuid,uuid) TO service_role;

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4470_meetup_confirm_and_invite_link.sql';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.claim_invite_link_slot_for_user(uuid,uuid)'::regprocedure)<>'f3c519e06bdce483985c4335527c4aa4' THEN
    RAISE EXCEPTION 'the rollback of 4470 did not put the earlier text back';
  END IF;
END
$post$;
COMMIT;
