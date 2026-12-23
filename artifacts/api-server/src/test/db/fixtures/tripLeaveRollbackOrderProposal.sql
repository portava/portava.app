-- PROPOSAL for review (D18-2): text for the start of four existing rollback scripts, right after their BEGIN.
-- The reviewed files are not edited. Codex replaces "the leave-trip migration" with its number.
-- @@ 2026-12-16-4328-trip-return-invitations-rollback.sql
DO $order$ BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the leave-trip migration before 4328'; END IF;
END $order$;
-- @@ 2026-12-16-4329-trip-chat-departure-rollback.sql
DO $order$ BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the leave-trip migration before 4329'; END IF;
END $order$;
-- @@ 2026-12-16-4343-roam-trip-access-rollback.sql
DO $order$ BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the leave-trip migration before 4343'; END IF;
END $order$;
-- @@ 2026-12-18-4395-trail-payment-cancellation-rollback.sql
DO $order$ BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Roll back the leave-trip migration before 4395'; END IF;
END $order$;
