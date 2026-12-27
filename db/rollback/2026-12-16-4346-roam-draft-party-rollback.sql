BEGIN;
-- Pause and drain Roam writers before rollback. Earlier owners already
-- ignore retired drafts. Never restore old approvals or delete a successor.
DO $paused$
BEGIN
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
    THEN RAISE EXCEPTION 'Pause the Roam owner before reversing 4346'; END IF;
END $paused$;
DROP FUNCTION public.roam_replace_trip_draft(uuid,uuid,jsonb);
DELETE FROM public.schema_migration_ledger WHERE filename='4346_roam_draft_party.sql';
COMMIT;
