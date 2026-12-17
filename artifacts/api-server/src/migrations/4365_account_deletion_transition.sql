-- Serialize reviewed account deletion, cancellation and reactivation. No worker or flag is enabled.
-- Existing owners: 2140, 2178 and 4002. All writers must cut over together.
BEGIN;

CREATE OR REPLACE FUNCTION public.account_deletion_transition(
  p_action text, p_user uuid, p_request uuid DEFAULT NULL,
  p_requested timestamptz DEFAULT NULL, p_due timestamptz DEFAULT NULL,
  p_claim uuid DEFAULT NULL, p_admin uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public
AS $function$
DECLARE
  r public.user_deletion_requests%ROWTYPE;
  subject_status text;
  observed_at timestamptz;
  token uuid;
  reply_state text;
BEGIN
  IF p_action IS NULL OR p_user IS NULL OR
     p_action NOT IN ('schedule','cancel','reactivate','reserve','begin') THEN
    RETURN jsonb_build_object('state','invalid');
  END IF;

  -- Use the same profile-first ordering even when a request row does not
  -- exist yet. Lock the admin at the final check as well as at review.
  PERFORM id FROM public.profiles WHERE id IN (p_user,p_admin) ORDER BY id FOR UPDATE;
  SELECT account_status INTO subject_status FROM public.profiles WHERE id = p_user;
  IF NOT FOUND OR subject_status IS NULL OR subject_status NOT IN ('active','deactivated','pending_deletion') THEN
    RETURN jsonb_build_object('state','unavailable');
  END IF;
  SELECT * INTO r FROM public.user_deletion_requests WHERE user_id = p_user FOR UPDATE;
  observed_at := clock_timestamp();

  IF r.status IS NOT NULL AND r.status NOT IN ('cancelled','pending') THEN
    RETURN jsonb_build_object('state','in_progress');
  END IF;

  IF p_action IN ('schedule','cancel','reactivate') THEN
    IF p_action = 'schedule' THEN
      IF r.status = 'cancelled' THEN
        -- Keep the old random receipt and allocate a distinct row even if a
        -- new request is submitted with the very same wall-clock timestamps.
        UPDATE public.user_deletion_requests SET user_id = NULL
          WHERE deletion_request_id = r.deletion_request_id;
      END IF;
      IF r.status IS DISTINCT FROM 'pending' THEN
        INSERT INTO public.user_deletion_requests (user_id,requested_at,scheduled_at,status)
          VALUES (p_user,observed_at,observed_at + interval '720 hours','pending') RETURNING * INTO r;
      END IF;
      reply_state := 'scheduled';
    ELSE
      IF p_action = 'reactivate' AND subject_status <> 'deactivated' THEN
        RETURN jsonb_build_object('state','unavailable');
      END IF;
      IF r.status = 'pending' THEN
        IF p_request IS DISTINCT FROM r.deletion_request_id
            OR p_requested IS DISTINCT FROM r.requested_at OR p_due IS DISTINCT FROM r.scheduled_at THEN
          RETURN jsonb_build_object('state','changed');
        END IF;
        UPDATE public.user_deletion_requests
           SET status = 'cancelled', cancelled_at = observed_at, execution_token = NULL,
               execution_lease_expires_at = NULL, execution_started_at = NULL, executed_by = NULL
         WHERE deletion_request_id = r.deletion_request_id;
      ELSIF p_action = 'cancel' OR p_request IS NOT NULL THEN
        RETURN jsonb_build_object('state','changed');
      END IF;
      reply_state := CASE WHEN p_action = 'cancel' THEN 'cancelled' ELSE 'reactivated' END;
    END IF;

    UPDATE public.profiles
       SET account_status = CASE WHEN p_action = 'schedule' THEN 'deactivated' ELSE 'active' END
     WHERE id = p_user;
    IF NOT FOUND THEN RAISE EXCEPTION 'Account state update missing'; END IF;
    -- Apply visibility in the same transaction. A delayed restore must never
    -- make a newly scheduled account discoverable again.
    IF p_action = 'schedule' THEN
      INSERT INTO public.user_account_states(user_id,state,updated_at)
        VALUES (p_user,'deactivated',observed_at)
        ON CONFLICT (user_id,state) DO UPDATE SET updated_at = EXCLUDED.updated_at;
    ELSE
      DELETE FROM public.user_account_states WHERE user_id = p_user AND state = 'deactivated';
    END IF;
    INSERT INTO public.profile_privacy_settings(user_id,allow_profile_discovery,updated_at)
      VALUES (p_user,p_action <> 'schedule',observed_at)
      ON CONFLICT (user_id) DO UPDATE
         SET allow_profile_discovery = EXCLUDED.allow_profile_discovery, updated_at = EXCLUDED.updated_at;
    RETURN jsonb_build_object('state',reply_state,'request',r.deletion_request_id,'scheduledAt',r.scheduled_at);
  END IF;

  IF r.status IS DISTINCT FROM 'pending' OR p_request IS DISTINCT FROM r.deletion_request_id
      OR p_requested IS DISTINCT FROM r.requested_at OR p_due IS DISTINCT FROM r.scheduled_at THEN
    RETURN jsonb_build_object('state','changed');
  END IF;
  IF subject_status = 'active' THEN
    -- The account and a legacy pending request disagree. Reconcile first.
    RETURN jsonb_build_object('state','changed');
  END IF;
  IF p_admin IS NOT NULL THEN
    IF NOT EXISTS (SELECT FROM public.profiles WHERE id=p_admin AND role='admin' AND account_status='active') THEN
      RETURN jsonb_build_object('state','denied');
    END IF;
  ELSE
    -- A tick can have read the queue before an operator disabled the worker.
    PERFORM flag FROM public.feature_flags
      WHERE flag='account_deletion_worker_enabled' AND enabled IS TRUE FOR SHARE;
    IF NOT FOUND THEN RETURN jsonb_build_object('state','disabled'); END IF;
    observed_at := clock_timestamp();
    IF r.scheduled_at > observed_at THEN RETURN jsonb_build_object('state','early'); END IF;
  END IF;

  IF p_action = 'reserve' THEN
    IF r.execution_token IS NOT NULL AND
       (r.execution_lease_expires_at IS NULL OR r.execution_lease_expires_at > observed_at) THEN
      RETURN jsonb_build_object('state','busy');
    END IF;
    token := gen_random_uuid();
    UPDATE public.user_deletion_requests
       SET execution_token=token, execution_lease_expires_at=observed_at + interval '60 seconds',
           execution_started_at=NULL, executed_by=p_admin
     WHERE deletion_request_id=r.deletion_request_id;
    RETURN jsonb_build_object('state','reserved','request',r.deletion_request_id,'token',token);
  END IF;

  IF p_claim IS NULL OR r.execution_token IS DISTINCT FROM p_claim
     OR r.executed_by IS DISTINCT FROM p_admin OR r.execution_lease_expires_at IS NULL
     OR r.execution_lease_expires_at <= observed_at THEN
    RETURN jsonb_build_object('state','expired');
  END IF;
  -- Crossing this boundary is irreversible. A lease timeout must NEVER hand
  -- partially erased data to another executor. Only a pending reservation
  -- can be reclaimed. Failure after begin requires receipt reconciliation.
  UPDATE public.user_deletion_requests SET status='executing',execution_started_at=observed_at
    WHERE deletion_request_id=r.deletion_request_id;
  RETURN jsonb_build_object('state','executing','request',r.deletion_request_id,'token',p_claim);
END
$function$;

REVOKE ALL ON FUNCTION public.account_deletion_transition(text,uuid,uuid,timestamptz,timestamptz,uuid,uuid)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_transition(text,uuid,uuid,timestamptz,timestamptz,uuid,uuid)
  TO service_role;
COMMIT;
