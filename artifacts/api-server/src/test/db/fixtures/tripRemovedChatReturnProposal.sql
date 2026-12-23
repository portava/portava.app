-- PROPOSAL for review (D17-2). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by tripRemovedChatReturn.db.test.ts.
--
-- Owner decision, 22 December 2026: a traveler the host removed and later invited back regains the trip chat and sees
-- only messages from the new acceptance on. A chat the person left themself stays closed.
--
-- 4329 marks a chat that closed because the traveler left the trip. A removal deletes the member row and left no mark,
-- so it looked like a deliberate chat exit and nothing could open the chat again. Mark every loss of trip access.
-- A deliberate exit still has no mark: it closed the row before, or it clears the mark (routes/messaging.ts, 4329 guard).
--
-- The chat opens with the next new membership, with a new interval that starts inside that transaction. When that
-- membership itself came from a reviewed return invitation, 4329 alone decides, as before. An older return invitation
-- does not count: the traveler may have been removed since. Like 4329 this needs telegraph_history_bound_enabled.
-- Turning that on later opens the chats that waited, from that moment on.
--
-- Turning the protection on: an acceptance and the switch that are both still being saved do not see each other, and
-- that chat stays closed. After switching, wait until open transactions ended, then repeat
--      UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled';
-- Repeating it is safe: it changes no chat that is already open. An invitation whose transaction began before the
-- removal, and waited for it, has a creation time before the mark. Its acceptance opens the chat as usual, but the
-- switch does not.
--
-- Two limits. Removed from a trip that has no chat yet: nothing can be marked, and a chat made later has no start for
-- them; with telegraph_history_bound_enabled on, the API still limits them by the new acceptance. And a membership that
-- was turned back into an invitation, and accepted again while the switch was off, is not opened by the switch.
--
-- Needs 4329. Independent of tripReturnChatRecoveryProposal.sql: either order. Undo this before 4329 is undone; the
-- 4329 rollback refuses while the changed trigger function is installed.
-- Removals made before this file have no mark and stay closed, as 4329 says of older exits.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.resume_trip_chat_after_removal()') IS NOT NULL
     OR to_regprocedure('public.resume_removed_trip_chats_after_protection()') IS NOT NULL THEN
    RAISE EXCEPTION 'the trip chat return after a removal is already installed';
  END IF;
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.guard_trip_chat_access()'))
       IS DISTINCT FROM '0cca299b9316e5d77eb35ac4e2f7e9d3'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_trip_chat_after_acceptance()'))
       IS DISTINCT FROM '2a726cd64c39cfa2bfd1c8ef3ad68a28'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_members_end_thread_membership()'))
       IS DISTINCT FROM '43e447f1bbbabd1c0dae21191255fb80'
     OR coalesce((SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('authz.trip_chat_return_visible(uuid,timestamptz)')),'')
       NOT IN ('5d122fb923dd3072f391cd3275c63db3','2ec05b1b3169e3e78e8759bd3ffccbfd') THEN
    RAISE EXCEPTION 'the trip chat departure functions are not the 4329 bodies';
  END IF;
END
$guard$;

DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.trip_members_end_thread_membership()'::regprocedure);
  needle text:=$old$         trip_access_ended_at = CASE WHEN TG_OP='UPDATE' AND NEW.status='left'
           AND OLD.status='accepted' AND OLD.role::text IN ('member','viewer','co_host')
           AND OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id THEN now() END
    FROM public.message_threads th
   WHERE th.id = tm.thread_id
     AND th.thread_type = 'trip'
     AND th.trip_id = OLD.trip_id
     AND tm.user_id = OLD.user_id
     AND tm.left_at IS NULL;
$old$;
  replacement text:=$new$         trip_access_ended_at = CASE WHEN coalesce(OLD.status,'accepted')='accepted'
           AND OLD.role::text IN ('member','viewer','co_host') AND (TG_OP='DELETE'
             OR (OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id)) THEN now() END
    FROM public.message_threads th
   WHERE th.id = tm.thread_id
     AND th.thread_type = 'trip'
     AND th.trip_id = OLD.trip_id
     AND tm.user_id = OLD.user_id
     AND tm.left_at IS NULL;
  -- Removed before their chat row was ever written: a closed, marked one gives a return its start.
  -- A trip or an account that is itself being deleted gets none.
  INSERT INTO public.message_thread_members(thread_id,user_id,role,joined_at,left_at,trip_access_ended_at)
    SELECT th.id,OLD.user_id,'member',now(),now(),now() FROM public.message_threads th
     WHERE th.thread_type='trip' AND th.trip_id=OLD.trip_id AND coalesce(OLD.status,'accepted')='accepted'
       AND OLD.role::text IN ('member','viewer','co_host') AND (TG_OP='DELETE'
         OR (OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id AND NEW.status IS DISTINCT FROM 'left'))
       AND EXISTS (SELECT FROM public.trips WHERE id=OLD.trip_id)
       AND EXISTS (SELECT FROM public.profiles WHERE id=OLD.user_id)
    ON CONFLICT DO NOTHING;
$new$;
BEGIN
  IF length(body)-length(replace(body,needle,''))<>length(needle) THEN
    RAISE EXCEPTION 'unexpected trip departure trigger';
  END IF;
  EXECUTE replace(body,needle,replacement);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_members_end_thread_membership()'::regprocedure)
     IS DISTINCT FROM '216c37c60034df89e2fca89934b27e63' THEN
    RAISE EXCEPTION 'the trip departure trigger is not the proposed body';
  END IF;
END $patch$;

