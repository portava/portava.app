-- A traveler the host removed, and later invited back, gets the trip chat again (D17-2).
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
-- This file and that switch belong together. While the switch is off, somebody removed before they had a chat row stays
-- out of the chat after their return as well: this file gives them a closed row, and only the switch opens it. Without
-- this file the next chat sync would have added them.
-- Turning that on later opens the chats that waited, from that moment on, also for somebody who has become the organizer
-- meanwhile. An acceptance while it is off leaves its time on the closed chat row, because a membership that was turned
-- back into an invitation keeps its old creation time and would look as if it had never been accepted again. That time
-- counts for this membership only: after a later reviewed return invitation 4329 decides alone again.
--
-- Turning the protection on: an acceptance and the switch that are both still being saved do not see each other, and
-- that chat stays closed. After switching, wait until open transactions ended, then repeat
--      UPDATE public.feature_flags SET enabled=true WHERE flag='telegraph_history_bound_enabled';
-- Repeating it is safe: it changes no chat that is already open.
--
-- Two limits. Removed from a trip that has no chat yet: nothing can be marked, and a chat made later has no start for
-- them; with telegraph_history_bound_enabled on, the API still limits them by the new acceptance. And a membership that
-- was turned back into an invitation, and accepted again before this file was installed, is not opened by the switch.
--
-- It also lets a co-host and a viewer into the chat. 4329's guard gives a seat only to the organizer and to members, and
-- the server asks for one for everybody on the trip. This file replaces the one condition in guard_trip_chat_access.
-- Whoever was only invited, left or was removed stays refused, and only the organizer administers the chat. A co-host or
-- viewer who holds only the record of an ended trip gets the chat while the trip is over; for a member nothing changes. Over
-- is what the server calls over (tripHasEnded): by its status, or its last day is past in its own time zone, UTC without one.
-- It adds nobody itself: the next sync of the chat does. A chat that is closed stays closed. Until this file is installed
-- the server goes on without the people the guard refuses.
--
-- Needs 4329. Independent of 4442: either order, 4442 accepts the guard of 4329 and the one of this file. Undo this
-- before 4329 is undone; the 4329 rollback refuses while the changed trigger function is installed.
-- Removals made before this file have no mark and stay closed, as 4329 says of older exits.
-- Rollback: db/rollback/2026-12-27-4443-trip-removed-chat-return-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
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
$pre$;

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
    RAISE EXCEPTION 'the trip departure trigger is not the reviewed body';
  END IF;
END $patch$;

DO $seats$
DECLARE
  body text:=pg_get_functiondef('public.guard_trip_chat_access()'::regprocedure);
  needle text:=$was$    PERFORM FROM public.trip_members WHERE trip_id=trip AND user_id=NEW.user_id
      AND status='accepted' AND role IN ('member','owner') FOR SHARE NOWAIT;
