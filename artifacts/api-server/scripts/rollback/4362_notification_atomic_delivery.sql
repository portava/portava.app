-- Rollback 4362 after quiescing producers. Keep existing notices, receipts
-- and the dispatch table + claim operation for in-flight and unconfirmed jobs.
-- Leave one updated recovery worker until all unstarted work has drained.
-- Reconcile started jobs with the provider. Never clear claims to replay them.
-- Reapplying 4362 preserves the table and restores both writer overloads.
DROP FUNCTION IF EXISTS public.notification_insert_unless_duplicate(jsonb,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.notification_insert_unless_duplicate(jsonb, jsonb);

DO $check$
BEGIN
  IF to_regprocedure('public.notification_insert_unless_duplicate(jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'rollback incomplete: notification_insert_unless_duplicate still exists';
  END IF;
END
$check$;

NOTIFY pgrst, 'reload schema';
