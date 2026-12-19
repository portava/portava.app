-- PROVISIONAL NUMBER. Codex assigns the final one at integration.
-- Owner decision F (2026-12-18): a push the provider answered with success
-- but without a ticket ends as 'accepted_unconfirmed', not as 'sent'.
-- push_retry_queue.status gains that one value, and
-- resolve_notification_dispatch() (4387) learns that such an attempt is not a
-- conclusive record: it refuses 'recorded' while one exists, as it already
-- does for a pending attempt and for a 'sent' one without a ticket. No column
-- and no trigger changes. notification_delivery_attempts.status has no value
-- list and needs nothing.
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

-- The same function as in 4387 with one condition widened (accepted_unconfirmed).
-- CREATE OR REPLACE keeps the privileges 4387 set: no role but the owner may call it.
CREATE OR REPLACE FUNCTION public.resolve_notification_dispatch(
  p_notice uuid, p_claim uuid, p_outcome text, p_evidence text
) RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  active_retry boolean;
BEGIN
  PERFORM FROM public.notification_dispatch_pending
   WHERE notification_id = p_notice AND claim_id = p_claim AND started_at IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN
    IF EXISTS (SELECT FROM public.notification_dispatch_resolutions
        WHERE notification_id = p_notice AND claim_id = p_claim AND outcome = p_outcome AND evidence_ref = p_evidence)
    THEN RETURN false; END IF;
    RAISE EXCEPTION 'missing started claim or conflicting resolution' USING ERRCODE = '55000';
  END IF;
  SELECT EXISTS (SELECT FROM public.push_retry_queue WHERE notification_id = p_notice
     AND status IN ('queued', 'processing')) INTO active_retry;
  IF active_retry <> (p_outcome = 'retry_owned') THEN
    RAISE EXCEPTION 'resolution does not match retry ownership' USING ERRCODE = '55000';
  END IF;
  IF p_outcome = 'recorded' AND (
    NOT EXISTS (SELECT FROM public.notification_delivery_attempts WHERE notification_id = p_notice
        AND channel = 'push' AND status IN ('sent','delivered','failed','suppressed'))
    OR EXISTS (SELECT FROM public.notification_delivery_attempts WHERE notification_id = p_notice
        AND channel = 'push' AND (status IN ('pending', 'accepted_unconfirmed') OR (status = 'sent'
          AND metadata->'pushTicketAccepted' IS DISTINCT FROM 'true'::jsonb)))
  ) THEN
    RAISE EXCEPTION 'no conclusive push record' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.notification_dispatch_resolutions(notification_id, claim_id, outcome, evidence_ref)
    VALUES (p_notice, p_claim, p_outcome, p_evidence);
  DELETE FROM public.notification_dispatch_pending WHERE notification_id = p_notice AND claim_id = p_claim;
  RETURN true;
END $$;
