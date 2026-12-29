-- Undoes 4479_circle_follow_trust_decisions.sql: the three functions, the two triggers and the two indexes.
--
-- The server may run on: without circle_meeting_point_decide it sets, changes and removes a meeting point with separate
-- writes, and it looks once more after it stored a follow or a session. What only the database can hold comes back: two
-- meeting points or two sessions of a group at the very same moment, a follow that arrives between a block and that look,
-- and the same restriction twice at once.
-- It refuses when a function is no longer the text of 4479: a later migration changed it, undo that one first.
--
-- What 4479 did to rows is not undone, and nothing here claims it: follows across a block are gone, repeated restrictions
-- stay lifted, second meeting points stay switched off, and a presence keeps its end. 4479 can be applied again afterwards.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regprocedure('public.follow_pair_not_blocked()') IS NULL OR to_regprocedure('public.locate_session_alone()') IS NULL
     OR to_regprocedure('public.circle_meeting_point_decide(text,text,uuid,uuid,timestamptz,jsonb)') IS NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4479): it is not installed';
  END IF;
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('follow_pair_not_blocked','d3bd780026e57b27fbc099a1002f0f42'),('locate_session_alone','dabbe78b05aa992b5ce3e9a169f19310'),('circle_meeting_point_decide','1554ae726f099240e2ae431b7da1fd04')))<>3 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4479): a function is not the text of 4479';
  END IF;
END
$guard$;
DROP TRIGGER user_follows_not_across_block ON public.user_follows;
DROP TRIGGER locate_session_alone ON public.locate_friends_sessions;
DROP FUNCTION public.follow_pair_not_blocked();
DROP FUNCTION public.locate_session_alone();
DROP FUNCTION public.circle_meeting_point_decide(text,text,uuid,uuid,timestamptz,jsonb);
DROP INDEX public.circle_meeting_points_one_active;
DROP INDEX public.trust_restrictions_one_active;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4479_circle_follow_trust_decisions.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
