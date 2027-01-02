-- Roll application readers/writers back before pausing the projection.
-- Keep populated links private. Retire stale offsets on edits and deletes
-- throughout the pause. Reapply the forward migration to resume reads/writes.
BEGIN;
REVOKE ALL ON TABLE public.post_entity_mentions FROM PUBLIC, anon, authenticated, service_role;
-- The caller of the invoker-rights content trigger must still be able to
-- delete links while SELECT is disabled. A restricted definer is avoided by
-- retaining only the column used by the trigger predicate.
GRANT DELETE, SELECT (post_id) ON TABLE public.post_entity_mentions TO service_role;
DELETE FROM public.schema_migration_ledger WHERE filename='4375_post_entity_mentions.sql';
COMMIT;
