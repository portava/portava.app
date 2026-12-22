-- Undo 4411_trail_payment_operator_hold.sql. Stop the deletion workers first: one that
-- knows the rule does not start without it, and an older one would let the payer of a
-- payment go that somebody still has to settle. Undo 4411 before 4403 or 4395.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- 4403's guard, word for word.
CREATE OR REPLACE FUNCTION public.refuse_deletion_while_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE public.buddy_booking_underway(b.status)
    AND (b.traveler_id=NEW.user_id OR b.buddy_id IN (SELECT id FROM public.rent_buddy_profiles WHERE user_id=NEW.user_id))) THEN
    RAISE EXCEPTION 'buddy_booking_underway'; END IF;
  -- A no-show becomes a dispute when its waiting time ends. The booking says so as
  -- well, and is all there is when the dispute itself could not be written.
  IF EXISTS(SELECT 1 FROM public.rent_buddy_bookings b WHERE b.traveler_id=NEW.user_id AND (b.status::text IN ('disputed','no_show_pending')
    OR EXISTS(SELECT 1 FROM public.rent_buddy_disputes d WHERE d.booking_id=b.id AND d.status::text IN ('open','reviewing')))) THEN
    RAISE EXCEPTION 'buddy_dispute_open'; END IF;
  IF public.account_trail_payment_open(NEW.user_id) THEN RAISE EXCEPTION 'trail_payment_open'; END IF;
  RETURN NEW;
END;$fn$;
-- Where 4403 was undone first, there is no guard to put back, and one left here would stop
-- 4403 from being installed again. With a trigger still on it, this is an error.
DO $$ BEGIN IF to_regprocedure('public.account_trail_payment_open(uuid)') IS NULL THEN DROP FUNCTION public.refuse_deletion_while_held(); END IF; END $$;
DROP FUNCTION public.account_trail_payment_needs_operator(uuid);
-- With its receipt left behind, the migration runner would never bring it back.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4411_trail_payment_operator_hold.sql';
  END IF;
END $$;
COMMIT;
