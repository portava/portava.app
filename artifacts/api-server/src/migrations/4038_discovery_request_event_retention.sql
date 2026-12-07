-- Decision 5 local rehearsal. Applying the schema neither selects the event
-- clock nor changes any flag, collection setting or existing request.
BEGIN;

-- NULL means the legacy insertion clock. The event clock is selected solely by
-- the existing testing policy's metadata. Its visibility boundary remains in
-- force if the cleanup worker is down or its enable switch is off.
CREATE FUNCTION public.discovery_request_event_cutoff() RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  policy jsonb;
  days numeric;
BEGIN
  SELECT metadata INTO STRICT policy FROM public.feature_flags
    WHERE flag = 'discovery_serve_log_retention_enabled';
  IF COALESCE(policy->>'clock', 'created_at') = 'created_at' THEN RETURN NULL; END IF;
  IF policy->>'clock' IS DISTINCT FROM 'served_at'
     OR policy->>'retention_scope' IS DISTINCT FROM 'testing'
     OR policy->>'applies_to' IS DISTINCT FROM 'public.recommendations'
     OR jsonb_typeof(policy->'keep_days') IS DISTINCT FROM 'number' THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Invalid event-time testing policy for recommendations';
  END IF;
  days := (policy->>'keep_days')::numeric;
  IF days <> trunc(days) OR days NOT BETWEEN 1 AND 30 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='Event-time testing policy requires 1..30 whole days';
  END IF;
  RETURN statement_timestamp() - make_interval(hours => 24 * days::integer);
END $fn$;
REVOKE ALL ON FUNCTION public.discovery_request_event_cutoff() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.discovery_request_event_cutoff() TO service_role;

-- Existing served_at and created_at are both non-null and indexed. In normal
-- traffic served_at is earlier. The insertion time bounds future-dated legacy
-- events so a clock error cannot grant extra time.
CREATE VIEW public.recommendations_visible WITH (security_barrier = true) AS
  WITH policy AS MATERIALIZED (SELECT public.discovery_request_event_cutoff() AS cutoff)
  SELECT r.* FROM public.recommendations r CROSS JOIN policy
  WHERE policy.cutoff IS NULL OR (r.served_at > policy.cutoff AND r.created_at > policy.cutoff);
REVOKE ALL ON public.recommendations_visible FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.recommendations_visible TO service_role;
REVOKE SELECT ON public.recommendations FROM service_role;

CREATE FUNCTION public.guard_discovery_request_event_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $fn$
DECLARE cutoff timestamptz := public.discovery_request_event_cutoff();
BEGIN
  IF cutoff IS NOT NULL THEN
    -- Bound the server role's raw INSERT as well as the normal RPC. Clients
    -- cannot extend retention by supplying a future insertion timestamp.
    NEW.created_at := least(NEW.created_at, statement_timestamp());
    IF least(NEW.served_at, NEW.created_at) <= cutoff THEN RETURN NULL; END IF;
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_discovery_request_event_insert() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER recommendations_guard_event_insert BEFORE INSERT ON public.recommendations
  FOR EACH ROW EXECUTE FUNCTION public.guard_discovery_request_event_insert();

-- The request ID is the sole unique key. An untargeted DO NOTHING needs no
-- SELECT privilege on the raw ID. The writer keeps its invoker privileges.
CREATE OR REPLACE FUNCTION public.record_discovery_serve_request(p_row jsonb)
RETURNS text
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = pg_catalog, public
AS $fn$
DECLARE
  n integer;
