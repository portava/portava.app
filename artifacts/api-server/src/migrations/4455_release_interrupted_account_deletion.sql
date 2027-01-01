-- An administrator can release an account deletion that never reported back, and unknown earlier counts stay marked.
--
-- Owner decision, 27 December 2026: an administrator may release a stuck deletion after 15 minutes, and one is enough.
-- It turns nothing on. Permanent deletion has its own setting of the server, which nothing here reads or changes. The
-- release only gives the claim back. It erases nothing, and a new attempt still needs the reviewed claim.
-- Requires 4040, 4043, 4370, 4376 and 4378. Extends the existing receipt only.
-- Server and database can go in either order. The server offers the release only where the ledger has exactly this file;
-- an older server goes on holding such a request.
-- Rollback: db/rollback/2026-12-27-4455-release-interrupted-account-deletion-rollback.sql. It refuses while a marker is set.
-- How it was tested: docs/qualification/account-deletion-recovery/README.md.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $check$
BEGIN
  IF public.account_deletion_terminal_ready(4) IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'interrupted deletion release requires the protocol 4 receipt writers';
  END IF;
  IF to_regprocedure('public.release_interrupted_account_deletion(uuid,uuid,uuid,text)') IS NOT NULL THEN
    RAISE EXCEPTION 'release_interrupted_account_deletion is already installed';
  END IF;
END;$check$;

-- 1. An operator can return an interrupted, never dispatched attempt to the
--    existing retryable state. This grants no erasure: a new attempt still needs
--    the reviewed admin claim. The old token stops working in the same commit,
--    so a worker that comes back late cannot change a post, an asset, a count or
--    the receipt, and cannot obtain the Auth dispatch.
CREATE FUNCTION public.release_interrupted_account_deletion(p_actor uuid,p_request uuid,p_generation uuid,p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE request public.user_deletion_requests%ROWTYPE; subject uuid; authorized timestamptz;
BEGIN
  IF NULLIF(btrim(p_reason),'') IS NULL
    OR NOT EXISTS(SELECT 1 FROM public.profiles WHERE id=p_actor AND role='admin' AND account_status='active')
    OR EXISTS(SELECT 1 FROM public.user_account_states WHERE user_id=p_actor AND state IN ('banned','suspended')
      AND (expires_at IS NULL OR expires_at>clock_timestamp())) THEN
    RETURN jsonb_build_object('ok',false,'error','admin_reconciliation_required'); END IF;
  -- Same order as the claim owner: account lock, then the request row.
  SELECT user_id INTO subject FROM public.user_deletion_requests WHERE deletion_request_id=p_request;
  IF subject IS NOT NULL THEN PERFORM pg_advisory_xact_lock(hashtextextended('account-deletion:'||subject::text,0)); END IF;
  SELECT * INTO request FROM public.user_deletion_requests WHERE deletion_request_id=p_request FOR UPDATE;
  IF NOT FOUND OR request.recovery_generation IS DISTINCT FROM p_generation OR request.user_id IS DISTINCT FROM subject THEN
    RETURN jsonb_build_object('ok',false,'error','deletion_changed'); END IF;
  IF request.status='failed' AND request.failure_code='execution_interrupted' THEN
    RETURN jsonb_build_object('ok',true,'alreadyReleased',true); END IF;
  -- A dispatched Auth deletion belongs to settle_account_auth_deletion alone.
  IF request.status<>'executing' OR request.execution_token IS NULL OR request.user_id IS NULL
    OR request.execution_subject_id IS NOT NULL THEN
    RETURN jsonb_build_object('ok',false,'error','deletion_not_releasable'); END IF;
  -- execution_started_at is the FIRST start of this request. The audit row
  -- written by the claim carries the start of this attempt.
  SELECT max(created_at) INTO authorized FROM public.moderation_actions
    WHERE action_type='account_permanent_deletion_authorized' AND target_user_id=request.user_id
      AND metadata->>'deletion_request_id'=p_request::text AND metadata->>'execution_token'=request.execution_token::text;
  -- The wait avoids competing with a healthy worker. Safety rests on the token.
  IF COALESCE(authorized,request.execution_started_at) > clock_timestamp()-interval '15 minutes' THEN
    RETURN jsonb_build_object('ok',false,'error','deletion_still_running'); END IF;
  UPDATE public.user_deletion_requests SET status='failed',execution_token=NULL,execution_lease_expires_at=NULL,
    failure_code='execution_interrupted',retry_count=retry_count+1 WHERE deletion_request_id=p_request;
  INSERT INTO public.moderation_actions(target_user_id,performed_by,action_type,reason,metadata)
    VALUES(request.user_id,p_actor,'account_permanent_deletion_interrupted',btrim(p_reason),
      jsonb_build_object('deletion_request_id',p_request,'generation',p_generation,'execution_token',request.execution_token));
  RETURN jsonb_build_object('ok',true,'alreadyReleased',false);
END;$fn$;
REVOKE ALL ON FUNCTION public.release_interrupted_account_deletion(uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.release_interrupted_account_deletion(uuid,uuid,uuid,text) TO service_role;

-- 2. `{}` on a receipt no counting worker ever stamped means "not recorded".
--    Once a later attempt stamps its version that is no longer visible, so keep
--    it beside the counts. Never infer or backfill a number.
ALTER TABLE public.user_deletion_requests ADD COLUMN earlier_counts_unknown boolean NOT NULL DEFAULT false;
UPDATE public.user_deletion_requests SET earlier_counts_unknown=true
  WHERE worker_version IS NULL AND status<>'cancelled'
    AND (retry_count>0 OR execution_started_at IS NOT NULL OR NOT recovery_verified OR status IN ('executed','completed'));
COMMENT ON COLUMN public.user_deletion_requests.earlier_counts_unknown IS
  'True when an attempt ran before counts were recorded. deleted_counts and tombstoned_counts are then a lower bound, not a total.';

-- 3. The claim marks such a receipt from now on, before its attempt can stamp it.
--    Every erasing step follows the fence. Without one, an attempt that stopped
--    removed nothing, and there is nothing unknown. The service reads it the same way.
CREATE FUNCTION public.mark_unknown_deletion_counts() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF NOT OLD.recovery_verified OR ((OLD.retry_count>0 OR OLD.execution_started_at IS NOT NULL)
    AND EXISTS(SELECT 1 FROM public.media_event_erasure_fences WHERE user_id=OLD.user_id)) THEN
    NEW.earlier_counts_unknown:=true; END IF;
  RETURN NEW;
END;$fn$;
REVOKE ALL ON FUNCTION public.mark_unknown_deletion_counts() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER mark_unknown_deletion_counts BEFORE UPDATE OF status ON public.user_deletion_requests
  FOR EACH ROW WHEN (NEW.status='executing' AND OLD.status IS DISTINCT FROM 'executing' AND OLD.worker_version IS NULL)
  EXECUTE FUNCTION public.mark_unknown_deletion_counts();
DO $post$
DECLARE release text:='public.release_interrupted_account_deletion(uuid,uuid,uuid,text)';
BEGIN
  IF has_function_privilege('anon',release,'EXECUTE') OR has_function_privilege('authenticated',release,'EXECUTE')
     OR NOT has_function_privilege('service_role',release,'EXECUTE') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4455): only the server may release an interrupted deletion';
  END IF;
END $post$;
NOTIFY pgrst, 'reload schema';
COMMIT;
