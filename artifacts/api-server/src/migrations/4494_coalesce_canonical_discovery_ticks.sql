-- 3920 publishes place and area rows atomically. Two instances of the API
-- currently schedule the same five-minute instant. Only coalesce service RPCs
-- for the current canonical v2 bucket. Historical rebuilds and direct SQL
-- remain available. The calculation, visibility gates and retention stay in
-- their existing functions. A skipped invocation reports zero rows written.
SET LOCAL lock_timeout = '500ms';

CREATE OR REPLACE FUNCTION public.rebuild_place_momentum_canonical(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_expected_feature text;
BEGIN
  IF NOT COALESCE((SELECT f.enabled FROM public.feature_flags f
                   WHERE f.flag = 'discovery_trend_canonical_place_context_enabled'), false)
     OR NOT COALESCE((SELECT f.enabled FROM public.feature_flags f
                      WHERE f.flag = 'discovery_trend_normalised_enabled'), false) THEN
    RETURN public.rebuild_place_momentum(p_now);
  END IF;

  IF current_user = 'service_role'
     AND current_setting('request.method', true) = 'POST'
     AND p_now = date_bin(interval '5 minutes', statement_timestamp(), timestamptz 'epoch')
  THEN
    -- Wait only for this bucket. When the winner rolls back no rows are
    -- visible, so the waiting worker runs the normal rebuild. In READ COMMITTED
    -- this volatile function's next statement sees the winner's commit.
    PERFORM pg_catalog.pg_advisory_xact_lock(4468, floor(extract(epoch FROM p_now) / 300)::integer);

    -- Stay on the full path for protected zones and any model transition.
    -- A missing or empty run must always be retryable. computed_at is indexed.
    IF NOT EXISTS (SELECT FROM public.protected_zones z WHERE z.active) THEN
      v_expected_feature := CASE WHEN COALESCE((SELECT f.enabled FROM public.feature_flags f
          WHERE f.flag = 'discovery_trend_post_convergence_enabled'), false)
          AND to_regclass('public.memories') IS NOT NULL
        THEN 'discovery-exposure-activity-v3+post-after-visit-v1'
        ELSE 'discovery-exposure-activity-v3' END;
      IF (SELECT bool_and((m.model_version = 'discovery-trend-state-v2'
                        AND m.feature_version = v_expected_feature
                        AND m.source_surface = 'discovery') IS TRUE)
          FROM public.place_momentum m WHERE m.computed_at = p_now) THEN
        RETURN 0;
      END IF;
    END IF;
  END IF;
  RETURN public.rebuild_place_momentum_v2_canonical(p_now);
END
$function$;

REVOKE ALL ON FUNCTION public.rebuild_place_momentum_canonical(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rebuild_place_momentum_canonical(timestamptz) TO service_role;
