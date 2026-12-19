BEGIN;
-- The organizer can propose only one of their own current route plans and menu sessions.
CREATE FUNCTION public.trail_review_choices(actor uuid,device uuid,target uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH available AS MATERIALIZED (
   SELECT c.id context,c.surface,c.party,c.starts_s,c.ends_s,l.id layout,tr.id trail,tr.title,p.id plan,
     (SELECT jsonb_agg(jsonb_build_object('id',pl.id,'name',pl.name) ORDER BY pos)
        FROM unnest(l.places) WITH ORDINALITY visit(place,pos) JOIN public.places pl ON pl.id=visit.place) stops,
     (SELECT r.id FROM public.trail_itinerary_requests r WHERE r.active AND r.context_id=c.id
        AND r.binding->>'trail'=l.trail::text) replaces,
     l.places
   FROM public.event_menu_contexts c JOIN public.trips trip ON trip.id=target AND lower(trip.destination_city)=lower(c.city)
   JOIN public.route_plans p ON p.owner_user_id=actor AND p.trip_id=target AND p.status IN ('draft','active') AND p.is_approximated IS FALSE
   JOIN LATERAL (SELECT array_agg(s.source_id::text ORDER BY s.order_index) sequence FROM public.route_stops s WHERE s.route_plan_id=p.id
     HAVING bool_and(s.source_type='place' AND s.source_id IS NOT NULL AND s.checkpoint_status='pending')
       AND count(*)=count(DISTINCT s.order_index)) route ON true
   JOIN public.trail_itinerary_layouts l ON l.current AND route.sequence=ARRAY[c.origin::text]||l.places::text[]||c.origin::text
   JOIN public.trails tr ON tr.id=l.trail AND (tr.destination IS NULL OR lower(tr.destination)=lower(c.city))
   WHERE c.viewer=actor AND c.device_session=device AND (c.trip IS NULL OR c.trip=target)
     AND c.observed_s<=extract(epoch FROM statement_timestamp()) AND extract(epoch FROM statement_timestamp())<least(c.until_s,c.ends_s)
     AND (public.read_trail_layout(actor,tr.id)->'places')=to_jsonb(l.places)
     AND public.trail_stop_is_public(c.origin) AND NOT (c.hidden_ids && (l.places||c.origin||tr.id))
     AND NOT EXISTS(SELECT FROM unnest(l.places) pl WHERE public.trip_group_review_members_ok(target,pl,ARRAY[actor]) IS NOT TRUE)
   ORDER BY c.ends_s,l.id,p.id,c.id LIMIT 21
 ), choices AS (
   SELECT a.*, (SELECT jsonb_build_object('stops',coalesce(r.binding->'stop_attendees',
        (SELECT jsonb_agg(to_jsonb(r.attendees) ORDER BY i) FROM generate_series(1,cardinality(a.places)) i)),
       'legs',coalesce(r.binding->'leg_passengers',(SELECT jsonb_agg(to_jsonb(r.attendees) ORDER BY i) FROM generate_series(0,cardinality(a.places)) i)),
       'payers',r.payers) FROM public.trail_itinerary_requests r WHERE r.id=a.replaces AND r.layout=a.layout AND r.plan=a.plan
        AND public.trail_request_current(r,floor(extract(epoch FROM statement_timestamp()))::bigint)) previous,
    (SELECT jsonb_agg(jsonb_build_object('id',m.user_id,'name',profile.display_name) ORDER BY m.user_id)
    FROM public.trip_members m JOIN public.profiles profile ON profile.id=m.user_id
    WHERE m.trip_id=target AND NOT EXISTS(SELECT FROM unnest(a.places) place
      WHERE public.trip_group_review_members_ok(target,place,ARRAY[actor,m.user_id]) IS NOT TRUE)
    AND NOT EXISTS(SELECT FROM public.blocks b JOIN public.trails tr ON tr.id=a.trail
      WHERE (b.blocker_id,b.blocked_id) IN ((m.user_id,tr.created_by),(tr.created_by,m.user_id)))) members
   FROM available a ORDER BY a.ends_s,a.layout,a.plan,a.context LIMIT 20
 )
 SELECT jsonb_build_object('choices',coalesce((SELECT jsonb_agg(to_jsonb(ch)-'places' ORDER BY ends_s,layout,plan,context) FROM choices ch),'[]'),
   'truncated',(SELECT count(*)>20 FROM available));
$$;
REVOKE ALL ON FUNCTION public.trail_review_choices(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.trail_review_choices(uuid,uuid,uuid) TO service_role;
COMMIT;
