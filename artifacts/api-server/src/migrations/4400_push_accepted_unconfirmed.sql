-- PROVISIONAL NUMBER. Codex assigns the final one at integration.
-- Owner decision F (2026-12-18): a push the provider answered with success
-- but without a ticket ends as 'accepted_unconfirmed', not as 'sent'.
-- push_retry_queue.status gains that one value. Nothing else changes: no
-- column, no function, no trigger. notification_delivery_attempts.status has
-- no value list and needs nothing.
--
-- Either order with the server is safe. A server that writes the status to a
-- database without this file is refused by the old check (23514) and ends the
-- row as 'failed' with a reason that names the cause; it never writes 'sent'.
-- A worker from before this file never reads or writes the new value: it
-- claims 'queued' rows and recovers 'processing' ones only.
DO $m$
DECLARE
  old_def CONSTANT text := $d$CHECK ((status = ANY (ARRAY['queued'::text, 'processing'::text, 'sent'::text, 'failed'::text])))$d$;
  new_def CONSTANT text := $d$CHECK ((status = ANY (ARRAY['queued'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'accepted_unconfirmed'::text])))$d$;
  def text;
BEGIN
  SELECT pg_get_constraintdef(oid) INTO def FROM pg_constraint
   WHERE conrelid = 'public.push_retry_queue'::regclass AND conname = 'push_retry_queue_status_check';
  IF def = new_def THEN RETURN; END IF;
  IF def IS DISTINCT FROM old_def THEN
    RAISE EXCEPTION 'unexpected push_retry_queue_status_check: %', coalesce(def, 'absent') USING ERRCODE = '55000';
  END IF;
  -- The queue is small and the new list is wider, so no stored row can fail it.
  SET LOCAL lock_timeout = '5s';
  ALTER TABLE public.push_retry_queue DROP CONSTRAINT push_retry_queue_status_check;
  ALTER TABLE public.push_retry_queue ADD CONSTRAINT push_retry_queue_status_check
    CHECK (status = ANY (ARRAY['queued'::text, 'processing'::text, 'sent'::text, 'failed'::text, 'accepted_unconfirmed'::text]));
END $m$;
