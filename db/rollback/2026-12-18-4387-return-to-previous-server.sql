-- Return to the previous server after the coupled 4362/4387 rollback.
--
-- OPTIONAL, and a decision for the owner before it is ever run. The coupled
-- rollback (2026-12-17-4362-notification-atomic-delivery-rollback.sql) removes
-- the guarded writer and both receipts and KEEPS the two gates 4387 installed:
--
--   notification_require_guarded_writer  refuses a plain PostgREST insert into
--                                         notifications
--   notification_require_retry_claim     refuses a push retry claim that brings
--                                         no fresh claim nonce
--
-- After that rollback nothing can store a notice. The upgraded server is
-- refused by its own readiness check (no receipts) and the previous server is
-- refused by the first gate. That includes safety alerts: a Safe Return timer
-- that expires in that state is marked missed and its alert is refused.
--
-- This script is the only supplied way to let the PREVIOUS server store
-- notices again without restoring the database. It drops the two gate
-- triggers and nothing else. The trigger functions, the claim_nonce column,
-- the handoff table, the claim function and the resolution history stay.
--
-- What it gives up, deliberately:
--   * the previous server's writer has no duplicate guard (two producers can
--     store one event twice);
--   * the previous retry worker does not check that a device is still
--     registered, so it can push to a phone that has signed out. That is why
--     this script refuses while any retry is queued or processing.
--
-- It REFUSES (SQLSTATE 55000, nothing changed) unless:
--   1. the coupled rollback has run: neither writer overload exists and
--      neither receipt is in the ledger;
--   2. the handoff table is empty: nothing waiting, nothing started;
--   3. no push retry is queued or processing.
--
-- An upgraded retry worker cannot claim once the receipts are gone, so drain
-- the retry queue BEFORE the coupled rollback. If check 3 refuses here,
-- restore 4362 and 4387 through the planner, let an upgraded retry worker
-- finish, and roll back again.
--
-- To come forward again: stop every previous server and previous retry
-- worker, then apply 4362 and 4387 through the planner. 4387 recreates both
-- triggers. Do not pipe the files: without receipts the upgraded server
-- refuses to write.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.notification_dispatch_pending IN SHARE ROW EXCLUSIVE MODE;
LOCK TABLE public.push_retry_queue IN SHARE ROW EXCLUSIVE MODE;

DO $preflight$
DECLARE
  v_handoffs bigint;
  v_retries  bigint;
BEGIN
  IF EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace
              AND proname = 'notification_insert_unless_duplicate') THEN
    RAISE EXCEPTION 'return to previous server refused: the guarded writer is still installed'
      USING ERRCODE = '55000',
            HINT = 'Run the coupled 4362 rollback first. This script is only its optional second step.';
  END IF;
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL AND EXISTS (
       SELECT FROM public.schema_migration_ledger
        WHERE filename IN ('4362_notification_atomic_delivery.sql', '4387_notification_cutover.sql')) THEN
    RAISE EXCEPTION 'return to previous server refused: a 4362 or 4387 receipt is still in the ledger'
      USING ERRCODE = '55000',
            HINT = 'The coupled rollback removes both receipts. Do not delete them by hand.';
  END IF;
  SELECT count(*) INTO v_handoffs FROM public.notification_dispatch_pending;
  IF v_handoffs > 0 THEN
    RAISE EXCEPTION 'return to previous server refused: % handoff(s) remain', v_handoffs
      USING ERRCODE = '55000',
            HINT = 'Restore 4362 and 4387 through the planner, drain and reconcile, then roll back again.';
  END IF;
  SELECT count(*) INTO v_retries FROM public.push_retry_queue WHERE status IN ('queued', 'processing');
  IF v_retries > 0 THEN
    RAISE EXCEPTION 'return to previous server refused: % push retry(ies) still queued or processing', v_retries
      USING ERRCODE = '55000',
            HINT = 'The previous retry worker does not check device registration. Restore 4362 and 4387 through the planner, let an upgraded retry worker finish these, then roll back again.';
  END IF;
END
$preflight$;

DROP TRIGGER IF EXISTS notification_require_guarded_writer ON public.notifications;
DROP TRIGGER IF EXISTS notification_require_retry_claim ON public.push_retry_queue;

DO $check$
BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE NOT tgisinternal
              AND tgname IN ('notification_require_guarded_writer', 'notification_require_retry_claim')) THEN
    RAISE EXCEPTION 'return to previous server incomplete: a gate trigger still exists';
  END IF;
END
$check$;

COMMIT;
