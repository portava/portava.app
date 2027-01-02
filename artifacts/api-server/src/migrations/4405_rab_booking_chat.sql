-- 4405: the chat of a Buddy booking can exist.
--
-- routes/rentABuddy.ts has always created it with thread_type
-- 'rent_buddy_booking', and the inbox, the call gateway, the restriction policy
-- and the app all know that type. No migration ever added it to the two checks
-- on message_threads, so every insert was refused with 23514: accept created no
-- chat, and POST /rent-a-buddy/bookings/:bookingId/thread answered 500.
--
-- Three things change:
--   1. Both checks accept 'rent_buddy_booking', with no trip and no circle. The
--      four older types keep exactly the arms 3660 gave them.
--   2. rab_open_booking_chat() creates the chat, both members and the link on the
--      booking in one transaction, under the booking's row lock. Two requests at
--      the same moment therefore end with one chat. A person who left by 'Delete
--      for me' comes back by opening it, as in a direct chat. Service role only.
--   3. A booking chat can only be written once its booking names it. Only the
--      function does that in this order.
--
-- ORDER OF RELEASE. The new server on every machine first, then this file. The
-- new server works without it: accept succeeds and logs an error, and the chat
-- route answers 500, as before. The other order does no harm either. An older
-- server inserts the chat first and the link afterwards, without a lock, so two
-- presses would leave two chats; point 3 refuses that insert with 23514, the
-- refusal it has always got. Its accept still answers 200 without a chat.
--
-- No row is changed. A booking accepted before this migration gets its chat when
-- one of the two people opens it.
--
-- LOCKS. The change of the checks reads message_threads once while nobody else
-- can use it. The table has one row for each conversation, and a million rows
-- take well under a second. The wait for the lock and the change itself are both
-- limited: above the limit everything is undone, and the file can be run again.
-- It can also be run twice.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '5s';

-- Either as 3660 left them, or as this file leaves them. Anything else needs a look.
DO $expected$
DECLARE
  old_type constant text := $d$CHECK ((thread_type = ANY (ARRAY['direct'::text, 'trip'::text, 'circle'::text, 'group'::text])))$d$;
  new_type constant text := $d$CHECK ((thread_type = ANY (ARRAY['direct'::text, 'trip'::text, 'circle'::text, 'group'::text, 'rent_buddy_booking'::text])))$d$;
  old_context constant text := $d$CHECK ((((thread_type = 'trip'::text) AND (trip_id IS NOT NULL) AND (circle_owner_id IS NULL)) OR ((thread_type = 'circle'::text) AND (circle_owner_id IS NOT NULL) AND (trip_id IS NULL)) OR ((thread_type = 'direct'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL)) OR ((thread_type = 'group'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))))$d$;
  new_context constant text := $d$CHECK ((((thread_type = 'trip'::text) AND (trip_id IS NOT NULL) AND (circle_owner_id IS NULL)) OR ((thread_type = 'circle'::text) AND (circle_owner_id IS NOT NULL) AND (trip_id IS NULL)) OR ((thread_type = 'direct'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL)) OR ((thread_type = 'group'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL)) OR ((thread_type = 'rent_buddy_booking'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))))$d$;
  type_now text; context_now text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO type_now FROM pg_constraint
   WHERE conrelid = 'public.message_threads'::regclass AND conname = 'message_threads_thread_type_check';
  SELECT pg_get_constraintdef(oid) INTO context_now FROM pg_constraint
   WHERE conrelid = 'public.message_threads'::regclass AND conname = 'chk_thread_context';
  IF (type_now = old_type AND context_now = old_context) IS NOT TRUE
     AND (type_now = new_type AND context_now = new_context) IS NOT TRUE THEN
    RAISE EXCEPTION '4405 expects the two checks exactly as 3660 left them; found % and %',
      coalesce(type_now, 'no type check'), coalesce(context_now, 'no context check');
  END IF;
END $expected$;

ALTER TABLE public.message_threads
  DROP CONSTRAINT message_threads_thread_type_check,
  DROP CONSTRAINT chk_thread_context,
  ADD CONSTRAINT message_threads_thread_type_check
  CHECK ((thread_type = ANY (ARRAY['direct'::text, 'trip'::text, 'circle'::text, 'group'::text, 'rent_buddy_booking'::text]))),
  ADD CONSTRAINT chk_thread_context
  CHECK ((((thread_type = 'trip'::text) AND (trip_id IS NOT NULL) AND (circle_owner_id IS NULL))
       OR ((thread_type = 'circle'::text) AND (circle_owner_id IS NOT NULL) AND (trip_id IS NULL))
       OR ((thread_type = 'direct'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))
       OR ((thread_type = 'group'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))
       OR ((thread_type = 'rent_buddy_booking'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))));

COMMENT ON CONSTRAINT message_threads_thread_type_check ON public.message_threads IS
  'direct | trip | circle | group | rent_buddy_booking. group (3660): a conversation formed by adding people to a DM (Telegraph §14.3); its roster is owned by the conversation, written only by services/telegraph/groupFormation.ts behind telegraph_dm_group_formation_enabled. rent_buddy_booking (4405): the two people of one Buddy booking, created only by rab_open_booking_chat().';

