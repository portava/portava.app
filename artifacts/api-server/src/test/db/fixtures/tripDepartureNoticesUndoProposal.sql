-- Pause departures and drain first. Never discard an outstanding notice.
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
COMMIT;
