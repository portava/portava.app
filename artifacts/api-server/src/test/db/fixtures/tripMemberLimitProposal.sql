-- PROPOSAL for review (D19-2). Not a migration: Codex assigns the number and adds the ledger entry.
-- Loaded only into disposable databases by tripMemberLimit.db.test.ts.
--
-- 0115 counts every accepted row of the trip, the row being updated included. An invitation is stored
-- with status 'accepted' (the column default) and so already holds its place: accepting the last place
-- counts the guest twice, raises trip_full and rolls the acceptance back, on both write paths (4325, 4326).
-- Do not count the row against itself. A new place is still refused at the limit, under the same trip lock.
--
-- Function body only: signature, owner, grants (3985) and the trigger are unchanged. No stored row changes.
BEGIN;
SET LOCAL lock_timeout = '3s';
DO $guard$
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=to_regprocedure('public.enforce_trip_max_members()'))
     IS DISTINCT FROM '46ceb9806903ddd9e9472a01de88fa49' THEN
    RAISE EXCEPTION 'enforce_trip_max_members is not the 0115 body';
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

  -- An invited row already counts as accepted (its status defaults to it), and
  -- so does a role change of a member: neither takes another place.
  IF TG_OP = 'UPDATE' AND OLD.status = 'accepted' AND OLD.trip_id = NEW.trip_id THEN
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
    AND status  = 'accepted'
    AND user_id IS DISTINCT FROM NEW.user_id;

  -- The count is of everybody else. If they already fill the trip, refuse.
  IF v_member_count >= v_max_members THEN
    RAISE EXCEPTION 'trip_full'
      USING ERRCODE = 'P0001',
            DETAIL  = 'max_members cap reached for trip ' || NEW.trip_id;
  END IF;

  RETURN NEW;
END;
$$;
COMMIT;