BEGIN
  INSERT INTO public.recommendations (
    id, user_id, viewer_class, session_id, surface, serve_point, route,
    model_version, context_hash, served_count, item_ids, item_kinds, served_at,
    schema_version, privacy_class
  ) VALUES (
    p_row->>'id',
    NULLIF(p_row->>'user_id', '')::uuid,
    p_row->>'viewer_class',
    (p_row->>'session_id')::uuid,
    p_row->>'surface',
    (p_row->>'serve_point')::smallint,
    p_row->>'route',
    p_row->>'model_version',
    p_row->>'context_hash',
    (p_row->>'served_count')::integer,
    ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_row->'item_ids', '[]'::jsonb))),
    ARRAY(SELECT jsonb_array_elements_text(COALESCE(p_row->'item_kinds', '[]'::jsonb))),
    (p_row->>'served_at')::timestamptz,
    COALESCE((p_row->>'schema_version')::smallint, 1),
    COALESCE(p_row->>'privacy_class', 'raw_behavioral_event')
  )
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n = 1 THEN RETURN 'written'; END IF;
  IF (p_row->>'served_at')::timestamptz <= public.discovery_request_event_cutoff() THEN RETURN 'expired'; END IF;
  RETURN 'duplicate';
END
$fn$;

-- Keep 3501's legacy purge private behind the scheduler's existing entry
-- point. This preserves its batching, exact boundary and configurable clock.
ALTER FUNCTION public.purge_expired_discovery_recommendations(integer)
  RENAME TO purge_discovery_requests_by_creation_time;
REVOKE ALL ON FUNCTION public.purge_discovery_requests_by_creation_time(integer) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.purge_expired_discovery_recommendations(p_batch_size integer) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $fn$
DECLARE
  cutoff timestamptz;
  permitted boolean;
  deleted bigint;
  remaining boolean;
BEGIN
  -- Lock the configuration for this batch, so a concurrent operator change
  -- cannot interleave the old and new policy inside one purge.
  SELECT enabled INTO permitted FROM public.feature_flags
    WHERE flag = 'discovery_serve_log_retention_enabled' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE='P0002', MESSAGE='discovery_serve_log_retention_enabled is absent; the retention period is never guessed';
  END IF;
  cutoff := public.discovery_request_event_cutoff();
  IF cutoff IS NULL THEN RETURN public.purge_discovery_requests_by_creation_time(p_batch_size); END IF;
  IF p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='p_batch_size must be 1..10000';
  END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE contype='f' AND confrelid='public.recommendations'::regclass) THEN
    RAISE EXCEPTION USING ERRCODE='55000', MESSAGE='A foreign key now references public.recommendations; review retention before purging';
  END IF;
  IF permitted IS NOT TRUE THEN
    RETURN jsonb_build_object('status','disabled','deleted',0,'more',NULL,'cutoff',cutoff,'batch_size',p_batch_size);
  END IF;
  WITH doomed AS (
    SELECT id FROM public.recommendations WHERE served_at <= cutoff OR created_at <= cutoff
    ORDER BY least(served_at,created_at), id LIMIT p_batch_size FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.recommendations r USING doomed WHERE r.id = doomed.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  SELECT EXISTS (SELECT FROM public.recommendations WHERE served_at <= cutoff OR created_at <= cutoff) INTO remaining;
  RETURN jsonb_build_object('status','purged','deleted',deleted,'more',remaining,'cutoff',cutoff,'batch_size',p_batch_size);
END $fn$;
REVOKE ALL ON FUNCTION public.purge_expired_discovery_recommendations(integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.purge_expired_discovery_recommendations(integer) TO service_role;
COMMIT;

DO $post$
BEGIN
  IF has_table_privilege('service_role','public.recommendations','SELECT')
     OR has_any_column_privilege('service_role','public.recommendations','SELECT')
     OR NOT has_table_privilege('service_role','public.recommendations','INSERT')
     OR NOT has_table_privilege('service_role','public.recommendations_visible','SELECT')
     OR has_table_privilege('service_role','public.recommendations_visible','INSERT,UPDATE,DELETE')
     OR has_table_privilege('anon','public.recommendations_visible','SELECT')
     OR has_table_privilege('authenticated','public.recommendations_visible','SELECT')
     OR has_function_privilege('service_role','public.purge_discovery_requests_by_creation_time(integer)','EXECUTE')
  THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4038): raw reads, filtered reads or purge privileges are incorrect'; END IF;
  IF (SELECT count(*) FROM pg_index WHERE indrelid='public.recommendations'::regclass AND indisunique) <> 1
  THEN RAISE EXCEPTION 'POSTCONDITION FAILED (4038): request ID must be the sole unique arbiter'; END IF;
END $post$;
