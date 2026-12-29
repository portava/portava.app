-- Two decisions about meetups and trip plans that only the database can hold. Tested by
-- src/test/db/eventMeetupDecisions.db.test.ts. Applied nowhere.
--
-- 1  Meetups. The server looks whether a meetup is cancelled and stores the answer of a guest afterwards. A meetup that was
--    cancelled in between kept a guest who had been told that they are going. meetup_invites_open_meetup locks the meetup
--    and refuses "going" and "maybe" with P4480 when it is cancelled. "Can't go" and the cancelling itself stay possible.
--
-- 2  Trip plans. trip_plan_items_source_uniq keeps one live item per trip and source. An item for an event, a meetup, a
--    place or a hidden gem can be private: only its maker sees it, and nobody else is told of it (ruling D-65). For the next
--    member who added the same thing the database refused the item nevertheless, and every attempt ended in an error. For
--    these four sources the index now counts for each maker. Nobody can add what the whole trip sees already:
--    trip_plan_items_shared_source_once refuses that, with the code and the name of the index, as before.
--    It looks at new items only. Whoever shows a private item to the trip later keeps it, also beside one that somebody
--    else has shared meanwhile: then the plan lists both. For every other source nothing changes.
--
-- Rows: none is changed. Whatever the earlier index allows, the new one allows too, so it can always be built. An answer
-- stored at a cancelled meetup before this file stays as it is.
-- The index is built under a lock that holds plan writes for its duration: run it in a quiet window.
-- The earlier server works on with it: it answers a refusal by P4480 as an answer that could not be saved.
-- Safe to run again. An index that does not know the hidden gems yet is built anew. Rollback: db/rollback/2026-12-28-4480-event-and-meetup-decisions-rollback.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
DECLARE known record; installed text;
BEGIN
  IF to_regclass('public.meetups') IS NULL OR to_regclass('public.meetup_invites') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4480): the meetups are missing';
  END IF;
  -- Nothing is replaced that is not the text this file was written for.
  FOR known IN SELECT * FROM (VALUES
      ('public.meetup_invites_open_meetup()','38538ca266162e04fea88b59c4ad72a7'),
      ('public.trip_plan_items_shared_source_once()','74811b79632ea6b5c0030dfa93de6670')) v(name,body) LOOP
    SELECT md5(prosrc) INTO installed FROM pg_proc WHERE oid=to_regprocedure(known.name);
    IF installed IS NOT NULL AND installed<>known.body THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4480): % is not a text this file knows (found %)',known.name,installed;
    END IF;
  END LOOP;
  SELECT pg_get_indexdef(to_regclass('public.trip_plan_items_source_uniq')) INTO installed;
  IF installed IS NULL OR installed NOT LIKE 'CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items USING btree (trip_id, source_type, source_id%'
     OR installed NOT LIKE '%WHERE ((source_id IS NOT NULL) AND (removed_at IS NULL))'
     OR (SELECT indnkeyatts FROM pg_index WHERE indexrelid='public.trip_plan_items_source_uniq'::regclass)
        <>(CASE WHEN installed LIKE '%THEN creator_id%' THEN 4 ELSE 3 END) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4480): trip_plan_items_source_uniq is not an index this file knows (found %)',coalesce(installed,'none');
  END IF;
END
$guard$;

-- ── 1. Nobody goes to a meetup that is cancelled ─────────────────────────────
CREATE OR REPLACE FUNCTION public.meetup_invites_open_meetup()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE phase text;
BEGIN
  -- Whoever is cancelling the meetup is waited for, and read as decided.
  SELECT status INTO phase FROM public.meetups WHERE id=NEW.meetup_id FOR SHARE;
  IF phase='cancelled' THEN RAISE EXCEPTION 'meetup_cancelled' USING ERRCODE='P4480'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.meetup_invites_open_meetup() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS meetup_invites_open_meetup ON public.meetup_invites;
