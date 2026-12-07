BEGIN;

-- Absence of a row is private. Only the service can manage this additional
-- audience. Sharing here never changes the original trip's audience or price.
CREATE TABLE public.rent_buddy_trip_shares (
  trip_id uuid PRIMARY KEY REFERENCES public.trips(id) ON DELETE CASCADE,
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  buddy_id uuid NOT NULL REFERENCES public.rent_buddy_profiles(id) ON DELETE CASCADE,
  package_id uuid REFERENCES public.rent_buddy_packages(id) ON DELETE SET NULL,
  share_mode text NOT NULL CHECK (share_mode IN ('shared','request_to_join'))
);
ALTER TABLE public.trip_join_requests ADD COLUMN rent_buddy_host_id uuid REFERENCES public.rent_buddy_profiles(id) ON DELETE CASCADE;
CREATE POLICY rent_buddy_trip_request_server_insert ON public.trip_join_requests AS RESTRICTIVE FOR INSERT TO anon,authenticated WITH CHECK (rent_buddy_host_id IS NULL);
CREATE POLICY rent_buddy_trip_request_server_update ON public.trip_join_requests AS RESTRICTIVE FOR UPDATE TO anon,authenticated USING (rent_buddy_host_id IS NULL) WITH CHECK (rent_buddy_host_id IS NULL);
CREATE POLICY rent_buddy_trip_request_server_delete ON public.trip_join_requests AS RESTRICTIVE FOR DELETE TO anon,authenticated USING (rent_buddy_host_id IS NULL);
CREATE INDEX rent_buddy_trip_shares_owner ON public.rent_buddy_trip_shares(owner_id, trip_id);
ALTER TABLE public.rent_buddy_trip_shares ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rent_buddy_trip_shares FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rent_buddy_trip_shares TO service_role;

CREATE FUNCTION public.rent_buddy_trip_today(p_zone text) RETURNS date
LANGUAGE plpgsql STABLE SET search_path=pg_catalog AS $$
BEGIN
  RETURN (now() AT TIME ZONE coalesce(nullif(p_zone,''),'UTC'))::date;
EXCEPTION WHEN invalid_parameter_value THEN RETURN (now() AT TIME ZONE 'UTC')::date;
END;
$$;

CREATE FUNCTION public.set_rent_buddy_trip_sharing(p_owner uuid, p_trip uuid, p_mode text, p_package uuid, p_replace_package boolean)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t public.trips%ROWTYPE; host_id uuid;
BEGIN
  SELECT id INTO host_id FROM public.rent_buddy_profiles WHERE user_id=p_owner AND status='active' AND admin_status='active';
  IF host_id IS NULL THEN RETURN 'not_found'; END IF;
  SELECT * INTO t FROM public.trips WHERE id=p_trip AND owner_id=p_owner FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF p_mode='private' THEN
    DELETE FROM public.rent_buddy_trip_shares WHERE trip_id=p_trip;
    RETURN 'ok';
  END IF;
  IF p_mode IS NULL OR p_mode NOT IN ('shared','request_to_join') THEN RETURN 'invalid'; END IF;
  IF t.visibility IS DISTINCT FROM 'public' OR t.show_on_profile IS NOT TRUE OR t.status IS NULL OR t.status IN ('archived','draft','cancelled') THEN RETURN 'edit_privacy'; END IF;
  IF p_mode='request_to_join' AND (t.allow_join_requests IS NOT TRUE OR t.start_date IS NULL OR t.status='completed' OR t.end_date < public.rent_buddy_trip_today(t.timezone)) THEN RETURN 'not_joinable'; END IF;
  IF p_package IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.rent_buddy_packages p JOIN public.rent_buddy_profiles h ON h.id=p.buddy_id WHERE p.id=p_package AND h.user_id=p_owner AND p.is_active AND p.admin_review_status='approved') THEN RETURN 'invalid_package'; END IF;
  INSERT INTO public.rent_buddy_trip_shares(trip_id,owner_id,buddy_id,share_mode,package_id) VALUES(p_trip,p_owner,host_id,p_mode,p_package)
    ON CONFLICT (trip_id) DO UPDATE SET owner_id=EXCLUDED.owner_id, buddy_id=EXCLUDED.buddy_id, share_mode=EXCLUDED.share_mode,
      package_id=CASE WHEN p_replace_package THEN EXCLUDED.package_id ELSE rent_buddy_trip_shares.package_id END;
  RETURN 'ok';
END;
$$;

