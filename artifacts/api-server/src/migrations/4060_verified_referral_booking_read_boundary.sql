-- A booking may be read only under the caller's privileges (3820). Raw referral
-- activity remains private even from the service role (4056).
BEGIN;

CREATE FUNCTION authz.verified_referral_host_attributions(p_booking uuid)
RETURNS TABLE(host_attribution_id uuid, host_id uuid)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $fn$
  SELECT a.id, a.beneficiary_user_id
  FROM public.rent_buddy_bookings b
  JOIN public.rent_buddy_profiles host ON host.id=b.buddy_id
  JOIN public.creator_attributions a ON a.subject_id=b.id AND a.value_event_id=b.id
    AND a.beneficiary_user_id=host.user_id AND a.creator_type='travel_partner'
    AND a.subject_kind='booking' AND a.value_event='verified_booking'
    AND a.attribution_basis='recorded_value_event' AND a.supersedes_id IS NULL
  WHERE b.id=p_booking AND EXISTS (SELECT FROM public.traveler_confirmed_booking_services proof WHERE proof.booking_id=b.id);
$fn$;
REVOKE ALL ON FUNCTION authz.verified_referral_host_attributions(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION authz.verified_referral_host_attributions(uuid) TO service_role;

-- The owner may read the private referral and approval records. The function called
-- from the view still runs as the querying role, including for the booking lookup.
CREATE VIEW authz.current_verified_booking_referrals WITH (security_barrier=true) AS
SELECT r.booking_id,r.recipient_id AS referral_recipient_id,r.trail_id,r.recommendation_id,r.tapped_at,r.verified_at,
  host.host_attribution_id,host.host_id
FROM public.discovery_booking_referral_attributions r
CROSS JOIN LATERAL authz.verified_referral_host_attributions(r.booking_id) host
WHERE r.verified_at IS NOT NULL AND r.activity_expires_at>statement_timestamp()
  AND EXISTS (SELECT FROM public.discovery_booking_referral_approvals approval WHERE approval.id=r.approval_id AND approval.revoked_at IS NULL)
  AND public.discovery_referral_recipient_in_standing(r.recipient_id);
REVOKE ALL ON authz.current_verified_booking_referrals FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON authz.current_verified_booking_referrals TO service_role;

CREATE OR REPLACE VIEW public.verified_booking_referral_trace WITH (security_invoker=true,security_barrier=true) AS
SELECT booking_id,referral_recipient_id,trail_id,recommendation_id,tapped_at,verified_at,host_attribution_id,host_id
FROM authz.current_verified_booking_referrals;
REVOKE ALL ON public.verified_booking_referral_trace FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.verified_booking_referral_trace TO service_role;
COMMIT;
