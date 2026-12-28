-- Preserve recorded answers. Stop callers of these functions before rollback.
-- Reverse 4374 first. The planner must see the missing protection until restored.
BEGIN;
-- Only the body of 4372 itself may be dropped.
DO $order$ BEGIN
 IF to_regprocedure('public.rab_decide_booking_change(uuid,uuid,uuid,text,text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4467 before 4372'; END IF;
 IF EXISTS (SELECT FROM pg_proc WHERE oid=to_regprocedure('public.rab_answer_open_request(uuid,uuid,uuid,uuid,text,text)')
     AND encode(sha256(convert_to(prosrc,'UTF8')),'hex')<>'41c8882da6e9b96b3dcb7c3eaad06e48cd249ddb60ba52eb0aba40445095c34a') THEN RAISE EXCEPTION 'Roll back 4374 before 4372'; END IF;
END $order$;
DROP FUNCTION IF EXISTS public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text);
DROP FUNCTION IF EXISTS public.rab_answer_open_request(uuid, uuid, uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.rab_answer_window_open(timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.rab_answer_window_closes_at(timestamptz, timestamptz, date);
NOTIFY pgrst, 'reload schema';
-- Keep the planner and the installed protections in the same transaction.
DELETE FROM public.schema_migration_ledger WHERE filename='4372_rab_answer_write_deadline.sql';
COMMIT;
