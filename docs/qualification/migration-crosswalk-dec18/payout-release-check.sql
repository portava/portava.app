-- Both histories are installed. The outer transaction rolls back the fixture
-- and the temporary grant. Exercise the API role even if 4394 revoked EXECUTE
-- after 4082, since applying 4082 last can restore it.
INSERT INTO public.rent_buddy_monthly_payouts
  (id,recipient_party_id,provider,period,currency,amount_minor,state,idempotency_key,recipient_ref,
   created_at,updated_at,first_dispatch_attempted_at)
VALUES
  ('00000000-0000-4000-bc00-000000000031','00000000-0000-4000-bb00-000000000001','fixture','2026-01','EUR',500,'planned','cw-pause-31','cw',now(),now(),NULL),
  ('00000000-0000-4000-bc00-000000000032','00000000-0000-4000-bb00-000000000001','fixture','2026-02','GBP',500,'planned','cw-pause-32','cw',now()-interval '2 hours',now(),now()-interval '1 hour');

GRANT EXECUTE ON FUNCTION public.claim_rent_buddy_payout_dispatch(uuid,timestamptz) TO service_role;
SET LOCAL ROLE service_role;
DO $test$
DECLARE
  fresh constant uuid := '00000000-0000-4000-bc00-000000000031';
  attempted constant uuid := '00000000-0000-4000-bc00-000000000032';
  target uuid;
  seen timestamptz;
BEGIN
  IF public.rab_payouts_enabled() IS DISTINCT FROM false THEN RAISE EXCEPTION 'payouts were enabled'; END IF;
  FOREACH target IN ARRAY ARRAY[fresh,attempted] LOOP
    SELECT updated_at INTO STRICT seen FROM public.rent_buddy_monthly_payouts WHERE id=target;
    BEGIN
      PERFORM public.claim_rent_buddy_payout_dispatch(target,seen);
      RAISE EXCEPTION '4082 claim escaped the release fence';
    EXCEPTION WHEN check_violation THEN
      IF SQLERRM <> 'payout dispatch belongs to the release worker' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    UPDATE public.rent_buddy_monthly_payouts SET failure_code='no_answer_recorded',updated_at=clock_timestamp()
      WHERE id=fresh AND failure_code IS NULL;
    RAISE EXCEPTION 'release dispatch escaped the disabled switch';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'payouts_not_enabled' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT FROM public.rent_buddy_monthly_payouts WHERE id=fresh
      AND failure_code IS NULL AND first_dispatch_attempted_at IS NULL AND updated_at=now())
    THEN RAISE EXCEPTION 'refused dispatch changed the fresh payout'; END IF;
  UPDATE public.rent_buddy_monthly_payouts SET state='requested',payout_ref='cw-pause-receipt',failure_code=NULL
    WHERE id=attempted AND failure_code='no_answer_recorded' AND first_dispatch_attempted_at=now()-interval '1 hour';
  IF NOT FOUND THEN RAISE EXCEPTION 'the earlier dispatch was unmarked or its receipt was refused'; END IF;
END $test$;
RESET ROLE;
SELECT 'release payout checks passed';
