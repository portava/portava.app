-- PROPOSAL for review. Undoes tripRemovedChatReturnProposal.sql. Run it before the 4329 rollback.
-- Chats it opened stay open with their interval. Marks it wrote stay, and nothing opens those chats meanwhile.
-- Installing it again opens the ones whose traveler is back by then. A removal made meanwhile gets no mark and stays closed.
-- The stricter direct-read function stays: a rollback must not show anybody more.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_trip_chat_after_removal()'))
       IS DISTINCT FROM '435c5522adeba72b05c0205993aaac12'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_removed_trip_chats_after_protection()'))
       IS DISTINCT FROM '9982606e14d4844219932a56951536d5'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_members_end_thread_membership()'))
       IS DISTINCT FROM '8328f78b455ceb19fd1839d8a5f0bc3f' THEN
    RAISE EXCEPTION 'the trip chat return after a removal is not the proposed one';
  END IF;
END
$guard$;
DROP TRIGGER resume_trip_chat_after_removal ON public.trip_members;
DROP FUNCTION public.resume_trip_chat_after_removal();
DROP TRIGGER resume_removed_trip_chats_after_protection ON public.feature_flags;
DROP FUNCTION public.resume_removed_trip_chats_after_protection();
DO $patch$
DECLARE
  body text:=pg_get_functiondef('public.trip_members_end_thread_membership()'::regprocedure);
  needle text:=$new$         trip_access_ended_at = CASE WHEN coalesce(OLD.status,'accepted')='accepted'
           AND OLD.role::text IN ('member','viewer','co_host') AND (TG_OP='DELETE'
             OR (OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id)) THEN now() END
$new$;
  replacement text:=$old$         trip_access_ended_at = CASE WHEN TG_OP='UPDATE' AND NEW.status='left'
           AND OLD.status='accepted' AND OLD.role::text IN ('member','viewer','co_host')
           AND OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id THEN now() END
$old$;
BEGIN
  IF length(body)-length(replace(body,needle,''))<>length(needle) THEN
    RAISE EXCEPTION 'unexpected trip departure trigger';
  END IF;
  EXECUTE replace(body,needle,replacement);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_members_end_thread_membership()'::regprocedure)
     IS DISTINCT FROM '43e447f1bbbabd1c0dae21191255fb80' THEN
    RAISE EXCEPTION 'the trip departure trigger is not the 4329 body';
  END IF;
END $patch$;
COMMIT;
