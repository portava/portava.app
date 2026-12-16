-- The invitation pilot records provenance only. An unpaid booking does not authorize
-- a permanent activity record. All deadlines start at the original impression.
BEGIN;
ALTER TABLE public.discovery_booking_referral_links ADD COLUMN activity_expires_at timestamptz;
UPDATE public.discovery_booking_referral_links l SET activity_expires_at=least(e.served_at,l.issued_at)+interval '720 hours'
FROM public.rank_events e WHERE e.id=l.exposure_id;
ALTER TABLE public.discovery_booking_referral_links ALTER COLUMN activity_expires_at SET NOT NULL;

ALTER TABLE public.discovery_booking_referral_attributions ADD COLUMN activity_expires_at timestamptz;
UPDATE public.discovery_booking_referral_attributions r SET activity_expires_at=least(l.activity_expires_at,r.tapped_at+interval '720 hours')
FROM public.discovery_booking_referral_links l JOIN public.rank_events e ON l.exposure_id=e.id
WHERE l.approval_id=r.approval_id AND e.recommendation_id=r.recommendation_id;
-- A legacy pilot trace whose original timestamp cannot be established is already expired.
UPDATE public.discovery_booking_referral_attributions SET activity_expires_at='-infinity' WHERE activity_expires_at IS NULL;
ALTER TABLE public.discovery_booking_referral_attributions ALTER COLUMN activity_expires_at SET NOT NULL;
CREATE INDEX discovery_referral_links_expiry ON public.discovery_booking_referral_links(activity_expires_at,id);
CREATE INDEX discovery_referral_attribution_expiry ON public.discovery_booking_referral_attributions(activity_expires_at,booking_id);

