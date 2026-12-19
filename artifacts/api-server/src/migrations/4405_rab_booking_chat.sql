-- 4405: the chat of a Buddy booking can exist.
--
-- routes/rentABuddy.ts has always created it with thread_type
-- 'rent_buddy_booking', and the inbox, the call gateway, the restriction policy
-- and the app all know that type. No migration ever added it to the two checks
-- on message_threads, so every insert was refused with 23514: accept created no
-- chat, and POST /rent-a-buddy/bookings/:bookingId/thread answered 500.
--
-- Two things change:
--   1. Both checks accept 'rent_buddy_booking', with no trip and no circle. The
--      four older types keep exactly the arms 3660 gave them.
--   2. rab_open_booking_chat() creates the chat, both members and the link on the
--      booking in one transaction, under the booking's row lock. Two requests at
--      the same moment therefore end with one chat. Service role only.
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

-- p_actor is the signed-in person the API has identified. The answer is always
-- one object with 'outcome':
--   ok (threadId, created) | not_found | forbidden | assignment_ended
--   | not_available | counterpart_missing
-- The statuses are THREAD_ALLOWED_STATUSES in lib/rentBuddyBookingStatus.ts. An
-- existing chat is returned whatever the status is, as the route always did.
-- Only the booking row is locked, as rab_answer_open_request does before it
-- writes; a wait above three seconds is an error the caller may retry.
CREATE OR REPLACE FUNCTION public.rab_open_booking_chat(p_booking uuid, p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER
SET search_path = pg_catalog, public SET lock_timeout = '3s' AS $$
DECLARE
  b public.rent_buddy_bookings;
  buddy_user uuid;
  chat uuid;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id = p_booking FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  SELECT user_id INTO buddy_user FROM public.rent_buddy_profiles WHERE id = b.buddy_id;
  IF p_actor IS NULL OR (p_actor IS DISTINCT FROM b.traveler_id AND p_actor IS DISTINCT FROM buddy_user) THEN
    RETURN jsonb_build_object('outcome', 'forbidden');
  END IF;
  IF b.rab_assignment_ended_at IS NOT NULL THEN RETURN jsonb_build_object('outcome', 'assignment_ended'); END IF;
  IF b.telegraph_thread_id IS NOT NULL THEN
    RETURN jsonb_build_object('outcome', 'ok', 'threadId', b.telegraph_thread_id, 'created', false);
  END IF;
  IF b.status::text <> ALL (ARRAY['scheduled', 'confirmed', 'in_progress', 'completed_pending_traveler_confirmation',
                                  'completed', 'no_show_pending', 'disputed']) THEN
    RETURN jsonb_build_object('outcome', 'not_available');
  END IF;
  IF b.traveler_id IS NULL OR buddy_user IS NULL OR b.traveler_id = buddy_user THEN
    RETURN jsonb_build_object('outcome', 'counterpart_missing');
  END IF;

  INSERT INTO public.message_threads (thread_type, created_by, title)
  VALUES ('rent_buddy_booking', p_actor, NULL) RETURNING id INTO chat;
  INSERT INTO public.message_thread_members (thread_id, user_id) VALUES (chat, b.traveler_id), (chat, buddy_user);
  UPDATE public.rent_buddy_bookings SET telegraph_thread_id = chat WHERE id = b.id;
  RETURN jsonb_build_object('outcome', 'ok', 'threadId', chat, 'created', true);
END $$;
REVOKE ALL ON FUNCTION public.rab_open_booking_chat(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rab_open_booking_chat(uuid, uuid) TO service_role;
COMMIT;