CREATE FUNCTION public.resume_trip_chat_after_removal()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  stamp timestamptz:=clock_timestamp();
  by_4329 boolean:=false; -- resume_trip_chat_after_acceptance fires only for a membership whose status was 'invited'
BEGIN
  -- Only a pending invitation that became a membership, or a new row. A role change opens nothing.
  IF TG_OP='UPDATE' AND (OLD.role IS DISTINCT FROM 'invited'
      OR coalesce(OLD.status,'accepted') NOT IN ('invited','accepted')
      OR OLD.trip_id IS DISTINCT FROM NEW.trip_id OR OLD.user_id IS DISTINCT FROM NEW.user_id) THEN
    RETURN NULL;
  END IF;
  IF TG_OP='UPDATE' THEN by_4329:=OLD.status IS NOT DISTINCT FROM 'invited'; END IF;
  -- A restored record of an ended trip is not a return to the crew.
  IF NEW.permissions->>'access' IS NOT DISTINCT FROM 'retained_record_only' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT FROM public.feature_flags WHERE flag='telegraph_history_bound_enabled' AND enabled) THEN
    -- The same reopening as resume_trip_chat_after_acceptance (4329). Mute and notification choices stay.
    UPDATE public.message_thread_members m SET left_at=NULL,trip_access_ended_at=NULL,
      role='member',joined_at=stamp,visible_from_at=stamp,trip_return_from_at=stamp
      FROM public.message_threads t
      WHERE m.thread_id=t.id AND t.trip_id=NEW.trip_id AND t.thread_type='trip'
        AND m.user_id=NEW.user_id AND m.trip_access_ended_at IS NOT NULL
        AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL
        AND NOT (by_4329 AND EXISTS (SELECT FROM public.trip_return_invitations r
          WHERE r.trip_id=NEW.trip_id AND r.traveler_id=NEW.user_id AND r.invited_at=NEW.created_at));
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.resume_trip_chat_after_removal() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER resume_trip_chat_after_removal AFTER INSERT OR UPDATE OF role,status ON public.trip_members
  FOR EACH ROW WHEN (NEW.role='member' AND NEW.status='accepted')
  EXECUTE FUNCTION public.resume_trip_chat_after_removal();

CREATE FUNCTION public.resume_removed_trip_chats_after_protection()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE
  item record;
  stamp timestamptz;
BEGIN
  FOR item IN
    SELECT m.thread_id, m.user_id, t.trip_id, m.trip_access_ended_at AS ended_at
      FROM public.message_thread_members m
      JOIN public.message_threads t ON t.id=m.thread_id AND t.thread_type='trip'
      JOIN public.trip_members c ON c.trip_id=t.trip_id AND c.user_id=m.user_id
     WHERE m.trip_access_ended_at IS NOT NULL AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL
       AND c.role='member' AND c.status='accepted' AND c.created_at>m.trip_access_ended_at
       AND c.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
       AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
         WHERE r.trip_id=t.trip_id AND r.traveler_id=m.user_id AND r.invited_at=c.created_at)
     ORDER BY t.trip_id, m.user_id, m.thread_id
  LOOP
    -- The order of every membership write: trip, then member, then chat row. Read the membership again after the wait.
    PERFORM 1 FROM public.trips WHERE id=item.trip_id FOR SHARE;
    CONTINUE WHEN NOT FOUND;
    PERFORM 1 FROM public.trip_members c
      WHERE c.trip_id=item.trip_id AND c.user_id=item.user_id AND c.role='member' AND c.status='accepted'
        AND c.created_at>item.ended_at AND c.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
        AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
          WHERE r.trip_id=c.trip_id AND r.traveler_id=c.user_id AND r.invited_at=c.created_at)
      FOR SHARE OF c;
    CONTINUE WHEN NOT FOUND;
    stamp:=clock_timestamp();
    -- Somebody who chose to leave the chat meanwhile has no marker left and stays out.
    UPDATE public.message_thread_members m SET left_at=NULL,trip_access_ended_at=NULL,
        role='member',joined_at=stamp,visible_from_at=stamp,trip_return_from_at=stamp
      WHERE m.thread_id=item.thread_id AND m.user_id=item.user_id
        AND m.trip_access_ended_at=item.ended_at AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL;
  END LOOP;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.resume_removed_trip_chats_after_protection() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER resume_removed_trip_chats_after_protection AFTER INSERT OR UPDATE OF enabled ON public.feature_flags
  FOR EACH ROW WHEN (NEW.flag='telegraph_history_bound_enabled' AND NEW.enabled)
  EXECUTE FUNCTION public.resume_removed_trip_chats_after_protection();

-- 4329 limits direct reads only for people with a return invitation. Limit every interval that has a start of its own.
CREATE OR REPLACE FUNCTION authz.trip_chat_return_visible(p_thread uuid,p_created timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $window$
  SELECT NOT EXISTS (
    SELECT FROM public.message_thread_members m JOIN public.message_threads t ON t.id=m.thread_id
    WHERE m.thread_id=p_thread AND m.user_id=auth.uid() AND t.thread_type='trip'
      AND (p_created IS NULL OR m.visible_from_at IS NULL OR p_created<m.visible_from_at)
      AND (m.trip_return_from_at IS NOT NULL OR EXISTS (SELECT FROM public.trip_return_invitations r
        WHERE r.trip_id=t.trip_id AND r.traveler_id=m.user_id))
  )
$window$;

-- 4329's guard accepts a reopening only from inside a trigger, so chats that waited through a rollback open here.
UPDATE public.feature_flags SET enabled=enabled WHERE flag='telegraph_history_bound_enabled' AND enabled;
COMMIT;
