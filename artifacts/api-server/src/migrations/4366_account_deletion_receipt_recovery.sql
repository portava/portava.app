-- One checkpoint for the existing reviewed deletion. Never authorizes a new cascade.
-- Deploy after 4365 with legacy workers stopped. No worker setting changes.
BEGIN;

ALTER TABLE public.user_deletion_requests ADD COLUMN IF NOT EXISTS auth_check_after timestamptz;
COMMENT ON COLUMN public.user_deletion_requests.auth_check_after IS
  'Earliest read-only Auth reconciliation of an executing receipt. Cleared with its subject on completion.';

CREATE OR REPLACE FUNCTION public.account_deletion_auth_checkpoint(
  p_action text, p_user uuid, p_request uuid, p_requested timestamptz, p_due timestamptz,
  p_claim uuid, p_policy text, p_worker text, p_deleted jsonb, p_tombstoned jsonb, p_check_after timestamptz
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  r public.user_deletion_requests%ROWTYPE;
  observed_at timestamptz;
BEGIN
  -- Check deployment compatibility before the irreversible start.
  IF p_action='preflight' AND EXISTS (
    SELECT FROM public.user_deletion_requests WHERE deletion_request_id=p_request
      AND user_id=p_user AND requested_at=p_requested AND scheduled_at=p_due
      AND status='pending' AND execution_token=p_claim AND auth_check_after IS NULL
  ) THEN
    RETURN jsonb_build_object('state','ready','request',p_request,'token',p_claim);
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('prepare','recover') OR p_user IS NULL OR p_claim IS NULL
     OR nullif(p_policy,'') IS NULL OR nullif(p_worker,'') IS NULL
     OR jsonb_typeof(p_deleted) IS DISTINCT FROM 'object' OR jsonb_typeof(p_tombstoned) IS DISTINCT FROM 'object' THEN
    RETURN jsonb_build_object('state','invalid');
  END IF;
  -- Only actual count fields in this worker version may enter the receipt.
  IF EXISTS (SELECT FROM jsonb_each(p_deleted) WHERE key NOT IN ('media_assets','posts')
             OR jsonb_typeof(value)<>'number' OR value::text !~ '^[0-9]{1,15}$')
     OR EXISTS (SELECT FROM jsonb_each(p_tombstoned) WHERE key <> 'posts'
             OR jsonb_typeof(value)<>'number' OR value::text !~ '^[0-9]{1,15}$') THEN
    RETURN jsonb_build_object('state','invalid');
  END IF;

  -- Same lock order as 4365. A successful UPDATE with zero affected profile
  -- rows is not evidence that the subject was actually anonymised.
  PERFORM id FROM public.profiles WHERE id=p_user AND account_status='deleted'
    AND handle='deleted_'||replace(p_user::text,'-','') AND name='Deleted User' AND display_name='Deleted User'
    AND username IS NULL AND full_name IS NULL AND bio IS NULL AND avatar_url IS NULL
    AND cover_photo_url IS NULL AND home_city IS NULL AND home_country IS NULL AND current_city IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','profile_changed'); END IF;
  SELECT * INTO r FROM public.user_deletion_requests WHERE deletion_request_id=p_request
    AND user_id=p_user AND requested_at=p_requested AND scheduled_at=p_due
    AND status='executing' AND execution_token=p_claim AND execution_started_at IS NOT NULL
    AND completed_at IS NULL AND cancelled_at IS NULL AND failure_code IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','changed'); END IF;

  IF p_action='prepare' THEN
    IF p_check_after IS NOT NULL OR r.auth_check_after IS NOT NULL THEN
      RETURN jsonb_build_object('state','changed');
    END IF;
    UPDATE public.user_deletion_requests SET
      auth_check_after=clock_timestamp()+interval '15 minutes', policy_version=p_policy, worker_version=p_worker,
      deleted_counts=p_deleted, tombstoned_counts=p_tombstoned
    WHERE deletion_request_id=p_request;
    IF NOT FOUND THEN RAISE EXCEPTION 'Deletion checkpoint missing'; END IF;
    RETURN jsonb_build_object('state','prepared','request',p_request,'token',p_claim);
  END IF;

  -- The provider lookup belongs to this specific polling attempt. A previous
  -- reply cannot take over after another worker acquired the next check.
  PERFORM flag FROM public.feature_flags
    WHERE flag='account_deletion_worker_enabled' AND enabled IS TRUE FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('state','disabled'); END IF;
  observed_at := clock_timestamp();
  IF p_check_after IS NULL OR r.auth_check_after IS DISTINCT FROM p_check_after OR p_check_after <= observed_at
     OR r.retry_count < 1 OR r.policy_version IS DISTINCT FROM p_policy OR r.worker_version IS DISTINCT FROM p_worker
     OR r.deleted_counts IS DISTINCT FROM p_deleted OR r.tombstoned_counts IS DISTINCT FROM p_tombstoned THEN
    RETURN jsonb_build_object('state','changed');
  END IF;

  -- The original worker may have died on either side of its bookkeeping write.
  INSERT INTO public.user_account_states(user_id,state,reason,set_by,created_at)
    VALUES (p_user,'deleted','Account deletion confirmed on reconciliation',r.executed_by,r.execution_started_at)
    ON CONFLICT (user_id,state) DO NOTHING;
  UPDATE public.user_deletion_requests SET user_id=NULL, status='completed', executed_by=NULL,
    executed_at=r.execution_started_at, completed_at=observed_at, auth_check_after=NULL,
    execution_token=NULL, execution_started_at=NULL, execution_lease_expires_at=NULL
    WHERE deletion_request_id=p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'Recovered receipt missing'; END IF;
  RETURN jsonb_build_object('state','completed','request',p_request);
END
$function$;

CREATE OR REPLACE FUNCTION public.account_deletion_auth_due(p_policy text, p_worker text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  batch jsonb;
  observed_at timestamptz;
BEGIN
  PERFORM flag FROM public.feature_flags
    WHERE flag='account_deletion_worker_enabled' AND enabled IS TRUE FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('checks','[]'::jsonb,'needs_review',false); END IF;
  observed_at := clock_timestamp();
  -- Bound provider reads separately from the existing destructive batch.
  -- Move uncertain results behind older checks and never reissue execution.
  WITH due AS (
    SELECT deletion_request_id FROM public.user_deletion_requests
      WHERE status='executing' AND auth_check_after <= observed_at
        AND policy_version=p_policy AND worker_version=p_worker
        AND user_id IS NOT NULL AND execution_token IS NOT NULL AND execution_started_at IS NOT NULL
        AND completed_at IS NULL AND cancelled_at IS NULL AND failure_code IS NULL
      ORDER BY auth_check_after, deletion_request_id LIMIT 10 FOR UPDATE SKIP LOCKED
  ), checked AS (
    UPDATE public.user_deletion_requests r SET auth_check_after=observed_at+interval '15 minutes',
      retry_count=retry_count+1 FROM due WHERE r.deletion_request_id=due.deletion_request_id
      RETURNING r.user_id, r.deletion_request_id, r.requested_at, r.scheduled_at, r.execution_token,
        r.auth_check_after, r.deleted_counts, r.tombstoned_counts
  )
  SELECT coalesce(jsonb_agg(to_jsonb(checked)), '[]'::jsonb) INTO batch FROM checked;
  -- Alert on older executions without a usable checkpoint. Never assume an
  -- owner is dead or grant a second start because the check window elapsed.
  RETURN jsonb_build_object('checks',batch,'needs_review',EXISTS (
    SELECT FROM public.user_deletion_requests
      WHERE status='failed' OR (status='executing'
        AND coalesce(execution_started_at,requested_at) <= observed_at-interval '15 minutes'
        AND (auth_check_after IS NULL OR user_id IS NULL OR failure_code IS NOT NULL
          OR policy_version IS DISTINCT FROM p_policy OR worker_version IS DISTINCT FROM p_worker
          OR cancelled_at IS NOT NULL OR completed_at IS NOT NULL))
  ));
END
$function$;

REVOKE ALL ON FUNCTION public.account_deletion_auth_checkpoint(text,uuid,uuid,timestamptz,timestamptz,uuid,text,text,jsonb,jsonb,timestamptz),
  public.account_deletion_auth_due(text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_auth_checkpoint(text,uuid,uuid,timestamptz,timestamptz,uuid,text,text,jsonb,jsonb,timestamptz),
  public.account_deletion_auth_due(text,text) TO service_role;
COMMIT;
