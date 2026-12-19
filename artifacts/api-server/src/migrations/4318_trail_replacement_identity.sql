BEGIN;
-- Reuse the same predicate during registration, funding, dispatch and departure.
-- A fresh operation ID cannot turn an old quote, booking or outing into a
-- replacement. Keep historical rows intact. Missing evidence requires review.
-- CREATE OR REPLACE retains the original function identity and execution ACL.
CREATE OR REPLACE FUNCTION public.trail_mixed_matches(x public.trail_mixed_recoveries,plan jsonb,n jsonb) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,public AS $$
 SELECT (x.previous IS NULL OR EXISTS (
   SELECT 1
   FROM public.trail_mixed_recoveries prior
   JOIN public.trail_itinerary_versions old_split ON old_split.id=prior.version
   JOIN public.trail_itinerary_quotes old_quote ON old_quote.id=old_split.quote AND old_quote.request=prior.request
   JOIN public.trail_itinerary_requests old_request ON old_request.id=prior.request AND old_request.trip=prior.trip
   JOIN public.trail_itinerary_requests candidate ON candidate.id=x.request AND candidate.trip=x.trip
   JOIN public.trail_itinerary_versions split ON split.id=x.version AND split.current AND split.generation=x.generation
   JOIN public.trail_itinerary_quotes quote ON quote.id=split.quote AND quote.request=candidate.id AND quote.current
   JOIN public.rab_owner_operations old_buddy ON old_buddy.id=prior.rab
   JOIN public.rab_owner_operations buddy ON buddy.id=x.rab
   JOIN public.roam_core_jobs old_job ON old_job.operation=prior.roam
   JOIN public.roam_core_jobs job ON job.operation=x.roam
   JOIN public.roam_trip_links old_link ON old_link.id=old_job.link
   JOIN public.roam_trip_links link ON link.id=job.link
   WHERE prior.id=x.previous AND prior.trip=x.trip AND prior.organizer=x.organizer
     AND candidate.active AND candidate.viewer=x.organizer
     AND ((prior.request=x.request AND prior.stop=x.stop AND NOT old_quote.current)
       OR (candidate.previous=old_request.id AND NOT old_request.active))
     AND old_quote.id<>quote.id AND old_split.id<>split.id
     AND old_buddy.booking_id<>buddy.booking_id AND old_link.id<>link.id AND old_link.outing_id<>link.outing_id
 )) AND coalesce((SELECT n->'currentTerms'='true' AND s->>'place'=n->>'place' AND (s->>'start')::numeric=(n->>'starts')::numeric
 AND (s->>'start')::numeric=(n->>'rabStarts')::numeric AND (s->>'start')::numeric+(s->>'duration')::numeric=(n->>'ends')::numeric
 AND (n->>'ends')::numeric=(n->>'rabEnds')::numeric AND (s->>'price')::bigint=(n->>'rabPrice')::bigint
 AND plan#>>'{binding,currency}'=n->>'currency' AND jsonb_array_length(n->'people')=(n->>'party')::int
 AND n->'people' @> attendees AND n->'people' <@ attendees
 FROM jsonb_array_elements(plan#>'{binding,stops}') WITH ORDINALITY t(s,ord)
 CROSS JOIN LATERAL (SELECT coalesce(plan#>'{binding,stop_attendees}'->(ord::int-1),plan->'attendees') attendees) g
 WHERE NOT (s?'booking_service') AND s->>'stop'=x.stop::text),false);
$$;
COMMIT;
