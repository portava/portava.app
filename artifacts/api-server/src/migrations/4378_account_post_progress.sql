-- Drain deletion workers before switching to protocol 4. Rollback is paired
-- with the previous application in scripts/rollback/4378_account_post_progress.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $check$
BEGIN
  IF (public.account_deletion_terminal_ready(3) IS DISTINCT FROM true
      AND public.account_deletion_terminal_ready(4) IS DISTINCT FROM true)
     OR to_regprocedure('public.tombstone_post(uuid)') IS NULL THEN
    RAISE EXCEPTION '4378 requires the 4376 receipt writer and the 2141 tombstone owner';
  END IF;
END;$check$;

-- Keep the original decision for each post. Read interest after locking the
-- current author's row. A reply committing before the lock is visible here.
-- The 4376 helper locks the same reviewed request and checks current authority.
CREATE OR REPLACE FUNCTION public.erase_account_post(p_actor uuid,p_post_id uuid,
  p_admin uuid,p_request uuid,p_token uuid,p_generation uuid,p_policy text,p_worker text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
DECLARE keep_thread boolean;
BEGIN
  PERFORM public.lock_account_media_claim(p_actor,p_admin,p_request,p_token,p_generation,p_policy,p_worker);
  PERFORM 1 FROM public.posts WHERE id=p_post_id AND author_id=p_actor FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'account post no longer belongs to this request'; END IF;

  keep_thread := EXISTS (SELECT 1 FROM public.posts_comments
      WHERE post_id=p_post_id AND user_id IS NOT NULL AND user_id<>p_actor)
    OR EXISTS (SELECT 1 FROM public.moderation_reports
      WHERE subject_type='post' AND subject_id=p_post_id::text);
  IF keep_thread THEN
    IF public.tombstone_post(p_post_id) IS DISTINCT FROM true THEN
      RAISE EXCEPTION 'account post tombstone refused';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.posts WHERE id=p_post_id AND author_id IS NULL AND tombstoned_at IS NOT NULL
        AND content='Post removed.'
    ) THEN RAISE EXCEPTION 'account post tombstone unavailable'; END IF;
  ELSE
    DELETE FROM public.posts WHERE id=p_post_id AND author_id=p_actor;
    IF NOT FOUND THEN RAISE EXCEPTION 'account post deletion unavailable'; END IF;
  END IF;
  UPDATE public.user_deletion_requests SET
    deleted_counts=public.account_deletion_totals(deleted_counts,jsonb_build_object('posts',(NOT keep_thread)::integer)),
    tombstoned_counts=public.account_deletion_totals(tombstoned_counts,jsonb_build_object('posts',keep_thread::integer)),
    policy_version=p_policy,worker_version=p_worker WHERE deletion_request_id=p_request;
  IF NOT FOUND THEN RAISE EXCEPTION 'post progress unavailable'; END IF;
  RETURN jsonb_build_object('postId',p_post_id,'disposition',CASE WHEN keep_thread THEN 'tombstoned' ELSE 'deleted' END);
END;$fn$;

-- 2141 preserves reply chains at Auth removal. The explicit content cleanup
-- must do the same. Lock the departing author's rows before checking child FKs.
-- Work backwards from replies by other people, including older nested threads.
-- The legacy content-only service has no permanent claim or Auth dispatch.
CREATE OR REPLACE FUNCTION public.erase_account_post_comments(p_actor uuid,p_content_only boolean,
  p_admin uuid,p_request uuid,p_token uuid,p_generation uuid,p_policy text,p_worker text)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,pg_temp AS $fn$
