-- DRAFT, NOT A MIGRATION. No number is claimed; Codex numbers and places it
-- after reconciling the migration inventory. Never run by hand against a
-- hosted database.
--
-- D38-1 (47-item check), owner decision of 2026-12-22: "The server must stop
-- sending notifications to ended sessions."
--
-- What the server code (artifacts/api-server/src/lib/pushSessionGate.ts)
-- needs from the database:
--   1. where a push registration records the Auth session that made it;
--   2. a way for the service role to ask which of some sessions have ended
--      (auth.sessions is not reachable through the API otherwise).
--
-- Without this file the server code changes nothing: it finds the columns or
-- the function missing and answers "nothing ended".
--
-- Rollback: drop the function, then the two columns. A server with the new
-- code keeps working after either (same "not installed" path). Nothing else
-- reads these objects.

BEGIN;

ALTER TABLE public.notification_devices
  ADD COLUMN IF NOT EXISTS auth_session_id uuid,
  ADD COLUMN IF NOT EXISTS auth_session_at timestamptz;

COMMENT ON COLUMN public.notification_devices.auth_session_id IS
  'The Supabase Auth session (session_id claim) that made this registration. NULL: unknown (registered before this column, or by a token without the claim).';
COMMENT ON COLUMN public.notification_devices.auth_session_at IS
  'The last_used_at that the registration which wrote auth_session_id also wrote. The session id speaks for the row only while the two are equal: a server from before this column renews last_used_at and leaves both session columns.';

-- No foreign key to auth.sessions on purpose: the row must outlive the session
-- for a moment so that the server can see the session is gone and remove the
-- row with the copies of its address on profiles and rent_buddy_profiles. A
-- cascade would remove the row and leave those copies.

CREATE OR REPLACE FUNCTION public.auth_sessions_ended(p_session_ids uuid[])
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT asked.id
  FROM unnest(p_session_ids) AS asked(id)
  WHERE asked.id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM auth.sessions s
      WHERE s.id = asked.id
        AND (s.not_after IS NULL OR s.not_after > now())
    );
$$;

COMMENT ON FUNCTION public.auth_sessions_ended(uuid[]) IS
  'Of the given Auth session ids, those that no longer exist or are past not_after. Service role only.';

REVOKE ALL ON FUNCTION public.auth_sessions_ended(uuid[]) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.auth_sessions_ended(uuid[]) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auth_sessions_ended(uuid[]) TO service_role;

COMMIT;

-- To check before it is numbered (not checked here, no database was used):
--   * the role that owns the function can SELECT auth.sessions (on Supabase
--     the migration role can; on the disposable CI PostgreSQL the auth schema
--     is a stand-in and may lack the table or the not_after column);
--   * a session that Supabase Auth ends by an inactivity timeout or by "single
--     session per user" is removed or carries not_after, as assumed above;
--   * the schema-capability and write-path column checks know the two columns.
