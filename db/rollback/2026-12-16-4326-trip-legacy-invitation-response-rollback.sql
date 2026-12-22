BEGIN;
-- Drain invitation writers and restore the previous application first.
-- Keep all membership changes, cooldowns, events and receipts.
DROP FUNCTION public.trip_legacy_invitation_response(uuid,uuid,uuid,text,jsonb);
COMMIT;
