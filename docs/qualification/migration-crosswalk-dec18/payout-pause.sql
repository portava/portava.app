-- D3 rehearsal only. Install inside the replay transaction after draining
-- workers. This cannot recall a request that already left the server.
-- Both claim paths write one of these fields, even for an in-window retry
-- where the 4082 clock is assigned its existing value. Let receipts settle.
CREATE OR REPLACE FUNCTION authz.pause_mixed_payout_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  RAISE EXCEPTION 'mixed_payout_dispatch_paused' USING ERRCODE='23514';
END $$;
REVOKE ALL ON FUNCTION authz.pause_mixed_payout_dispatch() FROM PUBLIC, anon, authenticated, service_role;
DROP TRIGGER IF EXISTS pause_mixed_payout_dispatch ON public.rent_buddy_monthly_payouts;
CREATE TRIGGER pause_mixed_payout_dispatch
BEFORE UPDATE OF first_dispatch_attempted_at, failure_code ON public.rent_buddy_monthly_payouts
FOR EACH ROW WHEN (NEW.state='planned' AND NEW.payout_ref IS NULL AND
  (NEW.first_dispatch_attempted_at IS NOT NULL OR NEW.failure_code='no_answer_recorded'))
EXECUTE FUNCTION authz.pause_mixed_payout_dispatch();
