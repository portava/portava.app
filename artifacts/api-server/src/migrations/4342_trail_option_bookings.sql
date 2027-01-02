BEGIN;
-- 4340 authorizes the group and 4308 defines the immutable service digest.
-- Do not run the private booking read against a different review contract.
DO $verify$
DECLARE target regprocedure; expected text;
BEGIN
 FOR target,expected IN SELECT * FROM (VALUES
  ('public.reviewed_trail_options(uuid,uuid,uuid,uuid,bigint)'::regprocedure,'782e5278fbc19a3f3920232f7f508f33ba2c60ae65e7eb88bacdae26174bb527'),
  ('public.trail_group_fare_context(uuid,uuid,uuid)'::regprocedure,'ad5ce115a3f62a0356b201e17b853ee46bdc81e5f4ae4dcfb5d203768809c45d')
 ) AS bodies(proc,digest) LOOP
   IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc
     WHERE oid=target AND NOT prosecdef AND 'search_path=pg_catalog, public'=ANY(proconfig))
     IS DISTINCT FROM expected THEN RAISE EXCEPTION 'Unexpected Trail review owner %',target; END IF;
 END LOOP;
END $verify$;

-- One bounded lookup for both surfaces. This role can read the private
-- booking ledger. Its caller can only obtain proofs for already approved
-- options, never a list of bookings or an arbitrary payment locator.
CREATE FUNCTION public.reviewed_trail_option_bookings(actor uuid,device uuid,item uuid,version_id uuid,t bigint)
RETURNS jsonb LANGUAGE sql STABLE STRICT SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH authorized AS MATERIALIZED (
   SELECT public.reviewed_trail_options(actor,device,item,version_id,t) payload
 ), options AS MATERIALIZED (
   SELECT o AS review, o->'visit' AS visit, (a.payload#>>'{scope,trip}')::uuid AS trip,
     r.terms->'shares' AS shares, v.terms->'booking_service' AS service
   FROM authorized a CROSS JOIN LATERAL jsonb_array_elements(a.payload->'reviews') o
   JOIN public.trip_group_review_requests r ON r.id=(o->>'owner_request')::uuid
   LEFT JOIN public.discovery_menu_visits v ON r.native_kind='place' AND v.kind='place'
     AND v.object_id=r.candidate AND v.revision=(o#>>'{visit,source_revision}')::bigint
     AND v.terms->'receipt'=o#>'{visit,source_receipt}'
 ), proofs AS MATERIALIZED (
   SELECT o.review, proof.matches, proof.prior
   FROM options o
   CROSS JOIN LATERAL (
     -- A second outstanding invoice for this occurrence is ambiguous.
     -- Retain historical obligations when a source or its review changed.
     SELECT count(*) AS matches, (jsonb_agg(entry) FILTER (WHERE exact))->0 AS prior
     FROM (
       SELECT jsonb_build_object('quote',b.quote_id,'line',b.line_index,'receipt',b.invoice->'receipt',
          'request',r.id,'version',v.id,'stop',s->'stop','service',o.service,'booking',b.booking) AS entry,
         (r.trip=o.trip AND actor=ANY(r.payers) AND r.id::text=b.invoice#>>'{locator,request}'
          AND v.allocations->idx=o.shares AND b.invoice->'shares'=o.shares
          AND b.invoice->'currency'=r.binding->'currency'
          AND b.invoice->'locator'=jsonb_build_object('trip',o.trip,'request',r.id,'quote',q.id,
            'line',b.line_index,'receipt',o.visit->'source_receipt')
          AND s->'booking_service'=o.service AND s->'place'=o.visit->'place'
          AND s->'start'=o.visit#>'{starts,0}' AND s->'duration'=o.visit->'duration'
          AND s->'source_receipt'=o.visit->'source_receipt' AND s->'source_revision'=o.visit->'source_revision'
          AND o.visit->'price'=jsonb_build_object(coalesce(r.binding->>'currency',''),s->'price')
          AND passengers @> (o.visit->'attendees') AND (o.visit->'attendees') @> passengers
          AND jsonb_array_length(passengers)=jsonb_array_length(o.visit->'attendees')
          AND idx>=0 AND b.invoice->>'quote_digest'=encode(sha256(convert_to(jsonb_build_object(
            'service',o.service,'stop',s->'stop','place',s->'place','start',s->'start',
            'end',(s->>'start')::bigint+(s->>'duration')::bigint,'currency',r.binding->'currency','price',s->'price',
            'passengers',passengers,'source_revision',s->'source_revision','source_receipt',s->'source_receipt'
          )::text,'UTF8')),'hex')
          AND b.invoice->>'revision_digest'=encode(sha256(convert_to(jsonb_build_array(
            'trail-review/1',r.trip,r.id,r.binding,q.id,q.legs,v.id,v.generation,v.allocations)::text,'UTF8')),'hex')
          AND b.binding=jsonb_build_array(o.trip,r.id,q.id,v.id,v.generation,b.line_index,
            b.invoice->'revision_digest',b.invoice->'quote_digest',b.invoice->'receipt',b.invoice->'settlement')
         ) AS exact
       FROM public.trail_fare_bookings b
       LEFT JOIN public.trail_itinerary_quotes q ON q.id=b.quote_id
       LEFT JOIN public.trail_itinerary_requests r ON r.id=q.request AND r.trip=o.trip
       LEFT JOIN public.trail_itinerary_versions v ON v.quote=q.id AND v.id=(b.invoice->>'version')::uuid
       CROSS JOIN LATERAL (SELECT b.line_index-jsonb_array_length(q.legs) AS idx) stop_index
       CROSS JOIN LATERAL (SELECT r.binding->'stops'->idx AS s,
         coalesce(r.binding->'stop_attendees'->idx,to_jsonb(r.attendees)) AS passengers) original
       WHERE b.trip_id=o.trip AND b.issuer=o.service->>'issuer' AND b.cancellation_receipt IS NULL
         AND b.invoice#>'{locator,receipt}'=o.visit->'source_receipt'
       LIMIT 2
     ) candidates
   ) proof
 )
 SELECT CASE WHEN a.payload IS NULL THEN NULL ELSE a.payload || jsonb_build_object(
   'complete',a.payload->'complete'='true' AND NOT EXISTS(
     SELECT FROM proofs WHERE matches>1 OR (matches=1 AND prior IS NULL)),
   'reviews',coalesce((SELECT jsonb_agg(review||jsonb_build_object('prior',prior)
     ORDER BY review#>>'{visit,id}') FROM proofs),'[]'::jsonb)) END FROM authorized a;
$$;
REVOKE ALL ON FUNCTION public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reviewed_trail_option_bookings(uuid,uuid,uuid,uuid,bigint) TO service_role;
COMMIT;
