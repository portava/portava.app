-- 4283 uses legacy payment labels that cannot be parsed as rent_buddy_payment_status.
-- Retain the release conditions, the original receipt and the admission checks from 4332.
-- This reads service facts only. The separate Payments owner determines monetary exposure.
-- For drained rollback see scripts/rollback/4353_trail_mixed_native_payment_status_text.sql.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $patch$
DECLARE
  reader oid := 'public.trail_mixed_native(public.trail_mixed_recoveries)'::regprocedure;
  installed text := (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=reader);
  expected constant text := '95c2e0f2041c092285c1cd2af26e1e4f12c7c8f0f34836be20448c077a356bc1';
BEGIN
  IF installed = '76c0ea8028ef10ee064d3bdcaac35fecb4fee5960d9256039cd9a5071b75493e' THEN
    EXECUTE replace(pg_get_functiondef(reader), $old$b.payment_status IN ('unpaid'$old$,
                                               $new$b.payment_status::text IN ('unpaid'$new$);
  END IF;
  IF (SELECT encode(sha256(convert_to(prosrc,'UTF8')),'hex') FROM pg_proc WHERE oid=reader)
     IS DISTINCT FROM expected THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4353): unexpected trail_mixed_native definition (%)', installed;
  END IF;
  -- PL/pgSQL plans the offending statement on its first call, even without a matching pair.
  PERFORM public.trail_mixed_native(NULL::public.trail_mixed_recoveries);
END $patch$;
COMMIT;
