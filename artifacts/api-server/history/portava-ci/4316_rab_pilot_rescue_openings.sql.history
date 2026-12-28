BEGIN;
-- The existing scoped coordinator attests the reviewed party, endpoints and route.
-- One accepted plan per occurrence. Replanning requires fresh review.
CREATE TABLE public.rab_rescue_routes (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings,
 issuer uuid NOT NULL, terms jsonb NOT NULL, recorded_at timestamptz NOT NULL
);
CREATE TABLE public.rab_pilot_delays (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings,
 generation integer NOT NULL, eta timestamptz NOT NULL, recorded_at timestamptz NOT NULL
);
ALTER TABLE public.rab_rescue_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_pilot_delays ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_rescue_routes,public.rab_pilot_delays FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_rescue_routes,public.rab_pilot_delays TO service_role;
ALTER TABLE public.rab_late_rescues ADD COLUMN pilot_trigger text CHECK(pilot_trigger IN
 ('buddy_cancelled','assignment_unavailable','traveler_elected'));

CREATE OR REPLACE FUNCTION public.rab_preserve_rescue_clock() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
 IF TG_OP='INSERT' THEN
   -- Pilot reported_at is the opening instant sampled by the booking owner
   -- after its locks. Derive both the absolute cutoff and receipt from it.
   NEW.opened_at:=CASE WHEN NEW.pilot_trigger IS NULL THEN public.rab_rescue_now() ELSE NEW.reported_at END;
 ELSIF NEW.opened_at IS DISTINCT FROM OLD.opened_at
    OR (NEW.policy_version,NEW.policy_reference) IS DISTINCT FROM (OLD.policy_version,OLD.policy_reference)
    OR NEW.cutoff>OLD.cutoff THEN
   RAISE EXCEPTION 'immutable_rescue_clock';
 END IF;
 RETURN NEW;
END $$;
CREATE FUNCTION public.rab_publish_rescue_route(actor uuid,booking uuid,plan jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; previous public.rab_rescue_routes; stamp timestamptz:=public.rab_rescue_now();
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=booking FOR UPDATE;
 IF NOT EXISTS(SELECT FROM public.rab_source_contracts WHERE kind='coordinator' AND subject=b.traveler_id
   AND market=b.city AND b.category=ANY(services) AND enabled AND principal=actor FOR SHARE) THEN RAISE EXCEPTION 'source_not_authorized'; END IF;
 SELECT * INTO previous FROM public.rab_rescue_routes WHERE booking_id=b.id;
 IF FOUND THEN
   IF previous.issuer=actor AND previous.terms=plan THEN RETURN; END IF;
   RAISE EXCEPTION 'rescue_changed';
 END IF;
 IF b.rab_pilot_rescue_terms IS NULL OR b.status NOT IN ('confirmed','scheduled') OR b.started_at IS NOT NULL
 OR (plan->>'generation')::int IS DISTINCT FROM b.rab_generation OR (plan->>'quote')::int IS DISTINCT FROM b.rab_quote_version
 OR plan->>'digest' IS DISTINCT FROM b.rab_terms_digest OR (plan->>'party')::int IS DISTINCT FROM b.group_size
 OR plan->>'meeting' IS DISTINCT FROM b.rab_meeting_label OR b.rab_meeting_label IS NULL
 OR NOT (plan ?& ARRAY['receipt','origin','returnPlace','adultParty','walkingOnly','accessibilityVerified','outboundSeconds','meetupSeconds','returnSeconds','bufferSeconds','observedAt','validUntil','returnBy'])
 OR (plan->'adultParty',plan->'walkingOnly',plan->'accessibilityVerified') IS DISTINCT FROM ('true'::jsonb,'true'::jsonb,'true'::jsonb)
 OR EXISTS(SELECT FROM unnest(ARRAY['receipt','origin','returnPlace']) k WHERE nullif(trim(plan->>k),'') IS NULL)
 OR EXISTS(SELECT FROM unnest(ARRAY['outboundSeconds','meetupSeconds','returnSeconds','bufferSeconds']) k WHERE
   plan->>k IS NULL OR (plan->>k)::integer NOT BETWEEN 0 AND 86400)
 OR ((plan->>'outboundSeconds')::int=0 AND plan->>'origin' IS DISTINCT FROM plan->>'meeting')
 OR ((plan->>'returnSeconds')::int=0 AND plan->>'returnPlace' IS DISTINCT FROM plan->>'meeting')
 OR EXISTS(SELECT FROM unnest(ARRAY['observedAt','validUntil','returnBy']) k WHERE plan->>k IS NULL OR NOT isfinite((plan->>k)::timestamptz))
 OR (plan->>'observedAt')::timestamptz>stamp OR (plan->>'validUntil')::timestamptz<=stamp OR (plan->>'returnBy')::timestamptz<=stamp
 OR ((plan->>'returnBy')::timestamptz AT TIME ZONE b.rab_zone)::date<>b.booking_date
 OR EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=b.id)
 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 INSERT INTO public.rab_rescue_routes VALUES(booking,actor,plan,stamp);
