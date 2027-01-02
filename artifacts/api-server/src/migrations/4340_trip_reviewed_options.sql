BEGIN;
-- Compare only independently published group reviews for the same planning
-- session. The whole Trail still owns its routes, calendar and spending limits.
-- An activity projection confers no authority to book or change the approved trip.
CREATE FUNCTION public.reviewed_trail_options(actor uuid, device uuid, item uuid, version_id uuid, t bigint)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 WITH base AS MATERIALIZED (
   SELECT j AS job, r.context_id, r.attendees, r.payers, r.trip
   FROM public.ready_whole_trail(actor,device,item,version_id,t,true,true) j
   JOIN public.trail_itinerary_requests r ON r.id=(j->>'request')::uuid
   WHERE j->>'version'=version_id::text
 ), pending AS MATERIALIZED (
   SELECT r.id AS review,g.id,g.observed_s,g.expires_s,g.scenario->'activities'->0 AS activity,
          CASE WHEN r.native_kind IS NULL THEN e.receipt ELSE v.terms->>'receipt' END AS receipt
   FROM base b
   JOIN public.trip_group_review_requests r ON r.context_id=b.context_id AND r.trip=b.trip
     AND r.viewer=actor AND r.active AND r.candidate<>item
   JOIN public.event_trips_group_reviews g ON g.owner_request=r.id AND g.context_id=b.context_id
     AND g.trip=b.trip AND g.candidate=r.candidate AND g.trip_version=r.trip_version
   LEFT JOIN public.event_menu_source_terms e ON r.native_kind IS NULL AND e.event_id=r.candidate
     AND e.revision=(r.terms->>'source_revision')::bigint
   LEFT JOIN public.discovery_menu_visits v ON v.kind=r.native_kind AND v.object_id=r.candidate
     AND v.revision=(r.terms->>'source_revision')::bigint
   WHERE actor=ANY(b.payers) AND g.observed_s<=t AND t<g.expires_s AND g.scenario->>'id'=r.id::text
     AND jsonb_array_length(g.scenario->'activities')=1
     AND r.terms->'attendees' @> to_jsonb(b.attendees) AND to_jsonb(b.attendees) @> (r.terms->'attendees')
     AND NOT EXISTS (SELECT FROM jsonb_object_keys(r.terms->'shares') payer WHERE NOT payer::uuid=ANY(b.payers))
     AND r.source#>>'{candidate,safety}'='PASS' AND r.source#>>'{candidate,availability}'='PASS'
     AND r.source#>>'{candidate,capacity}' IS NOT NULL
     AND v.terms#>'{booking_service,movement}' IS NULL
     AND NOT EXISTS (SELECT FROM jsonb_array_elements(g.scenario->'participants') participant
       LEFT JOIN jsonb_array_elements(b.job->'people') person ON person->>'id'=participant->>'id'
       WHERE participant->>'calendar_complete' IS DISTINCT FROM 'true'
          OR participant->>'recurrence_complete' IS DISTINCT FROM 'true'
          OR participant->'commitments' IS DISTINCT FROM
            ((person#>'{calendar,commitments}') || (person#>'{facts,commitments}'))
          OR participant#>'{origin,ready_at}' IS DISTINCT FROM person#>'{facts,ready_at}'
          OR participant#>'{endpoint,deadline}' IS DISTINCT FROM person#>'{facts,deadline}'
          OR participant#>'{origin,confirmed}' IS DISTINCT FROM person#>'{facts,origin_confirmed}'
          OR participant#>'{endpoint,prep}' IS DISTINCT FROM person#>'{facts,endpoint_prep}'
          OR participant#>'{endpoint,access}' IS DISTINCT FROM person#>'{facts,endpoint_access}'
          OR participant->'walk_limit' IS DISTINCT FROM person#>'{facts,walk_limit}'
          OR participant->'modes' IS DISTINCT FROM person#>'{facts,modes}'
          OR participant->'requirements' IS DISTINCT FROM person#>'{facts,requirements}')
     AND NOT EXISTS (SELECT FROM jsonb_array_elements(b.job#>'{binding,stops}') s
       WHERE s->>'place'=r.candidate::text OR s->>'source_receipt'=coalesce(e.receipt,v.terms->>'receipt'))
   ORDER BY r.candidate LIMIT 9
 ), checked AS (
   SELECT p.id, r.id AS owner_request,r.generation,p.observed_s,p.expires_s,p.activity ||
     jsonb_build_object('source_revision',r.terms->'source_revision','source_receipt',p.receipt,
       'quote',r.terms->'quote','valid_until',least(p.expires_s,(p.activity->>'valid_until')::bigint)) AS visit
   FROM pending p JOIN public.trip_group_review_requests r ON r.id=p.review
   WHERE (SELECT count(*) FROM pending)<=8 AND p.receipt IS NOT NULL
     AND p.activity->>'id'=r.candidate::text AND p.activity->'attendees'=r.terms->'attendees'
     AND public.trip_group_review_current(r,t)
     AND NOT EXISTS (SELECT FROM unnest(r.members) person_id
       LEFT JOIN public.trip_group_review_responses a ON a.request=r.id AND a.person=person_id
       WHERE a.facts IS NULL OR a.native_calendar IS DISTINCT FROM public.trip_group_review_calendar(r,person_id,a.facts)
         OR ((coalesce((r.terms->'shares'->>person_id::text)::bigint,0)>0
           OR (person_id=actor AND (r.terms->>'fare_minor')::bigint>0))
           AND a.approved_generation IS DISTINCT FROM r.generation))
 )
 SELECT jsonb_build_object('scope',jsonb_build_object('trip',b.trip,'request',b.job->'request',
   'version',version_id,'generation',b.job->'generation','quote',b.job->'quote','surface',b.job#>'{binding,surface}'),
   'complete',(SELECT count(*) FROM pending)<=8,
   'reviews',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.visit->>'id') FROM checked c),'[]'::jsonb))
 FROM base b;
$$;
REVOKE ALL ON FUNCTION public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint) TO service_role;
COMMIT;
