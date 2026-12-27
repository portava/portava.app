-- A host can still approve the first stop of a Trail after the second one was dispatched (D14-1).
--
-- The digest that a host's approval compares includes how much of the payer's share is not yet covered. That amount
-- belongs to the whole Trail version: dispatching the second stop rewrites it (4305), and the host can then never
-- approve the first stop. Leave out only that amount. The digest still binds the payer, currency, planned share and
-- limit of every open funding row, so a closed, missing or changed share is refused as before. 4305 checks the trip
-- budget under the trip's lock before it writes a new uncovered amount.
--
-- Stored digests follow the old formula, and one of a sent request must never be signed again. So this refuses while
-- a paired request waits for its host. A pair not yet sent gets a new permit at its next claim. No row changes.
-- The md5 below was computed from the text of 4333, the only earlier file that defines this function.
--
-- Order: 4343, 4363, 4369, 4391, then 4428, 4429, 4430, 4431, 4432, all in one pause of Roam. Pause Roam
-- (shared_moments_enabled off), stop the Roam workers, wait 30 seconds for their last lease, install all five, then
-- resume. The steps are in docs/qualification/roam/apply-4428-4432.md. When a lock is not free within three seconds
-- nothing has changed: run it again. Without a pause only a database that has neither the switch nor a single Roam
-- review, so a new one, is let through. A second install is refused and changes nothing.
-- Rollback: db/rollback/2026-12-27-4431-trail-two-stop-admission-rollback.sql, before those of 4348, 4334 and 4333.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $pre$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)'))
     IS DISTINCT FROM 'cef3f1ffc7ff05b6553dc2948a9280fc' THEN
    RAISE EXCEPTION 'trail_dispatch_digest is not the 4333 body';
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE)
     AND (EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled') OR EXISTS (SELECT FROM public.roam_trip_links)) THEN
    RAISE EXCEPTION 'Pause the Roam owner before changing the dispatch digest';
  END IF;
  -- Waits for a worker or host that is using a stored digest, and keeps new ones out until this commits.
  LOCK TABLE public.trail_mixed_recoveries IN EXCLUSIVE MODE;
  IF EXISTS (SELECT FROM public.trail_mixed_recoveries m JOIN public.roam_core_jobs j ON j.operation=m.roam
      JOIN public.roam_trip_links l ON l.id=j.link JOIN public.roam_occurrences o ON o.id=l.outing_id
      JOIN public.roam_parties p ON p.outing_id=l.outing_id AND p.booker_id=l.booker AND p.request_id=l.id
      WHERE m.roam_dispatch_digest IS NOT NULL AND o.active
        AND p.state IN ('pending','waitlisted','held') AND p.deadline>clock_timestamp()) THEN
    RAISE EXCEPTION 'A paired request still waits for its host. Let it be answered or withdrawn first';
  END IF;
END
$pre$;

CREATE OR REPLACE FUNCTION public.trail_dispatch_digest(x public.trail_mixed_recoveries,phase text,plan jsonb,receipt jsonb)
RETURNS bytea LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT sha256(convert_to(jsonb_build_array(x.id,x.principal,x.roam,x.lease,phase,plan,receipt,
  (SELECT jsonb_agg(jsonb_build_array(c.person,c.revision) ORDER BY c.person)
     FROM public.trail_itinerary_contributions c WHERE c.version=x.version),
  (SELECT jsonb_agg(jsonb_build_array(f.payer,f.currency,f.planned,f.valid_until) ORDER BY f.payer,f.currency)
     FROM public.trail_party_funding f WHERE f.trip=x.trip AND f.version=x.version AND f.generation=x.generation
      AND f.closed_at IS NULL))::text,'UTF8'));
$$;

DO $post$
DECLARE f pg_proc%ROWTYPE;
BEGIN
  SELECT * INTO f FROM pg_proc WHERE oid=to_regprocedure('public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)');
  IF f.oid IS NULL OR md5(f.prosrc)<>'9adea205bdcc74fc62e2979f44a52da1' THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4431): trail_dispatch_digest was not changed as reviewed';
  END IF;
  IF f.prosecdef OR EXISTS (SELECT FROM unnest(ARRAY['anon','authenticated','service_role']) r WHERE has_function_privilege(r,f.oid,'EXECUTE')) THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4431): trail_dispatch_digest must stay private to its owners';
  END IF;
END
$post$;
COMMIT;
