BEGIN;
ALTER TABLE public.rent_buddy_bookings ADD COLUMN rab_agenda_revision integer NOT NULL DEFAULT 0;
ALTER TABLE public.rent_buddy_route_change_requests ADD COLUMN rab_base_revision integer,
  ADD COLUMN rab_generation integer;
-- Preserve proposals drafted against the current route before versioning was introduced.
UPDATE public.rent_buddy_route_change_requests r SET rab_base_revision=0,rab_generation=b.rab_generation
FROM public.rent_buddy_bookings b WHERE r.booking_id=b.id AND coalesce(r.traveler_response,'pending')='pending'
  AND b.status IN ('scheduled','confirmed','in_progress','pending','requested') AND r.old_stops_json IS NOT DISTINCT FROM b.route_plan;
CREATE FUNCTION public.rab_session_agenda(p_actor uuid,p_booking uuid,p_action text,
  p_revision integer,p_generation integer,p_stops jsonb,p_change uuid,p_reason text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SET search_path=pg_catalog,public AS $$
DECLARE b public.rent_buddy_bookings; proposal public.rent_buddy_route_change_requests; provider uuid;
  pending jsonb; stops jsonb;
BEGIN
  SELECT * INTO b FROM public.rent_buddy_bookings WHERE id=p_booking FOR UPDATE;
  SELECT user_id INTO provider FROM public.rent_buddy_profiles WHERE id=b.buddy_id;
  IF b.id IS NULL OR p_actor IS NULL OR (p_actor IS DISTINCT FROM b.traveler_id AND p_actor IS DISTINCT FROM provider)
    THEN RAISE EXCEPTION 'agenda_not_found'; END IF;
  IF b.rab_quote_retired OR (b.status NOT IN ('scheduled','confirmed','in_progress') AND
    (b.rab_quote_version IS NOT NULL OR b.status NOT IN ('pending','requested')))
    THEN RAISE EXCEPTION 'agenda_closed'; END IF;
  IF p_action <> 'read' AND (p_generation IS DISTINCT FROM b.rab_generation OR p_revision IS DISTINCT FROM b.rab_agenda_revision)
    THEN RAISE EXCEPTION 'agenda_changed'; END IF;
  IF p_action='initial' THEN
    IF p_actor IS DISTINCT FROM provider OR b.rab_quote_version IS NOT NULL OR b.status NOT IN ('pending','requested')
      THEN RAISE EXCEPTION 'agenda_forbidden'; END IF;
    stops:=p_stops;
  ELSIF p_action='propose' THEN
    IF jsonb_typeof(p_stops) IS DISTINCT FROM 'array' OR jsonb_array_length(p_stops) NOT BETWEEN 1 AND 24
      THEN RAISE EXCEPTION 'invalid_agenda'; END IF;
    SELECT * INTO proposal FROM public.rent_buddy_route_change_requests WHERE booking_id=b.id AND requested_by=p_actor
      AND rab_base_revision=p_revision AND rab_generation=p_generation AND new_stops_json=p_stops
      AND reason IS NOT DISTINCT FROM p_reason AND coalesce(traveler_response,'pending')='pending' ORDER BY created_at,id LIMIT 1;
    IF NOT FOUND THEN
      INSERT INTO public.rent_buddy_route_change_requests(booking_id,requested_by,old_stops_json,new_stops_json,rab_base_revision,rab_generation,reason)
        VALUES(b.id,p_actor,b.route_plan,p_stops,p_revision,p_generation,p_reason) RETURNING * INTO proposal;
    END IF;
  ELSIF p_action IN ('approve','decline') THEN
    IF p_actor<>b.traveler_id THEN RAISE EXCEPTION 'agenda_forbidden'; END IF;
    SELECT * INTO proposal FROM public.rent_buddy_route_change_requests
      WHERE id=p_change AND booking_id=b.id AND rab_base_revision=p_revision AND rab_generation=p_generation
        AND coalesce(traveler_response,'pending')='pending' FOR UPDATE;
    IF NOT FOUND OR proposal.old_stops_json IS DISTINCT FROM b.route_plan THEN RAISE EXCEPTION 'agenda_changed'; END IF;
    UPDATE public.rent_buddy_route_change_requests SET traveler_response=CASE WHEN p_action='approve' THEN 'approved' ELSE 'declined' END,
      responded_at=now() WHERE id=p_change;
    IF p_action='approve' THEN
      stops:=proposal.new_stops_json;
    END IF;
  ELSIF p_action<>'read' THEN RAISE EXCEPTION 'invalid_agenda'; END IF;
  IF stops IS NOT NULL THEN
      DELETE FROM public.rent_buddy_route_stops WHERE booking_id=b.id;
      INSERT INTO public.rent_buddy_route_stops(booking_id,stop_order,name,notes,eta,lat,lng)
        SELECT b.id,i,coalesce(s->>'name',s->>'location'),coalesce(s->>'notes',s->>'description'),(s->>'eta')::time,
          (s->>'lat')::double precision,(s->>'lng')::double precision FROM jsonb_array_elements(stops) WITH ORDINALITY v(s,i);
      UPDATE public.rent_buddy_bookings SET route_plan=stops,rab_agenda_revision=rab_agenda_revision+1,updated_at=now()
        WHERE id=b.id RETURNING * INTO b;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('id',id,'stops',new_stops_json) ORDER BY created_at,id),'[]') INTO pending
    FROM public.rent_buddy_route_change_requests WHERE booking_id=b.id AND rab_base_revision=b.rab_agenda_revision
      AND rab_generation=b.rab_generation AND coalesce(traveler_response,'pending')='pending';
  RETURN jsonb_build_object('changeId',proposal.id,'revision',b.rab_agenda_revision,'generation',b.rab_generation,'stops',coalesce(b.route_plan,'[]'),
    'proposals',pending,'canApprove',p_actor=b.traveler_id);
END;
$$;
REVOKE ALL ON FUNCTION public.rab_session_agenda(uuid,uuid,text,integer,integer,jsonb,uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.rab_session_agenda(uuid,uuid,text,integer,integer,jsonb,uuid,text) TO service_role;
COMMIT;
