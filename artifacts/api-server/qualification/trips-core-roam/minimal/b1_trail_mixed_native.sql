-- B1, smallest runnable failing case: the installed Trips/Core native-facts owner
-- on the untouched migrated template (no rows anywhere in the pairing tables).
\set ON_ERROR_STOP 0
SELECT (SELECT count(*) FROM trail_mixed_recoveries) AS recoveries, (SELECT count(*) FROM rent_buddy_bookings) AS bookings;
SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') AS trail_mixed_native_digest FROM pg_proc WHERE oid='public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
SELECT string_agg(enumlabel,',' ORDER BY enumsortorder) AS payment_status_labels FROM pg_enum WHERE enumtypid='rent_buddy_payment_status'::regtype;
SELECT public.trail_mixed_native(NULL::public.trail_mixed_recoveries) AS native_facts;
