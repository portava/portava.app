-- Undoes 4329_trip_chat_departure.sql. Run the rollbacks of 4440, 4442 and 4443 first, and this one before that of 4328.
--
-- It refuses while a returned traveler would lose something by it:
--   * An accepted returned traveler has no row in an existing trip chat. Only 4329's trigger gives that row its start; one
--     made while 4329 is away has none, and the app then shows the messages sent while the traveler was gone. Opening that
--     chat once, with 4329 in place, makes the row.
--   * A returned traveler still waits for their chat to open. The marker dropped below is all that could open it. To open
--     those chats: install 4442, turn the history protection on by the three steps in that file until its count is 0, roll
--     4442 back. For somebody who was removed and invited back, the same with 4443. The protection may stay on.
-- Somebody who returns while 4329 is away is not covered. After installing 4329 again, and before chat resumes, run
-- 2026-12-16-4329-trip-chat-departure-resume.sql: it gives those rows their start.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- 4440 counts on this file to mark the trip chat of somebody who leaves, so that a return can open it.
-- 4442 and 4443 read the marker dropped below: turning the history protection on would then fail.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4440 before 4329'; END IF;
 IF to_regprocedure('public.resume_trip_chats_after_protection()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4442 before 4329'; END IF;
 IF to_regprocedure('public.resume_trip_chat_after_removal()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4443 before 4329'; END IF;
END $order$;
-- Refuse an in-flight membership writer. Keep writers paused between scripts.
LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE NOWAIT;
DO $guard$
BEGIN
  -- The locks of the statements below, in their order. Nobody joins or opens a chat meanwhile.
  LOCK TABLE public.trip_members IN ACCESS EXCLUSIVE MODE;
  LOCK TABLE public.message_thread_members IN ACCESS EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.trip_members m JOIN public.message_threads t ON t.trip_id=m.trip_id AND t.thread_type='trip'
      WHERE m.status='accepted'
        AND EXISTS (SELECT FROM public.trip_return_invitations r WHERE r.trip_id=m.trip_id AND r.traveler_id=m.user_id)
        AND NOT EXISTS (SELECT FROM public.message_thread_members c WHERE c.thread_id=t.id AND c.user_id=m.user_id)) THEN
    RAISE EXCEPTION '4329: a returned traveler is not in the trip chat yet. Synchronize that chat before rollback';
  END IF;
  IF EXISTS (SELECT FROM public.message_thread_members c JOIN public.message_threads t ON t.id=c.thread_id AND t.thread_type='trip'
      JOIN public.trip_members m ON m.trip_id=t.trip_id AND m.user_id=c.user_id AND m.role='member' AND m.status='accepted'
      JOIN public.trip_return_invitations r ON r.trip_id=m.trip_id AND r.traveler_id=m.user_id AND r.invited_at=m.created_at
      WHERE c.trip_access_ended_at IS NOT NULL AND c.left_at=c.trip_access_ended_at AND c.removed_at IS NULL) THEN
    RAISE EXCEPTION '4329: a returned traveler still waits for the trip chat. Install 4442, turn the history protection on until its count is 0, roll 4442 back, then roll back';
  END IF;
  -- The people whose chat 4443 opens: a membership from after the loss, or accepted again, that 4329 does not decide.
  IF EXISTS (SELECT FROM public.message_thread_members c JOIN public.message_threads t ON t.id=c.thread_id AND t.thread_type='trip'
      JOIN public.trip_members m ON m.trip_id=t.trip_id AND m.user_id=c.user_id AND m.role IN ('member','owner') AND m.status='accepted'
      WHERE c.trip_access_ended_at IS NOT NULL AND c.left_at=c.trip_access_ended_at AND c.removed_at IS NULL
        AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
        AND (c.trip_return_from_at>greatest(c.trip_access_ended_at,m.created_at) OR (m.created_at>c.trip_access_ended_at
          AND NOT EXISTS (SELECT FROM public.trip_return_invitations r
            WHERE r.trip_id=m.trip_id AND r.traveler_id=m.user_id AND r.invited_at=m.created_at)))) THEN
    RAISE EXCEPTION '4329: a traveler who was removed and is back still waits for the trip chat. Install 4443, turn the history protection on, roll 4443 back, then roll back';
  END IF;
END $guard$;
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