END $$;

CREATE FUNCTION public.rab_open_pilot_rescue(booking uuid,reason text) RETURNS void LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; plan jsonb; p jsonb; stamp timestamptz:=public.rab_rescue_now(); finish timestamptz;
 latest_meet timestamptz; deadline timestamptz; origin_generation int;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=booking FOR UPDATE;
 p:=b.rab_pilot_rescue_terms;
 IF p IS NULL OR b.started_at IS NOT NULL OR EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=b.id)
 OR b.status NOT IN ('confirmed','scheduled','cancelled_by_buddy') THEN RETURN; END IF;
 origin_generation:=b.rab_generation-CASE WHEN b.status='cancelled_by_buddy' THEN 1 ELSE 0 END;
 SELECT r.terms INTO plan FROM public.rab_rescue_routes r JOIN public.rab_source_contracts c ON c.kind='coordinator'
  AND c.principal=r.issuer AND c.subject=b.traveler_id AND c.market=b.city AND b.category=ANY(c.services) AND c.enabled
 WHERE r.booking_id=b.id AND (r.terms->>'generation')::int=origin_generation AND (r.terms->>'validUntil')::timestamptz>stamp FOR SHARE OF c;
 stamp:=public.rab_rescue_now();
 IF (plan->>'validUntil')::timestamptz<=stamp THEN plan:=NULL; END IF;
 finish:=least((plan->>'returnBy')::timestamptz,(b.rab_gap_receipt->>'returnBy')::timestamptz);
 IF finish IS NULL THEN finish:=b.rab_starts_at+b.duration_h*interval '1 hour'; END IF;
 latest_meet:=finish-b.duration_h*interval '1 hour'-make_interval(secs=>(plan->>'returnSeconds')::int+(plan->>'bufferSeconds')::int);
 deadline:=stamp;
 IF plan IS NOT NULL AND stamp>=(p->>'effectiveFrom')::timestamptz AND stamp<(p->>'effectiveTo')::timestamptz
 AND (stamp AT TIME ZONE b.rab_zone)::date=b.booking_date THEN
   deadline:=greatest(stamp,least(stamp+interval '30 minutes',(plan->>'validUntil')::timestamptz,
     latest_meet-make_interval(secs=>(plan->>'outboundSeconds')::int+(plan->>'meetupSeconds')::int)));
 END IF;
 INSERT INTO public.rab_late_rescues(offer_id,generation,reported_at,cutoff,withdrawn,hard_return_at,arrival_by,policy_version,policy_reference,pilot_trigger)
 VALUES(b.id,b.rab_generation,stamp,deadline,true,finish,latest_meet,(p->>'version')::bigint,p->>'approvalReference',reason);
 IF b.status IN ('confirmed','scheduled') THEN
   UPDATE public.rent_buddy_bookings SET status='cancelled',cancelled_at=stamp,rab_quote_retired=true WHERE id=b.id RETURNING * INTO b;
   UPDATE public.message_thread_members SET left_at=stamp WHERE thread_id=b.telegraph_thread_id AND left_at IS NULL
     AND user_id=(SELECT user_id FROM public.rent_buddy_profiles WHERE id=b.buddy_id);
 END IF;
 IF deadline<=stamp THEN PERFORM public.rab_end_unserved(b,'closed',NULL,'cutoff_elapsed'); END IF;
