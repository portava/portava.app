-- A step for the operator once 4329 is installed again after a server from before 4326 has run, and before chat resumes.
-- Not a migration. There it takes the place of 2026-12-16-4329-trip-chat-departure-resume.sql, which counts joined_at as
-- part of the start. The older server sets joined_at to now for everybody on the trip whenever somebody opens the chat,
-- so that script would also hide what others wrote after the traveler came back.
--
-- It takes out what 2026-12-29-4329-return-to-previous-server.sql made. Whoever that script noted as a co-host or viewer
-- with a seat in the trip chat, and who still is one on that trip, gets the seat back as it was, with the same start.
-- The older server had closed it. A co-host or viewer who closed the chat there themself cannot be told apart and gets it
-- back too.
--
-- Then it gives an open trip chat row of a returned traveler without a start the one that 4329 would have given it: the
-- moment the row was opened (visible_from_at, 2400), and never earlier than the latest return invitation, so nobody sees
-- more than before. Other closed rows, other people and rows that have a start are not touched.
--
-- At most 500 rows a run: repeat until it reports 0.
-- There is no rollback: taking a start away would show the earlier messages again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass
      AND tgname='guard_trip_chat_access' AND tgenabled='O') THEN
    RAISE EXCEPTION 'Install 4329 again before repairing chat rows'; END IF;
END $guard$;
DROP TRIGGER IF EXISTS trip_return_start_follows ON public.message_thread_members;
DROP FUNCTION IF EXISTS public.trip_return_start_follows();
DO $seats$
DECLARE
  opened integer;
BEGIN
  IF to_regclass('public.trip_chat_open_seats') IS NULL THEN RETURN; END IF;
  -- One of the two refuses to open a closed seat, the other would let it start now.
  ALTER TABLE public.message_thread_members DISABLE TRIGGER guard_trip_chat_access;
  ALTER TABLE public.message_thread_members DISABLE TRIGGER telegraph_member_visibility_window;
  UPDATE public.message_thread_members c SET left_at=NULL
    FROM public.trip_chat_open_seats s
      JOIN public.trip_members m ON m.trip_id=s.trip_id AND m.user_id=s.user_id AND m.role IN ('co_host','viewer') AND m.status='accepted'
      JOIN public.message_threads t ON t.trip_id=s.trip_id AND t.thread_type='trip'
    WHERE c.thread_id=t.id AND c.user_id=s.user_id AND c.left_at IS NOT NULL;
  GET DIAGNOSTICS opened=ROW_COUNT;
  ALTER TABLE public.message_thread_members ENABLE TRIGGER guard_trip_chat_access;
  ALTER TABLE public.message_thread_members ENABLE TRIGGER telegraph_member_visibility_window;
  DROP TABLE public.trip_chat_open_seats;
  RAISE NOTICE 'co-hosts and viewers back in their trip chat: %',opened;
END
$seats$;
DO $repair$
DECLARE
  item record;
  floor_at timestamptz;
  repaired integer:=0;
BEGIN
  FOR item IN
    SELECT t.trip_id,c.user_id,c.thread_id FROM public.message_thread_members c
      JOIN public.message_threads t ON t.id=c.thread_id AND t.thread_type='trip'
      JOIN public.trip_members m ON m.trip_id=t.trip_id AND m.user_id=c.user_id AND m.status='accepted'
    WHERE c.left_at IS NULL AND c.trip_return_from_at IS NULL
      AND EXISTS (SELECT FROM public.trip_return_invitations r WHERE r.trip_id=t.trip_id AND r.traveler_id=c.user_id)
    ORDER BY t.trip_id,c.user_id,c.thread_id LIMIT 500
  LOOP
    -- The order of every membership write: trip, then member, then chat row.
    PERFORM 1 FROM public.trips WHERE id=item.trip_id FOR SHARE;
    PERFORM 1 FROM public.trip_members WHERE trip_id=item.trip_id AND user_id=item.user_id AND status='accepted' FOR SHARE;
    CONTINUE WHEN NOT FOUND;
    SELECT greatest(c.visible_from_at,(SELECT max(r.invited_at) FROM public.trip_return_invitations r
        WHERE r.trip_id=item.trip_id AND r.traveler_id=item.user_id)) INTO floor_at
      FROM public.message_thread_members c WHERE c.thread_id=item.thread_id AND c.user_id=item.user_id
        AND c.left_at IS NULL AND c.trip_return_from_at IS NULL FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    UPDATE public.message_thread_members c SET visible_from_at=floor_at,trip_return_from_at=floor_at
      WHERE c.thread_id=item.thread_id AND c.user_id=item.user_id;
    repaired:=repaired+1;
  END LOOP;
  RAISE NOTICE 'returned travelers given a chat start: %',repaired;
END
$repair$;
COMMIT;
