-- Owner decisions 2 and 3 (2026-12-02). Both jobs default off.
BEGIN;

INSERT INTO public.feature_flags (flag, enabled) VALUES
  ('discovery_daily_trend_history_enabled', false),
  ('discovery_trail_record_retention_enabled', false)
ON CONFLICT (flag) DO NOTHING;

-- One closed UTC day per place or named neighborhood. Five-minute momentum
-- snapshots carry overlapping rolling windows and cannot be summed into this table.
CREATE TABLE IF NOT EXISTS public.discovery_daily_trend_counts (
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('place','neighborhood')),
  subject_key text NOT NULL,
  impressions bigint NOT NULL,
  travelers bigint NOT NULL CHECK (travelers >= 15 AND impressions >= travelers),
  PRIMARY KEY (day,kind,subject_key)
);
CREATE TABLE IF NOT EXISTS public.discovery_daily_trend_days (
  day date PRIMARY KEY
);
-- A hold must cite a written case/document. Only the database administrator
-- can place or release one. The FK serializes a new hold with an expiring row.
CREATE TABLE IF NOT EXISTS public.discovery_admin_audit_holds (
  audit_id uuid PRIMARY KEY REFERENCES public.discovery_admin_audit_events(id) ON DELETE RESTRICT,
  document_ref text NOT NULL CHECK (btrim(document_ref) <> ''),
  placed_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.discovery_daily_trend_counts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovery_daily_trend_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.discovery_admin_audit_holds ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.discovery_daily_trend_counts, public.discovery_daily_trend_days,
  public.discovery_admin_audit_holds FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.discovery_daily_trend_counts TO service_role;

CREATE INDEX IF NOT EXISTS trail_member_exposures_retention_day ON public.trail_member_exposures (served_on);
CREATE INDEX IF NOT EXISTS trail_content_suggestions_retention_date ON public.trail_content_suggestions (decided_at) WHERE decided_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS discovery_admin_audit_retention_time ON public.discovery_admin_audit_events (created_at);

CREATE OR REPLACE FUNCTION public.refresh_discovery_daily_trend_history()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog SET timezone = 'UTC' AS $fn$
DECLARE
  today date := (statement_timestamp() AT TIME ZONE 'UTC')::date;
  first_day date := today - 30;
  added bigint;
  missing date[];
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag='discovery_daily_trend_history_enabled' AND enabled) THEN
    RETURN jsonb_build_object('status','disabled');
  END IF;
  PERFORM pg_advisory_xact_lock(4027, 1);
  DELETE FROM public.discovery_daily_trend_counts WHERE day < first_day;
  DELETE FROM public.discovery_daily_trend_days WHERE day < first_day;
  SELECT array_agg(d ORDER BY d) INTO missing
    FROM (SELECT today - i AS d FROM generate_series(1,30) i) dates
    WHERE NOT EXISTS (SELECT 1 FROM public.discovery_daily_trend_days done WHERE done.day=d);
  IF missing IS NULL THEN RETURN jsonb_build_object('status','current','rows',0); END IF;

  -- Use actual served rows, grouped by their display day. No account ID,
  -- event ID, place coordinate or list of contributing accounts is retained.
  -- A cohort of 15 on the day also meets the recent (48h) and longer rolling
  -- distinct-traveler floors at that day's close. Unknown locations do not
  -- contribute. Current protected-zone geometry is checked for each source.
  WITH located AS MATERIALIZED (
    SELECT c.place_key, c.cell_key
    FROM public.discovery_trend_place_context_canonical() c
    LEFT JOIN public.discovery_places dp ON dp.id::text=c.place_key
    LEFT JOIN public.places p ON p.id::text=c.place_key
    WHERE (dp.id IS NULL OR dp.status='active')
      AND (p.id IS NULL OR (p.status='active' AND p.merged_into_place_id IS NULL AND p.moderation_status='visible'))
      AND public.discovery_trend_position_is_clear(
        CASE WHEN dp.id IS NOT NULL THEN dp.lat ELSE p.latitude END,
        CASE WHEN dp.id IS NOT NULL THEN dp.lng ELSE p.longitude END)
  ), seen AS MATERIALIZED (
    SELECT (r.served_at AT TIME ZONE 'UTC')::date AS day, l.place_key, l.cell_key, r.user_id
    FROM public.rank_events r JOIN located l ON l.place_key=lower(regexp_replace(r.item_id,'^db/',''))
    WHERE r.surface='discovery' AND r.item_kind IN ('place','gem') AND r.outcome <> 'analytics' AND r.user_id IS NOT NULL
      AND r.served_at >= missing[1]::timestamptz AND r.served_at < today::timestamptz
      AND (r.served_at AT TIME ZONE 'UTC')::date=ANY(missing)
  ), subjects AS (
    SELECT day,'place' AS kind,place_key AS subject_key,user_id FROM seen
    UNION ALL
    SELECT day,'neighborhood',cell_key,user_id FROM seen WHERE cell_key LIKE 'n:%'
  )
  INSERT INTO public.discovery_daily_trend_counts(day,kind,subject_key,impressions,travelers)
    SELECT day,kind,subject_key,count(*),count(DISTINCT user_id)
    FROM subjects GROUP BY day,kind,subject_key HAVING count(DISTINCT user_id)>=15;
  GET DIAGNOSTICS added=ROW_COUNT;
  INSERT INTO public.discovery_daily_trend_days SELECT unnest(missing);
  RETURN jsonb_build_object('status','refreshed','rows',added,'days',cardinality(missing));
