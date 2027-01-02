BEGIN;
INSERT INTO public.feature_flags(flag,enabled,description) VALUES
  ('rent_buddy_exact_appointments_required',false,'Require reviewed appointment evidence for new fixed ordinary RAB bookings across all entry routes')
  ON CONFLICT(flag) DO NOTHING;

ALTER TABLE public.rent_buddy_bookings
  ADD COLUMN rab_open_key text CHECK(length(rab_open_key) BETWEEN 1 AND 128),
  ADD COLUMN rab_open_digest text,
  ADD COLUMN rab_request_id uuid REFERENCES public.rent_buddy_bookings(id),
  ADD COLUMN rab_supersedes uuid UNIQUE REFERENCES public.rent_buddy_bookings(id),
  ADD COLUMN rab_expected_quote integer,
  ADD COLUMN rab_expected_generation integer,
  ADD COLUMN rab_quote_version integer CHECK (rab_quote_version > 0),
  ADD COLUMN rab_accepted_version integer,
  ADD COLUMN rab_generation integer NOT NULL DEFAULT 0,
  ADD COLUMN rab_meeting_label text,
  ADD COLUMN rab_zone text,
  ADD COLUMN rab_starts_at timestamptz,
  ADD COLUMN rab_terms_digest text,
  ADD COLUMN rab_source_version bigint,
  ADD COLUMN rab_provider_version bigint,
  ADD COLUMN rab_proof_expires bigint,
  ADD COLUMN rab_party_fence jsonb,
  ADD COLUMN rab_quote_retired boolean NOT NULL DEFAULT false,
  ADD COLUMN rab_buffer_before_s integer NOT NULL DEFAULT 0 CHECK (rab_buffer_before_s >= 0),
  ADD COLUMN rab_buffer_after_s integer NOT NULL DEFAULT 0 CHECK (rab_buffer_after_s >= 0);
CREATE UNIQUE INDEX rab_open_key_once ON public.rent_buddy_bookings(traveler_id,rab_open_key) WHERE rab_open_key IS NOT NULL;
-- Historical assignments retain their actual recorded interval. New policies
-- are point-in-time inputs when an assignment is scheduled.
ALTER TABLE public.rent_buddy_profiles
  ADD COLUMN rab_turnover_version bigint CHECK(rab_turnover_version>0),
  ADD COLUMN rab_setup_seconds integer NOT NULL DEFAULT 0 CHECK (rab_setup_seconds >= 0),
  ADD COLUMN rab_turnover_seconds integer CHECK (rab_turnover_seconds >= 0);

CREATE FUNCTION public.rab_set_turnover(p_buddy uuid,p_version bigint,p_before integer,p_after integer)
RETURNS void LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE p public.rent_buddy_profiles;
BEGIN
  IF p_version IS NULL OR p_version<=0 OR p_before IS NULL OR p_before<0 OR p_after IS NULL OR p_after<0
    THEN RAISE EXCEPTION 'invalid_turnover'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_buddy::text,4023));
  SELECT * INTO STRICT p FROM public.rent_buddy_profiles WHERE id=p_buddy FOR UPDATE;
  IF p.rab_turnover_version>=p_version THEN
    IF (p.rab_turnover_version,p.rab_setup_seconds,p.rab_turnover_seconds) IS NOT DISTINCT FROM (p_version,p_before,p_after)
      THEN RETURN; END IF;
    RAISE EXCEPTION 'inventory_revision_conflict';
  END IF;
  UPDATE public.rent_buddy_profiles SET rab_turnover_version=p_version,rab_setup_seconds=p_before,rab_turnover_seconds=p_after
    WHERE id=p_buddy;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_set_turnover(uuid,bigint,integer,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_set_turnover(uuid,bigint,integer,integer) TO service_role;

CREATE TABLE public.rab_action_receipts (
  actor_id uuid NOT NULL, action_key text NOT NULL CHECK (length(action_key) BETWEEN 1 AND 160),
  booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id) ON DELETE CASCADE,
  buddy_id uuid NOT NULL, quote_version integer NOT NULL, generation integer NOT NULL,
  action text NOT NULL CHECK (action IN ('accept','withdraw','confirm','release')),
  receipt jsonb NOT NULL, PRIMARY KEY(actor_id,action_key)
);
ALTER TABLE public.rab_action_receipts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_action_receipts FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT ON public.rab_action_receipts TO service_role;
CREATE INDEX rab_receipts_booking ON public.rab_action_receipts(booking_id,buddy_id,action);

CREATE TABLE public.rab_appointment_notices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),offer_id uuid NOT NULL REFERENCES public.rent_buddy_bookings(id),
  quote_version integer NOT NULL,generation integer NOT NULL,action text NOT NULL,recipient uuid NOT NULL,
  lease uuid,available_at timestamptz NOT NULL DEFAULT now(),processed_at timestamptz,
  UNIQUE(offer_id,quote_version,generation,action,recipient)
);
ALTER TABLE public.rab_appointment_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_appointment_notices FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.rab_appointment_notices TO service_role;
CREATE FUNCTION public.rab_claim_appointment_notices(p_offer uuid) RETURNS TABLE(
  id uuid,offer_id uuid,action text,recipient uuid,lease uuid,current boolean)
