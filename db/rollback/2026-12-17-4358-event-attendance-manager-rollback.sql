-- Drain the manager routes first. No attendance receipts are rewritten.
BEGIN;
DO $order$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.event_guard_manager_decision()'))
     IS DISTINCT FROM '6f165914c15cba38e33e16634c9bf638' THEN
    RAISE EXCEPTION 'Roll back 4418 before 4358';
  END IF;
END $order$;
DROP TRIGGER event_manager_attendance ON public.event_attendee_states;
DROP TRIGGER event_manager_review ON public.event_join_requests;
DROP TRIGGER event_manager_rights ON public.event_cohosts;
DROP FUNCTION public.event_remove_cohost(uuid,uuid,uuid);
DROP FUNCTION public.event_manage_rsvp(uuid,uuid,uuid,text,public.event_rsvp_status);
DROP FUNCTION public.event_guard_manager_decision();
DROP FUNCTION public.event_require_attendance_manager(uuid,uuid);
DELETE FROM public.schema_migration_ledger WHERE filename='4358_event_attendance_manager.sql';
COMMIT;
