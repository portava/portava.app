-- Drain the new writers first. Existing decisions, memberships and messages survive.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF to_regprocedure('public.complete_stranded_message_request(uuid,timestamp with time zone,timestamp with time zone)') IS NULL
     OR to_regprocedure('public.guard_direct_conversation_pair()') IS NULL THEN
    -- Not v2: v1 has reoffer_stranded_message_requests and its own rollback.
    RAISE EXCEPTION 'PRECONDITION FAILED (one_direct_conversation v2 rollback): v2 is not applied';
  END IF;
END $pre$;
DROP FUNCTION public.telegraph_request_introduction(uuid,uuid,timestamptz,uuid,uuid,uuid,text);
DROP TRIGGER telegraph_block_decision ON public.blocks;
DROP TRIGGER telegraph_request_decision ON public.message_requests;
DROP TRIGGER telegraph_member_departure ON public.message_thread_members;
DROP FUNCTION public.telegraph_pair_decision();
DROP TRIGGER guard_direct_conversation_pair ON public.message_thread_members;
DROP FUNCTION public.guard_direct_conversation_pair();
DROP FUNCTION public.complete_stranded_message_request(uuid,timestamptz,timestamptz);
DROP FUNCTION public.stranded_message_requests(integer);
DROP FUNCTION public.message_request_is_stranded(uuid);
DO $index$
BEGIN
  IF obj_description(to_regclass('public.events_chat_thread_id_lookup'),'pg_class') = 'one_direct_conversation v2' THEN
    DROP INDEX public.events_chat_thread_id_lookup;
  END IF;
END $index$;
DO $post$
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass AND tgname='guard_direct_conversation_pair')
     OR to_regprocedure('public.guard_direct_conversation_pair()') IS NOT NULL
     OR to_regprocedure('public.message_request_is_stranded(uuid)') IS NOT NULL
     OR to_regprocedure('public.stranded_message_requests(integer)') IS NOT NULL
     OR to_regprocedure('public.complete_stranded_message_request(uuid,timestamp with time zone,timestamp with time zone)') IS NOT NULL
     OR obj_description(to_regclass('public.events_chat_thread_id_lookup'),'pg_class') = 'one_direct_conversation v2' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (one_direct_conversation v2 rollback): something is left';
  END IF;
END $post$;
DELETE FROM public.schema_migration_ledger WHERE filename='4352_telegraph_direct_conversations.sql';
COMMIT;
