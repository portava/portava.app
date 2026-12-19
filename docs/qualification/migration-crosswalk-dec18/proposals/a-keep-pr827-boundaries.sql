-- PROPOSAL A, not a migration: no number is claimed and nothing applies it.
-- Decision D1 (2026-12-18) keeps PR 827's limits, and ORDER_OVERRIDES.json leaves 4383 out,
-- so a normal rollout does not need this. It is for a database where 4383 has already run.
-- 4383 grants back four service-role privileges that 4053, 4059, 4075 and 4076
-- remove on purpose. This takes them away again, and only where PR 827's
-- replacement readers exist:
--   none of them  a release-only database; nothing changes. If PR 827's files are
--                 applied there later, their own REVOKEs run then.
--   all of them   the four privileges are removed.
--   some of them  PR 827 is only partly applied, so this refuses.
-- The release server already uses those readers where they exist
-- (services/trails/trailAdmin.ts, lib/discoveryShadowDivergenceRead.ts).
-- Also needs PR 827's auditor changes, or the live audits go red: its exemptions in
-- scripts/auditMigrationsVsLive.ts, and its scripts/auditShadowAppendOnly.ts and
-- scripts/reportDiscoveryDivergence.ts, which read the bounded view.
-- Rollback: run 4383's four GRANT statements.
DO $boundary$
DECLARE
  readers integer := (to_regprocedure('public.read_trail_admin_audit(uuid,uuid)') IS NOT NULL)::integer
    + (to_regclass('public.recommendations_visible') IS NOT NULL)::integer
    + (to_regclass('public.discovery_shadow_serves_visible') IS NOT NULL)::integer
    + (to_regclass('public.creator_booking_rate_editions') IS NOT NULL)::integer;
BEGIN
  IF readers = 0 THEN
    RAISE NOTICE 'PR 827 is not applied here; the 4383 grants stay';
    RETURN;
  ELSIF readers < 4 THEN
    RAISE EXCEPTION 'only % of 4 PR 827 replacement readers exist; keep the 4383 grants', readers;
  END IF;
  REVOKE SELECT ON TABLE public.discovery_admin_audit_events, public.recommendations, public.discovery_shadow_serves FROM service_role;
  REVOKE INSERT ON TABLE public.creator_rule_versions FROM service_role;
END $boundary$;
