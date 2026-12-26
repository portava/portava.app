BEGIN;
-- 4327 calls the function and 4328 changes it.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_open_return_invite(uuid,uuid,uuid,text,jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4328 before 4326'; END IF;
 IF to_regprocedure('public.trip_invitation_response_once(jsonb,boolean)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4327 before 4326'; END IF;
END $order$;
-- Drain invitation writers and restore the previous application first.
-- Keep all membership changes, cooldowns, events and receipts.
DROP FUNCTION public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb);
COMMIT;
