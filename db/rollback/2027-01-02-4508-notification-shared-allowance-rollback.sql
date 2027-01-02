-- Undoes 4508_notification_shared_allowance.sql: the shared allowance, its record and the trial tables.
-- TO GO BACK TO THE ORDINARY PUSHES THIS IS NOT NEEDED: switch notification_shared_allowance_enabled off. That works at the
-- next push, and keeps what was recorded.
--
-- It refuses, and changes nothing, while the switch is on; while a trial that has started is on record (this would delete
-- who was assigned to what, and nobody could be assigned the same way again); while somebody's objection to a trial is on
-- record; and while feature_flag_audit_log says who changed the switch (deleting the flag row deletes those rows with it).
-- A server that still has the code goes on as before without these functions as long as the switch is absent.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE v_audit bigint;
BEGIN
  IF to_regclass('public.notification_allowance_units') IS NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4508): it is not installed';
  END IF;
  IF to_regprocedure('public.retention_task_report(text,timestamptz,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4508): the retention report (4509) reads these tables; take it back out first';
  END IF;
  PERFORM FROM public.feature_flags WHERE flag = 'notification_shared_allowance_enabled' FOR UPDATE;
  LOCK TABLE public.notification_allowance_trials, public.notification_allowance_assignments, public.notification_allowance_units,
    public.notification_allowance_objections, public.notification_allowance_switches IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.feature_flags WHERE flag = 'notification_shared_allowance_enabled' AND enabled) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4508): notification_shared_allowance_enabled is on; switch it off first';
  END IF;
  IF EXISTS (SELECT FROM public.notification_allowance_trials WHERE status <> 'draft') THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4508): a trial that has started is on record, and this would delete its assignments';
  END IF;
  IF EXISTS (SELECT FROM public.notification_allowance_objections) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4508): people have objected to taking part in a trial, and this would forget it; export public.notification_allowance_objections first';
  END IF;
  IF to_regclass('public.feature_flag_audit_log') IS NOT NULL THEN
    SELECT count(*) INTO v_audit FROM public.feature_flag_audit_log WHERE flag = 'notification_shared_allowance_enabled';
    IF v_audit > 0 THEN
      RAISE EXCEPTION 'ROLLBACK REFUSED (4508): public.feature_flag_audit_log holds % row(s) that say who changed notification_shared_allowance_enabled, and when; deleting the flag row would erase them. Export them or delete them on purpose first', v_audit;
    END IF;
  END IF;
END $guard$;

DROP FUNCTION public.notification_allowance_trial_report(text);
DROP FUNCTION public.notification_allowance_trial_out_of_effect(text,timestamptz,timestamptz);
DROP FUNCTION public.notification_allowance_trial_withdraw(uuid);
DROP FUNCTION public.notification_allowance_trial_enrol(text,integer);
DROP FUNCTION public.notification_allowance_eligible(timestamptz);
DROP FUNCTION public.notification_allowance_trial_stop(text,text);
DROP FUNCTION public.notification_allowance_trial_start(text,text,text,text);
DROP FUNCTION public.notification_allowance_trial_step(boolean);
DROP FUNCTION public.notification_allowance_prune(integer);
DROP FUNCTION public.notification_allowance_observed(text);
DROP FUNCTION public.notification_allowance_settle(text,uuid,text);
DROP FUNCTION public.notification_allowance_reserve(uuid,text,text,uuid);
DROP TRIGGER notification_allowance_switch_on ON public.feature_flags;
DROP TRIGGER notification_allowance_switch_changed ON public.feature_flags;
DROP TRIGGER notification_allowance_switch_gone ON public.feature_flags;
DROP FUNCTION public.notification_allowance_note_switch();
DROP TABLE public.notification_allowance_switches;
DROP TABLE public.notification_allowance_objections;
DROP TABLE public.notification_allowance_units;
DROP TABLE public.notification_allowance_assignments;
DROP TABLE public.notification_allowance_trials;
DROP TABLE public.notification_allowance_policies;
DROP FUNCTION public.notification_allowance_keep_record();
DROP FUNCTION public.notification_allowance_windows_valid(jsonb);
DELETE FROM public.feature_flags WHERE flag = 'notification_shared_allowance_enabled';
DELETE FROM public.schema_migration_ledger WHERE filename='4508_notification_shared_allowance.sql';
NOTIFY pgrst, 'reload schema';
COMMIT;
