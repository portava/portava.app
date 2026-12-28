-- Rollback of artifacts/api-server/src/migrations/4468_rab_exact_slots_only.sql.
--
-- Where 4468 retired the earlier rule rb_accepted_slot_overlap, this puts it back, and with it the fault: the second
-- appointment of a repeated hour, or one at the same clock time in another time zone, is refused again. Elsewhere it only
-- removes rab_local_booking_no_overlap. No booking is changed either way.
--
-- It refuses while two active bookings of one Buddy are apart in time and share clock times. Both are valid, and the
-- earlier rule cannot stand beside them. Do not cancel or move one of them for this. Keep 4468 and repair forward, or
-- run this once the two are no longer both active (a completed or cancelled booking is not in the way).
-- The table is locked while it looks and while the rule is built, so no such pair can arrive in between. It waits three
-- seconds for that lock and then gives up without a change. Afterwards 4468 can be applied again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid=to_regclass('public.rent_buddy_bookings') AND conname='rab_local_booking_no_overlap') THEN
    RAISE EXCEPTION '4468 is not installed';
  END IF;
END
$guard$;
LOCK TABLE public.rent_buddy_bookings IN ACCESS EXCLUSIVE MODE;

DO $earlier$
DECLARE pairs bigint;
BEGIN
  IF (SELECT obj_description(oid,'pg_constraint') FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass AND conname='rab_local_booking_no_overlap')
      IS DISTINCT FROM '4468 retired rb_accepted_slot_overlap here' THEN RETURN; END IF;
  WITH held AS (
    SELECT id,buddy_id,tsrange(booking_date+coalesce(start_time,time '00:00'),
        booking_date+coalesce(start_time,time '00:00')+coalesce(duration_h,1)*interval '1 hour','[)') AS clock
      FROM public.rent_buddy_bookings WHERE status IN ('scheduled','confirmed','in_progress')
  ) SELECT count(*) INTO pairs FROM held a JOIN held b ON a.buddy_id=b.buddy_id AND a.id<b.id AND a.clock && b.clock;
  IF pairs>0 THEN
    RAISE EXCEPTION 'ROLLBACK REFUSED (4468): % pair(s) of active bookings share clock times and do not overlap (a repeated hour, or two time zones). The earlier rule cannot stand beside them. Keep 4468; do not cancel a booking for this',pairs;
  END IF;
  ALTER TABLE public.rent_buddy_bookings ADD CONSTRAINT rb_accepted_slot_overlap EXCLUDE USING gist (
    buddy_id WITH =, tsrange(
      booking_date+coalesce(start_time,time '00:00'),
      booking_date+coalesce(start_time,time '00:00')+coalesce(duration_h,1)*interval '1 hour','[)') WITH &&
  ) WHERE (status IN ('scheduled','confirmed','in_progress'));
END
$earlier$;
ALTER TABLE public.rent_buddy_bookings DROP CONSTRAINT rab_local_booking_no_overlap;

DO $post$
BEGIN
  IF to_regclass('public.schema_migration_ledger') IS NOT NULL THEN
    DELETE FROM public.schema_migration_ledger WHERE filename='4468_rab_exact_slots_only.sql';
  END IF;
  IF (SELECT count(*) FROM pg_constraint WHERE conrelid='public.rent_buddy_bookings'::regclass AND contype='x' AND convalidated
      AND conname IN ('rab_active_booking_no_overlap','rab_mixed_booking_no_overlap','rab_exact_booking_no_overlap'))<>3 THEN
    RAISE EXCEPTION 'the three rules of 4202 must stay';
  END IF;
END
$post$;
COMMIT;
