-- The graph policy needs its owner's consent check inside PostgreSQL. Keep
-- that function outside the public PostgREST RPC namespace. SET SCHEMA keeps
-- its OID, so existing RLS expressions continue to use the same predicate.
BEGIN;
DO $move$
BEGIN
  IF to_regprocedure('public.memory_owner_can_read_tag_relation(bigint)') IS NOT NULL THEN
    ALTER FUNCTION public.memory_owner_can_read_tag_relation(bigint) SET SCHEMA authz;
  END IF;
END $move$;
REVOKE ALL ON FUNCTION authz.memory_owner_can_read_tag_relation(bigint) FROM PUBLIC, anon, service_role;
GRANT EXECUTE ON FUNCTION authz.memory_owner_can_read_tag_relation(bigint) TO authenticated;
COMMIT;
