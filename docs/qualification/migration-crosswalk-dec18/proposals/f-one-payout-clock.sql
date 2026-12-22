-- PROPOSAL F: DO NOT NUMBER. Not a migration: no number is claimed and nothing applies it.
-- It waits for decision D3. Cases 1 and 3 below need PR 827's claim: they close if one worker
-- sends and the other's claim path is closed, or if every claim through 4082 writes release's
-- mark and checks the balance, whatever the clock says. Case 2 needs only one sender, and
-- stays open wherever 4082's clock decides.
--
-- What it does. Each server keeps its own mark of a payout that may have been sent: PR 827
-- writes first_dispatch_attempted_at (4082), release writes failure_code='no_answer_recorded'.
-- Neither reads the other's, and 4082's claim moves updated_at, which release uses to count 23 hours.
-- F makes either mark set the other, and refuses a send after 23 hours from any server.
--
-- What it leaves open, shown by payout-clock-check.sql with F applied:
-- 1. Unsafe. Release clears its mark when nothing was sent after all: the provider answered
--    429, for example, or a payment changed just before sending. The clock stays. A later
--    claim through 4082 leaves that clock as it is, so F writes no mark. If that request loses
--    its reply, release reads a payout that was never sent: it can be held or refunded, and a
--    later refusal is taken as final and frees the charges for another payout.
-- 2. Stuck. After the same clearing, 23 hours later F refuses release's mark for good and 4082
--    refuses its claim. The worker reports only write_failed, and Finance cannot settle the
--    payout because that needs the mark. verify-target.sql counts the row as a STOP.
-- 3. Overpaid. When a worker writes the mark, 4386 refuses a payout that was not adjusted for
--    what the person owes. For a claim through 4082, F writes the mark after that check has
--    run, so the payout goes out in full. (Without F nothing is checked there either.)
--
-- Other costs. 4082 gave every payout that was planned or held when it ran a clock starting
-- at its creation. With F release cannot send those once they are 23 hours old, and a person
-- has to look them up at the provider. A row whose clock is later than its creation was
-- claimed by PR 827's server, so it also gets release's mark. A clock equal to the creation
-- time may only be 4082's own backfill, so it is left for a person.
-- On a database with 4386 the second UPDATE below runs 4386's balance check. If a person PR 827
-- has tried to pay has a balance that differs from the row's adjustment_minor, it raises
-- "payout balance changed" and F does not apply. No replay had such a row.
-- A merged sender must use 4082's claim alone: a second write that compares the mark read
-- before the claim matches no row and sends nothing.
-- Rollback: drop the trigger and the function. Keep the marks.
DO $guard$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='public.rent_buddy_monthly_payouts'::regclass AND attname='first_dispatch_attempted_at' AND NOT attisdropped) THEN
    RAISE EXCEPTION '4082 is not applied here';
  END IF;
END $guard$;
-- Already marked by release alone. When it was first asked is not recorded, so use the earliest possible time.
UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=created_at
 WHERE state='planned' AND payout_ref IS NULL AND failure_code='no_answer_recorded' AND first_dispatch_attempted_at IS NULL;
-- Already claimed by PR 827 alone.
UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded'
 WHERE state='planned' AND payout_ref IS NULL AND failure_code IS NULL AND first_dispatch_attempted_at>created_at;
CREATE OR REPLACE FUNCTION authz.rab_one_payout_clock() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $fn$
BEGIN
  IF TG_OP='INSERT' THEN
    -- A restored plan may already carry the other worker's dispatch evidence.
    -- Never date an unknown first attempt from the time it was imported.
    IF NEW.failure_code='no_answer_recorded' AND NEW.first_dispatch_attempted_at IS NULL THEN
      NEW.first_dispatch_attempted_at := NEW.created_at;
    ELSIF NEW.first_dispatch_attempted_at>NEW.created_at AND NEW.failure_code IS NULL THEN
      NEW.failure_code := 'no_answer_recorded';
    END IF;
  ELSIF NEW.first_dispatch_attempted_at IS DISTINCT FROM OLD.first_dispatch_attempted_at THEN
    NEW.failure_code := 'no_answer_recorded';
  ELSIF NEW.failure_code='no_answer_recorded' THEN
    IF OLD.first_dispatch_attempted_at > clock_timestamp() OR OLD.first_dispatch_attempted_at <= clock_timestamp()-interval '23 hours' THEN
      RAISE EXCEPTION 'payout_dispatch_window_expired' USING ERRCODE='23514';
    END IF;
    NEW.first_dispatch_attempted_at := coalesce(OLD.first_dispatch_attempted_at,clock_timestamp());
  END IF;
  RETURN NEW;
END $fn$;
REVOKE ALL ON FUNCTION authz.rab_one_payout_clock() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS rab_one_payout_clock ON public.rent_buddy_monthly_payouts;
CREATE TRIGGER rab_one_payout_clock BEFORE INSERT OR UPDATE OF failure_code, first_dispatch_attempted_at ON public.rent_buddy_monthly_payouts
FOR EACH ROW WHEN (NEW.state='planned' AND NEW.payout_ref IS NULL) EXECUTE FUNCTION authz.rab_one_payout_clock();
