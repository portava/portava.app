BEGIN;

-- A live-reference body contains historical place names, claims and notes.
-- The authorized reader in Telegraph checks the current source, membership,
-- sender blocks and message history. Never expose a second, raw reader.
-- Add a restriction alongside 2402 without replacing any existing policy.
DO $guard$
BEGIN
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.messages'::regclass)
     OR NOT (SELECT rolbypassrls FROM pg_roles WHERE rolname='service_role')
     OR EXISTS (SELECT FROM pg_roles WHERE rolname IN ('anon','authenticated') AND (rolsuper OR rolbypassrls))
  THEN RAISE EXCEPTION 'Unexpected Telegraph access configuration'; END IF;
END $guard$;

CREATE POLICY messages_live_reference_service_read ON public.messages
  AS RESTRICTIVE FOR SELECT TO PUBLIC
  USING (subtype IS DISTINCT FROM 'live_reference');

COMMIT;
