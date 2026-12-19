-- Rollback of 4405.
--
-- WHAT HAPPENS TO CHATS THAT EXIST BY THEN: nothing. This file never deletes or
-- changes a chat, a member or a message. If one booking chat exists, it stops
-- with an error and changes nothing at all, and those chats keep working. The
-- older checks cannot stand next to such a row, and NOT VALID would not help:
-- every new message updates its thread, and that update would be refused.
-- Turning the rows into 'direct' is not an answer either, because two people
-- have one direct conversation (guard_direct_conversation_pair). What becomes of
-- the chats has to be decided first. 3660's rollback does the same for groups.
--
-- To stop only the creation of new chats, go back to an older server; leave 4405
-- in place. An older server lists and reads the chats and can send in them.
--
-- Safe to run twice.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '5s';
-- No chat may appear between the check and the change. Reads continue.
LOCK TABLE public.message_threads IN SHARE ROW EXCLUSIVE MODE;
DO $fate$
DECLARE chats bigint;
BEGIN
  SELECT count(*) INTO chats FROM public.message_threads WHERE thread_type = 'rent_buddy_booking';
  IF chats > 0 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED: % booking chat(s) exist. Decide their fate first; nothing was changed.', chats;
  END IF;
END $fate$;

ALTER TABLE public.message_threads
  DROP CONSTRAINT IF EXISTS message_threads_thread_type_check,
  DROP CONSTRAINT IF EXISTS chk_thread_context,
  ADD CONSTRAINT message_threads_thread_type_check
  CHECK ((thread_type = ANY (ARRAY['direct'::text, 'trip'::text, 'circle'::text, 'group'::text]))),
  ADD CONSTRAINT chk_thread_context
  CHECK ((((thread_type = 'trip'::text) AND (trip_id IS NOT NULL) AND (circle_owner_id IS NULL))
       OR ((thread_type = 'circle'::text) AND (circle_owner_id IS NOT NULL) AND (trip_id IS NULL))
       OR ((thread_type = 'direct'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))
       OR ((thread_type = 'group'::text) AND (trip_id IS NULL) AND (circle_owner_id IS NULL))));
COMMENT ON CONSTRAINT message_threads_thread_type_check ON public.message_threads IS
  'direct | trip | circle | group. group (3660): a conversation formed by adding people to a DM (Telegraph §14.3); its roster is owned by the conversation, written only by services/telegraph/groupFormation.ts behind telegraph_dm_group_formation_enabled.';
DROP FUNCTION IF EXISTS public.rab_open_booking_chat(uuid, uuid);
DELETE FROM public.schema_migration_ledger WHERE filename = '4405_rab_booking_chat.sql';
COMMIT;
