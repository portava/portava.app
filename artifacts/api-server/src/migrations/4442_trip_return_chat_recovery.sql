-- Turning chat history protection on opens the chats of travelers who came back while it was off (D17-3).
--
-- 4329 reopens a returning traveler's trip chat at the moment they accept, and only while
-- telegraph_history_bound_enabled is on: without it their earlier interval would be readable. Accepting while
-- it is off keeps the chat closed, as intended, but nothing opened it when the protection was turned on.
-- Turning the protection on now opens exactly those chats, with a new interval that starts at that moment.
--
-- It opens a chat only where 4329 would have: the marker of the departure is still there, and the person is
-- accepted crew on the reviewed return invitation. It uses no new privilege and is not callable by a client.
-- Needs 4329. Undo this before 4329 is undone: 4329's rollback drops the marker column this function reads, and turning
-- the protection on would then fail. That rollback refuses while this is installed. Independent of 4443: either order.
-- It turns nothing on. The switch telegraph_history_bound_enabled is off by default and stays as it is.
--
-- An acceptance and the switch in flight at the same moment do not see each other. So turning it on is three steps:
--   1. UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled';
--   2. once every transaction older than step 1 has ended, the same UPDATE again. Repeating it is harmless;
--   3. this must be 0, otherwise repeat step 2:
--      SELECT count(*) FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id AND t.thread_type='trip'
--        JOIN public.trip_members c ON c.trip_id=t.trip_id AND c.user_id=m.user_id AND c.role='member' AND c.status='accepted'
--        JOIN public.trip_return_invitations r ON r.trip_id=c.trip_id AND r.traveler_id=c.user_id AND r.invited_at=c.created_at
--       WHERE m.trip_access_ended_at IS NOT NULL AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL;
-- The last statement of this file does the same once for people who are waiting today, if the protection is on.
-- Rollback: db/rollback/2026-12-27-4442-trip-return-chat-recovery-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  -- The guard of 4329, or the one 4443 puts in its place.
  IF coalesce((SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.guard_trip_chat_access()')),'')
       NOT IN ('0cca299b9316e5d77eb35ac4e2f7e9d3','9b4290a95927d56c9fc13953fdfe96f7')
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_trip_chat_after_acceptance()'))
       IS DISTINCT FROM '2a726cd64c39cfa2bfd1c8ef3ad68a28' THEN
    RAISE EXCEPTION 'the trip chat departure functions are not the 4329 bodies';
  END IF;
  IF to_regprocedure('public.resume_trip_chats_after_protection()') IS NOT NULL THEN
    RAISE EXCEPTION 'resume_trip_chats_after_protection is already installed';
  END IF;
END
$pre$;

CREATE FUNCTION public.resume_trip_chats_after_protection()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  item record;
  stamp timestamptz;
BEGIN
  FOR item IN
    SELECT m.thread_id, m.user_id, t.trip_id
      FROM public.message_thread_members m
      JOIN public.message_threads t ON t.id=m.thread_id AND t.thread_type='trip'
     WHERE m.trip_access_ended_at IS NOT NULL AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL
       AND EXISTS (SELECT FROM public.trip_members c JOIN public.trip_return_invitations r
             ON r.trip_id=c.trip_id AND r.traveler_id=c.user_id AND r.invited_at=c.created_at
           WHERE c.trip_id=t.trip_id AND c.user_id=m.user_id AND c.role='member' AND c.status='accepted')
     ORDER BY t.trip_id, m.user_id, m.thread_id
  LOOP
    -- The order of every membership write: trip, then member, then chat row. guard_trip_chat_access asks for
    -- the first two without waiting, so hold them before it runs. Read the membership again after the wait.
    PERFORM 1 FROM public.trips WHERE id=item.trip_id FOR SHARE;
    CONTINUE WHEN NOT FOUND;
    PERFORM 1 FROM public.trip_members c JOIN public.trip_return_invitations r
        ON r.trip_id=c.trip_id AND r.traveler_id=c.user_id AND r.invited_at=c.created_at
      WHERE c.trip_id=item.trip_id AND c.user_id=item.user_id AND c.role='member' AND c.status='accepted'
      FOR SHARE OF c;
    CONTINUE WHEN NOT FOUND;
    stamp:=clock_timestamp();
    -- The same reopening as resume_trip_chat_after_acceptance (4329). A deliberate exit made meanwhile has
    -- no marker left and stays closed.
    UPDATE public.message_thread_members m SET left_at=NULL,trip_access_ended_at=NULL,
        role='member',joined_at=stamp,visible_from_at=stamp,trip_return_from_at=stamp
      WHERE m.thread_id=item.thread_id AND m.user_id=item.user_id
        AND m.trip_access_ended_at IS NOT NULL AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.resume_trip_chats_after_protection() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER resume_trip_chats_after_protection AFTER INSERT OR UPDATE OF enabled ON public.feature_flags
  FOR EACH ROW WHEN (NEW.flag='telegraph_history_bound_enabled' AND NEW.enabled)
  EXECUTE FUNCTION public.resume_trip_chats_after_protection();

-- 4329's guard accepts a reopening only from inside a trigger, so the first run goes through the flag's own row.
UPDATE public.feature_flags SET enabled=enabled WHERE flag='telegraph_history_bound_enabled' AND enabled;

DO $post$
DECLARE who text;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.resume_trip_chats_after_protection()'::regprocedure)
     IS DISTINCT FROM '2a2cef27ab2b80b927f7f7a3d9efc563' THEN
    RAISE EXCEPTION 'resume_trip_chats_after_protection is not the reviewed body'; END IF;
  FOREACH who IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_function_privilege(who,'public.resume_trip_chats_after_protection()','EXECUTE') THEN
      RAISE EXCEPTION '% may call resume_trip_chats_after_protection',who; END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.feature_flags'::regclass
      AND tgname='resume_trip_chats_after_protection' AND tgenabled='O') THEN
    RAISE EXCEPTION 'turning the protection on opens no chat'; END IF;
END
$post$;
COMMIT;