LANGUAGE sql SET search_path=pg_catalog,public AS $$
  WITH pending AS (
    SELECT n.id FROM public.rab_appointment_notices n WHERE n.processed_at IS NULL AND n.available_at<=now()
      AND (p_offer IS NULL OR n.offer_id=p_offer) ORDER BY n.available_at,n.id LIMIT 50 FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.rab_appointment_notices n SET lease=gen_random_uuid(),available_at=now()+interval '2 minutes'
    FROM pending WHERE pending.id=n.id RETURNING n.*
  )
  SELECT n.id,n.offer_id,n.action,n.recipient,n.lease,
    CASE n.action WHEN 'accept' THEN b.status='requested' AND b.rab_accepted_version=n.quote_version AND NOT b.rab_quote_retired
      WHEN 'confirm' THEN b.status IN ('scheduled','confirmed') AND b.rab_generation=n.generation
      WHEN 'release' THEN b.status='cancelled_by_buddy' ELSE b.status='declined' END
      AND NOT EXISTS(SELECT FROM public.rent_buddy_bookings newer WHERE newer.rab_supersedes=b.id)
  FROM claimed n JOIN public.rent_buddy_bookings b ON b.id=n.offer_id;
$$;
REVOKE ALL ON FUNCTION public.rab_claim_appointment_notices(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_claim_appointment_notices(uuid) TO service_role;

CREATE FUNCTION public.rab_apply_quote_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE prior public.rent_buddy_bookings;
BEGIN
  IF (NEW.rab_quote_version IS NOT NULL OR (TG_OP='UPDATE' AND OLD.rab_quote_version IS NOT NULL))
    AND current_user IN ('anon','authenticated') THEN RAISE EXCEPTION 'server_booking_required'; END IF;
  IF TG_OP='INSERT' THEN
    -- Cut over older clients only when the fixed-appointment integration is ready.
    IF NEW.rab_quote_version IS NULL AND NEW.start_time IS NOT NULL AND NEW.category<>'layover' AND
       EXISTS(SELECT FROM public.feature_flags WHERE flag='rent_buddy_exact_appointments_required' AND enabled)
      THEN RAISE EXCEPTION 'appointment_review_required'; END IF;
    IF NEW.rab_quote_version IS NOT NULL AND
       (NEW.rab_quote_version<>1 OR NEW.rab_generation<>0 OR NEW.rab_accepted_version IS NOT NULL
        OR NEW.reviewed_total_minor IS NULL OR NEW.status<>'requested' OR NEW.start_time IS NULL
        OR NEW.rab_starts_at IS NULL OR NEW.rab_zone IS NULL OR nullif(btrim(NEW.rab_meeting_label),'') IS NULL
        OR NEW.rab_starts_at AT TIME ZONE NEW.rab_zone <> NEW.booking_date+NEW.start_time) THEN
      RAISE EXCEPTION 'invalid_appointment_quote';
    END IF;
    IF NEW.rab_quote_version IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock_shared(4025,1);
      PERFORM public.rab_assert_party_fence(NEW.traveler_id,NEW.buddy_id,NEW.rab_party_fence);
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.buddy_id::text,4023));
      PERFORM pg_advisory_xact_lock(hashtextextended(NEW.traveler_id::text || NEW.rab_terms_digest,4024));
      PERFORM 1 FROM public.rent_buddy_profiles WHERE id=NEW.buddy_id FOR SHARE;
      IF NEW.package_id IS NOT NULL THEN PERFORM 1 FROM public.rent_buddy_packages WHERE id=NEW.package_id FOR SHARE; END IF;
      PERFORM 1 FROM public.rab_provider_evidence WHERE buddy_id=NEW.buddy_id AND source_version=NEW.rab_provider_version FOR SHARE;
      IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
      IF NEW.rab_proof_expires IS NULL OR NEW.rab_proof_expires<=extract(epoch FROM clock_timestamp()) THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
      PERFORM 1 FROM public.rab_inventory_batches s WHERE s.viewer_id=NEW.traveler_id AND s.terms_digest=NEW.rab_terms_digest
        AND s.source_version=NEW.rab_source_version AND s.issued_at<=extract(epoch FROM clock_timestamp())
        AND s.expires_at>extract(epoch FROM clock_timestamp()) FOR SHARE;
      IF NOT FOUND OR NOT EXISTS(SELECT FROM jsonb_array_elements(public.rab_read_inventory(NEW.traveler_id,NEW.rab_terms_digest)->'candidates') c WHERE c->>'id'=NEW.buddy_id::text) THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    END IF;
    IF NEW.rab_quote_version IS NOT NULL THEN
      NEW.rab_request_id := NEW.id;
      IF NEW.rab_supersedes IS NOT NULL THEN
        SELECT * INTO STRICT prior FROM public.rent_buddy_bookings WHERE id=NEW.rab_supersedes FOR UPDATE;
        IF prior.rab_request_id IS NULL OR prior.status NOT IN ('requested','declined','cancelled_by_buddy','expired')
          OR prior.rab_starts_at<=clock_timestamp()
          OR (prior.rab_quote_version,prior.rab_generation) IS DISTINCT FROM (NEW.rab_expected_quote,NEW.rab_expected_generation)
          OR (NEW.traveler_id,NEW.rab_terms_digest,NEW.rab_starts_at,NEW.rab_zone,NEW.rab_meeting_label,
              NEW.duration_h,NEW.group_size,NEW.city,NEW.category,NEW.trip_id,NEW.country_code)
            IS DISTINCT FROM (prior.traveler_id,prior.rab_terms_digest,prior.rab_starts_at,prior.rab_zone,prior.rab_meeting_label,
              prior.duration_h,prior.group_size,prior.city,prior.category,prior.trip_id,prior.country_code)
          OR EXISTS (SELECT FROM public.rent_buddy_bookings q JOIN public.rab_action_receipts a
             ON a.booking_id=q.id WHERE q.rab_request_id=prior.rab_request_id AND a.action='confirm' AND a.buddy_id=NEW.buddy_id)
          THEN RAISE EXCEPTION 'cannot_reissue_quote'; END IF;
        NEW.rab_request_id := prior.rab_request_id;
        NEW.rab_quote_version := prior.rab_quote_version+1;
        NEW.rab_generation := prior.rab_generation;
        IF prior.status='requested' THEN
          UPDATE public.rent_buddy_bookings SET status='declined',rab_quote_retired=true,rab_accepted_version=NULL WHERE id=prior.id;
        END IF;
      END IF;
    ELSIF NEW.rab_supersedes IS NOT NULL OR NEW.rab_request_id IS NOT NULL THEN
      RAISE EXCEPTION 'invalid_appointment_quote';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.rab_quote_version IS NULL THEN
    IF NEW.rab_quote_version IS NOT NULL THEN RAISE EXCEPTION 'legacy_quote_not_reviewed'; END IF;
    RETURN NEW;
  END IF;
  IF (NEW.rab_open_key,NEW.rab_open_digest,NEW.rab_request_id,NEW.rab_supersedes,NEW.rab_expected_quote,NEW.rab_expected_generation) IS DISTINCT FROM
    (OLD.rab_open_key,OLD.rab_open_digest,OLD.rab_request_id,OLD.rab_supersedes,OLD.rab_expected_quote,OLD.rab_expected_generation) OR NEW.rab_quote_version IS NULL OR
    (NEW.traveler_id,NEW.booking_date,NEW.start_time,NEW.duration_h,NEW.group_size,NEW.city,NEW.category,
     NEW.rab_meeting_label,NEW.rab_zone,NEW.rab_starts_at,NEW.rab_terms_digest) IS DISTINCT FROM
    (OLD.traveler_id,OLD.booking_date,OLD.start_time,OLD.duration_h,OLD.group_size,OLD.city,OLD.category,
     OLD.rab_meeting_label,OLD.rab_zone,OLD.rab_starts_at,OLD.rab_terms_digest) THEN
    RAISE EXCEPTION 'immutable_appointment_terms';
  END IF;
  IF (NEW.buddy_id,NEW.package_id,NEW.total_usd,NEW.reviewed_total_minor,NEW.trip_id,NEW.country_code,
      NEW.payment_mode,NEW.expires_at) IS DISTINCT FROM
     (OLD.buddy_id,OLD.package_id,OLD.total_usd,OLD.reviewed_total_minor,OLD.trip_id,OLD.country_code,
      OLD.payment_mode,OLD.expires_at) THEN RAISE EXCEPTION 'immutable_appointment_terms'; END IF;
  IF NEW.rab_quote_version<>OLD.rab_quote_version THEN
    NEW.rab_quote_version := OLD.rab_quote_version+1;
    NEW.rab_accepted_version := NULL;
  END IF;
  IF OLD.status NOT IN ('scheduled','confirmed','in_progress') AND NEW.status IN ('scheduled','confirmed','in_progress') THEN
    IF NEW.rab_accepted_version IS DISTINCT FROM NEW.rab_quote_version OR NOT EXISTS (
      SELECT FROM public.rab_action_receipts r WHERE r.booking_id=NEW.id AND r.buddy_id=NEW.buddy_id
      AND r.actor_id=NEW.traveler_id AND r.action='confirm' AND r.quote_version=NEW.rab_quote_version
      AND r.generation=OLD.rab_generation) THEN RAISE EXCEPTION 'traveler_consent_required'; END IF;
  END IF;
  IF OLD.status IN ('scheduled','confirmed') AND NEW.status='cancelled_by_buddy' AND NOT EXISTS(
    SELECT FROM public.rab_action_receipts r WHERE r.booking_id=OLD.id AND r.buddy_id=OLD.buddy_id
    AND r.generation=OLD.rab_generation AND r.action='release'
  ) THEN RAISE EXCEPTION 'appointment_action_required'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_apply_quote_guard() FROM PUBLIC;
