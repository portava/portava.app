-- A Buddy's exact appointments are compared by their instants, not by what the clock on the wall shows.
-- Tested by src/test/db/rabRepeatedHourSlots.db.test.ts. Applied nowhere.
--
-- Some databases carry an earlier rule beside the three of 4202: rb_accepted_slot_overlap compares the local clock times
-- of all active bookings. When the clocks go back an hour comes twice, and a one-hour appointment in the first 1:30 and
-- one in the second do not overlap. That rule refused the second (23P01, schedule_conflict). The same happened to two
-- appointments at the same clock time in two time zones. It is retired here, and a narrower one takes its place.
--
-- What keeps the hours of a Buddy apart from here, for the statuses scheduled, confirmed and in_progress:
--   both without an instant    rab_active_booking_no_overlap: local clock, setup and turnaround; a day where no time is given
--   one with, one without      rab_mixed_booking_no_overlap: the same
--   both with an instant       rab_exact_booking_no_overlap: the instants, setup and turnaround
--   any two                    rab_local_booking_no_overlap (new): the local clock, as the earlier rule. Two reviewed quotes
--                              have to overlap in their instants as well.
-- So the only refusals that end are those of two reviewed quotes whose instants do not overlap. There the instants are
-- right: rab_apply_quote_guard ties the local time of a quote to its instant. It does so for nothing else. No route writes
-- an instant without a quote, but the table takes one, with any local time beside it, and there the three rules of 4202
-- would miss what the earlier one refused.
--
-- Nothing is retired unless all of this is installed with the definitions written below, and unless the bookings that
-- are active now agree with it. A database without the earlier rule only gets the new one. No row is changed.
-- Safe to run again. Rollback: db/rollback/2026-12-28-4468-rab-exact-slots-only-rollback.sql; read its limits first.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF to_regclass('public.rent_buddy_bookings') IS NULL OR to_regprocedure('public.rab_apply_quote_guard()') IS NULL THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4468): install 4200 and 4202 first';
  END IF;
END
$guard$;
LOCK TABLE public.rent_buddy_bookings IN ACCESS EXCLUSIVE MODE;

-- The definitions this file knows, as 4200, 4202 and the earlier design wrote them. PostgreSQL prints both sides.
CREATE TEMP TABLE rab_4468_known (LIKE public.rent_buddy_bookings) ON COMMIT DROP;
ALTER TABLE rab_4468_known
  ADD CONSTRAINT rab_active_positive_duration CHECK (status NOT IN ('scheduled','confirmed','in_progress') OR duration_h > 0),
  ADD CONSTRAINT rent_buddy_bookings_rab_buffer_before_s_check CHECK (rab_buffer_before_s >= 0),
  ADD CONSTRAINT rent_buddy_bookings_rab_buffer_after_s_check CHECK (rab_buffer_after_s >= 0),
  ADD CONSTRAINT rab_active_booking_no_overlap EXCLUDE USING gist (
    buddy_id WITH =, tsrange(
      booking_date+coalesce(start_time,time '00:00')-rab_buffer_before_s*interval '1 second',
      booking_date+coalesce(start_time,time '00:00')+
      (CASE WHEN start_time IS NULL THEN greatest(duration_h,24) ELSE duration_h END)*interval '1 hour'
        + rab_buffer_after_s*interval '1 second','[)') WITH &&
  ) WHERE (rab_starts_at IS NULL AND status IN ('scheduled','confirmed','in_progress')),
  ADD CONSTRAINT rab_mixed_booking_no_overlap EXCLUDE USING gist (
    buddy_id WITH =, ((rab_starts_at IS NULL)::integer) WITH <>, tsrange(
      booking_date+coalesce(start_time,time '00:00')-rab_buffer_before_s*interval '1 second',
      booking_date+coalesce(start_time,time '00:00')+
      (CASE WHEN start_time IS NULL THEN greatest(duration_h,24) ELSE duration_h END)*interval '1 hour'
        + rab_buffer_after_s*interval '1 second','[)') WITH &&
  ) WHERE (status IN ('scheduled','confirmed','in_progress')),
  ADD CONSTRAINT rab_exact_booking_no_overlap EXCLUDE USING gist (
    buddy_id WITH =, tsrange(
      (rab_starts_at AT TIME ZONE 'UTC')-rab_buffer_before_s*interval '1 second',
      (rab_starts_at AT TIME ZONE 'UTC')+duration_h*interval '1 hour'+rab_buffer_after_s*interval '1 second','[)') WITH &&
  ) WHERE (rab_starts_at IS NOT NULL AND status IN ('scheduled','confirmed','in_progress')),
  ADD CONSTRAINT rb_accepted_slot_overlap EXCLUDE USING gist (
    buddy_id WITH =, tsrange(
      booking_date+coalesce(start_time,time '00:00'),
      booking_date+coalesce(start_time,time '00:00')+coalesce(duration_h,1)*interval '1 hour','[)') WITH &&
  ) WHERE (status IN ('scheduled','confirmed','in_progress')),
  -- This file's own, for a second run. An unbounded range overlaps every other.
  ADD CONSTRAINT rab_local_booking_no_overlap EXCLUDE USING gist (
    buddy_id WITH =, tsrange(
      booking_date+coalesce(start_time,time '00:00'),
      booking_date+coalesce(start_time,time '00:00')+duration_h*interval '1 hour','[)') WITH &&,
    (CASE WHEN rab_quote_version IS NULL THEN tsrange(NULL,NULL) ELSE tsrange(
      rab_starts_at AT TIME ZONE 'UTC',(rab_starts_at AT TIME ZONE 'UTC')+duration_h*interval '1 hour','[)') END) WITH &&
  ) WHERE (status IN ('scheduled','confirmed','in_progress'));

