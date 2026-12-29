-- Rollback of artifacts/api-server/src/migrations/4480_event_and_meetup_decisions.sql.
--
-- The server may run on. The faults come back with this: a guest can be told that they are going to a meetup that is being
-- cancelled, and nobody can add an event, a meetup, a place or a hidden gem to a plan in which another member has it
-- privately.
-- It refuses when a function is no longer the text of 4480: a later migration changed it, undo that one first.
--
-- trip_plan_items_source_uniq is the index of before again, one live item per trip and source, unless two members have
-- added the same thing meanwhile. Those items belong to travelers and none is removed: then the index of 4480 stays, with a
-- warning that says how many there are. Nothing then keeps what the whole trip sees from being added twice at the same moment.
-- Afterwards 4480 can be applied again in either case.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regprocedure('public.meetup_invites_open_meetup()') IS NULL THEN RAISE EXCEPTION '4480 is not installed'; END IF;
  FOR known IN SELECT * FROM (VALUES
      ('public.meetup_invites_open_meetup()','38538ca266162e04fea88b59c4ad72a7'),
      ('public.trip_plan_items_shared_source_once()','74811b79632ea6b5c0030dfa93de6670')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS DISTINCT FROM known.body THEN
      RAISE EXCEPTION '% is not the text of 4480 (found %): undo what changed it later first',known.name,coalesce(installed,'none');
    END IF;
  END LOOP;
END
$guard$;
DROP TRIGGER meetup_invites_open_meetup ON public.meetup_invites;
DROP FUNCTION public.meetup_invites_open_meetup();
DROP TRIGGER trip_plan_items_shared_source_once ON public.trip_plan_items;
DROP FUNCTION public.trip_plan_items_shared_source_once();
LOCK TABLE public.trip_plan_items IN SHARE ROW EXCLUSIVE MODE;
DO $index$
DECLARE twice bigint;
BEGIN
  SELECT count(*) INTO twice FROM (SELECT FROM public.trip_plan_items WHERE source_id IS NOT NULL AND removed_at IS NULL
    GROUP BY trip_id,source_type,source_id HAVING count(*)>1) same;
  IF twice>0 THEN
    RAISE WARNING 'rollback of 4480: % source(s) are in a plan for more than one member, so trip_plan_items_source_uniq keeps counting for each of them',twice;
  ELSE
    DROP INDEX public.trip_plan_items_source_uniq;
    CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items (trip_id,source_type,source_id)
      WHERE source_id IS NOT NULL AND removed_at IS NULL;
  END IF;
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4480_event_and_meetup_decisions.sql';
  END IF;
END
$index$;
COMMIT;
