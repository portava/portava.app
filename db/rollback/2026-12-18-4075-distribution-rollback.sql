-- Only for an empty distribution table on the reviewed four-label baseline.
-- Pause distribution and schema writers, set rumazi.discovery_writers_paused
-- to 'on' and rumazi.before_4075 to the paired pre-apply JSON. Do not restart
-- writers on the old, broken classifier. Reapply 4075 and recycle connections.
BEGIN;
SET LOCAL search_path=pg_catalog;
SET LOCAL lock_timeout='2s';
SET LOCAL row_security=off;
DO $guard$
DECLARE prior jsonb := nullif(current_setting('rumazi.before_4075',true),'')::jsonb;
BEGIN
 IF current_setting('rumazi.discovery_writers_paused',true) IS DISTINCT FROM 'on' THEN
   RAISE EXCEPTION 'Pause distribution writers before undoing 4075';
 END IF;
 LOCK TABLE public.schema_migration_ledger IN SHARE ROW EXCLUSIVE MODE NOWAIT;
 LOCK TABLE public.content_distribution_stats IN ACCESS EXCLUSIVE MODE NOWAIT;
 IF EXISTS (SELECT FROM public.content_distribution_stats) THEN
   RAISE EXCEPTION 'Keep 4075 while distribution data exists';
 END IF;
 IF prior->>'cluster' IS DISTINCT FROM (SELECT system_identifier::text FROM pg_control_system())
   OR prior->>'database' IS DISTINCT FROM current_database()
   OR prior->>'table' IS DISTINCT FROM 'public.content_distribution_stats'::regclass::oid::text
   OR prior->>'type' IS DISTINCT FROM 'public.underexposure_status_enum'::regtype::oid::text
   OR prior->'labels' IS DISTINCT FROM '["pending_evaluation","boosting","evaluated","suppressed"]'::jsonb
   OR prior->>'increment' IS DISTINCT FROM 'd5cb169fb60ccfa0c738ce8dac65faeaa40f80ff1d5205ffc7f7ed32a59b13d8'
   OR prior->>'negative' IS DISTINCT FROM 'ed57b60139965bf9085b912f3c5fa6a93a4ea8b8b12880f7af38af341098f382'
   OR NOT EXISTS (SELECT FROM public.schema_migration_ledger WHERE filename='4075_distribution_stats_classify_enum.sql'
      AND applied_by IN ('ci','manual') AND checksum='d0eefa13d0728bd1c3f46e5429d2265c60cb8ec182c46b1b3e56e57f73092af4'
      AND applied_at >= (prior->>'captured')::timestamptz) THEN
   RAISE EXCEPTION 'Missing or mismatched 4075 baseline or receipt';
 END IF;
 IF EXISTS (SELECT FROM (VALUES
  ('public.increment_distribution_stats(text,text,boolean,integer,double precision)','43dcfdcf7160118773ef207d667453f86f2c4d671b370241c1d9fc33637c1803'),
  ('public.record_distribution_negative_signal(text,text,integer,double precision)','b47ef145ef8a7ec9b7edb65ffb70f4e72d454f66ea0219cdf7237bee450ecada')
 ) expected(signature,digest) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(expected.signature)
 WHERE p.proowner IS DISTINCT FROM 'postgres'::regrole OR p.proacl IS NULL
   OR encode(sha256(convert_to(pg_get_functiondef(p.oid),'UTF8')),'hex') IS DISTINCT FROM expected.digest
   OR NOT has_function_privilege('service_role',p.oid,'EXECUTE')
   OR EXISTS (SELECT FROM aclexplode(p.proacl) a WHERE a.grantee NOT IN (p.proowner,'service_role'::regrole) OR a.is_grantable)
 ) THEN RAISE EXCEPTION 'Unexpected 4075 writer or permissions'; END IF;
 IF enum_range(NULL::public.underexposure_status_enum)::text <> '{pending_evaluation,boosting,evaluated,suppressed,normal}'
   OR NOT EXISTS (SELECT FROM pg_type WHERE oid='public.underexposure_status_enum'::regtype
      AND typowner='postgres'::regrole AND typacl IS NULL AND obj_description(oid,'pg_type') IS NULL)
   OR NOT EXISTS (SELECT FROM pg_class WHERE oid='public.content_distribution_stats_status_idx'::regclass
      AND reloptions IS NULL AND reltablespace=0 AND obj_description(oid,'pg_class') IS NULL)
   OR pg_get_indexdef('public.content_distribution_stats_status_idx'::regclass) IS DISTINCT FROM
     $idx$CREATE INDEX content_distribution_stats_status_idx ON public.content_distribution_stats USING btree (underexposure_status) WHERE (underexposure_status = ANY (ARRAY['pending_evaluation'::public.underexposure_status_enum, 'boosting'::public.underexposure_status_enum]))$idx$
   OR NOT EXISTS (SELECT FROM pg_attribute a JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
     WHERE a.attrelid='public.content_distribution_stats'::regclass AND a.attname='underexposure_status'
       AND a.atttypid='public.underexposure_status_enum'::regtype AND a.attnotnull
       AND pg_get_expr(d.adbin,d.adrelid)=$def$'pending_evaluation'::public.underexposure_status_enum$def$) THEN
   RAISE EXCEPTION 'Unexpected 4075 enum, default or index';
 END IF;
