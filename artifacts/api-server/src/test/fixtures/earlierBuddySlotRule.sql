-- An earlier rule on the hours of a Buddy that some databases carry beside those of 4202. It compares what the clock on
-- the wall shows, without setup, turnaround or time zone. For src/test/db/rabRepeatedHourSlots.db.test.ts, which shows
-- that it refuses the second appointment of a repeated hour, and that 4468 replaces it without losing a right refusal.
ALTER TABLE public.rent_buddy_bookings ADD CONSTRAINT rb_accepted_slot_overlap EXCLUDE USING gist (
  buddy_id WITH =, tsrange(
    booking_date+coalesce(start_time,time '00:00'),
    booking_date+coalesce(start_time,time '00:00')+coalesce(duration_h,1)*interval '1 hour','[)') WITH &&
) WHERE (status IN ('scheduled','confirmed','in_progress'));
