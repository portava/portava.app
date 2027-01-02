-- Takes back 4433. A reservation it ended stays ended, and no receipt, confirmation or payment is touched.
-- The ten-minute rule is applied one last time, so that nothing that had already run out holds a traveler again. A
-- reservation inside its ten minutes stands, as before 4433: only its coordinator can give it up.
-- When a lock is not free in time nothing has changed: run it again.
BEGIN;
SET LOCAL lock_timeout = '10s';
-- Writers wait here, so that the last release below sees every reservation.
LOCK TABLE public.rab_source_contracts, public.rent_buddy_bookings, public.rab_owner_operations IN SHARE ROW EXCLUSIVE MODE;
UPDATE public.rab_owner_operations o SET state='no_effect'
FROM public.rent_buddy_bookings b
WHERE o.booking_id=b.id AND o.state='held'
  AND NOT EXISTS (SELECT FROM public.trail_mixed_recoveries m WHERE m.rab=o.id)
  AND least(o.valid_until,b.expires_at)+interval '10 minutes'<=public.rab_rescue_now();
DROP TRIGGER rab_expire_standalone_hold ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_expire_standalone_hold();
DROP TRIGGER rab_retire_cancelled_holds ON public.rent_buddy_bookings;
DROP FUNCTION public.rab_retire_cancelled_holds();
DROP TRIGGER rab_retire_coordinator_holds ON public.rab_source_contracts;
DROP FUNCTION public.rab_retire_coordinator_holds();
DELETE FROM public.schema_migration_ledger WHERE filename='4433_rab_coordinator_hold_release.sql';
COMMIT;