CREATE TRIGGER rab_apply_quote_guard BEFORE INSERT OR UPDATE ON public.rent_buddy_bookings
FOR EACH ROW EXECUTE FUNCTION public.rab_apply_quote_guard();

-- Catalog publication is rare. Order it against the three positive booking
-- decisions before either writer locks an offer. Ordinary searches stay read-only.
CREATE FUNCTION public.rab_lock_criteria_update() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN PERFORM pg_advisory_xact_lock(4025,1); RETURN NULL; END;
$$;
CREATE TRIGGER rab_lock_criteria_update BEFORE UPDATE OR DELETE ON public.rab_criteria_catalog
  FOR EACH STATEMENT EXECUTE FUNCTION public.rab_lock_criteria_update();
CREATE FUNCTION public.rab_retire_criterion() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF OLD.active AND (TG_OP='DELETE' OR NOT NEW.active OR NEW.key<>OLD.key) THEN
    UPDATE public.rent_buddy_bookings b SET rab_quote_retired=true,rab_accepted_version=NULL
    FROM public.rab_inventory_batches s WHERE b.traveler_id=s.viewer_id AND b.rab_terms_digest=s.terms_digest
      AND b.status='requested' AND NOT b.rab_quote_retired
      AND (s.terms->'required' ? OLD.key OR s.terms->'preferred' ? OLD.key);
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_lock_criteria_update(),public.rab_retire_criterion() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER rab_retire_criterion AFTER UPDATE OR DELETE ON public.rab_criteria_catalog
  FOR EACH ROW EXECUTE FUNCTION public.rab_retire_criterion();

