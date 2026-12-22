BEGIN;
CREATE TABLE public.rab_gap_briefs (
 request_id uuid PRIMARY KEY REFERENCES public.rent_buddy_requests, trip_id uuid NOT NULL REFERENCES public.trips,
 window_id text NOT NULL, opens_at timestamptz NOT NULL, return_by timestamptz NOT NULL, trip_version bigint NOT NULL,
 shared jsonb NOT NULL, CHECK(return_by>opens_at)
);
ALTER TABLE public.rent_buddy_offers ADD COLUMN rab_gap_plan jsonb;
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_gap_receipt jsonb;
CREATE TABLE public.rab_gap_feedback (
 booking_id uuid PRIMARY KEY REFERENCES public.rent_buddy_bookings, goals text NOT NULL CHECK(goals IN ('yes','no','skipped','unknown')),
 on_time text NOT NULL CHECK(on_time IN ('yes','no','skipped','unknown')), submitted_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.rab_introductions (
 id uuid PRIMARY KEY, booking_id uuid NOT NULL REFERENCES public.rent_buddy_bookings, traveler uuid NOT NULL,
 sponsor uuid NOT NULL, recipient uuid NOT NULL REFERENCES public.rent_buddy_profiles, market text NOT NULL, service text NOT NULL,
 state text NOT NULL CHECK(state IN ('suggested','requested','declined','withdrawn','introduced')), shared jsonb, thread_id uuid REFERENCES public.message_threads,
 updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(booking_id,recipient)
);
ALTER TABLE public.rab_gap_briefs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_gap_feedback ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rab_introductions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rab_gap_briefs,public.rab_gap_feedback,public.rab_introductions FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.rab_gap_briefs,public.rab_introductions TO service_role;
GRANT SELECT,INSERT ON public.rab_gap_feedback TO service_role;
CREATE FUNCTION public.rab_open_gap(p_actor uuid,p_request uuid,p_trip uuid,p_version bigint,p_window text,p_start timestamptz,p_return timestamptz,p_shared jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE t public.trips; prev public.rab_gap_briefs;
BEGIN
 SELECT * INTO STRICT t FROM public.trips WHERE id=p_trip FOR SHARE;
 IF NOT (t.owner_id=p_actor OR EXISTS(SELECT FROM public.trip_members WHERE trip_id=t.id AND user_id=p_actor AND status='accepted')) THEN RAISE EXCEPTION 'gap_unavailable'; END IF;
 SELECT * INTO prev FROM public.rab_gap_briefs WHERE request_id=p_request;
 IF FOUND THEN
   IF prev.trip_id=p_trip AND prev.shared=p_shared AND prev.window_id=p_window AND prev.return_by=p_return AND prev.opens_at=p_start AND
      EXISTS(SELECT FROM public.rent_buddy_requests WHERE id=p_request AND traveler_id=p_actor) THEN RETURN p_request; END IF;
   RAISE EXCEPTION 'gap_changed';
 END IF;
 IF t.version IS DISTINCT FROM p_version OR p_start<public.rab_rescue_now() OR p_return<=p_start THEN RAISE EXCEPTION 'gap_changed'; END IF;
 INSERT INTO public.rent_buddy_requests(id,traveler_id,city,category,desired_date,desired_time,duration_minutes,group_size,budget_max_usd,language_needed,status,expires_at,lat,lng)
 VALUES(p_request,p_actor,p_shared->>'city',p_shared->>'service',(p_start AT TIME ZONE (p_shared->>'zone'))::date,(p_start AT TIME ZONE (p_shared->>'zone'))::time,
   (p_shared->>'minutes')::integer,(p_shared->>'party')::integer,(p_shared->>'budgetMinor')::numeric/100,nullif(p_shared->>'language',''),'open',p_start,
   (p_shared->>'areaLat')::numeric,(p_shared->>'areaLng')::numeric);
 INSERT INTO public.rab_gap_briefs VALUES(p_request,p_trip,p_window,p_start,p_return,p_version,p_shared);
 RETURN p_request;
END $$;
CREATE FUNCTION public.rab_check_gap_plan() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE g public.rab_gap_briefs; minutes integer;
BEGIN
 SELECT * INTO g FROM public.rab_gap_briefs WHERE request_id=NEW.request_id;
 IF NOT FOUND THEN IF NEW.rab_gap_plan IS NOT NULL THEN RAISE EXCEPTION 'gap_unavailable'; END IF; RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND NEW.status<>'pending' THEN RETURN NEW; END IF;
 IF NEW.rab_gap_plan IS NULL OR NEW.proposed_start IS NULL OR NEW.proposed_end IS NULL OR NEW.proposed_start<g.opens_at OR NEW.proposed_end>g.return_by OR NEW.proposed_end<=NEW.proposed_start OR
    NEW.expires_at IS NULL OR NEW.expires_at>NEW.proposed_start OR NEW.expires_at<=public.rab_rescue_now() OR
    NEW.proposed_price_usd*100+(NEW.rab_gap_plan->>'expensesMinor')::int>(g.shared->>'budgetMinor')::int OR
    NEW.meetup_location IS DISTINCT FROM g.shared->>'startArea' OR NEW.rab_gap_plan->>'finishArea' IS DISTINCT FROM g.shared->>'finishArea' THEN RAISE EXCEPTION 'gap_plan_changed'; END IF;
 SELECT sum((s->>'minutes')::int) INTO minutes FROM jsonb_array_elements(NEW.rab_gap_plan->'stops') s;
 IF minutes IS NULL OR minutes*60>extract(epoch FROM NEW.proposed_end-NEW.proposed_start) THEN RAISE EXCEPTION 'gap_plan_changed'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_check_gap_plan BEFORE INSERT OR UPDATE ON public.rent_buddy_offers FOR EACH ROW EXECUTE FUNCTION public.rab_check_gap_plan();
ALTER FUNCTION public.rab_market_offer_terms(uuid,uuid) RENAME TO rab_base_market_offer_terms;
CREATE FUNCTION public.rab_market_offer_terms(p_actor uuid,p_offer uuid) RETURNS jsonb LANGUAGE sql STABLE SET search_path=pg_catalog,public SET timezone='UTC' AS $$
 SELECT public.rab_base_market_offer_terms(p_actor,p_offer)||coalesce((SELECT jsonb_build_object('gap',jsonb_build_object(
 'tripId',g.trip_id,'windowId',g.window_id,'returnBy',g.return_by,'brief',g.shared,'plan',o.rab_gap_plan))
 FROM public.rent_buddy_offers o JOIN public.rab_gap_briefs g ON g.request_id=o.request_id WHERE o.id=p_offer),'{}'::jsonb);
$$;
CREATE FUNCTION public.rab_gap_booking_guard() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE g public.rab_gap_briefs; current_version bigint;
BEGIN
 IF TG_OP='UPDATE' AND OLD.rab_gap_receipt IS DISTINCT FROM NEW.rab_gap_receipt THEN RAISE EXCEPTION 'gap_receipt_immutable'; END IF;
 IF NEW.rab_market_offer_terms->'gap' IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' AND (OLD.status<>'requested' OR NEW.status NOT IN ('scheduled','confirmed')) THEN RETURN NEW; END IF;
 SELECT * INTO STRICT g FROM public.rab_gap_briefs WHERE request_id=NEW.request_id;
 SELECT version INTO current_version FROM public.trips WHERE id=g.trip_id FOR SHARE;
 IF NEW.trip_id IS DISTINCT FROM g.trip_id OR current_version IS DISTINCT FROM g.trip_version OR
    NEW.rab_starts_at<g.opens_at OR NEW.rab_starts_at+NEW.duration_h*interval '1 hour'>g.return_by THEN RAISE EXCEPTION 'gap_changed'; END IF;
 IF TG_OP='INSERT' THEN NEW.rab_gap_receipt:=NEW.rab_market_offer_terms->'gap'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER rab_gap_booking_guard BEFORE INSERT OR UPDATE OF status,rab_gap_receipt ON public.rent_buddy_bookings FOR EACH ROW EXECUTE FUNCTION public.rab_gap_booking_guard();

CREATE FUNCTION public.rab_intro_action(p_actor uuid,p_id uuid,p_booking uuid,p_recipient uuid,p_market text,p_service text,p_action text,p_shared jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; i public.rab_introductions; target uuid; source_user uuid; th uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text,4047));
 SELECT * INTO i FROM public.rab_introductions WHERE id=p_id FOR UPDATE;
 IF NOT FOUND THEN
   SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking AND status IN ('scheduled','confirmed','in_progress','completed') AND rab_quote_version IS NOT NULL;
   IF NOT FOUND THEN RAISE EXCEPTION 'intro_unavailable'; END IF;
   SELECT user_id INTO source_user FROM public.rent_buddy_profiles WHERE id=b.buddy_id;
   IF p_action<>'suggest' OR p_actor<>source_user THEN RAISE EXCEPTION 'intro_unavailable'; END IF;
   INSERT INTO public.rab_introductions(id,booking_id,traveler,sponsor,recipient,market,service,state)
    VALUES(p_id,p_booking,b.traveler_id,source_user,p_recipient,p_market,p_service,'suggested') RETURNING * INTO i;
 END IF;
 SELECT user_id INTO STRICT target FROM public.rent_buddy_profiles WHERE id=i.recipient;
 IF p_action='withdraw' AND i.traveler=p_actor AND i.state IN ('suggested','requested','withdrawn') THEN
   UPDATE public.rab_introductions SET state='withdrawn',shared=NULL,updated_at=now() WHERE id=p_id;
 ELSIF p_action='decline' AND ((target=p_actor AND i.state IN ('requested','declined')) OR (i.traveler=p_actor AND i.state IN ('suggested','declined'))) THEN
   UPDATE public.rab_introductions SET state='declined',shared=NULL,updated_at=now() WHERE id=p_id;
 ELSE
   IF target IN (i.traveler,i.sponsor) OR NOT public.rab_provider_scope(i.recipient,i.market,i.service) OR EXISTS(SELECT FROM public.blocks WHERE
    (blocker_id IN (target,i.sponsor,i.traveler) AND blocked_id IN (target,i.sponsor,i.traveler))) THEN RAISE EXCEPTION 'intro_unavailable'; END IF;
   IF p_action='approve' AND p_actor=i.traveler AND (i.state='suggested' OR i.state='requested' AND i.shared=p_shared) THEN
     UPDATE public.rab_introductions SET state='requested',shared=p_shared,updated_at=now() WHERE id=p_id;
   ELSIF p_action='accept' AND p_actor=target AND i.state='requested' THEN
     PERFORM pg_advisory_xact_lock(hashtextextended(least(target,i.traveler)::text||greatest(target,i.traveler)::text,4047));
     SELECT mt.id INTO th FROM public.message_threads mt JOIN public.message_thread_members a ON a.thread_id=mt.id AND a.user_id=target AND a.left_at IS NULL
       JOIN public.message_thread_members t ON t.thread_id=mt.id AND t.user_id=i.traveler AND t.left_at IS NULL
       WHERE mt.thread_type='direct' AND mt.status='active' AND NOT EXISTS(SELECT FROM public.message_thread_members others WHERE others.thread_id=mt.id AND others.user_id NOT IN (target,i.traveler))
       ORDER BY mt.created_at,mt.id LIMIT 1;
     IF th IS NULL THEN
       INSERT INTO public.message_threads(thread_type,created_by,status) VALUES('direct',p_actor,'active') RETURNING id INTO th;
       INSERT INTO public.message_thread_members(thread_id,user_id) VALUES(th,i.traveler),(th,target);
     END IF;
     UPDATE public.rab_introductions SET state='introduced',thread_id=th,updated_at=now() WHERE id=p_id;
   ELSIF NOT (p_action='suggest' AND p_actor=i.sponsor AND i.booking_id=p_booking AND i.recipient=p_recipient AND i.market=p_market AND i.service=p_service
      OR p_action='accept' AND p_actor=target AND i.state='introduced') THEN RAISE EXCEPTION 'intro_changed'; END IF;
 END IF;
 SELECT * INTO STRICT i FROM public.rab_introductions WHERE id=p_id;
 RETURN jsonb_build_object('id',i.id,'state',i.state,'threadId',CASE WHEN p_actor IN (target,i.traveler) THEN i.thread_id END);
END $$;
REVOKE ALL ON FUNCTION public.rab_open_gap(uuid,uuid,uuid,bigint,text,timestamptz,timestamptz,jsonb),public.rab_market_offer_terms(uuid,uuid),
 public.rab_check_gap_plan(),public.rab_gap_booking_guard(),public.rab_intro_action(uuid,uuid,uuid,uuid,text,text,text,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_open_gap(uuid,uuid,uuid,bigint,text,timestamptz,timestamptz,jsonb),public.rab_market_offer_terms(uuid,uuid),
 public.rab_intro_action(uuid,uuid,uuid,uuid,text,text,text,jsonb) TO service_role;
COMMIT;