-- These checks use the temporary reference table and are valid only during
-- installation. The durable constraints are checked separately after commit.
DO $pre$
DECLARE
  known record;
  installed record;
  present text[] := ARRAY(SELECT conname::text FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass);
  n bigint;
BEGIN
  FOR known IN SELECT conname,pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='rab_4468_known'::regclass AND contype IN ('c','x') ORDER BY 1 LOOP
    CONTINUE WHEN known.conname IN ('rb_accepted_slot_overlap','rab_local_booking_no_overlap') AND known.conname<>ALL(present);
    SELECT pg_get_constraintdef(c.oid) AS def,c.convalidated AND coalesce(i.indisvalid AND i.indisready,true) AS valid INTO installed
      FROM pg_constraint c LEFT JOIN pg_index i ON i.indexrelid=c.conindid
      WHERE c.conrelid='public.rent_buddy_bookings'::regclass AND c.conname=known.conname;
    IF NOT FOUND OR NOT installed.valid OR installed.def<>known.def THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4468): % is not the rule this file knows (found %)',known.conname,
        CASE WHEN installed.def IS NULL THEN 'none' WHEN NOT installed.valid THEN 'one that is not valid' ELSE installed.def END;
    END IF;
  END LOOP;
  -- The first ties the local time of a quote to its instant, the second gives an active booking its setup and turnaround.
  IF (SELECT count(*) FROM pg_trigger WHERE tgrelid='public.rent_buddy_bookings'::regclass AND tgenabled IN ('O','A')
      AND tgname IN ('rab_apply_quote_guard','rab_lock_active_schedule'))<>2 THEN
    RAISE EXCEPTION 'PRECONDITION FAILED (4468): rab_apply_quote_guard and rab_lock_active_schedule must be switched on';
  END IF;
  IF 'rb_accepted_slot_overlap'=ANY(present) THEN
    SELECT count(*) INTO n FROM public.rent_buddy_bookings
      WHERE status IN ('scheduled','confirmed','in_progress') AND rab_quote_version IS NOT NULL
        AND (rab_starts_at AT TIME ZONE rab_zone) IS DISTINCT FROM booking_date+start_time;
    IF n>0 THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4468): the local time of % active quoted booking(s) is not the time of their instant. Repair them first',n;
    END IF;
  ELSIF 'rab_local_booking_no_overlap'<>ALL(present) THEN
    -- Where the earlier rule never was, two bookings may stand that the new one refuses.
    WITH held AS (
      SELECT id,buddy_id,rab_quote_version,tsrange(booking_date+coalesce(start_time,time '00:00'),
          booking_date+coalesce(start_time,time '00:00')+duration_h*interval '1 hour','[)') AS clock
        FROM public.rent_buddy_bookings WHERE status IN ('scheduled','confirmed','in_progress')
    ) SELECT count(*) INTO n FROM held a JOIN held b ON a.buddy_id=b.buddy_id AND a.id<b.id AND a.clock && b.clock
      WHERE a.rab_quote_version IS NULL OR b.rab_quote_version IS NULL;
    IF n>0 THEN
      RAISE EXCEPTION 'PRECONDITION FAILED (4468): % pair(s) of active bookings share clock times, and one of the two has an instant without a reviewed quote. Repair them first',n;
    END IF;
  END IF;
END
$pre$;

DO $retire$
DECLARE earlier boolean := EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass AND conname='rb_accepted_slot_overlap');
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass AND conname='rab_local_booking_no_overlap') THEN
    ALTER TABLE public.rent_buddy_bookings ADD CONSTRAINT rab_local_booking_no_overlap EXCLUDE USING gist (
        buddy_id WITH =, tsrange(
          booking_date+coalesce(start_time,time '00:00'),
          booking_date+coalesce(start_time,time '00:00')+duration_h*interval '1 hour','[)') WITH &&,
        (CASE WHEN rab_quote_version IS NULL THEN tsrange(NULL,NULL) ELSE tsrange(
          rab_starts_at AT TIME ZONE 'UTC',(rab_starts_at AT TIME ZONE 'UTC')+duration_h*interval '1 hour','[)') END) WITH &&
      ) WHERE (status IN ('scheduled','confirmed','in_progress'));
  END IF;
  IF earlier THEN
    ALTER TABLE public.rent_buddy_bookings DROP CONSTRAINT rb_accepted_slot_overlap;
    -- The rollback reads this: it puts the earlier rule back only where there was one.
    COMMENT ON CONSTRAINT rab_local_booking_no_overlap ON public.rent_buddy_bookings IS '4468 retired rb_accepted_slot_overlap here';
  END IF;
END
$retire$;

DO $post$
BEGIN
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass AND contype='x' AND convalidated AND conname IN
        ('rab_active_booking_no_overlap','rab_mixed_booking_no_overlap','rab_exact_booking_no_overlap','rab_local_booking_no_overlap'))<>4
     OR EXISTS (SELECT FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass AND conname='rb_accepted_slot_overlap') THEN
    RAISE EXCEPTION 'POSTCONDITION FAILED (4468): the three rules of 4202 and the narrower one must be there, and the earlier one gone';
  END IF;
END
$post$;
COMMIT;
