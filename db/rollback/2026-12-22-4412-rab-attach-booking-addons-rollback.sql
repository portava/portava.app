-- Disable add-on writes and drain callers first. Preserve all existing items and totals.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TRIGGER rab_check_addon_charge ON public.rent_buddy_booking_payments;
DROP FUNCTION public.rab_check_addon_charge();
DROP FUNCTION public.rab_attach_booking_addons(uuid,uuid,uuid[]);
COMMIT;
