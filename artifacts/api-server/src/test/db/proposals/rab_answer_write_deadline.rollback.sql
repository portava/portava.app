-- Rollback for rab_answer_write_deadline.sql (RAB-05). Drops exactly the four functions it
-- creates; no table, row or other function is touched.
-- ORDER: deploy the API WITHOUT the RAB-05 route patch first (the patched routes call
-- these functions and answer 500 update_failed / db_error, writing nothing, when they are
-- missing), then run this file.
BEGIN;
DROP FUNCTION IF EXISTS public.rab_suggest_booking_changes(uuid, uuid, uuid, uuid, integer, jsonb, text);
DROP FUNCTION IF EXISTS public.rab_answer_open_request(uuid, uuid, uuid, uuid, text, text);
DROP FUNCTION IF EXISTS public.rab_answer_window_open(timestamptz, timestamptz);
DROP FUNCTION IF EXISTS public.rab_answer_window_closes_at(timestamptz, timestamptz, date);
NOTIFY pgrst, 'reload schema';
COMMIT;
