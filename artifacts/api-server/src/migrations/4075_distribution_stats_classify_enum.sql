-- Discovery underexposure classifier: make both status writers valid on the
-- column type every real database has.
--
-- The defect (found by the 2026-12-08 measured audit, confirmed on PostgreSQL 17):
--   content_distribution_stats.underexposure_status is public.underexposure_status_enum
--   (baseline 20260819_baseline_structure.sql), whose labels were
--   pending_evaluation, boosting, evaluated, suppressed. Both writers,
--   increment_distribution_stats (2059) and record_distribution_negative_signal
--   (2297), classify with the documented value 'normal' ("sufficient
--   distribution; no boost"), which is not a label. They also assign through a
--   text variable (2059) or a CASE of bare literals (2297), and PostgreSQL does
--   not assign text to an enum column. So the first call that reaches the
--   impression threshold raises, the whole statement rolls back, and the
--   counters stop at threshold - 1. No item could ever leave
--   'pending_evaluation', so the 'boosting' label that ranking and the
--   underexposed feed slot read was unreachable.
--
-- The repair:
--   1. add the documented label 'normal' to the enum (no value is removed);
--   2. rewrite both writers to assign bare literals in two UPDATE statements,
--      which PostgreSQL coerces to the column's own type, so the same function
--      body is also valid on the TEXT-with-CHECK shape 2059 declares for a
--      database created without the baseline.
-- The classification rule, thresholds, signatures, SECURITY DEFINER, pinned
-- search_path and the service_role-only grants are unchanged (CREATE OR REPLACE
-- keeps the existing privileges).
--
-- The new label is only referenced inside function bodies, which PostgreSQL
-- does not execute here, so adding it and defining the functions can share one
-- transaction.
BEGIN;

ALTER TYPE public.underexposure_status_enum ADD VALUE IF NOT EXISTS 'normal';

CREATE OR REPLACE FUNCTION public.increment_distribution_stats(
  p_item_id          text,
  p_viewer_id        text,
  p_negative_signal  boolean,
  p_threshold        integer          DEFAULT 100,
  p_suppression_rate double precision DEFAULT 0.3
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_impressions integer;
  v_negatives   integer;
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

  -- Classify status once threshold is reached. Two statements with bare
  -- literals on purpose: a CASE of bare literals resolves to text, and text
  -- cannot be assigned to the enum column.
  IF v_impressions >= p_threshold THEN
    IF v_negatives::float / NULLIF(v_impressions, 0) >= p_suppression_rate THEN
      UPDATE content_distribution_stats
         SET underexposure_status = 'normal',
             first_evaluated_at   = COALESCE(first_evaluated_at, NOW())
       WHERE item_id = p_item_id;
    ELSE
      UPDATE content_distribution_stats
         SET underexposure_status = 'boosting',
             first_evaluated_at   = COALESCE(first_evaluated_at, NOW())
       WHERE item_id = p_item_id;
    END IF;
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_distribution_negative_signal(
  p_item_id          text,
  p_viewer_id        text,
  p_threshold        integer          DEFAULT 100,
  p_suppression_rate double precision DEFAULT 0.3
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_catalog'
AS $$
DECLARE
  v_impressions integer;
  v_negatives   integer;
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

  -- Re-classify with the SAME rule as increment_distribution_stats, so the two
  -- writers can never disagree about what a given (impressions, negatives)
  -- pair means.
  IF v_impressions >= p_threshold THEN
    IF v_negatives::float / NULLIF(v_impressions, 0) >= p_suppression_rate THEN
      UPDATE content_distribution_stats
         SET underexposure_status = 'normal',
             first_evaluated_at   = COALESCE(first_evaluated_at, NOW())
       WHERE item_id = p_item_id;
    ELSE
      UPDATE content_distribution_stats
         SET underexposure_status = 'boosting',
             first_evaluated_at   = COALESCE(first_evaluated_at, NOW())
       WHERE item_id = p_item_id;
    END IF;
  END IF;
END;
$$;

COMMIT;
