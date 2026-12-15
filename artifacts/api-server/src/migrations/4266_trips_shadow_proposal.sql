BEGIN;
-- Trips supplies an immutable, expiring full-group review, including the named
-- attendees and payer allocations. Revoke by deleting it. Replacements get new IDs.
CREATE TABLE public.event_trips_group_reviews (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 context_id uuid NOT NULL REFERENCES public.event_menu_contexts ON DELETE CASCADE,
 candidate uuid NOT NULL, trip uuid NOT NULL REFERENCES public.trips ON DELETE CASCADE,
 trip_version bigint NOT NULL CHECK (trip_version>=0),
 observed_s bigint NOT NULL, expires_s bigint NOT NULL CHECK (expires_s>observed_s),
 scenario jsonb NOT NULL CHECK (jsonb_typeof(scenario)='object'
   AND jsonb_typeof(scenario->'participants') IS NOT DISTINCT FROM 'array'
   AND jsonb_array_length(scenario->'participants') BETWEEN 1 AND 16
   AND octet_length(scenario::text)<=1048576),
 UNIQUE(context_id,candidate)
);
CREATE TABLE public.event_trips_shadow_proposals (
 response uuid REFERENCES public.event_menu_legacy_responses ON DELETE CASCADE,
 item uuid NOT NULL, review uuid NOT NULL REFERENCES public.event_trips_group_reviews ON DELETE CASCADE,
 envelope jsonb NOT NULL, PRIMARY KEY(response,item)
);
CREATE INDEX event_trips_reviews_trip ON public.event_trips_group_reviews(trip);
CREATE INDEX event_trips_proposals_review ON public.event_trips_shadow_proposals(review);
ALTER TABLE public.event_trips_group_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_trips_shadow_proposals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.event_trips_group_reviews,public.event_trips_shadow_proposals FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,DELETE ON public.event_trips_group_reviews TO service_role;
GRANT SELECT,INSERT ON public.event_trips_shadow_proposals TO service_role;

CREATE FUNCTION public.issue_event_trips_proposals(v uuid,d uuid,b uuid,proposals jsonb,versions jsonb)
RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 INSERT INTO public.event_trips_shadow_proposals(response,item,review,envelope)
 SELECT r.id,g.candidate,g.id,p FROM public.event_menu_legacy_responses r
 JOIN public.event_menu_contexts c ON c.viewer=r.viewer AND c.device_session=r.device AND c.session_id=r.session_id
  AND c.surface=r.surface AND c.trip IS NOT DISTINCT FROM r.trip AND lower(c.city)=lower(r.city)
 JOIN public.event_trips_group_reviews g ON g.context_id=c.id AND (c.trip IS NULL OR c.trip=g.trip)
 JOIN public.trips t ON t.id=g.trip AND t.version=g.trip_version
 JOIN public.events e ON e.id=g.candidate AND e.updated_at=(versions->>e.id::text)::timestamptz
 CROSS JOIN LATERAL jsonb_array_elements(proposals) p
 WHERE r.viewer=v AND r.device=d AND r.id=b AND g.candidate=ANY(r.items)
 AND p->>'candidate_id'=g.candidate::text AND p->>'viewer_id'=v::text AND p->>'request_id'=c.id::text
 AND p->>'session_id'=c.session_id::text AND g.observed_s<=(p->>'issued_s')::bigint
 AND statement_timestamp()<least(r.expires,to_timestamp(g.expires_s),to_timestamp((p->>'expires_s')::bigint))
 ON CONFLICT(response,item) DO NOTHING;
$$;

CREATE FUNCTION public.read_event_trips_proposal(v uuid,d uuid,b uuid,i uuid,at_s bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH authorized AS MATERIALIZED (
 SELECT r.surface,r.trip,r.city,g.scenario,g.id review,p.envelope
 FROM public.event_trips_shadow_proposals p
 JOIN public.event_menu_legacy_responses r ON r.id=p.response AND r.viewer=v AND r.device=d
 JOIN public.event_trips_group_reviews g ON g.id=p.review
 JOIN public.trips t ON t.id=g.trip AND t.version=g.trip_version
 WHERE p.response=b AND p.item=i AND to_timestamp(at_s)<r.expires
 AND at_s>=g.observed_s AND at_s<least(g.expires_s,(p.envelope->>'expires_s')::bigint)
 AND EXISTS(SELECT FROM jsonb_array_elements(g.scenario->'participants') a WHERE a->>'id'=v::text)
 AND NOT EXISTS(SELECT FROM jsonb_array_elements(g.scenario->'participants') a
   WHERE NOT EXISTS(SELECT FROM public.trip_members m JOIN public.profiles u ON u.id=m.user_id AND u.account_status='active'
     WHERE m.trip_id=t.id AND m.user_id::text=a->>'id' AND m.status='accepted' AND m.role IN ('owner','member')
     AND m.permissions->>'access' IS DISTINCT FROM 'retained_record_only'
     AND NOT EXISTS(SELECT FROM public.blocks x WHERE (x.blocker_id,x.blocked_id) IN ((v,m.user_id),(m.user_id,v)))))
 ), current_menu AS MATERIALIZED (
 SELECT a.*,public.read_discovery_menu_shadow(v,d,surface,trip,city,at_s) j FROM authorized a
 )
 SELECT jsonb_build_object('review',review,'proposal',envelope,'candidate',candidate,
   'context',(j->'context')||jsonb_build_object('routes',jsonb_build_object(candidate->>'place_id',
     j->'context'->'routes'->(candidate->>'place_id'))),'scenario',scenario||jsonb_build_object('now',at_s))
 FROM current_menu CROSS JOIN LATERAL jsonb_array_elements(j->'candidates') candidate
 WHERE candidate->>'candidate_id'=i::text AND j->'context'->'routes' ? (candidate->>'place_id')
 AND j#>>'{context,request_id}'=envelope->>'request_id' AND j#>>'{context,session_id}'=envelope->>'session_id';
$$;
REVOKE ALL ON FUNCTION public.issue_event_trips_proposals(uuid,uuid,uuid,jsonb,jsonb),
 public.read_event_trips_proposal(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.issue_event_trips_proposals(uuid,uuid,uuid,jsonb,jsonb),
 public.read_event_trips_proposal(uuid,uuid,uuid,uuid,bigint) TO service_role;
COMMIT;
