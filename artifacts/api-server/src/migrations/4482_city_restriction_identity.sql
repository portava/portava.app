-- A restriction for a whole city exists once. Tested by src/test/db/rentBuddyAdminDecisions.db.test.ts. Applied nowhere.
--
-- rent_buddy_city_restrictions had UNIQUE (city, category). A restriction for a whole city has no category, and two rows
-- without one did not count as the same. So saving it a second time added a second row. The booking gate then found two
-- rows where it expects one, treated that as unreadable, and refused every booking in the city. 2304 repaired the same
-- fault in rent_buddy_launch_controls.
--
-- Rows: of several for the same city and category the newest stays, because it is what was decided last. Of rows from the
-- same moment the one with more restrictions stays. While there were several, none of them was used for a booking.
-- No other row changes.
-- The server does not depend on this: it changes an existing row itself, and it reads the same row out of several. Only two
-- first saves at the same moment need the constraint. The earlier server names the two columns in ON CONFLICT and works on.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4482-city-restriction-identity-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known text;
BEGIN
  SELECT string_agg(pg_get_constraintdef(oid),'; ' ORDER BY conname) INTO known FROM pg_constraint
    WHERE conrelid='public.rent_buddy_city_restrictions'::regclass AND contype='u';
  IF known IS NULL OR known NOT IN ('UNIQUE (city, category)','UNIQUE NULLS NOT DISTINCT (city, category)') THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4482): the key of rent_buddy_city_restrictions is not one this file knows (found %)',coalesce(known,'none');
  END IF;
END
$guard$;

LOCK TABLE public.rent_buddy_city_restrictions IN SHARE ROW EXCLUSIVE MODE;
DO $rows$
DECLARE removed integer;
BEGIN
  WITH ranked AS (
    SELECT id,row_number() OVER (PARTITION BY city,category ORDER BY created_at DESC,
        (require_public_meetup::int+disable_deposit_cash::int+require_full_in_app::int) DESC,id) AS place
      FROM public.rent_buddy_city_restrictions)
  DELETE FROM public.rent_buddy_city_restrictions r USING ranked WHERE ranked.id=r.id AND ranked.place>1;
  GET DIAGNOSTICS removed=ROW_COUNT;
  RAISE NOTICE '4482: % older row(s) for the same city and category removed',removed;
END
$rows$;

ALTER TABLE public.rent_buddy_city_restrictions DROP CONSTRAINT IF EXISTS rent_buddy_city_restrictions_city_category_key;
DO $key$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='public.rent_buddy_city_restrictions'::regclass
      AND conname='rent_buddy_city_restrictions_key_nnd') THEN
    ALTER TABLE public.rent_buddy_city_restrictions
      ADD CONSTRAINT rent_buddy_city_restrictions_key_nnd UNIQUE NULLS NOT DISTINCT (city,category);
  END IF;
END
$key$;
COMMIT;