END;
$fn$;

-- A zone edit can change historical eligibility. Invalidate the small derived
-- archive within the same transaction. The next enabled tick rebuilds safely.
CREATE OR REPLACE FUNCTION public.invalidate_discovery_daily_trend_zones()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $fn$
BEGIN
  PERFORM pg_advisory_xact_lock(4027,1);
  DELETE FROM public.discovery_daily_trend_counts;
  DELETE FROM public.discovery_daily_trend_days;
  RETURN NULL;
END;
$fn$;
DROP TRIGGER IF EXISTS discovery_daily_trends_zone_changed ON public.protected_zones;
CREATE TRIGGER discovery_daily_trends_zone_changed AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON public.protected_zones
  FOR EACH STATEMENT EXECUTE FUNCTION public.invalidate_discovery_daily_trend_zones();

-- Preserve append-only semantics for ordinary writers, including service_role.
-- Only the purge definer can delete a row past its own 12-month anniversary.
CREATE OR REPLACE FUNCTION public.guard_discovery_admin_audit_retention()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog SET timezone='UTC' AS $fn$
BEGIN
  IF TG_OP='DELETE' AND current_user=pg_get_userbyid((SELECT proowner FROM pg_proc WHERE oid='public.prune_discovery_trail_records()'::regprocedure)) THEN
    IF OLD.created_at + interval '12 months' <= statement_timestamp()
       AND NOT EXISTS (SELECT 1 FROM public.discovery_admin_audit_holds h WHERE h.audit_id=OLD.id) THEN RETURN OLD; END IF;
  END IF;
  RAISE EXCEPTION 'discovery_admin_audit_events is append-only (%)', TG_OP USING ERRCODE='check_violation';
END;
$fn$;

CREATE OR REPLACE FUNCTION public.prune_discovery_trail_records()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog SET timezone='UTC' AS $fn$
DECLARE
  cutoff timestamptz := statement_timestamp();
  exposures bigint;
  suggestions bigint;
  audit_rows bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.feature_flags WHERE flag='discovery_trail_record_retention_enabled' AND enabled) THEN
    RETURN jsonb_build_object('status','disabled');
  END IF;
  PERFORM pg_advisory_xact_lock(4027,2);
  -- Exposure counters have one row per UTC display date. The current and
  -- preceding 30 display dates survive, independent of updated_at.
  DELETE FROM public.trail_member_exposures WHERE served_on < cutoff::date-30;
  GET DIAGNOSTICS exposures=ROW_COUNT;
  DELETE FROM public.trail_content_suggestions WHERE state IN ('accepted','declined') AND decided_at <= cutoff - interval '90 days';
  GET DIAGNOSTICS suggestions=ROW_COUNT;
  DELETE FROM public.discovery_admin_audit_events a WHERE a.created_at <= cutoff - interval '12 months' + interval '1 day'
    AND a.created_at + interval '12 months' <= cutoff
    AND NOT EXISTS (SELECT 1 FROM public.discovery_admin_audit_holds h WHERE h.audit_id=a.id);
  GET DIAGNOSTICS audit_rows=ROW_COUNT;
  RETURN jsonb_build_object('status','pruned','exposures',exposures,'suggestions',suggestions,'audit',audit_rows);
END;
$fn$;
DROP TRIGGER IF EXISTS daae_append_only ON public.discovery_admin_audit_events;
CREATE TRIGGER daae_append_only BEFORE UPDATE OR DELETE ON public.discovery_admin_audit_events
  FOR EACH ROW EXECUTE FUNCTION public.guard_discovery_admin_audit_retention();

REVOKE ALL ON FUNCTION public.refresh_discovery_daily_trend_history(),public.prune_discovery_trail_records(),
  public.guard_discovery_admin_audit_retention(),public.invalidate_discovery_daily_trend_zones() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.refresh_discovery_daily_trend_history(),public.prune_discovery_trail_records() TO service_role;
COMMIT;
