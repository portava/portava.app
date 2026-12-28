-- Catalog inspection for the account-deletion tests. The routine name is a
-- catalog value only. This query never calls the operator revocation function.
SELECT to_regclass('public.passport_stamp_styles') IS NOT NULL AS styles,
    to_regclass('public.sensing_contribution_sessions') IS NOT NULL
    AND NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid=to_regclass('public.sensing_contribution_sessions') AND attname='issued_to_profile_id' AND NOT attisdropped)
    AND NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname IN ('sensing_contribution_sessions_issuer_fk','sensing_contribution_sessions_option_a_check'))
    AND to_regclass('public.sensing_contribution_sessions_issuer_idx') IS NULL
    AND NOT EXISTS(SELECT 1 FROM pg_proc WHERE proname='revoke_sensing_sessions_for_profile')
    AND NOT EXISTS(SELECT 1 FROM public.schema_migration_ledger WHERE filename='2481_sensing_sessions_option_a_issuer.sql') AS "withoutIssuer";
