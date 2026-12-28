-- Decision 5 rehearsal for the account-linked engine comparison copy only.
-- The manual policy is the installation default. No scheduler, cohort, mode
-- or existing recommendations policy is enabled or modified here.
BEGIN;
INSERT INTO public.feature_flags(flag,enabled,metadata)
VALUES ('discovery_shadow_retention_enabled',false,
  '{"retention_scope":"local_rehearsal","applies_to":"public.discovery_shadow_serves","clock":"manual","keep_days":30}')
ON CONFLICT (flag) DO NOTHING;

CREATE FUNCTION public.discovery_shadow_event_cutoff() RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  policy jsonb;
  active boolean;
BEGIN
  SELECT metadata,enabled INTO STRICT policy,active FROM public.feature_flags WHERE flag='discovery_shadow_retention_enabled';
  IF policy->>'retention_scope' IS DISTINCT FROM 'local_rehearsal'
     OR policy->>'applies_to' IS DISTINCT FROM 'public.discovery_shadow_serves'
     OR policy->'keep_days' IS DISTINCT FROM '30'::jsonb THEN
    RAISE EXCEPTION 'Invalid local shadow retention scope' USING ERRCODE='22023';
  END IF;
  IF policy->>'clock'='manual' AND NOT active THEN RETURN NULL; END IF;
  IF policy->>'clock' IS DISTINCT FROM 'observed_at' THEN
    RAISE EXCEPTION 'Invalid local shadow retention clock' USING ERRCODE='22023';
  END IF;
  RETURN statement_timestamp() - interval '720 hours';
END $fn$;
REVOKE ALL ON FUNCTION public.discovery_shadow_event_cutoff() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.discovery_shadow_event_cutoff() TO service_role;

-- Once selected, pausing deletion must not reopen an expired backlog. An
-- invalid scope still refuses all reads and can be repaired without resetting
-- the clock. Other feature flags and the original manual default are untouched.
CREATE FUNCTION public.keep_selected_discovery_shadow_clock() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  IF TG_OP='DELETE' OR NEW.flag IS DISTINCT FROM OLD.flag OR NEW.metadata->>'clock' IS DISTINCT FROM 'observed_at' THEN
    RAISE EXCEPTION 'Pause shadow cleanup with enabled=false; the selected event clock protects existing copies' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.keep_selected_discovery_shadow_clock() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER keep_selected_discovery_shadow_clock BEFORE UPDATE OF flag,metadata OR DELETE ON public.feature_flags
  FOR EACH ROW WHEN (OLD.flag='discovery_shadow_retention_enabled' AND OLD.metadata->>'clock'='observed_at')
  EXECUTE FUNCTION public.keep_selected_discovery_shadow_clock();

-- 2092 defaulted observed_at to insertion time. Its historical rows cannot
-- establish which timestamps came from the serve. Record explicit provenance
-- without backfilling or retaining another timestamp or any new identifier.
ALTER TABLE public.discovery_shadow_serves ADD COLUMN has_source_time boolean NOT NULL DEFAULT false,
  ALTER COLUMN observed_at DROP DEFAULT;
CREATE FUNCTION public.guard_discovery_shadow_event_insert() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
DECLARE cutoff timestamptz := public.discovery_shadow_event_cutoff();
BEGIN
  NEW.has_source_time := NEW.observed_at IS NOT NULL AND isfinite(NEW.observed_at)
    AND NEW.observed_at <= statement_timestamp();
  IF cutoff IS NOT NULL AND (NOT NEW.has_source_time OR NEW.observed_at <= cutoff) THEN RETURN NULL; END IF;
  NEW.observed_at := coalesce(NEW.observed_at,transaction_timestamp());
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION public.guard_discovery_shadow_event_insert() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER discovery_shadow_guard_event BEFORE INSERT ON public.discovery_shadow_serves
  FOR EACH ROW EXECUTE FUNCTION public.guard_discovery_shadow_event_insert();

