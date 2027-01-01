-- A step for the operator after 4329 was rolled back (2026-12-16-4329-trip-chat-departure-rollback.sql) and installed
-- again. Not a migration: it changes rows only, and has nothing to repair where 4329 was never away.
--
-- Gives an open trip chat row of a returned traveler the start that 4329 would have given it, where the row was made
-- while 4329 was rolled back. The start is never earlier than the row's own window, its join time or the latest return
-- invitation, so nobody sees more than before. Closed rows, other people and rows that have a start are not touched.
--
-- Run it once 4329 is installed again, before chat resumes. At most 500 rows a run: repeat until it reports 0.
-- There is no rollback: taking a start away would show the earlier messages again.
-- Not after a server from before 4326 has run: then 2026-12-29-4329-chat-starts-after-previous-server.sql takes its
-- place, because this one would also hide what others wrote after the traveler came back.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $repair$
DECLARE
  item record;
  floor_at timestamptz;
  repaired integer:=0;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.message_thread_members'::regclass
      AND tgname='guard_trip_chat_access' AND tgenabled='O') THEN
    RAISE EXCEPTION 'Install 4329 again before repairing chat rows';
  END IF;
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
    SELECT greatest(c.visible_from_at,c.joined_at,(SELECT max(r.invited_at) FROM public.trip_return_invitations r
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
