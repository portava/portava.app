BEGIN;

-- NULL distinguishes older bookings from an amount actually reviewed in checkout.
ALTER TABLE public.rent_buddy_bookings ADD COLUMN reviewed_total_minor bigint
  CHECK (reviewed_total_minor >= 0);

CREATE FUNCTION public.rab_check_reviewed_booking_terms() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, public AS $$
DECLARE
  pkg public.rent_buddy_packages%ROWTYPE;
  hourly numeric;
BEGIN
  IF NEW.reviewed_total_minor IS NULL THEN RETURN NEW; END IF;
  IF NEW.reviewed_total_minor <> NEW.total_usd * 100 THEN
    RAISE EXCEPTION 'booking_terms_changed' USING ERRCODE = 'P0001';
  END IF;
  IF NEW.package_id IS NOT NULL THEN
    SELECT * INTO pkg FROM public.rent_buddy_packages WHERE id = NEW.package_id FOR SHARE;
    IF NOT FOUND OR pkg.is_active IS NOT TRUE OR pkg.admin_review_status IS DISTINCT FROM 'approved'
       OR pkg.buddy_id IS DISTINCT FROM NEW.buddy_id OR pkg.price_usd IS DISTINCT FROM NEW.total_usd
       OR pkg.duration_h IS DISTINCT FROM NEW.duration_h OR pkg.category IS DISTINCT FROM NEW.category
       OR NEW.group_size NOT BETWEEN 1 AND coalesce(pkg.max_group, 1) THEN
      RAISE EXCEPTION 'booking_terms_changed' USING ERRCODE = 'P0001';
    END IF;
  ELSE
    SELECT hourly_rate_usd INTO hourly FROM public.rent_buddy_profiles WHERE id = NEW.buddy_id FOR SHARE;
    IF hourly IS NULL OR round(hourly * NEW.duration_h, 2) IS DISTINCT FROM NEW.total_usd THEN
      RAISE EXCEPTION 'booking_terms_changed' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_check_reviewed_booking_terms() FROM PUBLIC;
CREATE TRIGGER rab_check_reviewed_booking_terms BEFORE INSERT ON public.rent_buddy_bookings
  FOR EACH ROW EXECUTE FUNCTION public.rab_check_reviewed_booking_terms();

-- A booking request does not reserve capacity. When a writer schedules it,
-- Postgres arbitrates overlapping active intervals even across concurrent writers.
-- Legacy rows without a start protect the full service day.
-- Order active writes before GiST checks. Otherwise two simultaneous inserts
-- can deadlock inside the exclusion check before either sees a winning row.
CREATE FUNCTION public.rab_lock_active_schedule() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(NEW.buddy_id::text, 4023));
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.rab_lock_active_schedule() FROM PUBLIC;
CREATE TRIGGER rab_lock_active_schedule BEFORE INSERT OR UPDATE OF status, buddy_id, booking_date, start_time, duration_h
  ON public.rent_buddy_bookings FOR EACH ROW
  WHEN (NEW.status IN ('scheduled','confirmed','in_progress'))
  EXECUTE FUNCTION public.rab_lock_active_schedule();

CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE public.rent_buddy_bookings
  ADD CONSTRAINT rab_active_positive_duration CHECK (
    status NOT IN ('scheduled','confirmed','in_progress') OR duration_h > 0
  ),
  ADD CONSTRAINT rab_active_booking_no_overlap EXCLUDE USING gist (
    buddy_id WITH =,
    tsrange(
      booking_date + coalesce(start_time, time '00:00'),
      booking_date + coalesce(start_time, time '00:00')
        + (CASE WHEN start_time IS NULL THEN greatest(duration_h, 24) ELSE duration_h END) * interval '1 hour',
      '[)'
    ) WITH &&
  ) WHERE (status IN ('scheduled','confirmed','in_progress'));

COMMIT;
