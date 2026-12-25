-- PROPOSAL, not a migration. Takes back voice_upload_notes.sql.
--
-- The notes go with their table. The recordings they name stay in storage, as they did before there were notes.
--
-- The switch stays, OFF. While its row exists, the server does not take a recording that was uploaded more than a day
-- ago. That is still needed: files that the pass has removed are gone, and an app may hold the address of one until it
-- is closed. The row can go when no app can have been running since the last pass.
--
-- It refuses while the switch is ON, because the row that stays has to be OFF. A pass that is running then removes no
-- further file: it asks voice_upload_unsent before each one, and that says no, or is gone. Only a removal that is already
-- on its way to the storage still happens.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM public.feature_flags WHERE flag = 'voice_upload_cleanup_enabled' AND enabled) THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (voice_upload_notes): voice_upload_cleanup_enabled is ON. Turn it off first'; END IF;
END $guard$;
DROP FUNCTION public.voice_upload_unsent(text);
DROP TABLE public.voice_upload_notes;
NOTIFY pgrst, 'reload schema';
COMMIT;
