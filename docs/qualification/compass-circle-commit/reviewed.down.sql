-- With memory writers paused, remove only the new invocation path.
-- The tables, stored preferences, ownership and earlier revisions are untouched.
BEGIN;
DROP FUNCTION public.compass_commit_memory(uuid,timestamptz,jsonb,uuid,jsonb,integer);
COMMIT;
