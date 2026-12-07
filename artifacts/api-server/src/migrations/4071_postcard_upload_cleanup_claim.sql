-- An expired slot keeps its storage references until every removal succeeds.
-- Clients and foreground writers treat cleanup_pending as unavailable.
BEGIN;
ALTER TABLE public.post_media ADD COLUMN completion_attempt_id uuid,
  DROP CONSTRAINT post_media_processing_status_check,
  ADD CONSTRAINT post_media_processing_status_check
    CHECK (processing_status IN ('pending', 'ready', 'failed', 'cleanup_pending')) NOT VALID;
-- Validated inside the same transaction: the migration applier will not run a
-- write after the file's last COMMIT.
ALTER TABLE public.post_media VALIDATE CONSTRAINT post_media_processing_status_check;
COMMIT;
