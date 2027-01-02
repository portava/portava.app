BEGIN;
-- Roll back only while Discovery actions and direct bookmark writes are
-- drained. Keep them paused until the reviewed guard is restored.
DO $paused$
BEGIN
  IF current_setting('rumazi.discovery_writers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Drain Discovery writers and confirm the pause before rolling back 4355';
  END IF;
END $paused$;
DROP FUNCTION public.discovery_save_community_place(uuid,uuid);
DROP TRIGGER discovery_community_bookmark_write ON public.discovery_place_saves;
DROP TRIGGER discovery_community_rank_write ON public.rank_events;
DROP TRIGGER discovery_mute_write ON public.user_mutes;
DROP TRIGGER discovery_block_write ON public.blocks;
DROP FUNCTION public.discovery_community_write_guard();
DROP FUNCTION public.discovery_exclusion_write();
DELETE FROM public.schema_migration_ledger WHERE filename='4355_discovery_community_writes.sql';
NOTIFY pgrst, 'reload schema';
COMMIT;