BEGIN
  IF p_content_only IS TRUE THEN
    IF p_actor IS NULL OR num_nonnulls(p_admin,p_request,p_token,p_generation,p_policy,p_worker)<>0 THEN
      RAISE EXCEPTION 'mixed account comment cleanup modes';
    END IF;
  ELSE
    PERFORM public.lock_account_media_claim(p_actor,p_admin,p_request,p_token,p_generation,p_policy,p_worker);
  END IF;
  PERFORM 1 FROM public.posts_comments WHERE user_id=p_actor ORDER BY id FOR UPDATE;
  WITH RECURSIVE keep(id,parent_comment_id) AS (
    SELECT c.id,c.parent_comment_id FROM public.posts_comments c WHERE c.user_id=p_actor
      AND EXISTS (SELECT 1 FROM public.posts_comments r WHERE r.parent_comment_id=c.id
        AND r.user_id IS DISTINCT FROM p_actor)
    UNION
    SELECT p.id,p.parent_comment_id FROM public.posts_comments p JOIN keep k ON k.parent_comment_id=p.id
      WHERE p.user_id=p_actor
  )
  UPDATE public.posts_comments c SET user_id=NULL,body='Comment removed.',original_language=NULL,updated_at=now()
    FROM keep k WHERE c.id=k.id AND c.user_id=p_actor;
  -- Never cascade a retained reply if an update was suppressed.
  IF EXISTS (SELECT 1 FROM public.posts_comments c JOIN public.posts_comments r ON r.parent_comment_id=c.id
      WHERE c.user_id=p_actor AND r.user_id IS DISTINCT FROM p_actor) THEN
    RAISE EXCEPTION 'account comment thread still attached';
  END IF;
  DELETE FROM public.posts_comments WHERE user_id=p_actor;
  IF EXISTS (SELECT 1 FROM public.posts_comments WHERE user_id=p_actor) THEN
    RAISE EXCEPTION 'account comment cleanup incomplete';
  END IF;
  RETURN true;
END;$fn$;

REVOKE ALL ON FUNCTION public.erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text),
  public.erase_account_post_comments(uuid,boolean,uuid,uuid,uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text),
  public.erase_account_post_comments(uuid,boolean,uuid,uuid,uuid,uuid,text,text) TO service_role;

-- Keep the 4043 dispatch fence and 4370 accumulation. Reject surviving posts
-- and comments under the dispatch owner's existing request lock.
DO $change$
DECLARE
  dispatch text := pg_get_functiondef('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)'::regprocedure);
  readiness text := pg_get_functiondef('public.account_deletion_terminal_ready(integer)'::regprocedure);
  marker text := '  UPDATE public.user_deletion_requests SET execution_subject_id=request.user_id';
  guard_sql text := $guard$  IF EXISTS (SELECT 1 FROM public.posts WHERE author_id=request.user_id) OR
     EXISTS (SELECT 1 FROM public.posts_comments WHERE user_id=request.user_id) THEN RETURN false; END IF;
$guard$;
  protocol text := $protocol$p_protocol=4
    AND to_regprocedure('public.erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL
    AND to_regprocedure('public.erase_account_post_comments(uuid,boolean,uuid,uuid,uuid,uuid,text,text)') IS NOT NULL
    AND to_regprocedure('public.tombstone_post(uuid)') IS NOT NULL
    AND position('public.posts_comments WHERE user_id=request.user_id' IN pg_get_functiondef(
      to_regprocedure('public.prepare_account_auth_deletion(uuid,uuid,uuid,uuid,jsonb,jsonb,text,text)')))>0$protocol$;
BEGIN
  IF position('FOR UPDATE' IN dispatch)=0 OR position(marker IN dispatch)=0 THEN
    RAISE EXCEPTION '4378 requires the locked Auth dispatch owner';
  END IF;
  IF position(guard_sql||marker IN dispatch)=0 THEN EXECUTE replace(dispatch,marker,guard_sql||marker); END IF;
  IF position(protocol IN readiness)=0 THEN EXECUTE replace(readiness,'p_protocol=3',protocol); END IF;
END;$change$;
DO $verify$
BEGIN
  IF public.account_deletion_terminal_ready(4) IS DISTINCT FROM true
    OR public.account_deletion_terminal_ready(3) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected account cleanup protocol';
  END IF;
END;$verify$;
COMMIT;
