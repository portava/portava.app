-- Restore four direct table privileges absent on the shared CI target.
-- These are already part of 2093, 2920, 3376 and 3486 respectively.
-- Preserve RLS, append-only triggers and all unrelated ACLs. The migration
-- runner executes this file and its ledger entry in the same transaction.
-- Rollback: compare against the target's pre-apply ACL and revoke ONLY grants
-- newly added here. An unconditional revoke would break an up-to-date target.
GRANT SELECT ON TABLE public.discovery_shadow_serves TO service_role;
GRANT INSERT ON TABLE public.creator_rule_versions TO service_role;
GRANT SELECT ON TABLE public.recommendations TO service_role;
GRANT SELECT ON TABLE public.discovery_admin_audit_events TO service_role;
