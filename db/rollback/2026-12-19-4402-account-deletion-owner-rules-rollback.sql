-- Undo 4402_account_deletion_owner_rules.sql. Stop the deletion workers first: one
-- that needs these rules refuses to start without them, and an older one would
-- erase a booking that is under way.
--
-- It keeps the references. Each is all that is left to ask an identity provider
-- about a copy it never confirmed erased, so the table goes only when it is empty.
BEGIN;
SET LOCAL lock_timeout = '3s';
DROP TRIGGER account_deletion_refuses_booking ON public.rent_buddy_bookings;
DROP TRIGGER refuse_claim_during_buddy_booking ON public.user_deletion_requests;
DROP FUNCTION public.account_deletion_rules_ready();
DROP FUNCTION public.refuse_buddy_booking_during_deletion();
DROP FUNCTION public.refuse_claim_during_buddy_booking();
DROP FUNCTION public.buddy_booking_underway(public.rent_buddy_booking_status);
DO $$ BEGIN
  LOCK TABLE public.identity_copies_unconfirmed IN ACCESS EXCLUSIVE MODE;
  IF EXISTS(SELECT 1 FROM public.identity_copies_unconfirmed) THEN
    RAISE NOTICE 'identity_copies_unconfirmed still names copies at a provider, so it stays';
  ELSE DROP TABLE public.identity_copies_unconfirmed; END IF;
  -- With its receipt left behind, the migration runner would never bring it back.
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4402_account_deletion_owner_rules.sql';
  END IF;
END $$;
COMMIT;
