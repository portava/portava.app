-- Rollback of 4400_push_accepted_unconfirmed.sql (provisional number).
-- Safe with any server running. A server that knows the status is refused by
-- the restored check and ends such a row as 'failed' with its reason.
-- Rows already ended as 'accepted_unconfirmed' become 'failed' and keep the
-- word in last_error. They are never turned into 'sent': the provider gave no
-- ticket, so delivery is not known. Their delivery attempts are left as they
-- are (that column has no value list).
-- resolve_notification_dispatch() keeps the rule 4400 gave it: an attempt that
-- says accepted_unconfirmed is not a conclusive record. Those attempts stay in
-- the table after this rollback, so the rule is still needed; it changes
-- nothing where no such attempt exists. (Going back past 4387 needs a database
-- restore, owner decision A, and that removes the function with everything else.)
BEGIN;
DO $m$
DECLARE
  new_def CONSTANT text := $d$CHECK ((status = ANY (ARRAY['queued'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'accepted_unconfirmed'::text])))$d$;
  def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
   WHERE conrelid = 'public.push_retry_queue'::regclass AND conname = 'push_retry_queue_status_check';
  IF def IS DISTINCT FROM new_def THEN
    RAISE EXCEPTION 'unexpected push_retry_queue_status_check: %', coalesce(def, 'absent') USING ERRCODE = '55000';
  END IF;
  SET LOCAL lock_timeout = '5s';
  ALTER TABLE public.push_retry_queue DROP CONSTRAINT push_retry_queue_status_check;
  UPDATE public.push_retry_queue
     SET status = 'failed',
         last_error = 'accepted_unconfirmed: the provider answered with success and no ticket (status removed by the 4400 rollback)'
   WHERE status = 'accepted_unconfirmed';
  ALTER TABLE public.push_retry_queue ADD CONSTRAINT push_retry_queue_status_check
    CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'sent'::text, 'failed'::text]));
END $m$;
DELETE FROM public.schema_migration_ledger WHERE filename = '4400_push_accepted_unconfirmed.sql';
COMMIT;
