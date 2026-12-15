BEGIN;
-- One grant is one named Buddy sharing with the traveler on the current
-- assignment. The latest sample is replaced, and revocation erases it.
CREATE TABLE public.rab_approach_grants (
  booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings(id), id uuid NOT NULL UNIQUE,
  generation integer NOT NULL, sender uuid NOT NULL, viewer uuid NOT NULL, purpose text NOT NULL CHECK(purpose='meetup'),
  sender_device uuid NOT NULL, sender_key text NOT NULL, viewer_device uuid, viewer_key text,
  expires_at timestamptz NOT NULL, stale_seconds integer NOT NULL CHECK(stale_seconds BETWEEN 1 AND 900),
  latitude double precision CHECK(latitude BETWEEN -90 AND 90),
  longitude double precision CHECK(longitude BETWEEN -180 AND 180), accuracy double precision CHECK(accuracy BETWEEN 0 AND 100000),
  measured_at timestamptz, eta timestamptz
);
ALTER TABLE public.rab_approach_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_approach_grants FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.rab_approach_grants TO service_role;
CREATE INDEX rab_approach_expires ON public.rab_approach_grants(expires_at);

CREATE FUNCTION public.rab_approach(p_actor uuid,p_device uuid,p_key text,p_booking uuid,p_action text,p_data jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; bp public.rent_buddy_profiles; g public.rab_approach_grants;
  stamp timestamptz:=public.rab_rescue_now(); expires timestamptz; measured timestamptz; fresh boolean; mine boolean;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT * INTO bp FROM public.rent_buddy_profiles WHERE id=b.buddy_id;
  IF p_actor IS NULL OR bp.id IS NULL OR p_actor NOT IN (b.traveler_id,bp.user_id) THEN RAISE EXCEPTION 'plan_unavailable'; END IF;
  SELECT * INTO g FROM public.rab_approach_grants WHERE booking_id=b.id FOR UPDATE;
  IF p_action='stop' THEN
    DELETE FROM public.rab_approach_grants WHERE booking_id=b.id AND id=(p_data->>'grant')::uuid;
    RETURN jsonb_build_object('state','stopped');
  END IF;
  IF b.rab_quote_version IS NULL OR b.status NOT IN ('confirmed','scheduled') OR b.started_at IS NOT NULL OR
    b.rab_quote_retired OR b.safety_status='emergency' OR b.rab_starts_at+b.duration_h*interval '1 hour'<=stamp THEN RETURN jsonb_build_object('state','closed'); END IF;
  PERFORM public.rab_assert_party_fence(b.traveler_id,b.buddy_id,b.rab_party_fence);
  mine:=p_actor=bp.user_id;
  IF p_key IS NULL OR p_key!~'^[a-f0-9]{64}$' OR NOT EXISTS(SELECT FROM public.devices WHERE id=p_device AND user_id=p_actor)
    THEN RAISE EXCEPTION 'registered_device_required'; END IF;
  IF g.id IS NOT NULL AND (g.expires_at<=stamp OR g.generation<>b.rab_generation OR NOT EXISTS(
      SELECT FROM public.devices WHERE id=g.sender_device AND user_id=g.sender) OR
      (g.viewer_device IS NOT NULL AND NOT EXISTS(SELECT FROM public.devices WHERE id=g.viewer_device AND user_id=g.viewer))) THEN
    DELETE FROM public.rab_approach_grants WHERE booking_id=b.id;
    g:=NULL;
  END IF;
  IF p_action='offer' THEN
    IF NOT mine OR (p_data->>'viewer')::uuid IS DISTINCT FROM b.traveler_id OR p_data->>'purpose' IS DISTINCT FROM 'meetup' THEN RAISE EXCEPTION 'grant_scope_changed'; END IF;
    expires:=(p_data->>'expiresAt')::timestamptz;
    IF expires IS NULL OR expires<=stamp OR expires>b.rab_starts_at+b.duration_h*interval '1 hour'
      OR (p_data->>'staleSeconds') IS NULL THEN RAISE EXCEPTION 'invalid_grant_expiry'; END IF;
    IF g.id IS DISTINCT FROM (p_data->>'grant')::uuid THEN RAISE EXCEPTION 'grant_changed'; END IF;
    INSERT INTO public.rab_approach_grants(booking_id,id,generation,sender,viewer,purpose,sender_device,sender_key,expires_at,stale_seconds)
      VALUES(b.id,gen_random_uuid(),b.rab_generation,bp.user_id,b.traveler_id,'meetup',p_device,p_key,expires,(p_data->>'staleSeconds')::int)
      ON CONFLICT(booking_id) DO UPDATE SET id=excluded.id,generation=excluded.generation,sender=excluded.sender,viewer=excluded.viewer,
        sender_device=p_device,sender_key=p_key,viewer_device=NULL,viewer_key=NULL,expires_at=excluded.expires_at,stale_seconds=excluded.stale_seconds,
        latitude=NULL,longitude=NULL,measured_at=NULL,accuracy=NULL,eta=NULL RETURNING * INTO g;
  ELSIF g.id IS NULL THEN RETURN jsonb_build_object('state','off');
  ELSIF p_action='accept' THEN
    IF mine OR (p_data->>'grant')::uuid IS DISTINCT FROM g.id OR
      (g.viewer_device IS NOT NULL AND (g.viewer_device,g.viewer_key) IS DISTINCT FROM (p_device,p_key))
      THEN RAISE EXCEPTION 'fresh_grant_required'; END IF;
    UPDATE public.rab_approach_grants SET viewer_device=p_device,viewer_key=p_key WHERE booking_id=b.id RETURNING * INTO g;
  ELSIF p_action='publish' THEN
    IF NOT mine OR (p_data->>'grant')::uuid IS DISTINCT FROM g.id OR (g.sender_device,g.sender_key) IS DISTINCT FROM (p_device,p_key)
      OR g.viewer_key IS NULL THEN RAISE EXCEPTION 'fresh_grant_required'; END IF;
    measured:=(p_data->>'measuredAt')::timestamptz;
    IF measured IS NULL OR measured>stamp OR measured<=stamp-make_interval(secs=>g.stale_seconds) OR measured<=g.measured_at
      OR p_data->>'latitude' IS NULL OR p_data->>'longitude' IS NULL OR p_data->>'accuracy' IS NULL THEN RAISE EXCEPTION 'stale_position'; END IF;
    UPDATE public.rab_approach_grants SET latitude=(p_data->>'latitude')::float8,longitude=(p_data->>'longitude')::float8,
      accuracy=(p_data->>'accuracy')::float8,measured_at=measured,eta=(p_data->>'eta')::timestamptz WHERE booking_id=b.id RETURNING * INTO g;
  ELSIF p_action<>'read' THEN RAISE EXCEPTION 'invalid_grant_action'; END IF;
  IF mine AND (g.sender_device,g.sender_key) IS DISTINCT FROM (p_device,p_key) OR
    NOT mine AND g.viewer_key IS NOT NULL AND (g.viewer_device,g.viewer_key) IS DISTINCT FROM (p_device,p_key) THEN
    RETURN jsonb_build_object('state','new_device','grant',g.id);
  END IF;
  fresh:=g.measured_at>stamp-make_interval(secs=>g.stale_seconds);
  RETURN jsonb_build_object('grant',g.id,'state',CASE WHEN g.viewer_device IS NULL THEN 'offered' WHEN fresh THEN 'current'
      WHEN g.measured_at IS NULL THEN 'awaiting_position' ELSE 'stale' END,'viewer',g.viewer,'sender',g.sender,'purpose',g.purpose,
    'expiresAt',g.expires_at,'measuredAt',g.measured_at,'validUntil',least(g.expires_at,g.measured_at+make_interval(secs=>g.stale_seconds)),
    'latitude',CASE WHEN fresh THEN g.latitude END,'longitude',CASE WHEN fresh THEN g.longitude END,'accuracy',CASE WHEN fresh THEN g.accuracy END,
    'eta',CASE WHEN fresh AND g.eta>=stamp THEN g.eta END);
END $$;
CREATE FUNCTION public.rab_stop_approach() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.rab_approach_grants WHERE booking_id=OLD.id;
  RETURN NULL;
END $$;
CREATE TRIGGER rab_stop_approach AFTER UPDATE OF status,rab_generation,buddy_id,safety_status ON public.rent_buddy_bookings
  FOR EACH ROW WHEN(NEW.status NOT IN ('scheduled','confirmed') OR NEW.rab_generation IS DISTINCT FROM OLD.rab_generation OR
    NEW.buddy_id IS DISTINCT FROM OLD.buddy_id OR NEW.safety_status='emergency') EXECUTE FUNCTION public.rab_stop_approach();
REVOKE ALL ON FUNCTION public.rab_approach(uuid,uuid,text,uuid,text,jsonb),public.rab_stop_approach() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_approach(uuid,uuid,text,uuid,text,jsonb),public.rab_stop_approach() TO service_role;
CREATE TABLE public.rab_meetup_devices (
  booking_id uuid REFERENCES public.rent_buddy_bookings(id), generation integer NOT NULL, actor uuid NOT NULL,
  device uuid NOT NULL, device_key text NOT NULL, PRIMARY KEY(booking_id,generation,actor)
);
ALTER TABLE public.rab_meetup_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_meetup_devices FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.rab_meetup_devices TO service_role;
CREATE FUNCTION public.rab_device_meetup(p_actor uuid,p_device uuid,p_key text,p_offer uuid,p_generation integer,p_revision integer,
  p_seconds integer,p_total bigint,p_code text,p_prepare boolean) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; buddy uuid; device_row public.rab_meetup_devices;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_offer FOR UPDATE;
  SELECT user_id INTO buddy FROM public.rent_buddy_profiles WHERE id=b.buddy_id;
  IF buddy IS NULL OR p_actor IS NULL OR p_actor NOT IN (b.traveler_id,buddy) THEN RAISE EXCEPTION 'not_found'; END IF;
  IF p_generation IS DISTINCT FROM b.rab_generation OR p_key IS NULL OR p_key!~'^[a-f0-9]{64}$' OR NOT EXISTS(
    SELECT FROM public.devices WHERE id=p_device AND user_id=p_actor) THEN RAISE EXCEPTION 'registered_device_required'; END IF;
  SELECT * INTO device_row FROM public.rab_meetup_devices WHERE booking_id=b.id AND generation=p_generation AND actor=p_actor;
  IF p_prepare THEN
    IF b.status NOT IN ('scheduled','confirmed') OR b.rab_quote_retired THEN RAISE EXCEPTION 'rescue_changed'; END IF;
    IF (device_row.device,device_row.device_key) IS DISTINCT FROM (p_device,p_key) THEN
      INSERT INTO public.rab_meetup_devices VALUES(b.id,p_generation,p_actor,p_device,p_key)
        ON CONFLICT(booking_id,generation,actor) DO UPDATE SET device=p_device,device_key=p_key;
      DELETE FROM public.rab_rescue_meetups WHERE offer_id=b.id AND verified_at IS NULL;
    END IF;
    RETURN jsonb_build_object('prepared',true);
  END IF;
  IF (device_row.device,device_row.device_key) IS DISTINCT FROM (p_device,p_key) OR NOT EXISTS(
    SELECT FROM public.rab_meetup_devices m JOIN public.devices d ON d.id=m.device AND m.actor=d.user_id
    WHERE m.booking_id=b.id AND m.generation=p_generation AND m.actor=CASE WHEN p_actor=buddy THEN b.traveler_id ELSE buddy END)
    THEN RAISE EXCEPTION 'fresh_meetup_devices_required'; END IF;
  RETURN public.rab_meetup_terms(p_actor,p_offer,p_generation,p_revision,p_seconds,p_total,p_code);
END $$;
CREATE INDEX rab_approach_sender_device ON public.rab_approach_grants(sender_device);
CREATE INDEX rab_approach_viewer_device ON public.rab_approach_grants(viewer_device);
CREATE FUNCTION public.rab_revoke_device_grants() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.rab_approach_grants WHERE sender_device=OLD.id OR viewer_device=OLD.id;
  DELETE FROM public.rab_rescue_meetups q USING public.rab_meetup_devices m
    WHERE m.device=OLD.id AND q.offer_id=m.booking_id AND q.verified_at IS NULL;
  DELETE FROM public.rab_meetup_devices WHERE device=OLD.id;
  RETURN NULL;
END $$;
CREATE TRIGGER rab_revoke_device_grants AFTER DELETE ON public.devices FOR EACH ROW EXECUTE FUNCTION public.rab_revoke_device_grants();
CREATE FUNCTION public.rab_revoke_blocked_approach() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  DELETE FROM public.rab_approach_grants WHERE (sender,viewer) IN ((NEW.blocker_id,NEW.blocked_id),(NEW.blocked_id,NEW.blocker_id));
  RETURN NULL;
END $$;
CREATE TRIGGER rab_revoke_blocked_approach AFTER INSERT ON public.blocks FOR EACH ROW EXECUTE FUNCTION public.rab_revoke_blocked_approach();
REVOKE ALL ON FUNCTION public.rab_revoke_device_grants(),public.rab_revoke_blocked_approach() FROM PUBLIC,anon,authenticated;
CREATE FUNCTION public.rab_purge_approach() RETURNS void LANGUAGE sql SET search_path=pg_catalog,public AS $$
  DELETE FROM public.rab_approach_grants WHERE expires_at<=public.rab_rescue_now()
    OR NOT EXISTS(SELECT FROM public.devices WHERE id=sender_device AND user_id=sender)
    OR (viewer_device IS NOT NULL AND NOT EXISTS(SELECT FROM public.devices WHERE id=viewer_device AND user_id=viewer))
    OR EXISTS(SELECT FROM public.blocks WHERE (blocker_id=sender AND blocked_id=viewer) OR (blocker_id=viewer AND blocked_id=sender));
  UPDATE public.rab_approach_grants SET latitude=NULL,longitude=NULL,accuracy=NULL,eta=NULL
    WHERE latitude IS NOT NULL AND measured_at+make_interval(secs=>stale_seconds)<=public.rab_rescue_now()
$$;
REVOKE ALL ON FUNCTION public.rab_device_meetup(uuid,uuid,text,uuid,integer,integer,integer,bigint,text,boolean),public.rab_purge_approach() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_device_meetup(uuid,uuid,text,uuid,integer,integer,integer,bigint,text,boolean),public.rab_purge_approach() TO service_role;
COMMIT;
