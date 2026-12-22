-- PROPOSAL for review (D26-1). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by eventManagerErasure.db.test.ts.
--
-- 4358 checks the authority of whoever is named on a decision. Erasing that person sets the name to
-- NULL (2138's foreign keys), which 4358 reads as a new decision by nobody, so the whole deletion
-- rolls back with P4358. Accept exactly that update: one actor column goes to NULL, the decision and
-- its time stay, and the person's profile no longer exists. Every other write keeps 4358's check.
--
-- Install before permanent account deletion is switched on. Stored rows, grants and triggers are unchanged.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.event_guard_manager_decision()'))
     IS DISTINCT FROM '6f165914c15cba38e33e16634c9bf638' THEN
    RAISE EXCEPTION 'event_guard_manager_decision is not the 4358 body';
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
    IF NEW.status IN ('approved','denied') AND NOT (
         -- ON DELETE SET NULL after the reviewer's profile is gone: only the name leaves the row.
         OLD.reviewed_by IS NOT NULL AND NEW.reviewed_by IS NULL
         AND to_jsonb(NEW)-'reviewed_by' = to_jsonb(OLD)-'reviewed_by'
         AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=OLD.reviewed_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.reviewed_by);
    END IF;
  ELSE
    IF NEW.confirmed_at IS NOT NULL AND
       (TG_OP='INSERT' OR (NEW.confirmed_at,NEW.confirmed_by) IS DISTINCT FROM (OLD.confirmed_at,OLD.confirmed_by))
       AND NOT (TG_OP='UPDATE' AND NEW.confirmed_by IS NULL AND OLD.confirmed_by IS NOT NULL
         AND NEW.confirmed_at IS NOT DISTINCT FROM OLD.confirmed_at
         AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=OLD.confirmed_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.confirmed_by);
    END IF;
    IF NEW.no_show_at IS NOT NULL AND
       (TG_OP='INSERT' OR (NEW.no_show_at,NEW.no_show_by) IS DISTINCT FROM (OLD.no_show_at,OLD.no_show_by))
       AND NOT (TG_OP='UPDATE' AND NEW.no_show_by IS NULL AND OLD.no_show_by IS NOT NULL
         AND NEW.no_show_at IS NOT DISTINCT FROM OLD.no_show_at
         AND NOT EXISTS (SELECT 1 FROM public.profiles WHERE id=OLD.no_show_by)) THEN
      PERFORM public.event_require_attendance_manager(NEW.event_id,NEW.no_show_by);
    END IF;
  END IF;
  RETURN NEW;
END
$fn$;
COMMIT;