-- A definitive revocation is durable even if the next snapshot restores eligibility.
CREATE FUNCTION public.rab_retire_inventory_offers() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.rent_buddy_bookings b SET rab_quote_retired=true,rab_accepted_version=NULL
    FROM jsonb_array_elements(NEW.candidates) c
    WHERE b.traveler_id=NEW.viewer_id AND b.rab_terms_digest=NEW.terms_digest AND
      b.buddy_id=(c->>'id')::uuid AND b.status='requested' AND NOT b.rab_quote_retired AND (
        (c->>'quote_minor')::bigint <> b.reviewed_total_minor OR c->>'currency' <> 'USD' OR
        c->>'place_label' <> b.rab_meeting_label OR c->>'time_zone' <> b.rab_zone OR
        c->>'market' <> NEW.terms->>'market' OR NOT (c->'services' ? b.category) OR
        NOT ((c->>'market_open')::boolean AND (c->>'account_ok')::boolean AND
          (c->>'verified')::boolean AND (c->>'pair_ok')::boolean) OR
        EXISTS(SELECT FROM (VALUES ('car'),('motorbike')) modes(mode),
          (VALUES ('global_transport'),('appointment_transport')) scopes(scope)
          WHERE NEW.terms->'required' ? ('transport:'||mode) AND
          ((jsonb_typeof(c->scope->'clearances')='array' AND NOT (c->scope->'clearances' ? mode)) OR
           (c->scope->'seats'->>mode)::integer<(NEW.terms->>'party')::integer))
      );
  RETURN NULL;
END;
$$;
CREATE TRIGGER rab_inventory_retires_offers AFTER UPDATE ON public.rab_inventory_batches
FOR EACH ROW EXECUTE FUNCTION public.rab_retire_inventory_offers();

CREATE FUNCTION public.rab_retire_provider_offers() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.rent_buddy_bookings b SET rab_quote_retired=true,rab_accepted_version=NULL
    FROM public.rab_inventory_batches s WHERE b.buddy_id=NEW.buddy_id AND b.status='requested'
    AND b.rab_terms_digest=s.terms_digest AND b.traveler_id=s.viewer_id AND NOT b.rab_quote_retired AND (
      (NEW.facts->>'account_ok')::boolean IS FALSE OR (NEW.facts->>'verified')::boolean IS FALSE OR
      (NEW.facts->>'market_open')::boolean IS FALSE OR NEW.facts->>'market' <> s.terms->>'market' OR NOT (NEW.facts->'services' ? b.category) OR
      EXISTS(SELECT FROM (VALUES ('car'),('motorbike')) modes(mode) WHERE s.terms->'required' ? ('transport:'||mode) AND
        ((jsonb_typeof(NEW.facts->'transport'->'clearances')='array' AND NOT (NEW.facts->'transport'->'clearances' ? mode)) OR
         (NEW.facts->'transport'->'seats'->>mode)::integer<(s.terms->>'party')::integer)));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_retire_provider_offers() FROM PUBLIC;
