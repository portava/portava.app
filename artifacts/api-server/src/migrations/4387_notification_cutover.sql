-- Coupled to 4362. Its rollback leaves the safety gates and audit history
-- installed and removes BOTH receipts, so the planner restores both in order.
-- Proposal C: a BEFORE INSERT consent trigger may withhold the entire row.
DO $patch$
DECLARE
  fn CONSTANT regprocedure := 'public.notification_insert_unless_duplicate(jsonb,jsonb)';
  anchor CONSTANT text := E'INTO v_row USING p_row;\n';
  fix CONSTANT text := E'  IF v_row.id IS NULL THEN\n    RETURN jsonb_build_object(''outcome'', ''duplicate'', ''reason'', ''consent_withheld'');\n  END IF;\n';
  body text;
BEGIN
  SELECT prosrc INTO STRICT body FROM pg_proc WHERE oid = fn;
  IF position(fix IN body) > 0 THEN RETURN; END IF;
  IF md5(body) <> '525b464f6a0f729dd7db7deaa405b290' THEN RAISE EXCEPTION 'unexpected definition of %', fn; END IF;
  EXECUTE replace(pg_get_functiondef(fn), anchor, anchor || fix);
END $patch$;

-- Fence old PostgREST producers, including requests already past their
-- duplicate check when rollback commits. Leave native SQL triggers alone.
CREATE OR REPLACE FUNCTION public.notification_require_guarded_writer()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  path text := rtrim(current_setting('request.path', true), '/');
BEGIN
  IF path = '/notifications' THEN
    RAISE EXCEPTION 'direct notification writes retired' USING ERRCODE = '55000';
  END IF;
  -- Also check at insert time, in case the API still has a cached receipt.
  IF path = '/rpc/notification_insert_unless_duplicate' THEN
    IF NOT EXISTS (SELECT FROM public.schema_migration_ledger
          WHERE filename = '4362_notification_atomic_delivery.sql'
            AND checksum = 'b58b537c0bd2923839b4420f10c1f397e412523456806d3a102b2c6f0cbd9fe2')
       OR NOT EXISTS (SELECT FROM public.schema_migration_ledger
          WHERE filename = '4387_notification_cutover.sql') THEN
      RAISE EXCEPTION 'notification writer is not ready' USING ERRCODE = '55000';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS notification_require_guarded_writer ON public.notifications;
CREATE TRIGGER notification_require_guarded_writer BEFORE INSERT ON public.notifications
  FOR EACH ROW EXECUTE FUNCTION public.notification_require_guarded_writer();

-- Old retry workers do not revalidate destinations. Require a fresh nonce
-- on every claim, including the next claim after stale-worker recovery.
ALTER TABLE public.push_retry_queue ADD COLUMN IF NOT EXISTS claim_nonce uuid;
CREATE OR REPLACE FUNCTION public.notification_require_retry_claim()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
BEGIN
  IF NEW.claim_nonce IS NULL OR NEW.claim_nonce IS NOT DISTINCT FROM OLD.claim_nonce THEN
    RAISE EXCEPTION 'upgrade the push retry worker before claiming' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS notification_require_retry_claim ON public.push_retry_queue;
CREATE TRIGGER notification_require_retry_claim BEFORE UPDATE ON public.push_retry_queue
  FOR EACH ROW WHEN (NEW.status = 'processing' AND OLD.status = 'queued')
  EXECUTE FUNCTION public.notification_require_retry_claim();

-- Operator-only. Store an opaque evidence reference, never payloads, device
-- addresses or provider responses. Keep the decision when the notice expires.
CREATE TABLE IF NOT EXISTS public.notification_dispatch_resolutions (
  notification_id uuid NOT NULL,
  claim_id uuid PRIMARY KEY,
  outcome text NOT NULL CHECK (outcome IN ('accepted', 'refused', 'unknown_no_replay', 'retry_owned', 'recorded')),
  evidence_ref text NOT NULL CHECK (evidence_ref ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$'),
  resolved_by name NOT NULL DEFAULT session_user,
  resolved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.notification_dispatch_resolutions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_dispatch_resolutions FROM PUBLIC, anon, authenticated, service_role;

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
        AND channel = 'push' AND (status = 'pending' OR (status = 'sent'
          AND metadata->'pushTicketAccepted' IS DISTINCT FROM 'true'::jsonb)))
  ) THEN
    RAISE EXCEPTION 'no conclusive push record' USING ERRCODE = '55000';
  END IF;
  INSERT INTO public.notification_dispatch_resolutions(notification_id, claim_id, outcome, evidence_ref)
    VALUES (p_notice, p_claim, p_outcome, p_evidence);
  DELETE FROM public.notification_dispatch_pending WHERE notification_id = p_notice AND claim_id = p_claim;
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION public.resolve_notification_dispatch(uuid,uuid,text,text) FROM PUBLIC, anon, authenticated, service_role;
NOTIFY pgrst, 'reload schema';