-- Manual invitation/country/compliance approvals cannot override contradictory account
-- evidence. A verified-minor finding or a newly recorded hold takes immediate effect.
CREATE FUNCTION public.discovery_referral_recipient_in_standing(p_creator uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path='' AS $sql$
 SELECT coalesce((facts->>'accountMature')::boolean AND (facts->>'goodStanding')::boolean
   AND (facts->>'verifiedMinor')::boolean IS NOT TRUE AND (facts->>'reviewHold')::boolean IS FALSE,false)
 FROM (SELECT public.creator_pilot_checklist_facts(p_creator) AS facts) checked
$sql$;
REVOKE ALL ON FUNCTION public.discovery_referral_recipient_in_standing(uuid) FROM PUBLIC,anon,authenticated,service_role;
-- Viewing the filtered service trace requires executing this function; the same role
-- already has access to the underlying checklist. No signed app role can invoke it.
GRANT EXECUTE ON FUNCTION public.discovery_referral_recipient_in_standing(uuid) TO service_role;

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
  AND e.surface='discovery' AND e.outcome='impression' AND e.served_at<=statement_timestamp()
  AND e.recommendation_id ~ '^[A-Za-z0-9_-]{22}$'
  AND ((a.trail_id IS NULL AND e.item_kind='buddy' AND e.item_id=b.user_id::text
        AND e.features->>'type'='buddies' AND e.features->>'servePoint' IN ('8','9'))
    OR (a.trail_id IS NOT NULL AND e.item_id='trail/'||a.trail_id::text AND e.item_kind IS NULL
        AND e.features->>'type'='trails' AND e.features->>'servePoint'='13'
        AND EXISTS(SELECT FROM public.trails tr WHERE tr.id=a.trail_id AND tr.lifecycle_status='active' AND tr.review_state='approved')));
REVOKE ALL ON public.discovery_qualified_referral_sources FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.issue_discovery_booking_links(p_actor uuid,p_recommendation text,p_buddy uuid,p_trail uuid)
RETURNS TABLE(link_id uuid,buddy_id uuid,display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF num_nonnulls(p_buddy,p_trail)<>1 OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='discovery_booking_referral_pilot' AND enabled)
  THEN RETURN; END IF;
  INSERT INTO public.discovery_booking_referral_links(approval_id,exposure_id,activity_expires_at)
    SELECT q.approval_id,q.exposure_id,q.served_at+interval '720 hours' FROM public.discovery_qualified_referral_sources q
    WHERE q.recipient_id=p_actor AND q.recommendation_id=p_recommendation
      AND q.trail_id IS NOT DISTINCT FROM p_trail AND (p_buddy IS NULL OR q.buddy_id=p_buddy)
    ON CONFLICT(approval_id,exposure_id) DO NOTHING;
  RETURN QUERY
    SELECT DISTINCT ON(q.buddy_id) l.id,q.buddy_id,q.display_name
    FROM public.discovery_qualified_referral_sources q JOIN public.discovery_booking_referral_links l USING(approval_id,exposure_id)
    WHERE l.activity_expires_at>statement_timestamp() AND q.recipient_id=p_actor AND q.recommendation_id=p_recommendation
      AND q.trail_id IS NOT DISTINCT FROM p_trail AND (p_buddy IS NULL OR q.buddy_id=p_buddy)
    ORDER BY q.buddy_id,l.issued_at,l.id;
END $fn$;
REVOKE ALL ON FUNCTION public.issue_discovery_booking_links(uuid,text,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_discovery_booking_links(uuid,text,uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.record_booking_referral_tap(p_viewer uuid,p_link uuid,p_buddy uuid,p_package uuid,p_click text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF p_click IS NULL OR p_click !~ '^[A-Za-z0-9_-]{1,80}$' OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='discovery_booking_referral_pilot' AND enabled) THEN RETURN; END IF;
  INSERT INTO public.discovery_booking_referral_taps(traveler_id,link_id,package_id,click_id)
  SELECT p_viewer,l.id,p_package,p_click FROM public.discovery_booking_referral_links l
  JOIN public.discovery_qualified_referral_sources q USING(approval_id,exposure_id)
  JOIN public.rent_buddy_profiles b ON b.id=q.buddy_id
  WHERE l.activity_expires_at>statement_timestamp() AND l.id=p_link AND q.buddy_id=p_buddy AND p_viewer<>q.recipient_id AND p_viewer<>b.user_id
    AND NOT EXISTS(SELECT FROM public.blocks block WHERE (block.blocker_id=p_viewer AND block.blocked_id IN (q.recipient_id,b.user_id))
      OR (block.blocked_id=p_viewer AND block.blocker_id IN (q.recipient_id,b.user_id)))
    AND (p_package IS NULL OR EXISTS(SELECT FROM public.rent_buddy_packages p WHERE p.id=p_package
      AND p.buddy_id=p_buddy AND p.is_active AND p.admin_review_status='approved'))
  ON CONFLICT(traveler_id,click_id) DO NOTHING;
END $fn$;
REVOKE ALL ON FUNCTION public.record_booking_referral_tap(uuid,uuid,uuid,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_booking_referral_tap(uuid,uuid,uuid,uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.bind_booking_referral_on_creation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  IF NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='discovery_booking_referral_pilot' AND enabled)
    OR NEW.created_at IS NULL OR NEW.created_at>statement_timestamp() THEN RETURN NEW; END IF;
  INSERT INTO public.discovery_booking_referral_attributions(booking_id,recipient_id,approval_id,trail_id,recommendation_id,tapped_at,activity_expires_at)
  SELECT NEW.id,q.recipient_id,q.approval_id,q.trail_id,q.recommendation_id,t.tapped_at,l.activity_expires_at
  FROM public.discovery_booking_referral_taps t JOIN public.discovery_booking_referral_links l ON l.id=t.link_id
  JOIN public.discovery_qualified_referral_sources q USING(approval_id,exposure_id)
  JOIN public.rent_buddy_profiles b ON b.id=q.buddy_id
  WHERE l.activity_expires_at>statement_timestamp() AND NOT EXISTS(SELECT FROM public.blocks block WHERE (block.blocker_id=NEW.traveler_id AND block.blocked_id IN (q.recipient_id,b.user_id))
    OR (block.blocked_id=NEW.traveler_id AND block.blocker_id IN (q.recipient_id,b.user_id)))
    AND t.traveler_id=NEW.traveler_id AND q.buddy_id=NEW.buddy_id AND t.package_id IS NOT DISTINCT FROM NEW.package_id
    AND q.recipient_id<>NEW.traveler_id AND t.tapped_at>=l.issued_at AND t.tapped_at>=q.served_at
    AND t.tapped_at>NEW.created_at-interval '168 hours' AND t.tapped_at<=NEW.created_at
  ORDER BY t.tapped_at DESC,t.id DESC LIMIT 1 ON CONFLICT(booking_id) DO NOTHING;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.bind_booking_referral_on_creation() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.verify_booking_referral_outcome()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE booking uuid;
BEGIN
  IF TG_TABLE_NAME='rent_buddy_bookings' THEN booking:=NEW.id; ELSE booking:=NEW.booking_id; END IF;
  IF NOT EXISTS(SELECT FROM public.discovery_booking_referral_attributions WHERE booking_id=booking AND verified_at IS NULL)
    OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='discovery_booking_referral_pilot' AND enabled) THEN RETURN NEW; END IF;
  PERFORM FROM public.rent_buddy_bookings WHERE id=booking FOR NO KEY UPDATE;
  UPDATE public.discovery_booking_referral_attributions r SET verified_at=statement_timestamp()
  WHERE r.booking_id=booking AND r.verified_at IS NULL AND r.activity_expires_at>statement_timestamp()
    AND EXISTS(SELECT FROM public.discovery_booking_referral_approvals a WHERE a.id=r.approval_id AND a.revoked_at IS NULL)
    AND public.discovery_referral_recipient_in_standing(r.recipient_id)
    AND EXISTS(SELECT FROM public.traveler_confirmed_booking_services b WHERE b.booking_id=booking)
    AND EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=booking AND p.intent_state='succeeded' AND p.amount_captured_minor>0 AND p.intent_ref<>'');
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.verify_booking_referral_outcome() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE VIEW public.verified_booking_referral_trace WITH (security_invoker=false,security_barrier=true) AS
SELECT r.booking_id,r.recipient_id AS referral_recipient_id,r.trail_id,r.recommendation_id,r.tapped_at,r.verified_at,
  a.id AS host_attribution_id,a.beneficiary_user_id AS host_id
FROM public.discovery_booking_referral_attributions r
JOIN public.creator_attributions a ON a.subject_id=r.booking_id AND a.value_event_id=r.booking_id
  AND a.creator_type='travel_partner' AND a.subject_kind='booking' AND a.value_event='verified_booking'
  AND a.attribution_basis='recorded_value_event' AND a.supersedes_id IS NULL
JOIN public.rent_buddy_bookings b ON b.id=r.booking_id
JOIN public.rent_buddy_profiles host ON host.id=b.buddy_id AND host.user_id=a.beneficiary_user_id
WHERE r.verified_at IS NOT NULL AND r.activity_expires_at>statement_timestamp()
 AND EXISTS(SELECT FROM public.traveler_confirmed_booking_services proof WHERE proof.booking_id=r.booking_id)
 AND EXISTS(SELECT FROM public.discovery_booking_referral_approvals approval WHERE approval.id=r.approval_id AND approval.revoked_at IS NULL)
 AND public.discovery_referral_recipient_in_standing(r.recipient_id);
REVOKE ALL ON public.verified_booking_referral_trace FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.verified_booking_referral_trace TO service_role;
-- The filtered trace is the only service-role read. No cleanup outage can extend access.
REVOKE SELECT ON public.discovery_booking_referral_attributions FROM service_role;

-- Cascading deletion of one popular link could otherwise delete arbitrarily many taps
-- in a batch. Drain child rows first and delete only empty links. New use is already
-- denied at the event-time boundary, independently of worker availability.
CREATE FUNCTION public.purge_expired_booking_referral_activity(p_limit integer DEFAULT 500)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $sql$
DECLARE changed integer; total integer:=0;
BEGIN
  IF p_limit IS NULL OR p_limit<1 OR p_limit>500 THEN RAISE EXCEPTION 'Invalid purge limit' USING ERRCODE='22023'; END IF;
  WITH victims AS (
    SELECT t.id FROM public.discovery_booking_referral_links l
    JOIN public.discovery_booking_referral_taps t ON t.link_id=l.id
    WHERE l.activity_expires_at<=statement_timestamp()
    ORDER BY l.activity_expires_at,l.id,t.id LIMIT p_limit FOR UPDATE OF t SKIP LOCKED
  ) DELETE FROM public.discovery_booking_referral_taps t USING victims v WHERE t.id=v.id;
  GET DIAGNOSTICS changed=ROW_COUNT; total:=changed;
  WITH victims AS (
    SELECT l.id FROM public.discovery_booking_referral_links l WHERE l.activity_expires_at<=statement_timestamp()
      AND NOT EXISTS(SELECT FROM public.discovery_booking_referral_taps t WHERE t.link_id=l.id)
    ORDER BY l.activity_expires_at,l.id LIMIT (p_limit-total) FOR UPDATE SKIP LOCKED
  ) DELETE FROM public.discovery_booking_referral_links l USING victims v WHERE l.id=v.id;
  GET DIAGNOSTICS changed=ROW_COUNT; total:=total+changed;
  WITH victims AS (
    SELECT r.booking_id FROM public.discovery_booking_referral_attributions r WHERE r.activity_expires_at<=statement_timestamp()
    ORDER BY r.activity_expires_at,r.booking_id LIMIT (p_limit-total) FOR UPDATE SKIP LOCKED
  ) DELETE FROM public.discovery_booking_referral_attributions r USING victims v WHERE r.booking_id=v.booking_id;
  GET DIAGNOSTICS changed=ROW_COUNT;
  RETURN total+changed;
END $sql$;
REVOKE ALL ON FUNCTION public.purge_expired_booking_referral_activity(integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.purge_expired_booking_referral_activity(integer) TO service_role;
CREATE INDEX discovery_referral_tap_link ON public.discovery_booking_referral_taps(link_id,id);
COMMIT;
