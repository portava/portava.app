-- Server-owned declarations for facts absent from Events and route_legs. No
-- seeds. Existing owners still supply the mutable event, seats and directions.
BEGIN;
CREATE TABLE public.event_menu_contexts (
  id uuid PRIMARY KEY, session_id uuid NOT NULL, device_session uuid NOT NULL, viewer uuid NOT NULL REFERENCES public.profiles ON DELETE CASCADE,
  surface text NOT NULL CHECK (surface IN ('pulse','trip_planning')),
  trip uuid REFERENCES public.trips ON DELETE CASCADE, city text NOT NULL, origin uuid NOT NULL REFERENCES public.places ON DELETE CASCADE,
  starts_s bigint NOT NULL, ends_s bigint NOT NULL, observed_s bigint NOT NULL, until_s bigint NOT NULL,
  budget_minor bigint NOT NULL CHECK (budget_minor >= 0), currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  party integer NOT NULL CHECK (party BETWEEN 1 AND 32), menu_size integer NOT NULL CHECK (menu_size BETWEEN 1 AND 8),
  interests jsonb NOT NULL, requirements text[] NOT NULL, seen_ids uuid[] NOT NULL, hidden_ids uuid[] NOT NULL,
  CHECK ((surface = 'pulse') = (trip IS NULL)), CHECK (ends_s > starts_s AND until_s > observed_s)
);
CREATE INDEX event_menu_context_scope ON public.event_menu_contexts(viewer,device_session,surface,trip,lower(city));
CREATE TABLE public.event_menu_source_terms (
  event_id uuid PRIMARY KEY REFERENCES public.events ON DELETE CASCADE, event_updated_at timestamptz NOT NULL,
  place_id uuid NOT NULL REFERENCES public.places ON DELETE CASCADE, revision bigint NOT NULL CHECK (revision > 0),
  observed_s bigint NOT NULL, until_s bigint NOT NULL CHECK (until_s > observed_s),
  safety text NOT NULL CHECK (safety IN ('PASS','FAIL','UNKNOWN')), categories text[] NOT NULL,
  requirements text[] NOT NULL, quality_bp integer NOT NULL CHECK (quality_bp BETWEEN 0 AND 10000),
  exposures bigint NOT NULL CHECK (exposures >= 0), successes bigint NOT NULL CHECK (successes BETWEEN 0 AND exposures),
  trend_bp integer NOT NULL CHECK (trend_bp BETWEEN 0 AND 10000),
  quoted_minor bigint CHECK (quoted_minor >= 0), quoted_currency text, quoted_party integer CHECK (quoted_party BETWEEN 1 AND 32),
  receipt text NOT NULL CHECK (btrim(receipt) <> '')
);
-- Fare is the attested round-trip amount for this context's party and exact legs.
CREATE TABLE public.event_menu_route_terms (
  context_id uuid REFERENCES public.event_menu_contexts ON DELETE CASCADE, place_id uuid REFERENCES public.places ON DELETE CASCADE,
  outward uuid NOT NULL REFERENCES public.route_legs ON DELETE CASCADE, homeward uuid NOT NULL REFERENCES public.route_legs ON DELETE CASCADE,
  out_provider text NOT NULL, return_provider text NOT NULL, out_mode text NOT NULL, return_mode text NOT NULL,
  plan_updated_at timestamptz NOT NULL,
  out_seconds integer NOT NULL CHECK (out_seconds >= 0), return_seconds integer NOT NULL CHECK (return_seconds >= 0),
  cost_minor bigint NOT NULL CHECK (cost_minor >= 0), currency text NOT NULL, party integer NOT NULL,
  observed_s bigint NOT NULL, until_s bigint NOT NULL CHECK (until_s > observed_s), receipt text NOT NULL CHECK (btrim(receipt) <> ''),
  PRIMARY KEY(context_id,place_id), CHECK (outward <> homeward)
);
-- A scoped grant binds the permitted history projection to its receipt. General
-- Compass preferences alone cannot authorize history on either event surface.
CREATE TABLE public.event_menu_history_grants (
  viewer uuid REFERENCES public.profiles ON DELETE CASCADE, surface text CHECK (surface IN ('pulse','trip_planning')),
  granted_s bigint NOT NULL, until_s bigint NOT NULL CHECK (until_s > granted_s), revoked_at timestamptz,
  receipt text NOT NULL CHECK (btrim(receipt) <> ''), interests jsonb NOT NULL, PRIMARY KEY(viewer,surface)
);
ALTER TABLE public.event_menu_contexts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_menu_source_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_menu_route_terms ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_menu_history_grants ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_menu_contexts, public.event_menu_source_terms, public.event_menu_route_terms, public.event_menu_history_grants
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.event_menu_contexts, public.event_menu_source_terms, public.event_menu_route_terms, public.event_menu_history_grants TO service_role;

