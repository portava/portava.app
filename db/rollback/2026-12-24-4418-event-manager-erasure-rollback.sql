-- Restores the 4358 body of event_guard_manager_decision, and nothing else.
-- Keep permanent account deletion off before and after: with the 4358 body, erasing anyone who decided
-- a join request or attendance is refused again. Names already erased stay erased.
-- Run before the 4358 rollback. To return, apply 4418_event_manager_erasure.sql again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.event_guard_manager_decision()'))
     IS DISTINCT FROM '01b7ac750857772f38086e761593e9b7' THEN
    RAISE EXCEPTION 'event_guard_manager_decision is not the erasure body';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.event_guard_manager_decision()
RETURNS trigger LANGUAGE plpgsql VOLATILE SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  IF TG_TABLE_NAME='event_cohosts' THEN
    -- Serialize the first explicit permission record with a role-only reader.
    PERFORM 1 FROM public.events WHERE id=NEW.event_id FOR NO KEY UPDATE;
  ELSIF TG_TABLE_NAME='event_join_requests' THEN
    IF NEW.status IN ('approved','denied') THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.reviewed_by);
    END IF;
  ELSE
    IF NEW.confirmed_at IS NOT NULL AND
       (TG_OP='INSERT' OR (NEW.confirmed_at,NEW.confirmed_by) IS DISTINCT FROM (OLD.confirmed_at,OLD.confirmed_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.confirmed_by);
    END IF;
    IF NEW.no_show_at IS NOT NULL AND
       (TG_OP='INSERT' OR (NEW.no_show_at,NEW.no_show_by) IS DISTINCT FROM (OLD.no_show_at,OLD.no_show_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.no_show_by);
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
DELETE FROM public.schema_migration_ledger WHERE filename='4418_event_manager_erasure.sql';
COMMIT;
