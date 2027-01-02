-- Disable add-on writes and drain callers first. Preserve all existing items and totals.
BEGIN;
SET LOCAL lock_timeout = '10s';
DROP TRIGGER rab_check_addon_charge ON public.rent_buddy_booking_payments;
DROP FUNCTION public.rab_check_addon_charge();
DROP FUNCTION public.rab_attach_booking_addons(uuid,uuid,uuid[]);
-- Clear only this receipt in the same transaction so a later replay can reinstall it.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4412_rab_attach_booking_addons.sql';
  END IF;
END $$;
COMMIT;