CREATE TRIGGER rab_provider_retires_offers AFTER UPDATE ON public.rab_provider_evidence
FOR EACH ROW EXECUTE FUNCTION public.rab_retire_provider_offers();
CREATE FUNCTION public.rab_retire_catalog_offers() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  IF TG_TABLE_NAME='rent_buddy_profiles' THEN
    UPDATE public.rent_buddy_bookings SET rab_quote_retired=true,rab_accepted_version=NULL
    WHERE buddy_id=NEW.id AND rab_quote_version IS NOT NULL AND status='requested' AND NOT rab_quote_retired
      AND (NOT NEW.verified OR NEW.status<>'active' OR NEW.admin_status<>'active' OR NEW.risk_hold
           OR (package_id IS NULL AND NEW.hourly_rate_usd IS DISTINCT FROM OLD.hourly_rate_usd));
  ELSE
    UPDATE public.rent_buddy_bookings SET rab_quote_retired=true,rab_accepted_version=NULL
    WHERE package_id=OLD.id AND rab_quote_version IS NOT NULL AND status='requested' AND NOT rab_quote_retired;
  END IF;
  RETURN NULL;
END;
$$;
ALTER FUNCTION public.rab_retire_catalog_offers() SECURITY DEFINER;
CREATE TRIGGER rab_profile_retires_offers AFTER UPDATE OF hourly_rate_usd,verified,status,admin_status,risk_hold ON public.rent_buddy_profiles
FOR EACH ROW EXECUTE FUNCTION public.rab_retire_catalog_offers();
CREATE TRIGGER rab_package_retires_offers AFTER UPDATE ON public.rent_buddy_packages
FOR EACH ROW WHEN ((NEW.price_usd,NEW.category,NEW.duration_h,NEW.max_group,NEW.is_active,NEW.admin_review_status,NEW.buddy_id)
 IS DISTINCT FROM (OLD.price_usd,OLD.category,OLD.duration_h,OLD.max_group,OLD.is_active,OLD.admin_review_status,OLD.buddy_id))
EXECUTE FUNCTION public.rab_retire_catalog_offers();
CREATE FUNCTION public.rab_retire_blocked_offers() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  UPDATE public.rent_buddy_bookings b SET rab_quote_retired=true,rab_accepted_version=NULL
    FROM public.rent_buddy_profiles p WHERE p.id=b.buddy_id AND b.status='requested' AND b.rab_quote_version IS NOT NULL AND
    ((NEW.blocker_id=b.traveler_id AND NEW.blocked_id=p.user_id) OR (NEW.blocked_id=b.traveler_id AND NEW.blocker_id=p.user_id));
  RETURN NULL;
END;
$$;
-- Block owners can insert under RLS. The trigger only retires affected offers.
ALTER FUNCTION public.rab_retire_blocked_offers() SECURITY DEFINER;
REVOKE ALL ON FUNCTION public.rab_retire_blocked_offers(),public.rab_retire_catalog_offers(),public.rab_retire_inventory_offers() FROM PUBLIC;
CREATE TRIGGER rab_block_retires_offers AFTER INSERT ON public.blocks FOR EACH ROW EXECUTE FUNCTION public.rab_retire_blocked_offers();

CREATE OR REPLACE FUNCTION public.rab_lock_active_schedule() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.buddy_id::text,4023));
  IF TG_OP='INSERT' OR OLD.status NOT IN ('scheduled','confirmed','in_progress') THEN
    SELECT rab_setup_seconds,coalesce(rab_turnover_seconds, greatest(0,coalesce(buffer_minutes,0))*60)
      INTO STRICT NEW.rab_buffer_before_s,NEW.rab_buffer_after_s FROM public.rent_buddy_profiles
      WHERE id=NEW.buddy_id FOR SHARE;
  ELSE
    NEW.rab_buffer_before_s := OLD.rab_buffer_before_s;
    NEW.rab_buffer_after_s := OLD.rab_buffer_after_s;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER rab_lock_active_schedule ON public.rent_buddy_bookings;
CREATE TRIGGER rab_lock_active_schedule BEFORE INSERT OR UPDATE ON public.rent_buddy_bookings
FOR EACH ROW WHEN (NEW.status IN ('scheduled','confirmed','in_progress'))
EXECUTE FUNCTION public.rab_lock_active_schedule();

