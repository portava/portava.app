-- PROPOSAL for review (D17-4): replacement text for db/rollback/2026-12-16-4329-trip-chat-departure-rollback.sql.
-- Loaded only into disposable databases by tripChatReturnFloor.db.test.ts. The reviewed file is not edited.
--
-- The marked part is the only difference. Only 4329's trigger gives a returned traveler's chat row its start. A row
-- made while 4329 is away has none, and the app then shows the messages sent while the traveler was gone. So refuse
-- while an accepted returned traveler has no row in an existing trip chat. Opening that chat with 4329 in place makes it.
-- It also refuses while tripReturnChatRecoveryProposal.sql is installed: that reads the marker column dropped below, and
-- turning the history protection on would then fail. And it refuses while an accepted returned traveler still waits for
-- their chat to open: without the marker nothing could open it any more. The order that opens those chats:
--   1. install tripReturnChatRecoveryProposal.sql;
--   2. turn the history protection on, by the three steps in that file, until its count is 0;
--   3. remove the recovery with tripReturnChatRecoveryRollbackProposal.sql;
--   4. run this rollback. The protection may stay on.
-- Someone who returns while 4329 is away is not covered here. tripChatReturnFloorProposal.sql repairs those rows.
BEGIN;
-- 4440 counts on this file to mark the trip chat of somebody who leaves, so that a return can open it.
DO $order$ BEGIN
 IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4440 before 4329'; END IF;
END $order$;
-- added (D17-4)
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.resume_trip_chats_after_protection()') IS NOT NULL THEN
    RAISE EXCEPTION '4329: remove the trip chat recovery before rollback, once its count is 0';
  END IF;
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
    RAISE EXCEPTION '4329: a returned traveler still waits for the trip chat. Install the trip chat recovery, turn the history protection on until its count is 0, remove the recovery, then roll back';
  END IF;
END $guard$;
-- end added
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