CREATE TRIGGER meetup_invites_open_meetup BEFORE INSERT OR UPDATE OF status,meetup_id ON public.meetup_invites FOR EACH ROW
  WHEN (NEW.status IN ('going','maybe')) EXECUTE FUNCTION public.meetup_invites_open_meetup();

-- ── 2. A private item is nobody else's duplicate ─────────────────────────────
CREATE OR REPLACE FUNCTION public.trip_plan_items_shared_source_once()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  -- The trip first, as trip_kernel_execute locks it, and then this source: two that add it at once come one after the other.
  PERFORM 1 FROM public.trips WHERE id=NEW.trip_id FOR KEY SHARE;
  PERFORM pg_advisory_xact_lock(hashtextextended(concat_ws('|','plan_source',NEW.trip_id,NEW.source_type,NEW.source_id),0));
  IF EXISTS (SELECT FROM public.trip_plan_items i WHERE i.trip_id=NEW.trip_id AND i.source_type=NEW.source_type AND i.source_id=NEW.source_id
       AND i.removed_at IS NULL AND i.location_is_private IS FALSE AND i.privacy_scope IN ('crew','trip','friends_nearby','public')) THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "trip_plan_items_source_uniq"'
      USING ERRCODE='unique_violation',CONSTRAINT='trip_plan_items_source_uniq',TABLE='trip_plan_items';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trip_plan_items_shared_source_once() FROM PUBLIC,anon,authenticated;
DO $index$
BEGIN
  IF pg_get_indexdef('public.trip_plan_items_source_uniq'::regclass) NOT LIKE '%hidden_gem%THEN creator_id%' THEN
    LOCK TABLE public.trip_plan_items IN SHARE ROW EXCLUSIVE MODE;
    DROP INDEX public.trip_plan_items_source_uniq;
    CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items (trip_id,source_type,source_id,
      (CASE WHEN source_type IN ('event','meetup','place','hidden_gem') THEN creator_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END))
      WHERE source_id IS NOT NULL AND removed_at IS NULL;
  END IF;
END
$index$;
DROP TRIGGER IF EXISTS trip_plan_items_shared_source_once ON public.trip_plan_items;
CREATE TRIGGER trip_plan_items_shared_source_once BEFORE INSERT ON public.trip_plan_items FOR EACH ROW
  WHEN (NEW.source_id IS NOT NULL AND NEW.removed_at IS NULL AND NEW.source_type IN ('event','meetup','place','hidden_gem'))
  EXECUTE FUNCTION public.trip_plan_items_shared_source_once();

DO $post$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.meetup_invites_open_meetup()'::regprocedure)<>'38538ca266162e04fea88b59c4ad72a7'
     OR (SELECT md5(prosrc) FROM pg_proc WHERE oid='public.trip_plan_items_shared_source_once()'::regprocedure)<>'74811b79632ea6b5c0030dfa93de6670' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4480): a function was not written as expected';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_index WHERE indexrelid=to_regclass('public.trip_plan_items_source_uniq') AND indisunique AND indisvalid
       AND indrelid='public.trip_plan_items'::regclass AND indnkeyatts=4 AND pg_get_expr(indexprs,indrelid) LIKE '%hidden_gem%THEN creator_id%') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4480): trip_plan_items_source_uniq is another index';
  END IF;
  IF (SELECT count(*) FROM pg_trigger WHERE tgenabled='O' AND ((tgrelid='public.meetup_invites'::regclass AND tgname='meetup_invites_open_meetup')
       OR (tgrelid='public.trip_plan_items'::regclass AND tgname='trip_plan_items_shared_source_once')))<>2 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4480): a guard is not there';
  END IF;
  IF EXISTS (SELECT FROM pg_proc f CROSS JOIN LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) g
       WHERE f.pronamespace='public'::regnamespace AND f.proname IN ('meetup_invites_open_meetup','trip_plan_items_shared_source_once')
         AND g.grantee NOT IN (f.proowner,'service_role'::regrole::oid)) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4480): only the server may run these functions';
  END IF;
END
$post$;
COMMIT;
