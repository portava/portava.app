-- Rollback 4362 after quiescing producers. Keep existing notices, delivery attempts
-- and the dispatch table + claim operation for in-flight and unconfirmed jobs.
-- Leave one updated recovery worker until all unstarted work has drained.
-- Reconcile started jobs with the provider. Never clear claims to replay them.
-- Restore 4362 and 4387 together through the planner.
--
-- This script REFUSES (SQLSTATE 55000, nothing changed) while it can see that
-- the rollback is unsafe:
--   1. a send is still waiting (started_at IS NULL): after the writers are gone
--      only an upgraded recovery worker can dispatch it, so drain first;
--   2. a send was started and never retired (started_at IS NOT NULL): its
--      delivery is uncertain and no worker will repeat it. Classify it with
--      docs/qualification/rc-notification-cutover/reconcile-started-deliveries.sql,
--      then use resolve_notification_dispatch for that exact claim;
--   3. another session is inside the guarded writer right now: producers are
--      not quiesced;
--   4. this role cannot see what other sessions are running, so check 3 cannot
--      be made. SET rollback_4362.accept_uninspected_sessions = 'on' first to
--      proceed on other evidence that producers are stopped.
--
-- Pause apply jobs. Remove both receipts atomically so a planned restore
-- reinstalls 4362 and its 4387 consent patch. Keep the direct-write and retry
-- gates, claim function and resolution history. Writes stay unavailable until
-- both migrations and their receipts have been restored. Drain before rollback.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Handoffs insert, claims update and cleanups delete: all wait behind this.
LOCK TABLE public.notification_dispatch_pending IN SHARE ROW EXCLUSIVE MODE;

-- applying 4362 and 4387 again would put 4387's function over 4400's. An alert waiting for its retry is
-- sent by neither worker afterwards.
DO $order$
DECLARE waiting bigint;
BEGIN
 LOCK TABLE public.push_retry_queue IN SHARE ROW EXCLUSIVE MODE;
 IF EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.push_retry_queue'::regclass AND conname='push_retry_queue_status_check'
     AND position('accepted_unconfirmed' IN pg_get_constraintdef(oid))>0) THEN RAISE EXCEPTION 'Roll back 4400 before 4362' USING ERRCODE = '55000'; END IF;
 SELECT count(*) INTO waiting FROM public.push_retry_queue WHERE status IN ('queued','processing');
 IF waiting>0 THEN RAISE EXCEPTION 'rollback 4362 refused: % push retry(ies) still queued or processing',waiting USING ERRCODE = '55000'; END IF;
END $order$;

DO $preflight$
DECLARE
  v_waiting bigint;
  v_started bigint;
  v_writers bigint;
  v_hidden  bigint;
BEGIN
  SELECT count(*) FILTER (WHERE started_at IS NULL), count(*) FILTER (WHERE started_at IS NOT NULL)
    INTO v_waiting, v_started
    FROM public.notification_dispatch_pending;
  IF v_waiting > 0 THEN
    RAISE EXCEPTION 'rollback 4362 refused: % send(s) still waiting for dispatch', v_waiting
      USING ERRCODE = '55000',
            HINT = 'Stop producers, keep one upgraded recovery worker running until notification_dispatch_pending has no row with started_at IS NULL, then run this again.';
  END IF;
  IF v_started > 0 THEN
    RAISE EXCEPTION 'rollback 4362 refused: % started send(s) not reconciled', v_started
      USING ERRCODE = '55000',
            HINT = 'Classify each with reconcile-started-deliveries.sql, decide the uncertain ones against the provider, then retire the row by notification_id and claim_id. Never clear a claim to replay it.';
  END IF;
  -- A session this role may not inspect shows no state at all, only the
  -- placeholder text, so it is counted apart from the state filter.
  SELECT count(*) FILTER (WHERE query ILIKE '%notification_insert_unless_duplicate%'
                            AND state IN ('active', 'idle in transaction', 'idle in transaction (aborted)')),
         count(*) FILTER (WHERE query = '<insufficient privilege>')
    INTO v_writers, v_hidden
    FROM pg_stat_activity
   WHERE pid <> pg_backend_pid()
     AND datname = current_database();
  IF v_writers > 0 THEN
    RAISE EXCEPTION 'rollback 4362 refused: % session(s) are inside the guarded notification writer', v_writers
      USING ERRCODE = '55000',
            HINT = 'Producers are not quiesced. Stop intake, let in-flight requests finish, then run this again.';
  END IF;
  IF v_hidden > 0 THEN
    IF coalesce(current_setting('rollback_4362.accept_uninspected_sessions', true), '') = 'on' THEN
      RAISE WARNING 'rollback 4362: % other session(s) could not be inspected; writer quiescence is unverified', v_hidden;
    ELSE
      RAISE EXCEPTION 'rollback 4362 refused: % other session(s) cannot be inspected by this role', v_hidden
        USING ERRCODE = '55000',
              HINT = 'Run this as a role that can read pg_stat_activity for every session (pg_read_all_stats). If producers are known by other means to be stopped, run SET rollback_4362.accept_uninspected_sessions = ''on''; in this session first.';
    END IF;
  END IF;
END
$preflight$;

DROP FUNCTION IF EXISTS public.notification_insert_unless_duplicate(jsonb,jsonb,jsonb);
DROP FUNCTION IF EXISTS public.notification_insert_unless_duplicate(jsonb, jsonb);

DO $check$
BEGIN
  IF to_regprocedure('public.notification_insert_unless_duplicate(jsonb,jsonb)') IS NOT NULL THEN
    RAISE EXCEPTION 'rollback incomplete: notification_insert_unless_duplicate still exists';
  END IF;
END
$check$;

DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename IN
      ('4362_notification_atomic_delivery.sql', '4387_notification_cutover.sql');
  END IF;
END
$receipt$;

NOTIFY pgrst, 'reload schema';
COMMIT;
