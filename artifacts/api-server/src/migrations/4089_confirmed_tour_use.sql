-- A traveler's optional statement at completion contributes to a private revision total.
BEGIN;
INSERT INTO public.feature_flags(flag,enabled) VALUES ('discovery_confirmed_tour_use',false)
ON CONFLICT (flag) DO NOTHING;

ALTER TABLE public.rent_buddy_package_itineraries
  ADD COLUMN usage_revision_key uuid,
  ADD COLUMN author_saved_at timestamptz;
-- The existing BEFORE trigger first verifies the writer and current revision.
-- This second trigger runs afterwards by name. Historical revisions keep both fields null.
CREATE FUNCTION authz.stamp_authenticated_tour_edit()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF TG_OP='UPDATE' AND NEW.revision=OLD.revision
     AND NEW.author_user_id IS NOT DISTINCT FROM OLD.author_user_id
     AND NEW.author_revision IS NOT DISTINCT FROM OLD.author_revision THEN
    -- Rewriting derived fields alone cannot redate or reissue a signed revision.
    NEW.usage_revision_key := OLD.usage_revision_key;
    NEW.author_saved_at := OLD.author_saved_at;
  ELSIF NEW.author_user_id IS NOT NULL AND NEW.author_revision=NEW.revision THEN
    NEW.usage_revision_key := gen_random_uuid();
    NEW.author_saved_at := clock_timestamp();
  ELSE
    NEW.usage_revision_key := NULL;
    NEW.author_saved_at := NULL;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION authz.stamp_authenticated_tour_edit() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER zz_stamp_authenticated_tour_edit BEFORE INSERT OR UPDATE OF
  package_id,revision,stops,author_user_id,author_revision,usage_revision_key,author_saved_at
  ON public.rent_buddy_package_itineraries FOR EACH ROW EXECUTE FUNCTION authz.stamp_authenticated_tour_edit();

CREATE TABLE authz.tour_revision_use_totals (
  revision_key uuid PRIMARY KEY,
  package_id uuid NOT NULL REFERENCES public.rent_buddy_packages(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  revision integer NOT NULL CHECK(revision>0),
  confirmed_uses bigint NOT NULL CHECK(confirmed_uses>0)
);
CREATE INDEX tour_revision_use_by_author ON authz.tour_revision_use_totals(author_id);
CREATE INDEX tour_revision_use_by_package ON authz.tour_revision_use_totals(package_id);
ALTER TABLE authz.tour_revision_use_totals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON authz.tour_revision_use_totals FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT, INSERT, UPDATE(confirmed_uses) ON authz.tour_revision_use_totals TO service_role;

CREATE FUNCTION authz.erase_confirmed_tour_totals() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
  DELETE FROM authz.tour_revision_use_totals WHERE author_id=NEW.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION authz.erase_confirmed_tour_totals() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER erase_confirmed_tour_totals AFTER UPDATE OF account_status ON public.profiles
  FOR EACH ROW WHEN (NEW.account_status='deleted' AND OLD.account_status IS DISTINCT FROM NEW.account_status)
  EXECUTE FUNCTION authz.erase_confirmed_tour_totals();

CREATE FUNCTION authz.booked_tour_use_basis(p_booking uuid,p_traveler uuid,p_revision integer)
RETURNS TABLE(revision_key uuid,package_id uuid,author_id uuid,revision integer)
LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT t.usage_revision_key,p.id,h.user_id,t.revision
  FROM public.rent_buddy_bookings b
  JOIN public.rent_buddy_packages p ON p.id=b.package_id AND p.buddy_id=b.buddy_id
  JOIN public.rent_buddy_profiles h ON h.id=b.buddy_id
  JOIN public.profiles a ON a.id=h.user_id
  JOIN public.rent_buddy_package_itineraries t ON t.package_id=p.id AND t.author_user_id=h.user_id
  JOIN public.feature_flags f ON f.flag='discovery_confirmed_tour_use' AND f.enabled
  WHERE b.id=p_booking AND b.traveler_id=p_traveler AND p_traveler<>h.user_id
    AND p.is_active AND p.admin_review_status='approved' AND h.status='active' AND h.admin_status='active'
    AND coalesce(a.account_status,'active')='active'
    AND t.author_revision=p_revision AND t.revision=p_revision AND t.usage_revision_key IS NOT NULL
    AND jsonb_array_length(t.stops)>0
    AND (b.status='in_progress' OR (b.status IN ('completed_pending_traveler_confirmation','completed')
      AND t.author_saved_at<=b.completed_at))
    AND NOT EXISTS(SELECT FROM public.blocks x WHERE (x.blocker_id=p_traveler AND x.blocked_id=h.user_id)
      OR (x.blocker_id=h.user_id AND x.blocked_id=p_traveler))
  FOR SHARE OF p,h,a,t,f
$$;
REVOKE ALL ON FUNCTION authz.booked_tour_use_basis(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION authz.booked_tour_use_basis(uuid,uuid,integer) TO service_role;

CREATE FUNCTION public.offer_booked_tour_use(p_booking uuid,p_traveler uuid,p_revision integer)
RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path='' AS $$
  SELECT revision_key FROM authz.booked_tour_use_basis(p_booking,p_traveler,p_revision)
$$;
REVOKE ALL ON FUNCTION public.offer_booked_tour_use(uuid,uuid,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.offer_booked_tour_use(uuid,uuid,integer) TO service_role;

CREATE FUNCTION public.confirm_booking_with_tour_use(
  p_booking uuid,p_traveler uuid,p_from_status text,p_revision integer,p_revision_key uuid
) RETURNS TABLE(id uuid,itinerary_counted boolean)
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  -- A stale request or a competing confirmation cannot increment a total.
  SELECT won.id INTO id FROM public.confirm_traveler_booking_service(p_booking,p_traveler,p_from_status) won;
  IF NOT FOUND THEN RETURN; END IF;
  BEGIN
    INSERT INTO authz.tour_revision_use_totals(revision_key,package_id,author_id,revision,confirmed_uses)
      SELECT basis.revision_key,basis.package_id,basis.author_id,basis.revision,1
      FROM authz.booked_tour_use_basis(p_booking,p_traveler,p_revision) basis
      WHERE basis.revision_key=p_revision_key
      ON CONFLICT (revision_key) DO UPDATE SET confirmed_uses=tour_revision_use_totals.confirmed_uses+1;
    itinerary_counted := FOUND;
  EXCEPTION WHEN OTHERS THEN
    -- An optional aggregate outage must leave the service receipt valid.
    RAISE LOG 'Optional tour use unavailable (%)',SQLSTATE;
    itinerary_counted := false;
  END;
  RETURN NEXT;
END $$;
REVOKE ALL ON FUNCTION public.confirm_booking_with_tour_use(uuid,uuid,text,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_booking_with_tour_use(uuid,uuid,text,integer,uuid) TO service_role;
COMMIT;
