-- No prior debt in these currencies. Neither the balance check nor a stale
-- version may count as proof that the pause actually intercepted a claim.
DO $test$
DECLARE
  fresh constant uuid := '00000000-0000-4000-bc00-000000000031';
  attempted constant uuid := '00000000-0000-4000-bc00-000000000032';
  target uuid;
BEGIN
  INSERT INTO public.rent_buddy_monthly_payouts
    (id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,
     created_at,updated_at,first_dispatch_attempted_at)
  VALUES
    (fresh,'00000000-0000-4000-bb00-000000000001','fixture','2026-01','EUR',500,'planned','cw-pause-31','cw',now(),now(),NULL),
    (attempted,'00000000-0000-4000-bb00-000000000001','fixture','2026-02','GBP',500,'planned','cw-pause-32','cw',now()-interval '2 hours',now(),now()-interval '1 hour');
  FOREACH target IN ARRAY ARRAY[fresh,attempted] LOOP
    BEGIN
      PERFORM public.claim_rent_buddy_payout_dispatch(target,now());
      RAISE EXCEPTION '4082 claim did not reach the pause';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM <> 'mixed_payout_dispatch_paused' THEN RAISE; END IF;
    END;
    BEGIN
      UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=clock_timestamp()
        WHERE id=target AND state='planned' AND failure_code IS NULL;
      RAISE EXCEPTION 'release claim did not reach the pause';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM <> 'mixed_payout_dispatch_paused' THEN RAISE; END IF;
    END;
  END LOOP;
  UPDATE public.rent_buddy_monthly_payouts SET state='paid',payout_ref='cw-pause-receipt',failure_code=NULL
    WHERE id=attempted AND failure_code IS NULL AND first_dispatch_attempted_at=now()-interval '1 hour';
  IF NOT FOUND THEN RAISE EXCEPTION 'provider receipt could not settle'; END IF;
  DROP TRIGGER pause_mixed_payout_dispatch ON public.rent_buddy_monthly_payouts;
  DROP FUNCTION authz.pause_mixed_payout_dispatch();
  IF public.claim_rent_buddy_payout_dispatch(fresh,now()) IS DISTINCT FROM 'first' THEN
    RAISE EXCEPTION 'the pause consumed or changed the first attempt';
  END IF;
END $test$;
SELECT 'payout pause checks passed';
