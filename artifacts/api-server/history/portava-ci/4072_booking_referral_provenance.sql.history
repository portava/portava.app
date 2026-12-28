-- Provenance for the separately invited referral pilot. No earnings or settlements.
BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES ('discovery_booking_referral_pilot',false)
ON CONFLICT(flag) DO NOTHING;

-- Only an operator with the pilot's independent eligibility and listing approval
-- may enroll a recipient/listing pair. The app and service roles cannot enroll themselves.
CREATE TABLE IF NOT EXISTS public.discovery_booking_referral_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles(id) ON DELETE CASCADE,
  trail_id uuid REFERENCES public.trails(id) ON DELETE CASCADE,
  approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL CHECK (expires_at > approved_at),
  revoked_at timestamptz
);
CREATE INDEX IF NOT EXISTS discovery_referral_approved_recipient ON public.discovery_booking_referral_approvals(recipient_id,buddy_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS public.discovery_booking_referral_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  approval_id uuid NOT NULL REFERENCES public.discovery_booking_referral_approvals(id) ON DELETE CASCADE,
  exposure_id uuid NOT NULL REFERENCES public.rank_events(id) ON DELETE CASCADE,
  issued_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT discovery_referral_approval_exposure UNIQUE (approval_id,exposure_id)
);
CREATE INDEX IF NOT EXISTS discovery_referral_exposure ON public.discovery_booking_referral_links(exposure_id);
CREATE TABLE IF NOT EXISTS public.discovery_booking_referral_taps (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  link_id uuid NOT NULL REFERENCES public.discovery_booking_referral_links(id) ON DELETE CASCADE,
  traveler_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  package_id uuid REFERENCES public.rent_buddy_packages(id) ON DELETE CASCADE,
  click_id text NOT NULL CHECK (length(click_id) BETWEEN 1 AND 80),
  tapped_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CONSTRAINT discovery_referral_click_idempotency UNIQUE(traveler_id,click_id)
);
CREATE INDEX IF NOT EXISTS discovery_referral_latest_tap ON public.discovery_booking_referral_taps(traveler_id,tapped_at DESC,id DESC);
CREATE TABLE IF NOT EXISTS public.discovery_booking_referral_attributions (
  booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  approval_id uuid NOT NULL REFERENCES public.discovery_booking_referral_approvals(id) ON DELETE CASCADE,
  trail_id uuid REFERENCES public.trails(id) ON DELETE SET NULL,
  recommendation_id text NOT NULL CHECK(recommendation_id ~ '^[A-Za-z0-9_-]{22}$'),
  tapped_at timestamptz NOT NULL,
  verified_at timestamptz
);
ALTER TABLE public.discovery_booking_referral_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovery_booking_referral_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovery_booking_referral_taps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovery_booking_referral_attributions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discovery_booking_referral_approvals,public.discovery_booking_referral_links,
  public.discovery_booking_referral_taps,public.discovery_booking_referral_attributions FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON SEQUENCE public.discovery_booking_referral_taps_id_seq FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.discovery_booking_referral_attributions TO service_role;

CREATE OR REPLACE VIEW public.discovery_qualified_referral_sources WITH (security_barrier=true) AS
SELECT a.id AS approval_id,a.recipient_id,a.buddy_id,a.trail_id,b.display_name,
       e.id AS exposure_id,e.recommendation_id,e.served_at
