-- PROPOSAL for review (D18-2): optional, and only before a server is started that asks for the role of a traveler and not
-- for the accepted status (older than commits 0baec10df and 1d72c0f8c). To that server a 'left' row is a traveler on the
-- trip. An ordinary rollback does not need this: with the newer server running, the rows stay where they are.
--
-- Order: tripLeaveRollbackProposal.sql, then this, then the older server. Run it once more when the older server alone is
-- running: a return invitation declined in between leaves a 'left' row too. Repeating it is safe.
--
-- Each 'left' row moves, unchanged, to public.trip_left_members. Meanwhile the trip looks as if the person had been
-- removed, and the organizer can invite them with an ordinary invitation. What the trip chat does then is what it does
-- after a removal: with 4329 alone it stays closed for them.
-- The triggers on trip_members run for the deletion and find nothing left to withdraw: the departure did that. The chat
-- keeps its mark (4329), and trip_return_invitations (4328) keeps its rows, because neither depends on this row.
-- The right to edit the plan (plan_editors) is kept with the row and not on the trip. An ordinary invitation does not
-- look at it, so it would come back unasked; after a return invitation (4328) it does not come back either.
--
-- To put the rows back: start the newer server, then run tripLeaveOlderServerUndoProposal.sql, before the departure is
-- installed again. The new table ends with the account or the trip of each row.
BEGIN;
SET LOCAL lock_timeout = '100ms';
DO $guard$ BEGIN
  IF to_regprocedure('public.trip_apply_departure(uuid,uuid,timestamptz)') IS NOT NULL THEN
    RAISE EXCEPTION 'Run tripLeaveRollbackProposal.sql first: people can still leave a trip'; END IF;
END $guard$;
-- A server is running. No fixed order suits every writer: the kernel takes trips before trip_members, a member inserted
-- directly takes them the other way round (enforce_trip_max_members). So this takes all of them or none, and gives them
-- back before Postgres looks for a deadlock (1 s). A longer wait later on ends the script with nothing changed: run it again.
DO $locks$ BEGIN
  FOR attempt IN 1..60 LOOP
    BEGIN
      LOCK TABLE public.trips,public.profiles,public.trip_invite_links,public.trip_members,public.plan_editors IN EXCLUSIVE MODE;
      RETURN;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN PERFORM pg_sleep(0.1);
    END;
  END LOOP;
  RAISE EXCEPTION 'The trip tables stayed busy. Nothing was changed: run this again';
END $locks$;

CREATE TABLE IF NOT EXISTS public.trip_left_members (
  LIKE public.trip_members,
  plan_editor boolean NOT NULL,
  PRIMARY KEY (trip_id,user_id),
  FOREIGN KEY (trip_id) REFERENCES public.trips(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE,
  FOREIGN KEY (invite_link_id) REFERENCES public.trip_invite_links(id) ON DELETE SET NULL
);
ALTER TABLE public.trip_left_members ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.trip_left_members FROM PUBLIC,anon,authenticated,service_role;

-- A row kept earlier gives way to a later one of the same person on the same trip.
DELETE FROM public.trip_left_members k USING public.trip_members m
  WHERE m.trip_id=k.trip_id AND m.user_id=k.user_id AND m.status='left';
-- Whoever owns the trip is on it whatever their own row says, and deleting that row would close their chat.
-- Only the rights of the rows moved now: somebody moved earlier may have a new place, with rights given anew.
WITH moved AS (
  DELETE FROM public.trip_members m WHERE m.status='left'
    AND NOT EXISTS (SELECT FROM public.trips t WHERE t.id=m.trip_id AND t.owner_id=m.user_id)
  RETURNING m.*),
rights AS (
  DELETE FROM public.plan_editors e USING moved WHERE e.trip_id=moved.trip_id AND e.user_id=moved.user_id
  RETURNING e.trip_id,e.user_id)
INSERT INTO public.trip_left_members
  SELECT moved.*,EXISTS (SELECT FROM rights r WHERE r.trip_id=moved.trip_id AND r.user_id=moved.user_id) FROM moved;
COMMIT;