ALTER TABLE public.rent_buddy_bookings DROP CONSTRAINT rab_active_booking_no_overlap;
ALTER TABLE public.rent_buddy_bookings ADD CONSTRAINT rab_active_booking_no_overlap EXCLUDE USING gist (
  buddy_id WITH =, tsrange(
    booking_date+coalesce(start_time,time '00:00')-rab_buffer_before_s*interval '1 second',
    booking_date+coalesce(start_time,time '00:00')+
    (CASE WHEN start_time IS NULL THEN greatest(duration_h,24) ELSE duration_h END)*interval '1 hour'
      + rab_buffer_after_s*interval '1 second','[)') WITH &&
) WHERE (rab_starts_at IS NULL AND status IN ('scheduled','confirmed','in_progress'));
ALTER TABLE public.rent_buddy_bookings ADD CONSTRAINT rab_mixed_booking_no_overlap EXCLUDE USING gist (
  buddy_id WITH =, ((rab_starts_at IS NULL)::integer) WITH <>, tsrange(
    booking_date+coalesce(start_time,time '00:00')-rab_buffer_before_s*interval '1 second',
    booking_date+coalesce(start_time,time '00:00')+
    (CASE WHEN start_time IS NULL THEN greatest(duration_h,24) ELSE duration_h END)*interval '1 hour'
      + rab_buffer_after_s*interval '1 second','[)') WITH &&
) WHERE (status IN ('scheduled','confirmed','in_progress'));
-- Also compare absolute instants across zone changes and DST folds.
ALTER TABLE public.rent_buddy_bookings ADD CONSTRAINT rab_exact_booking_no_overlap EXCLUDE USING gist (
  buddy_id WITH =, tsrange(
    (rab_starts_at AT TIME ZONE 'UTC')-rab_buffer_before_s*interval '1 second',
    (rab_starts_at AT TIME ZONE 'UTC')+duration_h*interval '1 hour'+rab_buffer_after_s*interval '1 second','[)') WITH &&
) WHERE (rab_starts_at IS NOT NULL AND status IN ('scheduled','confirmed','in_progress'));

-- Bind retries to their original result, including after a later release or revocation.
CREATE FUNCTION public.rab_replay_quote_action(p_actor uuid,p_booking uuid,p_buddy uuid,p_quote integer,
  p_generation integer,p_action text,p_key text) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE past public.rab_action_receipts;
BEGIN
  IF p_actor IS NULL OR p_key IS NULL OR length(p_key) NOT BETWEEN 1 AND 160 OR p_action IS NULL OR
    p_action NOT IN ('accept','withdraw','confirm','release') THEN RAISE EXCEPTION 'invalid_appointment_command'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_actor::text || p_key,4025));
  SELECT * INTO past FROM public.rab_action_receipts WHERE actor_id=p_actor AND action_key=p_key;
  IF FOUND THEN
    IF (past.booking_id,past.buddy_id,past.quote_version,past.generation,past.action) IS DISTINCT FROM
       (p_booking,p_buddy,p_quote,p_generation,p_action) THEN RAISE EXCEPTION 'action_key_conflict'; END IF;
  ELSE
    SELECT * INTO past FROM public.rab_action_receipts WHERE actor_id=p_actor AND booking_id=p_booking
      AND buddy_id=p_buddy AND quote_version=p_quote AND generation=p_generation AND action=p_action LIMIT 1;
    IF NOT FOUND THEN RETURN NULL; END IF;
    INSERT INTO public.rab_action_receipts VALUES(p_actor,p_key,p_booking,p_buddy,p_quote,p_generation,p_action,past.receipt);
  END IF;
  RETURN jsonb_build_object('receipt',past.receipt,'replayed',true);
