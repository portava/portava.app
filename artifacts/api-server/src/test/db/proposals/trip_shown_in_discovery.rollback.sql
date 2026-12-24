-- A new trip starts hidden from Discover again, as in 0077. Trips that were created in between keep what they have.
BEGIN;
SET LOCAL lock_timeout = '3s';
ALTER TABLE public.trips ALTER COLUMN show_in_discovery SET DEFAULT false;
COMMIT;
