-- Undoes 4441_trip_departure_notices.sql. Run it before the rollback of 4440.
-- It never drops an outstanding notice. Pause departures and drain first:
--   with TRIP_DEPARTURE_NOTICE_WORKER=1, let the worker run until SELECT count(*) FROM public.trip_departure_notices is 0;
--   then start the server without the setting, so that nothing asks for these functions any more.
-- With the setting off nobody takes the rows. Their organizers were told by the request itself. Turn the worker on: it
-- does not tell an organizer twice, and drops what is older than 23 hours.
BEGIN;
SET LOCAL lock_timeout='3s';
LOCK TABLE public.trip_members,public.trip_departure_notices IN ACCESS EXCLUSIVE MODE;
DO $guard$
BEGIN
 IF EXISTS(SELECT FROM public.trip_departure_notices) THEN RAISE EXCEPTION 'Drain departure notices before rollback'; END IF;
END $guard$;
DROP TRIGGER queue_trip_departure_notice ON public.trip_members;
DROP FUNCTION public.queue_trip_departure_notice();
DROP FUNCTION public.claim_trip_departure_notice(uuid,uuid,timestamptz);
DROP FUNCTION public.finish_trip_departure_notice(uuid,uuid,timestamptz,uuid);
DROP TABLE public.trip_departure_notices;
DELETE FROM public.schema_migration_ledger WHERE filename='4441_trip_departure_notices.sql';
COMMIT;
