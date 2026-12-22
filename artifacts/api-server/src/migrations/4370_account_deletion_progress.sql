-- Preserve acknowledged cleanup counts across explicit retries of the same
-- receipt. Drain old API writers first. Rollback is in scripts/rollback/4370_account_deletion_progress.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';

-- Only the counters produced by the permanent deletion owner belong here.
-- Reject unexpected keys and non-integral values before changing a receipt.
CREATE OR REPLACE FUNCTION public.account_deletion_totals(p_prior jsonb,p_delta jsonb)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE item record; result jsonb := '{}'::jsonb; total numeric;
BEGIN
  IF jsonb_typeof(p_prior) IS DISTINCT FROM 'object' OR jsonb_typeof(p_delta) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'invalid deletion counts';
  END IF;
  FOR item IN SELECT * FROM jsonb_each(p_prior) UNION ALL SELECT * FROM jsonb_each(p_delta) LOOP
    IF item.key NOT IN ('posts','media_assets','media_events') OR jsonb_typeof(item.value)<>'number'
      OR item.value::text !~ '^[0-9]+$' THEN RAISE EXCEPTION 'invalid deletion count'; END IF;
    total := COALESCE((result->>item.key)::numeric,0) + item.value::text::numeric;
    IF total>9007199254740991 THEN RAISE EXCEPTION 'deletion count overflow'; END IF;
    result := jsonb_set(result,ARRAY[item.key],to_jsonb(total));
  END LOOP;
  RETURN result;
END;$fn$;

-- 4043 owns the dispatch fence. Keep its actor, generation, token and one-shot
-- checks, changing only the two assignments made under its existing row lock.
DO $upgrade$
DECLARE body text;
  original text := 'deleted_counts=p_deleted,tombstoned_counts=p_tombstoned';
  revised text := 'deleted_counts=public.account_deletion_totals(request.deleted_counts,p_deleted),tombstoned_counts=public.account_deletion_totals(request.tombstoned_counts,p_tombstoned)';
BEGIN
  IF public.account_deletion_terminal_ready() IS DISTINCT FROM true THEN RAISE EXCEPTION '4370 requires 4043'; END IF;
  body := pg_get_functiondef('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)'::regprocedure);
  IF position('FOR UPDATE' IN body)=0 OR position('request.execution_subject_id IS NOT NULL' IN body)=0 THEN
    RAISE EXCEPTION '4370 requires the original Auth dispatch fence';
  END IF;
  IF position(original IN body)>0 THEN EXECUTE replace(body,original,revised);
  ELSIF position(revised IN body)=0 THEN RAISE EXCEPTION '4370 unknown dispatch receipt definition'; END IF;
END;$upgrade$;

-- The original finish owner decides whether failure can release the claim.
-- Its row lock and the counter update commit together. An acknowledgement
-- lost after commit cannot apply a delta again with the consumed token.
CREATE OR REPLACE FUNCTION public.finish_account_deletion_attempt(p_request uuid,p_token uuid,p_success boolean,
  p_actor uuid,p_generation uuid,p_deleted jsonb,p_tombstoned jsonb,p_policy text,p_worker text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF p_success IS DISTINCT FROM false OR p_actor IS NULL OR p_generation IS NULL
    OR NULLIF(p_policy,'') IS NULL OR NULLIF(p_worker,'') IS NULL THEN RETURN false; END IF;
  PERFORM 1 FROM public.user_deletion_requests WHERE deletion_request_id=p_request
    AND recovery_generation=p_generation AND executed_by=p_actor AND execution_token=p_token
    AND status='executing' AND execution_subject_id IS NULL FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF public.finish_account_deletion_attempt(p_request,p_token,false) IS DISTINCT FROM true THEN
    RETURN false;
  END IF;
  UPDATE public.user_deletion_requests SET
    deleted_counts=public.account_deletion_totals(deleted_counts,p_deleted),
    tombstoned_counts=public.account_deletion_totals(tombstoned_counts,p_tombstoned),
    policy_version=p_policy,worker_version=p_worker
    WHERE deletion_request_id=p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'missing partial deletion receipt'; END IF;
  RETURN true;
END;$fn$;

-- A new API must refuse before destructive work on an old or partial schema.
CREATE OR REPLACE FUNCTION public.account_deletion_terminal_ready(p_protocol integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT p_protocol=2 AND public.account_deletion_terminal_ready()
    AND to_regprocedure('public.account_deletion_totals(jsonb,jsonb)') IS NOT NULL
    AND to_regprocedure('public.finish_account_deletion_attempt(uuid,uuid,boolean)') IS NOT NULL
    AND to_regprocedure('public.finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text)') IS NOT NULL
    AND position('public.account_deletion_totals(request.deleted_counts,p_deleted)' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0
    AND position('public.account_deletion_totals(request.tombstoned_counts,p_tombstoned)' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0;
$fn$;
REVOKE ALL ON FUNCTION public.account_deletion_totals(jsonb,jsonb),
  public.finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text),
  public.account_deletion_terminal_ready(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_totals(jsonb,jsonb),
  public.finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text),
  public.account_deletion_terminal_ready(integer) TO service_role;
COMMIT;
