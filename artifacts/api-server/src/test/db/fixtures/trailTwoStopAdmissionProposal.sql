-- PROPOSAL for review (D14-1). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by trailTwoStopAdmission.db.test.ts.
--
-- The digest that a host's approval compares includes how much of the payer's share is not yet covered. That amount
-- belongs to the whole Trail version: dispatching the second stop rewrites it (4305), and the host can then never
-- approve the first stop. Leave out only that amount. The digest still binds the payer, currency, planned share and
-- limit of every open funding row, so a closed, missing or changed share is refused as before. 4305 checks the trip
-- budget under the trip's lock before it writes a new uncovered amount.
--
-- Stored digests follow the old formula, and one of a sent request must never be signed again. So this refuses while
-- a paired request waits for its host. A pair not yet sent gets a new permit at its next claim.
-- The md5 below was computed from the text of 4333, the only file that defines this function.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)'))
     IS DISTINCT FROM 'cef3f1ffc7ff05b6553dc2948a9280fc' THEN
    RAISE EXCEPTION 'trail_dispatch_digest is not the 4333 body';
  END IF;
  IF NOT EXISTS (SELECT FROM public.feature_flags WHERE flag='shared_moments_enabled' AND enabled IS FALSE FOR SHARE) THEN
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
$guard$;

CREATE OR REPLACE FUNCTION public.trail_dispatch_digest(x public.trail_mixed_recoveries,phase text,plan jsonb,receipt jsonb)
RETURNS bytea LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT sha256(convert_to(jsonb_build_array(x.id,x.principal,x.roam,x.lease,phase,plan,receipt,
  (SELECT jsonb_agg(jsonb_build_array(c.person,c.revision) ORDER BY c.person)
     FROM public.trail_itinerary_contributions c WHERE c.version=x.version),
  (SELECT jsonb_agg(jsonb_build_array(f.payer,f.currency,f.planned,f.valid_until) ORDER BY f.payer,f.currency)
     FROM public.trail_party_funding f WHERE f.trip=x.trip AND f.version=x.version AND f.generation=x.generation
      AND f.closed_at IS NULL))::text,'UTF8'));
$$;
COMMIT;