END
$guard$;
-- PostgreSQL cannot remove an enum value in place. No CASCADE: any
-- unhandled dependency aborts the entire change.
DROP INDEX public.content_distribution_stats_status_idx;
ALTER TABLE public.content_distribution_stats ALTER COLUMN underexposure_status DROP DEFAULT;
ALTER TYPE public.underexposure_status_enum RENAME TO underexposure_status_enum_4075;
CREATE TYPE public.underexposure_status_enum AS ENUM ('pending_evaluation','boosting','evaluated','suppressed');
ALTER TYPE public.underexposure_status_enum OWNER TO postgres;
ALTER TABLE public.content_distribution_stats ALTER COLUMN underexposure_status TYPE public.underexposure_status_enum
 USING underexposure_status::text::public.underexposure_status_enum;
ALTER TABLE public.content_distribution_stats ALTER COLUMN underexposure_status SET DEFAULT 'pending_evaluation';
CREATE INDEX content_distribution_stats_status_idx ON public.content_distribution_stats(underexposure_status)
 WHERE underexposure_status IN ('pending_evaluation','boosting');
DROP TYPE public.underexposure_status_enum_4075 RESTRICT;

-- Prior definitions captured before the release-only files, verified below.
CREATE OR REPLACE FUNCTION public.increment_distribution_stats(p_item_id text, p_viewer_id text, p_negative_signal boolean, p_threshold integer DEFAULT 100, p_suppression_rate double precision DEFAULT 0.3)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_impressions INTEGER;
  v_negatives   INTEGER;
  v_new_status  TEXT;
BEGIN
  INSERT INTO content_distribution_stats (
    item_id, eligible_impressions, negative_signal_count,
    underexposure_status, first_evaluated_at, last_updated_at
  )
  VALUES (
    p_item_id,
    1,
    CASE WHEN p_negative_signal THEN 1 ELSE 0 END,
    'pending_evaluation',
    NOW(),
    NOW()
  )
  ON CONFLICT (item_id) DO UPDATE SET
    eligible_impressions  = content_distribution_stats.eligible_impressions + 1,
    negative_signal_count = content_distribution_stats.negative_signal_count
                            + CASE WHEN p_negative_signal THEN 1 ELSE 0 END,
    last_updated_at       = NOW()
  RETURNING eligible_impressions, negative_signal_count
  INTO v_impressions, v_negatives;

  IF v_impressions >= p_threshold THEN
    IF v_negatives::FLOAT / NULLIF(v_impressions, 0) >= p_suppression_rate THEN
      v_new_status := 'normal';
    ELSE
      v_new_status := 'boosting';
    END IF;
    UPDATE content_distribution_stats
       SET underexposure_status = v_new_status,
           first_evaluated_at   = COALESCE(first_evaluated_at, NOW())
     WHERE item_id = p_item_id;
  END IF;
END;
$function$
;
CREATE OR REPLACE FUNCTION public.record_distribution_negative_signal(p_item_id text, p_viewer_id text, p_threshold integer DEFAULT 100, p_suppression_rate double precision DEFAULT 0.3)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_catalog'
AS $function$
DECLARE
  v_impressions INTEGER;
  v_negatives   INTEGER;
BEGIN
  IF p_item_id IS NULL OR length(p_item_id) = 0 THEN
    RETURN;
  END IF;

  INSERT INTO content_distribution_stats (
    item_id, eligible_impressions, negative_signal_count,
    underexposure_status, last_updated_at
  )
  VALUES (p_item_id, 0, 1, 'pending_evaluation', NOW())
  ON CONFLICT (item_id) DO UPDATE SET
    -- eligible_impressions is DELIBERATELY absent: an outcome must never move
    -- the exposure denominator (00_STATUS defect 4).
    negative_signal_count = content_distribution_stats.negative_signal_count + 1,
    last_updated_at       = NOW()
  RETURNING eligible_impressions, negative_signal_count
  INTO v_impressions, v_negatives;

  -- Re-classify with the SAME rule as 2059, so the two writers can never
  -- disagree about what a given (impressions, negatives) pair means.
  IF v_impressions >= p_threshold THEN
    UPDATE content_distribution_stats
       SET underexposure_status =
             CASE
               WHEN v_negatives::FLOAT / NULLIF(v_impressions, 0) >= p_suppression_rate
               THEN 'normal'
               ELSE 'boosting'
             END,
           first_evaluated_at = COALESCE(first_evaluated_at, NOW())
     WHERE item_id = p_item_id;
  END IF;
END;
$function$
;
DO $verify$
BEGIN
 IF EXISTS (SELECT FROM pg_type WHERE oid='public.underexposure_status_enum'::regtype AND typacl IS NOT NULL)
   OR encode(sha256(convert_to(pg_get_functiondef('public.increment_distribution_stats(text,text,boolean,integer,double precision)'::regprocedure),'UTF8')),'hex')
      IS DISTINCT FROM 'd5cb169fb60ccfa0c738ce8dac65faeaa40f80ff1d5205ffc7f7ed32a59b13d8'
   OR encode(sha256(convert_to(pg_get_functiondef('public.record_distribution_negative_signal(text,text,integer,double precision)'::regprocedure),'UTF8')),'hex')
      IS DISTINCT FROM 'ed57b60139965bf9085b912f3c5fa6a93a4ea8b8b12880f7af38af341098f382' THEN
   RAISE EXCEPTION '4075 previous writer or type permissions did not return';
 END IF;
END
$verify$;
DELETE FROM public.schema_migration_ledger WHERE filename='4075_distribution_stats_classify_enum.sql';
COMMIT;
