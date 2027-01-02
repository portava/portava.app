-- 4218 keeps the reserved generation. 4259 advances the confirmed booking
-- exactly once. Verify the receipt against this operation and this offer.
-- A held operation or a legacy receipt without a generation stays on the
-- reserved revision. Both assignment and current terms use the same proof.
-- Apply after 4353. See scripts/rollback/4368_trail_confirmed_generation.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  reader oid := 'public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
  installed text := (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=reader);
  expected constant text := '201dca05aafc5cf2444f730d504162799927cf7f676edbeee2062367a061cae1';
  body text;
BEGIN
  IF installed = '95c2e0f2041c092285c1cd2af26e1e4f12c7c8f0f34836be20448c077a356bc1' THEN
    body:=pg_get_functiondef(reader);
    body:=replace(body,$before$b.rab_generation=a.generation AND b.rab_quote_version=a.quote,$before$,$after$confirmed.matches_generation AND b.rab_quote_version=a.quote,$after$);
    body:=replace(body,$before$a.generation=b.rab_generation AND a.buddy=b.buddy_id$before$,$after$confirmed.matches_generation AND a.buddy=b.buddy_id$after$);
    body:=replace(body,$before$ JOIN public.roam_core_jobs j ON j.operation=x.roam$before$,$after$ CROSS JOIN LATERAL (
   SELECT CASE
     WHEN a.state='confirmed' AND a.receipt ? 'generation' THEN
       b.rab_generation=a.generation::bigint+1 AND a.payer=b.traveler_id
       AND a.amount_minor=b.reviewed_total_minor AND a.receipt @> jsonb_build_object(
         'action','confirm','bookingId',coalesce(b.rab_request_id,b.id),'offerId',b.id,
         'buddyId',a.buddy,'quoteVersion',a.quote,'generation',b.rab_generation,
         'totalMinor',a.amount_minor,'currency','USD')
     ELSE b.rab_generation=a.generation
   END AS matches_generation
 ) confirmed
 JOIN public.roam_core_jobs j ON j.operation=x.roam$after$);
    EXECUTE body;
  END IF;
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=reader)
     IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4368): unexpected trail_mixed_native definition (%)', installed;
  END IF;
  PERFORM public.trail_mixed_native(NULL::public.trail_mixed_recoveries);
END $patch$;
COMMIT;
