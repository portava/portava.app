-- Seed the three place-contributor stamp definitions the worker awards.
--
-- The defect (measured audit 2026-12-08, Stamps lane S09):
--   * src/lib/places/placeCollectionsWorker.ts awarded the slug `place_contributor`,
--     which no migration seeds, so awardStamp answered `definition_not_found`
--     and tryAwardStamp swallowed it. No contributor stamp could ever be earned.
--   * 0198_place_contributor_stamps.sql seeded the tiered slugs, but its INSERT
--     names a `metadata` column that public.stamp_definitions does not have
--     (baseline 20260819_baseline_structure.sql), so on any database built from
--     the baseline those rows were never written. 0198 is left as it is: it is a
--     historical file and the ledger carries it.
--
-- The repair: the worker now awards the tier slug that matches the threshold it
-- crossed (10 -> bronze, 50 -> silver, 100 -> gold) once per place (sourceType
-- 'place', sourceId = the place), and this migration seeds those three
-- definitions with columns that exist.
--
--   * stamp_type 'place_contributor' - the label the unified Passport read keeps
--     verbatim (UnifiedStampService); it is NOT admitted to passport_stamps (2880).
--   * is_repeatable true, max_awards_per_user NULL - one stamp per tier per place.
--   * visibility_default 'private' - the worker documents this as a private,
--     earned credit; the owner decides whether to show it.
--   * evidences_presence stays false (2970): a post count is a contribution, not
--     proof of having been at the place.
--   * criteria NULL and criteria_type 'manual': the thresholds live in the worker,
--     and putting an unrelated shape in `criteria` could be misread by the
--     criteria engine.
--
-- Idempotent; an existing row with one of these slugs is left untouched. The rows
-- carry fixed ids (uuid v5 of the slug) so the beta bootstrap can key this seed
-- exactly (scripts/src/beta-chain-seeds.ts reads the id literal and the unique slug).
BEGIN;

INSERT INTO public.stamp_definitions
  (id, slug, name, description, stamp_type, category, rarity, is_active, is_repeatable,
   max_awards_per_user, criteria_type, visibility_default, source_system)
VALUES
  ('78961566-4fac-5089-b986-2fdf9ac5449c', 'place_contributor_bronze', 'Local Contributor — Bronze',
   'Posted 10 pieces of content at this destination.',
   'place_contributor', 'location', 'common', true, true, NULL, 'manual', 'private', 'place_collections'),
  ('9136899e-ac88-58ee-949c-96d80932201d', 'place_contributor_silver', 'Local Contributor — Silver',
   'Posted 50 pieces of content at this destination.',
   'place_contributor', 'location', 'uncommon', true, true, NULL, 'manual', 'private', 'place_collections'),
  ('ca3f62df-9588-5dea-a1a9-fc587ff78a9c', 'place_contributor_gold', 'Local Contributor — Gold',
   'Posted 100 pieces of content at this destination.',
   'place_contributor', 'location', 'rare', true, true, NULL, 'manual', 'private', 'place_collections')
ON CONFLICT (slug) DO NOTHING;

DO $post$
DECLARE
  v_ok integer;
BEGIN
  SELECT count(*) INTO v_ok
    FROM public.stamp_definitions
   WHERE slug IN ('place_contributor_bronze', 'place_contributor_silver', 'place_contributor_gold')
     AND stamp_type = 'place_contributor'
     AND is_active
     AND is_repeatable
     AND max_awards_per_user IS NULL
     AND criteria_type = 'manual'
     AND criteria IS NULL
     AND visibility_default = 'private';
  IF v_ok <> 3 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4076): % of 3 place_contributor tier definitions are active, private, manual and repeatable without a cap', v_ok;
  END IF;
  -- evidences_presence is added by 2970, which cannot replay on a database that lacks
  -- the stamp slugs it preconditions on (the throwaway replay lists it as known
  -- unreplayable). Where the column is absent there is no presence flag to check.
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_schema = 'public' AND table_name = 'stamp_definitions'
                AND column_name = 'evidences_presence') THEN
    IF EXISTS (SELECT 1 FROM public.stamp_definitions s
                WHERE s.slug LIKE 'place_contributor_%'
                  AND (to_jsonb(s) ->> 'evidences_presence')::boolean) THEN
      RAISE EXCEPTION 'POSTCONDITION FAILED (4076): a place_contributor tier evidences presence; a post count is not presence';
    END IF;
  END IF;
END
$post$;

COMMIT;
