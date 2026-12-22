-- Rollback for 4410_story_publication_receipts.sql.
--
-- Put the previous API back first. Removing the ledger receipt makes the new API
-- reject publication for all clients once readiness refreshes. While readiness is
-- cached, a missing RPC can still allow an old client without an operation ID to insert.
--
-- The receipts stay. They are the only record that an upload was used or that a person
-- cancelled it, and Stories are purged. Installing 4410 again adds the Stories published
-- in between and keeps every cancellation. Until then a repeated request can publish
-- twice again, as before 4410.
--
-- The previous API does not delete receipts with an account. The foreign key does, when
-- the identity is deleted. If 4410 will not come back, empty the table and drop it.
BEGIN;
SET LOCAL lock_timeout='3s';
DROP TRIGGER IF EXISTS stories_record_publication ON public.stories;
DROP FUNCTION IF EXISTS public.cancel_story_publication(uuid,uuid,text);
DROP FUNCTION IF EXISTS public.publish_story(uuid,uuid,text,jsonb);
DROP FUNCTION IF EXISTS public.record_story_publication();
DROP FUNCTION IF EXISTS public.story_request_hash(text,public.stories);
DROP FUNCTION IF EXISTS public.story_upload_key(uuid,text);
DO $rollback$
BEGIN
 IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
  DELETE FROM public.schema_migration_ledger WHERE filename='4410_story_publication_receipts.sql';
 END IF;
END $rollback$;
COMMIT;
