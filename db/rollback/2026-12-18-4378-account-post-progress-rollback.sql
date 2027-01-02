-- Stop writers, reconcile partial requests and restore the protocol 3 worker
-- after this transaction. Completed counts and retained replies remain intact.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.user_deletion_requests IN SHARE ROW EXCLUSIVE MODE;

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
  IF EXISTS (SELECT 1 FROM public.user_deletion_requests WHERE status='executing'
    OR (status='failed' AND (deleted_counts<>'{}'::jsonb OR tombstoned_counts<>'{}'::jsonb))) THEN
    RAISE EXCEPTION '4378 rollback requires reconciliation of incomplete receipts';
  END IF;
  IF public.account_deletion_terminal_ready(4) IS DISTINCT FROM true OR position(protocol IN readiness)=0
    OR position(guard_sql||marker IN dispatch)=0 THEN RAISE EXCEPTION '4378 rollback requires protocol 4'; END IF;
  EXECUTE replace(readiness,protocol,'p_protocol=3');
  EXECUTE replace(dispatch,guard_sql||marker,marker);
END;$change$;
DROP FUNCTION public.erase_account_post(uuid,uuid,uuid,uuid,uuid,uuid,text,text);
DROP FUNCTION public.erase_account_post_comments(uuid,boolean,uuid,uuid,uuid,uuid,text,text);
DO $verify$
BEGIN
  IF public.account_deletion_terminal_ready(3) IS DISTINCT FROM true
    OR public.account_deletion_terminal_ready(4) IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'unexpected account cleanup protocol';
  END IF;
END;$verify$;
DELETE FROM public.schema_migration_ledger WHERE filename='4378_account_post_progress.sql';
COMMIT;