END $$;

CREATE FUNCTION public.rab_pilot_cancellation() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN PERFORM public.rab_open_pilot_rescue(NEW.id,'buddy_cancelled'); RETURN NULL; END $$;
CREATE TRIGGER rab_pilot_cancellation AFTER UPDATE OF status ON public.rent_buddy_bookings FOR EACH ROW
 WHEN (NEW.rab_pilot_rescue_terms IS NOT NULL AND NEW.status='cancelled_by_buddy' AND OLD.status IN ('scheduled','confirmed'))
 EXECUTE FUNCTION public.rab_pilot_cancellation();

CREATE FUNCTION public.rab_assignment_unavailable(actor uuid,booking uuid,generation int) RETURNS void LANGUAGE plpgsql
 SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=booking FOR UPDATE;
 IF NOT EXISTS(SELECT FROM public.rab_source_contracts WHERE kind='provider' AND subject=b.buddy_id AND market=b.city
   AND b.category=ANY(services) AND principal=actor AND enabled FOR SHARE) THEN RAISE EXCEPTION 'source_not_authorized'; END IF;
 IF EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=b.id AND pilot_trigger='assignment_unavailable' AND rab_late_rescues.generation=$3) THEN RETURN; END IF;
 IF b.rab_generation IS DISTINCT FROM generation OR b.rab_pilot_rescue_terms IS NULL OR b.started_at IS NOT NULL
   OR b.status NOT IN ('confirmed','scheduled') THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 PERFORM public.rab_open_pilot_rescue(booking,'assignment_unavailable');
END $$;

ALTER FUNCTION public.rab_report_delay(uuid,uuid,integer,integer,timestamptz) RENAME TO rab_report_legacy_delay;
CREATE FUNCTION public.rab_report_delay(p_actor uuid,p_offer uuid,p_generation int,p_revision int,p_eta timestamptz)
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; stamp timestamptz:=public.rab_rescue_now();
BEGIN
 SELECT bk.* INTO b FROM public.rent_buddy_bookings bk JOIN public.rent_buddy_profiles p ON p.id=bk.buddy_id
 WHERE bk.id=p_offer AND p.user_id=p_actor FOR UPDATE OF bk;
 IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
 IF b.rab_pilot_rescue_terms IS NULL THEN RETURN public.rab_report_legacy_delay(p_actor,p_offer,p_generation,p_revision,p_eta); END IF;
 IF b.status NOT IN ('confirmed','scheduled') OR b.started_at IS NOT NULL OR b.rab_generation<>p_generation OR p_revision<>0 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 IF p_eta IS NOT NULL AND (NOT isfinite(p_eta) OR p_eta<stamp) THEN RAISE EXCEPTION 'invalid_eta'; END IF;
 IF p_eta IS NULL OR p_eta<=b.rab_starts_at THEN
   DELETE FROM public.rab_pilot_delays WHERE booking_id=b.id AND generation=b.rab_generation;
   RETURN 0;
 END IF;
 INSERT INTO public.rab_pilot_delays VALUES(b.id,b.rab_generation,p_eta,stamp) ON CONFLICT(booking_id)
 DO UPDATE SET eta=excluded.eta,recorded_at=excluded.recorded_at,generation=excluded.generation;
 RETURN 0;
END $$;
CREATE FUNCTION public.rab_elect_replacement(p_actor uuid,p_offer uuid,p_generation int,p_revision int) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings;
BEGIN
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_offer AND traveler_id=p_actor FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'not_found'; END IF;
 IF EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=b.id AND generation=p_generation AND pilot_trigger='traveler_elected') THEN RETURN; END IF;
 IF b.status NOT IN ('scheduled','confirmed') OR b.started_at IS NOT NULL OR b.rab_generation<>p_generation OR p_revision<>0
  OR b.rab_pilot_rescue_terms IS NULL OR NOT EXISTS(SELECT FROM public.rab_pilot_delays WHERE booking_id=b.id AND generation=p_generation)
 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 PERFORM public.rab_open_pilot_rescue(b.id,'traveler_elected');
