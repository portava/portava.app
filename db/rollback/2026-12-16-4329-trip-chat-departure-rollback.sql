BEGIN;
-- 4440 counts on this file to mark the trip chat of somebody who leaves, so that a return can open it.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4440 before 4329'; END IF;
END $order$;
-- Refuse an in-flight membership writer. Keep writers paused between scripts.
LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
-- Pause chat sync, leave and trip membership changes and roll back the
-- dependent handlers together. Keep every closed interval closed. Once
-- the marker is dropped a historical exit can no longer resume implicitly.
-- A rollback may not silently widen a returned traveler's history.
-- Keep trip_return_from_at, the API readers that honor it and this read
-- policy while return generations exist. Reapplication
-- uses the same guarded policy owner.
DROP TRIGGER resume_trip_chat_after_acceptance ON public.trip_members;
DROP FUNCTION public.resume_trip_chat_after_acceptance();
DROP TRIGGER guard_trip_chat_access ON public.message_thread_members;
DROP FUNCTION public.guard_trip_chat_access();
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.trip_members_end_thread_membership()'::regprocedure);
  needle text:=$old$  -- A trip owner is still crew when only their redundant source row disappears.
  IF TG_OP='DELETE' AND OLD.role='owner' AND OLD.status='accepted' AND EXISTS (
      SELECT FROM public.trips WHERE id=OLD.trip_id AND owner_id=OLD.user_id) THEN
    RETURN NULL;
  END IF;
  UPDATE public.message_thread_members tm
     SET left_at = now(),
         trip_access_ended_at = CASE WHEN TG_OP='UPDATE' AND NEW.status='left'
           AND OLD.status='accepted' AND OLD.role::text IN ('member','viewer','co_host')
           AND OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id THEN now() END
    FROM public.message_threads th$old$;
  replacement text:=$new$  UPDATE public.message_thread_members tm
     SET left_at = now()
    FROM public.message_threads th$new$;
BEGIN
  IF length(body)-length(replace(body,needle,''))<>length(needle)
     OR position('AND tm.left_at IS NULL' IN body)=0 THEN
    RAISE EXCEPTION '4329: unexpected trip departure trigger';
  END IF;
  EXECUTE replace(body,needle,replacement);
END $patch$;
ALTER TABLE public.message_thread_members DROP COLUMN trip_access_ended_at;
DELETE FROM public.schema_migration_ledger WHERE filename='4329_trip_chat_departure.sql';
COMMIT;
