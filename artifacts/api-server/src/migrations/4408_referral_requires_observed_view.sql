-- D6. A served recommendation alone does not establish a recorded view.
-- 4077 uses this view for issue, tap and booking. Preserve its other predicates.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE public.feature_flags, public.discovery_booking_referral_links,
  public.discovery_booking_referral_taps, public.discovery_booking_referral_attributions
  IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
  IF (SELECT enabled FROM public.feature_flags WHERE flag='discovery_booking_referral_pilot') IS DISTINCT FROM false
    OR EXISTS (SELECT FROM public.discovery_booking_referral_links)
    OR EXISTS (SELECT FROM public.discovery_booking_referral_taps)
    OR EXISTS (SELECT FROM public.discovery_booking_referral_attributions) THEN
    RAISE EXCEPTION 'Pause the referral pilot and reconcile outstanding activity before changing eligibility';
  END IF;
END $guard$;

CREATE OR REPLACE VIEW public.discovery_qualified_referral_sources WITH (security_barrier=true) AS
SELECT a.id AS approval_id,a.recipient_id,a.buddy_id,a.trail_id,b.display_name,
       e.id AS exposure_id,e.recommendation_id,e.served_at
FROM public.discovery_booking_referral_approvals a JOIN public.rent_buddy_profiles b ON b.id=a.buddy_id
JOIN public.rank_events e ON e.user_id=a.recipient_id
WHERE a.revoked_at IS NULL AND a.approved_at<=statement_timestamp() AND a.expires_at>statement_timestamp()
  AND e.served_at > statement_timestamp()-interval '720 hours'
  AND public.discovery_referral_recipient_in_standing(a.recipient_id)
  AND b.user_id<>a.recipient_id AND b.status='active' AND b.admin_status='active' AND b.risk_hold IS NOT TRUE
  AND EXISTS(SELECT FROM public.profiles host WHERE host.id=b.user_id AND host.account_status='active')
  AND NOT EXISTS(SELECT FROM public.profile_privacy_settings pref WHERE pref.user_id=b.user_id AND pref.allow_profile_discovery IS FALSE)
  AND NOT EXISTS(SELECT FROM public.user_privacy_settings pref WHERE pref.user_id=b.user_id AND pref.age_restriction_enabled IS TRUE)
  AND NOT EXISTS(SELECT FROM public.location_preferences loc WHERE loc.user_id=b.user_id AND
    (loc.location_mode='off' OR loc.sharing_paused IS TRUE OR loc.discovery_visibility::text IN ('nobody','no_location','none')))
  AND NOT EXISTS(SELECT FROM public.blocks block WHERE (block.blocker_id=a.recipient_id AND block.blocked_id=b.user_id)
    OR (block.blocked_id=a.recipient_id AND block.blocker_id=b.user_id))
  AND e.first_visible_at BETWEEN e.served_at AND statement_timestamp()
  AND e.surface='discovery' AND e.outcome='impression' AND e.served_at<=statement_timestamp()
  AND e.recommendation_id ~ '^[A-Za-z0-9_-]{22}$'
  AND ((a.trail_id IS NULL AND e.item_kind='buddy' AND e.item_id=b.user_id::text
        AND e.features->>'type'='buddies' AND e.features->>'servePoint' IN ('8','9'))
    OR (a.trail_id IS NOT NULL AND e.item_id='trail/'||a.trail_id::text AND e.item_kind IS NULL
        AND e.features->>'type'='trails' AND e.features->>'servePoint'='13'
        AND EXISTS(SELECT FROM public.trails tr WHERE tr.id=a.trail_id AND tr.lifecycle_status='active' AND tr.review_state='approved')));
REVOKE ALL ON public.discovery_qualified_referral_sources FROM PUBLIC,anon,authenticated,service_role;

DO $post$
BEGIN
  IF position('first_visible_at' in pg_get_viewdef('public.discovery_qualified_referral_sources'::regclass)) = 0 THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4408): recorded visibility is absent';
  END IF;
END $post$;
COMMIT;