FROM public.discovery_booking_referral_approvals a JOIN public.rent_buddy_profiles b ON b.id=a.buddy_id
JOIN public.rank_events e ON e.user_id=a.recipient_id
WHERE a.revoked_at IS NULL AND a.approved_at<=statement_timestamp() AND a.expires_at>statement_timestamp()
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
  INSERT INTO public.discovery_booking_referral_links(approval_id,exposure_id)
    SELECT q.approval_id,q.exposure_id FROM public.discovery_qualified_referral_sources q
    WHERE q.recipient_id=p_actor AND q.recommendation_id=p_recommendation
      AND q.trail_id IS NOT DISTINCT FROM p_trail AND (p_buddy IS NULL OR q.buddy_id=p_buddy)
    ON CONFLICT(approval_id,exposure_id) DO NOTHING;
  RETURN QUERY
    SELECT DISTINCT ON(q.buddy_id) l.id,q.buddy_id,q.display_name
    FROM public.discovery_qualified_referral_sources q JOIN public.discovery_booking_referral_links l USING(approval_id,exposure_id)
    WHERE q.recipient_id=p_actor AND q.recommendation_id=p_recommendation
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
  WHERE l.id=p_link AND q.buddy_id=p_buddy AND p_viewer<>q.recipient_id AND p_viewer<>b.user_id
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
  INSERT INTO public.discovery_booking_referral_attributions(booking_id,recipient_id,approval_id,trail_id,recommendation_id,tapped_at)
  SELECT NEW.id,q.recipient_id,q.approval_id,q.trail_id,q.recommendation_id,t.tapped_at
  FROM public.discovery_booking_referral_taps t JOIN public.discovery_booking_referral_links l ON l.id=t.link_id
  JOIN public.discovery_qualified_referral_sources q USING(approval_id,exposure_id)
  JOIN public.rent_buddy_profiles b ON b.id=q.buddy_id
  WHERE NOT EXISTS(SELECT FROM public.blocks block WHERE (block.blocker_id=NEW.traveler_id AND block.blocked_id IN (q.recipient_id,b.user_id))
    OR (block.blocked_id=NEW.traveler_id AND block.blocker_id IN (q.recipient_id,b.user_id)))
    AND t.traveler_id=NEW.traveler_id AND q.buddy_id=NEW.buddy_id AND t.package_id IS NOT DISTINCT FROM NEW.package_id
    AND q.recipient_id<>NEW.traveler_id AND t.tapped_at>=l.issued_at AND t.tapped_at>=q.served_at
    AND t.tapped_at>NEW.created_at-interval '168 hours' AND t.tapped_at<=NEW.created_at
  ORDER BY t.tapped_at DESC,t.id DESC LIMIT 1 ON CONFLICT(booking_id) DO NOTHING;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.bind_booking_referral_on_creation() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS bind_booking_referral_on_creation ON public.rent_buddy_bookings;
CREATE TRIGGER bind_booking_referral_on_creation AFTER INSERT ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.bind_booking_referral_on_creation();

-- A timeout, settlement, safety exit, or admin can also set status='completed'.
-- Only two transitions are affirmative service evidence from the booking's own traveler.
REVOKE INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER ON public.buddy_booking_events FROM PUBLIC,anon,authenticated;
REVOKE TRUNCATE ON public.buddy_booking_events FROM service_role;
CREATE OR REPLACE FUNCTION public.protect_traveler_completion_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $fn$
BEGIN
  IF current_user='service_role' AND (OLD.event IN ('completed','traveler_confirmed')
     OR (TG_OP='UPDATE' AND NEW.event IN ('completed','traveler_confirmed'))) THEN
    RAISE EXCEPTION 'Traveler completion audit rows are append-only' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.protect_traveler_completion_audit() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS protect_traveler_completion_audit ON public.buddy_booking_events;
CREATE TRIGGER protect_traveler_completion_audit BEFORE UPDATE OR DELETE ON public.buddy_booking_events
FOR EACH ROW EXECUTE FUNCTION public.protect_traveler_completion_audit();

CREATE OR REPLACE VIEW public.traveler_confirmed_booking_services WITH (security_invoker=true,security_barrier=true) AS
SELECT b.id AS booking_id FROM public.rent_buddy_bookings b
WHERE b.status='completed' AND EXISTS(SELECT FROM public.buddy_booking_events e
  WHERE e.booking_id=b.id AND e.actor_user_id=b.traveler_id AND e.to_status='completed'
    AND ((e.event='traveler_confirmed' AND e.from_status='completed_pending_traveler_confirmation')
      OR (e.event='completed' AND e.from_status='in_progress')));
