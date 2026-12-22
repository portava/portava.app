-- Undo 4411_trail_payment_operator_hold.sql. Stop the deletion workers first: one that
-- knows the rule does not start without it, and an older one would let the payer of a
-- payment go that somebody still has to settle. Undo 4411 before 4403 or 4395.
-- What operators recorded as sent back by hand belongs to 4395 and stays.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- 4403's own guard is not touched, so this also works where 4403 was undone first by mistake.
DROP TRIGGER refuse_identity_deletion_while_operator_needed ON public.user_deletion_requests;
DROP TRIGGER refuse_claim_while_operator_needed ON public.user_deletion_requests;
DROP FUNCTION public.refuse_deletion_while_operator_needed();
DROP FUNCTION public.account_trail_payment_needs_operator(uuid);
-- With its receipt left behind, the migration runner would never bring it back.
DO $$ BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4411_trail_payment_operator_hold.sql';
  END IF;
END $$;
COMMIT;
