-- Rollback of 4431. Restores the 4333 body of trail_dispatch_digest, and nothing else.
-- It refuses while a paired request waits for its host, whose digest follows the replaced formula: rolled back then, the
-- host could never approve that request. Let it be answered or withdrawn first.
-- Run before the rollbacks of 4348, 4334 and 4333.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.trail_dispatch_digest(public.trail_mixed_recoveries,text,jsonb,jsonb)'))
     IS DISTINCT FROM '9adea205bdcc74fc62e2979f44a52da1' THEN
    RAISE EXCEPTION 'trail_dispatch_digest is not the two-stop body';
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
  (SELECT jsonb_agg(jsonb_build_array(f.payer,f.currency,f.planned,f.uncovered,f.valid_until) ORDER BY f.payer,f.currency)
     FROM public.trail_party_funding f WHERE f.trip=x.trip AND f.version=x.version AND f.generation=x.generation
      AND f.closed_at IS NULL))::text,'UTF8'));
$$;
DELETE FROM public.schema_migration_ledger WHERE filename='4431_trail_two_stop_admission.sql';
COMMIT;
