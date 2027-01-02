-- Drain old workers before cutover. Never infer a count from an absent row.
-- Rollback lives in scripts/rollback/4376_account_media_progress.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $check$
BEGIN
  IF public.account_deletion_terminal_ready(2) IS DISTINCT FROM true
     AND public.account_deletion_terminal_ready(3) IS DISTINCT FROM true THEN
    RAISE EXCEPTION '4376 requires the 4370 partial receipt contract';
  END IF;
END;$check$;

-- p_actor is the media subject, as in 4031. p_admin owns the reviewed claim.
CREATE OR REPLACE FUNCTION public.lock_account_media_claim(p_actor uuid, p_admin uuid, p_request uuid,
  p_token uuid, p_generation uuid, p_policy text, p_worker text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  PERFORM 1 FROM public.user_deletion_requests
    WHERE deletion_request_id=p_request AND execution_token=p_token AND recovery_generation=p_generation
      AND executed_by=p_admin AND user_id=p_actor AND status='executing'
      AND execution_started_at IS NOT NULL AND execution_subject_id IS NULL FOR UPDATE;
  IF NOT FOUND OR nullif(btrim(p_policy),'') IS NULL OR nullif(btrim(p_worker),'') IS NULL
    OR NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=p_admin AND role='admin' AND account_status='active')
    OR EXISTS (SELECT 1 FROM public.user_account_states WHERE user_id=p_admin AND state IN ('banned','suspended')
      AND (expires_at IS NULL OR expires_at>clock_timestamp())) THEN
    RAISE EXCEPTION 'account media claim unavailable';
  END IF;
END;$fn$;