END $$;
ALTER FUNCTION public.rab_late_rescue_view(uuid,uuid) RENAME TO rab_rescue_view_before_pilot;
CREATE FUNCTION public.rab_late_rescue_view(p_actor uuid,p_offer uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT CASE WHEN v IS NULL THEN NULL ELSE v||coalesce((SELECT jsonb_build_object('pilot',true,'delayEta',d.eta,'trigger',c.pilot_trigger,
 'outboundSeconds',(r.terms->>'outboundSeconds')::int+(r.terms->>'meetupSeconds')::int,'maxPriceMinor',b.reviewed_total_minor)
 FROM public.rent_buddy_bookings b LEFT JOIN public.rab_pilot_delays d ON d.booking_id=b.id LEFT JOIN public.rab_late_rescues c ON c.offer_id=b.id
 LEFT JOIN public.rab_rescue_routes r ON r.booking_id=b.id WHERE b.id=p_offer AND b.rab_pilot_rescue_terms IS NOT NULL),'{}'::jsonb) END
 FROM (SELECT public.rab_rescue_view_before_pilot(p_actor,p_offer) v) s
$$;
-- The same current route, cutoff and accepted terms gate an inbox reply and the booking write.
CREATE FUNCTION public.rab_pilot_slot_fits(booking uuid,starts timestamptz,duration interval,price bigint,stamp timestamptz)
RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path=pg_catalog,public AS $$
 SELECT EXISTS(SELECT FROM public.rent_buddy_bookings b JOIN public.rab_late_rescues c ON c.offer_id=b.id
 JOIN public.rab_rescue_routes r ON r.booking_id=b.id JOIN public.rab_source_contracts sc ON sc.kind='coordinator'
 AND sc.subject=b.traveler_id AND sc.market=b.city AND b.category=ANY(sc.services) AND sc.principal=r.issuer AND sc.enabled
 WHERE b.id=booking AND c.pilot_trigger IS NOT NULL AND c.outcome='waiting' AND stamp<c.cutoff AND stamp<(r.terms->>'validUntil')::timestamptz
 AND price=b.reviewed_total_minor AND duration=b.duration_h*interval '1 hour' AND starts<=c.arrival_by
 AND starts>=stamp+make_interval(secs=>(r.terms->>'outboundSeconds')::int+(r.terms->>'meetupSeconds')::int)
 AND starts+duration+make_interval(secs=>(r.terms->>'returnSeconds')::int+(r.terms->>'bufferSeconds')::int)<=c.hard_return_at
 FOR SHARE OF sc);
$$;
ALTER FUNCTION public.rab_signal_current(public.rab_rescue_responses,uuid,timestamptz) RENAME TO rab_inventory_signal_current;
CREATE FUNCTION public.rab_signal_current(r public.rab_rescue_responses,viewer uuid,stamp timestamptz)
RETURNS boolean LANGUAGE sql VOLATILE SET search_path=pg_catalog,public AS $$
 SELECT public.rab_inventory_signal_current(r,viewer,stamp) AND COALESCE((SELECT
 c.pilot_trigger IS NULL OR public.rab_pilot_slot_fits(c.offer_id,r.starts,
  make_interval(secs=>((i.terms->>'end')::bigint-(i.terms->>'start')::bigint)::int),r.price,stamp)
 FROM public.rab_late_rescues c LEFT JOIN public.rab_inventory_batches i ON i.viewer_id=viewer AND i.terms_digest=r.digest
 WHERE c.offer_id=r.offer),false);
$$;
REVOKE ALL ON FUNCTION public.rab_pilot_slot_fits(uuid,timestamptz,interval,bigint,timestamptz),public.rab_signal_current(public.rab_rescue_responses,uuid,timestamptz)
 FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_pilot_slot_fits(uuid,timestamptz,interval,bigint,timestamptz),public.rab_signal_current(public.rab_rescue_responses,uuid,timestamptz)
 TO service_role;

ALTER FUNCTION public.rab_publish_rescue_signals(uuid,uuid,int,jsonb) RENAME TO rab_store_rescue_signals;
CREATE FUNCTION public.rab_publish_rescue_signals(p_actor uuid,p_offer uuid,p_revision int,options jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE stamp timestamptz:=public.rab_rescue_now();
BEGIN
 IF EXISTS(SELECT FROM public.rab_late_rescues c JOIN public.rent_buddy_bookings b ON b.id=c.offer_id
    WHERE c.offer_id=p_offer AND c.pilot_trigger IS NOT NULL AND b.traveler_id=p_actor) THEN
   SELECT coalesce(jsonb_agg(o),'[]'::jsonb) INTO options FROM jsonb_array_elements(options) o
    WHERE public.rab_pilot_slot_fits(p_offer,to_timestamp((o->>'start')::bigint),
      make_interval(secs=>((o->>'end')::bigint-(o->>'start')::bigint)::int),(o->>'totalMinor')::bigint,stamp);
 END IF;
 RETURN public.rab_store_rescue_signals(p_actor,p_offer,p_revision,options);
END $$;
REVOKE ALL ON FUNCTION public.rab_store_rescue_signals(uuid,uuid,int,jsonb) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.rab_publish_rescue_signals(uuid,uuid,int,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_publish_rescue_signals(uuid,uuid,int,jsonb) TO service_role;

CREATE FUNCTION public.rab_guard_pilot_replacement() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz:=public.rab_rescue_now();
BEGIN
 IF NEW.rab_supersedes IS NOT NULL AND EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=NEW.rab_supersedes AND pilot_trigger IS NOT NULL)
 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 IF NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.rab_rescue_of FOR UPDATE;
 SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id AND pilot_trigger IS NOT NULL FOR UPDATE;
 IF NOT FOUND THEN RETURN NEW; END IF;
 -- A concurrent cancellation or source revocation may have held either lock.
 PERFORM 1 FROM public.rab_source_contracts sc JOIN public.rab_rescue_routes r ON r.issuer=sc.principal
 WHERE r.booking_id=b.id AND sc.kind='coordinator' AND sc.subject=b.traveler_id AND sc.market=b.city AND b.category=ANY(sc.services)
 FOR SHARE OF sc;
 stamp:=public.rab_rescue_now();
 IF NEW.package_id IS DISTINCT FROM b.package_id OR NEW.payment_mode IS DISTINCT FROM b.payment_mode OR NOT
   public.rab_pilot_slot_fits(b.id,NEW.rab_starts_at,NEW.duration_h*interval '1 hour',NEW.reviewed_total_minor,stamp)
 THEN RAISE EXCEPTION 'rescue_changed'; END IF;
 RETURN NEW;
END $$;
-- Run before the legacy guard, which commits the winning replacement.
CREATE TRIGGER rab_check_pilot_replacement BEFORE INSERT OR UPDATE OF status,rab_accepted_version ON public.rent_buddy_bookings
 FOR EACH ROW WHEN ((NEW.rab_rescue_of IS NOT NULL OR NEW.rab_supersedes IS NOT NULL) AND NEW.status IN ('requested','scheduled','confirmed'))
 EXECUTE FUNCTION public.rab_guard_pilot_replacement();

CREATE FUNCTION public.rab_limit_pilot_cutoff() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; plan jsonb; latest timestamptz;
BEGIN
 IF NEW.pilot_trigger IS NULL THEN RETURN NEW; END IF;
 SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=NEW.offer_id;
 SELECT terms INTO plan FROM public.rab_rescue_routes WHERE booking_id=b.id;
 latest:=NEW.hard_return_at-b.duration_h*interval '1 hour'-make_interval(secs=>(plan->>'returnSeconds')::int+(plan->>'bufferSeconds')::int);
 NEW.arrival_by:=least(OLD.arrival_by,NEW.arrival_by,latest);
 NEW.cutoff:=least(OLD.cutoff,NEW.cutoff,latest-make_interval(secs=>(plan->>'outboundSeconds')::int+(plan->>'meetupSeconds')::int));
 RETURN NEW;
END $$;
CREATE TRIGGER rab_limit_pilot_cutoff BEFORE UPDATE OF arrival_by,hard_return_at,cutoff ON public.rab_late_rescues
 FOR EACH ROW EXECUTE FUNCTION public.rab_limit_pilot_cutoff();

CREATE FUNCTION public.rab_pilot_buddy_loss(buddy uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE booking uuid;
BEGIN
 FOR booking IN SELECT id FROM public.rent_buddy_bookings WHERE buddy_id=buddy AND rab_pilot_rescue_terms IS NOT NULL
   AND status IN ('confirmed','scheduled') AND started_at IS NULL ORDER BY id FOR UPDATE LOOP
   PERFORM public.rab_open_pilot_rescue(booking,'assignment_unavailable');
 END LOOP;
END $$;
CREATE FUNCTION public.rab_pilot_profile_loss() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN PERFORM public.rab_pilot_buddy_loss(NEW.id); RETURN NULL; END $$;
CREATE TRIGGER rab_pilot_profile_loss AFTER UPDATE OF status,admin_status,risk_hold,verified ON public.rent_buddy_profiles FOR EACH ROW
 WHEN ((OLD.status='active' AND OLD.admin_status='active' AND OLD.verified AND NOT OLD.risk_hold) AND
 (NEW.status IS DISTINCT FROM 'active' OR NEW.admin_status IS DISTINCT FROM 'active' OR NEW.verified IS DISTINCT FROM true OR NEW.risk_hold IS DISTINCT FROM false))
 EXECUTE FUNCTION public.rab_pilot_profile_loss();
CREATE FUNCTION public.rab_pilot_provider_loss() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE booking uuid; stamp numeric:=extract(epoch FROM public.rab_rescue_now());
BEGIN
 IF NEW.issued_at>stamp OR NEW.expires_at<=stamp THEN RETURN NULL; END IF;
 FOR booking IN SELECT b.id FROM public.rent_buddy_bookings b WHERE b.buddy_id=NEW.buddy_id AND b.rab_pilot_rescue_terms IS NOT NULL
  AND b.started_at IS NULL AND b.status IN ('confirmed','scheduled') AND NEW.source_version>b.rab_provider_version
  AND OLD.facts->>'market'=b.city AND OLD.facts->'services' ? b.category
  AND (NEW.facts->'account_ok'='false'::jsonb OR NEW.facts->'verified'='false'::jsonb OR NEW.facts->'market_open'='false'::jsonb
    OR NEW.facts->>'market'<>b.city OR NOT NEW.facts->'services' ? b.category)
  ORDER BY b.id FOR UPDATE LOOP
   PERFORM public.rab_open_pilot_rescue(booking,'assignment_unavailable');
 END LOOP;
 RETURN NULL;
END $$;
CREATE TRIGGER rab_pilot_provider_loss AFTER UPDATE ON public.rab_provider_evidence FOR EACH ROW
 WHEN (NEW.source_version>OLD.source_version AND NEW.facts IS DISTINCT FROM OLD.facts) EXECUTE FUNCTION public.rab_pilot_provider_loss();
REVOKE ALL ON FUNCTION public.rab_pilot_provider_loss() FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rab_party_evidence_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE who uuid; traveler_loss boolean:=false; buddy_loss boolean:=false; latest boolean;
BEGIN
  IF TG_TABLE_NAME='profiles' THEN
    who:=NEW.id;
    traveler_loss:=OLD.verification_level IN ('id_verified','id_selfie_verified')
      AND coalesce(NEW.verification_level::text,'') NOT IN ('id_verified','id_selfie_verified');
    buddy_loss:=traveler_loss;
  ELSIF TG_TABLE_NAME='identity_verifications' THEN
    who:=coalesce(NEW.user_id,OLD.user_id);
    IF TG_OP<>'DELETE' AND NEW.status IN ('verified','failed','expired','canceled') THEN
      SELECT NOT EXISTS(SELECT FROM public.identity_verifications i WHERE i.user_id=who
        AND i.status IN ('verified','failed','expired','canceled') AND i.created_at>NEW.created_at) INTO latest;
      traveler_loss:=latest AND (NEW.status IN ('failed','expired','canceled') OR NEW.is_over_18 IS FALSE OR NEW.provider_mode='test');
      buddy_loss:=traveler_loss;
    END IF;
  ELSE
    who:=coalesce(NEW.user_id,OLD.user_id);
    IF TG_OP<>'DELETE' AND NEW.lifted_at IS NULL AND (NEW.expires_at IS NULL OR NEW.expires_at>now()) THEN
      traveler_loss:=NEW.restriction_type='private_plan_access';
      buddy_loss:=NEW.restriction_type='hosting';
    END IF;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(who::text,4028));
  INSERT INTO public.rab_party_epochs(user_id,revision)
    SELECT who,1 WHERE EXISTS(SELECT FROM public.profiles WHERE id=who)
    ON CONFLICT(user_id) DO UPDATE SET revision=public.rab_party_epochs.revision+1;
  IF traveler_loss OR buddy_loss THEN
    UPDATE public.rent_buddy_bookings b SET rab_quote_retired=true,rab_accepted_version=NULL
      FROM public.rent_buddy_profiles p WHERE p.id=b.buddy_id AND b.rab_quote_version IS NOT NULL
      AND b.status='requested' AND NOT b.rab_quote_retired
      AND ((traveler_loss AND b.traveler_id=who) OR (buddy_loss AND p.user_id=who));
  END IF;
  IF buddy_loss THEN
    PERFORM public.rab_pilot_buddy_loss(p.id) FROM public.rent_buddy_profiles p WHERE p.user_id=who;
  END IF;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.rab_guard_late_rescue() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; c public.rab_late_rescues; stamp timestamptz;
BEGIN
  IF NEW.rab_quote_version IS NULL AND NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND (NEW.rab_rescue_of,NEW.rab_rescue_revision) IS DISTINCT FROM
    (OLD.rab_rescue_of,OLD.rab_rescue_revision) THEN RAISE EXCEPTION 'immutable_appointment_terms'; END IF;
  IF TG_OP='UPDATE' AND NEW.status IS DISTINCT FROM OLD.status AND OLD.status IN ('scheduled','confirmed') AND NEW.status NOT IN ('disputed') AND
     EXISTS(SELECT FROM public.rab_late_rescues WHERE offer_id=OLD.id AND outcome='waiting' AND NOT withdrawn) THEN
    -- Only the rescue transaction can end the delayed assignment. Service was
    -- never verified, and a one-sided start cannot attest to a meetup.
    RAISE EXCEPTION 'rescue_review_required';
  END IF;
  IF TG_OP='INSERT' AND NEW.rab_supersedes IS NOT NULL AND EXISTS(
    SELECT FROM public.rent_buddy_bookings WHERE id=NEW.rab_supersedes AND rab_rescue_of IS NOT NULL AND confirmed_at IS NULL)
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF TG_OP='UPDATE' AND OLD.status='requested' AND NEW.status IN ('scheduled','confirmed') AND
    NEW.rab_supersedes IS NOT NULL AND EXISTS(SELECT FROM public.rab_late_rescues previous JOIN public.rent_buddy_bookings q ON q.id=previous.offer_id
      WHERE q.rab_request_id=NEW.rab_request_id AND previous.withdrawn AND (previous.arrival_by IS NOT NULL OR previous.outcome='closed' OR previous.outcome='waiting' AND previous.cutoff<=public.rab_rescue_now()))
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF NEW.rab_rescue_of IS NULL THEN RETURN NEW; END IF;
  IF TG_OP='UPDATE' AND NOT (OLD.status='requested' AND
    (NEW.status IN ('scheduled','confirmed') OR NEW.rab_accepted_version IS DISTINCT FROM OLD.rab_accepted_version AND NEW.rab_accepted_version IS NOT NULL))
    THEN RETURN NEW; END IF;
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=NEW.rab_rescue_of AND traveler_id=NEW.traveler_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  SELECT * INTO c FROM public.rab_late_rescues WHERE offer_id=b.id FOR UPDATE;
  stamp:=public.rab_rescue_now();
  IF NOT FOUND OR c.outcome<>'waiting' OR c.revision IS DISTINCT FROM NEW.rab_rescue_revision OR
    c.generation<>b.rab_generation OR b.started_at IS NOT NULL OR (b.status NOT IN ('scheduled','confirmed') AND NOT(c.withdrawn AND b.status IN ('cancelled','cancelled_by_buddy'))) OR
    NEW.expires_at<=stamp OR (stamp<b.rab_starts_at AND c.arrival_by IS NULL) OR stamp>=c.cutoff OR NEW.rab_starts_at<=stamp OR NEW.rab_starts_at>coalesce(c.arrival_by,c.cutoff) OR
    NEW.rab_starts_at+NEW.duration_h*interval '1 hour'>c.hard_return_at OR
    (c.arrival_by IS NOT NULL AND ((c.pilot_trigger IS NULL AND NOT public.rab_prestart_cash_terms(NEW)) OR NOT EXISTS(
      SELECT FROM public.rab_rescue_responses response WHERE response.offer=b.id AND response.revision=c.revision AND response.responded AND public.rab_signal_current(response,b.traveler_id,stamp)
      AND response.buddy=NEW.buddy_id AND response.digest=NEW.rab_terms_digest AND response.starts=NEW.rab_starts_at
      AND response.source_version=NEW.rab_source_version AND response.provider_version=NEW.rab_provider_version
      AND response.price=NEW.reviewed_total_minor AND response.expires>stamp))) OR
    NEW.duration_h>b.duration_h OR NEW.rab_terms_digest IS NULL OR NEW.rab_quote_version IS NULL OR
    NEW.rab_supersedes IS NOT NULL OR
    (NEW.trip_id,NEW.country_code,NEW.group_size,NEW.city,NEW.category,NEW.rab_meeting_label,NEW.rab_zone)
    IS DISTINCT FROM (b.trip_id,b.country_code,b.group_size,b.city,b.category,b.rab_meeting_label,b.rab_zone)
    OR NOT EXISTS(SELECT FROM public.rab_inventory_batches orig JOIN public.rab_inventory_batches alt
      ON alt.viewer_id=orig.viewer_id WHERE orig.viewer_id=b.traveler_id AND orig.terms_digest=b.rab_terms_digest
      AND alt.terms_digest=NEW.rab_terms_digest AND orig.terms-'start'-'end'=alt.terms-'start'-'end')
    OR EXISTS(SELECT FROM public.rent_buddy_bookings q JOIN public.rab_action_receipts r ON r.booking_id=q.id
      WHERE q.rab_request_id=b.rab_request_id AND q.id<>NEW.id AND r.action='confirm' AND r.buddy_id=NEW.buddy_id)
    THEN RAISE EXCEPTION 'rescue_changed'; END IF;
  IF TG_OP='INSERT' THEN
    NEW.expires_at:=least(NEW.expires_at,NEW.rab_starts_at,to_timestamp(NEW.rab_proof_expires));
    NEW.rab_request_id:=b.rab_request_id; NEW.rab_generation:=b.rab_generation+1;
    NEW.rab_quote_version:=public.rab_next_quote_version(b.rab_request_id,NEW.buddy_id);
  ELSIF EXISTS (SELECT FROM public.rent_buddy_bookings newer
      WHERE newer.rab_request_id=NEW.rab_request_id AND newer.buddy_id=NEW.buddy_id
        AND newer.rab_quote_version>NEW.rab_quote_version) THEN
    RAISE EXCEPTION 'rescue_changed';
  ELSIF NEW.status IN ('scheduled','confirmed') THEN
    PERFORM public.rab_end_unserved(b,'replaced',NEW.id,'replacement_confirmed');
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.rab_open_pilot_rescue(uuid,text),public.rab_pilot_cancellation(),public.rab_pilot_buddy_loss(uuid),
 public.rab_guard_pilot_replacement(),public.rab_pilot_profile_loss(),public.rab_limit_pilot_cutoff(),
 public.rab_report_legacy_delay(uuid,uuid,int,int,timestamptz) FROM PUBLIC,anon,authenticated,service_role;
REVOKE ALL ON FUNCTION public.rab_publish_rescue_route(uuid,uuid,jsonb),public.rab_assignment_unavailable(uuid,uuid,int),
 public.rab_elect_replacement(uuid,uuid,int,int),public.rab_report_delay(uuid,uuid,int,int,timestamptz),public.rab_late_rescue_view(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_publish_rescue_route(uuid,uuid,jsonb),public.rab_assignment_unavailable(uuid,uuid,int),
 public.rab_elect_replacement(uuid,uuid,int,int),public.rab_report_delay(uuid,uuid,int,int,timestamptz),public.rab_late_rescue_view(uuid,uuid) TO service_role;
COMMIT;
