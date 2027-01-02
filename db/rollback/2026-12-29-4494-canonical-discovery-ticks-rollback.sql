-- Reverse 4494_coalesce_canonical_discovery_ticks.sql only. Pause discovery writers and drain requests first.
-- Restore the original 3920 scheduler. The next invocation can run twice again.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '15s';
DO $pause$
BEGIN
  IF current_setting('rumazi.discovery_writers_paused', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'Confirm discovery writers are paused';
  END IF;
END
$pause$;
DO $guard$
BEGIN
  IF md5(pg_get_functiondef(to_regprocedure('public.rebuild_place_momentum_canonical(timestamptz)')))
      IS DISTINCT FROM '6bef40403ddd8349e07367de5f690a8a' THEN
    RAISE EXCEPTION 'Missing or changed rebuild_place_momentum_canonical';
  END IF;
  DELETE FROM public.schema_migration_ledger
    WHERE filename = '4494_coalesce_canonical_discovery_ticks.sql'
      AND checksum = '7a560c1b35247a394c5702627de957f2b26cc5cbf5a6ecf3113609d88e6a2b17';
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing or changed 4494 receipt'; END IF;
END
$guard$;
CREATE OR REPLACE FUNCTION public.rebuild_place_momentum_canonical(p_now timestamp with time zone DEFAULT now())
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_catalog'
AS $function$
BEGIN
  -- OFF, absent or unreadable: exactly the run the scheduler stores today.
  IF COALESCE((SELECT f.enabled FROM public.feature_flags f WHERE f.flag = 'discovery_trend_canonical_place_context_enabled'), false) IS NOT TRUE THEN
    RETURN public.rebuild_place_momentum(p_now);
  END IF;
  IF COALESCE((SELECT f.enabled FROM public.feature_flags f WHERE f.flag = 'discovery_trend_normalised_enabled'), false) THEN
    RETURN public.rebuild_place_momentum_v2_canonical(p_now);
  END IF;
  RETURN public.rebuild_place_momentum(p_now);
END
$function$;
DO $verify$
BEGIN
  IF md5(pg_get_functiondef(to_regprocedure('public.rebuild_place_momentum_canonical(timestamptz)')))
      IS DISTINCT FROM '5527f77698aaea2912c4c7df35967fd5' THEN
    RAISE EXCEPTION 'Missing or changed rebuild_place_momentum_canonical';
  END IF;
END
$verify$;
NOTIFY pgrst, 'reload schema';
COMMIT;
