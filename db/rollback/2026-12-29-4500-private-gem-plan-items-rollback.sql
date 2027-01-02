-- Restore the 4480 uniqueness rule without discarding another member’s items.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL search_path = pg_catalog;
LOCK TABLE public.trip_plan_items IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
DECLARE prior text := pg_get_indexdef('public.trip_plan_items_source_uniq'::regclass);
        guard_text text;
BEGIN
  SELECT pg_get_triggerdef(oid) INTO STRICT guard_text FROM pg_trigger
    WHERE tgrelid='public.trip_plan_items'::regclass AND tgname='trip_plan_items_shared_source_once' AND tgenabled='O';
  IF prior NOT IN ($old$CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items USING btree (trip_id, source_type, source_id, (
CASE
    WHEN (source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text])) THEN creator_id
    ELSE '00000000-0000-0000-0000-000000000000'::uuid
END)) WHERE ((source_id IS NOT NULL) AND (removed_at IS NULL))$old$, $new$CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items USING btree (trip_id, source_type, source_id, (
CASE
    WHEN (source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text, 'hidden_gem'::text])) THEN creator_id
    ELSE '00000000-0000-0000-0000-000000000000'::uuid
END)) WHERE ((source_id IS NOT NULL) AND (removed_at IS NULL))$new$)
     OR guard_text NOT IN ($old$CREATE TRIGGER trip_plan_items_shared_source_once BEFORE INSERT ON public.trip_plan_items FOR EACH ROW WHEN (((new.source_id IS NOT NULL) AND (new.removed_at IS NULL) AND (new.source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text])))) EXECUTE FUNCTION public.trip_plan_items_shared_source_once()$old$, $new$CREATE TRIGGER trip_plan_items_shared_source_once BEFORE INSERT ON public.trip_plan_items FOR EACH ROW WHEN (((new.source_id IS NOT NULL) AND (new.removed_at IS NULL) AND (new.source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text, 'hidden_gem'::text])))) EXECUTE FUNCTION public.trip_plan_items_shared_source_once()$new$)
     OR NOT EXISTS (SELECT FROM pg_index WHERE indexrelid='public.trip_plan_items_source_uniq'::regclass AND indisvalid) THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4500): unexpected source index or trigger';
  END IF;
  IF EXISTS (SELECT FROM public.trip_plan_items WHERE source_id IS NOT NULL AND removed_at IS NULL AND source_type='hidden_gem'
             GROUP BY trip_id, source_id HAVING count(*)>1) THEN
    RAISE EXCEPTION '4500: several members kept a private copy. Resolve those copies before reversing 4500';
  END IF;
  IF prior IS DISTINCT FROM $desired$CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items USING btree (trip_id, source_type, source_id, (
CASE
    WHEN (source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text])) THEN creator_id
    ELSE '00000000-0000-0000-0000-000000000000'::uuid
END)) WHERE ((source_id IS NOT NULL) AND (removed_at IS NULL))$desired$ THEN
    DROP INDEX public.trip_plan_items_source_uniq;
    CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items (trip_id,source_type,source_id,
      (CASE WHEN source_type IN ('event','meetup','place') THEN creator_id ELSE '00000000-0000-0000-0000-000000000000'::uuid END))
      WHERE source_id IS NOT NULL AND removed_at IS NULL;
  END IF;
END $guard$;

DROP TRIGGER IF EXISTS trip_plan_items_shared_source_once ON public.trip_plan_items;
CREATE TRIGGER trip_plan_items_shared_source_once BEFORE INSERT ON public.trip_plan_items FOR EACH ROW
  WHEN (NEW.source_id IS NOT NULL AND NEW.removed_at IS NULL AND NEW.source_type IN ('event','meetup','place'))
  EXECUTE FUNCTION public.trip_plan_items_shared_source_once();

DO $post$
BEGIN
  IF pg_get_indexdef('public.trip_plan_items_source_uniq'::regclass) IS DISTINCT FROM $desired$CREATE UNIQUE INDEX trip_plan_items_source_uniq ON public.trip_plan_items USING btree (trip_id, source_type, source_id, (
CASE
    WHEN (source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text])) THEN creator_id
    ELSE '00000000-0000-0000-0000-000000000000'::uuid
END)) WHERE ((source_id IS NOT NULL) AND (removed_at IS NULL))$desired$
     OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.trip_plan_items'::regclass AND tgenabled='O'
       AND pg_get_triggerdef(oid)=$desired$CREATE TRIGGER trip_plan_items_shared_source_once BEFORE INSERT ON public.trip_plan_items FOR EACH ROW WHEN (((new.source_id IS NOT NULL) AND (new.removed_at IS NULL) AND (new.source_type = ANY (ARRAY['event'::text, 'meetup'::text, 'place'::text])))) EXECUTE FUNCTION public.trip_plan_items_shared_source_once()$desired$) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4500): unexpected source index or trigger';
  END IF;
END $post$;
DO $receipt$
BEGIN
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4500_private_gem_plan_items.sql'
      AND checksum = '9487ee688f378b1d7a294f72b447518f30dca8ebfcccde4409c1b25c92cb39fd';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4500 receipt'; END IF;
END
$receipt$;
COMMIT;
