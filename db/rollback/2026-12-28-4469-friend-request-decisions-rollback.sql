-- Undoes 4469_friend_request_decisions.sql: the function, the four triggers and the index.
-- Put the server from before it back FIRST: the one that calls friend_request_decide answers every friend request with an
-- error while the function is missing.
-- AFTER IT the old faults are back: a double tap can store two requests, ending a friendship leaves its request 'accepted',
-- and an accept that runs beside a block can leave two people friends across it. A decline can
-- shorten the longer pause of a report or a block again.
--
-- What 4469 did to rows is not undone, and nothing here claims it: merged requests are gone, and those it closed stay closed.
-- No friendship and no request is touched here. 4469 can be applied again afterwards; it repairs what came in between.
BEGIN;
SET LOCAL lock_timeout = '3s';
-- 4475 and 4479 ask for the lock that a block takes in friend_pair_blocked. Without it their checks would pass beside a block.
DO $order$ BEGIN
 IF to_regprocedure('public.follow_pair_not_blocked()') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4479 before 4469'; END IF;
 IF to_regprocedure('public.insert_trip_memory_once(jsonb)') IS NOT NULL THEN RAISE EXCEPTION 'Roll back 4475 before 4469'; END IF;
END $order$;
DO $guard$
BEGIN
  IF to_regprocedure('public.friend_request_decide(uuid,uuid,text,uuid,text,timestamptz)') IS NULL
     OR to_regprocedure('public.friend_pair_blocked()') IS NULL OR to_regprocedure('public.friend_pair_joined()') IS NULL OR to_regprocedure('public.friend_pair_parted()') IS NULL
     OR to_regprocedure('public.interaction_pause_kept()') IS NULL THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4469): it is not installed';
  END IF;
  -- A later file that changed one of these has to be undone first.
  IF (SELECT count(*) FROM pg_proc WHERE pronamespace='public'::regnamespace AND (proname::text,md5(prosrc)) IN
       (('friend_request_decide','382edc5f9fe537a9276b71778b11745e'),('friend_pair_blocked','a9c830e5eed16f3f987c99b447ac92a5'),('friend_pair_joined','8d65400e9dd24983c43f38c0dd579523'),('friend_pair_parted','0d9b57310b89f6c2005114184244b598'),('interaction_pause_kept','9f037bd6fc89b552730352712dec3201')))<>5 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4469): a function is not the text of 4469';
  END IF;
END
$guard$;
DROP TRIGGER friend_pair_blocked ON public.blocks;
DROP TRIGGER friend_pair_joined ON public.user_friendships;
DROP TRIGGER friend_pair_parted ON public.user_friendships;
DROP TRIGGER interaction_pause_kept ON public.user_interaction_cooldowns;
DROP FUNCTION public.friend_pair_blocked();
DROP FUNCTION public.friend_pair_joined();
DROP FUNCTION public.friend_pair_parted();
DROP FUNCTION public.interaction_pause_kept();
DROP FUNCTION public.friend_request_decide(uuid,uuid,text,uuid,text,timestamptz);
DROP INDEX public.friend_requests_one_per_direction;
DO $receipt$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4469_friend_request_decisions.sql';
  END IF;
END
$receipt$;
NOTIFY pgrst, 'reload schema';
COMMIT;