END;
$$;
REVOKE ALL ON FUNCTION public.rab_replay_quote_action(uuid,uuid,uuid,integer,integer,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_replay_quote_action(uuid,uuid,uuid,integer,integer,text,text) TO service_role;

CREATE FUNCTION public.rab_quote_action(p_actor uuid,p_booking uuid,p_buddy uuid,p_quote integer,
  p_generation integer,p_action text,p_key text,p_version bigint DEFAULT NULL,p_valid_until bigint DEFAULT NULL,p_provider bigint DEFAULT NULL,p_party jsonb DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; profile public.rent_buddy_profiles; pkg public.rent_buddy_packages;
  past public.rab_action_receipts; result jsonb; current_price numeric; latest bigint; now_s bigint;
BEGIN
  result:=public.rab_replay_quote_action(p_actor,p_booking,p_buddy,p_quote,p_generation,p_action,p_key);
  IF result IS NOT NULL THEN RETURN result; END IF;
  -- Fact writers retire open offers. Acquire their locks before the offer row
  -- so a revocation and a confirmation serialize without waiting on each other.
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking;
  IF p_action IN ('accept','confirm') THEN
    PERFORM pg_advisory_xact_lock_shared(4025,1);
    PERFORM public.rab_assert_party_fence(b.traveler_id,b.buddy_id,p_party);
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(b.buddy_id::text,4023));
  PERFORM pg_advisory_xact_lock(hashtextextended(b.traveler_id::text || b.rab_terms_digest,4024));
  SELECT * INTO STRICT profile FROM public.rent_buddy_profiles WHERE id=b.buddy_id FOR SHARE;
  IF b.package_id IS NOT NULL THEN PERFORM 1 FROM public.rent_buddy_packages WHERE id=b.package_id FOR SHARE; END IF;
  SELECT * INTO STRICT b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  IF (p_action='confirm' AND b.traveler_id<>p_actor) OR (p_action<>'confirm' AND profile.user_id<>p_actor) THEN
    RAISE EXCEPTION 'booking_party_required';
  END IF;
  SELECT * INTO past FROM public.rab_action_receipts WHERE actor_id=p_actor AND booking_id=p_booking AND buddy_id=p_buddy
    AND quote_version=p_quote AND generation=p_generation AND action=p_action LIMIT 1;
  IF FOUND THEN
    INSERT INTO public.rab_action_receipts VALUES(p_actor,p_key,p_booking,p_buddy,p_quote,p_generation,p_action,past.receipt);
    RETURN jsonb_build_object('receipt',past.receipt,'replayed',true);
  END IF;
  IF b.rab_quote_version IS NULL OR (b.buddy_id,b.rab_quote_version,b.rab_generation)
    IS DISTINCT FROM (p_buddy,p_quote,p_generation) THEN RAISE EXCEPTION 'stale_appointment_quote'; END IF;
  IF p_action='release' THEN
    IF b.status NOT IN ('scheduled','confirmed') OR clock_timestamp()>=b.rab_starts_at THEN RAISE EXCEPTION 'cannot_release_assignment'; END IF;
  ELSE
    IF b.status<>'requested' OR b.rab_quote_retired OR b.expires_at IS NULL OR b.expires_at<=clock_timestamp() OR extract(epoch FROM b.rab_starts_at)<floor(extract(epoch FROM clock_timestamp())) THEN RAISE EXCEPTION 'stale_appointment_quote'; END IF;
  END IF;
  IF p_action IN ('accept','confirm') THEN
    PERFORM 1 FROM public.rab_provider_evidence WHERE buddy_id=p_buddy AND source_version=p_provider FOR SHARE;
    IF NOT FOUND THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    IF profile.verified IS NOT TRUE OR profile.status<>'active' OR profile.admin_status<>'active' OR profile.risk_hold IS DISTINCT FROM false THEN RAISE EXCEPTION 'buddy_unavailable'; END IF;
    IF EXISTS(SELECT FROM public.blocks WHERE (blocker_id=b.traveler_id AND blocked_id=profile.user_id) OR
      (blocker_id=profile.user_id AND blocked_id=b.traveler_id)) THEN RAISE EXCEPTION 'buddy_unavailable'; END IF;
    IF b.package_id IS NULL THEN current_price := round(profile.hourly_rate_usd*b.duration_h,2);
    ELSE
      SELECT * INTO pkg FROM public.rent_buddy_packages WHERE id=b.package_id AND buddy_id=b.buddy_id AND is_active AND admin_review_status='approved' FOR SHARE;
      IF NOT FOUND OR pkg.category<>b.category OR pkg.duration_h<>b.duration_h OR pkg.max_group<b.group_size THEN RAISE EXCEPTION 'booking_terms_changed'; END IF;
      current_price := pkg.price_usd;
    END IF;
    IF current_price IS DISTINCT FROM b.total_usd OR current_price*100 IS DISTINCT FROM b.reviewed_total_minor THEN RAISE EXCEPTION 'booking_terms_changed'; END IF;
    IF b.rab_terms_digest IS NOT NULL THEN
      SELECT source_version INTO latest FROM public.rab_inventory_batches WHERE viewer_id=b.traveler_id AND terms_digest=b.rab_terms_digest FOR SHARE;
      now_s:=floor(extract(epoch FROM clock_timestamp()));
      IF NOT EXISTS(SELECT FROM jsonb_array_elements(public.rab_read_inventory(b.traveler_id,b.rab_terms_digest)->'candidates') c WHERE c->>'id'=p_buddy::text) THEN RAISE EXCEPTION 'schedule_or_inventory_changed'; END IF;
      IF p_version IS NULL OR latest IS DISTINCT FROM p_version OR p_valid_until IS NULL OR now_s>=p_valid_until THEN RAISE EXCEPTION 'inventory_refresh_required'; END IF;
    END IF;
  END IF;
  IF p_action='confirm' AND b.rab_accepted_version IS DISTINCT FROM p_quote THEN RAISE EXCEPTION 'buddy_consent_required'; END IF;
  result := jsonb_build_object('bookingId',b.rab_request_id,'offerId',b.id,'buddyId',p_buddy,'quoteVersion',p_quote,
    'generation',CASE WHEN p_action IN ('confirm','release') THEN p_generation+1 ELSE p_generation END,
    'totalMinor',b.reviewed_total_minor,'currency','USD','action',p_action,'expiresAt',b.expires_at,'recordedAt',clock_timestamp());
  INSERT INTO public.rab_action_receipts VALUES(p_actor,p_key,p_booking,p_buddy,p_quote,p_generation,p_action,result);
  IF p_action='accept' THEN UPDATE public.rent_buddy_bookings SET rab_accepted_version=p_quote WHERE id=p_booking;
  ELSIF p_action='withdraw' THEN UPDATE public.rent_buddy_bookings SET rab_quote_version=p_quote+1,status='declined' WHERE id=p_booking;
  ELSIF p_action='release' THEN
    UPDATE public.message_thread_members SET left_at=clock_timestamp() WHERE thread_id=b.telegraph_thread_id AND user_id=profile.user_id AND left_at IS NULL;
    UPDATE public.rent_buddy_bookings SET rab_quote_version=p_quote+1,rab_generation=p_generation+1,
    status='cancelled_by_buddy',rab_quote_retired=true,cancelled_at=clock_timestamp() WHERE id=p_booking;
  ELSE UPDATE public.rent_buddy_bookings SET rab_generation=p_generation+1,status='scheduled',confirmed_at=clock_timestamp() WHERE id=p_booking;
  END IF;
  INSERT INTO public.rab_appointment_notices(offer_id,quote_version,generation,action,recipient)
    VALUES(p_booking,p_quote,(result->>'generation')::integer,p_action,
      CASE WHEN p_action='confirm' THEN profile.user_id ELSE b.traveler_id END);
  INSERT INTO public.buddy_booking_events(booking_id,actor_user_id,event,from_status,to_status,metadata)
    SELECT p_booking,p_actor,'appointment_'||p_action,b.status,status,result FROM public.rent_buddy_bookings WHERE id=p_booking;
  RETURN jsonb_build_object('receipt',result,'replayed',false);
END;
$$;
REVOKE ALL ON FUNCTION public.rab_quote_action(uuid,uuid,uuid,integer,integer,text,text,bigint,bigint,bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_quote_action(uuid,uuid,uuid,integer,integer,text,text,bigint,bigint,bigint,jsonb) TO service_role;
-- The profile, block edges, calendar and source stamp share one statement snapshot.
CREATE FUNCTION public.rab_read_inventory(p_viewer uuid,p_digest text) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog,public AS $$
  SELECT jsonb_build_object('sourceVersion',s.source_version,'issuedAt',s.issued_at,
    'expiresAt',s.expires_at,'terms',s.terms,'candidates',coalesce((
      SELECT jsonb_agg(c || jsonb_build_object('display_name',p.display_name,'global_transport',g.facts->'transport','provider_version',g.source_version,'provider_expires',g.expires_at) ORDER BY c->>'id') FROM jsonb_array_elements(s.candidates) c
      JOIN public.rent_buddy_profiles p ON p.id=(c->>'id')::uuid
      JOIN public.rab_provider_evidence g ON g.buddy_id=p.id
      WHERE g.issued_at<=extract(epoch FROM statement_timestamp()) AND g.expires_at>extract(epoch FROM statement_timestamp())
      AND (g.facts->>'account_ok')::boolean AND (g.facts->>'verified')::boolean AND (g.facts->>'market_open')::boolean
      AND g.facts->'services' ? (s.terms->>'service') AND g.facts->>'market'=s.terms->>'market'
      AND EXISTS(SELECT FROM public.profiles owner WHERE owner.id=p.user_id
        AND owner.verification_level IN ('id_verified','id_selfie_verified'))
      AND (SELECT i.status='verified' AND i.is_over_18 IS TRUE AND i.provider_mode='live'
        FROM public.identity_verifications i WHERE i.user_id=p.user_id
        AND i.status IN ('verified','failed','expired','canceled') ORDER BY i.created_at DESC, i.id DESC LIMIT 1)
      AND NOT EXISTS(SELECT FROM public.trust_restrictions t WHERE t.lifted_at IS NULL
        AND (t.expires_at IS NULL OR t.expires_at>statement_timestamp())
        AND ((t.user_id=p_viewer AND t.restriction_type='private_plan_access') OR
             (t.user_id=p.user_id AND t.restriction_type='hosting')))
      AND p.user_id<>p_viewer AND p.status='active' AND p.admin_status='active' AND p.risk_hold IS FALSE AND p.verified
      AND NOT EXISTS (SELECT FROM public.blocks b WHERE
        (b.blocker_id=p_viewer AND b.blocked_id=p.user_id) OR (b.blocked_id=p_viewer AND b.blocker_id=p.user_id))
      AND NOT EXISTS (SELECT FROM public.rent_buddy_bookings b WHERE b.buddy_id=p.id
        AND b.status IN ('scheduled','confirmed','in_progress')
        AND tstzrange(coalesce(b.rab_starts_at,(b.booking_date+coalesce(b.start_time,time '00:00')) AT TIME ZONE (c->>'time_zone'))
                - b.rab_buffer_before_s*interval '1 second',
              coalesce(b.rab_starts_at,(b.booking_date+coalesce(b.start_time,time '00:00')) AT TIME ZONE (c->>'time_zone')) +
                (CASE WHEN b.start_time IS NULL THEN greatest(b.duration_h,24) ELSE b.duration_h END)*interval '1 hour'
                + b.rab_buffer_after_s*interval '1 second','[)') &&
            tstzrange(to_timestamp((s.terms->>'start')::bigint)-p.rab_setup_seconds*interval '1 second',
              to_timestamp((s.terms->>'end')::bigint)+coalesce(p.rab_turnover_seconds,greatest(0,p.buffer_minutes)*60)*interval '1 second','[)'))
    ),'[]'::jsonb)) FROM public.rab_inventory_batches s
    WHERE s.viewer_id=p_viewer AND s.terms_digest=p_digest AND public.rab_criteria_approved(s.terms);
$$;
REVOKE ALL ON FUNCTION public.rab_read_inventory(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_read_inventory(uuid,text) TO service_role;
COMMIT;
