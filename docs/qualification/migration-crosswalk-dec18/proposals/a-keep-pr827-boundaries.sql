-- PROPOSAL A, not a migration: no number is claimed and nothing applies it.
-- For decision D1 = "PR 827's boundaries stand". Must run after 4383 in every order.
-- 4383 grants back four service-role privileges that 4053, 4059, 4075 and 4076
-- remove on purpose. This takes them away again, and only where PR 827's
-- replacement readers exist, so a release-only database is left alone.
-- Needs the merged server to use those readers first: e124fac18 still reads
-- discovery_admin_audit_events directly (services/trails/trailAdmin.ts:153).
-- Rollback: run 4383's four GRANT statements.
DO $boundary$
BEGIN
  IF to_regprocedure('public.read_trail_admin_audit(uuid,uuid)') IS NULL
     OR to_regclass('public.recommendations_visible') IS NULL
     OR to_regclass('public.discovery_shadow_serves_visible') IS NULL
     OR to_regclass('public.creator_booking_rate_editions') IS NULL THEN
    RAISE EXCEPTION 'PR 827 replacement readers are missing; keep the 4383 grants';
  END IF;
END $boundary$;
REVOKE SELECT ON TABLE public.discovery_admin_audit_events, public.recommendations, public.discovery_shadow_serves FROM service_role;
REVOKE INSERT ON TABLE public.creator_rule_versions FROM service_role;
