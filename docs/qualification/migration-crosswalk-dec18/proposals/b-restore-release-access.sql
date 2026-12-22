-- PROPOSAL B, not a migration: no number is claimed and nothing applies it.
-- NOT DECIDED. Decision D1 (2026-12-18) settles four privileges and does not mention this
-- fifth one, so do not number or apply this without an owner decision of its own: 4054 removed every service-role privilege on
-- ranking_debug_samples and deleted the purge flag the release scheduler reads.
-- The flag returns switched off, as 3922 created it.
-- It does NOT undo 4053, whose trigger still reduces new Trail audit rows, and
-- nothing can restore audit detail or trail_open rows already removed.
-- Rollback: REVOKE the two privileges and delete the flag row.
GRANT SELECT, INSERT ON TABLE public.ranking_debug_samples TO service_role;
INSERT INTO public.feature_flags(flag, enabled) VALUES ('ranking_debug_samples_purge_enabled', false) ON CONFLICT (flag) DO NOTHING;