$was$;
  replacement text:=$now$    -- Everybody on the trip, whatever their role. A co-host or viewer who holds only the record of a trip: while it is over.
    PERFORM FROM public.trip_members c WHERE c.trip_id=trip AND c.user_id=NEW.user_id AND c.status='accepted'
      AND (c.role IN ('member','owner') OR (c.role IN ('co_host','viewer')
        AND (c.permissions->>'access' IS DISTINCT FROM 'retained_record_only' OR EXISTS (SELECT FROM public.trips t
          WHERE t.id=trip AND (t.status::text IN ('completed','archived','cancelled') OR t.end_date < (clock_timestamp() AT TIME ZONE coalesce(
            (SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC'))::date))))) FOR SHARE NOWAIT;
$now$;
BEGIN
  IF length(body)-length(replace(body,needle,''))<>length(needle) THEN
    RAISE EXCEPTION 'unexpected trip chat guard';
  END IF;
  EXECUTE replace(body,needle,replacement);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.guard_trip_chat_access()'::regprocedure)
     IS DISTINCT FROM '9b4290a95927d56c9fc13953fdfe96f7' THEN
    RAISE EXCEPTION 'the trip chat guard is not the reviewed body';
  END IF;
END $seats$;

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
  ELSE
    -- The chat stays closed. A start after its end tells resume_removed_trip_chats_after_protection that they are back.
    UPDATE public.message_thread_members m SET visible_from_at=stamp,trip_return_from_at=stamp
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
  host uuid;
  stamp timestamptz;
BEGIN
  FOR item IN
    SELECT m.thread_id, m.user_id, t.trip_id, m.trip_access_ended_at AS ended_at,
           m.trip_return_from_at AS back_at
      FROM public.message_thread_members m
      JOIN public.message_threads t ON t.id=m.thread_id AND t.thread_type='trip'
      JOIN public.trip_members c ON c.trip_id=t.trip_id AND c.user_id=m.user_id
     WHERE m.trip_access_ended_at IS NOT NULL AND m.left_at=m.trip_access_ended_at AND m.removed_at IS NULL
       AND c.role IN ('member','owner') AND c.status='accepted'
       AND c.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
       AND (m.trip_return_from_at>greatest(m.trip_access_ended_at,c.created_at) OR (c.created_at>m.trip_access_ended_at
         AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
           WHERE r.trip_id=t.trip_id AND r.traveler_id=m.user_id AND r.invited_at=c.created_at)))
     ORDER BY t.trip_id, m.user_id, m.thread_id
  LOOP
    -- The order of every membership write: trip, then member, then chat row. Read the membership again after the wait.
    SELECT owner_id INTO host FROM public.trips WHERE id=item.trip_id FOR SHARE;
    CONTINUE WHEN NOT FOUND;
    PERFORM 1 FROM public.trip_members c
      WHERE c.trip_id=item.trip_id AND c.user_id=item.user_id AND c.role IN ('member','owner') AND c.status='accepted'
        AND c.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
        AND (item.back_at>greatest(item.ended_at,c.created_at) OR (c.created_at>item.ended_at
          AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
            WHERE r.trip_id=c.trip_id AND r.traveler_id=c.user_id AND r.invited_at=c.created_at)))
      FOR SHARE OF c;
    CONTINUE WHEN NOT FOUND;
    stamp:=clock_timestamp();
    -- Somebody who chose to leave the chat meanwhile has no marker left and stays out. An organizer is the chat's admin.
    UPDATE public.message_thread_members m SET left_at=NULL,trip_access_ended_at=NULL,
        role=CASE WHEN m.user_id=host THEN 'admin' ELSE 'member' END,joined_at=stamp,visible_from_at=stamp,trip_return_from_at=stamp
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

DO $post$
DECLARE who text; fn text;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.resume_trip_chat_after_removal()'::regprocedure)
       IS DISTINCT FROM '4b0884c908fc3be9f4fc9fab210ab424'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.resume_removed_trip_chats_after_protection()'::regprocedure)
       IS DISTINCT FROM 'f60801f81fcda03364e5d8a37027a2d8' THEN
    RAISE EXCEPTION 'the trip chat return after a removal is not the reviewed one'; END IF;
  FOREACH who IN ARRAY ARRAY['anon','authenticated'] LOOP
    FOREACH fn IN ARRAY ARRAY['resume_trip_chat_after_removal()','resume_removed_trip_chats_after_protection()'] LOOP
      IF has_function_privilege(who,'public.'||fn,'EXECUTE') THEN RAISE EXCEPTION '% may call %',who,fn; END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND (tgrelid,tgname) IN (
      ('public.trip_members'::regclass,'resume_trip_chat_after_removal'),
      ('public.feature_flags'::regclass,'resume_removed_trip_chats_after_protection')))<>2 THEN
    RAISE EXCEPTION 'a return after a removal opens no chat'; END IF;
END
$post$;
COMMIT;
