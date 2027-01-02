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
-- Three cases proposal F does NOT solve. Each shows today's outcome with F applied, as the
-- release worker writes it: it marks a plan before sending, and clears the mark when nothing
-- was sent after all, for example when the provider answers 429. When a later version
-- closes one of them, its line fails here and the proposal's text must change with it.
DO $gaps$
DECLARE
  party constant uuid := '00000000-0000-4000-bb00-000000000001';
  unsafe constant uuid := '00000000-0000-4000-bc00-000000000024';
  stuck constant uuid := '00000000-0000-4000-bc00-000000000025';
  owed constant uuid := '00000000-0000-4000-bc00-000000000026';
  had constant timestamptz := now()-interval '2 days';
  n integer;
BEGIN
  -- Currencies without earnings or debt, so 4386's balance check plays no part in the first two.
  INSERT INTO public.rent_buddy_monthly_payouts
    (id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at)
  VALUES (unsafe,party,'fixture','2026-04','EUR',500,'planned','cw-payout-24','cw',had,had),
         (stuck,party,'fixture','2026-04','GBP',500,'planned','cw-payout-25','cw',had,had);
  UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=now() WHERE id IN (unsafe,stuck) AND failure_code IS NULL;
  UPDATE public.rent_buddy_monthly_payouts SET failure_code=NULL,updated_at=had WHERE id IN (unsafe,stuck) AND failure_code='no_answer_recorded';

  -- 1. Unsafe. PR 827's claim keeps the clock F set, so F writes no mark. If that request loses
  -- its reply, release still reads a payout that was never sent, and lets a person hold it.
  IF public.claim_rent_buddy_payout_dispatch(unsafe,had) IS DISTINCT FROM 'retry' THEN RAISE EXCEPTION 'case 1: the claim did not retry'; END IF;
  IF (SELECT failure_code FROM public.rent_buddy_monthly_payouts WHERE id=unsafe) IS NOT NULL THEN RAISE EXCEPTION 'case 1 is closed: the claim now writes the mark'; END IF;
  UPDATE public.rent_buddy_monthly_payouts SET state='held',hold_reason='a person holds it',held_at=now(),held_by=party WHERE id=unsafe AND state='planned' AND failure_code IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  IF n<>1 THEN RAISE EXCEPTION 'case 1 is closed: release no longer holds a payout that may have been sent'; END IF;

  -- 2. Stuck. The clock of that first request stays, so 23 hours later neither worker may send a
  -- payout the provider never took, and without a mark nobody can settle it by hand either.
  SET LOCAL session_replication_role = replica;
  UPDATE public.rent_buddy_monthly_payouts SET first_dispatch_attempted_at=now()-interval '24 hours' WHERE id=stuck;
  SET LOCAL session_replication_role = origin;
  BEGIN
    UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=now() WHERE id=stuck AND failure_code IS NULL;
    RAISE EXCEPTION 'case 2 is closed: release can mark the payout again';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'payout_dispatch_window_expired' THEN RAISE; END IF;
  END;
  IF public.claim_rent_buddy_payout_dispatch(stuck,had) IS DISTINCT FROM 'dispatch_window_expired' THEN RAISE EXCEPTION 'case 2 is closed: PR 827 can send it'; END IF;

  -- 3. Overpaid. This person owes money. 4386 refuses a payout that was not reduced by it, but only
  -- when a worker writes the mark. F writes it for PR 827's claim after that check has run.
  IF public.rab_payout_balance(party,'USD',NULL) >= 0 THEN RAISE EXCEPTION 'case 3: the fixture has no debt to show'; END IF;
  INSERT INTO public.rent_buddy_monthly_payouts
    (id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,created_at,updated_at)
  VALUES (owed,party,'fixture','2026-04','USD',500,'planned','cw-payout-26','cw',had,had);
  BEGIN
    UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=now() WHERE id=owed AND failure_code IS NULL;
    RAISE EXCEPTION 'case 3: release did not check the balance';
  EXCEPTION WHEN OTHERS THEN
    IF SQLERRM <> 'payout balance changed' THEN RAISE; END IF;
  END;
  IF public.claim_rent_buddy_payout_dispatch(owed,had) IS DISTINCT FROM 'first' THEN RAISE EXCEPTION 'case 3 is closed: the claim checks the balance'; END IF;
  IF (SELECT failure_code FROM public.rent_buddy_monthly_payouts WHERE id=owed) IS DISTINCT FROM 'no_answer_recorded' THEN RAISE EXCEPTION 'case 3: the claim left no mark'; END IF;
END $gaps$;
SELECT 'payout clock checks passed; unsafe, stuck and overpaid cases still open';