-- An old opt-in must not reappear if the trip is made public again or transferred.
CREATE FUNCTION public.restrict_rent_buddy_trip_sharing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id OR NEW.visibility IS DISTINCT FROM 'public' OR NEW.show_on_profile IS NOT TRUE OR NEW.status IS NULL OR NEW.status IN ('archived','draft','cancelled') THEN
    DELETE FROM public.rent_buddy_trip_shares WHERE trip_id=NEW.id;
  ELSIF NEW.allow_join_requests IS NOT TRUE OR NEW.start_date IS NULL OR NEW.status='completed' OR NEW.end_date < public.rent_buddy_trip_today(NEW.timezone) THEN
    UPDATE public.rent_buddy_trip_shares SET share_mode='shared' WHERE trip_id=NEW.id AND share_mode='request_to_join';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER restrict_rent_buddy_trip_sharing AFTER UPDATE OF owner_id,visibility,show_on_profile,status,allow_join_requests,start_date,end_date,timezone
  ON public.trips FOR EACH ROW EXECUTE FUNCTION public.restrict_rent_buddy_trip_sharing();

-- An application to join is an ordinary Trips request. It creates no membership,
-- booking, payout or charge. Existing Trips moderation and member limits remain authoritative.
CREATE FUNCTION public.request_rent_buddy_shared_trip(p_actor uuid, p_host uuid, p_trip uuid, p_message text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t public.trips%ROWTYPE; r public.trip_join_requests%ROWTYPE; created boolean;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id=p_trip FOR UPDATE;
  IF NOT FOUND OR t.owner_id=p_actor OR t.visibility IS DISTINCT FROM 'public' OR t.show_on_profile IS NOT TRUE
      OR t.status IS NULL OR t.status IN ('completed','cancelled','archived','draft') OR t.allow_join_requests IS NOT TRUE
      OR t.start_date IS NULL OR t.end_date < public.rent_buddy_trip_today(t.timezone)
      OR NOT EXISTS(SELECT 1 FROM public.rent_buddy_trip_shares WHERE trip_id=p_trip AND owner_id=t.owner_id AND share_mode='request_to_join')
      OR NOT EXISTS(SELECT 1 FROM public.rent_buddy_profiles WHERE id=p_host AND user_id=t.owner_id AND status='active' AND admin_status='active')
      OR EXISTS(SELECT 1 FROM public.blocks WHERE (blocker_id=p_actor AND blocked_id=t.owner_id) OR (blocked_id=p_actor AND blocker_id=t.owner_id))
    THEN RETURN jsonb_build_object('status','not_found'); END IF;
  IF p_message IS NOT NULL AND char_length(p_message)>500 THEN RETURN jsonb_build_object('status','invalid'); END IF;
  IF EXISTS(SELECT 1 FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_actor AND coalesce(status,'accepted')='accepted' AND role IN ('owner','co_host','member','viewer')) THEN
    RETURN jsonb_build_object('status','member','requestId',null);
  END IF;
  SELECT * INTO r FROM public.trip_join_requests WHERE trip_id=p_trip AND user_id=p_actor FOR UPDATE;
  IF FOUND AND r.status<>'cancelled' THEN RETURN jsonb_build_object('status',r.status,'requestId',CASE WHEN r.status='pending' THEN r.id END); END IF;
  IF t.max_members IS NOT NULL AND (SELECT count(*) FROM public.trip_members WHERE trip_id=p_trip AND status='accepted') >= t.max_members THEN
    RETURN jsonb_build_object('status','full'); END IF;
  INSERT INTO public.trip_join_requests(trip_id,user_id,status,message,rent_buddy_host_id) VALUES(p_trip,p_actor,'pending',p_message,p_host)
    ON CONFLICT (trip_id,user_id) DO UPDATE SET status='pending',message=EXCLUDED.message,rent_buddy_host_id=EXCLUDED.rent_buddy_host_id,reviewed_by=NULL,reviewed_at=NULL,created_at=now()
      WHERE trip_join_requests.status='cancelled'
    RETURNING * INTO r;
  created := FOUND;
  IF NOT created THEN SELECT * INTO r FROM public.trip_join_requests WHERE trip_id=p_trip AND user_id=p_actor; END IF;
  RETURN jsonb_build_object('status',r.status,'requestId',CASE WHEN r.status='pending' THEN r.id END,'created',created);
END;
$$;
-- Wrap membership and the decision in one transaction. Both the normal trip
-- approval screen and the host dashboard use this branch for these requests.
CREATE FUNCTION public.approve_rent_buddy_shared_trip(p_actor uuid,p_trip uuid,p_request uuid,p_expected integer,p_key text)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE t public.trips%ROWTYPE; r public.trip_join_requests%ROWTYPE; kernel boolean; result jsonb; current_member public.trip_members%ROWTYPE;
BEGIN
  SELECT * INTO t FROM public.trips WHERE id=p_trip FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('status','not_found'); END IF;
  SELECT * INTO r FROM public.trip_join_requests WHERE id=p_request AND trip_id=p_trip AND rent_buddy_host_id IS NOT NULL FOR UPDATE;
  IF NOT FOUND OR (p_actor<>t.owner_id AND NOT EXISTS(SELECT 1 FROM public.trip_members WHERE trip_id=p_trip AND user_id=p_actor AND role='co_host' AND status='accepted')) THEN RETURN jsonb_build_object('status','not_found'); END IF;
  IF r.status<>'pending' THEN RETURN jsonb_build_object('status','conflict'); END IF;
  IF r.user_id=t.owner_id OR t.status IS NULL OR t.status IN ('draft','cancelled','archived','completed') OR t.end_date < public.rent_buddy_trip_today(t.timezone)
      OR t.allow_join_requests IS NOT TRUE OR t.visibility IS DISTINCT FROM 'public' OR t.show_on_profile IS NOT TRUE
      OR NOT EXISTS(SELECT 1 FROM public.rent_buddy_trip_shares WHERE trip_id=p_trip AND owner_id=t.owner_id AND share_mode='request_to_join')
      OR NOT EXISTS(SELECT 1 FROM public.rent_buddy_profiles WHERE id=r.rent_buddy_host_id AND user_id=t.owner_id AND status='active' AND admin_status='active')
      OR EXISTS(SELECT 1 FROM public.blocks WHERE (blocker_id=r.user_id AND blocked_id IN (t.owner_id,p_actor)) OR (blocked_id=r.user_id AND blocker_id IN (t.owner_id,p_actor)))
      THEN RETURN jsonb_build_object('status','closed'); END IF;
  SELECT * INTO current_member FROM public.trip_members WHERE trip_id=p_trip AND user_id=r.user_id FOR UPDATE;
  IF FOUND THEN
    IF coalesce(current_member.status,'accepted') <> 'accepted' OR current_member.role NOT IN ('owner','co_host','member','viewer') THEN RETURN jsonb_build_object('status','conflict'); END IF;
  ELSE
    IF t.max_members IS NOT NULL AND (SELECT count(*) FROM public.trip_members WHERE trip_id=p_trip AND status='accepted')>=t.max_members THEN RETURN jsonb_build_object('status','full'); END IF;
    SELECT enabled INTO kernel FROM public.feature_flags WHERE flag='trip_kernel_enabled';
    IF kernel IS TRUE THEN
      IF p_key IS NULL THEN RETURN jsonb_build_object('status','retry'); END IF;
      result:=public.trip_kernel_execute(jsonb_build_object('command_id',gen_random_uuid(),'trip_id',p_trip,'actor_user_id',p_actor,
        'actor_role','user','expected_trip_version',p_expected,'idempotency_key',p_key,'type','ADD_PARTICIPANT',
        'payload',jsonb_build_object('user_id',r.user_id,'role','member','status','accepted','joined_at',now())));
      IF result->'ok' IS DISTINCT FROM 'true'::jsonb THEN RETURN jsonb_build_object('status','kernel_refused','result',result); END IF;
      -- A different previously used idempotency key must not approve without admitting the requester.
      IF NOT EXISTS(SELECT 1 FROM public.trip_members WHERE trip_id=p_trip AND user_id=r.user_id AND status='accepted' AND role='member') THEN
        RAISE EXCEPTION 'Approval operation did not create the expected membership' USING ERRCODE='40001';
      END IF;
    ELSE
      INSERT INTO public.trip_members(trip_id,user_id,role,status,joined_at) VALUES(p_trip,r.user_id,'member','accepted',now());
    END IF;
  END IF;
  UPDATE public.trip_join_requests SET status='approved',reviewed_by=p_actor,reviewed_at=now() WHERE id=p_request;
  RETURN jsonb_build_object('status','approved','version',result->'version');
END;
$$;

-- A delayed decline/cancel cannot undo an approved roster admission, nor can
-- a delayed approval revive a withdrawn request. A cancelled request may be refiled.
CREATE FUNCTION public.protect_rent_buddy_trip_decision() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
  IF OLD.rent_buddy_host_id IS NOT NULL AND OLD.status<>NEW.status AND OLD.status<>'pending' AND NOT (OLD.status='cancelled' AND NEW.status='pending') THEN
    RAISE EXCEPTION 'Trip request already decided' USING ERRCODE='40001';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_rent_buddy_trip_decision BEFORE UPDATE OF status ON public.trip_join_requests FOR EACH ROW EXECUTE FUNCTION public.protect_rent_buddy_trip_decision();
REVOKE ALL ON FUNCTION public.protect_rent_buddy_trip_decision(), public.approve_rent_buddy_shared_trip(uuid,uuid,uuid,integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_rent_buddy_shared_trip(uuid,uuid,uuid,integer,text) TO service_role;
REVOKE ALL ON FUNCTION public.rent_buddy_trip_today(text), public.restrict_rent_buddy_trip_sharing(), public.set_rent_buddy_trip_sharing(uuid,uuid,text,uuid,boolean), public.request_rent_buddy_shared_trip(uuid,uuid,uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rent_buddy_trip_today(text), public.set_rent_buddy_trip_sharing(uuid,uuid,text,uuid,boolean), public.request_rent_buddy_shared_trip(uuid,uuid,uuid,text) TO service_role;
COMMIT;
