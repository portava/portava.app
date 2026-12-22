-- Assert the selected rollout state on the disposable mixed histories.
-- The original counterfactual orders remain available in historical mode.
BEGIN READ ONLY;
DO $state$
BEGIN
  IF has_any_column_privilege('service_role','public.discovery_shadow_serves','SELECT') IS DISTINCT FROM false
    OR has_any_column_privilege('service_role','public.creator_rule_versions','INSERT') IS DISTINCT FROM false
    OR has_any_column_privilege('service_role','public.recommendations','SELECT') IS DISTINCT FROM false
    OR has_any_column_privilege('service_role','public.discovery_admin_audit_events','SELECT') IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'D1 contract missing. Refuse restored 4383 grants.'; END IF;
  IF to_regprocedure('public.rab_refuse_held_payout()') IS NOT NULL
    OR to_regprocedure('authz.rab_one_payout_clock()') IS NOT NULL
    OR public.rab_payouts_enabled() IS DISTINCT FROM false
    OR NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid='public.rent_buddy_monthly_payouts'::regclass
        AND tgname='zz_rab_payout_clock_fence' AND tgenabled IN ('O','A')
        AND tgfoid='public.zz_rab_payout_clock_fence()'::regprocedure)
  THEN RAISE EXCEPTION 'Expected disabled payouts and the 4394 clock fence without draft payout triggers.'; END IF;
END
$state$;
ROLLBACK;