-- A chat no booking names is a chat only one of two people can find.
CREATE OR REPLACE FUNCTION public.rab_booking_chat_needs_booking()
RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
BEGIN
  IF NOT EXISTS (SELECT FROM public.rent_buddy_bookings WHERE telegraph_thread_id = NEW.id) THEN
    RAISE EXCEPTION 'A booking chat is created by rab_open_booking_chat() only' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.rab_booking_chat_needs_booking() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS rab_booking_chat_needs_booking ON public.message_threads;
CREATE TRIGGER rab_booking_chat_needs_booking BEFORE INSERT ON public.message_threads
  FOR EACH ROW WHEN (NEW.thread_type = 'rent_buddy_booking') EXECUTE FUNCTION public.rab_booking_chat_needs_booking();

-- p_actor is the signed-in person the API has identified. The answer is always
-- one object with 'outcome':
--   ok (threadId, created) | not_found | forbidden | assignment_ended
--   | not_available | counterpart_missing
-- The statuses are THREAD_ALLOWED_STATUSES in lib/rentBuddyBookingStatus.ts. An
-- existing chat is returned whatever the status is, as the route always did.
--
-- COMING BACK. 'Delete for me' is the person's own departure, so opening the chat
-- undoes it, for that person only. It never undoes a removal: a handoff, a
-- withdrawal and a replacement take the Buddy out of the chat, and they all mark
-- the booking (rab_assignment_ended_at, rab_quote_retired, rab_late_rescues). The
-- marks decide, not left_at, because somebody who had left before the handoff
-- keeps his own departure time. The window opens at the departure: whatever was
-- written meanwhile can be read, also where telegraph_history_bound_enabled is on
-- and an ordinary return would hide it.
--
-- Only the booking row is locked, as rab_answer_open_request does before it
-- writes; a wait above three seconds is an error the caller may retry.
CREATE OR REPLACE FUNCTION public.rab_open_booking_chat(p_booking uuid, p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public SET lock_timeout = '3s' AS $$
DECLARE
  b public.rent_buddy_bookings;
  buddy_user uuid;
  chat uuid;
  mine public.message_thread_members;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  SELECT user_id INTO buddy_user FROM public.rent_buddy_profiles WHERE id = b.buddy_id;
  IF p_actor IS NULL OR (p_actor IS DISTINCT FROM b.traveler_id AND p_actor IS DISTINCT FROM buddy_user) THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF b.rab_assignment_ended_at IS NOT NULL THEN RETURN jsonb_build_object('outcome', 'assignment_ended'); END IF;
  IF b.telegraph_thread_id IS NOT NULL THEN
    SELECT * INTO mine FROM public.message_thread_members
     WHERE thread_id = b.telegraph_thread_id AND user_id = p_actor FOR UPDATE;
    IF mine.left_at IS NOT NULL THEN
      IF mine.removed_at IS NOT NULL OR b.rab_quote_retired OR EXISTS (SELECT FROM public.rab_late_rescues
           WHERE offer_id = b.id AND (withdrawn OR outcome IN ('closed', 'replaced'))) THEN
        RETURN jsonb_build_object('outcome', 'assignment_ended');
      END IF;
      UPDATE public.message_thread_members SET left_at = NULL, visible_from_at = mine.left_at
       WHERE thread_id = b.telegraph_thread_id AND user_id = p_actor;
    END IF;
    RETURN jsonb_build_object('outcome', 'ok', 'threadId', b.telegraph_thread_id, 'created', false);
  END IF;
  IF b.status::text <> ALL (ARRAY['scheduled', 'confirmed', 'in_progress', 'completed_pending_traveler_confirmation',
                                  'completed', 'no_show_pending', 'disputed']) THEN
    RETURN jsonb_build_object('outcome', 'not_available');
  END IF;
  IF b.traveler_id IS NULL OR buddy_user IS NULL OR b.traveler_id = buddy_user THEN
    RETURN jsonb_build_object('outcome', 'counterpart_missing');
  END IF;

  -- The link first: the chat is refused without it. last_message_at puts the new
  -- chat at its place in the inbox; without it, it stands below every other chat.
  chat := gen_random_uuid();
  UPDATE public.rent_buddy_bookings SET telegraph_thread_id = chat WHERE id = b.id;
  INSERT INTO public.message_threads (id, thread_type, created_by, title, last_message_at)
  VALUES (chat, 'rent_buddy_booking', p_actor, NULL, now());
  INSERT INTO public.message_thread_members (thread_id, user_id) VALUES (chat, b.traveler_id), (chat, buddy_user);
  RETURN jsonb_build_object('outcome', 'ok', 'threadId', chat, 'created', true);
END $$;
REVOKE ALL ON FUNCTION public.rab_open_booking_chat(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rab_open_booking_chat(uuid, uuid) TO service_role;
COMMIT;
