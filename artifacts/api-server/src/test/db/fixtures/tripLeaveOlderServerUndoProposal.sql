-- PROPOSAL for review (D18-2): undo of tripLeaveOlderServerProposal.sql. Run it when no server is left that asks only for
-- the role, and before the departure is installed again.
-- Each kept row goes back unchanged, so a return invitation (4328) is again about the departure it names. Somebody who
-- got a new place or a new invitation in the meantime keeps that one, and their kept row is dropped.
BEGIN;
SET LOCAL lock_timeout = '100ms';
-- All of them or none, as in tripLeaveOlderServerProposal.sql and for the same reason.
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
-- The plan right goes back only with its old row. A new place has the rights it was given.
INSERT INTO public.plan_editors(trip_id,user_id) SELECT k.trip_id,k.user_id FROM public.trip_left_members k
  WHERE k.plan_editor AND NOT EXISTS (SELECT FROM public.trip_members m WHERE m.trip_id=k.trip_id AND m.user_id=k.user_id)
  ON CONFLICT (trip_id,user_id) DO NOTHING;
ALTER TABLE public.trip_left_members DROP COLUMN plan_editor;
INSERT INTO public.trip_members SELECT * FROM public.trip_left_members
  ON CONFLICT (trip_id,user_id) DO NOTHING;
DROP TABLE public.trip_left_members;
COMMIT;
