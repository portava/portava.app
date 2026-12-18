-- PROPOSAL F, not a migration: no number is claimed and nothing applies it.
-- A payout whose reply was lost may be asked for again only while the provider still
-- knows its key, about 24 hours. Each server keeps its own mark: PR 827 writes
-- first_dispatch_attempted_at (4082), release writes failure_code='no_answer_recorded'
-- and, on claude/rc-dispute-receipts, counts 23 hours from updated_at. Neither reads the
-- other's, and 4082's claim moves updated_at, so switching servers restarts the window
-- and the same payout can be sent twice.
-- This makes either mark set the other, and refuses a resend after 23 hours from any
-- server. 4082 already forbids moving the clock back.
-- What it costs: 4082 gave every payout that was planned or held when it ran a clock
-- starting at its creation. Release could still send those today. With this it cannot,
-- once they are 23 hours old, and a person has to look them up at the provider.
-- A row whose clock is later than its creation was claimed by PR 827's server, so it also
-- gets release's mark: otherwise a hold or refund there treats it as never sent. A clock
-- equal to the creation time may only be 4082's own backfill, so it is left for a person.
-- A merged sender must use 4082's claim alone. The claim now writes release's mark too,
-- so a second write that compares the mark read before it matches no row and sends nothing.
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
