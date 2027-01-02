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
-- To stop only the creation of new chats, go back to an older server and leave
-- 4405 in place. An older server cannot create a booking chat: it inserts the
-- chat before the booking names it, and the trigger of 4405 refuses that with
-- 23514, as the older checks did. Its accept still answers 200, its chat route
-- 500 thread_creation_failed. It lists the chats that exist and can send in them.
-- It does not bring back a person who used 'Delete for me', and a new chat that
-- is missing is created when the new server runs again and somebody opens it.
--
-- ORDER. Forward: the new server on every machine, then 4405. Back: this file
-- while the new server still runs, then the older server; or only the server.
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
-- 4421 lets a circle chat stay when its owner deletes the account. That is in one of the two checks below, which this
-- file writes as they were before. Every later deletion of such an owner would then fail. Asked after the chats:
-- while one exists this file cannot run, so nobody undoes 4421 for nothing.
DO $order$ BEGIN
 IF to_regprocedure('public.account_table_doors_ready()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4421 before 4405'; END IF;
END $order$;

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
DROP TRIGGER IF EXISTS rab_booking_chat_needs_booking ON public.message_threads;
DROP FUNCTION IF EXISTS public.rab_booking_chat_needs_booking();
DELETE FROM public.schema_migration_ledger WHERE filename = '4405_rab_booking_chat.sql';
COMMIT;
