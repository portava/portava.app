-- Undoes 4443_trip_removed_chat_return.sql. Run it before the rollback of 4329.
-- Chats it opened stay open with their interval. Marks it wrote stay, and nothing opens those chats meanwhile.
-- Installing it again opens the ones whose traveler is back by then. A removal made meanwhile gets no mark and stays closed.
-- The stricter direct-read function stays: a rollback must not show anybody more.
-- The guard of 4329 comes back: co-hosts and viewers keep the seats they have, and without one they get none.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_trip_chat_after_removal()'))
       IS DISTINCT FROM '4b0884c908fc3be9f4fc9fab210ab424'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.resume_removed_trip_chats_after_protection()'))
       IS DISTINCT FROM 'f60801f81fcda03364e5d8a37027a2d8'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trip_members_end_thread_membership()'))
       IS DISTINCT FROM '216c37c60034df89e2fca89934b27e63'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.guard_trip_chat_access()'))
       IS DISTINCT FROM '9b4290a95927d56c9fc13953fdfe96f7' THEN
    RAISE EXCEPTION 'the trip chat return after a removal is not the 4443 one';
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
    FROM public.message_threads th
   WHERE th.id = tm.thread_id
     AND th.thread_type = 'trip'
     AND th.trip_id = OLD.trip_id
     AND tm.user_id = OLD.user_id
     AND tm.left_at IS NULL;
  -- Removed before their chat row was ever written: a closed, marked one gives a return its start.
  -- A trip or an account that is itself being deleted gets none.
  INSERT INTO public.message_thread_members(thread_id,user_id,role,joined_at,left_at,trip_access_ended_at)
    SELECT th.id,OLD.user_id,'member',now(),now(),now() FROM public.message_threads th
     WHERE th.thread_type='trip' AND th.trip_id=OLD.trip_id AND coalesce(OLD.status,'accepted')='accepted'
       AND OLD.role::text IN ('member','viewer','co_host') AND (TG_OP='DELETE'
         OR (OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id AND NEW.status IS DISTINCT FROM 'left'))
       AND EXISTS (SELECT FROM public.trips WHERE id=OLD.trip_id)
       AND EXISTS (SELECT FROM public.profiles WHERE id=OLD.user_id)
    ON CONFLICT DO NOTHING;
$new$;
  replacement text:=$old$         trip_access_ended_at = CASE WHEN TG_OP='UPDATE' AND NEW.status='left'
           AND OLD.status='accepted' AND OLD.role::text IN ('member','viewer','co_host')
           AND OLD.trip_id=NEW.trip_id AND OLD.user_id=NEW.user_id THEN now() END
    FROM public.message_threads th
   WHERE th.id = tm.thread_id
     AND th.thread_type = 'trip'
     AND th.trip_id = OLD.trip_id
     AND tm.user_id = OLD.user_id
     AND tm.left_at IS NULL;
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
DO $seats$
DECLARE
  body text:=pg_get_functiondef('public.guard_trip_chat_access()'::regprocedure);
  needle text:=$now$    -- Everybody on the trip, whatever their role. A co-host or viewer who holds only the record of a trip: while it is over.
    PERFORM FROM public.trip_members c WHERE c.trip_id=trip AND c.user_id=NEW.user_id AND c.status='accepted'
      AND (c.role IN ('member','owner') OR (c.role IN ('co_host','viewer')
        AND (c.permissions->>'access' IS DISTINCT FROM 'retained_record_only' OR EXISTS (SELECT FROM public.trips t
          WHERE t.id=trip AND (t.status::text IN ('completed','archived','cancelled') OR t.end_date < (clock_timestamp() AT TIME ZONE coalesce(
            (SELECT name FROM pg_catalog.pg_timezone_names WHERE name=t.timezone),'UTC'))::date))))) FOR SHARE NOWAIT;
$now$;
  replacement text:=$was$    PERFORM FROM public.trip_members WHERE trip_id=trip AND user_id=NEW.user_id
      AND status='accepted' AND role IN ('member','owner') FOR SHARE NOWAIT;
$was$;
BEGIN
  IF length(body)-length(replace(body,needle,''))<>length(needle) THEN
    RAISE EXCEPTION 'unexpected trip chat guard';
  END IF;
  EXECUTE replace(body,needle,replacement);
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.guard_trip_chat_access()'::regprocedure)
     IS DISTINCT FROM '0cca299b9316e5d77eb35ac4e2f7e9d3' THEN
    RAISE EXCEPTION 'the trip chat guard is not the 4329 body';
  END IF;
END $seats$;
DELETE FROM public.schema_migration_ledger WHERE filename='4443_trip_removed_chat_return.sql';
COMMIT;
