-- Rollback of artifacts/api-server/src/migrations/4482_city_restriction_identity.sql.
--
-- The server may run on: it changes an existing restriction itself and reads the same row out of several. The fault that
-- comes back: two administrators who save the first restriction of a whole city at the same moment leave two rows.
--
-- Not undone: the older rows for the same city and category that 4482 removed. The newest one stayed. No row changes here.
-- Afterwards 4482 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.rent_buddy_city_restrictions'::regclass
      AND conname='rent_buddy_city_restrictions_key_nnd') THEN
    RAISE EXCEPTION '4482 is not installed';
  END IF;
END
$guard$;
ALTER TABLE public.rent_buddy_city_restrictions DROP CONSTRAINT rent_buddy_city_restrictions_key_nnd;
ALTER TABLE public.rent_buddy_city_restrictions
  ADD CONSTRAINT rent_buddy_city_restrictions_city_category_key UNIQUE (city,category);
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4482_city_restriction_identity.sql';
  END IF;
END
$receipt$;
COMMIT;