REVOKE ALL ON public.traveler_confirmed_booking_services FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.traveler_confirmed_booking_services TO service_role;

-- Both ordering cases converge on the booking lock and the recorded recipient.
-- Earning, disbursement, and refund settlement remain the booking ledger's domain.
CREATE OR REPLACE FUNCTION public.verify_booking_referral_outcome()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
DECLARE booking uuid;
BEGIN
  IF TG_TABLE_NAME='rent_buddy_bookings' THEN booking:=NEW.id; ELSE booking:=NEW.booking_id; END IF;
  IF NOT EXISTS(SELECT FROM public.discovery_booking_referral_attributions WHERE booking_id=booking AND verified_at IS NULL)
    OR NOT EXISTS(SELECT FROM public.feature_flags WHERE flag='discovery_booking_referral_pilot' AND enabled) THEN RETURN NEW; END IF;
  PERFORM FROM public.rent_buddy_bookings WHERE id=booking FOR NO KEY UPDATE;
  UPDATE public.discovery_booking_referral_attributions r SET verified_at=statement_timestamp()
  WHERE r.booking_id=booking AND r.verified_at IS NULL
    AND EXISTS(SELECT FROM public.traveler_confirmed_booking_services b WHERE b.booking_id=booking)
    AND EXISTS(SELECT FROM public.rent_buddy_booking_payments p WHERE p.booking_id=booking AND p.intent_state='succeeded' AND p.amount_captured_minor>0 AND p.intent_ref<>'');
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.verify_booking_referral_outcome() FROM PUBLIC,anon,authenticated,service_role;
DROP TRIGGER IF EXISTS verify_discovery_referral_on_completion ON public.rent_buddy_bookings;
CREATE TRIGGER verify_discovery_referral_on_completion AFTER UPDATE OF status ON public.rent_buddy_bookings
FOR EACH ROW WHEN (NEW.status='completed') EXECUTE FUNCTION public.verify_booking_referral_outcome();
DROP TRIGGER IF EXISTS verify_discovery_referral_on_capture ON public.rent_buddy_booking_payments;
CREATE TRIGGER verify_discovery_referral_on_capture AFTER INSERT OR UPDATE OF intent_state,amount_captured_minor ON public.rent_buddy_booking_payments
FOR EACH ROW WHEN (NEW.intent_state='succeeded' AND NEW.amount_captured_minor>0) EXECUTE FUNCTION public.verify_booking_referral_outcome();
DROP TRIGGER IF EXISTS verify_discovery_referral_on_traveler_event ON public.buddy_booking_events;
CREATE TRIGGER verify_discovery_referral_on_traveler_event AFTER INSERT ON public.buddy_booking_events
FOR EACH ROW WHEN (NEW.event IN ('completed','traveler_confirmed')) EXECUTE FUNCTION public.verify_booking_referral_outcome();

CREATE OR REPLACE VIEW public.verified_booking_referral_trace WITH (security_invoker=true,security_barrier=true) AS
SELECT r.booking_id,r.recipient_id AS referral_recipient_id,r.trail_id,r.recommendation_id,r.tapped_at,r.verified_at,
  a.id AS host_attribution_id,a.beneficiary_user_id AS host_id
FROM public.discovery_booking_referral_attributions r
JOIN public.creator_attributions a ON a.subject_id=r.booking_id AND a.value_event_id=r.booking_id
  AND a.creator_type='travel_partner' AND a.subject_kind='booking' AND a.value_event='verified_booking'
  AND a.attribution_basis='recorded_value_event' AND a.supersedes_id IS NULL
JOIN public.rent_buddy_bookings b ON b.id=r.booking_id
JOIN public.rent_buddy_profiles host ON host.id=b.buddy_id AND host.user_id=a.beneficiary_user_id
WHERE r.verified_at IS NOT NULL;
REVOKE ALL ON public.verified_booking_referral_trace FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.verified_booking_referral_trace TO service_role;
COMMIT;