-- Invoke the existing bounded, fenced erasure. Its deletion and the increment
-- either both commit or both roll back, even when no response reaches Node.
CREATE OR REPLACE FUNCTION public.erase_media_events_for_actor(p_actor uuid,p_limit integer,
  p_admin uuid,p_request uuid,p_token uuid,p_generation uuid,p_policy text,p_worker text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE result jsonb;
BEGIN
  PERFORM public.lock_account_media_claim(p_actor,p_admin,p_request,p_token,p_generation,p_policy,p_worker);
  result := public.erase_media_events_for_actor(p_actor,p_limit);
  IF jsonb_typeof(result->'deleted') IS DISTINCT FROM 'number' OR (result->>'deleted')::integer NOT BETWEEN 0 AND 500
     OR jsonb_typeof(result->'more') IS DISTINCT FROM 'boolean' THEN
    RAISE EXCEPTION 'invalid media event progress';
  END IF;
  UPDATE public.user_deletion_requests SET
    deleted_counts=public.account_deletion_totals(deleted_counts,jsonb_build_object('media_events',result->'deleted')),
    policy_version=p_policy, worker_version=p_worker WHERE deletion_request_id=p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'event progress unavailable'; END IF;
  RETURN result;
END;$fn$;

-- Keep the source identity and 4041's verified purge barrier intact. No media
-- locators, event IDs or new personal identifiers are stored in the receipt.
CREATE OR REPLACE FUNCTION public.remove_account_media_asset(p_actor uuid,p_expected jsonb,
  p_admin uuid,p_request uuid,p_token uuid,p_generation uuid,p_policy text,p_worker text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE
  asset public.media_assets%ROWTYPE;
  manifest jsonb;
  removed jsonb;
  fields constant text[] := ARRAY['id','owner_user_id','uploader_user_id','version','storage_bucket',
    'storage_path','thumbnail_path','media_type','size_bytes','deleted_at','updated_at',
    'moderation_status','processing_status','purge_status'];
BEGIN
  PERFORM public.lock_account_media_claim(p_actor,p_admin,p_request,p_token,p_generation,p_policy,p_worker);
  IF jsonb_typeof(p_expected) IS DISTINCT FROM 'object' OR NOT (p_expected ?& fields)
     OR (p_expected - fields) <> '{}'::jsonb THEN RAISE EXCEPTION 'incomplete account media identity'; END IF;
  SELECT * INTO asset FROM public.media_assets WHERE id=(p_expected->>'id')::uuid
    AND p_actor IN (owner_user_id,uploader_user_id) AND deleted_at IS NOT NULL
    AND purge_status='completed' AND moderation_status='owner_deleted' AND processing_status='removed'
    FOR UPDATE;
  IF NOT FOUND OR NOT (to_jsonb(asset) @> (p_expected - 'updated_at' - 'deleted_at'))
     OR asset.updated_at IS DISTINCT FROM (p_expected->>'updated_at')::timestamptz
     OR asset.deleted_at IS DISTINCT FROM (p_expected->>'deleted_at')::timestamptz THEN
    RAISE EXCEPTION 'account media source changed';
  END IF;
  manifest := public.advance_media_object_purge(asset.id,asset.version,'manifest');
  IF manifest->'ok' IS DISTINCT FROM 'true'::jsonb OR manifest#>>'{completion,id}' IS NULL
    OR EXISTS (SELECT 1 FROM public.media_caption_translation_artifacts WHERE asset_id=asset.id)
    OR EXISTS (SELECT 1 FROM public.media_dubbing_artifacts WHERE asset_id=asset.id) THEN
    RAISE EXCEPTION 'account media purge unverified';
  END IF;
  DELETE FROM public.media_assets a WHERE a.id=asset.id AND a.version=asset.version RETURNING to_jsonb(a) INTO removed;
  IF NOT FOUND THEN RAISE EXCEPTION 'account media removal unavailable'; END IF;
  UPDATE public.user_deletion_requests SET
    deleted_counts=public.account_deletion_totals(deleted_counts,'{"media_assets":1}'::jsonb),
    policy_version=p_policy, worker_version=p_worker WHERE deletion_request_id=p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'asset progress unavailable'; END IF;
  RETURN jsonb_build_array((SELECT jsonb_object_agg(k,removed->k) FROM unnest(fields) k));
END;$fn$;

REVOKE ALL ON FUNCTION public.lock_account_media_claim(uuid,uuid,uuid,uuid,uuid,text,text),
  public.erase_media_events_for_actor(uuid,integer,uuid,uuid,uuid,uuid,text,text),
  public.remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.lock_account_media_claim(uuid,uuid,uuid,uuid,uuid,text,text),
  public.erase_media_events_for_actor(uuid,integer,uuid,uuid,uuid,uuid,text,text),
  public.remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text) TO service_role;

-- Refuse the previous media writer before claiming. Retain the full 4370
-- dispatch and partial receipt checks.
CREATE OR REPLACE FUNCTION public.account_deletion_terminal_ready(p_protocol integer)
RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
  SELECT p_protocol=3
    AND to_regprocedure('public.lock_account_media_claim(uuid,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL
    AND to_regprocedure('public.erase_media_events_for_actor(uuid,integer,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL
    AND to_regprocedure('public.remove_account_media_asset(uuid,jsonb,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL
    AND to_regprocedure('public.erase_media_events_for_actor(uuid,integer)') IS NOT NULL
    AND to_regprocedure('public.advance_media_object_purge(uuid,bigint,text,text,uuid)') IS NOT NULL
    AND public.account_deletion_terminal_ready()
    AND to_regprocedure('public.account_deletion_totals(jsonb,jsonb)') IS NOT NULL
    AND to_regprocedure('public.finish_account_deletion_attempt(uuid,uuid,boolean)') IS NOT NULL
    AND to_regprocedure('public.finish_account_deletion_attempt(uuid,uuid,boolean,uuid,uuid,jsonb,jsonb,text,text)') IS NOT NULL
    AND position('public.account_deletion_totals(request.deleted_counts,p_deleted)' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0
    AND position('public.account_deletion_totals(request.tombstoned_counts,p_tombstoned)' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0;
$fn$;

REVOKE ALL ON FUNCTION public.account_deletion_terminal_ready(integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_terminal_ready(integer) TO service_role;
COMMIT;
