-- A step for the operator after 4329 was rolled back (2026-12-16-4329-trip-chat-departure-rollback.sql) and before a
-- server from before 4326 starts. Not a migration. A rollback that keeps the newer server running does not need it.
--
-- The chat row of a returned traveler keeps its start (trip_return_from_at), and a check holds it equal to
-- visible_from_at. A server from before 4326 opens closed trip chats again, also for somebody who closed the chat
-- themself or was removed and is back. The trigger of 2400 then moves visible_from_at to that moment, and the check
-- refuses. That server writes everybody on the trip in one statement, so nobody could open the chat of that trip.
--
-- With this the start moves along with the opening. But the older server keeps to a start only while
-- telegraph_history_bound_enabled is on. While it is off, a returned traveler sees there everything that was written
-- while they were away. Turning it on before the way back prevents that. The owner decides about it, not this script.
--
-- That server also has no co-hosts and viewers in the chat: the first time somebody opens it, it closes their seats. This
-- script notes who has one now, in trip_chat_open_seats. Whoever leaves or is removed from the trip drops out of the note.
--
-- 2026-12-29-4329-chat-starts-after-previous-server.sql opens the noted seats again and takes out what is made here.
-- Repeating this is safe.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$ BEGIN
  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass AND tgname='guard_trip_chat_access') THEN
    RAISE EXCEPTION 'Roll back 4329 first'; END IF;
END $guard$;
CREATE OR REPLACE FUNCTION public.trip_return_start_follows()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  NEW.trip_return_from_at:=NEW.visible_from_at;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_return_start_follows() FROM PUBLIC,anon,authenticated;
-- Triggers run in the order of their names: this one after telegraph_member_visibility_window (2400).
CREATE OR REPLACE TRIGGER trip_return_start_follows BEFORE UPDATE ON public.message_thread_members
  FOR EACH ROW WHEN (OLD.left_at IS NOT NULL AND NEW.left_at IS NULL AND NEW.trip_return_from_at IS NOT NULL)
  EXECUTE FUNCTION public.trip_return_start_follows();
CREATE TABLE IF NOT EXISTS public.trip_chat_open_seats (
  trip_id uuid NOT NULL,
  user_id uuid NOT NULL,
  PRIMARY KEY (trip_id,user_id),
  FOREIGN KEY (trip_id,user_id) REFERENCES public.trip_members(trip_id,user_id) ON DELETE CASCADE
);
ALTER TABLE public.trip_chat_open_seats ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_chat_open_seats FROM PUBLIC,anon,authenticated,service_role;
INSERT INTO public.trip_chat_open_seats(trip_id,user_id)
  SELECT m.trip_id,m.user_id FROM public.trip_members m
    JOIN public.message_threads t ON t.trip_id=m.trip_id AND t.thread_type='trip'
    JOIN public.message_thread_members c ON c.thread_id=t.id AND c.user_id=m.user_id AND c.left_at IS NULL
  WHERE m.role IN ('co_host','viewer') AND m.status='accepted'
  ON CONFLICT DO NOTHING;
COMMIT;