-- With a selected event clock, a paused or failed cleanup cannot re-expose
-- old comparison data. Project only fields consumed by the divergence report.
-- The report reads this single row even when a requested window is empty.
-- Its policy check uses SELECT, keeping the reporting CLI read-only.
CREATE VIEW public.discovery_shadow_retention_policy WITH (security_barrier=true) AS
  SELECT public.discovery_shadow_event_cutoff() AS cutoff;
REVOKE ALL ON public.discovery_shadow_retention_policy FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.discovery_shadow_retention_policy TO service_role;
CREATE VIEW public.discovery_shadow_serves_visible WITH (security_barrier=true) AS
  WITH policy AS MATERIALIZED (SELECT public.discovery_shadow_event_cutoff() AS cutoff)
  SELECT s.observed_at,s.serve_point,s.sort_by,s.cohort_reason,s.page_size,s.legacy_total,s.pde_total,
         s.overlap_count,s.displaced_count,s.top_changed,s.legacy_ms,s.pde_ms,s.pde_suppressed_writes
  FROM public.discovery_shadow_serves s CROSS JOIN policy
  WHERE policy.cutoff IS NULL OR (s.has_source_time AND s.observed_at>policy.cutoff);
REVOKE ALL ON public.discovery_shadow_serves_visible FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.discovery_shadow_serves_visible TO service_role;
REVOKE SELECT ON public.discovery_shadow_serves FROM service_role;

-- Unknown legacy clocks are ineligible once this separate policy is selected.
-- Sort them first for a bounded, indexed backlog and deterministic restarts.
CREATE INDEX discovery_shadow_retention_clock ON public.discovery_shadow_serves(has_source_time,observed_at,id);
CREATE FUNCTION public.purge_expired_discovery_shadow_serves(p_batch_size integer) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE
  active boolean;
  cutoff timestamptz;
  deleted integer;
  remaining boolean;
BEGIN
  IF p_batch_size IS NULL OR p_batch_size NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'Batch size must be 1..10000' USING ERRCODE='22023';
  END IF;
  SELECT enabled INTO STRICT active FROM public.feature_flags WHERE flag='discovery_shadow_retention_enabled' FOR SHARE;
  cutoff := public.discovery_shadow_event_cutoff();
  IF NOT active THEN RETURN jsonb_build_object('status','disabled','deleted',0,'more',NULL); END IF;
  IF EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE contype='f' AND confrelid='public.discovery_shadow_serves'::regclass) THEN
    RAISE EXCEPTION 'A foreign key references shadow observations; review before purging' USING ERRCODE='55000';
  END IF;
  WITH doomed AS (
    SELECT s.id FROM public.discovery_shadow_serves s
    WHERE (s.has_source_time,s.observed_at)<=(true,cutoff)
    ORDER BY s.has_source_time,s.observed_at,s.id LIMIT p_batch_size FOR UPDATE SKIP LOCKED
  )
  DELETE FROM public.discovery_shadow_serves s USING doomed WHERE s.id=doomed.id;
  GET DIAGNOSTICS deleted = ROW_COUNT;
  SELECT EXISTS(SELECT FROM public.discovery_shadow_serves s WHERE (s.has_source_time,s.observed_at)<=(true,cutoff)) INTO remaining;
  RETURN jsonb_build_object('status','purged','deleted',deleted,'more',remaining);
END $fn$;
REVOKE ALL ON FUNCTION public.purge_expired_discovery_shadow_serves(integer) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.purge_expired_discovery_shadow_serves(integer) TO service_role;

DO $post$ BEGIN
  IF has_any_column_privilege('service_role','public.discovery_shadow_serves','SELECT')
     OR NOT has_table_privilege('service_role','public.discovery_shadow_serves','INSERT')
     OR has_table_privilege('service_role','public.discovery_shadow_serves','UPDATE,DELETE,TRUNCATE')
     OR has_table_privilege('authenticated','public.discovery_shadow_serves_visible','SELECT')
     OR has_table_privilege('anon','public.discovery_shadow_serves_visible','SELECT')
     OR has_table_privilege('service_role','public.discovery_shadow_serves_visible','INSERT,UPDATE,DELETE') THEN
    RAISE EXCEPTION 'Unexpected local shadow retention privileges';
  END IF;
END $post$;
COMMIT;
