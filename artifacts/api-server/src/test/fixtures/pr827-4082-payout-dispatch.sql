-- Stripe's first request for a key can have succeeded even when no reply reached the app.
-- Existing planned and held rows carry the earliest possible dispatch time across the upgrade.
BEGIN;
ALTER TABLE public.rent_buddy_monthly_payouts ADD COLUMN first_dispatch_attempted_at timestamptz;
UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=created_at WHERE state IN ('planned','held');

CREATE FUNCTION authz.guard_rent_buddy_payout_dispatch() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
  IF OLD.first_dispatch_attempted_at IS NOT NULL AND (
    NEW.first_dispatch_attempted_at IS DISTINCT FROM OLD.first_dispatch_attempted_at OR
    (NEW.id,NEW.provider,NEW.recipient_party_id,NEW.recipient_ref,NEW.idempotency_key,NEW.currency,NEW.amount_minor,NEW.booking_payment_ids)
    IS DISTINCT FROM (OLD.id,OLD.provider,OLD.recipient_party_id,OLD.recipient_ref,OLD.idempotency_key,OLD.currency,OLD.amount_minor,OLD.booking_payment_ids)
  ) THEN RAISE EXCEPTION 'Dispatched payout terms and retry clock are immutable' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION authz.guard_rent_buddy_payout_dispatch() FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER guard_payout_dispatch BEFORE UPDATE ON public.rent_buddy_monthly_payouts
FOR EACH ROW EXECUTE FUNCTION authz.guard_rent_buddy_payout_dispatch();

-- Claim the exact version checked by the caller. The 23-hour limit leaves a
-- safety margin within the provider's 24-hour idempotency-key retention window.
CREATE FUNCTION public.claim_rent_buddy_payout_dispatch(p_payout uuid,p_expected_updated_at timestamptz)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  item public.rent_buddy_monthly_payouts%ROWTYPE;
  now_at timestamptz;
BEGIN
  SELECT * INTO item FROM public.rent_buddy_monthly_payouts WHERE id=p_payout FOR UPDATE;
  IF NOT FOUND OR item.state<>'planned' OR item.payout_ref IS NOT NULL
     OR item.updated_at IS DISTINCT FROM p_expected_updated_at THEN RETURN 'changed_concurrently'; END IF;
  now_at := clock_timestamp();
  IF item.first_dispatch_attempted_at IS NOT NULL AND
    (item.first_dispatch_attempted_at>now_at OR item.first_dispatch_attempted_at<=now_at-interval '23 hours') THEN
    RETURN 'dispatch_window_expired';
  END IF;
  UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=coalesce(first_dispatch_attempted_at,now_at),
    updated_at=greatest(now_at,item.updated_at+interval '1 microsecond') WHERE id=p_payout;
  RETURN CASE WHEN item.first_dispatch_attempted_at IS NULL THEN 'first' ELSE 'retry' END;
END;
$$;
REVOKE ALL ON FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz) TO service_role;
COMMIT;
