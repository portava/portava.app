-- Pause awards, collections, campaigns and schema changes. Set
-- rumazi.stamp_writers_paused='on' and rumazi.before_4076 to the trusted
-- result of the paired before script. Keep earlier definitions untouched.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL row_security=off;
DO $undo$
DECLARE
 prior jsonb := nullif(current_setting('rumazi.before_4076',true),'')::jsonb;
 receipt record;
 tier record;
 seeded uuid[] := '{}';
BEGIN
 IF current_setting('rumazi.stamp_writers_paused',true) IS DISTINCT FROM 'on' THEN
   RAISE EXCEPTION 'Pause stamp writers before undoing 4076';
 END IF;
 LOCK TABLE public.schema_migration_ledger, public.stamp_definitions, public.stamp_award_events,
   public.stamp_campaigns, public.stamp_collection_items, public.stamp_progress, public.user_stamps
   IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 SELECT xmin AS xid,applied_at INTO receipt FROM public.schema_migration_ledger
 WHERE filename='4076_place_contributor_stamp_tiers.sql' AND applied_by IN ('ci','manual')
   AND checksum='9174ef9ff538c41ed009878457f85563d4b3fbaf5e4980ca9d7ccb46d955d588'
   AND applied_at >= (prior->>'captured')::timestamptz;
 IF NOT FOUND OR prior->>'cluster' IS DISTINCT FROM (SELECT system_identifier::text FROM pg_control_system())
   OR prior->>'database' IS DISTINCT FROM current_database()
   OR prior->>'table' IS DISTINCT FROM 'public.stamp_definitions'::regclass::oid::text
   OR jsonb_typeof(prior->'existing') IS DISTINCT FROM 'object' THEN
   RAISE EXCEPTION 'Missing or mismatched 4076 snapshot or receipt';
 END IF;
 FOR tier IN SELECT * FROM (VALUES
   ('place_contributor_bronze','78961566-4fac-5089-b986-2fdf9ac5449c'::uuid),
   ('place_contributor_silver','9136899e-ac88-58ee-949c-96d80932201d'::uuid),
   ('place_contributor_gold','ca3f62df-9588-5dea-a1a9-fc587ff78a9c'::uuid)
 ) t(slug,id) LOOP
   IF prior->'existing' ? tier.slug THEN
     IF NOT EXISTS (SELECT FROM public.stamp_definitions d WHERE d.slug=tier.slug
       AND d.id::text=prior->'existing'->>tier.slug) THEN
       RAISE EXCEPTION 'Pre-existing stamp changed identity';
     END IF;
   ELSE
     IF NOT EXISTS (SELECT FROM public.stamp_definitions d WHERE d.id=tier.id AND d.slug=tier.slug
       AND d.xmin=receipt.xid AND d.created_at=receipt.applied_at AND d.source_system='place_collections') THEN
       RAISE EXCEPTION 'Cannot prove 4076 still owns unchanged tier %',tier.slug;
     END IF;
     seeded := array_append(seeded,tier.id);
   END IF;
 END LOOP;
 -- Refuse even ON DELETE SET NULL and CASCADE references. Block any new
 -- destructive foreign key until its owner is explicitly covered here.
 IF EXISTS (SELECT FROM pg_constraint WHERE confrelid='public.stamp_definitions'::regclass
    AND confdeltype IN ('c','n','d') AND (conrelid NOT IN ('public.stamp_campaigns'::regclass,
       'public.stamp_collection_items'::regclass,'public.stamp_progress'::regclass)
       OR conkey IS DISTINCT FROM ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid=conrelid AND attname='stamp_definition_id')]))
   OR EXISTS (SELECT FROM public.stamp_award_events WHERE stamp_definition_id=ANY(seeded))
   OR EXISTS (SELECT FROM public.stamp_campaigns WHERE stamp_definition_id=ANY(seeded))
   OR EXISTS (SELECT FROM public.stamp_collection_items WHERE stamp_definition_id=ANY(seeded))
   OR EXISTS (SELECT FROM public.stamp_progress WHERE stamp_definition_id=ANY(seeded))
   OR EXISTS (SELECT FROM public.user_stamps WHERE stamp_definition_id=ANY(seeded)) THEN
   RAISE EXCEPTION 'Keep 4076 while stamp history or unreviewed dependencies exist';
 END IF;
 DELETE FROM public.stamp_definitions WHERE id=ANY(seeded);
 IF EXISTS (SELECT FROM public.stamp_definitions WHERE id=ANY(seeded)) THEN RAISE EXCEPTION '4076 removal incomplete'; END IF;
 DELETE FROM public.schema_migration_ledger WHERE filename='4076_place_contributor_stamp_tiers.sql';
END
$undo$;
COMMIT;
