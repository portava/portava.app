-- Rollback for the DRAFT stamp_non_repeatable_once.sql. Stamps awarded while it
-- was live are kept; only the extra uniqueness is removed.
BEGIN;
DROP INDEX IF EXISTS public.user_stamps_live_once;
DROP TRIGGER IF EXISTS stamp_definitions_sync_once_key ON public.stamp_definitions;
DROP TRIGGER IF EXISTS user_stamps_set_once_key ON public.user_stamps;
DROP FUNCTION IF EXISTS public.stamp_definitions_sync_once_key();
DROP FUNCTION IF EXISTS public.user_stamps_set_once_key();
ALTER TABLE public.user_stamps DROP COLUMN IF EXISTS once_key;
COMMIT;
