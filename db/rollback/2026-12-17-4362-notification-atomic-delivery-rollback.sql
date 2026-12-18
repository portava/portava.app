-- Rollback 4362 after quiescing producers. Keep existing notices, receipts
-- and the dispatch table + claim operation for in-flight and unconfirmed jobs.
-- Leave one updated recovery worker until all unstarted work has drained.
-- Reconcile started jobs with the provider. Never clear claims to replay them.
-- Reapplying 4362 preserves the table and restores both writer overloads.
--
-- This script REFUSES (SQLSTATE 55000, nothing changed) while it can see that
-- the rollback is unsafe:
--   1. a send is still waiting (started_at IS NULL): after the writers are gone
--      only an upgraded recovery worker can dispatch it, so drain first;
--   2. a send was started and never retired (started_at IS NOT NULL): its
--      delivery is uncertain and no worker will repeat it. Classify it with
--      docs/qualification/rc-notification-cutover/reconcile-started-deliveries.sql,
--      then retire the row by its claim;
--   3. another session is inside the guarded writer right now: producers are
--      not quiesced;
--   4. this role cannot see what other sessions are running, so check 3 cannot
--      be made. SET rollback_4362.accept_uninspected_sessions = 'on' first to
--      proceed on other evidence that producers are stopped.
--
-- 4362's row in schema_migration_ledger is removed with its writers, as the
-- 4347 and 4364 rollbacks remove theirs. Three consequences, all intended:
--   * the migration planner offers 4362 again, so the next apply run undoes
--     this rollback. Hold apply runs for as long as the rollback must last;
--   * API processes stop using the dispatch table and the claim operation
--     once their cached readiness answer expires (30 s): that receipt is what
--     their service client checks before either call. It is safe only because
--     the checks above have just proved the table empty;
--   * bring 4362 back through the planner, never by piping the file. Its
--     functions without its receipt store and queue every explicit send and
--     dispatch none of them.
--
-- Passing is necessary, not sufficient. The queue is held still while it is
-- inspected, but a producer that arrives after this commits is not seen here:
-- upgraded API processes then write with the plain insert, which is the
-- unguarded behaviour this rollback restores. Stop intake first, and run the
-- reconciliation query again afterwards; it must still return no rows.
BEGIN;
SET LOCAL lock_timeout = '5s';
-- Handoffs insert, claims update and cleanups delete: all wait behind this.
LOCK TABLE public.notification_dispatch_pending IN SHARE ROW EXCLUSIVE MODE;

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
    DELETE FROM public.schema_migration_ledger WHERE filename = '4362_notification_atomic_delivery.sql';
  END IF;
END
$receipt$;

NOTIFY pgrst, 'reload schema';
COMMIT;
