-- PROPOSAL for review. Restores the 0115 body of enforce_trip_max_members, and nothing else.
-- Accepted members stay accepted. With the 0115 body an invited traveler cannot accept the last place again.
-- To return, apply tripMemberLimitProposal.sql again.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.enforce_trip_max_members()'))
     IS DISTINCT FROM '5683ee17ad60674c88f922815ac3f263' THEN
    RAISE EXCEPTION 'enforce_trip_max_members is not the member limit body';
  END IF;
END
$guard$;

CREATE OR REPLACE FUNCTION public.enforce_trip_max_members()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_max_members  integer;
  v_member_count bigint;
BEGIN
  -- Only enforce for accepted memberships — pending/declined rows don't count.
  IF NEW.status <> 'accepted' THEN
    RETURN NEW;
  END IF;

  -- Lock the trip row for the duration of this transaction.
  -- Two concurrent INSERTs for the same trip will serialize here; the second
  -- waits until the first has committed (or rolled back) before proceeding.
  -- This ensures the COUNT below always sees the committed member set.
  SELECT max_members INTO v_max_members
  FROM trips
  WHERE id = NEW.trip_id
  FOR UPDATE;

  -- No cap set — allow unconditionally.
  IF v_max_members IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT COUNT(*) INTO v_member_count
  FROM trip_members
  WHERE trip_id = NEW.trip_id
    AND status  = 'accepted';

  -- BEFORE trigger: NEW row is not yet in the table, so the count reflects the
  -- committed state.  If count is already at cap, reject the insert.
  IF v_member_count >= v_max_members THEN
    RAISE EXCEPTION 'trip_full'
      USING ERRCODE = 'P0001',
            DETAIL  = 'max_members cap reached for trip ' || NEW.trip_id;
  END IF;

  RETURN NEW;
END;
$$;
COMMIT;