-- A single statement snapshot. The caller supplies only the authenticated
-- scope, already-authorized candidate IDs and the server's evaluation clock.
CREATE FUNCTION public.read_event_menu_shadow(p_viewer uuid,p_device uuid,p_surface text,p_trip uuid,p_city text,p_events uuid[],p_versions jsonb,p_now bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public AS $$
WITH active_context AS (
 SELECT c.*, count(*) OVER () AS matches FROM public.event_menu_contexts c
 WHERE c.viewer=p_viewer AND c.device_session=p_device AND c.surface=p_surface AND c.trip IS NOT DISTINCT FROM p_trip AND (p_city IS NULL OR lower(c.city)=lower(p_city))
 AND p_now>=c.observed_s AND p_now<c.until_s AND p_now<c.ends_s AND cardinality(p_events)<=256
 AND (c.trip IS NULL OR EXISTS(SELECT FROM public.trips t JOIN public.trip_members m ON m.trip_id=t.id
   WHERE t.id=c.trip AND lower(t.destination_city)=lower(c.city) AND m.user_id=c.viewer AND m.status='accepted' AND m.role IN ('owner','member')))
), ctx AS (SELECT * FROM active_context WHERE matches=1),
event_rows AS (
 SELECT e.*, s.place_id,s.revision,s.observed_s,s.until_s,s.safety,s.categories,s.requirements,s.quality_bp,
   s.exposures,s.successes,s.trend_bp,s.quoted_minor,s.quoted_currency,s.quoted_party,ids.ord,
   CASE WHEN e.max_attendees IS NOT NULL THEN greatest(0,e.max_attendees -
       (SELECT count(*) FROM public.event_rsvps r WHERE r.event_id=e.id AND r.status='going') -
       (SELECT count(*) FROM public.event_waitlist w WHERE w.event_id=e.id AND w.offer_expires_at>to_timestamp(p_now))) END AS seats,
   e.host_id=p_viewer OR EXISTS(SELECT FROM public.user_friendships f WHERE (f.user_a,f.user_b) IN ((p_viewer,e.host_id),(e.host_id,p_viewer))) AS friend_access
 FROM unnest(p_events) WITH ORDINALITY ids(id,ord) JOIN public.events e ON e.id=ids.id
 JOIN public.event_menu_source_terms s ON s.event_id=e.id AND s.event_updated_at=e.updated_at
 WHERE e.visibility IN ('public','friends_only') AND e.state NOT IN ('draft','cancelled','archived')
 AND e.updated_at=(p_versions->>e.id::text)::timestamptz
 AND e.starts_at IS NOT NULL AND e.ends_at>e.starts_at
 AND NOT EXISTS(SELECT FROM public.event_roles b WHERE b.event_id=e.id AND b.user_id=p_viewer AND b.role='banned')
), routes AS (
 SELECT q.place_id,jsonb_build_object('origin_id',c.origin,'out_s',o.duration_seconds,'return_s',h.duration_seconds,
   'cost_minor',q.cost_minor,'observed_s',q.observed_s,'valid_until_s',q.until_s) AS terms
 FROM ctx c JOIN public.event_menu_route_terms q ON q.context_id=c.id
 JOIN public.route_legs o ON o.id=q.outward JOIN public.route_legs h ON h.id=q.homeward AND h.route_plan_id=o.route_plan_id
 JOIN public.route_plans p ON p.id=o.route_plan_id AND p.owner_user_id=c.viewer AND p.trip_id IS NOT DISTINCT FROM c.trip
 JOIN public.route_stops f ON f.id=o.from_stop_id AND f.route_plan_id=p.id
 JOIN public.route_stops t ON t.id=o.to_stop_id AND t.route_plan_id=p.id
 WHERE p.status IN ('draft','active') AND NOT p.is_approximated AND NOT o.is_approximated AND NOT h.is_approximated
 AND p.updated_at=q.plan_updated_at AND o.provider=q.out_provider AND h.provider=q.return_provider
 AND o.mode::text=q.out_mode AND h.mode::text=q.return_mode
 AND nullif(btrim(o.provider),'') IS NOT NULL AND lower(btrim(o.provider))<>'approximated'
 AND nullif(btrim(h.provider),'') IS NOT NULL AND lower(btrim(h.provider))<>'approximated'
 AND f.source_type='place' AND t.source_type='place' AND f.source_id=c.origin::text AND t.source_id=q.place_id::text
 AND h.from_stop_id=t.id AND h.to_stop_id=f.id AND o.duration_seconds=q.out_seconds AND h.duration_seconds=q.return_seconds
 AND q.party=c.party AND q.currency=c.currency AND q.place_id IN (SELECT place_id FROM event_rows)
), candidates AS (
 SELECT e.ord,jsonb_build_object(
 'candidate_id',e.id,'kind','outing','creator_id',e.host_id,'place_id',e.place_id,'trail_id',NULL,'city_id',lower(e.city),
 'categories',e.categories,'cost_minor',CASE WHEN e.price_type='free' THEN 0 ELSE e.quoted_minor END,
 'currency',CASE WHEN e.price_type='free' THEN c.currency ELSE e.quoted_currency END,
 'duration_s',ceil(extract(epoch FROM e.ends_at))-floor(extract(epoch FROM e.starts_at)),
 'available_from_s',ceil(extract(epoch FROM e.starts_at)), 'available_until_s',floor(extract(epoch FROM e.ends_at)),
 'capacity',e.seats,'availability',CASE WHEN e.state='open' AND NOT e.rsvp_closed THEN 'PASS' ELSE 'FAIL' END,
 'safety',e.safety,'visibility',CASE WHEN e.visibility='public' THEN 'public' ELSE 'restricted' END,
 'allowed_viewers',CASE WHEN e.visibility='friends_only' AND e.friend_access THEN ARRAY[p_viewer] ELSE ARRAY[]::uuid[] END,
 'verified_requirements',e.requirements,'quality_bp',e.quality_bp,
 'source',jsonb_build_object('revision',e.revision,'observed_s',e.observed_s,'valid_until_s',e.until_s),
 'evidence',jsonb_build_object('exposures',e.exposures,'successes',e.successes,'trend_bp',e.trend_bp)) AS item
 FROM event_rows e CROSS JOIN ctx c
 WHERE e.price_type='free' OR (e.price_type='external' AND e.quoted_minor IS NOT NULL AND e.quoted_currency IS NOT NULL AND e.quoted_party=c.party)
), blocks_for_menu AS (
 SELECT DISTINCT e.host_id FROM event_rows e JOIN public.blocks b ON
 (b.blocker_id,b.blocked_id) IN ((p_viewer,e.host_id),(e.host_id,p_viewer))
)
SELECT CASE WHEN (SELECT count(*) FROM candidates)<>cardinality(p_events) THEN NULL ELSE jsonb_build_object(
 'city',p_city,'tripId',c.trip,'candidates',coalesce((SELECT jsonb_agg(item ORDER BY ord) FROM candidates),'[]'),
 'context',jsonb_build_object('viewer_id',c.viewer,'request_id',c.id,'session_id',c.session_id,
 'now_s',p_now,'surface',c.surface,'city_id',lower(c.city),'origin_id',c.origin,'window_start_s',greatest(p_now,c.starts_s),
 'window_end_s',c.ends_s,'budget_minor',c.budget_minor,'currency',c.currency,'party_size',c.party,'k',c.menu_size,
 'session_interests',c.interests,'history_interests',coalesce(g.interests,'{}'),'personalization_consent',g.viewer IS NOT NULL,
 'seen_ids',c.seen_ids,'hidden_ids',c.hidden_ids,'blocked_creators',coalesce((SELECT jsonb_agg(host_id ORDER BY host_id) FROM blocks_for_menu),'[]'),
 'requirements',c.requirements,'routes',coalesce((SELECT jsonb_object_agg(place_id,terms) FROM routes),'{}'),'trail_id',NULL)) END
FROM ctx c LEFT JOIN public.compass_settings prefs ON prefs.user_id=c.viewer
LEFT JOIN public.event_menu_history_grants g ON g.viewer=c.viewer AND g.surface=c.surface AND prefs.use_history IS TRUE
AND g.granted_s<=p_now AND p_now<g.until_s AND g.revoked_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_event_menu_shadow(uuid,uuid,text,uuid,text,uuid[],jsonb,bigint) TO service_role;
COMMIT;
