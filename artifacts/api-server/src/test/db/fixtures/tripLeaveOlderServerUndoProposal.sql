-- PROPOSAL for review (D18-2): undo of tripLeaveOlderServerProposal.sql. Run it when no server is left that asks only for
-- the role, and before the departure is installed again.
-- Each kept row goes back unchanged, so a return invitation (4328) is again about the departure it names. Somebody who
-- got a new place or a new invitation in the meantime keeps that one, and their kept row is dropped.
BEGIN;
SET LOCAL lock_timeout = '3s';
LOCK TABLE public.trip_members IN SHARE ROW EXCLUSIVE MODE;
INSERT INTO public.trip_members SELECT * FROM public.trip_left_members
  ON CONFLICT (trip_id,user_id) DO NOTHING;
DROP TABLE public.trip_left_members;
COMMIT;
