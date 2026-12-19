-- Drops exactly the four functions 4372 creates. No table, row, receipt or other
-- function is touched, and answers already recorded stand.
-- ORDER: first deploy an API whose Accept, Decline and Suggest do not call these
-- functions. A caller left behind is refused and writes nothing. Then run this file
-- and remove 4372 from the target's migration ledger, so a later apply is not skipped.
BEGIN;
DROP FUNCTION IF EXISTS public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text);
DROP FUNCTION IF EXISTS public.rab_answer_open_request(uuid, uuid, uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.rab_answer_window_open(timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.rab_answer_window_closes_at(timestamptz, timestamptz, date);
NOTIFY pgrst, 'reload schema';
COMMIT;
