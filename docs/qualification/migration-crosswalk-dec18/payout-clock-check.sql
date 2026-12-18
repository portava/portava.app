-- Run inside the proposal's rolled-back transaction on each mixed order.
DO $test$
DECLARE
  party constant uuid := '00000000-0000-4000-bb00-000000000001';
  old_send constant uuid := '00000000-0000-4000-bc00-000000000021';
  fresh constant uuid := '00000000-0000-4000-bc00-000000000022';
  skewed constant uuid := '00000000-0000-4000-bc00-000000000023';
  stamp timestamptz;
  start_time timestamptz;
  mark text;
BEGIN
  INSERT INTO public.rent_buddy_monthly_payouts
    (id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,
     created_at,updated_at,failure_code,first_dispatch_attempted_at)
  VALUES
    (old_send,party,'fixture','2026-01','USD',500,'planned','cw-payout-21','cw',
      now()-interval '3 days',now(),'no_answer_recorded',NULL),
    (fresh,party,'fixture','2026-02','USD',500,'planned','cw-payout-22','cw',
      now()-interval '3 days',now(),NULL,NULL),
    (skewed,party,'fixture','2026-03','USD',500,'planned','cw-payout-23','cw',
      now(),now(),NULL,now()+interval '3 hours');

  IF (SELECT failure_code FROM public.rent_buddy_monthly_payouts WHERE id=skewed) IS DISTINCT FROM 'no_answer_recorded' THEN
    RAISE EXCEPTION 'an imported PR 827 claim looked unsent to release';
  END IF;
  IF public.claim_rent_buddy_payout_dispatch(old_send,now()) IS DISTINCT FROM 'dispatch_window_expired' THEN
    RAISE EXCEPTION 'a restored release marker restarted the payout clock';
  END IF;
  IF public.claim_rent_buddy_payout_dispatch(fresh,now()) IS DISTINCT FROM 'first' THEN
    RAISE EXCEPTION 'a never-sent plan lost its first dispatch';
  END IF;
  SELECT updated_at,first_dispatch_attempted_at,failure_code INTO STRICT stamp,start_time,mark
    FROM public.rent_buddy_monthly_payouts WHERE id=fresh;
  IF start_time IS NULL OR mark IS DISTINCT FROM 'no_answer_recorded' THEN
    RAISE EXCEPTION 'the claim is invisible to release';
  END IF;
  IF public.claim_rent_buddy_payout_dispatch(fresh,stamp) IS DISTINCT FROM 'retry' THEN
    RAISE EXCEPTION 'a timely retry was refused';
  END IF;
  UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=fresh;
  IF (SELECT first_dispatch_attempted_at FROM public.rent_buddy_monthly_payouts WHERE id=fresh) IS DISTINCT FROM start_time THEN
    RAISE EXCEPTION 'a retry moved the first dispatch time';
  END IF;
  BEGIN
    UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=old_send;
    RAISE EXCEPTION 'release accepted an expired dispatch time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'payout_dispatch_window_expired' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded' WHERE id=skewed;
    RAISE EXCEPTION 'release accepted a future dispatch time';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'payout_dispatch_window_expired' THEN RAISE; END IF;
  END;
END $test$;
SELECT 'payout clock checks passed';
